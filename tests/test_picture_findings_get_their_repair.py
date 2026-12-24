"""(2026-12-22, rig drive P6034p, 24 failing picture builds read against their pictures) A PICTURE FINDING GETS ITS REPAIR,
A PRINTED NUMBER IS HELD TO ITS DIGITS, AND ONE THAT STILL DIFFERS IS SAID WITH BOTH FIGURES.

  * A. Every picture finding left unrepaired in that drive had a first writer call of 19.8-25.9 s: the self-check's one
    repair was gated as a hint (`definition_conversation.soft_repair_fits`: the turn so far plus a picture repair's
    26 s median inside 45 s). A picture finding is now repaired whenever a repair call fits the TURN
    (`door_picture_facts.whenever_fits`, asked with `another_call_fits`). Every other finding keeps the hint budget.
  * B. A line's newest value was held to its print within 2% of it: +-6.96 at 347, so two averages 0.3-0.7 off the
    picture's legend were never found. A number the writer says is printed as text (``printed``) is held to its last
    digit and 0.1% of it; one not so marked keeps the wide margin. And an equity line written `eq: { value: eq }`
    is carried from the run's first bar (`carried_from_start`): its 1,500-bar number is never said as the chart's.
  * C. A count or a value that still differs is said with the part, both figures, and the setting that moves it,
    named only when the part is computed from exactly one number setting (`mismatch_said`).

Kill switch for all three: ``DOOR_PICTURE_REPAIR_ALWAYS=off``. The scripts and pictures here are this file's own."""
from __future__ import annotations

from types import SimpleNamespace

import pytest

from api.services import definition_conversation as dconv
from api.services import door_finding_words as words
from api.services import door_picture_facts as facts
from api.services import door_self_verify as dsv
from api.services import picture_reads as pr
from api.services import script_js_conversation as sjs
from tests.test_door_events_parts import _said_to_model, model  # noqa: F401 -- fixture by name
from tests.test_g1_picture_turn import PICTURE

CHART = {"sym": "AAPL", "tf": "D"}
#: 200 closes ending 338.65 (the picture's newest candle); no other bar closes there
CLOSES = [300.0 + 0.19 * i for i in range(199)] + [338.65]

BAND = ("indicator({ name: 'Band', pane: 'price',\n"
        "  inputs: { len: { type: 'int', default: 20, min: 2, label: 'Length' },\n"
        "            col: { type: 'color', default: '#2962ff', label: 'Colour' } },\n"
        "  outputs: { up: { type: 'line', label: 'Upper band', color: '#2962ff' } },\n"
        "  compute(bar) { const I = bar.input\n"
        "    const m = bar.ta.sma('close', I.len)\n"
        "    return { up: m === null ? null : { value: m * 1.04, color: I.col } } } })")
#: the same band, with its width a second number setting it is computed from
WIDE = BAND.replace("col: { type: 'color'", "w: { type: 'float', default: 1.04, label: 'Width' },\n"
                    "            col: { type: 'color'").replace("m * 1.04", "m * I.w")
FIXED = BAND.replace("default: 20,", "default: 30,")
BAND_OUTS = [{"key": "up", "type": "line", "label": "Upper band"}]


def reads(value, printed=None):
    row = {"output": "up", "value": value}
    if printed is not None:
        row["printed"] = printed
    return {"symbol": "AAPL", "last_close": 338.65, "bars": 160, "values": [row]}


def verdict(value, label="Upper band"):
    v = dsv.Verdict(ran=True)
    v.record = {"outputs": {"up": {"type": "line", "label": label}}, "drawings": None}
    v.facts = {"sym": "AAPL", "tf": "D", "bars": 1500, "from": "2020-12-01", "to": "2026-12-11", "events": [],
               "lines": 1, "lookahead_checked": False, "last_values": [{"label": label, "value": value}]}
    return v


def value_diffs(value, built, printed=None, source=BAND):
    return facts.differences({"disposition": "script", pr.KEY: reads(value, printed)}, source, BAND_OUTS,
                             verdict(built), CHART, CLOSES)


@pytest.fixture
def switch_off(monkeypatch):
    monkeypatch.setenv(pr.ALWAYS_ENV, "off")


# ------------------------------------------------------------------------------------------ B: a printed number
def test_THE_TOLERANCE_a_printed_number_is_held_to_its_digit_and_a_tenth_of_a_percent():
    assert pr.value_differs({"value": 347.38, "unit": 0.01, "printed": True}, 348.10)
    assert not pr.value_differs({"value": 347.38, "unit": 0.01, "printed": True}, 347.40)
    assert not pr.value_differs({"value": 347.38, "unit": 0.01, "printed": True}, 347.38 + 0.01 + 0.34)   # its edge
    assert pr.value_differs({"value": 347.38, "unit": 0.01, "printed": True}, 347.38 - 0.01 - 0.36)


