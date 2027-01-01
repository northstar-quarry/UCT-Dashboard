"""The strategy brief is DERIVED from the engine's own files, and a gate refusal is read by name (2026-11-26, step 2).

Coordinator's ruling 1, step 2: the assistant writes `strategy()` scripts held to the broker rules UCT has PINNED, and a
request needing an unpinned rule is refused naming the rule. The brief the script turn reads lists the order calls the
engine runs and the broker behaviours confirmed / not confirmed, each READ from the engine (never restated), so a pin
landing moves the brief with no edit. No paid calls.
"""
from __future__ import annotations

import json
import re

import pytest

from api.services import strategy_authoring as sa


def test_the_rules_and_pins_are_read_from_the_engines_own_files():
    rules, pins = sa.broker_rules(), sa.pinned_rules()
    src = open(sa.BROKER_RULES_JS, encoding="utf-8").read().split("export const BROKER_RULES", 1)[1]
    assert set(rules) == set(re.findall(r"'(B-[A-Z0-9-]+)'\s*:\s*Object\.freeze", src))     # every rule, none dropped
    assert pins == set(json.load(open(sa.PINS_RESOLVED, encoding="utf-8"))["rules"])        # the broker's own ledger
    # the ledger names no stranger: a broker rule, or a PRESENTATION rule the same file declares (MK-LOOK, the trade
    # markers' look, pinned in the ledger since ad84d68f7a; the strategy brief is about broker rules only)
    whole = open(sa.BROKER_RULES_JS, encoding="utf-8").read()
    consts = dict(re.findall(r"export const ([A-Z_]+) = '([A-Z][A-Z0-9-]+)'", whole))
    block = whole.split("export const PRESENTATION_RULES", 1)[1].split("\n})", 1)[0]
    presentation = {lit or consts[name] for lit, name in
                    re.findall(r"(?:'([A-Z][A-Z0-9-]+)'|\[([A-Z_]+)\])\s*:\s*Object\.freeze", block)}
    assert presentation and not presentation & set(rules)
    assert pins <= set(rules) | presentation
    assert pins


#: the ledger pins every broker rule today (engine 158): one is taken out where a test is about a rule that is not
UNCONFIRMED = "B-EXIT-QTY"


@pytest.fixture
def one_unconfirmed(monkeypatch):
    pins = sa.pinned_rules() - {UNCONFIRMED}
    assert UNCONFIRMED in sa.broker_rules()
    monkeypatch.setattr(sa, "pinned_rules", lambda: frozenset(pins))


def test_with_every_rule_confirmed_no_simulation_is_offered():
    """(2027-01-01) the heading stood over an empty list, and its rule still sent "stats on the chart" to an indicator"""
    if set(sa.broker_rules()) - sa.pinned_rules():
        pytest.skip("a broker rule is unconfirmed again")
    brief = sa.strategy_brief()
    assert "NOT yet confirmed" not in brief and sa.SIMULATION_FALLBACK not in brief


def test_the_results_on_the_chart_are_the_strategys_own():
    brief = sa.strategy_brief()
    assert sa.STATS_IN_THE_STRATEGY in brief
    for must in ("plot(strategy.equity", "strategy.closedtrades", "strategy.max_drawdown_percent", "never from an account kept"):
        assert must in sa.STATS_IN_THE_STRATEGY, must
    assert "stats on the chart" not in sa.SIMULATION_FALLBACK


def test_the_brief_puts_every_rule_on_its_own_side(one_unconfirmed):
    brief = sa.strategy_brief()
    may, may_not = brief.split("NOT yet confirmed", 1)
    for rid in sa.broker_rules():
        line = f"  - {rid}: "
        if rid in sa.pinned_rules():
            assert line in may and line not in may_not, rid
        else:
            assert line in may_not and line not in may, rid
    for call in sa.order_calls():
        assert call in brief
    assert "strategy.entry" in sa.order_calls() and "strategy.exit" in sa.order_calls()


def test_a_pin_landing_moves_the_brief_with_no_edit(one_unconfirmed, monkeypatch):
    rid = UNCONFIRMED
    before = sa.strategy_brief()
    assert f"  - {rid}: " in before.split("NOT yet confirmed", 1)[1]
    pins = sa.pinned_rules()
    monkeypatch.setattr(sa, "pinned_rules", lambda: frozenset(pins | {rid}))
    after = sa.strategy_brief()
    assert f"  - {rid}: " in after and "NOT yet confirmed" not in after


@pytest.mark.parametrize("errors,expect", [
    (["strategy-wall run:runtime:strategy-unpinned:B-EXIT-QTY: the broker rule B-EXIT-QTY is not pinned"],
     ("run:runtime:strategy-unpinned:B-EXIT-QTY", "B-EXIT-QTY")),
    (["strategy-wall run:runtime:strategy-start: the backtest cannot start at the listing"], ("run:runtime:strategy-start", None)),
    (["line 3: `ta.foo` is not served"], None),
    ([], None), (None, None),
])
def test_a_gate_refusal_is_read_by_its_mark(errors, expect):
    assert sa.strategy_wall(errors) == expect


def test_the_member_is_told_the_rule_in_the_engines_words():
    rid = UNCONFIRMED
    said = sa.unpinned_reply(rid)
    assert rid in said and sa.broker_rules()[rid] in said
    assert "strategy tester" not in said and "can't backtest" not in said


# 2026-12-05: an unconfirmed broker rule is SIMULATED in an indicator, not declined
def test_a_strategy_needing_an_unconfirmed_rule_is_simulated_not_declined(one_unconfirmed):
    brief = sa.strategy_brief()
    after = brief.split("NOT yet confirmed", 1)[1]
    assert sa.SIMULATION_FALLBACK in after
    assert "answer `unsupported`" not in brief
    for must in ("`simulated-backtest`", "indicator(...)", "stop is taken first", "no commissions or slippage"):
        assert must in sa.SIMULATION_FALLBACK, must


def test_the_member_told_of_an_unconfirmed_rule_is_offered_the_simulation():
    rid = UNCONFIRMED
    said = sa.unpinned_reply(rid)
    assert rid in said and "simulated backtest" in said and "stats table" in said


def test_the_writer_knows_what_a_strategy_trades_with_is_a_setting_already():
    assert sa.PROPERTIES_ARE_SETTINGS in sa.strategy_brief()
