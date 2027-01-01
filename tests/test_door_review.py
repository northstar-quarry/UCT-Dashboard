"""(2026-12-31) THE REVIEW of a finished build (`door_review`, DOOR_REVIEW): what it is shown, what counts as a fault, and
what the turn does with one. The model is a stub throughout; the programs are our own."""
from __future__ import annotations

import json
import threading
from types import SimpleNamespace

import pytest

from api.services import definition_concierge as dc
from api.services import definition_conversation as dconv
from api.services import door_repair_keeps as rk
from api.services import door_review as rv
from api.services import door_self_verify as sv
from api.services import script_js_conversation as sjs
from api.services import script_conversation as sc
from api.services import script_reply
from api.services.catalyst import cost_guard

BARS = [{"t": 20260102 + i, "o": 10 + i, "h": 11 + i, "l": 9 + i, "c": 10.5 + i, "v": 1000 + i} for i in range(28)]
SRC = """indicator({ name: 'Tens', pane: 'price',
  outputs: { avg: { type: 'line', label: 'Average' }, hit: { type: 'marker', label: 'Hit', shape: 'circle' } },
  compute(bar) {
    if (bar.isLast) bar.table('t', null, [['Close', bar.close.toFixed(1)]])
    return { avg: bar.close - 1, hit: bar.index === 9 || bar.index === 20 }
  } })"""
FIXED = SRC.replace("bar.index === 20", "bar.index === 21")
BROKEN = "indicator({ name: 'Tens'"
DROPS = SRC.replace("if (bar.isLast) bar.table('t', null, [['Close', bar.close.toFixed(1)]])\n", "")
FAULT = {"kind": "logic", "ask": "mark bar 21", "does": "It marks bar 20.", "proof": "bar.index === 20", "fix": "Use 21.",
         "sure": 80}
WORDS = {"kind": "reply untrue", "ask": "", "does": "It says green.", "proof": "the code draws blue", "fix": "", "sure": 75}


def _says(*faults):
    return json.dumps({"parts": [], "faults": list(faults)})


# ── what counts as a fault ──────────────────────────────
@pytest.mark.parametrize("said,mode", [(None, "off"), ("off", "off"), ("on", "on"), ("1", "on"), ("shadow", "shadow"), ("maybe", "off")])
def test_the_switch_is_off_unless_it_is_set_to_something_known(monkeypatch, said, mode):
    monkeypatch.delenv(rv.ENV, raising=False)
    if said is not None:
        monkeypatch.setenv(rv.ENV, said)
    assert rv.mode() == mode


def test_parse_reads_the_faults_surest_first_and_an_answer_that_is_not_one_is_none():
    got = rv.parse("Here it is: " + _says(WORDS, {**FAULT, "proof": "a\n  b"}) + " done")
    assert [f["kind"] for f in got] == ["logic", "reply untrue"] and got[0]["proof"] == "a b"
    assert rv.parse(_says()) == []
    for bad in ("", "no", "{", '{"parts": []}', '{"faults": "none"}', None):
        assert rv.parse(bad) is None


def test_parse_leaves_out_a_fault_of_no_known_kind_no_number_or_no_words():
    assert rv.parse(_says({**FAULT, "kind": "taste"}, {**FAULT, "sure": "high"}, {**FAULT, "sure": True},
                          {**FAULT, "does": " "}, "x")) == []


def test_a_fault_counts_only_when_sure_and_the_words_are_kept_apart_from_the_build():
    faults = rv.parse(_says(FAULT, WORDS, {**FAULT, "sure": rv.SURE_MIN - 1}, {**FAULT, "sure": rv.SURE_MIN}))
    assert [f["sure"] for f in rv.of_build(faults)] == [80, rv.SURE_MIN]
    assert [f["kind"] for f in rv.of_reply(faults)] == ["reply untrue"]
    assert len(rv.of_build(rv.parse(_says(*[FAULT] * 9)))) == rv.MAX_FAULTS


def test_the_notes_carry_the_fault_and_its_proof_and_say_to_keep_the_rest():
    note = rv.repair_note(rv.of_build(rv.parse(_says(FAULT))))
    assert "It marks bar 20." in note and "bar.index === 20" in note and "Use 21." in note and "keep every other" in note
    assert rv.reply_notes([]) == "" and "the code draws blue" in rv.reply_notes(rv.parse(_says(WORDS)))


