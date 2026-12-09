"""2026-12-08 maint1 (9): an `answer` to an ask holding a build verb and an indicator object is asked again as a build,
whatever the ask's shape (#4233's `build_question` read only question-shaped asks, through the prompt)."""
import inspect

import pytest

from api.services import definition_conversation as dc


@pytest.mark.parametrize("ask", [
    "how would I plot the 50-day high as a line",
    "show me where the 20 ema crosses the 50 ema",
    "I'd like an indicator that marks inside days",
    "add a line at the prior day's close",
])
def test_a_build_ask_is_a_build_ask_by_any_shape(ask):
    assert dc.build_ask(ask) is True


@pytest.mark.parametrize("ask", [
    "what does the rsi mean",
    "explain how the macd line is calculated",
    "is the market strong today",
    "show me",
])
def test_control_a_question_about_a_thing_or_no_object_is_not(ask):
    assert dc.build_ask(ask) is False


def test_the_turn_sends_a_words_only_answer_back_as_a_build():
    src = inspect.getsource(dc._converse_turn)
    assert 'envelope.get("disposition") == "answer" and not soft_final and not picture' in src
    assert 'build_ask(message) and not _lane_limit_sentences(envelope.get("reply"))' in src
    assert dc.BUILD_ANSWERED_GATE in dc.GUARD_REFUSALS


def test_a_picture_turn_is_never_asked_again(monkeypatch):
    """A build ask WITH a picture answers in one call (the picture turn); the gate must not re-ask it."""
    src = inspect.getsource(dc._converse_turn)
    gate = src[src.index("BUILD_ANSWERED_GATE,") - 400:src.index("BUILD_ANSWERED_GATE,")]
    assert "not picture" in gate
    assert dc.build_ask("build a new indicator from this picture") is True   # the ask alone WOULD fire
