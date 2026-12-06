"""Coverage audit 2026-12-06, item 2: alerts on the JavaScript lane, with dynamic messages.

A JavaScript build ("alert me when the 10 crosses the 21") must store an alert whose closed-bar
evaluator fires on a frozen bar set EXACTLY where an independent oracle cross is, and a script that
calls ``bar.alert(message)`` must fire on those same bars carrying a message built from the bar.

Mutants (each proved red when written):
  * drop the JS output -> condition column (``_make_script_value_fn`` answers another plot): the cross
    bars move and test 1 is red;
  * drop the ``__alert`` target from ``_admit_script_definition``: test 2 cannot arm and is red.
"""
from __future__ import annotations

import math
from datetime import date, timedelta

import pytest

from api.services import alert_user_series as aus
from api.services import indicator_alert_evaluator as ev

pytest.importorskip("quickjs")

N = 160
CLOSES = [round(100 + 12 * math.sin(i / 9.0) + 3 * math.sin(i / 2.3) + i * 0.05, 4) for i in range(N)]
_DAYS = [date(2025, 1, 1) + timedelta(days=i) for i in range(N)]
BARS = [{"t": int(_DAYS[i].strftime("%Y%m%d")), "o": c - 0.3, "h": c + 1.0, "l": c - 1.0, "c": c, "v": 1000 + i}
        for i, c in enumerate(CLOSES)]
FAR_FUTURE = 4102444800.0          # every bar has closed
USER = "coverage-user"


def _ema(xs, n):
    """The chart's EMA: seeded by the first full SMA, then alpha = 2 / (n + 1)."""
    out, prev = [None] * len(xs), None
    for i in range(len(xs)):
        if i == n - 1:
            prev = sum(xs[:n]) / n
        elif i >= n:
            prev = (2 / (n + 1)) * xs[i] + (1 - 2 / (n + 1)) * prev
        out[i] = prev
    return out


def _oracle_crosses_above():
    f, s = _ema(CLOSES, 10), _ema(CLOSES, 21)
    return [i for i in range(1, N) if None not in (f[i], s[i], f[i - 1], s[i - 1])
            and f[i - 1] - s[i - 1] <= 0 < f[i] - s[i]]


CROSS_SRC = ("indicator({ outputs: { gap: {} }, compute(bar) { var f = bar.ta.ema('close', 10), "
             "s = bar.ta.ema('close', 21); return { gap: f === null || s === null ? null : f - s } } })")
MSG_SRC = ("indicator({ outputs: { gap: {} }, compute(bar) { var f = bar.set('f', bar.ta.ema('close', 10)), "
           "s = bar.set('s', bar.ta.ema('close', 21)); var pf = bar.past('f', 1), ps = bar.past('s', 1); "
           "if (f !== null && s !== null && pf !== null && ps !== null && pf - ps <= 0 && f - s > 0) "
           "bar.alert('10 EMA ' + f.toFixed(2) + ' crossed above 21 EMA ' + s.toFixed(2) + ' at ' + bar.close.toFixed(2)); "
           "return { gap: f === null || s === null ? null : f - s } } })")


def _arm(def_id, source):
    definition = {"compute": {"kind": "script", "source": source},
                  "plots": [{"key": "gap", "style": "line"}], "inputs": []}
    fns, _note = aus._admit_script_definition({"def_id": def_id}, def_id, definition, BARS, {})
    for address, fn in fns:
        aus.USER_FUNCS[aus.scoped_key(USER, address)] = fn
    return definition, dict(fns)


def _fires(alert):
    """Walk the frozen bars as the closed lane would see them, one more closed bar each cycle."""
    fired = []
    for i in range(2, N + 1):
        _v, triggered, at = ev._evaluate_one_closed(alert, BARS[:i], now_epoch=FAR_FUTURE)
        if triggered:
            fired.append(at)
    return fired


@pytest.fixture(autouse=True)
def _clean_registry():
    yield
    aus.forget(USER)


def test_a_js_cross_alert_fires_exactly_on_the_oracle_cross():
    oracle = _oracle_crosses_above()
    assert len(oracle) >= 2, oracle                      # the fixture really crosses, more than once
    def_id = "u_c0c0c0c0c0c1"
    _arm(def_id, CROSS_SRC)
    alert = {"id": 1, "user_id": USER, "sym": "TEST", "tf": "D", "indicator": f"{def_id}.gap",
             "condition": "cross_above", "threshold": 0.0}
    assert _fires(alert) == oracle


def test_a_js_bar_alert_fires_on_the_cross_with_a_dynamic_message():
    oracle = _oracle_crosses_above()
    def_id = "u_c0c0c0c0c0c2"
    definition, fns = _arm(def_id, MSG_SRC)
    address = f"{def_id}.{aus.ALERT_CALLS_KEY}"
    assert aus.runtime_offers_alert_calls(definition)
    assert address in fns, sorted(fns)
    alert = {"id": 2, "user_id": USER, "sym": "TEST", "tf": "D", "indicator": address,
             "condition": "above", "threshold": 0.5}
    fired = _fires(alert)
    assert fired == oracle
    f, s = _ema(CLOSES, 10), _ema(CLOSES, 21)
    for at in fired:
        said = aus.alert_calls_message(alert, BARS[:at + 1], at)
        assert said == f"10 EMA {f[at]:.2f} crossed above 21 EMA {s[at]:.2f} at {CLOSES[at]:.2f}", said


def test_a_js_script_without_bar_alert_offers_no_alert_calls_target():
    definition = {"compute": {"kind": "script", "source": CROSS_SRC.replace("indicator(", "// bar.alert(x)\nindicator(")}}
    assert not aus.runtime_offers_alert_calls(definition)
