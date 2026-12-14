"""THE STORE'S GRAIN OVER WHAT IS ALREADY STORED, ONCE (2026-12-13). ONE SWITCH: BARS_REGRAIN.

WHY. The store's grain is 4 decimals (`bars_fetch.PRICE_DP`) and whole shares, and since this change every write door
holds it (`bars_sqlite._grained`: `put_bars`, `put_bars_many`, `replace_ticker_tf_rows`). The rows stored before did not
all: the live feed wrote raw floats until 25a3d5530b (2026-12-09 21:14 CT: 0.270001, a volume of 925.276412), and the
12-12/13 sweeps found 57 rows past 4 decimals, every one dated on or before 2026-12-09 (FFR 0.43615 against the vendor's
0.4361, OTGAW 0.30995 against 0.31). They sit on BOTH tiers: in the worker's store (the device packs carry them exactly,
`ffseed_format.smallest_exact_scale`) and in bars-api's (/api/bars), and every comparison that could have repaired them
(one_writer, pack_reconcile, the settle) rounds to 4 decimals first. A re-read that only restates them is no change
(`bars_sqlite._restates`, #5200), so nothing else ever will.

WHAT. Every series of this store (every ticker, every timeframe, D / W / M included), in ticker order: the rows past the
grain (a price whose `round(x, PRICE_DP)` is not itself, a volume that is not whole: `bars_sqlite.off_grain`, after an
SQL prefilter of its own, never the read door) become the same row at the grain (`bars_sqlite._grain_px`, Python's
round: 0.30995 -> 0.31, 0.43615 -> 0.4361; the volume's whole shares, `int`, as the door keeps them). A 4-decimal price
never moves; no price moves by more than 0.00005. Left as they are, and counted:
  * `repair_held`: a row an un-reverted split / basis repair wrote (its undo log, compare-and-set on what it wrote, must
    still find it: split_heal_undo, split_repair_undo, junction_repair_undo, wm_rewrite_undo);
  * `split_pending` (tickers): a split the split check has not finished (waiting, failed, refused) or was told to leave;
  * `zero`: a row whose price would round to 0 (an impossible bar);
  * `subpenny`: a row with ANY price below $0.01 (`SUBPENNY`). The 0.00005 a re-grain may move is a visible share of
    such a price (production's first dry pass, 12-14: AAGC 5m 0.00035 -> 0.0003, 14.3%), so it keeps its stored digits
    (the device packs leave such a series out, `ffseed_format.OffGrainError`, and the server answers it as stored).
THE WRITE: compare-and-set per row (only while it is still exactly what was read), BATCH rows a transaction, each row's
pre- and post-image in `regrain_undo` (bars.db) IN THE SAME TRANSACTION, history_rev moved ONCE per changed series (in
its one transaction, or after the last of several: `bars_sqlite.bump_history_once`), served caches dropped. `undo` puts
back, once, every logged row still exactly as written.
WHEN. bars-api: the leader's settle loop, beside `bars_15m_from_5m`. Worker: its nightly seed build, BEFORE the packs are
built (`ffseed._nightly`), so that night's packs carry the grained rows. Each tier re-grains ITS OWN store. Quiet hours
only (`bars_vendor_check._must_stop`: never 04:00-20:00 ET, never beside the night fill or a split run), once per night
and mode; at most CAP rows and BUDGET_S seconds a night (paced: `bars_vendor_check.REST`); RESUMABLE (DATA_DIR/
bars_regrain.json: the cursor, per mode); a pass that reached the end is done (a new mode, or deleting the state file,
starts another). Local reads only: NO vendor call.
ONE SWITCH, on bars-api AND worker (read per night): BARS_REGRAIN = "0" (default: off) | "dry" (FIRST: the same scan,
counts per timeframe and the TOP largest changes on one line `[regrain] (dry) {...}`, writes nothing) | "1" | "undo".
Knobs: BARS_REGRAIN_CAP (rows a night), BARS_REGRAIN_BUDGET_S (seconds a night).
"""
from __future__ import annotations

import json
import logging
import os
import time
from datetime import date, datetime
from typing import Callable, Dict, List, Optional, Tuple
from zoneinfo import ZoneInfo

_log = logging.getLogger(__name__)
_ET = ZoneInfo("America/New_York")
ENV = "BARS_REGRAIN"
TFS = ("1", "5", "15", "30", "60", "D", "W", "M")
CAP_DEFAULT = 50_000
BUDGET_S_DEFAULT = 600.0
BATCH = 2000
TOP = 20
STATE_FILE = "bars_regrain.json"
_COUNTS = ("tickers", "series", "rows", "written", "raced", "repair_held", "split_pending", "zero", "subpenny",
           "failed")
