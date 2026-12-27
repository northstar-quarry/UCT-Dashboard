"""(2026-12-25, drive P6414x, set x challenge-X050) A SELF-CHECK REPAIR MAY NOT TAKE OUT WHAT THE DRAFT HAD.

`door_repair_keeps` runs the draft and its repair on the same bars and lists the table rows, outputs, kinds of drawing
and the alert the draft had and the repair does not; the turn then ships the draft. Positives and controls on our own
programs and tables, the turn itself, and the follow-up's gone row (`door_followup_kept`).
"""
from __future__ import annotations

from types import SimpleNamespace

import pytest

from api.services import definition_concierge as dc
from api.services import definition_conversation as dconv
from api.services.catalyst import cost_guard
from api.services import door_followup_kept as fk
from api.services import door_repair_keeps as rk
from api.services import door_self_verify as sv
from api.services import script_js_conversation as sjs
from api.services import script_server_lane as ssl

BARS = [{"t": 20260102 + i, "o": 10 + i, "h": 11 + i, "l": 9 + i, "c": 10.5 + i, "v": 1000 + i} for i in range(30)]

#: a dashboard whose rows are written in the program; {rows} is replaced by the rows a version draws
DASH = """indicator({ name: 'Frames', pane: 'price',
  outputs: { v: { type: 'value' }, avg: { type: 'line', label: 'Average' } },
  compute(bar) {
    if (bar.isLast) {
      const rows = [['Frame', 'Trend', 'Range']]
      for (const name of [ROWS]) rows.push([name, bar.close > 20 ? 'Up' : 'Down', (bar.high - bar.low).toFixed(2)])
      bar.table('t', null, rows)
    }
    return { v: bar.close, avg: bar.close - 1 }
  } })"""


def _dash(rows: str, *, avg: bool = True) -> str:
    src = DASH.replace("ROWS", rows)
    return src if avg else src.replace(", avg: { type: 'line', label: 'Average' }", "").replace(", avg: bar.close - 1", "")


def _run(source):
    return ssl.run(source, BARS, raw_drawings=True)


def _lost(draft, repaired, note=""):
    return rk.lost(_run(draft), _run(repaired), draft, note)


def _table(*rows):
    return [{"kind": "table", "id": "t", "cells": [{"row": r, "col": c, "props": {"text": t}}
                                                   for r, row in enumerate(rows) for c, t in enumerate(row)]}]


def _with_rows(*labels):
    return {"drawings": {"count": 1, "kinds": ["table"]}, "drawings_raw": _table(*[[x, "1"] for x in labels])}


# ── the case ─────────────────────────────────────────────────────────────────────────────────────────────────────────
def test_THE_CASE_a_repair_that_deletes_two_asked_rows_is_a_loss():
    draft = _dash("'15 min', 'Hourly', 'Daily', 'Weekly'")
    repaired = _dash("'Daily', 'Weekly'")
    assert _lost(draft, repaired) == [{"kind": "row", "label": "15 min"}, {"kind": "row", "label": "Hourly"}]


def test_CONTROL_a_repair_that_keeps_every_row_and_adds_one_is_no_loss():
    draft = _dash("'15 min', 'Hourly', 'Daily'")
    assert _lost(draft, _dash("'15 min', 'Hourly', 'Daily', 'Note: intraday rows need an intraday chart'")) == []
    assert _lost(draft, draft.replace("toFixed(2)", "toFixed(1)")) == []


@pytest.mark.parametrize("was, now", [
    (["Score 7/12"], ["Score 9/16"]),                   # the same row with another count
    (["Stop"], ["Stop (Today)"]),                       # the label with what it is read from
    (["2024-01-08", "1250"], ["2024-02-08"]),           # a date or a number is no name
    (["Stop is on the wrong side of price"], ["Shares capped by the account size"]),   # a note row
])
def test_CONTROL_a_row_that_is_the_same_row_or_no_row_is_never_lost(was, now):
    text = " ".join(f"'{x}'" for x in was)
    assert rk.lost(_with_rows(*was), _with_rows(*now), text) == []


