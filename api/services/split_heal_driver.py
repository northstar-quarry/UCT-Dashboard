"""The UNIVERSE DRIVER of the intraday split heal: plan first, then write only what the plan named.

⭐ ONE WRITER. Nothing here writes a row: every write is `bars_sqlite.apply_split_basis` (one transaction per series,
the optimistic rev check, the exact undo pre-image `split_heal_undo`, history_rev moved once, adj_basis stamped), the
same write the serve-path heal (`intraday_split_heal`) makes. This module only chooses WHICH series to judge and
carries an approved plan to that writer. Undo is the heal's own: `python -m api.services.intraday_split_heal undo T TF`.

THE WORK: every symbol with an intraday series in the store and a vendor split executed in the last `WINDOW_DAYS`
(the vendor's reference feed, read in `_FEED_CHUNK_DAYS` chunks so no answer hits the feed's page cap), NEWEST
execution first (the freshest raw rows are the ones members see). `symbols=` narrows it to a canary list.

THE PLAN, per (symbol, tf): the symbol's WHOLE declared split list (`bars_sanitize._fetch_meta`, one vendor call; a
row older than two splits can carry their product), then
  1. the heal's own single-junction proof (`plan_series`, no vendor read): clean ("unchanged"), or one proven step;
  2. only where that proof REFUSES, the row planner (`split_heal_rows.plan_rows`: each row judged against the
     vendor's adjusted row, the daily band for stream-only rows), which plans spans or refuses with a visible status.
Each writable plan carries a `digest` (its spans and events). `start(symbols, digests)` re-plans each named symbol and
writes ONLY the series whose fresh plan has a digest in the approved set: a plan that changed since it was read is
skipped ("plan-changed"), never written on trust.

⛔ LEADER ONLY (vendor reads, the write lock), one plan or run at a time, in the background.
"""
from __future__ import annotations

import logging
import threading
import time
from datetime import date, datetime, timedelta
from typing import Optional, Sequence
from zoneinfo import ZoneInfo

_log = logging.getLogger(__name__)
_ET = ZoneInfo("America/New_York")
TFS = ("1", "5", "15", "30", "60")
WINDOW_DAYS = 730
_FEED_CHUNK_DAYS = 90

_plan_state: dict = {"plan": None, "running": False, "started_at": None, "finished_at": None}
_run_state: dict = {"running": False, "started_at": None, "finished_at": None, "done": 0, "total": 0,
                    "written": [], "skipped": [], "failed": 0, "last": None}
_busy = threading.Lock()


def recent_splits(today: Optional[date] = None) -> list:
    """[(TICKER, execution date iso)] from the vendor's reference feed over `WINDOW_DAYS`. RAISES when the feed could
    not give the whole answer (never read as "no split")."""
    from api.services import reference_corp_actions as rca
    t = today or datetime.now(_ET).date()
    lo = t - timedelta(days=WINDOW_DAYS)
    out: dict = {}
    while lo <= t:
        hi = min(t, lo + timedelta(days=_FEED_CHUNK_DAYS - 1))
        for r in rca.fetch_confirmed_splits_strict(lo.isoformat(), hi.isoformat()):
            tk, d = str(r.get("ticker") or "").upper(), str(r.get("execution_date") or "")[:10]
            if tk and d and d > out.get(tk, ""):
                out[tk] = d
        lo = hi + timedelta(days=1)
    return sorted(out.items(), key=lambda x: x[1], reverse=True)


def _held_tfs(sym: str) -> list:
    from api.services import bars_sqlite
    return [tf for tf in TFS if bars_sqlite.get_first_ts(sym, tf) is not None]


def _events(sym: str) -> list:
    from api.services import adjustment_basis as _ab
    from api.services import bars_sanitize as _san
    meta = _san._fetch_meta(sym)                  # RAISES on a refused vendor read
    return _ab.adjudicable_events(list(meta.get("splits") or []))


