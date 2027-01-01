"""(2026-12-17) THE REPLY CHECK: the writer's reply is checked against the code it ships with (`script_reply.checked_reply`).

One reply-only call after the build, only while the turn has room and the spend caps allow; the answer is the text between
<reply> tags; anything else (off, no room, a failure, no tags, code styling, a stub) leaves the reply as the writer wrote it.
"""
from __future__ import annotations

import inspect

import pytest

from api.services import definition_conversation as dconv
from api.services import script_js_conversation as sjs
from api.services import script_reply as sr
from tests.test_door_empty_reply import _Client, caps_open  # noqa: F401 -- helper and autouse fixture by name

CODE = "indicator({ name: 'EMA', inputs: { len: { type: 'int', default: 20, label: 'Length' } } })"
PRIOR = CODE.replace("20", "10")
DRAFT = "An EMA line is drawn on the candles. Each line's length can be changed in the settings."
CHECKED = "An EMA line is drawn on the candles. Its Length (20) can be changed in the settings."


@pytest.fixture
def client(monkeypatch):
    c = _Client("<reply>" + CHECKED + "</reply>")
    monkeypatch.setattr("api.services.engine._get_anthropic_client", lambda: c, raising=True)
    monkeypatch.setattr(dconv, "soft_repair_fits", lambda *_, **__: True)
    monkeypatch.delenv(sr.REPLY_CHECK_ENV, raising=False)
    return c


def _check(draft=DRAFT, code=CODE, **kw):
    calls = []
    got = sr.checked_reply("a 20 EMA", code, draft, "js", last_call_s=10.0, user_id="u1", market_date="2026-12-17",
                           cap_usd=100.0, calls=calls, **kw)
    return got, calls


def test_the_check_sends_the_ask_the_code_and_the_draft_and_says_what_is_inside_the_tags(client):
    got, calls = _check(prior_code=PRIOR)
    assert got["reply"] == CHECKED and len(calls) == 1 and calls[0]["reply_check"] and "reply_call" not in calls[0]
    kw = client.calls[0]
    body = kw["messages"][0]["content"]
    assert kw["system"] == sr.check_system() and "tools" not in kw   # (2026-12-22) `CHECK_SYSTEM` and the facts added since
    assert kw.get("output_config", {"effort": "low"})["effort"] == "low"
    assert "a 20 EMA" in body and CODE in body and DRAFT in body and PRIOR in body
    assert body.index("<previous_code>") < body.index("<code>") < body.index("<draft>")


def test_a_first_build_sends_no_previous_code(client):
    _check()
    assert "previous_code" not in client.calls[0]["messages"][0]["content"]


@pytest.mark.parametrize("text", [
    CHECKED,                                            # no tags: working notes could be in it
    "Changes: one input. <reply></reply>",              # nothing inside
    "<reply>Fine.</reply>",                             # a stub
    "<reply>The `len` input sets the length of the line drawn on the candles.</reply>",   # code styling
    "<reply>indicator({ name: 'x' })</reply>",          # code
])
def test_an_answer_that_is_not_a_usable_reply_leaves_the_draft(client, text):
    client.text = text
    assert _check()[0]["reply"] == ""


def test_working_notes_outside_the_tags_are_never_said(client):
    client.text = "Changes: length 20, one input only.\n\n<reply>" + CHECKED + "</reply>\nDone."
    assert _check()[0]["reply"] == CHECKED


@pytest.mark.parametrize("value,made", [("off", 0), ("0", 0), ("false", 0), ("on", 1), ("", 1)])
def test_the_kill_switch(client, monkeypatch, value, made):
    monkeypatch.setenv(sr.REPLY_CHECK_ENV, value)
    got, _ = _check()
    assert len(client.calls) == made and bool(got["reply"]) == bool(made)


def test_no_room_or_a_spend_cap_makes_no_call(client, monkeypatch):
    monkeypatch.setattr(dconv, "soft_repair_fits", lambda *_, **__: False)
    monkeypatch.setattr(dconv, "schema_repair_fits", lambda *_, **__: False)
    trace = {}
    assert _check(trace=trace)[0]["reply"] == "" and client.calls == [] and trace == {"reply_check": "no_room"}
    monkeypatch.setattr(dconv, "soft_repair_fits", lambda *_, **__: True)
    from api.services import definition_concierge as dc
    monkeypatch.setattr(dc, "spend_for", lambda *a, **k: 100.0)
    trace = {}
    assert _check(trace=trace)[0]["reply"] == "" and client.calls == [] and trace == {"reply_check": "cap"}


