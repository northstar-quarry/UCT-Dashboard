"""(2026-12-21) `already_there`: a follow-up that asks for a number to be made a setting, when the working script
already has that setting, is answered by the door with no model call and nothing changed (set N N041 and N902); and an
edit that came back as the same program does not say it changed something. Every positive has a control beside it."""
from __future__ import annotations

import pytest

from api.services import already_there as at
from api.services import script_conversation as sc
from tests.test_ai_edit_script_indicators import ACCEPTS_JS, ask, lane, writes, writes_js  # noqa: F401 -- fixture by name
from tests.test_p2_truth_server import conv, empty_view, env, model  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name

#: both sides of the 4% rule are settings already, and no 4 is written into the code
MOVES = """indicator({
  name: '4% days',
  pane: 'own',
  inputs: {
    upPct: { type: 'float', default: 4, min: 0.1, max: 100, label: 'Up day %' },
    dnPct: { type: 'float', default: 4, min: 0.1, max: 100, label: 'Down day %' },
    volMin: { type: 'float', default: 9000000, min: 0, label: 'Big volume (shares)' },
    upCol: { type: 'color', default: '#26a69a', label: 'Up colour' },
  },
  outputs: { chg: { type: 'histogram', label: 'Day change %' } },
  compute(bar) {
    const i = bar.input
    const pc = bar.past('close', 1)
    const c = pc === null || pc === 0 ? null : (bar.close / pc - 1) * 100   // a 4% day either way
    if (c !== null && c >= i.upPct) return { chg: { value: c, color: i.upCol } }
    if (c !== null && c <= -i.dnPct) return { chg: c }
    return { chg: null }
  },
})
"""
#: one setting serves both sides: a setting for each side has to be written
ONE_SIDE = MOVES.replace("    dnPct: { type: 'float', default: 4, min: 0.1, max: 100, label: 'Down day %' },\n", "") \
                .replace("-i.dnPct", "-i.upPct")
#: the up side is a setting and the down side is still written into the code
HALF = MOVES.replace("c <= -i.dnPct", "c <= -4")
#: the down setting is declared and never read
UNREAD = MOVES.replace("c <= -i.dnPct", "c <= -i.upPct")
RSI = """indicator({
  name: 'RSI above 70',
  pane: 'own',
  inputs: {
    len: { type: 'int', default: 14, min: 2, max: 100, label: 'RSI length' },
    level: { type: 'float', default: 70, min: 1, max: 99, label: 'Show RSI above' },
  },
  outputs: { rsi: { type: 'line', label: 'RSI' } },
  compute(bar) {
    const r = bar.ta.rsi('close', bar.input.len)
    return { rsi: r !== null && r > bar.input.level ? r : null }
  },
})
"""
#: the setting is there, and a guide line stands at a 70 of its own that no setting moves
RSI_FIXED_GUIDE = RSI.replace("outputs: { rsi: { type: 'line', label: 'RSI' } },",
                              "outputs: { rsi: { type: 'line', label: 'RSI' }, ob: { type: 'level', price: 70 } },")
RSI_HARD = RSI.replace("    level: { type: 'float', default: 70, min: 1, max: 99, label: 'Show RSI above' },\n", "") \
              .replace("bar.input.level", "70")
BOTH = ("Both are already settings: \u201cUp day %\u201d and \u201cDown day %\u201d, each set to 4. Change them in the "
        "indicator's settings. Nothing in the script changed.")
ONE = ("That is already a setting: \u201cShow RSI above\u201d, set to 70. Change it in the indicator's settings. Nothing "
       "in the script changed.")


def js(source):
    return {"lane": "js", "source": source, "name": "It"}


# ------------------------------------------------------------------------------------------ what the door answers

def test_a_setting_for_each_side_that_is_already_there_is_said_with_its_names():
    assert at.answer("make the 4% a setting for each side", js(MOVES)) == BOTH


def test_one_number_that_is_already_a_setting_is_said_with_its_name():
    assert at.answer("make the 70 a setting", js(RSI)) == ONE


