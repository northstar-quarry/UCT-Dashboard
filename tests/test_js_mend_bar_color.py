"""(2026-12-14, set d event_memory-D001: four runs) A line, step or histogram returning `{ value, color }` without
`barColor: true` is refused by the chart; the model's one repair returned the same program and the build shipped
refused. The door adds the declaration the refusal names, with no call, kept only when the program then runs."""
from __future__ import annotations

from types import SimpleNamespace

import pytest

from api.services import script_js_conversation as sjs
from api.services import script_server_lane as ssl
from api.services.catalyst import cost_guard
from api.services import definition_concierge as dc

REFUSED = "outputs.floor returned an object; return a number, or declare barColor: true on a line, step or histogram"
SRC = ("indicator({ name: 'Gap floor', pane: 'price',\n  inputs: { floor: { type: 'int', default: 3, label: 'Floor' } },\n"
       "  outputs: {\n    floor: { type: 'step', label: 'Gap floor', color: '#ff9800' },\n"
       "    gap: { type: 'marker', position: 'below' },\n  },\n"
       "  compute(bar) { return { floor: { value: bar.close, color: '#ff9800' }, gap: false } } })")


def test_the_output_named_by_the_refusal_is_declared_and_not_the_input_of_the_same_name():
    got = sjs.mend_bar_color(SRC, REFUSED)
    assert "floor: { barColor: true, type: 'step'" in got
    assert "floor: { type: 'int'" in got                       # the input called `floor` is untouched
    assert got.count("barColor") == 1


def test_a_marker_returning_a_coloured_mark_is_mended_too():
    """(2026-12-15) a marker takes barColor: true (Pine's plotshape series colour), so its object return is mended"""
    src = SRC.replace("type: 'step', label: 'Gap floor', color: '#ff9800'", "type: 'marker', position: 'below'")
    got = sjs.mend_bar_color(src, REFUSED)
    assert got and "floor: { barColor: true, type: 'marker'" in got


@pytest.mark.parametrize("src, problem", [
    (SRC, "unknown series 'o'"),                                                   # another refusal
    (SRC.replace("type: 'step', label", "type: 'step', barColor: true, label"), REFUSED),   # already declared
    (SRC.replace("type: 'step'", "type: 'area'"), REFUSED),                       # an area takes no per-bar colour
    (SRC.replace("floor: {\n", "lvl: {\n").replace("    floor: { type: 'step'", "    lvl: { type: 'step'"), REFUSED),
])
def test_CONTROL_nothing_is_mended_but_the_named_refusal(src, problem):
    assert sjs.mend_bar_color(src, problem) is None


@pytest.mark.skipif(not ssl.available(), reason="QuickJS is not installed here")
def test_THE_MEND_runs_clean_where_the_original_is_refused():
    rows = [{"t": 1700000000000 + i * 86400000, "o": 100 + i % 9, "h": 103 + i % 9, "l": 98 + i % 9, "c": 101 + i % 7,
             "v": 1e6} for i in range(120)]
    with pytest.raises(ssl.ScriptRefused):
        ssl.run(SRC, rows)
    ssl.run(sjs.mend_bar_color(SRC, REFUSED), rows)


# ---- THE TURN: refused on the probe, mended with no second call ----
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


@pytest.mark.skipif(not ssl.available(), reason="QuickJS is not installed here")
def test_THE_TURN_the_refused_build_ships_mended_on_one_call(model):
    model["answers"] += [{"disposition": "script", "source": SRC, "reply": "An orange floor steps at each close."},
                         {"disposition": "script", "source": SRC, "reply": "An orange floor steps at each close."}]
    r = sjs.js_turn("an orange step at the close", user_id="u1", chart={"sym": "AAPL", "tf": "D"}, cap_usd=3.0,
                    calls=[], revision=0, contract_id="uct.authoring.patch/1")
    assert r.get("ok"), r
    assert "barColor: true" in (r.get("script") or {}).get("source", "")


# ---- THE TURN: clean on the probe, refused only on the chart's own bars (the self-check), mended there ----
LATE = SRC.replace("return { floor: { value: bar.close, color: '#ff9800' }, gap: false }",
                   "return { floor: bar.index < 400 ? bar.close : { value: bar.close, color: '#ff9800' }, gap: false }")


@pytest.mark.skipif(not ssl.available(), reason="QuickJS is not installed here")
def test_THE_TURN_a_refusal_met_only_on_the_charts_bars_is_mended_too(model, monkeypatch):
    from api.services import door_self_verify as dsv

    def verify(source, message, chart, bars=None, **_kw):
        v = dsv.Verdict()
        v.ran = True
        if "barColor" not in source:
            v.findings = [dsv.Finding("runtime-error", "", f"it stops with an error on these bars ({REFUSED})")]
        return v
    monkeypatch.setattr(dsv, "verify_js", verify)
    model["answers"] += [{"disposition": "script", "source": LATE, "reply": "An orange floor steps at each close."},
                         {"disposition": "script", "source": LATE, "reply": "An orange floor steps at each close."}]
    r = sjs.js_turn("an orange step at the close", user_id="u1", chart={"sym": "AAPL", "tf": "D"}, cap_usd=3.0,
                    calls=[], revision=0, contract_id="uct.authoring.patch/1")
    assert r.get("ok"), r
    assert "barColor: true" in (r.get("script") or {}).get("source", "")
    assert len(model["messages"]) == 1                 # no repair call was spent on it
