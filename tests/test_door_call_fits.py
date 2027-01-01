"""WHETHER A FURTHER CALL FITS IS JUDGED BY WHAT THAT CALL TAKES (2026-12-12): one table of measured times (`CALL_SECONDS`), never
1.5 x the call before it. And a script turned down for good leaves its reason, as codes only."""
from __future__ import annotations

import logging
import time

import pytest

from api.services import definition_conversation as dc
from api.services import door_repair_log, kept_build
from tests.test_ai_edit_script_indicators import lane  # noqa: F401 -- fixture by name
from tests.test_door_sweep_final2_classes_dec3 import BO_WORDS, GOOD_BO
from tests.test_p2_truth_server import conv, emits, empty_view, model  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name


@pytest.fixture(autouse=True)
def _formula_first_routing(monkeypatch):
    """(2026-12-12) these pin the formula-first routing, kept as the rollback (`DOOR_ONE_LANE=off`); the default one
    JavaScript lane is pinned in `tests/test_door_one_js_lane.py`."""
    monkeypatch.setenv("DOOR_ONE_LANE", "off")


@pytest.fixture
def turn():
    tokens = []

    def at(left, picture=False, held=False):
        tokens.append((dc._TURN_DEADLINE, dc._TURN_DEADLINE.set(time.monotonic() + left)))
        tokens.append((dc._PICTURE_TURN, dc._PICTURE_TURN.set(picture)))
        tokens.append((kept_build._BOX, kept_build._BOX.set({"kept": ({"ok": True}, "js")} if held else {})))
    yield at
    for var, token in reversed(tokens):
        var.reset(token)


def test_the_table_covers_every_kind_and_a_percentile_is_never_under_its_median():
    assert set(dc.CALL_SECONDS) == {"formula", "formula_repair", "js", "js_repair", "pine", "pine_repair", "compare", "review"}
    assert all(0 < p50 <= p75 < dc.TURN_CEILING_S for rows in dc.CALL_SECONDS.values() for p50, p75 in rows)


def test_a_picture_turns_declined_formula_still_gets_its_script(turn):
    """R07 and R10: 50 s left after two formula calls, 39 s the longer. 1.5 x 39 s refused every script; its median is 38 s."""
    turn(50, picture=True)
    assert dc.another_call_fits()
    turn(44, picture=True)
    assert not dc.another_call_fits()                                       # 38 s and the last 8 s kept do not fit


def test_with_a_build_in_hand_a_further_call_must_be_likely_to_end(turn):
    turn(30)
    assert dc.another_call_fits()
    turn(30, held=True)
    assert not dc.another_call_fits() and dc.another_call_fits("formula_repair")


def test_a_formula_the_compare_scores_low_is_rebuilt_with_the_time_it_takes(turn, monkeypatch):
    """Picture R16, 3 of 3 runs: 59-61 s left at the compare and 55-58 s at the rebuild, which then took 28 s."""
    monkeypatch.setattr(__import__("api.services.picture_parts", fromlist=["x"]), "SIMPLE", False)   # the older steps (`DOOR_PICTURE_SIMPLE=0`)
    formula = {"ok": True, "disposition": "change", "reply": "Built."}
    script = {"ok": True, "turn": "js", "script": {"source": "x"}}
    for left in (61, 55):
        turn(left, picture=True, held=True)
        out = dc.formula_picture_check(dict(formula), lambda _built: {"score": 32}, lambda: dict(script), trace={})
        assert out.get("script"), left
    turn(40, picture=True, held=True)                                        # CONTROL: no even chance of ending
    assert not dc.formula_picture_check(dict(formula), lambda _built: {"score": 32}, lambda: dict(script), trace={}).get("script")


def test_calls_made_one_after_the_other_are_added(turn):
    turn(34, held=True)
    assert dc.another_call_fits("js") and not dc.another_call_fits("compare", "js")


