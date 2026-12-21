"""⭐⭐ (2026-12-21, shortfall triage theme 5 "settings hardcoded") A NUMBER THE MEMBER NAMED, WRITTEN INTO THE CODE, IS A
FINDING the lane's one repair carries (`door_lints.hardcoded_asked`, code ``hardcoded-asked``). Synthetic scripts written
for this test; the shapes are the ones the rig's graders flagged (a label cap, a line length, a cross level, a 52-week
lookback, a percent grid)."""
import pytest

from api.services import door_lints as dl
from api.services import door_self_verify as dsv

PASTED = ('//@version=5\nindicator("Big down days", overlay=true)\nchg = (close / close[1] - 1) * 100\nbig = chg < -3\n'
          'plotshape(big, "Big down", shape.labeldown, location.abovebar, color.red, text="DOWN")\n')
KEEP_20 = "Swap the plotshape text for real labels that show the close price, and only keep the last 20 of them:\n" + PASTED
NEW_20 = "Label each big down day with its close, and only keep the last 20 labels"         # a new build: no pasted script
CAPPED = ('//@version=5\nindicator("Big down days", overlay=true, max_labels_count=500)\nchg = (close / close[1] - 1) * 100\n'
          'big = chg < -3\nvar lbls = array.new_label()\nif big\n    array.push(lbls, label.new(bar_index, high, '
          'str.tostring(close, "#.##"), color=color.new(color.red, 20), textcolor=color.white))\n'
          '    if array.size(lbls) > 20\n        label.delete(array.shift(lbls))\n')
CAPPED_SET = CAPPED.replace('big = chg < -3\n', 'big = chg < -3\nkeep = input.int(20, "Labels kept", minval=1)\n').replace(
    "array.size(lbls) > 20", "array.size(lbls) > keep")

JS_HEAD = ("indicator({ name: 'Max buy', pane: 'price', inputs: { col: { type: 'color', default: '#a78bfa', label: 'Line colour' } }, "
           "data: [], symbols: [], timeframes: [], outputs: { v: { type: 'value', label: 'Close' } },\n")
LINE_4 = JS_HEAD + ("compute(bar) {\n  if (bar.isLast) bar.line('l', bar.index - 4, bar.close, bar.index, bar.close, "
                    "{ color: bar.input.col, width: 2 })\n  return { v: bar.close }\n} })")
LINE_SET = LINE_4.replace("inputs: { col:", "inputs: { back: { type: 'int', default: 4, label: 'Line length (bars)' }, col:").replace(
    "bar.index - 4", "bar.index - bar.input.back")
CROSS_20 = ("indicator({ name: 'RSI cross', pane: 'price', inputs: {}, data: [], symbols: [], timeframes: [], "
            "outputs: { up: { type: 'marker', label: 'Cross up', color: '#26a69a' } },\n"
            "compute(bar) {\n  const r = bar.ta.rsi('close', bar.input.len || 14), p = bar.state.p\n"
            "  bar.state.p = r\n  return { up: r !== null && p != null && r > 20 && p <= 20 ? 1 : 0 }\n} })")
FROM_52 = ('//@version=5\nindicator("From high", overlay=false)\nhh = ta.highest(high, 52)\n'
           'plot((close / hh - 1) * 100, "From 52-week high %")\n')
THREE = ("indicator({ name: 'RSI zones', pane: 'own', inputs: {}, data: [], symbols: [], timeframes: [], "
         "outputs: { z: { type: 'line', label: 'Zone' } },\ncompute(bar) {\n  const r = bar.ta.rsi('close', bar.input.len || 14)\n"
         "  return { z: r === null ? null : r > 30 ? 3 : r > 20 ? 2 : r > 10 ? 1 : 0 }\n} })")
#: (rig P5755, pine_edit-D005, own minimal fixture) the 52 written into a per-timeframe conversion of a lookback
TF_52 = ('//@version=6\nindicator("Vol table", overlay=true)\nn = timeframe.isweekly ? 52 : timeframe.ismonthly ? 12 : 252\n'
         'hh = ta.highest(high, n)\nvar table t = table.new(position.bottom_left, 2, 1)\nif barstate.islast\n'
         '    table.cell(t, 0, 0, str.tostring((close - hh) / hh * 100, "#.##") + "%")\n')
