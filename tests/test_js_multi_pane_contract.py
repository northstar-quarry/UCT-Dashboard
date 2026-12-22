"""⭐⭐ (2026-12-13, set d multi_part-D002 / -D007 / -D008, picture-D003) ONE INDICATOR DRAWS ON THE CANDLES AND IN A PANE BELOW.

The chart draws an output in the pane it names (`engine/paneParts.js`, plan V1), but the contract said "one pane per
indicator: build the price-level part and say what is not built", so "RSI with arrows on the price chart" left the arrows
in the RSI pane or offered them as another indicator, four times in 100 ideas. The contract now teaches per-output panes,
and the door's own checks read them: no "not over the candles" note and no scale repair over an output that names its pane."""
from __future__ import annotations

from api.services import script_js_conversation as sjs

BOTH = """indicator({
  name: 'RSI with price signals', pane: 'own', inputs: {}, data: [], symbols: [], timeframes: [],
  outputs: {
    rsi: { type: 'line', label: 'RSI', color: '#7e57c2' },
    up: { type: 'marker', label: 'Crossed up', position: 'below', color: '#26a69a', pane: 'price' },
  },
  compute(bar) { const r = bar.ta.rsi('close', 14); bar.set('rsi', r); const p = bar.past('rsi', 1);
    return { rsi: r, up: r !== null && p !== null && p <= 30 && r > 30 } },
})"""
PRICE_WITH_RSI = BOTH.replace("pane: 'own', inputs", "pane: 'price', inputs").replace(
    "color: '#7e57c2' }", "color: '#7e57c2', pane: 'own' }").replace(", pane: 'price' }", " }")


def test_THE_CONTRACT_teaches_an_output_its_own_pane_and_no_longer_says_leave_it_out():
    text = sjs.contract()
    assert "ONE OUTPUT CAN NAME ITS OWN PANE" in text and "pane: 'price' }" in text
    assert "build the price-level part and say" not in text


def test_THE_EXAMPLE_and_a_both_pane_program_run_in_the_sandbox():
    from api.services import script_server_lane as ssl
    if not ssl.available():
        import pytest
        pytest.skip("no sandbox here")
    for src in (BOTH, PRICE_WITH_RSI):
        problem, scale = sjs.program_check(src)
        assert problem is None and scale is None, (problem, scale)       # an RSI in its own pane is on its own scale


def test_THE_REPLY_is_not_corrected_over_a_part_that_really_is_on_the_candles():
    assert sjs.panes_used(BOTH) == {"own", "price"}
    said = "RSI sits in its own pane, and a green arrow marks each cross up through 30 on the candles."
    assert sjs.with_pane_note(said, BOTH) == said
    assert sjs.PANE_OWN_NOTE in sjs.with_pane_note(said, BOTH.replace(", pane: 'price'", ""))   # CONTROL: one pane
    assert not [p for p in sjs.reply_fidelity_problems("The RSI is drawn in its own pane below.", PRICE_WITH_RSI)
                if "pane" in p["why"]]


OWN = BOTH.replace(", pane: 'price'", "")          # the RSI and its markers, all in the indicator's own pane
M028_FIRST = ("A purple RSI line sits in its own pane below the price chart, framed 0 to 100, with grey dashed guide lines "
              "at 70 and 30. Want markers on the candles when RSI crosses back up through 30?")


def test_THE_REPLY_is_not_corrected_over_an_offer_that_names_the_candles():
    """(2026-12-21, rig M028) the first reply said where the RSI draws, then offered markers "on the candles": the
    offer is a question about a NEXT change, not a claim about this program, and the note said the pane twice."""
    assert sjs.with_pane_note(M028_FIRST, OWN) == M028_FIRST
    # CONTROLS: the same words said as a statement are still corrected, and so is a statement before an offer
    stated = M028_FIRST.replace("Want markers on the candles when RSI crosses back up through 30?",
                                "Markers sit on the candles when RSI crosses back up through 30.")
    assert sjs.with_pane_note(stated, OWN) == f"{stated} {sjs.PANE_OWN_NOTE}"
    claimed = "The RSI levels are drawn on the price chart. Want a fill between them?"
    assert sjs.with_pane_note(claimed, OWN) == f"{claimed} {sjs.PANE_OWN_NOTE}"
