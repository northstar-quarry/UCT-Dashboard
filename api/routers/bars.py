"""bars router — thin HTTP layer over api.services.bars_fetch.

All actual fetch/cache/dedup logic lives in bars_fetch so the worker
service can import it without dragging in FastAPI router decorators.
This file only owns route registration."""
from api.services import bars_cpu_pin as _cpu_pin  # spawned threads leave the serving CPU (census)

import functools
import logging
import os
import threading as _threading
import time as _time
from datetime import datetime

import orjson

from fastapi import APIRouter, Body, Cookie, Depends, Header, HTTPException, Query, Request
from api.middleware.auth_middleware import get_current_user, require_admin
from api.bars_auth import require_bars_access, require_bars_access_on, bars_service_headers
# ORJSONResponse: ~7-8x faster serialize than stdlib on the shared event loop +
# NaN/Inf -> null (stdlib emits invalid `NaN` tokens that crash client JSON.parse).
# Aliased as JSONResponse so the index-bars response and the 503 error paths below
# upgrade with no call-site change. Matches api/services/bars_fetch.py.
from fastapi.responses import ORJSONResponse as JSONResponse
# ⭐ ONE SERIALIZATION PER ANSWER (2026-11-27): the serve core and its augment steps pass the
# payload DICT along (`payload_of`, never `orjson.loads(response.body)`), and `_serve_bars_impl`
# renders the finished answer once (`render_once`, Server-Timing `ser`). api/services/bars_payload.py.
from api.services.bars_payload import PayloadResponse, payload_of as _payload_of, render_once as _render_once
from api.services.bars_payload import dumps as _bars_payload_dumps

from api.services.bars_fetch import (
    # Core fetch/cache functions (used by routes below)
    _get_bars_inner,
    _get_bars_since_response,
    _get_bars_to_response,
    _fmt_sqlite_bars,
    _needs_fresh,
    _run_universe_warm,
    _run_universe_warm_multi_tf,
    _warm_state,
    _warm_state_lock,
    _check_admin_auth,
    _build_universe_ticker_list,
    _DEFAULT_WARM_TFS,
    _fetch_intraday_massive,
    _fetch_intraday_fmp,
    _fetch_intraday_yfinance,
    _session_resample_hourly,
    _is_intraday_stale,
    # Re-exported for backward compat: consumers import from api.routers.bars
    _CACHE_TTL,  # noqa: F401  — api/main.py
    warm_bars_async,  # noqa: F401  — breadth_monitor, earnings, engine_data, movers, screener, theme_performance, watchlists
)
# Re-export module for any consumer that imports `from api.routers import bars`
from api.services import bars_fetch as _bars_fetch  # noqa: F401

# Cash-settled indexes (SPX, NDX, VIX, RUT, DJX, XSP, XND) — the equity bar
# /pricehistory silently returns empty for these, so route through yfinance.
# See api/index_bars.py for the symbol map and divisor logic.
from api.index_bars import is_index, fetch_index_bars, index_alias

router = APIRouter()


# ── DEAD-TICKER-503 ──────────────────────────────────────────────────────────
# A retired ticker (`SQ`, after Block renamed to `XYZ`) answered **503** on
# `tf=5` and `tf=60`. Nothing was broken: the fetch found nothing anywhere and
# `bars_fetch`'s no-blank guard classified "nothing anywhere" as *transient*
# because the `massive` breaker happened to be open. To a member on a stale
# watchlist that reads "the product is down"; to an error-rate monitor it reads
# as an outage — and the frontend retries forever for a symbol that will never
# answer.
#
# ⭐ THE HONEST SHAPE IS ALREADY IN THIS CODEBASE — it is not invented here.
# `bars_fetch`'s own comment beside that guard says a genuinely empty ticker
# "still returns 200+[] so the frontend can show 'no data' rather than retry
# forever". That is the shape below. ⛔ No fabricated bars, ⛔ no zero-filled
# series — an empty list plus the reason it is empty.
#
# The one fact the breaker cannot have, and the router can: **is this a symbol
# we carry at all?** Membership is read from the loader that already owns that
# list (`ticker_search._UNIVERSE`, the same set the autocomplete offers) plus the
# delisted registry — ⛔ never a second read of `cap_universe.json` here, which
# would be a second authority over one list. `SQ` is in neither; `XYZ` is in the
# universe, so the live successor keeps its transient 503 during a real outage.
_CARRIED: frozenset | None = None


def _carried_symbols() -> frozenset:
    """The symbols this product carries — derived, cached once, never restated."""
    global _CARRIED
    if _CARRIED is None:
        try:
            from api.routers.ticker_search import _UNIVERSE
            _CARRIED = frozenset(_UNIVERSE)
        except Exception:
            _CARRIED = frozenset()
    return _CARRIED


def _is_carried(ticker: str) -> bool:
    """⚠️ ABSTAINS RATHER THAN GUESSING. An empty universe (JSON missing, load
    failed) would make *every* symbol look uncarried and silently turn every
    transient 503 into "no data" — a derived reference with no sanity bound. So
    an unreadable universe answers "carried" and the 503 stands."""
    t = (ticker or "").strip().upper()
    syms = _carried_symbols()
    if not syms:
        return True
    if t in syms:
        return True
    # ⭐ The Symbol Search modal offers a MUCH wider universe than cap_universe — the
    # name-bearing index built from Massive's /v3/reference/tickers (every US ETF/ETN
    # + leveraged/inverse product). If Search offers it, /api/bars MUST serve it: a
    # searchable-but-cold symbol has to keep its retryable "warming" 503 so the cold
    # fetch warms it, NOT get permanently downgraded to no_data:symbol_not_carried.
    # That downgrade was the 2026-08-31 "GDX / SILJ / EWZ / EWT never load, infinite
    # skeleton" bug — liquid ETFs that are simply outside cap_universe. contains()
    # answers False until the index snapshot loads (a few seconds post-boot), so the
    # cap_universe check above still governs during that window — no regression.
    try:
        from api.services import ticker_search_index as _tsi
        if _tsi.contains(t):
            return True
    except Exception:
        pass
    try:
        from api.services import delisted_registry as _dr
        # A registered dead entity is deliberately kept OUT of cap_universe, but
        # we DO hold its frozen bars — a 503 there is a real fetch failure.
        return _dr.resolve(ticker) is not None
    except Exception:
        return False


def _fetch_already_running(response) -> bool:
    """Does this 503 say a fetch for THIS ticker/tf is ALREADY IN FLIGHT?

    ⛔⛔ THE DOWNGRADE BELOW ANSWERED A COVERAGE QUESTION WITH A CAPACITY ANSWER.
    `bars_fetch` never blocks a request on a cold provider fetch: for a ticker it
    has never seen it kicks a bounded background fetch, marks the serve `cold-bg`,
    and returns **503 `{"error": "warming"}` + Retry-After: 3** so the client
    re-polls and reads the rows the moment they land. That 503 does not mean "we
    looked everywhere and found nothing" — it means "we have started looking".

    Downgrading it to `no_data:symbol_not_carried` tells the member the provider
    does not carry the symbol AND stops the retry, so the rows the background
    fetch is at that moment writing are never collected. The answer is destroyed
    by the question, and it re-asks itself on every future visit.

    ⭐ MEASURED ON PRODUCTION 2026-09-23, not reasoned from the tree: `SNGX` tf=5
    returned `no_data:symbol_not_carried` with `Server-Timing: bars;desc="cold-bg"`
    on the same response — the downgrade firing on the warming 503 by name. BFRG,
    GRRR, CNEY and VRME each answered `symbol_not_carried`, then served 120-300
    REAL bars from `sqlite` in ~2 ms after a single spaced re-request. Nothing was
    missing but the second ask.

    ⚠️ `transient` IS STILL DOWNGRADED, DELIBERATELY. A retired ticker (`SQ` after
    the rename to `XYZ`) trips `bars_fetch`'s no-blank guard with the breaker open
    and would otherwise have the frontend retry a symbol that will never answer —
    see `tests/test_bars_dead_ticker.py`. "A fetch is running" and "we found
    nothing anywhere" are different claims and only the first one is exempt.
    """
    try:
        body = (_payload_of(response) if isinstance(response, PayloadResponse)
                else orjson.loads(bytes(getattr(response, "body", b"") or b"") or b"{}"))
    except Exception:  # noqa: BLE001 — an unreadable body proves nothing either way
        return False
    return body.get("warming") is True or body.get("error") == "warming"


def _no_data_response(ticker: str, tf: str, reason: str = "symbol_not_carried"):
    """200 + an empty series + why it is empty. `no_data` is what makes this
    distinguishable from a quiet-but-live symbol without inventing a single bar.

    Reasons: `symbol_not_carried` (not in any list we hold, and the fetch found
    nothing) · `no_provider_data` (a completed cold fetch asked every provider,
    none faulted, and none had a single bar — `bars_fetch.cold_negative`)."""
    return JSONResponse(
        status_code=200,
        content={"ticker": (ticker or "").upper(), "tf": tf, "bars": [],
                 "no_data": True, "reason": reason},
    )



#: How long to wait between schema-repair attempts. ⛔ NOT per-request: an
#: unauthenticated endpoint feeds this path, so an unthrottled repair would turn a
#: broken store into a write storm driven by whoever is refreshing hardest.
#: ⚠️ ITS OWN MODULE-LEVEL LOGGER. `_log` in this file is defined INSIDE a request
#: handler, so it is a LOCAL and invisible to anything at module scope — the
#: helpers below reached for it and died with a NameError inside an exception
#: handler, which would have turned a classified 503 into a 500.
_bars_log = logging.getLogger(__name__)

_SCHEMA_REPAIR_COOLDOWN_S = 60.0
_schema_repair_at = 0.0
_schema_repair_lock = _threading.Lock()


def _fault_kind(exc: Exception) -> str:
    """Classify a bars failure into something an operator can act on.

    ⭐ THREE ANSWERS, AND THEY IMPLY DIFFERENT ACTIONS. `schema-missing` is
    self-repairable here and now. `malformed` needs a snapshot restore and a human
    (`R2_RECOVERY_ENABLED=1`). `transient` is the inode swap this handler was
    originally written for and needs nothing but a retry. ⛔ Collapsing all three
    into "transient" is what sent an operator to look at rate limits while the
    schema was gone.

    ⛔ THE RULES THEMSELVES LIVE IN `bars_sqlite.classify_fault`, NOT HERE. This
    is a one-line delegation on purpose: the background monitor classifies the
    same store, and the day these two copies disagreed, the request path and the
    alert would tell an operator different stories about one database.
    """
    from api.services import bars_sqlite
    return bars_sqlite.classify_fault(exc)


def _fault_response(ticker: str, tf: str, kind: str) -> JSONResponse:
    """503 + Retry-After, carrying the CLASSIFIED reason.

    ⚠️ STILL 503, AND STILL `bars: []`, for every kind. The frontend contract does
    not change — it keeps the last-known IndexedDB bars on screen and retries with
    backoff, which is the behaviour a blank chart would destroy. Only the `error`
    string got more honest.
    """
    r = JSONResponse(
        status_code=503,
        content={"ticker": ticker.upper(), "tf": tf, "bars": [], "error": kind},
    )
    # A malformed store will not fix itself in five seconds; asking the browser to
    # hammer it does not help anybody.
    r.headers["Retry-After"] = "30" if kind == "malformed" else "5"
    return r


def _try_schema_repair() -> bool:
    """Recreate the bars schema, at most once per cooldown. True if it ran.

    ⛔ IT CALLS THE APP'S OWN `init_db()`, never hand-written DDL — a second copy of
    the schema here would be a second authority over the table definition, and the
    day they drifted the "repair" would install the wrong one.
    """
    global _schema_repair_at
    now = _time.time()
    with _schema_repair_lock:
        if now - _schema_repair_at < _SCHEMA_REPAIR_COOLDOWN_S:
            return False
        _schema_repair_at = now
    try:
        from api.services import bars_sqlite
        bars_sqlite.init_db()
        return True
    except Exception as e:      # noqa: BLE001
        _bars_log.error("[bars] schema repair FAILED: %s", e)
        return False


@router.get("/api/bars/_debug_source/{ticker}")
def debug_source(ticker: str, tf: str = Query(default="60"), src_override: int = Query(default=0),
                 focus_date: str = Query(default=""),
                 _admin: dict = Depends(require_admin)):
    """Diagnostic — returns which source is providing intraday data + sample bars. ADMIN.

    🔴 THIS WAS ANONYMOUS, and it is the sharpest amplifier on the surface: it
    calls THREE paid providers directly per request (Massive, FMP, yfinance),
    bypassing every cache, with `src_override` as an UNBOUNDED caller-controlled
    bar count, and it names the provider stack and echoes upstream error text
    back to whoever asked. Gated rather than deleted: it is the only thing that
    answers "which source is actually serving this symbol right now".

    src_override: if >0, use this as the bars-to-fetch count instead of default 1000.
    focus_date: if set (YYYY-MM-DD), include all 30-min bars for that ET date and
                show what the resample produces for it.
    """
    if tf not in ("1", "5", "15", "30", "60"):
        return {"error": "intraday only"}
    src = src_override if src_override > 0 else (1000 if tf == "60" else 200)
    out = {"ticker": ticker.upper(), "tf": tf, "src_bars_requested": src}
    try:
        massive_bars = _fetch_intraday_massive(ticker, "30" if tf == "60" else tf, src)
        out["massive"] = {"count": len(massive_bars) if massive_bars else 0,
                          "stale": _is_intraday_stale(massive_bars) if massive_bars else None,
                          "first": massive_bars[0] if massive_bars else None,
                          "last": massive_bars[-1] if massive_bars else None}
    except Exception as e:
        out["massive"] = {"error": str(e)[:200]}
    try:
        fmp_bars = _fetch_intraday_fmp(ticker, "30" if tf == "60" else tf, src)
        out["fmp"] = {"count": len(fmp_bars) if fmp_bars else 0,
                      "stale": _is_intraday_stale(fmp_bars) if fmp_bars else None,
                      "last": fmp_bars[-1] if fmp_bars else None}
    except Exception as e:
        out["fmp"] = {"error": str(e)[:200]}
    try:
        yf_bars = _fetch_intraday_yfinance(ticker, "30" if tf == "60" else tf, src)
        out["yfinance"] = {"count": len(yf_bars) if yf_bars else 0,
                           "last": yf_bars[-1] if yf_bars else None}
    except Exception as e:
        out["yfinance"] = {"error": str(e)[:200]}
    if tf == "60" and out.get("massive", {}).get("count"):
        try:
            resampled = _session_resample_hourly(massive_bars)
            out["resampled_from_massive"] = {"count": len(resampled), "last5": resampled[-5:] if resampled else []}
        except Exception as e:
            out["resampled_from_massive"] = {"error": str(e)[:200]}

    # Optional: dump 30-min bars for a specific ET date so we can see exactly
    # what the resample sees vs what comes back. Useful when the OHLC/volume
    # of a hourly bar doesn't match the 30-min source.
    if focus_date and out.get("massive", {}).get("count"):
        try:
            import zoneinfo
            ET = zoneinfo.ZoneInfo("America/New_York")
            day_bars = []
            for b in massive_bars:
                dt = datetime.fromtimestamp(b["t"], tz=ET)
                if dt.strftime("%Y-%m-%d") == focus_date:
                    day_bars.append({"et": dt.strftime("%H:%M"), **b})
            # Also bucket-stamp them per resample logic
            from collections import defaultdict
            by_bucket = defaultdict(list)
            for b in massive_bars:
                dt = datetime.fromtimestamp(b["t"], tz=ET)
                if dt.strftime("%Y-%m-%d") != focus_date:
                    continue
                h, m = dt.hour, dt.minute
                if h == 9 and m >= 30:
                    bkt = int(datetime(dt.year, dt.month, dt.day, 9, 30, tzinfo=ET).timestamp())
                else:
                    bkt = int(datetime(dt.year, dt.month, dt.day, h, 0, tzinfo=ET).timestamp())
                bkt_label = datetime.fromtimestamp(bkt, tz=ET).strftime("%H:%M")
                by_bucket[bkt_label].append({"et": dt.strftime("%H:%M"), "v": b["v"], "o": b["o"], "c": b["c"]})
            out["focus_date"] = {
                "date": focus_date,
                "raw_30m_bars": day_bars,
                "bars_per_bucket": dict(by_bucket),
            }
        except Exception as e:
            out["focus_date"] = {"error": str(e)[:200]}

    return out


@router.post("/api/bars/warm")
def warm_bars_endpoint(payload: dict = Body(...), user: dict = Depends(require_bars_access)):
    """Journal Widgets capture-time warm: fire-and-forget deep-fill of one
    (ticker, tf) so a freshly-captured embed's history lands in the
    forever-store. Auth-gated (it can trigger provider fetches); returns
    immediately — the warm itself runs on the bounded background rails.
    Optional `to` (the capture's anchor: epoch seconds or 'YYYY-MM-DD') lets
    the daily warm short-circuit when the store is already deep enough."""
    from api.services.bars_fetch import _SNAPWARM_TFS, kick_snapshot_warm
    ticker = str(payload.get("ticker") or "").strip().upper()
    tf = str(payload.get("tf") or "D")
    if not ticker:
        raise HTTPException(status_code=400, detail="ticker required")
    if (is_econ_symbol(ticker) or is_fred_symbol(ticker) or is_universe_symbol(ticker)
            or is_screener_symbol(ticker)):   # no store bars exist
        return {"ok": True, "kicked": False}
    if tf not in _SNAPWARM_TFS:
        raise HTTPException(status_code=400, detail="unsupported tf")
    need_before = None
    to_raw = payload.get("to")
    try:
        if isinstance(to_raw, str) and len(to_raw) >= 10:
            need_before = int(to_raw[:10].replace("-", ""))
        elif isinstance(to_raw, (int, float)) and to_raw > 0:
            secs = to_raw / 1000 if to_raw > 10_000_000_000 else to_raw
            from zoneinfo import ZoneInfo
            need_before = int(datetime.fromtimestamp(
                secs, tz=ZoneInfo("America/New_York")).strftime("%Y%m%d"))
    except Exception:
        need_before = None
    return {"ok": True, "kicked": kick_snapshot_warm(ticker, tf, need_before_ymd=need_before)}


# ── Path B Phase 2: HOT-path reverse-proxy (web → dedicated bars-serving tier) ──
# Lazy shared async client for the /api/bars proxy. Distinct from the bars-history
# client (different timeouts — this is the interactive hot path, not a rare edge MISS).
_bars_proxy_client = None


def _rth_rows_of(v) -> int:
    """The `rth_rows` an ask carries (an int > 0), else 0 (absent, or the in-process Query() default object)."""
    return v if isinstance(v, int) and not isinstance(v, bool) and v > 0 else 0


class _TierHandedBack(Exception):
    """The tier answered 501: this symbol is web's to serve (`bars_api_main.PAIR_HANDOFF_STATUS`)."""


async def _proxy_bars_to_tier(ticker, tf, bars, since, to, warm, origin, session="", rth_rows=0):
    """Forward a /api/bars request to the dedicated bars-serving tier and return its
    response VERBATIM — body + status + the exact Cache-Control/Pragma/Server-Timing
    headers `serve_bars` sets — so the browser cannot tell proxy from local (the tier
    runs the SAME `serve_bars` core). Pure network I/O on the event loop = the web pod
    holds NO threadpool worker for a proxied read. On ANY upstream error the CALLER
    falls back to the web's own local serve → a bad/slow tier can never take charts
    down (honest degradation, never a 5xx the tier caused)."""
    import httpx
    from urllib.parse import quote as _quote
    from starlette.responses import Response as _Response
    global _bars_proxy_client
    if _bars_proxy_client is None:
        _bars_proxy_client = httpx.AsyncClient(
            timeout=httpx.Timeout(8.0, connect=2.0), follow_redirects=False)
    url = f"{origin}/api/bars/{_quote(ticker)}"
    params = {"tf": tf, "bars": bars, "since": since, "to": to, "warm": warm}
    if session:
        params["session"] = session   # the tier must see the chart's session too
    if _rth_rows_of(rth_rows):
        params["rth_rows"] = rth_rows   # (2026-12-09) only when asked: an old ask's URL is unchanged
    r = await _bars_proxy_client.get(url, params=params, headers=bars_service_headers())
    # ⛔⛔ A TIER AUTH REFUSAL IS OURS, NEVER THE MEMBER’S. This caller already
    # decided the request is entitled; a 401/403 from the tier can only mean
    # PUSH_SECRET is unset or mismatched there. Raising drops into `get_bars`’
    # existing fall-back-to-local path, so a misconfigured secret costs a
    # performance tier and never a chart — which is what makes the two sides safe
    # to deploy in either order.
    if r.status_code in (401, 403):
        raise RuntimeError(f"bars tier refused the service token ({r.status_code})")
    # ⚰️ (2026-12-24) The tier's "web serves this" was handed on as the answer. A stock shaped like a pair (FUSD, an ETF)
    # is not a pair HERE, so web proxied it, and a read that did not come through the edge (which asks web itself) got
    # 501 and no bars, for good.
    if r.status_code == 501:
        raise _TierHandedBack(ticker)
    resp = _Response(content=r.content, status_code=r.status_code,
                     media_type=r.headers.get("content-type", "application/json"))
    # retry-after / x-bars-shed: a deliberate tier shed must reach the browser intact.
    for _h in ("cache-control", "pragma", "server-timing", "retry-after", "x-bars-shed"):
        if _h in r.headers:
            resp.headers[_h] = r.headers[_h]
    resp.headers["X-Bars-Tier"] = "1"  # canary observability only; the client ignores it
    return resp


def is_econ_symbol(ticker) -> bool:
    """Is this an ECONOMIC-DATA identity (`ECON:<SYMBOL>`, any case)?

    ⛔⛔ ECONOMIC SERIES ARE NOT BARS AND ARE NEVER SERVED HERE (owner: "do not run
    stock-bars add-ons against econ sources"). They live in UCT's own observation
    store and are read through `/api/econ/*` (api/routers/econ.py). Routed through
    this lane an econ id would reach the provider fetch (a Massive call for a symbol
    that cannot exist), the delisted lookup, the add-today append, tail status and
    the warm pools -- and could only ever come back as fabricated or empty candles.

    ⭐ A SHAPE TEST ON PURPOSE, NOT A REGISTRY LOOKUP: the whole `ECON:` namespace
    belongs to economic data, so an unknown `ECON:NOPE` is refused just the same,
    and this module imports nothing from the econ package."""
    return isinstance(ticker, str) and ticker.strip().upper().startswith("ECON:")


def _econ_refusal(ticker: str) -> JSONResponse:
    resp = JSONResponse(status_code=404, content={
        "ticker": (ticker or "").strip().upper(), "bars": [],
        "error": "economic series are served by /api/econ"})
    resp.headers["Cache-Control"] = "no-store"
    return resp


def is_fred_symbol(ticker) -> bool:
    """⭐ (2026-11-30) A FRED identity (`FRED:<ID>`): served by THIS pod from the econ service's published ALFRED
    vintages (`api/services/fred_series.py`), point in time; never the stock bars path, the tier or bars.db."""
    from api.services import fred_series as _fred
    return _fred.is_fred_ticker(ticker)


def _fred_refusal(ticker: str) -> JSONResponse:
    """A door that cannot serve a FRED series (the tier, the sealed history) answers so by name, never an empty 200."""
    resp = JSONResponse(status_code=404, content={
        "ticker": (ticker or "").strip().upper(), "bars": [],
        "error": "FRED series are served by /api/bars/FRED:<ID> on the web pod"})
    resp.headers["Cache-Control"] = "no-store"
    return resp


def _fred_response(ticker, tf, bars):
    """`/api/bars/FRED:<ID>`: the series as UCT knew it on each session (`fred_series.build_bars`)."""
    from api.services import fred_series as _fred
    resp = JSONResponse(content=_fred.build_bars(ticker, tf if isinstance(tf, str) else "D",
                                                 bars if isinstance(bars, int) else 5000))
    resp.headers["Cache-Control"] = "no-cache"
    return resp


def _pair_alias(ticker):
    """⭐⭐ (2026-12-01, lane D1) a formula's Bitcoin read (`CRYPTO:BTCUSD`) is the BTCUSD chart's own bars."""
    try:
        from api import crypto_bars as _cb
        return _cb.pair_alias(ticker)
    except Exception:  # noqa: BLE001 -- unchanged: the ordinary routing decides
        return ticker


def _unserved_read_refusal(ticker) -> "JSONResponse | None":
    """⭐⭐ (2026-12-01, lane D1) A read of the formula vocabulary that is NOT served right now (an exchange breadth series
    whose universe's authority is not serving a verified build: `formula_data_reads_uct.unserved_now`, asked of the
    runtime registry row, the predicate `_is_market_indicator` routes on) answers so BY NAME, never an empty or stale
    200 off the stock path. Any other ticker: None (its own branch serves it)."""
    try:
        from api.services.formula_data_reads_uct import unserved_now
        why = unserved_now(ticker)
    except Exception:  # noqa: BLE001 -- the registry could not be read: the ordinary routing decides
        return None
    if not why:
        return None
    resp = JSONResponse(status_code=409, content={"ticker": (ticker or "").strip().upper(), "bars": [],
                                                  "error": why, "refusal": "data-read:not-served-now"})
    resp.headers["Cache-Control"] = "no-store"
    return resp


