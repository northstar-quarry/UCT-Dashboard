"""The speed rig's CANDIDATE BUILD helpers (2026-11-28, the workflow's build_ref / base_ref): the VITE_* constants a
candidate front end is built with, and the record of what was built.

    python scripts/proofs/speed-rig/vite_env.py env [--extra K=V,K=V] [--dockerfile <candidate>/Dockerfile.web]
        prints KEY=VALUE lines: vite-env.json (production's values) with --extra laid over them (the B side's own
        flags, for an A/B of a flag). Refuses a key that is not VITE_[A-Z0-9_]+, a value that is not a short flag
        (0, 1, empty or [A-Za-z0-9._:-] at most 16), a name that reads as a credential (TOKEN/KEY/SECRET/PASSWORD), and, with --dockerfile, a key that Dockerfile.web does not declare as an ARG (it
        could never reach production's build, so a candidate built with it measures a build nobody can ship).
    python scripts/proofs/speed-rig/vite_env.py meta <dist> --side B --ref <ref> --sha <sha> [--env-keys K,K]
        writes <dist>/build-meta.json (side, ref, commit, entry script, the VITE_* names) and prints it. When the
        commit IS production's web commit (/build.json), the candidate's build must be production's: the same entry
        script name (byte-identical), or, since vite.config's uctBuiltAt() (2026-12-09) inlines each build's own time
        so two builds of one commit never share a name, every chunk reachable from index.html equal to production's
        once that one time and the content hashes in file names are set aside (deep_parity). A mismatch means
        vite-env.json has drifted from Railway or the install differs (exit 1: the numbers would measure another build).
    python scripts/proofs/speed-rig/vite_env.py --self-check
Standard library only. Never handles a secret: a value that is not a short flag is refused, never printed.
"""
from __future__ import annotations

import json
import os
import re
import sys
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
KEY = re.compile(r"VITE_[A-Z0-9_]+")
#: a build FLAG: 0, 1, empty, or a short word (2026-11-28 audit: never a credential, which is longer)
VALUE = re.compile(r"[A-Za-z0-9._:-]{0,16}")
#: a name that says it holds a credential is refused outright, whatever its value (the audit's rule)
SECRETISH = re.compile(r"TOKEN|KEY|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTH", re.I)
ENTRY = re.compile(r"/assets/index-[\w-]+\.js")
UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36"


def base() -> str:
    return os.environ.get("UCT_PROOF_BASE", "https://uctintelligence.com")


def declared(dockerfile_text: str) -> dict[str, str]:
    """{VITE name: its ARG default ('' when none)} for every `ARG VITE_*` Dockerfile.web declares."""
    return {m.group(1): (m.group(2) or "").strip().strip('"') for m in re.finditer(r"^ARG\s+(VITE_[A-Z0-9_]+)(?:=(\S*))?", dockerfile_text, re.M)}


