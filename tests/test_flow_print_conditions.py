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


# ===========================================================================
# 7. Side and type — the two columns the receipt exists for
# ===========================================================================
#
# ⛔⛔ WHY THIS SECTION EXISTS. The drill-down link was shipped with neither
# column, on the belief that both needed `flow.db` and therefore the worker's
# volume. ONE of those was true. `type` was already sitting on every print,
# put there by `classify()` when the tape was read; and `side` needs a
# consolidated-NBBO lookup, which any service with the vendor key can make.
# A feature was deferred for a month on an assumption nobody re-checked, so
# these rails pin the two facts that made it wrong.


def test_side_reads_each_rung_off_the_quote():
    """⛔ The five rungs, at their exact boundaries."""
    assert fpc.classify_side(1.10, 1.00, 1.05) == "AA"   # through the ask
    assert fpc.classify_side(1.05, 1.00, 1.05) == "A"    # exactly the ask
    assert fpc.classify_side(1.02, 1.00, 1.05) == "MID"  # inside the spread
    assert fpc.classify_side(1.00, 1.00, 1.05) == "B"    # exactly the bid
    assert fpc.classify_side(0.90, 1.00, 1.05) == "BB"   # through the bid


def test_a_cent_price_that_round_trips_is_still_at_the_ask():
    """⛔ THE FLOAT TRAP, and it is not hypothetical.

    Option prices are quoted in cents and arrive as JSON floats, so 11.45 can
    come back as 11.449999999999999. On a strict `==` that print reads MID,
    and at-the-ask premium silently becomes "between the quotes" -- which is
    the difference between a reader seeing accumulation and seeing noise.
    """
    at_ask, ask = 11.4499995, 11.45
    at_bid, bid = 11.3000005, 11.30
    # ⛔⛔ THE CONTROL, and it is the whole test. `11.449999999999999` parses to
    # the SAME double as `11.45`, so an assertion written with it passes under a
    # strict `==` and proves nothing. This pins that the two values really are
    # different doubles, inside the tolerance -- without it the rail silently
    # degrades to a tautology, which is exactly what the mutation run caught.
    assert at_ask != ask and abs(ask - at_ask) < fpc._TICK_EPS
    assert at_bid != bid and abs(at_bid - bid) < fpc._TICK_EPS
    assert fpc.classify_side(at_ask, bid, ask) == "A"
    assert fpc.classify_side(at_bid, bid, ask) == "B"


def test_an_unquoted_print_is_None_and_NOT_mid():
    """⛔ None and MID are different claims.

    MID says "we read the book and the print landed between the quotes".
    None says "there is no usable book here". Collapsing them would let the
    ladder count unpriced premium as genuinely ambiguous.
    """
    assert fpc.classify_side(1.02, 0, 1.05) is None       # no bid
    assert fpc.classify_side(1.02, 1.00, 0) is None       # no ask
    assert fpc.classify_side(1.02, 1.10, 1.05) is None    # crossed book
    assert fpc.classify_side(None, 1.00, 1.05) is None
    assert fpc.classify_side(1.02, "x", 1.05) is None
    # ...and the control: a sound book on the same inputs DOES answer.
    assert fpc.classify_side(1.02, 1.00, 1.05) == "MID"


def test_a_spread_leg_that_swept_is_a_SPREAD_not_a_SWEEP():
    """⛔ SPREAD WINS, and this is the misread the receipt exists to stop.

    A multi-leg print can carry the ISO marker too. Calling it a SWEEP hands
    the reader a directional word for a print that is not a directional bet.
    """
    both = {"is_multi_leg": True, "is_iso": True}
    assert fpc.print_type(both) == "SPREAD"
    # The control: drop the multi-leg tag and the SAME print is a sweep.
    assert fpc.print_type({"is_multi_leg": False, "is_iso": True}) == "SWEEP"
    assert fpc.print_type({"is_multi_leg": False, "is_iso": False}) == "BLOCK"


def _mp(ns, price, size, exchange, **tags):
    """A print with an EXCHANGE on it, for the breadth ladder."""
    return _p(ns, price, size, exchange=exchange, **tags)


def test_a_CROSS_VENUE_burst_is_a_SWEEP_even_with_no_ISO_MARKER():
    """⛔⛔ THE CRM DEFECT, 2026-12-14, pinned.

    The card said SWEEP and the receipt said Block about the SAME order -- 61
    fills, one price, one burst -- because `print_type` is a per-print reading
    that knows only the ISO marker, and most real sweeps never carry 219. The
    venue count is what says "this is one order crossing the market", and no
    single fill can carry it.
    """
    g = [_mp(_ns(10.0 + i * 0.01), 7.45, 60, exchange=venue)
         for i, venue in enumerate((301, 302, 303, 304, 305))]
    assert fpc.cluster_type(g) == "SWEEP"
    # ...and the CONTROL: the very same prints on ONE venue are a block, so the
    # rail cannot pass by calling everything a sweep.
    one = [_mp(_ns(10.0 + i * 0.01), 7.45, 60, exchange=301) for i in range(5)]
    assert fpc.cluster_type(one) == "BLOCK"


