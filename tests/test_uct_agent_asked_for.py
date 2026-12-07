"""PR-B (DESIGN-PROSE-ONLY-OMISSION-1206.md): the model's DECLARED intent, behind UCT_AGENT_ASKED_FOR (OFF by default).

Holds the server to:
  • flag OFF: the fields are never read; every envelope is exactly PR-A's (no undeclared / unplanned-by-intent / partial mark);
  • flag ON, asked_for validated (only "change" | "information"; anything else, or missing = UNKNOWN):
      UNKNOWN                                  → `undeclared` (no sentence; the ledger's own cause), never `unplanned`
      change + an answer with no op            → `unplanned` (PR-A's path), `unplanned_said` when the reply already says so
      change + fewer write ops than `changes`  → `partial_planned` (a fixed line in the browser); reads never count as writes
      information, clarify, unsupported, need_groups → no mark
  • the declaration never reaches the browser (sanitize builds the envelope afresh); no prompt or schema text changes.
No paid call: every model response is a fake (tests.test_uct_agent.caller_of).
"""
from __future__ import annotations

import json

import pytest

from api.services.uct_agent import turn
from tests.test_uct_agent import CAPS, CTX, _resp, caller_of, env

QUOTE = {"name": "stock.quote", "domain": "stock", "target": "chart", "risk": "local", "reversible": True,
         "summary": "Read a quote.", "hints": None, "args": {"type": "object", "properties": {}, "required": [], "additionalProperties": False}}
ALL = CAPS + [QUOTE]
BARS = {"action": "chart.setType", "target": "c1", "args": {"type": "bars"}}
VOL = {"action": "volume.setState", "target": "c1", "args": {"state": "hidden"}}
READ = {"action": "stock.quote", "target": "c1", "args": {}}


@pytest.fixture(autouse=True)
def _no_cost(monkeypatch):
    monkeypatch.setattr(turn, "_record_cost", lambda resp: 0.001)


@pytest.fixture
def on(monkeypatch):
    monkeypatch.setenv(turn.ASKED_FOR_ENV, "1")


@pytest.fixture
def off(monkeypatch):
    monkeypatch.delenv(turn.ASKED_FOR_ENV, raising=False)


def run(first, message="make it bars"):
    c = caller_of(_resp(first))
    return turn.run_turn(message=message, context=CTX, history=[], capabilities=ALL, caller=c)["envelope"]


def decl(e, asked_for=None, changes=None):
    return {**e, **({"asked_for": asked_for} if asked_for is not None else {}), **({"changes": changes} if changes is not None else {})}


MARKS = ("undeclared", "unplanned", "unplanned_said", "partial_planned", "asked_for", "changes")


def test_the_flag_is_off_unless_set_to_1(monkeypatch):
    monkeypatch.delenv(turn.ASKED_FOR_ENV, raising=False)
    assert turn.asked_for_enabled() is False
    for v in ("0", "true", "yes", "", "on"):
        monkeypatch.setenv(turn.ASKED_FOR_ENV, v)
        assert turn.asked_for_enabled() is False
    monkeypatch.setenv(turn.ASKED_FOR_ENV, "1")
    assert turn.asked_for_enabled() is True


@pytest.mark.parametrize("raw,want", [
    ({"asked_for": "change", "changes": 2}, ("change", 2)),
    ({"asked_for": "information"}, ("information", None)),
    ({"asked_for": "Change"}, (None, None)), ({"asked_for": "both"}, (None, None)), ({"asked_for": 1}, (None, None)),
    ({}, (None, None)), (None, (None, None)),
    ({"asked_for": "change", "changes": 0}, ("change", None)), ({"asked_for": "change", "changes": True}, ("change", None)),
    ({"asked_for": "change", "changes": "2"}, ("change", None)), ({"asked_for": "change", "changes": turn.MAX_OPS + 1}, ("change", None)),
])
def test_the_declaration_is_validated_and_anything_else_is_unknown(raw, want):
    assert turn.declared_intent(raw) == want


@pytest.mark.parametrize("first", [
    decl(env("answer", reply="Sure."), "change"), decl(env("answer", reply="Sure.")), decl(env("apply", ops=[BARS]), "change", 3),
])
def test_flag_off_nothing_is_read_or_marked(off, first):
    e = run(first)
    assert not any(k in e for k in MARKS if k != "unplanned") and "unplanned" not in e


