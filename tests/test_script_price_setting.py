"""(2026-12-30) A JavaScript program's price setting (`type: 'price'`, placed on the chart) on the server: null to the
program until it is set, the member's level after, for an alert as for a direct run."""
from __future__ import annotations

from api.services import alert_user_series as aus
from api.services import script_server_lane as lane

SOURCE = """indicator({ name: 'Placed', pane: 'price', inputs: { level: { type: 'price', label: 'Level' } },
  outputs: { away: { type: 'value' }, unset: { type: 'value' } },
  compute(bar) {
    const level = bar.input.level
    return { away: level === null ? null : bar.close - level, unset: level === null ? 1 : 0 }
  } })"""
BARS = [{"t": 20260105 + i, "o": 10.0, "h": 11.0, "l": 9.0, "c": 10.0 + i, "v": 100.0} for i in range(5)]
DEFINITION = {"inputs": [{"key": "level", "label": "Level", "type": "float", "step": 0.01, "pick": "price"}],
              "compute": {"kind": "script", "source": SOURCE}}


def _columns(inputs):
    return lane.run(SOURCE, BARS, inputs=inputs)["columns"]


def test_a_level_not_set_is_null_to_the_program():
    got = _columns({})
    assert list(got["unset"]) == [1, 1, 1, 1, 1]
    assert not any(v is not None and v == v for v in got["away"])


def test_a_level_set_is_the_members():
    got = _columns({"level": 11.5})
    assert list(got["away"]) == [-1.5, -0.5, 0.5, 1.5, 2.5]
    assert list(got["unset"]) == [0, 0, 0, 0, 0]


def test_an_alert_hands_the_level_over_and_leaves_an_unset_one_out():
    assert aus.script_inputs_for(DEFINITION, {"level": 11.5}) == {"level": 11.5}
    assert aus.script_inputs_for(DEFINITION, {}) == {}
    assert aus.script_inputs_for(DEFINITION, {"level": "high"}) == {}
