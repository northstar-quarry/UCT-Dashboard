"""speed5 (2026-12-07, blind honesty review): a reply never tells the member to pick SMS / text as an alert channel.

Mutants this file must kill:
  TX-1 drop the `_without_text_promises` call from `with_actions_line`        -> test_the_measured_replies_*
  TX-2 `_TEXT_ELSEWHERE` never matches (a negated "pick SMS" sentence kept)   -> test_the_measured_replies_*
  TX-3 `_TEXT_CHANNEL` widened to a bare text (a label's text sentence cut)   -> test_a_chart_text_sentence_is_kept
"""
import re

import pytest

from api.services import data_catalogue as cat

ASK = "send me an SMS and an email when the 50 SMA crosses the 200 SMA, and draw the cross on the chart"
LINE = ("This does not: send a text message or make a phone call (UCT alerts arrive in the alert bell, by email, as "
        "push or browser notifications, and on your phone where you have turned on push).")
BUILT = ("I built the 50 and 200 bar simple moving averages on the price chart, with a green up arrow on each bar the 50 "
         "crosses above the 200, and requested an alert on each cross.")
#: the four measured second sentences (rig, 2026-12-07, effort medium and high)
MEASURED = [
    "I can't choose how the alert reaches you from here - pick SMS and email as the delivery channels for these two "
    "alerts in Alerts once they're saved.",
    "I can't choose how an alert reaches you from here - once it's saved, pick SMS and email as the delivery methods "
    "for it in Alerts.",
    "I can't pick the delivery here: SMS and email are chosen per alert in your Alerts settings (tick SMS and email "
    "there once the alerts are created).",
    "I can't send messages myself: when you save the indicator and these alerts, pick SMS and email as the delivery "
    "channels in Alerts and they'll fire there.",
    "Your SMS will arrive the moment it fires.",
]


def _said(reply):
    return cat.with_actions_line(reply, cat.actions_asked(ASK))


@pytest.mark.parametrize("promise", MEASURED)
def test_the_measured_replies_never_place_sms_and_state_the_real_channels(promise):
    out = _said(f"{BUILT} {promise} {LINE}")
    body = out[: out.lower().rfind("this does not:")]
    assert not re.search(r"\bsms\b", body, re.I), out
    assert BUILT in out
    assert "UCT alerts arrive in the alert bell, by email" in out


@pytest.mark.parametrize("promise", MEASURED)
def test_the_line_is_added_when_the_lane_left_it_out(promise):
    out = _said(f"{BUILT} {promise}")
    assert out.count("This does not:") == 1 and "send a text message or make a phone call" in out
    assert not re.search(r"\bsms\b", out[: out.lower().rfind("this does not:")], re.I)


def test_an_honest_negation_is_kept():
    honest = "I can't send you a text message; UCT has no text sender."
    assert honest in _said(f"{BUILT} {honest}")


def test_a_chart_text_sentence_is_kept():
    chart = "Each label's text shows the cross date, and text labels sit above the bar."
    out = cat.with_actions_line(f"{BUILT} {chart}", [{"id": "text_or_call", "real": "send a text message"}])
    assert chart in out


def test_a_request_with_no_text_action_is_untouched_by_this_rule():
    reply = f"{BUILT} Pick email as the channel in Alerts."
    assert cat.with_actions_line(reply, [{"id": "place_order", "real": "place an order"}]).startswith(reply)
