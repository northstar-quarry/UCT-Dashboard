"""STORED DAILY ROWS ON ANOTHER BASIS THAN THE VENDOR'S, MOVED ONTO IT (2026-12-19). ONE SWITCH: BARS_D_BASIS_REPAIR.

WHY. A read of both stores (/api/bars = bars-api, /api/bars-history = the worker) against the vendor's adjusted dailies
(Massive `adjusted=true`, the app's basis: bars_fetch fetches every daily with it) found stored dailies that are not the
vendor's, on long runs of sessions, each run at ONE ratio:
  * worker D: XLF / 1.23 over 2003-09 .. 2016-09-16 (the XLRE distribution the vendor lists as a 1.139 split, taken
    again at another factor), IHG and ITUB (runs at many ratios: the old ADR-ratio / bonus-share history rescaled again
    and again), SWBI (the 2020-08 AOUT spin-off taken as a split);
  * BOTH stores' D: POST before 2022-03-11 (/ 1.53, the BellRing spin-off), SKM before 2021-11-30 (x 1.65), CIG before
    2014-01 (/ 1.31), BEP before 2020-07-30 (the BEPC distribution): a spin-off / distribution taken as a split, which
    the vendor's adjusted series does not carry.
Members see those prices on every daily chart that store serves, the device D pack carries the worker's, and every W / M
built from them inherits the basis (the seed build's `seam` refusals; wm_basis_repair cannot prove such a W row, its daily
being the wrong one).
WHAT. A stored daily row (not the store's newest session) whose four prices sit at ONE ratio k to the vendor's adjusted
daily of that session (four ratios within ONE_RATIO of their median, |k - 1| > BASIS_PCT) is a candidate; candidates on
at least MIN_RUN consecutive stored sessions at that same ratio are moved: prices / k at the store's grain, volume x k
(the factor taken back). Left as they are, and counted: `lone` (a shorter run: a print, not a basis), `no-vendor`,
`vendor-unread`, `corrected` (a corrections-ledger entry on a session of a run: its absolute numbers are on the old basis,
the whole ticker is left and named), `rebuilt` (served from bars_rebuild's series, not the store), `split_pending`.
⛔ THE VENDOR IS NOT ALWAYS RIGHT, so only REVIEWED tickers are ever written. BAM's stored daily is correct and the
vendor's is not (the symbol was reassigned in 2022-12: its adjusted series carries none of the 3-for-2 splits of 2006,
2007, 2015 and 2020, so this rule finds BAM on BOTH stores at 0.2 .. 0.67). A spin-off the vendor does not adjust and a
split the vendor does not adjust look the same from here. So the pass finds and NAMES every ticker the rule would move
(`unreviewed`, in its dry line) and writes only those in REVIEWED, each with the evidence that the stored daily, not the
vendor's, is the wrong one. A ticker is added to REVIEWED by a reviewed change, never at run time.
WHICH TICKERS. A vendor read per ticker over the universe is too many, so the pass first takes the vendor's grouped
adjusted closes of SAMPLE sessions (the first session of each quarter since SAMPLE_FROM, read fresh, kept for the pass in
DATA_DIR/d_basis_samples.json) and reads a ticker's whole daily from the vendor only when one of its stored closes at those
sessions is off by more than BASIS_PCT. A run shorter than a quarter can be missed (counted nowhere: the known miss).
THE WRITE: compare-and-set per row; every holding repair's post-image equal to the row read (wm_rewrite_undo,
junction_repair_undo, split_repair_undo, split_heal_undo) moved to the row written in the same transaction, so its undo
still finds what it wrote; pre / post image in `d_basis_undo` (bars.db), same transaction; history_rev moved once per
changed series; served caches dropped. `undo` puts back every logged row still as written, and the holders with it.
WHEN. bars-api: the leader's settle loop, after `bars_regrain`. Worker: its nightly seed build BEFORE the packs
(`ffseed._nightly`). Each tier repairs ITS OWN store. Quiet hours (`bars_vendor_check._must_stop`), once per night and
mode, at most BARS_D_BASIS_CAP rows, BARS_D_BASIS_VENDOR_CAP vendor reads and BARS_D_BASIS_BUDGET_S seconds a night,
resumable (DATA_DIR/d_basis_repair.json).
BARS_D_BASIS_REPAIR = "dry" (DEFAULT: the same scan, writes nothing, one line `[d-basis] (dry) {...}` a night) | "1" |
"undo" | "0".
"""
from __future__ import annotations