# ── what it is shown ────────────────────────────────────
@pytest.fixture
def verdict(monkeypatch):
    monkeypatch.setattr(rk, "_bars", lambda v: BARS)
    return sv.Verdict(ran=True, record={"pane": "price", "outputs": {"hit": {"fired": 2}}}, facts={"sym": "AAPL", "tf": "D"})


def test_the_evidence_holds_the_programs_own_values_on_the_bars(verdict):
    seen = rv.evidence(SRC, verdict)
    assert "\nbar 27 2026-01-29 O 37 H 38 L 36 C 37.5 V 1027 | avg=36.5 hit=0" in seen
    assert "Around bar 20, where `hit` fired:" in seen and "Around bar 9, where `hit` fired:" in seen
    assert "Around bar 20, where `avg` fired" not in seen
    assert "Close | 37.5" in seen and '"fired": 2' in seen


def test_the_evidence_falls_back_to_the_counts_when_the_program_cannot_be_run_again(verdict, monkeypatch):
    monkeypatch.setattr(rk, "_run", lambda *a: None)
    assert '"fired": 2' in rv.evidence(SRC, verdict) and "bar 27" not in rv.evidence(SRC, verdict)


def test_the_request_holds_the_whole_conversation_and_the_program_before():
    text = rv.request("now make it blue", SRC, "It is blue.", chart={"sym": "aapl", "tf": "D"}, prior_source=FIXED,
                      turns=[{"role": "member", "text": "mark bar 21"}, {"role": "assistant", "text": "Done."}])[0]["content"]
    assert "TRADER: mark bar 21\nBUILDER: Done.\nTRADER (now): now make it blue" in text
    assert "AAPL, D." in text and "=== 21" in text.split("<program_now>")[0] and "=== 20" in text.split("<program_now>")[1]
    assert "program_before" not in rv.request("x", SRC, "y")[0]["content"]


# ── the turn ────────────────────────────────────────────
@pytest.fixture
def turn(monkeypatch, verdict):
    seen = {"messages": [], "answers": [], "reviews": [], "notes": [], "asked": []}

    def write(messages):
        seen["messages"].append(messages)
        block = SimpleNamespace(type="tool_use", name=sjs.TOOL_NAME, input=seen["answers"].pop(0), id="toolu_1")
        usage = SimpleNamespace(input_tokens=10, output_tokens=20, cache_read_input_tokens=0, cache_creation_input_tokens=0)
        return SimpleNamespace(content=[block], usage=usage), 10, 20

    def reply_call(system, messages, key, **k):
        if key == rv.TRACE:
            seen["asked"].append((system, messages, k))
            k["trace"][key] = "said"
            return {"reply": seen["reviews"].pop(0), "usd": 0.01, "input": 5, "output": 6}
        seen["notes"].append(messages[0]["content"])
        return {"reply": "", "usd": 0.0, "input": 0, "output": 0}
    monkeypatch.setenv(rv.ENV, "on")
    monkeypatch.setenv(script_reply.REPLY_CHECK_ENV, "on")
    monkeypatch.setattr(sjs, "_call_model", write)
    monkeypatch.setattr(script_reply, "_reply_call", reply_call)
    monkeypatch.setattr(cost_guard, "may_member_spend", lambda d: True)
    monkeypatch.setattr(cost_guard, "record", lambda *a, **k: 0.001)
    monkeypatch.setattr(dc, "spend_for", lambda u, d: 0.0)
    monkeypatch.setattr(dc, "_record_spend", lambda *a, **k: None)
    monkeypatch.setattr(dc, "forced_tool_choice_unsupported", lambda: False)
    monkeypatch.setattr(sv, "verify_js", lambda *a, **k: verdict)

    def go(*sources, review=(), trace=None, **k):
        seen["answers"] += [{"disposition": "script", "name": "Tens", "source": s, "reply": "It marks bars 9 and 20."} for s in sources]
        seen["reviews"] += list(review)
        seen["trace"] = trace if trace is not None else {}
        return sjs.js_turn("Mark bar 9 and bar 21 and show the close in a table", user_id="u1", chart={"sym": "AAPL", "tf": "D"},
                           cap_usd=3.0, calls=[], revision=0, contract_id="uct.authoring.patch/1", trace=seen["trace"], **k)
    seen["go"] = go
    return seen


