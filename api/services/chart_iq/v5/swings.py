"""Multi-scale swing points: an ATR zigzag run at several sizes.

A swing high is confirmed once price has come down from it by `mult` x ATR (the ATR at the swing bar); a swing low once
price has come up from it by the same. Small scales find handles and flags, large ones find the left side of a cup.
Each pivot carries the bar it was CONFIRMED on, so nothing downstream can use a pivot before the market could see it.
"""
from __future__ import annotations

from dataclasses import dataclass

SCALES = (1.5, 3.0, 5.0)


@dataclass(frozen=True)
class Pivot:
    k: int            # bar of the extreme
    p: float          # price (high for H, low for L)
    kind: str         # "H" or "L"
    scale: float
    confirmed: int    # bar on which the reversal confirmed it (>= k)


def zigzag(S, mult):
    """Alternating H/L pivots for one scale. The last, unconfirmed leg's extreme is NOT returned."""
    out, trend, hk, lk = [], 0, 0, 0
    for k in range(1, S.n):
        if trend >= 0:
            if S.h[k] > S.h[hk]:
                hk = k
            if hk < k and S.h[hk] - S.l[k] >= mult * S.atr[hk]:
                out.append(Pivot(hk, S.h[hk], "H", mult, k))
                trend, lk = -1, k
                continue
        if trend <= 0:
            if S.l[k] < S.l[lk]:
                lk = k
            if lk < k and S.h[k] - S.l[lk] >= mult * S.atr[lk]:
                out.append(Pivot(lk, S.l[lk], "L", mult, k))
                trend, hk = 1, k
    return out


def all_scales(S, scales=SCALES):
    return {m: zigzag(S, m) for m in scales}


def highs(piv):
    return [p for p in piv if p.kind == "H"]


def lows(piv):
    return [p for p in piv if p.kind == "L"]
