"""⭐⭐ Best of two builds for a hard ask (`door_best_of_2`, 2026-12-13): hard is decided with no model call, the two
builds run AT ONCE, the winner is picked by objective checks first and a bounded judge only on a material tie, the
second build is made only when both fit the member's allowance, and an easy ask stays one build."""
from __future__ import annotations

import threading
import time
from types import SimpleNamespace

import pytest

from api.services.catalyst import cost_guard
from api.services import definition_concierge as dc
from api.services import door_best_of_2 as b2
from api.services import door_self_verify
from api.services import script_js_conversation as sjs

GOOD = ("indicator({ name: 'x', outputs: { a: {} }, compute(bar) { return { a: bar.close } } })")
GOOD_B = ("indicator({ name: 'y', inputs: { len: 14 }, outputs: { a: {} }, compute(bar) { return { a: bar.close * 2 } } })")
BROKEN = "var x = 1"
HARD = "Build a strategy: enter long when RSI(14) crosses 30, exit when it crosses 70, with a 2 ATR stop loss."
EASY = "plot the 50 day moving average"


@pytest.fixture(autouse=True)
def _on(monkeypatch):
    monkeypatch.setenv(b2.ENV, "on")
    monkeypatch.delenv(b2.FRAMING_ENV, raising=False)


def _msg(answer):
    block = SimpleNamespace(type="tool_use", name=sjs.TOOL_NAME, input=answer, id="toolu_1")
    return SimpleNamespace(content=[block], usage=SimpleNamespace(input_tokens=10, output_tokens=20,
                                                                    cache_read_input_tokens=0,
                                                                    cache_creation_input_tokens=0))


def _text(messages):
    c = messages[0]["content"]
    return c if isinstance(c, str) else " ".join(x.get("text", "") for x in c if isinstance(x, dict))


@pytest.fixture
def model(monkeypatch):
    """``plain`` / ``checklist``: the answers each framing gets, in order. ``barrier``: set to prove the pair is parallel."""
    seen = {"messages": [], "plain": [], "checklist": [], "barrier": None, "findings": {}, "recorded": []}

    def fake(messages):
        seen["messages"].append(messages)
        alt = "[checklist]" in _text(messages)            # a plan-framed build answers from "plain"
        if seen["barrier"] is not None:
            seen["barrier"].wait()
        answer = seen["checklist" if alt else "plain"].pop(0)
        if isinstance(answer, BaseException):
            raise answer
        return _msg(answer), 10, 20

    def verify(source, message, chart, bars=None):
        found = [door_self_verify.Finding(c, "a", f"{c}.") for c in seen["findings"].get(source, [])]
        return door_self_verify.Verdict(ran=True, findings=found)

    monkeypatch.setattr(sjs, "_call_model", fake)
    monkeypatch.setattr(sjs, "program_check", lambda s: (None, None))
    monkeypatch.setattr(door_self_verify, "verify_js", verify)
    monkeypatch.setattr(door_self_verify, "missing_conditions", lambda *a, **k: [])
    monkeypatch.setattr(cost_guard, "may_member_spend", lambda d: True)
    monkeypatch.setattr(cost_guard, "record", lambda *a, **k: seen["recorded"].append(a) or 0.001)
    monkeypatch.setattr(dc, "spend_for", lambda u, d: 0.0)
    monkeypatch.setattr(dc, "_record_spend", lambda *a, **k: None)
    monkeypatch.setattr(dc, "forced_tool_choice_unsupported", lambda: False)
    monkeypatch.setattr(b2, "admits", lambda *a, **k: True)
    return seen


def _turn(words, calls=None, **kw):
    return sjs.js_turn(words, user_id="u1", chart={"sym": "AAPL", "tf": "D"}, cap_usd=3.0,
                       calls=calls if calls is not None else [], revision=0, contract_id="uct.authoring.patch/1", **kw)


def _script(source, reply="Done as asked."):
    return {"disposition": "script", "name": "x", "source": source, "reply": reply, "not_built": []}


# --- deciding "hard" with no model call ---------------------------------------------------------------------------

