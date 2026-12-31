"""⭐⭐ GAP #1 (2026-11-30): a JavaScript indicator reads other symbols and higher timeframes, on the SERVER.

``bar.symbol('SPY', 'close')`` and ``bar.tf('W', 'close')`` are the FORMULA LANE'S reads (``sym('SPY', close)``,
``tf(close, 'W')``), each computed by ``alert_user_series._make_value_fn`` on the store's bars at the alert's own
timeframe and handed to the sandbox. Held here:

  * the read plan and the read trees are the chart's (``jsLane/scriptReads.js``), from the one bounds file;
  * the declaration is refused WHOLE, by the shared guard's name, before anything is read: over the fetch budget
    (``other-symbol:fan-out``, 12), a spelling the store cannot hold (``other-symbol:unservable``), an index's letters
    (``other-symbol:ambiguous``), a timeframe the lane does not read (``script:timeframe``);
  * the supply equals the formula lane BAR BY BAR on the shared P5 fixture: SPY's close (UNKNOWN where SPY has no
    bar, never filled), the last CLOSED week (never the forming one), SPY's last closed week;
  * with the binding: a script's ``close / bar.symbol('SPY')`` ratio equals the formula ``close / sym('SPY', close)``
    and its ``bar.tf('W')`` equals ``tf(close, 'W')``; a source declaring what the document does not supply is
    refused ``script:reads-undeclared``; an alert arms on such a script and reads the store at its timeframe.
"""
from __future__ import annotations

import json
import math
from pathlib import Path

import pytest

from api.services import alert_user_series as aus
from api.services import ast_interpret
from api.services import script_server_lane as ssl

ROOT = Path(__file__).resolve().parents[1]
FX = json.loads((ROOT / "tests/fixtures/ast/p5_cross_context_parity.json").read_text("utf-8"))
CROSS = json.loads((ROOT / "app/src/components/chart/builder/authoring/crossContext.json").read_text("utf-8"))
DEF_ID = "u_a1a1a1a1a1a1"
SECTORS = ["XLK", "XLF", "XLE", "XLV", "XLI", "XLY", "XLP", "XLU", "XLB", "XLRE", "XLC"]


#: (2026-12-30) the whole budget: the eleven sectors, SPY and 28 more
FULL = SECTORS + ["SPY"] + [f"AA{a}{b}" for a in "AB" for b in "ABCDEFGHIJKLMN"]


def _doc(symbols=None, timeframes=None, source="indicator({ outputs: { a: {} }, compute(bar) { return { a: bar.close } } })"):
    compute = {"kind": "script", "source": source}
    if symbols is not None:
        compute["symbols"] = symbols
    if timeframes is not None:
        compute["timeframes"] = timeframes
    return {"compute": compute, "plots": [{"key": "a", "style": "line"}], "inputs": []}


@pytest.fixture
def store(monkeypatch):
    """The store answers the P5 fixture's other symbols (as `_symbol_bars` would, at any timeframe asked)."""
    asked = []
    monkeypatch.setattr(aus, "_symbol_bars", lambda t, tf, want: asked.append((t, tf)) or list(FX["symbols"].get(t, [])))
    return asked


def _same(got, want):
    assert len(got) == len(want)
    for i, (g, w) in enumerate(zip(got, want)):
        if w is None or (isinstance(w, float) and math.isnan(w)):
            assert g is None, i
        else:
            assert g is not None and abs(g - w) < 1e-9, i


def _formula(tree, symbols=None):
    out = ast_interpret.interpret(tree, FX["bars"], opts={"symbols": symbols} if symbols else None)
    return [None if (v is None or (isinstance(v, float) and math.isnan(v))) else v for v in out]


# ─── the plan, the trees and the bounds: one file, the chart's rule ──────────────────────────────────────────────────

def test_the_plan_and_trees_are_the_charts_rule_from_the_one_bounds_file():
    assert CROSS["maxOtherSymbols"] == 40
    assert CROSS["scriptTimeframes"] == ["W", "M", "D", "5", "10", "15", "30", "60", "120", "240"]
    assert CROSS["scriptReadFields"] == ["open", "high", "low", "close", "volume"]
    plan = ssl.read_plan(["SPY"], ["W"])
    assert [k for k, *_ in plan] == [f"SPY||{f}" for f in CROSS["scriptReadFields"]] \
        + [f"SPY|W|{f}" for f in CROSS["scriptReadFields"]] + [f"|W|{f}" for f in CROSS["scriptReadFields"]]
    assert ssl.read_tree("SPY", "", "close") == {"type": "sym", "value": "SPY", "args": [{"type": "series", "name": "close"}]}
    assert ssl.read_tree("", "W", "close") == {"type": "tf", "value": "W", "args": [{"type": "series", "name": "close"}]}
    # sym OUTSIDE tf: the formula lane's own placement
    assert ssl.read_tree("XLK", "W", "high")["args"][0] == {"type": "tf", "value": "W", "args": [{"type": "series", "name": "high"}]}
    js = (ROOT / "app/src/components/chart/engine/jsLane/scriptReads.js").read_text("utf-8")
    assert "if (tf) node = { type: 'tf', value: tf, args: [node] }" in js
    assert "if (sym) node = { type: 'sym', value: sym, args: [node] }" in js


