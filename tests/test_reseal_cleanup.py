"""The reseal cleanup (api/services/reseal_cleanup.py; incident 2026-11-29).

The bad pass read each 5m series from its unaligned seal; the vendor anchored the 5-minute buckets at that minute, and
the write door snapped each bar into its bucket INSERT OR IGNORE, filling only the EMPTY buckets with misanchored bars.
The cleanup reproduces that read, and a stored row is an artifact ONLY when it equals the snapped bar exactly; an
artifact is replaced by the aligned bar, or deleted where the aligned read has none. Genuine rows are never touched;
the derived 15m equals a fresh derivation; seals go back. A stubbed vendor that anchors at `from` like Massive.
"""
from __future__ import annotations

import time

import pytest

from api.services import bars_fetch
from api.services import bars_live_store as bls
from api.services import reseal_backfill as rb
from api.services import reseal_cleanup as rc
from tests.test_bars_live_settle import _ts, env  # noqa: F401

D1, D2 = (2026, 11, 10), (2026, 11, 11)
SEAL = float(_ts(10, 1, day=D1)) + 39                     # 10:01:39 ET: off the 5m grid, like every real seal


def _minutes(day, thin=False):
    """The vendor's MINUTE trades for a day: a liquid name trades every minute; a thin one only in some minutes."""
    out = {}
    t, end, i = _ts(4, 0, day=day), _ts(20, 0, day=day), 0
    while t < end:
        quiet = day == D2 and _ts(12, 0, day=day) <= t < _ts(13, 0, day=day)      # an hour nothing traded
        if (not thin or i % 13 in (0, 1, 7)) and not quiet:
            # (#5214) at the store's grain, as the real `rc._raw_range` returns them (`bars_fetch._px`): the store
            # keeps 10.06, never the float arithmetic's 10.059999...
            px = bars_fetch._px
            p = px(10.0 + (i % 17) * 0.01)
            out[t] = {"o": p, "h": px(p + 0.05), "l": px(p - 0.05), "c": px(p + 0.01), "v": 100 + i}
        t += 60
        i += 1
    return out


def _agg(mins, start, end, step=300):
    """Aggregate minute trades into `step` buckets anchored at `start` (the vendor's rule)."""
    out = []
    t = start
    while t < end:
        ms = [mins[m] for m in range(t, t + step, 60) if m in mins]
        if ms:
            out.append({"t": t, "o": ms[0]["o"], "h": max(m["h"] for m in ms), "l": min(m["l"] for m in ms),
                        "c": ms[-1]["c"], "v": sum(m["v"] for m in ms)})
        t += step
    return out


