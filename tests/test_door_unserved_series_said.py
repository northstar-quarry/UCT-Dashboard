"""A SERIES UCT IS NOT SERVING RIGHT NOW IS SAID, AT ONCE (2026-12-11, canary A0 breadth-004, lane L).

"New highs minus new lows on the NYSE" names a series UCT holds (`NYSE:NETHL`). While the exchange breadth build is not
served, the model learned it only from a refusal, its honest decline was cut as a false limit ("UCT serves New 52-Week
Highs"), and the turn went to the JavaScript lane, which cannot read the series either, until the 120 s ceiling. Held:
the serving state is a fact in every lane's turn, the true sentence stands, and nothing is handed to another lane.
Stubs only, no paid calls.
"""
from __future__ import annotations

import pytest

from api.services import definition_conversation as dc
from api.services import script_js_conversation as sjs
from tests.test_ai_edit_script_indicators import lane  # noqa: F401 -- `lane` is a fixture by name
from tests.test_door_capable_lane import ask, bench, builds, declines
from tests.test_door_pine_decline_to_js import js_writes, tools_called
from tests.test_p2_truth_server import conv, model  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name


@pytest.fixture(autouse=True)
def _formula_first_routing(monkeypatch):
    """(2026-12-12) these pin the formula-first routing, kept as the rollback (`DOOR_ONE_LANE=off`); the default one
    JavaScript lane is pinned in `tests/test_door_one_js_lane.py`."""
    monkeypatch.setenv("DOOR_ONE_LANE", "off")


ASK = "net new highs minus new lows on the NYSE with a 10 day average"
SAID = "NYSE new highs and new lows are not being served right now, so nothing was built."


@pytest.fixture
def down(monkeypatch):
    """NYSE breadth out of service, every other family served."""
    monkeypatch.setattr(dc, "_breadth_refusal", lambda t: "not serving NYSE right now" if str(t).startswith("NYSE:") else None)


@pytest.fixture
def up(monkeypatch):
    monkeypatch.setattr(dc, "_breadth_refusal", lambda t: None)


def nyse(revision=0, op="create"):
    tree = {"type": "sym", "value": "NYSE:NETHL", "args": [{"type": "series", "name": "close"}]}
    one = {"key": "net", "tree": tree, "label": "Net new highs"}
    return builds([{"op": "create", "name": "Net new highs", "placement": "pane", "outputs": [one]}] if op == "create"
                  else [{"op": "add_output", **one}], "Net new highs on the NYSE.", revision)


def test_THE_VOCABULARY_holds_the_net_series_for_each_exchange():
    assert {"NYSE:NETHL", "NASDAQ:NETHL"} <= set(dc.formula_data_reads())


def test_THE_FACT_follows_the_serving_gate(down):
    assert dc.unserved_breadth_families() == {"NYSE": "NYSE"}
    assert "NYSE:*" in str(dc.unserved_family_notes()) and "NASDAQ:*" not in str(dc.unserved_family_notes())
    assert "NYSE:*" in dc.unserved_named_script_facts(ASK)


def test_CONTROL_nothing_is_said_while_every_family_is_served(up):
    assert dc.unserved_breadth_families() == {} and dc.unserved_family_notes() == {}
    assert "NOT SERVED RIGHT NOW" not in dc.unserved_named_script_facts(ASK)


def test_one_served_series_keeps_the_family(monkeypatch):
    monkeypatch.setattr(dc, "_breadth_refusal", lambda t: None if t == "NYSE:NETHL" else "down")
    assert "NYSE" not in dc.unserved_breadth_families() and "NASDAQ" in dc.unserved_breadth_families()


def test_THE_CASE_the_model_is_told_first_and_its_true_sentence_stands_in_one_call(conv, clean_env, model, lane, down):
    client = model([declines("Not served: NYSE", SAID), js_writes()])
    r = ask(conv, ASK)
    assert "every NYSE:* breadth series" in str(client.calls[0]["messages"])
    assert "not being served right now" in (r.get("reply") or r.get("reason") or ""), r
    assert tools_called(client) == [dc.TOOL_NAME]          # never repaired as a false limit, never handed on