import json
import logging
import os
import sqlite3
import time
from datetime import date, datetime, timedelta
from typing import Callable, Dict, List, Optional, Tuple
from zoneinfo import ZoneInfo

_log = logging.getLogger(__name__)
_ET = ZoneInfo("America/New_York")
TAG = "d-basis"
BASIS_PCT = 1.0
ONE_RATIO = 0.005
MIN_RUN = 3
SAMPLE_FROM = 1998
CAP_DEFAULT = 200_000
VENDOR_CAP_DEFAULT = 600
BUDGET_S_DEFAULT = 600.0
BATCH = 2000
TOP = 20
#: the tickers whose stored daily was shown wrong against the vendor's by hand (2026-12-19, both stores read session by
#: session against Massive adjusted=true; C:/uct-runs/builders/wmseam/). Only these are written (module doc).
REVIEWED = {
    "XLF": "worker D / 1.23 over 2003-09-10..2016-09-16; bars-api D equals the vendor's on all 5,857 sessions",
    "IHG": "worker D at many ratios (0.01 .. 0.46) over 2003..2019; bars-api D equals the vendor's on all 5,849",
    "ITUB": "worker D at many ratios (0.02 .. 0.12) over 2009..2015; bars-api D equals the vendor's on all 4,424",
    "SWBI": "worker D x 0.77 over 2020-06-01..2020-08-24 (the AOUT spin-off taken as a split); bars-api D = vendor",
    "POST": "both stores' D x 0.65 before 2022-03-11: the BellRing spin-off taken as a split; no split is listed",
    "SKM": "both stores' D x 1.65 before 2021-11-30: the SK Square split-off taken as a split; no split is listed",
    "CIG": "both stores' D x 0.76 before 2014-01-13; the vendor's own bonus-share splits are later and carried",
    "BEP": "bars-api D x 0.8, worker x 0.64 before 2020-07-30: the BEPC distribution taken as a split (once, twice)",
}
HOLDERS = (("wm_rewrite_undo", "at_ms"), ("junction_repair_undo", "at_ms"), ("split_repair_undo", "at_ms"),
           ("split_heal_undo", "healed_at_ms"))
_UNDO_DDL = ("CREATE TABLE IF NOT EXISTS d_basis_undo (ticker TEXT NOT NULL, tf TEXT NOT NULL, at_ms INTEGER NOT NULL, "
             "ts INTEGER NOT NULL, o REAL, h REAL, l REAL, c REAL, v REAL, o2 REAL, h2 REAL, l2 REAL, c2 REAL, "
             "v2 INTEGER, holders TEXT, reverted INTEGER, PRIMARY KEY (ticker, tf, at_ms, ts)) WITHOUT ROWID")
_COUNTS = ("tickers", "suspects", "candidates", "rows", "written", "raced", "held_moved", "lone", "no-vendor",
           "vendor-unread", "unreviewed", "corrected", "rebuilt", "split_pending", "zero", "vendor_calls", "failed")
_state: dict = {"running": False, "ended": None}


def mode() -> str:
    """"dry" (the default) | "on" | "undo" | "off"."""
    v = os.environ.get("BARS_D_BASIS_REPAIR", "dry").strip().lower()
    return {"1": "on", "on": "on", "true": "on", "dry": "dry", "": "dry", "undo": "undo", "0": "off", "off": "off",
            "false": "off"}.get(v, "dry")


def _knob(name: str, default, cast):
    try:
        return max(cast(1), cast(os.environ.get(name) or default))
    except ValueError:
        return default


def cap() -> int:
    return _knob("BARS_D_BASIS_CAP", CAP_DEFAULT, int)


