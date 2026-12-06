"""Per-print OPRA condition codes — the three traps, and the cancel set done right.

WHAT THIS FILE EXISTS TO MAKE IMPOSSIBLE
----------------------------------------
Every rail here is a mistake this repo has already made at least once:

1. ⛔ **`conds[0]` INSTEAD OF THE WHOLE ARRAY.** The live path kept only the
   first code for a while, so cancel, ISO and multi-leg codes were silently
   missed whenever they were not first. Fixed in `RawTrade.conditions`; pinned
   here so it cannot come back in new code.
2. ⛔ **A NARROW CANCEL SET.** `updates_volume == false` is exactly 201-207.
   `build_gap_fill_csv.py` omits **206**; `build_patches.py` and
   `flow_heal_enrich.py` omit **202, 204 and 206**. A day healed by those counts
   cancelled prints as real volume and premium. This module uses all seven and a
   rail proves each one.
3. ⛔ **208 AND 248 ARE NOT WHAT THEY LOOK LIKE.** 208 (OPNL) sits inside the
   201-208 run but has `updates_volume: true`: it is a valid late report and
   dropping it loses real volume. 248 (EXHT) sits immediately after the
   multi-leg block but is an extended-hours trade, not a leg. Both have rails,
   because both are one off-by-one from a wrong answer.

⭐ And the whole module must FAIL SOFT. The receipt falls back to flow.db's
cluster `ML/` tag, so every failure path returns None rather than raising: a
vendor timeout must not 500 a member's page.
"""
from __future__ import annotations

import os
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from api import flow_print_conditions as fpc  # noqa: E402


@pytest.fixture(autouse=True)
def _clear_cache():
    fpc._CACHE.clear()
    yield
    fpc._CACHE.clear()


# ── 1. The whole array, never the first code ───────────────────────────────

def test_a_multi_leg_code_is_found_when_it_is_not_first():
    """⛔ THE `conds[0]` BUG. 209 (AUTO) is on nearly every print, so in practice
    the multi-leg code is routinely NOT first."""
    assert classify_ml([209, 246]) is True
    assert classify_ml([246, 209]) is True


def test_a_cancel_code_is_found_when_it_is_not_first():
    assert fpc.classify([209, 206])["is_cancel"] is True


def _c(codes):
    return fpc.classify(codes)


def classify_ml(codes):
    return _c(codes)["is_multi_leg"]


@pytest.mark.parametrize("raw,expected", [
    ([232, 209], (232, 209)),
    (246, (246,)),
    (None, ()),
    ([], ()),
    (["nope"], ()),
    ("garbage", ()),
])
def test_conditions_are_read_defensively(raw, expected):
    assert fpc._as_conditions(raw) == expected


# ── 2. The cancel set is all seven ─────────────────────────────────────────

@pytest.mark.parametrize("code", [201, 202, 203, 204, 205, 206, 207])
def test_every_cancel_code_is_a_cancel(code):
    assert _c([code])["is_cancel"] is True, code


@pytest.mark.parametrize("code", [202, 204, 206])
def test_the_three_codes_the_other_files_miss(code):
    """These are the exact omissions in build_patches.py and flow_heal_enrich.py.
    206 is additionally the one build_gap_fill_csv.py misses while its own
    comment claims it matches the worker."""
    assert _c([code])["is_cancel"] is True, code


def test_the_cancel_set_is_exactly_201_to_207():
    assert set(fpc.CANCEL) == set(range(201, 208))


# ── 3. The two off-by-one traps ────────────────────────────────────────────

def test_208_is_not_a_cancel():
    """⛔ OPNL, "Opening Trade and Late". `updates_volume: true`. Dropping it
    loses a real late-reported print."""
    assert _c([208])["is_cancel"] is False


def test_248_is_not_multi_leg():
    """⛔ EXHT, an extended-hours trade. It sits one past the multi-leg block."""
    tags = _c([248])
    assert tags["is_multi_leg"] is False
    assert tags["is_extended_hours"] is True


def test_the_multi_leg_block_is_232_to_247_complete():
    assert set(fpc.MULTI_LEG) == set(range(232, 248))
    for code in (232, 247):
        assert _c([code])["is_multi_leg"] is True, code
    for code in (231, 248):
        assert _c([code])["is_multi_leg"] is False, code


def test_209_alone_says_nothing():
    """⚠️ AUTO is informational and on nearly every trade. It is NOT a sweep
    code and must never be read as one."""
    tags = _c([209])
    assert not any((tags["is_multi_leg"], tags["is_cancel"],
                    tags["is_iso"], tags["is_single_leg"]))


def test_219_is_the_sweep_marker():
    assert _c([219])["is_iso"] is True


def test_single_leg_is_227_to_231():
    assert set(fpc.SINGLE_LEG) == set(range(227, 232))


# ── The OCC symbol ─────────────────────────────────────────────────────────

@pytest.mark.parametrize("args,expected", [
    (("NVDA", "C", 950, "6/18/2027"), "O:NVDA270618C00950000"),
    (("SPX", "P", 8150, "6/17/2027"), "O:SPX270617P08150000"),
    (("NVDA", "Call", 207.5, "06-18-2027"), "O:NVDA270618C00207500"),
    (("f", "put", 12.5, "1/16/2026"), "O:F260116P00012500"),
])
def test_occ_symbol(args, expected):
    assert fpc.occ_symbol(*args) == expected


# ── Cancels are dropped before anything is summed ──────────────────────────

def _fake_tape(monkeypatch, rows):
    monkeypatch.setattr(fpc, "API_KEY", "unit-test-key")
    monkeypatch.setattr(fpc, "_fetch_raw", lambda occ, a, b: rows)


