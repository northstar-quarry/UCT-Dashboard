"""⭐⭐ (2026-12-13, dev set A on master 57f1e3b0: 4 of 150 "follow-up edit broke something") A JAVASCRIPT EDIT KEEPS THE
SETTINGS AND OUTPUTS THE MEMBER NEVER ASKED TO LOSE.

drawing_set-006: "add labels" came back with the pivot-length setting gone. The line count (`rewrite_note`) passed it: one
setting is one line. Now an edit whose words take nothing away (`edit_preserve.TAKES_AWAY`) and that drops a setting or
an output is sent back ONCE, naming it; the program as written is the fallback, so a writer that insists ships."""
from __future__ import annotations

from api.services import script_js_conversation as sjs
from tests.test_ai_edit_script_indicators import ACCEPTS_JS, ask, lane, writes_js  # noqa: F401 -- fixtures by name
from tests.test_p2_truth_server import conv, model  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name

PIVOTS = """indicator({
  name: 'Pivots',
  pane: 'price',
  inputs: {
    piv: { type: 'int', default: 5, min: 1, max: 50, label: 'Pivot bars' },
    show: { type: 'bool', default: true, label: 'Show highs' },
  },
  outputs: {
    hi: { type: 'marker', label: 'Pivot high', position: 'above', shape: 'triangleDown' },
    lo: { type: 'marker', label: 'Pivot low', position: 'below', shape: 'triangleUp' },
  },
  compute(bar) {
    const n = bar.input.piv
    const ph = bar.ta.pivothigh(n, n)
    const pl = bar.ta.pivotlow(n, n)
    return { hi: bar.input.show && ph !== null ? 1 : 0, lo: pl !== null ? 1 : 0 }
  },
})
"""
LABELLED = PIVOTS.replace("return { hi:", "if (ph !== null) bar.label('h' + bar.index, bar.index - n, bar.high, 'H')\n    return { hi:")
# the same labels, with the pivot-length setting dropped (its number written in)
DROPPED = (LABELLED.replace("    piv: { type: 'int', default: 5, min: 1, max: 50, label: 'Pivot bars' },\n", "")
           .replace("const n = bar.input.piv", "const n = 5"))
CARRIED = {"lane": "js", "source": PIVOTS, "name": "Pivots"}


def test_THE_RULE_a_dropped_setting_or_output_is_named_and_a_renamed_one_kept():
    assert sjs.lost_in_edit(PIVOTS, DROPPED, "add H labels on the pivot highs") == ["the setting `Pivot bars`"]
    no_lo = PIVOTS.replace("    lo: { type: 'marker', label: 'Pivot low', position: 'below', shape: 'triangleUp' },\n", "")
    assert sjs.lost_in_edit(PIVOTS, no_lo, "make the highs red") == ["the output `Pivot low`"]
    renamed = PIVOTS.replace("piv: { type: 'int'", "pivotBars: { type: 'int'").replace("bar.input.piv", "bar.input.pivotBars")
    assert sjs.lost_in_edit(PIVOTS, renamed, "add H labels") == []                       # same label: kept
    assert sjs.lost_in_edit(PIVOTS, LABELLED, "add H labels") == []                      # CONTROL: nothing lost


def test_CONTROL_words_that_take_away_are_obeyed():
    for words in ("remove the pivot bars setting", "just show the highs", "drop the lows", "replace it with fixed 5 bars"):
        assert sjs.lost_in_edit(PIVOTS, DROPPED, words) == [], words


def test_THE_FINDING_an_edit_that_drops_a_setting_is_sent_back_once_naming_it(conv, clean_env, model, lane):
    client = model([writes_js(DROPPED, reply="Added H labels."), writes_js(LABELLED, reply="Added H labels.")])
    r = ask(conv, "add H labels on the pivot highs", accepts=ACCEPTS_JS, script=CARRIED)
    assert len(client.calls) == 2
    repair = client.calls[1]["messages"][-1]["content"][0]["content"]
    assert repair.startswith("[js:edit-kept]") and "`Pivot bars`" in repair
    assert r["ok"] is True and r["script"]["source"] == LABELLED


def test_a_writer_that_insists_ships_its_program(conv, clean_env, model, lane):
    client = model([writes_js(DROPPED, reply="Added labels."), writes_js(DROPPED, reply="Added labels; the length is fixed.")])
    r = ask(conv, "add H labels on the pivot highs", accepts=ACCEPTS_JS, script=CARRIED)
    assert len(client.calls) == 2 and r["ok"] is True and r["script"]["source"] == DROPPED


# ⭐⭐ (2026-12-15, set d breadth-D001: 16 of 16 gradings) a follow-up that rewrites a served data read away is sent back
SPREAD = ("indicator({ name: 'Spread', pane: 'own', inputs: {}, data: ['ECON:UST10Y2Y'], symbols: [], timeframes: [],\n"
          "  outputs: { s: { type: 'line', label: '10Y-2Y' } }, compute(bar) { return { s: bar.data('ECON:UST10Y2Y') } } })")


def test_a_data_read_the_words_never_took_away_is_kept():
    swapped = SPREAD.replace("data: ['ECON:UST10Y2Y']", "data: ['EV-FTS-D0', 'FRED:DFF']").replace(
        "bar.data('ECON:UST10Y2Y')", "bar.data('EV-FTS-D0')")
    lost = sjs.lost_in_edit(SPREAD, swapped, "add the fed funds rate as a second line")
    assert len(lost) == 1 and "`ECON:UST10Y2Y`" in lost[0]
    added = SPREAD.replace("data: ['ECON:UST10Y2Y']", "data: ['ECON:UST10Y2Y', 'ECON:USEFFR']")
    assert sjs.lost_in_edit(SPREAD, added, "add the fed funds rate as a second line") == []          # CONTROL: kept + new
    assert sjs.lost_in_edit(SPREAD, swapped, "replace the spread with the fed funds rate") == []      # CONTROL: asked to go
