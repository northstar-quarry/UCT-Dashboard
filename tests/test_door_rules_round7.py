"""(2026-12-10, blind grade class-d57c5d-h, mean 65.4) Five general rules, each lifting a class, in the block every lane
reads (`door_build_rules.RULES`): the swing extreme (zigzag drawing_set-002, vcp-contraction-boxes), the level grid
(drawing_set-020), the sequence addendum (state_machine-016, -028), the zone base (drawing_set-016) and the label above
the bar (drawing_set-019)."""
import pytest

from api.services import door_build_rules as rules

LANES = ("formula", "js", "script")


@pytest.mark.parametrize("name,phrases", [
    ("SWING_EXTREME_RULE", ("MOST EXTREME BAR", "until the opposite swing confirms", "MOVE the swing",
                            "LOWEST low before the next swing high")),
    ("LEVEL_GRID_RULE", ("LAST bar's price", "never a per-bar", "One setting holds the step", "plain words")),
    ("ZONE_BASE_RULE", ("BASE the move left from", "not the impulse candle's own wick", "cap of live zones")),
    ("LABEL_ABOVE_RULE", ("yloc.abovebar", "bar.high", "never centred on the high")),
])
def test_THE_RULE_reaches_every_lane(name, phrases):
    r = getattr(rules, name)
    assert all(p in r for p in phrases), [p for p in phrases if p not in r]
    assert all(r in rules.text(lane) for lane in LANES)


def test_THE_SEQUENCE_ADDENDUM_markers_reachable_exits_one_stage_a_bar_all_conditions():
    r = rules.SEQUENCE_RULE
    assert "gets its own marker" in r and "reachable only from the stages the member said" in r
    assert "one bar never passes two stages" in r and "ALL of its named conditions" in r
    assert all(r in rules.text(lane) for lane in LANES)