@pytest.fixture
def world(env, monkeypatch):
    """A store as the bad pass left it: the aligned 5m (with holes on the thin name), the misanchored artifacts
    snapped into the holes, the 15m derived, the seal advanced, the backfill state recorded."""
    sq, vendor = env
    rc._reset_for_tests()
    monkeypatch.setattr(rb, "_take", lambda: None)
    monkeypatch.setattr(rb, "RESEAL_STATE_VALID_FROM", time.time() + 10 ** 9)   # the fixture's row is the BAD run's
    mins = {}
    for day in (D1, D2):
        mins.update(_minutes(day, thin=True))
    lo, hi = int(SEAL) - int(SEAL) % 300, int(rc.BAD_RUN_END)
    monkeypatch.setattr(rc, "BAD_RUN_END", _ts(20, 0, day=D2))
    monkeypatch.setattr(rc, "BAD_RUN_FROM", _ts(4, 0, day=D1))
    hi = int(rc.BAD_RUN_END)
    aligned = _agg(mins, _ts(4, 0, day=D1), hi)
    anchor = int(SEAL) // 60 * 60
    bad_all = [b for b in _agg(mins, anchor, hi) if b["t"] % 300]
    # one bucket the store MISSED although the vendor has it (an old gap): its artifact is replaced by the vendor's bar
    snap_of = {x["t"] - x["t"] % 300: x for x in bad_all}
    key = lambda b: (b["o"], b["h"], b["l"], b["c"], b["v"])  # noqa: E731
    gap = next(b["t"] for b in aligned if b["t"] > anchor and b["t"] in snap_of and key(snap_of[b["t"]]) != key(b))
    sq.put_bars("THIN", "5", [b for b in aligned if b["t"] != gap])   # the genuine rows (holes where nothing traded)
    genuine = {b["t"]: b for b in aligned}
    # the bad read: anchored at the seal's minute, snapped into EMPTY buckets only (INSERT OR IGNORE)
    anchor = int(SEAL) // 60 * 60
    bad = [b for b in _agg(mins, anchor, hi) if b["t"] % 300]
    snapped = {b["t"] - b["t"] % 300 for b in bad}
    # a genuine stream row the vendor lacks, in a bucket no bad bar reaches: never an artifact
    t_so = next(t for t in range(_ts(12, 0, day=D2), _ts(16, 0, day=D2), 300) if t not in genuine and t not in snapped)
    stream_only = {"t": t_so, "o": 1.0, "h": 1.0, "l": 1.0, "c": 1.0, "v": 1}
    sq.put_bars("THIN", "5", [stream_only])
    sq.put_bars("THIN", "5", bad)                            # the write door snaps them add-only
    sq.put_bars("THIN", "15", bars_fetch._resample_derived("15", [{"t": int(r[0]), "o": r[1], "h": r[2], "l": r[3],
                                                                      "c": r[4], "v": r[5]}
                                                                     for r in sq.get_bars("THIN", "5", 10 ** 6)]))
    for tf in ("5", "15"):
        sq.record_sealed("THIN", tf, float(hi), SEAL - 3600, SEAL + 60)   # the bad pass "sealed" over them
    sq.flush_meta()
    with bls._lock:
        bls._covered5.add("THIN")
    rb._record("THIN", "5", "stream-only", SEAL, None, "the bad pass")

    def raw(sym, frm_ms, to_ms):
        f = int(frm_ms) // 1000 // 60 * 60
        return [b for b in _agg(mins, f, int(to_ms) // 1000 + 1)]
    monkeypatch.setattr(rc, "_raw_range", raw)
    yield sq, mins, genuine, stream_only, lo, hi
    rc._reset_for_tests()


def _rows(sq, tf="5"):
    return {int(r[0]): tuple(r[1:6]) for r in sq.get_bars("THIN", tf, 10 ** 6)}


def test_the_world_has_artifacts(world):
    sq, mins, genuine, _so, lo, hi = world
    extra = set(_rows(sq)) - set(genuine)
    assert len(extra) > 5                                    # the holes the bad pass filled


def test_plan_is_read_only_and_finds_exactly_the_artifacts(world):
    sq, mins, genuine, stream_only, lo, hi = world
    before = _rows(sq)
    p = rc.plan()
    assert _rows(sq) == before
    a = rc.analyze("THIN", SEAL)
    key = lambda b: (float(b["o"]), float(b["h"]), float(b["l"]), float(b["c"]), int(b["v"]))  # noqa: E731
    want = {t for t, v in before.items() if t != stream_only["t"] and (t not in genuine or v != key(genuine[t]))}
    assert set(a["artifacts"]) == want                       # every filled hole, and nothing else
    assert p["totals"]["delete"] + p["totals"]["replace"] == len(want) and p["provider_calls"] == 5
    assert p["sample"] and p["sample"][0]["sym"] == "THIN"


def test_run_restores_the_genuine_rows_exactly_and_never_touches_a_stream_row(world):
    sq, mins, genuine, stream_only, lo, hi = world
    out = rc.run()
    assert out["cleaned"] == 1
    got = _rows(sq)
    want = {t: (float(b["o"]), float(b["h"]), float(b["l"]), float(b["c"]), int(b["v"])) for t, b in genuine.items()}
    want[stream_only["t"]] = (1.0, 1.0, 1.0, 1.0, 1)
    assert got == want


def _fresh15(sq):
    five = [{"t": int(r[0]), "o": r[1], "h": r[2], "l": r[3], "c": r[4], "v": r[5]}
            for r in sq.get_bars("THIN", "5", 10 ** 6)]
    return {int(b["t"]): (float(b["o"]), float(b["h"]), float(b["l"]), float(b["c"]), int(b["v"]))
            for b in bars_fetch._resample_derived("15", five)}


def test_the_derived_15m_equals_a_fresh_derivation_of_the_cleaned_5m(world):
    """F1 (review of #3279): the FULL derived set, including the 15m buckets built only from artifacts (deleted)."""
    sq, *_ = world
    before = _rows(sq, "15")
    rc.run()
    got = _rows(sq, "15")
    assert got == _fresh15(sq)
    assert set(before) - set(got)                            # some fake derived bars were deleted


def test_F2_a_crash_after_the_5m_writes_is_finished_on_resume(world, monkeypatch):
    sq, *_ = world
    real = rc._derived_window
    calls = {"n": 0}

    def boom(*a, **k):
        calls["n"] += 1
        if calls["n"] == 1:
            raise RuntimeError("crash between the 5m and the derived tier")
        return real(*a, **k)
    monkeypatch.setattr(rc, "_derived_window", boom)
    rc.run()
    st = sq._conn().execute("SELECT status FROM reseal_cleanup_state WHERE sym='THIN'").fetchone()
    assert st[0] == rc.DERIVE_PENDING and _rows(sq, "15") != _fresh15(sq)
    rc._reset_for_tests()
    out = rc.run()                                           # the resume: read again, the derived tier finished
    assert out["done"] == 1 and _rows(sq, "15") == _fresh15(sq)
    st = sq._conn().execute("SELECT status FROM reseal_cleanup_state WHERE sym='THIN'").fetchone()
    assert st[0] == "cleaned"


def test_an_artifact_where_the_vendor_has_a_bar_is_replaced_not_deleted(world):
    sq, mins, genuine, stream_only, lo, hi = world
    a = rc.analyze("THIN", SEAL)
    assert a["replace"] >= 1
    rc.run()
    k = next(t for t, v in a["artifacts"].items() if v[2] is not None)
    g = genuine[k]
    assert _rows(sq)[k] == (float(g["o"]), float(g["h"]), float(g["l"]), float(g["c"]), int(g["v"]))


def test_seals_go_back(world):
    sq, *_ = world
    rc.run()
    m5, m15 = sq.series_meta("THIN", "5")["sealed_through"], sq.series_meta("THIN", "15")["sealed_through"]
    assert m5 is None or m5 <= SEAL                          # a delete unseals; else back to the pre-run seal
    assert m15 is None or m15 <= SEAL


def test_a_second_run_finds_nothing(world):
    sq, *_ = world
    rc.run()
    before = _rows(sq)
    assert rc.run()["total"] == 0 and _rows(sq) == before


def test_a_row_that_differs_from_the_snapped_bar_is_never_an_artifact(world):
    """A stored row in an artifact bucket that is NOT exactly the snapped bar (one share off) is left alone."""
    sq, mins, genuine, stream_only, lo, hi = world
    a = rc.analyze("THIN", SEAL)
    k = sorted(a["artifacts"])[0]
    r = _rows(sq)[k]
    c = sq._conn()
    c.execute("UPDATE ohlcv SET v=? WHERE ticker='THIN' AND tf='5' AND ts=?", (r[4] + 1, k))
    c.commit()
    assert k not in rc.analyze("THIN", SEAL)["artifacts"]
    rc.run()
    assert _rows(sq)[k][4] == r[4] + 1


def test_never_in_a_follower_nor_during_the_settle(world, monkeypatch):
    from api.services import bars_api_roles
    reads = []
    real = rc._raw_range
    monkeypatch.setattr(rc, "_raw_range", lambda *a: reads.append(a) or real(*a))
    monkeypatch.setitem(bls._settle, "running", True)
    assert rc.run().get("refused") and reads == []
    monkeypatch.setitem(bls._settle, "running", False)
    monkeypatch.setattr(bars_api_roles, "_role", "follower")
    with pytest.raises(bars_api_roles.LeaderOnly):
        rc.run()
    assert reads == []                                       # refused before any vendor read


def test_F3_the_settle_waits_for_the_cleanup_and_the_backfill_refuses_it(monkeypatch):
    waits = []
    state = {"n": 3}
    monkeypatch.setattr(rb, "running", lambda: False)

    def running():
        state["n"] -= 1
        return state["n"] > 0
    monkeypatch.setattr(rc, "running", running)
    monkeypatch.setattr(bls.time, "sleep", lambda s: waits.append(s))
    bls._wait_for_reseal(poll_s=1.0)
    assert waits == [1.0, 1.0]
    monkeypatch.setattr(rc, "running", lambda: True)
    assert rb.run().get("refused") == "the reseal cleanup is running"



def test_a_series_read_twice_from_two_seals_is_cleaned_of_both(world):
    # The canary read a partial series from its old seal, the full run re-read it from the new one (another anchor),
    # and reseal_backfill_state kept only the last seal: both anchors' artifacts are found (every offset is read).
    sq, mins, genuine, stream_only, lo, hi = world
    anchor2 = (int(SEAL) // 60 * 60) + 120                     # a second bad read, two minutes later
    bad2 = [b for b in _agg(mins, anchor2, hi) if b["t"] % 300]
    sq.put_bars("THIN", "5", bad2)                             # snapped into whatever holes are still empty
    rc.run()
    want = {t: (float(b["o"]), float(b["h"]), float(b["l"]), float(b["c"]), int(b["v"])) for t, b in genuine.items()}
    want[stream_only["t"]] = (1.0, 1.0, 1.0, 1.0, 1)
    assert _rows(sq) == want



def test_a_replace_only_series_gets_its_5m_seal_back(env, monkeypatch):
    """No deletes (they void the seal by themselves): the revert alone brings the 5m and 15m seals back."""
    sq, vendor = env
    rc._reset_for_tests()
    monkeypatch.setattr(rb, "_take", lambda: None)
    monkeypatch.setattr(rb, "RESEAL_STATE_VALID_FROM", time.time() + 10 ** 9)   # the fixture's row is the BAD run's
    mins = {}
    for day in (D1, D2):
        mins.update(_minutes(day, thin=False))               # liquid: every bucket held, a single store gap
    hi = _ts(20, 0, day=D2)
    monkeypatch.setattr(rc, "BAD_RUN_END", hi)
    monkeypatch.setattr(rc, "BAD_RUN_FROM", _ts(4, 0, day=D1))
    aligned = _agg(mins, _ts(4, 0, day=D1), hi)
    gap = _ts(14, 30, day=D2)                             # outside the quiet hour
    sq.put_bars("LIQ", "5", [b for b in aligned if b["t"] != gap])
    anchor = int(SEAL) // 60 * 60
    # the misanchored bars, but none at a session edge (there they fill the 03:55 / closing buckets: deletes)
    sq.put_bars("LIQ", "5", [b for b in _agg(mins, anchor, hi) if b["t"] % 300
                             and abs(b["t"] - gap) < 600])
    for tf in ("5", "15"):
        sq.record_sealed("LIQ", tf, float(hi), SEAL - 3600, SEAL + 60)
    sq.flush_meta()
    rb._record("LIQ", "5", "sealed", SEAL, hi, "the bad pass")
    monkeypatch.setattr(rc, "_raw_range", lambda sym, f, t: _agg(mins, int(f) // 1000 // 60 * 60, int(t) // 1000 + 1))
    a = rc.analyze("LIQ", SEAL)
    out = rc.run()
    assert out["replaced"] == 1 and out["deleted"] == 0, (gap, {k: v for k, v in a["artifacts"].items()})
    assert sq.series_meta("LIQ", "5")["sealed_through"] == SEAL
    assert sq.series_meta("LIQ", "15")["sealed_through"] == SEAL



def _fresh_from_store(sq, tf, base):
    rows = [{"t": int(r[0]), "o": r[1], "h": r[2], "l": r[3], "c": r[4], "v": r[5]}
            for r in sq.get_bars("THIN", base, 10 ** 6)]
    return {int(b["t"]): (float(b["o"]), float(b["h"]), float(b["l"]), float(b["c"]), int(b["v"]))
            for b in bars_fetch._resample_derived(tf, rows)}


def test_1_30m_and_60m_derive_from_the_CLEANED_15m(world):
    """(review of #3279, 1) A 30m/60m bucket mixing a genuine 15m and an artifact-only 15m: after run() the FULL
    30m/60m sets equal a fresh derivation of the cleaned 15m (never the fake prices and volume)."""
    sq, *_ = world
    fifteen = [{"t": int(r[0]), "o": r[1], "h": r[2], "l": r[3], "c": r[4], "v": r[5]} for r in sq.get_bars("THIN", "15", 10 ** 6)]
    for tf in ("30", "60"):
        sq.put_bars("THIN", tf, bars_fetch._resample_derived(tf, fifteen))   # derived from the polluted 15m
    polluted = {tf: _rows(sq, tf) for tf in ("30", "60")}
    rc.run()
    assert _rows(sq, "15") == _fresh_from_store(sq, "15", "5")
    for tf in ("30", "60"):
        got = _rows(sq, tf)
        assert got == _fresh_from_store(sq, tf, "15"), tf
        assert got != polluted[tf]                           # the mixed buckets really changed


def test_2_the_planned_deletes_are_recorded_before_any_write(world, monkeypatch):
    """(review of #3279, 2) A crash between the 5m commits (the replacements landed, the deletes not): the resume
    finishes the planned deletes and the derived tier."""
    sq, mins, genuine, stream_only, lo, hi = world
    seen = []
    real_put = sq.put_bars

    def put_then_check(sym, tf, bars, **kw):
        if sym == "THIN" and tf == "5" and not seen:
            st = sq._conn().execute("SELECT status, deleted_keys FROM reseal_cleanup_state WHERE sym='THIN'").fetchone()
            seen.append(st)
        return real_put(sym, tf, bars, **kw)
    monkeypatch.setattr(sq, "put_bars", put_then_check)
    real_del = sq.delete_rows
    calls = {"n": 0}

    def crash_on_first_delete(sym, tf, keys):
        calls["n"] += 1
        if calls["n"] == 1:
            raise RuntimeError("crash between the 5m commits")
        return real_del(sym, tf, keys)
    monkeypatch.setattr(sq, "delete_rows", crash_on_first_delete)
    rc.run()
    assert seen and seen[0][0] == rc.DERIVE_PENDING and seen[0][1] != "[]"   # recorded before the first write
    rc._reset_for_tests()
    rc.run()
    want = {t: (float(b["o"]), float(b["h"]), float(b["l"]), float(b["c"]), int(b["v"])) for t, b in genuine.items()}
    want[stream_only["t"]] = (1.0, 1.0, 1.0, 1.0, 1)
    assert _rows(sq) == want and _rows(sq, "15") == _fresh_from_store(sq, "15", "5")


def test_LOW_a_resume_re_applies_the_replacements_too(world, monkeypatch):
    """(review of #3279, LOW) A crash before the 5m replacements landed (derive-pending recorded, nothing written):
    the resume reads again and re-applies the replace-type artifacts, not only the planned deletes."""
    sq, mins, genuine, stream_only, lo, hi = world
    a = rc.analyze("THIN", SEAL)
    k = next(t for t, v in a["artifacts"].items() if v[2] is not None)
    real_put = sq.put_bars
    calls = {"n": 0}

    def crash_on_first_5m_put(sym, tf, bars, **kw):
        if sym == "THIN" and tf == "5":
            calls["n"] += 1
            if calls["n"] == 1:
                raise RuntimeError("crash before the replacements landed")
        return real_put(sym, tf, bars, **kw)
    monkeypatch.setattr(sq, "put_bars", crash_on_first_5m_put)
    rc.run()
    st = sq._conn().execute("SELECT status FROM reseal_cleanup_state WHERE sym='THIN'").fetchone()
    assert st[0] == rc.DERIVE_PENDING and _rows(sq)[k] != _rows(sq).get(-1)
    rc._reset_for_tests()
    rc.run()
    want = {t: (float(b["o"]), float(b["h"]), float(b["l"]), float(b["c"]), int(b["v"])) for t, b in genuine.items()}
    want[stream_only["t"]] = (1.0, 1.0, 1.0, 1.0, 1)
    assert _rows(sq) == want and _rows(sq, "15") == _fresh_from_store(sq, "15", "5")
    st = sq._conn().execute("SELECT status FROM reseal_cleanup_state WHERE sym='THIN'").fetchone()
    assert st[0] == "cleaned"


def test_plan_all_VERIFIES_the_done_series_read_only(world):
    """`plan(all_series=True)`, the post-run verification: it re-reads the DONE series (the default plan skips them and
    proves nothing), writes nothing, and after a clean run finds no artifact and no derived mismatch."""
    sq, *_ = world
    fifteen = [{"t": int(r[0]), "o": r[1], "h": r[2], "l": r[3], "c": r[4], "v": r[5]} for r in sq.get_bars("THIN", "15", 10 ** 6)]
    for tf in ("30", "60"):
        sq.put_bars("THIN", tf, bars_fetch._resample_derived(tf, fifteen))
    before = rc.plan(all_series=True)["totals"]
    assert before["with_artifacts"] == 1
    rc.run()
    assert rc.plan()["totals"]["series"] == 0                 # the default skips the done series
    snap = {tf: _rows(sq, tf) for tf in ("5", "15", "30", "60")}
    p = rc.plan(all_series=True)
    assert {tf: _rows(sq, tf) for tf in ("5", "15", "30", "60")} == snap   # read-only
    t = p["totals"]
    assert t["series"] == 1 and t["failed"] == 0
    assert t["with_artifacts"] == 0 and t["replace"] == 0 and t["delete"] == 0
    assert t["derived_mismatch"] == 0 and p["series"][0]["derived"] == {"15": 0, "30": 0, "60": 0}


def test_plan_all_counts_a_derived_row_that_is_not_a_fresh_derivation(world):
    """The derived check can FAIL: one stored 30m row changed, and one stored 60m row with no base, are counted."""
    sq, *_ = world
    fifteen = [{"t": int(r[0]), "o": r[1], "h": r[2], "l": r[3], "c": r[4], "v": r[5]} for r in sq.get_bars("THIN", "15", 10 ** 6)]
    for tf in ("30", "60"):
        sq.put_bars("THIN", tf, bars_fetch._resample_derived(tf, fifteen))
    rc.run()
    t30 = sorted(_rows(sq, "30"))[3]
    o, h, l, c, v = _rows(sq, "30")[t30]
    sq.put_bars("THIN", "30", [{"t": t30, "o": o, "h": h + 5.0, "l": l, "c": c, "v": v}])
    t60 = _ts(3, 0, day=D2)                                   # pre-market: no 15m base there
    assert t60 not in _rows(sq, "60") and not any(t60 <= t < t60 + 3600 for t in _rows(sq, "15"))
    sq.put_bars("THIN", "60", [{"t": t60, "o": 9.0, "h": 9.0, "l": 9.0, "c": 9.0, "v": 9}])
    p = rc.plan(all_series=True)
    assert p["series"][0]["derived"] == {"15": 0, "30": 1, "60": 1} and p["totals"]["with_derived_mismatch"] == 1


def test_b_start_refuses_once_a_post_cutoff_backfill_row_exists_and_the_plan_stays_allowed(world, monkeypatch):
    """The cleanup can never revert fresh backfill seals: with a backfill row recorded after the aligned read, start()
    and run() refuse before any read or write; the read-only plan (all_series too) still runs."""
    sq, *_ = world
    reads = []
    real = rc._raw_range
    monkeypatch.setattr(rc, "_raw_range", lambda *a: reads.append(a) or real(*a))
    monkeypatch.setattr(rb, "RESEAL_STATE_VALID_FROM", 0.0)             # the fixture's row is now a FRESH one
    before = _rows(sq)
    assert "after the aligned read" in rc.start()["refused"]
    assert "after the aligned read" in rc.run()["refused"]
    assert reads == [] and _rows(sq) == before
    assert rc.plan(all_series=True)["totals"]["series"] == 1 and _rows(sq) == before


def test_b_start_refuses_once_every_target_is_done(world, monkeypatch):
    sq, *_ = world
    rc.run()
    started = []
    monkeypatch.setattr(rc.threading, "Thread", lambda *a, **k: started.append(k) or type("T", (), {"start": lambda s: None})())
    assert "complete" in rc.start()["refused"] and started == []


def test_plan_all_checks_each_tier_against_the_tier_below_it(world):
    """30m/60m are checked against the STORED 15m (their base), not re-derived from 5m: a corrupted 15m row counts
    in 15m and in the 30m/60m buckets built on it."""
    sq, *_ = world
    fifteen = [{"t": int(r[0]), "o": r[1], "h": r[2], "l": r[3], "c": r[4], "v": r[5]} for r in sq.get_bars("THIN", "15", 10 ** 6)]
    for tf in ("30", "60"):
        sq.put_bars("THIN", tf, bars_fetch._resample_derived(tf, fifteen))
    rc.run()
    t15 = sorted(_rows(sq, "15"))[5]
    o, h, l, c, v = _rows(sq, "15")[t15]
    sq.put_bars("THIN", "15", [{"t": t15, "o": o, "h": h + 5.0, "l": l, "c": c, "v": v}])
    assert rc.plan(all_series=True)["series"][0]["derived"] == {"15": 1, "30": 1, "60": 1}
