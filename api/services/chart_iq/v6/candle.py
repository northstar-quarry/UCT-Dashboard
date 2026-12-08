"""Chart IQ v6: candlestick analysis (area `candle`). Port of the reviewed prototype `candles_v3.py` (specs/candle.md and
its veteran review) onto the v5 Series, with the BUILD-PLAN rulings: Wilder ATR of the PRIOR bar, no `inside` (C10: it
belongs to the pattern area), "HVC" is "Big volume" (D6), plain-gap marks yield to the gap band (C3), recency in
calendar-month buckets plus a +0.5 bonus for yesterday's marks (1.5).

A candle is marked only when it MATTERED:
  1. shape: the candle is the right shape (thresholds in ATR, so a $1 and a $700 chart read alike);
  2. context: a reversal needs a move into it AND a level, volume or the swing extreme; a volume / gap candle carries
     its context in its own rule (a breakout location, a real gap, heavy volume);
  3. proof: a candle older than NOW_BARS sessions must have mattered: no close beyond its extreme for HOLD_BARS sessions
     and a run of FOLLOW_ATR its way (a plain gap: not half filled). A history reversal must be the swing's extreme.
At most 1 now candle (the last NOW_BARS sessions; it carries the plain-English sentence with the closes that confirm and
cancel it) + CAP_HISTORY history marks. One mark per bar, one name per mark. Zero marks is a valid answer.

Pure: no I/O, no clock. Bar k is judged with bars 0..k (shape, context); its proof reads later bars, never past S.n - 1.
"""
from __future__ import annotations

import math
from typing import Optional

from . import common as C
from . import contract as K

AREA = "candle"
USES_PREV = True

# ---- thresholds (ATR = Wilder 14 of the PRIOR bar; vm = volume / mean of the prior 50 sessions) -------------------------
FIRST_BAR = 21             # an IPO is read from its fourth week (candle floor)
VOL_MIN_SESSIONS = 20      # under this many prior sessions there is no volume multiple at all (never a fake one)
MIN_RANGE_ATR = 0.8        # hammer / shooting star / gap reversal need a real range
DOJI_RANGE_ATR = 0.7
MOVE_INTO_ATR = 2.5        # move over the prior 10 sessions into a one-bar reversal (hammer, star, doji)
MOVE_INTO_2BAR = 2.0       # ... into a two-bar shape (engulfing, key reversal, oops, kicker, gap reversal)
MOVE_LOOK = 10
DOJI_MOVE_ATR = 3.0        # a doji is a top / bottom only after this much move, at the 10-session extreme
LEVEL_ATR = 0.5            # "at a level": within this of the 50-day, 200-day, a confirmed swing pivot or the 20 EMA
PIVOT_F = 5                # swing pivots for the level test: the extreme of +-5 sessions, usable 5 sessions later
PIVOT_LOOK = 160
VOL_HIGH = 1.5             # "on volume"
VOL_HEAVY = 2.0            # big volume / heavy selling with the 50-session volume high, or 2.5x outright
VOL_HUGE = 2.5
GAP_MIN = 0.02             # a gap: open at least 2% past the prior close ...
GAP_ATR = 0.75             # ... and at least 0.75 ATR
GAP_BIG = 0.04
GAPREV_MIN = 0.03          # gap reversal: a gap of at least 3% that was reversed all day
FOLLOW_ATR = 1.5           # a history mark ran this far its way ...
FOLLOW_BARS = 15           # ... within this many sessions
HOLD_BARS = 10             # ... and did not close beyond its extreme for this many sessions
SWING = 10                 # a history reversal is the lowest low / highest high of +-SWING sessions ...
SWING_TOL_ATR = 0.5        # ... within this tolerance looking back (a lower high under an earlier peak is the turn)
SWING_FWD_TOL_ATR = 0.1    # looking forward only a retest to within this counts as the same turn (XLE 8/4: 2 cents)
TURN_SPAN_CAP = 60
LIGHT_VM = 1.0             # a history reversal on under-average volume ...
LIGHT_RUN_ATR = 2.5        # ... must have run this far its way ...
LIGHT_SPAN = 25            # ... or be the extreme of this many sessions each side; otherwise it was a pause, not a
                           # turn (AAPL 9/22: a 0.85x shooting star in an uptrend, a 1.9 ATR dip, beat the 7/31 gap)
