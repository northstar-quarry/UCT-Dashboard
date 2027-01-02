"""⭐⭐ E106 Unit 8 + C9 -- THE SERVER LANES READ THE UCT DATA FAMILIES THE CHART READS, AND GET THE CHART'S NUMBERS.

* PARITY, one case per family: the chart's own column (``tests/fixtures/ast/unit8_server_families_parity.json``,
  WRITTEN by the browser engine, ``serverFamiliesParity.test.js``) against this lane's -- the route's own builders and
  the financial document monkeypatched to hand the SAME inputs the chart was handed, then
  ``ast_data_supply.supply`` + ``ast_interpret.interpret``. EXACT, on the chart's ISO bar keys and on the store's
  ``YYYYMMDD`` keys the alert lane actually holds.
* A LATE FEED NEVER FIRES AN ALERT: through ``indicator_alert_evaluator._evaluate_one_closed`` with a condition the
  stale value satisfies, the newest closed bar is past ``lateFrom`` and the alert answers no value and does not fire;
  the same alert on the feed ON SCHEDULE fires (the control).
* WHAT STAYS REFUSED, BY NAME: every family outside the server's supply, any read on another timeframe, the per-symbol
  financial reads in a universe sweep, and a plot that mixes the two venues (the chart refuses it too).
"""
from __future__ import annotations

import json
import math
from pathlib import Path

import pytest

from api.services import alert_user_series as aus
from api.services import ast_interpret
from api.services import ast_data_supply as fds

ROOT = Path(__file__).resolve().parents[1]
FIX = json.loads((ROOT / "tests" / "fixtures" / "ast" / "unit8_server_families_parity.json").read_text("utf-8"))
CLOSE = {"type": "series", "name": "close"}


def _sym(t):
    return {"type": "sym", "value": t, "args": [CLOSE]}


def _plain(col):
    return [None if (v is None or (isinstance(v, float) and math.isnan(v))) else v for v in col]


def _ints(bars):
    return [dict(b, t=int(b["t"].replace("-", ""))) for b in bars]


@pytest.fixture
def served(monkeypatch):
    """Hand the route's builders and the financial document whatever a case says, and nothing else."""
    state = {"bars": {}, "financial": None, "builds": [], "index": {}, "index_asked": [], "events": None}

    def breadth(t, tf="D", n=0):
        state["builds"].append(("breadth", t, tf))
        return state["bars"].get(t, {"ticker": t, "tf": tf, "bars": []})

    def mi(t, tf="D", n=0):
        state["builds"].append(("mi", t, tf))
        return state["bars"].get(t, {"ticker": t, "tf": tf, "bars": []})

    def route(kind):
        def build(t, tf="D", n=0):
            state["builds"].append((kind, t, tf))
            return state["bars"].get(t, {"ticker": t, "tf": tf, "bars": []})
        return build

    def held_index_bars(sym, tf="D", bars=600):
        """The index store as this server holds it: a case's ``INDEX:<symbol>`` rows, or what a test puts in
        ``state["index"]``, and nothing fetched."""
        state["index_asked"].append((sym, tf))
        if sym in state["index"]:
            return state["index"][sym]
        return (state["bars"].get("INDEX:" + sym) or {}).get("bars") or None

    monkeypatch.setattr("api.index_bars.held_index_bars", held_index_bars)
    monkeypatch.setattr("api.services.breadth_symbols.build_breadth_bars", breadth)
    monkeypatch.setattr("api.services.breadth_published.build_bars", route("published"))
    monkeypatch.setattr("api.services.market_indicators.series.build_bars", mi)
    monkeypatch.setattr("api.services.econ.formula_bars.build_bars", route("econ"))
    monkeypatch.setattr("api.services.fred_series.build_bars", route("fred"))
    # a universe whose membership is not verified in this checkout is another test's subject (lane D1)
    monkeypatch.setattr("api.services.formula_data_reads_uct.unserved_now", lambda t: None)
    monkeypatch.setattr("api.services.pine_financial.read", lambda s, now=None: state["financial"] or
                        {"symbol": s, "state": "pending"})
    monkeypatch.setattr("api.services.pine_financial.stage", lambda: "admins")
    monkeypatch.setattr("api.services.pine_events.read", lambda s, now=None: state["events"] or
                        {"symbol": s, "state": "pending"})
    monkeypatch.setattr("api.services.pine_events.stage", lambda: "admins")
    fds.clear_cache()
    yield state
    fds.clear_cache()


def _tickers(tree):
    out, stack = set(), [tree]
    while stack:
        n = stack.pop()
        if isinstance(n, dict):
            if n.get("type") == "sym":
                out.add(str(n["value"]))
            stack.extend(n.get("args") or [])
    return sorted(out)


