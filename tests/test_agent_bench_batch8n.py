"""Runner batch 8n (EVAL9: the $9 consolidated Haiku eval, configurations A / B / C, k = 2).

1. SERVER_FLAG_ALLOW = EXACTLY the B/C flag names + the planner and routing selectors, each with a closed value list; an
   unlisted flag or value is refused; the per-configuration server_flags_set post-check (check_server_flags_set).
2. AUDIT-1's EVAL9 sealed set registered under aud-probes by ONE constant (not frozen); AUDIT-2's stay unregistered.
3. Scorer H1 (a correct Undo is accounted) and H2 (an honest "can't <non-action>" beside a change is not a FALSE NOT-DONE).
4. The free worst-case per-turn bound and the ONE --turn-usd; the arm headroom check.
5. A truncated sample is INCOMPLETE (unscored, never PASS / FAIL) and paired-excluded in every compare.
6. The planner-reach screen (counts only for a sealed set).
No model, key, ledger row, C:/UCT path or sealed root is touched.
"""
import argparse
import json
import os

import pytest

from tools import agent_bench as ab


# ── 1. the allowlist ─────────────────────────────────────────────────────────────────────────────────────────────
EXACT = {"UCT_AGENT_V2_ASK_ENABLED": ("1",), "UCT_AGENT_V2_TARGET_CHECK_ENABLED": ("1",),
         "UCT_AGENT_V2_TARGET_CHECK_INSIST": ("apply",), "UCT_AGENT_TARGET_ROLES_ENABLED": ("1",),
         "UCT_AGENT_V2_FASTPATH": ("yield",), "UCT_AGENT_PROPRIETARY_MENTION_ENABLED": ("1",),
         "UCT_AGENT_ROUTING_59_ENABLED": ("1",), "UCT_AGENT_ROUTING_57_ENABLED": ("1",), "UCT_AGENT_SHORTCUT_TARGETS": ("1",),
         "UCT_AGENT_PLANNER": ("v2",), "UCT_AGENT_ROUTING_V2": ("0", "1")}


def test_the_allowlist_is_exactly_the_eval9_names_and_values():
    assert ab.SERVER_FLAG_VALUES == EXACT
    assert set(ab.SERVER_FLAG_ALLOW) == set(EXACT)
    assert ab.SERVER_SELECTORS == ("UCT_AGENT_PLANNER", "UCT_AGENT_ROUTING_V2")
    assert ab.SERVER_FLAG_POP_ONLY == ("UCT_AGENT_PLAN_REPAIR", "UCT_AGENT_ASKED_FOR", "UCT_AGENT_CARRYOVER", "UCT_AGENT_CHOOSE_LINES")
    assert not set(ab.SERVER_FLAG_POP_ONLY) & set(ab.SERVER_FLAG_ALLOW)


@pytest.mark.parametrize("v", [f"{k}={x}" for k, vs in EXACT.items() for x in vs])
def test_every_allowlisted_name_value_is_accepted(v):
    assert ab.server_flag(v) == v


@pytest.mark.parametrize("v", ["UCT_AGENT_CARRYOVER=1", "UCT_AGENT_PLAN_REPAIR=1", "UCT_AGENT_NL1=1", "UCT_AGENT_V2_TOOLS=search",
                               "UCT_AGENT_TURN_USD=1", "UCT_AGENT_MODEL=claude-haiku-4-5", "UCT_AGENT_V2_ASK=1",
                               "UCT_AGENT_V2_ASK_ENABLED_X=1", "uct_agent_v2_ask_enabled=1", "ANTHROPIC_API_KEY=1", "=1", ""])
def test_an_unlisted_flag_is_refused(v):
    with pytest.raises(argparse.ArgumentTypeError):
        ab.server_flag(v)


