"""⭐⭐ (2026-12-13, path-69-to-99 rank 1) THE JAVASCRIPT LANE ASKS A VAGUE NEW ASK ONE QUESTION, as the formula lane does.

One-lane sent every new build to the JavaScript lane, whose prompt and tool had neither the "a kind or a quality is not an
indicator" rule nor a `clarify` disposition: ambiguous_clarify-001/-003/-005/-012/-013 got a guessed build where they had
been asked a good question. The rule is ONE text (`definition_conversation.unsettled_kind_rule`) read by both lanes, the
question is the formula lane's own shape, and the answer is that lane's result shape (`turn: question`)."""
from __future__ import annotations

from types import SimpleNamespace

import pytest

from api.services import definition_conversation as dconv
from api.services import script_js_conversation as sjs

QUESTION = {"id": "kind", "text": "Which momentum reading should it draw?",
            "choices": ["ROC over 63 bars", "RSI 14", "MACD 12/26/9"]}


def test_the_rule_is_one_text_read_by_both_lanes():
    formula = dconv.UNSETTLED_KIND_RULE
    js = sjs.CLARIFY_RULE
    assert "A KIND OR A QUALITY IS NOT AN INDICATOR" in formula and "AN ANSWER IS BUILT, NEVER ASKED AGAIN" in formula
    assert "set disposition clarify, `ops: []`" in formula                       # the formula lane's own words, unchanged
    assert "set disposition clarify, send no source, and ask in `questions`" in js and "`ops`" not in js
    assert formula.split("Do not pick one")[0] in js                             # derived, never a second copy
    assert js.split("\n", 1)[1] in sjs.system_blocks()[0]["text"]


def test_the_js_tool_offers_clarify_in_the_formula_lanes_question_shape():
    props = sjs.TOOL["input_schema"]["properties"]
    assert "clarify" in props["disposition"]["enum"]
    assert props["questions"]["items"] == dconv.patch_schema()["$defs"]["question"]
    assert props["questions"]["maxItems"] == 1


def test_a_question_is_answered_in_the_formula_lanes_result_shape():
    r = sjs.clarify_answer({"disposition": "clarify", "questions": [QUESTION]}, "I'll build ROC over 63 bars if you say go.",
                           "uct.authoring.patch/1", 3)
    assert r["ok"] and r["turn"] == "question" and r["disposition"] == "clarify"
    env = r["envelope"]
    assert env["ops"] == [] and env["questions"] == [QUESTION] and env["baseRevision"] == 3
    dconv._check_disposition(env, [])                                            # the formula lane's own rule passes it


@pytest.mark.parametrize("kw", [{"prior": {"source": "indicator({})"}}, {"picture": {"data": "x"}}])
def test_no_question_on_an_edit_or_a_picture(kw):
    assert sjs.clarify_answer({"disposition": "clarify", "questions": [QUESTION]}, "r", "c", 0, **kw) is None


def test_no_question_without_a_question():
    assert sjs.clarify_answer({"disposition": "clarify", "questions": []}, "r", "c", 0) is None
    assert sjs.clarify_answer({"disposition": "clarify"}, "r", "c", 0) is None


# ------------------------------------------------------------------------------------------------------- the turn

def _msg(answer):
    block = SimpleNamespace(type="tool_use", name=sjs.TOOL_NAME, input=answer, id="toolu_1")
    return SimpleNamespace(content=[block], usage=SimpleNamespace(input_tokens=10, output_tokens=20,
                                                                    cache_read_input_tokens=0,
                                                                    cache_creation_input_tokens=0))


@pytest.fixture
def model(monkeypatch):
    from api.services.catalyst import cost_guard
    from api.services import definition_concierge as dc
    seen = {"messages": [], "answers": []}

    def fake(messages):
        seen["messages"].append(messages)
        return _msg(seen["answers"].pop(0)), 10, 20
    monkeypatch.setattr(sjs, "_call_model", fake)
    monkeypatch.setattr(cost_guard, "may_member_spend", lambda d: True)
    monkeypatch.setattr(cost_guard, "record", lambda *a, **k: 0.001)
    monkeypatch.setattr(dc, "spend_for", lambda u, d: 0.0)
    monkeypatch.setattr(dc, "_record_spend", lambda *a, **k: None)
    monkeypatch.setattr(dc, "forced_tool_choice_unsupported", lambda: False)
    return seen