def test_a_build_our_checks_refused_is_not_one_in_hand(monkeypatch):
    token = kept_build._BOX.set({})
    try:
        kept_build.hold(lambda: {"ok": False, "gate": "model:js-shape"}, "js", None)
        assert kept_build.held() is False
        kept_build.hold(lambda: {"ok": True}, "js", None)
        assert kept_build.held() is True
        monkeypatch.setenv(kept_build.SWITCH, "0")
        assert kept_build.held() is False                                   # switched off: nothing would be answered with it
    finally:
        kept_build._BOX.reset(token)


# -- after a refused script (pictures N02 x3, R07a x2, R14a, N09: the Pine call started then was cut all 7 times)
@pytest.mark.parametrize("left, picture, fits", [(21, False, True), (19, False, False), (25, True, True), (23, True, False)])
def test_a_refused_scripts_last_repair_has_its_own_floor(turn, left, picture, fits):
    turn(left, picture=picture)
    assert not dc.refused_repair_fits("js_repair") and dc.last_repair_fits() is fits


def test_a_last_repair_is_never_started_over_a_build_in_hand(turn):
    turn(60, held=True)
    assert dc.last_repair_fits() is False


@pytest.mark.parametrize("gate, left, fits", [
    ("model:js-shape", 22, False),         # refused, and no whole script's time left: no second lane
    ("model:js-shape", 60, True),          # CONTROL: refused early, so there is time for another
    ("unsupported:js-declined", 22, True)])   # CONTROL: it DECLINED: Pine may know how, in its own time
def test_no_late_pine_call_after_a_refused_script(turn, gate, left, fits):
    turn(left)
    assert dc.pine_after_js_fits({"ok": False, "gate": gate}) is fits


@pytest.mark.parametrize("room, pine", [(False, 0), (True, 1)])
def test_the_turn_asks_before_it_hands_a_refused_script_to_pine(conv, clean_env, model, lane, monkeypatch, room, pine):  # noqa: F811
    from tests import test_door_pine_decline_to_js as t
    asked = []
    monkeypatch.setattr(dc, "pine_after_js_fits", lambda written: asked.append(written["gate"]) or room)
    client = model([emits({**GOOD_BO, "disposition": "unsupported", "ops": [], "reply": "A formula cannot do this."}),
                    t.js_writes("var x = 1"), t.js_writes("var x = 1"), t.pine_declines(), t.pine_declines()])
    conv.converse(BO_WORDS, user_id="u1", view=empty_view(0), chart=t.AAPL, admin=True, accepts=t.ACCEPTS_JS)
    assert asked == ["model:js-shape"] and t.tools_called(client).count("emit_script") == pine, t.tools_called(client)


# -- why a script was turned down for good
def test_a_refusal_is_kept_as_codes_and_no_text(caplog):
    trace = {"shape": "data lists SECRET_NAME, which is not a UCT data read; use only the listed ids", "round": 1,
             "verify_repaired": ["plots-sparse", "Not A Code"], "false_limit": True, "named_read": "member words here"}
    with caplog.at_level(logging.INFO):
        door_repair_log.refused("js", "model:js-shape", trace)
    assert trace["refused"] == {"gate": "model:js-shape", "code": "unknown-data",
                                "checks": ["false_limit", "named_read", "verify_repaired:plots-sparse"]}
    said = caplog.text + str(trace["refused"])
    assert "SECRET_NAME" not in said and "member words" not in said


@pytest.mark.parametrize("problem, code", [(None, "none"), ("", "none"), ("a new sentence", "other"),
                                           ("the program never calls indicator({...})", "no-indicator-call")])
def test_every_problem_has_a_code(problem, code):
    assert door_repair_log.problem_code(problem) == code


def test_a_refusal_note_never_breaks_a_turn():
    door_repair_log.refused("js", "model:js-shape", None)
    door_repair_log.refused("js", "model:js-shape", object())


def test_both_script_lanes_leave_the_reason(monkeypatch):
    import inspect
    from api.services import script_conversation as sc
    from api.services import script_js_conversation as sjs
    assert 'door_repair_log.refused("script", SHAPE_GATE' in inspect.getsource(sc.script_turn)
    assert 'door_repair_log.refused("js", SHAPE_GATE' in inspect.getsource(sjs.js_turn)
