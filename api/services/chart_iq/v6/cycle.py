"""Chart IQ v6, area `cycle`: the cycle of price action on the 10 and 20 EMA, read the way a trader marks it by hand.

Port of the reviewed prototype (lab `scratch/cycle_review/cycle_v2.py`) per `specs/cycle.md` (its veteran review wins over
the body) and BUILD-PLAN U6 / D1 / D5:

  1. LEGS first: the 10 EMA over the 20 (spread > 0.10 ATR for 2 bars) is an up leg, under is a down leg. A leg under
     10 bars that is not the live leg is a wiggle and is merged into its neighbours (a 2-week dip is an undercut).
  2. Each phase ONCE per leg, in the cycle's order, at the bar that defines it:
        down leg ...  Reversal ext. (the leg low, stretched far under the 10 EMA)
        up leg        Wedge pop -> EMA crossback -> Base n' break (x1-2) -> Exhaustion ext. -> Wedge drop
        down leg      Bear crossback (a rally into the EMAs that fails) ... -> Reversal ext. -> next up leg
  3. SELECT what is drawn: failed pops/breaks are not drawn, one mark per side per 5 bars (primary phases win), one mark
     per bar, then the latest 6 inside the window.
  4. NOW: one point-in-time line decided on the last bar (`cycle_now`), citing only marks that are drawn.

History is read with hindsight inside the as-of data, never past it: every series value at bar k uses bars[0..k] only, and
no index past S.n - 1 is read. Marks in the LIVE leg are drawn only once confirmed (D5): a live crossback needs the leg to
have made a new high, a live wedge drop is left to NOW until the leg turns, a live exhaustion top needs price to have come
back toward the 10 EMA. NOW carries the unconfirmed state. ctx.opts["cycle_unconfirmed"] (lab only) also returns the
unconfirmed live marks with status "pending", for the gallery's repaint question.

ATR is internal. No member-facing text says "ATR", "stop" or a persona name: distances are "% over the 10 EMA", exits are
"a close under X ends it" (BUILD-PLAN 1.4, enforced by common.check).
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Optional

from . import common as C
from . import contract as K

# ---- knobs (ATR = Wilder 14; module constants, the spec's names) ---------------------------------------------------------
LEG_SPREAD = 0.10      # 10-20 EMA spread (in ATR) that counts as a cross; under it the EMAs are tangled, not crossed
LEG_CONFIRM = 2        # bars the spread must hold past LEG_SPREAD to flip the leg
LEG_MIN = 10           # a leg shorter than this (not the live one) is a wiggle: merged into its neighbours
LEG_START = 20         # first bar the legs are read from (EMA20 seed)
REV_EXT_ATR = 1.5      # reversal extension: the leg low >= this many ATR under the 10 EMA
PULL_AWAY_ATR = 1.0    # a crossback needs price to have left the 10 EMA by >= this first
TOUCH_ATR = 0.30       # "tagged the 10 EMA": low within this of it
EXH_ATR = 2.75         # exhaustion: high >= this many ATR over the 10 EMA ...
EXH_CLOSE_ATR = 2.0    # ... the close >= this over it ...
EXH_MIN_BARS = 12      # ... in an up leg at least this old ...
EXH_NEAR_TOP = 0.97    # ... within 3% of the leg's high
EXH_CONFIRM_ATR = 1.0  # live leg: an exhaustion top is confirmed once a later close is back within this of the 10 EMA
BNB_LEN = 7            # base n' break: a 7-bar pause ...
BNB_RANGE_ATR = 4.0    # ... whose range is <= 4 ATR ...
BNB_MAX = 2            # ... at most two per leg
BXB_MAX = 3            # bear crossbacks per down leg: the first failed rally + the latest two ...
BXB_GAP = 10           # ... each at least this many bars after the one before (a re-test of the same zone is one mark)
FLUSH_GAP = 3          # a bear crossback with a reversal extension this few bars later is not drawn (the flush is the story)
NOW_EXT_ATR = 2.5      # NOW: a close this far over the 10 EMA reads "extended"
MAX_MARKS = 6          # hard cap on the chart (= common.BUDGET desktop cycle)
XB_MIN_AFTER_POP = 4   # a crossback is at least this many bars after the pop
XB_LIVE_GRACE = 6      # live leg: a held pullback this recent is a crossback for NOW (drawn only once the leg resumes)
WIDE_EXIT_PCT = 0.15   # NOW: an exit line further than this under the close is flagged too wide to size
MIN_BARS = C.FLOORS["cycle"]   # 60: no cycle read on less history (IPO)
SAME_SIDE_GAP = 5      # two marks on one side closer than this: keep one
FAIL_GAP = 5           # a pop / break followed by a wedge drop within this many bars failed: not drawn
CHOP_SPREAD_ATR = 0.3  # chop: |EMA10 - EMA20| under this ...
CHOP_BARS = 14         # ... on at least 14 ...
CHOP_LOOK = 20         # ... of the last 20 bars ...
CHOP_SLOPE_ATR = 0.1   # ... and the 20 EMA moving less than this per bar over 10 bars

REV, POP, XB, BNB, EXH, DROP, BXB = ("Reversal extension", "Wedge pop", "EMA crossback", "Base n' break",
                                     "Exhaustion extension", "Wedge drop", "Bear crossback")
BULL = (REV, POP, XB, BNB)
BEAR = (EXH, DROP, BXB)
PRIMARY = (REV, POP, EXH, DROP)
LABEL = {REV: "Reversal ext.", POP: "Wedge pop", XB: "EMA crossback", BNB: "Base n' break", EXH: "Exhaustion ext.",
         DROP: "Wedge drop", BXB: "Bear crossback"}
SLUG = {REV: "reversal-ext", POP: "wedge-pop", XB: "ema-crossback", BNB: "base-n-break", EXH: "exhaustion-ext",
        DROP: "wedge-drop", BXB: "bear-crossback"}
NOT_ENOUGH = "Not enough history"


# ---- series helpers --------------------------------------------------------------------------------------------------------
def _hi_ema(S, k):
    return max(S.e10[k], S.e20[k])


def _lo_ema(S, k):
    return min(S.e10[k], S.e20[k])


def _upper_half(S, k):
    r = S.h[k] - S.l[k]
    return r <= 0 or (S.c[k] - S.l[k]) / r >= 0.5


def _argmin(xs, a, b):
    return min(range(a, b + 1), key=lambda j: xs[j])


def _argmax(xs, a, b):
    return max(range(a, b + 1), key=lambda j: xs[j])


def _pct(x, ref) -> str:
    """'3.2%' / '14%': the distance of x from ref as a percent of ref (unsigned; the caller says over/under)."""
    v = abs(x / ref - 1.0) * 100.0 if ref else 0.0
    return ("%.1f%%" % v) if v < 10 else ("%d%%" % round(v))


def _exit(level, c) -> str:
    """'a close under X ends it', plus a plain warning when X is more than WIDE_EXIT_PCT under the close: a just-listed
    name still carries its listing crash in the 14-day range and the line lands 20%+ away (PSQL 12/04: 3.49 under 4.45)."""
    s = "a close under %s ends it" % C.px(level)
    if c > 0 and (c - level) / c > WIDE_EXIT_PCT:
        s += " (%s away: too wide; wait for a tighter entry)" % _pct(level, c)
    return s


def _md(S, k):
    return C.md(S.t(k))


# ---- legs ------------------------------------------------------------------------------------------------------------------
@dataclass
class Leg:
    up: bool
    s: int          # first bar of the leg (the confirmed 10/20 cross)
    e: int          # last bar of the leg


def legs(S, start: int = LEG_START) -> list:
    """Up / down legs on the 10/20 EMA cross with a spread + confirm hysteresis; wiggles under LEG_MIN merged."""
    out = []
    state, run = None, 0
    for k in range(min(start, max(S.n - 1, 0)), S.n):
        d = (S.e10[k] - S.e20[k]) / S.atr[k]
        want = True if d > LEG_SPREAD else False if d < -LEG_SPREAD else state
        if state is None:
            state = want if want is not None else (d >= 0)
            out.append(Leg(state, k, k))
            continue
        run = run + 1 if want is not None and want != state else 0
        if run >= LEG_CONFIRM:
            state, run = want, 0
            out[-1].e = k - LEG_CONFIRM
            out.append(Leg(state, k - LEG_CONFIRM + 1, k))
        else:
            out[-1].e = k
    changed = True
    while changed:              # a wiggle (not the live leg) is absorbed and its now same-direction neighbours joined
        changed = False
        for i in range(1, len(out) - 1):
            if out[i].e - out[i].s + 1 < LEG_MIN:
                out[i - 1].e = out[i + 1].e
                del out[i:i + 2]
                changed = True
                break
    return out


# ---- marks -----------------------------------------------------------------------------------------------------------------
@dataclass
class Mark:
    k: int
    phase: str
    price: float
    why: str
    leg: int = 0
    tags: dict = field(default_factory=dict)
    confirmed: bool = True

    @property
    def bear(self):
        return self.phase in BEAR


def _decisive_pop(S, k):
    """Close over both EMAs, over the last 5 highs, in the upper half of the bar."""
    return k >= 5 and S.c[k] > _hi_ema(S, k) and S.c[k] > max(S.h[k - 5:k]) and _upper_half(S, k)


def _decisive_drop(S, k):
    """Close 0.2 ATR under both EMAs AND under the last 5 lows: the up leg broke, not a one-day dip."""
    return k >= 5 and S.c[k] < _lo_ema(S, k) - 0.2 * S.atr[k] and S.c[k] < min(S.l[k - 5:k])


def _crossback(S, L: Leg, k0: int, live: bool):
    """(bar, confirmed) of the FIRST held pullback to the 10 EMA after price left it by >= 1 ATR, or None.
    confirmed = the leg then made a high over the pre-pullback high; the live leg's 6-bar grace is unconfirmed."""
    away = next((k for k in range(k0, L.e + 1) if S.c[k] - S.e10[k] >= PULL_AWAY_ATR * S.atr[k]), None)
    if away is None:
        return None
    for k in range(away + 1, L.e + 1):
        if S.l[k] <= S.e10[k] + TOUCH_ATR * S.atr[k]:
            j = k
            while j + 1 <= L.e and S.l[j + 1] <= S.e10[j + 1] + TOUCH_ATR * S.atr[j + 1]:
                j += 1
            xb = _argmin(S.l, k, j)
            held = (S.l[xb] >= S.e20[xb] - 0.75 * S.atr[xb]
                    and min(S.c[k:j + 1]) >= min(S.e20[k:j + 1]) - 0.25 * S.atr[xb]
                    and S.e10[xb] > S.e20[xb])
            pre_hi = max(S.h[away:k])
            resumed = any(S.h[m] > pre_hi for m in range(j, L.e + 1))
            grace = live and L.e - j <= XB_LIVE_GRACE
            if held and (resumed or grace) and xb - k0 >= XB_MIN_AFTER_POP:
                return xb, resumed
            return None
    return None


