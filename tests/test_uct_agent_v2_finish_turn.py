"""(c2) FINISH WITH THE CALLS (pl-notes V2-FINISH-TURN-DESIGN-1210; DARK, planner v2 only, v1 untouched).

UCT_AGENT_V2_FINISH_TURN_ENABLED (exactly "1") offers the model `finish_turn`, called in the SAME response as the action calls
that complete the request. The owner's requirements, pinned here:
- (2) the turn ends early ONLY when every step of that response is `done` AND the browser's read-back confirmed it
  (`verified`); a query, a refusal, a failure, a server refusal, an approval card / guarded step, an unverified step or a
  read-back miss refuses the finish with an is_error result and the loop goes on; a step timeout ends the turn as today;
- (3) failed and partial requests are reported with the same Not-done lines as without finish_turn;
- (4) targets, approval cards and the step events are unchanged; a guarded step never finishes a turn early;
- (5) the decision reads only step outcomes (no words);
- OFF: no tool, no sentence, no event key; a finish_turn call is an unknown action exactly as today.
No network: every caller is a stand-in."""
import copy
import json
from pathlib import Path
from types import SimpleNamespace as NS

import pytest

from api.services.uct_agent import turn as t1, turn_v2 as v2

ROOT = Path(__file__).resolve().parents[1]
GOLDEN = json.loads((ROOT / "app/src/agent/contract/manifest.golden.json").read_text(encoding="utf-8"))["capabilities"]
CTX = {"charts": [{"ref": "c1", "label": "Chart (SPY)", "symbol": "SPY", "timeframe": "D", "selected": True},
                  {"ref": "c2", "label": "Chart (QQQ)", "symbol": "QQQ", "timeframe": "D"}]}
TF = "chart__setTimeframe"
TYPE = "chart__setType"
OK = {"status": "done", "receipt": "ok", "verified": True}          # what the browser posts for a confirmed finish step
DONE = [NS(type="text", text="Done.")]
LATER = [NS(type="text", text="Here is what happened.")]


@pytest.fixture(autouse=True)
def _clean_env(monkeypatch):
    for k in (v2.TOOLS_ENV, "UCT_AGENT_MODEL", "UCT_AGENT_EFFORT", v2.ROUNDS_ENV, v2.TURN_USD_ENV, v2.FINISH_ENV, v2.ASK_ENV,
              v2.TARGET_CHECK_ENV):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setattr(t1, "_record_cost", lambda r: 0.0)


def _on(monkeypatch):
    monkeypatch.setenv(v2.FINISH_ENV, "1")


def _usage():
    return NS(input_tokens=0, output_tokens=0, cache_read_input_tokens=0, cache_creation_input_tokens=0)


def _caller(script, seen):
    def caller(**kw):
        seen.append(copy.deepcopy(kw))
        item = script[len(seen) - 1]
        blocks = item(kw) if callable(item) else item
        return NS(content=blocks, stop_reason="tool_use" if any(b.type == "tool_use" for b in blocks) else "end_turn",
                  usage=_usage())
    return caller


def _turn(script, results=None, default=None, resume=None, resume_result=None, seen=None):
    """One v2 turn. `results` maps an action to the browser's outcome (else `default`, else OK). Returns (requests, out, events)."""
    seen = [] if seen is None else seen
    events, steps = [], {}

    def on_event(e):
        events.append(copy.deepcopy(e))
        if e.get("t") == "step":
            steps[e["id"]] = e["action"]

    def wait_step(sid):
        r = (results or {}).get(steps.get(sid), default if default is not None else OK)
        return None if r is None else dict(r)
    out = v2.run_turn_v2(message="switch the left chart to weekly", context=CTX, history=[], capabilities=GOLDEN,
                         caller=_caller(script, seen), on_event=on_event, wait_step=wait_step, resume=resume,
                         resume_result=resume_result)
    return seen, out, events


def _use(name, target="c1", args=None, uid="tu1"):
    return NS(type="tool_use", id=uid, name=name, input={"target": target, "args": args if args is not None else {"timeframe": "W"}})


def _load(*names):
    return [NS(type="tool_use", id="tl", name=v2.LOAD_TOOL, input={"names": list(names)})]


def _fin(reply="Weekly now.", uid="tf"):
    return NS(type="tool_use", id=uid, name=v2.FINISH_TOOL, input={"reply": reply})


def _steps(events):
    return [{k: v for k, v in e.items() if k != "turnId"} for e in events if e.get("t") == "step"]


