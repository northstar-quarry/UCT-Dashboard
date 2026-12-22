"""A FORMULA THE CHART REFUSES TWICE IS THE SCRIPT LANE'S, NEVER SHIPPED (2026-12-22, set m capability-M009).

The door's own run of a formula on the chart's bars said the chart refuses it, the one repair was refused the same way,
and the last attempt shipped with a line saying so; the browser refused it and the member read the engine's refusal.
Held here (`door_refused_formula`): such an answer is written by the JavaScript lane while a call fits the turn (the
bench written again with the change, or the new indicator itself); when no script comes, nothing changes and the reply
says so with a next step. Controls: a repair that works makes no hand-off; a check that did not run says nothing; the
switch puts the old answer back. Synthetic wording and trees, stubs only, no paid calls.
"""
from __future__ import annotations

import json
import re

import pytest

from api.services import definition_conversation as dc
from api.services import door_finding_words as plain
from api.services import door_refused_formula as drf
from api.services import door_self_verify as dsv
from api.services import script_js_conversation as sjs
from tests.test_ai_edit_script_indicators import lane  # noqa: F401 -- `lane` is a fixture by name
from tests.test_door_capable_lane import ask, bench, builds
from tests.test_door_pine_decline_to_js import js_writes, tools_called
from tests.test_p2_truth_server import RSI14, _B, conv, model  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name


@pytest.fixture(autouse=True)
def _formula_first_routing(monkeypatch):
    """The formula-first routing (`DOOR_ONE_LANE=off`) sends a NEW indicator to the formula lane, as the one-lane door
    does for what it keeps there; a change to a formula on the bench goes there under either."""
    monkeypatch.setenv("DOOR_ONE_LANE", "off")
    monkeypatch.delenv(drf.SWITCH, raising=False)


def _ema(source, n):
    return {"type": "call", "name": "ema", "args": [{"type": "series", "name": source}, {"type": "num", "value": n}]}


#: the tree the stubbed run refuses (it reads `high`), and one it draws
REFUSED_TREE = {"type": "op", "name": "-", "args": [RSI14, _ema("high", 9)]}
DRAWN_TREE = {"type": "op", "name": "-", "args": [RSI14, _ema("close", 9)]}
EDIT = "subtract the 9 day average of the high from it"
NEW = "the 14 day RSI less the 9 day average of the high, as one line"
#: what the script lane's stub writes: the bench's RSI with the asked change in it
REWRITE_JS = """indicator({
  name: 'RSI less high average',
  pane: 'pane',
  inputs: { len: { type: 'int', default: 14, label: 'RSI length' }, avg: { type: 'int', default: 9, label: 'Average length' } },
  outputs: { v: {} },
  compute(bar) {
    return { v: bar.ta.rsi('close', bar.input.len) - bar.ta.ema('high', bar.input.avg) }
  },
})
"""
REWRITE_REPLY = "The RSI line now has the 9 day average of the high taken off it."


def edit(tree, revision=1):
    return builds([{"op": "set_output_tree", "output": "rsi", "tree": tree}], revision=revision,
                  reply="The RSI line now has the 9 day average of the high taken off it.")


def create(tree):
    return builds([{"op": "create", "name": "RSI less high average", "placement": "pane",
                    "outputs": [{"key": "v", "label": "RSI less high average", "tree": tree}]}],
                  reply="One line: the 14 day RSI less the 9 day average of the high.")


def js_refused_by_the_door():
    """A script answer the JavaScript lane's own shape check turns down (no `indicator({...})` in it)."""
    return js_writes(source="const nothing = 1\n", reply="Done.")


@pytest.fixture
def chart_refuses_high(monkeypatch):
    """The door's run on the chart's bars, stubbed: a formula that reads `high` is refused by the chart, any other runs."""
    def run(envelope, message, chart, view=None, **kw):
        facts = {"bars": 300, "sym": "AAPL", "tf": "D"}
        if '"high"' in json.dumps(envelope.get("ops") if isinstance(envelope, dict) else None):
            return dsv.Verdict(ran=True, facts=facts, findings=[dsv.Finding(
                "chart-refuses", "budget:series", "the chart refuses to draw it: it reads 9 and the cap is 8")])
        return dsv.Verdict(ran=True, facts=facts)
    monkeypatch.setattr(dsv, "_verify_formula", run)


