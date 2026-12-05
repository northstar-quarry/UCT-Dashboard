"""R4 (2026-12-05 live: "since 2000" answered from 2003 and Thanksgivings went missing, with no reason): when the
studied start is LATER than the start asked, the window line says so with its cause, from a CLOSED list, in #3968's
one dated-start record (display.history_start_words):

    "Requested from Jan 1, 2000; studied from Sep 10, 2003 because SPY's stored history starts Sep 10, 2003 (UCT's
     research floor for price history: earlier prices are excluded from research)."

causes: floor (today.ERA_FLOOR cut the dataset), warmup (a derived field's seeding sessions), calendar (the NYSE
calendar UCT holds starts later), history (the dataset's stored history starts later). Nothing explains it -> nothing
is claimed. A start on a weekend or holiday is not late. A calendar window the dates ask for that ends before the stored
history is COUNTED (before_history), never dropped silently. Invented fixtures (the series world); no real value.
"""
from __future__ import annotations

import pytest

from api.services.uct_agent.study import exec as X
from api.services.uct_agent.study import plan as P
from api.services.uct_agent.study import present
from api.services.uct_agent.study import today as T

from tests.test_uct_agent_study_series import SPY_CLOSE, SPY_DAY, world  # noqa: F401 — fixture used by name
from tests._study_fixtures import study_datasets_listed  # noqa: F401 — fixture used by name

pytestmark = pytest.mark.usefixtures("study_datasets_listed")

BR = {"ds": "breadth.daily", "key": {"universe": "us"}, "field": "pct_above_50sma"}


def _drops(dates, events=SPY_DAY, op="lte", v=-3):
    plan = {"v": 1, "nodes": [
        {"id": "n1", "op": "find", "in": {"x": events}, "args": {"cond": {"s": "x", "op": op, "v": v}, "episodes": "all"}},
        {"id": "n2", "op": "forward", "in": {"s": SPY_CLOSE, "at": "$n1"},
         "args": {"horizons": [{"sessions": 5}], "kind": "return"}}],
        "show": {"tables": ["$n2"], "summary": "tables.v1"}}
    if dates is not None:
        plan["dates"] = dates
    return plan


def _research(plan, turn="t-trunc"):
    norm, why = P.validate(plan)
    assert why is None, why
    res = X.run(norm, user_id=7, turn_id=turn)
    r = present.research(norm, res["nodes"], res["tables"], res.get("window"))
    assert r is not None
    return res, r


def test_the_research_floor_is_named_when_the_dates_ask_for_earlier(world):
    world.price_first = "2001-01-02"                     # stored before the floor: the floor cuts it
    _res, r = _research(_drops({"from": "2000"}))
    text = r["window"]["text"]
    assert "Requested from Jan 1, 2000; studied from Sep 10, 2003 because SPY's stored history starts Sep 10, 2003" in text
    assert "research floor for price history" in text
    assert r["window"]["truncated"] == {"asked_from": "2000-01-01", "used_from": "2003-09-10", "cause": "floor"}


def test_a_dataset_whose_history_starts_later_is_named_with_its_date(world):
    world.breadth_first = "2010-01-04"
    _res, r = _research(_drops({"from": "2005"}, events=BR, op="lt", v=30))
    text = r["window"]["text"]
    assert "Requested from Jan 1, 2005; studied from Jan 4, 2010 because" in text and "starts Jan 4, 2010" in text
    assert r["window"]["truncated"]["cause"] == "history"
    assert text.count("starts Jan 4, 2010") == 1                       # #3968's start line is not repeated


def test_a_start_inside_the_history_adds_nothing(world):
    _res, r = _research(_drops({"from": "2012"}))
    assert "Requested from" not in r["window"]["text"] and "truncated" not in r["window"]


def test_a_start_on_a_weekend_or_holiday_is_not_late(world):
    world.price_first = "2001-01-02"
    _res, r = _research(_drops({"from": "2004-01-01"}))      # a holiday: the first session is Jan 2, 2004
    assert "Requested from" not in r["window"]["text"]


def test_no_start_asked_claims_nothing(world):
    world.price_first = "2001-01-02"
    _res, r = _research(_drops(None))
    assert "Requested from" not in (r["window"] or {}).get("text", "")


def test_the_cause_list_is_closed():
    assert set(present.TRUNC_WHY) == {"floor", "warmup", "calendar", "history"}


@pytest.mark.parametrize("info,cause", [
    ({"first": "2010-01-04", "label": "us"}, "history"),
    ({"first": "2003-09-10", "label": "SPY", "floor": "2003-09-10"}, "floor"),
    ({"first": "2008-03-01", "label": "nyse", "warmup": 9, "warmup_n": 10}, "warmup")])
def test_each_cause_from_the_dataset_record(info, cause):
    class _T:
        meta = {"datasets": {"x.daily": info}}
    got = present.truncation_cause({"asked": {"from": "2000-01-01"}}, {"from": info["first"]}, [_T()])
    assert got["cause"] == cause and got["first"] == info["first"]
    if cause == "warmup":
        assert "first 9 stored sessions only seed its 10-session average" in got["why"]


def test_the_calendar_start_is_the_cause_when_no_dataset_explains_it():
    got = present.truncation_cause({"asked": {"from": "1995-01-01"}}, {"from": T.CAL_FIRST}, [])
    assert got["cause"] == "calendar"
    line = present.truncation_line({"asked": {"from": "1995-01-01"}}, got)
    assert line.startswith("Requested from Jan 1, 1995; studied from Jan 3, 2000 because the stored history of the NYSE "
                           "calendar UCT holds starts Jan 3, 2000")


def test_nothing_explains_it_nothing_is_claimed():
    class _T:
        meta = {"datasets": {"x.daily": {"first": "2001-01-02", "label": "x"}}}
    assert present.truncation_cause({"asked": {"from": "2005-01-01"}}, {"from": "2007-03-01"}, [_T()]) is None


# ── calendar windows before the stored history are counted ───────────────────────────────────────────────────

def _thanksgiving(dates):
    return {"v": 1, "dates": dates, "nodes": [
        {"id": "n1", "op": "calendar_events", "in": {"s": SPY_CLOSE}, "args": {"rule": "holiday_week",
                                                                               "holiday": "thanksgiving"}},
        {"id": "n2", "op": "stats", "in": {"t": "$n1"}, "args": {"of": "close.window"}}],
        "show": {"tables": ["$n1", "$n2"], "summary": "stats.v1"}}


def test_thanksgiving_weeks_before_the_history_are_counted_never_dropped(world):
    world.price_first = "2006-01-03"
    res, r = _research(_thanksgiving({"from": "2000"}))
    cov = res["tables"]["n1"].meta["coverage"]
    assert cov["before_history"] == 6                              # 2000 .. 2005: asked, and before the history
    assert any("6 event(s) before that weren't measured" in c for c in r["caveats"]), r["caveats"]
    assert "Requested from Jan 1, 2000; studied from" in r["window"]["text"]


def test_an_unbounded_calendar_study_counts_no_years_before_the_history(world):
    world.price_first = "2006-01-03"
    res, _r = _research({**_thanksgiving({"from": "2010"}), "dates": {"from": "2010"}})
    assert res["tables"]["n1"].meta["coverage"]["before_history"] == 0