def is_universe_symbol(ticker) -> bool:
    """⭐ (2026-11-30, gaps #5 + #8) A sector / industry / theme or volume breadth read (`SECTOR:ETF@AAPL`, `VOL:TRIN`):
    served by THIS pod from the evening's point-in-time record (`api/services/universe_pit.py`); never the tier, never
    a provider, never bars.db under that name."""
    from api.services import universe_pit as _up
    return _up.is_ticker(ticker)


def _universe_response(ticker, tf, bars):
    from api.services import universe_pit as _up
    resp = JSONResponse(content=_up.build_bars(ticker, tf if isinstance(tf, str) else "D",
                                               bars if isinstance(bars, int) else 5000))
    resp.headers["Cache-Control"] = "no-cache"
    return resp


def is_screener_symbol(ticker) -> bool:
    """⭐ (2026-12-01, D3-A) A screener column read on the chart's symbol (`SCR:IV_RANK@AAPL`): served by THIS pod from
    the screener history archive's per-ticker index (`api/services/screener_series.py`), each session's value on the
    NEXT session's bar (when the nightly build made it public); never the tier, never a provider, never bars.db under
    that name."""
    from api.services import screener_series as _ss
    return _ss.is_ticker(ticker)


def _screener_response(ticker, tf, bars):
    from api.services import screener_series as _ss
    resp = JSONResponse(content=_ss.build_bars(ticker, tf if isinstance(tf, str) else "D",
                                               bars if isinstance(bars, int) else 5000))
    resp.headers["Cache-Control"] = "no-cache"
    return resp


#: How long a browser may keep "this is not a bars symbol". The answer is a property of the
#: NAME, so it cannot go stale; an hour bounds any future change of heart.
_THEME_INDEX_REFUSAL_MAX_AGE_S = 3600


def is_theme_index_symbol(ticker) -> bool:
    """Is this a THEME-INDEX identity (`$IDX:<THEME>`, any case)?

    A theme index is a synthetic equal-weight series built from a theme's holdings
    (api/services/theme_index.py) and read through `/api/theme-index/{slug}`. It has no
    rows in bars.db and no provider carries it, so on this lane it could only ever answer
    "warming": measured on production 2026-11-16, one pass through the app's pages made
    123 requests of `/api/bars/$IDX:<theme>`, every one answered 503 `error: warming` with
    `Retry-After: 3` (or an empty 200), and the "warming" answer invites the page to ask
    again. It also kicked a background provider fetch for a symbol that cannot exist.

    A SHAPE TEST, like `is_econ_symbol`: the whole `$IDX:` namespace belongs to theme
    indexes, so an unknown theme is answered the same way."""
    return isinstance(ticker, str) and ticker.strip().upper().startswith("$IDX:")


def _canonical_tf(tf):
    """`api/services/bars_tf.canonical_tf` (aliases mapped, "1m" refused as ambiguous); a non-string tf (an in-process
    caller's Query default) is left to the code below, as before."""
    if not isinstance(tf, str):
        return tf
    from api.services.bars_tf import canonical_tf
    return canonical_tf(tf)


def _unsupported_tf(tf) -> JSONResponse:
    """400 for a tf that names no timeframe (or two, as "1m" does): no fetch, no warming 503 (2026-11-30)."""
    return JSONResponse(status_code=400, headers={"Cache-Control": "no-store"},
                        content={"detail": "unsupported tf", "tf": str(tf)[:16],
                                 "supported": ["1", "5", "15", "30", "60", "D", "W", "M"]})


def _theme_index_refusal(ticker: str, tf: str = "D") -> JSONResponse:
    """200, an empty series, and why: the shape the page already reads as "stop asking"
    (`no_data`), never the retryable "warming". Kept by the member's own browser for an hour
    (`private`: no shared or edge cache), so a warm list that names a theme index costs one
    request, once."""
    resp = _no_data_response((ticker or "").strip(), tf if isinstance(tf, str) else "D", "not_a_bars_symbol")
    resp.headers["Cache-Control"] = "private, max-age=%d" % _THEME_INDEX_REFUSAL_MAX_AGE_S
    return resp


def _breadth_etag(body: bytes) -> str:
    """Strong validator for a Breadth (or breadth-derived indicator) history body: payload hash +
    the authority token."""
    import hashlib as _hl
    try:
        from api.services import breadth_authority as _ba
        tok = _ba.token()
    except Exception:
        tok = "v1"
    return '"b-%s-%s"' % (_hl.sha256(tok.encode()).hexdigest()[:8], _hl.sha256(body).hexdigest()[:32])


def _is_breadth_symbol(ticker: str) -> bool:
    try:
        from api.services import breadth_symbols as _bsym
        return bool(_bsym.is_breadth_symbol(ticker))
    except Exception:
        return False


def _is_market_indicator(ticker: str) -> bool:
    """Is this canonical symbol served by the Market Indicators library?

    ⭐⭐ ONE AUTHORITY, ASKED BY EVERY DOOR IN THIS MODULE. There are three places that
    must agree — the proxy exclusion, `/api/bars`' serve branch and `/api/bars-history`'s
    — and when the answer was inlined at only two of them the third silently served
    `bars: []` from bars.db, which has no market-indicator rows. A 200 carrying nothing
    is indistinguishable from a flat market to a chart, so every member saw a blank
    canvas and no error.

    ⚠️ DEFENSIVE BY DESIGN. If the registry cannot be imported the answer is "no", which
    routes the symbol down the ordinary path rather than failing the request.
    """
    try:
        from api.services.market_indicators import registry as _mireg
        return _mireg.is_market_indicator(ticker)
    except Exception:
        return False


def _is_pine_seed(ticker: str) -> bool:
    """Is this a registered Pine Seeds series (`SEED_<SOURCE>:<SYMBOL>`)?

    ⭐ THE SAME DOORS AS `_is_market_indicator`, AND FOR THE SAME REASON: the bars proxy,
    the history proxy, `/api/bars`' serve branch and `/api/bars-history` must all agree. A seed has
    no rows in bars.db, so a door that forgot it would serve a valid, cacheable empty 200.
    Served from the web pod's `pine_seed_store` (docs/pine/RS-RATING-TRANSFER.md, L6).
    """
    try:
        from api.services import pine_seed_store as _seeds
        return _seeds.is_seed_symbol(ticker)
    except Exception:
        return False


# ── ⭐⭐ THE SERVE FAMILIES OF /api/bars/{ticker} (2026-12-09, review of #4354) ─────────────────────────────────────────
# ONE table of which source answers a name, in the route's own order, and the route DISPATCHES ON IT (`get_bars`,
# `_local_serve` -> `_serve_bars_impl`). Every other reader asks `serve_family` instead of restating it: the device seed's
# lists (`_intraday_branch`) and stream-ingest's no-trade watermark (`ingest_runtime._wm_vendor_carries`: a stamp only for
# a name whose family is PROVIDER, the vendor's own path). A new family added here is refused by the watermark with no
# other edit (tests/test_bars_serve_family.py moves the source to prove it).
#   _FAMILIES_BEFORE_PAIR_ALIAS  get_bars' refusals by name, read before `_pair_alias` renames CRYPTO:BTCUSD
#   _ROUTE_FAMILIES              the rest of get_bars' own branches, before the tier proxy
#   _LOCAL_FAMILIES              `_serve_bars_impl`'s locally served families, then the routed cash indexes, then the
#                                provider path's own non-vendor sources (bars_fetch: the yfinance-only indexes, the
#                                yfinance overrides). Anything else: PROVIDER.
PROVIDER = "provider"


def _fam_unserved(t) -> bool:
    return _unserved_read_refusal(t) is not None


def _fam_member(t) -> bool:
    from api.services import member_series as _member_series
    return _member_series.is_member_ticker(t)


def _fam_breadth_published(t) -> bool:
    from api.services import breadth_published as _bpub
    return _bpub.serves(t)


def _fam_crypto_pair(t) -> bool:
    from api import crypto_bars as _cb
    return _cb.is_pair(t)


def _fam_breadth(t) -> bool:
    from api.services import breadth_symbols as _breadth_syms
    return bool(_breadth_syms.is_breadth_symbol(t))


def _fam_delisted(t) -> bool:
    # (a dead record for a symbol that trades again is no record: bars_fetch.delisted_serve_record, the ONE rule)
    return _bars_fetch.delisted_serve_record(t) is not None


_FAMILIES_BEFORE_PAIR_ALIAS = [("econ", lambda t: is_econ_symbol(t)), ("unserved", _fam_unserved)]
_ROUTE_FAMILIES = [
    ("theme_index", lambda t: is_theme_index_symbol(t)),
    ("fred", lambda t: is_fred_symbol(t)),
    ("universe", lambda t: is_universe_symbol(t)),
    ("screener", lambda t: is_screener_symbol(t)),
    ("member", _fam_member),
    ("breadth_published", _fam_breadth_published),   # the route serves it here only for a `pit=1` read
    ("crypto", _fam_crypto_pair),                    # ...and here only for a caller the switch admits
]
_LOCAL_FAMILIES = [
    ("breadth", _fam_breadth),
    ("market_indicator", lambda t: _is_market_indicator(t)),
    ("pine_seed", lambda t: _is_pine_seed(t)),
    ("delisted", _fam_delisted),
    ("index", lambda t: is_index(t)),
    ("yf_only", lambda t: _bars_fetch._is_yf_only_symbol(str(t).upper())),
    ("yf_override", lambda t: str(t).upper() in _bars_fetch._YF_TICKERS),
]


def _first_family(table, t):
    for name, pred in table:
        if pred(t):
            return name
    return None


def serve_family(ticker: str, *, local: bool = True) -> tuple:
    """`(family, served_as)`: which source `/api/bars/{ticker}` answers `ticker` from, and the name it serves it as
    (after `index_alias` and `_pair_alias`). `local=False` stops after the route's own branches (`get_bars`, which
    hands everything else to the tier or `serve_bars`): ("local", t). Else PROVIDER for the vendor's own path."""
    t = index_alias(ticker)
    fam = _first_family(_FAMILIES_BEFORE_PAIR_ALIAS, t)
    if fam is not None:
        return fam, t
    t = _pair_alias(t)
    fam = _first_family(_ROUTE_FAMILIES, t)
    if fam is not None:
        return fam, t
    if not local:
        return "local", t
    return (_first_family(_LOCAL_FAMILIES, t) or PROVIDER), t


def web_store_payload(family: str, ticker: str, tf: str, bars: int, since=None, to=None) -> dict | None:
    """The `/api/bars` payload of a family this pod computes from its own stores (breadth, breadth as published, a market
    indicator, a Pine seed), or None for any other. ONE producer per family, read by the serve path (`_serve_bars_impl`) and by
    `held_series` (the door's self-check), so a check can never read another series than the chart draws."""
    if family == "breadth_published":
        from api.services import breadth_published as _bpub
        return _bpub.build_bars(ticker, tf, bars)
    if family == "breadth":
        from api.services import breadth_symbols as _breadth_syms
        return _breadth_syms.build_breadth_bars(ticker, tf, bars, since=since, to=to or None)
    if family == "market_indicator":
        from api.services.market_indicators import series as _mseries
        return _mseries.build_bars(ticker, tf, bars)
    if family == "pine_seed":
        from api.services import pine_seed_store as _seeds
        return _seeds.build_bars(ticker, tf, bars)
    return None


def formula_read_payload(family: str, ticker: str, tf: str, bars: int) -> dict | None:
    """⭐⭐ (2026-12-27) The WHOLE `/api/bars` answer (rows and the `freshness` block) for a market-wide series a formula
    or a script reads, from the producer this route serves the chart from: `web_store_payload`'s families, an economic
    series (`/api/econ/bars`) and a FRED identity (`/api/bars/FRED:`). ONE dispatch, read by the door's self-check
    (`held_series`) and by alerts, scans and backtests (`ast_data_supply.bars_payload`), so those lanes read the series
    the chart draws (one exception, named there: `UCT_BREADTH_AS_PUBLISHED`). `family` is `serve_family`'s name for the read (a UCT breadth series is
    `breadth_published`: the series as UCT published it, which is what the chart asks with `pit=1`). None for a family
    that is not such a series (a stock, an index, a member's own data)."""
    got = web_store_payload(family, ticker, tf, bars)
    if got is not None:
        return got
    if family == "econ" and tf == "D":
        from api.services.econ import formula_bars as _econ_bars
        return _econ_bars.build_bars(ticker, tf, bars)
    if family == "fred" and tf == "D":
        from api.services import fred_series as _fred
        return _fred.build_bars(ticker, tf, bars)
    return None


def held_series(ticker: str, tf: str, bars: int) -> list | None:
    """(2026-12-12) The bars the chart would be served for another symbol, from what this server already HOLDS: the same
    routing (`serve_family`: `CBOE:VIX` is the index `VIX`, `NYSE:NETHL` the breadth record) and the same producers as
    `/api/bars/{ticker}`, with no vendor call and no cold build. None when it is not held, or is a family this does not
    read: the caller has NOT read it and says so, never "no data". ⚰️ The door's self-check asked the stock bar store
    for the name as written, so every build reading an index or a breadth series went unchecked."""
    fam, name = serve_family(ticker)
    if fam == "unserved":
        return None
    if fam == "index":
        from api import index_bars as _index_bars
        return _index_bars.held_index_bars(name, tf, bars)
    # ⭐ an indicator's read of a breadth series is the series AS PUBLISHED (`secondaryBars.js` asks `pit=1`), which is what
    # `serve_family` names it; the UCT ones are read off the collector's record, another universe's off its built series
    if fam in ("breadth", "breadth_published"):
        from api.services import breadth_symbols as _breadth_syms
        if not (fam == "breadth_published" and name.upper() in _breadth_syms.SYMBOLS) and not _breadth_syms.series_held(name):
            return None                              # a cold build takes seconds: not on a member's check
    if fam in ("breadth", "breadth_published", "market_indicator", "pine_seed"):
        return (web_store_payload(fam, name, tf, bars) or {}).get("bars") or None
    # ⭐ (2026-12-20, headline HL1220 breadth-D001: `data: ['ECON:UST10Y2Y', 'FRED:DFF']` was never checked) an economic
    # series a formula or script reads, from the SAME producers its own doors serve (`/api/econ/bars`, `/api/bars/FRED:`):
    # stored vintages, placed by release, no agency call
    if fam in ("econ", "fred") and tf == "D":
        return (formula_read_payload(fam, name, tf, bars) or {}).get("bars") or None
    if fam == PROVIDER:
        from api.services import local_bars
        return local_bars.read_bars(name, tf, bars) or None
    return None


def _local_serve(ticker: str):
    """`(is_breadth, is_market_indicator, is_pine_seed, delisted_record)`: which locally-served family
    `_serve_bars_impl` answers `ticker` from, in its order: `_LOCAL_FAMILIES` (breadth, then market indicator, then
    Pine seed, then a registered dead entity). The serve branch reads it, and so does `delisted_intraday_symbols`."""
    fam = _first_family(_LOCAL_FAMILIES[:4], ticker)
    return (fam == "breadth", fam == "market_indicator", fam == "pine_seed",
            _bars_fetch.delisted_serve_record(ticker) if fam == "delisted" else None)


def _intraday_branch(ticker: str):
    """Which branch of `/api/bars/{ticker}` an intraday ask of a plain `ticker` reaches: "delisted" (the dead-entity
    branch, `bars_fetch._get_delisted_bars_response`), "provider" (the live stock path, `_get_bars_inner`: the store,
    then the cold provider fetch), or None (any other branch, or any doubt). Every door `get_bars` and `serve_bars`
    pass a plain ticker through before `_serve_bars_impl` says no to it (renamed by an alias, or answered by another
    family), then `_local_serve` in its order, then the routed cash indexes (`is_index`), as `_serve_bars_impl` reads
    them. ONE copy of that order for the device seed's lists (`delisted_intraday_symbols`,
    `no_provider_data_intraday_symbols`). ⛔ Any doubt (a door that throws): None, nothing is listed."""
    try:
        fam, t = serve_family(ticker)                 # the route's own table, never a copy of its order
        if t != ticker:
            return None
        # the provider path also answers the yfinance-only indexes and overrides (bars_fetch, inside `_get_bars_inner`)
        return {"delisted": "delisted", PROVIDER: "provider", "yf_only": "provider", "yf_override": "provider"}.get(fam)
    except Exception:  # noqa: BLE001 - fail closed
        return None


def _answers_delisted_intraday(ticker: str) -> bool:
    """Does `/api/bars/{ticker}` at an intraday timeframe reach the delisted branch and answer its no-data
    (`bars_fetch._get_delisted_bars_response`: `reason` = `delisted_registry.NO_DATA_REASON`)? `_intraday_branch`.
    ⛔ Any doubt: False, the symbol is not listed and the chart asks the server as before."""
    return _intraday_branch(ticker) == "delisted"


def delisted_intraday_symbols(exclude=()) -> list:
    """(2026-12-08) The symbols every intraday ask of answers the delisted no-data, sorted: every symbol the
    registry resolves (`delisted_registry.resolvable`) that `_answers_delisted_intraday`, less `exclude` (the
    nightly seed passes its universe: every ACTIVE symbol it knows, so a registry record for a symbol that
    trades again is never listed). The device seed's `absent` list carries them (ffseed.build)."""
    from api.services import delisted_registry as _dr
    ex = {str(s).strip().upper() for s in exclude if s}
    return [s for s in _dr.resolvable() if s not in ex and _answers_delisted_intraday(s)]


def delisted_intraday_among(symbols) -> list:
    """(2026-12-09) Of `symbols`, the ones every intraday ask of answers the delisted no-data (the same rule as
    `delisted_intraday_symbols`: the registry resolves it AND `_answers_delisted_intraday`), sorted. The nightly seed
    packs none of them at an intraday timeframe (ffseed.build): a device must never draw bars where the server answers
    "delisted". Only the symbols the registry resolves are judged, so a universe of ~13k costs a set lookup each."""
    from api.services import delisted_registry as _dr
    dead = set(_dr.resolvable())
    want = {str(s).strip().upper() for s in symbols if s} & dead
    return sorted(s for s in want if _answers_delisted_intraday(s))


#: (2026-12-08) The timeframes the device's no-data claim covers (ffseed.GATED_TFS), and every timeframe the store
#: keys: a stored row at ANY of them is evidence the provider chain carries the symbol, so it is never listed.
_NPD_CLAIM_TFS = ("5", "15", "30", "60")
_STORE_TFS = ("1", "5", "15", "30", "60", "D", "W", "M")


def _spellings(ticker: str) -> set:
    """Every spelling of `ticker` a chart may ask the store under: as given (upper case), and the class-share dot and
    hyphen forms (the store keys the hyphen, Massive the dot, a member may type either)."""
    t = str(ticker or "").strip().upper()
    return {s for s in (t, t.replace(".", "-"), t.replace("-", ".")) if s}


def _store_holds_any(ticker: str):
    """True when the store holds a row of `ticker`, in any of its spellings, at any timeframe, False when it holds none,
    None when it cannot be read (doubt). The row is what `_get_bars_inner` answers before any provider is asked."""
    try:
        return any(_bars_fetch._sqlite.get_last_ts(s, tf) is not None for s in _spellings(ticker) for tf in _STORE_TFS)
    except Exception:  # noqa: BLE001
        return None


def no_provider_data_intraday_symbols(candidates, exclude=(), *, seed: str = "", sample: int = 16, min_clean: int = 8,
                                      verdict=None, bars: int = 300):
    """(2026-12-08) The symbols every intraday ask (5 / 15 / 30 / 60) of answers `reason: "no_provider_data"`, sorted,
    or None (no verdict: nothing is listed). The device seed's `absent.reasons.no_provider_data` (ffseed.build).

    WHAT THE SERVER DOES. `no_provider_data` is not a table: the live stock path (`_intraday_branch` "provider") finds
    nothing stored, runs the cold provider fetch (Massive, then FMP, then yfinance, `bars_fetch._fetch_intraday`), and
    when that came back empty with no provider fault (`bars_fetch.cold_fetch_finds_none`, the condition on which
    `_do_cold_fetch` negative-caches), this router answers the no-data with that reason (`_serve_bars_impl`). For
    most symbols it is a fact about one fetch (a thin name whose bars are stale today may trade tomorrow: WRBPF answered
    it at 60m with 5m rows held), so this lists only `candidates` the caller knows to be STRUCTURALLY outside the stock
    providers (ffseed passes the index names of tonight's whole reference, `ticker_search_index.fresh_reference`: a
    member can type them, and this path asks the stock providers for a bare index name) and, of those, only symbols:
      - not in `exclude` under any spelling (`_spellings`; ffseed passes its universe and packs and every name tonight's
        reference lists in another market, active or delisted: an index name that is also a security, COMP, BFLY, DJT,
        is the security's);
      - an intraday ask of which reaches the live stock path (`_intraday_branch`: no alias, family, dead record or
        routed cash index answers it first);
      - the store holds no row of, under any spelling, at any timeframe (`_store_holds_any`; any doubt: not listed).
    ⛔ AND THE NIGHT'S PROOF, by the server's own verdict: a sample of `sample` of them (chosen by `seed`, a new one each
    night) is asked `cold_fetch_finds_none` at each of 5 / 15 / 30 / 60. ONE that finds rows at any timeframe withholds
    the WHOLE list (the premise that the stock providers hold nothing for such a name is false tonight); fewer than
    `min_clean` answered "none" at every timeframe (faults, no providers): no verdict, nothing listed."""
    import hashlib
    from api.services.ticker_search_index import reference_symbol
    # ONE spelling on both sides before comparing (reference_symbol: upper case, no market prefix, the hyphen form)
    ex = {reference_symbol(s) for s in exclude if s}
    verdict = verdict or _bars_fetch.cold_fetch_finds_none
    listed = sorted({reference_symbol(s) for s in candidates if s} - {""} - ex)
    listed = [s for s in listed if _intraday_branch(s) == "provider" and _store_holds_any(s) is False]
    if not listed:
        return []
    order = sorted(listed, key=lambda s: hashlib.sha1(f"{seed}:{s}".encode()).hexdigest())
    clean = 0
    for s in order[:max(0, int(sample))]:
        got = []
        for tf in _NPD_CLAIM_TFS:
            try:
                v = verdict(s, tf, bars)
            except Exception:  # noqa: BLE001 - no verdict for this one
                v = None
            if v is False:
                _bars_log.warning("[bars] no_provider_data list withheld: %s tf=%s has provider rows", s, tf)
                return None
            got.append(v)
        clean += all(v is True for v in got)
    if clean < min_clean:
        _bars_log.warning("[bars] no_provider_data list withheld: %d of %d proved (need %d)", clean, sample, min_clean)
        return None
    return listed


def _is_breadth_derived_indicator(ticker: str) -> bool:
    """A published market indicator whose history is COMPUTED FROM canonical breadth
    (`SRC_BREADTH_DERIVED`: US:MCO/MCS/AD/ZBT today), so its content follows the breadth
    authority exactly like a breadth series does. The registry's own source classification
    answers it; every other market indicator (surveys, Cboe, COT, ...) is untouched.
    """
    try:
        from api.services.market_indicators import registry as _mireg
        s = _mireg.resolve(ticker)
        return s is not None and s.source_type == _mireg.SRC_BREADTH_DERIVED
    except Exception:
        return False


#: Seconds a member's chart waits before asking again when the tier is unreachable (a deploy swap is seconds).
TIER_DOWN_RETRY_AFTER_S = 2


def _tier_down_cold_tail(ticker: str, tf: str, to: str):
    """The warming 503 for an INTRADAY read whose tier proxy just failed and whose LOCAL tail is cold-stale
    (missing a whole session, `bars_fetch._is_cold_stale_intraday`), else None (serve locally as before).

    ⛔⛔ MEASURED ON PRODUCTION 2026-11-20, 16:52:49Z. A bars-api deploy swap left the tier unreachable; the edge
    hedged a signed-in read to web after 1.2 s; web re-proxied it to the same tier, waited out the 2.0 s connect
    timeout (`_proxy_bars_to_tier`), and served its LOCAL store. Nothing heals that store while every read is
    proxied (`BARS_PROXY_PCT=100`), so RDDT 5m came back with a 13:50 ET tail from the day before, 22 hours old,
    as a 200 that looked current. A deliberate warming 503 instead: the client keeps the rows it holds and asks
    again after `TIER_DOWN_RETRY_AFTER_S`, by which time the tier is back.
    ⚠️ Scope: intraday reads only, and not a replay (`to`) or an index (its store is not bars.db). A daily read
    keeps the local fallback (its own catch-up rules apply). A tail that is merely behind within today's session
    still falls back locally: answering 503 for every chart during a longer outage would trade a slightly old
    chart for none. A tail we cannot read is served as before (abstain)."""
    if to or tf not in _INTRADAY_TFS or is_index(ticker):
        return None
    try:
        last_ts = _bars_fetch._sqlite.get_last_ts(ticker.upper(), tf)
        if last_ts is None or not _bars_fetch._is_cold_stale_intraday(tf, last_ts):
            return None
    except Exception:  # noqa: BLE001 - abstain: the local serve decides as it always has
        return None
    resp = JSONResponse(status_code=503, content={
        "ticker": ticker.upper(), "tf": tf, "bars": [], "warming": True, "error": "tier_unreachable"})
    resp.headers["Retry-After"] = str(TIER_DOWN_RETRY_AFTER_S)
    resp.headers["X-Bars-Shed"] = "tier-unreachable"
    resp.headers["Cache-Control"] = "no-store, must-revalidate"
    return resp


