"""One Screener metric over time (`api/services/metric_history.py`), built from real archive files.

Held here: a value sits on the session it describes; the group's median needs enough companies; a column added later gets
its whole history; a night adds one session and keeps the rest; an unreadable session is asked for again; nothing is
written from a record or a panel that could not be read; and a rebuilt day's money is settled as a past-day scan settles it."""
from __future__ import annotations

from datetime import date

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
    monkeypatch.setattr(asof_scan, "_today_statics", lambda tickers=None: {t: dict(KNOWN[t]) for t in tickers if t in KNOWN})
    monkeypatch.setattr(asof_archive, "kept_sessions", lambda: set(PAST[2:]))
    monkeypatch.setattr(asof_scan, "_closes", lambda ts, ss: asked.append(sorted(ts)) or {(t, s): CLOSES[t] for t in ts for s in ss if t in CLOSES})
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


def test_the_archive_knows_which_days_a_night_kept(tmp_path, monkeypatch):
    index = {"nightly": {"20261204": {"at": 5.0}, "20261207": {"at": 5.0}, "20261208": {"at": 9.0}},
             "backfill": {"20261203": {"at": 7.0}, "20261207": {"at": 8.0}, "20261208": {"at": 8.0}}}
    monkeypatch.setattr(asof_archive, "read_index", lambda source, **kw: index[source])
    monkeypatch.setattr(asof_archive, "cache_dir", lambda: str(tmp_path))
    monkeypatch.setattr(asof_archive, "_AVAIL", {"at": 0.0, "sessions": []})
    assert asof_archive.kept_sessions() == {20261204, 20261208}      # the 7th was rebuilt after its night
    assert asof_archive.published_at(20261207) == 8.0 and asof_archive.available_sessions() == [20261203, 20261204, 20261207, 20261208]
