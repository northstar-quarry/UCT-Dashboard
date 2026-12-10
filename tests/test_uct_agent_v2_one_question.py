"""ONE QUESTION A TURN (V2-FUNDAMENTALS double-question gap): with ask_member offered (UCT_AGENT_V2_ASK_ENABLED), a step whose
browser result says `asked` (a screen in steps.js already put a question to the member) ends the v2 turn there — no further
model round, no second question. Without the ask tool the loop goes on as before."""
from __future__ import annotations

import json

import pytest

from api.routers import uct_agent as rx
from api.services.uct_agent import turn, turn_v2 as v2
from tests.test_uct_agent_planner_v2 import resp, run, scripted, text, tool_use, waiter


@pytest.fixture(autouse=True)
def _flags(monkeypatch):
    monkeypatch.setenv(v2.PLANNER_ENV, "v2")
    monkeypatch.delenv(v2.ROUNDS_ENV, raising=False)
    monkeypatch.delenv(v2.TURN_USD_ENV, raising=False)
    monkeypatch.delenv(v2.TOOLS_ENV, raising=False)
    monkeypatch.delenv(v2.ASK_ENV, raising=False)
    monkeypatch.setattr(turn, "_record_cost", lambda r: 0.0)


ASKED = {"status": "refused", "refusal": "UCT asked the member first: Which chart is this indicator for?", "asked": True}
SECOND = tool_use(v2.ASK_TOOL, {"question": "Which chart should it go on?", "choices": ["Left", "Right"]}, "t9")


def _script():
    return scripted(resp(tool_use("load_actions", {"names": ["chart__setTimeframe"]}, "t0")),
                    resp(tool_use("chart__setTimeframe", {"target": "c1", "args": {"timeframe": "W"}}, "t1")),
                    resp(SECOND), resp(text("ok")))


def test_with_ask_on_an_asked_step_ends_the_turn_with_no_second_question(monkeypatch):
    monkeypatch.setenv(v2.ASK_ENV, "1")
    c = _script()
    out = run(c, wait_step=waiter(ASKED))
    env = out["envelope"]
    assert len(c.calls) == 2                                            # no round after the asked step
    assert env["disposition"] == "answer" and env["reply"] == "" and env["question"] is None
    assert [s["status"] for s in env["steps"]] == ["refused"]
    assert out["usage"]["stopped"] == "asked_by_ui" and out["usage"]["rails"]["asked_by_ui"] == 1


def test_with_ask_off_the_loop_goes_on_as_before(monkeypatch):
    c = _script()
    out = run(c, wait_step=waiter(ASKED))
    assert len(c.calls) >= 3                                            # the model was called again
    assert "asked_by_ui" not in (out["usage"].get("rails") or {})


def test_a_step_not_marked_asked_never_ends_the_turn(monkeypatch):
    monkeypatch.setenv(v2.ASK_ENV, "1")
    c = scripted(resp(tool_use("load_actions", {"names": ["chart__setTimeframe"]}, "t0")),
                 resp(tool_use("chart__setTimeframe", {"target": "c1", "args": {"timeframe": "W"}}, "t1")), resp(text("Done.")))
    out = run(c, wait_step=waiter({"status": "refused", "refusal": "That chart is protected."}))
    assert len(c.calls) == 3 and out["usage"].get("stopped") != "asked_by_ui"


def test_the_step_result_model_carries_asked():
    b = rx.StepIn(turnId="t", id="s1", status="refused", refusal="x", asked=True)
    assert b.model_dump()["asked"] is True
    assert rx.StepIn(turnId="t", id="s1", status="done").model_dump()["asked"] is None


from tests.test_uct_agent_s4_router_refs import _post_step, app  # noqa: E402,F401  (the router step endpoint + its fixture)


def test_the_step_endpoint_passes_asked_true_through_and_drops_it_otherwise(app):  # noqa: F811
    assert _post_step(app, {"status": "refused", "refusal": "x", "asked": True})["asked"] is True
    for body in ({"status": "refused", "refusal": "x"}, {"status": "refused", "refusal": "x", "asked": False}):
        assert "asked" not in _post_step(app, body)


# AUDIT B1 (#4368): the browser says `asked` only while the served config carries `v2_ask` — ABSENT while the ask is off
@pytest.mark.parametrize("val", [None, "", "0", "true", "yes", "2"])
def test_config_has_no_v2_ask_unless_exactly_1(monkeypatch, val):
    if val is None:
        monkeypatch.delenv(v2.ASK_ENV, raising=False)
    else:
        monkeypatch.setenv(v2.ASK_ENV, val)
    assert "v2_ask" not in rx.agent_config(user={"id": 1})


def test_config_v2_ask_true_at_exactly_1(monkeypatch):
    monkeypatch.setenv(v2.ASK_ENV, "1")
    assert rx.agent_config(user={"id": 1})["v2_ask"] is True
