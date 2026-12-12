"""⭐⭐ SCANS AND SCREEN BACKTESTS READ WHAT CHARTS AND ALERTS READ (2026-11-30).

A universe sweep (a saved scan, a screen backtest) now reads, per symbol, a company's filing figures (``EV-F..-Q0`` /
``QB4`` / ``Y0`` ...) and its sector / industry / theme record (``SECTOR:A50`` ...), and UCT's volume breadth
(``VOL:*``) once for the market: ``ast_data_supply.SweepSupply`` places each on the symbol's own bars with the SAME
functions the alert lane uses (``financial_series`` -> ``place_financial`` / ``lag_financial_field``; the bars route's
own ``universe_pit.build_bars``).

Held here:
  1. PARITY ON THE REAL FILINGS OF #3491 (``tests/fundamentals_pit/fixtures/depth_*.json``): the sweep's column IS the
     alert lane's AND the committed chart-parity fixture's (``serverFilingsParity.json``, which
     ``serverFilingsParity.test.js`` holds the chart's member path to), every formula, every issuer, bar for bar, on
     the chart's ISO bars and on the store's ``YYYYMMDD`` bars;
  2. A HELD COPY SPEAKS ONLY FOR THE SESSIONS BEFORE IT WAS GATHERED: a copy gathered before NVIDIA's after-close 10-K
     never shows a value from the session that copy could not see;
  3. NEVER GATHERED FOR THE SWEEP: a symbol with no copy is that row's named refusal (``data-read:not-held``), counted,
     and ``pine_financial.kick`` (the store read) is never called, the members' in-process copies untouched;
  4. THE SCAN END TO END (``scan_evaluator.evaluate_one``) and THE SCREEN BACKTEST (``backtest.run_backtest``): hits
     and signals are the alert column's, the not-held symbol is counted by its code;
  5. THE RECORD: ``SECTOR:A50`` in a sweep equals the alert lane's column from the record's first session, withholds
     before it, and the whole-market inputs are read ONCE per sweep (``universe_pit.SweepReader``);
  6. WHAT STAYS REFUSED, BY NAME: a member's private series, a symbol's daily options document. A UCT series and a
     financial document in one formula are read now, each placed on its own (7).
"""
from __future__ import annotations

import datetime
import json
from contextlib import closing
from datetime import timezone

import pytest

from api.services import alert_user_series as aus
from api.services import ast_data_supply as fds
from api.services import ast_interpret
from api.services import pine_financial
from api.services import universe_pit as up
from tests.test_ast_data_supply_filings import (FORMULAS, ISSUERS, OUT, _definition, _ints, _plain, _sym, _tickers,
                                                bars, document, door, server_column, unrle)  # noqa: F401 (door: fixture)

#: an instant after the fixture's last session (2026-11-27): a copy gathered then speaks for every fixture bar
GATHERED_AFTER = datetime.datetime(2026, 11, 28, 15, 0, tzinfo=timezone.utc).timestamp()


def held(sym, at=GATHERED_AFTER):
    """The copy UCT would hold for a fixture issuer, gathered at ``at`` (``pine_financial.held``'s shape: no ``state``)."""
    doc = dict(document(sym), refreshedAt=at)
    doc.pop("state", None)
    return doc


def sweep_column(tree, chart, sym, held_doc=held):
    supply = fds.SweepSupply(_tickers(tree), held_doc=held_doc)
    got, why = supply.for_symbol(sym, chart)
    assert why is None, why
    return _plain(ast_interpret.interpret(tree, chart, opts={"tf": "D", "symbols": got}))


def _op(name, *args):
    return {"type": "op", "name": name, "args": list(args)}


def _num(v):
    return {"type": "num", "value": v}


# ═══ 1. parity on the real filings ══════════════════════════════════════════════════════════════════════════════════

def test_the_sweep_column_is_the_alert_lanes_and_the_charts_on_every_filings_case(door):
    chart = bars()
    committed = {c["id"]: unrle(c["expect"]) for c in json.loads(OUT.read_text(encoding="utf-8"))["cases"]}
    n = 0
    for sym in ISSUERS:
        for key, tree in FORMULAS.items():
            col = sweep_column(tree, chart, sym)
            assert col == server_column(tree, chart, sym), (sym, key)
            assert col == committed["%s %s" % (sym, key)], (sym, key)        # the chart is held to this fixture
            assert any(v is not None for v in col), (sym, key)
            n += 1
    assert n == len(ISSUERS) * len(FORMULAS) == 33