def test_THE_TURN_a_vague_new_ask_gets_one_question_and_no_build(model):
    model["answers"].append({"disposition": "clarify", "reply": "I'll build ROC over 63 bars if you just say go.",
                             "not_built": [], "questions": [QUESTION]})
    r = sjs.js_turn("make me a momentum indicator", user_id="u1", chart={"sym": "AAPL", "tf": "D"}, cap_usd=3.0,
                    calls=[], revision=0, contract_id="uct.authoring.patch/1")
    assert r["ok"] and r["turn"] == "question" and "script" not in r
    assert r["envelope"]["questions"][0]["choices"][0] == "ROC over 63 bars"
    assert len(model["messages"]) == 1                                           # one call: a question costs no repair


def test_THE_TURN_a_question_on_an_edit_is_sent_back_for_a_build(model):
    model["answers"].append({"disposition": "clarify", "reply": "Which one?", "not_built": [], "questions": [QUESTION]})
    model["answers"].append({"disposition": "unsupported", "reply": "Cannot.", "not_built": []})
    sjs.js_turn("make it better", user_id="u1", chart={"sym": "AAPL", "tf": "D"}, cap_usd=3.0, calls=[], revision=0,
                contract_id="uct.authoring.patch/1",
                prior={"source": "indicator({ name: 'A', outputs: { a: { type: 'line' } }, compute(bar) { return { a: bar.close } } })",
                       "name": "A"})
    assert len(model["messages"]) == 2
    assert "[js:clarify]" in model["messages"][1][-1]["content"][0]["content"]


# ------------------------------------------------- (2026-12-13, ambiguous_clarify-D006) the question's shape, never yes/no

def test_a_question_without_concrete_choices_is_not_asked():
    one = {"id": "kind", "text": "Which base?", "choices": ["A 5-week base"]}
    assert sjs.clarify_answer({"disposition": "clarify", "questions": [one]}, "r", "c", 0) is None
    yes_no = {"id": "go", "text": "Want me to build a base detector?", "choices": ["Yes", "No"]}
    assert sjs.clarify_answer({"disposition": "clarify", "questions": [yes_no]}, "r", "c", 0) is None


def test_THE_TURN_an_explanation_ending_in_a_yes_no_build_offer_is_sent_back_for_one_question(model):
    model["answers"].append({"disposition": "answer", "not_built": [],
                             "reply": "A base is a sideways range after a run. Want me to build a base detector for you?"})
    model["answers"].append({"disposition": "clarify", "not_built": [], "reply": "I'll build the first if you say go.",
                             "questions": [{"id": "base", "text": "Which base should it find?",
                                            "choices": ["5-week base, 15% deep at most", "7-week base, 25% deep at most"]}]})
    r = sjs.js_turn("show me good bases", user_id="u1", chart={"sym": "AAPL", "tf": "D"}, cap_usd=3.0, calls=[],
                    revision=0, contract_id="uct.authoring.patch/1")
    assert len(model["messages"]) == 2 and "[js:clarify]" in model["messages"][1][-1]["content"][0]["content"]
    assert r["turn"] == "question" and len(r["envelope"]["questions"][0]["choices"]) == 2


def test_a_member_question_answered_with_an_offer_is_left_alone():
    ans = {"disposition": "answer"}
    reply = "An EMA weights recent bars more. Want me to build one?"
    assert sjs.yes_no_offer(ans, reply, "what is the difference between an EMA and an SMA?") is False
    assert sjs.yes_no_offer(ans, reply, "show me good bases") is True
    assert sjs.yes_no_offer(ans, reply, "show me good bases", prior={"source": "x"}) is False
