"""The speed rig's TICKER LEDGER: every ticker any speed run used, shared by the owner-PC rig and the cloud rig.

Owner rule (2026-11-27): "The 50 test tickers need to change each test and have to be different for every test", so
every pass measures COLD names (never opened by an earlier run, so no edge, origin or device copy is warm for it).
Parallel passes of one sweep must not share a ticker either.
THE REUSE WINDOW (the lead, 2026-11-28, when 199 runs had used 2,268 of the 2,269-ticker pool in ten hours and every
sweep was refused): plan.py hands out every never-used ticker first, then a ticker whose last run is older than
plan.REUSE_AFTER_DAYS (2 since 2026-11-29; it was 14). The browser side of a reused name is cold (every pass's profile is fresh); the server side
may be warm, so the run records its reused names (`reused`) and grade.py grades them apart.
THE POOL (`repool`, 2026-11-28): the app's whole listed universe (/api/ticker-universe = api/data/cap_universe.json,
~3.6k $300M+ symbols), most liquid first (its `pop` rank), WITHOUT the ETFs and indexes (production's classifier,
/api/ticker-types/etf-index-symbols, signed in as the bench member, plus api/data/prebuilt_etfs.json: a fund's chart
is not a stock's), the delisted names (api/data/delisted_tickers*.json) and the rig's own fixed tickers (RIG_FIXED:
the board's start symbol). It was the liquid subset of that universe ($5 and $5M a day: 2,269).
THE WIDE POOL (2026-11-28, evening: 330 runs had used 3,409 of that 3,412-name pool and every sweep was refused):
repool also takes every COMMON SHARE the app's own symbol index knows, by Massive's RAW type CS or ADRC (the breadth
universe's population; /api/ticker-universe/common-stocks: never the normalised "stock" label, which also covers units,
warrants, rights and preferreds), on NYSE, NASDAQ or NYSE American. Those names follow the cap universe's in the pool
(most liquid first stays true for the cap universe; the rest A-Z) and are listed in `pool.wide` ("outside the cap
universe": the sweep report reads them apart). A cap-universe name the index POSITIVELY types as something else leaves
with the funds; one it has no type for stays. Refused: an index that is not ready, or whose common shares cover under
COMMON_COVER_MIN of the cap universe's names it did not type otherwise. COLD STAYS COLD: a repool keeps every run, so
a ticker any run used stays used; only names no run ever opened are new. `--cap-only` builds the old pool.

WHERE IT LIVES: one commit on the ref `refs/speed-rig/ledger` of this repository (NOT a branch: no workflow runs on
it, nothing deploys, branch rules do not apply), holding `ledger.json`:
    {"version": 1,
     "pool": {"built": <iso>, "rule": <text>, "tickers": [symbols, most liquid first]},
     "runs": [{"id": <unique>, "at": <iso>, "source": "cloud" | "pc", "tickers": [...]}, ...]}
Tickers only: no prices, no volumes, no account data. The repo is public, so the ledger is readable by anyone.

WRITES ARE COMPARE-AND-SWAP. A new ledger is a commit whose parent is the commit it was read from, pushed WITHOUT
force: git refuses a push that is not a fast-forward, so a writer that lost a race re-reads and tries again, and two
sweeps can never hand out the same ticker. A ticker is recorded BEFORE it is used.

    python scripts/proofs/speed-rig/ledger.py show                    # pool size, used, free
    python scripts/proofs/speed-rig/ledger.py sync --local C:/uct-runs/rig/used_tickers.json
        # union of the PC ledger and the shared one, written to BOTH (run it before and after a PC run)
    python scripts/proofs/speed-rig/ledger.py seed --local <used_tickers.json> --pool <liquid_pool.json>
        # first creation of the ref (refuses when it exists)
    python scripts/proofs/speed-rig/ledger.py repool [--dry] [--etf-file F]
        # a new pool (THE POOL above); the runs are kept as they are. Signs in as BENCH_EMAIL / BENCH_PASSWORD for the
        # ETF list (or --etf-file: a JSON list), never prints either.
    python scripts/proofs/speed-rig/ledger.py --self-check

Standard library only. Exit 0 ok, 1 refused, 2 could not reach git.
"""
from __future__ import annotations

