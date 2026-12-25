"""⭐⭐ (2026-12-21, rig grades "picture-rebuild fidelity": picture-P015, picture-P011) A BUILD MADE FROM A PICTURE IS
COMPARED WITH WHAT THE PICTURE PRINTS (`picture_reads`).

P015: one marker in the picture, five or six on the same bars in the rebuild, unsaid. P011: 0.5287 in the picture's
legend, 0.4802 in the rebuild on the same bar. The writer says what the picture prints; UCT compares it with the build's
own run, only when the picture is provably of the member's chart, with a tolerance the evidence sets. Positives and
controls: another symbol, another bar, a count a count cannot tell apart, and a value inside the print's precision."""
from __future__ import annotations

from types import SimpleNamespace

import pytest

from api.services import door_self_verify as dsv
from api.services import picture_reads as pr

OUTPUTS = [{"key": "spike", "type": "marker", "label": "Volume spike"}, {"key": "rs", "type": "line", "label": "RS line"}]
CHART = {"sym": "AAPL", "tf": "D"}
#: 200 closes ending 338.65 (the picture's newest candle); no other bar closes there
CLOSES = [300.0 + 0.19 * i for i in range(199)] + [338.65]


def answer(markers=None, values=None, *, symbol="AAPL", last_close=338.65, bars=160):
    reads = {"symbol": symbol, "last_close": last_close, "bars": bars}
    if markers is not None:
        reads["markers"] = [{"output": k, "count": n} for k, n in markers.items()]
    if values is not None:
        reads["values"] = [{"output": k, "value": v} for k, v in values.items()]
    return {"disposition": "script", pr.KEY: reads}


def verdict(recent=(), fired=None, rs=0.4802, ran=True):
    recent = list(recent)
    return SimpleNamespace(
        ran=ran,
        record={"outputs": {"spike": {"type": "marker", "label": "Volume spike", "fired": len(recent) if fired is None else fired,
                                      "recent": recent},
                            "rs": {"type": "line", "label": "RS line"}}},
        facts={"sym": "AAPL", "tf": "D", "bars": 1500, "last_values": [{"label": "RS line", "value": rs}]})


def diffs(ans, v, closes=CLOSES, chart=CHART):
    return pr.differences(ans, OUTPUTS, v, chart, closes)


# ------------------------------------------------------------------------------------------- reading what is printed
@pytest.mark.parametrize("text, value, unit", [("0.5287", 0.5287, 0.0001), ("1,204.5", 1204.5, 0.1), ("41.3M", 41.3e6, 1e5),
                                               ("-2.4%", -2.4, 0.1), ("77", 77.0, 1.0), ("−0.81", -0.81, 0.01)])
def test_a_printed_number_keeps_the_precision_it_was_printed_with(text, value, unit):
    got = pr.printed_number(text)
    assert got["value"] == pytest.approx(value) and got["unit"] == pytest.approx(unit)


@pytest.mark.parametrize("text", ["about 0.5", "n/a", "", None, "0.5-0.6", True])
def test_CONTROL_what_is_not_a_printed_number_is_not_read(text):
    assert pr.printed_number(text) is None


def test_reads_are_held_to_outputs_the_program_declares_by_key_or_label():
    got = pr.reads_of(answer({"Volume spike": 1, "ghost": 3}, {"rs": "0.5287", "RS line": "9"}), OUTPUTS)
    assert got["markers"] == {"spike": 1} and got["values"]["rs"]["value"] == pytest.approx(9.0) and got["symbol"] == "AAPL"
    assert pr.reads_of(answer({"ghost": 3}), OUTPUTS) is None                     # nothing left to compare
    assert pr.reads_of({"disposition": "script"}, OUTPUTS) is None
    assert pr.reads_of(answer({"spike": 400}), OUTPUTS) is None                   # not a count made one by one


def test_a_repaired_answer_that_left_the_reads_out_carries_the_first_ones():
    first = answer({"spike": 1})
    again = {"disposition": "script"}
    assert pr.carried(again, first[pr.KEY]) == first[pr.KEY] and again[pr.KEY] == first[pr.KEY]
    own = answer({"spike": 2})
    assert pr.carried(own, first[pr.KEY]) == own[pr.KEY]                          # its own reads stand


