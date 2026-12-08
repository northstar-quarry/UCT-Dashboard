"""Chart IQ v6: trendlines and channels, the way a swing trader draws them by hand (BUILD-PLAN U3, specs/trend.md).

Port of the reviewed prototype ``lab/chart_iq_rebuild/scratch/trend_review/trendlines_v2.py`` with every veteran-review
change (6b coherence, the live test cannot make the span, MIN_BARS 40, the trend rail needs 3 touches, 3 + 3 over 40
bars, origin slack, fan lines are one mark, budget 2 lines OR 1 channel). The prototype's ``settle`` replay hook is gone;
day-to-day stickiness is the plan's section 1.5 one-step memory (``prev``, see ``_sticky``). Rule 13 (wedges and
triangles) is NOT built in v6.0 (D7).

How a trader draws a line, as rules (all distances in Wilder ATR(14) at the bar in question; slopes in price per BAR on a
linear axis, the projection the client's ``along()`` uses; only the 180 bars on screen are read, so every anchor shows):
  1. Anchor on two confirmed 4-bar swing points at least MIN_GAP bars apart: support under swing lows, resistance over
     swing highs. Steeper than MAX_SLOPE_ATR per bar is a spike, not a trend.
  2. Never through a candle BODY between the anchors (closes within BODY_TOL, opens within OPEN_TOL). Wicks may probe.
  3. Three touches or it is not a line. Today's bar may be the third touch (a live test) but never supplies the span.
  4. Broken by two closes in a row through it, or one close BREAK_HARD through. A broken line is drawn dashed to the break
     for BROKEN_KEEP bars (D2/C9), and dropped once price has since closed back across it by RECLAIM on any session
     (the break was a shakeout; the prototype read only today's close, which flickered on SPY 11/30-12/04).
  5. It must matter now (MAX_DIST_ATR; MAX_DIST_STRONG for a 4+ touch line that defines the trend; at any of the last
     DIST_LOOKBACK closes, so a line at the cap does not flicker; and never more than MAX_DIST_PCT of the price away,
     the distance rule yesterday's line does not skip; a 3-touch counter-trend line is drawn alone only within
     WEAK_DIST_ATR and no steeper than COUNTER_SLOPE_ATR), price must trade off it (HUG_MAX, MAX_TOUCH_GAP), it must slope (flat lines are S/R's), and a counter-trend line must be coherent.
  6. A channel is a line plus the parallel through the opposite swings, with its own touch, alternation, spread, inside,
     width and origin rules (``_channel_for``).
  7. Budget: 2 lines OR 1 channel, never two marks that say the same thing.

Labels are the closed vocabulary (C10): ``Uptrend line``, ``Downtrend line``, ``Support line``, ``Resistance line``,
``Rising channel``, ``Falling channel``. A break is NOT in the label: it is ``status: broken``, ``dash``, ``ext_to`` and
the hover title (``Falling channel · broke out``).
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Optional

from . import common as C
from . import contract as K

USES_PREV = True          # the composer passes yesterday's trend marks as `prev` (BUILD-PLAN 1.5)

AREA = "trend"
FRACTAL = 4               # swing point = the extreme of the FRACTAL bars on each side (confirmed FRACTAL bars later)
OPP_FRACTAL = 3           # the opposite rail of a channel is fitted to 3-bar swings
LOCAL = 2                 # a touch is a local extreme of LOCAL bars each side
MIN_GAP = 8               # bars between the two anchors
MIN_SPAN = 20             # bars from the first anchor to the last touch before any live test
TOUCH_TOL = 0.35          # x ATR: a wick within this of the line touches it (its body must hold within the same)
TOUCH_SEP = 5             # bars: touches closer than this are one touch (the closer one is kept)
BODY_TOL = 0.15           # x ATR: a close this far through the line is a violation (and, after it, half a break)
OPEN_TOL = 0.6            # x ATR: an open this far through between the anchors rejects the line
BREAK_HARD = 0.75         # x ATR: one close this far through breaks the line at once
RECLAIM = 0.5             # x ATR: a broken line price has since closed back across by this much is spent (shakeout)
BROKEN_KEEP = 10          # bars a broken line or channel stays on the chart (D2 / C9)
MAX_DIST_ATR = 4.0        # an unbroken line must project within this of the last close ...
MAX_DIST_STRONG = 10.0    # ... or this for a 4+ touch uptrend / downtrend line (MSTR after its capitulation)
MAX_SLOPE_ATR = 0.8       # |slope| per bar in ATR: steeper is a spike
HUG_MAX = 3.0             # mean |close - line| in ATR from the anchor to the end
MAX_TOUCH_GAP = 45        # bars: two touches further apart than this (and than half the span) leave the line unproved
SIDEWAYS = 1.5            # x ATR: total drift over the span under this is a horizontal level (S/R owns it)
COHERE_ATR = 1.0          # x ATR: rule 6b, counter-trend coherence tolerance
CHANNEL_INSIDE = 0.85     # share of closes between the rails (within 0.25 ATR) up to the break
CHANNEL_MIN_W = 2.0       # x ATR: narrower is one line
CHANNEL_MAX_W = 7.0       # x ATR: wider is two unrelated lines
OPP_TOL = TOUCH_TOL * 1.4  # x ATR: opposite-rail touch tolerance (0.49)
RAIL_SPREAD = 0.4         # each rail's touches cover this share of the channel's length
ORIGIN_SHARE = 0.2        # a falling channel's highest high (rising: lowest low) sits in its first 20%
ORIGIN_SLACK = 6          # bars: no rail touch earlier than this before that extreme (fitted on 3 cases: watch it)
OPP3_SPAN = 40            # bars: a longer channel needs 3 touches on both rails
MIN_BARS = 40             # bars on screen below which the area draws nothing (also common.FLOORS["trend"])
EXTEND_BARS = 3           # live lines run this many bars past the last bar (client)
STICKY_BONUS = 1.0        # section 1.5: rank bonus for yesterday's mark (soft gate: score ties)
STICKY_FLAT = 0.8         # section 1.5: yesterday's line stays a sloped line down to 0.8 x SIDEWAYS (hysteresis)
DIST_LOOKBACK = 3         # sessions: a line within the distance cap at any of the last 3 closes is near enough
MAX_DIST_PCT = 0.35       # a live line this far from price (share of the close) is history, not a level: HARD, sticky
                          # or not (MSTR 2026-12-04: a 5-touch downtrend line 106% above a crashed price, 8 ATR)
WEAK_DIST_ATR = 3.0       # x ATR: a 3-touch counter-trend line (falling support, rising resistance) is the weakest mark
                          # and is drawn alone only while price is near it, sticky or not (``_weak_far``)
COUNTER_SLOPE_ATR = 0.2   # |slope| per bar in ATR: a falling support / rising resistance line steeper than this joins the
                          # lows of a waterfall (NVDA 10/23 -> 11/20 at 0.33, HOOD 10/15 at 0.24; every counter-trend line
                          # a trader signed off on in 27 tickers x 22 dates was <= 0.16). Not drawn alone; a channel rail
                          # may be steeper (the channel's own rules judge it)
PRIORITY = (72, 58)       # first and second mark in this area (the composer drops the lowest first, C8)
MAX_MARKS = 2


# ------------------------------------------------------------------------------------------------------------- model

@dataclass
class Line:
    side: str                  # "support" | "resistance"
    a: int                     # anchor bars (indices into S)
    b: int
    pa: float
    slope: float               # price per bar
    touches: list = field(default_factory=list)
    broke: Optional[int] = None
    score: float = 0.0
    hug: float = 0.0           # mean |close - line| in ATR from the anchor to the end
    max_gap: int = 0           # longest stretch between two touches
    live: bool = False         # the last touch is today's bar (a live test)
    span_end: int = 0          # the last CONFIRMED touch: where the line's span ends (rule 3)
    sticky: bool = False       # drawn yesterday (section 1.5)

    def at(self, k):
        return self.pa + self.slope * (k - self.a)

    @property
    def defines_trend(self):
        """An uptrend line (rising support) or a downtrend line (falling resistance)."""
        return (self.side == "support") == (self.slope > 0)


@dataclass
class Channel:
    base: Line
    offset: float              # opposite rail = base + offset
    opp_touches: list
    score: float = 0.0
    broke: Optional[int] = None
    broke_side: Optional[str] = None


class _View:
    """The bars the area reads: S, the visible window [w0, last] and the yardstick ATR of the last bar."""

    def __init__(self, S, ctx):
        self.S = S
        self.o, self.h, self.l, self.c, self.atr = S.o, S.h, S.l, S.c, S.atr
        self.w0, self.last = ctx.w0, ctx.k
        self.A = S.atr[ctx.k]
        self._sw = {}

    def t(self, k):
        return self.S.t(k)

    def swings(self, side, f=FRACTAL):
        key = (side, f)
        if key not in self._sw:
            kind = "L" if side == "support" else "H"
            self._sw[key] = [s.k for s in C.fractal(self.S, f, kind, k_start=self.w0)]
        return self._sw[key]

    def through(self, side, k, v):
        """How far bar k's close sits on the WRONG side of v, in ATR (positive = through)."""
        return (1 if side == "support" else -1) * (v - self.c[k]) / self.atr[k]

    def open_through(self, side, k, v):
        return (1 if side == "support" else -1) * (v - self.o[k]) / self.atr[k]

    def wick(self, side, k):
        return self.l[k] if side == "support" else self.h[k]


