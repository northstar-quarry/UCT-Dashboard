"""The nightly row reads a day's bad print the way the chart shows it (`snapshot_builder._without_lone_wicks`).

VZ, 2026-12-24: one print at 10.60 on a day that traded 40.06 to 40.73. The chart said 33% above the 52-week low and the
screener 384%. The bars here are invented to that shape."""
from __future__ import annotations

from datetime import date, timedelta

import pytest

from api.services import bars_corrections, bars_sanitize, bars_sqlite
from api.services.screener import snapshot_builder as b
from api.services.screener import technicals

BAD = 158                                                  # the session the print is on: 242 from the newest of 400


@pytest.fixture
def store(monkeypatch):
    days, d = [], date(2026, 12, 24)
    while len(days) < 400:
        if d.weekday() < 5:
            days.append(int(d.strftime("%Y%m%d")))
        d -= timedelta(days=1)
    rows = [[t, 40.0, 40.7, 39.6, 40.2, 1000] for t in reversed(days)]
    rows[BAD][3] = 10.6
    monkeypatch.setattr(bars_sqlite, "get_bars", lambda ticker, tf, n: [tuple(r) for r in rows])
    monkeypatch.setattr(bars_corrections, "keep_wicks", lambda ticker, src: {})
    return rows


def test_a_lone_bad_print_is_not_the_years_low(store):
    bars = b._read_daily_bars("VZ")
    assert bars[BAD]["l"] == 39.6 and [x["l"] for x in bars].count(39.6) == 400
    assert technicals.compute_technicals(bars)["dist_52w_low_pct"] == pytest.approx(1.52, abs=0.01)
    raw = [dict(zip("tohlcv", r)) for r in store]
    assert technicals.compute_technicals(raw)["dist_52w_low_pct"] > 270, "what the row said before"


def test_a_print_a_second_source_confirms_stays(store, monkeypatch):
    """The ledger writes its dates with dashes; the store's have none."""
    t = str(store[BAD][0])
    asked = []
    monkeypatch.setattr(bars_corrections, "keep_wicks",
                        lambda ticker, src: asked.append((ticker, src)) or {f"{t[:4]}-{t[4:6]}-{t[6:]}": {"l": 10.6}})
    assert b._read_daily_bars("VZ")[BAD]["l"] == 10.6
    assert asked == [("VZ", "store")]


def test_a_real_fall_the_next_day_agrees_with_is_left_alone(store):
    store[BAD + 1][3] = 11.0
    assert b._read_daily_bars("VZ")[BAD]["l"] == 10.6


def test_a_clamp_that_fails_costs_nothing(store, monkeypatch):
    def broken(*_a, **_k):
        raise RuntimeError("no ledger")
    monkeypatch.setattr(bars_sanitize, "_clamp_wicks", broken)
    bars = b._read_daily_bars("VZ")
    assert len(bars) == 400 and bars[BAD]["l"] == 10.6
