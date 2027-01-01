"""`door_maybe_edit`: a follow-up whose words do not say "new" is decided by the writer, with the program in front of it."""
import types

import pytest

from api.services import definition_conversation as dc
from api.services import door_legend_reading as legend
from api.services import door_maybe_edit as me
from api.services import reply_claims
from api.services import script_js_conversation as sj
from api.services import script_reply

CHART = {"sym": "AAPL", "tf": "D"}
PROGRAM = ("indicator({ name: 'Flag targets', pane: 'price',\n  inputs: {\n"
           "    keep: { type: 'int', default: 20, min: 1, max: 100, label: 'Patterns kept' },\n"
           "    col: { type: 'color', default: '#facc15', label: 'Target colour' } },\n"
           "  outputs: { t1: { type: 'line', label: 'Target', color: '#facc15' } },\n"
           "  compute(bar) { return { t1: bar.close * 1.1 } } })")
CHANGED = PROGRAM.replace("    keep: { type: 'int', default: 20, min: 1, max: 100, label: 'Patterns kept' },\n", "")
PRIOR = {"lane": "js", "source": PROGRAM, "name": "Flag targets"}
#: written here, each of a recorded follow-up's shape: a change no word rule placed
CHANGES = ["add a second goal at 2.5x the pole", "put it in a separate pane of its own", "write the gain at the far end of every one"]
#: ...and words that say it outright
PLAIN = ["build me a new indicator for volume", "start over with something for gaps", "forget this, show me gaps",
         "now a different indicator: average volume by weekday"]


@pytest.mark.parametrize("words", CHANGES)
def test_an_unsettled_follow_up_is_marked_unsure(words):
    why = {}
    got = dc.carried_intent(words, PRIOR, CHART, unplaced=why)
    assert got == dc.CARRIED_EDIT or why.get(me.UNSURE), (words, got, why)


def test_a_second_of_something_it_draws_is_unsure():
    why = {}
    assert dc.carried_intent("add a second objective at 2.5x", PRIOR, CHART, unplaced=why) == dc.CARRIED_NEW
    assert why.get(me.UNSURE) and me.carried(why, PRIOR) == PRIOR


@pytest.mark.parametrize("words", PLAIN)
def test_CONTROL_words_that_say_new_are_new(words):
    why = {}
    assert dc.carried_intent(words, PRIOR, CHART, unplaced=why) == dc.CARRIED_NEW
    assert me.carried(why, PRIOR) is None


def test_only_a_javascript_program_and_only_while_on(monkeypatch):
    assert me.carried({me.UNSURE: True}, {**PRIOR, "lane": "pine"}) is None
    monkeypatch.setenv(me.ENV, "off")
    assert me.carried({me.UNSURE: True}, PRIOR) is None


def test_the_mark_is_read_and_taken_off():
    assert me.decided({"reply": "NEW INDICATOR: A volume line."}) == (True, {"reply": "A volume line."})
    assert me.decided({"reply": "**New indicator:** A volume line."}) == (True, {"reply": "A volume line."})
    for reply in ("Added a second target.", "This new indicator: it draws a line.", None):
        assert me.decided({"reply": reply}) == (False, {"reply": reply})


