"""⭐⭐ G5 / G6 -- HOUSE DEFINITIONS A MEMBER CAN MAKE THEIR OWN, AND EVERY ASSUMPTION AS A ONE-TAP CHANGE.

Held here:
  * THE REGISTRY OWNS NO DEFINITION: UCT's number for a house term is read from the artifact the term cites (the ADR %
    length is the Screener twin's own window), and the new terms (ADR %, VCP, Stage 2) live in the one trader-terms file;
  * a member's own number is a closed whole number in the term's range, in their own account row, set and forgotten from
    Settings (``/assistant-memory``), and shown there beside UCT's meaning;
  * the door writes it into the request when the request names the term with no number of its own, says in the
    read-back it was THEIR definition, and REFUSES (for repair) a change that does not use it: never a read-back that
    says "yours" over UCT's number;
  * a flip the member pressed (``readings``) reads the term as UCT's; a number the member wrote wins over their saved one;
  * a term with no published number (an undercut and rally) is not asked when the member has their own;
  * every door choice of a change (UCT's standard, the member's own number) comes back as a flip: the request that
    changes it, and nothing else;
  * a VCP and Stage 2 have no published rule: the door asks, with no model call.

No paid calls: every model call is the scripted stub of ``test_p2_truth_server``.
"""
from __future__ import annotations

import datetime as dt
import json

import pytest

from api.services import chart_twins
from api.services import definition_conversation as dc
from api.services import house_terms
from api.services import indicator_memory as im
from api.services import trader_terms
from tests.test_p2_truth_server import call, conv, emits, empty_view, env, model, num, op  # noqa: F401
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name

CHART = {"sym": "NVDA", "tf": "D"}
DAY = dt.date(2026, 11, 30)
S = lambda n: {"type": "series", "name": n}  # noqa: E731


@pytest.fixture
def account():
    return {}


def memory_of(account, user_id="u1"):
    return im.Memory(user_id, reader=lambda u: account.get(u),
                     writer=lambda u, text: account.pop(u, None) if text is None else account.__setitem__(u, text),
                     today=lambda: DAY)


def adr(n):
    tree = op("*", op("-", call("sma", op("/", S("high"), S("low")), num(n)), num(1)), num(100))   # the classic ADR %
    return env(0, [{"op": "create", "name": f"ADR % ({n})", "placement": "pane", "outputs": [{"key": "adr", "tree": tree}]}])


def sent(client, i=0):
    content = client.calls[i]["messages"][0]["content"]
    return content if isinstance(content, str) else json.dumps(content)


def said(r):
    return [a["text"] for a in r["envelope"]["assumptions"]]


# ── the registry derives, never restates ──

def test_UCTs_number_is_read_from_the_cited_artifact():
    t = trader_terms.term("adr_percent")
    assert t["source"] == {"kind": "chart_twin", "column": "adr_pct"}
    assert trader_terms.firm_tree(t) is chart_twins.TWINS["adr_pct"]
    assert house_terms.house_number(t) == 20
    assert house_terms.house_number(trader_terms.term("undercut_and_rally")) is None     # UCT publishes none: asked


def test_the_new_terms_are_found_in_a_members_words():
    assert [h["id"] for h in trader_terms.found("plot my ADR %")] == ["adr_percent"]
    assert [h["id"] for h in trader_terms.found("average daily range")] == ["adr_percent"]
    assert [h["id"] for h in trader_terms.found("mark a VCP")] == ["vcp"]
    assert [h["id"] for h in trader_terms.found("shade Stage 2")] == ["stage_2"]
    assert trader_terms.found("a madrid stage") == []


# ── the member's own number: closed, in range, theirs ──

def test_a_member_sets_and_forgets_their_own_number(account):
    mem = memory_of(account)
    assert dc.set_memory(mem, "term_adr_percent", 21) is True
    assert house_terms.override_of(mem, trader_terms.term("adr_percent")) == 21
    for bad in (1, 261, 2.5, True, "21", None):
        assert dc.set_memory(mem, "term_adr_percent", bad) is False, bad
    assert dc.set_memory(mem, "term_nope", 21) is False
    view = dc.memory_view(mem)
    rows = {r["term"]: r for r in view["terms"]}
    assert rows["adr_percent"]["house_number"] == 20 and rows["adr_percent"]["mine"]["value"] == 21
    assert "20 bars" in rows["adr_percent"]["house"] and "21 bars" in rows["adr_percent"]["mine"]["said"]
    assert rows["undercut_and_rally"]["mine"] is None and view["remembers"] == 1
    assert mem.forget("term_adr_percent") is True and dc.memory_view(mem)["remembers"] == 0
    # only a number is ever stored: the account row holds no sentence
    dc.set_memory(mem, "term_adr_percent", 14)
    assert json.loads(account["u1"])["choices"]["term_adr_percent"]["value"] == 14