def test_CONTROL_a_number_not_marked_printed_keeps_the_wide_margin():
    assert not pr.value_differs({"value": 347.38, "unit": 0.01}, 348.10)                  # master: +-6.96
    assert not pr.value_differs({"value": 347.38, "unit": 0.01, "printed": False}, 348.10)
    assert pr.value_differs({"value": 347.38, "unit": 0.01}, 355.0)


def test_THE_FINDING_a_printed_value_on_the_same_bar_differs_and_an_estimated_one_does_not():
    assert [(d["kind"], d["key"]) for d in value_diffs("347.38", 348.10, printed=True)] == [("value", "up")]
    assert value_diffs("347.38", 347.40, printed=True) == []
    assert value_diffs("347.38", 348.10, printed=False) == [] and value_diffs("347.38", 348.10) == []


def test_the_read_keeps_the_mark_only_when_it_is_true():
    outs = BAND_OUTS
    assert pr.reads_of({pr.KEY: reads("347.38", True)}, outs)["values"]["up"]["printed"] is True
    assert "printed" not in pr.reads_of({pr.KEY: reads("347.38", "yes")}, outs)["values"]["up"]
    assert "printed" not in pr.reads_of({pr.KEY: reads("347.38")}, outs)["values"]["up"]


def test_the_writer_is_asked_in_one_short_sentence():
    item = pr.FIELD["properties"]["values"]["items"]
    assert item["properties"]["printed"] == {"type": "boolean"} and "printed" not in item["required"]
    assert pr.PRINTED_NOTE in pr.FIELD["description"] and len(pr.PRINTED_NOTE.split()) < 20
    assert sjs.TOOL["input_schema"]["properties"][pr.KEY] is pr.FIELD


def test_THE_SWITCH_off_a_printed_number_keeps_the_wide_margin(switch_off):
    assert not pr.value_differs({"value": 347.38, "unit": 0.01, "printed": True}, 348.10)
    assert value_diffs("347.38", 348.10, printed=True) == []


# --------------------------------------------------------------------- B: the equity line is the check's, not the chart's
LEDGER = ("indicator({ name: 'Cross test', pane: 'own',\n"
          "  inputs: { fast: { type: 'int', default: 8, label: 'Fast' }, cap: { type: 'float', default: 100, label: 'Start' } },\n"
          "  outputs: { f: { type: 'line', label: 'Fast', pane: 'price' }, eq: { type: 'line', label: 'Equity' } },\n"
          "  compute(bar) { const I = bar.input, book = bar.state\n"
          "    if (book.eq == null) book.eq = I.cap\n"
          "    const f = bar.ta.ema('close', I.fast)\n"
          "    const pc = bar.past('close', 1); if (pc) book.eq *= bar.close / pc\n"
          "    const eq = book.eq\n"
          "    return { f: f === null ? null : { value: f, color: '#7e57c2' }, eq: { value: eq, color: '#00bcd4' } } } })")


def test_THE_FIX_an_equity_line_returned_as_an_object_is_carried_from_the_start():
    assert facts.carried_from_start(LEDGER, "eq") is True and facts.carried_from_start(LEDGER, "f") is False
    outs = [{"key": "f", "type": "line", "label": "Fast"}, {"key": "eq", "type": "line", "label": "Equity"}]
    ans = {"disposition": "script", pr.KEY: {"symbol": "AAPL", "last_close": 338.65, "bars": 160,
                                             "values": [{"output": "eq", "value": "52,410.10"}]}}
    v = verdict(181.2, "Equity")
    v.record["outputs"] = {"eq": {"type": "line", "label": "Equity"}}
    assert facts.differences(ans, LEDGER, outs, v, CHART, CLOSES) == []
    assert "181" not in facts.disclosure(facts.differences(ans, LEDGER, outs, v, CHART, CLOSES), "", source=LEDGER)


def test_THE_SWITCH_off_the_object_form_is_read_as_before(switch_off):
    assert facts.carried_from_start(LEDGER, "eq") is False


# ------------------------------------------------------------------------------------ C: the sentence, from facts
def test_THE_SENTENCE_names_the_part_both_figures_and_its_one_setting():
    said = facts.disclosure(value_diffs("352.10", 340.0, printed=True), "", source=BAND)
    assert said == ("Your picture's `Upper band` reads 352.1 on the last bar and mine reads 340: changing `Length` "
                    "(20) in the settings moves it.")
    assert dsv.member_safe(said) and not words.machine_words(said) and not words.reads_as_code(said)


