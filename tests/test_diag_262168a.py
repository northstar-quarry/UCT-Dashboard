"""Grader diagnostics 262168a (2026-12-07): wrong refusal, class D, the budget and the stacked second call.

Wrong refusal: the formula lane declined an opening-range ask because the opening range spends the FORMULA engine's
whole lookback budget; that is a formula limit, so the turn goes to the script lanes, which have no such budget.
Each rail below carries its own mutant in `ci/mutants/door-diag-262168a.json`.
"""
from __future__ import annotations

import httpx
import pytest

from api.services import definition_conversation as dc
from api.services import script_js_conversation as sjs
from tests.test_door_sweep_final2_classes_dec3 import provider, timed_out  # noqa: F401 -- fixture by name
from tests.test_p2_truth_server import conv, emits, env, empty_view  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name
from tests.test_script_conversation import lane  # noqa: F401 -- fixture by name


@pytest.fixture(autouse=True)
def _formula_first_routing(monkeypatch):
    """(2026-12-12) these pin the formula-first routing, kept as the rollback (`DOOR_ONE_LANE=off`); the default one
    JavaScript lane is pinned in `tests/test_door_one_js_lane.py`."""
    monkeypatch.setenv("DOOR_ONE_LANE", "off")


# ── wrong refusal: the formula engine's lookback budget ──────────────────────────────────────────────────────────
BUDGET = ["An opening range reaches back one whole session, which spends the entire lookback budget, so nothing can be "
          "wrapped around it to keep only the first break.",
          "The opening range uses up the whole lookback budget, so it cannot be combined with a once-a-day filter."]


@pytest.mark.parametrize("sentence", BUDGET)
def test_R_a_formula_lookback_budget_refusal_is_a_lane_limit(sentence):
    result = {"ok": True, "turn": "noop", "disposition": "unsupported", "reply": sentence}
    assert dc.ok_with_lane_limit(result)
    assert sentence not in dc.without_lane_limit(result)["reply"]


@pytest.mark.parametrize("reply", ["The lookback is 20 bars.", "I set a 50-bar lookback so it cannot repaint.",
                                   "It uses the whole lookback window of 50 bars."])
def test_R_CONTROL_a_lookback_mentioned_is_not_a_limit(reply):
    assert not dc.ok_with_lane_limit({"ok": True, "turn": "patch", "disposition": "change", "reply": reply})


def test_R_the_budget_refusal_goes_to_the_script_lane(conv, clean_env, provider, lane):
    client = provider([emits(env(0, [], disposition="answer", reply=BUDGET[0])),
                       timed_out(httpx.ReadTimeout("read"))])
    conv.converse("15 min opening range breakout, mark only the first break each day", user_id="u1",
                  view=empty_view(0), chart={"sym": "MSFT", "tf": "5m"}, admin=True,
                  accepts=["note.by", "offer", "script", "js"])
    names = [c["tools"][0]["name"] for c in client.calls]
    assert names == [dc.TOOL_NAME, sjs.TOOL_NAME], names
