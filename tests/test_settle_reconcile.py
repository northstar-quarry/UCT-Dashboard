"""The settle reconciles today's session to the vendor (bars_live_store.SETTLE_RECONCILE, 2026-11-29).

Owner ruling: the vendor is the authority for sealed history, except over a deliberate trade-level repair. The settle
replaced material differences but kept every row the vendor lacks, so each day's stream-only prints were sealed in and
baked into 15m/30m/60m. With SETTLE_RECONCILE on, the day's isolated in-session rows the vendor lacks are deleted and
the derived tiers reconciled by the reseal backfill's own code, under the gap guards plus the settle's own: a SETTLED
read and a vendor answer that HOLDS the day (the ratio guard). A real bars.db, a stubbed vendor.
"""
from __future__ import annotations

import pytest

from api.services import bars_fetch
from api.services import bars_live_store as bls
from tests.test_bars_live_settle import _AFTER, _row, _rows, _stream_day, _ts, env  # noqa: F401


@pytest.fixture
def day(env, monkeypatch):
    sq, vendor = env
    monkeypatch.setattr(bls, "SETTLE_RECONCILE", True)
    five = _stream_day(sq)
    k_print = _ts(11, 0)                                      # a stream-only print the vendor's aggregates exclude
    vendor["rows"][("SPY", "5")] = [dict(b) for b in five if b["t"] != k_print]
    prev_end = bls._prev_session_end(_AFTER)
    for tf in ("5", "15", "30", "60"):                        # a seal reaching the previous session
        sq.record_sealed("SPY", tf, float(prev_end), float(prev_end) - 3600, float(prev_end) + 60)
    sq.flush_meta()
    return sq, vendor, k_print, prev_end


def _tier(sq, tf):
    return {int(r[0]): (float(r[1]), float(r[2]), float(r[3]), float(r[4]), int(r[5]))
            for r in sq.get_bars("SPY", tf, 10 ** 6)}


def _fresh15(sq):
    return {int(b["t"]): (float(b["o"]), float(b["h"]), float(b["l"]), float(b["c"]), int(b["v"]))
            for b in bars_fetch._resample_derived("15", [dict(t=r[0], o=r[1], h=r[2], l=r[3], c=r[4], v=r[5])
                                                          for r in sq.get_bars("SPY", "5", 10 ** 6)])}


def test_the_first_read_only_records_PENDING_and_seals_nothing_over_it(day):
    """(review of #3354) tonight's settle sees the print lacking: recorded pending (its snapshot), not deleted; the
    day is not the vendor's word yet, so no seal advances over it."""
    sq, vendor, k, prev_end = day
    counts = bls.settle_pass(_AFTER)
    assert k in _tier(sq, "5") and counts["rows_pending_delete"] == 1 and counts["rows_deleted"] == 0
    assert counts["rows_vendor_lacks"] >= 1                                    # still counted when ON
    assert sq._conn().execute("SELECT ts FROM settle_pending_deletes").fetchall() == [(k,)]
    assert sq.series_meta("SPY", "5")["sealed_through"] == prev_end


def test_the_second_read_confirms_deletes_rederives_and_seals(day, monkeypatch):
    """The next pass's read still lacks it and the row is unchanged: deleted (undo-logged), 15m re-derived, sealed."""
    sq, vendor, k, prev_end = day
    monkeypatch.setattr(bls, "PENDING_MIN_AGE_S", -1)   # any earlier pass counts
    bls.settle_pass(_AFTER)
    bls._reset_for_tests()
    monkeypatch.setattr(bls, "SETTLE_RECONCILE", True)
    with bls._lock:
        bls._covered5.add("SPY")
    counts = bls.settle_pass(_AFTER)                   # the next pass (its own read of the pending keys' session)
    assert k not in _tier(sq, "5") and counts["rows_deleted"] == 1
    assert _tier(sq, "15") == _fresh15(sq)
    assert sq.series_meta("SPY", "5")["sealed_through"] > prev_end
    assert sq._conn().execute("SELECT reason FROM reseal_changes WHERE ts=?", (k,)).fetchone() == ("settle-delete",)
    assert sq._conn().execute("SELECT COUNT(*) FROM settle_pending_deletes").fetchone()[0] == 0


