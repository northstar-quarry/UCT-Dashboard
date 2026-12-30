"""AN INTRADAY BUILD IS TOLD WHAT THE CHART SHOWS, AND THE VWAP NOTE SAYS WHAT ITS DAY ANCHOR DOES (2026-12-25).

`door_intraday_facts.text`: on an intraday chart, one fact line (extended hours or not, the newest bar's New York time
and where it is) and, when bars lie outside the regular session, one rule sentence (a return on such a bar skips every
drawing after it). Nothing on a daily chart; DOOR_INTRADAY_FACTS=off adds nothing. The bars below are written here.
"""
from __future__ import annotations

import datetime as dt
import json
import pathlib
import zoneinfo

import pytest

from api.services import door_intraday_facts as facts
from api.services import door_self_verify as dsv
from api.services import script_js_conversation as sjs

NY = zoneinfo.ZoneInfo("America/New_York")
ROOT = pathlib.Path(__file__).resolve().parents[1]
JS_LANE = ROOT / "app" / "src" / "components" / "chart" / "engine" / "jsLane"


def five_minute(day, start, end):
    """5-minute bars of a New York ``day`` from ``start`` to ``end`` ("HH:MM", end excluded), stamped in ms."""
    h, m = map(int, start.split(":"))
    at = dt.datetime(*day, h, m, tzinfo=NY)
    stop = dt.datetime(*day, *map(int, end.split(":")), tzinfo=NY)
    out = []
    while at < stop:
        out.append({"t": int(at.timestamp() * 1000), "o": 10, "h": 11, "l": 9, "c": 10, "v": 1000})
        at += dt.timedelta(minutes=5)
    return out


EXTENDED = five_minute((2026, 12, 22), "04:00", "20:00") + five_minute((2026, 12, 23), "04:00", "17:00")
REGULAR = five_minute((2026, 12, 22), "09:30", "16:00") + five_minute((2026, 12, 23), "09:30", "11:00")


@pytest.fixture(autouse=True)
def clean(monkeypatch):
    monkeypatch.delenv(facts.ENV, raising=False)


def held(bars):
    return lambda sym, tf, cap: list(bars)


def test_the_facts_of_an_extended_hours_chart_whose_newest_bar_is_after_the_close():
    assert facts.facts_of(EXTENDED) == {"extended": True, "newest": "16:55", "where": "after"}
    assert facts.facts_of(REGULAR) == {"extended": False, "newest": "10:55", "where": "inside"}
    assert facts.facts_of(five_minute((2026, 12, 23), "04:00", "08:00"))["where"] == "before"
    assert facts.facts_of([]) is None and facts.facts_of([{"t": 20261223}]) is None      # a daily key is no instant


def test_THE_CASE_an_intraday_chart_is_told_its_hours_its_newest_bar_and_the_one_rule():
    said = facts.text({"sym": "AAPL", "tf": "5"}, read=held(EXTENDED))
    assert "run through extended hours" in said and "newest bar is stamped 16:55 ET, after the regular session's close" in said
    assert said.endswith(facts.RULE) and facts.RULE.count(". ") == 0 and facts.RULE.strip().endswith(".")


def test_CONTROL_a_regular_hours_chart_gets_the_fact_and_no_rule():
    said = facts.text({"sym": "AAPL", "tf": "15"}, read=held(REGULAR))
    assert "hold the regular session only" in said and "10:55 ET, inside the regular session" in said
    assert facts.RULE not in said


@pytest.mark.parametrize("chart", [{"sym": "AAPL", "tf": "D"}, {"sym": "AAPL", "tf": "W"}, {"sym": "AAPL"},
                                   {"sym": "AAPL", "tf": "M"}, {"tf": "5"}, None])
def test_CONTROL_no_word_on_a_daily_or_longer_chart_or_no_chart(chart):
    assert facts.text(chart, read=held(EXTENDED)) == ""


def test_CONTROL_the_switch_and_no_bars_add_nothing(monkeypatch):
    assert facts.text({"sym": "AAPL", "tf": "5"}, read=held([])) == ""
    assert facts.text({"sym": "AAPL", "tf": "5"}, read=lambda *a: 1 / 0) == ""
    monkeypatch.setenv(facts.ENV, "off")
    assert facts.text({"sym": "AAPL", "tf": "5"}, read=held(EXTENDED)) == ""


def test_THE_WRITER_reads_it_in_its_request_on_an_intraday_chart_only(monkeypatch):
    monkeypatch.setattr(dsv, "read_history", held(EXTENDED))
    ask = "a line at the opening range high"
    intraday = sjs._request_text(ask, {"sym": "AAPL", "tf": "5"})
    daily = sjs._request_text(ask, {"sym": "AAPL", "tf": "D"})
    assert facts.RULE in intraday and "16:55 ET" in intraday
    assert facts.RULE not in daily and "ET, " not in daily
    monkeypatch.setenv(facts.ENV, "off")
    assert sjs._request_text(ask, {"sym": "AAPL", "tf": "D"}) == daily              # the daily request, byte for byte
    assert facts.RULE not in sjs._request_text(ask, {"sym": "AAPL", "tf": "5"})


# ------------------------------------------------------------------------------------------------ the vwap note

def _helper_note(sig_start):
    doc = json.loads((JS_LANE / "helperTable.json").read_text(encoding="utf-8"))
    return next(note for sig, _ret, note in doc["ta"] if sig.startswith(sig_start))


def test_the_vwap_note_says_its_day_anchor_takes_in_premarket_and_how_a_session_vwap_is_summed():
    note = _helper_note("vwap(")
    assert "New York day's first bar" in note and "04:00" in note and "premarket included" in note
    assert "bar.session.regular" in note and "bar.session.opens" in note
    assert "New York session" not in note and "RTH" not in note
    bands = _helper_note("vwapBands(")
    assert "anchor as in vwap" in bands and "premarket" in bands


def test_the_names_the_note_uses_are_the_preludes_own():
    prelude = (JS_LANE / "prelude.js").read_text(encoding="utf-8")
    assert "regular: daily ? true :" in prelude and "opens: daily ? true :" in prelude
    # the 'D' anchor restarts where the New York day changes (the bar's session day), premarket bars included
    assert 'return unit === "D" ? s.day' in prelude
