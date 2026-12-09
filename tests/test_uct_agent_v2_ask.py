"""V2 STRUCTURED ASK (UCT_AGENT_V2_ASK_ENABLED, default OFF; C:/w/pl-notes/V2-STRUCTURED-ASK-1208.md): planner v2 offers an
`ask_member` tool; a call ALONE in its response ends the turn as a `clarify` {text, choices}. Off: the v2 request is byte for
byte master's (no tool, no prompt sentence)."""
from __future__ import annotations

import json
import types

import pytest

from api.routers import uct_agent as rx
from api.services.uct_agent import store, turn, turn_v2 as v2
from tests.test_uct_agent_planner_v2 import CAPS, resp, run, scripted, text, tool_use, waiter


@pytest.fixture(autouse=True)
def _flags(monkeypatch):
    monkeypatch.setenv(v2.PLANNER_ENV, "v2")
    monkeypatch.delenv(v2.ROUNDS_ENV, raising=False)
    monkeypatch.delenv(v2.TURN_USD_ENV, raising=False)
    monkeypatch.delenv(v2.TOOLS_ENV, raising=False)
    monkeypatch.delenv("UCT_AGENT_EFFORT", raising=False)
    monkeypatch.delenv(v2.ASK_ENV, raising=False)
    monkeypatch.setattr(turn, "_record_cost", lambda r: 0.0)


def _on(monkeypatch):
    monkeypatch.setenv(v2.ASK_ENV, "1")


def _ask(question, choices, id_="ta1"):
    return tool_use(v2.ASK_TOOL, {"question": question, "choices": choices}, id_)


# ── the flag ───────────────────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize("val", [None, "", "0", "true", "on", " 1"])
def test_off_unless_exactly_1_and_off_is_the_request_as_before(monkeypatch, val):
    if val is None:
        monkeypatch.delenv(v2.ASK_ENV, raising=False)
    else:
        monkeypatch.setenv(v2.ASK_ENV, val)
    assert v2.ask_enabled() is False
    for mode in ("index", "search"):
        monkeypatch.setenv(v2.TOOLS_ENV, mode)
        c = scripted(resp(text("Weekly it is.")))
        run(c)
        kw = c.calls[0]
        assert v2.ASK_TOOL not in json.dumps(kw["tools"]) and "ask_member" not in json.dumps(kw["system"])
        s = v2._start("switch to weekly", {"charts": []}, [], CAPS, None, None, None, None, None)
        assert s["ask"] is False


def test_off_the_tools_and_system_equal_the_builders_without_ask(monkeypatch):
    for mode in ("index", "search"):
        monkeypatch.setenv(v2.TOOLS_ENV, mode)
        off = v2._start("x", {"charts": []}, [], CAPS, None, None, None, None, None)
        _on(monkeypatch)
        on = v2._start("x", {"charts": []}, [], CAPS, None, None, None, None, None)
        monkeypatch.delenv(v2.ASK_ENV)
        assert [t for t in on["tools"] if t.get("name") != v2.ASK_TOOL] != []
        strip = lambda ts: [{k: v for k, v in t.items() if k != "cache_control"} for t in ts if t.get("name") != v2.ASK_TOOL]  # noqa: E731
        assert strip(on["tools"]) == strip(off["tools"])
        assert on["system"][0]["text"] == off["system"][0]["text"] + "\n\n" + v2.V2_ASK_RULE


@pytest.mark.parametrize("mode", ["index", "search"])
def test_on_the_tool_is_strict_in_the_fixed_prefix_with_one_cache_breakpoint(monkeypatch, mode):
    _on(monkeypatch)
    monkeypatch.setenv(v2.TOOLS_ENV, mode)
    s = v2._start("x", {"charts": []}, [], CAPS, None, None, None, None, None)
    names = [t.get("name") for t in s["tools"]]
    i = names.index(v2.ASK_TOOL)
    ask = s["tools"][i]
    assert ask["strict"] is True and "defer_loading" not in ask
    assert ask["input_schema"]["required"] == ["question", "choices"] and ask["input_schema"]["additionalProperties"] is False
    assert sum("cache_control" in t for t in s["tools"]) == 1
    if mode == "index":
        assert names[:2] == ["load_actions", v2.ASK_TOOL]
    else:
        assert all(t.get("defer_loading") for t in s["tools"][i + 1:]) and not any(t.get("defer_loading") for t in s["tools"][:i])