import argparse
import glob
import http.cookiejar
import json
import os
import random
import re
import subprocess
import urllib.request
import sys
import tempfile
import time
from datetime import datetime, timezone

REF = "refs/speed-rig/ledger"
FILE = "ledger.json"
HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", "..", ".."))
UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36"
#: tickers the rig itself opens on every pass (rig.mjs: the board's colour group A starts on SPY), never handed out
RIG_FIXED = {"SPY"}
SYMBOL = re.compile(r"[A-Z][A-Z0-9.\-]{0,9}")


class Conflict(Exception):
    """The ref moved between the read and the write: re-read and try again."""


class GitError(Exception):
    pass


def _git(args: list[str], *, git_dir: str | None, stdin: bytes | None = None, env: dict | None = None) -> bytes:
    cmd = ["git"] + (["--git-dir", git_dir] if git_dir else []) + args
    e = dict(os.environ)
    e.update({"GIT_AUTHOR_NAME": e.get("GIT_AUTHOR_NAME", "speed-rig"), "GIT_AUTHOR_EMAIL": e.get("GIT_AUTHOR_EMAIL", "speed-rig@users.noreply.github.com"),
              "GIT_COMMITTER_NAME": e.get("GIT_COMMITTER_NAME", "speed-rig"), "GIT_COMMITTER_EMAIL": e.get("GIT_COMMITTER_EMAIL", "speed-rig@users.noreply.github.com"),
              "GIT_TERMINAL_PROMPT": "0"})
    if env:
        e.update(env)
    p = subprocess.run(cmd, input=stdin, capture_output=True, env=e, timeout=180)
    if p.returncode != 0:
        err = (p.stderr or b"").decode("utf-8", "replace").strip()
        # (2026-11-29, sweep 46289451982 refused at plan) `push --porcelain` prints the per-ref status (`!  c:ref
        # [rejected] (fetch first)`, `[remote rejected] (cannot lock ref ...)`) on STDOUT; stderr then holds only
        # "failed to push some refs" when git prints no advice (CI). The status is kept so a lost race is classified.
        out = (p.stdout or b"").decode("utf-8", "replace").strip()
        raise GitError(f"git {args[0]} failed ({p.returncode}): {err[:400]}" + (f" | {out[-400:]}" if out else ""))
    return p.stdout


def now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def empty() -> dict:
    return {"version": 1, "pool": {"built": None, "rule": None, "tickers": []}, "runs": []}


def used(ledger: dict, reuse_after_days: float | None = None, at: datetime | None = None) -> set[str]:
    """Every ticker the ledger says was used. With reuse_after_days (an OWNER decision; default never), a run older
    than that many days no longer reserves its tickers."""
    at = at or datetime.now(timezone.utc)
    out = set()
    for r in ledger.get("runs", []):
        if reuse_after_days is not None:
            try:
                t = datetime.fromisoformat(str(r.get("at")).replace("Z", "+00:00"))
                if t.tzinfo is None:
                    t = t.replace(tzinfo=timezone.utc)
                if (at - t).total_seconds() > reuse_after_days * 86400:
                    continue
            except ValueError:
                pass
        out.update(str(x).upper() for x in r.get("tickers", []))
    return out


def merge(a: dict, b: dict) -> dict:
    """The union of two ledgers: every run of either (by id), the pool of the one built later."""
    out = empty()
    pa, pb = a.get("pool") or {}, b.get("pool") or {}
    out["pool"] = pa if str(pa.get("built") or "") >= str(pb.get("built") or "") else pb
    seen = {}
    for r in list(a.get("runs", [])) + list(b.get("runs", [])):
        rid = str(r.get("id"))
        if rid not in seen:
            seen[rid] = {"id": rid, "at": r.get("at"), "source": r.get("source", "pc"), "tickers": [str(x).upper() for x in r.get("tickers", [])]}
            if r.get("reused"):   # which of them a run took past the reuse window (plan.allocate): kept through every merge
                seen[rid]["reused"] = [str(x).upper() for x in r["reused"]]
    out["runs"] = sorted(seen.values(), key=lambda r: (str(r.get("at") or ""), r["id"]))
    return out


