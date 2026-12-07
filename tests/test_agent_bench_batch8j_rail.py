"""Runner batch 8j (2): S5 for the BROWSER RAILS (measured.rail_signals, per panel turn; counts and booleans only).

A rail clarify is a recorded outcome of a `clarify-*` kind; its matched-target count is the number of distinct choice refs
the outcome offered, read only where the raw turn carries `choices`, else null. Planted turns with their twins, a
codes-only check, and an end-to-end stub cmd_run pin. No sealed set, model, key or ledger row.
"""
import json
import os
import types

import pytest

from tools import agent_bench as ab

SECRET = "PLANTED-LABEL-NEVER-KEPT"


def _codes_only(rows):
    for d in rows:
        assert set(d) == {"rail_clarified", "rail_matched_targets"}
        assert isinstance(d["rail_clarified"], bool)
        assert d["rail_matched_targets"] is None or (isinstance(d["rail_matched_targets"], int) and not isinstance(d["rail_matched_targets"], bool))
    blob = json.dumps(rows)
    for w in (SECRET, "c1", "c2", "clarify", "chart."):
        assert w not in blob, w


def _turn(*outcomes):
    return {"turn": 1, "outcomes": list(outcomes)}


def test_a_rail_clarify_with_one_offered_ref_counts_one():
    rows = ab.rail_signals({"turns": [_turn({"kind": "clarify-unnamed-chart", "actions": ["chart.setType"],
                                             "choices": [{"ref": "c1", "label": SECRET}, {"ref": "c1"}, "c1"]})]})
    _codes_only(rows)
    assert rows == [{"rail_clarified": True, "rail_matched_targets": 1}]


def test_distinct_refs_across_the_turns_clarify_outcomes():
    rows = ab.rail_signals({"turns": [_turn({"kind": "clarify-target", "choices": ["c1", {"ref": "c2"}, {"label": SECRET}, None, 3]},
                                            {"kind": "clarify-deictic", "choices": ["c2"]})]})
    _codes_only(rows)
    assert rows == [{"rail_clarified": True, "rail_matched_targets": 2}]


def test_twin_a_rail_clarify_without_choices_is_null_not_zero():
    rows = ab.rail_signals({"turns": [_turn({"kind": "clarify-target", "actions": ["chart.setType"], "path": "fast"})]})
    assert rows == [{"rail_clarified": True, "rail_matched_targets": None}]
    assert ab.rail_signals({"turns": [_turn({"kind": "clarify-target", "choices": []})]}) == [{"rail_clarified": True, "rail_matched_targets": 0}]


def test_twin_no_clarify_outcome_means_not_clarified_and_null():
    rows = ab.rail_signals({"turns": [_turn({"kind": "applied", "choices": ["c1"]}), {"turn": 2, "outcomes": []}, {"harness_error": SECRET}]})
    _codes_only(rows)
    assert rows == [{"rail_clarified": False, "rail_matched_targets": None}] * 3


def test_unreadable_records_never_raise():
    for rec in (None, {}, {"turns": "x"}, {"turns": [None, 5, {"outcomes": "x"}, {"outcomes": [None, {"kind": 7}]}]}):
        rows = ab.rail_signals(rec)
        assert all(d == {"rail_clarified": False, "rail_matched_targets": None} for d in rows)


# ── end to end through cmd_run (stub): a raw record the fake panel writes ───────────────────────────────────────────
ITEM = {"id": "rail-1", "family": "fam.rail", "turns": [{"say": "x", "expect": "act"}]}
REAL_CMD_RUN = ab.cmd_run


def test_e2e_rail_signals_land_in_their_items_measured(tmp_path, monkeypatch):
    if not os.path.isfile(ab.DEFAULT_CATALOG):
        pytest.skip("the pinned catalog file is not on this machine")
    catalog = ab.load_catalog(ab.DEFAULT_CATALOG, ab.DEFAULT_CATALOG_SHA)
    monkeypatch.setattr(os, "environ", dict(os.environ))
    from api.services.uct_agent import turn
    import api.services.engine as engine
    for mod, name in ((turn, "run_turn"), (turn, "_default_caller"), (turn, "_research"), (turn, "_record_cost"),
                      (engine, "_get_anthropic_client")):
        if hasattr(mod, name):
            monkeypatch.setattr(mod, name, getattr(mod, name))
    monkeypatch.setattr(ab, "product_paths", lambda a: (ab.REPO, __file__))
    monkeypatch.setattr(ab, "load_catalog", lambda *_a: catalog)
    monkeypatch.setattr(ab, "load_set", lambda *_a: ({"visibility": "public", "items": [ITEM]}, "0" * 64))
    monkeypatch.setattr(ab, "arm_model_guard", lambda t, e: ["(test) not armed"])
    monkeypatch.setattr(ab, "model_guard_control", lambda t, e, m: {"(test)": "not run"})
    monkeypatch.setattr(ab, "serve", lambda app: (types.SimpleNamespace(should_exit=False), 0))
    real_run = ab.subprocess.run
    rec = {"id": ITEM["id"], "status": "NOT_RUN", "why": ["(test) scoring not exercised"],
           "turns": [{"turn": 1, "outcomes": [{"kind": "clarify-unnamed-chart", "actions": [], "path": "model",
                                               "choices": [{"ref": "c1", "label": SECRET}]}]}]}

    def fake_subprocess_run(args, *a, **k):
        if isinstance(args, (list, tuple)) and "vitest" in args:
            with open(k["env"]["BENCH_RAW"], "w", encoding="utf-8") as fh:
                fh.write(json.dumps(rec) + "\n")
            return types.SimpleNamespace(returncode=0)
        return real_run(args, *a, **k)
    monkeypatch.setattr(ab.subprocess, "run", fake_subprocess_run)
    out = tmp_path / "out"
    got = {}
    monkeypatch.setattr(ab, "cmd_run", lambda a: got.setdefault("a", a) and 0)
    ab.main(["run", "--set", "unused.json", "--set-sha256", "0" * 64, "--mode", "stub", "--out", str(out)])
    monkeypatch.setattr(ab, "cmd_run", REAL_CMD_RUN)
    assert ab.cmd_run(got["a"]) == 0
    results = json.load(open(out / "results.json", encoding="utf-8"))
    row = [r for r in results if r["id"] == ITEM["id"]]
    assert len(row) == 1
    assert row[0]["measured"]["rail_signals"] == [{"rail_clarified": True, "rail_matched_targets": 1}]
