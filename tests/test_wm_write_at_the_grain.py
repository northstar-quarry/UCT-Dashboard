"""A DERIVED WEEK / MONTH IS WRITTEN, SERVED AND COMPARED AT THE STORE'S GRAIN (2026-12-22).

The defect (read only, bars-api 2026-12-22): `bars_fetch._wm_write` writes the completed periods behind the W / M tail
with a raw compare-and-set UPDATE, not through a door, and bound the daily's resample as it came. bars-api's W rows went
past the grain 2026-12-04..19 (ALLY W 12-11 high 37.560326, KLIC W 12-04 66.066258, HLNE W 11-20 93.638637, IQ W 11-27
open 0.52875) and the nightly W / M device export refused those tickers (`[wm-served] X W: OffGrainError`). And
`_wm_differs` compared the unrounded resample exactly, so IQ's week was rewritten 7 times between 0.5288 and 0.52875.
Pinned:
  * a back-period write stores every price at the grain (`bars_sqlite.stored_image`), and serves what it stores;
  * an off-grain derivation is written ONCE, then never again (the flip-flop);
  * a row stored past the grain a sub-tick above its on-grain daily is put back at the grain (it is not "ahead");
  * the daily-phantom removal's W / M rewrite (the same raw UPDATE shape) stores at the grain too.
A real bars.db in a temp dir; synthetic prices.
"""
from __future__ import annotations

import sqlite3
from datetime import date

import pytest

from api.services import bars_fetch, bars_sqlite
from tests.test_bars_daily_phantom import env, go, rows as ph_rows  # noqa: F401
from tests.test_bars_wm_from_live_daily import _seed_through, clock, store  # noqa: F401

FRI = date(2026, 11, 27)
WK = 20261113                                    # a completed week behind the stored tail (20261127)


@pytest.fixture
def sync_jobs(monkeypatch):
    """The background W / M write runs inline (deterministic rails)."""
    monkeypatch.setattr(bars_fetch, "_bounded_job", lambda key, fn, *a, **k: fn() or True)


def _row(sym: str, tf: str, k: int):
    """The row AS STORED (raw SQL, never the read door)."""
    return bars_sqlite._conn().execute("SELECT ts, o, h, l, c, v FROM ohlcv WHERE ticker=? AND tf=? AND ts=?",
                                       (sym, tf, int(k))).fetchone()


def _raw_set(sym: str, tf: str, k: int, **vals) -> None:
    """Set fields of one stored row EXACTLY (past the grain: a row the old raw write, or a pre-door writer, left)."""
    c = bars_sqlite._conn()
    c.execute(f"UPDATE ohlcv SET {', '.join(f'{f}=?' for f in vals)} WHERE ticker=? AND tf=? AND ts=?",
              (*vals.values(), sym, tf, int(k)))
    c.commit()


def _writes(sym: str = "AAA", tf: str = "W") -> int:
    """How many back-period rewrites were made (each logged in `wm_rewrite_undo`)."""
    try:
        return bars_sqlite._conn().execute("SELECT COUNT(*) FROM wm_rewrite_undo WHERE ticker=? AND tf=?",
                                           (sym, tf)).fetchone()[0]
    except sqlite3.OperationalError:            # no table: nothing was ever rewritten
        return 0


def _pass(sym: str = "AAA", tf: str = "W"):
    """One W read's correction of the completed periods behind the tail (the path that wrote bars-api's rows)."""
    return bars_fetch._wm_completed_only(sym, tf, bars_sqlite.get_bars(sym, tf, 400),
                                         bars_sqlite.get_last_ts(sym, "D"))


def _partialize(sym: str, tf: str, key: int) -> None:
    """The held row `key` frozen as the partial bar that first arrived (same open, narrower range, less volume)."""
    r = _row(sym, tf, key)
    o, h, l, c, v = r[1:6]
    k = str(key)
    bars_sqlite.put_bars(sym, tf, [{"t": f"{k[:4]}-{k[4:6]}-{k[6:]}", "o": o, "h": (o + h) / 2, "l": (o + l) / 2,
                                    "c": (o + c) / 2, "v": int(v * 0.2)}], date_tf=True)