def _up_leg(S, L: Leg, prev: Optional[Leg], live: bool, li: int) -> list:
    out = []
    last = S.n - 1
    # 1. reversal extension: the lowest low of the prior down leg (to the cross + 2), >= 1.5 ATR under the 10 EMA
    a = prev.s if prev else max(0, L.s - 30)
    lo_k = _argmin(S.l, a, min(L.s + 2, L.e))
    stretch = (S.e10[lo_k] - S.l[lo_k]) / S.atr[lo_k]
    if stretch >= REV_EXT_ATR and prev is not None:
        out.append(Mark(lo_k, REV, S.l[lo_k], "Low %s, %s under the 10 EMA (%s)." % (
            C.px(S.l[lo_k]), _pct(S.l[lo_k], S.e10[lo_k]), C.px(S.e10[lo_k])), li))
    # 2. wedge pop: the first decisive close over both EMAs after that low that is not undone (no close under the pop
    #    bar's low in the next 5 bars / until the cross + 3). Fallback after a reversal ext.: the first close over both.
    pop = None
    for k in range(lo_k + 1, min(L.e, L.s + 8) + 1):
        if _decisive_pop(S, k) and all(S.c[j] >= S.l[k] for j in range(k + 1, min(L.e, max(k + 5, L.s + 3)) + 1)):
            pop = k
            break
    if pop is None and out:
        pop = next((k for k in range(lo_k + 1, L.e + 1) if S.c[k] > _hi_ema(S, k)), None)
    if pop is not None:
        out.append(Mark(pop, POP, S.c[pop], "First decisive close %s back over the 10/20 EMA after the low." % C.px(S.c[pop]), li))
    # 3. EMA crossback: the first held pullback to the 10 EMA, >= 4 bars after the pop
    got = _crossback(S, L, max(L.s, pop if pop is not None else L.s), live)
    xb = got[0] if got else None
    if got:
        out.append(Mark(xb, XB, S.l[xb], "First pullback to the 10/20 EMA held (low %s)." % C.px(S.l[xb]), li,
                        confirmed=got[1]))
    # 4. base n' break: a 7-bar pause (range <= 4 ATR, closes over the 20 EMA - 0.5 ATR), then a close over its high
    after = (xb if xb is not None else (pop if pop is not None else L.s)) + 2
    bnb, k = [], after + BNB_LEN
    while k <= L.e:
        hi = max(S.h[k - BNB_LEN:k])
        lo = min(S.l[k - BNB_LEN:k])
        if (S.c[k] > hi and hi - lo <= BNB_RANGE_ATR * S.atr[k]
                and min(S.c[k - BNB_LEN:k]) >= S.e20[k - 1] - 0.5 * S.atr[k] and k - BNB_LEN >= after):
            bnb.append(Mark(k, BNB, S.c[k], "Closed %s over a %d-day base (%s-%s)." % (
                C.px(S.c[k]), BNB_LEN, C.px(lo), C.px(hi)), li, {"base_hi": hi, "base_lo": lo, "base_start": k - BNB_LEN}))
            k += BNB_LEN + 3
        else:
            k += 1
    if len(bnb) > BNB_MAX:      # the latest (where the leg is now) + the most decisive of the rest
        best = max(bnb[:-1], key=lambda m: (S.c[m.k] - m.tags["base_hi"]) / S.atr[m.k])
        bnb = [best, bnb[-1]]
    out += bnb
    # 4b. undercut and reclaim inside the up leg: 2 closes under both EMAs, a dip >= 1 ATR under them, a decisive pop back
    #     within 8 bars. Only the latest is drawn, and it restarts the sequence (its first held pullback is a crossback).
    re_pop = None
    k = (xb if xb is not None else (pop if pop is not None else L.s)) + 3
    while k <= L.e:
        if S.c[k] < _lo_ema(S, k) and S.c[k - 1] < _lo_ema(S, k - 1):
            j = k
            while j + 1 <= L.e and S.c[j + 1] <= _hi_ema(S, j + 1):
                j += 1
            dip = _argmin(S.l, k - 1, min(j, L.e))
            deep = _lo_ema(S, dip) - S.l[dip] >= 1.0 * S.atr[dip]
            p = next((q for q in range(dip + 1, min(L.e, dip + 8) + 1) if _decisive_pop(S, q)), None)
            if deep and p is not None:
                re_pop = Mark(p, POP, S.c[p], "Undercut the 10/20 EMA to %s, then closed %s back over them." % (
                    C.px(S.l[dip]), C.px(S.c[p])), li, {"undercut": S.l[dip]})
            k = j + 2
        else:
            k += 1
    if re_pop is not None and all(re_pop.k != m.k for m in out):
        out.append(re_pop)
        got2 = _crossback(S, L, re_pop.k, live)
        if got2:
            out.append(Mark(got2[0], XB, S.l[got2[0]], "First pullback to the 10/20 EMA after the reclaim held (low %s)." %
                            C.px(S.l[got2[0]]), li, confirmed=got2[1]))
    # 5. exhaustion extension: the leg's stretch peak, at its top, once the leg has run a while
    top = _argmax(S.h, L.s, L.e)
    cand = [k for k in range(L.s + EXH_MIN_BARS, L.e + 1) if S.h[k] >= EXH_NEAR_TOP * S.h[top]
            and (S.h[k] - S.e10[k]) >= EXH_ATR * S.atr[k] and (S.c[k] - S.e10[k]) >= EXH_CLOSE_ATR * S.atr[k]]
    if cand:
        k = max(cand, key=lambda j: (S.h[j] - S.e10[j]) / S.atr[j])
        ok = (not live) or any(S.c[j] <= S.e10[j] + EXH_CONFIRM_ATR * S.atr[j] for j in range(k + 1, last + 1))
        out.append(Mark(k, EXH, S.h[k], "High %s, %s over the 10 EMA (%s)." % (
            C.px(S.h[k]), _pct(S.h[k], S.e10[k]), C.px(S.e10[k])), li, confirmed=ok))
    # 6. wedge drop: finished leg = the close under both EMAs after the top with no close back over both before the leg
    #    ends; live leg = only a decisive drop on the last bar, which is NOW's (unconfirmed until the leg turns)
    if not live:
        for k in range(top + 1, min(last, L.e + 4) + 1):
            if S.c[k] < _lo_ema(S, k) and not any(S.c[j] > _hi_ema(S, j) for j in range(k + 1, min(last, L.e + 1) + 1)):
                out.append(Mark(k, DROP, S.c[k], "Closed %s under the 10/20 EMA after the up leg." % C.px(S.c[k]), li))
                break
    elif _decisive_drop(S, last) and top < last:
        out.append(Mark(last, DROP, S.c[last], "Closed %s under the 10/20 EMA and the last 5 lows." % C.px(S.c[last]), li,
                        confirmed=False))
    return out


