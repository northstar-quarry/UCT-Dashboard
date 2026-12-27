"""Currency pairs (BTCUSD and every FMP `XXXUSD` pair): the HTTP side of `api/crypto_bars.py`.

Dark behind `CRYPTO_BARS_ENABLED` (unset or 0 = off, `admin` = admins only, `1` = everyone
the chart-data gate admits). Three doors, one rule (`crypto_bars.allowed`):

  GET /api/crypto/pairs[?symbol=]  the pairs this caller may read (or the one named). It is how a page learns
                                   that `BTCUSD` is a currency pair: 404 means "treat it as
                                   any other symbol", which is what every page does today.
  GET /api/crypto/quote/{symbol}   the pair's quote, with the vendor's own time for the price.
  GET /api/crypto/rows?tickers=    the rows `/api/live-prices` gives these pairs (what a list asks while that fails).
  GET /api/bars/{symbol}           the chart's bars. That route lives in `routers/bars.py`;
                                   it hands an admitted pair to `pair_bars_response` below
                                   BEFORE its tier proxy and its stock/index serve, and
                                   everything else falls through untouched.
  GET /api/bars-history/{symbol}   the older, settled bars a chart reads on scroll-back; the
                                   same hand-off, to `pair_history_response`.

Off, the two routes here answer 404 to everyone (signed in or not), and `/api/bars/BTCUSD`
answers as it always has (the stock path, which carries no such stock).

⛔ THE BARS TIER AND THE EDGE. `bars-api` has no member identity, so a pair is served by the
web pod only. The Cloudflare Worker in front of `/api/bars/*` sends a stock-shaped symbol to
the tier first; the tier answers a pair with 501 (`bars_api_main._pair_handed_to_web`), which
the Worker's fall-back rule (any 5xx that is not a deliberate 503 shed) sends to web at once.
No Worker change and no Worker deploy: `tests/test_crypto_bars.py` pins both halves. In-process
callers of `bars.serve_bars` (Discord charts, the symbol resolver) do not come through here and
see a pair as an unknown symbol, as today.
"""
from __future__ import annotations

import asyncio
import time

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import JSONResponse

from api import crypto_bars
from api.bars_auth import require_bars_access


def _armed() -> None:
    """Off answers 404 to everyone, before any sign-in check: the route does not exist."""
    if not crypto_bars.enabled():
        raise HTTPException(status_code=404, detail="Not found")


router = APIRouter(prefix="/api/crypto", tags=["crypto"], dependencies=[Depends(_armed)])


def _no_store(resp: JSONResponse) -> JSONResponse:
    resp.headers["Cache-Control"] = "no-store, must-revalidate"
    resp.headers["Pragma"] = "no-cache"
    return resp


def _on_follower() -> bool:
    from api.services import web_roles
    return web_roles.is_follower()


def _to_leader():
    """A web follower's "not mine" (`web_follower_proxy` hands the same request to the leader)."""
    from api.services import web_follower_proxy
    return web_follower_proxy.hand_off_response()


def serves(ticker, access) -> bool:
    """Should the bars routes hand this request to this module? Only an exact pair, for a
    caller the switch admits. With the switch off this is False for everything."""
    return crypto_bars.is_pair(ticker) and crypto_bars.allowed(access)


def pair_bars_response(ticker, tf="D", bars=200, since="", to="") -> JSONResponse:
    """`/api/bars/{pair}` for an admitted caller. Never cached by a browser or the edge."""
    status, body = crypto_bars.serve_bars(ticker, tf, bars, since, to)
    resp = JSONResponse(status_code=status, content=body)
    if status == 503:
        resp.headers["Retry-After"] = "3"
        resp.headers["X-Bars-Shed"] = "warming"
    return _no_store(resp)


