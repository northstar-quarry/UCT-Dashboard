"""A Form 4 price that is not a dollar price per share must not become a trade's value (`insider_price`). The cases are the ones
found on the live lists on 2026-12-24, with invented tickers."""
from __future__ import annotations

from datetime import date

import pytest

from api.services import insider, insider_clusters_sec as ics, insider_price as ip


@pytest.mark.parametrize("shares, price, close, want", [
    (1_000, 10.0, 11.0, (10.0, None)),
    (2_350_766, 8_932_398.0, 4.10, (pytest.approx(3.7998, abs=1e-3), "total_in_price")),   # the total paid in the price box
    (60_000, 1_731_429.0, 2.61, (None, "price_unusable")),
    (319.031, 90_900.0, 9.73, (None, "price_unusable")),                                  # another currency
    (706_640, 0.1254, 2.49, (0.1254, None)),                                              # an ordinary share behind an ADS
    (15_893_835, 0.02, 0.1358, (0.02, None)),
    (500, 90.0, 10.0, (90.0, None)),                                                      # a split since: kept
    (1_000, 0.0, 10.0, (0.0, None)),
    (1_000, 12.0, None, (12.0, None)),                                                    # no close held: used as filed
    (2_350_766, 8_932_398.0, None, (None, "price_unusable")),                             # ... unless no trade could be that big
])
def test_the_price_is_used_put_right_or_not_known(shares, price, close, want):
    assert ip.usable(shares, price, close) == want


def _row(sym, shares, price, kind="buy"):
    return {"symbol": sym, "name": "Jane Doe", "title": "director", "type": kind, "shares": shares, "price": price,
            "amount": round(shares * price, 2), "date": "2026-12-22", "filing_date": "2026-12-23"}


def test_the_market_list_ranks_by_the_value_that_holds_up(monkeypatch):
    closes = {"ZTOT": 4.10, "ZPESO": 9.73, "ZBIG": 80.0, "ZSML": 5.0}
    monkeypatch.setattr(ip, "held_close", closes.get)
    rows = [_row("ZSML", 100, 5.0), _row("ZPESO", 319, 90_900.0), _row("ZTOT", 2_350_766, 8_932_398.0), _row("ZBIG", 1_961_061, 81.63)]
    got = insider._largest_first(rows, 50)
    assert [r["symbol"] for r in got] == ["ZBIG", "ZTOT", "ZSML", "ZPESO"]
    assert got[1]["amount"] == pytest.approx(8_932_398.0, rel=1e-6) and got[1]["price"] == 3.8 and got[1]["price_note"] == "total_in_price"
    assert got[3]["amount"] is None and got[3]["price"] is None and got[3]["price_note"] == "price_unusable"
    assert "price_note" not in got[0]
    assert [r["symbol"] for r in insider._largest_first(rows, 2)] == ["ZBIG", "ZTOT"]


def test_a_trade_listed_under_a_companys_old_tickers_is_one_trade(monkeypatch):
    monkeypatch.setattr(ip, "held_close", {"ZMNK": 87.0, "ZOTH": 87.0}.get)
    rows = [_row("ZMNKKQ", 157_000, 87.5), _row("ZMNK", 157_000, 87.5), _row("ZMNKPF", 157_000, 87.5), _row("ZOTH", 100_000, 87.5)]
    assert [r["symbol"] for r in insider._largest_first(rows, 50)] == ["ZMNK", "ZOTH"]
    monkeypatch.setattr(ip, "held_close", lambda _s: None)
    assert [r["symbol"] for r in insider._largest_first(rows, 50)] == ["ZMNK", "ZOTH"]


def test_the_sec_store_keeps_the_filing_and_every_reader_gets_the_checked_total(monkeypatch):
    txn = lambda shares, price: {"date": "2026-12-22", "shares": float(shares), "price": price}  # noqa: E731
    bad = {"accession": "a", "ticker": "ZBAD", "issuer_cik": "1", "filed": "2026-12-23", "date": "2026-12-22", "owners": [],
           "txns": [txn(60_000, 1_731_429.0), txn(100, 2.5)], "shares": 60_100.0, "value": 103_885_740_250.0, "unpriced": 0}
    good = {**bad, "accession": "b", "ticker": "ZOK", "txns": [txn(100, 2.5)], "value": 250.0}
    got = ics.usable_buys([bad, good], lambda _t: (2.61, "2026-12-23"))
    assert got[0]["value"] == 250.0 and got[0]["unpriced"] == 1 and got[0]["shares"] == 60_100.0
    assert got[1] is good
    assert bad["value"] == 103_885_740_250.0 and bad["txns"][0]["price"] == 1_731_429.0, "the store is not changed"
    monkeypatch.setitem(ics._state, "store", {"days": {}, "buys": {"a": bad}})
    monkeypatch.setitem(ics._state, "loaded", True)
    monkeypatch.setattr(ics, "_latest_close", lambda _t: (2.61, "2026-12-23"))
    held, how = ics.held_purchases(date(2026, 12, 23))
    assert how == "held" and held["purchases"][0]["value"] == 250.0
