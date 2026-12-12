"""WHETHER A FURTHER CALL FITS IS JUDGED BY WHAT THAT CALL TAKES (2026-12-12): one table of measured times (`CALL_SECONDS`), never
1.5 x the call before it. And a script turned down for good leaves its reason, as codes only."""
from __future__ import annotations

import logging
import time

import pytest

from api.services import definition_conversation as dc
from api.services import door_repair_log, kept_build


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
    assert set(dc.CALL_SECONDS) == {"formula", "formula_repair", "js", "js_repair", "pine", "pine_repair", "compare"}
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
