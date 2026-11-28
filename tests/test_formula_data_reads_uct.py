"""⭐⭐ E106 Unit 2 -- the UCT half of the formula data vocabulary is the registry's (`breadth_symbols.SYMBOLS`), both
ways, and every reader merges it (the door, the server lanes)."""
from api.services import formula_data_reads_uct as u, breadth_symbols
from api.services import definition_conversation as dc, ast_interpret


def test_the_committed_file_is_the_registry():
    assert u.main(["--check"]) == 0
    reads = u.derive()
    assert [r["ticker"] for r in reads] == sorted(breadth_symbols.SYMBOLS)
    assert all(r["charts"] == ["D"] and r["venue"] == "bars" for r in reads)


def test_the_door_and_the_server_lanes_read_both_halves():
    both = dc.formula_data_reads()
    assert {"UCTHS", "UCTA50", "UCTFG", "EV-FED-T0", "ADVN.NY"} <= set(both)
    assert {"UCTHS", "UCTA50"} <= set(ast_interpret._formula_data_reads())


def test_a_uct_series_is_offered_on_a_daily_chart_and_not_below_a_day():
    here = {r["ticker"] for r in dc.data_turn_notes({"tf": "D"})["data_reads_inside"]}
    assert {"UCTHS", "UCTA50", "UCTEXP"} <= here
    assert dc.data_turn_notes({"tf": "W"}).get("data_reads_inside") and "UCTHS" not in {
        r["ticker"] for r in dc.data_turn_notes({"tf": "W"})["data_reads_inside"]}