@pytest.mark.parametrize("symbols,timeframes,guard", [
    (FULL + ["QQQ"], None, aus.OTHER_SYMBOL_FAN_OUT),
    (["SPY;DROP"], None, aus.OTHER_SYMBOL_UNSERVABLE),
    (["VIX"], None, aus.OTHER_SYMBOL_AMBIGUOUS),
    (["SPY"], ["45"], ssl.GUARD_TIMEFRAME),
], ids=["fan-out", "unservable", "ambiguous", "timeframe"])
def test_a_declaration_the_lane_cannot_supply_is_refused_whole_by_name(store, symbols, timeframes, guard):
    d = _doc(symbols, timeframes)
    why = ssl.read_refusal(d)
    assert why is not None and why.guard == guard
    with pytest.raises(aus.AdmissionRefused) as exc:
        aus._admit_script_definition({"def_id": DEF_ID}, DEF_ID, d, FX["bars"], {}, tf="D")
    assert exc.value.gate == "withheld" and guard in str(exc.value)
    assert store == []                                   # nothing was read for it


def test_forty_symbols_are_inside_the_budget():
    assert ssl.read_refusal(_doc(FULL, ["W"])) is None
    assert aus.cross_symbol_refusal(FULL) is None
    assert aus.cross_symbol_refusal(FULL + ["QQQ"]) == aus.OTHER_SYMBOL_FAN_OUT


# ─── the supply IS the formula lane's, bar by bar ─────────────────────────────────────────────────────────────────────

def test_the_supply_equals_the_formula_lane_bar_by_bar(store):
    d = _doc(["SPY"], ["W"])
    fns = aus._script_read_fns(DEF_ID, d)
    assert set(fns) == {k for k, *_ in ssl.read_plan(["SPY"], ["W"])}
    sup = aus._script_reads_supply(d, fns, FX["bars"], FX["tf"])
    spy = FX["symbols"]["SPY"]
    _same(sup["read"]("SPY||close")["v"], _formula(ssl.read_tree("SPY", "", "close"), {"SPY": spy}))
    _same(sup["read"]("|W|close")["v"], _formula(ssl.read_tree("", "W", "close")))
    _same(sup["read"]("SPY|W|close")["v"], _formula(ssl.read_tree("SPY", "W", "close"), {"SPY": spy}))
    # SPY holds fewer bars than the chart: a date SPY lacks is UNKNOWN, never the bar before carried
    spy_days = {b["t"] for b in spy}
    col = sup["read"]("SPY||close")["v"]
    missing = [i for i, b in enumerate(FX["bars"]) if b["t"] not in spy_days]
    assert missing and all(col[i] is None for i in missing)
    assert ("SPY", FX["tf"]) in store                    # read from the store at the alert's own timeframe


