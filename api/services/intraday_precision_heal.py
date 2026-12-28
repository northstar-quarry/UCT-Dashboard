"""THE INTRADAY ROWS STILL AT 2 DECIMALS, re-read from the vendor and put back at 4 (2026-12-18). DARK.

WHY. Until a9f070cabc made the store 4-decimal (`bars_fetch.PRICE_DP`, 2026-08-09), every stored price was rounded to
2 decimals at the provider boundaries, and the 1m / 5m / 15m / 30m / 60m rows written before it still are. Nothing reads
them again: `daily_precision_heal` covers D only (and stops at its UNTIL), `bars_regrain` only moves a row with MORE than
4 decimals, and every comparison that could repair them (the settle, the vendor check, one_writer) looks at recent rows.
For a sub-$1 ticker the error is up to 1.7% of the price (0.34 stored where the vendor holds 0.345), and the worker's
store (the device packs: 60m back ~7 months) and bars-api's differ wherever one was re-read and the other was not.

WHAT. Per ticker (lowest-priced first: the largest relative error), its stored intraday rows dated before UNTIL, read AS
STORED (SQL of its own, never the read door), against the vendor's bars over the same span, read PROVEN complete
(`bars_night_fill.read_proven`, `vendor_minutes.vendor_minute_bars`: every page status OK, every page read; an error,
an empty or a partial answer changes NOTHING, and a bar the answer lacks is left alone: nothing is concluded from
silence). Massive's own 1m for the 1m; its own 5m for the 5m, and the 15m / 30m / 60m made from that 5m as the store
makes them (`bars_fetch._resample_derived`). Every read a ticker needs is made before anything of it is written.
A FIELD is corrected ONLY when the stored price EQUALS the vendor's ROUNDED TO 2 decimals (Python's round or half-up:
`daily_precision_heal._two`) and differs from the vendor's 4-decimal value; it becomes that 4-decimal value. A ROW is
touched only when each of its o / h / l / c is either the vendor's at 4 decimals or such a 2-decimal copy (any other
field: another basis, a corrected bar, a newer read: counted `not_rounded_vendor`, left whole), and the result is a
possible bar (high over the body, low under it, low above 0). The volume is never written. Left alone, and counted:
a row an un-reverted split / basis repair wrote (`held`: `bars_regrain._held_keys`), a key the spike repair replaced,
a row with no price (`unpriced`), and every row of a ticker whose split the split check has not finished
(`split_pending`, `bars_regrain._split_pending`; an unreadable record: the night does not start).
THE WRITE: compare-and-set per row (only while it is still exactly what was read), BATCH rows a transaction, each row's
pre- and post-image logged in `precision_heal_undo` (bars.db) IN THE SAME TRANSACTION, BEFORE its UPDATE; history_rev
moved ONCE per changed series (`changed_from` = its oldest changed key, so every holder re-reads it: the
`[bars-history-bump] deep bumps caller=intraday_precision_heal...` lines are this pass), served caches dropped.
UNDO, per night, on the tier that wrote it: `python -m api.services.intraday_precision_heal undo <night>` puts back
every logged row still exactly as written; a row written since is kept.

WHEN. bars-api: the leader's settle loop, LAST (after the night fill, the vendor check and the other night passes,
and only while none of them is due), once per settled day. Worker: its nightly seed build, BEFORE the packs are built
(`ffseed._nightly`, beside `bars_regrain`), so that night's packs carry the corrected rows. Each tier heals ITS OWN
store. Quiet hours only (`bars_vendor_check._must_stop`: never 04:00-20:00 ET, never beside the night fill or a split
run; bars-api: never while a settle runs). RESUMABLE (DATA_DIR/precision_heal_intraday.json: the price order, the
position, per mode); a pass that reached the end is done (a new mode or UNTIL, or deleting the state file, starts
another). A ticker whose read failed is asked again after the order is through, at most MAX_ATTEMPTS times.
BOUNDED: at most BARS_PRECISION_HEAL_INTRADAY_MAX_CALLS vendor pages a night (the settle's vendor pace,
`bars_live_store._settle_take`; a ticker cut by the cap is left whole and read again next night), BUDGET seconds a
night (bars-api BARS_PRECISION_HEAL_INTRADAY_BUDGET_S, worker BARS_PRECISION_HEAL_INTRADAY_WORKER_BUDGET_S), BREAKER
failed tickers in a row stop the night, and after each ticker it rests `bars_vendor_check.REST` times the processor
time it took.
ONE SWITCH, on bars-api AND worker (read per night): BARS_PRECISION_HEAL_INTRADAY = "0" (default: off, no vendor call)
| "dry" (FIRST: the same reads, counts per timeframe and the TOP largest changes on `[i-precision] (dry) {...}`, writes
nothing) | "1".
"""
from __future__ import annotations

