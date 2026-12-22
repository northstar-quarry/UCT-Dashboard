"""(2026-12-21) A DECLINE THAT OFFERS A SERVED STAND-IN BUILDS IT IN THE SAME TURN, WHEN IT DRAWS ON THIS CHART.

Rig set d impossible_refuse-D002 ("plot gamma exposure by strike as a horizontal histogram"): the JavaScript writer
declined the whole ask and closed with an offer to draw the levels UCT does serve, so nothing was built and the member had
to ask again; in other samples the stand-in was built at once for a symbol where its series has no value and the reply
said what it draws. `door_stand_in` sends such a decline back once to be built; the build is the answer only when its run
on the chart's bars is seen to draw; one that drew nothing is never shipped and never offered; anything else answers as
before. These tests drive the real turn with a stubbed writer and a stubbed check.
"""
from __future__ import annotations

from types import SimpleNamespace

import pytest

from api.services import definition_conversation as dconv
from api.services import door_self_verify as dsv
from api.services import door_stand_in as dsi
from api.services import script_js_conversation as sjs

OFFER = "Want me to draw those three levels as labelled bars on the right instead?"
LIMIT = "I can't draw gamma by strike: UCT holds no options chain by strike."
DECLINE = {"disposition": "unsupported", "not_built": [],
           "reply": f"{LIMIT} It does hold the call wall, the put wall and the zero gamma level. {OFFER}"}
SOURCE = """indicator({ name: 'Gamma levels (stand-in)', pane: 'price', inputs: {}, data: [], symbols: [], timeframes: [],
  outputs: { w: { type: 'line', label: 'Call wall', color: '#22d3ee' } },
  compute(bar) { return { w: bar.close } } })"""
BUILD = {"disposition": "script", "name": "Gamma levels (stand-in)", "source": SOURCE, "not_built": [], "estimates": [],
         "reply": "This draws the call wall as a cyan line over the candles."}
ASK = "plot gamma exposure by strike as a horizontal histogram on the right side of the chart"
CHART = {"sym": "META", "tf": "D"}


# ----------------------------------------------------------------------------------------------------- the parts

@pytest.mark.parametrize("reply,said", [
    (DECLINE["reply"], True),
    ("UCT has no order book. Shall I build a close-location volume split in its place?", True),
    ("It holds four single levels. Want those four levels drawn as labelled lines right of the newest bar?", True),
    ("Would you like the call wall plotted in its place?", True),
    ("UCT has no order book, so this cannot be drawn.", False),
    ("The levels are drawn from the chain, which UCT does not hold. Want a different idea?", False),
    ("Which of the three levels should I draw?", False),
    (None, False),
])
def test_what_counts_as_an_offer_to_build(reply, said):
    assert dsi.offers(reply) is said


def _record(outputs=None, drawings=None):
    return {"pane": "price", "outputs": outputs or {}, "drawings": drawings}


RAN = {"sym": "META", "tf": "D", "bars": 1500, "ok": True, "findings": []}


@pytest.mark.parametrize("record", [
    _record({"w": {"type": "line", "finite": 46}}),
    _record({"m": {"type": "marker", "finite": 1500, "fired": 3}}),
    _record({"v": {"type": "value", "finite": 0}}, {"count": 6, "kinds": {"line": 3, "label": 3}}),
    _record({}, {"live": 2}),
    _record({"a": {"type": "line", "finite": 0}, "b": {"type": "histogram", "finite": 12}}),
], ids=["a-line-with-values", "a-mark-that-fired", "drawings", "live-drawings", "one-of-two"])
def test_a_run_that_drew_something(record):
    assert dsi.drew(RAN, record) == "drawn"


@pytest.mark.parametrize("record", [
    _record({"w": {"type": "line", "finite": 0}}),
    _record({"m": {"type": "marker", "finite": 1500, "fired": 0}}),                 # a mark holds false on every bar
    _record({"g": {"type": "hline", "finite": 1500}, "w": {"type": "line", "finite": 0}}),   # a guide is no reading
    _record({"w": {"type": "line", "finite": 9, "hidden": True}}),
    _record({"v": {"type": "value", "finite": 0}}, {"count": 0, "kinds": {}}),
    _record({}),
], ids=["an-empty-line", "a-mark-that-never-fired", "only-a-guide", "only-a-hidden-plot", "no-drawings", "no-outputs"])
def test_a_run_that_drew_nothing(record):
    assert dsi.drew(RAN, record) == "nothing"