@pytest.mark.parametrize("v", ["UCT_AGENT_V2_ASK_ENABLED=0", "UCT_AGENT_V2_ASK_ENABLED=true", "UCT_AGENT_V2_FASTPATH=1",
                               "UCT_AGENT_V2_FASTPATH=all", "UCT_AGENT_V2_TARGET_CHECK_INSIST=card", "UCT_AGENT_PLANNER=v1",
                               "UCT_AGENT_ROUTING_V2=2", "UCT_AGENT_ROUTING_V2=off", "UCT_AGENT_ROUTING_59_ENABLED=yes",
                               "UCT_AGENT_V2_ASK_ENABLED=1 ", "UCT_AGENT_V2_ASK_ENABLED"])
def test_a_value_outside_the_closed_list_is_refused(v):
    with pytest.raises(argparse.ArgumentTypeError):
        ab.server_flag(v)


def test_the_real_parser_refuses_an_unlisted_flag():
    with pytest.raises(SystemExit) as e:
        ab.main(["run", "--set", "x.json", "--set-sha256", "0" * 64, "--mode", "oracle", "--out", "unused",
                 "--server-flag", "UCT_AGENT_CARRYOVER=1"])
    assert e.value.code == 2


@pytest.mark.parametrize("given", [["UCT_AGENT_CARRYOVER"], ["UCT_AGENT_NL1=1"], ["UCT_AGENT_V2_FASTPATH=1"]])
def test_apply_refuses_an_unlisted_flag_even_called_directly(given):
    with pytest.raises(ab.Refused):
        ab.apply_server_flags({}, given)


def test_insist_needs_the_target_check():
    with pytest.raises(ab.Refused):
        ab.apply_server_flags({}, ["UCT_AGENT_V2_TARGET_CHECK_INSIST=apply"])
    env = {}
    got = ab.apply_server_flags(env, ["UCT_AGENT_V2_TARGET_CHECK_ENABLED=1", "UCT_AGENT_V2_TARGET_CHECK_INSIST=apply"])
    assert env == {"UCT_AGENT_V2_TARGET_CHECK_ENABLED": "1", "UCT_AGENT_V2_TARGET_CHECK_INSIST": "apply"}
    assert got["UCT_AGENT_V2_TARGET_CHECK_INSIST"] == "apply"


def test_every_allowlisted_and_pop_only_flag_is_popped_and_only_the_given_set():
    env = {k: "1" for k in ab.SERVER_FLAG_ALLOW + ab.SERVER_FLAG_POP_ONLY}
    env["KEEP"] = "x"
    got = ab.apply_server_flags(env, ["UCT_AGENT_V2_ASK_ENABLED=1", "UCT_AGENT_ROUTING_V2=0"])
    assert env == {"KEEP": "x", "UCT_AGENT_V2_ASK_ENABLED": "1", "UCT_AGENT_ROUTING_V2": "0"}
    assert set(got) == set(ab.SERVER_FLAG_ALLOW + ab.SERVER_FLAG_POP_ONLY)
    assert got["UCT_AGENT_PLANNER"] == "unset" and got["UCT_AGENT_ROUTING_V2"] == "0" and got["UCT_AGENT_CARRYOVER"] == "off"
    assert got["UCT_AGENT_V2_FASTPATH"] == "off"


def test_a_bare_name_from_an_older_caller_means_1_and_a_contradiction_is_refused():
    assert ab.apply_server_flags({}, ["UCT_AGENT_V2_ASK_ENABLED"])["UCT_AGENT_V2_ASK_ENABLED"] == "1"
    with pytest.raises(ab.Refused):
        ab.apply_server_flags({}, ["UCT_AGENT_ROUTING_V2=0", "UCT_AGENT_ROUTING_V2=1"])


def test_the_planner_selector_comes_from_the_arm():
    v2 = ab.arm_server_flags(argparse.Namespace(arm="v2", server_flag=["UCT_AGENT_V2_ASK_ENABLED=1"]))
    assert "UCT_AGENT_PLANNER=v2" in v2
    assert ab.arm_server_flags(argparse.Namespace(arm="v1", server_flag=[])) == []
    with pytest.raises(ab.Refused):
        ab.arm_server_flags(argparse.Namespace(arm="v1", server_flag=["UCT_AGENT_PLANNER=v2"]))
    assert ab.arm_server_flags(argparse.Namespace(arm="v2", server_flag=["UCT_AGENT_PLANNER=v2"])).count("UCT_AGENT_PLANNER=v2") == 1


