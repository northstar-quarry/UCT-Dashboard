"""What an option trade is called: the server's rule against the screens', by one list of examples.

The other reader is app/src/pages/journal-2-0/lib/optionNames.test.js. Until 2026-12-28 the server had two copies of its own and
they had drifted from the screens: "Call Debit Spread" on a card, "Call debit spread" in the trade log beside it."""
import json
from pathlib import Path

import pytest

from api.services.journal_two import options
from api.services.journal_two.option_names import SINGLE_LEG, STRATEGY_LABELS, option_face
from api.services.journal_two.widget_engine import sources

NAMES = json.loads((Path(__file__).resolve().parents[1] / "app/src/pages/journal-2-0/lib/__fixtures__/optionNames.json").read_text(encoding="utf-8"))


@pytest.mark.parametrize("example", NAMES["trades"], ids=lambda x: x["face"]["symbol"])
def test_an_option_trade_has_the_name_the_screens_give_it(example):
    got, face = option_face(example["trade"]), example["face"]
    assert (got["symbol"], got["side"], got["contracts"]) == (face["symbol"], face["side"], face["contracts"])
    for price in ("entryPrice", "exitPrice"):
        assert got[price] == (None if face[price] is None else pytest.approx(face[price]))


def test_every_kind_of_strategy_has_its_one_word():
    assert STRATEGY_LABELS == NAMES["types"]
    assert set(STRATEGY_LABELS) == set(options.VALID_STRATEGY_TYPES), "a strategy a member can log has no name"
    assert SINGLE_LEG < set(STRATEGY_LABELS)
    # the cards of a board and of a note say the same word
    assert sources.OPTION_FIELDS["strategy"].fmt("vertical_debit_call") == "Call debit spread"


def test_what_is_missing_is_never_made_up():
    bare = option_face({"underlying": "AMD", "strategyType": "vertical_debit_call", "netEntry": None, "legs": []})
    assert (bare["contracts"], bare["entryPrice"], bare["exitPrice"]) == (None, None, None)
    assert option_face({"underlying": "AMD", "strategyType": "long_call", "legs": [{"strike": 140, "expiration": None}]})["symbol"] == "AMD $140C"
