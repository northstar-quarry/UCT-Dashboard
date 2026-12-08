"""V2-G3 (planner v2 parity: "put these in a new watchlist called Leaders"): a guarded CREATOR that declares an `as` name
opens a plan group, and the changes of the same response that target that name join it - ONE approval card, as one v1
plan of create + add is (turn_v2._creator_head / _run_pending_steps). Before: the create was its own card and the add a
SECOND card after it, so one approval left the new list empty.

Scripted model and browser; no call. Pins, one per rule:
- create {as} + add into it = one group of 2, one pause, the card's outcome settles both (done and dismissed);
- a change of the same response that does NOT target the declared name is not taken into the creator's card;
- a QUERY that declares an `as` name does not open a group (only a guarded step does);
- a browser that did not declare step groups gets one step at a time, as before;
- a guarded step with no `as` stays its own card (pinned in test_uct_agent_v2_plan_groups breaker case)."""
from __future__ import annotations

import pytest

from api.services.uct_agent import turn, turn_v2 as v2
from tests.test_uct_agent_planner_v2 import ARGS, CAPS, CTX, resp, scripted, text, tool_use  # noqa: F401
from tests.test_uct_agent_v2_plan_groups import CAPS_G, CTX_G, browser

QAS = {"name": "screener.peek", "domain": "screener", "target": "screener", "summary": "Run a screen, named.", "hints": None,
       "risk": "local", "reversible": True, "undo": "none", "query": True,
       "args": ARGS({"show": {"type": ["integer", "null"]}, "as": {"type": ["string", "null"]}})}


@pytest.fixture(autouse=True)
def _flags(monkeypatch):
    monkeypatch.setenv(v2.PLANNER_ENV, "v2")
    for k in (v2.ROUNDS_ENV, v2.TURN_USD_ENV, v2.TOOLS_ENV, "UCT_AGENT_EFFORT"):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setattr(turn, "_record_cost", lambda r: 0.0)


def go(c, w, ev=None, caps=CAPS_G, step_groups=True, message="put these in a new watchlist called Leaders"):
    return v2.run_turn_v2(message=message, context=CTX_G, history=[], capabilities=caps, caller=c,
                          on_event=(ev.append if ev is not None else None), wait_step=w, step_groups=step_groups)


def create_then_add(*extra):
    return [tool_use("watchlist__create", {"target": "wl", "args": {"name": "Leaders", "as": "new1"}}, "cr"),
            tool_use("watchlist__add", {"target": "new1", "args": {"symbols": ["NVDA"]}}, "ad"), *extra]


def test_CREATOR_create_with_as_and_the_add_into_it_are_ONE_group_ONE_card_and_its_outcome_settles_both():
    ev, c = [], scripted(resp(*create_then_add()), resp(text("")))
    out = go(c, browser({"status": "proposed"}), ev)
    steps = [e for e in ev if e["t"] == "step"]
    assert [(s["action"], s["target"], s["mode"]) for s in steps] == [("watchlist.create", "wl", "propose"), ("watchlist.add", "new1", "apply")]
    assert {s["group"]["id"] for s in steps} == {"g1"} and all(s["group"]["size"] == 2 for s in steps)
    assert out["paused"] is True and out["state"]["awaiting"]["step"]["id"] == "s2"
    assert [o["step"]["id"] for o in out["state"]["awaiting"]["others"]] == ["s1"]
    done = v2.run_turn_v2(message="", context={}, history=[], caller=c, resume=out["state"],
                          resume_result={"id": "s2", "status": "done", "receipt": "Created Leaders and added 1"})
    told = c.calls[1]["messages"][-1]["content"]
    assert sorted(r["tool_use_id"] for r in told) == ["ad", "cr"] and all(r["content"].startswith("done:") for r in told)
    assert [s["status"] for s in done["envelope"]["steps"]] == ["done", "done"]
    # dismissed: both steps of the one card are refused
    c2 = scripted(resp(*create_then_add()), resp(text("")))
    o2 = go(c2, browser({"status": "proposed"}))
    o3 = v2.run_turn_v2(message="", context={}, history=[], caller=c2, resume=o2["state"], resume_result={"id": "s2", "status": "refused"})
    assert [s["status"] for s in o3["envelope"]["steps"]] == ["refused", "refused"]


def test_CREATOR_a_change_that_does_not_target_the_declared_name_is_not_taken_into_the_card():
    ev = []
    c = scripted(resp(*create_then_add(tool_use("chart__setTimeframe", {"target": "c1", "args": {"timeframe": "W"}}, "tf"))), resp(text("")))
    go(c, browser({"status": "proposed"}), ev)
    steps = [e for e in ev if e["t"] == "step"]
    # the card holds create + add; the timeframe change is NOT in it (it is not sent before the card is settled)
    assert [s["action"] for s in steps] == ["watchlist.create", "watchlist.add"] and all(s["group"]["size"] == 2 for s in steps)
    # …and with the unrelated change FIRST after the create, nothing joins: the create is its own card
    ev2 = []
    c2 = scripted(resp(tool_use("watchlist__create", {"target": "wl", "args": {"name": "Leaders", "as": "new1"}}, "cr"),
                       tool_use("chart__setTimeframe", {"target": "c1", "args": {"timeframe": "W"}}, "tf")), resp(text("")))
    go(c2, browser({"status": "proposed"}), ev2)
    steps2 = [e for e in ev2 if e["t"] == "step"]
    assert [s["action"] for s in steps2] == ["watchlist.create"] and "group" not in steps2[0]


def test_CREATOR_a_query_that_declares_as_does_not_open_a_group():
    ev = []
    c = scripted(resp(tool_use("screener__peek", {"target": "sc", "args": {"show": 5, "as": "res"}}, "q1"),
                      tool_use("watchlist__add", {"target": "res", "args": {"symbols": ["NVDA"]}}, "ad")), resp(text("")))
    go(c, browser({"status": "query", "result": "r"}, {"status": "done", "receipt": "ok"}), ev, caps=CAPS_G + [QAS])
    steps = [e for e in ev if e["t"] == "step"]
    assert steps and steps[0]["action"] == "screener.peek" and "group" not in steps[0]
    assert all("group" not in s for s in steps)


def test_CREATOR_a_browser_without_step_groups_gets_one_step_at_a_time():
    ev, c = [], scripted(resp(*create_then_add()), resp(text("")))
    w = browser({"status": "proposed"})
    out = go(c, w, ev, step_groups=False)
    steps = [e for e in ev if e["t"] == "step"]
    assert len(steps) == 1 and "group" not in steps[0] and w.seen == ["s1"] and out["paused"] is True


def test_CREATOR_the_index_prompt_tells_the_model_a_creator_and_the_changes_into_its_name_are_one_response():
    system = v2._start("x", CTX_G, [], CAPS_G, None, None, None, None, None)["system"][0]["text"]
    assert "creating something under an `as` name and the changes into it go in ONE response: one approval card" in system