def _turn(monkeypatch, reply, source, maybe=PRIOR):
    seen = []

    def call(messages):
        seen.append(str(messages[0]["content"]))
        block = types.SimpleNamespace(type="tool_use", name=sj.TOOL_NAME, id="x",
                                      input={"disposition": "script", "reply": reply, "name": "Flag targets", "source": source})
        return types.SimpleNamespace(content=[block], usage=types.SimpleNamespace(input_tokens=5, output_tokens=5),
                                     stop_reason="tool_use", model="m"), 5, 5
    monkeypatch.setattr(sj, "_call_model", call)
    monkeypatch.setattr(sj.cost_guard, "may_member_spend", lambda *a, **k: True)
    monkeypatch.setattr(sj.cost_guard, "record", lambda *a, **k: 0.0)
    monkeypatch.setattr(sj.dc, "spend_for", lambda *a, **k: 0.0)
    monkeypatch.setattr(sj.dc, "_record_spend", lambda *a, **k: None)
    monkeypatch.setattr(script_reply, "checked_reply", lambda m, c, draft, *a, **k: {"usd": 0, "input": 0, "output": 0, "reply": draft})
    trace = {"carried_new": True}
    out = sj.js_turn("add a second goal at 2x", user_id=1, chart=CHART, cap_usd=9, calls=[], revision=0,
                     contract_id=dc.PATCH_CONTRACT, trace=trace, maybe=maybe)
    assert out.get("ok"), out
    return out, trace, seen


def test_A_CHANGE_KEEPS_EVERY_EDIT_CHECK(monkeypatch):
    out, trace, seen = _turn(monkeypatch, "Added a second goal.", CHANGED)
    assert "<current_script>" in seen[0] and me.NEW_MARK in seen[0]
    assert "`Patterns kept`" in out["reply"]                       # a lost setting is said: only an edit says it
    assert trace["js"]["maybe_edit"] and trace["could_be_new"] and "carried_new" not in trace


def test_A_NEW_ONE_IS_NO_EDIT_AND_ITS_MARK_IS_NEVER_SEEN(monkeypatch):
    out, trace, _ = _turn(monkeypatch, "NEW INDICATOR: A line ten percent over the close.", CHANGED)
    assert "NEW INDICATOR" not in out["reply"] and "Patterns kept" not in out["reply"]
    assert trace["carried_new"] and "could_be_new" not in trace and "edit" not in trace["js"]


def test_A_REPAIR_THAT_SAYS_THE_MARK_AGAIN(monkeypatch):
    """(the real model, 2027-01-01) the first answer is sent back; the second opens with the mark too."""
    broken = CHANGED.replace("bar.close * 1.1", "bar.close * nothing.here")
    answers = iter([broken, CHANGED])
    real = sj._tool_use
    monkeypatch.setattr(sj, "_tool_use", lambda msg: (lambda i, a: (i, {**a, "source": next(answers, CHANGED)}))(*real(msg)))
    out, trace, seen = _turn(monkeypatch, "NEW INDICATOR: A line ten percent over the close.", CHANGED)
    assert len(seen) == 2 and "NEW INDICATOR" not in out["reply"] and "edit" not in trace["js"]


def test_CONTROL_without_a_program_on_screen_nothing_is_added(monkeypatch):
    _, trace, seen = _turn(monkeypatch, "A line.", CHANGED, maybe=None)
    assert "<current_script>" not in seen[0] and "maybe_edit" not in trace["js"]


# ── a value the reply says the legend shows ──
TABLE = ("indicator({ name: 'T', pane: 'price', outputs: { a: { type: 'value', label: 'Short % above' },"
         " b: { type: 'value', label: 'Slow % above' } }, compute(bar) { bar.table('t', null, [['x', '1']]); return { a: 1, b: 2 } } })")


def test_a_value_said_to_be_in_the_legend_is_put_there():
    got = legend.claimed(TABLE, "There is a new row. The legend also shows its value under Short % above.")
    assert "a: { legend: true, type" in got and got.count("legend: true") == 1


@pytest.mark.parametrize("reply", ["A table with Short % above.", "The legend does not show Short % above.",
                                   "I can show Short % above in the legend if you want.", "The legend shows the average.", None])
def test_CONTROL_nothing_said_nothing_changed(reply):
    assert legend.claimed(TABLE, reply) is None


def test_the_line_for_one_lost_setting_is_ucts_own():
    assert reply_claims.DOOR_LINE.search("Setting removed by this change: `Patterns kept`.")
    assert reply_claims.DOOR_LINE.search("Settings removed by this change: `A`, `B`.")