def read(git_dir: str | None = None, remote: str = "origin") -> tuple[str | None, dict]:
    """(commit sha, ledger) of the shared ledger as the remote holds it now; (None, empty) when the ref does not exist."""
    line = _git(["ls-remote", remote, REF], git_dir=git_dir).decode().strip()
    if not line:
        return None, empty()
    # into a local cache ref (never FETCH_HEAD: a shared object store may have other sessions using that)
    local = "refs/speed-rig-cache/ledger"
    _git(["fetch", "--quiet", "--no-tags", "--no-write-fetch-head", remote, f"+{REF}:{local}"], git_dir=git_dir)
    sha = _git(["rev-parse", local], git_dir=git_dir).decode().strip()
    body = _git(["cat-file", "blob", f"{sha}:{FILE}"], git_dir=git_dir)
    return sha, json.loads(body.decode("utf-8"))


def write(ledger: dict, parent: str | None, message: str, git_dir: str | None = None, remote: str = "origin") -> str:
    """Push `ledger` as a commit on `parent`. Raises Conflict when the ref moved (or exists, for parent=None)."""
    blob = _git(["hash-object", "-w", "--stdin"], git_dir=git_dir, stdin=(json.dumps(ledger, indent=1) + "\n").encode("utf-8")).decode().strip()
    tree = _git(["mktree"], git_dir=git_dir, stdin=f"100644 blob {blob}\t{FILE}\n".encode()).decode().strip()
    args = ["commit-tree", tree, "-m", message] + (["-p", parent] if parent else [])
    commit = _git(args, git_dir=git_dir).decode().strip()
    try:
        _git(["push", "--porcelain", remote, f"{commit}:{REF}"], git_dir=git_dir)   # no --quiet: it hides the porcelain status a lost race is read from
    except GitError as e:
        if push_lost_race(str(e)) or _ref_moved(parent, git_dir, remote):
            raise Conflict(str(e)) from e
        raise
    return commit


def _ref_moved(parent: str | None, git_dir: str | None, remote: str) -> bool:
    """(2026-11-29, CI) the ground truth of a lost race, whatever git printed: the remote ref is no longer `parent`
    (or, for a first write, it exists). Git's own text differs by version and by --quiet/advice settings."""
    try:
        line = _git(["ls-remote", remote, REF], git_dir=git_dir).decode().strip()
    except GitError:
        return False
    now_sha = line.split()[0] if line else None
    return now_sha != parent


#: a push refused because another writer moved the ref first (retry: re-read, re-apply); never a refusal of the writer
_RACE = ("[rejected]", "non-fast-forward", "fetch first", "stale info", "already exists", "cannot lock ref",
         "incorrect old value", "failed to update ref", "reference already exists")
_NOT_A_RACE = ("permission", "denied", "protected", "authentication", "403", "401", "not found")


def push_lost_race(text: str) -> bool:
    """Did this failed push lose a race (another sweep wrote the ledger first)? A refusal of the writer is not one."""
    t = text.lower()
    if any(x in t for x in _NOT_A_RACE):
        return False
    return any(x in t for x in _RACE) or ("[remote rejected]" in t and "hook declined" not in t)


def update(fn, message: str, git_dir: str | None = None, remote: str = "origin", tries: int = 12):
    """Read, apply fn(ledger) -> (new ledger, result), write; on a lost race re-read and apply again."""
    last = None
    for _ in range(tries):
        sha, led = read(git_dir, remote)
        new, result = fn(json.loads(json.dumps(led)))
        try:
            commit = write(new, sha, message, git_dir, remote)
            return commit, new, result
        except Conflict as e:
            last = e
            # concurrent sweeps plan in the same seconds: a short jittered wait so the retries do not collide again
            time.sleep(random.uniform(0.2, 1.5))
            continue
    raise Conflict(f"the ledger kept moving ({tries} tries): {last}")


def _local_to_shared(local: dict) -> dict:
    """The PC rig's used_tickers.json ({"runs": [{"id", "at", "tickers", ...}]}) as a shared ledger."""
    out = empty()
    out["runs"] = [{"id": str(r.get("id")), "at": r.get("at"), "source": "pc", "tickers": [str(x).upper() for x in r.get("tickers", [])],
                    **({"reused": [str(x).upper() for x in r["reused"]]} if r.get("reused") else {})}
                   for r in local.get("runs", [])]
    return out


