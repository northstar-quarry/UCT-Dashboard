"""POST /api/admin/warm-universe warms only what this pod serves (2026-12-24).

The nightly 02:00 ET run re-downloaded 3,639 daily histories into web while bars-api served every chart."""
import pytest

from api.routers import bars as bars_router


class _Admin:
    headers = {"Authorization": "Bearer test-secret"}


@pytest.fixture
def warm(monkeypatch):
    """Call the endpoint; returns (its answer, the tickers of every warm it started)."""
    started = []

    class _Thread:
        def __init__(self, target=None, args=(), **kw):
            self.args = args

        def start(self):
            started.append(list(self.args[0]))

    class _Threading:
        Thread = _Thread

    monkeypatch.setenv("PUSH_SECRET", "test-secret")
    monkeypatch.setattr(bars_router, "_threading", _Threading)
    monkeypatch.setattr(bars_router, "_build_universe_ticker_list", lambda: ["NVDA", "AAPL", "UCTA50"])
    return lambda **kw: (bars_router.warm_universe(_Admin(), **kw), started)


def test_nothing_is_warmed_while_the_tier_serves_every_chart(warm, monkeypatch):
    monkeypatch.setattr(bars_router, "_served_here", lambda t: False)
    out, started = warm(tf="D")
    assert out["status"] == "not-needed" and out["total_tickers"] == 0 and started == []


def test_only_the_tickers_this_pod_serves_are_warmed(warm, monkeypatch):
    monkeypatch.setattr(bars_router, "_served_here", lambda t: t == "UCTA50")
    out, started = warm(tf="D")
    assert out["status"] == "started" and out["total_tickers"] == 1 and started == [["UCTA50"]]


def test_a_pod_without_the_tier_warms_everything(warm, monkeypatch):
    """The routing itself, not a stand-in: with no tier set, or one still ramping, this pod's copy is what charts read."""
    monkeypatch.delenv("BARS_ORIGIN_URL", raising=False)
    assert warm(tf="D")[1] == [["NVDA", "AAPL", "UCTA50"]]
    monkeypatch.setenv("BARS_ORIGIN_URL", "http://tier")
    monkeypatch.setenv("BARS_PROXY_PCT", "25")
    assert warm(tf="D")[1][-1] == ["NVDA", "AAPL", "UCTA50"]


def test_with_the_tier_fully_ramped_the_real_routing_leaves_the_breadth_symbols(warm, monkeypatch):
    """Breadth symbols are always answered here: they are the only ones left to warm."""
    monkeypatch.setenv("BARS_ORIGIN_URL", "http://tier")
    monkeypatch.setenv("BARS_PROXY_PCT", "100")
    monkeypatch.setenv("BARS_PROXY_ENABLED", "1")
    assert warm(tf="D")[1] == [["UCTA50"]]


def test_an_empty_universe_is_still_an_error(warm, monkeypatch):
    from fastapi import HTTPException
    monkeypatch.setattr(bars_router, "_build_universe_ticker_list", lambda: [])
    with pytest.raises(HTTPException) as e:
        warm(tf="D")
    assert e.value.status_code == 503
