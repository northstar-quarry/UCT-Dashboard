"""Grader diagnostics Set H 4f75960 (2026-12-07): five door defects. Mutants: `ci/mutants/door-diag-seth-4f75960.json`.

1. The plainest value read ("add" + two recency/period qualifiers + a built-in's name, nothing after) was refused as the
   bare built-in name.
"""
from __future__ import annotations

import pytest

from api.services import definition_conversation as dc

DAILY = {"sym": "AAPL", "tf": "D"}


# ── 1. the plainest value read ────────────────────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize("words", ["add the latest daily rs rating", "plot today's daily RS Rating",
                                   "show the current weekly rs rating line"])
def test_1_two_qualifiers_and_the_name_is_a_value_read(words):
    got = dc.understand_turn(words, DAILY)
    assert got.get("refusal") is None, got.get("refusal")
    assert [e["id"] for e in got["built_in_reads"]] == ["rs_rating"]


@pytest.mark.parametrize("words", ["add the uct rs rating", "add the daily rs rating",
                                   "add the latest daily rs rating and color it red"])
def test_1_CONTROL_the_built_in_itself_is_still_offered(words):
    got = dc.understand_turn(words, DAILY)
    assert (got.get("refusal") or {}).get("gate") == dc.NAMED_BUILT_IN_GATE, words


# ── 4. "the average" on a carried script is its edit ─────────────────────────────────────────────────────────────
from tests.test_ai_edit_script_indicators import CARRIED, CHART  # noqa: E402


@pytest.mark.parametrize("words", ["make the average slower", "make the mean faster", "make the MA 50 bars"])
def test_4_the_average_of_a_carried_script_is_its_edit(words):
    assert dc.carried_intent(words, CARRIED, CHART) == dc.CARRIED_EDIT


def test_4_CONTROL_a_new_indicator_is_still_new():
    assert dc.carried_intent("build an atr band", CARRIED, CHART) == dc.CARRIED_NEW


# ── 5. an own-pane add on a JavaScript script is a companion, never the new working script ──────────────────────
def test_5_the_own_pane_indicator_is_marked_companion():
    import inspect
    src = inspect.getsource(dc._with_script_lane)
    at = src.index('trace["carried"]["another_pane"] = True')
    assert "as_companion({**written," in src[at:at + 900]
    marked = dc.as_companion({"ok": True, "script": {"source": "x", "name": "Volume"}})
    assert marked["script"]["companion"] is True
