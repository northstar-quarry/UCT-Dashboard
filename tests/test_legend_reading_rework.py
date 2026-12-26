"""The legend reading a draw-only first build is given (`door_legend_reading`), reworked 2026-12-23 after a rig set
where it made the build worse (multi_part-D003, both candidate samples):

1. A READING IS NEVER BLANK ON THE NEWEST BAR WHILE ITS DRAWING STANDS. Levels drawn for the regular session and returned
   blank outside it read "∅" on every after-hours bar while their lines stayed on the chart. A program that can return a
   reading blank is left as it was, unless that return only waits for its data to arrive.
2. A READING CARRIES THE SCRIPT'S OWN NAME. A key the chart reads as coded ("H4") with a label equal to it is named by its
   kind ("Line", "Line 2") in the settings panel, so such a program is left as it was.
3. NO NAME TWICE. A reading named as another output is would be listed twice in "What it draws".

Every positive has a control that differs in the one thing the rule reads. Fixtures are our own.
Run:  python -m pytest -q -p no:cacheprovider tests/test_legend_reading_rework.py
"""
from __future__ import annotations

import re
from pathlib import Path

import pytest

from api.services import door_legend_reading as legend

ROOT = Path(__file__).resolve().parents[1]

#: two levels of the prior day, drawn as lines through the session; `GUARD` is the line each case below rewrites
GUARD = "    if (hi === null || lo === null) return none\n"
LEVELS = """indicator({
  name: 'Prior day levels',
  pane: 'price',
  inputs: { col: { type: 'color', default: '#facc15', label: 'Line colour' } },
  data: [], symbols: [], timeframes: ['D'],
  outputs: {
    upper: { type: 'value', label: 'Prior high' },
    lower: { type: 'value', label: 'Prior low' },
  },
  compute(bar) {
    const st = bar.state, s = bar.session
    const hi = bar.tf('D', 'high'), lo = bar.tf('D', 'low')
    const none = { upper: null, lower: null }
""" + GUARD + """    if (st.day !== s.day) { st.day = s.day; st.from = bar.index }
    bar.line('up', st.from, hi, bar.index, hi, { color: bar.input.col })
    bar.line('dn', st.from, lo, bar.index, lo, { color: bar.input.col })
    return { upper: hi, lower: lo }
  },
})"""
KEYS = ["upper", "lower"]


def _with_guard(line: str) -> str:
    assert LEVELS.count(GUARD) == 1
    return LEVELS.replace(GUARD, line)


# ── 1. never blank on the newest bar ─────────────────────────────────────────────────────────────────────────────────
def test_CONTROL_a_return_that_only_waits_for_its_data_keeps_the_reading():
    assert legend.readings(LEVELS) == KEYS
    for wait in ("    if (hi == null) return none\n",
                 "    if (isNaN(hi) || !Number.isFinite(lo)) return none\n",
                 "    if (bar.index < 2 || hi === null) return { upper: null, lower: null }\n",
                 "    if (hi === null) { return none }\n"):
        assert legend.readings(_with_guard(wait)) == KEYS, wait


@pytest.mark.parametrize("why, guard", [
    ("blank outside the regular session (the rig's case)", "    if (!s.regular || hi === null) return none\n"),
    ("blank outside a session setting", "    if (hi === null || !bar.inSession('0930-1600')) return none\n"),
    ("blank on a bar of no session", "    if (!s) return none\n"),
    ("an early return with nothing", "    if (!s.regular) return\n"),
    ("an early return of an empty result", "    if (!s.regular) return {}\n"),
    ("an early return that leaves one reading out", "    if (!s.regular) return { upper: hi }\n"),
    ("a reading set blank by a condition", "    const shown = s.regular\n    if (!shown) none.upper = null\n"),
    ("a blank return with no condition before it", "    st.x = 1; return none\n"),
    ("a blank return after a statement in its block", "    if (!s.regular) { st.off = true; return none }\n"),
])
def test_a_reading_the_program_can_blank_on_a_late_bar_is_not_added(why, guard):
    src = _with_guard(guard)
    assert legend.readings(src) == [], why
    assert legend.mend(src) is None, why


def test_a_reading_blanked_by_a_condition_in_its_result_is_not_added():
    src = LEVELS.replace("return { upper: hi, lower: lo }", "return { upper: s.regular ? hi : null, lower: lo }")
    assert src != LEVELS and legend.readings(src) == []
    control = LEVELS.replace("return { upper: hi, lower: lo }", "return { upper: s.regular ? hi : lo, lower: lo }")
    assert legend.readings(control) == KEYS


# ── 2. the script's own name ─────────────────────────────────────────────────────────────────────────────────────────
CODED = LEVELS.replace("upper: { type: 'value', label: 'Prior high' }", "R1: { type: 'value', label: 'R1' }") \
    .replace("lower: { type: 'value', label: 'Prior low' }", "S1: { type: 'value', label: 'S1' }") \
    .replace("{ upper: null, lower: null }", "{ R1: null, S1: null }").replace("{ upper: hi, lower: lo }", "{ R1: hi, S1: lo }")


def test_a_coded_key_labelled_as_itself_is_not_added_the_chart_would_name_it_line():
    assert "R1: { type: 'value', label: 'R1' }" in CODED
    assert legend.readings(CODED) == [] and legend.mend(CODED) is None


def test_CONTROL_a_coded_key_with_a_label_of_its_own_or_a_word_key_is_added():
    own = CODED.replace("label: 'R1'", "label: 'R1 level'").replace("label: 'S1'", "label: 'S1 level'")
    assert legend.readings(own) == ["R1", "S1"]
    words = LEVELS.replace("label: 'Prior high'", "label: 'upper'").replace("label: 'Prior low'", "label: 'lower'")
    assert legend.readings(words) == KEYS                  # the chart names these "Upper" and "Lower"


def test_the_coded_key_rule_is_the_charts_own():
    js = (ROOT / "app" / "src" / "components" / "chart" / "engine" / "jsLane" / "scriptDrawings.js").read_text(encoding="utf-8")
    line = next(x for x in js.splitlines() if x.startswith("const coded = "))
    found = re.findall(r"/(\^.*?\$)/\.test", line)
    assert found == list(legend.CODED_KEY), "door_legend_reading.CODED_KEY must equal scriptDrawings.js::coded"


# ── 3. no name twice ─────────────────────────────────────────────────────────────────────────────────────────────────
def test_a_reading_named_as_another_output_is_not_added():
    twice = LEVELS.replace("    lower: { type: 'value', label: 'Prior low' },\n",
                           "    lower: { type: 'value', label: 'Prior low' },\n"
                           "    zone: { type: 'fill', label: 'prior high', between: ['upper', 'lower'] },\n")
    assert legend.readings(twice) == [] and legend.mend(twice) is None
    control = twice.replace("label: 'prior high', between", "label: 'Prior range', between")
    assert legend.readings(control) == KEYS
