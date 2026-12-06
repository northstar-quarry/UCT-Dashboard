"""Runner batch 8 (owner 12-06: the cumulative eval budget is $50 TOTAL, prior spend included).

Pins:
- the code ceiling is 50: the ledger's CUMULATIVE_CAP_USD and agent_bench's live --cap-usd refusal;
- the owner's cap file still governs: the effective cap = min(code 50, file); a file at 8 limits to 8, at 50 allows 50,
  above 50 is held at 50;
- the per-run --max-usd stop and the reservation arithmetic are unchanged.
Nothing here reaches a model or the real ledger: every ledger is a pytest scratch file, and the live-mode checks stop at
a refusal before any key, ledger or network is touched."""
import argparse
import json
import os

import pytest

from tools import agent_bench as ab
from tools import agent_eval_ledger as L


@pytest.fixture
def led_at(tmp_path, monkeypatch):
    path = str(tmp_path / "ledger.db")
    monkeypatch.setenv(L.LEDGER_ENV, path)

    def make(cap_file_usd):
        with open(L.cap_file_path(path), "w", encoding="utf-8") as f:
            json.dump({"cap_usd": cap_file_usd}, f)
        return L.Ledger(path)
    return make


# ── the ledger ceiling ──────────────────────────────────────────────────────────────────────────
def test_code_ceiling_is_50():
    assert L.CUMULATIVE_CAP_USD == 50.0


def test_file_at_8_still_limits_to_8(led_at):
    led = led_at(8.0)
    assert led.cap() == 8.0
    led.reserve("r1", 7.99)
    with pytest.raises(L.LedgerRefused) as e:
        led.reserve("r2", 0.02)                   # 7.99 + 0.02 > 8
    assert e.value.reason == "cap"


def test_file_at_50_allows_50_and_not_a_cent_more(led_at):
    led = led_at(50.0)
    assert led.cap() == 50.0
    rid = led.reserve("r1", 49.99)
    with pytest.raises(L.LedgerRefused) as e:
        led.reserve("r2", 0.02)
    assert e.value.reason == "cap"
    led.settle(rid, 10.0)                         # settling replaces the worst case with the actual
    assert led.remaining() == pytest.approx(40.0)
    led.reserve("r3", 40.0)                       # exactly to the cap is allowed (≤)
    assert led.remaining() == pytest.approx(0.0)


def test_file_above_50_is_held_at_the_code_ceiling(led_at):
    led = led_at(500.0)
    assert led.cap() == 50.0
    with pytest.raises(L.LedgerRefused) as e:
        led.reserve("r1", 50.01)
    assert e.value.reason == "cap"


def test_preflight_refuses_a_run_cap_over_the_cumulative_cap(led_at, monkeypatch):
    led_at(8.0)
    monkeypatch.setattr(L, "eval_key", lambda: "sk-test-not-a-key")
    with pytest.raises(L.LedgerRefused) as e:
        L.preflight(None, max_usd=8.01)
    assert e.value.reason == "run_cap"


# ── agent_bench's live refusal ──────────────────────────────────────────────────────────────────
def _live_args(tmp_path, max_usd, cap_usd):
    return argparse.Namespace(
        mode="live", max_usd=max_usd, cap_usd=cap_usd, k=1, data_through=None, data_store=None, product_root=None,
        replay_file=None, replay_sha256=None, runner_sha256=ab.sha256_file(ab.SELF), test_sha256=ab.sha256_file(__file__),
        catalog=str(tmp_path / "no-catalog.json"), catalog_sha256="0" * 64,
        set=str(tmp_path / "no-set.json"), set_sha256="0" * 64, out=str(tmp_path / "out"))


@pytest.fixture
def no_side_effects(monkeypatch):
    monkeypatch.setattr(ab, "product_paths", lambda a: (ab.REPO, __file__))

    def boom(*_a, **_k):
        raise AssertionError("a paid path was reached")
    monkeypatch.setattr(L, "preflight", boom)
    monkeypatch.setattr(L, "eval_key", boom)


@pytest.mark.parametrize("max_usd, cap_usd", [(1.0, 50.01), (1.0, 51.0), (50.01, 50.01), (0.0, 5.0), (2.0, 1.0)])
def test_live_refuses_a_cap_over_50_or_a_run_cap_over_the_total(tmp_path, no_side_effects, max_usd, cap_usd):
    with pytest.raises(ab.Refused, match=r"live needs 0 < --max-usd <= --cap-usd <= 50"):
        ab.cmd_run(_live_args(tmp_path, max_usd, cap_usd))


@pytest.mark.parametrize("cap_usd", [8.01, 21.0, 50.0])
def test_live_accepts_caps_up_to_50_past_the_cap_check(tmp_path, no_side_effects, cap_usd):
    # passes the cap check, then stops at the missing catalog/set: no key, ledger or model is touched
    with pytest.raises((ab.Refused, FileNotFoundError)) as e:   # the missing catalog, read after the cap check
        ab.cmd_run(_live_args(tmp_path, 1.0, cap_usd))
    assert "live needs" not in str(e.value)
    assert not os.path.exists(tmp_path / "out")


def test_per_run_stop_is_unchanged():
    src = open(ab.SELF, encoding="utf-8").read()
    assert "if self.spent + worst > self.a.max_usd:" in src
    assert "cap = min(self.a.cap_usd, self.led.cap())" in src
    assert "if reserved + settled + worst > cap:" in src


def test_the_family_set_is_registered_as_sealed():
    # batch 8 adds AUDIT-2's family-sealed-v1 by sha only (the set itself is never read here)
    assert ab.SEALED_SETS["175e7046bbf8ec359ecbb4099357163ebf9a25288159f3cd8824c47c070b7681"] == "family-sealed-v1"
    assert len(ab.SEALED_SETS) == len(set(ab.SEALED_SETS.values()))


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
