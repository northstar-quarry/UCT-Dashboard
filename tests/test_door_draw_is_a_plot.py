"""THE VERB "DRAW" IS A PLOT, NOT A SCRIPT (2026-12-04, capability matrix dev slice 1 A1546, local rig).

"can you draw nominal broad US dollar index" on SPY weekly made three calls, JavaScript -> Pine -> JavaScript, and the
formula lane was never asked; the member was told "a UCT formula can: add it as the formula FRED:DTWEXBGS". `draw` was
one of `_SCRIPT_WORDS`. Held: the verb is ordinary; a drawing OBJECT still asks for a script (CONTROL).
"""
from __future__ import annotations

import pytest

from api.services import script_conversation as sc


@pytest.mark.parametrize("message", ["can you draw nominal broad US dollar index", "draw the 50 SMA",
                                     "draws the RSI in its own pane", "drawing the 20 EMA on the price chart"])
def test_THE_CASE_the_verb_draw_takes_the_formula_lane_first(message):
    assert not sc.wants_script(message)


@pytest.mark.parametrize("message", ["draw a trend line through the last two pivots", "draw a box on the last 5 closes",
                                     "draw fibs from the 52 week low", "draw zones at the last 3 swing highs",
                                     "add drawings for each gap"])
def test_CONTROL_a_drawing_object_still_asks_for_a_script(message):
    assert sc.wants_script(message)
