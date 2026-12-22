"""(2026-12-21, triage theme 4 item 3, set d multi_timeframe-D001) a "without repainting" ask over a build that reads a
higher timeframe gets one sentence saying how those values are read, taken from the code. Positives and controls."""
from api.services import closed_bar_note as note
from api.services import reply_claims

ASK = ("On my 15 minute chart show the 60 minute 20 EMA and the daily 10 EMA, both without repainting, and colour the "
       "candles green only when price is above both")
JS = """indicator({
  name: 'HTF EMAs',
  pane: 'price',
  inputs: {
    tf1: { type: 'choice', options: ['60', '120', '240'], default: '60', label: 'Intraday timeframe' },
    len1: { type: 'int', default: 20, label: 'Intraday EMA length' },
  },
  timeframes: ['60', '120', '240', 'D'],
  outputs: { e1: { type: 'line', label: 'Intraday EMA' }, e2: { type: 'line', label: 'Daily EMA' } },
  compute(bar) {
    const a = bar.tfTa(bar.input.tf1, 'ema', 'close', bar.input.len1)
    const b = bar.tfTa('D', 'ema', 'close', 10)
    return { e1: a, e2: b }
  },
})"""
#: what the graded replies said: the candle colour only
REPLY = ("The purple line is the 20 EMA of 60-minute bars and the yellow line is the 10 EMA of daily bars. With \"No "
         "repaint (finished bars only)\" on, the newest candle stays uncoloured until it closes. That setting applies to "
         "the candle colour only. Want an alert?")
SAID = "UCT's check: the 60-minute and daily values are each read from that timeframe's last closed bar, never the bar still forming."


def test_a_no_repaint_ask_over_higher_timeframe_reads_is_answered_from_the_code():
    assert note.line(ASK, "js", JS, REPLY) == SAID
    assert reply_claims.DOOR_LINE.search(SAID)          # UCT's own sentence: never judged or trimmed as the writer's
    out = note.with_note(REPLY, ASK, "js", JS)
    assert out.endswith(SAID) and note.with_note(out, ASK, "js", JS) == out      # once


def test_one_timeframe_and_a_plain_tf_read():
    one = JS.replace("const b = bar.tfTa('D', 'ema', 'close', 10)", "const b = bar.tf('W', 'close')")
    assert note.line("the weekly close, closed bars only", "js", one, "") == SAID.replace("60-minute and daily values are each", "60-minute and weekly values are each")
    only = "indicator({ timeframes: ['W'], outputs: { w: { type: 'line', label: 'Weekly close' } }, compute(bar) { return { w: bar.tf('W', 'close') } } })"
    assert note.line("does this repaint?", "js", only, "") == "UCT's check: the weekly values are read from that timeframe's last closed bar, never the bar still forming."


def test_CONTROL_an_ask_that_is_not_about_repainting_says_nothing():
    for ask in ("show the 60 minute 20 EMA and the daily 10 EMA", "add the 240 minute 50 EMA as a third line",
                "mark a confirmed breakout over the weekly high", "paint the candles green"):
        assert note.line(ask, "js", JS, REPLY) is None, ask


def test_CONTROL_a_reply_that_already_says_it_gains_nothing():
    for said in ("Each uses only the last closed 60-minute bar or the last finished day, so its value never changes.",
                 "Neither repaints: each uses only closed periods."):
        assert note.line(ASK, "js", JS, said) is None and note.with_note(said, ASK, "js", JS) == said
    # a settings list that names a "confirmed-candles setting" and a timeframe setting has not said it
    listed = "You can change the Intraday timeframe, the Upper timeframe and the confirmed-candles setting."
    assert note.line(ASK, "js", JS, listed) == SAID


def test_CONTROL_a_build_with_no_higher_timeframe_read_or_a_forming_one_says_nothing():
    plain = "indicator({ outputs: { e: { type: 'line', label: 'EMA' } }, compute(bar) { return { e: bar.ta.ema('close', 20) } } })"
    assert note.line(ASK, "js", plain, REPLY) is None
    forming = JS.replace("return { e1: a, e2: b }", "const days = bar.intrabars('D', 'close')\n    return { e1: a, e2: b }")
    assert note.line(ASK, "js", forming, REPLY) is None
    unread = JS.replace("bar.tfTa('D', 'ema', 'close', 10)", "bar.tfTa(pick(), 'ema', 'close', 10)")
    assert note.line(ASK, "js", unread, REPLY) is None        # a timeframe this cannot read off the source
    assert note.line(ASK, "pine", 'x = request.security(syminfo.tickerid, "D", close)', REPLY) is None


def test_CONTROL_another_lane_says_nothing():
    patch = {"ops": [{"op": "create", "outputs": [{"key": "w", "tree": {"type": "tf", "value": "W", "args": [
        {"type": "series", "name": "close"}]}}]}]}
    assert note.line("weekly 10 EMA without repainting", "formula", patch, "") is None


def test_the_switch_turns_it_off(monkeypatch):
    monkeypatch.setenv(note.NOTE_ENV, "off")
    assert note.line(ASK, "js", JS, REPLY) is None and note.with_note(REPLY, ASK, "js", JS) == REPLY


# ------------------------------------------------------------------------------------ the door's own turn says it

from tests.test_p2_truth_server import conv, empty_view  # noqa: E402,F401 -- fixture by name
from tests.test_p2x_truth_converse import clean_env  # noqa: E402,F401 -- fixture by name
from tests.test_picture_script_lanes import js_writes, model  # noqa: E402,F401 -- fixture by name
from tests.test_script_conversation import lane  # noqa: E402,F401 -- fixture by name

PROGRAM = """indicator({
  name: 'HTF EMAs',
  pane: 'price',
  inputs: {
    len1: { type: 'int', default: 20, min: 1, max: 500, label: '60-minute EMA length' },
    len2: { type: 'int', default: 10, min: 1, max: 500, label: 'Daily EMA length' },
  },
  data: [],
  symbols: [],
  timeframes: ['60', 'D'],
  outputs: {
    e1: { type: 'line', label: '60-minute EMA', color: '#a78bfa' },
    e2: { type: 'line', label: 'Daily EMA', color: '#facc15' },
  },
  compute(bar) {
    const a = bar.tfTa('60', 'ema', 'close', bar.input.len1)
    const b = bar.tfTa('D', 'ema', 'close', bar.input.len2)
    return { e1: a, e2: b }
  },
})"""
WRITTEN = ("A purple line is the 20 EMA of 60-minute bars and a yellow line is the 10 EMA of daily bars. Both lengths "
           "can be changed in the settings.")


def turn(conv, model, words):  # noqa: F811
    model([js_writes(PROGRAM, WRITTEN)] * 3)
    return conv.converse(words, user_id="u1", view=empty_view(0), chart={"sym": "AMD", "tf": "15"}, admin=True,
                         accepts=["note.by", "offer", "script", "js"])


def test_the_javascript_turn_adds_the_sentence_to_a_no_repaint_ask(conv, clean_env, model, lane):  # noqa: F811
    r = turn(conv, model, "show the 60 minute 20 EMA and the daily 10 EMA, both without repainting")
    assert r["ok"] and r["turn"] == "js", r.get("gate")
    assert SAID in r["reply"]


def test_CONTROL_the_same_turn_without_the_no_repaint_words_is_as_written(conv, clean_env, model, lane):  # noqa: F811
    r = turn(conv, model, "show the 60 minute 20 EMA and the daily 10 EMA")
    assert r["ok"] and r["turn"] == "js", r.get("gate")
    assert "last closed bar" not in r["reply"]
