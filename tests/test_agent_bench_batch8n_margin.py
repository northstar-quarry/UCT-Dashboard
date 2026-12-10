"""Runner batch 8n, the margin override (owner 12-10, option (a): 30 items at a 1x margin) under the joint AUDIT conditions.

1. the margin is REQUIRED (--gate-margin, no CLI default), recorded in the gate file, the manifest and the report; the
   policy default stays 2.0; below 2.0 only with the AUTH (a `gate-margin: X` line in the sha-pinned AUTH); floor 1.0.
2. guard, per-turn cap, ledger stop and per-call reservation are unchanged by the margin (it only feeds the launch gate).
3. a stop falls only between whole (sample, item, arm) sub-runs; a partially run item is NOT_RUN in all arms; every config
   finishes the same item set.
4. the item order is a seeded shuffle (plan "order_seed", pinned by the AUTH), never by set position or length.
5. PARTIAL: which items ran per config, counts per family; the comparison pairs only items every config completed.
Free: no key, no model call (stub sub-runs are faked)."""
import json
import os
import sys

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "tools"))
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
import agent_bench as ab  # noqa: E402


def _arms(ptu=0.25, a_obs=0.041915, c_obs=0.055878):
    return {"A": {"planner": "v1", "product_turn_usd": ptu, "observed": {"usd": a_obs, "source": "A"}},
            "B": {"planner": "v1", "product_turn_usd": ptu, "observed": {"usd": a_obs, "source": "B"}},
            "C": {"planner": "v2", "product_turn_usd": ptu, "observed": {"usd": c_obs, "source": "C"}}}


def _auth(tmp_path, text="## AUTH\n- gate-margin: 1.0\n"):
    p = tmp_path / "AUTH.md"
    p.write_text(text, encoding="utf-8")
    return str(p), ab.sha256_file(str(p))


# ── 1. the margin: required, policy 2.0, AUTH below it, floor 1.0 ─────────────────────────────────────────────────
def test_the_margin_is_required_and_never_defaulted():
    with pytest.raises(ab.Refused, match="--gate-margin is required"):
        ab.resolve_gate_margin(None)
    assert ab.MIN_MARGIN == 2.0 and ab.MARGIN_FLOOR == 1.0
    assert ab.resolve_gate_margin(2.0) == {"value": 2.0, "policy_min": 2.0, "override": None}
    assert ab.resolve_gate_margin(3)["override"] is None


def test_launch_gate_cli_refuses_without_a_margin_and_a_plan_may_not_carry_one(tmp_path, monkeypatch, capsys):
    p = _plan_file(tmp_path, monkeypatch)
    assert ab.main(["launch-gate", str(p)]) == 2
    assert "--gate-margin is required" in capsys.readouterr().out
    plan = json.loads(p.read_text(encoding="utf-8"))
    plan["margin"] = 2
    p.write_text(json.dumps(plan), encoding="utf-8")
    with pytest.raises(ab.Refused, match="margin.*retired"):
        ab.load_plan(str(p))


@pytest.mark.parametrize("m", [1.0, 1.5, 1.99])
def test_below_two_without_the_auth_is_refused(m):
    with pytest.raises(ab.Refused, match="needs --margin-override-auth"):
        ab.resolve_gate_margin(m)
    g = ab.launch_gate(_arms(), 30, 30, m, 9.0, 1.5)                             # the gate itself, without the AUTH record
    assert not g["ok"] and any("without the AUTH override" in p for p in g["problems"])


def test_below_two_with_the_auth_stating_it_is_accepted_and_recorded(tmp_path):
    path, sha = _auth(tmp_path)
    rec = ab.resolve_gate_margin(1.0, path, sha)
    assert rec == {"value": 1.0, "policy_min": 2.0, "override": {"auth_sha256": sha, "auth_line": "gate-margin: 1.0"}}
    g = ab.launch_gate(_arms(), 60, 60, 1.0, 9.0, 1.5, margin_override=rec["override"])
    assert g["ok"] and g["need_usd"] == pytest.approx(8.38248) and g["margin"] == 1.0
    assert g["margin_override"]["auth_sha256"] == sha and g["margin_policy_min"] == 2.0
    assert any(ln.startswith("MARGIN BELOW POLICY: margin 1 < 2, stated by the AUTH sha256 " + sha) for ln in g["lines"])


