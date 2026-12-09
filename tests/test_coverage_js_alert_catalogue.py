"""Coverage audit 2026-12-06, item 2 follow-up: the JavaScript alert target is OFFERED, in the lane's own words.

A JavaScript indicator whose source calls ``bar.alert(message)`` must appear in the member's alert catalogue
(``user_catalog``: the Indicator Alerts popover's list and the assistant's ``indicatorAlert.create`` catalog) as
``<def_id>.__alert``, labelled "the script's bar.alert() messages", an ``events`` output (armed with a trigger,
never a level). A script that never calls it is not offered the target.

Mutant (proved red when written): ``alert_calls_label`` answering the Pine words for every document turns
``test_a_js_script_with_bar_alert_is_offered_with_custom_message_wording`` red.
"""
from __future__ import annotations

import pytest

from api.services import alert_user_series as aus

pytest.importorskip("quickjs")

USER = "coverage-catalogue-user"
MSG_SRC = ("indicator({ outputs: { gap: {} }, compute(bar) { var g = bar.close - bar.open; "
           "if (g > 0) bar.alert('Up bar closed at ' + bar.close.toFixed(2)); return { gap: g } } })")
PLAIN_SRC = "indicator({ outputs: { gap: {} }, compute(bar) { return { gap: bar.close - bar.open } } })"


def _row(def_id, source, name):
    return {"def_id": def_id, "name": name, "version": 1,
            "definition": {"name": name, "compute": {"kind": "script", "source": source},
                           "plots": [{"key": "gap", "style": "line"}], "inputs": []}}


@pytest.fixture
def catalog(monkeypatch):
    from api.services import user_definitions
    rows = [_row("u_a1a1a1a1a1a1", MSG_SRC, "Up Bar Pinger"), _row("u_b2b2b2b2b2b2", PLAIN_SRC, "Plain Gap")]
    monkeypatch.setattr(user_definitions, "list_for_user", lambda user_id: rows)
    return {e["indicator"]: e for e in aus.user_catalog(USER)}


def test_a_js_script_with_bar_alert_is_offered_with_custom_message_wording(catalog):
    entry = catalog.get("u_a1a1a1a1a1a1")
    assert entry is not None, sorted(catalog)
    plots = {p["value"]: p for p in entry["plots"]}
    target = plots.get(f"u_a1a1a1a1a1a1.{aus.ALERT_CALLS_KEY}")
    assert target is not None, sorted(plots)
    assert target["label"].endswith(": the script's bar.alert() messages"), target["label"]
    assert "alert() calls" not in target["label"]
    assert target["output_type"] == "events"
    assert target["default_threshold"] is None


def test_a_js_script_without_bar_alert_is_not_offered_the_target(catalog):
    entry = catalog.get("u_b2b2b2b2b2b2")
    assert entry is not None, sorted(catalog)
    assert all(not p["value"].endswith(f".{aus.ALERT_CALLS_KEY}") for p in entry["plots"])


def test_the_pine_runtime_wording_is_unchanged():
    pine = {"name": "P", "compute": {"kind": "runtime", "source": "alert('x')"}, "plots": []}
    assert aus.alert_calls_label(pine, "u_c3c3c3c3c3c3").endswith(": the script's alert() calls")
