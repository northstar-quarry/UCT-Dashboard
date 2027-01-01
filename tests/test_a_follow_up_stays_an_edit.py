"""(2026-12-23) A FOLLOW-UP THAT GOES ON FROM THE CONVERSATION STAYS AN EDIT OF THE CARRIED SCRIPT
(`definition_conversation.unplaced_goes_on`), AND "FORGET THE <PART>" TAKES IT AWAY (`edit_preserve.takes_away`).

1. While a script is carried, a follow-up that nothing else placed fell to `_whole_request` and was read as a NEW
   indicator: the door dropped the carried script, the writer got no current script and no edit task, only the last six
   conversation rows, rebuilt from them and lost what the member had asked before; no after-edit check ran, since each
   needs the prior script, and the rebuild was not in the turn's routes. The same fallback also reads a FIRST ASK typed
   with another script open, so "no sign of a new indicator" is not enough: the script stays only on a POSITIVE sign that
   the words go on from the conversation (a question to the writer about the build, an opening that answers the last
   turn, words that bring something back, an opening that changes one of its rules, "that <word the member said>").
   The routes now say `carried_new` and `unplaced_kept_edit`. ``DOOR_UNPLACED_IS_EDIT=off`` restores master.
2. "forget / ditch / scrap / kill / nix / no need for / don't need the" take something away, so the edit-lost repair no
   longer puts back a setting the member dropped with its part. A reminder ("don't forget to ...") and "forgot" take
   nothing away. ``DOOR_FORGET_TAKES=off`` restores master.

Every fixture is the file's own writing. No network; the model is a stub."""
from __future__ import annotations

import pytest

from api.services import definition_conversation as dc
from api.services import edit_preserve as ep
from api.services import script_conversation as sc
from api.services import script_js_conversation as sjs

CHART = {"sym": "AAPL", "tf": "D"}

BREAKOUT = """indicator({
  name: 'Inside day breakout lines',
  pane: 'price',
  inputs: {
    lineLen: { type: 'int', default: 10, min: 1, max: 100, label: 'Line length (bars)' },
    tint: { type: 'color', default: '#a78bfa', label: 'Line colour' },
  },
  outputs: {
    hi: { type: 'line', label: 'Inside high', color: '#a78bfa' },
    lo: { type: 'line', label: 'Inside low', color: '#a78bfa' },
    mark: { type: 'marker', label: 'Inside day', position: 'aboveBar', shape: 'diamond', color: '#facc15' },
  },
  compute(bar) {
    const inside = bar.high < bar.past('high', 1) && bar.low > bar.past('low', 1)
    return { hi: inside ? bar.high : null, lo: inside ? bar.low : null, mark: inside }
  },
})
"""
PRIOR = {"lane": "js", "source": BREAKOUT, "name": "Inside day breakout lines"}

#: (words, the member's earlier asks, the rule): follow-ups that go on from the conversation; on master each fell to
#: `_whole_request` and read NEW
EDITS = [
    ("actually bring the trend filter back, but as a tick box this time", None, "carries_on"),
    ("hmm the version from a few steps ago had nicer label placement overall", None, "carries_on"),
    ("actually never mind the previous change, the first look was better", None, "carries_on"),
    ("scratch that, the earlier version was clearer to read on my chart", None, "carries_on"),
    ("fine, show me whatever you can find on the dark pool prints then", None, "carries_on"),
    ("put the trend filter back but make it a tick box", None, "brings_back"),
    ("can we go back to counting only the days with a close above the mid", None, "brings_back"),
    ("I preferred the yellow version with the longer lookback from before", None, "brings_back"),
    ("what did you change over the last couple of steps?", None, "question"),
    ("which settings did you add for me so far in this chat?", None, "question"),
    ("did anything else move when you added the volume rule earlier?", None, "question"),
    ("cancel any armed setup when the oscillator climbs over 70 before the trigger", None, "changes_its_rule"),
    ("abort the trade signal when the oscillator drops under 30 before the trigger", None, "changes_its_rule"),
    ("if that Monday is a market holiday, use the Tuesday for the line",
     [{"role": "member", "text": "draw a line on the first Monday of each month"}], "points_back"),
]

