"""Runner batch 8n, the TWO-PLAN split (option (a): AUDIT-1's set then AUDIT-2's set, k = 2, margin 1.0), under both AUDITs'
conditions: a FIXED cap per plan ($4.50 each, the shared global --cap-usd = committed at launch + $9); each plan passes its
own launch gate, which ASSERTS the global ledger room re-read at that plan's launch covers its need; plan 2's cap never
depends on plan 1's spend; one order_seed / arms / flags / guard / basis for both; a PARTIAL plan 1 never skips plan 2 and
a skipped plan is REPORTED; the report shows each set and the pool (with each set's item count). Free: sub-runs faked."""
import json
import os
import sys

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "tools"))
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
import agent_bench as ab  # noqa: E402

SETS = {"p1.json": [{"id": f"a{n}", "family": "fa", "turns": [{}]} for n in range(3)],
        "p2.json": [{"id": f"b{n}", "family": "fb", "turns": [{}] * (1 + n % 2)} for n in range(3)]}
OBS = {"A": 0.041915, "B": 0.041915, "C": 0.055878}


def _plan(setname, seed=306336097, cap=4.50, cap_usd=14.0, extra=None):
    common = ["--set", setname, "--set-sha256", "0" * 64, "--mode", "stub", "--max-usd", "1.5", "--cap-usd", str(cap_usd)]
    arms = {n: {"argv": common + (extra or {}).get(n, []), "product_turn_usd": 0.25,
                "observed": {"usd": OBS[n], "source": n, **({"multi_round_measured": False} if n == "C" else {})}} for n in "ABC"}
    p = {"k": 2, "order_seed": seed, "arms": arms, "declared_ks": [2, 2]}
    if cap is not None:
        p["plan_cap_usd"] = cap
        p["declared_total_usd"] = round(2 * cap, 6)
    return p


def _kplans(k1=2, k2=3, ks=(2, 3), c1=4.50, c2=4.50, total=9.0):
    """EVAL9 S' (c): two plans with a per-plan k declaration."""
    p1, p2 = _plan("p1.json", cap=c1), _plan("p2.json", cap=c2)
    for p, k in ((p1, k1), (p2, k2)):
        p["k"], p["declared_ks"], p["declared_total_usd"] = k, list(ks), total
    return p1, p2


@pytest.fixture
def env(tmp_path, monkeypatch):
    """Stand-in sets, a fake ledger (committed grows with each faked sub-run's spend) and faked sub-runs."""
    monkeypatch.setattr(ab, "load_catalog", lambda *_a: {"production_kinds": []})
    monkeypatch.setattr(ab, "load_set", lambda path, *_a: ({"visibility": "public", "items": SETS[os.path.basename(path)]}, "0" * 64))
    st = {"committed": 5.0, "argv": [], "stop_at": None, "refuse_at": None, "spend": 0.01, "jump_after_plan1": 0.0}
    monkeypatch.setattr(ab, "ledger_committed_now", lambda ns0: st["committed"])
    import subprocess

    def fake_run(argv, *a, **k):
        argv = [str(x) for x in argv]
        st["argv"].append(argv)
        d = argv[argv.index("--out") + 1]
        iid = argv[argv.index("--ids") + 1]
        parts = os.path.normpath(d).split(os.sep)
        arm, s = parts[-3], int(parts[-2][1:])
        os.makedirs(d, exist_ok=True)
        partial = st["stop_at"] == (s, iid, arm)
        st["committed"] += st["spend"]
        man = {"spent_usd": st["spend"], "arm": {"k": 1, "planner": "v1", "model": "m", "mode": "stub"}, "partial": partial,
               "stopped": "budget: total cap" if partial else None, "cap_hits": {"guard_findings": []}, "notes": []}
        with open(os.path.join(d, "manifest.json"), "w", encoding="utf-8") as fh:
            json.dump(man, fh)
        row = {"id": iid, "family": "f", "status": "PASS", "dims": {x: "pass" for x in ab.DIMENSIONS}, "start_sha256": "s", "route": [],
               "measured": {"call_fps": [], "model_calls": 1, "usd": 0.01, "tokens": {"input": 0, "cache_read": 0, "cache_write": 0, "output": 0}},
               "product_cap_hits": []}
        with open(os.path.join(d, "results.json"), "w", encoding="utf-8") as fh:
            json.dump([row], fh)
        # the PRODUCTION shapes (AUDIT-2 M37): a ledger / total stop is rc 0 with manifest.partial (cmd_run returns 0 on a
        # partial run); a REFUSED sub-run is rc != 0
        return type("R", (), {"returncode": 2 if st["refuse_at"] == (s, iid, arm) else 0})()
    monkeypatch.setattr(subprocess, "run", fake_run)
    auth = tmp_path / "AUTH.md"
    auth.write_text("- gate-margin: 1.0\n", encoding="utf-8")
    st["margin"] = ["--gate-margin", "1.0", "--margin-override-auth", str(auth), "--margin-override-auth-sha256", ab.sha256_file(str(auth))]
    st["tmp"] = tmp_path
    return st