def test_an_easy_ask_is_not_hard_and_an_edit_or_a_repair_never_is():
    assert b2.hard_reasons(EASY) == []
    assert b2.hard_reasons(HARD, prior={"source": GOOD}) == []
    assert b2.hard_reasons(HARD, refused={"round": 1}) == []


@pytest.mark.parametrize("words, reason", [
    (HARD, "strategy"),
    ("RSI divergence with pivots on price and RSI", "divergence"),
    ("a trend state machine that resets on a close below the 20 EMA", "state_machine"),
    ("show the weekly 10 EMA on the 5m chart", "multi_timeframe"),
    ("relative strength line normalised to the start of the window", "anchored"),
    (" ".join(["word"] * b2.LONG_WORDS), "long"),
    ("Plot a 20 EMA. Plot a 50 SMA. Colour bars above both green. Mark crosses with arrows.", "multi_part"),
])
def test_hard_asks_are_named_by_their_reason(words, reason):
    assert reason in b2.hard_reasons(words)


def test_a_picture_is_hard():
    assert "picture" in b2.hard_reasons("make this", picture={"media_type": "image/png", "data": "x"})


def test_the_checklist_splits_the_ask_into_parts_and_the_variant_carries_it():
    items = b2.checklist("Plot a 20 EMA. Plot a 50 SMA; colour bars green above both, plus mark every cross with an arrow")
    assert items == ["Plot a 20 EMA", "Plot a 50 SMA", "colour bars green above both", "mark every cross with an arrow"]
    note = b2.variant_note("Plot a 20 EMA. Plot a 50 SMA.", picture={"data": "x"})
    assert "1. Plot a 20 EMA" in note and "2. Plot a 50 SMA" in note and "legend numbers" in note


def test_coverage_needs_the_asks_numbers_and_most_of_its_words():
    items = ["IFTRSI with length 5 and smoothing 55"]
    assert b2.coverage(items, "const length = 5, smoothing = 55; // iftrsi") == 1.0
    assert b2.coverage(items, "const length = 50; // iftrsi smoothing") == 0.0


def test_off_by_default_and_on_only_by_opt_in(monkeypatch):
    monkeypatch.delenv(b2.ENV, raising=False)
    assert not b2.enabled()
    for off in ("off", "0", "", "maybe"):
        monkeypatch.setenv(b2.ENV, off)
        assert not b2.enabled()
    for on in ("on", "1", "TRUE", "yes"):
        monkeypatch.setenv(b2.ENV, on)
        assert b2.enabled()


def test_the_single_framing_switch(monkeypatch):
    for raw, want in (("", None), ("default", None), ("plan", b2.PLAN), ("Checklist", b2.CHECKLIST), ("x", None)):
        monkeypatch.setenv(b2.FRAMING_ENV, raw)
        assert b2.framing() == want
    assert b2.second_framing(None) == b2.CHECKLIST and b2.second_framing(b2.CHECKLIST) == b2.PLAN
    assert "[plan first]" in b2.variant_note("x y z", kind=b2.PLAN)


# --- the turn ---------------------------------------------------------------------------------------------------

def test_an_easy_ask_is_one_build(model):
    model["plain"].append(_script(GOOD))
    trace = {}
    r = _turn(EASY, trace=trace)
    assert r["ok"] and len(model["messages"]) == 1 and "best_of_2" not in trace["js"]


def test_off_makes_a_hard_ask_one_build(model, monkeypatch):
    monkeypatch.delenv(b2.ENV, raising=False)
    model["plain"].append(_script(GOOD))
    assert _turn(HARD)["ok"] and len(model["messages"]) == 1


def test_a_hard_ask_is_built_twice_in_parallel_and_the_build_that_runs_wins(model):
    model["barrier"] = threading.Barrier(2, timeout=5)      # serial calls would never both reach it
    model["plain"].append(_script(BROKEN))
    model["checklist"].append(_script(GOOD))
    trace, calls = {}, []
    r = _turn(HARD, calls=calls, trace=trace)
    assert r["ok"] and r["script"]["source"] == GOOD
    rec = trace["js"]["best_of_2"]["rounds"][0]
    assert rec["winner"] == b2.CHECKLIST and rec["why"] == "runs" and "strategy" in rec["reasons"]
    assert "1. Build a strategy" in _text(model["messages"][1]) or "1. Build a strategy" in _text(model["messages"][0])
    assert len(calls) == 2 and sum(1 for c in calls if c.get("best_of_2") == b2.PLAIN) == 1   # the loser is charged


