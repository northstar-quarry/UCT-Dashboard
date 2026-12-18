"""THE ONE RULE FOR A DERIVED BAR OVER WHAT IS ALREADY STORED, ONCE (2026-12-14). THE SAME SWITCH: BARS_DERIVE_FROM_BASE.

WHY. With BARS_DERIVE_FROM_BASE on, every write of 5m / 15m rebuilds the 15m / 30m / 60m buckets above it from their
stored base (`bars_fetch.rederive_above` / `rederive_span`: a 15m IS its stored 5m's resample, a 30m / 60m its stored
15m's). What both stores already hold was written by the old rules: the worker's 15m is the vendor's NATIVE 15m (late
prints its own 5m never had), and bars-api's 30m / 60m drifted from its own 15m (the full-history fetch derived them
from a 15m it never saved; the delta heal and the settle rewrote them only inside the heal floor or `_material`ly).
pack_reconcile's run of 2026-12-14 ~03:40Z flagged 231,925 ext-universe 30m bars and 135,282 60m. Nothing else ever
rewrites a finished session there, so this pass does, once, on EACH store (each rebuilds its own: bars-api's is what
/api/bars serves, the worker's what the device packs are built from).

WHAT. Every ticker of the store, in ticker order, over the last DAYS (default 400, the deepest pack reach,
`ffseed_intraday.reach_days`) up to now: `bars_fetch.plan_rederive(insert=False)`, the rule's own planner (no second
definition): each STORED 15m bucket that differs from the resample of its stored 5m (prices past half a PRICE_DP tick,
or any whole share), then each STORED 30m / 60m bucket that differs from the resample of the stored 15m as they will
stand. Left as they are, counted per timeframe (the rule's own guards): a bucket with no base rows under it, a bucket
the base starts inside (`head`), another basis than its base (`basis`), a 15m the spike repair changed (`spike`), and
an extended-hours bucket whose base is not trustworthy for it (`bars_fetch._derive_guard`, 2026-12-15: `spike_base` an
isolated stray print in the base, `thin_widen` / `thin_narrow` a thin bucket's range; the dry line's `refused_top` names
the largest refused rows, so a dry night shows the imports it refuses), and a stored bar holding prints its base
lacks the shares of (`base_short`, 2026-12-17: `bars_fetch._derive_volume`, a rebuild never LOSES prints and never lowers a stored volume).
Tickers whose split the split check has not finished or was told to leave (`split_pending`) are skipped whole.
Nothing is inserted, nothing deleted.
THE WRITE: compare-and-set (`bars_vendor_check._swap`: only where the row is still exactly what was read; history_rev
moves, so a browser holding the bar replaces it), the 15m before the 30m / 60m, each row logged (old and new) to
<DATA_DIR>/bars_derive_backfill_log.jsonl BEFORE it is written, served caches dropped. `undo` puts back, once, every
logged row still exactly as written.
WHEN. bars-api: the leader's settle loop, beside `bars_15m_from_5m` / `bars_regrain`. Worker: its nightly seed build,
BEFORE the packs (`ffseed._nightly`), so that night's packs carry what it rebuilt. Quiet hours only
(`bars_vendor_check._must_stop`: never 04:00-20:00 ET, never beside the night fill or a split run; bars-api: never
beside its settle), once per night and mode; at most MAX_ROWS rows and BUDGET_S seconds a night (paced:
`bars_vendor_check.REST`); RESUMABLE (<DATA_DIR>/bars_derive_backfill.json: the cursor, per mode); a pass that reached
the end is done (a new mode, or deleting the state file, starts another). Local reads only: NO vendor call.
THE SWITCH (`bars_fetch.derive_mode`, read per night): "0" (default: off) | "dry" (FIRST: the same scan, one line
`[derive-backfill] (dry) {...}` per night with the counts per timeframe and the 20 largest changes, writes nothing) |
"1" | "undo" (this pass only: puts back what it wrote; the write path's rule is off under it).
Knobs: BARS_DERIVE_BACKFILL_MAX_ROWS (200,000 a night; was 20,000 for `bars_15m_from_5m`), BARS_DERIVE_BACKFILL_BUDGET_S
(1,800 s a night), BARS_DERIVE_BACKFILL_DAYS (400).
"""
from __future__ import annotations

import json
import logging
import os
import time
from datetime import date, datetime
from typing import Callable, Dict, List, Optional
from zoneinfo import ZoneInfo

_log = logging.getLogger(__name__)
_ET = ZoneInfo("America/New_York")
TFS = ("15", "30", "60")
MAX_ROWS_DEFAULT = 200_000
BUDGET_S_DEFAULT = 1800.0
DAYS_DEFAULT = 400
TOP = 20
STATE_FILE = "bars_derive_backfill.json"
LOG_FILE = "bars_derive_backfill_log.jsonl"
_COUNTS = ("tickers", "changed_tickers", "rows", "written", "raced", "split_pending", "failed")
_SKIPS = ("basis", "spike", "head", "outside", "invalid", "spike_base", "thin_widen", "thin_narrow", "base_short",
          "thin_rth", "halfday")