def _write(tmp_path, name, plan):
    p = tmp_path / name
    p.write_text(json.dumps(plan), encoding="utf-8")
    return str(p)


def _run_plans(st, p1, p2):
    t = st["tmp"]
    ab.main(["selftest"])
    return ab.main(["interleave-plans", _write(t, "P1.json", p1), _write(t, "P2.json", p2), "--out", str(t / "out"), *st["margin"]])


# ── the gate of a capped plan ──────────────────────────────────────────────────────────────────────────────────────
def _gate(plan, committed, items):
    ab.main(["selftest"])
    ns = ab.plan_runs(plan)
    rec = {"value": 1.0, "policy_min": 2.0, "override": {"auth_sha256": "a" * 64}}
    return ab.plan_gate(plan, ns, {"visibility": "public", "items": items}, "0" * 64, rec, committed=committed)


def test_each_15_item_plan_passes_its_own_gate_at_margin_1_and_records_the_split():
    items = [{"id": f"x{n}", "turns": [{}]} for n in range(15)]
    g = _gate(_plan("p1.json", cap_usd=14.7779), 5.7779, items)
    assert g["ok"] and g["need_usd"] == pytest.approx(4.19124) and g["remaining_usd"] == 4.50
    assert g["plan_cap_usd"] == 4.50 and g["global_cap_usd"] == 14.7779 and g["global_room_usd"] == pytest.approx(9.0)
    assert g["plan_margin_effective"] == pytest.approx(1.0737, abs=1e-4)                  # $4.50 vs $4.19
    assert any("per-plan effective margin 1.0737" in ln for ln in g["lines"])


def _bt_plan(cap):
    """The eval's arms with the declared basis_turns (C2, both AUDITs 12-10): A/B measured on 2-turn samples, C on 1-turn."""
    p = _plan("p1.json", cap=cap, cap_usd=14.7779)
    for name, bt in (("A", 2), ("B", 2), ("C", 1)):
        p["arms"][name]["observed"]["basis_turns"] = bt
    return p


def test_the_need_counts_basis_units_plan_1_and_plan_2_shapes():
    """C2: need = k x sum over items of ceil(item turns / basis_turns) x basis x margin, per config.
    Plan 1 (15 one-turn items): 30 x 0.041915 x 2 + 30 x 0.055878 = $4.19124.
    Plan 2 (15 items, 5 of them two-turn = 20 turns): A/B 30 units each (a 2-turn item is one 2-turn basis sample), C 40 units:
    30 x 0.041915 x 2 + 40 x 0.055878 = $4.75002, which a $4.50 cap does NOT cover and $4.80 does."""
    p1_items = [{"id": f"x{n}", "turns": [{}]} for n in range(15)]
    p2_items = [{"id": f"y{n}", "turns": [{}] * (2 if n < 5 else 1)} for n in range(15)]
    g1 = _gate(_bt_plan(4.20), 5.7779, p1_items)
    assert g1["ok"] and g1["need_usd"] == pytest.approx(4.19124)
    assert {n: c["need_units"] for n, c in g1["configs"].items()} == {"A": 30, "B": 30, "C": 30}
    assert g1["plan_margin_effective"] == pytest.approx(1.0021, abs=1e-4)
    g2 = _gate(_bt_plan(4.80), 5.7779, p2_items)
    assert g2["ok"] and g2["need_usd"] == pytest.approx(4.75002)
    assert {n: c["need_units"] for n, c in g2["configs"].items()} == {"A": 30, "B": 30, "C": 40}
    assert {n: c["basis_turns"] for n, c in g2["configs"].items()} == {"A": 2, "B": 2, "C": 1}
    assert g2["plan_margin_effective"] == pytest.approx(1.0105, abs=1e-4)
    g2b = _gate(_bt_plan(4.50), 5.7779, p2_items)                                        # the old $4.50 split
    assert not g2b["ok"] and any("unaffordable" in p and "4.7500" in p for p in g2b["problems"])