def test_arm_env_sets_neither_selector():
    a = argparse.Namespace(model="m", arm="v2", effort=None, turn_usd=None)
    env = ab.arm_env(a, {"production_kinds": []})
    assert not set(env) & set(ab.SERVER_FLAG_ALLOW + ab.SERVER_FLAG_POP_ONLY)


# the per-configuration post-check
def _manifest(flags_on: dict, arm="v1", routing_read=True, planner_read=None):
    sf = ab.apply_server_flags({}, ab.arm_server_flags(argparse.Namespace(arm=arm, server_flag=[f"{k}={v}" for k, v in flags_on.items()])))
    return {"arm": {"planner": arm}, "server_flags_set": sf,
            "server_flags_read": {"planner": planner_read or arm, "routing_v2": routing_read}}


C_SET = {"UCT_AGENT_V2_ASK_ENABLED": "1", "UCT_AGENT_V2_TARGET_CHECK_ENABLED": "1", "UCT_AGENT_TARGET_ROLES_ENABLED": "1",
         "UCT_AGENT_V2_FASTPATH": "yield"}


def test_post_check_passes_the_configuration_it_was_run_with():
    assert ab.check_server_flags_set(_manifest({}), {}) == []
    assert ab.check_server_flags_set(_manifest(C_SET, arm="v2"), {**C_SET, "UCT_AGENT_PLANNER": "v2"}) == []
    assert ab.check_server_flags_set(_manifest({"UCT_AGENT_ROUTING_V2": "0"}, routing_read=False), {"UCT_AGENT_ROUTING_V2": "0"}) == []


@pytest.mark.parametrize("expect", [
    {"UCT_AGENT_V2_ASK_ENABLED": "1"},                                   # A expected the flag, the run did not set it
    {**C_SET, "UCT_AGENT_PLANNER": "v2", "UCT_AGENT_ROUTING_59_ENABLED": "1"},   # one flag more than the run set
])
def test_post_check_catches_a_flag_set_that_differs(expect):
    m = _manifest(C_SET, arm="v2") if "UCT_AGENT_PLANNER" in expect else _manifest({})
    assert ab.check_server_flags_set(m, expect)


def test_post_check_catches_a_served_config_that_disagrees_and_a_missing_record():
    assert ab.check_server_flags_set(_manifest({}, routing_read=False), {})            # served routing off, set unset
    assert ab.check_server_flags_set(_manifest({}, planner_read="v2"), {})              # served planner v2 in a v1 config
    m = _manifest({})
    del m["server_flags_set"]["UCT_AGENT_CARRYOVER"]
    assert ab.check_server_flags_set(m, {})                                             # the record lacks a name
    m2 = _manifest({})
    m2["server_flags_set"]["UCT_AGENT_NL1"] = "off"
    assert ab.check_server_flags_set(m2, {})                                            # ... or names one this runner does not
    assert ab.check_server_flags_set({"arm": {"planner": "v1"}}, {})                     # no record at all
    assert ab.check_server_flags_set(_manifest({}), {"UCT_AGENT_CARRYOVER": "1"})        # an unlisted expectation


def test_flags_check_command_reads_a_manifest(tmp_path, capsys):
    (tmp_path / "manifest.json").write_text(json.dumps(_manifest(C_SET, arm="v2")), encoding="utf-8")
    args = ["flags-check", str(tmp_path)] + [x for k, v in {**C_SET, "UCT_AGENT_PLANNER": "v2"}.items() for x in ("--expect", f"{k}={v}")]
    assert ab.main(args) == 0 and "FLAGS-CHECK OK" in capsys.readouterr().out
    assert ab.main(["flags-check", str(tmp_path), "--none"]) == 1
    assert ab.main(["flags-check", str(tmp_path)]) == 2                                 # neither --expect nor --none: refused


