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


@pytest.fixture
def sync_jobs(monkeypatch):
    """The overlay's background write runs inline (deterministic rails)."""
    monkeypatch.setattr(bars_fetch, "_bounded_job", lambda key, fn, *a, **k: fn() or True)


def test_F1_an_unchanged_completed_period_is_not_written(store, monkeypatch, clock, sync_jobs):
    clock(2026, 11, 28, 12, 0)
    _seed_through("W", FRI, monkeypatch)
    writes = []
    real = bars_fetch._wm_write
    monkeypatch.setattr(bars_fetch, "_wm_write",
                        lambda t, tf, todo, pre: writes.append((todo, pre)) or real(t, tf, todo, pre))
    _overlay("W")
    assert writes and all(not pre for _todo, pre in writes)   # the tail written, no completed period behind it


def test_B1_an_undone_period_is_never_rewritten(store, monkeypatch, clock, sync_jobs):
    clock(2026, 11, 28, 12, 0)
    _seed_through("W", FRI, monkeypatch)
    _partialize("AAA", "W", 20261113)
    partial = {x[0]: x for x in bars_sqlite.get_bars("AAA", "W", 400)}[20261113]
    _overlay("W")
    assert {x[0]: x for x in bars_sqlite.get_bars("AAA", "W", 400)}[20261113] != partial
    assert bars_fetch.wm_undo("AAA", "W")["restored"] == 1
    rows, _last = _overlay("W")
    assert {x[0]: x for x in bars_sqlite.get_bars("AAA", "W", 400)}[20261113] == partial
    assert {x[0]: x for x in rows}[20261113] == partial                    # nor served over


def test_B1_the_off_switch_keeps_serving_but_writes_nothing_behind_the_tail(store, monkeypatch, clock, sync_jobs):
    clock(2026, 11, 28, 12, 0)
    daily, derived, stored = _seed_through("W", FRI, monkeypatch)
    want = {int(p["t"].replace("-", "")): p for p in derived}
    _partialize("AAA", "W", 20261113)
    partial = {x[0]: x for x in bars_sqlite.get_bars("AAA", "W", 400)}[20261113]
    monkeypatch.setenv("BARS_WM_BACK_WRITE", "0")
    rows, _last = _overlay("W")
    assert {x[0]: x for x in rows}[20261113][4] == pytest.approx(want[20261113]["c"])
    assert {x[0]: x for x in bars_sqlite.get_bars("AAA", "W", 400)}[20261113] == partial


def test_N1_a_row_changed_between_the_overlay_and_the_job_is_left_and_N2_nothing_is_logged(store, monkeypatch, clock):
    clock(2026, 11, 28, 12, 0)
    daily, derived, stored = _seed_through("W", FRI, monkeypatch)
    want = {int(p["t"].replace("-", "")): p for p in derived}
    _partialize("AAA", "W", 20261113)
    held = {x[0]: x for x in bars_sqlite.get_bars("AAA", "W", 400)}[20261113]
    bars_sqlite.put_bars("AAA", "W", [{"t": "2026-11-13", "o": held[1], "h": held[2], "l": held[3],
                                       "c": held[4] * 1.001, "v": held[5]}], date_tf=True)   # a writer in between
    changed = {x[0]: x for x in bars_sqlite.get_bars("AAA", "W", 400)}[20261113]
    bars_fetch._wm_write("AAA", "W", [dict(want[20261113])], [held])
    assert {x[0]: x for x in bars_sqlite.get_bars("AAA", "W", 400)}[20261113] == changed
    assert bars_sqlite._conn().execute("SELECT COUNT(*) FROM wm_rewrite_undo").fetchone()[0] == 0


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


# ── 2026-12-10: the period IN PROGRESS refuses the overlay (a few shares bought later than the day's own bar); the
#    completed ones behind it are still the daily's in the FIRST answer, and the tail still revalidates ──────────────

