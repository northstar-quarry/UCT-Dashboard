"""(2026-12-12, set A: 13 first replies written as a change of a version the member never saw) a first build's repair
round tells the writer nobody saw the draft (`script_conversation.first_draft_noted`)."""
from __future__ import annotations

import pytest

from api.services import script_conversation as sc
from tests.test_ai_edit_script_indicators import ACCEPTS_JS, CHART, RANGE_JS, writes_js  # noqa: F401
from tests.test_p2_truth_server import conv, empty_view, model  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name
from tests.test_script_conversation import ACCEPTS, GOOD, TABLE_REQUEST, lane, writes  # noqa: F401 -- `lane` is a fixture

BAD_RESULT = {"type": "tool_result", "tool_use_id": "t", "is_error": True, "content": "[x] fix it"}
NOTE = {"type": "text", "text": sc.FIRST_DRAFT_NOTE}


def _msgs(first="Build it", last=BAD_RESULT):
    return [{"role": "user", "content": first}, {"role": "assistant", "content": [{"type": "tool_use", "id": "t"}]},
            {"role": "user", "content": [last]}]


def test_THE_FINDING_a_first_builds_repair_round_says_nobody_saw_the_draft():
    given = _msgs()
    got = sc.first_draft_noted(given)
    assert got[-1]["content"] == [BAD_RESULT, NOTE]             # the repair note itself is untouched
    assert given[-1]["content"] == [BAD_RESULT] and got[:-1] == given[:-1]
    picture = _msgs(first=[{"type": "image"}, {"type": "text", "text": "recreate this"}])
    assert sc.first_draft_noted(picture)[-1]["content"][-1] == NOTE


def test_a_second_repair_begins_with_the_first_exactly_as_it_was_sent():
    once = _msgs()
    twice = once + [{"role": "assistant", "content": [{"type": "tool_use", "id": "t2"}]},
                    {"role": "user", "content": [{**BAD_RESULT, "tool_use_id": "t2"}]}]
    assert sc.first_draft_noted(twice) == sc.first_draft_noted(once) + twice[len(once):]


@pytest.mark.parametrize("messages", [
    _msgs(first="<current_script>plot(close)</current_script> make it red"),        # an edit: the member has a version
    _msgs(last={"type": "tool_result", "tool_use_id": "t", "content": "ok"}),       # no repair
    [{"role": "user", "content": "Build it"}], [], None, [{"role": "user"}, {}],
])
def test_CONTROL_an_edit_a_first_call_and_anything_odd_are_as_they_came(messages):
    assert sc.first_draft_noted(messages) == messages


@pytest.mark.parametrize("lane_", ["pine", "js"])
def test_at_the_door_each_script_lane_says_it_on_the_repair_call_only(conv, clean_env, model, lane, lane_):
    if lane_ == "pine":
        answers, accepts, words = [writes("//@version=5\nplot(close)"), writes(GOOD)], ACCEPTS, TABLE_REQUEST
    else:
        # (2026-12-12) a forgotten data read is now listed, not refused (#5081): a program that never calls indicator() is
        no_call = "const x = 1"
        answers, accepts = [writes_js(no_call), writes_js(RANGE_JS)], ACCEPTS_JS
        words = "label every new range high as a JavaScript indicator"
    client = model(answers + answers[1:] * 2)
    r = conv.converse(words, user_id="u1", view=empty_view(0), chart=CHART, admin=True, accepts=accepts)
    assert r["ok"] is True and len(client.calls) >= 2, r
    assert sc.FIRST_DRAFT_NOTE not in str(client.calls[0]["messages"])
    assert client.calls[1]["messages"][-1]["content"][-1] == NOTE