def bench_with_settings():
    """The bench with two settings at values of the member's own and a line drawn their way."""
    v = bench()
    v["definition"]["memberInputs"] = [
        {"key": "startMonth", "type": "float", "default": 11, "label": {"untrusted_text": "Start month"}},
        {"key": "startDay", "type": "float", "default": 2, "label": {"untrusted_text": "Start day"}}]
    v["definition"]["outputs"][0]["presentation"] = {"style": "line", "color": "#F23645", "width": 2, "hidden": False,
                                                     "lineStyle": "dotted", "paints": []}
    return v


#: a program that runs and draws no number on any bar
BLANK_JS = REWRITE_JS.replace("return { v: bar.ta.rsi('close', bar.input.len) - bar.ta.ema('high', bar.input.avg) }",
                              "return { v: null }")


def formula_calls(client):
    return [t for t in tools_called(client) if t == dc.TOOL_NAME]


# ── the case: a change to a formula on the bench ─────────────────────────────────────────
def test_THE_CASE_a_change_refused_twice_is_written_by_the_script_lane(conv, clean_env, model, lane, chart_refuses_high):
    client = model([edit(REFUSED_TREE), edit(REFUSED_TREE), js_writes(REWRITE_JS, REWRITE_REPLY), js_writes(REWRITE_JS, REWRITE_REPLY)])
    r = ask(conv, EDIT, bench())
    assert tools_called(client)[:3] == [dc.TOOL_NAME, dc.TOOL_NAME, sjs.TOOL_NAME], tools_called(client)
    assert len(formula_calls(client)) == dc.MAX_MODEL_CALLS                # no formula call past the lane's two
    assert len(client.calls) <= dc.MAX_MODEL_CALLS + sjs.MAX_CALLS          # nor a script call past its own
    assert r["ok"] is True and r["turn"] == "js", (r.get("gate"), r.get("reason"), r.get("reply"))
    # the script is the bench WITH the change: the old line's calculation and the asked one, and it replaces the bench
    assert "rsi('close'" in r["script"]["source"] and "ema('high'" in r["script"]["source"]
    assert r["script"]["replaces_bench"] is True and dc.BENCH_REWRITTEN_LINE in r["reply"]
    # the writer was handed the bench's own line with the member's words
    handed = json.dumps(client.calls[2]["messages"], ensure_ascii=False)
    assert "rsi(close, 14)" in handed and EDIT in handed
    assert not r.get("envelope", {}).get("ops")                           # the refused formula is in none of it
    assert set(r["usage"]["routes"].split(",")) >= {"bench_to_js", "handed_off"}


def test_a_script_the_door_turns_down_leaves_the_indicator_and_says_so(conv, clean_env, model, lane, chart_refuses_high):
    client = model([edit(REFUSED_TREE), edit(REFUSED_TREE)] + [js_refused_by_the_door()] * 4)
    r = ask(conv, EDIT, bench())
    assert tools_called(client)[:3] == [dc.TOOL_NAME, dc.TOOL_NAME, sjs.TOOL_NAME]
    assert r["ok"] is True and r["disposition"] == "unsupported" and r["turn"] == "noop"
    assert r["envelope"]["ops"] == [] and r["envelope"]["baseRevision"] == 1 and "script" not in r
    assert "verified" not in r and "high" not in json.dumps(r["envelope"])   # nothing of the refused formula ships
    for part in ("I could not make that change.", "did not pass my checks", "Your indicator is unchanged.",
                 "Ask again and I will try once more."):
        assert part in r["reply"], r["reply"]
    assert r["reply"] == r["envelope"]["reply"]


def test_no_room_for_a_script_makes_no_call_and_says_so(conv, clean_env, model, lane, chart_refuses_high, monkeypatch):
    # room for the formula's repair, none for a script lane's call ("js")
    monkeypatch.setattr(conv, "call_fits", lambda *kinds, **kw: "js" not in kinds)
    client = model([edit(REFUSED_TREE), edit(REFUSED_TREE), js_writes(REWRITE_JS, REWRITE_REPLY)])
    r = ask(conv, EDIT, bench())
    assert tools_called(client) == [dc.TOOL_NAME, dc.TOOL_NAME]
    assert r["ok"] is True and r["turn"] == "noop" and r["envelope"]["ops"] == []
    assert "not enough time left in this turn" in r["reply"] and "Your indicator is unchanged." in r["reply"]
    assert "no_room_for_script_lane" in r["usage"]["routes"].split(",")