def test_cancelled_prints_never_reach_the_caller(monkeypatch):
    _fake_tape(monkeypatch, [
        {"sip_timestamp": 1, "price": 10.0, "size": 100, "conditions": [227]},
        {"sip_timestamp": 2, "price": 10.0, "size": 900, "conditions": [206]},
        {"sip_timestamp": 3, "price": 10.0, "size": 100, "conditions": [208]},
    ])
    prints = fpc.contract_prints("NVDA", "C", 950, "6/18/2027", "2026-12-01")
    assert len(prints) == 2                      # the 206 is gone, the 208 stays
    assert sum(p["size"] for p in prints) == 200


def test_premium_is_size_times_price_times_one_hundred(monkeypatch):
    _fake_tape(monkeypatch, [
        {"sip_timestamp": 1, "price": 31.25, "size": 400, "conditions": [227]},
    ])
    prints = fpc.contract_prints("NVDA", "C", 950, "6/18/2027", "2026-12-01")
    assert prints[0]["premium"] == pytest.approx(1_250_000.0)


# ── The summary the band renders ───────────────────────────────────────────

def test_the_summary_reports_premium_share_not_just_a_count(monkeypatch):
    """⭐ Premium is the starker number and the one the alert itself quotes. One
    big leg among many small prints is 25% of the count and most of the money."""
    _fake_tape(monkeypatch, [
        {"sip_timestamp": 1, "price": 1.0, "size": 10, "conditions": [227]},
        {"sip_timestamp": 2, "price": 1.0, "size": 10, "conditions": [227]},
        {"sip_timestamp": 3, "price": 1.0, "size": 10, "conditions": [227]},
        {"sip_timestamp": 4, "price": 100.0, "size": 100, "conditions": [246]},
    ])
    s = fpc.summarize(fpc.contract_prints("NVDA", "C", 950, "6/18/2027", "2026-12-01"))
    assert s["prints"] == 4 and s["ml_prints"] == 1
    assert s["ml_premium_pct"] == pytest.approx(99.7, abs=0.1)
    assert s["ml_size_pct"] == pytest.approx(76.9, abs=0.1)


def test_an_empty_day_is_zeroes_not_none(monkeypatch):
    """A contract that simply did not trade is a real answer and must read
    differently from a vendor failure."""
    _fake_tape(monkeypatch, [])
    s = fpc.summarize(fpc.contract_prints("NVDA", "C", 950, "6/18/2027", "2026-12-01"))
    assert s is not None and s["prints"] == 0 and s["ml_premium_pct"] == 0.0


def test_summarize_passes_none_through():
    assert fpc.summarize(None) is None


# ── Fail soft, every path ──────────────────────────────────────────────────

def test_no_key_means_none(monkeypatch):
    monkeypatch.setattr(fpc, "API_KEY", "")
    assert fpc.enabled() is False
    assert fpc.contract_prints("NVDA", "C", 950, "6/18/2027", "2026-12-01") is None


def test_a_vendor_failure_is_none_not_a_partial_day(monkeypatch):
    """⛔ A partial day UNDERSTATES the multi-leg share, which is the one
    direction that matters: it would clear a spread-heavy contract."""
    monkeypatch.setattr(fpc, "API_KEY", "unit-test-key")
    monkeypatch.setattr(fpc, "_fetch_raw", lambda occ, a, b: None)
    assert fpc.contract_prints("NVDA", "C", 950, "6/18/2027", "2026-12-01") is None


@pytest.mark.parametrize("args", [
    ("NVDA", "C", None, "6/18/2027", "2026-12-01"),
    ("NVDA", "C", 950, "not-a-date", "2026-12-01"),
    ("NVDA", "C", 950, "6/18/2027", "nonsense"),
])
def test_an_unreadable_request_is_none_not_a_crash(monkeypatch, args):
    monkeypatch.setattr(fpc, "API_KEY", "unit-test-key")
    monkeypatch.setattr(fpc, "_fetch_raw", lambda occ, a, b: [])
    assert fpc.contract_prints(*args) is None


# ── The fallback the band uses when the tape cannot be read ────────────────

@pytest.mark.parametrize("value,expected", [
    ("ML/", True), ("ML/SWEEP", True), ("ml/sweep", True),
    ("SWEEP", False), ("BLOCK", False), ("", False), (None, False),
])
def test_cluster_tag_fallback(value, expected):
    assert fpc.cluster_is_multi_leg(value) is expected


# ── The cache is keyed on the contract AND the day ─────────────────────────

def test_the_cache_does_not_serve_one_day_for_another(monkeypatch):
    calls = []
    monkeypatch.setattr(fpc, "API_KEY", "unit-test-key")

    def fake(occ, a, b):
        calls.append((occ, a, b))
        return [{"sip_timestamp": 1, "price": 1.0, "size": 1, "conditions": [227]}]

    monkeypatch.setattr(fpc, "_fetch_raw", fake)
    fpc.contract_prints("NVDA", "C", 950, "6/18/2027", "2026-12-01")
    fpc.contract_prints("NVDA", "C", 950, "6/18/2027", "2026-12-01")
    assert len(calls) == 1, "second read of the same day should be cached"
    fpc.contract_prints("NVDA", "C", 950, "6/18/2027", "2026-11-28")
    assert len(calls) == 2, "a different day must not be served from cache"
    fpc.contract_prints("NVDA", "P", 950, "6/18/2027", "2026-12-01")
    assert len(calls) == 3, "a different contract must not be served from cache"


def test_the_whole_et_day_is_covered_not_just_the_session():
    """⭐ Condition 248 exists, so a 09:30-16:00 window would silently drop the
    extended-hours prints this module is partly here to identify."""
    start, end = fpc._et_day_bounds_ns("2026-12-01")
    assert (end - start + 1) == 24 * 3600 * 10**9
