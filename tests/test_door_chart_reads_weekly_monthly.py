"""⭐⭐ (2026-12-22) THE DOOR'S OWN CHECK PLACES AN EARNINGS READ ON A WEEK AND A MONTH AS THE CHART DRAWS IT.

The chart places a figure on the weekly or monthly bar whose LAST SESSION is on or after the day it is known from, and
counts the days since a report to that last session (`pineFinancial.js::placeFinancial`, `deriveDaysSince`). The door's
port (`door_chart_reads.column`) knew the daily rule only, and its check was not run at all on those charts for a build
that reads the day count (`js_supply` answered None). Both are changed for the reads the catalogue lists there.

THE PROOF IS ONE FIXTURE: `tests/fixtures/door_chart_reads_weekly_monthly_parity.json` is what the browser engine draws
of five reports on 48 weeks and 12 months of 2025 (`financialWeeklyMonthlyParity.test.js` writes and holds it, through
the chart's own `computeFor`). This file places the same daily facts with the port and must agree bar for bar: a week
that ended on a 13:00 close (Thu 3 July), a week with no Friday session (Good Friday), a report made after the close of a
week's and a month's last session, one made before the open of it, and the week and month still being made.
"""
from __future__ import annotations

import json
from pathlib import Path

import pytest

from api.services import ast_data_supply as ads
from api.services import door_chart_reads as der
from api.services import door_self_verify as dsv
from api.services import pine_data_catalog as cat

FIX = json.loads((Path(__file__).parent / "fixtures" / "door_chart_reads_weekly_monthly_parity.json")
                 .read_text(encoding="utf-8"))
TODAY = FIX["today"]
DAYS, LATEST, GAP = "EV-FRD-D0", "EV-FRL-D0", "EV-FRG-D0"


def _doc(symbol="COST"):
    return {"state": "ready", "familyState": "ok", "symbol": symbol, "fields": FIX["fields"]}


def _listed():
    """The chart's own symbol's reads whose catalogue field names its charts: ``{id: that list}``. Never restated."""
    fields = cat.families(None)["financial"]["fields"]
    out = {}
    for name, spec in fields.items():
        if isinstance(spec, dict) and isinstance(spec.get("charts"), list):
            did = "EV-F%s-D0" % spec["code"]
            assert der.read_of(did)["field"] == name
            out[did] = spec["charts"]
    return out


def _column(did, tf, today=TODAY):
    return der.column(der.read_of(did), FIX["bars"][tf], _doc(), "COST", tf, today)


def _on(did, tf, day, today=TODAY):
    return dict(zip((b["t"] for b in FIX["bars"][tf]), _column(did, tf, today)))[day]


# ------------------------------------------------------------------------------------------------- the parity itself

def test_the_fixture_s_reads_are_the_catalogue_s_own_list():
    listed = _listed()
    assert sorted(listed) == FIX["reads"] and len(listed) >= 3
    assert {d for d, charts in listed.items() if "W" in charts} == {d for d, charts in listed.items() if "M" in charts}
    assert [d for d, charts in listed.items() if "W" not in charts] == [GAP]


@pytest.mark.parametrize("tf", ["W", "M"])
def test_EVERY_BAR_is_the_value_the_chart_draws(tf):
    bars, values = FIX["bars"][tf], 0
    for did in FIX["reads"]:
        ours, chart = _column(did, tf), FIX["placed"][tf][did]
        assert len(ours) == len(chart) == len(bars)
        for bar, a, b in zip(bars, ours, chart):
            assert a == b, (tf, did, bar["t"], a, b)
            values += a is not None
    assert values == (46 if tf == "W" else 13)                                     # CONTROL: not blank against blank


