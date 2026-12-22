"""⭐⭐ (2026-12-22, rig measurement of master afe6e4a8: pictures set, 6 of 15 FAIL "the build does not match the member's
picture") MORE OF A PICTURE IS HELD AGAINST THE BUILD'S OWN RUN (`door_picture_facts`).

The shapes below are this file's own, written after what that run's captures showed: one marker in a picture against
four or five on the same bars (inside `picture_reads`' tolerance, so unsaid); four boxes starting in a picture against
one; candles painted in a picture and none in the build; a channel running past a picture's left edge against an
assumed 100 bars; and an equity line, carried from the run's first bar, held against a number the picture prints.
Positives and controls for each, the older answer shape, the switch, and the turn's call count."""
from __future__ import annotations

from types import SimpleNamespace

import pytest

from api.services import door_finding_words as words
from api.services import door_picture_facts as facts
from api.services import door_self_verify as dsv
from api.services import picture_reads as pr
from api.services import script_server_lane as ssl

CHART = {"sym": "AAPL", "tf": "D"}
#: 200 closes ending 338.65 (the picture's newest candle); no other bar closes there
CLOSES = [300.0 + 0.19 * i for i in range(199)] + [338.65]
MARKS = [{"key": "spike", "type": "marker", "label": "Volume spike"}]
VALUE_ONLY = [{"key": "mid", "type": "value", "label": "Midline"}]
CHANNEL = ("indicator({ name: 'Channel', pane: 'price',\n"
           "  inputs: { len: { type: 'int', default: 100, min: 10, label: 'Channel length' },\n"
           "            dev: { type: 'float', default: 2.5, label: 'Width' } },\n"
           "  outputs: { mid: { type: 'value', label: 'Midline' } },\n"
           "  compute(bar) { const n = bar.input.len; if (!bar.isLast) return { mid: null }\n"
           "    bar.line('up', bar.index - n + 1, bar.high, bar.index, bar.high, {}); return { mid: bar.close } } })")
EQUITY = ("indicator({ name: 'Cross test', pane: 'own', inputs: {},\n"
          "  outputs: { f: { type: 'line', label: 'Fast' }, eq: { type: 'line', label: 'Equity' } },\n"
          "  compute(bar) { const st = bar.state, i = bar.input\n"
          "    if (st.eq == null) st.eq = 100\n"
          "    const f = bar.ta.ema('close', 10)\n"
          "    const pc = bar.past('close', 1); if (pc) st.eq *= bar.close / pc\n"
          "    return { f, eq: st.eq } } })")
EQUITY_OUTS = [{"key": "f", "type": "line", "label": "Fast"}, {"key": "eq", "type": "line", "label": "Equity"}]


def answer(said=None, *, markers=None, values=None, symbol="AAPL", last_close=338.65, bars=160):
    reads = {"symbol": symbol, "last_close": last_close, "bars": bars}
    if markers is not None:
        reads["markers"] = [{"output": k, "count": n} for k, n in markers.items()]
    if values is not None:
        reads["values"] = [{"output": k, "value": v} for k, v in values.items()]
    out = {"disposition": "script", pr.KEY: reads}
    if said is not None:
        out[facts.KEY] = said
    return out


def verdict(*, recent=None, placed=None, last_values=None, bars=1500, ran=True):
    outputs = {}
    if recent is not None:
        outputs["spike"] = {"type": "marker", "label": "Volume spike", "fired": len(recent), "recent": list(recent)}
    for row in last_values or []:
        outputs[row["key"]] = {"type": "line", "label": row["label"]}
    return SimpleNamespace(
        ran=ran, record={"outputs": outputs, "drawings": {"count": 1, "placed": placed} if placed else None},
        facts={"sym": "AAPL", "tf": "D", "bars": bars,
               "last_values": [{"label": r["label"], "value": r["value"]} for r in last_values or []]})


def spots(box=(), strips=0, reach=None, cut=()):
    return {"box": list(box), "strips": strips, "reach": reach, "cut": list(cut)}


def kinds(found):
    return [(d["kind"], d["key"]) for d in found]


def diffs(ans, v, source="indicator({})", outputs=MARKS, chart=CHART, message=None):
    return facts.differences(ans, source, outputs, v, chart, CLOSES, message=message)


