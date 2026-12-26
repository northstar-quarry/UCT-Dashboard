"""(2026-12-25) LEVEL LINES CARRY A NAME AND A PRICE AT THEIR RIGHT END (`door_level_labels`).

A build asked for an entry and a stop drew two flat lines on the price chart with no label and no legend value: the
member cannot tell which is which or read either price. The run's own record of where its drawings stand gives the
fact; the finding rides the lane's ONE self-check repair (no call of its own), asking for a label at each line's right
end in its own colour with its name and price. Positives and controls; the programs and replies are written for this
test.
"""
from __future__ import annotations

import json
from types import SimpleNamespace

import pytest

from api.services import door_in_view as div
from api.services import door_level_labels as dll
from api.services import door_self_verify as dsv
from api.services import script_server_lane as ssl

BARS = [{"t": 20260102 + i, "o": 10 + i, "h": 11 + i, "l": 9 + i, "c": 10.5 + i, "v": 1000 + i} for i in range(30)]
NEWEST = len(BARS) - 1
PRICE = {"pane": "price"}
ASK = "Draw my entry just over yesterday's high and my stop at its low"


def _line(y, x1=NEWEST - 10, x2=NEWEST, e=None, p=None):
    row = {"k": "line", "g": [float(x1), float(y), float(x2), float(y)]}
    if e:
        row["e"] = e
    if p:
        row["p"] = True
    return row


def _drawn(*rows):
    return {div.STAND: list(rows)}


TWO = _drawn(_line(41.2), _line(44.5))


# ── the fact ───────────────────────────────────────────────────────────────────────────────────────────────────────
def test_THE_FACT_two_flat_unlabelled_lines_reaching_the_newest_bar():
    assert dll.check(TWO, PRICE, NEWEST) == {"levels": [41.2, 44.5]}
    # carried right from an earlier bar counts as reaching it; so does a line on the price chart from an own pane
    assert dll.check(_drawn(_line(41.2, x2=NEWEST - 20, e="right"), _line(44.5)), PRICE, NEWEST)["levels"] == [41.2, 44.5]
    assert dll.check(_drawn(_line(41.2, p=True), _line(44.5, p=True)), {"pane": "own"}, NEWEST)["levels"] == [41.2, 44.5]


@pytest.mark.parametrize("drawings, meta", [
    (_drawn(_line(41.2)), PRICE),                                                   # one line: nothing to tell apart
    (_drawn(*[_line(40 + i) for i in range(dll.LEVELS_MAX + 1)]), PRICE),           # a ladder is a design
    (_drawn(_line(41.2), _line(44.5), {"k": "label", "g": [NEWEST, 44.6, NEWEST, 44.6]}), PRICE),   # labelled
    (_drawn(_line(41.2, x2=NEWEST - 30), _line(44.5, x2=NEWEST - 30)), PRICE),       # history, not current levels
    (_drawn({"k": "line", "g": [NEWEST - 10.0, 41.0, NEWEST, 44.0]}, _line(44.5)), PRICE),          # a slope
    (_drawn(_line(41.2, x1=NEWEST - 1), _line(44.5, x1=NEWEST - 1)), PRICE),         # one-bar stubs (`door_short_line`)
    (TWO, {"pane": "own"}),                                                          # an oscillator's own pane
])
def test_CONTROL_no_fact(drawings, meta):
    assert dll.check(drawings, meta, NEWEST) is None


def test_the_fact_rides_the_in_view_facts():
    facts = div.with_fact({}, "D", BARS, PRICE, {}, TWO)
    assert facts[dll.FACT] == {"levels": [41.2, 44.5]}


# ── the finding ────────────────────────────────────────────────────────────────────────────────────────────────────
SRC = "indicator({ name: 'Levels', pane: 'price', outputs: { a: {} }, compute(bar) { return { a: null } } })"
FACTS = {dll.FACT: {"levels": [41.2, 44.5]}}


def test_THE_FINDING_names_the_lines_and_asks_for_a_label_at_each_right_end():
    got = dll.findings(FACTS, SRC, ASK)
    assert len(got) == 1 and got[0].code == dll.CODE
    assert "41.2 and 44.5" in got[0].sentence
    for words in ("right end", "line's own colour", "its name and its price", "change nothing else"):
        assert words in got[0].detail
    note = dsv.repair_note({"bars": 30, "sym": "AAPL", "tf": "D"}, got)
    assert got[0].sentence in note and dll.REPAIR in note


@pytest.mark.parametrize("message, earlier, source", [
    ("Draw my entry and stop, no labels", (), SRC),
    ("Draw my entry and stop", ("keep it clean: just the lines",), SRC),             # an earlier turn's words count
    ("Draw my entry and stop without price labels", (), SRC),
    ("Show the 20 and 50 day averages as flat lines", (), SRC),                      # no level asked
    (ASK, (), SRC.replace("outputs: { a: {} }", "outputs: { a: { type: 'value', legend: true } }")),   # legend value
])
def test_CONTROL_no_finding(message, earlier, source):
    assert dll.findings(FACTS, source, message, earlier) == []


