"""Runner batch 8n follow-up: the JOINT CAP POLICY for the $9 eval (C:/w/pl-notes/EVAL9-PREREQS-1209.md, "Turn bound and
cap policy" + "AUDIT-2 amendments"), and its pins:

1. The LAUNCH GATE: N x max OBSERVED cost per config x margin (>= 2, recorded) <= the remaining budget. The theoretical
   growth bound is information only (tests/test_agent_bench_batch8n.py).
2. Each arm's UCT_AGENT_TURN_USD is the AUTH's owner-stated PRODUCTION value (--product-turn-usd): set exactly, read
   back and checked before the first item, recorded in the manifest and post-checked (flags-check). --turn-usd (the
   III-S loosening) is refused.
3. The per-sample guard stays ($1.50, or 20 x the max observed, whichever is higher) and the launch REFUSES when the
   guard <= the arm's UCT_AGENT_TURN_USD.
4. Cap-hits: (i) a product turn-cap refusal is scored normally and counted per config; (ii) the runner guard firing is
   FAILED + a product finding by item id. Neither is excluded from pairing.
5. ITEM-INTERLEAVED run order (every arm per item, then the k = 2 pass); a stop leaves balanced pairs, marked PARTIAL.
6. The exposure figure (turns x the product cap per arm vs the budget) in the manifest and the report.
No model, key, ledger row, C:/UCT path or sealed root is touched.
"""
import argparse
import json
import types

import pytest

from tools import agent_bench as ab


def _arms(c_obs=0.03, a_obs=0.02, ptu=0.25, c_multi=False):
    return {"A": {"planner": "v1", "product_turn_usd": ptu, "observed": {"usd": a_obs, "source": "III-S"}},
            "C": {"planner": "v2", "product_turn_usd": ptu, "observed": {"usd": c_obs, "source": "III-S", "multi_round_measured": c_multi}}}


# ── 1. the launch gate ─────────────────────────────────────────────────────────────────────────────────────────────
def test_the_gate_sums_samples_times_max_observed_times_margin_per_config():
    g = ab.launch_gate(_arms(), 60, 90, 2, 9.0, 1.5)
    assert g["ok"] and g["need_usd"] == pytest.approx(60 * 0.02 * 2 + 60 * 0.03 * 2)
    assert g["configs"]["C"]["need_usd"] == pytest.approx(3.6) and g["margin"] == 2.0 and g["n_samples"] == 60


def test_an_unaffordable_plan_is_refused_never_shrunk():
    g = ab.launch_gate(_arms(c_obs=0.05, a_obs=0.03), 60, 90, 2, 9.0, 1.5)       # 60 x 0.08 x 2 = 9.6 > 9
    assert not g["ok"] and any("unaffordable" in p and "never shrinks" in p for p in g["problems"])
    assert g["n_samples"] == 60                                                 # nothing dropped


def test_the_margin_must_be_at_least_two():
    assert not ab.launch_gate(_arms(), 10, 10, 1.9, 9.0, 1.5)["ok"]
    assert ab.launch_gate(_arms(), 10, 10, 2.0, 9.0, 1.5)["ok"]
    assert not ab.launch_gate(_arms(), 10, 10, None, 9.0, 1.5)["ok"]


def test_the_guard_is_at_least_the_floor_or_twenty_times_the_max_observed():
    assert ab.GUARD_FLOOR_USD == 1.50 and ab.GUARD_OBSERVED_MULTIPLE == 20
    assert not ab.launch_gate(_arms(), 1, 1, 2, 9.0, 1.49)["ok"]                 # below $1.50
    g = ab.launch_gate(_arms(c_obs=0.1), 1, 1, 2, 9.0, 1.5)                     # 20 x 0.1 = $2 > $1.50
    assert not g["ok"] and any("C: guard" in p for p in g["problems"])
    assert ab.launch_gate(_arms(c_obs=0.1), 1, 1, 2, 9.0, 2.0)["ok"]


def test_the_gate_refuses_a_guard_at_or_below_the_product_turn_cap_and_a_missing_cap():
    g = ab.launch_gate(_arms(ptu=1.5), 1, 1, 2, 9.0, 1.5)
    assert not g["ok"] and any("<= its UCT_AGENT_TURN_USD" in p for p in g["problems"])
    g = ab.launch_gate(_arms(ptu=None), 1, 1, 2, 9.0, 1.5)
    assert not g["ok"] and any("no product_turn_usd" in p for p in g["problems"])


