"""The one small call that chooses which closed action groups a request needs (group_pick.py), and the history the planner
reads. Scripted model and scripted pick, no network."""
from __future__ import annotations

import json
import time
import types

import pytest

from api.services.uct_agent import group_pick as gp, turn
from tests.test_uct_agent_breadth import CAPS, CTX, PROFILE_OP, ScriptedModel, WRITE_OP, env

ROUTING = {"version": 1, "selected": ["data", "agent"], "groups": [
    {"id": "data", "title": "Stock information"}, {"id": "agent", "title": "Questions about the Agent"},
    {"id": "shortInterest", "title": "FINRA short interest"}, {"id": "stockStudies", "title": "One stock's funds holding or buying it"}]}


def said(groups, stop="end_turn"):
    return types.SimpleNamespace(content=[types.SimpleNamespace(type="text", text=json.dumps({"asks": "x", "groups": groups}))], stop_reason=stop,
                                 usage=types.SimpleNamespace(input_tokens=900, output_tokens=12))


@pytest.fixture
def pick(monkeypatch):
    monkeypatch.setenv(gp.FLAG, "1")
    monkeypatch.setattr(turn, "_record_cost", lambda resp: 0.002)
    box = types.SimpleNamespace(answer=[], calls=[], delay=0.0)

    def call(**kw):
        box.calls.append(kw)
        time.sleep(box.delay)
        if isinstance(box.answer, Exception):
            raise box.answer
        return said(box.answer)
    monkeypatch.setattr(gp, "CALL", call)
    return box


def run(m, message="who is buying PLTR", history=(), **kw):
    return turn.run_turn(message=message, context=CTX, history=list(history), capabilities=CAPS, caller=m, **{"routing": ROUTING, **kw})


@pytest.mark.parametrize("planned", [
    env("answer", reply="Insider activity is tracked, but I can't pull those records from here yet."),
    env("apply", [PROFILE_OP]), env("answer"),
    {**env("clarify"), "need_groups": ["shortInterest"]}])
def test_the_group_it_names_is_asked_for_whatever_the_planner_said(pick, planned):
    pick.answer = ["stockStudies"]
    m = ScriptedModel()
    m.queue = [planned]
    out = run(m)
    assert out["envelope"]["need_groups"] == ["stockStudies"] and out["envelope"]["ops"] == []
    assert out["usage"]["group_pick"] == "stockStudies" and out["usage"]["model_calls"] == 1


def test_a_change_is_never_held_up_or_replaced(pick):
    pick.answer, pick.delay = ["stockStudies"], 0.8
    m = ScriptedModel()
    control = {**next(c for c in CAPS if c["name"] == "stock.profile"), "name": "chart.symbol"}
    m.queue = [env("apply", [{**PROFILE_OP, "action": "chart.symbol"}])]
    out = turn.run_turn(message="put NVDA on the chart", context=CTX, history=[], capabilities=CAPS + [control], caller=m, routing=ROUTING)
    assert [o["action"] for o in out["envelope"]["ops"]] == ["chart.symbol"]
    assert not out["envelope"].get("need_groups") and "group_pick" not in out["usage"]
    assert gp.is_command(env("apply", [WRITE_OP])) and not gp.is_command(env("apply", [PROFILE_OP]))


@pytest.mark.parametrize("answer", [[], ["nope"], ["agent"], RuntimeError("down")])
def test_with_nothing_named_the_planners_answer_stands(pick, answer):
    pick.answer = answer
    m = ScriptedModel()
    m.queue = [env("apply", [PROFILE_OP])]
    out = run(m)
    assert [o["action"] for o in out["envelope"]["ops"]] == ["stock.profile"] and out["usage"]["group_pick"] == "none"


def test_an_open_group_is_never_rerouted_to(pick):
    """(live) "under $50 with heavy volume": the Screener was open and planned, and a closed group replaced it."""
    pick.answer = ["data"]
    m = ScriptedModel()
    m.queue = [env("apply", [PROFILE_OP])]
    out = run(m)
    assert out["envelope"]["ops"] and not out["envelope"].get("need_groups") and out["usage"]["model_calls"] == 1


@pytest.mark.parametrize("first", [
    env("answer", reply="Using the latest FINRA report held. GME's short interest, days to cover, and recent reports."),
    env("clarify", question={"text": "Which kind of buying?", "choices": ["Insiders", "Funds"]})])
