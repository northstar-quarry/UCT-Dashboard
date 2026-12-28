"""A coin's price is told to the pages showing it the moment it changes (api/services/crypto_push.py, /api/stream/coins)."""
from __future__ import annotations

import asyncio
import json

import pytest
from fastapi import FastAPI

from api import crypto_bars
from api.bars_auth import require_bars_access
from api.routers import crypto_stream
from api.services import crypto_fmp_live as live
from api.services import crypto_mirror, crypto_push


@pytest.fixture(autouse=True)
def fresh(monkeypatch):
    monkeypatch.setenv("CRYPTO_BARS_ENABLED", "1")
    monkeypatch.setattr(crypto_bars, "is_pair", lambda s: crypto_bars.normalize(s) in ("BTCUSD", "ETHUSD"))
    watched = []
    monkeypatch.setattr(crypto_bars, "_live_watch", watched.append)
    monkeypatch.setattr(live, "healthy", lambda now=None: True)
    monkeypatch.setattr(crypto_push, "_spawn", lambda: None)       # the tests turn it by hand
    live._reset_for_tests()
    crypto_push._reset_for_tests()
    yield watched
    live._reset_for_tests()
    crypto_push._reset_for_tests()


def _listening(coro):
    return asyncio.run(asyncio.wait_for(coro, 10))


async def _look(view=False):
    n = crypto_push._turn(view)
    await asyncio.sleep(0)
    return n


def test_a_page_hears_of_its_own_coins_and_only_when_the_price_moved():
    async def go():
        live.record("BTCUSD", 100.0)
        btc, eth = crypto_push.listen(["BTCUSD"]), crypto_push.listen(["ETHUSD"])
        await _look()                                              # the feed is up: everyone is told that
        for o in (btc, eth):
            o.event.clear()
        assert (btc.take(), eth.take()) == ([], [])                # the price the page has just read is no news
        live.record("BTCUSD", 101.0)
        assert await _look() == 1
        assert btc.event.is_set() and not eth.event.is_set()
        assert (btc.take(), btc.take()) == (["BTCUSD"], [])
        live.record("BTCUSD", 101.0)
        assert await _look() == 0
    _listening(go())


def test_the_coins_listened_to_stay_viewed(fresh):
    async def go():
        crypto_push.listen(["BTCUSD", "ETHUSD"])
        await _look()
        assert fresh == []
        await _look(view=True)
        assert sorted(fresh) == ["BTCUSD", "ETHUSD"]
    _listening(go())


def test_a_page_is_told_when_the_feed_falls_behind(monkeypatch):
    async def go():
        o = crypto_push.listen(["BTCUSD"])
        await _look()
        assert crypto_push.live() is True
        o.event.clear()
        monkeypatch.setattr(live, "healthy", lambda now=None: False)
        await _look()
        assert o.event.is_set() and crypto_push.live() is False
    _listening(go())


def test_a_follower_takes_in_the_leaders_prices_first(monkeypatch):
    async def go():
        o = crypto_push.listen(["BTCUSD"])
        monkeypatch.setattr(crypto_mirror, "on_follower", lambda: True)
        monkeypatch.setattr(crypto_mirror, "current", lambda now=None: True)
        monkeypatch.setattr(crypto_mirror, "sync", lambda now=None: live.record("BTCUSD", 7.0))
        monkeypatch.setattr(live, "healthy", lambda now=None: False)      # the leader's own fact, not a follower's
        await _look()
        assert o.take() == ["BTCUSD"] and crypto_push.live() is True
    _listening(go())


def test_the_thread_ends_with_the_last_page_and_a_full_process_refuses(monkeypatch):
    async def go():
        monkeypatch.setattr(crypto_push, "MAX_LISTENERS", 1)
        o = crypto_push.listen(["BTCUSD"])
        assert crypto_push.listen(["ETHUSD"]) is None
        crypto_push.leave(o)
        await asyncio.to_thread(crypto_push._pump)                 # returns: nobody listens
        assert crypto_push.status() == {"listeners": 0, "coins": 0, "live": False, "told": 0}
        assert crypto_push.listen(["ETHUSD"]) is not None
    _listening(go())