def _first_break(V: _View, side, at, start):
    """The bar a line breaks on, from `start`: two closes in a row through it (each > BODY_TOL), or one close past
    BREAK_HARD. A single small close through on the LAST bar is a test, not yet a break."""
    for j in range(max(start, V.w0), V.last + 1):
        th = V.through(side, j, at(j))
        if th <= BODY_TOL:
            continue
        if th > BREAK_HARD:
            return j
        if j + 1 <= V.last and V.through(side, j + 1, at(j + 1)) > BODY_TOL:
            return j
    return None


def _build(V: _View, side, a, b):
    pa, pb = V.wick(side, a), V.wick(side, b)
    slope = (pb - pa) / (b - a)
    if abs(slope) / V.A > MAX_SLOPE_ATR:
        return None
    L = Line(side, a, b, pa, slope)
    s = 1 if side == "support" else -1
    if any(V.through(side, j, L.at(j)) > BODY_TOL or V.open_through(side, j, L.at(j)) > OPEN_TOL for j in range(a, b + 1)):
        return None
    L.broke = _first_break(V, side, L.at, b + 1)
    end = L.broke if L.broke is not None else V.last
    ext = min if side == "support" else max
    cand = []
    for k in range(a, end + 1):
        v, tol = L.at(k), TOUCH_TOL * V.atr[k]
        wick = V.wick(side, k)
        body = min(V.o[k], V.c[k]) if side == "support" else max(V.o[k], V.c[k])
        lo, hi = max(V.w0, k - LOCAL), min(V.last + 1, k + LOCAL + 1)
        local = wick == ext((V.l if side == "support" else V.h)[lo:hi])
        if local and s * (wick - v) <= tol and s * (body - v) >= -tol:
            cand.append(k)
    touches = []
    for k in cand:
        if touches and k - touches[-1] < TOUCH_SEP:
            if abs(V.wick(side, k) - L.at(k)) < abs(V.wick(side, touches[-1]) - L.at(touches[-1])):
                touches[-1] = k
            continue
        touches.append(k)
    # price testing the line right now is a touch (2 + a live test = 3), never the span (rule 5)
    # (the live test is a touch by rule 4's own definition: the wick reaches the line or probes through, the body holds;
    #  the prototype's |wick - line| <= tol dropped a line for a day whenever the test wicked through, SMCI 11/09)
    if L.broke is None and touches and V.last - touches[-1] >= TOUCH_SEP:
        k, tol = V.last, TOUCH_TOL * V.atr[V.last]
        body = min(V.o[k], V.c[k]) if side == "support" else max(V.o[k], V.c[k])
        if s * (V.wick(side, k) - L.at(k)) <= tol and s * (body - L.at(k)) >= -tol:
            touches.append(k)
    # a touch in the last LOCAL bars is not yet a confirmed local extreme (its right side is still forming): it is the
    # live test, and like today's test it may be the third touch but never the span (the prototype let it through)
    L.live = bool(touches) and touches[-1] > V.last - LOCAL
    # the span ends at the last confirmed touch, even when a deeper probe within TOUCH_SEP has since replaced it as the
    # touch (SMCI 11/20: the 11/20 probe replaced the confirmed 11/17 touch, the span fell to 12 bars and the line, and
    # the channel on it, vanished for two sessions until 11/20 was confirmed)
    conf = [k for k in cand if k <= V.last - LOCAL]
    L.span_end = (touches[-2] if L.live and len(touches) > 1 else touches[-1]) if touches else a
    if L.live and conf:
        L.span_end = max(L.span_end, conf[-1])
    L.touches = touches
    if touches:
        L.hug = sum(abs(V.c[k] - L.at(k)) / V.atr[k] for k in range(a, end + 1)) / (end - a + 1)
        L.max_gap = max([y - x for x, y in zip(touches, touches[1:])] or [0])
    return L


