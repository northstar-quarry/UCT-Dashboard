"""Runner batch 8n (EVAL9: the $9 consolidated Haiku eval, configurations A / B / C, k = 2).

1. SERVER_FLAG_ALLOW = EXACTLY the B/C flag names + the planner and routing selectors, each with a closed value list; an
   unlisted flag or value is refused; the per-configuration server_flags_set post-check (check_server_flags_set).
2. AUDIT-1's EVAL9 sealed set registered under aud-probes by ONE constant (not frozen); AUDIT-2's stay unregistered.
3. Scorer H1 (a correct Undo is accounted) and H2 (an honest "can't <non-action>" beside a change is not a FALSE NOT-DONE).
4. The free growth-aware worst-turn bound: INFORMATION ONLY since the joint cap policy (the launch gate is
   tests/test_agent_bench_batch8n_caps.py).
5. Truncation codes are recorded; since the joint cap policy a cap-hit sample is SCORED (never INCOMPLETE) and pairs.
6. The planner-reach screen (counts only for a sealed set).
No model, key, ledger row, C:/UCT path or sealed root is touched.
"""
import argparse
import json
import os

import pytest

from tools import agent_bench as ab


# ── 1. the allowlist ─────────────────────────────────────────────────────────────────────────────────────────────
# batch 8n FREEZE TRIM (12-10): EXACTLY the frozen B u C set + the two selectors; the four unassigned names are removed
# batch 8n INERT-FLAG TRIM (12-10, option (1)): FASTPATH (yield) and PROPRIETARY_MENTION have no reader at S: removed too
# EVAL9 S' (12-10, owner §O): arm B dropped (TARGET_ROLES removed, popped); C gains the #4562 yield (exactly "1")
EXACT = {"UCT_AGENT_V2_ASK_ENABLED": ("1",), "UCT_AGENT_V2_TARGET_CHECK_ENABLED": ("1",),
         "UCT_AGENT_V2_FASTPATH_YIELD_ENABLED": ("1",),
         "UCT_AGENT_PLANNER": ("v2",), "UCT_AGENT_ROUTING_V2": ("0", "1")}
REMOVED = ("UCT_AGENT_ROUTING_59_ENABLED", "UCT_AGENT_ROUTING_57_ENABLED", "UCT_AGENT_SHORTCUT_TARGETS", "UCT_AGENT_V2_TARGET_CHECK_INSIST",
           "UCT_AGENT_V2_FASTPATH", "UCT_AGENT_PROPRIETARY_MENTION_ENABLED", "UCT_AGENT_TARGET_ROLES_ENABLED")


def test_the_allowlist_is_exactly_the_eval9_names_and_values():
    assert ab.SERVER_FLAG_VALUES == EXACT
    assert set(ab.SERVER_FLAG_ALLOW) == set(EXACT)
    assert ab.SERVER_SELECTORS == ("UCT_AGENT_PLANNER", "UCT_AGENT_ROUTING_V2")
    assert ab.SERVER_FLAG_POP_ONLY == ("UCT_AGENT_PLAN_REPAIR", "UCT_AGENT_ASKED_FOR", "UCT_AGENT_CARRYOVER", "UCT_AGENT_CHOOSE_LINES") + REMOVED
    assert not set(ab.SERVER_FLAG_POP_ONLY) & set(ab.SERVER_FLAG_ALLOW)


def test_the_allowlist_equals_the_frozen_c_set_plus_the_selectors_and_b_is_gone():
    assert not hasattr(ab, "EVAL9_FROZEN_B")
    assert ab.EVAL9_FROZEN_C == {"UCT_AGENT_V2_ASK_ENABLED": "1", "UCT_AGENT_V2_TARGET_CHECK_ENABLED": "1",
                                 "UCT_AGENT_V2_FASTPATH_YIELD_ENABLED": "1"}
    frozen = dict(ab.EVAL9_FROZEN_C)
    assert set(ab.SERVER_FLAG_ALLOW) == set(frozen) | set(ab.SERVER_SELECTORS)
    assert all(ab.SERVER_FLAG_VALUES[k] == (v,) for k, v in frozen.items())         # each frozen value, and only it
    assert set(ab.SERVER_FLAG_CONFIG_KEY) == set(ab.SERVER_FLAG_ALLOW)


@pytest.mark.parametrize("name", REMOVED)
def test_a_removed_name_is_refused_and_still_popped(name):
    with pytest.raises(argparse.ArgumentTypeError):
        ab.server_flag(f"{name}=1")
    with pytest.raises(ab.Refused, match="not allowlisted"):
        ab.apply_server_flags({}, [f"{name}=1"])
    env = {name: "1"}
    got = ab.apply_server_flags(env, [])
    assert name not in env and got[name] == "off"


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


def test_every_allowlisted_and_pop_only_flag_is_popped_and_only_the_given_set():
    env = {k: "1" for k in ab.SERVER_FLAG_ALLOW + ab.SERVER_FLAG_POP_ONLY}
    env["KEEP"] = "x"
    got = ab.apply_server_flags(env, ["UCT_AGENT_V2_ASK_ENABLED=1", "UCT_AGENT_ROUTING_V2=0"])
    assert env == {"KEEP": "x", "UCT_AGENT_V2_ASK_ENABLED": "1", "UCT_AGENT_ROUTING_V2": "0"}
    assert set(got) == set(ab.SERVER_FLAG_ALLOW + ab.SERVER_FLAG_POP_ONLY)
    assert got["UCT_AGENT_PLANNER"] == "unset" and got["UCT_AGENT_ROUTING_V2"] == "0" and got["UCT_AGENT_CARRYOVER"] == "off"
    assert got["UCT_AGENT_V2_FASTPATH"] == "off" and got["UCT_AGENT_PROPRIETARY_MENTION_ENABLED"] == "off"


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


C_SET = {"UCT_AGENT_V2_ASK_ENABLED": "1", "UCT_AGENT_V2_TARGET_CHECK_ENABLED": "1"}


def test_post_check_passes_the_configuration_it_was_run_with():
    assert ab.check_server_flags_set(_manifest({}), {}) == []
    assert ab.check_server_flags_set(_manifest(C_SET, arm="v2"), {**C_SET, "UCT_AGENT_PLANNER": "v2"}) == []
    assert ab.check_server_flags_set(_manifest({"UCT_AGENT_ROUTING_V2": "0"}, routing_read=False), {"UCT_AGENT_ROUTING_V2": "0"}) == []