def test_CONTROL_a_family_that_is_served_is_not_declared_away(conv, clean_env, model, lane, up):
    client = model([declines("Not served: NYSE", "It is not served."), js_writes(), js_writes()])
    ask(conv, ASK)
    assert len(tools_called(client)) > 1


@pytest.mark.parametrize("on_bench", [False, True])
def test_THE_CASE_a_read_refused_as_unserved_is_never_handed_to_another_lane(conv, clean_env, model, lane, down, on_bench):
    v, rev, op = (bench(), 1, "add_output") if on_bench else (None, 0, "create")
    client = model([nyse(rev, op), declines(None, SAID, rev), js_writes()])
    r = ask(conv, ASK, v)
    assert sjs.TOOL_NAME not in tools_called(client), tools_called(client)
    assert r.get("turn") != "js" and "not being served right now" in (r.get("reply") or ""), r


def test_THE_CASE_refused_twice_the_member_is_told_exactly_that(conv, clean_env, model, lane, down):
    client = model([nyse(), nyse(), js_writes()])
    r = ask(conv, ASK)
    assert r["ok"] is False and sjs.TOOL_NAME not in tools_called(client)
    assert "not serving right now" in r["reason"] and "NYSE:NETHL" in r["reason"]
    assert "Ask again and" not in r["reason"] and "authority" not in r["reason"]


def test_CONTROL_while_served_the_net_series_is_read_in_one_call(conv, clean_env, model, lane, up):
    client = model([nyse()])
    r = ask(conv, "net new highs minus new lows on the NYSE")        # (no average asked: every named part is built)
    assert tools_called(client) == [dc.TOOL_NAME] and r["ok"] is True, r.get("reason")


def test_CONTROL_a_false_limit_about_a_served_series_goes_to_the_script_lane(conv, clean_env, model, lane, down):
    client = model([declines(None, "UCT serves no new-lows count."), declines(None, "No."), js_writes()])
    ask(conv, "plot new lows")
    assert tools_called(client)[0] == dc.TOOL_NAME and tools_called(client).count(dc.TOOL_NAME) == 1


TRUE_NOW = "UCT does not serve new 52-week highs for the NYSE right now."


def test_THE_TRACE_flags_the_sentence_only_while_the_family_is_served(monkeypatch):
    from api.services import capability_registry as reg
    assert [c["kind"] for c in reg.false_limits(TRUE_NOW, "formula")] == ["data"]      # the registry alone says false
    answer = {"disposition": "answer", "reply": TRUE_NOW}
    monkeypatch.setattr(dc, "_breadth_refusal", lambda t: "down" if str(t).startswith("NYSE:") else None)
    assert dc.claimed_limits(answer) == []
    monkeypatch.setattr(dc, "_breadth_refusal", lambda t: None)                         # CONTROL: served, so it is false
    assert [c["verdict"] for c in dc.claimed_limits(answer)] == ["false-limit"]


@pytest.mark.parametrize("note", ["Not served: NYSE", None])
def test_THE_CASE_on_the_bench_the_true_decline_is_not_argued_with(conv, clean_env, model, lane, down, note):
    """(canary A2m breadth-004, "Nasdaq") said in the reply alone or declared in the note, one call is enough."""
    client = model([declines(note, SAID, 1), js_writes()])
    ask(conv, "switch it to the NYSE", bench())
    assert tools_called(client) == [dc.TOOL_NAME]


def test_CONTROL_us_is_a_family_only_in_capitals(monkeypatch):
    monkeypatch.setattr(dc, "_breadth_refusal", lambda t: "down")
    assert dc.names_a_family_down("The US count is down.") and dc.names_a_family_down("Nasdaq highs")
    assert not dc.names_a_family_down("Tell us which one you want.")