def _score(V: _View, L: Line):
    n = len(L.touches)
    span = L.touches[-1] - L.a
    sc = 2.0 * min(n, 6) + min(span, 150) / 40.0
    age = V.last - L.touches[-1]
    sc += 2.0 if age <= 10 else 1.0 if age <= 30 else 0.0
    if L.broke is None:
        sc -= 0.4 * max(0.0, abs(V.c[V.last] - L.at(V.last)) / V.A - 1.5)
    else:
        sc -= 1.0
    return sc


def _coherent(V: _View, L: Line):
    """Rule 6b: a falling support line needs falling (or flat) highs between its touches, a rising resistance line rising
    (or flat) lows. Joining two pullback lows across a rally to a new high is not a line (PLTR, XLE 2026-12)."""
    ts, ext = L.touches, []
    for x, y in zip(ts, ts[1:]):
        if y - x < 2:
            continue
        seg = range(x + 1, y)
        ext.append(max(V.h[k] for k in seg) if L.side == "support" else min(V.l[k] for k in seg))
    for i in range(1, len(ext)):
        if L.side == "support":
            if ext[i] - max(ext[:i]) > COHERE_ATR * V.A:
                return False
        elif min(ext[:i]) - ext[i] > COHERE_ATR * V.A:
            return False
    return True


