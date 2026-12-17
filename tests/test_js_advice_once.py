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