_state: dict = {"running": False, "ended": None}


def mode() -> str:
    """"off" (the default) | "dry" | "on" | "undo": BARS_DERIVE_FROM_BASE (`bars_fetch.derive_mode`, plus "undo")."""
    from api.services import bars_fetch
    if os.environ.get("BARS_DERIVE_FROM_BASE", "0").strip().lower() == "undo":
        return "undo"
    return bars_fetch.derive_mode()


def _num(name: str, default, cast):
    try:
        return max(cast(1), cast(os.environ.get(name) or default))
    except ValueError:
        return default


def max_rows() -> int:
    return _num("BARS_DERIVE_BACKFILL_MAX_ROWS", MAX_ROWS_DEFAULT, int)


def budget_s() -> float:
    return _num("BARS_DERIVE_BACKFILL_BUDGET_S", BUDGET_S_DEFAULT, float)


def days() -> int:
    return _num("BARS_DERIVE_BACKFILL_DAYS", DAYS_DEFAULT, int)


def _path(name: str) -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), name)


def _five(b) -> tuple:
    return (b["o"], b["h"], b["l"], b["c"], int(float(b.get("v") or 0)))


def plan(sym: str, lo: int, hi: int, refused: Optional[list] = None) -> tuple:
    """({tf: [(ts, stored (o, h, l, c, v), rebuilt (o, h, l, c, v))]}, {tf: counts}) of one ticker over [lo, hi).
    READ ONLY: the rule's own planner, stored buckets only. `refused`: the rows its base guard refused
    (`bars_fetch._derive_guard`: (tf, ts, stored, rebuilt, why))."""
    from api.services import bars_fetch
    changes, counts = bars_fetch.plan_rederive(sym, lo=lo, hi=hi, insert=False, refused_out=refused)
    out = {tf: [(int(t), tuple(old), _five(new)) for t, old, new in changes.get(tf) or () if old is not None]
           for tf in TFS}
    return {tf: v for tf, v in out.items() if v}, counts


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
            "counts": {k: 0 for k in _COUNTS}, "per_tf": {tf: 0 for tf in TFS},
            "skipped": {tf: {k: 0 for k in _SKIPS} for tf in TFS}, "top": [], "refused_top": []}


def _owed(night: int) -> bool:
    """This mode's pass is not done, and has not run for `night`."""
    st = _load_state()
    return not (st.get("mode") == mode() and (st.get("done") or st.get("last_night") == int(night)))


def due(now: datetime) -> Optional[int]:
    """bars-api: the settled day to run for, or None (the leader's settle done and not running, quiet hours, owed)."""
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
        _log.warning("[derive-backfill] the worker's pass failed (the packs are built as the store is): %s",
                     type(e).__name__)
        return None


def _pct(old, new) -> float:
    try:
        return abs(float(new) / float(old) - 1.0) * 100.0 if float(old) else 0.0
    except (TypeError, ValueError):
        return 0.0


def _top(top: list, sym: str, tf: str, rows: List[tuple], why: Optional[List[str]] = None) -> list:
    """The TOP largest changes so far (by the largest relative price change, then the volume's). `why`: per row, the
    base guard's reason it was refused (the refused rows' list)."""
    for i, (t, old, new) in enumerate(rows):
        pct = max(_pct(a, b) for a, b in zip(old[:4], new[:4]))
        dv = abs(float(old[4] or 0) - float(new[4] or 0))
        top.append({"sym": sym, "tf": tf, "ts": int(t), "et": datetime.fromtimestamp(int(t), _ET).strftime(
            "%Y-%m-%d %H:%M"), "old": list(old), "new": list(new), "pct": round(pct, 6), "dv": round(dv, 1),
            **({"why": why[i]} if why else {})})
    return sorted(top, key=lambda x: (-x["pct"], -x["dv"], x["sym"], x["tf"], x["ts"]))[:TOP]


def _write(sym: str, found: Dict[str, List[tuple]]) -> tuple:
    """Log every row first, then compare-and-set, the 15m first. (written, raced)."""
    from api.services import bars_vendor_check as vc, intraday_split_heal as ish
    with open(_path(LOG_FILE), "a", encoding="utf-8") as f:
        f.write("".join(json.dumps([sym, tf, t, list(old), list(new)]) + "\n"
                        for tf in TFS for t, old, new in found.get(tf) or ()))
    written = raced = 0
    for tf in TFS:
        rows = found.get(tf) or []
        if rows:
            w = vc._swap(sym, tf, rows)
            written += w
            raced += len(rows) - w
    ish._invalidate_served_caches(sym, sorted(found))
    return written, raced