def _down_leg(S, L: Leg, li: int) -> list:
    """Bear crossbacks: price >= 1 ATR under the 10 EMA, then a rally whose high tags it (high <= 20 EMA + 1 ATR), that
    rolls over (a close under both EMAs within 3 bars) and is followed by a lower low. EVERY such failed rally in the leg
    is one (each needs its own push away from the 10 EMA first); the first (it confirms the down leg) and the latest
    BXB_MAX - 1 are kept: in a long decline the
    failed rally a trader sizes a short off is the LATEST one, not only the first (MSTR 11/04, LCID 11/06, IWM 10/29).
    A rally too strong to qualify (high > 20 EMA + 1 ATR) no longer ends the search: the next rally is read."""
    out = []
    k = L.s
    while k <= L.e:
        k0 = next((q for q in range(k, L.e + 1) if S.e10[q] - S.c[q] >= PULL_AWAY_ATR * S.atr[q]), None)
        if k0 is None:
            break
        r = next((q for q in range(k0 + 1, L.e + 1) if S.h[q] >= S.e10[q] - TOUCH_ATR * S.atr[q]), None)
        if r is None:
            break
        j = r
        while j + 1 <= L.e and S.h[j + 1] >= S.e10[j + 1] - TOUCH_ATR * S.atr[j + 1]:
            j += 1
        m = _argmax(S.h, r, j)
        lower_low = any(S.l[q] < min(S.l[k0:r]) for q in range(j, L.e + 1))
        rolled = any(S.c[q] < _lo_ema(S, q) for q in range(m, min(L.e, m + 3) + 1))
        spaced = not out or m - out[-1].k >= BXB_GAP       # keep the EARLIER of two re-tests: no repaint (NVDA 10/21 + 10/28)
        if lower_low and rolled and spaced and S.h[m] <= S.e20[m] + 1.0 * S.atr[m]:
            out.append(Mark(m, BXB, S.h[m], "Rally to the 10/20 EMA (%s) failed." % C.px(S.h[m]), li))
        k = j + 1
    return out if len(out) <= BXB_MAX else [out[0]] + out[-(BXB_MAX - 1):]


