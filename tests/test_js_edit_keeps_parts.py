"""⭐⭐ (2026-12-13, dev set A on master 57f1e3b0: 4 of 150 "follow-up edit broke something") A JAVASCRIPT EDIT KEEPS THE
SETTINGS AND OUTPUTS THE MEMBER NEVER ASKED TO LOSE.

drawing_set-006: "add labels" came back with the pivot-length setting gone. The line count (`rewrite_note`) passed it: one
setting is one line. Now an edit whose words take nothing away (`edit_preserve.TAKES_AWAY`) and that drops a setting or
an output is sent back ONCE, naming it; the program as written is the fallback, so a writer that insists ships."""
from __future__ import annotations

import pytest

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


def test_THE_FINDING_a_part_moved_to_a_place_takes_nothing_away():
    """(2027-01-01, edit_followup-002) the line moved, and its colour setting went with the rewrite, unsaid"""
    before = "indicator({ inputs: { col: { type: 'color', default: '#2962ff', label: 'Line colour' } }, outputs: { a: { type: 'line', label: 'A' } } })"
    after = "indicator({ inputs: {}, outputs: { a: { type: 'line', label: 'A', pane: 'own2' } } })"
    for words in ("move it to its own panel", "Move the average below the chart", "switch it to the right scale"):
        assert sjs.lost_in_edit(before, after, words) == ["the setting `Line colour`"], words
    for words in ("remove the colour and move it to its own panel", "change it to a plain line", "swap it for a histogram"):
        assert sjs.lost_in_edit(before, after, words) == [], words


def test_CONTROL_words_that_take_away_are_obeyed():
    for words in ("remove the pivot bars setting", "just show the highs", "drop the lows", "replace it with fixed 5 bars"):
        assert sjs.lost_in_edit(PIVOTS, DROPPED, words) == [], words


def test_THE_FINDING_an_edit_that_drops_a_setting_is_sent_back_once_naming_it(conv, clean_env, model, lane):
    # (the tool's name is the program's own, as the working program's is: `door_one_name` leaves one name alone)
    client = model([writes_js(DROPPED, reply="Added H labels.", name="Pivots"),
                    writes_js(LABELLED, reply="Added H labels.", name="Pivots")])
    r = ask(conv, "add H labels on the pivot highs", accepts=ACCEPTS_JS, script=CARRIED)
    assert len(client.calls) == 2
    repair = client.calls[1]["messages"][-1]["content"][0]["content"]
    assert repair.startswith("[js:edit-kept]") and "`Pivot bars`" in repair
    assert r["ok"] is True and r["script"]["source"] == LABELLED


def test_a_writer_that_insists_ships_its_program(conv, clean_env, model, lane):
    client = model([writes_js(DROPPED, reply="Added labels.", name="Pivots"),
                    writes_js(DROPPED, reply="Added labels; the length is fixed.", name="Pivots")])
    r = ask(conv, "add H labels on the pivot highs", accepts=ACCEPTS_JS, script=CARRIED)
    assert len(client.calls) == 2 and r["ok"] is True and r["script"]["source"] == DROPPED


# ⭐⭐ (2026-12-15, failure map class 17) a name still saying the number the edit changed is sent back
RSI2 = ("indicator({ name: 'RSI-2 entries', pane: 'price', inputs: { len: { type: 'int', default: 2, label: 'RSI length' },\n"
        "  gap: { type: 'float', default: 7, label: 'Min gap %' } }, outputs: { e: { type: 'marker', label: 'LONG 2' } },\n"
        "  compute(bar) { return { e: bar.ta.rsi('close', bar.input.len) < 10 } } })")


def test_a_name_still_saying_the_changed_number_is_stale():
    now = RSI2.replace("default: 2", "default: 3")
    assert sjs.stale_names(RSI2, now) == ["`RSI-2 entries` (now 3)", "`LONG 2` (now 3)"]
    assert "still name the old number" in sjs.stale_names_note(sjs.stale_names(RSI2, now))


@pytest.mark.parametrize("now", [
    RSI2,                                                                        # nothing changed
    RSI2.replace("default: 2", "default: 3").replace("RSI-2", "RSI-3").replace("LONG 2", "LONG 3"),   # renamed too
    RSI2.replace("default: 7", "default: 5"),                                    # a number no name holds
    RSI2.replace("default: 2", "default: 12"),                                   # '2' inside '12' is not the old number
])
def test_CONTROL_names_that_are_not_stale(now):
    got = sjs.stale_names(RSI2, now)
    if "default: 12" in now:
        assert got == ["`RSI-2 entries` (now 12)", "`LONG 2` (now 12)"]           # (still stale: they say 2)
    else:
        assert got == []
