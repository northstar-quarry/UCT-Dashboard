"""⭐⭐ (2026-12-12, fix lane G, coordinator ruling) THE REPLY NEVER OFFERS AN ALERT THE SERVER WOULD REFUSE TO ARM.

"Want an alert when price crosses the prior day's high?" was offered on a 5-minute chart, where the alert lane holds no daily bars
and refuses it (`daily-read:unsupplied`). The arming lane itself is asked, so the offer returns the day it is given them."""
import pytest

from api.services import alert_user_series as aus
from api.services import definition_conversation as dc

CLOSE = {"type": "series", "name": "close"}
HIGH = {"type": "series", "name": "high"}
PRIOR_HIGH = {"type": "tf", "value": "D", "args": [HIGH]}
SMA = {"type": "call", "name": "sma", "args": [CLOSE, {"type": "num", "value": 20}]}
OFFER = "Want an alert when price crosses the prior day's high?"
SAID = "Two levels from the last finished session.\n\nThey step each morning. "


def _formula(tree, reply=SAID + OFFER, **kw):
    ops = [{"op": "create", "outputs": [{"key": "a", "tree": tree}]}] if tree else []
    return {"ok": True, "disposition": "change", "reply": reply, "envelope": {"ops": ops, "reply": reply}, **kw}


def _js(timeframes, reply=SAID + OFFER):
    src = "indicator({ timeframes: %s, outputs: { y: {} }, compute(bar) { return { y: bar.close } } })" % timeframes
    return {"ok": True, "disposition": "answer", "reply": reply, "script": {"source": src}}


@pytest.fixture
def lane_without_daily_bars(monkeypatch):
    """The arming lane as it stood before it was given daily bars (#5063): it refuses a daily read on an intraday chart."""
    def refuse(*a, **k):
        raise aus.AdmissionRefused("lane", "daily-read:unsupplied")
    monkeypatch.setattr(aus, "_make_value_fn", refuse)
    monkeypatch.setattr(aus, "_script_read_fns", refuse)


def test_ANOTHER_REFUSAL_leaves_the_offer_and_never_raises(monkeypatch):
    def refuse(*a, **k):
        raise aus.AdmissionRefused("lane", "other-symbol:unsupplied")
    monkeypatch.setattr(aus, "_make_value_fn", refuse)
    assert OFFER in dc.without_dead_alert_offer(_formula(PRIOR_HIGH))["reply"]


@pytest.mark.usefixtures("lane_without_daily_bars")
def test_THE_DEAD_OFFER_is_taken_out_and_nothing_else_changes():
    r = dc.without_dead_alert_offer(_formula(PRIOR_HIGH))
    assert r["reply"] == SAID.strip() == r["envelope"]["reply"]
    assert dc.without_dead_alert_offer(_js("['D']"))["reply"] == SAID.strip()


@pytest.mark.usefixtures("lane_without_daily_bars")
def test_THE_OFFER_BEFORE_ANOTHER_LINE_is_taken_out_alone():
    r = dc.without_dead_alert_offer(_formula(PRIOR_HIGH, reply=SAID + OFFER + " Checked on 400 SPY 5-minute bars."))
    assert r["reply"] == SAID.strip() + " Checked on 400 SPY 5-minute bars."


@pytest.mark.usefixtures("lane_without_daily_bars")
def test_AN_EDIT_WITH_NO_FORMULA_OF_ITS_OWN_is_read_from_the_working_indicator():
    working = {"compute": {"trees": {"a": PRIOR_HIGH}}}
    assert OFFER not in dc.without_dead_alert_offer(_formula(None), working)["reply"]
    assert OFFER in dc.without_dead_alert_offer(_formula(None), {"compute": {"trees": {"a": SMA}}})["reply"]


@pytest.mark.parametrize("result", [_formula(SMA), _js("[]"), _js("['W']"),
                                    _formula(PRIOR_HIGH, reply=SAID + "Want the prior day's low as well?"),
                                    _formula(PRIOR_HIGH, reply=SAID + "An alert on a prior day's level is not armed here."),
                                    {"ok": False, "reply": OFFER}, None])
def test_CONTROL_an_alert_that_arms_and_every_other_sentence_stand(result):
    assert dc.without_dead_alert_offer(result) == result


def test_THE_ARMING_LANE_decides_so_the_offer_returns_when_it_is_given_daily_bars(monkeypatch):
    monkeypatch.setattr(aus, "_make_value_fn", lambda *a, **k: (lambda *b, **c: 1.0))
    assert OFFER in dc.without_dead_alert_offer(_formula(PRIOR_HIGH))["reply"]
