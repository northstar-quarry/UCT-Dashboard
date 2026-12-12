"""A chart that does not start at the listing and opens on an exact tie: ``ta.cross`` on the first bar to leave that tie
depends on the side held before the chart, so it is withheld there and nowhere else; from the listing it is answered.
The browser's half of the same two charts is ``ast/crossAnyFirstTie.test.js``."""
from api.services import ast_interpret as A

TREE = {"type": "call", "name": "crossAny", "args": [{"type": "series", "name": "close"}, {"type": "num", "value": 10}]}


def _mask(closes, listing):
    bars = [{"t": 1700006400 + i * 86400, "o": c, "h": c, "l": c, "c": c, "v": 1} for i, c in enumerate(closes)]
    opts = {"varOriginAbsolute": True, "barIndexAbsolute": True, "historyFromListing": listing, "tf": "D"}
    m = A.history_before_chart_mask(TREE, bars, None, None, None, opts)
    return None if m is None else [int(x) for x in m]


def test_the_first_bar_to_leave_an_opening_tie_is_not_known_off_the_listing():
    assert _mask([10, 10, 11, 9, 10, 11], False) == [1, 0, 1, 0, 0, 0]


def test_control_a_chart_that_opens_apart_withholds_only_its_first_bar():
    assert _mask([9, 10, 11, 9, 10, 11], False) == [1, 0, 0, 0, 0, 0]


def test_control_from_the_listing_nothing_is_withheld():
    assert not any(_mask([10, 10, 11, 9, 10, 11], True) or [])