def test_and_on_the_stores_own_bar_keys(door):
    chart = bars()
    for sym in ISSUERS:
        tree = FORMULAS["epsGrowth0"]
        assert sweep_column(tree, _ints(chart), sym) == server_column(tree, chart, sym), sym


# ═══ 2. a held copy speaks only for the sessions before it was gathered ═════════════════════════════════════════════

def test_a_copy_gathered_before_a_filing_never_shows_a_value_from_a_session_it_could_not_see(door):
    """NVIDIA's FY2026 10-K was accepted 2026-02-25 16:42 ET and lands on 2026-02-26. A copy gathered 2026-02-25 15:00
    ET (before that close): every bar before 2026-02-25 is the alert lane's number; 2026-02-25 on is withheld (that
    session's close is after the copy, so a filing could have landed on it)."""
    at = datetime.datetime(2026, 2, 25, 20, 0, tzinfo=timezone.utc).timestamp()      # 15:00 ET
    assert fds.held_through({"refreshedAt": at, "familyState": "ok"}) == "2026-02-25"
    chart = bars()
    days = [b["t"] for b in chart]
    tree = FORMULAS["epsGrowth0"]
    col = sweep_column(tree, chart, "NVDA", held_doc=lambda s: held(s, at))
    alert = server_column(tree, chart, "NVDA")
    cut = days.index("2026-02-25")
    assert col[:cut] == alert[:cut] and any(v is not None for v in col[:cut])
    assert set(col[cut:]) == {None}
    assert alert[days.index("2026-02-26")] is not None                  # the value the copy could not have known
    # a copy kept over a failed refresh speaks for its `staleSince`, never the failure's later stamp
    assert fds.held_through({"familyState": "unavailable", "staleSince": at, "refreshedAt": GATHERED_AFTER}) == \
        "2026-02-25"
    assert fds.held_through({"familyState": "ok"}) is None


# ═══ 3. never gathered for the sweep ════════════════════════════════════════════════════════════════════════════════

def test_a_symbol_with_no_copy_is_a_named_counted_refusal_and_nothing_is_gathered(tmp_path, monkeypatch):
    monkeypatch.setenv("PINE_FINANCIAL_DIR", str(tmp_path))
    monkeypatch.setattr(pine_financial, "stage", lambda: "admins")
    kicked = []
    monkeypatch.setattr(pine_financial, "kick", lambda s: kicked.append(s))
    monkeypatch.setattr(pine_financial, "_MEM", type(pine_financial._MEM)())
    pine_financial._write_atomic(pine_financial._path("NVDA"), held("NVDA"))
    supply = fds.SweepSupply(["EV-FED-Q0", "EV-FED-QB4", "UCTHS"])
    assert supply.tickers == ("EV-FED-Q0", "EV-FED-QB4")              # UCTHS: one series for the market, not per symbol
    got, why = supply.for_symbol("NVDA", bars()[-300:])
    assert why is None and set(got) == {"EV-FED-Q0", "EV-FED-QB4"}
    got, why = supply.for_symbol("ZZZZ", bars()[-300:])
    assert got is None and why[0] == fds.NOT_HELD and "ZZZZ" in why[1] and "never gathers" in why[1]
    s = supply.summary()
    assert s["supplied"] == 1 and s["refused"] == {fds.NOT_HELD: 1} and "ZZZZ" in s["first"][fds.NOT_HELD]
    assert kicked == [] and len(pine_financial._MEM) == 0              # no store read queued, no member copy evicted
    # the request lane still gathers on a miss (its contract is unchanged)
    assert pine_financial.read("ZZZZ")["state"] == "pending" and kicked == ["ZZZZ"]


def test_a_document_that_holds_no_filings_answers_by_the_charts_words(monkeypatch):
    monkeypatch.setattr(pine_financial, "stage", lambda: "admins")
    none = {"symbol": "SPY", "familyState": "none", "refreshedAt": GATHERED_AFTER, "fields": {}}
    got, why = fds.SweepSupply(["EV-FED-Q0"], held_doc=lambda s: none).for_symbol("SPY", bars()[-30:])
    assert got is None and why[0] == fds.UNAVAILABLE and "holds no figures from company filings" in why[1]
    monkeypatch.setattr(pine_financial, "stage", lambda: "off")
    got, why = fds.SweepSupply(["EV-FED-Q0"], held_doc=held).for_symbol("NVDA", bars()[-30:])
    assert got is None and "switched off" in why[1]