@pytest.mark.parametrize("words", [
    "make the 4% a setting for each side", "Make the 4% a setting for each side.", "please make the 4 percent a setting "
    "for each side", "can you make the 4% threshold adjustable on both sides?", "add a setting for the 4% on each side",
    "can the 4% be a setting for each side", "turn the 4% into separate settings for up and down",
    "make the 4% a setting",                     # no "each side": the two that hold it are named all the same
])
def test_the_ask_is_read_in_the_words_members_use(words):
    assert at.answer(words, js(MOVES)) == BOTH


@pytest.mark.parametrize("words", ["make the 70 a setting", "make 70 an input", "can the 70 level be adjustable?",
                                   "I'd like a setting for the 70", "now make the 70 line a setting please"])
def test_the_single_ask_is_read_in_the_words_members_use(words):
    assert at.answer(words, js(RSI)) == ONE


@pytest.mark.parametrize("source", [ONE_SIDE, HALF, UNREAD])
def test_CONTROL_each_side_is_not_called_done_unless_both_sides_are_settings_the_code_reads(source):
    assert at.answer("make the 4% a setting for each side", js(source)) is None


@pytest.mark.parametrize("source", [RSI_HARD, RSI_FIXED_GUIDE])
def test_CONTROL_a_number_still_written_into_the_code_is_work_for_the_writer(source):
    assert at.answer("make the 70 a setting", js(source)) is None


@pytest.mark.parametrize("words", [
    "make the 4% a setting for each side and colour the down bars orange",     # more than the one ask
    "make the 5% a setting for each side",                                      # a number the script does not hold
    "make the up 4% a 6",  "change the 4% to 5%", "set both to 4",              # a change of value
    "make the length a setting", "make it a setting", "make the 4% bars thicker",
    "why is the 4% a setting?", "remove the 4% setting", "make the 4% a setting again but call it Move",
    "make the 9000000 volume a setting and the 4%", "", None, 4,
])
def test_CONTROL_any_other_follow_up_goes_on_to_the_writer(words):
    assert at.answer(words, js(MOVES)) is None


def test_CONTROL_only_a_javascript_script_the_door_holds_is_read_and_the_switch_turns_it_off(monkeypatch):
    assert at.answer("make the 70 a setting", {"lane": "pine", "source": RSI}) is None
    assert at.answer("make the 70 a setting", None) is None
    assert at.answer("make the 70 a setting", {"lane": "js", "source": "plot(close)"}) is None
    monkeypatch.setenv(at.ENV, "off")
    assert at.answer("make the 70 a setting", js(RSI)) is None


def test_a_percent_may_be_held_as_a_fraction_and_a_number_in_a_string_or_comment_is_not_code():
    frac = MOVES.replace("default: 4,", "default: 0.04,").replace("* 100 ", "* 1 ")
    assert "each set to 0.04" in at.answer("make the 4% a setting for each side", js(frac))
    assert at.answer("make the 4 a setting for each side", js(frac)) is None       # no percent said: 4 is 4
    # MOVES itself holds "4" in its name and in a comment, and is answered (the first test); in the code it is not
    assert at.answer("make the 4% a setting for each side", js(MOVES.replace("* 100 ", "* 100 + 4 - 4 "))) is None


def test_the_settings_are_read_off_the_program():
    assert [(s["key"], s["label"], s["said"]) for s in at.number_settings(MOVES)] == [
        ("upPct", "Up day %", "4"), ("dnPct", "Down day %", "4"), ("volMin", "Big volume (shares)", "9000000")]
    assert at.number_settings("plot(close)") == [] and at.number_settings(None) == []


# -------------------------------------------------------------------------------------------- through the door

def test_the_door_answers_it_with_no_model_call_and_the_script_stays(conv, clean_env, model, lane):
    client = model([])                         # an unarmed call fails the test
    r = ask(conv, "make the 4% a setting for each side", accepts=ACCEPTS_JS, script=js(MOVES))
    assert client.calls == [] and r["ok"] is True and r["disposition"] == "answer" and r["reply"] == BOTH
    assert "script" not in r and r["envelope"]["ops"] == [] and r["attempts"] == 0 and r["cost_usd"] == 0.0
    assert r["answered_by"] == "door"