def test_BREADTH_BEATS_a_stray_SINGLE_LEG_print_at_four_venues():
    """⛔ STEP 3 OF THE LADDER, and the HUBS 7/8 case it was written for.

    A 227-231 print bucketed into a wide sweep used to short-circuit the whole
    event to BLOCK before breadth was ever tested. Four venues wins; three does
    not, because a genuine 1-2 venue block marked single-leg must stay a block.
    """
    wide = [_mp(_ns(10.0), 7.45, 100, exchange=v) for v in (1, 2, 3, 4)]
    wide[0]["is_single_leg"] = True
    assert fpc.cluster_type(wide) == "SWEEP"

    narrow = [_mp(_ns(10.0), 7.45, 100, exchange=v) for v in (1, 2, 3)]
    narrow[0]["is_single_leg"] = True
    assert fpc.cluster_type(narrow) == "BLOCK", \
        "a single-leg code must still win under the breadth override"


def test_the_cluster_ladder_MATCHES_the_alert_step_for_step():
    """⛔⛔ THE WHOLE POINT IS AGREEMENT WITH THE CARD, so the order is pinned.

    `massive_processor._aggregate` is the classifier that produced the word on
    the Discord card. Its five steps, in its order, with the two constants that
    tune them -- drift here and the receipt starts arbitrating the card on an
    accident rather than a finding.
    """
    assert fpc.SWEEP_BREADTH_OVERRIDE == 4
    assert fpc.ML_MIN_SIZE_FRAC == 0.20

    # 1. multi-leg by SIZE wins over everything, including an ISO marker...
    ml = [_mp(_ns(10.0), 7.45, 900, exchange=1, is_multi_leg=True, is_iso=True),
          _mp(_ns(10.1), 7.45, 100, exchange=2)]
    assert fpc.cluster_type(ml) == "SPREAD"
    # ...but a SLIVER of multi-leg does NOT hijack a sweep (the AVGO 10/2 case)
    sliver = [_mp(_ns(10.0), 7.45, 16, exchange=1, is_multi_leg=True),
              _mp(_ns(10.1), 7.45, 1891, exchange=2, is_iso=True)]
    assert fpc.cluster_type(sliver) == "SWEEP"
    # 2. the ISO marker, on one venue, with no breadth to help it
    assert fpc.cluster_type([_mp(_ns(10.0), 7.45, 10, exchange=1,
                                 is_iso=True)]) == "SWEEP"
    # 4. a single-leg code, under four venues, is a BLOCK...
    marked = [_mp(_ns(10.0), 7.45, 10, exchange=v) for v in (1, 2)]
    assert all(p["is_single_leg"] for p in marked), "control: the code is on them"
    assert fpc.cluster_type(marked) == "BLOCK"
    # 5. ...and ONLY with no such code does breadth alone decide. ⚠ `_p` puts
    # `is_single_leg` on every print, so step 4 would answer first and this step
    # would never run -- the fallback has to be reached deliberately to be tested.
    two = [_mp(_ns(10.0), 7.45, 10, exchange=v, is_single_leg=False)
           for v in (1, 2)]
    assert fpc.cluster_type(two) == "SWEEP"
    assert fpc.cluster_type([_mp(_ns(10.0), 7.45, 10, exchange=1,
                                 is_single_leg=False)]) == "BLOCK"


def test_an_UNATTRIBUTED_print_cannot_fake_exchange_BREADTH():
    """⚠ `None` is a perfectly good member of a `set` and a terrible venue.

    Two prints with no exchange on them would otherwise count as a breadth of
    one, and one real venue plus one unattributed print as a breadth of two --
    which is the fallback step's whole threshold, reached on nothing.
    """
    # ⚠ `is_single_leg=False` throughout, or step 4 answers BLOCK first and the
    # rail passes without ever reaching the breadth count it exists to check.
    blind = [_mp(_ns(10.0), 7.45, 10, exchange=None, is_single_leg=False),
             _mp(_ns(10.1), 7.45, 10, exchange=None, is_single_leg=False)]
    assert fpc.cluster_type(blind) == "BLOCK"
    mixed = [_mp(_ns(10.0), 7.45, 10, exchange=1, is_single_leg=False),
             _mp(_ns(10.1), 7.45, 10, exchange=None, is_single_leg=False)]
    assert fpc.cluster_type(mixed) == "BLOCK"
    # the control: swap the unattributed print for a REAL second venue and the
    # same shape sweeps, so the rail cannot pass by answering BLOCK to anything.
    real = [_mp(_ns(10.0), 7.45, 10, exchange=1, is_single_leg=False),
            _mp(_ns(10.1), 7.45, 10, exchange=2, is_single_leg=False)]
    assert fpc.cluster_type(real) == "SWEEP"