@pytest.mark.parametrize("verified,record", [
    (None, _record({"w": {"type": "line", "finite": 0}})),                          # the check did not run
    ({**RAN, "unread": ["EV-FGC-D0"]}, _record({"w": {"type": "line", "finite": 0}})),   # a read the check did not hold
    (RAN, None), (RAN, {"outputs": None}), (RAN, {"outputs": {"w": {"finite": "x"}}}),
], ids=["not-run", "a-read-not-held", "no-record", "no-outputs-map", "garbage"])
def test_a_run_that_says_nothing_about_the_members_chart(verified, record):
    assert dsi.drew(verified, record) == "unknown"


def test_the_offer_is_cut_whole_and_the_plain_fact_takes_its_place():
    said = dsi.without_offer(DECLINE["reply"], "meta", reads_data=True)
    assert said.startswith(LIMIT) and "the zero gamma level." in said
    assert "Want me" not in said and "?" not in said and not dsi.offers(said)
    assert said.endswith(dsi.EMPTY_DATA_LINE.format(sym="META"))
    plain = dsi.without_offer(DECLINE["reply"], "META")
    assert plain.endswith(dsi.EMPTY_LINE.format(sym="META")) and "holds no values" not in plain
    assert dsi.without_offer("No offer here.", None) == "No offer here. " + dsi.EMPTY_LINE.format(sym="this symbol")
    two = dsi.without_offer(f"A. {OFFER} B stays. Shall I build it now?", "META")
    assert two.startswith("A. B stays. I wrote")
    passive = dsi.without_offer("It holds four levels. Want those four levels drawn as labelled lines?", "META")
    assert passive.startswith("It holds four levels. I wrote") and "?" not in passive


@pytest.mark.parametrize("value,on", [("", True), ("on", True), ("1", True), ("off", False), ("OFF", False), ("0", False),
                                      ("false", False), ("no", False)])
def test_the_switch(monkeypatch, value, on):
    monkeypatch.setenv(dsi.SWITCH, value)
    assert dsi.enabled() is on


def test_outside_a_turn_nothing_is_asked_held_or_labelled():
    said = {"gate": "g", "reason": DECLINE["reply"]}
    assert dsi.decided(said, DECLINE["reply"], CHART, new_ask=True, room=True) is said
    assert dsi.asked() is False and dsi.holds(lambda: pytest.fail("no check is made")) is True
    assert dsi.labelled("as written") == "as written"


# ------------------------------------------------------------------------------------------------------- the turn

def _msg(answer):
    block = SimpleNamespace(type="tool_use", name=sjs.TOOL_NAME, input=answer, id="toolu_1")
    return SimpleNamespace(content=[block], usage=SimpleNamespace(input_tokens=10, output_tokens=20,
                                                                    cache_read_input_tokens=0,
                                                                    cache_creation_input_tokens=0))


def _verdict(finite, unread=None, ran=True):
    v = dsv.Verdict()
    v.ran = ran
    if ran:
        v.facts = {"sym": "META", "tf": "D", "bars": 1500, **({"unread": unread} if unread else {})}
        v.record = _record({"w": {"type": "line", "label": "Call wall", "finite": finite, "distinct": finite}},
                           {"count": 0, "kinds": {}})
    else:
        v.skipped = "supply-missing"
    return v


