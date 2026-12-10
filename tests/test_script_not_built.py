"""⭐⭐ (2026-11-29, hidden set H17) a partial script says what it left out, in UCT's words, from the tool's own list."""
from api.services import script_conversation as sc
from api.services import script_js_conversation as sj


def test_the_parts_not_built_are_written_into_the_reply():
    said = sc.with_not_built("Marks the breakout.", {"not_built": ["send a text message.", "  read your profile  "]})
    assert said == "Marks the breakout. Not included: send a text message; read your profile."   # (2026-12-09, audit D5)


def test_an_empty_or_missing_list_leaves_the_reply_exactly_as_written():
    for answer in ({"not_built": []}, {}, None, {"not_built": "x"}, {"not_built": [None, 3, "   "]}):
        assert sc.with_not_built("Marks the breakout.", answer) == "Marks the breakout."


def test_the_line_is_never_said_twice_and_the_list_is_capped():
    once = sc.with_not_built("A.", {"not_built": ["b"]})
    assert sc.with_not_built(once, {"not_built": ["b"]}) == once
    assert sc.not_built_of({"not_built": list("abcdefg")}) == list("abcd")


def test_both_lanes_require_the_model_to_answer_the_question():
    for tool in (sc.TOOL, sj.TOOL):
        assert "not_built" in tool["input_schema"]["required"]
        assert tool["input_schema"]["properties"]["not_built"]["type"] == "array"
