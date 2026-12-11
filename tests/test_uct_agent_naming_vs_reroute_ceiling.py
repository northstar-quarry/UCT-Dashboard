"""T-002 (ENG-TRACKED): the background chat-naming call vs the 2-call ceiling of its request.

Before: the naming call of a chat's FIRST message ran right after the reply, as one of that request's two calls, so the
browser's reroute of the same message (a repair, an R1 rail challenge) was refused 400. Now naming starts only once the turn
SETTLES: the reply carries `nameAfterSettle`, and the browser's POST /api/agent/settle (after every reroute of the message has
run) names the chat in the background. The ceiling is NOT raised (budget.DEFAULT_MAX_CALLS stays 2).

Pins: naming never takes the reroute's call; a settled new chat is named exactly once; the turn itself makes no extra call and
waits on nothing (its reply is not held up by naming: there is no naming work on the turn's own request path any more)."""
from __future__ import annotations

from api.services.uct_agent import budget, store, turn
from tests.test_uct_agent_spend_limits import ADMIN, ENV, _caller, client, clean  # noqa: F401

NAMED = {**ENV, "title": "Weekly Chart Switch"}


def _naming(calls):
    return [c for c in calls if c.get("max_tokens") == 64]


def _title(cid):
    return store.title_info(ADMIN["id"], cid)


def test_the_ceiling_is_not_raised():
    assert budget.DEFAULT_MAX_CALLS == 2 and budget.max_calls() == 2


def test_a_first_message_turn_makes_one_call_and_leaves_naming_until_it_settles(client, monkeypatch):
    calls = []
    monkeypatch.setattr(turn, "_default_caller", _caller(calls, ENV))
    r = client.post("/api/agent/turn", json={"message": "switch to weekly"})
    assert r.status_code == 200 and r.json()["nameAfterSettle"] is True
    cid = r.json()["conversationId"]
    assert len(calls) == 1 and _naming(calls) == []                 # no naming call on the turn's own request path
    assert budget.calls_used(budget.latest_request(ADMIN["id"])) == 1
    assert _title(cid)["source"] is None                            # still on the first-message name


def test_naming_never_takes_the_reroute_call_of_a_first_message(client, monkeypatch):
    """eb5809a9's pin, inverted to the fix: the reroute of a chat's first message gets its call."""
    calls = []
    monkeypatch.setattr(turn, "_default_caller", _caller(calls, ENV))
    r = client.post("/api/agent/turn", json={"message": "switch to weekly"})
    cid = r.json()["conversationId"]
    req = budget.latest_request(ADMIN["id"])
    calls2 = []
    monkeypatch.setattr(turn, "_default_caller", _caller(calls2, ENV))
    r2 = client.post("/api/agent/turn", json={"message": "switch to weekly", "reroute": True, "conversationId": cid})
    assert r2.status_code == 200, r2.json()
    assert len(calls2) == 1 and _naming(calls2) == []
    assert budget.calls_used(req) == 2
    # settled after a reroute: the request's two calls are spent, so this request names nothing (no ceiling raise) and the
    # settle never fails; the chat stays nameable, so the member's next message names it
    calls3 = []
    monkeypatch.setattr(turn, "_default_caller", _caller(calls3, NAMED))
    s = client.post("/api/agent/settle", json={"conversationId": cid})
    assert s.status_code == 200 and calls3 == [] and budget.calls_used(req) == 2 and _title(cid)["source"] is None
    r3 = client.post("/api/agent/turn", json={"message": "now daily", "conversationId": cid})
    assert r3.status_code == 200 and r3.json().get("nameAfterSettle") is None     # the turn named it itself (title given)
    assert _title(cid) == {"title": "Weekly Chart Switch", "source": "auto"}


def test_a_settled_new_chat_is_named_exactly_once(client, monkeypatch):
    calls = []
    monkeypatch.setattr(turn, "_default_caller", _caller(calls, ENV))
    r = client.post("/api/agent/turn", json={"message": "switch to weekly"})
    cid = r.json()["conversationId"]
    req = budget.latest_request(ADMIN["id"])
    names = []
    monkeypatch.setattr(turn, "_default_caller", _caller(names, {"title": "Weekly Chart Switch"}))
    s = client.post("/api/agent/settle", json={"conversationId": cid})
    assert s.status_code == 200 and s.json() == {"naming": True}
    assert len(_naming(names)) == 1 and len(names) == 1
    assert _title(cid) == {"title": "Weekly Chart Switch", "source": "auto"}
    assert budget.calls_used(req) == 2                              # the naming call is the request's second call
    # a second settle (a repeat, a second tab) names nothing more
    s2 = client.post("/api/agent/settle", json={"conversationId": cid})
    assert s2.json() == {"naming": False} and len(names) == 1