def test_an_ISO_fill_does_not_SHATTER_the_order_it_belongs_to():
    """⛔⛔ WHY THE CLUSTER KEY STOPPED CARRYING THE TYPE WORD.

    Keying the grouping on SWEEP-or-BLOCK decided the answer before the group
    existed: one ISO-marked fill among its unmarked siblings opened a second
    cluster, reporting a SWEEP of 1 beside a BLOCK of 60 where the tape holds
    one routed order. A SPREAD leg still splits, because that really is a
    different order.
    """
    g = [_mp(_ns(10.0), 7.45, 100, exchange=1),
         _mp(_ns(10.001), 7.45, 100, exchange=2, is_iso=True),
         _mp(_ns(10.002), 7.45, 100, exchange=3)]
    cl = fpc.cluster_prints(g)
    assert len(cl) == 1, "the ISO fill opened a second row"
    assert cl[0]["count"] == 3 and cl[0]["size"] == 300
    assert cl[0]["type"] == "SWEEP", "the group's own ladder never ran"
    assert cl[0]["venues"] == 3


def test_a_cluster_is_typed_by_the_GROUP_not_by_its_first_print():
    """⛔ The row shows one word for the whole order, so it is the ORDER's."""
    g = [_mp(_ns(10.0), 7.45, 100, exchange=v) for v in (1, 2, 3, 4, 5)]
    assert fpc.print_type(g[0]) == "BLOCK", "control: each fill reads BLOCK alone"
    assert fpc.cluster_prints(g)[0]["type"] == "SWEEP"


def _rblx_walk():
    """The owner's RBLX $77.5 CALL 1/15/27 order of 2026-12-14, 14:43:21-22.

    One smart-routed order walking 2.75 -> 2.85 in about a second. Sizes and
    prices are the ones the receipt printed; the venue spread is what a walk of
    that shape has to be, since no one exchange shows six price levels at once.
    ⭐ NOT ONE of these fills carries the ISO marker, which is the normal case:
    219 is rare and breadth is what actually identifies a sweep.
    """
    return [
        _mp(_ns(21.0), 2.73, 14, exchange=1),
        _mp(_ns(21.1), 2.74, 14, exchange=2),
        _mp(_ns(21.2), 2.75, 214, exchange=3),
        _mp(_ns(21.6), 2.78, 245, exchange=4),
        _mp(_ns(21.8), 2.81, 78, exchange=2),
        _mp(_ns(22.0), 2.85, 3435, exchange=5),
    ]


def test_a_WALKED_SWEEP_carries_ONE_WORD_across_its_price_rungs():
    """⛔⛔ THE RBLX DEFECT, 2026-12-14, pinned.

    Ten rows on the page, ten reading "Block", and SIX of the ten were this one
    order shown six times. Each rung alone is one or two venues, so the breadth
    ladder -- which fixed CRM the same morning -- cannot save it: a rung is not
    an order. The type has to be read off the burst.
    """
    out = fpc.cluster_prints(_rblx_walk())
    assert [r["type"] for r in out] == ["SWEEP"] * 6
    assert all(not r["type"] == "BLOCK" for r in out)


def test_the_PRICE_COLUMN_still_splits_so_no_row_INVENTS_a_price():
    """⛔ The fix moves the WORD up a level, never the price.

    Reporting the walk as one row at its weighted average 2.8395 would put a
    number on the page that nobody traded at. Six rungs, six real prices.
    """
    out = fpc.cluster_prints(_rblx_walk())
    assert len(out) == 6, "the price split is deliberate and survives"
    assert sorted(round(r["price"], 4) for r in out) == [
        2.73, 2.74, 2.75, 2.78, 2.81, 2.85]
    assert all(abs(r["price"] - 2.8395) > 1e-3 for r in out if r["size"] != 3435)


def test_the_SIDE_breakdown_is_UNTOUCHED_by_the_type_fix():
    """⛔ Owner's ruling, 2026-12-14: "the details is showing the side".

    Side is read per FILL against the quote at that fill's own instant, and it
    reads correctly today. The burst fix deliberately leaves row boundaries --
    and therefore every side number on the page -- exactly where they were.
    """
    tape = [_mp(_ns(21.2), 2.75, 100, exchange=3, side="AA"),
            _mp(_ns(21.3), 2.75, 25, exchange=4, side="A"),
            _mp(_ns(22.0), 2.85, 3435, exchange=5, side="MID")]
    out = fpc.cluster_prints(tape)
    rung = next(r for r in out if round(r["price"], 2) == 2.75)
    assert rung["sides"] == {"AA": 100, "A": 25}
    assert rung["side"] == "AA"
    assert next(r for r in out if r["size"] == 3435)["side"] == "MID"


def test_a_LONE_BLOCK_is_STILL_a_BLOCK_when_nothing_swept_beside_it():
    """⛔ The control that stops this becoming "everything is a sweep now".

    A big print alone on one venue is the thing the word BLOCK is FOR.
    """
    assert fpc.cluster_prints([_mp(_ns(5.0), 2.85, 3435, exchange=5)])[0]["type"] \
        == "BLOCK"
    two_prices_one_venue = [_mp(_ns(5.0), 2.80, 100, exchange=5),
                            _mp(_ns(5.2), 2.85, 100, exchange=5)]
    assert [r["type"] for r in fpc.cluster_prints(two_prices_one_venue)] \
        == ["BLOCK", "BLOCK"]


