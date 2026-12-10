"""Runner batch 8k: per-call hashes, the arm-aware compare rule, C-2, and a second sealed root.

(i)  Every model call records sha256(assembled system text), sha256(output schema JSON) and the model id. `compare` pairs
     items by id (AUDIT-1's refinement, both AUDITs' plants):
       WITHIN one arm (same product head: replay / repeat): any of the three differs → INCONCLUSIVE;
       ACROSS arms (master vs head): model must match; schema must match unless the head declared --schema-may-differ;
       the system-text hash is recorded and reported but is NOT a verdict input.
     C-2: a head arm records its merge-base with the master arm's commit; compare refuses when master is not an ancestor.
(ii) Two sealed roots: AUDIT-2's C:\\w\\aud2-sealed and AUDIT-1's C:\\w\\aud-probes\\sealed. A sealed set's raw output is
     written ONLY under its OWN root; nothing of one root is written into the other. The roots are pointed at temp dirs
     here: no real sealed file or directory is opened, listed or written.
(iii) SEALED_SETS registers exactly AUDIT-2's aud2-nl-1207 and AUDIT-1's sealed-nl-1207-ab2 (by sha only); the superseded
     34a8cca5… file is not registered.
Synthetic sets only. No model, key, ledger row or C:/UCT path is touched. No automatic re-run exists to test.
"""
import argparse
import json
import os
import subprocess
import types

import pytest

from tools import agent_bench as ab
from tools import agent_eval_ledger as ledger

AUD2_NL = "458e3d11ec491483a76453d65765972d916b3dec0a8f83ce97d1c82cddb9e6f7"
AUD1_NL = "4457e83b6a8fb70a9ba930a383d2e38ff08c5ee5fe876f8d13825d153a35049b"
SUPERSEDED_PREFIX = "34a8cca5"
SECRET = "PLANTED-SYSTEM-TEXT-NEVER-KEPT"


# ── (iii) registration ────────────────────────────────────────────────────────────────────────────────────────────
def test_the_two_8k_sets_are_registered_by_full_sha_each_on_its_own_root():
    assert ab.SEALED_SETS[AUD2_NL] == "aud2-nl-1207"
    assert ab.SEALED_SETS[AUD1_NL] == "sealed-nl-1207-ab2"
    assert ab.sealed_root_of(AUD2_NL) == "aud2-sealed"
    assert ab.sealed_root_of(AUD1_NL) == "aud-probes"
    assert ab.SEALED_ROOTS == {"aud2-sealed": r"C:\w\aud2-sealed", "aud-probes": r"C:\w\aud-probes\sealed"}
    assert ab.SEALED_SET_PATHS[AUD2_NL] == "C:/w/aud2-sealed/heldout/aud2-nl-1207.json"
    assert ab.SEALED_SET_PATHS[AUD1_NL] == "C:/w/aud-probes/sealed/sealed-nl-1207-ab2.json"


def test_audit2s_r59_set_is_registered_on_aud2_and_the_public_routing59_set_is_not():
    r59 = "f30ba32be512c207a642386c44a3675fa69ea651208abd7192ba2cadaf8ebadf"
    assert ab.SEALED_SETS[r59] == "aud2-r59-1207" and ab.sealed_root_of(r59) == "aud2-sealed"
    assert ab.SEALED_SET_PATHS[r59] == "C:/w/aud2-sealed/heldout/aud2-r59-1207.json"
    assert not any(k.startswith("b4a35be6") for k in ab.SEALED_SETS)          # the PUBLIC routing59 interim: never sealed
    assert "routing59" not in json.dumps(ab.SEALED_SETS)


def test_the_superseded_audit1_file_is_not_registered_and_old_sets_stay_on_aud2():
    assert not any(k.startswith(SUPERSEDED_PREFIX) for k in ab.SEALED_SETS)
    # batch 8n: + AUDIT-1's EVAL9 set (AUD1_EVAL9_SET_SHA, aud-probes); every other set stays AUDIT-2's
    assert set(ab.SEALED_SET_ROOT) == {AUD1_NL, ab.AUD1_EVAL9_SET_SHA}
    assert ab.SEALED_SET_ROOT[ab.AUD1_EVAL9_SET_SHA] == "aud-probes"
    assert ab.sealed_root_of("d907db0e3dcb9531acbaf8d82b1743f8e38e36b4ee661298fa9dffb01a471016") == "aud2-sealed"
    assert ab.sealed_root_of("f" * 64) == "aud2-sealed"                  # an unregistered sealed-visibility set: as before