GRID = ("indicator({ name: 'Grid', pane: 'price', inputs: {}, data: [], symbols: [], timeframes: [], outputs: {},\n"
        "compute(bar) {\n  if (bar.isLast) for (const p of [30, 20, 10, -10, -20]) bar.line('g' + p, bar.index - 50, "
        "bar.close * (1 + p / 100), bar.index, bar.close * (1 + p / 100), { color: '#787b86' })\n  return {}\n} })")


# ── positives ────────────────────────────────────────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("lane,source,words,expected", [
    ("pine", CAPPED, NEW_20, ["20"]),                                          # a label cap the member named
    ("js", LINE_4, "make the line purple and only 4 bars long", ["4"]),       # a line length
    ("js", CROSS_20, "mark on the price chart when it crosses up through 20", ["20"]),   # a cross level
    ("pine", FROM_52, "how far price is from its 52 week high, in %", ["52"]),           # a lookback
    ("js", THREE, "zones above 10, above 20, above 30 and above 40", ["10", "20", "30"]),   # at most 3
])
def test_a_number_the_member_named_and_the_code_fixes_is_found(lane, source, words, expected):
    assert dl.hardcoded_asked(lane, source, words) == expected


def test_it_is_one_lint_with_its_own_repair_and_member_words():
    found = [x for x in dl.lints("pine", CAPPED, NEW_20) if x.code == "hardcoded-asked"]
    assert len(found) == 1
    assert found[0].sentence == "the number 20 you named is fixed in the code, not a setting"
    assert found[0].repair == dl.HARDCODED_ASKED_REPAIR == dl.REPAIRS["hardcoded-asked"]
    assert "input" in dl.HARDCODED_ASKED_REPAIR and "default" in dl.HARDCODED_ASKED_REPAIR
    two = [x for x in dl.lints("js", THREE, "zones above 10, above 20 and above 30") if x.code == "hardcoded-asked"]
    assert two[0].sentence == "the numbers 10, 20 and 30 you named are fixed in the code, not settings"
    # the repair note carries it (`door_self_verify.repair_note` reads `door_lints.REPAIRS`), and a member may read it
    f = dsv.Finding(found[0].code, "", found[0].sentence)
    assert dl.HARDCODED_ASKED_REPAIR in dsv.repair_note({}, [f], "pine")
    assert "hardcoded-asked" in dsv.MEMBER_FACTS and dsv.member_safe(dsv.member_sentence(f))


# ── controls ─────────────────────────────────────────────────────────────────────────────────────────────────────────

def test_control_a_number_a_setting_holds_is_not_found():
    assert dl.hardcoded_asked("pine", CAPPED_SET, NEW_20) == []                        # its default
    assert dl.hardcoded_asked("js", LINE_SET, "make the line only 4 bars long") == []
    titled = FROM_52.replace("hh = ta.highest(high, 52)",
                             'd = input.int(252, "52-week lookback (days)")\nhh = ta.highest(high, timeframe.isweekly ? 52 : d)')
    assert dl.hardcoded_asked("pine", titled, "how far price is from its 52 week high") == []   # its title names it
    # a setting that holds the number while the same digits stay in the code too: silent (which use is the member's cannot
    # be told from the text; a setting nothing reads is `inert-setting`'s to say)
    both = CAPPED.replace('big = chg < -3\n', 'big = chg < -3\nkeep = input.int(20, "Labels kept", minval=1)\nplot(keep)\n')
    assert dl.hardcoded_asked("pine", both, NEW_20) == []
    assert dl.hardcoded_asked("pine", CAPPED, NEW_20) == ["20"]               # the same build without the setting


