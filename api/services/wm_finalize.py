"""The STORED W/M backlog: completed periods frozen as their first-arriving partial bar, finalized from the stored daily.

🔴 (2026-11-30) 160 of 200 sampled symbols held their last two COMPLETED weekly bars (11-13, 11-20) as the partial bar
that first reached bars-api (the R2 merge never corrects an existing W/M row). The read path (`bars_fetch._wm_overlay`)
now re-derives and writes the completed periods behind the tail on any W/M READ; this module reaches the symbols
nobody reads, whose stored rows alerts, the screener build and the SQL aggregates read directly.

ONE MECHANISM. The periods are exactly the overlay's (`bars_fetch._wm_back_periods`: the held completed periods of the
last 8 weeks / 3 months behind the tail, only where the daily holds every session, never over a row ahead of the daily,
one price basis); the write is exactly the overlay's (`bars_fetch._wm_write`: pre/post-images to `wm_rewrite_undo`
first, then put_bars; `bars_fetch.wm_undo(T, TF[, at_ms])` restores by compare-and-set).

PLAN FIRST: `plan(symbols, limit)` lists, per symbol and tf, the periods that would be rewritten (held vs the daily
resample) and one digest per symbol; `run(symbols, digests)` re-plans and writes only approved digests. LEADER ONLY, one
symbol at a time, background.
"""
from __future__ import annotations

from api.services import bar_volume as _bv

import hashlib
import json
import logging
import threading
import time
from typing import Optional, Sequence

_log = logging.getLogger(__name__)
TFS = ("W", "M")
YIELD_S = 0.01
_state: dict = {"plan": None, "run": None, "running": False}
_busy = threading.Lock()


def universe() -> list:
    """Every symbol holding a W or M series on this store."""
    from api.services import bars_sqlite
    return sorted({r[0] for r in bars_sqlite._conn().execute(
        "SELECT DISTINCT ticker FROM series_meta WHERE tf IN ('W', 'M')").fetchall()})


def plan_symbol(sym: str) -> dict:
    """READ-ONLY: {"sym", "tfs": {tf: [[key, held(o,h,l,c,v), derived(o,h,l,c,v)]]}, "digest"}."""
    from api.services import bars_fetch, bars_sqlite
    sym = sym.upper()
    out = {"sym": sym, "tfs": {}}
    d_last = bars_sqlite.get_last_ts(sym, "D")
    if not d_last:
        return out
    for tf in TFS:
        stored = bars_sqlite.get_bars(sym, tf, 400) or []
        if not stored:
            continue
        held = {int(r[0]): tuple(r) for r in stored}
        rows = []
        for k, (_row, p) in sorted(bars_fetch._wm_back_periods(sym, tf, int(d_last), int(stored[-1][0]), held).items()):
            if bars_fetch._wm_differs(held.get(k), p):
                rows.append([k, list(held[k][1:6]), [p["o"], p["h"], p["l"], p["c"], _bv.exact(p["v"])]])
        if rows:
            out["tfs"][tf] = rows
    if out["tfs"]:
        out["digest"] = hashlib.sha1(json.dumps([sym, out["tfs"]], separators=(",", ":"), default=str)
                                     .encode()).hexdigest()[:16]
    return out


def plan(symbols: Optional[Sequence[str]] = None, limit: Optional[int] = None, *, plan_one=None) -> dict:
    plan_one = plan_one or plan_symbol
    work = [s.upper() for s in symbols] if symbols else universe()
    work = work[: limit or None]
    per, tot = [], {"symbols": len(work), "to_write": 0, "rows": {"W": 0, "M": 0}, "failed": 0}
    for s in work:
        try:
            p = plan_one(s)
        except Exception as e:  # noqa: BLE001
            tot["failed"] += 1
            per.append({"sym": s, "error": type(e).__name__})
            continue
        if p.get("digest"):
            tot["to_write"] += 1
            for tf, rows in p["tfs"].items():
                tot["rows"][tf] += len(rows)
            per.append(p)
    pairs = sorted((p["sym"], p["digest"]) for p in per if p.get("digest"))
    # (review N1 of #3426) ONE approvable identity for the whole plan: start(plan_digest=) runs exactly this plan
    plan_digest = hashlib.sha1(json.dumps(pairs, separators=(",", ":")).encode()).hexdigest()[:16] if pairs else None
    return {"totals": tot, "symbols": per, "plan_digest": plan_digest}


