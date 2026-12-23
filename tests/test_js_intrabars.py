"""⭐⭐ (2026-12-13) `bar.intrabars('D')` on the server: the days inside each weekly / monthly bar, the browser's rule
(`scriptColumns.js::intrabarColumn`, `jsLaneIntrabars.test.js` holds the same weeks), supplied to the door's own check from
the store's daily bars, so a weekly build that counts its days is run and checked, never skipped or called empty.
⚰️ set d multi_timeframe-D007: "a weekly bar has no daily bars inside it for a script to read"."""
from api.services import door_self_verify as dsv
from api.services import script_server_lane as ssl

DAYS = ["2025-12-01", "2025-12-02", "2025-12-03", "2025-12-04", "2025-12-05", "2025-12-08", "2025-12-09", "2025-12-10",
        "2025-12-11", "2025-12-12", "2025-12-22", "2025-12-23", "2025-12-24", "2025-12-26"]
CLOSES = [101, 102, 101, 103, 104, 103, 102, 101, 100, 99, 100, 101, 102, 103]
DAILY = [{"t": t, "o": c - 0.5, "h": c + 1, "l": c - 1, "c": c, "v": 1000 + j} for j, (t, c) in enumerate(zip(DAYS, CLOSES))]
WEEKS = [{"t": "2025-11-24", "o": 99, "h": 101, "l": 98, "c": 100, "v": 1},
         {"t": DAYS[0], "o": 100.5, "h": 110, "l": 90, "c": 104, "v": 1},
         {"t": DAYS[5], "o": 102.5, "h": 110, "l": 90, "c": 99, "v": 1},
         {"t": "2025-12-15", "o": 99, "h": 101, "l": 98, "c": 99, "v": 1},
         {"t": DAYS[10], "o": 99.5, "h": 110, "l": 90, "c": 103, "v": 1}]
UPDAYS = """indicator({ name: 'Up days', pane: 'own', inputs: {}, data: [], symbols: [], timeframes: ['D'],
  outputs: { ups: { type: 'histogram', label: 'Up days' }, n: { type: 'line', label: 'Days' } },
  compute(bar) {
    const closes = bar.intrabars('D', 'close')
    let up = 0, before = bar.past('close', 1)
    for (const c of closes) { if (before !== null && c !== null && c > before) up++; before = c }
    return { ups: closes.length ? up : null, n: closes.length }
  },
})"""


def test_THE_KEY_AND_THE_COLUMN_ARE_THE_BROWSERS():
    assert ssl.parse_read_key("|D|close[]") == {"base": "|D|close", "sym": "", "tf": "D", "field": "close", "back": 0,
                                               "intrabars": True}
    for k in ("SPY|D|close[]", "|W|close[]", "|D|hl2[]", "|D|close[]|1"):
        assert ssl.parse_read_key(k) is None, k
    assert ssl.intrabar_column(WEEKS, DAILY, "W", "close") == [[], CLOSES[:5], CLOSES[5:10], [], CLOSES[10:]]
    assert ssl.intrabar_column([{"t": "2025-11-01"}, {"t": "2025-12-01"}], DAILY, "M", "volume") == [[], [d["v"] for d in DAILY]]
    assert ssl.intrabar_column(DAILY[:2], [], "D", "close") == [[101], [102]]
    assert ssl.intrabar_column(WEEKS, DAILY, "60", "close") is None


def test_THE_CHECK_RUNS_A_WEEKLY_BUILD_ON_ITS_DAYS(monkeypatch):
    monkeypatch.setattr(dsv, "read_history", lambda sym, tf, cap: list(DAILY) if tf == "D" else [])
    supply = dsv.js_supply(UPDAYS, "XOM", "W")
    assert supply is not None
    out = ssl.run(UPDAYS, WEEKS, **supply(WEEKS))
    assert out["columns"]["ups"] == [None, 4, 0, None, 4]
    assert out["columns"]["n"] == [0, 5, 5, 0, 4]
    # and the empty-read note does not call the list read silent
    given = supply(WEEKS)
    empty: set = set()
    watched = dsv.watched(given, empty)
    watched["reads"]["read"]("|D|close[]")
    assert empty == set()


def test_A_MONTHLY_RETURN_ON_A_WEEKLY_CHART_IS_THE_MONTHS_OWN(monkeypatch):
    """⭐⭐ (2026-12-22, set x X051, a heatmap of monthly returns on a weekly chart) January ran from the week ended Friday 27
    December to the one ended Friday 31 January. The server's check of the build measures the months the chart draws."""
    import datetime as dt
    days, d = [], dt.date(2019, 11, 1)
    while d <= dt.date(2020, 3, 13):
        if d.weekday() < 5:
            days.append(d.isoformat())
        d += dt.timedelta(days=1)
    daily = [{"t": t, "o": 100.0, "h": 300.0, "l": 50.0, "c": 100.0 + 0.7 * j + 5 * (j % 4), "v": 1} for j, t in enumerate(days)]
    close = {b["t"]: b["c"] for b in daily}
    weeks = {}
    for b in daily:
        weeks[dt.date.fromisoformat(b["t"]).isocalendar()[:2]] = b                       # each week's last day, dated by it
    weekly = [dict(b) for b in weeks.values()]
    monkeypatch.setattr(dsv, "read_history", lambda sym, tf, cap: list(daily) if tf == "D" else [])
    src = ("indicator({ timeframes: ['D'], outputs: { m: {}, y: {} }, compute(bar) { return { m: bar.ta.periodReturn('M', 1), "
           "y: bar.ta.periodReturn('Y', 0) } } })")
    out = ssl.run(src, weekly, **dsv.js_supply(src, "AAPL", "W")(weekly))["columns"]
    end = {m: close[max(t for t in days if t.startswith(m))] for m in ("2019-11", "2019-12", "2020-01", "2020-02")}
    feb = next(i for i, b in enumerate(weekly) if b["t"].startswith("2020-02"))
    want = (end["2020-01"] / end["2019-12"] - 1) * 100
    fridays = [b["c"] for b in weekly if b["t"] < "2020-01"][-1], [b["c"] for b in weekly if b["t"] < "2020-02"][-1]
    assert abs(out["m"][feb] - want) < 1e-9
    assert abs((fridays[1] / fridays[0] - 1) * 100 - want) > 1                          # CONTROL: the weekly closes give another month
    assert abs(out["y"][-1] - (weekly[-1]["c"] / end["2019-12"] - 1) * 100) < 1e-9
    assert out["m"][0] is None                                                           # the chart's first month has nothing before it