@pytest.fixture
def door(monkeypatch):
    from api.services.catalyst import cost_guard
    from api.services import definition_concierge as dc
    seen = {"messages": [], "answers": [], "verdict": _verdict(46), "checks": 0, "state": "held", "state_asks": 0}

    def states(tickers, chart):
        seen["state_asks"] += 1
        return {t: seen["state"] for t in tickers}
    monkeypatch.setattr(dsi, "states", states)

    def fake(messages):
        seen["messages"].append(messages)
        return _msg(dict(seen["answers"].pop(0))), 10, 20

    def check(*a, **k):
        seen["checks"] += 1
        return seen["verdict"]
    monkeypatch.setattr(sjs, "_call_model", fake)
    monkeypatch.setattr(dsv, "verify_js", check)
    monkeypatch.setattr(cost_guard, "may_member_spend", lambda d: True)
    monkeypatch.setattr(cost_guard, "record", lambda *a, **k: 0.001)
    monkeypatch.setattr(dc, "spend_for", lambda u, d: 0.0)
    monkeypatch.setattr(dc, "_record_spend", lambda *a, **k: None)
    monkeypatch.setattr(dc, "forced_tool_choice_unsupported", lambda: False)
    monkeypatch.setenv("DOOR_REPLY_CHECK", "off")
    monkeypatch.delenv(dsi.SWITCH, raising=False)
    return seen


def _turn(door, *answers, trace=None, **kw):
    door["answers"].extend(answers)
    return sjs.js_turn(kw.pop("message", ASK), user_id="u1", chart=CHART, cap_usd=3.0, calls=[], revision=0,
                       contract_id="uct.authoring.patch/1", trace=trace, **kw)


def _note(door, call=1):
    return door["messages"][call][-1]["content"][0]["content"]


def test_THE_CASE_a_decline_with_an_offer_is_built_in_the_same_turn(door):
    trace: dict = {}
    r = _turn(door, DECLINE, BUILD, trace=trace)
    assert len(door["messages"]) == 2 and _note(door).startswith("[js:stand-in]")
    assert r["ok"] and r["disposition"] == "answer" and r["script"]["source"] == SOURCE
    assert r["attempts"] == 2 and trace["js"]["stand_in"] == "built" and "declined" not in trace["js"]
    # the member is told it is a stand-in and which part is not possible, in the door's words when the writer's lack them
    assert r["reply"].startswith(dsi.LABEL_LINE.format(limit=LIMIT) + " This draws the call wall")   # the limit first
    assert r["envelope"]["reply"] == r["reply"]


def test_a_build_that_already_calls_itself_a_stand_in_is_not_told_twice(door):
    own = {**BUILD, "reply": "UCT holds no gamma by strike, so this draws the call wall instead of a profile."}
    r = _turn(door, DECLINE, own)
    assert r["ok"] and "This is a stand-in" not in r["reply"] and "instead of a profile" in r["reply"]


def test_THE_CASE_a_stand_in_that_drew_nothing_is_neither_shipped_nor_offered(door):
    door["verdict"] = _verdict(0)
    trace: dict = {}
    r = _turn(door, DECLINE, BUILD, trace=trace)
    assert len(door["messages"]) == 2
    assert not r["ok"] and r["gate"] == sjs.DECLINED_GATE and r["disposition"] == "unsupported" and "script" not in r
    assert r["reason"].startswith(LIMIT) and not dsi.offers(r["reason"])
    assert r["reason"].endswith(dsi.EMPTY_LINE.format(sym="META"))                # this build reads no data series
    assert r["attempts"] == 2 and r["tokens"] == {"input": 20, "output": 40}      # both calls are counted
    assert trace["js"]["stand_in"] == "empty" and trace["js"]["declined"] is True and "run_record" not in trace


def test_a_stand_in_over_a_data_series_with_no_value_says_so(door):
    door["verdict"] = _verdict(0)
    reads = SOURCE.replace("data: []", "data: ['EV-FOR-D0']").replace("w: bar.close", "w: bar.data('EV-FOR-D0')")
    r = _turn(door, DECLINE, {**BUILD, "source": reads})
    assert not r["ok"] and r["reason"].endswith(dsi.EMPTY_DATA_LINE.format(sym="META"))


@pytest.mark.parametrize("verdict", [_verdict(0, ran=False), _verdict(0, unread=["EV-FOR-D0"]), _verdict(46, unread=["X"])],
                         ids=["check-did-not-run", "empty-with-a-read-not-held", "values-with-a-read-not-held"])