def test_the_auth_override_needs_the_pinned_file_and_exactly_its_stated_value(tmp_path):
    path, sha = _auth(tmp_path)
    with pytest.raises(ab.Refused, match="sha256 is not the pinned one"):
        ab.resolve_gate_margin(1.0, path, "f" * 64)
    with pytest.raises(ab.Refused, match="states gate-margin 1.0, not --gate-margin 1.5"):
        ab.resolve_gate_margin(1.5, path, sha)
    p2, s2 = _auth(tmp_path, "## AUTH\nmargin one\n")
    with pytest.raises(ab.Refused, match="exactly one `gate-margin: X` line .found 0"):
        ab.resolve_gate_margin(1.0, p2, s2)
    p3, s3 = _auth(tmp_path, "gate-margin: 1.0\ngate-margin: 1.0\n")
    with pytest.raises(ab.Refused, match="found 2"):
        ab.resolve_gate_margin(1.0, p3, s3)
    with pytest.raises(ab.Refused, match="only for a margin below 2"):
        ab.resolve_gate_margin(2.0, path, sha)


def test_the_floor_is_one_even_with_the_auth(tmp_path):
    path, sha = _auth(tmp_path, "gate-margin: 0.9\n")
    with pytest.raises(ab.Refused, match="< the floor 1"):
        ab.resolve_gate_margin(0.9, path, sha)
    g = ab.launch_gate(_arms(), 1, 1, 0.9, 9.0, 1.5, margin_override={"auth_sha256": sha})
    assert not g["ok"] and any("< the floor 1" in p for p in g["problems"])


def test_a_live_run_refuses_a_gate_record_whose_margin_is_not_an_auth_margin(tmp_path):
    def gate(**over):
        g = {"ok": True, "problems": [], "set_sha256": "0" * 64, "guard_usd": 1.5, "configs": {"A": {"product_turn_usd": 0.25}}, **over}
        p = tmp_path / "g.json"
        p.write_text(json.dumps(g), encoding="utf-8")
        return str(p), ab.sha256_file(str(p))
    for over in ({}, {"margin": 1.0}, {"margin": 0.5, "margin_override": {"auth_sha256": "a" * 64}}):
        p, sha = gate(**over)
        with pytest.raises(ab.Refused, match="not a recorded AUTH margin"):
            ab.check_launch_gate_file(p, sha, "0" * 64, 1.5, 0.25)
    p, sha = gate(margin=1.0, margin_override={"auth_sha256": "a" * 64})
    assert ab.check_launch_gate_file(p, sha, "0" * 64, 1.5, 0.25)["margin"] == 1.0
    p, sha = gate(margin=2.0)
    assert ab.check_launch_gate_file(p, sha, "0" * 64, 1.5, 0.25)["ok"]


def test_the_gate_file_records_the_margin_its_auth_and_the_seed(tmp_path, monkeypatch):
    p = _plan_file(tmp_path, monkeypatch)
    path, sha = _auth(tmp_path)
    out = tmp_path / "gate.json"
    assert ab.main(["launch-gate", str(p), "--write", str(out), "--gate-margin", "1", "--margin-override-auth", path,
                    "--margin-override-auth-sha256", sha]) == 0
    g = json.loads(out.read_text(encoding="utf-8"))
    assert g["ok"] and g["margin"] == 1.0 and g["margin_override"]["auth_sha256"] == sha and g["order_seed"] == 2
    assert g["margin_record"]["override"]["auth_line"] == "gate-margin: 1.0"
    assert ab.main(["launch-gate", str(p), "--gate-margin", "1"]) == 2               # the same plan without the AUTH


