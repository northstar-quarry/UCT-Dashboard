"""TWO RULINGS FOR A STABLE ANSWER (2026-12-05, capability matrix stability slice: 40 dev items run three times).

1. A GAP IS UCT'S OPENING GAP. "show the gap low as support" was a gap over the prior close in one run, over the prior
   high in another (F0025). A gap the member does not define is the open against the prior session's close (`gap_pct`,
   the 'gapping up' concept); every lane is told so.
2. A US COUNT NOT SERVED IS NYSE + NASDAQ. "Advancing Issues over US and its 50-bar average" was declined once and built
   as the NYSE + Nasdaq sum twice (A2634). A COUNT is stood in by that sum, named as it; a percent or ratio never is.
No paid calls.
"""
from __future__ import annotations

import pytest

from api.services import definition_conversation as dc
from api.services import script_conversation as sc
from api.services import script_js_conversation as sjs
from tests.test_door_unserved_named_said import SPY, unserved  # noqa: F401 -- fixture by name
from tests.test_p2_truth_server import conv, emits, env, empty_view, model  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name

GAP_ASK = "show the gap low as support"


def test_THE_RULING_a_gap_is_the_opening_gap_over_the_prior_close():
    assert dc.gap_notes(GAP_ASK) == {"gap_definition": dc.GAP_RULE}
    assert "prior session's close" in dc.GAP_RULE and "gap_pct" in dc.GAP_RULE
    for other in ("plot the 50 SMA", "show the spread between two funds", "", None):
        assert dc.gap_notes(other) == {}, other


def test_THE_CASE_the_formula_turn_is_told_the_gap_ruling(conv, clean_env, model):
    client = model([emits(env(0, [], disposition="answer", reply="Which gap?"))])
    conv.converse(GAP_ASK, user_id="u1", view=empty_view(0), chart=SPY, admin=True)
    sent = str(client.calls[0]["messages"])
    assert "gap_definition" in sent and "a gap up opens above the prior close, a gap down below it" in sent


@pytest.mark.parametrize("lane", ["js", "pine"])
def test_THE_CASE_a_script_lane_is_told_the_gap_ruling(lane):
    text = sjs._request_text(GAP_ASK, SPY) if lane == "js" else sc._request_text(GAP_ASK, SPY)
    assert dc.GAP_RULE in text
    other = sjs._request_text("plot the 50 SMA", SPY) if lane == "js" else sc._request_text("plot the 50 SMA", SPY)
    assert dc.GAP_RULE not in other


def test_THE_RULING_a_us_count_not_served_is_the_nyse_plus_nasdaq_sum():
    assert dc.US_COUNT_STAND_IN_RULE in dc.UNSERVED_NAMED_RULE
    assert "NYSE + Nasdaq" in dc.US_COUNT_STAND_IN_RULE and "never summed" in dc.US_COUNT_STAND_IN_RULE


# ── (2026-12-05, sealed half: 5 wrong values, 1 wrong label) the JavaScript lane's contract on changes and units ──────
def test_THE_CONTRACT_the_first_value_is_never_a_change_and_a_label_carries_its_unit():
    text = sjs.system_blocks()[0]["text"] if isinstance(sjs.system_blocks()[0], dict) else str(sjs.system_blocks())
    whole = str(sjs.system_blocks())
    assert "A CHANGE IS BETWEEN TWO KNOWN VALUES" in whole and "never marked or labelled as a change" in whole
    assert "so $1.5T never reads as 1.5K" in whole
    assert text
