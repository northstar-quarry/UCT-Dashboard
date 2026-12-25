"""(2026-12-22, rig sets x / n / c2 / d) THE SHAPE CHECK READS A SERIES NAME BUILT FROM A STRING AS THE NAME IT IS.

`bar.past('c' + i, 1)` was refused as "a value worked out on THIS bar" (28 refusals over five ideas in one rig day): the
check took any argument that was not a bare or quoted name for a number. A `+` chain with a whole string operand is a
string in JavaScript, and `bar.past` reads that series by its name, so the program ran correctly as written; the repair
note told the writer to `bar.set('lvl', 'c' + i)` (a series set to a string), the writer wrote the same loop again, and
two first builds of a seven-section table were refused for good. These programs are our own.

Also: the bar-colour mend now declares EVERY output the run refuses for a `{ value, color }` return, not only the first
(two markers, `up` and `dn`, cost a repair call each time). `DOOR_SHAPE_MEND=off` restores both earlier behaviours."""
from __future__ import annotations

import json
from pathlib import Path
from types import SimpleNamespace

import pytest

from api.services import definition_concierge as dc
from api.services import definition_conversation as dconv
from api.services import script_js_conversation as sjs
from api.services import script_server_lane as ssl
from api.services.catalyst import cost_guard

ROWS = [{"t": 1700000000000 + i * 86400000, "o": 100 + (i * 7) % 11, "h": 104 + (i * 7) % 11, "l": 97 + (i * 5) % 9,
         "c": 101 + (i * 3) % 13, "v": 1e6 + (i * 37) % 1000} for i in range(140)]
needs_quickjs = pytest.mark.skipif(not ssl.available(), reason="QuickJS is not installed here")


def _program(body: str, outputs: str = "a: { type: 'line' }, b: { type: 'line' }, c: { type: 'line' }",
             inputs: str = "") -> str:
    return ("indicator({ name: 'Built names', pane: 'own',\n"
            f"  inputs: {{ {inputs} }},\n  outputs: {{ {outputs} }},\n"
            f"  compute(bar) {{\n{body}\n  }} }})")


# (built-name program, the same program written with literal names): each pair must agree bar for bar, here and in the
# browser engine (`app/src/components/chart/builder/authoring/pastBuiltName.test.js` reads the same file)
PAIRS = [(p["built"], p["literal"]) for p in json.loads(
    (Path(__file__).parent / "fixtures" / "door_shape_built_names.json").read_text(encoding="utf-8"))["pairs"]]
BUILT = [p[0] for p in PAIRS]


@pytest.mark.parametrize("src", BUILT)
def test_a_series_name_built_from_a_string_passes_the_shape_check(src):
    assert sjs.shape_problem(src) is None
    assert sjs.past_names_built(src)


@needs_quickjs
@pytest.mark.parametrize("built, literal", PAIRS)
def test_THE_PROOF_each_runs_bar_for_bar_as_its_literal_name_form(built, literal):
    got, want = ssl.run(built, ROWS)["columns"], ssl.run(literal, ROWS)["columns"]
    for key in ("a", "b", "c"):
        assert list(got[key]) == list(want[key]), key
        assert sum(1 for v in got[key] if isinstance(v, (int, float))) > 100      # a real series, not all blank
    assert sjs.program_check(built)[0] is None


# near misses: not proved a string at the top level, so still a value worked out on this bar
NEAR = [
    "bar.past('c' + i - 1, 1)",                 # a top-level minus: ('c' + i) - 1 is NaN
    "bar.past(bar.close + 1, 1)",               # a sum of numbers
    "bar.past(i > 0 ? 'c' + i : bar.close, 1)", # an either-or with a value arm
    "bar.past(('c' + i) * 2, 1)",               # the string is inside a product
    "bar.past(bar.ta.sma('close', 5), 1)",      # a helper's value: its quoted argument is no operand
    "bar.past(x + y, 1)",                       # two names, no string
    "bar.past('c' + i++, 1)",                   # an increment
]


@pytest.mark.parametrize("expr", NEAR)
def test_CONTROL_a_near_miss_is_still_refused_with_its_repair(expr):
    src = _program(f"    const i = 1, x = 2, y = 3\n    bar.set('c1', bar.close)\n    return {{ a: {expr}, b: 0, c: 0 }}")
    problem = sjs.shape_problem(src)
    assert problem and "a value worked out on THIS bar" in problem
    assert not sjs.past_names_built(src)


@pytest.mark.parametrize("expr", ["bar.past('close', 1)", "bar.past(close, 1)", "bar.past(bar.input.src, 2)"])
def test_CONTROL_a_plain_name_passes_and_is_no_mend(expr):
    src = _program(f"    const close = 'close'\n    return {{ a: {expr}, b: 0, c: 0 }}", inputs="src: { type: 'source', default: 'close' }")
    assert sjs.shape_problem(src) is None and not sjs.past_names_built(src)


