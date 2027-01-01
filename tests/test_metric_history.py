"""One Screener metric over time (`api/services/metric_history.py`), built from real archive files.

Held here: a value sits on the session it describes; the group's median needs enough companies; a column added later gets
its whole history; a night adds one session and keeps the rest; an unreadable session is asked for again; nothing is
written from a record or a panel that could not be read; and a rebuilt day's money is settled as a past-day scan settles it."""
from __future__ import annotations

import json
from datetime import date

import numpy as np
import pytest

from api.services import metric_history as mh
from api.services import screener_series as ss
from api.services.screener import asof_archive, asof_money, asof_scan

D = [20241230, 20241231, 20260105, 20260106]
TODAY = date(2026, 1, 7)
ROWS = {s: {"AAPL": {"rs_rank": 90.0 + i, "market_cap": 3.5e12, "pe_ttm": 30.0 + i},
            "BRK.B": {"rs_rank": 50.0},
            **{f"P{k}": {"rs_rank": 10.0 * k} for k in range(1, 6)}} for i, s in enumerate(D)}


@pytest.fixture
def store(tmp_path, monkeypatch):
    monkeypatch.setenv("SCREENER_SERIES_DIR", str(tmp_path / "series"))
    monkeypatch.setattr(ss, "_r2_get", lambda key: None)
    monkeypatch.setattr(ss, "_r2_put", lambda key, data, ct: True)
    monkeypatch.setattr(asof_scan, "_today_statics", lambda tickers=None: {})
    monkeypatch.setattr(asof_archive, "kept_sessions", lambda: set(D))
    ss._forget(); mh._forget()
    yield tmp_path
    ss._forget(); mh._forget()


def _update(sessions=D, rows=ROWS, columns=("rs_rank", "market_cap"), **kw):
    reads = []

    def load(s):
        reads.append(s)
        return asof_archive.Session(asof_archive.encode_session(s, rows[s], "nightly")) if s in rows else None
    return mh.update(load, sessions, kw.pop("at_map", {}), upload=False, columns=columns, **kw), reads


def _values(out, i=0):
    return dict(zip(out["dates"], out["series"][i]["values"]))


def test_each_value_sits_on_the_session_it_describes_across_years(store):
    got, _ = _update()
    assert got == {"years": 2, "left": 0}
    out = mh.history("rs_rank", ["aapl", "BRK-B"], "2Y", today=TODAY)
    assert _values(out) == {"2024-12-30": 90, "2024-12-31": 91, "2026-01-05": 92, "2026-01-06": 93}
    assert _values(out, 1)["2026-01-06"] == 50            # held as BRK.B, asked as BRK-B
    assert out["begins"] == "2024-12-30" and out["weekly"] is False
    assert _values(mh.history("market_cap", ["AAPL"], "1Y", today=TODAY)) == {"2026-01-05": 3.5e12, "2026-01-06": 3.5e12}


def test_a_long_span_is_drawn_on_each_weeks_last_session(store):
    _update()
    out = mh.history("rs_rank", ["AAPL"], "HISTORY", today=TODAY)
    assert out["weekly"] and out["dates"] == ["2024-12-31", "2026-01-06"]


def test_a_missing_stock_is_gaps_never_zero(store):
    _update()
    assert set(_values(mh.history("rs_rank", ["ZZZ"], "2Y", today=TODAY)).values()) == {None}


def test_the_group_is_the_median_and_needs_enough_companies(store, monkeypatch):
    _update()
    members = [f"P{k}" for k in range(1, 6)]
    monkeypatch.setattr(mh, "_group_members", lambda s, k: ("Chips", members))
    g = mh.history("rs_rank", ["AAPL"], "1Y", "industry", today=TODAY)["group"]
    assert g == {"kind": "industry", "name": "Chips", "companies": 5, "values": [30, 30]}
    mh._forget()
    members.pop()
    g = mh.history("rs_rank", ["AAPL"], "1Y", "industry", today=TODAY)["group"]
    assert g["values"] is None and g["companies"] == 4


def test_a_night_reads_one_session_and_keeps_the_others(store):
    _update(D[:3])
    got, reads = _update(D)
    assert reads == [D[3]] and got["years"] == 1
    assert list(_values(mh.history("rs_rank", ["AAPL"], "1Y", today=TODAY)).values()) == [92, 93]
    assert _update(D) == ({"years": 0, "left": 0}, [])


def test_a_column_added_later_gets_its_whole_history(store):
    _update(columns=("rs_rank",))
    got, reads = _update(columns=("rs_rank", "pe_ttm"))
    assert got["years"] == 2 and sorted(reads) == D
    assert list(_values(mh.history("pe_ttm", ["AAPL"], "2Y", today=TODAY)).values()) == [30, 31, 32, 33]
    assert list(_values(mh.history("rs_rank", ["AAPL"], "2Y", today=TODAY)).values()) == [90, 91, 92, 93]


def test_an_unreadable_session_is_asked_for_again(store):
    short = {k: v for k, v in ROWS.items() if k != D[3]}
    got, _ = _update(rows=short)
    assert got["left"] == 1
    got, reads = _update()
    assert reads == [D[3]] and got == {"years": 1, "left": 0}
    assert list(_values(mh.history("rs_rank", ["AAPL"], "1Y", today=TODAY)).values()) == [92, 93]


def test_a_republished_session_replaces_its_old_values(store):
    _update()
    rows = {**ROWS, D[3]: {"AAPL": {"market_cap": 1.0}}}
    _update(rows=rows, at_map={D[3]: 9e12})
    assert list(_values(mh.history("rs_rank", ["AAPL"], "1Y", today=TODAY)).values()) == [92, None]