def _served_here(ticker: str) -> bool:
    """True when every `/api/bars` read of `ticker` is answered from THIS pod's store; below 100% some still are.
    Other modules ask it through `api/services/bars_routed.py::read_here`."""
    try:
        if not os.environ.get("BARS_ORIGIN_URL", "").strip():
            return True
        if float(os.environ.get("BARS_PROXY_PCT", "0")) < 100:
            return True
        return not _bars_proxy_should_route(ticker, 0)
    except Exception:  # noqa: BLE001 - unsure is "here", as before there was a tier
        return True


def _bars_proxy_should_route(ticker: str, warm: int) -> bool:
    """Canary gate for the hot-path proxy. Routes a real read to the tier ONLY when
    BARS_PROXY_ENABLED=1 AND a per-request draw falls under BARS_PROXY_PCT (0-100).
    Fully dark at pct=0 (the default) — the code ships inert. warm=1 (background
    web-db warms) ALWAYS stays local: low-stakes + keeps the tier's load = real reads.
    Env-tunable → ramp (0→5→25→100) and rollback with NO code deploy.

    ⛔ BREADTH pseudo-tickers (UCTA50/UCTNH/MMTW…) ALWAYS stay local: they are served
    from the web pod's `breadth_snapshots` table, which the bars-serving tier does NOT
    have (it holds only bars.db / OHLCV) — proxying them returns an empty chart. This
    is the SAME `is_breadth_symbol` authority serve_bars uses to route them, so the
    exclusion can never drift from the routing. (Indices DO serve correctly from the
    tier — bars-api has the index path — so only breadth is excluded.)"""
    if warm:
        return False
    try:
        from api.services import breadth_symbols as _bsym
        if _bsym.is_breadth_symbol(ticker):
            return False
    except Exception:
        pass
    # ⛔ MARKET INDICATORS ALSO STAY LOCAL, for exactly the reason breadth does: they
    # are served from web-pod stores (`naaim_series.db`, `cboe_indices.db`, and a
    # derivation over `breadth_daily_ohlc`) that the bars-serving tier does not have.
    # Proxying one returns an empty chart. Same authority `serve_bars` routes on, so
    # the exclusion cannot drift from the routing.
    if _is_market_indicator(ticker):
        return False
    # A Pine seed is served from the web pod's `pine_seed_store`, like the above.
    if _is_pine_seed(ticker):
        return False
    # A currency pair (BTCUSD) is the web pod's too: the tier answers one with 501 "ask
    # web" (`bars_api_main._pair_handed_to_web`), so proxying it could only fail and fall
    # back here. Whatever `CRYPTO_BARS_ENABLED` says.
    try:
        from api import crypto_bars as _crypto_bars
        if _crypto_bars.is_pair(ticker):
            return False
    except Exception:
        pass
    if os.environ.get("BARS_PROXY_ENABLED", "0") != "1":
        return False
    try:
        pct = float(os.environ.get("BARS_PROXY_PCT", "0"))
    except (TypeError, ValueError):
        return False
    if pct <= 0:
        return False
    if pct >= 100:
        return True
    import random
    return (random.random() * 100.0) < pct


@router.get("/api/bars-today-pack")
def get_today_pack(_access: dict = Depends(require_bars_access)):
    """Today's developing daily bar for the WHOLE market, in one small payload.

    ⚠️ A SIBLING PATH, NOT `/api/bars/today-pack`, AND THAT IS NOT COSMETIC. FastAPI
    matches in declaration order and `/api/bars/{ticker}` is declared right below —
    a nested path would be captured as `ticker="today-pack"` and served as a symbol
    lookup. `/api/bars-history/` already sets this precedent.

    Edge-cacheable: every browser wants the same object, and it changes on a ~20s
    clock, so Cloudflare absorbs the fan-out and the origin builds it once per
    window. `no-store` would put 200+ members' polling straight onto the pod.
    """
    try:
        from api.services import todaypack
        pack = todaypack.build_today_pack()
    except Exception:
        _bars_log.exception("[bars] today-pack build failed")
        pack = {"d": "", "n": 0, "bars": {}}
    out = JSONResponse(content=pack)
    # A pack with no open session is EMPTY and cheap; don't cache it long enough to
    # survive the open (the first post-open request must get real bars).
    out.headers["Cache-Control"] = ("public, max-age=20, stale-while-revalidate=40"
                                    if pack.get("bars") else "public, max-age=10")
    return out


# ⛔ (2026-11-25, scale and reliability) /api/bars NEVER HOLDS THE DEFAULT POOL, AND WARMS NEVER TAKE THE INTERACTIVE
# SHARE. The route's thread hops (the sync `require_bars_access` dependency and the sync serve) went through anyio's
# DEFAULT limiter, shared by EVERY sync route on the pod (auth, notebook, screener...; 64 tokens on the web, `main.py`
# sets `total_tokens`). A flood of chart warms, each waiting on a provider fetch, could hold all of it, and an
# interactive chart ask and any unrelated route queued behind it (#2741 measured the same queue on /api/bars-history).
# Now the route has its own limiters, one set per event loop, three lanes:
#   * interactive serves (BARS_THREADS);
#   * warms (`warm=1`, BARS_WARM_THREADS): a warm's gate hop and its serve wait only behind warms;
#   * the QUICK lane (BARS_QUICK_THREADS): an interactive ask's gate hop and the tier-down shed check
#     (`_tier_down_cold_tail`), cheap reads that never wait behind a serve (review of #2752, MEDIUM-1: with the tier
#     down every ask serves locally, the interactive lane fills with provider fetches, and the fast shed that exists
#     for exactly that moment queued behind them).
# ⛔ (review of #2752, HIGH-1) THE WARM LANE IS WIDER THAN THE WARM-SERVE SLOTS (`bars_fetch._WARM_SERVE_MAX`), never
# equal. The serve's warm path takes a slot without blocking and, when every slot is held, serves a cheap cache hit or
# sheds a fast 503 the client retries. With the lane equal to the slots, the warms holding the slots held every warm
# thread too: the cache-hit and shed branches could never run, and the 7th warm (the instant list warm at the open
# included) queued behind six provider fetches. Derived from the slots, so the two cannot drift back together.
# This tier only: bars-api serves `serve_bars_http` from its own route on its own pool (see the PR's deploy note).
# Server-Timing carries the wait (`bars-wait`, ms: the gate's hop plus the serve's). Rail: tests/test_bars_own_pool.py.
BARS_THREADS = max(2, int(os.environ.get("BARS_THREADS", "24") or 24))
BARS_WARM_THREADS = max(_bars_fetch._WARM_SERVE_MAX + 1, min(BARS_THREADS - 1, int(
    os.environ.get("BARS_WARM_THREADS", "") or (_bars_fetch._WARM_SERVE_MAX + 4))))
BARS_QUICK_THREADS = max(1, int(os.environ.get("BARS_QUICK_THREADS", "8") or 8))
QUICK = "quick"
_bars_limiters = __import__("weakref").WeakKeyDictionary()


def _bars_limiter(lane):
    """This route's own limiter for a lane (one set per event loop): QUICK, a warm (truthy) or an interactive ask."""
    import asyncio as _asyncio
    import anyio as _anyio
    loop = _asyncio.get_running_loop()
    lanes = _bars_limiters.get(loop)
    if lanes is None:
        lanes = _bars_limiters[loop] = (_anyio.CapacityLimiter(BARS_THREADS), _anyio.CapacityLimiter(BARS_WARM_THREADS),
                                        _anyio.CapacityLimiter(BARS_QUICK_THREADS))
    return lanes[2] if lane == QUICK else (lanes[1] if lane else lanes[0])


async def _bars_thread(lane, fn, *args, _lane_token_held=False, **kwargs):
    """`fn(*args, **kwargs)` on the route's own limiter for `lane`: (its result, the ms it waited for a thread).
    `_lane_token_held`: the caller already holds a token of `lane` (`_take_lane_token`) and releases it itself, so the
    thread runs on a private one-token limiter instead of queueing on the lane a second time."""
    import anyio as _anyio
    t0 = _time.perf_counter()
    waited = [0.0]

    def run():
        waited[0] = (_time.perf_counter() - t0) * 1000.0
        return fn(*args, **kwargs)
    limiter = _anyio.CapacityLimiter(1) if _lane_token_held else _bars_limiter(lane)
    out = await _anyio.to_thread.run_sync(run, limiter=limiter)
    return out, waited[0]


def _is_warm_request(request) -> bool:
    try:
        return (request.query_params.get("warm") or "") == "1"
    except Exception:
        return False


def _bars_gate_limiter(request):
    """The gate's hop: a warm's on the warm lane (it waits only behind warms), an interactive ask's on the QUICK lane
    (never behind a serve)."""
    return _bars_limiter(True if _is_warm_request(request) else QUICK)


def _note_gate_wait(request, ms: float):
    request.state.bars_wait_ms = ms           # read by get_bars for Server-Timing `bars-wait`


# `require_bars_access` on /api/bars' own lanes. Built by `bars_auth.require_bars_access_on`, never by hand: the factory
# calls the gate itself in a thread on the lane it is given, and the auth auditors recognise its products by identity.
require_bars_access_bars = require_bars_access_on(_bars_gate_limiter, "require_bars_access_bars", on_wait=_note_gate_wait)


def _stamp_bars_wait(resp, ms: float):
    """Add `bars-wait;dur=<ms>` to the response's Server-Timing (the thread waits this request paid)."""
    try:
        entry = f"bars-wait;dur={ms:.1f}"
        st = resp.headers.get("server-timing")
        resp.headers["server-timing"] = f"{st}, {entry}" if st else entry
    except Exception:
        pass
    return resp


# ⛔⛔ (2026-12-22, production incident 16:45-16:54Z) WEB SHEDS AN EDGE-FALLBACK READ IT CANNOT START AT ONCE.
# A bars-api restart sent the edge's fallback / hedge / breaker reads (`x-bars-edge-fallback: 1`) to web, which served
# each one locally on the interactive lane: cold provider fetches and write-lock waits. EDGE_FALLBACK_BUDGET_S starts
# only when the serve thread starts, so the reads queued for a lane token without bound (answers at 11-48 s), loop lag
# reached 6-8 s, uvicorn killed 3 of 4 workers and the container restarted. Now, when the lane this read would serve
# on has no free token (or anything already waits for one), web answers at once, before any thread work is queued:
# 503 + Retry-After + `X-Bars-Shed: web-busy` + no-store. The edge treats a web 5xx as web failing (breaker mode goes
# straight to bars-api; otherwise the browser gets the 503), and the chart holds its rows and asks again
# (barStore/network.js: a 503 that is not `warming` is a shed, retried after Retry-After). The body says NOT
# `warming` on purpose: a `warming` 503 is an answer the chart shows and gives up on.
# ⚠️ The signal is THIS route's own lane limiter (`_bars_limiter`, the one `_bars_thread` queues on), not the default
# anyio pool: the default pool never runs a bars serve.
# ⛔ (review of #5988 MED-2) THE TOKEN IS TAKEN, NOT CHECKED. A check followed by `to_thread.run_sync`'s own acquire is
# not atomic: anyio checkpoints (a sleep(0)) BEFORE it acquires, so every fallback that reached the check in one loop
# iteration passed against the same free tokens and the surplus then QUEUED (largest exactly when the loop lags). Now
# the read takes its lane token synchronously (`_take_lane_token`, `acquire_on_behalf_of_nowait`: no token, or anyone
# already waiting -> WouldBlock -> shed), serves on it (`_bars_thread(..., _lane_token_held=True)`) and releases it in
# `finally`. A fallback read either holds a token or is shed; it never waits for one.
# ⚠️ Only an edge fallback is shed: a direct web read, the desktop app, same-origin dev and in-process callers
# (`request` None or unmarked) serve exactly as before. Kill switch: BARS_WEB_SHED_EDGE_FALLBACK=0.
# Rail: tests/test_bars_web_shed_edge_fallback.py.
WEB_BUSY_RETRY_AFTER_S = 2
_SHED_LOG_EVERY_S = 60.0
_shed_lock = _threading.Lock()
_shed_tally = {"busy": 0, "gone": 0, "since": 0.0}


def _web_shed_enabled() -> bool:
    """Kill switch: BARS_WEB_SHED_EDGE_FALLBACK = 0 / false / off / no (any case) turns the shed off; unset = on."""
    return (os.environ.get("BARS_WEB_SHED_EDGE_FALLBACK", "1") or "1").strip().lower() not in ("0", "false", "off", "no")


_LANE_WOULD_QUEUE = None        # `_take_lane_token`: no free token now (shed)
_LANE_ABSTAIN = False           # `_take_lane_token`: the limiter could not be read (serve as before, on the lane's queue)


def _take_lane_token(lane):
    """One token of `lane`'s limiter, taken in THIS tick with no await: `(limiter, borrower)`, which the caller MUST
    release (`limiter.release_on_behalf_of(borrower)`, in a `finally`). `_LANE_WOULD_QUEUE` (None) when a serve would
    queue (no free token, or someone already waits for one); `_LANE_ABSTAIN` (False) on any other error."""
    import anyio as _anyio
    try:
        lim = _bars_limiter(lane)
        borrower = object()
        lim.acquire_on_behalf_of_nowait(borrower)
        return lim, borrower
    except _anyio.WouldBlock:
        return _LANE_WOULD_QUEUE
    except Exception:  # noqa: BLE001 - abstain
        return _LANE_ABSTAIN


def _note_shed(kind: str, lane) -> None:
    """Count a shed; at most one log line per _SHED_LOG_EVERY_S, carrying the counts since the previous line."""
    now = _time.monotonic()
    with _shed_lock:
        _shed_tally[kind] += 1
        if _shed_tally["since"] and now - _shed_tally["since"] < _SHED_LOG_EVERY_S:
            return
        busy, gone, since = _shed_tally["busy"], _shed_tally["gone"], _shed_tally["since"]
        _shed_tally.update(busy=0, gone=0, since=now)
    try:
        st = _bars_limiter(lane).statistics()
        lane_s = f"{st.borrowed_tokens}/{st.total_tokens} waiting={st.tasks_waiting}"
    except Exception:  # noqa: BLE001
        lane_s = "?"
    window = f"{now - since:.0f}s" if since else "first"
    _bars_log.warning("[bars-shed] web-busy=%d client-gone=%d edge-fallback reads shed (window %s; %s lane %s)",
                      busy, gone, window, "warm" if lane else "interactive", lane_s)


def _web_busy_response(ticker: str, tf: str):
    """The cheap shed answer (no DB, no IO): never stored by the edge or a browser."""
    resp = JSONResponse(status_code=503, content={"ticker": ticker.upper(), "tf": tf, "bars": [], "error": "web_busy"})
    resp.headers["Retry-After"] = str(WEB_BUSY_RETRY_AFTER_S)
    resp.headers["X-Bars-Shed"] = "web-busy"
    resp.headers["Cache-Control"] = "no-store"
    return resp


async def _edge_fallback_gone(request) -> bool:
    """True when the edge already dropped this read (it took the tier's answer and aborted web: a 499 on web's log),
    so the serve is skipped. Non-blocking (Starlette peeks at `receive`); abstains on anything it cannot read."""
    try:
        check = getattr(request, "is_disconnected", None)
        return bool(check is not None and await check())
    except Exception:  # noqa: BLE001 - abstain
        return False


def _member_series_response(user_id, ticker, tf, bars):
    """`/api/bars/MY:<NAME>` for the member `user_id` (H1): private, so never stored by a browser or the edge."""
    from api.services import member_series as _member_series
    resp = JSONResponse(content=_member_series.build_bars(user_id, ticker, tf if isinstance(tf, str) else "D",
                                                          bars if isinstance(bars, int) else 200))
    resp.headers["Cache-Control"] = "no-store, private"
    return resp


def _breadth_published_response(ticker, tf, bars):
    """`/api/bars/<UCT symbol>?pit=1`: the series as UCT published it (`breadth_published.build_bars`)."""
    resp = JSONResponse(content=web_store_payload("breadth_published", ticker, tf if isinstance(tf, str) else "D",
                                                  bars if isinstance(bars, int) else 200))
    resp.headers["Cache-Control"] = "no-cache"
    return resp


async def _coin_on_follower(request, _access, ticker, tf, bars, since, to):
    """The follower's `/api/bars/{coin}`: the leader's answer from the same prices and files, else the hand-off marker."""
    from api.routers import crypto as _crypto
    from api.services import crypto_mirror, web_follower_proxy

    def _answer():
        if not crypto_mirror.bars_ok(ticker, tf, to, bars):
            return web_follower_proxy.hand_off_response()
        return _crypto.pair_bars_response(ticker, tf, bars, since, to)
    if not _crypto.serves(ticker, _access):
        return web_follower_proxy.hand_off_response()
    _resp, _ms = await _bars_thread(False, _answer)
    return _stamp_bars_wait(_resp, float(getattr(getattr(request, "state", None), "bars_wait_ms", 0.0) or 0.0) + _ms)


@router.get("/api/bars/{ticker}")
async def get_bars(
    ticker: str,
    _access: dict = Depends(require_bars_access_bars),
    tf: str = Query(default="D", description="Timeframe: 1, 5, 15, 30, 60, D, W, M"),
    bars: int = Query(default=200, ge=1, le=60000, description="Max bars to return"),
    since: str = Query(default="", description="Return only bars with t > since (browser delta sync)"),
    to: str = Query(default="", description="Return bars ending at this date (YYYY-MM-DD) — replay pre-cutoff window"),
    warm: int = Query(default=0, description="1 = best-effort background warm (skips the provider fetch when the pod is busy, so it can't starve a real chart request)"),
    session: str = Query(default="", description="Chart session: 'rth' | 'eth' (intraday only). eth on tf=60 serves TradingView's extended 60m grid (clock hours); tail_status is judged against this session. Absent = legacy behaviour."),
    pit: int = Query(default=0, description="1 = a UCT breadth series as UCT PUBLISHED it, each session's value from that session (a formula's read): never a reconstructed or rebuilt value"),
    rth_rows: int = Query(default=0, ge=0, le=60000, description="A regular-hours intraday first read: the stored rows back to this many regular-session rows, when the store holds them (api/services/bars_rth_window.py); else `bars` as asked"),
    request: Request = None,
):
    """HTTP route → the dedicated bars-serving tier (Path B Phase 2) or the local
    `serve_bars` core.

    ⭐ THE SERVE LOGIC LIVES IN `serve_bars` (below), NOT here. When the canary gate is
    on, this forwards to the tier over the private network (non-blocking, off the web
    pod's threadpool) with fallback-to-local on any error. Otherwise it serves locally
    exactly as before. In-process callers (discord/cot_prewarm) call `serve_bars`
    directly — they must never hit the proxy path."""
    _ctf = _canonical_tf(tf)            # ⛔ before the proxy too: the tier and the edge cache see the canonical tf
    if _ctf is None:
        return _unsupported_tf(tf)
    tf = _ctf
    # ⭐ (2026-12-23) ON A WEB FOLLOWER this route answers a coin, from what the leader wrote to RAM, or nobody (the
    # leader answers): web_follower_proxy COIN_ONLY, api/services/crypto_mirror.py.
    from api.services import web_roles as _web_roles
    if _web_roles.is_follower():
        return await _coin_on_follower(request, _access, ticker, tf, bars, since, to)
    # ⭐⭐ (2026-12-02, owner ruling) a formula's VIX spot (`CBOE:VIX`, `^VIX`) is the VIX chart's own bars, resolved before
    # any producer is asked (the Market Indicators registry's CBOE:VIX stays dormant): `index_bars.index_alias`
    # ⭐⭐ (2026-12-09) THE FAMILY, from the ONE table (`serve_family`, `_ROUTE_FAMILIES`): `index_alias` first, the
    # refusals by name, `_pair_alias` (CRYPTO:BTCUSD is the BTCUSD chart's own bars), then this route's own branches.
    _fam, ticker = serve_family(ticker, local=False)
    if _fam == "econ":                  # ⛔ before proxy, provider, add-ons -- see is_econ_symbol
        return _econ_refusal(ticker)
    if _fam == "unserved":              # (2026-12-01, lane D1) by name, before proxy or provider
        return _unserved_read_refusal(ticker)
    if _fam == "theme_index":           # ⛔ same place, same reason -- see is_theme_index_symbol
        return _theme_index_refusal(ticker, tf)
    if _fam == "fred":                  # ⭐ (2026-11-30) FRED by id: this pod, point in time, before proxy/provider
        _resp, _ms = await _bars_thread(False, _fred_response, ticker, tf, bars)
        return _stamp_bars_wait(_resp, float(getattr(getattr(request, "state", None), "bars_wait_ms", 0.0) or 0.0) + _ms)
    if _fam == "universe":              # ⭐ (2026-11-30) sector / industry / theme / volume breadth, from this pod's record
        _resp, _ms = await _bars_thread(False, _universe_response, ticker, tf, bars)
        return _stamp_bars_wait(_resp, float(getattr(getattr(request, "state", None), "bars_wait_ms", 0.0) or 0.0) + _ms)
    if _fam == "screener":              # ⭐ (2026-12-01, D3-A) a screener column on the chart's symbol, from the archive
        _resp, _ms = await _bars_thread(False, _screener_response, ticker, tf, bars)
        return _stamp_bars_wait(_resp, float(getattr(getattr(request, "state", None), "bars_wait_ms", 0.0) or 0.0) + _ms)
    if not isinstance(session, str):    # called in-process: the Query() default object
        session = ""
    # A currency pair (BTCUSD), dark behind CRYPTO_BARS_ENABLED: served by THIS pod from
    # `api/crypto_bars.py` (FMP only), never the tier (it has no member identity and hands
    # a pair back here with 501) and never the stock/index serve below. `serves` is False for
    # every other symbol and for everyone while the switch is off, so they fall through
    # to exactly the lines that follow.
    _warm = isinstance(warm, int) and warm == 1
    _gate_ms = float(getattr(getattr(request, "state", None), "bars_wait_ms", 0.0) or 0.0)
    # ⭐ H1 (2026-11-29) -- a member's OWN data series (`MY:<NAME>`, `api/services/member_series.py`): served by
    # this pod for the member the gate resolved, never the tier (it has no member identity), never cached by a
    # browser or the edge. Another member's name answers the same empty series as a name nobody holds.
    if _fam == "member":
        _uid = _access.get("id") if isinstance(_access, dict) else None
        _resp, _ms = await _bars_thread(False, _member_series_response, _uid, ticker, tf, bars)
        return _stamp_bars_wait(_resp, _gate_ms + _ms)
    # ⭐⭐ (2026-11-29, Unit 2 point in time) -- a FORMULA's read of one of UCT's 45 breadth / regime / sentiment series
    # (`secondaryBars.js` asks `pit=1`): the collector's own record, each session's value from that session, never the
    # chart's reconstructed or model-rebuilt history (`api/services/breadth_published.py`). Breadth is this pod's.
    if isinstance(pit, int) and pit == 1 and _fam == "breadth_published":
        _resp, _ms = await _bars_thread(False, _breadth_published_response, ticker, tf, bars)
        return _stamp_bars_wait(_resp, _gate_ms + _ms)
    from api.routers import crypto as _crypto
    if _fam == "crypto" and _crypto.serves(ticker, _access):
        _resp, _ms = await _crypto.first_answer(functools.partial(_bars_thread, _warm), _crypto.pair_bars_response,
                                                ticker, tf, bars, since, to, to=to)
        return _stamp_bars_wait(_resp, _gate_ms + _ms)
    origin = os.environ.get("BARS_ORIGIN_URL", "").rstrip("/")
    # ⭐ (2026-12-01) the EDGE marks a read it sends web because the tier failed or was out-waited
    # (`x-bars-edge-fallback: 1`, worker.js): never proxied back to that tier (20:59Z swap: web asked the restarting
    # tier again, 8 s timeout, then served locally, p95 10 s), and served under EDGE_FALLBACK_BUDGET_S.
    _edge_fallback = False
    try:
        _edge_fallback = request is not None and request.headers.get("x-bars-edge-fallback") == "1"
    except Exception:  # noqa: BLE001
        _edge_fallback = False
    if origin and not _edge_fallback and _bars_proxy_should_route(ticker, warm):
        try:
            # `session` only when asked: an absent param keeps the legacy call/URL exactly.
            _extra = (session,) if session else ()
            return await _proxy_bars_to_tier(ticker, tf, bars, since, to, warm, origin, *_extra,
                                             **({"rth_rows": rth_rows} if _rth_rows_of(rth_rows) else {}))
        except _TierHandedBack:
            pass                      # the tier is up and this symbol is ours: the local serve below, never its 503
        except Exception:
            # tier unreachable/slow/error → fall through to local serve (today's path), EXCEPT an intraday
            # read whose local tail is cold-stale: see `_tier_down_cold_tail`.
            _shed, _ms = await _bars_thread(QUICK, _tier_down_cold_tail, ticker, tf, to)   # never behind a serve
            _gate_ms += _ms
            if _shed is not None:
                return _stamp_bars_wait(_shed, _gate_ms)
    # ⛔⛔ (2026-12-22) an edge fallback web cannot start at once is shed, not queued (see _web_busy_response): it takes
    # its lane token NOW (no await between the take and the decision) or is answered the 503.
    _held = _LANE_ABSTAIN
    if _edge_fallback and _web_shed_enabled():
        if await _edge_fallback_gone(request):
            _note_shed("gone", _warm)
            from starlette.responses import Response as _PlainResponse
            return _PlainResponse(status_code=499, headers={"Cache-Control": "no-store", "X-Bars-Shed": "client-gone"})
        _held = _take_lane_token(_warm)
        if _held is _LANE_WOULD_QUEUE:
            _note_shed("busy", _warm)
            return _stamp_bars_wait(_web_busy_response(ticker, tf), _gate_ms)
    # Local serve is SYNC (SQLite/provider I/O) → run it in the threadpool so it never
    # blocks the event loop (this route is async now for the proxy path). Behaviourally
    # identical to the pre-Phase-2 sync route, which FastAPI also ran in the threadpool.
    # (2026-11-25) ...on this route's OWN limiter, a warm on the smaller warm share (see BARS_THREADS).
    try:
        _resp, _ms = await _bars_thread(_warm, serve_bars_http, ticker, tf, bars, since, to, warm,
                                        *((session,) if session else ()),
                                        _lane_token_held=bool(_held),
                                        **({"edge_fallback": True} if _edge_fallback else {}),
                                        **({"rth_rows": rth_rows} if _rth_rows_of(rth_rows) else {}))
    finally:
        if _held:
            _held[0].release_on_behalf_of(_held[1])
    return _stamp_bars_wait(_resp, _gate_ms + _ms)