def test_a_late_publish_or_a_late_fold_is_never_deleted(day, monkeypatch):
    """Between the two reads the vendor published the bar (or the live fold rewrote the row): dropped from pending,
    never deleted."""
    sq, vendor, k, prev_end = day
    monkeypatch.setattr(bls, "PENDING_MIN_AGE_S", -1)   # any earlier pass counts
    bls.settle_pass(_AFTER)
    o, h, l, c, v = _tier(sq, "5")[k]
    sq.put_bars("SPY", "5", [{"t": k, "o": o, "h": h + 0.5, "l": l, "c": c, "v": v + 5}])   # a late fold
    bls._reset_for_tests()
    monkeypatch.setattr(bls, "SETTLE_RECONCILE", True)
    with bls._lock:
        bls._covered5.add("SPY")
    counts = bls.settle_pass(_AFTER)
    assert k in _tier(sq, "5") and counts["rows_deleted"] == 0
    assert sq._conn().execute("SELECT COUNT(*) FROM settle_pending_deletes").fetchone()[0] in (0, 1)
    # and nothing that was not deleted is in the undo log as a delete
    assert sq._conn().execute("SELECT COUNT(*) FROM reseal_changes WHERE tf='5' AND ts=?", (k,)).fetchone()[0] == 0


def test_the_delete_reads_under_the_write_lock_and_spares_a_changed_row(env):
    """bars_sqlite.delete_rows_if_unchanged: a row changed since its snapshot is spared."""
    sq, vendor = env
    sq.put_bars("SPY", "5", [{"t": _ts(11, 0), "o": 1.0, "h": 1.0, "l": 1.0, "c": 1.0, "v": 1},
                             {"t": _ts(11, 5), "o": 2.0, "h": 2.0, "l": 2.0, "c": 2.0, "v": 2}])
    snap = {_ts(11, 0): (_ts(11, 0), 1.0, 1.0, 1.0, 1.0, 1), _ts(11, 5): (_ts(11, 5), 9.0, 9.0, 9.0, 9.0, 9)}
    assert sq.delete_rows_if_unchanged("SPY", "5", snap) == [_ts(11, 0)]
    assert [int(r[0]) for r in sq.get_bars("SPY", "5", 10)] == [_ts(11, 5)]


def test_a_read_before_the_day_settled_deletes_nothing_and_seals_nothing(day, monkeypatch):
    sq, vendor, k, prev_end = day
    import time as _time
    early = float(_ts(20, 5))                                  # 5 min after the extended close, under the 30 min clock
    monkeypatch.setattr(bls.time, "time", lambda: early)
    counts = bls.settle_pass(_AFTER)
    assert k in _tier(sq, "5") and counts["reconcile_refused"] == 1 and counts.get("rows_pending_delete", 0) == 0
    assert sq.series_meta("SPY", "5")["sealed_through"] == prev_end
    assert _time is not None


def test_a_vendor_answer_that_does_not_hold_the_day_refuses(day, monkeypatch):
    """The ratio guard on its own (the run and volume guards relaxed): a third of the day answered refuses."""
    from api.services import reseal_backfill as rb
    sq, vendor, k, prev_end = day
    monkeypatch.setattr(rb, "GAP_VOL_SHARE", 10.0)
    monkeypatch.setattr(rb, "GAP_RUN", {"5": 10 ** 6, "1": 10 ** 6})
    vendor["rows"][("SPY", "5")] = [b for b in vendor["rows"][("SPY", "5")] if b["t"] % 900 == 0]   # a third of it
    counts = bls.settle_pass(_AFTER)
    assert k in _tier(sq, "5") and counts["reconcile_refused"] == 1 and counts["rows_deleted"] == 0