def test_an_off_grain_derivation_is_written_once_at_the_grain_then_never_again(store, monkeypatch, clock, sync_jobs):
    clock(2026, 11, 28, 12, 0)                   # Saturday: the stored daily runs through Friday 11-27
    _daily, derived, _stored = _seed_through("W", FRI, monkeypatch)
    want = {int(p["t"].replace("-", "")): dict(p) for p in derived}[WK]
    fri = _row("AAA", "D", WK)
    off = fri[2] + 0.000326                      # the week's high session, held past the grain (HLNE's 93.638637)
    _raw_set("AAA", "D", WK, h=off)
    want["h"] = off
    image = bars_sqlite.stored_image(want)
    assert image[1] != off and bars_sqlite.off_grain(*(want[x] for x in "ohlcv"))     # CONTROL: it needs rounding
    _partialize("AAA", "W", WK)                  # the held week is stale: one write is due

    out = _pass()
    assert out is not None and _writes() == 1
    assert _row("AAA", "W", WK) == (WK, *image)                       # stored at the grain ...
    assert not bars_sqlite.off_grain(*_row("AAA", "W", WK)[1:6])
    assert {r[0]: tuple(r) for r in out}[WK] == (WK, *image)          # ... and served as stored
    logged = bars_sqlite._conn().execute("SELECT o2, h2, l2, c2, v2 FROM wm_rewrite_undo").fetchone()
    assert tuple(logged) == image                                      # the undo log names the row as stored

    # the next reads: the held row IS its derivation at the grain, nothing to correct, nothing written (IQ: 7 rewrites)
    assert _pass() is None and _pass() is None
    assert _writes() == 1 and _row("AAA", "W", WK) == (WK, *image)


def test_a_row_held_past_the_grain_a_sub_tick_above_its_daily_is_put_back_at_the_grain(store, monkeypatch, clock,
                                                                                         sync_jobs):
    clock(2026, 11, 28, 12, 0)
    _daily, derived, _stored = _seed_through("W", FRI, monkeypatch)
    want = {int(p["t"].replace("-", "")): dict(p) for p in derived}[WK]
    image = bars_sqlite.stored_image(want)
    held = _row("AAA", "W", WK)
    assert held == (WK, *image)                                        # CONTROL: the store held the daily's week
    _raw_set("AAA", "W", WK, h=held[2] + 0.000026, v=held[5] + 1)      # ALLY W 12-11: 37.5603 -> 37.560326, +1 share
    assert bars_sqlite.off_grain(*_row("AAA", "W", WK)[1:6])

    _pass()
    # +1 share IS trading the daily lacks: refused, the row left as it is (the guard holds)
    assert _row("AAA", "W", WK)[2] == held[2] + 0.000026 and _writes() == 0

    _raw_set("AAA", "W", WK, v=held[5])                                # only the sub-tick high remains
    assert not bars_fetch._wm_ahead_of_daily(_row("AAA", "W", WK), want)
    _pass()
    assert _row("AAA", "W", WK) == (WK, *image) and _writes() == 1     # put back at the grain, once
    assert _pass() is None and _writes() == 1


def test_a_whole_tick_above_the_daily_is_still_ahead(store, monkeypatch, clock, sync_jobs):
    """CONTROL for the rail above: a stored high one grain tick above the daily is trading the daily lacks."""
    clock(2026, 11, 28, 12, 0)
    _daily, derived, _stored = _seed_through("W", FRI, monkeypatch)
    want = {int(p["t"].replace("-", "")): dict(p) for p in derived}[WK]
    held = _row("AAA", "W", WK)
    _raw_set("AAA", "W", WK, h=round(held[2] + 0.0001, 4))
    assert bars_fetch._wm_ahead_of_daily(_row("AAA", "W", WK), want)
    _pass()
    assert _row("AAA", "W", WK)[2] == round(held[2] + 0.0001, 4) and _writes() == 0


def test_the_phantom_removals_week_and_month_rewrite_is_stored_at_the_grain(env):
    sq, v = env
    # the week's (and the month's) highest session left after the removal, held past the grain
    keep = 20261202
    d = ph_rows(sq, "D")[keep]
    _raw_set("XLP", "D", keep, h=d[1] + 0.000026)
    assert bars_sqlite.off_grain(*ph_rows(sq, "D")[keep])               # CONTROL
    rec = go(v)
    assert rec["count"]["removed"] == 2
    for tf in ("W", "M"):
        k = bars_fetch._wm_key_of(tf, keep)
        got = ph_rows(sq, tf)[k]
        assert got[1] == round(d[1] + 0.000026, 4), (tf, got)           # rewritten from the daily without the phantom
        assert not bars_sqlite.off_grain(*got), (tf, got)
