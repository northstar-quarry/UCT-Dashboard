"""⭐⭐ (2026-12-22, set x X051) A WEEKLY OR MONTHLY ALERT READS THE DAYS INSIDE ITS BARS, as the chart does (``bar.intrabars('D')``,
``jsLaneIntrabars.test.js``). ⚰️ A weekly alert on such a script was refused when it was set, and a daily one read no day at
all ("0 days") while the chart read one. The days are the store's, the newest finished week confirmed whole, or refused by name."""
from __future__ import annotations

import datetime as dt

import pytest

from api.services import alert_daily_supply as ads
from api.services import alert_user_series as aus
from api.services import script_server_lane as ssl

pytestmark = pytest.mark.skipif(not ssl.available(), reason="QuickJS is not installed here")
CLOSED = {"2026-09-07", "2026-11-26"}
DAYS = [d.isoformat() for d in (dt.date(2026, 6, 29) + dt.timedelta(days=i) for i in range(164))
        if d.weekday() < 5 and d.isoformat() not in CLOSED]          # to Wed 2026-12-09
DAILY = [{"t": t, "o": 100 + j, "h": 103 + j, "l": 98 + j, "c": 101 + j * 1.25, "v": 5000 + j} for j, t in enumerate(DAYS)]
SRC = """indicator({ name: 'Days', timeframes: ['D'], outputs: { n: { type: 'line' }, first: { type: 'line' } },
  compute(bar) { const c = bar.intrabars('D', 'close'); return { n: c.length, first: c.length ? c[0] : null } } })"""


def key(t, tf):
    return dt.date.fromisoformat(t).isocalendar()[:2] if tf == "W" else t[:7]


def bars_of(tf):
    groups = {}
    for b in DAILY:
        groups.setdefault(key(b["t"], tf), []).append(b)
    return [{"t": g[0]["t"][:8] + "01" if tf == "M" else g[-1]["t"], "o": g[0]["o"], "h": max(b["h"] for b in g), "l": min(b["l"] for b in g),
             "c": g[-1]["c"], "v": sum(b["v"] for b in g)} for g in groups.values()]


def doc(source=SRC, timeframes=("D",), plots=("n", "first")):
    return {"id": "u_d", "name": "Days", "plots": [{"key": k, "type": "line"} for k in plots],
            "compute": {"kind": "script", "source": source, "timeframes": list(timeframes)}}


@pytest.fixture()
def store(monkeypatch):
    held = {"rows": DAILY, "asked": "2026-12-10", "reads": []}
    monkeypatch.setattr(ads, "_today", lambda: "2026-12-10")
    monkeypatch.setattr(ads, "daily_rows", lambda ticker, depth: held["reads"].append((ticker, depth)) or [dict(r) for r in held["rows"]])
    monkeypatch.setattr(ads, "asked_on", lambda ticker: held["asked"])
    return held


def armed(tf, **kw):
    with ads.arming():
        fns, _note = aus._admit_script_definition({}, "u_d", doc(**kw), bars_of(tf), {}, tf=tf, sym="XOM")
    return {name.split(".")[1]: fn for name, fn in fns}


@pytest.mark.parametrize("tf", ["W", "M"])
def test_THE_CASE_each_bar_reads_its_own_days(store, tf):
    fns, rows = armed(tf), bars_of(tf)
    n, first = (aus.call_series(fns[k].column, rows, {}, tf=tf, sym="XOM") for k in ("n", "first"))
    for i, b in enumerate(rows):
        inside = [d for d in DAILY if key(d["t"], tf) == key(b["t"], tf)]
        assert (n[i], first[i]) == (len(inside), inside[0]["c"]), b["t"]
    assert tf == "M" or (4 in n and 5 in n)                 # Labor Day's week holds four
    assert fns["n"].withheld(rows, {}, tf, "XOM") is None


def test_the_daily_rows_are_taken_once_a_run_and_deep_enough(store):
    fns = armed("W")
    store["reads"].clear()
    rows = [{**bars_of("W")[0], "t": "2010-01-08"}, *bars_of("W")]
    aus.call_series(fns["n"].column, rows, {}, tf="W", sym="XOM")
    assert store["reads"] == [("XOM", 5000)]                # 16 years of weeks: the depth the chart loads


