"""(2026-12-10, 600-idea eval set A, pine_edit-015) A PASTE THAT COMES WITH AN INSTRUCTION IS AN EDIT OF THE PASTED CODE.

"This never fires. Why? Fix it:" + a Pine script was answered LOCALLY in 0.2 s with no model call ("This is your Pine
script, opened as you pasted it") and the fix was ignored. Now a Pine paste whose member's own words carry an instruction
goes to the Pine lane as an EDIT of the pasted source (the source is the working script, the words the request); only a
bare paste (no words, or words that only present it: "here is my script:") opens as written. The Deepvue paste's own
words reach the translator as the member's request beside the code (the code stays DATA)."""
from __future__ import annotations

import pytest

from api.services import code_paste
from api.services import script_conversation as sc
from api.services import script_js_conversation as sjs
from tests.test_capability_registry import GOOD as JS_GOOD
from tests.test_capability_registry import js_model  # noqa: F401 -- fixture by name
from tests.test_code_paste_door import PINE, deepvue_paste
from tests.test_p2_truth_server import conv, empty_view, model  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name
from tests.test_script_conversation import ask, lane, writes  # noqa: F401 -- fixtures by name

FIXED = PINE.replace("plot(slow)", "plot(slow)\nplotshape(ta.crossover(fast, slow), \"Cross\", shape.triangleup)")


@pytest.mark.parametrize("words,said", [
    ("This never fires. Why? Fix it:\n", True), ("Add a crossover marker to this\n", True),
    ("change the 21 to 50: ", True), ("", False), ("Here is my script:\n", False), ("my pine script\n", False),
    ("Here's the TradingView indicator below.\n", False), ("here is my squeeze script\n", False),
    ("Convert this Deepvue indicator so it works on this chart:\n", False),
])
def test_THE_RULE_an_instruction_is_any_word_that_does_more_than_present_the_paste(words, said):
    assert code_paste.instructed(words + PINE) is said


def test_THE_FINDING_a_pine_paste_with_an_instruction_is_an_edit_of_the_pasted_script(conv, clean_env, model, lane):
    client = model([writes(FIXED, name="My Two EMAs", reply="It now marks each crossover with a triangle.")])
    r = ask(conv, "This never fires. Why? Fix it:\n" + PINE)
    # (2026-12-22) "Why?" with a reply that names no cause may add ONE reply-only call (`script_reply.why_reply`)
    assert len([k for k in client.calls if "tools" in k]) == 1, "a paste with an instruction is never answered locally"
    sent = str(client.calls[0]["messages"])
    assert "This never fires. Why? Fix it:" in sent and "ta.ema(close, 21)" in sent
    assert r["ok"] is True and r["script"]["pine"] == FIXED and code_paste.PINE_PASTE_REPLY not in r["reply"]


@pytest.mark.parametrize("words", ["", "Here is my script:\n"])
def test_CONTROL_a_bare_paste_still_opens_as_written_with_no_model_call(conv, clean_env, model, lane, words):
    client = model([])
    r = ask(conv, words + PINE)
    assert client.calls == [] and r["ok"] is True and r["reply"] == code_paste.PINE_PASTE_REPLY
    assert r["script"]["pine"] == PINE


def test_THE_FINDING_a_deepvue_pastes_own_words_are_the_members_request_beside_the_code(conv, clean_env, model, lane):
    paste = deepvue_paste(900).replace("Convert this Deepvue indicator so it works on this chart:",
                                       "Convert this and add a 50 bar average line:")
    client = model([writes(reply="The 10 bar high and a 50 bar average.")])
    ask(conv, paste)
    sent = client.calls[0]["messages"][0]["content"]
    request = sent.split("<member_request>", 1)[1].split("</member_request>", 1)[0]
    assert "add a 50 bar average line" in request and "globalThis" not in request
    assert "<uct_import_source>" in sent and code_paste.IMPORT_TASK in sent


def test_THE_FINDING_a_pine_conversions_own_words_reach_the_js_lane_as_the_request(js_model):
    """(pine_edit-006) "Convert this ... and add a fill between the bands:" sent the JavaScript lane the script alone."""
    js_model["answers"] += [{"disposition": "script", "name": "z", "source": JS_GOOD, "reply": "Rebuilt.", "not_built": []}]
    sjs.js_turn("Convert this to a native indicator and add a fill between the bands:\n" + PINE, user_id="u1",
                chart={"sym": "NVDA", "tf": "D"}, cap_usd=3.0, calls=[], revision=0,
                contract_id="uct.authoring.patch/1")
    sent = str(js_model["messages"][0])
    request = sent.split("<member_request>", 1)[1].split("</member_request>", 1)[0]
    assert "add a fill between the bands" in request and "ta.ema" not in request
    # CONTROL: a bare conversion ask carries no request block
    js_model["answers"] += [{"disposition": "script", "name": "z", "source": JS_GOOD, "reply": "Rebuilt.", "not_built": []}]
    sjs.js_turn("Convert this TradingView script: " + PINE, user_id="u1", chart={"sym": "NVDA", "tf": "D"}, cap_usd=3.0,
                calls=[], revision=0, contract_id="uct.authoring.patch/1")
    assert "<member_request>" not in str(js_model["messages"][-1])


def test_THE_FINDING_a_conversion_to_a_pine_version_is_a_pine_edit_not_a_native_rebuild():
    """(pine_edit-006) "Convert this old v4 script to v6 and add a fill between the bands" asks for Pine back."""
    v4 = "Convert this old v4 script to v6 and add a fill between the bands:\n" + PINE.replace("@version=5", "@version=4")
    assert code_paste.instructed(v4) and not code_paste.asks_to_convert(v4)
    assert code_paste.asks_to_convert("Convert this TradingView script: " + PINE)               # CONTROL
