"""Which reference answers the member's own browser may keep (api/services/reference_cache.py)."""
from __future__ import annotations

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from starlette.responses import Response

from api.routers import delisted as delisted_router
from api.routers import earnings as earnings_router
from api.routers import single_stock_etfs as ssetf_router
from api.routers import ticker_meta as meta_router
from api.services import reference_cache as rc


@pytest.fixture(autouse=True)
def on(monkeypatch):
    monkeypatch.delenv(rc.SWITCH, raising=False)


def _cc(resp) -> str | None:
    return resp.headers.get("cache-control")


# ── the helper ────────────────────────────────────────────────────────────────

def test_allow_marks_private_with_the_time_and_never_public():
    r = Response()
    rc.allow(r, 300)
    assert _cc(r) == "private, max-age=300"


@pytest.mark.parametrize("off", ["0", "false", "OFF", "no"])
def test_the_switch_leaves_the_answer_untouched(monkeypatch, off):
    monkeypatch.setenv(rc.SWITCH, off)
    r = Response()
    rc.allow(r, 300)
    assert _cc(r) is None


def test_allow_never_raises_and_ignores_a_zero_time():
    rc.allow(None, 300)
    r = Response()
    rc.allow(r, 0)
    assert _cc(r) is None


def test_no_time_is_longer_than_a_day():
    times = [rc.DELISTED_S, rc.TICKER_IPO_FINAL_S, rc.SINGLE_STOCK_ETFS_S, rc.TICKER_META_S, rc.CHART_MARKERS_S]
    assert all(0 < t <= 86400 for t in times)


# ── through the real routes: the header reaches the wire ──────────────────────

def test_delisted_is_kept_for_both_answers_over_http(monkeypatch):
    app = FastAPI()
    app.include_router(delisted_router.router)
    app.dependency_overrides[delisted_router.require_paid] = lambda: {"id": 1}
    monkeypatch.setattr(delisted_router.delisted_registry, "resolve",
                        lambda sym: {"ticker": "OLDCO", "year": 2008} if sym == "OLDCO" else None)
    client = TestClient(app)
    gone, live = client.get("/api/delisted/OLDCO"), client.get("/api/delisted/NVDA")
    assert gone.json()["delisted"] is True and live.json() == {"ticker": "NVDA", "delisted": False}
    assert _cc(gone) == _cc(live) == "private, max-age=%d" % rc.DELISTED_S


def test_delisted_refused_without_a_plan_is_not_kept():
    app = FastAPI()
    app.include_router(delisted_router.router)
    r = TestClient(app).get("/api/delisted/NVDA")
    assert r.status_code in (401, 402, 403) and "max-age" not in (_cc(r) or "")


# ── each handler marks only a complete answer ─────────────────────────────────

def test_single_stock_etfs_kept_when_on_and_never_when_switched_off(monkeypatch):
    monkeypatch.setattr(ssetf_router.ss, "_enabled", lambda: True)
    monkeypatch.setattr(ssetf_router.ss, "lookup", lambda s: {"symbol": s, "long": ["NVDL"]})
    r = Response()
    assert ssetf_router.ssetf_lookup("NVDA", response=r, user={})["long"] == ["NVDL"]
    assert _cc(r) == "private, max-age=%d" % rc.SINGLE_STOCK_ETFS_S
    monkeypatch.setattr(ssetf_router.ss, "_enabled", lambda: False)
    r = Response()
    ssetf_router.ssetf_lookup("NVDA", response=r, user={})
    assert _cc(r) is None


def test_ticker_meta_kept_only_when_it_names_the_company(monkeypatch):
    monkeypatch.setattr(meta_router, "get_ticker_meta", lambda t: {"name": "NVIDIA", "sector": "Tech", "industry": "Semis"})
    r = Response()
    meta_router.ticker_meta("nvda", response=r)
    assert _cc(r) == "private, max-age=%d" % rc.TICKER_META_S

    monkeypatch.setattr(meta_router, "get_ticker_meta", lambda t: {"name": None, "sector": None, "industry": None})
    r = Response()
    meta_router.ticker_meta("zzzz", response=r)
    assert _cc(r) is None, "an empty answer may be a provider that has not answered yet"

    def boom(t):
        raise RuntimeError("provider down")
    monkeypatch.setattr(meta_router, "get_ticker_meta", boom)
    r = Response()
    assert meta_router.ticker_meta("nvda", response=r) == {"name": None, "sector": None, "industry": None}
    assert _cc(r) is None


