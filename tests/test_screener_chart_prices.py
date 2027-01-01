"""Where the Screener's stored daily bars are not the chart's (screener/chart_prices.py, 2026-12-29).

  C1 what is kept: the days that differ, whole, and the chart's highest price up to the week the build reads itself;
     nothing from before a day on which the chart jumps and the store does not
  C2 a past day reads the chart's close, only while the store still holds the one it was compared with
  C3 the past-day scan's price and returns, and a receipt's market value, follow
  C4 the distance from the all-time high is the chart's: older than the store reads back, and on the right scale
  C5 whom a night asks for, in which order
  C6 the chart's server: what it is asked, that it downloads nothing for it, gone, down for a while, left alone when busy
  C7 when a pass runs, and that a restart takes it up again
  C8 the job runs in the jobs process
  C9 the nightly build works with the chart's bars, and so does the price line in a row
  C10 a stock that is new in the Screener: asked for before its first row, without the days of the company that had its
      symbol before, and with those from before it was renamed
  C11 the nightly strength rating goes by the chart's closes
"""
import contextlib
import gzip
import io
import json
import math
import pathlib
import sqlite3
import threading
import urllib.error
from datetime import date, datetime, timedelta
from types import SimpleNamespace
from urllib.parse import parse_qsl, urlsplit

import pytest

from api.services import bars_sqlite, jobs_split
from api.services.screener import (asof_archive, asof_money, asof_scan, chart_prices as cp, screener_universe, snapshot_db,
                                   technicals)

TODAY = date(2026, 12, 29)
NOW = datetime(2026, 12, 29, 1, 40, tzinfo=cp._ET)
FAR = 4102444800.0
_REAL_CONN = bars_sqlite._conn          # (`pod` gives every test a small store of its own)

#: InterContinental Hotels (day, high, close): 39.7 times too high in the store up to 2012, 4.24 in 2016, and the last day
#: never finished. A day of 2018 is not in the store.
CHART = [(20050103, 9.0, 8.0), (20120615, 36.0, 35.80), (20120618, 37.0, 36.0), (20160615, 41.0, 40.0),
         (20180615, 63.0, 62.0), (20261221, 180.0, 178.0), (20261224, 184.79, 183.0), (20261228, 176.0, 174.12)]
STORED = [(20050103, 317.6), (20120615, 1421.26), (20120618, 36.0), (20160615, 169.6), (20261221, 178.0), (20261224, 183.0), (20261228, 170.0)]
CHARTS = {"IHG": CHART, "AAPL": [(20001201, 1.2, 1.1), (20120615, 20.1, 20.05), (20261221, 351.0, 350.0), (20261228, 345.0, 344.0)],
          "SPY": CHART}


@pytest.fixture(autouse=True)
def pod(tmp_path, monkeypatch):
    """A volume of its own with a small bars.db, and no waiting."""
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    waits = []
    monkeypatch.setattr(cp.time, "sleep", waits.append)
    db = sqlite3.connect(tmp_path / "bars.db")
    db.execute(bars_sqlite.ohlcv_ddl())
    monkeypatch.setattr(bars_sqlite, "_conn", lambda: db)
    listed = ["IHG", "AAPL"]
    monkeypatch.setattr(cp, "_listed", lambda: list(listed))
    monkeypatch.setattr(screener_universe, "renew", lambda: {"renewed": False})
    store(db, "IHG", STORED)
    store(db, "AAPL", [(20120615, 20.0), (20261221, 350.0), (20261228, 344.0)])
    yield SimpleNamespace(db=db, listed=listed, path=tmp_path / cp.FILE, waits=waits)
    db.close()


def store(db, ticker, rows):
    """(day, close[, volume])"""
    db.executemany("INSERT OR REPLACE INTO ohlcv (ticker, tf, ts, c, v) VALUES (?, 'D', ?, ?, ?)", [(ticker, *r, *([500.0] if len(r) == 2 else [])) for r in rows])


def whole(chart):
    """(day, high, close[, volume]) as the chart's server answers it: (day, open, high, low, close, volume)."""
    return [(d, c, h, c, c, *(v or (500.0,))) for d, h, c, *v in chart]


def go(charts=None, now=NOW, until=FAR):
    asked = []

    def ask(ticker):
        asked.append(ticker)
        got = (charts or CHARTS)[ticker]
        if isinstance(got, BaseException):
            raise got
        return got and (whole(got) if len(got[0]) < 6 else got)
    return cp.run(until, now=now, ask=ask), asked


def closes(tickers, sessions):
    return asof_scan._closes(tickers, sessions)


def kept(pod, ticker):
    """What the database holds of one stock, or None."""
    with contextlib.closing(sqlite3.connect(pod.path)) as c:
        row = c.execute("SELECT asked, since, high, upto, last FROM stocks WHERE ticker=?", (ticker,)).fetchone()
        days = c.execute("SELECT day, held, o, h, l, c, v FROM days WHERE ticker=? ORDER BY day", (ticker,)).fetchall()
    return row and SimpleNamespace(asked=row[0], since=row[1], top=row[2:], days=days)


def night():
    return cp._read("PRAGMA user_version")


# ── C1 ──────────────────────────────────────────────────────────────

def test_c1_the_days_that_differ_and_the_highest_price_are_kept(pod):
    out, asked = go({**CHARTS, "IHG": [(20120615, 35.0, 36.0, 34.0, 35.80, 7.0) if b[0] == 20120615 else b for b in whole(CHART)]})
    assert asked == ["IHG", "AAPL"]
    assert out == {"ended": "done", "asked": 2, "answered": 2, "no_answer": 0, "stocks": 2, "differ": 1, "days": 4,
                   "lacked": 1, "begin": 0, "begin_such_as": [], "not_from_the_start": 0, "such_as": []}
    ihg, aapl = kept(pod, "IHG"), kept(pod, "AAPL")
    # 2005 is before a past day can be picked; a quarter of a percent is no other price
    assert ihg.days == [(20120615, 1421.26, 35.0, 36.0, 34.0, 35.80, 7.0), (20160615, 169.6, 40.0, 41.0, 40.0, 40.0, 500.0),
                        (20180615, cp.LACKS, 62.0, 63.0, 62.0, 62.0, 500.0), (20261228, 170.0, 174.12, 176.0, 174.12, 174.12, 500.0)]
    assert aapl.days == [] and ihg.since == aapl.since == 0
    # the high up to a week ago: the later ones are the build's own bars
    assert ihg.top == (180.0, 20261221, 178.0) and aapl.top[:2] == (351.0, 20261221) and ihg.asked == 20261229 == night()


def beside(chart, ours):
    return cp._beside(whole(chart), {d: (c, *(v or (500.0,))) for d, c, *v in ours}, TODAY)


def days_of(got):
    return sorted(d[0] for d in got.days)


def test_c1_a_stock_listed_this_week_has_no_older_high():
    got = beside([(20261223, 12.0, 11.0), (20261228, 13.0, 12.5)], [(20261223, 10.5), (20261228, 12.5)])
    assert got[:4] == (None, None, None, 0) and days_of(got) == [20261223]
    got = beside([(20120615, 12.0, 11.0), (20261228, 13.0, 12.5)], [])               # nothing of it is stored
    assert got == (12.0, 20120615, 11.0, 0, ())


def test_c1_the_edge_of_another_price():
    for chart, n in ((100.49, 0), (100.51, 1), (99.51, 0), (99.49, 1)):
        assert len(beside([(20200615, chart, chart), (20261228, 1.0, 1.0)], [(20200615, 100.0)]).days) == n, chart


