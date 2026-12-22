# -*- coding: utf-8 -*-
"""(2026-12-22, set N capability-N070 / N045) the "On the chart:" key says only what a member can check on the chart:
the colour by eye, the colour the program really gives a line, no hidden copies, and no colour when it is not sure."""
import pytest

from api.services import chart_key as ck
from api.services import reply_voice as rv


def program(inputs: str, outputs: str, compute: str) -> str:
    return ("indicator({\n  name: 'Fixture',\n  pane: 'price',\n  inputs: {\n" + inputs + "\n  },\n  data: [],\n"
            "  outputs: {\n" + outputs + "\n  },\n  compute(bar) {\n" + compute + "\n  },\n})\n")


# two averages, each drawn in its own colour setting (the lavender one was "silver")
TWO_LINES = program(
    "    quick: { type: 'int', default: 9, label: 'Quick length' },\n"
    "    quickTint: { type: 'color', default: '#fde047', label: 'Quick colour' },\n"
    "    steadyTint: { type: 'color', default: '#b197fc', label: 'Steady colour' },",
    "    q: { type: 'line', label: 'Quick', color: '#fde047', barColor: true },\n"
    "    s: { type: 'line', label: 'Steady', color: '#b197fc', barColor: true },",
    "    const set = bar.input\n"
    "    const a = bar.ta.ema('close', set.quick)\n"
    "    const b = bar.ta.ema('close', 30)\n"
    "    return {\n"
    "      q: a === null ? null : { value: a, color: set.quickTint },\n"
    "      s: b === null ? null : { value: b, color: set.steadyTint },\n"
    "    }")

# a line whose colour follows its direction, through a helper; declared in a base colour it is never drawn in
DIRECTION = program(
    "    riseTint: { type: 'color', default: '#22c55e', label: 'Rising' },\n"
    "    fallTint: { type: 'color', default: '#ef4444', label: 'Falling' },\n"
    "    restTint: { type: 'color', default: '#8a8f98', label: 'Resting' },",
    "    drift: { type: 'line', label: 'Drift', color: '#3b82f6', barColor: true },",
    "    const cfg = bar.input\n"
    "    const now = bar.ta.sma('close', 30)\n"
    "    const was = bar.past('avg', 1)\n"
    "    bar.set('avg', now)\n"
    "    // which way it leans\n"
    "    const lean = (x, y) => {\n"
    "      let tint = cfg.restTint\n"
    "      if (y !== null) {\n"
    "        tint = x > y ? cfg.riseTint : x < y ? cfg.fallTint : cfg.restTint\n"
    "      }\n"
    "      return tint\n"
    "    }\n"
    "    if (now === null) return { drift: null }\n"
    "    return { drift: { value: now, color: lean(now, was) } }")


def styled(compute: str, outputs: str = "") -> str:
    """One average offered in three line styles, as three outputs; ``compute`` decides which is seen."""
    return program(
        "    look: { type: 'choice', options: ['Solid', 'Dashed', 'Dotted'], default: 'Dashed', label: 'Look' },\n"
        "    wantSolid: { type: 'bool', default: false, label: 'Solid' },\n"
        "    wantDashed: { type: 'bool', default: true, label: 'Dashed' },\n"
        "    wantDotted: { type: 'bool', default: false, label: 'Dotted' },\n"
        "    ink: { type: 'color', default: '#f97316', label: 'Colour' },\n"
        "    ghost: { type: 'color', default: '#00000000', label: 'Hidden colour' },",
        outputs or (
            "    plain: { type: 'line', label: 'Base', color: '#f97316', barColor: true, style: 'solid' },\n"
            "    dash: { type: 'line', label: 'Base (dashed)', color: '#f97316', barColor: true, style: 'dashed' },\n"
            "    dot: { type: 'line', label: 'Base (dotted)', color: '#f97316', barColor: true, style: 'dotted' },"),
        compute)


def test_a_lavender_line_is_purple_never_silver():
    assert ck.js_items(TWO_LINES) == ["yellow line = Quick", "purple line = Steady"]
    line = rv.legend_line("Two averages, each with its own length.", rv.legend_items_js(TWO_LINES))
    assert line == "On the chart: yellow line = Quick; purple line = Steady."