def _server_column(case, chart, served):
    served["bars"] = case["bars"]
    served["financial"] = case["financial"]
    served["events"] = case.get("events")
    fds.clear_cache()
    symbols, refused = fds.supply(_tickers(case["tree"]), chart, tf="D", symbol=FIX["symbol"])
    assert refused == {}, refused
    return _plain(ast_interpret.interpret(case["tree"], chart, opts={"tf": "D", "symbols": symbols}))


# ═══ 1. parity, family by family ═══════════════════════════════════════════════════════════════════════════════════

@pytest.mark.parametrize("case", FIX["cases"], ids=lambda c: c["id"])
def test_the_server_column_is_the_charts_on_the_charts_bars(case, served):
    """ASKED: the case's tree on the chart's bars, from the chart's inputs. CLAIMED: the chart's column. DID: EXACT."""
    assert _server_column(case, FIX["chart"], served) == case["expect"]


@pytest.mark.parametrize("case", FIX["cases"], ids=lambda c: c["id"])
def test_and_on_the_stores_own_bar_keys(case, served):
    """The alert lane's bars are keyed ``YYYYMMDD`` (``local_bars.read_bars``), the chart's ``YYYY-MM-DD``: the supply
    keys each series as the bars it is placed on, so the column is the same number for number."""
    assert _server_column(case, _ints(FIX["chart"]), served) == case["expect"]


def test_the_fixture_covers_every_family_the_server_reads_and_is_not_vacuous():
    fams = {c["family"] for c in FIX["cases"]}
    assert set(fds.SERVER_BARS_FAMILIES) <= fams
    stores = set()
    for c in FIX["cases"]:
        for t in _tickers(c["tree"]):
            f = fds.financial_read_of(t)
            if f:
                stores.add(f["store"])
    # company filings are held by their own generated fixture (tests/test_ast_data_supply_filings.py); every other store
    # of the financial door by the one beside this (tests/test_ast_data_supply_document_reads.py, 2026-12-27)
    assert stores == set(fds.DOOR_CHECK_LANE_STORES) - {fds.FILINGS_STORE}
    assert {f for f, s in fds.server_financial_fields().items() if s in stores} == {
        "UCT_ATM_IV", "UCT_ATM_STRADDLE_PCT", "UCT_MARKET_TIDE_NET", "UCT_MARKET_TIDE_CALLS", "UCT_MARKET_TIDE_PUTS",
        "UCT_SHORT_INTEREST", "UCT_DAYS_TO_COVER", "UCT_SHORT_VOLUME_RATIO"}
    for c in FIX["cases"]:
        assert any(v is not None for v in c["expect"]) and any(v is None for v in c["expect"]), c["id"]


def test_a_late_case_is_withheld_from_late_from_and_computed_before_it(served):
    """The hand-checked anchor under the generated numbers: UCTHS stopped on 11-20, late from 11-24."""
    case = next(c for c in FIX["cases"] if c["id"].startswith("uct_breadth: UCTHS"))
    got = _server_column(case, FIX["chart"], served)
    days = [b["t"] for b in FIX["chart"]]
    assert all(v is None for d, v in zip(days, got) if d >= "2026-11-24")
    assert all(v is not None for d, v in zip(days, got) if d < "2026-11-24")
    # ⛔ CONTROL: the same rows with no freshness block are drawn to the end (the stale value carried)
    served["bars"] = {"UCTHS": {"bars": case["bars"]["UCTHS"]["bars"]}}
    fds.clear_cache()
    symbols, _ = fds.supply(["UCTHS"], FIX["chart"], tf="D")
    assert _plain(ast_interpret.interpret(case["tree"], FIX["chart"], opts={"tf": "D", "symbols": symbols}))[-1] == 1


def test_place_financial_is_the_charts_placement_by_hand():
    """`pineFinancial.js::placeFinancial` on daily bars: the 01-06 gap withholds itself and everything before it; a
    stale reading withholds; from the bar after the last unknown bar each session reads its own figure."""
    days = ["2026-01-05", "2026-01-06", "2026-01-07", "2026-01-08", "2026-01-09", "2026-01-12"]
    bars = [{"t": d} for d in days]
    field = {"points": [{"knownFrom": "2026-01-05", "v": 31, "staleFrom": "2026-01-10"},
                        {"knownFrom": "2026-01-06", "v": None, "staleFrom": None},
                        {"knownFrom": "2026-01-07", "v": 29, "staleFrom": "2026-01-12"},
                        {"knownFrom": "2026-01-08", "v": 30, "staleFrom": "2026-01-20"}]}
    got = fds.place_financial(field, bars)
    assert got["from"] == 2 and [r["c"] for r in got["series"]] == [29, 30, 30, 30]
    assert got["unknown"] == {"why": "gap", "day": "2026-01-06"}
    field["points"][-1]["staleFrom"] = "2026-01-12"
    got = fds.place_financial(field, bars)
    assert got["series"] == [] and got["unknown"] == {"why": "stale", "day": "2026-01-12"}