def _near_enough(V: _View, L: Line) -> bool:
    """Rule 8 with a little hysteresis in time: the line projects within the cap (MAX_DIST_STRONG for a 4+ touch line
    that defines the trend) of any of the last DIST_LOOKBACK closes after its second anchor. Stateless, so a line
    hovering at the cap is not drawn one day and gone the next."""
    far_ok = MAX_DIST_STRONG if len(L.touches) >= 4 and L.defines_trend else MAX_DIST_ATR
    return any(abs(V.c[j] - L.at(j)) / V.atr[j] <= far_ok for j in range(max(L.b + 1, V.last - DIST_LOOKBACK + 1), V.last + 1))


def _in_reach(V: _View, L: Line) -> bool:
    """Hard cap in percent (MAX_DIST_PCT) at any of the last DIST_LOOKBACK closes: ATR stretches in a crash, so an ATR
    cap alone kept MSTR's line 8 ATR = 106% above price. Not relaxed for yesterday's line (section 1.5 relaxes soft gates
    only, and a line twice the price away is not one a trader acts on). Applied to a mark drawn ON ITS OWN: a channel
    rail far from price is fine while price trades inside the channel."""
    return any(abs(V.c[j] - L.at(j)) <= MAX_DIST_PCT * V.c[j]
               for j in range(max(L.b + 1, V.last - DIST_LOOKBACK + 1), V.last + 1))


