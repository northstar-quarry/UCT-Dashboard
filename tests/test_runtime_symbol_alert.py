"""An alert on a script drawn bar by bar whose SYMBOL setting was changed is withheld by name (`alert_user_series.runtime_setting_moved`): the server
lane reads the stored document, which declares no symbol setting, so it would compute the author's symbol while the chart draws the member's."""
import pytest

from api.services import alert_user_series as aus
from api.services import runtime_server_lane as rsl

SRC = ('//@version=5\nindicator("x")\nsym = input.symbol("NASDAQ:AAPL", "Benchmark")\nother = input.symbol(title = "Two", defval = \'NYSE:RDDT\')\n'
       'tf = input.timeframe("1D")\nplot(request.security(sym, tf, close))\n')
V4 = '//@version=4\nstudy("x")\nt1 = input(title="Ticker", type=input.symbol, defval="NASDAQ:QQQ")\nplot(security(t1, "D", close))\n'


def _defn(src):
    return {"compute": {"kind": "runtime", "source": src}}


@pytest.mark.parametrize("src,params", [
    (SRC, {"sym": "NASDAQ:MSFT"}), (SRC, {"other": "NYSE:GME"}), (SRC, {"sym": ""}), (V4, {"t1": "AMEX:SPY"}),
    (SRC.replace('"NASDAQ:AAPL"', "someText"), {"sym": "NASDAQ:AAPL"}),   # a default this cannot read: any value counts as moved
])
def test_a_moved_symbol_is_named(src, params):
    guard, why = aus.runtime_setting_moved(_defn(src), params)
    assert guard == aus.SYMBOL_SETTING_GUARD
    assert next(iter(params)) in why


@pytest.mark.parametrize("src,params", [
    (SRC, {}), (SRC, None), (SRC, {"sym": "NASDAQ:AAPL", "other": "NYSE:RDDT"}), (SRC, {"sym": " nasdaq:aapl "}), (SRC, {"length": 5}),
    (V4, {"t1": "NASDAQ:QQQ"}),
])
def test_at_the_authors_symbols_nothing_is_withheld(src, params):
    assert aus.runtime_setting_moved(_defn(src), params) is None


def test_a_moved_timeframe_keeps_its_own_name():
    assert aus.runtime_setting_moved(_defn(SRC), {"tf": "1W", "sym": "NASDAQ:MSFT"})[0] == aus.TIMEFRAME_SETTING_GUARD


def test_a_cycle_value_with_a_moved_symbol_is_withheld_before_any_run(monkeypatch):
    asked = []
    monkeypatch.setattr(rsl, "runtime_column_fn", lambda *a, **k: asked.append(a) or (lambda *x, **y: []))
    definition = _defn(SRC)
    fn = aus._make_runtime_value_fn({"id": "u_s", "definition": definition, "source": SRC}, "u_s", "value", definition)
    bars = [{"t": 20260105 + i, "o": 1, "h": 1, "l": 1, "c": 1, "v": 1} for i in range(3)]
    with pytest.raises(rsl.ServerLaneWithheld) as moved:
        fn.column(bars, {"sym": "NASDAQ:MSFT"}, tf="D", sym="SPY")
    assert moved.value.guard == aus.SYMBOL_SETTING_GUARD
    assert asked == []