RECLAIM_BARS = 5           # a shakeout's flush is bought back within this many sessions
NOW_BARS = 3
NOW_MIN_SCORE = 4.0
SPACING = 5                # history marks at least this many sessions from any other mark
SAME_LABEL_GAP = 15        # never the same label twice within this many sessions
CAP_HISTORY = 3
CAP_GAP_HISTORY = 1        # plain gap days among the history marks: the gap layer owns gaps (candle R4)
CAP_TOTAL = 4
RECENCY_MONTHS = 8         # recency in calendar-month buckets: this month 1.0, RECENCY_MONTHS months back 0.0 (9 was
                           # tried: CELH lost its 11/25 low and XLE gained a bearish mark on its uptrend)
PREV_BONUS = 0.25          # a mark drawn yesterday that still passes every hard rule (BUILD-PLAN 1.5 says +0.5).
                           # Measured on 18 tickers x 7 steps (11/24-12/4): churn 0.103 at 0, 0.25 and 0.5 alike,
                           # but 0.5 locked HOOD's 10/28 gap in over the newly confirmed 11/25 low (one-step
                           # memory renews the bonus every day). 0.25 breaks near-ties without blocking a new turn.
SPLIT_RATIOS = (1 / 2, 1 / 3, 1 / 4, 1 / 5, 1 / 10, 2.0, 3.0, 4.0, 5.0, 10.0)
SPLIT_TOL = 0.015
SPLIT_MAX_VM = 2.0
HALF_DAY_VM = 0.6          # a shortened session (low volume, narrow range) is never the now candle
HALF_DAY_RANGE_ATR = 0.5

PRIORITY_NOW = 80
PRIORITY_HISTORY = (60, 55, 50)    # newest history mark first: the global cap drops the oldest candle first (C8)

LABEL = {
    "hammer": "Hammer", "star": "Shooting star", "bull_engulf": "Engulfing", "bear_engulf": "Engulfing",
    "bull_kr": "Key reversal", "bear_kr": "Key reversal", "oops": "Oops reversal", "doji_top": "Doji",
    "doji_bot": "Doji", "bull_kick": "Kicker", "bear_kick": "Kicker", "hvc": "Big volume", "gap_go": "Gap & go",
    "heavy_sell": "Heavy selling", "gap_down": "Gap down", "gap_up": "Gap up", "shakeout": "Shakeout",
    "bull_gaprev": "Gap reversal", "bear_gaprev": "Gap reversal",
}
BULL = {"bull_gaprev", "hammer", "bull_engulf", "bull_kr", "oops", "doji_bot", "bull_kick", "hvc", "gap_go", "gap_up",
        "shakeout"}
BEAR = {"bear_gaprev", "star", "bear_engulf", "bear_kr", "doji_top", "bear_kick", "heavy_sell", "gap_down"}
REVERSAL = {"bull_gaprev", "bear_gaprev", "hammer", "star", "bull_engulf", "bear_engulf", "bull_kr", "bear_kr", "oops",
            "doji_top", "doji_bot"}
KICKERS = {"bull_kick", "bear_kick"}
TWO_BAR_MOVE = {"bull_engulf", "bear_engulf", "bull_kr", "bear_kr", "oops", "bull_kick", "bear_kick", "bull_gaprev",
                "bear_gaprev"}
TWO_BAR_EXTREME = {"bull_engulf", "bear_engulf", "bull_kick", "bear_kick"}    # measured to the two-bar extreme
VOLUME = {"hvc", "gap_go", "gap_up", "heavy_sell", "gap_down", "bull_kick", "bear_kick"}
GAPS = {"gap_go", "gap_up", "gap_down", "bull_kick", "bear_kick"}
PLAIN_GAPS = {"gap_go", "gap_up", "gap_down"}
WEIGHT = {"bull_gaprev": 3.0, "bear_gaprev": 3.0, "bull_kr": 3.0, "bear_kr": 3.0, "bull_kick": 3.0, "bear_kick": 3.0,
          "shakeout": 3.0, "gap_go": 2.8, "gap_down": 2.8, "hvc": 2.6, "heavy_sell": 2.6, "bull_engulf": 2.4,
          "bear_engulf": 2.4, "gap_up": 2.4, "oops": 2.3, "hammer": 2.2, "star": 2.2, "doji_top": 0.8, "doji_bot": 0.8}
