"""A scan as of a past session (screener/asof_scan.py, owner 11-28).

  A1 a past day filters with the screener's OWN WHERE (same operators, field-vs-field, bool, sort)
  A2 a criterion with no history is refused BY NAME, never answered with today's value
  A3 dates: a text date parses, junk is refused, the earliest bound holds
  A4 the row builder reads bars CUT OFF at the session (no look-ahead) and drops a ticker that did not
     trade that day; today-stamped columns never ride along
  A5 public community screens hide the share token and name the owner by display name only
  A6 the archive file round-trips (numbers, text, missing values) and reads one column at a time
  A7 a past-day scan reads the archive: the session before a holiday, today's statics joined, forward returns
     from later archived sessions, and a criterion the session lacks refused by name
  A10 ⛔ a signal from session T's rows (published ~03:00 on T+1) ENTERS AT T+1's CLOSE: every forward return is
      measured from that entry, never from T's close (the 2026-12-02 look-ahead)
  A11 the entry day skips weekends and exchange holidays
  A12 the receipt names the screened day, that it was published the next morning, and the entry day; today's
      classification stays disclosed, in the server's words, in the widget
  A8 point-in-time fundamentals use only what was public by that day's close; RS changes look back by sessions
"""
import importlib

import pytest

from api.services.screener import asof_scan


ROWS = {
    "AAA": {"adr_pct": 5.0, "adr_pct_1w": 3.0, "above_50sma": 1, "dollar_vol_30d": 5e7, "close_cv_pct": 1.0, "price": 10.0},
    "BBB": {"adr_pct": 5.0, "adr_pct_1w": 6.0, "above_50sma": 1, "dollar_vol_30d": 5e7, "close_cv_pct": 0.5, "price": 20.0},
    "CCC": {"adr_pct": 2.0, "adr_pct_1w": 1.0, "above_50sma": 1, "dollar_vol_30d": 5e7, "close_cv_pct": 0.2, "price": 30.0},
    "DDD": {"adr_pct": 6.0, "adr_pct_1w": 2.0, "above_50sma": 0, "dollar_vol_30d": 5e7, "close_cv_pct": 0.1, "price": 40.0},
    "EEE": {"adr_pct": 7.0, "adr_pct_1w": 2.0, "above_50sma": 1, "dollar_vol_30d": 1e6, "close_cv_pct": 0.3, "price": 50.0},
    "FFF": {"adr_pct": 4.5, "adr_pct_1w": 1.0, "above_50sma": 1, "dollar_vol_30d": 9e7, "close_cv_pct": 0.4, "price": 60.0},
}


def test_a1_the_screeners_own_where_over_rebuilt_rows():
    spec = {"filters": [
        {"key": "adr_pct", "op": "gte", "min": 4},
        {"key": "above_50sma", "op": "eq", "value": 1},
        {"key": "dollar_vol_30d", "op": "gte", "min": 20_000_000},
        {"key": "adr_pct_1w", "op": "lt_col", "other": "adr_pct"},
    ], "sort": {"key": "close_cv_pct", "dir": "asc"}}
    out = asof_scan.evaluate(spec, ROWS)
    # BBB fails field-vs-field, CCC the ADR floor, DDD the 50-day, EEE the dollar volume
    assert out == ["FFF", "AAA"]


def test_a1_no_filters_is_every_row():
    out = asof_scan.evaluate({"filters": []}, ROWS)
    assert sorted(out) == sorted(ROWS)


def test_a2_refused_by_name():
    cols = {"adr_pct", "adr_pct_1w", "above_50sma"}
    got = asof_scan.refusals({"filters": [
        {"key": "adr_pct", "op": "gte", "min": 4},
        {"key": "rs_rank", "op": "gte", "min": 90},
        {"key": "adr_pct_1w", "op": "lt_col", "other": "dollar_vol_30d"},
        {"key": "list", "op": "in", "values": ["user:1"]},
    ], "rank": {"criteria": [{"key": "uct_composite"}]}}, cols)
    keys = [r["key"] for r in got]
    # a ranked scan is refused by the CRITERION it cannot rank on (owner 12-03: ranking itself now runs)
    assert keys == ["uct_composite", "rs_rank", "adr_pct_1w", "list"]
    assert all(r["reason"] for r in got)
    assert asof_scan.refusals({"filters": [{"key": "adr_pct", "op": "gte", "min": 4}]}, cols) == []


def test_a3_dates():
    assert asof_scan.ymd_int("2024-11-28") == 20241128
    assert asof_scan.ymd_int(20241128) == 20241128
    assert asof_scan.ymd_text(20241127) == "2024-11-27"
    for bad in ("", "2024-13-01", "yesterday", "2024-02-30"):
        with pytest.raises(ValueError):
            asof_scan.ymd_int(bad)
    with pytest.raises(ValueError):
        asof_scan.run({"filters": []}, "1999-01-04")