def test_c1_a_half_finished_day_of_the_last_year_is_kept_whole():
    """FedEx, 7 December 2026: stored in the morning. Its close may even be right."""
    for close, volume, n in ((100.0, 400.0, 0), (100.2, 393.0, 0), (100.2, 391.0, 1), (100.0, 409.0, 1), (100.0, 0.0, 1), (95.0, 400.0, 1)):
        got = beside([(20261207, 103.0, 100.0, 400.0), (20261228, 1.0, 1.0)], [(20261207, close, volume), (20261228, 1.0)])
        assert got.days == ((20261207, close, 100.0, 103.0, 100.0, 100.0, 400.0),) * n, (close, volume)
    # further back only the price counts: the sources count volumes in their own ways
    first = int((TODAY - timedelta(days=cp.YEAR)).strftime("%Y%m%d"))
    got = beside([(first - 1, 103.0, 100.0, 400.0), (first, 103.0, 100.0, 400.0), (20261228, 1.0, 1.0)], [(first - 1, 100.0, 4.0), (first, 100.0, 4.0)])
    assert days_of(got) == [first]
    # a day the chart has no volume of keeps ours
    got = beside([(20261207, 103.0, 100.0, 0.0), (20261208, 103.0, 100.0, 0.0), (20261228, 1.0, 1.0)], [(20261207, 95.0, 7.0), (20261208, 100.0, 7.0)])
    assert got.days == ((20261207, 95.0, 100.0, 103.0, 100.0, 100.0, 7.0),)


def weekdays(n, last=date(2026, 12, 28)):
    out = []
    while len(out) < n:
        if last.weekday() < 5:
            out.append(int(last.strftime("%Y%m%d")))
        last -= timedelta(days=1)
    return out[::-1]


D = weekdays(120)
CALM = [50.0 + i % 7 for i in range(120)]


def lines(chart, ours):
    return beside([(d, c * 1.01, c) for d, c in zip(D, chart)], list(zip(D, ours)))


def test_c1_where_ours_jumps_the_chart_is_right():
    """A company that split up on day 60: the chart's older prices are brought down to what is left of it, ours are not."""
    got = lines(CALM, [c * 6.6 for c in CALM[:60]] + CALM[60:])
    assert days_of(got) == D[:60] and [d[5] for d in got.days] == CALM[:60] and got.since == 0
    assert got.high == max(CALM) * 1.01


def test_c1_where_the_chart_jumps_nothing_from_before_is_taken():
    """A reverse split on day 60 that the chart does not have: its older prices are an eighth of what they should be."""
    got = lines([c / 8 for c in CALM[:60]] + CALM[60:], CALM)
    assert got == (None, None, None, D[60], ())
    # what is off on our side since then is still put right; what is off before that day cannot be told
    ours = [c * 3 for c in CALM[:20]] + CALM[20:60] + [c * 3 for c in CALM[60:90]] + CALM[90:]
    got = lines([c / 8 for c in CALM[:60]] + CALM[60:], ours)
    assert days_of(got) == D[60:90] and got.since == D[60]


def test_c1_the_nights_receipt_names_whom_it_takes_in_part_only(pod):
    store(pod.db, "AAPL", list(zip(D, CALM)))
    out, _ = go({**CHARTS, "AAPL": [(d, c, c) for d, c in zip(D, [c / 8 for c in CALM[:60]] + CALM[60:])]})
    assert (out["not_from_the_start"], out["such_as"]) == (1, ["AAPL"]) and kept(pod, "AAPL").since == D[60]


def test_c1_only_daily_bars_are_set_beside_the_daily_chart(pod):
    pod.db.execute("INSERT INTO ohlcv (ticker, tf, ts, c, v) VALUES ('AAPL', 'W', 20261221, 100.0, 9.0)")
    go()
    assert kept(pod, "AAPL").days == []


def test_c1_after_the_last_jump_of_the_chart():
    twice = [c / 40 for c in CALM[:30]] + [c / 8 for c in CALM[30:60]] + CALM[60:]
    assert lines(twice, CALM).since == D[60]
    # and one of ours after it does not hide it: from day 30 on the chart is right, and ours is not until day 60
    got = lines([c / 5 for c in CALM[:30]] + CALM[30:], [c * 6.6 for c in CALM[:60]] + CALM[60:])
    assert got.since == D[30] and days_of(got) == D[30:60]


def test_c1_a_large_move_on_the_very_day_changes_nothing():
    """The stock itself fell by a third on day 60."""
    fell = [c * 1.5 for c in CALM[:60]] + CALM[60:]
    assert days_of(lines(fell, [c * 4 for c in fell[:60]] + fell[60:])) == D[:60]
    got = lines([c / 4 for c in fell[:60]] + fell[60:], fell)
    assert (len(got.days), got.since) == (0, D[60])


def climbing(first, days, factor):
    """1/factor of the price up to day `first`, and up to the price in `days` even steps from there."""
    return [factor ** -min(max(1 - (i - first) / days, 0), 1) for i in range(120)]


def test_c1_where_ours_climbs_to_the_price_over_weeks_the_chart_is_right():
    """Darden in November 2015: ours stood at a third of the price and reached it in ten days. The chart moved further than
    ours on some of them, and nothing from before was taken: $8.55 for June 2012 beside a chart at $51.46."""
    chart = list(CALM)
    for i in (55, 58):
        chart[i] = chart[i - 1] * (0.93 if i == 55 else 1.09)
    ours = [c * k for c, k in zip(chart, climbing(50, 10, 3.0))]
    ours[55], ours[58] = ours[54], ours[57]                                # (and ours stood still on those)
    got = lines(chart, ours)
    assert got.since == 0 and set(D[:50]) <= set(days_of(got)) and got.high == max(chart) * 1.01


@pytest.mark.parametrize("first", [50, 3])
def test_c1_where_the_chart_comes_to_the_price_over_weeks_nothing_before_the_end_of_it_is_taken(first):
    """AvalonBay's chart around New Year 2013: from six times the price down to it in twelve days."""
    got = lines([c / k for c, k in zip(CALM, climbing(first, 12, 5.7))], CALM)
    assert got == (None, None, None, D[first + 12], ())


def test_c1_where_ours_were_another_companys_days_the_chart_is_right():
    """Coherent until 2022: ours are those of the company that had the symbol before. How far each went on the day the two
    meet says nothing; the days before it do."""
    other = [57.0 + 0.7 * (i * 7 % 11) for i in range(60)] + CALM[60:]
    fell = [c * 1.6 for c in CALM[:60]] + CALM[60:]                        # the stock itself fell on the very day
    got = lines(fell, other)
    assert got.since == 0 and days_of(got) == D[:60] and [d[5] for d in got.days] == fell[:60]
    # one company: it is the chart that jumped
    assert lines(fell, CALM).since == D[60]
    # an odd close of ours now and then, one of them in the same week, makes no other company of it
    assert lines(fell, [c * 1.1 if i % 5 == 1 else c for i, c in enumerate(CALM)]).since == D[60]


def test_c1_a_fall_of_the_stock_on_the_way_is_not_the_charts_doing():
    """Enovix, 13 November 2026: down 11% on the day on which ours, a fifth too low until then, came to the price."""
    got = lines([c / 0.8 for c in CALM[:60]] + CALM[60:], [c * 0.95 for c in CALM[:60]] + CALM[60:])
    assert got.since == 0 and days_of(got) == D[:60]


def test_c1_a_day_of_rest_does_not_hide_the_charts_first_step():
    """12% on three of four days, and ours slips by 6% on the last."""
    up = [0.12, 0.0, 0.12, 0.12]
    got = lines([50 * math.exp(-sum(up[max(i - 57, 0):])) for i in range(120)], [50 * math.exp(0.06 if i < 61 else 0) for i in range(120)])
    assert got.since == D[61] and got.days == ()


def test_c1_an_odd_close_beside_a_dividend_is_no_other_scale():
    """Ours without a dividend of 5% on day 60, and the chart's close of the day after is odd."""
    odd = [c * 1.5 if i == 61 else c for i, c in enumerate(CALM)]
    got = lines(odd, [c * 1.05 for c in CALM[:60]] + CALM[60:])
    assert got.since == 0 and days_of(got) == [*D[:60], D[61]]