def build_env(base_env: dict, extra: str = "", dockerfile_text: str | None = None) -> dict:
    env = dict(base_env)
    # ⛔ an error names an item's POSITION and LENGTH, never its text (a mistyped credential must not reach the log)
    for i, part in enumerate([p.strip() for p in (extra or "").split(",") if p.strip()], 1):
        k, sep, v = part.partition("=")
        if not sep:
            raise ValueError(f"build_env item {i} ({len(part)} characters) is not KEY=VALUE")
        env[k.strip()] = v.strip()
    for i, (k, v) in enumerate(env.items(), 1):
        if not KEY.fullmatch(k):
            raise ValueError(f"name {i} ({len(k)} characters) is not a VITE_* name")
        if SECRETISH.search(k):
            raise ValueError(f"name {i} ({len(k)} characters) reads as a credential (TOKEN/KEY/SECRET/PASSWORD): never a build flag here")
        if not isinstance(v, str) or not VALUE.fullmatch(v):
            raise ValueError(f"the value of name {i} ({len(str(v))} characters) is not a short flag (refused, not printed)")
    if dockerfile_text is not None:
        decl = declared(dockerfile_text)
        missing = sorted(set(env) - set(decl))
        if missing:
            raise ValueError(f"{len(missing)} name(s) not declared as an ARG in the candidate's Dockerfile.web (never in a production build)")
        # ⛔ EVERY declared ARG is SET in production's build, empty when Railway leaves it unset: Dockerfile.web's
        # `ENV VITE_X=$VITE_X` exports each one, so vite inlines '' where an unset variable would inline undefined. The
        # bundle (and its content-hashed entry) then differs from production's even with every flag equal: measured
        # 2026-11-28, the same commit built here without them hashed index-Dxho7ZLT.js against production's
        # index-Dbeet4b5.js (the parity check's MISMATCH). So a declared ARG Railway leaves unset gets its ARG default.
        for k, v in decl.items():
            if k not in env:
                # a credential-named ARG (VITE_PICOVOICE_ACCESS_KEY) is filled only EMPTY, as an unset one builds
                # ⚠️ PARITY RISK: if Railway ever SETS VITE_PICOVOICE_ACCESS_KEY, production's bundle inlines the key and no
                # candidate's does (the rig never handles a credential): the parity check then reads MISMATCH even on
                # production's own commit, and the wake word is off in every candidate. Refusing is the right answer.
                if not VALUE.fullmatch(v) or (SECRETISH.search(k) and v):
                    raise ValueError(f"an ARG default ({len(v)} characters) is not a short flag (refused, not printed)")
                env[k] = v
    return env


def get(path: str) -> str:
    req = urllib.request.Request(base() + path, headers={"User-Agent": UA, "Accept": "text/html,application/json"})
    with urllib.request.urlopen(req, timeout=20) as r:
        return r.read().decode("utf-8", "replace")