def test_a_stopped_pass_resumes_with_the_newest_year_done_first(store):
    got, reads = _update(seconds=-1)
    assert got == {"years": 0, "left": 2} and reads == []
    clock = iter([0.0, 0.0] + [99.0] * 50)
    with pytest.MonkeyPatch.context() as mp:
        mp.setattr(mh.time, "time", lambda: next(clock))
        got, reads = _update(seconds=10)
    assert got == {"years": 1, "left": 1} and reads == D[2:]
    got, reads = _update()
    assert reads == D[:2] and got["left"] == 0


def test_nothing_is_written_from_a_record_or_panel_that_could_not_be_read(store, monkeypatch):
    monkeypatch.setattr(asof_archive, "_r2_get_checked", lambda key: (None, False))
    with pytest.raises(RuntimeError):
        mh.update(lambda s: None, D, {}, upload=True, columns=("rs_rank",))
    _update(D[:3])
    monkeypatch.setattr(ss, "_read_local", lambda key, real=ss._read_local: real(key) if "manifest" in key else None)
    with pytest.raises(RuntimeError):
        _update(D)


def test_a_year_that_cannot_be_read_is_a_failure_never_a_gap(store, monkeypatch):
    _update()
    monkeypatch.setattr(ss, "_panel", lambda c, y, at, real=ss._panel: None if y == 2024 else real(c, y, at))
    with pytest.raises(RuntimeError):
        mh.history("rs_rank", ["AAPL"], "2Y", today=TODAY)


@pytest.mark.parametrize("args", [("price", ["AAPL"]), ("rs_rank", []), ("rs_rank", ["A;B"]), ("rs_rank", list("ABCDEF")),
                                  ("rs_rank", ["AAPL"], "3Y"), ("rs_rank", ["AAPL"], "1Y", "ticker")])
def test_a_question_it_cannot_answer_is_refused_in_words(store, args):
    _update()
    with pytest.raises(mh.HistoryRefused):
        mh.history(*args)


def test_the_catalog_offers_only_what_has_history(store):
    assert mh.catalog()["columns"] == []
    _update()
    assert mh.catalog()["columns"] == [{"key": "rs_rank", "begins": "2024-12-30"},
                                       {"key": "market_cap", "begins": "2024-12-30"}]


def test_the_two_lists_are_real_columns_and_never_overlap():
    from api.services.screener import snapshot_db
    assert set(mh.COLUMNS) <= set(snapshot_db.COLUMNS) and len(set(mh.COLUMNS)) == len(mh.COLUMNS)
    assert not set(mh.COLUMNS) & set(ss.READS) and mh.NOT_DRAWN <= set(ss.READS)


