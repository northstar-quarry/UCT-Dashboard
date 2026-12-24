"""⭐⭐ (2026-11-30, gap #2) THE JAVASCRIPT LANE'S DRAWINGS ON THE SERVER: colours are numbers, drawings are never values.

* the server lane reproduces the shared fixture (``tests/fixtures/js_drawings_parity.json``) EXACTLY: the same columns
  (a colour by bar, a fill's colour, a background and a candle's colour as the packed colour word the chart paints) and
  the same drawings the chart's sandbox returns (``jsLaneDrawings.test.js`` holds the browser half of the same file);
* a drawing is never a column, and an alert armed on a drawing script says so (``drawings_note``);
* every drawing refusal is raised by its own name on the server too, with the chart's caps (``drawingBounds.json``);
* the stored definitions of the fixture's scripts pass the store's own checks;
* the model's contract carries the caps from the one file, and its worked examples are the fixture's sources.
"""
from __future__ import annotations

import json
import pathlib
import re

import pytest

from api.services import script_server_lane as ssl

ROOT = pathlib.Path(__file__).resolve().parents[1]
FX = json.loads((ROOT / "tests/fixtures/js_drawings_parity.json").read_text(encoding="utf-8"))
BOUNDS = json.loads((ROOT / "app/src/components/chart/engine/jsLane/drawingBounds.json").read_text(encoding="utf-8"))


@pytest.fixture
def qjs():
    return pytest.importorskip("quickjs")


def _doc(name):
    c = FX["cases"][name]
    d = {"schemaVersion": 1, "id": "u_jsdrawsrv001", "version": 1,
         "compute": {"kind": "script", "fn": "script:u_jsdrawsrv001", "rev": 1, "source": c["source"], "data": []},
         "meta": {"name": name}, "placement": {"target": "price"}, "inputs": [], "plots": c["plots"]}
    if c["paints"]:
        d["paints"] = c["paints"]
    return d


def test_the_caps_are_the_charts_file_and_a_prelude_refusal_is_read_by_name():
    assert ssl.drawing_caps() == {k: BOUNDS[k] for k in ("maxDrawings", "maxTableCells", "maxTextChars", "maxFutureBars")}
    assert ssl.prelude_refusal("Error: UCT-REFUSED[script:object-future] it is late") == ("script:object-future", "it is late")
    assert ssl.prelude_refusal("Error: nope") is None


def test_the_contract_carries_the_caps_and_its_worked_examples_are_the_fixtures():
    from api.services import script_js_conversation as conv
    text = conv.contract()
    assert not re.findall(r"\{\{[A-Z_]+\}\}", text)
    assert f"the newest {BOUNDS['maxDrawings']} drawings of each kind are kept" in text and f"{BOUNDS['maxTableCells']} table cells" in text
    blocks = re.findall(r"```javascript\n(.*?)```", text, re.S)
    assert FX["cases"]["trendEma"]["source"] in blocks and FX["cases"]["openingRange"]["source"] in blocks


def test_the_stored_definitions_pass_the_stores_checks():
    from api.services import presentation_schema as ps, script_definitions as sd
    for name in FX["cases"]:
        d = _doc(name)
        sd.validate(d)
        assert ps.presentation_errors(d) == [], name
        assert ps.definition_colour_errors(d) == [] and ps.object_colour_errors(d) == [], name


def test_the_server_reproduces_the_charts_columns_and_drawings_exactly(qjs):
    for name, c in FX["cases"].items():
        r = ssl.run(c["source"], FX["bars"])
        assert sorted(r["columns"]) == sorted(c["columns"]), name
        for k, col in c["columns"].items():
            assert r["columns"][k] == col, f"{name}.{k}"
        assert r["drawings"]["count"] == len(c["drawings"]), name
        assert (r["drawings"]["note"] == ssl.DRAWINGS_NOTE) == bool(c["drawings"]), name


def test_a_drawing_is_never_a_column_and_an_alert_on_a_drawing_script_says_so(qjs):
    from api.services import alert_user_series as aus
    d = _doc("regimeLevels")
    fns, note = aus._admit_script_definition({"def_id": "u_jsdrawsrv001"}, "u_jsdrawsrv001", d, FX["bars"], {})
    addresses = sorted(a for a, _ in fns)
    # the RSI, its colour (a number) and the background's colour; the hline guide holds no column; no drawing is one
    assert addresses == ["u_jsdrawsrv001.hot", "u_jsdrawsrv001.rsi", "u_jsdrawsrv001.rsi__color"]
    assert note == ssl.DRAWINGS_NOTE
    colour = dict(fns)["u_jsdrawsrv001.rsi__color"]
    assert colour.column(FX["bars"], {}) == FX["cases"]["regimeLevels"]["columns"]["rsi__color"]