def test_the_basis_is_measured_with_a_source_and_c_multi_round_is_declared_unmeasured(tmp_path):
    with pytest.raises(ab.Refused, match="source"):
        ab.observed_basis({"usd": 0.03})
    with pytest.raises(ab.Refused, match="measured basis"):
        ab.observed_basis({})
    (tmp_path / "results.json").write_text(json.dumps([{"id": "a", "samples_measured": [{"usd": 0.01}, {"usd": 0.04}]}]), encoding="utf-8")
    assert ab.observed_basis({"run": str(tmp_path)})["usd"] == 0.04
    g = ab.launch_gate(_arms(), 10, 10, 2, 9.0, 1.5)
    assert g["configs"]["C"]["multi_round_unmeasured"] and not g["configs"]["A"]["multi_round_unmeasured"]
    assert any("MULTI-ROUND turns are UNMEASURED" in ln for ln in g["lines"])
    assert not ab.launch_gate(_arms(c_multi=True), 10, 10, 2, 9.0, 1.5)["configs"]["C"]["multi_round_unmeasured"]


def _gate_file(tmp_path, **over):
    g = {"ok": True, "problems": [], "set_sha256": "0" * 64, "guard_usd": 1.5, "margin": 2.0, "configs": {"A": {"product_turn_usd": 0.25}}, **over}
    p = tmp_path / "gate.json"
    p.write_text(json.dumps(g), encoding="utf-8")
    return str(p), ab.sha256_file(str(p))


def test_a_live_run_needs_a_passed_gate_for_this_set_guard_and_cap(tmp_path):
    p, sha = _gate_file(tmp_path)
    assert ab.check_launch_gate_file(p, sha, "0" * 64, 1.5, 0.25)["ok"]
    with pytest.raises(ab.Refused, match="sha256"):
        ab.check_launch_gate_file(p, "f" * 64, "0" * 64, 1.5, 0.25)
    with pytest.raises(ab.Refused, match="another set"):
        ab.check_launch_gate_file(p, sha, "1" * 64, 1.5, 0.25)
    with pytest.raises(ab.Refused, match="guard"):
        ab.check_launch_gate_file(p, sha, "0" * 64, 2.0, 0.25)
    with pytest.raises(ab.Refused, match="product-turn-usd"):
        ab.check_launch_gate_file(p, sha, "0" * 64, 1.5, 0.30)
    with pytest.raises(ab.Refused, match="needs --launch-gate"):
        ab.check_launch_gate_file(None, None, "0" * 64, 1.5, 0.25)


def test_a_capped_plans_gate_refuses_a_sub_run_whose_cap_exceeds_the_plans_allowance(tmp_path):
    """AUDIT-1 C1: with a capped plan's gate (committed at the gate 5.0, plan cap 4.50, global cap 14.0) a hand-run sub-run
    may use --cap-usd up to min(14.0, 5.0 + 4.50) = 9.50; a larger cap is refused even with the valid gate file, and so is a
    missing one. The global cap binds when it is lower."""
    p, sha = _gate_file(tmp_path, plan_cap_usd=4.50, committed_at_gate_usd=5.0, global_cap_usd=14.0)
    for ok in (9.5, 9.0, 5.0):
        assert ab.check_launch_gate_file(p, sha, "0" * 64, 1.5, 0.25, ok)["ok"]
    for bad in (9.500001, 9.51, 14.0, 20.0, None):
        with pytest.raises(ab.Refused, match="exceeds this plan's allowance"):
            ab.check_launch_gate_file(p, sha, "0" * 64, 1.5, 0.25, bad)
    p, sha = _gate_file(tmp_path, plan_cap_usd=4.50, committed_at_gate_usd=11.0, global_cap_usd=14.0)
    assert ab.check_launch_gate_file(p, sha, "0" * 64, 1.5, 0.25, 14.0)["ok"]
    with pytest.raises(ab.Refused, match="allowance \\$14.000000"):
        ab.check_launch_gate_file(p, sha, "0" * 64, 1.5, 0.25, 15.5)            # committed 11 + 4.50 > the global cap
    p, sha = _gate_file(tmp_path)                                                 # an uncapped gate: unchanged
    assert ab.check_launch_gate_file(p, sha, "0" * 64, 1.5, 0.25, 20.0)["ok"]


