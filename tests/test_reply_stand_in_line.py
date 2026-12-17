"""⭐⭐ (2026-12-16, dev asks L028, L033 and J014) A STAND-IN IS NOT AN ESTIMATE, AND IS SAID ONCE."""
from api.services import script_conversation as sc

SWAP = "the percent of stocks above their 50-day average in UCT's own universe, standing in for the S&P 500-only percent"
MODEL = "delta from a pricing model"
PROFILE = ("the volume in each price bucket: each bar's volume spread over that bar's range, standing in for the actual "
           "volume traded at each price")


def test_THE_CASE_real_data_used_in_place_of_the_named_series_is_called_a_stand_in():
    said = sc.with_estimates("It draws a line. Want an alert?", {"estimates": [SWAP]})
    assert "Stand-in, not the exact series you named: " + SWAP + "." in said
    assert "Estimates, not read values" not in said


def test_a_modelled_number_is_still_called_an_estimate():
    assert "Estimates, not read values: delta from a pricing model." in sc.with_estimates("It draws.", {"estimates": [MODEL]})
    assert "Estimates, not read values: " in sc.with_estimates("It draws.", {"estimates": [PROFILE]})
    assert "Estimates, not read values: " in sc.with_estimates("It draws.", {"estimates": [SWAP, MODEL]})


def test_THE_CASE_a_swap_the_reply_already_states_is_not_said_again():
    reply = ("This draws the percent of stocks above their 50-day average in UCT's own universe, standing in for the "
             "S&P 500-only percent, which UCT does not hold. Want a 20-day version?")
    assert sc.with_estimates(reply, {"estimates": [SWAP]}) == reply


def test_a_swap_the_reply_does_not_state_is_still_said():
    reply = "This draws a blue breadth line in its own pane. Want a 20-day version?"
    assert "Stand-in, not the exact series you named" in sc.with_estimates(reply, {"estimates": [SWAP]})


def test_no_estimates_no_line():
    assert sc.with_estimates("It draws.", {"estimates": []}) == "It draws."
