"""⭐⭐ (2026-12-21, every saved rig follow-up replayed through `carried_intent`) A FOLLOW-UP THAT CHANGES THE INDICATOR ON
SCREEN STAYS AN EDIT (`followup_edits`).

635 of 7,747 follow-ups sent with a working script were read as a NEW indicator: the script was dropped and written
again from the conversation, so what the member did not name came back different. Each misread shape is a positive
here, in words of this file's own; each is NEW with the switch off, so the rule is what reads it. The controls are
requests that must STAY new after a build: an indicator asked for by that word, a pasted script, the words that go with
a picture, and first asks of their own typed after another script."""
from __future__ import annotations

import pytest

from api.services import definition_conversation as dc
from api.services import followup_edits as fe

CHART = {"sym": "AAPL", "tf": "D"}


def _js(name: str, inputs: str, outputs: str, body: str = "return {}") -> dict:
    source = ("indicator({\n  name: '%s',\n  pane: 'own',\n  inputs: {\n%s\n  },\n  outputs: {\n%s\n  },\n"
              "  compute(bar) {\n    %s\n  },\n})\n" % (name, inputs, outputs, body))
    return {"lane": "js", "source": source, "name": name}


#: a script whose words are none of the follow-ups' ("make the stop distance ..." names nothing it declares)
ABSORB = _js("Quiet accumulation sessions",
             "    mult: { type: 'float', default: 1.5, min: 0.1, max: 10, label: 'Turnover multiple' },",
             "    hit: { type: 'marker', label: 'Quiet session', position: 'belowBar', shape: 'circle', color: '#26a69a' },",
             "const m = bar.input.mult\n    return { hit: m > 1 }")
ADL = _js("Accumulation line",
          "    len: { type: 'int', default: 20, min: 1, max: 500, label: 'Mean length' },",
          "    adl: { type: 'line', label: 'ADL', color: '#42a5f5' },\n    avg: { type: 'line', label: 'ADL mean', color: '#ffa726' },",
          "const adl = bar.state.adl || 0\n    return { adl: adl, avg: bar.ta.sma('adl', bar.input.len) }")
REGIMES = _js("Momentum regime map",
              "    len: { type: 'int', default: 14, min: 1, max: 200, label: 'RSI length' },",
              "    r: { type: 'line', label: 'RSI', color: '#7e57c2' },",
              "return { r: bar.ta.rsi('close', bar.input.len) }")
ANCHORED = _js("NVDA vs SMH since anchor",
               "    anchor: { type: 'string', default: '2026-06-01', label: 'Anchor' },",
               "    rel: { type: 'line', label: 'Relative return', color: '#26c6da' },",
               "const a = bar.input.anchor\n    return { rel: a ? 1 : null }")
FLOOR_PIVOTS = _js("Floor levels P2/P3/Q2/Q3",
                   "    show: { type: 'bool', default: true, label: 'Show outer pair' },",
                   "    p2: { type: 'line', label: 'P2', color: '#ef5350' },\n    q2: { type: 'line', label: 'Q2', color: '#66bb6a' },\n"
                   "    p3: { type: 'line', label: 'P3', color: '#b71c1c' },\n    q3: { type: 'line', label: 'Q3', color: '#1b5e20' },",
                   "return { p2: bar.high, q2: bar.low, p3: bar.high, q3: bar.low }")
RS_LINE = _js("RS vs QQQ",
              "    bench: { type: 'string', default: 'QQQ', label: 'Benchmark' },",
              "    rs: { type: 'line', label: 'RS', color: '#42a5f5' },",
              "return { rs: bar.close / bar.security(bar.input.bench, 'close') }")
CHANNEL = _js("Price channel 30",
              "    len: { type: 'int', default: 30, min: 1, max: 500, label: 'Channel length' },",
              "    top: { type: 'line', label: 'Top band', color: '#9e9e9e' },\n    bot: { type: 'line', label: 'Bottom band', color: '#9e9e9e' },",
              "return { top: bar.ta.highest('high', bar.input.len), bot: bar.ta.lowest('low', bar.input.len) }")

