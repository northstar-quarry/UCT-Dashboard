"""A past day's money for companies that file in another currency, or count another share than the one listed here
(screener/asof_money.py, 2026-12-29).

  M1 another currency: price ratios and per-share figures are blank on a rebuilt day, everything else stays
  M2 a receipt valued at its home shares: that day's price times today's count, and what needs the count is blank
  M3 a share count misfiled a thousand times too high is put right; a company that bought most of itself back is left alone
  M4 a later reverse split is no wrong count (the chart's price says so), and without the chart's prices nothing is recounted
  M5 a night's own rows: only the dollar signs were wrong, and a session that holds the currency is right as it is
  M6 today's row gives the facts; they answer for no column, and only a scan that reads money asks for them
  M7 the scan, the day's count and the table say the same
  M8 a market value well under the price times the filing's count goes onto the filing's, and the price ratios with it
  M9 a split the filing's side does not know puts its per-share figures on the share of the price; one that explains the filing's
     count, or is in it twice, changes nothing; without the declared list nothing is judged
  M10 a day without a market value: the price times today's count, on a recent day or for a company large today
  M11 receipts counted in part, SanDisk's split, a count filed in thousands
  M12 the declared splits come from the ratings job's table in one step
  M13 a night that was lost and rebuilt goes by the money of the night after it
  M14 a company that has since made one share of many was not worth what nobody traded
  M15 in its first months on the exchange a company's size is that day's price times today's count
  M17 a day no number of shares is known for goes by the nearest ones before and after it, on the chart's shares
  M18 a slip in a filing is no figure of the company's: a count of one share, a profit per share or a dividend in another unit, a
      rounded zero; what a stock in distress or one that has merged its shares since truly had stays
  M20 where the dataset and the filings are wrong for years, a large company goes by what its own reports said of the time
  M23 from the day a merger closed to the filing that says it, a company has the shares it issued for it
  M24 a shell company's size is the public's shares and its founders'
"""
import datetime
import json
import math
import sqlite3

import pytest

from api.services.screener import asof_archive, asof_money, asof_scan, match_days, snapshot_db

DAY = 20241127
B = 1e9

#: the companies as the Screener's row has them today
TODAY = {
    "TSM": {"reporting_currency": "TWD", "security_type": "ADR", "price": 350.0, "market_cap": 350.0 * 5.186 * B},
    "TM": {"reporting_currency": "JPY", "security_type": "ADR", "price": 220.0, "market_cap": 220.0 * 1.18 * B},
    "DEO": {"reporting_currency": "USD", "security_type": "ADR", "price": 98.0, "market_cap": 98.0 * 0.556 * B},
    "CGC": {"reporting_currency": "CAD", "security_type": "Stock", "price": 10.0, "market_cap": 1 * B},
    "AAPL": {"reporting_currency": "USD", "security_type": "Stock", "price": 340.0, "market_cap": 340.0 * 14.5 * B},
    "GRMN": {"reporting_currency": "USD", "security_type": "Stock", "price": 280.0, "market_cap": 280.0 * 0.193 * B},
    "AGO": {"reporting_currency": "USD", "security_type": "Stock", "price": 90.0, "market_cap": 90.0 * 0.045 * B},
    "RSP": {"reporting_currency": "USD", "security_type": "ADR", "price": 20.0, "market_cap": 20.0 * 0.05 * B},
    "NEW": {"security_type": "Stock", "price": 5.0},
}


def filed(price, shares, eps, sales, value=None, **more):
    """A row as the backfill writes it: `shares` as the filing counts them, `eps` and `sales` in the filing's currency."""
    cap = value or price * shares
    return {"price": price, "market_cap": cap, "shares_outstanding": shares, "eps_ttm": eps, "pe_ttm": price / eps,
            "earnings_yield": eps / price * 100, "dividend_yield": 1.5, "ps": cap / sales, "pb": 2.0, "p_fcf": 20.0, "p_ocf": 15.0,
            "fcf_yield": 5.0, "book_value_ps": 9.0, "cash_ps": 3.0, "revenue_ps": sales / shares, "fcf_ps": 2.0,
            "gross_margin": 40.0, "eps_growth": 12.0, **more}


REBUILT = {
    "TSM": filed(180.0, 5.186 * B, 190.0, 2700 * B),                        # T$190 a receipt: 0.95 times earnings
    "TM": filed(171.0, 13.0 * B, 380.0, 46000 * B),                         # ten home shares to a receipt: $2.2 trillion
    "DEO": filed(120.0, 2.22 * B, 1.7, 20 * B),                             # files in dollars, four shares to a receipt
    "CGC": filed(5.0, 0.1 * B, 0.5, 0.3 * B),
    "AAPL": filed(235.0, 15.1 * B, 6.1, 391 * B),
    "GRMN": filed(210.0, 192.0 * B, 7.3, 6 * B),                            # 192 million shares, filed as 192 billion
    "AGO": filed(93.0, 0.19 * B, 7.0, 1 * B),                               # 190 million then, 45 million now: bought back
    "RSP": filed(2.0, 0.5 * B, 0.2, 1 * B),                                 # one share for ten since: the chart says $20
    "NEW": filed(4.0, 0.2 * B, 0.1, 1 * B),
}
CHART = {t: r["price"] for t, r in REBUILT.items()} | {"RSP": 20.0, "AAPL": 235.0}


def closes(tickers, sessions):
    return {(t, s): CHART[t] for t in tickers for s in sessions if t in CHART}


def session(rows, source="backfill"):
    return asof_archive.Session(asof_archive.encode_session(DAY, rows, source))


STATICS = {t: asof_money.facts(r) for t, r in TODAY.items()}
EVERY = {c for r in REBUILT.values() for c in r}


def read(rows=None, source="backfill", need=EVERY, with_closes=closes, statics=None):
    sess = session(rows or REBUILT, source)
    out = {t: {c: sess.value(c, t) for c in need if c in sess.columns} for t in sess.tickers}
    asof_money.settle(set(need), DAY, sess, STATICS if statics is None else statics, out, with_closes)
    return out


def blanks(row):
    return {c for c, v in row.items() if v is None}


#: ⛔ Not the dividend yield: dollars paid on the listed share over its price (`asof_dividends`), whatever the company reports in and counts.
PRICED = {"eps_ttm", "pe_ttm", "earnings_yield", "ps", "pb", "p_fcf", "p_ocf", "fcf_yield", "book_value_ps",
          "cash_ps", "revenue_ps", "fcf_ps"}


def test_m1_another_currency_blanks_what_sets_a_filed_figure_against_a_price():
    got = read()
    assert blanks(got["TSM"]) == PRICED == blanks(got["CGC"])
    assert got["TSM"]["market_cap"] == pytest.approx(180.0 * 5.186 * B)     # a count that is the receipt's own stays
    assert got["TSM"]["gross_margin"] == 40.0 and got["TSM"]["eps_growth"] == 12.0 and got["TSM"]["shares_outstanding"]
    assert not blanks(got["AAPL"]) and got["AAPL"]["pe_ttm"] == pytest.approx(235 / 6.1)
    assert not blanks(got["NEW"])                                           # a stock today's row says nothing of


def test_m2_a_receipt_valued_at_its_home_shares():
    got = read()
    assert REBUILT["TM"]["market_cap"] > 2.2e12
    assert got["TM"]["market_cap"] == pytest.approx(171.0 * 1.18 * B)
    assert blanks(got["TM"]) == PRICED | {"shares_outstanding"}
    # a dollar filer too: its profit is per home share under the price of four
    assert got["DEO"]["market_cap"] == pytest.approx(120.0 * 0.556 * B)
    assert blanks(got["DEO"]) == PRICED | {"shares_outstanding"}
    assert got["DEO"]["gross_margin"] == 40.0


def test_m2_a_receipt_for_two_shares_is_seen_and_buybacks_are_not_taken_for_one():
    for then, recounted in ((1.9, True), (1.6, False)):
        rows = {"DEO": filed(120.0, then * 0.556 * B, 1.7, 20 * B)}
        got = read(rows)["DEO"]
        assert (got["market_cap"] == pytest.approx(120.0 * 0.556 * B)) is recounted
        assert ("ps" in blanks(got)) is recounted


def test_m3_a_misfiled_count_is_put_right_and_a_real_one_is_left():
    got = read()
    assert REBUILT["GRMN"]["market_cap"] > 4e13
    assert got["GRMN"]["market_cap"] == pytest.approx(210.0 * 0.192 * B)     # that day's own count, a thousandth of what was filed
    assert read({"GRMN": filed(210.0, 192_000 * B, 7.3, 6 * B)})["GRMN"]["market_cap"] == pytest.approx(210.0 * 0.192 * B)    # or a millionth
    # the count is wrong, the profit per share is not
    assert blanks(got["GRMN"]) == {"ps", "pb", "p_fcf", "p_ocf", "fcf_yield", "book_value_ps", "cash_ps", "revenue_ps", "fcf_ps",
                                   "shares_outstanding"}
    assert got["GRMN"]["pe_ttm"] == pytest.approx(210 / 7.3)
    assert got["AGO"]["market_cap"] == pytest.approx(93.0 * 0.19 * B) and not blanks(got["AGO"])
    assert read({"AGO": filed(93.0, 48 * 0.045 * B, 7.0, 1 * B)})["AGO"]["market_cap"] == pytest.approx(93.0 * 48 * 0.045 * B)


def test_m3_a_value_that_is_not_the_filings_count_is_left_alone():
    """The market-cap dataset's own values are right; the chart's old price beside them may not be (Cresud in 2012)."""
    rows = {"TM": filed(171.0, 13.0 * B, 380.0, 46000 * B, value=2.6e12), "GRMN": filed(210.0, 192.0 * B, 7.3, 6 * B, value=5e13)}
    got = read(rows)
    assert got["TM"]["market_cap"] == 2.6e12 and got["GRMN"]["market_cap"] == 5e13 and not blanks(got["GRMN"])
    bare = {t: {c: v for c, v in r.items() if c != "shares_outstanding"} for t, r in REBUILT.items()}
    assert read(bare, need=EVERY - {"shares_outstanding"})["TM"]["market_cap"] == REBUILT["TM"]["market_cap"]


def test_m3_a_value_whose_count_was_not_kept_is_checked_all_the_same():
    """Total stood at $66 quadrillion and Honda at four times its size: no count was kept beside either."""
    def without(row):
        return {c: v for c, v in row.items() if c != "shares_outstanding"}
    rows = {"TM": without(REBUILT["TM"]), "DEO": without(filed(120.0, 3.8e5 * B, 1.7, 20 * B)), "AAPL": REBUILT["AAPL"],
            "GRMN": without(REBUILT["GRMN"]), "AGO": without(REBUILT["AGO"]), "TSM": without(REBUILT["TSM"])}
    got = read(rows)
    assert got["TM"]["market_cap"] == pytest.approx(171.0 * 1.18 * B) and got["TM"]["ps"] is None
    assert got["DEO"]["market_cap"] == pytest.approx(120.0 * 0.556 * B)
    assert got["GRMN"]["market_cap"] == pytest.approx(210.0 * 0.192 * B)
    assert got["AGO"]["market_cap"] == pytest.approx(93.0 * 0.19 * B) and got["AGO"]["ps"]      # bought back since: it stands
    assert got["TSM"]["market_cap"] == pytest.approx(180.0 * 5.186 * B)


def test_m3_a_closed_end_fund_a_thousand_times_its_size():
    """Eaton Vance Senior Floating-Rate stood second of all companies in September 2015, Advent Convertible third. Any other fund is
    let be: one of a thousandth of today's shares has truly grown so, one with a size of its own may have it from where it is right."""
    rows = {"EFR": filed(13.64, 36.89 * B, 1.0, 5 * B), "AVK": filed(14.34, 23.58 * B, 1.0, 5 * B), "SHRUNK": filed(20.0, 2.9 * B, 1.0, 5 * B),
            "GREW": filed(20.0, 3e4, 1.0, 5 * B), "OTHER": filed(20.0, 3e7, 1.0, 5 * B, value=2e8)}
    prices = lambda tickers, sessions: {(t, s): rows[t]["price"] for t in tickers for s in sessions}
    today = {t: {"_fund": 1, "_shares": n} for t, n in (("EFR", 29.34e6), ("AVK", 44.15e6), ("SHRUNK", 3e7), ("GREW", 3e7), ("OTHER", 3e7))}
    got = read(rows, with_closes=prices, statics=today)
    assert got["EFR"]["market_cap"] == pytest.approx(13.64 * 36.89e6) and got["EFR"]["pb"] is None and got["EFR"]["pe_ttm"] == pytest.approx(rows["EFR"]["pe_ttm"])
    assert got["AVK"]["market_cap"] == pytest.approx(14.34 * 23.58e6)
    for t in ("SHRUNK", "GREW", "OTHER"):
        assert got[t] == pytest.approx(rows[t])


def test_m4_a_later_split_is_no_wrong_count():
    got = read()
    assert got["RSP"]["market_cap"] == pytest.approx(1 * B) and not blanks(got["RSP"])
    # the runner holds no prices: it cannot tell the two apart, and recounts nothing
    without = read(with_closes=None)
    assert without["TM"]["market_cap"] == REBUILT["TM"]["market_cap"] and blanks(without["TM"]) == PRICED
    assert not blanks(without["DEO"]) and not blanks(without["GRMN"])
    # nor is a stock whose price that day is not on the chart
    assert read(with_closes=lambda t, s: {})["GRMN"]["market_cap"] == REBUILT["GRMN"]["market_cap"]


def test_m4_the_chart_is_asked_for_the_few_that_can_be_wrong():
    asked = []
    read(with_closes=lambda t, s: asked.append((sorted(t), s)) or closes(t, s))
    assert asked == [(["DEO", "GRMN", "RSP", "TM"], [DAY])]


NIGHT = {t: {**r, "enterprise_value": 1e12, "working_capital": 1e9} for t, r in REBUILT.items()}


def test_m5_a_nights_own_rows_had_only_the_dollar_signs_wrong():
    need = EVERY | {"enterprise_value", "working_capital"}
    got = read(NIGHT, "nightly", need)
    wrong = {"eps_ttm", "book_value_ps", "cash_ps", "revenue_ps", "fcf_ps", "enterprise_value", "working_capital"}
    assert blanks(got["TSM"]) == blanks(got["TM"]) == wrong
    assert got["TM"]["market_cap"] == NIGHT["TM"]["market_cap"]              # the night's market value is not a filing's
    assert not blanks(got["DEO"]) and not blanks(got["GRMN"]) and not blanks(got["AAPL"])
    assert asof_money.notes(need, session(NIGHT, "nightly")) == [asof_money.CURRENCY_NOTE]
    assert asof_money.notes({"pe_ttm", "market_cap"}, session(NIGHT, "nightly")) == []
    # since the build that stores the currency they are in dollars
    since = {t: {**r, "reporting_currency": TODAY[t].get("reporting_currency")} for t, r in NIGHT.items()}
    assert not any(blanks(r) for r in read(since, "nightly", need).values())
    assert asof_money.notes(need, session(since, "nightly")) == []


def test_m6_the_facts_of_todays_row():
    assert asof_money.facts(TODAY["TSM"]) == {"_currency": "TWD", "_shares": pytest.approx(5.186 * B), "_receipt": 1, "_large": 1, "_price": TODAY["TSM"]["price"]}
    assert asof_money.facts(TODAY["AAPL"]) == {"_shares": pytest.approx(14.5 * B), "_large": 1, "_price": TODAY["AAPL"]["price"]}
    assert asof_money.facts(TODAY["AGO"]) == {"_shares": pytest.approx(0.045 * B), "_price": TODAY["AGO"]["price"]}
    assert asof_money.facts({**TODAY["AAPL"], "security_type": "ETF"}) == {"_shares": pytest.approx(14.5 * B), "_fund": 1, "_price": TODAY["AAPL"]["price"]}
    assert asof_money.facts({}) == {} == asof_money.facts({"market_cap": 5.0, "price": None})
    assert not set(asof_money.FACTS) & set(snapshot_db.COLUMNS)              # so none can answer for a column
    assert asof_money.MONEY <= set(snapshot_db.COLUMNS) and asof_money.SETTLED in snapshot_db.COLUMNS


def test_m6_they_come_with_todays_classification(tmp_path, monkeypatch):
    path = tmp_path / "s.db"
    with sqlite3.connect(path) as c:
        c.execute("CREATE TABLE screener_rows (ticker, sector, security_type, market_cap, price, reporting_currency)")
        c.execute("INSERT INTO screener_rows VALUES ('TSM','Technology','ADR',700.0,350.0,'TWD'), ('AAPL','Technology','Stock',680.0,340.0,'USD')")
    monkeypatch.setattr(snapshot_db, "get_db_path", lambda: str(path))
    assert asof_scan._today_statics() == {
        "TSM": {"sector": "Technology", "security_type": "ADR", "_currency": "TWD", "_shares": 2.0, "_receipt": 1, "_price": 350.0},
        "AAPL": {"sector": "Technology", "security_type": "Stock", "_shares": 2.0, "_price": 340.0}}
    # a scan that reads no money asks for none of it; one that does hands it on whole
    plain = {"filters": [{"key": "adr_pct", "op": "gte", "min": 4}, {"key": "sector", "op": "in", "values": ["Technology"]}]}
    assert asof_scan.static_columns(plain) == ["sector"]
    assert asof_scan.statics_for(plain) == {"TSM": {"sector": "Technology"}, "AAPL": {"sector": "Technology"}}
    value = {"filters": [{"key": "pe_ttm", "op": "lte", "max": 10}]}
    assert asof_scan.static_columns(value) == ["_currency", "_shares", "_receipt", "_large", "_fund", "_price", "_shell"]
    assert asof_scan.statics_for(value) == {"TSM": {"_currency": "TWD", "_shares": 2.0, "_receipt": 1, "_price": 350.0}, "AAPL": {"_shares": 2.0, "_price": 340.0}}
    # a database from before the column holds what it held
    with sqlite3.connect(path) as c:
        c.execute("ALTER TABLE screener_rows DROP COLUMN reporting_currency")
    assert asof_scan._today_statics()["TSM"] == {"sector": "Technology", "security_type": "ADR", "_shares": 2.0, "_receipt": 1, "_price": 350.0}
    assert list(asof_scan._today_statics(["AAPL", "ZZZ"])) == ["AAPL"] and asof_scan._today_statics({}) == {}


@pytest.fixture
def past(monkeypatch):
    held = {DAY: session(REBUILT)}
    monkeypatch.setattr(asof_archive, "available_sessions", lambda force=False: sorted(held))
    monkeypatch.setattr(asof_archive, "load", held.get)
    monkeypatch.setattr(asof_scan, "resolve_session", lambda req: DAY)
    monkeypatch.setattr(asof_scan, "latest_session", lambda: 20261224)
    monkeypatch.setattr(asof_scan, "entry_session", lambda s: 20241129)
    monkeypatch.setattr(asof_scan, "_calendar_after", lambda s, n: [])
    monkeypatch.setattr(asof_scan, "_closes", closes)
    monkeypatch.setattr(asof_scan, "_today_statics", lambda: STATICS)
    match_days._STATICS.clear()
    match_days._SETS.clear()
    yield held
    match_days._STATICS.clear()
    match_days._SETS.clear()


CHEAP = {"filters": [{"key": "pe_ttm", "op": "lte", "max": 20}]}
BIG = {"filters": [{"key": "market_cap", "op": "gte", "min": 1.5e12}], "sort": {"key": "market_cap", "dir": "desc"}}


def test_m7_the_scan_the_count_and_the_table_say_the_same(past):
    cheap = asof_scan.run(CHEAP, "2024-11-27")
    # TSMC at 0.95 times earnings and Toyota at 0.45 were the two cheapest of all
    assert sorted(r["ticker"] for r in cheap["rows"]) == ["AGO", "RSP"]
    assert asof_money.CURRENCY_NOTE in cheap["notes"] and asof_money.COUNT_NOTE not in cheap["notes"]
    big = asof_scan.run(BIG, "2024-11-27")
    assert [r["ticker"] for r in big["rows"]] == ["AAPL"] and asof_money.COUNT_NOTE in big["notes"]
    sized = asof_scan.run({"filters": [{"key": "market_cap", "op": "gte", "min": 3e10}], "sort": BIG["sort"]}, "2024-11-27")
    assert [r["ticker"] for r in sized["rows"]] == ["AAPL", "TSM", "TM", "DEO", "GRMN"]
    assert sized["rows"][2]["market_cap"] == pytest.approx(171.0 * 1.18 * B)
    for spec in (CHEAP, BIG):
        found, of, _ = match_days._found(match_days.asked(spec), DAY, [DAY])
        assert sorted(found) == sorted(r["ticker"] for r in asof_scan.run(spec, "2024-11-27")["rows"]) and of == len(REBUILT)
    # the runner, without prices, still knows the currencies
    assert sorted(asof_scan.passing_on(CHEAP, DAY, asof_scan.statics_for(CHEAP), [DAY])) == ["AGO", "RSP"]


def test_m7_a_day_that_reads_no_money_says_nothing_of_it(past):
    r = asof_scan.run({"filters": [{"key": "gross_margin", "op": "gte", "min": 1}]}, "2024-11-27")
    assert r["total"] == len(REBUILT) and not {asof_money.CURRENCY_NOTE, asof_money.COUNT_NOTE} & set(r["notes"])


