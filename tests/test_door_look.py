"""(2027-01-02) THE LOOK (`door_look`): what it is shown, what counts as a fault, and what starts a repair. No model is called."""
import json

import pytest

from api.services import door_look as look

PNG = {"media_type": "image/png", "data": "aGk="}


def fault(kind="missing", sure=80, **more):
    return {"kind": kind, "ask": "a strip for each day", "picture": "every second day is empty", "cause": "markers", "fix": "a histogram", "sure": sure, **more}


def answer(*faults):
    return "Here:\n" + json.dumps({"parts": [], "faults": list(faults)})


@pytest.mark.parametrize("value, got", [(None, "off"), ("on", "on"), ("1", "on"), ("shadow", "shadow"), ("maybe", "off")])
def test_the_switch(monkeypatch, value, got):
    monkeypatch.delenv(look.ENV, raising=False)
    if value:
        monkeypatch.setenv(look.ENV, value)
    assert look.mode() == got


@pytest.mark.parametrize("source, ok", [("indicator({})", True), ("bar.data('UCT:HEADLINE')", False), ("read('TRANSCRIPT')", False), ("", False), (None, False)])
def test_licensed_text_is_never_sent(source, ok):
    assert look.allowed(source) is ok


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


def test_the_repair_is_one_ordinary_turn_handed_the_program_and_what_was_seen(monkeypatch):
    from api.services import script_js_conversation as sj
    got = {}
    monkeypatch.setattr(sj, "js_turn", lambda message, **k: got.update(message=message, **k) or {"ok": True})
    look.repair(look.of_build(look.parse(answer(fault()))), message="a strip", source="indicator({})", chart={"sym": "SPY", "tf": "D"})
    refused = got["refused"]
    assert got["message"] == "a strip" and refused["source"] == "indicator({})" and refused["round"] == 1
    *_, last = sj._messages("a strip", {"sym": "SPY", "tf": "D"}, refused)
    said = last["content"][0]["content"]
    assert "every second day is empty" in said and "failed" not in said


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