def vendor_cap() -> int:
    return _knob("BARS_D_BASIS_VENDOR_CAP", VENDOR_CAP_DEFAULT, int)


def budget_s() -> float:
    return _knob("BARS_D_BASIS_BUDGET_S", BUDGET_S_DEFAULT, float)


def _path(name: str) -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), name)


def _iso(ymd: int) -> str:
    s = str(int(ymd))
    return f"{s[:4]}-{s[4:6]}-{s[6:]}"


# ---- the rule -------------------------------------------------------------------------------------------------------

def one_ratio(row, ref) -> Optional[float]:
    """k when the four prices of `row` sit at ONE ratio k to `ref`'s, k another basis; else None."""
    try:
        rs = sorted(float(a) / float(b) for a, b in zip(row[:4], ref[:4]))
    except (TypeError, ValueError, ZeroDivisionError):
        return None
    if len(rs) < 4 or rs[0] <= 0:
        return None
    k = (rs[1] + rs[2]) / 2.0
    if rs[-1] - rs[0] > ONE_RATIO * k or abs(k - 1.0) * 100.0 <= BASIS_PCT:
        return None
    return k


def moved(row, k: float) -> tuple:
    from api.services import bars_sqlite as bs
    v = row[4]
    return (*(bs._grain_px(float(x) / k) for x in row[:4]), None if v is None else int(round(float(v) * k)))


def runs(keys: List[int], ks: Dict[int, Optional[float]]) -> List[List[int]]:
    """Maximal runs of consecutive stored sessions (`keys`, in order) whose k agree within ONE_RATIO of the run's first."""
    out: List[List[int]] = []
    cur: List[int] = []
    for t in keys:
        k = ks.get(t)
        if k is not None and cur and abs(k / ks[cur[0]] - 1.0) <= ONE_RATIO:
            cur.append(t)
            continue
        if cur:
            out.append(cur)
        cur = [t] if k is not None else []
    if cur:
        out.append(cur)
    return out


def _stored(sym: str) -> Dict[int, tuple]:
    from api.services import bars_sqlite as bs
    return {int(r[0]): tuple(r[1:6]) for r in bs._conn().execute(
        "SELECT ts, o, h, l, c, v FROM ohlcv WHERE ticker=? AND tf='D' ORDER BY ts", (sym,)).fetchall()}


def vendor_days(sym: str, lo: int, hi: int) -> Optional[Dict[int, tuple]]:
    """{YYYYMMDD: (o, h, l, c)}: the vendor's adjusted dailies of [lo, hi], or None (no whole answer)."""
    from api.services import bars_fetch as bf, reseal_backfill
    try:
        reseal_backfill._take()
        data = bf._get_client().get_rest_json(f"/v2/aggs/ticker/{bf.to_polygon_symbol(sym)}/range/1/day/{_iso(lo)}/"
                                              f"{_iso(hi)}?adjusted=true&sort=asc&limit=50000", timeout=30.0)
        if data.get("next_url"):
            return None
        return {int(datetime.fromtimestamp(int(b["t"]) / 1000 + 43200, _ET).strftime("%Y%m%d")):
                (float(b["o"]), float(b["h"]), float(b["l"]), float(b["c"])) for b in data.get("results") or []}
    except Exception as e:  # noqa: BLE001
        _log.warning("[d-basis] vendor read of %s: %s", sym, type(e).__name__)
        return None


