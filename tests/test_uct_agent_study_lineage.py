"""LINEAGE (AUDIT-1 ruling, 2026-11-29): the hard precondition for ever forwarding study rows to a model.

* Every computed column carries the sources of its inputs (`rank` carries its key's; the period columns carry the served
  records'), so no computed column is unsourced.
* Every op that READS a column to filter, exclude, rank or take a first-N adds that column's sources to its output
  table's `sources`, and `sources` flow to every descendant: a ticker list chosen by a value carries that value's source
  even though it holds only `symbol`.
* A read column of UNKNOWN lineage (no stated source) adds `UNKNOWN_LINEAGE`, which has no AI_USE entry: `none`.
* `exec.model_level` is the min over all of it, so one `none` input anywhere upstream keeps the result `none`.

Synthetic tables only; no store, no provider, no model.
"""
from __future__ import annotations

import pytest

from api.services.uct_agent.study import catalog, policy
from api.services.uct_agent.study import exec as X
from api.services.uct_agent.study.ops import IDENTITY_KEYS, UNKNOWN_LINEAGE, Table
from api.services.uct_agent.study.ops import table as T

FUND = ("fmp", "fundamentals")          # AI_USE values (the first per-source PR)
BARS = ("massive", "bars")              # AI_USE none


def _t(extra_cols, rows, sources=frozenset({FUND})):
    cols = [{"key": "symbol", "type": "text"}, {"key": "revenue", "type": "number", "source": FUND}] + list(extra_cols)
    return Table(type="table", columns=cols, rows=rows, sources=frozenset(sources))


ROWS = [{"symbol": f"S{i}", "revenue": 10.0 + i, "close": 5.0 - i, "score": 3.0 * i} for i in range(4)]
CLOSE = {"key": "close", "type": "number", "source": BARS}
SCORE = {"key": "score", "type": "number"}                      # NO stated source: unknown lineage


def _rank(t, by):
    return T._rank({"t": t}, {"by": by, "dir": "desc"}, {}).table


def _top(t, n=2):
    return T._top({"t": t}, {"n": n}, {}).table


def _filter(t, key, v):
    return T._filter({"t": t}, {"where": {"s": key, "op": "gt", "v": v}}, {}).table


def test_the_constants():
    assert IDENTITY_KEYS == ("symbol", "date")
    assert policy.level_of(UNKNOWN_LINEAGE) == "none" and not catalog.ai_authority(UNKNOWN_LINEAGE)


def test_a_rank_column_carries_its_keys_source_and_a_first_n_reads_it():
    base = _t([], ROWS)
    r = _rank(base, "revenue")
    assert r.column("rank")["source"] == FUND
    top = _top(r)
    assert top.keys() == ["symbol"] and top.sources == {FUND}
    assert X.model_level(top) == "values"


def test_a_choice_by_a_none_column_keeps_its_ticker_list_none_though_the_column_is_gone():
    """Rank by the market vendor's close (AI none), keep the top 2: the list holds only symbols, and is none."""
    base = _t([CLOSE], ROWS, sources={FUND, BARS})
    clean = _t([CLOSE], ROWS, sources={FUND})          # the table's own sources forgot BARS: the READ must still add it
    for t in (base, clean):
        top = _top(_rank(t, "close"))
        assert top.keys() == ["symbol"] and BARS in top.sources
        assert X.model_level(top) == "none"


def test_a_filter_by_a_none_column_taints_its_output_and_every_descendant():
    t = _t([CLOSE], ROWS, sources={FUND})
    f = _filter(t, "close", 3.0)
    assert BARS in f.sources and X.model_level(f) == "none"
    top = _top(_rank(f, "revenue"))
    assert BARS in top.sources and X.model_level(top) == "none"          # transitively, through the parent


def test_an_exclude_by_a_none_column_taints_its_output():
    t = _t([CLOSE], ROWS, sources={FUND})
    e = T._exclude({"t": t}, {"where": {"s": "close", "op": "gt", "v": 3.0}}, {}).table
    assert BARS in e.sources and X.model_level(e) == "none"


def test_unknown_lineage_counts_as_none():
    """A column with no stated source: read by a rank, its rank column is UNKNOWN_LINEAGE and the first-N is none."""
    t = _t([SCORE], ROWS)
    r = _rank(t, "score")
    assert r.column("rank")["source"] == UNKNOWN_LINEAGE
    assert UNKNOWN_LINEAGE in r.sources and X.model_level(r) == "none"
    top = _top(r)
    assert top.keys() == ["symbol"] and UNKNOWN_LINEAGE in top.sources and X.model_level(top) == "none"
    f = _filter(t, "score", 1.0)
    assert UNKNOWN_LINEAGE in f.sources and X.model_level(f) == "none"


def test_identity_keys_add_no_lineage():
    t = _t([], ROWS)
    f = T._filter({"t": t}, {"where": {"s": "symbol", "op": "eq", "v": "S1"}}, {}).table
    assert f.sources == {FUND} and X.model_level(f) == "values"


@pytest.mark.parametrize("chain", ["rank", "rank+top", "filter", "filter+rank+top"])
def test_no_computed_column_is_unsourced(chain):
    t = _t([], ROWS)
    out = t
    for step in chain.split("+"):
        out = {"rank": lambda x: _rank(x, "revenue"), "top": _top, "filter": lambda x: _filter(x, "revenue", 10.5)}[step](out)
    assert all(c.get("source") for c in out.columns if c["key"] not in IDENTITY_KEYS), out.columns


def test_a_first_n_reads_the_order_it_takes_even_when_the_table_forgot_it():
    """An ordered table whose `rank` column came from a none source, but whose `sources` do not say so: the first-N
    READS the rank, so it adds the rank's source itself (not only by inheriting the parent's `sources`)."""
    cols = [{"key": "symbol", "type": "text"}, {"key": "rank", "type": "count", "source": BARS}]
    t = Table(type="table", columns=cols, rows=[{"symbol": "S1", "rank": 1}, {"symbol": "S2", "rank": 2}],
              ordered=True, sources=frozenset({FUND}))
    top = _top(t)
    assert BARS in top.sources and X.model_level(top) == "none"
    # …and the order key of an ordered table with no rank column (a scan's own order)
    cols2 = [{"key": "symbol", "type": "text"}, {"key": "close", "type": "number", "source": BARS}]
    t2 = Table(type="table", columns=cols2, rows=[{"symbol": "S1", "close": 2.0}], ordered=True,
               sources=frozenset({FUND}), meta={"order_key": "close"})
    assert BARS in _top(t2, 1).sources


def test_a_used_key_that_names_no_column_at_this_step_fails_closed():
    """AUDIT-1 (lineage review): a first-N whose order_key column was dropped upstream (the table keeps the order but no
    longer the column) is unknown lineage, so none — never untainted."""
    t = Table(type="table", columns=[{"key": "symbol", "type": "text"}], rows=[{"symbol": "S1"}, {"symbol": "S2"}],
              ordered=True, sources=frozenset({FUND}), meta={"order_key": "close"})
    top = _top(t, 1)
    assert UNKNOWN_LINEAGE in top.sources and X.model_level(top) == "none"
    # a rank/filter over an absent key is refused by the op itself; the identity keys still add nothing
    f = T._filter({"t": _t([], ROWS)}, {"where": {"s": "symbol", "op": "eq", "v": "S1"}}, {}).table
    assert UNKNOWN_LINEAGE not in f.sources
