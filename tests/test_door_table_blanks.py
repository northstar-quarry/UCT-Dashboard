"""⭐⭐ (2026-12-21, set N capability-N042 x6, N134, N086) A TABLE THAT MOSTLY READS "n/a" IS SENT BACK ONCE.

A position-size table whose default stop was on the wrong side of price read n/a on every share count and passed the
self-check. `door_table_blanks` reads the run's own table and makes "mostly n/a" a finding for the turn's one repair; a
table with a gap or two among its numbers, a table of numbers, and a table of words are left alone.
"""
from api.services import door_self_verify as sv
from api.services import door_table_blanks as tb
from api.services import script_server_lane as ssl

BARS = [{"t": 20260102 + i, "o": 10 + i, "h": 11 + i, "l": 9 + i, "c": 10.5 + i, "v": 1000 + i} for i in range(20)]
#: a sizing table: the stop a setting, above the close by default (the long has no valid stop), below it when changed
SIZER = """indicator({ name: 'Sizer', pane: 'price',
  inputs: { off: { type: 'float', default: 2, label: 'Stop offset' } },
  outputs: { v: { type: 'value', label: 'Close' } },
  compute(bar) {
    if (bar.isLast) {
      const stop = bar.close + bar.input.off, rows = [['Risk', 'Shares', 'Value'], ['Entry', bar.close.toFixed(2), '']]
      for (const r of [0.125, 0.25, 0.5]) {
        const n = bar.size({ account: 100000, riskPct: r, stop })
        rows.push([r + '%', n === null ? 'n/a' : String(n), n === null ? 'n/a' : '$' + (n * bar.close).toFixed(0)])
      }
      bar.table('size', null, rows)
    }
    return { v: bar.close }
  } })"""


def _table(*rows):
    return [{"kind": "table", "id": "js:t", "cells": [{"row": r, "col": c, "props": {"text": t}}
                                                       for r, row in enumerate(rows) for c, t in enumerate(row)]}]


def _found(drawings):
    return tb.mostly_blank({"drawings": {"blank": tb.blanks(drawings)}})


def test_THE_CASE_a_sizing_table_that_reads_na_at_its_defaults_is_a_finding():
    run = ssl.run(SIZER, BARS)
    assert run["drawings"]["blank"] == {"table": "size", "values": 1, "blank": 6}
    record = sv.run_record(run["meta"], run["columns"], run["drawings"])
    found = tb.mostly_blank(record)
    assert [f.code for f in found] == ["table-blank"]
    assert "6 of the 7 values its table shows read n/a" in found[0].sentence
    note = sv.repair_note({}, found)
    assert "read n/a" in note and "choose the default that gives values here" in note


def test_CONTROL_the_same_table_with_a_stop_on_the_valid_side_is_not():
    run = ssl.run(SIZER, BARS, inputs={"off": -2})
    assert run["drawings"]["blank"]["blank"] == 0 and run["drawings"]["blank"]["values"] >= 7
    assert tb.mostly_blank(sv.run_record(run["meta"], run["columns"], run["drawings"])) == []


def test_CONTROL_a_gap_or_two_among_the_numbers_is_left_alone():
    assert _found(_table(["EPS", "2.10", "+12%"], ["Sales", "94.9B", "n/a"], ["Surprise", "n/a", "+3%"])) == []      # 2 blanks
    assert _found(_table(["Q1", "1.2", "3%"], ["Q2", "1.3", "4%"], ["Q3", "1.4", "5%"], ["Q4", "n/a", "n/a"],
                         ["Q5", "n/a", "6%"])) == []                                                                 # 3 of 10


def test_CONTROL_two_blanks_are_a_gap_even_in_a_small_table():
    assert _found(_table(["a", "n/a"], ["b", "n/a"], ["c", "1"], ["d", "2"])) == []            # half blank, but only two
    assert _found(_table(["a", "n/a"], ["b", "n/a"])) == []


def test_as_many_blanks_as_numbers_is_a_finding_whatever_the_blank_is_written_as():
    assert [f.code for f in _found(_table(["a", "N/A"], ["b", "-"], ["c", "\u2014"], ["d", "1.5"], ["e", "2"]))] == ["table-blank"]
    assert _found(_table(["a", "N/A"], ["b", "-"], ["c", "\u2014"], ["d", "1"], ["e", "2"], ["f", "3"], ["g", "4"])) == []