#: (words, the script on screen, the rule that reads them)
EDITS = [
    # "make the ...": a definite thing, so one that is there, whatever the script calls it
    ("make the stop distance 1.25%", ABSORB, "makes_the"),
    ("make the fast and slow guide lines 60 and -60", ABSORB, "makes_the"),
    ("make the higher timeframe weekly", ABSORB, "makes_the"),
    # ...and with "a new <moment of price>" inside it, which says nothing of a new indicator
    ("make the top band go lime on bars that print a new 30 bar high, else leave it silver", CHANNEL, "makes_the"),
    # "that" as the verb's object, and a PART called separate
    ("move that into a separate pane below the candles", ABSORB, "verb_that"),
    # the opening verb's object is the script's own word
    ("colour ADL blue above its mean and orange beneath", ADL, "own_word"),
    ("default the anchor to the first session of the current quarter", ANCHORED, "own_word"),
    ("show the regime name in a label on the newest bar", REGIMES, "own_word"),
    # a short label the script declares, said back as written
    ("tint the area between P2 and Q2 very faintly please", FLOOR_PIVOTS, "own_label"),
    ("put a 10 week mean on top of the RS line", RS_LINE, "own_label"),
    ("flag where RS prints a new 90 day high", RS_LINE, "own_label"),
    # goes on from what is there, or judges it
    ("tint the bar on those quiet stretches aqua too", REGIMES, "too"),
    ("too busy. leave anything that moved under 2% in its usual colour", ABSORB, "too"),
    # everything that is drawn
    ("round everything to 2 decimals", ABSORB, "everything"),
]

#: one more of a part: read by `without_part_phrases`, then by the door's ordinary reads
ONE_MORE = [
    ("add a second one at 40 with the same colours", CHANNEL),
    ("and a second one when it drops back under 30", REGIMES),
    ("add a second condition variant that ignores turnover, drawn as tiny silver dots", ABSORB),
]


@pytest.mark.parametrize("words,prior,rule", EDITS)
def test_a_follow_up_that_changes_the_script_is_an_edit(words, prior, rule, monkeypatch):
    names, own = dc._script_vocabulary(prior)
    assert dc._plainly_edits_it(words, prior, names, own, CHART, frozenset()), words
    assert dc.carried_intent(words, prior, CHART) == dc.CARRIED_EDIT, words
    monkeypatch.setenv(fe.ENV, "off")
    assert dc.carried_intent(words, prior, CHART) == dc.CARRIED_NEW, words     # the rule is what reads it


@pytest.mark.parametrize("words,prior,rule", EDITS)
def test_each_shape_is_read_by_its_own_rule(words, prior, rule):
    names, own = dc._script_vocabulary(prior)
    titles, captions = dc._script_strings(prior["source"])
    assert fe.plainly_an_edit(words, names | own, " | ".join([prior["name"]] + titles + captions), names) == rule


@pytest.mark.parametrize("words,prior", ONE_MORE)
def test_one_more_of_a_part_is_an_edit(words, prior, monkeypatch):
    assert dc.carried_intent(words, prior, CHART) == dc.CARRIED_EDIT, words
    monkeypatch.setenv(fe.ENV, "off")
    assert dc.carried_intent(words, prior, CHART) == dc.CARRIED_NEW, words


def test_a_new_look_with_no_object_of_its_own_is_an_edit():
    # (read as an edit by the ordinary reads beside most scripts; the rule holds it beside every script)
    for words in ("show as a share of the mean", "plot them as a histogram", "now display it as columns"):
        assert fe.plainly_an_edit(words) == "show_as", words
        assert dc.carried_intent(words, ABSORB, CHART) == dc.CARRIED_EDIT, words
    assert fe.plainly_an_edit("show a share of the mean as columns") is None


PASTED = """//@version=6
indicator("Keltner squeeze", overlay=true)
len = input.int(20, "Length")
basis = ta.ema(close, len)
plot(basis, "Basis", color=color.orange)
"""


@pytest.mark.parametrize("words,prior", [
    # an indicator asked for by that word, whatever else the words hold
    ("now build me a separate RSI indicator", ABSORB),
    ("now build me a separate RSI indicator", REGIMES),
    ("make a new 20 day high indicator", CHANNEL),
    ("add a second indicator for the RS line in a new pane", RS_LINE),
    ("start over: mark where RS prints a new 90 day high", RS_LINE),
    # the words that go with a picture of another indicator, and a script pasted whole
    ("recreate this indicator", ABSORB),
    ("build what this picture shows", CHANNEL),
    (PASTED, ABSORB),
    (PASTED, CHANNEL),
    # first asks of their own, typed after another script: "a new high" is a NEW cue unless the words plainly edit
    ("Draw the accumulation/distribution line with a 25-day mean and flag when it reaches a new high ahead of price", CHANNEL),
    ("Flag every weekly close at a new 26-week high", ABSORB),
    ("Flag sessions where the RS line sits at a new all-time high", ABSORB),
    ("Plot the 26-week high line and the percent below it as a separate pane output", RS_LINE),
    # ...a word the script uses is not its object after a verb that also builds, or further on in the sentence
    ("Show RSI on the hourly, daily and weekly charts as three lines in one pane", REGIMES),
    ("A table in the corner listing ATR, the regime of the index and the gap to the 50-day average in percent", REGIMES),
    ("Show two position sizes side by side, one stopped at the anchor bar's low and one at the session VWAP", ANCHORED),
    ("Show a monthly seasonality table with the mean return and the hit rate for each calendar month", ADL),
])
def test_a_request_of_its_own_stays_new(words, prior):
    assert dc.carried_intent(words, prior, CHART) == dc.CARRIED_NEW, words