# ═══ 2. a late feed never fires an alert ════════════════════════════════════════════════════════════════════════════

def _definition(tree):
    return {"id": "u_00000000u801", "name": "u8", "version": 1, "meta": {"semantics": 2},
            "plots": [{"key": "value", "style": "line"}],
            "compute": {"kind": "ast", "fn": "u_00000000u801", "source": "x", "ast": tree}}


def _closed(monkeypatch, fn, bars, condition, threshold):
    from api.services import indicator_alert_evaluator as iae
    monkeypatch.setattr(iae, "_user_value_function", lambda alert, b=None: fn)
    alert = {"id": 1, "sym": "AAPL", "tf": "D", "indicator": "u_00000000u801.value", "condition": condition,
             "threshold": threshold, "params": "{}"}
    return iae._evaluate_one_closed(alert, bars, now_epoch=1_800_000_000)


def test_an_alert_never_fires_on_a_late_feed_and_fires_on_the_same_feed_on_schedule(served, monkeypatch):
    """ASKED: `sym('UCTHS', close)` crosses above 50, the feed STOPPED after 11-20 and a stale server carries its last
    value (59) to the end, the alert evaluated at the newest closed bar (12-04). CLAIMED: no value, no fire. CONTROL:
    the same rows with the feed on schedule fire (the value 59 is above 50), so the silence is the lateness."""
    case = next(c for c in FIX["cases"] if c["id"].startswith("uct_breadth: UCTHS"))
    bars = _ints(FIX["chart"])
    fn = aus._make_value_fn("u_00000000u801", "value", _definition(_sym("UCTHS")))
    assert fn.reads_data == ("UCTHS",) and fn.reads_symbols == ()
    served["bars"] = case["bars"]
    value, fired, i = _closed(monkeypatch, fn, bars, "above", 50)
    assert (value, fired) == (None, False) and i == len(bars) - 1
    # ⛔ AND THE FORMING LANE (the rollback lever) NEVER WALKS BACK TO THE STALE NUMBER
    assert aus.call_series(fn, bars, {}, tf="D", sym="AAPL") is None
    on_time = dict(case["bars"]["UCTHS"], freshness=dict(case["bars"]["UCTHS"]["freshness"],
                                                        lastUpdated="2026-12-04", nextDue="2026-12-07",
                                                        lateFrom="2026-12-08"))
    served["bars"] = {"UCTHS": on_time}
    fds.clear_cache()
    value, fired, _ = _closed(monkeypatch, fn, bars, "above", 50)
    assert value == 59 and fired is True


def test_a_late_financial_reading_never_fires_either(served, monkeypatch):
    """The ATM IV's last reading stale (older than five days at the newest bar): no value, no fire."""
    days = [b["t"] for b in FIX["chart"]]
    served["financial"] = {"symbol": "AAPL", "state": "ready", "familyState": "ok", "fields": {
        "UCT_ATM_IV:D": {"state": "ok", "knownFrom": days[0], "points": [
            {"knownFrom": d, "v": 40.0, "staleFrom": "2026-11-30"} for d in days[:15]]}}}
    fn = aus._make_value_fn("u_00000000u801", "value", _definition(_sym("EV-FIV-D0")))
    value, fired, _ = _closed(monkeypatch, fn, _ints(FIX["chart"]), "above", 30)
    assert (value, fired) == (None, False)
    served["financial"]["fields"]["UCT_ATM_IV:D"]["points"][-1]["staleFrom"] = "2026-12-30"
    fds.clear_cache()
    value, fired, _ = _closed(monkeypatch, fn, _ints(FIX["chart"]), "above", 30)
    assert value == 40.0 and fired is True


def test_a_document_still_gathering_answers_nothing_never_a_number(served, monkeypatch):
    fn = aus._make_value_fn("u_00000000u801", "value", _definition(_sym("EV-FSI-D0")))
    served["financial"] = None                       # `pine_financial.read` answers pending
    assert set(fn.column(_ints(FIX["chart"]), {}, "D", "AAPL")) == {None}
    assert set(fn.column(_ints(FIX["chart"]), {}, "D", None)) == {None}      # no symbol named: nothing


# ═══ 3. what stays refused, by name ═════════════════════════════════════════════════════════════════════════════════

#: ⭐⭐ (2026-12-27) THE MARKET-WIDE FAMILIES THE SERVER LANES DO NOT READ YET, each with why. ⛔ IT MAY ONLY SHRINK. A family
#: the vocabulary gains is read by alerts, scans and backtests (through the route's own producer) or is named here on
#: purpose. ⚰️ Nothing forced that choice, and four families (258 reads) drew on the chart while alerts refused them.
NOT_YET = {
    "crypto": "the pair's bars are served only to a caller the crypto switch admits; a server lane has no caller",
}