@pytest.mark.parametrize("beside_it", [40, 58, 59, 60, 61])
def test_c1_an_odd_close_is_no_other_scale(beside_it):
    odd = [c * 1.5 if i == beside_it else c for i, c in enumerate(CALM)]
    got = lines(odd, CALM)
    assert days_of(got) == [D[beside_it]] and got.since == 0
    # and one next to the jump does not hide whose it is
    got = lines(odd, [c * 6.6 for c in CALM[:60]] + CALM[60:])
    assert got.since == 0 and set(D[:60]) <= set(days_of(got))
    got = lines([c / 8 for c in odd[:60]] + odd[60:], CALM)
    assert got.since in D[60:63] and days_of(got) == []                    # (nor is the odd close taken)


def test_c1_on_another_scale_today_nothing_is_said():
    """A split that takes effect today, in the chart already and not yet in ours."""
    for scale, n in ((10.0, 0), (1.21, 0), (1.18, 120)):
        got = lines([c / scale for c in CALM], CALM)
        assert len(got.days) == n and got.since == (0 if n else 20261229) and (got.high is None) == (not n), scale


# ── C2 ──────────────────────────────────────────────────────────────

DAYS = [20120615, 20120618, 20160615, 20180615, 20261228]


def test_c2_a_past_day_reads_the_charts_close(pod):
    before = closes(["IHG", "AAPL"], DAYS)
    assert before[("IHG", 20120615)] == 1421.26 and ("IHG", 20180615) not in before
    go()
    got = closes(["IHG", "AAPL", "NONE"], DAYS)
    assert got == {**before, ("IHG", 20120615): 35.80, ("IHG", 20160615): 40.0, ("IHG", 20180615): 62.0, ("IHG", 20261228): 174.12}
    assert closes(["IHG"], [20120618]) == {("IHG", 20120618): 36.0}
    assert closes(["AAPL"], [20120615]) == {("AAPL", 20120615): 20.0}


def lacking(pod, day):
    """Of two stocks the store has no such day: one's symbol is new since, the other's chart begins on it."""
    with contextlib.closing(sqlite3.connect(pod.path)) as c, c:
        c.executemany("INSERT INTO days VALUES (?, ?, ?, 9, 9, 9, 9, 500)", [("SLTE", day, cp.LACKS), ("ANT", day, cp.BEGINS)])


def test_c2_no_stock_is_answered_for_that_was_not_asked_for(pod):
    go()
    lacking(pod, 20120615)
    assert closes(["IHG"], [20120615]) == {("IHG", 20120615): 35.80}
    assert closes(["IHG", "SLTE", "ANT"], [20120615]) == {("IHG", 20120615): 35.80, ("SLTE", 20120615): 9.0, ("ANT", 20120615): 9.0}


def test_c2_once_the_store_holds_another_close_the_store_is_right(pod):
    go()
    store(pod.db, "IHG", [(20120615, 35.79), (20160615, 169.5)])
    assert closes(["IHG"], DAYS) == {("IHG", 20120615): 35.79, ("IHG", 20120618): 36.0, ("IHG", 20160615): 169.5, ("IHG", 20180615): 62.0,
                                      ("IHG", 20261228): 174.12}


def test_c2_a_day_the_store_no_longer_holds_stays_empty(pod):
    go()
    pod.db.execute("DELETE FROM ohlcv WHERE ts=20160615")
    assert closes(["IHG"], [20160615]) == {} and closes(["IHG"], [20120615, 20160615]) == {("IHG", 20120615): 35.80}


def test_c2_before_the_chart_begins_the_symbol_was_another_companys(pod):
    """FOXA was 21st Century Fox's until March 2019: its days are no days of Fox's, and nobody else loses any."""
    go()
    store(pod.db, "ANT", [(20120615, 50.0), (20160614, 60.0), (20160615, 7.0), (20261228, 12.0)])
    lacking(pod, 20160615)
    lacking(pod, 20120613)                                  # it changed hands twice: the last one counts
    asked = ["IHG", "AAPL", "ANT"]
    assert closes(asked, [20120615, 20160614, 20160615, 20261228]) == {
        ("IHG", 20120615): 35.80, ("IHG", 20160615): 40.0, ("IHG", 20261228): 174.12, ("AAPL", 20120615): 20.0,
        ("AAPL", 20261228): 344.0, ("ANT", 20160615): 9.0, ("ANT", 20261228): 12.0}


def test_c2_without_the_database_or_with_a_broken_one_the_stores_prices(pod):
    own = [{"t": 20120615, "o": 1430.0, "h": 1450.0, "l": 1400.0, "c": 1421.26, "v": 5.0}]
    for broken in (None, b"half a file" * 1000):
        if broken:
            pod.path.write_bytes(broken)
        assert closes(["IHG"], [20120615]) == {("IHG", 20120615): 1421.26}
        assert cp.on_chart("IHG", own) is own and cp.high("IHG", own) is None
    assert not pod.path.with_name(cp.FILE + "-wal").exists()


# ── C3 ──────────────────────────────────────────────────────────────

def past_day(monkeypatch, sess, statics, spec, day):
    monkeypatch.setattr(asof_archive, "available_sessions", lambda force=False: [20120615])
    monkeypatch.setattr(asof_archive, "load", lambda d: sess)
    monkeypatch.setattr(asof_scan, "latest_session", lambda: 20261228)
    monkeypatch.setattr(asof_scan, "resolve_session", lambda req: 20120615)
    monkeypatch.setattr(asof_scan, "_calendar_after", lambda s, n: [])
    monkeypatch.setattr(asof_scan, "_today_statics", lambda: statics)
    return asof_scan.run(spec, day)


def test_c3_the_past_day_shows_the_charts_price_and_its_returns(pod, monkeypatch):
    go()
    rows = {"IHG": {"price": 24.0, "adr_pct": 5.0, "avg_volume_30d": 1000.0}, "AAPL": {"price": 560.0, "adr_pct": 5.0}}
    sess = asof_archive.Session(asof_archive.encode_session(20120615, rows, "backfill"))
    got = past_day(monkeypatch, sess, {"IHG": {}, "AAPL": {}}, {"filters": [{"key": "adr_pct", "op": "gte", "min": 4}]}, "2012-06-15")
    ihg = next(r for r in got["rows"] if r["ticker"] == "IHG")
    assert ihg["close_then"] == ihg["price"] == pytest.approx(35.80)
    assert ihg["entry_move_pct"] == round((36.0 / 35.80 - 1) * 100, 2)
    assert ihg["since_pct"] == round((174.12 / 36.0 - 1) * 100, 2)


def test_c3_a_row_of_the_company_that_had_the_symbol_before_shows_the_price_paid_and_no_return(pod, monkeypatch):
    go()
    store(pod.db, "ANT", [(20120615, 21.83), (20120618, 22.0), (20261228, 60.0)])
    sess = asof_archive.Session(asof_archive.encode_session(20120615, {"IHG": {"price": 24.0}, "ANT": {"price": 43.66}}, "backfill"))
    spec = {"filters": [{"key": "price", "op": "gte", "min": 4}]}

    def shown():
        return {r["ticker"]: (r["price"], r.get("entry_move_pct"), r.get("since_pct")) for r in past_day(monkeypatch, sess, {"IHG": {}, "ANT": {}}, spec, "2012-06-15")["rows"]}
    was = shown()
    assert was["ANT"] == (pytest.approx(21.83), 0.78, 172.73)
    lacking(pod, 20160615)
    assert shown() == {**was, "ANT": (pytest.approx(43.66), None, None)}