#: a row with any price below this keeps its stored digits (module doc: `subpenny`)
SUBPENNY = 0.01
_UNDO_DDL = ("CREATE TABLE IF NOT EXISTS regrain_undo (ticker TEXT NOT NULL, tf TEXT NOT NULL, at_ms INTEGER NOT NULL, "
             "ts INTEGER NOT NULL, o REAL, h REAL, l REAL, c REAL, v REAL, o2 REAL, h2 REAL, l2 REAL, c2 REAL, v2 INTEGER, "
             "reverted INTEGER, PRIMARY KEY (ticker, tf, at_ms, ts)) WITHOUT ROWID")
#: the split / basis repairs' undo logs: (the rows' table, the join to the log row that says it is not reverted)
_HELD_BY = (
    ("SELECT u.ts FROM split_heal_undo u JOIN split_heal_undo_log g ON g.ticker = u.ticker AND g.tf = u.tf "
     "AND g.healed_at_ms = u.healed_at_ms WHERE u.ticker=? AND u.tf=? AND g.reverted_at_ms IS NULL"),
    ("SELECT u.ts FROM split_repair_undo u JOIN split_repair_log g ON g.ticker = u.ticker AND g.tf = u.tf "
     "AND g.at_ms = u.at_ms WHERE u.ticker=? AND u.tf=? AND g.reverted_at_ms IS NULL"),
    "SELECT ts FROM junction_repair_undo WHERE ticker=? AND tf=? AND reverted IS NULL",
    "SELECT ts FROM wm_rewrite_undo WHERE ticker=? AND tf=? AND reverted IS NULL",
)
_state: dict = {"running": False, "ended": None}


def mode() -> str:
    """"off" (the default) | "dry" | "on" | "undo"."""
    v = os.environ.get(ENV, "0").strip().lower()
    return {"1": "on", "on": "on", "true": "on", "dry": "dry", "undo": "undo"}.get(v, "off")


def cap() -> int:
    try:
        return max(1, int(os.environ.get("BARS_REGRAIN_CAP") or CAP_DEFAULT))
    except ValueError:
        return CAP_DEFAULT


def budget_s() -> float:
    try:
        return max(1.0, float(os.environ.get("BARS_REGRAIN_BUDGET_S") or BUDGET_S_DEFAULT))
    except ValueError:
        return BUDGET_S_DEFAULT


def _path(name: str) -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), name)


def _candidates_sql() -> str:
    """The prefilter: a superset of `bars_sqlite.off_grain` (a double SQLite's ROUND maps to itself is one Python's round
    maps to itself), evaluated inside one series' primary-key range."""
    from api.services.bars_fetch import PRICE_DP
    dp = int(PRICE_DP)
    px = " OR ".join(f"ROUND({k}, {dp}) != {k}" for k in "ohlc")
    return (f"SELECT ts, o, h, l, c, v FROM ohlcv WHERE ticker=? AND tf=? AND ({px} OR v != CAST(v AS INTEGER)) "
            "ORDER BY ts")


def regrained(old: tuple) -> tuple:
    """(o, h, l, c, v) at the store's grain: the write door's own rounding (`bars_sqlite._grain_px`), whole shares."""
    from api.services import bars_sqlite
    o, h, l, c, v = old
    return (*(bars_sqlite._grain_px(x) for x in (o, h, l, c)), None if v is None else int(float(v)))


def plan_series(sym: str, tf: str) -> Tuple[List[tuple], dict]:
    """([(ts, stored (o, h, l, c, v), at the grain)], counts) of one series. READ ONLY, SQL of its own."""
    from api.services import bars_sqlite
    counts = {"repair_held": 0, "zero": 0, "subpenny": 0}
    c = bars_sqlite._conn()
    rows = [r for r in c.execute(_candidates_sql(), (sym, str(tf))).fetchall() if bars_sqlite.off_grain(*r[1:6])]
    if not rows:
        return [], counts
    held = _held_keys(c, sym, tf)
    out = []
    for r in rows:
        if int(r[0]) in held:
            counts["repair_held"] += 1
            continue
        new = regrained(tuple(r[1:6]))
        if any(x is not None and float(x) > 0 and not float(y) > 0 for x, y in zip(r[1:5], new[:4])):
            counts["zero"] += 1
            continue
        if any(x is not None and float(x) < SUBPENNY for x in r[1:5]):
            counts["subpenny"] += 1
            continue
        out.append((int(r[0]), tuple(r[1:6]), new))
    return out, counts


