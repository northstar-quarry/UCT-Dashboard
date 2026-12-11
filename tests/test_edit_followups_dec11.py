"""(2026-12-11, REPORT-1200 "follow-up edit broke something", the groups after #4886) An edit patches what is there.

1. UNDO (edit_followup-001): "undo that last change" was not read as an undo, so the writer rebuilt it from memory and
   lost the 50's colour ("its earlier colour wasn't recorded"). The undo words now take a determiner, an optional
   last/previous and an optional change/edit/step, in the door (`_UNDO_ASK`) and the browser (`workingScript.UNDO_ASK`,
   the same text), so the window restores the exact previous version (`authoringSession.typedUndoTurn`).
2. REPLACED (session_seasonal-022): "compare up vs down days" came back as a new program, the highlight gone. An edit
   whose program keeps none of the working script's outputs goes back once (`script_conversation.rewrite_note`), and a
   second answer that still replaces it says so (`with_kept_line`).
3. HIDDEN HELPERS SHOWN (drawing_set-009): a recolour made two invisible plots visible. Same repair, same line.
4. COMPANION (long_conversation-015): "change bands to 2.5 std" left the %B companion on 2. Said after the reply
   (`edit_preserve.with_companion_said`).
"""
from __future__ import annotations

import pathlib
import re

import pytest

from api.services import definition_conversation as dc
from api.services import edit_preserve as ep
from api.services import script_conversation as sc
from api.services import script_js_conversation as sjs
from tests.test_ai_edit_script_indicators import ACCEPTS_JS, CHART, writes_js
from tests.test_door_sweep_final2_classes_dec3 import provider  # noqa: F401 -- fixture by name
from tests.test_p2_truth_server import call, conv, emits, empty_view, env, num, out, view  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name
from tests.test_script_conversation import lane  # noqa: F401 -- fixture by name

CLOSE = {"type": "series", "name": "close"}
ROOT = pathlib.Path(__file__).resolve().parents[1]


# ── 1. undo ─────────────────────────────────────────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize("words", ["undo that last change", "undo my last edit", "undo the change", "undo this one",
                                   "undo that", "undo the last change", "revert the previous edit"])
def test_THE_FINDING_undo_words_with_a_determiner_are_an_undo(words):
    assert dc.undo_ask(words)


@pytest.mark.parametrize("words", ["undo the 5% and use 8% instead", "undo the red part", "go back to 14",
                                   "Revert to the previous colours"])
def test_CONTROL_an_undo_of_one_part_is_an_edit(words):
    assert not dc.undo_ask(words)


def test_the_browser_reads_the_same_undo_words():
    js = (ROOT / "app/src/components/chart/builder/authoring/workingScript.js").read_text(encoding="utf-8")
    browser = re.search(r"const UNDO_ASK = /(.+)/i\n", js).group(1)
    assert browser == dc._UNDO_ASK.pattern


# ── 2/3. a script edit patches it ───────────────────────────────────────────────────────────────────────────────────
HIGHLIGHT = """indicator({
  name: 'Last hour', pane: 'price', inputs: { mins: { type: 'int', default: 60, label: 'Minutes' } },
  data: [], symbols: [], timeframes: [],
  outputs: { hl: { type: 'background', label: 'Last hour', color: '#f0b90b22' }, avg: { type: 'value', label: 'Avg' } },
  compute(bar) {
    const s = bar.session
    const st = bar.state
    const inLast = s && s.regular && s.minute >= 960 - bar.input.mins
    if (inLast && st.anchor === undefined) st.anchor = bar.past('close', 1)
    const ret = st.anchor ? (bar.close / st.anchor - 1) * 100 : null
    return { hl: inLast ? true : null, avg: ret }
  },
})
"""
UPDOWN = """indicator({
  name: 'Up vs down', pane: 'own', inputs: { len: { type: 'int', default: 20, label: 'Sessions' } },
  data: [], symbols: [], timeframes: [],
  outputs: { ups: { type: 'histogram', label: 'Up days' }, dns: { type: 'histogram', label: 'Down days' } },
  compute(bar) {
    const prev = bar.past('close', 1)
    bar.set('isUp', prev !== null && bar.close > prev ? 1 : 0)
    bar.set('isDn', prev !== null && bar.close < prev ? 1 : 0)
    const ups = bar.ta.sum('isUp', bar.input.len)
    const dns = bar.ta.sum('isDn', bar.input.len)
    return { ups, dns: dns === null ? null : -dns }
  },
})
"""
KEPT = HIGHLIGHT.replace("avg: { type: 'value', label: 'Avg' } },",
                         "avg: { type: 'value', label: 'Avg' }, ups: { type: 'value', label: 'Up days' } },")
PINE_HIDDEN = ('//@version=5\nindicator("T", overlay=true)\nr = ta.highest(high, 10)\n'
               'plot(r, "Resistance line here", color=color.new(color.red, 100))\n')