# --------------------------------------------------------------------------------------------- a count on the same bars
@pytest.mark.parametrize("picture, fewest, most, way", [
    (1, 4, 5, "more"), (0, 3, 3, "more"), (2, 6, 7, "more"), (4, 1, 1, "fewer"), (6, 2, 3, "fewer"),
    (2, 4, 5, None), (3, 1, 1, None), (3, 5, 6, None), (1, 1, 4, None), (4, 4, 4, None), (5, 2, 3, None)])
def test_THE_TOLERANCE_a_wide_gap_is_twice_over_and_three_apart(picture, fewest, most, way):
    assert facts.wide_gap(picture, fewest, most) == way


def test_THE_FINDING_one_marker_in_the_picture_and_four_on_the_same_bars():
    ans, v = answer(markers={"spike": 1}), verdict(recent=[26, 93, 117, 118, 156, 300])
    assert pr.differences(ans, MARKS, v, CHART, CLOSES) == []          # what was live: a 9% draw, so nothing was said
    found = diffs(ans, v)
    assert kinds(found) == [("count", "spike")] and found[0]["picture"] == 1 and found[0]["build"] == 4
    assert "marks 4 times" in facts.findings(found)[0].sentence
    assert "marks 4 times on the bars your picture shows, where your picture shows it once" in facts.disclosure(found)


def test_CONTROL_a_marker_count_inside_the_tolerance_says_nothing():
    assert diffs(answer(markers={"spike": 2}), verdict(recent=[26, 93, 117, 118, 300])) == []
    assert diffs(answer(markers={"spike": 3}), verdict(recent=[26, 300])) == []


def test_CONTROL_a_count_picture_reads_already_found_is_found_once():
    found = diffs(answer(markers={"spike": 1}), verdict(recent=[3, 17, 40, 66, 90, 118]))
    assert kinds(found) == [("count", "spike")]


def test_CONTROL_another_symbol_is_never_counted_against():
    assert diffs(answer(markers={"spike": 1}, symbol="MSFT"), verdict(recent=[26, 93, 117, 118, 156])) == []
    assert diffs(answer({"boxes": 4}, symbol="MSFT"), verdict(placed=spots(box=[111]))) == []


# --------------------------------------------------------------------------------------------------------- the boxes
def test_THE_FINDING_four_boxes_start_in_the_picture_and_one_in_the_build():
    found = diffs(answer({"boxes": 4}), verdict(placed=spots(box=[111, 420, 900])))
    assert found == [{"kind": "boxes", "key": "boxes", "picture": 4, "build": 1, "way": "fewer", "bars": 160, "sym": "AAPL"}]
    assert "starts 1 box" in facts.findings(found)[0].sentence and "shows 4 boxes" in facts.findings(found)[0].sentence
    assert facts.findings(found)[0].detail == facts.ASSUMED_DETAIL
    assert "Your picture shows 4 boxes starting on these bars, and this draws 1 box there." in facts.disclosure(found)


def test_THE_FINDING_two_boxes_in_the_picture_and_a_dozen_in_the_build():
    found = diffs(answer({"boxes": 2}), verdict(placed=spots(box=list(range(5, 120, 10)))))
    assert kinds(found) == [("boxes", "boxes")] and found[0]["way"] == "more"


@pytest.mark.parametrize("said, placed", [
    ({"boxes": 4}, spots(box=[10, 50, 90, 111])),              # the same count
    ({"boxes": 3}, spots(box=[111])),                           # two apart: a count cannot tell
    ({"boxes": 4}, spots(box=[111], strips=99)),                # a shading built of slices is not a count of zones
    ({"boxes": 4}, spots(box=[111], cut=["box"])),              # older boxes the run no longer holds
    ({"boxes": 25}, spots(box=[111])),                          # past what a picture's count is taken for
    ({"boxes": True}, spots(box=[111])),                        # malformed
    ({}, spots(box=[111])),                                     # not said
])
def test_CONTROL_boxes_that_agree_or_cannot_be_counted_say_nothing(said, placed):
    assert diffs(answer(said), verdict(placed=placed)) == []


