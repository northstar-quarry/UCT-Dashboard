"""Where the Screener's stored prices are not the chart's (screener/chart_prices.py, 2026-12-29).

  C1 what is kept: the days that differ, the chart's highest price; not the newest bar, not the week the build reads itself
  C2 a past day reads the chart's close, only while the store still holds the one it was compared with
  C3 the past-day scan's price and returns, and a receipt's market value, follow
  C4 the distance from the all-time high is the chart's: older than the store reads back, and on the right scale
  C5 whom a night asks for, in which order
  C6 the chart's server: what it is asked, that it downloads nothing for it, gone, down for a while
  C7 when a pass runs, and that a restart takes it up again
  C8 the job runs in the jobs process
"""
import contextlib
import gzip
import io
import json
import math
import os
import pathlib
import sqlite3
import threading
import urllib.error
from datetime import date, datetime, timedelta
from urllib.parse import parse_qsl, urlsplit

import numpy as np
import pytest

from api.services import bars_corrections, bars_sqlite, jobs_split
from api.services.screener import asof_archive, asof_money, asof_scan, chart_prices as cp, snapshot_db, technicals

TODAY = date(2026, 12, 29)
NOW = datetime(2026, 12, 29, 1, 40, tzinfo=cp._ET)
FAR = 4102444800.0
_REAL_CONN = bars_sqlite._conn          # (`pod` gives every test a small store of its own)

#: InterContinental Hotels: 39.7 times too high up to 2012, 4.24 in 2016, right since. A day of 2018 is not in the store.
CHART = [(20050103, 9.0, 8.0), (20120615, 36.0, 35.80), (20120618, 37.0, 36.0), (20160615, 41.0, 40.0),
         (20180615, 63.0, 62.0), (20261221, 180.0, 178.0), (20261224, 184.79, 183.0), (20261228, 176.0, 174.12)]
STORED = [(20050103, 317.6), (20120615, 1421.26), (20120618, 36.0), (20160615, 169.6), (20261221, 178.0), (20261224, 183.0), (20261228, 170.0)]


@pytest.fixture(autouse=True)
def pod(tmp_path, monkeypatch):
    """A volume of its own with a small bars.db, and no waiting."""
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setattr(cp, "_file", {"next": 0.0, "stamp": None, "got": None})
    monkeypatch.setattr(cp, "LOOK_S", 0.0)
    monkeypatch.setattr(cp, "PAUSE_S", 0.0)
    monkeypatch.setattr(bars_corrections, "split_scales", dict)
    db = sqlite3.connect(tmp_path / "bars.db")
    db.execute("CREATE TABLE ohlcv (ticker TEXT, tf TEXT, ts INTEGER, c REAL, PRIMARY KEY (ticker, tf, ts))")
    monkeypatch.setattr(bars_sqlite, "_conn", lambda: db)
    listed = ["IHG", "AAPL"]
    monkeypatch.setattr(cp, "_listed", lambda: list(listed))
    store(db, "IHG", STORED)
    store(db, "AAPL", [(20120615, 20.0), (20261221, 350.0), (20261228, 344.0)])
    yield type("Pod", (), {"db": db, "listed": listed, "path": tmp_path / cp.FILE})
    db.close()


def store(db, ticker, rows):
    db.executemany("INSERT OR REPLACE INTO ohlcv VALUES (?, 'D', ?, ?)", [(ticker, s, c) for s, c in rows])


CHARTS = {"IHG": CHART, "AAPL": [(20001201, 1.2, 1.1), (20120615, 20.1, 20.05), (20261221, 351.0, 350.0), (20261228, 345.0, 344.0)],
          "SPY": CHART}


def go(charts=None, now=NOW, until=FAR):
    asked = []

    def ask(ticker):
        asked.append(ticker)
        got = (charts or CHARTS)[ticker]
        if isinstance(got, Exception):
            raise got
        return got
    out = cp.run(until, now=now, ask=ask)
    return out, asked


def closes(tickers, sessions):
    return asof_scan._closes(tickers, sessions)


# ── C1 ──────────────────────────────────────────────────────────────