def _weak_far(V: _View, L: Line) -> bool:
    """A 3-touch counter-trend line more than WEAK_DIST_ATR from each of the last DIST_LOOKBACK closes: not drawn ON ITS
    OWN, sticky or not (NVDA / HOOD 2026-12-02: a falling support line through crash lows left 5 ATR under the rebound).
    It may still be a channel's rail: price inside the channel keeps the other rail in play (SMCI, PSQL)."""
    if L.broke is not None or len(L.touches) >= 4 or L.defines_trend:
        return False
    return all(abs(V.c[j] - L.at(j)) > WEAK_DIST_ATR * V.atr[j]
               for j in range(max(L.b + 1, V.last - DIST_LOOKBACK + 1), V.last + 1))


def line_id(V: _View, L: Line) -> str:
    return C.mark_id(AREA, V.t(L.a), L.side)


def channel_id(V: _View, ch: Channel) -> str:
    return C.mark_id(AREA, V.t(ch.base.a), ch.base.side, "channel")


def _lines(V: _View, prev_ids: set):
    out = []
    for side in ("support", "resistance"):
        piv = V.swings(side)
        for i, a in enumerate(piv):
            for b in piv[i + 1:]:
                if b - a < MIN_GAP:
                    continue
                L = _build(V, side, a, b)
                if L is None or len(L.touches) < 3 or L.span_end - L.a < MIN_SPAN:
                    continue
                if L.broke is not None and V.last - L.broke > BROKEN_KEEP:
                    continue
                if L.broke is not None and any(V.through(side, j, L.at(j)) < -RECLAIM for j in range(L.broke + 1, V.last + 1)):
                    continue                      # price has since closed back across it: a shakeout, the line is spent
                if L.at(V.last) <= 0:
                    continue
                if L.hug > HUG_MAX or L.max_gap > max(MAX_TOUCH_GAP, 0.5 * (L.touches[-1] - L.a)):
                    continue
                lid = line_id(V, L)
                L.sticky = lid in prev_ids or (lid + ":channel") in prev_ids
                if abs(L.slope * (V.last - L.a)) / V.A < SIDEWAYS * (STICKY_FLAT if L.sticky else 1.0):
                    continue                      # a flat line is a horizontal level: S/R owns it
                if not L.defines_trend and not _coherent(V, L):
                    continue
                # soft gate (section 1.5): yesterday's line is kept past the distance cap while it passes the hard rules
                if L.broke is None and not L.sticky and not _near_enough(V, L):
                    continue
                L.score = _score(V, L)
                out.append(L)
    out.sort(key=lambda x: -x.score)
    return out