@pytest.mark.parametrize("since", [{}, {"price": 9.0, "market_cap": 18e9}], ids=["no size today either", "with a size today"])
def test_c3_a_past_day_with_a_market_value_does_not_fail_on_a_stock_that_was_not_there(pod, monkeypatch, since):
    """2026-12-30: "This past-date scan could not be run", for every scan with a market value on nearly every day of the year."""
    go()
    lacking(pod, 20120615)
    sess = asof_archive.Session(asof_archive.encode_session(20120615, {"IHG": {"price": 24.0}, "AAPL": {"price": 560.0, "market_cap": 5e11}}, "backfill"))
    monkeypatch.delitem(asof_money.covers(), "IHG")                      # by today's number, as a stock of no table
    statics = {"IHG": asof_money.facts({"price": 174.12, "market_cap": 174.12 * 0.15e9}), "SLTE": asof_money.facts(since), "ANT": asof_money.facts(since)}
    got = past_day(monkeypatch, sess, statics, {"filters": [{"key": "market_cap", "op": "gte", "min": 1e9}]}, "2012-06-15")
    assert {r["ticker"]: r["market_cap"] for r in got["rows"]} == {"AAPL": 5e11, "IHG": pytest.approx(35.80 * 0.15e9)}


def test_c3_a_day_the_store_has_lost_since_costs_no_other_stock_its_price(pod):
    pod.listed.append("ZZZ")
    store(pod.db, "ZZZ", [(20120615, 50.0), (20261228, 10.0)])
    go({**CHARTS, "ZZZ": [(20120615, 5.1, 5.0), (20261228, 10.1, 10.0)]})
    assert closes(["IHG", "ZZZ"], [20120615]) == {("IHG", 20120615): 35.80, ("ZZZ", 20120615): 5.0}
    pod.db.execute("DELETE FROM ohlcv WHERE ticker='IHG' AND ts=20120615")
    assert closes(["IHG", "ZZZ"], [20120615]) == {("ZZZ", 20120615): 5.0}


def test_c3_a_receipts_market_value_is_counted_at_the_charts_price(pod):
    known = asof_money.facts({"security_type": "ADR", "price": 174.12, "market_cap": 174.12 * 0.15e9, "reporting_currency": "USD"})

    def size():
        return asof_money.recounted("IHG", 16e9, [closes(["IHG"], [20120615])[("IHG", 20120615)]], known)
    assert size() is None                                   # at $1,421 the filing's count seems to fit
    go()
    assert size() == pytest.approx(35.80 * 0.15e9)


# ── C4 ──────────────────────────────────────────────────────────────

def bars(*rows):
    return [{"t": t, "o": c, "h": h, "l": c, "c": c, "v": 1} for t, h, c in rows]


def test_c4_the_charts_highest_price_and_the_builds_newer_bars(pod):
    go()
    own = bars((20120615, 1450.0, 1421.26), (20261221, 179.0, 178.0), (20261224, 184.79, 183.0), (20261228, 176.0, 174.12))
    assert cp.high("IHG", own) == 184.79                      # not 1,450, and not only the chart's 180 of a week ago
    assert cp.high("ihg", own[:2]) == 180.0
    got = technicals.ath_fields(own, ipo_date="2003-04-10", chart_high=cp.high("IHG", own))
    assert technicals.ath_fields(own, ipo_date="2003-04-10")["dist_ath_pct"] is None      # (four bars are no year)
    assert got["dist_ath_pct"] is None
    year = bars(*((20250101 + i, 170.0, 160.0) for i in range(300))) + own[1:]
    assert technicals.ath_fields(bars((20120615, 1450.0, 1421.26)) + year)["dist_ath_pct"] == pytest.approx((174.12 / 1450 - 1) * 100, abs=0.01)
    got = technicals.ath_fields(bars((20120615, 1450.0, 1421.26)) + year, chart_high=cp.high("IHG", year))
    assert got["dist_ath_pct"] == pytest.approx((174.12 / 184.79 - 1) * 100, abs=0.01) and got["new_ath"] is False
    top = year + bars((20261229, 190.0, 189.0))
    assert technicals.ath_fields(top, chart_high=cp.high("IHG", top)) == {"dist_ath_pct": pytest.approx(-0.53, abs=0.01), "new_ath": True}


@pytest.mark.parametrize("why", ["a split since", "another day", "older bars only", "nothing kept", "not asked for", "too new", "odd bars"])
def test_c4_where_it_does_not_fit_these_bars_it_says_nothing(pod, why, caplog):
    if why != "nothing kept":
        go({**CHARTS, "AAPL": [(20261224, 351.0, 350.0), (20261228, 345.0, 344.0)]})
    own = {"a split since": bars((20261221, 90.0, 89.0), (20261228, 88.0, 87.0)),
           "another day": bars((20261218, 180.0, 178.0), (20261228, 176.0, 174.12)),
           "older bars only": bars((20120614, 36.0, 35.0), (20120615, 36.0, 35.8)),
           "odd bars": [{"t": "2026-12-21", "c": 178.0, "h": 180.0}]}.get(why, bars((20261221, 179.0, 178.0), (20261228, 176.0, 174.12)))
    caplog.clear()
    assert cp.high({"not asked for": "XYZ", "too new": "AAPL"}.get(why, "IHG"), own) is None
    # that a stock has none is no fault: a night's log would hold thousands
    assert len(caplog.records) == (why == "odd bars")


def test_c4_the_build_takes_it(pod, monkeypatch):
    from api.services.screener import snapshot_builder as b
    go()
    day = date(2025, 10, 1)
    year = [(int((day + timedelta(days=i)).strftime("%Y%m%d")), 170.0, 160.0) for i in range(446)]
    year = [r for r in year if r[0] < 20261221]
    own = bars((20120615, 1450.0, 1421.26), *year, (20261221, 179.0, 178.0), (20261224, 184.79, 183.0), (20261228, 176.0, 174.12))
    row = b.build_row("IHG", own, {}, {}, None, None)
    assert row["dist_ath_pct"] == pytest.approx((174.12 / 184.79 - 1) * 100, abs=0.01)
    with contextlib.closing(sqlite3.connect(pod.path)) as c, c:
        c.execute("DELETE FROM stocks")
    assert b.build_row("IHG", own, {}, {}, None, None)["dist_ath_pct"] == pytest.approx((174.12 / 1450 - 1) * 100, abs=0.01)


# ── C5 ──────────────────────────────────────────────────────────────

def asked_on(pod, **nights):
    with contextlib.closing(cp._write()) as c:
        for ticker, n in nights.items():
            cp._keep(c, ticker, n, cp.Kept(days=((20120615, 1.0, 2.0, 2.0, 2.0, 2.0, 3.0),)))


def test_c5_everyone_who_waited_longest_first_then_the_largest(pod):
    pod.listed[:] = ["A", "B", "C", "D", "E", "F"]
    asked_on(pod, A=20261228, B=20261227, D=20261229, F=20261227, GONE=20261228)
    out, asked = go(dict.fromkeys("ABCDEF", CHART))
    # C and E were never asked, D has been this very night
    assert asked == ["C", "E", "B", "F", "A"] and out["asked"] == 5 and out["stocks"] == 6
    assert kept(pod, "GONE") is None and cp._read("SELECT count(*) FROM days WHERE ticker='GONE'") == 0
    assert out["days"] == 1 == cp._read("SELECT count(*) FROM days")              # D's, whose turn is tomorrow; no other is stored


def test_c5_an_empty_list_of_the_screener_clears_nothing(pod):
    go()
    pod.listed[:] = []
    out, asked = go(now=NOW + timedelta(days=1))
    assert asked == [] and (out["stocks"], out["days"]) == (2, 4) and night() == 20261229


def test_c5_every_ticker_of_the_screener_the_largest_first(tmp_path, monkeypatch):
    path = tmp_path / "s.db"
    with contextlib.closing(sqlite3.connect(path)) as c:
        c.execute("CREATE TABLE screener_rows (ticker TEXT, market_cap REAL)")
        c.executemany("INSERT INTO screener_rows VALUES (?, ?)", [("SPY", None), ("aapl", 5e12), ("IHG", 3e10), ("QQQ", None)])
        c.commit()
    monkeypatch.undo()
    monkeypatch.setattr(snapshot_db, "get_db_path", lambda: str(path))
    # Anthropic is on the list and has no row yet: it comes first, and has its chart before its row is built
    monkeypatch.setattr(screener_universe, "symbols", lambda: ["AAPL", "ANT", "SPY", "VYLR"])
    assert cp._listed() == ["ANT", "VYLR", "AAPL", "IHG", "QQQ", "SPY"]
    with contextlib.closing(sqlite3.connect(path)) as c:
        c.execute("DELETE FROM screener_rows")
        c.commit()
    assert cp._listed() == []                                  # a table that is empty clears nothing (`run`)


