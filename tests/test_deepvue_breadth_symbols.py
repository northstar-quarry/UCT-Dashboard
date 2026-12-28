"""⭐⭐ (2026-12-22) A PASTED DEEPVUE PROGRAM THAT NAMES MARKET BREADTH AS A SYMBOL ('ADV-NYSE') OPENS, READS UCT'S OWN COUNT
('NYSE:ADV', what `bar.data('NYSE:ADV')` reads) AND SAYS SO. It was refused: "symbols lists ADV-NYSE, DEC-NYSE: each must be a
US ticker". One table (`jsLane/deepvueReads.json`), ported programs only.

The programs in `tests/fixtures/deepvue_breadth/` are written for these tests; `<name>.ported.js` is the port the browser's
test runs (`jsLaneDeepvueBreadth.test.js`), held here to what `port_deepvue` writes. Both engines are held to the same plain
arithmetic on the same rows. After a change to the port: ``python -m tests.test_deepvue_breadth_symbols --write``.
"""
from __future__ import annotations

import json
import re
from datetime import date, timedelta
from pathlib import Path

import pytest

from api.services import alert_user_series as aus
from api.services import ast_data_supply, code_paste, data_registry
from api.services import script_js_conversation as sjs
from api.services import script_server_lane as ssl

HERE = Path(__file__).resolve().parent / "fixtures" / "deepvue_breadth"
NAMES = ("compare_symbol", "nasdaq_prices", "net_issues", "pick_exchange")
TABLE = data_registry.deepvue_reads()
pytestmark = pytest.mark.skipif(not ssl.available(), reason="this host has no QuickJS")


def program(name: str) -> str:
    return (HERE / f"{name}.js").read_text(encoding="utf-8")


def ported(name: str) -> str:
    return ssl.port_deepvue(program(name))["source"]


# ── the rows both engines are held to (`jsLaneDeepvueBreadth.test.js` builds the same ones) ─────────────────────────────
START, GAP = 4, 10            # UCT's record begins on the 5th session and holds nothing for the 11th
BASE = {"NYSE:ADV": (900, 37), "NYSE:DEC": (700, 53), "NASDAQ:ADV": (1900, 41), "NASDAQ:DEC": (1700, 59)}


def days(n: int = 24):
    out, d = [], date(2026, 1, 5)
    while len(out) < n:
        if d.weekday() < 5:
            out.append(d.isoformat())
        d += timedelta(days=1)
    return out


DAYS = days()
BARS = [{"t": t, "o": 100, "h": 102, "l": 99, "c": 101, "v": 1000} for t in DAYS]


def at(read: str, i: int, field: str = "close"):
    if i < START or i == GAP:
        return None
    base, step = BASE[read]
    return base + (i * step) % 200 + {"close": 0, "open": -5, "high": 20, "low": -15}[field]


def columns(*reads: str):
    return {ssl.data_field_key(r, f): [at(r, i, f) for i in range(len(BARS))] for r in reads for f in TABLE["fields"]}


def run(source: str, *reads: str, **inputs):
    return ssl.run(source, BARS, inputs=inputs, data_columns=columns(*reads))


# ── the table ───────────────────────────────────────────────────────────────────────────────────────────────────────────
def test_the_table_maps_only_to_reads_the_vocabulary_holds_of_the_same_quantity():
    vocab = data_registry.vocabulary()
    for name, read in TABLE["reads"].items():
        side, exchange = name.split("-")
        assert read == f"{exchange}:{side}"
        assert vocab[read]["field"] == {"ADV": "advancing", "DEC": "declining"}[side]
        assert exchange in TABLE["listed"]
        assert data_registry.check_data(read, "D").served
    assert "volume" not in TABLE["fields"]


@pytest.mark.parametrize("name", NAMES)
def test_the_ports_the_browser_runs_are_the_ports_the_server_writes(name):
    assert (HERE / f"{name}.ported.js").read_text(encoding="utf-8") == ported(name)


# ── it opens, reads the UCT read, and says so ───────────────────────────────────────────────────────────────────────────
def test_THE_CASE_the_paste_opens_with_its_reads_declared_and_the_note_said():
    turn = sjs.pasted_deepvue_turn(program("net_issues"), revision=1, contract_id="c")
    assert turn and turn["ok"] and turn["script"]["data"] == ["NYSE:ADV", "NYSE:DEC"]
    assert sjs.declared_symbols(turn["script"]["source"]) == []
    said = turn["reply"]
    assert said.startswith(code_paste.DV_PORT_REPLY) and "Where it can differ from Deepvue: " in said
    assert ("the advancing and declining counts it reads (NYSE:ADV, NYSE:DEC) are UCT's own, over NYSE-listed companies "
            "only, and smaller than the official totals, so fixed levels in the script may need lowering") in said
    assert "on a chart below a day each bar shows the last finished day's count" in said