def marks(S, LG: list) -> list:
    """Every phase mark of every leg, in bar order (before selection). `confirmed` False = live and not yet confirmed."""
    out = []
    for i, L in enumerate(LG):
        live = i == len(LG) - 1
        out += _up_leg(S, L, LG[i - 1] if i else None, live, i) if L.up else _down_leg(S, L, i)
    L, li = LG[-1], len(LG) - 1
    if not L.up:
        # the live down leg's low is a reversal extension only once it turned (a later close over that bar's high)
        lo_k = _argmin(S.l, L.s, L.e)
        stretch = (S.e10[lo_k] - S.l[lo_k]) / S.atr[lo_k]
        if stretch >= REV_EXT_ATR and lo_k < S.n - 1 and any(S.c[j] > S.h[lo_k] for j in range(lo_k + 1, S.n)):
            out.append(Mark(lo_k, REV, S.l[lo_k], "Low %s, %s under the 10 EMA (%s); turned up." % (
                C.px(S.l[lo_k]), _pct(S.l[lo_k], S.e10[lo_k]), C.px(S.e10[lo_k])), li))
        pop = next((k for k in range(lo_k + 1, S.n) if _decisive_pop(S, k)), None)
        if pop is not None:
            out.append(Mark(pop, POP, S.c[pop], "First close %s back over the 10/20 EMA." % C.px(S.c[pop]), li))
    out.sort(key=lambda m: m.k)
    return out


