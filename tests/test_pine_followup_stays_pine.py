"""⭐⭐ (2026-12-22) A FOLLOW-UP ON THE MEMBER'S PINE SCRIPT STAYS PINE (`api/services/pine_followup.py`).

Measured on master afe6e4a8: every follow-up sent with a working Pine script (3 of 3) came back as a JavaScript
indicator, by two routes, and no reply said the script had changed language:

  * two were read as a NEW indicator by the intent read (a long sentence about the script's own table; a table of a
    strategy's own results), so the script was dropped and written again by the JavaScript lane;
  * one was edited in Pine and then written again in JavaScript because the chart loses some of its drawings, which was
    just as true of the script the member already had.

Held here, through whole turns with scripted model stubs (no paid call; every script below was written for this file):

  * a plain edit of a working Pine script the chart already could not draw in full: the Pine edit stands, one call;
  * an edit that NEWLY loses the chart: the JavaScript lane rebuilds it, and the reply says it is no longer Pine;
  * the two misread follow-ups are edits of the Pine script; CONTROLS: a new indicator asked by name, a script with no
    such drawing, a script that is no strategy, a JavaScript working script, a first-turn paste;
  * the formula-first rollback (`DOOR_ONE_LANE=off`) keeps the 2026-12-11 hand-off, now said;
  * the kill switch (`DOOR_PINE_FOLLOWUP=off`): the routing and the replies exactly as before.
"""
from __future__ import annotations

import pytest

from api.services import definition_conversation as dcv
from api.services import door_self_verify as dsv
from api.services import pine_followup as pf
from api.services import script_conversation as sc
from api.services import script_js_conversation as sjs
from tests.test_ai_edit_script_indicators import RANGE_JS, lane  # noqa: F401 -- `lane` is a fixture by name
from tests.test_door_pine_decline_to_js import ACCEPTS_JS, js_writes, tools_called
from tests.test_door_r6_lane_a import pine_writes
from tests.test_p2_truth_server import conv, empty_view, model  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name

CHART = {"sym": "AAPL", "tf": "D"}

BOARD = ('//@version=5\nindicator("Range board", overlay=true)\nlen = input.int(20, "Length")\n'
         'hi = ta.highest(high, len)\nlo = ta.lowest(low, len)\n'
         'var table board = table.new(position.top_right, 2, 2)\nif barstate.islast\n'
         '    table.cell(board, 0, 0, "High")\n    table.cell(board, 1, 0, str.tostring(hi))\n'
         '    table.cell(board, 0, 1, "Low")\n    table.cell(board, 1, 1, str.tostring(lo))\n'
         'plot(hi, "High")\nplot(lo, "Low")\n')
BOARD_25 = BOARD.replace("input.int(20,", "input.int(25,")
NO_TABLE = ('//@version=5\nindicator("Range lines", overlay=true)\nlen = input.int(20, "Length")\n'
            '// a table.new( named in a comment builds nothing\n'
            'plot(ta.highest(high, len), "High")\nplot(ta.lowest(low, len), "Low")\n')
SYSTEM = ('//@version=5\nstrategy("Cross system", overlay=true)\nfast = ta.ema(close, 10)\nslow = ta.ema(close, 30)\n'
          'if ta.crossover(fast, slow)\n    strategy.entry("L", strategy.long)\n'
          'if ta.crossunder(fast, slow)\n    strategy.close("L")\nplot(fast, "Fast")\nplot(slow, "Slow")\n')

PLAIN_EDIT = "change the length to 25"
ABOUT_ITS_TABLE = "the table is getting big, let me choose its corner and text size"
ABOUT_ITS_RESULTS = "put a small table top right with trades, win rate and net profit"
LOSES_DRAWINGS = ("drawings-lost", "")
REFUSED = ("chart-refuses", "runtime:interpret:steps")


def carried(source, name="Range board"):
    return {"lane": "pine", "source": source, "name": name}


def prior_of(source):
    return dcv.carried_script(carried(source))[0]


@pytest.fixture
def chart_says(monkeypatch):
    """The door's check of a Pine script, scripted per source: ``{source: (code, key)}``; anything else draws."""
    def install(by_source):
        def verify(source, *a, **k):
            found = by_source.get(source)
            return dsv.Verdict(ran=True, findings=[dsv.Finding(found[0], found[1], "the chart does not draw it")]
                               if found else [])
        monkeypatch.setattr(dsv, "verify_pine", verify)
    return install


def ask(conv, words, **kw):
    return conv.converse(words, user_id="u1", view=empty_view(0), chart=CHART, admin=True, accepts=ACCEPTS_JS, **kw)


