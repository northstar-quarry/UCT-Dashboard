"""THE BACKLOG (api/services/pack_reconcile.py, PACK_RECONCILE_ARB_PLAN = 0 (default) | 1).

The defect this pins: the arbitration read the vendor one flagged SESSION at a time (two reads each, at the arbiter's
rate) for the symbols with the largest |dv| first. The night of 2026-12-23/24 that was 303 of 4,746 flagged tickers
(12,064 symbol-days in ~175 min, then "cut: window"), and the same ones every night: their flags decide nothing that
changes a store (the vendor lacks a bar bars-api holds; an absent bar on dry; a short vendor day), so they come back
with the same |dv|, and every other ticker's stale pack rows (BBCQ, DECO, GTEN, JULI, ...) waited for ever.

What is pinned, with PACK_RECONCILE_ARB_PLAN=1:
  * ROUND ROBIN: a symbol arbitrated on an earlier night goes behind every one not read since; one with a flag on a
    bar newer than that read is new information and goes first again; among equals the members' hot set first, then
    the largest |dv|; a symbol one of whose flags did not fit the object is not recorded (it stays in front);
  * ONE READ A CHUNK: a symbol's flagged sessions within ARB_CHUNK_DAYS are read from the vendor in ONE call (`calls`
    counts chunks, against PACK_RECONCILE_ARBITRATE_CALLS), and the run publishes EXACTLY what the per-session reads
    published (same object, same decisions);
  * `_vendor_days` reads the chunk's span once per timeframe, splits it on each session's own window, and an answer not
    read to its end decides nothing;
  * unset / 0: the order and the reads are as before.
Synthetic data: a real bars.db, real packs, a fake vendor (tests/test_pack_reconcile.py's harness).
"""
from __future__ import annotations

import gzip
import json
import os
from pathlib import Path

import pytest

from api.services import bars_fetch
from api.services import pack_reconcile as pr
from tests.test_pack_reconcile import (FRI, MON, PUBLISH, TUE, VENDOR_AT, _fives, _io, _load, _publish_packs,  # noqa: F401
                                       _put, _series, _ts, _vendor, _worlds, r2, sq)

OCT = (2026, 10, 1)                                     # a session more than ARB_CHUNK_DAYS before December's


def _ymd(d):
    return d[0] * 10000 + d[1] * 100 + d[2]


def _days_of(day):
    """A fake `_vendor_days` over a per-session fake (`_vendor`): one call per chunk, recorded in `.calls`; a session
    the world lacks is left out (a failed read of that session)."""
    calls = []

    def days(sym, ymds):
        calls.append((sym, tuple(ymds)))
        out = {}
        for y in ymds:
            try:
                out[y] = day(sym, y)
            except RuntimeError:
                pass
        return out
    days.calls = calls
    return days


def _flag(sym, d, h, m, dv, fives):
    """A 5m main flag of `sym` at `d` h:m: bars-api stores `fives`' bar, the pack holds `dv` shares more."""
    t = _ts(d, h, m)
    b = next(x for x in fives if x["t"] == t)
    s = [b["o"], b["h"], b["l"], b["c"], b["v"]]
    return {"sym": sym, "pack": "main", "tf": "5", "t": t, "packed": s[:4] + [b["v"] + dv], "stored": s, "dv": -dv,
            "sign": "down"}


def _world(sq, spec):
    """bars-api's store: {sym: [day, ...]} of `_fives`; returns {sym: {day: fives}}."""
    w = {s: {d: _fives(d, seed=i) for d in ds} for i, (s, ds) in enumerate(sorted(spec.items()))}
    for s, days in w.items():
        _put(sq, s, _series([b for d in sorted(days) for b in days[d]]))
    return w


@pytest.fixture
def plan(monkeypatch):
    monkeypatch.setenv(pr.ARB_PLAN_ENV, "1")
    monkeypatch.setattr(pr, "_hot_rank", lambda: {})
    for k in ("PACK_RECONCILE_ARBITRATE_N", "PACK_RECONCILE_ARBITRATE_CALLS"):
        monkeypatch.delenv(k, raising=False)


# ── the switch ────────────────────────────────────────────────────────────────────────────────────────────────────────

def test_switch_is_dark_by_default(monkeypatch):
    monkeypatch.delenv(pr.ARB_PLAN_ENV, raising=False)
    assert pr.arb_plan() is False
    for v, want in (("1", True), ("0", False), ("yes", False), (" 1 ", True)):
        monkeypatch.setenv(pr.ARB_PLAN_ENV, v)
        assert pr.arb_plan() is want


