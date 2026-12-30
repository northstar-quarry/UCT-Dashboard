"""⭐⭐ (2026-11-30) A JAVASCRIPT INDICATOR AS A SCAN (`scan_script`, `scan_evaluator._evaluate_script`).

* the door: one plot, a handle of its own, every server-lane refusal by its gate;
* PARITY: each symbol's answer is the alert lane's (`alert_user_series._make_script_value_fn`) on the same bars, read on
  the run's own confirmed bar; the hits are exactly the symbols whose alert column reads 1 there;
* a symbol the script refuses is not computable with the script's guard; a non 0/1 plot is not a condition;
* THE BUDGET: a symbol the JavaScript budget did not reach is WITHHELD under `script:sweep-budget`, named per symbol,
  counted in the envelope and the sweep's receipt, and no receipt is filed for its document;
* the sweep: a script document is handed on (`definitions_to_sweep`), sorted after trees and runtime documents, and the
  whole night shares one budget; the live cycle refuses it by name.
No network: bars are stubbed at `_read_bars`, the stores at `scan_store`.
"""
from __future__ import annotations

import datetime

import pytest

from api.services import alert_user_series as aus
from api.services import scan_definition, user_definitions
from api.services.screener import scan_evaluator as ev
from api.services.screener import scan_script, scan_store

pytest.importorskip("quickjs")

SESSION = 20261127
SRC = ("indicator({ outputs: { hit: {} }, compute(bar) { var s = bar.ta.sma('close', 5); "
       "return { hit: s !== null && bar.close > s && bar.session.weekday !== 1 } } })")
NUM_SRC = "indicator({ outputs: { v: {} }, compute(bar) { return { v: bar.close } } })"
BAD_SRC = "indicator({ outputs: { hit: {} }, compute(bar) { if (bar.isLast) throw new Error('boom'); return { hit: 1 } } })"


def _doc(source=SRC, plots=None, **compute):
    return {"schemaVersion": 1, "id": "u_jsscan00001", "version": 1,
            "compute": {"kind": "script", "fn": "script:u_jsscan00001", "rev": 2, "source": source, "data": [],
                        **compute},
            "meta": {"name": "js scan"}, "placement": {"target": "pane"}, "inputs": [],
            "plots": plots if plots is not None else [{"key": "hit", "label": "hit", "style": "line"}]}