def test_ticker_ipo_kept_only_when_the_first_trade_day_is_final(monkeypatch):
    monkeypatch.setattr(meta_router, "get_ipo_date", lambda t: {"symbol": t, "list_date": "1999-01-22",
                                                                "first_trade_date": "1999-01-22", "first_trade_final": True,
                                                                "history_from_first_trade": True})
    r = Response()
    meta_router.ticker_ipo("nvda", response=r)
    assert _cc(r) == "private, max-age=%d" % rc.TICKER_IPO_FINAL_S

    monkeypatch.setattr(meta_router, "get_ipo_date", lambda t: {"symbol": t, "list_date": "1999-01-22",
                                                                "first_trade_date": "1999-01-22", "first_trade_final": False})
    r = Response()
    meta_router.ticker_ipo("nvda", response=r)
    assert _cc(r) is None, "a non-final day is polled until the resolve lands"

    def boom(t):
        raise RuntimeError("x")
    monkeypatch.setattr(meta_router, "get_ipo_date", boom)
    r = Response()
    assert meta_router.ticker_ipo("nvda", response=r) == {"symbol": "NVDA", "list_date": None}
    assert _cc(r) is None


def test_chart_markers_kept_only_when_a_history_was_built(monkeypatch):
    import api.services.earnings_estimates as ee
    monkeypatch.setattr(ee, "get_chart_markers", lambda t: {"earnings": [{"date": "2999-01-01"}], "splits": [], "dividends": []})
    r = Response()
    assert earnings_router.chart_markers_endpoint("nvda", days=730, response=r)["earnings"]
    assert _cc(r) == "private, max-age=%d" % rc.CHART_MARKERS_S

    monkeypatch.setattr(ee, "get_chart_markers", lambda t: {})
    r = Response()
    assert earnings_router.chart_markers_endpoint("nvda", days=730, response=r) == {"earnings": [], "splits": [], "dividends": []}
    assert _cc(r) is None, "an empty answer may be a build that has not finished"


def test_ticker_ipo_final_without_the_history_fact_is_not_kept_and_is_the_leaders(monkeypatch):
    """(2026-12-02, review of #3665) a final answer cached before `history_from_first_trade` existed is being
    resolved once more: a browser must not keep it for a day, and a follower must not go on serving it."""
    from api.routers import ticker_meta as meta_router
    from api.services import route_lanes
    old = {"symbol": "FHB", "list_date": "2016-08-04", "first_trade_date": "2016-08-04", "first_trade_final": True}
    new = dict(old, history_from_first_trade=True)
    # (2026-12-22) ...and one an older rule decided, which today's could decide differently
    for kept in (old, dict(old, history_from_first_trade=False), dict(old, history_from_first_trade=False, first_trade_rule=1)):
        monkeypatch.setattr(meta_router, "get_ipo_date", lambda t: kept)
        r = Response()
        meta_router.ticker_ipo("fhb", response=r)
        assert "max-age" not in (r.headers.get("cache-control") or "")
        monkeypatch.setattr(meta_router._ticker_ipo, "peek", lambda t: kept)
        assert meta_router.ticker_ipo_follower("FHB", response=Response()) is route_lanes.HAND_OFF
    today = dict(old, history_from_first_trade=False, first_trade_rule=meta_router._ticker_ipo.FIRST_TRADE_RULE)
    monkeypatch.setattr(meta_router._ticker_ipo, "peek", lambda t: today)
    assert meta_router.ticker_ipo_follower("FHB", response=Response()) == today
    monkeypatch.setattr(meta_router._ticker_ipo, "peek", lambda t: new)
    r = Response()
    assert meta_router.ticker_ipo_follower("FHB", response=r) == new
    assert "max-age=%d" % rc.TICKER_IPO_FINAL_S in r.headers.get("cache-control")


# ── the edge's stale window (2026-12-11, edge/bars-edge-router/reference.js), behind REFERENCE_EDGE_SWR ─────────────

def test_allow_asks_the_edge_for_a_stale_window_only_when_flagged_on_and_given_one(monkeypatch):
    monkeypatch.setenv(rc.EDGE_SWR_SWITCH, "1")
    r = Response()
    rc.allow(r, 300, 600)
    assert _cc(r) == "private, max-age=300, stale-while-revalidate=600"
    r = Response()
    rc.allow(r, 300, 0)
    assert _cc(r) == "private, max-age=300"


@pytest.mark.parametrize("flag", [None, "", "0", "false", "off", "no", "garbage"])
def test_with_the_window_flag_off_every_header_is_byte_identical_to_before(monkeypatch, flag):
    """⛔ Default OFF: merging changes nothing a browser sees. The old Worker passes the origin's Cache-Control through,
    so the directive may ride only after the new Worker is live (the flag is set then)."""
    if flag is None:
        monkeypatch.delenv(rc.EDGE_SWR_SWITCH, raising=False)
    else:
        monkeypatch.setenv(rc.EDGE_SWR_SWITCH, flag)
    for seconds, stale in [(rc.DELISTED_S, rc.DELISTED_EDGE_STALE_S), (rc.TICKER_META_S, rc.TICKER_META_EDGE_STALE_S),
                           (rc.TICKER_IPO_FINAL_S, rc.TICKER_IPO_EDGE_STALE_S), (rc.CHART_MARKERS_S, rc.CHART_MARKERS_EDGE_STALE_S),
                           (rc.SINGLE_STOCK_ETFS_S, rc.SINGLE_STOCK_ETFS_EDGE_STALE_S),
                           (rc.RESEARCH_SNAPSHOT_S, rc.RESEARCH_SNAPSHOT_EDGE_STALE_S)]:
        r = Response()
        rc.allow(r, seconds, stale)
        assert r.headers.get("cache-control") == "private, max-age=%d" % seconds
        assert [k for k, _v in r.raw_headers if k.lower() == b"cache-control"] == [b"cache-control"]


