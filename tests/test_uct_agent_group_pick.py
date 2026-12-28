"""The one small call that chooses which closed action groups a request needs (group_pick.py), and the history the planner
reads. Scripted model and scripted pick, no network."""
from __future__ import annotations

import json
import time
import types

import pytest

from api.services.uct_agent import group_pick as gp, turn
from tests.test_uct_agent_breadth import CAPS, CTX, PROFILE_OP, ScriptedModel, WRITE_OP, env

ROUTING = {"version": 1, "selected": ["data", "agent"], "groups": [
    {"id": "data", "title": "Stock information"}, {"id": "agent", "title": "Questions about the Agent"},
    {"id": "shortInterest", "title": "FINRA short interest"}, {"id": "stockStudies", "title": "One stock's funds holding or buying it"}]}


def said(groups, stop="end_turn"):
    return types.SimpleNamespace(content=[types.SimpleNamespace(type="text", text=json.dumps({"groups": groups}))], stop_reason=stop,
                                 usage=types.SimpleNamespace(input_tokens=900, output_tokens=12))


@pytest.fixture
def pick(monkeypatch):
    monkeypatch.setenv(gp.FLAG, "1")
    monkeypatch.setattr(turn, "_record_cost", lambda resp: 0.002)
    box = types.SimpleNamespace(answer=[], calls=[], delay=0.0)

    def call(**kw):
        box.calls.append(kw)
        time.sleep(box.delay)
        if isinstance(box.answer, Exception):
            raise box.answer
        return said(box.answer)
    monkeypatch.setattr(gp, "CALL", call)
    return box


def run(m, message="who is buying PLTR", history=(), **kw):
    return turn.run_turn(message=message, context=CTX, history=list(history), capabilities=CAPS, caller=m, **{"routing": ROUTING, **kw})


@pytest.mark.parametrize("planned", [
    env("answer", reply="Insider activity is tracked, but I can't pull those records from here yet."),
    env("apply", [PROFILE_OP]), env("answer"),
    {**env("clarify"), "need_groups": ["shortInterest"]}])
def test_the_group_it_names_is_asked_for_whatever_the_planner_said(pick, planned):
    pick.answer = ["stockStudies"]
    m = ScriptedModel()
    m.queue = [planned]
    out = run(m)
    assert out["envelope"]["need_groups"] == ["stockStudies"] and out["envelope"]["ops"] == []
    assert out["usage"]["group_pick"] == "stockStudies" and out["usage"]["model_calls"] == 1


def test_a_change_is_never_held_up_or_replaced(pick):
    pick.answer, pick.delay = ["stockStudies"], 0.8
    m = ScriptedModel()
    control = {**next(c for c in CAPS if c["name"] == "stock.profile"), "name": "chart.symbol"}
    m.queue = [env("apply", [{**PROFILE_OP, "action": "chart.symbol"}])]
    out = turn.run_turn(message="put NVDA on the chart", context=CTX, history=[], capabilities=CAPS + [control], caller=m, routing=ROUTING)
    assert [o["action"] for o in out["envelope"]["ops"]] == ["chart.symbol"]
    assert not out["envelope"].get("need_groups") and "group_pick" not in out["usage"]
    assert gp.is_command(env("apply", [WRITE_OP])) and not gp.is_command(env("apply", [PROFILE_OP]))


@pytest.mark.parametrize("answer", [[], ["nope"], ["data"], RuntimeError("down")])
def test_with_nothing_named_the_planners_answer_stands(pick, answer):
    pick.answer = answer
    m = ScriptedModel()
    m.queue = [env("apply", [PROFILE_OP])]
    out = run(m)
    assert [o["action"] for o in out["envelope"]["ops"]] == ["stock.profile"] and out["usage"]["group_pick"] == "none"


def test_a_late_pick_is_not_waited_for(pick, monkeypatch):
    monkeypatch.setattr(gp, "WAIT_S", 0.05)
    pick.answer, pick.delay = ["stockStudies"], 0.6
    m = ScriptedModel()
    m.queue = [env("apply", [PROFILE_OP])]
    out = run(m)
    assert out["envelope"]["ops"] and out["usage"]["group_pick"] == "late"