def test_when_too_many_charts_ask_the_pages_are_told_less_often(monkeypatch):
    from api.services import crypto_live
    crypto_live._reset_for_tests()
    at = [1000.0]
    monkeypatch.setattr(crypto_live, "_now", lambda: at[0])
    assert crypto_push._wait_s() == crypto_push.PUMP_S
    for _ in range(int(crypto_live.LIVE_POLL_BUSY_PER_S * crypto_live.LIVE_POLL_WINDOW_S * 3)):
        crypto_live.live_poll_ms()
        at[0] += 1.0 / (crypto_live.LIVE_POLL_BUSY_PER_S * 1.5)
    assert crypto_live.live_poll_ms() == crypto_live.LIVE_POLL_BUSY_MS
    assert crypto_push._wait_s() == crypto_push.PUMP_BUSY_S
    at[0] += 60                                                    # everybody left: the last rate says nothing about now
    assert crypto_push._wait_s() == crypto_push.PUMP_S
    crypto_live._reset_for_tests()


def _app(access):
    app = FastAPI()
    app.include_router(crypto_stream.router)
    app.dependency_overrides[require_bars_access] = lambda: access
    return app


async def _open(app, query, until, got=None):
    """The stream's bytes, read until `until(text)`; then the page leaves. (status, text)."""
    gone, got, status = asyncio.Event(), [] if got is None else got, []

    async def receive():
        await gone.wait()
        return {"type": "http.disconnect"}

    async def send(m):
        if m["type"] == "http.response.start":
            status.append(m["status"])
        got.append(m.get("body", b""))
        if until(b"".join(got).decode()):
            gone.set()
    await app({"type": "http", "method": "GET", "path": "/api/stream/coins", "raw_path": b"/api/stream/coins", "root_path": "",
               "query_string": query.encode(), "headers": [], "scheme": "http", "http_version": "1.1", "asgi": {"version": "3.0"},
               "client": ("t", 1), "server": ("t", 80)}, receive, send)
    return status[0], b"".join(got).decode()


def test_the_stream_says_hello_then_names_what_changed_and_lets_go(monkeypatch):
    async def go():
        got = []

        async def moves():
            while b"hello" not in b"".join(got):
                await asyncio.sleep(0.01)
            live.record("BTCUSD", 5.0)
            await _look()
        task = asyncio.create_task(moves())
        status, text = await _open(_app({"role": "user"}), "pairs=btcusd,AAPL,BTCUSD", lambda t: 'data: ["BTCUSD"]\n' in t, got)
        await task
        assert status == 200
        first = text.split("\n\n")[0].split("\n")
        assert first[0] == "event: hello" and json.loads(first[1][6:]) == {"pairs": ["BTCUSD"], "live": False}
        assert 'event: status\ndata: {"live":true}' in text
        assert crypto_push._listeners == set()
    _listening(go())


@pytest.mark.parametrize("mode, access, query, status", [("1", {"role": "user"}, "pairs=AAPL", 400), ("0", {"role": "user"}, "pairs=BTCUSD", 404),
                                                         ("admin", {"role": "user"}, "pairs=BTCUSD", 404)])
def test_who_and_what_is_refused(monkeypatch, mode, access, query, status):
    monkeypatch.setenv("CRYPTO_BARS_ENABLED", mode)
    assert _listening(_open(_app(access), query, lambda t: False if not t else True))[0] == status
    assert crypto_push._listeners == set()


def test_a_follower_serves_it_and_a_deploy_does_not_wait_for_it():
    from api.services import web_follower_proxy as wfp
    assert "/api/stream/coins" in wfp.FOLLOWER_ROUTES
    assert wfp.is_feed("GET", "/api/stream/coins")