def test_fewer_self_check_findings_win(model):
    model["plain"].append(_script(GOOD))
    model["checklist"].append(_script(GOOD_B))
    model["findings"][GOOD] = ["plots-empty"]
    trace = {}
    r = _turn(HARD, trace=trace)
    assert r["script"]["source"] == GOOD_B
    assert trace["js"]["best_of_2"]["rounds"][0]["why"] == "findings"


def test_a_tie_of_the_same_build_keeps_the_first_with_no_judge(model, monkeypatch):
    monkeypatch.setattr(b2, "judge", lambda *a, **k: pytest.fail("judged two copies of one build"))
    model["plain"].append(_script(GOOD))
    model["checklist"].append(_script(GOOD))
    trace = {}
    assert _turn(HARD, trace=trace)["script"]["source"] == GOOD
    assert trace["js"]["best_of_2"]["rounds"][0]["winner"] == b2.PLAIN


@pytest.mark.parametrize("pick, wins, why", [("B", GOOD_B, "judge"), ("A", GOOD, "judge"), (None, GOOD, "judge-fallback")])
def test_a_material_tie_goes_to_one_judge_and_a_silent_judge_keeps_the_first(model, monkeypatch, pick, wins, why):
    monkeypatch.setattr(b2, "judge", lambda *a, **k: {"winner": pick, "why": "x", "usd": 0.01, "seconds": 1.0})
    model["plain"].append(_script(GOOD, "close line, 14"))
    model["checklist"].append(_script(GOOD_B, "close line, 14"))
    trace = {}
    assert _turn(HARD, trace=trace)["script"]["source"] == wins
    assert trace["js"]["best_of_2"]["rounds"][0]["why"] == why


def test_no_room_for_two_builds_makes_one(model, monkeypatch):
    monkeypatch.setattr(b2, "admits", lambda *a, **k: False)
    model["plain"].append(_script(GOOD))
    trace = {}
    assert _turn(HARD, trace=trace)["ok"] and len(model["messages"]) == 1
    assert trace["js"]["best_of_2"]["rounds"][0]["why"] == "no-room"


def test_one_failed_call_loses_and_both_failed_is_the_turns_own_failure(model):
    model["plain"].append(RuntimeError("down"))
    model["checklist"].append(_script(GOOD))
    assert _turn(HARD)["script"]["source"] == GOOD
    model["plain"].append(RuntimeError("down"))
    model["checklist"].append(RuntimeError("down"))
    r = _turn(HARD)
    assert not r["ok"]


def test_a_build_that_fails_its_self_check_gets_a_fresh_second_reading_beside_its_repair(model):
    model["plain"] += [_script(GOOD), _script(GOOD)]          # first build, then its repair (still failing)
    model["checklist"].append(_script(GOOD_B))
    model["findings"][GOOD] = ["plots-empty"]
    trace = {}
    r = _turn(EASY, trace=trace)
    assert r["script"]["source"] == GOOD_B and len(model["messages"]) == 3
    rec = trace["js"]["best_of_2"]["rounds"][0]
    assert rec["pair"] == [b2.REPAIR, b2.CHECKLIST] and rec["winner"] == b2.CHECKLIST
    assert "self_check_failed" in trace["js"]["best_of_2"]["reasons"]


def test_admission_counts_both_worst_cases_against_the_members_allowance(monkeypatch):
    from api.services import door_speed
    monkeypatch.setattr(door_speed, "worst_usd", lambda r: 0.4)
    monkeypatch.setattr(cost_guard, "spend_by_kind", lambda d: {"total": 0.0, cost_guard.INTERACTIVE: 0.0,
                                                                 cost_guard.BACKGROUND: 0.0})
    monkeypatch.setattr(cost_guard, "hard_cap_usd", lambda: 100.0)
    monkeypatch.setattr(cost_guard, "interactive_limit_usd", lambda: 100.0)
    monkeypatch.setattr(dc, "spend_for", lambda u, d: 0.1)
    assert b2.admits("u1", 1.0, [{}, {}])            # 0.1 + 0.8 <= 1.0
    assert not b2.admits("u1", 0.8, [{}, {}])        # 0.1 + 0.8 > 0.8: one build
    assert not b2.admits(None, 5.0, [{}, {}])