# ── (ii) the two roots never write into each other ────────────────────────────────────────────────────────────
@pytest.fixture
def roots(tmp_path, monkeypatch):
    a, b = tmp_path / "aud2-sealed", tmp_path / "aud-probes" / "sealed"
    a.mkdir(parents=True)
    b.mkdir(parents=True)
    monkeypatch.setattr(ab, "SEALED_ROOTS", {"aud2-sealed": str(a), "aud-probes": str(b)})
    return {"A": a, "B": b, "tmp": tmp_path}


def test_a_root_a_set_writes_under_root_a(roots):
    d = ab.sealed_out_dir(AUD2_NL, str(roots["A"] / "set.json"), str(roots["A"] / "run1"), str(roots["tmp"] / "pub"))
    assert d == os.path.abspath(roots["A"] / "run1")


def test_a_root_b_set_writes_under_root_b(roots):
    d = ab.sealed_out_dir(AUD1_NL, str(roots["B"] / "set.json"), str(roots["B"] / "run1"), str(roots["tmp"] / "pub"))
    assert d == os.path.abspath(roots["B"] / "run1")


def test_a_root_a_set_can_not_write_its_raw_output_under_root_b(roots):
    with pytest.raises(ab.Refused, match="aud2-sealed needs --sealed-dir under"):
        ab.sealed_out_dir(AUD2_NL, str(roots["A"] / "set.json"), str(roots["B"] / "run1"), str(roots["tmp"] / "pub"))


def test_a_root_b_set_can_not_write_its_raw_output_under_root_a(roots):
    with pytest.raises(ab.Refused, match="aud-probes needs --sealed-dir under"):
        ab.sealed_out_dir(AUD1_NL, str(roots["B"] / "set.json"), str(roots["A"] / "run1"), str(roots["tmp"] / "pub"))


def test_a_set_copied_into_the_other_root_is_refused_both_ways(roots):
    with pytest.raises(ab.Refused, match="never copied across roots"):
        ab.sealed_out_dir(AUD2_NL, str(roots["B"] / "copy.json"), str(roots["A"] / "run1"), str(roots["tmp"] / "pub"))
    with pytest.raises(ab.Refused, match="never copied across roots"):
        ab.sealed_out_dir(AUD1_NL, str(roots["A"] / "copy.json"), str(roots["B"] / "run1"), str(roots["tmp"] / "pub"))


def test_the_public_output_of_one_root_is_never_written_under_the_other(roots):
    with pytest.raises(ab.Refused, match="never written under"):
        ab.sealed_out_dir(AUD2_NL, str(roots["A"] / "set.json"), str(roots["A"] / "run1"), str(roots["B"] / "pub"))
    with pytest.raises(ab.Refused, match="never written under"):
        ab.sealed_out_dir(AUD1_NL, str(roots["B"] / "set.json"), str(roots["B"] / "run1"), str(roots["A"] / "pub"))


def test_no_sealed_dir_and_a_look_alike_prefix_are_refused(roots):
    with pytest.raises(ab.Refused):
        ab.sealed_out_dir(AUD2_NL, str(roots["A"] / "set.json"), None, str(roots["tmp"] / "pub"))
    look_alike = str(roots["A"]) + "X"                 # C:\w\aud2-sealedX is not under C:\w\aud2-sealed
    with pytest.raises(ab.Refused):
        ab.sealed_out_dir(AUD2_NL, str(roots["A"] / "set.json"), look_alike, str(roots["tmp"] / "pub"))


def _sealed_args(monkeypatch, roots, tmp_path, sealed_dir):
    got = {}
    monkeypatch.setattr(ab, "cmd_run", lambda a: got.setdefault("a", a) and 0)
    ab.main(["run", "--set", str(roots["B"] / "set.json"), "--set-sha256", AUD1_NL, "--mode", "stub",
             "--out", str(tmp_path / "pub"), "--sealed-dir", str(sealed_dir)])
    monkeypatch.setattr(ab, "cmd_run", REAL_CMD_RUN)
    monkeypatch.setattr(ab, "product_paths", lambda a: (ab.REPO, __file__))
    monkeypatch.setattr(ab, "load_catalog", lambda *_a: {})
    monkeypatch.setattr(ab, "load_set", lambda *_a: ({"visibility": "sealed", "items": [{"id": "x", "turns": []}]}, AUD1_NL))
    monkeypatch.setattr(ab, "arm_kinds", lambda *_a: [])
    return got["a"]


REAL_CMD_RUN = ab.cmd_run


