"""2026-12-08 maint1 (8): a formula refused by the series-reference budget hands the ask to the script lanes."""
from api.services import definition_conversation as dc


def test_a_series_budget_refusal_hands_off_to_the_script_lanes():
    assert dc.ok_with_lookback_limit({"ok": False, "gate": "budget:series"}, {}, "trend template") is True


def test_a_series_budget_repair_seen_in_the_trace_hands_off_too():
    res = {"ok": True, "turn": "noop", "disposition": "unsupported", "reply": "no"}
    assert dc.ok_with_lookback_limit(res, {"refusals": [{"gate": "budget:series"}]}, "x") is True


def test_the_reply_names_the_series_limit_not_the_lookback():
    out = dc.without_lookback_limit({"ok": False, "gate": "budget:series"})
    assert "separate series" in out["reply"]


def test_control_another_gate_is_not_handed_off():
    assert dc.ok_with_lookback_limit({"ok": False, "gate": "budget:nodes"}, {}, "x") is False
    assert dc.ok_with_lookback_limit({"ok": False, "gate": "budget:lookback"}, {}, "x") is True