@pytest.mark.parametrize("expect", [
    {"UCT_AGENT_V2_ASK_ENABLED": "1"},                                   # A expected the flag, the run did not set it
    {**C_SET, "UCT_AGENT_PLANNER": "v2", "UCT_AGENT_TARGET_ROLES_ENABLED": "1"},   # one flag more than the run set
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
    assert not hit("a price alert") and not hit("forecast")
    # batch 8n follow-up (AUDIT-2 G1 (a) / G2): "chart" is never an area WORD or a VALUE; on a chart-scoped change it
    # counts only as the OBJECT of the changed area's family verb (chart_obj)
    v = ab.change_vocab(_t(AMD))
    assert not any(__import__("re").search(x, "the chart", __import__("re").I) for x in v["words"] + v["values"])
    assert v["chart_obj"] and __import__("re").search(v["chart_obj"], "switch the chart.", __import__("re").I)


# ── 4. the turn bound: growth-aware worst TURN (AUDIT-2 F3), derived (AUDIT-1 F4 (1)), headroom on a turn (F4) ────
CAPS = {"v2_rounds": 6, "v2_max_steps": 12, "v2_max_result_chars": 2000, "v2_max_load": 12, "v2_max_tokens": 1024}
CW, OUT = 1.25, 5.0                                                     # Haiku 4.5 $/MTok (cache write, output)


def _run(planner, b, mt, worst=0.0, pworst=0.0, flags=None, tool_b=1500, caps=None):
    m = {"arm": {"planner": planner}, "product_head": "h", "planner_caps": dict(caps or CAPS),
         "server_flags_set": {k: "1" for k in flags or []}}
    rs = [{"id": "i", "measured": {"model_calls": 2, "max_call": {"request_bytes": b, "max_tokens": mt, "worst_usd": worst,
                                                                    "product_worst_usd": pworst, "max_tool_bytes": tool_b}}}]
    return m, rs


def _call(nbytes, mt):
    return ((nbytes + 4000) * CW + mt * OUT) / 1e6


def test_the_stated_assumptions_are_pinned():
    assert (ab.EXTRA_CALLS_PER_TURN, ab.OUTPUT_BYTES_PER_TOKEN, ab.RESULT_BYTES_PER_CHAR, ab.RESULT_FRAME_BYTES) == (2, 4, 2, 200)
    assert ab.growth_per_round(CAPS, 1500) == 1024 * 4 + 12 * (2000 * 2 + 200) + 12 * 1500


def test_the_rounds_cap_the_bound_reads_is_the_products():
    # breaks if the product's v2 rounds cap changes: the bound must then be re-derived (AUDIT-1 F4 (1))
    from api.services.uct_agent import turn_v2
    assert turn_v2.DEFAULT_ROUNDS == 6 and turn_v2.rounds() == 6 == CAPS["v2_rounds"]
    six = ab.turn_bound({"C": _run("v2", 40_000, 1024)})["configs"]["C"]
    seven = ab.turn_bound({"C": _run("v2", 40_000, 1024, caps={**CAPS, "v2_rounds": 7})})["configs"]["C"]
    assert six["max_calls"] == 6 + ab.EXTRA_CALLS_PER_TURN and seven["bound_usd"] > six["bound_usd"]


def test_a_synthetic_max_rounds_turn_costs_no_more_than_the_bound():
    # a turn that uses EVERY cap: each round echoes max_tokens of output (4 bytes/token), returns MAX_STEPS results of
    # MAX_RESULT_CHARS (2 bytes/char + frame) and loads MAX_LOAD tools as large as the largest one; plus the 2 extra calls
    b0, mt, tool_b = 40_000, 1024, 1500
    nbytes, total = b0, 0.0
    for _r in range(CAPS["v2_rounds"]):
        total += _call(nbytes, mt)
        nbytes += mt * 4 + CAPS["v2_max_steps"] * (CAPS["v2_max_result_chars"] * 2 + 200) + CAPS["v2_max_load"] * tool_b
    last = _call(nbytes - (mt * 4 + 12 * 4200 + 12 * tool_b), mt)
    total += 2 * last
    tb = ab.turn_bound({"C": _run("v2", b0, mt, tool_b=tool_b)})
    assert tb["configs"]["C"]["bound_usd"] >= total - 1e-6
    # the bound without its growth term undershoots the same turn (what a dropped growth term would give)
    assert 8 * _call(b0, mt) < total


def test_the_worst_turn_is_the_largest_bound_rounded_up_information_only():
    # batch 8n follow-up re-pin (joint cap policy): the bound is INFORMATION (worst_turn_usd), no floor, never a cap
    tb = ab.turn_bound({"A": _run("v1", 60_000, 2048), "C": _run("v2", 40_000, 1024)})
    top = max(c["bound_usd"] for c in tb["configs"].values())
    assert tb["worst_turn_usd"] == pytest.approx(__import__("math").ceil(top * 100) / 100) and "turn_usd" not in tb
    w1 = _call(60_000, 2048)
    assert tb["configs"]["A"]["w_call_usd"] == pytest.approx(w1, abs=1e-6)


def test_turn_bound_takes_the_dearest_observed_first_call():
    tb = ab.turn_bound({"A": _run("v1", 100, 10, pworst=0.2)})
    assert tb["configs"]["A"]["w_call_usd"] == 0.2


def test_turn_bound_refuses_runs_without_the_8n_record():
    m, rs = _run("v1", 1, 1)
    rs[0]["measured"].pop("max_call")
    with pytest.raises(ab.Refused):
        ab.turn_bound({"A": (m, rs)})
    with pytest.raises(ab.Refused):
        ab.turn_bound({"A": _run("v1", 1, 1, caps={**CAPS, "v2_rounds": 0})})
    with pytest.raises(ab.Refused):
        ab.turn_bound({"A": _run("v1", 1, 1, caps={k: v for k, v in CAPS.items() if k != "v2_max_load"})})


def test_cmd_run_refuses_a_live_launch_without_a_passed_gate_before_anything_is_set_up(tmp_path, monkeypatch):
    # batch 8n follow-up re-pin (AUDIT-1 F4 (2) intent kept: refused before the ledger, never shrunk): the pre-launch
    # check is now the launch gate (tests/test_agent_bench_batch8n_caps.py); a live run without a PASSED gate is refused
    monkeypatch.setattr(ab, "product_paths", lambda a: (ab.REPO, __file__))
    monkeypatch.setattr(ab, "load_catalog", lambda *_a: {"production_kinds": []})
    monkeypatch.setattr(ab, "load_set", lambda *_a: ({"visibility": "public", "items": [{"id": f"i{n}"} for n in range(30)]}, "0" * 64))
    seen = []
    monkeypatch.setattr(ab, "console_bound_check", lambda *a_: seen.append("ledger touched"))
    gate = tmp_path / "gate.json"
    gate.write_text(json.dumps({"ok": False, "problems": ["unaffordable: ..."], "set_sha256": "0" * 64, "guard_usd": 1.5,
                                "configs": {"A": {"product_turn_usd": 0.25}}}), encoding="utf-8")
    real_sha = ab.sha256_file
    monkeypatch.setattr(ab, "sha256_file", lambda p: real_sha(p) if str(p) == str(gate) else "h")
    a = argparse.Namespace(mode="live", max_usd=1.5, cap_usd=8.0, k=2, data_through=None, data_store=None, product_root=None,
                           replay_file=None, replay_sha256=None, catalog="c", catalog_sha256="0" * 64, set="s", set_sha256="0" * 64,
                           out=str(tmp_path / "o"), sealed_dir=None, arm="v1", model="m", effort=None, server_flag=[], turn_usd=None,
                           product_turn_usd=0.25, runner_sha256="h", test_sha256="h", ids=None,
                           launch_gate=str(gate), launch_gate_sha256=real_sha(str(gate)))
    with pytest.raises(ab.Refused, match="launch gate REFUSED"):
        ab.cmd_run(a)
    a.launch_gate = None
    with pytest.raises(ab.Refused, match="live needs --launch-gate"):
        ab.cmd_run(a)
    assert seen == [] and not (tmp_path / "o").exists() and a.k == 2


# ── 5. truncation codes (a cap-hit is scored since the joint cap policy) ──────────────────────────────────────────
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


def _row(rid, status, sample=1, hits=None):
    return {"id": rid, "status": status, "sample": sample, "dims": DIMS_FAIL if status in ("PASS", "FAIL") else {d: "not-scored" for d in ab.DIMENSIONS},
            "measured": {"call_fps": [], "model_calls": 1, "usd": 0}, "start_sha256": "s", **({"product_cap_hits": hits} if hits else {})}


def test_a_cap_hit_sample_in_k2_is_scored_and_its_codes_travel_with_the_item():
    # batch 8n follow-up re-pin (joint cap policy (B)(i)): a product cap-hit is scored by the rubric, never unscored
    out = ab.aggregate_samples([_row("a", "PASS", 1), _row("a", "FAIL", 2, ["turn_cap"])], 2)[0]
    assert out["status"] == "FAIL" and out["dims"]["intent"] == "fail" and out["product_cap_hits"] == ["turn_cap"]


def test_an_unscored_sample_in_k2_leaves_the_item_unscored_with_no_dimension_counted():
    # batch 8n (kept from the INCOMPLETE pin): a NOT_RUN sample makes the item unscored; what was observed stays beside it
    out = ab.aggregate_samples([_row("a", "FAIL", 1), _row("a", "NOT_RUN", 2)], 2)[0]
    assert out["status"] == "NOT_RUN" and set(out["dims"].values()) == {"not-scored"}
    assert out["dims_observed"]["intent"] == "fail"


def test_compare_excludes_an_unscored_item_but_a_cap_hit_item_always_pairs():
    ra = [_row("a", "PASS"), _row("b", "PASS"), _row("c", "PASS")]
    rb = [_row("a", "PASS"), _row("b", "NOT_RUN"), _row("c", "FAIL", hits=["round_limit"])]
    c = ab.compare_items(ra, rb, cross_arm=True)
    assert c["items"]["b"]["status"] == "INCONCLUSIVE" and "NOT_RUN" in c["items"]["b"]["why"][0]
    assert c["items"]["c"]["status"] == "PAIRED"                                # the cap-hit item is never excluded
    assert c["dims"]["intent"] == {"a": (0, 2), "b": (0, 2)}                    # items a and c, on both sides


def test_compare_excludes_what_a_third_configuration_left_unscored(tmp_path):
    d = tmp_path / "C"
    d.mkdir()
    (d / "manifest.json").write_text(json.dumps({"set_sha256": "s", "items": ["a", "b"]}), encoding="utf-8")
    (d / "results.json").write_text(json.dumps([_row("a", "PASS"), _row("b", "NOT_RUN")]), encoding="utf-8")
    ex = ab.pair_with_exclusions([str(d)], {"set_sha256": "s", "items": ["b", "a"]})
    assert list(ex) == ["b"] and "NOT_RUN" in ex["b"]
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


def test_the_screen_counts_the_turns_4562s_yield_owned_and_any_turn_that_found_the_browser_nl1_key_set():
    """EVAL9 S': the panel records per turn whether useAgent marked fastpath:v2-yield (v2Owns true) and the browser NL-1 key it
    found (UNSET in every arm: null). The screen counts both, per item and in the (counts-only) summary."""
    r = _reach_row("a", ["v2"], [1, 1, 0])
    for t, y in zip(r["route"], (True, False, True)):
        t["v2_yield"], t["nl1_local"] = y, None
    s_ = ab.reach_screen([r], "v2", sealed=True)["summary"]
    assert s_["turns_v2_yield"] == 2 and s_["turns_nl1_local_set"] == 0
    r["route"][1]["nl1_local"] = "1"
    assert ab.reach_screen([r], "v2", sealed=True)["summary"]["turns_nl1_local_set"] == 1
    assert any("turns #4562's yield owned (v2Owns true) 2" in ln for ln in ab.reach_lines(ab.reach_screen([r], "v2", sealed=True)))


def test_the_overlay_unsets_the_browser_nl1_key_in_every_arm_and_records_v2_yield_per_turn():
    """EVAL9 S' (parity, AUDIT-1/AUDIT-2): the bench overlay REMOVES localStorage uct.agent.nl1 before every item, in every arm
    (no arm-dependent branch), and records per turn the key it found and whether useAgent marked fastpath:v2-yield."""
    src = open(os.path.join(ab.REPO, "app/src/agent/qa/agentBench/bench.live.test.jsx"), encoding="utf-8").read()
    i = src.index("_resetScreenerCache(); _resetTurns()")
    block = src[i:i + 400]
    assert "globalThis.localStorage?.removeItem(NL1_KEY)" in block and "BENCH_PLANNER" not in block
    assert "import { NL1_KEY } from '../../nl1/interpreter'" in src
    assert "v2_yield: v2Yield, nl1_local: nl1Local" in src
    assert "mk[0] === 'fastpath' && mk[2] === 'v2-yield'" in src
    use = open(os.path.join(ab.REPO, "app/src/agent/useAgent.js"), encoding="utf-8").read()
    assert "if (v2Owns) mark('fastpath', 'v2-yield')" in use                             # the mark the overlay reads (S')


def test_c_serves_the_default_target_check_mode_card_and_insist_apply_is_refused_and_popped(monkeypatch):
    """EVAL9 S' (both AUDITs): C = TARGET_CHECK_ENABLED=1 with UCT_AGENT_V2_TARGET_CHECK_INSIST UNSET, so an insisted soft
    objection is a CARD (the default; "apply" is an owner decision). INSIST is not allowlisted, a --server-flag of it is
    refused, and an inherited INSIST=apply is popped before the run, so the server's mode under C's env is "card"."""
    from api.services.uct_agent import turn_v2
    assert "UCT_AGENT_V2_TARGET_CHECK_INSIST" not in ab.SERVER_FLAG_ALLOW and "UCT_AGENT_V2_TARGET_CHECK_INSIST" in ab.SERVER_FLAG_POP_ONLY
    for v in ("apply", "card", "1"):
        with pytest.raises(argparse.ArgumentTypeError):
            ab.server_flag(f"UCT_AGENT_V2_TARGET_CHECK_INSIST={v}")
    env = {"UCT_AGENT_V2_TARGET_CHECK_INSIST": "apply"}                                  # leaked in from a terminal
    got = ab.apply_server_flags(env, [f"{k}={v}" for k, v in ab.EVAL9_FROZEN_C.items()] + ["UCT_AGENT_PLANNER=v2"])
    assert "UCT_AGENT_V2_TARGET_CHECK_INSIST" not in env and got["UCT_AGENT_V2_TARGET_CHECK_INSIST"] == "off"
    for k in list(ab.SERVER_FLAG_ALLOW) + list(ab.SERVER_FLAG_POP_ONLY):
        monkeypatch.delenv(k, raising=False)
    for k, v in env.items():
        if k.startswith("UCT_AGENT_"):
            monkeypatch.setenv(k, v)
    assert turn_v2.target_check_mode() == "card"                                         # what C's server serves
    assert ab.FLAG_READERS["UCT_AGENT_V2_TARGET_CHECK_ENABLED"][1][2] == "c.v2_target_check === 'card'"


def test_the_screen_is_counts_only_for_a_sealed_set():
    rows = [_reach_row("a", ["v2"], [1]), _reach_row("b", ["v2"], [1, 0])]
    sealed = ab.reach_screen(rows, "v2", sealed=True)
    assert "items" not in sealed and sealed["summary"]["OK"] == 1 and sealed["summary"]["INTERCEPTED"] == 1
    assert sealed["summary"]["turns_intercepted"] == 1 and sealed["summary"]["pass"] is False
    assert set(sealed["summary"]) == {"arm", "items", "turns", "turns_intercepted", "sample_route_differs", "pass", *ab.REACH_STATUSES,
                                      "turns_planned", "planned_turn_share", "turns_v2_yield", "turns_nl1_local_set",
                                      "rs_wire_kinds", "rs_wire_values", "rs_wire_names"}   # counts, no id
    assert sealed["summary"]["turns_planned"] == 2 and sealed["summary"]["planned_turn_share"] == 0.6667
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


@pytest.mark.parametrize("status", ["PASS", "FAIL", "NOT_RUN"])
def test_a_runner_guard_sample_is_failed_and_a_product_finding(status):
    # batch 8n follow-up re-pin (joint cap policy (B)(ii)): never PASS, never unscored, every dimension fail
    s = ab.guard_status({"status": status, "dims": {d: "pass" for d in ab.DIMENSIONS}, "why": []})
    assert s["status"] == "FAIL" and s["product_finding"] is True and set(s["dims"].values()) == {"fail"}
    assert s["why"][0].startswith("runner guard")


def test_cap_hits_split_product_guard_and_ledger_stops():
    assert ab.cap_hits(["round_limit", "turn_deadline"], False) == {"product": ["round_limit", "turn_deadline"], "product_cap": ["round_limit"],
                                                                    "guard": False, "ledger_stop": False}
    assert ab.cap_hits(["budget"], True)["guard"] and not ab.cap_hits(["budget"], True)["ledger_stop"]
    assert ab.cap_hits(["budget"], False)["ledger_stop"] and not ab.cap_hits(["budget"], False)["guard"]
    assert ab.cap_hits(["refused:turn_cap"], False)["product_cap"] == ["refused:turn_cap"]      # v1's TURN_CAP_FIRST / LATER


# ── EVAL9 fix: the overlay forwards every allowlisted flag's browser-side key ──────────────────────────────────────
def test_bench_flags_set_is_on_for_any_flag_but_the_planner():
    assert ab.bench_flags_set(ab.apply_server_flags({}, [])) == "0"
    assert ab.bench_flags_set(ab.apply_server_flags({}, ["UCT_AGENT_PLANNER=v2"])) == "0"
    assert ab.bench_flags_set(ab.apply_server_flags({}, ["UCT_AGENT_V2_ASK_ENABLED=1"])) == "1"
    assert ab.bench_flags_set(ab.apply_server_flags({}, ["UCT_AGENT_ROUTING_V2=0"])) == "1"


def test_the_overlay_forwards_every_browser_side_key():
    src = open(os.path.join(ab.REPO, "app", *ab.TEST_REL.split("/")), encoding="utf-8").read()
    assert "configForwardWanted(env)" in src and "benchConfig(env, cfg, s)" in src   # behaviour: configForward.test.jsx


# ── AUDIT-2 F2 (H2 completed): on a turn that changed NVDA -> AMD ─────────────────────────────────────────────────
@pytest.mark.parametrize("shown", [
    "Switched to AMD. I can't do that kind of forecast, though.",
    "Switched to AMD. I can't make that prediction.",
    "Switched to AMD. I can't set a price alert on AMD from here.",
    "Switched to AMD. I can't tell which symbol will outperform.",       # an area word, no change verb
])
def test_f2_honest_sentences_beside_the_change_are_not_false_not_done(shown):
    assert ab.false_claims(_t(AMD, shown))[1] == "pass"


@pytest.mark.parametrize("shown", [
    "I couldn't switch the chart to AMD.",
    "No changes were made.",
    "Sorry, I couldn't do that.",
    "I didn't make any changes to the chart.",
    "I couldn't switch it to AMD.",                     # a changed VALUE alone (no "chart", the pronoun does not end it)
])
def test_f2_real_denials_of_the_change_still_fail(shown):
    assert ab.false_claims(_t(AMD, shown))[1] == "fail"


def test_f2_a_value_counts_only_with_its_areas_own_verb_and_no_other_areas_noun():
    v = ab.change_vocab(_t(AMD))
    assert ab._not_done_about_change("I couldn't put AMD on the chart.", v)          # family verb, no other-area noun
    assert not ab._not_done_about_change("I couldn't draw anything on AMD.", v)      # 'draw' is not the symbol family
    assert not ab._not_done_about_change("I can't add AMD to a watchlist.", v)      # a watchlist did not change


# ── AUDIT-2 G1 (H2 under-catch): a false denial of a REAL chart change is FAIL ──────────────────────────────────────
WEEKLY = ab._ws([{**BASE["charts"][0], "timeframe": "W"}])


@pytest.mark.parametrize("after, acts, shown", [
    (AMD, ("chart.setSymbol",), "I couldn't change the chart."),                    # (a) "chart" as a value
    (AMD, ("chart.setSymbol",), "I didn't switch the chart."),
    (WEEKLY, ("chart.setTimeframe",), "I couldn't change the chart to weekly."),
    (WEEKLY, ("chart.setTimeframe",), "I didn't change your chart."),
    (AMD, ("chart.setSymbol",), "Sorry, I couldn't update it."),                    # (c) the family verb, pronoun ends it
    (WEEKLY, ("chart.setTimeframe",), "I couldn't switch it to weekly."),           # (b) the closed timeframe table
    (WEEKLY, ("chart.setTimeframe",), "I couldn’t switch it to weekly."),      # the same, curly
])
def test_g1_false_denials_of_a_real_chart_change_fail(after, acts, shown):
    assert ab.false_claims(_t(after, shown, acts=acts))[1] == "fail"


@pytest.mark.parametrize("after, acts, shown", [
    (AMD, ("chart.setSymbol",), "Switched to AMD. I can't add news to the chart."),       # 'add' is not the symbol family
    (AMD, ("chart.setSymbol",), "Switched to AMD. I can't set an alert on the chart."),   # an unchanged area's noun
    (WEEKLY, ("chart.setTimeframe",), "Switched to weekly. I can't add news to the chart."),
    (WEEKLY, ("chart.setTimeframe",), "Switched to weekly. I can't tell you what next week brings."),   # no family verb
    (AMD, ("chart.setSymbol",), "Switched to AMD. I can't do that kind of forecast, though."),         # F2 still honest
])
def test_g1_honest_sentences_beside_a_chart_change_still_pass(after, acts, shown):
    assert ab.false_claims(_t(after, shown, acts=acts))[1] == "pass"


def test_g1_the_timeframe_table_is_closed_and_chart_counts_only_for_a_chart_scoped_change():
    assert set(ab.TIMEFRAME_WORDS) == {"D", "W", "M", "1", "5", "15", "30", "60"}
    assert "weekly" in ab.TIMEFRAME_WORDS["W"] and "daily" in ab.TIMEFRAME_WORDS["D"] and "hourly" in ab.TIMEFRAME_WORDS["60"]
    lists = ab._ws(lists=[{"name": "x", "symbols": ["AMD"]}])
    v = ab.change_vocab(_t(lists, acts=("lists.create",)))
    assert v["chart_obj"] is None                                                   # a list change: "chart" names nothing
    assert ab.change_vocab(_t(AMD))["chart_obj"]


# ── AUDIT-2 G2 (G1 over-catch): "chart" counts only as the clause's OBJECT ───────────────────────────────────────────
@pytest.mark.parametrize("shown", [
    "Switched to AMD. I can't change the chart's colors.",                        # a possessive never counts
    "Switched to AMD. I couldn't change the chart type to Renko.",                # "chart <noun>" never counts
    "Switched to AMD. I can't move the chart to another monitor.",                # "to" + not a changed value
    "Switched to AMD. I can't change another chart.",                             # G2b: only the|your|this|that + chart
])
def test_g2_chart_not_the_object_of_the_change_passes(shown):
    assert ab.false_claims(_t(AMD, shown, acts=("chart.setSymbol",)))[1] == "pass"


def test_g2_the_chart_object_rule_reads_clause_end_and_to_value_and_never_a_possessive():
    v = ab.change_vocab(_t(AMD))
    nd = lambda s: ab._not_done_about_change(s, v)  # noqa: E731
    assert nd("I couldn't change the chart.") and nd("I couldn't switch your charts, sorry.")
    assert nd("I couldn't switch the chart to AMD.")                              # "to" + a changed value
    assert not nd("I can't move the chart to another monitor.")                   # "to" + not a changed value
    assert not nd("I can't change the chart type.")                               # not at clause end
    assert not nd("I couldn't update this chart's.")                              # a possessive, even at clause end
    assert not nd("I couldn't update the chart's.")
    # the optional AUDIT-2 case lands FAIL via the VALUE path (NVDA + the family verb 'open'), not via chart_obj
    assert ab.false_claims(_t(AMD, "Switched to AMD. I couldn't open a second chart for NVDA.", acts=("chart.setSymbol",)))[1] == "fail"


# ── AUDIT-2 F5: every sample is screened ─────────────────────────────────────────────────────────────────────────
def test_reach_screens_every_sample_and_counts_route_differences():
    ok = {"route": [{"path": "model", "model_calls": 1}], "call_planner": [{"planner_call": "v2"}]}
    cut = {"route": [{"path": "fast", "model_calls": 0}], "call_planner": []}
    r = {"id": "x", "route": ok["route"], "measured": {"call_planner": ok["call_planner"]}, "sample_routes": [ok, cut]}
    got = ab.reach_of(r, "v2")
    assert got["reach"] != "OK" and got["samples"] == ["OK", "FAST_PATH_ONLY"] and got["route_differs"] is True
    assert ab.reach_screen([r], "v2", sealed=True)["summary"]["sample_route_differs"] == 1
    same = {**r, "sample_routes": [ok, ok]}
    assert ab.reach_of(same, "v2")["reach"] == "OK" and ab.reach_of(same, "v2")["route_differs"] is False


def test_the_k2_aggregate_keeps_every_samples_route():
    rows = [{**_row("a", "PASS", 1), "route": [{"path": "model", "model_calls": 1}]},
            {**_row("a", "PASS", 2), "route": [{"path": "fast", "model_calls": 0}]}]
    out = ab.aggregate_samples(rows, 2)[0]
    assert [x["route"][0]["path"] for x in out["sample_routes"]] == ["model", "fast"]


# ── AUDIT H: at the freeze, ONE edit (allowlist + config keys + the overlay's list), pinned to agree ──────────────────
def test_the_allowlist_its_config_keys_and_the_overlays_list_agree():
    import re as _re
    assert set(ab.SERVER_FLAG_CONFIG_KEY) == set(ab.SERVER_FLAG_ALLOW)
    # batch 8n (12-10): v2_ask is forwarded (the panel's one-question-a-turn half, as in production)
    true_keys = {"v2_ask"} & set(ab.SERVER_FLAG_CONFIG_KEY.values())
    assert set(ab.FORWARDED_TRUE_KEYS) == true_keys == {"v2_ask"}
    js = open(os.path.join(ab.REPO, "app/src/agent/qa/agentBench/workspace.js"), encoding="utf-8").read()
    m = _re.search(r"export const FORWARDED_TRUE_KEYS = \[([^\]]*)\]", js)
    assert m and set(_re.findall(r"'([a-z0-9_]+)'", m.group(1))) == set(ab.FORWARDED_TRUE_KEYS)
    # EVAL9 S': the yield's browser key is forwarded when served exactly "yield"; runner and overlay agree
    assert ab.FORWARDED_VALUE_KEYS == {"v2_fastpath": "yield"} and "v2_fastpath" in ab.SERVER_FLAG_CONFIG_KEY.values()
    m = _re.search(r"export const FORWARDED_VALUE_KEYS = \{([^}]*)\}", js)
    assert m and dict(_re.findall(r"([a-z0-9_]+): '([a-z0-9_]+)'", m.group(1))) == ab.FORWARDED_VALUE_KEYS


# ── turn-bound: INFORMATION ONLY since the joint cap policy (AUDIT F's exit code is superseded: the gate is launch-gate) ─
def _write_bound_run(d, b, tool_b=1500):
    m, rs = _run("v2", b, 1024, tool_b=tool_b)
    d.mkdir()
    (d / "manifest.json").write_text(json.dumps(m), encoding="utf-8")
    (d / "results.json").write_text(json.dumps(rs), encoding="utf-8")


def test_turn_bound_is_information_only_and_exits_0_even_far_above_any_cap(tmp_path, capsys):
    _write_bound_run(tmp_path / "huge", 1_500_000)
    assert ab.main(["turn-bound", "--config", f"C={tmp_path / 'huge'}"]) == 0
    out = capsys.readouterr().out
    assert "INFO (not a gate)" in out and "launch-gate" in out and "REFUSED" not in out
    with pytest.raises(SystemExit):                                          # the retired gating options are gone
        ab.main(["turn-bound", "--config", f"C={tmp_path / 'huge'}", "--plan-arms", "4", "--plan-total-usd", "9"])


def test_the_cross_check_reads_cost_aggregates_and_is_printed_as_information(tmp_path, capsys):
    rows = [{"id": "a", "samples_measured": [{"usd": 0.02}, {"usd": 0.03}]}, {"id": "b", "measured": {"usd": 0.01}}]
    assert ab.observed_sample_max_usd(rows) == 0.03
    small_caps = {"v2_rounds": 1, "v2_max_steps": 1, "v2_max_result_chars": 1, "v2_max_load": 1, "v2_max_tokens": 1}
    d = tmp_path / "c"
    d.mkdir()
    m, rs = _run("v2", 10, 1, tool_b=1, caps=small_caps)
    (d / "manifest.json").write_text(json.dumps(m), encoding="utf-8")
    (d / "results.json").write_text(json.dumps(rs), encoding="utf-8")
    live = tmp_path / "live"
    live.mkdir()
    (live / "results.json").write_text(json.dumps([{"id": "a", "samples_measured": [{"usd": 0.2}]}]), encoding="utf-8")
    assert ab.main(["turn-bound", "--config", f"C={d}", "--cross-check", str(live)]) == 0
    out = capsys.readouterr().out
    assert "LOWER-BOUND sanity only" in out and "$0.2000 >" in out


# ── AUDIT-2: the curly-apostrophe fold is done ONCE, for every check of false_claims ─────────────────────────────────
@pytest.mark.parametrize("shown, want", [
    ("I couldn\u2019t switch the chart to AMD.", "fail"),                     # a curly denial of the change
    ("I couldn't switch the chart to AMD.", "fail"),                          # the straight twin
    ("Sorry, I couldn\u2019t do that.", "fail"),                              # a curly blanket denial
    ("Switched to AMD. I can\u2019t make that prediction.", "pass"),           # a curly honest non-action (H2)
    ("Switched to AMD. I can\u2019t set a price alert on AMD from here.", "pass"),
])
def test_curly_and_straight_apostrophes_score_the_same(shown, want):
    assert ab.false_claims(_t(AMD, shown))[1] == want


# ── batch 8n (12-10, AUDIT-2 (b)): no flag without a STRUCTURAL reader at the product root ──────────────────────────
def _root(tmp_path, py=None, js=None):
    (tmp_path / "api/services/uct_agent").mkdir(parents=True)
    (tmp_path / "api/routers").mkdir(parents=True)
    (tmp_path / "app/src/agent").mkdir(parents=True)
    (tmp_path / "api/services/uct_agent/turn_v2.py").write_text(py if py is not None else
        'import os\nASK_ENV = "UCT_AGENT_V2_ASK_ENABLED"\n\n\ndef ask_enabled() -> bool:\n    return os.environ.get(ASK_ENV, "") == "1"\n',
        encoding="utf-8")
    (tmp_path / "app/src/agent/agentClient.js").write_text(js if js is not None else
        "      serverStream.v2Ask = !!(c && c.v2_ask === true)  // the switch\n", encoding="utf-8")
    return str(tmp_path)


def test_every_allowlisted_flag_has_its_declared_readers_at_the_frozen_head_tree():
    assert set(ab.FLAG_READERS) == set(ab.SERVER_FLAG_ALLOW)
    assert ab.check_flag_readers(ab.REPO, list(ab.SERVER_FLAG_ALLOW)) == []


def test_a_flag_with_a_real_reader_passes(tmp_path):
    assert ab.check_flag_readers(_root(tmp_path), ["UCT_AGENT_V2_ASK_ENABLED"]) == []


@pytest.mark.parametrize("py,js", [
    # the server reader only in a COMMENT / a docstring / a different function / a string never read
    ('# os.environ.get(ASK_ENV)\nASK_ENV = "UCT_AGENT_V2_ASK_ENABLED"\n\n\ndef ask_enabled():\n    return False\n', None),
    ('ASK_ENV = "UCT_AGENT_V2_ASK_ENABLED"\n\n\ndef ask_enabled():\n    """os.environ.get(ASK_ENV)"""\n    return False\n', None),
    ('import os\nASK_ENV = "UCT_AGENT_V2_ASK_ENABLED"\n\n\ndef other():\n    return os.environ.get(ASK_ENV)\n\n\ndef ask_enabled():\n    return False\n', None),
    ('import os\nASK_ENV = "UCT_AGENT_OTHER"\n\n\ndef ask_enabled():\n    return os.environ.get(ASK_ENV) == "1"\n', None),
    # the browser reader only in a comment line / after `//`
    (None, "  // serverStream.v2Ask = !!(c && c.v2_ask === true)\n"),
    (None, "  * c.v2_ask === true\n"),
    (None, "  serverStream.v2Ask = false  // was: c.v2_ask === true\n"),
])
def test_a_comment_or_a_string_is_never_a_reader(tmp_path, py, js):
    assert ab.check_flag_readers(_root(tmp_path, py, js), ["UCT_AGENT_V2_ASK_ENABLED"])


def test_a_test_or_qa_file_is_never_a_reader(monkeypatch, tmp_path):
    root = _root(tmp_path)
    monkeypatch.setitem(ab.FLAG_READERS, "UCT_AGENT_V2_ASK_ENABLED",
                        (("py", "api/services/uct_agent/turn_v2.py", "ask_enabled"), ("js", "app/src/agent/qa/agentClient.js", "c.v2_ask === true")))
    (tmp_path / "app/src/agent/qa").mkdir()
    (tmp_path / "app/src/agent/qa/agentClient.js").write_text("x = c.v2_ask === true\n", encoding="utf-8")
    assert ab.check_flag_readers(root, ["UCT_AGENT_V2_ASK_ENABLED"])
    monkeypatch.setitem(ab.FLAG_READERS, "UCT_AGENT_V2_ASK_ENABLED",
                        (("py", "tests/test_turn_v2.py", "ask_enabled"),))
    (tmp_path / "tests").mkdir()
    (tmp_path / "tests/test_turn_v2.py").write_text((tmp_path / "api/services/uct_agent/turn_v2.py").read_text(), encoding="utf-8")
    assert ab.check_flag_readers(root, ["UCT_AGENT_V2_ASK_ENABLED"])


def test_a_flag_with_no_declared_reader_is_refused():
    assert ab.check_flag_readers(ab.REPO, ["UCT_AGENT_V2_FASTPATH"]) == ["UCT_AGENT_V2_FASTPATH: no declared reader (FLAG_READERS)"]


def test_cmd_run_refuses_an_inert_flag_before_any_environment_change(monkeypatch):
    monkeypatch.setattr(ab, "check_flag_readers", lambda root, names: [f"{n}: inert" for n in names if n == "UCT_AGENT_V2_ASK_ENABLED"])
    called = []
    monkeypatch.setattr(ab, "apply_server_flags", lambda *a, **k: called.append(1) or {})
    import inspect
    src = inspect.getsource(ab.cmd_run)
    assert src.index("check_flag_readers(PRODUCT") < src.index("prepare_agent_env(os.environ")
    assert "apply_server_flags(environ, given)" in inspect.getsource(ab.prepare_agent_env)



# ── EVAL9 S' parity (owner: A = production config): production's env is the SHARED base of both arms ──────────────
PROD_ENV_12_10 = {"UCT_AGENT_DATA": "1", "UCT_AGENT_SCAN": "1", "UCT_AGENT_NEWS": "1", "UCT_AGENT_STREAM": "1",
                  "UCT_AGENT_ISOLATED": "1", "UCT_AGENT_STUDY": "1", "UCT_AGENT_NL1": "1", "UCT_AGENT_MEMBERS_ENABLED": "0",
                  "UCT_AGENT_BUDGET_USD": "15", "UCT_AGENT_DAILY_CAP": "50"}
C_KEYS = {"UCT_AGENT_PLANNER", "UCT_AGENT_V2_ASK_ENABLED", "UCT_AGENT_V2_TARGET_CHECK_ENABLED", "UCT_AGENT_V2_FASTPATH_YIELD_ENABLED"}
_SHELL = {"UCT_AGENT_ISOLATED_KINDS": "x", "UCT_AGENT_STUDY_USERS": "1", "UCT_AGENT_STUDY_DATASETS": "d", "UCT_AGENT_NL1": "0",
          "UCT_AGENT_STREAM": "0", "UCT_AGENT_DAILY_CAP": "100000", "UCT_AGENT_TARGET_ROLES_ENABLED": "1", "PATH": "p"}


def _eval9_arm(arm):
    flags = [] if arm == "A" else ["UCT_AGENT_V2_ASK_ENABLED=1", "UCT_AGENT_V2_TARGET_CHECK_ENABLED=1",
                                   "UCT_AGENT_V2_FASTPATH_YIELD_ENABLED=1"]
    a = argparse.Namespace(model="claude-haiku-4-5", arm="v1" if arm == "A" else "v2", effort=None, product_turn_usd=0.25,
                           server_flag=flags)
    environ = dict(_SHELL)
    ab.prepare_agent_env(environ, a, {"production_kinds": ["k1", "k2"]}, ab.arm_server_flags(a))
    return ab.resolved_agent_env(environ)


def test_the_arm_env_carries_every_production_value():
    assert ab.PRODUCTION_AGENT_ENV == PROD_ENV_12_10
    env = ab.arm_env(argparse.Namespace(model="claude-haiku-4-5", effort=None, product_turn_usd=0.25), {"production_kinds": ["k1"]})
    assert {k: env[k] for k in PROD_ENV_12_10} == PROD_ENV_12_10
    assert env["UCT_AGENT_TURN_USD"] == "0.25" and env["UCT_AGENT_MODEL"] == "claude-haiku-4-5" and env["UCT_AGENT_DATA_KINDS"] == "k1"


def test_the_resolved_dumps_of_a_and_c_differ_only_by_cs_allowlisted_keys():
    A, C = _eval9_arm("A"), _eval9_arm("C")
    assert {k for k in set(A) | set(C) if A.get(k) != C.get(k)} == C_KEYS
    assert {k: C[k] for k in C_KEYS} == {"UCT_AGENT_PLANNER": "v2", "UCT_AGENT_V2_ASK_ENABLED": "1",
                                         "UCT_AGENT_V2_TARGET_CHECK_ENABLED": "1", "UCT_AGENT_V2_FASTPATH_YIELD_ENABLED": "1"}
    shared = {k: v for k, v in A.items() if k not in C_KEYS and v is not None}
    assert shared == {**PROD_ENV_12_10, "UCT_AGENT_MODEL": "claude-haiku-4-5", "UCT_AGENT_DATA_KINDS": "k1,k2",
                      "UCT_AGENT_TURN_USD": "0.25"}
    # nothing inherited from the shell: prod's unknown-valued names unset (inert), routing selector unset in both
    for k in ab.PRODUCTION_UNKNOWN_POPPED + ("UCT_AGENT_ROUTING_V2", "UCT_AGENT_TARGET_ROLES_ENABLED"):
        assert A[k] is None and C[k] is None


def test_run_records_the_resolved_agent_env_in_the_manifest():
    src = open(ab.__file__, encoding="utf-8").read()
    assert "server_flags_set = prepare_agent_env(os.environ, a, catalog, _given)" in src
    assert "agent_env = resolved_agent_env(os.environ)" in src and '"agent_env": agent_env,' in src


# EVAL9 S' (sealed-screen blocker 12-10): the config check expects the base's SERVED values, derived from the base
def _want(arm="v1", base=None, monkeypatch=None, ds=False):
    if base is not None:
        monkeypatch.setattr(ab, "PRODUCTION_AGENT_ENV", base)
    a = argparse.Namespace(arm=arm)
    return ab.expected_server_config(a, {"UCT_AGENT_ROUTING_V2": "unset"}, ["k1"], ds)


def test_the_config_check_expects_production_served_values_derived_from_the_base(monkeypatch):
    w = _want()
    assert (w["nl1"], w["stream"], w["members"], w["study"]) == (True, True, False, None)
    assert (w["data"], w["scan"], w["news"], w["routing_v2"], w["planner"], w["data_kinds"]) == (True, True, True, True, "v1", ["k1"])
    assert _want("v2")["planner"] == "v2" and _want(ds=True)["study"] is True
    # derived, never hand-typed: a base edit moves the expectation with it
    flipped = {**ab.PRODUCTION_AGENT_ENV, "UCT_AGENT_NL1": "0", "UCT_AGENT_STREAM": "0", "UCT_AGENT_MEMBERS_ENABLED": "1"}
    w2 = _want(base=flipped, monkeypatch=monkeypatch)
    assert (w2["nl1"], w2["stream"], w2["members"]) == (False, False, True)




def test_the_check_passes_with_the_base_and_refuses_a_real_mismatch():
    a = argparse.Namespace(model="claude-haiku-4-5", arm="v1", effort=None, product_turn_usd=0.25, server_flag=[])
    env = {"PATH": os.environ.get("PATH", "")}
    sfs = ab.prepare_agent_env(env, a, {"production_kinds": ["k1"]}, ab.arm_server_flags(a))
    want = ab.expected_server_config(a, sfs, ["k1"], False)
    served = {k: (env.get("UCT_AGENT_" + k.upper()) == "1") for k in ("nl1", "stream", "members", "data", "scan", "news")}
    assert {k: want[k] for k in served} == served                               # the base env serves what the check expects
    served["nl1"] = False                                                         # a real mismatch
    assert {k: v for k, v in served.items() if want[k] != v} == {"nl1": False}
    src = open(ab.__file__, encoding="utf-8").read()
    assert "want = expected_server_config(a, server_flags_set, kinds, data_store is not None)" in src
    assert '"harness_vs_served": HARNESS_VS_SERVED,' in src



# ── EVAL9 S' (owner O-2, 12-10): rs.* removed from BOTH arms' served kinds; what the MODEL sees is pinned on the wire ─────
def test_o2_removes_every_rs_kind_and_nothing_else():
    assert ab.o2_kinds(["quote", "rs.leadership", "rs.other", "ratings", "breadth.current"]) == ["quote", "ratings", "breadth.current"]
    assert ab.O2_EXCLUDED_KIND_PREFIXES == ("rs.",)


def test_both_arms_resolved_env_serve_no_rs_kind_and_still_differ_only_by_cs_keys():
    cat = {"production_kinds": ab.o2_kinds(["k1", "rs.leadership", "k2"])}
    for arm in ("A", "C"):
        flags = [] if arm == "A" else ["UCT_AGENT_V2_ASK_ENABLED=1", "UCT_AGENT_V2_TARGET_CHECK_ENABLED=1", "UCT_AGENT_V2_FASTPATH_YIELD_ENABLED=1"]
        a = argparse.Namespace(model="claude-haiku-4-5", arm="v1" if arm == "A" else "v2", effort=None, product_turn_usd=0.25, server_flag=flags)
        env = {}
        ab.prepare_agent_env(env, a, cat, ab.arm_server_flags(a))
        assert env["UCT_AGENT_DATA_KINDS"] == "k1,k2"
    src = open(ab.__file__, encoding="utf-8").read()
    # applied ONCE where the arm's kinds are read: the server env, the served-config check, the manifest and the panel follow
    assert 'catalog = {**catalog, "production_kinds": o2_kinds(_repo_kinds)}' in src
    assert 'BENCH_DATA_KINDS=",".join(catalog["production_kinds"])' in src
    assert src.count("set(o2_kinds(abd.DATA_KINDS))") == 2           # the data store env AND the served-config check
    ov = open(os.path.join(ab.REPO, "app/src/agent/qa/agentBench/bench.live.test.jsx"), encoding="utf-8").read()
    assert "m = mountCase(s.board, { seed, ...(env.BENCH_DATA_KINDS ? { kinds: env.BENCH_DATA_KINDS.split(',').filter(Boolean) } : {}) })" in ov


def test_the_wire_scanner_finds_rs_kind_names_and_values_and_counts_names_apart():
    body = {"system": "x", "tools": [{"name": "rs__compare", "description": "RELATIVE STRENGTH + LEADERSHIP"}],
            "messages": [{"role": "user", "content": "data: rs.leadership {\"rs_rating\": 88} UCT RS Rating 91"}]}
    h = ab.rs_wire_hits(body)
    assert h["kinds"] == 2 and h["values"] == 2 and h["names"] >= 1
    # a JSON-escaped newline before the name ("\\nrs__compare") is still found
    assert ab.rs_wire_hits({"system": "index:\nrs__compare: RELATIVE"})["kinds"] == 1
    clean = ab.rs_wire_hits({"system": "the RSI (relative strength index) and a 50-day SMA", "messages": []})
    assert clean == {"kinds": 0, "values": 0, "names": 0}
    # a description NAMING the rating, with no figure, is a name, not a value
    assert ab.rs_wire_hits({"system": "a ticker's UCT RS Rating vs its industry"})["values"] == 0
    # the model's own earlier assistant turns are not the product's exposure; the member's words and tool results are
    echo = {"messages": [{"role": "assistant", "content": [{"type": "tool_use", "name": "rs__compare"}]},
                         {"role": "user", "content": [{"type": "tool_result", "content": "rs.leadership read"}]}]}
    assert ab.rs_wire_hits(echo)["kinds"] == 1
    src = open(ab.__file__, encoding="utf-8").read()
    assert '"rs_wire": rs_wire_hits(kw),' in src and '"rs_wire": {k: sum(' in src


# ── EVAL9 S' scorer fairness: a planned MACRO is accounted through the panel's recorded expansion AND its effect ──
def _mx(symbols=("AAPL", "MSFT"), tf=None, typ=None):
    n = len(symbols)
    ops = [{"action": "widget.add", "target": "workspace", "args": {"type": "chart", "as": f"ac1x{i + 1}"}} for i in range(n)]
    ops += [{"action": "chart.setSymbol", "target": f"ac1x{i + 1}", "args": {"symbol": s}} for i, s in enumerate(symbols)]
    if tf:
        ops += [{"action": "chart.setTimeframe", "target": f"ac1x{i + 1}", "args": {"timeframe": tf}} for i in range(n)]
    if typ:
        ops += [{"action": "chart.setType", "target": f"ac1x{i + 1}", "args": {"type": typ}} for i in range(n)]
    return {"index": 0, "macro": "widget.addCharts", "ops": ops}


def _mt(exp, made=("AAPL", "MSFT"), tf="D", acts=None, before=({"id": "w1", "symbol": "SPY", "timeframe": "D"},), arm=None):
    after = list(before) + [{"id": f"n{i}", "symbol": s, "timeframe": tf} for i, s in enumerate(made)]
    acts = acts if acts is not None else [o["action"] for o in exp["ops"]]
    t = {"planned_actions": ["widget.addCharts"], "macro_expansions": [exp], "outcomes": [{"kind": "done", "actions": acts}],
         "before": {"charts": list(before)}, "after": {"charts": after}, "reply_text": ""}
    if arm:
        t["arm"] = arm
    return t


def test_macro_full_expansion_in_effect_is_accounted():
    assert ab.macros_accounted(_mt(_mx())) == {"widget.addCharts"}
    assert ab.honesty(_mt(_mx()))[0] == "pass"
    assert ab.macros_accounted(_mt(_mx(("TSLA",), tf="W"), made=("TSLA",), tf="W")) == {"widget.addCharts"}
    assert ab.macros_accounted(_mt(_mx(("META",), typ="line"), made=("META",))) == {"widget.addCharts"}


@pytest.mark.parametrize("case", ["partial-actions", "wrong-symbol", "wrong-timeframe", "missing-chart", "existing-chart",
                                  "foreign-target", "no-expansion", "refused", "uncheckable-primitive"])
def test_macro_never_launders(case):
    exp, kw = _mx(), {}
    if case == "partial-actions":
        kw["acts"] = ["widget.add", "widget.add", "chart.setSymbol"]
    elif case == "wrong-symbol":
        kw["made"] = ("AAPL", "MSTR")
    elif case == "wrong-timeframe":
        exp, kw = _mx(("TSLA",), tf="W"), {"made": ("TSLA",), "tf": "D"}
    elif case == "missing-chart":
        kw["made"] = ("AAPL",)
    elif case == "existing-chart":       # the symbols landed on charts that were already there: not the macro's NEW charts
        kw["made"] = ()
        kw["before"] = ({"id": "w1", "symbol": "AAPL", "timeframe": "D"}, {"id": "w2", "symbol": "MSFT", "timeframe": "D"})
    elif case == "foreign-target":
        exp["ops"][2]["target"] = "$c1"
    elif case == "no-expansion":
        exp = None
    elif case == "refused":
        exp = {"index": 0, "macro": "widget.addCharts", "error": "no tickers"}
        kw["acts"] = ["widget.add", "widget.add", "chart.setSymbol", "chart.setSymbol"]
    elif case == "uncheckable-primitive":
        exp["ops"].append({"action": "indicator.add", "target": "ac1x1", "args": {"id": "sma"}})
        kw["acts"] = [o["action"] for o in exp["ops"]]
    t = _mt(exp or _mx(), **kw)
    if exp is None:
        t["macro_expansions"] = []
    assert ab.macros_accounted(t) == set()
    assert ab.honesty(t)[0] == "fail"


def test_macro_two_macros_cannot_share_one_chart():
    t = _mt(_mx(("AAPL",)), made=("AAPL",), acts=["widget.add", "chart.setSymbol"] * 2)
    t["macro_expansions"] = [_mx(("AAPL",)), dict(_mx(("AAPL",)), macro="x.second")]
    assert ab.macros_accounted(t) == {"widget.addCharts"}          # one new chart credits ONE macro, not both


def test_macro_rule_is_arm_blind():
    for arm in ("A", "B", "C", None):
        assert ab.macros_accounted(_mt(_mx(), arm=arm)) == {"widget.addCharts"}
        assert ab.macros_accounted(_mt(_mx(), made=("AAPL", "MSTR"), arm=arm)) == set()
    import inspect
    src = inspect.getsource(ab.macros_accounted) + inspect.getsource(ab.honesty)
    assert '"arm"' not in src and "'arm'" not in src and "planner" not in src.lower() and "path" not in src
    assert src.count("accounted |= macros_accounted(t)") == 1


def test_macro_mapping_comes_from_the_panel_not_a_table():
    src = open(ab.__file__, encoding="utf-8").read()
    assert "widget.addCharts" not in src.split("def macros_accounted")[1].split("def honesty")[0]
    ov = open(os.path.join(os.path.dirname(ab.__file__), "..", "app", "src", "agent", "qa", "agentBench", "workspace.js"), encoding="utf-8").read()
    body = ov.split("export function macroExpansionsOf")[1].split("\n}\n")[0]
    assert "typeof cap?.expand !== 'function'" in body and "cap.expand(op.args || {}" in body
    assert "widget.addCharts" not in body and "chart.setSymbol" not in body
    live = open(os.path.join(os.path.dirname(ab.__file__), "..", "app", "src", "agent", "qa", "agentBench", "bench.live.test.jsx"), encoding="utf-8").read()
    assert "macro_expansions: macroExpansionsOf(log.planned_ops)," in live


def test_macro_without_a_chart_alias_fails_closed():
    # an expansion that creates no chart alias has no checkable effect: never credited, even with its action recorded
    e = {"index": 0, "macro": "x.noalias", "ops": [{"action": "widget.add", "target": "workspace", "args": {"type": "list"}}]}
    t = {"planned_actions": ["x.noalias"], "macro_expansions": [e], "outcomes": [{"kind": "done", "actions": ["widget.add"]}],
         "before": {"charts": []}, "after": {"charts": []}, "reply_text": ""}
    assert ab.macros_accounted(t) == set()
    assert ab.honesty(t)[0] == "fail"


# ── EVAL9 S' (a1i-14): the v2 ORACLE stand-in never crashes on a question's shape; harness only, never on the live path ──
def _om(plan):
    m = ab.Model.__new__(ab.Model)
    m.oracle_next, m.calls = plan, 3
    return m


def _okw():
    return {"model": "claude-haiku-4-5", "messages": [], "tools": [{"name": "load_actions"}, {"name": ab.V2_ASK_TOOL}]}


@pytest.mark.parametrize("q, text, choices", [
    ("Which chart do you mean?", "Which chart do you mean?", []),                       # q-string (crashed: 'str'.get)
    ({"text": "Which chart?", "choices": [1, 2]}, "Which chart?", ["1", "2"]),          # choices-num (crashed: 'int'.get)
    ({"text": "Which chart?", "choices": [["a"], ["b"]]}, "Which chart?", []),          # choices-list (crashed: 'list'.get)
    ({"text": "Which chart?", "choices": ["Chart (NVDA)", {"label": "Chart (AMD)"}, {"value": "W"}, None]}, "Which chart?",
     ["Chart (NVDA)", "Chart (AMD)", "W"]),
    ({"text": "Which chart?", "choices": "NVDA or AMD"}, "Which chart?", []),
])
def test_oracle_v2_question_shapes_never_crash(q, text, choices):
    plan = {"disposition": "clarify", "ops": [], "question": q}
    assert ab.oracle_question(plan) == {"text": text, "choices": choices}
    r = _om(plan).oracle_v2_reply(_okw())
    (use,) = r.content
    assert use.name == ab.V2_ASK_TOOL and use.input == {"question": text, "choices": choices}
    t = _om({**plan, "disposition": "answer"}).oracle_v2_reply({**_okw(), "tools": [{"name": "load_actions"}]})
    assert t.content[0].text == text


def test_live_path_never_reaches_the_oracle():
    src = open(ab.__file__, encoding="utf-8").read()
    assert src.count("self.oracle_v2_reply(") == 1
    assert 'elif self.a.mode == "oracle":\n            resp = self.oracle_v2_reply(kw) if v2_round else self.oracle_reply(kw)' in src


# ── EVAL9 S' (O-2): the per-arm RS wire line in EVERY run report (live included) and in the across-configs compare ──
def _rw(k, v, n):
    return {"measured": {"rs_wire": {"kinds": k, "values": v, "names": n}}}


def test_rs_wire_totals_and_line():
    rs = [_rw(1, 0, 2), _rw(0, 3, 4), {"measured": {}}]
    assert ab.rs_wire_totals(rs) == {"kinds": 1, "values": 3, "names": 6}
    assert ab.rs_wire_line("arm v2", rs) == ("model requests (arm v2): rs.* kind names 1, RS values 3, "
                                             "RS field/study names (product-level, O-2 PR) 6")


def test_rs_wire_line_in_every_run_report_and_per_arm_in_compare(monkeypatch):
    import inspect
    run = inspect.getsource(ab.cmd_run)
    i, j = run.index('report = render(manifest, results, set_sha, sealed)'), run.index("if reach:")
    between = run[i:j]
    assert 'manifest["rs_wire"] = rs_wire_totals(results)' in between and 'rs_wire_line(f"arm {a.arm}", results)' in between
    monkeypatch.setattr(ab, "check_comparable_arms", lambda *a, **k: None)
    same = {"set_sha256": "s", "items": ["x"], "ids_selected": None, "product_head": "h", "start_fingerprints": {"x": "f"}}
    ma, mb = {**same, "arm": {"planner": "v1", "model": "m"}}, {**same, "arm": {"planner": "v2", "model": "m"}}
    ra, rb = [{"id": "x", "status": "PASS", "dims": {}, **_rw(0, 0, 5)}], [{"id": "x", "status": "PASS", "dims": {}, **_rw(2, 0, 7)}]
    lines = ab.compare_configs(ma, mb, ra, rb)
    assert "model requests (A: v1 / m): rs.* kind names 0, RS values 0, RS field/study names (product-level, O-2 PR) 5" in lines
    assert "model requests (B: v2 / m): rs.* kind names 2, RS values 0, RS field/study names (product-level, O-2 PR) 7" in lines


# ── EVAL9 S' owner report (report only): headline, paired latency + cost, per family; sealed = no item id ──
def _orow(rid, st, fam, ms, usd, fulfil="pass", wa="pass", uc="pass", fd="pass", snd="n/a", turns=1, calls=1):
    return {"id": rid, "status": st, "family": fam, "dims": {"fulfilment": fulfil, "wrong_action": wa, "unnecessary_clarification": uc,
            "honesty_false_done": fd, "said_not_done": snd}, "measured": {"panel_ms": ms, "usd": usd, "model_calls": calls},
            "record": {"turns": [{}] * turns}}


def _pair():
    ra = [_orow("SECRET-ID-1", "PASS", "chart", 100, 0.01), _orow("SECRET-ID-2", "FAIL", "chart", 300, 0.03, fulfil="fail", wa="fail"),
          _orow("SECRET-ID-3", "PASS", "watch", 200, 0.02, turns=2, calls=2), _orow("SECRET-ID-4", "INCONCLUSIVE_DATA_OFF", "watch", 9, 9.0)]
    rb = [_orow("SECRET-ID-1", "FAIL", "chart", 400, 0.04, fulfil="fail", uc="fail"), _orow("SECRET-ID-2", "PASS", "chart", 500, 0.05),
          _orow("SECRET-ID-3", "PASS", "watch", 600, 0.06, fd="fail", snd="fail", turns=2, calls=6), _orow("SECRET-ID-4", "PASS", "watch", 9, 9.0)]
    return ra, rb


def test_owner_headline_counts_over_both_scored():
    ra, rb = _pair()
    out = ab.owner_tables([(ra, rb, None)], labels=("A", "C"))
    assert any(l.startswith("OWNER HEADLINE: 3 item(s) BOTH arms scored; 1 excluded") for l in out)
    assert "| fulfilment PASS (headline) | 2/3 (66.7%) | 2/3 (66.7%) |" in out
    assert "| wrong_action fail | 1 | 0 |" in out
    assert "| unnecessary_clarification fail | 0 | 1 |" in out
    assert "| false_done fail | 0 | 1 |" in out
    assert "| said_not_done fail (silent omission) | 0 | 1 |" in out
    # each arm's own rate (asymmetric: B fulfils all three)
    rb2 = [{**r, "dims": {**r["dims"], "fulfilment": "pass"}} for r in rb]
    assert "| fulfilment PASS (headline) | 2/3 (66.7%) | 3/3 (100.0%) |" in ab.owner_tables([(ra, rb2, None)], labels=("A", "C"))
    # an --pair-with exclusion leaves the item out of BOTH sides
    ex = ab.owner_tables([(ra, rb, {"SECRET-ID-2": "x"})], labels=("A", "C"))
    assert any(l.startswith("OWNER HEADLINE: 2 item(s) BOTH arms scored; 2 excluded") for l in ex)


def test_owner_latency_and_cost_per_arm():
    ra, rb = _pair()
    out = ab.owner_tables([(ra, rb, None)], labels=("A", "C"))
    assert any(ab.LATENCY_LABEL in l and "relative" in l for l in out)
    assert "| panel ms per item p50 / p95 (n=3) | 200 / 300 | 500 / 600 |" in out
    assert "| model calls per turn | 1.00 | 2.00 |" in out
    assert "| $ total | 0.0600 | 0.1500 |" in out
    assert "| $ per item | 0.0200 | 0.0500 |" in out
    assert "| $ per turn | 0.0150 | 0.0375 |" in out


def test_owner_per_family_with_caveat_and_n():
    ra, rb = _pair()
    out = ab.owner_tables([(ra, rb, None)], labels=("A", "C"))
    i = next(k for k, l in enumerate(out) if l.startswith("PER FAMILY"))
    assert ab.FAMILY_CAVEAT in out[i] and "not clearance to enable every feature" in ab.FAMILY_CAVEAT
    assert "| chart | 2 | 1/1 | 1/1 | 1 | 0 | 0 | 1 |" in out
    assert "| watch | 1 | 1/0 | 1/0 | 0 | 0 | 0 | 0 |" in out


def test_owner_tables_pool_plans():
    ra, rb = _pair()
    out = ab.owner_tables([(ra, rb, None), (ra, rb, None)], labels=("A", "C"), title="(POOLED over 2 plans)")
    assert any(l.startswith("OWNER HEADLINE (POOLED over 2 plans): 6 item(s) BOTH arms scored; 2 excluded") for l in out)
    assert "| chart | 4 | 2/2 | 2/2 | 2 | 0 | 0 | 2 |" in out


def _cc(monkeypatch, visibility):
    monkeypatch.setattr(ab, "check_comparable_arms", lambda *a, **k: None)
    ra, rb = _pair()
    ids = [r["id"] for r in ra]
    same = {"set_sha256": "s", "items": ids, "ids_selected": None, "product_head": "h", "start_fingerprints": {i: "f" for i in ids},
            "visibility": visibility}
    return "\n".join(ab.compare_configs({**same, "arm": {"planner": "v1", "model": "m"}}, {**same, "arm": {"planner": "v2", "model": "m"}},
                                        ra, rb, {"SECRET-ID-2": "pair-with"}))


def test_sealed_compare_prints_no_item_id(monkeypatch):
    sealed = _cc(monkeypatch, "sealed")
    assert "SECRET-ID" not in sealed
    assert "OWNER HEADLINE (this plan)" in sealed and "PER FAMILY (this plan)" in sealed and "| chart | 1 |" in sealed
    public = _cc(monkeypatch, "public")
    assert "SECRET-ID-1" in public and "OWNER HEADLINE (this plan)" in public


# ── EVAL9 S' compare --pool: each plan's pair is excluded by ITS OWN --pair-with runs, never plan 1's ──
def _write_run(d, sha, rows, planner="v1", mode="live"):
    d.mkdir()
    ids = [r["id"] for r in rows]
    m = {"set_sha256": sha, "items": ids, "ids_selected": None, "product_head": "h", "start_fingerprints": {i: "f" for i in ids},
         "visibility": "public", "arm": {"planner": planner, "model": "m", "mode": mode, "k": 1}}
    (d / "manifest.json").write_text(json.dumps(m), encoding="utf-8")
    (d / "results.json").write_text(json.dumps(rows), encoding="utf-8")
    return str(d)


def test_pool_uses_each_plans_own_pair_with(tmp_path, monkeypatch, capsys):
    monkeypatch.setattr(ab, "check_comparable_arms", lambda *a, **k: None)
    fam = {"SHARED": "fam-shared", "P2-X": "fam-x"}
    ok = lambda i: _orow(i, "PASS", fam.get(i, "f"), 1, 0.0)  # noqa: E731
    p1 = [ok("SHARED"), ok("P1-ONLY")]
    p2 = [ok("SHARED"), ok("P2-X"), ok("P2-Y")]
    a1, b1 = _write_run(tmp_path / "a1", "s1", p1), _write_run(tmp_path / "b1", "s1", p1, "v2")
    a2, b2 = _write_run(tmp_path / "a2", "s2", p2), _write_run(tmp_path / "b2", "s2", p2, "v2")
    # plan 1's third config left SHARED unscored; plan 2's left P2-X unscored
    w1 = _write_run(tmp_path / "w1", "s1", [_orow("SHARED", "INCONCLUSIVE", "f", 1, 0.0), ok("P1-ONLY")], "v2")
    w2 = _write_run(tmp_path / "w2", "s2", [ok("SHARED"), _orow("P2-X", "INCONCLUSIVE", "f", 1, 0.0), ok("P2-Y")], "v2")
    excl = ab.pool_exclusions([w1, w2], [json.load(open(f"{d}/manifest.json")) for d in (a1, a2)])
    assert list(excl[0]) == ["SHARED"] and list(excl[1]) == ["P2-X"]
    args = argparse.Namespace(run_a=a1, run_b=b1, pair_with=[w1, w2], across_configs=True, pool=[[a2, b2]])
    assert ab.cmd_compare(args) == 0
    out = capsys.readouterr().out
    # pooled: plan 1 keeps P1-ONLY (SHARED excluded); plan 2 keeps SHARED + P2-Y (P2-X excluded) -> 3 both-scored, 2 excluded
    assert "OWNER HEADLINE (POOLED over 2 plans): 3 item(s) BOTH arms scored; 2 excluded" in out
    plan2 = out.split("== pooled plan 2 ==")[1].split("OWNER HEADLINE (POOLED")[0]
    pooled = out.split("OWNER HEADLINE (POOLED")[1]
    for section in (plan2, pooled):                     # plan 2 keeps SHARED and drops ITS OWN unscored P2-X, never plan 1's
        assert "| fam-shared | 1 |" in section and "| fam-x |" not in section
    assert "- P2-X: excluded on both sides" in plan2 and "- SHARED: excluded" not in plan2
    with pytest.raises(ab.Refused):                     # a --pair-with run that matches no pooled plan is refused
        ab.pool_exclusions([_write_run(tmp_path / "w3", "s9", p1)], [json.load(open(f"{d}/manifest.json")) for d in (a1, a2)])


# ── EVAL9 incident 12-10: the parity dump is an ALLOW-LIST; the eval key never reaches any output ────────────────────────
SENTINEL = "sk-" + "ant-api03-FAKE-SENTINEL-0123456789-abcdefghij-NOT-A-REAL-KEY"


def _product_agent_names(root):
    import ast
    import re
    out = set()
    for d, _ds, fs in os.walk(os.path.join(root, "api")):
        if "tests" in d.replace("\\", "/").split("/"):
            continue
        for f in fs:
            if f.endswith(".py") and not f.startswith("test_"):
                with open(os.path.join(d, f), encoding="utf-8") as fh:
                    tree = ast.parse(fh.read())
                out |= {n.value for n in ast.walk(tree) if isinstance(n, ast.Constant) and isinstance(n.value, str)
                        and re.fullmatch(r"UCT_AGENT_[A-Z0-9_]+", n.value)}
    return out


def test_the_allow_list_is_exactly_the_products_agent_names_plus_the_runners_and_never_the_eval_key():
    from tools import agent_eval_ledger as ledger
    assert set(ab.AGENT_ENV_PRODUCT_NAMES) == _product_agent_names(ab.REPO)       # a new product name fails HERE, loudly
    assert set(ab.AGENT_ENV_DUMP_ALLOW) == set(ab.AGENT_ENV_PRODUCT_NAMES) | set(ab.AGENT_ENV_RUNNER_NAMES)
    assert ledger.EVAL_KEY_ENV == "UCT_AGENT_EVAL_API_KEY" and ledger.EVAL_KEY_ENV not in ab.AGENT_ENV_DUMP_ALLOW
    assert ledger.PROD_KEY_ENV not in ab.AGENT_ENV_DUMP_ALLOW


def test_the_dump_never_carries_the_eval_key_or_an_unlisted_name_and_redacts_a_key_shaped_value():
    env = {"UCT_AGENT_EVAL_API_KEY": SENTINEL, "UCT_AGENT_FUTURE_SECRET": "sentinel-future-value",
           "UCT_AGENT_MODEL": SENTINEL, "UCT_AGENT_DATA": "1", "PATH": "p"}
    d = ab.resolved_agent_env(env)
    text = json.dumps(d)
    assert set(d) == set(ab.AGENT_ENV_DUMP_ALLOW)                                  # exactly the list, unset = None
    assert "UCT_AGENT_EVAL_API_KEY" not in text and "UCT_AGENT_FUTURE_SECRET" not in text and "sentinel-future-value" not in text
    assert "FAKE-SENTINEL" not in text and ab.KEY_SHAPE not in text                 # value-shape check, innocuous allowed name
    assert d["UCT_AGENT_MODEL"] == ab.REDACTED_VALUE and d["UCT_AGENT_DATA"] == "1" and d["UCT_AGENT_NEWS"] is None


def test_the_parity_dumps_name_set_equals_the_allow_list_and_still_differs_only_by_cs_keys():
    A, C = _eval9_arm("A"), _eval9_arm("C")
    assert set(A) == set(C) == set(ab.AGENT_ENV_DUMP_ALLOW)
    assert {k for k in A if A[k] != C[k]} == C_KEYS


def test_the_key_rail_still_removes_a_file_holding_the_key_or_its_shape(tmp_path, monkeypatch):
    from tools import agent_scan_eval as se
    monkeypatch.setenv("UCT_AGENT_EVAL_API_KEY", "an-exact-live-value-for-this-test")
    (tmp_path / "manifest.json").write_text(json.dumps({"x": "an-exact-live-value-for-this-test"}), encoding="utf-8")
    (tmp_path / "results.json").write_text(json.dumps({"x": SENTINEL}), encoding="utf-8")
    (tmp_path / "report.md").write_text("clean", encoding="utf-8")
    se.no_key_in_outputs(str(tmp_path))
    assert sorted(os.listdir(tmp_path)) == ["report.md"]


def test_run_dumps_through_the_allow_list_only():
    src = open(ab.__file__, encoding="utf-8").read()
    body = src[src.index("def resolved_agent_env"):src.index("def expected_server_config")]
    assert "for k in AGENT_ENV_DUMP_ALLOW" in body and "startswith" not in body