def test_the_pre_launch_gate_records_the_seeded_order_as_positions_and_turns():
    """AUDIT-1 (c), corrected: the gate record (written before any sub-run) carries the seeded run order as set positions and
    each position's turn count, never ids. With seed 306336097 a 15-item set runs in position order
    6,0,5,8,12,4,3,13,2,10,14,7,11,9,1 whatever the items are (the shuffle depends only on the count)."""
    items = [{"id": f"y{n}", "turns": [{}] * (2 if n in (0, 1, 2, 3, 4) else 1)} for n in range(15)]
    g = _gate(_bt_plan(4.80), 5.7779, items)
    assert g["item_order_positions"] == [6, 0, 5, 8, 12, 4, 3, 13, 2, 10, 14, 7, 11, 9, 1]
    assert g["item_turns_in_order"] == [1, 2, 1, 1, 1, 2, 2, 1, 2, 1, 1, 1, 1, 1, 2]
    other = [{"id": f"zz{n}", "turns": [{}]} for n in range(15)]
    assert _gate(_bt_plan(4.80), 5.7779, other)["item_order_positions"] == g["item_order_positions"]
    assert not any("y" in str(x) for x in g["item_order_positions"])                    # positions, never ids


def test_basis_turns_absent_is_one_turn_and_a_bad_value_is_refused():
    assert ab.observed_basis({"usd": 0.04, "source": "s"})["basis_turns"] == 1
    assert ab.observed_basis({"usd": 0.04, "source": "s", "basis_turns": 2})["basis_turns"] == 2
    for bad in (0, -1, 1.5, "2", True):
        with pytest.raises(ab.Refused, match="basis_turns"):
            ab.observed_basis({"usd": 0.04, "source": "s", "basis_turns": bad})
    # a 3-turn item on a 2-turn basis is 2 units (ceil), on a 1-turn basis 3
    arms = {"A": {"planner": "v1", "product_turn_usd": 0.25, "observed": {"usd": 0.1, "source": "s", "basis_turns": 2}},
            "C": {"planner": "v2", "product_turn_usd": 0.25, "observed": {"usd": 0.1, "source": "s", "basis_turns": 1, "multi_round_measured": True}}}
    g = ab.launch_gate(arms, 2, 6, 1.0, 9.0, 1.5, margin_override={"auth_sha256": "a" * 64}, item_turns=[3], k=2)
    assert g["configs"]["A"]["need_units"] == 4 and g["configs"]["C"]["need_units"] == 6


def test_the_gate_asserts_the_global_room_covers_the_plans_need():
    items = [{"id": f"x{n}", "turns": [{}]} for n in range(15)]
    g = _gate(_plan("p1.json", cap_usd=14.7779), 14.7779 - 4.0, items)                    # room $4.00 < need $4.19
    assert not g["ok"] and any("global ledger room $4.0000 < this plan's gate need $4.1912" in p for p in g["problems"])
    assert _gate(_plan("p1.json", cap_usd=14.7779), 14.7779 - 4.20, items)["ok"]         # room $4.20 >= $4.19


def test_the_plan_gate_refuses_an_arm_whose_flag_has_no_reader_at_its_product_root(monkeypatch):
    items = [{"id": f"x{n}", "turns": [{}]} for n in range(15)]
    assert _gate(_plan("p1.json", cap_usd=14.7779), 5.7779, items)["ok"]                # green with every flag read
    monkeypatch.setattr(ab, "check_flag_readers", lambda root, names: ["X: no reader"])
    g = _gate(_plan("p1.json", cap_usd=14.7779), 5.7779, items)
    assert not g["ok"] and any(p.startswith("flag with no reader at the product root: ") for p in g["problems"])