def test_CONTROL_boxes_are_counted_from_where_the_picture_ends_and_only_on_a_run():
    closes = CLOSES + [340.0, 341.0, 342.0]                     # the picture's newest candle is three bars back
    v = verdict(placed=spots(box=[0, 1, 2, 114]))
    assert kinds(facts.differences(answer({"boxes": 4}), "indicator({})", MARKS, v, CHART, closes)) == [("boxes", "boxes")]
    assert diffs(answer({"boxes": 4}), verdict(placed=spots(box=[111]), ran=False)) == []
    assert diffs(answer({"boxes": 4}, bars=None), verdict(placed=spots(box=[111]))) == []


# ------------------------------------------------------------------------------------------------- the candle colours
def test_THE_FINDING_candles_painted_in_the_picture_and_none_in_the_build():
    outs = [{"key": "z", "type": "histogram", "label": "Z-score"}]
    found = diffs(answer({"candles_coloured": True}), verdict(), outputs=outs)
    assert found == [{"kind": "candles", "key": "candles"}]
    finding = facts.findings(found)[0]
    assert finding.code == "picture-differs" and "colours no candle" in finding.sentence and "barcolor" in finding.detail
    assert "Your picture also colours some of the price candles" in facts.disclosure(found)
    # it is about the picture alone: another symbol's picture still shows painted candles
    assert kinds(diffs(answer({"candles_coloured": True}, symbol="MSFT"), verdict(), outputs=outs)) == [("candles", "candles")]


@pytest.mark.parametrize("said, outs", [
    ({"candles_coloured": True}, [{"key": "hot", "type": "barcolor", "label": "Stretched"}]),   # the build paints them
    ({"candles_coloured": False}, [{"key": "z", "type": "histogram", "label": "Z-score"}]),
    ({"candles_coloured": "yes"}, [{"key": "z", "type": "histogram", "label": "Z-score"}]),      # malformed
    ({"boxes": 0}, [{"key": "z", "type": "histogram", "label": "Z-score"}]),                     # not said
])
def test_CONTROL_candles_the_build_paints_or_the_picture_does_not_say_nothing(said, outs):
    assert diffs(answer(said), verdict(), outputs=outs) == []


def test_CONTROL_candle_colours_the_reply_already_speaks_of_are_not_said_again():
    found = [{"kind": "candles", "key": "candles"}]
    assert facts.disclosure(found, "Not included: the orange candle highlights on the price chart.") == ""
    assert facts.disclosure(found, "A histogram in its own pane.") != ""


# ---------------------------------------------------------------------------------------------- the line's length
def test_THE_FINDING_a_channel_past_the_pictures_left_edge_and_an_assumed_100_bars():
    found = diffs(answer({"lines_past_left": True}), verdict(placed=spots(strips=99, reach=99)), CHANNEL, VALUE_ONLY)
    assert found == [{"kind": "span", "key": "len", "label": "Channel length", "default": 100, "build": 99, "bars": 160}]
    assert "`Channel length`, 100" in facts.findings(found)[0].sentence and facts.findings(found)[0].detail == facts.SPAN_DETAIL
    assert "`Channel length` (100) is my assumption" in facts.disclosure(found)
    # about the picture alone: it holds on a picture of another symbol
    other = diffs(answer({"lines_past_left": True}, symbol="MSFT"), verdict(placed=spots(reach=99)), CHANNEL, VALUE_ONLY)
    assert kinds(other) == [("span", "len")]


@pytest.mark.parametrize("said, bars, reach, outs, message", [
    ({"lines_past_left": False}, 160, 99, VALUE_ONLY, None),
    ({}, 160, 99, VALUE_ONLY, None),
    ({"lines_past_left": True}, 100, 99, VALUE_ONLY, None),                      # the picture shows fewer candles than that
    ({"lines_past_left": True}, 160, 57, VALUE_ONLY, None),                      # no setting is that long: an anchor
    ({"lines_past_left": True}, 160, facts.NO_START, VALUE_ONLY, None),          # carried on to the left already
    ({"lines_past_left": True}, 160, None, VALUE_ONLY, None),                    # the build draws no line
    ({"lines_past_left": True}, 160, 99, [{"key": "ma", "type": "line", "label": "Average"}], None),   # a plotted line
    ({"lines_past_left": True}, 160, 99, VALUE_ONLY, "this channel, 100 bars long"),                   # the member's own number
])
def test_CONTROL_a_length_that_fits_or_is_not_an_assumed_setting_says_nothing(said, bars, reach, outs, message):
    v = verdict(placed=spots(reach=reach) if reach is not None else spots(box=[5]))
    assert diffs(answer(said, bars=bars), v, CHANNEL, outs, message=message) == []