def _held_keys(c, sym: str, tf: str) -> set:
    """The keys of `sym` / `tf` an un-reverted split / basis repair wrote (a table not there yet holds none)."""
    import sqlite3
    out: set = set()
    for sql in _HELD_BY:
        try:
            out.update(int(r[0]) for r in c.execute(sql, (sym, str(tf))).fetchall())
        except sqlite3.OperationalError:
            pass
    return out


def _split_pending() -> Optional[set]:
    """The tickers (split_auto's spelling) whose split the split check has not finished, or was told to leave. None: the
    record cannot be read (that night's pass does not start)."""
    from api.services import split_auto
    try:
        tick = split_auto._load().get("tickers") or {}
        out = {split_auto._norm(s) for s, t in tick.items()
               if isinstance(t, dict) and t.get("state") in ("waiting", "failed", "refused")}
        return out | {split_auto._norm(s) for s in split_auto.left_alone()}
    except Exception:  # noqa: BLE001
        return None


def apply_series(sym: str, tf: str, rows: List[tuple], at_ms: Optional[int] = None) -> Tuple[int, int]:
    """Write `rows` ([(ts, old, new)]): compare-and-set, BATCH a transaction, the pre / post image to `regrain_undo` in the
    same transaction, history_rev moved ONCE for the series. (written, raced)."""
    from api.services import bars_sqlite as bs
    sym, tf = sym.upper(), str(tf)
    at_ms = int(at_ms if at_ms is not None else time.time() * 1000)
    parts = [rows[i:i + BATCH] for i in range(0, len(rows), BATCH)]
    acc: dict = {}
    written = raced = 0
    for part in parts:
        with bs._WRITE_LOCK:
            c = bs._conn()
            if c.in_transaction:
                c.commit()
                bs._committed(c)
            c.execute("BEGIN IMMEDIATE")
            try:
                c.execute(_UNDO_DDL)
                done = [(t, old, new) for t, old, new in part if c.execute(
                    "UPDATE ohlcv SET o=?, h=?, l=?, c=?, v=? WHERE ticker=? AND tf=? AND ts=? AND o IS ? AND h IS ? "
                    "AND l IS ? AND c IS ? AND v IS ?", (*new, sym, tf, int(t), *old)).rowcount]
                if done:
                    c.executemany("INSERT OR REPLACE INTO regrain_undo VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL)",
                                  [(sym, tf, at_ms, int(t), *old, *new) for t, old, new in done])
                    lo = min(int(t) for t, _o, _n in done)
                    if len(parts) == 1:
                        bs.bump_series_revs(c, [(sym, tf)], history=True, changed_from=lo)
                    else:                                  # rev only: the history moves once, after the last part
                        bs.bump_series_revs(c, [(sym, tf)])
                        acc["hist"] = bs._min_merge(acc.get("hist") or {}, {(sym, tf): lo})
                c.commit()
                bs._committed(c)
            except BaseException:
                c.rollback()
                bs._rolled_back(c)
                raise
        if done:
            bs._track(((sym, tf),))
        written += len(done)
        raced += len(part) - len(done)
    if acc.get("hist"):
        bs.bump_history_once(acc)
    return written, raced


