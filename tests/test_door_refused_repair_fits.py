"""A REFUSED ANSWER IS REPAIRED WHEN ITS REPAIR REALLY FITS (2026-12-12, canary: volatility_regime-004, session_seasonal-004,
state_machine-007). The door expected a repair to take 1.5 x the first call, so after a 37 s call the member was refused
with 55 s of the turn left; such repairs take 4-26 s."""
from __future__ import annotations

import time

import pytest

from api.services import definition_conversation as dc
from api.services import door_self_verify as dsv
from api.services import script_js_conversation as sjs
from tests.test_door_append_only import door, js_writes  # noqa: F401 -- fixture by name
from tests.test_door_sweep_final2_classes_dec3 import BAD_BO, BO_WORDS, CHART, GOOD_BO, provider  # noqa: F401 -- fixture
from tests.test_p2_truth_server import conv, emits, empty_view  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name
from tests.test_script_conversation import lane  # noqa: F401 -- fixture by name


@pytest.mark.parametrize("left, longest, fits", [
    (55.0, 37.0, True), (46.0, 35.0, True), (38.0, 54.0, True),      # the canary's refusals, with this much left
    (22.0, 54.0, False), (22.0, 5.0, False), (24.0, 5.0, True)])     # a JavaScript repair: 15 s, and the last 8 s kept
def test_a_repair_is_expected_to_take_at_most_its_measured_length(left, longest, fits):
    deadline, last = dc._TURN_DEADLINE.set(time.monotonic() + left), dc._TURN_LAST_CALL_S.set(longest)
    try:
        assert dc.refused_repair_fits("js_repair") is fits           # whatever the first call took
    finally:
        dc._TURN_LAST_CALL_S.reset(last)
        dc._TURN_DEADLINE.reset(deadline)


def test_a_refused_formula_is_repaired_where_the_long_rule_said_no(conv, clean_env, provider, monkeypatch):
    monkeypatch.setattr(conv, "another_call_fits", lambda *_, **__: False)     # (a 37 s first call with 55 s of the turn left)
    client = provider([emits(BAD_BO), emits(GOOD_BO)])
    r = conv.converse(BO_WORDS, user_id="u1", view=empty_view(0), chart=CHART)
    assert r["ok"] is True and len(client.calls) == 2, (r.get("gate"), r.get("reason"))


def js_call(monkeypatch):
    from api.services import definition_concierge
    from api.services.catalyst import cost_guard
    monkeypatch.setattr(cost_guard, "may_member_spend", lambda d: True)
    monkeypatch.setattr(cost_guard, "record", lambda *a, **k: 0.001)
    monkeypatch.setattr(definition_concierge, "spend_for", lambda u, d: 0.0)
    monkeypatch.setattr(definition_concierge, "_record_spend", lambda *a, **k: None)
    monkeypatch.setattr(dc, "another_call_fits", lambda *_, **__: False)
    trace = {}
    r = sjs.js_turn("plot zones", user_id="u1", chart=CHART, cap_usd=3.0, calls=[], revision=0,
                    contract_id="uct.authoring.patch/1", trace=trace)
    return r, trace["js"]


def test_a_refused_javascript_program_is_repaired_where_the_long_rule_said_no(door, monkeypatch):
    client = door(js_writes("var x = 1"), js_writes())
    r, _ = js_call(monkeypatch)
    assert r["ok"] is True and len(client.calls) == 2, r.get("gate")


def test_CONTROL_no_repair_is_started_that_cannot_end_in_the_turn(door, monkeypatch):
    client = door(js_writes("var x = 1"), js_writes())
    monkeypatch.setattr(dc, "refused_repair_fits", lambda *_, **__: False)
    monkeypatch.setattr(dc, "last_repair_fits", lambda: False)
    r, js = js_call(monkeypatch)
    assert r["ok"] is False and r["gate"] == sjs.SHAPE_GATE and len(client.calls) == 1 and js["no_room_for_repair"] is True


def test_a_refused_program_with_no_build_in_hand_is_repaired_under_its_median(door, monkeypatch):
    client = door(js_writes("var x = 1"), js_writes())
    monkeypatch.setattr(dc, "refused_repair_fits", lambda *_, **__: False)
    monkeypatch.setattr(dc, "last_repair_fits", lambda: True)
    r, js = js_call(monkeypatch)
    assert r["ok"] is True and len(client.calls) == 2 and "no_room_for_repair" not in js


@pytest.mark.parametrize("ours, gate", [(True, "internal:timeout"), (False, "model:transport")])
def test_a_call_our_own_clock_cut_is_said_as_time_never_as_unavailable(door, monkeypatch, ours, gate):
    """Picture R08/3 and the typed table: "The UCT Agent is briefly unavailable" when the turn had run out."""
    import anthropic
    import httpx

    def cut(_messages):
        dc._TURN_BOUND_CALL.set(ours)
        raise anthropic.APITimeoutError(request=httpx.Request("POST", "https://x"))
    door(js_writes())
    monkeypatch.setattr(sjs, "_call_model", cut)
    r, _ = js_call(monkeypatch)
    dc._TURN_BOUND_CALL.set(False)
    assert r["gate"] == gate and ("ran out of time" in r["reason"]) is ours


def _browser(monkeypatch, *codes):
    """The check's own run: one verdict per call to the model (a finding's code, or None for a clean run)."""
    seen = []

    def run(envelope, *a, **k):
        key = str(envelope)
        if key not in seen:
            seen.append(key)
        code = codes[min(seen.index(key), len(codes) - 1)]
        return dsv.Verdict(ran=True, findings=[dsv.Finding(code, "plot:invalid", "the chart refuses to draw it")] if code else [])
    monkeypatch.setattr(dsv, "verify_formula", run)


@pytest.mark.parametrize("code, room, calls", [
    ("chart-refuses", True, 2),          # the browser would refuse it: repaired although a hint's repair no longer fits
    ("chart-refuses", False, 1),         # CONTROL: no room for any repair
    ("flat", True, 1)])                  # CONTROL: a build that does draw keeps the hint's budget
def test_a_build_the_browser_refuses_is_repaired_past_the_hints_budget(conv, clean_env, provider, monkeypatch, code, room, calls):
    _browser(monkeypatch, code, None)
    monkeypatch.setattr(conv, "another_call_fits", lambda *_, **__: False)
    monkeypatch.setattr(conv, "refused_repair_fits", lambda *_, **__: room)
    client = provider([emits(GOOD_BO), emits({**GOOD_BO, "reply": "Built again, so that the chart draws it."})])
    r = conv.converse(BO_WORDS, user_id="u1", view=empty_view(0), chart=CHART)
    assert r["ok"] is True and len(client.calls) == calls, (r.get("gate"), r.get("reason"))
