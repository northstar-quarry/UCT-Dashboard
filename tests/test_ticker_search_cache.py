"""/api/ticker-search keeps the answer to a search text for a few seconds (2026-12-08).

Measured on production as a member: one type-ahead request cost 50-190 ms of the serving process, a chart's search
box asks once per keystroke, and that process also carries the live price streams. The rows for a text are the same
for every caller of the same kind, so they are kept per (text, limit, chip, entitled, economic switch).

What is pinned:
  * the second HTTP ask for a text does not search again; a different text, limit or chip does;
  * ⛔ entitlement is part of the key: an answer built for an entitled member is never handed to anyone else;
  * an answer made while the symbol index was still building is not kept;
  * the in-process caller (no Response) always computes;
  * TICKER_SEARCH_CACHE_S=0 keeps nothing; an answer is dropped after its seconds.
"""
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.routers import ticker_search as ts
from api.services import ticker_search_index as tsi


@pytest.fixture
def world(monkeypatch):
    calls = {"index": 0, "breadth": 0, "ready": True, "entitled": set()}

    def search(q, limit, types=None):
        calls["index"] += 1
        return [{"ticker": q.upper() + "X", "name": "X Corp", "type": "stock", "exchange": "NYSE", "entity_id": None}]

    def breadth(qq, limit):
        calls["breadth"] += 1
        return [{"ticker": "UCTA50", "name": "Above 50-day", "symbol_hit": False}]

    monkeypatch.setattr(tsi, "search", search)
    monkeypatch.setattr(tsi, "ready", lambda: calls["ready"])
    from api.services import breadth_symbols
    monkeypatch.setattr(breadth_symbols, "search", breadth)
    monkeypatch.setattr(ts, "_bars_entitled", lambda cookie: cookie in calls["entitled"])
    monkeypatch.setattr(ts, "_econ_enabled", lambda: False)
    from api.services.market_indicators import discovery
    monkeypatch.setattr(discovery, "search", lambda *a, **k: [])
    from api.services import delisted_registry
    monkeypatch.setattr(delisted_registry, "search", lambda *a, **k: [])
    from api import crypto_bars
    monkeypatch.setattr(crypto_bars, "mode", lambda: "off")
    from api.services import web_roles
    monkeypatch.setattr(web_roles, "is_follower", lambda: False)
    monkeypatch.setattr(ts, "_enqueue_name_backfill", lambda t: None)
    monkeypatch.setenv(ts._RESULT_TTL_ENV, "15")
    ts._RESULT_CACHE.clear()
    app = FastAPI()
    app.include_router(ts.router)
    yield calls, TestClient(app)
    ts._RESULT_CACHE.clear()


def _tickers(r):
    return [row["ticker"] for row in r.json()["results"]]


def test_the_second_ask_for_a_text_does_not_search_again(world):
    calls, c = world
    a = c.get("/api/ticker-search?q=nv")
    b = c.get("/api/ticker-search?q=nv")
    assert a.status_code == b.status_code == 200
    assert a.json() == b.json() and _tickers(a) == ["NVX"]
    assert calls["index"] == 1
    assert b.headers.get("X-Ticker-Universe") == a.headers.get("X-Ticker-Universe")   # the header is still sent


def test_another_text_limit_or_chip_is_its_own_answer(world):
    calls, c = world
    c.get("/api/ticker-search?q=nv")
    c.get("/api/ticker-search?q=nvd")
    c.get("/api/ticker-search?q=nv&limit=5")
    c.get("/api/ticker-search?q=nv&type=stock")
    assert calls["index"] == 4


def test_an_entitled_answer_is_never_handed_to_another_caller(world):
    calls, c = world
    calls["entitled"].add("paid")
    paid = c.get("/api/ticker-search?q=nv", cookies={"uct_session": "paid"})
    assert "UCTA50" in _tickers(paid)
    c.cookies.clear()
    anon = c.get("/api/ticker-search?q=nv")
    other = c.get("/api/ticker-search?q=nv", cookies={"uct_session": "free"})
    assert "UCTA50" not in _tickers(anon) and "UCTA50" not in _tickers(other)
    # ...and the entitled member still gets theirs, from the kept answer
    again = c.get("/api/ticker-search?q=nv", cookies={"uct_session": "paid"})
    assert "UCTA50" in _tickers(again)
    assert calls["breadth"] == 1


def test_an_answer_made_while_the_index_builds_is_not_kept(world, monkeypatch):
    calls, c = world
    calls["ready"] = False
    monkeypatch.setattr(ts, "_fallback_symbol_scan", lambda qq, limit: [{"ticker": "SCAN", "name": None, "type": "stock", "exchange": None, "entity_id": None}])
    assert _tickers(c.get("/api/ticker-search?q=nv")) == ["SCAN"]
    calls["ready"] = True
    assert _tickers(c.get("/api/ticker-search?q=nv")) == ["NVX"]


def test_the_in_process_caller_always_computes(world):
    calls, _c = world
    ts.ticker_search(q="nv", limit=20, type="", uct_session=None, response=None)
    ts.ticker_search(q="nv", limit=20, type="", uct_session=None, response=None)
    assert calls["index"] == 2


def test_zero_seconds_keeps_nothing(world, monkeypatch):
    calls, c = world
    monkeypatch.setenv(ts._RESULT_TTL_ENV, "0")
    c.get("/api/ticker-search?q=nv")
    c.get("/api/ticker-search?q=nv")
    assert calls["index"] == 2


def test_an_answer_is_dropped_after_its_seconds(world, monkeypatch):
    calls, c = world
    import time
    now = [1000.0]
    monkeypatch.setattr(time, "monotonic", lambda: now[0])
    c.get("/api/ticker-search?q=nv")
    now[0] += 14
    c.get("/api/ticker-search?q=nv")
    assert calls["index"] == 1
    now[0] += 2
    c.get("/api/ticker-search?q=nv")
    assert calls["index"] == 2


def test_the_store_is_bounded(world):
    _calls, c = world
    for i in range(ts._RESULT_MAX + 50):
        ts._result_put(("k", i), [], 15.0)
    assert len(ts._RESULT_CACHE) <= ts._RESULT_MAX
