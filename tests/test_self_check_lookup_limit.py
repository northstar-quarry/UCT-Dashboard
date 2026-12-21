"""(2026-12-12, canary breadth-004: 65 s inside our own server with no model call) The door's self-check reads other symbols
from what this server HOLDS, and for at most ``LOOKUP_LIMIT_S`` in all. No network, no rebuild, no refresh started behind it.

Run ONLY this file:  python -m pytest tests/test_self_check_lookup_limit.py -q
"""
from __future__ import annotations

import socket
import threading
import time

import pytest

from api import index_bars
from api.routers import bars as route
from api.services import breadth_live_universes as blu
from api.services import breadth_published, breadth_symbols as bs, door_self_verify as dsv, door_verify_engine as dve
from api.services import data_sync, held_only, single_flight, ticker_meta
from api.services.market_indicators import producers


def rows(n=200):
    return [{"t": f"2025-{1 + i // 28:02d}-{1 + i % 28:02d}", "o": 10.0 + i, "h": 11.0 + i, "l": 9.0 + i, "c": 10.0 + i, "v": 0}
            for i in range(n)]


@pytest.fixture
def started(monkeypatch):
    """Every connection, every thread but the lookup's own, and every inline build: recorded and refused."""
    seen: list = []

    def refuse(what):
        def f(*a, **k):
            seen.append((what, str(a[0])[:60] if a else ""))
            raise OSError(f"{what}: refused by the test")
        return f
    monkeypatch.setattr(socket.socket, "connect", refuse("connect"))
    monkeypatch.setattr(socket, "getaddrinfo", refuse("dns"))
    monkeypatch.setattr(single_flight, "run", refuse("inline build"))
    start = threading.Thread.start

    def only_the_lookup(self):
        if self.name != "door-lookup":
            seen.append(("thread", self.name))
            return None
        return start(self)
    monkeypatch.setattr(threading.Thread, "start", only_the_lookup)
    monkeypatch.setattr(bs._bg_pool, "submit", lambda *a, **k: seen.append(("rebuild", "breadth pool")))
    return seen


def held_breadth(monkeypatch):
    """`NYSE:NETHL` held, stale, and the live engine cold: the state a fresh process is in."""
    monkeypatch.setattr(route, "serve_family", lambda t: ("breadth_published", t))
    monkeypatch.setattr(breadth_published, "library_refusal", lambda s: None)
    monkeypatch.setattr(breadth_published, "library_row", lambda s: {"symbol": s, "metric": "nethl", "universe": "nyse"})
    monkeypatch.setattr(bs, "resolve", lambda s, *a: {"symbol": s, "metric": "nethl", "universe": "nyse"})
    monkeypatch.setattr(bs, "_disk_load", lambda s: {"sym": s, "key": "old", "saved_at": 0, "series": rows()})
    monkeypatch.setattr(bs, "_breadth_cache", type(bs._breadth_cache)())
    monkeypatch.setattr(blu, "serving", lambda: True)
    monkeypatch.setattr(blu, "_stale", lambda: True)


@pytest.mark.parametrize("key", ["NYSE:NETHL", "NASDAQ:NETHL"])
def test_a_held_breadth_series_is_read_and_nothing_is_started_behind_it(monkeypatch, started, key):
    held_breadth(monkeypatch)
    got = dsv.Lookup().ask([], dsv.read_other, key, "D", 150)
    assert [r["c"] for r in got] == [r["c"] for r in rows()[-150:]]
    assert started == []


def test_CONTROL_the_chart_itself_still_refreshes_behind_the_same_read(monkeypatch, started):
    held_breadth(monkeypatch)
    monkeypatch.setattr(data_sync, "_client", lambda: None)            # its retries against a refused network take minutes
    assert len(dsv.read_other("NYSE:NETHL", "D", 150)) == 150          # outside the lookup: the chart's own serve
    assert ("thread", "breadth-live-universes") in started and ("rebuild", "breadth pool") in started


def test_a_breadth_series_not_held_is_never_built(monkeypatch, started):
    held_breadth(monkeypatch)
    monkeypatch.setattr(bs, "_disk_load", lambda s: None)
    with held_only.reading():
        assert bs.build_breadth_bars("NYSE:NETHL", "D", 150)["bars"] == []
    assert started == []


@pytest.mark.parametrize("key", ["CBOE:VIX", "INDEX:SPX", "UCTNH", "US:MCO", "AAII:BULLS", "FRED:WALCL", "ECON:USTGA",
                                 "CRYPTO:BTCUSD", "SEED_FRED6725_RS_RATING:RSRATING", "EV-FRA-D0@NVDA", "SPY", "NOSUCHTICKER"])
def test_every_other_kind_of_read_asks_nobody(monkeypatch, started, tmp_path, key):
    """Nothing is held for any of them here: the hardest case for a read that must not go and get it."""
    monkeypatch.setattr(index_bars, "_load_disk", lambda sym, tf: None)
    monkeypatch.setattr(producers, "_disk_load", lambda sid: None)
    look = dsv.Lookup()
    began = time.monotonic()
    look.ask([], dsv.read_other, key, "D", 150)
    look.ask({}, dsv.exchanges_of, "pine", [key])
    assert started == []
    assert time.monotonic() - began < dsv.LOOKUP_LIMIT_S + 1