import json
import logging
import os
import time
from datetime import date, datetime
from decimal import Decimal
from typing import Callable, Dict, List, Optional, Tuple
from zoneinfo import ZoneInfo

_log = logging.getLogger(__name__)
_ET = ZoneInfo("America/New_York")
ENV = "BARS_PRECISION_HEAL_INTRADAY"
TFS = ("1", "5", "15", "30", "60")
FROM_FIVE = ("5", "15", "30", "60")           # read from the vendor's 5m (15 / 30 / 60 made from it)
DERIVED = ("15", "30", "60")
FIELDS = "ohlc"
UNTIL_DEFAULT = "2026-08-13"                  # rows from here on (ET) were written at 4 decimals
MAX_CALLS_DEFAULT = 3000
BUDGET_S_DEFAULT = 1200.0
WORKER_BUDGET_S_DEFAULT = 600.0
BREAKER = 10
MAX_ATTEMPTS = 3
BATCH = 2000
TOP = 20
_EPS = 1e-9
STATE_FILE = "precision_heal_intraday.json"
_COUNTS = ("tickers", "series", "rows", "fields", "written", "raced", "same", "not_rounded_vendor", "vendor_lacks",
           "held", "unpriced", "inconsistent", "split_pending", "empty", "failed", "calls")
UNDO_TABLE = "precision_heal_undo"
#: (2026-12-24) the undo log's shape, any table name: `bars_half_tick_repair` writes and undoes through
#: `apply_series` / `undo` with a table of its own (`half_tick_undo`).
_UNDO_DDL_T = ("CREATE TABLE IF NOT EXISTS {table} (night INTEGER NOT NULL, ticker TEXT NOT NULL, "
               "tf TEXT NOT NULL, ts INTEGER NOT NULL, o REAL, h REAL, l REAL, c REAL, v REAL, o2 REAL, h2 REAL, l2 REAL, "
               "c2 REAL, at REAL NOT NULL, undone REAL, PRIMARY KEY (night, ticker, tf, ts)) WITHOUT ROWID")
_UNDO_DDL = _UNDO_DDL_T.format(table=UNDO_TABLE)
_state: dict = {"running": False, "ended": None}


class _Spent(Exception):
    """Tonight's vendor calls are spent: the ticker being read is left whole (read again next night)."""


def mode() -> str:
    """"off" (the default) | "dry" | "on"."""
    v = os.environ.get(ENV, "0").strip().lower()
    return {"1": "on", "on": "on", "true": "on", "dry": "dry"}.get(v, "off")


def until() -> str:
    """The first ET date NOT read (ISO): rows from it on were written at 4 decimals."""
    v = os.environ.get(f"{ENV}_UNTIL", UNTIL_DEFAULT).strip()
    try:
        return datetime.strptime(v, "%Y-%m-%d").strftime("%Y-%m-%d")
    except ValueError:
        return UNTIL_DEFAULT


def until_ts() -> int:
    """`until()`'s ET midnight, unix seconds: the first intraday key not read."""
    d = datetime.strptime(until(), "%Y-%m-%d")
    return int(datetime(d.year, d.month, d.day, tzinfo=_ET).timestamp())


def _num(name: str, default: float, lo: float) -> float:
    try:
        return max(lo, float(os.environ.get(name) or default))
    except ValueError:
        return default


def max_calls() -> int:
    return int(_num(f"{ENV}_MAX_CALLS", MAX_CALLS_DEFAULT, 1))


def budget_s(tier: str = "bars-api") -> float:
    if tier == "worker":
        return _num(f"{ENV}_WORKER_BUDGET_S", WORKER_BUDGET_S_DEFAULT, 1.0)
    return _num(f"{ENV}_BUDGET_S", BUDGET_S_DEFAULT, 1.0)


