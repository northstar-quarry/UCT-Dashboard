"""Chart IQ: pattern recognition drawn onto a chart (api/services/chart_iq).

GET /api/chart-iq/{sym}?date=YYYY-MM-DD  ->  the engine's read of one daily chart as of that day (default: the latest session):
the drawn objects (levels, zones, trendlines, bases, key candles, cycle stages), the one-paragraph thesis and plan, the read box,
the context line (RS, group, weekly), every candle event and cycle stage, buy days at support, unfilled gaps, what is setting up
(trigger and stop) and the market line. The chart's toggle draws it over the member's own StockChart.

Gates, read per call (docs/feature_flags.json):
  * CHART_IQ_ENABLED=1          the route answers at all; admins only. Unset: 404 for everyone.
  * CHART_IQ_MEMBERS_ENABLED=1  paid members too (only while CHART_IQ_ENABLED is also on).

Engines (BUILD-PLAN 1.2; owner rule: nothing is admin-only, the new thing is the default):
  * no parameter, or ?engine=v6  the v6 rebuild (api/services/chart_iq/v6), for everyone the route admits. Its payload is
                                 v6/contract.py's, passed through whole (`_V6_FIELDS`).
  * ?engine=v5                   the v5 engine, kept as an explicit override for comparison until the owner signs v6 off (U10).
  * ?engine=v4                   the old default (v4 and its nightly pack), the same kind of override.
Any other value is v6. v4 and v6 each read their own nightly pack (pack.py / pack_v6.py; v5 has none); each engine has its
own cache keys (`chart_iq:<engine>:...`).

The web pod is one process on one event loop: the engine runs in a worker thread, at most CHART_IQ_MAX_CONCURRENT (2) at once,
each bounded by a timeout, and every answer is cached (a past day for a day, the latest session for 15 minutes).
"""
from __future__ import annotations

import asyncio
import time
import os
import re
import weakref

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, Field

from api.middleware.auth_middleware import get_current_user_with_plan, is_paid_user
from api.services.cache import TTLCache

router = APIRouter(prefix="/api/chart-iq", tags=["chart-iq"])

_SYM = re.compile(r"^[A-Z][A-Z0-9.\-]{0,9}$")
_DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_CACHE = TTLCache(max_size=400)
_MAX_CONCURRENT = 2
_TIMEOUT_S = 25.0
_SEMS: "weakref.WeakKeyDictionary[asyncio.AbstractEventLoop, asyncio.Semaphore]" = weakref.WeakKeyDictionary()
_RUNNING: "weakref.WeakKeyDictionary[asyncio.AbstractEventLoop, dict[str, asyncio.Task]]" = weakref.WeakKeyDictionary()
_MEMBER_FIELDS = ("ticker", "asof", "requested", "window", "clean", "card", "thesis", "context", "rs", "candles", "cycle",
                  "buydays", "gaps", "watches", "market", "version", "built_s", "engine", "read")
# v6: the whole contract payload (v6/contract.py PAYLOAD_KEYS + the optional keys it allows), never its `debug`.
# tests/test_chart_iq_router.py holds this equal to the contract, so the two cannot drift.
_V6_FIELDS = ("engine", "version", "ui_version", "ticker", "asof", "window", "bars", "read_line", "trend_state", "cycle_now",
              "candle_now", "notes", "card", "budget", "series", "areas", "validated", "requested", "built_s", "notice",
              "context", "plan", "facts")
ENGINES = ("v6", "v5", "v4")
DEFAULT_ENGINE = "v6"


def engine_of(engine):
    """The engine a request asks for: 'v5' / 'v4' only when named; anything else (none, 'v6', junk) is v6."""
    e = (engine or "").strip().lower()
    return e if e in ENGINES else DEFAULT_ENGINE