def test_CONTROL_the_fixture_is_the_one_the_old_key_called_silver(monkeypatch):
    monkeypatch.setenv(ck.KEY_ENV, "off")                 # the kill switch: the key as it was
    assert rv.legend_items_js(TWO_LINES) == ["yellow line = Quick", "silver line = Steady"]
    monkeypatch.setenv(ck.KEY_ENV, "on")
    assert rv.legend_items_js(TWO_LINES) == ["yellow line = Quick", "purple line = Steady"]


def test_a_colour_that_comes_from_a_setting_is_that_settings_default():
    src = program(
        "    tint: { type: 'color', default: '#ff9800', label: 'Line colour' },",
        "    m: { type: 'line', label: 'Mid', color: '#2962ff', barColor: true },",
        "    const v = (bar.high + bar.low) / 2\n"
        "    return { m: { value: v, color: bar.input.tint } }")
    assert ck.js_items(src) == ["orange line = Mid"]
    # CONTROL: the same line given no colour of its own is drawn in the one it declares
    plain = src.replace("{ value: v, color: bar.input.tint }", "v")
    assert ck.js_items(plain) == ["blue line = Mid"]


def test_a_setting_picked_apart_by_name_is_still_read():
    src = program(
        "    tint: { type: 'color', default: '#ec4899', label: 'Line colour' },",
        "    m: { type: 'line', label: 'Mid', color: '#2962ff', barColor: true },",
        "    const { tint } = bar.input\n"
        "    return { m: { value: bar.close, color: tint } }")
    assert ck.js_items(src) == ["pink line = Mid"]


def test_a_line_coloured_bar_by_bar_is_named_by_the_colours_it_takes_not_its_base_colour():
    assert ck.js_items(DIRECTION) == ["grey, green or red line = Drift"]
    two = DIRECTION.replace("let tint = cfg.restTint", "let tint = cfg.fallTint").replace(
        "x < y ? cfg.fallTint : cfg.restTint", "cfg.fallTint")
    assert ck.js_items(two) == ["red or green line = Drift"]
    # the base colour (a blue) is never said
    assert "blue" not in " ".join(ck.js_items(DIRECTION) + ck.js_items(two))


def test_an_output_shown_only_while_a_setting_is_on_is_listed_only_when_it_is_on():
    src = styled(
        "    const v = bar.ta.ema('close', 20)\n"
        "    return { plain: v, dash: v, dot: v }",
        "    plain: { type: 'line', label: 'Base', color: '#f97316', showWhen: 'wantSolid' },\n"
        "    dash: { type: 'line', label: 'Base (dashed)', color: '#f97316', showWhen: 'wantDashed' },\n"
        "    dot: { type: 'line', label: 'Base (dotted)', color: '#f97316', showWhen: 'wantDotted' },")
    assert ck.js_items(src) == ["orange line = Base (dashed)"]


def test_a_value_handed_back_only_while_a_setting_is_on_is_listed_only_when_it_is_on():
    src = styled(
        "    const s = bar.input\n"
        "    const v = { value: bar.ta.ema('close', 20), color: s.ink }\n"
        "    return {\n"
        "      plain: s.wantSolid ? v : null,\n"
        "      dash: s.wantDashed ? v : null,\n"
        "      dot: s.wantDotted && v,\n"
        "    }")
    assert ck.js_items(src) == ["orange line = Base (dashed)"]


