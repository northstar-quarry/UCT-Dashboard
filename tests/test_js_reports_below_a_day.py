"""⭐⭐ (2026-12-31) ``bar.earnings()`` on bars below a day, on the server: the same table of cases the chart is held to
(``jsLaneEarningsBelowADay.test.js``), through the alert lane's own supply."""
from __future__ import annotations

import json
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest

from api.services import alert_user_series as aus
from api.services import ast_data_supply as ads
from api.services import door_chart_reads as der
from api.services import script_server_lane as ssl

FIX = json.loads((Path(__file__).parent / "fixtures" / "js_reports_below_a_day.json").read_text(encoding="utf-8"))
ET = ZoneInfo("America/New_York")
BARS = [{"t": int(datetime.fromisoformat(b["t"]).replace(tzinfo=ET).timestamp()), "o": b["o"], "h": max(b["o"], b["c"]),
         "l": min(b["o"], b["c"]), "c": b["c"], "v": 1000} for b in FIX["bars"]]
POINTS = [{"knownFrom": k, "periodEnd": on, "v": 1} for k, on in zip(FIX["known"], FIX["on"])]
DOC = {"state": "ready", "fields": {"UCT_EARNINGS_DAYS_SINCE:D": {"state": "ok", "points": POINTS[::-1]}}}
PROGRAM = """indicator({ name: 'e', data: ['EV-FRD-D0'], outputs: { rep: { type: 'value' }, since: { type: 'value' }, gap: { type: 'value' },
  days: { type: 'value' } }, compute(bar) { const e = bar.earnings();
  return { rep: e.reported ? 1 : 0, since: e.barsSince, gap: e.gap, days: e.daysSince } } })"""


class _Fn:
    @staticmethod
    def column(bars, params, tf=None, sym=None):
        return [94.0] * len(bars)


@pytest.fixture()
def held(monkeypatch):
    monkeypatch.setattr(ads, "financial_document", lambda sym, *a, **k: DOC)
    monkeypatch.setattr(aus, "call_series", lambda f, bars, params, tf=None, sym=None: f(bars, params, tf=tf, sym=sym))


def _col(r, k):
    return [None if v is None else round(v, 6) for v in r["columns"][k]]


@pytest.mark.skipif(not ssl.available(), reason="quickjs is not installed")
def test_a_report_is_on_the_first_regular_bar_of_its_session_as_on_the_chart(held):
    supply = aus._script_data_supply({"EV-FRD-D0": _Fn}, BARS, "30", "AAPL")
    assert supply[der.REPORTS_KEY] == {"known": FIX["known"], "on": FIX["on"]}
    r = ssl.run(PROGRAM, BARS, data_columns=supply)
    assert _col(r, "rep") == FIX["reported"] and _col(r, "since") == FIX["barsSince"]
    assert _col(r, "gap") == FIX["gap"] and _col(r, "days") == FIX["daysSince"]


def test_a_daily_alert_is_handed_the_read_alone(held):
    for tf in ("D", "W", "M"):
        assert list(aus._script_data_supply({"EV-FRD-D0": _Fn}, BARS, tf, "AAPL")) == ["EV-FRD-D0"]


def test_the_list_is_empty_where_there_is_no_report():
    for doc in (None, {}, {"fields": {"UCT_EARNINGS_DAYS_SINCE:D": {"state": "none", "points": []}}}):
        assert der.report_sessions(doc) == {"known": [], "on": []}