def test_the_run_passes_its_cap_usd_to_the_gate_file_check():
    """AUDIT-1 C1: cmd_run hands --cap-usd to the check (source pin)."""
    import inspect
    src = inspect.getsource(ab.cmd_run)
    assert 'getattr(a, "product_turn_usd", None), getattr(a, "cap_usd", None))' in src


# ── 2. the product's per-turn cap: the AUTH's production value, never overridden ──────────────────────────────────
def test_turn_usd_is_retired_and_refused_before_anything_is_set_up(tmp_path, monkeypatch):
    monkeypatch.setattr(ab, "product_paths", lambda a: (_ for _ in ()).throw(AssertionError("set-up reached")))
    a = types.SimpleNamespace(data_through=None, data_store=None, mode="stub", k=1, max_usd=1.5, turn_usd=1.0, product_turn_usd=0.25,
                              out=str(tmp_path / "o"), replay_file=None, replay_sha256=None, product_root=None)
    with pytest.raises(ab.Refused, match="--turn-usd is retired"):
        ab.cmd_run(a)
    assert not (tmp_path / "o").exists()


def test_the_arm_env_sets_the_cap_only_from_the_stated_production_value():
    cat = {"production_kinds": []}
    env = ab.arm_env(types.SimpleNamespace(model="m", effort=None, product_turn_usd=0.25, turn_usd=1.0), cat)
    assert env["UCT_AGENT_TURN_USD"] == "0.25"                                  # the stated value, never --turn-usd
    assert "UCT_AGENT_TURN_USD" not in ab.arm_env(types.SimpleNamespace(model="m", effort=None, product_turn_usd=None, turn_usd=1.0), cat)


def test_live_needs_the_stated_production_value_and_the_guard_above_it():
    with pytest.raises(ab.Refused, match="live needs --product-turn-usd"):
        ab.check_product_turn_usd(None, 1.5, True)
    ab.check_product_turn_usd(None, 1.5, False)
    with pytest.raises(ab.Refused, match="takes 0 < X"):
        ab.check_product_turn_usd(2.5, 3.0, True)
    ab.check_product_turn_usd(0.25, 1.5, True)


def test_the_in_process_check_refuses_a_read_value_other_than_the_stated_one():
    ab.check_product_turn_read({"turn_usd": 0.25}, 0.25, 1.5)
    ab.check_product_turn_read({"turn_usd": 0.25}, None, 1.5)                  # free mode: the product's own value
    with pytest.raises(ab.Refused, match="not the stated production value"):
        ab.check_product_turn_read({"turn_usd": 1.0}, 0.25, 1.5)
    with pytest.raises(ab.Refused, match="could not be read"):
        ab.check_product_turn_read({"turn_usd": None}, 0.25, 1.5)
    with pytest.raises(ab.Refused, match="guard"):
        ab.check_product_turn_read({"turn_usd": 1.5}, None, 1.5)               # the product's own value above the guard


def test_planner_caps_record_the_stated_value_the_read_value_and_the_code_default(monkeypatch):
    monkeypatch.setenv("UCT_AGENT_TURN_USD", "0.25")
    caps = ab.planner_caps(types.SimpleNamespace(product_turn_usd=0.25, effort=None))
    assert caps["product_turn_usd_stated"] == 0.25 and caps["turn_usd"] == 0.25 and caps["turn_usd_code_default"] == 0.25
    assert "turn_usd_arg" not in caps


def test_flags_check_post_checks_the_per_turn_cap_on_a_real_manifest(tmp_path, capsys):
    man = {"server_flags_set": ab.apply_server_flags({}, []), "server_flags_read": {"planner": "v1", "routing_v2": True},
           "arm": {"planner": "v1"}, "max_usd_per_sample": 1.5, "product_turn_usd": {"stated": 0.25, "read": 0.25, "code_default": 0.25}}
    (tmp_path / "manifest.json").write_text(json.dumps(man), encoding="utf-8")
    assert ab.main(["flags-check", str(tmp_path), "--none", "--product-turn-usd", "0.25"]) == 0
    assert ab.main(["flags-check", str(tmp_path), "--none", "--product-turn-usd", "1.0"]) == 1
    man["product_turn_usd"]["read"] = 1.0                                       # the product ran under another cap
    (tmp_path / "manifest.json").write_text(json.dumps(man), encoding="utf-8")
    assert ab.main(["flags-check", str(tmp_path), "--none", "--product-turn-usd", "0.25"]) == 1
    assert "product_turn_usd.read" in capsys.readouterr().out


