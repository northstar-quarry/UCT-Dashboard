"""(2026-12-25, speed census) THE DOOR'S TURN, SAID AS IT GOES: `POST /api/user-definitions/converse/stream`.

The stream door runs the SAME turn as `/converse` (charged once, answered once) and says, as the turn goes, the stage the
server is in (`door_turn_events.STAGES`), the program the turn ships the moment it is final (`program_ready`, before the
reply check), then exactly the body `/converse` would have answered. `/converse` itself is unchanged, byte for byte.
DOOR_TURN_STREAM=off answers the stream door as `/converse` answers. Each rail has a CONTROL and the core ones a mutant.
"""
from __future__ import annotations

import json
import threading
from types import SimpleNamespace

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.encoders import jsonable_encoder
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient

from api.middleware.auth_middleware import get_current_user_with_plan
from api.routers import user_definitions as router_mod
from api.services import door_turn_events as ev

PLAIN = "/api/user-definitions/converse"
STREAM = "/api/user-definitions/converse/stream"
SOURCE = "indicator({ name: 'EMA', outputs: { e: { type: 'line' } }, compute(bar) { return { e: bar.close } } })"
SCRIPT = {"name": "EMA", "source": SOURCE, "data": [], "round": 0}
ANSWER = {"ok": True, "disposition": "answer", "turn": "js", "reply": "An EMA line on the candles. Café ✓",
          "script": SCRIPT, "envelope": {"contract": "uct.authoring.patch/1", "baseRevision": 0, "ops": [],
                                         "disposition": "answer", "reply": "An EMA line on the candles. Café ✓"},
          "usage": {"turn_s": 1.5, "cost_usd": 0.0123}, "not_understood": [], "unavailable": []}
BODY = {"message": "draw a 20 EMA", "view": {"contract": "uct.authoring.view/1", "revision": 0, "empty": True}}


@pytest.fixture
def turns(monkeypatch):
    """The turn behind both doors, scripted: what it says while it runs and what it answers. Counts its runs."""
    seen = {"runs": 0, "say": [], "answer": ANSWER, "raise": None}

    def fake(body, user):
        seen["runs"] += 1
        for kind, value in seen["say"]:
            ev.stage(value) if kind == "stage" else ev.program_ready(value)
        if seen["raise"] is not None:
            raise seen["raise"]
        return seen["answer"]
    monkeypatch.setattr(router_mod, "_converse_turn", fake)
    monkeypatch.delenv(ev.SWITCH, raising=False)
    return seen


@pytest.fixture
def http():
    app = FastAPI()
    app.include_router(router_mod.router)
    app.dependency_overrides[get_current_user_with_plan] = lambda: {"id": "u1", "role": "admin", "plan": "premium"}
    router_mod._propose_calls.clear()
    yield TestClient(app, raise_server_exceptions=False)
    router_mod._propose_calls.clear()


def events_of(resp):
    """The `data:` events of a server-sent stream, in order (comments are not events)."""
    assert resp.headers["content-type"].startswith("text/event-stream")
    out = []
    for block in resp.text.split("\n\n"):
        lines = [x for x in block.split("\n") if x.startswith("data: ")]
        if lines:
            assert len(lines) == 1
            out.append(json.loads(lines[0][6:]))
    return out


# ── the order of what is said ──────────────────────────────────────────────────────────────────────────────────────
def test_the_stream_says_each_stage_then_the_program_then_the_answer_and_ends(http, turns):
    turns["say"] = [("stage", ev.WRITING), ("stage", ev.TESTING), ("stage", ev.TESTING),   # a repeat is said once
                    ("stage", ev.FIXING), ("stage", ev.TESTING), ("ready", SCRIPT), ("stage", ev.CHECKING)]
    resp = http.post(STREAM, json=BODY)
    assert resp.status_code == 200 and resp.headers.get("x-accel-buffering") == "no"
    got = events_of(resp)
    assert [e["event"] if e["event"] != "stage" else e["stage"] for e in got] == [
        "writing", "testing", "fixing", "testing", "program_ready", "checking", "result"]
    ready = got[4]
    assert ready == {"event": "program_ready", "turn": "js", "script": SCRIPT}
    assert "reply" not in json.dumps(ready)                       # the program only, never the words
    assert got[-1]["body"] == json.loads(JSONResponse(jsonable_encoder(ANSWER)).body)
    assert resp.text.startswith(": open\n\n")


def test_a_stage_outside_the_closed_vocabulary_is_never_said(http, turns):
    turns["say"] = [("stage", "thinking hard"), ("stage", ev.WRITING)]
    got = events_of(http.post(STREAM, json=BODY))
    assert [e.get("stage") for e in got if e["event"] == "stage"] == ["writing"]


