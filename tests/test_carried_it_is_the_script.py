"""⭐⭐ (2026-12-13, set d long_conversation-D001) "mark on the price chart when it crosses up through 20", said after a Williams %R,
was taken for a NEW indicator (a long request of its own, `_whole_request`): the turn ran with no script before it, the model
wrote one from the conversation, and it lost the Length setting with nothing able to notice. A condition's "it" with nothing
before it to stand for is the script on screen: a change of it (the lost-part check then reads the edit)."""
from api.services import definition_conversation as dc

PRIOR = {"lane": dc.CARRIED_JS, "name": "Williams %R",
         "source": "indicator({ name: 'Williams %R', inputs: { length: { type: 'int', default: 14, label: 'Length' } }, "
                   "outputs: { wr: { type: 'line', label: '%R' } }, compute(bar) { return { wr: bar.ta.wpr(bar.input.length) } } })"}
CHART = {"sym": "AMD", "tf": "D"}


def test_A_CONDITIONS_IT_IS_THE_SCRIPT_ON_SCREEN():
    for m in ("mark on the price chart when it crosses up through 20", "put a green dot on the candles whenever it goes above 80",
              "highlight the background red when it's below 20", "draw an arrow on the candles each time it turns up from under 20"):
        assert dc.carried_intent(m, PRIOR, CHART, frozenset()) == dc.CARRIED_EDIT, m


def test_CONTROL_AN_IT_THAT_STANDS_FOR_SOMETHING_NAMED_BEFORE_IT_IS_STILL_NEW():
    for m in ("build a MACD histogram and colour bars when it turns positive",
              "show me a 50 day moving average of volume and flag days when it doubles"):
        assert dc.carried_intent(m, PRIOR, CHART, frozenset()) == dc.CARRIED_NEW, m
    # nothing names it as an indicator here: the words alone bring in the ratio "it" stands for
    m = "plot the ratio of AMD to SMH and mark when it crosses its 20 day average"
    assert not dc._names_another_indicator(m[:m.index("when")], CHART, frozenset())
    assert dc.carried_intent(m, PRIOR, CHART, frozenset()) == dc.CARRIED_NEW
    assert dc._introduces_a_thing("add an RSI and mark ") is True
    assert dc._introduces_a_thing("put a green dot on the candles ") is False


# ── (2026-12-19, dev ask M033) a verb that acts on the script's own word changes the script ───────────────────────
_TREND = {"lane": "js", "name": "EMA trend candles", "source": """indicator({
  name: 'EMA trend candles', pane: 'price',
  inputs: { len: { type: 'int', default: 21, label: 'EMA length' }, slope: { type: 'int', default: 1, label: 'Slope lookback (bars)' },
            upCol: { type: 'color', default: '#2962ff', label: 'Uptrend colour' } },
  outputs: { up: { type: 'barcolor', label: 'Above rising EMA' }, dn: { type: 'barcolor', label: 'Below falling EMA' } },
  compute(bar) { return { up: null, dn: null } },
})"""}


def test_making_the_scripts_own_word_mean_something_else_is_an_edit():
    from api.services import definition_conversation as dc
    chart = {"sym": "AAPL", "tf": "D"}
    for words in ("make rising mean higher than 3 days ago", "make falling mean lower than 5 bars ago",
                  "let rising be higher than a week ago", "please make the slope 3 bars"):
        assert dc.carried_intent(words, _TREND, chart) == dc.CARRIED_EDIT, words
    assert dc._makes_its_own_word("make rising mean higher than 3 days ago", {"rising"})
    assert not dc._makes_its_own_word("make a rising wedge detector", {"rising"})      # "a" is no word of the script
    assert not dc._makes_its_own_word("show bollinger bands", {"band"})
    assert not dc._makes_its_own_word("", {"rising"}) and not dc._makes_its_own_word("make rising mean x", None)


def test_CONTROL_a_build_that_names_another_indicator_is_still_new():
    from api.services import definition_conversation as dc
    chart = {"sym": "AAPL", "tf": "D"}
    for words in ("make an RSI with a rising 50 line", "show the MACD histogram", "build a new indicator for volume"):
        assert dc.carried_intent(words, _TREND, chart) == dc.CARRIED_NEW, words