def test_off_the_largest_dv_goes_first_every_night_one_read_a_session(sq, monkeypatch, tmp_path):
    """The defect's shape, kept as it is with the switch off: N=1, the same symbol both nights, a read per session."""
    monkeypatch.delenv(pr.ARB_PLAN_ENV, raising=False)
    monkeypatch.setenv("PACK_RECONCILE_ARBITRATE_N", "1")
    w = _world(sq, {"BIG": [FRI, MON], "LIT": [MON]})
    flags = [_flag("BIG", FRI, 10, 0, 9_000, w["BIG"][FRI]), _flag("BIG", MON, 10, 0, 9_000, w["BIG"][MON]),
             _flag("LIT", MON, 11, 0, 500, w["LIT"][MON])]
    seen = []

    def day(sym, ymd):
        seen.append((sym, ymd))
        return _vendor(w)(sym, ymd)
    for _night in range(2):
        pr.arbitrate(flags, cap=10 ** 6, vendor_day=day)
    assert seen == [("BIG", _ymd(FRI)), ("BIG", _ymd(MON))] * 2
    assert not (tmp_path / pr._ARBITRATED_FILE).exists(), "no record is kept with the switch off"


# ── ROUND ROBIN ───────────────────────────────────────────────────────────────────────────────────────────────────────

def test_round_robin_a_symbol_read_last_night_goes_behind_one_never_read(sq, plan, monkeypatch):
    monkeypatch.setenv("PACK_RECONCILE_ARBITRATE_N", "1")
    w = _world(sq, {"BIG": [MON], "LIT": [MON]})
    flags = [_flag("BIG", MON, 10, 0, 9_000, w["BIG"][MON]), _flag("LIT", MON, 11, 0, 500, w["LIT"][MON])]
    days = _days_of(_vendor(w))
    pr.arbitrate(flags, cap=10 ** 6, vendor_days=days)
    pr.arbitrate(flags, cap=10 ** 6, vendor_days=days)
    assert [c[0] for c in days.calls] == ["BIG", "LIT"], "night 1 the largest |dv|, night 2 the one never read"
    rec = pr._read_json(pr._ARBITRATED_FILE)["syms"]
    assert set(rec) == {"BIG", "LIT"}
    pr.arbitrate(flags, cap=10 ** 6, vendor_days=days)
    assert days.calls[-1][0] == "BIG", "night 3: BIG's read is the older one"


def test_round_robin_a_flag_newer_than_the_last_read_is_new_information():
    by = {"OLD": [{"t": 1000, "dv": 9_000}], "NEW": [{"t": 5000, "dv": 100}], "NEVER": [{"t": 10, "dv": 1}]}
    last = {"OLD": 2000.0, "NEW": 2000.0}
    assert pr._arb_order(by, set(), last, {}) == ["NEVER", "NEW", "OLD"], "re-flagged: after the never-read"
    last["NEW"] = 6000.0
    assert pr._arb_order(by, set(), last, {}) == ["NEVER", "OLD", "NEW"], "the older read first among the read"


def test_round_robin_the_hot_set_first_among_equals_and_refused_only_last():
    by = {"COLD": [{"sym": "COLD", "tf": "5", "t": 10, "dv": 9_000, "pack": "main"}],
          "HOT": [{"sym": "HOT", "tf": "5", "t": 10, "dv": 100, "pack": "main"}],
          "REF": [{"sym": "REF", "tf": "5", "t": 10, "dv": 99_999, "pack": "main"}]}
    assert pr._arb_order(by, {("REF", "5", 10)}, {}, {"HOT": 0}) == ["HOT", "COLD", "REF"]
    assert pr._arb_order(by, set(), {}, {}) == ["REF", "COLD", "HOT"]


def test_round_robin_a_capped_symbol_is_not_recorded(sq, plan):
    w = _world(sq, {"CAP": [MON]})
    flags = [_flag("CAP", MON, 10, 0, 9_000, w["CAP"][MON])]
    _rows, _done, st = pr.arbitrate(flags, cap=0, vendor_days=_days_of(_vendor(w)))
    assert st["capped"] == 1
    assert "CAP" not in (pr._read_json(pr._ARBITRATED_FILE).get("syms") or {}), "it stays in front"
    _rows, _done, st = pr.arbitrate(flags, cap=10 ** 6, vendor_days=_days_of(_vendor(w)))
    assert st["capped"] == 0 and "CAP" in pr._read_json(pr._ARBITRATED_FILE)["syms"]