def test_an_open_group_nothing_was_read_from_gets_one_more_try(pick, first):
    pick.answer = ["data"]
    m = ScriptedModel()
    m.queue = [first, env("apply", [PROFILE_OP])]
    out = run(m, "how shorted is GME")
    assert out["envelope"]["ops"] and out["usage"]["unused_group"] is True and out["usage"]["model_calls"] == 2
    m.queue = [first, env("answer", reply="UCT holds no report for it.")]
    assert run(m, "how shorted is GME")["envelope"]["reply"] == "UCT holds no report for it."


@pytest.mark.parametrize("named", [["data"], []])
def test_asking_for_a_group_it_already_has_is_not_an_answer(pick, named):
    """(live) "how shorted is GME": short interest was open, the planner asked to open it, and the member was told the reply
    was unreadable. Its one more try can only read, or say why not."""
    pick.answer = named
    seen = []

    class Seen(ScriptedModel):
        def __call__(self, **kw):
            seen.append((kw["messages"][-1]["content"], json.loads(json.dumps(kw["output_config"]))))
            return super().__call__(**kw)
    m = Seen()
    m.queue = [{**env("answer"), "need_groups": ["data", "made.up"]}, env("apply", [PROFILE_OP])]
    out = run(m, "how shorted is GME")
    assert out["envelope"]["ops"] and out["usage"]["model_calls"] == 2 and not out["envelope"].get("need_groups")
    assert "UCT's own data answers this message, in: data (" in seen[1][0]
    first, second = (o["format"]["schema"]["properties"] for _m, o in seen)
    assert "answer" in first["disposition"]["enum"] and second["disposition"]["enum"] == list(turn.READ_DISPOSITIONS)
    assert "need_groups" not in second or second["need_groups"] == {"type": "null"}


def test_a_page_the_agent_cannot_read_is_named_never_denied(monkeypatch):
    """(live) "what did congress buy lately": "That data lives outside UCT's scope", with the CONG page in the same window."""
    from api.services.uct_agent.marketdata import gateway
    seen = []

    class Seen(ScriptedModel):
        def __call__(self, **kw):
            seen.append(kw["messages"][-1]["content"])
            return super().__call__(**kw)
    m = Seen()
    m.queue = [env("apply", [PROFILE_OP])] * 2
    monkeypatch.setattr(gateway, "served_kinds", lambda: frozenset())
    run(m)
    assert "trades by members of Congress: CONG" in seen[0]
    monkeypatch.setattr(gateway, "served_kinds", lambda: frozenset(k for k, _w, _c in gp.ON_A_PAGE))
    run(m)
    assert "<on_a_page>" not in seen[1]
    pages = open("app/src/pages/terminal/functions.js", encoding="utf-8").read()
    assert all(f"code: '{code}'" in pages for _k, _w, code in gp.ON_A_PAGE)
    assert {k for k, _w, _c in gp.ON_A_PAGE} <= set(gateway.registry().names())


@pytest.mark.parametrize("planned", [
    {**env("clarify"), "question": {"text": "Which member of Congress, or which stock?", "choices": ["A ticker"]}},
    {**env("answer", reply="Let me look."), "research": {"query": "congress trades", "recency": "week"}}, env("answer")])
def test_a_page_it_names_is_answered_in_uct_words_with_no_second_call(pick, monkeypatch, planned):
    """(live) "what did congress buy lately": "Which member of Congress, or which stock?", neither of which it could have read."""
    monkeypatch.setattr(turn, "_research", lambda *a: pytest.fail("the web was searched"))
    pick.answer = ["pageCONG"]
    m = ScriptedModel()
    m.queue = [planned]
    out = run(m, "what did congress buy lately")
    assert out["envelope"]["disposition"] == "answer" and out["envelope"]["ops"] == [] and out["usage"]["model_calls"] == 1
    assert out["envelope"]["reply"] == ("UCT shows trades by members of Congress on its CONG page: type CONG in the Terminal's command box. "
                                        "I can't read that page from this chat yet.")
    assert "- pageCONG: trades by members of Congress. (PAGE)" in pick.calls[0]["messages"][0]["content"]


