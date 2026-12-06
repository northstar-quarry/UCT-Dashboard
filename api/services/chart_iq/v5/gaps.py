"""Drendel gaps, both directions.

A gap up is a session whose WHOLE range sits above the prior close (low > prior close); its zone runs from the prior close
(bottom) to the gap-day low (top). A gap down mirrors it: high < prior close, zone from the gap-day high (bottom) to the prior
close (top). The zone SHRINKS as later bars trade into it (the unfilled part is what is left), and the gap is FILLED once a
close goes through the far edge (UCT rule: a close, not a wick). A filled gap is kept in history but never drawn as a level.

Class (no earnings calendar is available offline, so none is claimed):
  power      size >= 6% and volume >= 2.5x the 50-day average
  breakaway  leaves a range: the prior 20 sessions' range was <= 15% and the gap clears its high (up) / low (down)
  runaway    in an existing trend (close above a rising 50-day for up, below a falling 50-day for down)
  common     anything else; hidden by default (they tend to fill within days)
"""
from __future__ import annotations

from dataclasses import dataclass, field

MIN_PCT = 1.0          # ignore gaps under 1% of price AND under 0.4 ATR
MIN_ATR = 0.4


@dataclass
class Gap:
    k: int
    up: bool
    bot: float            # current (shrunk) zone
    top: float
    orig_bot: float
    orig_top: float
    pct: float            # gap size as % of prior close
    vm: float             # gap-day volume / 50-day average (0 when unknown)
    cls: str
    state: str = "untested"      # untested | tested (traded into, still open) | filled
    filled_k: int | None = None
    tests: list = field(default_factory=list)

    @property
    def open(self):
        return self.state != "filled"


def _cls(S, k, up, pct, vm):
    if pct >= 6.0 and vm >= 2.5:
        return "power"
    lo, hi = max(0, k - 20), k
    if hi - lo >= 10:
        rh, rl = max(S.h[lo:hi]), min(S.l[lo:hi])
        if rh / rl - 1 <= 0.15 and ((up and S.l[k] > rh) or (not up and S.h[k] < rl)):
            return "breakaway"
    s50, s50p = S.s50[k - 1], S.s50[max(0, k - 11)]
    if s50 and s50p:
        if up and S.c[k - 1] > s50 > s50p:
            return "runaway"
        if not up and S.c[k - 1] < s50 < s50p:
            return "runaway"
    return "common"


def find(S):
    out = []
    for k in range(1, S.n):
        pc = S.c[k - 1]
        up = S.l[k] > pc
        dn = S.h[k] < pc
        if not (up or dn):
            continue
        bot, top = (pc, S.l[k]) if up else (S.h[k], pc)
        pct = 100.0 * (top - bot) / pc
        if pct < MIN_PCT and (top - bot) < MIN_ATR * S.atr[k - 1]:
            continue
        vm = S.v[k] / S.av50[k - 1] if S.av50[k - 1] else 0.0
        g = Gap(k, up, bot, top, bot, top, pct, vm, _cls(S, k, up, 100.0 * abs(S.o[k] / pc - 1), vm))
        for j in range(k + 1, S.n):
            if up:
                if S.c[j] < g.orig_bot:
                    g.state, g.filled_k = "filled", j
                    break
                if S.l[j] < g.top:
                    g.top = max(g.bot, S.l[j])
                    g.state = "tested"
                    g.tests.append(j)
            else:
                if S.c[j] > g.orig_top:
                    g.state, g.filled_k = "filled", j
                    break
                if S.h[j] > g.bot:
                    g.bot = min(g.top, S.h[j])
                    g.state = "tested"
                    g.tests.append(j)
            if g.top - g.bot <= 1e-9 * g.orig_top:          # traded all the way through by wicks: nothing left
                g.state, g.filled_k = "filled", j
                break
        out.append(g)
    return out


def role(g, price):
    """Support below price, resistance above (a gap down above price is the classic overhead supply)."""
    return "support" if g.top <= price else "resistance" if g.bot >= price else "inside"
