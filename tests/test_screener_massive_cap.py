import pytest

from api.services import massive
from api.services.screener.snapshot_builder import _market_cap


def test_get_market_cap(monkeypatch):
    monkeypatch.setattr(massive, "get_ticker_details", lambda t: {"market_cap": 1.5e9})
    assert massive.get_market_cap("AAA") == 1.5e9


def test_get_market_cap_missing(monkeypatch):
    monkeypatch.setattr(massive, "get_ticker_details", lambda t: {})
    assert massive.get_market_cap("AAA") is None
    monkeypatch.setattr(massive, "get_ticker_details", lambda t: {"market_cap": None})
    assert massive.get_market_cap("AAA") is None


def test_get_market_cap_shares_fallback(monkeypatch):
    # No market_cap field -> shares * price.
    monkeypatch.setattr(massive, "get_ticker_details",
                        lambda t: {"weighted_shares_outstanding": 1_000_000})
    assert massive.get_market_cap("AAA", price=50.0) == 50_000_000
    # no price -> can't compute fallback
    assert massive.get_market_cap("AAA") is None


# ── the Screener row's own cap: the share count at the row's price ───────────────


@pytest.mark.parametrize("details,price,want", [
    # NVDA, 2026-12-23 build: the provider still valued 24.0B shares at the day before's 141.44
    ({"market_cap": 3394.56e9, "weighted_shares_outstanding": 24.0e9, "share_class_shares_outstanding": 24.1e9}, 134.93, 3238.32e9),
    # a dual-class name: the all-class count, never the one class
    ({"market_cap": 3600e9, "weighted_shares_outstanding": 12.0e9, "share_class_shares_outstanding": 5.9e9}, 290.0, 3480e9),
    # a split only one side has taken: the provider's own figure
    ({"market_cap": 100e9, "weighted_shares_outstanding": 1.0e9}, 10.0, 100e9),
    # a fund: no all-class count
    ({"share_class_shares_outstanding": 2.0e6}, 50.0, 100e6),
    ({"market_cap": 7e9}, 50.0, 7e9),
    ({}, 50.0, None),
    (None, 50.0, None),
])
def test_the_row_cap_is_the_share_count_at_the_rows_own_price(monkeypatch, details, price, want):
    monkeypatch.setattr(massive, "get_ticker_details", lambda t: details)
    got = _market_cap("AAA", price)
    assert got == (None if want is None else pytest.approx(want))


@pytest.mark.parametrize("given, shares, want, doubted", [
    (35.07e6, 48.24e6, 35.07e6, [48.24e6 * 1.59]),         # Waton Financial on the day it rose 119%
    (7.6e5, 2.0e5, 7.6e5, [2.0e5 * 1.59]),                 # and one that lost more than half
    (60e6, 48.24e6, 48.24e6 * 1.59, []), (None, 48.24e6, 48.24e6 * 1.59, []), (35.07e6, None, 35.07e6, []),
])
def test_a_figure_kept_over_the_count_says_so(monkeypatch, given, shares, want, doubted):
    monkeypatch.setattr(massive, "get_ticker_details", lambda t: {"market_cap": given, "weighted_shares_outstanding": shares})
    told = []
    assert _market_cap("AAA", 1.59, told) == pytest.approx(want) and told == pytest.approx(doubted)
    assert _market_cap("AAA", 1.59) == pytest.approx(want)
    from api.services.screener import snapshot_builder as b
    missed = {}
    row = b._read_fundamentals("AAA", price=1.59, failures=missed)
    assert row["market_cap"] == pytest.approx(want) and row.get(b.DOUBTED) == (pytest.approx(doubted[0]) if doubted else None)
    assert "massive_market_cap" not in missed                                  # a size that is there is no miss, doubted or not


def test_a_companys_note_is_not_the_company(monkeypatch):
    """Qwest's two at $15.6 billion each on 2026-12-30: the count of Lumen, whose Qwest is, at the price of a note."""
    from api.services.screener import asof_backfill, listed_share
    monkeypatch.setattr(massive, "get_ticker_details", lambda t: {"market_cap": 15604e6, "weighted_shares_outstanding": 1004.773e6})
    assert _market_cap("AAA", 15.53) == pytest.approx(1004.773e6 * 15.53) and _market_cap("AAA", None) == 15604e6
    assert [_market_cap(t, price) for t in ("CTGG", "CTHH") for price in (15.53, None)] == [None] * 4
    assert asof_backfill.NOTES is listed_share.NOTES                            # the same on past days


def test_a_stale_row_has_no_price_and_gets_the_providers_current_figure(monkeypatch):
    monkeypatch.setattr(massive, "get_ticker_details",
                        lambda t: {"market_cap": 9e9, "weighted_shares_outstanding": 1e9})
    assert _market_cap("AAA", None) == 9e9
