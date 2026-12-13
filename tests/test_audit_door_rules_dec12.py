"""Two door rules from round 300's audit (set A, 2026-12-12).

1. pine_edit-006: "convert this v4 script to v6" was answered in v5, with "UCT's charts run v5" (they run v6 too). The same check
   kept a pasted v6 script from being taken as written.
2. alerts-022: "up 20% from my buy point" was answered with a question whose first choice was the build the member wanted.
"""
from __future__ import annotations

import pytest

from api.services import definition_conversation as dc, pine_authoring as pa, script_conversation as sc

V4 = '//@version=4\nstudy("Simple Bands", overlay=true)\nplot(sma(close, 20))\n'
V5 = '//@version=5\nindicator("Five", overlay=true)\nplot(close, "Close")\n'
V6 = '//@version=6\nindicator("Six", overlay=true)\nplot(close, "Close")\n'


@pytest.mark.parametrize("words, source, version", [
    ("Convert this old v4 script to v6 and add a fill between the bands", None, "6"), ("write it in Pine Script version 6", None, "6"),
    ("make the line red", V6, "6"), ("make the line red", V5, "5"), ("convert my v6 script to v5", V6, "5"), ("a 20 day average", None, "5"),
    ("the top 6 sectors by 1.6 times volume", None, "5")])
def test_the_version_is_the_members(words, source, version):
    assert pa.wanted_version(words, source) == version


def test_a_pasted_script_s_own_version_line_is_not_a_wish():
    assert sc.version_for("Convert this old v4 script to v6:\n" + V4) == "6"
    assert sc.version_for("Clean this up and add a fill:\n" + V4) == "5"
    assert sc.version_for(V6) == "6"


def test_a_pasted_v6_script_is_taken_as_written():
    got = sc.pasted_pine_turn(V6, revision=0, contract="c")
    assert got["script"]["pine"].strip() == V6.strip() and got["cost_usd"] == 0.0
    assert sc.pasted_pine_turn(V4, revision=0, contract="c") is None             # CONTROL: an older one is still converted


def test_a_change_to_a_v6_script_is_told_to_stay_v6():
    carried, refusal = dc.carried_script({"lane": "pine", "source": V6, "name": "Six"})
    assert refusal is None and "problem" not in carried
    told = sc._messages("make the line red", {"sym": "AAPL", "tf": "D"}, None, prior=carried)[0]["content"]
    assert "Keep it `//@version=6`." in told and pa.V6_TASK in told
    five = sc._messages("make the line red", {"sym": "AAPL", "tf": "D"}, None, prior={**carried, "source": V5})[0]["content"]
    assert "Keep it `//@version=5`" in five and pa.V6_TASK not in five


def test_the_answer_is_held_to_the_version_asked_for():
    assert pa.script_problem(V6, versions=("6",)) is None
    assert pa.script_problem(V5, versions=("6",)) == "the first line must be `//@version=6`"
    assert pa.script_problem(V6) == "the first line must be `//@version=5`"


CHART = {"sym": "AAPL", "tf": "D"}


@pytest.mark.parametrize("ask", ["Alert when the stock is up 20% from my buy point so I remember the 8-week rule",
                                 "draw a line at my entry and one 8% below it"])
def test_an_entry_price_nobody_gave_is_a_setting_not_a_question(ask):
    understood = dc.understand_turn(ask, CHART)
    assert dc.door_question(understood, None) == "entry_price"                    # still the gap it reads
    message, after, used = dc.standard_defaults(ask, understood, None, CHART)
    assert ("entry_price", "Make it a setting I type in") in used and dc.door_question(after, None) is None
    said = " ".join(n["text"] for n in dc.standard_notes(used))
    assert "UCT doesn't know your entry price, so it is a setting. Type yours in the settings." in said


def test_control_a_price_the_member_gave_is_theirs():
    ask = "draw a line at my entry of 182.5"
    assert dc.standard_defaults(ask, dc.understand_turn(ask, CHART), None, CHART)[2] == []