def test_CONTROL_labels_words_and_empty_cells_are_neither():
    # the first column is never read; "None found" and "" are words and padding, not a missing number
    assert tb.blanks(_table(["n/a", "Light", ""], ["-", "None found", ""])) == {"table": "js:t", "values": 0, "blank": 0}
    assert tb.blanks([]) is None and tb.blanks([{"kind": "label", "id": "x"}]) is None and tb.blanks(None) is None


def test_the_kill_switch_and_a_run_with_no_table_say_nothing(monkeypatch):
    mostly = _table(["a", "n/a"], ["b", "n/a"], ["c", "n/a"])
    assert _found(mostly)
    monkeypatch.setenv(tb.ENV, "off")
    assert _found(mostly) == []
    monkeypatch.delenv(tb.ENV)
    assert tb.mostly_blank(None) == [] and tb.mostly_blank({"drawings": None}) == [] and tb.mostly_blank({"drawings": {"count": 0}}) == []


# ── (2026-12-24, rig set n capability-N042) values REPLACED by one message row: the same finding ───────────────────────
#: the sizing table written the other way: with no valid stop its header stays and ONE row of text stands under it
REPLACER = SIZER.replace("""      for (const r of [0.125, 0.25, 0.5]) {
        const n = bar.size({ account: 100000, riskPct: r, stop })
        rows.push([r + '%', n === null ? 'n/a' : String(n), n === null ? 'n/a' : '$' + (n * bar.close).toFixed(0)])
      }""", """      if (stop >= bar.close) rows.push(['No valid stop at this setting', '', ''])
      else for (const r of [0.125, 0.25, 0.5]) {
        const n = bar.size({ account: 100000, riskPct: r, stop })
        rows.push([r + '%', String(n), '$' + (n * bar.close).toFixed(0)])
      }""").replace("['Risk', 'Shares', 'Value'], ['Entry', bar.close.toFixed(2), '']",
                    "['Entry', bar.close.toFixed(2), ''], ['Risk', 'Shares', 'Value']")


def _msg(drawings):
    return tb.replaced_values({"drawings": {"blank": tb.blanks(drawings), tb.REPLACED: tb.message_row(drawings)}})


def test_THE_CASE_a_message_row_in_place_of_the_values_is_a_finding_and_says_so():
    assert REPLACER != SIZER and "No valid stop" in REPLACER
    run = ssl.run(REPLACER, BARS)
    assert run["drawings"]["blank"]["blank"] == 0                            # no n/a anywhere: the old read is silent
    assert run["drawings"][tb.REPLACED]["text"] == "No valid stop at this setting"
    record = sv.run_record(run["meta"], run["columns"], run["drawings"])
    assert tb.mostly_blank(record) == []
    found = tb.replaced_values(record)
    assert [f.code for f in found] == ["table-blank"] and tb.whenever_fits(found)
    assert 'shows the row "No valid stop at this setting" in place of the values under Risk, Shares, Value' in found[0].sentence
    assert "shows one message row in place of its values" in sv.repair_note({}, found)
    assert tb.said_with("A sizing table.", record) == ('A sizing table. On this chart, at its default settings, its '
                                                       'table shows "No valid stop at this setting" in place of its values.')


def test_CONTROL_the_same_table_with_a_valid_stop_has_its_values():
    run = ssl.run(REPLACER, BARS, inputs={"off": -2})
    assert run["drawings"][tb.REPLACED] is None
    record = sv.run_record(run["meta"], run["columns"], run["drawings"])
    assert tb.replaced_values(record) == [] and tb.mostly_blank(record) == []
    assert tb.said_with("A sizing table.", record) == "A sizing table."


def test_CONTROL_a_note_under_real_values_a_section_title_and_a_bare_header_are_not_replaced():
    head = ["Metric", "Value", "Change"]
    assert tb.replaced(_table(head, ["EPS", "2.10", "+4%"], ["Data as of the last close", "", ""])[0]["cells"]) is None
    assert tb.replaced(_table(head, ["Valuation", "", ""], ["P/E", "25.1", "+1%"])[0]["cells"]) is None
    assert tb.replaced(_table(["Entry", "12.50", ""], head)[0]["cells"]) is None                   # nothing under it
    assert tb.replaced(_table(["Metric", "Value"], ["Not enough bars", ""])[0]["cells"]) is None   # one value column
    assert tb.replaced(_table(["Q1", "Q2", "Q3"], ["Not enough bars", "", ""])[0]["cells"]) is None  # a header with digits
    assert tb.replaced(_table(head, ["2025", "", ""])[0]["cells"]) is None                          # a number, not text
    assert _msg(_table(head, ["EPS", "2.10", "+4%"], ["Data as of the last close", "", ""])) == []