# ------------------------------------------------------------------------------------------------- the same chart
def test_THE_GATE_only_a_picture_provably_of_this_chart_is_compared():
    reads = pr.reads_of(answer({"spike": 1}), OUTPUTS)
    assert pr.same_bar(reads, "AAPL", CLOSES) == 0
    assert pr.same_bar(reads, "AAPL", CLOSES + [340.0, 341.0]) == 2                # the picture ends two bars back
    assert pr.same_bar(reads, "MSFT", CLOSES) is None                              # another symbol
    assert pr.same_bar(reads, "AAPL", [c * 2 for c in CLOSES]) is None             # no bar closes there
    assert pr.same_bar(reads, "AAPL", CLOSES[:-1] + [338.65, 338.65]) is None      # two bars do: not provable
    assert pr.same_bar(pr.reads_of(answer({"spike": 1}, symbol="NASDAQ:AAPL"), OUTPUTS), "aapl", CLOSES) == 0
    assert pr.same_bar(pr.reads_of(answer({"spike": 1}, last_close=None), OUTPUTS), "AAPL", CLOSES) is None
    assert pr.same_bar(pr.reads_of(answer({"spike": 1}, symbol=""), OUTPUTS), "AAPL", CLOSES) is None


# ------------------------------------------------------------------------------------------------------ the counts
@pytest.mark.parametrize("picture, fewest, most, way", [
    (1, 5, 6, "more"), (1, 6, 8, "more"), (0, 3, 4, "more"), (2, 9, 11, "more"),
    (3, 0, 0, "fewer"), (6, 1, 1, "fewer"),
    (1, 3, 4, None), (1, 4, 5, None), (2, 5, 6, None), (1, 1, 1, None), (2, 0, 1, None), (1, 0, 0, None), (4, 3, 6, None),
])
def test_THE_TOLERANCE_a_count_differs_only_when_it_would_be_a_rare_draw(picture, fewest, most, way):
    assert pr.count_differs(picture, fewest, most) == way


def test_THE_FINDING_P015_far_more_markers_than_the_pictures_one():
    v = verdict(recent=[3, 17, 40, 66, 90, 118, 300, 420])                         # six on the stretch the picture shows
    got = diffs(answer({"spike": 1}), v)
    assert [(d["kind"], d["key"], d["picture"], d["build"], d["way"]) for d in got] == [("count", "spike", 1, 6, "more")]
    found = pr.findings(got)
    assert found[0].code == "picture-differs" and "marks 6 times" in found[0].sentence and "shows it once" in found[0].sentence
    assert "ASSUMED" in found[0].detail
    said = pr.disclosure(got)
    assert said.startswith("Against your picture: `Volume spike` marks 6 times") and "shows it once" in said


def test_CONTROL_a_count_that_agrees_or_cannot_be_told_apart_is_no_finding():
    assert diffs(answer({"spike": 1}), verdict(recent=[60, 300])) == []            # one against one
    assert diffs(answer({"spike": 1}), verdict(recent=[10, 60, 110, 300])) == []   # three against one: a count cannot tell
    assert pr.findings([]) == [] and pr.disclosure([]) == ""


def test_CONTROL_the_stretch_starts_where_the_picture_ends():
    """The chart has moved on two bars since the picture: fires on those two bars are not on the picture's stretch."""
    closes = CLOSES + [340.0, 341.0]
    v = verdict(recent=[0, 1, 62, 70, 80, 300])                                    # three on the stretch, two after it
    assert diffs(answer({"spike": 1}), v, closes) == []


def test_CONTROL_another_symbol_another_bar_or_no_run_is_never_compared():
    v = verdict(recent=[3, 17, 40, 66, 90, 118])
    assert diffs(answer({"spike": 1}, symbol="MSFT"), v) == []
    assert diffs(answer({"spike": 1}, last_close=250.0), v) == []
    assert diffs(answer({"spike": 1}, bars=None), v) == []                         # the stretch was not read
    assert diffs(answer({"spike": 1}), verdict(recent=[3, 17, 40, 66, 90, 118], ran=False)) == []
    assert diffs(answer({"spike": 1}), None) == [] and diffs({"disposition": "script"}, v) == []


def test_CONTROL_fires_the_run_did_not_keep_the_places_of_are_not_counted():
    v = verdict(recent=list(range(0, 60)), fired=400)                              # 400 fires, the newest 60 kept
    assert diffs(answer({"spike": 1}), v) == []