MEANING = {
    "hammer": "sellers pushed it down, buyers drove it back to close near the high",
    "star": "buyers pushed it up, sellers drove it back to close near the low",
    "bull_engulf": "a green body swallowed the prior red one; buyers took control",
    "bear_engulf": "a red body swallowed the prior green one; sellers took control",
    "bull_kr": "took out the prior low, then closed over the prior high; a one-day turn up",
    "bear_kr": "took out the prior high, then closed under the prior low; a one-day turn down",
    "oops": "opened under the prior low and closed back over it; the sellers were trapped",
    "doji_top": "opened and closed at the same price after a run; the buying stalled",
    "doji_bot": "opened and closed at the same price at support after a drop; the selling stalled",
    "bull_kick": "a red day, then a gap up over its open that held; sentiment flipped overnight",
    "bear_kick": "a green day, then a gap down under its open that held; sentiment flipped overnight",
    "hvc": "a strong close on the heaviest volume in weeks; big buyers",
    "gap_go": "gapped up and kept going to a strong close; real demand, not a fade",
    "heavy_sell": "a weak close on the heaviest volume in weeks; big sellers",
    "gap_down": "gapped down and the gap held at the close; real supply",
    "gap_up": "gapped up and the gap held at the close; real demand",
    "shakeout": "a heavy-volume flush that was bought back within days; weak holders shaken out",
    "bull_gaprev": "gapped down on heavy volume and closed near the high; the sellers were absorbed",
    "bear_gaprev": "gapped up on heavy volume and closed near the low; the buyers were absorbed",
}


# ------------------------------------------------------------------------------------------------------- the chart view

class Chart:
    """Per-chart arrays every rule reads, computed once: the prior bar's ATR, the volume multiple, confirmed swing
    pivots, split and half-day flags. Index k uses bars 0..k only (pivots carry their confirmation bar)."""

    def __init__(self, S: C.Series):
        self.S = S
        self.n = n = S.n
        self.a = [max(C.atr_prior(S, k), 1e-9) for k in range(n)]
        self.vm = [C.vol_mult(S, k, 50, VOL_MIN_SESSIONS) for k in range(n)]
        self.piv = C.fractal(S, PIVOT_F, "both")
        self.split = [False] * n
        for k in range(1, n):
            r = S.o[k] / S.c[k - 1] if S.c[k - 1] else 1.0
            vm = self.vm[k]
            if (vm is None or vm < SPLIT_MAX_VM) and any(abs(r / x - 1) <= SPLIT_TOL for x in SPLIT_RATIOS):
                self.split[k] = True

    def vmv(self, k: int) -> float:
        """The volume multiple, 0.0 when unknown (so no volume rule can pass on a guess)."""
        return self.vm[k] or 0.0

    def skip(self, k: int) -> bool:
        """A split bar is not a gap, and it is not a prior bar for the next one."""
        return self.split[k] or (k > 0 and self.split[k - 1])

    def half_day(self, k: int) -> bool:
        vm = self.vm[k]
        return vm is not None and vm < HALF_DAY_VM and (self.S.h[k] - self.S.l[k]) < HALF_DAY_RANGE_ATR * self.a[k]

    def md(self, k: int) -> str:
        return C.md(self.S.t(k))


def _vol_note(B: Chart, k: int) -> list:
    vm = B.vm[k]
    return [] if vm is None else ["%.1fx volume" % vm]


def _level(B: Chart, k: int, price: float, side: str) -> Optional[str]:
    """The level `price` sits on at bar k (knowable before k), or None. side 'low' = a support test, 'high' = a
    resistance test. Order: the 50-day, the 200-day, a confirmed swing pivot of the last PIVOT_LOOK sessions, the
    20 EMA. Piercing an MA and closing back on the right side counts."""
    S = B.S
    tol = LEVEL_ATR * B.a[k]

    def on(ma):
        if not ma:
            return False
        if abs(price - ma) <= tol:
            return True
        if side == "low":
            return S.l[k] < ma < S.c[k] and S.c[k - 1] > ma
        return S.h[k] > ma > S.c[k] and S.c[k - 1] < ma

    for nm, ma in (("50-day", S.s50[k]), ("200-day", S.s200[k])):
        if on(ma):
            return "the %s (%s)" % (nm, C.px(ma))
    best = None
    for sw in B.piv:
        if sw.confirmed >= k or k - sw.k > PIVOT_LOOK:
            continue
        d = abs(price - sw.p)
        if d <= tol and (best is None or (d, sw.k) < best[0]):
            best = ((d, sw.k), sw)
    if best is not None:
        sw = best[1]
        return "the %s level (%s)" % (B.md(sw.k), C.px(sw.p))
    if on(S.e20[k]):
        return "the 20 EMA (%s)" % C.px(S.e20[k])
    return None


# ----------------------------------------------------------------------------------------------------- step 1: shape

