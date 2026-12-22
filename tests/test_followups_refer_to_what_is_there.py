"""(2026-12-22, the saved follow-ups replayed on master: 25 of 2,876 sent with a working script were still read as a NEW
indicator, and the whole rewrites that remain are exactly those) A FOLLOW-UP THAT REFERS TO WHAT IS THERE IS AN EDIT.

`followup_edits.refers_to_what_is_there` reads the words against what the conversation holds: the program's own words,
the strings it writes into tables and labels, and the member's earlier asks. "New" keeps its positive signs: an
indicator asked for by that word, a built-in by name, a long request that points at nothing here."""
from __future__ import annotations

import pytest

from api.services import definition_conversation as dc
from api.services import followup_edits as fe

CHART = {"sym": "AAPL", "tf": "D"}
#: a trade simulation with running counts in the legend
SIM = {"lane": "js", "name": "9 EMA cross trade sim", "source": """indicator({
  name: '9 EMA cross trade sim', pane: 'price',
  inputs: { len: { type: 'int', default: 9, label: 'EMA length' } },
  outputs: { buy: { type: 'marker', label: 'Entry' }, wins: { type: 'value', label: 'Wins' },
             best: { type: 'value', label: 'Best open gain' } },
  compute(bar) { const st = bar.state; return { buy: false, wins: st.w ?? 0, best: st.b ?? null } },
})
"""}
#: a script that holds the word of a built-in the door answers by name
RSI_SIGNALS = {"lane": "js", "name": "Pullback signals", "source": """indicator({
  name: 'Pullback signals', pane: 'price',
  outputs: { dip: { type: 'marker', label: 'RSI dip' } },
  compute(bar) { return { dip: bar.ta.rsi('close', 14) < 30 } },
})
"""}
SIM_ASK = ["Simulate trades off a 9 EMA cross and keep a running count of wins, losses and the best open gain"]
#: a sizing table: the word "Shares" is only a string the program writes into a row
SIZING = {"lane": "js", "name": "LOD vs VWAP stop sizing", "source": """indicator({
  name: 'LOD vs VWAP stop sizing', pane: 'price',
  inputs: { acct: { type: 'float', default: 100000, label: 'Portfolio size' } },
  outputs: { vw: { type: 'value', label: 'Session VWAP' } },
  compute(bar) {
    if (bar.isLast) bar.table('size', null, [['Stop', 'x'], ['Shares', 'y'], ['Warning', 'z']])
    return { vw: bar.close }
  },
})
"""}
BREADTH = {"lane": "js", "name": "Breadth Thrust (% above 50-day)", "source": """indicator({
  name: 'Breadth Thrust', pane: 'own',
  outputs: { a50: { type: 'line', label: '% above 50-day' }, thrust: { type: 'marker', label: 'Breadth thrust' } },
  compute(bar) { return { a50: bar.data('US:A50'), thrust: false } },
})
"""}
REGIME = {"lane": "js", "name": "Trend / Chop Regime", "source": """indicator({
  name: 'Trend / Chop Regime', pane: 'price',
  outputs: { cls: { type: 'background', label: 'Class' }, n: { type: 'value', label: 'Days in class' } },
  compute(bar) { return { cls: 1, n: 3 } },
})
"""}
PAIR = {"lane": "js", "name": "Custom Semi Index vs SMH", "source": """indicator({
  name: 'Custom Semi Index vs SMH', pane: 'own',
  outputs: { mine: { type: 'line', label: 'My index' }, smh: { type: 'line', label: 'SMH' } },
  compute(bar) { return { mine: 100, smh: 100 } },
})
"""}


@pytest.mark.parametrize("words,prior,earlier,rule", [
    ("show the tally in a table in the corner", SIM, SIM_ASK, "shows_it_in"),
    ("put the wins in a small label on the last bar", SIM, None, "shows_it_in"),
    ("show the reading itself in a pane with the 30 and 70 lines", BREADTH, None, "itself"),
    ("round the shares down to the nearest 10", SIZING, None, "its_own"),
    ("it flickers too much. A class must hold 5 days before the background changes", REGIME, None, "it_opens"),
    ("shade the gap between the two lines green when my index is ahead and red when it is behind", PAIR, None,
     "counted_parts"),
    ("tint the space between both lines whenever the first is on top of the second for a week", PAIR, None,
     "counted_parts"),
    ("I just want the weekly one once all is said and done here", REGIME, None, "the_one"),
    ("put a small table top right with wins, losses and the best gain so far in this run", SIM, SIM_ASK,
     "part_of_its_own"),
])
def test_THE_RULE_words_that_refer_to_what_is_there_change_the_script_on_screen(words, prior, earlier, rule, monkeypatch):
    names, own = dc._script_vocabulary(prior)
    held = set(names) | set(own) | fe.written_words(prior["source"])
    assert fe.refers_to_what_is_there(words, held, fe.earlier_words(earlier)) == rule
    assert dc.carried_intent(words, prior, CHART, earlier=earlier) == dc.CARRIED_EDIT
    monkeypatch.setenv(fe.REFERS_ENV, "off")                       # the switch: the read as it was
    assert fe.refers_to_what_is_there(words, held, fe.earlier_words(earlier)) is None
    assert dc.carried_intent(words, prior, CHART, earlier=earlier) == dc.CARRIED_NEW


