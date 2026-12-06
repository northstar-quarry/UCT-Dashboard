"""Support and resistance: candidates from every source, ranked by evidence, the strongest near price kept.

Candidates
  gap      every OPEN Drendel gap zone (gaps.py), either direction; common gaps only when nothing stronger is near
  swing    swing pivots (1.5 and 3 ATR zigzags, last 250 sessions) clustered within 0.5 ATR
  base     the pivot of every base that broke out (the breakout-retest level) and the low of the current base
  high     the 52-week high when price is under it
Score = touches (capped 4) + reaction (the move away from the level, in ATR, capped 6, x0.5) + event weight (gap 2.5,
base pivot 2.0, 52-week high 1.5) + confluence (another candidate within 0.5 ATR +1; the 50/200-day +0.5; a round number
+0.3) - age (sessions since last touch / 250).
A swing level needs 2+ touches: on 2018-2021 random charts no level source drew a bounce more often than a random price at
the same distance (lab dump_features.py), so levels are reference points for a plan, and a one-touch swing pivot is the least
meaningful and the least stable of them.
Selection: per side (support under price, resistance over it), candidates within 15% of price, strongest first, each at
least 1.5 ATR from one already chosen, MAX_PER_SIDE per side. In a downtrend the nearest open gap overhead is always kept:
it is where the supply is.
"""
from __future__ import annotations

from dataclasses import dataclass, field

MAX_PER_SIDE = 2
WITHIN = 0.15
SEP_ATR = 1.5


@dataclass
class Level:
    price: float                  # representative price (for a zone: its edge nearest current price)
    kind: str                     # "level" | "gap"
    lo: float
    hi: float
    src: str                      # gap | swing | base | high
    score: float = 0.0
    touches: int = 0
    reaction: float = 0.0
    last_k: int = 0
    first_k: int = 0              # the bar the level first existed on (setups may anchor only after it)
    why: str = ""
    role: str = ""                # support | resistance
    tags: list = field(default_factory=list)


def _round_number(p):
    step = 10 if p >= 100 else 5 if p >= 20 else 1 if p >= 5 else 0.5
    return min(abs(p - round(p / step) * step), 1e9)


def candidates(S, piv, bases, gaps_list):
    k = S.n - 1
    a = S.atr[k]
    price = S.c[k]
    out = []
    for g in gaps_list:
        if not g.open or g.top - g.bot < 0.1 * a:      # filled, or shrunk to a sliver
            continue
        edge = g.top if g.top <= price else g.bot if g.bot >= price else price
        lv = Level(edge, "gap", g.bot, g.top, "gap", last_k=max([g.k] + g.tests), first_k=g.k, touches=1 + len(g.tests),
                   why="%s gap %s (%.1f%%, %.1fx vol)" % (g.cls, "up" if g.up else "down", g.pct, g.vm))
        lv.tags.append("common" if g.cls == "common" else g.cls)
        lv.reaction = 2.0 if g.cls in ("power", "breakaway") else 1.0
        out.append(lv)
    # swing clusters
    pts = [p for m in (1.5, 3.0) for p in piv.get(m, []) if p.k >= k - 250]
    pts.sort(key=lambda p: p.p)
    cl = []
    for p in pts:                         # a cluster stays within 1 ATR end to end (no chaining)
        if cl and p.p - cl[-1][-1].p <= 0.5 * a and p.p - cl[-1][0].p <= 1.0 * a:
            cl[-1].append(p)
        else:
            cl.append([p])
    for c in cl:
        uniq = {p.k: p for p in c}.values()
        price_c = sum(p.p for p in uniq) / len(uniq)
        react = 0.0
        for p in uniq:
            seg = range(p.k + 1, min(S.n, p.k + 20))
            if not seg:
                continue
            mv = (max(S.h[j] for j in seg) - p.p) if p.kind == "L" else (p.p - min(S.l[j] for j in seg))
            react = max(react, mv / max(1e-9, S.atr[p.k]))
        lv = Level(price_c, "level", price_c, price_c, "swing", touches=len(uniq), reaction=react, last_k=max(p.k for p in uniq),
                   first_k=min(p.confirmed for p in uniq),
                   why="%d swing %s" % (len(uniq), "touches" if len(uniq) > 1 else "pivot"))
        out.append(lv)
    for b in bases:
        if b.breakout_k is not None:
            out.append(Level(b.pivot, "level", b.pivot, b.pivot, "base", touches=1, reaction=1.0, last_k=b.breakout_k, first_k=b.breakout_k,
                             why="%s pivot (breakout-retest level)" % b.type))
        elif b.kend == S.n - 1:
            out.append(Level(b.low, "level", b.low, b.low, "base", touches=1, reaction=1.0, last_k=b.low_k, first_k=b.low_k + 1, why="%s low" % b.type))
            out.append(Level(b.pivot, "level", b.pivot, b.pivot, "base", touches=1, reaction=1.0, last_k=b.pivot_k, first_k=b.pivot_k + 1, why="%s pivot (buy point)" % b.type))
    for j in range(max(51, k - 120), k):            # high-volume closes: the close of a >= 2.5x volume day that held
        av = S.av50[j - 1]
        if av and S.v[j] >= 2.5 * av and S.v[j] >= max(S.v[max(0, j - 50):j]):
            out.append(Level(S.c[j], "level", S.c[j], S.c[j], "hvc", touches=1, reaction=1.0, last_k=j, first_k=j + 1,
                             why="high-volume close %.1fx average" % (S.v[j] / av)))
    hk = max(range(max(0, k - 251), k + 1), key=lambda j: S.h[j])
    if S.h[hk] > price:
        out.append(Level(S.h[hk], "level", S.h[hk], S.h[hk], "high", touches=1, reaction=1.0, last_k=hk, first_k=hk + 1, why="52-week high"))
    return out