def test_IN_THE_TURN_a_sure_fault_gets_one_repair_and_the_repair_ships(turn):
    out = turn["go"](SRC, FIXED, review=[_says(FAULT)])
    assert out["script"]["source"] == FIXED and len(turn["messages"]) == 2 and len(turn["asked"]) == 1
    assert "It marks bar 20." in rk.last_note(turn["messages"][1])
    js = turn["trace"]["js"]
    assert js[rv.REPAIRED] is True and js[rv.TRACE] == {"state": "read", "faults": ["logic:80"]}
    assert "js:review_repaired" in dconv.routes_of(turn["trace"]) and "It marks bar 20" not in out["reply"]
    assert round(out["cost_usd"], 6) >= 0.01


@pytest.mark.parametrize("repaired", [BROKEN, DROPS, SRC])
def test_IN_THE_TURN_a_repair_that_breaks_drops_a_part_or_changes_nothing_leaves_the_reviewed_build(turn, repaired):
    out = turn["go"](SRC, repaired, review=[_says(FAULT)])
    assert out["script"]["source"] == SRC and len(turn["messages"]) == 2


def test_IN_THE_TURN_a_repair_that_checks_worse_than_the_clean_build_it_replaces_is_not_shipped(turn, monkeypatch):
    """The reviewed build has nothing against it, so one new finding is enough."""
    clean = sv.Verdict(ran=True, record={}, facts={"sym": "AAPL", "tf": "D"})
    worse = sv.Verdict(ran=True, record={}, facts={"sym": "AAPL", "tf": "D"}, findings=[sv.Finding("never-fires", "hit", "`Hit` never fires")])
    for now in (worse, sv.Verdict(ran=False, skipped="error")):
        monkeypatch.setattr(sv, "verify_js", lambda source, *a, _n=now, **k: _n if source == FIXED else clean)
        out = turn["go"](SRC, FIXED, review=[_says(FAULT)])
        assert out["script"]["source"] == SRC and turn["trace"]["js"][rv.WORSE] is True
    assert rv.repair_broke(clean, None) and not rv.repair_broke(clean, clean) and not rv.repair_broke(worse, clean)


def test_IN_THE_TURN_a_clean_review_an_unsure_one_or_an_unreadable_one_ships_the_build(turn):
    for said, state in ((_says(), "read"), (_says({**FAULT, "sure": rv.SURE_MIN - 1}), "read"), ("no idea", "unread")):
        out = turn["go"](SRC, review=[said])
        assert out["script"]["source"] == SRC and turn["trace"]["js"][rv.TRACE]["state"] == state
        assert rv.REPAIRED not in turn["trace"]["js"]
    assert len(turn["messages"]) == 3


def test_IN_THE_TURN_a_fault_of_the_words_goes_to_the_reply_check_and_starts_no_repair(turn):
    out = turn["go"](SRC, review=[_says(WORDS)])
    assert out["script"]["source"] == SRC and len(turn["messages"]) == 1
    assert "It says green. (the code draws blue)" in turn["notes"][-1]


def test_IN_THE_TURN_the_words_of_a_reviewed_draft_are_not_held_against_the_repair(turn):
    turn["go"](SRC, FIXED, review=[_says(FAULT, WORDS)])
    assert turn["notes"] and not any("It says green." in n for n in turn["notes"])


def test_IN_THE_TURN_a_build_already_repaired_once_still_gets_the_reviews_repair(turn, monkeypatch):
    first = sv.Verdict(ran=True, record={}, facts={"sym": "AAPL", "tf": "D"}, findings=[sv.Finding("never-fires", "hit", "`Hit` never fires")])
    clean = sv.Verdict(ran=True, record={}, facts={"sym": "AAPL", "tf": "D"})
    monkeypatch.setattr(sv, "verify_js", lambda source, *a, **k: first if "=== 99" in source else clean)
    out = turn["go"](SRC.replace("bar.index === 9 || bar.index === 20", "bar.index === 99"), SRC, FIXED, review=[_says(FAULT)])
    assert len(turn["messages"]) == 3 and out["script"]["source"] == FIXED


def test_IN_THE_TURN_shadow_reads_and_changes_nothing(turn, monkeypatch):
    monkeypatch.setenv(rv.ENV, "shadow")
    out = turn["go"](SRC, review=[_says(FAULT, WORDS)])
    assert out["script"]["source"] == SRC and len(turn["messages"]) == 1 and len(turn["asked"]) == 1
    assert turn["trace"]["js"][rv.TRACE]["faults"] == ["logic:80", "reply untrue:75"]
    assert not any("It says green." in n for n in turn["notes"])