@pytest.mark.parametrize("words,prior", [
    # a request of its own, typed with a script open: nothing in it points at what is there
    ("fine, show me what you do have on big off-exchange activity", SIM),
    ("Corner table with ADR percent over 20 days, the low itself, and relative volume against the 50 day average", REGIME),
    ("Show the distribution of daily returns as a histogram table with buckets of 1% and counts", SIZING),
    ("Show two position sizes side by side, one stopped at the entry bar's low and one at the session VWAP", SIM),
    ("put a small table top right with the dividend yield, the payout ratio and the next ex-date", SIM),
    ("show the 52 week high in a label with the percent price sits under it right now", SIZING),
    # a verb that also builds takes a thing of its own, even one whose word the program writes
    ("show the warning signs of a failed breakout as red dots over the candles on the daily chart", SIZING),
    # an indicator asked for by that word, and a built-in by name, whatever they point at
    ("show the wins in a separate indicator below the chart", SIM),
    ("show the RSI in a pane under the price chart with the 30 and 70 lines", BREADTH),
    ("put the RSI in a pane under the price chart with the 30 and 70 lines", RSI_SIGNALS),
])
def test_CONTROL_a_request_of_its_own_stays_a_new_indicator(words, prior):
    assert dc.carried_intent(words, prior, CHART, earlier=SIM_ASK if prior is SIM else None) == dc.CARRIED_NEW, words


def test_the_evidence_is_the_conversations_own_words():
    held = fe.written_words(SIZING["source"])
    assert {"share", "warning", "stop"} <= held and "bar" not in fe.written_words("const a = bar.close // 'no")
    # a word the program holds, pointed at as the verb's own object...
    assert fe.refers_to_what_is_there("round the shares down to the nearest 10", held) == "its_own"
    # CONTROL: ...and not without the evidence, not for a word of every chart, not further on in the sentence
    assert fe.refers_to_what_is_there("round the shares down to the nearest 10", frozenset()) is None
    assert fe.refers_to_what_is_there("round the volume down to the nearest 10 thousand", held | {"volume"}) is None
    assert fe.refers_to_what_is_there("flag days that close under the stop by a wide margin", held) is None
    # the earlier asks count for what is shown or added, a pasted script in them does not, an assistant's turn does not
    said = fe.earlier_words([{"role": "member", "text": "keep a streak counter\n//@version=5\nplot(zebra)"},
                             {"role": "assistant", "text": "A giraffe line was added."}, "and a ladder of targets"])
    assert {"streak", "counter", "ladder", "target"} <= said and not {"zebra", "giraffe"} & said
    assert fe.refers_to_what_is_there("show the ladder in a table", frozenset(), said) == "shows_it_in"
    assert fe.refers_to_what_is_there("show the ladder in a table", frozenset(), frozenset()) is None     # CONTROL
    assert fe.refers_to_what_is_there("show the ladder as a line", frozenset(), said) is None             # a plot is built
    assert fe.refers_to_what_is_there("show the tally in a table", frozenset()) == "shows_it_in"          # a read-out word
    # "itself" is said of the opening verb's object, never of an item in a list
    assert fe.refers_to_what_is_there("show the ladder itself with the 30 and 70 levels", frozenset()) == "itself"
    assert fe.refers_to_what_is_there("a corner table with the range, the low itself and the volume", said) is None
    # one part added: two of the conversation's own words make it this script's, one does not
    assert fe.refers_to_what_is_there("add a small table with the streak and each target hit", frozenset(), said) == (
        "part_of_its_own")
    assert fe.refers_to_what_is_there("add a small table with the streak and the payout ratio", frozenset(), said) is None


def test_never_raises_and_reads_nothing_from_what_is_not_text():
    assert fe.refers_to_what_is_there(None) is None and fe.refers_to_what_is_there("") is None
    assert fe.refers_to_what_is_there(7, 3, 4) is None
    assert fe.written_words(None) == frozenset() and fe.earlier_words(5) == frozenset()
    assert dc.carried_intent("show the tally in a table in the corner", SIM, CHART, earlier=object()) == dc.CARRIED_EDIT


# ------------------------------------------------------------------------------------------------------ the turn
from tests.test_ai_edit_script_indicators import ACCEPTS_JS, ask, first_request, lane, writes_js  # noqa: E402,F401
from tests.test_p2_truth_server import conv, model  # noqa: E402,F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: E402,F401 -- fixture by name

LADDER = "show the ladder in a small table at the top of the chart for me please"
TURNS = [{"role": "member", "text": "Simulate trades off a 9 EMA cross with a ladder of three targets"},
         {"role": "assistant", "text": "Entries and exits are marked."}]


def test_THE_TURN_the_members_earlier_words_reach_the_read_and_the_working_script_is_sent(conv, clean_env, model, lane):
    assert dc.carried_intent(LADDER, SIM, CHART) == dc.CARRIED_NEW            # CONTROL: the words alone point at nothing
    client = model([writes_js(SIM["source"].replace("'Wins'", "'Won'"), reply="A table lists the ladder.")])
    ask(conv, LADDER, accepts=ACCEPTS_JS, script=SIM, snippets=TURNS)
    assert "<current_script>" in str(first_request(client))
