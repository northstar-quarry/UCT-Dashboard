"""(2026-12-11, REPORT-1200 set A cluster 6) THE REPLY SAYS WHAT WAS LEFT OUT OR APPROXIMATED, in one plain line.

`reply_voice_disclose` adds "Not included / approximated: ..." when (1) a pasted script was opened as it came although the
member's words asked for a change (pine_edit-007/-008/-010/-011/-014), or (2) a picture turn's reply states numbers the
build uses as plain facts (picture-001, -004, -009). `reply_voice_truth.truthful` adds it at the door's last step.
"""
from __future__ import annotations

import pytest

from api.services import code_paste
from api.services import reply_voice_disclose as rd
from api.services import reply_voice_truth as rvt

PASTED = ("//@version=5\nindicator(\"Higher closes\", overlay=true)\ncount = 0\nfor i = 0 to 4\n    if close[i] > close[i + 1]"
          "\n        count += 1\nplotshape(count == 5, \"5 up\", shape.labelup, location.belowbar, color.green)\n")
ASK_007 = "Can you make the number of days a setting (default 5) and also mark 5 down closes in a row in red above the bar:\n" + PASTED


def test_THE_FINDING_a_paste_opened_as_it_came_says_the_asked_change_was_not_made():
    item = rd.pasted_unchanged(code_paste.PINE_PASTE_REPLY, ASK_007)
    assert item and item.startswith("the change you asked for (\"can you make the number of days a setting")
    assert item.endswith("this is your script exactly as you pasted it")


@pytest.mark.parametrize("message", ["Import this Pine script:\n" + PASTED, PASTED, "here is my script:\n" + PASTED,
                                     "Load this script and show it:\n" + PASTED])
def test_CONTROL_a_bare_paste_or_an_import_asked_for_no_change(message):
    assert rd.pasted_unchanged(code_paste.PINE_PASTE_REPLY, message) is None


def test_CONTROL_a_rewritten_script_is_not_a_paste_opened_as_it_came():
    assert rd.pasted_unchanged("I added a setting for the day count and a red mark above 5 down closes.", ASK_007) is None


FORMULA = {"ops": [{"op": "create", "name": "Swing levels", "placement": "price", "primary": "hi",
                    "outputs": [{"key": "hi", "label": "Swing high",
                                 "tree": {"type": "call", "name": "pivothigh",
                                          "args": [{"type": "series", "name": "high"}, {"type": "num", "value": 25},
                                                   {"type": "num", "value": 25}]}}]}]}
PIC_SAID = "Two stepped levels: a swing needs 25 bars on each side. Want an alert on a break?"


def test_THE_FINDING_numbers_read_from_a_picture_are_said_to_be_readings():
    item = rd.picture_numbers(PIC_SAID, "Recreate this indicator", "formula", FORMULA)
    assert item == ("the number 25 is read from your picture, or assumed where it does not show it: check against it "
                    "(each can be changed in Create Indicator, in this indicator's settings)")


@pytest.mark.parametrize("reply,message", [
    ("The 25-bar swing length was read from the picture's title.", "Recreate this indicator"),
    ("I assumed a 25-bar swing, since the picture does not show it.", "Recreate this indicator"),
    (PIC_SAID, "Recreate this with a 25 bar swing"),
    ("It keeps the 25 most recent levels on the chart.", "Recreate this indicator"),
])
def test_CONTROL_a_reading_already_said_the_member_s_own_number_or_a_drawing_cap(reply, message):
    assert rd.picture_numbers(reply, message, "formula", FORMULA) is None


def test_the_line_goes_before_the_closing_offer_and_is_never_said_twice():
    said = rd.with_disclosures(PIC_SAID, ["the number 25 is read from your picture"])
    assert said == ("Two stepped levels: a swing needs 25 bars on each side. Not included / approximated: the number 25 "
                    "is read from your picture. Want an alert on a break?")
    assert rd.with_disclosures(said, ["the number 25 is read from your picture"]) == said


def test_at_the_door_s_last_step_a_picture_turn_gets_its_line_and_a_word_turn_does_not():
    result = {"ok": True, "turn": "patch", "reply": PIC_SAID, "envelope": {**FORMULA, "reply": PIC_SAID}}
    out = rvt.truthful(result, "Recreate this indicator", view={"empty": True}, picture=True)
    assert "Not included / approximated: the number 25 is read from your picture" in out["reply"]
    assert out["envelope"]["reply"] == out["reply"]
    assert "read from your picture" not in rvt.truthful(result, "Recreate this indicator", view={"empty": True},
                                                       picture=False)["reply"]


def test_at_the_door_s_last_step_a_paste_opened_as_it_came_says_so():
    result = {"ok": True, "turn": "script", "reply": code_paste.PINE_PASTE_REPLY,
              "script": {"name": "Higher closes", "pine": PASTED}}
    out = rvt.truthful(result, ASK_007, view={"empty": True})
    assert "Not included / approximated: the change you asked for" in out["reply"]