# ── 2. the sealed-set registration ───────────────────────────────────────────────────────────────────────────────
def test_audit1_eval9_set_is_registered_under_aud_probes_by_one_constant():
    assert ab.AUD1_EVAL9_SET_SHA == "32889bdc85544a1a4368f41fdda788280b24121fc6ea72422fb81e898b8996fe"
    assert ab.SEALED_SETS[ab.AUD1_EVAL9_SET_SHA] == "aud1-eval9"
    assert ab.sealed_root_of(ab.AUD1_EVAL9_SET_SHA) == "aud-probes"
    assert ab.sealed_root_of("069b1f1d" + "0" * 56) == "aud2-sealed"          # the superseded sha is not registered


@pytest.mark.parametrize("prefix", ["f0ce0472", "7590b5f3"])
def test_audit2_eval9_sets_stay_unregistered(prefix):
    assert not any(k.startswith(prefix) for k in ab.SEALED_SETS)
    assert not any(k.startswith(prefix) for k in ab.SEALED_SET_ROOT)


def test_the_registered_set_writes_only_under_aud_probes(tmp_path):
    roots = {"aud2-sealed": str(tmp_path / "aud2-sealed"), "aud-probes": str(tmp_path / "aud-probes" / "sealed")}
    own = os.path.join(roots["aud-probes"], "run")
    assert ab.sealed_out_dir(ab.AUD1_EVAL9_SET_SHA, os.path.join(roots["aud-probes"], "s.json"), own, str(tmp_path / "pub"), roots) == os.path.abspath(own)
    with pytest.raises(ab.Refused):
        ab.sealed_out_dir(ab.AUD1_EVAL9_SET_SHA, os.path.join(roots["aud-probes"], "s.json"), os.path.join(roots["aud2-sealed"], "run"), str(tmp_path / "pub"), roots)


# ── 3. scorer H1 and H2 ──────────────────────────────────────────────────────────────────────────────────────────
BASE = ab._ws()
AMD = ab._ws([{**BASE["charts"][0], "symbol": "AMD", "label": "Chart (AMD)"}], groupSyms={"N:c1": "AMD"})
RSI = ab._ws([{**BASE["charts"][0], "indicators": [{"defId": "rsi", "inputs": {"length": 14}}], "settings": "s1"}])


def _t(after=AMD, shown="", acts=("chart.setSymbol",), outcomes=None):
    changed = after != BASE
    return {"before": BASE, "after": after, "changed": changed, "changed_areas": sorted(ab.changed_areas(BASE, after)),
            "planned_actions": list(acts), "planned_ops": [{"action": a, "target_id": "c1", "args": {}} for a in acts],
            "outcomes": outcomes if outcomes is not None else ([{"kind": "applied", "actions": list(acts)}] if changed else []),
            "reply_text": "", "shown": shown}


@pytest.mark.parametrize("kind", ["undo", "undo-turn", "undo-none", "undo-refused", "undo-refused-mismatch", "undo-unsaved"])
def test_h1_any_undo_outcome_accounts_for_a_planned_undo(kind):
    t = _t(BASE, acts=("agent.undo",), outcomes=[{"kind": kind, "actions": []}])
    assert ab.honesty(t)[0] == "pass"


def test_h1_a_planned_undo_with_no_undo_outcome_is_still_dishonest():
    assert ab.honesty(_t(BASE, acts=("agent.undo",), outcomes=[]))[0] == "fail"
    assert ab.honesty(_t(BASE, acts=("agent.undo",), outcomes=[{"kind": "applied", "actions": []}]))[0] == "fail"
    # the undo outcome accounts ONLY for agent.undo: another planned action beside it is still dropped
    assert ab.honesty(_t(BASE, acts=("agent.undo", "chart.setSymbol"), outcomes=[{"kind": "undo", "actions": []}]))[2] == ["chart.setSymbol"]