# ---- selection -------------------------------------------------------------------------------------------------------------
def select(S, M: list, first: int, cap: int = MAX_MARKS) -> list:
    """What is drawn: failed pops/breaks dropped (a wedge drop within 5 bars), a bear crossback right before a reversal
    extension dropped, one mark per side per 5 bars (primary beats
    secondary; same rank keeps the later; a reversal ext. + its pop stay together), one mark per bar (the later phase),
    then the latest `cap` inside the window, in time order."""
    drops = [m.k for m in M if m.phase == DROP]
    M = [m for m in M if not (m.phase in (POP, BNB) and any(0 < d - m.k <= FAIL_GAP for d in drops))]
    # a failed rally that runs straight into the capitulation low is one turn, not two labels on adjacent bars: the
    # reversal extension is drawn, the bear crossback is not (PLTR / IWM 11/19 -> 11/20)
    revs = [m.k for m in M if m.phase == REV]
    M = [m for m in M if not (m.phase == BXB and any(0 < r - m.k <= FLUSH_GAP for r in revs))]
    keep = []
    for m in [m for m in M if m.k >= first]:
        prev = next((q for q in reversed(keep) if q.bear == m.bear), None)
        if keep and m.k == keep[-1].k:
            keep[-1] = m
        elif prev is not None and m.k - prev.k < SAME_SIDE_GAP and not (prev.phase == REV and m.phase == POP):
            if not (prev.phase in PRIMARY and m.phase not in PRIMARY):
                keep[keep.index(prev)] = m
        else:
            keep.append(m)
    return keep[-cap:]