def score(S, cands):
    k = S.n - 1
    a = S.atr[k]
    w = {"gap": 2.5, "base": 2.0, "hvc": 2.0, "high": 1.5, "swing": 0.0}
    for lv in cands:
        conf = sum(1 for o in cands if o is not lv and abs(o.price - lv.price) <= 0.5 * a)
        ma = sum(0.5 for m in (S.s50[k], S.s200[k]) if m and abs(m - lv.price) <= 0.5 * a)
        rn = 0.3 if _round_number(lv.price) <= 0.2 * a else 0.0
        common = -1.5 if "common" in lv.tags else 0.0
        lv.score = round(min(lv.touches, 4) + 0.5 * min(lv.reaction, 6) + w[lv.src] + conf + ma + rn + common - (k - lv.last_k) / 250, 3)
    return cands


def select(S, cands, downtrend=False, max_per_side=MAX_PER_SIDE, within=WITHIN):
    k = S.n - 1
    a = S.atr[k]
    price = S.c[k]
    chosen = []
    for side in ("support", "resistance"):
        pool = [c for c in cands if (c.hi < price if side == "support" else c.lo > price) and abs(c.price / price - 1) <= within
                and (c.src != "swing" or c.touches >= 2)]
        pool.sort(key=lambda c: -c.score)
        picked = []
        for c in pool:
            if len(picked) >= max_per_side:
                break
            if all(abs(c.price - p.price) >= SEP_ATR * a for p in picked):
                c.role = side
                picked.append(c)
        if side == "support":
            for c in pool:
                if c.src == "gap" and ("power" in c.tags or "breakaway" in c.tags) and k - c.first_k <= 60 and c not in picked:
                    c.role = side
                    picked.append(c)
                    break
        if side == "resistance" and downtrend:
            gaps_over = sorted((c for c in pool if c.src == "gap"), key=lambda c: c.lo - price)
            if gaps_over and gaps_over[0] not in picked:
                gaps_over[0].role = side
                picked.append(gaps_over[0])
        chosen += picked
    return chosen


def find(S, piv, bases, gaps_list, downtrend=False):
    return select(S, score(S, candidates(S, piv, bases, gaps_list)), downtrend)