def test_m13_a_lost_night_goes_by_the_money_of_the_night_after_it(past, monkeypatch):
    """TSM in Taiwan dollars, DEO on its home shares and AAPL's size are the rebuild's; the night after has them right, but
    for the home currency per share it printed as dollars."""
    night = {t: {**r, "gross_margin": 44.0} for t, r in REBUILT.items()}
    night["TSM"].update(market_cap=0.95e12, pe_ttm=26.0, eps_ttm=230.0, ps=11.0)
    night["DEO"].update(market_cap=6.7e10)
    night["AAPL"].update(market_cap=3.6e12)
    del night["NEW"]                                                                      # listed no more the day after
    past[20241129] = asof_archive.Session(asof_archive.encode_session(20241129, night, "nightly"))
    monkeypatch.setattr(asof_archive, "kept_sessions", lambda: {20241126, 20241129})
    sized = asof_scan.run({"filters": [{"key": "market_cap", "op": "gte", "min": 3e10}], "sort": BIG["sort"]}, "2024-11-27")
    assert [(r["ticker"], r["market_cap"]) for r in sized["rows"]][:3] == [("GRMN", 210.0 * 192 * B), ("AAPL", 3.6e12), ("TM", 171.0 * 13 * B)]
    assert {r["ticker"]: r["market_cap"] for r in sized["rows"]}["DEO"] == 6.7e10 and asof_money.COUNT_NOTE not in sized["notes"]
    cheap = {"filters": [{"key": "pe_ttm", "op": "between", "min": 25, "max": 27}, {"key": "gross_margin", "op": "lte", "max": 41}]}
    for found in ({r["ticker"] for r in asof_scan.run(cheap, "2024-11-27")["rows"]}, set(match_days._found(match_days.asked(cheap), DAY, [DAY])[0]),
                  set(asof_scan.passing_on(cheap, DAY, asof_scan.statics_for(cheap), [DAY]))):
        assert found == {"TSM"}                                                           # its margin is the day's own, 40
    earned = asof_scan.run({"filters": [{"key": "eps_ttm", "op": "gte", "min": 100}]}, "2024-11-27")
    assert earned["rows"] == [] and asof_money.CURRENCY_NOTE in earned["notes"]
    monkeypatch.setattr(asof_archive, "load", {DAY: past[DAY]}.get)                       # that night cannot be read: the day's own rows
    assert [r["ticker"] for r in asof_scan.run(BIG, "2024-11-27")["rows"]] == ["AAPL"]


def test_m13_a_scan_without_money_asks_for_no_other_night(past, monkeypatch):
    monkeypatch.setattr(asof_archive, "night_for", lambda s: pytest.fail("asked for another night"))
    assert asof_scan.run({"filters": [{"key": "gross_margin", "op": "gte", "min": 1}]}, "2024-11-27")["total"] == len(REBUILT)


def test_m7_the_page_says_it_too():
    page = open("app/src/pages/charts/widgets/HistoryScanResults.jsx", encoding="utf-8").read()
    assert "no price ratios or per-share figures for companies that report in another currency" in page


# ── the size itself ──────────────────────────────────────────────────────────────────────

def stock(price, millions, **more):
    """A stock as today's row has it."""
    return {asof_money.SHARES: millions * 1e6, **({asof_money.LARGE: 1} if price * millions >= 10_000 else {}), **more}


def told(ticker, session, value, price, count, known, splits=(), close=None, ps=2.0):
    """The rule on one stock: value and count in millions."""
    return asof_money.correction(ticker, session, value and value * 1e6, price, count and count * 1e6, ps, price if close is None else close,
                                 known, None if splits is None else list(splits))


SIZED = {"market_cap", "ps", "pb", "p_fcf", "p_ocf"}
EACH = {"eps_ttm", "book_value_ps", "cash_ps", "revenue_ps", "fcf_ps", "earnings_yield"}


def test_m8_a_value_far_under_the_filings_count_goes_onto_it():
    # Danaher in June 2022: 727 million shares at $241, held at $26 billion
    got = told("DHR", 20220615, 25_900, 241.3, 727.3, stock(230, 707))
    size = 241.3 * 727.3 / 25_900
    assert size == pytest.approx(6.776, abs=0.001) and all(got[c] == pytest.approx(size) for c in SIZED)
    assert got["fcf_yield"] == pytest.approx(1 / size)
    assert all(got[c] == 1.0 for c in EACH | {"pe_ttm", "shares_outstanding"})          # the filing's own stand
    assert set(got) == SIZED | EACH | {"fcf_yield", "pe_ttm", "shares_outstanding"}


@pytest.mark.parametrize("value, count, why", [
    (840, 1000, "a fifth apart is the most two right counts are"),
    (1300, 1000, "a value above the filing's is right: Honeywell, eBay"),
    (4000, 1000, "one class of two is filed"),
    (100, 3100, "a filing three times today's count is no better"),
    (1000, 1000, "the value is the filing's own")])
def test_m8_what_is_left_alone(value, count, why):
    assert told("X", 20150615, value, 1.0, count, stock(10, 1000)) is None, why


def test_m8_the_filing_is_believed_from_a_tenth_of_todays_shares_on():
    assert told("X", 20150615, 20, 1.0, 100, stock(10, 1100)) is None and told("X", 20150615, 20, 1.0, 120, stock(10, 1100))["market_cap"] == 6.0


def test_m8_the_line_is_a_fifth_and_receipts_are_not_judged_by_it():
    assert told("X", 20150615, 839, 1.0, 1000, stock(10, 1000)) is None and told("X", 20150615, 832, 1.0, 1000, stock(10, 1000)) is not None
    assert told("X", 20150615, 200, 1.0, 1000, stock(10, 1000, **{asof_money.RECEIPT: 1})) is None      # a receipt for five shares
    assert told("X", 20150615, 200, 1.0, 101 / 1.0, stock(10, 1100)) is None                            # the filing under a tenth of today's


def test_m9_a_split_the_filing_does_not_know():
    # SanDisk in September 2026, before its 8 for 1: $224 billion was right, an eighth of the shares and $73.76 for each were filed
    eight = [(20261120, 8.0)]
    got = told("SNDK2", 20260915, 224_150, 1530.9, 18.3, stock(190, 1138), eight, close=191.36)
    assert got["pe_ttm"] == got["shares_outstanding"] == 8.0 and all(got[c] == 1 / 8 for c in EACH) and all(got[c] == 1.0 for c in SIZED)
    # Gladstone Capital in 2010, before one new share for two
    got = told("GLAD", 20100915, 241, 11.49, 42.0, stock(30, 22), [(20240405, 0.5)], close=22.98)
    assert got["pe_ttm"] == 0.5 and got["eps_ttm"] == 2.0 and got["market_cap"] == 1.0
    # the last of three splits, or the last two together
    three = [(20120601, 2.0), (20160601, 1.5), (20200601, 3.0)]
    assert told("X", 20100615, 3000, 1.0, 1000, stock(3, 3000), three)["pe_ttm"] == 3.0
    assert told("X", 20100615, 4500, 1.0, 1000, stock(3, 4500), three)["pe_ttm"] == 4.5
    assert told("X", 20180615, 4500, 1.0, 1000, stock(3, 4500), three) is None                 # the older one is over by then


def test_m9_a_split_that_explains_the_count_changes_no_value():
    # Sarepta in June 2012: one new share for six came that July, and the filing still counts the old ones
    assert told("SRPT", 20120615, 1000, 6.0, 1000, stock(100, 100), [(20120712, 1 / 6)])["pe_ttm"] == pytest.approx(1 / 6)
    assert told("X", 20120615, 1000, 7.5, 1000, stock(100, 100), [(20120712, 1 / 10)]) is None        # near enough to doubt it
    # First Financial Bankshares two weeks after its 2 for 1: the new count, doubled once more
    two = [(20140603, 2.0)]
    assert told("FFIN", 20140616, 1976, 15.43, 256.2, stock(25, 143), two) is None
    assert told("FFIN", 20150716, 1976, 15.43, 256.2, stock(25, 143), two)["market_cap"] == pytest.approx(2.0, abs=0.01)     # a year on it is a wrong value
    # ... and one that came years later is not looked at for it
    assert told("FFIN", 20140616, 1976, 15.43, 256.2, stock(25, 429), [*two, (20200601, 3.0)]) is None
    # a later reverse split that explains most of it, though the company has sold ten times as many shares since
    assert told("X", 20120615, 1000, 7.5, 1000, stock(100, 1000), [(20120712, 1 / 10)]) is None
    # the list of splits has spin-offs in it: 0.86 for one is no split, and the value beside it no wrong one
    assert told("X", 20150615, 860, 1.0, 1000, stock(10, 1000), [(20180601, 0.86)]) is None
    # nobody has asked for its splits: nothing is said
    assert told("DHR", 20220615, 25_900, 241.3, 727.3, stock(230, 707), None) is None


def test_m9_a_price_off_the_charts_is_no_split():
    """Merck & Co. in June 2016: a spin-off is in the held price and in the filing's count, and four times in the value."""
    got = told("MRK", 20160615, 84_400, 32.0, 4625, stock(80, 2480), (), close=56.1)
    assert got["market_cap"] == pytest.approx(32.0 * 4625 / 84_400) and got["pe_ttm"] == 1.0


def test_m10_a_day_without_a_market_value():
    rows = {"V": {"price": 320.0, "gross_margin": 80.0}, "SMALL": {"price": 4.0}, "FUND": {"price": 50.0}, "GONE": {"price": 9.0}, "HELD": {"price": 7.0, "market_cap": 7e9}}
    today = {"V": {"market_cap": 834e9, "price": 351.0, "security_type": "Stock"}, "SMALL": {"market_cap": 5e8, "price": 5.0, "security_type": "Stock"},
             "FUND": {"market_cap": 9e10, "price": 60.0, "security_type": "ETF"}, "HELD": {"market_cap": 1e10, "price": 5.0, "security_type": "Stock"},
             "GONE": {"market_cap": 3e10, "price": 9.0, "security_type": "Stock"}}
    known, prices = {t: asof_money.facts(r) for t, r in today.items()}, {"V": 320.0, "SMALL": 4.0, "FUND": 50.0, "HELD": 7.0}
    asked = []

    def day(session, closes=lambda t, s: asked.append(sorted(t)) or {(x, s[0]): prices[x] for x in t if x in prices}):
        sess = asof_archive.Session(asof_archive.encode_session(session, rows, "backfill"))
        out = {t: {"market_cap": sess.value("market_cap", t)} for t in rows}
        asof_money.settle({"market_cap"}, session, sess, known, out, closes)
        return {t: r["market_cap"] for t, r in out.items()}
    recent = day(20261020)
    assert recent == {"V": pytest.approx(320 * 834e9 / 351), "SMALL": pytest.approx(4e8), "FUND": pytest.approx(50 * 9e10 / 60), "GONE": None, "HELD": 7e9}
    assert asked == [["FUND", "GONE", "SMALL", "V"]]
    # a fund's for the year "Matches by day" looks back, or a screen with a floor would find 1,700 funds on the first night kept
    assert day(20251201) == recent and day(20251128) == {**recent, "FUND": None}
    # years back only for a company that is large today: a count since grown tenfold makes a giant of a small one
    assert day(20140616) == {**recent, "SMALL": None, "FUND": None} and day(20241202)["SMALL"] is None and day(20241203)["SMALL"] == pytest.approx(4e8)
    assert day(20261020, None)["V"] is None                                                 # the runner holds no prices
    assert asof_money.LARGE_CAP == 10e9


@pytest.mark.parametrize("who,size,traded,price,close,known,stands", [
    ("FuelCell Energy, June 2012", 193.36e9, 2.1e6, 31.2, 4493.0, {}, False),
    ("Kustom Entertainment, June 2008", 16379.5e9, 0.0, 8.93, 428_640_000.0, {}, False),
    ("nothing is known of its trading", 5e9, None, 1.0, 10.0, {}, False),
    ("Lucid, June 2025", 6.56e9, 302e6, 2.15, 21.5, {}, True),
    ("agilon, June 2021", 16.19e9, 27.4e6, 41.42, 1035.5, {}, True),
    ("no reverse split since", 4.48e9, 0.6e6, 13.22, 13.22, {}, True),
    ("a spin-off since", 4.48e9, 0.6e6, 13.22, 13.22 * 1.4, {}, True),
    ("a size nobody sorts by", 2.9e8, 0.0, 1.0, 100.0, {}, True),
    ("Citigroup, June 2008: large today", 105.9e9, 1e6, 20.0, 200.0, {asof_money.LARGE: 1}, True),
    ("no price of that day", 5e9, 0.0, None, 10.0, {}, True)])
def test_m14_a_size_nobody_traded_is_not_believed(who, size, traded, price, close, known, stands):
    assert asof_money.believable(size, traded, price, close, known) is stands


def test_m25_the_first_number_of_after_a_listing():
    at = lambda end, n, how="fmp": [0.0, n, end, how]                                # when it was known plays no part
    said = [at("2020-06-30", 45e6), at("2020-09-30", 45e6), at("2020-12-31", 117e6), at("2021-03-31", 328e6), at("2021-06-30", 335e6)]
    assert asof_money.counted_after(said, 20201209) == said[3]                       # DoorDash: December's quarter is an average over its listing
    # a quarter begun on the listing day, or the day before; and the longest it may take
    assert asof_money.counted_after(said[3:4], 20210102) == said[3] and asof_money.counted_after(said[3:4], 20210103) is None
    assert asof_money.counted_after(said[3:4], 20200604) == said[3] and asof_money.counted_after(said[3:4], 20200603) is None
    own = [at("2021-02-09", 320e6, "inst"), at("2021-02-10", None, "inst"), at("2021-02-25", 98e6, "inst")]                # Chesapeake
    assert asof_money.counted_after(own, 20210210) == own[2] and asof_money.counted_after(own, 20210225) == own[2]
    assert asof_money.counted_after(own, 20210226) is None is asof_money.counted_after([], 20210210)


def test_m25_the_months_after_a_listing():
    row = filed(150.0, 45e6, 0.5, 20 * B, gross_margin=40.0)
    was = dict(row)
    asof_money.first_months(row, 328e6, False)
    x = 328 / 45
    assert row["market_cap"] == pytest.approx(150.0 * 328e6) and row["shares_outstanding"] == pytest.approx(328e6)
    assert row["ps"] == pytest.approx(was["ps"] * x) and row["revenue_ps"] == pytest.approx(was["revenue_ps"] / x) and row["gross_margin"] == 40.0
    # the smaller number: old shares void, or a cover that counts one class where another vendor counts all
    void, one = filed(45.0, 320e6, 0.5, 20 * B), filed(35.0, 167e6, 0.5, 2 * B)
    asof_money.first_months(void, 20e6, True)
    assert void["market_cap"] == pytest.approx(45.0 * 20e6) and void["shares_outstanding"] == pytest.approx(20e6)
    was = dict(one)
    asof_money.first_months(one, 94e6, False)
    assert one == was
    # a size of its own is the company's: Facebook at its listing, the quarter's average beside it
    for by, stays in ((1.02, True), (1 / 1.02, True), (1.005, False)):
        row = filed(38.0, 1.4 * B, 0.5, 4 * B)
        row["market_cap"] *= by
        was = dict(row)
        asof_money.first_months(row, 2.4 * B, True)
        assert (row == was) is stays, by
    # ... and where that is the price times the new number, the shares alone were wrong: Ulta in November 2007
    row = {**filed(30.0, 7e6, 0.5, 1 * B), "market_cap": 1.71 * B}
    was = dict(row)
    asof_money.first_months(row, 57e6, False)
    assert row["shares_outstanding"] == pytest.approx(57e6) and row["revenue_ps"] == pytest.approx(was["revenue_ps"] * 7 / 57)
    assert {c: v for c, v in row.items() if c not in asof_money.PER_SHARE | {"shares_outstanding"}} == {c: v for c, v in was.items() if c not in asof_money.PER_SHARE | {"shares_outstanding"}}
    assert row["eps_ttm"] == was["eps_ttm"]
    for count, size in ((57e6, 1.71 * B * 1.3), (57e6, 1.71 * B / 1.3), (8.5e6, 30.0 * 8.5e6)):       # it is not that; or they are one number
        row = {**filed(30.0, 7e6, 0.5, 1 * B), "market_cap": size}
        was = dict(row)
        asof_money.first_months(row, count, True)
        assert row == was, (count, size)
    for lacks in ("market_cap", "shares_outstanding", "price"):
        row = {**filed(38.0, 1.4 * B, 0.5, 4 * B), lacks: None}
        was = dict(row)
        asof_money.first_months(row, 2.4 * B, True)
        assert row == was, lacks


def test_m15_a_company_in_its_first_months_counts_as_it_stands_today():
    row = filed(147.79, 5.864 * B, 0.5, 20 * B, gross_margin=40.0)                   # SpaceX on 2026-10-20: the quarter's average
    was = dict(row)
    asof_money.just_listed(row, 147.79, 13.5811 * B)
    x = 13.5811 / 5.864
    assert row["market_cap"] == pytest.approx(147.79 * 13.5811 * B) and row["shares_outstanding"] == pytest.approx(13.5811 * B)
    assert row["ps"] == pytest.approx(was["ps"] * x) and row["fcf_yield"] == pytest.approx(was["fcf_yield"] / x)
    assert row["revenue_ps"] == pytest.approx(was["revenue_ps"] / x)
    assert {c: row[c] for c in ("eps_ttm", "pe_ttm", "earnings_yield", "dividend_yield", "gross_margin", "price")} == \
        {c: was[c] for c in ("eps_ttm", "pe_ttm", "earnings_yield", "dividend_yield", "gross_margin", "price")}
    ten = {"market_cap": 28.45 * 363.5e6}                                            # Lincoln International after its third quarter
    asof_money.just_listed(ten, 28.45, 36.4e6)
    assert ten == {"market_cap": pytest.approx(28.45 * 36.4e6)}
    near = {"market_cap": 116.77 * 238.9e6}                                          # Cerebras: a quarter's worth of new shares
    asof_money.just_listed(near, 116.77, 243.0e6)
    assert near == {"market_cap": 116.77 * 238.9e6}
    none = {"price": 5.0}
    asof_money.just_listed(none, 5.0, 1e8)
    assert none == {"price": 5.0}                                                    # no size stays none: the reader has its own rule


COUNTED = {"shares_outstanding", "shares_chg_1y", "revenue_ps", "book_value_ps", "cash_ps", "fcf_ps"}
EARNED = {"eps_ttm", "pe_ttm", "earnings_yield", "payout_ratio"}
AS_NOW = (1.0, 1.0, None)


def said(eps=None, profit=None, count=None, **more):
    return {"eps_diluted_ttm": eps, "net_income_ttm": profit, "shares_outstanding": count, **more}


@pytest.mark.parametrize("who, filing, price, own, before, wrong", [
    # as the filings had them; `own` is the market-cap dataset's number of shares
    ("Fox in June 2019", said(2.593, 1.612e9, 1.0), 33.78, 21.12e9 / 33.78, (1.0, 1.0, -100.0), COUNTED),
    ("Corteva's first days, which the dataset lacks", said(-0.72, -4.72e8, 100.0), 27.0, None, AS_NOW, COUNTED | set(asof_money.SIZED)),
    ("Santander Chile: home shares", said(1824.0, 8.53e11, 1.884e11), 22.99, 10.83e9 / 22.99, AS_NOW, COUNTED),
    ("no profit to go by, a hundred times apart", said(None, None, 5e9), 10.0, 4e7, AS_NOW, COUNTED),
    ("ICE a year after its hundred shares", said(3.4, 4e8, 1.134e8), 180.0, 1.15e8, (1.0, 1.0, 1.134e8), {"shares_chg_1y"}),
    ("Halliburton from 2021 to 2023", said(-4e4, 1.432e9, 9.069e8, eps_growth_yoy_q=-53.85), 28.19, 25.57e9 / 28.19, AS_NOW, EARNED),
    ("United States Antimony, no profit known", said(9.104e5, None, 1.084e8), 1.69, 1.08e8, AS_NOW, EARNED),
    ("Greenpro: no number of its own filed", said(-1280.0, -7.377e6), 5.5, 5.532e6 / 5.5, AS_NOW, EARNED),
    ("Brady in March 2012: a rounded zero", said(1.11e-16, 9.5e5, 5.245e7), 33.34, None, AS_NOW, {"pe_ttm", "payout_ratio"}),
    ("BP in March 2026", said(-5.551e-17, 5.5e7, 2.568e9), 42.9, None, AS_NOW, {"pe_ttm", "payout_ratio"}),
    ("TotalEnergies: 0.00 on fifteen billion", said(0.0, 1.583e10), 63.04, None, AS_NOW, EARNED),
    ("CKX Lands: 0.00 on 20 cents a share", said(0.0, 3.832e5, 1.942e6), 10.48, 1.942e6, AS_NOW, EARNED),
    ("Progyny a year after a quarter in another unit", said(-329.0, 6.275e7, 9.028e7, eps_growth_yoy_q=-99.89), 24.31, 9.028e7, AS_NOW,
     EARNED | {"eps_growth", "blended_growth"}),
    ("and in that quarter", said(330.2, 4.929e7, 9.541e7, eps_growth_yoy_q=1.666e5), 34.21, 9.541e7, AS_NOW, EARNED | {"eps_growth", "blended_growth"}),
    ("AIG in 2011: a loss after a profit is no slip", said(-90.49, 7.786e9, 1.796e9, eps_growth_yoy_q=-651.2), 35.59, None, AS_NOW, EARNED),
    ("Finance of America's growth", said(1.1, 7e6, 6e6, eps_growth_yoy_q=3.3e10), 32.0, None, AS_NOW, {"eps_growth", "blended_growth"}),
    ("Republic Services in June 2012: no share at all", said(1.53, 5.67e8, 0.0), 25.78, 3.7e8, AS_NOW, COUNTED),
    ("Haverty's, which the dataset lacks", said(0.97, 2.1e7, 0.0), 11.39, None, AS_NOW, COUNTED | set(asof_money.SIZED)),
    ("Halliburton, with none filed", said(-4e4, 1.432e9, 0.0), 28.19, 25.57e9 / 28.19, AS_NOW, COUNTED | EARNED),
    ("Qualcomm in June 2012: a thousand times as many a year before", said(3.32, 5.7e9, 1.714e9), 56.5, None, (1.0, 1.0, -99.9), {"shares_chg_1y"}),
    ("a year ago it was filed ten billion times too high", said(None, None, 2e5), 10.0, None, (1.0, 1.0, -100.0), {"shares_chg_1y"}),
    ("a hundred times as many", said(None, None, 2e5), 10.0, None, (1.0, 1.0, -99.0), {"shares_chg_1y"}),
    ("Bit Digital's sales", said(None, None, 3e7, revenue_growth_yoy_q=-3.8e8), 4.0, None, AS_NOW, {"rev_growth", "blended_growth"}),
])
def test_m18_a_slip_in_a_filing(who, filing, price, own, before, wrong):
    assert asof_money.misfiled(filing, price, own, before) == wrong


