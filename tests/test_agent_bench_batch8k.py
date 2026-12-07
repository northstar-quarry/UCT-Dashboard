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


def test_the_superseded_audit1_file_is_not_registered_and_old_sets_stay_on_aud2():
    assert not any(k.startswith(SUPERSEDED_PREFIX) for k in ab.SEALED_SETS)
    assert set(ab.SEALED_SET_ROOT) == {AUD1_NL}                          # every other set stays AUDIT-2's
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
MAN = {"schema": "agent-bench/2", "set_sha256": "s", "arm": {"mode": "replay"}, "master_arm": None, "schema_may_differ": False,
       "fixture_code_sha256": {"f": "1"}, "runner_commit": "r"}
MASTER = {**MAN, "product_head": MST, "product_root": "C:/w/m"}
HEAD = {**MAN, "product_head": HD, "product_root": "C:/w/h", "master_arm": {"commit": MST, "merge_base": MST, "master_is_ancestor": True}}


def test_same_head_is_within_one_arm_and_other_fields_must_match():
    assert ab.compare_mode(MASTER, {**MASTER, "arm": {"mode": "replay", "model": "x"}}) == {"cross_arm": False, "schema_may_differ": False}
    with pytest.raises(ab.Refused, match="differ outside the arm config"):
        ab.compare_mode(MASTER, {**MASTER, "product_root": "elsewhere"})


def test_across_arms_needs_the_master_record_and_reads_the_heads_declaration_either_order():
    assert ab.compare_mode(MASTER, HEAD) == {"cross_arm": True, "schema_may_differ": False}
    assert ab.compare_mode({**HEAD, "schema_may_differ": True}, MASTER) == {"cross_arm": True, "schema_may_differ": True}
    assert ab.compare_mode(MASTER, {**HEAD, "schema_may_differ": True})["schema_may_differ"] is True
    with pytest.raises(ab.Refused, match="--master-arm-commit"):
        ab.compare_mode(MASTER, {**HEAD, "master_arm": None})
    with pytest.raises(ab.Refused, match="--master-arm-commit"):
        ab.compare_mode(MASTER, {**HEAD, "master_arm": {**HEAD["master_arm"], "commit": "c" * 40}})


def test_c2_a_master_that_is_not_an_ancestor_of_the_head_is_refused():
    bad = {**HEAD, "master_arm": {"commit": MST, "merge_base": "c" * 40, "master_is_ancestor": False}}
    for pair in ((MASTER, bad), (bad, MASTER)):
        with pytest.raises(ab.Refused, match="not an ancestor of the head"):
            ab.compare_mode(*pair)


def test_across_arms_fields_other_than_the_head_still_must_match():
    with pytest.raises(ab.Refused, match="outside the arm config and the product head"):
        ab.compare_mode(MASTER, {**HEAD, "fixture_code_sha256": {"f": "2"}})


def test_master_arm_record_reads_git_merge_base(monkeypatch):
    calls = []

    def fake(args, **k):
        calls.append(args)
        return types.SimpleNamespace(stdout=fake.mb + "\n")
    monkeypatch.setattr(ab.subprocess, "run", fake)
    fake.mb = MST
    assert ab.master_arm_record("C:/w/h", HD, MST) == {"commit": MST, "merge_base": MST, "master_is_ancestor": True}
    assert calls[-1] == ["git", "merge-base", HD, MST]
    fake.mb = "c" * 40
    assert ab.master_arm_record("C:/w/h", HD, MST)["master_is_ancestor"] is False
    assert ab.master_arm_record("C:/w/h", HD, None) is None

    def boom(args, **k):
        raise subprocess.CalledProcessError(1, args)
    monkeypatch.setattr(ab.subprocess, "run", boom)
    assert ab.master_arm_record("C:/w/h", HD, MST) == {"commit": MST, "merge_base": None, "master_is_ancestor": False}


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
    assert "- t: recorded, not a verdict input (call 1: system_sha256 differs)" in out


def test_cmd_compare_refuses_when_master_is_not_an_ancestor(tmp_path):
    bad = {**HEAD, "master_arm": {"commit": MST, "merge_base": "c" * 40, "master_is_ancestor": False}}
    with pytest.raises(ab.Refused, match="not an ancestor"):
        ab.cmd_compare(_runs(tmp_path, MASTER, [_res([FP])], bad, [_res([FP])]))


def test_selftest_holds_the_six_plants():
    assert ab.selftest(quiet=True) is None
