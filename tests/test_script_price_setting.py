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


# (2026-12-30) the alert form sends the settings of the chart it is set on: the alert fires on the price placed there

CLOSES = [100.0, 101.0, 103.0, 106.0, 104.0, 99.0, 98.0, 105.0, 107.0, 102.0]
WALK = [{"t": 20260105 + i, "o": c, "h": c + 1, "l": c - 1, "c": c, "v": 1000.0} for i, c in enumerate(CLOSES)]
PLAN = """indicator({ name: 'Plan', pane: 'price', inputs: { entry: { type: 'price', label: 'Entry' } }, outputs: { gap: {} },
  compute(bar) {
    const entry = bar.input.entry, before = bar.past('close')
    if (entry !== null && before !== null && (before < entry) !== (bar.close < entry)) bar.alert('crossed ' + entry.toFixed(2))
    return { gap: entry === null ? null : bar.close - entry }
  } })"""


def _fired(params, target):
    """The bars an alert armed with ``params`` fires on, walked one closed bar at a time as the closed lane is."""
    import json

    from api.services import indicator_alert_evaluator as ev
    def_id, user = "u_c0c0c0c0c0d1", "price-user"
    definition = {"compute": {"kind": "script", "source": PLAN}, "plots": [{"key": "gap", "style": "line"}],
                  "inputs": [{"key": "entry", "label": "Entry", "type": "float", "step": 0.01, "pick": "price"}]}
    fns = aus._admit_script_definition({"def_id": def_id}, def_id, definition, WALK, {})[0]
    for address, fn in fns:
        aus.USER_FUNCS[aus.scoped_key(user, address)] = fn
    condition, level = ("above", 0.5) if target == aus.ALERT_CALLS_KEY else ("cross_above", 0.0)
    alert = {"id": 1, "user_id": user, "sym": "TEST", "tf": "D", "indicator": f"{def_id}.{target}", "condition": condition,
             "threshold": level, "params_json": json.dumps(params) if params else None}
    try:
        out = [ev._evaluate_one_closed(alert, WALK[:i], now_epoch=4102444800.0)[1:] for i in range(2, len(WALK) + 1)]
        return [at for triggered, at in out if triggered], aus.alert_calls_message(alert, WALK[:4], 3) if params else None
    finally:
        aus.forget(user)


def test_an_alert_fires_on_the_price_placed_on_the_chart():
    # 105: closed above on bar 3, back below on 4, above on 7, below on 9 (bar 7 closes AT 105, which is not below it)
    assert _fired({"entry": 105.0}, aus.ALERT_CALLS_KEY) == ([3, 4, 7, 9], "crossed 105.00")
    assert _fired({"entry": 102.0}, "gap")[0] == [2, 7]


def test_without_the_price_it_never_fires():
    # what every alert on a placed price was until the form sent it
    assert _fired(None, aus.ALERT_CALLS_KEY)[0] == []
    assert _fired(None, "gap")[0] == []
