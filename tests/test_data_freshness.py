"""H10 (2026-11-29) -- data health: a freshness target per family, a late feed never drawn stale.

Hand-checked fixtures, every date worked out by hand against the 2026 NYSE calendar (Thanksgiving Thursday 2026-11-26
is the one holiday in the window) and CFTC's own 2026 schedule (`cot_release_schedule.json`: the report of as-of
Tuesday 2026-11-24 is released Monday 2026-11-30):

  * the deadlines of each rule (`data_freshness.due_of`);
  * a weekly survey that STOPS after Wednesday 2026-11-18: served through Friday 2026-11-27, and Monday 2026-11-30 is the
    exact bar where withholding starts (the old 12-day carry drew the 11-18 reading there, stale);
  * a COT stream that stops after the report released Friday 2026-11-13 (as-of 2026-11-10): served through Monday
    2026-11-23, withheld from Tuesday 2026-11-24 (the old 12-day carry ran to Wednesday 2026-11-25);
  * ON SCHEDULE both serve byte-identical bars to the old rule;
  * the bars answer carries the block (`build_bars`), and every family's read is still refused where alerts, scans and
    backtests compute (the Python twins), so no late feed can fire an alert off a stale value.

⛔ MUTATION PROOF (`ci/mutants/h10-data-late.json`): with the deadline check in `step_to_daily` removed, the stopped
survey is carried onto 2026-11-30 again and this file fails.
"""
from __future__ import annotations

import json

import pytest

from api.services import data_freshness as df
from api.services import ast_interpret
from api.services.market_indicators import registry as reg
from api.services.market_indicators import series as ms


SESSIONS = ["2026-11-09", "2026-11-10", "2026-11-11", "2026-11-12", "2026-11-13", "2026-11-16", "2026-11-17",
            "2026-11-18", "2026-11-19", "2026-11-20", "2026-11-23", "2026-11-24", "2026-11-25", "2026-11-27",
            "2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"]


def test_the_deadline_of_each_rule_by_hand():
    # daily: the newest session Wednesday 11-25; the next (Friday 11-27, after Thanksgiving) due; one session of slack
    # (Monday 11-30); late from Tuesday 12-01
    assert df.due_of(df.RULE_DAILY, "2026-11-25") == {"nextDue": "2026-11-27", "lateFrom": "2026-12-01"}
    assert df.due_of(df.RULE_DAILY, "2026-11-20") == {"nextDue": "2026-11-23", "lateFrom": "2026-11-25"}
    # weekly survey: dated Wednesday 11-18; the next survey Wednesday 11-25 is public Thursday 11-26; slack Friday 11-27
    assert df.due_of(df.RULE_WEEKLY_SURVEY, "2026-11-18") == {"nextDue": "2026-11-26", "lateFrom": "2026-11-28"}
    # COT: as-of Tuesday 11-10 (released Friday 11-13); the next as-of week's Friday 11-20; slack Monday; late Tuesday
    assert df.due_of(df.RULE_WEEKLY_COT, "2026-11-13", "2026-11-10") == {"nextDue": "2026-11-20", "lateFrom": "2026-11-24"}
    # COT across Thanksgiving: as-of 11-17's successor (as-of 11-24) is released Monday 11-30 (CFTC's 2026 schedule)
    assert df.due_of(df.RULE_WEEKLY_COT, "2026-11-20", "2026-11-17") == {"nextDue": "2026-11-30", "lateFrom": "2026-12-02"}
    # ⛔ never a guess: an unknown rule, an unreadable day, a COT row without its as-of
    assert df.due_of("monthly", "2026-11-18") is None
    assert df.due_of(df.RULE_DAILY, "soon") is None
    assert df.due_of(df.RULE_WEEKLY_COT, "2026-11-13") is None
    assert df.block(df.RULE_DAILY, None, None) is None


def _survey(days_values):
    return [{"t": d, "v": v} for d, v in days_values]


def test_a_survey_that_stops_is_withheld_from_the_first_late_session():
    pts = _survey([("2026-11-11", 37.5), ("2026-11-18", 41.25)])
    old = ms.step_to_daily(pts, SESSIONS)
    new = ms.step_to_daily(pts, SESSIONS, rule=df.RULE_WEEKLY_SURVEY)
    # the old 12-day carry drew the 11-18 reading on Monday 11-30 (age 12), a week after the next survey was due
    assert [b["t"] for b in old][-1] == "2026-11-30" and old[-1]["c"] == 41.25
    # now: the 11-18 reading stands through Friday 11-27 and Monday 11-30 is where withholding starts
    assert [b["t"] for b in new] == SESSIONS[2:14]
    assert new[-1]["t"] == "2026-11-27" and "2026-11-30" not in {b["t"] for b in new}
    # every bar it does draw is the old rule's bar, byte for byte
    assert json.dumps(new) == json.dumps(old[:len(new)])