def test_a_LATER_UNRELATED_order_cannot_LEND_its_breadth():
    """⛔⛔ The burst window is what keeps the word honest.

    RBLX's own receipt holds a 46-lot order at 14:07:06 and an 89-lot at
    14:07:37 -- thirty seconds apart, two different orders. If the burst ran on
    without closing, a quiet block would inherit a sweep's venue count from
    across the session and the fix would be worse than the defect.
    """
    tape = _rblx_walk() + [_mp(_ns(90.0), 2.48, 89, exchange=1)]
    out = fpc.cluster_prints(tape)
    lone = next(r for r in out if r["size"] == 89)
    assert lone["type"] == "BLOCK"
    assert lone["venues"] == 1
    assert all(r["type"] == "SWEEP" for r in out if r is not lone)


def test_an_ORDER_BURST_ignores_price_but_still_splits_SPREAD_from_OUTRIGHT():
    """⛔ Price out of the key, spread-or-not still in it.

    `massive_processor` Fix 3 (2026-07-03) took price out and kept the window;
    a spread leg and an outright at one instant are still two orders.
    """
    tape = [_mp(_ns(1.0), 2.75, 10, exchange=1),
            _mp(_ns(1.1), 2.85, 10, exchange=2),
            _mp(_ns(1.2), 2.90, 10, exchange=3, is_multi_leg=True,
                is_single_leg=False)]
    bursts = fpc._order_bursts(tape, fpc.CLUSTER_WINDOW_NS)
    assert len(bursts) == 2
    assert [len(b) for b in bursts] == [2, 1]
    assert sorted(p["price"] for p in bursts[0]) == [2.75, 2.85]


def test_a_RUNG_is_typed_by_the_burst_holding_MOST_of_its_size():
    """⚠️ A rung can straddle a burst boundary, so the tie-break is pinned.

    Both windows are anchored on their own first print, so a rung that opens
    late in one burst can run into the next. The row is typed by the burst
    carrying most of its SIZE -- never by dict order, which would make the word
    depend on the order the tape happened to arrive in.
    """
    w = fpc.CLUSTER_WINDOW_NS
    # burst A opens at t=0 and closes at t=w; the 9.00 rung opens inside it
    # with 1 lot and carries 500 more lots into burst B.
    tape = [_mp(0, 8.00, 50, exchange=1),
            _mp(int(w * 0.9), 9.00, 1, exchange=1),
            _mp(int(w * 1.5), 9.00, 500, exchange=2),
            _mp(int(w * 1.6), 9.50, 10, exchange=3),
            _mp(int(w * 1.7), 9.60, 10, exchange=4),
            _mp(int(w * 1.8), 9.70, 10, exchange=5)]
    out = fpc.cluster_prints(tape)
    rung = next(r for r in out if r["size"] == 501)
    assert rung["type"] == "SWEEP", "501 lots of it sat in the four-venue burst"
    assert next(r for r in out if r["size"] == 50)["type"] == "BLOCK"


def test_the_RECEIPT_and_the_ALERT_now_agree_about_a_walked_order():
    """⛔⛔ The whole point: one order, one word, on both surfaces.

    `massive_processor._aggregate` types the RBLX burst SWEEP on breadth alone
    (5 venues, no ISO). This pins that the receipt reaches the same verdict from
    the same tape, which is the only thing that makes the drill-down credible.
    """
    burst = _rblx_walk()
    assert fpc.cluster_type(burst) == "SWEEP"
    assert len({p["exchange"] for p in burst}) >= fpc.SWEEP_BREADTH_OVERRIDE
    assert not any(p.get("is_iso") for p in burst), "no 219 anywhere, as on the tape"
    assert {r["type"] for r in fpc.cluster_prints(burst)} == {"SWEEP"}


def test_type_needs_no_vendor_call_at_all(monkeypatch):
    """⭐ The fact that made the deferral wrong: type is already on the print."""
    def explode(*a, **k):  # pragma: no cover - the point is it is never hit
        raise AssertionError("print_type must not reach the vendor")
    monkeypatch.setattr(fpc, "_http_json", explode)
    assert fpc.print_type({"is_iso": True}) == "SWEEP"


def _p(ns, price, size, **tags):
    row = {"ts_ns": ns, "price": price, "size": size,
           "premium": size * price * 100.0,
           "is_multi_leg": False, "is_iso": False, "is_single_leg": True,
           "is_extended_hours": False}
    row.update(tags)
    return row