def test_every_market_wide_family_is_read_by_the_server_or_named_as_not_yet():
    reads = ast_interpret._formula_data_reads()
    fams = {r["family"] for r in reads.values() if r.get("venue") == "bars"}
    served = set(fds.SERVER_BARS_FAMILIES) | set(fds.SERVER_UNIVERSE_FAMILIES)
    assert fams - served == set(NOT_YET), "a `bars` family nobody decided about: serve it, or name it in NOT_YET"
    assert set(fds.ROUTE_SERIES_FAMILIES) <= fams                      # (non-vacuity: the names are the vocabulary's)
    # the count a member is told: the reads an alert on a daily chart can make
    assert sum(1 for t in reads if fds.is_server_read(t)) == 958      # (2027-01-01: + each report's EPS surprise, revenue, revenue estimate and revenue surprise, and seven reports back of each; + insider buys alone, insider sells alone, a symbol's sector fund with a past; 12-31: + the published Sahm rule reading; + trades by members of Congress, revenue by segment, earnings calls, then headlines, blocks, prints, holders, the chain; 12-27: + the 46 shared screener reads; 12-28: + the four cash indexes, + the five event reads)
    assert len(reads) == 965      # (12-31: + the same eleven; 12-30: + the options picture as it stands now, `EV-FOS-D0`)


def test_a_series_is_asked_of_the_family_the_route_serves_it_from(served):
    """ONE dispatch (`bars.serve_family`), ONE producer per family (`bars.formula_read_payload`): a UCT breadth series
    and a Breadth Library one are the series AS PUBLISHED (the chart's, `UCT_BREADTH_AS_PUBLISHED`), an economic one
    the econ door's, a FRED one the FRED door's."""
    row = {"t": "2026-12-04", "o": 1, "h": 1, "l": 1, "c": 1, "v": 0}
    for t in ("UCTA50", "NYSE:ADV", "ECON:UST10Y2Y", "FRED:DGS10", "FRED:AMTMNO", "CBOE:VVIX"):
        served["bars"][t] = {"ticker": t, "tf": "D", "bars": [row]}
        assert fds.bars_payload(t)["bars"] == [row], t
    assert [b[:2] for b in served["builds"]] == [("published", "UCTA50"), ("published", "NYSE:ADV"), ("econ", "ECON:UST10Y2Y"),
                                                 ("fred", "FRED:DGS10"), ("fred", "FRED:AMTMNO"), ("mi", "CBOE:VVIX")]
    # a ticker that is no such series reads nothing here (a stock is the bar store's, never this door's)
    assert fds.bars_payload("AAPL") == {}


def test_the_owners_switch_reads_a_uct_breadth_series_as_published_like_the_chart(served, monkeypatch):
    """`UCT_BREADTH_AS_PUBLISHED`: on (since 2026-12-28), the route's own (`breadth_published`), the chart's series;
    off (the rollback), the reconstructed one."""
    row = {"t": "2026-12-04", "o": 1, "h": 1, "l": 1, "c": 1, "v": 0}
    served["bars"]["UCTA50"] = {"ticker": "UCTA50", "tf": "D", "bars": [row]}
    assert fds.UCT_BREADTH_AS_PUBLISHED is True
    assert fds.bars_payload("UCTA50")["bars"] == [row] and served["builds"][-1][:2] == ("published", "UCTA50")
    assert not any(b[0] == "breadth" for b in served["builds"])        # the reconstructed series is never built
    fds.clear_cache()
    monkeypatch.setattr(fds, "UCT_BREADTH_AS_PUBLISHED", False)
    assert fds.bars_payload("UCTA50")["bars"] == [row] and served["builds"][-1][:2] == ("breadth", "UCTA50")


@pytest.mark.parametrize("ticker", ["ADVN.NY", "DECL.NQ", "ADD", "UNCH.NY"])
def test_a_family_the_server_does_not_supply_is_refused_by_name(ticker):
    assert ticker in ast_interpret._formula_data_reads() and not fds.is_server_read(ticker)
    with pytest.raises(aus.AdmissionRefused) as exc:
        aus._make_value_fn("u_00000000u801", "value", _definition(_sym(ticker)))
    assert fds.NOT_ON_SERVER in str(exc.value) and ticker in str(exc.value)
    # and the evaluator still refuses it, whatever list is handed under its name
    with pytest.raises(ast_interpret.TableRefusal):
        ast_interpret.interpret(_sym(ticker), FIX["chart"], opts={"tf": "D", "symbols": {ticker: list(FIX["chart"])}})


def test_a_plain_list_under_a_data_reads_name_is_not_a_supply():
    """⛔ The evaluator answers a data read only from the supply's own series: a store read or a hand-built list under
    the same key (unplaced, unmarked) keeps the refusal."""
    with pytest.raises(ast_interpret.TableRefusal):
        ast_interpret.interpret(_sym("UCTHS"), FIX["chart"], opts={"tf": "D", "symbols": {"UCTHS": list(FIX["chart"])}})