def _bars(n_days, start=20240101):
    import datetime
    d = datetime.date(start // 10000, start // 100 % 100, start % 100)
    out = []
    price = 10.0
    while len(out) < n_days:
        if d.weekday() < 5:
            price *= 1.003
            out.append((int(d.strftime("%Y%m%d")), price, price * 1.02, price * 0.98, price, 1_000_000))
        d += datetime.timedelta(days=1)
    return out


def test_a4_rows_are_built_from_bars_cut_at_the_session(monkeypatch):
    from api.services import bars_sqlite, listing_break
    series = _bars(500)
    session = series[300][0]

    from api.services import bars_fetch

    def get_bars(ticker, tf, n):
        if ticker == "GONE":
            return [b for b in series if b[0] < session][-n:]       # stopped trading before the session
        return series[-n:]

    def get_bars_before(ticker, tf, n, to_key):
        return [b for b in get_bars(ticker, tf, 100000) if b[0] <= int(to_key)][-n:]

    real_fmt = bars_fetch._fmt_sqlite_bars
    monkeypatch.setattr(bars_sqlite, "get_bars", get_bars)
    monkeypatch.setattr(bars_sqlite, "get_bars_before", get_bars_before)
    # the served series without the serve-time sanitize (no store here): the plain formatter
    monkeypatch.setattr(bars_fetch, "_fmt_sqlite_bars", lambda rows, tf, ticker=None: real_fmt(rows, tf, None))
    monkeypatch.setattr(listing_break, "current_listing", lambda bars: bars)
    rows = asof_scan._build_chunk(session, ["AAA", "GONE"], {"AAA": {"sector": "Tech", "ipo_date": "2020-01-02"}})
    assert set(rows) == {"AAA"}
    r = rows["AAA"]
    assert r["price"] == pytest.approx(series[300][4])           # that day's close, not the newest
    assert r["sector"] == "Tech"
    assert r["ipo_age_days"] > 0
    for k in asof_scan.TODAY_ONLY:
        assert k not in r


def test_a5_community_screens_hide_tokens(tmp_path, monkeypatch):
    monkeypatch.setenv("AUTH_DB_PATH", str(tmp_path / "auth.db"))
    from api.services import auth_db
    importlib.reload(auth_db)
    import api.services.screener.saved_screens as ss
    importlib.reload(ss)
    ss.init()
    with auth_db.get_connection() as c:
        c.execute("CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, display_name TEXT, email TEXT)")
        c.execute("INSERT OR REPLACE INTO users (id, display_name, email) VALUES ('u1', 'Trader Joe', 'joe@example.com')")
        c.commit()
    ss.create("u1", "Shared one", {"filters": []}, is_public=True)
    ss.create("u1", "Private one", {"filters": []}, is_public=False)
    pub = ss.list_public()
    assert [p["name"] for p in pub] == ["Shared one"]
    assert pub[0]["owner_name"] == "Trader Joe"
    assert "share_token" not in pub[0]
    assert "joe@example.com" not in str(pub[0])


def test_a6_archive_round_trip(tmp_path, monkeypatch):
    from api.services.screener import asof_archive as h
    monkeypatch.setenv("SCREENER_HISTORY_DIR", str(tmp_path))
    monkeypatch.setattr(h, "_r2_put", lambda *a, **k: False)
    monkeypatch.setattr(h, "_r2_get", lambda *a, **k: None)
    h._LOADED.clear()
    rows = {"aaa": {"price": 10.5, "market_cap": 2.5e12, "ma_stack": "full-bull", "above_50sma": True, "snapshot_date": "x"},
            "BBB": {"price": 20.25, "ma_stack": None, "above_50sma": False}}
    out = h.publish(20241127, rows, "backfill", upload=False)
    assert out["n"] == 2 and out["uploaded"] is False
    s = h.load(20241127)
    assert s.tickers == ["AAA", "BBB"]
    assert "snapshot_date" not in s.columns
    assert s.value("price", "AAA") == pytest.approx(10.5)
    assert s.value("market_cap", "AAA") == 2.5e12                       # float64 keeps a large magnitude exactly
    assert s.value("market_cap", "BBB") is None
    assert s.value("ma_stack", "AAA") == "full-bull" and s.value("ma_stack", "BBB") is None
    assert s.value("above_50sma", "BBB") == 0.0
    assert h.available_sessions(force=True) == [20241127]


def test_a6b_a_copy_in_memory_gives_way_to_a_newer_one(tmp_path, monkeypatch):
    """The nightly publishes a session at ~03:00 ET and again after the ratings pass: one opened in between must not
    stay in memory with the day before's ratings."""
    from api.services.screener import asof_archive as h
    monkeypatch.setenv("SCREENER_HISTORY_DIR", str(tmp_path))
    store, asked = {}, []
    monkeypatch.setattr(h, "_r2_get", lambda key: asked.append(key) or store.get(key))
    monkeypatch.setattr(h, "_AVAIL", {"at": 0.0, "sessions": [], "at_map": {20241127: 100.0}})
    h._LOADED.clear()
    clock = [1000.0]
    monkeypatch.setattr(h.time, "monotonic", lambda: clock[0])
    key = h.session_key(20241127)
    store[key] = h.encode_session(20241127, {"AAA": {"rs_rank": 80.0}}, "nightly")
    assert h.load(20241127).value("rs_rank", "AAA") == 80.0
    assert h.load(20241127) is h.load(20241127) and len(asked) == 1      # held, not read again
    later = h.time.time() + 1000
    h._AVAIL["at_map"][20241127] = later
    # the newer copy cannot be read yet: the one we have still answers, says it is not the newest, and is not
    # asked for again at every read
    good, store[key] = h.encode_session(20241127, {"AAA": {"rs_rank": 95.0}}, "nightly"), None
    got = h.load(20241127)
    assert got.value("rs_rank", "AAA") == 80.0 and got.copy_of == 0.0
    h.load(20241127)
    assert len(asked) == 2
    store[key] = good
    clock[0] += h._NEWER_RETRY_S
    got = h.load(20241127)
    assert got.value("rs_rank", "AAA") == 95.0 and got.copy_of == later
    h._LOADED.clear()


def _fake_archive(monkeypatch, sessions):
    from api.services.screener import asof_archive as h
    loaded = {d: h.Session(h.encode_session(d, rows, "backfill")) for d, rows in sessions.items()}
    monkeypatch.setattr(h, "available_sessions", lambda force=False: sorted(loaded))
    monkeypatch.setattr(h, "load", lambda d: loaded.get(int(d)))


_CAL = [20241126, 20241127, 20241129, 20241202, 20241203, 20241204, 20241205, 20241206]
# the bars store on ONE (today's) split basis: AAA split 2-for-1 after the scan day, so the archive's as-traded
# close (10) is not what returns divide; the store's adjusted closes are. The screened close (Nov 27) and the entry
# close (Nov 29, the next session: Thanksgiving is skipped) DIFFER, so a return measured from the wrong one shows.
_STORE = {("AAA", 20241127): 5.0, ("AAA", 20241129): 5.5, ("AAA", 20241205): 9.0, ("AAA", 20241206): 6.6,
          ("AAA", 20261127): 8.25}


def _fake_run(monkeypatch, calls=None):
    _fake_archive(monkeypatch, {
        20241127: {"AAA": {"price": 10.0, "adr_pct": 5.0, "chg_pct_1d": 1.0}, "BBB": {"price": 50.0, "adr_pct": 2.0}},
        20241205: {"AAA": {"price": 12.0}, "BBB": {"price": 49.0}},
    })
    monkeypatch.setattr(asof_scan, "resolve_session", lambda req: max(d for d in _CAL if d <= req))
    monkeypatch.setattr(asof_scan, "latest_session", lambda: 20261127)

    def cal_after(s, n):
        if calls is not None:
            calls.append(s)
        return [d for d in _CAL if d > s][:n]
    monkeypatch.setattr(asof_scan, "_calendar_after", cal_after)
    monkeypatch.setattr(asof_scan, "_today_statics", lambda: {"AAA": {"sector": "Tech", "company": "Aaa Inc"}, "BBB": {"sector": "Energy"}})
    monkeypatch.setattr(asof_scan, "_closes", lambda tickers, sessions: {k: v for k, v in _STORE.items() if k[0] in tickers and k[1] in sessions})


_SPEC = {"filters": [{"key": "adr_pct", "op": "gte", "min": 4}, {"key": "sector", "op": "in", "values": ["Tech"]}]}


def test_a7_a_past_day_is_a_read(monkeypatch):
    _fake_run(monkeypatch)
    r = asof_scan.run(_SPEC, "2024-11-28")
    assert r["session"] == "2024-11-27" and r["market_closed"] is True
    assert r["total"] == 1
    row = r["rows"][0]
    # owner 12-03: the table shows the CHART's price (AAA split 2-for-1 later: traded 10, charted 5); the filter read
    # the traded one
    assert row["ticker"] == "AAA" and row["close_then"] == 5.0 and row["company"] == "Aaa Inc"
    assert row["price"] == pytest.approx(5.0)
    assert row["fwd_1w"] == pytest.approx(20.0)                         # 5 sessions after the Nov 29 entry = Dec 6
    assert row["fwd_1m"] is None                                         # that session has not happened in the fake calendar
    assert row["since_pct"] == pytest.approx(50.0)                       # from the entry close, 5.5 -> 8.25
    refused = asof_scan.run({"filters": [{"key": "pe_fwd", "op": "lte", "max": 20}]}, "2024-11-27")["refused"]
    assert [x["key"] for x in refused] == ["pe_fwd"]
    with pytest.raises(ValueError):
        asof_scan.run({"filters": []}, "2024-11-26")                    # before the archive starts


def test_a10_entry_is_the_next_session_never_the_screened_one(monkeypatch):
    """⛔ T's rows are published ~03:00 on T+1, so a signal from them enters at T+1's close. A run that returned to
    T's close (the 2026-12-02 look-ahead) reads 80% at one week and 65% since: this rail names that by value."""
    calls = []
    _fake_run(monkeypatch, calls)
    r = asof_scan.run(_SPEC, "2024-11-27")
    assert r["session"] == "2024-11-27" and r["entry"] == "2024-11-29" and r["entry_rule"] == "next_session_close"
    assert calls == [20241129]                                           # horizons are counted from the entry, never from T
    row = r["rows"][0]
    assert row["entry_session"] == "2024-11-29" and row["entry_session"] != r["session"]
    assert row["entry_move_pct"] == pytest.approx(10.0)                  # screened close 5.0 -> entry close 5.5
    assert row["fwd_1w"] == pytest.approx(20.0) and row["fwd_1w"] != pytest.approx(80.0)
    assert row["since_pct"] == pytest.approx(50.0) and row["since_pct"] != pytest.approx(65.0)


def test_a11_the_entry_skips_weekends_and_holidays():
    """The exchange calendar (`screener_series.next_session`): a holiday, a weekend, a holiday-weekend, a plain day."""
    assert asof_scan.entry_session(20241127) == 20241129                 # Wed before Thanksgiving -> Fri
    assert asof_scan.entry_session(20241129) == 20241202                 # Fri -> Mon
    assert asof_scan.entry_session(20240703) == 20240705                 # Jul 3 -> Jul 5 (Independence Day)
    assert asof_scan.entry_session(20241126) == 20241127                 # Tue -> Wed
    for s in (20241127, 20241129, 20240703, 20241126):
        assert asof_scan.entry_session(s) > s                            # never the screened day itself


def test_a12_the_receipt_says_when_the_data_was_public_and_when_it_entered(monkeypatch):
    _fake_run(monkeypatch)
    r = asof_scan.run(_SPEC, "2024-11-28")
    assert r["notes"][0] == ("Screened on 2024-11-27's data (published the next morning), entered at 2024-11-29's "
                             "close; every later return is measured from that entry.")
    # today's classification stays disclosed, and the widget shows the server's own sentence word for word
    assert asof_scan.STATICS_NOTE in r["notes"]
    import pathlib
    jsx = (pathlib.Path(__file__).resolve().parents[1] / "app/src/pages/charts/widgets/HistoryScanResults.jsx").read_text(encoding="utf-8")
    assert f'const STATICS_NOTE = "{asof_scan.STATICS_NOTE}"' in jsx
    assert f"const ENTRY_RULE = '{asof_scan.ENTRY_RULE}'" in jsx
    # every STATIC column the note covers is named in it (a new today-sourced column must be disclosed too)
    named = {"sector": "Sector", "industry": "industry", "theme": "theme", "company": "company name",
             "security_type": "type", "is_etf": "type", "is_leveraged": "type", "exchange": "exchange",
             "country": "country", "ipo_date": "IPO date"}
    # optionable / shortable (owner 12-03) are disclosed by their own sentence, added whenever a scan reads them (a15)
    flags = {"optionable": "Optionable", "shortable": "shortable"}
    assert set(named) | set(flags) == set(asof_scan.STATIC_COLUMNS)
    for col, word in named.items():
        assert word in asof_scan.STATICS_NOTE, col
    for col, word in flags.items():
        assert word in asof_scan.OPTIONS_NOTE, col


@pytest.fixture
def former(monkeypatch):
    """Sets which tickers companies had before (`asof_traded.former`) for one test."""
    from api.services.screener import asof_traded

    def put(tickers):
        monkeypatch.setattr(asof_traded, "former", lambda: tickers)
        asof_scan._renamed.cache_clear()
    yield put
    asof_scan._renamed.cache_clear()


def _a_day(rows, source="backfill", day=20241127):
    from api.services.screener import asof_archive as h
    return h.Session(h.encode_session(day, rows, source, 4))


_ROW = {"price": 10.0, "chg_pct_1d": 1.0, "dollar_vol_1d": 1_000_000.0, "rs_rank": 80.0, "adr_pct": 5.0}


def test_a13_a_company_that_changed_its_ticker_is_listed_once(monkeypatch, former):
    """BN and BAM, TT and IR: 19 companies a day stood in a past day's list twice, under today's ticker and under the old one."""
    from api.services.screener import asof_archive as h
    _fake_run(monkeypatch)
    former({"BN": [["BAM", 20060103, 20241209]]})
    day = _a_day({"BN": _ROW, "BAM": {**_ROW, "price": 10.04}, "ZZZ": _ROW})
    monkeypatch.setattr(h, "load", lambda d: day)
    monkeypatch.setattr(asof_scan, "_closes", lambda tickers, sessions: {(t, d): 10.0 for t in tickers for d in sessions if t != "BAM"})
    spec = {"filters": [{"key": "adr_pct", "op": "gte", "min": 4}]}
    got = asof_scan.run(spec, "2024-11-28")
    assert [r["ticker"] for r in got["rows"]] == ["BN", "ZZZ"] and got["total"] == 2 and got["universe"] == 2
    assert asof_scan.passing_on(spec, 20241127, {}, [20241127]) == ["BN", "ZZZ"]
    assert any("listed once, normally under its current one" in n for n in got["notes"])
    # where only the old ticker has that day on its chart its row says what came next: the scan and its count go by that
    monkeypatch.setattr(asof_scan, "_closes", lambda tickers, sessions: {(t, d): 10.0 for t in tickers for d in sessions if t != "BN"})
    day.stocks = None
    got = asof_scan.run(spec, "2024-11-28")
    assert [r["ticker"] for r in got["rows"]] == ["BAM", "ZZZ"] and got["universe"] == 2
    # the old ticker alone: nothing else shows the company that day, so it stays
    monkeypatch.setattr(h, "load", lambda d: _a_day({"BAM": _ROW, "ZZZ": _ROW}))
    assert asof_scan.run(spec, "2024-11-28")["universe"] == 2


def test_a13b_two_share_classes_and_two_companies_both_stay(former):
    """GOOGL was GOOG until 2014-04-02, and GOOG is the other share class since: both stood at one price on 3,978 days. RRX was RBC
    until 2021 when today's RBC was ROLL."""
    former({"GOOGL": [["GOOG", 20060103, 20140402]], "RRX": [["RBC", 20060103, 20210930]], "RBC": [["ROLL", 20060103, 20220930]]})
    other = {**_ROW, "dollar_vol_1d": 650_000.0}
    rows = {"GOOG": other, "GOOGL": _ROW, "RBC": other, "RRX": _ROW}
    assert asof_scan.stocks(_a_day(rows, day=20140402)) == ["GOOGL", "RBC", "RRX"]
    assert asof_scan.stocks(_a_day(rows, day=20140403)) == ["GOOG", "GOOGL", "RBC", "RRX"]
    # the row under the old ticker shows something else that day: whatever it is, it is not hidden
    for price in (10.2, None):
        assert asof_scan.stocks(_a_day({"GOOGL": _ROW, "GOOG": {**_ROW, "price": price}}, day=20140402)) == ["GOOG", "GOOGL"]


@pytest.mark.parametrize("apart", [{}, {"price": 10.01}, {"chg_pct_1d": 1.04}, {"dollar_vol_1d": 940_000.0}, {"dollar_vol_1d": None}, {"chg_pct_1d": None}])
def test_a13f_the_same_trades_under_both_tickers_are_one_stock(former, apart):
    """After the change the old ticker goes on with the new one's trades for some weeks (VBNK and VRSA, November to December 2026), and
    before it both may hold the whole history (PSKY and SKYD back to 2006, when the company was CBS)."""
    former({"SKYD": [["CBS", 20060103, 20191204], ["PSKY", 20250807, 20261005]]})
    for day in (20120615, 20261012):
        both = _a_day({"PSKY": {**_ROW, "price": 10.001, "chg_pct_1d": 1.01, "dollar_vol_1d": 1_030_000.0, **apart}, "SKYD": _ROW}, day=day)
        assert asof_scan.stocks(both) == (["PSKY", "SKYD"] if apart else ["SKYD"]), day


def test_a13c_of_two_tickers_that_name_each_other_the_one_used_last_stays(former):
    """BBBY became NXH in August 2026 and kept getting NXH's prices until December: each has the other among its former tickers.
    Before both there was OSTK."""
    former({"BBBY": [["OSTK", 20060103, 20231103], ["NXH", 20260817, 20261230]],
            "NXH": [["OSTK", 20060103, 20231103], ["BBBY", 20250829, 20260814]]})
    assert asof_scan._renamed() == (("BBBY", "OSTK"), ("NXH", "BBBY"), ("NXH", "OSTK"))
    for day in (20120615, 20260105, 20261116):
        assert asof_scan.stocks(_a_day({"BBBY": _ROW, "NXH": _ROW}, day=day)) == ["NXH"], day
    assert asof_scan.stocks(_a_day({"BBBY": _ROW, "NXH": _ROW, "OSTK": _ROW}, day=20120615)) == ["NXH"]


def test_a13d_the_row_that_knows_more_stays(former):
    """A ticker in its first weeks: OMSW had no rank on 2026-12-31, OMH beside it had 12. And where the new ticker's chart
    begins at the change (AMBX, 2026-12-29), only the old one's row can be opened on a chart and followed to the days after."""
    former({"OMSW": [["OMH", 20230420, 20261230]]})
    fresh = {k: v for k, v in _ROW.items() if k != "rs_rank"}
    assert asof_scan.stocks(_a_day({"OMSW": fresh, "OMH": _ROW}, "nightly")) == ["OMH"]
    assert asof_scan.stocks(_a_day({"OMSW": fresh, "OMH": fresh}, "nightly")) == ["OMSW"]
    asked = []

    def closes(*on):
        return lambda tickers, sessions: asked.append((tickers, sessions)) or {(t, sessions[0]): 10.0 for t in on}
    day = {"OMSW": _ROW, "OMH": _ROW, "ZZZ": _ROW}
    assert asof_scan.stocks(_a_day(day), closes("OMH")) == ["OMH", "ZZZ"]
    assert asof_scan.stocks(_a_day(day), closes("OMH", "OMSW")) == ["OMSW", "ZZZ"]
    assert asof_scan.stocks(_a_day(day), closes()) == ["OMSW", "ZZZ"]
    assert asked == [(["OMH", "OMSW"], [20241127])] * 3
    # the chart before the rank, which most old rows have
    assert asof_scan.stocks(_a_day({"OMSW": _ROW, "OMH": fresh}), closes("OMH")) == ["OMH"]
    assert asof_scan.stocks(_a_day({"OMSW": fresh, "OMH": _ROW}), closes("OMSW")) == ["OMSW"]
    # one copy of a day answers many scans, with and without a bars store
    one = _a_day(day)
    assert asof_scan.stocks(one) == ["OMSW", "ZZZ"] and asof_scan.stocks(one, closes("OMH")) == ["OMH", "ZZZ"]
    asked.clear()
    assert asof_scan.stocks(one, closes("OMH")) == ["OMH", "ZZZ"] and asof_scan.stocks(one) == ["OMSW", "ZZZ"] and not asked
    assert asof_scan.stocks(_a_day({"OMH": _ROW, "ZZZ": _ROW}), closes("ZZZ")) == ["OMH", "ZZZ"] and not asked      # nobody twice: nothing to ask
    # of three tickers of one company one stays too
    former({"SKYD": [["VIAC", 20191205, 20220216], ["PSKY", 20250807, 20261005]]})
    assert asof_scan.stocks(_a_day({"PSKY": _ROW, "SKYD": _ROW, "VIAC": _ROW}, day=20200615), closes("PSKY")) == ["PSKY"]


def test_a13e_the_list_of_former_tickers_never_hides_a_company_altogether():
    """Followed from any ticker to the one that stays, the pairs end: with a ring of them every row of a company would go."""
    asof_scan._renamed.cache_clear()
    pairs = asof_scan._renamed()
    assert {("BNY", "BK"), ("NXH", "BBBY"), ("TT", "IR"), ("WM", "WMI")} <= set(pairs) and ("BBBY", "NXH") not in pairs
    left = set(pairs)
    while left:
        stay = {t for t, _ in left} - {old for _, old in left}
        assert stay, sorted(left)[:6]                                   # a ring: each of these is another one's old ticker
        left = {(t, old) for t, old in left if t not in stay}
    other = {**_ROW, "dollar_vol_1d": 650_000.0}                        # as the list has them: 2012 and 2026
    rows = {"GOOGL": _ROW, "GOOG": other, "MSML": _ROW, "ISCB": other, "AIVI": _ROW, "DOO": other, "SKYD": _ROW, "PSKY": _ROW, "MTCH": _ROW, "PPLI": _ROW}
    assert asof_scan.stocks(_a_day(rows, day=20120615)) == ["AIVI", "GOOGL", "ISCB", "MSML", "MTCH", "PPLI", "SKYD"]
    assert asof_scan.stocks(_a_day(rows, day=20220614)) == ["AIVI", "DOO", "GOOG", "GOOGL", "MSML", "MTCH", "PPLI", "SKYD"]
    asof_scan._renamed.cache_clear()


def test_a12b_a_rebuilt_day_says_which_stocks_it_holds(monkeypatch):
    """3,600 of today's 10,900: "27 of 3,576 stocks matched" was all a member read, and SpaceX was on no day before December.
    From version 4 of the rebuild on (12-29) a day holds every name, and says nothing."""
    from api.services.screener import asof_archive as h
    _fake_run(monkeypatch)
    old = asof_scan.run(_SPEC, "2024-11-28")
    assert old["covers"] == asof_scan.COVERS_NOTE and old["covers"] in old["notes"]
    monkeypatch.setattr(asof_scan, "resolve_session", lambda req: req)
    rows = {"AAA": {"price": 10.0, "adr_pct": 5.0}}
    for day, source, version, said in ((20260331, "backfill", 0, asof_scan.COVERS_NOTE), (20260331, "backfill", 4, None),
                                       (20260401, "backfill", 3, f"{asof_scan.COVERS_NOTE} {asof_scan.COVERS_NEW}"), (20260401, "backfill", 4, None),
                                       (20261208, "nightly", 0, None)):
        sess = h.Session(h.encode_session(day, rows, source, version))
        monkeypatch.setattr(h, "available_sessions", lambda force=False: [day])
        monkeypatch.setattr(h, "load", lambda d: sess)
        monkeypatch.setattr(asof_scan, "latest_session", lambda: 20261228)
        got = asof_scan.run(_SPEC, f"{day // 10000}-{day // 100 % 100:02d}-{day % 100:02d}")
        assert got.get("covers") == said and [n for n in got["notes"] if n.startswith("This day was rebuilt")] == ([said] if said else [])


def test_a8_point_in_time_fundamentals_and_rs_changes():
    from api.services.screener import asof_backfill as b
    from api.services.fundamentals_pit import asof
    import datetime as dt
    day = dt.date(2024, 11, 27)
    before = asof.close_utc(day).timestamp() - 86400 * 30
    after = asof.close_utc(day).timestamp() + 3600                      # filed after that close: not yet public
    m = {"eps_growth_yoy_q": [[before, 40.0, "2024-09-30", "x"], [after, 99.0, "2024-12-31", "x"]],
         "shares_outstanding": [[before, 1_000_000.0, "2024-09-30", "x"]],
         "eps_diluted_ttm": [[before, 2.0, "2024-09-30", "x"]],
         "revenue_ttm": [[before, 5_000_000.0, "2024-09-30", "x"]]}
    out = b.fund_columns(m, 50.0, 20241127)
    assert out["eps_growth"] == 40.0
    assert out["market_cap"] == pytest.approx(50_000_000.0)
    assert out["pe_ttm"] == pytest.approx(25.0)
    assert out["ps"] == pytest.approx(10.0)
    cal = list(range(1, 30))
    ratings = {s: {"AAA": {"bars": 260, "ibd": 50 + s}} for s in cal}
    rs = b.rs_columns_for("AAA", 25, ratings, cal, rank_from_ibd=True)
    assert rs["rs_rating_ibd"] == 75 and rs["rs_rating_chg_5"] == 5 and rs["rs_rating_chg_20"] == 20 and rs["rs_rank"] == 75


def test_a9b_split_ratios_are_read_the_way_the_store_writes_them(monkeypatch):
    """12-03: the fixture above once used 0.1 / 0.25 (the price step), the code agreed with it, and every
    archived level before a split came out x1/factor^2. Tie split_factor to the WRITER instead: FMP's
    numerator/denominator as bars_sanitize stores it, for a forward and a reverse split."""
    from api.services import bars_sanitize as san
    from api.services import earnings_estimates
    from api.services.screener import asof_backfill as b
    answers = {"/stable/profile": [{"ipoDate": "1999-01-22"}],
               "/stable/splits": [{"date": "2024-06-10", "numerator": 10, "denominator": 1},     # 10-for-1
                                  {"date": "2023-01-05", "numerator": 1, "denominator": 3}]}     # 1-for-3 reverse
    monkeypatch.setattr(earnings_estimates, "_fmp_get", lambda path, params=None: answers[path])
    splits = san._fetch_meta("AAA")["splits"]
    # before the 10-for-1 a share traded at 10x today's adjusted price
    assert b.split_factor(splits, 20240607) == pytest.approx(10.0)
    # before both: x10 for the forward split, x1/3 for the reverse (the price TRIPLED at a 1-for-3)
    assert b.split_factor(splits, 20220101) == pytest.approx(10.0 / 3.0)


def test_a9_levels_are_as_traded_that_day():
    from api.services.screener import asof_backfill as b
    # the store's own convention (new shares per old): 10-for-1 = 10.0, then a 4-for-1 earlier = 4.0
    splits = [("2024-06-10", 10.0), ("2021-07-20", 4.0)]
    assert b.split_factor(splits, 20240607) == pytest.approx(10.0)     # before the 10-for-1 only
    assert b.split_factor(splits, 20210101) == pytest.approx(40.0)     # before both
    assert b.split_factor(splits, 20241127) == pytest.approx(1.0)
    assert b.split_factor(None, 20240607) is None                       # unknown list: left on today's basis
    row = {"price": 120.0, "avg_volume_30d": 400_000_000.0, "dollar_vol_30d": 4.8e10, "adr_pct": 3.0}
    b.as_traded(row, b.split_factor(splits, 20240607))
    assert row["price"] == pytest.approx(1200.0)
    assert row["avg_volume_30d"] == pytest.approx(40_000_000.0)
    assert row["dollar_vol_30d"] == 4.8e10 and row["adr_pct"] == 3.0  # price × shares and percents unchanged


def test_a9c_every_dollar_level_in_a_row_is_converted():
    """12-03 audit: a dollar level left on today's basis while `price` is as traded breaks every comparison between
    them after a split. The candle context's avg_body / avg_range were missed; this names every one."""
    from api.services.screener import asof_backfill as b
    for col in ("price", "prev_day_open", "prev_day_high", "prev_day_low", "prev_day_close", "base_pivot_px",
                "live_base_close_1w", "live_base_close_1m", "live_base_close_3m", "live_base_close_6m",
                "live_base_close_1y", "avg_body", "avg_range",
                "live_base_prev_open", "live_base_prev_high", "live_base_prev_low",
                "eps_ttm", "book_value_ps", "cash_ps", "revenue_ps", "fcf_ps"):
        assert col in b.PRICE_LEVEL_COLUMNS, col
    for col in ("avg_volume_10d", "avg_volume_30d", "avg_volume_50d", "min_volume_3d_prior",
                "live_base_min_volume_3d", "shares_outstanding"):
        assert col in b.SHARE_COUNT_COLUMNS, col


def test_a10_a_past_day_uses_the_charts_own_daily_series(monkeypatch):
    """Owner 12-03: a 2008 RS New Highs scan listed HCC and GOLD, and their replayed charts were empty there --
    in 2008 those symbols were HCC Insurance and Randgold. The backfill now reads the series the CHART is served
    (bars_fetch._fmt_sqlite_bars with the ticker: listing cutoff, a renamed company's history), so a past day has a
    row only where the chart has that day's bar."""
    from api.services import bars_fetch, bars_sqlite
    from api.services.screener import asof_scan as S
    old = [(20080101 + i, 50.0, 50.0, 50.0, 50.0, 1e6) for i in range(5)]           # the earlier company
    new = [(20170413 + i, 10.0, 10.0, 10.0, 10.0, 1e6) for i in range(5)]           # today's company
    monkeypatch.setattr(bars_sqlite, "get_bars", lambda t, tf, n: old + new)
    seen = []

    def served(rows, tf, ticker=None):
        seen.append((tf, ticker))                       # the ticker is passed: the serve-time sanitize runs
        keep = [r for r in rows if r[0] >= 20170413]    # the chart's listing cutoff (sanitize_daily_bars)
        return [{"t": f"{str(r[0])[:4]}-{str(r[0])[4:6]}-{str(r[0])[6:]}", "o": r[1], "h": r[2], "l": r[3],
                 "c": r[4], "v": r[5]} for r in keep]
    monkeypatch.setattr(bars_fetch, "_fmt_sqlite_bars", served)
    assert S._bars_upto("HCC", 20080104) == []          # 2008: not this company, no row
    got = S._bars_upto("HCC", 20170415)
    assert [b["t"] for b in got] == [20170413, 20170414, 20170415] and got[0]["c"] == 10.0
    assert seen[0] == ("D", "HCC")



# ── owner 12-03: the prebuilt scans that never ran on a past day ──────────────────────────────────────────────────

_VOL_GROUP = {"any": [{"key": "rvol_live", "op": "gte", "min": 1.5},
                      {"all": [{"none": [{"key": "rvol_live", "op": "gte", "min": 0}]},
                               {"key": "vol_ratio", "op": "gte", "min": 1.5}]}]}


def test_a13_a_typed_group_runs_and_a_live_only_column_is_blank_as_after_the_close(monkeypatch):
    """52-Week Breakout on Volume: "live volume when there is any, last session's otherwise". On a past day the live
    column is blank (as after the close), so the group reads that day's full-session vol_ratio."""
    monkeypatch.setenv("SCREENER_LOGIC_ENABLED", "1")
    spec = {"filters": [{"key": "new_52w_high", "op": "eq", "value": 1}], "logic": _VOL_GROUP,
            "sort": {"key": "vol_ratio", "dir": "desc"}}
    cols = {"new_52w_high", "vol_ratio"}
    assert asof_scan.refusals(spec, cols) == []
    rows = {"AAA": {"new_52w_high": 1, "vol_ratio": 2.0}, "BBB": {"new_52w_high": 1, "vol_ratio": 1.2},
            "CCC": {"new_52w_high": 0, "vol_ratio": 3.0}, "DDD": {"new_52w_high": 1, "vol_ratio": 1.6}}
    assert asof_scan.evaluate(spec, rows) == ["AAA", "DDD"]
    # CONTROL: a plain criterion on the live-only column alone is still refused (it would only ever be blank)
    got = asof_scan.refusals({"filters": [{"key": "rvol_live", "op": "gte", "min": 2}]}, cols)
    assert [r["key"] for r in got] == ["rvol_live"]
    # a leaf the session lacks inside a group is refused by name
    bad = {"filters": [], "logic": {"any": [{"key": "pe_fwd", "op": "lte", "max": 20}]}}
    assert [r["key"] for r in asof_scan.refusals(bad, cols)] == ["pe_fwd"]


def test_a13b_typed_groups_stay_refused_while_the_grammar_is_off(monkeypatch):
    monkeypatch.setenv("SCREENER_LOGIC_ENABLED", "0")
    got = asof_scan.refusals({"filters": [], "logic": _VOL_GROUP}, {"vol_ratio"})
    assert [r["key"] for r in got] == ["logic"]


def test_a14_a_ranked_scan_takes_the_top_n_by_the_screeners_own_percentile():
    """UCT 50 = the top 50 by uct_composite: the screener's weighted percentile over that day's rows."""
    spec = {"filters": [], "rank": {"criteria": [{"key": "uct_composite"}], "top_n": 2}}
    assert asof_scan.refusals(spec, {"uct_composite"}) == []
    rows = {"AAA": {"uct_composite": 50}, "BBB": {"uct_composite": 90}, "CCC": {"uct_composite": None},
            "DDD": {"uct_composite": 70}}
    assert asof_scan.evaluate(spec, rows) == ["BBB", "DDD"]          # a row without the criterion is not ranked


def test_a14_a_ranked_scan_a_member_sorted_is_the_same_stocks_that_day():
    spec = {"filters": [], "rank": {"criteria": [{"key": "uct_composite"}], "top_n": 3}, "sort": {"key": "price", "dir": "asc"}}
    rows = {"AAA": {"uct_composite": 50, "price": 1}, "BBB": {"uct_composite": 90, "price": 7}, "CCC": {"uct_composite": 60, "price": None},
            "DDD": {"uct_composite": 70, "price": 3}}
    assert asof_scan.evaluate(spec, rows) == ["BBB", "DDD", "CCC"]                                              # left over: the ranking orders it
    assert asof_scan.evaluate({**spec, "sort": {**spec["sort"], "in_rank": True}}, rows) == ["DDD", "BBB", "CCC"]      # AAA is the cheapest and no part of it


def test_a15_optionable_is_todays_flag_and_says_so(monkeypatch):
    """Earnings Momentum never ran on a past day (Optionable had no history): it is today's flag, like the sector."""
    _fake_run(monkeypatch)
    monkeypatch.setattr(asof_scan, "_today_statics",
                        lambda: {"AAA": {"sector": "Tech", "optionable": 1}, "BBB": {"sector": "Energy", "optionable": 0}})
    r = asof_scan.run({"filters": [{"key": "adr_pct", "op": "gte", "min": 1},
                                   {"key": "optionable", "op": "eq", "value": 1}]}, "2024-11-27")
    assert not r.get("refused") and [x["ticker"] for x in r["rows"]] == ["AAA"]
    assert asof_scan.OPTIONS_NOTE in r["notes"]