def _path(name: str) -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), name)


# ---- one series --------------------------------------------------------------------------------------------------

def stored_rows(sym: str, tf: str, to: int) -> Dict[int, tuple]:
    """{ts: (o, h, l, c, v)} of the series' rows before `to`, AS STORED (SQL of its own, never the read door)."""
    from api.services import bars_sqlite
    return {int(r[0]): tuple(r[1:6]) for r in bars_sqlite._conn().execute(
        "SELECT ts, o, h, l, c, v FROM ohlcv WHERE ticker=? AND tf=? AND ts<? ORDER BY ts",
        (sym.upper(), str(tf), int(to))).fetchall()}


def _consistent(o: float, h: float, l: float, c: float) -> bool:
    return h >= max(o, c) and l <= min(o, c) and l > 0


def plan_series(stored: Dict[int, tuple], vendor: Dict[int, tuple], held=frozenset()) -> Tuple[List[tuple], dict]:
    """([(ts, stored (o, h, l, c, v), healed (o, h, l, c, v))], counts) of one series. PURE: `vendor` {ts: (o, h, l, c)}
    (the vendor's bar, any precision), `held` the keys left alone."""
    from api.services.daily_precision_heal import _two
    counts = {k: 0 for k in ("rows", "fields", "same", "not_rounded_vendor", "vendor_lacks", "held", "unpriced",
                             "inconsistent")}
    out = []
    for t in sorted(stored):
        s = stored[t]
        if t in held:
            counts["held"] += 1
            continue
        if any(x is None for x in s[:4]):
            counts["unpriced"] += 1
            continue
        v = vendor.get(t)
        if v is None:
            counts["vendor_lacks"] += 1
            continue
        new, moved, ours = [], 0, True
        for i in range(len(FIELDS)):
            sv, vv = float(s[i]), round(float(v[i]), 4)
            if abs(sv - vv) <= _EPS:
                new.append(sv)
            elif any(abs(sv - x) <= _EPS for x in _two(vv)):     # the stored price IS the vendor's at 2 decimals
                new.append(vv)
                moved += 1
            else:
                ours = False
                break
        if not ours:
            counts["not_rounded_vendor"] += 1
            continue
        if not moved:
            counts["same"] += 1
            continue
        if not _consistent(*new):
            counts["inconsistent"] += 1
            continue
        counts["rows"] += 1
        counts["fields"] += moved
        out.append((t, tuple(s), (*new, s[4])))
    return out, counts


def half_tick_low(stored: float, vendor: float) -> bool:
    """`stored` is the vendor's price stored one tick low by Python's round of a half tick: the vendor's is one PRICE_DP
    tick above it, and the half tick between them rounds to `stored` by `round` and to `vendor` half up. PURE. One rule
    for `bars_half_tick_repair` (bars-api's stored rows) and `pack_reconcile_repairs` (the worker's)."""
    from api.services.price_grain import PRICE_DP, px_half_up
    s, v = float(stored), float(vendor)
    if not (0 < s < v) or abs((v - s) - 10 ** -PRICE_DP) > _EPS:
        return False
    h = float(Decimal(repr(s)) + Decimal(1).scaleb(-PRICE_DP) / 2)
    return round(h, PRICE_DP) == s and px_half_up(h) == v