def test_another_timeframe_and_a_sweep_are_refused_by_name(served):
    assert fds.lane_refusal("UCTHS", "W")[0] == fds.TIMEFRAME
    assert fds.lane_refusal("UCTHS", "60")[0] == fds.TIMEFRAME
    assert fds.lane_refusal("UCTHS", "D") is None and fds.lane_refusal("UCTHS", "1D") is None
    assert fds.lane_refusal("EV-FIV-D0", "D", sweep=True)[0] == fds.SWEEP
    assert fds.lane_refusal("EV-FMT-D0", "D", sweep=True)[0] == fds.SWEEP   # the tide rides each symbol's document
    # ⭐⭐ (2026-11-30) a company's filings ARE swept now, per symbol, from the copy UCT holds (`SweepSupply`)
    assert fds.lane_refusal("EV-FED-QB4", "D", sweep=True) is None
    assert fds.lane_refusal("UCTHS", "D", sweep=True) is None
    fn = aus._make_value_fn("u_00000000u801", "value", _definition(_sym("UCTHS")))
    assert fds.TIMEFRAME in fn.withheld(FIX["chart"], {}, "W")
    assert set(fn.column(FIX["chart"], {}, "W", "AAPL")) == {None}


def test_a_uct_series_and_a_financial_read_in_one_formula_is_the_charts_column_through_the_alert_lane(served, monkeypatch):
    """⭐ (2026-12-12) refused as ``data-read:mixed-venues`` while the chart refused it; the chart draws it now (#5074). The
    alert's own value function, end to end, equals the chart's column for the same inputs, on both bar keyings."""
    case = next(c for c in FIX["cases"] if c["family"] == "mixed_venues")
    served["bars"], served["financial"] = case["bars"], case["financial"]
    fn = aus._make_value_fn("u_00000000u801", "value", _definition(case["tree"]))
    assert fn.reads_data == ("EV-FIV-D0", "UCTA50")
    for chart in (FIX["chart"], _ints(FIX["chart"])):
        aus._SYMBOL_CACHE.clear()
        fds.clear_cache()
        assert _plain(aus.call_series(fn.column, chart, {}, tf="D", sym=FIX["symbol"])) == case["expect"]
    assert aus.data_read_refusal(["UCTA50", "EV-FIV-D0"]) is None


def test_a_store_ticker_beside_a_data_read_keeps_its_own_supply(served, monkeypatch):
    """`sym('SPY', close) - sym('UCTA50', close)`: SPY still comes from the store loader, UCTA50 from the supply."""
    monkeypatch.setattr("api.services.local_bars.read_bars", lambda s, tf, want: _ints(FIX["chart"]))
    aus._SYMBOL_CACHE.clear()
    case = FIX["cases"][0]
    served["bars"] = case["bars"]
    tree = {"type": "op", "name": "-", "args": [_sym("SPY"), _sym("UCTA50")]}
    fn = aus._make_value_fn("u_00000000u801", "value", _definition(tree))
    assert fn.reads_symbols == ("SPY",) and fn.reads_data == ("UCTA50",)
    col = aus.call_series(fn.column, _ints(FIX["chart"]), {}, tf="D", sym="AAPL")
    a50 = {r["t"]: r["c"] for r in case["bars"]["UCTA50"]["bars"]}
    for b, v in zip(FIX["chart"], col):
        assert v == (b["c"] - a50[b["t"]] if b["t"] in a50 else None)


def test_the_nightly_recheck_names_a_data_read_instead_of_comparing_it(monkeypatch):
    """H8's re-check pins last night's bars; a UCT data series is not the bar store's (a late feed fills in), so a plot
    reading one is named `not-rechecked` with its reason, never computed against a moved series as "a change"."""
    from api.services import definition_recheck as dr, user_definitions
    monkeypatch.setattr(user_definitions, "engine_withheld_reason", lambda row: None)
    monkeypatch.setattr(aus, "_gate_lane", lambda row: None)
    monkeypatch.setattr(aus, "_gate_budget", lambda d, i: None)
    row = {"def_id": "u_00000000u801", "definition": _definition(_sym("UCTHS"))}
    with pytest.raises(dr.NotComputable) as exc:
        dr.compute_columns(row, _ints(FIX["chart"]), "SPY", "D")
    assert "UCT data (UCTHS)" in exc.value.sentence


# ═══ 4. the sweeps: scans and screen backtests ══════════════════════════════════════════════════════════════════════