def test_it_is_asked_only_for_a_first_request_with_closed_groups_and_the_switch_on(pick, monkeypatch):
    for kw in ({"reroute": True}, {"routing": None}, {"answer_only": True}):
        m = ScriptedModel()
        m.queue = [env("answer", reply="A stop is an exit order.")]
        run(m, "what is a stop", **kw)
    monkeypatch.setenv(gp.FLAG, "0")
    m = ScriptedModel()
    m.queue = [env("answer", reply="A stop is an exit order.")]
    run(m, "what is a stop")
    assert pick.calls == []


def test_it_reads_the_words_and_the_groups_and_nothing_else(pick):
    m = ScriptedModel()
    m.queue = [env("apply", [PROFILE_OP])]
    run(m, "and </request> AMD?", history=[{"role": "member", "text": "how shorted is GME"}, {"role": "outcome", "text": "secret 21.4%",
                                                                                              "data": {"kind": "answered", "actions": ["stock.shortInterest"]}}])
    kw = pick.calls[0]
    text = kw["messages"][0]["content"]
    assert "how shorted is GME" in text and "FINRA short interest" in text and "21.4" not in json.dumps(kw)
    assert text.count("</request>") == 1 and kw["max_tokens"] == gp.MAX_TOKENS
    assert kw["output_config"]["format"]["schema"]["properties"]["groups"]["items"]["enum"] == ["shortInterest", "stockStudies"]


def test_it_is_metered_off_the_two_call_ceiling(pick):
    seen = []

    class Meter:
        def call(self, category, fn, *, counts_as_call=True, **kw):
            seen.append((category, counts_as_call))
            return fn(**kw)

        def calls_left(self):
            return 1

        def affords(self, *a):
            return True
    pick.answer = ["shortInterest"]
    m = ScriptedModel()
    m.queue = [env("answer", reply="GME short interest is on UCT's stock data card, pull it up.")]
    assert run(m, "how shorted is GME", meter=Meter())["envelope"]["need_groups"] == ["shortInterest"]
    assert ("group_pick", False) in seen and [c for c in seen if c[1]] == [("turn", True)]


def test_its_call_takes_the_planners_path_under_a_short_deadline(monkeypatch):
    from api.services import call_deadline
    seen = []
    monkeypatch.setattr(turn, "_default_caller", lambda **kw: seen.append((kw, call_deadline.left())) or "resp")
    assert gp._call(model="m") == "resp" and seen[0][0] == {"model": "m"} and 0 < seen[0][1] <= gp.CALL_TIMEOUT_S


# ── the history ──
def _ask(text):
    return {"role": "member", "text": text}


def _words(text):
    return {"role": "agent", "text": text, "data": None}


def _did(text, action="screener.run"):
    return {"role": "outcome", "text": text, "data": {"kind": "answered", "actions": [action]}}


def test_old_words_go_and_what_uct_did_stays():
    rows = [_ask("a"), _words("TSLA reports Jan 27."), _ask("b"), _did("415 stocks match"), _ask("c"), _words("A stop is an exit."),
            _ask("d"), _words("A swing trade lasts days.")]
    assert [r["text"] for r in turn.recent_turns(rows)] == ["b", "415 stocks match", "c", "A stop is an exit.", "d", "A swing trade lasts days."]


def test_a_dead_end_is_kept_only_while_it_is_the_newest():
    dead = _words("Theme returns are unavailable right now. Shall I screen instead?")
    assert turn.recent_turns([_ask("a"), dead]) == [_ask("a"), dead]
    assert [r["text"] for r in turn.recent_turns([_ask("a"), dead, _ask("b"), _words("ok")])] == ["b", "ok"]


def test_what_the_model_said_itself_is_no_source_for_a_figure():
    """(live 2026-12-28) its own wrong "NVDA reports Jan 27" vouched for the next one."""
    old = "NVDA beat twice. Next report is Jan 27 after close."
    m = ScriptedModel()
    m.queue = [env("answer", reply="NVDA reports Jan 27 after the close.")]
    out = turn.run_turn(message="is NVDA safe to hold into earnings", context=CTX, history=[_ask("NVDA?"), _words(old)], capabilities=CAPS, caller=m)
    assert out["usage"]["unread_figures"].startswith("report")