def cache_key(engine, sym, date, style=None):
    """One namespace per engine (and per v5 style), so no engine is ever answered from another's read. v6 keys carry the
    engine build (v6.VERSION), so a new build is never answered from an older build's cached read."""
    if engine == "v6":
        from api.services.chart_iq.v6 import VERSION as v6_version
        engine = "v6@%s" % v6_version
    return "chart_iq:%s:%s%s:%s" % (engine, "%s:" % style if style else "", sym, date or "latest")


def enabled() -> bool:
    return os.environ.get("CHART_IQ_ENABLED", "0") == "1"


def members_enabled() -> bool:
    return enabled() and os.environ.get("CHART_IQ_MEMBERS_ENABLED", "0") == "1"


def _is_admin(user: dict) -> bool:
    return (user or {}).get("role") == "admin"


def require_paid(user: dict = Depends(get_current_user_with_plan)) -> dict:
    """Paid gate for Chart IQ, defined here with its own sentence (tests/test_user_definitions_auth.py)."""
    if not is_paid_user(user):
        raise HTTPException(status_code=402, detail="Chart IQ requires a paid plan")
    return user


def _sem() -> asyncio.Semaphore:
    """One limiter per event loop (an asyncio primitive binds to the loop that first uses it)."""
    loop = asyncio.get_running_loop()
    s = _SEMS.get(loop)
    if s is None:
        s = _SEMS[loop] = asyncio.Semaphore(_MAX_CONCURRENT)
    return s


async def _compute(eng: str, sym: str, date: str | None, style: str | None, key: str) -> dict:
    """One live read, kept in the cache WHEN IT FINISHES, whoever is still waiting for it."""
    from api.services.chart_iq import pipeline
    async with _sem():
        res = _CACHE.get(key)
        if res is not None:
            return res
        if eng == "v6":
            res = await run_in_threadpool(pipeline.analyze_v6, sym, date)
        elif eng == "v5":
            res = await run_in_threadpool(pipeline.analyze_v5, sym, date, {"style": style} if style else None)
        else:
            res = await run_in_threadpool(pipeline.analyze, sym, date)
        if "error" not in res:
            _CACHE.set(key, res, ttl=900 if date is None else 86400)
        return res


async def _live(eng: str, sym: str, date: str | None, style: str | None, key: str) -> dict:
    """The live read, shared: every ask for the same chart waits on the ONE computation.

    Before 2026-12-22 a read past `_TIMEOUT_S` was thrown away: the thread ran on (a thread cannot be stopped), its
    answer went nowhere, and the page's retry started the same work again beside it. On a cold server no retry could
    succeed (measured: NVDA and F both 503 at 25 s, twice). Now the wait ends at `_TIMEOUT_S` but the work does not, so
    the retry joins it or finds it in the cache; and the two slots of `_sem` count threads that are really running."""
    running = _RUNNING.setdefault(asyncio.get_running_loop(), {})
    task = running.get(key)
    if task is None:
        task = running[key] = asyncio.create_task(_compute(eng, sym, date, style, key))

        def _done(t: asyncio.Task) -> None:
            running.pop(key, None)
            if not t.cancelled():
                t.exception()          # read here, so a failure nobody was still waiting for is not reported as unhandled
        task.add_done_callback(_done)
    # shield: this ask giving up (its timeout, or the member leaving) never cancels the work the others wait on
    return await asyncio.wait_for(asyncio.shield(task), timeout=_TIMEOUT_S)


def _gate(user: dict) -> bool:
    """404 unless this viewer may use Chart IQ now; returns whether the viewer is an admin."""
    if not enabled():
        raise HTTPException(status_code=404, detail="Not found")
    admin = _is_admin(user)
    if not admin and not members_enabled():
        raise HTTPException(status_code=404, detail="Not found")
    return admin


def _clean_sym(sym: str) -> str:
    from api.services import crypto_rows
    sym = (sym or "").upper().strip()
    if not _SYM.match(sym) and not crypto_rows.pair_shaped(sym):
        raise HTTPException(status_code=400, detail="bad ticker")
    return sym


