"""A RENAME TO A TITLE-CASE NAME WITH "On" IN IT IS A RENAME (2026-12-04, capability matrix Set H, HD001).

"rename it to My On Balance Volume" was cut to the name "My" (the naming stop read "On" as the connective "on"), and
"On Balance Volume" went to the planner as a request for that library indicator: the model, handed its checked formula,
answered "This indicator is already On Balance Volume ... Nothing was changed." No paid calls.
"""
from __future__ import annotations

from api.services import conversation_preflight as p
from api.services import definition_conversation as conv


def test_THE_CASE_the_whole_title_case_name_is_the_name():
    assert p.naming_split("rename it to My On Balance Volume") == (["My On Balance Volume"], "")
    u = conv.understand_turn("rename it to My On Balance Volume", {"sym": "SPY", "tf": "D"}, None)
    assert u["refusal"] is None and u.get("member_names") == ["My On Balance Volume"]
    assert not u.get("terms"), u.get("terms")


def test_CONTROL_a_lowercase_connective_still_ends_the_name():
    assert p.naming_split("call it Swing Line and colour it red") == (["Swing Line"], "colour it red")
    assert p.naming_split("call it fast line on the daily chart") == (["fast line"], "on the daily chart")