def test_the_plan_cap_is_validated():
    for bad in (0, -1, "4.5", True):
        with pytest.raises(ab.Refused, match="plan_cap_usd"):
            ab.plan_cap_of({"plan_cap_usd": bad})
    with pytest.raises(ab.Refused, match="disagree"):
        ab.plan_cap_of({"plan_cap_usd": 4.5, "remaining_usd": 9})
    assert ab.plan_cap_of({}) is None and ab.plan_cap_of({"plan_cap_usd": 4.5, "remaining_usd": 4.5}) == 4.5


# ── the family: one seed, arms, flags, guard, basis; fixed caps within the global room ────────────────────────────
def test_the_plans_must_share_everything_but_the_set():
    ab.plan_family_check([_plan("p1.json"), _plan("p2.json")])
    with pytest.raises(ab.Refused, match="order_seed"):
        ab.plan_family_check([_plan("p1.json"), _plan("p2.json", seed=1)])
    with pytest.raises(ab.Refused, match="arm C differs"):
        ab.plan_family_check([_plan("p1.json"), _plan("p2.json", extra={"C": ["--server-flag", "UCT_AGENT_V2_ASK_ENABLED=1"]})])
    with pytest.raises(ab.Refused, match="no fixed plan_cap_usd"):
        ab.plan_family_check([_plan("p1.json"), _plan("p2.json", cap=None)])


def test_plan_2_with_an_extra_a_missing_or_reordered_arm_is_refused_never_a_key_error():
    """AUDIT-2 M22: the arms comparison is what refuses these; without it a missing arm is a KeyError and the others pass."""
    def arms(p, names):
        p["arms"] = {n: p["arms"][n] if n in p["arms"] else dict(p["arms"]["A"]) for n in names}
        return p
    for names in (["A", "B", "C", "D"], ["A", "B"], ["C", "B", "A"], ["A", "C", "B"]):
        with pytest.raises(ab.Refused, match="arms differ"):
            ab.plan_family_check([_plan("p1.json"), arms(_plan("p2.json"), names)])


def test_plans_run_exactly_their_declared_k_and_the_declared_total():
    """EVAL9 S' (c): REPLACES AUDIT-2 M25 (one k for every plan). Each plan runs the k DECLARED for its position, the caps sum
    to the declared total, and inside a plan every arm has the plan's k."""
    ab.plan_family_check(list(_kplans()))                                                # p1 k 2, p2 k 3, declared [2, 3], $9
    with pytest.raises(ab.Refused, match="runs k 1 but its declared k is 3"):            # run k != declared k (AUDIT-2 M25, kept)
        ab.plan_family_check(list(_kplans(k2=1)))
    with pytest.raises(ab.Refused, match="plan 1 runs k 3 but its declared k is 2"):     # the k swapped between the plans
        ab.plan_family_check(list(_kplans(k1=3, k2=2)))
    with pytest.raises(ab.Refused, match="not the declared total"):                      # caps 4.50 + 4.50 vs a declared 8.00
        ab.plan_family_check(list(_kplans(total=8.0)))
    p1, p2 = _kplans()
    p2["arms"]["C"]["k"] = 2                                                             # one arm with its own k inside plan 2
    with pytest.raises(ab.Refused, match="plan 2 arm C has k 2, not its plan's k 3"):
        ab.plan_family_check([p1, p2])
    for drop in ("declared_ks", "declared_total_usd"):                                   # an undeclared k is never accepted
        p1, p2 = _kplans()
        del p1[drop], p2[drop]
        with pytest.raises(ab.Refused, match="no k declaration"):
            ab.plan_family_check([p1, p2])
    p1, p2 = _kplans()
    p2["declared_ks"] = [2, 2]
    with pytest.raises(ab.Refused, match="k declaration differs"):
        ab.plan_family_check([p1, p2])