def test_the_weekly_read_never_shows_the_forming_week(store):
    d = _doc(None, ["W"])
    sup = aus._script_reads_supply(d, aus._script_read_fns(DEF_ID, d), FX["bars"], FX["tf"])
    weekly = sup["read"]("|W|close")["v"]
    import datetime
    week = lambda t: datetime.date(t // 10000, t // 100 % 100, t % 100).isocalendar()[:2]   # noqa: E731
    closes = {}
    for b in FX["bars"]:
        closes[week(b["t"])] = b["c"]                     # the week's last close = its close once the week is done
    for i, b in enumerate(FX["bars"]):
        v = weekly[i]
        if v is None:
            continue
        own = closes[week(b["t"])]
        prior = [closes[w] for w in sorted(closes) if w < week(b["t"])]
        assert prior and v == prior[-1], i               # the last CLOSED week's close
        if own != prior[-1]:
            assert v != own                              # never the forming week's


# ─── with the binding: the sandbox reads them ─────────────────────────────────────────────────────────────────────────

@pytest.fixture
def qjs():
    return pytest.importorskip("quickjs")


RATIO_SRC = ("indicator({ symbols: ['SPY'], timeframes: ['W'], outputs: { r: {}, w: {}, sw: {}, h: {} }, compute(bar) { "
             "var s = bar.symbol('SPY', 'close'); "
             "return { r: s === null ? null : bar.close / s, w: bar.tf('W', 'close'), sw: bar.symbol('spy', 'close', 'w'), "
             "h: bar.symbol('SPY', 'hl2') } } })")


def test_a_scripts_ratio_and_weekly_read_equal_the_formula_lanes(qjs, store):
    d = _doc(["SPY"], ["W"], RATIO_SRC)
    fns = aus._script_read_fns(DEF_ID, d)
    r = ssl.run(RATIO_SRC, FX["bars"], {}, aus._script_reads_supply(d, fns, FX["bars"], FX["tf"]))
    spy = {"SPY": FX["symbols"]["SPY"]}
    ratio = {"type": "op", "name": "/", "args": [{"type": "series", "name": "close"}, ssl.read_tree("SPY", "", "close")]}
    _same(r["columns"]["r"], _formula(ratio, spy))
    _same(r["columns"]["w"], _formula(ssl.read_tree("", "W", "close")))
    _same(r["columns"]["sw"], _formula(ssl.read_tree("SPY", "W", "close"), spy))
    hl2 = {"type": "op", "name": "/", "args": [{"type": "op", "name": "+", "args": [
        ssl.read_tree("SPY", "", "high"), ssl.read_tree("SPY", "", "low")]}, {"type": "num", "value": 2}]}
    _same(r["columns"]["h"], _formula(hl2, spy))
    assert r["meta"]["symbols"] == ["SPY"] and r["meta"]["timeframes"] == ["W"]


def test_a_source_declaring_what_the_document_does_not_supply_is_refused_by_name(qjs, store):
    d = _doc(["SPY"], None, RATIO_SRC)                    # the stored document never declared W
    with pytest.raises(ssl.ScriptRefused) as e:
        ssl.run(RATIO_SRC, FX["bars"], {}, aus._script_reads_supply(d, aus._script_read_fns(DEF_ID, d), FX["bars"], "D"))
    assert e.value.guard == ssl.GUARD_READS_UNDECLARED and "W" in e.value.sentence
    assert "not saved with" in e.value.sentence           # the declaration check, before any read


def test_a_read_the_formula_lane_refuses_stops_the_run_under_its_own_name(qjs):
    def refuse(key):
        return {"guard": "other-symbol:no-bars", "message": f"{key} is not in hand"}
    src = ("indicator({ symbols: ['SPY'], outputs: { a: {} }, compute(bar) { "
           "try { return { a: bar.symbol('SPY', 'close') } } catch (e) { return { a: 1 } } } })")
    with pytest.raises(ssl.ScriptRefused) as e:
        ssl.run(src, FX["bars"], {}, {"symbols": ["SPY"], "timeframes": [], "read": refuse})
    assert e.value.guard == "other-symbol:no-bars"         # even though the script caught the error


def test_a_script_cannot_ask_the_host_for_an_undeclared_read(qjs):
    src = ("indicator({ symbols: ['SPY'], outputs: { a: {} }, compute(bar) { "
           "return { a: JSON.parse(__hostRead('AAPL||close')).v ? 1 : 0 } } })")
    with pytest.raises(ssl.ScriptRefused) as e:
        ssl.run(src, FX["bars"], {}, {"symbols": ["SPY"], "timeframes": [], "read": lambda k: {"v": [1.0] * len(FX["bars"])}})
    assert e.value.guard == ssl.GUARD_READS_UNDECLARED


def test_an_alert_arms_on_an_rs_script_and_reads_the_store_at_its_timeframe(qjs, store):
    src = ("indicator({ symbols: ['SPY'], outputs: { rs: {} }, compute(bar) { var s = bar.symbol('SPY', 'close'); "
           "return { rs: s === null ? null : bar.close / s } } })")
    d = _doc(["SPY"], None, src)
    d["plots"] = [{"key": "rs", "style": "line"}]
    ((address, fn),), note = aus._admit_script_definition({"def_id": DEF_ID}, DEF_ID, d, FX["bars"], {}, tf="D")
    assert note is None                          # it draws nothing (gap #2)
    assert address == f"{DEF_ID}.rs" and fn.reads_symbols == ("SPY",)
    col = aus.call_series(fn.column, FX["bars"], {}, tf="D")
    _same(col, _formula({"type": "op", "name": "/", "args": [{"type": "series", "name": "close"},
                                                              ssl.read_tree("SPY", "", "close")]},
                        {"SPY": FX["symbols"]["SPY"]}))
