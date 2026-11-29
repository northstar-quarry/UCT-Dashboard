"""⭐⭐ E106 Unit 2 -- the UCT half of the formula data vocabulary is the registry's (`breadth_symbols.SYMBOLS`), both
ways, and every reader merges it (the door, the server lanes)."""
from api.services import formula_data_reads_uct as u, breadth_symbols
from api.services import definition_conversation as dc, ast_interpret


def test_the_committed_file_is_the_registry():
    assert u.main(["--check"]) == 0
    reads = u.derive()
    tickers = {r["ticker"] for r in reads}
    from api.services.market_indicators import registry as mi
    published = {x.id for x in mi.SERIES.values() if x.status == "published"}
    assert tickers == set(breadth_symbols.SYMBOLS) | published         # both registries, nothing else
    assert all(r["venue"] == "bars" for r in reads)
    by = {r["ticker"]: r for r in reads}
    assert by["UCTHS"]["charts"] == ["D"] and by["COT:ES:COMM"]["charts"] == ["D", "W"]
    assert "public Friday release" in by["COT:ES:COMM"]["words"]


def test_the_door_and_the_server_lanes_read_both_halves():
    both = dc.formula_data_reads()
    assert {"UCTHS", "UCTA50", "UCTFG", "EV-FED-T0", "ADVN.NY"} <= set(both)
    assert {"UCTHS", "UCTA50"} <= set(ast_interpret._formula_data_reads())


def test_a_uct_series_is_offered_on_a_daily_chart_and_not_below_a_day():
    here = {r["ticker"] for r in dc.data_turn_notes({"tf": "D"})["data_reads_inside"]}
    assert {"UCTHS", "UCTA50", "UCTEXP"} <= here
    assert dc.data_turn_notes({"tf": "W"}).get("data_reads_inside") and "UCTHS" not in {
        r["ticker"] for r in dc.data_turn_notes({"tf": "W"})["data_reads_inside"]}


def test_a_data_read_is_refused_where_it_is_computed_never_at_authoring():
    """⭐⭐ E106: the shared placement walk runs under `max_lookback` (the door, the linter) AND in the evaluators: only
    the evaluators refuse a data read (by name), so authoring builds it and alerts / scans never answer it as a number."""
    import pytest
    from api.services import scan_definition
    for ticker in ("EV-FED-T0", "UCTHS"):
        tree = {"type": "op", "name": ">", "args": [{"type": "series", "name": "close"},
                {"type": "sym", "value": ticker, "args": [{"type": "series", "name": "close"}]}]}
        assert ast_interpret.max_lookback(tree) == 0                              # authoring: counted, not refused
        bars = [{"t": "2026-01-%02d" % i, "o": 1, "h": 1, "l": 1, "c": 1, "v": 1} for i in range(5, 15)]
        with pytest.raises(ast_interpret.TableRefusal) as exc:
            ast_interpret.interpret(tree, bars, opts={"tf": "D"})
        assert "alerts, scans and backtests do not read it yet" in str(exc.value)
        assert scan_definition._reads_formula_data(tree) is True
    # CONTROL: a plain symbol is neither a data read nor refused for being one
    spy = {"type": "sym", "value": "SPY", "args": [{"type": "series", "name": "close"}]}
    assert scan_definition._reads_formula_data(spy) is False