def test_readings_keep_only_the_one_value_for_known_terms():
    assert house_terms.clean_readings({"adr_percent": "house", "vcp": "house", "x": "house", "undercut_and_rally": "mine"}) \
        == {"adr_percent": "house"}
    assert house_terms.clean_readings(["adr_percent"]) == {}


# ── the door uses it, says so, and holds the change to it ──

def test_the_members_own_ADR_is_built_said_and_offered_back_as_UCTs(conv, account, clean_env, model):
    mem = memory_of(account)
    dc.set_memory(mem, "term_adr_percent", 21)
    client = model([emits(adr(21))])
    r = conv.converse("plot the ADR", user_id="u1", view=empty_view(0), chart=CHART, memory=mem, accepts=["note.by"])
    assert r["ok"] is True and r["disposition"] == "change" and len(client.calls) == 1, r
    assert "plot the ADR. ADR % over the last 21 bars" in sent(client)
    assert any(t.startswith("“ADR” is read as your own definition: the average of (high / low - 1) over the last 21 "
                            "bars") and "UCT's uses 20." in t for t in said(r))
    # one sentence for the term, theirs: never a second one calling it UCT's or "the numbers you gave"
    assert not any("UCT's definition" in t or "numbers you gave" in t for t in said(r))
    flip = next(f for f in r["flips"] if f["id"] == "term:adr_percent")
    assert flip["choices"] == [{"label": "Use UCT's (20 bars)", "message": "plot the ADR",
                                "readings": {"adr_percent": "house"}}]


def test_a_change_that_ignores_the_members_number_is_repaired_and_never_offered_under_their_name(conv, account, clean_env, model):
    mem = memory_of(account)
    dc.set_memory(mem, "term_adr_percent", 21)
    client = model([emits(adr(20)), emits(adr(21))])
    r = conv.converse("plot the ADR", user_id="u1", view=empty_view(0), chart=CHART, memory=mem)
    # (#4890) the named-condition check reads the member's own number too, and speaks first; one repair either way
    assert r["ok"] is True and len(client.calls) == 2 and r["refused_attempts"][0]["gate"] == "envelope:self-verify"
    assert "21 bars" in str(client.calls[1]["messages"][-1])
    client = model([emits(adr(20)), emits(adr(20))])
    r = conv.converse("plot the ADR", user_id="u1", view=empty_view(0), chart=CHART, memory=mem)
    assert r["ok"] is False and r["gate"] == "envelope:house-number-unused" and "envelope" not in r
    assert r["reason"] == dc.REFUSALS["envelope:house-number-unused"] or "your own number" in r["reason"]


def test_a_pressed_flip_reads_UCTs_and_the_members_own_number_wins(conv, account, clean_env, model):
    mem = memory_of(account)
    dc.set_memory(mem, "term_adr_percent", 21)
    client = model([emits(adr(20))])
    r = conv.converse("plot the ADR", user_id="u1", view=empty_view(0), chart=CHART, memory=mem, accepts=["note.by"],
                      readings={"adr_percent": "house"})
    assert r["ok"] is True and "over the last 21 bars" not in sent(client)
    assert any(t.startswith("“ADR” is read as UCT's definition") for t in said(r))
    assert "flips" not in r or not any(f["id"] == "term:adr_percent" for f in r["flips"])
    # a number written beside the term is the member's own for this request
    client = model([emits(adr(10))])
    r = conv.converse("plot a 10 day ADR", user_id="u1", view=empty_view(0), chart=CHART, memory=mem)
    assert r["ok"] is True and "over the last 21 bars" not in sent(client)