def test_cmd_run_refuses_a_root_b_set_with_a_root_a_sealed_dir_before_writing_anything(roots, monkeypatch, tmp_path):
    wrong = roots["A"] / "run-b-into-a"
    a = _sealed_args(monkeypatch, roots, tmp_path, wrong)
    with pytest.raises(ab.Refused, match="aud-probes needs --sealed-dir under"):
        ab.cmd_run(a)
    assert not wrong.exists() and not (tmp_path / "pub").exists()


# ── (i) per-call hashes ──────────────────────────────────────────────────────────────────────────────────────────
KW = {"model": "claude-haiku-4-5", "max_tokens": 64,
      "system": [{"type": "text", "text": SECRET, "cache_control": {"type": "ephemeral"}}, {"type": "text", "text": "two"}],
      "messages": [{"role": "user", "content": "hi"}],
      "output_config": {"format": {"type": "json_schema", "schema": {"type": "object", "properties": {"disposition": {"type": "string"}}}}}}


def test_the_fingerprint_is_hashes_and_the_model_id_only():
    fp = ab.call_fingerprint(KW)
    assert set(fp) == set(ab.CALL_FP_KEYS) == {"system_sha256", "schema_sha256", "model"}
    assert fp["system_sha256"] == ab._sha(SECRET + "\ntwo") and len(fp["schema_sha256"]) == 64 and fp["model"] == "claude-haiku-4-5"
    assert SECRET not in json.dumps(fp)


def test_each_field_moves_only_with_its_own_input():
    fp = ab.call_fingerprint(KW)
    cache_only = {**KW, "system": [{"type": "text", "text": SECRET}, {"type": "text", "text": "two"}]}
    assert ab.call_fingerprint(cache_only) == fp                                     # block metadata is not text
    assert ab.call_fingerprint({**KW, "messages": [{"role": "user", "content": "other"}]}) == fp
    assert ab.call_fingerprint({**KW, "system": SECRET + "\ntwo"}) == fp             # a string system: the same text
    assert ab.call_fingerprint({**KW, "system": "x"})["system_sha256"] != fp["system_sha256"]
    other_schema = {**KW, "output_config": {"format": {"type": "json_schema", "schema": {"type": "object", "properties": {}}}}}
    assert ab.call_fingerprint(other_schema)["schema_sha256"] != fp["schema_sha256"]
    assert ab.call_fingerprint({**KW, "model": "claude-sonnet-4-5"})["model"] != fp["model"]


def test_a_v2_tool_round_hashes_its_tools_and_no_schema_is_none():
    tools = [{"name": "load_actions", "input_schema": {"type": "object"}}]
    v2 = {"model": "m", "system": "s", "tools": tools}
    assert ab.call_fingerprint(v2)["schema_sha256"] == ab._sha(json.dumps(tools, sort_keys=True, ensure_ascii=False))
    assert ab.call_fingerprint({"model": "m", "system": "s"})["schema_sha256"] is None


def test_the_per_call_record_carries_the_three_fields(tmp_path):
    key = ab.request_key(KW)
    rep = tmp_path / "rec.json"
    rep.write_text(json.dumps({key: {"content": [{"type": "text", "text": "{}"}], "stop_reason": "end_turn", "usage": {}}}), encoding="utf-8")
    m = ab.Model(types.SimpleNamespace(mode="replay", replay_file=str(rep), model="claude-haiku-4-5", assume_committed=None), ledger)
    m.item = "it-1"
    m(**KW)
    call = m.per_item["it-1"]["calls"][0]
    assert {k: call[k] for k in ab.CALL_FP_KEYS} == ab.call_fingerprint(KW)
    assert SECRET not in json.dumps(m.per_item)


def _res(fps, dim="pass", rid="t"):
    return {"id": rid, "family": "f", "status": "PASS", "dims": {d: dim for d in ab.DIMENSIONS}, "measured": {"call_fps": fps}}


FP = ab.call_fingerprint(KW)
ZERO = {"a": (0, 0), "b": (0, 0)}


def _inc(out, rid="t"):
    return out["items"][rid]["status"] == "INCONCLUSIVE" and all(v == ZERO for v in out["dims"].values())


@pytest.mark.parametrize("field,value", [("system_sha256", "0" * 64), ("schema_sha256", "1" * 64), ("model", "other-model")])
def test_within_one_arm_any_differing_field_is_inconclusive(field, value):
    out = ab.compare_items([_res([FP])], [_res([{**FP, field: value}], "fail")])
    assert out["items"]["t"]["why"] == [f"call 1: {field} differs"] and _inc(out)