def test_the_report_states_a_margin_below_policy():
    txt = "\n".join(ab.cap_policy_lines({"launch_gate_margin": {"value": 1.0, "override": {"auth_sha256": "a" * 64}}}))
    assert "launch-gate margin 1 (policy 2); BELOW POLICY, stated by the AUTH sha256 " + "a" * 64 in txt
    txt = "\n".join(ab.cap_policy_lines({"launch_gate": {"margin": 2.0, "margin_override_auth_sha256": None}}))
    assert "launch-gate margin 2 (policy 2)" in txt and "BELOW" not in txt


# ── 2. the guard and the per-turn cap are independent of the margin ─────────────────────────────────────────────
def test_the_guard_floor_and_the_cap_checks_do_not_move_with_the_margin():
    ov = {"auth_sha256": "a" * 64}
    g1 = ab.launch_gate(_arms(c_obs=0.1), 1, 1, 1.0, 9.0, 1.5, margin_override=ov)
    g2 = ab.launch_gate(_arms(c_obs=0.1), 1, 1, 2.0, 9.0, 1.5)
    assert {c: v["guard_floor_usd"] for c, v in g1["configs"].items()} == {c: v["guard_floor_usd"] for c, v in g2["configs"].items()}
    assert g1["configs"]["C"]["guard_floor_usd"] == 2.0                          # 20 x 0.1, whatever the margin
    assert any("C: guard" in p for p in g1["problems"]) and any("C: guard" in p for p in g2["problems"])
    assert not ab.launch_gate(_arms(), 1, 1, 1.0, 9.0, 1.49, margin_override=ov)["ok"]     # below the $1.50 floor
    g = ab.launch_gate(_arms(ptu=1.5), 1, 1, 1.0, 9.0, 1.5, margin_override=ov)            # guard <= the per-turn cap
    assert not g["ok"] and any("<= its UCT_AGENT_TURN_USD" in p for p in g["problems"])


def test_the_sub_runs_get_the_same_guard_and_cap_at_any_margin(tmp_path, monkeypatch):
    path, sha = _auth(tmp_path)
    argv1 = _interleave(tmp_path / "m1", monkeypatch, ["--gate-margin", "1", "--margin-override-auth", path,
                                                        "--margin-override-auth-sha256", sha])["argv"]
    argv2 = _interleave(tmp_path / "m2", monkeypatch, ["--gate-margin", "2"])["argv"]
    strip = lambda av: [x for x in av if not str(x).startswith(str(tmp_path))]  # noqa: E731
    assert [strip(a) for a in argv1] == [strip(a) for a in argv2]
    for av in argv1:
        assert av[av.index("--max-usd") + 1] == "1.5" and av[av.index("--product-turn-usd") + 1] == "0.25"
        assert not any(str(x).startswith("--") and "margin" in str(x) for x in av)   # the margin never reaches a sub-run


# ── 3./5. a stop between whole item units; equal item sets; PARTIAL per config; the comparison ───────────────────
ITEMS = [{"id": f"i{n}", "family": f"fam{n % 2}", "turns": [{}] * (n + 1)} for n in range(4)]


def _row(rid, s):
    return {"id": rid, "family": "f", "status": "PASS", "dims": {d: "pass" for d in ab.DIMENSIONS},
            "measured": {"call_fps": [], "model_calls": 1, "usd": 0.01, "tokens": {"input": 0, "cache_read": 0, "cache_write": 0, "output": 0}},
            "start_sha256": "s", "route": [], "product_cap_hits": []}