@pytest.mark.parametrize("who, filing, price, own, before", [
    ("Apple", said(6.1, 9.4e10, 1.51e10, eps_growth_yoy_q=12.0), 235.0, 1.52e10, (1.0, 1.0, -2.6)),
    ("nothing filed", said(), 10.0, 1e7, AS_NOW),
    ("two hundred thousand shares in all", said(-40.0, -8e6, 200_000.0), 1500.0, None, AS_NOW),
    ("a loss of three hundred times the price", said(-20.9, -2.5e8, 1.2e7), 0.07, 1.2e7, AS_NOW),
    ("a gain a little over the price", said(12.0, 1.1e8, 1e7), 9.0, 1e7, AS_NOW),
    ("Citizens of Kansas City: its size in the dataset is a thousandth", said(1.01, 1.507e7, 1.459e7), 18.45, 48_000.0, AS_NOW),
    ("five thousand shares of today, which were fifteen million", said(-4500.0, -2.3e7, 5_000.0), 9000.0, 5_200.0, (1 / 3000, 1 / 3000, 40.0)),
    ("eight hundred thousand a year ago, on today's shares nine hundred", said(-50.0, -1e6, 20_000.0), 60.0, None, (0.1, 1 / 900, 2100.0)),
    ("the least that is filed of a share of $100", said(1e-4, 4e3, 2.3e7), 100.0, None, AS_NOW),
    ("Acacia Research: what its preferred shares took", said(-0.33, 3.7e5, 1e8), 3.66, 1e8, AS_NOW),
    ("Lucid in July 2021: fifty times as many before the merger", said(None, None, 3.265e7), 27.72, None, (1.0, 1.0, -98.9)),
    ("a million percent", said(1.0, 1e7, 1e7, eps_growth_yoy_q=1e6, revenue_growth_yoy_q=-1e6), 30.0, None, AS_NOW),
])
def test_m18_what_a_company_truly_had_stays(who, filing, price, own, before):
    assert asof_money.misfiled(filing, price, own, before) == set()


NO_SIZE = COUNTED | set(asof_money.SIZED)


@pytest.mark.parametrize("who, filing, other, wrong", [
    # `other`: the number of shares by the ones known before and after, and how many times off it a filed one may be
    ("PTC Therapeutics in July 2026: a digit short", said(-1.02, -8.3e7, 8.295e6), (83.15e6, 1.8), NO_SIZE),
    ("Nike in March 2013: twice its shares", said(1.34, 2.48e9, 3.583e9), (1.787e9, 1.8), NO_SIZE),
    ("CNX in September 2011: in thousands", said(1.97, 4.47e8, 2.267e11), (2.268e8, 1.8), NO_SIZE),
    ("a little under twice", said(None, None, 1.79e8), (1e8, 1.8), set()),
    ("a little over it", said(None, None, 1.81e8), (1e8, 1.8), NO_SIZE),
    ("CAE in March 2007: its profit is that of so many", said(0.5, 1.27e8, 2.51e8), (1.21e9, 1.8), set()),
    ("a profit that is that of the others", said(2.0, 1.8e8, 2.51e8), (0.9e8, 1.8), NO_SIZE),
    ("a profit that is nobody's", said(2.54, 1.27e8, 2.51e8), (1.21e9, 1.8), NO_SIZE),
    ("Empery Digital in June 2025: nothing speaks against it", said(None, None, 3.382e5), (4.744e7, math.inf), set()),
    ("nothing else is known", said(None, None, 3.382e5), None, set()),
])
def test_m19_a_number_of_shares_its_neighbours_contradict(who, filing, other, wrong):
    assert asof_money.misfiled(filing, 40.0, None, AS_NOW, other) == wrong
    if filing["shares_outstanding"]:                                                 # where the dataset has a size that day, only that counts
        assert asof_money.misfiled(filing, 40.0, filing["shares_outstanding"], AS_NOW, other) == set()


def test_m19_what_a_years_profit_makes_of_the_shares():
    assert asof_money.by_profit(0.5, 3e5) == asof_money.by_profit(-0.5, -3e5) == 6e5 and asof_money.by_profit(-0.5, 3e5) < 0
    assert asof_money.by_profit(1e-7, 3e5) == asof_money.by_profit(None, 3e5) == asof_money.by_profit(0.5, None) == 0.0      # rounded to nothing; unknown


def test_m19_how_far_off_its_neighbours_a_filed_number_may_be():
    twice = [(day("2023-01-02"), 100.0), (day("2024-01-02"), 100.0)]
    known = {asof_money.SHARES: 130.0}

    def told(filed, points=twice, session=20230703, known=known, close=1.0, traded=0.0, merged=False):
        return asof_money.told(points, session, known, filed, close, traded, merged)
    assert told(1000.0) == told(10.0) == (pytest.approx(100.0), 1.8)
    # the more the two differ, the less they say: by the square of it, and nothing from twice on
    apart = [twice[0], (twice[1][0], 160.0)]
    assert told(10.0, apart)[1] == pytest.approx(2.56) and told(10.0, [twice[0], (twice[1][0], 201.0)], 20230110)[1] == math.inf
    # one of them is of more than fifteen months away, or there is none on that side: only a number a hundred times over it is a slip
    wide = lambda last: [(day("2023-01-02"), 100.0), (day(last), 100.0)]
    assert told(10.0, wide("2024-03-28"), 20230103)[1] == 1.8 and told(10.0, wide("2024-03-29"), 20230103)[1] == math.inf
    assert told(1e6, wide("2024-03-29"), 20230103)[1] == asof_money.MISFILED == told(1e6, twice[1:], 20231201)[1] and told(1.0, twice[1:], 20231201)[1] == math.inf
    # today's number sides with the filed one, and not with the others: but FuelCell Energy's is after all it has merged and sold since
    assert told(1000.0, known={asof_money.SHARES: 900.0}, merged=True)[1] == 1.8
    assert told(1000.0, known={asof_money.SHARES: 350.0})[1] == 1.8 == told(200.0, known={asof_money.SHARES: 150.0})[1]       # with neither, with both
    assert told(1000.0, known={asof_money.SHARES: 900.0})[1] == math.inf and told(1000.0, known={asof_money.SHARES: 299.0})[1] == 1.8
    assert told(1000.0, known={})[1] == 1.8
    # more of it was traded a day than the others make of all of it
    assert told(1000.0, close=3.0, traded=301.0)[1] == math.inf and told(1000.0, close=3.0, traded=299.0)[1] == 1.8 == told(10.0, close=3.0, traded=301.0)[1]
    # nothing known, nothing filed; and what a large company filed is no witness for itself
    assert told(10.0, []) is None and told(10.0, twice, 20280103) is None and told(None) == (pytest.approx(100.0), math.inf) == told(0.0)
    large = {asof_money.SHARES: 100.0, asof_money.LARGE: 1}
    assert told(10.0, [twice[0], (day("2023-06-01"), 10.0), twice[1]], known=large) == (pytest.approx(100.0), 1.8)


def test_m19_a_number_from_before_many_more_were_sold():
    """BitMine Immersion in September 2025; Empery Digital and Patriot National Bancorp in the weeks before they did."""
    assert asof_money.outgrown(6.163e6, 384.1e6, 55.93, 2.986e9)
    assert not asof_money.outgrown(3.382e5, 47.44e6, 5.31, 2e5) and not asof_money.outgrown(3.976e6, 76.26e6, 1.05, 4.51e6)
    grown = lambda n=300.0, traded=301.0: asof_money.outgrown(100.0, n, 3.0, traded)
    assert grown() and not grown(traded=299.0) and grown(180.1) and not grown(179.9) and grown(1000.0) and not grown(1010.0)


def test_m18_what_no_company_can_have_goes_once_price_and_size_are_right():
    gas = {"price": 77.94, "dividend_yield": 3053.6, "payout_ratio": 70206.0, "ps": 1.1, "revenue_ps": 70.0, "cash_ps": 2.0}
    asof_money.impossible(gas)                                                       # Southwest Gas: $2.38 a year, filed as 2,380
    assert gas == {"price": 77.94, "ps": 1.1, "revenue_ps": 70.0, "cash_ps": 2.0}
    cash = {"price": 15.0, "ps": 0.0, "revenue_ps": 2.4e6, "pb": -0.0, "book_value_ps": -9e6, "p_fcf": 0.0, "fcf_ps": 1e6, "fcf_yield": 7e6,
            "p_ocf": 0.0, "cash_ps": 4e5, "gross_margin": 30.0}
    asof_money.impossible(cash)
    assert cash == {"price": 15.0, "gross_margin": 30.0}
    true = {"price": 0.066, "dividend_yield": 100.0, "payout_ratio": 900.0, "ps": 0.0005, "revenue_ps": 126.0, "pb": -0.0012,
            "book_value_ps": -52.6, "p_fcf": -0.01, "fcf_ps": -7.0, "fcf_yield": -10000.0, "p_ocf": 0.0001, "cash_ps": 3.0}
    kept = dict(true)
    asof_money.impossible(kept)                                                      # Leslie's in its bankruptcy
    assert kept == true
    bare = {"cash_ps": 5.0}
    asof_money.impossible(bare)
    assert bare == {"cash_ps": 5.0}


def test_m18_a_price_over_a_rounded_zero_is_no_multiple():
    left = lambda **row: (asof_money.impossible(row), row)[1]
    assert left(pb=1.348e11, book_value_ps=0.0, ps=1.2) == {"ps": 1.2}                # Amcor's shell in June 2019
    assert left(p_fcf=-1e6, fcf_ps=-1e-5, fcf_yield=-1e-4, p_ocf=1.0) == {"p_ocf": 1.0} and left(p_ocf=1e6, ps=1e6, revenue_ps=1e-5) == {}
    most = {"ps": 999_999.0, "revenue_ps": 1e-5, "pb": -999_999.0, "book_value_ps": -1e-5, "p_fcf": 999_999.0, "fcf_ps": 1e-5, "fcf_yield": 1e-4}
    assert left(**most) == most                                                      # VirnetX: 546,000 times the $1,000 it sold


def test_m18_no_more_is_left_of_the_sales_than_there_were():
    left = lambda **row: (asof_money.impossible(row), row)[1]
    mills = {"gross_margin": 294.6, "net_margin": 106.9, "op_margin": 140.0, "ps": 16.7, "revenue_ps": 3.61}
    assert left(**mills, roe=24.0) == {"roe": 24.0}                                   # General Mills in July 2021
    assert left(gross_margin=1352.0, net_margin=-6.4, op_margin=3.0, ps=9.5, revenue_ps=2.0) == {}                              # Caleres in June 2019
    trust = {"net_margin": 23.4, "ps": 6.34, "revenue_ps": 6.5}                       # EPR Properties in June 2012: only the one is off
    assert left(gross_margin=171.5, op_margin=52.0, **trust) == {"op_margin": 52.0, **trust} == left(gross_margin=1000.0, op_margin=52.0, **trust)
    assert left(gross_margin=100.1, net_margin=100.0, ps=2.0) == {"net_margin": 100.0, "ps": 2.0}
    assert left(op_margin=100.1, net_margin=480.0, ps=2.0) == {"net_margin": 480.0, "ps": 2.0}                                  # a gain beside the sales
    whole = {"gross_margin": 100.0, "op_margin": 100.0, "net_margin": 150.0, "ps": 2.0, "revenue_ps": 1.0}
    assert left(**whole) == whole


def test_m18_sales_below_zero_make_no_margin():
    left = lambda **row: (asof_money.impossible(row), row)[1]
    fund = {"gross_margin": 51.4, "op_margin": -57.8, "net_margin": 169.7, "net_margin_chg_1y": 12.0, "gross_margin_chg_1y": 3.0}    # Rithm Property in June 2024
    assert left(**fund, ps=-5.8, revenue_ps=-1.81, asset_turnover=-0.05, roe=-3.0) == {"revenue_ps": -1.81, "asset_turnover": -0.05, "roe": -3.0}
    assert left(**fund, asset_turnover=-0.05) == {"asset_turnover": -0.05} and left(**fund, revenue_ps=-1.81) == {"revenue_ps": -1.81}
    sold = {**fund, "revenue_ps": 0.0, "asset_turnover": 0.0}
    assert left(**sold) == sold


NEWEST = 20261228
LARGE = {asof_money.SHARES: 1000.0, asof_money.LARGE: 1}
SMALL = {asof_money.SHARES: 1000.0}


def day(text):
    return datetime.date.fromisoformat(text).toordinal()


def chart(*closes):
    """[(YYYYMMDD, close)] as the chart's bars."""
    return [{"t": t, "o": c, "h": c, "l": c, "c": c, "v": 1.0} for t, c in closes]


def test_m17_the_datasets_numbers_are_on_the_charts_shares():
    """A market value over the chart's close of its day, or of the last one in the week before it."""
    bars = chart((20120601, 10.0), (20120604, 20.0), (20120701, 0.0), (20130102, 50.0))
    told = asof_money.share_counts("X", bars, ((20120531, 20120603, 20120610, 20120613, 20120701, 20130102), (1.0, 9000.0, 1.0, 1.0, 1.0, 20000.0)), None, SMALL, NEWEST)
    # every 63rd and the last: here the first, which has no bar before it, and 2013-01-02
    assert told == [(day("2013-01-02"), 400.0), (day("2026-12-28"), 1000.0)]
    for at, value, want in ((20120603, 9000.0, 900.0), (20120611, 9000.0, 450.0), (20120612, 9000.0, None), (20120702, 9000.0, None)):
        got = dict(asof_money.share_counts("X", bars, ((at,), (value,)), None, SMALL, NEWEST))
        assert got == {day("2026-12-28"): 1000.0, **({asof_money._ordinal(at): want} if want else {})}, at
    many = [int((datetime.date(2010, 1, 1) + datetime.timedelta(days=i)).strftime("%Y%m%d")) for i in range(200)]
    held = dict(asof_money.share_counts("X", chart(*((d, 2.0) for d in many)), (many, [2.0 * (i + 1) for i in range(200)]), None, SMALL, NEWEST))
    assert sorted(held.values()) == [1.0, 64.0, 127.0, 190.0, 200.0, 1000.0] and asof_money.EVERY == 63
    assert asof_money.share_counts("X", [], None, None, {}, None) == []


def test_m17_the_filings_numbers_are_a_large_companys():
    """MPLX: the dataset has 2012 and 2020, its filings the years between. Within two quarters of the dataset's they are not asked."""
    bars, caps = chart((20121214, 30.0), (20200102, 25.0)), ((20121214, 20200102), (30.0 * 36, 25.0 * 990))
    filed = [(20121231, 37.0), (20130614, 40.0), (20140630, 80.0), (20190630, 900.0), (20191231, 991.0)]
    small = [(day("2012-12-14"), 36.0), (day("2020-01-02"), 990.0), (day("2026-12-28"), 1000.0)]
    assert asof_money.share_counts("X", bars, caps, filed, SMALL, NEWEST) == small
    assert asof_money.share_counts("X", bars, caps, filed, LARGE, NEWEST) == sorted(small + [(day("2013-06-14"), 40.0), (day("2014-06-30"), 80.0), (day("2019-06-30"), 900.0)])
    assert asof_money.share_counts("X", bars, caps, filed, {**LARGE, asof_money.RECEIPT: 1}, NEWEST) == small
    # one of the receipts the dataset has a part of: today's alone
    assert asof_money.share_counts("ITUB", bars, caps, filed, LARGE, NEWEST) == small[-1:] and asof_money.share_counts("ITUB", bars, caps, filed, {}, NEWEST) == []


def test_m17_numbers_that_are_not_the_companys():
    def told(known, caps=None, filed=()):
        return [n for _d, n in asof_money.share_counts("X", chart((20100615, 1.0), (20150615, 1.0)), caps, filed, known, NEWEST)][:-1]
    # Linde's 25,000 shares before Praxair, a count in thousands, one a hundred times off; MPLX a 27th, AutoZone 9.5 times
    filed = [(20100630, 0.05), (20110630, 1.0), (20120630, 37.0), (20130630, 9500.0), (20140630, 100000.0), (20150630, None), (20160630, 0.0)]
    assert told(LARGE, filed=filed) == [37.0, 9500.0]
    # of a company that isn't large today nobody can tell
    assert asof_money.may_be(40_000.0, SMALL) and asof_money.may_be(0.01, SMALL) and not asof_money.may_be(40_000.0, LARGE)
    assert told(LARGE, ((20100615, 20150615), (0.1, 700.0))) == [700.0] and told(SMALL, ((20100615, 20150615), (0.1, 700.0))) == [0.1, 700.0]
    # Honda: three home shares to a receipt, and the dataset has all of them
    home = ((20100615, 20150615), (1790.0, 1810.0))
    assert told({**LARGE, asof_money.RECEIPT: 1}, home) == told({**SMALL, asof_money.RECEIPT: 1}, home) == [1790.0] and told(LARGE, home) == [1790.0, 1810.0]
    assert told(SMALL, ((20100615, 20150615), (0.0, 700.0))) == [700.0]                       # a market value of nothing counts nobody's shares
    # Comcast in 2010: a class of it, where the filing of the time says 2.4 times as many; an older or later filing says nothing
    part = ((20100615,), (480.0,))
    assert told(LARGE, part, [(20100331, 1170.0)]) == [1170.0] and told(LARGE, part, [(20100804, 1170.0)]) == [1170.0]
    assert told(LARGE, part, [(20100331, 640.0)]) == [480.0] and told(LARGE, part, [(20090505, 1170.0)]) == [1170.0, 480.0]
    assert told(LARGE, part, [(20100805, 1170.0)]) == [480.0] and told(LARGE, part, [(20091231, 1170.0), (20100331, 500.0)]) == [480.0]
    assert told(LARGE, part, [(20100331, 100.0)]) == [480.0]                                 # Brookfield Infrastructure files one partner's units


def test_m17_a_few_numbers_come_from_the_companies_reports():
    """Lloyds before its rescue at a tenth of today's receipts, Praxair (Linde's chart) at half of Linde's shares, Takeda before
    Shire at half of today's: the dataset begins after all three."""
    def on(ticker, session, known, caps=None):
        return asof_money.count_between(asof_money.share_counts(ticker, chart((20181031, 160.0), (20190621, 17.0)), caps, None, known, NEWEST), session, known)
    receipt = {asof_money.LARGE: 1, asof_money.RECEIPT: 1}
    lloyds, takeda, linde = {asof_money.SHARES: 14.5e9, **receipt}, {asof_money.SHARES: 3.16e9, **receipt}, {asof_money.SHARES: 466e6, asof_money.LARGE: 1}
    assert on("LYG", 20080616, lloyds) == 5.973e9 / 4 and on("LYG", 20100615, lloyds) == pytest.approx(15.9e9, rel=0.01)
    assert on("LIN", 20080616, linde, ((20181031,), (160.0 * 551e6,))) == 307.5e6
    assert on("LIN", 20161230, linde, ((20181031,), (160.0 * 551e6,))) == pytest.approx(290e6, rel=0.01)
    assert on("LIN", 20181101, linde, ((20181031,), (160.0 * 551e6,))) == pytest.approx(551e6, rel=0.001)
    assert on("TAK", 20150615, takeda, ((20190621,), (17.0 * 3.13e9,))) == 2 * 794.7e6
    assert on("TAK", 20190621, takeda, ((20190621,), (17.0 * 3.13e9,))) == pytest.approx(3.13e9)
    assert on("X", 20080616, lloyds) == 14.5e9


SMITH, NATWEST = [(20141014, 2.5)], [(20081107, 0.05), (20220830, 0.9286)]