def test_the_note_names_the_exchanges_it_is_about_and_is_absent_without_breadth():
    assert "over Nasdaq-listed companies only" in ssl.port_deepvue(program("nasdaq_prices"))["notes"][0]
    assert "over NYSE-listed and Nasdaq-listed companies only" in ssl.port_deepvue(program("pick_exchange"))["notes"][0]
    assert ssl.port_deepvue(program("compare_symbol"))["notes"] == []
    assert ssl.breadth_note([]) is None and ssl.breadth_note(["COT:ES:COMM"]) is None


def test_the_settings_show_the_name_of_what_is_read():
    meta = run(ported("net_issues"), "NYSE:ADV", "NYSE:DEC")["meta"]
    assert [meta["inputs"][k]["default"] for k in ("a", "b")] == ["NYSE:ADV", "NYSE:DEC"]
    assert meta["symbols"] == [] and meta["breadth"] == ["NYSE:ADV", "NYSE:DEC"]
    which = run(ported("pick_exchange"), "NYSE:ADV", "NASDAQ:ADV")["meta"]["inputs"]["which"]
    assert which["options"] == ["NYSE:ADV", "NASDAQ:ADV"] and which["default"] == "NYSE:ADV"


# ── the values ──────────────────────────────────────────────────────────────────────────────────────────────────────────
def test_the_values_are_bar_datas_and_a_day_with_none_is_a_gap():
    got = run(ported("net_issues"), "NYSE:ADV", "NYSE:DEC")["columns"]["diff"]
    want = [None if at("NYSE:ADV", i) is None else at("NYSE:ADV", i) - at("NYSE:DEC", i) for i in range(len(BARS))]
    assert got == want and got[GAP] is None and got[START - 1] is None and got[GAP + 1] is not None
    native = ("indicator({ data: ['NYSE:ADV', 'NYSE:DEC'], outputs: { d: {} }, compute(bar) { const u = bar.data('NYSE:ADV'), "
              "d = bar.data('NYSE:DEC'); return { d: u === null || d === null ? null : u - d } } })")
    assert run(native, "NYSE:ADV", "NYSE:DEC")["columns"]["d"] == got


def test_every_price_an_average_and_the_raw_series_and_no_day_carried_forward():
    cols = run(ported("nasdaq_prices"), "NASDAQ:ADV", "NASDAQ:DEC")["columns"]
    n = range(len(BARS))
    for key, field in (("o", "open"), ("h", "high"), ("l", "low"), ("c", "close")):
        assert cols[key] == [at("NASDAQ:ADV", i, field) for i in n]
    assert cols["v"] == [None for _ in n]                                    # a count of issues has no volume
    for i in n:
        window = [at("NASDAQ:DEC", j) for j in range(i - 2, i + 1)] if i >= 2 else [None]
        assert cols["avg"][i] == (None if None in window else pytest.approx(sum(window) / 3))
        assert cols["before"][i] == (None if at("NASDAQ:ADV", i) is None else at("NASDAQ:ADV", i - 1))
        hi, lo = at("NASDAQ:DEC", i, "high"), at("NASDAQ:DEC", i, "low")
        assert cols["mid"][i] == (None if hi is None else (hi + lo) / 2)


# ── a setting the member changes ────────────────────────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize("typed", ["ADV-NASDAQ", "adv-nasdaq", "NASDAQ:ADV"])
def test_a_changed_setting_goes_through_the_same_table(typed):
    out = run(ported("net_issues"), "NYSE:ADV", "NYSE:DEC", "NASDAQ:ADV", a=typed)
    i = START + 1
    assert out["columns"]["diff"][i] == at("NASDAQ:ADV", i) - at("NYSE:DEC", i)
    assert out["meta"]["breadth"] == ["NASDAQ:ADV", "NYSE:DEC"]


def _document(name: str, **extra):
    source = ported(name)
    return {"id": "u_b", "compute": {"kind": "script", "source": source, "data": sjs.declared_data(source),
                                     "symbols": sjs.declared_symbols(source)},
            "inputs": [{"key": "vs", "type": "string", "case": "upper", "default": "SPY", "scriptRead": "symbol"}],
            "plots": [{"key": "c", "style": "line"}], **extra}


def test_the_document_at_a_breadth_choice_declares_the_data_read_and_at_a_ticker_the_symbol():
    d = _document("compare_symbol")
    assert aus.script_document_at(d, {"vs": "adv-nyse"})["compute"]["data"] == ["NYSE:ADV"]
    assert aus.script_document_at(d, {"vs": "adv-nyse"})["compute"]["symbols"] == ["SPY"]
    assert aus.script_document_at(d, {"vs": "QQQ"})["compute"]["symbols"] == ["SPY", "QQQ"]
    assert aus.script_document_at(d, None) is d
    plain = {**d, "compute": {**d["compute"], "source": "indicator({ outputs: { c: {} }, compute(bar) { return {} } })"}}
    assert aus.script_document_at(plain, {"vs": "ADV-NYSE"})["compute"]["symbols"] == ["SPY", "ADV-NYSE"]


