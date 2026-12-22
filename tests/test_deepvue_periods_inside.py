"""⭐⭐⭐ (2026-12-21, MEASURED on Deepvue's REAL chart) the server twin of a Deepvue weekly or monthly read of the chart's
symbol: the period the bar is inside (``script_server_lane.periods_on_rows`` / ``periods_inside``, ``alert_user_series.
_periods_inside_read``; the chart's ``scriptColumns.js::periodsInside``, railed by ``jsLaneWeeksOnDays.test.js`` on the SAME
construction). Community 284 on the owner's AMD daily chart read 482.92 / 481.63 (weekly EMA 9 / 8) on Mon 2026-12-21: the
week holding Monday; the last completed week gives 477.41 / 474.98. The expected values are computed here from the rows."""
import datetime as dt
import math

from api.services import alert_user_series as aus
from api.services import script_server_lane as ssl


def _days(n):
    out, d = [], dt.date(2026, 6, 1)
    while len(out) < n:
        if d.weekday() < 5:
            out.append(d)
        d += dt.timedelta(days=1)
    return out


DAYS = _days(150)
ROWS = [{"t": d.isoformat(), "o": 100 + j + 7 * math.sin(j / 3) - 1, "h": 100 + j + 7 * math.sin(j / 3) + 2,
         "l": 100 + j + 7 * math.sin(j / 3) - 2, "c": 100 + j + 7 * math.sin(j / 3), "v": 1e6} for j, d in enumerate(DAYS)]


def _key(code, d):
    return d.isocalendar()[:2] if code == "W" else (d.year, d.month)


def _closes_through(code, d):
    """Each period's FINAL close, up to and including the period holding ``d``."""
    out, last = [], None
    for r, day in zip(ROWS, DAYS):
        k = _key(code, day)
        if k > _key(code, d):
            break
        if k == last:
            out[-1] = r["c"]
        else:
            out.append(r["c"])
            last = k
    return out


def _ema3(cl):
    if len(cl) < 3:
        return None
    e = sum(cl[:3]) / 3
    for x in cl[3:]:
        e = 0.5 * x + 0.5 * e
    return e


def _same(a, b):
    return (a is None and b is None) or (a is not None and b is not None and math.isclose(a, b, rel_tol=0, abs_tol=1e-9))


def test_each_day_reads_the_week_it_is_inside_and_the_ema_through_it():
    wc = ssl.periods_on_rows("W", "close", ROWS)
    we = ssl.periods_on_rows("W", "ema(close,3)", ROWS)
    for i, d in enumerate(DAYS):
        cl = _closes_through("W", d)
        assert _same(wc[i], cl[-1]), (i, d)
        assert _same(we[i], _ema3(cl)), (i, d)
    assert sum(v is not None for v in we) > 100                                # not vacuous


def test_a_monthly_read_is_the_month_the_day_is_inside():
    mc = ssl.periods_on_rows("M", "close", ROWS)
    for i, d in enumerate(DAYS):
        assert _same(mc[i], _closes_through("M", d)[-1]), (i, d)


