"""The team's setups, as detectors. A setup is emitted only when it ATTACHES to structure (a base, a ranked level, an open gap
zone, or the 10/20 EMA / 50-day): a pattern in empty space is noise. Each carries its stop (the bar low unless noted).

  UnR                 undercut of a reference low intraday, closed back over it in the bar's upper half. The reference is
                      named: a swing low, the 20 EMA ("UnR at 20EMA"), the 50-day, a base low, or the prior session's low
                      (at an anchor). Also over 2-3 sessions: a bar undercuts the 10/20 EMA or 50-day after 3 closes over
                      it, and today closes back over it AND over the prior session's high (TSLA 2024-11-04/05).
  Oops reversal       on a pullback (prior close under the 10 EMA), opened >= 0.2 ATR under the prior session's low and
                      closed back over it in the bar's upper 40% (Larry Williams' oops; the team's term)
  HVC                 the highest volume of the last 50 sessions (or >= 2.5x average), up >= 2%, closing in the top third
  Power gap           opened >= 6% over the prior close on >= 2.5x volume (the ledger's "ER gap" family; no earnings calendar
                      is available offline, so the earnings link is not claimed)
  Gap up kicker       a red session, then an open over its open (>= 2% over the prior close) closing green (candlestick kicker)
  Gap up              any other >= 4% gap closing in the upper half
  Gap up · faded      a >= 4% gap on >= 2x volume that closed in the lower half (an earnings-size reaction the market sold:
                      the team watches the reclaim of the gap-day open; LMND 2025-05-06)
  Episodic pivot      a >= 10% gap on >= 3x volume out of a neglected chart (the prior close >= 15% under its 60-session high)
  Inside day          the range inside the prior session's, AT an anchor
  Tight closes        three closes within 1.2% of each other, AT an anchor
  Pocket pivot        an up close on volume over every down-day volume of the prior 10 sessions, within 1.5 ATR of the 10 EMA,
                      over the 50-day
  Mid-range pivot     a pocket pivot INSIDE a base (between its low and its pivot): an early entry before the base breaks out
                      (the base is its anchor)
  MA remount          the first close back over the 50-day after 5+ closes under it
  Launch pad          10/20 EMA and 50-day within 3% of each other with the 50-day rising, price over all three, a 10-session
                      range <= 8%, after a 20%+ run in the prior 60 sessions; marked on the FIRST day of a pad only (the
                      looser rule fired on 23% of random charts, every day of every pad)
  Breakout            the close that takes a base's pivot, on >= 1.4x volume ("Breakout (light volume)" under that)
The Kell events (Wedge pop, EMA crossback, Reversal extension) come from cycle.py and are added by read.py.
"""
from __future__ import annotations

from dataclasses import dataclass


@dataclass
class Setup:
    k: int
    name: str
    why: str
    anchor: str            # what it attaches to
    stop: float
    bear: bool = False


PRIOR_LOW_UNR = True


def _upper(S, k, frac=0.5):
    r = S.h[k] - S.l[k]
    return r > 0 and (S.c[k] - S.l[k]) / r >= frac


def _near(x, y, a, m=0.5):
    return y is not None and abs(x - y) <= m * a


def _pad(S, k):
    """10/20 EMA and a rising 50-day within 3%, price over all three, a tight 10 sessions, after a 20%+ run."""
    if k < 70 or not S.s50[k] or not S.s50[k - 10]:
        return False
    mas = (S.e10[k], S.e20[k], S.s50[k])
    rng = max(S.h[k - 9:k + 1]) / min(S.l[k - 9:k + 1]) - 1
    run = max(S.h[k - 60:k - 9]) / min(S.l[k - 70:k - 9]) - 1
    return max(mas) / min(mas) - 1 <= 0.03 and S.s50[k] > S.s50[k - 10] and S.c[k] > max(mas) and rng <= 0.08 and run >= 0.20


def anchor_at(S, k, bases, levels, gaps_open):
    """The first thing the bar's low (or close) sits on, or None."""
    a = S.atr[k]
    lo, c = S.l[k], S.c[k]
    for b in bases:
        if b.k0 <= k <= b.kend + 3:
            if _near(lo, b.low, a, 1.0) or _near(c, b.pivot, a, 1.0) or b.kend - 10 <= k:
                return "base (%s)" % b.type
    for nm, ma in (("10 EMA", S.e10[k]), ("20 EMA", S.e20[k]), ("50-day", S.s50[k])):
        if ma and (_near(lo, ma, a) or (lo <= ma <= c)):
            return nm
    for lv in levels:
        if lv.first_k < k and (_near(lo, lv.price, a) or _near(c, lv.price, a)):
            return "level %.2f" % lv.price
    for g in gaps_open:
        if g.k < k and g.bot - 0.5 * a <= lo <= g.top + 0.5 * a:
            return "gap zone %.2f-%.2f" % (g.bot, g.top)
    return None