def test_at_every_stop_point_every_config_finishes_the_same_whole_items():
    arms = ["A", "B", "C"]
    order = ab.item_order(ITEMS, 2)
    sched = ab.interleave_schedule(arms, order, 2)
    man = {"spent_usd": 0.0, "arm": {"k": 1}, "partial": False}
    for stop in range(len(sched) + 1):
        done: dict = {}
        for s, iid, arm in sched[:stop]:                                         # sub-runs before the stop, whole
            done[(arm, iid)] = done.get((arm, iid), 0) + 1
        m_of = ab.balanced_samples(done, arms, order)
        sets = {}
        for arm in arms:
            sub = [(s, iid, man, [_row(iid, s)]) for s, iid, a_ in sched[:stop] if a_ == arm]
            if not sub:
                sets[arm] = frozenset()
                continue
            m, rs = ab.merge_arm(sub, ITEMS, m_of, 2, stop < len(sched))
            sets[arm] = frozenset(r["id"] for r in rs if r["status"] != "NOT_RUN")
            assert m["item_sets"]["ran"]["count"] == len(sets[arm])
        assert sets["A"] == sets["B"] == sets["C"], stop                         # equal at EVERY stop point
        partly = {iid for iid in order if 0 < sum(done.get((a_, iid), 0) for a_ in arms) and m_of[iid] == 0}
        assert not (partly & sets["A"])                                          # a partly run item is NOT_RUN everywhere


def test_a_ledger_stop_inside_an_items_sub_run_drops_that_item_in_every_arm(tmp_path, monkeypatch):
    order = ab.item_order(ITEMS, 2)
    victim = order[1]                                                            # C's sub-run of the 2nd item stops mid-item
    got = _interleave(tmp_path / "o", monkeypatch, ["--gate-margin", "2"], stop_at=(1, victim, "C"))
    assert got["rc"] == 1
    out = tmp_path / "o"
    res = {arm: {r["id"]: r for r in json.loads((out / arm / "results.json").read_text(encoding="utf-8"))} for arm in "ABC"}
    for arm in "ABC":
        assert res[arm][victim]["status"] == "NOT_RUN"                           # A and B ran it whole, C did not: dropped
        assert res[arm][order[0]]["status"] != "NOT_RUN"
        man = json.loads((out / arm / "manifest.json").read_text(encoding="utf-8"))
        assert man["partial"] is True and man["order_seed"] == 2 and man["launch_gate_margin"]["value"] == 2.0
        assert man["item_sets"]["ran"]["items"] == [order[0]] and man["item_sets"]["not_run"]["count"] == 3
        fam = {it["id"]: it["family"] for it in ITEMS}
        assert man["item_sets"]["ran"]["families"] == {fam[order[0]]: 1}
        assert sum(man["item_sets"]["not_run"]["families"].values()) == 3
        rep = (out / arm / "report.md").read_text(encoding="utf-8")
        assert "**PARTIAL" in rep and "items ran in this config: 1 (" + order[0] + ")" in rep and "per family" in rep
        assert "a comparison pairs only the items every config completed" in rep
    summ = json.loads((out / "interleave.json").read_text(encoding="utf-8"))
    assert summ["order_seed"] == 2 and summ["item_order"] == [int(i[1:]) for i in order]
    assert order[0] != "i0" and [e["item_index"] for e in summ["schedule"][:3]] == [int(order[0][1:])] * 3   # the seeded order ran
    c = ab.compare_items(list(res["A"].values()), list(res["C"].values()), cross_arm=True)
    assert c["items"][order[0]]["status"] == "PAIRED"
    assert all(c["items"][i]["status"] == "INCONCLUSIVE" for i in order[1:])     # never paired against a half-run arm


# ── 4. the seeded order ──────────────────────────────────────────────────────────────────────────────────────────
def test_the_item_order_is_seeded_deterministic_and_not_by_set_or_length():
    items = [{"id": f"x{n}", "turns": [{}] * (n + 1)} for n in range(12)]      # set order == ascending turn count
    o = ab.item_order(items, 11)
    assert o == ab.item_order(items, 11) and sorted(o) == sorted(it["id"] for it in items)
    assert o != [it["id"] for it in items]                                       # not the set order (= length order here)
    assert o != [it["id"] for it in sorted(items, key=lambda it: -len(it["turns"]))]
    assert ab.item_order(items, 12) != o                                         # the seed decides