def test_c5_a_stock_no_longer_listed_leaves_and_one_put_right_stays_as_that(pod):
    go()
    pod.listed.remove("AAPL")
    store(pod.db, "IHG", [(20120615, 35.80), (20160615, 40.0), (20261228, 174.12)])
    out, asked = go(now=NOW + timedelta(days=1))
    assert asked == ["IHG"] and (out["stocks"], out["differ"], out["days"], out["lacked"]) == (1, 1, 1, 1)


# ── C6 ──────────────────────────────────────────────────────────────

def test_c6_with_far_too_many_days_the_pass_ends(pod, monkeypatch):
    go()
    monkeypatch.setattr(cp, "MOST_DAYS", 4)
    assert go(now=NOW + timedelta(days=1))[0]["ended"] == "done"                  # the same four in the place of the old ones
    monkeypatch.setattr(cp, "MOST_DAYS", 3)
    out, asked = go(now=NOW + timedelta(days=2))
    assert out["ended"] == "too many days" and asked == [] and night() == 20261230
    assert closes(["IHG"], [20120615])[("IHG", 20120615)] == 35.80


def test_c6_a_stock_without_a_chart_or_an_answer_keeps_what_was_known_and_waits_its_turn(pod):
    go()
    before = kept(pod, "IHG")
    for i, nothing in enumerate((None, [], OSError("reset")), 1):
        out, _ = go({**CHARTS, "IHG": nothing}, now=NOW + timedelta(days=i))
        ihg = kept(pod, "IHG")
        assert out["ended"] == "done" and out["no_answer"] == (1 if isinstance(nothing, OSError) else 0)
        assert ihg.asked == cp._ymd(NOW + timedelta(days=i)) and ihg.top == before.top and ihg.days == before.days


def many(pod, n):
    pod.listed[:] = [f"T{i:03}" for i in range(n)]
    return {t: OSError("down") for t in pod.listed} | {"SPY": CHART}


def test_c6_a_server_that_is_down_ends_the_pass_and_nobody_loses_their_turn(pod):
    charts = many(pod, 40)
    charts["T000"] = CHART
    charts["SPY"] = OSError("down")
    out, asked = go(charts)
    assert out["ended"] == "no answer (OSError)" and out["answered"] == 1 and len(asked) == 1 + cp.BREAKER + 1
    assert out["stocks"] == 1 and kept(pod, "T000").asked == 20261229 and night() == 0
    assert cp.due(NOW + timedelta(minutes=30))                          # the night is not done


def test_c6_stocks_in_a_row_without_an_answer_do_not_hold_up_the_rest(pod):
    charts = many(pod, 12)
    charts["T011"] = CHART
    out, asked = go(charts)
    assert out["ended"] == "done" and asked.count("SPY") == 2 and out["answered"] == 1 and out["no_answer"] == 11
    assert out["stocks"] == 12 and night() == 20261229


def test_c6_a_busy_server_is_left_alone_for_a_minute(pod, monkeypatch):
    pod.listed[:] = ["QUICK", "SLOW", "NEXT", "FAILS", "LAST"]
    clock = [0.0]
    monkeypatch.setattr(cp.time, "monotonic", lambda: clock[0])

    def ask(t):
        clock[0] += {"SLOW": 5.01, "QUICK": 4.99}.get(t, 0.1)
        if t == "FAILS":
            raise OSError("busy")
        return whole(CHART)
    cp.run(FAR, now=NOW, ask=ask)
    assert pod.waits == [cp.PAUSE_S, 60.0, cp.PAUSE_S, 60.0, cp.PAUSE_S]


class _Reply(io.BytesIO):
    def __init__(self, body, headers=None):
        super().__init__(body)
        self.headers = headers or {}


def test_c6_what_is_asked_of_the_charts_server(monkeypatch):
    sent, code = [], [200]
    body = json.dumps({"bars": [{"t": "2012-06-14", "o": 35, "h": 36.0, "l": 35, "c": None, "v": 1},
                                {"t": "2012-06-15", "o": 35, "h": 36.0, "l": 34.5, "c": 35.8, "v": 7},
                                {"t": "2012-06-18", "o": 35, "h": 36.0, "l": 34.5, "c": 35.9}]}).encode()

    def urlopen(req, timeout):
        sent.append((req.full_url, req.get_header("Authorization"), timeout))
        if code[0] != 200:
            raise urllib.error.HTTPError(req.full_url, code[0], "", {}, None)
        return _Reply(gzip.compress(body), {"Content-Encoding": "gzip"}) if len(sent) % 2 else _Reply(body)

    class Evening(datetime):
        """20:40 in New York: the next day in Greenwich."""
        @classmethod
        def now(cls, tz=None):
            return datetime(2026, 12, 28, 20, 40, tzinfo=cp._ET) if tz else datetime(2026, 12, 29, 1, 40)
    monkeypatch.setattr(cp, "datetime", Evening)
    monkeypatch.setattr(cp.urllib.request, "urlopen", urlopen)
    monkeypatch.setenv("BARS_ORIGIN_URL", "http://bars/")
    monkeypatch.setenv("PUSH_SECRET", "s")
    for _ in range(2):
        assert cp._ask("BRK-B") == [(20120615, 35.0, 36.0, 34.5, 35.8, 7.0), (20120618, 35.0, 36.0, 34.5, 35.9, 0.0)]
    assert sent[0] == ("http://bars/api/bars/BRK-B?tf=D&bars=20000&warm=1&to=2026-12-28", "Bearer s", cp.TIMEOUT_S)
    code[0], sent[:] = 404, []
    assert cp._ask("GONE") is None
    for code[0] in (503, 500):
        with pytest.raises(urllib.error.HTTPError):
            cp._ask("META")
    assert len(sent) == 3                                               # each asked once
    monkeypatch.delenv("BARS_ORIGIN_URL")
    with pytest.raises(RuntimeError):
        cp._ask("META")


def test_c6_the_charts_server_downloads_nothing_for_it(tmp_path, monkeypatch):
    """The server's own code, holding a stock to whose depth it has not seen: the job's request is answered from its rows. The
    same one without its day, which was nearly shipped, has the whole history downloaded again and kept in memory."""
    from api.routers import bars as route
    from api.services import bars_fetch, bars_sanitize
    monkeypatch.setattr(bars_sqlite, "_conn", _REAL_CONN)
    monkeypatch.setattr(bars_sqlite, "_DB_PATH", str(tmp_path / "chart.db"))
    bars_sqlite.bump_db_epoch()
    bars_sqlite.init_db()
    bars_sqlite.put_bars("IHG", "D", [{"t": d, "o": 170.0, "h": h, "l": 169.0, "c": c, "v": 9} for d, h, c in
                                      (("2026-12-21", 180.0, 178.0), ("2026-12-24", 184.79, 183.0), ("2026-12-28", 176.0, 174.12))],
                         date_tf=True)
    downloads, held = [], []
    for name in ("_fetch_daily", "_delta_daily", "_fetch_daily_yf"):
        monkeypatch.setattr(bars_fetch, name, lambda *a, _n=name, **k: downloads.append(_n) or [])
    monkeypatch.setattr(bars_fetch.cache, "get", lambda k: None)
    monkeypatch.setattr(bars_fetch.cache, "set", lambda k, v, ttl=None: held.append(k))
    monkeypatch.setattr(route, "_augment_daily_with_today", lambda response, ticker: response)
    monkeypatch.setattr(bars_sanitize, "_warm_meta", lambda ticker: None)

    def served(url):
        q = dict(parse_qsl(urlsplit(url).query))
        got = route.serve_bars("IHG", q["tf"], int(q["bars"]), to=q.get("to", ""), warm=int(q["warm"]))
        for th in threading.enumerate():
            if th.name.startswith("bars-"):
                th.join(10)
        return got
    monkeypatch.setenv("BARS_ORIGIN_URL", "http://bars")
    monkeypatch.setattr(cp.urllib.request, "urlopen", lambda req, timeout: _Reply(served(req.full_url).body))
    try:
        assert cp._ask("IHG") == [(20261221, 170.0, 180.0, 169.0, 178.0, 9.0), (20261224, 170.0, 184.79, 169.0, 183.0, 9.0),
                                  (20261228, 170.0, 176.0, 169.0, 174.12, 9.0)]
        assert downloads == [] and [k for k in held if k.startswith("bars_")] == []
        assert served(f"http://bars/api/bars/IHG?{cp.ASKED}").status_code == 200
        assert downloads and "bars_IHG_D_20000" in held                 # what this test would see
    finally:
        bars_sqlite.bump_db_epoch()