def test_the_switch_also_drops_the_stale_window(monkeypatch):
    monkeypatch.setenv(rc.EDGE_SWR_SWITCH, "1")
    monkeypatch.setenv(rc.SWITCH, "0")
    r = Response()
    rc.allow(r, 300, 600)
    assert _cc(r) is None


def test_with_the_flag_on_every_route_asks_for_its_own_window(monkeypatch):
    """Through the real handlers: each passes its own `*_EDGE_STALE_S`."""
    monkeypatch.setenv(rc.EDGE_SWR_SWITCH, "1")
    want = lambda s, w: "private, max-age=%d, stale-while-revalidate=%d" % (s, w)   # noqa: E731
    monkeypatch.setattr(meta_router, "get_ticker_meta", lambda t: {"name": "NVIDIA", "sector": "Tech", "industry": "Semis"})
    r = Response()
    meta_router.ticker_meta("nvda", response=r)
    assert _cc(r) == want(rc.TICKER_META_S, rc.TICKER_META_EDGE_STALE_S)
    monkeypatch.setattr(meta_router, "get_ipo_date", lambda t: {"symbol": t, "list_date": "1999-01-22",
                                                                "first_trade_date": "1999-01-22", "first_trade_final": True,
                                                                "history_from_first_trade": True})
    r = Response()
    meta_router.ticker_ipo("nvda", response=r)
    assert _cc(r) == want(rc.TICKER_IPO_FINAL_S, rc.TICKER_IPO_EDGE_STALE_S)
    import api.services.earnings_estimates as ee
    monkeypatch.setattr(ee, "get_chart_markers", lambda t: {"earnings": [{"date": "2999-01-01"}], "splits": [], "dividends": []})
    r = Response()
    earnings_router.chart_markers_endpoint("nvda", days=730, response=r)
    assert _cc(r) == want(rc.CHART_MARKERS_S, rc.CHART_MARKERS_EDGE_STALE_S)
    monkeypatch.setattr(ssetf_router.ss, "_enabled", lambda: True)
    monkeypatch.setattr(ssetf_router.ss, "lookup", lambda s: {"symbol": s, "long": ["NVDL"]})
    r = Response()
    ssetf_router.ssetf_lookup("NVDA", response=r, user={})
    assert _cc(r) == want(rc.SINGLE_STOCK_ETFS_S, rc.SINGLE_STOCK_ETFS_EDGE_STALE_S)
    monkeypatch.setattr(delisted_router.delisted_registry, "resolve", lambda sym: None)
    r = Response()
    delisted_router.delisted_one("NVDA", response=r, _user={"id": 1})
    assert _cc(r) == want(rc.DELISTED_S, rc.DELISTED_EDGE_STALE_S)


def test_with_the_flag_on_the_two_follower_answers_ask_for_their_window_and_off_they_are_unchanged(monkeypatch):
    """(review of #4850, L2) The followers answer these routes too (route_lanes.serve_split): same header as the leader."""
    final = {"symbol": "NVDA", "list_date": "1999-01-22", "first_trade_date": "1999-01-22", "first_trade_final": True,
             "history_from_first_trade": True}
    monkeypatch.setattr(meta_router._ticker_ipo, "peek", lambda t: final)
    monkeypatch.setattr(ssetf_router.ss, "_enabled", lambda: True)
    monkeypatch.setattr(ssetf_router.ss, "read_family", lambda s: {"symbol": s, "long": ["NVDL"]})
    for flag, ipo_cc, etf_cc in (
            ("1", "private, max-age=%d, stale-while-revalidate=%d" % (rc.TICKER_IPO_FINAL_S, rc.TICKER_IPO_EDGE_STALE_S),
             "private, max-age=%d, stale-while-revalidate=%d" % (rc.SINGLE_STOCK_ETFS_S, rc.SINGLE_STOCK_ETFS_EDGE_STALE_S)),
            ("0", "private, max-age=%d" % rc.TICKER_IPO_FINAL_S, "private, max-age=%d" % rc.SINGLE_STOCK_ETFS_S)):
        monkeypatch.setenv(rc.EDGE_SWR_SWITCH, flag)
        r = Response()
        assert meta_router.ticker_ipo_follower("NVDA", response=r) == final
        assert _cc(r) == ipo_cc, flag
        r = Response()
        assert ssetf_router.ssetf_follower("NVDA", response=r, user={})["long"] == ["NVDL"]
        assert _cc(r) == etf_cc, flag