def test_the_schedule_is_pass_major_and_a_stop_mid_pass_3_leaves_passes_1_and_2_complete_and_balanced(env):
    """EVAL9 S' (c): every item's sample 1 (all arms) before any sample 2, all sample 2 before any sample 3. A stub ledger stop
    in the middle of pass 3 costs only third samples: every item keeps 2 balanced samples in every arm."""
    plan = _plan("p1.json")
    plan["k"] = 3
    order = ab.item_order(SETS["p1.json"], 306336097)
    env["stop_at"] = (3, order[1], "C")
    t = env["tmp"] / "pm"
    t.mkdir()
    rc = ab.main(["interleave", _write(t, "P.json", plan), "--out", str(t / "out"), *env["margin"]])
    assert rc == 1
    samples = [int(os.path.normpath(a[a.index("--out") + 1]).split(os.sep)[-2][1:]) for a in env["argv"]]
    assert samples == sorted(samples) and samples.count(1) == samples.count(2) == len(order) * 3
    for arm in "ABC":
        man = json.loads((t / "out" / arm / "manifest.json").read_text(encoding="utf-8"))
        bal = man["interleaved"]["balanced_samples"]
        assert bal == {order[0]: 3, order[1]: 2, order[2]: 2}                            # passes 1-2 whole; pass 3 only item 1
    c_run = json.loads((t / "out" / "C" / "manifest.json").read_text(encoding="utf-8"))["interleaved"]["samples_run"]
    a_run = json.loads((t / "out" / "A" / "manifest.json").read_text(encoding="utf-8"))["interleaved"]["samples_run"]
    assert a_run[order[1]] == 3 and c_run[order[1]] == 2                                 # A's 3rd sample of the stopped item RAN (C's stopped) ...
    rows = {r["id"]: r for r in json.loads((t / "out" / "A" / "results.json").read_text(encoding="utf-8"))}
    assert rows[order[1]]["balanced_samples"] == "2/3"                                   # ... but is scored on 2 balanced samples


def test_per_plan_report_gives_samples_scored_and_whether_the_last_pass_completed_and_pools_per_item(env):
    """EVAL9 S' (c): per plan and arm, samples SCORED and whether its last pass completed; an unbalanced remainder is reported,
    never scored; the pool counts each ITEM once (never each sample)."""
    p1, p2 = _kplans()
    order2 = ab.item_order(SETS["p2.json"], 306336097)
    env["stop_at"] = (3, order2[1], "B")                                                 # plan 2 stops in its 3rd pass
    rc = _run_plans(env, p1, p2)
    assert rc == 1
    comb = json.loads((env["tmp"] / "out" / "combined.json").read_text(encoding="utf-8"))
    c1, c2 = comb["plans"][0]["configs"], comb["plans"][1]["configs"]
    assert comb["plans"][0]["k"] == 2 and comb["plans"][1]["k"] == 3
    assert all(c["samples_scored"] == 6 and c["last_pass_complete"] for c in c1.values())
    assert all(c["samples_scored"] == 3 + 2 + 2 and not c["last_pass_complete"] for c in c2.values())
    assert [c2[x]["unbalanced_remainder"] for x in "ABC"] == [1, 0, 0]                  # A ran the stopped item's 3rd sample, B stopped
    assert comb["pooled"]["A"]["items_ran"] == 6 and comb["pooled"]["A"]["from_plans"] == {"1": 3, "2": 3}   # per ITEM
    md = (env["tmp"] / "out" / "combined.md").read_text(encoding="utf-8")
    assert "- A: k 3; samples scored 7; pass 3 complete for every item: NO; unbalanced remainder (reported, not scored) 1" in md
    assert "## pooled (per ITEM: each item counts once, scored over its balanced samples; never per sample)" in md


def test_the_fixed_caps_must_fit_the_global_room_at_launch(env):
    env["committed"] = 5.5                                                                # room 14 - 5.5 = 8.5 < 9
    assert _run_plans(env, _plan("p1.json"), _plan("p2.json")) == 2                      # REFUSED before anything ran
    assert env["argv"] == []


# ── the run: caps per plan, plan 2 after a partial plan 1, a skip reported, per set + pooled ──────────────────────
@pytest.mark.parametrize("spend", [0.1, 0.05])
def test_each_sub_run_gets_its_plans_own_fixed_cap_never_plan_1s_spend(env, spend):
    env["spend"] = spend
    assert _run_plans(env, _plan("p1.json"), _plan("p2.json")) == 0
    cap_of = lambda a: float(a[a.index("--cap-usd", a.index("--cap-usd") + 1) + 1])  # noqa: E731  (the driver's, after the plan's)
    caps1 = {round(cap_of(a), 6) for a in env["argv"][:18]}
    caps2 = {round(cap_of(a), 6) for a in env["argv"][18:]}
    after1 = 5.0 + 18 * spend                                                             # committed at plan 2's launch
    assert caps1 == {9.5}                                                                 # 5.0 at plan 1's launch + 4.50
    assert caps2 == {round(after1 + 4.50, 6)}                                             # plan 2's OWN allowance: 4.50, whatever plan 1 spent
    assert len(env["argv"]) == 36


