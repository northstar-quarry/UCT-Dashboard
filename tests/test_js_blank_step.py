"""A JavaScript step line blank on every bar is found by the door's own check, as a line is (2026-12-12): a stop and an
event's level are drawn as steps, and the check never looked at one."""
import pytest

from api.services import door_self_verify as dsv


@pytest.mark.parametrize("kind, values, codes", [
    ("step", [None] * 60, ["plots-empty"]),
    ("step", [None] * 57 + [5.0] * 3, []),                     # an event's level: there for a few bars, by design
    ("step", [5.0] * 60, []),                                  # a stop that has not moved
    ("line", [None] * 60, ["plots-empty"]),                    # CONTROL: a line, as before
    ("line", [5.0] * 60, ["plots-flat"]),
])
def test_A_STEP_BLANK_ON_EVERY_BAR_is_found_and_an_events_short_level_is_not(kind, values, codes):
    meta = {"outputs": {"level": {"type": kind, "label": "Gap day low"}}}
    found = dsv.check_plots(meta, {"level": values}, dsv.intent_of("mark Drift after an earnings gap up"))
    assert [f.code for f in found] == codes