# ── C7 ──────────────────────────────────────────────────────────────

def at(h, m, day=29):
    return datetime(2026, 12, day, h, m, tzinfo=cp._ET)


def test_c7_at_night_before_the_build_and_never_in_the_evening(pod):
    end = at(2, 55).timestamp()
    assert cp.due(at(1, 29)) is None and cp.due(at(1, 30)) == end == cp.due(at(2, 54)) and cp.due(at(2, 55)) is None
    assert [h for h in range(24) if cp.due(at(h, 45))] == [1, 2]
    out, _ = go(now=at(1, 31))
    assert out["ended"] == "done" and night() == 20261229
    assert cp.due(at(1, 40)) is None and cp.due(at(1, 40, 30)) == at(2, 55, 30).timestamp()


def test_c7_only_after_a_session():
    """Christmas 2026 was a Friday. The chart has nothing new after a day without trading."""
    asked = {d for d in range(21, 32) if cp.due(at(1, 40, d))}
    assert asked == {22, 23, 24, 25, 29, 30, 31}


def test_c7_out_of_time_it_keeps_what_it_has_and_goes_on_from_there(pod, monkeypatch):
    pod.listed[:] = ["A", "B", "C"]
    charts = dict.fromkeys(["A", "B", "C"], CHART)
    clock = [0.0]
    monkeypatch.setattr(cp.time, "time", lambda: clock.__setitem__(0, clock[0] + 1) or clock[0])
    out, asked = go(charts, until=3.0)
    assert out["ended"] == "out of time" and asked == ["A", "B"] and out["stocks"] == 2 and night() == 0
    assert cp.due(NOW + timedelta(minutes=5))
    out, asked = go(charts, until=FAR)
    assert out["ended"] == "done" and asked == ["C"] and cp.due(NOW + timedelta(minutes=6)) is None


def test_c7_a_restart_loses_nothing(pod):
    pod.listed[:] = [f"T{i}" for i in range(7)]
    store(pod.db, "T5", STORED)
    charts = dict.fromkeys(pod.listed, CHART)
    with pytest.raises(KeyboardInterrupt):
        go(charts | {"T6": KeyboardInterrupt()})
    assert cp._read("SELECT count(*) FROM stocks") == 6 and len(kept(pod, "T5").days) == 4 and night() == 0
    assert go(charts)[1] == ["T6"] and night() == 20261229


# ── C8 ──────────────────────────────────────────────────────────────

def test_c8_it_runs_in_the_jobs_process_and_on_the_leader_only_without_one():
    assert cp.JOB in jobs_split.MOVED_BY_DEFAULT and jobs_split.starter(cp.JOB) is cp.start
    main = (pathlib.Path(__file__).resolve().parents[1] / "api" / "main.py").read_text(encoding="utf-8")
    given_back = main.index("_js_scp.on_handback(_chart_prices.JOB, _chart_prices.start)")
    assert "        if _js_scp.leader_runs(_chart_prices.JOB):\n            _chart_prices.start()\n" in main
    assert main.count("_chart_prices.start()") == 1 and given_back < main.index("_js.start_handback_watch()")


def test_c8_the_loop_starts_once_and_outlives_a_bad_night(monkeypatch):
    from api.services import bars_cpu_pin
    loops, slept, runs = [], [], []
    monkeypatch.setattr(cp, "_started", False)
    monkeypatch.setattr(bars_cpu_pin, "background_thread", lambda fn, name: type("T", (), {"start": lambda self: loops.append((name, fn))})())
    cp.start()
    cp.start()
    assert [n for n, _ in loops] == ["chart-prices"]

    class Enough(BaseException):
        pass

    def sleep(s):
        slept.append(s)
        if len(slept) > 6:
            raise Enough
    answers = iter([OSError("no disk"), {"ended": "out of time"}, {"ended": "done"}])

    def run(until):
        runs.append(until)
        got = next(answers)
        if isinstance(got, Exception):
            raise got
        return got
    monkeypatch.setattr(cp.time, "sleep", sleep)
    monkeypatch.setattr(cp, "run", run)
    dues = iter([1.0, 2.0, 3.0, None, None, None, None])
    monkeypatch.setattr(cp, "due", lambda now: next(dues))
    with pytest.raises(Enough):
        loops[0][1]()
    assert runs == [1.0, 2.0, 3.0] and slept == [cp.LOOK_S, cp.RETRY_S, cp.LOOK_S, cp.RETRY_S, cp.LOOK_S, cp.LOOK_S, cp.LOOK_S]


# ── C9 ──────────────────────────────────────────────────────────────

def pair(pod, monkeypatch, ticker, chart, ours):
    """One stock in bars.db as `ours` and on the chart as `chart` (both: day, open, high, low, close, volume)."""
    pod.listed[:] = [ticker]
    store(pod.db, ticker, [(b[0], b[4], b[5]) for b in ours])
    monkeypatch.setattr(bars_sqlite, "get_bars", lambda t, tf, n: ours[-n:] if t == ticker else [])
    return {ticker: chart}


def test_c9_the_nightly_build_works_with_the_charts_bars(pod, monkeypatch):
    """Corteva: the store kept the prices from before the company split up."""
    from api.services.screener import snapshot_builder as b
    d, split = weekdays(300), 240
    chart = [(s, c * 0.995, c * 1.01, c * 0.99, c, 1000.0 + i) for i, (s, c) in enumerate(zip(d, (60.0 + i % 5 for i in range(300))))]
    ours = [(s, *(x * 6.6 for x in p), v / 6.6) if i < split else (s, *p, v) for i, (s, *p, v) in enumerate(chart)]
    charts = pair(pod, monkeypatch, "CTVA", chart, ours)
    before = technicals.compute_technicals(b._read_daily_bars("CTVA"))
    assert before["chg_pct_1y"] < -80 and before["dist_52w_high_pct"] < -80
    go(charts)
    got = b._read_daily_bars("CTVA")
    assert [tuple(x[k] for k in "tohlcv") for x in got] == [pytest.approx(bar) for bar in chart]
    after = technicals.compute_technicals(got)
    assert after["chg_pct_1y"] == pytest.approx((chart[-1][4] / chart[-253][4] - 1) * 100, abs=0.01)
    assert after["dist_52w_high_pct"] == pytest.approx((chart[-1][4] / (64 * 1.01) - 1) * 100, abs=0.01)
    # a day put right in the store since then is the store's; one without a close is left alone
    ours[5], ours[6] = (d[5], 61.0, 62.0, 60.0, 61.5, 7.0), (d[6], 1.0, 1.0, 1.0, None, 7.0)
    got = {x["t"]: x for x in b._read_daily_bars("CTVA")}
    assert got[d[4]]["c"] == chart[4][4] and got[d[7]]["c"] == chart[7][4]
    assert got[d[5]] == {"t": d[5], "o": 61.0, "h": 62.0, "l": 60.0, "c": 61.5, "v": 7.0} and got[d[6]]["c"] is None


