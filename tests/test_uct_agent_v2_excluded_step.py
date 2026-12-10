"""AUDIT-2 P2 / W1 (12-09, #4415): a plan-group step the browser's excluded-chart gate left out before it ran.

The browser (steps.runGroup) answers such a step `refused` with EXCLUDED_NOT_RUN — the MODEL's step result, written in
UCT's internal register — and the distinct marker `excluded: true`. The member was already told by the gate's own panel
line ("I left part of this out…"), so the server's Not-done lines (#4404 not_done_lines) must say nothing more about it:
keyed on the MARKER, never on the words. Without the marker the same text would reach the member as a second line, in the
wrong register — the control below pins exactly that line, so the marker is what removes it.
"""
from __future__ import annotations

import pathlib
import queue
import types

import pytest

from api.routers import uct_agent as rx
from api.services.uct_agent import turn, turn_v2 as v2

# the browser's constant, character for character (steps.js EXCLUDED_NOT_RUN; checked against the file below)
EXCLUDED_NOT_RUN = ("UCT left this step out before it ran: it would have changed a chart the member’s request leaves alone "
                    "(the member was told). Nothing changed there")
ARGS = lambda props: {"type": "object", "properties": props, "required": list(props), "additionalProperties": False}  # noqa: E731
CAPS = [
    {"name": "chart.setTimeframe", "domain": "chart", "target": "chart", "summary": "Change the timeframe.", "hints": None, "risk": "local",
     "reversible": True, "undo": "exact", "args": ARGS({"timeframe": {"type": "string", "enum": ["D", "W", "M"]}})},
]
CTX = {"surface": "charts", "charts": [{"ref": "c1", "label": "Chart (SPY)"}, {"ref": "c2", "label": "Chart (QQQ)"}]}
DONE = {"status": "done", "receipt": "ok"}
LEFT_OUT = {"status": "refused", "refusal": EXCLUDED_NOT_RUN, "excluded": True}


def tu(name, inp, i=0):
    return types.SimpleNamespace(type="tool_use", id=f"tu{i}", name=name, input=inp)


def R(*b):
    stop = "end_turn" if all(x.type == "text" for x in b) else "tool_use"
    return types.SimpleNamespace(content=list(b), stop_reason=stop, usage=types.SimpleNamespace(
        input_tokens=1000, output_tokens=50, cache_read_input_tokens=0, cache_creation_input_tokens=0))


def model(*rs):
    calls = []

    def c(**kw):
        calls.append(kw)
        return rs[min(len(calls), len(rs)) - 1]
    return c


def waiter(*res):
    seen = []

    def w(sid):
        seen.append(sid)
        r = res[min(len(seen), len(res)) - 1]
        return None if r is None else {"id": sid, **r}
    return w


def group_turn(second):
    """A correction's plan group: set c1 weekly AND put c2 back — the browser runs c1 and reports c2 as `second`."""
    c = model(R(tu("load_actions", {"names": ["chart__setTimeframe"]}, 0)),
              R(tu("chart__setTimeframe", {"target": "c1", "args": {"timeframe": "W"}}, 1),
                tu("chart__setTimeframe", {"target": "c2", "args": {"timeframe": "D"}}, 2)),
              R(types.SimpleNamespace(type="text", text="SPY is weekly now.")))
    return v2.run_turn_v2(message="I meant SPY, not QQQ", context=CTX, history=[], capabilities=CAPS, caller=c, meter=None,
                          on_event=lambda e: None, wait_step=waiter(DONE, second), step_groups=True)


@pytest.fixture(autouse=True)
def _flags(monkeypatch):
    monkeypatch.setenv(v2.PLANNER_ENV, "v2")
    for k in (v2.ROUNDS_ENV, v2.TURN_USD_ENV, v2.TOOLS_ENV, "UCT_AGENT_EFFORT"):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setattr(turn, "_record_cost", lambda r: 0.0)


def test_the_constant_here_is_the_browsers_exactly():
    src = (pathlib.Path(__file__).resolve().parents[1] / "app" / "src" / "agent" / "steps.js").read_text(encoding="utf-8")
    assert f"export const EXCLUDED_NOT_RUN = '{EXCLUDED_NOT_RUN}'" in src


def test_a_gate_excluded_step_gets_NO_not_done_line_the_member_was_told_by_the_gate():
    out = group_turn(LEFT_OUT)
    assert [(s["target"], s["status"]) for s in out["envelope"]["steps"]] == [("c1", "done"), ("c2", "refused")]
    assert "not_done" not in out["envelope"]


def test_control_without_the_marker_the_same_words_become_a_second_member_line():
    out = group_turn({"status": "refused", "refusal": EXCLUDED_NOT_RUN})
    assert out["envelope"]["not_done"] == [f"Not done: Change the timeframe — {EXCLUDED_NOT_RUN}."]


def test_the_marker_counts_only_on_a_REFUSED_step_a_failed_one_is_still_said():
    out = group_turn({"status": "failed", "receipt": "the chart errored", "excluded": True})
    assert out["envelope"]["not_done"] == ["Not done: Change the timeframe — the chart errored."]


@pytest.mark.parametrize("marker", ["true", 1, "yes", None])
def test_only_the_boolean_true_marks_a_step_never_a_look_alike(marker):
    st = {"action": "chart.setTimeframe", "target": "c2", "status": "sent"}
    v2._settle_step({"aliases": set(), "valid_refs": set()}, st, CAPS[0], {"status": "refused", "refusal": EXCLUDED_NOT_RUN, "excluded": marker})
    assert "excluded" not in st


def test_the_router_passes_the_marker_on_and_drops_the_key_when_it_is_not_true(monkeypatch):
    q: queue.Queue = queue.Queue()
    user = {"id": "38c023cf-0e81-4187-aa43-ac51a751a00a"}
    monkeypatch.setitem(rx._V2_STEPS, "t_ex", (q, user["id"]))
    rx.agent_turn_step(rx.StepIn(turnId="t_ex", id="s2", status="refused", refusal=EXCLUDED_NOT_RUN, excluded=True), user)
    rx.agent_turn_step(rx.StepIn(turnId="t_ex", id="s1", status="done", receipt="ok"), user)
    first, second = q.get_nowait(), q.get_nowait()
    assert first["excluded"] is True and first["refusal"] == EXCLUDED_NOT_RUN
    assert "excluded" not in second