#: an emitted asset a build references by name: `<name>-<8-char content hash>.js|css` (vite's assetFileNames/chunkFileNames)
ASSET_REF = re.compile(r"(?<![A-Za-z0-9_$.-])([A-Za-z0-9_$.-]+)-([A-Za-z0-9_-]{8})\.(js|css)(?![A-Za-z0-9_.])")
ISO = re.compile(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z")
MAX_ASSET = 16 << 20       # one production asset is read at most this far (the largest chunk is ~2 MB)
MAX_FETCHES = 4000         # a build holds ~1,250 scripts: past this the walk is refused, never unbounded


def get_bytes(path: str) -> bytes:
    req = urllib.request.Request(base() + path, headers={"User-Agent": UA, "Accept": "*/*"})
    with urllib.request.urlopen(req, timeout=30) as r:
        return r.read(MAX_ASSET + 1)


def _refs(text: str) -> list[tuple[str, str]]:
    """[(file name, its base name)] for every hashed asset the text names, in order."""
    return [(f"{m.group(1)}-{m.group(2)}.{m.group(3)}", f"{m.group(1)}.{m.group(3)}") for m in ASSET_REF.finditer(text)]


def _norm(text: str, built_at: str) -> str:
    """The text with its build's own time and every content hash in a file name set aside."""
    return ASSET_REF.sub(r"\1-H.\3", text.replace(built_at, "__UCT_BUILT_AT__"))


def deep_parity(dist: str, prod_html: str, cand_built_at: str, prod_built_at: str, fetch=None) -> dict:
    """Is the candidate's build production's but for the build time? (2026-12-21, the first same-commit CI dist read
    MISMATCH: index-DAPM0uWj.js vs production's index-C6-GEA5C.js for d2ee5740f8ad. Walked chunk by chunk, every one of
    1,624 assets was equal but UpdateReadyToast's `const x="<built_at>"`: the build time, re-hashing ~950 importers.)
    Walks the two builds' asset graphs in step from index.html: a pair with the SAME name is the same content (vite
    names it by a hash over its content and its imports), so only renamed assets are fetched from production and
    compared with both build times and all name hashes set aside. Returns {ok, compared, fetched, differ: [names]}."""
    fetch = fetch or (lambda name: get_bytes("/assets/" + name))
    if not (ISO.fullmatch(cand_built_at or "") and ISO.fullmatch(prod_built_at or "")):
        return {"ok": False, "compared": 0, "fetched": 0, "differ": ["(a build time is missing: nothing to set aside)"]}
    with open(os.path.join(dist, "index.html"), encoding="utf-8", errors="replace") as f:
        cand_html = f.read(1 << 20)
    tag = re.compile(r"/assets/[^\"'\s]+")
    pairs = list(zip([r for r in tag.findall(prod_html)], [r for r in tag.findall(cand_html)]))
    q = [(p.rsplit("/", 1)[1], c.rsplit("/", 1)[1]) for p, c in pairs]
    if len(tag.findall(prod_html)) != len(tag.findall(cand_html)):
        return {"ok": False, "compared": 0, "fetched": 0, "differ": ["index.html (its assets differ in number)"]}
    seen: set[str] = set()
    differ: list[str] = []
    fetched = 0
    while q:
        p, c = q.pop()
        if p in seen:
            continue
        seen.add(p)
        if p == c:
            continue   # one name, one content: the subtree under it is the same too
        if fetched >= MAX_FETCHES:
            return {"ok": False, "compared": len(seen), "fetched": fetched, "differ": [f"(walk refused past {MAX_FETCHES} fetches)"]}
        cp = os.path.join(dist, "assets", c)
        if not os.path.isfile(cp):
            differ.append(c)
            continue
        raw = fetch(p)
        fetched += 1
        if len(raw) > MAX_ASSET:
            differ.append(c)
            continue
        pt = raw.decode("utf-8", "replace")
        with open(cp, "rb") as f:
            ct = f.read(MAX_ASSET + 1).decode("utf-8", "replace")
        if _norm(pt, prod_built_at) != _norm(ct, cand_built_at):
            differ.append(c)
        pr, cr = _refs(pt), _refs(ct)
        if [b for _n, b in pr] != [b for _n, b in cr]:
            continue   # the texts differ (counted above), so their references cannot be paired
        q.extend((a, b) for (a, _x), (b, _y) in zip(pr, cr))
    differ = sorted(set(differ))
    return {"ok": not differ, "compared": len(seen), "fetched": fetched, "differ": differ}


def parity(sha: str, entry: str, prod_commit: str | None, prod_entry: str | None) -> dict:
    """Is this the production commit, and if so is the candidate's entry production's?"""
    same = bool(sha and prod_commit and (sha.startswith(prod_commit) or prod_commit.startswith(sha)))
    if not same:
        return {"productionCommit": prod_commit, "productionEntry": prod_entry, "sameCommit": False, "verdict": "n/a (another commit)"}
    ok = bool(prod_entry) and entry == prod_entry
    return {"productionCommit": prod_commit, "productionEntry": prod_entry, "sameCommit": True,
            "verdict": "MATCH" if ok else "MISMATCH: vite-env.json has drifted from production's build (or its install differs)"}


def meta(dist: str, side: str, ref: str, sha: str, env_keys: list[str]) -> tuple[dict, int]:
    ip = os.path.join(dist, "index.html")
    if os.path.getsize(ip) > 1 << 20:   # a vite index.html is a few KB: the candidate's file is never read unbounded
        raise SystemExit("refused: the build's index.html is larger than 1 MB")
    with open(ip, encoding="utf-8", errors="replace") as f:
        html = f.read(1 << 20)
    m = ENTRY.search(html)
    if not m:
        raise SystemExit(f"{dist}/index.html names no /assets/index-*.js: not a vite build")
    try:
        b = json.loads(get("/build.json"))
        prod_commit = str(b.get("commit") or "") or None
        prod_built_at = str(b.get("built_at") or "")
    except Exception:  # noqa: BLE001 -- a label; the parity is then 'n/a'
        prod_commit, prod_built_at = None, ""
    try:
        prod_html = get("/")
        pm = ENTRY.search(prod_html)
        prod_entry = pm.group(0) if pm else None
    except Exception:  # noqa: BLE001
        prod_html, prod_entry = "", None
    par = parity(sha, m.group(0), prod_commit, prod_entry)
    if par["sameCommit"] and prod_entry and par["verdict"].startswith("MISMATCH"):
        # ⭐ (2026-12-21) a different NAME is expected: each build inlines its own time (vite.config uctBuiltAt), which
        # re-hashes every importer. The verdict is the content's, the build time set aside.
        try:
            with open(os.path.join(dist, ".vite", "uct-built-at.json"), encoding="utf-8") as f:
                cand_built_at = str(json.load(f).get("built_at") or "")
        except (OSError, ValueError):
            cand_built_at = ""
        try:
            deep = deep_parity(dist, prod_html, cand_built_at, prod_built_at)
        except Exception as e:  # noqa: BLE001 -- a fetch that failed proves nothing either way: stays MISMATCH, named
            deep = {"ok": False, "compared": 0, "fetched": 0, "differ": [f"(walk failed: {type(e).__name__})"]}
        par["deep"] = deep
        if deep["ok"]:
            par["verdict"] = (f"MATCH: identical to production's build but for the build time ({deep['compared']} assets "
                              f"walked, {deep['fetched']} renamed ones compared)")
        else:
            par["verdict"] = (f"MISMATCH: {len(deep['differ'])} asset(s) differ from production's beyond the build time "
                              f"({', '.join(deep['differ'][:5])}): vite-env.json has drifted from production's build "
                              "(or its install differs)")
    rec = {"side": side, "ref": ref, "sha": sha, "label": f"{ref}@{sha[:12]}", "entry": m.group(0), "viteEnv": sorted(env_keys),
           "parity": par}
    tmp = os.path.join(dist, "build-meta.json.tmp")
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(rec, f, indent=1)
    os.replace(tmp, os.path.join(dist, "build-meta.json"))
    print(json.dumps(rec, indent=1))
    return rec, (1 if rec["parity"]["verdict"].startswith("MISMATCH") else 0)


def self_check() -> int:
    df = "ARG VITE_A\nARG VITE_B=1\nENV VITE_A=$VITE_A\n"
    ok = build_env({"VITE_A": "1"}, "VITE_B=0", df) == {"VITE_A": "1", "VITE_B": "0"}
    # a declared ARG the file leaves unset is set as production's build sets it: its default, else empty
    df2 = df + "ARG VITE_C\nARG VITE_D=1\n"
    ok = ok and build_env({"VITE_A": "1"}, "", df2) == {"VITE_A": "1", "VITE_B": "1", "VITE_C": "", "VITE_D": "1"}
    # a credential-named ARG with no default is filled empty (as production builds it), and a 16-char word passes
    ok = ok and build_env({"VITE_A": "x" * 16}, "", df + "ARG VITE_PICOVOICE_ACCESS_KEY\n").get("VITE_PICOVOICE_ACCESS_KEY") == ""
    for bad in (({"VITE_A": "1"}, "VITE_C=1", df), ({"VITE_A": "a b"}, "", None), ({"NODE_OPTIONS": "x"}, "", None),
                ({"VITE_A": "x" * 17}, "", None), ({}, "VITE_A", None), ({}, "VITE_API_KEY=1", None), ({}, "VITE_RENDER_TOKEN=ab", None),
                ({"VITE_DB_PASSWORD": ""}, "", None), ({"VITE_A": "1"}, "", df + "ARG VITE_X_SECRET=abc\n")):
        try:
            build_env(*bad)
            ok = False
            print(f"self-check FAILED: {bad} was not refused")
        except ValueError:
            pass
    shipped = json.load(open(os.path.join(HERE, "vite-env.json"), encoding="utf-8"))["env"]
    build_env(shipped)   # the shipped file itself passes its own rules
    p = parity("06c46c63fbd3", "/assets/index-X.js", "06c46c63fbd3d5d84b0c", "/assets/index-X.js")
    q = parity("06c46c63fbd3", "/assets/index-Y.js", "06c46c63fbd3d5d84b0c", "/assets/index-X.js")
    r = parity("ae0314c56142", "/assets/index-Y.js", "06c46c63fbd3d5d84b0c", "/assets/index-X.js")
    ok = ok and p["verdict"] == "MATCH" and q["verdict"].startswith("MISMATCH") and not r["sameCommit"]
    ok = ok and _deep_self_check()
    print(f"vite_env self-check: {'ok' if ok else 'FAILED'} (undeclared, spaced, non-VITE, long and bare values refused; parity told apart; "
          "the deep walk sets aside the build time and nothing else)")
    return 0 if ok else 1


def _deep_self_check() -> bool:
    """deep_parity on two tiny builds: equal but for the build time reads ok; a flag literal that differs does not."""
    import tempfile
    t1, t2 = "2026-12-21T16:57:54.586Z", "2026-12-21T17:09:26.935Z"
    prod = {"index-AAAAAAAA.js": f'import"./toast-BBBBBBBB.js";import"./flags-CCCCCCCC.js";',
            "toast-BBBBBBBB.js": f'const x="{t1}";', "flags-CCCCCCCC.js": 'const f="1";'}
    html = '<script type="module" src="/assets/index-{}.js"></script>'
    results = []
    for flag in ("1", "0"):
        with tempfile.TemporaryDirectory() as d:
            os.makedirs(os.path.join(d, "assets"))
            cand = {"index-DDDDDDDD.js": 'import"./toast-EEEEEEEE.js";import"./flags-' + ("CCCCCCCC" if flag == "1" else "FFFFFFFF") + '.js";',
                    "toast-EEEEEEEE.js": f'const x="{t2}";', "flags-" + ("CCCCCCCC" if flag == "1" else "FFFFFFFF") + ".js": f'const f="{flag}";'}
            for n, t in cand.items():
                with open(os.path.join(d, "assets", n), "w", encoding="utf-8") as f:
                    f.write(t)
            with open(os.path.join(d, "index.html"), "w", encoding="utf-8") as f:
                f.write(html.format("DDDDDDDD"))
            results.append(deep_parity(d, html.format("AAAAAAAA"), t2, t1, fetch=lambda n: prod[n].encode()))
    ok = results[0]["ok"] and results[0]["fetched"] == 2 and not results[1]["ok"] and results[1]["differ"] == ["flags-FFFFFFFF.js"]
    if not ok:
        print(f"self-check FAILED: deep_parity {results}")
    return ok


def main() -> int:
    a = sys.argv[1:]
    if "--self-check" in a:
        return self_check()
    opt = lambda k, d="": a[a.index(k) + 1] if k in a else d  # noqa: E731
    if a[:1] == ["env"]:
        df = opt("--dockerfile")
        shipped = json.load(open(os.path.join(HERE, "vite-env.json"), encoding="utf-8"))["env"]
        try:
            env = build_env(shipped, opt("--extra"), open(df, encoding="utf-8").read() if df else None)
        except ValueError as e:
            print(f"refused: {e}", file=sys.stderr)
            return 1
        for k in sorted(env):
            print(f"{k}={env[k]}")
        return 0
    if a[:1] == ["meta"] and len(a) > 1:
        _, code = meta(a[1], opt("--side"), opt("--ref"), opt("--sha"), [k for k in opt("--env-keys").split(",") if k])
        return code
    print(__doc__)
    return 1


if __name__ == "__main__":
    sys.exit(main())