def test_c1_the_days_that_differ_and_the_highest_price_are_kept(pod):
    out, asked = go()
    assert asked == ["IHG", "AAPL"]
    assert out == {"ended": "done", "asked": 2, "answered": 2, "no_answer": 0, "stocks": 2, "differ": 1, "days": 2}
    kept, night = cp._kept()
    ihg = kept["IHG"]
    # 2005 is before a past day can be picked, the 28th may still change; a quarter of a percent is no other price
    assert ihg.day.tolist() == [20120615, 20160615] and ihg.close.tolist() == [35.80, 40.0] and ihg.held.tolist() == [1421.26, 169.6]
    assert len(kept["AAPL"].day) == 0
    # the high up to a week ago: the later ones are the build's own bars
    assert (ihg.high, ihg.upto, ihg.last) == (180.0, 20261221, 178.0) and ihg.asked == 20261229 == night
    assert (kept["AAPL"].high, kept["AAPL"].upto) == (351.0, 20261221)


def test_c1_a_stock_listed_this_week_has_no_older_high():
    got = cp._beside([(20261223, 12.0, 11.0), (20261228, 13.0, 12.5)], {20261223: 5.5}, TODAY)
    assert math.isnan(got.high) and got.upto == 0 and got.day.tolist() == [20261223]


def test_c1_what_was_just_written_is_what_is_read(pod):
    cp._save({"IHG": cp.Kept(20261229)}, 20261229)
    first = pod.path.stat()
    assert cp._kept()[1] == 20261229
    cp._save({"IHG": cp.Kept(20261230)}, 20261230)
    os.utime(pod.path, ns=(first.st_atime_ns, first.st_mtime_ns))       # within the same tick of the clock
    assert (pod.path.stat().st_mtime_ns, pod.path.stat().st_size) == (first.st_mtime_ns, first.st_size)
    assert cp._kept()[0]["IHG"].asked == 20261230 == cp._kept()[1]


def test_c1_the_edge_of_another_price():
    for chart, kept in ((100.49, 0), (100.51, 1), (99.51, 0), (99.49, 1)):
        got = cp._beside([(20200615, chart, chart), (20261228, 1.0, 1.0)], {20200615: 100.0}, TODAY)
        assert len(got.day) == kept, chart


# ── C2 ──────────────────────────────────────────────────────────────

DAYS = [20120615, 20120618, 20160615, 20180615, 20261228]


def test_c2_a_past_day_reads_the_charts_close(pod):
    before = closes(["IHG", "AAPL"], DAYS)
    assert before[("IHG", 20120615)] == 1421.26 and ("IHG", 20180615) not in before
    go()
    got = closes(["IHG", "AAPL", "NONE"], DAYS)
    assert got == {**before, ("IHG", 20120615): 35.80, ("IHG", 20160615): 40.0}
    assert closes(["IHG"], [20120618]) == {("IHG", 20120618): 36.0}


def test_c2_once_the_store_holds_another_close_the_store_is_right(pod):
    go()
    store(pod.db, "IHG", [(20120615, 35.79), (20160615, 169.5)])
    assert closes(["IHG"], DAYS) == {("IHG", 20120615): 35.79, ("IHG", 20120618): 36.0, ("IHG", 20160615): 169.5, ("IHG", 20261228): 170.0}


def test_c2_a_day_the_store_no_longer_holds_stays_empty(pod):
    go()
    pod.db.execute("DELETE FROM ohlcv WHERE ts=20160615")
    assert closes(["IHG"], [20160615]) == {}


def test_c2_the_file_is_looked_at_once_in_a_while_and_a_new_one_is_taken_up(pod, monkeypatch):
    go()
    assert closes(["IHG"], [20120615])[("IHG", 20120615)] == 35.80
    monkeypatch.setattr(cp, "LOOK_S", 60.0)
    clock = [5000.0]
    monkeypatch.setattr(cp.time, "monotonic", lambda: clock[0])
    closes(["IHG"], [20120615])
    kept, night = cp._kept()
    cp._save({"IHG": kept["IHG"]._replace(close=np.array([36.5, 40.0]))}, night)
    clock[0] += 59
    assert closes(["IHG"], [20120615])[("IHG", 20120615)] == 35.80
    clock[0] += 61
    assert closes(["IHG"], [20120615])[("IHG", 20120615)] == 36.5
    # one that cannot be read leaves what was read; one that is gone leaves the store
    pod.path.write_bytes(b"half a file")
    clock[0] += 61
    assert closes(["IHG"], [20120615])[("IHG", 20120615)] == 36.5
    pod.path.unlink()
    clock[0] += 61
    assert closes(["IHG"], [20120615])[("IHG", 20120615)] == 1421.26


