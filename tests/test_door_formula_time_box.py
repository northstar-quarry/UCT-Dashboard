"""THE FORMULA CALL'S TIME BOX (2026-12-12): a first formula call with no answer after `DOOR_FORMULA_BOX_S` seconds is
stopped and the script lane builds the request with the rest of the turn, so a runaway call no longer ends in nothing."""
from __future__ import annotations

import time

import pytest

from api.services import definition_conversation as dc
from api.services import script_conversation as sc
from api.services import script_js_conversation as sjs
from tests.test_door_append_only import door, js_writes  # noqa: F401 -- fixture by name
from tests.test_p2_truth_server import empty_view
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name
from tests.test_script_conversation import lane  # noqa: F401 -- fixture by name


@pytest.fixture(autouse=True)
def _formula_first_routing(monkeypatch):
    """(2026-12-12) these pin the formula-first routing, kept as the rollback (`DOOR_ONE_LANE=off`); the default one
    JavaScript lane is pinned in `tests/test_door_one_js_lane.py`."""
    monkeypatch.setenv("DOOR_ONE_LANE", "off")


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


def cut_at_the_box(monkeypatch, order, longest=0.0, left=None):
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
            if left is not None:                      # (no wall clock is waited on: the turn is that much older now)
                dc._TURN_DEADLINE.set(time.monotonic() + left)
            return dict(TIMED_OUT)
    return formula, caps


def route(formula, message=ASK, accepts=("script", "js"), trace=None):
    return dc._with_script_lane(formula, message, user_id="u1", view=empty_view(0), authoring=None, snippets=None,
                                chart=DAILY, cap_usd=1.0, calls=[], trace={} if trace is None else trace, admin=True,
                                accepts=list(accepts), script_refusal=None, cancelled=None)


def test_a_call_cut_at_the_box_hands_the_turn_to_the_javascript_lane(monkeypatch, lanes):
    formula, caps = cut_at_the_box(monkeypatch, lanes, longest=33.0, left=24.0)      # a second under a script's share
    trace = {}
    assert route(formula, trace=trace)["ok"] and lanes == ["formula", "js"] and caps == [30.0]
    assert trace["formula_boxed"] == 30.0 and trace["handed_off"] is True


def test_pine_asked_for_by_name_is_handed_to_pine(monkeypatch, lanes):
    formula, _ = cut_at_the_box(monkeypatch, lanes)
    monkeypatch.setattr(sc, "wants_script", lambda words: False)          # (the formula lane was tried first)
    monkeypatch.setattr(dc, "asks_for_pine", lambda words: True)
    assert route(formula)["ok"] and lanes == ["formula", "pine"]


def test_it_is_30_seconds_unless_set(monkeypatch, lanes):
    monkeypatch.delenv(dc.FORMULA_BOX_ENV)
    assert dc.formula_box_s() == 30.0


def test_switched_off_the_timeout_stands(monkeypatch, lanes):
    monkeypatch.setenv(dc.FORMULA_BOX_ENV, "0")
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
    token = dc._TURN_DEADLINE.set(time.monotonic() + 38)                  # under 15 s of formula and a script's median
    formula, caps = cut_at_the_box(monkeypatch, lanes)
    route(formula)
    dc._TURN_DEADLINE.reset(token)
    assert caps == [None]


def test_the_box_is_shortened_to_leave_the_script_its_median(monkeypatch, lanes):
    token = dc._TURN_DEADLINE.set(time.monotonic() + 50)                  # 50 - 8 kept - 17 for the script
    formula, caps = cut_at_the_box(monkeypatch, lanes)
    route(formula)
    dc._TURN_DEADLINE.reset(token)
    assert 24.0 < caps[0] <= 25.0 and lanes == ["formula", "js"]


@pytest.mark.parametrize("held, second", [(False, 30.0), (True, None)])
def test_a_later_formula_call_is_boxed_while_nothing_is_built_and_the_next_turn_starts_clean(monkeypatch, lanes, held, second):
    """(2026-12-12, pictures R07 and R10: 5 of 15 empty turns) a declined formula's second call ran 39 s and no script was
    started. With a build in hand the call is a better version of it, and keeps the turn."""
    caps = []
    monkeypatch.setattr(dc.kept_build, "held", lambda: held)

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
    assert caps == [30.0, second] and dc._FORMULA_BOX.get() is None


def test_a_second_formula_call_cut_at_its_box_hands_the_turn_on_too(monkeypatch, lanes):
    """The repair's cut answers with the gate it was repairing (`_converse_turn`), not with a timeout."""
    caps = []

    def once(_shared, **_request):
        caps.append(dc._CALL_CAP_S.get())
        dc._CALL_CAP_FIRED.set(len(caps) == 2)
        if len(caps) == 2:
            raise TimeoutError("cut")
        return type("M", (), {"content": [type("B", (), {"type": "tool_use", "name": "t", "input": {}, "id": "1"})()],
                              "stop_reason": "tool_use", "usage": None})()
    monkeypatch.setattr(dc, "_door_create_once", once)
    ask = dict(model="m", max_tokens=10, system=[], tools=[{"name": "t", "input_schema": {}}],
               tool_choice={"type": "tool", "name": "t"}, messages=[{"role": "user", "content": "x"}])

    def formula():
        lanes.append("formula")
        dc.door_create(object(), **ask)
        try:
            dc.door_create(object(), **ask)
        except TimeoutError:
            return {"ok": False, "gate": "envelope:false-limit", "reason": "That is not a limit here."}
    assert route(formula)["ok"] and lanes == ["formula", "js"] and caps == [30.0, 30.0]


@pytest.mark.parametrize("value", ["0", "5", "90", "soon"])
def test_the_switch_reads_only_a_sane_number(monkeypatch, lanes, value):
    monkeypatch.setenv(dc.FORMULA_BOX_ENV, value)
    assert dc.formula_box_s() is None


def test_THE_BOX_NEEDS_THE_REPAIR_RULE_a_boxed_turns_refused_program_is_repaired(door, monkeypatch):
    """(2026-12-12, event_memory-010: 2 of 3 boxed runs built nothing) after a 30 s cut the script's first program is turned
    down. Where a rule declines its repair, the box costs a build: the two ship together."""
    from api.services.catalyst import cost_guard
    from api.services import definition_concierge
    monkeypatch.setattr(cost_guard, "may_member_spend", lambda d: True)
    monkeypatch.setattr(cost_guard, "record", lambda *a, **k: 0.001)
    monkeypatch.setattr(definition_concierge, "spend_for", lambda u, d: 0.0)
    monkeypatch.setattr(definition_concierge, "_record_spend", lambda *a, **k: None)
    monkeypatch.delenv(dc.FORMULA_BOX_ENV, raising=False)                # on as it ships
    client = door(js_writes("var x = 1"), js_writes())
    order = []
    formula, caps = cut_at_the_box(monkeypatch, order, longest=30.0, left=30.0)
    cut = dc._door_create_once

    def once(shared, **request):
        return client.messages.create(**request) if caps else cut(shared, **request)
    monkeypatch.setattr(dc, "_door_create_once", once)
    token, last = dc._TURN_DEADLINE.set(time.monotonic() + 90), dc._TURN_LAST_CALL_S.set(0.0)
    try:
        r = route(formula)
        assert not dc.call_fits("js", "js")                              # (a stricter rule would have said no)
    finally:
        dc._TURN_LAST_CALL_S.reset(last)
        dc._TURN_DEADLINE.reset(token)
    assert order == ["formula"] and caps == [30.0] and len(client.calls) == 2
    assert r["ok"] is True and r.get("script"), (r.get("gate"), r.get("reason"))