def test_the_final_event_carries_exactly_the_body_converse_answers(http, turns):
    plain = http.post(PLAIN, json=BODY)
    streamed = events_of(http.post(STREAM, json=BODY))[-1]
    assert streamed["event"] == "result" and streamed["body"] == plain.json()


# ── /converse is unchanged ─────────────────────────────────────────────────────────────────────────────────────────
def test_converse_answers_byte_for_byte_as_before_and_says_nothing(http, turns):
    turns["say"] = [("stage", ev.WRITING), ("ready", SCRIPT)]      # a turn that would speak, on the plain door
    resp = http.post(PLAIN, json=BODY)
    assert resp.status_code == 200 and resp.headers["content-type"] == "application/json"
    assert resp.content == JSONResponse(jsonable_encoder(ANSWER)).body
    assert "event" not in resp.text


def test_outside_a_streamed_turn_every_event_is_a_no_op():
    assert ev.snapshot() is None
    ev.stage(ev.WRITING)                                        # nobody listening: nothing raises, nothing is kept
    ev.program_ready(SCRIPT)


# ── the kill switch ────────────────────────────────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize("value", ["off", "0", "false", "no"])
def test_the_kill_switch_answers_the_stream_door_as_converse_answers(http, turns, monkeypatch, value):
    monkeypatch.setenv(ev.SWITCH, value)
    turns["say"] = [("stage", ev.WRITING), ("ready", SCRIPT)]
    resp = http.post(STREAM, json=BODY)
    assert resp.headers["content-type"] == "application/json"
    assert resp.content == JSONResponse(jsonable_encoder(ANSWER)).body and turns["runs"] == 1


def test_CONTROL_the_stream_is_on_unless_switched_off(monkeypatch):
    monkeypatch.delenv(ev.SWITCH, raising=False)
    assert ev.enabled()
    monkeypatch.setenv(ev.SWITCH, "on")
    assert ev.enabled()


# ── one turn, one charge ───────────────────────────────────────────────────────────────────────────────────────────
def test_one_streamed_request_is_one_turn_and_one_charge_of_the_hourly_window(http, turns):
    turns["say"] = [("stage", ev.WRITING), ("ready", SCRIPT), ("stage", ev.CHECKING)]
    events_of(http.post(STREAM, json=BODY))
    assert turns["runs"] == 1 and len(router_mod._propose_calls["u1"]) == 1


def test_a_full_hourly_window_is_a_429_before_the_stream_opens_and_runs_nothing(http, turns):
    import time
    router_mod._propose_calls["u1"] = [time.time()] * router_mod.PROPOSE_MAX_PER_HOUR
    resp = http.post(STREAM, json=BODY)
    assert resp.status_code == 429 and resp.headers.get("retry-after") and turns["runs"] == 0


def test_the_stream_door_is_behind_the_same_lock(turns):
    app = FastAPI()
    app.include_router(router_mod.router)
    app.dependency_overrides[get_current_user_with_plan] = lambda: {"id": "u2", "role": "member", "plan": "premium"}
    from api.services import rollout_gate
    import unittest.mock as um
    with um.patch.object(rollout_gate, "create_indicator_enabled_for", lambda uid: False):
        resp = TestClient(app, raise_server_exceptions=False).post(STREAM, json=BODY)
    assert resp.status_code == 403 and turns["runs"] == 0


def test_the_stream_door_asks_for_ai_consent_like_converse():
    from api.services import ai_consent
    assert ai_consent.is_guarded("POST", STREAM) and ai_consent.is_guarded("POST", PLAIN)
    assert not ai_consent.is_guarded("POST", "/api/user-definitions/converse/streamx")      # CONTROL


def test_the_stream_door_is_never_gzip_buffered():
    from api.main import _is_gzip_exempt
    assert _is_gzip_exempt(STREAM) and not _is_gzip_exempt(PLAIN)                       # /converse keeps its gzip


# ── an error, after the program was said ───────────────────────────────────────────────────────────────────────────
def test_a_turn_that_raises_after_program_ready_ends_with_an_error_event_and_no_answer(http, turns):
    turns["say"] = [("stage", ev.WRITING), ("ready", SCRIPT)]
    turns["raise"] = RuntimeError("boom")
    got = events_of(http.post(STREAM, json=BODY))
    assert [e["event"] for e in got] == ["stage", "program_ready", "error"]
    assert got[-1] == {"event": "error", "status": 500, "detail": None}
    assert "boom" not in json.dumps(got)