@pytest.mark.parametrize("src", BUILT)
def test_SWITCH_off_restores_the_earlier_refusal(src, monkeypatch):
    monkeypatch.setenv("DOOR_SHAPE_MEND", "off")
    assert "a value worked out on THIS bar" in (sjs.shape_problem(src) or "")


# ---- THE TURN: a built name is shipped on the first call, tagged ----
def _msg(answer):
    block = SimpleNamespace(type="tool_use", name=sjs.TOOL_NAME, input=answer, id="toolu_1")
    return SimpleNamespace(content=[block], usage=SimpleNamespace(input_tokens=10, output_tokens=20,
                                                                    cache_read_input_tokens=0,
                                                                    cache_creation_input_tokens=0))


@pytest.fixture
def model(monkeypatch):
    seen = {"messages": [], "answers": []}

    def fake(messages):
        seen["messages"].append(messages)
        return _msg(seen["answers"].pop(0)), 10, 20
    monkeypatch.setattr(sjs, "_call_model", fake)
    monkeypatch.setattr(cost_guard, "may_member_spend", lambda d: True)
    monkeypatch.setattr(cost_guard, "record", lambda *a, **k: 0.001)
    monkeypatch.setattr(dc, "spend_for", lambda u, d: 0.0)
    monkeypatch.setattr(dc, "_record_spend", lambda *a, **k: None)
    monkeypatch.setattr(dc, "forced_tool_choice_unsupported", lambda: False)
    return seen


def _turn(model, src):
    answer = {"disposition": "script", "source": src, "reply": "Three averages, each read one bar back."}
    model["answers"] += [dict(answer), dict(answer), dict(answer)]
    trace: dict = {}
    r = sjs.js_turn("three averages one bar back", user_id="u1", chart={"sym": "AAPL", "tf": "D"}, cap_usd=3.0,
                    calls=[], revision=0, contract_id="uct.authoring.patch/1", trace=trace)
    return r, trace


@needs_quickjs
def test_THE_TURN_ships_on_one_call_with_the_route_tag(model):
    r, trace = _turn(model, BUILT[0])
    assert r.get("ok"), r
    assert len(model["messages"]) == 1                  # no repair call was spent on it
    assert "js:mended_shape" in (dconv.routes_of(trace) or "").split(",")
    assert "bar.past('m' + 0, 1)" in (r.get("script") or {}).get("source", "")   # shipped as written


@needs_quickjs
def test_THE_TURN_SWITCH_off_spends_the_repair_call_as_before(model, monkeypatch):
    monkeypatch.setenv("DOOR_SHAPE_MEND", "off")
    r, trace = _turn(model, BUILT[0])
    assert len(model["messages"]) >= 2
    assert "js:mended_shape" not in (dconv.routes_of(trace) or "")


@needs_quickjs
def test_CONTROL_THE_TURN_a_literal_name_is_untagged(model):
    r, trace = _turn(model, PAIRS[0][1])
    assert r.get("ok"), r
    assert "js:mended_shape" not in (dconv.routes_of(trace) or "")


# ---- the bar-colour mend: every output the run would refuse ----
TWO = ("indicator({ name: 'Two marks', pane: 'price',\n  outputs: {\n"
       "    up: { type: 'marker', label: 'High mark', position: 'above', shape: 'arrowDown', color: '#ef4444' },\n"
       "    dn: { type: 'marker', label: 'Low mark', position: 'below', shape: 'arrowUp', color: '#22c55e' },\n  },\n"
       "  compute(bar) {\n    return { up: { value: bar.close > bar.open, color: '#ef4444' },\n"
       "             dn: { value: bar.close < bar.open, color: '#22c55e' } }\n  } })")


@needs_quickjs
def test_THE_MEND_declares_each_coloured_output_the_run_refuses():
    problem = sjs.program_check(TWO)[0]
    assert problem and "outputs.up returned an object" in problem
    assert sjs.mend_bar_color(TWO, problem) and sjs.program_check(sjs.mend_bar_color(TWO, problem))[0]  # one alone fails
    mended, again = sjs.mend_bar_colors(TWO, problem)
    assert mended and again[0] is None
    assert mended.count("barColor: true") == 2


@needs_quickjs
def test_SWITCH_off_the_bar_colour_mend_declares_one_output_only(monkeypatch):
    monkeypatch.setenv("DOOR_SHAPE_MEND", "off")
    assert sjs.mend_bar_colors(TWO, sjs.program_check(TWO)[0]) == (None, None)


@needs_quickjs
def test_CONTROL_the_bar_colour_mend_leaves_another_refusal_alone():
    other = TWO.replace("dn: { value: bar.close < bar.open, color: '#22c55e' }", "dn: bar.past('nope', 1)")
    problem = sjs.program_check(other)[0]
    assert problem
    assert sjs.mend_bar_colors(other, problem) == (None, None)
