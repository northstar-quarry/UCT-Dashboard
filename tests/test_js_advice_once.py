"""(2026-12-15, failure map class 7 REPLY_NOISE) the look offer ('A choice for you') is made once, never on every follow-up."""
from __future__ import annotations

from api.services import script_js_conversation as sjs


# ⭐ (2026-12-15, failure map class 7) the look offer is made once, never repeated on every follow-up
def test_the_look_offer_is_not_repeated_on_a_follow_up():
    offer = "A choice for you: its axis can read in K / M / B."
    said = f"An orange line marks the floor. {offer}"
    earlier = [{"role": "member", "text": "plot OBV"}, {"role": "assistant", "text": f"OBV in a pane. {offer}"}]
    assert sjs.without_repeated_advice(said, offer, earlier) == "An orange line marks the floor."
    assert sjs.without_repeated_advice(said, offer, earlier[:1]) == said          # CONTROL: never said before
    assert sjs.without_repeated_advice(said, None, earlier) == said              # CONTROL: no offer this turn


def test_a_pane_the_reply_already_offers_is_not_offered_again():
    # (2026-12-30, canary multi_part-008: "repeats the same own-pane offer twice")
    offer = "A choice for you: Slope (up to 0.8) shares a pane with MACD (up to 10.4), so it looks almost flat there; it can have a pane of its own if you ask."
    for own in ("If the slope looks flat, I can move it to its own pane.", "Would you like it moved to its own pane?",
                "Want the slope in a separate pane?"):
        assert sjs.without_repeated_advice(f"MACD and its slope. {own} {offer}", offer, []) == f"MACD and its slope. {own}"
    # CONTROL: a pane it only describes is no offer, and another kind of offer stays
    for kept in ("The MACD sits in its own pane.", "The colours can be changed."):
        assert sjs.without_repeated_advice(f"{kept} {offer}", offer, []) == f"{kept} {offer}"
    other = "A choice for you: the marks are crowded; a longer length draws fewer."
    assert sjs.without_repeated_advice(f"I can move it to its own pane. {other}", other, []).endswith(other)
