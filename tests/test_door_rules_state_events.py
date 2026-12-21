"""(2026-12-11) The 1,200-idea eval's set-A class #7, "state machines, counters and events" (21 FAIL items), as four
rules (and class #12, two more) in the block every lane reads (`door_build_rules.RULES`): every state has a way out (a later stage falls back,
a newer level replaces a held one, all N regimes reachable, both sides); a count is a running counter, never a
windowed sum, and counts events; a mark fires on a condition's first bar; named states are shown by name."""
import pytest

from api.services import door_build_rules as rules

LANES = ("formula", "js", "script")


@pytest.mark.parametrize("name,phrases", [
    ("STATE_EXIT_RULE", ("EVERY STATE HAS A WAY OUT", "a newer breakout or pivot of the same kind replaces the held one",
                         "a CYCLE, such as market stages 1 to 4", "move only FORWARD", "never falling back a stage",
                         "expires back to the start when N bars pass", "no state or level stays frozen",
                         "can reach all N", "never a two-state toggle", "BOTH sides")),
    ("COUNT_RULE", ("RUNNING COUNTER, NEVER A WINDOWED SUM", "var int n", "cum(event)", "never sum(cond, N)",
                    "counts each event's first bar", "over those N events, never over the last N bars")),
    ("ONSET_RULE", ("FIRST BAR IT BECOMES TRUE", "cond and not cond[1]", "ONE event",
                    "only when the member asks for it")),
    ("STATE_NAME_RULE", ("SHOWN BY NAME", "naming the new state on the bar it changes", "which colour is which state",
                         "alone never names a state", "only those do")),
    # (class #12, build every requested part)
    ("SIBLING_PARTS_RULE", ("EVERY PART ITS SIBLINGS HAVE", "adds S4's line AND its label", "own ratio AND z-score",
                            "applies EVERY change the member lists")),
    ("COMPARISON_OUTPUT_RULE", ("ITS OWN OUTPUT", "builds the comparison itself", "on the symbol the member named",
                                "Never draw only X and Y")),
    # (class #10, a statistic built as a snapshot or a proxy)
    ("ROLLING_STAT_RULE", ("COMPUTED ON THE CHART, NEVER READ AS A SNAPSHOT", "over a window SETTING",
                           "over the variance of the benchmark's returns over N", "never a multiplier capped at 100",
                           "on the first bar shown", "never from a market-wide series")),
])
def test_THE_RULE_reaches_every_lane(name, phrases):
    r = getattr(rules, name)
    assert all(p in r for p in phrases), [p for p in phrases if p not in r]
    assert all(r in rules.text(lane) for lane in LANES)


def test_THE_LANE_RULES_hand_a_part_only_a_later_lane_draws_on():
    """(class #9) the formula lane answers `unsupported` for a back-shifted line, a dropdown, alert text with the
    ticker or a strategy's trades (the hand-off to the script lanes); the JavaScript lane declines the two only Pine
    draws. Each rule is in its own lane's block only."""
    f, j = rules.FORMULA_HANDOFF_RULE, rules.JS_HANDOFF_RULE
    assert all(p in f for p in ("Answer `unsupported`", "plot offset = -N", "a list of named choices",
                                "never a number code", "A line shifted FORWARD is a bar offset"))
    assert all(p in j for p in ("decline naming it", "the Pine lane builds it", "int, float or bool"))
    assert f in rules.text("formula") and f not in rules.text("js") and f not in rules.text("script")
    assert j in rules.text("js") and j not in rules.text("formula") and j not in rules.text("script")


def test_THE_RULE_a_trade_machine_never_falls_back_a_stage():
    """(2026-12-11, class-slice blind grade state_machine-004) the first wording said "a later stage can fall back to the
    one before it", and a trade machine's Extended fell back to Triggered where forward-only was asked"""
    assert "can fall back" not in rules.STATE_EXIT_RULE


def test_the_onset_rule_leaves_a_one_day_event_to_every_bar_that_does_it():
    """(2026-12-20, P5635n capability-N041: 'days that trade over 9 million shares' marked on the first day of each run in
    both arms, the bar-event rule reached and outranked) the onset rule says itself that it is for a state that lasts"""
    from api.services import door_build_rules as rules
    assert "a state that lasts" in rules.ONSET_RULE and "trades over 9 million shares" in rules.ONSET_RULE
    assert "back-to-back days included" in rules.ONSET_RULE
