"""(2026-12-25) A DISTRIBUTION CLUSTER IS THE COUNT, IN ANY MARKET STATE (`door_cluster_count`).

Own fixtures: a cluster gated on the market state is caught; one drawn from the count, a state output that reads the
same state, an ask that names no cluster, a follow-up, pasted code and the kill switch are not. Then the turn: the
finding rides the one self-check repair, a repaired build is tagged repaired, an unrepaired one ships with its sentence.
"""
from __future__ import annotations

import json
from pathlib import Path
from types import SimpleNamespace

import pytest

from api.services import door_cluster_count as dcc
from api.services import door_self_verify as dsv

ASK = "on SPY mark distribution days with a red square when 4 or more of them cluster, and follow-through days"

#: the shape the rig builds shipped, in a fixture of this test's own: the cluster row is on only in the pressure state
GATED = """indicator({
  name: 'Cycle marks',
  pane: 'price',
  symbols: ['SPY'],
  inputs: {
    need: { type: 'int', default: 4, min: 1, max: 20, label: 'Distribution days in a cluster' },
    col: { type: 'color', default: '#dc2626', label: 'Cluster colour' },
  },
  outputs: {
    dd: { type: 'marker', label: 'Distribution day', position: 'above', shape: 'triangleDown', color: '#dc2626' },
    grp: { type: 'marker', label: 'Cluster of distribution days', position: 'bottom', shape: 'square', color: '#dc2626' },
    ft: { type: 'marker', label: 'Follow-through day', position: 'below', shape: 'flag', color: '#16a34a' },
  },
  compute(bar) {
    const c = bar.ta.marketCycle({ symbol: 'SPY', distMax: bar.input.need })
    const heavy = c.state === 'pressure'
    return { dd: c.distDay, grp: heavy ? { value: true, color: bar.input.col } : false, ft: c.ftd }
  },
})"""
#: the cluster from the count, in every state
COUNTED = GATED.replace("const heavy = c.state === 'pressure'", "const heavy = c.distributionCount >= bar.input.need")


def _found(source=GATED, message=ASK, earlier=(), prior=None):
    return dcc.found(source, message, earlier, prior)


# ── the rule ─────────────────────────────────────────────────────────────────────────────────────────────────────────
def test_THE_CASE_a_cluster_gated_on_the_pressure_state_is_one_finding_naming_the_count():
    got = _found()
    assert [(g["key"], g["label"], g["read"], g["given"], g["number"]) for g in got] == [
        ("grp", "Cluster of distribution days", "c", "bar.input.need", 4)]
    f = dcc.findings(GATED, ASK)
    assert [x.code for x in f] == [dcc.CODE] and f[0].key == "grp"
    assert "in a correction or a rally attempt is never marked" in f[0].sentence
    assert "`c.distributionCount >= bar.input.need`" in f[0].detail and "in ANY state" in f[0].detail


def test_the_gate_written_inline_or_reversed_and_a_background_are_the_same_finding():
    inline = GATED.replace("grp: heavy ?", "grp: c.state === 'pressure' ?")
    reverse = GATED.replace("c.state === 'pressure'", "'pressure' == c.state")
    shade = (GATED.replace("grp: { type: 'marker', label: 'Cluster of distribution days', position: 'bottom', "
                           "shape: 'square', color: '#dc2626' }", "cl: { type: 'background', label: 'Distribution cluster' }")
             .replace("grp: heavy ? { value: true, color: bar.input.col } : false", "cl: heavy ? '#dc262633' : null"))
    for src in (inline, reverse, shade):
        assert [g["key"] for g in _found(src)] in (["grp"], ["cl"])


def test_the_number_is_the_settings_default_a_literal_or_the_helpers_own():
    assert _found(GATED.replace("distMax: bar.input.need", "distMax: 7"))[0]["number"] == 7
    assert _found(GATED.replace(", distMax: bar.input.need", ""))[0]["number"] == 6


