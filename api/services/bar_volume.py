"""A bar's VOLUME, exactly as the vendor reports it (fix 3, 2026-11-30).

Massive's minute and day aggregates carry FRACTIONAL volume (fractional-share trades: SPY 09:30 2026-11-30 was
519,587.436787). Every write path cut it to an int: the after-close compare found 3,964 of 4,506 stored 1m bars and
878 of 936 5m bars short by the fraction (under one share a minute; up to ~200 shares a day per name), and no other
volume difference at all. This is the one rule every path now uses:

  * `exact(v)`: the number as stored and served. A whole number stays an int (so every integral volume, and every
    byte a reader already gets for one, is unchanged); a fractional one is a float rounded to 6 decimals (the
    vendor's own precision, which also drops the float noise a sum of fractions picks up). None / NaN / negative /
    infinite / junk -> 0, never a raise (the old `_safe_volume` contract).
  * `same(a, b)` / `at_least(a, b)`: the comparisons the write paths use to decide "unchanged" or "not smaller",
    with a tolerance far below the 6-decimal precision, so an int on one side and a float on the other (or two sums
    of the same fractions in another order) never read as a change and never rewrite a row forever.
"""
from __future__ import annotations

import math

#: Decimals kept: the vendor's own (its aggregates report six).
DECIMALS = 6
_TOL = 1e-6


def exact(value) -> "int | float":
    try:
        f = float(value)
    except (TypeError, ValueError):
        return 0
    if f != f or f < 0 or math.isinf(f):
        return 0
    r = round(f, DECIMALS)
    return int(r) if r.is_integer() else r


def same(a, b) -> bool:
    return abs(exact(a) - exact(b)) <= _TOL


def at_least(a, b) -> bool:
    """`a >= b` for volumes, within the tolerance."""
    return exact(a) >= exact(b) - _TOL
