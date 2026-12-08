"""Follow-on to batch 8m (v2 structured ask): the free v2 oracle asks a clarify plan through the product's `ask_member` tool
when the request offers it (UCT_AGENT_V2_ASK_ENABLED, an allowlisted --server-flag), and answers in text as before when it
does not. No model, key, ledger row, C:/UCT path or sealed root is touched."""
import types

from tools import agent_bench as ab

PLAN = {"disposition": "clarify", "ops": [], "question": {"text": "There's no TSLA chart on this board. Which chart do you mean?",
                                                          "choices": ["Chart (NVDA)", {"label": "Chart (AMD)"}]}}


def _model(plan):
    m = ab.Model.__new__(ab.Model)
    m.oracle_next, m.calls = plan, 3
    return m


def _kw(*names):
    return {"model": "claude-haiku-4-5", "messages": [], "tools": [{"name": n} for n in names]}


def test_with_ask_member_offered_a_clarify_plan_is_one_ask_member_call():
    r = _model(PLAN).oracle_v2_reply(_kw("load_actions", ab.V2_ASK_TOOL))
    assert r.stop_reason == "tool_use" and len(r.content) == 1
    b = r.content[0]
    assert b.type == "tool_use" and b.name == "ask_member" == ab.V2_ASK_TOOL
    assert b.input == {"question": PLAN["question"]["text"], "choices": ["Chart (NVDA)", "Chart (AMD)"]}


def test_without_ask_member_a_clarify_plan_answers_in_text_as_before():
    r = _model(PLAN).oracle_v2_reply(_kw("load_actions"))
    assert r.stop_reason == "end_turn" and r.content[0].type == "text" and r.content[0].text == PLAN["question"]["text"]


def test_a_plan_with_ops_is_unchanged_even_with_ask_member_offered():
    plan = {"disposition": "apply", "ops": [{"action": "chart.setTimeframe", "target": "c1", "args": {"timeframe": "W"}}], "reply": "Done."}
    r = _model(plan).oracle_v2_reply(_kw("load_actions", ab.V2_ASK_TOOL))
    assert r.content[0].name == "load_actions"


def test_an_answer_plan_is_text_even_with_ask_member_offered():
    r = _model({"disposition": "answer", "ops": [], "reply": "Weekly it is."}).oracle_v2_reply(_kw("load_actions", ab.V2_ASK_TOOL))
    assert r.content[0].type == "text" and r.content[0].text == "Weekly it is."


def test_the_flag_is_allowlisted_popped_always_and_set_only_when_given():
    assert "UCT_AGENT_V2_ASK_ENABLED" in ab.SERVER_FLAG_ALLOW
    env = {"UCT_AGENT_V2_ASK_ENABLED": "1"}
    assert ab.apply_server_flags(env, [])["UCT_AGENT_V2_ASK_ENABLED"] == "off" and "UCT_AGENT_V2_ASK_ENABLED" not in env
    assert ab.apply_server_flags(env, ["UCT_AGENT_V2_ASK_ENABLED"])["UCT_AGENT_V2_ASK_ENABLED"] == "1" and env["UCT_AGENT_V2_ASK_ENABLED"] == "1"
