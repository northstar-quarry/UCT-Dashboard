"""(2026-12-20, set m M037 / M035: 142 grade notes) a state the legend shows as a number ('Phase 1') is a lint finding, with
the contract's own repair: `names` on that output."""
from api.services import door_lints as dl

PHASE = ("indicator({ name: 'Trail', pane: 'price', inputs: {}, outputs: {\n"
         "  stop: { type: 'step', label: 'Stop', color: '#fdd835' },\n"
         "  phase: { type: 'value', label: 'Phase', legend: true, decimals: 0 },\n"
         "}, compute(bar) { return { stop: bar.low, phase: 1 } } })")


def test_a_phase_the_legend_prints_as_a_number_is_a_finding_with_the_names_repair():
    assert dl.unnamed_states("js", PHASE) == ["Phase"]
    got = [x for x in dl.lints("js", PHASE, "show which phase the stop is in") if x.code == "state-as-number"]
    assert len(got) == 1 and "'Phase'" in got[0].sentence and got[0].repair == dl.REPAIRS["state-as-number"]
    assert "names" in got[0].repair


def test_CONTROLS_named_hidden_numeric_and_other_lanes_say_nothing():
    named = PHASE.replace("decimals: 0 }", "decimals: 0, names: { 1: 'Initial', 2: 'Breakeven' } }")
    assert dl.unnamed_states("js", named) == []
    hidden = PHASE.replace(", legend: true", "")                       # not shown in the legend
    assert dl.unnamed_states("js", hidden) == []
    assert dl.unnamed_states("js", PHASE.replace("'Phase'", "'Trend cycle'")) == []   # a number that is a number
    assert dl.unnamed_states("js", PHASE.replace("'Phase'", "'Cycle length'")) == []
    assert dl.unnamed_states("pine", PHASE) == [] and dl.unnamed_states("js", None) == []


def test_a_line_or_step_labelled_as_a_stage_counts_and_its_key_names_it_without_a_label():
    src = "indicator({ outputs: { stage: { type: 'step' }, ma: { type: 'line', label: 'SMA 50' } } })"
    assert dl.unnamed_states("js", src) == ["stage"]


def test_an_output_with_another_nested_object_is_still_read():
    """a body with nested braces (a colour map, a names map) is read whole, so the names check is what decides"""
    src = PHASE.replace("decimals: 0 }", "decimals: 0, colors: { up: '#0f0' } }")
    assert dl.unnamed_states("js", src) == ["Phase"]
