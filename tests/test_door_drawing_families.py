"""⭐⭐ (2026-12-24, rig set n capability-N042) A DRAWING FAMILY THE PROGRAM CALLS AND NEVER DRAWS is a finding.

A sizing build drew its table and called for a dashed stop line that its default stop never let it draw; the check
passed it because the table counted as a drawing. `door_drawing_families` names the family that was never drawn on
any bar while another one was. Controls: a family that drew once long ago, one drawn only after a switch the member
turns on, a run that drew nothing at all (`drawings-none` speaks), and a run that kept no record.
"""
import contextvars

import pytest

from api.services import door_drawing_families as fam
from api.services import door_in_view
from api.services import door_self_verify as sv
from api.services import door_selfcheck_slots as slots
from api.services import script_server_lane as ssl

BARS = [{"t": 20260102 + i, "o": 10 + i, "h": 11 + i, "l": 9 + i, "c": 10.5 + i, "v": 1000 + i} for i in range(40)]

#: a planner: a table always, a dashed line only where its stop sits below the close (the default offset puts it above)
PLANNER = """indicator({ name: 'Planner', pane: 'price',
  inputs: { off: { type: 'float', default: -2, label: 'Stop offset' } },
  outputs: { v: { type: 'value', label: 'Close' } },
  compute(bar) {
    if (!bar.isLast) return { v: bar.close }
    const stop = bar.close - bar.input.off
    if (stop < bar.close) bar.line('stop', bar.index - 5, stop, bar.index, stop, { style: 'dashed' })
    bar.table('plan', null, [['Entry', bar.close.toFixed(2)], ['Stop', stop.toFixed(2)]])
    return { v: bar.close }
  } })"""

#: a breakout label on the one bar that clears every earlier high by a wide margin (bar 3 here), and a table on the last
RARE = """indicator({ name: 'Rare', pane: 'price', inputs: {},
  outputs: { v: { type: 'value', label: 'Close' } },
  compute(bar) {
    if (bar.index === 3) bar.label('brk', bar.index, bar.high, 'Breakout', {})
    if (bar.isLast) bar.table('t', null, [['Close', bar.close.toFixed(2)]])
    return { v: bar.close }
  } })"""

#: a label that is drawn and then taken off again before the last bar, beside a table
TAKEN_OFF = """indicator({ name: 'Off', pane: 'price', inputs: {},
  outputs: { v: { type: 'value', label: 'Close' } },
  compute(bar) {
    if (bar.index === 5) bar.label('x', bar.index, bar.high, 'Then', {})
    if (bar.index === 9) bar.remove('x')
    if (bar.isLast) bar.table('t', null, [['Close', bar.close.toFixed(2)]])
    return { v: bar.close }
  } })"""

#: lines only when the member turns their switch on
SWITCHED = """indicator({ name: 'Switch', pane: 'price',
  inputs: { lines: { type: 'bool', default: false, label: 'Show lines' } },
  outputs: { v: { type: 'value', label: 'Close' } },
  compute(bar) {
    if (bar.input.lines && bar.isLast) bar.line('l', bar.index - 3, bar.close, bar.index, bar.close, {})
    if (bar.isLast) bar.table('t', null, [['Close', bar.close.toFixed(2)]])
    return { v: bar.close }
  } })"""


#: a table that is only a guard message for another kind of chart, beside lines that draw
GUARD = """indicator({ name: 'Guard', pane: 'price', inputs: {},
  outputs: { v: { type: 'value', label: 'Close' } },
  compute(bar) {
    if (bar.close < 0) { if (bar.isLast) bar.table('msg', null, [['This needs another kind of chart']]); return { v: null } }
    if (bar.isLast) bar.line('l', bar.index - 3, bar.close, bar.index, bar.close, {})
    return { v: bar.close }
  } })"""


def _run(source, inputs=None, watched=True):
    def go():
        if watched:
            door_in_view.watch()
        return ssl.run(source, BARS, inputs=inputs or {})
    return contextvars.copy_context().run(go)


def _codes(source, inputs=None, watched=True):
    return [(f.code, f.key) for f in sv.check_js_drawings(source, _run(source, inputs, watched)["drawings"])]