def run(symbols: Sequence[str], digests: Sequence[str], *, plan_one=None, write=None) -> dict:
    """WRITE: each symbol re-planned; only an approved digest is written, through the overlay's undo-logged write."""
    from api.services import bars_api_roles, bars_fetch
    bars_api_roles.leader_only("wm finalize")
    if not bars_fetch._wm_back_write_enabled():
        return {"refused": "BARS_WM_BACK_WRITE=0"}            # (review N3 of #3426) the switch is off: nothing runs
    plan_one = plan_one or plan_symbol
    write = write or bars_fetch._wm_write
    approved = {d for d in digests if d}
    res = {"written": [], "skipped": []}
    for s in symbols:
        p = plan_one(s)
        if not p.get("digest"):
            continue
        if p["digest"] not in approved:
            res["skipped"].append(f"{p['sym']}:not-approved-or-changed")
            continue
        for tf, rows in p["tfs"].items():
            todo = [{"t": f"{str(k)[:4]}-{str(k)[4:6]}-{str(k)[6:]}", "o": d[0], "h": d[1], "l": d[2], "c": d[3],
                     "v": d[4]} for k, _h, d in rows]
            pre = [(k, *h) for k, h, _d in rows]
            n = write(p["sym"], tf, todo, pre)
            res["written"].append(f"{p['sym']}:{tf}:{len(rows)}:{n}")
        try:
            bars_fetch.cache.delete_prefix(f"bars_{p['sym']}_")
        except Exception:  # noqa: BLE001
            pass
        time.sleep(YIELD_S)                                     # (review N2) a breath between symbols for the leader
    _log.warning("[wm-finalize] written=%d skipped=%d", len(res["written"]), len(res["skipped"]))
    return res


def _background(name: str, fn) -> dict:
    from api.services import bars_api_roles
    from api.services import bars_cpu_pin as _cpu_pin
    bars_api_roles.leader_only("wm finalize")
    if not _busy.acquire(blocking=False):
        return {"refused": "a plan or a run is in progress"}

    def _go():
        _state["running"] = True
        try:
            fn()
        except Exception as e:  # noqa: BLE001
            _state[name] = {"error": type(e).__name__}
        finally:
            _state["running"] = False
            _busy.release()
    threading.Thread(target=_cpu_pin.bg(_go), daemon=True, name=f"wm-finalize-{name}").start()
    return {"started": name}


def start_plan(symbols=None, limit=None) -> dict:
    return _background("plan", lambda: _state.__setitem__("plan", plan(symbols, limit)))


def start(symbols: Sequence[str], digests: Sequence[str]) -> dict:
    if not symbols or not digests:
        return {"refused": "symbols and digests are required (plan first)"}
    return _background("run", lambda: _state.__setitem__("run", run(symbols, digests)))


def start_stored(plan_digest: str) -> dict:
    """(review N1 of #3426) Run the STORED plan, approved by its own `plan_digest` (no symbol list in the query): each
    symbol is still re-planned, and only its unchanged digest is written."""
    stored = _state.get("plan") or {}
    if not plan_digest or stored.get("plan_digest") != plan_digest:
        return {"refused": "plan_digest does not match the stored plan (plan first)"}
    pairs = [(p["sym"], p["digest"]) for p in stored.get("symbols", []) if p.get("digest")]
    return start([s for s, _d in pairs], [d for _s, d in pairs])


def status() -> dict:
    return dict(_state)
