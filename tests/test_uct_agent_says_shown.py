"""Two dead answers seen live (2026-12-27/28): "GME short interest data shown on your screen." with nothing looked up, and "is the
market healthy right now" answered from news sites. Scripted model, no network."""
from __future__ import annotations

import json

import pytest

from api.services.uct_agent import turn
from tests.test_uct_agent_breadth import CAPS, CTX, PROFILE_OP, ScriptedModel, env
from tests.test_uct_agent_breadth_universe_bug import searched  # noqa: F401 - the stand-in web search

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


DEAD = ["Theme returns are unavailable right now. I can screen for the strongest stocks this month instead, would that work?",
        "Congressional trades are tracked by UCT, but I can't pull those records from here yet.",
        "Gold miners' intraday moves aren't available from UCT yet."]


@pytest.mark.parametrize("reply", DEAD)
@pytest.mark.parametrize("disposition", ["answer", "unsupported"])
def test_a_dead_end_with_nothing_looked_up_goes_back_once(reply, disposition):
    m = ScriptedModel()
    m.queue = [env(disposition, reply=reply), env("apply", [PROFILE_OP])]
    out = _run(m)
    assert [o["action"] for o in out["envelope"]["ops"]] == ["stock.profile"] and out["usage"]["said_cannot"] is True


def test_a_dead_end_that_is_true_is_still_told():
    m = ScriptedModel()
    m.queue = [env("answer", reply=DEAD[1]), env("answer", reply=DEAD[1])]
    out = _run(m)
    assert out["envelope"]["reply"] == DEAD[1] and len(_calls(m)) == 2


def test_a_question_about_today_goes_to_the_news_instead(searched):  # noqa: F811 - the fixture
    m = ScriptedModel()
    m.queue = [env("unsupported", reply=DEAD[2]), env("answer", reply="Gold rose.")]
    out = _run(m, "what is moving gold miners today")
    assert out["usage"].get("research_forced") is True and "said_cannot" not in out["usage"]
    assert searched == ["what is moving gold miners today"] and out["envelope"]["reply"].startswith("Gold rose.")


def test_the_newest_dead_end_is_closed_in_the_history_and_an_older_one_is_gone():
    rows = [{"role": "member", "text": "which groups are strongest"}, {"role": "agent", "text": DEAD[0], "data": None},
            {"role": "member", "text": "what is a stop"}, {"role": "agent", "text": "A stop is an exit order.", "data": None}]
    said = [m["content"] for m in turn.history_messages(rows) if m["role"] == "assistant"]
    assert said == ["A stop is an exit order."]
    said = [m["content"] for m in turn.history_messages(rows[2:] + rows[:2]) if m["role"] == "assistant"]
    assert said == ["A stop is an exit order.", turn.NOT_LOOKED_UP]
    rows[1]["text"] = turn.NOTHING_DONE
    assert turn.history_messages(rows[:2])[-1]["content"] == turn.NOT_LOOKED_UP


def test_an_empty_reply_gets_one_more_try_and_a_second_is_still_refused():
    m = ScriptedModel()
    m.queue = [env("answer"), env("apply", [PROFILE_OP])]
    out = _run(m)
    assert [o["action"] for o in out["envelope"]["ops"]] == ["stock.profile"] and out["usage"]["said_nothing"] is True
    m.queue = [env("answer"), env("answer")]
    with pytest.raises(turn.TurnError, match="unreadable"):
        _run(m)