class FeedbackIn(BaseModel):
    asof: str = Field(..., description="the as-of day of the read being judged, YYYY-MM-DD")
    vote: str = Field(..., description="useful | partly | noise")
    note: str = Field(default="", max_length=4000)
    version: str = Field(default="", max_length=40)
    # The marks on screen when the member voted (ChartIqPanel posts visibleIds), so a "No" can name what was wrong.
    # Optional: an older client that sends none still saves. feedback.save cleans and caps the list (MARK_IDS_MAX).
    mark_ids: list[str] = Field(default_factory=list, max_length=500)


@router.get("/feedback/export")
async def chart_iq_feedback_export(since: float = Query(default=0.0), limit: int = Query(default=5000, ge=1, le=20000),
                                   user: dict = Depends(require_paid)):
    """Admin only: every vote updated after ``since`` (epoch seconds), member ids hashed. The lab pulls this nightly."""
    if not _gate(user):
        raise HTTPException(status_code=404, detail="Not found")
    from api.services.chart_iq import feedback
    rows = await run_in_threadpool(feedback.export, since, limit)
    return {"rows": rows, "next_since": rows[-1]["updated"] if rows else since}


@router.get("/pack/status")
async def chart_iq_pack_status(user: dict = Depends(require_paid)):
    """Admin only: the nightly pack's day, rows, errors, seconds and whether a build is running."""
    if not _gate(user):
        raise HTTPException(status_code=404, detail="Not found")
    from api.services.chart_iq import pack, prewarm
    st = await run_in_threadpool(pack.status)
    st["asks_by_day"] = await run_in_threadpool(prewarm.ask_summary)   # pack / cache / live_latest / live_past, count + avg seconds
    from api.services.chart_iq import pack_v6
    if not pack_v6.enabled():
        st["v6"] = {"enabled": False}
    else:
        try:
            st["v6"] = await run_in_threadpool(pack_v6.behind_report)  # the v6 pack: day vs market day, rows, versions
        except Exception as e:  # noqa: BLE001  the v4 status still answers
            st["v6"] = {"error": type(e).__name__}
    return st


@router.post("/pack/build")
def chart_iq_pack_build(force: bool = Query(default=False), user: dict = Depends(require_paid)):
    """Admin only: start a pack build in the background (refused during the session unless force=1)."""
    if not _gate(user):
        raise HTTPException(status_code=404, detail="Not found")
    import threading
    from api.services.chart_iq import pack
    if not pack.server_build_allowed():
        return {"started": False, "reason": "server build disabled (CHART_IQ_PACK_FALLBACK_ENABLED); the lab PC builds the pack"}
    if pack._BUILDING.is_set():
        return {"started": False, "reason": "already building"}
    if pack.in_session() and not force:
        return {"started": False, "reason": "regular session; pass force=1 to build anyway"}
    threading.Thread(target=pack.build, kwargs={"force": True}, name="chart-iq-pack", daemon=True).start()
    return {"started": True}


@router.post("/{sym}/feedback")
async def chart_iq_feedback(sym: str, body: FeedbackIn, user: dict = Depends(require_paid)):
    admin = _gate(user)
    sym = _clean_sym(sym)
    if not _DATE.match(body.asof or ""):
        raise HTTPException(status_code=400, detail="asof must be YYYY-MM-DD")
    from api.services.chart_iq import feedback
    try:
        from api.services.chart_iq.v6 import VERSION as engine_version   # the engine build serving at vote time
        return await run_in_threadpool(feedback.save, str(user.get("id")), sym, body.asof, body.vote, body.note, body.version,
                                       admin, mark_ids=body.mark_ids, engine_version=engine_version)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except feedback.CapReached:
        raise HTTPException(status_code=429, detail="Daily feedback limit reached")


