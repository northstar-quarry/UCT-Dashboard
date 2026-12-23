"""TEMPORARY mutation harness for api/services/bars_lake_parity.py (one remote run, then removed from the branch).

For each clause: copy the module aside, apply ONE textual edit, run the clause's rail in a fresh interpreter (no
bytecode: a same-length edit inside the same second would otherwise import the stale .pyc), expect RED, restore the
bytes, and prove the restore byte-equal. A control (no edit) must be GREEN, so the harness can tell red from broken.
"""
import hashlib
import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
MOD = ROOT / "api" / "services" / "bars_lake_parity.py"
RAIL = "tests/test_bars_lake_parity.py"

MUTATIONS = [
    ("control", None, None, "test_a_store_equal_to_the_arbiter_reports_nothing"),
    ("junk", 'keys["junk"] = sorted(set(s) - set(k))', 'keys["junk"] = []',
     "test_junk_a_flat_print_the_lake_has_no_minute_for"),
    ("hole", 'keys["hole"] = sorted(set(k) - set(s))', 'keys["hole"] = []',
     "test_hole_a_bucket_the_lake_fills_and_the_store_lacks"),
    ("rounding", "if dp == 1 and dv == 0:", "if dp == 2 and dv == 0:",
     "test_rounding_r5_a_python_round_half_tick_is_rounding_not_drift"),
    ("rounding_volume", "if dp == 1 and dv == 0:", "if dp == 1 and dv >= 0:",
     "test_rounding_needs_the_volume_equal_too"),
    ("volume_grain", "elif dp == 0 and dv <= PARTS_OF[series]:", "elif dp == 0 and dv <= 1:",
     "test_r6_bars_api_s_30_60_rule_is_the_authority"),
    ("volume_grain_wide", "elif dp == 0 and dv <= PARTS_OF[series]:", "elif dp == 0 and dv <= 9:",
     "test_r6_a_volume_off_by_more_than_the_parts_is_drift"),
    ("drift", 'keys["drift"].append(t)', 'keys["rounding"].append(t)',
     "test_drift_a_value_beyond_rounding_on_a_bucket_both_hold_is_never_junk"),
    ("basis", "basis = abs(med - 1) > BASIS_OFF and tight >= BASIS_SHARE", "basis = False",
     "test_basis_a_day_at_one_ratio_is_refused_whole_never_drift"),
    ("r3_settled", "elif not T.is_settled(d, listing):", "elif False:",
     "test_r3_the_newest_digest_day_and_a_day_without_one_are_skipped_never_clean"),
    ("r2_store", "keep = T.arbitrable(out[:, 0], tf, day)", "keep = np.ones(out.shape[0], dtype=bool)",
     "test_r2_an_early_close_day_s_13_to_16_is_left_out_never_junk_or_hole"),
    ("r6_lake_volume", "g[:, 5] = np.add.reduceat(parts, first)",
     "g[:, 5] = np.add.reduceat(base[:, 5], first) // T.SCALE",
     "test_r6_bars_api_s_30_60_rule_is_the_authority"),
    ("factor_strict", "if d > day:", "if d >= day:",
     "test_a_split_executed_on_or_before_the_day_does_not_apply"),
    ("factor_match_shortcut", "if factor == 1 and cell_of(store) == lake_cell:", "if cell_of(store) == lake_cell:",
     "test_a_split_after_the_day_compares_at_its_factor"),
    ("unproven", "if cell_of(raw) != lake_cell:", "if False:",
     "test_a_lake_piece_that_is_not_its_digest_is_unproven"),
    ("read_only", 'f"file:{p}?mode=ro", uri=True', 'f"file:{p}?mode=rwc", uri=True',
     "test_the_store_is_opened_read_only_and_left_byte_equal"),
    ("off_hours", "et.hour >= 20 or et.hour < 4", "et.hour >= 19 or et.hour < 4", "test_off_hours_only"),
    ("cells_budget", "if cells + len(digests) > max_cells:", "if cells > max_cells:",
     "test_the_cells_budget_stops_at_a_whole_symbol_and_resumes_there"),
    ("no_split_ref", 'raise LakeError("no split reference")', "blob = b'{}'",
     "test_without_the_split_reference_nothing_is_judged"),
    ("digest_unreadable", 'report["skipped_days"][d] = "digest_unreadable"', "pass",
     "test_an_unreadable_digest_skips_its_day"),
]


def _sha(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()


@pytest.mark.parametrize("name, old, new, rail", MUTATIONS, ids=[m[0] for m in MUTATIONS])
def test_each_clause_s_mutation_turns_its_rail_red(name, old, new, rail, tmp_path):
    orig = MOD.read_bytes()
    aside = tmp_path / "bars_lake_parity.py.orig"
    shutil.copyfile(MOD, aside)
    try:
        if old is not None:
            src = orig.decode("utf-8")
            assert src.count(old) == 1, f"{name}: the edit's anchor is not unique"
            MOD.write_bytes(src.replace(old, new).encode("utf-8"))
        for pyc in (MOD.parent / "__pycache__").glob("bars_lake_parity.*.pyc"):
            pyc.unlink()
        env = dict(os.environ, PYTHONDONTWRITEBYTECODE="1")
        r = subprocess.run([sys.executable, "-B", "-m", "pytest", "-q", "-x", "-p", "no:cacheprovider",
                            f"{RAIL}::{rail}"], cwd=ROOT, env=env, capture_output=True, text=True, timeout=600)
        tail = (r.stdout + r.stderr)[-1500:]
        if old is None:
            assert r.returncode == 0, f"control is not green:\n{tail}"
        else:
            assert r.returncode == 1, f"{name}: rail {rail} did not turn red (rc {r.returncode}):\n{tail}"
            assert "failed" in r.stdout, tail
    finally:
        shutil.copyfile(aside, MOD)
    assert _sha(MOD.read_bytes()) == _sha(orig), f"{name}: the module was not restored byte-equal"