def test_c9_a_halt_beside_a_wrong_price_is_no_new_listing(pod, monkeypatch):
    """A month without trading at a price six times too high looks like another company's shares before it: the bars are put
    right first, and cut after that."""
    from api.services.screener import snapshot_builder as b
    d = weekdays(120)
    d = d[:50] + d[75:]
    chart = [(s, c, c * 1.01, c * 0.99, c, 1000.0) for s, c in zip(d, CALM)]
    ours = [(s, *(x * 6.6 for x in p), v) if i < 50 else (s, *p, v) for i, (s, *p, v) in enumerate(chart)]
    charts = pair(pod, monkeypatch, "CTVA", chart, ours)
    assert len(b._read_daily_bars("CTVA")) == len(d) - 50
    go(charts)
    assert [x["c"] for x in b._read_daily_bars("CTVA")] == [bar[4] for bar in chart]


def test_c9_a_day_that_was_never_finished_no_longer_moves_the_averages(pod, monkeypatch):
    """FedEx: one bar of the 7th of December, stored in the morning."""
    from api.services.screener import snapshot_builder as b
    d = weekdays(300)
    chart = [(s, c * 0.99, c * 1.02, c * 0.98, c, 1000.0) for s, c in zip(d, (300.0 + i % 9 for i in range(300)))]
    morning = d.index(20261207)
    ours = [(s, 310.0, 311.0, 309.5, 310.5, 12.0) if i == morning else bar for i, (s, *bar) in enumerate(chart) for bar in [(s, *bar)]]
    charts = pair(pod, monkeypatch, "FDX", chart, ours)
    right = technicals.compute_technicals([dict(zip("tohlcv", bar)) for bar in chart])
    what = ("adr_pct", "atr_pct", "rsi14", "pct_vs_sma20", "avg_volume_50d", "vol_ratio")
    before = technicals.compute_technicals(b._read_daily_bars("FDX"))
    assert all(before[k] != right[k] for k in what)
    go(charts)
    after = technicals.compute_technicals(b._read_daily_bars("FDX"))
    assert {k: after[k] for k in what} == {k: right[k] for k in what}


def test_c9_a_stock_that_does_not_differ_keeps_its_own_bars(pod):
    go()
    own = bars((20120615, 20.2, 20.0), (20261228, 345.0, 344.0))
    assert cp.on_chart("AAPL", own) is own and cp.on_chart("XYZ", own) is own
    assert cp.on_chart("ihg", bars((20120615, 1450.0, 1421.26)))[0]["c"] == 35.80
    odd = [{"t": "2012-06-15", "c": 1421.26}]
    assert cp.on_chart("IHG", odd) is odd


def test_c9_the_price_line_in_a_row_is_the_charts(pod, monkeypatch):
    from api.services.screener import sparks
    monkeypatch.setattr(sparks, "_CACHE", {})
    chart = [(s, c, c, c, c, 1.0) for s, c in zip(weekdays(60), (60.0 + i % 5 for i in range(60)))]
    ours = [(s, *(x * 6.6 for x in p), v) if i < 25 else (s, *p, v) for i, (s, *p, v) in enumerate(chart)]
    charts = pair(pod, monkeypatch, "CTVA", chart, ours)
    assert sparks.closes_for(["CTVA"])["CTVA"]["c"] == [round(b[4], 4) for b in ours]
    go(charts)
    sparks._CACHE.clear()
    assert sparks.closes_for(["CTVA"])["CTVA"] == {"c": [b[4] for b in chart], "asof": 20261228}


# ── C10 ──────────────────────────────────────────────────────────

ANT = [(s, 100.0 + i, 104.0 + i, 97.0 + i, 101.0 + i, 5e6) for i, s in enumerate(weekdays(27))]          # from 20261120


def before_it(n, close, last):
    """The days of the company that had the symbol before."""
    return [(s, close, close, close, close, 10.0) for s in weekdays(n, last)]


def test_c10_the_list_is_renewed_before_the_night_begins(pod, monkeypatch):
    def renew():
        pod.listed.insert(0, "ANT")
        return {"renewed": True}
    monkeypatch.setattr(screener_universe, "renew", renew)
    assert go({**CHARTS, "ANT": ANT})[1] == ["ANT", "IHG", "AAPL"]


@pytest.mark.parametrize("last, close, theirs", [
    (date(2026, 11, 19), 55.48, True),              # the day before, at another price
    (date(2026, 11, 13), 101.0, True),              # at the same price, a week apart (Friday to Friday)
    (date(2026, 11, 16), 101.0, False),             # Monday to Friday: four days, as over a long weekend
    (date(2026, 11, 19), 101.0, False),             # the next day at the same price: the chart is only shorter than the store
    (date(2026, 11, 19), 120.8, False), (date(2026, 11, 19), 121.1, True),               # JUMP: a fifth, in logs
    (date(2026, 11, 19), 84.5, False), (date(2026, 11, 19), 84.2, True)])
def test_c10_the_company_that_had_the_symbol_before(pod, monkeypatch, last, close, theirs):
    """The build and the line in the row begin with the chart, wherever another company's days lie in front of it."""
    from api.services.screener import snapshot_builder as b, sparks
    monkeypatch.setattr(sparks, "_CACHE", {})
    older = before_it(30, close, last)
    charts = pair(pod, monkeypatch, "ANT", ANT, older + ANT)
    assert len(b._read_daily_bars("ANT")) == 57
    out, _ = go(charts)
    assert (out["begin"], out["begin_such_as"]) == ((1, ["ANT"]) if theirs else (0, []))
    got = [tuple(x[k] for k in "tohlcv") for x in b._read_daily_bars("ANT")]
    assert got == (ANT if theirs else older + ANT)
    assert len(sparks.closes_for(["ANT"])["ANT"]["c"]) == (27 if theirs else 57)
    low = technicals.compute_technicals(b._read_daily_bars("ANT"), ipo_date="2026-11-20")["dist_52w_low_pct"]
    assert low == pytest.approx((ANT[-1][4] / (97.0 if theirs else min(close, 97.0)) - 1) * 100, abs=0.01)


def test_c10_the_first_day_is_the_charts_until_the_store_lets_go_of_the_other_company(pod, monkeypatch):
    from api.services.screener import snapshot_builder as b
    morning = (ANT[0][0], 100.0, 100.5, 99.5, 100.2, 7.0)
    ours = [*before_it(30, 55.48, date(2026, 11, 19)), morning, *ANT[1:]]
    charts = pair(pod, monkeypatch, "ANT", ANT, ours)
    go(charts)
    assert kept(pod, "ANT").days == [(ANT[0][0], cp.BEGINS, *ANT[0][1:])]
    assert closes(["ANT"], [ANT[0][0]]) == {("ANT", ANT[0][0]): 101.0}
    assert [tuple(x[k] for k in "tohlcv") for x in b._read_daily_bars("ANT")] == ANT
    del ours[:31]                                              # put right since: and the first day is still there
    assert [tuple(x[k] for k in "tohlcv") for x in b._read_daily_bars("ANT")] == ANT


def test_c10_a_chart_that_is_not_believed_begins_nothing(pod):
    """On another scale today (a split the chart has not heard of): where it begins says nothing either."""
    got = beside([(d, 60.0, 60.0) for d in D[-20:]], [(D[-21], 100.0), *((d, 600.0) for d in D[-20:])])
    assert got.since == 20261229 and got.days == ()
    # ours is the one that was on another scale for a while, and it goes on from before the chart
    got = beside([(d, c, c) for d, c in zip(D[20:], CALM[20:])], [(d, c * 6 if d < D[60] else c) for d, c in zip(D, CALM)])
    assert got.since == 0 and [d[1] for d in got.days] == [c * 6 for c in CALM[20:60]]
    # five days apart are a long weekend, six are not
    months = dict.fromkeys(weekdays(20, date(2026, 10, 2)), (60.0, 1.0))
    assert cp._begins(whole([(20261120, 60.0, 60.0)]), {**months, 20261115: (60.0, 1.0)}) is None
    assert cp._begins(whole([(20261120, 60.0, 60.0)]), {**months, 20261114: (60.0, 1.0)}) == 20261120
    # a first day that is not in the store is judged by the chart's own price
    months = dict.fromkeys(D[-40:-20], (60.0, 1.0))
    assert cp._begins(whole([(D[-20], 60.0, 60.0)]), months) is None
    assert cp._begins(whole([(D[-20], 60.0, 60.0)]), {**months, D[-21]: (600.0, 1.0)}) == D[-20]
    assert cp._begins(whole([(D[-20], 60.0, 60.0)]), {D[-19]: (600.0, 1.0)}) == 0


