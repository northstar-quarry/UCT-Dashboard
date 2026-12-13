"""WHEN TIME WAS LEFT, THE MEMBER HEARS THE REAL REASON (2026-12-12, volatility_regime-004 and session_seasonal-004): a script
was written and the door's checks turned it down, and the member read "I ran out of time" with 22 s of the turn left."""
from __future__ import annotations

import pytest

from api.services import definition_conversation as dc
from api.services import script_conversation as sc
from api.services import script_js_conversation as sjs
from tests.test_door_formula_time_box import TIMED_OUT, cut_at_the_box, lanes, route  # noqa: F401 -- fixture by name


@pytest.fixture(autouse=True)
def _formula_first_routing(monkeypatch):
    """(2026-12-12) these pin the formula-first routing, kept as the rollback (`DOOR_ONE_LANE=off`); the default one
    JavaScript lane is pinned in `tests/test_door_one_js_lane.py`."""
    monkeypatch.setenv("DOOR_ONE_LANE", "off")


DECLINED = {"ok": True, "turn": "noop", "disposition": "unsupported", "reply": "A formula cannot hold that."}
BUILT = {"ok": True, "turn": "patch", "disposition": "change", "reply": "Built."}


def refuse(monkeypatch, js=sjs.SHAPE_GATE, pine=sc.SHAPE_GATE, why="the checker's own words"):
    monkeypatch.setattr(sjs, "js_turn", lambda *a, **k: {"ok": False, "gate": js, "reason": why})
    monkeypatch.setattr(sc, "script_turn", lambda *a, **k: {"ok": False, "gate": pine, "reason": why})


@pytest.mark.parametrize("room", [True, False])
def test_a_refused_script_is_said_under_its_own_gate(monkeypatch, lanes, room):  # noqa: F811
    refuse(monkeypatch)
    calls = iter([True, room] + [room] * 9)
    monkeypatch.setattr(dc, "another_call_fits", lambda *_, **__: next(calls))
    r = route(lambda: dict(DECLINED))
    assert r["ok"] is False and r["reason"] == dc.SCRIPT_REFUSED_REPLY
    assert r["gate"] == (sc.SHAPE_GATE if room else sjs.SHAPE_GATE)


def test_after_a_boxed_formula_call_too(monkeypatch, lanes):  # noqa: F811
    refuse(monkeypatch)
    formula, _ = cut_at_the_box(monkeypatch, lanes, longest=30.0, left=22.0)
    r = route(formula)
    assert r["gate"] == sjs.SHAPE_GATE and r["reason"] == dc.SCRIPT_REFUSED_REPLY


def test_the_lanes_own_first_person_reason_is_kept(monkeypatch, lanes):  # noqa: F811
    refuse(monkeypatch, why="I could not read that series here.")
    assert route(lambda: dict(DECLINED))["reason"] == "I could not read that series here."


def test_CONTROL_a_call_the_clock_cut_is_still_a_timeout(monkeypatch, lanes):  # noqa: F811
    refuse(monkeypatch, js=dc.TIMEOUT_GATE, why=dc.TOOK_TOO_LONG)
    r = route(lambda: dict(DECLINED))
    assert r["gate"] == dc.TIMEOUT_GATE and r["reason"] == dc.TOOK_TOO_LONG


def test_CONTROL_no_script_tried_keeps_the_no_time_sentence(monkeypatch, lanes):  # noqa: F811
    monkeypatch.setattr(dc, "another_call_fits", lambda: False)
    assert route(lambda: dict(DECLINED))["reply"] == dc.NO_ROOM_FOR_SCRIPT_REPLY and lanes == []


def test_CONTROL_a_spent_cap_or_a_decline_is_not_a_refused_script():
    for gate in ("cost:user", sjs.DECLINED_GATE, sc.DECLINED_GATE, "model:unavailable", "model:transport"):
        assert dc.script_refused({"ok": False, "gate": gate, "reason": "x"}) is None
    assert dc.script_refused(None, dict(BUILT)) is None
