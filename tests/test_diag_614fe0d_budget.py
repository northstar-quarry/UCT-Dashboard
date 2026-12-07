"""Grader diagnostics 614fe0d (2026-12-07): the output budget of a heavy ask.

(1) The budget is sized to the clock the call actually has (after an earlier call the bound is 53-58 s, not 60 s).
(2) An edit of a carried script that already manages drawing arrays is heavy, whatever its length or parts.
(5) The budget note REQUIRES a 1-3 sentence reply stating the key rule; when the reply is still empty, the door's own
    description of the script states its key rule.
Each rail below carries its own mutant in `ci/mutants/door-diag-614fe0d-budget.json`.
"""
from __future__ import annotations

from api.services import definition_conversation as dc
from api.services import output_budget as ob
from api.services import script_conversation as sc
from api.services import script_js_conversation as sjs

HEAVY = "a state machine with three stages that counts each stage's bars"


# ── (1) the budget follows the call's own clock ──────────────────────────────────────────────────────────────────
def test_B1_the_budget_is_sized_to_the_seconds_the_call_has():
    assert ob.budget_tokens(60.0) == ob.TARGET_OUTPUT_TOKENS
    assert ob.budget_tokens(53.5) == 2200                  # 53.5 x 70 x 0.6 = 2,247
    assert ob.budget_tokens(30.0) == 1200
    assert ob.budget_tokens(1.0) == ob.MIN_OUTPUT_TOKENS


def test_B1_after_an_earlier_call_the_script_lane_is_told_the_shorter_budget(monkeypatch):
    monkeypatch.setattr(dc, "turn_seconds_left", lambda: 56.5)   # 53.5 s for this call
    content = sc._messages(HEAVY, {"sym": "MSFT", "tf": "D"}, None)[0]["content"]
    assert "about 2,200 output tokens" in content, content[-600:]


def test_B1_CONTROL_outside_a_bounded_turn_the_full_budget():
    monkeypatch_free = sc._messages(HEAVY, {"sym": "MSFT", "tf": "D"}, None)[0]["content"]
    assert "about 2,500 output tokens" in monkeypatch_free


# ── (2) a carried script that manages drawing arrays ─────────────────────────────────────────────────────────────
ZONES = ('//@version=6\nindicator("Zones", overlay=true)\nvar zs = array.new<box>()\n'
         'if ta.pivothigh(high, 5, 5)\n    array.push(zs, box.new(bar_index - 5, high[5], bar_index, low[5]))\n')
JS_ZONES = "const boxes = [];\nif (close > open) { boxes.push(box(i, high, i + 5, low)); }\n"
EDIT = "make the border red"                              # one part, a short script: no other rule flags it


def test_B2_an_edit_of_a_carried_script_with_drawing_arrays_is_heavy():
    assert len(ZONES) < ob.LONG_SCRIPT_CHARS and ob.parts_asked(EDIT) < ob.MANY_PARTS
    assert ob.is_heavy(EDIT, {"source": ZONES})
    assert ob.is_heavy(EDIT, {"source": JS_ZONES})
    assert ob.budget_text(EDIT, {"source": ZONES})


def test_B2_CONTROL_a_carried_script_without_drawing_arrays_is_not():
    assert not ob.is_heavy(EDIT, {"source": '//@version=6\nindicator("A")\nplot(ta.ema(close, 20), "EMA")\n'})
    assert not ob.is_heavy(EDIT, None)


# ── (5) never an empty reply on a heavy ask ──────────────────────────────────────────────────────────────────────
def test_B5_the_note_requires_a_reply_stating_the_key_rule():
    note = ob.budget_note(60.0)
    assert "REQUIRED" in note and "key rule" in note and "ambiguity" in note
    assert "at most two plain sentences" not in note and "at most three" not in note


PINE = ('//@version=6\nindicator("Gap Fill", overlay=true)\nlen = input.int(20, "Length")\n'
        'filled = low <= close[1] and open > high[1]\nplotshape(filled, "Fill", shape.triangleup)\n')


def test_B5_an_empty_reply_is_described_with_the_scripts_key_rule():
    said = sc.described_script(PINE, "")
    assert "The rule: it acts when low <= close[1] and open > high[1]." in said, said
    assert "Gap Fill" in said and "Length" in said
    js = sjs.door_reply("const up = close > open;\nif (up && volume > 100) {\n  mark(i);\n}\n")
    assert "The rule: it acts when up && volume > 100." in js, js


def test_B5_CONTROL_no_rule_is_invented_for_a_plain_plot():
    said = sc.described_script('//@version=6\nindicator("A")\nplot(ta.rsi(close, 14), "RSI")\n')
    assert "The rule" not in said
