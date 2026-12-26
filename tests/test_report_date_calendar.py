"""The Calendar's later weeks and the day picked for the whole site (`api/services/report_date.py`)."""
from __future__ import annotations

import datetime as dt
import json

import pytest

import api.routers.calendar as cal
from api.services import earnings_session_resolver as S, report_date as R

TODAY = "2026-12-25"


def fh(sym, ds, hour="amc"):
    return {"symbol": sym, "date": ds, "hour": hour, "epsEstimate": 1.0, "revenueEstimate": 1e9}


def fmp(sym, ds):
    return {"symbol": sym, "date": ds, "epsEstimated": 1.0, "revenueEstimated": 1e9}


@pytest.fixture
def week(monkeypatch, tmp_path):
    monkeypatch.setenv("SCREENER_EDATES_ARTIFACT", str(tmp_path / "dates.json"))
    monkeypatch.setattr(R, "_today", lambda: TODAY)
    monkeypatch.setattr(R, "_file", {"key": None, "rows": {}})
    monkeypatch.setattr(cal, "_today_et", lambda: dt.date.fromisoformat(TODAY))
    monkeypatch.setattr(cal, "_load_cap_universe", lambda: set())
    monkeypatch.setattr(cal, "_is_us_symbol", lambda s: True)
    monkeypatch.setattr(cal, "_finviz_week_filter", lambda monday, today: None)
    for name in ("_curate_econ_events", "_attach_names", "_attach_date_moves", "_attach_entities",
                 "_attach_release_times", "_prune_stopped", "_prune_superseded"):
        monkeypatch.setattr(cal, name, lambda *a, **kw: None)

    def build(monday, fh_rows, fmp_rows, picks):
        (tmp_path / "dates.json").write_text(json.dumps(
            {"as_of": TODAY, "picked": True, "rows": {s: {"date": d, "session": "tbd"} for s, d in picks.items()}}), encoding="utf-8")
        monday = dt.date.fromisoformat(monday)
        span = [str(monday + dt.timedelta(i)) for i in range(-1, 5)]
        monkeypatch.setattr(cal, "_fh_get_month", lambda a, b: {"earningsCalendar": [r for r in fh_rows if r["date"] in span]})
        monkeypatch.setattr(cal, "_fmp_range_week", lambda a, b: ([r for r in fmp_rows if r["date"] in span], None))
        out = cal._build_range_week(monday)
        return {e["sym"]: (ds, b, bool(e.get("date_est"))) for ds, day in out["days"].items() for b in ("bmo", "amc", "tbd") for e in day.get(b) or []}
    return build


FH = [fh("AAPL", "2027-01-27"), fh("GM", "2027-01-26", "bmo")]
FMP = [fmp("AAPL", "2027-02-04"), fmp("GM", "2027-01-26"), fmp("SNY", "2027-02-04")]
PICKS = {"AAPL": "2027-01-28", "GM": "2027-01-26", "SNY": "2027-01-28"}


def test_a_report_is_on_one_week_and_on_the_picked_day(week):
    assert week("2027-01-25", FH, FMP, PICKS) == {"AAPL": ("2027-01-28", "amc", True), "GM": ("2027-01-26", "bmo", False),
                                                  "SNY": ("2027-01-28", "tbd", True)}
    assert week("2027-02-01", FH, FMP, PICKS) == {}


def test_without_a_pick_the_week_is_the_vendors_as_before(week):
    assert week("2027-02-01", FH, FMP, {}) == {"AAPL": ("2027-02-04", "tbd", True), "SNY": ("2027-02-04", "tbd", True)}


def test_of_two_confirmed_days_the_calendar_shows_the_one_picked_for_the_whole_site(week, monkeypatch, tmp_path):
    """WFRD, 2026-12-26: Feb 3 on EarningsWhispers' list, which the Calendar asks first; Feb 2 after the close confirmed at Yahoo."""
    monkeypatch.setenv("CALENDAR_TBD_RESOLVER", "1")
    listed = {}
    monkeypatch.setattr(S, "_confirmed_day", lambda ds: listed.get(ds, {})); monkeypatch.setattr(S, "_yahoo", {}.get)
    monkeypatch.setattr(S, "_company", lambda s: {}); monkeypatch.setattr(S, "_press", lambda s, today: {})
    monkeypatch.setattr(S, "_persist_health", lambda: None)
    rows = [fh("WFRD", "2027-02-02", "")], [fmp("WFRD", "2027-02-02")]
    row = {"date": "2027-02-02", "session": "amc", "over": "2027-02-03"}
    def shown(day, src="earningswhispers"):
        listed.clear(); listed[day] = {"WFRD": ("bmo", src)}
        monkeypatch.setattr(R, "_picked", lambda: {"WFRD": row})
        return week("2027-02-01", *rows, {})["WFRD"]
    assert shown("2027-02-03") == ("2027-02-02", "amc", False)
    assert shown("2027-02-04") == ("2027-02-04", "bmo", False)               # a day it names since is news
    assert shown("2027-02-03", "nasdaq") == ("2027-02-03", "bmo", False)     # the exchange's own list was not the one passed over


@pytest.mark.parametrize("sec_answers", [True, False])
def test_a_foreign_companys_unannounced_report_is_there_whether_or_not_the_sec_answered_in_time(week, monkeypatch, sec_answers):
    """STNE and ZGN, 2026-12-26: in one build of a far week and gone from the next."""
    monkeypatch.setenv("CALENDAR_TBD_RESOLVER", "1")
    monkeypatch.setattr(S, "_confirmed_day", lambda ds: {}); monkeypatch.setattr(S, "_yahoo", lambda s: None)
    monkeypatch.setattr(S, "_company", lambda s: {"filings": [], "no_10q": True, "foreign": s != "PEO"} if sec_answers else None)
    monkeypatch.setattr(S, "_press", lambda s, today: {}); monkeypatch.setattr(S, "_persist_health", lambda: None)
    got = week("2027-03-08", [], [fmp("STNE", "2027-03-08"), fmp("PEO", "2027-03-09")], {"STNE": "2027-03-08", "PEO": "2027-03-09"})
    assert got["STNE"] == ("2027-03-08", "tbd", True)
    assert ("PEO" in got) is not sec_answers            # a fund is still removed


def test_the_last_step_keeps_a_guess_on_the_picked_day_and_takes_a_confirmed_one_to_the_companys(week, monkeypatch):
    said = {"XERS": {"date": "2027-03-04", "session": "bmo", "confirmed": False}, "KIM": {"date": "2027-03-04", "session": "bmo", "confirmed": True}}
    monkeypatch.setenv("CALENDAR_TBD_RESOLVER", "1")
    monkeypatch.setattr(S, "_confirmed_day", lambda ds: {}); monkeypatch.setattr(S, "_yahoo", said.get)
    monkeypatch.setattr(S, "_company", lambda s: {}); monkeypatch.setattr(S, "_press", lambda s, today: {})
    monkeypatch.setattr(S, "_persist_health", lambda: None)
    got = week("2027-03-01", [fh("XERS", "2027-03-01", ""), fh("KIM", "2027-03-01", "")], [fmp("XERS", "2027-03-01"), fmp("KIM", "2027-03-01")],
               {"XERS": "2027-03-01", "KIM": "2027-03-01"})
    assert got["XERS"][0] == "2027-03-01" and got["KIM"] == ("2027-03-04", "bmo", False)