def test_the_lookup_budget_is_spent_on_the_BIGGEST_prints_not_the_first(monkeypatch):
    """⛔⛔ THE DEFECT THIS WHOLE CHANGE IS ABOUT.

    On the measured NVDA 150C session (2026-12-04) 42.5% of the 3,644 rows are
    size-1 prints carrying 2.9% of the premium, and they come FIRST because the
    vendor returns the tape in time order. A budget spent on the first N is
    spent entirely on pre-market one-lots, and the prints a member opened the
    receipt to understand get no side at all.
    """
    fpc._SIDE_CACHE.clear()
    asked = []

    def fake_quote(occ, ns):
        asked.append(ns)
        return (1.00, 1.05)

    monkeypatch.setattr(fpc, "_fetch_quote_at", fake_quote)
    monkeypatch.setattr(fpc, "API_KEY", "test-key")

    early_small = [_p(1_000 + i, 0.01, 1) for i in range(10)]
    late_big = [_p(9_000 + i, 2.00, 500) for i in range(2)]
    out = fpc.annotate(early_small + late_big, "O:X", "2026-12-04", cap=2)

    assert sorted(asked) == [9_000, 9_001], (
        "the budget went to the first prints by time, not the biggest by premium")
    assert [r["side"] for r in out[-2:]] == ["AA", "AA"]
    assert all(r["side"] is None for r in out[:10])


def test_two_prints_at_one_instant_share_one_quote_lookup(monkeypatch):
    """⭐ A quote is a property of an INSTANT, so the fetch keys on ns.

    The real session has repeated timestamps (three prints at 11:22:01). Paying
    per ROW would buy the same answer three times.
    ⛔ But they must still be sided INDIVIDUALLY: same book, different prices.
    """
    fpc._SIDE_CACHE.clear()
    calls = []
    monkeypatch.setattr(fpc, "_fetch_quote_at",
                        lambda occ, ns: (calls.append(ns), (1.00, 1.05))[1])
    monkeypatch.setattr(fpc, "API_KEY", "test-key")

    rows = [_p(7_777, 1.10, 100), _p(7_777, 0.90, 100)]
    out = fpc.annotate(rows, "O:X", "2026-12-04", cap=10)

    assert calls == [7_777], "one instant must cost one lookup"
    assert [r["side"] for r in out] == ["AA", "BB"], (
        "prints sharing a timestamp must still be priced on their own price")


def test_a_cache_built_with_a_smaller_budget_is_a_MISS(monkeypatch):
    """⚠️ Reusing it would hand the extra rows `side: None` and call it an answer."""
    fpc._SIDE_CACHE.clear()
    n = {"calls": 0}

    def fake_quote(occ, ns):
        n["calls"] += 1
        return (1.00, 1.05)

    monkeypatch.setattr(fpc, "_fetch_quote_at", fake_quote)
    monkeypatch.setattr(fpc, "API_KEY", "test-key")
    rows = [_p(100 + i, 1.00, 10 + i) for i in range(6)]

    fpc.annotate(rows, "O:X", "2026-12-04", cap=2)
    first = n["calls"]
    fpc.annotate(rows, "O:X", "2026-12-04", cap=2)
    assert n["calls"] == first, "the same budget must hit the cache"
    fpc.annotate(rows, "O:X", "2026-12-04", cap=5)
    assert n["calls"] > first, "a LARGER budget must re-read, not reuse a short cache"


def test_a_vendor_failure_costs_the_column_and_never_the_page(monkeypatch):
    """⭐ Fails soft. The receipt is still a receipt without a Side column."""
    fpc._SIDE_CACHE.clear()

    def boom(occ, ns):
        raise RuntimeError("vendor down")

    monkeypatch.setattr(fpc, "_fetch_quote_at", boom)
    monkeypatch.setattr(fpc, "API_KEY", "test-key")
    out = fpc.annotate([_p(1, 1.0, 10)], "O:X", "2026-12-04", cap=5)
    assert out is not None and len(out) == 1
    assert out[0]["side"] is None
    assert out[0]["type"] == "BLOCK", "type survives a vendor outage: it needs no vendor"


def test_only_AA_and_BB_are_graded_as_direction():
    """⛔⛔ THE HOUSE RULE, pinned.

    At-the-bid is not automatically a sell and at-the-ask is not automatically a
    buy. On the measured session 43% of the priced premium went off AT the ask
    and 38% between the quotes: a page that folded `A` into "bullish" would
    report roughly four times the conviction the tape supports.
    """
    rows = [
        dict(side="AA", premium=100.0), dict(side="A", premium=1000.0),
        dict(side="MID", premium=1000.0), dict(side="B", premium=500.0),
        dict(side="BB", premium=50.0), dict(side=None, premium=9_999.0),
    ]
    sm = fpc.side_summary(rows)
    assert sm["graded_premium"] == 150.0, "graded must be AA + BB and nothing else"
    assert sm["ambiguous_premium"] == 2500.0
    assert sm["sided_prints"] == 5, "a print with no side is not a sided print"
    assert sm["sided_premium"] == 2650.0, "an unsided print contributes no premium"


# ── 8. A fill is not a print: clustering ───────────────────────────────────


def _ns(sec: float) -> int:
    return int(sec * 1_000_000_000)


