"""Planner v2: honest completion, continuity and the last round (C:/w/pl-notes/V2-FUNDAMENTALS-1208.md, gaps 1/2/4).

Every model reply is SCRIPTED and every browser result is scripted: no network, no key, no paid call. Pins:
  * HONEST COMPLETION: one fixed "Not done:" sentence per refused / failed / timed-out (action, target), from UCT's own
    refusal text (browser) or a fixed reason (server refusals the member never saw), in envelope.not_done; a later
    completed step of the same action on the same target (or after a no-ref target) resolves it; a declined card is not listed;
  * the LAST allowed round sends tool_choice none (the model writes its own reply); a round cap reached on refusals says so;
  * a timeout settles the results that came back before it;
  * CONTINUITY: v2 step events carry the chat id; v1's conversation_memory paragraph is ONE shared constant.
Scenario names (S1, S2b, S3, S3b, S4) are the probe's (C:/w/pl-notes/V2FUND-1208/probe_server.py)."""
from __future__ import annotations

import json
import threading
import time
import types

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.routers import uct_agent as rx
from api.services import daily_counters, narrative_cost_guard
from api.services.uct_agent import budget, limits, store, turn, turn_v2 as v2

ADMIN = {"id": "38c023cf-0e81-4187-aa43-ac51a751a00a", "plan": "pro", "role": "admin"}
ARGS = lambda props: {"type": "object", "properties": props, "required": list(props), "additionalProperties": False}  # noqa: E731
CAPS = [
    {"name": "chart.setTimeframe", "domain": "chart", "target": "chart", "summary": "Change the timeframe.", "hints": None, "risk": "local",
     "reversible": True, "undo": "exact", "args": ARGS({"timeframe": {"type": "string", "enum": ["D", "W", "M"]}})},
    {"name": "chart.setType", "domain": "chart", "target": "chart", "summary": "Change the chart type.", "hints": None, "risk": "local",
     "reversible": True, "undo": "exact", "args": ARGS({"type": {"type": "string", "enum": ["candles", "bars", "line"]}})},
    {"name": "indicator.add", "domain": "indicator", "target": "chart", "summary": "Add an indicator.", "hints": None, "risk": "local",
     "reversible": True, "undo": "exact", "args": ARGS({"defId": {"type": "string"}})},
    {"name": "watchlist.create", "domain": "watchlist", "target": "watchlistLibrary", "summary": "Create a saved watchlist.", "hints": None,
     "risk": "confirm", "reversible": False, "undo": "none", "args": ARGS({"name": {"type": "string"}, "as": {"type": ["string", "null"]}})},
    {"name": "study.run", "domain": "study", "target": "screener", "summary": "Run a study.", "hints": None, "risk": "local",
     "reversible": True, "undo": "none", "query": True, "args": ARGS({"q": {"type": "string"}})},
]
CTX = {"surface": "charts", "charts": [{"ref": "c1", "label": "Chart (SPY)"}, {"ref": "c2", "label": "Chart (QQQ)"}],
       "watchlists": [{"ref": "wl", "label": "Watchlists"}], "screener": [{"ref": "sc", "label": "Screener"}]}
DONE = {"status": "done", "receipt": "ok"}
NONE = {"type": "none"}


def tu(name, inp, i=0):
    return types.SimpleNamespace(type="tool_use", id=f"tu{i}", name=name, input=inp)


def tx(s):
    return types.SimpleNamespace(type="text", text=s)


def R(*b):
    stop = "end_turn" if all(x.type == "text" for x in b) else "tool_use"
    return types.SimpleNamespace(content=list(b), stop_reason=stop, usage=types.SimpleNamespace(
        input_tokens=1000, output_tokens=50, cache_read_input_tokens=0, cache_creation_input_tokens=0))


def model(*rs, final=None):
    """Scripted rounds. `final`: what a model that HONOURS tool_choice none writes on the last round (None: ignores it)."""
    calls = []

    def c(**kw):
        calls.append(kw)
        if final is not None and kw.get("tool_choice") == NONE:
            return R(tx(final))
        return rs[min(len(calls), len(rs)) - 1]
    c.calls = calls
    return c