# ── the reads ────────────────────────────────────────────────────────────────────────────────────────────────────────
def test_THE_PRECONDITION_the_intent_read_takes_both_follow_ups_for_a_new_indicator():
    assert dcv.carried_intent(ABOUT_ITS_TABLE, prior_of(BOARD), CHART) == dcv.CARRIED_NEW
    assert dcv.carried_intent(ABOUT_ITS_RESULTS, prior_of(SYSTEM), CHART) == dcv.CARRIED_NEW
    assert dcv.carried_intent(PLAIN_EDIT, prior_of(BOARD), CHART) == dcv.CARRIED_EDIT


def test_THE_RULE_words_about_a_drawing_the_script_builds_are_its_edit():
    assert pf.edits_it(ABOUT_ITS_TABLE, prior_of(BOARD), CHART) == "its_drawing"
    assert pf.edits_it("can you make its table smaller and move it somewhere out of the way of price", prior_of(BOARD),
                       CHART) == "its_drawing"


def test_THE_RULE_a_strategys_own_results_are_its_edit():
    assert prior_of(SYSTEM)["strategy"] is True
    assert pf.edits_it(ABOUT_ITS_RESULTS, prior_of(SYSTEM), CHART) == "its_results"
    assert pf.edits_it("print the win rate and net profit of these entries in the top corner of the chart",
                       prior_of(SYSTEM), CHART) == "its_results"


@pytest.mark.parametrize("words,source", [
    (ABOUT_ITS_TABLE, NO_TABLE),                                       # the script builds no table
    (ABOUT_ITS_RESULTS, BOARD),                                        # the script is no strategy
    ("show how many trades insiders made over the last quarter", SYSTEM),   # one result word is not a backtest
    ("build a new indicator with the table of sector returns for this week", BOARD),      # says new
    ("the table is fine, now build me an RSI oscillator in a pane below price", BOARD),   # an indicator by that word
    ("show the 14 day RSI", BOARD),                                    # another indicator by name
    ("I would like to see the profit factor and the max drawdown somewhere on screen", SYSTEM),   # one the door knows
])
def test_CONTROL_anything_else_is_left_to_the_intent_read(words, source):
    assert pf.edits_it(words, prior_of(source), CHART) is None


def test_CONTROL_only_a_pine_script_and_only_with_the_switch_on(monkeypatch):
    js_prior = {"lane": "js", "source": "indicator({ name: 'T' })  // table.new(", "name": "T"}
    assert pf.edits_it(ABOUT_ITS_TABLE, js_prior, CHART) is None
    assert pf.edits_it(ABOUT_ITS_TABLE, None, CHART) is None and pf.edits_it(None, prior_of(BOARD), CHART) is None
    monkeypatch.setenv(pf.ENV, "off")
    assert pf.edits_it(ABOUT_ITS_TABLE, prior_of(BOARD), CHART) is None


def test_THE_RULE_how_much_of_a_script_the_chart_draws():
    assert pf._level([]) == 0 and pf._level(["plots-flat"]) == 0
    assert pf._level(["drawings-lost"]) == 1 and pf._level([dsv.PAINT_WITHHELD]) == 1
    assert pf._level(["chart-refuses:pine:state"]) == 2 and pf._level(["drawings-lost", "runtime-error"]) == 2


# ── whole turns ──────────────────────────────────────────────────────────────────────────────────────────────────────
def test_THE_CASE_an_edit_of_a_pine_script_the_chart_already_could_not_draw_stays_pine(conv, clean_env, model, lane,
                                                                                      chart_says):
    chart_says({BOARD: LOSES_DRAWINGS, BOARD_25: LOSES_DRAWINGS})
    client = model([pine_writes(BOARD_25, "The length is now 25."), js_writes(), js_writes()])
    r = ask(conv, PLAIN_EDIT, script=carried(BOARD))
    assert r["ok"] is True and r["turn"] == "script", (tools_called(client), r.get("reason"))
    assert set(tools_called(client)) == {sc.TOOL_NAME}
    assert r["script"]["pine"] == BOARD_25 and pf.REBUILT_LINE not in r["reply"]


@pytest.mark.parametrize("before,after", [(None, LOSES_DRAWINGS), (None, REFUSED), (LOSES_DRAWINGS, REFUSED)])
def test_THE_CASE_an_edit_that_newly_loses_the_chart_is_rebuilt_and_the_reply_says_so(conv, clean_env, model, lane,
                                                                                    chart_says, before, after):
    chart_says({BOARD: before, BOARD_25: after})
    client = model([pine_writes(BOARD_25), pine_writes(BOARD_25), js_writes(), js_writes(), js_writes()])
    r = ask(conv, PLAIN_EDIT, script=carried(BOARD))
    assert r["ok"] is True and r["turn"] == "js", (tools_called(client), r.get("reason"))
    assert tools_called(client)[0] == sc.TOOL_NAME and sjs.TOOL_NAME in tools_called(client)
    assert pf.REBUILT_LINE in r["reply"] and pf.REBUILT_LINE in r["envelope"]["reply"]


