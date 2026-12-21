"""⭐⭐ (2026-12-13, set d state_machine-D005) A BAR COLOUR IN THE CANDLES' OWN COLOURS IS A FINDING.

"Walking the bands" painted its states #26A69A and #EF5350, the chart's own up and down candles, so a painted candle
looked like any other: the member could not see the states. Unless the member named the colours, a `barcolor` that
paints in a candle colour is a finding (`door_self_verify.check_candle_colours`)."""
from api.services import door_self_verify as sv


def packed(hex_rgb: str, opacity: int = 255) -> int:
    """The engine's packed colour word 0xTTBBGGRR (TT = 255 - opacity)."""
    r, g, b = int(hex_rgb[1:3], 16), int(hex_rgb[3:5], 16), int(hex_rgb[5:7], 16)
    return (255 - opacity) << 24 | b << 16 | g << 8 | r


META = {"pane": "price", "outputs": {"walk": {"type": "barcolor", "label": "Walking state"}}}
ASK = "Walking the bands: a walking-up state starts when 3 closes in a row are at or above the upper band"


def codes(columns, ask=ASK, meta=META):
    return [(f.code, f.key) for f in sv.check_candle_colours(meta, columns, sv.intent_of(ask))]


def test_the_candles_own_colours_are_a_finding_that_names_them():
    cols = {"walk": [0, packed("#26a69a"), packed("#26a69a"), 0, packed("#ef5350")]}
    got = sv.check_candle_colours(META, cols, sv.intent_of(ASK))
    assert [(f.code, f.key) for f in got] == [("candle-colours", "walk")]
    assert "up-candle green" in got[0].sentence and "down-candle red" in got[0].sentence
    # TradingView's candle colours, which a model copies from Pine, read the same
    assert codes({"walk": [packed("#089981")]}) == [("candle-colours", "walk")]


def test_CONTROL_colours_the_candles_do_not_use_are_no_finding():
    assert codes({"walk": [0, packed("#2962ff"), packed("#ff9800")]}) == []


def test_CONTROL_colours_the_member_named_are_theirs():
    ask = "colour the candles green when above the 50 day and red when below"
    assert sv.intent_of(ask).colours_named is True
    assert codes({"walk": [packed("#26a69a"), packed("#ef5350")]}, ask=ask) == []


def test_CONTROL_a_see_through_paint_or_another_output_type_is_not_judged():
    assert codes({"walk": [packed("#26a69a", opacity=40)]}) == []
    meta = {"pane": "price", "outputs": {"bg": {"type": "background", "label": "Zone"}}}
    assert codes({"bg": [packed("#26a69a")]}, meta=meta) == []


def test_the_code_is_advice_never_a_member_fact():
    assert "candle-colours" in sv.MEMBER_FACTS and sv.MEMBER_FACTS["candle-colours"] is None


# ── (2026-12-19, dev ask M033) an edit never recolours what the member already has ───────────────────────────────
def _verdict():
    return sv.Verdict(ran=True, findings=[sv.Finding("candle-colours", "walk", "paints candles in the chart's own red"),
                                          sv.Finding("never-fires", "sig", "`Signal` never fired")])


PRIOR = "indicator({ inputs: { dnCol: { type: 'color', default: '#EF5350' } }, outputs: { dn: { type: 'barcolor' } } })"


def test_THE_FINDING_an_edit_of_a_script_that_already_paints_the_candle_colour_keeps_it():
    v = sv.edit_keeps_colours(_verdict(), PRIOR)
    assert [f.code for f in v.findings] == ["never-fires"]            # every other finding stands


def test_CONTROL_a_first_build_or_an_edit_that_brings_the_colour_in_is_still_found():
    assert [f.code for f in sv.edit_keeps_colours(_verdict(), None).findings] == ["candle-colours", "never-fires"]
    blue = PRIOR.replace("#EF5350", "#2962ff")
    assert [f.code for f in sv.edit_keeps_colours(_verdict(), blue).findings] == ["candle-colours", "never-fires"]
    clean = sv.Verdict(ran=True, findings=[sv.Finding("never-fires", "sig", "x")])
    assert sv.edit_keeps_colours(clean, PRIOR) is clean and len(clean.findings) == 1


def test_both_script_lanes_apply_it_on_an_edit():
    import inspect
    from api.services import script_conversation as sc, script_js_conversation as sjs
    for mod in (sc, sjs):
        code = "\n".join(line.split("#")[0] for line in inspect.getsource(mod).splitlines())
        assert "edit_keeps_colours(" in code, mod.__name__