def test_m17_after_the_last_number_on_record_only_the_next_ones_count():
    """Webull's shell had 15.4 million shares the day before it became Webull: a line from there to its first report made that $360 million
    in April 2025 for 10 billion."""
    before, after = [(day("2024-12-31"), 15.6), (day("2025-04-09"), 15.4)], [(day("2025-06-30"), 480.0), (day("2026-12-28"), 500.0)]
    of = lambda session, points=before + after, ticker="BULL": asof_money.counts_for(ticker, points, session)
    assert asof_money.held()["BULL"][-1][0] == 20250409 and of(20250410) == of(20261228) == after and of(20250409) == of(20250410, ticker="X") == before + after
    assert asof_money.count_between(of(20250411), 20250411, LARGE) == 480.0 and asof_money.count_between(before + after, 20250411, LARGE) < 17.0
    for as_many, stands in ((1.24, True), (1.26, False), (1 / 1.24, True), (1 / 1.26, False)):        # as large: it goes on from there
        points = [*before, (day("2025-06-30"), 15.4 * as_many)]
        assert of(20250410, points) == (points if stands else points[2:])
    assert of(20250410, before) == [] and of(20250410, []) == []
    # one of the table in the same way
    shell = [(day("2021-09-30"), 28.75), (day("2021-12-31"), 160.0)]
    assert asof_money.counts_for("WBX", shell, 20211001) == shell[1:] and asof_money.counts_for("WBX", shell, 20210930) == shell


def test_m25_a_receipts_number_goes_with_its_shares_at_home():
    """ZKH's in March 2025: 4.7 million by another vendor, which counted receipts of 1,200 shares; its shares at home are as many as now."""
    home = [(day("2023-12-31"), 5600.0), (day("2024-12-31"), 5650.0), (day("2026-06-30"), 5640.0)]
    of = lambda theirs, home=home, now=157.0, night=NEWEST, session=20250303: asof_money.by_those_at_home(session, theirs, home, now, night)
    ours = 157.0 * 5650 / 5640
    assert of(4.7) == ours == of(4000.0) and of(None) is None
    for apart, stands in ((2.49, True), (2.51, False)):                                      # near enough, so it stands
        assert of(ours * apart) == (ours * apart if stands else ours) and of(ours / apart) == (ours / apart if stands else ours)
    assert of(4.7, []) == of(4.7, now=None) == of(4.7, night=None) == 4.7                     # nothing to tell it by
    # by one of about that day, and one of about today
    then, today = day("2022-03-01"), day("2026-12-28")
    for a, b, tells in ((550, 550, True), (551, 550, False), (550, 551, False), (-550, 0, True), (-551, 0, False)):
        assert of(4.7, [(then - a, 5650.0), (today - b, 5640.0)], session=20220301) == (ours if tells else 4.7), (a, b)
    for times, tells in ((1.99, True), (2.01, False), (1 / 1.99, True), (1 / 2.01, False)):    # split at home: a receipt stands for other shares
        assert (of(4.7, [(day("2025-03-01"), 5640.0 * times), home[-1]]) == 4.7) is not tells


def test_m20_how_many_there_were_by_the_reports():
    """From before the first of them to the last day it says something of, on the shares of today by the declared splits."""
    said = asof_money.reported
    assert said("SNN", 20060616, SMITH) == said("SNN", 20171231, SMITH) == pytest.approx(445.43e6) and said("SNN", 20180102, SMITH) is None
    assert asof_money.reports("SNN", None) == [(20171231, 890.86e6 / 2)] and asof_money.reports("AAPL", SMITH) == [] and said("AAPL", 20060616, None) is None
    royal = dict(asof_money.reports("NWG", NATWEST))                    # a receipt was one share, then twenty, and is two
    million = 0.9286e6                                                 # as there were that day, before the last one
    assert [round(royal[s] / million) for s in (20080606, 20080609, 20081128, 20081201, 20090414, 20151231)] == [501, 807, 827, 1973, 2818, 5812]
    assert said("NWG", 20071217, NATWEST) == royal[20080606] and royal[20091231] < said("NWG", 20130614, NATWEST) < royal[20151231] == said("NWG", 20151231, NATWEST)
    assert said("NWG", 20081128, NATWEST) == royal[20081128] and said("NWG", 20081201, NATWEST) == royal[20081201] > 2 * royal[20081128]
    assert dict(asof_money.reports("NWG", [("2008-11-07", 0.05), ("2022-08-30", 0.9286)])) == royal            # a day in either spelling
    assert asof_money.reports("SNN", [(20171231, 3.0)]) == asof_money.reports("SNN", None)          # counted that day already


def test_m20_a_split_that_never_was():
    """Simec's receipts: a declared one for ten in May 2008, on a day the price paid went from 12.84 to 12.39."""
    said = lambda session: asof_money.reported("SIM", session, [(20080508, 0.1)])
    assert said(20080507) == pytest.approx(473.39e6 / 30) and said(20080508) == 473.39e6 / 3 and said(20060616) == pytest.approx(421.21e6 / 30)
    known = stock(30.0, 158.1, **{asof_money.RECEIPT: 1})
    assert told("SIM", 20060616, 6.34 * 137.9, 6.34, 137.9, known, [(20080508, 0.1)], close=63.4) is None      # right as it is
    assert told("SIM", 20080616, 16.6 * 158.2, 16.6, 158.2, known, [(20080508, 0.1)]) is None