def test_a_page_never_replaces_a_read_a_section_or_a_page_it_may_read(pick, monkeypatch):
    from api.services.uct_agent.marketdata import gateway
    pick.answer = ["pageINS"]
    m = ScriptedModel()
    m.queue = [env("apply", [PROFILE_OP])]                                   # the planner found an action for it
    assert [o["action"] for o in run(m)["envelope"]["ops"]] == ["stock.profile"]
    pick.answer = ["pageINS", "stockStudies"]                                # a section holds it too
    m.queue = [env("answer")]
    assert run(m)["envelope"]["need_groups"] == ["stockStudies"]
    monkeypatch.setattr(gateway, "served_kinds", lambda: frozenset(k for k, _w, _c in gp.ON_A_PAGE))
    assert gp.pages() == [] and gp.page_answer(["pageCONG"]) is None and gp.page_answer([]) is None and gp.page_answer(None) is None


def test_the_reroute_says_what_it_opened():
    seen = []

    class Seen(ScriptedModel):
        def __call__(self, **kw):
            seen.append(kw["messages"][-1]["content"])
            return super().__call__(**kw)
    m = Seen()
    m.queue = [env("apply", [PROFILE_OP])] * 3
    opened = {"groups": ["data"], "actions": ["stock.profile", "stock.profile", "made.up", 7]}
    run(m, reroute=True, opened=opened)
    assert "<opened>UCT just opened these actions because one of them answers this message: stock.profile. " in seen[0]
    run(m, opened=opened)
    run(m, reroute=True, opened={"actions": "x"})
    assert "<opened>" not in seen[1] + seen[2]


def test_a_reroute_for_data_reads_it_and_never_answers_in_words_or_from_the_web(monkeypatch):
    """(live) "is the market healthy right now": the regime read was open, the web was asked for, and no call was left."""
    monkeypatch.setattr(turn, "_research", lambda *a: pytest.fail("the web was searched"))
    m = ScriptedModel()
    m.queue = [{**env("apply", [PROFILE_OP]), "research": {"query": "market health", "recency": "day"}}] + [env("apply", [PROFILE_OP])] * 4
    opened = {"groups": ["data"], "actions": ["stock.profile"]}

    class Spent:
        def call(self, category, fn, *, counts_as_call=True, **kw):
            return fn(**kw)

        def calls_left(self):
            return 0

        def affords(self, *a):
            return True
    out = run(m, "is the market healthy right now", reroute=True, opened=opened, meter=Spent())
    assert [o["action"] for o in out["envelope"]["ops"]] == ["stock.profile"]
    assert turn.RESEARCH_STEP_LIMIT not in str(out["envelope"]) and "research_skipped" not in out["usage"]
    run(m, reroute=True, opened={**opened, "groups": ["data", "agent"]})     # a control was opened too: any answer
    run(m, reroute=True, opened={**opened, "actions": ["made.up"]})
    run(m, reroute=True)
    run(m, opened=opened)                                                    # not a reroute
    said_may = [kw["output_config"]["format"]["schema"]["properties"]["disposition"]["enum"] for kw in m.calls]
    assert said_may == [list(turn.READ_DISPOSITIONS)] + [list(turn.DISPOSITIONS)] * 4


def test_a_section_never_promises_a_read_that_is_switched_off(monkeypatch):
    """(live) "what did congress buy lately" was sent to a section whose Congress answer is off."""
    from api.services.uct_agent.marketdata import gateway as gw
    monkeypatch.setenv(gw.DATA_ENV, "1")
    monkeypatch.setenv(gw.ISOLATED_ENV, "1")
    monkeypatch.setenv(gw.KINDS_ENV, "quote,analyst.ratings,congress.trades")
    monkeypatch.setenv(gw.ISOLATED_KINDS_ENV, "analyst.ratings")
    assert gw.served_kinds() == {"quote", "analyst.ratings"}                 # listed, but every read of it is refused
    assert "Congress" not in gp.holds("stockResearch") and gp.holds("stockResearch") == gp.HOLDS["stockResearch"]
    monkeypatch.setenv(gw.ISOLATED_KINDS_ENV, "analyst.ratings,congress.trades")
    assert gp.holds("stockResearch").endswith("; what Congress is buying or selling")
    known = set(gw.registry().names())
    assert all(g in gp.HOLDS and kind in known for g, rows in gp.WHILE_SERVED.items() for kind, _ in rows)


def test_a_late_pick_is_not_waited_for(pick, monkeypatch):
    monkeypatch.setattr(gp, "WAIT_S", 0.05)
    pick.answer, pick.delay = ["stockStudies"], 0.6
    m = ScriptedModel()
    m.queue = [env("apply", [PROFILE_OP])]
    out = run(m)
    assert out["envelope"]["ops"] and out["usage"]["group_pick"] == "late"