def waiter(*res):
    seen = []

    def w(sid):
        seen.append(sid)
        r = res[min(len(seen), len(res)) - 1]
        return None if r is None else {"id": sid, **r}
    return w


def run(c, w, groups=False, **kw):
    return v2.run_turn_v2(message="do it", context=CTX, history=[], capabilities=CAPS, caller=c, meter=None,
                          on_event=lambda e: None, wait_step=w, step_groups=groups, **kw)


def load(*names):
    return R(tu("load_actions", {"names": list(names)}, 0))


def step(name, target, args, i):
    return tu(name, {"target": target, "args": args}, i)


def statuses(out):
    return [(s["action"], s["target"], s["status"]) for s in out["envelope"]["steps"]]


@pytest.fixture(autouse=True)
def _flags(monkeypatch):
    monkeypatch.setenv(v2.PLANNER_ENV, "v2")
    for k in (v2.ROUNDS_ENV, v2.TURN_USD_ENV, v2.TOOLS_ENV, "UCT_AGENT_EFFORT"):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setattr(turn, "_record_cost", lambda r: 0.0)


# ── the last round ────────────────────────────────────────────────────────────────────────────
def test_S1_the_LAST_round_sends_tool_choice_none_and_the_model_writes_its_own_reply():
    c = model(load("chart__setTimeframe"), *[R(step("chart__setTimeframe", "c1", {"timeframe": "W"}, i)) for i in range(1, 6)],
              final="Four of the five are done; ask me for the last one.")
    out = run(c, waiter(DONE))
    assert len(c.calls) == v2.DEFAULT_ROUNDS
    assert [k.get("tool_choice") for k in c.calls] == [None] * 5 + [NONE]
    assert out["envelope"]["reply"] == "Four of the five are done; ask me for the last one." and out["usage"].get("stopped") is None
    assert [s["status"] for s in out["envelope"]["steps"]] == ["done"] * 4 and "not_done" not in out["envelope"]


def test_the_first_round_never_gets_tool_choice_even_when_it_is_the_only_one(monkeypatch):
    monkeypatch.setenv(v2.ROUNDS_ENV, "1")
    c = model(load("chart__setTimeframe"), final="never")
    out = run(c, waiter(DONE))
    assert "tool_choice" not in c.calls[0] and out["envelope"]["reply"] == v2.ROUND_LIMIT


def test_S1_a_model_that_ignores_tool_choice_after_DONE_steps_still_gets_the_plain_round_limit():
    c = model(load("chart__setTimeframe"), *[R(step("chart__setTimeframe", "c1", {"timeframe": "W"}, i)) for i in range(1, 6)])
    out = run(c, waiter(DONE))
    assert out["envelope"]["reply"] == v2.ROUND_LIMIT and out["usage"]["stopped"] == "round_limit"


def test_an_EMPTY_last_round_reply_is_the_round_limit_sentence_never_blank():
    c = model(load("chart__setType"), *[R(step("chart__setType", "c1", {"type": "bogus"}, i)) for i in range(1, 6)], final="")
    out = run(c, waiter(DONE))
    assert out["envelope"]["reply"] == v2.ROUND_LIMIT_REFUSED


def test_S4_a_retry_loop_on_a_refused_call_ends_with_the_REAL_reason_and_one_not_done_line():
    bad = [R(step("chart__setType", "c1", {"type": "bogus"}, i)) for i in range(1, 9)]
    out = run(model(load("chart__setType"), *bad), waiter(DONE))          # ignores tool_choice: the fallback sentence
    assert out["envelope"]["reply"] == v2.ROUND_LIMIT_REFUSED and out["usage"]["stopped"] == "round_limit"
    assert out["envelope"]["not_done"] == [f"Not done: Change the chart type — {v2.NOT_DONE_ARGS}."]
    out = run(model(load("chart__setType"), *bad, final="That chart type isn't available."), waiter(DONE))
    assert out["envelope"]["reply"] == "That chart type isn't available."
    assert out["envelope"]["not_done"] == [f"Not done: Change the chart type — {v2.NOT_DONE_ARGS}."]


