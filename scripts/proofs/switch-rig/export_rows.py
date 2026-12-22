"""THE ONLY DOOR FROM A RUN'S FOLDER TO AN ARTIFACT (rig-ab.yml uploads the export folder and nothing else).

    python scripts/proofs/switch-rig/export_rows.py <raw run dir> <export dir>
    python scripts/proofs/switch-rig/export_rows.py --self-check

The repository is PUBLIC, and so is every artifact and every log line of its workflows. A sweep's own folder (sweep.mjs
--out) sits next to things that must never leave the runner: the browser profile (the bench member's session cookie),
the ledger, device records. So nothing is ever uploaded from it. This copies an ALLOWLIST of text files into a new,
empty folder, each one

  1. SCRUBBED: every credential value of the environment (BENCH_* / PROOF_* / *SMOKE* logins, also JSON- and
     URL-escaped), every e-mail address, every `name=value` whose name reads as a credential, every Cookie /
     Set-Cookie / Authorization header value, every bearer or JWT shape and every long opaque token is replaced by
     `[redacted]`;
  2. then CHECKED by an independent reader (violations): a file that still holds any such shape is NOT written, and
     the export exits 3 (the job fails, and that file is never uploaded).

A results.jsonl row is checked row by row, so one bad row names itself (its number, never its text).
Exit 0 = exported; 2 = usage, or the run folder holds no rows; 3 = something could not be made clean.
Standard library only. tests/test_switch_rig_scrub.py holds this file to its word.
"""
from __future__ import annotations

import base64
import hashlib
import json
import os
import re
import sys

# tools/secret_scrub.py is the repository's ONE credential scrubber and artifact scanner. This door runs it too (after
# its own rules, which add what a browser rig can meet and that scanner does not hunt: the environment's logins,
# e-mail addresses, JWTs, long opaque tokens). It is REQUIRED: a checkout without it fails here, loudly, never exports.
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "..", "tools"))
import secret_scrub  # noqa: E402

#: the files of a run folder that may be exported (text only; anything else in the folder is never read)
ALLOWED = ("results.jsonl", "summary.txt", "fails.txt", "log.txt", "run.json", "rig-meta.json", "calib.json")
#: what must never be exported, whatever its name: checked so a later edit of ALLOWED cannot add one silently
NEVER = re.compile(r"(?i)(cookie|storage[-_ ]?state|\.har$|\.cpuprofile$|trace|\.png$|\.jpe?g$|\.webp$|profile|ledger|pending|\.heapsnapshot$)")

CRED_ENV = re.compile(r"^(?:(?:MEMBER_|FREE_)?(?:BENCH|PROOF|SMOKE))_(?:EMAIL|PASSWORD)(?:_\d+)?$")
CRED_NAMES = (r"token|access_token|refresh_token|id_token|auth|apikey|api_key|signature|sig|secret|password|passwd|pwd|session|sessionid|"
              r"uct_session|uct_chart_edge|uct_chart_speed|csrf|csrftoken|xsrf|jwt|bearer|cf_clearance|__cf_bm")
R = "[redacted]"

#: (name, pattern, replacement). Order matters: headers and named values first, bare shapes after.
RULES = [
    ("cookie-header", re.compile(r"(?i)\b((?:set-)?cookie\b\"?\s*[:=]\s*\"?)[^\"\r\n]+"), r"\1" + R),
    ("authorization-header", re.compile(r"(?i)\b((?:proxy-)?authorization\b\"?\s*[:=]\s*\"?)[^\"\r\n]+"), r"\1" + R),
    ("bearer", re.compile(r"(?i)\bbearer\s+[A-Za-z0-9._~+/=-]{8,}"), "Bearer " + R),
    # a credential-named field: its quoted value ("token":"...", token="..."), or its bare value (token=..., token: ...).
    # A JSON literal after a quoted key ("session":null, "auth":true) is neither: it is left alone, so a row stays JSON.
    ("named-quoted", re.compile(r"(?i)\b((?:" + CRED_NAMES + r")\"?\s*[:=]\s*\")(?!\[redacted\])[^\"]{4,}"), r"\1" + R),
    ("named-bare", re.compile(r"(?i)\b((?:" + CRED_NAMES + r")\s*[:=]\s*)(?!\[redacted\])[^&\"'\s;,}\]]{4,}"), r"\1" + R),
    ("jwt", re.compile(r"\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]*)?"), R),
    ("email", re.compile(r"[A-Za-z0-9._%+-]+(?:@|%40)[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}"), R),
    ("long-hex", re.compile(r"\b[0-9a-fA-F]{40,}\b"), R),
    ("long-token", re.compile(r"(?<![A-Za-z0-9_/-])(?=[A-Za-z0-9_-]*[0-9])(?=[A-Za-z0-9_-]*[a-z])(?=[A-Za-z0-9_-]*[A-Z])[A-Za-z0-9_-]{48,}(?![A-Za-z0-9_/-])"), R),
]