# ------------------------------------------------------------------------------------------------------ the values
def test_THE_FINDING_P011_the_line_reads_another_number_than_the_picture_prints():
    got = diffs(answer(values={"rs": "0.5287"}), verdict(rs=0.4802))
    assert [(d["kind"], d["key"], d["picture"], d["build"]) for d in got] == [("value", "rs", 0.5287, 0.4802)]
    assert "reads 0.4802" in pr.findings(got)[0].sentence and "prints 0.5287" in pr.findings(got)[0].sentence
    assert "`RS line` reads 0.4802 on the newest bar, where your picture prints 0.5287" in pr.disclosure(got)


@pytest.mark.parametrize("printed, built", [("0.5287", 0.5291), ("0.53", 0.5287), ("0.5287", 0.5380), ("41.3M", 41.33e6),
                                            ("0", 0.0)])
def test_CONTROL_a_value_inside_the_prints_precision_agrees(printed, built):
    assert diffs(answer(values={"rs": printed}), verdict(rs=built)) == []


def test_CONTROL_a_value_is_compared_on_the_newest_bar_only():
    closes = CLOSES + [340.0]                                                      # the picture ends one bar back
    assert diffs(answer(values={"rs": "0.5287"}), verdict(rs=0.4802), closes) == []
    v = verdict(rs=0.4802)
    v.facts["last_values"][0]["on"] = "2026-12-01"                                 # the line's newest value is an older bar's
    assert diffs(answer(values={"rs": "0.5287"}), v) == []


def test_the_switch_off_compares_nothing(monkeypatch):
    monkeypatch.setenv(pr.ENV, "off")
    assert diffs(answer({"spike": 1}), verdict(recent=[3, 17, 40, 66, 90, 118])) == []


# ---------------------------------------------------------------------------------------- what the run keeps for it
def test_the_runs_record_keeps_how_far_back_each_marker_last_fired():
    meta = {"outputs": {"spike": {"type": "marker", "label": "Volume spike"}, "rs": {"type": "line", "label": "RS line"}}}
    col = [0] * 100
    for i in (10, 50, 97, 99):
        col[i] = 1
    record = dsv.run_record(meta, {"spike": col, "rs": [1.0] * 100})
    assert record["outputs"]["spike"]["fired"] == 4 and record["outputs"]["spike"]["recent"] == [89, 49, 2, 0]
    assert "recent" not in record["outputs"]["rs"]


# ------------------------------------------------------------------------------------------------------ the turn
from api.services import script_js_conversation as sjs  # noqa: E402
from tests.test_g1_picture_turn import PICTURE, vision_on  # noqa: E402,F401 -- fixture by name
from tests.test_p2_truth_server import _B, conv, empty_view, model  # noqa: E402,F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: E402,F401 -- fixture by name
from tests.test_script_conversation import lane  # noqa: E402,F401 -- fixture by name

LOOSE = ("indicator({ name: 'Volume spikes', pane: 'price', inputs: { mult: { type: 'float', default: 2, label: 'Volume multiple' } },\n"
         "  outputs: { spike: { type: 'marker', label: 'Volume spike', position: 'below', shape: 'triangleUp', color: '#2962ff' } },\n"
         "  compute(bar) { const a = bar.ta.sma('volume', 50); return { spike: a !== null && bar.volume > bar.input.mult * a } } })")
TIGHT = LOOSE.replace("default: 2,", "default: 4,")
READS = {"symbol": "AAPL", "last_close": 338.65, "bars": 160, "markers": [{"output": "spike", "count": 1}]}
#: how far back each program's marker fires on the member's chart (what `door_self_verify` would have run)
RUNS = {LOOSE: [3, 17, 40, 66, 90, 118, 300, 420], TIGHT: [66, 300]}


def js_answer(source, reply, reads=READS):
    answer = {"disposition": "script", "name": "Volume spikes", "source": source, "reply": reply, "not_built": []}
    if reads is not None:
        answer[pr.KEY] = reads
    return _B(content=[_B(type="tool_use", id="tu_js", name=sjs.TOOL_NAME, input=answer)], stop_reason="tool_use",
              usage=_B(input_tokens=900, output_tokens=400))


