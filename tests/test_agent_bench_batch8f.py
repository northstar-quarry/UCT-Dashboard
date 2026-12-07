"""Runner batch 8f (AUDIT-2 R2, 12-07): sealed-set registrations, the Opus 5.5 price row, a closed --model
allowlist, and latency percentiles with n. Nothing here opens a sealed file or reaches a model, key or ledger row."""
import json

import pytest

from tools import agent_bench as ab
from tools import agent_eval_ledger as L

NEW_SETS = {
    "8b958cea4f7beaf2a02fefe21415ba48951a68154752acc5db71e15535340a6b": "chart-targeting-v1-half-a",
    "ffd60670ec1bec07e0b2b6b661c5f606c36e4b4e63671b97a3708dfdd909dfae": "chart-targeting-v1-half-b",
    "4d89a6525b542ad08e3f30b01c56047b11feae17669e774e673263a72beaa8e7": "prcheck-4074-sealed-v1",
    "7af26cc5c539520006875645ee09ab51ac16691820541cd9ba949aa8a24baba3": "prcheck-4095-sealed-v1",
}


def test_the_8f_sets_are_registered_as_sealed_by_full_sha():
    for sha, label in NEW_SETS.items():
        assert ab.SEALED_SETS[sha] == label
    assert len(ab.SEALED_SETS) == len(set(ab.SEALED_SETS.values()))           # no label registered twice
    assert all(len(s) == 64 for s in ab.SEALED_SETS)                         # full shas only, never a prefix
    assert "chart-targeting-v1" in ab.SEALED_SETS.values()                    # the whole set stays registered


# ── (c) the Opus 5.5 price row (live-verified 12-07) ──────────────────────────────────────────────────────────────
def test_the_opus_5_5_row_matches_the_live_page_and_prices_a_call():
    row = L._prices()["models"]["claude-opus-5-5"]
    assert (row["input"], row["cache_write_5m"], row["cache_write_1h"], row["cache_read"], row["output"]) == (4.0, 5.0, 8.0, 0.20, 20.0)
    assert L.rates_for("claude-opus-5-5") == {"input": 4.0, "cache_write": 5.0, "cache_read": 0.20, "output": 20.0}
    assert L.cost_usd("claude-opus-5-5", output=1_000_000) >= 20.0          # the dearer of the table and the server


def test_the_other_rows_are_unchanged_by_8f():
    m = L._prices()["models"]
    assert (m["claude-haiku-4-5"]["input"], m["claude-haiku-4-5"]["output"]) == (1.0, 5.0)
    assert (m["claude-haiku-5-5"]["input"], m["claude-haiku-5-5"]["output"]) == (0.10, 0.50)
    assert (m["claude-sonnet-5-5"]["input"], m["claude-sonnet-5-5"]["output"]) == (2.0, 10.0)


# ── (d) the closed --model allowlist ──────────────────────────────────────────────────────────────────────────────
RUN = ["run", "--set", "x.json", "--set-sha256", "0" * 64, "--mode", "stub", "--out", "unused"]


@pytest.mark.parametrize("bad", ["claude-opus-5-5-20260401", "claude-haiku-5", "gpt-5", "claude-sonnet-4-6", ""])
def test_a_model_without_a_verified_price_row_is_refused_by_the_parser(bad):
    with pytest.raises(SystemExit) as e:
        ab.main(RUN + ["--model", bad])
    assert e.value.code == 2


@pytest.mark.parametrize("good", ["claude-haiku-4-5", "claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-5"])
def test_every_priced_model_is_accepted(good, monkeypatch):
    seen = {}
    monkeypatch.setattr(ab, "cmd_run", lambda a: seen.setdefault("m", a.model) and 0)
    assert ab.main(RUN + ["--model", good]) == 0 and seen["m"] == good


def test_the_allowlist_is_the_price_table():
    assert ab.priced_models() == sorted(L._prices()["models"])


# ── (e) latency p50 / p95 with n ─────────────────────────────────────────────────────────────────────────────────
def _row(status, model_ms, panel_ms):
    return {"status": status, "measured": {"model_ms": model_ms, "panel_ms": panel_ms}}


def test_latency_lines_nearest_rank_with_n_over_scored_items_only():
    rows = [_row("PASS", ms, ms * 2) for ms in range(100, 2100, 100)]          # 20 scored items: 100..2000
    rows += [_row("NOT_RUN", 99999, 99999), _row("INCONCLUSIVE", 99999, 99999), _row("FAIL", 0, 0)]
    lines = ab.latency_lines(rows)
    assert lines[0] == "latency model_ms per scored item: n=20 p50=1000 p95=1900 (relative between back-to-back arms only)"
    assert lines[1] == "latency panel_ms per scored item: n=20 p50=2000 p95=3800 (relative between back-to-back arms only)"
    assert ab.latency_lines([]) == ["latency model_ms per scored item: n=0", "latency panel_ms per scored item: n=0"]


def test_the_report_carries_the_latency_lines():
    text = ab.render({"arm": {"planner": "v1", "model": "m", "mode": "stub"}, "spent_usd": 0, "stopped": None, "notes": []},
                     [], "0" * 64, False)
    assert "latency model_ms per scored item: n=0" in text