async def first_answer(run, fn, ticker, tf, *args, to=None, wait_s=None):
    """`fn(ticker, tf, *args)` through `run` (the bars route's own thread hop: (result, ms waited)); when a better
    answer is about to land (`crypto_bars.catching_up`), wait for it on the event loop, at most
    `crypto_bars.FIRST_ANSWER_WAIT_S`, and answer once more. No thread is held while waiting, and a pair somebody is
    already viewing never waits. ⭐ (2026-12-23) Why: a coin's first chart was drawn two candles short."""
    resp, ms = await run(fn, ticker, tf, *args)
    if not crypto_bars.catching_up(ticker, tf, to):
        if resp.status_code != 503:
            return resp, ms
        # "warming", and nothing is running any more: the read landed between that answer and this look
        again, more = await run(fn, ticker, tf, *args)
        return again, ms + more
    deadline = time.monotonic() + (crypto_bars.FIRST_ANSWER_WAIT_S if wait_s is None else wait_s)
    while time.monotonic() < deadline and crypto_bars.catching_up(ticker, tf, to):
        await asyncio.sleep(0.03)
    again, more = await run(fn, ticker, tf, *args)
    return again, ms + more


def pair_history_response(ticker, tf="D", bars=60000) -> JSONResponse:
    """`/api/bars-history/{pair}`: the pair's SETTLED bars, every bar whose own UTC bucket has
    ended. A chart opens on the newest 600 bars of `/api/bars` and reads the older ones here
    when the member scrolls back (`useLegacyChartBars` merges only an answer marked
    `sealed`); answering nothing here ended a pair's daily chart about 20 months back.

    The same held series as `/api/bars` (`crypto_bars.serve_bars`): never a vendor wait. The
    forming bar is left to `/api/bars`. Never cached by a browser or the edge, unlike a
    stock's sealed history: the switch can be turned off."""
    tf_s = tf.strip().upper() if isinstance(tf, str) and tf.strip() else "D"
    try:
        want = max(1, int(bars))
    except (TypeError, ValueError):
        want = 60000
    status, body = crypto_bars.serve_bars(ticker, tf_s, want + 1)
    if status == 503:
        resp = JSONResponse(status_code=503, content=body)
        resp.headers["Retry-After"] = "3"
        resp.headers["X-Bars-Shed"] = "warming"
        return _no_store(resp)
    settled = list(body.get("bars") or [])
    if settled and body.get("newest_bar_is_forming"):
        settled = settled[:-1]
    settled = settled[-want:]
    out = {"ticker": crypto_bars.asked(ticker), "tf": tf_s, "bars": settled,
           "sealed": bool(settled), "last_sealed": settled[-1]["t"] if settled else "",
           "count": len(settled), "source": crypto_bars.source_of(ticker)}
    if not settled and body.get("reason"):
        out["reason"] = body["reason"]
    return _no_store(JSONResponse(content=out))


#: The kinds of read `standin_answer` knows: the last part of the private route's path -> the function behind it.
STANDIN_KINDS = ("bars", "bars-history")
#: How long it waits for a coin's first read: longer than web does, because here nothing older is held to show meanwhile.
STANDIN_WAIT_S = 3.0


async def standin_answer(headers, kind, ticker, tf="D", bars=200, since="", to="") -> JSONResponse:
    """bars-api answers a coin while web cannot (`bars_api_main`, `/internal/coin/{kind}/{ticker}`).

    ⭐⭐ (2026-12-25, measured on production) A release restarts web; coin charts failed for 26 s (16 reads: 502 or no
    answer) while the same reads of a stock did not fail once, because the edge asks bars-api for those. A coin the
    browser had not opened before said "Failed to load chart". The edge (`edge/bars-edge-router/coins.js`) still asks web
    first, and this only when web fails or is stuck.

    ⛔ FOR THE EDGE ALONE. This server is public and knows no member, so the caller must prove it is our Worker
    (`tier_origin_gate`: the shared secret), and the Worker asks only for a member whose entitlement it verified.
    Anything else is a 404, also when no secret is configured. `/api/bars/{pair}` here still answers 501.
    The candles are FMP's own, read when asked and kept on this server's disk; the newest follows the live price
    (`crypto_standin`: the feed starts with the first ask). What traded in the minutes before that ask and is not in FMP's
    candles yet is missing, and `partial_from` tells the page which candles those are."""
    from api.services import tier_origin_gate
    if tier_origin_gate.classify(headers) != "edge":
        return _no_store(JSONResponse(status_code=404, content={"detail": "Not found"}))
    return await standin_bars(kind, ticker, tf, bars, since, to)


