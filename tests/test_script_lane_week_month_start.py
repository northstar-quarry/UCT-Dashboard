"""⭐⭐ (2026-12-22, dev ask multi_timeframe-D004) ``bar.tf('W' | 'M', 'time' | 'day', k)`` ON THE SERVER: the calendar start
(Monday, or the 1st) of the finished week or month whose values ``bar.tf('W' | 'M', src, k)`` reads, as the alert lane and
the door's self-check supply it. The browser's twin is ``jsLaneWeekMonthStart.test.js``, on the same days and by the same
by-hand answers: a week whose Monday is a holiday, a month whose 1st is a weekend, and k beyond the history."""
from __future__ import annotations

import datetime as dt

import pytest

from api.services import alert_daily_supply as ads
from api.services import alert_user_series as aus
from api.services import script_server_lane as ssl

_FIRST, _LAST = dt.date(2026, 6, 29), dt.date(2026, 12, 9)      # a Monday, a Wednesday
DAYS = [d.isoformat() for d in (_FIRST + dt.timedelta(days=i) for i in range((_LAST - _FIRST).days + 1))
        if d.weekday() < 5 and d.isoformat() not in ("2026-09-07", "2026-11-26")]
DAILY = [{"t": t, "o": 100 + j, "h": 103 + j, "l": 98 + j, "c": 101 + j * 1.25, "v": 5000 + j} for j, t in enumerate(DAYS)]
OUTS = ("t0", "t2", "c0", "c2", "far", "d1")


def _src(code):
    return ("indicator({ timeframes: ['%s'], outputs: { t0: {}, t2: {}, c0: {}, c2: {}, far: {}, d1: {} }, compute(bar) {\n"
            "  const f = '%s', day = bar.tf(f, 'day', 1)\n"
            "  return { t0: bar.tf(f, 'time'), t2: bar.tf(f, 'time', 2), c0: bar.tf(f, 'close'), c2: bar.tf(f, 'close', 2),\n"
            "    far: bar.tf(f, 'time', 60), d1: day === null ? null : Number(day.replace(/-/g, '')) } } })" % (code, code))


def _start(code, day):
    """BY HAND: a day's Monday by stepping back to it, and its month's 1st."""
    d = dt.date.fromisoformat(day)
    if code == "M":
        return day[:8] + "01"
    while d.weekday():
        d -= dt.timedelta(days=1)
    return d.isoformat()


def _by_hand(code, day, k):
    starts = sorted({_start(code, t) for t in DAYS if _start(code, t) < _start(code, day)})
    if len(starts) <= k:
        return None, None
    s = starts[-1 - k]
    return s, DAILY[max(i for i, t in enumerate(DAYS) if _start(code, t) == s)]["c"]


def _iso(ms):
    return None if ms is None else dt.datetime.fromtimestamp(ms / 1000, dt.timezone.utc).date().isoformat()


def _run(code, bars, tf, declared=None):
    pytest.importorskip("quickjs")
    d = {"id": f"u_wm{code}", "compute": {"kind": "script", "source": _src(code), "timeframes": [declared or code]}}
    reads = aus._script_reads_supply(d, aus._script_read_fns(d["id"], d), bars, tf, "AAPL")
    cols = ssl.run(_src(code), bars, {}, reads)["columns"]
    return {k: list(cols[k]) for k in OUTS}


@pytest.mark.parametrize("code", ["W", "M"])
def test_THE_CASE_on_a_daily_run_the_start_of_the_period_whose_close_the_same_read_gives(code):
    r, dated = _run(code, DAILY, "D"), 0
    for i, day in enumerate(DAYS):
        for t, c, k in (("t0", "c0", 0), ("t2", "c2", 2)):
            if r[c][i] is None:              # the first period may have begun before the history: no close, no date
                assert r[t][i] is None, (day, t)
                continue
            dated += 1
            assert (_iso(r[t][i]), r[c][i]) == _by_hand(code, day, k), (day, t)
        assert r["far"][i] is None           # beyond the history
    assert dated > len(DAYS)


@pytest.mark.parametrize("code", ["W", "M"])
def test_the_read_itself_with_no_script(code):
    for k in (0, 2):
        got = ssl.period_starts(code, k, DAILY, "D")
        assert got[-1] is not None
        for i, day in enumerate(DAYS):
            assert got[i] is None or _iso(got[i]) == _by_hand(code, day, k)[0], (day, k)
    assert ssl.period_starts(code, 60, DAILY, "D") == [None] * len(DAILY)