def shapes(B: Chart, k: int) -> list:
    """Every candle shape bar k matches (internal keys; 'doji' is resolved to a top or a bottom in context())."""
    S = B.S
    if k < FIRST_BAR or k >= B.n or B.skip(k):
        return []
    o, h, l, c = S.o[k], S.h[k], S.l[k], S.c[k]
    po, ph, pl, pc = S.o[k - 1], S.h[k - 1], S.l[k - 1], S.c[k - 1]
    a = B.a[k]
    rng = h - l
    if rng <= 0 or pc <= 0:
        return []
    body, uw, lw = abs(c - o), h - max(o, c), min(o, c) - l
    cp = (c - l) / rng
    vm = B.vmv(k)
    gap = o / pc - 1
    out = []
    if l < pl and c > ph and rng >= 1.2 * a and cp >= 0.7:
        out.append("bull_kr")
    if h > ph and c < pl and rng >= 1.2 * a and cp <= 0.3:
        out.append("bear_kr")
    if o < pl - 0.1 * a and c > pl and cp >= 0.6 and "bull_kr" not in out:
        out.append("oops")
    pbody = abs(pc - po)
    if pc < po and c > o and o <= pc + 0.25 * a and c >= po and body >= 0.6 * a and body >= 1.2 * pbody and cp >= 0.65:
        out.append("bull_engulf")
    if pc > po and c < o and o >= pc - 0.25 * a and c <= po and body >= 0.6 * a and body >= 1.2 * pbody and cp <= 0.35:
        out.append("bear_engulf")
    if (pc < po and pbody >= 0.4 * a and o >= po and gap >= GAP_MIN and o - pc >= GAP_ATR * a and vm >= 1.0
            and c >= o and cp >= 0.5):
        out.append("bull_kick")
    if (pc > po and pbody >= 0.4 * a and o <= po and gap <= -GAP_MIN and pc - o >= GAP_ATR * a and vm >= 1.0
            and c <= o and cp <= 0.5):
        out.append("bear_kick")
    if o < pl and gap <= -GAPREV_MIN and c > o and cp >= 0.7 and vm >= VOL_HIGH and rng >= MIN_RANGE_ATR * a:
        out.append("bull_gaprev")
    if o > ph and gap >= GAPREV_MIN and c < o and cp <= 0.3 and vm >= VOL_HIGH and rng >= MIN_RANGE_ATR * a:
        out.append("bear_gaprev")
    if rng >= MIN_RANGE_ATR * a and lw >= 2 * body and lw >= 0.55 * rng and uw <= 0.25 * rng:
        out.append("hammer")
    if rng >= MIN_RANGE_ATR * a and uw >= 2 * body and uw >= 0.55 * rng and lw <= 0.25 * rng:
        out.append("star")
    if body <= 0.1 * rng and rng >= DOJI_RANGE_ATR * a:
        out.append("doji")
    hi20, lo20 = max(S.h[k - 20:k]), min(S.l[k - 20:k])
    top_v = S.v[k] >= max(S.v[max(0, k - 50):k])
    heavy = B.vm[k] is not None and (vm >= VOL_HUGE or (top_v and vm >= VOL_HEAVY))
    gap_up = o > ph and gap >= GAP_MIN and o - pc >= GAP_ATR * a and vm >= (1.2 if gap >= GAP_BIG else VOL_HIGH)
    gap_dn = o < pl and gap <= -GAP_MIN and pc - o >= GAP_ATR * a and vm >= (1.2 if gap <= -GAP_BIG else VOL_HIGH)
    s50 = S.s50[k]
    if gap_up and c >= o and cp >= 0.5:
        out.append("gap_go")
    elif gap_up and c > ph and gap >= GAP_BIG:
        out.append("gap_up")
    elif heavy and c > pc and cp >= 0.6 and c - pc >= 0.8 * a and (
            c > hi20 or (s50 and c > s50 > pc) or c > S.e20[k] > pc):
        out.append("hvc")
    if gap_dn and c < pl and (c <= o or gap <= -GAP_BIG):
        out.append("gap_down")
    elif heavy and c < pc and cp <= 0.35 and pc - c >= 0.8 * a and (c < lo20 or (s50 and c < s50 < pc)):
        out.append("heavy_sell")
    return out


# --------------------------------------------------------------------------------------------------- step 2: context

