"""AN EXPLAIN ON THE JAVASCRIPT LANE ANSWERS THE REPAINT QUESTION, HOWEVER IT COMES BACK (2026-12-06).

#4136 held the `answered` branch of `script_js_conversation.js_turn` to the repaint question. The JavaScript writer also
answers "explain it, does it repaint?" by handing the member's program back UNCHANGED with its explanation, and that
ships by the `unchanged` branch, which skipped the check: no repair, no door line. No paid calls.
"""
from __future__ import annotations

from api.services import script_conversation as sc
from api.services import script_js_conversation as sjs
from tests.test_ai_edit_script_indicators import RANGE_JS, lane  # noqa: F401 -- `lane` is a fixture by name
from tests.test_p2_truth_server import _B, conv, empty_view, model  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name

DAILY = {"sym": "SPY", "tf": "D"}
ACCEPTS_JS = ["note.by", "offer", "script", "js"]
WORKING = {"lane": "js", "source": RANGE_JS, "name": "Range %"}
SKIPS = "It plots each bar's high minus low as a percent of its close."
ANSWERS = SKIPS + " It does not repaint: a closed bar's value never changes."


def hands_back(reply):
    answer = {"disposition": "script", "name": "Range %", "source": RANGE_JS, "reply": reply, "not_built": []}
    return _B(content=[_B(type="tool_use", id="tu_j", name=sjs.TOOL_NAME, input=answer)], stop_reason="tool_use",
              usage=_B(input_tokens=900, output_tokens=400))


def ask(conv, words):
    return conv.converse(words, user_id="u1", view=empty_view(0), chart=DAILY, admin=True, accepts=ACCEPTS_JS,
                         script=WORKING)


def test_THE_CASE_an_unchanged_explain_that_skips_repaint_is_repaired(conv, clean_env, model, lane):
    client = model([hands_back(SKIPS), hands_back(ANSWERS)])
    r = ask(conv, "Explain what this does and whether it repaints.")
    assert r["ok"] is True and r["turn"] == "noop", (r.get("gate"), r.get("reason"))
    assert len(client.calls) == 2                                    # the repair was sent
    assert "[js:explain]" in str(client.calls[1]["messages"])
    assert "does not repaint" in r["reply"]


def test_THE_CASE_still_skipped_on_the_last_call_the_door_says_so(conv, clean_env, model, lane):
    model([hands_back(SKIPS), hands_back(SKIPS)])
    r = ask(conv, "Walk me through this script. Does it repaint?")
    assert r["ok"] is True and sc.REPAINT_UNANSWERED_LINE in r["reply"]


def test_CONTROL_no_repaint_question_no_repair(conv, clean_env, model, lane):
    client = model([hands_back(SKIPS)])
    r = ask(conv, "Explain what this does.")
    assert len(client.calls) == 1 and sc.REPAINT_UNANSWERED_LINE not in r["reply"]


def answers(reply):
    answer = {"disposition": "answer", "reply": reply, "not_built": []}
    return _B(content=[_B(type="tool_use", id="tu_a", name=sjs.TOOL_NAME, input=answer)], stop_reason="tool_use",
              usage=_B(input_tokens=900, output_tokens=400))


#: the shape the local door measured: a ~700-character explain whose LAST sentence answers the repaint question
LONG = ("It plots one number per bar: the bar's high minus its low, divided by its close, times 100, so a wide day reads "
        "high and a quiet day reads low. " * 4 + "It does not repaint: a closed bar's value is never revised.")


def test_THE_CASE_a_long_explain_keeps_its_repaint_sentence(conv, clean_env, model, lane):
    """The JS reply was fitted to Pine's 600 characters, which cut the last sentence: the repaint answer itself."""
    assert 600 < len(LONG) < sjs.REPLY_MAX_CHARS - len(sc.UNCHANGED_LINE)
    client = model([answers(LONG)])
    r = ask(conv, "Explain what this does and whether it repaints.")
    assert len(client.calls) == 1
    assert "does not repaint" in r["reply"] and sc.REPAINT_UNANSWERED_LINE not in r["reply"]
    assert r["envelope"]["reply"] == r["reply"]


def test_ucts_unchanged_line_is_not_said_after_a_reply_that_already_says_it():
    """(2026-12-16, capability K010) "I left the script unchanged. Nothing in the script changed." """
    from api.services import script_conversation as sc
    prior = {"source": "indicator({})"}
    kw = dict(contract="c", revision=1, extra={}, prior=prior)
    for said in ("It is already a setting. I left the script unchanged. Want more?", "The script is unchanged.",
                 "I didn't change the script: say which colour.", "Nothing changed, it already does that."):
        assert sc.unchanged_answer(said, **kw)["reply"] == said, said
    plain = sc.unchanged_answer("It is already a setting, at 5.", **kw)["reply"]
    assert sc.UNCHANGED_LINE in plain                                        # control: still said where the reply does not
    assert sc.unchanged_answer("", **kw)["reply"].startswith(sc.UNCHANGED_LINE)