# ── 3. the guard sits above the product cap ──────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize("guard, turn", [(0.25, 0.25), (0.2, 0.25), (1.5, 1.5)])
def test_launch_refuses_a_guard_at_or_below_the_turn_cap(guard, turn):
    with pytest.raises(ab.Refused, match="guard"):
        ab.check_guard(guard, turn)
    with pytest.raises(ab.Refused, match="guard"):
        ab.check_product_turn_usd(turn, guard, True)


def test_a_guard_above_the_turn_cap_launches():
    ab.check_guard(1.5, 0.25)


# ── 4. cap-hits by kind ────────────────────────────────────────────────────────────────────────────────────────
def test_the_model_records_where_the_runner_guard_fired():
    from tools import agent_eval_ledger as L
    m = ab.Model(types.SimpleNamespace(mode="stub", assume_committed=0.0, model=ab.DEFAULT_MODEL, max_usd=1e-9, cap_usd=8.0), L)
    m.item, m.sample = "it", 2
    with pytest.raises(ab.Stop):
        m(model=ab.DEFAULT_MODEL, max_tokens=10, messages=[{"role": "user", "content": "x"}])
    assert m.per_item["it"]["guard_stop"] == 2 and str(m.stopped).startswith(ab.RUNNER_GUARD_PREFIX)


def test_a_total_cap_stop_is_not_the_guard():
    from tools import agent_eval_ledger as L
    m = ab.Model(types.SimpleNamespace(mode="stub", assume_committed=8.0, model=ab.DEFAULT_MODEL, max_usd=5.0, cap_usd=8.0), L)
    m.item = "it"
    with pytest.raises(ab.Stop):
        m(model=ab.DEFAULT_MODEL, max_tokens=10, messages=[{"role": "user", "content": "x"}])
    assert "guard_stop" not in m.per_item["it"] and not str(m.stopped).startswith(ab.RUNNER_GUARD_PREFIX)


def test_the_cap_hit_summary_counts_per_config_and_lists_guard_findings_by_id():
    rs = [{"id": "a", "product_cap_hits": ["turn_cap"]}, {"id": "b", "product_cap_hits": ["round_limit", "turn_deadline"]},
          {"id": "c", "product_cap_hits": ["turn_deadline"]}, {"id": "d", "product_finding": True}, {"id": "e"}]
    s = ab.cap_hit_summary(rs)
    assert s == {"product_cap_items": 2, "product_stop_items": 3, "codes": {"round_limit": 1, "turn_cap": 1, "turn_deadline": 2},
                 "guard_findings": ["d"]}


def test_a_product_turn_cap_hit_is_scored_normally():
    # no planner status for it any more (it used to be INCOMPLETE)
    for code in ab.INCOMPLETE_CODES:
        assert ab.planner_status("PASS", [{"planner_call": "v2"}], [{"stopped": code}], "v2") == ("PASS", None)
        assert ab.planner_status("FAIL", [{"planner_call": "v1"}], [{"stopped": code}], "v1") == ("FAIL", None)


def test_neither_kind_of_cap_hit_is_excluded_from_pairing():
    d = {x: "pass" for x in ab.DIMENSIONS}
    row = lambda rid, st, **kw: {"id": rid, "status": st, "dims": d, "measured": {"call_fps": []}, **kw}  # noqa: E731
    ra = [row("a", "PASS"), row("b", "PASS")]
    rb = [row("a", "FAIL", product_cap_hits=["turn_cap"]), ab.guard_status(row("b", "NOT_RUN"))]
    c = ab.compare_items(ra, rb, cross_arm=True)
    assert c["items"]["a"]["status"] == c["items"]["b"]["status"] == "PAIRED" and c["inconclusive"] == 0


# ── 5. the item-interleaved order, balanced pairs, PARTIAL ───────────────────────────────────────────────────────
def test_the_schedule_is_item_interleaved_then_the_second_pass():
    sch = ab.interleave_schedule(["A", "B", "C"], ["i1", "i2"], 2)
    assert sch[:6] == [(1, "i1", "A"), (1, "i1", "B"), (1, "i1", "C"), (1, "i2", "A"), (1, "i2", "B"), (1, "i2", "C")]
    assert sch[6] == (2, "i1", "A") and len(sch) == 12