def test_m20_the_table_says_of_each_when_and_how_many():
    for ticker, said in asof_money.REPORTED.items():
        days = [day for day, _n in said]
        assert days == sorted(set(days)) and all(datetime.date(d // 10000, d // 100 % 100, d % 100) for d in days), ticker
        assert all(5e5 < n < 2e10 for _day, n in said) and 20051231 < days[0] and days[-1] <= 20261231, ticker
    many = {t: max(b / a for (_d, a), (_e, b) in zip(said, said[1:])) for t, said in asof_money.REPORTED.items() if len(said) > 1}
    # splits of receipts, two rescues, and those that sold shares or merged
    assert {t for t, most in many.items() if most > 2.1} == {"HDB", "LYG", "NWG", "AENT", "ARKO", "ASPS", "CDLR", "GRNT", "CSAN", "VIV", "CTOS", "DRIO", "ERNA", "LCID", "NVA", "QXO", "RUM", "SOFI", "SONM", "STGW", "XXI",
                                                              "BIP", "BMNR", "CD", "NNDM", "QS", "SVRN", "KUST", "UXIN", "NIPG"}
    assert asof_money.REPORTED["HEI"] == asof_money.REPORTED["HEI-A"]


KUST = [("2012-08-24", 1 / 8), ("2023-02-08", 0.05), ("2025-05-07", 0.05), ("2025-05-23", 0.01), ("2026-01-08", 1 / 3), ("2026-04-22", 0.2), ("2026-10-01", 0.1)]
UXIN = [("2022-10-28", 0.1), ("2024-01-16", 0.1)]


@pytest.mark.parametrize("ticker, session, splits, price, worth", [
    # Kustom, once Digital Ally: at $2.7 billion in March 2025 by numbers put on today's shares by two of its last six splits
    ("KUST", 20120615, KUST, 0.7, 0.0114), ("KUST", 20190603, KUST, 1.4, 0.01584), ("KUST", 20221115, KUST, 0.3, 0.0162), ("KUST", 20250502, KUST, 0.03, 0.00347),
    ("KUST", 20250520, KUST, 0.03, 0.005), ("KUST", 20251112, KUST, 2.0, 0.0038),
    ("AMC", 20210701, [("2023-08-23", 1.1333), ("2023-08-24", 0.1)], 54.22, 27.8), ("SKYD", 20250916, [], 17.53, 19.4), ("SKYD", 20120615, [], 31.62, 20.3),
    ("MBLY", 20230616, [], 39.16, 31.5), ("LDOS", 20120615, [], 12.24, 4.18), ("LDOS", 20090316, [], 17.4, 6.8), ("BTI", 20060616, [("2017-02-14", 2.0)], 49.68, 51.7),
    ("BTI", 20170301, [("2017-02-14", 2.0)], 63.0, 117.5), ("SNX", 20190603, [("2020-12-01", 2.0)], 87.63, 4.5), ("AKR", 20120615, [], 22.86, 1.03),
    ("SAFE", 20210701, [], 78.5, 4.2), ("GPOR", 20210701, [], 65.82, 1.36), ("ASPS", 20120615, [("2025-05-28", 0.125)], 67.4, 1.57),
    ("SOFI", 20210701, [], 18.25, 14.5), ("LCID", 20210701, [("2025-09-02", 0.1)], 27.72, 7.17), ("CTOS", 20190603, [], 10.17, 0.51), ("NXTC", 20190603, [("2025-07-14", 1 / 12)], 17.35, 0.394),
    ("TPST", 20150916, [("2018-12-10", 1 / 15), ("2021-06-28", 1 / 15), ("2025-04-09", 1 / 13)], 16.96, 0.46), ("DRIO", 20210701, [("2025-08-28", 0.05)], 21.16, 0.337),
    ("ERNA", 20210701, [("2022-10-17", 0.05), ("2025-06-12", 1 / 15), ("2026-05-04", 0.04)], 17.05, 0.834), ("SONM", 20190603, [("2021-09-16", 0.1), ("2024-07-18", 0.1), ("2025-10-27", 1 / 18)], 14.8, 0.301),
    ("CPOP", 20210701, [("2023-10-27", 0.1), ("2026-07-13", 0.1), ("2026-09-14", 1 / 15)], 59.9, 1.44),
    ("TTE", 20120615, [], 44.16, 104.5), ("VALE", 20100615, [], 27.0, 140.8), ("FTI", 20080616, [("2011-04-01", 2.0)], 75.48, 9.72), ("FTI", 20120615, [], 41.9, 10.0),
    ("CRON", 20191115, [], 8.2, 2.83), ("QS", 20201215, [], 62.98, 22.2), ("QS", 20220715, [], 11.2, 4.86), ("BIP", 20080616, [], 19.1, 0.442), ("BIP", 20100615, [], 16.0, 1.316),
    ("NNDM", 20171016, [("2019-10-22", 0.1)], 5.6, 0.07), ("NNDM", 20200221, [("2019-10-22", 0.1)], 1.8, 0.0128), ("ZLAB", 20171016, [], 32.0, 1.618), ("GTM", 20211015, [], 65.0, 26.0),
    ("CD", 20180615, [("2018-07-31", 0.1), ("2020-05-19", 0.5), ("2023-02-28", 0.9)], 0.4, 0.033), ("CD", 20210512, [("2023-02-28", 0.9)], 6.49, 0.066), ("LEA", 20091116, [], 63.0, 2.69),
    ("NEUP", 20230616, [("2024-12-24", 1 / 12)], 3.2, 0.0263), ("SVRN", 20211215, [("2022-12-22", 0.1), ("2023-06-08", 0.05), ("2025-08-25", 0.04), ("2026-03-30", 0.05)], 2.29, 0.0202),
    ("BMNR", 20250827, [], 46.7, 10.6), ("FMS", 20120615, [("2012-07-17", 2.0)], 66.7, 19.9), ("VC", 20110615, [], 60.0, None), ("KALU", 20060815, [], 39.5, 0.811), ("VATE", 20091116, [], 6.7, 0.0657),
    ("QXO", 20230616, [("2024-06-06", 0.125)], 3.05, 0.016), ("QXO", 20120615, [("2015-02-18", 1 / 30), ("2024-06-06", 0.125)], 0.29, 0.034),
    ("QXO", 20240705, [("2024-06-06", 0.125)], 61.0, 0.0405), ("QXO", 20240808, [("2024-06-06", 0.125)], 11.15, 4.565)])
def test_m20_what_these_companies_were_worth(ticker, session, splits, price, worth):
    """In billions, by the price paid that day and the splits since."""
    since = 1.0
    for day, r in splits:
        since *= r if int(day.replace("-", "")) > session else 1.0
    said = asof_money.reported(ticker, session, splits)
    assert said is None if worth is None else said / since * price / 1e9 == pytest.approx(worth, rel=0.015)


@pytest.mark.parametrize("ticker, session, splits, millions", [
    ("RKT", 20210701, [], 1986.6), ("RKT", 20251001, [], 2815.9), ("RKT", 20260303, [], None), ("VIK", 20240916, [], 431.5), ("VIK", 20241119, [], None),
    ("CRWV", 20250401, [], 479.98), ("CRCL", 20250613, [], 229.4), ("CRCL", 20250814, [], None), ("HG", 20231201, [], 111.0), ("HG", 20261203, [], 98.8),
    ("RUM", 20220915, [], 38.2), ("RUM", 20220916, [], 279.13), ("RUM", 20250305, [], 338.29), ("CWH", 20241031, [], 84.7), ("CWH", 20241101, [], 101.5),
    ("GEF", 20260915, [], 46.17), ("HLNE", 20250930, [], 55.71), ("ODC", 20150916, [("2025-01-06", 2.0)], 14.58), ("ODC", 20251001, [("2025-01-06", 2.0)], 14.64),
    ("INR", 20250916, [], 60.88), ("SDHC", 20240809, [], 51.28), ("APC", 20260508, [], 47.6), ("AENT", 20230209, [], 14.38), ("AENT", 20230213, [], 49.19),
    ("BRBR", 20210701, [], 137.0), ("BRBR", 20220506, [], None), ("AMRX", 20191115, [], 299.17), ("AMRX", 20180615, [], 298.69), ("STGW", 20210730, [], 77.55),
    ("STGW", 20210802, [], 296.82), ("STGW", 20230616, [], 288.4), ("STGW", 20120615, [("2013-05-08", 1.5)], 45.77), ("IQ", 20221230, [], 863.5), ("IQ", 20190603, [], 737.8),
    ("OPRA", 20230616, [], 88.4), ("OPRA", 20250102, [], None), ("ACDC", 20220816, [], 142.37), ("ACDC", 20230601, [], None), ("AKO-A", 20090316, [], 126.71),
    ("AKO-B", 20230616, [], 157.76), ("CDLR", 20240416, [], 87.73), ("CDLR", 20261104, [], 96.51), ("CDLR", 20261105, [], 355.4), ("CSAN", 20210816, [], 468.52),
    ("CSAN", 20260115, [], 991.64), ("ELPC", 20250616, [], 744.1), ("GEF.B", 20230616, [], 47.57), ("LUXE", 20220815, [], 84.7), ("LUXE", 20221020, [], None),
    ("OKYO", 20220815, [], 21.14), ("SMA", 20250616, [], 55.44), ("SMA", 20250814, [], None), ("BHP", 20210816, [], 2528.8), ("BHP", 20221003, [], None),
    ("CHT", 20080616, [], 969.68), ("CHT", 20100615, [(20110107, 0.8)], 775.74), ("CIG", 20080616, [(20090514, 1.25), (20100430, 1.1), (20120514, 1.25)], 853.02),
    ("CIG", 20090514, [], 620.38), ("CIG.C", 20080616, [], 496.3), ("CIG.C", 20190614, [], 1458.75), ("CIG", 20220518, [(20220519, 1.3)], 2201.37), ("LU", 20230616, [], 2290.8),
    ("LU", 20240416, [], 573.05), ("LU", 20261023, [], None), ("PBR", 20080616, [], 4387.04), ("PBR-A", 20220215, [], 6522.1), ("SKM", 20180615, [], 641.97),
    ("SKM", 20211126, [], 640.44), ("SKM", 20211129, [], 640.44), ("SKM", 20211130, [], 391.644), ("CIG", 20140110, [], 962.67), ("CIG", 20140113, [], 1258.84), ("SKM", 20231229, [], 382.86), ("SKM", 20240102, [], None), ("VIV", 20110615, [], 1123.88), ("VIV", 20100615, [], 505.84),
    ("BCE", 20070615, [], 806.6), ("BCE", 20120615, [], 772.6), ("RDDT", 20240322, [], 159.0), ("RDDT", 20241115, [], 176.4), ("STGW", 20060616, [], 24.3),
    # receipts of 60 home shares, then of 12; of 275, until they were one share each
    ("NVA", 20250916, [("2025-10-29", 5.0)], 33.36), ("NVA", 20251103, [("2025-10-29", 5.0)], 33.52), ("MOB", 20240415, [], 5.479), ("MOB", 20251208, [], 11.97),
    ("WBX", 20210915, [("2025-07-03", 0.05)], 1.4375), ("WBX", 20211001, [("2025-07-03", 0.05)], None), ("AUR", 20210715, [], 122.19), ("AUR", 20211103, [], None),
    ("ALIT", 20210701, [], 129.38), ("BZFD", 20211202, [], 36.72), ("CLBT", 20210830, [], 75.0), ("DCGO", 20211104, [], 14.38), ("DNA", 20210915, [], 215.63), ("EVLV", 20210715, [], 21.56),
    ("HLMN", 20210713, [], 62.5), ("LUCK", 20211214, [], 31.85), ("LVWR", 20220923, [], 50.0), ("NRGV", 20220210, [], 35.94), ("NUVB", 20210209, [], 18.46), ("OABI", 20221031, [], 28.75),
    ("PGY", 20220621, [], 35.94), ("PSNY", 20220622, [], 100.0), ("QBTS", 20220804, [], 37.5), ("ROIV", 20210929, [], 51.34), ("SWVL", 20220329, [], 43.13), ("THCH", 20220927, [], 43.13),
    ("VFS", 20230811, [], 21.13), ("VFS", 20230814, [], None), ("ARKO", 20201221, [], 50.0), ("ARKO", 20210216, [], 124.3), ("ARKO", 20210329, [], None), ("BTDR", 20221202, [], 7.54), ("BTDR", 20230315, [], 3.51),
    ("FUFU", 20221017, [], 8.9), ("FUFU", 20230615, [], 5.16), ("FUFU", 20240228, [], 4.38), ("GRNT", 20210216, [], 17.75), ("GRNT", 20210715, [], 43.14), ("GRNT", 20221024, [], None),
    ("NEXN", 20210618, [("2025-02-18", 0.5)], 37.43), ("NEXN", 20230228, [("2025-02-18", 0.5)], 35.88), ("NEXN", 20250217, [("2025-02-18", 0.5)], 32.8),
    ("NEXN", 20250218, [("2025-02-18", 0.5)], 65.6), ("NEXN", 20251231, [("2025-02-18", 0.5)], 56.28), ("NEXN", 20260102, [("2025-02-18", 0.5)], None),
    # Uxin's preferred shares became 55 billion ordinary ones on one day; 3, 30 and 300 of them to a receipt
    ("UXIN", 20210331, UXIN, 3.7081), ("UXIN", 20240326, UXIN, 4.77), ("UXIN", 20240327, UXIN, 187.973), ("UXIN", 20251231, UXIN, 209.187), ("UXIN", 20260102, UXIN, None),
    ("IMSR", 20250303, [], 28.75), ("IMSR", 20251027, [], 28.75), ("IMSR", 20251028, [], None),
    # SAIC became Leidos and made one share of four, which no list of splits has
    ("LDOS", 20130927, [], 342.73), ("LDOS", 20130930, [], 85.68), ("LDOS", 20131231, [], 85.63), ("LDOS", 20140102, [], None),
    # 20 shares at home to a receipt, then 200; 2; 35
    ("CNF", 20181107, [("2025-09-05", 0.1)], 6.8582), ("CNF", 20250904, [("2025-09-05", 0.1)], 6.8582), ("CNF", 20251231, [("2025-09-05", 0.1)], 6.8582), ("CNF", 20260102, [("2025-09-05", 0.1)], None),
    ("NIPG", 20241231, [("2026-07-06", 1 / 30)], 1.89), ("NIPG", 20251231, [("2026-07-06", 1 / 30)], 4.68), ("ZKH", 20250102, [], 160.0486), ("ZKH", 20251231, [], 158.957), ("ZKH", 20260102, [], None),
    ("XXI", 20250916, [], 12.8), ("XXI", 20251209, [], 346.66), ("SIM", 20260630, [], 153.7), ("SKYD", 20261005, [], 1119.17), ("SKYD", 20261006, [], None)])
def test_m20_a_company_of_several_classes_is_all_of_them(ticker, session, splits, millions):
    """Rocket's filings count the 140 million shares the public has, of two billion."""
    said = asof_money.reported(ticker, session, splits)
    assert said is None if millions is None else said / 1e6 == pytest.approx(millions, rel=1e-3)


def test_m21_what_goes_with_a_number_that_is_none():
    """Willi-Food in July 2021, 50 million shares for 13.9: the size with it, unless the dataset has one of its own."""
    alone, with_size = asof_money.of_a_slip(3e8), asof_money.of_a_slip(None)
    assert with_size - alone == SIZED | {"fcf_yield"} and with_size == asof_money.of_a_slip(0.0) and alone < with_size
    assert {"shares_outstanding", "book_value_ps", "shares_chg_1y"} <= alone and not {"eps_ttm", "price", "pe_ttm"} & with_size


def test_m20_a_size_is_set_against_the_reports():
    """BCE in September 2025: 932.5 million shares at $23.30, held at a filing's 312.8 million."""
    known = stock(24.0, 932.5)
    got = told("BCE", 20250916, 23.30 * 312.82, 23.30, 312.82, known)
    times = asof_money.reported("BCE", 20250916, []) / 312.82e6
    assert times == pytest.approx(2.97, abs=0.01) and all(got[c] == pytest.approx(times) for c in SIZED | {"shares_outstanding"}) and got["fcf_yield"] == pytest.approx(1 / times)
    assert got["book_value_ps"] == got["revenue_ps"] == got["cash_ps"] == got["fcf_ps"] == pytest.approx(1 / times)
    assert {got[c] for c in ("eps_ttm", "pe_ttm", "earnings_yield")} == {1.0} and "dividend_yield" not in got      # filed for each share as they are
    # the dataset's size beside a right number of shares: only what rests on the size
    got = told("BCE", 20250916, 23.30 * 312.82, 23.30, 932.5, known)
    assert {c for c, by in got.items() if by != 1.0} == SIZED | {"fcf_yield"} and got["market_cap"] == pytest.approx(times)
    # ... and a right size beside a wrong one, as Altisource's from 2023 to 2025: only what rests on that; and each by itself where both are wrong
    each = {"shares_outstanding", "book_value_ps", "revenue_ps", "cash_ps", "fcf_ps"}
    got = told("BCE", 20250916, 23.30 * 932.5, 23.30, 312.82, known)
    assert {c for c, by in got.items() if by != 1.0} == each and got["shares_outstanding"] == pytest.approx(times) == 1 / got["revenue_ps"]
    got = told("BCE", 20250916, 23.30 * 466.25, 23.30, 312.82, known)
    assert {c for c, by in got.items() if by != 1.0} == SIZED | {"fcf_yield"} | each and got["shares_outstanding"] == pytest.approx(times)
    assert got["market_cap"] == pytest.approx(times * 312.82 / 466.25) == 1 / got["fcf_yield"] and got["cash_ps"] == pytest.approx(1 / times)
    for off, stands in ((1.09, True), (1 / 1.09, True), (1.12, False), (1 / 1.12, False)):
        assert (told("BCE", 20250916, 23.30 * 932.5, 23.30, 932.5 * off, known) is None) is stands, off
    assert told("BCE", 20250916, 23.30 * 932.5, 23.30, None, known) is None
    for near, stands in ((1.09, True), (1 / 1.09, True), (1.11, False), (1 / 1.11, False)):
        assert (told("BCE", 20250916, 23.30 * 932.5 * near, 23.30, None, known) is None) is stands, near
    assert told("BCE", 20250916, None, 23.30, 312.82, known) is None is told("BCE", 20250916, 7300, None, 312.82, known)


def test_m20_a_receipt_by_the_reports_has_a_size_and_no_more():
    """NatWest in September 2015: 5.8 billion receipts, held at a half; its filings count the shares at home."""
    known = stock(15.28, 3945, **{asof_money.RECEIPT: 1})
    got = told("NWG", 20150915, 29_300, 9.7, 3021, known, NATWEST, close=9.7 / 0.9286)
    assert got["market_cap"] == pytest.approx(9.7 / 0.9286 * asof_money.reported("NWG", 20150915, NATWEST) / 29_300e6) and 1.8 < got["market_cap"] < 1.9
    assert {c for c, by in got.items() if by is None} == PRICED | {"shares_outstanding"} and got.keys() == PRICED | {"shares_outstanding", "market_cap"}
    assert told("NWG", 20150915, 29_300 * got["market_cap"], 9.7, 3021, known, NATWEST, close=9.7 / 0.9286) is None          # a right size: whatever its shares at home are
    # by the price paid, on today's shares, where it is another than the chart's: that one is off by a spin-off, or by itself
    assert told("NWG", 20150915, 29_300, 9.7, 3021, known, NATWEST, close=9.7 / 0.9286 / 1.1)["market_cap"] == pytest.approx(got["market_cap"])


def test_m20_after_the_last_report_the_other_rules_hold(monkeypatch):
    """Smith & Nephew from 2018 on: a receipt held at its home shares goes onto today's number, as any other."""
    known = stock(30.0, 435, **{asof_money.RECEIPT: 1})
    before, after = (told("SNN", day, 60_000, 35.0, 1714, known, SMITH) for day in (20171229, 20180102))
    assert before["market_cap"] == pytest.approx(35.0 * 445.43 / 60_000) and after["market_cap"] == pytest.approx(35.0 * 435 / 60_000)
    monkeypatch.setitem(asof_money.REPORTED, "SNN", [(20171228, 1e9)])
    assert told("SNN", 20171229, 60_000, 35.0, 1714, known, SMITH) == after


def test_m20_a_day_looks_at_every_company_of_the_table():
    """Whatever its size looks like, and whether or not today's row says how many shares there are; not after the last report."""
    rows = {"BCE": filed(23.30, 312.82e6, 0.2, 24.5 * B), "IVZ": filed(20.0, 9e8, 1.0, 3 * B), "SNN": filed(35.0, 9e8, 1.0, 5 * B), "AAPL": REBUILT["AAPL"]}
    chart = {t: r["price"] for t, r in rows.items()}
    asked = []

    def prices(tickers, sessions):
        asked.append(set(tickers))
        return {(t, s): chart[t] for t in tickers for s in sessions}
    with pytest.MonkeyPatch.context() as m:
        m.setattr(asof_money, "_declared", lambda tickers: dict.fromkeys(tickers, []))
        there_were = asof_money.reported("BCE", DAY, [])
        for statics in ({}, {"BCE": stock(24.0, 932.5)}, {"BCE": {asof_money.SHARES: 312.82e6}}):
            asked.clear()
            got = read(rows, with_closes=prices, statics=statics)
            assert set().union(*asked) == {"BCE"} and got["BCE"]["market_cap"] == pytest.approx(23.30 * there_were, rel=1e-3)
            assert got["BCE"]["shares_outstanding"] == pytest.approx(there_were, rel=1e-3) and got["BCE"]["eps_ttm"] == pytest.approx(0.2)
            assert {t: got[t]["market_cap"] for t in ("IVZ", "SNN", "AAPL")} == {t: pytest.approx(rows[t]["market_cap"]) for t in ("IVZ", "SNN", "AAPL")}
        asked.clear()
        nothing = {**rows, "BCE": {"price": 23.30, "eps_ttm": 0.2}, "SNN": {"price": 35.0}}
        got = read(nothing, with_closes=prices, statics={})                                                             # no size to put right: this is it
        assert got["BCE"]["market_cap"] == pytest.approx(23.30 * there_were, rel=1e-3) and got["SNN"]["market_cap"] is None and asked == [{"BCE"}]


def test_m20_until_the_last_report_no_other_number_counts():
    """Coca-Cola Enterprises: every other of the dataset's numbers is half of the company, and so are those of its filings."""
    caps, today = ((20080601, 20120601, 20200601), (240e6, 145e6, 455e6)), {asof_money.SHARES: 450e6, asof_money.LARGE: 1}
    bars, filed_ = chart((20080530, 1.0), (20120601, 1.0), (20200601, 1.0)), [(20100331, 250e6), (20180331, 480e6)]
    got = asof_money.share_counts("CCEP", bars, caps, filed_, today, NEWEST, [])
    said = [(asof_money._ordinal(day), n) for day, n in asof_money.REPORTED["CCEP"]]
    assert got == [*said, (day("2018-03-31"), 480e6), (day("2020-06-01"), 455e6), (day("2026-12-28"), 450e6)]
    assert asof_money.share_counts("CCEP", bars, caps, filed_, today, NEWEST, [("2030-01-02", 2.0)])[0] == (said[0][0], 2 * said[0][1])      # today's shares
    part = asof_money.share_counts("SMFG", bars, caps, filed_, today, NEWEST, [("2010-11-01", 0.5)])
    assert part[-1] == (day("2026-12-28"), 450e6) and len(part) == 1 + len(asof_money.REPORTED["SMFG"]) and part[0][1] == 7.41787e9 / 2
    assert asof_money.share_counts("SMFG", bars, caps, filed_, {}, NEWEST, []) == [(asof_money._ordinal(d), n) for d, n in asof_money.REPORTED["SMFG"]]


@pytest.mark.parametrize("ticker, part, whole", [("BHP", 0.117, 0.58), ("CHT", 0.51, 1.25), ("BCH", 0.513, 0.8), ("DEO", 0.0, 0.01),
                                                 ("SMFG", 0.218, 0.9), ("BBVA", 0.59, 0.632), ("MUFG", 0.464, 0.93), ("RIO", 0.772, 0.876)])
def test_m17_receipts_the_dataset_has_a_part_of(ticker, part, whole):
    """BHP from September 2020 to March 2022, Chunghwa until 2008, Banco de Chile until 2018; Sumitomo Mitsui's home shares, of which one
    was five receipts until 2024. BBVA had 3.39 billion shares in June 2006, and has 5.36 billion. Mitsubishi UFJ's in 2006."""
    known = {asof_money.SHARES: 1000.0, asof_money.RECEIPT: 1}
    assert asof_money.recounted(ticker, whole * 1000.0 * 30.0, (30.0,), known) is None
    assert not part or asof_money.recounted(ticker, part * 1000.0 * 30.0, (30.0,), known) == pytest.approx(30_000.0)


def test_m23_from_the_day_a_merger_closed_a_company_has_the_shares_it_issued():
    """Capital One with Discover from 2025-05-18 on: 640 million shares, 383 million by its filings until August 4."""
    assert asof_money.mergers()["COF"][-1] == [20250518, 20250804, 639517306]
    on = lambda session, count=383.1, by=None, **more: told("COF", session, 190.0 * (by or count), 190.0, count, stock(200.0, 620), **more)
    many = pytest.approx(639.52 / 383.1, rel=1e-5)
    # what its filings say of its sales and its equity is of before the merger as well: those ratios stand
    assert on(20250519) == on(20250801) == {"market_cap": many, "shares_outstanding": many} and on(20250516) is None is on(20250804)
    # a size and a number of shares of two sources: each by itself
    assert on(20250616, by=639.0) == {"shares_outstanding": many} and on(20250616, count=639.0, by=383.1) == {"market_cap": many}
    assert on(20250616, count=639.52 / 1.09) is None is on(20250616, count=639.52 * 1.09) and on(20250616, count=639.52 / 1.11) and on(20250616, count=639.52 * 1.11)
    # a receipt as well; and nothing without a price
    assert told("COF", 20250616, 190.0 * 383.1, 190.0, 383.1, stock(200.0, 620, **{asof_money.RECEIPT: 1})) == {"market_cap": many, "shares_outstanding": many}
    assert told("COF", 20250616, 190.0 * 383.1, None, 383.1, {}) is None is told("COF", 20250616, None, 190.0, 383.1, {})


def test_m28_a_number_of_that_day_goes_with_the_price_of_that_day_where_the_splits_are_not_known(monkeypatch):
    """🔴 OptiPhi, CollPlant until November 2026, one share of ten since September: the list of splits of the new ticker was never asked
    for, and the 9.2 million shares of August 2021 went with the chart's $168.40 instead of the $16.84 paid. $1.55 billion."""
    shares, today = asof_money.by_covers("OPHI", 20210823) and 9.222, stock(3.44, 3.25)
    on = lambda splits, close, **more: told("OPHI", 20210823, 17.275, 16.84, None, today, splits, close=close, **more)
    right = pytest.approx(shares * 16.84 / 17.275, rel=1e-3)
    assert on(None, 168.4)["market_cap"] == right and on(None, 16.84)["market_cap"] == right
    assert on([(20260904, 0.1)], 168.4)["market_cap"] == right == on([], 168.4)["market_cap"]                 # as with the list
    # and where the day has no size at all
    rows = {"OPHI": {"price": 16.84, "market_cap": None, "shares_outstanding": None, "ps": 0.9}, "AAPL": REBUILT["AAPL"]}
    monkeypatch.setitem(asof_money.covers()["shares"] if "shares" in asof_money.covers() else asof_money.covers(), "OPHI", [[[DAY - 1, 9_222_000], [DAY + 1, 9_222_000]]])
    chart = lambda tickers, sessions: {(t, s): 168.4 for t in tickers for s in sessions}
    for lists in ({}, {"OPHI": []}, {"OPHI": [(DAY + 10, 0.1)]}):
        monkeypatch.setattr(asof_money, "_declared", lambda tickers, lists=lists: lists)
        assert read(rows, statics={}, need={"market_cap"}, with_closes=chart)["OPHI"]["market_cap"] == pytest.approx(9.222e6 * 16.84, rel=1e-3)
    # a merger's number is of the closing day, before the splits since as well
    monkeypatch.setitem(asof_money.mergers(), "X", [[20200601, 20201001, 100e6]])
    twice = {"market_cap": pytest.approx(2.0), "shares_outstanding": pytest.approx(2.0)}
    assert told("X", 20200701, 400.0 * 50, 400.0, 50, {}, None, close=100.0) == twice
    # ⛔ today's shares of a shell company go with the chart's price, which is of today's shares: one for two since
    shell = {**stock(9.0, 40.0), asof_money.SHELL: 1}
    assert told("ZZZZ", 20210702, 10.0 * 64, 10.0, 64, shell, None, close=20.0)["market_cap"] == pytest.approx(1.25)


def test_m23_the_splits_since_a_merger(monkeypatch):
    monkeypatch.setitem(asof_money.mergers(), "X", [[20200601, 20201001, 100e6]])
    split = [("2020-08-31", 4.0), ("2020-05-29", 7.0)]                   # the one before it is in the number
    before, after = told("X", 20200701, 400.0 * 50, 400.0, 50, {}, [(int(d.replace("-", "")), r) for d, r in split], close=100.0), \
        told("X", 20200915, 100.0 * 200, 100.0, 200, {}, [(int(d.replace("-", "")), r) for d, r in split])
    assert before == after == {"market_cap": pytest.approx(2.0), "shares_outstanding": pytest.approx(2.0)}
    # at the price paid where the chart's is off by a spin-off since
    assert told("X", 20200701, 400.0 * 50, 400.0, 50, {}, [(20200831, 4.0)], close=80.0) == before


def test_m23_a_company_without_a_size_has_the_one_its_merger_made(monkeypatch):
    """Whatever its share has lost since, and the more for a stock today's row says nothing of."""
    rows = {**REBUILT, "AAPL": {c: 470.0 if c == "price" else v for c, v in REBUILT["AAPL"].items() if c != "market_cap"}}
    monkeypatch.setattr(asof_money, "_declared", lambda tickers: {t: [(DAY + 5, 2.0), (DAY - 5, 3.0)] for t in tickers})
    monkeypatch.setitem(asof_money.mergers(), "AAPL", [[DAY - 1, DAY + 1, 10e9]])
    fallen = {asof_money.SHARES: 15e9, asof_money.PRICE: 1.0}
    for statics in ({}, {"AAPL": fallen}):
        assert read(rows, statics=statics)["AAPL"]["market_cap"] == pytest.approx(235.0 * 20e9)
    dearer = {**rows, "AAPL": {**rows["AAPL"], "price": 520.0}}                    # a spin-off since took a tenth off the chart, not off that day's size
    assert read(dearer, statics={})["AAPL"]["market_cap"] == pytest.approx(520.0 * 10e9)
    monkeypatch.setitem(asof_money.mergers(), "AAPL", [])
    assert read(rows, statics={})["AAPL"]["market_cap"] is None is read(rows, statics={"AAPL": fallen})["AAPL"]["market_cap"]
    assert asof_money.on_record(20250616) >= {"COF", "RKT", "SKYD"} and not asof_money.on_record(20250616) & {"SNN", "CVE", "BAC"}
    assert "BCS" in asof_money.on_record(20251231) and "BCS" not in asof_money.on_record(20260102)                     # to the last day it says something of
    assert not asof_money.on_record(20270101) and asof_money.on_record(20261231) == {t for t, said in asof_money.REPORTED.items() if said[-1][0] == 20261231}


def test_m23_a_day_looks_at_the_companies_that_had_just_merged(monkeypatch):
    asked = []

    def prices(tickers, sessions):
        asked.append(set(tickers))
        return closes(tickers, sessions)
    monkeypatch.setattr(asof_money, "_declared", lambda tickers: dict.fromkeys(tickers, []))
    was = read(statics={})
    monkeypatch.setitem(asof_money.mergers(), "AAPL", [[DAY - 1, DAY, 9e9], [DAY, DAY + 1, 30.2 * B]])
    got = read(statics={}, with_closes=prices)
    assert set().union(*asked) == {"AAPL"} and {c for c, v in got["AAPL"].items() if v != was["AAPL"][c]} == {"market_cap", "shares_outstanding"}
    assert got["AAPL"]["market_cap"] == pytest.approx(235.0 * 30.2 * B) and got["AAPL"]["shares_outstanding"] == pytest.approx(30.2 * B)
    assert {t: v for t, v in got.items() if t != "AAPL"} == {t: v for t, v in was.items() if t != "AAPL"}
    assert read(statics={}, source="nightly")["AAPL"]["market_cap"] == REBUILT["AAPL"]["market_cap"]         # a night of our own knew it
    for not_yet in ([[DAY + 1, DAY + 2, 30e9]], [[DAY - 1, DAY, 30e9]]):
        asked.clear()
        monkeypatch.setitem(asof_money.mergers(), "AAPL", not_yet)
        assert read(statics={}, with_closes=prices)["AAPL"] == was["AAPL"] and not any(asked)


@pytest.mark.parametrize("ticker, session, millions", [
    ("CVE", 20170405, None), ("CVE", 20170501, 1020.8), ("CVE", 20170517, 1228.8), ("CVE", 20180216, None), ("CVE", 20210701, 2017.4),
    ("BAC", 20090302, 6400), ("BAC", 20090601, 7650), ("BAC", 20090730, 8650), ("BAC", 20090810, None), ("AER", 20211101, 244.9), ("AIG", 20110114, 1795.5),
    ("BETR", 20240918, 15.136302), ("RZLV", 20240918, 172.182769), ("SUPN", 20261101, None), ("SUPN", 20261207, 207.7),
    ("UP", 20231114, 166.804525), ("UP", 20231115, 697.321492), ("UP", 20240307, None), ("MCHB", 20250916, 230.966671), ("ABTC", 20251003, 927.604994),
    ("DRS", 20221128, 260.5), ("KRRO", 20231102, None), ("KRRO", 20231201, 401.0975), ("AAPL", 20210701, None)])
def test_m23_which_of_its_mergers_a_day_is_after(ticker, session, millions):
    window = asof_money.just_merged(ticker, session)
    assert window is None if millions is None else window[2] == pytest.approx(millions * 1e6, abs=0.5)


def test_m23_the_file_says_of_each_from_when_to_when_and_how_many():
    held = json.loads(asof_money.MERGERS.read_text(encoding="utf-8"))
    assert held.pop("_about").startswith("Days on which a company's filings did not yet say")
    shells, trusts = held.pop("_shells"), held.pop("_held")
    assert held == asof_money.mergers() and len(held) > 450 and shells == asof_money.shells() and len(shells) > 160
    date = lambda d: datetime.date(d // 10000, d // 100 % 100, d % 100)
    assert all(t == t.upper() and days == sorted(set(days)) and all(20051201 < d <= 20261231 and date(d) for d in days) for t, days in shells.items())
    assert shells["HIMS"] == [20210120] and shells["PL"] == [20211207]
    assert trusts == asof_money.held() and len(trusts) > 270 and not set(trusts) & set(asof_money.REPORTED)
    for ticker, said in trusts.items():
        days = [d for d, _n in said]
        assert ticker == ticker.upper() and days == sorted(set(days)) and all(20120101 < d <= 20261203 and date(d) for d in days), ticker
        assert all(5e5 < n < 3e8 for _d, n in said) and max(n for _d, n in said) < 1.15 * said[0][1], ticker         # the public only ever takes money back
    assert trusts["CTEV"] == [[20201007, 138010000]] and trusts["OKLO"][-3:] == [[20231230, 61720000], [20231231, 40990000], [20240508, 41000000]]
    for ticker, windows in held.items():
        assert ticker == ticker.upper() and windows, ticker
        assert all(len(w) == 3 and 20060101 < w[0] < w[1] <= 20261231 and 1e6 < w[2] < 2e10 for w in windows), ticker      # from then on our own nights
        assert all(0 < (date(b) - date(a)).days < 450 for a, b, _n in windows), ticker
        assert all(b <= c for (_a, b, _n), (c, _d, _m) in zip(windows, windows[1:])), ticker


def test_m23_a_build_without_the_file_answers_as_before(tmp_path, monkeypatch):
    broken = tmp_path / "broken.json"
    broken.write_text("{", encoding="utf-8")
    for path in (tmp_path / "none.json", broken):
        asof_money.mergers.cache_clear()
        asof_money.shells.cache_clear()
        asof_money.held.cache_clear()
        with monkeypatch.context() as m:
            m.setattr(asof_money, "MERGERS", path)
            assert asof_money.mergers() == {} == asof_money.shells() == asof_money.held() and asof_money.just_merged("COF", 20250616) is None and read(statics={})["AAPL"]["market_cap"]
        asof_money.mergers.cache_clear()
        asof_money.shells.cache_clear()
        asof_money.held.cache_clear()
    assert asof_money.just_merged("COF", 20250616) and asof_money.shells() and asof_money.held()


@pytest.mark.parametrize("ticker, session, splits, price, count, right", [
    ("CHPT", 20201210, [], 38.5, 278.0, 39.35), ("CHPT", 20210225, [], 30.0, 300.0, 36.67), ("CHPT", 20210226, [], 30.0, 300.0, None),       # to the day before
    ("CHPT", 20200326, [(20250728, 0.05)], 9.7, 9.9, 39.45), ("CTEV", 20200818, [], 10.4, 1100.0, 138.01), ("CTEV", 20201008, [], 10.0, 667.0, None),
    ("OKLO", 20231229, [], 10.6, 61.7, None), ("OKLO", 20231231, [], 10.6, 61.7, 40.99), ("OKLO", 20231231, [], 10.6, 53.2, None),           # who took their money back
    ("LION", 20220311, [], 9.8, 15.6, 93.85), ("LION", 20220311, [], 9.8, 72.3, None), ("LION", 20220311, [], 9.8, 72.1, 93.85),
    ("LION", 20220311, [], 9.8, 121.9, None), ("LION", 20220311, [], 9.8, 122.1, 93.85), ("KYIV", 20250813, [], 10.0, 231.0, 29.02)])
def test_m26_a_shells_days_by_the_money_it_held(ticker, session, splits, price, count, right):
    """What it had until it became a business, where the size is 1.3 times off it: that of the business, or its founders' alone."""
    since = math.prod(ratio for day, ratio in splits)                       # the chart's price is on today's shares, the row's is not
    got = told(ticker, session, price * count, price, count, stock(8.0, 400.0), splits, close=price / since)
    if right is None:
        assert got is None or not asof_money.reported(ticker, session, splits)
        return
    assert got["market_cap"] == got["ps"] == got["shares_outstanding"] == pytest.approx(right / count, rel=2e-3)
    assert got["book_value_ps"] == pytest.approx(count / right, rel=2e-3) and got["eps_ttm"] == 1.0


def test_m26_a_report_goes_before_the_money_and_each_has_its_own_bound(monkeypatch):
    near = lambda ticker, *days: [asof_money.within(ticker, day) for day in days]
    assert near("CHPT", 20190930, 20210225, 20210226) == [1.3, 1.3, 1.1] and near("AMC", 20210701) == near("AAPL", DAY) == [1.1]
    assert asof_money.on_record(20201210) >= {"CHPT", "RKLB", "AMC"} and not asof_money.on_record(20210226) & {"CHPT", "CTEV"}
    assert asof_money.reported("CHPT", 20201210, []) == pytest.approx(39.35e6, rel=1e-3) and asof_money.reported("CHPT", 20210226, []) is None
    monkeypatch.setitem(asof_money.held(), "AMC", [[20240101, 5e6]])
    assert near("AMC", 20210701) == [1.1] and asof_money.reported("AMC", 20210701, []) > 5e8
    monkeypatch.setitem(asof_money.REPORTED, "CHPT", [(20210225, 50e6)])
    assert near("CHPT", 20201210) == [1.1] and asof_money.reported("CHPT", 20201210, []) == 50e6


def test_m26_a_scan_of_a_shells_day(monkeypatch):
    monkeypatch.setattr(asof_money, "_declared", lambda tickers: dict.fromkeys(tickers, []))
    was = read()["AAPL"]
    monkeypatch.setitem(asof_money.held(), "AAPL", [[DAY, 1e9]])
    got = read()["AAPL"]
    assert got["market_cap"] == pytest.approx(CHART["AAPL"] * 1e9) and was["market_cap"] > 10 * got["market_cap"]
    empty = {**REBUILT, "AAPL": {**REBUILT["AAPL"], "market_cap": None}}
    assert read(empty)["AAPL"]["market_cap"] == pytest.approx(CHART["AAPL"] * 1e9)
    monkeypatch.setitem(asof_money.held(), "AAPL", [[DAY - 1, 1e9]])
    assert read()["AAPL"] == was


def test_m27_a_company_by_the_covers_of_its_own_reports(monkeypatch):
    """From the first of them to the last; a company on record elsewhere only after that."""
    monkeypatch.setitem(asof_money.covers(), "NEW", [[[20230315, 7e6], [20230810, 8e6]], [[20250808, 1.6e6], [20251110, 2.4e6], [20260327, 2.1e6]]])
    at = lambda session, splits=(): asof_money.reported("NEW", session, list(splits))
    assert [at(d) for d in (20250807, 20250808, 20251110, 20260327, 20260328)] == [None, 1.6e6, 2.4e6, 2.1e6, None] and 1.6e6 < at(20250916) < 2.4e6
    assert at(20250808, [(20260224, 0.1), (20250627, 0.1)]) == pytest.approx(1.6e5) and at(20260327, [(20260224, 0.1)]) == 2.1e6
    assert at(20230315) == 7e6 and at(20230810) == 8e6 and at(20230314) is None is at(20230811) is at(20240501)      # a stretch says nothing of the next
    on = lambda session: "NEW" in asof_money.on_record(session)
    assert [on(d) for d in (20230810, 20240501, 20250807, 20250808, 20260327, 20260328)] == [True, False, False, True, True, False] and asof_money.within("NEW", 20250916) == 1.1
    # Interactive Strength in September 2025: 157 million shares by another vendor, at $3.66
    known = stock(3.0, 60.0)
    got = told("NEW", 20250916, 3.66 * 157.4, 3.66, 157.4, known)
    assert [got[c] for c in ("market_cap", "shares_outstanding", "ps")] == [pytest.approx(at(20250916) / 157.4e6)] * 3 and got["revenue_ps"] == pytest.approx(157.4e6 / at(20250916))
    assert told("NEW", 20250807, 3.66 * 157.4, 3.66, 157.4, known) is None is told("NEW", 20250808, 3.66 * 1.6, 3.66, 1.6, known)
    # a company that began as a shell: by its money until then, by its covers after; and by REPORTED as long as that says something
    monkeypatch.setitem(asof_money.held(), "NEW", [[20250901, 9e6]])
    assert at(20250807) == at(20250901) == 9e6 and at(20251110) == 2.4e6 and asof_money.within("NEW", 20250901) == 1.3 and asof_money.within("NEW", 20250902) == 1.1
    monkeypatch.setitem(asof_money.REPORTED, "NEW", [(20251001, 5e6)])
    assert at(20250916) == 5e6 and 1.6e6 < at(20251002) < 2.4e6


def test_m27_a_scan_of_such_a_day(monkeypatch):
    """The figures come from the covers; a stock whose row says the same costs no look at its chart."""
    asked = []

    def prices(tickers, sessions):
        asked.extend(tickers)
        return closes(tickers, sessions)
    monkeypatch.setattr(asof_money, "_declared", lambda tickers: dict.fromkeys(tickers, []))
    was = read(statics={}, with_closes=prices)["AAPL"]
    assert not asked
    held, price = was["market_cap"], REBUILT["AAPL"]["price"]
    for by, looks in ((1.0, 0), (1.09, 0), (1 / 1.09, 0), (3.0, 1), (0.2, 1)):
        asked.clear()
        monkeypatch.setitem(asof_money.covers(), "AAPL", [[[DAY, by * held / price]]])
        got = read(statics={}, with_closes=prices)["AAPL"]
        assert asked == ["AAPL"] * looks and (got == was if not looks else got["market_cap"] == pytest.approx(CHART["AAPL"] * by * held / price)), by
    monkeypatch.setitem(asof_money.covers(), "AAPL", [[[DAY - 1, 1e9]]])
    assert read(statics={})["AAPL"] == was
    # a missing size is theirs too, and their own word needs no witness
    empty = {**REBUILT, "AAPL": {**REBUILT["AAPL"], "market_cap": None}}
    monkeypatch.setattr(asof_money, "believable", lambda *a: False)
    for said, size in (([[[DAY, 1e9]]], pytest.approx(CHART["AAPL"] * 1e9)), ([[[DAY - 1, 1e9]]], None)):
        monkeypatch.setitem(asof_money.covers(), "AAPL", said)
        assert read(empty, statics={"AAPL": {**stock(CHART["AAPL"], 1000), asof_money.PRICE: CHART["AAPL"]}})["AAPL"]["market_cap"] == size


def test_m27_a_day_before_the_chart_of_today_begins(monkeypatch):
    """Caesars was another company until July 2020, and the chart of its ticker begins there: by the price paid, and by the splits since."""
    none, price = (lambda tickers, sessions: {}), REBUILT["AAPL"]["price"]
    was = read(statics={}, with_closes=none)["AAPL"]
    empty = {**REBUILT, "AAPL": {**REBUILT["AAPL"], "market_cap": None}}
    for splits in ([], None, [(DAY + 10000, 0.1)]):
        monkeypatch.setattr(asof_money, "_declared", lambda tickers: {} if splits is None else dict.fromkeys(tickers, splits))
        with monkeypatch.context() as m:
            m.setitem(asof_money.covers(), "AAPL", [[[DAY, 3e9]]])
            for rows in (REBUILT, empty):
                assert read(rows, statics={}, with_closes=none)["AAPL"]["market_cap"] == pytest.approx(price * 3e9), splits
        assert read(statics={}, with_closes=none)["AAPL"] == was and read(empty, statics={"AAPL": stock(CHART["AAPL"], 1000)}, with_closes=none)["AAPL"]["market_cap"] is None
    # one with neither, and the shell a company was, whose money tells nothing without a chart
    monkeypatch.setitem(asof_money.covers(), "AAPL", [[[DAY, 3e9]]])
    assert read({**REBUILT, "AAPL": {**REBUILT["AAPL"], "market_cap": None, "price": None}}, statics={}, with_closes=none)["AAPL"]["market_cap"] is None
    shell = {**stock(10.0, 130.0), asof_money.SHELL: 1}
    assert asof_money.correction("X", DAY, 1e9, 10.0, 1e8, None, None, shell, []) is None
    assert asof_money.correction("AAPL", DAY, 1e9, 10.0, 1e8, None, None, shell, [])["market_cap"] == pytest.approx(30.0)
    assert asof_money.on_todays(20.0, None, [(DAY + 10000, 0.1)], DAY) == (pytest.approx(200.0),) and asof_money.on_todays(None, 9.0, [], DAY) == (9.0,)


@pytest.mark.parametrize("value, price, count, splits, known, stands", [
    (3.0 * B, 30.0, 100e6, [], {}, True), (3.0 * B, 30.0, None, [], {}, True), (3.4 * B, 30.0, None, [], {}, False), (3.0 * B, 30.0, 80e6, [], {}, False),
    (3.0 * B, 30.0, 80e6, [], {asof_money.RECEIPT: 1}, True), (3.0 * B, 30.0, 100e6, None, {}, False), (None, 30.0, 100e6, [], {}, False), (3.0 * B, None, 100e6, [], {}, False),
    (3.0 * B, 30.0, 100e6, [(20250901, 0.1)], {}, True), (3.0 * B, 30.0, 100e6, [(20250807, 0.1)], {}, True), (3.0 * B, 30.0, 100e6, [(20250808, 0.1)], {}, True)])
def test_m27_a_stock_that_stands_as_recorded(value, price, count, splits, known, stands, monkeypatch):
    monkeypatch.setitem(asof_money.covers(), "NEW", [[[20250808, 100e6]]])
    assert asof_money.as_recorded("NEW", 20250808, value, price, count, known, splits) is stands
    assert not asof_money.as_recorded("NEW", 20250809, value, price, count, known, splits)                     # the covers say nothing of it


def test_m27_the_file_of_covers():
    held = json.loads(asof_money.COVERS.read_text(encoding="utf-8"))
    assert set(held) == {"_about", "shares"} and "data.sec.gov" in held["_about"] and held["shares"] == asof_money.covers() and len(held["shares"]) > 300
    for ticker, stretches in held["shares"].items():
        days = [d for said in stretches for d, _n in said]
        assert ticker == ticker.upper() and stretches and all(len(said) > 1 for said in stretches) and days == sorted(set(days)), ticker
        assert all(20060103 <= d <= 20261231 and datetime.date(d // 10000, d // 100 % 100, d % 100) for d in days) and all(5e3 < n < 3e10 for said in stretches for _d, n in said), ticker


@pytest.mark.parametrize("ticker, day, millions, splits", [
    ("BCS", 20090401, 2400.9, []), ("BCS", 20130920, 3209.0, []), ("BCS", 20150107, 4126.0, []),        # its rights issue of October 2013 came in five years at once
    ("WIT", 20120613, 2459.6 * 2 * 4 / 3 * 2, [(20170622, 2.0), (20190315, 4 / 3), (20241211, 2.0)]),    # counts that left their line for a few weeks each year
    ("RTO", 20190806, 368.9, []), ("PUK", 20100601, 1268.9, []), ("CCU", 20140509, 184.75, []), ("AEM", 20150630, 215.9, []), ("KB", 20091008, 343.0, []),
    ("E", 20180503, 1795.6, []), ("HMC", 20181101, 1776.8, []), ("TM", 20150717, 1578.0, []),             # today's count between two filed ones
    ("FHN", 20060502, 125.8, []), ("LAD", 20210720, 30.24, []), ("MU", 20100920, 994.7, []), ("TROX", 20151015, 115.6, []), ("VNET", 20240315, 259.7, []),
    ("BHP", 20070716, 2857.0, []), ("BHP", 20150527, 2661.5, []), ("BHP", 20190109, 2528.5, []),          # the buyback of December 2018 in one day
    ("HDB", 20230630, 1864.0, []), ("HDB", 20230808, 2513.5, []), ("AUR", 20211116, 1124.0, []), ("PGY", 20220804, 667.0, []),          # from the day of the merger on
    ("GSK", 20210415, 2522.5 * 0.8, [(20220722, 0.8)]),                                                 # without the shares it holds itself, as today's
    ("SMMT", 20150318, 12.22, []), ("SMMT", 20191202, 32.1, []), ("SMMT", 20200109, 67.2, []),           # receipts of five ordinary shares each until it moved home
    ("AIOT", 20060103, 7.86, []), ("AIOT", 20140314, 12.2, []), ("AIOT", 20191014, 29.6, []),             # before October 2019 its reports stand under its predecessor's number
    ("BNED", 20240530, 53.156, []), ("BNED", 20240617, 26.2, []), ("NMM", 20211101, 30.197, []), ("AMRO", 20261120, 29.4, []), ("SPCE", 20190605, 86.25, []),
    ("YAAS", 20250620, 24.6 * 0.0125 / 30, [(20250930, 0.0125), (20260730, 0.2), (20261127, 1 / 6)]),    # the new shares came in one day, in July
    ("PLUG", 20210119, 468.3, []), ("PLUG", 20210210, 500.7, []), ("CORZ", 20240705, 187.9, []), ("CORZ", 20240723, 256.8, []),          # a placement, or a conversion, on the day it closed
    ("NAKA", 20250812, 7.606, []), ("NAKA", 20250828, 427.1, []), ("ORBS", 20250828, 3.045, []), ("ORBS", 20250916, 187.1, []), ("BNC", 20250812, 43.0, []),
    ("HPP", 20250620, 379.0, []), ("USAS", 20250114, 597.0, []), ("EU", 20230306, 143.3, []), ("NKTR", 20260220, 28.69, []), ("CUZ", 20130820, 189.7, []),
    ("SENS", 20210127, 377.9, []), ("DNTH", 20240215, 29.35, []), ("VERA", 20230110, 44.26, []), ("ZOOZ", 20250910, 14.6, []), ("BWMX", 20200615, 34.45, []),
    ("DOYU", 20200109, 327.52, []), ("RTO", 20221221, 503.96, []), ("LPL", 20241224, 1000.0, []), ("HCM", 20220107, 172.91, [["2019-05-30", 10.0]]), ("RELX", 20190109, 1961.0, []), ("SF", 20110609, 53.72, []), ("GILT", 20251121, 64.5, []), ("QTTB", 20260604, 23.74, []), ("SGMT", 20240130, 30.39, []), ("RZLT", 20211029, 15.44, []), ("RZLT", 20250429, 85.0, []), ("QMCO", 20220422, 91.0, []), ("ACR", 20260813, 13.45, []), ("PCVX", 20221031, 77.9, []), ("NRIX", 20251121, 101.7, []), ("DKNG", 20191120, 50.0, []), ("RNW", 20210520, 43.1, []), ("OSW", 20180615, 41.25, []), ("RDAG", 20250812, 37.5, []),       # a blank-check company is not yet the business it buys, and has two classes
    # without a size, or with one of $900 million to $3.5 billion where it was worth less than thirty
    ("UGP", 20121026, 535.3, []), ("YDKG", 20081216, 65.94, []), ("GPUS", 20200615, 5.97, []), ("IMNN", 20120416, 33.46, []), ("SVRE", 20250411, 0.62, []), ("FRGT", 20211201, 7.32, []),
    # receipts whose reports give no total: a tenth to a fiftieth of them, the ratio of the programme taken off twice, or a unit of two shares counted as two
    ("CMCM", 20150814, 137.5, []), ("CMCM", 20220901, 144.4, []), ("CMCM", 20220902, 28.88, []), ("BNR", 20210108, 103.8, []), ("BNR", 20240515, 10.24, []), ("XYF", 20190910, 157.6, []), ("XYF", 20201119, 53.83, []),
    ("IH", 20210604, 53.3, []), ("COE", 20190726, 20.62, []), ("COE", 20240705, 5.79, []), ("ANL", 20240321, 37.08, []), ("ANL", 20260417, 64.4, []), ("SY", 20200406, 105.9, []), ("FEDU", 20180925, 48.13, []), ("TC", 20191030, 74.5, []),
    ("MSC", 20210927, 92.59, []), ("TOUR", 20150422, 62.88, []), ("TOUR", 20250725, 113.0, []), ("VNET", 20110609, 56.0, []), ("TAL", 20210909, 644.3, []), ("BLTE", 20260115, 39.34, []), ("BSBR", 20130906, 3787.0, []), ("BSBR", 20250603, 3732.0, []),
    ("HZN", 20261124, 136.72, []), ("AVZO", 20261123, 104.2, []), ("MTRI", 20261124, 58.3, []),                                                                 # from the first day of the merged company
    # reports once a year: a buyback, a takeover paid in shares or an offering of the year was not in them; or a class that owns a part was left out
    ("WIX", 20260310, 59.0, []), ("WIX", 20260407, 41.6, []), ("MNDY", 20260630, 42.2, []), ("HBM", 20260624, 442.3, []), ("BAP", 20191231, 79.5, []), ("ONON", 20241231, 323.8, []), ("GFL", 20260917, 436.5, []),
    ("NBIS", 20260930, 292.9, []), ("AIIR", 20260518, 160.4, []), ("ERIE", 20250410, 52.29, []), ("BTE", 20260930, 684.8, []), ("MLCO", 20261103, 360.0, []), ("SA", 20251231, 105.0, []), ("EXK", 20250502, 289.0, []),
    ("DCBO", 20260630, 25.05, []), ("ALVO", 20260625, 356.0, []), ("AAUC", 20260917, 140.4, []),
    ("ZJYL", 20260813, 78.43, []), ("ZJYL", 20260924, 154.4, []), ("NMG", 20260518, 329.1, []), ("PSNY", 20260130, 86.0, []), ("PSNY", 20260720, 156.7, []), ("RZLV", 20260203, 399.6, []), ("SOPH", 20260623, 81.5, []),
    ("SWBI", 20261105, 53.98, []), ("NGEN", 20260604, 105.1, []), ("DRUG", 20260115, 9.75, []), ("NYXH", 20260623, 100.1, []), ("ODD", 20260831, 46.1, []), ("EGG", 20260301, 28.0, []), ("VRSA", 20261005, 32.24, []),
    ("TRLV", 20261103, 170.6, []), ("TRLV", 20210108, 119.8, []), ("SLGL", 20260601, 3.33, []), ("OGG", 20260817, 308.2, []),
    # weeks to years without a number or with a wrong one: a year between two reports, first weeks, a former ticker's days (whose price is now the one paid), and the rebuilt days of December
    ("CMCT", 20170201, 84.05, []), ("CMCT", 20190301, 43.79, []), ("UP", 20210817, 245.6, []), ("SPCX", 20260623, 13140.0, []), ("SPCX", 20261124, 13581.0, []), ("GOOG", 20140331, 336.7, []), ("LYFT", 20190405, 284.9, []), ("ROOT", 20201116, 250.4, []),
    ("ATRO", 20240603, 34.9, []), ("ATRO", 20260728, 43.07, []), ("HSAI", 20251010, 154.9, []), ("LANV", 20240111, 145.0, []), ("AUTL", 20211221, 90.9, []), ("SEG", 20240808, 5.522, []), ("DFDV", 20250916, 26.8, []), ("EVTL", 20230110, 214.4, []),
    ("AGIG", 20130820, 52.18, []), ("AGIG", 20200720, 87.01, []), ("AUC", 20210407, 49.8, []), ("SUPN", 20190424, 729.2, []), ("HIND", 20211029, 17.65, []), ("RYM", 20240501, 13.8, []), ("PCG", 20210727, 1985.4, []),
    ("GFL", 20261209, 436.5, []), ("NBIS", 20261221, 292.9, []), ("BSBR", 20261207, 3744.0, []), ("CAN", 20261209, 29.82, []),
    ("GOSS", 20190220, 65.6, []), ("RLYB", 20210805, 32.13, []), ("CLVT", 20181029, 86.25, []), ("KPLT", 20200615, 31.43, []),                                # first weeks, and the days before a merger
    # a twentieth or so of the right number on all days before a reverse split of September 2026, which the source counts twice
    ("VWAV", 20260115, 17.5, []), ("VWAV", 20261020, 14.2, []), ("GAUZ", 20240826, 18.59, []), ("GAUZ", 20260911, 1.143, []), ("NCT", 20250509, 26.57, []), ("AGRZ", 20251114, 21.76, []), ("DLXY", 20250814, 16.35, []),
    ("NRSN", 20250306, 23.6, []), ("NRSN", 20260917, 1.903, []), ("MGN", 20251103, 16.25, []), ("FBGL", 20250306, 13.5, []), ("FBGL", 20261021, 1.35, []), ("EPOW", 20210310, 22.55, []), ("OMSW", 20230427, 18.15, []), ("OMH", 20250502, 2.359, []),
    # the shares of a merger, a conversion or a large offering, from the day it closed on
    ("SVC", 20260414, 647.2, []), ("SUIG", 20250806, 82.05, []), ("RDNW", 20211117, 14.77, []), ("RDNW", 20220322, 16.02, []), ("CTOR", 20240924, 71.55, []), ("PNBK", 20250410, 73.72, []), ("XBP", 20250808, 117.5, []),
    ("NXTT", 20260330, 76.26, []), ("RDGT", 20260330, 133.1, []), ("GAME", 20240315, 30.31, []), ("ELDN", 20210115, 14.28, []), ("TOON", 20200603, 90.7, []), ("XTNT", 20201015, 71.6, []), ("LSTA", 20210301, 59.5, []),
    ("IKT", 20210701, 25.13, []), ("SCWO", 20210601, 97.4, []), ("AIFA", 20191014, 23.18, []), ("BIOX", 20190405, 36.12, []), ("ALTG", 20200303, 29.51, []), ("XFOR", 20190320, 6.7, []), ("RNAC", 20190405, 44.8, []),
    ("ABEO", 20141120, 16.46, []), ("VRDN", 20161014, 10.79, []), ("VRDN", 20161115, 0.7193, []), ("CRDF", 20120104, 64.5, []), ("SMBK", 20120615, 6.5, []), ("SMBK", 20150910, 22.93, []), ("AEMD", 20080808, 45.5, []),
    ("EJH", 20231222, 15.52, []), ("EJH", 20240718, 85.44, []),                                                                                                  # its covers give the shares at the end of its year, not at the filing
    # the number that goes with the price under the company's own former ticker (AMB Property until the merger of June 2011)
    ("PLD", 20110418, 169.5, []), ("PLD", 20110615, 423.7, []), ("RILY", 20080930, 51.75, []),
    # an offering or a conversion that reached the source a quarter late, 2009 to 2011
    ("STWD", 20110104, 70.94, []), ("SBCF", 20091201, 52.69, []), ("SBCF", 20100802, 93.39, []), ("NOVT", 20100914, 99.93, []), ("NOVT", 20110308, 33.35, []), ("DX", 20110201, 30.36, []), ("HAFC", 20100802, 151.2, []),
    ("FBP", 20101018, 319.6, []), ("FBP", 20110315, 21.3, []), ("HRTX", 20110714, 199.7, []), ("GRBK", 20110315, 103.2, []), ("SRXH", 20210617, 66.03, []), ("SRXH", 20210714, 29.39, []), ("DMRA", 20201116, 25.26, []), ("RNAZ", 20260817, 16.97, []),
    # years at today's shares, at a tenth, or at eight or twenty-five times the number
    ("BANC", 20080115, 4.357, []), ("BANC", 20110201, 9.87, []), ("BANC", 20110705, 11.6, []), ("CMCT", 20070601, 10.75, []), ("SLNH", 20071015, 38.23, []), ("SLNH", 20091015, 4.786, []), ("HROW", 20100315, 15.8, []),
    ("DOMH", 20080815, 14.29, []), ("DOMH", 20110601, 2.5625, []), ("DOMH", 20121008, 0.208, []), ("CZFS", 20080815, 2.833, []), ("CZFS", 20150601, 3.029, []),
    # a stock dividend of a twenty-fifth or a twentieth every year, which only one of the two lists of splits has
    ("LARK", 20120601, 2.783, []), ("LARK", 20180601, 4.126, []), ("HWBK", 20070601, 4.17, []), ("HWBK", 20160801, 5.631, []), ("FNRN", 20080815, 8.611, []),
    ("SFST", 20080115, 2.948, []), ("SFST", 20110601, 3.474, []), ("MBBC", 20230801, 2.156, []),
    # outside both of the company's own covers before and after that day, though these two agree
    ("MT", 20220110, 910.9, []), ("LAR", 20210615, 119.9, []), ("CVBF", 20260420, 176.5, []), ("CVBF", 20091201, 106.2, []), ("RGA", 20200515, 61.65, []), ("RGA", 20200615, 67.85, []), ("IMTX", 20230201, 76.67, []),
    ("ARIS", 20250110, 171.0, []), ("FJET", 20260226, 44.04, []), ("PDYN", 20250310, 35.4, []), ("ADMA", 20180131, 45.31, []), ("ADMA", 20180618, 45.99, []), ("VZLA", 20230301, 207.6, []), ("CITR", 20260210, 18.93, []),
    ("PRE", 20251215, 16.7, []), ("BHB", 20140615, 5.918, []), ("GTBP", 20210303, 20.44, []), ("GTBP", 20210714, 28.8, []), ("HIND", 20211215, 18.0, []), ("HIND", 20220901, 23.0, []), ("ASMB", 20160601, 17.23, []),
    ("RNAC", 20180415, 22.37, []), ("BON", 20220315, 8.363, []), ("WORX", 20190603, 6.61, []), ("RKTO", 20210415, 23.02, []), ("TOON", 20160115, 11.09, []), ("MTVA", 20170110, 9.272, []), ("LSTA", 20110915, 101.7, []),
    # over all years of the finished rebuild once more: the companies' own covers and balance sheets, day by day around splits, mergers and offerings
    ("AGPU", 20260119, 4.368, []), ("AGPU", 20261202, 13.65, []), ("ASMB", 20120804, 12.93, []), ("ASMB", 20131010, 20.67, []), ("ASMB", 20150920, 17.21, []), ("ASMB", 20170501, 17.34, []), ("ASMB", 20180331, 20.33, []),
    ("ASMB", 20190322, 25.58, []), ("ASMB", 20200130, 32.58, []), ("AZIO", 20190306, 72.82, []), ("AZIO", 20211110, 294.3, []), ("AZIO", 20231014, 15.16, []), ("AZTR", 20250815, 23.93, []), ("AZTR", 20251001, 5.685, []),
    ("BGMS", 20210518, 9.234, []), ("BGMS", 20251003, 3.583, []), ("BLIV", 20250509, 10.87, []), ("BLNE", 20180329, 5.038, []), ("BON", 20230401, 9.928, []), ("BSIN", 20110112, 27.1, []), ("BSIN", 20220416, 24.88, []),
    ("BTCS", 20161108, 965.8, []), ("BTCS", 20170913, 136.5, []), ("BTCT", 20231028, 1.855, []), ("BTCT", 20250228, 6.853, []), ("CAPR", 20140126, 11.69, []), ("CHGA", 20260602, 12.74, []), ("CHRN", 20260329, 3.563, []),
    ("CHRN", 20260626, 145.4, []), ("CRDL", 20240520, 68.96, []), ("CRDL", 20250108, 82.62, []), ("CYPH", 20260527, 106.7, []), ("CYPH", 20261216, 14.9, []), ("DRUG", 20221119, 17.79, []), ("DSS", 20110721, 19.42, []),
    ("DSS", 20210804, 67.59, []), ("EDSA", 20190407, 5.331, []), ("ESEA", 20200319, 5.6, []), ("FTFT", 20260821, 32.37, []), ("FTFT", 20261007, 8.675, []), ("FURY", 20171224, 78.66, []), ("FURY", 20200705, 108.6, []),
    ("FURY", 20210520, 119.3, []), ("GFAI", 20240306, 9.865, []), ("GIFT", 20240306, 25.53, []), ("GRDX", 20250815, 4.766, []), ("GRDX", 20251224, 4.07, []), ("HELP", 20240625, 760, []), ("HELP", 20241003, 20, []),
    ("IMCC", 20250218, 3.086, []), ("IXHL", 20230315, 59.79, []), ("IXHL", 20240221, 15.87, []), ("KWY", 20111129, 52.45, []), ("LITS", 20130225, 15.02, []), ("MDWD", 20230829, 9.216, []), ("NXTS", 20250901, 39.02, []),
    ("NXTS", 20251229, 2.77, []), ("NXTS", 20260723, 1.462, []), ("NXTS", 20261130, 0.6667, []), ("OGG", 20241028, 104.7, []), ("OGG", 20250125, 136.6, []), ("PAVS", 20201022, 26.42, []), ("PLUG", 20110525, 13.45, []),
    ("PLUG", 20110603, 21.8, []), ("PLUG", 20110712, 22.66, []), ("PRQR", 20180124, 31.92, []), ("PSHG", 20180208, 4.888, []), ("PSHG", 20180821, 10.84, []), ("PSHG", 20200217, 49.25, []), ("PYPD", 20231128, 1.654, []),
    ("RIME", 20260421, 14.65, []), ("SDEV", 20101222, 23.38, []), ("SDEV", 20110719, 28.12, []), ("SDEV", 20251220, 126.1, []), ("SEED", 20181130, 3.196, []), ("SGLY", 20200428, 18.41, []), ("SGLY", 20201024, 4.439, []),
    ("TAOX", 20221207, 6.97, []), ("TOPS", 20140810, 18.97, []), ("TOPS", 20151104, 20.14, []), ("TOPS", 20160426, 2.711, []), ("USAS", 20200921, 108.5, []), ("USAS", 20210901, 150.8, []), ("WHLR", 20240609, 2.834, []),
    ("WHLR", 20240715, 0.5668, []), ("WNW", 20220313, 32.97, []), ("WORX", 20171204, 12.66, []), ("WORX", 20200304, 8.164, []), ("WORX", 20240517, 1.426, []), ("WORX", 20250927, 11.08, []), ("WORX", 20260617, 1.073, []),
    ("WORX", 20260809, 0.08975, []), ("XTIA", 20140203, 28.47, []), ("XTIA", 20140503, 19.47, []), ("ZNB", 20191207, 7.759, []), ("SLTE", 20211023, 40.56, []), ("SLTE", 20221023, 52.06, []), ("SLTE", 20260203, 66.59, []),
    ("TRLN", 20110421, 19.84, []), ("TRLN", 20121021, 25, []), ("TRLN", 20171022, 38.65, []), ("TRLN", 20240419, 375.3, []), ("AMBX", 20211013, 27.58, []), ("AMBX", 20240224, 42.91, []), ("BBBY", 20260722, 95.65, []),
    ("VBNK", 20260413, 32.33, []), ("VBNK", 20261026, 32.27, []), ("FDGX", 20260413, 27, []), ("OBMT", 20171004, 3.811, []), ("OBMT", 20171026, 5, []), ("OBMT", 20190208, 6.449, []), ("OBMT", 20220617, 8.059, []),
    ("TSGB", 20220722, 10.54, []), ("TSGB", 20221007, 17.29, []), ("TSGB", 20240508, 1.641, []), ("ENGY", 20230809, 6.955, []),
    # each side of the day on which a ticker went over to another company, and a company under its former ticker
    ("IR", 20181005, 199, []), ("CZR", 20160110, 46.79, []), ("CZR", 20181124, 77.39, []), ("CZR", 20200704, 98.53, []), ("WES", 20160117, 218.9, []), ("ACH", 20080216, 42.23, []),
    ("ACH", 20180807, 62.11, []), ("ACH", 20261218, 2.564, []),
    # its split of December 2026 was in the count twice; from its own offering on, and to the day before a merger
    ("ACP", 20200511, 13.07, []), ("ACP", 20210527, 18.91, []), ("ACP", 20261124, 125.5, []), ("SBRA", 20100818, 75.18, []), ("SBRA", 20100909, 75.18, []), ("MYN", 20260206, 38.31, []),
    # days under a former ticker that had no size, or one off the covers (Cree, ZAIS Financial, Ambac, Westport, Glowpoint, Ritter, Communications Systems)
    ("WOLF", 20101014, 108.46, []), ("RC", 20130301, 7.971, []), ("OSG", 20160701, 45.08, []), ("AETR", 20161101, 110.11, []), ("TWAV", 20150302, 37.77, []), ("FFR", 20161101, 10.73, []),
    ("SUNE", 20160301, 8.761, []), ("AVX", 20210802, 14.98, []), ("FIEE", 20210811, 45.83, []), ("RIOT", 20120713, 7.7165, []), ("MF", 20240912, 27.0, []),
    # before its receipts took in half as many again (July 2009) it had a fifth fewer than today, which the rule for receipts (PART) had put on those days
    ("RIO", 20060103, 337.5, []), ("RIO", 20071003, 324.3, []), ("RIO", 20090701, 321.3, []),
    # its first weeks after going public had half of its shares
    ("ONCO", 20220321, 11.639, []),
])
def test_m27_a_count_that_had_left_its_line(ticker, day, millions, splits):
    assert asof_money.reported(ticker, day, splits) == pytest.approx(millions * 1e6, rel=0.02)


def test_m27_a_build_without_the_file_answers_as_before(tmp_path, monkeypatch):
    for text in (None, "{", "{}"):
        path = tmp_path / f"{text}.json".replace("{", "a").replace("}", "b")
        if text is not None:
            path.write_text(text, encoding="utf-8")
        asof_money.covers.cache_clear()
        with monkeypatch.context() as m:
            m.setattr(asof_money, "COVERS", path)
            assert asof_money.covers() == {} and read(statics={})["AAPL"]["market_cap"] and asof_money.on_record(20250616) >= {"COF"}
        asof_money.covers.cache_clear()
    assert asof_money.covers()


def test_m24_a_shells_founders_hold_a_part_of_it():
    """30 million shares for the public and 7.5 million for those who founded it, which its filings name apart."""
    known = stock(10.2, 37.5, **{asof_money.SHELL: 1})
    on = lambda count, by=None, known=known: told("GPAC", 20250916, 10.1 * (by or count), 10.1, count, known)
    got = on(30)
    assert all(got[c] == pytest.approx(1.25) for c in SIZED | {"shares_outstanding"}) and got["fcf_yield"] == got["book_value_ps"] == pytest.approx(0.8)
    assert {got[c] for c in ("eps_ttm", "pe_ttm")} == {1.0} and "dividend_yield" not in got
    assert on(37.5) is None is on(32) and on(60) is None                  # whole; as good as whole; before some gave theirs back
    assert on(25.1)["market_cap"] == pytest.approx(37.5 / 25.1) and on(24.9) is None      # it has sold others since
    assert on(30, known=stock(10.2, 37.5)) is None and on(30, by=31) is None              # no shell; a size of another source
    # Twenty One's shell, by the table, whether or not today's row says how many there are
    assert told("XXI", 20250916, 20.0 * 562, 20.0, 562, {asof_money.SHELL: 1})["market_cap"] == pytest.approx(12.8 / 562)


def test_m24_a_shell_by_todays_row(monkeypatch):
    row = {"security_type": "Stock", "price": 10.2, "market_cap": 10.2 * 37.5e6}
    assert asof_money.facts({**row, "industry": "Shell Companies"})[asof_money.SHELL] == 1 and asof_money.SHELL not in asof_money.facts({**row, "industry": "Banks"})
    assert {"industry"} < set(asof_money.READS)
    monkeypatch.setattr(asof_money, "_declared", lambda tickers: dict.fromkeys(tickers, []))
    for shell, millions in (({asof_money.SHELL: 1}, 250), ({}, 200)):
        asked = []
        got = read(statics={"NEW": {asof_money.SHARES: 250e6, **shell}}, with_closes=lambda tickers, sessions: asked.extend(tickers) or closes(tickers, sessions))
        assert got["NEW"]["shares_outstanding"] == pytest.approx(millions * 1e6) and asked == ["NEW"] * bool(shell)      # another is not looked at


def test_m17_between_the_numbers_before_and_after():
    points = [(day("2012-01-01"), 100.0), (day("2014-01-01"), 400.0), (day("2020-01-01"), 500.0)]

    def on(s, known=LARGE, pts=points):
        n = asof_money.count_between(pts, s, known)
        return n and round(n, 1)
    assert on(20130101) == pytest.approx(200.0, abs=0.3) and on(20140101) == 400.0 and on(20061231) == 100.0 and on(20250101) == 500.0
    assert on(20120101) == 100.0 and on(20200101) == 500.0 and on(20130101, pts=[]) is None
    # a company that isn't large today: two that agree, one of them within 800 days
    assert on(20130101, SMALL) is None and on(20160101, SMALL) == pytest.approx(430.9, abs=0.2) and on(20170101, SMALL) is None
    assert on(20160311, SMALL) and on(20160312, SMALL) is None                               # 800 and 801 days after 2014-01-01
    # or one alone within a hundred, and near where they don't agree
    assert on(20200410, SMALL) == 500.0 and on(20200411, SMALL) is None and on(20110923, SMALL) == 100.0 and on(20110922, SMALL) is None
    assert on(20120410, SMALL) == pytest.approx(121.0, abs=0.3) and on(20120411, SMALL) is None
    twice = [(day("2012-01-01"), 100.0), (day("2014-01-01"), 199.0)]
    assert on(20130101, SMALL, twice) and on(20130101, SMALL, [twice[0], (twice[1][0], 200.0)]) is None


def _standing(session, *filed, now=19e6, night=20270101, close=10.0, last=10.0, traded=1000.0, **known):
    """`asof_money.standing`, a filed number being (day, number) or (day, number, the close then)."""
    numbers = [(d, n, *(c or (10.0,))) for d, n, *c in filed] + [(night, now, last)]
    n = asof_money.standing(numbers, session, close, traded, {asof_money.SHARES: now, **known})
    return n and round(n, 1)


def test_m22_between_two_numbers_the_nearer_one_stands():
    """AEHL, a report a year: 9,300 of today's shares at the end of 2024 and 47,710 nine months later, where today's 19 million stood in."""
    on, year = _standing, ((20231231, 800.0), (20241231, 9326.0), (20250930, 47710.0))
    assert on(20241231, *year) == 9326.0 == on(20250516, *year) and on(20250517, *year) == 47710.0                 # 136 days after the one, 137 before the other
    assert on(20240701, *year) == 800.0 and on(20240702, *year) == 9326.0
    # of one size: between them by time; and today's is the last of them: Navitas, whose last filed number is of August 2024
    assert on(20250801, year[1], (20250930, 14000.0)) == pytest.approx(12804.2, abs=0.1)
    assert on(20251022, (20240805, 183.6e6), now=269.5e6, night=20261229) == pytest.approx(222.0e6, rel=0.01)
    # one said more than 550 days ago says nothing, nor a later one alone of more than a hundred days after
    assert on(20260704, year[1], night=20290101) == 9326.0 and on(20260705, year[1], night=20290101) is None
    assert on(20260705, year[1], (20261013, 5e6)) == 5e6 and on(20260705, year[1], (20261014, 5e6)) is None
    assert on(20240101, (20240410, 5e6)) == 5e6 and on(20240101, (20240411, 5e6)) is None and on(20260923, now=5e6) is None
    # many were sold where the share fell to a tenth until then: the one before stands, or none; also where both are of one size
    assert on(20250801, year[1], (20250930, 47710.0, 1.01)) == 47710.0 and on(20250801, year[1], (20250930, 47710.0, 1.0)) == 9326.0
    assert on(20260705, year[1], (20260930, 5e6, 1.0)) is None and on(20260705, year[1], (20260930, 5e6, None)) == 5e6                 # no chart then
    assert on(20250801, year[1], (20250930, 14000.0, 1.0)) == 9326.0
    assert on(20250729, (20221231, 10.99e6), now=12.99e6, close=5134.0, last=2.7) is None                                           # BDAI, 3,750 for 1 since


@pytest.mark.parametrize("pairs, last, receipt, may", [
    ([(20180101, 100, 101), (20190101, 100, 90), (20200101, 100, 40)], 100, False, {20170601: True, 20180601: True, 20190601: True, 20200101: False, 20210601: False}),
    ([(20180101, 100, 40), (20190101, 100, 90), (20200101, 100, 101)], 124, False, {20170601: False, 20180601: False, 20190101: True, 20210601: True}),     # until a merger
    ([], 81, False, {20170601: True}), ([], 79, False, {20170601: False}), ([], 126, False, {20170601: False}), ([], None, False, {20170601: False}),
    ([(20180101, 37, 370), (20190101, 37, 374), (20200101, 380, 381)], 100, False, {20170601: False, 20190320: False, 20190321: True, 20200601: True}),     # one class, since the last split
    ([(20180101, 840, 150), (20190101, 840, 150), (20200101, 37, 370)], 100, False, {20190601: False, 20210601: False}),              # theirs may be
    ([(20180101, 840, 150), (20190101, 37, 370)], 100, False, {20210601: False}), ([(20180101, 99, 100), (20190101, 99, 100), (20200101, 37, 370)], 100, False, {20210601: False}),
    ([(20180101, 250, 100)] * 3, 100, True, {20170601: True, 20210601: True}), ([(20180101, 250, 100)] * 3, 60, True, {20210601: False}),           # the shares at home
    ([(20180101, 100, 101)] * 3, 60, False, {20210601: True}), ([(20180101, 100, 101)] * 2, 60, False, {20210601: False}),
    ([(20180101, 100, 40), (20190101, 100, 101), (20190601, 100, 101)], 60, False, {20210601: True, 20180601: False}), ([(20180101, 37, 370)] * 3, 60, False, {20210601: False})])
def test_m25_where_another_vendors_number_may_stand(pairs, last, receipt, may):
    facts = {asof_money.SHARES: 100, **({asof_money.RECEIPT: 1} if receipt else {})}
    assert {s: asof_money.vouched(s, pairs, last, facts, 20190320) for s in may} == may
    assert not asof_money.vouched(20210601, pairs[:2], last, {}, 0)                                          # no number of today


def test_m25_no_single_quarters_slip_is_left():
    said = lambda *n: [v for _t, v, _end, _how in asof_money.steady([[i, v, "2026-10-31", "fmp"] for i, v in enumerate(n)])]
    assert said(1414, 1401, 1393, 1387, 987.7) == [1401, 1401, 1393, 1387, 1387] and said(2, 100, 101, 102) == [100, 100, 101, 101]
    assert said(100, 100, 200, 200, 210) == [100, 100, 200, 200, 200]                       # a merger stays where it is
    assert said(100, None, 700, 101, None) == [101, None, 101, 101, None]                   # what is no number is none
    assert said(100, 700) == [100, 700] and said() == []
    assert said(401, 404, 1472, 2568, 418, 404, 394) == [404, 404, None, None, 418, 404, 404]             # near neither: of no quarter at all
    assert said(100, 149, 240) == [149] * 3 and said(100, 151, 240) == [None] * 3


@pytest.mark.parametrize("filed, theirs, earned, receipt, is_one", [
    (95e6, 430e6, 440e6, False, True), (95e6, 430e6, 340e6, False, False), (95e6, 430e6, 0.0, False, False),        # QuantumScape; nothing earned nor lost a share
    (71.7e6, 131e6, 71.5e6, False, False),                                                   # Columbia Banking, of whose merger partner the other numbers are
    (840e6, 150e6, 152e6, False, False), (400e6, 430e6, 440e6, False, False), (400e6, 430e6, 520e6, False, False), (345e6, 432e6, 400e6, False, False), (95e6, 430e6, 440e6, True, False)])
def test_m25_a_filed_number_of_one_class(filed, theirs, earned, receipt, is_one):
    assert asof_money.one_class(filed, theirs, earned, {asof_money.RECEIPT: 1} if receipt else {}) is is_one


def test_m22_a_size_nobody_trades_is_the_other_numbers():
    """MFI in September 2025, $42.60: 0.53 million shares nine months before, 49 million three and a half months later, a million dollars a day."""
    mfi = lambda traded, *more, close=42.6: _standing(20250916, (20241231, 0.5256e6), (20251231, 49.05e6), *more, now=50.18e6, close=close, traded=traded)
    assert mfi(1.03e6) == 0.5256e6 and mfi(2.08e6) == 0.5256e6 and mfi(2.1e6) == 49.05e6                 # a thousandth of 2.09 billion
    assert mfi(1.03e6, close=6.1) == 49.05e6 and mfi(2e5, close=6.2) == 0.5256e6                          # up to 300 million needs none
    assert mfi(22.5e6) == 49.05e6 and mfi(2.1e9) is None                                                  # nor more of it a day than there is
    # the later one may be as far off as the one before
    late = lambda ahead: _standing(20250101, (20241231, 5e8), (ahead, 1e6), now=1e9, night=20300101)
    assert late(20260705) == 1e6 and late(20260706) is None                                               # 550 days, 551


def test_m22_a_number_far_over_todays_is_another_thing():
    """The shares at home, or a split nobody told of: today's stands in where it is near enough; and nothing tells which without one."""
    on = _standing
    assert on(20250801, (20241231, 2059e6), now=12.87e6) == 12.87e6 and on(20250801, (20241231, 9326.0), now=None) is None
    assert on(20241231, (20241231, 34.1e6)) == 34.1e6 and on(20241231, (20241231, 34.3e6)) is None                 # 1.8 times; two years to today


@pytest.mark.parametrize("last, now, tells", [(257e6, 473e6, False), (1326e6, 1326e6, True), (100e6, 124e6, True), (100e6, 126e6, False)])
def test_m22_a_receipts_filed_numbers_tell_only_where_they_count_the_receipts(last, now, tells):
    """KT's are half its receipts, Companhia Siderúrgica Nacional's are its receipts: the last of them is today's number, or not."""
    on = lambda **known: _standing(20251120, (20250331, last * 0.9), (20260630, last), now=now, night=20261229, **known)
    assert bool(on(**{asof_money.RECEIPT: 1})) is tells and on()


def test_m22_todays_number_is_none_of_a_day_the_share_cost_ten_times_as_much():
    """BDAI in July 2025: 13 million shares at $5,134, for $2.70 today. No list has its three reverse splits."""
    def size(close, now=2.7, kind="Stock"):
        known = {"BDAI": asof_money.facts({"market_cap": now * 13e6, "price": now, "security_type": kind})}
        sess = asof_archive.Session(asof_archive.encode_session(20260729, {"BDAI": {"price": close, "dollar_vol_30d": 6e4}}, "backfill"))
        out = {"BDAI": {"market_cap": None}}
        asof_money.settle({"market_cap"}, 20260729, sess, known, out, lambda t, s: {("BDAI", 20260729): close})
        return out["BDAI"]["market_cap"]
    assert size(5134.0) is None and size(27.0) is None and size(26.9) == pytest.approx(26.9 * 13e6) and size(2.7) == pytest.approx(35.1e6)
    assert size(27.0, kind="ETF") is None and size(26.9, kind="ETF") == pytest.approx(26.9 * 13e6)          # a fund's units as well


def test_m17_a_size_that_is_known_stays():
    money = {"market_cap": 9e9, "ps": 3.0}
    blank, held, own = {"price": 10.0, "eps_ttm": 1.0}, {"price": 10.0, "market_cap": 8e9, "ps": 2.0}, filed(10.0, 25_000.0, 1.0, 1e5)
    parted = {**filed(10.0, 25_000.0, 1.0, 1e5), "market_cap": 8e9}                          # the dataset's, beside a filing's count that is none
    for row in (blank, held, own, parted):
        asof_money.uncounted(row, dict(money))
    assert blank == {"price": 10.0, "eps_ttm": 1.0, **money} and held == {"price": 10.0, "market_cap": 8e9, "ps": 2.0} and parted["market_cap"] == 8e9
    assert (own["market_cap"], own["ps"], own["eps_ttm"], own["gross_margin"]) == (9e9, 3.0, 1.0, 40.0)
    assert not {"shares_outstanding", "book_value_ps", "p_fcf", "pb"} & own.keys()


def test_m14_todays_count_does_not_stand_in_for_a_company_that_has_made_one_share_of_many():
    rows = {"GIBO": {"price": 1.53, "dollar_vol_30d": 530_655.0}, "TRADES": {"price": 1.5, "dollar_vol_30d": 4e7}, "LARGE": {"price": 3.0, "dollar_vol_30d": 1e6},
            "TINY": {"price": 1.0, "dollar_vol_30d": 1e4}, "SAME": {"price": 15.0, "dollar_vol_30d": 1e4}}
    now = {"GIBO": (1.615e8, 62.0), "TRADES": (4e8, 4.0), "LARGE": (3e10, 30.0), "TINY": (2e7, 2.0), "SAME": (4e8, 4.0)}
    chart = {"GIBO": 7650.0, "TRADES": 15.0, "LARGE": 30.0, "TINY": 10.0, "SAME": 15.0}
    known = {t: asof_money.facts({"market_cap": c, "price": p, "security_type": "Stock"}) for t, (c, p) in now.items()}
    sess = asof_archive.Session(asof_archive.encode_session(20250616, rows, "backfill"))
    out = {t: {"market_cap": None} for t in rows}
    asof_money.settle({"market_cap"}, 20250616, sess, known, out, lambda t, s: {(x, s[0]): chart[x] for x in t})
    assert {t: r["market_cap"] for t, r in out.items()} == {"GIBO": None, "TRADES": pytest.approx(1.5e9), "LARGE": pytest.approx(3e10), "TINY": pytest.approx(1e8),
                                                            "SAME": pytest.approx(1.5e9)}


def test_m10_a_scan_that_reads_no_size_asks_for_none():
    sess = asof_archive.Session(asof_archive.encode_session(20261020, {"V": {"price": 320.0, "ps": 20.0}}, "backfill"))
    out = {"V": {"ps": 20.0}}
    asof_money.settle({"ps"}, 20261020, sess, {"V": stock(351, 2376)}, out, lambda t, s: pytest.fail("asked for a price"))
    assert out == {"V": {"ps": 20.0}}


def test_m10_a_nights_own_row_is_left_as_it_is():
    sess = asof_archive.Session(asof_archive.encode_session(20261207, {"V": {"price": 320.0}}, "nightly"))
    out = {"V": {"market_cap": None}}
    asof_money.settle({"market_cap"}, 20261207, sess, {"V": stock(351, 2376)}, out, lambda t, s: pytest.fail("asked for a price"))
    assert out == {"V": {"market_cap": None}}


def test_m11_a_receipt_counted_in_part(monkeypatch):
    # NatWest in November 2026: its home shares halved for receipts, and halved again (by this rule alone: the table has it by now)
    monkeypatch.setattr(asof_money, "covers", dict)
    known = stock(15.28, 3945, **{asof_money.RECEIPT: 1})
    got = told("NWG", 20261116, 30_800, 15.5, 1987, known)
    assert got["market_cap"] == pytest.approx(15.5 * 3945 / 30_800) and {c for c, by in got.items() if by is None} == PRICED | {"shares_outstanding"}
    assert told("NWG", 20230615, 60_600, 12.4, 2426, known) is None                         # 1.24 times today's count then: right
    assert told("SE", 20180615, 30_800, 15.5, 1987, known) is None                          # half of today's may be all there were
    assert told("NWG", 20230615, 200_000, 12.4, 2426, known) is None                        # a value that is not the filing's count
    assert asof_money.recounted("NWG", 30.8e9, (), known) is None                           # no price to count it at
    part = stock(12.6, 431, **{asof_money.RECEIPT: 1})
    assert told("TEO", 20070615, 2482, 12.6, 197, part) is None and told("TEO", 20240614, 1086, 12.6, 86.2, part) is not None


def test_m16_a_size_is_set_against_the_price_paid_as_well():
    """The chart's past prices carry the spin-offs since; a rebuilt row has the price paid (asof_traded)."""
    receipt = {asof_money.RECEIPT: 1}
    # Santander in June 2020: $2.44, on the chart $1.41 on today's shares; twice today's receipts only by the chart
    santander, since = (42_310, 2.44, 17_340.6, stock(11.0, 14_600, **receipt)), [(20201112, 1.043)]
    assert told("SAN", 20200615, *santander, since, close=1.409) is None
    assert told("SAN", 20200615, *santander, None, close=1.409)["market_cap"] == pytest.approx(1.409 * 14_600 / 42_310)      # its list was never asked for
    assert told("SAN", 20200615, 80_000, 2.44, 32_787, stock(11.0, 14_600, **receipt), since, close=1.409) is not None      # too many by either
    # InterContinental in June 2016: $36.65, $188 on a chart that is wrong; the filing's count is near what it reported, one a seventh under it is not
    ihg = stock(150.0, 155, **receipt), [(20190114, 0.949)]
    assert told("IHG", 20160615, 7_150, 36.65, 195.1, *ihg, close=188.1) is None
    assert told("IHG", 20160615, 6_300, 36.65, 171.9, *ihg, close=188.1)["market_cap"] == pytest.approx(36.65 * 197.06 / 6_300, rel=1e-3)
    # Labcorp in June 2016: $126.39 for $15.08; held at a sixth of the filing's 101.6 million shares
    got = told("LH", 20160615, 2_090, 126.39, 101.6, stock(250.0, 82), [(20230703, 1.164)], close=15.08)
    assert got["market_cap"] == pytest.approx(126.39 * 101.6 / 2_090) and got["shares_outstanding"] == 1.0
    assert asof_money.on_todays(2.44, 1.41, since, 20200615) == (1.41, pytest.approx(2.44 / 1.043))
    assert asof_money.on_todays(2.44, 1.41, since, 20201112) == (1.41, 2.44)                  # from that day on it is counted
    assert asof_money.on_todays(1.47, 1.409, since, 20200615) == (1.409,) == asof_money.on_todays(9.0, 1.409, None, 20200615)


def test_m16_the_receipts_whose_price_was_another():
    rows = {"SAN": {"price": 2.44}, "BABA": {"price": 200.0}, "GE": {"price": 7.24}, "LOST": {"price": 3.0}, "NONE": {"eps_ttm": 1.0}}
    sess = asof_archive.Session(asof_archive.encode_session(20200615, rows, "backfill"))
    known = {t: stock(10, 100, **({} if t == "GE" else {asof_money.RECEIPT: 1})) for t in rows}
    chart = {"SAN": 1.409, "BABA": 200.0, "GE": 4.5, "NONE": 1.0}
    with pytest.MonkeyPatch.context() as m:
        m.setattr(asof_money, "_declared", lambda ts: {t: [(20201112, 1.043)] if t == "SAN" else [] for t in ts})
        got = asof_money.paid_over(20200615, sess, known, lambda ts, days: {(t, s): chart[t] for t in ts for s in days if t in chart})
        assert got == {"SAN": pytest.approx(2.44 / 1.043 / 1.409, rel=1e-4)}
        assert asof_money.paid_over(20200615, sess, {}, lambda ts, days: pytest.fail("asked for a price")) == {}


def test_m16_a_days_receipts_are_asked_for_their_splits():
    # the same day as a scan reads it: Santander's count was right, Diageo's counts four shares to a receipt
    rows = {"SAN": {"price": 2.44, "shares_outstanding": 17.3e9, "market_cap": 2.44 * 17.3e9, "ps": 1.0},
            "DEO": {"price": 100.0, "shares_outstanding": 2.4e9, "market_cap": 2.4e11, "ps": 12.0}}
    sess = asof_archive.Session(asof_archive.encode_session(20200615, rows, "backfill"))
    known = {"SAN": stock(11.0, 14_600, **{asof_money.RECEIPT: 1}), "DEO": stock(100.0, 580, **{asof_money.RECEIPT: 1})}
    with pytest.MonkeyPatch.context() as m:
        m.setattr(asof_money, "_declared", lambda ts: {t: [(20201112, 1.043)] if t == "SAN" else [] for t in ts})
        got = asof_money.corrections(20200615, sess, known, lambda ts, days: {(t, s): {"SAN": 1.15, "DEO": 100.0}[t] for t in ts for s in days})
    assert got.keys() == {"DEO"} and got["DEO"]["market_cap"] == pytest.approx(580 / 2400, rel=1e-4)


def test_m11_sandisk_after_the_dataset_ends():
    got = told("SNDK", 20261020, 24_990, 1365.6, 18.3, stock(88, 1138), [], close=170.7)
    assert got["market_cap"] == got["pe_ttm"] == got["shares_outstanding"] == 8.0 and got["eps_ttm"] == 1 / 8 and got["fcf_yield"] == 1 / 8
    assert told("SNDK", 20260915, 224_150, 1530.9, 18.3, stock(190, 1138), [], close=191.36)["pe_ttm"] == 8.0      # its list may be older than the split
    assert told("SNDK", 20261020, 199_900, 1365.6, 146.4, stock(88, 1138), [], close=170.7) is None                 # a day rebuilt since would be right


def test_m11_a_count_filed_in_thousands():
    # Teva in June 2016 (the table has it by now): 1.02 million shares, and $19,000 of sales for each of them
    got = told("THOU", 20160615, 53.5, 52.39, 1.022, stock(32, 1147), ps=0.0027)
    assert got["market_cap"] == 1000.0 and got["ps"] is None and "pe_ttm" not in got
    assert told("FCEL", 20160615, 53.5, 52.39, 1.022, stock(32, 1147), ps=0.9) is None      # a thousandth of today's shares, before it sold the rest
    assert told("X", 20160615, 53.5, 52.39, 1.022, stock(32, 11_470), ps=0.0027) is None
    # where a merger of shares came later few are few, with much sold for each (Seanergy's 2.8 million of August 2019)
    few = lambda splits: told("SHIP", 20160615, 53.5, 52.39, 1.022, stock(32, 1147), splits, ps=0.0027)
    assert few([(20200630, 0.0625)]) is None and few([(20180102, 2.0), (20200630, 0.0625)]) is None
    assert few([(20160615, 0.1)])["market_cap"] == few([(20180102, 2.0)])["market_cap"] == few(None)["market_cap"] == 1000.0
    # and a hundred times too many (Total in June 2019) are no thousand
    assert told("X", 20190614, 12_870_000, 52.0, 247_500, stock(80, 2330))["market_cap"] == 1 / 100


def test_m11_the_day_finds_each_of_them(monkeypatch):
    """What a whole day looks at is chosen before the rule is asked: receipts counted in part and counts in thousands are both
    far under today's, where most companies that grew are."""
    monkeypatch.setattr(asof_money, "covers", dict)                                         # NatWest's own counts are on record by now
    rows = {"NWG": filed(15.5, 1.987 * B, 1.0, 20 * B), "THOU": filed(52.39, 1.022e6, 1.7, 19.7 * B), "DHR": filed(241.3, 0.7273 * B, 9.0, 30 * B, value=25.9 * B)}
    today = {"NWG": stock(15.28, 3945, **{asof_money.RECEIPT: 1}), "THOU": stock(32, 1147), "DHR": stock(230, 707)}
    prices = lambda tickers, sessions: {(t, s): rows[t]["price"] for t in tickers for s in sessions}
    monkeypatch.setattr(asof_money, "_declared", lambda tickers: dict.fromkeys(tickers, []))
    got = read(rows, with_closes=prices, statics=today)
    assert got["NWG"]["market_cap"] == pytest.approx(15.5 * 3.945 * B) and got["THOU"]["market_cap"] == pytest.approx(52.39 * 1.022 * B)
    assert got["DHR"]["market_cap"] == pytest.approx(241.3 * 0.7273 * B)
    monkeypatch.setattr(asof_money, "_declared", lambda tickers: {})                         # nobody has asked for its splits yet
    assert read(rows, with_closes=prices, statics=today)["DHR"]["market_cap"] == 25.9 * B


def test_m12_the_declared_splits_are_read_in_one_step(tmp_path, monkeypatch):
    path = tmp_path / "s.db"
    monkeypatch.setattr(snapshot_db, "get_db_path", lambda: str(path))
    assert asof_money._declared(["DHR"]) == {} and not path.exists()                        # no table, no store: nothing known
    with sqlite3.connect(path) as c:
        c.execute("CREATE TABLE declared_split_lists (ticker TEXT PRIMARY KEY, splits TEXT NOT NULL, fetched_at REAL NOT NULL)")
        c.executemany("INSERT INTO declared_split_lists VALUES (?,?,1.0)", [
            ("SNDK", json.dumps([["2026-11-20", 8.0]])), ("DHR", "[]"), ("OTHER", json.dumps([["2020-01-02", 2.0]])),
            ("VOD", json.dumps([["2006-07-31", 0.875]])),
            ("MRK", json.dumps([["2021-06-03", 1.048], ["1999-02-17", 2.0], ["1988-05-26", 3.0]]))])
    steps = []
    real = asof_scan._one_step
    monkeypatch.setattr(asof_scan, "_one_step", lambda *a: steps.append(1) or real(*a))
    assert asof_money._declared(["SNDK", "DHR", "MRK", "NEVER", "VOD", "MSI"]) == {
        "SNDK": [(20261120, 8.0)], "DHR": [], "MRK": [(19880526, 3.0), (19990217, 2.0)],    # a spin-off is no split; NEVER: not asked for
        "VOD": [(20060731, 0.875), (20140224, 6 / 11)]}                                     # `asof_traded.KNOWN`
    assert steps == [1] and asof_money._declared([]) == {}


def test_m8_the_scan_and_the_count_go_by_the_right_size(past, monkeypatch):
    rows = {**REBUILT, "DHR": filed(241.3, 0.727 * B, 9.0, 30 * B, value=25.9 * B), "FIVE": filed(10.0, 1.0 * B, 0.5, 5 * B, value=2.0 * B)}
    past[DAY] = session(rows)
    monkeypatch.setattr(asof_scan, "_closes", lambda t, s: {(x, d): rows[x]["price"] if x not in CHART else CHART[x] for x in t for d in s})
    monkeypatch.setattr(asof_scan, "_today_statics", lambda: {**STATICS, "DHR": stock(230, 707), "FIVE": stock(10, 1000)})
    monkeypatch.setattr(asof_money, "_declared", lambda t: {"DHR": [], "FIVE": [(20260601, 5.0)]})
    big = {"filters": [{"key": "market_cap", "op": "gte", "min": 1e11}, {"key": "ps", "op": "gte", "min": 1}], "sort": BIG["sort"]}
    got = {r["ticker"]: r for r in asof_scan.run(big, "2024-11-27")["rows"]}
    assert got["DHR"]["market_cap"] == pytest.approx(241.3 * 0.727 * B) and got["DHR"]["ps"] == pytest.approx(241.3 * 0.727 / 30)
    found, _, _ = match_days._found(match_days.asked(big), DAY, [DAY])
    assert sorted(found) == sorted(got) and "FIVE" not in got
    assert match_days.VERSION == 7                                                          # days counted before go by the old sizes

