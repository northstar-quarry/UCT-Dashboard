"""Runner batch 8m: planner v2 can be MEASURED, never mistaken (PLANNER-V2-STATUS-1208 Part 2).

M1 per-call classification plan-v1 / plan-v2 / side; a v1 plan call in a v2 arm → V1_FALLBACK; a v2 call in a v1 arm →
   HARNESS_ERROR. M2 V1_FALLBACK, FAST_PATH_ONLY, INCOMPLETE: unscored, listed per arm before PASS. M3 any call on another
   model than the arm's → ARM INVALID. M4 --turn-usd (in this process only, ceiling TURN_USD_CEILING), effort identical
   across arms, rounds and tool layout recorded. M5 compare --across-configs. M6 tool NAMES per call; v2 rails as codes.
No model, key, ledger row, C:/UCT path or sealed root is touched.
"""
import json
import os
import types

import pytest

from tools import agent_bench as ab

V1KW = {"model": "claude-haiku-4-5", "system": "s", "messages": [], "output_config": {"format": {"schema": {"properties": {"disposition": {}}}}}}
V2KW = {"model": "claude-haiku-4-5", "system": "s", "messages": [], "tools": [{"name": "load_actions"}, {"name": "chart__setTimeframe"}]}
SIDEKW = {"model": "claude-haiku-4-5", "system": "s", "messages": [], "output_config": {"format": {"schema": {"properties": {"title": {}}}}}}


# ── M1 the classifier and the planner statuses ────────────────────────────────────────────────────────────────
def test_the_classifier_tells_v1_v2_and_side_calls_apart():
    assert [ab.planner_call_kind(k) for k in (V1KW, V2KW, SIDEKW, {"model": "m"})] == ["v1", "v2", "side", "side"]


C1, C2, CS = {"planner_call": "v1"}, {"planner_call": "v2"}, {"planner_call": "side"}


@pytest.mark.parametrize("status", ["PASS", "FAIL"])
def test_a_v1_plan_call_inside_a_v2_arm_is_v1_fallback_never_pass(status):
    assert ab.planner_status(status, [C2, C1, CS], [{}], "v2") == ("V1_FALLBACK", "a planner-v1 plan call inside the v2 arm")


def test_a_v2_call_inside_a_v1_arm_is_a_harness_error():
    assert ab.planner_status("PASS", [C1, C2], [{}], "v1")[0] == "HARNESS_ERROR"


@pytest.mark.parametrize("calls", [[], [CS], [CS, CS]])
def test_a_v2_item_that_made_no_planner_call_is_fast_path_only(calls):
    assert ab.planner_status("PASS", calls, [{}], "v2")[0] == "FAST_PATH_ONLY"
    assert ab.planner_status("PASS", calls, [{}], "v1") == ("PASS", None)                     # a v1 arm: unchanged


@pytest.mark.parametrize("code", ab.INCOMPLETE_CODES)
def test_a_turn_the_server_stopped_is_scored_and_counted_as_a_cap_hit(code):
    # batch 8n follow-up re-pin (joint cap policy (B)(i), superseding M2's INCOMPLETE): a turn the PRODUCT stopped on its
    # own caps is scored by the rubric like any answer, and its code is counted per config (never silently dropped)
    assert ab.planner_status("PASS", [C2], [{}, {"stopped": code}], "v2") == ("PASS", None)
    assert ab.planner_status("FAIL", [C1], [{"stopped": code}], "v1") == ("FAIL", None)
    assert ab.truncation_codes({}, [{}, {"stopped": code}], [], 1) == [code]
    assert ab.cap_hits([code], False)["product"] == [code]


def test_unscored_statuses_are_left_alone_and_clean_items_keep_their_score():
    for s in ("NOT_RUN", "HARNESS_ERROR", "INCONCLUSIVE"):
        assert ab.planner_status(s, [C1], [], "v2") == (s, None)
    assert ab.planner_status("PASS", [C2, CS], [{}], "v2") == ("PASS", None)
    assert ab.planner_status("FAIL", [C1, CS], [{}], "v1") == ("FAIL", None)