def apply_series(sym: str, tf: str, night: int, rows: List[tuple], table: str = UNDO_TABLE) -> Tuple[int, int]:
    """Write `rows` ([(ts, old, new)]): compare-and-set, BATCH a transaction, each row's pre / post image logged in
    `precision_heal_undo` BEFORE its UPDATE (same transaction), history_rev moved ONCE for the series. (written, raced)."""
    from api.services import bars_sqlite as bs
    sym, tf = sym.upper(), str(tf)
    parts = [rows[i:i + BATCH] for i in range(0, len(rows), BATCH)]
    acc: dict = {}
    written = raced = 0
    try:
        for part in parts:
            with bs._WRITE_LOCK:
                c = bs._conn()
                if c.in_transaction:
                    c.commit()
                    bs._committed(c)
                c.execute("BEGIN IMMEDIATE")
                try:
                    c.execute(_UNDO_DDL_T.format(table=table))
                    done = [(t, old, new) for t, old, new in part if c.execute(
                        "SELECT 1 FROM ohlcv WHERE ticker=? AND tf=? AND ts=? AND o IS ? AND h IS ? AND l IS ? AND c IS ? "
                        "AND v IS ?", (sym, tf, int(t), *old)).fetchone()]
                    if done:
                        now = time.time()
                        c.executemany(f"INSERT OR REPLACE INTO {table} VALUES "
                                      "(?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL)",
                                      [(int(night), sym, tf, int(t), *old, *new[:4], now) for t, old, new in done])
                        c.executemany("UPDATE ohlcv SET o=?, h=?, l=?, c=? WHERE ticker=? AND tf=? AND ts=?",
                                      [(*new[:4], sym, tf, int(t)) for t, _old, new in done])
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
            written += len(done)                       # committed: counted before anything after it can raise
            raced += len(part) - len(done)
            if done:
                bs._track(((sym, tf),))
    except BaseException as e:                 # a part that raised: what the parts before it wrote still moves
        try:                                   # the history once (devices re-read it), and undo still has its log
            e.series_written = written         # what this series committed before it raised (the caller counts it)
        except Exception:  # noqa: BLE001 - an exception refusing attributes: the count is only lost
            pass
        if acc.get("hist"):
            try:
                bs.bump_history_once(acc)
            except Exception as e2:  # noqa: BLE001 - never masks the error being raised
                _log.warning("[%s] %s %s: history not moved after a failed part: %s", table, sym, tf,
                             type(e2).__name__)
        raise
    if acc.get("hist"):
        bs.bump_history_once(acc)
    return written, raced


def undo(night: int, table: str = UNDO_TABLE, tag: str = "i-precision") -> dict:
    """Put back every row `night`'s pass wrote on this store, each only while it is still exactly as written (a row
    written since is kept). {restored, kept}."""
    import sqlite3

    from api.services import bars_sqlite as bs
    from api.services import intraday_split_heal as ish
    try:
        logged = bs._conn().execute(
            f"SELECT ticker, tf, ts, o, h, l, c, v, o2, h2, l2, c2 FROM {table} WHERE night=? AND undone IS NULL "
            "ORDER BY ticker, tf, ts", (int(night),)).fetchall()
    except sqlite3.OperationalError:
        return {"restored": 0, "kept": 0}
    by: Dict[tuple, list] = {}
    for r in logged:
        by.setdefault((r[0], r[1]), []).append(r)
    out = {"restored": 0, "kept": 0}
    for (sym, tf), rs in sorted(by.items()):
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
                        "UPDATE ohlcv SET o=?, h=?, l=?, c=? WHERE ticker=? AND tf=? AND ts=? AND o IS ? AND h IS ? "
                        "AND l IS ? AND c IS ? AND v IS ?", (*r[3:7], sym, tf, r[2], *r[8:12], r[7])).rowcount]
                    c.executemany(f"UPDATE {table} SET undone=? WHERE night=? AND ticker=? AND tf=? AND ts=?",
                                  [(time.time(), int(night), sym, tf, r[2]) for r in part])
                    if back:
                        lo = min(int(r[2]) for r in back)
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
            out["restored"] += len(back)
            out["kept"] += len(part) - len(back)
        if acc.get("hist"):
            bs.bump_history_once(acc)
        ish._invalidate_served_caches(sym, [tf])
    _log.warning("[%s] undo %s: %s", tag, night, out)
    return out


# ---- one ticker --------------------------------------------------------------------------------------------------

def _bars(rows: list) -> Dict[int, tuple]:
    return {int(b["t"]): (b["o"], b["h"], b["l"], b["c"]) for b in rows}