def _ahead(tf, last, monkeypatch, *more):
    """A stored tail 6 shares ahead of its daily (the overlay is refused), and the completed periods `more` frozen."""
    daily, derived, stored = _seed_through(tf, last, monkeypatch)
    r = bars_sqlite.get_bars("AAA", tf, 1)[-1]
    k = str(r[0])
    p = derived[-1]
    bars_sqlite.put_bars("AAA", tf, [{"t": f"{k[:4]}-{k[4:6]}-{k[6:]}", "o": p["o"], "h": p["h"], "l": p["l"], "c": p["c"],
                                      "v": int(p["v"]) + 6}], date_tf=True)
    for key in more:
        _partialize("AAA", tf, key)
    assert _overlay(tf) is None, "NON-VACUITY: the overlay is refused"
    return {int(x["t"].replace("-", "")): x for x in derived}, {x[0]: x for x in bars_sqlite.get_bars("AAA", tf, 400)}


def _first_answer(tf):
    import json
    bars_fetch.cache.delete_prefix("bars_AAA_")
    body = json.loads(bars_fetch._get_bars_inner("AAA", tf, 40).body)
    return {int(b["t"].replace("-", "")): (b["o"], b["h"], b["l"], b["c"], b["v"]) for b in body["bars"]}


def _of(p):
    return tuple(float(p[x]) for x in "ohlc") + (int(p["v"]),)


CASES = [("W", FRI, (2026, 11, 28, 12, 0), (20261113, 20261120)), ("M", date(2026, 12, 2), (2026, 12, 2, 21, 0), (20261101,))]


@pytest.mark.parametrize("tf, last, at, frozen", CASES)
def test_A1_the_first_answer_behind_a_refused_tail_is_the_dailys(store, monkeypatch, clock, sync_jobs, tf, last, at, frozen):
    clock(*at)
    want, held = _ahead(tf, last, monkeypatch, *frozen)
    tail = max(held)
    got = _first_answer(tf)
    for k in frozen:
        assert got[k] == pytest.approx(_of(want[k])) != pytest.approx(held[k][1:6]), k
    assert got[tail] == pytest.approx(held[tail][1:6]), "the period in progress is not the daily's to change"
    assert bars_fetch._needs_fresh(tail, tf, "AAA"), "it still revalidates"
    now = {x[0]: x for x in bars_sqlite.get_bars("AAA", tf, 400)}
    for k in frozen:
        assert now[k][1:6] == pytest.approx(_of(want[k])), "written as the overlay writes it"
    assert bars_sqlite._conn().execute("SELECT COUNT(*) FROM wm_rewrite_undo").fetchone()[0] == len(frozen)
    assert bars_fetch._wm_completed_only("AAA", tf, list(now.values()), 20261127 if tf == "W" else 20261202) is None, "once"


def test_A2_the_overlays_own_guards_hold(store, monkeypatch, clock, sync_jobs):
    clock(2026, 11, 28, 12, 0)
    want, held = _ahead("W", FRI, monkeypatch, 20261113, 20261120)
    rows = [held[k] for k in sorted(held)]
    completed = lambda: bars_fetch._wm_completed_only("AAA", "W", rows, 20261127)   # noqa: E731
    with monkeypatch.context() as m:
        m.setattr(bars_fetch, "_wm_daily_source", lambda t, d=None: None)
        assert completed() is None, "a daily that does not run into the present"
    assert bars_fetch._wm_completed_only("AAA", "W", rows, None) is None
    bars_sqlite._conn().execute("DELETE FROM ohlcv WHERE ticker='AAA' AND tf='D' AND ts=20261111")       # a hole in one
    bars_sqlite._conn().commit()
    got = {r[0]: r for r in completed()}
    assert got[20261113] == held[20261113] and got[20261120][4] == pytest.approx(want[20261120]["c"])
    assert bars_fetch.wm_undo("AAA", "W")["restored"] == 1
    assert completed() is None, "an undone period is never served over again"