def test_one_table_is_one_finding_and_the_kill_switch_holds(monkeypatch):
    table = _table(["Entry", "12.50", "", ""], ["Risk", "$ at risk", "Shares", "Position"],
                   ["Stop is on the wrong side of price", "", "", ""])
    assert tb.message_row(table)["under"] == ["Risk", "$ at risk", "Shares", "Position"]
    assert [f.code for f in _msg(table)] == ["table-blank"]
    # a table that is also mostly n/a already makes the n/a finding: the message adds none
    na = _table(["Entry", "n/a", "n/a", "n/a"], ["Risk", "$ at risk", "Shares", "Position"], ["No stop", "", "", ""])
    assert [f.code for f in _found(na)] == ["table-blank"] and _msg(na) == []
    monkeypatch.setenv(tb.ENV, "off")
    assert _msg(table) == [] and tb.message_row(table) is not None


# ── in the turn: a table that mostly reads n/a rides the ONE self-check repair, and a table of numbers never does ──────
from types import SimpleNamespace  # noqa: E402

import pytest  # noqa: E402

from api.services.catalyst import cost_guard  # noqa: E402
from api.services import definition_concierge as dc  # noqa: E402
from api.services import script_js_conversation as sjs  # noqa: E402

BLANK = {"drawings": {"count": 1, "kinds": ["table"], "blank": {"table": "size", "values": 1, "blank": 6}}}
FULL = {"drawings": {"count": 1, "kinds": ["table"], "blank": {"table": "size", "values": 7, "blank": 0}}}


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
    monkeypatch.setattr(sv, "verify_js", lambda *a, **k: sv.Verdict(ran=True, record=seen["records"].pop(0)))
    return seen


def _turn(trace):
    return sjs.js_turn("Position size table for a long with the stop at the 21 EMA bar's low", user_id="u1",
                       chart={"sym": "AAPL", "tf": "D"}, cap_usd=3.0, calls=[], revision=0,
                       contract_id="uct.authoring.patch/1", trace=trace)


def _answer(source):
    return {"disposition": "script", "name": "Sizer", "source": source, "reply": "A table of share counts for the stop."}


def test_IN_THE_TURN_a_mostly_blank_table_gets_the_one_repair_and_is_told_what_it_read(model):
    fixed = SIZER.replace("default: 2,", "default: -2,")
    model["answers"] += [_answer(SIZER), _answer(fixed)]
    model["records"] += [BLANK, FULL]
    trace = {}
    out = _turn(trace)
    assert out["ok"] and out["script"]["source"] == fixed
    assert trace["js"]["verify_repaired"] == ["table-blank"]
    assert "6 of the 7 values its table shows read n/a" in " ".join(str(m["content"]) for m in model["messages"][1][-1:])


def test_IN_THE_TURN_CONTROL_a_table_of_numbers_is_never_sent_back(model):
    model["answers"] += [_answer(SIZER)]
    model["records"] += [FULL]
    trace = {}
    out = _turn(trace)
    assert out["ok"] and len(model["messages"]) == 1 and "verify_repaired" not in trace["js"]


# ── (2026-12-22, rig Tn-P5821-c1) THE FINDING IS NEVER LOST: repaired whenever a call fits, and said when it still ships ──
from api.services import definition_conversation as dconv  # noqa: E402

SENTENCE = "On this chart, at its default settings, 6 of the 7 values in its table read n/a."


def _clock(monkeypatch, spent):
    """The turn has run ``spent`` seconds of its ceiling."""
    monkeypatch.setattr(dconv, "turn_seconds_left", lambda: dconv.TURN_CEILING_S - spent)


def test_PAST_THE_HINT_BUDGET_a_mostly_blank_table_is_still_repaired_while_a_call_fits(model, monkeypatch):
    _clock(monkeypatch, 31.0)                      # the drive's first call took 30.6 s
    assert not dconv.soft_repair_fits("js_repair") and dconv.another_call_fits("js_repair")
    fixed = SIZER.replace("default: 2,", "default: -2,")
    model["answers"] += [_answer(SIZER), _answer(fixed)]
    model["records"] += [BLANK, FULL]
    trace = {}
    out = _turn(trace)
    assert out["script"]["source"] == fixed and len(model["messages"]) == 2
    assert trace["js"]["verify_repaired"] == ["table-blank"] and trace["js"]["verify_must_repair"] is True
    assert "read n/a" not in out["reply"]          # the repaired table has its values: nothing is said of blanks