def test_across_arms_a_system_text_difference_pairs_and_is_recorded_not_judged():
    out = ab.compare_items([_res([FP])], [_res([{**FP, "system_sha256": "0" * 64}], "fail")], cross_arm=True)
    assert out["items"]["t"] == {"status": "PAIRED", "why": [], "notes": ["call 1: system_sha256 differs"]}
    assert out["dims"]["intent"] == {"a": (1, 0), "b": (0, 1)}


def test_across_arms_a_schema_difference_is_inconclusive_unless_declared():
    other = [{**FP, "schema_sha256": "1" * 64}]
    assert _inc(ab.compare_items([_res([FP])], [_res(other)], cross_arm=True))
    declared = ab.compare_items([_res([FP])], [_res(other, "fail")], cross_arm=True, schema_may_differ=True)
    assert declared["items"]["t"]["status"] == "PAIRED" and declared["items"]["t"]["notes"] == ["call 1: schema_sha256 differs"]
    assert _inc(ab.compare_items([_res([FP])], [_res(other)], cross_arm=False, schema_may_differ=True))   # within: never excused


@pytest.mark.parametrize("cross,declared", [(False, False), (True, False), (True, True)])
def test_a_model_difference_is_inconclusive_in_every_case(cross, declared):
    assert _inc(ab.compare_items([_res([FP])], [_res([{**FP, "model": "x"}])], cross_arm=cross, schema_may_differ=declared))


def test_compare_identical_calls_pair_and_count_on_both_sides():
    out = ab.compare_items([_res([FP, FP]), _res([FP], "fail", "u")], [_res([FP, FP], "fail"), _res([FP], "pass", "u")])
    assert out["items"]["t"]["status"] == "PAIRED" and out["items"]["u"]["status"] == "PAIRED" and out["inconclusive"] == 0
    assert out["dims"]["intent"] == {"a": (1, 1), "b": (1, 1)}


def test_compare_only_the_mismatched_item_drops_out_of_the_counts():
    out = ab.compare_items([_res([FP]), _res([FP], rid="u")], [_res([FP], "fail"), _res([{**FP, "model": "x"}], "fail", "u")], cross_arm=True)
    assert out["items"]["u"]["status"] == "INCONCLUSIVE" and out["items"]["t"]["status"] == "PAIRED"
    assert out["dims"]["intent"] == {"a": (1, 0), "b": (0, 1)}


def test_compare_call_count_missing_hashes_and_unpaired_items_are_inconclusive():
    for cross in (False, True):
        assert ab.compare_items([_res([FP, FP])], [_res([FP])], cross_arm=cross)["items"]["t"]["why"] == ["call count 2 vs 1"]
        assert _inc(ab.compare_items([_res(None)], [_res([FP])], cross_arm=cross))
        assert _inc(ab.compare_items([_res([{"model": "m"}])], [_res([{"model": "m"}])], cross_arm=cross))
    one_sided = ab.compare_items([_res([FP])], [_res([FP], rid="other")])
    assert one_sided["items"]["t"]["status"] == one_sided["items"]["other"]["status"] == "INCONCLUSIVE"



# ── C-2: the master arm must be an ancestor of the head ────────────────────────────────────────────────────────
MST, HD = "a" * 40, "b" * 40
FX = "app/src/agent/qa/capabilityRegression/testing/harness.jsx"
BOARD_JS = "app/src/agent/__fixtures__/board.js"
MAN = {"schema": "agent-bench/2", "set_sha256": "s", "arm": {"mode": "replay"}, "master_arm": None, "schema_may_differ": False,
       "fixture_code_sha256": {FX: "1", BOARD_JS: "2"}, "runner_commit": "r", "production_kinds": ["quote", "quotes"],
       "start_fingerprints": {"t": "s1", "u": "s2"}}
MASTER = {**MAN, "product_head": MST, "product_root": "C:/w/m"}
HEAD = {**MAN, "product_head": HD, "product_root": "C:/w/h",
        "master_arm": {"commit": MST, "merge_base": MST, "master_is_ancestor": True, "diff_files": [FX]}}
NO_FIX = {"cross_arm": True, "schema_may_differ": False, "fixture_changed": []}


def test_same_head_is_within_one_arm_and_other_fields_must_match():
    assert ab.compare_mode(MASTER, {**MASTER, "arm": {"mode": "replay", "model": "x"}}) == {"cross_arm": False, "schema_may_differ": False, "fixture_changed": []}
    with pytest.raises(ab.Refused, match="differ outside the arm config"):
        ab.compare_mode(MASTER, {**MASTER, "product_root": "elsewhere"})
    with pytest.raises(ab.Refused, match="differ outside the arm config"):          # strict within an arm
        ab.compare_mode(MASTER, {**MASTER, "fixture_code_sha256": {FX: "9", BOARD_JS: "2"}})