def context(B: Chart, k: int, name: str):
    """(name, score, notes) for one shape at bar k in context, or None. 'doji' resolves to doji_top / doji_bot here."""
    S = B.S
    a = B.a[k]
    hi10, lo10 = max(S.h[k - MOVE_LOOK:k]), min(S.l[k - MOVE_LOOK:k])
    two = name in TWO_BAR_EXTREME
    lo_k = min(S.l[k], S.l[k - 1]) if two else S.l[k]
    hi_k = max(S.h[k], S.h[k - 1]) if two else S.h[k]
    drop, rise = (hi10 - lo_k) / a, (hi_k - lo10) / a
    vm = B.vmv(k)
    if name == "doji":
        if rise >= DOJI_MOVE_ATR and S.h[k] >= hi10:
            name = "doji_top"
        elif drop >= DOJI_MOVE_ATR and S.l[k] <= lo10:
            name = "doji_bot"
        else:
            return None
    score, notes = WEIGHT[name], []
    bull = name in BULL
    if name in REVERSAL or name in KICKERS:
        need = MOVE_INTO_2BAR if name in TWO_BAR_MOVE else MOVE_INTO_ATR
        move = drop if bull else rise
        if move < need:
            return None
        lvl = _level(B, k, S.l[k] if bull else S.h[k], "low" if bull else "high")
        extreme = S.l[k] <= lo10 if bull else S.h[k] >= hi10
        on_vol = vm >= VOL_HIGH
        if not (lvl or on_vol or extreme):
            return None
        if name.startswith("doji") and not (lvl and extreme):
            return None                       # a doji alone at a low is indecision, not a reversal
        score += min(2.0, move / 3)
        notes.append(("after a %.0f%% pullback" % (100 * (1 - lo_k / hi10))) if bull else
                     ("after a %.0f%% run" % (100 * (hi_k / lo10 - 1))))
        if lvl:
            score += 1.5
            notes.append(("at " if bull else "into ") + lvl)
        if on_vol:
            score += min(1.5, vm - 1)
            notes += _vol_note(B, k)
    if name in VOLUME:
        if name in GAPS:
            g = 100 * (S.o[k] / S.c[k - 1] - 1)
            notes.append("gap %+.1f%%" % g)
            score += min(2.5, abs(g) / 3)
        if not any(x.endswith("volume") for x in notes):
            notes += _vol_note(B, k)
        score += min(3.0, 1.2 * math.log2(max(vm, 1.0)))
        if bull and S.c[k] > max(S.h[k - 20:k]):
            notes.append("new 20-day high")
            score += 0.5
        if not bull and S.c[k] < min(S.l[k - 20:k]):
            notes.append("new 20-day low")
            score += 0.5
    return name, score, notes


# ----------------------------------------------------------------------------------------------------- step 3: proof

def gap_mid(S: C.Series, k: int) -> float:
    """The middle of bar k's opening gap: a plain gap fails (and its now sentence cancels) on a close back past it."""
    return (S.c[k - 1] + S.o[k]) / 2


def outcome(B: Chart, k: int, bull: bool, name: str = ""):
    """What price did after bar k: ('confirmed' | 'failed' | 'pending', run in ATR its way). A candle fails on a close
    beyond its extreme within HOLD_BARS; a plain gap fails only on a close back past the middle of the gap and needs no
    further run (the gap is the move)."""
    S = B.S
    a = B.a[k]
    if k >= B.n - 1:
        return "pending", 0.0
    nxt = range(k + 1, min(B.n, k + 1 + HOLD_BARS))
    plain = name in PLAIN_GAPS
    if bull:
        line = gap_mid(S, k) if plain else S.l[k]
        failed = any(S.c[j] < line for j in nxt)
        run = (max(S.h[k + 1:k + 1 + FOLLOW_BARS]) - S.c[k]) / a
    else:
        line = gap_mid(S, k) if plain else S.h[k]
        failed = any(S.c[j] > line for j in nxt)
        run = (S.c[k] - min(S.l[k + 1:k + 1 + FOLLOW_BARS])) / a
    if failed:
        return "failed", run
    if plain:
        return ("confirmed" if k + HOLD_BARS < B.n else "pending"), max(run, 0.0)
    return ("confirmed" if run >= FOLLOW_ATR else "pending"), run