def test_CONTROL_a_row_whose_label_the_draft_never_wrote_is_not_judged():
    # a label made by the program (a computed name) is not a row the member named
    assert rk.lost(_with_rows("Daily", "Ticker AAPL"), _with_rows("Daily"), "'Daily' 'Ticker ' + sym") == []
    assert rk.lost(_with_rows("Daily", "Hourly"), _with_rows("Daily"), "'Daily' 'Hourly'") == [
        {"kind": "row", "label": "Hourly"}]


def test_an_output_a_drawing_kind_and_the_alert_the_draft_had_are_losses():
    draft = _dash("'Daily'")
    assert _lost(draft, _dash("'Daily'", avg=False)) == [{"kind": "output", "key": "avg", "label": "Average"}]
    gone_table = draft.replace("bar.table('t', null, rows)", "")
    assert _lost(draft, gone_table) == [{"kind": "drawing", "label": "tables", "family": "table"}]
    was = {"alerts": {"3": "Crossed"}, "drawings": {}}
    assert rk.lost(was, {"alerts": {}, "drawings": {}}, "") == [{"kind": "alert", "label": "Alert"}]
    assert rk.lost(was, {"alerts": {"5": "Crossed"}, "drawings": {}}, "") == []


def test_CONTROL_a_hidden_output_one_that_shows_nothing_and_the_unlabelled_placeholder_are_never_parts():
    empty = _dash("'Daily'").replace("avg: bar.close - 1", "avg: null")
    assert _lost(empty, _dash("'Daily'", avg=False)) == []
    meta = {"outputs": {"avg": {"type": "line", "label": "Average", "hidden": True}}}
    assert rk.lost({"meta": meta, "columns": {"avg": [1.0, 2.0]}}, {"meta": {}, "columns": {}}, "") == []
    assert rk.lost({"meta": {"outputs": {"avg": {"type": "line", "label": "Average"}}}, "columns": {"avg": [1.0, 2.0]}},
                   {"meta": {}, "columns": {}}, "") == [{"kind": "output", "key": "avg", "label": "Average"}]
    # the bare `v` value of a table-only build, renamed by the repair
    assert _lost(_dash("'Daily'"), _dash("'Daily'").replace("v: { type: 'value' }", "c: { type: 'value' }")
                 .replace("{ v: bar.close,", "{ c: bar.close,")) == []


def test_a_part_the_repair_note_names_for_removal_is_exempt():
    draft, repaired = _dash("'Daily', 'Hourly'"), _dash("'Daily'", avg=False)
    note = "The `Average` line draws the page's own average again: remove it. Keep everything else."
    assert _lost(draft, repaired, note) == [{"kind": "row", "label": "Hourly"}]
    assert _lost(draft, repaired, "Leave out the Hourly row; remove the Average line.") == []
    assert _lost(draft, repaired, "The Average line is fine. Keep the Hourly row.") != []   # named, not to remove


def test_the_switch(monkeypatch):
    monkeypatch.setenv(rk.ENV, "off")
    assert _lost(_dash("'15 min', 'Daily'"), _dash("'Daily'")) == []
    assert rk.said_line([{"kind": "row", "label": "15 min"}]) is None


# ── running the two, and what is said ──────────────────────────────────────────────────────────────────────────────
def test_check_runs_both_on_the_bars_the_draft_was_checked_on(monkeypatch):
    monkeypatch.setattr(rk, "_bars", lambda v: BARS)
    v = sv.Verdict(ran=True, facts={"sym": "AAPL", "tf": "D"})
    draft, repaired = _dash("'15 min', 'Daily'"), _dash("'Daily'")
    assert rk.check(draft, repaired, v) == [{"kind": "row", "label": "15 min"}]
    assert rk.check(draft, draft, v) == []                                     # the same program
    assert rk.check(draft, repaired, sv.Verdict(ran=False)) == []               # no check, no comparison
    monkeypatch.setattr(rk, "_bars", lambda v: None)
    assert rk.check(draft, repaired, v) == []                                   # the bars cannot be had again


