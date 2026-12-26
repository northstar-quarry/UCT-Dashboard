"""⭐⭐ (2026-12-21, rig grades "edit side effects") AN EDIT KEEPS WHAT THE MEMBER DID NOT NAME (`edit_keeps_rest`).

"make the 70 a setting" came back with the pane's 0 to 100 scale gone, the RSI line's width dropped and another
setting's bounds moved. A kept part whose declared look or bounds moved with no word of the member's asking for it is
named in the edit's one repair. Positives and controls: a change the words name (the part, its kind, a number) is the
member's, a default is never judged, and a rewrite or a restyle is not judged at all."""
from __future__ import annotations

import pytest

from api.services import edit_keeps_rest as ekr
from tests.test_ai_edit_script_indicators import ACCEPTS_JS, ask, lane, writes_js  # noqa: F401 -- fixtures by name
from tests.test_p2_truth_server import conv, model  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name

RSI = """indicator({
  name: 'RSI above 70 + drop arrows',
  pane: 'own',
  scale: { min: 0, max: 100 },
  inputs: {
    len: { type: 'int', default: 14, min: 1, max: 500, label: 'RSI length' },
    drop: { type: 'float', default: 2, min: 0.1, max: 50, label: 'Daily drop %' },   // a drop, in percent
  },
  outputs: {
    rsi: { type: 'line', label: 'RSI', color: '#7e57c2', width: 2 },
    dn: { type: 'marker', label: 'Close down', position: 'value', shape: 'arrowDown', color: '#ef5350' },
    mid: { type: 'hline', price: 50, color: '#787b86', style: 'dashed' },
  },
  compute(bar) {
    const r = bar.ta.rsi('close', bar.input.len)
    const pc = bar.past('close', 1)
    const hit = r !== null && pc !== null && 100 * (bar.close - pc) / pc < -bar.input.drop
    return { rsi: r !== null && r > 70 ? r : null, dn: hit ? r : null }
  },
})
"""
#: the asked change alone: the 70 becomes a setting
ASKED = (RSI.replace("    drop: {", "    ob: { type: 'float', default: 70, min: 0, max: 100, label: 'Show above' },\n    drop: {")
         .replace("r > 70", "r > bar.input.ob"))
#: the same, with what nobody asked for: the scale gone, the line's width dropped, a bound moved, a colour moved
DRIFTED = (ASKED.replace("  scale: { min: 0, max: 100 },\n", "").replace(", width: 2 }", " }")
           .replace("min: 0.1, max: 50", "min: 0, max: 100").replace("#ef5350", "#ff9800"))
CARRIED = {"lane": "js", "source": RSI, "name": "RSI above 70 + drop arrows"}
WORDS = "make the 70 a setting"


def test_THE_RULE_each_unasked_change_of_a_kept_part_is_named():
    assert ekr.unasked_changes(RSI, DRIFTED, WORDS) == [
        "the pane's `scale` {min:0,max:100} removed",
        "the setting `Daily drop %`: min 0.1 -> 0, max 50 -> 100",
        "the output `RSI`: width 2 removed",
        "the output `Close down`: color #ef5350 -> #ff9800"]
    assert ekr.unasked_changes(RSI, ASKED, WORDS) == []                      # CONTROL: the asked change alone


def test_a_part_under_a_new_key_with_its_label_is_the_same_part():
    renamed = DRIFTED.replace("dn: {", "fall: {").replace("dn: hit", "fall: hit")
    assert "the output `Close down`: color #ef5350 -> #ff9800" in ekr.unasked_changes(RSI, renamed, WORDS)


@pytest.mark.parametrize("words, gone", [
    ("make the RSI line thinner and the 70 a setting", "the output `RSI`"),        # the part and the kind, named
    ("turn the arrows orange", "the output `Close down`"),                          # a colour word: any colour is theirs
    ("let the daily drop go up to 100", "the setting `Daily drop %`"),              # the part, and a number it moved to
    ("let the pane fit itself, no fixed range", "the pane's `scale`"),              # the kind
])
def test_CONTROL_a_change_the_words_name_is_the_members(words, gone):
    got = ekr.unasked_changes(RSI, DRIFTED, words)
    assert got and not any(c.startswith(gone) for c in got), got