def test_across_arms_needs_the_master_record_and_reads_the_heads_declaration_either_order():
    assert ab.compare_mode(MASTER, HEAD) == NO_FIX
    assert ab.compare_mode({**HEAD, "schema_may_differ": True}, MASTER) == {**NO_FIX, "schema_may_differ": True}
    assert ab.compare_mode(MASTER, {**HEAD, "schema_may_differ": True})["schema_may_differ"] is True
    with pytest.raises(ab.Refused, match="--master-arm-commit"):
        ab.compare_mode(MASTER, {**HEAD, "master_arm": None})
    with pytest.raises(ab.Refused, match="--master-arm-commit"):
        ab.compare_mode(MASTER, {**HEAD, "master_arm": {**HEAD["master_arm"], "commit": "c" * 40}})


def test_c2_a_master_that_is_not_an_ancestor_of_the_head_is_refused():
    bad = {**HEAD, "master_arm": {**HEAD["master_arm"], "merge_base": "c" * 40, "master_is_ancestor": False}}
    for pair in ((MASTER, bad), (bad, MASTER)):
        with pytest.raises(ab.Refused, match="not an ancestor of the head"):
            ab.compare_mode(*pair)


def test_across_arms_other_fields_still_must_match():
    with pytest.raises(ab.Refused, match="outside the arm config and the product head"):
        ab.compare_mode(MASTER, {**HEAD, "set_sha256": "other"})


# ── production kinds (validation catalog only; the arm's own kinds) ─────────────────────────────────────────────
def test_two_runs_whose_production_kinds_differ_are_refused_within_and_across_arms():
    with pytest.raises(ab.Refused, match="production_kinds differ"):
        ab.compare_mode(MASTER, {**HEAD, "production_kinds": ["quote"]})
    with pytest.raises(ab.Refused, match="production_kinds differ"):
        ab.compare_mode(MASTER, {**MASTER, "production_kinds": ["quote", "quotes", "themes"]})


def _registry(tmp_path, body):
    p = tmp_path / ab.PROD_KINDS_FILE
    p.parent.mkdir(parents=True)
    p.write_text(body, encoding="utf-8")
    return str(tmp_path)


def test_product_kinds_reads_the_arms_registry_and_refuses_an_unreadable_one(tmp_path):
    root = _registry(tmp_path, "x\nexport const PROD_KINDS = ['quotes', 'quote',\n  'quote']\nexport const ALL_KINDS = ['z']\n")
    assert ab.product_kinds(root) == ["quote", "quotes"]
    assert ab.arm_kinds({"production_kinds": ["quotes", "quote"]}, root) == ["quote", "quotes"]
    with pytest.raises(ab.Refused, match="differ from the validation catalog"):
        ab.arm_kinds({"production_kinds": ["quote"]}, root)
    with pytest.raises(ab.Refused, match="unreadable"):
        ab.product_kinds(str(tmp_path / "nowhere"))
    with pytest.raises(ab.Refused, match="no PROD_KINDS"):
        ab.product_kinds(_registry(tmp_path / "e", "export const OTHER = ['a']\n"))


def test_cmd_run_takes_the_data_kinds_from_the_arm_not_the_catalog(tmp_path, monkeypatch):
    root = _registry(tmp_path, "export const PROD_KINDS = ['quote']\n")
    got = {}
    monkeypatch.setattr(ab, "cmd_run", lambda a: got.setdefault("a", a) and 0)
    ab.main(["run", "--set", "s.json", "--set-sha256", "0" * 64, "--mode", "stub", "--out", str(tmp_path / "o")])
    monkeypatch.setattr(ab, "cmd_run", REAL_CMD_RUN)
    monkeypatch.setattr(ab, "product_paths", lambda a: (root, __file__))
    monkeypatch.setattr(ab, "load_catalog", lambda *_a: {"production_kinds": ["quote", "themes"]})
    monkeypatch.setattr(ab, "load_set", lambda *_a: ({"visibility": "public", "items": [{"id": "x", "turns": []}]}, "0" * 64))
    with pytest.raises(ab.Refused, match="differ from the validation catalog"):
        ab.cmd_run(got["a"])
    assert not (tmp_path / "o").exists()


