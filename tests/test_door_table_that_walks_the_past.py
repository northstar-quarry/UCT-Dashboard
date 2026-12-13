"""A TABLE WHOSE CELLS NEED THE PAST WALKED IS WRITTEN IN JAVASCRIPT FIRST (2026-12-12, the owner's own ask).

"Lets make a table that shows ATR, ATR %, Position sizing for 100K account with LOD stop, ..., Price of next notable support level, and
distance to 20EMA" took about 60 s in 3 runs of 3: the formula call was cut at 30 s with nothing, then the JavaScript lane built it.
Over every recorded table ask, what `table_walks_the_past` reads passed 10 of 88 as a formula and 27 of 29 as a script; a table of
latest values passed 28 of 28 as a formula on the shipping model and stays there.

No paid calls: every model call is a scripted stub.
"""
from __future__ import annotations

import pytest

from api.services import output_budget as ob
from api.services import script_js_conversation as sjs
from tests.test_ai_edit_script_indicators import lane  # noqa: F401 -- fixture by name
from tests.test_door_pine_decline_to_js import js_declines, js_writes, tools_called
from tests.test_p2_truth_server import conv, empty_view, model  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name


@pytest.fixture(autouse=True)
def _formula_first_routing(monkeypatch):
    """(2026-12-12) these pin the formula-first routing, kept as the rollback (`DOOR_ONE_LANE=off`); the default one
    JavaScript lane is pinned in `tests/test_door_one_js_lane.py`."""
    monkeypatch.setenv("DOOR_ONE_LANE", "off")


AAPL = {"sym": "AAPL", "tf": "D"}
JS = ["note.by", "offer", "script", "js"]
OWNER = ("Lets make a table that shows ATR, ATR %, Position sizing for 100K account with LOD stop, % of ATR used on current candle, "
         "Price of next notable support level, and distance to 20EMA.")
WALKS = {
    OWNER: ["position", "levels", "many"],
    "Make a table of drawdown stats: current drawdown from high, max drawdown in last year": ["drawdown"],
    "How often does this stock fill its earnings gap within 10 days? Table with count, filled, and percent": ["tally"],
    "Table of the stock's beta, correlation and relative volatility vs SPY over 60 and 252 days": ["tally"],
    "Table of percent change over 1D, 1W, 1M, 3M, 6M, YTD, 1Y": ["many"],
    ("Build me a trade planning panel in the bottom right: prior day high, prior day low, 10 EMA, 20 EMA, 50 SMA, and how far price is "
     "from each one in percent."): ["many"],
    "Table of the last 10 earnings reactions: date, gap %, day's close vs open, and 5-day follow through": ["past_rows"],
    "Make a table of the 5 biggest volume days in the past year with date and price change": ["past_rows"],
    "Table that ranks the last 20 days by relative volume": ["past_rows"],
    "Show the average return for each calendar month over the last 10 years as a 12-row table": ["per_period"],
    "Plot the year-to-date return and compare to the same date in prior years in a small table": ["per_period"],
    "After each 52-week high breakout, what's the average return 5, 20 and 60 days later? Show it as a table": ["after_event"],
}
LATEST = ["Show a stats table in the top right with RSI 14, ATR% and the percent distance from the 50 SMA",
          "Regime table: current ATR%, its 1-year percentile, current HV20 and percentile, VIX level",
          "Table with VWAP, distance from VWAP in %, today's range so far, and relative volume against the last 20 bars.", "a table with the RS rank, the ADR% and the float",
          "Table: percent of time price was above the 50, 150 and 200 day MAs in the last year"]
NO_TABLE = ["mark the last 10 earnings reactions", "plot the drawdown from the high", "draw support and resistance lines"]


@pytest.mark.parametrize("ask,needs", WALKS.items())
def test_a_table_that_needs_the_history_walked_is_read_as_one(ask, needs):
    assert ob.table_walks_the_past(ask) == needs


@pytest.mark.parametrize("ask", LATEST + NO_TABLE + [None, ""])
def test_CONTROL_a_table_of_latest_values_or_an_ask_with_no_table_is_not(ask):
    assert ob.table_walks_the_past(ask) == []


def test_THE_CASE_the_owners_table_is_one_javascript_call(conv, clean_env, model, lane, monkeypatch):
    # (2026-12-13) the program written here is a stand-in, not the ask's build: the parts checklist (`ask_parts`) is off
    monkeypatch.setenv("DOOR_PARTS_CHECKLIST", "off")
    client = model([js_writes()])
    r = conv.converse(OWNER, user_id="u1", view=empty_view(0), chart=AAPL, admin=True, accepts=JS)
    assert tools_called(client) == [sjs.TOOL_NAME], (r.get("gate"), r.get("reason"))
    assert r["ok"] is True and r["turn"] == "js"


@pytest.mark.parametrize("ask,accepts", [(LATEST[0], JS), (OWNER, ["note.by", "offer", "script"]), (OWNER + " Formula only, no script.", JS)])
def test_CONTROL_latest_values_a_closed_lane_or_a_named_formula_keep_the_formula_first(conv, clean_env, model, lane, ask, accepts):
    client = model([js_declines()] * 3)
    conv.converse(ask, user_id="u1", view=empty_view(0), chart=AAPL, admin=True, accepts=accepts)
    assert tools_called(client)[0] == conv.TOOL_NAME


def test_a_javascript_decline_goes_on_to_the_formula_turn(conv, clean_env, model, lane):
    client = model([js_declines()] * 3)
    conv.converse(OWNER, user_id="u1", view=empty_view(0), chart=AAPL, admin=True, accepts=JS)
    assert tools_called(client)[:2] == [sjs.TOOL_NAME, conv.TOOL_NAME]