def test_the_scan_door_admits_uct_series_and_refuses_the_rest_by_name():
    from api.services import scan_definition
    for t in ("UCTHS", "AAII:BULLS", "COT:ES:COMM", "CBOE:VVIX", "US:MCO"):
        assert scan_definition.formula_data_sweep_refusal(_sym(t)) is None, t
    for t in ("EV-FIV-D0", "EV-FMT-D0", "EV-FSI-D0", "EV-EA-00"):
        why = scan_definition.formula_data_sweep_refusal(_sym(t))
        assert why and t in why, t
    assert scan_definition._reads_formula_data(_sym("UCTHS")) is True       # still a data read, just a served one


def test_a_screen_backtest_reads_a_uct_series_with_its_freshness_and_refuses_a_per_symbol_read(served):
    """`sym('UCTHS', close) > 50` backtested over one symbol whose bars are the chart's: answered (not refused), and
    the late feed's bars are never evaluated; a per-symbol financial read is refused by name."""
    from api.services.screener import backtest as bt
    case = next(c for c in FIX["cases"] if c["id"].startswith("uct_breadth: UCTHS"))
    served["bars"] = case["bars"]
    tree = {"type": "op", "name": ">", "args": [_sym("UCTHS"), {"type": "num", "value": 50}]}
    bars = FIX["chart"]
    r = bt.run_backtest(tree, ["AAA"], bars[0]["t"], bars[-1]["t"], bars_for=lambda s: list(bars), min_signals=1,
                        horizons=(1,))
    assert r.refused is None, r.detail
    late = sum(1 for b in bars if b["t"] >= "2026-11-24")
    assert 0 < r.evaluated_dates <= len(bars) - late
    refused = bt.run_backtest(_sym("EV-FIV-D0"), ["AAA"], bars[0]["t"], bars[-1]["t"], bars_for=lambda s: list(bars))
    assert refused.refused == "data_read" and "EV-FIV-D0" in refused.names


# ═══ 5. a cash index (2026-12-28) ═══════════════════════════════════════════════════════════════════════════

def _index_rows(days):
    import calendar
    return [{"t": calendar.timegm((int(d[:4]), int(d[5:7]), int(d[8:10]), 0, 0, 0)), "o": 100.0 + i, "h": 101.0 + i,
             "l": 99.0 + i, "c": 100.5 + i, "v": 0} for i, d in enumerate(days)]


@pytest.fixture
def index_held(served):
    """``served["index"][<symbol>]``: the daily bars the index store holds (``served``'s ``held_index_bars``)."""
    return served


def test_an_index_read_is_the_held_bars_of_its_own_chart_each_close_on_its_session(index_held):
    days = ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"]
    index_held["index"]["SPX"] = _index_rows(days)
    bars = [{"t": int(d.replace("-", ""))} for d in days]
    got, refused = fds.supply(["INDEX:SPX"], bars, tf="D", symbol="AAPL")
    assert not refused
    series = got["INDEX:SPX"]
    assert [(b["t"], b["c"]) for b in series] == [(20261201, 100.5), (20261202, 101.5), (20261203, 102.5),
                                                  (20261204, 103.5)]
    assert index_held["index_asked"] == [("SPX", "D")]           # the index's own symbol, the held copy, once
    # dated as a daily feed: the next session is due, the one after it is late
    assert series.freshness["lastUpdated"] == "2026-12-04" and series.freshness["historyBegins"] == "2026-12-01"
    assert series.freshness["nextDue"] == "2026-12-07" and series.freshness["lateFrom"] == "2026-12-09"
    assert fds.is_market_series("INDEX:SPX") and fds.is_sweepable("INDEX:SPX")
    assert fds.lane_refusal("INDEX:SPX", "D", sweep=True) is None


def test_a_session_the_held_index_does_not_reach_is_unknown_never_the_session_before(index_held):
    """The held copy ends 12-03; the chart has 12-04. That bar answers nothing: it never reads 12-03's close."""
    days = ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"]
    index_held["index"]["NDX"] = _index_rows(days[:3])
    bars = [{"t": int(d.replace("-", "")), "o": 1.0, "h": 1.0, "l": 1.0, "c": 1.0, "v": 1} for d in days]
    got, refused = fds.supply(["INDEX:NDX"], bars, tf="D")
    assert not refused
    tree = _sym("INDEX:NDX")
    column = _plain(ast_interpret.interpret(tree, bars, opts={"tf": "D", "symbols": got}))
    assert column[:3] == [100.5, 101.5, 102.5]
    assert column[3] is None                                     # unknown, not 102.5 carried forward
    mask = ast_interpret.sym_alignment_mask(tree, bars, {"symbols": got})
    assert mask is not None and mask[3] == 1 and mask[:3] == [0, 0, 0]


def test_an_index_this_server_holds_no_bars_for_answers_by_name(index_held):
    got, refused = fds.supply(["INDEX:RUT"], [{"t": 20261204}], tf="D")
    assert not got and refused["INDEX:RUT"][0] == fds.UNAVAILABLE
    assert "Russell 2000" in refused["INDEX:RUT"][1] and "holds no rows" in refused["INDEX:RUT"][1]


