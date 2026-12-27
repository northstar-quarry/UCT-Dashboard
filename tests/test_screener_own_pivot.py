"""A screen for one pattern shows, sorts and filters on THAT pattern's buy point. Every figure is invented.

`base_pivot_px` is the leading pattern's. On a Flat Base screen it was another pattern's for 14 of 31 stocks
(production, 2026-12-27), so the nightly build stores every matched pattern's own (`base_pivots`) and the one
column resolver (`query._Overlay.col_expr`) reads the asked pattern's out of it."""
import pytest

from api.services.screener import base_catalog, bases, query
from tests.test_screener_base_pivot import _bars_flat_base

FLAT = {"key": "base_structure", "op": "contains", "value": ",flat-base,"}
COLS = ["ticker", "base_pivot_px", "base_pivot_dist_pct"]


@pytest.fixture
def table(monkeypatch, tmp_path):
    monkeypatch.setenv("SCREENER_DB_PATH", str(tmp_path / "s.db"))
    from api.services.screener import snapshot_db
    snapshot_db.init_db()
    row = {"snapshot_date": "2026-12-24", "price": 100.0}
    snapshot_db.upsert_rows([
        # led by another pattern, 20% under that one's buy point and 2% under its own flat base's
        {**row, "ticker": "LED", "base_matches": ",advancing,flat-base,vcp,", "base_render": "Volatility Contraction (Flat Base)",
         "base_pivot_px": 125.0, "base_pivot_dist_pct": -20.0, "base_pivots": ",flat-base:102.04,vcp:125,"},
        {**row, "ticker": "OWN", "base_matches": ",advancing,flat-base,", "base_render": "Flat Base (Square Box) +1",
         "base_pivot_px": 110.0, "base_pivot_dist_pct": -9.09, "base_pivots": ",flat-base:110,square-box:111,"},
        # read tonight, and its flat base has no buy point
        {**row, "ticker": "NONE", "base_matches": ",advancing,flat-base,vcp,", "base_render": "Volatility Contraction (Flat Base)",
         "base_pivot_px": 101.0, "base_pivot_dist_pct": -0.99, "base_pivots": ",vcp:101,"},
        # not rebuilt since the column was added: answered only when the flat base is the one that leads
        {**row, "ticker": "OLDOWN", "base_matches": ",advancing,flat-base,", "base_render": "Flat Base",
         "base_pivot_px": 105.0, "base_pivot_dist_pct": -4.76},
        {**row, "ticker": "OLDLED", "base_matches": ",advancing,flat-base,vcp,", "base_render": "Volatility Contraction (Flat Base)",
         "base_pivot_px": 103.0, "base_pivot_dist_pct": -2.91},
    ])
    return snapshot_db


def _scan(filters, **more):
    got = query.run_scan({"filters": filters, "columns": COLS, "sort": {"key": "ticker", "dir": "asc"}, **more})
    return {r["ticker"]: r for r in got["rows"]}, [r["ticker"] for r in got["rows"]], got


def test_the_list_shows_the_asked_patterns_own_buy_point(table):
    rows, _order, _got = _scan([FLAT])
    assert {t: r["base_pivot_px"] for t, r in rows.items()} == {"LED": 102.04, "OWN": 110.0, "NONE": None, "OLDOWN": 105.0, "OLDLED": None}
    assert {t: r["base_pivot_dist_pct"] for t, r in rows.items()} == {"LED": -2.0, "OWN": -9.09, "NONE": None, "OLDOWN": -4.76, "OLDLED": None}
    assert {t: r.get("base_pivot_of") for t, r in rows.items()} == {"LED": "flat-base", "OWN": "flat-base", "NONE": None, "OLDOWN": "flat-base", "OLDLED": None}


def test_the_same_number_sorts_and_filters(table):
    _rows, order, _got = _scan([FLAT], sort={"key": "base_pivot_dist_pct", "dir": "desc"})
    assert order[:3] == ["LED", "OLDOWN", "OWN"]
    near = {"key": "base_pivot_dist_pct", "op": "between", "min": -5, "max": 0}
    rows, _order, got = _scan([FLAT, near])
    assert sorted(rows) == ["LED", "OLDOWN"] and got["total"] == 2
    assert query.coverage_for({"filters": [FLAT, near]})["missing_keys"] == {"base_pivot_dist_pct": 2}, "NONE and OLDLED"