# ── timeouts ──────────────────────────────────────────────────────────────────────────────────
def _three():
    return model(load("chart__setTimeframe", "chart__setType"),
                 R(step("chart__setTimeframe", "c1", {"timeframe": "W"}, 1), step("chart__setType", "c1", {"type": "bars"}, 2),
                   step("chart__setTimeframe", "c2", {"timeframe": "W"}, 3)), R(tx("x")))


def test_S2b_a_GROUP_timeout_settles_the_results_that_came_back_and_lists_what_did_not():
    out = run(_three(), waiter(DONE, None, DONE), groups=True)
    assert out["envelope"]["reply"] == v2.STEP_TIMEOUT
    assert statuses(out) == [("chart.setTimeframe", "c1", "done"), ("chart.setType", "c1", "timeout"), ("chart.setTimeframe", "c2", "sent")]
    assert out["envelope"]["not_done"] == [f"Not done: Change the chart type — {v2.NOT_DONE_TIMEOUT}.",
                                           f"Not done: Change the timeframe — {v2.NOT_DONE_TIMEOUT}."]


def test_a_timeout_after_a_REFUSED_group_member_keeps_its_own_refusal():
    out = run(_three(), waiter({"status": "refused", "refusal": "that chart is locked"}, None), groups=True)
    assert statuses(out)[0] == ("chart.setTimeframe", "c1", "refused")
    assert out["envelope"]["not_done"][0] == "Not done: Change the timeframe — that chart is locked."


# ── honest completion ─────────────────────────────────────────────────────────────────────────
def test_S3_a_BROWSER_refusal_gets_a_not_done_line_from_UCTs_own_text_beside_the_models_claim():
    c = model(load("chart__setTimeframe", "indicator__add"), R(step("chart__setTimeframe", "c1", {"timeframe": "W"}, 1)),
              R(step("indicator__add", "c1", {"defId": "sma"}, 2)), R(tx("Switched SPY to weekly and added the 50 SMA.")))
    out = run(c, waiter(DONE, {"status": "refused", "refusal": "that chart cannot take indicators"}))
    assert out["envelope"]["reply"] == "Switched SPY to weekly and added the 50 SMA."
    assert out["envelope"]["not_done"] == ["Not done: Add an indicator — that chart cannot take indicators."]


def test_a_FAILED_step_without_a_refusal_uses_its_receipt_and_never_the_timeout_words():
    c = model(load("indicator__add"), R(step("indicator__add", "c1", {"defId": "sma"}, 1)), R(tx("ok")))
    out = run(c, waiter({"status": "failed", "receipt": "the chart errored"}))
    assert out["envelope"]["not_done"] == ["Not done: Add an indicator — the chart errored."]


def test_S3b_a_SERVER_refusal_the_member_never_saw_reaches_them_as_a_not_done_line():
    c = model(load("chart__setTimeframe", "indicator__add"),
              R(step("chart__setTimeframe", "c1", {"timeframe": "W"}, 1), step("indicator__add", "c7", {"defId": "sma"}, 2)),
              R(tx("Switched SPY to weekly and added the 50 SMA.")))
    out = run(c, waiter(DONE))
    assert statuses(out) == [("chart.setTimeframe", "c1", "done")]
    assert out["envelope"]["not_done"] == [f"Not done: Add an indicator — {v2.NOT_DONE_TARGET}."]


def test_the_STEP_LIMIT_refusal_is_listed():
    uses = [step("chart__setTimeframe", "c1", {"timeframe": "W"}, i) for i in range(13)]
    out = run(model(R(*uses), R(tx("done"))), waiter(DONE))
    assert out["envelope"]["not_done"] == [f"Not done: Change the timeframe — {v2.NOT_DONE_STEP_LIMIT}."]


def _state():
    return v2._start("do it for the last 3 months", CTX, [], CAPS, None, None, None, None, None)


