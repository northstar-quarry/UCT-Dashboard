"""The ETF look-through (gap audit D5): `api/services/etf_exposure.py` and `GET /api/etf/exposure/{symbol}`.

What is held here:
  * DARK: with ETF_EXPOSURE_ENABLED unset the route answers `off` and the vendor is never asked;
  * the route is paid (401 signed out, 402 free), a non-ticker is 400, a view other than the two is 400;
  * the vendor's refusal is `not_in_plan` (an answer about our plan), never "no ETF holds it";
  * rows are read defensively: a weight given as "5.3%" is read, a row without a fund or a weight is dropped and
    counted, a missing weight is never 0, the stock is never its own holder, largest weight first, capped and said;
  * nothing is built on the request: one background build, then the held answer with no second vendor read.

Every fund and figure below is invented. Nothing here reaches FMP.
"""
from __future__ import annotations

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.middleware.auth_middleware import get_current_user_with_plan
from api.routers import etf as route
from api.services import etf_exposure as ex
from types import SimpleNamespace

from api.services import fmp_client as fc

PAID = {"id": "etf-paid", "email": "paid@example.test", "role": "member", "plan": "pro"}
FREE = {"id": "etf-free", "email": "free@example.test", "role": "member", "plan": "free"}


def _client(user):
    app = FastAPI()
    app.include_router(route.router)
    if user is not None:
        app.dependency_overrides[get_current_user_with_plan] = lambda: dict(user)
    return TestClient(app, raise_server_exceptions=False)


def _result(value):
    """The adapter's answer as `held_reads.fmp_leg` reads it: `value`, and `degraded` None (a real answer)."""
    return SimpleNamespace(value=value, degraded=None)


@pytest.fixture(autouse=True)
def _clean(monkeypatch):
    monkeypatch.setenv(ex.FLAG, "1")
    ex.reset_for_tests()
    yield
    ex.reset_for_tests()


@pytest.fixture
def vendor(monkeypatch):
    calls = []
    book = {
        "exposure": [
            {"symbol": "QQZB", "asset": "QQZA", "weightPercentage": "2.5%", "sharesNumber": 100, "marketValue": 5000.0},
            {"symbol": "QQZC", "asset": "QQZA", "weightPercentage": 7.75, "sharesNumber": 300, "marketValue": 9000.0},
            {"symbol": "QQZA", "asset": "QQZA", "weightPercentage": 100},          # the stock itself: never its holder
            {"symbol": "QQZD", "asset": "QQZA", "weightPercentage": None},         # no weight: dropped, never 0
            {"asset": "QQZA", "weightPercentage": 3.0},                            # no fund: dropped
        ],
        "sectors": [{"symbol": "QQZB", "sector": "Technology", "weightPercentage": 31.2},
                    {"symbol": "QQZB", "sector": "Energy", "weightPercentage": "4.1%"},
                    {"symbol": "QQZB", "sector": "", "weightPercentage": 1.0}],
        "countries": [{"country": "United States", "weightPercentage": "97.29%"},
                      {"country": "Canada", "weightPercentage": "1.1"}],
    }

    def fake(name):
        def fn(sym, **_k):
            calls.append((name, sym))
            v = book[name]
            if isinstance(v, Exception):
                raise v
            return _result(v)
        return fn

    monkeypatch.setattr(fc, "get_etf_asset_exposure", fake("exposure"))
    monkeypatch.setattr(fc, "get_etf_sector_weightings", fake("sectors"))
    monkeypatch.setattr(fc, "get_etf_country_weightings", fake("countries"))
    return calls, book


def test_dark_answers_off_and_never_asks_the_vendor(monkeypatch, vendor):
    calls, _ = vendor
    monkeypatch.setenv(ex.FLAG, "0")
    r = _client(PAID).get("/api/etf/exposure/QQZA?view=held_by")
    assert r.status_code == 200 and r.json()["status"] == "off"
    assert _client(PAID).get("/api/etf/exposure/QQZB?view=weights").json()["status"] == "off"
    assert calls == []


def test_the_route_is_paid_and_refuses_what_is_not_a_ticker_or_a_view(vendor):
    calls, _ = vendor
    assert _client(None).get("/api/etf/exposure/QQZA").status_code == 401
    assert _client(FREE).get("/api/etf/exposure/QQZA").status_code == 402
    assert _client(PAID).get("/api/etf/exposure/QQZA?view=everything").status_code == 400
    assert _client(PAID).get("/api/etf/exposure/not a ticker!").status_code == 400
    assert calls == []


def test_held_by_reads_defensively_largest_first_and_never_lists_the_stock_itself(vendor):
    calls, _ = vendor
    out = ex.get_held_by("QQZA", wait_s=5)
    assert out["status"] == "ok" and out["source"] == "Financial Modeling Prep"
    leg = out["held_by"]
    assert leg["state"] == "ok"
    assert [r["etf"] for r in leg["rows"]] == ["QQZC", "QQZB"]
    assert leg["rows"][1]["weight"] == 2.5 and leg["rows"][0]["value"] == 9000.0
    assert leg["dropped"] == 2 and leg["total"] == 2 and leg["cut"] is False
    # held: a second read asks the vendor nothing
    assert ex.get_held_by("QQZA", wait_s=5)["held_by"]["rows"][0]["etf"] == "QQZC"
    assert calls == [("exposure", "QQZA")]


def test_weights_read_sector_and_country_and_say_what_was_dropped(vendor):
    out = ex.get_weights("QQZB", wait_s=5)
    assert out["sectors"]["rows"] == [{"name": "Technology", "weight": 31.2}, {"name": "Energy", "weight": 4.1}]
    assert out["sectors"]["dropped"] == 1
    assert out["countries"]["rows"][0] == {"name": "United States", "weight": 97.29}


def test_a_refusing_vendor_is_not_on_our_plan_never_none_hold_it(vendor):
    calls, book = vendor
    book["exposure"] = fc._ERR.auth_error("FMP /stable/etf/asset-exposure: status 402")
    out = ex.get_held_by("QQZA", wait_s=5)
    assert out["status"] == "ok"
    assert out["held_by"]["state"] == "not_in_plan" and out["held_by"]["rows"] == []


def test_a_vendor_answering_nothing_readable_is_none_and_a_cap_is_said(monkeypatch, vendor):
    calls, book = vendor
    book["exposure"] = [{"symbol": "QQZD", "weightPercentage": "n/a"}]
    assert ex.get_held_by("QQZA", wait_s=5)["held_by"]["state"] == "none"
    ex.reset_for_tests()
    monkeypatch.setattr(ex, "ROWS_CAP", 2)
    book["exposure"] = [{"symbol": f"QZ{i}", "weightPercentage": i} for i in range(1, 6)]
    leg = ex.get_held_by("QQZX", wait_s=5)["held_by"]
    assert [r["etf"] for r in leg["rows"]] == ["QZ5", "QZ4"] and leg["cut"] is True and leg["total"] == 5


def test_weight_of_never_turns_missing_into_zero():
    assert ex.weight_of("5.3%") == 5.3 and ex.weight_of(0) == 0.0
    for v in (None, "", "%", "n/a", True, float("nan")):
        assert ex.weight_of(v) is None
