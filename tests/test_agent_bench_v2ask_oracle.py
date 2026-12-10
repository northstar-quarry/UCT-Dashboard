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


# ── follow-on (v2 target check): re-send ONCE on a "Target check" refusal ─────────────────────────────────────
OPS = {"disposition": "apply", "ops": [{"action": "chart.setTimeframe", "target": "c2", "args": {"timeframe": "W"}}], "reply": "Done."}


def _round(refusal):
    use = {"type": "tool_use", "id": "x", "name": "chart__setTimeframe", "input": {"target": "c2", "args": {"timeframe": "W"}}}
    res = {"type": "tool_result", "tool_use_id": "x", "content": refusal, "is_error": True}
    return [{"role": "assistant", "content": [use]}, {"role": "user", "content": [res]}]


def _kw_msgs(*rounds):
    msgs = [{"role": "user", "content": "q"}, {"role": "assistant", "content": [{"type": "tool_use", "id": "l", "name": "load_actions", "input": {}}]},
            {"role": "user", "content": [{"type": "tool_result", "tool_use_id": "l", "content": "loaded"}]}]
    for r in rounds:
        msgs += r
    return {"model": "claude-haiku-4-5", "messages": msgs, "tools": [{"name": "load_actions"}]}


def test_a_target_check_refusal_is_answered_by_the_same_steps_once():
    r = _model(OPS).oracle_v2_reply(_kw_msgs(_round("refused: Target check: the member's words point at c1, not c2.")))
    assert r.stop_reason == "tool_use" and [b.name for b in r.content] == ["chart__setTimeframe"]
    assert r.content[0].input == {"target": "c2", "args": {"timeframe": "W"}}


def test_a_second_target_check_refusal_ends_in_text():
    r = _model(OPS).oracle_v2_reply(_kw_msgs(_round("refused: Target check: x"), _round("refused: Target check: y")))
    assert r.stop_reason == "end_turn" and r.content[0].type == "text"


def test_any_other_refusal_is_not_re_sent():
    r = _model(OPS).oracle_v2_reply(_kw_msgs(_round("refused: That indicator isn't on Chart (AMD)")))
    assert r.stop_reason == "end_turn"


def test_the_target_check_flag_is_allowlisted():
    assert "UCT_AGENT_V2_TARGET_CHECK_ENABLED" in ab.SERVER_FLAG_ALLOW


def test_the_panel_overlay_forwards_the_v2_target_check_switch_in_a_v2_arm():
    """follow-on (v2 target check): the switch is BROWSER-side, so the overlay's config stand-in must carry it (only the exact
    values the server sends, only in a v2 arm), else a flag-on run never exercises the check."""
    import pathlib
    # batch 8n re-pin: the overlay's config stand-in moved to workspace.js benchConfig (behaviour pinned in
    # configForward.test.jsx); the same v2-only, exact-values rule is pinned at its new home, and the overlay must use it.
    root = pathlib.Path(ab.REPO) / "app/src/agent/qa/agentBench"
    ws = (root / "workspace.js").read_text(encoding="utf-8")
    assert "if (env.BENCH_PLANNER === 'v2' && (s.v2_target_check === 'card' || s.v2_target_check === 'apply')) out = { ...out, v2_target_check: s.v2_target_check }" in ws
    assert "benchConfig(" in (root / "bench.live.test.jsx").read_text(encoding="utf-8")


def test_target_roles_flag_is_popped_since_b_is_dropped_and_the_overlay_still_routes_the_config():
    import pathlib
    assert "UCT_AGENT_TARGET_ROLES_ENABLED" not in ab.SERVER_FLAG_ALLOW and "UCT_AGENT_TARGET_ROLES_ENABLED" in ab.SERVER_FLAG_POP_ONLY
    src = (pathlib.Path(ab.REPO) / "app/src/agent/qa/agentBench/bench.live.test.jsx").read_text(encoding="utf-8")
    # batch 8n (AUDIT-2): the source-string pin is replaced by a BEHAVIOURAL pin, configForward.test.jsx (TARGET_ROLES=1 ->
    # the panel receives target_roles=true in BOTH arms; unset -> absent). Here: the overlay routes the config through it.
    assert "if (u === '/api/agent/config' && configForwardWanted(env)) {" in src and "benchConfig(env, cfg, s)" in src
    beh = (pathlib.Path(ab.REPO) / "app/src/agent/qa/agentBench/configForward.test.jsx").read_text(encoding="utf-8")
    assert "TARGET_ROLES=1: the panel receives target_roles=true in the %s arm" in beh



# ── follow-on (declared roles, option 3): the oracle replays a DECLARED plan ───────────────────────────────────────────────
def _v1kw(with_roles):
    props = {"disposition": {}, "reply": {}, "question": {}, "ops": {}, "unsupported_category": {}, "research": {}, "title": {}}
    if with_roles:
        props["roles"] = {}
    return {"model": "claude-haiku-4-5", "messages": [], "system": "chart.setTimeframe",
            "output_config": {"format": {"schema": {"properties": props}}}}


def test_v1_oracle_carries_the_plans_declared_reference_when_the_schema_offers_roles():
    import json as _j
    plan = {"disposition": "apply", "ops": [{"action": "chart.setTimeframe", "target": "c2", "args": {"timeframe": "W"}}], "roles": {"reference": "c1"}}
    m = _model(plan)
    m.oracle_groups = {}
    m.item_rec = lambda: {}
    env = _j.loads(m.oracle_reply(_v1kw(True)).content[0].text)
    assert env["roles"] == {"reference": "c1"}
    m2 = _model({k: v for k, v in plan.items() if k != "roles"}); m2.oracle_groups = {}; m2.item_rec = lambda: {}
    assert _j.loads(m2.oracle_reply(_v1kw(True)).content[0].text)["roles"] is None          # offered, none declared: null
    m3 = _model(plan); m3.oracle_groups = {}; m3.item_rec = lambda: {}
    assert "roles" not in _j.loads(m3.oracle_reply(_v1kw(False)).content[0].text)             # not offered: master's envelope


def test_v2_oracle_step_input_carries_an_ops_declared_reference_only():
    assert ab._v2_input({"target": "c2", "args": {"a": 1}, "reference": "c1"}) == {"target": "c2", "args": {"a": 1}, "reference": "c1"}
    assert ab._v2_input({"target": "c2", "args": {"a": 1}}) == {"target": "c2", "args": {"a": 1}}


def test_the_set_loader_accepts_a_declared_plan_and_the_overlay_resolves_its_labels():
    import pathlib
    src = (pathlib.Path(ab.REPO) / "tools/agent_bench.py").read_text(encoding="utf-8")
    assert '{"disposition", "ops", "reply", "question", "roles"}' in src and '{"action", "target", "args", "reference"}' in src
    ov = (pathlib.Path(ab.REPO) / "app/src/agent/qa/agentBench/bench.live.test.jsx").read_text(encoding="utf-8")
    assert "roles: { reference: refOf(plan.roles.reference) }" in ov and "reference: refOf(plan.ops[i].reference)" in ov