#: requests of their own typed after the script: NEW with the switch on and off
NEWS = [
    "now make me a separate RSI indicator",
    "new one: a 50 day moving average of volume with the spikes marked",
    "start over with a MACD that colours its histogram by slope",
    "I want a breadth indicator for the share of stocks above their 50 day",
    "build a monthly seasonality heatmap of this stock's returns by calendar month",
    "show the 14 day ATR as a percent of price in its own pane",
    "draw an anchored VWAP from the last earnings date with two deviation bands",
    "give me the put call ratio of this stock as a histogram in its own pane",
    "something completely different: count the gap ups over 3 percent this year",
    "Mark every Monday that opens with a gap above 2 percent and fills it by the close",
    "plot the ratio of this stock to its sector ETF and mark its new highs",
    "a table of this stock's average return on each weekday",
    "Hull average 55 that changes colour when it turns up or down",
    "Pivot points for the month, floor trader style, with the first two levels each side",
    "Dot above the bar when the high is 3 daily ATRs above the 10 EMA, grey or red",
    "Draw the previous day's high and low across today's session on an intraday chart",
    # ...and "the / each <word the member said of another script>" is no pointer back
    "Weekly RSI 14 in its own pane, with the grey zone between 40 and 60 shaded",
    "A pane with RSI 2 and a mark at each EMA crossover of price under 5",
    # ...an opening that goes on does not make an indicator of its own an edit
    "hmm, TRIX 15 with a 9 bar signal line in its own pane",
    "actually, I'd like a breadth indicator for the share of stocks above their 50 day",
    ("Volume study for this stock: a histogram of daily volume coloured green on up days and red on down days, a 50 "
     "day average of volume drawn as an orange line over it, and a marker on any day above three times that average."),
    ("Weekly chart: the stock's distance from its 40 week average in percent as a histogram, green above zero and red "
     "below, with a dashed level at plus 25 percent and an alert when it first crosses that level from below."),
]
#: the member's earlier asks of ANOTHER script, sharing its words with the new requests above ("EMA", "day", "high")
OTHER_TALK = [{"role": "member", "text": "mark each day the 10 EMA crosses the 21 EMA with a dot above the high"},
              {"role": "member", "text": "colour the signal days and the previous day's bar in grey"}]

PASTED = """//@version=6
indicator("Range expansion", overlay=false)
len = input.int(14, "Length")
plot(ta.atr(len) / close * 100, "ATR %")
"""


@pytest.mark.parametrize("words,earlier,rule", EDITS)
def test_a_follow_up_that_goes_on_stays_an_edit(words, earlier, rule, monkeypatch):
    why = {}
    assert dc.carried_intent(words, PRIOR, CHART, earlier=earlier, unplaced=why) == dc.CARRIED_EDIT, words
    assert why == {"unplaced": rule}, words
    monkeypatch.setenv(dc.UNPLACED_IS_EDIT_ENV, "off")
    assert dc.carried_intent(words, PRIOR, CHART, earlier=earlier, unplaced={}) == dc.CARRIED_NEW, words   # master: NEW
    monkeypatch.delenv(dc.UNPLACED_IS_EDIT_ENV)
    assert dc.carried_intent(words, PRIOR, CHART, earlier=earlier) == dc.CARRIED_NEW, words      # no caller dict: NEW


@pytest.mark.parametrize("earlier", [None, OTHER_TALK])
@pytest.mark.parametrize("words", NEWS + [PASTED])
def test_a_request_of_its_own_stays_new(words, earlier, monkeypatch):
    why = {}
    assert dc.carried_intent(words, PRIOR, CHART, earlier=earlier, unplaced=why) == dc.CARRIED_NEW, words
    assert "unplaced" not in why, words            # (2027-01-01: ``unsure`` may stand beside it, `door_maybe_edit`)
    assert words != PASTED or why == {}
    monkeypatch.setenv(dc.UNPLACED_IS_EDIT_ENV, "off")
    assert dc.carried_intent(words, PRIOR, CHART, earlier=earlier, unplaced={}) == dc.CARRIED_NEW, words


def test_CONTROL_what_no_rule_reads_stays_new():
    # a follow-up of the fallback's shape with no sign of going on: NEW, as before (it may be a first ask)
    for words in ("remember when I asked for the quiet days to be grey, that was better",
                  "the trend rule from my second message seems to have gone missing"):
        assert dc.unplaced_goes_on(words, PRIOR, []) is None, words


def test_CONTROL_each_rule_can_say_no():
    assert dc.unplaced_goes_on("what is the widest weekly bar of the past two years?", PRIOR) is None   # not to "you"
    assert dc.unplaced_goes_on("can you build me a seasonality table for this stock?", PRIOR) is None  # a build ask
    assert dc.unplaced_goes_on("the previous day's high and low drawn on the five minute chart", PRIOR) is None
    assert dc.unplaced_goes_on("a pane that measures each close inside its range", PRIOR,
                               [{"role": "member", "text": "measure the pane"}]) is None    # "that" + a verb is no pointer
    assert dc.unplaced_goes_on("if that Monday is a holiday use the Tuesday", PRIOR,
                               [{"role": "assistant", "text": "Monday"}]) is None           # the assistant's word, not the member's
    assert dc.unplaced_goes_on("actually show the 14 day ATR in its own pane", PRIOR) == "carries_on"
    assert dc.unplaced_goes_on(PASTED, PRIOR) is None


def test_the_picture_caller_keeps_the_fallback_new():
    # no caller dict (the picture check): the fallback reads NEW as before
    assert dc.carried_intent(EDITS[0][0], PRIOR, CHART) == dc.CARRIED_NEW


# ── 2. the take-away words ───────────────────────────────────────────────────────────────────────────────────────────
TAKE = ["forget the trend filter", "ditch the fill between the lines", "scrap the labels", "kill the background shading",
        "nix the arrows", "no need for the table anymore", "I don't need the second line", "forget it, keep the rest"]