def test_a_stop_leaves_balanced_samples_per_item():
    # stopped at pass 2, item i1, arm B: i1 has 2 samples in A, 1 in B and C → balanced 1; i2 has 1 everywhere
    done = {("A", "i1"): 2, ("B", "i1"): 1, ("C", "i1"): 1, ("A", "i2"): 1, ("B", "i2"): 1, ("C", "i2"): 1}
    assert ab.balanced_samples(done, ["A", "B", "C"], ["i1", "i2"]) == {"i1": 1, "i2": 1}
    assert ab.balanced_samples({("A", "i1"): 1}, ["A", "B"], ["i1"]) == {"i1": 0}


def _sub_row(rid, st, s):
    return {"id": rid, "family": "f", "status": st, "dims": {d: ("pass" if st == "PASS" else "fail") for d in ab.DIMENSIONS},
            "measured": {"call_fps": [], "model_calls": 1, "usd": 0.01, "tokens": {"input": 0, "cache_read": 0, "cache_write": 0, "output": 0}},
            "start_sha256": "s", "route": [], "product_cap_hits": ["turn_cap"] if s == 2 else []}


def test_merge_uses_only_the_balanced_samples_and_marks_partial():
    items = [{"id": "i1", "family": "f", "turns": [{}]}, {"id": "i2", "family": "f", "turns": [{}, {}]}]
    man = {"spent_usd": 0.01, "arm": {"k": 1}, "partial": False, "exposure": {"turns": 1, "product_turn_usd": 0.25, "usd": 0.25, "budget_usd": 9}}
    sub = [(1, "i1", man, [_sub_row("i1", "PASS", 1)]), (1, "i2", man, [_sub_row("i2", "PASS", 1)]),
           (2, "i1", man, [_sub_row("i1", "FAIL", 2)])]
    m, rs = ab.merge_arm(sub, items, {"i1": 2, "i2": 1}, 2, True)
    by = {r["id"]: r for r in rs}
    assert by["i1"]["score"] == "1/2" and by["i1"]["status"] == "FAIL" and by["i1"]["product_cap_hits"] == ["turn_cap"]
    assert by["i2"]["status"] == "PASS" and by["i2"]["balanced_samples"] == "1/2"
    assert m["partial"] is True and m["arm"]["k"] == 2 and m["spent_usd"] == 0.03 and m["cap_hits"]["product_cap_items"] == 1
    assert m["exposure"]["turns"] == 6 and m["exposure"]["usd"] == 1.5                 # 3 turns x k 2 x $0.25
    m0, rs0 = ab.merge_arm(sub[:1], items, {"i1": 1, "i2": 0}, 2, True)
    assert {r["id"]: r["status"] for r in rs0}["i2"] == "NOT_RUN"


def test_a_plan_may_not_carry_the_drivers_or_retired_arguments(tmp_path):
    base = {"k": 2, "order_seed": 7, "remaining_usd": 9, "arms": {"A": {"argv": ["--mode", "stub"]}, "C": {"argv": ["--mode", "stub"]}}}
    for bad in (["--turn-usd", "1.0"], ["--k", "3"], ["--ids", "x"], ["--out", "o"], ["--product-turn-usd", "1"], ["--sealed-dir", "s"]):
        plan = json.loads(json.dumps(base))
        plan["arms"]["C"]["argv"] += bad
        p = tmp_path / "plan.json"
        p.write_text(json.dumps(plan), encoding="utf-8")
        with pytest.raises(ab.Refused, match="driver sets them"):
            ab.load_plan(str(p))
    plan = {**base, "k": 4}
    p.write_text(json.dumps(plan), encoding="utf-8")
    with pytest.raises(ab.Refused, match="k"):
        ab.load_plan(str(p))


def test_every_arm_of_a_plan_shares_the_set_mode_guard_and_cap():
    ab.main(["selftest"])                                                      # builds RUN_PARSER
    common = ["--set", "s.json", "--set-sha256", "0" * 64, "--mode", "stub", "--max-usd", "1.5"]
    plan = {"arms": {"A": {"argv": common}, "C": {"argv": common + ["--arm", "v2"]}}}
    assert set(ab.plan_runs(plan)) == {"A", "C"}
    plan["arms"]["C"]["argv"] = ["--set", "s.json", "--set-sha256", "0" * 64, "--mode", "stub", "--max-usd", "2.0"]
    with pytest.raises(ab.Refused, match="max_usd"):
        ab.plan_runs(plan)