# ── flag on ────────────────────────────────────────────────────────────────────────────────────────────────────────────
def test_change_declared_and_an_answer_in_words_only_is_unplanned_pl_e(on):
    e = run(decl(env("answer", reply="Sure."), "change"))
    assert e["disposition"] == "answer" and e["unplanned"] is True and "unplanned_said" not in e and e["reply"] == "Sure."
    assert "asked_for" not in e and "changes" not in e and "undeclared" not in e


def test_change_declared_and_the_reply_already_says_nothing_was_done_is_not_said_twice(on):
    e = run(decl(env("answer", reply="I've added NVDA to your list."), "change"))      # a claim: NOTHING_DONE replaces it
    assert e["reply"] == turn.NOTHING_DONE and e["unplanned"] is True and e["unplanned_said"] is True


def test_information_declared_is_a_plain_answer(on):
    e = run(decl(env("answer", reply="Bars draw each session's range."), "information"))
    assert not any(k in e for k in MARKS)


@pytest.mark.parametrize("asked", [None, "maybe", 7])
def test_unknown_intent_is_undeclared_never_a_sentence(on, asked):
    raw = env("answer", reply="Sure.")
    e = run({**raw, "asked_for": asked} if asked is not None else raw)
    assert e["undeclared"] is True and "unplanned" not in e and "partial_planned" not in e


def test_change_declared_with_fewer_writes_than_changes_is_partial_planned_pl_d(on):
    e = run(decl(env("apply", ops=[BARS]), "change", 2), message="make it bars and hide volume")
    assert e["disposition"] == "apply" and e["partial_planned"] is True and "unplanned" not in e


@pytest.mark.parametrize("ops,changes", [([BARS, VOL], 2), ([BARS, VOL], 1), ([BARS], None)])
def test_as_many_writes_as_declared_or_no_count_is_not_partial(on, ops, changes):
    e = run(decl(env("apply", ops=ops), "change", changes))
    assert "partial_planned" not in e


def test_a_read_never_counts_as_one_of_the_declared_changes(on):
    e = run(decl(env("apply", ops=[BARS, READ]), "change", 2), message="make it bars and hide volume")
    assert e["partial_planned"] is True


@pytest.mark.parametrize("first", [
    decl(env("clarify", question={"text": "Which chart?", "choices": []}), "change"),
    decl(env("unsupported", reply="UCT can't place orders.", cat="account"), "change"),
    {**decl(env("clarify", reply=""), "change"), "question": {"text": "Looking at more of UCT…", "choices": []}, "need_groups": ["alerts"]},
])
def test_a_question_a_refusal_or_a_group_request_is_never_marked(on, first):
    e = run(first)
    assert "unplanned" not in e and "partial_planned" not in e


def test_pr_a_empty_apply_stays_unplanned_whatever_the_declaration(on):
    e = run(decl(env("apply", ops=[], reply="Sure."), "information"))
    assert e["unplanned"] is True                                      # PR-A's structural case needs no declaration


def test_no_prompt_or_schema_text_carries_the_fields():
    caps = turn.validate_manifest(ALL)
    sp = turn.system_prompt(caps)
    assert "asked_for" not in json.dumps(turn.envelope_schema(caps)) and "asked_for" not in json.dumps(sp)


def test_a_group_request_is_never_marked_even_undeclared(on):
    first = {**env("clarify", reply=""), "question": {"text": "Looking at more of UCT…", "choices": []}, "need_groups": ["alerts"]}
    e = turn.mark_intent({**first, "need_groups": ["alerts"]}, first)
    assert not any(k in e for k in MARKS)


# ⛔ AUDIT-2 (#4095): the count is per write OP, and a line fires only when it is CERTAIN parts are missing
WL = {"name": "watchlist.add", "domain": "watchlist", "target": "watchlist", "risk": "local", "reversible": True,
      "summary": "Add symbols to a watchlist.", "hints": None,
      "args": {"type": "object", "properties": {"symbols": {"type": "array", "items": {"type": "string"}}},
               "required": ["symbols"], "additionalProperties": False}}
CTX_WL = {**CTX, "watchlists": [{"ref": "w1", "label": "Swing"}]}


def run_wl(first, message):
    c = caller_of(_resp(first))
    return turn.run_turn(message=message, context=CTX_WL, history=[], capabilities=ALL + [WL], caller=c)["envelope"]