@pytest.mark.parametrize("n, new", [(6, True), (15, True), (16, False), (30, False)])
def test_c10_the_days_before_a_listing_and_the_years_the_chart_lacks(pod, monkeypatch, n, new):
    """Torex: six days "when issued", higher than ever since, are not on the chart, and the year's high was above the highest
    price of all. Versa Bancorp: 29 days on the chart, five years in the store. The build withheld both columns of either."""
    from api.services.screener import snapshot_builder as b
    before = [(s, 110.0, 140.0, 99.0, 101.0, 10.0) for s in weekdays(n, date(2026, 11, 19))]
    out, _ = go(pair(pod, monkeypatch, "ANT", ANT, before + ANT))
    bars = b._read_daily_bars("ANT")
    assert [x["t"] for x in bars] == [x[0] for x in (ANT if new else before + ANT)] and out["begin"] == new
    assert cp.high("ANT", bars) == (130.0 if new else None)
    row = {**technicals.compute_technicals(bars, ipo_date="2026-11-20"), **technicals.ath_fields(bars, "2026-11-20", cp.high("ANT", bars))}
    assert row["dist_52w_high_pct"] == row["dist_ath_pct"] == pytest.approx((127.0 / (130.0 if new else 140.0) - 1) * 100, abs=0.01)


def test_c10_a_stock_that_was_renamed_this_month_has_its_years(pod, monkeypatch):
    """SLTE: two weeks in the store, seven years on the chart. The averages, the 52 weeks and the changes are read from them,
    and a past day's price, which until December 31 stood at what the share traded for on every day older than 400."""
    from api.services.screener import snapshot_builder as b, sparks
    monkeypatch.setattr(sparks, "_CACHE", {})
    d = weekdays(700)
    chart = [(s, c * 0.99, c * 1.02, c * 0.98, c, 1000.0 + i) for i, (s, c) in enumerate(zip(d, (40.0 + i % 11 for i in range(700))))]
    ours = [chart[-40], *chart[-9:]]                      # (and one day of the summer, so that days are lacking on both sides of it)
    charts = pair(pod, monkeypatch, "SLTE", chart, ours)
    assert technicals.compute_technicals(b._read_daily_bars("SLTE"))["chg_pct_1y"] is None
    out, _ = go(charts)
    assert out["lacked"] == out["days"] == 700 - 10 and out["begin"] == 0
    got = b._read_daily_bars("SLTE")
    assert [tuple(x[k] for k in "tohlcv") for x in got] == [pytest.approx(bar) for bar in chart]
    assert technicals.compute_technicals(got)["chg_pct_1y"] == pytest.approx((chart[-1][4] / chart[-253][4] - 1) * 100, abs=0.01)
    assert sparks.closes_for(["SLTE"])["SLTE"] == {"c": [round(x[4], 4) for x in chart[-sparks.SESSIONS:]], "asof": 20261228}
    assert closes(["SLTE"], [chart[0][0], chart[300][0]]) == {("SLTE", chart[0][0]): chart[0][4], ("SLTE", chart[300][0]): chart[300][4]}
    # what the store holds since then is the store's, and the last days are the build's own to fetch
    ours.insert(1, (chart[-10][0], 1.0, 1.0, 1.0, 1.0, 1.0))
    store(pod.db, "SLTE", [(chart[-10][0], 1.0)])
    got = b._read_daily_bars("SLTE")
    assert [x["t"] for x in got] == [bar[0] for bar in chart] and got[-10]["c"] == 1.0
    assert closes(["SLTE"], [chart[-10][0]]) == {("SLTE", chart[-10][0]): 1.0}


def test_c10_the_days_the_store_lacks():
    week, first = 20261222, 20060103                      # both still in: seven days ago, the first day of the past days
    chart = [(d, 9.0, 9.0) for d in (20051230, first, 20120615, 20190806, 20251121, 20260615, week, 20261223, 20261228)]
    got = beside(chart, [(20120615, 9.0), (20251121, 9.0), (20261228, 9.0)])
    assert got.days == tuple((d, cp.LACKS, 9.0, 9.0, 9.0, 9.0, 500.0) for d in (first, 20190806, 20260615, week))
    # of a chart that is taken in part, the days since then
    broken = [(d, c * 6 if d < D[60] else c, c * 6 if d < D[60] else c) for d, c in zip(D, CALM)]
    got = beside(broken, [(d, c) for d, c in zip(D, CALM) if d not in (D[30], D[90])])
    assert got.since == D[60] and [d[:2] for d in got.days] == [(D[90], cp.LACKS)]


# ── C11 ──────────────────────────────────────────────────────────

def days_and_closes(rows):
    return [(row[0], round(row[4], 4)) for row in rows]


def test_c11_the_strength_rating_goes_by_the_charts_closes(pod, monkeypatch):
    """Oncolytics was rated 99 two days after its reverse split: the store held the prices from before it."""
    from api.services.screener import rs_history as rs
    d = weekdays(400)
    chart = [(s, c, c, c, c, 1000.0) for s, c in zip(d, (300.0 - 0.5 * i for i in range(400)))]
    charts = pair(pod, monkeypatch, "ONCY", chart, [(s, *(x / 40 for x in p), v) if i < 398 else (s, *p, v) for i, (s, *p, v) in enumerate(chart)])
    read = rs.default_bars_reader
    assert rs.ibd_score([x[4] for x in read("ONCY", 270, d[-1])]) > 20
    go(charts)
    got = read("ONCY", 270, d[-1])
    assert days_and_closes(got) == days_and_closes(chart[-270:]) and all(type(x) is tuple and len(x) == 6 for x in got)
    assert rs.ibd_score([x[4] for x in got]) == pytest.approx(rs.ibd_score([x[4] for x in chart[-270:]])) and rs.ibd_score([x[4] for x in got]) < 0.9
    # an older session reads what stands up to it, and no more of it than was asked for
    assert days_and_closes(read("ONCY", 5, d[300])) == days_and_closes(chart[296:301])
    assert days_and_closes(read("ONCY", 9999, d[9])) == days_and_closes(chart[:10])


def test_c11_a_company_that_was_renamed_this_month_is_rated_by_its_years(pod, monkeypatch):
    from api.services.screener import rs_history as rs
    d = weekdays(400)
    chart = [(s, c, c, c, c, 1000.0) for s, c in zip(d, (40.0 + i % 11 for i in range(400)))]
    charts = pair(pod, monkeypatch, "SLTE", chart, chart[-15:])
    assert len(rs.default_bars_reader("SLTE", 270, d[-1])) == 15
    go(charts)
    assert days_and_closes(rs.default_bars_reader("SLTE", 270, d[-1])) == days_and_closes(chart[-270:])
    assert days_and_closes(rs.default_bars_reader("SLTE", 270, d[300])) == days_and_closes(chart[31:301])      # and nothing of later


def test_c11_a_stock_that_does_not_differ_is_read_as_it_was(pod, monkeypatch):
    from api.services.screener import rs_history as rs
    own = rs.default_bars_reader("AAPL", 270, 20261228)
    assert [x[0] for x in own] == [20120615, 20261221, 20261228]
    go()
    monkeypatch.setattr(bars_sqlite, "get_bars_before", lambda *a: own)
    assert rs.default_bars_reader("AAPL", 3, 20261228) is own and rs.default_bars_reader("XYZ", 3, 20261228) is own