PINE_SHOWN = PINE_HIDDEN.replace("color.new(color.red, 100)", "color.red")


def test_THE_FINDING_a_program_that_keeps_none_of_the_outputs_replaced_the_build():
    assert ep.script_losses(HIGHLIGHT, UPDOWN, "js", "compare up vs down days") == [
        "the build it replaced ('hl', 'avg' are gone)"]
    assert "[js:edit]" in sc.rewrite_note(HIGHLIGHT, UPDOWN, "js", "compare up vs down days")


def test_CONTROL_words_that_start_again_or_a_program_that_keeps_a_part_are_the_member_s():
    assert ep.script_losses(HIGHLIGHT, UPDOWN, "js", "replace it with an up vs down day count") == []
    assert ep.script_losses(HIGHLIGHT, KEPT, "js", "compare up vs down days") == []


def test_THE_FINDING_a_hidden_helper_made_visible_by_a_recolour():
    assert ep.script_losses(PINE_HIDDEN, PINE_SHOWN, "pine", "colour the resistance red") == [
        "the hidden helper 'Resistance line here' (now drawn)"]


def test_CONTROL_words_that_ask_to_show_it():
    assert ep.script_losses(PINE_HIDDEN, PINE_SHOWN, "pine", "show the resistance line in red") == []


def test_a_second_answer_that_still_replaces_it_says_so():
    said = sc.with_kept_line("Built the comparison.", {"source": HIGHLIGHT}, UPDOWN, {}, message="compare up vs down "
                             "days", lane="js")
    assert "Note: this change also affected the build it replaced" in said


def _ask(conv, words, prior):
    return conv.converse(words, user_id="u1", view=empty_view(0), chart=CHART, admin=True,
                         accepts=ACCEPTS_JS, script={"lane": "js", "source": prior, "name": "Last hour"})


def test_at_the_door_a_replaced_program_goes_back_once_to_be_patched(conv, clean_env, provider, lane):
    client = provider([writes_js(UPDOWN, reply="Built the comparison."), writes_js(KEPT, reply="Added up days.")])
    r = _ask(conv, "make it compare up vs down days", HIGHLIGHT)
    assert len(client.calls) == 2 and r["ok"] is True and r["script"]["source"] == KEPT, r.get("reply")
    assert "the build it replaced" in str(client.calls[1]["messages"][-1])


# ── 4. a companion ─────────────────────────────────────────────────────────────────────────────────────────────────
COMPANION_JS = """indicator({
  name: 'EMA distance', pane: 'own',
  inputs: { len: { type: 'int', default: 20, label: 'EMA length' } },
  data: [], symbols: [], timeframes: [], outputs: { d: { type: 'line', label: 'Distance' } },
  compute(bar) {
    const e = bar.ta.ema('close', bar.input.len)
    return { d: e === null ? null : bar.close - e }
  },
})
"""
COMPANION = {"lane": "js", "source": COMPANION_JS, "name": "EMA distance", "companion": True}


def _bench():
    return view(2, [out("fast", call("ema", CLOSE, num(20)), label="EMA 20", type_="series")], name="EMA")


def test_THE_FINDING_a_companion_left_on_the_old_number_is_said():
    patch = env(2, [{"op": "set_slot", "slot": "fast#1", "value": 50}])
    assert ep.companion_stale(patch, _bench(), COMPANION) == [("EMA distance", "EMA length", 20, 50)]
    said = ep.with_companion_said({"ok": True, "reply": "The EMA is now 50.", "envelope": patch}, _bench(), COMPANION)
    assert said["reply"].endswith("Note: EMA distance beside it still uses 20 for its EMA length setting; say the "
                                  "word and I'll change it to 50 too.")


def test_CONTROL_a_companion_of_another_study_or_already_on_the_new_number_is_left_alone():
    patch = env(2, [{"op": "set_slot", "slot": "fast#1", "value": 50}])
    other = {**COMPANION, "source": COMPANION_JS.replace("bar.ta.ema", "bar.ta.rsi")}
    assert ep.companion_stale(patch, _bench(), other) == []
    # it followed: the companion holds the NEW number already (its other setting at 20 is another number)
    moved = {**COMPANION, "source": COMPANION_JS.replace(
        "inputs: { len: { type: 'int', default: 20, label: 'EMA length' } },",
        "inputs: { len: { type: 'int', default: 50, label: 'EMA length' }, sm: { type: 'int', default: 20, "
        "label: 'Smoothing' } },")}
    assert "Smoothing" in moved["source"]
    assert ep.companion_stale(patch, _bench(), moved) == []
    assert ep.companion_stale(patch, _bench(), {**COMPANION, "companion": False}) == []