@router.get("/api/adjustment-basis/{ticker}")
@router.get("/api/bars/{ticker}/adjustment-basis")
def get_adjustment_basis(
    ticker: str,
    _access: dict = Depends(require_bars_access),
    tf: str = Query(default="D", description="Timeframe: D, W, or M only"),
):
    """D5 CHECKPOINT 7 — the adjustment-basis label for one (ticker, tf) series.

    ⭐ READ BY `components/chart/AdjustmentLabel.jsx` (TERM-055, owner ruling 2026-09-29: splits
    only) at `/api/adjustment-basis/{ticker}`. ⛔ NOT at `/api/bars/{ticker}/adjustment-basis`
    on production: a Cloudflare Worker (`bars-edge-router`, see `chart_edge_token.py`) sends
    `/api/bars/*` straight to the bars-api tier, which does not serve this route, so that
    spelling answered 404 for every ticker (measured 2026-09-29). The second path is the one
    the web pod actually receives; the first is kept so nothing that already names it breaks.

    Additive: a brand-new route, touching no existing `/api/bars/{ticker}`
    response shape or call site. See `api/services/adjustment_basis.py` for
    why `dividends` is always `None` and why an "undetermined" answer is
    preferred over a confident-sounding guess.
    """
    from api.services.adjustment_basis import compute_adjustment_basis
    from api.services import raw_price_view
    basis = compute_adjustment_basis(ticker.upper(), tf.upper())
    payload = {"ticker": ticker.upper(), "tf": tf.upper(),
               "adjustment_basis": basis.to_dict()}
    # TERM-055 raw view: the key rides the payload ONLY when the gate is on, so the
    # label's toggle cannot appear while the route behind it answers 404.
    if raw_price_view.enabled():
        payload["raw_view"] = True
    return JSONResponse(content=payload)


@router.get("/api/adjustment-basis/{ticker}/raw")
def get_raw_price_view(
    ticker: str,
    _access: dict = Depends(require_bars_access),
    around: str = Query(default="", description="ISO date the window centres on (the split date)"),
):
    """TERM-055 — as-traded (unadjusted) daily prices beside the split-adjusted ones.

    ⛔ DARK: 404 unless `RAW_PRICE_VIEW_ENABLED` is on (`api/services/raw_price_view.py`).
    Served under `/api/adjustment-basis/*` for the same reason as the basis itself: the
    Cloudflare Worker sends `/api/bars/*` to the bars-api tier. It never changes what the
    chart's bars route serves; it is a separate, bounded, cached daily window."""
    from api.services import raw_price_view
    if not raw_price_view.enabled():
        raise HTTPException(status_code=404, detail="Not Found")
    return JSONResponse(content=raw_price_view.raw_view(ticker.upper(), around or None))


def _augment_daily_with_today(response, ticker: str):
    """Append today's DEVELOPING daily bar to a 200 daily-bars response so the
    served payload always ends at the current session.

    Returns the (possibly rebuilt) response; on ANY problem returns the original
    untouched — this must never turn a good chart serve into a bad one. The
    caller has already excluded index/breadth/delisted/replay paths, so this
    only runs on the live equity/ETF daily serve.

    Behaviour:
      • no open session (pre-market / weekend / holiday) → helper returns None →
        response unchanged.
      • tail already IS today (same-session evolving daily already in the store)
        → skip; the client's live writers own that bar and a second copy dups it.
      • tail is a FUTURE/newer date than today → skip (defensive; never reorder).
      • otherwise (tail is a prior closed session, OR an empty `since`-delta) →
        append today's bar.
    """
    try:
        payload = _payload_of(response)
    except Exception:
        return response
    bars = payload.get("bars")
    if not isinstance(bars, list):
        return response
    # ⭐ A tail that already carries today needs no provider answer (2026-10-14). The
    # helper stamps `t` with today's ET date, so "tail >= today" decides the skip on
    # its own; asking first cost a live snapshot call per ticker (8 s cache) on every
    # daily read in the session, and with the universe daily feed EVERY covered
    # series already ends at today. Measured: daily p95 273-313 ms through the edge.
    if bars and isinstance(bars[-1], dict):
        from datetime import datetime as _dt
        from zoneinfo import ZoneInfo as _Zi
        _tail = bars[-1].get("t")
        if isinstance(_tail, str) and _tail >= _dt.now(_Zi("America/New_York")).date().isoformat():
            return response
    from api.services import massive
    today_bar = massive.todays_daily_bar(ticker)
    if not today_bar:
        return response
    today_t = today_bar.get("t")
    if bars and isinstance(bars[-1], dict):
        last_t = bars[-1].get("t")
        # Already carries today, or somehow ahead of it → don't touch the tail.
        if isinstance(last_t, str) and last_t >= today_t:
            return response
        # ── LAYER 2: RE-DATED STALE SNAPSHOT ────────────────────────────────
        # 🔴 THE DUPLICATE-CANDLE CLASS, CAUGHT WITHOUT A CLOCK. Twice now the
        # provider's `day` object has held the PRIOR session's OHLC while we stamped
        # the CURRENT date on it: 2026-09-04 (phantom Saturday bar, byte-for-byte
        # Friday's) and 2026-09-11 (duplicate of yesterday's candle, seen after
        # midnight and again pre-market). Both were fixed upstream by tightening WHEN
        # we ask — first a calendar check, then a clock check. Both fixes were correct
        # and neither is a GUARANTEE: they encode our belief about when the provider
        # rolls that object, and that belief has now been wrong twice.
        #
        # ⭐ SO ALSO CHECK THE ONLY THING THAT CANNOT LIE — THE VALUES. A developing
        # bar whose o/h/l/c AND cumulative volume are all identical to the previous
        # session's is not a new session; it is the previous session wearing a new
        # date. Refuse it. This is time-agnostic and source-agnostic, so it holds for
        # the next provider quirk we have not met yet.
        #
        # ⚠️ VOLUME IS WHAT MAKES THIS SAFE TO ENFORCE. Intraday volume is a
        # monotonically rising counter, so a genuine session matching yesterday's OHLC
        # *and* its exact volume is not a thing that happens; a zero-volume day is
        # already refused upstream by the `o <= 0` gate. The cost of being wrong is one
        # symbol's developing candle arriving a tick later — strictly cheaper than
        # painting a phantom.
        try:
            _last = bars[-1]
            if all(_last.get(k) == today_bar.get(k) for k in ("o", "h", "l", "c", "v")):
                _bars_log.warning(
                    "[bars] %s: refused a re-dated stale developing bar — %s carries "
                    "the same OHLCV as %s", ticker, today_t, last_t)
                return response
        except Exception:                                          # noqa: BLE001
            pass  # a shape surprise must never block a good serve
    payload["bars"] = bars + [today_bar]
    return PayloadResponse(content=payload, status_code=getattr(response, "status_code", 200))


def _augment_index_period(response, ticker: str, tf: str, now: float | None = None):
    """A cash index's 200 weekly or monthly answer with the period in progress made from its daily
    (`index_bars.with_this_period`). Returns the original response on ANY problem."""
    try:
        payload = _payload_of(response)
        from api import index_bars as _index_bars
        out = _index_bars.with_this_period(ticker, tf, payload["bars"], now)
    except Exception:                                              # noqa: BLE001
        return response
    if out is None:
        return response
    payload["bars"] = out
    return PayloadResponse(content=payload, status_code=getattr(response, "status_code", 200))


def _augment_index_daily_with_today(response, ticker: str, now: float | None = None):
    """A cash index's 200 daily answer with TODAY's session bar as its tail
    (`index_bars.with_todays_session`: built from the index's own 5m bars of today's
    regular session; none before the open, on a day with no session, or from a stale or
    proxied 5m series). Returns the original response on ANY problem."""
    try:
        payload = _payload_of(response)
    except Exception:
        return response
    if not isinstance(payload, dict) or not isinstance(payload.get("bars"), list):
        return response
    from api import index_bars as _index_bars
    out = _index_bars.with_todays_session(ticker, payload["bars"], now)
    if out is None:
        return response
    payload["bars"] = out
    return PayloadResponse(content=payload, status_code=getattr(response, "status_code", 200))


_INTRADAY_TFS = ("1", "5", "15", "30", "60")


def _augment_with_tail_status(response, ticker: str, tf: str, session: str | None = None):
    """Attach ``tail_status`` + ``verified_through`` (and ``Retry-After`` when the tail
    is unverified) to an intraday 200.

    The tail judged is the one the client will HOLD after applying this response: the
    last served row for a full answer, and the STORE's tail for a ``since=`` delta
    (a delta returns every stored row past ``since``, so after the merge the client's
    tail IS the store's). ⛔ A terminal ``no_data`` answer is left exactly as it is —
    Problem B's contract is untouched."""
    try:
        payload = _payload_of(response)
    except Exception:
        return response
    if not isinstance(payload, dict) or payload.get("no_data") or payload.get("error"):
        return response
    if not isinstance(payload.get("bars"), list):
        return response
    headers = _apply_tail_status(payload, ticker, tf, session)
    if headers is None:
        return response
    out = PayloadResponse(content=payload, status_code=getattr(response, "status_code", 200))
    for k, v in headers.items():
        out.headers[k] = v
    return out


def _apply_tail_status(payload: dict, ticker: str, tf: str, session: str | None = None,
                       contract_vt=_bars_fetch._VT_UNSET):
    """`tail_status` (+ `retry_after`) onto an intraday payload in place. Returns the
    headers to add, or None when there is no tail to judge (an empty full answer).
    `contract_vt`: the proof the bar contract attached to THIS payload (judged as is)."""
    rows = payload.get("bars")
    # the since path served a stale store whose repair has not landed (bars_fetch `_get_bars_since_response`)
    pending = bool(payload.pop("tail_pending", False))
    if payload.get("delta"):
        from api.services import bars_sqlite as _bs
        tail = _bs.get_last_ts(ticker.upper(), tf)
        if rows and isinstance(rows[-1], dict):
            try:
                tail = max(int(tail or 0), int(rows[-1].get("t"))) or None
            except (TypeError, ValueError):
                pass
    else:
        if not rows:
            return None
        tail = rows[-1].get("t") if isinstance(rows[-1], dict) else None
    if contract_vt is not _bars_fetch._VT_UNSET:
        st = _bars_fetch.intraday_tail_status(ticker, tf, tail, session=session,
                                              verified_through=contract_vt)
    else:
        st = (_bars_fetch.intraday_tail_status(ticker, tf, tail, session=session) if session
              else _bars_fetch.intraday_tail_status(ticker, tf, tail))
    payload["tail_status"] = st["tail_status"]
    payload["verified_through"] = st["verified_through"]
    # ⭐ A PENDING TAIL IS NEVER `current` (2026-11-24): the one-bucket tolerance is for a name with no print in the newest
    # bucket, not for a store this answer knows is stale. A provider-`verified` tail stays verified.
    # ⭐ NOR IS AN UNPROVEN ONE, on ANY answer — full, since= and to= alike (2026-11-25): a tail one bucket short is
    # `current` only when `verified_through` reaches the end of the newest closed bucket (`tolerance_unproven`,
    # `intraday_tail_status`). Without that proof "the name printed nothing" and "the store has not landed it yet" read
    # the same, and the client painted 1m charts one closed bar short at the open. A tail AT the frontier needs no proof.
    if st["tail_status"] == "current" and (pending or st.get("tolerance_unproven")):
        payload["tail_status"] = "unverified"
    headers = {}
    if payload["tail_status"] == "unverified":
        ra = _tail_retry_after_s()
        payload["retry_after"] = ra
        headers["Retry-After"] = str(ra)
    return headers


#: The `unverified` re-poll: 3 s plus 0-2 s of jitter (review #2732, 2026-11-25). At the open every chart whose tail is
#: one short is told to come back; a fixed 3 s lines those polls up into synchronized bursts. ⛔ The floor stays 3 s,
#: >= `bars_fetch.TAIL_PROOF_LAG_S`, so the retry can always heal a tail the provider has published.
_TAIL_RETRY_AFTER_MIN_S = 3
_TAIL_RETRY_AFTER_JITTER_S = 2


def _tail_retry_after_s() -> int:
    import random
    return _TAIL_RETRY_AFTER_MIN_S + random.randint(0, _TAIL_RETRY_AFTER_JITTER_S)


def _since_key(since, tf: str):
    """The `since=` param as the store's intraday key (unix s), else None."""
    if not since or tf not in _INTRADAY_TFS:
        return None
    try:
        s = int(since)
    except (TypeError, ValueError):
        return None
    return s // 1000 if s > 10_000_000_000 else s


def _augment_with_contract(response, ticker: str, tf: str, session: str | None, *,
                           store_backed: bool, tail_status: bool, to: bool = False,
                           meta: dict | None = None, since_key: int | None = None,
                           own_history_rev: bool = False, asked: int | None = None):
    """THE BAR CONTRACT (docs/architecture/bar-contract.md) onto EVERY 200 bars answer
    — every tf, every serve branch, full / `since=` / `to=` alike — in ONE parse that
    also carries `tail_status` where it always applied (`tail_status=True`: live equity
    intraday, not replay). Additive: `bars` is untouched. Computed by
    `bar_contract.compute`, the one implementation. Returns the response unchanged on
    ANY problem — a contract field must never break a chart serve.

    `own_history_rev`: the answer states its own `history_rev` (a cash index: the time its
    hole repair last changed held history, `index_bars.repair_rth_holes`) and the contract,
    which reads only bars.db, has none for it: the answer's own value stands.

    `asked`: the `bars=` of a FULL (no `since=`, no `to=`) read, for `series_from` (_stamp_series_from)."""
    try:
        payload = _payload_of(response)
    except Exception:
        return response
    if not isinstance(payload, dict) or payload.get("no_data") or payload.get("error"):
        return response
    rows = payload.get("bars")
    if not isinstance(rows, list):
        return response
    headers = {}
    own_hist = payload.get("history_rev") if own_history_rev else None
    try:
        from api.services import bar_contract
        fields = bar_contract.compute(ticker, tf, session, rows,
                                      delta=bool(payload.get("delta")), to=to,
                                      store_backed=store_backed, meta=meta,
                                      since_key=since_key)
        spliced = fields.pop("_bars", None)
        if spliced is not None:
            payload["bars"] = spliced      # the store's current tail (see compute)
        payload.update(fields)
    except Exception as e:                 # noqa: BLE001
        _bars_log.warning("[bars] contract fields failed %s tf=%s: %s", ticker, tf,
                          type(e).__name__)
    if own_hist is not None and payload.get("history_rev") is None:
        payload["history_rev"] = own_hist
    if tail_status and tf in _INTRADAY_TFS:
        try:
            if "contract" in payload and store_backed:
                headers = _apply_tail_status(payload, ticker, tf, session,
                                             contract_vt=payload.get("verified_through")) or {}
            else:
                headers = _apply_tail_status(payload, ticker, tf, session) or {}
        except Exception:
            headers = {}
    if tail_status and asked:
        _stamp_series_from(payload, ticker, tf, session, asked)
        if store_backed:
            _stamp_held_from(payload, ticker, tf, session)
        _stamp_history_from(payload, ticker, tf)
    payload.pop("tail_pending", None)      # the since path's marker is the router's to read, never a client's
    out = PayloadResponse(content=payload, status_code=getattr(response, "status_code", 200))
    for h in ("retry-after", "x-bars-shed"):
        if h in response.headers:
            out.headers[h] = response.headers[h]
    for k, v in headers.items():
        out.headers[k] = v
    return out


def _stamp_series_from(payload: dict, ticker: str, tf: str, session, asked: int) -> None:
    """⭐ (2026-12-09, review of #4378) `series_from`: THE OLDEST ROW THE SERVER HOLDS OR WOULD FETCH FOR THIS SERIES, STATED
    EXPLICITLY on a FULL intraday answer, so the client never infers the whole series from a row count. A count lies both
    ways: an ETH 60m answer is read from a capped 15m slice (`_eth_src_count`, `_ETH_SRC_MAX`) and so is always short of
    its ask, and the store serves the rows it holds, unflagged, while a deeper fetch is due (bars_fetch `is_partial`).
    Stamped only where a full fetch at least this deep is recorded for the STORED series (bars_fetch `_history_complete`,
    the cache gate's own marker; the persisted one trusts itself only while the store still starts at its first row): the
    store's first row (bars_sqlite `get_first_ts`) is then every row an ask this deep can bring. The client holds the
    whole series while its rows reach back to it (an answer cut by any cap starts later, so it proves nothing). Absent =
    no claim, as before (backfilling, a delta, a replay window, a daily answer). Never raises."""
    try:
        rows = payload.get("bars")
        if tf not in _INTRADAY_TFS or payload.get("delta") or not isinstance(rows, list) or not rows:
            return
        from api.services.bar_contract import source_series
        src = source_series(tf, session)
        src_ask = _eth_src_count(int(asked)) if src != tf else int(asked)
        # ⛔ (2026-12-09, third review) ...AND ONLY WHILE THE STORE STILL STARTS AT THE FIRST ROW THAT FETCH RECORDED, whether
        # the marker came from this process' memory or bars.db: an admin wipe clears the memory markers of its own process
        # only, so another one's (up to 6 h) vouched for a store refilled shallow, and its new first row read as the whole
        # series. Any mismatch, or nothing recorded: no stamp. (2026-12-09) The rule is bars_fetch.series_from, the ONE
        # authority the device packs state it through too (ffseed.build_tf).
        first = _bars_fetch.series_from(ticker, src, src_ask)
        if first is not None:
            payload["series_from"] = int(first)
    except Exception:
        return


def _stamp_held_from(payload: dict, ticker: str, tf: str, session) -> None:
    """⭐ (2026-12-10) `held_from`: THE FIRST ROW THE SERVER HOLDS of this intraday series, on every full answer. Not a claim of
    the whole series (`series_from`, above: only after a recorded deep fetch, which a first page never runs): it says
    the answer was not cut, so nothing older is held here. The client shows a thin name's short rows on it only when
    the history lake, too, has answered that it holds nothing older (barStore network `nothingOlder`); it held the
    previous ticker for 4 s instead. An answer cut by its row cap starts later than this and proves nothing.
    One point read. Never raises."""
    try:
        rows = payload.get("bars")
        if tf not in _INTRADAY_TFS or payload.get("delta") or not isinstance(rows, list) or not rows:
            return
        from api.services.bar_contract import source_series
        from api.services import bars_sqlite as _bs
        # (2026-12-22) the first row the DOOR serves, stated as the lake's series start where it stitches a predecessor
        # (bars_series_start): the earlier holder's first stored row is a key no served row can reach
        from api.services import bars_series_start as _start
        src = source_series(tf, session)
        first = _start.stated_first(ticker, src, _bs.get_first_served_ts(str(ticker).upper(), src))
        if first is not None:
            payload["held_from"] = int(first)
    except Exception:
        return


def _stamp_history_from(payload: dict, ticker: str, tf: str) -> None:
    """⭐ (2026-12-10) `history_from` ("YYYY-MM-DD"): THE D / W / M SERIES STARTS AT THIS ROW, AND NOTHING OLDER EXISTS. Stated on a
    FULL D / W / M answer only where `/api/bars-history`'s own rule proves it (`_history_known_complete`: the deep graft landed,
    the listing date, or a persisted proof); the sealed history then holds no older row either. A chart whose rows
    already reach back to it need not wait for that history to say so: a weekly chart of a 2021 listing (TSPA: 288 rows,
    every week it has traded) held the previous ticker up to 4 s for an edge MISS that added nothing. Absent = no claim, as
    before. READ ONLY: no metadata warm (no vendor call), no backfill. Never raises. (Its own key, never `series_from`: an
    intraday statement with another proof; `_stamp_series_from`.)"""
    try:
        rows = payload.get("bars")
        if tf not in ("D", "W", "M") or payload.get("delta") or not isinstance(rows, list) or not rows:
            return
        tk = str(ticker).upper()
        from api.services import bars_sanitize as _bsan
        with _bsan.suppress_meta_warm():
            if not _history_known_complete(tk, tf):
                return
        first = _bars_fetch._sqlite.get_first_ts(tk, tf)
        s = "" if first is None else str(int(first))
        if len(s) == 8:
            payload["history_from"] = f"{s[:4]}-{s[4:6]}-{s[6:]}"
    except Exception:
        return


def _augment_with_bar_close_state(response, tf: str):
    """Attach ``newest_bar_is_forming`` — the tri-state the JS lane needs and has
    never been given.

    ⭐⭐ THIS IS THE PRODUCER. ``interpret.js`` already reads
    ``opts.newestBarIsForming`` and ``computeClock`` is already a tri-state; what
    was missing was anything that PRODUCED the value, so the four CLOCK_REALTIME
    columns rendered blank in the browser. The answer is computed HERE, in Python,
    because this is the side the NYSE calendar lives on — the browser is handed one
    tri-state and never a date set.

    ⛔ ``None`` IS AN ANSWER AND IT SERIALISES AS ``null``. "Nobody told me" must
    never arrive as ``false``: ``false`` means "settled", and a confident
    ``isconfirmed = 1`` on a bar that may still be open is the single wrong answer
    these columns exist to prevent.

    ⚠️ THE WIRE FORMAT AND THE CLOCK'S CONTRACT DISAGREE, WHICH IS WHY THE ADAPTER
    IS HERE. ``bar_close_state`` reads ``bars[-1]["t"]`` in UNIX SECONDS. Intraday
    bars already carry that, but daily/weekly/monthly are serialised for the wire as
    ``"YYYY-MM-DD"`` (``bars_fetch`` formats them for Lightweight Charts). The
    router is the layer that departed from the contract, so the adapter sits at the
    departure point rather than teaching ``indicator_compute`` about a wire format —
    a clock that knew about serialisation would be a second authority over what a
    bar's instant means.

    ⭐ ``newest_bar_unconfirmed: true`` is sent beside it while a closed D / W / M bar
    waits for its evening confirmation (``confirmation_instant``: 20:00 ET, 17:00 on an
    early-close day). TradingView reads ``barstate.isconfirmed`` = false on such a bar.
    Absent otherwise, so every other answer is unchanged. A breadth symbol or a market
    indicator has no evening session and never sends it.

    Returns the response unchanged on ANY problem. A chart serve must never fail
    because a decorative field could not be computed.
    """
    try:
        payload = _payload_of(response)
    except Exception:
        return response
    rows = payload.get("bars")
    if not isinstance(rows, list) or not rows or not isinstance(rows[-1], dict):
        return response
    newest = rows[-1].get("t")
    if isinstance(newest, str):
        # ⭐ A DAILY BAR'S INSTANT IS ITS SESSION'S START, IN ET. `scheduled_close_seconds`
        # derives the close from it, so midnight-ET of that date is the right input and
        # the only one that keeps the derivation the clock's rather than ours.
        try:
            from zoneinfo import ZoneInfo
            y, m, d = (int(x) for x in newest.split("-"))
            newest = datetime(y, m, d, tzinfo=ZoneInfo("America/New_York")).timestamp()
        except Exception:
            return response
    elif (tf == "D" and isinstance(newest, (int, float)) and not isinstance(newest, bool)
          and newest >= 1_000_000_000 and int(newest) == newest and int(newest) % 86400 == 0):
        # ⭐ RS RATING L10 — A CASH INDEX'S DAILY KEY IS THE UTC MIDNIGHT OF ITS SESSION DATE
        # (`index_bars._utc_midnight`), not an instant: read as one it is the PREVIOUS ET
        # evening, and today's forming index bar answered `false` ("settled"). Same rule as the
        # string branch: the session date's midnight in ET (`bar_contract._session_date_of`,
        # the one reader of that key).
        try:
            from zoneinfo import ZoneInfo
            from api.services.bar_contract import _session_date_of
            sd = _session_date_of(newest)
            newest = datetime(sd.year, sd.month, sd.day, tzinfo=ZoneInfo("America/New_York")).timestamp()
        except Exception:
            return response
    if not isinstance(newest, (int, float)) or isinstance(newest, bool):
        return response
    try:
        from api.services.indicator_compute import bar_close_state
        from api.services.nyse_calendar import (
            NYSE_EARLY_CLOSES_YYYYMMDD, NYSE_HOLIDAYS_YYYYMMDD)
        # ⚠️ `bar_close_state` reads ONLY `bars[-1]["t"]`, so a one-element list
        # carrying the instant is the whole input — not a reconstruction of the
        # series, which would invite the two to drift.
        now = _time.time()
        state = bar_close_state([{"t": newest}], tf, now,
                                NYSE_HOLIDAYS_YYYYMMDD, NYSE_EARLY_CLOSES_YYYYMMDD)
    except Exception:
        return response
    payload["newest_bar_is_forming"] = state
    payload.pop("newest_bar_unconfirmed", None)       # about this moment, never carried over
    if state is False and tf in ("D", "W", "M"):
        try:
            from api.services.indicator_compute import confirmation_instant
            at = confirmation_instant([{"t": newest}], tf, NYSE_HOLIDAYS_YYYYMMDD, NYSE_EARLY_CLOSES_YYYYMMDD)
            name = str(payload.get("ticker") or "")
            if (at is not None and now < at
                    and not (_is_breadth_symbol(name) or _is_market_indicator(name))):
                payload["newest_bar_unconfirmed"] = True
        except Exception:
            pass
    return PayloadResponse(content=payload,
                        status_code=getattr(response, "status_code", 200))