# ── the cross-arm fixture-code rule: (a)-(d), AUDIT-JUDGED ──────────────────────────────────────────────────────
def test_fixture_a_a_diff_file_with_identical_start_states_is_allowed_and_named():
    assert ab.compare_mode(MASTER, {**HEAD, "fixture_code_sha256": {FX: "9", BOARD_JS: "2"}})["fixture_changed"] == [FX]


def test_fixture_b_a_file_outside_the_prs_diff_is_refused():
    with pytest.raises(ab.Refused, match="outside the head's own diff"):
        ab.compare_mode(MASTER, {**HEAD, "fixture_code_sha256": {FX: "1", BOARD_JS: "9"}})
    unknown_diff = {**HEAD, "master_arm": {**HEAD["master_arm"], "diff_files": None}, "fixture_code_sha256": {FX: "9", BOARD_JS: "2"}}
    with pytest.raises(ab.Refused, match="outside the head's own diff"):
        ab.compare_mode(MASTER, unknown_diff)


def test_fixture_c_a_diff_file_that_changes_a_used_board_is_refused():
    with pytest.raises(ab.Refused, match="start state of 1 item"):
        ab.compare_mode(MASTER, {**HEAD, "fixture_code_sha256": {FX: "9", BOARD_JS: "2"}, "start_fingerprints": {"t": "s1", "u": "XX"}})


def test_fixture_d_a_diff_file_that_changes_only_an_unused_board_is_allowed():
    head = {**HEAD, "fixture_code_sha256": {FX: "9", BOARD_JS: "2"}, "start_fingerprints": {"t": "s1", "u": "s2", "never-run-here": "s7"}}
    assert ab.compare_mode(MASTER, head)["fixture_changed"] == [FX]


def test_identical_fixture_code_still_needs_identical_start_states_and_a_record():
    with pytest.raises(ab.Refused, match="start state"):
        ab.compare_mode(MASTER, {**HEAD, "start_fingerprints": {"t": "zz", "u": "s2"}})
    with pytest.raises(ab.Refused, match="no start-state fingerprints"):
        ab.compare_mode({**MASTER, "start_fingerprints": None}, HEAD)


@pytest.mark.parametrize("fp_master,fp_head", [(None, None), (None, "s1"), ("s1", None), ("", "")])
@pytest.mark.parametrize("fixture", ["same", "changed"])
def test_a_missing_start_fingerprint_on_a_shared_item_is_never_the_same_start(fp_master, fp_head, fixture):
    """review K7: an item whose start state was not recorded (None) on one or BOTH arms is no evidence that the start
    states match: REFUSED, with the fixture code identical or changed (in the PR's diff)."""
    fx = {FX: "1", BOARD_JS: "2"} if fixture == "same" else {FX: "9", BOARD_JS: "2"}
    master = {**MASTER, "start_fingerprints": {"t": fp_master, "u": "s2"}}
    head = {**HEAD, "fixture_code_sha256": fx, "start_fingerprints": {"t": fp_head, "u": "s2"}}
    with pytest.raises(ab.Refused, match="start state of 1 item"):
        ab.compare_mode(master, head)
    with pytest.raises(ab.Refused, match="start state of 1 item"):
        ab.compare_mode(head, master)


def test_an_allowed_fixture_difference_makes_every_item_audit_judged_never_pass_or_fail():
    out = ab.compare_items([_res([FP]), _res([FP], rid="u")], [_res([FP], "fail"), _res([FP], rid="u")], cross_arm=True, audit_judged=True)
    assert {v["status"] for v in out["items"].values()} == {ab.AUDIT_JUDGED} and out["audit_judged"] == 2
    assert all(v == ZERO for v in out["dims"].values())
    mismatched = ab.compare_items([_res([FP])], [_res([{**FP, "model": "x"}])], cross_arm=True, audit_judged=True)
    assert mismatched["items"]["t"]["status"] == "INCONCLUSIVE"                  # a call mismatch stays INCONCLUSIVE


def test_start_fingerprint_is_a_hash_of_the_whole_start_state():
    s = {"charts": [{"id": "c1", "symbol": "NVDA"}], "lists": []}
    assert ab.start_fingerprint(s) == ab.start_fingerprint(json.loads(json.dumps(s))) and len(ab.start_fingerprint(s)) == 64
    assert ab.start_fingerprint({**s, "lists": [{"name": "X"}]}) != ab.start_fingerprint(s)
    assert ab.start_fingerprint(None) is None