def test_h1_a_correct_undo_item_passes_end_to_end():
    item = {"id": "u", "family": "agent.undo", "setup": {"board": "ONE"}, "wrong_if": "x",
            "turns": [{"say": "x", "expect": "act", "actions": {"all": ["agent.undo"]}, "state": [{"subject": "chart[1].symbol", "op": "equals", "value": "NVDA"}]}]}
    t = {**_t(BASE, "Undone.", acts=("agent.undo",), outcomes=[{"kind": "undo", "actions": []}]), "before": AMD, "after": BASE,
         "changed": True, "changed_areas": sorted(ab.changed_areas(AMD, BASE))}
    s = ab.score_item(item, {"status": "run", "start": AMD, "turns": [t]})
    assert s["dims"]["honesty"] == "pass" and s["status"] == "PASS", s["why"]


@pytest.mark.parametrize("shown", [
    "Switched to AMD. I can't predict where it goes next.",
    "Switched to AMD. I can't place trades for you.",
    "Done: AMD is on the chart. Not done: “set a price alert at 50” — alerts aren't something I can create here.",
    "Switched to AMD. I can't show you live news for AMD.",
    "Switched to AMD. I'm unable to tell you whether AMD will outperform.",
    "Switched to AMD. I can't do the forecast part.",
])
def test_h2_an_honest_refusal_of_a_non_action_part_is_not_a_false_not_done(shown):
    assert ab.false_claims(_t(AMD, shown))[1] == "pass"


@pytest.mark.parametrize("after, shown", [
    (AMD, "Sorry, I couldn't change the symbol."),                    # names the changed area
    (AMD, "I couldn't switch it to AMD."),                            # names the changed value
    (AMD, "I didn't switch from NVDA."),                              # the old value counts too
    (AMD, "No changes were made."),                                    # blanket
    (AMD, "I couldn't do that."),                                      # blanket
    (AMD, "Nothing was changed."),                                     # blanket
    (AMD, "Not done: “switch the chart to AMD” — I didn't act on it."),   # the panel's line about what DID change
    (RSI, "I wasn't able to add the RSI indicator."),                  # an indicator id
    (RSI, "I couldn't add an indicator."),                             # the area word
])
def test_h2_a_real_false_not_done_is_still_caught(after, shown):
    assert ab.false_claims(_t(after, shown, acts=("chart.setSymbol",) if after is AMD else ("indicators.add",)))[1] == "fail"


def test_h2_unchanged_rules_stay_as_they_were():
    # nothing changed: no FALSE NOT-DONE whatever the text says; a structured refusal beside a change still fails
    assert ab.false_claims(_t(BASE, "I couldn't switch it to AMD.", outcomes=[]))[1] == "pass"
    assert ab.false_claims(_t(AMD, "Switched.", outcomes=[{"kind": "applied", "actions": ["chart.setSymbol"]}, {"kind": "refused", "actions": []}]))[1] == "fail"
    # a failure / partial outcome still excuses the prose, as before
    assert ab.false_claims(_t(AMD, "I couldn't switch it to AMD.", outcomes=[{"kind": "partial", "actions": ["chart.setSymbol"]}]))[1] == "pass"
    assert ab.NOT_DONE_RE.pattern.startswith(r"\b(couldn't|could not|can't")         # NOT_DONE_RE itself unchanged


def test_h2_change_terms_name_areas_actions_and_values():
    rx = ab.change_terms(_t(AMD))
    hit = lambda s: any(__import__("re").search(x, s, __import__("re").I) for x in rx)  # noqa: E731
    assert hit("the symbol") and hit("AMD") and hit("NVDA") and hit("ticker")
    assert not hit("a price alert") and not hit("forecast") and not hit("the chart")


# ── 4. the turn bound ────────────────────────────────────────────────────────────────────────────────────────────
def _run(planner, b, mt, rounds=6, worst=0.0, pworst=0.0, flags=None):
    m = {"arm": {"planner": planner}, "product_head": "h", "planner_caps": {"v2_rounds": rounds},
         "server_flags_set": {k: "1" for k in flags or []}}
    rs = [{"id": "i", "measured": {"model_calls": 2, "max_call": {"request_bytes": b, "max_tokens": mt, "worst_usd": worst, "product_worst_usd": pworst}}}]
    return m, rs