def test_the_routes_answer_refuse_in_words_and_never_pass_a_failure_off_as_empty(store, monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from api.routers import screener
    app = FastAPI()
    app.include_router(screener.router)
    app.dependency_overrides[screener.require_paid] = lambda: {"id": "u1"}
    client = TestClient(app)
    _update()
    assert [c["key"] for c in client.get("/api/screener/history").json()["columns"]] == ["rs_rank", "market_cap"]
    got = client.get("/api/screener/history/rs_rank?symbols=AAPL,P1&span=HISTORY")
    assert got.status_code == 200 and [s["symbol"] for s in got.json()["series"]] == ["AAPL", "P1"]
    bad = client.get("/api/screener/history/price?symbols=AAPL")
    assert bad.status_code == 400 and bad.json()["detail"] == "That metric has no history to chart."
    monkeypatch.setattr(ss, "_panel", lambda *a: None)
    assert client.get("/api/screener/history/rs_rank?symbols=AAPL&span=HISTORY").status_code == 503


def test_the_group_is_read_from_todays_screener_rows(store, tmp_path, monkeypatch):
    import sqlite3
    db = tmp_path / "s.db"
    with sqlite3.connect(db) as c:
        c.execute("CREATE TABLE screener_rows (ticker TEXT, industry TEXT, sector TEXT)")
        c.executemany("INSERT INTO screener_rows VALUES (?,?,?)", [("AAPL", "Phones", "Tech"), ("P1", "Phones", "Tech"),
                                                                   ("P2", "Chips", "Tech"), ("P3", None, None)])
    monkeypatch.setenv("SCREENER_DB_PATH", str(db))
    assert mh._group_members("AAPL", "industry") == ("Phones", ["AAPL", "P1"])
    assert mh._group_members("AAPL", "sector")[1] == ["AAPL", "P1", "P2"]
    assert mh._group_members("P3", "industry") == (None, []) and mh._group_members("ZZZ", "sector") == (None, [])


# ── a rebuilt day's money (`screener/asof_money.py`) ───────────────────────────────

#: Two rebuilt days and two kept nights: TSMC files in Taiwan dollars, Diageo's filing counts four shares to a receipt of
#: today's count, Garmin's 2016 filing a thousand times too many, Shell files in dollars and is right.
PAST = [20261202, 20261203, 20261204, 20261208]
MONEY = {s: {"TSM": {"pe_ttm": 0.75 if i < 2 else 22.0, "ps": 0.39 if i < 2 else 11.2, "market_cap": 1.7e12},
             "DEO": {"pe_ttm": 3.0 if i < 2 else 19.0, "market_cap": 2.5e11 if i < 2 else 5.8e10},
             "GRMN": {"pe_ttm": 28.0, "ps": 7000.0 if i == 0 else 7.0, "market_cap": 4.4e13 if i == 0 else 4.4e10},
             "SHEL": {"pe_ttm": 14.0, "ps": 0.8, "market_cap": 2.1e11},
             **{f"P{k}": {"pe_ttm": 10.0 + k} for k in range(1, 6)}} for i, s in enumerate(PAST)}
KNOWN = {"TSM": {asof_money.CURRENCY: "TWD", asof_money.SHARES: 5.2e9, asof_money.RECEIPT: 1},
         "DEO": {asof_money.SHARES: 5.8e8, asof_money.RECEIPT: 1}, "GRMN": {asof_money.SHARES: 2.2e8},
         "SHEL": {asof_money.SHARES: 2.8e9, asof_money.RECEIPT: 1}, "P1": {asof_money.CURRENCY: "EUR"}}
CLOSES = {"TSM": 330.0, "DEO": 100.0, "GRMN": 200.0, "SHEL": 75.0}
NOW = date(2026, 12, 29)


@pytest.fixture
def past(store, monkeypatch):
    asked = []
    monkeypatch.setattr(asof_scan, "_today_statics", lambda tickers=None: {t: dict(k) for t, k in KNOWN.items() if tickers is None or t in tickers})
    monkeypatch.setattr(asof_archive, "kept_sessions", lambda: set(PAST[2:]))
    monkeypatch.setattr(asof_scan, "_closes", lambda ts, ss: asked.append(sorted(ts)) or {(t, s): CLOSES[t] for t in ts for s in ss if t in CLOSES})
    monkeypatch.setattr(ss, "_load_once", lambda s: asof_archive.Session(asof_archive.encode_session(s, MONEY[s], "backfill")))
    _update(PAST, MONEY, columns=("pe_ttm", "ps", "market_cap"))
    return asked


def _line(out, i=0):
    return out["series"][i]["values"]


def test_a_ratio_of_a_company_that_reports_in_another_currency_is_held_from_the_first_night_kept(past, monkeypatch):
    out = mh.history("pe_ttm", ["TSM", "SHEL"], "1Y", today=NOW)
    assert _line(out) == [None, None, 22, 22] and _line(out, 1) == [14, 14, 14, 14]
    assert out["notes"] == ["TSM reports in another currency, so this metric is only held since Dec 4, 2026."]
    assert _line(mh.history("ps", ["TSM"], "1Y", today=NOW)) == [None, None, 11.2, 11.2]
    monkeypatch.setitem(KNOWN, "SHEL", {asof_money.CURRENCY: "GBP"})
    assert mh.history("pe_ttm", ["TSM", "GRMN", "SHEL"], "1Y", today=NOW)["notes"][0].startswith("TSM and SHEL report in another")
    monkeypatch.setattr(asof_archive, "kept_sessions", set)          # no night kept: nothing to show, and nothing to say of it
    out = mh.history("pe_ttm", ["TSM"], "1Y", today=NOW)
    assert _line(out) == [None] * 4 and out["notes"] == []


def test_a_market_value_is_on_the_count_of_the_listed_share(past):
    out = mh.history("market_cap", ["DEO", "GRMN", "TSM", "SHEL"], "1Y", today=NOW)
    assert _line(out) == [5.8e10, 5.8e10, 5.8e10, 5.8e10]            # 580 million receipts at $100
    assert _line(out, 1) == [4.4e10] * 4                             # a thousand times too many
    assert _line(out, 2) == [1.7e12] * 4 and _line(out, 3) == [2.1e11] * 4
    assert out["notes"] == [asof_money.COUNT_NOTE]


def test_what_rests_on_a_wrong_count_is_left_out_on_that_day_only(past):
    assert _line(mh.history("ps", ["GRMN"], "1Y", today=NOW)) == [None, 7, 7, 7]
    assert _line(mh.history("pe_ttm", ["GRMN"], "1Y", today=NOW)) == [28] * 4         # its earnings are filed per share
    out = mh.history("pe_ttm", ["DEO"], "1Y", today=NOW)
    assert _line(out) == [None, None, 19, 19] and out["notes"] == []


def test_a_day_without_a_close_and_a_metric_that_is_no_money_stay_as_they_are(past, monkeypatch):
    monkeypatch.setattr(asof_scan, "_closes", lambda ts, ss: {})
    assert _line(mh.history("market_cap", ["DEO"], "1Y", today=NOW))[0] == 2.5e11
    monkeypatch.setattr(asof_scan, "_today_statics", lambda tickers=None: pytest.fail("asked for nothing it needs"))
    _update(columns=("rs_rank",))
    assert mh.history("rs_rank", ["AAPL"], "1Y", today=TODAY)["notes"] == []


def test_the_groups_median_leaves_the_same_ratios_out_and_asks_for_no_price(past, monkeypatch):
    monkeypatch.setattr(mh, "_group_members", lambda s, k: ("Chips", ["TSM", *(f"P{k}" for k in range(1, 6))]))
    past.clear()
    g = mh.history("pe_ttm", ["SHEL"], "1Y", "industry", today=NOW)["group"]
    assert g["values"] == [None, None, 13.5, 13.5] and past == [["SHEL"]]     # four companies left on a rebuilt day


#: A company whose rebuilt value stood for a seventh of its shares until a spin-off, and grew onto them within a month
#: (Danaher; on one autumn day of 2024 fewer again, between two looks that find nothing amiss); one that bought back a third of its shares; one split 8 for 1 that no filing had counted (SanDisk), on whose
#: value the dataset ended in October; one whose split its filings knew from the summer of 2024.
YEARS = [20220630, 20220915, 20221230, 20230630, 20230901, 20230915, 20230929, 20231229, 20240315, 20240628, 20241001, 20241231, 20260915, 20261020, 20261203, 20261204]
STOOD = {"DHR": (100, 100, 101, 103, 140, 260, 520, 727, 728, 730, 560, 726, 724, 724, 724, 724), "BUYS": (300, 290, 280, 260, 250, 245, 242, 235, 230, 225, 215, 210, 200, 200, 200, 200),
         "SNDK": (1150,) * 13 + (145, 142, 1138), "HALF": (500,) * 16}
FILES = {"DHR": (720, 722, 724, 728, 729, 729, 729, 727, 728, 730, 728, 726, 724, 724, 724, 724), "BUYS": STOOD["BUYS"], "SNDK": (144,) * 13 + (145, 142, 1138),
         "HALF": (250,) * 9 + (500,) * 7}
PRICE = {"DHR": 200.0, "BUYS": 50.0, "SNDK": 100.0, "HALF": 20.0}


@pytest.fixture
def sizes(store, monkeypatch):
    read = []
    rows = {s: {t: {"price": PRICE[t], "market_cap": STOOD[t][i] * 1e6 * PRICE[t], "shares_outstanding": FILES[t][i] * 1e6, "ps": STOOD[t][i] / 100.0,
                    "fcf_yield": 400.0 / STOOD[t][i], "pe_ttm": 3.0 * FILES[t][i] / FILES[t][-1], "dividend_yield": 2.0 * FILES[t][-1] / FILES[t][i]}
                for t in PRICE} for i, s in enumerate(YEARS)}
    monkeypatch.setattr(asof_scan, "_today_statics", lambda tickers=None: {t: {asof_money.SHARES: FILES[t][-1] * 1e6} for t in PRICE if tickers is None or t in tickers})
    monkeypatch.setattr(asof_archive, "kept_sessions", lambda: {YEARS[-1]})
    monkeypatch.setattr(asof_scan, "_closes", lambda ts, ds: {(t, d): PRICE[t] for t in ts for d in ds})
    monkeypatch.setattr(asof_money, "_declared", lambda ts: {t: {"SNDK": [(20261120, 8.0)], "HALF": [(20250603, 2.0)]}.get(t, []) for t in ts})
    monkeypatch.setattr(ss, "_load_once", lambda s: read.append(s) or asof_archive.Session(asof_archive.encode_session(s, rows[s], "backfill")))
    monkeypatch.setattr(mh, "_weekly", lambda days: list(range(len(days))))
    _update(YEARS, rows, columns=("market_cap", "ps", "fcf_yield", "pe_ttm", "dividend_yield"))
    return read


def _drawn(column, symbol):
    return _line(mh.history(column, [symbol], "HISTORY", today=NOW))


def test_a_size_far_under_the_filings_count_is_drawn_on_it(sizes):
    got = [v / 200e6 for v in _drawn("market_cap", "DHR")]
    assert got == pytest.approx([720, 722, 724, 728, 728, 728, 727, 727, 728, 730, 560, 726, 724, 724, 724, 724], rel=0.004)     # no cliff, no ramp
    assert _drawn("ps", "DHR") == pytest.approx([v / 100 for v in got], rel=1e-4)
    assert _drawn("fcf_yield", "DHR") == pytest.approx([400 / v for v in got], rel=1e-4)
    assert _drawn("pe_ttm", "DHR") == pytest.approx([3.0 * n / 724 for n in FILES["DHR"]], rel=1e-4)                        # filed per share: as it was
    # one day of each half-year is looked at closely, once
    assert sorted(sizes) == [20220630, 20221230, 20230630, 20231229, 20240628, 20241231, 20261203]


def test_a_company_that_bought_its_shares_back_is_left_as_it_is(sizes):
    assert [v / 50e6 for v in _drawn("market_cap", "BUYS")] == pytest.approx(STOOD["BUYS"])


def test_a_split_no_filing_had_counted(sizes):
    got = [v / 100e6 for v in _drawn("market_cap", "SNDK")]
    assert got[:13] == [1150] * 13 and got[13:] == pytest.approx([1138, 1136, 1138], rel=0.011)      # what the dataset gave stands
    assert _drawn("pe_ttm", "SNDK") == pytest.approx([3.0 * n * 8 / 1138 for n in FILES["SNDK"][:-1]] + [3.0], rel=1e-4)
    assert _drawn("dividend_yield", "SNDK") == pytest.approx([2.0 * 1138 / n for n in FILES["SNDK"]], rel=1e-4)     # what was paid for a share: as it was


def test_a_receipt_is_put_right_day_by_day(store, monkeypatch):
    """NatWest's was held at half its receipts on some days; on a day at three quarters that may be all there were. (By this rule
    alone: its counts of 2021 to 2026 are on record by now.)"""
    monkeypatch.setattr(asof_money, "covers", dict)
    held = {20240628: 0.5, 20240930: 0.75, 20241231: 0.5, 20261204: 1.0}
    rows = {s: {"NWG": {"price": 15.0, "market_cap": 60e9 * n, "shares_outstanding": 4e9 * n}} for s, n in held.items()}
    monkeypatch.setattr(asof_scan, "_today_statics", lambda tickers=None: {"NWG": {asof_money.SHARES: 4e9, asof_money.RECEIPT: 1}})
    monkeypatch.setattr(asof_archive, "kept_sessions", lambda: {20261204})
    monkeypatch.setattr(asof_scan, "_closes", lambda ts, ds: {(t, d): 15.0 for t in ts for d in ds})
    monkeypatch.setattr(ss, "_load_once", lambda s: asof_archive.Session(asof_archive.encode_session(s, rows[s], "backfill")))
    monkeypatch.setattr(mh, "_weekly", lambda days: list(range(len(days))))
    _update(list(held), rows, columns=("market_cap",))
    assert [v / 60e9 for v in _drawn("market_cap", "NWG")] == pytest.approx([1.0, 0.75, 1.0, 1.0])


def test_a_size_on_record_is_drawn_by_the_day(store, monkeypatch):
    """A merger's new shares from the day it closed, over which its ratios stand; a company by its own reports, more or fewer than it
    was held at, on a day it was held at nothing too, until the last of them; a receipt the same way, at the price paid."""
    days = [20240328, 20240628, 20240930, 20241015, 20241231, 20250115, 20250630, 20261203, 20261204]
    held = {"MERGED": (100, 100, 100, 100, 100, 160, 160, 170, 170), "FEWER": (100,) * 7 + (55, 55), "MORE": (100, 100, 100, None, 100, 300, 300, 300, 300),
            "NEAR": (100,) * 9, "ABROAD": (100,) * 7 + (45, 45), "NIGHT": (100,) * 9, "SHELL": (100, 100, 25, None, 100) + (100,) * 4, "BOTH": (100,) * 9}
    paid, then = {"ABROAD": 15.0, "MERGED": 20.0}, {"ABROAD": 1.5}                         # MERGED's by the shares of before its split
    rows = {s: {t: {"price": 10.0 if s > 20250630 else paid.get(t, 10.0), "market_cap": n[i] and n[i] * 1e7 * (1.0 if s > 20250630 else then.get(t, 1.0)),
                    "shares_outstanding": n[i] and n[i] * 1e6 / (2.0 if t == "MERGED" and s <= 20250630 else 1.0), "ps": 4.0, "fcf_yield": 6.0}
                for t, n in held.items()} for i, s in enumerate(days)}
    known = {t: {asof_money.SHARES: n[-1] * 1e6, **({asof_money.RECEIPT: 1} if t == "ABROAD" else {})} for t, n in held.items()}
    monkeypatch.setattr(asof_money, "REPORTED", {"FEWER": [(20240328, 50e6), (20250630, 50e6)], "MORE": [(20240628, 300e6), (20241231, 300e6)], "NEAR": [(20250630, 108e6)], "NIGHT": [(20261231, 200e6)],
                                                 "ABROAD": [(20250630, 40e6)]})
    monkeypatch.setattr(asof_money, "mergers", lambda: {"MERGED": [[20241101, 20250115, 80e6]], "BOTH": [[20240601, 20250115, 60e6]]})
    monkeypatch.setattr(asof_money, "held", lambda: {"SHELL": [[20241015, 20e6]], "BOTH": [[20240930, 50e6]]})
    monkeypatch.setattr(asof_scan, "_today_statics", lambda tickers=None: known)
    monkeypatch.setattr(asof_archive, "kept_sessions", lambda: {20261204})
    monkeypatch.setattr(asof_scan, "_closes", lambda ts, ds: {(t, d): 10.0 for t in ts for d in ds})
    monkeypatch.setattr(asof_money, "_declared", lambda ts: {t: [(20250701, 2.0)] if t == "MERGED" else [] for t in ts})        # the 80 are 160 of today's
    monkeypatch.setattr(ss, "_load_once", lambda s: asof_archive.Session(asof_archive.encode_session(s, rows[s], "backfill")))
    monkeypatch.setattr(mh, "_weekly", lambda ds: list(range(len(ds))))
    _update(days, rows, columns=("market_cap", "ps", "fcf_yield"))
    size = lambda t: [v and round(v / 10e6, 1) for v in _drawn("market_cap", t)]
    assert size("MERGED") == [100, 100, 100, 100, 160, 160, 160, 170, 170] and _drawn("ps", "MERGED") == [4.0] * 9
    assert size("FEWER") == [50] * 7 + [55, 55] and _drawn("ps", "FEWER") == [2.0] * 7 + [4.0] * 2 and _drawn("fcf_yield", "FEWER") == [12.0] * 7 + [6.0] * 2
    assert size("MORE") == [300] * 9 and _drawn("ps", "MORE") == [12.0] * 3 + [None, 12.0] + [4.0] * 4
    assert size("NEAR") == [100] * 9 and _drawn("ps", "NEAR") == [4.0] * 9
    assert size("NIGHT") == [200] * 8 + [100]                                                       # a night of our own had its own
    assert size("SHELL") == [20, 20, 25, 20, 100] + [100] * 4 and _drawn("ps", "SHELL") == [0.8, 0.8, 4.0, None] + [4.0] * 5      # by its money, a quarter off is near
    # its number is on record until its last day, and its ratios with it; then only the merger's, over which they stand
    assert size("BOTH") == [50, 50, 50, 60, 60, 100, 100, 100, 100] and _drawn("ps", "BOTH") == [2.0] * 3 + [4.0] * 6
    said = lambda t: asof_money.COUNT_NOTE in mh.history("market_cap", [t], "HISTORY", today=NOW)["notes"]
    assert said("MERGED") and said("FEWER") and not said("NEAR")
    assert size("ABROAD") == [60] * 7 + [45, 45] and _drawn("ps", "ABROAD") == [None] * 7 + [4.0] * 2


def test_a_size_on_record_before_the_chart_begins(store, monkeypatch):
    """The ticker was another company's then: at the price of the day's own row, on the shares of that day."""
    days = [20240328, 20240628, 20240930, 20241231, 20261204]
    rows = {s: {t: {"price": 12.0, "market_cap": size, "shares_outstanding": size / 12.0} for t, size in (("LATER", 3e8), ("APART", 3e8))} for s in days}
    rows[20240628]["LATER"] = {"price": 11.0}
    monkeypatch.setattr(asof_money, "REPORTED", {})
    monkeypatch.setattr(asof_money, "mergers", dict)
    monkeypatch.setattr(asof_money, "held", dict)
    monkeypatch.setattr(asof_money, "covers", lambda: {"LATER": [[[20240328, 90e6], [20241231, 90e6]]]})
    monkeypatch.setattr(asof_scan, "_today_statics", lambda tickers=None: {t: {asof_money.SHARES: 25e6} for t in ("LATER", "APART")})
    monkeypatch.setattr(asof_archive, "kept_sessions", lambda: {20261204})
    monkeypatch.setattr(asof_scan, "_closes", lambda ts, ds: {(t, d): 24.0 for t in ts for d in ds if d >= 20241231})
    monkeypatch.setattr(asof_money, "_declared", lambda ts: {t: [(20230103, 3.0), (20250701, 0.5)] for t in ts})
    monkeypatch.setattr(ss, "_load_once", lambda s: asof_archive.Session(asof_archive.encode_session(s, rows[s], "backfill")))
    monkeypatch.setattr(mh, "_weekly", lambda ds: list(range(len(ds))))
    _update(days, rows, columns=("market_cap", "price"))
    assert [v and round(v / 1e8, 2) for v in _drawn("market_cap", "LATER")] == [10.8, 9.9, 10.8, 10.8, 3.0]
    assert [v and round(v / 1e8, 2) for v in _drawn("market_cap", "APART")] == [3.0] * 5


def test_a_receipt_is_set_against_the_price_that_was_paid(store, monkeypatch):
    """Santander stood at $2.44 in June 2020 and stands at $1.41 on the chart, which carries a spin-off since: by the chart its
    $42 billion were twice today's receipts. Diageo's filing counts four shares to a receipt, whatever was paid."""
    paid, chart = {20200615: 2.44, 20200630: 2.40, 20201231: 3.05, 20240628: 4.6, 20261204: 11.0}, {20200615: 1.41, 20200630: 1.387, 20201231: 1.763}
    rows = {s: {"SAN": {"price": p, "market_cap": p * 17.3e9, "shares_outstanding": 17.3e9},
                "DEO": {"price": 100.0, "market_cap": 100.0 * (5.8e8 if s == 20261204 else 2.4e9), "shares_outstanding": 2.4e9}} for s, p in paid.items()}
    known = {"SAN": {asof_money.SHARES: 14.6e9, asof_money.RECEIPT: 1}, "DEO": {asof_money.SHARES: 5.8e8, asof_money.RECEIPT: 1}}
    monkeypatch.setattr(asof_scan, "_today_statics", lambda tickers=None: known)
    monkeypatch.setattr(asof_archive, "kept_sessions", lambda: {20261204})
    monkeypatch.setattr(asof_scan, "_closes", lambda ts, ds: {(t, d): 100.0 if t == "DEO" else chart.get(d, paid[d]) for t in ts for d in ds})
    monkeypatch.setattr(asof_money, "_declared", lambda ts: {t: [] for t in ts})
    monkeypatch.setattr(ss, "_load_once", lambda s: asof_archive.Session(asof_archive.encode_session(s, rows[s], "backfill")))
    monkeypatch.setattr(mh, "_weekly", lambda days: list(range(len(days))))
    _update(list(rows), rows, columns=("market_cap",))
    assert _drawn("market_cap", "SAN") == pytest.approx([p * 17.3e9 for p in paid.values()], rel=1e-4)
    assert _drawn("market_cap", "DEO") == pytest.approx([5.8e10] * 5)
    monkeypatch.setattr(mh, "_factors", lambda sessions: pytest.fail("read a day for nothing"))
    assert mh._paid_over([20200630], np.ones(1, dtype=bool), []) == {}


def test_the_charts_own_price_counts_beside_the_one_paid(monkeypatch):
    """On the days since the spin-off the two are one."""
    monkeypatch.setattr(mh, "_marks", lambda days, rebuilt: [0, 2])
    monkeypatch.setattr(mh, "_factors", lambda sessions: {s: ({}, {"SAN": 1.73, "GE": 1.6} if s == 20200615 else {}) for s in sessions})
    assert mh._paid_over([20200615, 20200630, 20240628], np.ones(3, dtype=bool), ["SAN", "DEO"]) == {"SAN": {1.0, 1.73}}


def test_a_look_on_a_day_without_a_size_is_passed_over(monkeypatch):
    days, rebuilt, one = [20240628, 20240930, 20241231], np.ones(3, dtype=bool), {("DHR", d): 1.0 for d in (20240628, 20240930, 20241231)}
    monkeypatch.setattr(mh, "_factors", lambda sessions: {20240628: ({"DHR": (7.0, 1.0)}, {}), 20241231: ({}, {})})
    line = {"DHR": np.array([100.0, 100.0, np.nan])}
    assert mh._through("market_cap", days, rebuilt, ["DHR"], line, one)["DHR"] == pytest.approx([7.0, 7.0, 1.0])
    assert mh._through("market_cap", days, rebuilt, ["DHR"], line, {}) == {}                 # no price of any of them


def test_earnings_are_left_out_where_the_filings_learn_of_a_split_between_two_looks(sizes):
    # the value stood for all 500 million shares throughout; the filings counted 250 until the first half of 2024
    assert _drawn("pe_ttm", "HALF") == [3.0] * 8 + [None] + [3.0] * 7 and _drawn("market_cap", "HALF") == [1e10] * 16
    looked = {s: by for s, (by, _over) in mh._factors([20231229, 20240628]).items()}
    assert looked[20231229]["HALF"] == (1.0, 2.0) and "HALF" not in looked[20240628]


def test_a_market_value_no_filing_gives(store, monkeypatch):
    """Visa's was held on no day before the first night kept, NextEra's on none after the dataset's last (2026-10-06)."""
    held = {"VISA": [None] * 5, "NEXT": [None, 80e9, None, None, None], "TINY": [None] * 5, "KEPT": [3e9] * 5, "FUND": [None] * 5}
    days, price = [20140630, 20191231, 20241202, 20261020, 20261204], {"VISA": 300.0, "NEXT": 70.0, "TINY": 5.0, "KEPT": 3.0, "FUND": 50.0}
    today = {"VISA": {asof_money.SHARES: 2e9, asof_money.LARGE: 1}, "NEXT": {asof_money.SHARES: 2e9, asof_money.LARGE: 1}, "TINY": {asof_money.SHARES: 1e8}, "KEPT": {asof_money.SHARES: 1e9}, "FUND": {asof_money.SHARES: 4e7, asof_money.FUND: 1}}
    rows = {s: {t: {"price": price[t], "market_cap": price[t] * today[t][asof_money.SHARES] if s == 20261204 else held[t][i]} for t in price} for i, s in enumerate(days)}
    monkeypatch.setattr(asof_scan, "_today_statics", lambda tickers=None: {t: dict(k) for t, k in today.items() if tickers is None or t in tickers})
    monkeypatch.setattr(asof_archive, "kept_sessions", lambda: {20261204})
    monkeypatch.setattr(asof_scan, "_closes", lambda ts, ds: {(t, d): price[t] for t in ts for d in ds if (t, d) != ("VISA", 20191231)})
    monkeypatch.setattr(ss, "_load_once", lambda s: asof_archive.Session(asof_archive.encode_session(s, rows[s], "backfill")))
    monkeypatch.setattr(mh, "_weekly", lambda days: list(range(len(days))))
    _update(days, rows, columns=("market_cap",))
    assert _drawn("market_cap", "VISA") == [600e9, None, 600e9, 600e9, 600e9]                # no close that day: a gap
    assert _drawn("market_cap", "NEXT") == [None, 80e9, 140e9, 140e9, 140e9]                 # what was held before stands
    assert _drawn("market_cap", "TINY") == [None, None, None, 5e8, 5e8]                      # a small company's count years back is anybody's guess
    assert _drawn("market_cap", "FUND") == [None, None, None, 2e9, 2e9]                      # and a fund's more than a year back
    said = mh.history("market_cap", ["VISA"], "HISTORY", today=NOW)["notes"]
    assert said == [asof_money.COUNT_NOTE]


def test_a_line_gives_no_size_to_what_nobody_traded(store, monkeypatch):
    """Today's count on a past day of three small companies; two have made one share of a hundred since, and one of those traded."""
    days = [20250616, 20261020, 20261204]
    traded = {"WENT": 5e5, "TRADES": 4e7, "SAME": 5e5}
    today = {t: {asof_money.SHARES: 1e8} for t in traded}
    rows = {s: {"KEPT": {"market_cap": 3e9}, **{t: {"market_cap": 5e8 if s == 20261204 else None, "dollar_vol_30d": v} for t, v in traded.items()}} for s in days}
    monkeypatch.setattr(asof_scan, "_today_statics", lambda tickers=None: {t: dict(k) for t, k in today.items() if tickers is None or t in tickers})
    monkeypatch.setattr(asof_archive, "kept_sessions", lambda: {20261204})
    monkeypatch.setattr(asof_scan, "_closes", lambda ts, ds: {(t, d): 50.0 if d == 20250616 else 5.0 for t in ts for d in ds})
    monkeypatch.setattr(asof_money, "_declared", lambda ts: {t: [(20260302, 0.01)] for t in ts if t != "SAME"})
    monkeypatch.setattr(ss, "_load_once", lambda s: asof_archive.Session(asof_archive.encode_session(s, rows[s], "backfill")))
    monkeypatch.setattr(mh, "_weekly", lambda days: list(range(len(days))))
    _update(days, rows, columns=("market_cap", "dollar_vol_30d"))
    assert _drawn("market_cap", "WENT") == [None, 5e8, 5e8]                                   # $5 billion on half a million a day
    assert _drawn("market_cap", "TRADES") == _drawn("market_cap", "SAME") == [5e9, 5e8, 5e8]


#: Two rebuilt days, two nights kept with one that was lost between them, and a last one lost.
NIGHTS = [20261020, 20261203, 20261204, 20261207, 20261208, 20261209]


@pytest.fixture
def nights(store, monkeypatch):
    """KMB took over a company the filings do not count yet. SNDK split 8 for 1 on November 20. Visa has a size on no rebuilt day,
    but on the lost ones. A rebuild knows no short interest, and rates from other sources."""
    count = {"KMB": (0.33, 0.33, 0.61, 0.33, 0.62, 0.33), "SNDK": (0.145, 0.142, 1.13, 0.142, 1.14, 1.14), "V": (None, None, 1.8, 1.8, 1.81, 1.8)}
    price = {"KMB": 110.0, "SNDK": 100.0, "V": 440.0}
    own = {20261204, 20261208}
    rows = {s: {t: {"price": price[t], "market_cap": count[t][i] and count[t][i] * 1e9 * price[t], "shares_outstanding": count[t][i] and count[t][i] * 1e9,
                    "pe_ttm": (20.0 if s in own else 12.0) + i, "roe": 92.0 if s in own else 24.0, "rating_eps": 92.0 if s in own else 24.0, "rs_rank": 80.0 if s in own else 95.0,
                    "p_fcf": 9.0 + i if t == "V" or s not in own else None, "rsi14": 50.0 + i, "accdis": "B" if s in own else "C", "short_float_pct": 3.0 + i if s in own else None}
                for t in price} for i, s in enumerate(NIGHTS)}
    today = {"KMB": 0.62, "SNDK": 1.14, "V": 1.81}
    monkeypatch.setattr(asof_scan, "_today_statics", lambda tickers=None: {t: {asof_money.SHARES: n * 1e9, asof_money.LARGE: 1} for t, n in today.items() if tickers is None or t in tickers})
    monkeypatch.setattr(asof_money, "mergers", dict)                      # else a rebuilt day knows of it too
    monkeypatch.setattr(asof_archive, "kept_sessions", lambda: own)
    monkeypatch.setattr(asof_scan, "_closes", lambda ts, ds: {(t, d): price[t] for t in ts for d in ds})
    monkeypatch.setattr(asof_money, "_declared", lambda ts: {t: [] for t in ts})
    read = []
    monkeypatch.setattr(ss, "_load_once", lambda s: read.append(s) or asof_archive.Session(asof_archive.encode_session(s, rows[s], "backfill")))
    monkeypatch.setattr(mh, "_weekly", lambda days: list(range(len(days))))
    _update(NIGHTS, rows, columns=("market_cap", "pe_ttm", "roe", "rs_rank", "rsi14", "short_float_pct", "p_fcf"))
    monkeypatch.setattr(ss, "READS", {c: ss.READS[c] for c in ("accdis", "rating_eps")})         # what a formula reads, that job indexes
    ss.update_index(lambda s: asof_archive.Session(asof_archive.encode_session(s, rows[s], "backfill")), NIGHTS, {}, upload=False)
    return read


def test_a_lost_night_takes_the_size_of_the_night_after_it(nights):
    size = lambda t, by: [round(v / 1e9 / by, 3) for v in _drawn("market_cap", t)]
    assert size("KMB", 110) == [0.33, 0.33, 0.61, 0.62, 0.62, 0.62]                       # the last night there is answers for the last day
    assert size("SNDK", 100) == [pytest.approx(1.14, abs=0.03)] * 2 + [1.13, 1.14, 1.14, 1.14]
    # Visa's gap ends where the nights begin: that a lost night held a size does not make a gap between two values of it
    assert size("V", 440) == [1.81, 1.81, 1.8, 1.81, 1.81, 1.81]
    assert nights == [20261203]                                                           # and none of them is looked at closely


def test_a_lost_night_takes_what_no_price_gives_and_keeps_what_one_does(nights):
    assert _drawn("pe_ttm", "KMB") == [12, 13, 22, 24, 24, 24]
    assert _drawn("roe", "KMB") == _drawn("rating_eps", "KMB") == [24, 24, 92, 92, 92, 92]
    assert _drawn("rs_rank", "V") == [95, 95, 80, 80, 80, 80] and _drawn("short_float_pct", "V") == [None, None, 5, 7, 7, 7]
    assert _drawn("p_fcf", "V") == [9, 10, 11, 13, 13, 13] and _drawn("p_fcf", "KMB") == [9, 10, None, 12, None, 14]     # no night has one: the day's own
    assert _drawn("rsi14", "KMB") == [50, 51, 52, 53, 54, 55] and _drawn("accdis", "KMB") == [3, 3, 4, 3, 4, 3]


def test_the_groups_median_knows_a_lost_night_too(nights, monkeypatch):
    monkeypatch.setattr(mh, "GROUP_MIN", 3)
    monkeypatch.setattr(mh, "_group_members", lambda s, k: ("All", ["KMB", "SNDK", "V"]))
    assert mh.history("roe", ["V"], "HISTORY", "industry", today=NOW)["group"]["values"] == [24, 24, 92, 92, 92, 92]


def test_a_figure_worked_out_from_prices_is_taken_from_the_night_only_where_the_day_has_none(nights, monkeypatch):
    monkeypatch.setattr(mh, "BY_PRICE", (*mh.BY_PRICE, "short_float_pct"))
    assert _drawn("short_float_pct", "V") == [None, None, 5, 7, 7, 7]


def test_which_night_answers_for_a_lost_one(monkeypatch):
    monkeypatch.setattr(asof_archive, "kept_sessions", lambda: {20261204, 20261208, 20261210})
    assert [asof_archive.night_for(s) for s in (20261203, 20261204, 20261207, 20261208, 20261209, 20261211)] == [None, None, 20261208, None, 20261210, 20261210]
    assert asof_archive.night_for(20261207, set()) is None and asof_archive.night_for(20261207, {20261201}) == 20261201


def test_a_day_that_cannot_be_read_is_asked_for_again(sizes, monkeypatch):
    real = ss._load_once
    monkeypatch.setattr(ss, "_load_once", lambda s: None if s == 20230630 else real(s))
    first = _drawn("market_cap", "DHR")
    assert first[3] / 200e6 == pytest.approx(725.5, abs=1.5)                                 # its neighbours answer for it
    monkeypatch.setattr(ss, "_load_once", real)
    assert _drawn("market_cap", "DHR")[3] / 200e6 == pytest.approx(728) and sizes.count(20230630) == 1


def test_the_archive_knows_which_days_a_night_kept(tmp_path, monkeypatch):
    # the first night is in the rebuild's index alone, as a file it left as it was: without it the lost 7th came before them all
    index = {"nightly": {"20261207": {"at": 5.0}, "20261208": {"at": 9.0}},
             "backfill": {"20261203": {"at": 7.0}, "20261204": {"at": 8.0, "src": "nightly"}, "20261207": {"at": 8.0}, "20261208": {"at": 8.0}}}
    monkeypatch.setattr(asof_archive, "read_index", lambda source, **kw: index[source])
    monkeypatch.setattr(asof_archive, "cache_dir", lambda: str(tmp_path))
    monkeypatch.setattr(asof_archive, "_AVAIL", {"at": 0.0, "sessions": []})
    assert asof_archive.kept_sessions() == {20261204, 20261208}      # the 7th was rebuilt after its night
    assert asof_archive.published_at(20261207) == 8.0 and asof_archive.available_sessions() == [20261203, 20261204, 20261207, 20261208]
    seen = json.loads(json.dumps(asof_archive.view()))               # the process that counts a scan by day goes by the same nights
    monkeypatch.setattr(asof_archive, "_AVAIL", {"at": 0.0, "sessions": []})
    asof_archive.follow(seen)
    assert asof_archive.kept_sessions() == {20261204, 20261208} and asof_archive.night_for(20261207) == 20261208
