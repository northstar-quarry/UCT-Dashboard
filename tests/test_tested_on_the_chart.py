"""Two rules the JavaScript writer reads only when the words call for them: a rate says how many cases it is of, and a test trades
the chart's own symbol and timeframe."""
import pytest

from api.services import door_build_rules as r


def _sent(rule, ask):
    return rule in r.js_gated_text(ask)


@pytest.mark.parametrize("ask", ["how often does a gap fill", "win rate of this setup", "show the last 10 trades", "average return after it"])
def test_a_rate_brings_the_rule_of_its_count(ask):
    assert _sent(r.CASES_COUNTED_RULE, ask)


@pytest.mark.parametrize("ask", ["backtest the 10 and 30 day cross on QQQ", "buy the breakout and sell after five days"])
def test_a_test_brings_the_rule_of_what_it_trades(ask):
    assert _sent(r.TESTED_ON_RULE, ask)


def test_CONTROL_a_plain_line_brings_neither():
    assert not any(_sent(rule, "a 20 day average in blue") for rule in (r.CASES_COUNTED_RULE, r.TESTED_ON_RULE))


def test_both_are_the_javascript_lanes_and_no_other():
    for rule in (r.CASES_COUNTED_RULE, r.TESTED_ON_RULE):
        assert rule in r.ONLY_IN["js"] and rule in r.text("js") and rule not in r.text("script") and rule not in r.text("formula")
