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
    assert client.post("/api/agent/settle", json={"conversationId": "no-such-chat"}).status_code == 404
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
    monkeypatch.setenv("UCT_AGENT_INFLIGHT_PER_MEMBER", "2")      # both settles admitted: only the task's re-read is left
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


# ═══ review checklist pins (#4896) ═══════════════════════════════════════════════════════════════════════
import threading  # noqa: E402

from api.middleware.auth_middleware import get_current_user_with_plan  # noqa: E402
from api.services.uct_agent import limits  # noqa: E402

OTHER = {"id": "38c023cf-0e81-4187-aa43-ac51a751b002", "plan": "pro", "role": "admin"}


def _inflight():
    import contextlib
    with contextlib.closing(limits._connect()) as c:
        return c.execute("SELECT COUNT(*) FROM agent_inflight").fetchone()[0]


def test_settle_on_another_members_chat_is_404_exactly_like_a_missing_one_and_makes_no_call(client, monkeypatch):
    calls = []
    monkeypatch.setattr(turn, "_default_caller", _caller(calls, ENV))
    cid = client.post("/api/agent/turn", json={"message": "switch to weekly"}).json()["conversationId"]
    assert cid.startswith("ac_") and len(cid) == 19                 # store.create_conversation: secrets.token_hex(8)
    names = []
    monkeypatch.setattr(turn, "_default_caller", _caller(names, {"title": "X"}))
    client.app.dependency_overrides[get_current_user_with_plan] = lambda: OTHER
    theirs = client.post("/api/agent/settle", json={"conversationId": cid})
    missing = client.post("/api/agent/settle", json={"conversationId": "ac_0000000000000000"})
    assert theirs.status_code == missing.status_code == 404 and theirs.json() == missing.json()
    assert names == [] and _title(cid)["source"] is None
    client.app.dependency_overrides[get_current_user_with_plan] = lambda: ADMIN
    assert client.post("/api/agent/settle", json={"conversationId": cid}).json() == {"naming": True} and len(names) == 1


def test_the_settle_naming_call_is_on_the_same_spend_ledger_and_daily_cap_as_the_turn(client, monkeypatch):
    calls = []
    monkeypatch.setattr(turn, "_default_caller", _caller(calls, ENV))
    cid = client.post("/api/agent/turn", json={"message": "switch to weekly"}).json()["conversationId"]
    spent = budget.state()["committed_usd"]
    monkeypatch.setenv("UCT_AGENT_BUDGET_USD", str(round(spent + 0.000001, 6)))    # the day's cap: no room for naming
    names = []
    monkeypatch.setattr(turn, "_default_caller", _caller(names, {"title": "X"}))
    client.post("/api/agent/settle", json={"conversationId": cid})
    assert names == [] and "title" not in budget.state()["by_category"]
    monkeypatch.delenv("UCT_AGENT_BUDGET_USD")
    client.post("/api/agent/settle", json={"conversationId": cid})
    assert len(names) == 1 and "title" in budget.state()["by_category"]          # billed on the ledger as `title`
    assert budget.state()["reserved_usd"] == 0                                    # settled, nothing left open


def test_settle_goes_through_the_rate_limiter_and_frees_its_slot(client, monkeypatch):
    calls = []
    monkeypatch.setattr(turn, "_default_caller", _caller(calls, ENV))
    cid = client.post("/api/agent/turn", json={"message": "switch to weekly"}).json()["conversationId"]
    names = []
    monkeypatch.setattr(turn, "_default_caller", _caller(names, {"title": "X"}))
    busy = limits.admit(ADMIN["id"], new_request=False)                         # the member's in-flight slot is taken
    r = client.post("/api/agent/settle", json={"conversationId": cid})
    assert r.status_code == 429 and names == []
    limits.done(busy)
    assert client.post("/api/agent/settle", json={"conversationId": cid}).json() == {"naming": True}
    assert len(names) == 1 and _inflight() == 0                                 # the slot ends with the naming call


def test_a_settle_racing_a_reroute_of_the_same_request_never_exceeds_the_ceiling(client, monkeypatch):
    from api.routers import uct_agent as rx
    calls = []
    monkeypatch.setattr(turn, "_default_caller", _caller(calls, ENV))
    cid = client.post("/api/agent/turn", json={"message": "switch to weekly"}).json()["conversationId"]
    req = budget.latest_request(ADMIN["id"])
    made, gate = [], threading.Barrier(2, timeout=5)

    def slow(**kw):
        made.append("title" if kw.get("max_tokens") == 64 else "turn")
        import time
        time.sleep(0.2)                                                           # both calls in flight together
        return _caller([], {"title": "X"} if kw.get("max_tokens") == 64 else ENV)(**kw)
    monkeypatch.setattr(turn, "_default_caller", slow)
    out = {}

    def reroute():
        gate.wait()
        out["r"] = client.post("/api/agent/turn", json={"message": "switch to weekly", "reroute": True, "conversationId": cid})

    def settle():
        gate.wait()
        rx._name_unnamed(ADMIN["id"], cid, req, None)
    ts = [threading.Thread(target=reroute), threading.Thread(target=settle)]
    [t.start() for t in ts]
    [t.join(10) for t in ts]
    assert budget.calls_used(req) == 2 and len(made) == 1                        # exactly one of the two got the call
    assert (out["r"].status_code == 200) == (made == ["turn"])


