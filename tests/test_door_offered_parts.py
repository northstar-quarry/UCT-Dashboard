"""(2026-12-11, consistency study on the 40 class ids, 3 blind samples) THE BIGGEST FLIP CAUSE: a part the member asked
for was OFFERED as a next step instead of built. volatility_regime-021 "daily range vs expected range" offered "a line
for the ratio of actual to expected" in one sample and built it in the next. The every-part rule did not hold, so it is
a CHECK now: an offer in the reply ("Want ...?") for a part the ask already named, or for the comparison a "vs" ask
asked for, is a finding (`part-offered`) that the lane's one repair carries."""
import pytest

from api.services import door_self_verify as dsv

VS = "Daily range vs expected range from the VIX (VIX/sqrt(252)) for SPY"


@pytest.mark.parametrize("words,reply", [
    (VS, "Plotted both lines. Want a line for the ratio of actual to expected as well?"),
    (VS, "Plotted both. Want a third line showing the actual range divided by the expected move, so 1.0 is normal?"),
    ("Show realized vs implied volatility for SPY", "Both lines are drawn. Want the spread between them as a line?"),
    ("RSI with a signal line and a table of the last value", "Built the RSI and its signal. Want a table with the value?"),
    ("Plot the XLY/XLP ratio and its z-score", "Drew the ratio. Would you like me to add the z-score below it?"),
])
def test_IT_FINDS_an_asked_part_offered_as_a_next_step(words, reply):
    found = dsv.offered_parts(reply, words)
    assert [f.code for f in found] == ["part-offered"], found
    assert "offered" in found[0].sentence and "build it now" in dsv.repair_note({}, found)


@pytest.mark.parametrize("words,reply", [
    (VS, "Plotted both lines and their ratio. Want an alert when the ratio crosses above 1?"),            # an alert
    # (mutant OP-3) an alert offer naming an asked part that the reply never said it built: still not a missing part
    ("Plot the XLY/XLP ratio", "Drew it on its own pane. Want an alert when the ratio crosses 1?"),
    (VS, "Plotted both lines and their ratio. Want it to use the prior session's VIX close instead?"),    # a variation
    ("Plot the 50 day moving average", "Drew the 50-day average. Want the 200-day average too?"),          # not asked
    ("Mark breakouts above the 20-day high", "Marked each breakout. Want a table of the hit rate?"),       # not asked
    (VS, "Plotted both lines and the ratio."),                                                            # no offer
])
def test_CONTROLS_an_offer_of_something_not_asked_or_no_offer(words, reply):
    assert dsv.offered_parts(reply, words) == []


def test_THE_FORMULA_LANE_reads_the_patch_reply(monkeypatch):
    monkeypatch.setattr(dsv, "_verify_formula", lambda *a, **k: dsv.Verdict(ran=True))
    env = {"ops": [], "reply": "Plotted both lines. Want a line for the ratio of actual to expected as well?"}
    v = dsv.verify_formula(env, VS, {"sym": "SPY", "tf": "D"})
    assert [f.code for f in v.findings] == ["part-offered"]