def test_round_robin_an_old_record_is_forgotten(sq, plan, tmp_path):
    pr._write_json(pr._ARBITRATED_FILE, {"syms": {"A": 100.0, "B": 1e12, "C": "x"}})
    assert pr._arbitrated(1e12) == {"B": 1e12}


# ── ONE READ A CHUNK ──────────────────────────────────────────────────────────────────────────────────────────────────

def test_chunks_split_at_the_calendar_span():
    assert pr._chunks([_ymd(MON), _ymd(FRI), _ymd(TUE), _ymd(FRI)]) == [[_ymd(FRI), _ymd(MON), _ymd(TUE)]]
    assert pr._chunks([_ymd(OCT), _ymd(FRI)]) == [[_ymd(OCT)], [_ymd(FRI)]]
    assert pr._chunks([20261101, 20261115, 20261216]) == [[20261101, 20261115], [20261216]], "45 days from the first"
    assert pr._chunks([20261101, 20261215]) == [[20261101, 20261215]], "44 days on: in"
    assert pr._chunks([20261101, 20261216]) == [[20261101], [20261216]], "45 days on: out"


def test_chunk_one_read_for_a_symbols_sessions_and_calls_count_chunks(sq, plan):
    w = _world(sq, {"DIA": [OCT, FRI, MON, TUE]})
    flags = [_flag("DIA", d, 10, 0, 5_000, w["DIA"][d]) for d in (OCT, FRI, MON, TUE)]
    days = _days_of(_vendor(w))
    rows, done, st = pr.arbitrate(flags, cap=10 ** 6, vendor_days=days)
    assert days.calls == [("DIA", (_ymd(OCT),)), ("DIA", (_ymd(FRI), _ymd(MON), _ymd(TUE)))]
    assert st["calls"] == 2 and st["vendor_published"] == 4 and len(done) == 4 and st["failed"] == 0


def test_chunk_the_calls_budget_counts_chunks_and_cuts_between_them(sq, plan, monkeypatch):
    monkeypatch.setenv("PACK_RECONCILE_ARBITRATE_CALLS", "1")
    w = _world(sq, {"DIA": [OCT, FRI, MON]})
    flags = [_flag("DIA", d, 10, 0, 5_000, w["DIA"][d]) for d in (OCT, FRI, MON)]
    days = _days_of(_vendor(w))
    _rows, done, st = pr.arbitrate(flags, cap=10 ** 6, vendor_days=days)
    assert st["cut"] == "calls" and st["calls"] == 1 and len(days.calls) == 1 and len(done) == 1


def test_chunk_a_failed_read_decides_nothing_for_its_sessions(sq, plan):
    w = _world(sq, {"DIA": [FRI, MON]})
    flags = [_flag("DIA", d, 10, 0, 5_000, w["DIA"][d]) for d in (FRI, MON)]

    def boom(sym, ymds):
        raise RuntimeError("vendor down")
    rows, done, st = pr.arbitrate(flags, cap=10 ** 6, vendor_days=boom)
    assert st["failed"] == 2 and rows == {} and done == set() and st["calls"] == 1


def _run(sq, r2, monkeypatch, tmp_path, on):
    """One dry run of tests/test_pack_reconcile.py's world (DIA flagged on two sessions), the switch `on` or off."""
    for f in Path(os.environ["DATA_DIR"]).glob("pack_reconcile_*"):
        f.unlink()
    r2.clear()
    monkeypatch.setenv("PACK_RECONCILE", "dry")
    monkeypatch.setenv(pr.ARB_PLAN_ENV, "1" if on else "0")
    old, new = _worlds()
    day = _vendor(new)
    monkeypatch.setattr(pr, "_vendor_day", day)
    days = _days_of(day)
    monkeypatch.setattr(pr, "_vendor_days", days)
    _publish_packs(old, r2)
    get, put = _io(r2)
    st = pr.run(get=get, put=put, now=float(PUBLISH))
    idx = json.loads(r2[pr.INDEX_KEY])
    return st, json.loads(gzip.decompress(r2[idx["key"]])), days.calls


