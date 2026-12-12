"""THE FORMULA CALL'S TIME BOX (2026-12-12): a first formula call with no answer after `DOOR_FORMULA_BOX_S` seconds is
stopped and the script lane builds the request with the rest of the turn, so a runaway call no longer ends in nothing."""
from __future__ import annotations

import time

import pytest

from api.services import definition_conversation as dc
from api.services import script_conversation as sc
from api.services import script_js_conversation as sjs
from tests.test_door_sweep_final2_classes_dec3 import BAD_BO, BO_WORDS, CHART, GOOD_BO, provider  # noqa: F401 -- fixture
from tests.test_p2_truth_server import conv, emits, empty_view  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name

DAILY = {"sym": "AAPL", "tf": "D"}
ASK = "plot the deepest drop from a peak close to a later close so far this year"
SCRIPT = {"ok": True, "turn": "script", "disposition": "answer", "reply": "A script.", "script": {"source": "x"}}
TIMED_OUT = {"ok": False, "gate": dc.TIMEOUT_GATE, "reason": dc.TOOK_TOO_LONG}


@pytest.fixture
def lanes(monkeypatch):
    order = []
    monkeypatch.setenv(dc.FORMULA_BOX_ENV, "30")
    monkeypatch.setattr(sc, "lane_open", lambda accepts, admin: True)
    monkeypatch.setattr(sjs, "accepts_js", lambda accepts: "js" in accepts)
    monkeypatch.setattr(sc, "script_turn", lambda *a, **k: order.append("pine") or dict(SCRIPT))
    monkeypatch.setattr(sjs, "js_turn", lambda *a, **k: order.append("js") or dict(SCRIPT))
    token, last = dc._TURN_DEADLINE.set(time.monotonic() + 90), dc._TURN_LAST_CALL_S.set(0.0)
    yield order
    dc._TURN_LAST_CALL_S.reset(last)
    dc._TURN_DEADLINE.reset(token)


def cut_at_the_box(monkeypatch, order, longest=0.0):
    """A formula turn whose one call goes through `door_create` and is cut there by whatever cap is in force."""
    caps = []

    def once(_shared, **_request):
        caps.append(dc._CALL_CAP_S.get())
        dc._CALL_CAP_FIRED.set(caps[-1] is not None)
        raise TimeoutError("cut")
    monkeypatch.setattr(dc, "_door_create_once", once)

    def formula():
        order.append("formula")
        dc.note_call_seconds(longest)
        try:
            dc.door_create(object(), model="m", max_tokens=10, system=[], tools=[{"name": "t", "input_schema": {}}],
                           tool_choice={"type": "tool", "name": "t"}, messages=[{"role": "user", "content": "x"}])
        except TimeoutError:
            return dict(TIMED_OUT)
    return formula, caps


def route(formula, message=ASK, accepts=("script", "js"), trace=None):
    return dc._with_script_lane(formula, message, user_id="u1", view=empty_view(0), authoring=None, snippets=None,
                                chart=DAILY, cap_usd=1.0, calls=[], trace={} if trace is None else trace, admin=True,
                                accepts=list(accepts), script_refusal=None, cancelled=None)


def test_a_call_cut_at_the_box_hands_the_turn_to_the_javascript_lane(monkeypatch, lanes):
    formula, caps = cut_at_the_box(monkeypatch, lanes, longest=33.0)      # (1.5 x 33 s more would not "fit")
    trace = {}
    assert route(formula, trace=trace)["ok"] and lanes == ["formula", "js"] and caps == [30.0]
    assert trace["formula_boxed"] == 30.0 and trace["handed_off"] is True


def test_pine_asked_for_by_name_is_handed_to_pine(monkeypatch, lanes):
    formula, _ = cut_at_the_box(monkeypatch, lanes)
    monkeypatch.setattr(sc, "wants_script", lambda words: False)          # (the formula lane was tried first)
    monkeypatch.setattr(dc, "asks_for_pine", lambda words: True)
    assert route(formula)["ok"] and lanes == ["formula", "pine"]


def test_off_by_default_the_timeout_stands(monkeypatch, lanes):
    monkeypatch.delenv(dc.FORMULA_BOX_ENV)
    formula, caps = cut_at_the_box(monkeypatch, lanes)
    assert route(formula)["gate"] == dc.TIMEOUT_GATE and lanes == ["formula"] and caps == [None]