def test_a_stand_in_nobody_could_check_answers_as_the_turn_did_before(door, verdict):
    door["verdict"] = verdict
    trace: dict = {}
    r = _turn(door, DECLINE, BUILD, trace=trace)
    assert not r["ok"] and r["gate"] == sjs.DECLINED_GATE and r["reason"] == DECLINE["reply"]   # the offer stands
    assert trace["js"]["stand_in"] == "unchecked" and "run_record" not in trace


def test_a_second_decline_stands_as_the_writer_said_it(door):
    again = {"disposition": "unsupported", "not_built": [], "reply": "Those levels cannot be drawn as bars either."}
    trace: dict = {}
    r = _turn(door, DECLINE, again, trace=trace)
    assert not r["ok"] and r["gate"] == sjs.DECLINED_GATE and r["reason"] == again["reply"]
    assert trace["js"]["stand_in"] == "declined" and len(door["messages"]) == 2


@pytest.mark.parametrize("second", [
    {"disposition": "script", "name": "x", "source": "this is not a program", "not_built": [], "reply": "Built."},
    {"disposition": "answer", "reply": "It would show three levels.", "not_built": []},
], ids=["a-program-that-does-not-run", "words-only"])
def test_a_second_answer_that_builds_nothing_answers_with_the_first_decline(door, second):
    """Never "try rephrasing" where the member had a plain decline: a broken program gets the lane's own one more call
    (a shape failure on the last call), and when that fails too the first decline is the answer."""
    trace: dict = {}
    r = _turn(door, DECLINE, second, second, trace=trace)
    assert not r["ok"] and r["gate"] == sjs.DECLINED_GATE and r["reason"] == DECLINE["reply"]
    assert r["attempts"] >= 2 and r["tokens"]["input"] == 10 * r["attempts"] and trace["js"]["stand_in"] == "failed"
    assert trace["js"]["declined"] is True


# ---------------------------------------------------------------------------------------------------- the controls

def _one_call_decline(door, r):
    assert len(door["messages"]) == 1
    assert not r["ok"] and r["gate"] == sjs.DECLINED_GATE and r["attempts"] == 1


def test_CONTROL_a_decline_that_offers_nothing_is_answered_at_once(door):
    plain = {**DECLINE, "reply": f"{LIMIT} Nothing UCT serves comes close."}
    trace: dict = {}
    r = _turn(door, plain, trace=trace)
    _one_call_decline(door, r)
    assert r["reason"] == plain["reply"] and "stand_in" not in trace["js"]


def test_CONTROL_switched_off_a_decline_with_an_offer_is_answered_at_once(door, monkeypatch):
    monkeypatch.setenv(dsi.SWITCH, "off")
    r = _turn(door, DECLINE)
    _one_call_decline(door, r)
    assert r["reason"] == DECLINE["reply"]


def test_CONTROL_an_edit_of_a_working_program_is_not_sent_back(door):
    r = _turn(door, DECLINE, message="add gamma by strike to it", prior={"source": SOURCE, "name": "Gamma levels"})
    _one_call_decline(door, r)


def test_CONTROL_with_no_room_for_another_call_the_decline_is_answered_at_once(door, monkeypatch):
    monkeypatch.setattr(dconv, "another_call_fits", lambda *a, **k: False)
    r = _turn(door, DECLINE)
    _one_call_decline(door, r)


def test_CONTROL_a_build_nobody_declined_ships_whatever_its_run_drew(door):
    """The rule is the stand-in's only: an ordinary build that drew nothing keeps its own check's words."""
    door["verdict"] = _verdict(0)
    trace: dict = {}
    r = _turn(door, BUILD, trace=trace)
    assert r["ok"] and r["script"]["source"] == SOURCE and "stand_in" not in trace["js"]
    assert "This is a stand-in" not in r["reply"]


def test_CONTROL_the_turn_leaves_nothing_behind_for_the_next_one(door):
    _turn(door, DECLINE, BUILD)
    assert dsi.asked() is False
    r = _turn(door, {**DECLINE, "reply": f"{LIMIT} Nothing comes close."})
    assert not r["ok"] and r["reason"].endswith("Nothing comes close.")


# ------------------------------------------------------------------------------- a cut turn (`kept_build`) and a stand-in

