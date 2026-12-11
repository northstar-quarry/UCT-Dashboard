"""(2026-12-11) The 1,200-idea eval's set-A class #7, "state machines, counters and events" (21 FAIL items), as four
rules (and class #12, two more) in the block every lane reads (`door_build_rules.RULES`): every state has a way out (a later stage falls back,
a newer level replaces a held one, all N regimes reachable, both sides); a count is a running counter, never a
windowed sum, and counts events; a mark fires on a condition's first bar; named states are shown by name."""
import pytest

from api.services import door_build_rules as rules

LANES = ("formula", "js", "script")


@pytest.mark.parametrize("name,phrases", [
    ("STATE_EXIT_RULE", ("EVERY STATE HAS A WAY OUT", "a newer breakout or pivot of the same kind replaces the held one",
                         "a later stage can fall back to the one before it", "no state or level stays frozen",
                         "can reach all N", "never a two-state toggle", "BOTH sides")),
    ("COUNT_RULE", ("RUNNING COUNTER, NEVER A WINDOWED SUM", "var int n", "cum(event)", "never sum(cond, N)",
                    "counts each event's first bar", "over those N events, never over the last N bars")),
    ("ONSET_RULE", ("FIRST BAR IT BECOMES TRUE", "cond and not cond[1]", "ONE event",
                    "only when the member asks for it")),
    ("STATE_NAME_RULE", ("SHOWN BY NAME", "naming the new state on the bar it changes", "which colour is which state",
                         "alone never names a state")),
    # (class #12, build every requested part)
    ("SIBLING_PARTS_RULE", ("EVERY PART ITS SIBLINGS HAVE", "adds S4's line AND its label", "own ratio AND z-score",
                            "applies EVERY change the member lists")),
    ("COMPARISON_OUTPUT_RULE", ("ITS OWN OUTPUT", "builds the comparison itself", "on the symbol the member named",
                                "Never draw only X and Y")),
])
def test_THE_RULE_reaches_every_lane(name, phrases):
    r = getattr(rules, name)
    assert all(p in r for p in phrases), [p for p in phrases if p not in r]
    assert all(r in rules.text(lane) for lane in LANES)