async def standin_bars(kind, ticker, tf="D", bars=200, since="", to="") -> JSONResponse:
    """`standin_answer` for a caller already proven (the edge, or a process of this server handing its ask over)."""
    if kind not in STANDIN_KINDS or not crypto_bars.handoff_candidate(ticker):
        return _no_store(JSONResponse(status_code=404, content={"detail": "Not found"}))
    import anyio

    from api.services import crypto_standin
    crypto_standin.arm()
    if crypto_standin.web_only(ticker):
        return _no_store(JSONResponse(status_code=503, content={"detail": "web alone has this coin"}))

    async def run(fn, *args):
        t0 = time.monotonic()
        return await anyio.to_thread.run_sync(lambda: fn(*args)), (time.monotonic() - t0) * 1000.0
    if kind == "bars":
        resp, _ms = await first_answer(run, pair_bars_response, ticker, tf, bars, since, to, to=to, wait_s=STANDIN_WAIT_S)
    else:
        resp, _ms = await first_answer(run, pair_history_response, ticker, tf, bars, wait_s=STANDIN_WAIT_S)
    resp.headers["X-Bars-Served-By"] = "coin-standin"
    return resp


async def standin_prices(kind, symbol="", tickers="") -> JSONResponse:
    """The board, a header's quote, a list's rows or "is this a pair" while web restarts (`crypto_standin`), for a caller
    already proven."""
    from api.services import crypto_standin
    status, body = await crypto_standin.answer(kind, symbol, tickers)
    resp = _no_store(JSONResponse(status_code=status, content=body))
    resp.headers["X-Bars-Served-By"] = "coin-standin"
    return resp


@router.get("/pairs")
def pairs(access: dict = Depends(require_bars_access), symbol: str = Query(default="", max_length=32)):
    """Every pair this caller may read, or with `symbol=` that one pair (`pairs: []` when it is
    not one): a chart asks about the symbol it shows, not for the whole ~2,000-row list."""
    if not crypto_bars.allowed(access):
        raise HTTPException(status_code=404, detail="Not found")
    one = symbol.strip() if isinstance(symbol, str) and symbol.strip() else None
    if _on_follower() and (one is None or not crypto_bars.is_pair(crypto_bars.normalize(one))):
        return _to_leader()                       # the whole list is ranked by the leader's market read; and a No is its
    return _no_store(JSONResponse(content={"pairs": crypto_bars.pairs_public(one),
                                           "source": crypto_bars.source_of(one) if one else crypto_bars.SOURCE}))


@router.get("/markets")
def markets(access: dict = Depends(require_bars_access)):
    """The Terminal's crypto market board (`crypto_board.board`): the biggest coins by market
    value, each with its pair, price and move since 00:00 UTC. Never waits on a vendor."""
    if not crypto_bars.allowed(access):
        raise HTTPException(status_code=404, detail="Not found")
    from api.services import crypto_board
    return _no_store(JSONResponse(content=crypto_board.board()))


@router.get("/rows")
def rows(access: dict = Depends(require_bars_access), tickers: str = Query(..., max_length=6000)):
    """The rows `/api/live-prices` gives these pairs, and nothing for a symbol that is not one. A list asks here only when
    that poll fails: this path is the one the edge can have answered by bars-api while web restarts."""
    if not crypto_bars.allowed(access):
        raise HTTPException(status_code=404, detail="Not found")
    from api.services.crypto_rows import pair_rows
    names = list(dict.fromkeys(t.strip().upper() for t in tickers.split(",") if t.strip()))[:250]
    return _no_store(JSONResponse(content=pair_rows([t for t in names if crypto_bars.is_pair(t)])))


@router.get("/quote/{symbol}")
def quote(symbol: str, access: dict = Depends(require_bars_access)):
    if not crypto_bars.allowed(access) or not crypto_bars.is_pair(symbol):
        raise HTTPException(status_code=404, detail="Not found")
    if _on_follower():
        from api.services import crypto_mirror
        if not crypto_mirror.quote_ok(symbol):
            return _to_leader()
    return _no_store(JSONResponse(content=crypto_bars.quote(symbol)))