def find(S, bases, levels, gaps_list, swing_lows, look=120):
    out = []
    n = S.n
    start = max(51, n - look)
    gaps_open = [g for g in gaps_list if g.open]
    lows_by_conf = sorted(swing_lows, key=lambda p: p.confirmed)
    below50 = 0
    for k in range(start, n):
        a = S.atr[k]
        o, h, l, c, v = S.o[k], S.h[k], S.l[k], S.c[k], S.v[k]
        pc, pl = S.c[k - 1], S.l[k - 1]
        av = S.av50[k - 1] or 0
        anc = anchor_at(S, k, bases, levels, gaps_open)
        cand = []

        # Oops reversal
        if o <= pl - 0.2 * a and c > pl and _upper(S, k, 0.6) and S.c[k - 1] < S.e10[k - 1]:
            cand.append(("Oops reversal", "opened under the prior low %.2f and closed back over it" % pl, l, True))
        # UnR against named references
        refs = []
        sl = [p for p in lows_by_conf if p.confirmed < k and 5 <= k - p.k <= 60]
        if sl:
            refs.append(("swing low", sl[-1].p))
        refs.append(("20EMA", S.e20[k]))
        if S.s50[k]:
            refs.append(("50-day", S.s50[k]))
        for b in bases:
            if b.k0 < k <= b.kend + 5:
                refs.append(("base low", b.low))
        if PRIOR_LOW_UNR:
            refs.append(("prior low", pl))
        for nm, ref in refs:
            held = ref and all(S.c[j] > ref for j in range(k - 3, k))
            if ref and held and l < ref < c and _upper(S, k) and (ref - l) >= (0.1 if nm == "prior low" else 0.2) * a:
                name = "UnR at 20EMA" if nm == "20EMA" else "UnR"
                cand.append((name, "undercut the %s (%.2f) and closed back over it" % (nm, ref), l, True))
                break
        if not any(x[0].startswith("UnR") for x in cand):
            for j in (k - 1, k - 2):
                hit = None
                for nm, ref in (("20EMA", S.e20[j]), ("10 EMA", S.e10[j]), ("50-day", S.s50[j])):
                    if ref and all(S.c[i] > ref for i in range(j - 3, j)) and S.l[j] <= ref - 0.2 * S.atr[j]                             and min(S.l[j:k + 1]) == S.l[j] and c > ref and c > S.h[k - 1] and _upper(S, k):
                        hit = (nm, ref)
                        break
                if hit:
                    cand.append(("UnR at 20EMA" if hit[0] == "20EMA" else "UnR", "undercut the %s (%.2f) on %s, closed back over it and the prior high"
                                 % (hit[0], hit[1], S.t(j)), S.l[j], False))
                    break
        # HVC
        if av and (v >= max(S.v[max(0, k - 50):k]) or v >= 2.5 * av) and _upper(S, k, 0.67) and c >= pc * 1.02:
            cand.append(("HVC", "highest volume close in 50 sessions (%.1fx average)" % (v / av), l, False))
        # gaps
        gp = o / pc - 1
        if av and gp >= 0.10 and v >= 3 * av and pc <= 0.85 * max(S.h[max(0, k - 60):k]):
            cand.append(("Episodic pivot", "gapped %.0f%% on %.1fx volume out of a neglected chart" % (100 * gp, v / av), l, False))
        elif av and gp >= 0.06 and v >= 2.5 * av:
            cand.append(("Power gap", "gapped %.0f%% on %.1fx volume" % (100 * gp, v / av), min(l, pc), False))
        elif S.c[k - 1] < S.o[k - 1] and o > S.o[k - 1] and gp >= 0.02 and c > o:
            cand.append(("Gap up kicker", "a red day, then an open over its open (gap %+.1f%%) that held" % (100 * gp), l, False))
        elif gp >= 0.04 and _upper(S, k):
            cand.append(("Gap up", "gapped %+.1f%% and closed in the upper half" % (100 * gp), min(l, pc), False))
        elif av and gp >= 0.04 and v >= 2 * av:
            cand.append(("Gap up · faded", "gapped %+.1f%% on %.1fx volume and faded to the lower half: watch the reclaim of the %.2f open"
                         % (100 * gp, v / av, o), l, False))
        # inside day / tight closes (need an anchor)
        if h <= S.h[k - 1] and l >= pl:
            cand.append(("Inside day", "inside the prior session's range", l, True))
        if k >= 2:
            cs = S.c[k - 2:k + 1]
            if max(cs) / min(cs) - 1 <= 0.012:
                cand.append(("Tight closes", "three closes within %.1f%%" % (100 * (max(cs) / min(cs) - 1)), min(S.l[k - 2:k + 1]), True))
        # pocket pivot
        downs = [S.v[j] for j in range(k - 10, k) if S.c[j] < S.c[j - 1]]
        if c > pc and downs and v > max(downs) and S.s50[k] and c > S.s50[k] and c - S.e10[k] <= 1.5 * a:
            inside = next((b for b in bases if b.k0 < k <= b.kend and b.low < c < b.pivot), None)
            if inside:
                cand.append(("Mid-range pivot", "pocket-pivot volume inside the %s, %.0f%% under its %.2f pivot"
                             % (inside.type.lower(), 100 * (1 - c / inside.pivot), inside.pivot), l, False))
            else:
                cand.append(("Pocket pivot", "up-day volume over every down day of the last 10", l, True))
        # MA remount
        if S.s50[k]:
            if c > S.s50[k] and below50 >= 5:
                cand.append(("MA remount", "first close back over the 50-day after %d under it" % below50, l, False))
            below50 = below50 + 1 if c < S.s50[k] else 0
        # launch pad
        pad = _pad(S, k)
        if pad and not _pad(S, k - 1):
            mas = (S.e10[k], S.e20[k], S.s50[k])
            if True:
                cand.append(("Launch pad", "10/20 EMA and 50-day within %.1f%%, price over all three" % (100 * (max(mas) / min(mas) - 1)), min(mas), True))
        # breakouts
        for b in bases:
            if b.breakout_k == k:
                vr = v / av if av else 0
                nm = "Breakout" if vr >= 1.4 else "Breakout (light volume)"
                cand.append((nm, "closed over the %s pivot %.2f on %.1fx volume" % (b.type, b.pivot, vr), b.pivot * 0.92, False))

        for name, why, stop, needs_anchor in cand:
            if needs_anchor and not anc:
                continue
            out.append(Setup(k, name, why, anc or "its own event", round(stop, 4)))
    return out