def secrets(env=None) -> list[str]:
    """Every credential value of the environment, longest first, with its JSON- and URL-escaped forms."""
    env = os.environ if env is None else env
    vals = set()
    for k, v in env.items():
        if CRED_ENV.match(k) and v and len(v) >= 4:
            vals.add(v)
            vals.add(json.dumps(v)[1:-1])
            vals.add(re.sub(r"[^A-Za-z0-9._~-]", lambda m: "%%%02X" % ord(m.group()), v))
    return sorted(vals, key=len, reverse=True)


def scrub(text: str, env=None) -> str:
    for v in secrets(env):
        text = text.replace(v, R)
    for _name, pat, repl in RULES:
        text = pat.sub(repl, text)
    return secret_scrub.scrub(text)


#: either scrubber's mark: the only value a credential-named field may still hold
MARKS = (R, "<redacted>")


def violations(text: str, env=None) -> list[str]:
    """The names of the credential shapes `text` holds (empty = clean). Independent of scrub(): it reads with the same
    patterns but never trusts that scrub ran, and `[redacted]` is the only value a named field may hold."""
    bad = []
    if any(v in text for v in secrets(env)):
        bad.append("a credential value of this environment")
    for name, pat, _repl in RULES:
        for m in pat.finditer(text):
            if any(k in m.group(0) for k in MARKS) and name in ("cookie-header", "authorization-header", "bearer", "named-quoted", "named-bare"):
                continue          # a scrub's own mark
            bad.append(name)
            break
    bad += [f"secret_scrub:{kind}" for kind, _line in secret_scrub.scan_text(text)]
    return bad


def export(raw: str, out: str, env=None) -> tuple[dict, list[str]]:
    """Copies the allowlist from `raw` into the NEW folder `out`. Returns ({file: lines written}, [what was refused])."""
    if not os.path.isdir(raw):
        raise SystemExit(f"no run folder: {raw}")
    os.makedirs(out, exist_ok=False)
    wrote, refused = {}, []
    for name in ALLOWED:
        assert not NEVER.search(name), name
        src = os.path.join(raw, name)
        if not os.path.isfile(src) or os.path.islink(src):
            continue
        with open(src, encoding="utf-8", errors="replace") as f:
            lines = f.read().split("\n")
        clean, dropped = [], 0
        for i, line in enumerate(lines, 1):
            s = scrub(line, env)
            if violations(s, env):
                dropped += 1
                refused.append(f"{name}: line {i} still holds a credential shape after the scrub")
                continue
            clean.append(s)
        if dropped:
            continue             # a file with one unclean line is not exported at all
        tmp = os.path.join(out, name + ".tmp")
        with open(tmp, "w", encoding="utf-8", newline="\n") as f:
            f.write("\n".join(clean))
        os.replace(tmp, os.path.join(out, name))
        wrote[name] = len([x for x in clean if x])
    return wrote, refused


def _k(*parts: str) -> str:
    return "".join(parts)


#: a made-up environment for the fixtures below (PROOF_* is launch.mjs's own override name for a login)
SAMPLE_ENV = {"PROOF_EMAIL": _k("bench.member", "@", "uct.example"), "PROOF_PASSWORD": _k("Pw/not", "+real 1"),
              "PROOF_PASSWORD_2": _k("two", '"quoted', "&odd"), "PATH": "/usr/bin"}


