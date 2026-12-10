"""door_describe (plan step 7, DESCRIBE FROM THE RUN) and the door's hooks (`door_spec.finish_turn`,
`definition_conversation.check_self_verify` under DOOR_SPEC).

Mutants this file must kill:
  DD-1 a visual the run did not draw is described              -> test_an_undrawn_visual_is_never_described
  DD-2 a colour taken from the spec, not the build             -> test_the_colour_is_the_builds
  DD-3 a missing part not said                                 -> test_a_missing_part_is_said
  DD-4 describe mode leaves the model's reply                  -> test_describe_mode_writes_the_reply
  DD-5 shadow mode changes the member's answer                 -> test_shadow_never_changes_the_answer
  DD-6 check mode never reaches the formula repair loop        -> test_check_mode_reaches_the_repair_loop
"""
import pytest

from api.services import door_check, door_describe, door_spec, door_self_verify as dsv

from tests.test_door_check import SPEC, WITH_RISING, WITHOUT_RISING


def _record(fired):
    return {"outputs": {"sig": {"type": "marker", "label": "Signal", "finite": 260, "distinct": 2, "fired": fired}},
            "drawings": None}


def test_facts_from_spec_build_and_run():
    f = door_describe.facts(SPEC, door_check.from_formula(WITH_RISING), _record(12))
    assert f["drew"] == [{"kind": "marker", "part": "breakout", "colour": "#089981", "count": 12}]
    assert f["numbers"] == [{"name": "pct", "value": 4, "unit": "percent", "chosen_by": "member", "setting": True}]
    assert f["not_included"] == []
    reply = door_describe.reply_of(f)
    assert "#089981 markers (12 on these bars)" in reply and "pct 4%" in reply and "Settings" in reply


def test_an_undrawn_visual_is_never_described():
    f = door_describe.facts(SPEC, door_check.from_formula(WITH_RISING), _record(0))
    assert f["drew"] == []
    assert "markers" not in door_describe.reply_of(f)


def test_the_colour_is_the_builds():
    spec = {**SPEC, "visuals": [{"kind": "marker", "part": "breakout", "colour": "orange",
                                 "colour_provenance": "member"}]}
    f = door_describe.facts(spec, door_check.from_formula(WITH_RISING), _record(3))
    assert f["drew"][0]["colour"] is None                     # the build's marker is green: orange is never claimed


def test_a_missing_part_is_said():
    f = door_describe.facts(SPEC, door_check.from_formula(WITHOUT_RISING), _record(3))
    assert [m["part"] for m in f["not_included"]] == ["rising_volume"]
    assert "Not included: volume above the prior day's." in door_describe.reply_of(f)


def test_no_spec_no_facts():
    assert door_describe.facts(None, door_check.from_formula(WITH_RISING)) == {}
    assert door_describe.reply_of({}) == ""


class _Done:
    """A written spec, as `door_spec.Handle` holds it once its thread ends."""

    def __init__(self, spec):
        self.spec, self.done, self.checks, self.current = spec, True, [], None
        self.finished = None

    def wait(self, _s):
        return self.spec

    def finish(self, turn):
        self.finished = turn

    def summary(self):
        return {"status": "ok", "ms": 5, "usd": 0.01, "errors": []}


def _answer():
    return {"ok": True, "turn": "patch", "disposition": "change", "reply": "model words",
            "envelope": {**WITH_RISING, "reply": "model words"}}


def test_shadow_never_changes_the_answer(monkeypatch):
    monkeypatch.setenv(door_spec.MODE_ENV, "shadow")
    h = _Done(SPEC)
    member = door_spec.finish_turn(h, _answer(), admin=False)
    assert member == _answer()                                 # a member's answer is untouched
    admin = door_spec.finish_turn(h, _answer(), admin=True)
    assert admin["reply"] == "model words" and admin["door_spec"]["disagreement"]["act_differs"] is False
    assert admin["door_describe"]["reply"].startswith("Built:")
    assert h.finished["describe"]["facts"]["numbers"][0]["value"] == 4


def test_describe_mode_writes_the_reply(monkeypatch):
    monkeypatch.setenv(door_spec.MODE_ENV, "describe")
    out = door_spec.finish_turn(_Done(SPEC), _answer(), admin=True)
    assert out["reply"].startswith("Built:") and out["envelope"]["reply"] == out["reply"]
    assert out["model_reply"] == "model words"


def test_no_handle_is_the_answer_itself():
    a = _answer()
    assert door_spec.finish_turn(None, a) is a


@pytest.fixture
def no_run(monkeypatch):
    monkeypatch.setattr(dsv, "verify_formula", lambda *a, **k: dsv.Verdict())


def test_check_mode_reaches_the_repair_loop(monkeypatch, no_run):
    from api.services import definition_conversation as dconv
    token = door_spec._CURRENT.set(_Done(SPEC))
    try:
        monkeypatch.setenv(door_spec.MODE_ENV, "shadow")
        dconv.check_self_verify(WITHOUT_RISING, "4% breakout on rising volume", {"sym": "AAPL", "tf": "D"},
                                {"empty": True})                      # shadow: only recorded, never refused
        monkeypatch.setenv(door_spec.MODE_ENV, "check")
        with pytest.raises(dconv._Refused) as refused:
            dconv.check_self_verify(WITHOUT_RISING, "4% breakout on rising volume", {"sym": "AAPL", "tf": "D"},
                                    {"empty": True})
        assert refused.value.gate == "envelope:self-verify" and "volume > volume[1]" in refused.value.detail
        dconv.check_self_verify(WITH_RISING, "4% breakout on rising volume", {"sym": "AAPL", "tf": "D"},
                                {"empty": True})                      # control: the part is there
    finally:
        door_spec._CURRENT.reset(token)