def test_control_an_edit_of_a_pasted_script_is_never_linted():
    """⛔⛔ (rig P5755: pine_edit-D005 3 PASS to 3 FAIL) the repair turned a pasted script's fixed lookback into a length
    worked out from an input, which the engine could not run, and the member's table lost its cell. A pasted script keeps
    its structure: nothing is said, whatever its numbers."""
    words = "make the 3% line dashed:\n" + PASTED
    assert dl.asked_numbers(words) == ["3"]
    assert dl.hardcoded_asked("pine", CAPPED, words) == []                    # `-3` is the member's own code
    assert dl.hardcoded_asked("pine", CAPPED, KEEP_20) == []                  # the same cap, asked as an edit of a paste
    d005 = "Move this table to the bottom left and add a row for how far price is from its 52 week high in %:\n" + PASTED
    assert dl.asked_numbers(d005) == ["52"]
    assert dl.hardcoded_asked("pine", TF_52, d005) == []
    assert not [x for x in dl.lints("pine", TF_52, d005) if x.code == "hardcoded-asked"]


def test_control_a_timeframe_conversion_and_a_list_of_levels_are_not_findings():
    words = "show how far price is from its 52 week high"
    assert dl.hardcoded_asked("pine", TF_52, words) == []                     # 52 only converts between timeframes
    assert dl.hardcoded_asked("pine", FROM_52, words) == ["52"]               # CONTROL: the plain fixed lookback is
    grid = "lines at 10%, 20%, 30% and 40% above the close"
    assert dl.hardcoded_asked("js", GRID, grid) == []                         # drawing_set-D007: a grid's levels
    assert dl.hardcoded_asked("js", GRID.replace("[30, 20, 10, -10, -20]", "[30, -20]"), grid) == ["20", "30"]
    pairs = GRID.replace("for (const p of [30, 20, 10, -10, -20])",
                         "for (const [p] of [[30, '#26a69a'], [20, '#26a69a'], [10, '#787b86'], [-10, '#ef5350']])")
    assert "[[30, " in pairs and dl.hardcoded_asked("js", pairs, grid) == []   # levels with their colours


def test_the_repair_lifts_the_number_as_it_is_and_never_computes_a_length():
    r = dl.HARDCODED_ASKED_REPAIR
    assert "same number" in r and "exactly where the number stood" in r
    assert "Never work a length out from it" in r and "timeframe conversion" in r and "Change nothing else." in r


@pytest.mark.parametrize("words", [
    "plot it as a line from 0 to 100 with markers",                           # a range, not a threshold
    "on the 5 minute chart, mark the close",                                  # a chart timeframe
    "mark every bar since 2020",                                              # a year
    "a stop 2 ATR under the low",                                             # 2 or less
    "label each bar Stage 1, 2, 3 or 4",                                      # categories, no unit or comparison
    "shade the 4-year presidential cycle",                                    # a cycle
    "add a label at 100%",                                                    # a whole
    "the 3rd bar of the week",                                                # an ordinal
    "make it purple",                                                         # no number at all
])
def test_control_words_that_name_no_tunable_number(words):
    assert dl.asked_numbers(words) == []


def test_control_numbers_the_code_uses_only_for_look_or_arithmetic():
    src = ('//@version=5\nindicator("t", overlay=true)\nx = close[3] * 100\nplot(x, "x", linewidth=4, '
           'color=color.new(color.red, 30))\n')
    for words in ("show it 3 bars back", "keep the last 100 bars", "a width of 4 bars", "fade it to 30%"):
        assert dl.hardcoded_asked("pine", src, words) == [], words


def test_control_a_length_the_length_lint_names_is_said_once():
    src = ("indicator({ name: 'OBV', pane: 'own', inputs: {}, data: [], symbols: [], timeframes: [], "
           "outputs: { e: { type: 'line', label: 'OBV EMA' } },\ncompute(bar) {\n  return { e: bar.ta.ema('close', 20) }\n} })")
    codes = [x.code for x in dl.lints("js", src, "add a 20 EMA of OBV")]
    assert "hardcoded-length" in codes and "hardcoded-asked" not in codes


def test_control_the_formula_lane_and_bad_input_say_nothing():
    assert dl.hardcoded_asked("formula", {"ops": []}, "crosses above 20") == []
    assert dl.hardcoded_asked("formula", "close > 20", "crosses above 20") == []   # a formula's numbers are settings
    assert dl.hardcoded_asked("js", None, "crosses above 20") == []
    assert dl.hardcoded_asked("js", CROSS_20, None) == []
    assert dl.asked_numbers(12) == []