def test_an_undercut_and_rally_is_not_asked_when_the_member_has_their_own_lookback(conv, account, clean_env, model):
    mem = memory_of(account)
    dc.set_memory(mem, "term_undercut_and_rally", 20)
    tree = call("lowest", S("low"), num(20))
    client = model([emits(env(0, [{"op": "create", "name": "U&R", "outputs": [{"tree": tree}]}]))])
    r = conv.converse("mark an undercut and rally", user_id="u1", view=empty_view(0), chart=CHART, memory=mem)
    assert r["ok"] is True and r["disposition"] == "change" and len(client.calls) == 1, r
    assert "mark an undercut and rally. The lowest low of the last 20 bars" in sent(client)
    flip = next(f for f in r["flips"] if f["id"] == "term:undercut_and_rally")
    assert [c["label"] for c in flip["choices"]] == ["The lowest low of the last 10 bars", "The lowest low of the last 50 bars"]
    assert flip["choices"][0]["message"] == "mark an undercut and rally. The lowest low of the last 10 bars"
    # without one, the door builds with UCT's house lookback (10 bars, the undercut-and-reclaim detector's: #3576/S124,
    # tests/test_trader_terms.py), in one call, and never asks; the member's 20 is no longer in the request
    tree10 = call("lowest", S("low"), num(10))
    client = model([emits(env(0, [{"op": "create", "name": "U&R", "outputs": [{"tree": tree10}]}]))])
    r = conv.converse("mark an undercut and rally", user_id="u1", view=empty_view(0), chart=CHART, memory=memory_of({}))
    assert r["ok"] is True and r["disposition"] == "change" and len(client.calls) == 1, r
    assert "The lowest low of the last 10 bars" in sent(client) and "last 20 bars" not in sent(client)


# ── G5: the door's own choices come back as flips ──

def test_UCTs_standard_comes_back_as_the_requests_that_change_it(conv, account, clean_env, model):
    tree = op("/", S("close"), {"type": "sym", "value": "SPY", "args": [S("close")]})
    model([emits(env(0, [{"op": "create", "name": "RS vs SPY", "placement": "pane",
                          "outputs": [{"key": "rs", "tree": tree}]}]))])
    r = conv.converse("Show relative strength", user_id="u1", view=empty_view(0), chart=CHART, memory=memory_of(account))
    assert r["ok"] is True and r["standard"] == ["benchmark"]
    flip = next(f for f in r["flips"] if f["id"] == "q:benchmark")
    q = dc.clarify_registry()["benchmark"]
    assert flip["about"].endswith(q["standard"]) and len(flip["choices"]) == house_terms.MAX_FLIP_CHOICES
    others = [c for c in q["choices"] if c != q["standard"]]
    assert flip["choices"][0] == {"label": f"Use {others[0]}", "message": f"Show relative strength. {others[0]}"}


def test_a_flip_is_never_offered_over_the_size_limit_and_a_question_turn_has_none():
    long = "x" * (dc.MAX_MESSAGE_CHARS - 3)
    out = house_terms.flips(long, applied=[], used=[("benchmark", dc.clarify_registry()["benchmark"]["standard"])],
                            registry=dc.clarify_registry(), readings={}, max_chars=dc.MAX_MESSAGE_CHARS)
    assert out == []


# ── no published rule: asked ──

@pytest.mark.parametrize("words, qid", [("mark a wedge drop", "term-wedge-drop"), ("shade stage 2", "term-stage-2")])
def test_a_wedge_drop_and_stage_2_are_asked_with_no_model_call(conv, clean_env, model, words, qid):
    # (the VCP left this list on 2026-12-01, #3633/S129: it has a house definition now, `trader_terms.json`, and is built)
    assert trader_terms.term("vcp")["definition"] and not trader_terms.term("vcp").get("ask")
    client = model([])
    r = conv.converse(words, user_id="u1", view=empty_view(0), chart=CHART)
    assert r["turn"] == "question" and r["asked_by"] == "door" and client.calls == []
    assert r["envelope"]["questions"][0]["id"] == qid and "choices" not in r["envelope"]["questions"][0]


# ── the guard, by itself ──

def test_the_guard_reads_every_number_a_change_builds_with():
    applied = [{"id": "adr_percent", "n": 21, "wrote": "ADR"}]
    assert house_terms.override_problem(adr(21), applied) is None
    assert "21" in house_terms.override_problem(adr(20), applied)
    slot = {**adr(20), "ops": [{"op": "set_slot", "slot": "value#1", "value": 21}]}
    assert house_terms.override_problem(slot, applied) is None
    setting = {**adr(20), "ops": [{"op": "create", "name": "x", "inputs": [{"key": "len", "default": 21}], "outputs": []}]}
    assert house_terms.override_problem(setting, applied) is None
    assert house_terms.override_problem({**adr(20), "disposition": "answer"}, applied) is None
    assert house_terms.override_problem(adr(20), []) is None