def test_a_survey_on_schedule_is_byte_identical():
    pts = _survey([("2026-11-11", 37.5), ("2026-11-18", 41.25), ("2026-11-25", 39.0), ("2026-12-02", 44.0)])
    assert json.dumps(ms.step_to_daily(pts, SESSIONS, rule=df.RULE_WEEKLY_SURVEY)) == json.dumps(ms.step_to_daily(pts, SESSIONS))


def test_a_cot_stream_that_stops_and_one_on_schedule():
    stopped = [{"t": "2026-11-06", "v": -10.0, "asof": "2026-11-03"}, {"t": "2026-11-13", "v": -12.0, "asof": "2026-11-10"}]
    cal = ms.weekday_calendar("2026-11-06", "2026-12-04")
    old = ms.step_to_daily(stopped, cal)
    new = ms.step_to_daily(stopped, cal, rule=df.RULE_WEEKLY_COT)
    assert old[-1]["t"] == "2026-11-25"                         # 12 days of the 11-13 report, the last 7 stale
    assert new[-1]["t"] == "2026-11-23" and new[-1]["c"] == -12.0
    assert json.dumps(new) == json.dumps(old[:len(new)])
    on = stopped + [{"t": "2026-11-20", "v": -11.0, "asof": "2026-11-17"}, {"t": "2026-11-30", "v": -9.0, "asof": "2026-11-24"}]
    assert json.dumps(ms.step_to_daily(on, cal, rule=df.RULE_WEEKLY_COT)) == json.dumps(ms.step_to_daily(on, cal))


def test_the_bars_answer_carries_the_block(monkeypatch):
    row = reg.get("AAII:BULLS")
    assert row is not None and ms.freshness_rule_of(row) == df.RULE_WEEKLY_SURVEY
    monkeypatch.setattr(ms, "survey_observations", lambda r: _survey([("2026-11-11", 37.5), ("2026-11-18", 41.25)]))
    monkeypatch.setattr(ms, "session_calendar", lambda universe="us", since="": [d for d in SESSIONS if d >= since])
    res = ms.build_bars("AAII:BULLS", "D", 5000)
    assert res["bars"][-1]["t"] == "2026-11-27"
    assert res["freshness"] == {"rule": "weekly-survey", "lastUpdated": "2026-11-18", "historyBegins": "2026-11-11",
                                "nextDue": "2026-11-26", "lateFrom": "2026-11-28"}
    # the weekly chart reads the same block (computed from the daily series before the resample)
    assert ms.build_bars("AAII:BULLS", "W", 5000)["freshness"] == res["freshness"]
    # every family the vocabulary reads through `bars` has a rule: none is left to a guess
    for fam_row in reg.published_rows():
        if fam_row.source_type in (reg.SRC_SURVEY, reg.SRC_COT, reg.SRC_VOLATILITY, reg.SRC_BREADTH_DERIVED):
            assert ms.freshness_rule_of(fam_row) in df.RULES, fam_row.id


@pytest.mark.parametrize("ticker", ["UCTHS", "UCTAAII", "US:MCO", "US:ADR", "CBOE:VVIX", "AAII:BULLS", "SENT:NAAIM",
                                    "COT:ES:COMM", "ADVN.NY", "EV-FSI-D0", "EV-FIV-D0", "EV-EA-00", "EV-FED-T0"])
def test_no_server_lane_computes_a_data_read_so_a_late_feed_never_fires_an_alert(ticker):
    """The Python twins (alerts, scans, backtests) refuse every data read where it is computed (E106, a758007c2a)
    UNLESS the server's own data supply placed it (E106 Unit 8, `formula_data_supply`, which carries the freshness
    record so a late feed's bars are withheld: `tests/test_formula_data_supply.py`). Handed nothing, it refuses."""
    assert ticker in ast_interpret._formula_data_reads()
    tree = {"type": "op", "name": ">", "args": [{"type": "series", "name": "close"},
            {"type": "sym", "value": ticker, "args": [{"type": "series", "name": "close"}]}]}
    bars = [{"t": "2026-11-%02d" % i, "o": 1, "h": 1, "l": 1, "c": 1, "v": 1} for i in range(16, 26)]
    with pytest.raises(ast_interpret.TableRefusal):
        ast_interpret.interpret(tree, bars, opts={"tf": "D"})