def test_said_line_and_when_the_draft_may_ship():
    assert rk.said_line([{"kind": "row", "label": "15 min"}, {"kind": "row", "label": "Hourly"}]) == (
        "This build leaves out the table row `15 min` and the table row `Hourly`.")
    assert rk.said_line([{"kind": "alert", "label": "Alert"}]) == "This build leaves out the alert."
    assert rk.said_line([]) is None
    assert rk.draft_ships([sv.Finding("table-blank", "t", "x")])
    assert not rk.draft_ships([sv.Finding("runtime-error", "", "x")]) and not rk.draft_ships([sv.Finding("never-fires", "s", "x")])


def test_last_note_is_the_repair_the_last_call_answered():
    msgs = sjs._with_repair([{"role": "user", "content": "build it"}], "toolu_1", {"source": "x"}, "[js:verify] Fix it.")
    assert rk.last_note(msgs).startswith("[js:verify] Fix it.")
    assert rk.last_note([{"role": "user", "content": "build it"}]) == "build it" and rk.last_note(None) == ""


# ── in the turn ──────────────────────────────────────────────────────────────────────────────────────────────────────
BLANK = {"drawings": {"count": 1, "kinds": ["table"], "blank": {"table": "t", "values": 1, "blank": 6}}}
FULL = {"drawings": {"count": 1, "kinds": ["table"], "blank": {"table": "t", "values": 4, "blank": 0}}}


@pytest.fixture
def model(monkeypatch):
    seen = {"messages": [], "answers": [], "records": []}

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
    monkeypatch.setattr(sv, "verify_js", lambda *a, **k: sv.Verdict(ran=True, record=seen["records"].pop(0),
                                                                    facts={"sym": "AAPL", "tf": "D"}))
    monkeypatch.setattr(rk, "_bars", lambda v: BARS)
    return seen


def _turn(trace):
    return sjs.js_turn("A table with rows for 15 min, hourly and daily", user_id="u1", chart={"sym": "AAPL", "tf": "D"},
                       cap_usd=3.0, calls=[], revision=0, contract_id="uct.authoring.patch/1", trace=trace)


def _answer(source):
    return {"disposition": "script", "name": "Frames", "source": source, "reply": "A table of frames."}


def test_IN_THE_TURN_a_repair_that_took_out_rows_is_not_shipped_the_draft_is(model):
    draft, repaired = _dash("'15 min', 'Hourly', 'Daily'"), _dash("'Daily'")
    model["answers"] += [_answer(draft), _answer(repaired)]
    model["records"] += [BLANK, FULL]
    trace = {}
    out = _turn(trace)
    assert trace["js"]["verify_repaired"] == ["table-blank"]
    assert out["script"]["source"] == draft and trace["js"][rk.KEPT_DRAFT] is True
    assert trace["js"][rk.TRACE] == ["row:15 min", "row:Hourly"]
    assert "js:repair_kept_draft" in (dconv.routes_of(trace) or "")


def test_IN_THE_TURN_CONTROL_a_repair_that_keeps_the_rows_ships(model):
    draft = _dash("'15 min', 'Hourly', 'Daily'")
    repaired = draft.replace("toFixed(2)", "toFixed(1)")
    model["answers"] += [_answer(draft), _answer(repaired)]
    model["records"] += [BLANK, FULL]
    trace = {}
    out = _turn(trace)
    assert out["script"]["source"] == repaired and rk.KEPT_DRAFT not in trace["js"] and rk.TRACE not in trace["js"]


def test_IN_THE_TURN_a_draft_that_shows_nothing_is_no_answer_the_repair_ships_and_says_the_loss(model):
    draft, repaired = _dash("'15 min', 'Hourly', 'Daily'"), _dash("'Daily'")
    model["answers"] += [_answer(draft), _answer(repaired)]
    model["records"] += [BLANK, FULL]
    trace = {}
    shown = sv.Verdict(ran=True, record=FULL, facts={"sym": "AAPL", "tf": "D"},
                       findings=[sv.Finding("drawings-none", "", "it draws nothing")])
    real = sv.verify_js
    calls = {"n": 0}

    def verify(*a, **k):
        calls["n"] += 1
        return shown if calls["n"] == 1 else real(*a, **k)
    sv.verify_js = verify
    try:
        out = _turn(trace)
    finally:
        sv.verify_js = real
    assert out["script"]["source"] == repaired and trace["js"][rk.LOSS_SAID] is True
    assert "This build leaves out the table row `15 min` and the table row `Hourly`." in out["reply"]


