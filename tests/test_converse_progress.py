"""(2026-12-09, plan D1) A Create Indicator turn reports what it is REALLY doing, and `/converse/stream` streams it.

Before: the dock's steps ran on timers ("Building the rule" at 4.5 s whatever the door was doing).
"""
import json
import time
from types import SimpleNamespace

import httpx
import pytest

from api.services import definition_conversation as dconv

ANSWER = SimpleNamespace(content=[], usage=SimpleNamespace(input_tokens=1, output_tokens=1))


def empty_view(revision=0):
    return {"contract": "uct.authoring.view/1", "revision": revision, "empty": True, "definition": None,
            "intent": None, "requests": {"alerts": [], "infoValues": []}, "assumptions": [], "openQuestions": [],
            "capabilities": {"maxOutputs": 16, "maxOpsPerPatch": 12}, "truncated": False}


# ---- the sink -----------------------------------------------------------------------------------------------------

def test_no_sink_says_nothing_and_never_raises():
    dconv.progress("reading")                       # no sink set: a no-op


def test_a_raising_sink_never_costs_the_turn():
    def bad(ev):
        raise RuntimeError("x")
    with dconv.progress_to(bad):
        dconv.progress("reading")


def test_the_bounded_turns_own_thread_reports_to_the_routes_sink():
    seen = []
    with dconv.progress_to(seen.append):
        dconv._bounded_turn(lambda: (dconv.progress("matching"), {"ok": True})[1], __import__("threading").Event())
    assert {"stage": "matching"} in seen, "the turn runs on its own thread; the sink must follow it there"


def test_the_sink_ends_with_the_block():
    seen = []
    with dconv.progress_to(seen.append):
        pass
    dconv.progress("reading")
    assert seen == []


# ---- the model call -------------------------------------------------------------------------------------------------

class _Live:
    def __init__(self, pieces):
        self.pieces = pieces

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def close(self):
        pass

    def __iter__(self):
        for p in self.pieces:
            yield SimpleNamespace(type="content_block_delta", delta=SimpleNamespace(partial_json=p))

    def get_final_message(self):
        return ANSWER


class _Client:
    timeout = httpx.Timeout(60.0)

    def __init__(self, pieces=("ab", "cde")):
        outer = self
        self.pieces = pieces

        class _M:
            def create(self, **kw):
                return ANSWER

            def stream(self, **kw):
                return _Live(outer.pieces)
        self.messages = _M()

    def with_options(self, **kw):
        return self


@pytest.fixture
def in_a_turn():
    t1 = dconv._TURN_DEADLINE.set(time.monotonic() + 30.0)
    t2 = dconv._TURN_LAST_CALL_S.set(0.0)
    yield
    dconv._TURN_LAST_CALL_S.reset(t2)
    dconv._TURN_DEADLINE.reset(t1)


def test_a_first_call_says_writing_with_its_lane_and_what_it_has_written(in_a_turn, monkeypatch):
    monkeypatch.setattr(dconv, "PROGRESS_EVERY_S", 0.0)
    seen = []
    with dconv.progress_to(seen.append):
        dconv.door_create(_Client(), model="m", messages=[], tool_choice={"type": "tool", "name": "emit_js_indicator"})
    assert seen[0] == {"stage": "writing", "lane": "js"}
    assert {"stage": "writing", "written": 5} in seen


def test_a_later_call_in_the_turn_says_improving(in_a_turn):
    dconv.note_call_seconds(12.0)
    seen = []
    with dconv.progress_to(seen.append):
        dconv.door_create(_Client(), model="m", messages=[], tool_choice={"type": "tool", "name": "emit_patch"})
    assert seen[0] == {"stage": "improving", "lane": "formula"}


def test_CONTROL_an_unstreamed_call_still_says_writing():
    token = dconv._TURN_LAST_CALL_S.set(0.0)         # no earlier call on this thread (another test may have set one)
    seen = []
    with dconv.progress_to(seen.append):
        dconv.door_create(_Client(), model="m", messages=[])       # outside a bounded turn: unstreamed
    dconv._TURN_LAST_CALL_S.reset(token)
    assert seen == [{"stage": "writing", "lane": "formula"}]


