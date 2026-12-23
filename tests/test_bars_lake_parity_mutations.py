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
PIECE = ROOT / "tools" / "history_lake" / "piece.py"
RAIL = "tests/test_bars_lake_parity.py"

MUTATIONS = [
    ("control", MOD, None, None, "test_a_store_equal_to_the_arbiter_reports_nothing"),
    ("store_absent", MOD, "    if store.shape[0] == 0:\n", "    if False:\n",
     "test_a_series_the_store_holds_nothing_of_is_store_absent_never_holes"),
    ("unclassified", MOD, "    if not pieces_available():\n", "    if False:\n",
     "test_without_brotli_a_differing_cell_is_unclassified_never_a_class"),
    ("brotli_at_import", PIECE, "import numpy as np\n", "import brotli\nimport numpy as np\n",
     "test_the_module_imports_without_brotli"),
    ("store_walk", MOD, "        universe |= set(extra)\n", "        pass\n",
     "test_a_full_run_also_walks_the_store_s_own_tickers"),
    ("store_walk_deadline", MOD, "        if clock() >= deadline:\n            return out, False",
     "        if False:\n            return out, False", "test_the_store_walk_is_bounded_by_the_deadline"),
    ("get_deadline", MOD, "if self.deadline is not None and self.clock() >= self.deadline:", "if False:",
     "test_no_lake_get_starts_past_the_deadline"),
    ("time_label", MOD, 'report["stopped"] = "time" if str(e) == "time" else "reads"', 'report["stopped"] = "reads"',
     "test_no_lake_get_starts_past_the_deadline"),
    ("preflight", MOD, "    why = lake.preflight()\n", "    why = None\n",
     "test_the_preflight_refuses_before_any_store_read"),
]


def _sha(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()


@pytest.mark.parametrize("name, target, old, new, rail", MUTATIONS, ids=[m[0] for m in MUTATIONS])
def test_each_clause_s_mutation_turns_its_rail_red(name, target, old, new, rail, tmp_path):
    MOD = target
    orig = MOD.read_bytes()
    aside = tmp_path / (MOD.name + ".orig")
    shutil.copyfile(MOD, aside)
    try:
        if old is not None:
            src = orig.decode("utf-8")
            assert src.count(old) == 1, f"{name}: the edit's anchor is not unique"
            MOD.write_bytes(src.replace(old, new).encode("utf-8"))
        for pyc in (MOD.parent / "__pycache__").glob(MOD.stem + ".*.pyc"):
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