def _results_sent(req):
    """The tool_result blocks of the last user message of a request."""
    return [b for b in req["messages"][-1]["content"] if isinstance(b, dict) and b.get("type") == "tool_result"]


def _finish_result(req, uid="tf"):
    return next(b for b in _results_sent(req) if b["tool_use_id"] == uid)


# ── OFF ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize("gate", [None, "0", "true", " 1", "yes", "1 "])
def test_off_no_tool_no_sentence_no_event_key_and_finish_is_an_unknown_action(monkeypatch, gate):
    if gate is not None:
        monkeypatch.setenv(v2.FINISH_ENV, gate)
    assert not v2.finish_enabled()
    reqs, out, ev = _turn([_load(TF), [_use(TF), _fin()], LATER])
    assert len(reqs) == 3 and out["envelope"]["reply"] == "Here is what happened."
    for r in reqs:
        assert v2.FINISH_TOOL not in {t["name"] for t in r["tools"]}
        assert "FINISHING EARLY" not in json.dumps(r["system"])
    assert all("finish" not in e for e in ev) and "finished" not in out["envelope"]
    res = _finish_result(reqs[2])
    assert res["is_error"] and res["content"].startswith("unknown action")               # exactly as master treats it
    assert "finished_early" not in out["usage"]["rails"] and "finish_refused" not in out["usage"]["rails"]
    state = v2._start("x", CTX, [], GOLDEN, None, None, None, None, None)
    assert "finish" not in state


def test_off_the_browser_keys_are_ignored(monkeypatch):
    """With the gate off a `verified` / `readback_miss` key from a browser changes nothing (master's step and Not-done lines)."""
    miss = {"status": "failed", "refusal": "the board doesn't show it", "readback_miss": True}
    _, out, _ = _turn([_load(TF), [_use(TF)], LATER], default=miss)
    assert out["envelope"]["not_done"]                                                    # master: the failed step's line


def test_on_without_a_finish_call_the_turn_is_unchanged(monkeypatch):
    _, out0, ev0 = _turn([_load(TF), [_use(TF)], DONE])
    _on(monkeypatch)
    reqs, out1, ev1 = _turn([_load(TF), [_use(TF)], DONE])
    assert out1["envelope"] == out0["envelope"] and _steps(ev1) == _steps(ev0) and len(reqs) == 3
    assert v2.FINISH_TOOL in {t["name"] for t in reqs[0]["tools"]} and "FINISHING EARLY" in reqs[0]["system"][0]["text"]
    assert reqs[0]["tools"][-1].get("cache_control")                                       # the fixed prefix stays cached


# ── ON: the early finish ───────────────────────────────────────────────────────────────────────────────────────────────
def test_on_every_step_done_and_confirmed_ends_the_turn_without_a_reply_round(monkeypatch):
    _on(monkeypatch)
    reqs, out, ev = _turn([_load(TF), [_use(TF), _fin("Weekly now.")]])
    assert len(reqs) == 2 and out["usage"]["rounds"] == 2                                 # 3 -> 2 (1 with a preload hit)
    env = out["envelope"]
    assert env["reply"] == "Weekly now." and env["finished"] is True and "not_done" not in env
    assert out["usage"]["stopped"] == v2.FINISHED_EARLY and out["usage"]["rails"]["finished_early"] == 1
    assert [s["status"] for s in env["steps"]] == ["done"]
    assert _steps(ev)[0]["finish"] is True                                                 # the browser reads this group back


def test_on_a_plan_group_all_confirmed_finishes(monkeypatch):
    _on(monkeypatch)
    two = [_use(TF, uid="a"), _use(TYPE, target="c2", args={"type": "line"}, uid="b"), _fin()]
    reqs, out, ev = _turn([_load(TF, TYPE), two])
    assert len(reqs) == 2 and out["envelope"]["finished"] is True and len(_steps(ev)) == 2
    assert all(e["finish"] is True for e in _steps(ev))


# ── ON: (2) anything short of done AND confirmed refuses the finish; the loop goes on ──────────────────────────────────────
NOT_OK = {
    "unverified": {"status": "done", "receipt": "ok"},                                     # done, but no read-back verdict
    "verified_false": {"status": "done", "receipt": "ok", "verified": False},
    "readback_miss": {"status": "failed", "refusal": "the board doesn't show it", "readback_miss": True},
    "refused": {"status": "refused", "refusal": "not on this chart"},
    "failed": {"status": "failed", "refusal": "error"},
    "query": {"status": "query", "result": "a list", "verified": True},
}


