"""(2026-12-23, writer shortfall study 5d) TWO OF THE BUILD'S OWN MARKS THAT LOOK ALIKE ARE A FINDING (`door_marks_alike`).

Positives and controls for each rule: same pane and side, the measured colour distance (`NEAR`), one colour per mark
(declared, or the one colour a bar-coloured mark draws), the text that tells marks apart, the member's colour words,
the first build only, the kill switch; then the run, the repair note, and the turn. Every program here is written for
this test.
"""
from __future__ import annotations

from types import SimpleNamespace

import pytest

from api.services import door_finding_words as words
from api.services import door_marks_alike as dma
from api.services import door_self_verify as dsv

ASK = "mark pullback buys below the bar and exhaustion gaps above it"


def _meta(**over):
    outs = {"gap": {"type": "marker", "label": "Exhaustion gap", "color": "#F05252", "position": "above"},
            "climax": {"type": "marker", "label": "Volume climax", "color": "#EE4B4B", "position": "above"},
            "buy": {"type": "marker", "label": "Pullback buy", "color": "#3B82F6", "position": "below"}}
    for k, v in over.items():
        outs[k] = {**outs[k], **v} if isinstance(v, dict) else v
    return {"pane": "price", "outputs": {k: v for k, v in outs.items() if v is not None}}


def _found(message=ASK, earlier=(), columns=None, **over):
    return dma.findings(_meta(**over), columns or {}, message, earlier)


# ── the rule ─────────────────────────────────────────────────────────────────────────────────────────────────────────
def test_THE_CASE_two_marks_in_one_red_on_one_side_are_one_finding_with_one_repair():
    found = _found()
    assert [f.code for f in found] == [dma.CODE] and found[0].key == "climax"
    assert found[0].sentence == ("the marks `Exhaustion gap` and `Volume climax` are the same colour on the same side of "
                                 "the bar, so they are hard to tell apart")
    assert "give `climax` a colour clearly different from `gap`" in found[0].detail
    assert "keep every signal, condition and bar they mark exactly as it is" in found[0].detail


def test_the_shape_does_not_tell_them_apart():
    assert _found(gap={"shape": "triangleDown"}, climax={"shape": "arrowDown"})


@pytest.mark.parametrize("other, fires", [("#EE4B4B", True), ("#F05252", True), ("#d84a4a", True),   # 0 to 25 apart
                                          ("#c84040", False), ("#a78bfa", False), ("#facc15", False)])
def test_the_colours_are_measured_against_NEAR(other, fires):
    assert bool(_found(climax={"color": other})) is fires


def test_CONTROL_the_other_side_another_pane_or_a_mark_at_a_price_is_told_apart():
    assert _found(climax={"position": "below"}) == []
    assert _found(climax={"position": "top"}) == []
    assert _found(climax={"pane": "own"}) == []
    assert _found(climax={"position": "value"}) == []
    assert _found(gap={"position": "value"}, climax={"position": "value"}) == []


def test_a_side_the_chart_does_not_name_is_drawn_below():
    assert dma.side({"position": None}) == "below" and dma.side({"position": "aboveBar"}) == "below"
    assert _found(gap={"position": None}, climax={"position": "below"})


def test_CONTROL_marks_that_print_different_text_are_told_apart_by_it():
    assert _found(gap={"text": "G"}, climax={"text": "C"}) == []
    assert _found(gap={"char": "9"}, climax={"char": "13"}) == []
    assert _found(gap={"text": "X"}, climax={"text": "X"})


def test_CONTROL_a_hidden_mark_a_line_or_a_mark_with_no_colour_is_not_judged():
    assert _found(climax={"hidden": True}) == []
    assert _found(climax={"type": "line"}) == []
    assert _found(climax={"color": None}) == []


def test_three_alike_are_one_finding_naming_the_first_pair():
    found = _found(buy={"color": "#EF4444", "position": "above"})
    assert len(found) == 1 and found[0].key == "climax"


# ── a mark that colours itself bar by bar: the one colour it draws ─────────────────────────────────────────────────
def _packed(hex_):
    n = int(hex_[1:], 16)
    return (n & 255) << 16 | (n >> 8 & 255) << 8 | n >> 16      # 0x00BBGGRR: opaque


def test_a_bar_coloured_mark_is_judged_by_the_one_colour_it_draws():
    cols = {"climax": [0, 1, 0, 1], "climax__color": [None, _packed("#EF4444"), None, _packed("#EF4444")]}
    assert _found(columns=cols, climax={"barColor": True, "color": "#3B82F6"})
    cols["climax__color"] = [None, _packed("#3B82F6"), None, _packed("#3B82F6")]
    assert _found(columns=cols, climax={"barColor": True, "color": "#EF4444"}) == []