def test_master_arm_record_reads_git_merge_base_and_the_heads_own_diff(monkeypatch):
    calls = []

    def fake(args, **k):
        calls.append(args)
        if args[1] == "merge-base":
            return types.SimpleNamespace(stdout=fake.mb + "\n")
        return types.SimpleNamespace(stdout=f"{FX}\napp\\src\\x.js\n\n")
    monkeypatch.setattr(ab.subprocess, "run", fake)
    fake.mb = MST
    assert ab.master_arm_record("C:/w/h", HD, MST) == {"commit": MST, "merge_base": MST, "master_is_ancestor": True,
                                                        "diff_files": [FX, "app/src/x.js"]}
    assert calls[0] == ["git", "merge-base", HD, MST] and calls[1] == ["git", "diff", "--name-only", f"{MST}...{HD}"]
    fake.mb = "c" * 40
    assert ab.master_arm_record("C:/w/h", HD, MST)["master_is_ancestor"] is False
    assert ab.master_arm_record("C:/w/h", HD, None) is None

    def boom(args, **k):
        raise subprocess.CalledProcessError(1, args)
    monkeypatch.setattr(ab.subprocess, "run", boom)
    assert ab.master_arm_record("C:/w/h", HD, MST) == {"commit": MST, "merge_base": None, "master_is_ancestor": False, "diff_files": None}


def test_the_run_flags_parse_and_a_short_commit_is_refused(monkeypatch):
    got = {}
    monkeypatch.setattr(ab, "cmd_run", lambda a: got.setdefault("a", a) and 0)
    ab.main(["run", "--set", "s.json", "--set-sha256", "0" * 64, "--mode", "stub", "--out", "o",
             "--master-arm-commit", MST, "--schema-may-differ"])
    assert got["a"].master_arm_commit == MST and got["a"].schema_may_differ is True
    with pytest.raises(argparse.ArgumentTypeError):
        ab.full_commit("abc1234")
    with pytest.raises(SystemExit):
        ab.main(["run", "--set", "s.json", "--set-sha256", "0" * 64, "--mode", "stub", "--out", "o", "--master-arm-commit", "HEAD"])


def _runs(tmp_path, ma, ra, mb, rb):
    for name, m, r in (("a", ma, ra), ("b", mb, rb)):
        d = tmp_path / name
        d.mkdir()
        (d / "manifest.json").write_text(json.dumps(m), encoding="utf-8")
        (d / "results.json").write_text(json.dumps(r), encoding="utf-8")
    return types.SimpleNamespace(run_a=str(tmp_path / "a"), run_b=str(tmp_path / "b"))


def test_cmd_compare_within_one_arm_excludes_the_inconclusive_item(tmp_path, capsys):
    a = _runs(tmp_path, MASTER, [_res([FP])], MASTER, [_res([{**FP, "system_sha256": "0" * 64}], "fail")])
    assert ab.cmd_compare(a) == 0
    out = capsys.readouterr().out
    assert "within one arm" in out and "| intent | 0/0 | 0/0 |" in out
    assert "INCONCLUSIVE 1" in out and "- t: INCONCLUSIVE (call 1: system_sha256 differs)" in out


def test_cmd_compare_across_arms_reports_the_system_difference_without_judging_it(tmp_path, capsys):
    a = _runs(tmp_path, MASTER, [_res([FP])], HEAD, [_res([{**FP, "system_sha256": "0" * 64}], "fail")])
    assert ab.cmd_compare(a) == 0
    out = capsys.readouterr().out
    assert "across arms (master vs head)" in out and "| intent | 1/0 | 0/1 |" in out and "INCONCLUSIVE 0" in out
    assert "- t: recorded, not a verdict input (call 1: system_sha256 differs)" in out and "fixture changed" not in out


def test_cmd_compare_names_every_changed_fixture_file_and_judges_nothing(tmp_path, capsys):
    head = {**HEAD, "fixture_code_sha256": {FX: "9", BOARD_JS: "2"}}
    a = _runs(tmp_path, MASTER, [_res([FP])], head, [_res([FP], "fail")])
    assert ab.cmd_compare(a) == 0
    out = capsys.readouterr().out
    assert f"fixture changed: {FX}" in out and "AUDIT-JUDGED 1" in out and "| intent | 0/0 | 0/0 |" in out


def test_cmd_compare_refuses_when_master_is_not_an_ancestor(tmp_path):
    bad = {**HEAD, "master_arm": {**HEAD["master_arm"], "merge_base": "c" * 40, "master_is_ancestor": False}}
    with pytest.raises(ab.Refused, match="not an ancestor"):
        ab.cmd_compare(_runs(tmp_path, MASTER, [_res([FP])], bad, [_res([FP])]))