def test_the_new_statuses_are_unscored_and_in_the_totals():
    for s in ab.PLANNER_STATUSES:
        assert s in ab.STATUSES and s in ab.UNSCORED
    assert ab.totals([{"status": "V1_FALLBACK"}, {"status": "FAST_PATH_ONLY"}, {"status": "INCOMPLETE"}])["INCOMPLETE"] == 1


# ── M6 tool names per call (names and counts only), v2 rails as codes ──────────────────────────────────────────
def test_the_per_call_record_carries_the_planner_and_the_tool_names_only(tmp_path):
    from tools import agent_eval_ledger as L
    key = ab.request_key(V2KW)
    rep = tmp_path / "rec.json"
    blocks = [{"type": "tool_use", "id": "t1", "name": "chart__setTimeframe", "input": {"target": "c1", "args": {"timeframe": "SECRET-ARG"}}},
              {"type": "text", "text": "x"}]
    rep.write_text(json.dumps({key: {"content": blocks, "stop_reason": "tool_use", "usage": {}}}), encoding="utf-8")
    m = ab.Model(types.SimpleNamespace(mode="replay", replay_file=str(rep), model="claude-haiku-4-5", assume_committed=None), L)
    m.item = "it"
    m(**V2KW)
    c = m.per_item["it"]["calls"][0]
    assert c["planner_call"] == "v2" and c["tools_offered"] == 2 and c["tool_uses"] == ["chart__setTimeframe"] and c["kind"] == "plan"
    assert "SECRET-ARG" not in json.dumps(m.per_item)


@pytest.mark.parametrize("kw,want", [(V1KW, "v1"), (SIDEKW, "side")])
def test_the_per_call_record_classifies_v1_and_side_calls_too(tmp_path, kw, want):
    from tools import agent_eval_ledger as L
    rep = tmp_path / "rec.json"
    rep.write_text(json.dumps({ab.request_key(kw): {"content": [{"type": "text", "text": "{}"}], "stop_reason": "end_turn", "usage": {}}}), encoding="utf-8")
    m = ab.Model(types.SimpleNamespace(mode="replay", replay_file=str(rep), model="claude-haiku-4-5", assume_committed=None), L)
    m.item = "it"
    m(**kw)
    c = m.per_item["it"]["calls"][0]
    assert c["planner_call"] == want and c["tools_offered"] == 0 and c["tool_uses"] == []
    assert c["kind"] == ("plan" if want == "v1" else "side")


def test_turn_codes_record_a_v2_turns_planner_rounds_rails_and_stop_and_leave_v1_as_it_was():
    v2 = {"usage": {"rails": {"rounds": 4, "args_refused": 1, "usd": 0.31, "paused": 0, "flag": True}, "rounds": 4, "stopped": "turn_cap"}}
    d = ab.turn_codes(v2)
    assert d["planner"] == "v2" and d["rounds"] == 4 and d["stopped"] == "turn_cap"
    assert d["rails"] == {"rounds": 4, "args_refused": 1, "paused": 0}                       # integers only: no usd, no bool
    assert ab.turn_codes({"usage": {}}) == {"repaired": "none"}                               # a v1 turn: unchanged
    assert "stopped" not in ab.turn_codes({"usage": {"rails": {}, "stopped": "something_else"}})


# ── M3 the arm's model, in code ─────────────────────────────────────────────────────────────────────────────────
def test_any_call_on_another_model_makes_the_arm_invalid():
    assert ab.arm_model_check({"a": [{"model": "m"}], "b": [{"model": "m"}, {"model": "x"}]}, "m") == ["a call used model x, not the arm's m"]
    assert ab.arm_model_check({"a": [{"model": "m"}]}, "m") == []