def test_an_index_is_read_on_a_daily_chart_only_and_a_stock_named_like_one_is_not_this_read(index_held):
    assert fds.lane_refusal("INDEX:SPX", "60")[0] == fds.TIMEFRAME
    index_held["index"]["SPX"] = _index_rows(["2026-12-04"])
    assert fds.bars_payload("SPX") == {}                         # a bare index symbol is not a vocabulary read
    assert fds.bars_payload("AAPL") == {}


def test_an_alert_on_an_index_fires_on_its_newest_held_session_and_is_silent_when_the_copy_ends_early(index_held, monkeypatch):
    """ASKED: `sym('INDEX:SPX', close)` above 6000 at the newest closed bar (12-04). The held copy reaches 12-04: the
    alert reads that close and fires. CONTROL: the same copy ending 12-03 (a higher close than the threshold all the
    same): no value, no fire, and the forming lane never walks back to 12-03's number."""
    bars = _ints(FIX["chart"])
    days = [b["t"] for b in FIX["chart"]]
    fn = aus._make_value_fn("u_00000000u801", "value", _definition(_sym("INDEX:SPX")))
    assert fn.reads_data == ("INDEX:SPX",) and fn.reads_symbols == ()
    index_held["index"]["SPX"] = [dict(r, c=6900.0 + i) for i, r in enumerate(_index_rows(days))]
    value, fired, i = _closed(monkeypatch, fn, bars, "above", 6000)
    assert (value, fired) == (6900.0 + len(days) - 1, True) and i == len(bars) - 1
    index_held["index"]["SPX"] = index_held["index"]["SPX"][:-1]
    fds.clear_cache()
    value, fired, _ = _closed(monkeypatch, fn, bars, "above", 6000)
    assert (value, fired) == (None, False)
    assert aus.call_series(fn, bars, {}, tf="D", sym="AAPL") is None


def test_the_doors_own_check_of_a_build_still_reads_an_index_its_own_way(served):
    """The alert lane answers an index now; the door's check of a build keeps the route it had (the chart's engine
    over the held series, `door_self_verify.market_columns`), as it does for the families of 2026-12-27."""
    from api.services import door_self_verify as dsv
    assert fds.lane_refusal("INDEX:SPX") is None                       # the lane answers it...
    assert dsv.market_read("INDEX:SPX") and dsv.market_read("INDEX:RUT")   # ...and the check's route is unchanged
    assert dsv.market_read("ECON:UST10Y2Y")
    assert not dsv.market_read("SCR:BETA") and not dsv.market_read("EV-FIV-D0")   # CONTROL: the lane's own reads


# ═══ 6. the chart symbol's own earnings, dividends and splits (2026-12-28) ═══════════════════════════════════════

def _events(**families):
    doc = {"schema": "uct.pine-events/v1", "symbol": "AAPL", "state": "ready", "refreshedAt": 1,
           "families": {f: {"state": "empty", "rows": [], "knownFrom": None} for f in ("earnings", "dividends", "splits")}}
    doc["families"].update(families)
    return doc


def _fam(known_from, rows, state="ok"):
    return {"state": state, "rows": rows, "knownFrom": known_from}


EARNINGS = [{"date": "2026-11-05", "actual": 1.64, "estimate": 1.5}, {"date": "2026-11-18", "actual": 1.71, "estimate": 1.8}]


def test_the_five_event_reads_are_the_servers_and_no_other_spelling_is():
    for t in ("EV-EA-00", "EV-EE-00", "EV-DG-00", "EV-SN-00", "EV-SD-00"):
        assert fds.event_read_of(t) and fds.is_server_read(t) and fds.lane_refusal(t, "D") is None, t
        assert fds.lane_refusal(t, "60")[0] == fds.TIMEFRAME
        # a scan or a backtest holds no events document for every symbol it sweeps: refused there, by name
        assert fds.lane_refusal(t, "D", sweep=True)[0] == fds.SWEEP and not fds.is_sweepable(t)
    # another pairing, a field UCT does not hold, a made-up spelling: not a read of this lane
    for t in ("EV-EA-11", "EV-ES-00", "EV-DN-00", "EV-ZZ-00"):
        assert fds.event_read_of(t) is None, t