def test_cloud_storage_is_never_asked(monkeypatch, started):
    for name in ("DATA_SYNC_ENDPOINT_URL", "DATA_SYNC_ACCESS_KEY", "DATA_SYNC_SECRET_KEY", "DATA_SYNC_BUCKET"):
        monkeypatch.setenv(name, "https://storage.invalid" if name.endswith("URL") else "x")
    with held_only.reading():
        assert data_sync.get_bytes("k") is None and data_sync.list_keys("p") == [] and data_sync.credentials_ok() is False
    assert started == []


def test_a_stale_market_indicator_and_a_stale_exchange_are_read_without_a_refresh(monkeypatch, started):
    value = object()
    monkeypatch.setattr(producers, "_disk_load", lambda sid: (0.0, "old", value))
    monkeypatch.setattr(producers, "_cache", {})
    monkeypatch.setattr(ticker_meta, "_peek_base", lambda t: None)
    monkeypatch.setattr(ticker_meta, "_disk_get_stale", lambda t: {"exchange": "NYSE Arca"})
    look = dsv.Lookup()
    assert look.ask(None, producers.build, "US:MCO") is value
    assert look.ask(None, dsv.read_exchange, "SPY") == "NYSE Arca"
    assert started == []


# ------------------------------------------------------------------------------------------------ the limit

def needing(*keys):
    asked = []

    def run(request, **k):
        asked.append(request)
        return {"ok": False, "skip": "other-symbol:needs", "needs": list(keys)} if "otherBars" not in request else {"ok": False, "skip": "x"}
    return asked, run


def test_the_whole_lookup_stops_at_its_limit_across_every_symbol(monkeypatch):
    monkeypatch.setattr(dsv, "LOOKUP_LIMIT_S", 0.4)
    read = []

    def slow(key, tf, cap):
        read.append(key)
        time.sleep(0.3)
        return rows()
    monkeypatch.setattr(dsv, "read_other", slow)
    monkeypatch.setattr(dsv, "read_exchange", lambda s: None)
    asked, run = needing("A", "B", "C", "D")
    monkeypatch.setattr(dve, "run", run)
    monkeypatch.setattr(dve, "available", lambda: True)
    monkeypatch.setattr(dsv, "enabled", lambda: True)
    began = time.monotonic()
    v = dsv._engine_verdict("formula", {}, "x", {"sym": "SPY", "tf": "D"}, False, rows())
    assert time.monotonic() - began < 1.5
    assert read == ["A", "B"], "a symbol was asked for after the limit"
    assert v.ran is False and v.skipped == "supply-missing", "what is not in hand is not checked, never judged"
    assert len(asked) == 1


def test_a_read_that_hangs_does_not_hold_the_member():
    gate = threading.Event()
    look = dsv.Lookup(0.2)
    began = time.monotonic()
    assert look.ask("default", gate.wait, 30) == "default"
    assert time.monotonic() - began < 1
    assert look.ask("default", lambda: "late") == "default" and look.left == 0
    gate.set()


def test_the_limit_is_a_few_seconds():
    assert 0 < dsv.LOOKUP_LIMIT_S <= 3


# ⭐ (2026-12-20, headline HL1220 breadth-D001: a build reading `ECON:UST10Y2Y` and `FRED:DFF` was never checked) an economic
# series is read off the econ service's process cache: a value it holds at any age, never R2, and a miss never remembered
@pytest.mark.parametrize("key", ["ECON:UST10Y2Y", "FRED:DFF"])
def test_an_economic_series_is_read_by_the_check(key):
    assert dsv.market_read(key)


def test_a_held_economic_document_is_served_past_its_ttl_and_a_miss_is_never_remembered(monkeypatch, started):
    from api.services.econ import serving
    monkeypatch.setattr(serving, "_cache", {})
    loads: list = []

    def load_from_r2():
        loads.append(held_only.active())
        return None if held_only.active() else {"doc": 1}       # under held_only R2 is never asked: the miss
    with held_only.reading():
        assert serving._cached("art:x", load_from_r2) is None
    assert "art:x" not in serving._cache                          # MUTATION: remembered, the member's chart reads nothing
    assert serving._cached("art:x", load_from_r2) == {"doc": 1}   # the member's own read, outside the check
    serving._cache["art:x"] = (0.0, {"doc": 1})                   # far past its TTL
    with held_only.reading():
        assert serving._cached("art:x", load_from_r2) == {"doc": 1}
    assert loads == [True, False]                                 # the held value served, nothing loaded
    assert started == []


def test_CONTROL_outside_the_check_a_stale_economic_document_is_reloaded(monkeypatch):
    from api.services.econ import serving
    monkeypatch.setattr(serving, "_cache", {"art:x": (0.0, {"doc": "old"})})
    assert serving._cached("art:x", lambda: {"doc": "new"}) == {"doc": "new"}


def test_a_fred_series_not_held_is_never_asked_for_by_the_check(monkeypatch, started):
    from api.services import fred_series
    asked: list = []
    monkeypatch.setattr(fred_series, "read_doc", lambda sid: None)
    monkeypatch.setattr(fred_series, "read_status", lambda: {"keyConfigured": True})
    monkeypatch.setattr(fred_series, "ask", lambda sid, now=None: asked.append(sid) or True)
    with held_only.reading():
        assert fred_series.build_bars("FRED:DFF")["bars"] == []
    assert asked == []
    fred_series.build_bars("FRED:DFF")
    assert asked == ["DFF"]                                       # CONTROL: the chart's own read still asks
