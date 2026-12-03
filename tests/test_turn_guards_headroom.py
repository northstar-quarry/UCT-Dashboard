"""TURN-GUARDS HEADROOM (coordinator's ruling, 2026-12-02): two formulas written smaller, held to the SAME values.

`tests/test_turn_guards.py` sizes every formula on file against the caps. The 2026-12-02 sweep left two over the
headroom: the post-earnings ADR recipe (238 nodes as a stand-in, 266 as written) and the Ehlers Cyber Cycle's trigger
(18 levels deep). Both were written smaller and nothing they draw changed:

1. THE RECIPE dropped guards that were value-redundant: `!na(time) && !na(time[1]) &&` in front of each report-day
   test, and `!na(EV-FLS-D0) &&` in front of each session test. 177 nodes as a stand-in, 201 as written.
2. THE CYBER CYCLE (version 2) takes each bar-back of its smoothed midpoint on high and low themselves, and adds its
   last two terms as `a + (b - c)` where version 1 had `a + b - c` (one rounding apart). Depth 16 for the trigger.

Each is held here against the formula as it was (tests/fixtures/turn_guards_headroom_before.json), under the
evaluator's default semantics and under semantics 2 (where a comparison with an unknown operand is unknown, not
false). CONTROLS show that the comparison can tell a different formula apart.
"""
from __future__ import annotations

import json
import math
import pathlib

import pytest

from api.services import ast_interpret, call_expansions
from api.services import named_indicators as ni
from tests.test_door_sweep_patterns_dec2 import PEA_CASES, PEA_FIXTURE, _blank, _pea_bars
from tests.test_house_indicators_values import _walk
from tests.test_turn_guards import as_written, size_of

BEFORE = json.loads((pathlib.Path(__file__).parent / "fixtures" / "turn_guards_headroom_before.json")
                    .read_text(encoding="utf-8"))
SEMANTICS = {"default": None, "semantics 2": {"semantics": 2}}


def run(tree, bars, opts):
    return ast_interpret.interpret(call_expansions.expand_calls(tree), bars, opts=opts)


def pea_rows(bars):
    return [{k: b[k] for k in ("t", "o", "h", "l", "c", "v")} for b in bars]


def differences(a, b, rel):
    """The bars where the two differ: blank on one side only, or apart by more than `rel`."""
    out = []
    for i, (x, y) in enumerate(zip(a, b)):
        if _blank(x) or _blank(y):
            if _blank(x) != _blank(y):
                out.append(i)
        elif not math.isclose(float(x), float(y), rel_tol=rel, abs_tol=0.0 if rel == 0 else 1e-12):
            out.append(i)
    return out


# ═══ 1. the post-earnings ADR recipe ═════════════════════════════════════════

def test_the_recipe_is_smaller_than_it_was():
    before, after = BEFORE["post_earnings_adr"]["tree"], PEA_FIXTURE["tree"]
    assert size_of(before) == (238, 17) and size_of(after) == (177, 15)
    assert size_of(as_written(PEA_FIXTURE)) == (201, 15)
    # what was dropped is exactly the guards: no `!na(` is left in the recipe, and the stand-in text had 14 of them
    assert BEFORE["post_earnings_adr"]["standin_formula"].count("!na(") == 14
    assert "!na(" not in PEA_FIXTURE["standin_formula"]


@pytest.mark.parametrize("semantics", sorted(SEMANTICS))
@pytest.mark.parametrize("timed", [True, False])
@pytest.mark.parametrize("case", sorted(PEA_CASES))
def test_the_smaller_recipe_draws_exactly_what_the_guarded_one_did(case, timed, semantics):
    bars = pea_rows(_pea_bars(PEA_CASES[case], timed=timed))
    before = run(BEFORE["post_earnings_adr"]["tree"], bars, SEMANTICS[semantics])
    after = run(PEA_FIXTURE["tree"], bars, SEMANTICS[semantics])
    assert len(before) == len(after) == len(bars)
    assert differences(before, after, rel=0) == []                  # bar for bar, the same number or the same blank
    # and there are values to compare, except on untimed bars under semantics 2: there `time` is blank, a comparison
    # with it is unknown, and the recipe draws nothing, before as after
    assert sum(not _blank(v) for v in after) >= (0 if semantics == "semantics 2" and not timed else 9)


def test_control_the_recipe_comparison_tells_a_different_recipe_apart():
    """CONTROL: the same comparison, against the recipe with the during-the-session arm dropped (`open == 3`), is red."""
    text = json.dumps(PEA_FIXTURE["tree"])
    arm = '{"type": "op", "name": "==", "args": [{"type": "series", "name": "open"}, {"type": "num", "value": 3}]}'
    assert text.count(arm) >= 1
    wrong = json.loads(text.replace(arm, '{"type": "num", "value": 0}'))
    bars = pea_rows(_pea_bars(PEA_CASES["before the open, a weekday"]))
    assert differences(run(BEFORE["post_earnings_adr"]["tree"], bars, None), run(wrong, bars, None), rel=0)


# ═══ 2. the Ehlers Cyber Cycle, version 2 ════════════════════════════════════

ENTRY = next(e for e in ni.entries() if e["id"] == "ehlers_cyber_cycle")
V2 = {o["key"]: o for o in ENTRY["outputs"]}


def test_the_cyber_cycle_is_shallower_than_it_was():
    v1 = BEFORE["ehlers_cyber_cycle_v1"]
    assert max(v["version"] for v in ENTRY["versions"]) == 2 and set(v1) == set(V2) == {"cycle", "trigger"}
    assert [size_of(v1[k]["tree"])[1] for k in ("cycle", "trigger")] == [17, 18]
    assert [size_of(V2[k]["tree"])[1] for k in ("cycle", "trigger")] == [15, 16]
    assert V2["trigger"]["formula"] == V2["cycle"]["formula"] + "[1]"


@pytest.mark.parametrize("semantics", sorted(SEMANTICS))
@pytest.mark.parametrize("seed", [11, 29])
@pytest.mark.parametrize("key", ["cycle", "trigger"])
def test_the_shallower_cyber_cycle_draws_what_version_1_did(key, seed, semantics):
    bars = _walk(seed, n=620)
    before = run(BEFORE["ehlers_cyber_cycle_v1"][key]["tree"], bars, SEMANTICS[semantics])
    after = run(V2[key]["tree"], bars, SEMANTICS[semantics])
    assert len(before) == len(after) == len(bars)
    assert differences(before, after, rel=1e-9) == []               # one rounding apart, inside the value rail's 1e-9
    assert sum(not _blank(v) for v in after) > 200                  # the first 400 bars are its warm-up


def test_control_the_cyber_cycle_comparison_tells_a_different_cycle_apart():
    """CONTROL: version 2 with its 1.86 made 1.85 is red against version 1."""
    text = json.dumps(V2["cycle"]["tree"])
    assert text.count('"value": 1.86') == 1
    wrong = json.loads(text.replace('"value": 1.86', '"value": 1.85'))
    bars = _walk(11, n=620)
    assert differences(run(BEFORE["ehlers_cyber_cycle_v1"]["cycle"]["tree"], bars, None), run(wrong, bars, None),
                       rel=1e-9)