def test_CONTROL_the_same_words_about_a_script_that_needs_the_split_reach_the_writer(conv, clean_env, model, lane):
    client = model([writes_js(MOVES, reply="Split the 4% into an up and a down setting.", name="4% days")])
    r = ask(conv, "make the 4% a setting for each side", accepts=ACCEPTS_JS, script=js(ONE_SIDE))
    assert len(client.calls) == 1 and r["ok"] is True and r["script"]["source"] == MOVES


# ------------------------------------------------------------------- an edit that came back as the same program

def test_the_same_program_with_other_comments_and_spacing_is_the_same_program():
    spaced = MOVES.replace("// a 4% day either way", "/* either way */").replace("const i = bar.input", "const i  =  bar.input")
    assert at.same_program(MOVES, spaced) and at.same_program(MOVES, MOVES)


@pytest.mark.parametrize("new", [
    MOVES.replace("default: 4, min: 0.1, max: 100, label: 'Up day %'", "default: 5, min: 0.1, max: 100, label: 'Up day %'"),
    MOVES.replace("'Up day %'", "'Up  day %'"),          # a label is the program's: its spacing too
    MOVES.replace("c >= i.upPct", "c > i.upPct"),
    MOVES.replace("'#26a69a'", "'#26A69A'"),
    "",
])
def test_CONTROL_a_program_that_differs_in_anything_else_is_not_the_same(new):
    assert not at.same_program(MOVES, new)


def test_a_reply_for_an_edit_that_changed_nothing_claims_no_change():
    said = at.without_change_claims('You now have two settings, "Up day %" and "Down day %", both defaulting to 4. '
                                    "I've split the threshold in two. The down side is now its own setting. "
                                    "All three colours can be changed.")
    assert said == ('You have two settings, "Up day %" and "Down day %", both defaulting to 4. The down side is its own '
                    "setting. All three colours can be changed.")
    assert at.without_change_claims("Added a setting for each side.") == ""
    assert at.without_change_claims("It's now a setting called Level.") == "It's a setting called Level."


@pytest.mark.parametrize("said", [
    "Which part should change?", "Both thresholds are already settings, so there was nothing to change.",
    "The RSI reading right now is above 70.", "It marks a day up 4% or more; change that in the settings.",
    "Nowhere in the script is the level fixed.", "",
])
def test_CONTROL_a_reply_that_claims_no_change_is_left_as_written(said):
    assert at.without_change_claims(said) == said


def test_an_unchanged_javascript_edit_does_not_tell_the_member_it_changed_something(conv, clean_env, model, lane):
    same = MOVES.replace("// a 4% day either way", "// up or down")       # the writer only touched a comment
    model([writes_js(same, reply='You now have two settings, "Up day %" and "Down day %". I added the down one.',
                     name="4% days")])
    r = ask(conv, "tweak it", accepts=ACCEPTS_JS, script=js(MOVES))
    assert r["disposition"] == "answer" and "script" not in r
    assert r["reply"] == 'You have two settings, "Up day %" and "Down day %". ' + sc.UNCHANGED_LINE


def test_CONTROL_an_edit_that_did_change_the_program_keeps_its_reply(conv, clean_env, model, lane):
    changed = MOVES.replace("default: 4, min: 0.1, max: 100, label: 'Down day %'", "default: 6, min: 0.1, max: 100, label: 'Down day %'")
    model([writes_js(changed, reply="The down side now uses 6%.", name="4% days")])
    r = ask(conv, "make the down side 6%", accepts=ACCEPTS_JS, script=js(MOVES))
    assert r["ok"] is True and r["script"]["source"] == changed and "now uses 6%" in r["reply"]


def test_an_unchanged_pine_edit_does_not_tell_the_member_it_changed_something(conv, clean_env, model, lane):
    from tests.test_ai_edit_script_indicators import CARRIED, ZIGZAG
    model([writes(ZIGZAG, reply="The deviation is now a setting. I added it as Deviation %.")])
    r = ask(conv, "make the deviation a setting", script=CARRIED)
    assert r["disposition"] == "answer" and "script" not in r
    assert r["reply"] == "The deviation is a setting. " + sc.UNCHANGED_LINE