def test_CONTROL_a_line_from_a_remembered_bar_is_an_anchor_never_an_assumed_length():
    anchored = CHANNEL.replace("bar.index - n + 1", "bar.state.from")
    assert diffs(answer({"lines_past_left": True}), verdict(placed=spots(reach=99)), anchored, VALUE_ONLY) == []


def test_CONTROL_a_fact_that_cannot_be_read_leaves_what_picture_reads_found():
    ans = answer({"boxes": 4}, markers={"spike": 1})
    v = verdict(recent=[3, 17, 40, 66, 90, 118], placed={"box": [111], "strips": "many", "reach": None, "cut": []})
    assert kinds(diffs(ans, v)) == [("count", "spike")]


def test_the_whole_number_settings_are_read_off_the_inputs_only():
    assert facts._whole_settings(CHANNEL) == [{"key": "len", "label": "Channel length", "default": 100}]
    assert facts._whole_settings("indicator({ outputs: { a: { type: 'line', default: 5 } } })") == []


# ------------------------------------------------------------------------- a value carried from the run's first bar
def test_a_value_kept_in_state_is_carried_from_the_start_and_a_plain_one_is_not():
    assert facts.carried_from_start(EQUITY, "eq") is True
    assert facts.carried_from_start(EQUITY, "f") is False
    named = EQUITY.replace("return { f, eq: st.eq }", "const eq = bar.state.eq; return { f, eq }")
    assert facts.carried_from_start(named, "eq") is True and facts.carried_from_start(named, "f") is False
    assert facts.carried_from_start(None, "eq") is False and facts.carried_from_start(EQUITY, "") is False


def test_THE_FIX_an_equity_line_is_not_held_against_the_pictures_number_on_a_shorter_run():
    ans = answer(values={"f": "347.38", "eq": "67284.42"})
    v = verdict(last_values=[{"key": "f", "label": "Fast", "value": 340.1}, {"key": "eq", "label": "Equity", "value": 122.876}])
    assert kinds(pr.differences(ans, EQUITY_OUTS, v, CHART, CLOSES)) == [("value", "f"), ("value", "eq")]   # what was live
    found = diffs(ans, v, EQUITY, EQUITY_OUTS)
    assert kinds(found) == [("value", "f")] and "Equity" not in facts.disclosure(found)


def test_CONTROL_on_a_run_of_the_whole_history_the_equity_line_is_compared():
    ans = answer(values={"eq": "67284.42"})
    v = verdict(last_values=[{"key": "eq", "label": "Equity", "value": 122.876}], bars=900)   # under the daily cap: all of it
    assert kinds(diffs(ans, v, EQUITY, EQUITY_OUTS)) == [("value", "eq")]


# ---------------------------------------------------------------------------------------- what the run keeps for it
DRAWN = [{"kind": "box", "props": {"left": 388, "right": 499, "top": 2, "bottom": 1}},
         {"kind": "box", "props": {"left": 400, "right": 401, "top": 2, "bottom": 1}},
         {"kind": "line", "props": {"x1": 400, "y1": 1, "x2": 499, "y2": 2}},
         {"kind": "line", "props": {"x1": 450, "y1": 1, "x2": 499, "y2": 2}},
         {"kind": "label", "props": {"x": 480, "y": 1, "text": "hi"}},
         {"kind": "table", "cells": []}, "junk"]


def test_the_run_keeps_where_its_boxes_and_lines_start():
    assert facts.placed(DRAWN, 500) == {"box": [111], "strips": 1, "reach": 99, "cut": []}
    assert facts.placed(DRAWN, 500, {"box": 3, "label": 0})["cut"] == ["box"]
    left = DRAWN + [{"kind": "line", "props": {"x1": 490, "x2": 499, "extend": "left"}}]
    assert facts.placed(left, 500)["reach"] == facts.NO_START
    many = [{"kind": "box", "props": {"left": i, "right": i + 5}} for i in range(300)]
    kept = facts.placed(many, 400)
    assert len(kept["box"]) == facts.PLACED_MAX and kept["box"][0] == 100 and kept["cut"] == ["box"]
    assert facts.placed([{"kind": "table", "cells": []}], 500) is None and facts.placed(None, 500) is None
    assert facts.placed(DRAWN, 0) is None