@pytest.mark.parametrize("source, guard", [
    ("indicator({ outputs: { c: {} }, compute(bar) { bar.line('p', bar.index, 1, bar.index + 501, 1); return { c: 1 } } })",
     "script:object-future"),
    ("indicator({ outputs: { c: {} }, compute(bar) { try { bar.box('b', 0, 1, bar.index + 600, 2) } catch (e) {} return { c: 1 } } })",
     "script:object-future"),
    ("indicator({ outputs: { c: { type: 'background' } }, compute(bar) { return { c: 'reddish' } } })", "script:colour"),
    ("indicator({ outputs: { c: {} }, compute(bar) { return { c: { value: 1, color: '#fff' } } } })", "script:output"),
])
def test_every_drawing_refusal_is_raised_by_its_name_on_the_server(qjs, source, guard):
    with pytest.raises(ssl.ScriptRefused) as e:
        ssl.run(source, FX["bars"])
    assert e.value.guard == guard


def test_more_drawings_than_the_chart_keeps_the_newest_of_each_kind_stay_and_the_run_says_how_many_are_missing(qjs):
    """(2026-12-22) the page's rail (`jsLaneDrawings.test.js`), on the server: 501 labels and a box; a line a swing."""
    cap = BOUNDS["maxDrawings"]
    bars = [{"t": 946684800 + i * 86400, "o": 10, "h": 11, "l": 9, "c": 10, "v": 1} for i in range(1400)]
    out = ssl.run("indicator({ outputs: { c: {} }, compute(bar) { if (bar.isLast) { bar.box('b', 0, 2, bar.index, 1); "
                  "for (let i = 0; i <= %d; i++) bar.label('l' + i, bar.index, 1, 'x') } return { c: 1 } } })" % cap,
                  bars, raw_drawings=True)
    assert out["dropped"] == {"label": 1}
    assert [d["id"] for d in out["drawings_raw"] if d["kind"] == "label"] == ["l%d" % i for i in range(1, cap + 1)]
    assert [d["id"] for d in out["drawings_raw"] if d["kind"] == "box"] == ["b"]
    swings = ssl.run("indicator({ outputs: { c: {} }, compute(bar) { if (bar.index % 2 === 0) bar.state.at = bar.index; "
                     "bar.line('low' + bar.state.at, bar.state.at, 9, bar.index, 9); return { c: 1 } } })", bars, raw_drawings=True)
    lines = swings["drawings_raw"]
    assert swings["dropped"] == {"line": 700 - cap} and len(lines) == cap
    assert lines[0]["id"] == "low%d" % (2 * (700 - cap)) and lines[-1]["props"]["x2"] == 1399
    assert ssl.run("indicator({ outputs: { c: {} }, compute(bar) { return { c: 1 } } })", bars)["dropped"] == {}


def test_a_drawing_placed_ahead_of_the_bar_is_kept_on_the_server_as_on_the_chart():
    """(2026-12-16) a projection, a target, a profile right of the last bar: placed up to `maxFutureBars` ahead, nothing read there."""
    src = ("indicator({ outputs: { c: {} }, compute(bar) { if (bar.isLast) bar.box('b', bar.index + 2, 3, bar.index + 40, 1); "
           "return { c: 1 } } })")
    bars = [{"t": 1700000000 + i * 86400, "o": 1, "h": 2, "l": 0.5, "c": 1.5, "v": 10} for i in range(30)]
    out = ssl.run(src, bars, {}, {}, {})
    assert out.get("drawings", {}).get("count") == 1


def test_a_line_shifted_ahead_is_projected_by_the_sandbox_and_is_not_one_of_the_scripts_drawings(qjs):
    """(2026-12-16, capability K027 / K028) the newest values of a line drawn ahead are handed to the drawing layer as
    'ahead:' paths by the sandbox itself. The self-check runs the same sandbox: it must not count them as the script's
    drawings (a build that draws nothing would be told its drawings are chart-only, and counted against the cap)."""
    rows = [{"t": 1700000000 + 86400 * i, "o": 100 + i, "h": 101 + i, "l": 99 + i, "c": 100 + i, "v": 1000} for i in range(40)]
    src = ("indicator({ name: 'x', inputs: { s: { type: 'int', default: 5 } }, outputs: { a: { type: 'line', "
           "color: '#26a69a', offset: 's' } }, compute(bar) { %s return { a: bar.close } } })")
    plain = ssl.run(src % "", rows)
    assert not (plain.get("drawings") or {}).get("count")
    # the sandbox did make the path (the chart draws it): read off the raw run
    import json as _json
    import quickjs
    ctx = quickjs.Context()
    ctx.eval(ssl.prelude())
    ctx.eval(src % "")
    raw = _json.loads(ctx.eval("__run(%s)" % _json.dumps({
        "bars": [[b["o"], b["h"], b["l"], b["c"], b["v"], b["t"] * 1000] for b in rows], "inputs": {},
        "caps": ssl.drawing_caps(), "data": {}})))
    path = [d for d in raw["drawings"] if d["id"] == ssl.AHEAD_ID + "a"]
    assert len(path) == 1 and [p["x"] for p in path[0]["props"]["points"]] == [39, 40, 41, 42, 43, 44]
    # a drawing of the script's own is still counted, alone
    own = ssl.run(src % "if (bar.isLast) bar.label('top', bar.index, bar.high, 'High');", rows)
    assert own["drawings"]["count"] == 1 and own["drawings"]["kinds"] == ["label"]