def test_IN_THE_TURN_the_switch_ships_the_repair_as_before(model, monkeypatch):
    monkeypatch.setenv(rk.ENV, "off")
    draft, repaired = _dash("'15 min', 'Hourly', 'Daily'"), _dash("'Daily'")
    model["answers"] += [_answer(draft), _answer(repaired)]
    model["records"] += [BLANK, FULL]
    trace = {}
    assert _turn(trace)["script"]["source"] == repaired and rk.KEPT_DRAFT not in trace["js"]


# ── the follow-up's gone row (`door_followup_kept`, behind DOOR_FOLLOWUP_GONE_ROW, off unless set) ─────────────────
@pytest.fixture
def gone_row_on(monkeypatch):
    monkeypatch.setenv(fk.GONE_ROW_ENV, "on")


def test_FOLLOWUP_a_row_the_previous_turn_drew_and_this_one_does_not_is_gone(gone_row_on):
    old, new = _run(_dash("'15 min', 'Hourly', 'Daily'")), _run(_dash("'Daily', 'Score'"))
    gone = [c for c in fk.kept_changes(new, old, len(BARS)) if c["kind"] == "row"]
    assert gone == [{"key": "__row", "label": "15 min", "kind": "row", "status": "gone"},
                    {"key": "__row", "label": "Hourly", "kind": "row", "status": "gone"}]
    found = fk.unasked(gone, "add a score row")
    assert fk.said_line({fk.FACT: found}) == ("This change also took out the table row `15 min` and the table row "
                                              "`Hourly`, which your message did not ask to change.")
    assert "the table row `15 min` is no longer drawn" in fk.repair_note(found)


def test_FOLLOWUP_CONTROL_rows_kept_or_counted_again_are_not_gone(gone_row_on):
    old = _run(_dash("'15 min', 'Daily'"))
    assert [c for c in fk.kept_changes(_run(_dash("'15 min', 'Daily', 'Score'")), old, len(BARS)) if c["kind"] == "row"] == []
    assert fk.gone_rows(_with_rows("Score 3/8", "Daily"), _with_rows("Score 5/10", "Daily")) == []
    assert fk.gone_rows({"drawings": {"tables": [[["RSI", "55"], ["Trend", "Up"]]]}},
                        {"drawings": {"tables": [[["RSI", "56"]]]}}) == ["trend"]     # the two-column read, no raw drawings
    assert fk.gone_rows(_with_rows("Daily"), {"drawings": {}}) == []               # no table now: the drawing is gone


def test_FOLLOWUP_SWITCH_the_gone_row_branch_is_off_unless_set(monkeypatch):
    old, new = _run(_dash("'15 min', 'Hourly', 'Daily'")), _run(_dash("'Daily', 'Score'"))
    for unset in (None, "", "off", "0"):
        if unset is None:
            monkeypatch.delenv(fk.GONE_ROW_ENV, raising=False)
        else:
            monkeypatch.setenv(fk.GONE_ROW_ENV, unset)
        assert not fk.gone_row_on()
        assert [c for c in fk.kept_changes(new, old, len(BARS)) if c["kind"] == "row"] == []   # nothing for a repair note
    monkeypatch.setenv(fk.GONE_ROW_ENV, "on")
    assert fk.gone_row_on()
    assert [c["label"] for c in fk.kept_changes(new, old, len(BARS)) if c["kind"] == "row"] == ["15 min", "Hourly"]


def test_FOLLOWUP_SWITCH_the_followup_runs_keep_the_drawings_only_when_on(monkeypatch):
    from api.services import door_selfcheck_followup as sf
    src = _dash("'15 min', 'Daily'")
    monkeypatch.setattr(sv, "js_supply", lambda *a, **k: (lambda rows: {}))
    monkeypatch.delenv(fk.GONE_ROW_ENV, raising=False)
    assert "drawings_raw" not in sf._run(src, BARS, "AAPL", "D")
    monkeypatch.setenv(fk.GONE_ROW_ENV, "on")
    assert "15 min" in rk.row_labels(sf._run(src, BARS, "AAPL", "D")["drawings_raw"])
