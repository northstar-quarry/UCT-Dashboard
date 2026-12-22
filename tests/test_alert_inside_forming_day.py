"""⭐⭐ (2026-12-21) an intraday alert's read of the period the bar is INSIDE reads today as it forms.

``alert_daily_supply.finished`` cuts every stored row of the alert's own New York day (a read of the last finished day
never sees today), so a Deepvue weekly read (the week the bar is inside, measured on Deepvue's real chart), its own daily
read (SEC-15) and its raw daily walk placed today's 5 minute bars on no row: None all session, an alert that could never
fire intraday while the chart drew from the open. Now a read of the day the bar is inside is handed today's forming row,
built from the alert's OWN regular-session bars (``frame_for(..., forming=True)``, ``forming_row``). The REAL ``frame_for``
and ``finished`` run here: only the store under them (``daily_rows``, ``asked_on``) is the fixture, and it HOLDS a stored row
for today, which must still be cut."""
from __future__ import annotations

import datetime as dt
import math

import pytest

from api.services import alert_daily_supply as ads
from api.services import alert_user_series as aus
from api.services import script_server_lane as ssl

TODAY = dt.date(2026, 12, 21)                       # a Monday: a new week begins today


def _days(n):
    out, d = [], TODAY - dt.timedelta(days=1)
    while len(out) < n:
        if d.weekday() < 5:
            out.append(d)
        d -= dt.timedelta(days=1)
    return out[::-1]


DAYS = _days(80)
STORED = [{"t": d.isoformat(), "o": 100 + j, "h": 102 + j, "l": 99 + j, "c": 100.5 + j + 3 * math.sin(j / 4), "v": 1e6}
          for j, d in enumerate(DAYS)]
# the store also holds today's row as last read (stale, mid-morning): never handed over
STALE_TODAY = {"t": TODAY.isoformat(), "o": 1.0, "h": 1.0, "l": 1.0, "c": 1.0, "v": 1.0}


def _five(closes, premarket=True):
    """Today's 5 minute bars from 9:30 ET (14:30Z in December), after one pre-market bar whose prices are absurd."""
    base = int(dt.datetime(2026, 12, 21, 14, 30, tzinfo=dt.timezone.utc).timestamp())
    out = [{"t": base - 90 * 60, "o": 999.0, "h": 999.0, "l": 0.5, "c": 999.0, "v": 5}] if premarket else []
    for k, c in enumerate(closes):
        out.append({"t": base + 300 * k, "o": c - 0.5, "h": c + 1, "l": c - 1, "c": c, "v": 1000})
    return out


@pytest.fixture(autouse=True)
def _store(monkeypatch):
    monkeypatch.setattr(ads, "daily_rows", lambda ticker, depth: [dict(r) for r in STORED] + [dict(STALE_TODAY)])
    monkeypatch.setattr(ads, "asked_on", lambda ticker: TODAY.isoformat())     # asked today: yesterday is final


def _weeks_through_today(today_close):
    out, last = [], None
    for r, d in zip(STORED, DAYS):
        k = d.isocalendar()[:2]
        if k == last:
            out[-1] = r["c"]
        else:
            out.append(r["c"])
            last = k
    out.append(today_close)                        # today opens a new week: its close so far
    return out


def _ema3(cl):
    e = sum(cl[:3]) / 3
    for x in cl[3:]:
        e = 0.5 * x + 0.5 * e
    return e


def test_THE_CASE_the_forming_row_is_today_from_the_alerts_own_regular_session_bars():
    bars = _five([200.0, 203.0, 201.0])
    frame, why = ads.frame_for("NVDA", [], [], bars, forming=True)
    assert why is None
    assert frame["bars"][-1] == {"t": TODAY.isoformat(), "o": 199.5, "h": 204.0, "l": 199.0, "c": 201.0, "v": 3000}
    assert frame["newestFinal"] is False
    assert [r["t"] for r in frame["bars"]].count(TODAY.isoformat()) == 1          # the stale stored row is cut
    # CONTROL: a read of the last finished day never sees today
    plain, _ = ads.frame_for("NVDA", [], [], bars)
    assert plain["bars"][-1]["t"] == DAYS[-1].isoformat() and plain["newestFinal"] is True


def test_a_weekly_read_of_the_week_the_bar_is_inside_reads_from_the_open():
    bars = _five([200.0, 203.0, 201.0])
    got = aus._periods_inside_read(ssl.parse_read_key("|W|ema(close,3)|now"), bars, "5", "NVDA")
    want = _ema3(_weeks_through_today(201.0))
    assert len(got["v"]) == len(bars)
    assert all(v == pytest.approx(want, abs=1e-9) for v in got["v"]), got["v"]   # every bar of today, from the open


def test_a_daily_read_of_the_day_the_bar_is_inside_reads_today_and_the_last_finished_day_does_not():
    bars = _five([200.0, 203.0, 201.0])
    inside = aus._script_read_fn("u_fd", "|D|close|now", "", "D", "close", 0, inside=True)
    done = aus._script_read_fn("u_fd", "|D|close|0", "", "D", "close", 0, inside=False)
    col_in = inside.column(bars, {}, "5", "NVDA")
    col_done = done.column(bars, {}, "5", "NVDA")
    assert col_in[-1] == pytest.approx(201.0) and col_in[1] == pytest.approx(201.0)
    assert col_done[-1] == pytest.approx(STORED[-1]["c"])          # yesterday's, never today's
    again = done.column(_five([300.0, 310.0, 305.0]), {}, "5", "NVDA")
    assert again[-1] == pytest.approx(STORED[-1]["c"])             # and it does not move with today's bars


def test_another_symbols_day_as_it_forms_is_refused_by_name():
    bars = _five([200.0])
    other = aus._script_read_fn("u_fd", "SPY|D|close|now", "SPY", "D", "close", 0, inside=True)
    said = other.withheld(bars, {}, "5", "NVDA")
    assert said and "SPY" in said and "as it forms" in said
    frame, why = ads.frame_for("NVDA", ["SPY"], [], bars, forming=True, forming_others=["SPY"])
    assert frame is None and why[0] == ads.NOT_FINISHED


def test_the_periods_read_passes_the_supplys_own_code_through(monkeypatch):
    monkeypatch.setattr(ads, "asked_on", lambda ticker: None)                 # yesterday not yet confirmed
    got = aus._periods_inside_read(ssl.parse_read_key("|W|close|now"), _five([200.0]), "5", "NVDA")
    assert got["guard"] == ads.NOT_FINISHED


def test_before_the_open_there_is_no_forming_row():
    assert ads.forming_row(_five([], premarket=True), TODAY.isoformat()) is None