# ── the same for a new indicator ────────────────────────────────────────────────────────
def test_a_NEW_indicator_refused_twice_is_written_by_the_script_lane(conv, clean_env, model, lane, chart_refuses_high):
    client = model([create(REFUSED_TREE), create(REFUSED_TREE), js_writes(REWRITE_JS, REWRITE_REPLY), js_writes(REWRITE_JS, REWRITE_REPLY)])
    r = ask(conv, NEW)
    assert tools_called(client)[:3] == [dc.TOOL_NAME, dc.TOOL_NAME, sjs.TOOL_NAME], tools_called(client)
    assert len(client.calls) <= dc.MAX_MODEL_CALLS + sjs.MAX_CALLS
    assert r["ok"] is True and r["turn"] == "js", (r.get("gate"), r.get("reason"), r.get("reply"))
    assert "ema('high'" in r["script"]["source"] and not r["script"].get("replaces_bench")
    assert "handed_off" in r["usage"]["routes"].split(",")


def test_a_NEW_indicator_with_no_script_adds_nothing_and_names_the_way_on(conv, clean_env, model, lane, chart_refuses_high):
    model([create(REFUSED_TREE), create(REFUSED_TREE)] + [js_refused_by_the_door()] * 4)
    r = ask(conv, NEW)
    assert r["ok"] is True and r["turn"] == "noop" and r["envelope"]["ops"] == [] and r["envelope"]["baseRevision"] == 0
    for part in ("I could not build this.", "Nothing was added to the chart.", "as a JavaScript indicator"):
        assert part in r["reply"], r["reply"]
    assert dc.asks_for_javascript(f"{NEW} as a JavaScript indicator")       # the next step named is a route that exists


# ── controls ────────────────────────────────────────────────────────────────────────────
def test_CONTROL_a_repair_that_works_is_the_answer_and_no_script_is_written(conv, clean_env, model, lane, chart_refuses_high):
    client = model([edit(REFUSED_TREE), edit(DRAWN_TREE), js_writes(REWRITE_JS, REWRITE_REPLY)])
    r = ask(conv, EDIT, bench())
    assert tools_called(client) == [dc.TOOL_NAME, dc.TOOL_NAME]
    assert r["ok"] is True and r["disposition"] == "change" and r["turn"] == "patch"
    assert r["envelope"]["ops"][0]["tree"] == DRAWN_TREE and r["verified"]["ok"] is True
    assert r["usage"]["routes"] is None


def test_CONTROL_a_formula_the_chart_draws_takes_one_call(conv, clean_env, model, lane, chart_refuses_high):
    client = model([edit(DRAWN_TREE), js_writes(REWRITE_JS, REWRITE_REPLY)])
    r = ask(conv, EDIT, bench())
    assert tools_called(client) == [dc.TOOL_NAME] and r["disposition"] == "change" and r["usage"]["routes"] is None


def test_THE_SWITCH_off_ships_the_last_attempt_as_before(conv, clean_env, model, lane, chart_refuses_high, monkeypatch):
    monkeypatch.setenv(drf.SWITCH, "off")
    client = model([edit(REFUSED_TREE), edit(REFUSED_TREE), js_writes(REWRITE_JS, REWRITE_REPLY)])
    r = ask(conv, EDIT, bench())
    assert tools_called(client) == [dc.TOOL_NAME, dc.TOOL_NAME]
    assert r["ok"] is True and r["disposition"] == "change" and r["envelope"]["ops"][0]["tree"] == REFUSED_TREE
    assert r["verified"]["ok"] is False and "chart-refuses" in r["verified"]["findings"]


def test_CONTROL_the_script_lane_closed_ships_as_before(conv, clean_env, model, lane, chart_refuses_high):
    client = model([edit(REFUSED_TREE), edit(REFUSED_TREE), js_writes(REWRITE_JS, REWRITE_REPLY)])
    r = ask(conv, EDIT, bench(), accepts=["note.by", "offer", "script"])     # a browser that runs no JavaScript indicator
    assert tools_called(client) == [dc.TOOL_NAME, dc.TOOL_NAME] and r["disposition"] == "change"


# ── the reader, and the words ───────────────────────────────────────────────────────────
REFUSED = {"ok": True, "disposition": "change", "turn": "patch", "verified": {"ok": False, "findings": ["chart-refuses"]}}


def test_only_a_change_the_run_says_the_chart_refuses_is_read_as_one(monkeypatch):
    monkeypatch.delenv(drf.SWITCH, raising=False)
    assert drf.chart_refuses(REFUSED) is True
    for other in ({**REFUSED, "verified": {"ok": True, "findings": []}},                    # it runs
                  {**REFUSED, "verified": {"ok": False, "findings": ["plots-flat"]}},       # another finding: its own line
                  {k: v for k, v in REFUSED.items() if k != "verified"},                    # no run says nothing
                  {**REFUSED, "disposition": "answer"}, {**REFUSED, "ok": False},
                  {**REFUSED, "turn": "js", "script": {"source": "x"}}, None, "x"):
        assert drf.chart_refuses(other) is False, other
    for off in ("off", "0", "false", "No", " OFF "):
        monkeypatch.setenv(drf.SWITCH, off)
        assert drf.chart_refuses(REFUSED) is False
    monkeypatch.setenv(drf.SWITCH, "on")
    assert drf.chart_refuses(REFUSED) is True


