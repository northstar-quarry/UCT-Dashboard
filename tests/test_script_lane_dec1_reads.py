"""⭐⭐ (2026-12-01) A JAVASCRIPT INDICATOR'S DAILY, INTRADAY AND UCT DATA READS ON THE SERVER: the formula lane's own.

* ``bar.tf('D')`` is the formula lane's daily read, ``tf(close, 'D')`` (``tf(sym('SPY', close), 'D')`` for another
  symbol, the formula lane's own placement); ``bar.tf('60')`` its intraday read, ``tf(close, '60')``. The alert lane supplies
  the daily read (2026-12-12, ``alert_daily_supply``) and does not resample intraday bars, so it refuses a FORMULA reading
  those by name; a script declaring one is refused at admission by the very same code (``interpret:timeframe``).
* ``bar.data(id)`` is the formula lane's ``sym(<id>, close)``: on the alert's own bars, timeframe and symbol it is the
  chart's own column number for number (``tests/fixtures/ast/unit8_server_families_parity.json``, WRITTEN by the browser
  engine), late bars withheld exactly as a formula plot's. A family the server does not supply refuses the script by the
  formula's own gate. ⛔ The member's own series (``MY:OWN_*``) are refused by name: never read by alerts or scans.
"""
from __future__ import annotations

import json
import math
from pathlib import Path

import pytest

from api.services import alert_user_series as aus
from api.services import ast_data_supply as fds
from api.services import script_server_lane as ssl

ROOT = Path(__file__).resolve().parents[1]
FIX = json.loads((ROOT / "tests" / "fixtures" / "ast" / "unit8_server_families_parity.json").read_text("utf-8"))
CROSS = json.loads((ROOT / "app/src/components/chart/builder/authoring/crossContext.json").read_text("utf-8"))
DEF_ID = "u_d1d1d1d1d1d1"
CLOSE = {"type": "series", "name": "close"}


def _sym(t):
    return {"type": "sym", "value": t, "args": [CLOSE]}


def _doc(source="indicator({ outputs: { a: {} }, compute(bar) { return { a: bar.close } } })", **compute):
    return {"compute": {"kind": "script", "source": source, **compute}, "plots": [{"key": "a", "style": "line"}],
            "inputs": []}


def _formula(tree):
    return {"id": DEF_ID, "name": "f", "version": 1, "meta": {"semantics": 2}, "plots": [{"key": "v", "style": "line"}],
            "compute": {"kind": "ast", "fn": "f", "source": "f", "ast": tree}}


def _formula_gate(tree):
    with pytest.raises(aus.AdmissionRefused) as exc:
        aus._make_value_fn(f"{DEF_ID}.v", "v", _formula(tree))
    return exc.value


def _ints(bars):
    return [dict(b, t=int(b["t"].replace("-", ""))) for b in bars]


# ─── the timeframes: one bounds file, the formula lane's trees ──────────────────────────────────────────────────────

def test_the_script_timeframes_are_the_formula_lanes_codes_from_the_one_bounds_file():
    assert CROSS["scriptTimeframes"] == ["W", "M", "D", "5", "10", "15", "30", "60", "120", "240"]
    assert set(CROSS["scriptTimeframes"]) <= set(CROSS["tfCodes"] + CROSS["tfBelowADayCodes"] + CROSS["tfIntradayCodes"])
    # the daily read holds the other symbol (`tf(sym('SPY', close), 'D')`), every other read sits inside `sym`
    assert ssl.read_tree("", "D", "close") == {"type": "tf", "value": "D", "args": [CLOSE]}
    assert ssl.read_tree("SPY", "D", "high") == {"type": "tf", "value": "D", "args": [
        {"type": "sym", "value": "SPY", "args": [{"type": "series", "name": "high"}]}]}
    assert ssl.read_tree("SPY", "60", "close") == {"type": "sym", "value": "SPY", "args": [
        {"type": "tf", "value": "60", "args": [CLOSE]}]}
    js = (ROOT / "app/src/components/chart/engine/jsLane/scriptReads.js").read_text("utf-8")
    assert "if (tf === SCRIPT_DAILY_READ) {" in js and ": { type: 'tf', value: tf, args: [node] }" in js
    assert ssl.read_refusal(_doc(timeframes=["D", "60"])) is None
    why = ssl.read_refusal(_doc(timeframes=["45"]))
    assert why is not None and why.guard == ssl.GUARD_TIMEFRAME


@pytest.mark.parametrize("symbols", [[], ["SPY"]], ids=["own", "other"])
def test_a_daily_read_is_taken_as_a_formulas_is(symbols):
    """(2026-12-12) supplied at evaluation (``tests/test_alert_daily_reads.py`` holds its numbers)."""
    fns = aus._script_read_fns(DEF_ID, _doc(symbols=symbols, timeframes=["D"]))
    daily = [k for k, f in fns.items() if f.reads_daily is not None]
    assert daily and all("|D|" in k for k in daily)
    assert fns[daily[-1]].daily_why([], {}, "D", "AAPL")[0] == aus.DAILY_READ_ON_DAYS


