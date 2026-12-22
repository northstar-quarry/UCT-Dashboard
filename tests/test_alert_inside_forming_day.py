"""⭐⭐ (2026-12-21) an intraday alert's read of the period the bar is INSIDE reads today as it forms.

``alert_daily_supply.finished`` cuts every stored row of the alert's own New York day (a read of the last finished day
never sees today), so a Deepvue weekly read (the week the bar is inside, measured on Deepvue's real chart), its own daily
read (SEC-15) and its raw daily walk placed today's 5 minute bars on no row: None all session, an alert that could never
fire intraday while the chart drew from the open. Now a read of the day the bar is inside is handed today's forming row,
built from the alert's OWN regular-session bars (``frame_for(..., forming=True)``, ``forming_row``). The REAL ``frame_for``
and ``finished`` run here: only the store under them (``daily_rows``, ``asked_on``) is the fixture, and it HOLDS a stored row
for today, which must still be cut.

⛔⛔ (2026-12-21, review of #5859) EACH BAR READS THE DAY SO FAR THROUGH ITSELF (``running_rows``), NEVER A LATER BAR: one
row for the day, from every bar handed in, put the forming bar's price into the judged bar, its ``prev`` and every
catch-up bar (``_closed_judgements`` is handed the forming bar after the closed one)."""
from __future__ import annotations

import datetime as dt
import math

import pytest

from api.services import alert_daily_supply as ads
from api.services import alert_user_series as aus
from api.services import script_server_lane as ssl
from api.services import ast_interpret
from api.services import indicator_alert_evaluator as ev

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


def _five(closes, premarket=True, day=(2026, 12, 21)):
    """Today's 5 minute bars from 9:30 ET (14:30Z in December), after one pre-market bar whose prices are absurd."""
    base = int(dt.datetime(*day, 14, 30, tzinfo=dt.timezone.utc).timestamp())
    out = [{"t": base - 90 * 60, "o": 999.0, "h": 999.0, "l": 0.5, "c": 999.0, "v": 5}] if premarket else []
    for k, c in enumerate(closes):
        out.append({"t": base + 300 * k, "o": c - 0.5, "h": c + 1, "l": c - 1, "c": c, "v": 1000})
    return out


@pytest.fixture(autouse=True)
def _store(monkeypatch):
    ast_interpret._TODAY_MEMO.clear()
    monkeypatch.setattr(ads, "daily_rows", lambda ticker, depth: [dict(r) for r in STORED] + [dict(STALE_TODAY)])
    monkeypatch.setattr(ads, "asked_on", lambda ticker: TODAY.isoformat())     # asked today: yesterday is final


def _so_far(closes):
    """the day so far through each bar of ``_five(closes)``'s regular session"""
    out, h, lo = [], None, None
    for k, c in enumerate(closes):
        h = c + 1 if h is None else max(h, c + 1)
        lo = c - 1 if lo is None else min(lo, c - 1)
        out.append({"t": TODAY.isoformat(), "o": closes[0] - 0.5, "h": h, "l": lo, "c": c, "v": 1000 * (k + 1)})
    return out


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


def test_THE_CASE_each_bar_reads_the_day_so_far_through_itself_never_a_later_bar():
    bars = _five([200.0, 203.0, 201.0])
    frame, why = ads.frame_for("NVDA", [], [], bars, forming=True)
    assert why is None
    assert frame["bars"][-1]["t"] == DAYS[-1].isoformat() and frame["newestFinal"] is True   # the finished days only
    assert all(r["t"] != TODAY.isoformat() for r in frame["bars"])                         # the stale stored row is cut
    assert frame["today"]["rows"] == [None] + _so_far([200.0, 203.0, 201.0])              # pre-market: no row
    # CONTROL: a read of the last finished day is handed no day so far at all
    plain, _ = ads.frame_for("NVDA", [], [], bars)
    assert "today" not in plain and plain["bars"][-1]["t"] == DAYS[-1].isoformat()


def test_a_weekly_read_of_the_week_the_bar_is_inside_reads_the_week_through_each_bar():
    closes = [200.0, 203.0, 201.0]
    got = aus._periods_inside_read(ssl.parse_read_key("|W|ema(close,3)|now"), _five(closes), "5", "NVDA")
    assert got["v"][0] is None                                                              # before the open
    for k, c in enumerate(closes):
        assert got["v"][k + 1] == pytest.approx(_ema3(_weeks_through_today(c)), abs=1e-9), (k, got["v"])
    assert len(set(round(v, 9) for v in got["v"][1:])) == 3                                 # it moves bar by bar


def test_a_daily_read_of_the_day_the_bar_is_inside_reads_each_bar_and_the_last_finished_day_does_not():
    bars = _five([200.0, 203.0, 201.0])
    inside = aus._script_read_fn("u_fd", "|D|close|now", "", "D", "close", 0, inside=True)
    done = aus._script_read_fn("u_fd", "|D|close|0", "", "D", "close", 0, inside=False)
    col_in = inside.column(bars, {}, "5", "NVDA")
    assert col_in[1:] == pytest.approx([200.0, 203.0, 201.0]) and col_in[0] is None
    col_hi = aus._script_read_fn("u_fd", "|D|high|now", "", "D", "high", 0, inside=True).column(bars, {}, "5", "NVDA")
    assert col_hi[1:] == pytest.approx([201.0, 204.0, 204.0])                               # the running high
    col_done = done.column(bars, {}, "5", "NVDA")
    assert col_done[-1] == pytest.approx(STORED[-1]["c"])          # yesterday's, never today's
    again = done.column(_five([300.0, 310.0, 305.0]), {}, "5", "NVDA")
    assert again[-1] == pytest.approx(STORED[-1]["c"])             # and it does not move with today's bars