@pytest.mark.parametrize("state", [drf.CHECKS, drf.NOTHING, drf.NO_ROOM])
@pytest.mark.parametrize("on_bench", [True, False])
def test_what_the_member_reads_is_plain_and_ends_with_a_next_step(state, on_bench):
    text = drf.said(state, on_bench)
    assert not plain.machine_words(text) and not plain.reads_as_code(text), text
    assert "budget" not in text and "series" not in text and "\u2014" not in text
    assert text.endswith(("Ask again and I will try once more.", "it is then written as a script first."))
    assert ("Your indicator is unchanged." in text) is on_bench


def test_settle_never_raises_and_keeps_the_indicator_when_the_writer_fails():
    def boom():
        raise RuntimeError("writer down")
    trace = {}
    r = drf.settle(REFUSED, boom, fits=True, bench=True, revision=3, contract="c/1", trace=trace,
                   built=lambda w: dict(w), refused=lambda w: None)
    assert r["turn"] == "noop" and r["envelope"] == {"contract": "c/1", "baseRevision": 3, "ops": [],
                                                     "disposition": "unsupported", "reply": r["reply"]}
    assert trace["refused_formula"] == drf.NOTHING


# ── the rig's verdict on the first cut (2026-12-22 rework) ───────────────────────────────
def test_the_one_repair_is_told_what_the_series_cap_counts_and_the_rewrite_that_passes(conv, clean_env, model, lane, chart_refuses_high):
    client = model([edit(REFUSED_TREE), edit(DRAWN_TREE)])
    ask(conv, EDIT, bench())
    told = json.dumps(client.calls[1]["messages"], ensure_ascii=False)
    for part in ("WHAT IS COUNTED", "A setting counts as one", "YYYYMMDD", "remove_input", "it may read 8"):
        assert part in told, part
    assert "var float m = na" not in told                    # the look-back budget's hint says nothing true of this one


def test_CONTROL_another_refusal_keeps_the_note_it_always_had(monkeypatch):
    monkeypatch.delenv(drf.SWITCH, raising=False)
    lookback = [dsv.Finding("chart-refuses", "budget:lookback", "the chart refuses to draw it: too far back")]
    series = [dsv.Finding("chart-refuses", "budget:series", "the chart refuses to draw it: reads 9 and the cap is 8")]
    worded = [dsv.Finding("chart-refuses", "", "the chart refuses to draw it: stop: exceeds the series-reference budget")]
    note = f"UCT ran this. Fix exactly that. {dsv.BUDGET_REPAIR_HINT}"
    assert drf.series_repair_note(note, lookback, dsv.BUDGET_REPAIR_HINT) == note
    assert drf.series_repair_note(note, [dsv.Finding("plots-flat", "v", "flat")], dsv.BUDGET_REPAIR_HINT) == note
    for found in (series, worded):
        out = drf.series_repair_note(note, found, dsv.BUDGET_REPAIR_HINT)
        assert out.startswith("UCT ran this. Fix exactly that. WHAT IS COUNTED") and dsv.BUDGET_REPAIR_HINT not in out
    monkeypatch.setenv(drf.SWITCH, "off")
    assert drf.series_repair_note(note, series, dsv.BUDGET_REPAIR_HINT) == note


def test_the_writer_is_told_each_settings_value_and_each_lines_look(conv, clean_env, model, lane, chart_refuses_high):
    client = model([edit(REFUSED_TREE), edit(REFUSED_TREE), js_writes(REWRITE_JS, REWRITE_REPLY), js_writes(REWRITE_JS, REWRITE_REPLY)])
    r = ask(conv, EDIT, bench_with_settings())
    assert r["turn"] == "js", r.get("reply")
    assert tools_called(client) == [dc.TOOL_NAME, dc.TOOL_NAME, sjs.TOOL_NAME]      # and the note starts no repair of its own
    handed = json.dumps(client.calls[2]["messages"], ensure_ascii=False)
    for part in ("Start month (`startMonth`) = 11 | Start day (`startDay`) = 2", "whose default is that value",
                 "RSI: style line / color #F23645 / width 2 / lineStyle dotted", "Keep the colour / width / style"):
        assert part in handed, part
    assert "PARTS ASKED" not in handed                       # nothing of the note is read as a part the member asked for