def test_THE_CASE_a_follow_up_about_its_own_table_edits_the_pine_script(conv, clean_env, model, lane, chart_says):
    chart_says({})
    client = model([pine_writes(BOARD_25, "The table's corner and text size are settings now."), js_writes()])
    r = ask(conv, ABOUT_ITS_TABLE, script=carried(BOARD))
    assert r["ok"] is True and r["turn"] == "script", (tools_called(client), r.get("reason"))
    assert set(tools_called(client)) == {sc.TOOL_NAME} and "table.new(position.top_right, 2, 2)" in str(client.calls[0]["messages"])


def test_CONTROL_a_new_indicator_asked_after_a_pine_script_is_not_an_edit_of_it(conv, clean_env, model, lane,
                                                                              chart_says):
    chart_says({})
    words = "build a new indicator with the table of sector returns for this week"
    assert dcv.carried_intent(words, prior_of(BOARD), CHART) == dcv.CARRIED_NEW
    client = model([js_writes(), js_writes(), js_writes()])
    ask(conv, words, script=carried(BOARD))
    assert sc.TOOL_NAME not in tools_called(client)


def test_CONTROL_a_javascript_working_script_is_edited_by_its_own_lane_as_before(conv, clean_env, model, lane,
                                                                                chart_says):
    chart_says({})
    client = model([js_writes(RANGE_JS.replace("Range %", "Range pct")), js_writes(), js_writes()])
    r = ask(conv, "rename it to Range pct", script={"lane": "js", "source": RANGE_JS, "name": "Range %"})
    assert r["ok"] is True and r["turn"] == "js", (tools_called(client), r.get("reason"))
    assert set(tools_called(client)) == {sjs.TOOL_NAME} and pf.REBUILT_LINE not in r["reply"]


@pytest.mark.parametrize("switch", ["on", "off"])
def test_CONTROL_a_first_turn_paste_with_an_instruction_is_edited_in_pine_either_way(conv, clean_env, model, lane,
                                                                                    chart_says, monkeypatch, switch):
    monkeypatch.setenv(pf.ENV, switch)
    chart_says({BOARD_25: LOSES_DRAWINGS})
    client = model([pine_writes(BOARD_25, "The length is now 25."), js_writes()])
    r = ask(conv, f"Why is the length 20? Change it to 25:\n{BOARD}")
    assert r["ok"] is True and r["turn"] == "script", (tools_called(client), r.get("reason"))
    assert set(tools_called(client)) == {sc.TOOL_NAME} and pf.REBUILT_LINE not in r["reply"]


def test_THE_ROLLBACK_formula_first_routing_keeps_the_hand_off_and_now_says_it(conv, clean_env, model, lane,
                                                                              chart_says, monkeypatch):
    monkeypatch.setenv("DOOR_ONE_LANE", "off")
    chart_says({BOARD: REFUSED, BOARD_25: REFUSED})
    client = model([pine_writes(BOARD_25), pine_writes(BOARD_25), js_writes(), js_writes(), js_writes()])
    r = ask(conv, PLAIN_EDIT, script=carried(BOARD))
    assert r["turn"] == "js" and sjs.TOOL_NAME in tools_called(client) and pf.REBUILT_LINE in r["reply"]


def test_THE_KILL_SWITCH_the_routing_and_the_replies_as_before(conv, clean_env, model, lane, chart_says, monkeypatch):
    monkeypatch.setenv(pf.ENV, "off")
    chart_says({BOARD: LOSES_DRAWINGS, BOARD_25: LOSES_DRAWINGS})
    client = model([pine_writes(BOARD_25), pine_writes(BOARD_25), js_writes(), js_writes(), js_writes()])
    r = ask(conv, PLAIN_EDIT, script=carried(BOARD))
    assert r["turn"] == "js" and sjs.TOOL_NAME in tools_called(client) and pf.REBUILT_LINE not in r["reply"]
    client = model([js_writes(), js_writes(), js_writes()])                    # the intent read stands: a new indicator
    ask(conv, ABOUT_ITS_TABLE, script=carried(BOARD))
    assert sc.TOOL_NAME not in tools_called(client)


def test_THE_COUNT_both_routes_are_counted_by_name():
    assert {"pine_followup_edit", "pine_followup_kept"} <= set(dcv.ROUTE_FLAGS)
    assert dcv.routes_of({"pine_followup_kept": True, "withheld_to_js": False}) == "pine_followup_kept"