@pytest.mark.parametrize("code", ["30", "60", "120", "240"])
def test_an_intraday_read_is_refused_at_admission_by_the_evaluators_own_refusal(code):
    with pytest.raises(aus.AdmissionRefused) as exc:
        aus._admit_script_definition({"def_id": DEF_ID}, DEF_ID, _doc(timeframes=[code]), [], {}, tf="5")
    assert exc.value.gate == "withheld" and "interpret:timeframe" in str(exc.value)
    # (2026-12-29) in the member's words: the alert form prints this sentence whole, before a level is typed. It names
    # the timeframe and the call the member wrote, and none of the engine's own record ("|60|open", "this engine
    # cannot serve from the bars it was given").
    said = str(exc.value)
    assert said == (f"'{DEF_ID}' reads the {code}-minute timeframe (`bar.tf('{code}', ...)`), and an alert cannot build "
                    f"{code}-minute bars: the chart draws that read, alerts and scans do not (interpret:timeframe). "
                    "An alert on it would arm and never fire. It still draws on a chart that can supply it. "
                    "[gate:withheld]")
    assert "|" not in said and "this engine cannot serve" not in said
    # what an armed alert's "Withheld" line keeps of it: the clause before the first colon, a whole statement
    assert aus.withheld_alert_detail(said).startswith(
        f"Withheld: '{DEF_ID}' reads the {code}-minute timeframe (`bar.tf('{code}', ...)`), and an alert cannot build ")
    # CONTROL: the weekly read beside it is admitted (the refusal is the intraday code's, not every timeframe's)
    assert set(aus._script_read_fns(DEF_ID, _doc(timeframes=["W"]))) == {f"|W|{f}" for f in CROSS["scriptReadFields"]}


def test_an_intraday_read_beside_another_symbol_is_refused_in_the_same_words():
    """(2026-12-29) `symbols: ['SPY'], timeframes: ['60']`: refused on the timeframe, in the sentence a program that
    reads only its own symbol gets (no read key, no symbol the member has to decode)."""
    with pytest.raises(aus.AdmissionRefused) as exc:
        aus._script_read_fns(DEF_ID, _doc(symbols=["SPY"], timeframes=["60"]))
    said = str(exc.value)
    assert exc.value.gate == "withheld" and "(interpret:timeframe)" in said
    assert said.startswith(f"'{DEF_ID}' reads the 60-minute timeframe (`bar.tf('60', ...)`), and an alert cannot build 60-minute bars: ")
    assert "|" not in said


# ─── UCT data: the formula lane's column, number for number ────────────────────────────────────────────────────────

@pytest.fixture
def served(monkeypatch):
    state = {"bars": {}, "financial": None, "events": None}
    monkeypatch.setattr("api.services.pine_events.read", lambda s, now=None: state["events"] or
                        {"symbol": s, "state": "pending"})
    monkeypatch.setattr("api.services.pine_events.stage", lambda: "admins")
    monkeypatch.setattr("api.services.breadth_symbols.build_breadth_bars",
                        lambda t, tf="D", n=0: state["bars"].get(t, {"ticker": t, "tf": tf, "bars": []}))
    monkeypatch.setattr("api.services.market_indicators.series.build_bars",
                        lambda t, tf="D", n=0: state["bars"].get(t, {"ticker": t, "tf": tf, "bars": []}))
    monkeypatch.setattr("api.services.pine_financial.read", lambda s, now=None: state["financial"] or
                        {"symbol": s, "state": "pending"})
    monkeypatch.setattr("api.services.pine_financial.stage", lambda: "admins")
    fds.clear_cache()
    yield state
    fds.clear_cache()


PLAIN = [c for c in FIX["cases"] if c["tree"].get("type") == "sym"]


def test_the_plain_cases_are_not_vacuous():
    assert len(PLAIN) >= 3
    assert {c["tree"]["value"] for c in PLAIN} >= {"AAII:BULLS", "US:ADR", "EV-FIV-D0"}
    assert all(any(v is None for v in c["expect"]) and any(v is not None for v in c["expect"]) for c in PLAIN)