def test_one_order_split_across_venues_is_ONE_row():
    """⛔⛔ THE DEFECT THIS SECTION IS ABOUT.

    The three 11:22:01 prints on the measured NVDA 150C session are visibly one
    3,999-lot order at 9.56. Listed separately they report the same order three
    times and each third of it competes with whole orders elsewhere in the
    ranking.
    """
    cl = fpc.cluster_prints([_p(_ns(100.000), 9.56, 1599),
                             _p(_ns(100.004), 9.56, 1200),
                             _p(_ns(100.009), 9.56, 1200)])
    assert len(cl) == 1
    assert cl[0]["size"] == 3999
    assert cl[0]["count"] == 3


def test_the_SAME_SECOND_is_not_the_rule_and_would_miss_that_order():
    """⚠️ Measured: those three prints carry different nanosecond stamps.

    A reader asking for "the same second" means this group; an implementation
    that compares stamps for equality does not produce it. The control is the
    point of the test: the stamps really are distinct.
    """
    rows = [_p(_ns(100.000), 9.56, 1599),
            _p(_ns(100.004), 9.56, 1200)]
    assert rows[0]["ts_ns"] != rows[1]["ts_ns"]      # control
    assert len(fpc.cluster_prints(rows)) == 1


def test_the_window_runs_from_the_FIRST_print_so_a_drizzle_cannot_chain():
    """⛔ Chaining off the PREVIOUS print never closes the cluster.

    Four prints 1.5s apart each sit inside a 2s window of their predecessor, so
    a previous-anchored implementation merges all four into one cluster
    spanning 4.5 seconds and would keep going all session.
    """
    rows = [_p(_ns(t), 9.50, 10) for t in (0, 1.5, 3.0, 4.5)]
    cl = fpc.cluster_prints(rows)
    assert len(cl) > 1, "a 4.5s span collapsed into one cluster: chaining"
    assert all(c["end_ns"] - c["ts_ns"] <= fpc.CLUSTER_WINDOW_NS for c in cl)


def test_a_different_PRICE_in_the_same_breath_is_a_different_row():
    """⛔ Otherwise `price` is an average nobody traded at."""
    cl = fpc.cluster_prints([_p(_ns(10.0), 9.56, 100),
                             _p(_ns(10.001), 9.65, 100)])
    assert len(cl) == 2


def test_a_SPREAD_leg_never_merges_into_an_outright_BLOCK():
    cl = fpc.cluster_prints([
        _p(_ns(10.0), 9.56, 100),
        _p(_ns(10.001), 9.56, 100, is_multi_leg=True, is_single_leg=False)])
    assert len(cl) == 2
    assert {c["type"] for c in cl} == {"BLOCK", "SPREAD"}


def test_SIDE_does_not_split_a_cluster_and_the_split_is_reported():
    """⛔ One sweep crosses venues whose quotes differ, so its own shards
    classify AA on one and A on another. Splitting on side would shatter the
    order this function exists to reassemble."""
    cl = fpc.cluster_prints([_p(_ns(10.0), 9.50, 1296, side="AA"),
                             _p(_ns(10.001), 9.50, 500, side="A")])
    assert len(cl) == 1
    assert cl[0]["mixed"] is True
    assert cl[0]["sides"] == {"AA": 1296, "A": 500}
    assert cl[0]["side"] == "AA", "dominant is by SIZE"


def test_the_dominant_side_is_by_SIZE_not_by_how_many_prints():
    """One 1,000-lot at the ask outweighs nine 1-lots at the bid."""
    rows = [_p(_ns(10.0), 9.50, 1000, side="A")]
    rows += [_p(_ns(10.0 + i / 1000), 9.50, 1, side="B") for i in range(1, 10)]
    cl = fpc.cluster_prints(rows)
    assert len(cl) == 1
    assert cl[0]["side"] == "A"


def test_clustering_invents_no_premium_and_loses_none():
    """⛔ The rollup is a regrouping, not a recalculation."""
    rows = [_p(_ns(i / 10), 9.50 + (i % 3) / 100, 10 + i) for i in range(60)]
    cl = fpc.cluster_prints(rows)
    assert sum(c["size"] for c in cl) == sum(r["size"] for r in rows)
    assert round(sum(c["premium"] for c in cl), 6) == round(
        sum(r["premium"] for r in rows), 6)


def test_every_cluster_is_SINGLE_PRICED_so_its_price_is_not_an_average():
    """⛔ The invariant that makes the Price column honest.

    Price is part of the grouping key, so a cluster cannot span two prices and
    the column never shows a number nobody traded at. This is the rail that
    fails if price is ever dropped from the key for a tidier rollup.
    """
    rows = [_p(_ns(10.0), 9.50, 100), _p(_ns(10.0005), 9.65, 100),
            _p(_ns(10.001), 9.50, 100)]
    cl = fpc.cluster_prints(rows)
    for c in cl:
        prices = {round(float(r["price"]), 4) for r in rows
                  if abs(float(r["price"]) - c["price"]) < 1e-6}
        assert len(prices) == 1
    assert {round(c["price"], 2) for c in cl} == {9.50, 9.65}
    assert sum(c["size"] for c in cl) == 300


def test_an_empty_tape_clusters_to_nothing_and_None_stays_None():
    assert fpc.cluster_prints([]) == []
    assert fpc.cluster_prints(None) is None


