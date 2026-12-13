"""⭐⭐ (2026-12-13, dev set A on master 57f1e3b0: picture-008 "Recreate this indicator", picture-019) A PICTURE IS A HEAVY ASK.

Three words asked for a whole indicator read off a picture; with no output budget the one call wrote 8,192 output tokens in
78 s, was cut at the cap mid-program, and the member read "couldn't produce a valid change". Now a picture always carries
the heavy ask's budget (compact code, core first, the rest named), and a turn whose every answer ran past the cap says the
build is too big for one answer and what to ask for first."""
from __future__ import annotations

from api.services import output_budget as ob
from api.services import script_js_conversation as sjs
from tests.test_picture_script_lanes import CHART, PNG

PICTURE = {"media_type": "image/png", "data": PNG}


def test_THE_RULE_a_picture_is_budgeted_whatever_its_words():
    assert ob.budget_text("Recreate this indicator", picture=True) == "\n\n" + ob.budget_note()
    assert ob.budget_text("Recreate this indicator") == ""                      # CONTROL: three words alone are not heavy
    text = sjs._messages("Recreate this indicator", CHART, None, picture=PICTURE)[0]["content"][1]["text"]
    assert ob.budget_note() in text
    assert ob.budget_note() not in sjs._messages("Recreate this indicator", CHART, None)[0]["content"]


def test_THE_WORDS_a_build_cut_at_the_cap_is_said_in_the_members_words():
    from pathlib import Path
    words = (Path(__file__).resolve().parents[1] / "app/src/components/chart/builder/authoring/memberWords.js").read_text("utf-8")
    assert "'model:js-shape'" in words                                          # a gate whose first-person reason is shown
    assert sjs.TOO_BIG_REPLY.startswith("I ") and "main part first" in sjs.TOO_BIG_REPLY


from tests.test_ai_edit_script_indicators import ACCEPTS_JS, ask, lane  # noqa: E402,F401 -- fixtures by name
from tests.test_p2_truth_server import _B, conv, model  # noqa: E402,F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: E402,F401 -- fixture by name


def _cut():
    """An answer cut at the output cap: the tool call holds no program."""
    return _B(content=[_B(type="tool_use", id="tu_cut", name=sjs.TOOL_NAME, input={"disposition": "script", "name": "Big"})],
              stop_reason="max_tokens", usage=_B(input_tokens=900, output_tokens=8192))


def test_THE_FINDING_a_turn_whose_answers_ran_past_the_cap_says_it_is_too_big(conv, clean_env, model, lane, monkeypatch):
    monkeypatch.setenv("DOOR_ONE_LANE", "on")
    model([_cut(), _cut(), _cut()])
    r = ask(conv, "write me a javascript indicator with every moving average", accepts=ACCEPTS_JS)
    assert r["ok"] is False and r["gate"] == sjs.SHAPE_GATE and r["reason"] == sjs.TOO_BIG_REPLY, (r.get("gate"), r.get("reason"))


def test_CONTROL_a_bad_shape_that_was_not_cut_keeps_its_own_reason(conv, clean_env, model, lane, monkeypatch):
    monkeypatch.setenv("DOOR_ONE_LANE", "on")
    bad = _B(content=[_B(type="tool_use", id="tu_b", name=sjs.TOOL_NAME, input={"disposition": "script", "name": "Big"})],
             stop_reason="tool_use", usage=_B(input_tokens=900, output_tokens=100))
    model([bad, bad, bad])
    r = ask(conv, "write me a javascript indicator with every moving average", accepts=ACCEPTS_JS)
    assert r["ok"] is False and r["reason"] != sjs.TOO_BIG_REPLY
