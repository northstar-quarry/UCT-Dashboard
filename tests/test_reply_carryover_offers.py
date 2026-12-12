"""(2026-12-10, blind grade class-d57c5d-h) Three ways a reply spoke of what the member never saw or never got.

- drawing_set-018: turn 0 built nothing, and the follow-up said "the springs and the blue range boxes stay as they
  were". With no earlier build, a sentence (or clause) that carries something over is cut, in every lane.
- drawing_set-019: the follow-up asked "Want down days marked in red as well?" and UCT appended "the script sets no red
  colour". A question is an offer, never a claim, for every claim kind.
- drawing_set-020: the follow-up's patch changed only the trees, and STYLE read the patch alone: "the formula draws no
  dotted line" over a build whose lines ARE dotted. On an edit, STYLE also reads the definition already built."""
from __future__ import annotations

import pytest

from api.services import reply_claims as rc
from api.services import script_conversation as sc
from api.services import script_js_conversation as sjs
from tests.test_capability_registry import js_model  # noqa: F401 -- fixture by name
from tests.test_capability_registry import GOOD as JS_GOOD
from tests.test_door_r6_lane_a import RS_SCRIPT, RS_WORDS, pine_writes
from tests.test_p2_truth_server import (  # noqa: F401 -- fixtures by name
    call, conv, emits, empty_view, env, model, num, op,
)
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name

FOLLOW = ("Added the upthrust mark above any bar that pokes above the range top. The springs and the blue range boxes "
          "stay as they were, and the label only appears while a range is live. Everything else is unchanged. Want "
          "upthrusts limited to heavy volume?")


def test_THE_FINDING_with_no_earlier_build_a_carried_over_clause_is_cut():
    got = rc.cut_carryover(FOLLOW)
    assert "stay as they were" not in got and "unchanged" not in got
    assert "Added the upthrust mark" in got and "The label only appears while a range is live." in got
    assert got.endswith("Want upthrusts limited to heavy volume?")


def test_THE_FINDING_only_the_carried_over_clause_goes_never_the_description():
    said = ("Same measurement as before, renamed to say what it does: the line compares 10-bar and 1-bar returns. "
            "The change is the close less its prior close, which is the same quantity as before.")
    assert rc.cut_carryover(said) == ("Renamed to say what it does: the line compares 10-bar and 1-bar returns. "
                                      "The change is the close less its prior close.")
    assert rc.cut_carryover("The pane reads as before. A dot marks each cross.") == "A dot marks each cross."
    # CONTROL: the second-indicator hand-on speaks of the build being made, and data that is unchanged is not a claim
    for kept in ("The lower pane is a second indicator of its own; this one stays as it is.",
                 "An unchanged close keeps the red shade.", "It works unchanged on intraday charts."):
        assert rc.cut_carryover(kept) == kept


def test_CONTROL_a_reply_with_no_carry_over_is_untouched():
    said = "Added the upthrust mark. The label only appears while a range is live."
    assert rc.cut_carryover(said) == said


def test_THE_FINDING_a_question_is_never_a_claim():
    src = 'plotshape(up, color=color.green)\nlabel.new(bar_index, high, "x", color=color.green)\n'
    assert rc.unbacked_claims("Want down days marked in red as well?", src) == []
    assert "no red colour" in " ".join(c["why"] for c in rc.unbacked_claims("Down days are marked in red.", src))


def test_THE_FINDING_on_an_edit_style_reads_the_definition_already_built():
    patch = env(1, [{"op": "set_output_tree", "output": "l1", "tree": op("*", num(5), num(1))}],
                reply="All ten dotted grey lines now step every $5.")
    built = {"definition": {"plots": [{"key": "l1", "lineStyle": "dotted"}]}}
    assert rc.formula_claims(patch["reply"], patch, view=built) == []
    assert "draws no dotted line" in " ".join(c["why"] for c in rc.formula_claims(patch["reply"], patch))   # CONTROL


# ── at the door, every lane ────────────────────────────────────────────────────────────────────────────────────────




@pytest.fixture
def lane(monkeypatch):
    monkeypatch.setenv(sc.SCRIPT_ENABLED_ENV, "admin")


def test_at_the_door_the_pine_lane_cuts_carry_over_on_a_first_build(conv, clean_env, model, lane):
    model([pine_writes(RS_SCRIPT, reply="The RS line against SPY, in its own pane. Everything else is unchanged.")])
    r = conv.converse(RS_WORDS, user_id="u1", view=empty_view(0), chart={"sym": "NVDA", "tf": "D"},
                      admin=True, accepts=["note.by", "offer", "script"])
    assert r["ok"] is True, (r.get("gate"), r.get("reason"))
    assert "The RS line against SPY" in r["reply"] and "unchanged" not in r["reply"]


def test_at_the_door_the_js_lane_cuts_carry_over_on_a_first_build(js_model):
    js_model["answers"] += [{"disposition": "script", "name": "z", "source": JS_GOOD,
                             "reply": "Up bars are coloured teal and down bars red. The rest stays as it was.",
                             "not_built": []}]
    r = sjs.js_turn("colour up bars teal and down bars red", user_id="u1", chart={"sym": "NVDA", "tf": "D"},
                    cap_usd=3.0, calls=[], revision=0, contract_id="uct.authoring.patch/1")
    assert r["ok"] and "Up bars are coloured teal" in r["reply"] and "stays as it was" not in r["reply"], r.get("reply")


def test_at_the_door_the_formula_lane_cuts_carry_over_on_a_first_build(conv, clean_env, model):
    e = env(0, [{"op": "create", "name": "Close", "placement": "pane", "primary": "c",
                 "outputs": [{"key": "c", "label": "Close", "tree": {"type": "series", "name": "close"}}]}],
            reply="I plotted the close in its own pane. Everything else is unchanged.")
    model([emits(e)])
    r = conv.converse("plot the close in a pane", user_id="u1", view=empty_view(0), chart={"sym": "AAPL", "tf": "D"})
    assert r["ok"] is True and "unchanged" not in r["reply"] and "plotted the close" in r["reply"], r.get("reply")


# ── drawing_set-018: a shape refusal names its cause (the recorded refusal kept none; 5 of 5 reruns built) ─────────────

def test_THE_FINDING_a_shape_refusal_logs_the_problem_that_refused_it(conv, clean_env, model, lane, caplog):
    from tests.test_script_conversation import WRONG_VERSION, ask, writes
    model([writes(WRONG_VERSION), writes(WRONG_VERSION)])
    with caplog.at_level("WARNING", logger="api.services.script_conversation"):
        r = ask(conv)
    assert r["ok"] is False and r["gate"] == sc.SHAPE_GATE
    assert any("script:shape refused" in m and "//@version=5" in m for m in caplog.messages), caplog.messages