# ── 9. When the money traded ───────────────────────────────────────────────

def _et(h, m, s=0, day=4):
    """An ET wall-clock instant on the measured session, as epoch ns."""
    from datetime import datetime
    from zoneinfo import ZoneInfo
    return int(datetime(2026, 12, day, h, m, s,
                        tzinfo=ZoneInfo("America/New_York")).timestamp() * 1e9)


def test_the_QUIET_buckets_are_emitted_or_the_spike_stops_looking_isolated():
    """⛔⛔ THE DEFECT THIS SECTION IS ABOUT.

    On the measured 4 Dec NVDA session 60% of the premium landed in ONE quarter
    hour. If `bucket_premium` returned only the buckets that had prints, 11:15
    would sit directly beside 14:45 and the chart would draw two comparable bars
    an inch apart -- a busy session. The isolation IS the finding, so the quiet
    buckets have to take up their real width.
    """
    rows = [_p(_et(11, 22), 9.56, 4000), _p(_et(14, 45), 1.00, 100)]
    b = fpc.bucket_premium(rows)
    assert [x["label"] for x in b][:2] == ["11:15", "11:30"]
    assert b[-1]["label"] == "14:45"
    # 11:15 through 14:45 inclusive at 15 minutes is 15 slots, 13 of them empty
    assert len(b) == 15
    assert sum(1 for x in b if x["prints"] == 0) == 13
    # and the empty ones are really empty, not a repeat of the neighbour
    assert all(x["premium"] == 0.0 and x["size"] == 0
               for x in b if x["prints"] == 0)


def test_a_bucket_boundary_is_the_WALL_CLOCK_not_the_first_print():
    """⛔ The label under the chart has to be a real clock time.

    Anchoring on the first print would slide every boundary by however many
    seconds into the session the first trade happened to land, so a chart of a
    session that opened at 09:31:07 would be labelled 09:31, 09:46, 10:01.
    """
    b = fpc.bucket_premium([_p(_et(9, 31, 7), 1.0, 10),
                            _p(_et(10, 2, 55), 1.0, 10)])
    assert [x["label"] for x in b] == ["09:30", "09:45", "10:00"]


def test_every_dollar_on_the_tape_lands_in_exactly_one_bucket():
    """⛔ This page exists to account for the premium, so none may evaporate.

    Verified against the real session too: summarize() and bucket_premium()
    agree to the cent on $51.35M, 53,463 contracts and 3,645 prints.
    """
    rows = [_p(_et(9, 44, 59), 2.0, 11), _p(_et(9, 45, 0), 3.0, 7),
            _p(_et(9, 59, 59), 4.0, 5), _p(_et(13, 0, 1), 5.0, 3)]
    b = fpc.bucket_premium(rows)
    assert sum(x["premium"] for x in b) == sum(r["premium"] for r in rows)
    assert sum(x["size"] for x in b) == sum(r["size"] for r in rows)
    assert sum(x["prints"] for x in b) == len(rows)


def test_a_print_one_SECOND_before_the_boundary_is_in_the_earlier_bucket():
    """The off-by-one that would quietly move premium between two bars."""
    b = fpc.bucket_premium([_p(_et(9, 44, 59), 2.0, 11), _p(_et(9, 45, 0), 3.0, 7)])
    by = {x["label"]: x for x in b}
    assert by["09:30"]["prints"] == 1 and by["09:30"]["premium"] == 2.0 * 11 * 100
    assert by["09:45"]["prints"] == 1 and by["09:45"]["premium"] == 3.0 * 7 * 100


def test_the_bucket_size_is_a_PARAMETER_and_the_boundaries_follow_it():
    b = fpc.bucket_premium([_p(_et(10, 7), 1.0, 10), _p(_et(10, 52), 1.0, 10)],
                           minutes=30)
    assert [x["label"] for x in b] == ["10:00", "10:30"]
    # ⚠️ A 5-minute grid over the same two prints must not reuse the 30-minute
    # answer: the floor is recomputed, never cached off the default.
    b5 = fpc.bucket_premium([_p(_et(10, 7), 1.0, 10), _p(_et(10, 52), 1.0, 10)],
                            minutes=5)
    assert b5[0]["label"] == "10:05" and b5[-1]["label"] == "10:50"


def test_a_print_with_NO_timestamp_cannot_invent_a_bucket_at_the_epoch():
    """⛔ A ts_ns of 0 is 1970, and one of those would stretch the series to

    tens of thousands of buckets and flatten every real bar to a hairline.
    """
    b = fpc.bucket_premium([_p(0, 9.0, 100), _p(_et(11, 22), 9.0, 100)])
    assert len(b) == 1 and b[0]["label"] == "11:15"
    assert b[0]["prints"] == 1