@pytest.fixture
def kept():
    from api.services import kept_build
    box: dict = {}
    kept_build.open_turn(box)
    yield box
    kept_build.open_turn(None)


@pytest.mark.parametrize("verdict", [_verdict(0), _verdict(0, ran=False), _verdict(46, unread=["X"])],
                         ids=["drew-nothing", "check-did-not-run", "a-read-not-held"])
def test_a_stand_in_not_seen_to_draw_is_never_what_a_cut_turn_answers_with(door, kept, verdict):
    door["verdict"] = verdict
    _turn(door, DECLINE, BUILD)
    assert "kept" not in kept and "pending" not in kept


def test_CONTROL_a_stand_in_seen_to_draw_and_an_ordinary_build_are_held_as_before(door, kept):
    _turn(door, DECLINE, BUILD)
    assert kept["kept"][0]["script"]["source"] == SOURCE and kept["kept"][1] == "js"
    assert kept["kept"][0]["reply"].startswith("This is a stand-in")              # held with its label
    kept.clear()
    door["verdict"] = _verdict(0)
    _turn(door, BUILD)                                                            # nobody declined: held whatever it drew
    assert kept["kept"][0]["script"]["source"] == SOURCE


# ------------------------------------------------ (2026-12-22) decided from what the door holds, before any second call

def test_THE_CASE_a_stand_in_the_symbol_has_no_data_for_is_answered_in_one_call_with_no_offer(door):
    """The rig drive of this module: the same decline took 25-33 s where it had taken 8 s, for a build nobody could use."""
    door["state"] = "none"
    trace: dict = {}
    r = _turn(door, DECLINE, trace=trace)
    _one_call_decline(door, r)
    assert door["checks"] == 0 and trace["js"]["stand_in_data"] == "none" and "stand_in" not in trace["js"]
    assert r["reason"].startswith(LIMIT) and not dsi.offers(r["reason"]) and "?" not in r["reason"]
    assert r["reason"].endswith("right now, so drawing that would leave the chart empty.")
    assert "For META, though, UCT holds no value of the current GEX call wall" in r["reason"]
    assert "the current GEX call wall" in r["reason"] and "the current GEX zero gamma level" in r["reason"]


def test_THE_CASE_a_stand_in_nobody_can_place_is_answered_in_one_call_as_written(door):
    door["state"] = "unknown"
    trace: dict = {}
    r = _turn(door, DECLINE, trace=trace)
    _one_call_decline(door, r)
    assert r["reason"] == DECLINE["reply"] and trace["js"]["stand_in_data"] == "unknown"


def test_an_offer_that_names_no_series_of_the_symbols_document_is_answered_in_one_call(door):
    priced = {**DECLINE, "reply": "UCT has no order book. Want me to build a close-location volume split in its place?"}
    r = _turn(door, priced)
    _one_call_decline(door, r)
    assert r["reason"] == priced["reply"] and door["state_asks"] == 0             # nothing to look up


def test_CONTROL_nothing_is_looked_up_for_a_decline_that_offers_nothing_or_an_edit_or_when_switched_off(door, monkeypatch):
    _turn(door, {**DECLINE, "reply": f"{LIMIT} UCT does hold the call wall."})
    _turn(door, DECLINE, message="add gamma by strike to it", prior={"source": SOURCE, "name": "Gamma levels"})
    monkeypatch.setenv(dsi.SWITCH, "off")
    _turn(door, DECLINE)
    assert door["state_asks"] == 0 and len(door["messages"]) == 3


def test_the_true_none_is_said_even_with_no_room_for_another_call(door, monkeypatch):
    monkeypatch.setattr(dconv, "another_call_fits", lambda *a, **k: False)
    door["state"] = "none"
    r = _turn(door, DECLINE)
    _one_call_decline(door, r)
    assert not dsi.offers(r["reason"])


