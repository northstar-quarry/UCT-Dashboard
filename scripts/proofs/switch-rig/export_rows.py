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

import json
import os
import re
import sys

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
    return text


def violations(text: str, env=None) -> list[str]:
    """The names of the credential shapes `text` holds (empty = clean). Independent of scrub(): it reads with the same
    patterns but never trusts that scrub ran, and `[redacted]` is the only value a named field may hold."""
    bad = []
    if any(v in text for v in secrets(env)):
        bad.append("a credential value of this environment")
    for name, pat, _repl in RULES:
        for m in pat.finditer(text):
            if R in m.group(0) and name in ("cookie-header", "authorization-header", "bearer", "named-quoted", "named-bare"):
                continue          # the scrub's own mark
            bad.append(name)
            break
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


def self_check() -> int:
    env = {"PROOF_EMAIL": "bench.person@example.internal", "PROOF_PASSWORD": "pw-Not/Real+1", "PROOF_PASSWORD_2": "second&secret"}
    bad_rows = [
        '{"sym":"NVDA","why":["page error: bench.person@example.internal"]}',
        '{"sym":"NVDA","net":{"requests":[{"url":"/api/bars/NVDA?tf=5&token=abcDEF123456"}]}}',
        '{"sym":"NVDA","note":"cookie: uct_session=0123456789abcdef; path=/"}',
        '{"sym":"NVDA","note":"Authorization: Bearer abc.def.ghi-123456"}',
        '{"sym":"NVDA","note":"eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.sflKxwRJSMeKKF2QT4"}',
        '{"sym":"NVDA","note":"someone@gmail.com"}',
        '{"sym":"NVDA","pw":"pw-Not/Real+1"}',
        '{"sym":"NVDA","u":"second%26secret"}',
        '{"sym":"NVDA","h":"9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"}',
        '{"sym":"NVDA","token":"abcd1234efgh"}',
        '{"sym":"NVDA","note":"x-csrf token: abcd1234efgh"}',
    ]
    ok_rows = [
        '{"run":"2026-12-21T23-52-01-123Z","i":7,"surface":"charts","trigger":"typed","sym":"BRK-B","status":"shown","ms":84,"charts":[{"id":"sw-chart-a","tf":"5","key":"BRK-B_5","ms":84,"staged":[],"painted":"device","join":[{"why":"forming","tail":null,"dev":12}]}],"checks":{"a":false,"b":true,"c":true,"d":true},"why":["5: late 84 ms"],"pass":false}',
        'TICKER SWEEP 2026-12-21T23-52-01-123Z | dist | seed 1797480000 | 12 min | stopped: the 12 minute limit',
        '{"long":[{"t":3,"ms":61,"scripts":[{"by":"TimerHandler:setTimeout","fn":"flushWork","src":"index-BdQ7x_Ra.js"}]}]}',
        '{"sym":"NVDA","session":null,"auth":true,"sig":12345,"sessions":{"sw-chart-a":"eth"}}',
    ]
    fails = []
    for r in bad_rows:
        if not violations(r, env):
            fails.append(f"NOT CAUGHT: {r[:60]}")
        if violations(scrub(r, env), env):
            fails.append(f"NOT CLEANED: {r[:60]}")
        try:
            json.loads(scrub(r, env))
        except ValueError:
            fails.append(f"SCRUB BROKE THE ROW'S JSON: {r[:60]}")
    for r in ok_rows:
        if violations(r, env):
            fails.append(f"A CLEAN ROW REFUSED ({violations(r, env)}): {r[:60]}")
        if scrub(r, env) != r:
            fails.append(f"A CLEAN ROW CHANGED: {r[:60]}")
    for name in ("cookies.json", "storage-state.json", "run.har", "3-NVDA-typed.cpuprofile", "traces", "shot.png", "ledger.jsonl", "pending.json"):
        if not NEVER.search(name):
            fails.append(f"NEVER does not name {name}")
        if name in ALLOWED:
            fails.append(f"{name} is on the allowlist")
    for f in fails:
        print("self-check FAILED:", f)
    print(f"export_rows self-check: {len(bad_rows)} credential shapes caught and cleaned, {len(ok_rows)} clean rows untouched" if not fails else f"{len(fails)} failure(s)")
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