def test_the_record_carries_it_from_the_sandbox_to_the_compare():
    assert ssl._placed(DRAWN, 500, {}) == {"placed": {"box": [111], "strips": 1, "reach": 99, "cut": []}}
    assert ssl._placed([], 500, {}) == {}
    record = dsv.run_record({"outputs": {}}, {}, {"count": 5, "kinds": ["box"], **ssl._placed(DRAWN, 500, {})})
    assert record["drawings"]["placed"]["box"] == [111]


@pytest.mark.skipif(not ssl.available(), reason="needs the script sandbox")
def test_a_real_run_reports_where_its_line_starts():
    bars = [{"t": 20260101 + i, "o": 10.0, "h": 11.0, "l": 9.0, "c": 10.0 + (i % 7) * 0.1, "v": 1000} for i in range(150)]
    run = ssl.run(CHANNEL, bars)
    assert run["drawings"]["placed"]["reach"] == 99 and run["drawings"]["placed"]["box"] == []


# ------------------------------------------------------------------------------ the older answer shape, and the switch
OLD_SHAPES = [
    (answer(markers={"spike": 1}), verdict(recent=[3, 17, 40, 66, 90, 118]), MARKS),
    (answer(markers={"spike": 1}), verdict(recent=[66]), MARKS),
    (answer(values={"f": "347.38"}), verdict(last_values=[{"key": "f", "label": "Fast", "value": 340.1}]), EQUITY_OUTS),
    (answer(), verdict(placed=spots(box=[111], reach=99)), VALUE_ONLY),
    ({"disposition": "script"}, verdict(placed=spots(box=[111], reach=99)), VALUE_ONLY),
]


@pytest.mark.parametrize("ans, v, outs", OLD_SHAPES)
def test_CONTROL_an_answer_with_no_facts_compares_exactly_as_picture_reads_does(ans, v, outs):
    assert facts.facts_of(ans) is None
    was = pr.differences(ans, outs, v, CHART, CLOSES)
    assert facts.differences(ans, CHANNEL, outs, v, CHART, CLOSES) == was
    base = [d for d in was]
    assert [(f.code, f.key, f.sentence, f.detail) for f in facts.findings(base)] == [
        (f.code, f.key, f.sentence, f.detail) for f in pr.findings(base)]
    assert facts.disclosure(base, "anything") == pr.disclosure(base)


def test_a_repaired_answer_that_left_the_facts_out_carries_the_first_ones():
    first = answer({"candles_coloured": True}, markers={"spike": 1})
    held = facts.carried(first, None)
    again = {"disposition": "script"}
    facts.carried(again, held)
    assert again[facts.KEY] == {"candles_coloured": True} and again[pr.KEY] == first[pr.KEY]
    own = answer({"boxes": 2})
    assert facts.carried(own, held)[facts.KEY] == {"boxes": 2} and own[facts.KEY] == {"boxes": 2}


def test_THE_SWITCH_off_is_picture_reads_alone(monkeypatch):
    ans = answer({"candles_coloured": True, "boxes": 4, "lines_past_left": True}, markers={"spike": 1},
                 values={"eq": "67284.42"})
    v = verdict(recent=[26, 93, 117, 118, 156], placed=spots(box=[111], reach=99),
                last_values=[{"key": "eq", "label": "Equity", "value": 122.876}])
    outs = MARKS + EQUITY_OUTS
    assert len(facts.differences(ans, EQUITY, outs, v, CHART, CLOSES)) >= 2       # on: it finds them
    monkeypatch.setenv(facts.ENV, "off")
    assert facts.on() is False and facts.tool_field() == {}
    assert facts.differences(ans, EQUITY, outs, v, CHART, CLOSES) == pr.differences(ans, outs, v, CHART, CLOSES)
    assert facts.ask_note({"data": "x"}) == pr.ASK_NOTE and facts.placed(DRAWN, 500) is None and ssl._placed(DRAWN, 500, {}) == {}
    again = {"disposition": "script"}
    facts.carried(again, {pr.KEY: ans[pr.KEY], facts.KEY: ans[facts.KEY]})
    assert facts.KEY not in again and again[pr.KEY] == ans[pr.KEY]