@pytest.mark.parametrize("reply,tickers", [
    ("It holds the GEX call wall (the largest call gamma), the GEX put wall and the zero-gamma level.",
     {"EV-FGC-D0", "EV-FGP-D0", "EV-FGZ-D0", "EV-FKC-D0", "EV-FKP-D0", "EV-FKZ-D0"}),
    ("the call wall, the put wall, the zero gamma level and the max pain strike",
     {"EV-FGC-D0", "EV-FGP-D0", "EV-FGZ-D0", "EV-FKC-D0", "EV-FKP-D0", "EV-FKZ-D0", "EV-FMX-D0", "EV-FKM-D0"}),
    ("Want me to draw the daily news sentiment as dots instead?", {"EV-FNT-D0"}),
    ("UCT does not hold option chains, open interest by strike or Greeks.", set()),
    ("Want me to build a close-location volume split?", set()),
    ("A wall of calls sits above. Max drawdown is the pain point.", set()),      # the words apart name nothing
    (None, set()),
])
def test_the_series_a_reply_names(reply, tickers):
    assert set(dsi.named(reply)) == tickers


# the states themselves, read by the self-check's own rules from the symbol's document

from datetime import date, timedelta   # noqa: E402

from api.services import ast_data_supply as ads   # noqa: E402
from api.services import door_chart_reads as der   # noqa: E402
from api.services import pine_financial   # noqa: E402
from api.services.rth_calendar import is_trading_day   # noqa: E402


def _days(first="2026-06-01", last="2026-12-11"):
    out, d = [], date.fromisoformat(first)
    while d.isoformat() <= last:
        if is_trading_day(d):
            out.append({"t": d.isoformat(), "o": 600.0, "h": 601.0, "l": 599.0, "c": 600.5, "v": 1000})
        d += timedelta(days=1)
    return out


BARS = _days()
LAST = BARS[-1]["t"]
GEX = ("EV-FGC-D0", "EV-FKC-D0", "EV-FOR-D0")


def _point(day, v=700.0):
    return {"state": "ok", "knownFrom": day, "points": [{"publicAt": 1, "knownFrom": day, "periodEnd": day, "v": v}]}


def _doc(fields, state="ready"):
    return {"state": state, "familyState": "ok", "symbol": "META", "fields": fields}


@pytest.fixture
def held(monkeypatch):
    seen = {"doc": _doc({}), "bars": BARS, "copies": []}
    monkeypatch.setattr(ads, "financial_document", lambda sym: seen["doc"])
    monkeypatch.setattr(dsv, "read_bars", lambda sym, tf: list(seen["bars"]))
    monkeypatch.setattr(pine_financial, "held_in_process", lambda: seen["copies"])
    return seen


def test_the_three_states_of_a_named_series_on_this_chart(held):
    held["doc"] = _doc({"UCT_GEX_CALL_WALL:D": {**_point(LAST), "current": True},                 # a value on the newest bar
                        "UCT_GEX_CALL_WALL_RECORDED:D": {"state": "none", "points": []},           # stored, no proof here
                        "UCT_PUT_CALL_OI_RATIO:D": {"state": "none", "points": []}})
    assert dsi.states(GEX, CHART) == {"EV-FGC-D0": "held", "EV-FKC-D0": "unknown", "EV-FOR-D0": "unknown"}
    held["doc"] = _doc({"UCT_GEX_CALL_WALL:D": {"state": "none", "points": [], "current": True}})  # the symbol's own none
    assert dsi.states(GEX, CHART)["EV-FGC-D0"] == "none"
    held["copies"] = [{"symbol": "PEER", "fields": {"UCT_PUT_CALL_OI_RATIO:D": _point(LAST, 1.1)}}]
    held["doc"] = _doc({"UCT_PUT_CALL_OI_RATIO:D": {"state": "none", "points": []}})
    assert dsi.states(GEX, CHART)["EV-FOR-D0"] == "none"          # a stored figure's none, on a server seen to hold it