def _write_local(path: str, shared: dict, local: dict) -> None:
    """Add the shared ledger's runs to the PC ledger (its own runs kept verbatim, fields and all); temp file + replace."""
    have = {str(r.get("id")) for r in local.get("runs", [])}
    add = [{"id": r["id"], "at": r.get("at"), "source": r.get("source"), "tickers": r.get("tickers", []),
            **({"reused": r["reused"]} if r.get("reused") else {})}
           for r in shared.get("runs", []) if r["id"] not in have]
    local = dict(local)
    local["runs"] = list(local.get("runs", [])) + add
    fd, tmp = tempfile.mkstemp(prefix=".used_tickers.", dir=os.path.dirname(os.path.abspath(path)))
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump(local, f, indent=1)
    os.replace(tmp, path)


def _pool_from_file(path: str) -> dict:
    p = json.load(open(path, encoding="utf-8"))
    rows = p.get("tickers", [])
    syms = [r["s"] for r in sorted(rows, key=lambda r: -(r.get("dv") or 0))] if rows and isinstance(rows[0], dict) else [str(x) for x in rows]
    return {"built": p.get("built") or now(), "rule": p.get("rule"), "tickers": syms}


def build_pool(universe: list[str], pop: list[int], etf_index: set[str], delisted: set[str], fixed: set[str]) -> tuple[list[str], dict]:
    """(the pool, most liquid first: pop rank 1 first, unranked (0) last, then A-Z; the count each rule excluded)."""
    rank = {str(s).upper(): (pop[i] if i < len(pop) and isinstance(pop[i], int) and pop[i] > 0 else 10 ** 9) for i, s in enumerate(universe)}
    out, dropped = [], {"etfOrIndex": 0, "delisted": 0, "rigFixed": 0, "notASymbol": 0}
    for sym in sorted(rank, key=lambda s: (rank[s], s)):
        if not SYMBOL.fullmatch(sym):
            dropped["notASymbol"] += 1
        elif sym in fixed:
            dropped["rigFixed"] += 1
        elif sym in etf_index:
            dropped["etfOrIndex"] += 1
        elif sym in delisted:
            dropped["delisted"] += 1
        else:
            out.append(sym)
    return out, dropped


def _http(opener, base: str, path: str, body: dict | None = None, timeout: float = 60):
    req = urllib.request.Request(base + path, data=None if body is None else json.dumps(body).encode(), method="GET" if body is None else "POST",
                                 headers={"User-Agent": UA, "Accept": "application/json", **({} if body is None else {"Content-Type": "application/json"})})
    with opener.open(req, timeout=timeout) as r:
        return r.status, json.loads(r.read().decode("utf-8") or "null")


def repo_excluded() -> tuple[set[str], set[str], set[str]]:
    """(the repo's prebuilt ETFs, its delisted names, the symbols the bench boards name)."""
    def load(rel):
        try:
            return json.load(open(os.path.join(ROOT, rel), encoding="utf-8"))
        except (OSError, ValueError):
            raise SystemExit(f"repool needs {rel} (a sparse checkout must include api/data/)")
    etfs = {str(x).upper() for x in load("api/data/prebuilt_etfs.json")}
    dl = {str(r.get("ticker") or "").upper() for f in ("api/data/delisted_tickers.json", "api/data/delisted_tickers_bulk.json") for r in load(f)}
    boards = set()
    for f in glob.glob(os.path.join(HERE, "boards", "*.json")):
        boards |= set(re.findall(r'"(?:sym|symbol|ticker)"\s*:\s*"([A-Z][A-Z0-9.\-]{0,9})"', open(f, encoding="utf-8").read()))
    return etfs, dl - {""}, boards


#: the exchanges a pool name may list on (an OTC or Cboe common share is left out)
STOCK_EXCHANGES = {"NYSE", "NASDAQ", "NYSE American"}
#: the share of the cap universe's names (those the index did not type as something else) the index's common shares must
#: cover: under it, the index is partial (a pod mid-build, a fallback) and the pool would lose real names
COMMON_COVER_MIN = 0.95