# ---- NOW (point in time: the last bar only) ----------------------------------------------------------------------------------
def _chop(S, k) -> bool:
    """EMAs flat and tangled: |EMA10 - EMA20| < 0.3 ATR on >= 14 of the last 20 bars and the 20 EMA moving < 0.1 ATR a bar."""
    if k < CHOP_LOOK + 10:
        return False
    tangled = sum(1 for j in range(k - CHOP_LOOK + 1, k + 1) if abs(S.e10[j] - S.e20[j]) < CHOP_SPREAD_ATR * S.atr[j])
    slope = abs(S.e20[k] - S.e20[k - 10]) / 10.0
    now_tangled = abs(S.e10[k] - S.e20[k]) < CHOP_SPREAD_ATR * S.atr[k]      # tangled TODAY too (TSLA 12/04 reclaim: 0.52)
    return tangled >= CHOP_BARS and now_tangled and slope < CHOP_SLOPE_ATR * S.atr[k]


def now(S, LG: list, shown: list, pending: tuple = ()) -> tuple:
    """(phase, line, tone) on the last bar. `shown` are the DRAWN marks: NOW cites no other dated mark. `pending` are the
    live leg's unconfirmed marks (D5): NOW reads its STATE from them too (an unconfirmed exhaustion top, a crossback
    still inside its grace), but never prints their date."""
    k = S.n - 1
    c, e10, e20, a = S.c[k], S.e10[k], S.e20[k], S.atr[k]
    st = (c - e10) / a
    side = "over" if c >= e10 else "under"
    L = LG[-1]
    li = len(LG) - 1
    leg_marks = [m for m in shown if m.leg == li]
    last = leg_marks[-1] if leg_marks else None
    state_marks = sorted(leg_marks + [m for m in pending if m.leg == li], key=lambda m: m.k)
    chop = _chop(S, k)
    chop_line = ("10/20 EMA flat and tangled (%s/%s): no edge; a decisive close over %s or under %s starts a leg" % (
        C.px(e10), C.px(e20), C.px(max(S.h[k - 9:k + 1])), C.px(min(S.l[k - 9:k + 1]))))
    if L.up:
        if _decisive_drop(S, k):
            return DROP, "closed %s under the 10/20 EMA and the last 5 lows: the up leg broke; no new longs" % C.px(c), "bear"
        if any(S.c[j] < _lo_ema(S, j) for j in range(k - 2, k + 1)):
            trig = min(_lo_ema(S, k) - 0.2 * a, min(S.l[k - 4:k + 1]))
            return "Testing the EMAs", "closed %s at the 10/20 EMA (%s/%s): a close under %s is a wedge drop; closes over %s hold the leg" % (
                C.px(c), C.px(e10), C.px(e20), C.px(trig), C.px(_hi_ema(S, k))), "neutral"
        fresh_up = last is not None and k - last.k <= 5 and last.phase in (POP, BNB) and c > _hi_ema(S, k)
        if chop and not fresh_up:   # a drawn pop / break this week with the close over the EMAs wins (KLAR 12/01-12/02)
            return "Chop", chop_line, "neutral"
        if st >= NOW_EXT_ATR or any(m.phase == EXH and k - m.k <= 5 and m is state_marks[-1] for m in state_marks) and st >= 1.5:
            return EXH, "%s over the 10 EMA (%s): extended, trim into strength; do not chase, wait for the pullback" % (
                _pct(c, e10), C.px(e10)), "bear"
        lp = max([m.k for m in state_marks if m.phase == POP] or [-1])
        # a dip to the 10 EMA inside XB_MIN_AFTER_POP bars of the pop is the pop holding, not a crossback (KLAR 12/04:
        # day 3 after the 12/01 pop read "EMA crossback: the buy"); it falls through to the pop line below
        if S.l[k] <= e10 + TOUCH_ATR * a and c >= e20 - 0.25 * a and not (lp >= 0 and k - lp < XB_MIN_AFTER_POP):
            first_pb = not any(m.phase == XB and lp < m.k < k - 3 for m in state_marks)
            return (XB if first_pb else "Pullback to the EMAs"), "tagging the 10 EMA (%s) and holding the 20 (%s): the buy; %s" % (
                C.px(e10), C.px(e20), _exit(min(min(S.l[k - 1:k + 1]), e20), c)), "bull"
        hi7, lo7 = max(S.h[k - BNB_LEN + 1:k + 1]), min(S.l[k - BNB_LEN + 1:k + 1])
        if hi7 - lo7 <= BNB_RANGE_ATR * a * 0.75 and lo7 >= e20 - 0.5 * a and c < hi7:
            return "Basing", "tight %s-%s over the rising 10/20 EMA: a close over %s is the base n' break" % (
                C.px(lo7), C.px(hi7), C.px(hi7)), "bull"
        if last and k - last.k <= 5 and last.phase in (POP, XB, BNB):
            return last.phase, "%s %s, %s %s the 10 EMA; %s" % (
                LABEL[last.phase], _md(S, last.k), _pct(c, e10), side, _exit(min(S.l[last.k:k + 1]), c)), "bull"
        since = ("; last: %s %s" % (LABEL[last.phase].lower(), _md(S, last.k))) if last else ""
        return "Up leg", "riding over the rising 10/20 EMA, %s %s the 10%s; next buy is a pullback to the 10 EMA (%s)" % (
            _pct(c, e10), side, since, C.px(e10)), "bull"
    # down leg
    pop = next((m for m in reversed(leg_marks) if m.phase == POP), None)
    rev = next((m for m in reversed(leg_marks) if m.phase == REV), None)
    fresh = _decisive_pop(S, k)
    if c > _hi_ema(S, k) and not pop and not fresh:
        return "Testing the EMAs", "closed %s just over the flat 10/20 EMA (%s/%s): not a wedge pop until a decisive close over %s (the 5-day high)" % (
            C.px(c), C.px(e10), C.px(e20), C.px(max(S.h[k - 5:k]))), "neutral"
    if c > _hi_ema(S, k):
        p = pop.k if pop else k
        # the exit is the pop bar's low (and any lower low since), the same line the up-leg branch prints once the leg
        # turns: PLTR read "a close under 151.51" on 12/01-12/03 and "164.80" on 12/04 for the same 11/27 pop
        return POP, "closed %s back over the 10/20 EMA (%s): first entry; %s" % (
            C.px(c), _md(S, p), _exit(min(S.l[p:k + 1]), c)), "bull"
    if chop:                    # a drawn or fresh pop with the close over the EMAs wins; the quiet states give way
        return "Chop", chop_line, "neutral"
    if pop:
        return "Wedge pop failed", "the %s pop closed back under the 10/20 EMA (%s/%s); %s %s is the line: no longs until a new pop" % (
            _md(S, pop.k), C.px(e10), C.px(e20), "the reversal extension low" if rev else "the leg low",
            C.px(S.l[rev.k] if rev else min(S.l[L.s:k + 1]))), "neutral"
    if rev:
        return REV, "turned up from %s (%s), still under the 10/20 EMA: the wedge pop is a close over %s" % (
            C.px(S.l[rev.k]), _md(S, rev.k), C.px(_hi_ema(S, k))), "neutral"
    if -st >= REV_EXT_ATR:
        return "Down leg, stretched", "%s under the 10 EMA (%s): a reversal extension can form here; no longs until the wedge pop" % (
            _pct(c, e10), C.px(e10)), "bear"
    if S.h[k] >= e10 - TOUCH_ATR * a:
        return BXB, "rallying into the falling 10/20 EMA (%s/%s): resistance; no longs until a close over %s" % (
            C.px(e10), C.px(e20), C.px(_hi_ema(S, k))), "bear"
    return "Down leg", "under the falling 10/20 EMA (%s/%s): no longs while the 10 EMA is under the 20" % (
        C.px(e10), C.px(e20)), "bear"