def test_self_verify_says_checking(monkeypatch):
    from api.services import door_self_verify as sv
    seen = []
    with dconv.progress_to(seen.append):
        sv.verify_js("", "x", {"sym": "AAPL", "tf": "D"}, bars=[])
    assert {"stage": "checking"} in seen


# ---- the route --------------------------------------------------------------------------------------------------

def _app(monkeypatch, fake):
    from fastapi import FastAPI
    from api.routers import user_definitions as router_mod
    from api.services import indicator_demand
    monkeypatch.setattr(dconv, "converse", fake)
    monkeypatch.setattr(router_mod, "_charge_propose", lambda uid: None)
    monkeypatch.setattr(indicator_demand, "record_turn", lambda *a, **k: None)
    monkeypatch.setattr(indicator_demand, "record_trouble_turn", lambda *a, **k: None)
    app = FastAPI()
    app.include_router(router_mod.router)
    app.dependency_overrides[router_mod.require_paid] = lambda: {"id": "u1", "role": "admin", "plan": "premium"}
    app.dependency_overrides[router_mod.require_admin_dark_rollout] = lambda: {"id": "u1", "role": "admin"}
    return app


def _events(text):
    out = []
    for block in text.split("\n\n"):
        lines = [ln for ln in block.splitlines() if not ln.startswith(":")]
        if not lines:
            continue
        kind = next(ln[7:] for ln in lines if ln.startswith("event: "))
        data = json.loads(next(ln[6:] for ln in lines if ln.startswith("data: ")))
        out.append((kind, data))
    return out


RESULT = {"ok": True, "disposition": "answer", "reply": "Built it.", "turn": "t1", "envelope": {"ops": []}}


def test_the_stream_carries_the_stages_then_the_same_result_as_the_plain_door(monkeypatch):
    from fastapi.testclient import TestClient

    def fake(message, **kw):
        dconv.progress("matching")
        dconv.progress("writing", lane="formula")
        return dict(RESULT)
    app = _app(monkeypatch, fake)
    body = {"message": "plot the 20 ema", "view": empty_view(0)}
    r = TestClient(app).post("/api/user-definitions/converse/stream", json=body)
    assert r.status_code == 200 and r.headers["content-type"].startswith("text/event-stream")
    events = _events(r.text)
    assert [k for k, _ in events] == ["stage", "stage", "result"]
    assert events[0][1] == {"stage": "matching"}
    plain = TestClient(app).post("/api/user-definitions/converse", json=body).json()
    assert events[-1][1] == plain == RESULT


def test_a_turn_that_raises_still_ends_the_stream_with_a_result(monkeypatch):
    from fastapi.testclient import TestClient

    def boom(message, **kw):
        raise RuntimeError("x")
    r = TestClient(_app(monkeypatch, boom)).post("/api/user-definitions/converse/stream",
                                                 json={"message": "x", "view": empty_view(0)})
    events = _events(r.text)
    assert events[-1][0] == "result" and events[-1][1]["gate"] == "internal:error"


def test_the_kill_switch_answers_404_so_the_browser_falls_back(monkeypatch):
    from fastapi.testclient import TestClient
    from api.routers import user_definitions as router_mod
    monkeypatch.setenv(router_mod.CONVERSE_STREAM_ENV, "0")
    called = []
    r = TestClient(_app(monkeypatch, lambda m, **k: called.append(1) or dict(RESULT))).post(
        "/api/user-definitions/converse/stream", json={"message": "x", "view": empty_view(0)})
    assert r.status_code == 404 and not called, "a 404 must mean no turn ran (the browser re-sends it to /converse)"


def test_the_stream_path_is_never_gzip_buffered():
    from api.main import _is_gzip_exempt
    assert _is_gzip_exempt("/api/user-definitions/converse/stream")