def is_swing_extreme(B: Chart, k: int, bull: bool, two_bar: bool = False) -> bool:
    """The candle (or, for a two-bar shape, the pair) is THE turn of +-SWING sessions. Looking back, a lower high / higher
    low within SWING_TOL_ATR of an earlier extreme still names the turn (NKE 11/17 under the 11/4 high). Looking
    forward only a retest within SWING_FWD_TOL_ATR is the same turn: a later bar that takes the candle's extreme out by
    more within SWING sessions means the turn came later (HOOD 9/8 Key reversal at 125.25, then 126.41 on 9/18)."""
    S = B.S
    lo, hi = max(0, k - SWING), min(B.n, k + SWING + 1)
    tol, fwd = SWING_TOL_ATR * B.a[k], SWING_FWD_TOL_ATR * B.a[k]
    if bull:
        x = min(S.l[k], S.l[k - 1]) if two_bar else S.l[k]
        return x <= min(S.l[lo:k + 1]) + tol and (k + 1 >= hi or x <= min(S.l[k + 1:hi]) + fwd)
    x = max(S.h[k], S.h[k - 1]) if two_bar else S.h[k]
    return x >= max(S.h[lo:k + 1]) - tol and (k + 1 >= hi or x >= max(S.h[k + 1:hi]) - fwd)


def turn_span(B: Chart, k: int, bull: bool, cap: int = TURN_SPAN_CAP) -> int:
    """Sessions on EACH side bar k stays the extreme (within SWING_TOL_ATR): the size of the turn it names. The right
    edge of the data counts as still the extreme (a fresh low is a turn)."""
    S = B.S
    tol = SWING_TOL_ATR * B.a[k]
    x = S.l[k] if bull else S.h[k]
    span = 0
    for d in range(1, cap + 1):
        lo, hi = k - d, k + d
        if lo < 0:
            break
        side = [lo] + ([hi] if hi < B.n else [])
        if bull and min(S.l[j] for j in side) < x - tol:
            break
        if not bull and max(S.h[j] for j in side) > x + tol:
            break
        span = d
    return span


def flush(B: Chart, k: int) -> bool:
    """A down close to a 10-session low on volume: a gap down >= 2% on >= 1.2x, or >= 1.8x outright."""
    S = B.S
    if B.skip(k) or S.c[k] >= S.c[k - 1] or S.l[k] > min(S.l[k - MOVE_LOOK:k]):
        return False
    gap = S.o[k] / S.c[k - 1] - 1
    vm = B.vmv(k)
    return (gap <= -GAP_MIN and vm >= 1.2) or vm >= 1.8


def reclaim(B: Chart, k: int) -> Optional[int]:
    """The bar that bought the flush at k back (a close over the pre-flush close) within RECLAIM_BARS, with no close
    under the flush low first; None otherwise."""
    S = B.S
    for j in range(k + 1, min(B.n, k + 1 + RECLAIM_BARS)):
        if S.c[j] < S.l[k]:
            return None
        if S.c[j] > S.c[k - 1]:
            return j
    return None


def judge(B: Chart, k: int, name: str, score: float, notes: list, recent: bool) -> Optional[dict]:
    """The after-the-fact rules for one reading of bar k. The candidate dict, or None."""
    bull = name in BULL
    state, run = outcome(B, k, bull, name)
    if name == "shakeout" and state != "failed":
        state = "confirmed" if run >= FOLLOW_ATR else "pending"
    if not recent:
        if state != "confirmed" and not (name in PLAIN_GAPS and state == "pending"):
            return None                        # a not-yet-half-filled gap is still standing; anything else must be proven
        if (name in REVERSAL or name in KICKERS) and not is_swing_extreme(B, k, bull, name in TWO_BAR_EXTREME):
            return None                        # a history reversal names THE turn, never a wiggle inside a move
        span = turn_span(B, k, bull) if (name in REVERSAL or name in KICKERS or name == "shakeout") else 0
        if name in REVERSAL and B.vmv(k) < LIGHT_VM and run < LIGHT_RUN_ATR and span < LIGHT_SPAN:
            return None                        # light volume, a small reaction, a small turn: a pause, not a turn
        if name not in PLAIN_GAPS:
            score += min(3.0, run / 2)
        if span:
            score += min(1.5, span / 25)
    elif state == "failed":
        return None                            # a fresh candle a later close already cancelled: say nothing
    return {"k": k, "name": name, "score": score, "notes": notes, "bull": bull, "state": state, "recent": recent,
            "run": run, "t": B.S.t(k)}


def candidates(B: Chart, first: int) -> list:
    """Every bar's best surviving reading (one per bar), from `first` to the last bar."""
    S = B.S
    n = B.n
    out = []
    for k in range(max(FIRST_BAR, first), n):
        if B.skip(k):
            continue
        recent = k >= n - NOW_BARS
        readings = []
        for shp in shapes(B, k):
            r = context(B, k, shp)
            if r:
                readings.append(r)
        if flush(B, k):
            j = reclaim(B, k)
            if j is not None:
                readings.append(("shakeout", WEIGHT["shakeout"] + min(2.0, B.vmv(k) / 2) + 0.5,
                                 _vol_note(B, k) + ["reclaimed %s" % B.md(j)]))
        best = None
        for name, score, notes in readings:
            c = judge(B, k, name, score, list(notes), recent)
            if c and (best is None or c["score"] > best["score"]):
                best = c
        if best:
            out.append(best)
    return out