def test_PAST_THE_HINT_BUDGET_CONTROL_a_table_of_numbers_starts_no_call(model, monkeypatch):
    _clock(monkeypatch, 31.0)
    model["answers"] += [_answer(SIZER)]
    model["records"] += [FULL]
    trace = {}
    out = _turn(trace)
    assert out["ok"] and len(model["messages"]) == 1 and "verify_repaired" not in trace["js"]
    assert "read n/a" not in out["reply"]


MESSAGE = {"drawings": {"count": 1, "kinds": ["table"], "blank": {"table": "size", "values": 1, "blank": 0},
                        tb.REPLACED: {"text": "No valid stop at this setting", "under": ["Risk", "Shares", "Value"],
                                      "table": "size"}}}


def test_IN_THE_TURN_a_message_row_in_place_of_the_values_gets_the_same_repair_past_the_hint_budget(model, monkeypatch):
    _clock(monkeypatch, 31.0)
    fixed = REPLACER.replace("default: 2,", "default: -2,")
    model["answers"] += [_answer(REPLACER), _answer(fixed)]
    model["records"] += [MESSAGE, FULL]
    trace = {}
    out = _turn(trace)
    assert out["script"]["source"] == fixed and len(model["messages"]) == 2
    assert trace["js"]["verify_repaired"] == ["table-blank"] and trace["js"]["table_replaced"] is True
    assert "No valid stop at this setting" in " ".join(str(m["content"]) for m in model["messages"][1][-1:])


def test_NO_ROOM_FOR_A_REPAIR_the_member_reads_it_in_one_plain_sentence(model, monkeypatch):
    _clock(monkeypatch, 72.0)
    assert not dconv.another_call_fits("js_repair")
    model["answers"] += [_answer(SIZER)]
    model["records"] += [BLANK]
    trace = {}
    out = _turn(trace)
    assert out["script"]["source"] == SIZER and len(model["messages"]) == 1 and "verify_repaired" not in trace["js"]
    assert out["reply"].count(SENTENCE) == 1 and out["envelope"]["reply"] == out["reply"]


def test_A_REPAIR_THAT_COMES_BACK_STILL_BLANK_is_said_too(model):
    again = SIZER.replace("'Sizer'", "'Sizer 2'")          # a second answer, as blank as the first
    model["answers"] += [_answer(SIZER), _answer(again)]
    model["records"] += [BLANK, BLANK]
    out = _turn({})
    assert out["script"]["source"] == again and out["reply"].count(SENTENCE) == 1


def test_said_with_says_it_once_and_only_of_a_mostly_blank_table(monkeypatch):
    assert tb.said_with("A table of sizes.", BLANK) == "A table of sizes. " + SENTENCE
    assert tb.said_with("A table of sizes. " + SENTENCE, BLANK) == "A table of sizes. " + SENTENCE
    for record in (FULL, None, {"drawings": None}, {"drawings": {"blank": {"table": "t", "values": 5, "blank": 2}}}):
        assert tb.said_with("A table of sizes.", record) == "A table of sizes."
    monkeypatch.setenv(tb.ENV, "off")
    assert tb.said_with("A table of sizes.", BLANK) == "A table of sizes."


def test_whenever_fits_names_only_this_finding_and_the_repair_is_told_to_keep_the_rest():
    blank = tb.mostly_blank(BLANK)
    assert tb.whenever_fits(blank) and not tb.whenever_fits([]) and not tb.whenever_fits(None)
    assert not tb.whenever_fits([sv.Finding("never-fires", "x", "it never fires")])
    assert "Keep every other read, setting and drawing exactly as written." in sv.repair_note({}, blank)


# ── THE RAIL: the check is asked of every build we serve as good, where it can run ──────────────────────────────────────
from api.services import house_gallery_builds as hgb  # noqa: E402

SERVED = hgb.load()


@pytest.mark.parametrize("gid", sorted(SERVED))
def test_RAIL_no_served_build_is_called_mostly_blank(gid):
    v = hgb.verdict_of(SERVED[gid], SERVED[gid]["chart"])
    if not v.ran:
        pytest.skip("self-verify cannot run here (no bars or no engine bundle)")
    assert tb.mostly_blank(v.record) == [] and tb.replaced_values(v.record) == []