# ── (2026-12-19, audit of every saved dev follow-up: 6 of 65 read as NEW, each a change of the script on screen) ───
def _prior(name, body):
    return {"lane": "js", "name": name, "source": "indicator({ name: '%s', %s })" % (name, body)}


_AUDIT = [
    ("show at most 4 and make that a setting",
     _prior("Order blocks", "inputs: { swing: { type: 'int', default: 5, label: 'Swing length' } }, outputs: { open: { type: 'value', label: 'Open blocks' } }, compute(bar) {}")),
    ("also remember that day's low as a second line",
     _prior("Gap-up high hold line", "inputs: { gapPct: { type: 'float', default: 4, label: 'Gap %' } }, outputs: { hi: { type: 'line', label: 'Gap-day high' } }, compute(bar) {}")),
    ("make the 10 an EMA and the others simple",
     _prior("Moving averages 10/21/50", "inputs: { maType: { type: 'choice', default: 'SMA', label: 'MA type' } }, outputs: { a: { type: 'line', label: 'MA 10' }, b: { type: 'line', label: 'MA 21' } }, compute(bar) {}")),
    ("colour each one green when it is rising and red when it is falling",
     _prior("Three moving averages", "inputs: {}, outputs: { a: { type: 'line', label: 'MA 10' }, b: { type: 'line', label: 'MA 21' } }, compute(bar) {}")),
    ("put the signal as a small green triangle under the bar",
     _prior("MACD buy above 200-day", "inputs: { maLen: { type: 'int', default: 200, label: 'Trend average length' } }, outputs: { buy: { type: 'marker', label: 'Buy' } }, compute(bar) {}")),
    ("count how many bars each squeeze lasted in a label",
     _prior("BB/KC squeeze breakout", "inputs: { len: { type: 'int', default: 20, label: 'Length' } }, outputs: { sq: { type: 'marker', label: 'Squeeze' } }, compute(bar) {}")),
]


def test_words_that_point_at_the_scripts_own_parts_are_an_edit():
    for words, prior in _AUDIT:
        assert dc.carried_intent(words, prior, CHART, frozenset()) == dc.CARRIED_EDIT, words


def test_CONTROL_new_cues_and_other_indicators_stay_new():
    prior = _AUDIT[2][1]
    for words in ("build a second indicator that shows RSI", "a new indicator: MACD histogram", "start over with a volume profile",
                  "make an RSI indicator with each one of the usual levels",
                  "build a MACD histogram and colour bars when it turns positive"):
        assert dc.carried_intent(words, prior, CHART, frozenset()) == dc.CARRIED_NEW, words
    assert not dc._points_at_its_parts("plot the volume profile", {"volume"})          # "the" alone points at nothing
    assert not dc._points_at_its_parts("", {"x"}) and not dc._points_at_its_parts("each bar", None)


def test_make_x_mean_y_is_an_edit_whatever_the_script_calls_x():
    # (2026-12-19, paired run MK8) this build says "uptrend", never "rising"
    prior = _prior("Trend candles", "inputs: { slope: { type: 'int', default: 1, label: 'Slope lookback' } }, outputs: { up: { type: 'barcolor', label: 'Uptrend' } }, compute(bar) {}")
    for words in ("make rising mean higher than 3 days ago", "let a breakout count as a close above the range high",
                  "make oversold be defined as RSI under 25"):
        assert dc.carried_intent(words, prior, CHART, frozenset()) == dc.CARRIED_EDIT, words
    assert dc.carried_intent("make an indicator where rising means higher than 3 days ago", prior, CHART, frozenset()) == dc.CARRIED_NEW


def test_let_me_change_asks_for_settings_of_what_is_on_screen():
    # (2026-12-19, sweep of every saved dev follow-up: K025, read as new in every run)
    prior = _prior("Parabolic SAR with flip arrows", "inputs: { start: { type: 'float', default: 0.02, label: 'Start' } }, outputs: { sar: { type: 'line', label: 'SAR' } }, compute(bar) {}")
    for words in ("let me change the step and the maximum", "let me pick the colours", "allow me to hide the arrows"):
        assert dc.carried_intent(words, prior, CHART, frozenset()) == dc.CARRIED_EDIT, words
    assert dc.carried_intent("let me see a new indicator for volume", prior, CHART, frozenset()) == dc.CARRIED_NEW
