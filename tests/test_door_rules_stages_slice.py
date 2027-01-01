"""(2026-12-11) Named states are stages (state_machine-028) and six classes from slice 9e23a7, each a rule in the block
every lane reads (`door_build_rules.RULES`): build the default then offer the other choice (relative_strength-007,
alerts-014), build every named part (relative_strength-009, lane_specific-016), each event in back-to-back periods
(multi_timeframe-022), "ever" as a running value and a clamped lookback (volume-012), a time window as a setting
(session_seasonal-003), and a value read at an earlier event (breadth-013)."""
import pytest

from api.services import door_build_rules as rules

LANES = ("formula", "js", "script")


@pytest.mark.parametrize("name,phrases", [
    ("NAMED_STATES_RULE", ("ITS STAGES, IN THE ORDER NAMED", "even without", "ONE value that holds the current stage",
                           "only from the one named before it", "Never test each named state on its own")),
    ("DEFAULT_FIRST_RULE", ("never a question", "the index is SPY", "Make the default a setting",
                            "offer the other choice in one sentence")),
    ("EVERY_PART_RULE", ("BUILT IN THIS TURN", "never build one part and offer another")),
    ("EACH_EVENT_RULE", ("EVERY OCCURRENCE", "back-to-back periods", "the higher timeframe's bar changed",
                         "`cond and not cond[1]`")),
    ("ALL_HISTORY_RULE", ("RUNNING VALUE", "never a fixed lookback", "clamped to the longest it allows",
                          "never built so that it refuses")),
    ("SESSION_SETTING_RULE", ("SETTING", "input.session", "never minutes or a session written into the code")),
    ("MARKET_HOURS_RULE", ("London 03:00 to 11:30", "inside BOTH windows", "never a third window typed in", "04:00 to 20:00",
                           "no futures or currency bars")),
    ("VALUE_AT_EVENT_RULE", ("EVERY series it reads has values", "occurrence k needs k+1",
                             "from when the signal can fire")),
])
def test_THE_RULE_reaches_every_lane(name, phrases):
    r = getattr(rules, name)
    assert all(p in r for p in phrases), [p for p in phrases if p not in r]
    assert all(r in rules.text(lane) for lane in LANES)


def test_THE_RULE_an_outcome_is_read_after_its_event():
    """(2026-12-11, slice stats_table-023: a hold rate of 100 on every bar, the touch bar's own close)"""
    r = rules.OUTCOME_AFTER_EVENT_RULE
    assert "AFTER the event" in r and "never on the event bar itself" in r and "cannot fail" in r


def test_THE_RULE_exits_and_failures_are_tested_before_resets():
    """(2026-12-11, gallery market-direction-ftd graded 42: a new low reset the rally low before the failure test)"""
    r = rules.STAGE_ORDER_RULE
    assert "TESTS EXITS AND FAILURES FIRST" in r and "the bar before" in r and "only THEN updates anchors" in r
    assert all(r in rules.text(lane) for lane in LANES)


def test_THE_RULES_stage_reentry_and_a_named_timeframe_for_another_symbol():
    """(2026-12-11, gallery market-direction-ftd graded 58: green again after red with no new rally start; "SPY daily
    bars" read at the chart's own timeframe under a reply that said daily)"""
    r = rules.STAGE_REENTRY_RULE
    assert "RETURNS TO ITS START STAGE" in r and "except through the stage the member named before it" in r
    t = rules.OTHER_SYMBOL_TF_RULE
    assert 'request.security(\"SPY\", \"D\"' in t and "never the chart's own timeframe" in t and "reply names" in t
    assert all(x in rules.text(lane) for lane in LANES for x in (r, t))
