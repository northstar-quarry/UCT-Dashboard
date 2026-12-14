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