def test_CONTROL_with_picture_reads_off_nothing_here_is_on(monkeypatch):
    monkeypatch.setenv(pr.ENV, "off")
    assert facts.on() is False and facts.ask_note({"data": "x"}) == ""
    assert diffs(answer({"candles_coloured": True}), verdict(), outputs=[]) == []


# ----------------------------------------------------------------------------------------------- what a member reads
def test_what_a_member_reads_is_plain():
    found = [{"kind": "boxes", "key": "boxes", "picture": 4, "build": 1, "way": "fewer", "bars": 160, "sym": "AAPL"},
             {"kind": "span", "key": "len", "label": "Channel length", "default": 100, "build": 99, "bars": 160},
             {"kind": "candles", "key": "candles"}]
    for one in found:
        said = facts.disclosure([one])
        assert said and dsv.member_safe(said) and not words.machine_words(said) and not words.reads_as_code(said), said
    assert facts.disclosure(found).count("Your picture") == 2          # at most two of these in one reply
    assert facts.disclosure([]) == "" and facts.findings([]) == []


# ------------------------------------------------------------------------------------------------------ the turn
from api.services import script_js_conversation as sjs  # noqa: E402
from tests.test_g1_picture_turn import PICTURE, vision_on  # noqa: E402,F401 -- fixture by name
from tests.test_p2_truth_server import _B, conv, empty_view, model  # noqa: E402,F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: E402,F401 -- fixture by name
from tests.test_script_conversation import lane  # noqa: E402,F401 -- fixture by name

PANE = ("indicator({ name: 'Stretch', pane: 'own', inputs: { len: { type: 'int', default: 50, label: 'Lookback' } },\n"
        "  outputs: { z: { type: 'histogram', label: 'Stretch', color: '#787b86' } },\n"
        "  compute(bar) { const m = bar.ta.sma('close', bar.input.len); return { z: m === null ? null : bar.close - m } } })")
PAINTED = PANE.replace("outputs: { z:", "outputs: { hot: { type: 'barcolor', label: 'Stretched', color: '#ff9800' }, z:").replace(
    "return { z:", "return { hot: m !== null && bar.close > m * 1.1, z:")
READS = {"symbol": "AAPL", "last_close": 338.65, "bars": 160}
SAID = {"candles_coloured": True}
PANE_REPLY = "A grey histogram in its own pane shows how far the close sits from its 50-bar average; the 50 is assumed."
PAINTED_REPLY = PANE_REPLY + " Candles stretched 10% above it are painted orange."


def js_answer(source, reply, said=SAID, reads=READS):
    ans = {"disposition": "script", "name": "Stretch", "source": source, "reply": reply, "not_built": []}
    if reads is not None:
        ans[pr.KEY] = reads
    if said is not None:
        ans[facts.KEY] = said
    return _B(content=[_B(type="tool_use", id="tu_js", name=sjs.TOOL_NAME, input=ans)], stop_reason="tool_use",
              usage=_B(input_tokens=900, output_tokens=400))


@pytest.fixture
def run_on_the_chart(monkeypatch):
    """The self-check's run, scripted: either program runs clean on a chart ending 338.65."""
    def verify_js(source, message, chart, **kw):
        v = dsv.Verdict(ran=True)
        outs = {"z": {"type": "histogram", "label": "Stretch"}}
        if source == PAINTED:
            outs["hot"] = {"type": "barcolor", "label": "Stretched", "fired": 9, "recent": [3, 9, 30]}
        v.record = {"outputs": outs, "drawings": None}
        v.facts = {"sym": "AAPL", "tf": "D", "bars": 1500, "from": "2020-12-01", "to": "2026-12-11", "events": [], "lines": 1,
                   "lookahead_checked": False}
        return v
    monkeypatch.setattr(dsv, "verify_js", verify_js)
    monkeypatch.setattr(dsv, "read_bars", lambda sym, tf: [{"o": c, "h": c, "l": c, "c": c} for c in CLOSES])
    monkeypatch.setenv("DOOR_SPEC", "off")