def test_the_alert_lane_hands_it_the_daily_bars(monkeypatch):
    five = [{"t": int(dt.datetime.fromisoformat(d + "T15:00:00+00:00").timestamp()), "o": 1, "h": 2, "l": 0.5, "c": 1.5, "v": 10}
            for d in DAYS[-3:]]
    monkeypatch.setattr(ads, "daily_rows", lambda ticker, depth: [dict(r) for r in DAILY])
    monkeypatch.setattr(ads, "asked_on", lambda ticker: "2026-12-10")
    k = ssl.parse_read_key("|W|time")
    assert [_iso(v) for v in aus._period_start_read(k, {"|W|close": object()}, five, "5", "AAPL")["v"]] == ["2026-11-30"] * 2 + [None]
    assert aus._period_start_read(k, {}, five, "5", "AAPL")["guard"] == ssl.GUARD_READS_UNDECLARED


def test_a_holiday_monday_and_a_weekend_first():
    w, m = _run("W", DAILY, "D"), _run("M", DAILY, "D")
    at = DAYS.index
    assert "2026-09-07" not in DAYS
    assert _iso(w["t0"][at("2026-09-14")]) == "2026-09-07" and _iso(w["t0"][at("2026-09-11")]) == "2026-08-31"
    assert _iso(m["t0"][at("2026-09-01")]) == "2026-08-01" and _iso(m["t0"][at("2026-12-01")]) == "2026-11-01"
    assert w["d1"][at("2026-09-21")] == 20260907


def test_nothing_from_the_future():
    whole = _run("W", DAILY, "D")
    for n in (48, 49, 50, 51, 53):
        r = _run("W", DAILY[:n], "D")
        assert (r["t0"], r["t2"]) == (whole["t0"][:n], whole["t2"][:n]), n


@pytest.mark.parametrize("code", ["W", "M"])
def test_below_a_day_it_is_read_off_the_daily_bars_and_without_them_there_is_no_date(code, monkeypatch):
    last = DAYS[-6:]
    five = [{"t": int(dt.datetime.fromisoformat(d + "T15:00:00+00:00").timestamp()) + 300 * m, "o": 1, "h": 2, "l": 0.5,
             "c": 1.5, "v": 10} for d in last for m in range(3)]
    monkeypatch.setattr(ads, "daily_rows", lambda ticker, depth: [dict(r) for r in DAILY])
    monkeypatch.setattr(ads, "asked_on", lambda ticker: "2026-12-10")
    r = _run(code, five, "5")
    for i in range(len(five)):
        day = last[i // 3]
        if i // 3 == 5:                      # the run's own newest day is still forming to this supply: no value, no date
            assert [r[k][i] for k in ("t0", "c0", "t2", "c2")] == [None] * 4
            continue
        assert (_iso(r["t0"][i]), r["c0"][i]) == _by_hand(code, day, 0), i
        assert (_iso(r["t2"][i]), r["c2"][i]) == _by_hand(code, day, 2), i
    assert ssl.period_starts(code, 0, five, "5", None) == [None] * len(five)


def test_a_weekly_run_reads_its_own_bars_stamped_friday_from_monday():
    weekly = [{"t": t, "o": 1, "h": 9, "l": 1, "c": 2 + j, "v": 9} for j, t in enumerate(["2026-08-28", "2026-09-04", "2026-09-11"])]
    r = _run("W", weekly, "W")
    assert [_iso(v) for v in r["t0"]] == ["2026-08-24", "2026-08-31", "2026-09-07"] and r["c0"] == [2, 3, 4]
    assert [_iso(v) for v in r["t2"]] == [None, None, "2026-08-24"]


def test_the_key_and_what_is_still_refused():
    assert ssl.parse_read_key("|W|time|3") == {"base": "|W|close", "sym": "", "tf": "W", "field": "time", "back": 3, "start": True}
    assert [ssl.parse_read_key(k) for k in ("SPY|W|time", "|D|time", "|60|time")] == [None, None, None]
    with pytest.raises(ssl.ScriptRefused):
        _run("W", DAILY, "D", declared="M")
    assert ssl.period_start_ms(None, "W") is None
    assert _iso(ssl.period_start_ms("2027-01-01", "W")) == "2026-12-28"
