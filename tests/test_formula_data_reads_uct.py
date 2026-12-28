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
    from api.services.econ import fred
    fred_ids = {f"FRED:{s}" for s in fred.SERIES}                       # ⭐ (2026-11-30) UCT's FRED list
    from api.services import universe_pit                                # ⭐ (2026-11-30) sector / industry / theme / volume
    # (and VIX spot, owner ruling 2026-12-02: the VIX chart's own bars, `index_bars.index_alias`)
    # ⭐⭐ (lane D2, 2026-12-01) and the econ registry: ECON:<SYMBOL> for its V/U series, FRED:<ID> for its L series' copy
    # (the exact V/U set is railed off the registry's own JSON in tests/test_data_reach_d2_econ.py)
    econ = {r["ticker"] for r in reads if r["family"] in ("econ", "econ_fred")}
    assert len({t for t in econ if t.startswith("ECON:")}) == 30 and len(econ) == 30 + 68   # (2026-12-27: three of the 71 are in UCT's FRED list now)
    # ⭐⭐ (lane D2, 2026-12-01) and the Breadth Library's identities over universes with point-in-time membership
    from api.services import breadth_universes as bu
    from api.services import screener_series                             # ⭐ (2026-12-01, D3-A) screener columns
    library = {r["symbol"] for r in breadth_symbols.library_rows()
               if r["symbol"] and r["universe"] != bu.DEFAULT_UNIVERSE and bu.is_pit(r["universe"])}
    assert tickers == (set(breadth_symbols.SYMBOLS) | published | fred_ids | set(universe_pit.READS)
                       | {u.VIX_SPOT_READ["ticker"]} | econ | library
                       # ⭐⭐ (2026-12-01, lane D1) and the exchange breadth rows, whatever their stored status (gated where read)
                       | set(mi.EXCHANGE_SERIES_IDS | mi.HOUSE_SERIES_IDS)
                       # (lane D1 part 2) the cash indexes and the crypto pairs, each its chart's own bars
                       | {u.CASH_INDEX_PREFIX + s for s in u.CASH_INDEX_READS} | {"CRYPTO:BTCUSD"}
                       | {screener_series.ticker_of(c) for c in screener_series.ALL_READS})   # + D3-A screener columns (12-27: and the shared ones)
    assert {r["ticker"] for r in reads if r["family"] == "fred"} == fred_ids
    assert all(r["venue"] == "bars" for r in reads)
    by = {r["ticker"]: r for r in reads}
    assert by["UCTHS"]["charts"] == ["D"] and by["COT:ES:COMM"]["charts"] == ["D", "W"]
    assert "public Friday release" in by["COT:ES:COMM"]["words"]


def test_the_door_and_the_server_lanes_read_both_halves():
    both = dc.formula_data_reads()
    assert {"UCTHS", "UCTA50", "UCTFG", "EV-FED-T0", "ADVN.NY"} <= set(both)
    assert {"UCTHS", "UCTA50"} <= set(ast_interpret._formula_data_reads())


def test_a_uct_series_is_offered_on_a_daily_chart_and_not_below_a_day():
    # (2026-11-29: a turn is handed the reads its words point at, never all ~290: `DATA_READS_PER_TURN`)
    here = {r["ticker"] for r in dc.data_turn_notes({"tf": "D"}, "UCT breadth health score and exposure rating")["data_reads_inside"]}
    assert {"UCTHS", "UCTEXP"} <= here
    weekly = dc.data_turn_notes({"tf": "W"}, "UCT breadth health score")
    assert "UCTHS" not in {r["ticker"] for r in weekly.get("data_reads_inside") or []}


def test_a_turn_is_handed_only_the_reads_its_words_point_at_within_a_bound():
    import json
    plain = dc.data_turn_notes({"tf": "D"}, "plot the 21 EMA")
    assert "data_reads_inside" not in plain and "family" in plain["data_families"]
    cot = dc.data_turn_notes({"tf": "D"}, "COT commercials net position for ES")
    tickers = [r["ticker"] for r in cot["data_reads_inside"]]
    assert tickers[0] == "COT:ES:COMM" and len(tickers) <= dc.DATA_READS_PER_TURN
    # the DATA READS a turn is handed are bounded (was ~40,000 for every daily turn); `house_conventions` (#4043) is
    # the door's fixed readings for under-specified words, not a read, and has its own rail (test_house_conventions.py)
    reads = {k: v for k, v in cot.items() if k != "house_conventions"}
    assert len(json.dumps(reads)) < 12000
    pe = [r["ticker"] for r in dc.data_turn_notes({"tf": "D"}, "P/E ratio")["data_reads_inside"]]
    assert "EV-FED-T0" in pe                                 # the synonym: P/E reads earnings per share
    # a series held for members' scripts is handed when the words name it, and not on every turn (2026-12-27)
    from api.services.econ.fred import BY_WORDS, SERIES
    assert BY_WORDS < set(SERIES)
    assert not {f"FRED:{s}" for s in BY_WORDS} & {r["ticker"] for k in ("data_reads_inside", "data_reads_macro", "data_reads_fred") for r in cot[k]}
    for words, want in (("the unemployment rate", "FRED:UNRATE"), ("WTI crude oil spot price", "FRED:DCOILWTICO"), ("M2 money stock", "FRED:M2")):
        assert want in [r["ticker"] for r in dc.data_turn_notes({"tf": "D"}, words)["data_reads_inside"]]
    rev = [r["ticker"] for r in dc.data_turn_notes({"tf": "D"}, "revenue growth versus a year ago")["data_reads_inside"]]
    assert rev[0].startswith("EV-FRV")                       # the rare word outranks the common one ("year")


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
