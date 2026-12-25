"""⭐⭐ (2026-12-22) A FOLLOW-UP ON THE MEMBER'S PINE SCRIPT STAYS PINE (`api/services/pine_followup.py`).

Measured on master afe6e4a8: every follow-up sent with a working Pine script (3 of 3) came back as a JavaScript
indicator, by two routes, and no reply said the script had changed language:

  * two were read as a NEW indicator by the intent read (a long sentence about the script's own table; a table of a
    strategy's own results), so the script was dropped and written again by the JavaScript lane;
  * one was edited in Pine and then written again in JavaScript because the chart loses some of its drawings, which was
    just as true of the script the member already had.

⭐⭐ (2026-12-22, rig drive of the first form: Pine kept in 5 of 6 runs, and two of three ideas graded lower, because
the Pine it kept was Pine the chart refuses or draws in part) THE PINE IS KEPT ONLY WHEN THE CHART DRAWS ALL OF IT.

Held here, through whole turns with scripted model stubs (no paid call; every script below was written for this file):

  * (a) an edit the chart draws ships as Pine, one call;
  * (b) an edit the chart does not draw, of a script it did not draw either (or could not be checked): the JavaScript
    lane writes it and the reply says it is a rewrite, why, and that the Pine script is untouched; for a strategy, that
    its trade numbers are its own, with what it leaves out read from both sources;
  * (c) an edit that broke a script the chart drew: not applied, no script returned, no further call, and why;
  * the two misread follow-ups are edits of the Pine script; CONTROLS: a new indicator asked by name, a script with no
    such drawing, a script that is no strategy, a JavaScript working script, a first-turn paste;
  * every sentence is plain (`tests/test_member_words_are_plain.py`);
  * the kill switch (`DOOR_PINE_FOLLOWUP=off`): the routing and the replies exactly as before, and no extra check.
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
from tests.test_member_words_are_plain import not_plain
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
COSTED = ('//@version=5\nstrategy("Costed system", overlay=true, commission_type=strategy.commission.percent, '
          'commission_value=0.1, slippage=2, pyramiding=0)\nfast = ta.ema(close, 10)\nslow = ta.ema(close, 30)\n'
          'if ta.crossover(fast, slow)\n    strategy.entry("L", strategy.long)\n'
          'strategy.exit("TP", "L", qty_percent=50, limit=close * 1.1)\n'
          'if ta.crossunder(fast, slow)\n    strategy.close("L")\nplot(fast, "Fast")\nplot(slow, "Slow")\n')
COSTED_20 = COSTED.replace("ta.ema(close, 10)", "ta.ema(close, 20)")
LOSES_DRAWINGS = ("drawings-lost", "", "the chart does not draw all of this script's tables (2 of 4 cells; line 7: a cell)")
DRAWS_NOTHING = ("drawings-none", "", "its tables draw nothing on any of these bars")
REFUSED = ("chart-refuses", "runtime:interpret:steps", "the chart refuses to draw it: too many steps")
STOPPED = ("runtime-error", "", "it stops with an error on these bars (TypeError: x is not a function)")
NOT_CHECKED = "not-checked"


def carried(source, name="Range board"):
    return {"lane": "pine", "source": source, "name": name}


def prior_of(source):
    return dcv.carried_script(carried(source))[0]


@pytest.fixture
def chart_says(monkeypatch):
    """The door's check of a Pine script, scripted per source: ``{source: (code, key, sentence)}``, `NOT_CHECKED` for a
    check that did not run; anything else draws. ``install(...)`` returns the list of sources checked, in order."""
    def install(by_source):
        seen = []

        def verify(source, *a, **k):
            seen.append(source)
            found = by_source.get(source)
            if found == NOT_CHECKED:
                return dsv.Verdict(skipped="no-engine")
            return dsv.Verdict(ran=True, findings=[dsv.Finding(*found)] if found else [])
        monkeypatch.setattr(dsv, "verify_pine", verify)
        return seen
    return install


def routes(r):
    return set(((r.get("usage") or {}).get("routes") or "").split(",")) - {""}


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


def test_THE_RULE_what_a_rewrite_leaves_out_is_read_from_both_sources():
    assert pf.left_out(COSTED, RANGE_JS) == ["commission", "slippage", "partial exits"]      # pyramiding=0 sets nothing
    assert pf.left_out(COSTED.replace("pyramiding=0", "pyramiding=3"), RANGE_JS)[-1] == "pyramiding"
    assert pf.left_out(COSTED, RANGE_JS + "\nconst commission = 0.1\nconst slipTicks = 2\n") == ["partial exits"]
    assert pf.left_out(SYSTEM, RANGE_JS) == []                                   # the strategy sets none of them
    assert pf.left_out('strategy("S")\n// commission_value=0.1 was tried\n', RANGE_JS) == []   # a comment sets nothing
    assert pf.left_out(COSTED, None) == [] and pf.left_out(None, RANGE_JS) == [] and pf.left_out(COSTED, "  ") == []


def every_sentence():
    table = dsv.Finding(*LOSES_DRAWINGS)
    out = [pf.CANNOT_RUN_UNKNOWN_LINE, pf.STRATEGY_LINE, pf.LEAVES_OUT_LINE.format(what="commission, slippage and partial exits")]
    out += [pf.NOT_APPLIED.format(why=w) for w in list(pf.NOT_APPLIED_WHY.values()) + [pf.NOT_APPLIED_PART]]
    for before, named in ((1, pf._named([table])), (2, ""), (2, dsv.REFUSED_SAYS[dsv.HISTORY_START])):
        out.append(pf.Ruling(True, 2, before, True, named, {"lane": "pine", "source": COSTED, "strategy": True}).line(RANGE_JS))
    return out


def test_THE_WORDS_every_sentence_a_member_reads_is_plain():
    said = every_sentence()
    assert len(said) == 10 and "this script's tables" in said[7] and "partial exits" in said[7]
    for text in said:
        assert not_plain(text) == [] and dsv.member_safe(text), text
        assert "{" not in text and "  " not in text


def test_CONTROL_what_the_check_names_is_said_only_in_plain_words():
    assert pf._named([dsv.Finding(*LOSES_DRAWINGS)]) == "the chart does not draw all of this script's tables"
    assert pf._named([dsv.Finding(*REFUSED)]) == "" and pf._named([dsv.Finding(*STOPPED)]) == ""   # an engine's reason
    assert pf._named([dsv.Finding("plots-flat", "a", "it is flat"), dsv.Finding(*DRAWS_NOTHING)]) == DRAWS_NOTHING[2]
    assert pf._named([dsv.Finding("drawings-lost", "", "the chart draws none of `table.cell(t, 0, 0)`")]) == ""
    assert pf._named(None) == "" and pf._named([object()]) == ""


# ── whole turns ──────────────────────────────────────────────────────────────────────────────────────────────────────
def test_A_an_edit_the_chart_draws_ships_as_pine(conv, clean_env, model, lane, chart_says):
    seen = chart_says({})
    client = model([pine_writes(BOARD_25, "The length is now 25."), js_writes(), js_writes()])
    r = ask(conv, PLAIN_EDIT, script=carried(BOARD))
    assert r["ok"] is True and r["turn"] == "script", (tools_called(client), r.get("reason"))
    assert tools_called(client) == [sc.TOOL_NAME] and r["script"]["pine"] == BOARD_25
    assert "pine_followup_edit" in routes(r) and not routes(r) & {"pine_followup_cannot_run", "pine_followup_edit_refused"}
    assert BOARD not in seen                                   # the carried script is checked only when the edit fails


@pytest.mark.parametrize("before,after,does,names", [
    (LOSES_DRAWINGS, LOSES_DRAWINGS, "draw all of", True), (REFUSED, REFUSED, "run", False),
    (LOSES_DRAWINGS, REFUSED, "draw all of", True), (STOPPED, LOSES_DRAWINGS, "run", False)])
def test_B_a_script_the_chart_never_drew_is_rewritten_and_the_reply_says_what_that_is(conv, clean_env, model, lane,
                                                                                    chart_says, before, after, does,
                                                                                    names):
    seen = chart_says({BOARD: before, BOARD_25: after})
    client = model([pine_writes(BOARD_25), pine_writes(BOARD_25), js_writes(), js_writes(), js_writes()])
    r = ask(conv, PLAIN_EDIT, script=carried(BOARD))
    assert r["ok"] is True and r["turn"] == "js", (tools_called(client), r.get("reason"))
    assert tools_called(client)[0] == sc.TOOL_NAME and sjs.TOOL_NAME in tools_called(client)
    # the state the sentence is tied to: what came back is the JavaScript rewrite, and the chart did not draw the original
    assert r["script"]["source"] == RANGE_JS and "pine" not in r["script"] and seen.count(BOARD) == 1
    what = ": the chart does not draw all of this script's tables" if names else ""
    line = pf.CANNOT_RUN_LINE.format(does=does, what=what)
    assert line in r["reply"] and line in r["envelope"]["reply"] and "a rewrite in the chart's own script language" in line
    assert pf.STRATEGY_LINE not in r["reply"] and pf.NOT_APPLIED[:24] not in r["reply"]      # no strategy, nothing refused
    assert {"pine_followup_cannot_run", "withheld_to_js"} <= routes(r) and "pine_followup_edit" not in routes(r)


def test_B_a_carried_script_that_could_not_be_checked_is_never_said_to_be_the_cause(conv, clean_env, model, lane,
                                                                                   chart_says):
    chart_says({BOARD: NOT_CHECKED, BOARD_25: LOSES_DRAWINGS})
    client = model([pine_writes(BOARD_25), pine_writes(BOARD_25), js_writes(), js_writes(), js_writes()])
    r = ask(conv, PLAIN_EDIT, script=carried(BOARD))
    assert r["turn"] == "js" and r["script"]["source"] == RANGE_JS, (tools_called(client), r.get("reason"))
    assert pf.CANNOT_RUN_UNKNOWN_LINE in r["reply"] and "cannot yet" not in r["reply"]
    assert "pine_followup_cannot_run" in routes(r)


@pytest.mark.parametrize("js_source,left", [
    (RANGE_JS, "commission, slippage and partial exits"),
    (RANGE_JS + "\n// commission and slippage are taken off each trade\n", "partial exits"),
    (RANGE_JS + "\n// commission, slippage, partial exits at 50 percent\n", None)])
def test_B_a_strategys_rewrite_never_passes_its_own_trade_numbers_off_as_the_strategys(conv, clean_env, model, lane,
                                                                                      chart_says, js_source, left):
    chart_says({COSTED: REFUSED, COSTED_20: REFUSED})
    client = model([pine_writes(COSTED_20), pine_writes(COSTED_20)] + [js_writes(js_source)] * 3)
    r = ask(conv, "change the fast length to 20", script=carried(COSTED, "Costed system"))
    assert r["ok"] is True and r["turn"] == "js", (tools_called(client), r.get("reason"))
    assert r["script"]["source"] == js_source and dcv.carried_script(carried(COSTED))[0]["strategy"] is True
    assert pf.CANNOT_RUN_LINE.format(does="run", what="") in r["reply"] and pf.STRATEGY_LINE in r["reply"]
    assert "not your Pine strategy's results" in pf.STRATEGY_LINE
    if left:
        assert pf.LEAVES_OUT_LINE.format(what=left) in r["reply"]
    else:
        assert "It leaves out" not in r["reply"]


@pytest.mark.parametrize("after,why", [
    (LOSES_DRAWINGS, pf.NOT_APPLIED_PART), (REFUSED, pf.NOT_APPLIED_WHY["chart-refuses"]),
    (STOPPED, pf.NOT_APPLIED_WHY["runtime-error"]), (DRAWS_NOTHING, pf.NOT_APPLIED_WHY["drawings-none"])])
def test_C_an_edit_that_broke_a_script_the_chart_drew_is_not_applied(conv, clean_env, model, lane, chart_says, after,
                                                                   why):
    seen = chart_says({BOARD_25: after})                       # the carried script draws
    client = model([pine_writes(BOARD_25), pine_writes(BOARD_25), js_writes(), js_writes(), js_writes()])
    sent = carried(BOARD)
    r = ask(conv, PLAIN_EDIT, script=sent)
    assert r["ok"] is True and r["turn"] == "noop", (tools_called(client), r.get("reason"))
    # the state the sentence is tied to: no script comes back (the window keeps the one it sent, byte for byte), nothing
    # is patched, and no other lane was called
    assert "script" not in r and r["unchanged"] is True and r["envelope"]["ops"] == [] and sent["source"] == BOARD
    assert set(tools_called(client)) == {sc.TOOL_NAME} and seen.count(BOARD) == 1
    assert r["reply"] == pf.NOT_APPLIED.format(why=why) == r["envelope"]["reply"]
    assert r["reply"].startswith("I did not apply that change: ") and "I left your Pine script as it was." in r["reply"]
    assert routes(r) & {"pine_followup_edit_refused", "pine_followup_cannot_run", "withheld_to_js",
                        "pine_followup_edit"} == {"pine_followup_edit_refused"}
    assert r["attempts"] >= 1 and r["tokens"]["output"] > 0     # what the edit cost is still counted


def test_C_holds_where_no_rewrite_could_be_made_either(conv, clean_env, model, lane, chart_says):
    chart_says({BOARD_25: REFUSED})
    client = model([pine_writes(BOARD_25), pine_writes(BOARD_25), js_writes()])
    r = ask(conv, "change the length to 25, and keep it a Pine script", script=carried(BOARD))
    assert dcv.asks_for_pine("change the length to 25, and keep it a Pine script")
    assert r["turn"] == "noop" and "script" not in r and sjs.TOOL_NAME not in tools_called(client)
    assert r["reply"] == pf.NOT_APPLIED.format(why=pf.NOT_APPLIED_WHY["chart-refuses"])


def test_CONTROL_a_named_pine_edit_of_a_script_the_chart_never_drew_stands_as_before_and_is_counted(conv, clean_env,
                                                                                                   model, lane,
                                                                                                   chart_says):
    chart_says({BOARD: LOSES_DRAWINGS, BOARD_25: LOSES_DRAWINGS})
    client = model([pine_writes(BOARD_25), pine_writes(BOARD_25), js_writes()])
    r = ask(conv, "change the length to 25, and keep it a Pine script", script=carried(BOARD))
    assert r["turn"] == "script" and r["script"]["pine"] == BOARD_25 and sjs.TOOL_NAME not in tools_called(client)
    assert "pine_followup_undrawn" in routes(r) and "pine_followup_edit" not in routes(r)
    assert "a rewrite" not in r["reply"] and "I did not apply" not in r["reply"]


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
    assert set(tools_called(client)) == {sjs.TOOL_NAME}


@pytest.mark.parametrize("switch", ["on", "off"])
def test_CONTROL_a_first_turn_paste_with_an_instruction_is_edited_in_pine_either_way(conv, clean_env, model, lane,
                                                                                    chart_says, monkeypatch, switch):
    monkeypatch.setenv(pf.ENV, switch)
    chart_says({BOARD_25: LOSES_DRAWINGS})
    client = model([pine_writes(BOARD_25, "The length is now 25."), js_writes()])
    r = ask(conv, f"Why is the length 20? Change it to 25:\n{BOARD}")
    assert r["ok"] is True and r["turn"] == "script", (tools_called(client), r.get("reason"))
    assert set(tools_called(client)) == {sc.TOOL_NAME}


def test_THE_ROLLBACK_formula_first_routing_takes_the_same_three_ways(conv, clean_env, model, lane, chart_says,
                                                                    monkeypatch):
    monkeypatch.setenv("DOOR_ONE_LANE", "off")
    chart_says({BOARD: REFUSED, BOARD_25: REFUSED})
    client = model([pine_writes(BOARD_25), pine_writes(BOARD_25), js_writes(), js_writes(), js_writes()])
    r = ask(conv, PLAIN_EDIT, script=carried(BOARD))
    assert r["turn"] == "js" and sjs.TOOL_NAME in tools_called(client)
    assert pf.CANNOT_RUN_LINE.format(does="run", what="") in r["reply"]


@pytest.mark.parametrize("before", [None, LOSES_DRAWINGS])
def test_THE_KILL_SWITCH_the_routing_and_the_replies_as_before(conv, clean_env, model, lane, chart_says, monkeypatch,
                                                              before):
    """Master's turn: the edit is made, the chart cannot draw it, the JavaScript lane writes it; nothing is said of it,
    nothing is counted, and the carried script is never checked."""
    replies = {}
    for switch in ("off", "on"):
        monkeypatch.setenv(pf.ENV, switch)
        seen = chart_says({BOARD: before, BOARD_25: LOSES_DRAWINGS})
        client = model([pine_writes(BOARD_25), pine_writes(BOARD_25), js_writes(), js_writes(), js_writes()])
        r = ask(conv, PLAIN_EDIT, script=carried(BOARD))
        replies[switch] = (r, list(seen), tools_called(client))
    r, seen, called = replies["off"]
    assert r["turn"] == "js" and sjs.TOOL_NAME in called and r["script"]["source"] == RANGE_JS
    assert BOARD not in seen and not any(k.startswith("pine_followup") for k in routes(r))
    assert "a rewrite in the chart's own script language" not in r["reply"] and "I did not apply" not in r["reply"]
    on_r = replies["on"][0]
    if before:                      # (b): the same answer with the door's one line added, and nothing else changed
        assert on_r["script"] == r["script"] and on_r["reply"] != r["reply"]
        assert sc.said_with_line(r["reply"], pf.Ruling(True, 1, 1, True, "the chart does not draw all of this script's tables"
                                                       ).line(), sjs.REPLY_MAX_CHARS) == on_r["reply"]
    else:                           # (c): with the switch on this turn is the one that is not applied
        assert on_r["turn"] == "noop"
    monkeypatch.setenv(pf.ENV, "off")
    client = model([js_writes(), js_writes(), js_writes()])                    # the intent read stands: a new indicator
    ask(conv, ABOUT_ITS_TABLE, script=carried(BOARD))
    assert sc.TOOL_NAME not in tools_called(client)
    assert pf.ruling(prior_of(BOARD), {"ok": True, "script": {}}, PLAIN_EDIT, CHART).live is False


def test_CONTROL_a_ruling_on_anything_but_a_pine_script_answer_is_inert(chart_says):
    seen = chart_says({BOARD: REFUSED})
    trace = {"script": {"verify_findings": ["chart-refuses:pine:state"]}}
    answer = {"ok": True, "script": {"pine": BOARD_25}, "reply": "x"}
    for prior, edited in ((None, answer), ({"lane": "js", "source": RANGE_JS}, answer),
                          (prior_of(BOARD), {"ok": False, "gate": "g"}), (prior_of(BOARD), {"ok": True, "turn": "noop"})):
        ruled = pf.ruling(prior, edited, PLAIN_EDIT, CHART, "u1", trace)
        assert ruled.live is False and ruled.not_applied is False
        assert ruled.rebuilt(answer) is answer and ruled.shipped(edited) is edited
    assert seen == [] and set(trace) == {"script"}


def test_THE_COUNT_every_way_is_counted_by_name():
    names = {"pine_followup_read", "pine_followup_edit", "pine_followup_cannot_run", "pine_followup_edit_refused",
             "pine_followup_undrawn", "pine_followup_unchecked"}
    assert names <= set(dcv.ROUTE_FLAGS)
    assert dcv.routes_of({"pine_followup_cannot_run": True, "withheld_to_js": False}) == "pine_followup_cannot_run"
    trace = {}
    pf.Ruling(True, 0, None, False, trace=trace).shipped({})
    pf.Ruling(True, 0, None, True, trace=trace).shipped({})
    pf.Ruling(True, 1, 1, True, trace=trace).shipped({})
    assert set(trace) == {"pine_followup_unchecked", "pine_followup_edit", "pine_followup_undrawn"}


# ── (d) 2026-12-24: an edit whose own check did not run is not known to draw ─────────────────────────────────────────
#: the follow-up the intent read takes for a new indicator (above), with Pine asked by name: no rewrite can be made
ABOUT_ITS_TABLE_IN_PINE = f"{ABOUT_ITS_TABLE}, and keep it a Pine script"


@pytest.mark.parametrize("before", [None, REFUSED, NOT_CHECKED])
def test_D_a_follow_up_taken_from_the_intent_read_whose_edit_was_not_checked_is_handed_off(conv, clean_env, model,
                                                                                         lane, chart_says, before):
    """Master wrote this follow-up in JavaScript. An edit whose check did not run is not known to draw, whatever the
    original's check would say (a pass, a refusal, not run): it is handed off as (b), said plainly, and the original
    is never checked for it (its result could not change the outcome)."""
    seen = chart_says({BOARD: before, BOARD_25: NOT_CHECKED})
    client = model([pine_writes(BOARD_25), pine_writes(BOARD_25), js_writes(), js_writes(), js_writes()])
    r = ask(conv, ABOUT_ITS_TABLE, script=carried(BOARD))
    assert r["ok"] is True and r["turn"] == "js", (tools_called(client), r.get("reason"))
    assert tools_called(client)[0] == sc.TOOL_NAME and sjs.TOOL_NAME in tools_called(client)
    assert r["script"]["source"] == RANGE_JS and "pine" not in r["script"]
    assert pf.CANNOT_RUN_UNKNOWN_LINE in r["reply"] and pf.CANNOT_RUN_UNKNOWN_LINE in r["envelope"]["reply"]
    assert "cannot yet" not in r["reply"] and dsv.SELF_CHECK_UNFINISHED_LINE not in r["reply"]
    assert {"pine_followup_read", "pine_followup_cannot_run", "withheld_to_js"} <= routes(r)
    assert "pine_followup_unchecked" not in routes(r) and "pine_followup_edit" not in routes(r)
    assert BOARD not in seen and BOARD_25 in seen


def test_D_where_no_rewrite_is_made_the_pine_edit_never_ships_as_checked(conv, clean_env, model, lane, chart_says):
    assert dcv.asks_for_pine(ABOUT_ITS_TABLE_IN_PINE)
    assert pf.edits_it(ABOUT_ITS_TABLE_IN_PINE, prior_of(BOARD), CHART) == "its_drawing"
    chart_says({BOARD_25: NOT_CHECKED})
    client = model([pine_writes(BOARD_25, "Its corner and text size are settings now."), js_writes()])
    r = ask(conv, ABOUT_ITS_TABLE_IN_PINE, script=carried(BOARD))
    assert r["turn"] == "script" and r["script"]["pine"] == BOARD_25 and sjs.TOOL_NAME not in tools_called(client)
    assert dsv.SELF_CHECK_UNFINISHED_LINE in r["reply"] and r["reply"] == r["envelope"]["reply"]
    assert r["reply"].count(dsv.SELF_CHECK_UNFINISHED_LINE) == 1 and "verified" not in r
    assert {"pine_followup_read", "pine_followup_unchecked"} <= routes(r)


def test_D_CONTROL_a_follow_up_taken_from_the_intent_read_whose_edit_was_checked_and_draws_stays_pine(
        conv, clean_env, model, lane, chart_says):
    seen = chart_says({})
    client = model([pine_writes(BOARD_25, "Its corner and text size are settings now."), js_writes(), js_writes()])
    r = ask(conv, ABOUT_ITS_TABLE, script=carried(BOARD))
    assert r["ok"] is True and r["turn"] == "script" and r["script"]["pine"] == BOARD_25, (tools_called(client),
                                                                                         r.get("reason"))
    assert set(tools_called(client)) == {sc.TOOL_NAME} and isinstance(r.get("verified"), dict)
    assert {"pine_followup_read", "pine_followup_edit"} <= routes(r) and "pine_followup_cannot_run" not in routes(r)
    assert dsv.SELF_CHECK_UNFINISHED_LINE not in r["reply"] and BOARD not in seen


@pytest.mark.parametrize("switch", ["on", "off"])
def test_D_CONTROL_a_plain_edit_whose_check_did_not_run_ships_as_on_master(conv, clean_env, model, lane, chart_says,
                                                                          monkeypatch, switch):
    """The intent read itself took it as an edit: the turn is master's, the reply too (nothing added, no rewrite)."""
    monkeypatch.setenv(pf.ENV, switch)
    seen = chart_says({BOARD_25: NOT_CHECKED})
    client = model([pine_writes(BOARD_25, "The length is now 25."), js_writes(), js_writes()])
    r = ask(conv, PLAIN_EDIT, script=carried(BOARD))
    assert r["ok"] is True and r["turn"] == "script" and r["script"]["pine"] == BOARD_25, (tools_called(client),
                                                                                         r.get("reason"))
    assert set(tools_called(client)) == {sc.TOOL_NAME} and BOARD not in seen
    assert dsv.SELF_CHECK_UNFINISHED_LINE not in r["reply"] and pf.CANNOT_RUN_UNKNOWN_LINE not in r["reply"]
    assert "pine_followup_read" not in routes(r)


