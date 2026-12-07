"""(2026-12-06, stability round) One house reading per under-specified word, handed to every lane.
`api/services/house_conventions.py`; found by the 40 x 3 stability slice read by behaviour at fa31459."""
from api.services import definition_conversation as dconv
from api.services import house_conventions as hc

CASES = {
    "narrowest range in 7 days": "nr7",                                                         # F0056
    "price prediction line 10 bars ahead": "expected_range",                                    # E0037
    "predict tomorrow's close": "expected_range",                                               # E0034
    "colour the background orange when Cheese COT Commercials is above its 10-bar average": "release_average",  # A0832
    "label each change in latest daily analyst consensus rating with its new value": "label_changes",           # A0032
    "how strong is the trend": "question",                                                      # F0082
    "draw my stop from my open orders": "broker_level",                                         # E0071
    "colour the background purple when insider buying cluster is above its 20-bar average": "only_what_asked",  # A2262
    "add Fed Funds Target Range - Lower Limit": "only_what_asked",                              # A1364
}


def test_each_stability_word_gets_its_one_reading():
    for message, cid in CASES.items():
        assert cid in hc.ids_for(message), message


def test_a_plain_build_gets_none_and_a_question_with_a_build_word_is_a_build():
    assert hc.ids_for("plot a 20 EMA") == ["only_what_asked"]
    assert hc.ids_for("is the trend up") == ["question"]
    assert "question" not in hc.ids_for("how strong is the trend? show ADX")


def test_every_lane_is_handed_the_reading():
    msg = "narrowest range in 7 days"
    rule = hc.conventions_for(msg)[0]
    assert "THIS bar included" in rule
    assert dconv.data_turn_notes({"sym": "NVDA", "tf": "D"}, msg).get("house_conventions") == [rule]   # formula lane
    assert rule in dconv.script_definitions(msg, {"sym": "NVDA", "tf": "D"})                          # script lanes


def test_only_what_asked_is_handed_to_every_lane():
    msg = "add Fed Funds Target Range - Lower Limit"
    rule = hc.conventions_for(msg)[0]
    assert "DRAW ONLY WHAT WAS ASKED" in rule and "never built unasked" in rule
    assert rule in dconv.script_definitions(msg, {"sym": "NVDA", "tf": "D"})
