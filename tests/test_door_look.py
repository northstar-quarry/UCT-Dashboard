"""(2027-01-02) THE LOOK (`door_look`): what it is shown, what counts as a fault, and what starts a repair. No model is called."""
import base64
import json

import pytest

from api.services import door_look as look

PNG = {"media_type": "image/png", "data": "aGk="}


def fault(kind="missing", sure=80, **more):
    return {"kind": kind, "ask": "a strip for each day", "picture": "every second day is empty", "cause": "markers", "fix": "a histogram", "sure": sure, **more}


def answer(*faults):
    return "Here:\n" + json.dumps({"parts": [], "faults": list(faults)})


@pytest.mark.parametrize("value, got", [(None, "on"), ("off", "off"), ("on", "on"), ("1", "on"), ("shadow", "shadow"), ("maybe", "off")])
def test_the_switch(monkeypatch, value, got):
    monkeypatch.delenv(look.ENV, raising=False)
    if value:
        monkeypatch.setenv(look.ENV, value)
    assert look.mode() == got


@pytest.mark.parametrize("source, ok", [("indicator({})", True), ("bar.data('UCT:HEADLINE')", False), ("read('TRANSCRIPT')", False), ("", False), (None, False)])
def test_licensed_text_is_never_sent(source, ok):
    assert look.allowed(source) is ok


def test_what_the_chart_could_not_give_is_said_beside_the_picture():
    said = look.words([], "three", "four", "indicator({})", {"sym": "SPY", "tf": "D"}, ["No data for X."])
    assert "could not give the program" in said and "No data for X." in said
    assert "could not give" not in look.words([], "three", "four", "indicator({})", {"sym": "SPY", "tf": "D"}, [])


def test_a_members_own_pasted_code_is_never_looked_at(monkeypatch):
    monkeypatch.setenv(look.ENV, "on")
    built = {"ok": True, "turn": "js", "script": {"source": "indicator({})"}}
    pasted = ("indicator({\n  name: 'Mine',\n  pane: 'price',\n  inputs: {},\n  outputs: { a: { type: 'line' } },\n"
              "  compute(bar) {\n    return { a: bar.close }\n  },\n})")
    assert look.offered(built, "draw a strip").get("look") is True
    assert "look" not in look.offered(built, pasted)


def test_the_request_is_the_picture_then_the_whole_conversation():
    (sent,) = look.request(PNG, turns=[{"role": "member", "text": "one"}, {"role": "uct", "text": "two"}], message="three", reply="four",
                           source="indicator({})", chart={"sym": "SPY", "tf": "D"})
    picture, text = sent["content"]
    assert picture["source"] == {"type": "base64", **PNG}
    assert "TRADER: one\nBUILDER: two\nTRADER: three\nBUILDER: four" in text["text"] and "SPY, D." in text["text"] and "indicator({})" in text["text"]


def test_an_answer_is_read_surest_first_and_what_is_no_fault_is_dropped():
    got = look.parse(answer(fault(sure=61), fault(kind="taste"), fault(sure=True), fault(picture=" "), fault(kind="reply untrue", sure=90)))
    assert [(f["kind"], f["sure"]) for f in got] == [("reply untrue", 90), ("missing", 61)]
    assert look.parse("no") is None and look.parse(answer()) == []


def test_a_sure_fault_of_the_build_starts_a_repair_and_one_of_the_words_does_not():
    got = look.parse(answer(fault(), fault(sure=59), fault(kind="reply untrue")))
    assert [f["sure"] for f in look.of_build(got)] == [80] and [f["kind"] for f in look.of_reply(got)] == ["reply untrue"]


def test_a_pane_that_is_blank_for_want_of_data_starts_no_repair():
    blank = fault(picture="The pane is blank; the bar says KO data is not available here.")
    assert look.of_build(look.parse(answer(fault(sure=95), blank))) == []


def test_the_repair_says_what_was_seen_and_to_keep_the_rest():
    note = look.repair_note(look.of_build(look.parse(answer(fault()))))
    assert "every second day is empty" in note and "keep every other part, name, colour and setting exactly as it is" in note