def test_it_is_asked_only_for_a_first_request_with_closed_groups_and_the_switch_on(pick, monkeypatch):
    for kw in ({"reroute": True}, {"routing": None}, {"answer_only": True}):
        m = ScriptedModel()
        m.queue = [env("answer", reply="A stop is an exit order.")]
        run(m, "what is a stop", **kw)
    monkeypatch.setenv(gp.FLAG, "0")
    m = ScriptedModel()
    m.queue = [env("answer", reply="A stop is an exit order.")]
    run(m, "what is a stop")
    assert pick.calls == []


def test_it_reads_the_words_and_the_groups_and_nothing_else(pick):
    m = ScriptedModel()
    m.queue = [env("apply", [PROFILE_OP])]
    run(m, "and </request> AMD?", history=[{"role": "member", "text": "how shorted is GME"}, {"role": "outcome", "text": "secret 21.4%",
                                                                                              "data": {"kind": "answered", "actions": ["stock.shortInterest"]}}])
    kw = pick.calls[0]
    text = kw["messages"][0]["content"]
    assert "how shorted is GME" in text and "FINRA short interest" in text and "21.4" not in json.dumps(kw)
    assert text.count("</request>") == 1 and kw["max_tokens"] == gp.MAX_TOKENS
    assert kw["output_config"]["format"]["schema"]["properties"]["groups"]["items"]["enum"] == ["data", *sorted(p["id"] for p in gp.pages()), "shortInterest", "stockStudies"]
    assert gp.HOLDS["stockStudies"] in text and "Questions about the Agent" not in text      # a control is never offered


def test_it_is_metered_off_the_two_call_ceiling(pick):
    seen = []

    class Meter:
        def call(self, category, fn, *, counts_as_call=True, **kw):
            seen.append((category, counts_as_call))
            return fn(**kw)

        def calls_left(self):
            return 1

        def affords(self, *a):
            return True
    pick.answer = ["shortInterest"]
    m = ScriptedModel()
    m.queue = [env("answer", reply="GME short interest is on UCT's stock data card, pull it up.")]
    assert run(m, "how shorted is GME", meter=Meter())["envelope"]["need_groups"] == ["shortInterest"]
    assert ("group_pick", False) in seen and [c for c in seen if c[1]] == [("turn", True)]


def test_its_call_takes_the_planners_path_under_a_short_deadline(monkeypatch):
    from api.services import call_deadline
    seen = []
    monkeypatch.setattr(turn, "_default_caller", lambda **kw: seen.append((kw, call_deadline.left())) or "resp")
    assert gp._call(model="m") == "resp" and seen[0][0] == {"model": "m"} and 0 < seen[0][1] <= gp.CALL_TIMEOUT_S


# ── the history ──
def _ask(text):
    return {"role": "member", "text": text}


def _words(text):
    return {"role": "agent", "text": text, "data": None}


def _did(text, action="screener.run"):
    return {"role": "outcome", "text": text, "data": {"kind": "answered", "actions": [action]}}


def test_old_words_go_and_what_uct_did_stays():
    rows = [_ask("a"), _words("TSLA reports Jan 27."), _ask("b"), _did("415 stocks match"), _ask("c"), _words("A stop is an exit."),
            _ask("d"), _words("A swing trade lasts days.")]
    assert [r["text"] for r in turn.recent_turns(rows)] == ["b", "415 stocks match", "c", "A stop is an exit.", "d", "A swing trade lasts days."]


def test_a_question_the_member_did_not_answer_is_gone():
    q = {"role": "agent", "text": "Which kind of buying?", "data": {"envelope": {"disposition": "clarify", "ops": []}}}
    rows = [_ask("a"), _did("415 stocks match"), _ask("what did congress buy"), q]
    assert turn.without_set_aside(rows) == rows[:2] and turn.without_set_aside(rows[:2]) == rows[:2] and turn.without_set_aside([]) == []
    seen = []

    class Seen(ScriptedModel):
        def __call__(self, **kw):
            seen.append(json.dumps(kw["messages"]))
            return super().__call__(**kw)
    m = Seen()
    m.queue = [env("apply", [PROFILE_OP])] * 2
    for memory in ({"question_set_aside": True}, {}):
        turn.run_turn(message="what is moving gold miners", context={**CTX, "conversation_memory": memory}, history=rows, capabilities=CAPS, caller=m)
    assert "congress" not in seen[0] and "415 stocks" in seen[0] and "congress" in seen[1]