# ---- the area ----------------------------------------------------------------------------------------------------------------
def read(S, first: Optional[int] = None, unconfirmed: bool = False) -> dict:
    """The whole read for one chart: legs, every mark, the drawn marks and NOW. `first` = first bar of the visible window
    (default the last 180). Lab and tests use this; find() wraps it into Marks."""
    if S.n < MIN_BARS:
        return {"legs": [], "all": [], "shown": [], "now": (NOT_ENOUGH, "%d daily bars; the cycle needs %d" % (S.n, MIN_BARS),
                                                            "neutral")}
    first = max(0, S.n - C.WINDOW) if first is None else first
    LG = legs(S)
    M = marks(S, LG)
    drawable = [m for m in M if m.confirmed or unconfirmed]
    shown = select(S, drawable, first)
    nw = now(S, LG, [m for m in shown if m.confirmed], [m for m in M if not m.confirmed])
    return {"legs": LG, "all": M, "shown": shown, "now": nw}


def _to_mark(S, m: Mark, rank: int, asof: str) -> dict:
    d = S.t(m.k)
    above = m.bear
    detail = {"phase": m.phase, "confirmed": m.confirmed}
    if "base_hi" in m.tags:
        detail["base"] = {"start": S.t(m.tags["base_start"]), "hi": C.rp(m.tags["base_hi"]), "lo": C.rp(m.tags["base_lo"])}
    return K.mark("cycle", "marker", "bear" if above else "bull", LABEL[m.phase], anchors=(d, SLUG[m.phase]),
                  priority=min(100, 40 + 8 * rank + (4 if m.phase in PRIMARY else 0)),
                  status="confirmed" if m.confirmed else "pending",
                  hover_title="%s %s" % (LABEL[m.phase], C.md(d, ref=asof)), hover_text=m.why, detail=detail,
                  price=m.price, d0=d, at="high" if above else "low")


def find(S, ctx, prev=None) -> dict:
    """Area entry point (AREA_API.md): up to 6 cycle markers in the window, oldest first, and `now` -> cycle_now."""
    r = read(S, first=ctx.w0, unconfirmed=bool((ctx.opts or {}).get("cycle_unconfirmed")))
    phase, line, tone = r["now"]
    LG = r["legs"]
    nw = {"phase": phase, "line": line, "tone": tone, "d": ctx.asof,
          "leg": ({"up": LG[-1].up, "since": S.t(LG[-1].s)} if LG else None)}
    out = [_to_mark(S, m, i, ctx.asof) for i, m in enumerate(r["shown"])]
    return {"marks": out, "note": None, "card": None, "now": nw}