def serve_bars(
    ticker: str,
    tf: str,
    bars: int = 200,
    since: str = "",
    to: str = "",
    warm: int = 0,
    session: str = "",
):
    """Member/tier entry point. Marks this request thread as INTERACTIVE (a non-warm
    ask) for the lifetime of the serve so an intraday tail repair may use the reserved
    heal pool (`bars_fetch._interactive_heal_sem`), then always clears the mark — the
    anyio worker thread is reused by the next request."""
    _ctf = _canonical_tf(tf)            # ⛔ before any fetch: an unsupported tf never reaches the cold path
    if _ctf is None:
        return _unsupported_tf(tf)
    tf = _ctf
    ticker = index_alias(ticker)        # ⭐⭐ (2026-12-02) the tier enters here too: VIX spot is the VIX chart's bars
    if is_econ_symbol(ticker):          # the tier + in-process callers enter here, not via get_bars
        return _econ_refusal(ticker)
    if is_fred_symbol(ticker):          # the tier holds no FRED series: said by name, never an empty 200
        return _fred_refusal(ticker)
    if is_theme_index_symbol(ticker):   # the Worker sends /api/bars/* straight to the tier: it enters here
        return _theme_index_refusal(ticker, tf)
    _unserved = _unserved_read_refusal(ticker)   # (2026-12-01, lane D1) the tier enters here too
    if _unserved is not None:
        return _unserved
    ticker = _pair_alias(ticker)        # (2026-12-01, lane D1) CRYPTO:BTCUSD is the BTCUSD chart's own bars (serve)
    _bars_fetch.set_request_interactive(not warm)
    try:
        sess = _bars_fetch.normalize_session(session) if tf in _INTRADAY_TFS else None
        if tf == "60" and sess == "eth":
            return _serve_eth_hourly(ticker, bars, since, to, warm)
        return _serve_bars_impl(ticker, tf, bars, since, to, warm, session=sess)
    finally:
        _bars_fetch.set_request_interactive(False)


# ── EXTENDED-HOURS 60m (TradingView's 04:00-20:00 chart: clock hours) ─────────
# ⭐ DERIVED ON READ FROM THE 15m SERVE, NEVER STORED. The stored tf=60 series is
# the RTH grid (09:30, 10:30 ... — `SIXTY_MIN_GRID`), and the two grids cannot be
# converted into each other (09:30-10:30 straddles two clock hours). A stored
# '60e' series would need a twin write in every 60m writer (cold fetch, delta,
# heal, range, rebuild, R2 sync, live store) and a second copy of the data;
# deriving from 15m reuses the ONE source both grids are built from
# (`_session_resample_hourly`), so the ETH hour inherits all of 15m's freshness,
# heal, warm-shed, deep and replay (`to=`) machinery — and its `tail_status` is the
# 15m tail judged against the EXTENDED frontier, i.e. the chart's own session.
# Cost: a 4x-wider SQLite read + an in-process resample (milliseconds).
_ETH_SRC_PER_HOUR = _bars_fetch.ETH_SRC_PER_HOUR    # 15m bars per 60m bucket
# ⛔ DEEP CAP (#1061 review F2). The client's 60m deep target is 32000 bars → 128000
# 15m rows ×2 JSON round-trips, held in the entry-count-bounded TTLCache under a key
# nothing else uses (pods have OOM'd on bars memory before). Capped at the 15m chart's
# OWN deep target (`fullBarsFor('15')` = 30000, ~1.9 years of ETH hours): the deep ETH
# read then SHARES the 15m deep cache entry instead of adding a 4x-larger one.
_ETH_SRC_MAX = _bars_fetch.ETH_SRC_MAX
_ETH_HEADERS = ("cache-control", "pragma", "server-timing", "retry-after", "x-bars-shed")


def _eth_src_count(bars: int) -> int:
    """15m rows to read for `bars` ETH hours: bars_fetch.eth_src_count, the ONE rule (the extended-hours device packs' 60m
    `series_from` is asked through it too, ffseed_eth)."""
    return _bars_fetch.eth_src_count(bars)


#: How far back `_eth_src_rows` counts the stored 15m rows (one index range).
_ETH_HELD_DAYS = 365