def test_the_RESEARCH_and_STUDY_DATES_server_refusals_are_noted(monkeypatch):
    st = _state()
    st["researched"] = True
    item = v2._prepare(st, {"id": "u1", "name": "chart__setTimeframe", "input": {"target": "c1", "args": {"timeframe": "W"}}}, None)
    assert item[0] == "result" and item[1]["is_error"] is True
    assert st["server_refused"][-1] == {"at": 0, "round": 0, "action": "chart.setTimeframe", "target": "c1", "why": v2.NOT_DONE_RESEARCH}
    from api.services.uct_agent import date_bounds
    monkeypatch.setattr(date_bounds, "plan_problem", lambda *a, **k: "your words name a period the study does not cover")
    st = _state()
    item = v2._prepare(st, {"id": "u2", "name": "study__run", "input": {"target": "sc", "args": {"q": "x"}}}, None)
    assert item[0] == "result" and st["server_refused"][-1]["why"] == v2.NOT_DONE_DATES
    assert v2.not_done_lines(st) == [f"Not done: Run a study — {v2.NOT_DONE_DATES}."]


def test_a_CORRECTED_retry_resolves_the_line_but_a_different_valid_target_does_not():
    # args off schema on c1, then the same action done on c1: resolved
    out = run(model(load("chart__setTimeframe"), R(step("chart__setTimeframe", "c1", {"timeframe": "weekly"}, 1)),
                    R(step("chart__setTimeframe", "c1", {"timeframe": "W"}, 2)), R(tx("Weekly."))), waiter(DONE))
    assert "not_done" not in out["envelope"]
    # a target that is no ref at all, then the action done on a real chart: resolved (the model's correction)
    out = run(model(load("chart__setTimeframe"), R(step("chart__setTimeframe", "c9", {"timeframe": "W"}, 1)),
                    R(step("chart__setTimeframe", "c1", {"timeframe": "W"}, 2)), R(tx("Weekly."))), waiter(DONE))
    assert "not_done" not in out["envelope"]
    # refused by the browser on c2, then done on c1: c2 is still not done
    out = run(model(load("chart__setTimeframe"), R(step("chart__setTimeframe", "c2", {"timeframe": "W"}, 1)),
                    R(step("chart__setTimeframe", "c1", {"timeframe": "W"}, 2)), R(tx("Both weekly."))),
              waiter({"status": "refused", "refusal": "that chart is locked"}, DONE))
    assert out["envelope"]["not_done"] == ["Not done: Change the timeframe — that chart is locked."]
    # done on c1 BEFORE the refusal on c1: an earlier success never resolves a later refusal
    out = run(model(load("chart__setTimeframe"), R(step("chart__setTimeframe", "c1", {"timeframe": "W"}, 1)),
                    R(step("chart__setTimeframe", "c1", {"timeframe": "M"}, 2)), R(tx("Monthly."))),
              waiter(DONE, {"status": "refused", "refusal": "no monthly data"}))
    assert out["envelope"]["not_done"] == ["Not done: Change the timeframe — no monthly data."]


def test_the_same_action_and_target_is_said_ONCE_and_at_most_six_lines():
    st = _state()
    for i in range(3):
        v2._note_refused(st, st["caps"]["chart.setType"], "c1", v2.NOT_DONE_ARGS)
    assert v2.not_done_lines(st) == [f"Not done: Change the chart type — {v2.NOT_DONE_ARGS}."]
    st["valid_refs"] |= {f"x{i}" for i in range(10)}      # ten REAL targets (a no-ref one would be superseded by the next try)
    for i in range(10):
        v2._note_refused(st, st["caps"]["chart.setType"], f"x{i}", v2.NOT_DONE_TARGET)
    assert len(v2.not_done_lines(st)) == v2.MAX_NOT_DONE


def _paused_create():
    c = model(load("watchlist__create"), R(step("watchlist__create", "wl", {"name": "Momentum", "as": None}, 1)), R(tx("Okay.")))
    out = run(c, waiter({"status": "proposed"}))
    assert out["paused"] is True
    return c, out