@pytest.mark.parametrize("kind", sorted(NOT_OK))
def test_on_a_step_not_done_and_confirmed_refuses_the_finish(monkeypatch, kind):
    _on(monkeypatch)
    reqs, out, _ = _turn([_load(TF), [_use(TF), _fin("Weekly now.")], LATER], default=NOT_OK[kind])
    assert len(reqs) == 3                                                                  # the reply round runs, as today
    res = _finish_result(reqs[2])
    assert res["is_error"] and res["content"].startswith("not finished")
    env = out["envelope"]
    assert env["reply"] == "Here is what happened." and "finished" not in env
    assert out["usage"].get("stopped") is None and out["usage"]["rails"]["finish_refused"] == 1


def test_on_one_unconfirmed_member_of_a_group_refuses_the_finish(monkeypatch):
    _on(monkeypatch)
    two = [_use(TF, uid="a"), _use(TYPE, target="c2", args={"type": "line"}, uid="b"), _fin()]
    reqs, out, _ = _turn([_load(TF, TYPE), two, LATER], results={"chart.setType": {"status": "done", "receipt": "ok"}})
    assert len(reqs) == 3 and "finished" not in out["envelope"]


def test_on_a_server_refusal_beside_a_confirmed_step_refuses_the_finish(monkeypatch):
    _on(monkeypatch)
    calls = [_use(TF, uid="a"), _use(TYPE, target="c9", args={"type": "line"}, uid="b"), _fin()]   # c9: unknown target
    reqs, out, _ = _turn([_load(TF, TYPE), calls, LATER])
    assert len(reqs) == 3 and "finished" not in out["envelope"]
    assert out["envelope"]["not_done"]                                                     # the refusal is still reported


def test_on_finish_with_only_refused_calls_is_not_a_finish(monkeypatch):
    _on(monkeypatch)
    reqs, out, ev = _turn([_load(TF), [_use(TF, target="c9"), _fin()], LATER])
    assert not _steps(ev) and len(reqs) == 3 and "finished" not in out["envelope"]
    assert "no change" in _finish_result(reqs[2])["content"] or "refused" in _finish_result(reqs[2])["content"]


def test_on_a_step_timeout_ends_the_turn_as_today(monkeypatch):
    _, out0, _ = _turn([_load(TF), [_use(TF)], DONE], results={"chart.setTimeframe": None}, default={"status": "done"})
    _on(monkeypatch)
    _, out1, _ = _turn([_load(TF), [_use(TF), _fin()]], results={"chart.setTimeframe": None}, default={"status": "done"})
    assert out0["envelope"]["reply"] == out1["envelope"]["reply"] == v2.STEP_TIMEOUT
    assert out1["usage"]["stopped"] == out0["usage"]["stopped"] == "step_timeout" and "finished" not in out1["envelope"]


# ── ON: (3) failed and partial requests are reported exactly as without finish_turn ────────────────────────────────────────
def test_on_a_failing_step_has_the_same_not_done_lines(monkeypatch):
    fail = {"chart.setTimeframe": {"status": "failed", "refusal": "the chart did not respond"}}
    _, out0, _ = _turn([_load(TF), [_use(TF)], LATER], results=fail)
    _on(monkeypatch)
    _, out1, _ = _turn([_load(TF), [_use(TF), _fin()], LATER], results=fail)
    assert out0["envelope"]["not_done"] and out1["envelope"]["not_done"] == out0["envelope"]["not_done"]
    assert out1["envelope"]["steps"] == out0["envelope"]["steps"]


def test_on_a_partial_multi_step_has_the_same_statuses_and_not_done_lines(monkeypatch):
    res = {"chart.setType": {"status": "refused", "refusal": "not on this chart"}}
    two = [_use(TF, uid="a"), _use(TYPE, target="c2", args={"type": "line"}, uid="b")]
    _, out0, _ = _turn([_load(TF, TYPE), two, LATER], results=res, default={"status": "done", "receipt": "ok"})
    _on(monkeypatch)
    _, out1, _ = _turn([_load(TF, TYPE), [*two, _fin()], LATER], results=res)
    st = [(s["action"], s["status"]) for s in out1["envelope"]["steps"]]
    assert st == [(s["action"], s["status"]) for s in out0["envelope"]["steps"]] == [("chart.setTimeframe", "done"), ("chart.setType", "refused")]
    assert out0["envelope"]["not_done"] and out1["envelope"]["not_done"] == out0["envelope"]["not_done"]