def test_c2_a_fault_in_it_leaves_the_stores_prices(pod, monkeypatch):
    go()
    monkeypatch.setattr(cp, "_read", lambda now=False: {"place": {"IHG": 0}})
    assert closes(["IHG"], [20120615]) == {("IHG", 20120615): 1421.26}


# ── C3 ──────────────────────────────────────────────────────────────

def test_c3_the_past_day_shows_the_charts_price_and_its_returns(pod, monkeypatch):
    go()
    rows = {"IHG": {"price": 24.0, "adr_pct": 5.0, "avg_volume_30d": 1000.0}, "AAPL": {"price": 560.0, "adr_pct": 5.0}}
    sess = asof_archive.Session(asof_archive.encode_session(20120615, rows, "backfill"))
    monkeypatch.setattr(asof_archive, "available_sessions", lambda force=False: [20120615])
    monkeypatch.setattr(asof_archive, "load", lambda d: sess)
    monkeypatch.setattr(asof_scan, "latest_session", lambda: 20261228)
    monkeypatch.setattr(asof_scan, "resolve_session", lambda req: 20120615)
    monkeypatch.setattr(asof_scan, "_calendar_after", lambda s, n: [])
    monkeypatch.setattr(asof_scan, "_today_statics", lambda: {"IHG": {}, "AAPL": {}})
    got = asof_scan.run({"filters": [{"key": "adr_pct", "op": "gte", "min": 4}]}, "2012-06-15")
    ihg = next(r for r in got["rows"] if r["ticker"] == "IHG")
    assert ihg["close_then"] == ihg["price"] == pytest.approx(35.80)
    assert ihg["entry_move_pct"] == round((36.0 / 35.80 - 1) * 100, 2)
    assert ihg["since_pct"] == round((170.0 / 36.0 - 1) * 100, 2)


def test_c3_a_receipts_market_value_is_counted_at_the_charts_price(pod):
    known = asof_money.facts({"security_type": "ADR", "price": 174.12, "market_cap": 174.12 * 0.15e9, "reporting_currency": "USD"})

    def size():
        return asof_money.recounted(16e9, closes(["IHG"], [20120615])[("IHG", 20120615)], known)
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
def test_c4_where_it_does_not_fit_these_bars_it_says_nothing(pod, why):
    if why != "nothing kept":
        go({**CHARTS, "AAPL": [(20261224, 351.0, 350.0), (20261228, 345.0, 344.0)]})
    own = {"a split since": bars((20261221, 90.0, 89.0), (20261228, 88.0, 87.0)),
           "another day": bars((20261218, 180.0, 178.0), (20261228, 176.0, 174.12)),
           "older bars only": bars((20120614, 36.0, 35.0), (20120615, 36.0, 35.8)),
           "odd bars": [{"t": "2026-12-21", "c": 178.0, "h": 180.0}]}.get(why, bars((20261221, 179.0, 178.0), (20261228, 176.0, 174.12)))
    assert cp.high({"not asked for": "XYZ", "too new": "AAPL"}.get(why, "IHG"), own) is None


def test_c4_the_build_takes_it(pod, monkeypatch):
    from api.services.screener import snapshot_builder as b
    go()
    day = date(2025, 10, 1)
    year = [(int((day + timedelta(days=i)).strftime("%Y%m%d")), 170.0, 160.0) for i in range(446)]
    year = [r for r in year if r[0] < 20261221]
    own = bars((20120615, 1450.0, 1421.26), *year, (20261221, 179.0, 178.0), (20261224, 184.79, 183.0), (20261228, 176.0, 174.12))
    row = b.build_row("IHG", own, {}, {}, None, None)
    assert row["dist_ath_pct"] == pytest.approx((174.12 / 184.79 - 1) * 100, abs=0.01)
    pod.path.unlink()
    assert b.build_row("IHG", own, {}, {}, None, None)["dist_ath_pct"] == pytest.approx((174.12 / 1450 - 1) * 100, abs=0.01)


# ── C5 ──────────────────────────────────────────────────────────────