def test_the_seed_is_required_in_the_plan_and_must_be_an_int(tmp_path):
    for seed in (None, "7", 1.5, -1, True):
        plan = {"k": 2, "remaining_usd": 9, "arms": {"A": {"argv": []}, "C": {"argv": []}}}
        if seed is not None:
            plan["order_seed"] = seed
        p = tmp_path / "p.json"
        p.write_text(json.dumps(plan), encoding="utf-8")
        with pytest.raises(ab.Refused, match="order_seed"):
            ab.load_plan(str(p))


# ── helpers ──────────────────────────────────────────────────────────────────────────────────────────────────────
def _plan_file(tmp_path, monkeypatch, mode="live"):
    monkeypatch.setattr(ab, "load_catalog", lambda *_a: {"production_kinds": []})
    monkeypatch.setattr(ab, "load_set", lambda *_a: ({"visibility": "public", "items": ITEMS}, "0" * 64))
    common = ["--set", "s.json", "--set-sha256", "0" * 64, "--mode", mode, "--max-usd", "1.5"]
    plan = {"k": 2, "order_seed": 2, "remaining_usd": 9.0,
            "arms": {n: {"argv": common + (["--arm", "v2"] if n == "C" else []), "product_turn_usd": 0.25,
                         "observed": {"usd": 0.041915 if n != "C" else 0.055878, "source": n}} for n in "ABC"}}
    tmp_path.mkdir(parents=True, exist_ok=True)
    p = tmp_path / "plan.json"
    p.write_text(json.dumps(plan), encoding="utf-8")
    return p


def _interleave(tmp_path, monkeypatch, margin_args, stop_at=None):
    """A STUB plan with an observed basis (so the gate is computed), sub-runs faked: each writes a whole item's
    manifest + results; `stop_at` = (sample, item, arm) whose sub-run ends in a ledger stop (partial)."""
    p = _plan_file(tmp_path, monkeypatch, mode="stub")
    import subprocess
    seen = []

    def fake_run(argv, *a, **k):
        seen.append([str(x) for x in argv])
        d = argv[argv.index("--out") + 1]
        iid = argv[argv.index("--ids") + 1]
        rel = os.path.relpath(d, str(tmp_path / "out")).split(os.sep)
        arm, s = rel[0], int(rel[1][1:])
        os.makedirs(d, exist_ok=True)
        partial = stop_at == (s, iid, arm)
        man = {"spent_usd": 0.01, "arm": {"k": 1, "planner": "v1", "model": "m", "mode": "stub"}, "partial": partial,
               "stopped": "budget: total cap" if partial else None, "cap_hits": {"guard_findings": []}, "notes": []}
        with open(os.path.join(d, "manifest.json"), "w", encoding="utf-8") as fh:
            json.dump(man, fh)
        with open(os.path.join(d, "results.json"), "w", encoding="utf-8") as fh:
            json.dump([_row(iid, s)], fh)
        return type("R", (), {"returncode": 1 if partial else 0})()
    monkeypatch.setattr(subprocess, "run", fake_run)
    rc = ab.main(["interleave", str(p), "--out", str(tmp_path / "out"), *margin_args])
    if stop_at is None:
        assert rc == 0
    # the results live under out/: expose them at tmp_path/<arm> for the caller
    for arm in "ABC":
        src = tmp_path / "out" / arm
        if src.is_dir():
            for f in ("manifest.json", "results.json", "report.md"):
                if (src / f).exists():
                    (tmp_path / arm).mkdir(exist_ok=True)
                    (tmp_path / arm / f).write_bytes((src / f).read_bytes())
    if (tmp_path / "out" / "interleave.json").exists():
        (tmp_path / "interleave.json").write_bytes((tmp_path / "out" / "interleave.json").read_bytes())
    return {"rc": rc, "argv": seen}