def test_on_a_read_back_miss_has_the_same_not_done_lines_as_without_finish(monkeypatch):
    """Without finish_turn the step is `done` and the BROWSER's turn-end read-back says it is missing; with it, the step is
    posted failed (readback_miss) and the server adds no line of its own, so the member reads the same browser line."""
    _, out0, _ = _turn([_load(TF), [_use(TF)], LATER], default={"status": "done", "receipt": "ok"})
    _on(monkeypatch)
    _, out1, _ = _turn([_load(TF), [_use(TF), _fin()], LATER], default=NOT_OK["readback_miss"])
    assert "not_done" not in out0["envelope"] and "not_done" not in out1["envelope"]
    assert out1["envelope"]["steps"][0]["status"] == "failed" and "finished" not in out1["envelope"]


# ── ON: (4) targets, approval cards and Undo are untouched; a guarded step never finishes early ────────────────────────────
def _guarded():
    caps = t1.validate_manifest(GOLDEN, v2.MAX_CAPABILITIES_V2)
    g = next(c for c in caps if c["name"] == "chart.resetDefaults")
    assert g["name"] not in t1.EXPLICIT_OK_ACTIONS and (g["risk"] == "confirm" or g.get("reversible") is False)
    return v2.tool_name(g["name"])


def test_on_a_guarded_step_pauses_as_today_and_never_finishes_after_the_card(monkeypatch):
    g = _guarded()
    _, out0, ev0 = _turn([_load(g), [_use(g, args={})]], default={"status": "proposed"})
    _on(monkeypatch)
    seen = []
    _, out1, ev1 = _turn([_load(g), [_use(g, args={}), _fin("Reset.")], LATER], default={"status": "proposed"}, seen=seen)
    assert out0["paused"] and out1["paused"]
    s0, s1 = _steps(ev0), _steps(ev1)
    assert s0[0]["mode"] == s1[0]["mode"] == "propose"                                     # still an approval card
    assert (s1[0]["action"], s1[0]["target"], s1[0]["args"]) == (s0[0]["action"], s0[0]["target"], s0[0]["args"])
    # the member approves the card: the finish still does not count; the model gets the outcome and replies
    _, out2, _ = _turn([_load(g), [_use(g, args={}), _fin("Reset.")], LATER], resume=out1["state"],
                       resume_result={"status": "done", "receipt": "reset", "verified": True}, seen=seen)
    assert len(seen) == 3 and out2["envelope"]["reply"] == "Here is what happened." and "finished" not in out2["envelope"]
    res = _finish_result(seen[2])
    assert res["is_error"] and "approval card" in res["content"]


def test_on_a_guarded_step_the_browser_ran_directly_still_never_finishes(monkeypatch):
    g = _guarded()
    _on(monkeypatch)
    reqs, out, _ = _turn([_load(g), [_use(g, args={}), _fin()], LATER], default=OK)
    assert len(reqs) == 3 and "finished" not in out["envelope"]


def test_on_targets_are_untouched(monkeypatch):
    _on(monkeypatch)
    _, _, ev = _turn([_load(TF), [_use(TF, target="c9"), _fin()], LATER])
    assert not _steps(ev)                                                                  # an unknown target is refused as before


# ── ON: the protocol edges ─────────────────────────────────────────────────────────────────────────────────────────────
def test_on_finish_alone_is_a_plain_text_end(monkeypatch):
    _on(monkeypatch)
    reqs, out, _ = _turn([[_fin("SPY is an ETF.")]])
    assert len(reqs) == 1 and out["envelope"]["reply"] == "SPY is an ETF." and "finished" not in out["envelope"]
    assert out["usage"].get("stopped") is None


def test_on_finish_alone_claiming_work_gets_the_usual_backstop(monkeypatch):
    _on(monkeypatch)
    _, out, _ = _turn([[_fin("Done, switched it to weekly.")]])
    assert out["envelope"]["reply"] == t1.NOTHING_DONE


def test_on_two_finishes_the_second_is_an_error_and_nothing_finishes(monkeypatch):
    _on(monkeypatch)
    reqs, out, _ = _turn([_load(TF), [_use(TF), _fin(uid="f1"), _fin(uid="f2")], LATER])
    assert len(reqs) == 3 and "finished" not in out["envelope"]
    assert _finish_result(reqs[2], "f2")["is_error"] and _finish_result(reqs[2], "f1")["is_error"]