def test_foreign_spend_between_the_plans_caps_plan_2_at_the_global_cap_not_its_launch_plus_4_50(env, monkeypatch):
    """AUDIT-2 M19: spend lands between plan 1 and plan 2 (committed rises; the global room still covers plan 2's need but is
    below $4.50): plan 2's sub-run --cap-usd is the GLOBAL cap, never committed-at-launch + 4.50."""
    real = ab.cmd_interleave
    calls = []

    def spy(a):
        calls.append(a.plan)
        if len(calls) == 2:
            env["committed"] = 14.0 - 3.0                                                 # foreign spend: room $3.00 (>= need, < 4.50)
        return real(a)
    monkeypatch.setattr(ab, "cmd_interleave", spy)
    assert _run_plans(env, _plan("p1.json"), _plan("p2.json")) == 0
    cap_of = lambda a: float(a[a.index("--cap-usd", a.index("--cap-usd") + 1) + 1])  # noqa: E731
    assert {round(cap_of(a), 6) for a in env["argv"][:18]} == {9.5}
    assert {round(cap_of(a), 6) for a in env["argv"][18:]} == {14.0}                      # the global cap (not 11.0 + 4.50 = 15.5)
    assert len(env["argv"]) == 36
    g2 = json.loads((env["tmp"] / "out" / "plan2" / "interleave.json").read_text(encoding="utf-8"))
    assert g2["sub_run_cap_usd"] == 14.0


def test_a_ledger_stop_in_the_production_shape_ends_the_plan_and_a_refused_sub_run_too(env):
    """AUDIT-2 M37: a ledger / total stop arrives as rc 0 + manifest.partial (classified ledger_stop) and ENDS the schedule;
    a refused sub-run (rc != 0) ends it too, as its own kind."""
    order1 = ab.item_order(SETS["p1.json"], 306336097)
    for key, kind in (("stop_at", "ledger_stop"), ("refuse_at", "refused")):
        env["argv"].clear()
        env["stop_at"] = env["refuse_at"] = None
        env[key] = (1, order1[1], "B")
        t = env["tmp"] / kind
        t.mkdir()
        rc = ab.main(["interleave", _write(t, "P.json", _plan("p1.json")), "--out", str(t / "out"), *env["margin"]])
        assert rc == 1
        il = json.loads((t / "out" / "interleave.json").read_text(encoding="utf-8"))
        assert il["stop"] == {"sample": 1, "item_index": int(order1[1][1:]), "arm": "B", "kind": kind}
        assert len(env["argv"]) == 5 and il["partial"] is True                            # A,B,C of item 1, then A,B of item 2
        assert il["schedule"][-1]["kind"] == kind


def test_plan_2_runs_after_a_partial_plan_1_and_the_report_shows_each_set_and_the_pool(env):
    order1 = ab.item_order(SETS["p1.json"], 306336097)
    env["stop_at"] = (1, order1[1], "C")                                                 # plan 1 stops mid-item in C
    rc = _run_plans(env, _plan("p1.json"), _plan("p2.json"))
    assert rc == 1
    comb = json.loads((env["tmp"] / "out" / "combined.json").read_text(encoding="utf-8"))
    p1, p2 = comb["plans"]
    assert p1["status"] == "partial" and p2["status"] == "complete"                      # plan 2 still ran, whole
    assert all(c["items_ran"] == 1 for c in p1["configs"].values()) and p1["equal_item_sets"]
    assert all(c["items_ran"] == 3 for c in p2["configs"].values())
    assert comb["pooled"]["A"] == {"items_ran": 4, "pass": 4, "fail": 0, "from_plans": {"1": 1, "2": 3}}
    md = (env["tmp"] / "out" / "combined.md").read_text(encoding="utf-8")
    assert "## plan 1: PARTIAL" in md and "**PARTIAL**" in md and "## plan 2: COMPLETE" in md
    assert "- A: items 4 = plan 1 1 + plan 2 3" in md
    for n in (1, 2):                                                                      # one seed, recorded per plan
        assert json.loads((env["tmp"] / "out" / f"plan{n}" / "interleave.json").read_text(encoding="utf-8"))["order_seed"] == 306336097