# ── an ask alone ends the turn as a clarify ───────────────────────────────────────────────────────
def test_an_ask_alone_ends_the_turn_as_a_clarify_with_its_choices(monkeypatch):
    _on(monkeypatch)
    c = scripted(resp(_ask("There's no TSLA chart on this board. Which chart do you mean?", ["Chart (SPY)", "Chart (QQQ)"])))
    out = run(c, message="change the TSLA chart to weekly")
    env = out["envelope"]
    assert env["disposition"] == "clarify" and env["ops"] == [] and env["reply"] == ""
    assert env["question"] == {"text": "There's no TSLA chart on this board. Which chart do you mean?", "choices": ["Chart (SPY)", "Chart (QQQ)"]}
    assert len(c.calls) == 1 and out["usage"]["rails"]["asks"] == 1 and out["paused"] is False


def test_choices_are_cleaned_deduped_and_capped(monkeypatch):
    _on(monkeypatch)
    raw = ["  A  ", "A", "", 7, None, "x" * 200] + [f"c{i}" for i in range(20)]
    out = run(scripted(resp(_ask("Which?" + " " * 3 + "q" * 900, raw))))
    q = out["envelope"]["question"]
    assert len(q["text"]) <= v2.MAX_ASK_CHARS
    assert q["choices"][0] == "A" and q["choices"].count("A") == 1
    assert len(q["choices"]) == v2.MAX_ASK_CHOICES and all(isinstance(x, str) and 0 < len(x) <= v2.MAX_CHOICE_CHARS for x in q["choices"])


def test_a_question_that_claims_work_with_nothing_run_follows_v1s_claim_rule(monkeypatch):
    _on(monkeypatch)
    claim = "I changed the chart to weekly. Which other chart should I change?"
    out = run(scripted(resp(_ask(claim, []))))
    assert out["envelope"]["question"]["text"] == turn._honest_question(claim)
    assert out["envelope"]["question"]["text"].startswith(turn.NOTHING_YET)


def test_steps_that_ran_before_the_ask_stay_done_and_listed(monkeypatch):
    _on(monkeypatch)
    c = scripted(resp(tool_use("load_actions", {"names": ["chart__setTimeframe"]}, "t0")),
                 resp(tool_use("chart__setTimeframe", {"target": "c1", "args": {"timeframe": "W"}}, "t1")),
                 resp(_ask("I made it weekly. Should the other charts change too?", ["Yes", "No"], "t2")))
    out = run(c, wait_step=waiter({"status": "done", "receipt": "Chart (SPY): timeframe D → W"}))
    env = out["envelope"]
    assert env["disposition"] == "clarify" and [s["status"] for s in env["steps"]] == ["done"]
    assert env["question"]["text"] == "I made it weekly. Should the other charts change too?"     # a change ran: left as asked


def test_an_ask_beside_a_step_is_a_tool_error_and_the_step_runs(monkeypatch):
    _on(monkeypatch)
    c = scripted(resp(tool_use("load_actions", {"names": ["chart__setTimeframe"]}, "t0")),
                 resp(tool_use("chart__setTimeframe", {"target": "c1", "args": {"timeframe": "W"}}, "t1"), _ask("Which?", [], "t2")),
                 resp(text("Done.")))
    out = run(c, wait_step=waiter({"status": "done", "receipt": "ok"}))
    assert out["envelope"]["disposition"] == "answer" and [s["status"] for s in out["envelope"]["steps"]] == ["done"]
    results = c.calls[2]["messages"][-1]["content"]
    err = [r for r in results if r.get("tool_use_id") == "t2"]
    assert err and err[0]["is_error"] is True and v2.ASK_NOT_ALONE in json.dumps(err[0])
    assert out["usage"]["rails"]["asks_refused"] == 1


def test_an_empty_question_is_told_and_the_loop_goes_on(monkeypatch):
    _on(monkeypatch)
    c = scripted(resp(_ask("   ", ["A"])), resp(text("Which chart do you mean?")))
    out = run(c)
    assert out["envelope"]["disposition"] == "answer" and len(c.calls) == 2
    assert v2.ASK_EMPTY in json.dumps(c.calls[1]["messages"][-1]["content"])


# ── no wording rule ─────────────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize("on", [False, True])
def test_a_prose_question_stays_an_answer(monkeypatch, on):
    if on:
        _on(monkeypatch)
    out = run(scripted(resp(text("Which chart do you mean, SPY or QQQ?"))))
    env = out["envelope"]
    assert env["disposition"] == "answer" and env["question"] is None and env["reply"] == "Which chart do you mean, SPY or QQQ?"


def test_flag_off_an_ask_member_call_is_an_unknown_action(monkeypatch):
    c = scripted(resp(_ask("Which?", ["A"])), resp(text("ok")))
    out = run(c)
    assert out["envelope"]["disposition"] == "answer"
    assert "unknown action" in json.dumps(c.calls[1]["messages"][-1]["content"])