def test_an_unnamed_result_is_still_named_at_most_once_per_request(client, monkeypatch):
    """The naming model gives no name (a greeting): the chat stays nameable, and a second settle of the same request is
    refused by the request's own ceiling — never a third call."""
    calls = []
    monkeypatch.setattr(turn, "_default_caller", _caller(calls, ENV))
    cid = client.post("/api/agent/turn", json={"message": "hey hows it going"}).json()["conversationId"]
    req = budget.latest_request(ADMIN["id"])
    names = []
    monkeypatch.setattr(turn, "_default_caller", _caller(names, {"title": None}))
    client.post("/api/agent/settle", json={"conversationId": cid})
    client.post("/api/agent/settle", json={"conversationId": cid})
    assert len(names) == 1 and budget.calls_used(req) == 2 and _title(cid)["source"] is None


def test_settle_never_names_a_chat_the_member_or_the_agent_named_or_one_with_no_open_request(client, monkeypatch):
    calls = []
    monkeypatch.setattr(turn, "_default_caller", _caller(calls, ENV))
    cid = client.post("/api/agent/turn", json={"message": "switch to weekly"}).json()["conversationId"]
    assert store.rename_conversation(ADMIN["id"], cid, "Mine")
    names = []
    monkeypatch.setattr(turn, "_default_caller", _caller(names, {"title": "X"}))
    assert client.post("/api/agent/settle", json={"conversationId": cid}).json() == {"naming": False}
    assert client.post("/api/agent/settle", json={"conversationId": "no-such-chat"}).json() == {"naming": False}
    monkeypatch.setattr(turn, "_default_caller", _caller(calls, ENV))
    cid2 = client.post("/api/agent/turn", json={"message": "and daily"}).json()["conversationId"]
    monkeypatch.setattr(turn, "_default_caller", _caller(names, {"title": "X"}))
    monkeypatch.setattr(budget.request_of_conversation, "__defaults__", (-1,))   # its request's follow-up window has closed
    assert client.post("/api/agent/settle", json={"conversationId": cid2}).json() == {"naming": False}
    assert names == []


def test_a_turn_that_names_its_chat_itself_asks_for_no_settle(client, monkeypatch):
    calls = []
    monkeypatch.setattr(turn, "_default_caller", _caller(calls, NAMED))
    r = client.post("/api/agent/turn", json={"message": "switch to weekly"})
    assert "nameAfterSettle" not in r.json() and len(calls) == 1
    assert _title(r.json()["conversationId"])["source"] == "auto"



def test_one_settle_makes_one_naming_call_even_with_call_room(client, monkeypatch):
    """The ceiling is not what keeps naming to one call: with room for more (test-only env), one settle still names once."""
    monkeypatch.setenv("UCT_AGENT_MAX_CALLS_PER_REQUEST", "4")
    calls = []
    monkeypatch.setattr(turn, "_default_caller", _caller(calls, ENV))
    cid = client.post("/api/agent/turn", json={"message": "hey hows it going"}).json()["conversationId"]
    names = []
    monkeypatch.setattr(turn, "_default_caller", _caller(names, {"title": None}))     # no name given: the chat stays nameable
    assert client.post("/api/agent/settle", json={"conversationId": cid}).json() == {"naming": True}
    assert len(names) == 1


def test_two_racing_settles_name_the_chat_once(client, monkeypatch):
    """Two settles (two tabs) both pass the settle check before either naming task runs: the task itself re-reads the name."""
    from fastapi import BackgroundTasks
    from api.routers import uct_agent as rx
    monkeypatch.setenv("UCT_AGENT_MAX_CALLS_PER_REQUEST", "4")
    calls = []
    monkeypatch.setattr(turn, "_default_caller", _caller(calls, ENV))
    cid = client.post("/api/agent/turn", json={"message": "switch to weekly"}).json()["conversationId"]
    names = []
    monkeypatch.setattr(turn, "_default_caller", _caller(names, {"title": "Weekly Chart Switch"}))
    b1, b2 = BackgroundTasks(), BackgroundTasks()
    assert rx.agent_settle(rx.SettleIn(conversationId=cid), b1, ADMIN) == {"naming": True}
    assert rx.agent_settle(rx.SettleIn(conversationId=cid), b2, ADMIN) == {"naming": True}
    for t in [*b1.tasks, *b2.tasks]:
        t.func(*t.args, **t.kwargs)
    assert len(names) == 1 and _title(cid) == {"title": "Weekly Chart Switch", "source": "auto"}