# ═══ 4. the scan end to end, and the screen backtest ════════════════════════════════════════════════════════════════

@pytest.fixture
def held_on_disk(tmp_path, monkeypatch):
    monkeypatch.setenv("PINE_FINANCIAL_DIR", str(tmp_path / "pf"))
    monkeypatch.setattr(pine_financial, "stage", lambda: "admins")
    monkeypatch.setattr(pine_financial, "kick", lambda s: pytest.fail("a sweep queued a store read for %s" % s))
    for sym in ISSUERS:
        pine_financial._write_atomic(pine_financial._path(sym), held(sym))
    return tmp_path


def test_a_scan_on_eps_growth_hits_what_the_alert_lane_computes_and_counts_the_symbol_it_does_not_hold(
        held_on_disk, door, monkeypatch):
    from api.services.screener import scan_evaluator
    from api.services import user_definitions
    monkeypatch.setenv("SCREENER_DB_PATH", str(held_on_disk / "screener.db"))
    chart = _ints(bars())
    monkeypatch.setattr(scan_evaluator, "_read_bars", lambda s, tf, want: list(chart)[-want:])
    tree = _op(">", FORMULAS["epsGrowth0"], _num(0.9))
    definition = {"schemaVersion": 1, "id": "u_00000000f302", "version": 1,
                  "meta": {"name": "EPS", "shortName": "EPS", "repaint": "non-repainting"},
                  "compute": {"kind": "ast", "ast": tree, "fn": user_definitions.ast_hash(tree), "rev": 1},
                  "placement": {"target": "price"}, "plots": [{"key": "value", "style": "line", "role": "primary"}],
                  "inputs": []}
    alert = {s: server_column(FORMULAS["epsGrowth0"], bars(), s) for s in ISSUERS}
    days = [b["t"] for b in bars()]
    for session, iso in ((20260225, "2026-02-25"), (20260226, "2026-02-26")):
        frozen = datetime.datetime(2026, 2, 27, 6, 0, tzinfo=scan_evaluator._ET)
        monkeypatch.setattr(scan_evaluator, "_now_et", lambda f=frozen: f)
        r = scan_evaluator.evaluate_one(definition, "D", universe=list(ISSUERS) + ["ZZZZ"], as_of=session,
                                        mode=scan_evaluator.ON_DEMAND)
        i = days.index(iso)
        want = sorted(s for s in ISSUERS if alert[s][i] is not None and alert[s][i] > 0.9)
        assert sorted(r["hits"]) == want, (iso, r)
        assert r["answered"] == 3 and r["not_computable"] == 1
        assert r["data_reads"]["refused"] == {fds.NOT_HELD: 1} and r["data_reads"]["supplied"] == 3
        z = [d for d in r["dropped_symbols"] if d["ticker"] == "ZZZZ"][0]
        assert z["reason"] == scan_evaluator.NOT_COMPUTABLE_REASON and z["detail"].startswith(fds.NOT_HELD)
    # the 10-K made NVIDIA true on its own session and not the one before (the alert lane's own anchor)
    assert alert["NVDA"][days.index("2026-02-25")] < 0.9 < alert["NVDA"][days.index("2026-02-26")]


def test_a_screen_backtest_on_eps_growth_signals_on_the_alert_columns_bars(held_on_disk, door):
    from api.services.screener import backtest as bt
    chart = bars()
    tree = _op(">", FORMULAS["epsGrowth0"], _num(0.5))
    frm, to = "2024-01-02", "2026-11-27"
    r = bt.run_backtest(tree, ["NVDA", "MSFT", "ZZZZ"], frm, to, bars_for=lambda s: list(chart), min_signals=1,
                        horizons=(1,))
    assert r.refused is None, r.detail
    d = r.to_dict()
    assert d["coverage"]["symbols_data_not_held"] == 1 and d["coverage"]["symbols_tested"] == 2
    assert d["method"]["data_reads"]["refused"] == {fds.NOT_HELD: 1}
    warm = bt.max_lookback(tree)
    want = 0
    for s in ("NVDA", "MSFT"):
        col = server_column(FORMULAS["epsGrowth0"], chart, s)
        want += sum(1 for i, (b, v) in enumerate(zip(chart, col))
                    if frm <= b["t"] <= to and i >= warm and v is not None and v > 0.5)
    assert want > 0 and r.signals == want
    # none held at all: refused by its own name, never a quiet empty curve
    none = bt.run_backtest(tree, ["ZZZZ"], frm, to, bars_for=lambda s: list(chart), min_signals=1, horizons=(1,))
    assert none.refused == "data_not_held" and "ZZZZ" in none.detail