def test_a_later_bar_never_moves_an_earlier_bars_value():
    a = aus._script_read_fn("u_fd", "|D|high|now", "", "D", "high", 0, inside=True)
    before = a.column(_five([200.0, 203.0]), {}, "5", "NVDA")
    after = a.column(_five([200.0, 203.0, 250.0]), {}, "5", "NVDA")          # a spike on the newest bar
    assert after[:3] == before and after[3] == pytest.approx(251.0)


def test_a_read_naming_the_alerts_own_symbol_is_its_own_day():
    bars = _five([200.0, 203.0, 201.0])
    own = aus._script_read_fn("u_fd", "NVDA|D|close|now", "NVDA", "D", "close", 0, inside=True)
    assert own.withheld(bars, {}, "5", "NVDA") is None
    assert own.column(bars, {}, "5", "NVDA")[1:] == pytest.approx([200.0, 203.0, 201.0])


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


def _at_et(day, hh, mm, c, **kw):
    t = int(dt.datetime(*day, hh + 5, mm, tzinfo=dt.timezone.utc).timestamp())     # EST: UTC-5 in December
    return dict({"t": t, "o": c - 0.5, "h": c + 1, "l": c - 1, "c": c, "v": 100}, **kw)


def test_a_half_day_closes_at_one_oclock():
    half = (2026, 12, 24)                                      # NYSE early close, 13:00
    bars = [_at_et(half, 9, 30, 100.0), _at_et(half, 12, 55, 101.0), _at_et(half, 13, 0, 500.0), _at_et(half, 15, 0, 600.0)]
    rows = ads.running_rows(bars, "2026-12-24")
    assert rows[2] == rows[1] == rows[3] and rows[3]["h"] == 102.0 and rows[3]["c"] == 101.0
    # CONTROL: on a full day 13:00 is in the session
    full = (2026, 12, 23)
    rows_f = ads.running_rows([_at_et(full, 9, 30, 100.0), _at_et(full, 13, 0, 500.0)], "2026-12-23")
    assert rows_f[1]["c"] == 500.0


def test_no_volume_is_none_and_the_open_is_the_first_bar_that_has_one():
    day = (2026, 12, 21)
    bars = [_at_et(day, 9, 30, 100.0, o=None, v=None), _at_et(day, 9, 35, 101.0, v=None), _at_et(day, 9, 40, 102.0)]
    rows = ads.running_rows(bars, TODAY.isoformat())
    assert rows[0]["o"] is None and rows[0]["v"] is None
    assert rows[1]["o"] == 100.5 and rows[1]["v"] is None
    assert rows[2]["o"] == 100.5 and rows[2]["v"] == 100


def test_after_the_close_the_stored_row_stands_once_it_is_finished(monkeypatch):
    day = (2026, 12, 21)
    bars = [_at_et(day, 9, 30, 200.0), _at_et(day, 15, 55, 201.0), _at_et(day, 16, 5, 999.0)]
    official = {"t": TODAY.isoformat(), "o": 199.0, "h": 210.0, "l": 190.0, "c": 205.0, "v": 9e6}
    monkeypatch.setattr(ads, "daily_rows", lambda ticker, depth: [dict(r) for r in STORED] + [dict(official)])
    frame, _ = ads.frame_for("NVDA", [], [], bars, forming=True)
    assert frame["today"]["rows"][2]["c"] == 201.0                   # not yet proven finished: the session so far
    monkeypatch.setattr(ads, "asked_on", lambda ticker: "2026-12-22")
    frame, _ = ads.frame_for("NVDA", [], [], bars, forming=True)
    assert frame["today"]["rows"][2] == official                     # finished: the stored row
    assert frame["today"]["rows"][1]["c"] == 201.0                   # a bar of the session still reads its own day so far


def test_THE_EVALUATOR_a_forming_bar_after_the_closed_one_never_enters_a_judged_value(monkeypatch):
    """``_closed_judgements`` is handed the forming bar after the closed one: the judged bar, its ``prev`` and every
    catch-up bar read the day through themselves only. A cross above 202 at bar 1 fires there, once; a spike on the
    forming bar changes nothing."""
    fn = aus._script_read_fn("u_fd", "|D|close|now", "", "D", "close", 0, inside=True)
    monkeypatch.setattr(ev, "_user_value_function", lambda alert, bars=None: fn)
    alert = {"id": 1, "user_id": "u1", "sym": "NVDA", "tf": "5", "indicator": "u_fd", "condition": "cross_above",
             "threshold": 202.0, "params_json": "{}"}

    def judged(spike):
        bars = _five([200.0, 203.0, 201.0, 199.0, spike], premarket=False)
        now = bars[-1]["t"] + 60                                   # the newest bar is still forming
        return ev._closed_judgements(alert, bars, now_epoch=now, judged_through=bars[0]["t"] + 300)
    a = judged(260.0)
    assert [(round(v, 6), t, k) for v, t, k in a] == [(203.0, True, 1), (201.0, False, 2), (199.0, False, 3)], a
    assert judged(150.0) == a


def test_the_raw_daily_walk_is_never_handed_the_forming_day():
    """One array for every bar: today's row in it would be the day as of the newest bar on every bar of today."""
    bars = _five([200.0, 203.0, 201.0])
    got = aus._daily_raw_read(ssl.parse_read_key("|D|close|raw"), {"|D|close|now": object(), "|D|close|0": object(),
                                                                    ssl.parse_read_key("|D|close|raw")["base"]: object()},
                              bars, "5", "NVDA")
    assert got["v"] == pytest.approx([r["c"] for r in STORED])           # the finished days only, no row for today