def test_a_turns_own_timeout_is_not_handed_on(monkeypatch, lanes):
    def formula():
        lanes.append("formula")
        dc._CALL_CAP_FIRED.set(False)
        return dict(TIMED_OUT)
    assert route(formula)["gate"] == dc.TIMEOUT_GATE and lanes == ["formula"]


def test_a_formula_that_answers_in_time_is_untouched(monkeypatch, lanes):
    built = {"ok": True, "turn": "patch", "disposition": "change", "reply": "Built."}
    assert route(lambda: lanes.append("formula") or dict(built))["turn"] == "patch" and lanes == ["formula"]


@pytest.mark.parametrize("message, accepts", [
    ("as a simple formula only, no script: " + ASK, ("script", "js")), (ASK, ("script",)),
    ("plot my win rate over my last 20 trades", ("script", "js"))])
def test_no_box_where_only_the_formula_lane_answers(monkeypatch, lanes, message, accepts):
    formula, caps = cut_at_the_box(monkeypatch, lanes)
    route(formula, message, accepts)
    assert caps == [None]


def test_no_box_when_too_little_is_left_for_a_script(monkeypatch, lanes):
    token = dc._TURN_DEADLINE.set(time.monotonic() + 70)                  # 70 - 30 leaves under a script's room
    formula, caps = cut_at_the_box(monkeypatch, lanes)
    route(formula)
    dc._TURN_DEADLINE.reset(token)
    assert caps == [None]


def test_only_the_first_call_is_boxed_and_the_next_turn_starts_clean(monkeypatch, lanes):
    caps = []

    def once(_shared, **_request):
        caps.append(dc._CALL_CAP_S.get())
        return type("M", (), {"content": [type("B", (), {"type": "tool_use", "name": "t", "input": {}, "id": "1"})()],
                              "stop_reason": "tool_use", "usage": None})()
    monkeypatch.setattr(dc, "_door_create_once", once)
    ask = dict(model="m", max_tokens=10, system=[], tools=[{"name": "t", "input_schema": {}}],
               tool_choice={"type": "tool", "name": "t"}, messages=[{"role": "user", "content": "x"}])

    def formula():
        dc.door_create(object(), **ask)
        dc.door_create(object(), **ask)                                    # its repair
        return {"ok": True, "turn": "patch", "disposition": "change", "reply": "Built."}
    route(formula)
    assert caps == [30.0, None] and dc._FORMULA_BOX.get() is None


@pytest.mark.parametrize("value", ["", "0", "5", "90", "soon"])
def test_the_switch_reads_only_a_sane_number(monkeypatch, lanes, value):
    monkeypatch.setenv(dc.FORMULA_BOX_ENV, value)
    assert dc.formula_box_s() is None


# -- a refused answer is repaired when its repair's measured length fits (`refused_repair_fits`)
@pytest.mark.parametrize("left, longest, fits", [
    (55.0, 37.0, True), (46.0, 35.0, True), (38.0, 54.0, True),      # refused unrepaired in the canary with this much left
    (32.0, 54.0, False), (22.0, 5.0, False), (24.0, 5.0, True)])
def test_a_repair_is_expected_to_take_at_most_its_measured_length(left, longest, fits):
    deadline, last = dc._TURN_DEADLINE.set(time.monotonic() + left), dc._TURN_LAST_CALL_S.set(longest)
    try:
        assert dc.refused_repair_fits() is fits
        if left > 30:
            assert not dc.another_call_fits()                        # a hint and a hand-off keep the 1.5 x rule
    finally:
        dc._TURN_LAST_CALL_S.reset(last)
        dc._TURN_DEADLINE.reset(deadline)


def test_a_refused_formula_is_repaired_where_the_long_rule_said_no(conv, clean_env, provider, monkeypatch):
    monkeypatch.setattr(conv, "another_call_fits", lambda: False)     # (a 37 s first call with 55 s of the turn left)
    client = provider([emits(BAD_BO), emits(GOOD_BO)])
    r = conv.converse(BO_WORDS, user_id="u1", view=empty_view(0), chart=CHART)
    assert r["ok"] is True and len(client.calls) == 2, (r.get("gate"), r.get("reason"))


def test_a_refused_javascript_program_is_repaired_where_the_long_rule_said_no(monkeypatch):
    import inspect
    src = inspect.getsource(sjs.js_turn)
    at = src.index('trace["js"]["no_room_for_repair"]')
    assert "refused_repair_fits()" in src[at - 400:at] and "another_call_fits()" not in src[at - 400:at]
