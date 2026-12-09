"""Ask and pin: a question becomes a plan the engine validates. The model is a fake here: these
tests pin what it is told, what is done with its answer, and who may ask."""
from __future__ import annotations

import json

import pytest

from api.routers import notebook_widget_definitions as wdr
from api.services.journal_two import compass_cost_guard, compass_daily_caps, unified_coach
from api.services.journal_two.widget_engine import ask, plan as wplan, sources
from tests.test_widget_definitions_router import BASE, PAID, _client, _code, _fresh  # noqa: F401
from tests.test_widget_sources import UID, add_trade, conn  # noqa: F401

GOOD = {"v": 1, "source": "closed_trades", "measures": [{"key": "win_rate"}],
        "range": {"token": "last_90d"}, "split": {"by": "setup"}, "view": {"type": "bar"}}
BAD = {**GOOD, "measures": [{"key": "no_such_measure"}]}


class Fake:
    def __init__(self, *answers):
        self.answers = list(answers)
        self.calls: list[dict] = []

    def write_plan(self, *, system_prompt, messages, user_id="unknown"):
        self.calls.append({"system": system_prompt, "messages": messages, "user_id": user_id})
        a = self.answers.pop(0)
        if isinstance(a, Exception):
            raise a
        return a if isinstance(a, str) else json.dumps(a)


def _validate(raw):
    return wplan.validate_plan(json.loads(json.dumps(raw)), sources.CATALOG)


def _vocab():
    return wdr._static_vocabulary(False, True)


def _ask(fake, q="win rate by setup"):
    return ask.ask(q, _vocab(), fake, _validate, user_id="u1")


# ── the service ──────────────────────────────────────────────────────────────────────────


def test_every_example_the_model_is_shown_is_a_plan_the_engine_accepts():
    for q, p in ask.EXAMPLES:
        assert _validate(p)["source"] == p["source"], q


def test_the_model_is_told_the_whole_vocabulary_and_nothing_else():
    v = _vocab()
    prompt = ask.system_prompt(v)
    assert len(v["measures"]) >= 40 and len(v["sources"]) >= 2
    for m in v["measures"]:
        assert f"  {m['key']}: " in prompt, m["key"]
    for s in v["sources"]:
        assert f"  {s['key']}: " in prompt, s["key"]
    for r in v["ranges"]:
        assert r["token"] in prompt
    fake = Fake({"plan": GOOD})
    _ask(fake, "  win rate\n by   setup ")
    call = fake.calls[0]
    # what is sent: the vocabulary, and the member's question with its spaces tidied. Nothing else.
    assert call["system"] == prompt
    assert call["messages"] == [{"role": "user", "content": "win rate by setup"}]


def test_a_good_answer_comes_back_as_the_validated_plan():
    fake = Fake("Here you go:\n" + json.dumps({"plan": GOOD}) + "\nAnything else?")
    got = _ask(fake)
    assert got == _validate(GOOD) and len(fake.calls) == 1


def test_a_refused_plan_is_sent_back_once_with_the_engines_own_sentence():
    fake = Fake({"plan": BAD}, {"plan": GOOD})
    assert _ask(fake) == _validate(GOOD)
    with pytest.raises(wplan.PlanError) as why:
        _validate(BAD)
    second = fake.calls[1]["messages"]
    assert [m["role"] for m in second] == ["user", "assistant", "user"]
    assert str(why.value) in second[2]["content"] and "no_such_measure" in second[1]["content"]


def test_two_refused_plans_is_the_one_sentence_and_no_third_call():
    fake = Fake({"plan": BAD}, {"plan": BAD}, {"plan": GOOD})
    with pytest.raises(ask.AskRefused) as e:
        _ask(fake)
    assert e.value.sentence == ask.S_CANNOT and len(fake.calls) == ask.ATTEMPTS == 2


@pytest.mark.parametrize("answer", [
    {"cannot": True}, {"cannot": True, "plan": GOOD}, "I think your win rate is 62%.", "", {"plan": "x"},
    {"name": "Win rate 62%"}, "[1, 2]", "{not json}",
])
def test_anything_that_is_not_a_plan_is_the_one_sentence_never_the_models_words(answer):
    fake = Fake(answer)
    with pytest.raises(ask.AskRefused) as e:
        _ask(fake)
    assert e.value.sentence == ask.S_CANNOT and len(fake.calls) == 1