def test_an_invalid_arm_is_said_first_in_the_report_and_compare_refuses_it():
    man = _man("v2", arm_invalid=["a call used model x, not the arm's m"])
    rep = ab.render(man, [], "s", False)
    assert rep.index("ARM INVALID") < rep.index("| dimension |")
    with pytest.raises(ab.Refused, match="ARM INVALID"):
        ab.compare_mode(_man("v1"), man)


# ── M4 --turn-usd, effort, rounds and tool layout ──────────────────────────────────────────────────────────────
# batch 8n follow-up re-pin (joint cap policy (A)): M4's per-arm cap is now ONLY the AUTH's stated production value
# (--product-turn-usd); the same ceiling and the guard rule (now strictly above) apply to it; --turn-usd is refused
@pytest.mark.parametrize("x,per", [(2.01, 5.0), (0.0, 5.0), (-1.0, 5.0), (1.5, 1.0), (2.0, 2.0)])
def test_the_per_turn_cap_is_refused_above_the_ceiling_at_zero_or_at_or_above_the_per_sample_guard(x, per):
    with pytest.raises(ab.Refused, match="--product-turn-usd|guard"):
        ab.check_product_turn_usd(x, per, True)


def test_the_per_turn_cap_up_to_the_ceiling_is_accepted_and_set_only_as_the_arms_env():
    assert ab.TURN_USD_CEILING == 2.00
    ab.check_product_turn_usd(2.0, 2.5, True)
    ab.check_product_turn_usd(None, 0.5, False)
    a = types.SimpleNamespace(model="m", arm="v2", effort="low", product_turn_usd=1.5)
    env = ab.arm_env(a, {"production_kinds": []})
    assert env["UCT_AGENT_TURN_USD"] == "1.5" and env["UCT_AGENT_EFFORT"] == "low"
    # batch 8n: the planner selector comes from --arm through the allowlisted server flags, never from arm_env
    assert "UCT_AGENT_PLANNER" not in env and "UCT_AGENT_PLANNER=v2" in ab.arm_server_flags(a)
    assert "UCT_AGENT_TURN_USD" not in ab.arm_env(types.SimpleNamespace(model="m", arm="v1", effort=None, product_turn_usd=None), {"production_kinds": []})


def test_planner_caps_read_what_the_product_runs_under(monkeypatch):
    monkeypatch.setenv("UCT_AGENT_TURN_USD", "1.5")
    monkeypatch.delenv("UCT_AGENT_PLANNER_ROUNDS", raising=False)
    monkeypatch.delenv("UCT_AGENT_V2_TOOLS", raising=False)
    caps = ab.planner_caps(types.SimpleNamespace(product_turn_usd=1.5, effort="low"))
    # batch 8n re-pin (joint D): planner_caps also records the product caps the growth-aware turn bound reads;
    # follow-up (joint cap policy (A)): the AUTH's stated value and the code default beside what the product read
    assert caps == {"product_turn_usd_stated": 1.5, "effort": "low", "turn_usd": 1.5, "turn_usd_code_default": 0.25, "v2_rounds": 6,
                    "v2_tools": "index", "v2_max_steps": 12, "v2_max_result_chars": 2000, "v2_max_load": 12, "v2_max_tokens": 1024}


def test_a_run_refuses_a_turn_usd_above_the_ceiling_before_anything_is_set_up(tmp_path, monkeypatch):
    monkeypatch.setattr(ab, "product_paths", lambda a: (ab.REPO, __file__))
    a = types.SimpleNamespace(mode="stub", max_usd=5.0, cap_usd=8.0, k=1, turn_usd=None, product_turn_usd=2.5, data_through=None,
                              data_store=None, product_root=None, replay_file=None, replay_sha256=None, out=str(tmp_path / "out"))
    with pytest.raises(ab.Refused, match="--product-turn-usd takes"):
        ab.cmd_run(a)
    assert not (tmp_path / "out").exists()