def test_nothing_to_check_makes_no_call(client):
    assert _check(draft="  ")[0]["reply"] == "" and _check(code="")[0]["reply"] == "" and client.calls == []


def test_a_failure_never_raises(monkeypatch):
    def boom():
        raise RuntimeError("down")
    monkeypatch.setattr("api.services.engine._get_anthropic_client", boom, raising=True)
    monkeypatch.setattr(dconv, "soft_repair_fits", lambda *_, **__: True)
    monkeypatch.delenv(sr.REPLY_CHECK_ENV, raising=False)
    trace = {}
    assert _check(trace=trace)[0]["reply"] == "" and trace == {"reply_check": "failed"}


def test_the_check_is_on_unless_switched_off(monkeypatch):
    monkeypatch.delenv(sr.REPLY_CHECK_ENV, raising=False)
    assert sr.reply_check_on()


def test_the_empty_reply_call_still_traces_and_bills_under_its_own_name(client):
    client.text = "It draws one EMA line on the candles and nothing else at all."
    calls, trace = [], {}
    got = sr.model_reply("a 20 EMA", CODE, "js", last_call_s=10.0, user_id="u1", market_date="2026-12-17",
                         cap_usd=100.0, calls=calls, trace=trace)
    assert got["reply"].startswith("It draws") and calls[0]["reply_call"] and trace == {"reply_call": "said"}
    assert client.calls[0]["system"] == sr.REPLY_SYSTEM


def test_the_js_lane_checks_a_written_reply_and_keeps_it_when_the_check_says_nothing():
    src = inspect.getsource(sjs)
    at = src.index("script_reply.checked_reply(message, source, reply, \"js\"")
    assert src.index("script_reply.model_reply(") < at < src.index("said = reply or door_reply(source)")
    block = src[at:src.index("said = reply or door_reply(source)")]
    assert 'reply = got["reply"] or reply' in block and 'prior_code=(prior or {}).get("source")' in block
    branch = src[src.rindex("\n            el", 0, at):at]                 # the branch of `ship` the call stands in
    assert branch.startswith("\n            elif reply and source and not held:")


# ── the hard rule behind the check: candles are said coloured only when the program colours them ───────────────────────
MARKER = "indicator({ name: 'X', pane: 'price', outputs: { up: { type: 'marker', color: '#00bcd4', barColor: true } } })"
PAINTS = MARKER.replace("{ type: 'marker', color: '#00bcd4', barColor: true }",
                        "{ type: 'marker' }, paint: { type: 'barcolor', color: '#2962ff' }")
HIST = "indicator({ name: 'X', pane: 'own', outputs: { h: { type: 'histogram', color: '#00bcd4', barColor: true } } })"
FALSE_CLAIMS = ["An aqua triangle under the bar, with the bar itself coloured.",
                "Blue triangles under the candles, with the candle coloured too.", "Those bars are also coloured.",
                "Candles are tinted to match the dots.", "It colours the signal candle blue.",
                "Coloured candles mark the breaks."]


@pytest.mark.parametrize("sentence", FALSE_CLAIMS)
def test_a_reply_that_says_candles_are_coloured_over_a_marker_that_colours_itself_is_a_problem(sentence):
    assert "barcolor" in sjs.reply_fidelity_problems(sentence, MARKER)[0]["why"]
    assert sjs.reply_fidelity_problems(sentence, PAINTS) == []          # CONTROL: the program does paint candles


@pytest.mark.parametrize("sentence", [
    "An aqua triangle sits under the bar, coloured aqua by default.", "The dots are coloured teal under price.",
    "The marker is coloured by direction.", "Want the candles coloured too?", "The candles are not coloured.",
    "Each bar where RSI crosses is marked.", "The triangle under the bar is painted aqua.",
    "I can colour the signal candles if you like.", "Want me to colour the candles as well?",
    "It does not colour the candles."])
def test_CONTROL_a_colour_of_the_mark_an_offer_or_a_denial_is_no_claim(sentence):
    assert sjs.reply_fidelity_problems(sentence, MARKER) == []


def test_a_histograms_bars_are_its_own_but_its_candles_are_not():
    assert sjs.reply_fidelity_problems("The bars are coloured green above zero.", HIST) == []
    assert sjs.reply_fidelity_problems("The candles are coloured green.", HIST)


def test_the_false_sentence_is_cut_from_what_is_said():
    said, cut = sjs.with_reply_fidelity("Blue triangles mark each surge. Those bars are also coloured.", MARKER)
    assert cut and "coloured" not in said and said.startswith("Blue triangles mark each surge.")
