"""The research GETs on a web FOLLOWER (api/services/research_answers.py): the answer the LEADER kept is given there,
the same JSON bytes, until the leader's cache entry it came from expires; anything else (no row, an expired row,
another deploy's row, a different fund typing, a revisions read) hands off to the leader; a follower never builds or
asks a vendor.

Each test builds the leader's answer through the real handler over stubbed services that fill the real cache entry,
then empties the cache, arms every service to raise, and asks again as a follower."""
from __future__ import annotations

import time
from contextlib import closing
from types import SimpleNamespace

import pytest
from fastapi.encoders import jsonable_encoder
from fastapi.responses import JSONResponse
from starlette.responses import Response

from api.routers import research as r
from api.services import research_answers as ra, ticker_search_index as tsi, web_follower_proxy as wfp, web_roles
from api.services.cache import cache

TTL = 3600


def _boom(*a, **k):
    raise AssertionError("a follower must never build or call a vendor")


def _bytes(body) -> bytes:
    return JSONResponse(jsonable_encoder(body)).body


def _is_hand_off(body) -> bool:
    return isinstance(body, Response) and body.headers.get(wfp.HAND_OFF_HEADER.decode()) == "1"


@pytest.fixture(autouse=True)
def _env(tmp_path, monkeypatch):
    monkeypatch.setenv("FUNDAMENTALS_TABLES_DB_PATH", str(tmp_path / "ft.db"))
    monkeypatch.setenv("RAILWAY_GIT_COMMIT_SHA", "build-a")
    monkeypatch.setattr(tsi, "is_fund", lambda s: False)
    ra.forget_for_tests()
    cache.clear()
    yield
    cache.clear()
    ra.forget_for_tests()
    monkeypatch.setattr(web_roles, "_role", "solo")


def _put(ck, value):
    cache.set(ck, value, TTL)
    return value


# ── one row per route: (call the handler, stub the leader's services, arm the follower's services to raise) ──

def _quote(mp, live):
    from api.services import fmp_client
    q = [{"price": 10.5, "change": 0.5, "changePercentage": 5.0, "open": 10, "dayHigh": 11, "dayLow": 9.5,
          "previousClose": 10, "volume": 1234, "yearHigh": 20, "yearLow": 5, "marketCap": 1e9}]
    mp.setattr(fmp_client, "get_quote", (lambda s, timeout=None: SimpleNamespace(value=q)) if live else _boom)
    return r.research_quote(sym="ACME")


def _news(mp, live):
    from api.services import earnings_estimates
    rows = [{"title": "Acme wins", "publisher": "Wire", "url": "u1", "publishedDate": "2026-12-08 10:00:00",
             "text": "lede"}]
    mp.setattr(earnings_estimates, "_fmp_get", (lambda p, q, timeout=10: rows) if live else _boom)
    return r.research_news(sym="ACME", limit=25)


def _company_news(mp, live):
    mp.setattr(r, "get_company_news", (lambda s: _put("research_company_news::ACME",
                                                      {"sym": "ACME", "entity": None, "items": [{"id": "1"}],
                                                       "_meta": None})) if live else _boom)
    return r.research_company_news(sym="ACME")


def _financials(mp, live):
    from api.services.research.financials import _cache_key
    mp.setattr(r, "get_financials", (lambda s: _put(_cache_key("ACME"), {"sym": "ACME", "annual": [{"y": 2025}],
                                                                         "quarterly": [], "balance": {},
                                                                         "metrics": {"pe": 12.5}})) if live else _boom)
    return r.research_financials(sym="ACME")


def _history(mp, live):
    from api.services.research import financial_history
    mp.setattr(financial_history, "get_history",
               (lambda s, period="quarter": _put("fin_hist::v2::ACME::quarter",
                                                 {"sym": "ACME", "period": "quarter", "periods": ["Q1"],
                                                  "series": {"revenue": [1.0]}})) if live else _boom)
    return r.research_financial_history(sym="ACME", period="quarter")


def _estimates(mp, live):
    mp.setattr(r, "get_estimates", (lambda s: _put("research_est::ACME", {"sym": "ACME", "entity": None,
                                                                          "forward": [{"p": "FY26"}],
                                                                          "revisions": []})) if live else _boom)
    return r.research_estimates(sym="ACME", consensus=0, revisions=0)