def test_CONTROL_a_mark_that_draws_more_than_one_colour_is_not_judged():
    cols = {"climax": [1, 1], "climax__color": [_packed("#EF4444"), _packed("#22C55E")]}
    assert _found(columns=cols, climax={"barColor": True}) == []
    cols["climax__color"] = [_packed("#EF4444"), _packed("#E84848")]   # two shades: still not one colour
    assert _found(columns=cols, climax={"barColor": True}) == []


def test_a_bar_coloured_mark_that_marks_nothing_is_judged_by_its_declared_colour():
    assert _found(columns={"climax": [0, 0], "climax__color": [None, None]}, climax={"barColor": True})


# ── the member's words, the first build only, the switch ────────────────────────────────────────────────────────────
@pytest.mark.parametrize("ask", [
    "gaps in red and climaxes in orange", "mark both of them in red", "use the same colour for every signal",
    "all signals red above the bar", "one colour for the marks please",
])
def test_CONTROL_colours_the_member_gave_are_theirs(ask):
    assert dma.colours_given(ask) and _found(message=ask) == []


@pytest.mark.parametrize("ask", [ASK, "exhaustion gaps with the gap zone shaded red, and arrows on volume climaxes"])
def test_one_colour_word_for_one_thing_gives_no_other_mark_that_colour(ask):
    assert not dma.colours_given(ask) and _found(message=ask)


def test_CONTROL_a_follow_up_is_never_judged():
    assert _found(earlier=["mark pullback buys"]) == []


def test_the_kill_switch(monkeypatch):
    monkeypatch.setenv(dma.ENV, "off")
    assert _found() == []


def test_CONTROL_what_it_cannot_read_is_no_finding():
    assert dma.findings(None, None, ASK) == [] and dma.findings({"outputs": 7}, {}, ASK) == []


# ── said to the member in plain words; told to the repair in full ────────────────────────────────────────────────────
def test_the_member_reads_the_fact_and_the_repair_reads_the_fix():
    f = _found()[0]
    said = dsv.member_sentence(f)
    assert said == f.sentence and dsv.member_safe(said) and list(words.machine_words(said)) == []
    assert "\u2014" not in said and "\u2013" not in said
    note = dsv.repair_note({"bars": 200, "sym": "AAPL", "tf": "D"}, [f], "js")
    assert "same colour on the same side" in note and "Change one thing only, the colour of `climax`" in note
    assert dsv.off_line({"bars": 200, "sym": "AAPL", "tf": "D"}, [f]) == (
        "UCT's check on 200 AAPL daily bars: the marks `Exhaustion gap` and `Volume climax` are the same colour on the "
        "same side of the bar, so they are hard to tell apart.")


# ── the repair asks for the colour alone ────────────────────────────────────────────────────────────────────────────
def test_THE_REPAIR_asks_for_the_colour_of_one_mark_and_nothing_else():
    note = _found()[0].detail
    assert "Change one thing only, the colour of `climax`" in note
    assert "Keep `climax` on the same side of the bar, in the same shape, size and text" in note
    assert "add no text, label or other drawing" in note
    assert "if the two read one colour setting, give `climax` a colour setting of its own" in note


def test_CONTROL_THE_REPAIR_never_offers_the_other_side_a_shape_or_a_label_as_the_fix():
    note = _found()[0].detail.lower()
    for offer in ("other side", "draw it on", "shape instead", "add a label", "add text", "text label", " or draw"):
        assert offer not in note, offer


def test_THE_REPAIR_a_colour_only_fix_clears_the_finding_and_a_side_only_fix_is_not_asked_for():
    assert _found(climax={"color": "#A78BFA"}) == []                 # what the note asks for: the finding goes
    assert _found(climax={"position": "below"}) == []                # also clear, but not what the note asks for
    assert "side of the bar" in _found()[0].detail and "other side" not in _found()[0].detail


# ── on a real run ────────────────────────────────────────────────────────────────────────────────────────────────────
BARS = [{"t": 1735689600 + 86400 * i, "o": 100 + i % 9, "h": 103 + i % 9, "l": 98 + i % 9, "c": 101 + i % 7,
         "v": 1000 + 40 * (i % 11)} for i in range(150)]
ALIKE = """indicator({ name: 'Gaps and climaxes', pane: 'price',
  outputs: { gap: { type: 'marker', label: 'Exhaustion gap', position: 'above', color: '#F05252' },
             climax: { type: 'marker', label: 'Volume climax', position: 'above', color: '#EE4B4B' } },
  compute(bar) { return { gap: bar.index % 17 === 3, climax: bar.index % 23 === 5 } } })"""


