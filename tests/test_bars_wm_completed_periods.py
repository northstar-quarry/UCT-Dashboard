"""The COMPLETED W/M periods behind the stored tail are served from the stored daily (2026-11-30).

On bars-api 160 of 200 sampled symbols served their last two COMPLETED weekly bars (11-13, 11-20) as the partial bar
that first arrived mid-week (the R2 merge never corrects an existing W/M row, and `_wm_overlay` re-derived only from
the tail's period). The overlay now re-derives every held completed period of the last N (8 weeks, 3 months) behind the
tail from the stored daily, SERVED only, where the daily holds every session of the period. Synthetic data.
"""
from datetime import date

import pytest

from api.services import bars_fetch, bars_sqlite
from tests.test_bars_wm_from_live_daily import _overlay, _seed_through, clock, store  # noqa: F401

FRI = date(2026, 11, 27)


def _partialize(sym, tf, key, frac=0.2):
    """Freeze the held row `key` as a partial bar: the same open, a narrower range, a fraction of the volume."""
    r = {x[0]: x for x in bars_sqlite.get_bars(sym, tf, 400)}[key]
    o, h, l, c, v = r[1:6]
    k = str(key)
    bars_sqlite.put_bars(sym, tf, [{"t": f"{k[:4]}-{k[4:6]}-{k[6:]}", "o": o, "h": (o + h) / 2, "l": (o + l) / 2,
                                    "c": (o + c) / 2, "v": int(v * frac)}], date_tf=True)


def test_a_stale_completed_week_behind_the_tail_is_served_as_the_daily_resample(store, monkeypatch, clock):
    clock(2026, 11, 28, 12, 0)                           # Saturday: the stored daily runs through Friday 11-27
    daily, derived, stored = _seed_through("W", FRI, monkeypatch)
    want = {int(p["t"].replace("-", "")): p for p in derived}
    for key in (20261113, 20261120):
        _partialize("AAA", "W", key)
    rows, _last = _overlay("W")
    got = {r[0]: r for r in rows}
    for key in (20261113, 20261120):
        assert got[key][4] == pytest.approx(want[key]["c"]) and got[key][5] == want[key]["v"]


def _wait_stored(sym, tf, key, v, timeout=5.0):
    import time
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        r = {x[0]: x for x in bars_sqlite.get_bars(sym, tf, 400)}.get(key)
        if r is not None and r[5] == v:
            return r
        time.sleep(0.05)
    return {x[0]: x for x in bars_sqlite.get_bars(sym, tf, 400)}.get(key)


def test_F1_the_corrected_completed_week_is_written_history_rev_moves_and_the_undo_restores(store, monkeypatch, clock):
    clock(2026, 11, 28, 12, 0)
    daily, derived, stored = _seed_through("W", FRI, monkeypatch)
    want = {int(p["t"].replace("-", "")): p for p in derived}
    _partialize("AAA", "W", 20261113)
    partial = {x[0]: x for x in bars_sqlite.get_bars("AAA", "W", 400)}[20261113]
    h0 = bars_sqlite.series_meta("AAA", "W")["history_rev"]
    _overlay("W")
    got = _wait_stored("AAA", "W", 20261113, want[20261113]["v"])
    assert got[4] == pytest.approx(want[20261113]["c"]) and got[5] == want[20261113]["v"]
    assert bars_sqlite.series_meta("AAA", "W")["history_rev"] > h0
    u = bars_fetch.wm_undo("AAA", "W")
    assert u["restored"] >= 1
    assert {x[0]: x for x in bars_sqlite.get_bars("AAA", "W", 400)}[20261113] == partial


def test_F1_an_unchanged_completed_period_is_not_written(store, monkeypatch, clock):
    clock(2026, 11, 28, 12, 0)
    daily, derived, stored = _seed_through("W", FRI, monkeypatch)
    writes = []
    real = bars_fetch._wm_write
    monkeypatch.setattr(bars_fetch, "_wm_write",
                        lambda t, tf, todo, pre: writes.append((todo, pre)) or real(t, tf, todo, pre))
    _overlay("W")
    import time
    time.sleep(0.3)
    assert all(not pre for _todo, pre in writes)              # no completed period behind the tail rewritten


def test_a_week_the_daily_does_not_fully_cover_keeps_the_stored_row(store, monkeypatch, clock):
    clock(2026, 11, 28, 12, 0)
    daily, derived, stored = _seed_through("W", FRI, monkeypatch)
    _partialize("AAA", "W", 20261113)
    bars_sqlite._conn().execute("DELETE FROM ohlcv WHERE ticker='AAA' AND tf='D' AND ts=20261111")   # a hole
    bars_sqlite._conn().commit()
    held = {r[0]: r for r in bars_sqlite.get_bars("AAA", "W", 400)}[20261113]
    rows, _last = _overlay("W")
    assert {r[0]: r for r in rows}[20261113] == held


def test_the_served_bar_of_a_just_completed_month_is_the_daily_resample(store, monkeypatch, clock):
    clock(2026, 12, 2, 21, 0)                            # after the poll window, in December: November is complete
    last = date(2026, 12, 2)
    daily, derived, stored = _seed_through("M", last, monkeypatch)
    want = {int(p["t"].replace("-", "")): p for p in derived}
    _partialize("AAA", "M", 20261101)
    out = _overlay("M")
    assert out is not None
    got = {r[0]: r for r in out[0]}
    assert got[20261101][4] == pytest.approx(want[20261101]["c"]) and got[20261101][5] == want[20261101]["v"]


def test_a_held_row_ahead_of_the_daily_is_kept(store, monkeypatch, clock):
    clock(2026, 11, 28, 12, 0)
    daily, derived, stored = _seed_through("W", FRI, monkeypatch)
    r = {x[0]: x for x in bars_sqlite.get_bars("AAA", "W", 400)}[20261113]
    bars_sqlite.put_bars("AAA", "W", [{"t": "2026-11-13", "o": r[1], "h": r[2], "l": r[3], "c": r[4],
                                       "v": int(r[5]) + 999}], date_tf=True)            # more volume than the daily
    held = {x[0]: x for x in bars_sqlite.get_bars("AAA", "W", 400)}[20261113]
    rows, _last = _overlay("W")
    assert {x[0]: x for x in rows}[20261113] == held