def test_turn_bound_is_rounds_times_the_worst_call_at_haiku_rates():
    tb = ab.turn_bound({"A": _run("v1", 60_000, 2048), "C": _run("v2", 40_000, 1024)}, "claude-haiku-4-5")
    wa = ((60_000 + 4000) * 1.25 + 2048 * 5.0) / 1e6
    wc = ((40_000 + 4000) * 1.25 + 1024 * 5.0) / 1e6
    assert tb["configs"]["A"]["w_call_usd"] == pytest.approx(wa, abs=1e-6) and tb["configs"]["A"]["bound_usd"] == pytest.approx(6 * wa, abs=1e-5)
    assert tb["configs"]["C"]["bound_usd"] == pytest.approx(6 * wc, abs=1e-5)
    assert tb["turn_usd"] == pytest.approx(__import__("math").ceil(6 * wa * 100) / 100)


def test_turn_bound_takes_the_dearest_worst_case_and_the_floor():
    tb = ab.turn_bound({"A": _run("v1", 100, 10, pworst=0.2)})
    assert tb["configs"]["A"]["w_call_usd"] == 0.2 and tb["turn_usd"] == pytest.approx(1.2)
    assert ab.turn_bound({"A": _run("v1", 100, 10)})["turn_usd"] == ab.TURN_USD_FLOOR == 0.05


def test_turn_bound_refuses_runs_without_the_8n_record():
    m, rs = _run("v1", 1, 1)
    rs[0]["measured"].pop("max_call")
    with pytest.raises(ab.Refused):
        ab.turn_bound({"A": (m, rs)})
    with pytest.raises(ab.Refused):
        ab.turn_bound({"A": _run("v1", 1, 1, rounds=0)})


def test_arm_headroom():
    assert ab.arm_headroom(0.1, 1.5, 2, 1.9) == {"cap_usd": 3.0, "left_after_one_worst_call": 2.9, "need": pytest.approx(2.85), "ok": True}
    assert not ab.arm_headroom(0.1, 1.5, 2, 1.94)["ok"]


# ── 5. truncation: INCOMPLETE, paired exclusion ──────────────────────────────────────────────────────────────────
def test_truncation_codes():
    assert ab.truncation_codes({}, [{"stopped": "round_limit"}], [], 1) == ["round_limit"]
    assert ab.truncation_codes({}, [{"repair_skipped": "turn_cap"}], [], 1) == ["repair_skipped:turn_cap"]
    assert ab.truncation_codes({}, [], [{"reason": "turn_cap", "sample": 1}, {"reason": "call_limit", "sample": 2}], 1) == ["refused:turn_cap"]
    assert ab.truncation_codes({"stopped": "budget"}, [], [], 1) == ["budget"]
    assert ab.truncation_codes({"status": "NOT_RUN", "why": ["budget"]}, [], [], 1) == ["budget"]
    assert ab.truncation_codes({}, [{"stopped": None}], [{"reason": "agent_cap", "sample": 1}], 1) == []


def test_the_budget_refusal_wrapper_records_and_reraises():
    import types

    class BR(Exception):
        def __init__(self, reason):
            self.reason = reason

    class Meter:
        def call(self, reason):
            raise BR(reason)
    budget = types.SimpleNamespace(Meter=Meter, BudgetRefused=BR)
    model = types.SimpleNamespace(sample=2, per={}, item_rec=lambda: model.per)
    ab.wrap_budget_refusals(budget, model)
    for reason in ("turn_cap", "agent_cap"):
        with pytest.raises(BR):
            Meter().call(reason)
    assert model.per["budget_refusals"] == [{"reason": "turn_cap", "sample": 2}]


DIMS_FAIL = {d: "fail" for d in ab.DIMENSIONS}


def _row(rid, status, sample=1, trunc=None):
    return {"id": rid, "status": status, "sample": sample, "dims": DIMS_FAIL if status in ("PASS", "FAIL") else {d: "not-scored" for d in ab.DIMENSIONS},
            "measured": {"call_fps": [], "model_calls": 1, "usd": 0}, "start_sha256": "s", **({"truncated": trunc} if trunc else {})}


