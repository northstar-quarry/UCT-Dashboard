"""`breadth_symbols.display_floor` answers without reading the exchange authority's rows (Lane Y2, 2026-12-22).

`library_rows()` asks it once per metric of every published universe, and `/api/ticker-search` (every keystroke),
`/api/breadth-symbols` and the indicator catalogue build those rows. It used to walk `universe_dates` -> `_rows`
(a cold SQLite walk after every deploy plus a sort of every session date, per metric, per request): the largest
leaf in the leader's busy threads at the 2026-12-22 market-hours cold boots.

The floor it returns is unchanged: `START[uid]` while the authority is in force, None otherwise
(tests/test_breadth_exch_authority.py pins the same values through `availability()` and `library_rows`).

Mutation proof: put `_exchange_availability(uid)` back in `display_floor` -> test_the_floor_reads_no_rows RED.
"""
from __future__ import annotations

import pytest

from api.services import breadth_exchange_authority as ea
from api.services import breadth_symbols as bs


@pytest.fixture
def no_reads(monkeypatch):
    def boom(*a, **k):
        raise AssertionError("display_floor read the authority's rows")
    monkeypatch.setattr(ea, "universe_dates", boom)
    monkeypatch.setattr(ea, "_rows", boom)


@pytest.mark.parametrize("uid", ["nyse", "nasdaq"])
def test_the_floor_reads_no_rows(no_reads, monkeypatch, uid):
    monkeypatch.setenv("BREADTH_AUTHORITY_EXCH", "v1")
    assert bs.display_floor(uid) == ea.START[uid]


def test_the_floor_is_none_while_the_authority_is_off(no_reads, monkeypatch):
    monkeypatch.delenv("BREADTH_AUTHORITY_EXCH", raising=False)
    assert bs.display_floor("nyse") is None and bs.display_floor("nasdaq") is None


def test_a_universe_outside_the_authority_has_no_floor_from_it(no_reads, monkeypatch):
    monkeypatch.setenv("BREADTH_AUTHORITY_EXCH", "v1")
    assert bs.display_floor("us") is None


def test_the_floor_is_the_one_availability_reports(monkeypatch):
    """Control: with rows readable, `_exchange_availability` (what `availability()` reports) names the same floor."""
    monkeypatch.setenv("BREADTH_AUTHORITY_EXCH", "v1")
    monkeypatch.setattr(ea, "universe_dates", lambda u, since="": ["2020-01-02", "2020-01-03"])
    for uid in ("nyse", "nasdaq"):
        assert bs._exchange_availability(uid)["floor"] == bs.display_floor(uid)


def test_library_rows_read_no_rows(no_reads, monkeypatch):
    monkeypatch.setenv("BREADTH_AUTHORITY_EXCH", "v1")
    rows = bs.library_rows(["nyse"])
    assert rows and all(r["floor"] == ea.START["nyse"] for r in rows)
