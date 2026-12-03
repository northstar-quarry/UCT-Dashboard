"""E1 item 4 (2026-12-02): UCT data on a chart below a day -- VIX, breadth, FRED and MY: as the prior session.

The door admits every data read INSIDE a daily read (`tf(sym(<read>, close), 'D')`) on a chart below a day, the
`bars` venue (VIX and the market indicators, UCT breadth, FRED) and the member's own series included, and tells the
turn that each bar shows the PRIOR finished session's value. Outside a daily read the read keeps its refusal, with the
way in. The chart half (fetched on the daily frame, freshness marked, placed as the last finished day, no look-ahead):
`app/src/components/chart/engine/intradayDataReads.test.js`.

Run ONLY this file:  python -m pytest tests/test_intraday_data_reads.py -q
"""
from __future__ import annotations

import pytest

from api.services import definition_conversation as dc

CLOSE = {"type": "series", "name": "close"}
FIFTEEN = {"sym": "AAPL", "tf": "15"}
READS = ("CBOE:VIX", "UCTA10", "FRED:BAMLC0A0CM", "MY:OWN_ENTRIES")


def _sym(t):
    return {"type": "sym", "value": t, "args": [CLOSE]}


def _env(tree):
    return {"contract": "uct.authoring.patch/1", "baseRevision": 0, "assumptions": [],
            "ops": [{"op": "create", "name": "x", "placement": "pane", "outputs": [{"key": "o", "tree": tree}]}]}


def test_the_reads_are_what_the_vocabulary_calls_them():
    data = dc.formula_data_reads()
    for t in READS[:3]:
        assert data[t]["venue"] == "bars" and "D" in data[t]["charts"], t


@pytest.mark.parametrize("ticker", READS)
def test_inside_a_daily_read_below_a_day_it_is_admitted(ticker):
    dc.check_data_reads(_env({"type": "tf", "value": "D", "args": [_sym(ticker)]}), FIFTEEN)


@pytest.mark.parametrize("ticker", READS)
def test_outside_a_daily_read_below_a_day_it_is_refused_with_the_way_in(ticker):
    with pytest.raises(dc._Refused) as e:
        dc.check_data_reads(_env(_sym(ticker)), FIFTEEN)
    assert e.value.gate == "envelope:data-read-placement"
    assert "tf(<the read>, 'D')" in str(e.value.detail) and "prior finished session" in str(e.value.detail)


def test_a_turn_below_a_day_is_told_the_bars_reads_and_that_they_are_the_prior_session():
    notes = dc._served_data_turn_notes(FIFTEEN, "VIX above 20 on my 15 minute chart")
    assert notes["data_reads_where"] == dc.DATA_READS_BELOW_A_DAY
    assert "PRIOR finished session" in dc.DATA_READS_BELOW_A_DAY and "VIX" in dc.DATA_READS_BELOW_A_DAY
    told = {r["ticker"] for r in notes.get("data_reads_inside", [])}
    assert "CBOE:VIX" in told
    assert not any(dc.formula_data_reads()[t].get("current") for t in told)   # a current level is never offered here


def test_control_a_daily_chart_still_reads_them_bare():
    for t in READS:
        dc.check_data_reads(_env(_sym(t)), {"sym": "AAPL", "tf": "D"})