def vendor_series(sym: str, lows: Dict[str, int], to: int, read: Callable, take: Callable) -> Dict[str, Dict[int, tuple]]:
    """{tf: {ts: (o, h, l, c)}} of the vendor for each tf in `lows` ({tf: the first stored key}), over [low, to). Every
    read is PROVEN (raises otherwise) and every one is made before this returns: nothing is written from half of it."""
    from api.services import bars_fetch
    out: Dict[str, Dict[int, tuple]] = {}
    five_lo = min((lows[tf] for tf in FROM_FIVE if tf in lows), default=None)
    if five_lo is not None:
        five = read(sym, five_lo, to, minutes=5, take=take)
        out["5"] = _bars(five)
        if any(tf in lows for tf in DERIVED):
            fifteen = bars_fetch._resample_derived("15", five)
            out["15"] = _bars(fifteen)
            out["30"] = _bars(bars_fetch._resample_derived("30", fifteen))
            out["60"] = _bars(bars_fetch._resample_derived("60", fifteen))
    if "1" in lows:
        out["1"] = _bars(read(sym, lows["1"], to, minutes=1, take=take))
    return out


def heal_ticker(sym: str, night: int, how: str, read: Callable, take: Callable, pending: set) -> Tuple[dict, list]:
    """(counts, [(tf, ts, old, new)] the largest changes) of one ticker. Raises when a vendor read is not proven (or
    `_Spent`): then nothing of it was written."""
    from api.services import bars_regrain, bars_sqlite, spike_repair, split_auto
    from api.services import intraday_split_heal as ish
    got: Dict[str, int] = {"tickers": 1}
    if split_auto._norm(sym) in pending:
        got["split_pending"] = 1
        return got, []
    to = until_ts()
    stored = {tf: r for tf in TFS if (r := stored_rows(sym, tf, to))}
    if not stored:
        return got, []
    vendor = vendor_series(sym, {tf: min(r) for tf, r in stored.items()}, to, read, take)
    if not any(vendor.get(tf) for tf in stored):
        got["empty"] = 1
    per_tf: Dict[str, int] = {}
    changes, changed = [], []
    c = bars_sqlite._conn()
    for tf, rows in stored.items():
        held = bars_regrain._held_keys(c, sym, tf) | spike_repair.repaired_keys(sym, tf, min(rows), to)
        plan, counts = plan_series(rows, vendor.get(tf) or {}, held)
        for k, v in counts.items():
            got[k] = got.get(k, 0) + v
        if not plan:
            continue
        got["series"] = got.get("series", 0) + 1
        per_tf[tf] = len(plan)
        changes += [(tf, t, old, new) for t, old, new in plan]
        if how == "on":
            w, r = apply_series(sym, tf, night, plan)
            got["written"] = got.get("written", 0) + w
            got["raced"] = got.get("raced", 0) + r
            if w:
                changed.append(tf)
    if changed:
        ish._invalidate_served_caches(sym, changed)
    got["per_tf"] = per_tf          # (folded by the caller)
    return got, changes


# ---- the order: lowest price first -------------------------------------------------------------------------------

def order(symbols: Optional[List[str]] = None) -> List[str]:
    """Every ticker with an intraday row before UNTIL, lowest price first (the close of its newest such row: the
    largest relative error first), then by name. One primary-key seek per ticker and timeframe."""
    from api.services import bars_regrain, bars_sqlite
    c = bars_sqlite._conn()
    to = until_ts()
    keyed = []
    for sym in (symbols if symbols is not None else bars_regrain._tickers("")):
        px, any_row = None, False
        for tf in TFS:
            r = c.execute("SELECT c FROM ohlcv WHERE ticker=? AND tf=? AND ts<? ORDER BY ts DESC LIMIT 1",
                          (sym, tf, to)).fetchone()
            if r is None:
                continue
            any_row = True
            if r[0] is not None and px is None:
                px = float(r[0])
        if any_row:
            keyed.append((px is None, px or 0.0, sym))
    return [s for _n, _p, s in sorted(keyed)]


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
    return {"mode": how, "until": until(), "order": None, "pos": 0, "failed": {}, "done": False, "nights": 0,
            "last_night": None, "counts": {k: 0 for k in _COUNTS}, "per_tf": {tf: 0 for tf in TFS}, "top": []}


def _owed(night: int) -> bool:
    """This mode's pass is not done, and has not run for `night`."""
    st = _load_state()
    return not (st.get("mode") == mode() and st.get("until") == until()
                and (st.get("done") or st.get("last_night") == int(night)))