def _get_json_retry(opener, base: str, path: str, timeout: float = 120, tries: int = 2, backoff_s: float = 20.0):
    """GET with ONE backoff retry on a 429 or a 5xx (a repool never aborts on one refusal)."""
    import urllib.error
    for k in range(tries):
        try:
            return _http(opener, base, path, timeout=timeout)
        except urllib.error.HTTPError as e:
            if k + 1 < tries and (e.code == 429 or e.code >= 500):
                time.sleep(backoff_s)
                continue
            return e.code, None
    return None, None


def common_shares(body, cap: list) -> tuple:
    """(the index's common shares on a stock exchange, the symbols it POSITIVELY typed as something else) from a
    /api/ticker-universe/common-stocks answer; refuses an answer that is not ready or does not cover the cap universe."""
    if not isinstance(body, dict) or body.get("ready") is not True or not body.get("rows"):
        raise SystemExit("repool: /api/ticker-universe/common-stocks is not ready (the index has no raw types yet): refusing a wide pool")
    rows = [r for r in body["rows"] if isinstance(r, (list, tuple)) and len(r) >= 2]
    stocks = {str(r[0]).upper() for r in rows if r[1] in STOCK_EXCHANGES}
    allc = {str(r[0]).upper() for r in rows}
    other = {str(x).upper() for x in (body.get("other") or [])}
    base = {str(x).upper() for x in cap} - other
    cover = len(base & allc) / max(1, len(base))
    if cover < COMMON_COVER_MIN:
        raise SystemExit(f"repool: the index's common shares cover {cover:.1%} of the cap universe's {len(base)} names not typed otherwise "
                         f"(under {COMMON_COVER_MIN:.0%}): a partial index, refusing a pool that would lose real names")
    return stocks, other

def fetch_pool(base: str, etf_file: str | None, wide: bool = True) -> dict:
    """The new pool from production's own lists (THE POOL above); credentials from the environment, never printed."""
    opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
    st, uni = _http(opener, base, "/api/ticker-universe")
    if st != 200 or not isinstance(uni, dict) or not uni.get("symbols"):
        raise SystemExit(f"/api/ticker-universe answered {st}")
    etf, etf_src, email, pw = set(), "the symbol index's raw types", None, None
    stocks, other = None, set()
    if wide:
        st, body = _get_json_retry(opener, base, "/api/ticker-universe/common-stocks")
        if st != 200:
            raise SystemExit(f"/api/ticker-universe/common-stocks answered {st}")
        stocks, other = common_shares(body, uni["symbols"])
    if etf_file:
        etf = {str(x).upper() for x in json.load(open(etf_file, encoding="utf-8"))}
        etf_src = f"file {os.path.basename(etf_file)}"
    else:
        email, pw = os.environ.get("BENCH_EMAIL"), os.environ.get("BENCH_PASSWORD")
        if not (email and pw) and wide:
            email = None
        elif not (email and pw):
            raise SystemExit("repool needs BENCH_EMAIL / BENCH_PASSWORD (the ETF list is signed-in) or --etf-file")
    if not etf_file and email:
        st, _ = _http(opener, base, "/api/auth/login", {"email": email, "password": pw})
        if st != 200:
            raise SystemExit(f"sign-in refused ({st})")
        try:
            st, j = _http(opener, base, "/api/ticker-types/etf-index-symbols", timeout=240)   # a bulk read: slow on a cold pod
        finally:
            try:
                _http(opener, base, "/api/auth/logout", {})
            except Exception:  # noqa: BLE001 -- the session expires on its own
                pass
        if st != 200 or not isinstance(j, dict) or not j.get("symbols"):
            raise SystemExit(f"/api/ticker-types/etf-index-symbols answered {st}: refusing a pool that cannot leave the funds out")
        etf = {str(x).upper() for x in j["symbols"]}
        etf_src = f"/api/ticker-types/etf-index-symbols ({len(etf)})"
    prebuilt, delisted, boards = repo_excluded()
    return assemble_pool(uni, stocks, etf | prebuilt, delisted, RIG_FIXED | boards, etf_src, other)


