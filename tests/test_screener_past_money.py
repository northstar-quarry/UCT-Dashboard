"""A past day's money for companies that file in another currency, or count another share than the one listed here
(screener/asof_money.py, 2026-12-29).

  M1 another currency: price ratios and per-share figures are blank on a rebuilt day, everything else stays
  M2 a receipt valued at its home shares: that day's price times today's count, and what needs the count is blank
  M3 a share count misfiled a thousand times too high is put right; a company that bought most of itself back is left alone
  M4 a later reverse split is no wrong count (the chart's price says so), and without the chart's prices nothing is recounted
  M5 a night's own rows: only the dollar signs were wrong, and a session that holds the currency is right as it is
  M6 today's row gives the facts; they answer for no column, and only a scan that reads money asks for them
  M7 the scan, the day's count and the table say the same
"""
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


PRICED = {"eps_ttm", "pe_ttm", "earnings_yield", "dividend_yield", "ps", "pb", "p_fcf", "p_ocf", "fcf_yield", "book_value_ps",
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
    assert asof_money.facts(TODAY["TSM"]) == {"_currency": "TWD", "_shares": pytest.approx(5.186 * B), "_receipt": 1}
    assert asof_money.facts(TODAY["AAPL"]) == {"_shares": pytest.approx(14.5 * B)}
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
        "TSM": {"sector": "Technology", "security_type": "ADR", "_currency": "TWD", "_shares": 2.0, "_receipt": 1},
        "AAPL": {"sector": "Technology", "security_type": "Stock", "_shares": 2.0}}
    # a scan that reads no money asks for none of it; one that does hands it on whole
    plain = {"filters": [{"key": "adr_pct", "op": "gte", "min": 4}, {"key": "sector", "op": "in", "values": ["Technology"]}]}
    assert asof_scan.static_columns(plain) == ["sector"]
    assert asof_scan.statics_for(plain) == {"TSM": {"sector": "Technology"}, "AAPL": {"sector": "Technology"}}
    value = {"filters": [{"key": "pe_ttm", "op": "lte", "max": 10}]}
    assert asof_scan.static_columns(value) == ["_currency", "_shares", "_receipt"]
    assert asof_scan.statics_for(value) == {"TSM": {"_currency": "TWD", "_shares": 2.0, "_receipt": 1}, "AAPL": {"_shares": 2.0}}
    # a database from before the column holds what it held
    with sqlite3.connect(path) as c:
        c.execute("ALTER TABLE screener_rows DROP COLUMN reporting_currency")
    assert asof_scan._today_statics()["TSM"] == {"sector": "Technology", "security_type": "ADR", "_shares": 2.0, "_receipt": 1}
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


def test_m7_the_page_says_it_too():
    page = open("app/src/pages/charts/widgets/HistoryScanResults.jsx", encoding="utf-8").read()
    assert "no price ratios or per-share figures for companies that report in another currency" in page