def test_the_repair_is_an_ordinary_round_handed_the_program_and_what_was_seen(monkeypatch):
    from api.services import script_js_conversation as sj
    monkeypatch.setenv(look.ENV, "on")
    refused = {"source": "indicator({})", "errors": ["x"], "round": 1, **look.refusal({"lane": "js", "look": [fault()]})}
    *_, last = sj._messages("a strip", {"sym": "SPY", "tf": "D"}, refused)
    said = last["content"][0]["content"]
    assert "every second day is empty" in said and "it failed" not in said


def test_CONTROL_a_program_the_sandbox_refused_is_told_so():
    from api.services import script_js_conversation as sj
    *_, last = sj._messages("a strip", None, {"source": "indicator({})", "errors": ["x is not defined"], "round": 1})
    assert "it failed: (1) x is not defined" in last["content"][0]["content"]


def test_a_change_leaves_the_look_of_what_was_there_before_it():
    old = look.parse(answer(fault(kind="hides the chart", new=False)))
    assert look.of_build(old) and look.of_build(old, follow_up=True) == []
    for f in (fault(kind="hides the chart", new=True), fault(kind="hides the chart"), fault(kind="wrong", new=False)):
        assert look.of_build(look.parse(answer(f)), follow_up=True)


def test_a_repair_is_kept_only_when_the_look_at_it_is_clean_or_clearly_better():
    bad, mild = look.parse(answer(fault(sure=90), fault(sure=80))), look.parse(answer(fault(sure=62)))
    assert look.better(bad, []) and look.better(bad, mild)
    assert look.better(bad, look.parse(answer(fault(kind="reply untrue", sure=95))))
    assert not look.better(bad, bad) and not look.better(mild, bad) and not look.better(mild, mild)
    assert not look.better(bad, None)


# -- the door ------------------------------------------------------------------------------------------------------
DOOR_PNG = {"media_type": "image/png", "data": base64.b64encode(b"\x89PNG\r\n\x1a\n" + b"0" * 40).decode()}


@pytest.fixture
def door(monkeypatch):
    """The door with the model's answers handed in, in order; what was asked and what was learnt are kept."""
    from api.services import indicator_demand as demand
    from api.services import indicator_from_image as vision
    look._calls.clear()
    monkeypatch.setattr(vision, "vision_enabled", lambda: True)
    monkeypatch.setenv(look.ENV, "on")
    state = {"answers": [], "asked": [], "learnt": []}

    def ask(system, messages, key, **more):
        state["asked"].append((key, messages, more))
        more.get("trace", {})[key] = "said"
        return {"reply": state["answers"].pop(0), "usd": 0.05, "input": 1, "output": 1}
    monkeypatch.setattr(look, "_ask", ask)
    monkeypatch.setattr(demand, "note_learning", lambda ask_, **k: state["learnt"].append(k))
    state["send"] = lambda **more: look.answer("m1", {"image": DOOR_PNG, "message": "a strip", "reply": "It reads 5.", "source": "indicator({})",
                                                      "turns": [], "chart": {"sym": "SPY", "tf": "D"}, "follow_up": False, "after": None, **more})
    return state


def test_a_fault_of_the_build_comes_back_for_one_repair(door):
    door["answers"] = [answer(fault(), fault(kind="reply untrue"))]
    got = door["send"]()
    assert got["state"] == "read" and [f["kind"] for f in got["repair"]] == ["missing"] and got["reply"] is None
    assert len(door["asked"]) == 1                    # the repair writes its own reply: no second call for the words


def test_a_reply_that_is_not_true_is_corrected_and_nothing_is_rebuilt(door):
    door["answers"] = [answer(fault(kind="reply untrue", picture="The table reads 7.")), "It reads 7."]
    got = door["send"]()
    assert got["repair"] == [] and got["reply"] == "It reads 7."
    assert "The table reads 7." in door["asked"][1][1][0]["content"]


def test_CONTROL_a_clean_chart_changes_nothing(door):
    door["answers"] = [answer()]
    assert door["send"]() == {"ok": True, "state": "read", "repair": [], "reply": None} and door["learnt"] == []


