"""(2026-12-05) Defects the capability matrix value oracle found (uct-sweep-tools/capability-matrix, README Phase 0d).

* IM069: an equity written as ``accum(100, self * close / close[1], 750)`` is a ROLLING 750-bar product (the formula
  lane restarts a running value on every bar), while the reply said "starting at 100". The formula lane refuses a
  running value that compounds on a series, by the running-value gate the script lanes take over.
* IM070_t3: a JavaScript backtest filled at the signal close and re-entered on its exit bar. The JS lane is given
  THE simulation rule the Pine lane is (`strategy_authoring.SIMULATION_RULES`)."""
import json
import pathlib

import pytest

from api.services import definition_conversation as dconv
from api.services import script_js_conversation as sjs
from api.services import strategy_authoring

HERE = pathlib.Path(__file__).parent


def _s(name):
    return {"type": "series", "name": name}


def _off(n, x):
    return {"type": "offset", "value": n, "args": [x]}


def _op(name, *args):
    return {"type": "op", "name": name, "args": list(args)}


def _accum(seed, body, w):
    return {"type": "call", "name": "accum", "args": [{"type": "num", "value": seed}, body, {"type": "num", "value": w}]}


EQUITY = _accum(100, _op("*", _s("self"), _op("/", _s("close"), _off(1, _s("close")))), 750)
SMOOTH = _accum(0, _op("+", _op("*", _s("self"), {"type": "num", "value": 0.9}),
                        _op("*", _s("close"), {"type": "num", "value": 0.1})), 120)


def test_an_equity_compounded_on_a_series_is_refused_to_the_script_lane():
    with pytest.raises(dconv._Refused) as got:
        dconv._refuse_closed_running_values("outputs[0].tree", EQUITY)
    assert got.value.gate == dconv.RUNNING_VALUE_GATE
    assert dconv.RUNNING_VALUE_GATE in dconv.SCRIPT_LANE_GATES


def test_a_plain_number_gain_is_not_compounding():
    dconv._refuse_closed_running_values("outputs[0].tree", SMOOTH)
    assert not dconv._compounds_on_a_series(SMOOTH)


def test_the_js_lane_carries_the_one_simulation_rule():
    text = sjs.js_simulation_facts("backtest RSI(2) under 10 buy, exit above 70, show max drawdown")
    assert strategy_authoring.SIMULATION_RULES in text
    assert "NEXT bar's open" in text and "no new entry on the bar a trade exits" in text
    assert "blank (never infinity)" in text and "at 1.0" in text   # (Deepvue round 2, item 7)
    # (2026-12-06, IM070_t3) the exit signal fills at its close (the worked example's rule, the oracle's), the equity is
    # drawn, and max drawdown is defined
    assert "fills at that bar's close" in text and "DRAWN as a line" in text and "running peak" in text
    assert sjs.js_simulation_facts("plot a 20-day average of close") == ""
    assert strategy_authoring.SIMULATION_RULES in strategy_authoring.SIMULATION_FALLBACK


REF = json.loads((HERE.parent / "app/src/components/chart/supportLoop/assistantPineReference.json").read_text("utf-8"))
_REF_TEXT = json.dumps(REF)


def test_the_gaps_example_draws_a_gap_on_the_bar_that_makes_it():
    """(oracle finding 1) the loop began at j = 2: every gap appeared two bars late, one filled within two bars never."""
    assert "for j = 0 to lookback" in _REF_TEXT and "for j = 2 to lookback" not in _REF_TEXT


def test_the_volume_profile_example_loops_only_the_rows_a_bar_spans():
    """(oracle finding 3) 252 bars x 24 rows, every row of every bar, met the 200,000-step limit on AAPL daily."""
    assert "for r = rFrom to rTo" in _REF_TEXT
