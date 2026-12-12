"""(2026-12-12, round 300: "sentences cut in half", 170 points) AN ITEM UCT SHORTENS ENDS WHERE A CLAUSE ENDS."""
from __future__ import annotations

import pytest

from api.services import script_conversation as sc

VOLUME = ("the volume at each price: each bar's whole volume is placed at its average of high, low and close, standing in for the "
          "volume actually traded at each price inside the bar")
WINDOW = ("the start of the window in progress, counted in weekdays to the scheduled report date, so a market holiday in between can "
          "shift it by a day or two")


@pytest.mark.parametrize("item, ends", [(VOLUME, "its average of high, low and close"), (WINDOW, "to the scheduled report date")])
def test_a_long_item_ends_at_a_whole_clause(item, ends):
    out = sc.not_built_of({"estimates": [item]}, "estimates")[0]
    assert len(out) <= sc.ITEM_MAX and out.endswith(ends) and item.startswith(out)


def test_an_item_with_no_clause_to_end_at_never_ends_on_a_word_that_points_on():
    item = "the count of every session whose volume was above the average of " + "the sessions before it " * 6
    out = sc.whole_item(item)
    assert len(out) <= sc.ITEM_MAX and out.split()[-1] not in {"the", "of", "a", "and", "before"} or out.endswith("before it")


def test_CONTROL_a_short_item_is_untouched():
    assert sc.not_built_of({"not_built": ["the broker orders."]}) == ["the broker orders"]
