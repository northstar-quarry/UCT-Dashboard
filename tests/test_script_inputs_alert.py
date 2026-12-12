"""EVERY INPUT A PINE SCRIPT DECLARES IS A SETTING (2026-12-12): an alert is computed at the script's own values only.

An input the formulas folded (``meta.scriptInputs``, ``engine/settingForm.js``) is changed on the chart by rebuilding the formulas
from the script. This server has no such build, so an alert on a copy with one changed is withheld by name: computing it would
alert on the OLD value while the chart shows the new one.
"""
from __future__ import annotations

import pytest

from api.services import alert_user_series as aus
from tests.test_symbol_inputs_alert import _bars, _defn

META = {"scriptInputs": [{"key": "script_back", "name": "back", "type": "int", "label": "Bars back", "default": 5, "min": 1, "max": 50},
                         {"key": "script_src", "name": "src", "type": "enum", "label": "Source", "default": "close", "bare": True},
                         {"key": "script_wicks", "name": "wicks", "type": "bool", "label": "Use wicks", "default": True},
                         {"key": "script_up", "name": "up", "type": "color", "label": "Up colour", "default": "#00FF00"}]}


@pytest.mark.parametrize("params, says", [
    ({"script_back": 12}, "Bars back is set to 12"), ({"script_src": "hl2"}, "Source is set to hl2"), ({"script_wicks": False}, "Use wicks is set to False")])
def test_an_alert_on_a_changed_setting_is_withheld_by_name(params, says):
    why = aus._make_value_fn("u_si1", "p", _defn(META)).withheld(_bars(), params)
    assert why and why.startswith(says) and "script's own value" in why


@pytest.mark.parametrize("params", [{}, {"script_back": 5, "script_src": "close", "script_wicks": True}, {"script_back": 5.0}, {"script_back": None}, {"other": 9}, {"script_up": "#112233"}])
def test_CONTROL_at_the_scripts_own_values_the_alert_computes(params):
    assert aus._make_value_fn("u_si2", "p", _defn(META)).withheld(_bars(), params) is None


def test_CONTROL_a_document_without_the_record_is_as_before():
    assert aus._make_value_fn("u_si3", "p", _defn()).withheld(_bars(), {"script_back": 12}) is None