def test_chunk_the_run_publishes_exactly_what_the_per_session_reads_published(sq, r2, monkeypatch, tmp_path):
    monkeypatch.setattr(pr, "_hot_rank", lambda: {})
    old, new = _worlds()
    _load(sq, new)
    off, obj_off, calls_off = _run(sq, r2, monkeypatch, tmp_path, False)
    on, obj_on, calls_on = _run(sq, r2, monkeypatch, tmp_path, True)
    assert calls_off == [] and calls_on, "off reads per session (`_vendor_day`), on per chunk (`_vendor_days`)"
    assert obj_on["tickers"] == obj_off["tickers"] and obj_on["tickers"], "the same rows, the same instants"
    a_off, a_on = off["arbitration"], on["arbitration"]
    assert a_on["calls"] < a_off["calls"], (a_on["calls"], a_off["calls"])
    skip = {"calls", "arb_plan", "never_read", "arb_recorded", "tried", "tier0_tried"}
    assert {k: v for k, v in a_on.items() if k not in skip} == {k: v for k, v in a_off.items() if k not in skip}
    assert a_on["arb_plan"] == 1 and a_on["never_read"] == a_on["symbols"]


# ── the production read ───────────────────────────────────────────────────────────────────────────────────────────────

def test_vendor_days_one_read_a_timeframe_split_on_each_session_window(monkeypatch):
    asked, takes = [], []
    fri, mon = _fives(FRI), _fives(MON)
    late = {"t": _ts(MON, 20, 0), "o": 1, "h": 1, "l": 1, "c": 1, "v": 1}            # past Monday's window: dropped

    def fetch(sym, tf, frm, to, raise_errors=False, facts=None):
        asked.append((sym, tf, frm, to, raise_errors))
        facts["complete"] = True
        rows = fri + mon + [late]
        return rows if tf == "5" else bars_fetch._resample_derived("15", fri + mon)
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", fetch)
    monkeypatch.setattr(pr, "_arb_take", lambda: takes.append(1))
    monkeypatch.setattr(bars_fetch, "derive_mode", lambda: "dry")
    got = pr._vendor_days("DIA", [_ymd(FRI), _ymd(MON)])
    lo = _ts(FRI, 4, 0)
    hi = _ts(MON, 20, 0)
    assert [a[1] for a in asked] == ["5", "15"] and len(takes) == 2
    assert all(a[2] == str(lo * 1000) and a[3] == str(hi * 1000 - 1) and a[4] is True for a in asked)
    assert got[_ymd(FRI)][0] == fri and got[_ymd(MON)][0] == mon
    assert got[_ymd(MON)][1] == bars_fetch._resample_derived("15", mon)
    assert got[_ymd(FRI)][2] == got[_ymd(MON)][2], "one read, one instant"


def test_vendor_days_an_answer_not_read_to_its_end_raises(monkeypatch):
    def fetch(sym, tf, frm, to, raise_errors=False, facts=None):
        facts["complete"] = False
        return _fives(FRI)
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", fetch)
    monkeypatch.setattr(pr, "_arb_take", lambda: None)
    with pytest.raises(RuntimeError):
        pr._vendor_days("DIA", [_ymd(FRI)])


def test_vendor_days_reads_no_native_15m_when_derived_from_base(monkeypatch):
    asked = []

    def fetch(sym, tf, frm, to, raise_errors=False, facts=None):
        asked.append(tf)
        facts["complete"] = True
        return _fives(FRI)
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", fetch)
    monkeypatch.setattr(pr, "_arb_take", lambda: None)
    monkeypatch.setattr(bars_fetch, "derive_mode", lambda: "on")
    got = pr._vendor_days("DIA", [_ymd(FRI)])
    assert asked == ["5"] and got[_ymd(FRI)][1] == []


def test_chunk_a_session_already_read_needs_no_call_of_the_budget(sq, plan, monkeypatch):
    """CALLS=1 and one chunk of two sessions: both are arbitrated on that one read, nothing is cut."""
    monkeypatch.setenv("PACK_RECONCILE_ARBITRATE_CALLS", "1")
    w = _world(sq, {"DIA": [FRI, MON]})
    flags = [_flag("DIA", d, 10, 0, 5_000, w["DIA"][d]) for d in (FRI, MON)]
    _rows, done, st = pr.arbitrate(flags, cap=10 ** 6, vendor_days=_days_of(_vendor(w)))
    assert st["cut"] is None and st["calls"] == 1 and len(done) == 2