def test_a_plan_whose_gate_refuses_is_skipped_and_reported_never_silent(env, monkeypatch):
    real = ab.cmd_interleave
    calls = []

    def spy(a):
        calls.append(a.plan)
        if len(calls) == 2:
            env["committed"] = 14.0 - 0.5                                                 # the global room left for plan 2: $0.50
        return real(a)
    monkeypatch.setattr(ab, "cmd_interleave", spy)
    rc = _run_plans(env, _plan("p1.json"), _plan("p2.json"))
    assert rc == 1 and len(calls) == 2                                                    # plan 2 was ATTEMPTED
    comb = json.loads((env["tmp"] / "out" / "combined.json").read_text(encoding="utf-8"))
    assert comb["plans"][1]["status"] == "skipped" and "global ledger room" in comb["plans"][1]["why"]
    md = (env["tmp"] / "out" / "combined.md").read_text(encoding="utf-8")
    assert "**SKIPPED PLANS (reported, never silent): plan 2:" in md
    assert not any("p2.json" in a for argv in env["argv"] for a in argv)                  # nothing of plan 2 ran


# ── batch 8n (12-10, option (1)): C restricted to the items v2 PLANNED, the SAME item set dropped from every config ──────
def _arms_for_view(c_routes, sealed=False):
    """A/B/C over items x0..x3; C's route per item: True = every turn a v2 plan, False = a fast path took a turn."""
    def rows(arm, st):
        out = []
        for n, planned in enumerate(c_routes):
            r = {"id": f"x{n}", "status": st[n]}
            if arm == "C":
                r["route"] = [{"path": "model" if planned else "fast", "model_calls": 1 if planned else 0}]
                r["measured"] = {"call_planner": [{"planner_call": "v2"}] if planned else []}
            out.append(r)
        return out
    vis = "sealed" if sealed else "public"
    return {"A": ({"arm": {"planner": "v1"}, "visibility": vis}, rows("A", ["PASS", "FAIL", "PASS", "NOT_RUN"])),
            "B": ({"arm": {"planner": "v1"}, "visibility": vis}, rows("B", ["PASS", "PASS", "FAIL", "PASS"])),
            "C": ({"arm": {"planner": "v2"}, "visibility": vis}, rows("C", ["FAIL", "PASS", "PASS", "PASS"]))}


def test_c_restricted_to_v2_planned_items_drops_the_same_items_from_every_config():
    v = ab.v2_planned_view(_arms_for_view([True, False, True, True]), sealed=False)
    # x3 is NOT_RUN in A (not completed by all three); x1: a fast path took C's turn -> dropped from A, B and C alike
    assert v["items_completed"] == 3 and v["items"] == 2 and v["dropped"] == 1 and v["dropped_ids"] == ["x1"]
    assert v["configs"] == {"A": {"items": 2, "pass": 2, "fail": 0}, "B": {"items": 2, "pass": 1, "fail": 1},
                            "C": {"items": 2, "pass": 1, "fail": 1}}
    assert len({c["items"] for c in v["configs"].values()}) == 1                         # one item set for all three


def test_the_v2_planned_view_is_counts_only_for_a_sealed_set_and_absent_without_a_v2_arm():
    v = ab.v2_planned_view(_arms_for_view([True, False, True, True], sealed=True), sealed=True)
    assert "dropped_ids" not in v and v["dropped"] == 1
    arms = _arms_for_view([True, True, True, True])
    arms.pop("C")
    assert ab.v2_planned_view(arms, sealed=False) is None


def test_the_combined_report_gives_the_v2_planned_restriction_per_plan_and_pooled():
    comb = ab.combine_plans([{"plan": 1, "status": "complete", "arms": _arms_for_view([True, False, True, True])},
                             {"plan": 2, "status": "complete", "arms": _arms_for_view([False, False, True, True])}], sealed=False)
    assert comb["plans"][0]["v2_planned"]["dropped"] == 1 and comb["plans"][1]["v2_planned"]["dropped"] == 2
    assert comb["pooled"]["C"]["v2_planned"] == {"items": 3, "pass": 2, "fail": 1, "dropped": 3}
    md = "\n".join(ab.combined_lines(comb))
    assert "restricted to the items C (v2) PLANNED: 2 of 3 completed (dropped from EVERY config: 1" in md
    assert "restricted to v2-planned items: items 3 (dropped 3)" in md
