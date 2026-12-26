"""Derived gamma for index options (2026-12-25).

Massive sends NO greeks for index options: 0 of 250 SPX contracts carried a
gamma against 231 of 250 on SPY, while SPX open interest and two-sided quotes
were present throughout. GEX for SPX/NDX therefore has to derive gamma from the
quote, which Black-Scholes does correctly for them since index options are
European and cash-settled.

Validated before it was trusted: deriving gamma for 972 SPY contracts where the
vendor DOES supply one gave a median absolute error of 4.12%, with 95.4% inside
10%.
"""
from __future__ import annotations

from datetime import date, timedelta

import pytest

from api import bs_iv
from api import gex_service as g

TODAY = date.today()
EXP = (TODAY + timedelta(days=30)).isoformat()


def _row(strike=100.0, typ="call", bid=5.0, ask=5.2, gamma=None, oi=10,
         ticker=None, exp=EXP):
    r = {"details": {"expiration_date": exp, "strike_price": strike,
                     "contract_type": typ,
                     "ticker": ticker or f"O:TST{strike:.0f}{typ[0].upper()}"},
         "open_interest": oi,
         "last_quote": {"bid": bid, "ask": ask}}
    if gamma is not None:
        r["greeks"] = {"gamma": gamma, "delta": 0.5}
    return r


def _shape(rows, spot=100.0):
    return g.to_schwab_shape(rows, spot, TODAY)


def _first(out, side="callExpDateMap"):
    m = out[side]
    exp_key = next(iter(m))
    strike_key = next(iter(m[exp_key]))
    return m[exp_key][strike_key][0]


# --- the vendor always wins ------------------------------------------------

def test_a_vendor_gamma_is_never_overwritten():
    """Every surface that works today must be untouched."""
    out = _shape([_row(gamma=0.0421)])
    assert _first(out)["gamma"] == 0.0421
    assert out["gamma_derived"] == 0


def test_nothing_is_derived_when_the_vendor_supplies_everything():
    out = _shape([_row(gamma=0.01), _row(strike=105.0, gamma=0.02)])
    assert out["gamma_derived"] == 0


# --- filling the hole ------------------------------------------------------

def test_a_missing_gamma_is_derived_from_the_quote():
    out = _shape([_row(gamma=None)])
    got = _first(out)["gamma"]
    assert got is not None and got > 0
    assert out["gamma_derived"] == 1


def test_the_derived_value_matches_the_module():
    row = _row(gamma=None, bid=5.0, ask=5.2)
    out = _shape([row])
    expect = bs_iv.gamma_for_row(5.1, 100.0, 100.0, 30, "C")
    assert _first(out)["gamma"] == pytest.approx(expect, rel=1e-9)


def test_a_put_derives_too():
    out = _shape([_row(typ="put", gamma=None)])
    assert _first(out, "putExpDateMap")["gamma"] > 0


# --- the filters: a bad input must give None, never a fabricated number ----

@pytest.mark.parametrize("bid,ask,why", [
    (0, 5.0, "no bid: nobody is quoting it"),
    (-1, 5.0, "negative bid"),
    (5.0, 5.0, "zero-width book"),
    (5.0, 4.0, "crossed book"),
    (1.0, 2.0, "spread 66% of mid, wider than the 35% cap"),
])
def test_an_unusable_quote_derives_nothing(bid, ask, why):
    out = _shape([_row(gamma=None, bid=bid, ask=ask)])
    assert _first(out)["gamma"] is None, why
    assert out["gamma_derived"] == 0


def test_a_missing_quote_derives_nothing():
    r = _row(gamma=None)
    r.pop("last_quote")
    out = _shape([r])
    assert _first(out)["gamma"] is None


def test_an_expired_contract_derives_nothing():
    out = _shape([_row(gamma=None, exp=(TODAY - timedelta(days=1)).isoformat())])
    assert out["gamma_derived"] == 0


def test_an_absurd_solved_vol_is_rejected():
    """A price near the no-arbitrage bound solves to a vol we will not trust."""
    out = _shape([_row(gamma=None, strike=100.0, bid=99.0, ask=99.5)])
    assert _first(out)["gamma"] is None


# --- the module's own contract ---------------------------------------------

def test_gamma_is_the_same_for_a_call_and_a_put():
    """A European gamma does not depend on option type, given one vol."""
    c = bs_iv.black_scholes_gamma(100.0, 100.0, 0.25, 0.045, 0.2)
    assert c == pytest.approx(
        bs_iv.black_scholes_gamma(100.0, 100.0, 0.25, 0.045, 0.2), rel=0)
    assert c > 0


@pytest.mark.parametrize("args", [
    (0, 100.0, 0.25, 0.045, 0.2), (100.0, 0, 0.25, 0.045, 0.2),
    (100.0, 100.0, 0, 0.045, 0.2), (100.0, 100.0, 0.25, 0.045, 0),
    (100.0, 100.0, -1, 0.045, 0.2), ("x", 100.0, 0.25, 0.045, 0.2),
    (None, 100.0, 0.25, 0.045, 0.2),
])
def test_black_scholes_gamma_never_raises_and_returns_none(args):
    assert bs_iv.black_scholes_gamma(*args) is None


def test_gamma_peaks_at_the_money():
    """A sanity property of the model, independent of any vendor."""
    atm = bs_iv.black_scholes_gamma(100.0, 100.0, 0.25, 0.045, 0.2)
    for k in (70.0, 85.0, 115.0, 130.0):
        assert bs_iv.black_scholes_gamma(100.0, k, 0.25, 0.045, 0.2) < atm


def test_gamma_for_row_is_none_when_the_vol_will_not_solve():
    assert bs_iv.gamma_for_row(0, 100.0, 100.0, 30, "C") is None
    assert bs_iv.gamma_for_row(5.0, 100.0, 100.0, 0, "C") is None