def test_three_symbols_in_one_batched_add_declared_three_is_no_line(on):
    batched = {"action": "watchlist.add", "target": "w1", "args": {"symbols": ["AAPL", "MSFT", "NVDA"]}}
    e = run_wl(decl(env("apply", ops=[batched]), "change", 3), "add AAPL, MSFT and NVDA to Swing")
    assert "partial_planned" not in e and e["disposition"] == "apply"


def test_a_batched_op_anywhere_in_the_plan_means_no_line_even_when_short(on):
    batched = {"action": "watchlist.add", "target": "w1", "args": {"symbols": ["AAPL"]}}
    e = run_wl(decl(env("apply", ops=[batched]), "change", 2), "add AAPL to Swing and make it bars")
    assert "partial_planned" not in e                                  # uncertain → a missed line, never a false one


def test_a_true_partial_declared_two_one_unbatched_op_planned_gives_the_line(on):
    e = run(decl(env("apply", ops=[BARS]), "change", 2), message="make it bars and hide volume")
    assert e["partial_planned"] is True


def test_a_reference_valued_arg_top_n_of_a_screen_is_batched_no_line(on):
    ref = {"action": "watchlist.add", "target": "w1", "args": {"symbols": {"from": "screen1", "top": 5}}}
    assert "partial_planned" not in turn.mark_intent({"disposition": "apply", "ops": [ref], "reply": ""},
                                                     decl(env("apply", ops=[ref]), "change", 5))


def test_a_write_op_whose_args_are_not_an_object_never_gives_a_false_partial_line(on):
    # args that are not a dict (absent, a list, a string) say nothing certain about how many units of change the op carries:
    # the count is uncertain, so NO line (a missed line, never a false one)
    for args in (None, ["AAPL", "MSFT"], "bars"):
        op = {"action": "chart.setType", "target": "c1", "args": args}
        e = turn.mark_intent({"disposition": "apply", "ops": [op], "reply": ""}, decl(env("apply", ops=[op]), "change", 2))
        assert "partial_planned" not in e, args


# ── the research-return path (blind review, #4095): the PLANNING reply's declaration governs the plan it made ────────────
def _research_turn(monkeypatch, planning, answer):
    monkeypatch.setattr(turn, "_research", lambda q, r: {"answer": "a", "citations": []})
    c = caller_of(_resp(planning), _resp(answer))
    out = turn.run_turn(message="what are bar charts, and can you make it bars and hide volume?", context=CTX, history=[],
                        capabilities=ALL, caller=c)
    assert len(c.calls) == 2 and out["usage"]["research_calls"] == 1     # it returned via the pre-research plan
    return out["envelope"]


RESEARCH = {"query": "what are bar charts", "recency": "any"}


def test_research_return_marks_come_from_the_planning_reply_not_the_post_research_one(on, monkeypatch):
    # the planning reply declares 2 changes and plans 1 (unbatched) write: a true partial — whatever the answer declares
    planning = {**decl(env("apply", ops=[BARS], reply="Switching."), "change", 2), "research": RESEARCH}
    for answer in (decl(env("answer", reply="Bars show the range."), "change", 1),        # declares a full plan
                   decl(env("answer", reply="Bars show the range."), "information"),      # declares no change
                   env("answer", reply="Bars show the range.")):                          # declares nothing
        e = _research_turn(monkeypatch, planning, answer)
        assert e["ops"] == [BARS] and e["partial_planned"] is True and "undeclared" not in e, answer


def test_research_return_an_undeclared_planning_reply_stays_undeclared_whatever_the_answer_says(on, monkeypatch):
    planning = {**env("apply", ops=[BARS], reply="Switching."), "research": RESEARCH}      # the plan carries no declaration
    e = _research_turn(monkeypatch, planning, decl(env("answer", reply="Bars show the range."), "change", 3))
    assert e["undeclared"] is True and "partial_planned" not in e


def test_research_return_a_full_plan_declared_by_its_planning_reply_gets_no_line(on, monkeypatch):
    planning = {**decl(env("apply", ops=[BARS, VOL], reply="Switching."), "change", 2), "research": RESEARCH}
    e = _research_turn(monkeypatch, planning, decl(env("answer", reply="Bars show the range."), "change", 5))
    assert "partial_planned" not in e and "undeclared" not in e