def plan_symbol(sym: str, vendor: Callable = vendor_days) -> Tuple[List[tuple], dict]:
    """([(ts, stored, new)], counts) of one ticker's stored daily. READ ONLY but for the vendor's read."""
    from api.services import bars_corrections, bars_rebuild
    S = sym.upper()
    counts: Dict[str, int] = {}

    def n(k, by=1):
        counts[k] = counts.get(k, 0) + by
    if bars_rebuild.active(S):
        n("rebuilt")
        return [], counts
    stored = _stored(S)
    keys = sorted(stored)[:-1]                       # the newest session may still be settling: never judged
    if not keys:
        return [], counts
    n("vendor_calls")
    V = vendor(S, keys[0], keys[-1])
    if V is None:
        n("vendor-unread")
        return [], counts
    ks: Dict[int, Optional[float]] = {}
    for t in keys:
        v = V.get(t)
        k = one_ratio(stored[t], v) if v is not None else None
        if k is not None:
            ks[t] = k
    cand = [t for t in keys if t in ks]
    if not cand:
        return [], counts
    n("candidates", len(cand))
    n("no-vendor", sum(1 for t in keys if t not in V))
    good = [r for r in runs(keys, ks) if len(r) >= MIN_RUN]
    n("lone", len(cand) - sum(len(r) for r in good))
    fixed = bars_corrections.entries_for(S, "D", "store")
    if fixed and any(_iso(t) in fixed for r in good for t in r):
        n("corrected", sum(len(r) for r in good))
        return [], counts
    out = []
    for r in good:
        for t in r:
            new = moved(stored[t], ks[t])
            if not all(x is not None and float(x) > 0 for x in new[:4]):
                n("zero")
                continue
            out.append((t, stored[t], new))
    n("rows", len(out))
    return out, counts


# ---- the sample prefilter -------------------------------------------------------------------------------------------

def sample_days(today: date) -> List[str]:
    """The first weekday of each quarter since SAMPLE_FROM (a holiday answers nothing: the next weekday is asked)."""
    out = []
    for y in range(SAMPLE_FROM, today.year + 1):
        for m in (1, 4, 7, 10):
            d = date(y, m, 1)
            if d >= today - timedelta(days=7):
                return out
            out.append(d.isoformat())
    return out


def grouped(day: str) -> Optional[Dict[str, float]]:
    """{PROVIDER TICKER: adjusted close} of `day` or the next weekday that answers (5 tries), fresh; None: no answer."""
    from api.services import bars_fetch as bf, reseal_backfill
    d = date.fromisoformat(day)
    for _ in range(5):
        while d.weekday() >= 5:
            d += timedelta(days=1)
        try:
            reseal_backfill._take()
            data = bf._get_client().get_rest_json(f"/v2/aggs/grouped/locale/us/market/stocks/{d.isoformat()}"
                                                  "?adjusted=true", timeout=60.0)
            res = {str(r["T"]).upper(): float(r["c"]) for r in data.get("results") or [] if r.get("T") and r.get("c")}
            if res:
                return {"__day__": int(d.strftime("%Y%m%d")), **res}
        except Exception as e:  # noqa: BLE001
            _log.warning("[d-basis] grouped %s: %s", d, type(e).__name__)
            return None
        d += timedelta(days=1)
    return {}


def suspect(sym: str, samples: List[dict]) -> bool:
    """Is one of `sym`'s stored closes at a sample session off the vendor's by more than BASIS_PCT?"""
    from api.services import bars_fetch as bf, bars_sqlite as bs
    p = bf.to_polygon_symbol(sym).upper()
    c = bs._conn()
    for s in samples:
        vc = s.get(p)
        if not vc:
            continue
        r = c.execute("SELECT c FROM ohlcv WHERE ticker=? AND tf='D' AND ts=?", (sym, s["__day__"])).fetchone()
        if r and r[0] and abs(float(r[0]) / float(vc) - 1.0) * 100.0 > BASIS_PCT:
            return True
    return False


# ---- the write and its undo -----------------------------------------------------------------------------------------

def _carry(c, sym: str, ts: int, old: tuple, new: tuple) -> list:
    out = []
    for table, at in HOLDERS:
        try:
            ats = [r[0] for r in c.execute(
                f"SELECT {at} FROM {table} WHERE ticker=? AND tf='D' AND ts=? AND o2 IS ? AND h2 IS ? AND l2 IS ? "
                "AND c2 IS ? AND v2 IS ?", (sym, int(ts), *old)).fetchall()]
        except sqlite3.OperationalError:
            continue
        for a in ats:
            c.execute(f"UPDATE {table} SET o2=?, h2=?, l2=?, c2=?, v2=? WHERE ticker=? AND tf='D' AND ts=? AND {at}=?",
                      (*new, sym, int(ts), a))
            out.append([table, a])
    return out