def test_CONTROL_two_number_settings_and_no_setting_is_named():
    said = facts.disclosure(value_diffs("352.10", 340.0, printed=True, source=WIDE), "", source=WIDE)
    assert said == "Your picture's `Upper band` reads 352.1 on the last bar and mine reads 340."
    assert facts.settings_read_by(WIDE, "up") == ["col", "len", "w"] and facts.setting_of(WIDE, "up") is None


def test_THE_SENTENCE_for_a_count():
    d = {"kind": "count", "key": "sig", "label": "Volume spike", "picture": 1, "build": 4, "way": "more", "bars": 160,
         "sym": "AAPL"}
    spike = ("indicator({ name: 'Spike', pane: 'price', inputs: { k: { type: 'float', default: 2, label: 'Multiple' } },\n"
             "  outputs: { sig: { type: 'marker', label: 'Volume spike' } },\n"
             "  compute(bar) { const a = bar.ta.sma('volume', 50)\n"
             "    return { sig: a !== null && bar.volume > a * bar.input.k } } })")
    assert facts.disclosure([d], "", source=spike) == (
        "Your picture shows `Volume spike` once on these bars and mine marks it 4 times: changing `Multiple` (2) in "
        "the settings moves it.")


@pytest.mark.parametrize("source", [
    # a value given under a condition the expression does not show
    BAND.replace("const m = bar.ta.sma('close', I.len)", "let m = null; if (bar.close > 1) m = bar.ta.sma('close', I.len)"),
    BAND.replace("const m = bar.ta.sma('close', I.len)", "let m; if (bar.close > 1) m = bar.ta.sma('close', I.len)"),
    # kept in state, or read through a function of the script's own
    BAND.replace("const m = bar.ta.sma('close', I.len)", "const m = bar.state.m ?? bar.ta.sma('close', I.len)"),
    BAND.replace("const I = bar.input", "const I = bar.input, k = bar.state").replace(
        "const m = bar.ta.sma('close', I.len)", "const m = k.m ?? bar.ta.sma('close', I.len)"),
    BAND.replace("const m = bar.ta.sma('close', I.len)", "const g = (n) => bar.ta.sma('close', n); const m = g(I.len)"),
    # the settings read whole
    BAND.replace("const I = bar.input", "const { len } = bar.input").replace("I.len", "len"),
    # a series set in two places
    BAND.replace("const m = bar.ta.sma('close', I.len)",
                 "bar.set('m', bar.ta.sma('close', I.len)); if (bar.close > 1) bar.set('m', 0); const m = bar.past('m', 0)"),
])
def test_CONTROL_what_cannot_be_told_names_no_setting(source):
    assert facts.setting_of(source, "up") is None
    assert "changing" not in facts.mismatch_said(value_diffs("352.10", 340.0, printed=True), source)


def test_the_settings_are_followed_through_names_and_series():
    series = BAND.replace("const m = bar.ta.sma('close', I.len)",
                          "bar.set('base', bar.ta.sma('close', I.len)); const m = bar.past('base', 0)")
    assert facts.setting_of(series, "up")["key"] == "len"
    assert facts.numeric_settings(WIDE) == [{"key": "len", "label": "Length", "default": "20"},
                                            {"key": "w", "label": "Width", "default": "1.04"}]
    assert facts.setting_of(BAND, "nope") is None and facts.setting_of(None, "up") is None


def test_THE_SWITCH_off_the_sentence_is_masters(switch_off):
    found = value_diffs("352.10", 340.0)
    assert facts.disclosure(found, "", source=BAND) == pr.disclosure(found)
    assert facts.disclosure(found, "", source=BAND).startswith("Against your picture:")


def test_CONTROL_without_the_source_the_sentence_is_masters():
    found = value_diffs("352.10", 340.0)
    assert facts.disclosure(found, "") == pr.disclosure(found)


# ------------------------------------------------------------------------------------------------- A: the turn
@pytest.fixture
def clock(monkeypatch, model):  # noqa: F811
    """A picture turn whose first writer call takes ``first`` seconds of the 90 s turn."""
    state = {"t": 0.0, "first": 0.0}
    token = dconv._PICTURE_TURN.set(True)
    monkeypatch.setattr(dconv, "turn_seconds_left", lambda: dconv.TURN_CEILING_S - state["t"])
    real = sjs._call_model

    def timed(messages):
        out = real(messages)
        if state["t"] == 0.0:
            state["t"] = state["first"]
        return out
    monkeypatch.setattr(sjs, "_call_model", timed)
    monkeypatch.setattr(dsv, "read_bars", lambda sym, tf: [{"o": c, "h": c, "l": c, "c": c} for c in CLOSES])
    monkeypatch.setenv("DOOR_SPEC", "off")
    yield state
    dconv._PICTURE_TURN.reset(token)