def test_on_finish_beside_ask_member_never_counts(monkeypatch):
    _on(monkeypatch)
    monkeypatch.setenv(v2.ASK_ENV, "1")
    ask = NS(type="tool_use", id="ta", name=v2.ASK_TOOL, input={"question": "Which chart?", "choices": ["SPY", "QQQ"]})
    _, out, _ = _turn([[ask, _fin()]])
    assert out["envelope"]["disposition"] == "clarify" and "finished" not in out["envelope"]   # the ask path, as alone
    reqs, out2, _ = _turn([_load(TF), [_use(TF), ask, _fin()], LATER])
    assert len(reqs) == 3 and "finished" not in out2["envelope"]
    assert _finish_result(reqs[2])["content"] == v2.FINISH_WITH_ASK


def test_on_every_tool_use_gets_a_result_before_the_next_round(monkeypatch):
    _on(monkeypatch)
    reqs, _, _ = _turn([_load(TF), [_use(TF), _fin(uid="f1"), _fin(uid="f2")], LATER], default=NOT_OK["refused"])
    asked = {b.id for b in [_use(TF), _fin(uid="f1"), _fin(uid="f2")]}
    assert {b["tool_use_id"] for b in _results_sent(reqs[2])} == asked


def test_the_decision_reads_no_words(monkeypatch):
    """(5) the same outcomes finish (or not) whatever the member said."""
    _on(monkeypatch)
    for msg in ("switch the left chart to weekly", "do it and then also something else", "x"):
        seen = []
        out = v2.run_turn_v2(message=msg, context=CTX, history=[], capabilities=GOLDEN,
                             caller=_caller([_load(TF), [_use(TF), _fin()]], seen), on_event=lambda e: None,
                             wait_step=lambda sid: dict(OK))
        assert out["envelope"]["finished"] is True and len(seen) == 2


# ── each guard of _settle_finish on its own (one condition false, every other one true) ─────────────────────────────────
def _settled_state(steps, void=False):
    state = v2._start("x", CTX, [], GOLDEN, None, None, None, None, None)
    state["steps"] = steps
    state["finish_pending"] = {"id": "tf", "reply": "Done here.", "from": 0, "refused": 0, "researched": False,
                               **({"void": True} if void else {})}
    return state


GOOD = {"id": "s1", "round": 1, "action": "chart.setTimeframe", "target": "c1", "args": {}, "mode": "apply", "status": "done",
        "verified": True}


def test_settle_finish_all_good_finishes():
    assert v2._settle_finish(_settled_state([dict(GOOD)]))["envelope"]["finished"] is True


@pytest.mark.parametrize("status", ["query", "refused", "failed", "timeout", "sent", "proposed"])
def test_settle_finish_a_step_not_done_never_finishes_even_if_marked_verified(status):
    state = _settled_state([dict(GOOD, status=status)])
    assert v2._settle_finish(state) is None and state["results"][-1]["is_error"]


def test_settle_finish_after_an_approval_card_never_finishes():
    state = _settled_state([dict(GOOD)], void=True)
    assert v2._settle_finish(state) is None and "approval card" in state["results"][-1]["content"]


def test_settle_finish_with_no_step_never_finishes():
    state = _settled_state([])
    assert v2._settle_finish(state) is None and "no change" in state["results"][-1]["content"]


def test_on_finish_beside_only_a_load_is_not_a_finish(monkeypatch):
    _on(monkeypatch)
    reqs, out, ev = _turn([[*_load(TF), _fin()], [_use(TF)], LATER])
    assert not [e for e in ev if e.get("t") == "step" and e.get("finish")] and "finished" not in out["envelope"]
    assert len(reqs) == 3 and "no change" in _finish_result(reqs[1])["content"]


def test_on_a_target_check_card_on_an_ordinary_step_never_finishes_after_the_card(monkeypatch):
    """An ordinary (apply) step the browser turned into a card (the target check's insist → card): paused, and on resume the
    finish does not count even though the approved step comes back done and confirmed."""
    _on(monkeypatch)
    seen = []
    _, out1, ev1 = _turn([_load(TF), [_use(TF), _fin()], LATER], default={"status": "proposed"}, seen=seen)
    assert out1["paused"] and _steps(ev1)[0]["mode"] == "apply"
    _, out2, _ = _turn([_load(TF), [_use(TF), _fin()], LATER], resume=out1["state"], resume_result=dict(OK), seen=seen)
    assert len(seen) == 3 and "finished" not in out2["envelope"]
    assert "approval card" in _finish_result(seen[2])["content"]