# ── the Console bound (AUDIT-1) ───────────────────────────────────────────────────────────────────────────────
def _led(reserved, settled, cap=50.0):
    return types.SimpleNamespace(committed=lambda: (reserved, settled), cap=lambda: cap)


def test_console_bound_45_01_refused_45_00_allowed_with_both_figures_named():
    with pytest.raises(ab.Refused) as e:
        ab.console_bound_check(_led(10.0, 30.0), 5.01)
    assert "$40.00" in str(e.value) and "$5.01" in str(e.value) and "$45.01 > $45.00" in str(e.value)
    assert ab.console_bound_check(_led(10.0, 30.0), 5.0) == {"committed": 40.0, "run_cap": 5.0, "bound": 45.0}


def test_console_bound_counts_open_reservations_and_settled():
    with pytest.raises(ab.Refused):
        ab.console_bound_check(_led(5.01, 0.0), 40.0)
    with pytest.raises(ab.Refused):
        ab.console_bound_check(_led(0.0, 5.01), 40.0)


def test_console_bound_a_file_may_only_lower_it():
    with pytest.raises(ab.Refused):
        ab.console_bound_check(_led(0.0, 0.0, 20.0), 20.01)                    # the cap file lowers it
    with pytest.raises(ab.Refused):
        ab.console_bound_check(_led(0.0, 0.0, 50.0), 45.01)                    # never raises it past the constant


def test_console_bound_is_a_code_constant_no_env_flag_or_file_raises_it(monkeypatch):
    assert ab.CONSOLE_BOUND_USD == 45.0
    src = open(ab.SELF, encoding="utf-8").read()
    assert src.count("CONSOLE_BOUND_USD = 45.0") == 1 and src.count("CONSOLE_BOUND_USD =") == 1
    fn = src[src.index("def console_bound_check"):src.index("def product_kinds")]
    assert "environ" not in fn and "getenv" not in fn and "argv" not in fn and "min(CONSOLE_BOUND_USD" in fn
    for k in ("CONSOLE_BOUND_USD", "UCT_CONSOLE_BOUND_USD", "AGENT_BENCH_CONSOLE_BOUND"):
        monkeypatch.setenv(k, "99")
    with pytest.raises(ab.Refused):
        ab.console_bound_check(_led(0.0, 0.0), 45.01)


def _passed_gate(tmp_path, guard):
    p = tmp_path / "gate.json"
    p.write_text(json.dumps({"ok": True, "problems": [], "set_sha256": "0" * 64, "guard_usd": guard, "margin": 2.0,   # 8n margin re-pin
                             "configs": {"A": {"product_turn_usd": 0.25}}}), encoding="utf-8")
    return {"launch_gate": str(p), "launch_gate_sha256": ab.sha256_file(str(p))}


def test_a_live_run_is_refused_by_the_console_bound_before_any_reservation_or_send(tmp_path, monkeypatch):
    from tools import agent_eval_ledger as L
    monkeypatch.setattr(ab, "product_paths", lambda a: (ab.REPO, __file__))
    monkeypatch.setattr(ab, "load_catalog", lambda *_a: {"production_kinds": []})
    monkeypatch.setattr(ab, "load_set", lambda *_a: ({"visibility": "public", "items": [{"id": "x", "turns": []}]}, "0" * 64))
    monkeypatch.setattr(ab, "arm_kinds", lambda *_a: [])
    monkeypatch.setattr(L, "Ledger", lambda *a, **k: _led(1.0, 40.0))

    def boom(*_a, **_k):
        raise AssertionError("a paid path was reached")
    monkeypatch.setattr(L, "preflight", boom)
    monkeypatch.setattr(L, "eval_key", boom)
    a = types.SimpleNamespace(
        mode="live", max_usd=4.01, cap_usd=10.0, k=1, data_through=None, data_store=None, product_root=None,
        replay_file=None, replay_sha256=None, runner_sha256=ab.sha256_file(ab.SELF), test_sha256=ab.sha256_file(__file__),
        catalog="c.json", catalog_sha256="0" * 64, set="s.json", set_sha256="0" * 64, out=str(tmp_path / "out"),
        # batch 8n follow-up re-pin: a live run now needs the AUTH's per-turn cap and a PASSED launch gate (joint cap
        # policy); both given here, so the CONSOLE bound stays the check under test.
        product_turn_usd=0.25, **_passed_gate(tmp_path, 4.01))
    with pytest.raises(ab.Refused, match="Console bound"):
        ab.cmd_run(a)
    assert not (tmp_path / "out").exists()


def test_selftest_holds_every_plant():
    assert ab.selftest(quiet=True) is None