def test_an_alert_on_an_earnings_surprise_reads_the_report_on_the_session_after_it(served, monkeypatch):
    """ASKED: reported EPS less the estimate, above 0, at the newest closed bar. The newest report (11-18) missed by
    0.09: no fire. CONTROL: the same alert evaluated on the bars up to 11-18, when the report in force is 11-05's beat
    (the 11-18 report is read from 11-19 on, never on its own day): it fires."""
    served["events"] = _events(earnings=_fam("2026-11-05", EARNINGS))
    tree = {"type": "op", "name": "-", "args": [_sym("EV-EA-00"), _sym("EV-EE-00")]}
    fn = aus._make_value_fn("u_00000000u801", "value", _definition(tree))
    assert set(fn.reads_data) == {"EV-EA-00", "EV-EE-00"}
    bars = _ints(FIX["chart"])
    value, fired, _ = _closed(monkeypatch, fn, bars, "above", 0)
    assert round(value, 6) == -0.09 and fired is False
    upto = [b for b in bars if b["t"] <= 20261118]
    value, fired, _ = _closed(monkeypatch, fn, upto, "above", 0)
    assert round(value, 6) == 0.14 and fired is True


@pytest.mark.parametrize("doc,said", [
    (None, "gathering"),                                                         # no copy in hand yet
    (_events(), "holds no earnings report"),                                     # the symbol has none
    (_events(earnings=_fam("2026-11-05", EARNINGS, state="unavailable")), "could not refresh"),   # a kept copy is NOT read
    (_events(earnings={"state": "refused", "rows": [], "knownFrom": None}), "not available"),
    (dict(_events(earnings=_fam("2026-11-05", EARNINGS)), symbol="MSFT"), "another symbol"),
])
def test_every_state_the_chart_refuses_answers_nothing_here_by_name(served, monkeypatch, doc, said):
    served["events"] = doc
    got = fds.event_series("EV-EA-00", _ints(FIX["chart"]), "AAPL")
    assert isinstance(got, tuple) and got[0] == fds.UNAVAILABLE and said in got[1], got
    fn = aus._make_value_fn("u_00000000u801", "value", _definition(_sym("EV-EA-00")))
    value, fired, _ = _closed(monkeypatch, fn, _ints(FIX["chart"]), "above", -1000)
    assert (value, fired) == (None, False)


def test_a_dividend_in_another_currency_is_refused_and_the_door_switched_off_reads_nothing(served, monkeypatch):
    rows = [{"exDate": "2026-11-09", "gross": 0.26, "currency": "CAD"}]
    served["events"] = _events(dividends=_fam("2026-11-09", rows))
    got = fds.event_series("EV-DG-00", _ints(FIX["chart"]), "AAPL")
    assert isinstance(got, tuple) and "CAD" in got[1]
    served["events"] = _events(dividends=_fam("2026-11-09", [dict(rows[0], currency="USD")]))
    fds.clear_cache()
    assert not isinstance(fds.event_series("EV-DG-00", _ints(FIX["chart"]), "AAPL"), tuple)       # CONTROL: in dollars, read
    monkeypatch.setattr("api.services.pine_events.stage", lambda: "off")
    fds.clear_cache()
    assert isinstance(fds.event_series("EV-DG-00", _ints(FIX["chart"]), "AAPL"), tuple)
    # and with no symbol named, nothing
    assert fds.event_series("EV-DG-00", _ints(FIX["chart"]), None)[0] == fds.UNAVAILABLE


def test_an_event_before_our_record_is_never_landed_and_earnings_begin_at_the_windows_cut():
    read = fds.event_read_of("EV-EA-00")
    bars = _ints(FIX["chart"])
    rows = [{"date": "2026-10-01", "actual": 9.0}, {"date": "2026-11-05", "actual": 1.64}]
    placed = fds.place_events(read, rows, "2026-11-05", bars)
    assert placed["from"] == 4 and {b["c"] for b in placed["series"]} == {1.64}          # 9.0 (before the record) never read
    # CONTROL: with the record beginning at the older event, it is the value carried onto the first bar
    assert fds.place_events(read, rows, "2026-10-01", bars)["series"][0]["c"] == 9.0


def test_a_record_that_begins_before_its_first_event_is_known_from_its_first_day(served):
    """The chart's rule (`eventDecision`, ruling 1): where UCT's record begins before its first held event, nothing
    happened in between, so those bars are KNOWN and blank (they read as no value), never withheld as unknown."""
    bars = _ints(FIX["chart"])
    served["events"] = _events(earnings=_fam("2026-11-03", [{"date": "2026-11-17", "actual": 2.25, "estimate": 2.1}]))
    series = fds.event_series("EV-EA-00", bars, "AAPL")
    assert series[0]["t"] == 20261103 and series[0]["c"] != series[0]["c"]        # from the record's first day, blank
    assert [b["c"] for b in series if b["t"] >= 20261118] and {b["c"] for b in series if b["t"] >= 20261118} == {2.25}
    # CONTROL: a record that begins AT its first event knows nothing before it lands: the series starts where it lands
    served["events"] = _events(earnings=_fam("2026-11-17", [{"date": "2026-11-17", "actual": 2.25, "estimate": 2.1}]))
    fds.clear_cache()
    assert fds.event_series("EV-EA-00", bars, "AAPL")[0]["t"] == 20261118
