"""Every /api/bars answer comes from what the store holds; fills run in the background (2026-12-14).

bars-api production, 2026-12-14 pre-market (13:1x-13:2xZ) and the open:
  * a member's deep pan waited for the provider: `deep-deadline` answers took 2.3-5.0 s (the depth fetch was awaited up
    to 6 s on the request thread);
  * a `to=` window the store held short waited 2 s for its fill, and a chart waited up to 1 s for a fill slot;
  * background writers held the store write lock in ONE transaction each: `_bg_delta` 4.9-9.4 s, `_local_tail_repair`
    5.3 s, `_put_fetched_intraday` 0.6-1.9 s, while live pushes took 2.6-5.5 s and member reads waited.
These rails pin: the pan answers at once, flagged `filling` while its depth is owed (and joins one fetch); a short
window answers at once; in market hours a background write goes in short slices (changes inside the stored span in one
transaction, twins not rewritten, new rows growing the series contiguously) with one history bump.
Synthetic stores and fake providers only; every price is an invented number.
"""
from __future__ import annotations

import datetime as _dt
import inspect
import threading
import time
from datetime import datetime
from zoneinfo import ZoneInfo

import pytest

from api.services import bars_fetch, bars_sqlite
from api.services import rth_write_budget as rth
from tests.test_bars_to_window_short import (  # noqa: F401 - `store` is a fixture
    ASK, END, TO, _assert_flagged_short, _put, _saturate, _sessions, store)

ET = ZoneInfo("America/New_York")


def _et(y, m, d, hh, mm):
    return datetime(y, m, d, hh, mm, tzinfo=ET)


# ── market hours: the slicing window ─────────────────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("now,want", [
    (_et(2026, 12, 14, 7, 44), True),        # the 9.4 s pre-market hold (a Monday)
    (_et(2026, 12, 14, 4, 0), True),
    (_et(2026, 12, 14, 3, 59), False),
    (_et(2026, 12, 14, 20, 4), True),
    (_et(2026, 12, 14, 20, 5), False),
    (_et(2026, 12, 12, 11, 0), False),       # a Saturday
    (_et(2026, 12, 25, 11, 0), False),       # Christmas
])
def test_market_hours_are_the_extended_session_of_a_trading_day(now, want):
    assert rth.in_market_hours(now) is want


def test_a_slice_is_sized_toward_the_target_hold():
    assert rth.next_slice_rows(500, rth.SLICE_TARGET_S * 2) == 250            # held twice the target: half
    assert rth.next_slice_rows(500, rth.SLICE_TARGET_S / 10) == 1000          # quick: at most double
    assert rth.next_slice_rows(500, 60.0) == rth.SLICE_MIN_ROWS               # never below the floor
    assert rth.next_slice_rows(rth.SLICE_MAX_ROWS, 0.0) == rth.SLICE_MAX_ROWS  # never above the cap


# ── the sliced background write ──────────────────────────────────────────────────────────────────────────────────────

@pytest.fixture
def real_store(tmp_path, monkeypatch):
    monkeypatch.setenv("BARS_RTH_DEFERRED_DB", str(tmp_path / "rth_deferred.db"))
    monkeypatch.setattr(rth, "_start_runner_locked", lambda: None)
    monkeypatch.setattr(rth.time, "sleep", lambda s: None)
    monkeypatch.setattr(bars_sqlite, "_DB_PATH", str(tmp_path / "bars.db"))
    bars_sqlite.bump_db_epoch()
    bars_sqlite.init_db()
    yield
    bars_sqlite.bump_db_epoch()


def _day_rows(d, c=10.0):
    t0 = int(_dt.datetime(d.year, d.month, d.day, 9, 30, tzinfo=ET).timestamp())
    return [{"t": t0 + k * 900, "o": 10.0, "h": 10.5, "l": 9.5, "c": c, "v": 7} for k in range(26)]


def _days(n_old, n_in, n_new):
    days = _sessions(_dt.date(2016, 6, 30), n_old + n_in + n_new)
    return days[:n_old], days[n_old:n_old + n_in], days[n_old + n_in:]


def _record_puts(monkeypatch):
    real, calls = bars_sqlite.put_bars, []

    def put(ticker, tf, rows, *a, **k):
        calls.append(([int(b["t"]) for b in rows], k.get("history_acc") is not None))
        return real(ticker, tf, rows, *a, **k)
    monkeypatch.setattr(bars_fetch._sqlite, "put_bars", put)
    bumps = []
    real_bump = bars_sqlite.bump_history_once
    monkeypatch.setattr(bars_fetch._sqlite, "bump_history_once", lambda acc: bumps.append(1) or real_bump(acc))
    return calls, bumps