# ── 6. the exposure figure ─────────────────────────────────────────────────────────────────────────────────────
def test_exposure_is_turns_times_the_product_cap_vs_the_budget():
    assert ab.exposure(60, 0.25, 9.0) == {"turns": 60, "product_turn_usd": 0.25, "usd": 15.0, "budget_usd": 9.0, "exceeds_budget": True}
    assert not ab.exposure(10, 0.25, 9.0)["exceeds_budget"]


def test_the_report_prints_partial_the_cap_the_cap_hits_and_the_exposure():
    man = {"partial": True, "stopped": "budget: total cap $9.00", "max_usd_per_sample": 1.5,
           "product_turn_usd": {"stated": 0.25, "read": 0.25, "code_default": 0.25},
           "cap_hits": {"product_cap_items": 1, "product_stop_items": 2, "codes": {"turn_cap": 1, "turn_deadline": 1}, "guard_findings": ["x1"]},
           "exposure": ab.exposure(60, 0.25, 9.0)}
    txt = "\n".join(ab.cap_policy_lines(man))
    assert txt.startswith("**PARTIAL")
    assert "stated $0.25 (AUTH" in txt and "(i) product turn-cap items 1" in txt and "runner-guard FAILED items 1: x1" in txt
    assert "exposure: 60 turns x $0.25 per-turn cap = $15.0 vs budget $9.0; EXCEEDS it" in txt and "never overspends" in txt


def test_cmd_launch_gate_exits_1_when_it_refuses(tmp_path, monkeypatch, capsys):
    monkeypatch.setattr(ab, "load_catalog", lambda *_a: {"production_kinds": []})
    monkeypatch.setattr(ab, "load_set", lambda *_a: ({"visibility": "public", "items": [{"id": f"i{n}", "turns": [{}, {}]} for n in range(30)]}, "0" * 64))
    common = ["--set", "s.json", "--set-sha256", "0" * 64, "--mode", "live", "--max-usd", "1.5"]
    plan = {"k": 2, "order_seed": 7, "remaining_usd": 9.0,
            # C2: both bases measured on 2-turn samples (basis_turns 2), so each 2-turn item is ONE basis unit: 60 units
            "arms": {"A": {"argv": common, "product_turn_usd": 0.25, "observed": {"usd": 0.02, "source": "III-S", "basis_turns": 2}},
                     "C": {"argv": common + ["--arm", "v2"], "product_turn_usd": 0.25, "observed": {"usd": 0.03, "source": "III-S", "basis_turns": 2}}}}
    p = tmp_path / "plan.json"
    p.write_text(json.dumps(plan), encoding="utf-8")
    out = tmp_path / "gate.json"
    assert ab.main(["launch-gate", str(p), "--write", str(out), "--gate-margin", "2"]) == 0
    g = json.loads(out.read_text(encoding="utf-8"))
    assert g["ok"] and g["set_sha256"] == "0" * 64 and g["n_samples"] == 60 and g["n_turns"] == 120
    assert {c["need_units"] for c in g["configs"].values()} == {60}
    plan["arms"]["C"]["observed"]["usd"] = 0.06                               # 60 x (0.02 + 0.06) x 2 = 9.6 > 9
    p.write_text(json.dumps(plan), encoding="utf-8")
    assert ab.main(["launch-gate", str(p), "--gate-margin", "2"]) == 1
    assert "REFUSED (exit 1)" in capsys.readouterr().out