def test_an_http_error_inside_the_turn_is_said_with_its_status(http, turns):
    turns["raise"] = HTTPException(status_code=402, detail="Custom indicators require a paid plan.")
    got = events_of(http.post(STREAM, json=BODY))
    assert got == [{"event": "error", "status": 402, "detail": "Custom indicators require a paid plan."}]


def test_nothing_is_said_after_the_answer():
    sent = []
    heard = ev.Listener(sent.append)
    assert heard.emit({"event": "stage", "stage": ev.WRITING})
    heard.close()
    assert not heard.emit({"event": "program_ready", "script": SCRIPT}) and len(sent) == 1


def test_one_program_is_said_once_and_a_stage_after_it_is_said_again():
    sent = []
    heard = ev.Listener(sent.append)
    token = ev.listen(heard)
    try:
        ev.stage(ev.CHECKING)
        ev.program_ready(SCRIPT)
        ev.program_ready(dict(SCRIPT))                            # the same program: once
        ev.stage(ev.CHECKING)                                     # after the program: said
        ev.program_ready({**SCRIPT, "source": SOURCE + " "})      # another program: said
        ev.program_ready({**SCRIPT, "source": "  "})              # no program: never
    finally:
        ev.unlisten(token)
    assert [e["event"] for e in sent] == ["stage", "program_ready", "stage", "program_ready"]


# ── the turn's own thread hears the request's listener (`_bounded_turn`) ─────────────────────────────────────────────
def test_the_bounded_turn_carries_the_listener_into_its_own_thread():
    from api.services import definition_conversation as dconv
    sent = []
    token = ev.listen(ev.Listener(sent.append))
    try:
        out = dconv._bounded_turn(lambda: (ev.stage(ev.WRITING), {"ok": True})[1], threading.Event())
    finally:
        ev.unlisten(token)
    assert out == {"ok": True} and sent == [{"event": "stage", "stage": "writing"}]


# ── in the JavaScript lane: the program is said when it is final, BEFORE the reply check ─────────────────────────────
PROGRAM = """indicator({ name: 'Up days', pane: 'price',
  outputs: { up: { type: 'marker', label: 'Up day', position: 'below' } },
  compute(bar) { return { up: bar.close > bar.open } } })"""
FIXED = PROGRAM.replace("'Up days'", "'Up days 2'")


@pytest.fixture
def lane(monkeypatch):
    from api.services.catalyst import cost_guard
    from api.services import definition_concierge as dc
    from api.services import door_self_verify as dsv
    from api.services import script_js_conversation as sjs
    from api.services import script_reply as sr
    seen = {"answers": [], "heard": [], "at_check": None, "verdicts": []}

    def fake(messages):
        block = SimpleNamespace(type="tool_use", name=sjs.TOOL_NAME, input=seen["answers"].pop(0), id="toolu_1")
        usage = SimpleNamespace(input_tokens=10, output_tokens=20, cache_read_input_tokens=0, cache_creation_input_tokens=0)
        return SimpleNamespace(content=[block], usage=usage), 10, 20

    def checked(message, code, draft, lane_, **kw):
        seen["at_check"] = list(seen["heard"])                    # what had been said when the check began
        return {"reply": "", "usd": 0.0, "input": 0, "output": 0}

    def verdict(*a, **k):
        return seen["verdicts"].pop(0) if seen["verdicts"] else dsv.Verdict(
            ran=True, facts={"bars": 200, "sym": "AAPL", "tf": "D", "to": "2026-12-11"}, findings=[])
    monkeypatch.setattr(sjs, "_call_model", fake)
    monkeypatch.setattr(cost_guard, "may_member_spend", lambda d: True)
    monkeypatch.setattr(cost_guard, "record", lambda *a, **k: 0.001)
    monkeypatch.setattr(dc, "spend_for", lambda u, d: 0.0)
    monkeypatch.setattr(dc, "_record_spend", lambda *a, **k: None)
    monkeypatch.setattr(dc, "forced_tool_choice_unsupported", lambda: False)
    monkeypatch.setattr(dsv, "verify_js", verdict)
    monkeypatch.setattr(sr, "checked_reply", checked)
    monkeypatch.delenv(sr.REPLY_CHECK_ENV, raising=False)
    monkeypatch.delenv(ev.SWITCH, raising=False)
    token = ev.listen(ev.Listener(seen["heard"].append))
    yield seen
    ev.unlisten(token)