@pytest.mark.parametrize("words", ["rewrite it more simply", "restyle the whole thing", "undo that", "reset everything",
                                   "", "clean it up"])
def test_CONTROL_a_rewrite_a_restyle_or_an_undo_is_not_judged(words):
    assert ekr.unasked_changes(RSI, DRIFTED, words) == []


def test_CONTROL_a_default_is_never_judged_and_its_bounds_follow_it():
    """'only show the most recent base' is `Bases kept` 20 to 1: how an ask is built, in words no label holds."""
    moved = RSI.replace("default: 2, min: 0.1, max: 50", "default: 0.05, min: 0.01, max: 50")
    assert ekr.unasked_changes(RSI, moved, "make it fire far more often") == []


def test_CONTROL_what_is_added_or_is_the_programs_own_name_is_no_finding():
    added = RSI.replace("label: 'RSI', color: '#7e57c2', width: 2 }", "label: 'RSI', color: '#7e57c2', width: 2, style: 'solid' }")
    assert ekr.unasked_changes(RSI, added, WORDS) == []                      # a property the part did not declare
    named = RSI.replace("price: 50", "price: lvl")
    assert ekr.unasked_changes(named, named.replace("price: lvl", "price: level"), WORDS) == []   # a variable renamed
    assert ekr.unasked_changes(RSI, "not a program", WORDS) == []
    assert ekr.unasked_changes(None, RSI, WORDS) == []


def test_another_kind_of_output_is_said_once_not_property_by_property():
    as_value = RSI.replace("dn: { type: 'marker', label: 'Close down', position: 'value', shape: 'arrowDown', color: '#ef5350' }",
                           "dn: { type: 'value', label: 'Close down' }")
    assert ekr.unasked_changes(RSI, as_value, "make the 70 a setting") == ["the output `Close down`: type marker -> value"]
    assert ekr.unasked_changes(RSI, as_value, "show the close down as a number, not arrows") == []


def test_a_level_moved_by_a_rescale_is_the_members():
    flipped = RSI.replace("price: 50", "price: -50")
    assert ekr.unasked_changes(RSI, flipped, "flip it so it runs 0 to -100") == []
    assert ekr.unasked_changes(RSI, flipped, WORDS) == ["the output `mid`: price 50 -> -50"]


def test_the_note_names_them_beside_another_checks_note_and_a_bound_alone_rides():
    changes = ekr.unasked_changes(RSI, DRIFTED, WORDS)
    own = ekr.with_changes(None, changes, "js")
    assert own.startswith("[js:edit-rest]") and "width 2 removed" in own and "Put each back" in own
    assert ekr.with_changes("[js:edit] This rewrote 9 of the 12 lines.", changes, "js").startswith("[js:edit] This rewrote")
    bound = ["the setting `Daily drop %`: max 50 -> 100"]
    assert ekr.with_changes(None, bound, "js") is None                       # not worth a call of its own
    assert "max 50 -> 100" in ekr.with_changes("[js:edit] rewrote.", bound, "js")
    assert ekr.with_changes("[js:edit] rewrote.", [], "js") == "[js:edit] rewrote."


def test_the_switch_off_finds_nothing(monkeypatch):
    monkeypatch.setenv(ekr.ENV, "off")
    assert ekr.unasked_changes(RSI, DRIFTED, WORDS) == []


# ------------------------------------------------------------------------------------------------------------ Pine
PINE = """//@version=5
indicator("Bands", overlay=true)
len = input.int(20, "Length", minval=1, maxval=200)
mult = input.float(2.0, "Width", minval=0.1, step=0.1)
basis = ta.sma(close, len)
plot(basis, "Basis", color=color.orange, linewidth=2)
plot(basis + mult * ta.stdev(close, len), "Upper", color=color.blue)
"""