# ------------------------------------------------------------------------------------------------- step 4: pick + text

def recency(asof: str, d: str) -> float:
    """Calendar-month bucket recency: 1.0 this month, falling to 0.0 RECENCY_MONTHS months back. It moves only when the
    month turns, never when the window slides by a day (candle R2)."""
    months = (int(asof[:4]) * 12 + int(asof[5:7])) - (int(d[:4]) * 12 + int(d[5:7]))
    return max(0.0, 1.0 - months / RECENCY_MONTHS)


def mark_id(d: str) -> str:
    return C.mark_id(AREA, d)


def select(B: Chart, cands: list, left: int, asof: str, prev_ids: set) -> list:
    """The now candle (at most 1) and the history marks (at most CAP_HISTORY), by the spacing and one-turn rules.
    `left` is the first bar of the CHART (the window start), not FIRST_BAR: the left-edge rule asks for SWING bars of
    visible chart before a history mark, and an IPO's chart starts at bar 0 (BSP 8/11, its post-IPO top at bar 28, was
    hidden by measuring from bar 21)."""
    S = B.S
    now = [c for c in cands if c["recent"] and c["score"] >= NOW_MIN_SCORE and not B.half_day(c["k"])]
    now.sort(key=lambda c: (-(c["score"] + (PREV_BONUS if mark_id(c["t"]) in prev_ids else 0.0)), -c["k"]))
    now = now[:1]

    def rank(c):
        r = c["score"] * (0.8 + 0.2 * recency(asof, c["t"]))
        return r + (PREV_BONUS if mark_id(c["t"]) in prev_ids else 0.0)

    hist = [c for c in cands if not c["recent"] and c["k"] >= left + SWING]    # >= SWING bars of chart on its left
    hist.sort(key=lambda c: (-rank(c), -c["k"]))
    picked = list(now)
    for c in hist:
        if len(picked) - len(now) >= CAP_HISTORY:
            break
        if c["name"] in PLAIN_GAPS and sum(p["name"] in PLAIN_GAPS and not p["recent"]
                                           for p in picked) >= CAP_GAP_HISTORY:
            continue
        if any(abs(c["k"] - p["k"]) < SPACING for p in picked):
            continue
        if any(LABEL[c["name"]] == LABEL[p["name"]] and abs(c["k"] - p["k"]) < SAME_LABEL_GAP for p in picked):
            continue
        if any(c["bull"] == p["bull"] and not p["recent"] and abs(c["k"] - p["k"]) <= SWING for p in picked):
            continue                           # one mark per turn (the now candle is exempt)
        picked.append(c)
    return sorted(picked[:CAP_TOTAL], key=lambda c: c["k"])


def levels(B: Chart, c: dict):
    """(confirm, cancel): the closes that confirm and cancel a candle. confirm is the bar's far extreme its way (None for
    a shakeout: it holds while its low holds); cancel is the other extreme, or the gap's middle for a plain gap (the
    same line outcome() fails it on: one authority)."""
    S, k, bull = B.S, c["k"], c["bull"]
    confirm, cancel = (S.h[k], S.l[k]) if bull else (S.l[k], S.h[k])
    if c["name"] == "shakeout":
        confirm = None
    if c["name"] in PLAIN_GAPS:
        cancel = gap_mid(S, k)
    return confirm, cancel


def confirmed_on(B: Chart, c: dict, confirm: Optional[float]) -> Optional[int]:
    """The first later session whose close already confirmed the candle, or None."""
    if confirm is None:
        return None
    S = B.S
    for j in range(c["k"] + 1, B.n):
        if (S.c[j] > confirm) if c["bull"] else (S.c[j] < confirm):
            return j
    return None


def _cap(s: str) -> str:
    return s[:1].upper() + s[1:]


