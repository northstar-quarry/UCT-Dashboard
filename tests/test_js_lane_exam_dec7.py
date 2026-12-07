"""(2026-12-07 exam, Set A) The JavaScript lane's three misses beside the release-window ruling.

  * runtime throws shipped ("not a function", toFixed of undefined, unknown series 'comm'): a program that declares
    UCT data was only COMPILED (`program_check`), never run. It is now run with release-like probe columns, so a throw on
    a data read is repaired like any other; and a declared read is a series by its catalogue id (or its unique last
    part, 'comm' for COT:A6:COMM) in the prelude.
  * a label set kept to the newest 300 with nothing said: the cap is read off the PROGRAM and said
    (`with_drawing_cap_note`).
  * an extra label on a bar with no change: the house convention says a change is STRICT.
"""
from __future__ import annotations

import pytest

from api.services import house_conventions as hc
from api.services import script_js_conversation as sjs


def _qjs():
    pytest.importorskip("quickjs")


def prog(compute, data="['COT:A6:COMM']", outputs="{ v: { type: 'line', label: 'V' } }"):
    return (f"indicator({{ name: 'T', pane: 'own', data: {data}, outputs: {outputs}, "
            f"compute(bar) {{ {compute} }} }})")


def test_THE_FINDING_a_data_program_that_throws_on_a_blank_read_is_caught():
    _qjs()
    broken = prog("return { v: Number(bar.data('COT:A6:COMM').toFixed(2)) }")
    problem, _ = sjs.program_check(broken)
    assert problem and "stops with an error" in problem


def test_THE_FINDING_a_data_program_calling_what_it_never_defines_is_caught():
    _qjs()
    problem, _ = sjs.program_check(prog("return { v: smoothIt(bar.data('COT:A6:COMM')) }"))
    assert problem and "stops with an error" in problem


@pytest.mark.parametrize("name", ["COT:A6:COMM", "comm"])
def test_a_declared_read_is_a_series_by_its_catalogue_name(name):
    _qjs()
    ok = prog(f"return {{ v: bar.ta.sma('{name}', 3) }}")
    assert sjs.program_check(ok) == (None, None)


def test_CONTROL_an_ambiguous_or_unknown_short_name_still_throws():
    _qjs()
    two = prog("return { v: bar.ta.sma('comm', 3) }", data="['COT:A6:COMM', 'COT:AL:COMM']")
    problem, _ = sjs.program_check(two)
    assert problem and "unknown series" in problem
    problem, _ = sjs.program_check(prog("return { v: bar.ta.sma('large', 3) }"))
    assert problem and "unknown series" in problem


def test_CONTROL_a_guarded_data_program_passes_and_bar_set_of_the_short_name_still_works():
    _qjs()
    guarded = prog("var x = bar.data('COT:A6:COMM'); return { v: x === null ? null : Number(x.toFixed(2)) }")
    assert sjs.program_check(guarded) == (None, None)
    own = prog("bar.set('comm', bar.data('COT:A6:COMM')); return { v: bar.ta.sma('comm', 3) }")
    assert sjs.program_check(own) == (None, None)


CAPPED = ("indicator({ name: 'L', pane: 'price', outputs: {}, compute(bar) { var s = bar.state; "
          "if (!s.labels) s.labels = []; if (bar.close !== bar.past('close', 1)) { s.labels.push(bar.label({ text: 'x' })); "
          "if (s.labels.length > 300) bar.remove(s.labels.shift()); } } })")


def test_THE_FINDING_a_drawing_cap_that_cuts_history_is_said():
    said = sjs.with_drawing_cap_note("Labels each change.", CAPPED)
    assert said.endswith(sjs.DRAWING_CAP_NOTE.format(n=300, noun="labels"))
    assert sjs.drawing_cap_of(CAPPED) == (300, "labels")


def test_CONTROL_a_reply_that_names_the_cap_or_a_program_without_one_is_unchanged():
    assert sjs.with_drawing_cap_note("It keeps the newest 300 labels.", CAPPED) == "It keeps the newest 300 labels."
    plain = CAPPED.replace("if (s.labels.length > 300) bar.remove(s.labels.shift()); ", "")
    assert sjs.with_drawing_cap_note("Labels each change.", plain) == "Labels each change."
    # a length test with no removal beside it is no cap
    assert sjs.drawing_cap_of("if (s.labels.length > 300) { bar.alert('many') }") is None


def test_a_change_label_is_a_strict_change():
    rule = dict((cid, text) for cid, _rx, text in hc.CONVENTIONS)["label_changes"]
    assert "A CHANGE IS STRICT" in rule and "cur !== prev" in rule and "first value" in rule
