"""Heal an un-back-adjusted split IN THE STORE — the rows, not each reader.

🔴 THE DEFECT. `bars_sanitize` carries a split self-heal, and by its own
docstring it is a *"READ-ONLY transform of the SERVED bars — never touches the
SQLite store"*, applied on the `/api/bars` path alone. `bars_sqlite.get_bars` is
a bare `SELECT`, and it is what the indicator alert evaluator, the nightly
screener build (`snapshot_builder._read_daily_bars`) and the universe scan
(`scan_evaluator._read_bars`) all read. So a split the chart healed left every
other lane computing across two price scales. Measured on the live store,
2026-08-09:

    DD   (split 2026-06-18 in our data, 1-for-3)
         SMA200  50.1915  vs  133.8873 independent   (−62.5%)
         ATR14    5.6186  vs    4.4766 independent   (+25.5%)  ← feeds sizing
    ABTC (split 2026-07-06, 1-for-15)
         SMA200   2.3352  vs   24.9335 independent   (−90.6%)

⭐ HEAL ON WRITE, NOT A HEALED READ DOOR — AND THE CHOICE IS NOT A TASTE CALL.
The alternative was to make `bars_sqlite.get_bars` sanitize on the way out.
Three things decide it:

  1. **`bars_sanitize`'s split metadata is read from cache ONLY, never fetched**
     — a deliberate invariant (the 524 outage: no unbounded external call on a
     serve path). A read-door heal is therefore only as healed as a cache that
     may be cold, so the number a scan returns would depend on whether some
     other request happened to warm that ticker first. The 05:00 ET sweep on a
     freshly-deployed pod would read 3,742 un-healed series and say nothing.
     *A derived value must not depend on the request.*
  2. **A read door cannot reach a `GROUP BY`.** `bars_sqlite` exposes nine
     aggregate readers that never materialise a bar list — `closes_asof`,
     `close_n_sessions_back`, `avg_daily_volume`, `max_daily_volume_in_range`,
     `avg_dollar_volume_bulk`, `current_listing_starts`, … Those feed breadth
     and RS. Only correcting the ROWS corrects them.
  3. **Idempotence is structural here and nowhere else.** The detector fires on
     an OBSERVED split-sized discontinuity; once the rows are adjusted the
     observed ratio at that boundary is ≈ 1, nothing matches, and a second pass
     rewrites nothing. So repeating the repair cannot compound, and a row that
     was already correct is never touched.

⛔ AND THERE IS STILL EXACTLY ONE IMPLEMENTATION OF THE SPLIT JUDGEMENT.
`bars_sanitize.unadjusted_splits` / `split_factor` / `scale_bar` are imported,
not re-derived. A second detector living here would be a second authority over
one value — the defect this repo has paid for three times — and it would drift
the first time somebody widened a tolerance on one side.

⛔ AND IT WRITES THROUGH `bars_sqlite.put_bars`, the store's single write
chokepoint (write lock, lock retry, corruption recovery, and any write-path
invariant that gets added there). A repair that opened its own connection would
be outside every guard the store has.

Kill switch: `BARS_SPLIT_REPAIR_ENABLED=0` (default on).
"""
from __future__ import annotations

import logging
import os
from datetime import date, timedelta
from typing import Iterable, Optional, Sequence

from api.services import bars_sanitize as _san

_log = logging.getLogger(__name__)

#: The whole series, because a split factor applies to EVERY bar before the
#: boundary and a truncated read would leave the deep tail on the old scale —
#: a repair that creates a second discontinuity further back.
_MAX_ROWS = 500_000

#: Timeframes the split heal is defined for. Intraday rows are not back-adjusted
#: by this module: the store's intraday history is short and provider-adjusted,
#: and `bars_sanitize` itself passes intraday through untouched.
REPAIR_TFS = ("D", "W", "M")


def enabled() -> bool:
    return os.environ.get("BARS_SPLIT_REPAIR_ENABLED", "1") != "0"


