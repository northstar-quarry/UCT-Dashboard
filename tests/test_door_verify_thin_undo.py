"""(2026-12-11) Three classes from slice 9e23a7 and the house gallery, each a general rule of the door's self-check or
its undo:

* THIN EVIDENCE SAYS NOTHING (gallery high-52w-proximity): a 252-bar lookback on the check's 260 daily bars left 8
  values, whose narrow range "found" the member's -15% level off-range, and the repair took the shaded band away.
* THE CHART'S OWN REFUSAL IS A FINDING (volume-012): "highest volume ever" as `ta.highest(volume, 5000)` is refused by
  the chart (`budget:lookback`) and drew nothing, under a reply that described three markers.
* A COUNTED UNDO IS AN UNDO (edit_followup-007): "Undo the last two changes" went to the writer ("there's no undo step
  here"); the door answers it with no call, as it does a plain "undo"."""
from __future__ import annotations

import pytest

from api.services import definition_conversation as dc
from api.services import door_self_verify as dsv
from api.services import door_verify_engine as dve
from tests.test_door_verify_every_lane import BARS, CHART, engine, prod_bundle, stub  # noqa: F401 -- fixtures


def _meta(level):
    return {"pane": "pane", "outputs": {"dd": {"type": "line", "label": "dd"},
                                        "lv#0": {"type": "hline", "label": "Levels", "price": level}}}


def test_THE_RULE_a_level_is_not_judged_on_a_warm_ups_tail():
    tail = [None] * 252 + [-3.0, -2.5, -1.0, -0.6, -2.0, -3.9, -1.5, -0.7]          # 8 values: the warm-up's tail
    assert dsv.check_levels(_meta(-15), {"dd": tail}, BARS) == []
    whole = [-(i % 40) * 0.1 for i in range(260)]                                  # CONTROL: a whole series, -3.9..0
    assert [f.code for f in dsv.check_levels(_meta(-15), {"dd": whole}, BARS)] == ["level-off-range"]


def test_THE_RULE_silence_is_not_counted_on_a_warm_ups_tail():
    meta = {"pane": "price", "outputs": {"m": {"type": "marker", "label": "m"}}}
    assert dsv.check_events(meta, {"m": [None] * 252 + [0] * 8}, dsv.Intent()) == []
    found = dsv.check_events(meta, {"m": [0] * 260}, dsv.Intent())                   # CONTROL: a whole series
    assert [f.code for f in found] == ["never-fires"]


def test_THE_FINDING_a_repairable_chart_refusal_is_a_finding_with_its_hint(stub):
    stub["answer"] = {"ok": False, "skip": "pine-refused", "guard": "budget:lookback",
                      "why": "its plot `HVE` needs 5000 bars of history behind every bar, and one plot may reach back "
                             "at most 4600 here"}
    v = dsv.verify_pine("//@version=5\nindicator('x')\nplot(close)\n", "highest volume ever", CHART)
    assert v.ran and [f.code for f in v.findings] == ["chart-refuses"] and "4600" in v.findings[0].sentence
    note = dsv.repair_note(v.facts, v.findings, lane="pine")
    assert "running value" in note and "clamped" in note
    stub["answer"] = {"ok": False, "skip": "pine-refused", "guard": "runtime:not-yet-graded", "why": "not graded"}
    w = dsv.verify_pine("//@version=5\nindicator('y')\nplot(open)\n", "plot", CHART)              # CONTROL: a gate
    assert not w.ran and w.skipped == "engine:pine-refused"


HVE = ('//@version=5\nindicator("Highest volume markers", overlay=true, max_bars_back=5000)\n'
       'eLen = input.int(5000, "Bars for ever", minval=100, maxval=5000)\nhe = ta.highest(volume, eLen)\n'
       'hve = not na(he) and volume >= he\n'
       'plotshape(hve, "HVE", shape.labeldown, location.abovebar, color.red, text="HVE")\n')
HVE_RUNNING = ('//@version=5\nindicator("Highest volume markers", overlay=true)\nvar float m = na\n'
               'hve = na(m) or volume >= m\nm := na(m) ? volume : math.max(m, volume)\n'
               'plotshape(hve, "HVE", shape.labeldown, location.abovebar, color.red, text="HVE")\n')


def test_IT_RUNS_the_real_bundle_names_the_charts_budget_refusal(engine):
    v = dsv.verify_pine(HVE, "highest volume ever", CHART, runtime_permitted=True)
    assert v.ran and [f.code for f in v.findings] == ["chart-refuses"], (v.skipped, v.findings)
    assert v.findings[0].key == "budget:lookback"
    ok = dsv.verify_pine(HVE_RUNNING, "highest volume ever", CHART, runtime_permitted=True)     # CONTROL: running
    assert "chart-refuses" not in [f.code for f in ok.findings]


@pytest.mark.parametrize("words,said", [
    ("Undo the last two changes", True), ("go back 3 steps", True), ("revert the last 2 edits", True),
    ("undo", True), ("undo the 5% and use 8% instead", False), ("change the two EMAs to SMAs", False),
])
def test_THE_RULE_a_counted_undo_is_an_undo(words, said):
    assert dc.undo_ask(words) is said


def test_CONTROL_dve_is_the_real_module():
    assert callable(dve.run)