def test_below_a_day_each_bar_reads_the_week_of_the_day_it_is_inside():
    last = DAYS[-6:]
    chart = []
    for d in last:
        base = int(dt.datetime(d.year, d.month, d.day, 14 if d >= dt.date(2026, 11, 2) else 13, 30, tzinfo=dt.timezone.utc).timestamp())
        chart += [{"t": base + k * 300, "o": 1, "h": 2, "l": 0.5, "c": 1.5, "v": 10} for k in range(4)]
    got = ssl.periods_inside("W", "ema(close,3)", ROWS, chart, "5", True)
    for i in range(len(chart)):
        assert _same(got[i], _ema3(_closes_through("W", last[i // 4]))), i
    assert len({round(v, 9) for v in got}) == 2                                # crosses a week's end


def test_THE_ALERT_reads_it_as_the_chart_does_on_a_daily_alert():
    k = ssl.parse_read_key("|W|ema(close,3)|now")
    got = aus._periods_inside_read(k, ROWS, "D", "NVDA")
    assert got["v"] == ssl.periods_on_rows("W", "ema(close,3)", ROWS)
    # CONTROL: never the last COMPLETED week's (what was drawn before)
    i = len(DAYS) - 1
    before = [c for c in _closes_through("W", DAYS[i])][:-1]
    assert not _same(got["v"][i], _ema3(before))
    # a weekly alert reads its own bars, as before
    assert aus._periods_inside_read(k, ROWS, "W", "NVDA") is None


def test_its_key_is_the_charts_own_weekly_or_monthly_or_any_daily():
    assert ssl.parse_read_key("|W|close|now")["inside"] is True
    assert ssl.parse_read_key("|M|ema(close,10)|now")["base"] == "|M|close"
    assert ssl.parse_read_key("SPY|D|close|now")["sym"] == "SPY"
    assert ssl.parse_read_key("SPY|W|close|now") is None                      # another symbol's weekly: not measured
    assert ssl.parse_read_key("|60|close|now") is None


# ⭐⭐ (2026-12-21) LANE PARITY: one generated fixture (``tools/value_cases/periods_inside_fixture.py``), the values computed
# there by hand, both lanes held to it (the chart's twin: ``jsLaneWeeksOnDays.test.js``). A partial first week, a month and a
# year end, and a row with no readable day (in no period).
import json as _json
import pathlib as _pathlib

FIXTURE = _json.loads((_pathlib.Path(__file__).resolve().parent / "fixtures" / "deepvue" / "periods_inside.json")
                      .read_text(encoding="utf-8"))


def test_THE_SHARED_FIXTURE_every_weekly_and_monthly_case_per_row():
    rows = FIXTURE["rows"]
    assert len(FIXTURE["cases"]) == 7 and any(not isinstance(r["t"], str) for r in rows)
    for case in FIXTURE["cases"]:
        got = ssl.periods_on_rows(case["tf"], case["field"], rows)
        assert len(got) == len(rows)
        for j, (g, w) in enumerate(zip(got, case["want"])):
            assert _same(g, w), (case["tf"], case["field"], j, g, w)
        assert sum(w is not None for w in case["want"]) > 40                          # not vacuous


DV_WEEKLY_SRC = '''var __dvH = { name: "Weekly", pane: "price", timeframes: ["W"], symbols: [], reqs: { weekly: { tf: "W", sym: null } } };
globalThis.__dvDef = { name: 'Weekly', panel: 'overlay', outputs: { wc: { type: 'line', color: '#FF9800', label: 'Week close' } },
  resolve: () => ({ weekly: { timeframe: '1W', gaps: 'raw' } }),
  compute: (bar) => { const w = bar.tf('weekly'); return { wc: w && w.index >= 0 ? w.close : null }; } };
indicator(deepvue(function () { return globalThis.__dvDef; }, __dvH));'''


def test_THE_SERVERS_OWN_PRELUDE_asks_a_daily_alert_for_the_week_the_bar_is_inside():
    """The real QuickJS prelude, on daily rows: the Deepvue program's weekly read asks ``|W|close|now`` (the period the bar is
    inside), and the alert's supply answers it with the period's value."""
    import pytest as _pytest
    _pytest.importorskip("quickjs")
    rows = [r for r in FIXTURE["rows"] if isinstance(r["t"], str)]
    asked = []

    def read(key):
        asked.append(key)
        k = ssl.parse_read_key(key)
        return {"v": ssl.periods_on_rows(k["tf"], k["field"], rows)} if k and k.get("inside") else {"v": [None] * len(rows)}
    r = ssl.run(DV_WEEKLY_SRC, rows, {}, {"symbols": [], "timeframes": ["W"], "read": read})
    assert "|W|close|now" in asked, asked
    want = ssl.periods_on_rows("W", "close", rows)
    assert r["columns"]["wc"][-1] == _pytest.approx(want[-1])