def _read_series(ticker: str, tf: str) -> list[dict]:
    """Every stored bar for (ticker, tf) as sanitize-shaped dicts.

    ⚠️ `t` IS KEPT AS THE STORE'S OWN KEY (a `YYYYMMDD` int) and handed back to
    `put_bars` verbatim. `bars_sanitize._pd` parses `str(t)[:10]`, which reads
    `"20260618"` as an ISO date fine, so the detector needs no re-encoding — and
    not re-encoding is the point: a repair that reformatted the key could write
    a row under a different primary key than the one it read.
    """
    from api.services import bars_sqlite
    from api.services import bars_corrections as _cor
    # ⛔ RAW: this read is rescaled and WRITTEN BACK; through the read door it would bake published corrections into
    # the rows, where no later ledger version could take them back (bars_corrections.raw_reads).
    with _cor.raw_reads():
        rows = bars_sqlite.get_bars(ticker.upper(), tf, _MAX_ROWS) or []
    out: list[dict] = []
    for r in rows:
        out.append({"t": r[0], "o": r[1], "h": r[2], "l": r[3], "c": r[4], "v": r[5]})
    return out


def _splits_for(ticker: str) -> list[tuple[str, float]]:
    """The declared corporate actions, from the SAME cache `bars_sanitize` reads.

    ⛔ CACHE ONLY — no synchronous fetch. This runs on a background worker, but
    it is reached from a serve-path detection, and a repair that could block on
    FMP would put an unbounded external call one thread away from the request
    path. A cold cache means "nothing to do yet"; `bars_sanitize._meta_cached`
    has already scheduled the warm and the next serve will find it.
    """
    meta = _san._meta_cached(ticker.upper()) or {}
    return list(meta.get("splits") or [])


def plan_repair(ticker: str, tf: str,
                bars: Optional[Sequence[dict]] = None,
                splits: Optional[Sequence[tuple[str, float]]] = None,
                ) -> dict:
    """What a repair WOULD write, computed and returned without writing.

    Returns ``{"ticker", "tf", "boundaries": [(iso_date, ratio)], "rows": [bar],
    "scanned": int}`` where ``rows`` are the rescaled bars that differ from what
    is stored. An empty ``boundaries`` means nothing is unadjusted.
    """
    ticker = ticker.upper()
    series = list(bars) if bars is not None else _read_series(ticker, tf)
    declared = list(splits) if splits is not None else _splits_for(ticker)
    result = {"ticker": ticker, "tf": tf, "boundaries": [], "rows": [],
              "scanned": len(series)}
    if not series or not declared:
        return result

    unadjusted = _san.unadjusted_splits(series, declared)
    if not unadjusted:
        return result
    result["boundaries"] = [(b.isoformat(), r) for b, r in unadjusted]

    changed: list[dict] = []
    for b in series:
        bd = _san._pd(b["t"])
        if bd is None:
            continue
        f = _san.split_factor(bd, unadjusted)
        if f == 1.0:
            continue
        scaled = _san.scale_bar(dict(b), f)
        changed.append(scaled)
    result["rows"] = changed
    return result