# ═══ 5. the record: sector / industry / theme, and UCT's volume breadth ═════════════════════════════════════════════

S0, S1, S2 = "2026-11-24", "2026-11-25", "2026-11-26"


@pytest.fixture
def record(tmp_path, monkeypatch):
    monkeypatch.setenv("UNIVERSE_PIT_DB_PATH", str(tmp_path / "universe_pit.db"))
    fds.clear_cache()
    with closing(up._connect()) as conn:
        for s, a50 in ((S0, 40.0), (S1, 55.0), (S2, 61.0)):
            up.record_membership(conn, s, {"AAA": [("sector", "Technology", None)],
                                           "BBB": [("sector", "Technology", None)]})
            up.record_aggregates(conn, s, [("sector", "Technology", "a50", a50, 10, 20),
                                           ("sector", "Technology", "a20", a50 - 5, 9, 20)])
            conn.execute("INSERT INTO pit_recorded (record, session, recorded_at) VALUES (?,?,0)", (up.RECORD_GROUPS, s))
            conn.execute("INSERT INTO pit_volume_daily (session, uvol, dvol, advancing, declining) VALUES (?,?,?,?,?)",
                         (s, 300.0, 100.0, 30, 10))
            conn.execute("INSERT INTO pit_recorded (record, session, recorded_at) VALUES (?,?,0)", (up.RECORD_VOLUME, s))
        conn.commit()
    yield
    fds.clear_cache()


def _chart_days():
    return [{"t": d, "o": 1.0, "h": 1.0, "l": 1.0, "c": 1.0, "v": 1.0}
            for d in ("2026-11-20", "2026-11-23", S0, S1, S2)]


def test_a_sector_read_in_a_sweep_is_the_alert_lanes_from_the_record_on_and_withheld_before_it(record):
    tree = _op(">", _sym("SECTOR:A50"), _num(50))
    chart = _chart_days()
    # the alert lane admits it now (it was refused `data-read:not-on-server`) and computes it on the chart's symbol
    fn = aus._make_value_fn("u_00000000f303", "value", _definition(tree))
    alert = _plain(fn.column(_ints(chart), {}, "D", "AAA"))
    sweep = sweep_column(tree, chart, "AAA")
    assert alert[2:] == sweep[2:] == [0.0, 1.0, 1.0]
    assert sweep[:2] == [None, None]                    # before AAA's record began: unknown, never a confident 0
    # a symbol UCT never recorded is that row's named refusal, by the route's own words
    got, why = fds.SweepSupply(["SECTOR:A50"]).for_symbol("ZZZZ", chart)
    assert got is None and why[0] == fds.UNAVAILABLE and "holds no values yet" in why[1]
    # and with no symbol named a chart-scoped read answers nothing (never another symbol's group)
    assert fds.supply(["SECTOR:A50"], chart, tf="D")[1]["SECTOR:A50"][0] == fds.UNAVAILABLE


def test_volume_breadth_is_one_series_for_the_market_in_a_sweep(record):
    assert fds.is_market_series("VOL:UDR") and fds.per_symbol_sweep_kind("VOL:UDR") is None
    assert fds.per_symbol_sweep_kind("SECTOR:ETF") == "universe" and not fds.is_market_series("SECTOR:ETF")
    got, refused = fds.supply(["VOL:UDR"], _chart_days(), tf="D", sweep=True)
    assert refused == {} and [r["c"] for r in got["VOL:UDR"]] == [3.0, 3.0, 3.0]