def _js_turn(trace=None, picture=None, message="mark each up day"):
    from api.services import script_js_conversation as sjs
    return sjs.js_turn(message, user_id="u1", chart={"sym": "AAPL", "tf": "D"}, cap_usd=3.0, calls=[], revision=0,
                       contract_id="uct.authoring.patch/1", trace=trace if trace is not None else {}, picture=picture)


def _answer(source, reply="A marker under each up day."):
    return {"disposition": "script", "name": "Up days", "source": source, "reply": reply}


def test_IN_THE_LANE_the_program_is_said_before_the_reply_check_and_is_the_one_the_turn_ships(lane):
    lane["answers"] += [_answer(PROGRAM)]
    out = _js_turn()
    assert out["ok"] and out["script"]["source"] == PROGRAM
    ready = [e for e in lane["heard"] if e["event"] == "program_ready"]
    assert len(ready) == 1 and ready[0]["script"] == out["script"]          # exactly what the answer carries
    assert lane["at_check"] is not None and ready[0] in lane["at_check"]     # said BEFORE the check began
    stages = [e["stage"] for e in lane["heard"] if e["event"] == "stage"]
    assert stages == ["writing", "testing", "checking"]


def test_IN_THE_LANE_a_repaired_program_is_said_once_as_repaired(lane):
    from api.services import door_self_verify as dsv
    lane["answers"] += [_answer(PROGRAM), _answer(FIXED)]
    bad = dsv.Verdict(ran=True, facts={"bars": 200, "sym": "AAPL", "tf": "D", "to": "2026-12-11"},
                      findings=[dsv.Finding("never-fires", "up", "`up` never fired")])
    lane["verdicts"] += [bad]
    out = _js_turn()
    ready = [e["script"] for e in lane["heard"] if e["event"] == "program_ready"]
    assert ready == [out["script"]]
    if out["script"]["source"] == FIXED:                         # the repair shipped: it was written after a fixing stage
        assert [e["stage"] for e in lane["heard"] if e["event"] == "stage"][:3] == ["writing", "testing", "fixing"]


def test_IN_THE_LANE_CONTROL_a_picture_turn_says_no_program_early(lane):
    lane["answers"] += [_answer(PROGRAM)]
    _js_turn(picture={"media_type": "image/png", "data": "AAAA"})
    assert not [e for e in lane["heard"] if e["event"] == "program_ready"]


def test_IN_THE_LANE_CONTROL_a_draft_that_hands_the_turn_to_the_formula_lane_says_no_program_early(lane, monkeypatch):
    from api.services import definition_conversation as dconv
    monkeypatch.setattr(dconv, "says_formula_only", lambda result: True)
    lane["answers"] += [_answer(PROGRAM)]
    _js_turn()
    assert not [e for e in lane["heard"] if e["event"] == "program_ready"]


def test_IN_THE_LANE_CONTROL_a_second_indicator_says_no_program_early(lane):
    lane["answers"] += [_answer(PROGRAM)]
    _js_turn(trace={"second_indicator_js": True})
    assert not [e for e in lane["heard"] if e["event"] == "program_ready"]


def test_IN_THE_LANE_an_empty_reply_says_explaining_not_checking(lane, monkeypatch):
    from api.services import script_reply as sr
    monkeypatch.setattr(sr, "model_reply", lambda *a, **k: {"reply": "", "usd": 0.0, "input": 0, "output": 0})
    lane["answers"] += [_answer(PROGRAM, reply="")]
    _js_turn()
    stages = [e["stage"] for e in lane["heard"] if e["event"] == "stage"]
    assert stages[-1] == "explaining" and "checking" not in stages


def test_IN_THE_LANE_the_reply_check_switched_off_says_no_checking_stage(lane, monkeypatch):
    from api.services import script_reply as sr
    monkeypatch.setenv(sr.REPLY_CHECK_ENV, "off")
    lane["answers"] += [_answer(PROGRAM)]
    _js_turn()
    assert "checking" not in [e.get("stage") for e in lane["heard"]]
    assert [e for e in lane["heard"] if e["event"] == "program_ready"]


def test_THE_PINE_LANE_says_its_stages_where_it_writes_and_tests():
    import inspect
    from api.services import script_conversation as sc
    src = inspect.getsource(sc.script_turn)
    at = src.index("msg, in_tokens, out_tokens = _call_model(messages)")
    assert src.rindex("door_turn_events.stage(door_turn_events.WRITING if attempts == 1", 0, at) > 0
    run = src.index("verdicts[pine] = door_self_verify.verify_pine(")
    assert 0 < src.rindex("door_turn_events.stage(door_turn_events.TESTING)", 0, run)
