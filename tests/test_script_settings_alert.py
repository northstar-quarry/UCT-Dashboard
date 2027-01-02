"""⭐⭐ (2027-01-01) A setting only the member's script holds (``meta.scriptSettings``, ``engine/scriptSettings.js``) is applied
by the chart, which reads the script again. The alert lane holds the formulas at the script's own value, so an alert armed on
a chart that changed one is withheld by name, never computed at the author's value.
"""
from __future__ import annotations

import pytest

from api.services import alert_user_series as aus

CLOSE = {"type": "series", "name": "close"}
ROWS = [
    {"key": "weekly", "type": "bool", "default": False, "label": "Read the week"},
    {"key": "tone", "type": "enum", "default": "Green", "options": ["Green", "Red"], "label": "Line colour"},
    {"key": "steps", "type": "int", "default": 5, "label": "Signal length"},
]


def _fn(name, held=None):
    d = {"inputs": [], "plots": [{"key": "p"}],
         "compute": {"kind": "ast", "ast": {"type": "call", "name": "sma", "args": [CLOSE, {"type": "num", "value": 3}]}}}
    if held is not None:
        d["meta"] = {"scriptSettings": held}
    return aus._make_value_fn(name, "p", d)


BARS = [{"t": 20200101 + i, "o": 100.0 + i, "h": 101.0 + i, "l": 99.0 + i, "c": 100.0 + i, "v": 1000} for i in range(40)]
HELD = {"script": "0" * 64, "settings": ROWS}


@pytest.mark.parametrize("params,start", [
    ({"weekly": True}, "Read the week is changed on this chart, and an alert can only watch this indicator with it at off"),
    ({"tone": "Red"}, "Line colour is changed on this chart, and an alert can only watch this indicator with it at Green"),
    ({"steps": 8}, "Signal length is changed on this chart, and an alert can only watch this indicator with it at 5"),
])
def test_an_alert_on_a_changed_one_is_withheld_by_name(params, start):
    why = _fn("u_ss1", HELD).withheld(BARS, params)
    assert why is not None and why.startswith(start)


def test_at_the_scripts_own_values_it_computes():
    fn = _fn("u_ss2", HELD)
    assert fn.withheld(BARS, {}) is None
    assert fn.withheld(BARS, {"weekly": False, "tone": "Green", "steps": 5}) is None


@pytest.mark.parametrize("held", [None, {}, {"script": "0" * 64, "settings": "x"}, {"settings": [None, {"key": 3, "default": 1}, {"key": "steps"}]}])
def test_CONTROL_a_document_that_names_none_ignores_the_key(held):
    assert _fn("u_ss3", held).withheld(BARS, {"steps": 8}) is None