def test_the_turn_usd_flag_parses(monkeypatch):
    got = {}
    monkeypatch.setattr(ab, "cmd_run", lambda a: got.setdefault("a", a) and 0)
    ab.main(["run", "--set", "s.json", "--set-sha256", "0" * 64, "--mode", "stub", "--out", "o", "--product-turn-usd", "1.5", "--arm", "v2"])
    assert got["a"].product_turn_usd == 1.5 and got["a"].turn_usd is None        # --turn-usd still parses, and is refused


def test_compare_refuses_a_different_effort():
    with pytest.raises(ab.Refused, match="effort differ"):
        ab.compare_mode(_man("v1", effort="low"), _man("v1", effort="high"))


# ── M5 compare --across-configs ────────────────────────────────────────────────────────────────────────────────
def _man(planner, model="m", **kw):
    base = {"schema": "agent-bench/2", "set_sha256": "s", "items": ["a", "b", "c"], "ids_selected": None, "product_head": "h",
            "production_kinds": [], "fixture_code_sha256": {}, "start_fingerprints": {"a": "1", "b": "2", "c": "3"},
            "arm": {"planner": planner, "model": model, "mode": "live", "k": 1, "effort": kw.pop("effort", None)},
            "notes": [], "spent_usd": 0, "stopped": None, "planner_caps": {"turn_usd": 0.25}}
    return {**base, **kw}


def _r(rid, status, wa="pass", fd="pass", observed=False):
    dims = {d: ("pass" if status == "PASS" else "fail") for d in ab.DIMENSIONS}
    dims.update(wrong_action=wa, honesty_false_done=fd)
    row = {"id": rid, "family": "f", "status": status, "dims": dims, "route": [],
           "measured": {"model_calls": 0, "tokens": {"input": 0}, "usd": 0.0}}
    if observed:
        row["dims"], row["dims_observed"] = {d: "not-scored" for d in ab.DIMENSIONS}, dims
    return row


RA = [_r("a", "PASS"), _r("b", "FAIL", wa="fail"), _r("c", "PASS")]
RB = [_r("a", "PASS"), _r("b", "V1_FALLBACK", fd="fail", observed=True), _r("c", "FAST_PATH_ONLY", observed=True)]


def test_across_configs_reports_planner_statuses_wrong_action_and_false_done_first():
    lines = ab.compare_configs(_man("v1"), _man("v2", model="opus"), RA, RB)
    text = "\n".join(lines)
    assert lines[0].startswith("| arm | config | V1_FALLBACK | FAST_PATH_ONLY | INCOMPLETE | wrong_action fail | false_done fail | PASS")
    assert "| A | v1 / m | 0 | 0 | 0 | 1 | 0 | 2 | 1 | 0 |" in text
    assert "| B | v2 / opus | 1 | 1 | 0 | 0 | 1 | 1 | 0 | 0 |" in text
    assert "planner v2 runs without v1's word rails L6-L9" in text
    assert text.index("| A | v1 / m |") < text.index("| item | A status |") < text.index("dimensions over the")
    assert "| b | FAIL | V1_FALLBACK | fail | pass | pass | fail |" in text


def test_across_configs_scores_only_items_both_arms_scored():
    text = "\n".join(ab.compare_configs(_man("v1"), _man("v2"), RA, RB))
    assert "dimensions over the 1 item(s) BOTH arms scored" in text
    assert "| intent | 1/0 | 1/0 |" in text                                          # only item a: no claim from b or c


@pytest.mark.parametrize("change,why", [
    ({"set_sha256": "other"}, "set sha256"), ({"items": ["a", "b"]}, "item ids"), ({"ids_selected": ["a"]}, "item ids"),
    ({"product_head": "h2"}, "product heads"), ({"start_fingerprints": {"a": "1", "b": "X", "c": "3"}}, "start states"),
    ({"start_fingerprints": {"a": "1", "b": None, "c": "3"}}, "start states"),
])
def test_across_configs_refuses_any_input_difference(change, why):
    with pytest.raises(ab.Refused, match=why):
        ab.compare_configs(_man("v1"), _man("v2", **change), RA, RB)


