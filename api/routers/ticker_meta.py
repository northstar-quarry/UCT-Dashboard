import logging

from fastapi import APIRouter, Response

from api import crypto_bars
from api.services import pine_financial_uct, reference_cache, route_lanes

from pydantic import BaseModel

from api.services.ticker_meta import get_ticker_meta, peek_ticker_meta
from api.services.ticker_ipo import get_ipo_date
from api.services import ticker_ipo as _ticker_ipo

_logger = logging.getLogger(__name__)
router = APIRouter()
# (2027-01-01) the day a stock first traded, for an indicator that reads it (`pine_financial_uct.read_listing`)
pine_financial_uct.listing_reader = get_ipo_date


# ⭐ (2026-12-01) The two per-symbol routes below are ASYNC wrappers over the unchanged sync bodies: each body runs on
# the `reference` lane, single-flighted per symbol (api/services/route_lanes.py), never on the shared default pool
# where the 50-member load test queued it behind every slow read. The sync functions stay callable as before.
@router.get("/api/ticker-meta/{ticker}")
async def ticker_meta_route(ticker: str, response: Response = None):
    t = (ticker or "").upper()
    pair = crypto_bars.stock_facts("meta", t)
    if pair is not None:
        return pair
    return await route_lanes.serve_split("reference", ("ticker-meta", t), ticker_meta, ticker_meta_follower,
                                         response=response, ticker=t)


def ticker_meta_follower(ticker: str, response: Response = None):
    """The follower's answer: the CACHED meta only (memory, then the fresh shared disk row), through the same tail
    as `ticker_meta`; anything else is the leader's (route_lanes.HAND_OFF)."""
    got = peek_ticker_meta(ticker.upper())
    if got is None:
        return route_lanes.HAND_OFF
    return ticker_meta(ticker, response, _get=lambda _t: got)


def ticker_meta(ticker: str, response: Response = None, _get=None):
    try:
        meta = (_get or get_ticker_meta)(ticker.upper())
    except Exception:
        _logger.warning("ticker_meta endpoint error for %s", ticker, exc_info=True)
        return {"name": None, "sector": None, "industry": None}
    # Wave-2 audit: an all-null answer for a symbol that is not a ticker carries the additive
    # `not_found` marker (api/services/symbol_presence.py). A provider failure (the except
    # above) never does -- that is "we could not read it", not "it does not exist".
    from api.services.symbol_presence import mark_if_empty
    empty = isinstance(meta, dict) and not any(
        meta.get(k) for k in ("name", "sector", "industry", "exchange"))
    if isinstance(meta, dict) and not empty:
        # A complete answer only. An empty one may be a provider that has not answered yet.
        reference_cache.allow(response, reference_cache.TICKER_META_S, reference_cache.TICKER_META_EDGE_STALE_S)
    return mark_if_empty(meta, ticker, empty)


# The most names one batch answers: a screen's first page and then some.
BATCH_MAX = 100


class TickerMetaBatchIn(BaseModel):
    tickers: list[str]


@router.post("/api/ticker-meta/batch")
def ticker_meta_batch(body: TickerMetaBatchIn):
    """The details the server ALREADY holds for many tickers, in one round-trip.

    A list's warm asked one request per stock. This answers every cached one and names the
    rest `missing`, never calling a provider: a cold name costs a provider round-trip, and a
    batch of them would serialise every one behind a single request. The client sends the
    missing names down the per-symbol route."""
    syms = list(dict.fromkeys((t or "").upper().strip() for t in (body.tickers or []) if t and t.strip()))[:BATCH_MAX]
    results, missing = {}, []
    for sym in syms:
        try:
            meta = crypto_bars.stock_facts("meta", sym) or peek_ticker_meta(sym)
        except Exception:
            _logger.warning("ticker_meta batch peek failed for %s", sym, exc_info=True)
            meta = None
        if meta is None:
            missing.append(sym)
        else:
            results[sym] = meta
    return {"results": results, "missing": missing}


@router.get("/api/ticker-ipo/{ticker}")
async def ticker_ipo_route(ticker: str, response: Response = None):
    t = (ticker or "").upper()
    pair = crypto_bars.stock_facts("ipo", t)
    if pair is not None:
        return pair
    return await route_lanes.serve_split("reference", ("ticker-ipo", t), ticker_ipo, ticker_ipo_follower,
                                         response=response, ticker=t)


def ticker_ipo_follower(ticker: str, response: Response = None):
    """The follower's answer: a cached FINAL first-trade answer only (exactly what `get_ipo_date` returns for one);
    a non-final or missing one is the leader's, which asks the vendor and kicks the resolve."""
    hit = _ticker_ipo.peek(ticker)
    # ...and one today's rule decided (`ticker_ipo.outdated`): an older one is the leader's, which resolves it once more
    if not (isinstance(hit, dict) and hit.get("first_trade_final") is True) or _ticker_ipo.outdated(hit):
        return route_lanes.HAND_OFF
    reference_cache.allow(response, reference_cache.TICKER_IPO_FINAL_S, reference_cache.TICKER_IPO_EDGE_STALE_S)
    return hit


def ticker_ipo(ticker: str, response: Response = None):
    """Official first-listing day (YYYY-MM-DD) or null. Powers the chart's
    first-bar 'IPO' badge: the badge shows only when the earliest loaded bar is at
    this date, so an absent/earlier list_date correctly reads as 'more history
    exists than is on screen'. Cheap + heavily cached (list_date is immutable)."""
    try:
        out = get_ipo_date(ticker.upper())
        if isinstance(out, dict) and out.get("first_trade_final") is True and not _ticker_ipo.outdated(out):
            # Only a FINAL first-trade day of today's rule is kept. Any other answer is re-asked (the page polls
            # it every 65 s) until the resolve lands.
            reference_cache.allow(response, reference_cache.TICKER_IPO_FINAL_S, reference_cache.TICKER_IPO_EDGE_STALE_S)
        return out
    except Exception:
        _logger.warning("ticker_ipo endpoint error for %s", ticker, exc_info=True)
        return {"symbol": ticker.upper(), "list_date": None}