def test_IN_THE_TURN_off_and_no_room_make_no_call(turn, monkeypatch):
    monkeypatch.setattr(dconv, "another_call_fits", lambda *kinds, **k: False)
    assert turn["go"](SRC)["script"]["source"] == SRC and turn["trace"]["js"][rv.TRACE] == {"state": "no_room"}
    monkeypatch.undo()
    assert rv.mode() == "off"


def test_IN_THE_TURN_the_reply_check_runs_beside_the_review_and_its_answer_is_the_one_said(turn, monkeypatch):
    """Both calls are open at the same moment: each waits for the other to have started."""
    both, real = threading.Barrier(2, timeout=10), script_reply._reply_call

    def reply_call(system, messages, key, **k):
        both.wait()
        got = real(system, messages, key, **k)
        return got if key == rv.TRACE else {"reply": "It marks bars nine and twenty for you, and a table gives the close.", "usd": 0.02, "input": 1, "output": 1}
    monkeypatch.setattr(script_reply, "_reply_call", reply_call)
    out = turn["go"](SRC, review=[_says()])
    assert out["reply"].startswith("It marks bars nine and twenty for you, and a table gives the close.") and len(turn["asked"]) == 1
    assert round(out["cost_usd"], 6) >= 0.03


def test_IN_THE_TURN_the_check_beside_a_build_that_is_sent_back_is_paid_for_and_never_said(turn, monkeypatch):
    real = script_reply._reply_call

    def reply_call(system, messages, key, **k):
        got = real(system, messages, key, **k)
        first = key != rv.TRACE and "bar.index === 20" in messages[0]["content"] and "bar.index === 21" not in messages[0]["content"]
        return {"reply": "These words are about the first draft only.", "usd": 0.5, "input": 1, "output": 1} if first else got
    monkeypatch.setattr(script_reply, "_reply_call", reply_call)
    out = turn["go"](SRC, FIXED, review=[_says(FAULT)])
    assert out["script"]["source"] == FIXED and "first draft only" not in out["reply"] and out["cost_usd"] >= 0.5


def test_a_call_beside_the_review_that_fails_or_hangs_leaves_the_draft():
    def boom(calls, trace):
        raise RuntimeError("x")
    trace, free = {}, threading.Event()
    assert rv.Beside(boom).take([], trace)["reply"] == "" and trace["reply_check"] == "failed"
    slow = rv.Beside(lambda calls, trace: free.wait(10) and {"reply": "late", "usd": 1.0, "input": 1, "output": 1})
    assert slow.take([], {}, 0.01) == {"reply": "", "usd": 0.0, "input": 0, "output": 0}
    free.set()
    calls = []
    assert slow.take(calls, {})["usd"] == 1.0 and slow.take(calls, {}) == {"reply": "late", "usd": 0.0, "input": 0, "output": 0}


def test_IN_THE_TURN_a_build_that_did_not_run_is_read_from_its_code_and_needs_a_surer_fault(turn, monkeypatch):
    monkeypatch.setattr(sv, "verify_js", lambda *a, **k: sv.Verdict(ran=False, skipped="declares-reads"))
    out = turn["go"](SRC, review=[_says({**FAULT, "sure": rv.SURE_UNRUN - 1})])
    assert out["script"]["source"] == SRC and rv.NOT_RUN in turn["asked"][0][1][0]["content"] and len(turn["messages"]) == 1
    assert turn["go"](SRC, FIXED, review=[_says({**FAULT, "sure": rv.SURE_UNRUN})])["script"]["source"] == FIXED


# ── the Pine lane's turn ────────────────────────────────
PINE = '//@version=5\nindicator("B", overlay=true)\nplotshape(close > open, title="Buy")\n'
PINE_FIXED = PINE.replace("close > open", "close > close[1]")


