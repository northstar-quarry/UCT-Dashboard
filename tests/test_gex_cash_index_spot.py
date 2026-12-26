"""SPX/NDX/RUT spot on the GEX tab (2026-12-25).

Massive serves the index CHAIN but not the index LEVEL: an index snapshot's
`underlying_asset` is `{"ticker": "I:SPX"}` with no `price` key, where an
equity's carries price/last_updated/timeframe. Measured on production
2026-12-25, along with 403 NOT_AUTHORIZED from /v3/snapshot/indices and
/v2/aggs/ticker/I:SPX/prev, so asking Massive for the level is not an option
on our plan. The level therefore comes from FMP, matching the owner ruling in
api/index_bars.py: "FMP primary for index data, no Massive".
"""
from __future__ import annotations

import asyncio
import time

import pytest

from api import gex_service as g


class _Res:
    def __init__(self, value):
        self.value = value


def _fmp(monkeypatch, value):
    from api.services import fmp_client
    monkeypatch.setattr(fmp_client, "get_quote",
                        lambda t, **kw: _Res(value), raising=True)


def test_an_equity_never_reaches_the_index_quote(monkeypatch):
    """AAPL has a price on its own snapshot; it must not cost an FMP call."""
    called = []
    from api.services import fmp_client
    monkeypatch.setattr(fmp_client, "get_quote",
                        lambda t, **kw: called.append(t) or _Res([]), raising=True)
    assert g._cash_index_spot("AAPL") == (0.0, None)
    assert called == []


def test_spx_takes_its_level_from_fmp(monkeypatch):
    _fmp(monkeypatch, [{"price": 7430.93, "timestamp": 1798146000}])
    spot, as_of = g._cash_index_spot("SPX")
    assert spot == 7430.93
    assert as_of == 1798146000.0


@pytest.mark.parametrize("ticker", ["SPX", "NDX", "RUT", "spx"])
def test_every_supported_index_resolves(monkeypatch, ticker):
    _fmp(monkeypatch, [{"price": 100.0, "timestamp": 1}])
    assert g._cash_index_spot(ticker)[0] == 100.0


@pytest.mark.parametrize("ticker", ["DJX", "XSP", "XND"])
def test_divided_scale_indices_are_deliberately_excluded(monkeypatch, ticker):
    """DJX is Dow/100, XSP is SPX/10, XND is NDX/100: their STRIKES sit on a
    divided scale, so an undivided level would be wrong by that factor. They
    are excluded on purpose until the divisor and the vendor symbol (^DJI,
    never ^DJX) are handled. Shipping a silently mis-scaled level is worse
    than the existing "No spot price" error."""
    called = []
    from api.services import fmp_client
    monkeypatch.setattr(fmp_client, "get_quote",
                        lambda t, **kw: called.append(t) or _Res([{"price": 1.0}]),
                        raising=True)
    assert g._cash_index_spot(ticker) == (0.0, None)
    assert called == []


def test_a_provider_failure_degrades_and_never_raises(monkeypatch):
    """A 500 on the GEX route is worse than the existing error message."""
    def boom(t, **kw):
        raise RuntimeError("fmp down")
    from api.services import fmp_client
    monkeypatch.setattr(fmp_client, "get_quote", boom, raising=True)
    assert g._cash_index_spot("SPX") == (0.0, None)


@pytest.mark.parametrize("value", [None, [], [{}], [{"price": 0}], [{"price": None}], "junk"])
def test_an_unusable_quote_is_no_spot_not_a_zero_spot(monkeypatch, value):
    """A zero spot must stay falsy so the caller still reports "No spot price",
    rather than dividing by it downstream."""
    _fmp(monkeypatch, value)
    assert g._cash_index_spot("SPX")[0] == 0.0


def test_a_quote_without_a_timestamp_still_gives_the_level(monkeypatch):
    _fmp(monkeypatch, [{"price": 2701.4}])
    assert g._cash_index_spot("RUT") == (2701.4, None)


# --- the walk itself, not just the helper ----------------------------------
# The helper was never the bug: the bug was that the walk read only
# `underlying_asset.price` and gave up. These cover the wiring.

class _FakeResp:
    def __init__(self, payload):
        self.status_code = 200
        self._payload = payload

    def json(self):
        return self._payload


class _FakeClient:
    """Serves the probe call, then one page of contracts."""

    def __init__(self, underlying, contracts):
        self._underlying = underlying
        self._contracts = contracts
        self.calls = 0

    async def __aenter__(self):
        return self

    async def __aexit__(self, *a):
        return False

    async def get(self, url, params=None):
        self.calls += 1
        if self.calls == 1:
            return _FakeResp({"results": [{"underlying_asset": self._underlying}]})
        return _FakeResp({"results": self._contracts, "next_url": None})


def _install(monkeypatch, underlying, contracts=None):
    from api.services import polygon_options as po
    monkeypatch.setattr(po, "_api_key", lambda: "k", raising=True)
    client = _FakeClient(underlying, contracts or [])
    monkeypatch.setattr(g.httpx, "AsyncClient",
                        lambda **kw: client, raising=True)
    return client


def test_an_index_chain_no_longer_dies_at_no_spot_price(monkeypatch):
    """The regression: SPX returned 'No spot price for SPX' even though the
    chain was right there, because an index underlying carries no price."""
    _install(monkeypatch, {"ticker": "I:SPX"})
    _fmp(monkeypatch, [{"price": 7430.93, "timestamp": 1798146000}])
    data, err = asyncio.run(g._walk_chain_massive("SPX", "2026-12-28", "2027-01-30"))
    assert err is None, err
    assert data["underlyingPrice"] == 7430.93
    assert data["spot_source"] == "fmp_index"
    assert data["spot_as_of"] == 1798146000.0


def test_an_equity_still_uses_its_own_snapshot_price(monkeypatch):
    _install(monkeypatch, {"ticker": "SPY", "price": 740.23})
    data, err = asyncio.run(g._walk_chain_massive("SPY", "2026-12-28", "2027-01-30"))
    assert err is None
    assert data["underlyingPrice"] == 740.23
    assert data["spot_source"] == "chain"


def test_an_index_with_no_fmp_level_still_reports_the_old_error(monkeypatch):
    _install(monkeypatch, {"ticker": "I:SPX"})
    _fmp(monkeypatch, [])
    data, err = asyncio.run(g._walk_chain_massive("SPX", "2026-12-28", "2027-01-30"))
    assert data is None
    assert "No spot price for SPX" in err


def test_the_walk_stamps_when_the_vendor_was_read(monkeypatch):
    """`fetched_at` must survive gex_massive's cache, so it is stamped in the
    walk rather than when the response is assembled."""
    _install(monkeypatch, {"ticker": "SPY", "price": 740.23})
    before = time.time()
    data, err = asyncio.run(g._walk_chain_massive("SPY", "2026-12-28", "2027-01-30"))
    assert err is None
    assert before <= data["fetched_at"] <= time.time()