def test_a_name_the_door_answers_itself_is_not_made_an_edit_by_make_the(monkeypatch):
    names, own = dc._script_vocabulary(ABSORB)
    words = "make the squeeze study with its dots"
    assert fe.plainly_an_edit(words) == "makes_the"
    assert dc._plainly_edits_it(words, ABSORB, names, own, CHART, frozenset())
    monkeypatch.setattr(dc, "door_answers_by_name", lambda *a, **k: True)      # a built-in or a held name, asked for
    assert not dc._plainly_edits_it(words, ABSORB, names, own, CHART, frozenset())
    # ...and only "make the ..." is left to that read: the script's own word stays its edit
    assert dc._plainly_edits_it("default the anchor to the first session of the year", ANCHORED,
                                *dc._script_vocabulary(ANCHORED), CHART, frozenset())


def test_the_part_phrases_alone():
    # a part called new, separate or second, in a sentence that opens by adding
    assert "second" not in fe.without_part_phrases("add a second condition without volume")
    assert "second" not in fe.without_part_phrases("and a second one at 40")
    assert "separate" not in fe.without_part_phrases("put it in a separate pane")
    # ...never where the sentence opens by building, unless the words plainly edit
    assert fe.without_part_phrases("plot the gap in a separate pane") == "plot the gap in a separate pane"
    assert "separate" not in fe.without_part_phrases("plot the gap in a separate pane", True)
    # a moment of price only when the words plainly edit
    assert fe.without_part_phrases("mark a new 52 week high") == "mark a new 52 week high"
    assert "new" not in fe.without_part_phrases("mark a new 52 week high", True)
    # an indicator asked for by that word is never blanked; neither is anything with the switch off or not text
    assert fe.without_part_phrases("add a second indicator in a separate pane", True) == "add a second indicator in a separate pane"
    assert fe.without_part_phrases(None, True) is None


def test_the_rules_never_read_an_indicator_asked_for_by_that_word(monkeypatch):
    assert fe.plainly_an_edit("make the same thing as a separate indicator") is None
    assert fe.plainly_an_edit("round everything and build an oscillator from it") is None
    assert fe.plainly_an_edit("") is None and fe.plainly_an_edit(None) is None
    monkeypatch.setenv(fe.ENV, "off")
    assert fe.plainly_an_edit("round everything to 2 decimals") is None
    assert fe.without_part_phrases("and a second one at 40") == "and a second one at 40"


@pytest.mark.parametrize("words,vocabulary,names,declared", [
    ("show RSI on three timeframes", {"rsi"}, {"rsi"}, "RSI"),                         # a bare word after a verb that builds
    ("show the range of the last five sessions", {"range"}, set(), "Range length"),   # not a word of its NAME
    ("mark days where volume doubles", {"day", "volume"}, {"day"}, "Day count"),      # words of every chart
    ("colour candles lime when volume doubles", {"candle", "volume"}, {"candle"}, "Candle heat"),
    ("hide volume on days before earnings", {"day", "volume"}, set(), "Volume"),
    ("show two counts next to each other", {"count"}, {"count"}, "Bar count"),        # a number brings in something new
    ("plot a breakout count under the chart", {"count"}, {"count"}, "Bar count"),     # "a ..." brings in something new
    ("we want US sessions marked", set(), set(), "US session"),                       # two capitals that are a word
    ("the RS rating of every sector in a table", set(), set(), "RS"),                 # a label with no opening change
    ("mark every bar that is too wide for me to read", set(), set(), ""),             # "too" inside the sentence
    ("show sessions that in hindsight were tops", set(), set(), ""),                  # "that" after a noun
])
def test_what_no_rule_reads(words, vocabulary, names, declared):
    assert fe.plainly_an_edit(words, vocabulary, declared, names) is None, words