def test_round_robin_the_record_is_written_as_the_arbitration_goes(sq, plan, monkeypatch):
    """A run a deploy kills (no `finally`) keeps what it recorded: the file holds the symbol before the run returns."""
    monkeypatch.setattr(pr, "ARB_RECORD_EVERY", 1)
    w = _world(sq, {"ONE": [MON], "TWO": [MON]})
    flags = [_flag("ONE", MON, 10, 0, 9_000, w["ONE"][MON]), _flag("TWO", MON, 10, 0, 500, w["TWO"][MON])]
    seen = []

    def checkpoint(rows, done, counts, symbols):
        seen.append(sorted((pr._read_json(pr._ARBITRATED_FILE).get("syms") or {})))
    pr.arbitrate(flags, cap=10 ** 6, vendor_days=_days_of(_vendor(w)), checkpoint=checkpoint)
    assert seen == [["ONE"], ["ONE", "TWO"]]


# -- review of #6415 (H1, M1, L4) ---------------------------------------------------------------------------------------

def test_review_a_chronic_symbol_re_flagged_every_night_never_jumps_a_never_read_one():
    """(M1) AMOD's shape: read last night, re-flagged on the newest session with the largest |dv| of the night. A symbol
    never read, with a tiny |dv| and no hot rank, still goes first; the chronic one goes before a read one with nothing
    newer."""
    by = {"AMOD": [{"t": 9000, "dv": 39_000_000}, {"t": 100, "dv": 1_000_000}], "TAIL": [{"t": 50, "dv": 101}],
          "QUIET": [{"t": 10, "dv": 5_000}]}
    last = {"AMOD": 8000.0, "QUIET": 1000.0}
    assert pr._arb_order(by, set(), last, {"AMOD": 0}) == ["TAIL", "AMOD", "QUIET"]
    for night in range(3):                              # every night AMOD is re-read and re-flagged again
        last["AMOD"] = 8000.0 + night
        by["AMOD"][0]["t"] = 9000 + night
        assert pr._arb_order(by, set(), last, {"AMOD": 0})[0] == "TAIL"


def test_review_a_symbol_whose_read_failed_is_not_recorded(sq, plan):
    """(H1) a vendor brownout: the chunk raised, nothing was decided: the symbol stays in front."""
    w = _world(sq, {"DIA": [FRI, MON], "OK": [MON]})
    flags = [_flag("DIA", d, 10, 0, 9_000, w["DIA"][d]) for d in (FRI, MON)] + [_flag("OK", MON, 10, 0, 500,
                                                                                      w["OK"][MON])]
    good = _days_of(_vendor(w))

    def days(sym, ymds):
        if sym == "DIA":
            raise RuntimeError("vendor 503")
        return good(sym, ymds)
    _rows, _done, st = pr.arbitrate(flags, cap=10 ** 6, vendor_days=days)
    rec = pr._read_json(pr._ARBITRATED_FILE)["syms"]
    assert st["failed"] == 2 and "DIA" not in rec and "OK" in rec


def test_review_a_symbol_with_a_short_vendor_session_is_not_recorded(sq, plan):
    """(H1) the vendor answered fewer 5m than bars-api stores (late or truncated): `vendor_partial`, not decided."""
    w = _world(sq, {"DIA": [MON]})
    flags = [_flag("DIA", MON, 10, 0, 9_000, w["DIA"][MON])]
    short = {"DIA": {MON: w["DIA"][MON][:100]}}
    _rows, _done, st = pr.arbitrate(flags, cap=10 ** 6, vendor_days=_days_of(_vendor(short)))
    assert st["vendor_partial"] == 1
    assert "DIA" not in (pr._read_json(pr._ARBITRATED_FILE).get("syms") or {})


def test_review_a_record_that_is_not_a_mapping_reads_as_never_read(sq, plan):
    """(L4) a `syms` list (or any non-dict) is no record: every symbol never read, nothing raises."""
    pr._write_json(pr._ARBITRATED_FILE, {"syms": ["DIA", "SPY"]})
    assert pr._arbitrated(1e12) == {}
    w = _world(sq, {"DIA": [MON]})
    _rows, done, st = pr.arbitrate([_flag("DIA", MON, 10, 0, 9_000, w["DIA"][MON])], cap=10 ** 6,
                                   vendor_days=_days_of(_vendor(w)))
    assert len(done) == 1 and st["never_read"] == 1


# -- review round 2 of #6415 (R2-M1) -----------------------------------------------------------------------------------