def assemble_pool(uni: dict, stocks: set[str] | None, etf: set[str], delisted: set[str], fixed: set[str], etf_src: str, other=frozenset()) -> dict:
    """The pool: the cap universe (liquid first), then (wide) the symbol index's other common shares A-Z. A cap-universe
    name in `other` (the index POSITIVELY typed it as something else) is left out with the funds; a name the index has
    no type for stays. `wide` lists the names from outside the cap universe (the sweep report reads them apart)."""
    cap = [str(x).upper() for x in uni["symbols"]]
    not_stock = set(other) & set(cap)
    tickers, dropped = build_pool(cap, uni.get("pop") or [], etf | not_stock, delisted, fixed)
    extra = []
    if stocks is not None:
        have = set(cap)
        more, d2 = build_pool(sorted(stocks - have), [], etf, delisted, fixed)
        extra = more
        dropped = {k: dropped[k] + d2[k] for k in dropped}
    rule = (f"/api/ticker-universe (cap_universe, $300M+) by liquidity rank" + (", then every other common share of "
            "/api/ticker-universe/common-stocks (Massive raw type CS/ADRC on NYSE/NASDAQ/NYSE American) A-Z" if stocks is not None else "")
            + f", without ETFs and indexes ({etf_src} + prebuilt_etfs.json), delisted names (delisted_tickers*.json) and the rig's fixed tickers")
    return {"built": now(), "tickers": tickers + extra, "wide": extra, "universe": {"v": uni.get("v"), "symbols": len(cap)},
            "excluded": dropped, "rule": rule}