def test_a_day_inside_a_daily_bar_is_the_bar(store):
    assert set(aus.call_series(armed("D", source=SRC)["n"].column, DAILY, {}, tf="D", sym="XOM")) == {1}


@pytest.mark.parametrize("today", ["2026-12-12", "2026-12-14"])             # the Saturday after its last session, and the Monday
def test_A_FINISHED_WEEK_NOT_CONFIRMED_WHOLE_is_unknown_by_name(store, monkeypatch, today):
    fns, rows = armed("W"), bars_of("W")
    monkeypatch.setattr(ads, "_today", lambda: today)                      # the week of Dec 11 is over; Dec 10 and 11 are not held
    store["asked"] = "2026-12-11"
    assert "2026-12-11" in fns["n"].withheld(rows, {}, "W", "XOM")
    with pytest.raises(ssl.ScriptRefused) as exc:
        aus.call_series(fns["n"].column, rows, {}, tf="W", sym="XOM")
    assert "not yet confirmed XOM's daily bars through 2026-12-11" in str(exc.value)
    store["asked"] = today                                                 # asked after it and none came: a halt, three days
    assert aus.call_series(fns["n"].column, rows, {}, tf="W", sym="XOM")[-1] == 3


def test_todays_unfinished_day_is_never_read(store, monkeypatch):
    fns, rows = armed("W"), bars_of("W")
    monkeypatch.setattr(ads, "_today", lambda: "2026-12-09")
    assert aus.call_series(fns["n"].column, rows, {}, tf="W", sym="XOM")[-1] == 2       # Mon and Tue; Wed is today


def test_no_daily_bars_at_all_is_refused_when_the_alert_is_set(store):
    store["rows"] = []
    with pytest.raises(aus.AdmissionRefused) as exc:
        armed("W")
    assert "no daily bars of XOM" in str(exc.value)


def test_a_daily_value_that_is_not_the_days_inside_stays_refused(store):
    with pytest.raises(aus.AdmissionRefused) as exc:
        armed("W", source="indicator({ timeframes: ['D'], outputs: { n: {} }, compute(bar) { return { n: bar.tf('D', 'close') } } })", plots=("n",))
    assert "a chart below a day" in str(exc.value)


def test_MONTHS_ON_A_WEEKLY_ALERT_take_its_timeframe_symbol_and_days(store, monkeypatch):
    src = "indicator({ timeframes: ['M'], outputs: { n: {} }, compute(bar) { return { n: bar.tf('M', 'close') } } })"
    fn = armed("W", source=src, timeframes=("M",), plots=("n",))["n"]
    seen, real = [], aus._script_reads_supply
    monkeypatch.setattr(aus, "_script_reads_supply", lambda d, f, bars, tf, sym=None, own=None, **k: seen.append((tf, sym)) or real(d, f, bars, tf, sym, own, **k))
    aus.call_series(fn.column, bars_of("W"), {}, tf="W", sym="XOM")
    assert seen == [("W", "XOM")]
    assert aus._days_inside_supply("XOM", bars_of("W"), "W")("") == DAILY


def test_the_freshness_job_asks_for_the_days_such_an_alert_reads(store, monkeypatch):
    from api.services import bars_fetch, bars_sqlite
    monkeypatch.setattr(bars_sqlite, "get_last_ts", lambda t, tf: None)
    monkeypatch.setattr(bars_fetch, "tail_verified_through", lambda t, tf: None)
    src = "indicator({ symbols: ['SPY'], timeframes: ['M'], outputs: { n: {} }, compute(bar) { return { n: bar.tf('M', 'close') } } })"
    months = {**doc(src, ("M",), ("n",))}
    months["compute"]["symbols"] = ["SPY"]
    monkeypatch.setattr(aus, "USER_FUNCS", {aus.scoped_key("m1", "u_d.n"): aus._make_script_value_fn("u_d", "n", doc()),
                                            aus.scoped_key("m1", "u_m.n"): aus._make_script_value_fn("u_m", "n", months)})
    ask = lambda ind, tf, sym: ads.stale_series(1765400000.0, [{"user_id": "m1", "indicator": ind, "tf": tf, "sym": sym}])  # noqa: E731
    assert ask("u_d.n", "W", "XOM") == ["XOM"]
    assert ask("u_m.n", "W", "XOM") == ["SPY", "XOM"]
    assert ask("u_m.n", "D", "XOM") == []                    # a daily alert's own bars are the days
