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


def test_a_settled_day_deletes_the_isolated_print_rederives_and_seals(day):
    sq, vendor, k, prev_end = day
    counts = bls.settle_pass(_AFTER)
    assert k not in _tier(sq, "5") and counts["rows_deleted"] == 1 and counts.get("reconcile_refused", 0) == 0
    fresh15 = {int(b["t"]): (float(b["o"]), float(b["h"]), float(b["l"]), float(b["c"]), int(b["v"]))
               for b in bars_fetch._resample_derived("15", [dict(t=r[0], o=r[1], h=r[2], l=r[3], c=r[4], v=r[5])
                                                             for r in sq.get_bars("SPY", "5", 10 ** 6)])}
    assert _tier(sq, "15") == fresh15
    assert sq.series_meta("SPY", "5")["sealed_through"] > prev_end         # sealed over the day
    logged = sq._conn().execute("SELECT reason FROM reseal_changes WHERE ts=?", (k,)).fetchone()
    assert logged == ("settle-delete",)                                        # the undo log, first


def test_a_read_before_the_day_settled_deletes_nothing_and_seals_nothing(day, monkeypatch):
    sq, vendor, k, prev_end = day
    import time as _time
    early = float(_ts(20, 5))                                  # 5 min after the extended close, under the 30 min clock
    monkeypatch.setattr(bls.time, "time", lambda: early)
    counts = bls.settle_pass(_AFTER)
    assert k in _tier(sq, "5") and counts["reconcile_refused"] == 1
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