def test_an_unsettled_request_leaves_nothing_reserved_or_pending(client, monkeypatch):
    """The tab closes before settle: no open spend reservation, no in-flight slot, no naming state on the server."""
    calls = []
    monkeypatch.setattr(turn, "_default_caller", _caller(calls, ENV))
    r = client.post("/api/agent/turn", json={"message": "switch to weekly"})
    assert r.json()["nameAfterSettle"] is True
    st = budget.state()
    assert st["reserved_usd"] == 0 and st["calls"]["open"] == 0 and _inflight() == 0
    assert _title(r.json()["conversationId"])["source"] is None and len(calls) == 1


def test_an_old_bundle_that_never_settles_has_its_chat_named_by_the_next_message(client, monkeypatch):
    """OLD-BUNDLE FALLBACK: the next message names the chat with the previous (finished) request's spare call."""
    calls = []
    monkeypatch.setattr(turn, "_default_caller", _caller(calls, ENV))
    cid = client.post("/api/agent/turn", json={"message": "switch to weekly"}).json()["conversationId"]
    req1 = budget.latest_request(ADMIN["id"])                                     # no settle: an old bundle
    seen = []

    def both(**kw):
        seen.append(kw)
        return _caller([], {"title": "Weekly Chart Switch"} if kw.get("max_tokens") == 64 else ENV)(**kw)
    monkeypatch.setattr(turn, "_default_caller", both)
    r2 = client.post("/api/agent/turn", json={"message": "now daily", "conversationId": cid})
    req2 = budget.latest_request(ADMIN["id"])
    assert r2.status_code == 200 and "nameAfterSettle" not in r2.json()          # nothing asked of the browser
    assert len(_naming(seen)) == 1 and _title(cid) == {"title": "Weekly Chart Switch", "source": "auto"}
    assert budget.calls_used(req1) == 2 and budget.calls_used(req2) == 1         # req1's spare call, never req2's


def test_the_fallback_never_uses_a_spent_request_and_asks_for_a_settle_instead(client, monkeypatch):
    calls = []
    monkeypatch.setattr(turn, "_default_caller", _caller(calls, ENV))
    cid = client.post("/api/agent/turn", json={"message": "switch to weekly"}).json()["conversationId"]
    client.post("/api/agent/turn", json={"message": "switch to weekly", "reroute": True, "conversationId": cid})
    req1 = budget.latest_request(ADMIN["id"])
    assert budget.calls_used(req1) == 2                                           # the reroute spent it (no settle)
    r2 = client.post("/api/agent/turn", json={"message": "now daily", "conversationId": cid})
    assert r2.json()["nameAfterSettle"] is True and _naming(calls) == [] and budget.calls_used(req1) == 2
    names = []
    monkeypatch.setattr(turn, "_default_caller", _caller(names, {"title": "Weekly"}))
    client.post("/api/agent/settle", json={"conversationId": cid})
    assert len(names) == 1 and _title(cid)["source"] == "auto"


def test_a_new_bundle_settle_then_the_next_message_never_names_twice(client, monkeypatch):
    calls = []
    monkeypatch.setattr(turn, "_default_caller", _caller(calls, ENV))
    cid = client.post("/api/agent/turn", json={"message": "switch to weekly"}).json()["conversationId"]
    names = []
    monkeypatch.setattr(turn, "_default_caller", _caller(names, {"title": "Weekly"}))
    client.post("/api/agent/settle", json={"conversationId": cid})
    monkeypatch.setattr(turn, "_default_caller", _caller(calls, ENV))
    r2 = client.post("/api/agent/turn", json={"message": "now daily", "conversationId": cid})
    assert "nameAfterSettle" not in r2.json() and len(names) == 1 and _naming(calls) == []


def test_settle_adds_no_env_flag():
    """No new switch: the route is behind the existing Agent door only (require_admin_dark)."""
    import inspect
    from api.routers import uct_agent as rx
    src = inspect.getsource(rx.agent_settle) + inspect.getsource(rx._settle_naming)
    assert "os.environ" not in src and "getenv" not in src and "_enabled(" not in src


def test_settle_is_behind_the_agent_door_a_non_admin_is_refused_with_no_call(client, monkeypatch):
    """The door rail (test_uct_agent_members_door::test_every_agent_route_is_behind_the_paid_check_and_one_door) walks every
    /api/agent route by dependency identity; this is the same door measured at runtime for /api/agent/settle."""
    from fastapi.routing import APIRoute
    from api.routers import uct_agent as rx
    monkeypatch.delenv("UCT_AGENT_MEMBERS_ENABLED", raising=False)
    route = next(r for r in rx.router.routes if isinstance(r, APIRoute) and r.path == "/api/agent/settle")
    assert route.dependant.dependencies[0].call is rx.require_admin_dark
    calls = []
    monkeypatch.setattr(turn, "_default_caller", _caller(calls, ENV))
    cid = client.post("/api/agent/turn", json={"message": "switch to weekly"}).json()["conversationId"]
    client.app.dependency_overrides[get_current_user_with_plan] = lambda: {**OTHER, "role": "member"}
    r = client.post("/api/agent/settle", json={"conversationId": cid})
    assert r.status_code == 403 and len(calls) == 1
