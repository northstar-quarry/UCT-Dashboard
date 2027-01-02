"""(2027-01-02) What a writer is told about how far back a study counts, what an output is called, and how dark a shade is."""
import re
from pathlib import Path

import pytest

from api.services import door_build_rules as rules

CONTRACT = (Path(__file__).parents[1] / "api/data/script_lane_contract.md").read_text(encoding="utf-8")


def gate(rule):
    return next(re.compile(rx, re.I) for r, rx in rules.JS_GATES if r is rule)


@pytest.mark.parametrize("words,wanted", [
    ("backtest buying the 50 day reclaim", True),
    ("how often does a gap up fill the same day", True),
    ("average return by month over the last ten years", True),
    ("draw the 21 EMA in blue", False),
    ("shade the premarket", False),
])
def test_the_years_rule_is_told_for_studies_and_tests(words, wanted):
    assert bool(gate(rules.YEARS_RULE).search(words)) is wanted


def test_it_is_the_script_lanes_rule_only():
    assert rules.YEARS_RULE in rules.text("js") and rules.YEARS_RULE not in rules.text("script")


def test_an_output_is_named_for_what_it_is_and_never_by_its_place():
    assert "never 'Row 1', 'Line 2'" in CONTRACT
    assert "never restates a setting's number" not in CONTRACT


def test_a_shade_over_the_candles_is_pale():
    assert "`1c` to `26`" in CONTRACT and "`26` to `33`" not in CONTRACT