def test_the_second_look_decides_what_is_kept_and_starts_no_second_repair(door):
    door["answers"] = [answer(), answer(fault()), "no json"]
    first = [fault()]
    assert door["send"](after=first)["keep"] is True
    again = door["send"](after=first)
    assert again["keep"] is False and again["repair"] == []
    assert door["send"](after=first)["keep"] is False            # a look that could not be read keeps the member's version
    assert [k["gate"] for k in door["learnt"]] == ["look:missing:fixed", "look:missing:not_fixed", "look:missing:not_fixed"]


def test_what_is_learnt_is_the_kind_and_the_cause_never_the_picture(door):
    door["answers"] = [answer(fault(kind="reply untrue")), "x"]
    door["send"]()
    (row,) = door["learnt"]
    assert row["kind"] == "seen_fault" and row["built"] == "markers" and DOOR_PNG["data"] not in repr(row)
    from api.services import indicator_demand as demand
    assert "seen_fault" in demand.TROUBLE_KINDS and "seen_fault" in demand.LEARNING_TROUBLE_KINDS


def test_shadow_looks_and_learns_and_changes_nothing(door, monkeypatch):
    monkeypatch.setenv(look.ENV, "shadow")
    door["answers"] = [answer(fault())]
    got = door["send"]()
    assert got["repair"] == [] and got["reply"] is None and len(door["learnt"]) == 1


def test_off_a_bad_picture_licensed_text_and_the_hourly_limit_ask_nothing(door, monkeypatch):
    assert door["send"](image={"media_type": "image/png", "data": "!!"})["state"] == "no_picture"
    assert door["send"](source="bar.headline('SPY')")["state"] == "not_allowed"
    monkeypatch.setattr(look, "PER_HOUR", 2)
    assert door["send"]()["state"] == "limit"
    monkeypatch.setenv(look.ENV, "off")
    assert door["send"](after=[fault()]) == {"ok": True, "state": "off", "repair": [], "reply": None, "keep": False}
    assert door["asked"] == []


def test_the_hour_moves_on(monkeypatch):
    look._calls.clear()
    monkeypatch.setattr(look, "PER_HOUR", 1)
    assert look.room("a", now=0) and not look.room("a", now=10) and look.room("b", now=10) and look.room("a", now=3700)


def test_a_look_is_paid_by_the_house_and_not_out_of_the_members_allowance(monkeypatch):
    from api.services import script_reply
    got = {}
    monkeypatch.setattr(script_reply, "_reply_call", lambda *a, **k: got.update(k) or {"reply": answer(), "usd": 0.0})
    monkeypatch.setenv("DOOR_LOOK_DAILY_USD", "3")
    look.look(DOOR_PNG, message="m", reply="r", source="indicator({})", turns=[], chart={}, trace={})
    assert got["user_id"] == look.HOUSE and got["cap_usd"] == 3.0


def test_the_browser_is_asked_for_a_picture_only_of_a_program_it_may_send(monkeypatch):
    built = {"ok": True, "turn": "js", "script": {"source": "indicator({})"}}
    monkeypatch.setenv(look.ENV, "off")
    assert look.offered(built) is built
    monkeypatch.setenv(look.ENV, "on")
    assert look.offered(built)["look"] is True
    for other in ({**built, "ok": False}, {**built, "turn": "patch"}, {**built, "script": {"source": "bar.headline('SPY')"}}, None):
        assert look.offered(other) is other


def test_a_repair_round_is_the_looks_only_when_it_is_on_and_in_its_own_shape(monkeypatch):
    sent = {"lane": "js", "source": "x", "round": 1, "errors": ["e"], "look": [fault()]}
    monkeypatch.setenv(look.ENV, "off")
    assert look.refusal(sent) == {}
    monkeypatch.setenv(look.ENV, "on")
    assert look.refusal(sent)["seen"].startswith("[js:look]")
    for bad in ({**sent, "look": "x"}, {**sent, "look": [{"kind": "other"}]}, {**sent, "look": []}, {k: v for k, v in sent.items() if k != "look"}):
        assert look.refusal(bad) == {}


def test_the_repair_note_reaches_the_writer_through_converse():
    import inspect
    from api.services import definition_conversation as dconv
    src = inspect.getsource(dconv)
    assert src.count("**door_look.refusal(script_refusal)})") == 2
    from api.services import ai_consent
    assert ai_consent.is_guarded("POST", "/api/user-definitions/look")
