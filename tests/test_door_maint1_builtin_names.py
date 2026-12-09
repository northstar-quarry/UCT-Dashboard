"""2026-12-08 maint1 (7): a two-word Title-Case TradingView built-in name, with a length appended or not, reaches the
model; never the door's concept:ungrounded unknown-name refusal."""
import json
from pathlib import Path

import pytest

from api.services import definition_concierge as dc
from api.services import definition_conversation as conv

ROOT = Path(__file__).resolve().parent.parent
CHART = {"symbol": "SPY", "timeframe": "1D"}
NAMES = [n["name"] for n in json.loads((ROOT / "api/data/tradingview_builtin_names.json").read_text(encoding="utf-8"))["names"]]
TWO_WORD = [n for n in NAMES if len(n.split()) == 2]


def _unknown_named(message):
    got = conv.understand_turn(message, CHART)
    return [x.get("phrase") for x in (got.get("refusal") or {}).get("not_understood") or got.get("not_understood") or []
            if x.get("reason") == conv.UNKNOWN_NAME_REASON.format(name=x.get("phrase"))]


def test_a_builtin_name_with_its_length_appended_is_the_builtin():
    assert dc._tradingview_builtin("Net Volume 20") is True
    assert dc._tradingview_builtin("Volume Delta (14)") is True


def test_control_an_unpublished_name_with_a_number_is_not_a_builtin():
    assert dc._tradingview_builtin("Brannock Wave 20") is False


@pytest.mark.parametrize("tail", ["", " 20", " 14 length"])
def test_no_two_word_builtin_is_refused_as_an_unknown_name(tail):
    assert TWO_WORD
    refused = [n for n in TWO_WORD if _unknown_named(f"add {n}{tail}")]
    assert refused == []
