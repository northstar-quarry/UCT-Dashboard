"""(2026-12-12) The door's self-check reads another symbol as the chart does: one routing table and one producer per family
(`routers.bars.held_series` / `serve_family` / `web_store_payload`). Before, it asked the stock bar store for the name as
written, so a build reading `CBOE:VIX` or `NYSE:NETHL` was never checked.

Run ONLY this file:  python -m pytest tests/test_self_check_reads_chart_symbols.py -q
"""
from __future__ import annotations

import inspect
import time
from pathlib import Path

import pytest

from api import index_bars
from api.routers import bars as route
from api.services import breadth_published, breadth_symbols, door_self_verify as dsv, local_bars
from api.services.market_indicators import series as mseries


def rows(n=40, t0=1_750_000_000, px=10.0):
    return [{"t": t0 + i * 86400, "o": px + i, "h": px + i + 1, "l": px + i - 1, "c": px + i, "v": 0} for i in range(n)]


@pytest.fixture
def no_vendor(monkeypatch):
    asked = []          # ⛔ recorded, not only raised: `read_other` takes any failure as "not read", an alarm included

    def boom(*a, **k):
        asked.append(a)
        raise AssertionError("a self-check called a vendor")
    for name in ("_refresh", "_refresh_in_request", "_kick_bg_refresh"):
        monkeypatch.setattr(index_bars, name, boom)
    from api.services.cache import cache
    monkeypatch.setattr(cache, "get", lambda k: None)
    return asked


@pytest.mark.parametrize("spelled", ["CBOE:VIX", "VIX", "^VIX"])
def test_an_index_is_read_under_every_name_the_chart_takes(monkeypatch, no_vendor, spelled):
    held = rows()
    monkeypatch.setattr(index_bars, "_load_disk",
                        lambda sym, tf: {"saved_at": time.time(), "series": held} if sym == "VIX" else None)
    assert [r["c"] for r in dsv.read_other(spelled, "D", 30)] == [r["c"] for r in held[-30:]]


def test_an_index_this_server_does_not_hold_is_not_read_and_no_vendor_is_asked(monkeypatch, no_vendor):
    monkeypatch.setattr(index_bars, "_load_disk", lambda sym, tf: None)
    assert dsv.read_other("CBOE:VIX", "D", 30) == []
    assert no_vendor == [], "a check asked the vendor"


def test_a_uct_breadth_series_is_the_published_record_an_indicator_reads(monkeypatch):
    """`secondaryBars.js` asks `pit=1`: the series as published, never the chart's rebuilt history."""
    asked = []
    monkeypatch.setattr(breadth_published, "build_bars", lambda s, tf, bars: asked.append(s) or {"bars": rows()})
    monkeypatch.setattr(breadth_symbols, "build_breadth_bars", lambda *a, **k: pytest.fail("the rebuilt history"))
    for sym in ("UCTNH", "UCTNL"):
        assert len(dsv.read_other(sym, "D", 30)) == 30
    assert asked == ["UCTNH", "UCTNL"]


def test_another_universes_series_is_read_when_built_and_never_cold_built_for_a_check(monkeypatch):
    monkeypatch.setattr(route, "serve_family", lambda t: ("breadth_published", t))
    monkeypatch.setattr(breadth_published, "build_bars", lambda s, tf, bars: {"bars": rows()})
    monkeypatch.setattr(breadth_symbols, "series_held", lambda s: True)
    assert len(dsv.read_other("NYSE:NETHL", "D", 30)) == 30
    monkeypatch.setattr(breadth_symbols, "series_held", lambda s: False)
    monkeypatch.setattr(breadth_published, "build_bars", lambda *a: pytest.fail("a cold build on a check"))
    assert dsv.read_other("NYSE:NETHL", "D", 30) == []


def test_the_chart_asks_for_the_published_record():
    """The browser half of the same fact: if an indicator's read stops asking `pit=1`, this check must follow it."""
    js = (Path(__file__).resolve().parents[1] / "app/src/components/chart/engine/secondaryBars.js").read_text(encoding="utf-8")
    assert "PUBLISHED_ONLY_SYMBOLS.has(s) ? '&pit=1'" in js


def test_a_stock_is_the_stock_store(monkeypatch):
    monkeypatch.setattr(local_bars, "read_bars", lambda sym, tf, cap: rows() if sym == "SPY" else [])
    assert len(dsv.read_other("SPY", "D", 30)) == 30


def test_every_family_the_route_serves_from_this_pod_has_one_producer(monkeypatch):
    """THE RAIL: the serve path and the check read `web_store_payload`, so neither can grow a reader of its own."""
    monkeypatch.setattr(breadth_symbols, "build_breadth_bars", lambda s, tf, b, since=None, to=None: {"bars": ["b", s]})
    monkeypatch.setattr(mseries, "build_bars", lambda s, tf, b: {"bars": ["m", s]})
    assert route.web_store_payload("breadth", "X", "D", 5) == {"bars": ["b", "X"]}
    assert route.web_store_payload("market_indicator", "X", "D", 5) == {"bars": ["m", "X"]}
    serve = inspect.getsource(route._serve_bars_impl)
    for producer in ("build_breadth_bars(", "_mseries.build_bars(", "_seeds.build_bars("):
        assert producer not in serve, f"the chart's route reads {producer} past the shared producer"
    assert serve.count("web_store_payload(") == 3
    assert 'web_store_payload("breadth_published"' in inspect.getsource(route._breadth_published_response)
    held = inspect.getsource(route.held_series)
    assert "serve_family(ticker)" in held and "web_store_payload(" in held


def test_a_family_the_check_cannot_read_is_never_answered(monkeypatch):
    monkeypatch.setattr(route, "serve_family", lambda t: ("fred", t))
    monkeypatch.setattr(local_bars, "read_bars", lambda *a: pytest.fail("the stock store was asked for a FRED series"))
    assert dsv.read_other("FRED:DGS10", "D", 30) == []