def test_a_run_of_lacking_bars_refuses(day):
    sq, vendor, k, prev_end = day
    gone = {_ts(13, 0) + 300 * i for i in range(4)}
    vendor["rows"][("SPY", "5")] = [b for b in vendor["rows"][("SPY", "5")] if b["t"] not in gone]
    counts = bls.settle_pass(_AFTER)
    assert all(t in _tier(sq, "5") for t in gone | {k}) and counts["reconcile_refused"] == 1


def test_off_keeps_the_old_settle(day, monkeypatch):
    sq, vendor, k, prev_end = day
    monkeypatch.setattr(bls, "SETTLE_RECONCILE", False)
    counts = bls.settle_pass(_AFTER)
    assert k in _tier(sq, "5") and "rows_deleted" not in counts



def test_F1_a_refused_day_never_deletes_a_derived_row(day, monkeypatch):
    """A refused day re-derives write-only: an unsupported derived 15m row stays (derived_deleted == 0)."""
    sq, vendor, k, prev_end = day
    t15 = _ts(19, 45)
    with sq._WRITE_LOCK:
        c = sq._conn()
        c.executemany("DELETE FROM ohlcv WHERE ticker='SPY' AND tf='5' AND ts=?", [(t15 + 300 * i,) for i in range(3)])
        c.commit()
    vendor["rows"][("SPY", "5")] = [b for b in vendor["rows"][("SPY", "5")] if not (t15 <= b["t"] < t15 + 900)]
    sq.put_bars("SPY", "15", [{"t": t15, "o": 1.0, "h": 1.0, "l": 1.0, "c": 1.0, "v": 0}])   # no base, a carry
    early = float(_ts(20, 5))
    monkeypatch.setattr(bls.time, "time", lambda: early)
    counts = bls.settle_pass(_AFTER)
    assert counts["reconcile_refused"] == 1 and counts.get("derived_deleted", 0) == 0
    assert t15 in _tier(sq, "15")


def test_a_half_day_gap_row_is_kept_and_not_counted(day, monkeypatch):
    """On a half day the vendor's aggregates are blind in [13:01, 16:00): a 13:30 row is never pending."""
    from api.services import halfday_gap
    from datetime import datetime
    from zoneinfo import ZoneInfo
    sq, vendor, k, prev_end = day
    d = datetime(2026, 11, 11, tzinfo=ZoneInfo("America/New_York")).date()
    lo, hi = _ts(13, 1), _ts(16, 0)
    monkeypatch.setattr(halfday_gap, "gap_window", lambda dd: (lo, hi) if dd == d else None)
    t = _ts(13, 30)
    vendor["rows"][("SPY", "5")] = [b for b in vendor["rows"][("SPY", "5")] if b["t"] != t]
    counts = bls.settle_pass(_AFTER)
    assert t in _tier(sq, "5")
    pend = {r[0] for r in sq._conn().execute("SELECT ts FROM settle_pending_deletes")}
    assert t not in pend and pend == {k} and counts["rows_pending_delete"] == 1



def test_a_seal_the_reconcile_does_not_advance_still_takes_the_pass_check_instant(day):
    """The touch seal: a pending day advances no seal, but every held tf's seal check moves to this pass, so a repair
    that checked before the pass cannot overwrite the settled rows (bars_sqlite._drop_stale_sealed)."""
    sq, vendor, k, prev_end = day
    before = {tf: sq.series_meta("SPY", tf).get("sealed_checked_at") for tf in ("5", "15", "30", "60")}
    bls.settle_pass(_AFTER)
    for tf in ("5", "15", "30", "60"):
        after = sq.series_meta("SPY", tf)
        assert after["sealed_through"] == prev_end and after["sealed_checked_at"] > before[tf], tf



# ── re-review of #3354: P1 expiry + cap, P2 per-session confirmation, P3 the undo in the delete's transaction, P4 age ──

def test_P4_a_second_pass_within_six_hours_confirms_nothing(day):
    sq, vendor, k, prev_end = day
    bls.settle_pass(_AFTER)
    counts = bls.settle_pass(_AFTER)                     # a crash-restart minutes later
    assert k in _tier(sq, "5") and counts["rows_deleted"] == 0


