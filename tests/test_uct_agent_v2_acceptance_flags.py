"""#4110 (AUDIT-1): the v2 acceptance fixture's server-side flags are DERIVED from the real server, never hand-set.

app/src/agent/__fixtures__/program/v2-acceptance.json scripts the v2 server for the browser tests
(testing/stepServer.js). For a case in which no step reaches the browser, what the browser accounts depends on
turn_v2._final's flags (`answered` / `unplanned` / `unplanned_said`). The step server derives them from the
script item exactly as below. This test runs the REAL run_turn_v2 on each such case's server-side scenario (what
the model did that the browser never sees) and fails on any drift between the fixture and the server: a flag
the fixture claims that the server would not send, or one the server sends that the fixture lacks. A new no-step
v2 case without a scenario here fails too.
"""
from __future__ import annotations

import json
import pathlib

import pytest

from api.services.uct_agent import turn
from tests.test_uct_agent_planner_v2 import _flags, resp, run, scripted, text, tool_use, waiter  # noqa: F401  (_flags: autouse)

FIXTURE = pathlib.Path(__file__).resolve().parents[1] / "app" / "src" / "agent" / "__fixtures__" / "program" / "v2-acceptance.json"
CASES = json.loads(FIXTURE.read_text(encoding="utf-8"))
CASES = CASES["cases"] if isinstance(CASES, dict) else CASES
NO_STEP_V2 = [c for c in CASES if c.get("planner", "v2") == "v2" and all("reply" in it for it in c["script"])]


class _Meter:
    def call(self, category, fn, **kw):
        return fn(**kw)

    def calls_left(self):
        return 1

    def research(self, fn):
        return fn()


def _research(_q, _r):
    return {"answer": "fixture research", "citations": ["https://example.com/nvda"]}


RESEARCH = tool_use("research__web", {"query": "why is nvda moving", "recency": "day"}, "r1")
# what the MODEL did server-side in each case, before its final words (the fixture's own reply)
SCENARIOS = {
    "R01": lambda reply: [resp(RESEARCH), resp(text(reply))],
    "R02": lambda reply: [resp(RESEARCH), resp(tool_use("chart__setTimeframe", {"target": "c1", "args": {"timeframe": "W"}}, "s1")),
                          resp(text(reply))],
    "X03": lambda reply: [resp(text(reply))],
}


def _fixture_flags(item: dict) -> dict:
    """exactly what testing/stepServer.js puts on a stepless final from this script item"""
    unplanned = bool(item.get("unplanned"))
    answered = not unplanned and not item.get("stop") and bool(str(item.get("reply") or "").strip())
    out = {"answered": answered, "unplanned": unplanned}
    out["unplanned_said"] = bool(unplanned and item.get("unplanned_said"))
    return out


def test_every_stepless_v2_case_has_a_server_scenario():
    assert sorted(c["id"] for c in NO_STEP_V2) == sorted(SCENARIOS)


@pytest.mark.parametrize("case", NO_STEP_V2, ids=lambda c: c["id"])
def test_the_fixture_flags_are_what_the_real_server_sends(case, monkeypatch):
    monkeypatch.setattr(turn, "_research", _research)
    item = case["script"][-1]
    out = run(scripted(*SCENARIOS[case["id"]](item["reply"])), waiter({"status": "done"}), meter=_Meter(), message=case["say"])
    env = out["envelope"]
    server = {"answered": env.get("answered") is True, "unplanned": env.get("unplanned") is True,
              "unplanned_said": env.get("unplanned_said") is True}
    assert server == _fixture_flags(item), f"{case['id']}: fixture {_fixture_flags(item)} != server {server}"
    assert env["reply"] == item["reply"]                       # the model's own words reached the member unchanged


def test_R02_is_unplanned_because_the_server_refused_its_change(monkeypatch):
    monkeypatch.setattr(turn, "_research", _research)
    c = next(x for x in CASES if x["id"] == "R02")
    caller = scripted(*SCENARIOS["R02"](c["script"][-1]["reply"]))
    out = run(caller, waiter({"status": "done"}), meter=_Meter(), message=c["say"])
    refused = caller.calls[2]["messages"][-1]["content"][0]
    assert refused["is_error"] is True and "web lookup" in refused["content"]     # turn_v2.NO_CHANGE_AFTER_RESEARCH
    assert out["envelope"]["unplanned"] is True and c["script"][-1].get("unplanned") is True