def plan_symbol(sym: str, *, events=None, rows_planner=None, today: Optional[date] = None) -> dict:
    """READ-ONLY: per held tf, the plan and its status."""
    from api.services import intraday_split_heal as ish
    from api.services import split_heal_rows as shr
    rows_planner = rows_planner or shr.plan_rows
    sym = sym.upper()
    events = events if events is not None else _events(sym)
    out = {"sym": sym, "events": events, "tfs": {}}
    today = (today or datetime.now(_ET).date()).isoformat()
    if any(str(d) > today for d, _r in events):
        # ⛔ A split not yet executed (the heal's declared pad admits it): the vendor's adjusted rows are not on that
        # basis yet, so a factor matched against it would stamp a basis that does not exist. Planned after its date.
        for tf in _held_tfs(sym):
            out["tfs"][tf] = {"status": "split-pending", "planner": None, "rows_scaled": 0}
        return out
    for tf in _held_tfs(sym):
        p = ish.plan_series(sym, tf, events)
        if p.get("empty"):
            continue
        if not p["refused"]:
            status = "proven-step" if p["rescale"] else ("unchanged" if p["adj_basis"] == p["stamped"] else "stamp")
            ent = {"status": status, "planner": "step", "rev": p["rev"], "rescale": [list(x) for x in p["rescale"]],
                   "rows_scaled": sum((p.get("rescale_rows") or {}).values()), "adj_events": p["adj_events"],
                   "adj_basis": p["adj_basis"], "stamped": p["stamped"]}
            if status != "unchanged":
                ent["digest"] = shr.digest(sym, tf, ent)
            out["tfs"][tf] = ent
            continue
        r = rows_planner(sym, tf, events, max_rows=ish._max_rows())
        out["tfs"][tf] = {"planner": "rows", "step_refused": [x["why"] for x in p["refused"]], "stamped": p["stamped"],
                          **{k: r.get(k) for k in ("status", "rev", "rescale", "rows", "judged", "rows_scaled",
                                                   "by_factor", "by_judge", "unjudged", "ambiguous", "ambiguous_sample",
                                                   "small_factor", "adj_events", "adj_basis", "digest", "error",
                                                   "by_context", "band_downgraded", "band_lone_loose",
                                                   "zero_volume_carried")}}
        out["tfs"][tf]["spans"] = len(r.get("rescale") or ())
    return out


def plan(symbols: Optional[Sequence[str]] = None, limit: Optional[int] = None, today: Optional[date] = None,
         *, plan_one=None) -> dict:
    """READ-ONLY: the plan over the work (or `symbols`), newest split first, with totals by status."""
    plan_one = plan_one or plan_symbol
    from api.services import bars_sqlite
    if symbols:
        work = [s.upper() for s in symbols]
    else:
        work = [tk for tk, _d in recent_splits(today)
                if any(bars_sqlite.get_first_ts(tk, tf) is not None for tf in TFS)]
    work = work[: limit or None]
    per, totals = [], {"symbols": len(work), "series": 0, "by_status": {}, "rows_to_scale": 0, "failed": 0,
                       "small_factor": []}
    for sym in work:
        try:
            p = plan_one(sym)
        except Exception as e:  # noqa: BLE001 - one symbol's fault is counted, never the plan's end
            totals["failed"] += 1
            per.append({"sym": sym, "error": type(e).__name__})
            continue
        for tf, ent in p["tfs"].items():
            totals["series"] += 1
            st = ent.get("status") or "?"
            totals["by_status"][st] = totals["by_status"].get(st, 0) + 1
            if ent.get("digest"):
                totals["rows_to_scale"] += int(ent.get("rows_scaled") or 0)
            if ent.get("small_factor"):
                totals["small_factor"].append(f"{sym}:{tf}")
        per.append(p)
    return {"totals": totals, "symbols": per}


