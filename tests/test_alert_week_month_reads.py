"""⭐⭐ (2026-12-22) A FINISHED WEEK OR MONTH READ ON AN INTRADAY ALERT IS THE CHART'S NUMBER, ON THE NEWEST DAY TOO.

Measured on AAPL 5 minute bars, ``bar.tf('W', 'close')``: the chart drew the last finished week on all 400 bars. The alert
had no value on any of them when the script declared ``['W']`` alone (`call_series` passed neither the timeframe nor the
symbol), and none on the newest day when it declared ``['D', 'W']`` (the finished daily rows stop the day before). An alert
judges the newest day, so neither could ever fire. ``jsLaneWeeksOnDays.test.js`` holds the chart's side."""
from __future__ import annotations

import datetime as dt
from zoneinfo import ZoneInfo

import pytest

from api.services import alert_daily_supply as ads
from api.services import alert_user_series as aus
from api.services import script_server_lane as ssl

pytestmark = pytest.mark.skipif(not ssl.available(), reason="QuickJS is not installed here")
NY = ZoneInfo("America/New_York")
DAYS = [d.isoformat() for d in (dt.date(2026, 6, 1) + dt.timedelta(days=i) for i in range(117)) if d.weekday() < 5]   # to Fri 2026-09-25
DAILY = [{"t": t, "o": 100 + j, "h": 103 + j, "l": 98 + j, "c": 101 + j * 1.25, "v": 5000 + j} for j, t in enumerate(DAYS)]


def five(*days):
    """Four 5 minute bars a day, their prices nowhere near the daily ones."""
    out = []
    for d in days:
        at = int(dt.datetime.fromisoformat(d + "T09:30").replace(tzinfo=NY).timestamp())
        out += [{"t": at + 300 * k, "o": 1, "h": 2, "l": 0.5, "c": 1.5, "v": 10} for k in range(4)]
    return out


def finished_close(day, code):
    """The close of the last week or month that ended before the one ``day`` is in."""
    of = (lambda t: dt.date.fromisoformat(t).isocalendar()[:2]) if code == "W" else (lambda t: t[:7])
    return [b["c"] for b in DAILY if of(b["t"]) < of(day)][-1]


def plot(code, timeframes, field="'close'"):
    src = ("indicator({ name: 'x', timeframes: %s, outputs: { v: { type: 'line' } }, compute(bar) { return { v: bar.tf('%s', %s) } } })"
           % (list(timeframes), code, field))
    return aus._make_script_value_fn("u_x", "v", {"id": "u_x", "name": "x", "plots": [{"key": "v", "type": "line"}],
                                                  "compute": {"kind": "script", "source": src, "timeframes": list(timeframes)}})


@pytest.fixture()
def store(monkeypatch):
    held = {"rows": DAILY, "asked": "2026-09-28"}
    monkeypatch.setattr(ads, "daily_rows", lambda ticker, depth: [dict(r) for r in held["rows"]])
    monkeypatch.setattr(ads, "asked_on", lambda ticker: held["asked"])
    return held


@pytest.mark.parametrize("timeframes", [("only",), ("D", "only")])
@pytest.mark.parametrize("code", ["W", "M"])
@pytest.mark.parametrize("days", [("2026-09-24", "2026-09-25"), ("2026-09-25", "2026-09-28"), ("2026-09-30", "2026-10-01")])
def test_THE_CASE_every_bar_of_every_day_reads_the_last_finished_period(store, code, timeframes, days):
    rows = DAILY + [{"t": "2026-09-30", "o": 1, "h": 1, "l": 1, "c": 777, "v": 1}] if days[1] == "2026-10-01" else DAILY
    store["rows"], store["asked"] = rows, days[1]
    fn = plot(code, [code if t == "only" else t for t in timeframes])
    got = aus.call_series(fn.column, five(*days), {}, tf="5", sym="AAPL")
    want = [finished_close(d, code) for d in days for _ in range(4)]
    if days[1] == "2026-10-01" and code == "M":
        want[4:] = [777] * 4                                               # September ended on the 30th
    assert got == pytest.approx(want)


def test_the_newest_day_is_given_no_price_of_its_own(store):
    """The row added for the newest day is a date: a script reading that DAY still has no value for it."""
    frame, why = aus._finished_periods_frame("AAPL", five("2026-09-25", "2026-09-28"))
    assert why is None and frame["bars"][-1]["t"] == "2026-09-28" and len(frame["bars"]) == len(DAILY) + 1
    assert ads.frame_for("AAPL", [], [], five("2026-09-28"))[0]["bars"][-1]["t"] == "2026-09-25"


def test_a_day_not_yet_confirmed_withholds_it_by_name(store):
    """⚰️ It fell back to weeks put together from the alert's own 5 minute bars: another number, with nothing said."""
    store["asked"] = "2026-09-25"
    fn, bars = plot("W", ["W"]), five("2026-09-25", "2026-09-28")
    assert "not yet confirmed AAPL's finished bar for 2026-09-25" in fn.withheld(bars, {}, "5", "AAPL")
    with pytest.raises(ssl.ScriptRefused):
        aus.call_series(fn.column, bars, {}, tf="5", sym="AAPL")


def test_the_start_of_the_finished_week_is_read_on_the_newest_day_too(store):
    got = aus.call_series(plot("W", ["W"], "'time', 0").column, five("2026-09-28"), {}, tf="5", sym="AAPL")
    assert {dt.datetime.fromtimestamp(v / 1000, dt.timezone.utc).date().isoformat() for v in got} == {"2026-09-21"}


def test_the_freshness_job_asks_for_its_daily_bars(store, monkeypatch):
    from api.services import bars_fetch, bars_sqlite
    monkeypatch.setattr(bars_sqlite, "get_last_ts", lambda t, tf: 20260925)
    monkeypatch.setattr(bars_fetch, "tail_verified_through", lambda t, tf: None)
    now = dt.datetime(2026, 9, 29, 11, tzinfo=NY).timestamp()
    for tf, asked in (("5", ["AAPL"]), ("D", [])):
        monkeypatch.setitem(aus.USER_FUNCS, aus.scoped_key(7, "u_x.v"), plot("W", ["W"]))
        assert ads.stale_series(now, [{"user_id": 7, "indicator": "u_x.v", "sym": "AAPL", "tf": tf}]) == asked


def test_CONTROL_a_script_that_reads_no_period_is_called_as_before():
    fn = plot("W", ["W"])
    assert fn.reads_periods and not aus._make_script_value_fn("u_y", "v", {"id": "u_y", "name": "y", "plots": [{"key": "v", "type": "line"}], "compute": {
        "kind": "script", "source": "indicator({ name: 'y', outputs: { v: { type: 'line' } }, compute(bar) { return { v: bar.close } } })"}}).reads_periods