def undo() -> int:
    """Put back every logged row still exactly as written, series by series, once. How many."""
    from api.services import bars_sqlite as bs
    from api.services import intraday_split_heal as ish
    import sqlite3
    try:
        logged = bs._conn().execute("SELECT ticker, tf, at_ms, ts, o, h, l, c, v, o2, h2, l2, c2, v2 FROM regrain_undo "
                                    "WHERE reverted IS NULL ORDER BY ticker, tf, at_ms DESC, ts").fetchall()
    except sqlite3.OperationalError:
        return 0
    by: Dict[tuple, list] = {}
    for r in logged:
        by.setdefault((r[0], r[1]), []).append(r)
    n = 0
    for (sym, tf), rs in by.items():
        acc: dict = {}
        parts = [rs[i:i + BATCH] for i in range(0, len(rs), BATCH)]
        for part in parts:
            with bs._WRITE_LOCK:
                c = bs._conn()
                if c.in_transaction:
                    c.commit()
                    bs._committed(c)
                c.execute("BEGIN IMMEDIATE")
                try:
                    back = [r for r in part if c.execute(
                        "UPDATE ohlcv SET o=?, h=?, l=?, c=?, v=? WHERE ticker=? AND tf=? AND ts=? AND o IS ? AND h IS ? "
                        "AND l IS ? AND c IS ? AND v IS ?", (*r[4:9], sym, tf, r[3], *r[9:14])).rowcount]
                    c.executemany("UPDATE regrain_undo SET reverted=1 WHERE ticker=? AND tf=? AND at_ms=? AND ts=?",
                                  [(sym, tf, r[2], r[3]) for r in part])
                    if back:
                        lo = min(int(r[3]) for r in back)
                        if len(parts) == 1:
                            bs.bump_series_revs(c, [(sym, tf)], history=True, changed_from=lo)
                        else:
                            bs.bump_series_revs(c, [(sym, tf)])
                            acc["hist"] = bs._min_merge(acc.get("hist") or {}, {(sym, tf): lo})
                    c.commit()
                    bs._committed(c)
                except BaseException:
                    c.rollback()
                    bs._rolled_back(c)
                    raise
            if back:
                bs._track(((sym, tf),))
            n += len(back)
        if acc.get("hist"):
            bs.bump_history_once(acc)
        ish._invalidate_served_caches(sym, [tf])
    return n


# ---- the night ---------------------------------------------------------------------------------------------------

def _load_state() -> dict:
    try:
        with open(_path(STATE_FILE), encoding="utf-8") as f:
            s = json.load(f)
        return s if isinstance(s, dict) else {}
    except (OSError, ValueError):
        return {}


def _save_state(s: dict) -> None:
    p = _path(STATE_FILE)
    tmp = f"{p}.tmp.{os.getpid()}"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(s, f, sort_keys=True)
    os.replace(tmp, p)


def _fresh_state(how: str) -> dict:
    return {"mode": how, "cursor": "", "done": False, "nights": 0, "last_night": None,
            "counts": {k: 0 for k in _COUNTS}, "per_tf": {tf: 0 for tf in TFS}, "top": []}


def _owed(night: int) -> bool:
    """This mode's pass is not done, and has not run for `night`."""
    st = _load_state()
    return not (st.get("mode") == mode() and (st.get("done") or st.get("last_night") == int(night)))


def due(now: datetime) -> Optional[int]:
    """bars-api: the settled day to run for, or None (the leader's settle done, quiet hours, owed)."""
    from api.services import bars_live_store as bls, bars_night_fill as fill, bars_vendor_check as vc
    night = int(bls._settle.get("done_ymd") or 0)
    if mode() == "off" or not (night and bls.SETTLE_ENABLED and bls.enabled()) or bls._settle.get("running") \
            or vc._must_stop(now) or fill.due(now) is not None:
        return None
    return night if _owed(night) else None


def before_build(asof: date, now: Optional[datetime] = None,
                 clock: Optional[Callable[[], datetime]] = None) -> Optional[dict]:
    """The worker: the night's share before its packs are built from the store (`ffseed._nightly`). Never raises."""
    try:
        from api.services import bars_vendor_check as vc
        now = now or datetime.now(_ET)
        night = int(asof.strftime("%Y%m%d"))
        if mode() == "off" or vc._must_stop(now) or not _owed(night):
            return None
        return run(night, tier="worker", clock=clock)
    except Exception as e:  # noqa: BLE001 - the packs are built whatever happened here
        _log.warning("[regrain] the worker's pass failed (the packs are built as the store is): %s", type(e).__name__)
        return None


def _pct(old, new) -> float:
    try:
        return abs(float(new) / float(old) - 1.0) * 100.0 if float(old) else 0.0
    except (TypeError, ValueError):
        return 0.0


def _top(top: list, sym: str, tf: str, rows: List[tuple]) -> list:
    """The TOP largest changes so far (by the largest relative price change, then the volume's)."""
    for t, old, new in rows:
        pct = max(_pct(a, b) for a, b in zip(old[:4], new[:4]))
        dv = abs(float(old[4] or 0) - float(new[4] or 0))
        top.append({"sym": sym, "tf": tf, "ts": int(t), "old": list(old), "new": list(new), "pct": round(pct, 6),
                    "dv": round(dv, 6)})
    return sorted(top, key=lambda x: (-x["pct"], -x["dv"], x["sym"], x["tf"], x["ts"]))[:TOP]