def test_a_model_that_cannot_be_reached_says_so():
    with pytest.raises(ask.AskRefused) as e:
        _ask(Fake(RuntimeError("boom: sk-secret")))
    assert e.value.sentence == ask.S_UNREACHABLE


def test_an_empty_or_long_question_never_reaches_the_model():
    fake = Fake({"plan": GOOD})
    for q, want in (("", ask.S_EMPTY), ("   \n ", ask.S_EMPTY), (None, ask.S_EMPTY), (7, ask.S_EMPTY),
                    ("x" * (ask.MAX_QUESTION + 1), ask.S_TOO_LONG)):
        with pytest.raises(ask.AskRefused) as e:
            _ask(fake, q)
        assert e.value.sentence == want
    assert fake.calls == []
    assert _ask(fake, "x" * ask.MAX_QUESTION)                      # exactly the limit is asked


# ── the route ────────────────────────────────────────────────────────────────────────────


@pytest.fixture()
def asked(conn, monkeypatch):   # noqa: F811
    fake = Fake({"plan": GOOD})
    monkeypatch.setattr(wdr, "ask_client_factory", lambda: fake)
    monkeypatch.setattr(unified_coach, "get_or_create", lambda c, uid: {"compassEnabled": True})
    monkeypatch.setattr(compass_cost_guard, "over_budget", lambda: False)
    monkeypatch.setattr(compass_daily_caps, "take", lambda door, uid: True)
    return fake


def _post(q="win rate by setup", user=PAID, **extra):
    return _client(user).post(BASE + "/ask", json={"question": q, **extra})


def test_the_route_answers_the_plan_the_engines_title_and_the_engines_numbers(asked):
    r = _post()
    assert r.status_code == 200, r.text
    got = r.json()
    valid = _validate(GOOD)
    assert got["plan"] == valid
    assert got["name"] == wplan.default_name(valid, sources.CATALOG)
    assert got["payload"]["view"] == "bar" and got["payload"]["def"]["measures"] == [{"key": "win_rate"}]
    assert asked.calls[0]["user_id"] == PAID["id"]


def test_a_question_that_is_no_widget_is_422_with_the_sentence(asked):
    asked.answers[:] = [{"cannot": True}]
    r = _post("what is the weather")
    assert (r.status_code, _code(r), r.json()["detail"]["message"]) == (422, "cannot", ask.S_CANNOT)


def test_who_may_ask_and_that_a_refusal_never_calls_the_model(asked, monkeypatch):
    assert _post("").status_code == 400 and _post("x" * 301).status_code == 400
    monkeypatch.setattr(unified_coach, "get_or_create", lambda c, uid: {"compassEnabled": False})
    r = _post()
    assert (r.status_code, _code(r)) == (403, "compass_off")
    monkeypatch.setattr(unified_coach, "get_or_create", lambda c, uid: {"compassEnabled": True})
    monkeypatch.setattr(compass_cost_guard, "over_budget", lambda: True)
    r = _post()
    assert (r.status_code, _code(r)) == (429, "paused")
    monkeypatch.setattr(compass_cost_guard, "over_budget", lambda: False)
    took = []
    monkeypatch.setattr(compass_daily_caps, "take", lambda door, uid: took.append((door, uid)) or False)
    r = _post()
    assert (r.status_code, _code(r)) == (429, "daily_cap")
    assert r.json()["detail"]["message"] == compass_daily_caps.ASK_WIDGET.sentence
    assert took == [(compass_daily_caps.ASK_WIDGET, PAID["id"])]
    assert asked.calls == []                                        # none of those spent a model call
    unpaid = {**PAID, "plan": None, "role": "member"}
    assert _post(user=unpaid).status_code in (402, 403)
    assert asked.calls == []


def test_ten_questions_a_minute_then_the_rate_sentence(asked):
    asked.answers[:] = [{"plan": GOOD}] * 20
    codes = [_post().status_code for _ in range(11)]
    assert codes == [200] * 10 + [429]
    assert len(asked.calls) == 10


def test_the_sentences_a_member_reads_use_member_words():
    banned = ("definition", "shelf", "source", "plan", "scope", "json", "model", "llm", "prompt")
    for s in (ask.S_EMPTY, ask.S_TOO_LONG, ask.S_CANNOT, ask.S_UNREACHABLE, wdr.S_ASK_RATE,
              wdr.S_ASK_NO_COMPASS, wdr.S_ASK_BUDGET, compass_daily_caps.ASK_WIDGET.sentence):
        assert s.endswith(".") and not any(b in s.lower() for b in banned), s
        assert "—" not in s