def test_a_DECLINED_card_is_the_members_own_choice_never_a_not_done_line_but_a_FAILED_one_is():
    c, out = _paused_create()
    fin = v2.run_turn_v2(message="", context={}, history=[], caller=c, resume=out["state"],
                         resume_result={"status": "refused", "refusal": "the member dismissed the card"})
    assert fin["envelope"]["steps"][0]["status"] == "refused" and "not_done" not in fin["envelope"]
    c, out = _paused_create()
    fin = v2.run_turn_v2(message="", context={}, history=[], caller=c, resume=out["state"],
                         resume_result={"status": "failed", "refusal": "the save did not go through"})
    assert fin["envelope"]["not_done"] == ["Not done: Create a saved watchlist — the save did not go through."]


# ── continuity ────────────────────────────────────────────────────────────────────────────────
def test_the_conversation_memory_paragraph_is_ONE_shared_constant_inside_v1s_prompt():
    # (its v2 inclusion waits on the flagship $ growth room, an owner number: tests/test_uct_agent_v2_cost_measure.py; the
    # inclusion commit is on agent/pl/v2-fund-memrule)
    rule = turn.CONVERSATION_MEMORY_RULE
    assert rule.startswith("<workspace_context> may carry `conversation_memory`") and "question_set_aside" in rule
    assert turn._SYSTEM_TAIL.count(rule) == 1


@pytest.fixture
def app(monkeypatch):
    store._reset_for_tests()
    budget._reset_for_test()
    limits._reset_for_test()
    daily_counters.clear()
    narrative_cost_guard._reset_for_test(turn.COST_SURFACE)
    monkeypatch.setattr(budget, "site_spend_usd", lambda: (0.0, 15.0))
    monkeypatch.setattr(rx, "is_paid_user", lambda u: True)
    from api.middleware.auth_middleware import get_current_user_with_plan
    a = FastAPI()
    a.include_router(rx.router)
    a.state.user = ADMIN
    a.dependency_overrides[get_current_user_with_plan] = lambda: a.state.user
    yield a
    budget._reset_for_test()
    limits._reset_for_test()
    daily_counters.clear()


def test_CONTINUITY_every_v2_step_event_names_the_turns_chat_and_only_step_events_change(app, monkeypatch):
    c = model(R(step("chart__setTimeframe", "c1", {"timeframe": "W"}, 1)), R(tx("Weekly now.")))
    monkeypatch.setattr(turn, "_default_caller", c)
    client = TestClient(app)

    def browser():
        for _ in range(200):
            with rx._V2_LOCK:
                tokens = list(rx._V2_STEPS)
            if tokens:
                client.post("/api/agent/turn/step", json={"turnId": tokens[0], "id": "s1", "status": "done", "receipt": "Weekly"})
                return
            time.sleep(0.02)
    th = threading.Thread(target=browser)
    th.start()
    r = client.post("/api/agent/turn/stream", json={"message": "switch to weekly", "context": CTX, "capabilities": CAPS})
    th.join(10)
    ev = [json.loads(line[6:]) for line in r.text.split("\n") if line.startswith("data: ")]
    final = ev[-1]
    steps = [e for e in ev if e["t"] == "step"]
    assert final["t"] == "final" and final["conversationId"] and len(steps) == 1
    assert steps[0]["conversationId"] == final["conversationId"]
    seen = []
    rx._with_conversation(seen.append, "ac_9")({"t": "paused", "id": "s1"})
    rx._with_conversation(seen.append, "ac_9")({"t": "step", "id": "s1"})
    assert seen == [{"t": "paused", "id": "s1"}, {"t": "step", "id": "s1", "conversationId": "ac_9"}]


# ── AUDIT-2 HOLD 12-08 (H12 / H17 / H18 / H23) ────────────────────────────────────────────────
def test_H12_ONE_line_per_thing_asked_with_the_FINAL_reason_a_no_ref_attempt_is_superseded_by_the_retry():
    # the model named no real ref (server refusal), then retried on a real chart, which the browser refused: the member
    # sees ONE line, the browser's reason for the retry
    c = model(load("indicator__add"), R(step("indicator__add", "c7", {"defId": "sma"}, 1)),
              R(step("indicator__add", "c1", {"defId": "sma"}, 2)), R(tx("ok")))
    out = run(c, waiter({"status": "refused", "refusal": "that chart cannot take indicators"}))
    assert out["envelope"]["not_done"] == ["Not done: Add an indicator — that chart cannot take indicators."]