def test_in_market_hours_a_big_write_goes_in_short_slices_and_never_rewrites_a_twin(real_store, monkeypatch):
    old_days, in_days, new_days = _days(35, 4, 27)            # 910 older, 104 inside, 702 newer rows
    bars_sqlite.put_bars("SLC", "15", [b for d in in_days for b in _day_rows(d)])
    h0 = bars_sqlite.series_meta("SLC", "15")["history_rev"]
    inside = [b for d in in_days for b in _day_rows(d)]
    for b in inside[:3]:
        b["c"] = 10.25                                         # three restated bars; the other 101 are twins
    rows = ([b for d in old_days for b in _day_rows(d)] + inside + [b for d in new_days for b in _day_rows(d)])
    calls, bumps = _record_puts(monkeypatch)
    monkeypatch.setattr(rth, "TEST_MARKET_HOURS", True)
    assert bars_fetch._put_bars_bounded("SLC", "15", rows) == len(rows)
    sizes = [len(ts) for ts, _ in calls]
    # the changes inside the stored span: ONE transaction, the three restated bars only (no twin is rewritten)
    assert calls[0][0] == sorted(int(b["t"]) for b in inside[:3])
    # every later slice is short; newer rows oldest first, then older rows newest first (the series stays contiguous)
    # (each later slice is sized from the last one's measured hold: the first is SLICE_FIRST_ROWS, none past the cap)
    assert len(calls) > 3 and sizes[1] <= rth.SLICE_FIRST_ROWS and max(sizes[1:]) <= rth.SLICE_MAX_ROWS, sizes
    first_new = min(int(b["t"]) for d in new_days for b in _day_rows(d))
    order = [ts for ts, _ in calls[1:]]
    newer = [ts for ts in order if ts[0] >= first_new]
    older = [ts for ts in order if ts[0] < first_new]
    assert [t for ts in newer for t in ts] == sorted(t for ts in newer for t in ts)
    assert all(a[0] > b[-1] for a, b in zip(older, older[1:])), "older slices must go newest first"
    assert all(acc for _, acc in calls), "a slice bumps rev only"
    assert bumps == [1], "one history bump for the whole write"
    assert rth.pending_bumps() == [], "the bump's marker is cleared"
    # what the store holds is exactly what one write would have left
    held = bars_sqlite.get_bars_since("SLC", "15", 0)
    assert len(held) == len(rows)
    assert {int(r[0]): r[4] for r in held} == {int(b["t"]): b["c"] for b in rows}
    assert bars_sqlite.series_meta("SLC", "15")["history_rev"] > h0


def test_CONTROL_outside_market_hours_the_write_is_one_put_as_before(real_store, monkeypatch):
    """(2026-12-22) only with BARS_WRITE_SLICE_ALL_HOURS=0: by default the write slices at every hour
    (tests/test_bars_write_lock_slices.py)."""
    old_days, in_days, new_days = _days(35, 4, 27)
    rows = [b for d in old_days + in_days + new_days for b in _day_rows(d)]
    calls, bumps = _record_puts(monkeypatch)
    monkeypatch.setattr(rth, "TEST_MARKET_HOURS", False)
    monkeypatch.setattr(rth, "SLICE_ALL_HOURS", False)
    bars_fetch._put_bars_bounded("ONE", "15", rows)
    assert [len(ts) for ts, _ in calls] == [len(rows)] and calls[0][1] is False and bumps == []


def test_a_small_write_is_one_put_even_in_market_hours(real_store, monkeypatch):
    rows = _day_rows(_dt.date(2016, 6, 30))
    calls, _ = _record_puts(monkeypatch)
    monkeypatch.setattr(rth, "TEST_MARKET_HOURS", True)
    bars_fetch._put_bars_bounded("SMALL", "15", rows)
    assert [len(ts) for ts, _ in calls] == [26]


@pytest.mark.parametrize("fn", ["_put_fetched_intraday", "_local_tail_repair", "_fill_to_window"])
def test_the_background_writers_write_through_the_sliced_writer(fn):
    src = inspect.getsource(getattr(bars_fetch, fn))
    assert "_put_bars_bounded(" in src and "_sqlite.put_bars(" not in src


def test_the_bg_delta_full_refetch_writes_through_the_sliced_writer():
    src = inspect.getsource(bars_fetch._get_bars_body)   # (2026-12-22) the body of `_get_bars_inner`
    assert "_put_bars_bounded(_sym, _tf, new, date_tf=_dtf)" in src
    assert "_sqlite.put_bars(_sym, _tf, new, date_tf=_dtf)" not in src.split("if _partial:")[1].split("else:")[0]


# ── a short `to=` window answers at once ─────────────────────────────────────────────────────────────────────────────

def test_a_short_window_answers_from_the_store_at_once_while_its_fill_runs(store, monkeypatch):
    assert bars_fetch._TO_SHORT_WAIT_PROD == 0.0
    monkeypatch.setattr(bars_fetch, "_TO_SHORT_WAIT_SECONDS", bars_fetch._TO_SHORT_WAIT_PROD)
    _put("NOWAIT", _sessions(END, 37))
    gate = threading.Event()
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", lambda *a, **k: gate.wait(5) and [])
    try:
        t0 = time.perf_counter()
        r = bars_fetch._get_bars_to_response("NOWAIT", "15", ASK, TO)
        elapsed = time.perf_counter() - t0
        assert elapsed < 0.5, f"the short window waited {elapsed:.2f}s for its fill"
        _assert_flagged_short(r, 962)
    finally:
        gate.set()


def test_a_chart_never_waits_for_a_fill_slot(store, monkeypatch):
    _put("NOSLOT2", _sessions(END, 20))
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", lambda *a, **k: pytest.fail("fetched without a slot"))
    n = _saturate(bars_fetch._replay_cold_sem)
    try:
        t0 = time.perf_counter()
        r = bars_fetch._get_bars_to_response("NOSLOT2", "15", ASK, TO)
        elapsed = time.perf_counter() - t0
    finally:
        for _ in range(n):
            bars_fetch._replay_cold_sem.release()
    assert elapsed < 0.5, f"a chart waited {elapsed:.2f}s for a fill slot"
    _assert_flagged_short(r, 520)