def test_PINE_a_titled_plots_look_and_an_inputs_bounds_are_read_the_same_way():
    drifted = PINE.replace("color=color.orange, linewidth=2", "color=color.purple").replace("maxval=200", "maxval=500")
    assert ekr.unasked_changes(PINE, drifted, "add a lower band", "pine") == [
        "the input `Length`: maxval 200 -> 500", "the plot `Basis`: color color.orange -> color.purple, linewidth 2 removed"]
    assert ekr.unasked_changes(PINE, PINE + 'plot(basis - 1, "Lower")\n', "add a lower band", "pine") == []   # CONTROL
    assert ekr.unasked_changes(PINE, drifted, "make the basis purple and thinner, length up to 500", "pine") == []


def test_PINE_CONTROL_a_converted_script_is_not_judged():
    v6 = PINE.replace("@version=5", "@version=6").replace("color=color.orange, linewidth=2", "color=color.purple")
    assert ekr.unasked_changes(PINE, v6, "add a lower band", "pine") == []


# ------------------------------------------------------------------------------------------------------ the turn
def test_THE_FINDING_an_edit_that_drifts_is_sent_back_once_naming_each_change(conv, clean_env, model, lane):
    client = model([writes_js(DRIFTED, reply="The 70 is now a setting.", name=CARRIED["name"]),
                    writes_js(ASKED, reply="The 70 is now a setting.", name=CARRIED["name"])])
    r = ask(conv, WORDS, accepts=ACCEPTS_JS, script=CARRIED)
    assert len(client.calls) == 2
    repair = client.calls[1]["messages"][-1]["content"][0]["content"]
    assert repair.startswith("[js:edit-rest]") and "the output `RSI`: width 2 removed" in repair and "`scale`" in repair
    assert r["ok"] is True and r["script"]["source"] == ASKED


def test_CONTROL_the_asked_change_alone_is_not_sent_back(conv, clean_env, model, lane):
    client = model([writes_js(ASKED, reply="The 70 is now a setting.", name=CARRIED["name"])])
    r = ask(conv, WORDS, accepts=ACCEPTS_JS, script=CARRIED)
    assert len(client.calls) == 1 and r["ok"] is True and r["script"]["source"] == ASKED


def test_a_writer_that_insists_ships_its_program(conv, clean_env, model, lane):
    client = model([writes_js(DRIFTED, reply="Done.", name=CARRIED["name"]),
                    writes_js(DRIFTED, reply="Done; the scale had to go.", name=CARRIED["name"])])
    r = ask(conv, WORDS, accepts=ACCEPTS_JS, script=CARRIED)
    assert len(client.calls) == 2 and r["ok"] is True and r["script"]["source"] == DRIFTED


# ------------------------------------------------------------------------------------- the follow-up is an EDIT at all
@pytest.mark.parametrize("words", ["make the 70 a setting", "make the 4% a setting for each side", "turn the 2 into an input",
                                   "can you make 70 an option", "make the 50 its own setting"])
def test_THE_ROOT_a_number_made_a_setting_is_a_change_of_the_script_on_screen(words):
    """Read as a NEW indicator, the working script was never sent: the 'edit' was a rebuild from the conversation."""
    from api.services import definition_conversation as dconv
    assert dconv.carried_intent(words, CARRIED, {"sym": "AAPL", "tf": "D"}) == dconv.CARRIED_EDIT


@pytest.mark.parametrize("words", ["make a new indicator with a setting for the length", "make a stochastic with an input for its length",
                                   "make a turtle channel with a setting", "make anchored vwap with an option for the anchor",
                                   "make me a Bollinger band squeeze with an option for the multiplier",
                                   "show the 10-year yield", "make a volume profile"])
def test_CONTROL_a_request_for_another_indicator_is_still_new(words):
    from api.services import definition_conversation as dconv
    assert dconv.carried_intent(words, CARRIED, {"sym": "AAPL", "tf": "D"}) == dconv.CARRIED_NEW