def test_THE_CASE_a_line_its_default_stop_never_lets_it_draw_beside_a_table_that_draws():
    found = sv.check_js_drawings(PLANNER, _run(PLANNER)["drawings"])
    assert [(f.code, f.key) for f in found] == [(sv.FAMILY_NONE, "line")]
    assert found[0].sentence == "its lines draw nothing on any of these bars, while its tables do"
    assert "Choose the default that draws them on this chart" in sv.repair_note({}, found)
    assert sv.member_safe(sv.member_sentence(found[0]))


def test_a_line_never_drawn_beside_labels_that_were_is_said_too():
    # labels drew (the run's own record holds them), so the "drawn before" pass that keeps `drawings-none` quiet must
    # still let the family that never drew be named
    labels = PLANNER.replace("bar.table('plan', null, [['Entry', bar.close.toFixed(2)], ['Stop', stop.toFixed(2)]])",
                             "bar.label('e', bar.index, bar.high, 'Entry ' + bar.close.toFixed(2), {})")
    assert "bar.label('e'" in labels and "bar.table" not in labels
    assert _codes(labels) == [(sv.FAMILY_NONE, "line")]
    assert _codes(labels, {"off": 2}) == []


def test_CONTROL_the_same_build_with_its_stop_below_the_close_draws_both():
    assert _codes(PLANNER, {"off": 2}) == []


def test_CONTROL_a_family_drawn_once_long_ago_or_drawn_and_taken_off_is_not_said():
    assert _codes(RARE) == []
    assert _codes(TAKEN_OFF) == []


def test_CONTROL_a_guard_table_for_another_kind_of_chart_is_not_judged():
    assert _codes(GUARD) == []
    assert fam.undrawn(["line", "table"], {"kinds": ["line"], "drew": {"wrote": {"line": 9}}}) == []


def test_CONTROL_a_run_that_drew_nothing_is_drawings_none_and_not_this():
    nothing = PLANNER.replace("bar.table('plan'", "if (false) bar.table('plan'")
    assert _codes(nothing) == [("drawings-none", "")]


def test_CONTROL_a_run_that_kept_no_record_says_nothing_and_the_kill_switch_holds(monkeypatch):
    assert _codes(PLANNER, watched=False) == []
    monkeypatch.setenv(fam.ENV, "off")
    assert _codes(PLANNER) == []


def test_it_is_judged_on_the_longer_history_and_waits_on_the_member_as_drawings_none_does():
    assert fam.CODE == sv.FAMILY_NONE
    assert sv.FAMILY_NONE in sv.SILENCE_CODES and sv.FAMILY_NONE in slots.WAITS_CODES
    assert sv.FAMILY_NONE in sv.DRAWING_CODES and sv.FAMILY_NONE in sv.MEMBER_FACTS
    # a finding on the short run that the longer run does not repeat is dropped; one it repeats stands
    short = sv.Finding(sv.FAMILY_NONE, "line", "its lines draw nothing on any of these bars, while its tables do")
    assert sv.confirmed([short], []) == []
    assert sv.confirmed([short], [short]) == [short]


def test_CONTROL_a_family_drawn_only_once_its_switch_is_on_waits_on_the_member():
    found = sv.check_js_drawings(SWITCHED, _run(SWITCHED)["drawings"])
    assert [(f.code, f.key) for f in found] == [(sv.FAMILY_NONE, "line")]   # on its defaults it is not drawn...
    inputs = _run(SWITCHED)["meta"]["inputs"]
    kept, waits = slots.waiting_on_member(
        found, inputs, "AAPL", BARS,
        lambda on: sv.check_js_drawings(SWITCHED, _run(SWITCHED, on)["drawings"]))
    assert kept == [] and waits                                             # ...and the switch turned on draws it


@pytest.mark.parametrize("drawings", [None, {}, {"count": 2, "kinds": ["table"]}, {"drew": None},
                                      {"count": 0, "kinds": [], "drew": {"wrote": {}}}])
def test_CONTROL_what_cannot_be_read_says_nothing(drawings):
    assert fam.undrawn(["line", "table"], drawings) == []


def test_each_family_never_drawn_is_named_once():
    got = fam.undrawn(["label", "line", "table"], {"kinds": ["table"], "drew": {"wrote": {"table": 9}}})
    assert [(f.code, f.key) for f in got] == [(fam.CODE, "label"), (fam.CODE, "line")]
    assert fam.undrawn(["line", "table"], {"kinds": [], "drew": {"wrote": {"line": 3, "table": 9}}}) == []