def _before_us() -> tuple:
    """The settle loop's other night passes, in its order: this one waits while any of them is due."""
    from api.services import bars_15m_from_5m, bars_derive_backfill, bars_night_fill, bars_own_wicks, bars_regrain
    from api.services import bars_vendor_check, daily_precision_heal
    return (bars_night_fill, bars_own_wicks, bars_15m_from_5m, bars_regrain, bars_derive_backfill, bars_vendor_check,
            daily_precision_heal)


def _another_due(now: datetime) -> Optional[str]:
    for mod in _before_us():
        try:
            if mod.due(now) is not None:
                return mod.__name__.rsplit(".", 1)[-1]
        except Exception:  # noqa: BLE001 - a pass whose due cannot be read does not hold this one back
            continue
    return None


def due(now: datetime) -> Optional[int]:
    """bars-api: the settled day to run for, or None (on, the leader's settle done, quiet hours, no other night pass
    due, owed)."""
    from api.services import bars_live_store as bls, bars_vendor_check as vc
    if mode() == "off":
        return None
    night = int(bls._settle.get("done_ymd") or 0)
    if not (night and bls.SETTLE_ENABLED and bls.enabled()) or bls._settle.get("running") or vc._must_stop(now):
        return None
    if not _owed(night) or _another_due(now) is not None:
        return None
    return night


def before_build(asof: date, now: Optional[datetime] = None, clock: Optional[Callable[[], datetime]] = None,
                 read: Optional[Callable] = None) -> Optional[dict]:
    """The worker: the night's share before its packs are built from the store (`ffseed._nightly`). Never raises."""
    try:
        if mode() == "off":
            return None
        from api.services import bars_vendor_check as vc
        now = now or datetime.now(_ET)
        night = int(asof.strftime("%Y%m%d"))
        if vc._must_stop(now) or not _owed(night):
            return None
        return run(night, tier="worker", clock=clock, read=read)
    except Exception as e:  # noqa: BLE001 - the packs are built whatever happened here
        _log.warning("[i-precision] the worker's pass failed (the packs are built as the store is): %s", type(e).__name__)
        return None


def _pct(old, new) -> float:
    try:
        return abs(float(new) / float(old) - 1.0) * 100.0 if float(old) else 0.0
    except (TypeError, ValueError):
        return 0.0


def _top(top: list, sym: str, changes: list) -> list:
    for tf, t, old, new in changes:
        pct = max(_pct(a, b) for a, b in zip(old[:4], new[:4]))
        top.append({"sym": sym, "tf": tf, "ts": int(t), "old": list(old[:4]), "new": list(new[:4]), "pct": round(pct, 4)})
    return sorted(top, key=lambda x: (-x["pct"], x["sym"], x["tf"], x["ts"]))[:TOP]


def _next(st: dict, tried: set) -> Tuple[Optional[str], str]:
    """The next ticker: the order's, then (once it is through) a failed one not tried tonight with attempts left."""
    if st["pos"] < len(st["order"]):
        return st["order"][st["pos"]], "order"
    for sym, n in sorted(st["failed"].items()):
        if int(n) < MAX_ATTEMPTS and sym not in tried:
            return sym, "retry"
    return None, ""