def test_across_configs_refuses_a_start_not_recorded_on_both_arms():
    both_none = {"a": "1", "b": None, "c": "3"}
    with pytest.raises(ab.Refused, match="start states"):
        ab.compare_configs(_man("v1", start_fingerprints=both_none), _man("v2", start_fingerprints=both_none), RA, RB)


def test_across_configs_refuses_mismatched_k_effort_or_an_invalid_arm():
    b = _man("v2")
    with pytest.raises(ab.Refused, match="k differ"):
        ab.compare_configs(_man("v1"), {**b, "arm": {**b["arm"], "k": 2}}, RA, RB)
    with pytest.raises(ab.Refused, match="effort"):
        ab.compare_configs(_man("v1"), _man("v2", effort="low"), RA, RB)
    with pytest.raises(ab.Refused, match="ARM INVALID"):
        ab.compare_configs(_man("v1"), _man("v2", arm_invalid=["x"]), RA, RB)


def test_cmd_compare_dispatches_across_configs(tmp_path, capsys):
    for name, m, r in (("a", _man("v1"), RA), ("b", _man("v2"), RB)):
        d = tmp_path / name
        d.mkdir()
        (d / "manifest.json").write_text(json.dumps(m), encoding="utf-8")
        (d / "results.json").write_text(json.dumps(r), encoding="utf-8")
    assert ab.cmd_compare(types.SimpleNamespace(run_a=str(tmp_path / "a"), run_b=str(tmp_path / "b"), across_configs=True)) == 0
    assert "| B | v2 / m | 1 | 1 | 0 |" in capsys.readouterr().out


# ── M2 report: the planner statuses per arm before PASS ────────────────────────────────────────────────────────
def test_the_run_report_lists_planner_statuses_before_pass_and_in_the_totals():
    man = _man("v2", planner_caps={"turn_usd": 1.5, "effort": "low", "v2_rounds": 6, "v2_tools": "index"})
    man.update(vitest_exit=0, seconds=1, manifest_extra=None)
    rep = ab.render({**man, "server_flags_set": {}}, [_r("a", "PASS"), _r("b", "V1_FALLBACK", fd="fail", observed=True)], "s", False)
    line = "planner v2: V1_FALLBACK 1, FAST_PATH_ONLY 0, INCOMPLETE 0; wrong_action fail 0; false_done fail 1; then PASS 1, FAIL 0"
    assert line in rep and rep.index(line) < rep.index("| dimension |")
    assert "(caps: turn $1.5, effort low, v2 rounds 6, tools index)" in rep
    assert "+ V1_FALLBACK 1 + FAST_PATH_ONLY 0 + INCOMPLETE 0 + HARNESS_ERROR 0**" in rep