def _put_back(c, sym: str, ts: int, holders: list, now: tuple, was: tuple) -> None:
    for table, a in holders:
        at = dict(HOLDERS).get(table)
        if at is None:
            continue
        try:
            c.execute(f"UPDATE {table} SET o2=?, h2=?, l2=?, c2=?, v2=? WHERE ticker=? AND tf='D' AND ts=? AND {at}=? "
                      "AND o2 IS ? AND h2 IS ? AND l2 IS ? AND c2 IS ? AND v2 IS ?", (*was, sym, int(ts), a, *now))
        except sqlite3.OperationalError:
            pass


def apply_symbol(sym: str, rows: List[tuple], at_ms: Optional[int] = None) -> Tuple[int, int, int]:
    """Write `rows` ([(ts, old, new)]) of `sym`'s daily: compare-and-set, the holders' post-images carried, logged,
    BATCH rows a transaction, history_rev moved ONCE (module doc). (written, raced, holder post-images moved)."""
    from api.services import bars_sqlite as bs
    sym = sym.upper()
    at_ms = int(at_ms if at_ms is not None else time.time() * 1000)
    parts = [rows[i:i + BATCH] for i in range(0, len(rows), BATCH)]
    acc: dict = {}
    written = raced = moved_n = 0
    for part in parts:
        with bs._WRITE_LOCK:
            c = bs._conn()
            if c.in_transaction:
                c.commit()
                bs._committed(c)
            c.execute("BEGIN IMMEDIATE")
            try:
                c.execute(_UNDO_DDL)
                done = []
                for t, old, new in part:
                    if not c.execute("UPDATE ohlcv SET o=?, h=?, l=?, c=?, v=? WHERE ticker=? AND tf='D' AND ts=? "
                                     "AND o IS ? AND h IS ? AND l IS ? AND c IS ? AND v IS ?",
                                     (*new, sym, int(t), *old)).rowcount:
                        continue
                    holders = _carry(c, sym, int(t), old, new)
                    moved_n += len(holders)
                    c.execute("INSERT OR REPLACE INTO d_basis_undo VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL)",
                              (sym, "D", at_ms, int(t), *old, *new, json.dumps(holders)))
                    done.append(int(t))
                if done:
                    lo = min(done)
                    if len(parts) == 1:
                        bs.bump_series_revs(c, [(sym, "D")], history=True, changed_from=lo)
                    else:                                  # rev only: the history moves once, after the last part
                        bs.bump_series_revs(c, [(sym, "D")])
                        acc["hist"] = bs._min_merge(acc.get("hist") or {}, {(sym, "D"): lo})
                c.commit()
                bs._committed(c)
            except BaseException:
                c.rollback()
                bs._rolled_back(c)
                raise
        if done:
            bs._track(((sym, "D"),))
        written += len(done)
        raced += len(part) - len(done)
    if acc.get("hist"):
        bs.bump_history_once(acc)
    return written, raced, moved_n


def undo() -> int:
    """Put back every logged row still exactly as written, and the holders' post-images. How many."""
    from api.services import bars_sqlite as bs
    from api.services import intraday_split_heal as ish
    try:
        logged = bs._conn().execute(
            "SELECT ticker, tf, at_ms, ts, o, h, l, c, v, o2, h2, l2, c2, v2, holders FROM d_basis_undo "
            "WHERE reverted IS NULL ORDER BY ticker, at_ms DESC, ts").fetchall()
    except sqlite3.OperationalError:
        return 0
    by: Dict[str, list] = {}
    for r in logged:
        by.setdefault(r[0], []).append(r)
    n = 0
    for sym, rs in by.items():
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
                    back = []
                    for r in part:
                        if c.execute("UPDATE ohlcv SET o=?, h=?, l=?, c=?, v=? WHERE ticker=? AND tf='D' AND ts=? "
                                     "AND o IS ? AND h IS ? AND l IS ? AND c IS ? AND v IS ?",
                                     (*r[4:9], sym, r[3], *r[9:14])).rowcount:
                            _put_back(c, sym, r[3], json.loads(r[14] or "[]"), tuple(r[9:14]), tuple(r[4:9]))
                            back.append(int(r[3]))
                    c.executemany("UPDATE d_basis_undo SET reverted=1 WHERE ticker=? AND at_ms=? AND ts=?",
                                  [(sym, r[2], r[3]) for r in part])
                    if back:
                        lo = min(back)
                        if len(parts) == 1:
                            bs.bump_series_revs(c, [(sym, "D")], history=True, changed_from=lo)
                        else:
                            bs.bump_series_revs(c, [(sym, "D")])
                            acc["hist"] = bs._min_merge(acc.get("hist") or {}, {(sym, "D"): lo})
                    c.commit()
                    bs._committed(c)
                except BaseException:
                    c.rollback()
                    bs._rolled_back(c)
                    raise
            if back:
                bs._track(((sym, "D"),))
            n += len(back)
        if acc.get("hist"):
            bs.bump_history_once(acc)
        ish._invalidate_served_caches(sym, ["D"])
    return n