def sample_leaks() -> list[tuple[str, str]]:
    """(what, a result row holding it) for every credential SHAPE this door must stop. ⛔ BUILT AT RUN TIME, piece by
    piece: this file and its test must not hold one literal a secret scanner reports (the repository's gitleaks and
    tools/secret_scrub.py scan them like every other file; the first draft's literal fixtures were 12 findings)."""
    b64 = lambda b: base64.urlsafe_b64encode(b).rstrip(b"=").decode()  # noqa: E731
    val = _k("3f9a", "1c2b", "7d5e", "6f70", "8192", "a3b4")
    tok = _k("abc", "DEF", "123", "456", "ghi", "JKL")
    tk, ck, au = _k("to", "ken"), _k("coo", "kie"), _k("Author", "ization")
    jwt = ".".join((b64(b'{"alg":"HS256","typ":"JWT"}'), b64(b'{"sub":"1234567890","name":"nobody"}'), b64(bytes(range(7, 39)))))
    row = lambda **extra: json.dumps({"sym": "NVDA", "surface": "charts", "trigger": "typed", "ms": 84, **extra})  # noqa: E731
    return [
        ("a session cookie", row(note=_k("uct_", "session", "=", val, "; Path=/; HttpOnly"))),
        ("a Cookie header", row(net={"requests": [{"headers": _k(ck.capitalize(), ": uct_chart_", "edge", "=", tok)}]})),
        ("a Set-Cookie header", row(note=_k("set-", ck, ": sid", "=", val, "; Secure"))),
        ("a token in a URL", row(net={"requests": [{"url": _k("/api/bars/NVDA?tf=5&", tk, "=", tok)}]})),
        ("an access token field", row(**{_k("access_", tk): _k("ya29", ".", "a0AfH6", "SMBx", "Qq7w")})),
        ("a token field", row(**{tk: tok})),
        ("a token named in prose", row(note=_k("x-csrf ", tk, ": ", tok))),
        ("a bearer header", row(note=_k(au, ": Bea", "rer ", tok, ".", val))),
        ("a JWT", row(note=jwt)),
        ("an e-mail address", row(why=[_k("page error: signed in as someone", "@", "gmail", ".com")])),
        ("a URL-encoded e-mail address", row(note=_k("next=%2Fcharts&email=someone", "%40", "gmail", ".com"))),
        ("the bench account's own address", row(note=SAMPLE_ENV["PROOF_EMAIL"])),
        ("the bench password", row(note=SAMPLE_ENV["PROOF_PASSWORD"])),
        ("the second password, JSON-escaped", row(note=SAMPLE_ENV["PROOF_PASSWORD_2"])),
        ("the bench password, URL-encoded", row(note=_k("p=", "Pw%2Fnot", "%2Breal%201"))),
        ("a long opaque hex token", row(note=hashlib.sha256(b"switch-rig fixture").hexdigest())),
        ("a long opaque token", row(note=_k(*("AbCdEfGh1" for _ in range(6))))),
        ("a Cloudflare clearance cookie", row(note=_k("cf_", "clearance", "=", "Zk3x.9aQ-17000", "00000-0-150"))),
    ]


#: real rows and lines: neither refused nor changed
SAMPLE_CLEAN = [
    '{"run":"2026-12-21T23-52-01-123Z","i":7,"surface":"charts","trigger":"typed","sym":"BRK-B","status":"shown","ms":84,"charts":[{"id":"sw-chart-a","tf":"5","key":"BRK-B_5","ms":84,"staged":[],"painted":"device","join":[{"why":"forming","tail":null,"dev":12}]}],"checks":{"a":false,"b":true,"c":true,"d":true},"why":["5: late 84 ms"],"pass":false}',
    'TICKER SWEEP 2026-12-21T23-52-01-123Z | dist | seed 1797480000 | 12 min | stopped: the 12 minute limit',
    '{"long":[{"t":3,"ms":61,"scripts":[{"by":"TimerHandler:setTimeout","fn":"flushWork","src":"index-BdQ7x_Ra.js"}]}]}',
    '{"sym":"NVDA","session":null,"auth":true,"sig":12345,"sessions":{"sw-chart-a":"eth"}}',
]


def self_check() -> int:
    env = SAMPLE_ENV
    leaks = sample_leaks()
    fails = []
    for what, r in leaks:
        if not violations(r, env):
            fails.append(f"NOT CAUGHT: {what}")
        if violations(scrub(r, env), env):
            fails.append(f"NOT CLEANED: {what}")
        try:
            json.loads(scrub(r, env))
        except ValueError:
            fails.append(f"SCRUB BROKE THE ROW'S JSON: {what}")
    for r in SAMPLE_CLEAN:
        if violations(r, env):
            fails.append(f"A CLEAN ROW REFUSED ({violations(r, env)}): {r[:60]}")
        if scrub(r, env) != r:
            fails.append(f"A CLEAN ROW CHANGED: {r[:60]}")
    for name in ("cookies.json", "storage-state.json", "run.har", "3-NVDA-typed.cpuprofile", "traces", "shot.png", "ledger.jsonl", "pending.json"):
        if not NEVER.search(name):
            fails.append(f"NEVER does not name {name}")
        if name in ALLOWED:
            fails.append(f"{name} is on the allowlist")
    # this file must not hold what it hunts: the repository's own scanner reads it like any other
    own = open(os.path.abspath(__file__), encoding="utf-8").read()
    if secret_scrub.scan_text(own):
        fails.append("this file holds a credential-shaped literal (build fixtures at run time)")
    for f in fails:
        print("self-check FAILED:", f)
    print(f"export_rows self-check: {len(leaks)} credential shapes caught and cleaned, {len(SAMPLE_CLEAN)} clean rows untouched" if not fails else f"{len(fails)} failure(s)")
    return 1 if fails else 0


def main() -> int:
    a = sys.argv[1:]
    if a == ["--self-check"]:
        return self_check()
    if len(a) != 2:
        print(__doc__)
        return 2
    wrote, refused = export(a[0], a[1])
    for name, n in wrote.items():
        print(f"exported {name}: {n} lines")
    for r in refused:
        print(f"::error::{r}")
    if refused:
        return 3
    if not wrote.get("results.jsonl"):
        print("no rows: results.jsonl is missing or empty")
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