def repair_ticker(ticker: str, tf: str = "D", *,
                  splits: Optional[Sequence[tuple[str, float]]] = None,
                  apply: bool = False, plan: Optional[dict] = None) -> dict:
    """Detect and (when ``apply``) rewrite one (ticker, tf)'s stale pre-split rows.

    ``apply=False`` is a genuine dry run: it reads, computes and reports, and
    touches nothing. The summary is the same shape either way so a sweep can
    report a plan and an application in one format.
    """
    ticker = ticker.upper()
    summary = {"ticker": ticker, "tf": tf, "boundaries": [], "changed": 0,
               "written": 0, "scanned": 0, "applied": False, "skipped": None}
    if not enabled():
        summary["skipped"] = "disabled"
        return summary
    if tf not in REPAIR_TFS:
        summary["skipped"] = "tf-not-repairable"
        return summary

    # (review of #3411, F2) a caller that PROVED a plan passes it: exactly what was proven is what is written.
    proven = plan is not None
    plan = plan if proven else plan_repair(ticker, tf, splits=splits)
    summary["scanned"] = plan["scanned"]
    summary["boundaries"] = plan["boundaries"]
    summary["changed"] = len(plan["rows"])
    if not plan["rows"] or not apply:
        return summary
    # ⛔⛔ ONLY A VENDOR-PROVEN PLAN IS EVER WRITTEN (2026-12-01). A plan computed here from the declared splits alone
    # (the serve hand-off, the web nightly loop, tools/bars_split_repair_sweep.py) is DETECT-ONLY. Measured on bars-api:
    # re-planning over an already-repaired series found another split-sized step in the window and wrote again, so a
    # factor COMPOUNDED (NVDA M 2008-01 x1.5 twice: 0.0095 -> 0.0063 -> 0.0042; AUOTY M 0.8 twice, 88 ms apart; HPE M
    # 21.48 -> 12.4843 -> 9.6853). The writer is `split_repair_sweep.run`/`start`, which proves every row against the
    # vendor (and, with digests, writes only an approved plan) and hands that plan here. Rail:
    # tests/test_split_repair_proven_only.py.
    if not proven:
        summary["skipped"] = "unproven-plan"
        return summary

    from api.services import bars_sqlite
    # ⭐ UNDO FIRST (2026-11-30): the exact pre-image of every row the repair rewrites, and the post-image it WILL write,
    # land in `split_repair_undo` (one transaction) BEFORE the write. `undo_repair` restores a row only where it still
    # holds that post-image (compare-and-set), so an entry whose write never happened, or a row written since, is left.
    at_ms = _log_undo(ticker, tf, plan)
    summary["undo_at_ms"] = at_ms
    # ⛔ `date_tf=False` — `t` is ALREADY the store's `YYYYMMDD` integer key, so
    # `put_bars` must int() it, not strip hyphens from an ISO string. Passing
    # True here would be a no-op on this shape today and a silent key rewrite
    # the day a caller hands ISO dates in.
    written = bars_sqlite.put_bars(ticker, tf, plan["rows"], date_tf=False)
    summary["written"] = int(written or 0)
    summary["applied"] = True
    _log.info("[split-repair] %s tf=%s boundaries=%s rewrote %d/%d rows",
              ticker, tf, plan["boundaries"], summary["written"], plan["scanned"])
    return summary


_UNDO_DDL = (
    "CREATE TABLE IF NOT EXISTS split_repair_undo ("
    " ticker TEXT NOT NULL, tf TEXT NOT NULL, at_ms INTEGER NOT NULL, ts INTEGER NOT NULL,"
    " o REAL, h REAL, l REAL, c REAL, v INTEGER, o2 REAL, h2 REAL, l2 REAL, c2 REAL, v2 INTEGER,"
    " PRIMARY KEY (ticker, tf, at_ms, ts)) WITHOUT ROWID",
    "CREATE TABLE IF NOT EXISTS split_repair_log ("
    " ticker TEXT NOT NULL, tf TEXT NOT NULL, at_ms INTEGER NOT NULL, boundaries TEXT, rows INTEGER,"
    " reverted_at_ms INTEGER, restored INTEGER, skipped INTEGER, PRIMARY KEY (ticker, tf, at_ms))",
)