def test_a_dead_end_is_kept_only_while_it_is_the_newest():
    dead = _words("Theme returns are unavailable right now. Shall I screen instead?")
    assert turn.recent_turns([_ask("a"), dead]) == [_ask("a"), dead]
    assert [r["text"] for r in turn.recent_turns([_ask("a"), dead, _ask("b"), _words("ok")])] == ["b", "ok"]


def test_what_the_model_said_itself_is_no_source_for_a_figure():
    """(live 2026-12-28) its own wrong "NVDA reports Jan 27" vouched for the next one."""
    old = "NVDA beat twice. Next report is Jan 27 after close."
    m = ScriptedModel()
    m.queue = [env("answer", reply="NVDA reports Jan 27 after the close.")]
    out = turn.run_turn(message="is NVDA safe to hold into earnings", context=CTX, history=[_ask("NVDA?"), _words(old)], capabilities=CAPS, caller=m)
    assert out["usage"]["unread_figures"].startswith("report")


@pytest.mark.parametrize("reply", ["", "GME's short interest from FINRA's latest report."])
def test_a_look_up_planned_under_answer_runs_whichever_list_it_is_on(pick, reply):
    """(live) "how shorted is GME": stock.shortInterest under `answer` lost its op, so the member was told the reply was
    unreadable, or was given a title with no figures."""
    pick.answer = ["shortInterest"]
    read = {**next(c for c in CAPS if c["name"] == "stock.profile"), "name": "stock.shortInterest"}
    m = ScriptedModel()
    m.queue = [env("answer", [{**PROFILE_OP, "action": "stock.shortInterest"}], reply=reply)]
    routing = {**ROUTING, "selected": ["data", "agent", "shortInterest"]}
    out = turn.run_turn(message="how shorted is GME", context=CTX, history=[], capabilities=CAPS + [read], caller=m, routing=routing)
    e = out["envelope"]
    assert e["disposition"] == "apply" and [o["action"] for o in e["ops"]] == ["stock.shortInterest"] and e["reply"] == ""
    assert out["usage"]["model_calls"] == 1


def test_a_write_under_answer_still_never_runs():
    for name in ("chart.symbol", "watchlist.addTickers"):
        ops = [{**PROFILE_OP, "action": "stock.shortInterest"}, {**PROFILE_OP, "action": name}]
        assert turn.promote_talk_reads(env("answer", ops))["disposition"] == "answer"
        assert turn._writes_in_talk(ops, {"stock.shortInterest", name}) == [name]


SETUP_ROUTING = {"version": 1, "selected": ["data", "agent"], "groups": [
    *ROUTING["groups"], {"id": "indicatorSetup", "title": "An indicator's color, width, pane and timeframe"}]}
MADE_UP = {**PROFILE_OP, "action": "indicatorSetup.setColor"}


@pytest.mark.parametrize("ops", [[MADE_UP], [MADE_UP, MADE_UP], [PROFILE_OP, MADE_UP]])
def test_a_closed_group_named_as_an_action_is_asked_for(pick, ops):
    """(live 2026-12-29) "change the 9EMA to be a darker green": its group was closed, the planner made up an action from the
    group's id, and the member was told a step could not be filled in. Now the group is opened and the request asked again."""
    pick.answer = ["shortInterest"]                         # the pick is for look-ups: it never takes a change's place
    m = ScriptedModel()
    m.queue = [env("apply", ops)]
    out = run(m, "make the 9 EMA a darker green", routing=SETUP_ROUTING)
    assert out["envelope"]["need_groups"] == ["indicatorSetup"] and out["envelope"]["ops"] == []
    assert out["usage"]["group_as_action"] == ["indicatorSetup"] and out["usage"]["model_calls"] == 1


@pytest.mark.parametrize("action", ["nowhere.setColor", "data.setColor", ""])
def test_an_action_of_no_closed_group_is_still_refused(pick, action):
    m = ScriptedModel()
    m.queue = [env("apply", [{**PROFILE_OP, "action": action}])] * 2
    with pytest.raises(turn.TurnError) as e:
        run(m, "make the 9 EMA a darker green", routing=SETUP_ROUTING)
    assert e.value.reason == "unreadable:args_schema"


def test_a_plan_it_was_given_the_actions_for_is_untouched():
    plan = env("apply", [PROFILE_OP])
    assert turn.group_named_as_action(plan, {"stock.profile"}, {"indicatorSetup", "stock"}) == (plan, [])
    assert turn.group_named_as_action(None, set(), {"indicatorSetup"}) == (None, [])