@router.get("/{sym}")
async def chart_iq(sym: str, date: str | None = Query(default=None, description="YYYY-MM-DD; default the latest session"),
                   engine: str | None = Query(default=None, description="v6 (default) | v5 | v4: the old engines, for comparison"),
                   style: str | None = Query(default=None, description="v5 only: chart like a style (team, kell, minervini, "
                                                                         "qullamaggie, drendel, swing); default all"),
                   user: dict = Depends(require_paid)):
    admin = _gate(user)
    sym = _clean_sym(sym)
    if date is not None and not _DATE.match(date):
        raise HTTPException(status_code=400, detail="date must be YYYY-MM-DD")
    from api.services.chart_iq import pipeline   # lazy: the engine loads on first use, never at boot
    eng = engine_of(engine)
    if eng == "v5":
        from api.services.chart_iq.v5 import styles as _styles
        style = style if style in _styles.STYLES and style != "all" else None    # anything else: every style's drawings
    else:
        style = None
    key = cache_key(eng, sym, date, style)
    res = _CACHE.get(key)
    t_req = time.perf_counter(); served = "cache" if res is not None else None
    if res is None and eng == "v4":
        # The nightly pack (api/services/chart_iq/pack.py): every stock's latest-session v4 read computed after the close, so a
        # latest-session ask is one lookup. A past date, a ticker the pack lacks, or a stale pack takes the live path below.
        from api.services.chart_iq import pack
        hit = await run_in_threadpool(pack.get, sym)
        if hit and (date is None or date == hit.get("asof")):
            res = hit
            served = "pack"
            _CACHE.set(key, res, ttl=900)
    if res is None and eng == "v6" and date is None:
        # The nightly v6 pack (api/services/chart_iq/pack_v6.py): the latest-session read computed by the build PC with the
        # same pipeline.analyze_v6(sym) call as below. Served only when built by THIS engine version (pack_v6.get checks
        # v6.VERSION, the same thing the cache key carries) and at most STALE_DAYS old; a past date always computes live.
        from api.services.chart_iq import pack_v6
        hit = await run_in_threadpool(pack_v6.get, sym)
        if hit:
            # r19 B4: the market / group / leaders chips come from what THIS server holds, not the build PC
            res = await run_in_threadpool(pipeline.v6_rehold, hit, sym, True)
            served = "pack"
            _CACHE.set(key, res, ttl=900)
    if res is None:
        try:
            res = await _live(eng, sym, date, style, key)
        except asyncio.TimeoutError:
            raise HTTPException(status_code=503, detail="Chart IQ is busy, try again")
    if "error" in res:
        raise HTTPException(status_code=404, detail=res["error"])
    out = {k: res[k] for k in (_V6_FIELDS if eng == "v6" else _MEMBER_FIELDS) if k in res}
    if eng == "v4":
        out.setdefault("engine", "v4")       # the panel names an old-engine compare by this
    from api.services.chart_iq import prewarm
    from api.services import crypto_rows
    if not crypto_rows.pair_shaped(sym):       # (the prewarm and the packs read a stock's stored bars)
        prewarm.record_view(sym)   # in-memory, batched to disk by a background thread: never blocks the read
    # how this read was served, per ET day (admin pack status): a past date always computes live
    prewarm.record_ask(served or ("live_past" if date else "live_latest"), time.perf_counter() - t_req)
    if not admin and "buydays" in out:   # members see no performance numbers (tracked privately, not displayed)
        out["buydays"] = [{k: v for k, v in b.items() if k != "run"} for b in out.get("buydays") or []]
    from api.services.chart_iq import feedback
    out["my_feedback"] = await run_in_threadpool(feedback.mine, str(user.get("id")), sym, out.get("asof") or "")
    if admin:
        if eng != "v6":
            out["raw"] = res.get("raw", [])        # every level / line the old engines found, not only the drawn ones
        out["timing"] = dict(res.get("timing") or {}, served=served or "live", request_s=round(time.perf_counter() - t_req, 3))
    return out