def _log_undo(ticker: str, tf: str, plan: dict) -> int:
    """Write the pre-image (the stored row now) and the post-image (the plan's row AS `put_bars` WILL STORE IT,
    `bars_sqlite.stored_image`: a 6-decimal rescale is held at the grain, and `undo_repair` compares the row with what
    is held) of every row the repair will rewrite, and one log line; one transaction under the store's write lock.
    Returns the entry's `at_ms`."""
    import json
    import time
    from api.services import bars_sqlite
    at_ms = int(time.time() * 1000)
    post = {int(b["t"]): b for b in plan["rows"]}
    with bars_sqlite._WRITE_LOCK:
        c = bars_sqlite._conn()
        if c.in_transaction:
            c.commit()
            bars_sqlite._committed(c)
        c.execute("BEGIN IMMEDIATE")
        try:
            for ddl in _UNDO_DDL:
                c.execute(ddl)
            keys = sorted(post)
            pre = {}
            for i in range(0, len(keys), 500):
                chunk = keys[i:i + 500]
                q = "SELECT ts, o, h, l, c, v FROM ohlcv WHERE ticker=? AND tf=? AND ts IN (%s)" % ",".join("?" * len(chunk))
                for r in c.execute(q, (ticker, tf, *chunk)).fetchall():
                    pre[int(r[0])] = r
            c.executemany(
                "INSERT INTO split_repair_undo VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                [(ticker, tf, at_ms, k, *pre[k][1:6], *bars_sqlite.stored_image(post[k])) for k in keys if k in pre])
            c.execute("INSERT INTO split_repair_log (ticker, tf, at_ms, boundaries, rows) VALUES (?,?,?,?,?)",
                      (ticker, tf, at_ms, json.dumps(plan["boundaries"]), len(pre)))
            c.commit()
            bars_sqlite._committed(c)
        except BaseException:
            c.rollback()
            bars_sqlite._rolled_back(c)
            raise
    return at_ms


KEEP_ENV = "BARS_KEEP_CORRECTED_PERIODS"
SAME_ROW = 1e-3          # an incoming price is the replaced one within this share of it
DAILY_AGREES = 5e-3      # the stored daily close names a period's price within this share
DAILY_DIFFERS = 2e-2     # and does not name the incoming one when it is at least this far away


def _apart(a, b) -> float:
    return abs(float(a) / float(b) - 1.0)


def keep_corrected(c, ticker: str, tf: str, rows: list) -> list:
    """`rows` (a replacing W / M write, store tuples; `bars_sqlite.put_bars` asks for no other timeframe) without those
    that put back a period this repair corrected.

    ⛔ WHY (2026-12-26, RUSHA and RUSHB monthly on the worker, every night from 12-21 to 12-26): a boot's warm pass reads
    a series' whole monthly history from the vendor again, whose rows before RUSHA's split of 2007-10-11 are still on the
    old price. The write replaced the 49 months the night's pass had corrected; the next night corrected them again and
    said so in its alert ("repaired late"), for good.

    A row is left out only when ALL of it holds: the stored row is exactly what a repair not undone wrote, the incoming
    row is the one that repair replaced, and the store's own DAILY close of the period names the corrected price and not
    the incoming one. ⛔ The daily is asked because a repair can be wrong (IMMP, FCDH, PPCB, 2026-12-23): there the daily
    was set right, so the old month is let in. A later split moves every incoming row, so nothing is held then.
    `undo_repair` writes past this door. Never raises: what cannot be read leaves the write as it is.
    Off: BARS_KEEP_CORRECTED_PERIODS=0."""
    if not rows or os.environ.get(KEEP_ENV, "1").strip() == "0":
        return rows
    try:
        keys = [int(r[2]) for r in rows]
        was: dict = {}
        for r in c.execute(
                "SELECT u.ts, u.o, u.h, u.l, u.c, u.c2 FROM split_repair_undo u "
                "JOIN split_repair_log g ON g.ticker=u.ticker AND g.tf=u.tf AND g.at_ms=u.at_ms "
                "JOIN ohlcv x ON x.ticker=u.ticker AND x.tf=u.tf AND x.ts=u.ts "
                "WHERE u.ticker=? AND u.tf=? AND u.ts>=? AND u.ts<=? AND g.reverted_at_ms IS NULL "
                "AND x.o IS u.o2 AND x.h IS u.h2 AND x.l IS u.l2 AND x.c IS u.c2",
                (ticker, tf, min(keys), max(keys))):
            was.setdefault(int(r[0]), []).append(r[1:])
        if not was:
            return rows
        out = [r for r in rows if not any(_puts_back(c, ticker, tf, r, w) for w in was.get(int(r[2]), ()))]
        if len(out) == len(rows):
            return rows
        _log.info("[split-repair] %s tf=%s: %d corrected rows kept, the vendor's old prices not written",
                  ticker, tf, len(rows) - len(out))
        return out
    except Exception:  # noqa: BLE001 - no repair ever ran here, or unreadable: the write goes ahead as asked
        return rows


def _puts_back(c, ticker: str, tf: str, row, was) -> bool:
    """Is `row` the pre-image `was` (o, h, l, c, corrected c), with the stored daily on the corrected side?"""
    if any(_apart(a, b) > SAME_ROW for a, b in zip(row[3:7], was[:4])):
        return False
    ts = int(row[2])
    day = date(ts // 10000, ts // 100 % 100, ts % 100)
    first = ts if tf == "M" else int((day - timedelta(days=day.weekday())).strftime("%Y%m%d"))
    last = ts // 100 * 100 + 31 if tf == "M" else int((day + timedelta(days=6 - day.weekday())).strftime("%Y%m%d"))
    d = c.execute("SELECT c FROM ohlcv WHERE ticker=? AND tf='D' AND ts>=? AND ts<=? ORDER BY ts DESC LIMIT 1",
                  (ticker, first, last)).fetchone()
    return bool(d) and _apart(d[0], was[4]) <= DAILY_AGREES and _apart(d[0], row[6]) >= DAILY_DIFFERS


def undo_repair(ticker: str, tf: str, at_ms: Optional[int] = None) -> dict:
    """REVERT one store repair (default: the newest not yet reverted) by compare-and-set: a row is restored to its
    pre-image only where it still holds exactly the post-image the repair wrote; a row written since is left."""
    import time
    from api.services import bars_sqlite
    ticker = ticker.upper()
    with bars_sqlite._WRITE_LOCK:
        c = bars_sqlite._conn()
        if c.in_transaction:
            c.commit()
            bars_sqlite._committed(c)
        c.execute("BEGIN IMMEDIATE")
        try:
            for ddl in _UNDO_DDL:
                c.execute(ddl)
            if at_ms is None:
                row = c.execute("SELECT MAX(at_ms) FROM split_repair_log WHERE ticker=? AND tf=? "
                                "AND reverted_at_ms IS NULL", (ticker, tf)).fetchone()
                at_ms = row[0] if row else None
            if at_ms is None:
                c.rollback()
                bars_sqlite._rolled_back(c)
                return {"status": "nothing", "restored": 0, "skipped": 0}
            total = c.execute("SELECT COUNT(*) FROM split_repair_undo WHERE ticker=? AND tf=? AND at_ms=?",
                              (ticker, tf, int(at_ms))).fetchone()[0]
            cur = c.execute(
                "UPDATE ohlcv AS x SET o = u.o, h = u.h, l = u.l, c = u.c, v = u.v "
                "FROM split_repair_undo AS u WHERE u.ticker=? AND u.tf=? AND u.at_ms=? "
                "AND x.ticker = u.ticker AND x.tf = u.tf AND x.ts = u.ts "
                "AND x.o IS u.o2 AND x.h IS u.h2 AND x.l IS u.l2 AND x.c IS u.c2 AND x.v IS u.v2",
                (ticker, tf, int(at_ms)))
            restored = max(0, cur.rowcount or 0)
            if restored:
                bars_sqlite.bump_series_revs(c, [(ticker, tf)], history=True, changed_from=None)
                bars_sqlite._stamp_txn(c, [(ticker, tf)])
            c.execute("UPDATE split_repair_log SET reverted_at_ms=?, restored=?, skipped=? "
                      "WHERE ticker=? AND tf=? AND at_ms=?",
                      (int(time.time() * 1000), restored, total - restored, ticker, tf, int(at_ms)))
            c.commit()
            bars_sqlite._committed(c)
        except BaseException:
            c.rollback()
            bars_sqlite._rolled_back(c)
            raise
    return {"status": "reverted", "at_ms": int(at_ms), "restored": restored, "skipped": total - restored}


def repair_all_tfs(ticker: str, *, apply: bool = False,
                   splits: Optional[Sequence[tuple[str, float]]] = None,
                   ) -> list[dict]:
    return [repair_ticker(ticker, tf, splits=splits, apply=apply)
            for tf in REPAIR_TFS]


def sweep(tickers: Iterable[str], *, apply: bool = False,
          tfs: Sequence[str] = REPAIR_TFS) -> list[dict]:
    """Repair a list of tickers, isolating each one's failure.

    ⚠️ ONE TICKER'S EXCEPTION MUST NOT END THE SWEEP — a universe pass that dies
    on ticker 40 of 3,742 repairs 39 and reports success for the run.
    """
    out: list[dict] = []
    for t in tickers:
        for tf in tfs:
            try:
                out.append(repair_ticker(t, tf, apply=apply))
            except Exception as e:  # noqa: BLE001
                _log.warning("[split-repair] %s tf=%s failed: %s", t, tf, e)
                out.append({"ticker": str(t).upper(), "tf": tf, "error": str(e),
                            "boundaries": [], "changed": 0, "written": 0,
                            "scanned": 0, "applied": False})
    return out