def test_review2_a_chronically_short_never_read_symbol_yields_to_a_small_one_on_night_2(sq, plan, monkeypatch):
    """N=1. SHORT is never decided (the vendor answers fewer 5m than bars-api stores, every night) and has the largest
    |dv|; SMALL was never read. Night 1 reads SHORT (never tried, largest |dv|); night 2 reads SMALL, not SHORT again."""
    monkeypatch.setenv("PACK_RECONCILE_ARBITRATE_N", "1")
    w = _world(sq, {"SHORT": [MON], "SMALL": [MON]})
    flags = [_flag("SHORT", MON, 10, 0, 9_000_000, w["SHORT"][MON]), _flag("SMALL", MON, 10, 0, 150, w["SMALL"][MON])]
    vendor = {"SHORT": {MON: w["SHORT"][MON][:100]}, "SMALL": w["SMALL"]}
    days = _days_of(_vendor(vendor))
    _r, _d, st1 = pr.arbitrate(flags, cap=10 ** 6, vendor_days=days)
    _r, _d, st2 = pr.arbitrate(flags, cap=10 ** 6, vendor_days=days)
    assert [c[0] for c in days.calls] == ["SHORT", "SMALL"]
    assert st1["vendor_partial"] == 1 and st2["vendor_partial"] == 0
    f = pr._read_json(pr._ARBITRATED_FILE)
    assert "SHORT" in f["tried"] and "SHORT" not in f["syms"] and "SMALL" in f["syms"] and "SMALL" not in f["tried"]
    _r, _d, _st = pr.arbitrate(flags, cap=10 ** 6, vendor_days=days)
    assert days.calls[-1][0] == "SHORT", "night 3: only SHORT is left in tier 0, its try the oldest"


def test_review2_tier_0_never_tried_first_then_the_oldest_try():
    by = {"T_OLD": [{"t": 1, "dv": 5}], "T_NEW": [{"t": 1, "dv": 9_000}], "NEVER": [{"t": 1, "dv": 1}],
          "READ": [{"t": 1, "dv": 99_999}]}
    order = pr._arb_order(by, set(), {"READ": 50.0}, {"T_NEW": 0}, {"T_OLD": 10.0, "T_NEW": 20.0})
    assert order == ["NEVER", "T_OLD", "T_NEW", "READ"]


def test_review2_a_decided_symbol_leaves_tried(sq, plan):
    pr._write_json(pr._ARBITRATED_FILE, {"syms": {}, "tried": {"DIA": 1e12}})
    w = _world(sq, {"DIA": [MON]})
    pr.arbitrate([_flag("DIA", MON, 10, 0, 9_000, w["DIA"][MON])], cap=10 ** 6, vendor_days=_days_of(_vendor(w)))
    f = pr._read_json(pr._ARBITRATED_FILE)
    assert "DIA" in f["syms"] and "DIA" not in f["tried"]


# -- review round 3 of #6415 (R3-L1, counts) ----------------------------------------------------------------------------

def test_review3_a_decided_then_undecided_symbol_ages_by_its_latest_try():
    """DONE was decided at 100 and undecided (tried) at 300; PEER was decided at 200. Both re-flagged (tier 1) and both
    quiet (tier 2): PEER's read is the older attempt, so PEER goes first; without the try DONE (100) would lead."""
    for t in (1000, 1):                                 # tier 1 (a bar newer than both reads), then tier 2
        by = {"DONE": [{"t": t, "dv": 9_000}], "PEER": [{"t": t, "dv": 1}]}
        assert pr._arb_order(by, set(), {"DONE": 100.0, "PEER": 200.0}, {}, {"DONE": 300.0}) == ["PEER", "DONE"]
        assert pr._arb_order(by, set(), {"DONE": 100.0, "PEER": 200.0}, {}, {}) == ["DONE", "PEER"]


def test_review3_the_tried_counts_are_published(sq, plan):
    pr._write_json(pr._ARBITRATED_FILE, {"syms": {"OLD": 1e12}, "tried": {"OLD": 1e12, "NEW": 1e12, "GONE": 1e12}})
    w = _world(sq, {"OLD": [MON], "NEW": [MON], "NEVER": [MON]})
    flags = [_flag(x, MON, 10, 0, 9_000, w[x][MON]) for x in ("OLD", "NEW", "NEVER")]
    _r, _d, st = pr.arbitrate(flags, cap=10 ** 6, vendor_days=_days_of(_vendor(w)))
    assert st["tried"] == 2 and st["tier0_tried"] == 1 and st["never_read"] == 2