def _tickers(after: str) -> List[str]:
    """Every ticker this store holds rows of, past the cursor, in order (one primary-key seek each)."""
    from api.services import bars_sqlite
    out, cur = [], str(after or "")
    c = bars_sqlite._conn()
    while True:
        r = c.execute("SELECT ticker FROM ohlcv WHERE ticker>? ORDER BY ticker LIMIT 1", (cur,)).fetchone()
        if r is None:
            return out
        cur = str(r[0])
        out.append(cur)


def run(night: int, *, clock: Optional[Callable[[], datetime]] = None, tier: str = "bars-api",
        symbols: Optional[List[str]] = None) -> dict:
    """One night's share of the pass, from the saved cursor (module doc)."""
    from api.services import bars_api_roles, bars_live_store as bls, bars_vendor_check as vc
    from api.services import intraday_split_heal as ish, split_auto
    how = mode()
    if how == "off":
        return {"refused": f"{ENV} is off"}
    bars_api_roles.leader_only("re-grain")
    clock = clock or (lambda: datetime.now(_ET))
    st = _load_state()
    if st.get("mode") != how:
        st = _fresh_state(how)
    st["nights"] = int(st.get("nights") or 0) + 1
    st["last_night"] = int(night)
    total = {k: int((st.get("counts") or {}).get(k, 0)) for k in _COUNTS}
    per_tf = {tf: int((st.get("per_tf") or {}).get(tf, 0)) for tf in TFS}
    tonight = {k: 0 for k in _COUNTS}
    top = list(st.get("top") or [])
    t0, ended = time.monotonic(), "done"
    _state.update(running=True, ended=None)
    try:
        if how == "undo":
            tonight["written"] = total["written"] = undo()
        else:
            pending = _split_pending()
            if pending is None:
                ended, todo = "the split check's record is unreadable", []
            else:
                todo = [s for s in symbols if s > (st.get("cursor") or "")] if symbols is not None \
                    else _tickers(st.get("cursor") or "")
            for sym in todo:
                if vc._must_stop(clock()) or (tier == "bars-api" and bls._settle.get("running")):
                    ended = "out of time"
                    break
                if time.monotonic() - t0 >= budget_s():
                    ended = "tonight's seconds are spent"
                    break
                if tonight["rows"] >= cap():
                    ended = "tonight's rows are spent"
                    break
                busy = time.thread_time()
                got = {"tickers": 1}
                try:
                    if split_auto._norm(sym) in pending:
                        got["split_pending"] = 1
                    else:
                        changed = []
                        for tf in TFS:
                            rows, counts = plan_series(sym, tf)
                            for k, v in counts.items():
                                got[k] = got.get(k, 0) + v
                            if not rows:
                                continue
                            got["series"] = got.get("series", 0) + 1
                            got["rows"] = got.get("rows", 0) + len(rows)
                            per_tf[tf] += len(rows)
                            top = _top(top, sym, tf, rows)
                            if how == "on":
                                w, r = apply_series(sym, tf, rows)
                                got["written"] = got.get("written", 0) + w
                                got["raced"] = got.get("raced", 0) + r
                                if w:
                                    changed.append(tf)
                        if changed:
                            ish._invalidate_served_caches(sym, changed)
                except Exception as e:  # noqa: BLE001 - one ticker's failure leaves its other rows as they are
                    got["failed"] = 1                    # (what it wrote before stays counted: each part is logged)
                    _log.info("[regrain] %s: %s", sym, type(e).__name__)
                for k, v in got.items():
                    tonight[k] += v
                    total[k] += v
                st.update(cursor=sym, counts=total, per_tf=per_tf, top=top)
                _save_state(st)
                time.sleep(vc.REST * (time.thread_time() - busy))
        if ended == "done":
            st["done"] = True
        st.update(counts=total, per_tf=per_tf, top=top)
        _save_state(st)
    finally:
        _state.update(running=False, ended=ended)
    res = {"mode": how, "tier": tier, "night": int(night), "ended": ended, "done": bool(st.get("done")),
           "cursor": st.get("cursor"), "tonight": tonight, "total": total, "per_tf": per_tf, "top": top,
           "seconds": round(time.monotonic() - t0, 1)}
    _log.warning("[regrain]%s %s", "" if how == "on" else f" ({'dry' if how == 'dry' else how})",
                 json.dumps(res, sort_keys=True))
    return res


def status() -> dict:
    return {"mode": mode(), "cap": cap(), "budget_s": budget_s(), **_state, "pass": _load_state()}
