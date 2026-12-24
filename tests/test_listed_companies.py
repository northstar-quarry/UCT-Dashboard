"""A company that listed or changed its ticker after the curated list was last edited is still rated and still gets its analyst
target (2026-12-24: 242 companies above $300M were not, SPCX at $2.06T and BNY among them)."""
from __future__ import annotations

import sqlite3

import pytest

from api.services.research import ratings, ratings_universe as ru
from api.services.screener import analyst_pass as ap, listed_companies as lc


@pytest.fixture
def snapshot(tmp_path, monkeypatch):
    path = tmp_path / "screener.db"
    con = sqlite3.connect(path)
    con.execute("CREATE TABLE screener_rows (ticker TEXT, market_cap REAL, is_etf INTEGER, security_type TEXT)")
    con.executemany("INSERT INTO screener_rows VALUES (?,?,?,?)", [
        ("ZNEW", 2e12, 0, "Stock"), ("ZADR", 9e11, None, "ADR"), ("ZTINY", 2e8, 0, "Stock"), ("ZETF", 5e10, 1, "ETF"),
        ("ZUNK", 5e10, 0, None), ("ZNOCAP", None, 0, "Stock")])
    con.commit()
    con.close()
    monkeypatch.setenv("SCREENER_DB_PATH", str(path))


def test_the_companies_the_list_misses_join_it_and_nothing_else_does(snapshot):
    assert lc.with_listed({"AAPL"}) == {"AAPL", "ZNEW", "ZADR"}


def test_a_snapshot_that_cannot_be_read_leaves_the_curated_list_alone(monkeypatch, tmp_path):
    monkeypatch.setenv("SCREENER_DB_PATH", str(tmp_path / "none.db"))
    assert lc.with_listed({"AAPL"}) == {"AAPL"}
    assert not (tmp_path / "none.db").exists(), "a read must not create the file"


def test_an_empty_curated_list_still_reads_as_a_failed_load(snapshot):
    assert lc.with_listed(set()) == set()


def test_both_nightly_jobs_walk_the_joined_list(snapshot):
    assert {"AAPL", "ZNEW", "ZADR"} <= set(ru._load_universe())
    assert {"AAPL", "ZNEW", "ZADR"} <= ap._cap_universe()
    assert not {"ZTINY", "ZETF", "ZUNK"} & set(ru._load_universe())


def test_a_blank_last_row_from_the_fallback_history_is_dropped_never_printed(monkeypatch):
    nan = float("nan")
    monkeypatch.setattr(ratings, "_massive_history", lambda _s: None)

    class _Col(list):
        pass

    class _Df:
        empty = False
        index = ["2026-12-22", "2026-12-23"]

        def __getitem__(self, k):
            return _Col([100.0, nan]) if k == "Close" else _Col([5.0, nan])
    monkeypatch.setattr(ratings, "fetch_history", lambda *_a, **_k: _Df())
    monkeypatch.setattr(ratings, "get_fundamentals", lambda _s: {"fifty_two_week_high": 125.0})
    monkeypatch.setattr(ratings, "get_ownership", lambda _s: {})
    monkeypatch.setattr(ratings, "resolve_entity", lambda _s: (None, None))
    out = ratings.get_ratings("ZNAN")
    row = next(c for c in out["checkup"] if c["label"].startswith("Within 15%"))
    assert row["value"] == "80% of high" and row["status"] == "fail"
    assert "nan" not in repr(out).lower().replace("znan", "")