def run(night: int, *, tier: str = "bars-api", clock: Optional[Callable[[], datetime]] = None,
        read: Optional[Callable] = None, symbols: Optional[List[str]] = None) -> dict:
    """One night's share of the pass, from the saved position (module doc). `read(sym, lo, hi, minutes=, take=)`:
    `bars_night_fill.read_proven` by default."""
    from api.services import bars_api_roles, bars_live_store as bls, bars_regrain, bars_vendor_check as vc
    how = mode()
    if how == "off":
        return {"refused": f"{ENV} is off"}
    bars_api_roles.leader_only("intraday precision heal")
    clock = clock or (lambda: datetime.now(_ET))
    if read is None:
        from api.services import bars_night_fill
        read = bars_night_fill.read_proven
    st = _load_state()
    if st.get("mode") != how or st.get("until") != until():
        st = _fresh_state(how)
    st["nights"] = int(st.get("nights") or 0) + 1
    st["last_night"] = int(night)
    total = {k: int((st.get("counts") or {}).get(k, 0)) for k in _COUNTS}
    per_tf = {tf: int((st.get("per_tf") or {}).get(tf, 0)) for tf in TFS}
    tonight = {k: 0 for k in _COUNTS}
    top = list(st.get("top") or [])
    t0, ended, budget, cap = time.monotonic(), "done", budget_s(tier), max_calls()
    spent, errors, tried = [0], 0, set()

    def take() -> None:
        if spent[0] >= cap:
            raise _Spent()
        bls._settle_take()
        spent[0] += 1
    _state.update(running=True, ended=None)
    try:
        pending = bars_regrain._split_pending()
        if pending is None:
            ended = "the split check's record is unreadable"
        else:
            if st.get("order") is None:
                st["order"], st["pos"] = order(symbols), 0
                _save_state(st)
            while True:
                sym, src = _next(st, tried)
                if sym is None:
                    break
                if vc._must_stop(clock()) or (tier == "bars-api" and bls._settle.get("running")):
                    ended = "out of time"
                    break
                if time.monotonic() - t0 >= budget:
                    ended = "tonight's seconds are spent"
                    break
                if spent[0] >= cap:
                    ended = "tonight's vendor calls are spent"
                    break
                if errors >= BREAKER:
                    ended = "breaker"
                    break
                tried.add(sym)
                busy, before = time.thread_time(), spent[0]
                try:
                    got, changes = heal_ticker(sym, night, how, read, take, pending)
                    errors = 0
                    st["failed"].pop(sym, None)
                except _Spent:
                    tonight["calls"] += spent[0] - before
                    total["calls"] += spent[0] - before
                    ended = "tonight's vendor calls are spent"
                    break
                except Exception as e:  # noqa: BLE001 - not proven (or not written): nothing of it changed
                    from api.services.log_redaction import redact
                    _log.info("[i-precision] %s: %s", sym, redact(f"{type(e).__name__}: {e}"))
                    got, changes = {"tickers": 1, "failed": 1}, []
                    errors += 1
                    st["failed"][sym] = int(st["failed"].get(sym, 0)) + 1
                if src == "order":
                    st["pos"] += 1
                else:
                    got["tickers"] = 0                      # (counted the first time it was asked)
                got["calls"] = spent[0] - before
                for tf, n in (got.pop("per_tf", None) or {}).items():
                    per_tf[tf] += n
                for k, v in got.items():
                    tonight[k] += v
                    total[k] += v
                if changes:
                    top = _top(top, sym, changes)
                st.update(counts=total, per_tf=per_tf, top=top)
                _save_state(st)
                time.sleep(vc.REST * (time.thread_time() - busy))
        if ended == "done" and any(int(n) < MAX_ATTEMPTS for n in st["failed"].values()):
            ended = "failed tickers are asked again next night"
        if ended == "done":
            st["done"] = True
        st.update(counts=total, per_tf=per_tf, top=top)
        _save_state(st)
    finally:
        _state.update(running=False, ended=ended)
    res = {"mode": how, "tier": tier, "night": int(night), "ended": ended, "done": bool(st.get("done")),
           "pos": st.get("pos"), "of": len(st.get("order") or ()), "retry": len(st.get("failed") or {}),
           "tonight": tonight, "total": total, "per_tf": per_tf, "until": until(),
           "seconds": round(time.monotonic() - t0, 1)}
    tag = "" if how == "on" else " (dry)"
    _log.warning("[i-precision]%s %s", tag, json.dumps(res, sort_keys=True))
    for i, x in enumerate(top, 1):
        _log.warning("[i-precision]%s top %d %s %sm %s %s -> %s (%.4f%%)", tag, i, x["sym"], x["tf"],
                     datetime.fromtimestamp(x["ts"], _ET).strftime("%Y-%m-%d %H:%M ET"), x["old"], x["new"], x["pct"])
    return dict(res, top=top)


def status() -> dict:
    st = _load_state()
    st.pop("order", None)
    return {"mode": mode(), "until": until(), "max_calls": max_calls(), "budget_s": budget_s(),
            "worker_budget_s": budget_s("worker"), **_state, "pass": st}


if __name__ == "__main__":                       # pragma: no cover - the operator's undo, on the tier that wrote it
    import sys
    if len(sys.argv) == 3 and sys.argv[1] == "undo":
        print(json.dumps(undo(int(sys.argv[2]))))
    else:
        print("usage: python -m api.services.intraday_precision_heal undo <night YYYYMMDD>")
        sys.exit(2)
