"""QUERY FIRST (V2 fundamentals S7): a CHANGE the model sends in the SAME response as a query was planned before that
query's result existed ("screener.run" + "watchlist.add" of its rows). It is not run: its tool_result is an error that
tells the model to call it again after reading the result (turn_v2._run_pending_steps, the refused-step path). The
next response's change runs. Scripted model and browser; no call.

Pins, one per rule:
- S7 flips: the query runs, the same-response add is NOT sent and is told why; the add of the NEXT response runs;
- a change BEFORE the query in the same response runs (only what follows a query is held back);
- every change after the query is held back, plan group or not (no group forms from them);
- a second query after a query still runs (queries are never held back);
- the same rule for a browser without step groups; the counter `after_query` counts each held-back change."""
from __future__ import annotations

import pytest

from api.services.uct_agent import turn, turn_v2 as v2
from tests.test_uct_agent_planner_v2 import ARGS, CAPS, CTX, resp, scripted, text, tool_use  # noqa: F401
from tests.test_uct_agent_v2_plan_groups import CAPS_G, CTX_G, browser


@pytest.fixture(autouse=True)
def _flags(monkeypatch):
    monkeypatch.setenv(v2.PLANNER_ENV, "v2")
    for k in (v2.ROUNDS_ENV, v2.TURN_USD_ENV, v2.TOOLS_ENV, "UCT_AGENT_EFFORT"):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setattr(turn, "_record_cost", lambda r: 0.0)


def go(c, w, ev=None, step_groups=True):
    return v2.run_turn_v2(message="screen for leaders and add them to my list", context=CTX_G, history=[], capabilities=CAPS_G,
                          caller=c, on_event=(ev.append if ev is not None else None), wait_step=w, step_groups=step_groups)


RUN = lambda i="q1": tool_use("screener__run", {"target": "sc", "args": {"show": 5}}, i)  # noqa: E731
ADD = lambda i="ad", s="AAA": tool_use("watchlist__add", {"target": "wl", "args": {"symbols": [s]}}, i)  # noqa: E731
QUERY = {"status": "query", "result": "5 rows shown"}
DONE = {"status": "done", "receipt": "Added"}


def told(c, call):
    return {r["tool_use_id"]: r for r in c.calls[call]["messages"][-1]["content"]}


def test_QUERY_FIRST_S7_the_same_response_change_is_not_run_and_told_the_next_response_change_runs():
    ev = []
    c = scripted(resp(RUN(), ADD()), resp(ADD("ad2")), resp(text("Added the top result.")))
    out = go(c, browser(QUERY, DONE), ev)
    steps = [e for e in ev if e["t"] == "step"]
    assert [(s["action"], s["mode"]) for s in steps] == [("screener.run", "query"), ("watchlist.add", "apply")]
    assert steps[1]["id"] == "s2" and steps[1]["round"] == 2          # the add that ran is the NEXT response's
    r1 = told(c, 1)
    assert r1["ad"]["is_error"] is True and r1["ad"]["content"] == v2.AFTER_QUERY
    assert r1["q1"].get("is_error") in (None, False)
    assert told(c, 2)["ad2"]["content"].startswith("done:")
    assert [s["status"] for s in out["envelope"]["steps"]] == ["query", "done"]
    assert out["usage"]["rails"]["after_query"] == 1


def test_QUERY_FIRST_a_change_BEFORE_the_query_in_the_same_response_runs():
    ev = []
    c = scripted(resp(ADD(), RUN()), resp(text("")))
    out = go(c, browser(DONE, QUERY), ev)
    assert [e["action"] for e in ev if e["t"] == "step"] == ["watchlist.add", "screener.run"]
    assert out["usage"]["rails"]["after_query"] == 0


def test_QUERY_FIRST_every_change_after_the_query_is_held_back_and_no_group_forms_from_them():
    ev = []
    c = scripted(resp(RUN(), ADD("a1", "AAA"), ADD("a2", "BBB")), resp(text("")))
    out = go(c, browser(QUERY), ev)
    steps = [e for e in ev if e["t"] == "step"]
    assert [s["action"] for s in steps] == ["screener.run"] and all("group" not in s for s in steps)
    r1 = told(c, 1)
    assert r1["a1"]["content"] == v2.AFTER_QUERY and r1["a2"]["content"] == v2.AFTER_QUERY
    assert out["usage"]["rails"]["after_query"] == 2


def test_QUERY_FIRST_a_second_query_after_a_query_still_runs():
    ev = []
    c = scripted(resp(RUN("q1"), RUN("q2")), resp(text("")))
    out = go(c, browser(QUERY, QUERY), ev)
    assert [e["action"] for e in ev if e["t"] == "step"] == ["screener.run", "screener.run"]
    assert out["usage"]["rails"]["after_query"] == 0


def test_QUERY_FIRST_holds_for_a_browser_without_step_groups_too():
    ev = []
    c = scripted(resp(RUN(), ADD()), resp(text("")))
    out = go(c, browser(QUERY), ev, step_groups=False)
    assert [e["action"] for e in ev if e["t"] == "step"] == ["screener.run"]
    assert told(c, 1)["ad"]["content"] == v2.AFTER_QUERY and out["usage"]["rails"]["after_query"] == 1