# ── the stored turn ─────────────────────────────────────────────────────────────────────────────
def test_the_stored_v2_turn_keeps_the_question_text_for_the_next_turns_history(monkeypatch):
    rows = []
    monkeypatch.setattr(store, "add_turn", lambda uid, cid, role, text_, data=None: rows.append((role, text_, data)) or "t1")
    bg = types.SimpleNamespace(add_task=lambda *a, **k: None)
    q = {"text": "Which chart do you mean?", "choices": ["Chart (SPY)"]}
    out = {"envelope": {"disposition": "clarify", "reply": "", "question": q, "ops": [], "steps": []}, "usage": {}}
    rx._v2_finish("u", "c", out, False, bg)
    assert rows[-1][1] == "Which chart do you mean?"
    hist = turn.history_messages([{"role": "member", "text": "change the TSLA chart"}, {"role": "agent", "text": rows[-1][1], "data": rows[-1][2]}])
    assert hist[-1] == {"role": "assistant", "content": "Which chart do you mean?"}
    # an answer stores its reply, as before
    rx._v2_finish("u", "c", {"envelope": {"disposition": "answer", "reply": "Weekly it is.", "question": None, "ops": []}, "usage": {}}, False, bg)
    assert rows[-1][1] == "Weekly it is."


# ── review (blind) P5 / P15 / R2-R3 ───────────────────────────────────────────────────────────────
def test_an_ask_FIRST_beside_a_step_is_a_tool_error_and_the_step_runs(monkeypatch):
    _on(monkeypatch)
    c = scripted(resp(tool_use("load_actions", {"names": ["chart__setTimeframe"]}, "t0")),
                 resp(_ask("Which?", ["A"], "t1"), tool_use("chart__setTimeframe", {"target": "c1", "args": {"timeframe": "W"}}, "t2")),
                 resp(text("Done.")))
    out = run(c, wait_step=waiter({"status": "done", "receipt": "ok"}))
    env = out["envelope"]
    assert env["disposition"] == "answer" and env["question"] is None
    assert [s["status"] for s in env["steps"]] == ["done"]
    err = [r for r in c.calls[2]["messages"][-1]["content"] if r.get("tool_use_id") == "t1"]
    assert err and err[0]["is_error"] is True and v2.ASK_NOT_ALONE in json.dumps(err[0])
    assert out["usage"]["rails"]["asks_refused"] == 1 and "asks" not in out["usage"]["rails"]


def test_after_a_query_only_step_a_claiming_question_still_follows_the_claim_rule(monkeypatch):
    _on(monkeypatch)
    claim = "I changed the screen to weekly. Which list should I save it to?"
    c = scripted(resp(tool_use("load_actions", {"names": ["screener__run"]}, "t0")),
                 resp(tool_use("screener__run", {"target": "sc", "args": {"show": None}}, "t1")),
                 resp(_ask(claim, [], "t2")))
    out = run(c, wait_step=waiter({"status": "query", "result": "3 rows"}), message="run my screen")
    env = out["envelope"]
    assert [s["status"] for s in env["steps"]] == ["query"]
    assert env["question"]["text"] == turn._honest_question(claim) != claim


def test_the_v2_telemetry_says_clarify_and_clarified_only_for_a_clarify(monkeypatch):
    monkeypatch.setattr(store, "add_turn", lambda *a, **k: "t1")
    tasks = []
    bg = types.SimpleNamespace(add_task=lambda fn, *a, **k: tasks.append(a))
    q = {"text": "Which chart?", "choices": []}
    rx._v2_finish("u", "c", {"envelope": {"disposition": "clarify", "reply": "", "question": q, "ops": [], "steps": []}, "usage": {}}, False, bg)
    rx._v2_finish("u", "c", {"envelope": {"disposition": "answer", "reply": "ok", "question": None, "ops": [], "steps": []}, "usage": {}}, False, bg)
    t_clarify, t_answer = tasks[0][2], tasks[1][2]
    assert (t_clarify["disposition"], t_clarify["clarified"]) == ("clarify", True)
    assert (t_answer["disposition"], t_answer["clarified"]) == ("answer", False)


def test_a_query_step_the_browser_reports_done_is_still_no_change_for_the_claim_rule(monkeypatch):
    """review P15: a step's status comes from the browser (a query step may come back "done"); only a NON-query step that is
    done counts as a change, so a claiming question after it still follows v1's claim rule."""
    _on(monkeypatch)
    claim = "I changed the screen to weekly. Which list should I save it to?"
    c = scripted(resp(tool_use("load_actions", {"names": ["screener__run"]}, "t0")),
                 resp(tool_use("screener__run", {"target": "sc", "args": {"show": None}}, "t1")),
                 resp(_ask(claim, [], "t2")))
    out = run(c, wait_step=waiter({"status": "done", "receipt": "3 rows"}), message="run my screen")
    env = out["envelope"]
    assert [(s["mode"], s["status"]) for s in env["steps"]] == [("query", "done")]
    assert env["question"]["text"] == turn._honest_question(claim) != claim