def _eth_src_rows(ticker: str, bars: int, since: str = "", to: str = "") -> int:
    """The 15m rows a FULL ETH 60m read of `bars` hours takes: `_eth_src_count`'s, or as many more of the rows those hours
    need as the store plainly holds.
    ⛔ (2026-12-10) THE FIRST PAINT'S CAP CUT EVERY FIRST ANSWER IN HALF: 1,199 rows of 15m are ~300 hours, and a chart asks
    600 (coverRows.COVER_ROWS) before it draws. So no first answer of an extended 1h chart ever covered its view, and
    every switch to a ticker not warmed whole waited for the lake's history, every linked chart with it. Read past the
    cap ONLY from rows the store holds (then the read is never partial, so never the synchronous deep fetch the cap is
    there for): two thirds of those of `_ETH_HELD_DAYS`, since rows outside the extended session (at most a third of a day)
    are stored too and dropped on the read. Any doubt: the capped read, as before.
    ⛔ (2026-12-10, the sweep of #4544: 350-410 hours to every ordinary name) NOT "ALL OF IT IN 120 DAYS OR NONE": a stock
    prints 30-47 of the 64 quarters of a day, so its 120 days never held the rows of a full one, and it was cut as before."""
    n = _eth_src_count(bars)
    need = (max(1, int(bars)) + 2) * _ETH_SRC_PER_HOUR      # (the hours in part at both ends)
    if since or to or n >= int(bars) * _ETH_SRC_PER_HOUR or int(bars) >= _bars_fetch._DEEP_REQUEST_THRESHOLD:
        return n
    try:
        from api.services import bars_sqlite
        t = str(ticker).upper()
        newest = bars_sqlite.get_last_ts(t, "15")
        if newest is not None:
            # (counted no further than answers the question: half as many again as it needs)
            held = bars_sqlite.count_from(t, "15", int(newest) - _ETH_HELD_DAYS * 86400, limit=need * 3 // 2) * 2 // 3
            return max(n, min(need, held, _ETH_SRC_MAX))
    except Exception:                      # noqa: BLE001
        pass
    return n


def _carry_headers(new, old):
    if new is not old:
        for h in _ETH_HEADERS:
            if h in old.headers:
                new.headers[h] = old.headers[h]
    return new


#: Set by `_serve_eth_hourly` around its 15m read: that answer is an input, read as a dict,
#: so `_serve_bars_impl` leaves it unrendered. Thread-local: each serve runs on its own thread.
_render_state = _threading.local()


def _unencodable_fields(payload) -> list:
    """The top-level keys of `payload` orjson cannot encode (never raises)."""
    if not isinstance(payload, dict):
        return []
    bad = []
    for k, v in payload.items():
        try:
            _bars_payload_dumps(v)
        except Exception:                  # noqa: BLE001
            bad.append(k)
    return bad


def _step_that_added(stages, key, upto: int) -> str:
    """Label of the first stage (<= `upto`) whose payload carries `key` unencodable."""
    for label, resp in stages[:upto + 1]:
        p = getattr(resp, "payload", None)
        if isinstance(p, dict) and key in _unencodable_fields({key: p.get(key)}) and key in p:
            return label
    return stages[upto][0]


def _render_finished(stages, ticker: str, tf: str, append_timing: bool = True):
    """Serialize a finished answer ONCE and return `(response, ms)`.

    `stages` = [(label, response), ...]: the serve branch's answer, then the answer after
    each augment step that changed it. ⛔ A FIELD ORJSON CANNOT ENCODE MUST NOT COST THE
    ANSWER (review of #2949). With one serialization at the end, a bad value an augment
    added surfaced here, inside the outer try, and turned the whole chart into the
    OUTER-CRASH 503; under the old render-per-step path the step that added it failed in
    its own `try` and the answer went out without it. So when the answer cannot be encoded:
      * a bad top-level FIELD (`newest_bar_is_forming`, a contract field...) is dropped from
        the answer, named in the log with the step that added it; the rest is served;
      * bad `bars` (a step appended an unencodable bar) drops that STEP: the stage before
        it is rendered instead (and so on back);
      * nothing renderable at all (the serve branch's own payload is bad) answers what the
        serve core's crash path answers: the transient 503.
    A deferred render (`_serve_eth_hourly`'s 15m input) returns the last stage untouched."""
    if getattr(_render_state, "defer", False):
        return stages[-1][1], None
    for i in range(len(stages) - 1, -1, -1):
        label, resp = stages[i]
        for attempt in (0, 1):
            try:
                ms = _render_once(resp)
            except Exception as e:         # noqa: BLE001
                payload = getattr(resp, "payload", None)
                bad = _unencodable_fields(payload)
                if attempt == 0 and bad and "bars" not in bad:
                    _bars_log.error(
                        "[bars] answer not encodable %s tf=%s (%s: %s): dropping field(s) %s",
                        ticker, tf, type(e).__name__, e,
                        ", ".join(f"{k!r} (added by {_step_that_added(stages, k, i)!r})" for k in bad))
                    keep = {k: v for k, v in payload.items() if k not in bad}
                    resp = _carry_headers_all(
                        PayloadResponse(content=keep, status_code=resp.status_code), resp)
                    continue
                nxt = f"falling back to step {stages[i - 1][0]!r}" if i else "answering transient"
                _bars_log.error(
                    "[bars] answer not encodable %s tf=%s: step %r (%s: %s; fields %s); %s",
                    ticker, tf, label, type(e).__name__, e, bad or "<payload>", nxt)
                resp = None
                break
            if ms is not None and append_timing:
                entry = f"ser;dur={ms:.1f}"
                st = resp.headers.get("server-timing")
                resp.headers["server-timing"] = f"{st}, {entry}" if st else entry
            return resp, ms
    return _fault_response(ticker, tf, "transient"), None


def _carry_headers_all(new, old):
    """Every header of `old` onto `new`, except the body's own (length, type)."""
    for k, v in old.headers.items():
        if k not in ("content-length", "content-type"):
            new.headers[k] = v
    return new


def _serve_eth_hourly(ticker: str, bars: int, since: str, to: str, warm: int):
    """tf=60 on the ETH (clock-hour) grid, from the 15m serve. See the block above."""
    since15 = ""
    floor = None
    if since:
        try:
            s = int(since)
            s = s // 1000 if s > 10_000_000_000 else s
            # Re-aggregate the WHOLE bucket the delta starts in: every 15m row of it.
            floor = _bars_fetch.bucket_60_et_unix_seconds(s + 1, grid="eth")
            since15 = str(max(0, floor - 1))
        except (TypeError, ValueError):
            since15 = since
    n15 = _eth_src_rows(ticker, bars, since, to)
    # The 15m answer is an input here, not an answer: it is left unrendered and its dict is
    # read directly (`_defer_render`); only the 60m answer built below is serialized.
    _render_state.defer = True
    try:
        resp = _serve_bars_impl(ticker, "15", n15, since15, to, warm, session="eth")
    finally:
        _render_state.defer = False
    try:
        payload = _payload_of(resp)
    except Exception:
        return _render_finished([("eth-15m", resp)], ticker, "60")[0]
    if not isinstance(payload, dict):
        return _render_finished([("eth-15m", resp)], ticker, "60")[0]
    payload["tf"] = "60"
    payload["session"] = "eth"
    # A cash index's 15m hole-repair record (`index_bars._repair_fields`) names 15m buckets and
    # 15m sessions; it does not describe the hours derived here, so it is not passed on as theirs.
    for k in ("repaired", "holes", "holes_total"):
        payload.pop(k, None)
    base_contract = {k: payload.get(k) for k in ("series_rev", "history_rev", "sealed_through",
                                                 "verified_through", "complete_through", "history_epoch",
                                                 "history_changed_from", "history_changed_since")}
    rows = payload.get("bars")
    if isinstance(rows, list) and rows:
        try:
            src = [r for r in rows if isinstance(r, dict) and isinstance(r.get("t"), (int, float))]
            out = _session_resample_hourly(src, grid="eth")
            if floor is not None:
                out = [b for b in out if b["t"] >= floor]
            elif not payload.get("delta"):
                # ⛔ A COUNT-LIMITED SOURCE STARTS MID-HOUR (#1061 review F1): the oldest
                # hour would be built from 1-3 of its 4 quarters and, via the client's
                # merge (fresh wins), overwrite the complete bar in deep history. When
                # the read may have been cut (it returned the full count asked for) and
                # does not start on the hour, that hour is incomplete: drop it.
                if (out and len(src) >= n15
                        and int(src[0]["t"]) != _bars_fetch.bucket_60_et_unix_seconds(int(src[0]["t"]), grid="eth")):
                    out = out[1:]
                out = out[-int(bars):]
            payload["bars"] = out
        except Exception:                  # noqa: BLE001 — never a 60m answer on the wrong grid
            payload["bars"] = []
            payload["tail_status"] = "unverified"
    if "contract" in payload:
        # The 15m answer's contract, re-stated on the ETH hour grid (`derive_for_grid`).
        try:
            from api.services import bar_contract
            payload.update(bar_contract.derive_for_grid(
                ticker, "60", "eth", payload.get("bars") or [], base_contract, "15"))
        except Exception:                  # noqa: BLE001
            for k in ("complete_through", "developing"):
                payload[k] = None
    out_resp = _carry_headers(
        PayloadResponse(content=payload, status_code=getattr(resp, "status_code", 200)), resp)
    stages = [("eth-60", out_resp)]
    if getattr(resp, "status_code", 200) == 200 and payload.get("bars"):
        try:
            out_resp = _carry_headers(_augment_with_bar_close_state(out_resp, "60"), out_resp)
            if out_resp is not stages[-1][1]:
                stages.append(("bar_close_state", out_resp))
        except Exception:                  # noqa: BLE001
            pass
    return _render_finished(stages, ticker, "60")[0]


# An answer whose server time passes this many ms is logged with its phases (`[bars-slow]`, _serve_bars_impl).
SLOW_BARS_LOG_MS = 500


def serve_bars_http(ticker, tf, bars=200, since="", to="", warm=0, session="", edge_fallback=False, rth_rows=0):
    """`serve_bars` for an HTTP request behind the edge: runs it under ONE wait budget
    (bars_fetch._bounded_wait) so the sum of every request-path wait stays under the
    edge's 8 s abort. ⚠️ HTTP routes only — in-process callers (seasonality,
    cot_prewarm, data_exports, discord...) call `serve_bars` and keep each wait's own
    ceiling (review F3). Resolves `serve_bars` at call time, so a patched core is used."""
    # ⭐ (2026-12-09) `rth_rows`: a regular-hours first paint asked in DRAWN rows, served from the rows the store holds,
    # or exactly `bars` (api/services/bars_rth_window.py). Absent: nothing here runs, an old client's answer is unchanged.
    if rth_rows:
        from api.services.bars_rth_window import first_paint_bars
        bars = first_paint_bars(ticker, _canonical_tf(tf) or tf, bars, rth_rows, since=since, to=to, session=session)
    _bars_fetch.start_request_budget(edge_fallback=edge_fallback)
    try:
        return (serve_bars(ticker, tf, bars, since, to, warm, session) if session
                else serve_bars(ticker, tf, bars, since, to, warm))
    finally:
        _bars_fetch.end_request_budget()


def _serve_bars_impl(
    ticker: str,
    tf: str,
    bars: int = 200,
    since: str = "",
    to: str = "",
    warm: int = 0,
    session: str | None = None,
):
    """Return OHLCV bars for client-side charting (Lightweight Charts v5).

    Cache hierarchy: memory → SQLite (delta-updated) → disk fallback → Massive API.

    When `since` is provided (browser already has bars up to that timestamp),
    only newer bars are returned — drastically smaller payloads on repeat visits.

    ⭐ POD-AGNOSTIC shared core (see `get_bars` above). Self-contained — no
    web-pod-only state — so the dedicated bars-serving tier imports and calls it
    directly, identical to how `worker_main` imports `serve_bars_history`.
    """
    import logging
    import time as _time
    import traceback
    from api.services.bars_fetch import get_serve_layer, _mark_serve
    _log = logging.getLogger(__name__)
    _t0 = _time.perf_counter()
    # Reset the serve-layer thread-local at entry so a branch that doesn't set it
    # (index/breadth were intercepted before the tier-marking functions) can't report
    # a STALE label carried over from a previous request on this same anyio thread.
    _mark_serve("entry")
    # ⛔ (2026-11-27) ...and the PHASE MARKS with it. `_time_reset` ran only inside
    # `_get_bars_inner`, so a branch that never enters it (delisted, breadth, index...)
    # emitted the PREVIOUS request's `get_bars;dur=` marks from this reused thread: CPRX's
    # empty intraday answer carried a live serve's 39 ms phases and read as a cache hit.
    _bars_fetch._time_reset()
    response = None
    crashed = False
    # Path classification for the "server-include today's daily bar" append
    # below. Initialized here so the guard is safe even if the inner try raises
    # before these are assigned (a crash path serves a fault response, not a
    # daily payload, so the append is skipped anyway).
    _is_breadth = False
    _is_mkt_ind = False
    _is_seed = False
    _drec = None
    _meta_pre = None
    try:
        try:
            # The equity bar path doesn't serve cash-settled indexes — silently
            # returns empty bar arrays for SPX/NDX/VIX/RUT/DJX/XSP/XND. Route
            # these through yfinance instead (SPX → ^GSPC, etc.). Equity and ETF
            # tickers (SPY, TSLA, AAPL, ...) fall through to the existing equity
            # path unchanged.
            # DELISTED entity (dead company — Yahoo, Enron, Bear Stearns): serve its
            # FROZEN historical bars from an isolated path that fetches the provider symbol
            # date-clamped to the entity's trading life and caches under its distinct key.
            # This is what keeps a reused ticker (BSC = Bear Stearns 2003-08 AND a live ETN
            # now) from combining into one chart. Checked FIRST so a delisted key never
            # touches the live fetch path. A bare reused symbol (live 'BSC') is NOT in the
            # registry (Bear Stearns is 'BSC-OLD'), so the live ETN falls through unaffected.
            # UCT BREADTH pseudo-ticker (UCTA50 = % above 50-day MA, etc.): serve
            # close-to-close candles built from the daily breadth history instead of
            # any market-data provider. Checked FIRST so it never touches the live
            # fetch path (a UCT symbol has no provider and would 503). Membership
            # test — not a bare 'UCT' prefix — so a real ticker like UCTT is untouched.
            # MARKET INDICATOR (US:MCO, NAAIM, VIX9D, …): one more locally-served
            # family, same contract — `t` is 'YYYY-MM-DD', D/W/M only, no provider.
            #
            # ⛔⛔ CHECKED AFTER BREADTH AND BEFORE EVERYTHING ELSE, and the order is
            # load-bearing in BOTH directions. After breadth, because the 44 shipped
            # pseudo-tickers must answer exactly as they always have and no new
            # catalogue may shadow one. Before the index and live-fetch paths, because
            # a market indicator has no market-data provider and would 503 there.
            #
            # ⛔ MEMBERSHIP IS A REGISTRY LOOKUP, NEVER A SHAPE TEST. `US:MCO` is one
            # because `market_indicators.registry` contains that identity; `US:NOPE`
            # has the identical shape and is not. DORMANT rows (NYMO/NYSI/NAMO/NASI)
            # resolve to None here, so a symbol whose inputs do not exist yet cannot be
            # charted no matter what a stale client asks for.
            from api.services import breadth_symbols as _breadth_syms
            # (the order above, one copy: `_local_serve`; the device seed's delisted list reads it too)
            _is_breadth, _is_mkt_ind, _is_seed, _drec = _local_serve(ticker)
            if not (_is_breadth or _is_mkt_ind or _is_seed or _drec):
                # Bar contract: the series meta is read BEFORE the rows, so an answer's
                # rows are never older than the `series_rev` they carry.
                from api.services.bar_contract import snapshot_meta as _snap_meta
                _meta_pre = _snap_meta(ticker, tf, session)
            if _is_breadth:
                # Coarse label now; build_breadth_bars refines it to breadth-cache vs
                # breadth-build once the bars-layer cache lands (Phase 2).
                _mark_serve("breadth")
                response = PayloadResponse(content=web_store_payload("breadth", ticker, tf, bars, since=since, to=to))
            elif _is_mkt_ind:
                _mark_serve("market-indicator")
                response = PayloadResponse(content=web_store_payload("market_indicator", ticker, tf, bars))
            elif _is_seed:
                _mark_serve("pine-seed")
                response = PayloadResponse(content=web_store_payload("pine_seed", ticker, tf, bars))
            elif _drec:
                from api.services.bars_fetch import _get_delisted_bars_response
                # serve_as=ticker keeps a bare aliased symbol (e.g. "BSC") consistent with
                # what the client requested, while the record's provider+clamp isolate the era.
                response = _get_delisted_bars_response(_drec, tf, bars, serve_as=ticker)
            elif is_index(ticker):
                # Coarse label now; fetch_index_bars refines it to index-mem/index-sqlite
                # vs index-yf once caching + bars.db persistence land (Phase 1).
                _mark_serve("index")
                since_int = None
                if since:
                    try:
                        s = int(since)
                        # /api/bars accepts `since` in both seconds and ms across
                        # call sites; index_bars normalizes to seconds. Threshold
                        # at 10^10 (≈ year 2286 in seconds, but Jan 1971 in ms).
                        since_int = s // 1000 if s > 10_000_000_000 else s
                    except ValueError:
                        since_int = None
                data = fetch_index_bars(ticker, tf, bars, since_int)
                response = PayloadResponse(content=data)
            elif to:
                # Replay pre-cutoff window: bars ENDING AT `to`, served fast from SQLite.
                # ⭐ (2026-12-17) ...a window before its symbol's own run (a renamed company: ENOV at 2018, MAGN at
                # 2023) settles at once when the vendor holds nothing before the run (bars_symbol_since), never the
                # 20 s of warming 503s the gap rule needs to reach the same answer.
                from api.services import bars_symbol_since as _since
                response = _since.settled_window(ticker, tf, bars, to)
                if response is None:
                    response = _get_bars_to_response(ticker, tf, bars, to, warm=bool(warm))
            else:
                # Best-effort background warm (theme/watchlist prefetch, `warm=1`)
                # de-prioritizes under load: when the warm-serve slots are full it SHEDS
                # fast (a 503 the client re-tries), so it can never starve the chart the
                # user actually CLICKED — a non-warm request that always serves. This is
                # the fix for "open a theme → the stock you click takes 5-6s" (the flood
                # of ~20 holding warms was queueing ahead of the click on the shared pool).
                _warm_slot = False
                if warm:
                    _warm_slot = _bars_fetch._warm_serve_sem.acquire(blocking=False)
                    if not _warm_slot:
                        # Pool busy. Before shedding, try the CHEAP tiers (mem/SQLite):
                        # a warm that's already in bars.db costs the pool ~nothing, and
                        # shedding it defeats list pre-warming at MARKET OPEN — the
                        # busiest, most important moment — when the bars are already warm
                        # (the instant-symbol universe). Serve the cache hit; shed only a
                        # warm that would need an expensive cold provider fetch.
                        response = _bars_fetch.serve_warm_from_cache(ticker, tf, bars)
                        if response is None:
                            _mark_serve("warm-shed")
                            response = JSONResponse(
                                status_code=503,
                                content={"ticker": ticker.upper(), "tf": tf, "bars": [], "warming": True},
                            )
                            response.headers["Retry-After"] = "4"
                            # deliberate shed → edge passes it through (worker.js)
                            response.headers["X-Bars-Shed"] = "warm-shed"
                if response is None:
                    try:
                        if since:
                            response = _get_bars_since_response(ticker, tf, bars, since)
                        else:
                            response = _get_bars_inner(ticker, tf, bars)
                    finally:
                        if _warm_slot:
                            _bars_fetch._warm_serve_sem.release()
        except Exception as e:
            crashed = True
            _log.error(f"[bars] CRASH {ticker} tf={tf}: {e}\n{traceback.format_exc()}")

            # ⭐⭐ A MISSING TABLE IS NOT TRANSIENT, AND ON 2026-08-10 THAT COST A
            # WHOLE SESSION. `/data/bars.db` lost its `ohlcv` table mid-session;
            # `init_db()` runs only at STARTUP, so nothing recreated it and every
            # request 503'd with `error: "transient"` until a human restarted the
            # pod. The label was honest about the DOMINANT cause (the ~30 s inode
            # swap during `force_resync`) and wrong about this one: an operator
            # reading "transient" goes looking at rate limits, which is exactly
            # what happened, for twenty minutes, while charts were dead.
            #
            # ⭐ SO THE ONE CONDITION THAT CAN REPAIR ITSELF, DOES. `init_db()` is
            # `CREATE TABLE IF NOT EXISTS`, so it is idempotent and cannot touch a
            # healthy store; the retry then serves the request from the on-demand
            # fetch path. A total outage becomes one slow request.
            #
            # ⛔ ONCE PER COOLDOWN, NEVER PER REQUEST. An unauthenticated endpoint
            # feeds this, so without the throttle a broken store would turn every
            # chart load into a schema write — a repair storm on top of an outage.
            kind = _fault_kind(e)
            if kind == "schema-missing" and _try_schema_repair():
                try:
                    response = _get_bars_inner(ticker, tf, bars)
                    crashed = False
                    _log.warning("[bars] %s tf=%s: ohlcv was MISSING, schema "
                                 "recreated and the request was served", ticker, tf)
                except Exception as retry_e:      # noqa: BLE001
                    _log.error("[bars] %s tf=%s: schema repair did not help: %s",
                               ticker, tf, retry_e)
                    response = _fault_response(ticker, tf, kind)
            else:
                # ⚠️ THE LABEL NOW NAMES THE FAULT. `transient` still means what it
                # always meant — retry and keep the last-known bars — but a
                # malformed image says so, because that one needs a human and a
                # snapshot restore, not patience.
                response = _fault_response(ticker, tf, kind)

        # ── DEAD-TICKER-503 ─────────────────────────────────────────────────
        # Only the "looked everywhere, found nothing" 503 is downgraded. A
        # `crashed` 503 (the SQLite inode swap during force_resync) IS transient
        # for any symbol, carried or not, and keeps its Retry-After.
        if (not crashed and getattr(response, "status_code", 200) == 503
                and not _fetch_already_running(response)
                and not _is_carried(ticker)):
            _log.info("[bars] %s tf=%s: no data and not a carried symbol — "
                      "200 no_data instead of a transient 503", ticker, tf)
            response = _no_data_response(ticker, tf)

        # ── WARMING THAT CAN NEVER LAND ─────────────────────────────────────
        # ⛔ MEASURED ON PRODUCTION 2026-10-08/09: ZZQXV tf=D answered the warming
        # 503 on EVERY request, indefinitely — each request kicked a new cold fetch
        # that found nothing and promised "re-poll" again. The exemption above is
        # right while a fetch MIGHT land; once one has COMPLETED with every provider
        # answering "nothing" and none faulting, the promise is known to be empty.
        # Carried or not: a searchable symbol with no bars anywhere spins forever
        # just the same. A real-but-cold symbol (BFRG/SNGX/GDX) is never in that
        # cache — its fetch writes rows — so it keeps warming and then serves.
        if (not crashed and getattr(response, "status_code", 200) == 503
                and _fetch_already_running(response)
                and _bars_fetch.cold_negative(ticker, tf)):
            _log.info("[bars] %s tf=%s: cold fetch found nothing at any provider — "
                      "200 no_data instead of another warming 503", ticker, tf)
            response = _no_data_response(ticker, tf, reason=_bars_fetch.NO_PROVIDER_DATA_REASON)

        # Each augment below that changes the answer adds a stage: a field one of them adds
        # that cannot be encoded drops THAT step at render time (`_render_finished`).
        _stages = [("serve", response)]

        def _stage(label, resp):
            if resp is not _stages[-1][1]:
                _stages.append((label, resp))
            return resp

        # ── SERVER-INCLUDE TODAY'S DEVELOPING DAILY BAR (equity/ETF only) ────
        # The sealed daily history from the fetch/cache paths ends at the last
        # CLOSED session; today's forming daily bar is otherwise a SEPARATE
        # client-side append that lands a beat later and trips Lightweight
        # Charts' shift-on-new-bar — the "current candle loads one bar to the
        # right, then pops left" bug on nearly every switch/scroll. Making today
        # part of the /api/bars DATA means the client's `filteredBars` ALWAYS
        # contains it, so all 30+ framing sites frame for it with no client
        # timing/prewarm/reserve hack. Restricted to the live equity/ETF path:
        # index/breadth/delisted/replay(`to`) are left untouched, and the
        # snapshot helper self-limits to an OPEN regular session (returns None
        # pre-market / weekend / holiday) with a per-ticker ~8s TTL, so a
        # scan/warm storm can't fan out one provider call per request.
        if (tf == "D" and not to and not _is_breadth and not _is_seed and _drec is None
                and not is_index(ticker)
                and getattr(response, "status_code", 200) == 200):
            try:
                response = _stage("daily_today", _augment_daily_with_today(response, ticker))
            except Exception:
                pass  # never let the developing-bar append break a real serve

        # ⭐ RS RATING L10 — A CASH INDEX'S DAILY ANSWER ENDS AT TODAY'S SESSION TOO, built from
        # the index's own 5-minute bars (`index_bars.with_todays_session`). A SEPARATE block:
        # the equity append above is untouched, and this one runs for `is_index` only.
        if (tf == "D" and not to and is_index(ticker)
                and getattr(response, "status_code", 200) == 200):
            try:
                response = _stage("index_today", _augment_index_daily_with_today(response, ticker))
            except Exception:
                pass  # never let the developing-bar append break a real serve
        if (tf in ("W", "M") and not to and is_index(ticker)
                and getattr(response, "status_code", 200) == 200):
            response = _stage("index_period", _augment_index_period(response, ticker, tf))

        # ⭐⭐ THE PRODUCER FOR THE JS CLOCK SEAM. Runs on EVERY timeframe and after
        # the daily append, so the tri-state describes the bar the client will
        # actually see last. Additive: a field appears, nothing changes shape.
        if getattr(response, "status_code", 200) == 200:
            try:
                response = _stage("bar_close_state", _augment_with_bar_close_state(response, tf))
            except Exception:
                pass  # a decorative field must never break a chart serve

        # ⛔⛔ CURRENTNESS IS STATED, NEVER IMPLIED (2026-09-28). Every intraday answer
        # says whether its tail is current, provider-verified, or UNVERIFIED — so a
        # repair shed for capacity can no longer reach the client as a silent 200 that
        # looks exactly like a current chart. Same live-equity scope as the daily append.
        # ⭐ AND EVERY 200 CARRIES THE BAR CONTRACT (P1, 2026-11-11): complete_through,
        # developing, verified_through, grid, session, series_rev, cache_key — on every
        # tf and every serve branch, in the same single parse.
        if getattr(response, "status_code", 200) == 200:
            _live_equity = (not _is_breadth and not _is_mkt_ind and not _is_seed
                            and _drec is None and not is_index(ticker))
            try:
                response = _stage("contract", _augment_with_contract(
                    response, ticker, tf, session,
                    store_backed=_live_equity and get_serve_layer() != "yf-only",
                    tail_status=(_live_equity and not to), to=bool(to), meta=_meta_pre,
                    since_key=_since_key(since, tf), own_history_rev=is_index(ticker),
                    asked=(int(bars) if not since and not to else None)))
            except Exception:
                pass

        # Bars data must never be served from a stale browser/CDN cache. Server-side
        # caching (memory + SQLite + disk) handles correctness; HTTP-layer caching
        # would re-introduce phantom OHLC bars after a corruption fix ships.
        # ⭐ THE ONE SERIALIZATION of this answer (bars_payload): every step above passed the
        # dict along. Before `bars;dur` is read, so `dur` still covers the whole serve, and
        # reported on its own as `ser`. An ETH 60m read defers it (`_serve_eth_hourly`). An
        # unencodable field drops the step that added it (`_render_finished`).
        response, _ser_ms = _render_finished(_stages, ticker, tf, append_timing=False)
        response.headers["Cache-Control"] = "no-store, must-revalidate"
        response.headers["Pragma"] = "no-cache"
        # Server-Timing: expose server-compute ms + which cache tier served, so
        # cold vs warm (and cold-fetch vs inflight-wait vs disk) is observable in
        # prod devtools / curl — the cold path was previously unmeasured. Cheap:
        # one perf_counter diff + a thread-local read. `dur` is milliseconds.
        try:
            _dur_ms = (_time.perf_counter() - _t0) * 1000.0
            _st = f'bars;desc="{get_serve_layer()}";dur={_dur_ms:.1f}'
            # Behavior-neutral phase sub-metrics (see bars_fetch._time_ck) so a slow
            # first-view is localised to the exact phase in prod devtools/curl.
            try:
                from api.services.bars_fetch import get_serve_marks
                for _lbl, _ms in get_serve_marks():
                    _st += f', {_lbl};dur={_ms:.1f}'
            except Exception:
                pass
            if _ser_ms is not None:
                _st += f', ser;dur={_ser_ms:.1f}'
            response.headers["Server-Timing"] = _st
            # ⭐ (2026-11-27) A SLOW ANSWER NAMES ITSELF. A cold D2000 took 5.1 s on production and nothing on the pod
            # recorded why (only uvicorn's access line, aged out of `railway logs` within the hour). Any answer whose
            # server time passes SLOW_BARS_LOG_MS is logged with its key and every phase, so the next one can be read.
            if _dur_ms > SLOW_BARS_LOG_MS:
                _log.warning(f"[bars-slow] {str(ticker)[:16]} tf={tf} bars={bars} since={bool(since)} to={bool(to)} {_st}")
        except Exception:
            pass
        return response
    except Exception as outer_e:
        # Belt-and-suspenders: ensure no exception ever leaks past this handler
        # as a bare Starlette "Internal Server Error" 500. A leak here means
        # the inner except itself failed (e.g. JSONResponse construction race,
        # response.headers assignment on a partially-built object) — the SWR
        # retry path treats 5xx as transient, but 500 with plain-text body
        # was indistinguishable to operators from a real backend bug. 503 +
        # Retry-After keeps the recovery path the same as the inner except.
        _log.error(
            f"[bars] OUTER-CRASH {ticker} tf={tf}: "
            f"{type(outer_e).__name__}: {outer_e}\n{traceback.format_exc()}"
        )
        fallback = JSONResponse(
            status_code=503,
            content={"ticker": ticker.upper(), "tf": tf, "bars": [], "error": "transient"},
        )
        fallback.headers["Retry-After"] = "5"
        fallback.headers["Cache-Control"] = "no-store, must-revalidate"
        return fallback


# ── SEALED HISTORY (instant-charts Phase 5 — edge-cacheable) ──────────────────
# `/api/bars` must stay `no-store` because its last bar is TODAY's developing candle,
# and a stale copy after a corruption fix would show a wrong price. `/api/bars-history`
# serves ONLY the SEALED past (every bar whose period has fully closed) — which does not
# change intraday — so it can be cached at the CDN edge and in the browser. The client
# (a later step) fetches deep history from here (edge-served, ~instant everywhere) and the
# small live tail from `/api/bars` (origin, always fresh), then stitches them.
#
# This endpoint is ADDITIVE and dark: nothing calls it yet, so it cannot affect any
# current chart. It reuses `get_bars`'s full serve path (all the index/breadth/delisted
# intercepts + crash handling), then strips the developing period and re-stamps a public,
# self-healing cache header. v1 scope: D/W/M with date-string timestamps (the deep-history
# payloads that benefit most). Anything else (intraday, unix-ts index series, or a
# non-200) falls back to `no-store` so it is never edge-cached — safe by construction.
#: the body's `version` logic id. ⛔⛔ (review of #3053, H1) "1" stays the answer while the partial rule is OFF: an
#: unconditional bump changed every sealed answer's body at deploy for a rule that was not running. With
#: BARS_HISTORY_PARTIAL_UNTIL_DEEP_ENABLED=1 (read per request) the version is `_HISTORY_LOGIC_VERSION_PARTIAL` and
#: carries the served FIRST bar (`2.<first>.<last_sealed>`), so a store that later reaches deeper answers a new version.
#: ⚠️ `version` is a BODY field: the edge keys on the URL (tf, bars, d), so a cached copy rolls with `d`.
_HISTORY_LOGIC_VERSION = "1"
_HISTORY_LOGIC_VERSION_PARTIAL = "2"


def _partial_rule_on() -> bool:
    return os.environ.get("BARS_HISTORY_PARTIAL_UNTIL_DEEP_ENABLED") == "1"


def _period_start_iso(tf: str) -> str:
    """ISO date of the start of the CURRENT (still-developing) period for `tf`. A bar is
    'sealed' iff its date string is < this — i.e. its whole period has closed."""
    from datetime import timedelta
    from zoneinfo import ZoneInfo
    today = datetime.now(ZoneInfo("America/New_York")).date()
    if tf == "W":
        return (today - timedelta(days=today.weekday())).isoformat()   # Monday of this week
    if tf == "M":
        return today.replace(day=1).isoformat()
    return today.isoformat()


def calendar_last_sealed_day() -> str:
    """The last NYSE trading day strictly before today (ET), as YYYY-MM-DD: the daily `d` EVERY browser sends.

    The browser stamps its history request with the newest sealed bar of ITS tail (`lastSealedDate`,
    utils/barsHistorySplit.js), and the tail (/api/bars) holds yesterday's bar as soon as the session closes.
    The worker's deep store can lag a day behind after a restart (its D/W/M refresh is a ~13,000-symbol queue),
    so its own `last_sealed` cannot be the authority for which URL is the current one. Measured 2026-11-19
    02:20 ET: browsers asked d=2026-11-18 while the worker answered last_sealed=2026-11-17, so every daily
    history was served with the short 1 h cache and rebuilt on each cold edge (1-2 s), and the pre-warm sweep
    warmed the 11-17 URLs nobody asked for. "" if the calendar cannot answer.
    """
    from datetime import timedelta
    from zoneinfo import ZoneInfo
    from api.services import session_calendar as _sc
    day = datetime.now(ZoneInfo("America/New_York")).date() - timedelta(days=1)
    for _ in range(14):
        try:
            if _sc.is_trading_day(day):
                return day.isoformat()
        except Exception:  # noqa: BLE001 - the calendar never decides by raising
            return ""
        day -= timedelta(days=1)
    return ""


def _is_iso_date(t) -> bool:
    return isinstance(t, str) and len(t) == 10 and t[4] == "-" and t[7] == "-"


def _history_known_complete(sym: str, tf: str) -> bool:
    """Is the STORED (sym, tf) history known to reach the series' start, so a sealed answer may be cached as whole?
    True when the deep graft has landed (`deep_history_warm._already_deep`: a bar before the vendor's floor, or a
    post-floor series holding the full deep target), when the worker's deep warm PERSISTED that the series starts at
    (or before) its stored first bar (`history_complete`: "complete but short", a young listing; survives a restart),
    or when the stored first bar is the listing itself: within a week of the listing date in `bars_sanitize`'s CACHED
    corporate-action metadata (read only; a cold miss schedules its warm and reads as unknown). Anything else,
    including a series pinned to the vendor's floor (never grafted), is NOT known complete. A failed read is not known
    complete either."""
    try:
        from datetime import timedelta
        from api.services import deep_history_warm as _dhw
        if _dhw._already_deep(sym, tf):
            return True
        first = _bars_fetch._sqlite.get_first_ts(sym, tf)
        if first is None or _dhw._floor_pinned(sym, tf):
            return False
        from api.services import bars_sanitize as _bsan, history_complete as _hc
        s0 = str(int(first))
        first_d = datetime(int(s0[:4]), int(s0[4:6]), int(s0[6:])).date()
        ipo = str((_bsan._meta_cached(sym) or {}).get("ipo") or "")[:10]
        if _is_iso_date(ipo):
            # ⛔ (review of #3053, M2b) a known listing date OUTRANKS a proof: a store whose first bar is more than a week
            # after the listing is shallow, whatever a (clean but empty) vendor answer once proved.
            return first_d <= (datetime.strptime(ipo, "%Y-%m-%d").date() + timedelta(days=7))
        proven = _hc.proven_first(sym, tf)            # None when absent or past its TTL
        return proven is not None and int(first) <= proven
    except Exception:                      # noqa: BLE001 — unknown is not complete
        return False


def _kick_history_backfill(sym: str, tf: str) -> None:
    """Start the bounded, deduped deep warm for (sym, tf), on the WORKER only: the web pod never warms bars (the
    2026-08-31 OOM class). `kick_history_deep_warm`: the deep-fill semaphore, its marker set only once a slot is held,
    `warm_ticker_deep` for D, W AND M, and the persisted proof when the provider's answer proves the series' start."""
    if os.environ.get("WORKER_ENABLED") != "1":
        return
    try:
        _bars_fetch.kick_history_deep_warm(sym, tf)
    except Exception:                      # noqa: BLE001 — a warm never breaks a read
        pass


def _rebuild_vouches(sym: str) -> bool:
    """`bars_rebuild.vouches`, False when it cannot be asked (an answer nobody vouches for is not cached)."""
    try:
        from api.services import bars_rebuild as _reb
        return _reb.vouches(sym)
    except Exception:  # noqa: BLE001
        return False


def serve_bars_history(ticker: str, tf: str = "D", bars: int = 60000,
                       v: str = "", d: str = "", if_none_match: str = "", partial: bool = False):
    """Core serving logic for edge-cacheable SEALED history — SHARED by the web route
    (below) and the WORKER's origin route (worker_main._build_app). It reads only what is
    already stored in THIS process's bars.db (the worker's DEEP db when called there, the
    web's shallow tail when called on the web) and stamps the immutable/short cache headers
    so Cloudflare caches the deep response identically wherever the origin sits. READ-ONLY —
    never a provider fetch/write (that write-storm is the 2026-08-31 OOM class)."""
    if is_econ_symbol(ticker):
        return _econ_refusal(ticker)
    if is_fred_symbol(ticker):
        return _fred_refusal(ticker)
    tfu = (tf or "D").upper()

    def _no_store(resp):
        resp.headers["Cache-Control"] = "no-store"
        return resp

    if tfu not in ("D", "W", "M"):
        return _no_store(JSONResponse(content={
            "ticker": (ticker or "").upper(), "tf": tf, "bars": [], "sealed": False,
            "note": "history endpoint serves D/W/M only in v1 — use /api/bars for intraday",
        }))

    # 🔴 READ-ONLY — serve only what is ALREADY STORED; NEVER trigger a provider fetch/write.
    # Requesting deep history through the live serve path (get_bars) kicks a deep backfill
    # WRITE per symbol; a global pre-warm sweep of that would storm the single memory-tight
    # pod into an OOM mid-write → SQLite corruption (the 2026-08-31 incident). The WORKER
    # warms the deep D/W/M history into bars.db on its own volume; this endpoint only reads
    # it and lets Cloudflare cache it. An un-warmed symbol serves whatever depth is stored
    # (the client's live /api/bars tail still covers the recent range) — never a fetch.
    sym = (ticker or "").strip().upper()
    unvouched = False
    try:
        from api.services import breadth_symbols as _bsym
        if _bsym.is_breadth_symbol(sym):
            all_bars = (_bsym.build_breadth_bars(sym, tfu, bars) or {}).get("bars") or []  # cache-first, no provider
        elif _is_market_indicator(sym):
            # ⛔⛔ THE SAME BRANCH `/api/bars` HAS, IN THE SAME PLACE, AND ITS ABSENCE
            # HERE WAS THE WHOLE DEFECT. A market indicator has no rows in bars.db, so
            # without this it fell through to the `else` below, read an empty SQLite
            # result and served `bars: []` — a VALID, CACHEABLE 200 carrying nothing.
            # Every member chart painted blank while `/api/bars` had the data all along.
            #
            # ⚰️ TWO ENDPOINTS SERVE CHART HISTORY AND ONLY ONE WAS TAUGHT. Breadth is
            # branched in BOTH — which is exactly why `UCTA50` never broke — while the
            # new catalogue was added to `/api/bars` alone.
            from api.services.market_indicators import series as _mseries
            all_bars = (_mseries.build_bars(sym, tfu, bars) or {}).get("bars") or []
        elif _is_pine_seed(sym):
            # The third door (see `_is_pine_seed`): bars.db has no seed rows.
            from api.services import pine_seed_store as _seeds
            all_bars = (_seeds.build_bars(sym, tfu, bars) or {}).get("bars") or []
        elif is_index(sym):
            # Cash-settled indexes carry unix-ts + aren't date-sliceable here.
            return _no_store(JSONResponse(content={
                "ticker": sym, "tf": tfu, "bars": [], "sealed": False,
                "note": "index history not served by /api/bars-history",
            }))
        else:
            # PURE read — no fetch, no write; cut at an unproven gap like /api/bars (`read_newest`)
            rows = _bars_fetch.read_newest(sym, tfu, bars)
            all_bars = _fmt_sqlite_bars(rows, tfu, sym) if rows else []
            # ⛔ (2026-12-01) an answer this process cannot vouch for is never cached (`bars_rebuild.vouches`): the
            # worker served the STORED rows of rebuilt tickers, immutable for a year at the edge.
            unvouched = not _rebuild_vouches(sym)
            # ⛔⛔ (2026-11-28) A SHALLOW STORE IS NOT A WHOLE HISTORY. An un-warmed symbol "serves whatever depth is
            # stored", and that answer was stamped sealed + immutable for a year: the client held a short D/W/M
            # history as the complete one (a short chart; `historyComplete` read complete). Until the store is KNOWN
            # to reach the series' start the answer is `partial` (no-store, marked), and the worker starts its backfill.
            # ⛔ (review of #3053) BEHIND A FLAG until the proof backfill (`history_proof_backfill`) has proven >= 99% of
            # the stored series: unproven, a young listing would answer partial (and be re-asked) until its own warm.
            if not partial and _partial_rule_on() and not _history_known_complete(sym, tfu):
                partial = True
                _kick_history_backfill(sym, tfu)
    except Exception:
        return _no_store(JSONResponse(content={"ticker": sym, "tf": tfu, "bars": [], "sealed": False}))

    # Only date-string series (stocks/ETFs/breadth D/W/M) get the date-based sealed cut.
    # A non-iso last bar (or nothing stored) serves uncacheable rather than mis-slice.
    if all_bars and not _is_iso_date(all_bars[-1].get("t")):
        return _no_store(JSONResponse(content={"ticker": sym, "tf": tfu, "bars": all_bars, "sealed": False}))

    cutoff = _period_start_iso(tfu)
    sealed = [b for b in all_bars if _is_iso_date(b.get("t")) and b["t"] < cutoff]
    last_sealed = sealed[-1]["t"] if sealed else ""
    if _partial_rule_on():
        version = f"{_HISTORY_LOGIC_VERSION_PARTIAL}.{sealed[0]['t'] if sealed else ''}.{last_sealed}"
    else:
        version = f"{_HISTORY_LOGIC_VERSION}.{last_sealed}"

    payload = {
        "ticker": sym,
        "tf": tfu, "bars": sealed, "sealed": True,
        "version": version, "last_sealed": last_sealed, "count": len(sealed),
    }
    if partial:
        payload["partial"] = True
    out = JSONResponse(content=payload)
    if partial:
        # ⛔⛔ THE WEB'S OWN FALLBACK IS NEVER CACHED (2026-11-28). `partial` = the deep origin did not answer and this
        # is the WEB pod's store, which may be shallower than the deep one. Stamped like a deep answer it carried
        # `immutable` for a year under the very URL the deep history lives at, so the edge and every browser that saw
        # it would have kept the short history until the next sealed day. `no-store` and a marked body instead: the
        # next ask goes back to the origin. Rail: tests/test_bars_history_origin_fast.py.
        out.headers["Cache-Control"] = "no-store"
        out.headers["X-Bars-History"] = "partial"
        out.headers["Server-Timing"] = f'bars;desc="history-fallback";dur={len(sealed)}'
        return out
    if unvouched:
        # ⛔ (2026-12-01) the rebuilt history is switched on and THIS process has not loaded it (or not this ticker's
        # series): the body may be the stored rows the rebuild replaces on every other pod. Served (the chart still
        # draws), never cached: the next ask returns to the origin, which serves the rebuilt history once loaded.
        # Rail: tests/test_worker_rebuild_load.py.
        out.headers["Cache-Control"] = "no-store"
        out.headers["X-Bars-History"] = "unvouched"
        out.headers["Server-Timing"] = f'bars;desc="history-unvouched";dur={len(sealed)}'
        return out
    # Cache policy:
    #  • d matches the CURRENT sealed boundary  → IMMUTABLE, ~1 year. Safe because the date
    #    makes each day's URL unique: when a new trading day seals, the client (and the
    #    pre-warm sweep) request a NEW d → a NEW URL, so the cache self-refreshes with NO
    #    purge. Recent corrections are covered by the always-fresh /api/bars tail that the
    #    client merges over this history (the tail wins the overlap), so a stale sealed bar
    #    inside the tail window never reaches the user. This is what lets a global pre-warm
    #    stock Cloudflare Cache Reserve so no first-time user in any region hits the origin.
    #  • no d / stale d (the boundary moved since the client's tail)  → short public cache,
    #    so current data is never frozen for a year under a mismatched date. Backward-compat:
    #    older clients that don't send d keep the original 1h self-healing behavior.
    # ⛔ NOT FOR BREADTH. A breadth series' CONTENT can change under the same URL when its
    # authority switches (breadth_authority: V1 → V2 keeps `d`), so a year-long immutable copy
    # would splice pre-switch history under the fresh tail. Breadth series are cached server-side
    # anyway; a short public cache costs one cheap origin read.
    # ⛔ BREADTH-DERIVED MARKET INDICATORS TOO (US:MCO/MCS/AD/ZBT): they are recomputed from
    # `breadth_daily_ohlc` under the same authority, so a US switch changes their history under
    # an unchanged URL just the same. Left immutable, a browser kept V1 deep history under the
    # V2 tail with no request at all (prod 2026-10-01, transferSize 0).
    if _is_breadth_symbol(ticker) or _is_breadth_derived_indicator(ticker):
        # ⭐ REVALIDATE EVERY TIME, 304 ONLY ON AN IDENTICAL REPRESENTATION. `no-cache` lets the
        # browser and the edge keep the body but never reuse it unchecked; the ETag is the hash
        # of the exact payload + the breadth authority token, so V1 ↔ V2 (either direction), a
        # new sealed day or any value change can never be answered "unchanged".
        out.headers["Cache-Control"] = "no-cache"
        etag = _breadth_etag(out.body)
        out.headers["ETag"] = etag
        if if_none_match and etag in [t.strip() for t in if_none_match.split(",")]:
            from fastapi.responses import Response as _Resp
            return _Resp(status_code=304, headers={"ETag": etag, "Cache-Control": "no-cache"})
    elif d and last_sealed and (d == last_sealed or (
            # ⭐ D: the CURRENT boundary by the calendar, even when this store's newest sealed bar is older (a
            # worker catching up after a restart). The content then ends a day or two early; the browser's
            # always-fresh /api/bars tail covers those days, exactly as it covers a late correction (see the
            # policy above). Only ever the calendar's day, never a future or an older one.
            tfu == "D" and last_sealed < d and d == calendar_last_sealed_day())):
        out.headers["Cache-Control"] = "public, max-age=31536000, immutable"
    else:
        out.headers["Cache-Control"] = "public, max-age=3600, stale-while-revalidate=86400"
    out.headers["Server-Timing"] = f'bars;desc="history-read";dur={len(sealed)}'
    return out


# Lazy shared async client for the deep-history reverse-proxy (web → worker origin).
# Created on the first proxied cache MISS (rare — the edge serves the HITs). See the spec:
# docs/superpowers/specs/2026-08-31-edge-deep-history.
_bars_history_proxy_client = None


#: ⛔⛔ (2026-11-28) THE DEEP-HISTORY PROXY'S CIRCUIT BREAKER. With a hung worker every /api/bars-history request held a
#: web connection for up to httpx's 15 s read on the one shared AsyncClient (100-connection pool) before falling back
#: to the shallow store on the route's 8-thread limiter; at 500 members' retries (~17 req/s) the pool saturates. After a
#: proxy failure or timeout the proxy is SKIPPED for this many seconds: requests answer the shallow store at once
#: (still `partial`, never cached). Then ONE request probes (half-open): success closes it, failure re-opens it.
HISTORY_PROXY_BREAKER_SECONDS = float(os.environ.get("BARS_HISTORY_PROXY_BREAKER_SECONDS", "20"))
#: (review of #3067) CONSECUTIVE failures that open the breaker: one 15 s outlier must not shallow every member for the
#: whole window. A failed half-open probe re-opens it at once.
HISTORY_PROXY_BREAKER_FAILS = max(1, int(os.environ.get("BARS_HISTORY_PROXY_BREAKER_FAILS", "2")))
_history_breaker = {"open_until": 0.0, "probing": False, "fails": 0}
_history_breaker_lock = _threading.Lock()


def _history_proxy_allowed() -> bool:
    """May this request try the worker? Closed: yes. Open (inside the window): no. Half-open (the window over): only
    the ONE request that claims the probe; the others skip until its answer lands."""
    now = _time.monotonic()
    with _history_breaker_lock:
        until = _history_breaker["open_until"]
        if until <= 0.0:
            return True
        if now < until or _history_breaker["probing"]:
            return False
        _history_breaker["probing"] = True
        return True


def _history_proxy_succeeded() -> None:
    with _history_breaker_lock:
        _history_breaker["open_until"] = 0.0
        _history_breaker["probing"] = False
        _history_breaker["fails"] = 0


def _history_proxy_failed() -> None:
    """One more consecutive failure: the breaker opens at `HISTORY_PROXY_BREAKER_FAILS`, or at once when it was the
    half-open probe that failed. Always releases the probe."""
    with _history_breaker_lock:
        was_probe = _history_breaker["probing"]
        _history_breaker["probing"] = False
        _history_breaker["fails"] += 1
        if was_probe or _history_breaker["fails"] >= HISTORY_PROXY_BREAKER_FAILS:
            _history_breaker["open_until"] = _time.monotonic() + max(0.0, HISTORY_PROXY_BREAKER_SECONDS)


async def _history_via_proxy(ticker, tf, bars, v, d, origin):
    """The worker's answer through the breaker, or None (the caller serves the shallow store, marked partial): the
    breaker is open, the proxy raised or timed out, or the worker answered 5xx (a failure too, review of #3067).
    ⛔⛔ (review of #3067, H1) THE BOOKKEEPING IS IN `finally`. A probe claimed by `_history_proxy_allowed` and ended by
    a BaseException (asyncio.CancelledError when the client disconnects, likely: the edge aborts at 8 s while httpx waits
    15 s on a hung worker) left `probing` True forever, and every request skipped the worker for the process's life."""
    if not _history_proxy_allowed():
        return None
    ok = False
    try:
        resp = await _proxy_bars_history_to_worker(ticker, tf, bars, v, d, origin)
        if int(getattr(resp, "status_code", 200) or 200) >= 500:
            return None
        ok = True
        return resp
    except Exception:                      # noqa: BLE001 — worker unreachable/slow: the caller falls back
        return None
    finally:
        if ok:
            _history_proxy_succeeded()
        else:
            _history_proxy_failed()        # also on a BaseException, which then propagates


def _history_breaker_reset_for_tests() -> None:
    _history_proxy_succeeded()


async def _proxy_bars_history_to_worker(ticker, tf, bars, v, d, origin):
    """Forward a sealed-history request to the WORKER origin (its DEEP bars.db) and return the
    response verbatim — body + the immutable/short Cache-Control — so Cloudflare caches the
    DEEP response. The web pod never holds or fetches deep history; it only forwards a cache
    MISS to the worker (Railway private networking). On upstream error the CALLER falls back
    to the web's own shallow history — honest degradation, never a 5xx to the user/CDN."""
    import httpx
    from urllib.parse import quote as _quote
    from starlette.responses import Response as _Response
    global _bars_history_proxy_client
    if _bars_history_proxy_client is None:
        _bars_history_proxy_client = httpx.AsyncClient(
            timeout=httpx.Timeout(15.0, connect=3.0), follow_redirects=False)
    url = f"{origin}/api/bars-history/{_quote(ticker)}"
    # ⭐ (2026-12-01) THE WORKER'S GZIP PASSES THROUGH. The worker already answers gzipped with a length
    # (`gzip_with_length`); httpx used to DECODE it here and web then gzipped the same 100-900 KB again on its GIL.
    # The raw bytes are read undecoded (`aiter_raw`) and handed on with their Content-Encoding; `gzip_with_length`
    # leaves an encoded answer untouched, and `_proxied_history_answer` decodes only for a client that cannot take it.
    async with _bars_history_proxy_client.stream(
            "GET", url, params={"tf": tf, "bars": bars, "v": v, "d": d},
            headers={**bars_service_headers(), "accept-encoding": "gzip"}) as r:
        raw = b"".join([chunk async for chunk in r.aiter_raw()])
    # ⛔⛔ Same rule as the tier proxy above: a 401/403 from the WORKER means the
    # secret is misconfigured there, so it drops into the caller’s
    # fall-back-to-local path. The member gets the web’s shallow tail rather than
    # an error, and deep history returns the moment the secret is right.
    if r.status_code in (401, 403):
        raise RuntimeError(f"bars worker refused the service token ({r.status_code})")
    encoding = (r.headers.get("content-encoding") or "").strip().lower()
    if encoding == "deflate":
        import zlib as _zlib                      # decoded to plain bytes (zlib-wrapped or raw deflate)
        try:
            raw = _zlib.decompress(raw)
        except _zlib.error:
            raw = _zlib.decompress(raw, -15)
        encoding = ""
    elif encoding and encoding != "gzip":
        # ⛔ (review of #3564, N1) An encoding this proxy cannot pass through or decode (br, zstd, ...) must NEVER be
        # served as plain bytes: an immutable URL would be poisoned in the zone's cache for a year. It is a failure:
        # the caller falls back (the web's own history, marked partial, never cached).
        raise RuntimeError(f"bars worker answered an unsupported Content-Encoding: {encoding!r}")
    if encoding == "gzip" and r.status_code == 200:
        _check_gzip(raw)
    resp = _Response(content=raw, status_code=r.status_code,
                     media_type=r.headers.get("content-type", "application/json"))
    if encoding == "gzip":
        resp.headers["Content-Encoding"] = "gzip"
        resp.headers["Vary"] = "Accept-Encoding"
    # Preserve the cache directives so Cloudflare caches the worker's deep response identically.
    for _h in ("cache-control", "server-timing"):
        if _h in r.headers:
            resp.headers[_h] = r.headers[_h]
    return resp


def _check_gzip(raw: bytes) -> None:
    """(review of #3564) Belt and braces before an encoded body is passed through and cached: the gzip magic
    (1f 8b, deflate method 08) and a plausible ISIZE trailer (the uncompressed length mod 2**32, the last four
    bytes, little-endian: non-zero and no more than ~1,032x the compressed size, deflate's ceiling). Raises on a
    mismatch, so the caller falls back rather than caching a truncated or mislabelled body."""
    if len(raw) < 18 or raw[:3] != b"\x1f\x8b\x08":
        raise RuntimeError("bars worker's gzip body does not start with the gzip magic")
    isize = int.from_bytes(raw[-4:], "little")
    if isize == 0 or isize > len(raw) * 1032 + 64:
        raise RuntimeError(f"bars worker's gzip trailer is implausible (ISIZE {isize} for {len(raw)} bytes)")


# ⛔ (2026-11-25 wide sweep) /api/bars-history NEVER WAITS BEHIND /api/bars. A pure SQLite read of 173 sealed rows took
# 6.3 s of app time (Server-Timing `app=6325`; another of 8,454 rows took 294 ms): queueing, not work. The route took TWO
# hops through anyio's DEFAULT thread limiter (40 tokens), shared by every sync route: the sync `require_bars_access`
# dependency (FastAPI runs a sync dependency there) and the read itself. Under a warm flood that pool is full of
# `/api/bars` serves waiting on provider fetches, and the cheapest read on the pod queued behind them. Both hops, and the
# gzip (which ran on the event loop), now take this route's OWN limiter. Rail: tests/test_bars_history_own_pool.py.
BARS_HISTORY_THREADS = max(2, int(os.environ.get("BARS_HISTORY_THREADS", "8") or 8))
_history_limiters = __import__("weakref").WeakKeyDictionary()


def _history_limiter():
    """This route's own CapacityLimiter, one per event loop (a limiter belongs to the loop that made it)."""
    import asyncio as _asyncio
    import anyio as _anyio
    loop = _asyncio.get_running_loop()
    lim = _history_limiters.get(loop)
    if lim is None:
        lim = _history_limiters[loop] = _anyio.CapacityLimiter(BARS_HISTORY_THREADS)
    return lim


async def _history_thread(fn, *args, **kwargs):
    import anyio as _anyio
    from functools import partial as _partial
    return await _anyio.to_thread.run_sync(_partial(fn, *args, **kwargs), limiter=_history_limiter())


async def _history_thread_timed(fn, *args):
    """`fn(*args)` on THIS route's own pool: (its result, the ms it waited for a thread), as `_bars_thread` answers."""
    t0, waited = _time.perf_counter(), [0.0]

    def run():
        waited[0] = (_time.perf_counter() - t0) * 1000.0
        return fn(*args)
    return await _history_thread(run), waited[0]


# ⛔⛔ THE ORIGIN'S HISTORY SERVE: OWN LIMITER, ONE BUILD PER URL, A SHORT MEMO (2026-11-28 cloud sweep).
# Deep W/M history took 5-22 s of web app time (Server-Timing `app=`) on cold URLs while the same read costs 30-100 ms
# cold and 5-10 ms warm on a store copy, and the time did NOT follow the rows (CS: 0 rows, 12.3 s; VET W: 845 rows,
# 72 ms). Queueing, not work. The ORIGIN (the worker, `BARS_HISTORY_ORIGIN_URL`) served the route as a sync `def` with
# a sync gate: two hops through anyio's DEFAULT 40-token pool on a pod running ~40 threads (prewarm, deep warm, the
# history pre-warm sweep, uploads), and every concurrent ask of one URL rebuilt it. The same fix the web route got on
# 2026-11-25 (#2741), now on the origin side, plus:
#  - SINGLE-FLIGHT: concurrent asks of one (symbol, tf, depth, d, v, encoding) share ONE build on this loop.
#  - MEMO: the built (gzipped) answer is kept a short while, so a repeat (a second edge PoP, a browser without the edge
#    copy, the pre-warm sweep after a member) costs nothing. It can never outlive its own Cache-Control's meaning: an
#    IMMUTABLE answer is already frozen at the edge for a year under the same URL, a short one is public for an hour
#    anyway, and the key carries the ET day so a sealed-boundary move is a new key. `no-store`/`no-cache` answers
#    (breadth, refusals, errors) are never kept: only a `public` answer is.
_HISTORY_MEMO_TTL_IMMUTABLE_S = 900.0
_HISTORY_MEMO_TTL_SHORT_S = 60.0
_HISTORY_MEMO_MAX_BYTES = max(0, int(float(os.environ.get("BARS_HISTORY_MEMO_MB", "64") or 64) * 1024 * 1024))
_history_memo = __import__("collections").OrderedDict()   # key -> (expires_at, size, status, headers, body)
_history_memo_lock = _threading.Lock()
_history_memo_bytes = [0]
_history_inflight = __import__("weakref").WeakKeyDictionary()   # loop -> {key: Future}


def _history_memo_key(ticker, tf, bars, v, d, accept_encoding):
    from zoneinfo import ZoneInfo
    day = datetime.now(ZoneInfo("America/New_York")).date().isoformat()
    gz = "gzip" in (accept_encoding or "").lower()
    return (str(ticker or "").strip().upper(), str(tf or "D").upper(), int(bars), str(v or ""), str(d or ""), day, gz)


def _history_memo_get(key):
    now = _time.monotonic()
    with _history_memo_lock:
        hit = _history_memo.get(key)
        if hit is None:
            return None
        if hit[0] <= now:
            _history_memo.pop(key, None)
            _history_memo_bytes[0] -= hit[1]
            return None
        _history_memo.move_to_end(key)
        return hit


def _history_memo_put(key, resp):
    cc = (resp.headers.get("cache-control") or "").lower()
    body = getattr(resp, "body", None)
    # ONE test: only a `public` answer is kept. `no-store` (refusals, the web fallback) and `no-cache` (breadth) never
    # start with it; a second clause naming them could not be mutation-proved (it survived its mutant, 2026-11-28).
    if resp.status_code != 200 or not isinstance(body, (bytes, bytearray)) or not cc.startswith("public"):
        return
    ttl = _HISTORY_MEMO_TTL_IMMUTABLE_S if "immutable" in cc else _HISTORY_MEMO_TTL_SHORT_S
    size = len(body)
    if size > _HISTORY_MEMO_MAX_BYTES // 4:
        return
    headers = [(k, v) for k, v in resp.headers.items() if k.lower() != "content-length"]
    with _history_memo_lock:
        old = _history_memo.pop(key, None)
        if old is not None:
            _history_memo_bytes[0] -= old[1]
        _history_memo[key] = (_time.monotonic() + ttl, size, resp.status_code, headers, bytes(body))
        _history_memo_bytes[0] += size
        while _history_memo_bytes[0] > _HISTORY_MEMO_MAX_BYTES and _history_memo:
            _, ev = _history_memo.popitem(last=False)
            _history_memo_bytes[0] -= ev[1]


def _history_memo_clear():
    with _history_memo_lock:
        _history_memo.clear()
        _history_memo_bytes[0] = 0


def _history_from_memo(hit):
    from starlette.responses import Response as _Resp
    out = _Resp(content=hit[4], status_code=hit[2])
    for k, v in hit[3]:
        out.headers[k] = v
    return out


async def serve_bars_history_origin(ticker: str, tf: str = "D", bars: int = 60000, v: str = "", d: str = "",
                                    accept_encoding: str = ""):
    """THE ORIGIN ENTRY for `/api/bars-history` (worker_main and bars_api_main): `serve_bars_history` on this route's
    OWN limiter, gzipped there, one build per URL at a time, the answer memoized briefly (see the block above).
    Never waits on anyio's default pool and never on the event loop."""
    import asyncio as _asyncio
    key = _history_memo_key(ticker, tf, bars, v, d, accept_encoding)
    hit = _history_memo_get(key)
    if hit is not None:
        return _history_from_memo(hit)
    loop = _asyncio.get_running_loop()
    flights = _history_inflight.get(loop)
    if flights is None:
        flights = _history_inflight[loop] = {}
    fut = flights.get(key)
    if fut is not None:
        hit = await _asyncio.shield(fut)
        return _history_from_memo(hit) if hit is not None else await _history_build(ticker, tf, bars, v, d,
                                                                                     accept_encoding, key)
    fut = flights[key] = loop.create_future()
    try:
        resp = await _history_build(ticker, tf, bars, v, d, accept_encoding, key)
        body = getattr(resp, "body", None)
        shared = (_time.monotonic(), 0, resp.status_code,
                  [(k, val) for k, val in resp.headers.items() if k.lower() != "content-length"],
                  bytes(body)) if isinstance(body, (bytes, bytearray)) else None
        fut.set_result(shared)
        return resp
    except BaseException:
        if not fut.done():
            fut.set_result(None)   # a waiter builds its own: a failure is never shared
        raise
    finally:
        flights.pop(key, None)


async def _history_build(ticker, tf, bars, v, d, accept_encoding, key):
    def _serve_and_pack():
        return gzip_with_length(serve_bars_history(ticker, tf, bars, v, d), accept_encoding)
    resp = await _history_thread(_serve_and_pack)
    try:
        _history_memo_put(key, resp)
    except Exception:  # noqa: BLE001 - the memo is an optimisation, never a failure
        pass
    return resp


# `require_bars_access`, run on this route's own limiter (see BARS_HISTORY_THREADS). Built by
# `bars_auth.require_bars_access_on`, never by hand here: the factory calls the gate itself in a thread on the
# limiter it is given, and the auth auditors recognise its products by identity (a hand-built wrapper, which they
# could not see, turned master red with #2741).
require_bars_access_history = require_bars_access_on(lambda request: _history_limiter(), "require_bars_access_history")


@router.get("/api/bars-history/{ticker}")
async def get_bars_history(
    ticker: str,
    request: Request,
    _access: dict = Depends(require_bars_access_history),
    tf: str = Query(default="D", description="Timeframe: D, W, M (sealed history only)"),
    bars: int = Query(default=60000, ge=1, le=60000, description="Max sealed bars to return"),
    v: str = Query(default="", description="Version tag — for CDN cache-keying; the current value rides on the /api/bars response and this endpoint's body"),
    d: str = Query(default="", description="Last-sealed date (YYYY-MM-DD). When it matches the current sealed boundary, the response is IMMUTABLE (cached ~1y) — a new trading day mints a fresh d → a fresh URL, so it self-refreshes with no purge. Used by the client + the global pre-warm sweep to stock Cloudflare Cache Reserve."),
):
    """Edge-cacheable SEALED history for a symbol (Phase 5). D/W/M only in v1.

    EDGE ORIGIN ROUTING: when BARS_HISTORY_PROXY_ENABLED=1 and BARS_HISTORY_ORIGIN_URL is set
    (the worker's private URL), forward to the worker's DEEP bars.db so Cloudflare caches deep
    history worldwide without the web ever holding the 20 GB. Otherwise serve the web's own
    (shallow tail) history via serve_bars_history — the unchanged, backward-compatible path.
    See docs/superpowers/specs/2026-08-31-edge-deep-history."""
    ticker = index_alias(ticker)        # ⭐⭐ (2026-12-02) VIX spot by its formula spellings: the VIX chart's own bars
    if is_econ_symbol(ticker):
        return _econ_refusal(ticker)
    if is_fred_symbol(ticker):
        return _fred_refusal(ticker)
    _unserved = _unserved_read_refusal(ticker)   # (2026-12-01, lane D1) the sealed history: by name too
    if _unserved is not None:
        return _unserved
    ticker = _pair_alias(ticker)        # (2026-12-01, lane D1) CRYPTO:BTCUSD is the BTCUSD chart's own bars (history)
    # ⭐ (2026-12-01) ON A WEB FOLLOWER this route answers ONLY the plain proxied case: a stock's sealed history from the
    # bars worker's deep store, through this process's own breaker and limiter (both per process by design: a follower
    # holding its own breaker is harmless). Everything composed from leader-held stores (a currency pair, a market
    # indicator, breadth, a Pine seed) and the shallow fallback when the worker fails are the LEADER's: handed to it
    # unchanged (web_follower_proxy hand-off). The leader keeps serving every case exactly as before.
    from api.services import web_roles as _web_roles
    if _web_roles.is_follower():
        return await _bars_history_on_follower(ticker, request, _access, tf, bars, v, d)
    # A currency pair (see routers/crypto.py): for an admitted caller this route answers the
    # pair's settled bars from the web pod's own held series, uncached, and is never proxied.
    from api.routers import crypto as _crypto
    if _crypto.serves(ticker, _access):
        # off the event loop (a whole history is built and rendered), and waits for a cold pair's first build
        _resp, _ms = await _crypto.first_answer(_history_thread_timed, _crypto.pair_history_response, ticker, tf, bars)
        return _stamp_bars_wait(_resp, _ms)
    origin = os.environ.get("BARS_HISTORY_ORIGIN_URL", "").rstrip("/")
    fell_back = False
    # ⛔⛔ MARKET INDICATORS ARE NEVER PROXIED, for exactly the reason the hot-path proxy
    # excludes them (`_bars_proxy_should_route`): their stores — `cboe_indices.db`,
    # `naaim_series.db`, and the derivation over `breadth_daily_ohlc` — live on the WEB
    # pod, which is also where the boot refresh writes them. The bars worker has the deep
    # `bars.db` and nothing else, so it answers `bars: []` with a 200 and the chart paints
    # a blank canvas.
    #
    # ⚰️ THE THIRD SEAM OF THE SAME DEFECT, found only by asking production which ORIGIN
    # answered. `/api/bars` and `/api/bars-history` were both taught the branch, and this
    # proxy still sent the request somewhere the branch could not help. A capability that
    # depends on WHICH POD serves it has to be excluded at every routing decision, not
    # just the ones that look like routing.
    if origin and os.environ.get("BARS_HISTORY_PROXY_ENABLED", "0") == "1" \
            and not _is_market_indicator(ticker) and not _is_breadth_symbol(ticker) \
            and not _is_pine_seed(ticker):
        # ⛔ BREADTH TOO, for the same reason: a breadth pseudo-ticker's sealed history is
        # composed on the web pod (collector rows + the OHLC store + the breadth authority
        # seam), none of which the worker has. `/api/bars` already keeps breadth local.
        out = await _proxied_history_answer(ticker, tf, bars, v, d, origin, request, _access)
        if out is None:
            fell_back = True  # breaker open / worker failed: the web's own history at once, marked partial, never cached
        else:
            return out
    # ⛔ (2026-10-10) OFF THE EVENT LOOP. This handler is `async`, and `serve_bars_history` is
    # synchronous: a breadth / market-indicator build here (seconds, cold) froze every request
    # on the single web pod for its whole duration. Same threadpool `/api/bars` uses.
    # (2026-11-25) ...on this route's OWN limiter, never the default pool every sync route shares (see
    # BARS_HISTORY_THREADS), and gzipped there too, off the event loop.
    def _serve_and_pack(accept_encoding: str, inm: str):
        extra = {"partial": True} if fell_back else {}
        return gzip_with_length(serve_bars_history(ticker, tf, bars, v, d, if_none_match=inm, **extra),
                                accept_encoding)
    return await _history_thread(_serve_and_pack, request.headers.get("accept-encoding", ""),
                                 request.headers.get("if-none-match", ""))


async def _bars_history_on_follower(ticker, request, _access, tf, bars, v, d):
    """The follower's `/api/bars-history` (see `get_bars_history`): the worker's answer for a plain stock, else the
    leader's (the hand-off marker)."""
    from api.services import web_follower_proxy
    from api.routers import crypto as _crypto
    if _crypto.serves(ticker, _access):          # (2026-12-23) a coin: its own held series, when this process has it all
        from api.services import crypto_mirror
        tf_s = tf.strip().upper() if isinstance(tf, str) and tf.strip() else "D"

        def _coin():
            return (_crypto.pair_history_response(ticker, tf, bars) if crypto_mirror.bars_ok(ticker, tf_s)
                    else web_follower_proxy.hand_off_response())
        return await _history_thread(_coin)
    origin = os.environ.get("BARS_HISTORY_ORIGIN_URL", "").rstrip("/")
    plain = (origin and os.environ.get("BARS_HISTORY_PROXY_ENABLED", "0") == "1"
             and not _crypto.serves(ticker, _access) and not _is_market_indicator(ticker)
             and not _is_breadth_symbol(ticker) and not _is_pine_seed(ticker))
    if plain:
        out = await _proxied_history_answer(ticker, tf, bars, v, d, origin, request, _access)
        if out is not None:
            return out
    return web_follower_proxy.hand_off_response()


def _gunzipped(resp):
    """`resp` with its gzip body decoded and the encoding headers dropped (headers otherwise kept)."""
    import gzip as _gzip
    from starlette.responses import Response as _Resp
    headers = {k: v for k, v in resp.headers.items() if k.lower() not in ("content-length", "content-encoding")}
    return _Resp(content=_gzip.decompress(bytes(resp.body)), status_code=resp.status_code, headers=headers)


async def _proxied_history_answer(ticker, tf, bars, v, d, origin, request, access):
    """The worker's history, gzipped with its length on this route's limiter, or None (the breaker / a failure).

    ⭐ (2026-12-01) IT SAYS WHERE ITS TIME WENT. Production's /api/bars-history p95 at web sat in the 1-2.5 s bucket
    with ~88 origin reads a minute, and nothing on the answer could split the web queue from the worker from the
    compression: the worker's `bars;desc="history-read";dur=` is a BAR COUNT, not a time. Server-Timing now adds
    `hist-upstream` (the worker round trip, ms), `hist-wait` (waiting for this route's limiter), `hist-gzip` (the
    compression on the thread), and `hist-caller;desc=member|service` (a PUSH_SECRET caller, e.g. the pre-warm sweep).
    ⚠️ Cloudflare keeps these headers with the body: a cache HIT replays the FILL's numbers."""
    import time as _t
    t0 = _t.perf_counter()
    resp = await _history_via_proxy(ticker, tf, bars, v, d, origin)
    upstream_ms = (_t.perf_counter() - t0) * 1000.0
    if resp is None:
        return None
    accept = request.headers.get("accept-encoding", "")
    marks: dict = {}

    def pack():
        marks["start"] = _t.perf_counter()
        if (resp.headers.get("content-encoding") or "").lower() == "gzip" and "gzip" not in (accept or "").lower():
            out = _gunzipped(resp)            # the rare client that cannot take gzip gets plain bytes
        else:
            out = gzip_with_length(resp, accept)   # an already-gzipped worker answer passes through untouched
        marks["end"] = _t.perf_counter()
        return out
    queued = _t.perf_counter()
    out = await _history_thread(pack)
    caller = "service" if isinstance(access, dict) and access.get("via") else "member"
    stages = (f'hist-upstream;dur={upstream_ms:.1f}, hist-wait;dur={(marks["start"] - queued) * 1000.0:.1f}, '
              f'hist-gzip;dur={(marks["end"] - marks["start"]) * 1000.0:.1f}, hist-caller;desc="{caller}"')
    try:
        prior = out.headers.get("server-timing")
        out.headers["Server-Timing"] = f"{prior}, {stages}" if prior else stages
    except Exception:                                      # noqa: BLE001 - an instrument never costs the answer
        pass
    return out


# ⭐⭐ A LENGTH, OR CACHE RESERVE NEVER KEEPS IT (2026-11-19). Cloudflare's Cache Reserve (the
# persistent tier behind the edge) stores only responses that carry a Content-Length; a chunked
# response is refused (developers.cloudflare.com/cache/advanced-configuration/cache-reserve,
# eligibility). This route's IMMUTABLE answers went out chunked whenever the client asked for gzip,
# which Cloudflare always does: a middleware inside GZip re-streams the body in several messages, so
# GZipMiddleware takes its streaming branch and drops the length (measured against the origin: gzip
# -> `transfer-encoding: chunked`, no length; identity -> `content-length: 873380`). The deep daily
# history therefore lived only in the ordinary edge cache, which evicts it within hours: at 10:00 ET
# on 2026-11-19, 0 of 100 tickers the 04:00 sweep had stocked were still cached, and every first
# open of a daily chart paid the 2-3 s origin build again.
# The body is gzipped ONCE here, with its length; GZipMiddleware passes an already-encoded response
# through untouched (`content_encoding_set`), and the length survives to the client.
GZIP_WITH_LENGTH_MIN_BYTES = 1000


def gzip_with_length(resp, accept_encoding: str, *, level: int = 5):
    """`resp` gzipped with a Content-Length when the client accepts gzip and it is a 200 worth
    compressing; otherwise `resp` unchanged. Headers (Cache-Control, ETag, Server-Timing) carry over."""
    import gzip as _gzip
    from starlette.responses import Response as _Resp
    body = getattr(resp, "body", None)
    if (getattr(resp, "status_code", 0) != 200 or not isinstance(body, (bytes, bytearray))
            or len(body) < GZIP_WITH_LENGTH_MIN_BYTES
            or "gzip" not in (accept_encoding or "").lower()
            or "content-encoding" in resp.headers):
        return resp
    packed = _gzip.compress(bytes(body), compresslevel=level, mtime=0)
    headers = {k: v for k, v in resp.headers.items() if k.lower() not in ("content-length", "content-encoding")}
    out = _Resp(content=packed, status_code=200, headers=headers)
    out.headers["Content-Encoding"] = "gzip"
    out.headers["Content-Length"] = str(len(packed))
    vary = out.headers.get("vary", "")
    if "accept-encoding" not in vary.lower():
        out.headers["Vary"] = (vary + ", " if vary else "") + "Accept-Encoding"
    return out


@router.post("/api/admin/warm-universe")
def warm_universe(request: Request, tf: str = None, bars: int = 5000, tfs: str = None):
    """Kick off a background warm of the full ticker universe.

    Query params:
        tf:    legacy single-TF mode (e.g. tf=D). Used if tfs is not given.
        tfs:   comma-separated list of timeframes to warm in order
               (e.g. tfs=D,W,M,60,30,15,5,1). Defaults to all 8.
        bars:  bar count per ticker (default 5000)

    Returns immediately. Poll /api/admin/warm-universe-status for progress.

    Auth: Bearer PUSH_SECRET. Idempotent — rejects with 409 if a warm is
    already in progress.

    Only tickers THIS pod serves are warmed. ⚰️ The nightly 02:00 ET run kept
    re-downloading 3,639 daily histories into web long after bars-api served
    every chart (BARS_PROXY_PCT=100): nobody read them, and the website's loop
    was late by up to 6.3 s while it ran (2026-12-24 07:00-07:07Z).
    """
    _check_admin_auth(request)

    # Resolve TF list
    if tfs:
        tf_list = [t.strip() for t in tfs.split(",") if t.strip()]
    elif tf:
        tf_list = [tf]
    else:
        tf_list = list(_DEFAULT_WARM_TFS)

    with _warm_state_lock:
        if _warm_state["running"]:
            return JSONResponse(
                status_code=409,
                content={
                    "status": "already-running",
                    "started_iso": _warm_state["started_iso"],
                    "total": _warm_state["total"],
                    "done": _warm_state["done"],
                },
            )

    tickers = _build_universe_ticker_list()
    if not tickers:
        raise HTTPException(status_code=503, detail="Universe ticker list empty — breadth_monitor.db or cap_universe.json missing?")
    tickers = [t for t in tickers if _served_here(t)]
    if not tickers:
        return {"status": "not-needed", "total_tickers": 0, "total_jobs": 0, "estimated_minutes": 0,
                "detail": "the bars tier serves every chart; this pod's copy comes from the worker"}

    _threading.Thread(
        target=_cpu_pin.bg(_run_universe_warm_multi_tf),
        args=(tickers, tf_list, bars),
        daemon=True,
        name="warm-universe-runner",
    ).start()

    total_jobs = len(tickers) * len(tf_list)
    return {
        "status": "started",
        "tfs": tf_list,
        "bars": bars,
        "total_tickers": len(tickers),
        "total_jobs": total_jobs,
        "estimated_minutes": int(total_jobs * 5 / 4 / 60),
        "poll": "/api/admin/warm-universe-status",
    }


@router.post("/api/admin/warm-universe-stop")
def warm_universe_stop(request: Request):
    """Cancel an in-flight universe warm. Auth: Bearer PUSH_SECRET.

    Shuts down the bars-warm thread pool (cancelling pending tasks), then
    re-creates it so future warms can start cleanly. In-flight HTTP calls
    that have already been dispatched will finish — Python ThreadPoolExecutor
    can't interrupt them — but no new tasks will be picked up. The one stop
    (bars_fetch.stop_bars_warm_pool), shared with the process shutdown.
    """
    _check_admin_auth(request)
    # the status first (the stopped run loses its claim on it), then the pool (the runner's next submit raises)
    was_running = _bars_fetch.supersede_warm_run()
    _bars_fetch.stop_bars_warm_pool(reopen=True)
    return {"status": "stopped", "was_running": was_running}


@router.get("/api/admin/bars/bydate-index")
def bydate_index_status(_admin: dict = Depends(require_admin)):
    """State of `idx_ohlcv_daily_bydate` on THIS pod's bars.db and of its last build
    attempt. ADMIN. Plain `def` (threadpool): it reads the SQLite catalog."""
    from api.services import bars_bydate_index
    return bars_bydate_index.status()


@router.post("/api/admin/bars/bydate-index/build")
def bydate_index_build(_admin: dict = Depends(require_admin)):
    """The OWNER's door to the web-side by-date index build (incident 2026-10-02).

    Starts ONE background build and returns at once; a second call while one runs
    is refused, and the build itself gives up within a couple of seconds if another
    writer holds bars.db (retry later). ⚠️ While it runs (~13 min on the 31 GB store)
    it holds bars.db's write transaction and saturates the volume: run it at low
    traffic. Normally unnecessary -- the index ships with the R2 snapshot."""
    from api.services import bars_bydate_index
    return bars_bydate_index.trigger_build_async()


@router.get("/api/admin/reconciliation-status")
def reconciliation_status():
    """Return current state of the bars-reconciliation worker (no auth — read-only).

    Shows cycles completed, audits run, drift detected, rows auto-healed, plus
    the rolling ring buffer of the last 30 drift events. Use this to verify
    the safety net is alive AND to see at a glance which tickers/timeframes
    have been drifting (a cluster of failures on one tf is a signal to investigate
    that code path)."""
    from api.services import bars_reconciliation
    return bars_reconciliation.get_state()


@router.get("/api/admin/disk-status")
def disk_status(live: bool = False,
                _admin: dict = Depends(require_admin)):
    """Volume usage + the largest consumers on this pod's /data. ADMIN.

    🔴 THIS SAID "(no auth - read-only)". Read-only is not the same as harmless:
    the response NAMES every database on the volume by path and ranks them by
    size, so an anonymous caller learned the product's storage layout - which
    stores exist, and which are big enough to be worth attacking. `?live=1` also
    re-walks the whole volume on demand, a caller-controlled cost on the single
    web pod.

    Its two documented-no-auth siblings, `/api/admin/bars-stream-status` and
    `/api/admin/reconciliation-status`, are genuinely clean (counters only - no
    paths, no symbols, no universe size) and are deliberately LEFT OPEN. This is
    not a sweep of the family; it is the one member that leaks.

    Answers the question the 2026-07-23 incident could not: "what is actually
    eating the disk?" Per-feature guards only ever report on themselves, so the
    spool announced its own 4GB while 33GB of unpruned gap-fill backups next door
    went unmentioned for a week.

    `?live=1` re-walks the volume now instead of returning the watchdog's last
    periodic reading — slower, but authoritative right after you delete something.
    """
    from api.services import disk_watchdog
    out = disk_watchdog.get_status()
    if live:
        try:
            out["last_report"] = disk_watchdog.snapshot()
            out["live"] = True
        except Exception as e:
            out["live_error"] = str(e)
    return out


# ⭐ `GET /api/admin/bars-stream-status` lives in `api/routers/bars_stream_status.py` (2026-11-26): it is this file's only
# reader of the stream modules (bar_broadcaster, bar_stream, feed_client), and six callers import this module for
# `serve_bars`, which put the stream into flow-worker's import closure
# (tests/test_alert_taxonomy_price_level_projection.py).


@router.post("/api/admin/bars/regraft")
def bars_regraft(request: Request, payload: dict = Body(...)):
    """Re-fetch a NAMED list of tickers' deep D/W/M history through the store's own writer, on THIS pod
    (`api.services.bars_regraft`). A proven join replaces stored pre-floor rows; an unproven one is
    add-only. Auth: Bearer PUSH_SECRET. Body: {"tickers": [...] (at most 300), "tfs": ["D","W","M"],
    "dry_run": true (the DEFAULT: writes nothing, reports per-row effects), "interval_s": 5}.
    One job at a time (409 while one runs); poll GET /api/admin/bars/regraft-status."""
    _check_admin_auth(request)
    from api.services import bars_regraft as _rg
    code, out = _rg.start(payload)
    if code == 400:
        raise HTTPException(status_code=400, detail=out["detail"])
    return JSONResponse(status_code=code, content=out)


@router.get("/api/admin/bars/regraft-status")
def bars_regraft_status(request: Request):
    _check_admin_auth(request)
    from api.services import bars_regraft as _rg
    return _rg.status()


@router.get("/api/admin/warm-universe-status")
def warm_universe_status():
    """Return current progress of the universe warmer (no auth — read-only)."""
    with _warm_state_lock:
        snap = dict(_warm_state)
    if snap["started_at"]:
        elapsed = (_time.time() - snap["started_at"]) if snap["running"] else None
        snap["elapsed_seconds"] = elapsed
        if snap["done"] > 0 and snap["total"] > 0 and snap["running"]:
            rate = snap["done"] / (_time.time() - snap["started_at"])
            remaining = (snap["total"] - snap["done"]) / max(rate, 0.001)
            snap["eta_seconds"] = int(remaining)
    return snap


@router.get("/api/admin/audit-bars/{ticker}")
def audit_bars_endpoint(
    ticker: str,
    request: Request,
    tf: str = Query(default="30"),
    bars: int = Query(default=200, ge=1, le=2000),
):
    """Diff a ticker's cached bars against Polygon canonical.

    The Phase 2C verification keystone: ad-hoc proof that any chart
    matches authoritative source-of-truth. Returns a structured diff
    (per-bar field deltas, missing-from-cache list, missing-from-
    canonical list, pass rate) so an operator can answer "is this
    chart correct, and if not, where does it diverge?".

    Auth: Bearer PUSH_SECRET (same pattern as warm-universe). Read-only
    operation but Polygon API calls aren't free, so we gate it.
    """
    _check_admin_auth(request)
    from api.services.audit import audit_ticker
    result = audit_ticker(ticker, tf, bars)
    return result.to_dict()


@router.post("/api/admin/ticker-liveness")
def ticker_liveness_endpoint(request: Request, payload: dict = Body(...)):
    """Return {sym: bool} — is each ticker still trading, per Massive?

    The reliable liveness oracle for the theme-curation tool: it splits a theme
    holding that is absent from cap_universe into 'delisted' (drop/remap) vs
    'live but cap_universe just lacks it' (add to cap_universe). Local data
    sources (Finnhub /quote, yfinance, Finviz) are unreliable at scale — Massive
    is the dashboard's authoritative feed but its key is Railway-only, so this
    thin endpoint exposes the check.

    A ticker is 'live' when a FRESH daily-aggregates fetch (Massive, no cache)
    over the last ~12 calendar days returns at least one bar — i.e. it actually
    traded recently. Genuinely delisted names have no bars in a recent window
    (their data ends at the delisting date). The snapshot/quote endpoints were
    tried first and proved unreliable (they return data for only a subset of
    live large-caps), so the direct aggregates check is used instead.

    Body: {"tickers": ["AAPL", "AYX", ...]} (app/hyphen form).
    Returns: {"live": {"AAPL": true, "AYX": false, ...}, "checked": N}.
    Auth: Bearer PUSH_SECRET. Read-only, but Massive calls aren't free, so gated.
    """
    _check_admin_auth(request)
    syms = payload.get("tickers") if isinstance(payload, dict) else None
    if not isinstance(syms, list):
        raise HTTPException(status_code=400, detail='body must be {"tickers": [...]}')
    from concurrent.futures import ThreadPoolExecutor
    from datetime import datetime, timedelta
    from api.services import massive
    uniq = list(dict.fromkeys(s.upper() for s in syms if isinstance(s, str) and s))
    to_d = datetime.utcnow().date()
    from_d = (to_d - timedelta(days=12)).isoformat()
    to_s = to_d.isoformat()

    def _recent_bars(sym: str) -> bool:
        try:
            # get_agg_bars applies to_polygon_symbol internally + fetches fresh
            return bool(massive.get_agg_bars(sym, from_d, to_s))
        except Exception:
            return False

    live: dict[str, bool] = {}
    if uniq:
        with ThreadPoolExecutor(max_workers=8, initializer=_cpu_pin.to_background) as ex:
            for sym, is_live in zip(uniq, ex.map(_recent_bars, uniq)):
                live[sym] = bool(is_live)
    return {"live": live, "checked": len(uniq)}


@router.post("/api/admin/refresh-bars-all")
def refresh_bars_all_endpoint(
    request: Request,
    tf: str | None = Query(default=None,
        description="Optional timeframe to limit the wipe; omit for ALL timeframes"),
    confirm: str = Query(default="",
        description='Required confirmation token. Pass confirm="WIPE_EVERYTHING" to proceed.'),
):
    """Nuclear option: wipe ALL cached bars across the entire universe.

    Used after a systemic cache corruption event (e.g., today's incident
    where the >= fix is shipped but existing cache still contains stale
    pre-fix data). Clears every (ticker, tf) row from SQLite + every
    bars_cache JSON file + every in-memory cache key. Next user request
    on each chart triggers a fresh fetch from upstream which populates
    correctly under the new code paths.

    Cost: cache rebuild takes ~30 minutes as users browse, with each
    chart's first load slow. Acceptable trade for systemic clean state
    when the alternative is per-ticker manual refresh across hundreds
    of affected charts.

    Auth: Bearer PUSH_SECRET. Plus a confirm=WIPE_EVERYTHING query
    parameter as a second-factor against fat-fingering — this endpoint
    will trash an active production cache, the friction is intentional.
    """
    _check_admin_auth(request)
    if confirm != "WIPE_EVERYTHING":
        raise HTTPException(
            status_code=400,
            detail=(
                "Refusing to wipe without confirmation. Pass "
                "?confirm=WIPE_EVERYTHING to proceed. This is destructive."
            ),
        )

    from api.services import bars_sqlite as _bs
    from api.services.cache import cache as _mem
    import logging as _log
    import os as _os
    _logger = _log.getLogger(__name__)

    # Each layer is wrapped in its own try/except so a failure in one
    # doesn't sink the whole operation. The most common failure mode is
    # SQLite lock contention under heavy concurrent reads from chart
    # loads — we report what succeeded vs what didn't and let the
    # operator retry the failed parts.
    result = {
        "tf": tf or "ALL",
        "sqlite_rows_deleted": None,
        "sqlite_error": None,
        "disk_files_deleted": 0,
        "disk_error": None,
        "memory_keys_deleted": 0,
        "memory_error": None,
    }

    # SQLite — wipe via DROP/recreate on a one-off connection so we're
    # not bound by the thread-local connection's busy_timeout. DROP is
    # also dramatically faster than DELETE on a large ohlcv table (it
    # frees the pages instead of scanning + per-row deleting them).
    try:
        import sqlite3 as _sqlite3
        db_path = _os.path.join(_os.environ.get("DATA_DIR", "/data"), "bars.db")
        c = _sqlite3.connect(db_path, timeout=30)
        try:
            c.execute("PRAGMA busy_timeout=30000")  # 30s for this one op
            if tf is None:
                # Drop and recreate from scratch (fastest)
                row = c.execute("SELECT COUNT(*) FROM ohlcv").fetchone()
                row_count = row[0] if row else 0
                c.execute("DROP TABLE IF EXISTS ohlcv")
                c.commit()
                result["sqlite_rows_deleted"] = row_count
            else:
                # Targeted delete by tf
                cur = c.execute("DELETE FROM ohlcv WHERE tf=?", (tf,))
                c.commit()
                result["sqlite_rows_deleted"] = cur.rowcount
        finally:
            c.close()
        # Re-init so fresh connections see the table on next request.
        try:
            _bs.init_db()
        except Exception as _e:
            _logger.exception(f"[refresh-all] init_db after wipe failed: {_e}")
        # Bump epoch so all thread-local connections refresh against the
        # newly-recreated table on next use (otherwise they'd hold stale
        # handles to the dropped one).
        try:
            _bs.bump_db_epoch()
            _bs.bump_store_floor("bulk delete")
        except Exception:
            pass
    except Exception as e:
        _logger.exception(f"[refresh-all] sqlite wipe failed: {e}")
        result["sqlite_error"] = f"{type(e).__name__}: {e}"

    # Disk cache: walk the bars_cache directory, remove every JSON file.
    try:
        cache_dir = _os.path.join(_os.environ.get("DATA_DIR", "/data"), "bars_cache")
        if _os.path.isdir(cache_dir):
            for name in _os.listdir(cache_dir):
                if not name.endswith(".json"):
                    continue
                if tf is not None:
                    parts = name[:-5].split("_")
                    if len(parts) < 3 or parts[1] != tf:
                        continue
                try:
                    _os.remove(_os.path.join(cache_dir, name))
                    result["disk_files_deleted"] += 1
                except OSError:
                    pass
    except Exception as e:
        _logger.exception(f"[refresh-all] disk wipe failed: {e}")
        result["disk_error"] = f"{type(e).__name__}: {e}"

    # In-memory cache.
    try:
        result["memory_keys_deleted"] = _mem.delete_prefix("bars_")
        # Clear deep-history "complete" markers too — otherwise a wiped ticker
        # would serve its (now empty) SQLite rows as if they were full history.
        _mem.delete_prefix("histfull_")
    except Exception as e:
        result["memory_error"] = f"{type(e).__name__}: {e}"

    result["next_steps"] = (
        "Cache wiped. Next user requests trigger fresh fetches from "
        "upstream (Polygon canonical via Massive). Expect 30+ minute "
        "rebuild as charts are visited; first-loads are slow during "
        "that window. Re-run any chart that still looks wrong."
    )
    return result


@router.post("/api/admin/refresh-bars/{ticker}")
def refresh_bars_endpoint(
    ticker: str,
    request: Request,
    tf: str | None = Query(default=None,
        description="Optional timeframe; omit to wipe ALL timeframes for the ticker"),
):
    """Surgical refresh: wipe a ticker's cached bars across all three
    cache layers (SQLite, disk JSON, in-memory) so the next user request
    triggers a clean re-fetch from upstream.

    This is the operator hammer for "this chart is wrong, fix it now."
    The audit endpoint tells you what's broken; this endpoint fixes it.
    Pair them in a workflow:
      1. ``GET  /api/admin/audit-bars/SMCI?tf=30`` → confirms drift
      2. ``POST /api/admin/refresh-bars/SMCI?tf=30`` → wipes the cache
      3. user reloads chart → fetch path repopulates from canonical
      4. ``GET  /api/admin/audit-bars/SMCI?tf=30`` → confirms clean

    Auth: Bearer PUSH_SECRET. Idempotent — calling twice is fine, second
    call just deletes nothing.

    Returns a per-layer count of what was wiped, so an operator can
    verify the refresh actually had something to clean up."""
    _check_admin_auth(request)
    from api.services import bars_sqlite as _bs
    from api.services import bars_disk_cache as _disk
    from api.services.cache import cache as _mem

    sqlite_deleted = _bs.delete_bars(ticker=ticker, tf=tf)
    disk_deleted = _disk.delete(ticker=ticker, tf=tf)

    # In-memory cache keys: ``bars_{TICKER}_{tf}_{bars_count}``. We don't
    # know which bar-counts were cached, so wipe by prefix. If tf is
    # omitted, wipe every tf for the ticker (prefix is short enough).
    ticker_up = ticker.upper()
    mem_prefix = f"bars_{ticker_up}_{tf}_" if tf else f"bars_{ticker_up}_"
    mem_deleted = _mem.delete_prefix(mem_prefix)
    # Also clear the deep-history "complete" marker so a re-fetch actually
    # re-pulls full history instead of trusting the now-wiped SQLite rows.
    _mem.delete_prefix(f"histfull_{ticker_up}_{tf}" if tf else f"histfull_{ticker_up}_")

    return {
        "ticker": ticker_up,
        "tf": tf or "ALL",
        "sqlite_rows_deleted": sqlite_deleted,
        "disk_files_deleted": disk_deleted,
        "memory_keys_deleted": mem_deleted,
        "next_steps": (
            "Reload the chart (or call /api/bars/{ticker} directly) to "
            "trigger fresh fetch from upstream. Verify with "
            f"GET /api/admin/audit-bars/{ticker_up}"
        ),
    }