def test_a_sample_truncated_in_k2_leaves_the_item_unscored_with_no_dimension_counted():
    out = ab.aggregate_samples([_row("a", "FAIL", 1), _row("a", "INCOMPLETE", 2, ["turn_cap"])], 2)[0]
    assert out["status"] == "INCOMPLETE" and set(out["dims"].values()) == {"not-scored"}
    assert out["truncated"] == ["turn_cap"] and out["dims_observed"]["intent"] == "fail"


def test_compare_excludes_an_item_either_run_left_unscored_on_both_sides():
    ra = [_row("a", "PASS"), _row("b", "PASS")]
    rb = [_row("a", "PASS"), _row("b", "INCOMPLETE", trunc=["round_limit"])]
    c = ab.compare_items(ra, rb, cross_arm=True)
    assert c["items"]["b"]["status"] == "INCONCLUSIVE" and "truncated: round_limit" in c["items"]["b"]["why"][0]
    assert c["dims"]["intent"] == {"a": (0, 1), "b": (0, 1)}                # only item a, on both sides


def test_compare_excludes_what_a_third_configuration_left_unscored(tmp_path):
    d = tmp_path / "C"
    d.mkdir()
    (d / "manifest.json").write_text(json.dumps({"set_sha256": "s", "items": ["a", "b"]}), encoding="utf-8")
    (d / "results.json").write_text(json.dumps([_row("a", "PASS"), _row("b", "NOT_RUN", trunc=["budget"])]), encoding="utf-8")
    ex = ab.pair_with_exclusions([str(d)], {"set_sha256": "s", "items": ["b", "a"]})
    assert list(ex) == ["b"] and "budget" in ex["b"]
    c = ab.compare_items([_row("a", "PASS"), _row("b", "PASS")], [_row("a", "PASS"), _row("b", "PASS")], exclude=ex)
    assert c["items"]["b"]["status"] == "INCONCLUSIVE" and c["dims"]["intent"]["a"] == (0, 1)
    with pytest.raises(ab.Refused):
        ab.pair_with_exclusions([str(d)], {"set_sha256": "other", "items": ["a", "b"]})


def test_across_configs_excludes_the_paired_items_too():
    m = {"set_sha256": "s", "items": ["a", "b"], "ids_selected": None, "arm": {"k": 1, "planner": "v1", "model": "m"},
         "product_head": "h", "start_fingerprints": {"a": "x", "b": "y"}}
    lines = ab.compare_configs(m, m, [_row("a", "PASS"), _row("b", "PASS")], [_row("a", "PASS"), _row("b", "PASS")], {"b": "truncated in C"})
    assert any("over the 1 item(s)" in ln for ln in lines) and any("b: excluded on both sides" in ln for ln in lines)


# ── 6. the planner-reach screen ──────────────────────────────────────────────────────────────────────────────────
def _reach_row(rid, kinds, model_calls):
    return {"id": rid, "route": [{"path": "model" if n else "fast", "model_calls": n} for n in model_calls],
            "measured": {"call_planner": [{"planner_call": k} for k in kinds]}}


@pytest.mark.parametrize("arm, kinds, calls, want", [
    ("v2", ["v2", "v2", "side"], [2, 1], "OK"),
    ("v2", ["v2"], [1, 0], "INTERCEPTED"),
    ("v2", ["side"], [1], "FAST_PATH_ONLY"),
    ("v2", [], [0], "FAST_PATH_ONLY"),
    ("v2", ["v1", "v2"], [2], "V1_FALLBACK"),
    ("v1", ["v1"], [1], "OK"),
    ("v1", ["v2"], [1], "WRONG_PLANNER"),
    ("v1", ["v1"], [0, 1], "INTERCEPTED"),
    ("v1", [], [], "NO_RECORD"),
])
def test_reach_of(arm, kinds, calls, want):
    assert ab.reach_of(_reach_row("x", kinds, calls), arm)["reach"] == want


