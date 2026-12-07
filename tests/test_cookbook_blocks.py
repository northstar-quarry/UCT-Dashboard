"""(2026-12-07) THE COOKBOOK: every block is whole in every lane, names only functions that exist, and reaches a
request only when the request's own words name it (`api/services/cookbook.py`)."""
from __future__ import annotations

import json
import re
from pathlib import Path

import pytest

from api.services import call_expansions as ce
from api.services import cookbook

ROOT = Path(__file__).resolve().parents[1]
CLOSED = json.loads((ROOT / "app/src/components/chart/engine/ast/closedTable.json").read_text(encoding="utf-8"))
RECIPES = json.loads((ROOT / "app/src/components/chart/supportLoop/assistantRecipes/index.json").read_text(encoding="utf-8"))
REQUIRED = {"formula", "formula_why"}
WANTED_IDS = {"divergence", "session_range", "anchored_vwap", "pivots_swings", "atr_bands_stops", "relative_strength",
              "volume_profile_slice", "mtf_read", "state_machine", "last_n_events", "gap_detection", "cross_confirmed"}


def test_every_asked_for_block_is_in_the_cookbook_and_whole():
    got = {b["id"]: b for b in cookbook.blocks()}
    assert set(got) == WANTED_IDS
    for b in got.values():
        for key in ("title", "asks", "structure", "params", "contract", "js"):
            assert b.get(key), (b["id"], key)
        assert b.get("formula") or b.get("formula_why"), b["id"]
        assert b.get("pine_recipe") or b.get("pine"), b["id"]
        assert len(b["contract"]) < 400, b["id"]        # a SHORT contract: it rides on every turn that names it
        for spec in b["params"].values():
            assert spec.get("type"), b["id"]


def test_a_pine_recipe_a_block_points_at_is_a_checked_recipe():
    ids = {r["id"] for r in RECIPES["recipes"]}
    for b in cookbook.blocks():
        if b.get("pine_recipe"):
            assert b["pine_recipe"] in ids, b["id"]


_CALL = re.compile(r"\b([A-Za-z_][A-Za-z0-9_]*)\s*\(")
_NODES = {"sym", "tf", "tf_live", "na"}


def test_a_formula_form_names_only_functions_the_door_can_write():
    known = set(CLOSED["functions"]) | set(ce.CALL_EXPANSIONS) | _NODES
    for b in cookbook.blocks():
        for name in _CALL.findall(b.get("formula") or ""):
            assert name in known, (b["id"], name)


@pytest.mark.parametrize("ask, want", [
    ("show RSI bullish divergence on wicks", "divergence"),
    ("a chandelier exit with an atr trailing stop", "atr_bands_stops"),
    ("RS line vs SPY", "relative_strength"),
    ("mark every gap up", "gap_detection"),
    ("signal when price closes above the 50 for two closes above", "cross_confirmed"),
    ("the 30 minute opening range", "session_range"),
    ("anchored vwap from the earnings day", "anchored_vwap"),
    ("label swing highs and swing lows", "pivots_swings"),
    ("volume profile of the last 200 bars with the point of control", "volume_profile_slice"),
    ("the weekly 10 ema on my daily chart", "mtf_read"),
    ("keep only the last 5 signals", "last_n_events"),
    ("a three stage setup then trigger", "state_machine"),
])
def test_a_request_is_handed_the_block_its_words_name(ask, want):
    assert want in [b["id"] for b in cookbook.blocks_for(ask)]


def test_a_request_that_names_no_block_is_handed_none_and_the_cap_holds():
    assert cookbook.blocks_for("plot the 21 ema") == []
    assert cookbook.blocks_for("an orbital cycle in Lagos") == []     # "orb", "gaps" inside words never match
    assert cookbook.facts("plot the 21 ema", "js") == ""
    assert len(cookbook.blocks_for("divergence gap up vwap from the low, chandelier, rs line, opening range")) \
        == cookbook.BLOCKS_MAX


def test_the_longest_phrase_wins():
    """'hidden divergence' (the divergence block) outranks a shorter phrase of another block in the same words."""
    assert cookbook.blocks_for("hidden divergence on a gap up")[0]["id"] == "divergence"


def test_each_lane_is_given_the_block_in_its_own_terms():
    found = cookbook.blocks_for("chandelier stop")
    f, p, j = (cookbook.text(found, lane) for lane in ("formula", "pine", "js"))
    assert "chandelierLong(22, 3)" in f and "bar.ta.atr" not in f
    assert "ta.highest(high, length)" in p and "chandelierLong" not in p
    assert "bar.ta.atr(bar.input.length)" in j and "ta.highest(high" not in j
    vp = cookbook.text(cookbook.blocks_for("volume profile"), "formula")
    assert "no chart formula holds this" in vp
    assert "checked recipe: volume-profile" in cookbook.text(cookbook.blocks_for("volume profile"), "pine")
    with pytest.raises(ValueError):
        cookbook.text(found, "python")


def test_every_lane_carries_the_blocks_in_the_request_never_the_cached_system_block():
    from api.services import definition_conversation as dconv
    with_block = dconv.user_turn("RS line vs SPY", {}, {}, {}, [])
    without = dconv.user_turn("plot the 21 ema", {}, {}, {}, [])
    assert "uct_cookbook" in with_block and "rsReturn" in with_block
    assert "uct_cookbook" not in without
    assert "COOKBOOK BLOCKS" not in dconv.system_prompt()
    src = (ROOT / "api/services/script_conversation.py").read_text(encoding="utf-8")
    assert 'cookbook.facts(message, "pine")' in src
    src = (ROOT / "api/services/script_js_conversation.py").read_text(encoding="utf-8")
    assert 'cookbook.facts(message, "js")' in src