@pytest.fixture
def pine(monkeypatch):
    seen = {"messages": [], "answers": [], "reviews": [], "systems": [], "asked": [], "verdicts": {}}
    clean = sv.Verdict(ran=True, record={"outputs": {"buy": {"fired": 6}}}, facts={"sym": "AAPL", "tf": "D"})

    def write(messages):
        seen["messages"].append(messages)
        block = SimpleNamespace(type="tool_use", name=sc.TOOL_NAME, input=seen["answers"].pop(0), id="toolu_1")
        usage = SimpleNamespace(input_tokens=10, output_tokens=20, cache_read_input_tokens=0, cache_creation_input_tokens=0)
        return SimpleNamespace(content=[block], usage=usage), 10, 20

    def reply_call(system, messages, key, **k):
        if key != rv.TRACE:
            return {"reply": "", "usd": 0.0, "input": 0, "output": 0}
        seen["systems"].append(system)
        seen["asked"].append(messages[0]["content"])
        k["trace"][key] = "said"
        return {"reply": seen["reviews"].pop(0), "usd": 0.01, "input": 5, "output": 6}
    monkeypatch.setenv(rv.ENV, "on")
    monkeypatch.setattr(sc, "_call_model", write)
    monkeypatch.setattr(script_reply, "_reply_call", reply_call)
    monkeypatch.setattr(cost_guard, "may_member_spend", lambda d: True)
    monkeypatch.setattr(cost_guard, "record", lambda *a, **k: 0.001)
    monkeypatch.setattr(dc, "spend_for", lambda u, d: 0.0)
    monkeypatch.setattr(dc, "_record_spend", lambda *a, **k: None)
    monkeypatch.setattr(dc, "forced_tool_choice_unsupported", lambda: False)
    monkeypatch.setattr(sv, "verify_pine", lambda source, *a, **k: seen["verdicts"].get(source, clean))

    def go(*scripts, review=()):
        seen["answers"] += [{"disposition": "script", "name": "B", "pine": p, "reply": "It marks each up bar."} for p in scripts]
        seen["reviews"] += list(review)
        seen["trace"] = {}
        return sc.script_turn("mark each bar that closes above the one before", user_id="u1", chart={"sym": "AAPL", "tf": "D"},
                              cap_usd=3.0, calls=[], revision=0, contract="uct.authoring.patch/1", trace=seen["trace"])
    seen["go"] = go
    return seen


def test_THE_PINE_TURN_a_sure_fault_gets_one_repair_read_as_a_pine_script(pine):
    out = pine["go"](PINE, PINE_FIXED, review=[_says(FAULT)])
    assert out["script"]["pine"] == PINE_FIXED and len(pine["messages"]) == 2 and len(pine["asked"]) == 1
    assert "[script:review]" in pine["messages"][1][-1]["content"][0]["content"] and out["cost_usd"] >= 0.01
    assert pine["systems"] == [rv.PINE_SYSTEM] and "a Pine Script" in rv.PINE_SYSTEM and "JavaScript" not in rv.PINE_SYSTEM
    assert "had before this turn" in rv.PINE_SYSTEM and '"fired": 6' in pine["asked"][0]
    assert pine["trace"]["script"][rv.REPAIRED] is True


def test_THE_PINE_TURN_a_clean_review_ships_the_script_and_a_worse_repair_ships_the_draft(pine):
    assert pine["go"](PINE, review=[_says()])["script"]["pine"] == PINE and len(pine["messages"]) == 1
    pine["verdicts"][PINE_FIXED] = sv.Verdict(ran=True, record={}, facts={"sym": "AAPL", "tf": "D"},
                                              findings=[sv.Finding("never-fires", "buy", "`Buy` never fires")])
    assert pine["go"](PINE, PINE_FIXED, review=[_says(FAULT)])["script"]["pine"] == PINE
    assert pine["trace"]["script"][rv.WORSE] is True


def test_THE_PINE_TURN_a_script_already_repaired_once_still_gets_the_reviews_repair(pine):
    first = PINE.replace("close > open", "close > 1e9")
    pine["verdicts"][first] = sv.Verdict(ran=True, record={}, facts={"sym": "AAPL", "tf": "D"},
                                         findings=[sv.Finding("never-fires", "buy", "`Buy` never fires")])
    out = pine["go"](first, PINE, PINE_FIXED, review=[_says(FAULT)])
    assert len(pine["messages"]) == 3 and out["script"]["pine"] == PINE_FIXED


def test_THE_PINE_TURN_off_makes_no_call(pine, monkeypatch):
    monkeypatch.setenv(rv.ENV, "off")
    assert pine["go"](PINE)["script"]["pine"] == PINE and pine["asked"] == []