def _channel_for(V: _View, L: Line):
    side = L.side
    end = L.broke if L.broke is not None else V.last
    opp_side = "resistance" if side == "support" else "support"
    piv = [k for k in V.swings(opp_side, OPP_FRACTAL) if L.a <= k <= end]
    if len(piv) < 2:
        return None
    dev = {k: (V.h[k] if side == "support" else V.l[k]) - L.at(k) for k in piv}
    for cand in sorted(piv, key=lambda k: -abs(dev[k]))[:3]:
        off = dev[cand]
        if (side == "support" and off <= 0) or (side == "resistance" and off >= 0):
            continue
        if not (CHANNEL_MIN_W <= abs(off) / V.A <= CHANNEL_MAX_W):
            continue
        touch, pierce = [], 0
        for k in piv:
            gap = (abs(off) - abs(dev[k])) / V.atr[k]        # > 0: short of the rail
            if gap < -OPP_TOL:
                pierce += 1
            elif gap <= OPP_TOL:
                if touch and k - touch[-1] < TOUCH_SEP:
                    continue
                touch.append(k)
        if len(touch) < 2 or pierce > 1:
            continue
        if not any(L.touches[0] < k < L.touches[-1] for k in touch):
            continue                      # the rails alternate
        span = max(L.touches[-1], touch[-1]) - min(L.touches[0], touch[0])
        if touch[-1] - touch[0] < RAIL_SPREAD * span or L.touches[-1] - L.touches[0] < RAIL_SPREAD * span:
            continue                      # both rails proved across the channel, not bunched at one end
        ob = _first_break(V, opp_side, lambda k, off=off: L.at(k) + off, touch[-1] + 1)
        ch = Channel(L, off, touch)
        breaks = [(x, s_) for x, s_ in ((L.broke, side), (ob, opp_side)) if x is not None]
        ch.broke, ch.broke_side = min(breaks) if breaks else (None, None)
        if ch.broke is not None and V.last - ch.broke > BROKEN_KEEP:
            continue
        stop = ch.broke if ch.broke is not None else V.last
        inside = sum(min(L.at(k), L.at(k) + off) - 0.25 * V.atr[k] <= V.c[k] <= max(L.at(k), L.at(k) + off) + 0.25 * V.atr[k]
                     for k in range(L.a, stop))
        if inside / max(1, stop - L.a) < CHANNEL_INSIDE:
            continue
        k0 = min(L.touches[0], touch[0])
        seg = range(k0, stop + 1)
        origin = max(seg, key=lambda k: V.h[k]) if L.slope < 0 else min(seg, key=lambda k: V.l[k])
        if origin - k0 > ORIGIN_SHARE * (stop - k0):
            continue                      # a channel starts where its trend starts
        if k0 < origin - ORIGIN_SLACK:
            continue                      # a rail that starts on the prior move
        if len(touch) < 3 and not L.defines_trend:
            continue                      # the trend-defining rail needs 3 touches; only the counter rail may have 2
        if len(touch) < 3 and stop - k0 > OPP3_SPAN:
            continue                      # a long channel with a 2-touch rail is a floating line
        ch.score = L.score + 1.5 * min(len(touch), 4)
        return ch
    return None


# --------------------------------------------------------------------------------------------------------- selection

def _same(V: _View, x: Line, y: Line):
    """Two lines that say the same thing: same side, and either fan lines through a shared touch (within 2 bars, same
    slope sign) or within 1 ATR of each other at the later anchor and at the last bar."""
    if x.side != y.side:
        return False
    if (x.slope > 0) == (y.slope > 0) and any(abs(p - q) <= 2 for p in x.touches for q in y.touches):
        return True
    k0 = max(x.a, y.a)
    return abs(x.at(V.last) - y.at(V.last)) <= V.A and abs(x.at(k0) - y.at(k0)) <= V.A


def _inside(V: _View, L: Line, ch: Channel):
    """L runs inside the channel's band for more than half its length (SMCI: a steeper line across a falling channel)."""
    end = L.broke if L.broke is not None else V.last
    ks = range(max(L.a, ch.base.a), end + 1)
    if not ks:
        return False
    tol = 0.5 * V.A
    b = ch.base
    inn = sum(min(b.at(k), b.at(k) + ch.offset) - tol <= L.at(k) <= max(b.at(k), b.at(k) + ch.offset) + tol for k in ks)
    return inn / len(ks) > 0.5


def _crosses(V: _View, x: Line, y: Line):
    """Two same-side lines that cross on screen after both started: one of them is wrong."""
    if x.side != y.side:
        return False
    k0 = max(x.a, y.a)
    return (x.at(k0) - y.at(k0)) * (x.at(V.last) - y.at(V.last)) < 0


def _rail_lines(ch: Channel):
    b = ch.base
    opp = Line("resistance" if b.side == "support" else "support", b.a, b.b, b.pa + ch.offset, b.slope,
               touches=list(ch.opp_touches))      # its touches, so a line through the same highs fans into the rail
    return b, opp


