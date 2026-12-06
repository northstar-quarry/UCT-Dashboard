"""Batch 8b rails (AUDIT-1, 12-06): agent_bench imports conftest at MODULE level (tests/test_tools_pin_the_root.py),
and a script `run --product-root DIR` imports DIR's own conftest (its census walks DIR's api/)."""
import os

from tools import agent_bench as ab


# ── batch 8 rails: the census at module level, the product root's own conftest on a `run --product-root` ───────────
def test_argv_product_root_reads_both_spellings_and_nothing_else():
    assert ab._argv_product_root(["run", "--product-root", "C:/w/x"]) == os.path.abspath("C:/w/x")
    assert ab._argv_product_root(["run", "--product-root=C:/w/x"]) == os.path.abspath("C:/w/x")
    assert ab._argv_product_root(["run", "--product-root"]) is None
    assert ab._argv_product_root(["run", "--out", "C:/w/x"]) is None


def test_a_script_run_with_product_root_imports_that_roots_conftest_first(tmp_path):
    # a stand-in product root whose conftest only announces itself; the run then refuses (no api/ there) before any
    # key, ledger or model, so the only thing observed is WHICH conftest the module-level import loaded
    import subprocess
    import sys
    (tmp_path / "conftest.py").write_text("print('STANDIN-CONFTEST-LOADED')\n", encoding="utf-8")
    env = {k: v for k, v in os.environ.items() if not k.startswith("PYTEST")}
    r = subprocess.run([sys.executable, ab.SELF, "run", "--set", "x.json", "--set-sha256", "0" * 64, "--mode", "stub",
                        "--out", str(tmp_path / "out"), "--product-root", str(tmp_path)],
                       capture_output=True, text=True, env=env, timeout=600)
    assert "STANDIN-CONFTEST-LOADED" in r.stdout, (r.stdout[-500:], r.stderr[-500:])
    assert r.returncode != 0 and not os.path.exists(tmp_path / "out")