def test_D_THE_KILL_SWITCH_the_follow_up_is_the_intent_reads_again(conv, clean_env, model, lane, chart_says,
                                                                   monkeypatch):
    monkeypatch.setenv(pf.ENV, "off")
    chart_says({BOARD_25: NOT_CHECKED})
    client = model([js_writes(), js_writes(), js_writes()])
    r = ask(conv, ABOUT_ITS_TABLE, script=carried(BOARD))
    assert sc.TOOL_NAME not in tools_called(client) and not any(k.startswith("pine_followup") for k in routes(r))
    assert pf.CANNOT_RUN_UNKNOWN_LINE not in str(r.get("reply"))


def test_D_THE_RULE_not_known_only_for_an_unchecked_edit_of_a_follow_up_the_intent_read_took(chart_says):
    seen = chart_says({BOARD: REFUSED})
    unchecked = {"ok": True, "script": {"pine": BOARD_25}, "reply": "x"}
    checked = {**unchecked, "verified": {"ok": True, "findings": []}}
    read, plain = {"pine_followup_read": True, "script": {}}, {"script": {}}
    assert pf.ruling(prior_of(BOARD), unchecked, ABOUT_ITS_TABLE, CHART, "u1", read).not_known is True
    assert pf.ruling(prior_of(BOARD), checked, ABOUT_ITS_TABLE, CHART, "u1", read).not_known is False
    assert pf.ruling(prior_of(BOARD), unchecked, PLAIN_EDIT, CHART, "u1", plain).not_known is False
    assert pf.ruling(prior_of(BOARD), unchecked, PLAIN_EDIT, CHART, "u1", None).not_known is False
    assert seen == []
    assert pf.untested({"reply": dsv.SELF_CHECK_UNFINISHED_LINE})["reply"] == dsv.SELF_CHECK_UNFINISHED_LINE
    assert pf.untested(None) is None and pf.untested({"ok": True}) == {"ok": True}
