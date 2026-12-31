"""A position logged after its stop was moved into profit (owner 2026-12-30)."""
import pytest

from api.services.journal_two import positions as P

BASE = {"symbol": "NVDA", "side": "Long", "entryDate": "2026-12-17", "shares": 100, "entryPrice": 34.3}


def test_a_moved_stop_is_kept_apart_from_the_first_one():
    got = P._validate_create_payload({**BASE, "stopPrice": None, "raiseToBreakeven": True, "breakevenStop": 40})
    assert (got["stopPrice"], got["raiseToBreakeven"], got["breakevenStop"]) == (0.0, True, 40.0)


def test_without_one_nothing_changes():
    got = P._validate_create_payload({**BASE, "stopPrice": 30, "breakevenStop": 40})
    assert (got["stopPrice"], got["raiseToBreakeven"], got["breakevenStop"]) == (30.0, False, None)


@pytest.mark.parametrize("bad", [None, 0, -1, "40", True])
def test_a_moved_stop_has_to_be_a_price(bad):
    with pytest.raises(P.PositionValidationError):
        P._validate_create_payload({**BASE, "raiseToBreakeven": True, "breakevenStop": bad})