def test_A_WEEK_lands_a_report_by_its_last_session_and_counts_to_it():
    assert [_on(DAYS, "W", d) for d in ("2025-01-31", "2025-02-07", "2025-02-14")] == [None, 1, 8]
    assert [_on(DAYS, "W", d) for d in ("2025-04-18", "2025-04-25")] == [70, 8]     # Good Friday: to Thursday 17
    assert [_on(DAYS, "W", d) for d in ("2025-06-27", "2025-07-04", "2025-07-11")] == [71, 0, 8]   # the 13:00 Thursday
    assert [_on(DAYS, "W", d) for d in ("2025-10-31", "2025-11-07")] == [120, 7]    # after Friday's close: next week
    assert [_on(DAYS, "W", d) for d in ("2025-11-21", "2025-11-28")] == [21, 0]     # before the open of the last session
    assert [_on(LATEST, "W", d) for d in ("2025-11-21", "2025-11-28")] == [None, 0]


def test_A_MONTH_is_counted_to_its_last_session_never_its_first_day():
    assert [_on(DAYS, "M", d) for d in ("2025-01-01", "2025-02-01", "2025-03-01")] == [None, 22, 53]
    assert [_on(DAYS, "M", d) for d in ("2025-10-01", "2025-11-01")] == [120, 0]


def test_the_bar_still_being_made_counts_to_today_and_a_finished_one_to_its_end():
    assert _on(DAYS, "W", "2025-12-05") == 5 and _on(DAYS, "M", "2025-12-01") == 5
    assert _on(DAYS, "W", "2025-12-05", today="2025-12-08") == 7                    # CONTROL: over, so to Friday 5
    assert _on(DAYS, "M", "2025-12-01", today="2026-01-02") == 33                   # to Wednesday 31 December
    assert _on(DAYS, "W", "2025-11-28", today="2025-12-03") == 0                    # a finished week never moves


def test_the_clock_s_day_is_new_york_s(monkeypatch):
    monkeypatch.setattr(der, "today_in_new_york", lambda: "2025-12-03")
    assert der.column(der.read_of(DAYS), FIX["bars"]["W"], _doc(), "COST", "W")[-1] == 5


def test_THE_GAP_is_left_blank_on_a_week_and_a_month_as_the_chart_leaves_it():
    for tf in ("W", "M"):
        col = _column(GAP, tf)
        assert isinstance(col, der.LeftBlank) and col == [None] * len(FIX["bars"][tf])
        # the chart's own order: settled before the document is read (a document still on its way included)
        assert isinstance(der.column(der.read_of(GAP), FIX["bars"][tf], {"state": "pending"}, "COST", tf), der.LeftBlank)
    assert not isinstance(_column(DAYS, "W"), der.HeldNone)                         # CONTROL: a placed read is a plain column


def test_CONTROL_a_daily_chart_is_placed_exactly_as_before():
    days = [{"t": d, "o": 10.0, "h": 11.0, "l": 9.0, "c": 10.5, "v": 1}
            for d in ("2025-07-01", "2025-07-02", "2025-07-03", "2025-07-07", "2025-07-08")]
    assert der.column(der.read_of(DAYS), days, _doc(), "COST") == [75.0, 76.0, 0.0, 4.0, 5.0]
    assert der.column(der.read_of(DAYS), days, _doc(), "COST", "D", "2025-07-02") == [75.0, 76.0, 0.0, 4.0, 5.0]
    with pytest.raises(der.NotSupplied):
        der.column(der.read_of(DAYS), days, _doc(), "COST", "60")


def test_a_week_and_a_month_are_read_wherever_the_bar_is_stamped():
    assert der.bar_sessions(["2025-07-04", "2025-06-30", "2025-07-02"], "W") == [("2025-06-30", "2025-07-03")] * 3
    assert der.bar_sessions(["2025-04-18"], "W") == [("2025-04-14", "2025-04-17")]
    assert der.bar_sessions(["2025-11-01", "2025-11-28"], "M") == [("2025-11-03", "2025-11-28")] * 2
    assert der.bar_sessions(["2025-07-04"], "D") == [("2025-07-04", "2025-07-04")]


