"""⭐⭐ (2027-01-01) THE DAY A STOCK FIRST TRADED, READ BY AN INDICATOR.

An IPO's opening range was drawn on the oldest bar the chart held, because no program could
read a stock's listing day, though the chart itself shows an "IPO" badge on it. `EV-FID-D0` is the days since that day.
"""
import importlib

import pytest

from api.services import pine_financial as pf, pine_financial_uct as pu

SPEC = {"store": "listing", "licence": {"vendor": "massive", "dataClass": "reference"}}
BLOCK = {"id": "UCT_DAYS_SINCE_IPO", "period": "D", "series": "listing_day", "unit": "days"}


def _field(answer, monkeypatch):
    monkeypatch.setattr(pu, "listing_reader", lambda sym: answer)
    return pu.field(dict(BLOCK), SPEC, {"uct": {"listing": pu.read_listing("zzzz")}}, "ZZZZ")


def test_it_is_one_point_on_the_first_session_the_stock_traded(monkeypatch):
    got = _field({"list_date": "2026-10-13", "first_trade_date": "2026-10-14", "first_trade_final": True}, monkeypatch)
    assert got["state"] == "ok" and len(got["points"]) == 1
    p = got["points"][0]
    assert (p["knownFrom"], p["periodEnd"], p["staleFrom"]) == ("2026-10-14", "2026-10-14", None)
    assert p["v"] == (pu.date(2026, 10, 14) - pu._EPOCH).days


@pytest.mark.parametrize("answer", [
    {"list_date": "2026-10-13", "first_trade_date": "2026-10-13", "first_trade_final": False},     # still being worked out
    {"list_date": None, "first_trade_date": None, "first_trade_final": False}, None, {}])
def test_a_day_uct_has_not_settled_on_is_no_value_never_a_guess(answer, monkeypatch):
    got = _field(answer, monkeypatch)
    assert got["state"] != "ok" and not got["points"] and "first trading day" in got["why"]


def test_a_day_still_being_worked_out_is_asked_for_again_and_a_missing_one_is_not(monkeypatch):
    for name in ("read_rs_rating", "read_uct20", "read_exposure", "read_estimates", "read_insider", "read_news", "read_earnings"):
        monkeypatch.setattr(pu, name, lambda *a: None)
    for name in ("_econ", "_more", "_levels"):
        monkeypatch.setattr(pu, name, lambda: type("None_", (), {"read_all": staticmethod(lambda *a: None), "read": staticmethod(lambda *a: None)}))
    monkeypatch.setattr(pu, "listing_reader", lambda sym: {"first_trade_date": "2026-10-13", "first_trade_final": False})
    assert pu.read_all("ZZZZ")["late"] == ["listing"]
    monkeypatch.setattr(pu, "listing_reader", lambda sym: {"first_trade_date": None})
    assert "late" not in pu.read_all("ZZZZ")
    monkeypatch.setattr(pu, "listing_reader", None)                         # a process that serves no listing route
    assert "late" not in pu.read_all("ZZZZ") and pu.read_listing("ZZZZ")["state"] == "none"


def test_the_listing_route_hands_its_reader_in():
    route = importlib.import_module("api.routers.ticker_meta")
    assert pu.listing_reader is route.get_ipo_date
    assert pf.field_map()["UCT_DAYS_SINCE_IPO:D"]["store"] in pu.UCT_STORES


def test_it_counts_from_one_day_so_the_report_rules_never_name_it():
    from api.services import data_catalogue, definition_conversation as dc
    assert "UCT_DAYS_SINCE_IPO" not in dc.days_since_fields() and "UCT_EARNINGS_DAYS_SINCE" in dc.days_since_fields()
    assert dc.daily_only_names(["EV-FID-D0"], {"tf": "5"}) == [] != dc.daily_only_names(["EV-FRD-D0"], {"tf": "5"})
    assert "EV-FID-D0" not in data_catalogue.days_since_rule() and "EV-FID-D0" in data_catalogue.index_text()


@pytest.mark.parametrize("ask,told", [
    ("keep the IPO session's range on screen", True), ("anchor a VWAP to the day it went public", True),
    ("plot the 20 EMA", False), ("equipos and tripod", False)])
def test_a_request_about_the_ipo_is_told_where_the_day_is(ask, told):
    from api.services import door_build_rules as r
    assert (r.LISTING_RULE in r.js_gated_text(ask)) is told