@pytest.mark.parametrize("change", ["pending", "other-timeframe", "no-bars", "value-outside-the-window", "no-symbol"])
def test_CONTROL_what_the_door_cannot_place_is_unknown_never_none(held, monkeypatch, change):
    from api.services import door_selfcheck_data as dsd
    monkeypatch.setattr(dsd, "DATA_WAIT_S", 0.0)
    held["doc"] = _doc({"UCT_GEX_CALL_WALL:D": {**_point(LAST), "current": True}})
    chart = dict(CHART)
    if change == "pending":
        held["doc"] = {"state": "pending"}
    elif change == "other-timeframe":
        chart["tf"] = "60"
    elif change == "no-bars":
        held["bars"] = []
    elif change == "value-outside-the-window":
        held["bars"] = [b for b in BARS if b["t"] < "2026-09-01"]
    else:
        chart = {"tf": "D"}
    assert dsi.states(["EV-FGC-D0"], chart) == {"EV-FGC-D0": "unknown"}


def test_the_standing_of_an_offer(held):
    reply = "It holds the call wall and the put wall. Want me to draw them?"
    none = {"state": "none", "points": [], "current": True}
    held["doc"] = _doc({"UCT_GEX_CALL_WALL:D": none, "UCT_GEX_PUT_WALL:D": {**_point(LAST), "current": True}})
    assert dsi.standing(reply, CHART) == ("held", [])                              # one of them draws: built
    held["doc"] = _doc({"UCT_GEX_CALL_WALL:D": none, "UCT_GEX_PUT_WALL:D": none})
    assert dsi.standing(reply, CHART) == ("none", ["the current GEX call wall", "the current GEX put wall"])
    held["doc"] = _doc({})
    assert dsi.standing(reply, CHART) == ("unknown", [])
    assert dsi.standing("Want me to build a volume split?", CHART) == ("unknown", [])


# ------------------------------------- (2026-12-22) a stand-in built on the FIRST call for a symbol with none of its data

READS = SOURCE.replace("data: []", "data: ['EV-FGC-D0', 'EV-FGP-D0']").replace("w: bar.close", "w: bar.data('EV-FGC-D0')")
STAND_IN = {**BUILD, "source": READS, "not_built": ["No gamma exposure at every strike, because UCT holds no options chain by strike"]}


def test_THE_CASE_a_first_call_stand_in_over_data_the_symbol_lacks_is_a_plain_decline_in_one_call(door):
    door["state"], door["verdict"] = "none", _verdict(0)
    trace: dict = {}
    r = _turn(door, STAND_IN, trace=trace)
    assert len(door["messages"]) == 1 and r["attempts"] == 1
    assert not r["ok"] and r["gate"] == sjs.DECLINED_GATE and r["disposition"] == "unsupported" and "script" not in r
    assert r["reason"] == dsi.EMPTY_BUILD_LINE.format(
        limit="gamma exposure at every strike, because UCT holds no options chain by strike",
        what="the current GEX call wall and the current GEX put wall", sym="META")
    assert trace["js"]["stand_in"] == "empty-first" and trace["js"]["declined"] is True and not dsi.offers(r["reason"])


@pytest.mark.parametrize("change", ["a-read-is-held", "a-read-is-unknown", "the-run-drew", "the-check-did-not-run",
                                    "nothing-was-left-out", "it-reads-no-data", "an-edit", "switched-off"])
def test_CONTROL_every_other_first_call_build_ships_as_before(door, monkeypatch, change):
    door["state"], door["verdict"] = "none", _verdict(0)
    answer, kw = dict(STAND_IN), {}
    if change == "a-read-is-held":
        monkeypatch.setattr(dsi, "states", lambda ts, chart: {t: "held" if t == "EV-FGP-D0" else "none" for t in ts})
    elif change == "a-read-is-unknown":
        monkeypatch.setattr(dsi, "states", lambda ts, chart: {t: "unknown" if t == "EV-FGP-D0" else "none" for t in ts})
    elif change == "the-run-drew":
        door["verdict"] = _verdict(46)
    elif change == "the-check-did-not-run":
        door["verdict"] = _verdict(0, ran=False)
    elif change == "nothing-was-left-out":
        answer["not_built"] = []
    elif change == "it-reads-no-data":
        answer["source"] = SOURCE
    elif change == "an-edit":
        kw = {"message": "add the put wall", "prior": {"source": SOURCE, "name": "Gamma levels"}}
    else:
        monkeypatch.setenv(dsi.SWITCH, "off")
    r = _turn(door, answer, **kw)
    assert r["ok"] and r["script"]["source"] == answer["source"]