def test_the_note_adds_no_part_to_the_request_whatever_a_label_holds():
    from api.services import ask_parts, output_budget
    v = bench_with_settings()
    v["definition"]["memberInputs"][0]["label"] = {"untrusted_text": "Start month, then day; and year plus one also"}
    v["definition"]["outputs"][0]["label"] = {"untrusted_text": "Highs and lows, both"}
    note = drf.bench_as_drawn(v)
    assert "Start month day year one" in note and "Highs lows both" in note
    assert output_budget.parts_asked("make it 21" + note) == output_budget.parts_asked("make it 21") == 1
    assert ask_parts.checklist("make it 21" + note) == []
    assert not re.search(r"\b(?:each|every|latest|now|current|first)\b", note, re.I)      # words the lane's lints read


def test_every_bench_rewrite_is_told_them_and_a_bare_bench_is_told_nothing_new():
    asked = []
    dc.rewrite_of_bench(lambda words=None: asked.append(words) or {"ok": False}, "make it 21", bench_with_settings())
    dc.rewrite_of_bench(lambda words=None: asked.append(words) or {"ok": False}, "make it 21", bench())
    assert "Start month (`startMonth`) = 11" in asked[0] and "color #F23645" in asked[0]
    assert asked[1].endswith("Write that whole indicator with this change in it. How its lines are drawn: RSI: style "
                             "line / color #c9a84c / width 1. Keep the colour / width / style of the lines unless the "
                             "change asked is about them.")
    assert drf.bench_as_drawn(None) == "" and drf.bench_as_drawn({"definition": {"outputs": [], "memberInputs": []}}) == ""


def test_a_script_that_draws_nothing_is_never_the_replacement(conv, clean_env, model, lane, chart_refuses_high):
    client = model([edit(REFUSED_TREE), edit(REFUSED_TREE)] + [js_writes(BLANK_JS, REWRITE_REPLY)] * 3)
    r = ask(conv, EDIT, bench())
    assert tools_called(client)[:3] == [dc.TOOL_NAME, dc.TOOL_NAME, sjs.TOOL_NAME]
    assert r["turn"] == "noop" and "script" not in r and r["envelope"]["ops"] == [], (r.get("turn"), r.get("reply"))
    assert "did not pass my checks" in r["reply"] and "Your indicator is unchanged." in r["reply"]


def test_blank_is_decided_by_the_charts_own_bars_when_they_were_run():
    probe = {"js": {"blank_on_probe": True}}
    assert drf.blank({"ok": True, "script": {}}, probe) is True                                   # no run on the chart's bars
    assert drf.blank({"ok": True, "verified": {"ok": True, "findings": []}}, probe) is False       # they drew: it ships
    assert drf.blank({"ok": True, "verified": {"ok": False, "findings": ["plots-empty"]}}, {}) is True
    assert drf.blank({"ok": True, "verified": {"ok": False, "findings": ["plots-flat"]}}, {}) is False
    assert drf.blank({"ok": True, "script": {}}, {"js": {}}) is False and drf.blank(None, None) is False


def test_the_answer_has_the_shape_the_browser_already_acts_on_for_a_bench_rewrite(conv, clean_env, model, lane, chart_refuses_high):
    """The browser reads `script.replaces_bench` (`converseClient.js`): the script is then the one later follow-ups edit.
    It is the same mark, on the same keys, as the hand-off of a change the formula lane declines."""
    from tests.test_door_capable_lane import declines
    model([declines("Needs a script: nested_state: the worst drop so far", revision=1), js_writes(REWRITE_JS, REWRITE_REPLY), js_writes(REWRITE_JS, REWRITE_REPLY)])
    existing = ask(conv, "add the worst drop since January", bench())
    model([edit(REFUSED_TREE), edit(REFUSED_TREE), js_writes(REWRITE_JS, REWRITE_REPLY), js_writes(REWRITE_JS, REWRITE_REPLY)])
    mine = ask(conv, EDIT, bench())
    assert existing["turn"] == mine["turn"] == "js" and existing["script"]["replaces_bench"] is True
    assert mine["script"]["replaces_bench"] is True and "companion" not in mine["script"]
    assert set(mine["script"]) == set(existing["script"]) and mine["disposition"] == existing["disposition"]
    assert mine["envelope"]["ops"] == existing["envelope"]["ops"] == []
