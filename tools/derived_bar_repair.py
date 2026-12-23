"""Closed 30m / 60m rows of a bars store that are NOT the resample of their own stored 15m: list them (dry, read-only)
and, from a REVIEWED plan, rebuild them (2026-12-22). Run it ON THE HOST OF THE STORE (the worker: /data/bars.db).

WHY. The device packs are built from the worker's store. Its prewarm asks for a symbol's intraday series once per session
(`bars_prewarm._boot_can_skip`), so the newest rows of a session are the buckets as they stood at that one visit until
the seed's night pass reads the session again (`ffseed_intraday.complete_session`). A 60m written at 09:47 ET holds the
09:30 15m and part of 09:45 (UBER 12-21 09:30: 1,734,257 against 3,466,871 = its four 15m). The night pass and the
intraday pack's proof gate (`intradaypack._gate`) close that path; this lists and repairs what is already stored.

THE RULE (no second definition): a 30m / 60m bucket IS `bars_fetch._resample_derived` of the stored 15m rows in it (the
serve path's one derivation, `_derive_from_stored_base`). A stored row is compared with it by pack_reconcile's own
verdict (`pack_reconcile._verdict`, with high / low): under the noise floor (volume within max(100 shares, 0.1%), every
price the same at the store's grain) it is `same`; an open or close beyond `spike_share.BASIS_TOL` is `basis` (another
split basis: the split repair's, never written here); otherwise it differs, and then
  * `fix`: the resample holds AT LEAST the stored volume (the stored bar is a subset of its own 15m: the frozen bucket);
  * `base_short`: the resample holds FEWER shares (the 15m may lack rows: a rebuild never lowers a stored volume, as
    `bars_fetch._local_derived_tail` and `_derive_volume` refuse a thinner bucket). Listed, never written.
Left out, counted: `no_base` (no 15m row under the bucket), `head` (the 15m series starts inside the bucket), `open`
(a bucket of the cutoff session or later: it may still be forming; default cutoff = today, Eastern).
Every finding names its PART of the day: `rth` (the regular session), `ext` (04:00-20:00 ET outside it) or `overnight`
(20:00-04:00 ET, which no chart session draws). The plan holds the parts of --parts (default rth,ext); the summary counts
all three (`parts`). Measured on the worker 2026-12-22 (8 tickers of the diagnosis, 10 days): every RTH 30m / 60m row
equals its 15m (the night pass had rewritten the frozen hours); the 60 differing rows were all overnight 21:00 ET buckets
whose 15m gained a late print after the 30m / 60m were made (GOOG 12-15 21:00: 29,710 against 62,733).

DRY (the default) is READ-ONLY: one `mode=ro` SQLite connection (`PRAGMA query_only`), indexed range reads per ticker, a
pause between tickers, no write connection, no vendor call, no network. It prints a JSON summary and, with --plan, writes
every `fix` row (old and new) to a JSONL plan with its sha256.

APPLY (--apply PLAN --plan-sha256 SHA): only the rows of a reviewed plan, only in quiet hours (`bars_vendor_check.
_must_stop`: never 04:00-20:00 ET) AND only once the night's packs are out (`night_refusal`: the seed's marker
`ffseed._read_marker` and the intraday pack's (`intradaypack._read_marker`, with its state `final`) at or past the last
closed session, and no seed gated retry due (`ffseed.gated_retry_due`); in practice from ~01:10-04:25 ET to 04:00 ET), never a ticker whose split is pending
(`bars_regrain._split_pending`). ⛔ Why the markers (review of #6052, finding 4): `_must_stop`'s other checks (the night
fill, a split run, the settle) are the WORKER PROCESS's in-memory state, always idle in this separate CLI process, so
only its clock bites here; and a write between the night pass and the packs bumps the series' rev (`_swap` ->
`bump_series_revs`), which voids the pass's proof (`ffseed_intraday_proof`: "rev unchanged since the pass") and drops
the series from the seed's gated packs and the newest session of the intraday pack. --undo is held to the same rules. A
row with a NULL price or volume is never written (counted `null`). `invalidate` clears THIS process's caches only: the
worker's in-memory caches are not reached. Each row is
compare-and-set (`bars_vendor_check._swap`: written only where the stored row is still exactly the plan's `old`; one
transaction a batch; `history_rev` moves with `history_changed_from`, so a device holding the bar replaces it and the
night's packs carry the rebuilt row) and logged in the SAME transaction to the store's `derived_repair_log` table (run id,
old and new). --undo RUN puts back every row of that run still exactly as written.

    # on the worker (railway ssh -s worker), read-only:
    cd /app && PYTHONPATH=/app nice -n 10 /opt/venv/bin/python tools/derived_bar_repair.py --days 10 \\
        --plan /tmp/derived_plan.jsonl --json /tmp/derived_dry.json
    # after review, in quiet hours (NOT run by the builder that wrote this):
    ... tools/derived_bar_repair.py --apply /tmp/derived_plan.jsonl --plan-sha256 <sha> --run frozen-hour-1
    ... tools/derived_bar_repair.py --undo frozen-hour-1

Exit: 0 nothing to fix, 1 rows to fix (dry) / rows written (apply), 2 could not run.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import sqlite3
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable, Dict, Iterable, List, Optional
from zoneinfo import ZoneInfo

REPO = Path(__file__).resolve().parents[1]
if str(REPO) not in sys.path:
    sys.path.insert(0, str(REPO))

#: The variables Railway sets on every service it runs: `conftest._RAILWAY_IDENTITY_ENV`, held equal to it by
#: tests/test_derived_bar_repair.py (it cannot be imported from here: importing conftest IS the pin in `main`).
_RAILWAY_IDENTITY_ENV = (
    "RAILWAY_ENVIRONMENT", "RAILWAY_ENVIRONMENT_NAME", "RAILWAY_ENVIRONMENT_ID",
    "RAILWAY_PROJECT_ID", "RAILWAY_SERVICE_ID", "RAILWAY_SERVICE_NAME",
    "RAILWAY_DEPLOYMENT_ID")


def _in_a_deployed_service() -> bool:
    return any(os.environ.get(k) for k in _RAILWAY_IDENTITY_ENV)

ET = ZoneInfo("America/New_York")
TFS = ("30", "60")
BASE_TF = "15"
KINDS = ("checked", "same", "fix", "base_short", "basis", "no_base", "head", "open")
LOG_TABLE = "derived_repair_log"
LOG_DDL = (f"CREATE TABLE IF NOT EXISTS {LOG_TABLE} (run TEXT NOT NULL, ticker TEXT NOT NULL, tf TEXT NOT NULL, "
           "ts INTEGER NOT NULL, o REAL, h REAL, l REAL, c REAL, v INTEGER, o2 REAL, h2 REAL, l2 REAL, c2 REAL, "
           "v2 INTEGER, at REAL NOT NULL, undone REAL, PRIMARY KEY (run, ticker, tf, ts)) WITHOUT ROWID")
TOP = 30
PARTS = ("rth", "ext", "overnight")


def part_of(t: int) -> str:
    """`rth` | `ext` | `overnight` for a bucket starting at `t` (rth_calendar's open and close, early closes too)."""
    from api.services import rth_calendar as cal
    d = datetime.fromtimestamp(int(t), ET)
    m = d.hour * 60 + d.minute
    if cal.RTH_OPEN_MIN <= m < cal.rth_close_min(int(d.strftime("%Y%m%d"))):
        return "rth"
    return "ext" if 4 * 60 <= m < 20 * 60 else "overnight"


def session_ymd(t: int) -> int:
    return int(datetime.fromtimestamp(int(t), ET).strftime("%Y%m%d"))


def ro_connect(path: str) -> sqlite3.Connection:
    """The dry run's only connection: read-only at the file (mode=ro) and at the statement (query_only)."""
    c = sqlite3.connect(f"file:{path}?mode=ro", uri=True, timeout=10)
    c.execute("PRAGMA query_only = 1")
    return c


def read_rows(c: sqlite3.Connection, sym: str, tf: str, lo: int, hi: int) -> List[tuple]:
    return c.execute("SELECT ts, o, h, l, c, v FROM ohlcv WHERE ticker=? AND tf=? AND ts>=? AND ts<? ORDER BY ts",
                     (sym, tf, int(lo), int(hi))).fetchall()


def tickers(c: sqlite3.Connection, after: str = "") -> List[str]:
    """Every ticker with a stored 30m or 60m series (series_meta: one row a series), in order."""
    return [r[0] for r in c.execute("SELECT DISTINCT ticker FROM series_meta WHERE tf IN ('30', '60') AND ticker>? "
                                    "ORDER BY ticker", (after or "",))]


def compare(tf: str, stored: Iterable[tuple], base: Iterable[tuple], cutoff_ymd: int,
            resample: Callable[[str, list], list] = None, verdict: Callable = None) -> tuple:
    """({kind: n}, [finding]) for one series: each stored `tf` row (ts, o, h, l, c, v) against the resample of the
    stored 15m rows `base` (module doc). A finding: {"t", "kind", "old": [o,h,l,c,v], "new": [o,h,l,c,v]}."""
    if resample is None:
        from api.services import bars_fetch
        resample = bars_fetch._resample_derived
    if verdict is None:
        from api.services import pack_reconcile
        verdict = pack_reconcile._verdict
    base_rows = [{"t": int(t), "o": o, "h": h, "l": l, "c": c, "v": v}
                 for t, o, h, l, c, v in base if None not in (o, h, l, c)]
    first_base = base_rows[0]["t"] if base_rows else None
    derived = {int(b["t"]): b for b in resample(tf, base_rows)} if base_rows else {}
    counts = dict.fromkeys(KINDS, 0)
    found: List[dict] = []
    for row in stored:
        t = int(row[0])
        if session_ymd(t) >= int(cutoff_ymd):
            counts["open"] += 1
            continue
        counts["checked"] += 1
        d = derived.get(t)
        if d is None:
            counts["no_base"] += 1
            continue
        if first_base is not None and first_base > t:
            counts["head"] += 1        # the 15m begins inside this bucket: its first rows may not be stored
            continue
        v = verdict(d, tuple(row), True)
        if v is None:
            counts["same"] += 1
            continue
        if v == "basis":
            counts["basis"] += 1
            continue
        kind = "fix" if int(d.get("v") or 0) >= int(row[5] or 0) else "base_short"
        counts[kind] += 1
        found.append({"t": t, "kind": kind, "part": part_of(t), "old": [row[1], row[2], row[3], row[4], row[5]],
                      "new": [d["o"], d["h"], d["l"], d["c"], int(d.get("v") or 0)]})
    return counts, found


def scan(db_path: str, *, days: int, cutoff_ymd: int, symbols: Optional[List[str]] = None, after: str = "",
         limit: int = 0, pause_s: float = 0.002, now: Optional[float] = None, connect=ro_connect,
         plan_out=None, parts: Iterable[str] = ("rth", "ext")) -> dict:
    """The dry run (module doc). `plan_out`: a text file the `fix` rows of `parts` go to, one JSON line each."""
    parts = frozenset(parts)
    now = float(now if now is not None else time.time())
    hi = int(now)
    lo = hi - int(days) * 86400
    c = connect(db_path)
    try:
        syms = [s.upper() for s in symbols] if symbols else tickers(c, after)
        if limit:
            syms = syms[: int(limit)]
        out = {"db": db_path, "days": int(days), "cutoff": int(cutoff_ymd), "tickers": 0, "tickers_to_fix": 0,
               "tfs": {tf: dict.fromkeys(KINDS, 0) for tf in TFS}, "by_session": {}, "top": [], "plan_rows": 0,
               "parts": {p: {tf: {"fix": 0, "base_short": 0} for tf in TFS} for p in PARTS},
               "plan_parts": sorted(parts)}
        top: List[dict] = []
        for sym in syms:
            out["tickers"] += 1
            # the 15m from one 60m bucket before `lo`, so the first bucket of the window has its whole base
            base = read_rows(c, sym, BASE_TF, lo - 3600, hi)
            any_fix = False
            for tf in TFS:
                stored = read_rows(c, sym, tf, lo, hi)
                if not stored:
                    continue
                counts, found = compare(tf, stored, base, cutoff_ymd)
                for k, n in counts.items():
                    out["tfs"][tf][k] += n
                for f in found:
                    out["parts"][f["part"]][tf][f["kind"]] += 1
                    day = str(session_ymd(f["t"]))
                    slot = out["by_session"].setdefault(day, {"fix": 0, "base_short": 0})
                    slot[f["kind"]] += 1
                    dv = int(f["new"][4]) - int(f["old"][4] or 0)
                    top.append({"sym": sym, "tf": tf, "t": f["t"], "et": datetime.fromtimestamp(f["t"], ET)
                                .strftime("%Y-%m-%d %H:%M"), "kind": f["kind"], "part": f["part"], "dv": dv,
                                "old": f["old"],
                                "new": f["new"]})
                    if f["kind"] == "fix" and f["part"] in parts:
                        any_fix = True
                        if plan_out is not None:
                            plan_out.write(json.dumps({"sym": sym, "tf": tf, "t": f["t"], "old": f["old"],
                                                       "new": f["new"]}, separators=(",", ":")) + "\n")
                            out["plan_rows"] += 1
                top = sorted(top, key=lambda x: -abs(x["dv"]))[:TOP]
            out["tickers_to_fix"] += any_fix
            if pause_s:
                time.sleep(pause_s)
        out["top"] = top
        out["last_ticker"] = syms[-1] if syms else None
        return out
    finally:
        c.close()


def load_plan(path: str, sha256: str) -> List[dict]:
    """The reviewed plan's rows; refused unless its bytes are the ones reviewed."""
    data = Path(path).read_bytes()
    got = hashlib.sha256(data).hexdigest()
    if got != str(sha256).strip().lower():
        raise SystemExit(f"plan sha256 {got} is not the reviewed {sha256}: refused")
    return [json.loads(x) for x in data.decode("utf-8").splitlines() if x.strip()]


def _five(x) -> Optional[tuple]:
    """(o, h, l, c, v) of a plan or log row, None when any of them is missing (NULL): such a row is never written."""
    try:
        if x is None or len(x) < 5 or any(v is None for v in x[:5]):
            return None
        return (float(x[0]), float(x[1]), float(x[2]), float(x[3]), int(x[4]))
    except (TypeError, ValueError):
        return None


def night_refusal(now: Optional[datetime] = None, *, seed_marker=None, pack_marker=None, pack_state=None,
                  last_closed=None, retry_due=None) -> Optional[str]:
    """Why a write must wait for the night's packs, or None (module doc, APPLY). Read from the PUBLISHED markers on
    disk (the worker's DATA_DIR), never from in-process state: the seed's (`ffseed._read_marker`) and the intraday
    pack's (`intradaypack._read_marker` + its state: a fallback build waits for its proof rebuild) must both be at or
    past the last closed session. Anything unreadable refuses."""
    try:
        from api.services import barspack, ffseed, intradaypack
        sess = last_closed if last_closed is not None else barspack._last_complete_session_ymd(now)
        seed = int((seed_marker or ffseed._read_marker)() or 0)
        ip_sess = int((pack_marker or intradaypack._read_marker)()[0] or 0)
        st = (pack_state or intradaypack._marker_state)(ip_sess)
        # the seed's gated retry (a file and the clock: it reads the same from a CLI) re-runs the pass and the packs
        # in the same quiet gap; a write now would void what it proves
        retry = (retry_due or ffseed.gated_retry_due)(now)
    except Exception as e:  # noqa: BLE001
        return f"the night's markers are unreadable ({type(e).__name__}): nothing written"
    if not sess:
        return "no last closed session (no Eastern clock): nothing written"
    if retry is not None:
        return f"the seed's gated retry is due for {retry}: nothing written"
    if seed < int(sess):
        return f"the seed has not published session {sess} (its marker: {seed}): nothing written"
    if ip_sess < int(sess) or not st.get("final"):
        return (f"the intraday pack has not published session {sess} after its night pass "
                f"(its marker: {ip_sess}, final {st.get('final')}): nothing written")
    return None


def _guard(now: datetime, must_stop, night) -> Optional[str]:
    if must_stop(now):
        return "not in quiet hours (04:00-20:00 ET, the night fill or a split run): nothing written"
    return night(now)


def apply(plan: List[dict], run: str, *, now: Optional[datetime] = None, swap=None, pending=None,
          must_stop=None, invalidate=None, night=None) -> dict:
    """Write the plan's rows (module doc). {"written", "raced", "split_pending", "null", "refused"}."""
    from api.services import bars_vendor_check as vc
    swap = swap or vc._swap
    must_stop = must_stop or vc._must_stop
    now = now or datetime.now(ET)
    why = _guard(now, must_stop, night or night_refusal)
    if why:
        return {"refused": why}
    if pending is None:
        from api.services import bars_regrain
        pending = bars_regrain._split_pending()
    if pending is None:
        return {"refused": "the split check's record is unreadable: nothing written"}
    if invalidate is None:
        from api.services import intraday_split_heal as ish
        invalidate = ish._invalidate_served_caches
    from api.services import split_auto
    groups: Dict[tuple, List[tuple]] = {}
    null = 0
    for r in plan:
        old, new = _five(r.get("old")), _five(r.get("new"))
        if old is None or new is None:
            null += 1
            continue
        groups.setdefault((str(r["sym"]).upper(), str(r["tf"])), []).append((int(r["t"]), old, new))
    out = {"run": run, "written": 0, "raced": 0, "split_pending": 0, "null": null}
    at = time.time()
    for (sym, tf), rows in sorted(groups.items()):
        if tf not in TFS:
            continue
        if split_auto._norm(sym) in pending:
            out["split_pending"] += len(rows)
            continue

        def log(c, done, sym=sym, tf=tf):
            c.execute(LOG_DDL)
            c.executemany(f"INSERT OR REPLACE INTO {LOG_TABLE} VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL)",
                          [(run, sym, tf, t, *frm, *to, at) for t, frm, to in done])
        n = int(swap(sym, tf, rows, log))
        out["written"] += n
        out["raced"] += len(rows) - n
        invalidate(sym, [tf])
    return out


def undo(run: str, *, now: Optional[datetime] = None, swap=None, conn=None, invalidate=None, pending=None,
         must_stop=None, night=None) -> dict:
    """Put back every row of `run` still exactly as it wrote it (compare-and-set), and mark them undone. The same
    rules as `apply`: quiet hours, the night's packs out, never a ticker whose split is pending."""
    from api.services import bars_sqlite, bars_vendor_check as vc
    swap = swap or vc._swap
    must_stop = must_stop or vc._must_stop
    now = now or datetime.now(ET)
    why = _guard(now, must_stop, night or night_refusal)
    if why:
        return {"run": run, "refused": why}
    if pending is None:
        from api.services import bars_regrain
        pending = bars_regrain._split_pending()
    if pending is None:
        return {"run": run, "refused": "the split check's record is unreadable: nothing written"}
    from api.services import split_auto
    c = conn or bars_sqlite._conn()
    if invalidate is None:
        from api.services import intraday_split_heal as ish
        invalidate = ish._invalidate_served_caches
    try:
        logged = c.execute(f"SELECT ticker, tf, ts, o, h, l, c, v, o2, h2, l2, c2, v2 FROM {LOG_TABLE} "
                           "WHERE run=? AND undone IS NULL ORDER BY ticker, tf, ts", (run,)).fetchall()
    except sqlite3.OperationalError:
        return {"run": run, "undone": 0}
    groups: Dict[tuple, List[tuple]] = {}
    null = held = 0
    for sym, tf, t, *vals in logged:
        frm, to = _five(vals[5:]), _five(vals[:5])
        if frm is None or to is None:
            null += 1
            continue
        groups.setdefault((sym, tf), []).append((int(t), frm, to))
    n = 0
    for (sym, tf), rows in sorted(groups.items()):
        if split_auto._norm(sym) in pending:
            held += len(rows)
            continue

        def log(cc, done, sym=sym, tf=tf):
            cc.executemany(f"UPDATE {LOG_TABLE} SET undone=? WHERE run=? AND ticker=? AND tf=? AND ts=?",
                           [(time.time(), run, sym, tf, t) for t, _a, _b in done])
        n += int(swap(sym, tf, rows, log))
        invalidate(sym, [tf])
    return {"run": run, "undone": n, "logged": len(logged), "null": null, "split_pending": held}


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--db", default=None, help="the store (default: bars_sqlite's own path, <DATA_DIR>/bars.db)")
    ap.add_argument("--days", type=int, default=10)
    ap.add_argument("--before", default=None, help="cutoff session YYYY-MM-DD (default: today, Eastern)")
    ap.add_argument("--symbols", default=None)
    ap.add_argument("--after", default="", help="start after this ticker (resume)")
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--pause", type=float, default=0.002, help="seconds between tickers")
    ap.add_argument("--plan", default=None, help="write the `fix` rows here (JSONL)")
    ap.add_argument("--parts", default="rth,ext", help="the parts of the day the plan holds (rth, ext, overnight)")
    ap.add_argument("--json", default=None, help="write the summary here")
    ap.add_argument("--apply", default=None, metavar="PLAN", help="write a reviewed plan's rows")
    ap.add_argument("--plan-sha256", default=None)
    ap.add_argument("--run", default=None, help="the run id the undo log records (with --apply)")
    ap.add_argument("--undo", default=None, metavar="RUN")
    a = ap.parse_args(argv)
    if not _in_a_deployed_service():
        # Anywhere but a deployed service, this tool sees a SANDBOX and nothing else (the erasure_backfill.py shape):
        # the census pins and the shared-root tripwire are armed before the first `api.*` import, so on a developer's
        # machine (where C:\data is real) neither the dry run nor --apply/--undo can reach a real store. On the
        # worker nothing is pinned and the paths are the live ones (/data/bars.db), which is where this tool runs.
        import conftest  # noqa: F401
        print("not a deployed service: running against the test sandbox, not real data", file=sys.stderr)
    if a.undo:
        res = undo(a.undo)
        print(json.dumps(res))
        return 2 if res.get("refused") else 0
    if a.apply:
        if not a.plan_sha256 or not a.run:
            print("--apply needs --plan-sha256 (the reviewed plan's) and --run", file=sys.stderr)
            return 2
        res = apply(load_plan(a.apply, a.plan_sha256), a.run)
        print(json.dumps(res))
        return 2 if res.get("refused") else (1 if res.get("written") else 0)
    db = a.db
    if db is None:
        from api.services import bars_sqlite  # noqa: PLC0415 - the path only: no connection is opened
        db = bars_sqlite._DB_PATH
    if a.before:
        cutoff = int(a.before.replace("-", ""))
    else:
        cutoff = int(datetime.now(ET).strftime("%Y%m%d"))
    syms = [s.strip() for s in a.symbols.split(",") if s.strip()] if a.symbols else None
    t0 = time.monotonic()
    plan_f = open(a.plan, "w", encoding="utf-8", newline="\n") if a.plan else None
    try:
        out = scan(db, days=a.days, cutoff_ymd=cutoff, symbols=syms, after=a.after, limit=a.limit, pause_s=a.pause,
                   plan_out=plan_f, parts=[p.strip() for p in a.parts.split(",") if p.strip()])
    finally:
        if plan_f is not None:
            plan_f.close()
    out["secs"] = round(time.monotonic() - t0, 1)
    out["read_at"] = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%MZ")
    if a.plan:
        out["plan"] = a.plan
        out["plan_sha256"] = hashlib.sha256(Path(a.plan).read_bytes()).hexdigest()
    text = json.dumps(out, indent=1, sort_keys=True)
    if a.json:
        Path(a.json).write_text(text, encoding="utf-8")
    print(text)
    return 1 if out["tickers_to_fix"] else 0


if __name__ == "__main__":
    raise SystemExit(main())