def run(symbols: Sequence[str], digests: Sequence[str], *, plan_one=None, apply=None) -> dict:
    """WRITE the approved plans: each symbol re-planned now; a series is written only when its fresh plan's digest is
    in `digests`."""
    from api.services import bars_api_roles
    from api.services import bars_sqlite
    from api.services import intraday_split_heal as ish
    bars_api_roles.leader_only("intraday split heal driver")
    plan_one = plan_one or plan_symbol
    apply = apply or bars_sqlite.apply_split_basis
    approved = {str(d) for d in digests if d}
    _run_state.update(running=True, started_at=time.time(), finished_at=None, done=0, total=len(symbols),
                      written=[], skipped=[], failed=0, last=None)
    try:
        for sym in symbols:
            sym = sym.upper()
            try:
                _run_symbol(sym, approved, plan_one, apply, ish)
            except Exception as e:  # noqa: BLE001
                _run_state["failed"] += 1
                _log.warning("[split-heal-driver] %s failed: %s", sym, type(e).__name__)
            _run_state["done"] += 1
            _run_state["last"] = sym
        return dict(_run_state)
    finally:
        _run_state.update(running=False, finished_at=time.time())


def _run_symbol(sym, approved, plan_one, apply, ish, attempts: int = 2) -> None:
    """Plan, write the approved series; a series that RACED (a write landed between the plan and the write) is
    re-planned and retried once, still only on an approved digest."""
    only = None
    for attempt in range(attempts):
        p = plan_one(sym)
        plans = {}
        for tf, ent in p["tfs"].items():
            if not ent.get("digest") or (only is not None and tf not in only):
                continue
            if ent["digest"] not in approved:
                _run_state["skipped"].append(f"{sym}:{tf}:plan-changed-or-not-approved")
                continue
            plans[tf] = {"rev": ent["rev"], "adj_events": ent.get("adj_events"),
                         "rescale": [tuple(x) for x in ent.get("rescale") or ()]}
        if not plans:
            return
        res = apply(sym, plans)
        raced = []
        for tf, r in (res.get("by_tf") or {}).items():
            st = r.get("status")
            if st == "raced" and attempt + 1 < attempts:
                raced.append(tf)
                continue
            _run_state["written" if st == "applied" else "skipped"].append(f"{sym}:{tf}:{st}:{r.get('rows', 0)}")
        if res.get("rescaled"):
            ish._invalidate_served_caches(sym, res["rescaled"])
            _log.warning("[split-heal-driver] RESCALED %s %s", sym, res.get("rows_by_tf"))
        if not raced:
            return
        only = set(raced)


def _background(name: str, fn) -> dict:
    from api.services import bars_api_roles
    from api.services import bars_cpu_pin as _cpu_pin
    bars_api_roles.leader_only("intraday split heal driver")
    if not _busy.acquire(blocking=False):
        return {"refused": "a plan or a run is in progress"}

    def _go():
        try:
            fn()
        finally:
            _busy.release()
    threading.Thread(target=_cpu_pin.bg(_go), daemon=True, name=name).start()
    return {"started": name}


def start_plan(symbols: Optional[Sequence[str]] = None, limit: Optional[int] = None) -> dict:
    def _do():
        _plan_state.update(running=True, started_at=time.time(), finished_at=None)
        try:
            _plan_state["plan"] = plan(symbols=symbols, limit=limit)
        except Exception as e:  # noqa: BLE001
            _plan_state["plan"] = {"error": type(e).__name__}
        finally:
            _plan_state.update(running=False, finished_at=time.time())
    return _background("split-heal-plan", _do)


def start(symbols: Sequence[str], digests: Sequence[str]) -> dict:
    if not symbols or not digests:
        return {"refused": "symbols and digests are required (plan first)"}
    return _background("split-heal-run", lambda: run(symbols, digests))


def status() -> dict:
    return {"plan": dict(_plan_state), "run": dict(_run_state)}


def _reset_for_tests() -> None:
    _plan_state.update(plan=None, running=False, started_at=None, finished_at=None)
    _run_state.update(running=False, started_at=None, finished_at=None, done=0, total=0, written=[], skipped=[],
                      failed=0, last=None)