@pytest.fixture
def run_on_the_chart(monkeypatch):
    """The self-check's run, scripted: each program's marker fires where `RUNS` says, on a chart ending 338.65."""
    def verify_js(source, message, chart, **kw):
        v = dsv.Verdict(ran=True)
        v.record = {"outputs": {"spike": {"type": "marker", "label": "Volume spike", "fired": len(RUNS[source]),
                                          "recent": list(RUNS[source])}}}
        v.facts = {"sym": "AAPL", "tf": "D", "bars": 1500, "from": "2020-12-01", "to": "2026-12-11", "events": [], "lines": 0,
                   "lookahead_checked": False}
        return v
    monkeypatch.setattr(dsv, "verify_js", verify_js)
    monkeypatch.setattr(dsv, "read_bars", lambda sym, tf: [{"o": c, "h": c, "l": c, "c": c} for c in CLOSES])
    monkeypatch.setenv("DOOR_SPEC", "off")


def picture_turn(conv, words="Recreate the marker under the candle in this picture"):
    return conv.converse(words, user_id="u1", view=empty_view(0), chart=CHART, admin=True,
                         accepts=["note.by", "offer", "script", "js"], image=PICTURE)


def test_the_tool_carries_the_field_and_a_picture_turn_is_asked_for_it():
    assert sjs.TOOL["input_schema"]["properties"][pr.KEY] is pr.FIELD and pr.KEY not in sjs.TOOL["input_schema"]["required"]
    text = sjs._messages("Recreate this indicator", CHART, None, picture=PICTURE)[0]["content"][1]["text"]
    assert pr.ASK_NOTE in text
    assert pr.ASK_NOTE not in sjs._messages("Recreate this indicator", CHART, None)[0]["content"]      # CONTROL: no picture


def test_THE_TURN_a_build_that_marks_far_more_than_the_picture_goes_back_once_and_the_repair_ships_unsaid(
        conv, clean_env, model, vision_on, lane, run_on_the_chart):
    client = model([js_answer(LOOSE, "Blue triangles mark volume above 2 times its 50-day average; the 2 is assumed."),
                    js_answer(TIGHT, "Blue triangles mark volume above 4 times its 50-day average; the 4 is assumed.", reads=None)])
    r = picture_turn(conv)
    assert [c["tools"][0]["name"] for c in client.calls] == [sjs.TOOL_NAME, sjs.TOOL_NAME], (r.get("gate"), r.get("reason"))
    repair = client.calls[1]["messages"][-1]["content"][0]["content"]
    assert "marks 6 times" in repair and "the picture shows it once" in repair and "ASSUMED" in repair
    assert r["ok"] is True and r["script"]["source"] == TIGHT and "our picture" not in r["reply"]


def test_THE_TURN_a_writer_that_insists_ships_with_the_difference_said(conv, clean_env, model, vision_on, lane, run_on_the_chart):
    client = model([js_answer(LOOSE, "Blue triangles mark volume above 2 times its 50-day average; the 2 is assumed."),
                    js_answer(LOOSE, "Blue triangles mark volume above 2 times its 50-day average; the 2 is assumed.", reads=None)])
    r = picture_turn(conv)
    assert len(client.calls) == 2 and r["ok"] is True and r["script"]["source"] == LOOSE
    # (2026-12-22, `door_picture_facts.mismatch_said`) both figures and the one setting the marker is computed from
    # (2026-12-23) and the door's one line is said in plain words, with no code-style backticks (`door_reply_lines`)
    assert ("Your picture shows Volume spike once on these bars and mine marks it 6 times: changing "
            "Volume multiple (2) in the settings moves it.") in r["reply"]


def test_CONTROL_THE_TURN_a_build_that_agrees_with_the_picture_is_one_call_and_says_nothing(
        conv, clean_env, model, vision_on, lane, run_on_the_chart):
    client = model([js_answer(TIGHT, "Blue triangles mark volume above 4 times its 50-day average; the 4 is assumed.")])
    r = picture_turn(conv)
    assert len(client.calls) == 1 and r["ok"] is True and "our picture" not in r["reply"]


def test_CONTROL_THE_TURN_a_picture_of_another_symbol_is_never_compared(conv, clean_env, model, vision_on, lane, run_on_the_chart):
    other = dict(READS, symbol="MSFT")
    client = model([js_answer(LOOSE, "Blue triangles mark volume above 2 times its 50-day average; the 2 is assumed.", reads=other)])
    r = picture_turn(conv)
    assert len(client.calls) == 1 and r["ok"] is True and "our picture" not in r["reply"]
