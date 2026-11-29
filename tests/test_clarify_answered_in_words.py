"""⭐⭐ (2026-11-29) A door question is never asked of a request that already answers it, in whatever words."""
import pytest

from api.services import definition_conversation as dc

CHART = {"sym": "AAPL", "tf": "D"}


def opened(text):
    return dc.open_questions(dc.understand_turn(text, CHART))


@pytest.mark.parametrize("text, qid", [
    ("a 21 period exponential MA", "average_kind"),
    ("200 day MA, simple", "average_kind"),
    ("exponential 21 moving average", "average_kind"),
    ("the 50 dma (simple)", "average_kind"),
    ("a simple 20 bar moving average", "average_kind"),
    ("ema twenty one", "average_length"),
    ("the fifty day moving average, simple", "average_length"),
    ("the fifty day moving average, simple", "average_kind"),
    ("relative strength vs the S&P 500", "benchmark"),
    ("relative strength compared with the Nasdaq 100", "benchmark"),
])
def test_an_answered_question_is_not_asked(text, qid):
    assert qid not in opened(text)


@pytest.mark.parametrize("text, qid", [
    ("plot a moving average", "average_kind"),          # nothing said: still the member's to choose (owner ruling)
    ("relative strength line", "benchmark"),
])
def test_an_open_question_is_still_asked(text, qid):
    assert qid in opened(text)