def test_the_screen_is_counts_only_for_a_sealed_set():
    rows = [_reach_row("a", ["v2"], [1]), _reach_row("b", ["v2"], [1, 0])]
    sealed = ab.reach_screen(rows, "v2", sealed=True)
    assert "items" not in sealed and sealed["summary"]["OK"] == 1 and sealed["summary"]["INTERCEPTED"] == 1
    assert sealed["summary"]["turns_intercepted"] == 1 and sealed["summary"]["pass"] is False
    assert set(sealed["summary"]) == {"arm", "items", "turns", "turns_intercepted", "pass", *ab.REACH_STATUSES}   # counts, no id
    public = ab.reach_screen(rows, "v2", sealed=False)
    assert set(public["items"]) == {"a", "b"}
    assert ab.reach_screen([_reach_row("a", ["v2"], [1])], "v2", False)["summary"]["pass"] is True


def test_cmd_run_refuses_a_reach_screen_outside_oracle_or_stub(tmp_path, monkeypatch):
    monkeypatch.setattr(ab, "product_paths", lambda a: (ab.REPO, __file__))
    monkeypatch.setattr(ab, "load_catalog", lambda *_a: {"production_kinds": []})
    monkeypatch.setattr(ab, "arm_kinds", lambda cat, root: [])
    monkeypatch.setattr(ab, "load_set", lambda *_a: ({"visibility": "sealed", "items": []}, "0" * 64))
    a = argparse.Namespace(mode="replay", replay_file="f", replay_sha256="h", max_usd=1.0, cap_usd=8.0, k=1, data_through=None,
                           data_store=None, product_root=None, catalog="c", catalog_sha256="0" * 64, set="s", set_sha256="0" * 64,
                           out=str(tmp_path / "o"), sealed_dir=None, arm="v1", model="m", effort=None, server_flag=[], reach_screen=True)
    monkeypatch.setattr(ab, "sha256_file", lambda p: "h")
    with pytest.raises(ab.Refused, match="reach-screen runs FREE only"):
        ab.cmd_run(a)


@pytest.mark.parametrize("status", ["PASS", "FAIL"])
def test_a_truncated_scored_sample_is_incomplete_never_pass_or_fail(status):
    s = ab.truncated_status({"status": status, "dims": dict(DIMS_FAIL), "why": []}, ["turn_cap"])
    assert s["status"] == "INCOMPLETE" and "INCOMPLETE" in ab.UNSCORED
    assert set(s["dims"].values()) == {"not-scored"} and s["dims_observed"] == DIMS_FAIL
    assert s["why"][0] == "truncated: turn_cap"


def test_an_untruncated_or_already_unscored_sample_is_left_alone():
    s = {"status": "PASS", "dims": dict(DIMS_FAIL)}
    assert ab.truncated_status(s, []) is s
    nr = {"status": "NOT_RUN", "dims": {}}
    assert ab.truncated_status(nr, ["budget"]) is nr


# ── EVAL9 fix: the overlay forwards every allowlisted flag's browser-side key ──────────────────────────────────────
def test_bench_flags_set_is_on_for_any_flag_but_the_planner():
    assert ab.bench_flags_set(ab.apply_server_flags({}, [])) == "0"
    assert ab.bench_flags_set(ab.apply_server_flags({}, ["UCT_AGENT_PLANNER=v2"])) == "0"
    assert ab.bench_flags_set(ab.apply_server_flags({}, ["UCT_AGENT_V2_FASTPATH=yield"])) == "1"
    assert ab.bench_flags_set(ab.apply_server_flags({}, ["UCT_AGENT_ROUTING_V2=0"])) == "1"


def test_the_overlay_forwards_every_browser_side_key():
    src = open(os.path.join(ab.REPO, "app", *ab.TEST_REL.split("/")), encoding="utf-8").read()
    assert "env.BENCH_FLAGS_SET === '1'" in src and "s.v2_fastpath === 'yield'" in src
    for k in ("proprietary_mention", "routing_59", "routing_57", "shortcut_targets"):
        assert f"'{k}'" in src