def _select(V: _View, cands: list, chans: list, prev_ids: set):
    """Greedy, best first (with yesterday's marks given STICKY_BONUS): 2 lines OR 1 channel."""
    def rank(kind, x):
        sticky = (channel_id(V, x) in prev_ids) if kind == "channel" else (line_id(V, x) in prev_ids)
        return x.score + (STICKY_BONUS if sticky else 0.0)

    pool = sorted([("line", rank("line", L), L) for L in cands] + [("channel", rank("channel", c), c) for c in chans],
                  key=lambda x: -x[1])
    channel, chosen = None, []
    for kind, _, x in pool:
        if channel is not None:
            break                         # a channel is the whole budget
        if kind == "channel":
            base, opp = _rail_lines(x)
            rails = [L for L in chosen if L is x.base or _same(V, L, base) or _same(V, L, opp)]
            if len(rails) < len(chosen):
                continue                  # a stronger unrelated line is already drawn: 2 lines OR 1 channel
            channel, chosen = x, []       # the channel upgrades the line it is built on
            continue
        if len(chosen) >= MAX_MARKS:
            break
        if x.broke is None and (not _in_reach(V, x) or _weak_far(V, x)):
            continue                      # price has left it: drawn yesterday or not, it may only be a channel rail
        if not x.defines_trend and abs(x.slope) > COUNTER_SLOPE_ATR * V.A:
            continue                      # a counter-trend line through crash lows (or blow-off highs): not a line
        if any(_same(V, x, y) or _crosses(V, x, y) for y in chosen):
            continue
        if chosen and not x.defines_trend and x.broke is None:
            continue                      # a second mark is a trend line or a fresh break, never a counter-trend line
        if x.broke is not None and any(y.side == x.side for y in chosen):
            continue                      # a second line on the same side must be live
        chosen.append(x)
    return channel, chosen


# ------------------------------------------------------------------------------------------------------------- marks

def _trend_word(L: Line):
    return "up" if L.slope > 0 else "down"


def line_label(L: Line) -> str:
    if L.side == "support":
        return "Uptrend line" if L.slope > 0 else "Support line"
    return "Downtrend line" if L.slope < 0 else "Resistance line"


def channel_label(ch: Channel) -> str:
    return "Rising channel" if ch.base.slope > 0 else "Falling channel"


def _broke_word(side):
    return "broke out" if side == "resistance" else "broke down"


def _line_mark(V: _View, L: Line, priority: int) -> dict:
    label = line_label(L)
    now = L.at(V.last)
    first, lastt = V.t(L.touches[0]), V.t(L.touches[-1])
    if L.broke is not None:
        title = "%s · %s" % (label, _broke_word(L.side))
        text = "%d touches from %s to %s. Closed through it on %s." % (len(L.touches), C.md(first, V.t(V.last)),
                                                                       C.md(lastt, V.t(V.last)), C.md(V.t(L.broke), V.t(V.last)))
    else:
        title = label
        text = "%d touches from %s to %s%s. Now near %s; a close %s it breaks it." % (
            len(L.touches), C.md(first, V.t(V.last)), C.md(lastt, V.t(V.last)), " (testing it now)" if L.live else "",
            C.px(now), "under" if L.side == "support" else "over")
    broken = L.broke is not None
    return K.mark(AREA, "line", L.side, label, anchors=(V.t(L.a), L.side), priority=priority,
                  status="broken" if broken else "active", hover_title=title, hover_text=text,
                  pts=[(V.t(L.a), L.at(L.a)), (lastt, L.at(L.touches[-1]))], d1=None, dash=broken,
                  ext_to=V.t(L.broke) if broken else None,
                  detail={"scale": "linear", "side": L.side, "trend": _trend_word(L), "touches": [V.t(k) for k in L.touches],
                          "live_test": L.live, "now": C.rp(now), "slope": round(L.slope, 6),
                          "broken": V.t(L.broke) if broken else None,
                          "extend_bars": 0 if broken else EXTEND_BARS})