@pytest.mark.parametrize("compute", [
    # the copies not chosen are drawn clear, picked by a helper called with each style's name
    "    const s = bar.input\n"
    "    const v = bar.ta.ema('close', 20)\n"
    "    const out = { plain: null, dash: null, dot: null }\n"
    "    if (v !== null) {\n"
    "      const one = (k) => ({ value: v, color: s.look.toLowerCase() === k ? s.ink : '#00000000' })\n"
    "      out.plain = one('solid'); out.dash = one('dashed'); out.dot = one('dotted')\n"
    "    }\n"
    "    return out",
    # ...by a helper that hands back all three, read by name
    "    const s = bar.input\n"
    "    const chosen = s.look.toLowerCase()\n"
    "    const all = (len) => {\n"
    "      const v = bar.ta.ema('close', len)\n"
    "      if (v === null) return { plain: null, dash: null, dot: null }\n"
    "      const one = (k) => ({ value: v, color: k === chosen ? s.ink : 'transparent' })\n"
    "      return { plain: one('solid'), dash: one('dashed'), dot: one('dotted') }\n"
    "    }\n"
    "    const a = all(20)\n"
    "    return { plain: a.plain, dash: a.dash, dot: a.dot }",
    # ...and in a colour setting that is clear by default
    "    const s = bar.input\n"
    "    const v = bar.ta.ema('close', 20)\n"
    "    const one = (k) => ({ value: v, color: s.look === k ? s.ink : s.ghost })\n"
    "    return { plain: one('Solid'), dash: one('Dashed'), dot: one('Dotted') }",
])
def test_a_copy_drawn_clear_for_the_default_choice_is_not_on_the_chart(compute):
    assert ck.js_items(styled(compute)) == ["orange line = Base (dashed)"]


def test_a_hidden_or_fully_clear_output_is_never_listed():
    src = program(
        "",
        "    a: { type: 'line', label: 'Shown', color: '#ef5350' },\n"
        "    b: { type: 'line', label: 'Helper', color: '#2962ff', hidden: true },\n"
        "    c: { type: 'line', label: 'Clear', color: '#2962ff00' },\n"
        "    d: { type: 'line', label: 'Never', color: '#2962ff' },",
        "    return { a: bar.close, b: bar.open, c: bar.high, d: null }")
    assert ck.js_items(src) == ["red line = Shown"]


def test_a_copy_a_setting_may_have_switched_off_is_left_out_when_the_setting_cannot_be_read():
    # the choice's default is not written where it can be read: which copy shows is unknown, so none is claimed
    src = styled(
        "    const s = bar.input\n"
        "    const v = bar.ta.ema('close', 20)\n"
        "    const one = (k) => ({ value: v, color: s.look === k ? s.ink : '#00000000' })\n"
        "    return { plain: one('Solid'), dash: one('Dashed'), dot: one('Dotted') }"
    ).replace("default: 'Dashed', ", "default: pickDefault(), ")
    assert ck.js_items(src) == []
    # CONTROL: a line that is clear on some BARS (the data decides, not a setting) is on the chart, in its colour
    seen = styled(
        "    const s = bar.input\n"
        "    const v = bar.ta.ema('close', 20)\n"
        "    return { plain: { value: v, color: bar.close > v ? s.ink : '#00000000' }, dash: null, dot: null }")
    assert ck.js_items(seen) == ["orange line = Base"]


@pytest.mark.parametrize("colour", [
    "bar.close > bar.open ? heat(bar.volume) : '#ef5350'",        # a colour worked out by a function the door has not got
    "'rgba(' + Math.round(bar.close) + ',0,0,1)'",                 # a colour built from the bar
    "shades[bar.index % 4]",                                       # a colour looked up
])
def test_a_colour_that_cannot_be_read_for_certain_is_named_without_a_colour(colour):
    src = program("", "    h: { type: 'line', label: 'Heat', color: '#2962ff', barColor: true },",
                  "    return { h: { value: bar.close, color: " + colour + " } }")
    assert ck.js_items(src) == ["line = Heat"]
    assert rv.legend_line("It follows the close.", rv.legend_items_js(src)) == "On the chart: line = Heat."


def test_a_line_that_takes_more_colours_than_a_reader_can_hold_is_named_without_one():
    src = program("", "    h: { type: 'line', label: 'Phase', color: '#2962ff', barColor: true },",
                  "    const p = bar.index % 4\n"
                  "    const c = p === 0 ? '#ef5350' : p === 1 ? '#22c55e' : p === 2 ? '#2962ff' : '#ff9800'\n"
                  "    return { h: { value: bar.close, color: c } }")
    assert ck.js_items(src) == ["line = Phase"]


def test_CONTROL_a_plain_red_line_still_reads_red():
    src = program("", "    r: { type: 'line', label: 'Stop', color: '#ef5350' },", "    return { r: bar.low }")
    assert ck.js_items(src) == ["red line = Stop"]
    assert rv.legend_line("The stop trails the low.", rv.legend_items_js(src)) == "On the chart: red line = Stop."