def _consensus(mp, live):
    from api.services.research import entity_resolution, estimates_consensus
    mp.setattr(estimates_consensus, "get_consensus",
               (lambda s: _put("research_consensus::v3::ACME", {"sym": "ACME", "state": "ok", "annual": [{"a": 1}],
                                                                "quarterly": [], "currency": "USD"})) if live else _boom)
    mp.setattr(entity_resolution, "resolve_entity", (lambda s, vendor=None: ({"status": "resolved", "entityId": "E1"}, s))
               if live else _boom)
    return r.research_estimates(sym="ACME", consensus=1, revisions=0)


def _ratings(mp, live):
    mp.setattr(r, "get_ratings", (lambda s: _put("research_rat::ACME", {"sym": "ACME", "composite": 71,
                                                                        "components": {"g": 80}})) if live else _boom)
    return r.research_ratings(sym="ACME")


def _ownership(mp, live):
    from api.services import fund_holders_nport, sec_13f_list
    mp.setattr(r.edgar_ownership, "is_enabled", lambda: False)
    mp.setattr(sec_13f_list, "overlay", lambda res, s: res)
    mp.setattr(fund_holders_nport, "overlay", lambda res, s: res)
    mp.setattr(r, "get_ownership", (lambda s: {"sym": "ACME", "institutional": {"pct": 61.2},
                                               "short": {"state": "ok"}}) if live else _boom)
    return r.research_ownership(sym="ACME")


ROUTES = {"quote": _quote, "news": _news, "company-news": _company_news, "financials": _financials,
          "financial-history": _history, "estimates": _estimates, "estimates-consensus": _consensus,
          "ratings": _ratings, "ownership": _ownership}


def _leader_then_follower(mp, fn):
    mp.setattr(web_roles, "_role", "leader")
    lb = fn(mp, True)
    cache.clear()                       # the follower process holds none of the leader's memory
    mp.setattr(web_roles, "_role", "follower")
    return lb, fn(mp, False)


@pytest.mark.parametrize("name", sorted(ROUTES))
def test_a_kept_answer_is_the_leaders_bytes_on_the_follower(name, monkeypatch):
    lb, fb = _leader_then_follower(monkeypatch, ROUTES[name])
    assert isinstance(lb, dict) and not _is_hand_off(fb)
    assert _bytes(fb) == _bytes(lb)


@pytest.mark.parametrize("name", sorted(ROUTES))
def test_nothing_kept_hands_off(name, monkeypatch):
    monkeypatch.setattr(web_roles, "_role", "follower")
    assert _is_hand_off(ROUTES[name](monkeypatch, False))


@pytest.mark.parametrize("name", sorted(ROUTES))
def test_an_expired_row_hands_off(name, monkeypatch):
    monkeypatch.setattr(web_roles, "_role", "leader")
    ROUTES[name](monkeypatch, True)
    with closing(ra._connect()) as c:
        c.execute("UPDATE research_answers SET expires_at = ?", (time.time() - 1,))
        c.commit()
    cache.clear()
    monkeypatch.setattr(web_roles, "_role", "follower")
    assert _is_hand_off(ROUTES[name](monkeypatch, False))


def test_the_row_expires_with_the_leaders_cache_entry(monkeypatch):
    monkeypatch.setattr(web_roles, "_role", "leader")
    _ratings(monkeypatch, True)
    with closing(ra._connect()) as c:
        (exp,) = c.execute("SELECT expires_at FROM research_answers WHERE route='ratings'").fetchone()
    assert exp == cache.entry("research_rat::ACME")[1]


def test_ownership_is_kept_for_its_bound_only(monkeypatch):
    monkeypatch.setattr(web_roles, "_role", "leader")
    t0 = time.time()
    _ownership(monkeypatch, True)
    with closing(ra._connect()) as c:
        (exp,) = c.execute("SELECT expires_at FROM research_answers WHERE route='ownership'").fetchone()
    assert t0 + r.OWNERSHIP_KEPT_S / 2 - 1 <= exp <= time.time() + r.OWNERSHIP_KEPT_S


def test_another_deploys_row_hands_off(monkeypatch):
    monkeypatch.setattr(web_roles, "_role", "leader")
    _quote(monkeypatch, True)
    cache.clear()
    monkeypatch.setenv("RAILWAY_GIT_COMMIT_SHA", "build-b")
    monkeypatch.setattr(web_roles, "_role", "follower")
    assert _is_hand_off(_quote(monkeypatch, False))