def _verify(source, message, earlier=()):
    return dsv.verify_js(source, message, {"sym": "AAPL", "tf": "D"}, bars=list(BARS), earlier=earlier)


def test_ON_A_RUN_the_check_finds_it_and_its_controls_do_not(monkeypatch):
    v = _verify(ALIKE, ASK)
    if not v.ran:
        pytest.skip(f"the server lane did not run here: {v.skipped}")
    assert dma.CODE in [f.code for f in v.findings]
    apart = ALIKE.replace("position: 'above', color: '#EE4B4B'", "position: 'below', color: '#EE4B4B'")
    assert dma.CODE not in [f.code for f in _verify(apart, ASK).findings]
    assert dma.CODE not in [f.code for f in _verify(ALIKE, ASK, earlier=["mark the gaps"]).findings]
    monkeypatch.setenv(dma.ENV, "off")
    assert dma.CODE not in [f.code for f in _verify(ALIKE, ASK).findings]


# ── in the turn: the one self-check repair, and the tags ─────────────────────────────────────────────────────────────
def _verdict(*codes):
    return dsv.Verdict(ran=True, facts={"bars": 200, "sym": "AAPL", "tf": "D", "to": "2026-12-11"},
                       findings=[_found()[0] if c == dma.CODE else dsv.Finding(c, "x", "`x` never fired") for c in codes])


@pytest.fixture
def model(monkeypatch):
    from api.services.catalyst import cost_guard
    from api.services import definition_concierge as dc
    from api.services import script_js_conversation as sjs
    seen = {"messages": [], "answers": [], "verdicts": []}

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
    monkeypatch.setattr(dsv, "verify_js", lambda *a, **k: seen["verdicts"].pop(0))
    return seen


def _turn(trace):
    from api.services import script_js_conversation as sjs
    return sjs.js_turn(ASK, user_id="u1", chart={"sym": "AAPL", "tf": "D"}, cap_usd=3.0, calls=[], revision=0,
                       contract_id="uct.authoring.patch/1", trace=trace)


def _answer(source):
    return {"disposition": "script", "name": "Gaps and climaxes", "source": source,
            "reply": "Arrows mark exhaustion gaps and volume climaxes above the bar."}


def test_IN_THE_TURN_the_pair_gets_the_one_repair_and_the_turn_is_tagged_repaired(model):
    fixed = ALIKE.replace("color: '#EE4B4B'", "color: '#A78BFA'")
    model["answers"] += [_answer(ALIKE), _answer(fixed)]
    model["verdicts"] += [_verdict(dma.CODE), _verdict(), _verdict()]
    trace = {}
    out = _turn(trace)
    assert out["ok"] and out["script"]["source"] == fixed and len(model["messages"]) == 2
    assert trace["js"]["verify_repaired"] == [dma.CODE] and trace["js"]["marks_alike_repaired"] is True
    assert "give `climax` a colour clearly different from `gap`" in str(model["messages"][1][-1]["content"])
    assert "marks_alike_said" not in trace["js"] and "hard to tell apart" not in out["reply"]


def test_IN_THE_TURN_a_repair_that_keeps_them_alike_ships_with_the_fact_said(model):
    again = ALIKE.replace("'Gaps and climaxes'", "'Gaps and climaxes 2'")
    model["answers"] += [_answer(ALIKE), _answer(again)]
    model["verdicts"] += [_verdict(dma.CODE)] * 4
    trace = {}
    out = _turn(trace)
    assert trace["js"]["marks_alike_said"] is True and "marks_alike_repaired" not in trace["js"]
    assert "are the same colour on the same side of the bar, so they are hard to tell apart" in out["reply"]


def test_IN_THE_TURN_CONTROL_a_clean_build_starts_no_repair_and_carries_no_tag(model):
    model["answers"] += [_answer(ALIKE)]
    model["verdicts"] += [_verdict(), _verdict()]
    trace = {}
    out = _turn(trace)
    assert out["ok"] and len(model["messages"]) == 1
    assert not {"marks_alike_said", "marks_alike_repaired", "verify_repaired"} & set(trace["js"])


def test_the_tags_are_route_names():
    from api.services import definition_conversation as dconv
    assert {"marks_alike_repaired", "marks_alike_said"} <= set(dconv.JS_STEP_FLAGS)
    assert dconv.routes_of({"js": {"marks_alike_said": True}}) == "js:marks_alike_said"
    assert dma.CODE in dsv.MEMBER_FACTS