def _channel_mark(V: _View, ch: Channel, priority: int) -> dict:
    L = ch.base
    label = channel_label(ch)
    lo_now, hi_now = sorted((L.at(V.last), L.at(V.last) + ch.offset))
    state = "inside" if ch.broke is None else _broke_word(ch.broke_side)
    upper_base = L.side == "resistance"
    n_up, n_lo = (len(L.touches), len(ch.opp_touches)) if upper_base else (len(ch.opp_touches), len(L.touches))
    ref = V.t(V.last)
    if ch.broke is None:
        title = label
        text = "%d touches on the upper rail, %d on the lower, since %s. Upper rail near %s, lower near %s." % (
            n_up, n_lo, C.md(V.t(min(L.a, ch.opp_touches[0])), ref), C.px(hi_now), C.px(lo_now))
    else:
        title = "%s · %s" % (label, state)
        text = "%d touches on the upper rail, %d on the lower, since %s. Closed %s it on %s." % (
            n_up, n_lo, C.md(V.t(min(L.a, ch.opp_touches[0])), ref), "above" if state == "broke out" else "below",
            C.md(V.t(ch.broke), ref))
    o0, o1 = ch.opp_touches[0], ch.opp_touches[-1]
    broken = ch.broke is not None
    return K.mark(AREA, "channel", "neutral", label, anchors=(V.t(L.a), L.side, "channel"), priority=priority,
                  status="broken" if broken else "active", hover_title=title, hover_text=text,
                  pts=[(V.t(L.a), L.at(L.a)), (V.t(L.touches[-1]), L.at(L.touches[-1]))],
                  pts2=[(V.t(o0), L.at(o0) + ch.offset), (V.t(o1), L.at(o1) + ch.offset)],
                  d1=None, dash=broken, ext_to=V.t(ch.broke) if broken else None,
                  detail={"scale": "linear", "base": L.side, "trend": _trend_word(L), "state": state,
                          "offset": C.rp(ch.offset) if abs(ch.offset) >= 1 else round(ch.offset, 4),
                          "opp_d1": V.t(o0), "upper_now": C.rp(hi_now), "lower_now": C.rp(lo_now),
                          "touches": {"base": [V.t(k) for k in L.touches], "opposite": [V.t(k) for k in ch.opp_touches]},
                          "slope": round(L.slope, 6), "broken": V.t(ch.broke) if broken else None,
                          "extend_bars": 0 if broken else EXTEND_BARS})


# -------------------------------------------------------------------------------------------------------------- find

def find(S, ctx, prev=None) -> dict:
    """The trend read for one chart: 0-2 line marks or 1 channel mark, best first. Pure; reads nothing past S.n - 1.

    `prev` (yesterday's trend marks, BUILD-PLAN 1.5): a line drawn yesterday is kept past the distance cap while it still
    passes every hard rule (bodies, 3 touches, span, unbroken or a fresh break, hug, slope, coherence), and yesterday's
    mark gets STICKY_BONUS in the ranking so a score tie does not swap it out."""
    empty = {"marks": [], "note": None, "card": None, "now": None}
    if ctx.k - ctx.w0 + 1 < MIN_BARS:
        return empty                      # IPOs: too few bars on screen for ATR and swings to mean anything
    V = _View(S, ctx)
    prev_ids = C.prev_ids(prev)
    cands = _lines(V, prev_ids)
    chans = [c for c in (_channel_for(V, L) for L in cands) if c]
    channel, chosen = _select(V, cands, chans, prev_ids)
    if channel is not None:
        marks = [_channel_mark(V, channel, PRIORITY[0])]
    else:
        marks = [_line_mark(V, L, PRIORITY[i]) for i, L in enumerate(chosen)]
    return {"marks": marks, "note": None, "card": None, "now": None}