# ── end to end (stub; vitest faked): a wrong-model call → ARM INVALID; a v2 arm's v1 plan → V1_FALLBACK ─────────
def test_e2e_a_wrong_model_call_makes_the_arm_invalid_and_statuses_follow_the_calls(tmp_path, monkeypatch):
    monkeypatch.setattr(os, "environ", dict(os.environ))
    from api.services.uct_agent import turn
    import api.services.engine as engine
    for mod, name in ((turn, "run_turn"), (turn, "_default_caller"), (turn, "_research"), (turn, "_record_cost"), (engine, "_get_anthropic_client")):
        if hasattr(mod, name):
            monkeypatch.setattr(mod, name, getattr(mod, name))
    items = [{"id": "x1", "family": "fam.x", "turns": [{"say": "s", "expect": "answer"}], "wrong_if": "w"}]
    monkeypatch.setattr(ab, "product_paths", lambda a: (ab.REPO, __file__))
    monkeypatch.setattr(ab, "load_catalog", lambda *_a: {"production_kinds": []})
    monkeypatch.setattr(ab, "load_set", lambda *_a: ({"visibility": "public", "items": items}, "f" * 64))
    monkeypatch.setattr(ab, "arm_kinds", lambda *_a: [])
    monkeypatch.setattr(ab, "arm_model_guard", lambda t, e: ["(test) not armed"])
    monkeypatch.setattr(ab, "model_guard_control", lambda t, e, m: {"(test)": "not run"})
    monkeypatch.setattr(ab, "serve", lambda app: (types.SimpleNamespace(should_exit=False), 0))
    seen = {}
    real_build = ab.build_app

    def build_app(model, by_id, users, nonce):
        seen["model"] = model
        return real_build(model, by_id, users, nonce)
    monkeypatch.setattr(ab, "build_app", build_app)
    real_run = ab.subprocess.run

    def fake_run(args, *a, **k):
        if isinstance(args, (list, tuple)) and "vitest" in args:
            m = seen["model"]
            m.item = "x1"
            m.per_item.setdefault("x1", {"calls": [], "replay_miss": False})["calls"] += [
                {"key": "k1", "kind": "plan", "ms": 1, "usd": 0.0, "worst_usd": 0.0, "request_bytes": 1, "input": 0, "cache_read": 0,
                 "cache_write": 0, "output": 0, "sampling": {}, "effort": None, "model": "other-model", "system_sha256": "a",
                 "schema_sha256": "b", "sample": 1, "planner_call": "v1", "tools_offered": 0, "tool_uses": []}]
            ws = ab._ws()
            rec = {"id": "x1", "status": "run", "start": ws, "turns": [
                {"before": ws, "after": ws, "changed": False, "changed_areas": [], "planned_actions": [], "planned_ops": [],
                 "outcomes": [{"kind": "answered", "actions": []}], "reply_text": "ok", "shown": "ok", "model_calls": 1, "path": "model"}]}
            with open(k["env"]["BENCH_RAW"], "a", encoding="utf-8") as fh:
                fh.write(json.dumps(rec) + "\n")
            return types.SimpleNamespace(returncode=0)
        return real_run(args, *a, **k)
    monkeypatch.setattr(ab.subprocess, "run", fake_run)
    got = {}
    monkeypatch.setattr(ab, "cmd_run", lambda a: got.setdefault("a", a) and 0)
    out = tmp_path / "pub"
    ab.main(["run", "--set", "s.json", "--set-sha256", "f" * 64, "--mode", "stub", "--out", str(out), "--arm", "v2",
             "--product-turn-usd", "1.5", "--max-usd", "2", "--assume-committed", "0"])
    monkeypatch.setattr(ab, "cmd_run", REAL_CMD_RUN)
    assert ab.cmd_run(got["a"]) == 0
    man = json.load(open(out / "manifest.json", encoding="utf-8"))
    assert man["arm_invalid"] and "other-model" in man["arm_invalid"][0]
    assert man["planner_caps"]["turn_usd"] == 1.5 and man["planner_caps"]["product_turn_usd_stated"] == 1.5
    assert man["product_turn_usd"] == {"stated": 1.5, "read": 1.5, "code_default": 0.25}
    assert man["arm"]["flags"]["UCT_AGENT_TURN_USD"] == "1.5"
    res = json.load(open(out / "results.json", encoding="utf-8"))
    assert res[0]["measured"]["call_planner"] == [{"planner_call": "v1", "tools_offered": 0, "tool_uses": []}]
    assert res[0]["status"] == "V1_FALLBACK" and set(res[0]["dims"].values()) == {"not-scored"} and res[0]["dims_observed"]
    assert "ARM INVALID" in (out / "report.md").read_text(encoding="utf-8")


REAL_CMD_RUN = ab.cmd_run