def test_a_figure_public_before_the_first_bar_s_first_session_did_not_step_there():
    """`gaps` on reads a figure on its own step bar only. A week's first bar opens on its FIRST session: a figure known
    inside that week stepped there, one known before it did not (`placeFinancial`: ``sessions[0].open``)."""
    bars = FIX["bars"]["W"][4:8]                                                    # Fri 7 Feb .. Fri 28 Feb
    field = {"points": [{"knownFrom": "2025-02-05", "v": 3.0}]}
    spans = der.bar_sessions([b["t"] for b in bars], "W")
    inside = ads.place_financial(field, bars, True, [last for _f, last in spans], spans[0][0])
    assert inside["series"][0]["c"] == 3.0
    before = ads.place_financial({"points": [{"knownFrom": "2025-01-30", "v": 3.0}]}, bars, True,
                                 [last for _f, last in spans], spans[0][0])
    assert before["series"][0]["c"] != before["series"][0]["c"]                     # NaN: carried in, not stepped


# ------------------------------------------------------------------------------------------- what the check is handed

JS = ("indicator({ name: 'r', inputs: {}, data: ['%s'],\n  outputs: { x: { type: 'line' } },\n"
      "  compute(bar) { return { x: bar.data('%s') } } })")
HELPER = ("indicator({ name: 'r', inputs: {}, data: ['EV-FRD-D0'],\n  outputs: { x: { type: 'line' } },\n"
          "  compute(bar) { const e = bar.earnings(); return { x: %s } } })")


@pytest.mark.parametrize("tf", ["W", "M"])
def test_THE_CHECK_is_handed_the_day_counts_on_a_weekly_and_a_monthly_chart(monkeypatch, tf):
    monkeypatch.setattr(ads, "financial_document", lambda sym: _doc(sym))
    monkeypatch.setattr(der, "today_in_new_york", lambda: TODAY)
    for did in (DAYS, LATEST):
        supply = dsv.js_supply(JS % (did, did), "COST", tf)
        assert supply is not None                                                   # ⚰️ None: the build was never run
        assert supply(FIX["bars"][tf])["data_columns"][did] == FIX["placed"][tf][did]
    assert dsv.js_supply(HELPER % "e.daysSince", "COST", tf) is not None


@pytest.mark.parametrize("tf", ["W", "M"])
def test_a_build_that_reads_the_gap_there_is_not_run_as_before(monkeypatch, tf):
    """The chart leaves the gap blank on a week or a month and names it; the build ships with the read named and is
    never sent back for it (`door_stopped_build.blank_reads`). A run would find its output empty and send it back."""
    monkeypatch.setattr(ads, "financial_document", lambda sym: _doc(sym))
    assert dsv.js_supply(JS % (GAP, GAP), "COST", tf) is None
    assert dsv.js_supply(HELPER % "e.gap", "COST", tf) is None
    assert der.charted([DAYS], HELPER % "e.gap", tf) == {} and der.charted([DAYS, GAP], "", tf).keys() == {DAYS}
    assert dsv.js_supply(HELPER % "e.gap", "COST", "D") is not None                 # CONTROL: a daily chart runs it


def test_only_the_reads_the_catalogue_lists_for_that_chart_and_only_these_three_charts():
    unlisted = "EV-FNE-D0"                                                          # the next report: no `charts` list
    assert der.read_of(unlisted)["charts"] is None
    assert der.charted([unlisted, DAYS], "", "D").keys() == {unlisted, DAYS}        # CONTROL: daily, every one, as before
    assert der.charted([unlisted, DAYS], "", "W").keys() == {DAYS}
    for tf in ("60", "5", "2W", "1W", "", None):
        assert der.charted([DAYS], "", tf) == {}
    assert dsv.js_supply(JS % (unlisted, unlisted), "COST", "W") is None            # as before: not run
    assert dsv.js_supply(JS % (DAYS, DAYS), "COST", "60") is None


def test_alerts_and_scans_keep_their_own_rule():
    for tf in ("W", "M", "D"):
        assert ads.lane_refusal(DAYS, tf)[0] == ads.NOT_ON_SERVER
    assert ads.SERVER_TIMEFRAMES == ("D",)