# ── still refused, by name ──────────────────────────────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize("name", ["TICK-NYSE", "TRIN-NYSE", "UVOL-NYSE", "ADV-AMEX"])
def test_a_name_with_no_certain_counterpart_is_refused_by_that_name(name):
    src = ssl.port_deepvue(program("net_issues").replace("ADV-NYSE", name))["source"]
    assert sjs.declared_symbols(src) == [name]
    assert f'symbols: ["{name}"]' in src and f'sym: "{name}"' in src     # the sandbox's own reading of it, not only the text's
    assert f"symbols lists {name}: each must be a US ticker" in sjs.shape_problem(src)
    assert sjs.pasted_deepvue_turn(program("net_issues").replace("ADV-NYSE", name), revision=1, contract_id="c") is None


def test_a_weekly_requirement_of_breadth_is_said_and_never_made_up_from_days():
    got = ssl.port_deepvue(program("nasdaq_prices").replace("timeframe: '1D'", "timeframe: '1W'"))
    assert any("NASDAQ:DEC" in n and "one value a day" in n for n in got["notes"])
    with pytest.raises(ssl.ScriptRefused):
        run(got["source"], "NASDAQ:ADV", "NASDAQ:DEC")


def test_a_native_script_keeps_its_refusal_which_names_the_read_that_serves_it():
    native = "indicator({ symbols: ['ADV-NYSE'], outputs: { a: {} }, compute(bar) { return { a: bar.symbol('ADV-NYSE') } } })"
    assert "symbols lists ADV-NYSE: each must be a US ticker" in sjs.shape_problem(native)
    why = ssl.read_refusal({"compute": {"kind": "script", "symbols": ["ADV-NYSE"]}})
    assert why.guard == data_registry.UNSERVABLE and "bar.data('NYSE:ADV')" in why.sentence
    assert "bar.data" not in ssl.read_refusal({"compute": {"kind": "script", "symbols": ["TICK-NYSE"]}}).sentence


@pytest.mark.parametrize("params", [{}, {"vs": "ADV-NYSE"}])
def test_an_alert_on_it_is_admitted_and_reads_the_series_the_chart_reads(params, monkeypatch):
    """⭐⭐ (2026-12-27) the Breadth Library is read by alerts, scans and backtests, from the route's own producer
    (`ast_data_supply.ROUTE_SERIES_FAMILIES`). ⚰️ Until then an alert on a ported breadth program was refused
    ("alerts, scans and backtests do not read it yet") while the chart drew it."""
    from api.services import formula_data_reads_uct
    monkeypatch.setattr(formula_data_reads_uct, "unserved_now", lambda t: None)
    d = _document("compare_symbol") if params else {**_document("net_issues"), "inputs": [], "plots": [{"key": "diff", "style": "line"}]}
    aus._admit_script_definition({}, "u_b", d, BARS, params, tf="D", sym="AAPL")       # no refusal
    assert ast_data_supply.is_server_read("NYSE:ADV") and ast_data_supply.is_market_series("NYSE:ADV")
    assert ast_data_supply.sweep_refusal(["NYSE:ADV"]) is None
    # ...and a universe not verified right now is still refused by name, never read stale (lane D1)
    monkeypatch.setattr(formula_data_reads_uct, "unserved_now", lambda t: "its universe is not verified right now")
    with pytest.raises(aus.AdmissionRefused) as exc:
        aus._admit_script_definition({}, "u_b", d, BARS, params, tf="D", sym="AAPL")
    assert "NYSE:ADV" in str(exc.value) and "not verified" in str(exc.value)


def test_a_read_the_document_was_not_saved_with_stops_the_run_by_name():
    text = program("compare_symbol").replace("type: 'symbol', default: 'SPY'", "type: 'text', default: 'AAPL'")
    src = ssl.port_deepvue(text)["source"]
    src = re.sub(r"symbols: \[[^\]]*\], (.*)\};$", lambda m: f"symbols: [], {m.group(1).rstrip()}, reads: {json.dumps(TABLE['reads'])} }};", src, count=1, flags=re.M)
    with pytest.raises(ssl.ScriptRefused) as exc:
        run(src, vs="ADV-NYSE")
    assert exc.value.guard == ssl.GUARD_READS_UNDECLARED and "NYSE:ADV" in exc.value.sentence


if __name__ == "__main__":
    import sys
    if "--write" in sys.argv:
        for _name in NAMES:
            (HERE / f"{_name}.ported.js").write_text(ported(_name), encoding="utf-8", newline="")