def test_CONTROL_a_cluster_drawn_from_the_count_is_untouched():
    assert _found(COUNTED) == [] and dcc.findings(COUNTED, ASK) == []
    either = GATED.replace("c.state === 'pressure'", "c.state === 'pressure' || c.distributionCount >= bar.input.need")
    assert _found(either) == []


def test_CONTROL_a_state_output_that_reads_the_pressure_state_is_untouched():
    # an "on until the rally low is undercut" state (the control ask's shape) and a legend state, beside a counted cluster
    state = (COUNTED.replace("ft: { type: 'marker'", "on: { type: 'background', label: 'Uptrend on' },\n    ft: { type: 'marker'")
             .replace("ft: c.ftd }", "ft: c.ftd, on: c.state === 'uptrend' || c.state === 'pressure' }"))
    assert _found(state) == []
    assert _found(state, "mark the follow-through day and keep it on until the rally low is undercut") == []


@pytest.mark.parametrize("ask", [
    "mark distribution days and follow-through days on the index",
    "is the market in an uptrend under pressure or in a correction",
    "keep it on until the rally low is undercut",
])
def test_CONTROL_an_ask_without_a_cluster_or_count_is_untouched(ask):
    assert not dcc.asked(ask) and _found(message=ask) == []


@pytest.mark.parametrize("ask", [
    ASK, "distribution days with clusters in red", "shade a cluster of distribution days",
    "flag 5 or more distribution days", "show the distribution day count",
])
def test_the_member_words_for_a_cluster_or_a_count(ask):
    assert dcc.asked(ask)


def test_CONTROL_a_follow_up_pasted_code_and_no_market_cycle_are_untouched():
    assert _found(prior={"source": GATED}) == []
    assert _found(message=GATED + "\n// distribution clusters") == []
    assert _found(GATED.replace("bar.ta.marketCycle(", "bar.ta.otherCycle(")) == []
    assert _found(None) == [] and _found(123) == []


def test_the_kill_switch(monkeypatch):
    monkeypatch.setenv(dcc.ENV, "off")
    assert _found() == [] and dcc.findings(GATED, ASK) == [] and dcc.said_line(GATED, ASK) is None


def test_the_sentence_is_for_a_member():
    line = dcc.said_line(GATED, ASK)
    assert line.startswith("The `Cluster of distribution days` mark shows only while the market is in an uptrend")
    assert "4 or more live distribution days during a correction or a rally attempt are not marked" in line
    assert dsv.member_safe(line) and dcc.said_line(COUNTED, ASK) is None


def test_the_worked_example_says_a_cluster_is_the_count():
    bank = json.loads((Path(dcc.__file__).resolve().parents[1] / "data" / "js_capability_examples.json").read_text("utf-8"))
    src = next(p["source"] for p in bank["programs"] if p["id"] == "capability-marketcycle")
    assert "a distribution CLUSTER is the count in ANY state (m.distributionCount >= i.distMax)" in src
    assert "'pressure' is only that count inside an uptrend" in src
    assert "Distribution days for an uptrend under pressure" not in src
    assert dcc.found(src, ASK) == []
    table = json.loads((Path(dcc.__file__).resolve().parents[2] / "app/src/components/chart/engine/jsLane/helperTable.json")
                       .read_text("utf-8"))
    say = table["gated"]["marketCycle"]["say"]
    assert ("A distribution cluster is m.distributionCount >= the member's number, in ANY state; 'pressure' is only that "
            "inside an uptrend;") in say and "A distribution cluster is m.state === 'pressure'" not in say


# ── in the turn ──────────────────────────────────────────────────────────────────────────────────────────────────────
def _verdict():
    return dsv.Verdict(ran=True, facts={"bars": 300, "sym": "SPY", "tf": "D", "to": "2026-12-11"}, findings=[])