def self_check() -> None:
    a = {"runs": [{"id": "x", "at": "2026-11-01T00:00:00+00:00", "tickers": ["aa", "BB"]}]}
    b = {"pool": {"built": "2026-11-02", "tickers": ["AA", "BB", "CC"]}, "runs": [{"id": "y", "at": "2026-11-20T00:00:00+00:00", "tickers": ["CC"]}, {"id": "x", "tickers": ["ZZ"]}]}
    m = merge(_local_to_shared(a), b)
    assert [r["id"] for r in m["runs"]] == ["x", "y"], m
    assert used(m) == {"AA", "BB", "CC"}, used(m)   # run x kept from the FIRST ledger (its ZZ copy ignored)
    assert m["pool"]["tickers"] == ["AA", "BB", "CC"]
    # the owner's never-reuse default, and the optional retirement window can tell the cases apart
    at = datetime(2026, 11, 28, tzinfo=timezone.utc)
    assert used(m, None, at) == {"AA", "BB", "CC"}
    assert used(m, 10, at) == {"CC"}, used(m, 10, at)
    # a run's `reused` names survive a merge and the PC copy (both directions)
    mr = merge({"runs": [{"id": "c", "at": "2026-11-28", "tickers": ["AA", "QQ"], "reused": ["qq"]}]}, empty())
    assert mr["runs"][0]["reused"] == ["QQ"], mr
    assert _local_to_shared({"runs": [{"id": "p", "tickers": ["AA"], "reused": ["AA"]}]})["runs"][0]["reused"] == ["AA"]
    with tempfile.TemporaryDirectory() as td:
        lp = os.path.join(td, "used.json")
        _write_local(lp, mr, {"runs": []})
        assert json.load(open(lp, encoding="utf-8"))["runs"][0]["reused"] == ["QQ"]
    # the pool: liquid first, unranked last, and each exclusion counted (a rule that removes nothing is visible)
    pool, dropped = build_pool(["ZZ", "AA", "SPY", "QQQ", "DEAD", "BB", "bad sym"], [0, 2, 1, 3, 9, 1, 0], {"QQQ"}, {"DEAD"}, {"SPY"})
    assert pool == ["BB", "AA", "ZZ"], pool
    assert dropped == {"etfOrIndex": 1, "delisted": 1, "rigFixed": 1, "notASymbol": 1}, dropped
    # the wide pool: the cap universe first, then the index's other common shares A-Z; a cap name the index POSITIVELY
    # typed as something else leaves with the funds, one it has no type for stays
    wp = assemble_pool({"symbols": ["BB", "AA", "FUND", "NOTYPE"], "pop": [1, 2, 3, 4]}, {"AA", "BB", "ZZ", "CC", "SPY", "DEAD"},
                       set(), {"DEAD"}, {"SPY"}, "t", {"FUND"})
    assert wp["tickers"] == ["BB", "AA", "NOTYPE", "CC", "ZZ"] and wp["wide"] == ["CC", "ZZ"], wp
    assert wp["excluded"]["etfOrIndex"] == 1 and wp["excluded"]["delisted"] == 1 and wp["excluded"]["rigFixed"] == 1, wp["excluded"]
    assert assemble_pool({"symbols": ["AA"], "pop": [1]}, None, set(), set(), set(), "t")["wide"] == []
    # the common shares: stock exchanges only; refused when not ready, and when they cover under 95% of the cap names
    # not typed otherwise (a partial index must not gut the cap universe)
    cap = [f"C{i:03d}" for i in range(100)] + ["FUND"]
    ok = {"ready": True, "rows": [[c, "NYSE"] for c in cap[:96]] + [["OTCX", "OTC"], ["NEWQ", "NASDAQ"]], "other": ["FUND"]}
    st, ot = common_shares(ok, cap)
    assert "OTCX" not in st and "NEWQ" in st and "C000" in st and ot == {"FUND"}, (st, ot)
    for bad, why in (({"ready": False, "rows": []}, "not ready"), (None, "not ready"),
                     ({"ready": True, "rows": [[c, "NYSE"] for c in cap[:90]], "other": ["FUND"]}, "cover")):
        try:
            common_shares(bad, cap)
            raise AssertionError(f"a bad answer was taken ({why})")
        except SystemExit as e:
            assert why in str(e), e
    # (2026-11-28, parallel sweeps) THE CLAIM IS ATOMIC: two writers that read the same ledger both allocate; the second
    # push is refused (not a fast-forward), it re-reads the winner's ledger and allocates again from what is left, so the
    # two claims never share a ticker. Proved on a real bare repository.
    with tempfile.TemporaryDirectory() as td:
        bare = os.path.join(td, "r.git")
        _git(["init", "--bare", "-q", bare], git_dir=None)
        base = empty()
        base["pool"]["tickers"] = [f"Q{i:02d}" for i in range(10)]
        write(base, None, "seed", bare, bare)
        sha0, led0 = read(bare, bare)

        def claim(n, tag):
            def fn(led):
                taken = used(led)
                got = [t for t in led["pool"]["tickers"] if t not in taken][:n]
                new = json.loads(json.dumps(led))
                new["runs"].append({"id": tag, "at": now(), "tickers": got})
                return new, got
            return fn
        # writer 1 wins with the ledger both read; writer 2, holding that same old read, is refused, then retries
        new1, got1 = claim(4, "w1")(json.loads(json.dumps(led0)))
        write(new1, sha0, "w1", bare, bare)
        stale2, _ = claim(4, "w2")(json.loads(json.dumps(led0)))
        try:
            write(stale2, sha0, "w2-stale", bare, bare)
            raise AssertionError("a push on a stale ledger was accepted")
        except Conflict:
            pass
        # (2026-11-29) ...and so is a stale push WITHOUT git's advice text, as in CI, where stderr says only "failed to push
        # some refs" and the rejection is on stdout (sweep 46289451982 was refused at plan by exactly that)
        old_cfg = os.environ.get("GIT_CONFIG_PARAMETERS")
        os.environ["GIT_CONFIG_PARAMETERS"] = "'advice.pushupdaterejected=false' 'advice.pushfetchfirst=false' 'advice.pushnonffcurrent=false'"
        try:
            write(stale2, sha0, "w2-stale-noadvice", bare, bare)
            raise AssertionError("a stale push without advice was accepted")
        except Conflict:
            pass
        finally:
            if old_cfg is None:
                os.environ.pop("GIT_CONFIG_PARAMETERS", None)
            else:
                os.environ["GIT_CONFIG_PARAMETERS"] = old_cfg
        for txt in ("git push failed (1): error: failed to push some refs to 'x' | !	c:refs/speed-rig/ledger	[rejected] (fetch first)",
                    "git push failed (1): error: failed to push some refs | !	c:r	[remote rejected] (cannot lock ref 'refs/speed-rig/ledger': is at a but expected b)"):
            assert push_lost_race(txt), txt
        for txt in ("git push failed (128): remote: Permission to x denied | fatal: unable to access: The requested URL returned error: 403",
                    "git push failed (1): error: failed to push some refs | !	c:r	[remote rejected] (pre-receive hook declined)"):
            assert not push_lost_race(txt), txt
        _, _, got2 = update(claim(4, "w2"), "w2", bare, bare)
        assert got1 == ["Q00", "Q01", "Q02", "Q03"] and got2 == ["Q04", "Q05", "Q06", "Q07"] and not set(got1) & set(got2), (got1, got2)
    print("ledger self-check: ok")


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("cmd", nargs="?", choices=["show", "sync", "seed", "repool"])
    ap.add_argument("--dry", action="store_true", help="repool: print the new pool's counts, write nothing")
    ap.add_argument("--etf-file", default=None, help="repool: the ETF/index symbols as a JSON list (instead of signing in)")
    ap.add_argument("--cap-only", action="store_true", help="repool: the cap universe alone (no symbol-index stocks)")
    ap.add_argument("--git-dir", default=None)
    ap.add_argument("--remote", default="origin")
    ap.add_argument("--local", default=None, help="the PC rig's used_tickers.json")
    ap.add_argument("--pool", default=None, help="a liquid_pool.json (seed, or a newer pool for sync)")
    ap.add_argument("--self-check", action="store_true")
    a = ap.parse_args()
    if a.self_check:
        self_check()
        return 0
    try:
        if a.cmd == "show":
            sha, led = read(a.git_dir, a.remote)
            u = used(led)
            pool = led.get("pool", {}).get("tickers", [])
            print(json.dumps({"ref": REF, "commit": sha, "runs": len(led.get("runs", [])), "used": len(u), "pool": len(pool),
                              "free": len([t for t in pool if t.upper() not in u]), "poolBuilt": led.get("pool", {}).get("built")}))
            return 0
        if a.cmd == "repool":
            pool = fetch_pool(os.environ.get("UCT_PROOF_BASE", "https://uctintelligence.com"), a.etf_file, wide=not a.cap_only)
            sha, led = read(a.git_dir, a.remote)
            u = used(led)
            summary = {"pool": len(pool["tickers"]), "wide": len(pool.get("wide") or []), "excluded": pool["excluded"], "neverUsed": len([t for t in pool["tickers"] if t not in u]),
                       "previousPool": len((led.get("pool") or {}).get("tickers", [])), "runs": len(led.get("runs", []))}
            print(json.dumps(summary))
            if a.dry:
                return 0

            def swap(led):
                new = json.loads(json.dumps(led))
                new["pool"] = pool
                return new, None
            commit, _, _ = update(swap, f"speed-rig ledger: repool ({len(pool['tickers'])} tickers, {summary['neverUsed']} never used)", a.git_dir, a.remote)
            print(f"repooled {REF} at {commit[:12]}")
            return 0
        if a.cmd == "seed":
            if not (a.local and a.pool):
                print("seed needs --local and --pool", file=sys.stderr)
                return 1
            sha, _ = read(a.git_dir, a.remote)
            if sha:
                print(f"{REF} exists ({sha[:12]}): use sync", file=sys.stderr)
                return 1
            led = _local_to_shared(json.load(open(a.local, encoding="utf-8")))
            led["pool"] = _pool_from_file(a.pool)
            commit = write(led, None, f"speed-rig ledger: seeded from the PC ledger ({len(led['runs'])} runs)", a.git_dir, a.remote)
            print(f"seeded {REF} at {commit[:12]}: {len(used(led))} used of a {len(led['pool']['tickers'])}-ticker pool")
            return 0
        if a.cmd == "sync":
            if not a.local:
                print("sync needs --local", file=sys.stderr)
                return 1
            local = json.load(open(a.local, encoding="utf-8"))

            def add_local(led):
                new = merge(led, _local_to_shared(local))
                if a.pool:
                    p = _pool_from_file(a.pool)
                    if str(p.get("built") or "") > str(new["pool"].get("built") or ""):
                        new["pool"] = p
                return new, None
            commit, shared, _ = update(add_local, "speed-rig ledger: sync with the PC ledger", a.git_dir, a.remote)
            _write_local(a.local, shared, local)
            print(f"synced: shared {commit[:12]} holds {len(shared['runs'])} runs, {len(used(shared))} used tickers; {a.local} updated")
            return 0
    except GitError as e:
        print(str(e), file=sys.stderr)
        return 2
    except Conflict as e:
        print(str(e), file=sys.stderr)
        return 1
    ap.print_help()
    return 1


if __name__ == "__main__":
    sys.exit(main())