def test_CONTROL_a_build_with_nothing_special_reads_as_it_always_did(monkeypatch):
    src = program(
        "    n: { type: 'int', default: 20, label: 'Length' },",
        "    mid: { type: 'line', label: 'Midline', color: '#FF9800' },\n"
        "    up: { type: 'marker', label: 'Signal', color: 'aqua', shape: 'arrowUp' },\n"
        "    vol: { type: 'histogram', label: 'Volume', color: '#26a69a' },\n"
        "    floor: { type: 'hline', label: 'Floor', color: '#ef5350', price: 30 },\n"
        "    note: { type: 'value', label: 'Reading' },\n"
        "    bare: { type: 'line' },",
        "    const m = bar.ta.sma('close', bar.input.n)\n"
        "    return { mid: m, up: m !== null && bar.close > m, vol: bar.volume, note: m }")
    now = rv.legend_items_js(src)
    assert now == ["orange line = Midline", "aqua marker = Signal", "teal histogram = Volume", "red level = Floor"]
    monkeypatch.setenv(ck.KEY_ENV, "off")
    assert rv.legend_items_js(src) == now


# ── the writer's own word ────────────────────────────────────────────────────────────────────────────────────────────

GAUGE = program("", "    g: { type: 'line', label: 'Gauge', color: '#26a69a' },\n"
                    "    w: { type: 'line', label: 'Wall', color: '#b197fc' },",
                "    return { g: bar.close, w: bar.high }")


def test_the_key_agrees_with_the_writers_own_fair_word_for_the_colour():
    assert ck.js_items(GAUGE) == ["teal line = Gauge", "purple line = Wall"]
    said = ["The gauge is a green line and the wall is a violet line above it."]
    assert ck.js_items(GAUGE, said) == ["green line = Gauge", "violet line = Wall"]
    turns = [{"role": "member", "text": "a silver gauge"}, {"role": "assistant", "text": said[0]}]
    assert rv.legend_items_js(GAUGE, turns) == ["green line = Gauge", "violet line = Wall"]


def test_CONTROL_a_word_that_is_not_fair_for_the_colour_is_never_taken():
    # the writer called the purple one silver and the teal one blue: the key says what a member sees
    assert ck.js_items(GAUGE, ["The gauge is a blue line and the wall is a silver line."]) == [
        "teal line = Gauge", "purple line = Wall"]
    # a member's word is not the writer's, and UCT's own earlier key is not the writer's either
    grey = program("", "    s: { type: 'line', label: 'Slow', color: '#9ca3af' },", "    return { s: bar.close }")
    assert ck.js_items(grey, ["On the chart: silver line = Slow."]) == ["grey line = Slow"]
    assert rv.legend_items_js(grey, [{"role": "member", "text": "make it silver"}]) == ["grey line = Slow"]
    # CONTROL: the writer's own word for it is taken
    assert ck.js_items(grey, ["A silver line tracks the slow average."]) == ["silver line = Slow"]


def test_the_word_said_about_this_output_wins_over_a_newer_word_about_another():
    src = program("", "    a: { type: 'line', label: 'Floor', color: '#26a69a' },\n"
                      "    b: { type: 'line', label: 'Lid', color: '#089981' },",
                  "    return { a: bar.low, b: bar.high }")
    said = ["The Floor is drawn in teal.", "The Lid is the green one."]
    assert ck.js_items(src, said) == ["teal line = Floor", "green line = Lid"]


def test_an_edit_lists_only_what_is_new_in_the_same_words():
    before = GAUGE
    after = GAUGE.replace("label: 'Wall'", "label: 'Ceiling'")
    turns = [{"role": "assistant", "text": "The gauge is a green line."}]
    old = set(rv.legend_items_js(before, turns))
    assert [i for i in rv.legend_items_js(after, turns) if i not in old] == ["purple line = Ceiling"]


# ── the colour word, by eye ──────────────────────────────────────────────────────────────────────────────────────────

