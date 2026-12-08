"""(2026-12-08 final exam) Three small classes at the Create Indicator door.

  * JS lane: ``bar.past(name, 1)`` before ``bar.set(name, ...)`` on the same bar threw "unknown series" on the first bar.
    A name set later reads null; a name never set anywhere still throws (at the run's end).
  * a drawing cap set by an INPUT (``labels.length > bar.input.maxLabels``) is said with the input's default and name.
  * a daily-only data read built on a chart below a day carries the once-a-day sentence IN THE REPLY on every lane.
"""
from __future__ import annotations

import pytest

from api.services import definition_conversation as dc
from api.services import script_js_conversation as sjs


def _qjs():
    pytest.importorskip("quickjs")


def prog(compute, inputs=""):
    return (f"indicator({{ name: 'T', pane: 'own', {inputs} outputs: {{ v: {{ type: 'line', label: 'V' }} }}, "
            f"compute(bar) {{ {compute} }} }})")


# ── 1. past before set ───────────────────────────────────────────────────────────────────────────────────────────
def test_THE_FINDING_a_past_read_before_its_set_on_the_same_bar_runs():
    _qjs()
    src = prog("const prev = bar.past('lvl', 1); bar.set('lvl', bar.close); "
               "return { v: prev === null ? null : bar.close - prev }")
    assert sjs.program_check(src) == (None, None)


def test_CONTROL_a_name_never_set_anywhere_still_throws():
    _qjs()
    problem, _ = sjs.program_check(prog("return { v: bar.past('lvel', 1) }"))
    assert problem and "unknown series" in problem


def test_the_contract_says_set_before_reading_past_values():
    text = open("api/data/script_lane_contract.md", encoding="utf-8").read()
    assert "Set before reading past values" in text


# ── 2. a cap set by an input ─────────────────────────────────────────────────────────────────────────────────────
CAPPED = prog("if (!bar.state.labels) bar.state.labels = []; bar.state.labels.push(bar.label({ text: 'x' })); "
              "if (bar.state.labels.length > bar.input.maxLabels) bar.remove(bar.state.labels.shift()); return {}",
              inputs="inputs: { maxLabels: { type: 'int', default: 300 } },")


def test_THE_FINDING_an_input_cap_is_said_with_its_default_and_setting():
    said = sjs.with_drawing_cap_note("Built.", CAPPED)
    assert "keeps only the newest 300 labels" in said and "(setting: maxLabels)" in said


def test_an_input_cap_held_in_a_const_is_said_too():
    src = CAPPED.replace("bar.state.labels.length > bar.input.maxLabels", "bar.state.labels.length > cap").replace(
        "if (!bar.state", "const cap = bar.input.maxLabels; if (!bar.state", 1)
    assert "(setting: maxLabels)" in sjs.with_drawing_cap_note("Built.", src)


def test_CONTROL_an_input_cap_already_said_or_no_removal_is_unchanged():
    assert sjs.with_drawing_cap_note("Keeps 300 labels (maxLabels).", CAPPED) == "Keeps 300 labels (maxLabels)."
    no_removal = CAPPED.replace("bar.remove(bar.state.labels.shift())", "bar.state.n = 1")
    assert sjs.with_drawing_cap_note("Built.", no_removal) == "Built."
    literal = CAPPED.replace("bar.input.maxLabels", "200")
    assert sjs.drawing_cap_of(literal) == (200, "labels")


# ── 3. the once-a-day sentence on every lane ─────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize("tf", ["5", "60"])
def test_THE_FINDING_the_daily_only_sentence_is_in_the_reply(tf):
    said = dc.with_daily_only_note("Built.", ["ADD"], {"sym": "AAPL", "tf": tf})
    assert "updates once per day" in said and said.startswith("Built.")
    assert dc.with_daily_only_note(said, ["ADD"], {"tf": tf}) == said          # never twice


@pytest.mark.parametrize("tf", ["D", "W"])
def test_CONTROL_no_sentence_on_a_daily_chart(tf):
    assert dc.with_daily_only_note("Built.", ["ADD"], {"tf": tf}) == "Built."


def test_the_patch_and_js_lanes_both_say_it():
    src = open(dc.__file__, encoding="utf-8").read()
    assert "daily = with_daily_only_note(reply, _envelope_syms(envelope), chart)" in src
    js = open(sjs.__file__, encoding="utf-8").read()
    assert "said = dconv.with_daily_only_note(said, declared_data(source), chart)" in js


def test_a_patch_envelopes_reads_are_found():
    env = {"disposition": "change", "ops": [{"op": "add_output", "key": "a",
                                             "tree": {"type": "sym", "value": "ADD", "of": {"type": "series", "name": "close"}}}]}
    assert dc._envelope_syms(env) == ["ADD"]
    assert len(dc.daily_only_read_notes(env, {"tf": "5"})) == 1