def test_P1_a_key_older_than_five_sessions_is_forgotten_never_deleted(day):
    sq, vendor, k, prev_end = day
    old = _ts(11, 0, day=(2026, 11, 2))                    # seven sessions before 11-11
    sq.put_bars("SPY", "5", [{"t": old, "o": 3.0, "h": 3.0, "l": 3.0, "c": 3.0, "v": 3}])
    bls._pending_put("SPY", "5", {old: (old, 3.0, 3.0, 3.0, 3.0, 3)})
    counts = bls.settle_pass(_AFTER)
    assert counts["pending_expired"] == 1 and old in _tier(sq, "5")
    assert old not in {r[0] for r in sq._conn().execute("SELECT ts FROM settle_pending_deletes")}


def test_P1_past_the_cap_nothing_is_recorded_and_no_seal_advances(day, monkeypatch):
    sq, vendor, k, prev_end = day
    monkeypatch.setattr(bls, "PENDING_MAX", 0)
    bls.settle_pass(_AFTER)
    assert sq._conn().execute("SELECT COUNT(*) FROM settle_pending_deletes").fetchone()[0] == 0
    assert k in _tier(sq, "5") and sq.series_meta("SPY", "5")["sealed_through"] == prev_end


def test_P2_the_confirmation_reads_each_session_and_only_a_session_the_vendor_answered_deletes(env, monkeypatch):
    """Keys pending on two days; the second read holds the FIRST day's session only: only that day's key is deleted."""
    sq, vendor = env
    monkeypatch.setattr(bls, "PENDING_MIN_AGE_S", -1)   # any earlier pass counts
    d1, d2 = (2026, 11, 10), (2026, 11, 11)
    rows = []
    for d in (d1, d2):
        base = _ts(4, 0, day=d) - _ts(4, 0)
        rows += [dict(b, t=b["t"] + base) for b in _rows(5)]
    sq.put_bars("SPY", "5", rows)
    k1, k2 = _ts(11, 0, day=d1), _ts(11, 0, day=d2)
    r = {int(x[0]): tuple(x) for x in sq.get_bars("SPY", "5", 10 ** 6)}
    bls._pending_put("SPY", "5", {k1: r[k1], k2: r[k2]})
    vendor["rows"][("SPY", "5")] = [b for b in rows if _ts(4, 0, day=d1) <= b["t"] < _ts(20, 0, day=d1) and b["t"] != k1]
    import time as _t
    out = bls._settle_confirm_pending("SPY", "5", _t.time() + 1, {})
    left = _tier(sq, "5")
    assert out["deleted"] == 1 and k1 not in left and k2 in left
    assert {x[0] for x in sq._conn().execute("SELECT ts FROM settle_pending_deletes")} == {k2}   # still pending


def test_P3_the_undo_holds_exactly_the_keys_deleted(env):
    """delete_rows_if_unchanged spares a changed row: its undo row is never written (it lands in the delete's own
    transaction, for exactly the keys deleted)."""
    from api.services import reseal_backfill as rb
    sq, vendor = env
    a, b = _ts(11, 0), _ts(11, 5)
    sq.put_bars("SPY", "5", [{"t": a, "o": 1.0, "h": 1.0, "l": 1.0, "c": 1.0, "v": 1},
                             {"t": b, "o": 2.0, "h": 2.0, "l": 2.0, "c": 2.0, "v": 2}])
    snap = {a: (a, 1.0, 1.0, 1.0, 1.0, 1), b: (b, 9.0, 9.0, 9.0, 9.0, 9)}
    gone = sq.delete_rows_if_unchanged("SPY", "5", snap,
                                       before_commit=lambda c, g: rb._log_in_txn(c, "SPY", "5", snap, g, "settle-delete"))
    assert gone == [a]
    assert [r[0] for r in sq._conn().execute("SELECT ts FROM reseal_changes")] == [a]