def now_text(B: Chart, c: dict, confirm, cancel, conf_j: Optional[int]) -> str:
    """'<Label> <m/d>: <meaning> (<context>). A close over X confirms it; a close under Y cancels it.'"""
    S, k, name, bull = B.S, c["k"], c["name"], c["bull"]
    notes = c["notes"]
    head = "%s %s: %s%s." % (LABEL[name], B.md(k), MEANING[name], (" (%s)" % ", ".join(notes)) if notes else "")
    if name == "shakeout":
        return head + " It holds while %s holds." % C.px(S.l[k])
    w_ok, w_x = ("over", "under") if bull else ("under", "over")
    tail = " (half the gap filled)" if name in PLAIN_GAPS else ""
    if conf_j is not None:
        return head + " Confirmed %s (closed %s); a close %s %s%s cancels it." % (
            B.md(conf_j), C.px(S.c[conf_j]), w_x, C.px(cancel), tail)
    return head + " A close %s %s confirms it; a close %s %s%s cancels it." % (
        w_ok, C.px(confirm), w_x, C.px(cancel), tail)


def hover_text(B: Chart, c: dict, confirm, cancel, conf_j) -> str:
    """One sentence, at most contract.HOVER_TEXT_MAX: the meaning, its context (trimmed from the end to fit) and, for
    the now candle, the closes that confirm / cancel it."""
    name, bull = c["name"], c["bull"]
    tail = ""
    if c["recent"]:
        w_ok, w_x = ("over", "under") if bull else ("under", "over")
        half = " (half filled)" if name in PLAIN_GAPS else ""
        if name == "shakeout":
            tail = " Holds while %s holds." % C.px(B.S.l[c["k"]])
        elif conf_j is not None:
            tail = " Confirmed %s; a close %s %s%s cancels it." % (B.md(conf_j), w_x, C.px(cancel), half)
        else:
            tail = " A close %s %s confirms it; %s %s%s cancels it." % (w_ok, C.px(confirm), w_x, C.px(cancel), half)
    notes = list(c["notes"])
    while True:
        s = "%s%s.%s" % (_cap(MEANING[name]), (" (%s)" % ", ".join(notes)) if notes else "", tail)
        if len(s) <= K.HOVER_TEXT_MAX:
            return s
        if notes:
            notes.pop()
        elif tail:
            tail = ""
        else:
            return s[:K.HOVER_TEXT_MAX]


def to_mark(B: Chart, c: dict, priority: int) -> dict:
    S, k, name, bull = B.S, c["k"], c["name"], c["bull"]
    d = S.t(k)
    at = "low" if bull else "high"
    confirm, cancel = levels(B, c)
    conf_j = confirmed_on(B, c, confirm) if c["recent"] else None
    status = "confirmed" if (c["state"] == "confirmed" or conf_j is not None) else "pending"
    detail = {"pattern": name, "now": c["recent"], "context": list(c["notes"])}
    if c["recent"]:
        detail["confirm"] = None if confirm is None else C.rp(confirm)
        detail["cancel"] = C.rp(cancel)
    if name in PLAIN_GAPS:
        detail["gap_mid"] = C.rp(gap_mid(S, k))
    m = K.mark(AREA, "marker", "bull" if bull else "bear", LABEL[name], anchors=(d,), priority=priority,
               status=status, yields_to=["gap:%s" % d] if name in PLAIN_GAPS else [],
               hover_title="%s %s" % (LABEL[name], B.md(k)), hover_text=hover_text(B, c, confirm, cancel, conf_j),
               detail=detail, d0=d, at=at, price=S.l[k] if at == "low" else S.h[k])
    if c["recent"]:
        m["_now"] = {"text": now_text(B, c, confirm, cancel, conf_j), "id": m["id"],
                     "confirm": detail["confirm"], "cancel": detail["cancel"]}
    return m


def find(S: C.Series, ctx: C.Ctx, prev: Optional[list] = None) -> dict:
    """The candle area: up to 1 now candle + CAP_HISTORY history marks, and the now sentence for `candle_now`."""
    empty = {"marks": [], "note": None, "card": None, "now": None}
    if S.n < C.FLOORS[AREA] + 1:
        return empty
    B = Chart(S)
    first = max(FIRST_BAR, ctx.w0)
    picked = select(B, candidates(B, first), ctx.w0, ctx.asof, C.prev_ids(prev))
    hist = [c for c in picked if not c["recent"]]
    prio = {id(c): PRIORITY_HISTORY[min(i, len(PRIORITY_HISTORY) - 1)]
            for i, c in enumerate(sorted(hist, key=lambda c: -c["k"]))}
    marks, now = [], None
    for c in picked:
        m = to_mark(B, c, PRIORITY_NOW if c["recent"] else prio[id(c)])
        nw = m.pop("_now", None)
        if nw is not None:
            now = nw
        marks.append(m)
    return {"marks": marks, "note": None, "card": None, "now": now}