def test_H12_reverse_two_refusals_on_two_DIFFERENT_valid_targets_stay_TWO_lines():
    c = model(load("chart__setTimeframe"), R(step("chart__setTimeframe", "c1", {"timeframe": "W"}, 1)),
              R(step("chart__setTimeframe", "c2", {"timeframe": "W"}, 2)), R(tx("ok")))
    out = run(c, waiter({"status": "refused", "refusal": "the left chart is locked"}, {"status": "refused", "refusal": "the right chart is locked"}))
    assert out["envelope"]["not_done"] == ["Not done: Change the timeframe — the left chart is locked.",
                                           "Not done: Change the timeframe — the right chart is locked."]


def test_H12_the_same_target_refused_twice_is_ONE_line_with_the_LATEST_reason():
    c = model(load("chart__setTimeframe"), R(step("chart__setTimeframe", "c1", {"timeframe": "W"}, 1)),
              R(step("chart__setTimeframe", "c1", {"timeframe": "M"}, 2)), R(tx("ok")))
    out = run(c, waiter({"status": "refused", "refusal": "no weekly data"}, {"status": "refused", "refusal": "no monthly data"}))
    assert out["envelope"]["not_done"] == ["Not done: Change the timeframe — no monthly data."]


def test_H17_a_DECLINED_card_of_SEVERAL_steps_lists_none_of_them():
    c = model(load("chart__setTimeframe"),
              R(step("chart__setTimeframe", "c1", {"timeframe": "W"}, 1), step("chart__setTimeframe", "c2", {"timeframe": "W"}, 2)), R(tx("Okay.")))
    out = run(c, waiter({"status": "proposed"}), groups=True)
    assert out["paused"] is True and len(out["state"]["awaiting"]["others"]) == 1
    fin = v2.run_turn_v2(message="", context={}, history=[], caller=c, resume=out["state"],
                         resume_result={"status": "refused", "refusal": "the member dismissed the card"})
    assert [s["status"] for s in fin["envelope"]["steps"]] == ["refused", "refused"] and "not_done" not in fin["envelope"]


def test_H18_a_round_cap_on_a_MIXED_last_round_is_the_plain_round_limit():
    mixed = [R(step("chart__setType", "c1", {"type": "bogus"}, i), step("chart__setTimeframe", "c1", {"timeframe": "W"}, 100 + i)) for i in range(1, 8)]
    out = run(model(load("chart__setType", "chart__setTimeframe"), *mixed), waiter(DONE))
    assert out["usage"]["stopped"] == "round_limit" and out["envelope"]["reply"] == v2.ROUND_LIMIT


def test_H23_a_group_timeout_keeps_a_PROPOSED_member_proposed_and_never_lists_it():
    out = run(_three(), waiter({"status": "proposed"}, None), groups=True)
    assert statuses(out) == [("chart.setTimeframe", "c1", "proposed"), ("chart.setType", "c1", "timeout"), ("chart.setTimeframe", "c2", "sent")]
    assert out["envelope"]["not_done"] == [f"Not done: Change the chart type — {v2.NOT_DONE_TIMEOUT}.",
                                           f"Not done: Change the timeframe — {v2.NOT_DONE_TIMEOUT}."]