def test_interleave_refuses_a_live_plan_whose_gate_fails_before_any_sub_run(tmp_path, monkeypatch):
    monkeypatch.setattr(ab, "load_catalog", lambda *_a: {"production_kinds": []})
    monkeypatch.setattr(ab, "load_set", lambda *_a: ({"visibility": "public", "items": [{"id": "i0", "turns": [{}]}]}, "0" * 64))
    ran = []
    import subprocess
    monkeypatch.setattr(subprocess, "run", lambda *a, **k: ran.append(a))
    common = ["--set", "s.json", "--set-sha256", "0" * 64, "--mode", "live", "--max-usd", "1.5"]
    plan = {"k": 2, "order_seed": 7, "remaining_usd": 0.01,                 # unaffordable at the policy margin 2
            "arms": {"A": {"argv": common, "product_turn_usd": 0.25, "observed": {"usd": 0.02, "source": "s"}},
                     "C": {"argv": common, "product_turn_usd": 0.25, "observed": {"usd": 0.02, "source": "s"}}}}
    p = tmp_path / "plan.json"
    p.write_text(json.dumps(plan), encoding="utf-8")
    assert ab.main(["interleave", str(p), "--out", str(tmp_path / "o"), "--gate-margin", "2"]) == 2   # REFUSED: the gate (unaffordable)
    assert ran == []
    assert ab.main(["interleave", str(p), "--out", str(tmp_path / "o2"), "--gate-margin", "1"]) == 2  # REFUSED: margin 1 < 2, no AUTH
    assert ran == []


# ── end to end (stub; vitest faked): the guard fires on THIS item → FAILED + product finding, not PARTIAL; the
# manifest records the per-turn cap, the cap-hits and the exposure; the report prints them ──────────────────────────
def _e2e(tmp_path, monkeypatch, k=1, guard=True, turn_cap_read=None):
    import os
    monkeypatch.setattr(os, "environ", dict(os.environ))
    from api.services.uct_agent import turn
    import api.services.engine as engine
    for mod, name in ((turn, "run_turn"), (turn, "_default_caller"), (turn, "_research"), (turn, "_record_cost"), (engine, "_get_anthropic_client")):
        if hasattr(mod, name):
            monkeypatch.setattr(mod, name, getattr(mod, name))
    items = [{"id": "x1", "family": "fam.x", "turns": [{"say": "s", "expect": "answer"}, {"say": "t", "expect": "answer"}], "wrong_if": "w"}]
    monkeypatch.setattr(ab, "product_paths", lambda a: (ab.REPO, __file__))
    monkeypatch.setattr(ab, "load_catalog", lambda *_a: {"production_kinds": []})
    monkeypatch.setattr(ab, "load_set", lambda *_a: ({"visibility": "public", "items": items}, "f" * 64))
    monkeypatch.setattr(ab, "arm_kinds", lambda *_a: [])
    monkeypatch.setattr(ab, "arm_model_guard", lambda t, e: ["(test) not armed"])
    monkeypatch.setattr(ab, "model_guard_control", lambda t, e, m: {"(test)": "not run"})
    monkeypatch.setattr(ab, "serve", lambda app: (types.SimpleNamespace(should_exit=False), 0))
    seen = {"vitest": 0}
    if turn_cap_read is not None:                                               # the product reads a different cap
        from api.services.uct_agent import budget
        monkeypatch.setattr(budget, "turn_cap_usd", lambda: turn_cap_read)
    real_model = ab.Model

    def model_spy(*a_, **k_):
        m_ = real_model(*a_, **k_)
        seen.setdefault("run_model", m_)                                        # the run's own Model (the first one)
        return m_
    monkeypatch.setattr(ab, "Model", model_spy)
    real_build = ab.build_app

    def build_app(model, by_id, users, nonce):
        seen["built"], seen["model"] = True, model
        return real_build(model, by_id, users, nonce)
    monkeypatch.setattr(ab, "build_app", build_app)
    real_run = ab.subprocess.run

    def fake_run(args, *a, **k):
        if isinstance(args, (list, tuple)) and "vitest" in args:
            seen["vitest"] += 1
            m = seen["model"]
            m.item = "x1"
            ws = ab._ws()
            if guard:
                m.item_rec()["guard_stop"] = 1                                  # the runner guard fired on this sample
                m.stopped = ab.RUNNER_GUARD_PREFIX + " $1.50 (spent $1.49 + worst $0.02) [stub]"
                rec = {"id": "x1", "status": "NOT_RUN", "stopped": "budget", "why": ["budget"], "start": ws, "turns": [
                {"before": ws, "after": ws, "changed": False, "changed_areas": [], "planned_actions": [], "planned_ops": [],
                 "outcomes": [{"kind": "answered", "actions": []}], "reply_text": "ok", "shown": "ok", "model_calls": 1, "path": "model"}]}
            else:
                rec = {"id": "x1", "status": "run", "start": ws, "turns": []}
            with open(k["env"]["BENCH_RAW"], "a", encoding="utf-8") as fh:
                fh.write(json.dumps(rec) + "\n")
            return types.SimpleNamespace(returncode=0)
        return real_run(args, *a, **k)
    monkeypatch.setattr(ab.subprocess, "run", fake_run)
    got = {}
    real = ab.cmd_run
    monkeypatch.setattr(ab, "cmd_run", lambda a: got.setdefault("a", a) and 0)
    out = tmp_path / "pub"
    ab.main(["run", "--set", "s.json", "--set-sha256", "f" * 64, "--mode", "stub", "--out", str(out), "--arm", "v1",
             "--product-turn-usd", "0.25", "--max-usd", "1.5", "--assume-committed", "0", "--budget-usd", "9", "--k", str(k)])
    monkeypatch.setattr(ab, "cmd_run", real)
    if turn_cap_read is not None:
        return got["a"], seen, out
    assert ab.cmd_run(got["a"]) == 0
    return json.load(open(out / "manifest.json", encoding="utf-8")), json.load(open(out / "results.json", encoding="utf-8")), out