def test_a_different_fund_typing_hands_off(monkeypatch):
    monkeypatch.setattr(web_roles, "_role", "leader")
    _financials(monkeypatch, True)
    cache.clear()
    monkeypatch.setattr(tsi, "is_fund", lambda s: True)
    monkeypatch.setattr(web_roles, "_role", "follower")
    assert _is_hand_off(_financials(monkeypatch, False))


def test_a_revisions_read_always_hands_off(monkeypatch):
    monkeypatch.setattr(web_roles, "_role", "leader")
    _estimates(monkeypatch, True)
    _consensus(monkeypatch, True)
    cache.clear()
    monkeypatch.setattr(web_roles, "_role", "follower")
    from api.services.research import estimates
    monkeypatch.setattr(estimates, "licensed_revisions", _boom)
    monkeypatch.setattr(r, "get_estimates", _boom)
    assert _is_hand_off(r.research_estimates(sym="ACME", consensus=0, revisions=1))


def test_an_outage_is_never_kept(monkeypatch):
    monkeypatch.setattr(web_roles, "_role", "leader")
    monkeypatch.setattr(r, "get_company_news", lambda s: _put("research_company_news::ACME", {"_outage": True}))
    with pytest.raises(Exception):
        r.research_company_news(sym="ACME")
    monkeypatch.setattr(web_roles, "_role", "follower")
    assert _is_hand_off(_company_news(monkeypatch, False))


def test_a_hit_on_the_leader_writes_once_and_the_single_process_never(monkeypatch):
    writes = []
    real = ra._connect

    def counting():
        writes.append(1)
        return real()
    monkeypatch.setattr(ra, "_connect", counting)
    monkeypatch.setattr(web_roles, "_role", "solo")
    _quote(monkeypatch, True)
    assert writes == []
    cache.clear()
    monkeypatch.setattr(web_roles, "_role", "leader")
    for _ in range(3):
        _quote(monkeypatch, True)
    assert len(writes) == 1


def test_an_answer_the_entry_does_not_hold_is_never_kept(monkeypatch):
    """A waiter's own failure answer (or one built before the entry was re-set) never borrows the entry's life."""
    from api.services.research import financial_history
    monkeypatch.setattr(web_roles, "_role", "leader")
    _put("fin_hist::v2::ACME::quarter", {"sym": "ACME", "period": "quarter", "periods": ["Q1"], "series": {}})
    monkeypatch.setattr(financial_history, "get_history",
                        lambda s, period="quarter": {"sym": "ACME", "period": "quarter", "periods": [], "series": {},
                                                     "state": "error"})
    r.research_financial_history(sym="ACME", period="quarter")
    cache.clear()
    monkeypatch.setattr(web_roles, "_role", "follower")
    assert _is_hand_off(_history(monkeypatch, False))


def test_the_public_view_of_a_full_entry_is_kept(monkeypatch):
    """financial-history's entry holds `extra_series`; the route answers the public view of it, and that is kept."""
    from api.services.research import financial_history
    monkeypatch.setattr(web_roles, "_role", "leader")
    full = _put("fin_hist::v2::ACME::quarter", {"sym": "ACME", "period": "quarter", "periods": ["Q1"],
                                                 "series": {"r": [1.0]}, "extra_series": {"x": [2.0]}})
    monkeypatch.setattr(financial_history, "get_history", lambda s, period="quarter": financial_history._view(full, False))
    lb = r.research_financial_history(sym="ACME", period="quarter")
    cache.clear()
    monkeypatch.setattr(web_roles, "_role", "follower")
    fb = _history(monkeypatch, False)
    assert "extra_series" not in lb and _bytes(fb) == _bytes(lb)


def test_the_census_lists_each_research_route_once():
    for t in ("/api/research/quote/{sym}", "/api/research/news/{sym}", "/api/research/company-news/{sym}",
              "/api/research/financials/{sym}", "/api/research/financial-history/{sym}",
              "/api/research/estimates/{sym}", "/api/research/ratings/{sym}", "/api/research/ownership/{sym}"):
        assert "HIT-ONLY" in wfp.FOLLOWER_ROUTES[t] and t not in wfp.NOT_ON_FOLLOWER, t
    for t in ("/api/research/compare/{sym}/{comparator}", "/api/research/analyst-ratings/{sym}"):
        assert t in wfp.NOT_ON_FOLLOWER and t not in wfp.FOLLOWER_ROUTES, t