# ── AUDIT-2 HOLD S1 (12-09): a retry is a LATER round, never a parallel call ───────────────────
def test_S1_a_bad_ref_beside_a_done_call_of_the_same_action_in_the_SAME_round_is_listed():
    # "weekly on A and B": B named no real ref (server refusal), A done, both in ONE round, and no retry: B is not done
    c = model(load("chart__setTimeframe"),
              R(step("chart__setTimeframe", "c1", {"timeframe": "W"}, 1), step("chart__setTimeframe", "c7", {"timeframe": "W"}, 2)),
              R(tx("Both weekly.")))
    out = run(c, waiter(DONE))
    assert statuses(out) == [("chart.setTimeframe", "c1", "done")]
    assert out["envelope"]["not_done"] == [f"Not done: Change the timeframe — {v2.NOT_DONE_TARGET}."]
    # the bad ref FIRST in the response (server_refused at 0, then the done call after it, in the same round): still listed
    c = model(load("chart__setTimeframe"),
              R(step("chart__setTimeframe", "c7", {"timeframe": "W"}, 1), step("chart__setTimeframe", "c1", {"timeframe": "W"}, 2)),
              R(tx("Both weekly.")))
    out = run(c, waiter(DONE))
    assert out["envelope"]["not_done"] == [f"Not done: Change the timeframe — {v2.NOT_DONE_TARGET}."]


def test_S1_a_bad_ref_retried_in_the_NEXT_round_is_decided_by_the_retry():
    # done retry → no line
    out = run(model(load("chart__setTimeframe"), R(step("chart__setTimeframe", "c7", {"timeframe": "W"}, 1)),
                    R(step("chart__setTimeframe", "c1", {"timeframe": "W"}, 2)), R(tx("Weekly."))), waiter(DONE))
    assert "not_done" not in out["envelope"]
    # browser-refused retry → ONE line, the browser's reason (the H12 pin covers the indicator case too)
    out = run(model(load("chart__setTimeframe"), R(step("chart__setTimeframe", "c7", {"timeframe": "W"}, 1)),
                    R(step("chart__setTimeframe", "c1", {"timeframe": "W"}, 2)), R(tx("Weekly."))),
              waiter({"status": "refused", "refusal": "that chart is locked"}))
    assert out["envelope"]["not_done"] == ["Not done: Change the timeframe — that chart is locked."]
# ── OWNER 12-09: the short v2 conversation_memory rule (since agent/pl/v2-model-facing: under UCT_AGENT_V2_TARGETING_RULE_ENABLED=1) ──
def test_the_SHORT_memory_rule_is_in_every_v2_system_prompt_both_layouts_exactly_once(monkeypatch):
    monkeypatch.setenv(v2.TARGETING_RULE_ENV, "1")
    rule = v2.V2_MEMORY_RULE
    assert rule.startswith("MEMORY. <workspace_context>.conversation_memory") and len(rule.encode()) == 519
    for needle in ("symbols_in_order", "subject_chart", "last_change", "recent_indicators", "recent_corrections", "question_set_aside"):
        assert needle in rule
    assert v2._start("hi", CTX, [], CAPS, None, None, None, None, None)["system"][0]["text"].count(rule) == 1
    monkeypatch.setenv(v2.TOOLS_ENV, "search")
    assert v2._start("hi", CTX, [], CAPS, None, None, None, None, None)["system"][0]["text"].count(rule) == 1
    assert turn.CONVERSATION_MEMORY_RULE not in v2.V2_SYSTEM          # v2 carries its own short wording, not v1's paragraph


def test_a_turn_WITH_conversation_memory_sends_the_rule_and_the_memory_a_turn_WITHOUT_it_keeps_the_same_system_prefix(monkeypatch):
    monkeypatch.setenv(v2.TARGETING_RULE_ENV, "1")
    mem = {**CTX, "conversation_memory": {"subject_chart": "c1", "recent_results": [{"set": "latest", "symbols_in_order": ["AAA", "BBB"]}]}}
    c1, c2 = model(R(tx("ok"))), model(R(tx("ok")))
    v2.run_turn_v2(message="the second one", context=mem, history=[], capabilities=CAPS, caller=c1, meter=None)
    v2.run_turn_v2(message="hi", context=CTX, history=[], capabilities=CAPS, caller=c2, meter=None)
    with_mem, without = c1.calls[0], c2.calls[0]
    assert v2.V2_MEMORY_RULE in with_mem["system"][0]["text"] and "conversation_memory" in json.dumps(with_mem["messages"])
    # the rule is a FIXED part of the prompt (the cached prefix is the same with or without memory): not conditional
    assert with_mem["system"] == without["system"] and "conversation_memory" not in json.dumps(without["messages"])