def undo(path: Optional[str] = None) -> int:
    """Put back every logged row still exactly as written, newest first, once. How many. `path`: another log of the
    same shape (the rule's own, `bars_fetch.derive_hook_log_path()`); a row logged with no `old` (an insert) is
    deleted while it is still exactly as written."""
    from api.services import bars_sqlite, bars_vendor_check as vc, intraday_split_heal as ish
    path = path or _path(LOG_FILE)
    try:
        with open(path, encoding="utf-8") as f:
            rows = [json.loads(x) for x in f if x.strip()]
    except OSError:
        return 0
    n = 0
    for sym, tf, t, old, new in reversed(rows):
        if old is None:
            n += len(bars_sqlite.delete_rows_if_unchanged(sym, tf, {int(t): (int(t), *new)}))
        else:
            n += vc._swap(sym, tf, [(int(t), tuple(new), tuple(old))])
        ish._invalidate_served_caches(sym, [tf])
    os.replace(path, path + ".undone")
    return n


def run(night: int, *, clock: Optional[Callable[[], datetime]] = None, tier: str = "bars-api",
        symbols: Optional[List[str]] = None, now_ts: Optional[float] = None) -> dict:
    """One night's share of the pass, from the saved cursor (module doc)."""
    from api.services import bars_api_roles, bars_live_store as bls, bars_regrain, bars_vendor_check as vc
    from api.services import split_auto
    how = mode()
    if how == "off":
        return {"refused": "BARS_DERIVE_FROM_BASE is off"}
    bars_api_roles.leader_only("derive backfill")
    clock = clock or (lambda: datetime.now(_ET))
    st = _load_state()
    if st.get("mode") != how:
        st = _fresh_state(how)
    st["nights"] = int(st.get("nights") or 0) + 1
    st["last_night"] = int(night)
    total = {k: int((st.get("counts") or {}).get(k, 0)) for k in _COUNTS}
    per_tf = {tf: int((st.get("per_tf") or {}).get(tf, 0)) for tf in TFS}
    skipped = {tf: {k: int(((st.get("skipped") or {}).get(tf) or {}).get(k, 0)) for k in _SKIPS} for tf in TFS}
    tonight = {k: 0 for k in _COUNTS}
    top = list(st.get("top") or [])
    refused_top = list(st.get("refused_top") or [])
    hi = int(now_ts if now_ts is not None else time.time())
    lo = hi - days() * 86400
    t0, ended = time.monotonic(), "done"
    _state.update(running=True, ended=None)
    try:
        if how == "undo":
            tonight["written"] = total["written"] = undo()
        else:
            pending = bars_regrain._split_pending()
            if pending is None:
                ended, todo = "the split check's record is unreadable", []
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
                if tonight["rows"] >= max_rows():
                    ended = "tonight's rows are spent"
                    break
                busy = time.thread_time()
                got = {"tickers": 1}
                try:
                    if split_auto._norm(sym) in pending:
                        got["split_pending"] = 1
                    else:
                        refused: list = []
                        found, counts = plan(sym, lo, hi, refused)
                        for tf, t, old, new, why in refused:
                            if old is not None:
                                refused_top = _top(refused_top, sym, tf, [(t, old, _five(new))], [why])
                        for tf in TFS:
                            for k in _SKIPS:
                                skipped[tf][k] += int(counts[tf].get(k) or 0)
                        if found:
                            got["changed_tickers"] = 1
                            for tf, rows in found.items():
                                got["rows"] = got.get("rows", 0) + len(rows)
                                per_tf[tf] += len(rows)
                                top = _top(top, sym, tf, rows)
                            if how == "on":
                                got["written"], got["raced"] = _write(sym, found)
                except Exception as e:  # noqa: BLE001 - one ticker's failure leaves its bars as they are
                    got["failed"] = 1
                    _log.info("[derive-backfill] %s: %s", sym, type(e).__name__)
                for k, v in got.items():
                    tonight[k] += v
                    total[k] += v
                st.update(cursor=sym, counts=total, per_tf=per_tf, skipped=skipped, top=top, refused_top=refused_top)
                _save_state(st)
                time.sleep(vc.REST * (time.thread_time() - busy))
        if ended == "done":
            st["done"] = True
        st.update(counts=total, per_tf=per_tf, skipped=skipped, top=top, refused_top=refused_top)
        _save_state(st)
    finally:
        _state.update(running=False, ended=ended)
    res = {"mode": how, "tier": tier, "night": int(night), "ended": ended, "done": bool(st.get("done")),
           "cursor": st.get("cursor"), "tonight": tonight, "total": total, "per_tf": per_tf, "skipped": skipped,
           "top": top, "refused_top": refused_top, "days": days(), "max_rows": max_rows(),
           "seconds": round(time.monotonic() - t0, 1)}
    _log.warning("[derive-backfill]%s %s", "" if how == "on" else f" ({how})", json.dumps(res, sort_keys=True))
    return res


def status() -> dict:
    return {"mode": mode(), "max_rows": max_rows(), "budget_s": budget_s(), "days": days(), **_state,
            "pass": _load_state()}
