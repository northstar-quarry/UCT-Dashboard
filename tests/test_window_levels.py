"""A level taken from a stretch of time is drawn from where that stretch ends: the rule the JavaScript writer reads for it, and the
contract's own example, which used to begin the lines with the range."""
import re
from pathlib import Path

import pytest

from api.services import door_build_rules as r

CONTRACT = Path(__file__).resolve().parents[1] / "api" / "data" / "script_lane_contract.md"


@pytest.mark.parametrize("ask", ["an opening range with both levels", "both levels of a lunch hour", "premarket high as a line", "box from 10:00 to 11:15",
                                 "range of the first 15 minutes", "overnight low", "the London session range"])
def test_a_window_of_time_brings_the_rule(ask):
    assert r.WINDOW_LEVEL_RULE in r.js_gated_text(ask)


@pytest.mark.parametrize("ask", ["a 20 day average in blue", "an rsi with two levels", "last year's high as a line"])
def test_CONTROL_an_ask_with_no_window_does_not(ask):
    assert r.WINDOW_LEVEL_RULE not in r.js_gated_text(ask)


def test_it_is_the_javascript_lanes_and_no_other():
    assert r.WINDOW_LEVEL_RULE in r.text("js") and r.WINDOW_LEVEL_RULE not in r.text("script") and r.WINDOW_LEVEL_RULE not in r.text("formula")


def test_the_example_begins_its_lines_where_the_range_ends():
    program = re.search(r"indicator\(\{\s+name: 'Opening range'.*?```", CONTRACT.read_text(encoding="utf-8"), re.S).group(0)
    lines = re.findall(r"bar\.line\([^,]+, ([\w.]+),", program)
    assert lines == ["st.known", "st.known"]
    assert program.index("} else {") < program.index("st.known ??= bar.index") < program.index("bar.line(")