def _days(n, end=SESSION):
    d = datetime.date(end // 10000, (end // 100) % 100, end % 100)
    out = []
    while len(out) < n:
        if d.weekday() < 5:
            out.append(int(d.strftime("%Y%m%d")))
        d -= datetime.timedelta(days=1)
    return out[::-1]


def _bars(seed, n=40, end=SESSION):
    out, c = [], 50.0 + seed
    for i, t in enumerate(_days(n, end)):
        c += ((i * (seed + 3)) % 7 - 3) * 0.4
        out.append({"t": t, "o": c, "h": c + 1, "l": c - 1, "c": round(c, 2), "v": 1000 + i})
    return out


UNIVERSE = ["AAA", "BBB", "CCC", "DDD", "EEE", "FFF"]


@pytest.fixture
def world(monkeypatch):
    bars = {s: _bars(i) for i, s in enumerate(UNIVERSE)}
    bars["EEE"] = []                                   # no bars
    bars["FFF"] = _bars(5, end=20261120)               # stale: its newest session is not the run's
    written = {"hits": [], "coverage": []}
    monkeypatch.setattr(ev, "_read_bars", lambda sym, tf, want: list(bars.get(sym) or []))
    monkeypatch.setattr(scan_store, "record_hits", lambda *a, **k: written["hits"].append((a, k)))
    monkeypatch.setattr(scan_store, "record_coverage", lambda *a, **k: written["coverage"].append((a, k)))
    return bars, written


def _alert_answer(doc, rows):
    fn = aus._make_script_value_fn("u_jsscan00001", "hit", doc)
    return fn.column(rows, None, "D")[-1]


# --------------------------------------------------------------------------- the door
def test_a_script_document_is_scannable_under_its_own_handle():
    spec = scan_definition.assert_scannable(_doc())
    assert spec["def_hash"].startswith(scan_script.HANDLE_PREFIX) and spec["yields"] == "bool" and spec["plot"] == "hit"
    assert ev._scannable_handle(_doc()) == spec["def_hash"] == ev._result_handle(_doc())
    # what the column depends on moves the handle; the stored id does not
    assert scan_script.script_scan_spec(_doc(SRC.replace("5)", "6)")))["def_hash"] != spec["def_hash"]
    other = _doc()
    other["inputs"] = [{"key": "n", "type": "int", "default": 5}]
    assert scan_script.script_scan_spec(other)["def_hash"] != spec["def_hash"]
    renamed = _doc()
    renamed["id"] = "u_jsscan00002"
    assert scan_script.script_scan_spec(renamed)["def_hash"] == spec["def_hash"]


@pytest.mark.parametrize("doc, gate", [
    (_doc(plots=[{"key": "a", "style": "line"}, {"key": "b", "style": "line"}]), "tree"),
    (_doc(data=["EV-FSI-D0"]), "cadence"),                    # a UCT read no scan has (a symbol's daily document)
    (_doc(data=["BREADTH:NH"]), "symbol"),                    # not a UCT read at all: no chart draws it either
    (_doc(symbols=["TSLA"]), "symbol"),                           # not one of the sweep's benchmarks
    (_doc(symbols=["SPY", "TSLA"]), "symbol"),
    (_doc(timeframes=["D"]), "cadence"),                      # a formula scan refuses `tf(…, 'D')` and '60' the same way
    (_doc(timeframes=["W", "60"]), "cadence"),
    (_doc(timeframes=["Q"]), "symbol"),
])
def test_the_door_refuses_by_gate(doc, gate):
    with pytest.raises(scan_definition.ScanRefused) as exc:
        scan_definition.assert_scannable(doc)
    assert exc.value.gate == gate


def test_a_read_uct_serves_nowhere_is_refused_as_that_never_as_a_scan_s_limit():
    """(2026-12-12, D1 `data_registry`) `BREADTH:NH` breaks two rules: no source serves it, and no scan reads it. The
    first is the one a member is told: the second ends "works on a chart", and the chart refuses this read by the same
    name (`dataRegistry.js::UNKNOWN_READ`)."""
    def said(did):
        with pytest.raises(scan_definition.ScanRefused) as exc:
            scan_definition.assert_scannable(_doc(data=[did]))
        return exc.value.detail
    unknown = said("BREADTH:NH")
    assert unknown.startswith("script:data-unknown: BREADTH:NH") and "works on a chart" not in unknown
    assert "works on a chart" in said("EV-FSI-D0")              # CONTROL: a read the chart does draw says so
    # ⭐⭐ (2026-12-27) an economic series is read by a scan now, from the route's own producer: no refusal
    scan_definition.assert_scannable(_doc(data=["ECON:USCORECPINSA"]))
    # ⭐⭐ (2026-12-28) and a cash index, from the bars this server holds for the index's own chart
    scan_definition.assert_scannable(_doc(data=["INDEX:NDX"]))


def test_an_hlines_guide_is_not_a_second_plot():
    doc = _doc(plots=[{"key": "hit", "style": "line"}, {"key": "g", "style": "hlines"}])
    assert scan_script.script_scan_spec(doc)["plot"] == "hit"


# --------------------------------------------------------------------------- parity + outcomes
def test_each_symbols_answer_is_the_alert_lanes_on_the_same_bars(world):
    bars, written = world
    env = ev.evaluate_one(_doc(), "D", universe=UNIVERSE, as_of=SESSION, tick=0)
    want_hits = [s for s in ("AAA", "BBB", "CCC", "DDD") if _alert_answer(_doc(), bars[s]) == 1.0]
    assert env["hits"] == want_hits and 0 < len(want_hits) < 4      # the fixture tells hits from non-hits
    assert (env["evaluated"], env["answered"], env["dropped"], env["not_computable"], env["withheld"]) == (6, 4, 2, 0, 0)
    assert {d["ticker"]: d["reason"] for d in env["dropped_symbols"]} == {"EEE": "no-bars", "FFF": "stale-bars"}
    assert env["persisted"] and written["hits"][0][0][3] == want_hits
    assert written["coverage"][0][1]["answered"] == 4


#: (2026-12-29) stronger than the market: the stock's close over SPY's, against the same ratio five bars back
BENCH_SRC = ("indicator({ symbols: ['SPY'], outputs: { hit: {} }, compute(bar) { "
             "var s = bar.symbol('SPY', 'close'); if (s === null || !(s > 0)) return { hit: false }; "
             "bar.state.r = bar.state.r || []; bar.state.r.push(bar.close / s); var r = bar.state.r; "
             "return { hit: r.length > 5 && r[r.length - 1] > r[r.length - 6] } } })")


def _alert_answer_on(doc, rows, sym):
    return aus._make_script_value_fn("u_jsscan00001", "hit", doc).column(rows, None, "D", sym)[-1]


def test_a_program_that_reads_a_benchmark_is_scannable_and_any_other_symbol_is_refused_by_name():
    doc = _doc(BENCH_SRC, symbols=["SPY"])
    spec = scan_definition.assert_scannable(doc)
    assert spec["def_hash"].startswith(scan_script.HANDLE_PREFIX) and spec["plot"] == "hit"
    with pytest.raises(scan_definition.ScanRefused) as exc:
        scan_definition.assert_scannable(_doc(BENCH_SRC.replace("SPY", "TSLA"), symbols=["TSLA", "QQQ"]))
    said = str(exc.value)
    assert exc.value.gate == "symbol" and "reads TSLA." in said and "reads TSLA, QQQ" not in said
    # the list it names is the sweep's own, read and not typed
    from api.services import ast_table
    assert ", ".join(sorted(ast_table.benchmarks())) in said and "SPY" in ast_table.benchmarks()


def test_a_program_that_reads_a_benchmark_is_swept_and_each_answer_is_the_alert_lanes(world, monkeypatch):
    bars, written = world
    spy = _bars(9)
    asked = []
    monkeypatch.setattr(aus, "_symbol_bars", lambda t, tf, want: asked.append((t, tf)) or (list(spy) if t == "SPY" else []))
    doc = _doc(BENCH_SRC, symbols=["SPY"])
    env = ev.evaluate_one(doc, "D", universe=UNIVERSE, as_of=SESSION, tick=0)
    want_hits = [s for s in ("AAA", "BBB", "CCC", "DDD") if _alert_answer_on(doc, bars[s], s) == 1.0]
    assert env["hits"] == want_hits and 0 < len(want_hits) < 4      # the fixture tells hits from non-hits
    assert (env["evaluated"], env["answered"], env["dropped"], env["not_computable"], env["withheld"]) == (6, 4, 2, 0, 0)
    assert env["persisted"] and written["hits"][0][0][3] == want_hits
    assert asked and {t for t, _tf in asked} == {"SPY"} and {tf for _t, tf in asked} == {"D"}
    # CONTROL: it is the benchmark that decides. Against another benchmark the same stocks answer differently, and the
    # scan's answer is again the alert lane's.
    falling = [{**b, "o": 500.0 - 9 * i, "h": 501.0 - 9 * i, "l": 499.0 - 9 * i, "c": 500.0 - 9 * i} for i, b in enumerate(spy)]
    monkeypatch.setattr(aus, "_symbol_bars", lambda t, tf, want: list(falling) if t == "SPY" else [])
    env = ev.evaluate_one(doc, "D", universe=UNIVERSE, as_of=SESSION, tick=0, mode="on-demand")
    other_hits = [s for s in ("AAA", "BBB", "CCC", "DDD") if _alert_answer_on(doc, bars[s], s) == 1.0]
    assert env["hits"] == other_hits and other_hits != want_hits


def test_a_benchmark_without_the_sessions_bar_makes_no_symbol_computable_by_name_and_runs_nothing(world, monkeypatch):
    # ⚰️ handed no value, the program answers "no" for every stock: an empty list that reads as a quiet market
    ran = []
    real = aus._make_script_value_fn
    monkeypatch.setattr(aus, "_make_script_value_fn", lambda *a, **k: _counting(real(*a, **k), ran))
    doc = _doc(BENCH_SRC, symbols=["SPY"])
    for held in ([], _bars(9, end=20261120)):                      # not in the store; and stale: its newest bar is older
        monkeypatch.setattr(aus, "_symbol_bars", lambda t, tf, want, held=held: list(held))
        env = ev.evaluate_one(doc, "D", universe=UNIVERSE, as_of=SESSION, tick=0, mode="on-demand")
        assert env["hits"] == [] and (env["answered"], env["not_computable"], env["dropped"]) == (0, 4, 2)
        named = [d for d in env["dropped_symbols"] if d["reason"] == ev.NOT_COMPUTABLE_REASON]
        assert len(named) == 4 and all(d["detail"] == "a benchmark it reads has no bar of this session: SPY" for d in named)
    assert ran == []


def _counting(fn, ran):
    column = fn.column
    fn.column = lambda *a, **k: (ran.append(1), column(*a, **k))[1]
    return fn


def test_the_as_of_bar_is_the_runs_session_not_the_newest_stored(world):
    bars, _ = world
    bars["AAA"] = _bars(0, end=20261130)               # a bar past the run's session is never read
    env = ev.evaluate_one(_doc(), "D", universe=["AAA"], as_of=SESSION, tick=0, mode="on-demand")
    rows = [b for b in bars["AAA"] if b["t"] <= SESSION]
    # the fixture tells the two bars apart: a hit on the run's session, none on the Monday after it
    assert _alert_answer(_doc(), rows) == 1.0 and _alert_answer(_doc(), bars["AAA"]) == 0.0
    assert env["hits"] == ["AAA"]
    assert env["hit_rows"] == [] or env["hit_rows"][0]["bar_time"] == SESSION


def test_a_refused_symbol_and_a_number_are_not_computable_by_name(world):
    env = ev.evaluate_one(_doc(BAD_SRC), "D", universe=["AAA"], as_of=SESSION, tick=0, mode="on-demand")
    assert env["not_computable"] == 1 and env["dropped_symbols"][0]["detail"].startswith("script:runtime")
    env = ev.evaluate_one(_doc(NUM_SRC, plots=[{"key": "v", "style": "line"}]), "D", universe=["AAA"],
                          as_of=SESSION, tick=0, mode="on-demand")
    assert env["not_computable"] == 1 and "not a 0/1 condition" in env["dropped_symbols"][0]["detail"]


def test_on_demand_writes_nothing_and_live_and_intraday_are_refused(world):
    _, written = world
    env = ev.evaluate_one(_doc(), "D", universe=UNIVERSE, as_of=SESSION, tick=0, mode="on-demand")
    assert not env["persisted"] and not written["hits"] and not written["coverage"]
    with pytest.raises(ev.ScanRunRefused) as exc:
        ev.evaluate_one(_doc(), "D", universe=UNIVERSE, as_of=SESSION, tick=0, mode="live")
    assert exc.value.gate == "cadence"
    with pytest.raises(ev.ScanRunRefused) as exc:
        ev.evaluate_one(_doc(), "60", universe=UNIVERSE, as_of=SESSION, tick=0, mode="on-demand")
    assert exc.value.gate == "tf"


# --------------------------------------------------------------------------- the budget
class _Clock:
    def __init__(self, reads_before_spent):
        self.n, self.limit = 0, reads_before_spent

    def __call__(self):
        self.n += 1
        return 0.0 if self.n <= self.limit else 1e9


def test_a_symbol_the_budget_did_not_reach_is_withheld_by_name_and_no_receipt_is_filed(world):
    _, written = world
    budget = ev.ScriptBudget(10, clock=_Clock(3))      # the constructor's read + two symbols
    env = ev.evaluate_one(_doc(), "D", universe=UNIVERSE, as_of=SESSION, tick=0, script_budget=budget)
    assert env["evaluated"] == 2 and env["withheld"] == 4 and env["script_withheld"] == 4
    assert env["withheld_reason"] == scan_script.SWEEP_BUDGET_GUARD
    assert [s["ticker"] for s in env["script_withheld_symbols"]] == UNIVERSE[2:]
    assert {s["guard"] for s in env["script_withheld_symbols"]} == {scan_script.SWEEP_BUDGET_GUARD}
    assert env["script_withheld_guards"] == {scan_script.SWEEP_BUDGET_GUARD: 4} and budget.withheld == 4
    assert not env["persisted"] and not written["hits"] and not written["coverage"]


def test_the_budget_default_is_read_per_sweep_and_never_negative(monkeypatch):
    monkeypatch.delenv(scan_script.SWEEP_BUDGET_ENV, raising=False)
    assert scan_script.sweep_budget_s() == scan_script.SWEEP_BUDGET_DEFAULT_S
    monkeypatch.setenv(scan_script.SWEEP_BUDGET_ENV, "-5")
    assert scan_script.sweep_budget_s() == 0.0
    monkeypatch.setenv(scan_script.SWEEP_BUDGET_ENV, "300")
    assert scan_script.sweep_budget_s() == 300.0
    assert scan_script.ON_DEMAND_BUDGET_S < __import__("api.services.screener.scan_run", fromlist=["x"]).MAX_RUN_SECONDS


# --------------------------------------------------------------------------- the sweep
def test_a_script_is_swept_after_trees_and_runtime_documents():
    tree = {"compute": {"kind": "ast"}}
    runtime = {"compute": {"kind": "runtime"}}
    script = _doc()
    tiers = [ev._sweep_tier(("h", d)) for d in (script, runtime, tree)]
    assert tiers == [ev.SCRIPT_TIER, ev.RUNTIME_TIER, ev.TREE_TIER] and ev.SCRIPT_TIER > ev.RUNTIME_TIER > ev.TREE_TIER


def test_definitions_to_sweep_hands_a_script_document_on(monkeypatch):
    rows = [{"def_id": "u_jsscan00001", "version": 1, "user_id": "u1", "definition": _doc(), "requirements": None}]
    monkeypatch.setattr(user_definitions, "live_definitions", lambda: rows)
    monkeypatch.setattr(user_definitions, "consumer_refusal", lambda *a, **k: None)
    monkeypatch.setattr(user_definitions, "engine_withheld_reason", lambda *a, **k: None)
    assert ev.definitions_to_sweep() == [_doc()]


def test_the_night_shares_one_budget_and_its_receipt_counts_what_it_withheld(world, monkeypatch):
    _, written = world
    monkeypatch.setattr(scan_script, "sweep_budget_s", lambda: 0.0)
    monkeypatch.setattr(scan_store, "coverage", lambda *a, **k: None)
    deadline = ev._now_et() + datetime.timedelta(hours=1)
    receipt = ev.run_sweep([_doc()], "D", universe=UNIVERSE, as_of=SESSION, deadline=deadline)
    assert receipt["swept"] == 1 and receipt["script_budget_withheld"] == len(UNIVERSE)
    assert receipt["script_budget_s"] == 0.0 and not written["coverage"]