def picture_turn(conv, words_="Recreate this indicator"):
    return conv.converse(words_, user_id="u1", view=empty_view(0), chart=CHART, admin=True,
                         accepts=["note.by", "offer", "script", "js"], image=PICTURE)


def test_the_tool_carries_the_field_and_a_picture_turn_is_asked_for_it(monkeypatch):
    props = sjs.TOOL["input_schema"]["properties"]
    assert props[facts.KEY] is facts.FIELD and props[pr.KEY] is pr.FIELD and facts.KEY not in sjs.TOOL["input_schema"]["required"]
    assert facts.tool_field() == {facts.KEY: facts.FIELD}
    text = sjs._messages("Recreate this indicator", CHART, None, picture=PICTURE)[0]["content"][1]["text"]
    assert pr.ASK_NOTE + facts.ASK_NOTE in text
    assert facts.ASK_NOTE not in sjs._messages("Recreate this indicator", CHART, None)[0]["content"]      # CONTROL: no picture
    monkeypatch.setenv(facts.ENV, "off")                                # the switch: the request's words are yesterday's
    off = sjs._messages("Recreate this indicator", CHART, None, picture=PICTURE)[0]["content"][1]["text"]
    assert pr.ASK_NOTE in off and facts.ASK_NOTE not in off and off == text.replace(facts.ASK_NOTE, "")


def test_THE_TURN_painted_candles_the_build_left_out_go_back_once_and_the_repair_ships_unsaid(
        conv, clean_env, model, vision_on, lane, run_on_the_chart):
    client = model([js_answer(PANE, PANE_REPLY), js_answer(PAINTED, PAINTED_REPLY, said=None, reads=None)])
    r = picture_turn(conv)
    assert [c["tools"][0]["name"] for c in client.calls] == [sjs.TOOL_NAME, sjs.TOOL_NAME], (r.get("gate"), r.get("reason"))
    assert len(client.calls) <= sjs.MAX_CALLS                           # the turn's own repair: no call is added
    repair = client.calls[1]["messages"][-1]["content"][0]["content"]
    assert "colours no candle" in repair and "barcolor" in repair
    assert r["ok"] is True and r["script"]["source"] == PAINTED and "Your picture also colours" not in r["reply"]


def test_THE_TURN_a_writer_that_leaves_them_out_again_ships_with_it_said(conv, clean_env, model, vision_on, lane, run_on_the_chart):
    client = model([js_answer(PANE, PANE_REPLY), js_answer(PANE, PANE_REPLY, said=None, reads=None)])
    r = picture_turn(conv)
    assert len(client.calls) == 2 and r["ok"] is True and r["script"]["source"] == PANE
    assert "Your picture also colours some of the price candles, and this build does not colour candles." in r["reply"]


def test_CONTROL_THE_TURN_a_build_that_paints_them_is_one_call_and_says_nothing(
        conv, clean_env, model, vision_on, lane, run_on_the_chart):
    client = model([js_answer(PAINTED, PAINTED_REPLY)])
    r = picture_turn(conv)
    assert len(client.calls) == 1 and r["ok"] is True and "Your picture" not in r["reply"]


def test_CONTROL_THE_TURN_an_answer_of_the_older_shape_is_the_same_turn_with_the_switch_on_or_off(
        conv, clean_env, model, vision_on, lane, run_on_the_chart, monkeypatch):
    client = model([js_answer(PANE, PANE_REPLY, said=None)])
    on = picture_turn(conv)
    assert len(client.calls) == 1 and on["ok"] is True
    monkeypatch.setenv(facts.ENV, "off")
    client = model([js_answer(PANE, PANE_REPLY, said=None)])
    off = picture_turn(conv)
    assert len(client.calls) == 1 and (off["reply"], off["script"]) == (on["reply"], on["script"])


def test_THE_SWITCH_THE_TURN_off_sends_nothing_back_and_says_nothing(
        conv, clean_env, model, vision_on, lane, run_on_the_chart, monkeypatch):
    monkeypatch.setenv(facts.ENV, "off")
    client = model([js_answer(PANE, PANE_REPLY)])
    r = picture_turn(conv)
    assert len(client.calls) == 1 and r["ok"] is True and r["script"]["source"] == PANE and "Your picture" not in r["reply"]