def _answer(source, printed=True):
    return {"disposition": "script", "name": "Band", "source": source, "not_built": [], pr.KEY: reads("352.10", printed),
            "reply": "An upper band 4% over the 20-day average of the close. The 20 is assumed."}


def _picture_turn(trace):
    return sjs.js_turn("Recreate the band in this picture", user_id="u1", chart=CHART, cap_usd=3.0, calls=[],
                       revision=0, contract_id="uct.authoring.patch/1", trace=trace, picture=PICTURE)


@pytest.fixture
def band_run(monkeypatch):
    """The self-check's run: the first band reads 340 on the newest bar, the fixed one 352.10."""
    monkeypatch.setattr(dsv, "verify_js", lambda source, *a, **k: verdict(352.10 if "default: 30" in source else 340.0))


def test_THE_CASE_a_first_call_of_24_s_still_gets_the_picture_repair(model, clock, band_run):  # noqa: F811
    clock["first"] = 24.0
    model["answers"] += [_answer(BAND), _answer(FIXED)]
    trace = {}
    out = _picture_turn(trace)
    assert dconv.soft_repair_fits("js_repair") is False and dconv.another_call_fits("js_repair") is True
    assert len(model["messages"]) == 2 and out["ok"] and "default: 30" in out["script"]["source"]
    assert trace["js"]["verify_repaired"] == ["picture-differs"] and trace["js"]["picture_repair_late"] is True
    assert "[js:verify]" in _said_to_model(model["messages"][1][-1:])
    assert "Your picture" not in out["reply"]


def test_THE_CASE_a_first_call_of_70_s_leaves_no_room_and_says_both_figures(model, clock, band_run):  # noqa: F811
    clock["first"] = 70.0
    model["answers"] += [_answer(BAND), _answer(FIXED)]
    trace = {}
    out = _picture_turn(trace)
    assert len(model["messages"]) == 1 and out["ok"] and "default: 20" in out["script"]["source"]
    assert "picture_repair_late" not in trace["js"] and trace["js"]["picture_mismatch_said"] is True
    assert ("Your picture's `Upper band` reads 352.1 on the last bar and mine reads 340: changing `Length` (20) in "
            "the settings moves it.") in out["reply"]
    assert "A number I assumed" not in out["reply"]


def test_CONTROL_inside_the_hint_budget_it_is_the_ordinary_repair(model, clock, band_run):  # noqa: F811
    clock["first"] = 12.0
    model["answers"] += [_answer(BAND), _answer(FIXED)]
    trace = {}
    out = _picture_turn(trace)
    assert len(model["messages"]) == 2 and "default: 30" in out["script"]["source"] and "picture_repair_late" not in trace["js"]


def test_CONTROL_a_finding_of_another_kind_keeps_the_hint_budget(model, clock, monkeypatch):  # noqa: F811
    clock["first"] = 24.0

    def sparse(source, *a, **k):
        v = verdict(352.10)
        v.findings = [dsv.Finding("plots-sparse", "up", "`Upper band` is drawn on 3 of the last 300 bars",
                                  detail="Fix it.")] if "default: 20" in source else []
        return v
    monkeypatch.setattr(dsv, "verify_js", sparse)
    model["answers"] += [_answer(BAND), _answer(FIXED)]
    trace = {}
    out = _picture_turn(trace)
    assert len(model["messages"]) == 1 and "default: 20" in out["script"]["source"]
    assert "verify_repaired" not in trace["js"] and "picture_repair_late" not in trace["js"]


def test_THE_SWITCH_off_the_24_s_turn_is_masters(model, clock, band_run, switch_off):  # noqa: F811
    clock["first"] = 24.0
    model["answers"] += [_answer(BAND, printed=None), _answer(FIXED)]
    trace = {}
    out = _picture_turn(trace)
    assert len(model["messages"]) == 1 and "default: 20" in out["script"]["source"]
    assert "picture_repair_late" not in trace["js"] and "picture_mismatch_said" not in trace["js"]
    assert "Against your picture: `Upper band` reads 340 on the newest bar, where your picture prints 352.1." in out["reply"]


def test_the_route_tags_are_storable():
    assert {"js:picture_repair_late", "js:picture_mismatch_said"} <= dconv.route_names()
    assert dconv.routes_of({"js": {"picture_repair_late": True, "picture_mismatch_said": True}}) == (
        "js:picture_repair_late,js:picture_mismatch_said")


def test_the_gate_reads_only_picture_findings():
    f = lambda code: SimpleNamespace(code=code)  # noqa: E731
    assert facts.whenever_fits([f("plots-sparse"), f("picture-differs")])
    assert not facts.whenever_fits([f("plots-sparse")]) and not facts.whenever_fits(None)
    assert not facts.whenever_fits([object()])