# ---- the night ------------------------------------------------------------------------------------------------------

def _load(name: str) -> dict:
    try:
        with open(_path(name), encoding="utf-8") as f:
            s = json.load(f)
        return s if isinstance(s, dict) else {}
    except (OSError, ValueError):
        return {}


def _save(name: str, s: dict) -> None:
    p = _path(name)
    tmp = f"{p}.tmp.{os.getpid()}"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(s, f, sort_keys=True)
    os.replace(tmp, p)


STATE_FILE = "d_basis_repair.json"
SAMPLES_FILE = "d_basis_samples.json"


def _owed(night: int) -> bool:
    st = _load(STATE_FILE)
    return not (st.get("mode") == mode() and (st.get("done") or st.get("last_night") == int(night)))


def due(now: datetime) -> Optional[int]:
    """bars-api: the settled day to run for, or None."""
    from api.services import bars_live_store as bls, bars_night_fill as fill, bars_vendor_check as vc
    night = int(bls._settle.get("done_ymd") or 0)
    if mode() == "off" or not (night and bls.SETTLE_ENABLED and bls.enabled()) or bls._settle.get("running") \
            or vc._must_stop(now) or fill.due(now) is not None:
        return None
    return night if _owed(night) else None


def before_build(asof: date, now: Optional[datetime] = None, clock: Optional[Callable[[], datetime]] = None):
    """The worker: the night's share before its packs are built (`ffseed._nightly`). Never raises."""
    try:
        from api.services import bars_vendor_check as vc
        night = int(asof.strftime("%Y%m%d"))
        if mode() == "off" or vc._must_stop(now or datetime.now(_ET)) or not _owed(night):
            return None
        return run(night, tier="worker", clock=clock)
    except Exception as e:  # noqa: BLE001
        _log.warning("[d-basis] the worker's pass failed (the packs are built as the store is): %s", type(e).__name__)
        return None


def _samples(today: date, spent: dict, take: Callable = grouped) -> Optional[List[dict]]:
    """The pass's sample closes, read once a pass (resumable). None: not all read yet (tonight's reads are spent)."""
    have = _load(SAMPLES_FILE)
    want = sample_days(today)
    for d in want:
        if d in have:
            continue
        if spent["vendor_calls"] >= vendor_cap():
            return None
        spent["vendor_calls"] += 1
        got = take(d)
        if got is None:
            return None
        have[d] = got
        _save(SAMPLES_FILE, have)
    return [have[d] for d in want if have.get(d)]


def _top(top: list, sym: str, rows: List[tuple]) -> list:
    for t, old, new in rows[:3]:
        top.append({"sym": sym, "ts": int(t), "old": list(old), "new": list(new),
                    "k": round(float(old[3]) / float(new[3]), 4) if new[3] else None})
    return sorted(top, key=lambda x: (-abs((x["k"] or 1) - 1), x["sym"], x["ts"]))[:TOP]