def test_at_the_door_a_formula_change_beside_a_companion_says_it(conv, clean_env, provider, lane):
    provider([emits(env(2, [{"op": "set_slot", "slot": "fast#1", "value": 50}], reply="The EMA is now 50."))])
    r = conv.converse("make it 50", user_id="u1", view=_bench(), chart=CHART, admin=True, accepts=ACCEPTS_JS,
                      script=COMPANION)
    assert r["ok"] is True and "EMA distance beside it still uses 20" in r["reply"], r.get("reply")


# ── 5. (flip-id grade pairI: picture-013, state_machine-009) a first build's repair round is no edit ────────────────
from api.services import reply_voice_truth as rvt  # noqa: E402

STATE_PINE = ('//@version=5\nindicator("Pullback State", overlay=true)\ne1 = ta.ema(close, 10)\nvar int st = 0\n'
              'st := close > e1 ? 1 : 2\nif st == 1\n    label.new(bar_index, low, "Resumed", style=label.style_label_up)\n'
              'bgcolor(st == 1 ? color.new(color.green, 88) : na)\nplot(e1, "Fast EMA (hidden)", color=color.new(color.gray, 100))\n')
DELTA = ("Changed only the hidden value the script must plot: it now carries the 10 EMA instead of the state number, so "
         "the price scale is no longer squashed. Want an alert when a Resumed bar prints?")


def _pine(reply):
    return {"ok": True, "turn": "script", "reply": reply, "script": {"pine": STATE_PINE, "name": "Pullback State"}}


def test_THE_FINDING_a_first_build_told_as_a_change_of_a_draft_is_described_from_the_build():
    got = rvt.truthful(_pine(DELTA), "track pullback states", view={"empty": True})["reply"]
    assert got.startswith('On the chart: "Resumed" labels; a background shade.'), got


def test_CONTROL_a_follow_up_may_say_what_changed_and_a_described_first_build_stands():
    carried = {"lane": "pine", "source": STATE_PINE}
    assert not rvt.truthful(_pine(DELTA), "fix the scale", view={"empty": True}, script=carried)["reply"].startswith(
        "On the chart:")
    plain = ("This shades the background green while the close is above the 10 EMA and prints a Resumed label under "
             "each such bar.")
    assert rvt.truthful(_pine(plain), "track pullback states", view={"empty": True})["reply"] == plain


def _repair_msgs(first_text):
    return [{"role": "user", "content": first_text},
            {"role": "assistant", "content": [{"type": "tool_use", "id": "t", "name": "x", "input": {}}]},
            {"role": "user", "content": [{"type": "tool_result", "tool_use_id": "t", "is_error": True,
                                          "content": "[script:shape] fix it."}]}]


def test_THE_FINDING_a_first_build_s_repair_note_says_no_draft_was_seen():
    got = sc.first_draft_noted(_repair_msgs("Build a pullback state machine"))
    assert got[-1]["content"][0]["content"].endswith(sc.FIRST_DRAFT_NOTE)


def test_CONTROL_an_edit_s_repair_note_and_a_first_call_are_left_as_they_are():
    edit = _repair_msgs("make it red\n\n<current_script>{}</current_script>")
    assert sc.first_draft_noted(edit) == edit
    first_call = [{"role": "user", "content": "Build a pullback state machine"}]
    assert sc.first_draft_noted(first_call) == first_call


def test_at_the_door_a_first_build_s_repair_round_carries_the_note(conv, clean_env, provider, lane):
    from tests.test_ai_edit_script_indicators import ZIGZAG, writes
    client = provider([writes("//@version=5\nplot(close)\n", reply="Built it."), writes(ZIGZAG, reply="Built it.")])
    conv.converse("write me a pine zigzag script", user_id="u1", view=empty_view(0), chart=CHART, admin=True,
                  accepts=["note.by", "offer", "script"])
    assert len(client.calls) == 2, [c["tools"][0]["name"] for c in client.calls]
    assert sc.FIRST_DRAFT_NOTE in str(client.calls[1]["messages"][-1])


@pytest.mark.parametrize("lane_mod", [sc, sjs])
def test_each_script_lane_sends_the_note_with_its_repair_call(lane_mod, monkeypatch):
    seen = {}

    def fake_create(client, **kw):
        seen["messages"] = kw["messages"]
        raise RuntimeError("stop")
    monkeypatch.setattr(dc, "door_create", fake_create)
    monkeypatch.setattr("api.services.engine._get_anthropic_client", lambda: object())
    with pytest.raises(RuntimeError):
        lane_mod._call_model(_repair_msgs("Build a pullback state machine"))
    assert sc.FIRST_DRAFT_NOTE in str(seen["messages"][-1])


def test_THE_FINDING_a_first_build_whose_opening_is_a_change_is_described_from_the_build():
    said = ("Each Resumed bar now also prints a label under the low, alongside the existing background shade that "
            "marks the trending stretch of the sequence, so every completed cycle is easy to spot on the chart.")
    got = rvt.truthful(_pine(said), "track pullback states", view={"empty": True})["reply"]
    assert got.startswith("On the chart:"), got