@pytest.mark.parametrize("case", PLAIN, ids=lambda c: c["id"])
def test_a_scripts_data_read_is_the_charts_formula_column(case, served):
    served["bars"] = case["bars"]
    served["financial"] = case["financial"]
    served["events"] = case.get("events")
    did = case["tree"]["value"]
    d = _doc(data=[did])
    fns = aus._script_data_fns(DEF_ID, d)
    assert list(fns) == [did] and fns[did].reads_data == (did,)
    got = aus._script_data_supply(fns, _ints(FIX["chart"]), "D", FIX["symbol"])
    assert got[did] == case["expect"]
    # and the plot the evaluator calls is handed the symbol (`call_series` reads `reads_data`)
    fn = aus._make_script_value_fn(DEF_ID, "a", d)
    assert fn.reads_data == (did,) and fn.column.reads_data == (did,)


def test_a_data_family_the_server_does_not_supply_refuses_the_script_by_the_formulas_own_gate(served):
    did = "ADVN.NY"                                      # UCT breadth the chart reads and the server does not yet
    why = fds.lane_refusal(did)
    if not why:
        pytest.skip(f"{did} is in the server's supply now; nothing to refuse")
    gate = _formula_gate(_sym(did))
    with pytest.raises(aus.AdmissionRefused) as exc:
        aus._admit_script_definition({"def_id": DEF_ID}, DEF_ID, _doc(data=[did]), [], {}, tf="D")
    assert exc.value.gate == gate.gate and why[0] in str(exc.value) and why[0] in str(gate)


def test_the_members_own_series_is_refused_by_name_before_anything_is_read(monkeypatch):
    monkeypatch.setattr(ssl, "available", lambda: True)
    why = ssl.refusal_of(_doc(data=["MY:OWN_ENTRIES"]))
    assert why is not None and why.guard == "own-data:private"
    row = {"def_id": DEF_ID, "definition": _doc(data=["MY:OWN_ENTRIES"])}
    with pytest.raises(aus.AdmissionRefused) as exc:
        aus._gate_lane(row)
    assert "never read by alerts, scans or backtests" in str(exc.value)
    # CONTROL: a UCT read is not refused by the lane gate
    assert ssl.refusal_of(_doc(data=["UCTA50"])) is None


# ─── with the binding: the sandbox reads them (CI holds quickjs) ────────────────────────────────────────────────────

@pytest.fixture
def qjs():
    return pytest.importorskip("quickjs")


@pytest.mark.parametrize("case", PLAIN, ids=lambda c: c["id"])
def test_a_scripts_bar_data_column_is_the_charts_formula_column(qjs, case, served):
    served["bars"] = case["bars"]
    served["financial"] = case["financial"]
    served["events"] = case.get("events")
    did = case["tree"]["value"]
    src = ("indicator({ data: ['%s'], outputs: { a: {} }, compute(bar) { return { a: bar.data('%s') } } })" % (did, did))
    d = _doc(src, data=[did])
    fn = aus._make_script_value_fn(DEF_ID, "a", d)
    col = aus.call_series(fn.column, _ints(FIX["chart"]), {}, tf="D", sym=FIX["symbol"])
    assert [None if (v is None or (isinstance(v, float) and math.isnan(v))) else v for v in col] == case["expect"]


# ─── the door: the ids a script may declare, and what the model is told (derived, one source) ──────────────────────

def test_the_script_door_accepts_the_vocabulary_another_symbols_earnings_and_the_members_own_series():
    from api.services import definition_conversation as dc
    from api.services import script_definitions as sd
    from api.services import script_js_conversation as sjc
    for did in ("UCTA50", "EV-FRA-D0@NVDA", "MY:OWN_ENTRIES", "MY:OWN_AVG_R_VCP"):
        assert dc.script_data_read_known(did), did
        src = "indicator({ data: ['%s'], outputs: { a: {} }, compute(bar) { return { a: bar.data('%s') } } })" % (did, did)
        assert sjc.shape_problem(src) is None, did
        sd.validate({"compute": {"kind": "script", "source": src, "data": [did]}, "plots": [{"key": "a"}], "inputs": []})
    for did in ("NOT-A-READ", "MY:SOMEONE_ELSE"):
        assert not dc.script_data_read_known(did)
        with pytest.raises(ValueError):
            sd.validate({"compute": {"kind": "script", "source": "indicator({})", "data": [did]},
                         "plots": [{"key": "a"}], "inputs": []})


def test_the_model_is_told_the_own_series_and_their_limits_and_the_timeframe_rules_from_the_one_source():
    from api.services import definition_conversation as dc
    from api.services import script_js_conversation as sjc
    notes = dc.own_data_turn_notes()
    text = sjc._request_text("plot my entries", {"sym": "AAPL", "tf": "D"})
    assert "may be read with bar.data" in text and notes["own_data_limits"] in text
    assert "never inside a script" not in text
    contract = sjc.contract()
    assert "{{" not in contract
    assert "`'D'` is read on a chart below a day" in contract
    assert "`'30'`, `'60'`, `'120'`, `'240'` are read on a chart below a day" in contract
