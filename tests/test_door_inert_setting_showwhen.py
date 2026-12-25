"""(2026-12-22, set n N045) A SWITCH THAT SHOWS OR HIDES A LINE IS A SETTING THAT WORKS.

`door_lints.inert_settings` names the settings a JavaScript program declares and never reads. An output's
`showWhen: '<setting>'` (the chart draws it only while that true/false setting is on) was not counted as a read, so
three working switches were called settings that "change nothing on the chart", the turn's one repair was spent on
them, and a setting no line read was pushed out of the three the finding names. The three output options that name a
setting by a string (`price`, `offset`, `showWhen`: prelude.js `__checkOutputs`) are each a read."""
from api.services import door_lints as dl


def program(inputs: str, outputs: str, body: str = "return { ma: bar.ta.ema('close', bar.input.len) }") -> str:
    return ("indicator({\n  name: 'Average',\n  pane: 'price',\n  inputs: {\n" + inputs + "\n  },\n  outputs: {\n"
            + outputs + "\n  },\n  compute(bar) {\n    " + body + "\n  },\n})\n")


LEN = "    len: { type: 'int', default: 20, label: 'Length' },"
SHOW = "    showMa: { type: 'bool', default: true, label: 'Show the average' },"
WIDTH = "    wid: { type: 'int', default: 2, label: 'Line width' },"
SWITCHED = "    ma: { type: 'line', label: 'Average', showWhen: 'showMa' },"
PLAIN = "    ma: { type: 'line', label: 'Average' },"


def test_a_show_hide_switch_is_not_inert():
    assert dl.inert_settings("js", program(LEN + "\n" + SHOW, SWITCHED)) == []


def test_the_switch_is_read_however_the_option_is_quoted_or_spaced():
    for written in ('showWhen: "showMa"', "showWhen:'showMa'", "showWhen : `showMa`", "showWhen:\n      'showMa'"):
        src = program(LEN + "\n" + SHOW, SWITCHED.replace("showWhen: 'showMa'", written))
        assert written in src and dl.inert_settings("js", src) == [], written


def test_three_switches_on_three_lines_are_all_read():
    inputs = LEN + "".join(f"\n    s{k}: {{ type: 'bool', default: {str(k == 1).lower()}, label: 'Style {k}' }}," for k in (1, 2, 3))
    outputs = "\n".join(f"    l{k}: {{ type: 'line', label: 'Average {k}', showWhen: 's{k}' }}," for k in (1, 2, 3))
    assert dl.inert_settings("js", program(inputs, outputs, "const v = bar.ta.ema('close', bar.input.len); return { l1: v, l2: v, l3: v }")) == []


def test_a_level_and_a_shift_named_by_a_setting_are_still_read():
    inputs = (LEN + "\n    lvl: { type: 'float', default: 70, label: 'Level' },"
              "\n    ahead: { type: 'int', default: 5, label: 'Shift' },\n    back: { type: 'int', default: 3, label: 'Back' },")
    outputs = ("    ma: { type: 'line', label: 'Average', offset: 'ahead' },\n    lag: { type: 'line', label: 'Lag', offset: '-back' },"
               "\n    top: { type: 'hline', price: 'lvl' },")
    assert dl.inert_settings("js", program(inputs, outputs, "const v = bar.ta.ema('close', bar.input.len); return { ma: v, lag: v }")) == []


def test_a_setting_nothing_reads_is_still_found():
    assert dl.inert_settings("js", program(LEN + "\n" + WIDTH, PLAIN)) == ["wid"]
    assert dl.inert_settings("js", program(LEN + "\n" + SHOW, PLAIN)) == ["showMa"]


def test_CONTROL_a_switch_declared_and_named_by_no_output_is_inert():
    # the output names ANOTHER setting: the switch nobody names is the inert one
    inputs = LEN + "\n" + SHOW + "\n    showBand: { type: 'bool', default: false, label: 'Show the band' },"
    assert dl.inert_settings("js", program(inputs, SWITCHED)) == ["showBand"]


def test_CONTROL_the_word_in_a_comment_or_in_the_settings_own_block_is_no_read():
    commented = program(LEN + "\n" + SHOW, PLAIN + "\n    // showWhen: 'showMa' would hide it")
    assert dl.inert_settings("js", commented) == ["showMa"]
    # a setting whose own entry holds the text (an option's words) is not read by it
    own = program(LEN + "\n    mode: { type: 'choice', options: ['showWhen: \\'mode\\'', 'b'], default: 'b', label: 'Mode' },", PLAIN)
    assert dl.inert_settings("js", own) == ["mode"]


def test_with_a_working_switch_and_an_inert_setting_the_inert_one_is_the_one_named():
    src = program(LEN + "\n" + SHOW + "\n" + WIDTH, SWITCHED)
    assert dl.inert_settings("js", src) == ["wid"]
    found = [x for x in dl.lints("js", src, "a 20 EMA I can switch off, with a line width setting") if x.code == "inert-setting"]
    assert len(found) == 1
    assert "Line width" in found[0].sentence and "Show the average" not in found[0].sentence


def test_three_switches_no_longer_push_the_inert_setting_out_of_the_three_named():
    inputs = (LEN + "".join(f"\n    s{k}: {{ type: 'bool', default: true, label: 'Style {k}' }}," for k in (1, 2, 3))
              + "\n" + WIDTH)
    outputs = "\n".join(f"    l{k}: {{ type: 'line', label: 'Average {k}', showWhen: 's{k}' }}," for k in (1, 2, 3))
    src = program(inputs, outputs, "const v = bar.ta.ema('close', bar.input.len); return { l1: v, l2: v, l3: v }")
    found = [x for x in dl.lints("js", src, "an EMA in three styles") if x.code == "inert-setting"]
    assert len(found) == 1 and "Line width" in found[0].sentence and "Style" not in found[0].sentence


def test_CONTROL_a_program_whose_every_setting_is_read_has_no_finding():
    src = program(LEN + "\n" + SHOW, SWITCHED)
    assert [x.code for x in dl.lints("js", src, "a 20 EMA I can switch off")].count("inert-setting") == 0
