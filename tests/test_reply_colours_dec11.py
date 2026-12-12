"""(2026-12-11, gallery grade: the FTD reply called a teal marker "lime") A colour the reply names is the colour drawn.

`reply_claims.colour_claims` places every colour the build writes in Lab space; a colour word the reply claims must
sit near one of its family's reference colours. Families stay generous where people are (green covers TradingView's
teal-green up colour and lime; blue covers light blues) but never swallow a clearly different colour (teal is not lime).
A mis-named word is rewritten to the family of the nearest build colour. `legend_claims`: a quoted legend name must be
an output. A formula's colours are the browser's palette unless styled, so formula words are not judged.
"""
from __future__ import annotations

import pytest

from api.services import reply_claims as rc
from api.services import reply_voice_truth as rvt

TEAL = "plotshape(ftd, \"FTD\", shape.triangleup, location.belowbar, color=#26a69a)\n"


def test_THE_FINDING_teal_called_lime_is_renamed_teal():
    said = "A lime triangle under the bar marks each follow-through day."
    claims = rc.colour_claims(said, TEAL)
    assert [(c["word"], c["near"]) for c in claims] == [("lime", "teal")]
    assert rc.colours_corrected(said, claims) == "A teal triangle under the bar marks each follow-through day."


@pytest.mark.parametrize("said,src", [
    ("A green triangle marks each day.", TEAL),                                   # TradingView's up colour is green
    ("A green line.", "plot(x, color=color.lime)"),                                # green covers lime
    ("A lime line.", "plot(x, color=#9ccc65)"),                                    # a light green is lime
    ("A blue line.", "plot(x, color=#29b6f6)"),                                    # a light blue is blue
    ("A red line.", "plot(x, color=color.red)"),
    ("Want the line in orange?", TEAL),                                            # an offer
    ("The blue line has been removed.", TEAL),                                     # taken back
    ("Grey-purple boxes mark the gaps.", TEAL),                                    # a compound word
])
def test_CONTROL_colours_people_call_by_that_name_stand(said, src):
    assert rc.colour_claims(said, src) == []


def test_CONTROL_a_fully_transparent_colour_is_not_a_colour_drawn():
    assert rc.build_colours("plot(x, color=#26a69a00)") == []


def test_CONTROL_a_formula_is_not_judged():
    built = {"ops": [{"op": "set_style", "output": "a", "color": "#26A69A"}]}
    assert rc.colour_claims("A lime line.", built) == []


def test_THE_FINDING_a_legend_name_no_output_carries_is_cut():
    said = "The count shows as \"Distribution days\" in the legend. The background is green."
    claims = rc.legend_claims(said, "pine", "plot(c, \"SPY close\")\nbgcolor(color.green)\n")
    assert len(claims) == 1
    assert rc.cut_claims(said, claims) == "The background is green."


def test_CONTROL_a_legend_name_an_output_carries_stands():
    said = "The count shows as \"Distribution days\" in the legend."
    assert rc.legend_claims(said, "pine", "plot(d, \"Distribution days\")") == []


def test_at_the_door_s_last_step_a_misnamed_colour_is_put_right():
    said = "A lime triangle under the bar marks each follow-through day. Want an alert?"
    out = rvt.truthful({"ok": True, "turn": "script", "reply": said, "script": {"pine": TEAL}}, "ftd",
                       view={"empty": False})
    assert out["reply"].startswith("A teal triangle under the bar marks each follow-through day.")


def test_at_the_door_s_last_step_a_legend_name_no_output_carries_is_cut():
    said = "The count shows as \"Distribution days\" in the legend. The background is green. Want an alert?"
    pine = "plot(c, \"SPY close\")\nbgcolor(color.green)\n"
    out = rvt.truthful({"ok": True, "turn": "script", "reply": said, "script": {"pine": pine}}, "ftd",
                       view={"empty": False})
    assert "Distribution days" not in out["reply"] and out["reply"].startswith("The background is green.")