def test_c5_whom_a_night_asks_for():
    listed = [f"T{i}" for i in range(9)]
    off = cp.Kept(20261228, day=np.array([20120615], dtype=np.int32), held=np.array([1.0]), close=np.array([2.0]))
    kept = {"T0": cp.Kept(20261227), "T1": cp.Kept(20261220), "T3": off, "T4": cp.Kept(20261228), "T5": cp.Kept(20261221),
            "T7": cp.Kept(20261219), "GONE": off}
    # those that differ and those split of late; then the ones never asked; then who waited longest
    assert cp.tonight(listed, kept, {"T4": ()}) == ["T3", "T4", "T2", "T6", "T8", "T7", "T1", "T5", "T0"]


def test_c5_the_rest_take_turns(monkeypatch):
    monkeypatch.setattr(cp, "PART", 2)
    kept = {t: cp.Kept(20261200 + i) for i, t in enumerate("EDCBA")}
    assert cp.tonight(list("ABCDE"), kept, {}) == ["E", "D"]
    assert cp.tonight(list("ABCDEFGH"), kept, {}) == ["F", "G", "H", "E", "D"]


def test_c5_every_ticker_of_the_screener_the_largest_first(tmp_path, monkeypatch):
    path = tmp_path / "s.db"
    with contextlib.closing(sqlite3.connect(path)) as c:
        c.execute("CREATE TABLE screener_rows (ticker TEXT, market_cap REAL)")
        c.executemany("INSERT INTO screener_rows VALUES (?, ?)", [("SPY", None), ("aapl", 5e12), ("IHG", 3e10), ("QQQ", None)])
        c.commit()
    monkeypatch.undo()
    monkeypatch.setattr(snapshot_db, "get_db_path", lambda: str(path))
    assert cp._listed() == ["AAPL", "IHG", "QQQ", "SPY"]


def test_c5_a_stock_no_longer_listed_leaves_the_file_and_one_put_right_stays_as_that(pod):
    go()
    pod.listed.remove("AAPL")
    store(pod.db, "IHG", [(20120615, 35.80), (20160615, 40.0)])
    out, asked = go(now=NOW + timedelta(days=1))
    assert asked == ["IHG"] and (out["stocks"], out["differ"], out["days"]) == (1, 0, 0)


# ── C6 ──────────────────────────────────────────────────────────────

def test_c6_a_file_that_could_only_be_wrong_is_not_written(pod, monkeypatch):
    go()
    was = pod.path.read_bytes()
    monkeypatch.setattr(cp, "MOST_DAYS", 2)
    go(now=NOW + timedelta(days=1))                          # as many as before: written
    assert pod.path.read_bytes() != was
    was = pod.path.read_bytes()
    monkeypatch.setattr(cp, "MOST_DAYS", 1)
    with pytest.raises(ValueError):
        go(now=NOW + timedelta(days=2))
    assert pod.path.read_bytes() == was and closes(["IHG"], [20120615])[("IHG", 20120615)] == 35.80


def test_c6_a_stock_without_a_chart_or_an_answer_keeps_what_was_known_and_waits_its_turn(pod):
    go()
    before = cp._kept()[0]
    for nothing in (None, [], OSError("reset")):
        out, _ = go({**CHARTS, "IHG": nothing}, now=NOW + timedelta(days=1))
        ihg = cp._kept()[0]["IHG"]
        assert out["ended"] == "done" and out["no_answer"] == (1 if isinstance(nothing, OSError) else 0)
        assert ihg.asked == 20261230 and ihg.high == 180.0 and ihg.day.tolist() == before["IHG"].day.tolist()


def many(pod, n):
    pod.listed[:] = [f"T{i:03}" for i in range(n)]
    return {t: OSError("down") for t in pod.listed} | {"SPY": CHART}


def test_c6_a_server_that_is_down_ends_the_pass_and_nobody_loses_their_turn(pod):
    charts = many(pod, 40)
    charts["T000"] = CHART
    charts["SPY"] = OSError("down")
    out, asked = go(charts)
    assert out["ended"] == "no answer (OSError)" and out["answered"] == 1 and len(asked) == 1 + cp.BREAKER + 1
    kept, night = cp._kept()
    assert set(kept) == {"T000"} and night == 0
    assert cp.due(NOW + timedelta(minutes=30))                          # the night is not done


def test_c6_ten_stocks_in_a_row_without_an_answer_do_not_hold_up_the_rest(pod):
    charts = many(pod, 40)
    charts["T039"] = CHART
    out, asked = go(charts)
    assert out["ended"] == "done" and asked.count("SPY") == 3 and out["answered"] == 1 and out["no_answer"] == 39
    assert len(cp._kept()[0]) == 40 and cp._kept()[1] == 20261229