def test_any_other_screen_keeps_the_leading_patterns(table):
    for filters in ([], [{"key": "price", "op": "gte", "min": 1}], [{**FLAT, "value": ",advancing,"}]):
        rows, _order, _got = _scan(filters)
        assert rows["LED"]["base_pivot_px"] == 125.0 and rows["LED"]["base_pivot_dist_pct"] == -20.0, filters
        assert "base_pivot_of" not in rows["LED"]
    rows, _order, _got = _scan([FLAT, {**FLAT, "value": ",vcp,"}])
    assert rows["LED"]["base_pivot_px"] == 125.0, "two patterns asked for: neither one is the screen's"


def test_a_screen_with_no_columns_named_answers_the_same(table):
    got = query.run_scan({"filters": [FLAT], "sort": {"key": "ticker", "dir": "asc"}})
    assert [r["base_pivot_px"] for r in got["rows"]] == [102.04, None, None, 105.0, 110.0]


def test_one_screen_of_a_board_never_lends_its_pattern_to_the_next(table):
    spec = {"columns": COLS, "sort": {"key": "ticker", "dir": "asc"}}
    flat, plain = query.run_scan_batch([{**spec, "filters": [FLAT]}, {**spec, "filters": []}])
    assert [r["base_pivot_px"] for r in flat["rows"]][0] == 102.04
    assert [r["base_pivot_px"] for r in plain["rows"]][0] == 125.0


def test_the_distance_is_measured_from_the_live_price():
    own = query._own_pivot([FLAT], {"base_pivot_px", "base_pivots", "base_render"})
    live = query._Overlay(on=True, columns={"price", "base_pivot_dist_pct"}, table="live_rows", predicate="1").with_own_pivot(own)
    said = live.col_expr("base_pivot_dist_pct")
    assert "COALESCE" in said and '"price"' in said and "flat-base:" in said
    assert query._Overlay(on=True, columns={"base_pivot_dist_pct"}, table="live_rows", predicate="1").own_pivot is None


def test_a_table_without_the_new_column_yet_still_answers():
    own = query._own_pivot([FLAT], {"base_pivot_px", "base_render"})
    assert "base_pivots" not in query.OFF.with_own_pivot(own).col_expr("base_pivot_px")
    assert query.OFF.own_pivot is None, "the shared one is never changed"


def test_only_a_name_from_the_catalogue_reaches_the_statement():
    known = {"base_pivot_px", "base_pivots", "base_render"}
    assert query._own_pivot([{**FLAT, "value": ",x') OR 1=1 --,"}], known) is None
    assert query._own_pivot([{**FLAT, "op": "in", "value": ",flat-base,"}], known) is None
    assert query._own_pivot([{**FLAT, "value": ",ema-crossback,"}], known) is None, "no buy point of its own"
    for s in base_catalog.ALL_STRUCTURES:
        got = query._own_pivot([{**FLAT, "value": base_catalog.match_value(s.key)}], known)
        assert (got is not None) == (s.pivot is not None), s.key


def test_the_build_stores_every_matched_patterns_own_buy_point(monkeypatch):
    out = bases.classify(_bars_flat_base())
    assert ",flat-base," in out["base_matches"]
    stored = dict(p.split(":") for p in out["base_pivots"].strip(",").split(","))
    withs = [k for k in out["base_matches"].strip(",").split(",") if base_catalog.by_key(k).pivot]
    assert "flat-base" in withs and list(stored) == withs
    assert out["base_pivots"][0] == out["base_pivots"][-1] == ","
    head = next(s for s in base_catalog.ALL_STRUCTURES if out["base_render"] == s.label or out["base_render"].startswith(s.label + " ("))
    assert float(stored[head.key]) == pytest.approx(out["base_pivot_px"], abs=1e-6)


def test_a_detector_that_fails_costs_one_number_not_the_row():
    class S:
        def __init__(self, pivot):
            self.pivot = pivot

    def boom(_ctx):
        raise RuntimeError("x")
    was = base_catalog.by_key
    try:
        base_catalog.by_key = {"a": S(boom), "b": S(lambda _c: 0.0001234), "c": S(None), "d": S(lambda _c: None), "e": S(lambda _c: 750000.5)}.get
        assert bases.own_pivots(None, ["a", "b", "c", "d", "e", "b", "zz"]) == ",b:0.000123,e:750000.5,"
        assert bases.own_pivots(None, ["c"]) == ","
        assert bases.own_pivots(None, ["a", "e"], {"a": 5.0}) == ",a:5,e:750000.5,"
    finally:
        base_catalog.by_key = was
    assert set(bases.classify([])) == set(bases.classify(_bars_flat_base())), "a refusal carries the same keys"