def test_a_span_past_the_WALK_CAP_still_loses_no_premium():
    """⛔ The safety net under `bucket_premium`, exercised through the one path

    that actually reaches it.

    ⚰️ The net ("a bucket with prints can never be dropped") was unprovable when
    it was written: the walk is correct, so deleting the net changed nothing any
    rail could see, and a guard no test can fail is indistinguishable from dead
    code. The walk is CAPPED at 4096 slots so a garbage timestamp cannot emit a
    million of them -- and past that cap the net is the only thing that carries
    the remaining buckets, so a one-minute grid over a four-day span is where it
    earns its place.
    """
    rows = [_p(_et(10, 0, day=4), 2.0, 11), _p(_et(10, 0, day=8), 3.0, 7)]
    b = fpc.bucket_premium(rows, minutes=1)
    assert len(b) > 4096, "the cap did not engage, so this proves nothing"
    assert sum(x["premium"] for x in b) == sum(r["premium"] for r in rows)
    assert sum(x["prints"] for x in b) == 2
    # both ends survive, and the series is still in time order
    assert b[0]["prints"] == 1 and b[-1]["prints"] == 1
    assert [x["start_ns"] for x in b] == sorted(x["start_ns"] for x in b)


def test_an_empty_tape_buckets_to_nothing_and_None_stays_None():
    assert fpc.bucket_premium([]) == []
    assert fpc.bucket_premium(None) is None
    assert fpc.bucket_premium([None]) == []


def test_the_floor_is_taken_in_ET_and_an_ODD_bucket_size_proves_it():
    """⛔ The cheap implementation is observationally identical at 15 minutes.

    ET is -300 minutes from UTC, and 300 is a whole multiple of 5, 15, 20 and
    30 -- so flooring the raw epoch lands on exactly the same instants as
    flooring the ET wall clock for every bucket size anyone would normally
    pass, and `bucket_premium`'s docstring claim about doing it in ET had no
    rail that could fail. 300 is NOT a multiple of 7, so a 7-minute grid is
    where the two part company: in ET the slots are :00, :07, :14 ... past the
    hour, and a UTC floor puts them at :05, :12, :19 instead.
    """
    rows = [_p(_et(10, 3), 1.0, 10), _p(_et(10, 23), 1.0, 10)]
    labels = [x["label"] for x in fpc.bucket_premium(rows, minutes=7)]
    mins = [int(l.split(":")[1]) for l in labels]
    assert all(m % 7 == 0 for m in mins), f"not on an ET 7-minute grid: {labels}"
    assert labels[0] == "10:00" and labels[-1] == "10:21"


# ── The tape is read through the Massive adapter (one host, one key holder) ──────

class _Vendor:
    """`api.services.massive`'s HTTP client: records every URL, answers from a list."""

    def __init__(self, *answers):
        self.urls, self.answers = [], list(answers)

    def get(self, url, timeout=None):
        self.urls.append(url)
        got = self.answers.pop(0)
        if isinstance(got, Exception):
            raise got

        class R:
            @staticmethod
            def raise_for_status():
                return None

            @staticmethod
            def json():
                return got
        return R


@pytest.fixture
def vendor(monkeypatch):
    from api.services import massive

    def use(*answers):
        v = _Vendor(*answers)
        monkeypatch.setenv("MASSIVE_API_KEY", "unit-test-key")
        monkeypatch.setattr(fpc, "API_KEY", "unit-test-key")
        monkeypatch.setattr(massive, "_client", None)
        monkeypatch.setattr(massive, "_http", v)
        return v
    return use


def test_every_page_of_the_tape_comes_through_the_adapter_with_its_key(vendor):
    v = vendor({"results": [{"size": 1}], "next_url": "https://api.massive.com/v3/trades/O:X?cursor=abc"},
               {"results": [{"size": 2}]})
    assert fpc._fetch_raw("O:X", 1, 2) == [{"size": 1}, {"size": 2}]
    assert v.urls == ["https://api.massive.com/v3/trades/O%3AX?timestamp.gte=1&timestamp.lte=2&limit=50000"
                      "&sort=timestamp&order=asc&apiKey=unit-test-key",
                      "https://api.massive.com/v3/trades/O:X?cursor=abc&apiKey=unit-test-key"]


def test_a_failed_page_is_no_tape_never_part_of_one(vendor):
    vendor({"results": [{"size": 1}], "next_url": "https://api.massive.com/v3/trades/O:X?cursor=abc"},
           RuntimeError("503"))
    assert fpc._fetch_raw("O:X", 1, 2) is None


@pytest.mark.parametrize("nxt", ["https://evil.example/v3/trades?cursor=1", "https://api.massive.com.evil.example/v3",
                                 "//evil.example/v3"])
def test_the_key_is_never_sent_to_another_host(vendor, nxt):
    v = vendor({"results": [], "next_url": nxt}, {"results": []})
    assert fpc._fetch_raw("O:X", 1, 2) is None
    assert len(v.urls) == 1


def test_the_quote_behind_a_print_comes_through_the_adapter(vendor):
    v = vendor({"results": [{"bid_price": 1.0, "ask_price": 1.2}]})
    assert fpc._fetch_quote_at("O:X", 5) == (1.0, 1.2)
    assert v.urls == ["https://api.massive.com/v3/quotes/O%3AX?timestamp.lte=5&order=desc&sort=timestamp&limit=1"
                      "&apiKey=unit-test-key"]