def test_P3_a_full_log_rolls_the_delete_back(env, monkeypatch):
    from api.services import reseal_backfill as rb
    sq, vendor = env
    a = _ts(11, 0)
    sq.put_bars("SPY", "5", [{"t": a, "o": 1.0, "h": 1.0, "l": 1.0, "c": 1.0, "v": 1}])
    monkeypatch.setattr(rb, "CHANGES_MAX", 0)
    snap = {a: (a, 1.0, 1.0, 1.0, 1.0, 1)}
    with pytest.raises(rb.UndoLogFull):
        sq.delete_rows_if_unchanged("SPY", "5", snap,
                                    before_commit=lambda c, g: rb._log_in_txn(c, "SPY", "5", snap, g, "settle-delete"))
    assert a in {int(r[0]) for r in sq.get_bars("SPY", "5", 10)}



def test_P3_a_late_fold_between_the_read_and_the_delete_is_spared_AND_never_logged(day, monkeypatch):
    """The live race at the delete itself: the row changes after the confirming read compared it. The delete spares it,
    and its undo row is never written (the log lands in the delete's own transaction, for exactly the keys deleted)."""
    sq, vendor, k, prev_end = day
    monkeypatch.setattr(bls, "PENDING_MIN_AGE_S", -1)
    bls.settle_pass(_AFTER)
    real = sq.delete_rows_if_unchanged

    def fold_then_delete(sym, tf, snapshot, before_commit=None):
        o, h, l, c, v = _tier(sq, "5")[k]
        sq.put_bars("SPY", "5", [{"t": k, "o": o, "h": h + 0.25, "l": l, "c": c, "v": v + 3}])   # lands just now
        return real(sym, tf, snapshot, before_commit=before_commit)
    monkeypatch.setattr(sq, "delete_rows_if_unchanged", fold_then_delete)
    bls._reset_for_tests()
    monkeypatch.setattr(bls, "SETTLE_RECONCILE", True)
    with bls._lock:
        bls._covered5.add("SPY")
    bls.settle_pass(_AFTER)
    assert k in _tier(sq, "5")
    assert sq._conn().execute("SELECT COUNT(*) FROM reseal_changes WHERE tf='5' AND ts=?", (k,)).fetchone()[0] == 0


def test_the_settle_never_writes_a_split_basis_answer_row_by_row(env):
    """A vendor answer on another basis (adjusted before the ex-date) is not replaced row by row."""
    sq, vendor = env
    five = _stream_day(sq)
    vendor["rows"][("SPY", "5")] = [dict(b, o=b["o"] / 8, h=b["h"] / 8, l=b["l"] / 8, c=b["c"] / 8, v=b["v"] * 8)
                                    for b in five]
    counts = bls.settle_pass(_AFTER)
    px = bars_fetch._px   # (#5214) the store keeps every price at its grain
    assert counts["rows_replaced"] == 0 and _tier(sq, "5") == {int(b["t"]): (px(b["o"]), px(b["h"]), px(b["l"]),
                                                                              px(b["c"]), int(b["v"])) for b in five}


def test_the_confirming_read_applies_the_ratio_per_session(env, monkeypatch):
    """A confirming read that holds too few of the session's bars (under SETTLE_RECONCILE_RATIO) confirms nothing."""
    from api.services import reseal_backfill as rb
    sq, vendor = env
    monkeypatch.setattr(bls, "PENDING_MIN_AGE_S", -1)
    monkeypatch.setattr(rb, "GAP_VOL_SHARE", 10.0)
    monkeypatch.setattr(rb, "GAP_RUN", {"5": 10 ** 6, "1": 10 ** 6})
    five = _stream_day(sq)
    k = _ts(11, 0)
    r = {int(x[0]): tuple(x) for x in sq.get_bars("SPY", "5", 10 ** 6)}
    bls._pending_put("SPY", "5", {k: r[k]})
    vendor["rows"][("SPY", "5")] = [b for b in five if b["t"] % 900 == 0 and b["t"] != k]   # a third of the session
    import time as _t
    out = bls._settle_confirm_pending("SPY", "5", _t.time() + 1, {})
    assert out["deleted"] == 0 and k in _tier(sq, "5")