def test_the_judge_is_bounded_and_a_slow_judge_keeps_the_first(monkeypatch):
    from api.services import definition_conversation as dconv
    monkeypatch.setattr(b2, "JUDGE_S", 0.2)
    monkeypatch.setattr(b2, "admits", lambda *a, **k: True)
    monkeypatch.setattr(dc, "charge_unreported", lambda *a, **k: 0.02)
    monkeypatch.setattr("api.services.engine._get_anthropic_client", lambda: object())
    monkeypatch.setattr(dconv, "door_create", lambda client, **r: time.sleep(5))
    started = time.monotonic()
    got = b2.judge("ask", None, GOOD, GOOD_B, user_id="u1", cap_usd=3.0)
    assert got["winner"] is None and got["why"] == "timeout" and time.monotonic() - started < 3
    assert got["usd"] == 0.02                         # a call still running is charged its worst case


def test_the_judge_reads_its_pick(monkeypatch):
    from api.services import definition_conversation as dconv
    monkeypatch.setattr(b2, "admits", lambda *a, **k: True)
    monkeypatch.setattr(cost_guard, "record", lambda *a, **k: 0.003)
    monkeypatch.setattr(dc, "_record_spend", lambda *a, **k: None)
    monkeypatch.setattr("api.services.engine._get_anthropic_client", lambda: object())
    sent = {}

    def create(client, **request):
        sent.update(request)
        block = SimpleNamespace(type="tool_use", name="pick_build", input={"winner": "B", "why": "uses both pivots"})
        return SimpleNamespace(content=[block], usage=SimpleNamespace(input_tokens=5, output_tokens=5,
                                                                      cache_read_input_tokens=0,
                                                                      cache_creation_input_tokens=0))
    monkeypatch.setattr(dconv, "door_create", create)
    got = b2.judge("ask", None, GOOD, GOOD_B, user_id="u1", cap_usd=3.0)
    assert got["winner"] == "B" and got["usd"] == 0.003
    assert "Program A" in sent["messages"][0]["content"] and sent["max_tokens"] == b2.JUDGE_MAX_TOKENS


@pytest.mark.parametrize("kind, marker", [(b2.CHECKLIST, "[checklist]"), (b2.PLAN, "[plan first]")])
def test_one_framing_alone_is_one_build_with_that_framing(model, monkeypatch, kind, marker):
    monkeypatch.delenv(b2.ENV, raising=False)
    monkeypatch.setenv(b2.FRAMING_ENV, kind)
    model["plain" if kind == b2.PLAN else "checklist"].append(_script(GOOD))
    trace = {}
    r = _turn(HARD, trace=trace)
    assert r["ok"] and len(model["messages"]) == 1 and marker in _text(model["messages"][0])
    assert trace["js"]["framing"] == kind and "best_of_2" not in trace["js"]


def test_a_framing_never_touches_an_edit(model, monkeypatch):
    monkeypatch.delenv(b2.ENV, raising=False)
    monkeypatch.setenv(b2.FRAMING_ENV, b2.PLAN)
    model["plain"].append(_script(GOOD_B))
    _turn("make it 20", prior={"source": GOOD, "name": "x"})
    assert "[plan first]" not in _text(model["messages"][0])


def test_with_a_framing_on_the_pair_tries_the_other_framing(model, monkeypatch):
    monkeypatch.setenv(b2.FRAMING_ENV, b2.CHECKLIST)       # the first build is the checklist, the second the plan
    model["checklist"].append(_script(BROKEN))
    model["plain"].append(_script(GOOD))                   # the plan build (no [checklist] marker) answers from "plain"
    trace = {}
    assert _turn(HARD, trace=trace)["script"]["source"] == GOOD
    rec = trace["js"]["best_of_2"]["rounds"][0]
    assert rec["pair"] == [b2.CHECKLIST, b2.PLAN] and rec["winner"] == b2.PLAN