def test_e2e_a_guard_stop_is_failed_a_product_finding_and_the_run_is_not_partial(tmp_path, monkeypatch):
    man, res, out = _e2e(tmp_path, monkeypatch)
    assert res[0]["status"] == "FAIL" and res[0]["product_finding"] is True and set(res[0]["dims"].values()) == {"fail"}
    assert man["cap_hits"]["guard_findings"] == ["x1"] and man["partial"] is False
    assert man["product_turn_usd"] == {"stated": 0.25, "read": 0.25, "code_default": 0.25}
    assert man["exposure"] == {"turns": 2, "product_turn_usd": 0.25, "usd": 0.5, "budget_usd": 9.0, "exceeds_budget": False}
    rep = (out / "report.md").read_text(encoding="utf-8")
    assert "runner-guard FAILED items 1: x1" in rep and "exposure: 2 turns x $0.25" in rep and "PARTIAL" not in rep


def test_e2e_the_exposure_counts_every_turn_k_times(tmp_path, monkeypatch):
    man, _res, _out = _e2e(tmp_path, monkeypatch, k=2, guard=False)
    assert man["exposure"]["turns"] == 4 and man["exposure"]["usd"] == 1.0 and man["partial"] is False
    assert man["cap_hits"]["guard_findings"] == []


def test_e2e_cmd_run_refuses_a_product_read_cap_other_than_the_stated_one_before_the_first_item(tmp_path, monkeypatch):
    # AUDIT-2 C8: the in-process read-back in cmd_run itself (budget.turn_cap_usd returns 0.50, --product-turn-usd 0.25)
    a, seen, out = _e2e(tmp_path, monkeypatch, turn_cap_read=0.50)
    with pytest.raises(ab.Refused, match="not the stated production value"):
        ab.cmd_run(a)
    m = seen["run_model"]                                                       # the run got as far as the Model ...
    assert seen["vitest"] == 0 and "built" not in seen                         # ... but no item ran and no app was served
    assert m.calls == 0 and m.spent == 0.0 and m.inflight == 0 and m.led is None   # nothing sent, nothing reserved
    assert not (out / "results.json").exists()


def test_run_exposure_counts_turns_times_k():
    items = [{"turns": [{}, {}]}, {"turns": [{}]}]
    assert ab.run_exposure(items, 2, 0.25, 9.0)["turns"] == 6 and ab.run_exposure(items, 1, 0.25)["usd"] == 0.75


def test_merge_never_keeps_a_sample_past_the_balanced_count():
    # k = 3: this arm ran all 3 samples of i1, but another arm only 2 -> the merge keeps samples 1..2 only (x/2)
    items = [{"id": "i1", "family": "f", "turns": [{}]}]
    man = {"spent_usd": 0.0, "arm": {"k": 1}, "partial": False}
    sub = [(1, "i1", man, [_sub_row("i1", "PASS", 1)]), (2, "i1", man, [_sub_row("i1", "PASS", 3)]),
           (3, "i1", man, [_sub_row("i1", "FAIL", 3)])]
    _m, rs = ab.merge_arm(sub, items, {"i1": 2}, 3, True)
    assert rs[0]["score"] == "2/2" and rs[0]["status"] == "PASS" and len(rs[0]["samples"]) == 2 and rs[0]["balanced_samples"] == "2/3"
