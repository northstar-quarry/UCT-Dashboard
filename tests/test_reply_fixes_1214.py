"""(2026-12-14, set d bundle 2 shortfalls on PASSING ideas) reply lines that repeated or misnamed what the member gave."""
from api.services import script_js_conversation as sjs


# ---- (2026-12-14) "Numbers I chose" never lists a number the member gave: signed, or a turn earlier ----
from api.services import reply_voice  # noqa: E402

JS_SRC = ("indicator({ name: 'x', inputs: { lower: { label: 'Lower level', default: -1 }, len: { label: 'Length', "
          "default: 14 } }, outputs: { a: {} }, compute(bar) { return { a: bar.close } } })")


def test_a_signed_number_the_member_gave_is_not_listed_as_chosen():
    assert reply_voice.unstated_settings(JS_SRC, "draw it with a lower level at -1", "", "js") == ["Length 14"]


def test_a_number_from_the_members_earlier_turn_is_not_listed_as_chosen():
    turns = [{"role": "member", "text": "RSI with length 14 please"}, {"role": "assistant", "text": "Which levels?"}]
    assert reply_voice.unstated_settings(JS_SRC, "ok the first one", "", "js", turns) == ["Lower level -1"]


def test_CONTROL_an_assistants_number_is_still_listed():
    turns = [{"role": "assistant", "text": "I could use a longer one."}]
    assert reply_voice.unstated_settings(JS_SRC, "go", "", "js", turns) == ["Lower level -1", "Length 14"]


def test_an_assistants_number_said_on_an_earlier_turn_is_not_listed_again():
    # (2026-12-21, triage #7) the conversation has already said it: the line names only what is new to the member
    turns = [{"role": "assistant", "text": "I could use 14."}]
    assert reply_voice.unstated_settings(JS_SRC, "go", "", "js", turns) == ["Lower level -1"]


# ---- (2026-12-14) the drawing-cap note: never twice, and by the setting's label ----
CAP_SRC = ("indicator({ name: 'x', inputs: { maxLive: { label: 'Boxes kept', default: 3 } }, outputs: {}, "
           "compute(bar) { if (s.boxes.length > bar.input.maxLive) bar.remove(s.boxes.shift()) } })")


def test_a_reply_that_says_the_cap_is_not_told_it_again():
    said = "It draws a box per base and keeps the newest 3 boxes."
    assert sjs.with_drawing_cap_note(said, CAP_SRC) == said


def test_the_note_names_the_settings_label_not_its_code_name():
    out = sjs.with_drawing_cap_note("It draws a box per base.", CAP_SRC)
    assert "(setting: Boxes kept)" in out and "maxLive" not in out


# ⭐⭐ (2026-12-16, dev asks J012, J026 and J025) a number given in words, or inside a range the member gave, is the member's
WORDS_SRC = """indicator({ name: 'x', pane: 'price',
  inputs: {
    mult: { type: 'float', default: 2, label: 'Volume multiple' },
    weeks: { type: 'int', default: 3, label: 'Tight weeks in a row' },
    e3: { type: 'int', default: 30, label: 'EMA 3 length' },
    look: { type: 'int', default: 55, label: 'Lookback' },
  },
  outputs: { a: { type: 'line' } }, compute(bar) { return { a: bar.close } } })"""


def test_a_number_given_as_a_word_is_not_one_i_chose():
    got = reply_voice.unstated_settings(WORDS_SRC, "entries on volume twice its average, three weeks in a row", "", "js")
    assert got == ["EMA 3 length 30", "Lookback 55"]


def test_a_number_inside_a_range_the_member_gave_is_not_one_i_chose():
    got = reply_voice.unstated_settings(WORDS_SRC, "a ribbon of 8 EMAs from 10 to 80", "", "js")
    assert got == ["Volume multiple 2", "Tight weeks in a row 3"]


def test_a_number_with_a_unit_letter_is_read_as_given():
    assert "Volume multiple 2" not in reply_voice.unstated_settings(WORDS_SRC, "volume at 2x average", "", "js")