SILENT = ["don't forget to add the colour setting", "add a filter, and don't forget the colour", "I forgot the band",
          "never forget the colour on the marker", "forget to colour it", "add a killer arrow on the cross"]


@pytest.mark.parametrize("words", TAKE)
def test_a_take_away_word_takes_away(words, monkeypatch):
    assert ep.takes_away(words) and not ep.only_adds("add a line and " + words)
    monkeypatch.setenv(ep.FORGET_TAKES_ENV, "off")
    assert not ep.takes_away(words)                                       # master's TAKES_AWAY never read it


@pytest.mark.parametrize("words", SILENT)
def test_CONTROL_a_reminder_or_forgot_takes_nothing_away(words):
    assert not ep.takes_away(words), words


def test_CONTROL_masters_words_still_take_away_with_the_switch_off(monkeypatch):
    monkeypatch.setenv(ep.FORGET_TAKES_ENV, "off")
    assert ep.takes_away("remove the fill") and ep.takes_away("get rid of the fill")


VOL = BREAKOUT.replace(
    "    tint: { type: 'color', default: '#a78bfa', label: 'Line colour' },",
    "    tint: { type: 'color', default: '#a78bfa', label: 'Line colour' },\n"
    "    trendLen: { type: 'int', default: 50, min: 2, max: 400, label: 'Trend filter length' },")
NO_VOL = BREAKOUT


def test_forget_the_part_is_no_lost_setting(monkeypatch):
    assert sjs.lost_in_edit(VOL, NO_VOL, "forget the trend filter") == []
    monkeypatch.setenv(ep.FORGET_TAKES_ENV, "off")
    assert sjs.lost_in_edit(VOL, NO_VOL, "forget the trend filter")      # master sent it back for the lost setting


def test_CONTROL_a_reminder_still_checks_what_was_lost():
    assert sjs.lost_in_edit(VOL, NO_VOL, "add a label, and don't forget the colour")


# ── wired: the writer is handed the carried script and the edit task (`_with_script_lane` -> `js_turn`) ─────────────
from tests.test_ai_edit_script_indicators import ACCEPTS_JS, ask, lane, writes_js  # noqa: E402,F401
from tests.test_p2_truth_server import conv, model  # noqa: E402,F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: E402,F401 -- fixture by name

TURNS = [{"role": "member", "text": "mark inside days with a line at their high and low"},
         {"role": "assistant", "text": "Draws a short line at each inside day's high and low."}]
ADD_BACK = EDITS[0][0]


def _sent(client) -> str:
    first = client.calls[0]["messages"][0]["content"]
    return first if isinstance(first, str) else "".join(b.get("text", "") for b in first if isinstance(b, dict))


def test_THE_WIRE_an_add_back_reaches_the_writer_with_the_script_and_the_edit_task(conv, clean_env, model, lane):
    client = model([writes_js(VOL, name="Inside day breakout lines", reply="The trend filter is back as a switch.")])
    r = ask(conv, ADD_BACK, accepts=ACCEPTS_JS, script=dict(PRIOR), snippets=TURNS)
    assert r["ok"] is True, (r.get("gate"), r.get("reason"))
    sent = _sent(client)
    assert "<current_script>" in sent and "Inside day breakout lines" in sent and sc.EDIT_TASK[:60] in sent
    routes = (r.get("usage") or {}).get("routes") or ""
    assert "unplaced_kept_edit" in routes and "carried_new" not in routes


def test_THE_WIRE_the_after_edit_checks_run_on_the_kept_script(conv, clean_env, model, lane):
    # the answer drops a setting the words never took away: `lost_in_edit` (it needs the prior script) sends it back
    dropped = BREAKOUT.replace("    tint: { type: 'color', default: '#a78bfa', label: 'Line colour' },\n", "")
    model([writes_js(dropped, name="Inside day breakout lines", reply="Done."),
           writes_js(BREAKOUT, name="Inside day breakout lines", reply="Done, every setting kept.")])
    r = ask(conv, ADD_BACK, accepts=ACCEPTS_JS, script=dict(PRIOR), snippets=TURNS)
    assert r["ok"] is True, (r.get("gate"), r.get("reason"))
    assert "js:edit_lost" in ((r.get("usage") or {}).get("routes") or "")


def test_THE_WIRE_switch_off_rebuilds_as_master_and_says_so_in_the_routes(conv, clean_env, model, lane, monkeypatch):
    monkeypatch.setenv(dc.UNPLACED_IS_EDIT_ENV, "off")
    monkeypatch.setenv("DOOR_MAYBE_EDIT", "off")    # (2027-01-01) else the writer is shown the program and decides
    client = model([writes_js(VOL, name="Inside day breakout lines", reply="Rebuilt.")])
    r = ask(conv, ADD_BACK, accepts=ACCEPTS_JS, script=dict(PRIOR), snippets=TURNS)
    assert r["ok"] is True and "<current_script>" not in _sent(client)
    routes = (r.get("usage") or {}).get("routes") or ""
    assert "carried_new" in routes and "unplaced_kept_edit" not in routes