def test_SWITCH_OFF_no_fact_and_no_finding(monkeypatch):
    monkeypatch.setenv(dll.ENV, "off")
    assert dll.check(TWO, PRICE, NEWEST) is None and dll.findings(FACTS, SRC, ASK) == []
    assert dll.FACT not in div.with_fact({}, "D", BARS, PRICE, {}, TWO)


LINES = """indicator({ name: 'Entry and stop', pane: 'price', outputs: { a: { type: 'value' } },
  compute(bar) {
    if (bar.isLast) {
      bar.line('entry', bar.index - 10, bar.high + 1, bar.index, bar.high + 1, { color: '#22c55e' })
      bar.line('stop', bar.index - 10, bar.low - 1, bar.index, bar.low - 1, { color: '#ef4444' })
    }
    return { a: bar.close }
  } })"""


def test_a_real_run_of_two_unlabelled_levels_has_the_fact():
    src = LINES
    div.watch()
    run = ssl.run(src, BARS)
    facts = div.with_fact({}, "D", BARS, run["meta"], run["columns"], run["drawings"])
    assert facts[dll.FACT]["levels"] == [BARS[-1]["l"] - 1, BARS[-1]["h"] + 1]
    labelled = src.replace("return { a: bar.close }", "if (bar.isLast) { bar.label('e', bar.index, bar.high + 1, "
                           "'Entry') ; bar.label('s', bar.index, bar.low - 1, 'Stop') }\n        return { a: bar.close }")
    run = ssl.run(labelled, BARS)
    assert dll.FACT not in div.with_fact({}, "D", BARS, run["meta"], run["columns"], run["drawings"])


def test_the_trace_tag_is_a_route_name():
    from api.services import definition_conversation as dconv
    assert dll.REPAIRED in dconv.JS_STEP_FLAGS
    assert dconv.routes_of({"js": {dll.REPAIRED: True}}) == "js:" + dll.REPAIRED


# ── in the turn, with a stand-in writer and a stand-in check ──────────────────────────────────────────────────────
@pytest.fixture
def lane(monkeypatch):
    from api.services.catalyst import cost_guard
    from api.services import definition_concierge as dc
    from api.services import script_js_conversation as sjs
    seen = {"answers": [], "verdicts": [], "sent": []}

    def fake(messages):
        seen["sent"].append(json.dumps(messages, default=str))
        block = SimpleNamespace(type="tool_use", name=sjs.TOOL_NAME, input=seen["answers"].pop(0), id="toolu_1")
        usage = SimpleNamespace(input_tokens=10, output_tokens=20, cache_read_input_tokens=0,
                                cache_creation_input_tokens=0)
        return SimpleNamespace(content=[block], usage=usage), 10, 20
    monkeypatch.setattr(sjs, "_call_model", fake)
    monkeypatch.setattr(cost_guard, "may_member_spend", lambda d: True)
    monkeypatch.setattr(cost_guard, "record", lambda *a, **k: 0.001)
    monkeypatch.setattr(dc, "spend_for", lambda u, d: 0.0)
    monkeypatch.setattr(dc, "_record_spend", lambda *a, **k: None)
    monkeypatch.setattr(dc, "forced_tool_choice_unsupported", lambda: False)
    monkeypatch.setattr(dsv, "verify_js", lambda *a, **k: seen["verdicts"].pop(0) if len(seen["verdicts"]) > 1
                        else seen["verdicts"][0])
    return seen


def _verdict(facts):
    return dsv.Verdict(ran=True, facts={"bars": 30, "sym": "AAPL", "tf": "D", **facts}, findings=[], advice=[],
                       record={"pane": "price", "outputs": {}, "drawings": None})


REPLY = "A green line marks the entry one point over today's high and a red line the stop one point under its low."


def _turn(lane, message, verdicts, answers=2):
    from api.services import script_js_conversation as sjs
    lane["verdicts"].extend(verdicts)
    lane["answers"].extend({"disposition": "script", "name": "Levels", "source": LINES, "reply": REPLY}
                           for _ in range(answers))
    trace = {}
    out = sjs.js_turn(message, user_id="u1", chart={"sym": "AAPL", "tf": "D"}, cap_usd=3.0, calls=[], revision=0,
                      contract_id="uct.authoring.patch/1", trace=trace)
    return out, trace


def test_IN_THE_TURN_the_one_repair_asks_for_the_labels_and_a_miss_says_nothing(lane):
    out, trace = _turn(lane, ASK, [_verdict(FACTS), _verdict(FACTS)])   # the repair does not land
    repair = json.dumps(dll.REPAIR)[1:-1]
    assert len(lane["sent"]) == 2 and repair in lane["sent"][1] and repair not in lane["sent"][0]
    assert trace["js"][dll.REPAIRED] is True and dll.CODE in trace["js"]["verify_repaired"]
    assert out["ok"] and "41.2" not in out["reply"] and "label" not in out["reply"].lower()


def test_IN_THE_TURN_CONTROL_labelled_lines_make_no_call(lane):
    out, trace = _turn(lane, ASK, [_verdict({})], answers=1)
    assert len(lane["sent"]) == 1 and dll.REPAIRED not in trace["js"] and out["ok"]
