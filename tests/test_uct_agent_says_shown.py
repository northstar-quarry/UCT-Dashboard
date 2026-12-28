"""Two dead answers seen live (2026-12-27/28): "GME short interest data shown on your screen." with nothing looked up, and "is the
market healthy right now" answered from news sites. Scripted model, no network."""
from __future__ import annotations

import json

import pytest

from api.services.uct_agent import turn
from tests.test_uct_agent_breadth import CAPS, CTX, PROFILE_OP, ScriptedModel, env

CLAIM = "GME short interest data shown on your screen."


def _run(m, message="how shorted is GME", **kw):
    return turn.run_turn(message=message, context=CTX, history=[], capabilities=CAPS, caller=m, **kw)


def _calls(m):
    return [c for c in m.calls if c.get("max_tokens") != 64]


def test_a_claim_that_something_is_on_screen_goes_back_once_and_the_lookup_is_served():
    m = ScriptedModel()
    m.queue = [env("answer", reply=CLAIM), env("apply", [PROFILE_OP])]
    out = _run(m)
    assert [o["action"] for o in out["envelope"]["ops"]] == ["stock.profile"] and out["usage"]["said_shown"] is True
    assert turn.SAID_SHOWN[:60] in json.dumps(_calls(m)[1]["messages"])


def test_a_claim_repeated_is_never_shown():
    m = ScriptedModel()
    m.queue = [env("answer", reply=CLAIM), env("answer", reply=CLAIM)]
    out = _run(m)
    assert len(_calls(m)) == 2 and "on your screen" not in out["envelope"]["reply"] and out["envelope"]["reply"]


@pytest.mark.parametrize("reply", ["You have NVDA and AMD open on your screen.", "The list on your screen has five stocks.",
                                   "Short interest is the number of shares sold short.", "The table shown on your screen is sorted by volume."])
def test_an_ordinary_sentence_about_the_screen_is_left_alone(reply):
    assert not turn.says_shown(env("answer", reply=reply))
    m = ScriptedModel()
    m.queue = [env("answer", reply=reply)]
    assert _run(m, "what does this mean")["envelope"]["reply"] == reply and len(_calls(m)) == 1


def test_a_plan_that_reads_is_never_a_claim():
    assert not turn.says_shown(env("apply", [PROFILE_OP], reply=CLAIM))


def test_the_market_rule_names_what_this_request_can_do():
    assert "THE MARKET AS A WHOLE" not in turn.system_prompt(CAPS)
    groups = [{"id": "marketReads", "title": "UCT's market regime read"}]
    assert "set need_groups to marketReads" in turn.system_prompt(CAPS, groups)
    regime = {**CAPS[0], "name": "stock.marketRegime"}
    assert "plan stock.marketRegime" in turn.system_prompt([*CAPS, regime])


def test_the_note_the_model_copied_says_it_is_not_an_answer():
    assert "never an answer" in turn.LOCAL_RESULT_NOTE


def test_a_quote_never_stands_in_and_a_named_group_is_asked_for():
    """(live 2026-12-28) "who is buying PLTR" got a price; "what did congress buy lately" got "I can't pull those from here"."""
    said = turn.system_prompt(CAPS, [{"id": "stockResearch", "title": "One stock: ratings; newest Congress trades"}])
    assert "a price quote does not say who owns or is buying a stock" in said and "ask for that group" in said
    assert "a price quote does not say" not in turn.system_prompt(CAPS)