class _Reply(io.BytesIO):
    def __init__(self, body, headers=None):
        super().__init__(body)
        self.headers = headers or {}


def test_c6_what_is_asked_of_the_charts_server(monkeypatch):
    sent, code = [], [200]
    body = json.dumps({"bars": [{"t": "2012-06-14", "o": 35, "h": 36.0, "l": 35, "c": None, "v": 1},
                                {"t": "2012-06-15", "o": 35, "h": 36.0, "l": 35, "c": 35.8, "v": 1}]}).encode()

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
        assert cp._ask("BRK-B") == [(20120615, 36.0, 35.8)]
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
    bars_sqlite.put_bars("IHG", "D", [{"t": d, "o": 1.0, "h": h, "l": 1.0, "c": c, "v": 9} for d, h, c in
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
        assert cp._ask("IHG") == [(20261221, 180.0, 178.0), (20261224, 184.79, 183.0), (20261228, 176.0, 174.12)]
        assert downloads == [] and [k for k in held if k.startswith("bars_")] == []
        assert served(f"http://bars/api/bars/IHG?{cp.ASKED}").status_code == 200
        assert downloads and "bars_IHG_D_20000" in held                 # what this test would see
    finally:
        bars_sqlite.bump_db_epoch()


# ── C7 ──────────────────────────────────────────────────────────────

def at(h, m, day=29):
    return datetime(2026, 12, day, h, m, tzinfo=cp._ET)


def test_c7_at_night_before_the_build_and_the_first_time_the_evening_before(pod):
    end = at(2, 55).timestamp()
    assert cp.due(at(1, 29)) is None and cp.due(at(1, 30)) == end == cp.due(at(2, 54)) and cp.due(at(2, 55)) is None
    assert cp.due(at(12, 0)) is None and cp.due(at(20, 29)) is None
    assert cp.due(at(20, 30)) == cp.due(at(23, 59)) == at(2, 55, 30).timestamp()
    out, _ = go(now=at(20, 31))
    assert out["ended"] == "done" and cp._kept()[1] == 20261230
    # the first pass is through: no evening passes any more, and that night is done
    assert cp.due(at(20, 40)) is None and cp.due(at(1, 40, 30)) is None and cp.due(at(1, 40, 31)) == at(2, 55, 31).timestamp()


def test_c7_a_first_pass_that_a_restart_ended_goes_on_the_same_evening(pod):
    out, _ = go({**CHARTS, "AAPL": OSError("down"), "SPY": OSError("down")}, now=at(20, 31), until=0.0)
    assert out["ended"] == "out of time" and not pod.path.exists() and cp.due(at(21, 0))
    cp._save({"IHG": cp.Kept(20261229)}, 0)
    assert cp.due(at(21, 0)) == at(2, 55, 30).timestamp()


def test_c7_out_of_time_it_keeps_what_it_has_and_goes_on_from_there(pod, monkeypatch):
    pod.listed[:] = ["A", "B", "C"]
    charts = dict.fromkeys(["A", "B", "C"], CHART)
    clock = [0.0]
    monkeypatch.setattr(cp.time, "time", lambda: clock.__setitem__(0, clock[0] + 1) or clock[0])
    out, asked = go(charts, until=3.0)
    assert out["ended"] == "out of time" and asked == ["A", "B"] and set(cp._kept()[0]) == {"A", "B"}
    assert cp.due(NOW + timedelta(minutes=5))
    pod.listed.remove("A")
    out, asked = go(charts, until=FAR)
    assert out["ended"] == "done" and asked == ["C", "B"] and cp.due(NOW + timedelta(minutes=6)) is None


def test_c7_a_restart_loses_little(pod, monkeypatch):
    pod.listed[:] = [f"T{i}" for i in range(7)]
    monkeypatch.setattr(cp, "SAVE_EVERY", 3)
    charts = dict.fromkeys(pod.listed, CHART) | {"T6": KeyboardInterrupt()}

    def ask(t):
        if isinstance(charts[t], BaseException):
            raise charts[t]
        return charts[t]
    with pytest.raises(KeyboardInterrupt):
        cp.run(FAR, now=NOW, ask=ask)
    kept, night = cp._kept()
    assert set(kept) == {f"T{i}" for i in range(6)} and night == 0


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