FAMILIES = [
    ("#ff0000", "red"), ("#ef5350", "red"), ("#f23645", "red"), ("#d32f2f", "red"),
    ("#ff9800", "orange"), ("#f97316", "orange"), ("#ffa500", "orange"),
    ("#ffeb3b", "yellow"), ("#facc15", "yellow"), ("#ffd700", "yellow"),
    ("#22c55e", "green"), ("#4caf50", "green"), ("#00e676", "green"), ("#84cc16", "green"), ("#a5d6a7", "green"),
    ("#26a69a", "teal"), ("#089981", "teal"), ("#008080", "teal"),
    ("#00bcd4", "aqua"), ("#00ffff", "aqua"), ("#22d3ee", "aqua"),
    ("#2962ff", "blue"), ("#2196f3", "blue"), ("#3b82f6", "blue"), ("#0000ff", "blue"), ("#1e3a8a", "blue"),
    ("#6366f1", "blue"), ("#90caf9", "blue"),
    ("#a78bfa", "purple"), ("#b197fc", "purple"), ("#8b5cf6", "purple"), ("#9c27b0", "purple"), ("#673ab7", "purple"),
    ("#c084fc", "purple"), ("#c4b5fd", "purple"), ("#800080", "purple"),
    ("#e91e63", "pink"), ("#ec4899", "pink"), ("#f472b6", "pink"), ("#ffc0cb", "pink"),
    ("#795548", "brown"), ("#b45309", "brown"), ("#800000", "maroon"),
    ("#9ca3af", "grey"), ("#787b86", "grey"), ("#c0c0c0", "grey"), ("#64748b", "grey"), ("#94a3b8", "grey"),
    ("#b2b5be", "grey"), ("#808080", "grey"),
    ("#ffffff", "white"), ("#f5f5f5", "white"), ("#000000", "black"), ("#131722", "black"),
]


@pytest.mark.parametrize("colour,word", FAMILIES)
def test_a_colour_is_named_by_its_family(colour, word):
    assert ck.family(colour) == word
    assert ck.family(colour.upper()) == word
    assert ck.colour_word(colour) == word
    assert rv._hex_name(colour) == word                   # the Pine key names a hex the same way


def test_a_colour_with_a_hue_is_never_grey_and_a_grey_never_has_one():
    hued = [c for c, w in FAMILIES if w not in ("grey", "white", "black")]
    assert len(FAMILIES) >= 24 and len(hued) >= 24
    assert not [c for c in hued if ck.family(c) in ("grey", "white", "black", "silver")]
    # every word the key can say for a hex is one a writer may also use for it
    assert {w for _, w in FAMILIES} <= set(ck.FAIR_WORDS)
    assert all(fam in fair for fam, fair in ck.FAIR_WORDS.items())


def test_colour_forms_and_what_is_no_colour():
    assert ck.family("#a8f") == "purple" and ck.family("#a78bfa80") == "purple"
    assert ck.family("rgb(167, 139, 250)") == "purple" and ck.family("rgba(239,83,80,0.4)") == "red"
    assert ck.family("purple-ish") == "" and ck.family(None) == ""
    assert ck.colour_word("#a78bfa00") == "" and ck.colour_word("rgba(1,2,3,0)") == ""     # fully clear: no colour
    assert ck.colour_word("aqua") == "aqua" and ck.colour_word("chartreuse-ish") == ""


def test_the_pine_key_names_a_hex_by_eye_too():
    src = ('//@version=5\nindicator("x")\nplot(ta.sma(close, 20), "Slow", color=#a78bfa)\n'
           'plot(ta.sma(close, 5), "Fast", color=color.red)\n')
    assert rv.legend_items(src) == ["purple line = Slow", "red line = Fast"]


def test_it_never_raises():
    for bad in (None, 7, "", "indicator({", "indicator({ outputs: { a: { type: 'line', label: 'A', color: '#fff' } }",
                "outputs: { a: { label: 'A', color: '#ef5350' } }, compute(bar) { return { a: a } }",
                "outputs: { a: { label: 'A', color: '#ef5350' } }, compute(bar) { const f = () => f(); return { a: f() } }"):
        assert isinstance(ck.js_items(bad), list)
    assert ck.said_texts("x") == [] and ck.said_texts([{"role": "assistant"}, 3]) == []
