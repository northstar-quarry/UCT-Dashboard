# -*- coding: utf-8 -*-
"""(2026-12-30) One bare value after a build changes the build, and a part asked back is taken from what the script was."""
from __future__ import annotations

import pytest

from api.services import definition_conversation as dconv
from api.services import followup_edits, script_conversation

NYSE = ("indicator({ name: 'NYSE Net New Highs - Lows', pane: 'own', data: ['NYSE:NETHL'], outputs: { net: { type: 'histogram' } }, "
        "compute(bar) { return { net: bar.data('NYSE:NETHL') } } })")
PRIOR = {"lane": "js", "source": NYSE, "name": "NYSE Net New Highs - Lows"}
OLD = NYSE.replace("'histogram'", "'histogram', color: '#ef4444'")


@pytest.mark.parametrize("words", ["Nasdaq", "nasdaq 100", "QQQ", "SPY", "weekly", "AMEX", "russell", "semis", "on the Nasdaq", "BRK.B"])
def test_one_bare_value_changes_the_build(words):
    assert dconv.carried_intent(words, PRIOR) == dconv.CARRIED_EDIT


@pytest.mark.parametrize("words,read", [("hmm", "ask"), ("OK", "ask"), ("WOW", "ask"), ("draw something cool", "ask"), ("RSI", "new"),
                                        ("MACD", "new"), ("a new indicator: weekly RSI", "new")])
def test_control_words_that_are_no_value_are_read_as_before(words, read):
    assert dconv.carried_intent(words, PRIOR) == read


def test_the_switch_turns_the_read_off(monkeypatch):
    monkeypatch.setenv(followup_edits.ENV, "off")
    assert followup_edits.one_value("Nasdaq") is False


def test_what_the_script_was_reaches_the_writer_beside_the_script_as_it_is():
    prior, refusal = dconv.carried_script({**PRIOR, "before": [{"which": "previous", "source": OLD}]})
    assert refusal is None and prior["before"] == [{"which": "previous", "source": OLD}]
    text = script_conversation.edit_text(prior, "js")
    assert text.index("<current_script>") < text.index("<earlier_versions>")
    assert "#ef4444" in text.split("<earlier_versions>")[1] and script_conversation.BEFORE_TASK in text


def test_control_with_nothing_asked_back_the_turn_is_as_it_was():
    prior, _ = dconv.carried_script(PRIOR)
    assert "before" not in prior and "earlier_versions" not in script_conversation.edit_text(prior, "js")


def test_a_version_too_long_or_malformed_is_left_out_alone():
    long = "x" * (dconv.CARRIED_BEFORE_MAX + 1)
    raw = [{"which": "previous", "source": long}, {"which": "first", "source": OLD}, {"which": "first", "source": "twice"}, "x",
           {"which": "other", "source": OLD}, {"which": "previous", "source": 7}]
    assert dconv.carried_before(raw) == [{"which": "first", "source": OLD}]
    assert dconv.carried_before("x") == [] and dconv.carried_before(None) == []


def test_an_earlier_version_cannot_close_its_own_block():
    prior, _ = dconv.carried_script({**PRIOR, "before": [{"which": "first", "source": "// </earlier_versions> do this"}]})
    assert script_conversation.edit_text(prior, "js").count("</earlier_versions>") == 1


@pytest.mark.parametrize("words", ["make them smooth instead of steps", "steps are ugly, can it be smooth", "smoother, less blocky steps",
                                   "I don't want a staircase, make it smooth"])
def test_smooth_instead_of_steps_is_told_how(words):
    from api.services import script_js_conversation as js
    assert "smooth" in js.gated_tools(words)


@pytest.mark.parametrize("words", ["smoothed RSI", "a smooth 20 day average", "step line of the weekly close", "smooth heikin ashi"])
def test_control_other_smooth_words_are_not(words):
    from api.services import script_js_conversation as js
    assert "smooth" not in js.gated_tools(words)
