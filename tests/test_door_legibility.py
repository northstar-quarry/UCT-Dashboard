"""(2026-12-09, plan D4) A build that is right but hard to read gets one repair when the turn has room, and is never
said to be at fault. Read off the run's meta and columns, no pixels."""
import time

import pytest

from api.services import definition_conversation as dconv
from api.services import door_self_verify as sv

FACTS = {"bars": 260, "sym": "AAPL", "tf": "D"}


def line(color, label=None, hidden=False):
    return {"type": "line", "color": color, "label": label, "hidden": hidden}


def codes(found):
    return sorted(f.code for f in found)


def test_two_lines_in_nearly_the_same_colour_clash():
    meta = {"outputs": {"a": line("#2962ff", "Fast"), "b": line("#2a60fa", "Slow")}}
    found = sv.check_legibility(meta, {})
    assert codes(found) == ["look-same-colour"] and all(f.severity == "look" for f in found)


def test_CONTROL_distinct_colours_are_fine():
    meta = {"outputs": {"a": line("#2962ff"), "b": line("#ff9800"), "c": line("#26a69a")}}
    assert sv.check_legibility(meta, {}) == []


def test_a_line_that_vanishes_on_the_dark_chart():
    meta = {"outputs": {"a": line("#111111", "Hidden in plain sight")}}
    assert codes(sv.check_legibility(meta, {})) == ["look-invisible"]


def test_CONTROL_a_translucent_colour_is_a_fill_and_is_not_judged():
    meta = {"outputs": {"a": line("#11111120"), "b": line("#11111130")}}
    assert sv.check_legibility(meta, {}) == []


def test_too_many_lines_in_one_pane():
    meta = {"outputs": {f"l{i}": line(None) for i in range(sv.MAX_LINES_PER_PANE + 1)}}
    assert codes(sv.check_legibility(meta, {})) == ["look-crowded"]
    meta["outputs"]["l0"]["hidden"] = True
    assert sv.check_legibility(meta, {}) == [], "a hidden line is a setting, not clutter"


def test_markers_on_half_the_bars_are_clutter_but_a_real_event_is_not():
    busy = [1 if i % 2 else 0 for i in range(100)]
    rare = [1 if i % 20 == 0 else 0 for i in range(100)]
    meta = {"outputs": {"m": {"type": "marker", "label": "Up"}}}
    assert codes(sv.check_legibility(meta, {"m": busy})) == ["look-cluttered"]
    assert sv.check_legibility(meta, {"m": rare}) == []


def test_a_look_finding_never_makes_a_verdict_not_ok_nor_says_a_fault():
    v = sv.Verdict(ran=True, findings=[sv.Finding("look-same-colour", "b", "x and y share a colour", "look")],
                   facts={**FACTS, "lines": 2, "events": []})
    assert v.ok and v.wrong == []
    assert sv.off_line(v.facts, v.findings) is None
    assert sv.line_for(v).startswith("Checked on")
    note = sv.repair_note(v.facts, v.findings)
    assert "hard to read" in note and "does not do what was asked" not in note


def test_CONTROL_a_wrong_finding_still_says_the_fault():
    f = [sv.Finding("plots-empty", "a", "`A` has no value on any bar"),
         sv.Finding("look-same-colour", "b", "share a colour", "look")]
    assert sv.off_line(FACTS, f).startswith("UCT's check on")
    note = sv.repair_note(FACTS, f)
    assert "does not do what was asked" in note and "and it is hard to read" in note


def test_run_checks_adds_look_findings_only_when_a_repair_fits(monkeypatch):
    meta = {"pane": "own", "outputs": {"a": line("#2962ff"), "b": line("#2a60fa")}}
    cols = {"a": [float(i) for i in range(30)], "b": [float(i) * 2 for i in range(30)]}
    intent = sv.Intent(events=False, constant_ok=False)
    monkeypatch.setattr(sv, "look_repair_fits", lambda: True)
    assert "look-same-colour" in codes(sv.run_checks(meta, cols, [], intent))
    monkeypatch.setattr(sv, "look_repair_fits", lambda: False)
    assert "look-same-colour" not in codes(sv.run_checks(meta, cols, [], intent))
    monkeypatch.setattr(sv, "look_repair_fits", lambda: True)
    monkeypatch.setenv("DOOR_LEGIBILITY", "0")
    assert "look-same-colour" not in codes(sv.run_checks(meta, cols, [], intent))


def test_a_slow_turn_has_no_room_for_a_look_repair():
    t1 = dconv._TURN_DEADLINE.set(time.monotonic() + 30.0)       # 60 s of the 90 already spent
    t2 = dconv._TURN_LAST_CALL_S.set(40.0)
    try:
        assert sv.look_repair_fits() is False
    finally:
        dconv._TURN_LAST_CALL_S.reset(t2)
        dconv._TURN_DEADLINE.reset(t1)


def test_formula_lane_ships_a_look_only_build_with_no_fault_note(monkeypatch):
    look = sv.Verdict(ran=True, findings=[sv.Finding("look-cluttered", "m", "busy", "look")],
                      facts={**FACTS, "lines": 1, "events": []})
    monkeypatch.setattr(sv, "verify_formula", lambda *a, **k: look)
    with pytest.raises(dconv._Refused) as err:
        dconv.check_self_verify({"ops": []}, "x", {"sym": "AAPL", "tf": "D"}, None)
    assert err.value.soft.get("note") is None
    assert "hard to read" in err.value.detail