def run(night: int, *, clock: Optional[Callable[[], datetime]] = None, tier: str = "bars-api",
        symbols: Optional[List[str]] = None, vendor: Callable = vendor_days, take: Callable = grouped,
        today: Optional[date] = None) -> dict:
    """One night's share of the pass, from the saved cursor (module doc)."""
    from api.services import bars_api_roles, bars_live_store as bls, bars_regrain, bars_vendor_check as vc
    from api.services import intraday_split_heal as ish, split_auto
    how = mode()
    if how == "off":
        return {"refused": "BARS_D_BASIS_REPAIR is off"}
    bars_api_roles.leader_only(TAG)
    clock = clock or (lambda: datetime.now(_ET))
    st = _load(STATE_FILE)
    if st.get("mode") != how:
        st = {"mode": how, "cursor": "", "done": False, "nights": 0, "counts": {}, "top": [], "named": {}}
        try:
            os.remove(_path(SAMPLES_FILE))
        except OSError:
            pass
    st["nights"] = int(st.get("nights") or 0) + 1
    st["last_night"] = int(night)
    total = {k: int((st.get("counts") or {}).get(k, 0)) for k in _COUNTS}
    named = dict(st.get("named") or {})
    tonight = {k: 0 for k in _COUNTS}
    top = list(st.get("top") or [])
    t0, ended = time.monotonic(), "done"
    _state.update(running=True, ended=None)
    try:
        if how == "undo":
            tonight["written"] = total["written"] = undo()
        else:
            pending = bars_regrain._split_pending()
            samples = _samples(today or clock().date(), tonight, take) if symbols is None else None
            if pending is None:
                ended, todo = "the split check's record is unreadable", []
            elif symbols is None and samples is None:
                ended, todo = "the sample closes are not all read yet", []
            else:
                todo = [s for s in symbols if s > (st.get("cursor") or "")] if symbols is not None \
                    else bars_regrain._tickers(st.get("cursor") or "")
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
                if tonight["vendor_calls"] >= vendor_cap():
                    ended = "tonight's vendor reads are spent"
                    break
                busy = time.thread_time()
                got = {"tickers": 1}
                try:
                    if split_auto._norm(sym) in pending:
                        got["split_pending"] = 1
                    elif samples is None or suspect(sym, samples):
                        got["suspects"] = 1
                        rows, counts = plan_symbol(sym, vendor)
                        for k, v in counts.items():
                            got[k] = got.get(k, 0) + v
                        if counts.get("corrected") and len(named) < 200:
                            named[f"{sym}:corrected"] = counts["corrected"]
                        if rows and sym.upper() not in REVIEWED:
                            got["unreviewed"] = len(rows)
                            if len(named) < 200:
                                named[f"{sym}:unreviewed"] = len(rows)
                            rows = []
                        if rows:
                            top = _top(top, sym, rows)
                            if len(named) < 200:
                                named[sym] = len(rows)
                            if how == "on":
                                w, r, m = apply_symbol(sym, rows)
                                got.update(written=w, raced=r, held_moved=m)
                                if w:
                                    ish._invalidate_served_caches(sym, ["D"])
                except Exception as e:  # noqa: BLE001
                    got["failed"] = 1
                    _log.info("[d-basis] %s: %s", sym, type(e).__name__)
                for k, v in got.items():
                    if k in tonight:
                        tonight[k] += v
                        total[k] += v
                st.update(cursor=sym, counts=total, top=top, named=named)
                _save(STATE_FILE, st)
                time.sleep(vc.REST * (time.thread_time() - busy))
        if ended == "done":
            st["done"] = True
        st.update(counts=total, top=top, named=named)
        _save(STATE_FILE, st)
    finally:
        _state.update(running=False, ended=ended)
    res = {"mode": how, "tier": tier, "night": int(night), "ended": ended, "done": bool(st.get("done")),
           "cursor": st.get("cursor"), "tonight": tonight, "total": total, "named": named, "top": top,
           "seconds": round(time.monotonic() - t0, 1)}
    _log.warning("[d-basis]%s %s", "" if how == "on" else f" ({how})", json.dumps(res, sort_keys=True))
    return res


def status() -> dict:
    return {"mode": mode(), "cap": cap(), "vendor_cap": vendor_cap(), "budget_s": budget_s(), **_state,
            "pass": _load(STATE_FILE)}