def test_the_record_is_read_once_per_sweep_never_once_per_symbol(record, monkeypatch):
    calls = []
    real = up.recorded_sessions
    monkeypatch.setattr(up, "recorded_sessions", lambda *a, **k: calls.append(a[0]) or real(*a, **k))
    supply = fds.SweepSupply(["SECTOR:A50", "SECTOR:A20"])
    for sym in ["AAA", "BBB"] * 25:
        supply.for_symbol(sym, _chart_days())
    supply.close()
    assert calls == [up.RECORD_GROUPS]                   # 50 symbols x 2 reads, the sessions read once
    assert supply.supplied == 50


# ═══ 6. what stays refused, by name ═════════════════════════════════════════════════════════════════════════════════

@pytest.mark.parametrize("tickers,code", [
    (["MY:OWN_ENTRIES"], fds.PRIVATE),
    (["MY:CPI"], fds.PRIVATE),
    (["EV-FIV-D0"], fds.SWEEP),
    (["EV-FSI-D0"], fds.SWEEP),
])
def test_what_a_sweep_still_refuses_it_refuses_by_name(tickers, code):
    from api.services import scan_definition
    from api.services.screener import backtest as bt
    assert fds.sweep_refusal(tickers)[0] == code
    tree = _sym(tickers[0]) if len(tickers) == 1 else _op("-", *[_sym(t) for t in tickers])
    assert scan_definition.formula_data_sweep_refusal(tree)
    r = bt.run_backtest(_op(">", tree, _num(0)), ["AAA"], "2026-01-02", "2026-11-27",
                        bars_for=lambda s: bars()[-60:])
    assert r.refused == "data_read" and r.names


@pytest.mark.parametrize("tickers", [["EV-FED-Q0"], ["EV-FRV-QB7", "EV-FED-Y0"], ["SECTOR:ETF"], ["INDUSTRY:RANK"],
                                     ["THEME:A50"], ["VOL:TRIN"], ["UCTHS", "VOL:UVOL", "SECTOR:A50"],
                                     ["SECTOR:A50", "EV-FED-Q0"], ["UCTHS", "EV-FED-QB4"]])
def test_what_a_sweep_now_reads_the_scan_door_admits(tickers):
    from api.services import scan_definition
    assert fds.sweep_refusal(tickers) is None
    tree = _sym(tickers[0]) if len(tickers) == 1 else _op("-", *[_sym(t) for t in tickers])
    assert scan_definition.formula_data_sweep_refusal(tree) is None


def test_the_refusal_codes_are_distinct_and_said():
    codes = [fds.NOT_ON_SERVER, fds.TIMEFRAME, fds.UNAVAILABLE, fds.SWEEP, fds.NOT_HELD, fds.PRIVATE]
    assert len(set(codes)) == len(codes) and all(c.startswith("data-read:") for c in codes)
    from api.services.screener import backtest as bt
    assert bt.REFUSALS["data_not_held"] != bt.REFUSALS["data_read"]
    assert bt.REFUSALS["data_not_held"] not in bt.REFUSALS["data_read"]


# ═══ 7. a UCT series and a company's filings in one formula ══════════════════════════════════════════════════════════

def test_a_uct_series_less_a_filing_in_a_sweep_is_each_part_placed_on_its_own(record, door):
    """⭐ (2026-12-12) refused as ``data-read:mixed-venues`` while the chart refused the mix. In a sweep the mix is each part's
    own column (each held to the alert lane and the chart above), combined bar by bar, and the sweep reads each part once."""
    chart = bars()
    a, b = _sym("SECTOR:A50"), FORMULAS["epsGrowth0"]
    tree = _op("-", a, b)
    # AAA and BBB are the record's members; each holds a copy of a fixture issuer's real filings, under its own name
    like = {"AAA": "NVDA", "BBB": "MSFT"}
    copy = lambda s: {**held(like[s]), "symbol": s}  # noqa: E731
    for s in ("AAA", "BBB"):
        whole, left, right = (sweep_column(t, chart, s, held_doc=copy) for t in (tree, a, b))
        want = [None if x is None or y is None else x - y for x, y in zip(left, right)]
        assert whole == want
        assert any(v is not None for v in whole) and any(v is None for v in whole), s
        # and the alert lane's value function, the same number on the store's bar keys
        door["doc"] = {**document(like[s]), "symbol": s}
        fn = aus._make_value_fn("u_00000000f304", "value", _definition(tree))
        assert _plain(fn.column(_ints(chart), {}, "D", s)) == whole