@pytest.fixture
def model(monkeypatch):
    from api.services.catalyst import cost_guard
    from api.services import definition_concierge as dc
    from api.services import script_js_conversation as sjs
    seen = {"messages": [], "answers": []}

    def fake(messages):
        seen["messages"].append(messages)
        block = SimpleNamespace(type="tool_use", name=sjs.TOOL_NAME, input=seen["answers"].pop(0), id="toolu_1")
        usage = SimpleNamespace(input_tokens=10, output_tokens=20, cache_read_input_tokens=0, cache_creation_input_tokens=0)
        return SimpleNamespace(content=[block], usage=usage), 10, 20
    monkeypatch.setattr(sjs, "_call_model", fake)
    monkeypatch.setattr(cost_guard, "may_member_spend", lambda d: True)
    monkeypatch.setattr(cost_guard, "record", lambda *a, **k: 0.001)
    monkeypatch.setattr(dc, "spend_for", lambda u, d: 0.0)
    monkeypatch.setattr(dc, "_record_spend", lambda *a, **k: None)
    monkeypatch.setattr(dc, "forced_tool_choice_unsupported", lambda: False)
    monkeypatch.setattr(dsv, "verify_js", lambda *a, **k: _verdict())
    return seen


def _turn(trace, message=ASK):
    from api.services import script_js_conversation as sjs
    return sjs.js_turn(message, user_id="u1", chart={"sym": "SPY", "tf": "D"}, cap_usd=3.0, calls=[], revision=0,
                       contract_id="uct.authoring.patch/1", trace=trace)


def _answer(source):
    return {"disposition": "script", "name": "Cycle marks", "source": source,
            "reply": "Red triangles mark distribution days and a red square row marks a cluster of them."}


def test_IN_THE_TURN_the_cluster_rides_the_one_repair_and_the_turn_is_tagged_repaired(model):
    model["answers"] += [_answer(GATED), _answer(COUNTED)]
    trace = {}
    out = _turn(trace)
    assert out["ok"] and out["script"]["source"] == COUNTED and len(model["messages"]) == 2
    assert dcc.CODE in trace["js"]["verify_repaired"] and trace["js"]["cluster_count_repaired"] is True
    assert "c.distributionCount >= bar.input.need" in str(model["messages"][1][-1]["content"])
    assert "cluster_count_said" not in trace["js"] and "are not marked" not in out["reply"]


def test_IN_THE_TURN_a_repair_that_keeps_the_gate_ships_with_its_sentence(model):
    again = GATED.replace("'Cycle marks'", "'Cycle marks 2'")
    model["answers"] += [_answer(GATED), _answer(again)]
    trace = {}
    out = _turn(trace)
    assert len(model["messages"]) == 2                                   # one repair, never a second
    assert trace["js"]["cluster_count_said"] is True and "cluster_count_repaired" not in trace["js"]
    assert "are not marked: tell me if you want it marked in every market state." in out["reply"]


def test_IN_THE_TURN_CONTROL_a_counted_cluster_starts_no_repair_and_carries_no_tag(model):
    model["answers"] += [_answer(COUNTED)]
    trace = {}
    out = _turn(trace)
    assert out["ok"] and len(model["messages"]) == 1
    assert not {"cluster_count_said", "cluster_count_repaired", "verify_repaired"} & set(trace["js"])


def test_IN_THE_TURN_CONTROL_the_kill_switch_sends_nothing_back(model, monkeypatch):
    monkeypatch.setenv(dcc.ENV, "off")
    model["answers"] += [_answer(GATED)]
    trace = {}
    out = _turn(trace)
    assert out["ok"] and len(model["messages"]) == 1 and "are not marked" not in out["reply"]
    assert not {"cluster_count_said", "cluster_count_repaired"} & set(trace["js"])


def test_the_tags_are_route_names():
    from api.services import definition_conversation as dconv
    assert {"cluster_count_repaired", "cluster_count_said"} <= set(dconv.JS_STEP_FLAGS)
    assert dconv.JS_STEP_FLAGS[-1] == "title_kept"
    assert dconv.routes_of({"js": {"cluster_count_said": True}}) == "js:cluster_count_said"
