"""Chart IQ v6, area `pattern`: chart patterns and setups (port of lab scratch/pattern_review/patterns_rev.py).

What a swing trader draws for "chart patterns and setups", and nothing more:
  1. THE CURRENT PATTERN: the one base or flag price is in now (or broke out of in the last 10 sessions), with its true
     boundaries, its pivot (buy point) and its state. At most one, and only when a trader would agree it exists.
  2. The catalyst that launched it, if recent: an episodic pivot (EP) in the last 40 sessions that has held.
  3. The single setup of the last 3 sessions, and only when it attaches to (1) or (2).
The prior base is card text only (veteran review: history on the chart is what the owner rejected). A downtrend, a
stage-4 chart or a half-built base draws nothing and says why in `note`.

Marks (BUILD-PLAN U4): one shape (`box` | `bowl` | `w`), one `pivot` (tag), at most one setup `marker` and at most one EP
`marker` (lowest priority; it `yields_to` the same-day gap band, C3). Geometry:
  box   pts = the top edge [left, right], pts2 = the bottom edge [left, right]. A flat box has level edges; a sloped flag
        channel (2 touches on each line) has parallel sloped edges (detail.sloped = True). An unnamed `Base` is dashed.
  bowl  pts = the lip (left high), the support envelope (the lower convex hull of the lows inside the cup), the rim
        (right-side high). The client draws a MONOTONE cubic (PCHIP / d3 curveMonotoneX) through them; `bowl_curve`
        here is the reference. The curve never sits above a bar's low inside the cup by more than BOWL_TOL_ATR, and its
        minimum is exactly `low`.
  w     exactly 5 pts: the W's own lip, low 1, the middle peak (the pivot), low 2, the right-side high. No extra segment.
  pivot price + d0 (the pivot bar); runs to the right edge. State and buy zone go in the hover and detail.

Every threshold is a module constant carrying the trader rule it encodes. Nothing reads past the as-of bar: S has no bar
after it, and every "what happened since" (breakout, state, held EP) looks only up to S.n - 1.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Optional

from . import common as C
from . import contract as K

AREA = "pattern"

# ---- trader rules as numbers ----------------------------------------------------------------------------------------
ZZ = (1.5, 3.0)              # zigzag sizes (x ATR): 1.5 for the W's lows and highs, 3.0 for the "lows that matter" (UnR)
MAX_LOOK = 325               # a base is at most ~65 weeks long
MAX_DEPTH = 0.35             # deeper than 35% is a correction, not a base ...
CUP_MAX_DEPTH = 0.40         # ... except a cup, which may reach 40% (the bear-market allowance), from the true peak
PEAK_TIE, PEAK_GAP = 0.03, 15   # a second peak within 3% of the first and 15+ sessions later starts the tighter shape
FLAG_MIN, FLAG_MAX = 5, 25   # a flag is 1-5 weeks
FLAG_DEPTH = 0.15            # a flag gives back at most 15% (25% for a high tight flag)
HTF_DEPTH, HTF_POLE, HTF_POLE_BARS = 0.25, 0.90, 40
POLE_MIN, POLE_BARS = 0.20, 25   # a flag needs a pole: +20% within 25 sessions into its high
FLAT_MIN, FLAT_DEPTH = 20, 0.15  # flat base: 4+ weeks, <= 15% deep
FLAT_TOL = 0.04              # highs within 4% of the pivot belong to the same flat top (extends the base to the left)
FLAG_TOL = 0.015             # a flag's first high within 1.5% of a later marginal new high still starts the flag
FLAT_RISE = 0.40             # a flat base does not trend: the regression rise of closes across it <= 40% of its height
FLAT_HELD = 5                # an earlier high that price closed over and has held for 5+ sessions is a cleared pivot
                             # (resistance turned support): the flat-top extension does not reach back over it
CUP_MIN, CUP_DEPTH = 30, 0.12    # cup: 6+ weeks, 12%+ deep (to CUP_MAX_DEPTH)
CUP_LOW_POS = (0.2, 0.8)     # the low sits in the middle of the cup (not a V at either end)
CUP_RECOVER = 0.80           # the right side is back to 80%+ of the depth
CUP_CRASH = 0.10             # one close-to-close drop of 10%+ on the left side = a breakdown, not a rounding
W_CRASH_ATR = 5.0            # a W's left leg may not hold a breakdown bar: CUP_CRASH+ AND 5+ ATR in one close
CUP_BOTTOM = 0.12            # >= 12% of the cup's bars trade in its bottom quarter (rounded, not a V)
HANDLE_MIN, HANDLE_MAX, HANDLE_DEPTH = 5, 25, 0.12
DB_MIN, DB_SEP, DB_PEAK = 15, 10, 0.08   # double bottom: 3+ weeks, lows 10+ sessions apart, middle peak 8%+ over the lows
DB_UNDER, DB_OVER = 0.06, 0.03           # the second low: up to 6% under the first (the shakeout) or 3% over it
BASE_MIN = 15                # an unnamed base ("Base") is 3+ weeks
PRIOR_ADV = 0.25             # a base needs a prior advance of 25%+ (over the lowest low of the 120 sessions before)
PRIOR_ADV_BARS = 120
PEAK_LOOK = 60               # ... and starts at a PEAK: within 3% of the highest high of the 60 sessions before it
LIP_TIE = 0.01               # ... and no high more than 1% over the base's top in the 15 sessions before it
PEAK_SIDE = 3                # ... that is a swing high: no higher high in the 3 sessions before it
RIGHT_SIDE = 0.60            # a forming base is shown only once price has rebuilt 60%+ of its depth ...
NEAR_PIVOT = 0.15            # ... and is within 15% of the pivot
DOWNTREND_BUILT = 0.75       # in a downtrend a forming base must be clean and 75%+ built
BREAKOUT_RECENT = 10         # a breakout this many sessions old still makes its base "current"
BREAKOUT_LOOK = 40           # a breakout close tops the prior 40-session high
WICK_BARS = 2                # a wick over the left high in the last 2 sessions, no close over the pivot: the base stays
STAGE4_CLOSES = 2            # the stage-4 gate needs 2 sessions in stage 4 in a row (one close under it flickers)
BUY_ZONE = 0.05              # buy zone: pivot to +5%
FAIL_CUT = 0.08              # a close 8% under the pivot (or under the base low) after a breakout fails it (D8)
BO_VOL = 1.4                 # under 1.4x the 50-day volume a breakout is "on light volume"
EP_GAP, EP_VOL, EP_LOOK = 0.08, 2.5, 40  # episodic pivot: open 8%+ over the prior close on 2.5x volume, last 40 sessions
EP_FIRST = 11                # the EP scan starts at bar 11 (an IPO's first EP can be found)
SETUP_LOOK = 3               # a setup mark is for the last 3 sessions only
IN_TOP = 0.60                # inside day / pocket pivot: in the top 40% of the pattern
PEG_DEPTH, PEG_MIN, PEG_MAX, PEG_NEAR = 0.25, 3, 30, 10   # a flag right after an EP: the gap is its pole
FLAG_BOX_UNDER = 7           # a flag shorter than this many bars (k1 - k0) is a box
TOUCH_ATR = 0.5              # a second touch of a flag line: a low within 0.5 ATR of it
BOWL_TOL_ATR = 0.25          # the bowl never sits above a low inside the cup by more than this
PRIOR_MIN = 20               # the prior base (card text): a clean named base of 4+ weeks ...
PRIOR_GAP = 60               # ... whose breakout came within 60 sessions before the current left high
SHORT_HISTORY = 50           # under 50 bars the downtrend gate falls back to the 20 EMA
SHORT_SLOPE = 5

# names inside the engine -> the closed vocabulary (C10)
VOCAB = {"Cup with handle": "Cup w/ handle"}
RANK = {"Cup with handle": 6, "High tight flag": 6, "Cup": 5, "Flat base": 5, "Double bottom": 4, "Flag": 4, "Base": 1}
SETUP_RANK = {"Breakout": 1, "EP": 2, "UnR": 3, "Breakout retest": 4, "Inside day": 5, "Pocket pivot": 6}

PRIORITY = {"shape": 90, "pivot": 85, "setup": 60, "ep": 30}   # EP lowest: it yields to its gap and goes first (AREA_API)

NOTE_DOWNTREND = "Downtrend: no long pattern"
NOTE_STAGE4 = "Under the 200-day: no long base yet"
NOTE_NONE = "No base a trader would act on right now"

STATUS = {"forming": "forming", "buy zone": "confirmed", "extended": "confirmed", "retest": "active"}


# ---- the pattern ----------------------------------------------------------------------------------------------------
@dataclass
class Pattern:
    type: str                # engine name: Flag | High tight flag | Flat base | Cup | Cup with handle | Double bottom | Base
    k0: int                  # left-side high
    k1: int                  # last bar of the pattern (the bar before the breakout, or the as-of bar)
    left_high: float
    pivot: float
    pivot_k: int
    low: float
    low_k: int
    depth: float
    clean: bool = True       # a named shape a trader accepts at a glance ("Base" is not clean)
    pts: list = field(default_factory=list)      # outline anchors [(k, price)]
    pts2: list = field(default_factory=list)     # box bottom edge [(k, price)]
    sloped: bool = False
    handle: Optional[tuple] = None               # (k_start, k_end, high, low)
    breakout_k: Optional[int] = None
    state: str = "forming"
    after_ep: Optional[int] = None               # bar of the EP this flag formed right after (PEG flag)

    @property
    def length(self) -> int:
        return self.k1 - self.k0 + 1


def _lows(S) -> list:
    """1.5-ATR zigzag swings as (k, price, kind), oldest first."""
    return sorted({(p.k, p.p, p.kind) for p in C.zigzag(S, ZZ[0])})


def _prior_advance(S, k0: int) -> float:
    lo = min(S.l[max(0, k0 - PRIOR_ADV_BARS):k0 + 1])
    return S.h[k0] / lo - 1


def _pole(S, k0: int, bars: int) -> float:
    k = max(0, k0 - bars)
    return S.h[k0] / min(S.l[k:k0 + 1]) - 1


def _crash(S, a: int, b: int, atr_x: float = 0.0) -> bool:
    """A breakdown bar between a and b: a close-to-close drop of CUP_CRASH or more (and of atr_x x the prior ATR)."""
    return any(S.c[j] / S.c[j - 1] - 1 <= -CUP_CRASH and S.c[j - 1] - S.c[j] >= atr_x * S.atr[j - 1]
               for j in range(max(a, 1), b + 1))


def _rise(S, k0: int, k1: int, P: float, L: float) -> float:
    """Least-squares rise of closes across k0..k1 as a fraction of the box height (a flat base stays <= FLAT_RISE)."""
    ys = S.c[k0:k1 + 1]
    n = len(ys)
    mx = (n - 1) / 2.0
    my = sum(ys) / n
    den = sum((x - mx) ** 2 for x in range(n))
    sl = sum((x - mx) * (y - my) for x, y in zip(range(n), ys)) / max(1e-9, den)
    return sl * (n - 1) / max(1e-9, P - L)


def _double_bottom(S, k0: int, k1: int, H0: float, lows: list):
    best = None
    lo_all = min(S.l[k0:k1 + 1])
    ls = [(k, p) for k, p, kind in lows if k0 < k <= k1 and kind == "L"]
    for i, (ka, pa) in enumerate(ls):
        for kb, pb in ls[i + 1:]:
            if kb - ka < DB_SEP or not (pa * (1 - DB_UNDER) <= pb <= pa * (1 + DB_OVER)):
                continue
            if min(pa, pb) > lo_all * 1.005:          # the two lows ARE the base's lows
                continue
            mk = max(range(ka, kb + 1), key=lambda j: S.h[j])
            m = S.h[mk]
            if m < max(pa, pb) * (1 + DB_PEAK) or m >= H0:
                continue
            if max(S.h[kb:k1 + 1]) < pb + 0.5 * (m - pb):   # the right side is half way back to the middle peak
                continue
            sc = (1.0 if pb < pa else 0.8) * min(1.0, (m / max(pa, pb) - 1) / 0.15)
            if best is None or sc > best[0]:
                best = (sc, ka, pa, kb, pb, mk, m)
    return best


def _box(k0: int, k1: int, top: float, bot: float) -> dict:
    return {"pts": [(k0, top), (k1, top)], "pts2": [(k0, bot), (k1, bot)], "sloped": False}


def _flag_geom(S, k0: int, k1: int) -> dict:
    """A flag is drawn as a channel only when BOTH lines have 2 touches (veteran review 7): the upper line from the flag
    high through the steepest later high (every later high is under it), the lower line parallel through the deepest
    low, and a second low within TOUCH_ATR of it. Otherwise (or under FLAG_BOX_UNDER bars) a box from the flag high to
    the flag low: a one-touch lower line overhangs empty space under price."""
    H0 = S.h[k0]
    lo = min(S.l[k0:k1 + 1])
    if k1 - k0 < FLAG_BOX_UNDER:
        return _box(k0, k1, H0, lo)
    jt = max(range(k0 + 2, k1 + 1), key=lambda j: (S.h[j] - H0) / (j - k0))
    slope = min(0.0, (S.h[jt] - H0) / (jt - k0))
    if slope == 0.0:
        return _box(k0, k1, H0, lo)
    top = lambda k: H0 + slope * (k - k0)
    jl = max(range(k0, k1 + 1), key=lambda j: top(j) - S.l[j])
    off = top(jl) - S.l[jl]
    touches = [j for j in range(k0, k1 + 1) if abs(S.l[j] - (top(j) - off)) <= TOUCH_ATR * S.atr[j]]
    if len([j for j in touches if abs(j - jl) >= 2]) < 1:
        return _box(k0, k1, H0, lo)
    return {"pts": [(k0, H0), (k1, top(k1))], "pts2": [(k0, H0 - off), (k1, top(k1) - off)], "sloped": True}


def _bowl(S, k0: int, lk: int, rk: int) -> list:
    """The cup's outline, a support bowl under price: the lower convex hull of the lip (the left high), every low inside
    the cup and the rim (the right-side high). Every hull vertex is a real point (lip, rim or a bar's low), the cup low is
    always a vertex, and the hull is under every low, so the bowl is round, pinned at both ends and never cuts a candle.
    No smoothing. Because the client draws a monotone cubic (not straight chords) through the points, any bar the cubic
    would overhang by more than BOWL_TOL_ATR gets its hull point added (still under the low) until none does."""
    pts = [(k0, S.h[k0])] + [(j, S.l[j]) for j in range(k0 + 1, rk)] + [(rk, S.h[rk])]
    hull = []
    for q in pts:                                   # Andrew's monotone chain, lower half
        while len(hull) >= 2 and ((hull[-1][0] - hull[-2][0]) * (q[1] - hull[-2][1])
                                  - (hull[-1][1] - hull[-2][1]) * (q[0] - hull[-2][0])) <= 0:
            hull.pop()
        hull.append(q)
    if all(k != lk for k, _ in hull):               # ties at the low: pin the exact low bar
        hull = sorted(hull + [(lk, S.l[lk])])
    on_hull = lambda j: next(y0 + (y1 - y0) * (j - x0) / (x1 - x0)
                             for (x0, y0), (x1, y1) in zip(hull, hull[1:]) if x0 <= j <= x1)
    for _ in range(rk - k0):
        xs = list(range(k0 + 1, rk))
        ys = bowl_curve(hull, xs)
        over = [(ys[i] - S.l[j]) / S.atr[j] for i, j in enumerate(xs)]
        worst = max(range(len(xs)), key=lambda i: over[i], default=None)
        if worst is None or over[worst] <= BOWL_TOL_ATR:
            break
        j = xs[worst]
        hull = sorted(hull + [(j, min(S.l[j], on_hull(j)))])
    return hull


def _cups(S, k0: int, k1: int, H0: float, L: float, lk: int, n: int, d: float, mk) -> list:
    """Cup / cup with handle: 6+ weeks, 12-40% deep, the low in the middle, a rounded bottom, no breakdown bar on the
    left side, the right side back to 80% of the depth, and a 1-5 week handle in the upper half giving back <= 12%."""
    if n < CUP_MIN or d < CUP_DEPTH:
        return []
    rk = max(range(lk, k1 + 1), key=lambda j: S.h[j])
    RH = S.h[rk]
    pos = (lk - k0) / max(1, rk - k0)
    bottom = sum(1 for j in range(k0, rk + 1) if S.l[j] <= L + 0.25 * (H0 - L)) / max(1, rk - k0 + 1)
    recov = (RH - L) / max(1e-9, H0 - L)
    if not (CUP_LOW_POS[0] <= pos <= CUP_LOW_POS[1] and bottom >= CUP_BOTTOM and recov >= CUP_RECOVER
            and not _crash(S, k0, lk)):
        return []
    hn = k1 - rk
    if HANDLE_MIN <= hn <= HANDLE_MAX:
        hl = min(S.l[rk + 1:k1 + 1])
        if 1 - hl / RH <= HANDLE_DEPTH and hl >= L + 0.5 * (H0 - L) and RH <= H0:
            return [mk("Cup with handle", pivot=RH, pivot_k=rk, handle=(rk, k1, RH, hl), pts=_bowl(S, k0, lk, rk))]
    elif hn < HANDLE_MIN:
        return [mk("Cup", pivot=H0, pivot_k=k0, pts=_bowl(S, k0, lk, rk))]
    return []


def classify(S, k0: int, k1: int, lows: list, pivot_k: Optional[int] = None, ep_k: Optional[int] = None) -> list:
    """Every name a trader could give the shape between the left-side high k0 and bar k1, best first ([] = not a base)."""
    H0 = S.h[k0]
    pk = pivot_k if pivot_k is not None else k0
    P = S.h[pk]
    lk = min(range(k0, k1 + 1), key=lambda j: S.l[j])
    L = S.l[lk]
    n = k1 - k0 + 1
    d = 1 - L / P
    if d > CUP_MAX_DEPTH:
        return []

    def mk(typ, **kw):
        geom = {}
        for key in ("pts2", "sloped"):
            if key in kw:
                geom[key] = kw.pop(key)
        p = Pattern(type=typ, k0=k0, k1=k1, left_high=H0, pivot=kw.pop("pivot", P), pivot_k=kw.pop("pivot_k", pk),
                    low=L, low_k=lk, depth=d, **kw)
        for key, v in geom.items():
            setattr(p, key, v)
        return p

    out = []
    peg = ep_k is not None and 0 <= k0 - ep_k <= PEG_NEAR
    if peg and PEG_MIN <= n <= PEG_MAX and d <= PEG_DEPTH:           # PEG flag: the gap is the pole
        out.append(mk("Flag", after_ep=ep_k, **_flag_geom(S, k0, k1)))
    if n < FLAG_MIN:
        return out
    if d > MAX_DEPTH:                                                 # only a cup may be deeper than 35%
        return _cups(S, k0, k1, H0, L, lk, n, d, mk)
    if n <= FLAG_MAX and not peg:
        if _pole(S, k0, HTF_POLE_BARS) >= HTF_POLE and d <= HTF_DEPTH:
            out.append(mk("High tight flag", **_flag_geom(S, k0, k1)))
        elif _pole(S, k0, POLE_BARS) >= POLE_MIN and d <= FLAG_DEPTH:
            out.append(mk("Flag", **_flag_geom(S, k0, k1)))
    if n >= FLAT_MIN and d <= FLAT_DEPTH and _rise(S, k0, k1, P, L) <= FLAT_RISE:
        out.append(mk("Flat base", **_box(k0, k1, P, L)))
    out += _cups(S, k0, k1, H0, L, lk, n, d, mk)
    if n >= DB_MIN:
        db = _double_bottom(S, k0, k1, H0, lows)
        if db:
            _, ka, pa, kb, pb, mid, m = db
            # the W is drawn from its own lip: the last 1.5-ATR swing high before low 1 (veteran review 3)
            hs = [kk for kk, _, kind in lows if kind == "H" and k0 <= kk < ka]
            wl = hs[-1] if hs else max(range(max(k0, ka - (kb - ka)), ka + 1), key=lambda j: S.h[j])
            rr = max(range(kb, k1 + 1), key=lambda j: S.h[j])
            if _crash(S, wl + 1, ka, W_CRASH_ATR):
                # the W's left leg is a breakdown, not a decline into a base. UNH 2026-04-13 drew a W whose left leg was
                # the -19.6% (8 ATR) 1/27 earnings gap; TSLA's -10.8% 11/5 (2.9 ATR) is a volatile stock's leg and stays
                db = None
        if db:
            out.append(mk("Double bottom", pivot=m, pivot_k=mid,
                          pts=[(wl, S.h[wl]), (ka, pa), (mid, m), (kb, pb), (rr, S.h[rr])]))
    if n >= BASE_MIN:
        out.append(mk("Base", clean=False, **_box(k0, k1, P, L)))
    return out


# ---- candidate bases anchored on a right edge ----------------------------------------------------------------------
def _staircase(S, R: int) -> list:
    """Left-side highs for a base ending at R: walking back from R, every bar whose high tops all highs since it."""
    out, run = [], -1.0
    for k in range(R, max(-1, R - MAX_LOOK), -1):
        if S.h[k] > run:
            run = S.h[k]
            out.append(k)
        if 1 - min(S.l[k:R + 1]) / run > 0.5:
            break
    return out


def _cleared(S, k: int, k0: int, R: int) -> bool:
    """Price closed over the high of bar k before k0 and every close since (to R) has held over it, for FLAT_HELD+
    sessions: that high is a pivot already cleared (the prior base), not part of the same flat top."""
    j = next((i for i in range(k + 1, k0) if S.c[i] > S.h[k]), None)
    return j is not None and R - j + 1 >= FLAT_HELD and all(S.c[i] > S.h[k] for i in range(j, R + 1))


def _flat_extend(S, k0: int, R: int) -> int:
    """A flat top: extend the base left over earlier highs within FLAT_TOL of the pivot while the range stays flat. It
    stops at an earlier high price has already broken out over and held (base on base: the old base is not swallowed
    into a box whose top floats over it; IWM 2026-05-06 drew a 14w box across a base that broke out on 4/17)."""
    P = S.h[k0]
    best = k0
    for k in range(k0 - 1, max(-1, k0 - MAX_LOOK), -1):
        if S.h[k] > P or 1 - min(S.l[k:R + 1]) / P > FLAT_DEPTH:
            break
        if S.h[k] >= P * (1 - FLAT_TOL) and _cleared(S, k, k0, R):
            break
        if S.h[k] >= P * (1 - FLAT_TOL) and S.h[k] == max(S.h[max(0, k - 3):k + 4]):
            best = k
    return best


def _shadowed(S, k0: int) -> bool:
    """The left high is not a swing high: one of the PEAK_SIDE bars just before it has a higher high, so the base would
    start on the bar after the real peak and put its pivot under the top of the range. IWM 2026-04-15 drew a breakout
    over the 1/23 high 269.05 while the 1/22 high 271.60, the bar before, was still above price; two days later the
    pivot jumped to 271.60. A lower high after its own pullback (HOOD 7/10 after 7/2, SKHY 8/21 after 8/17) is a swing
    high and stays a candidate."""
    return k0 > 0 and max(S.h[max(0, k0 - PEAK_SIDE):k0]) > S.h[k0]


def _under_peak(S, start: int, R: int) -> bool:
    """A higher high, more than LIP_TIE over the base's top, in the PEAK_GAP sessions before its first bar: the base
    starts on a lower high just after the real peak, and the real peak is the resistance a breakout has to clear. SMH
    2026-10-02 drew a cup from the 6/30 lip 659.74 (6 sessions after the 6/22 peak 671.83, which failed the 80% right
    side test by a point) and moved the pivot to 671.83 two days later. Within LIP_TIE it is the same top (HOOD 7/2
    120.05 and 7/10 119.43). Flags are exempt: their pole makes the flag high the peak."""
    return start > 0 and max(S.h[max(0, start - PEAK_GAP):start]) > max(S.h[start:R + 1]) * (1 + LIP_TIE)


def candidates(S, R: int, lows: list, ep_k: Optional[int] = None) -> list:
    out = []
    for k0 in _staircase(S, R):
        if R - k0 + 1 < PEG_MIN or _shadowed(S, k0):
            continue
        kf = _flat_extend(S, k0, R)
        peak = S.h[k0] >= max(S.h[max(0, k0 - PEAK_LOOK):k0 + 1]) * (1 - PEAK_TIE)
        for start, pk in (((kf, k0), (k0, k0)) if kf != k0 else ((k0, k0),)):
            adv = _prior_advance(S, start)
            for p in classify(S, start, R, lows, pivot_k=pk, ep_k=ep_k):
                if start != k0 and not (p.type == "Flat base"
                                        or (p.type == "Flag" and S.h[start] >= p.pivot * (1 - FLAG_TOL))):
                    continue              # the flat-top extension defines a flat base (or a flag whose first high ties)
                if start != k0 and p.type == "Flat base" and R - k0 + 1 < FLAG_MIN:
                    continue              # ... under a pivot high price has pulled back from for FLAG_MIN sessions: a
                    #                       3-day-old high set the pivot of a QQQ flat base (2026-08-07, 728.54) for one
                    #                       day between two days at the older 737.62
                if p.type not in ("Flag", "High tight flag") and (not peak or adv < PRIOR_ADV
                                                                 or _under_peak(S, start, R)):
                    continue              # the peak rule and the prior advance (flags have their own pole)
                out.append(p)
    return out


def _breakout(S, p: Pattern, start: int) -> Optional[int]:
    for j in range(start, S.n):
        if S.c[j] > p.pivot:
            return j
    return None


def _state(S, p: Pattern) -> None:
    k = S.n - 1
    if p.breakout_k is None:
        p.state = "forming"
        return
    for j in range(p.breakout_k, k + 1):
        if S.c[j] < p.pivot * (1 - FAIL_CUT) or S.c[j] < p.low:
            p.state = "failed"
            return
    c = S.c[k]
    p.state = "retest" if c < p.pivot else "buy zone" if c <= p.pivot * (1 + BUY_ZONE) else "extended"


def _live(S, p: Pattern) -> bool:
    """Find the breakout of the pivot; False when it was cleared too long ago, or the pattern failed."""
    p.breakout_k = _breakout(S, p, p.pivot_k + 1)
    if p.breakout_k is not None and p.breakout_k < S.n - BREAKOUT_RECENT:
        return False
    if p.breakout_k is not None:
        p.k1 = p.breakout_k - 1
    _state(S, p)
    return p.state != "failed" and p.length >= (PEG_MIN if p.after_ep is not None else FLAG_MIN)


def _best(ps: list) -> Optional[Pattern]:
    """A clean named shape beats "Base"; then the TRUE PEAK (the highest left high), except that a second peak within
    PEAK_TIE and PEAK_GAP+ sessions later starts the tighter shape; then the shape rank."""
    if not ps:
        return None
    ps = [p for p in ps if p.clean] or ps
    top = max(ps, key=lambda p: (p.left_high, RANK[p.type]))
    later = [p for p in ps if p.left_high >= top.left_high * (1 - PEAK_TIE) and p.k0 >= top.k0 + PEAK_GAP]
    if later:
        return max(later, key=lambda p: (p.k0, RANK[p.type]))
    same = [p for p in ps if p.k0 == top.k0]
    return max(same, key=lambda p: (RANK[p.type], p.length))


def _is_breakout_bar(S, b: int) -> bool:
    """A close over the prior 40-session high, where the day before was not."""
    return (b > BREAKOUT_LOOK and S.c[b] > max(S.h[b - BREAKOUT_LOOK:b])
            and S.c[b - 1] <= max(S.h[b - BREAKOUT_LOOK - 1:b - 1]))


def _recent(S, lows: list, ep_k: Optional[int]):
    """(breakout bar, the patterns it broke out of) for the newest breakout of the last BREAKOUT_RECENT sessions.

    A breakout bar is a close over the prior 40-session high (the day before was not), or a close over the highs of the
    3 sessions before it that is the first close over a candidate's pivot. The second kind catches a pivot under the old
    high (a W's middle peak, a lower lip): TSLA 2026-11-30 closed over the 404.40 W pivot, its high topped the W's lip,
    so the W left today's staircase and a 28-week "Base" from May was drawn for one day."""
    n = S.n
    for b in range(n - 1, max(BREAKOUT_LOOK + 1, n - BREAKOUT_RECENT - 1), -1):
        wide = _is_breakout_bar(S, b)
        if not (wide or S.c[b] > max(S.h[b - 3:b])):
            continue
        found = []
        # the base ends a few bars before the breakout close: the approach bars are not its left-side high
        for R in (b - 1, b - 2, b - 3):
            for p in candidates(S, R, lows, ep_k):
                k = _breakout(S, p, p.pivot_k + 1)
                if k is not None and (wide or k == b) and _live(S, p):
                    found.append(p)
        if wide or found:
            return b, found
    return None, []


def _forming(S, lows: list, ep_k: Optional[int]) -> list:
    """Candidates ending today whose pivot is not cleared (or was cleared at most BREAKOUT_RECENT sessions ago). A wick
    over the left high in the last WICK_BARS sessions WITHOUT a close over the pivot takes the base out of today's
    staircase, so the bars before it anchor it too (APP 2026-11-30 poked over the 418.77 flag high and closed under it:
    the flag vanished for a day and came back on the breakout)."""
    n = S.n
    out = [p for p in candidates(S, n - 1, lows, ep_k) if _live(S, p)]
    seen = {(p.type, p.k0) for p in out}
    for R in range(n - 2, n - 2 - WICK_BARS, -1):
        for p in candidates(S, R, lows, ep_k):
            if ((p.type, p.k0) in seen or max(S.h[R + 1:n]) <= S.h[p.k0] or max(S.c[R + 1:n]) > p.pivot
                    or min(S.l[R + 1:n]) < p.low):
                continue
            p.k1 = n - 1
            if _live(S, p):
                out.append(p)
                seen.add((p.type, p.k0))
    return out


def pick_current(S, lows: list, ep_k: Optional[int] = None, downtrend: bool = False):
    """(current pattern, nested pattern): the one pattern price is in now, or broke out of in the last BREAKOUT_RECENT
    sessions; nested = a clean shape inside its upper third (card / hover only, never a second box)."""
    bo, recent = _recent(S, lows, ep_k)
    forming = _forming(S, lows, ep_k)
    if bo is not None:
        # a flag on top of the breakout wins, once a trader would act on it: a half-built one hid HOOD's cup retest
        # (2026-09-14) for a day between two days of "Cup 8w, retest"
        cur = _best([p for p in forming if p.k0 >= bo and actionable(S, p, downtrend)]) or _best(recent)
        if cur is not None:
            return cur, None
    if not forming:
        return None, None
    cur = _best(forming)
    small = [p for p in forming if p.clean and p is not cur and p.k0 > cur.k0
             and p.low >= cur.low + 0.67 * (cur.pivot - cur.low)]
    return cur, (min(small, key=lambda p: p.length) if small else None)


def actionable(S, p: Pattern, downtrend: bool) -> bool:
    """Draw a FORMING base only when a trader would call it one now: the right side is built, price is near the pivot."""
    if p.state != "forming":
        return True
    k = S.n - 1
    c = max(S.c[max(p.k0, k - 2):k + 1])
    built = (c - p.low) / max(1e-9, p.pivot - p.low)
    if built < RIGHT_SIDE or 1 - c / p.pivot > NEAR_PIVOT:
        return False
    return not downtrend or (p.clean and built >= DOWNTREND_BUILT)


# ---- events and setups ----------------------------------------------------------------------------------------------
def episodic_pivots(S, look: int = EP_LOOK) -> list:
    """Open EP_GAP+ over the prior close on EP_VOL x the average volume (IPO fallback: the bars available, 10+), closing
    at least half the gap up. `held` = no close under the EP-day low since."""
    out = []
    for k in range(max(EP_FIRST, S.n - look), S.n):
        av = C.avg_volume(S, k)
        gap = S.o[k] / S.c[k - 1] - 1
        if av and gap >= EP_GAP and S.v[k] >= EP_VOL * av and S.c[k] >= S.c[k - 1] + 0.5 * (S.o[k] - S.c[k - 1]):
            held = all(S.c[j] >= S.l[k] for j in range(k, S.n))
            out.append({"k": k, "gap": gap, "vol": S.v[k] / av, "held": held})
    return out


def _upper(S, k: int, f: float = 0.5) -> bool:
    r = S.h[k] - S.l[k]
    return r > 0 and (S.c[k] - S.l[k]) / r >= f


def best_setup(S, cur: Optional[Pattern], eps: list) -> Optional[dict]:
    """The single setup of the last SETUP_LOOK sessions that attaches to the current pattern or a recent EP, by
    priority: Breakout > EP today > UnR > Breakout retest > Inside day > Pocket pivot; newest first within a rank.
    `trigger` = a close over it confirms; `invalid` = a close under it ends it (hover words, never a stop line)."""
    k = S.n - 1
    big = [(p.k, p.p) for p in C.zigzag(S, ZZ[1]) if p.kind == "L"]
    cands = []
    for j in range(max(1, k - SETUP_LOOK + 1), k + 1):
        av = C.avg_volume(S, j)
        vr = S.v[j] / av if av else None
        if cur and cur.breakout_k == j:
            light = vr is not None and vr < BO_VOL
            why = "Closed over the %s pivot%s" % (C.px(cur.pivot),
                                                   (" on %.1fx volume" % vr) if vr is not None else "")
            cands.append({"rank": 1, "k": j, "name": "Breakout", "why": why + (" (light volume)" if light else "") + ".",
                          "trigger": S.h[j], "invalid": max(S.l[j], cur.pivot * (1 - FAIL_CUT)), "light": light})
        for e in eps:
            if e["k"] == j:
                cands.append({"rank": 2, "k": j, "name": "EP", "why": "", "trigger": S.h[j], "invalid": S.l[j]})
        if cur is None:
            continue
        # UnR: undercut the pattern low or a 3-ATR swing low inside it after 3 closes over it, closed back over it
        refs = [("pattern low", cur.low)] + [("swing low", p) for kk, p in big if cur.k0 < kk < j - 3]
        if j >= 3:
            for nm, ref in refs[-2:]:
                if S.l[j] < ref < S.c[j] and _upper(S, j) and all(S.c[i] > ref for i in range(j - 3, j)):
                    cands.append({"rank": 3, "k": j, "name": "UnR",
                                  "why": "Undercut the %s %s and closed back over it." % (nm, C.px(ref)),
                                  "trigger": S.h[j], "invalid": S.l[j]})
                    break
        # breakout retest (the squat): broke out, closed back under the pivot, holding the 20 EMA
        if cur.breakout_k is not None and j == k and cur.breakout_k < j and S.c[j] < cur.pivot and S.c[j] >= S.e20[j]:
            cands.append({"rank": 4, "k": j, "name": "Breakout retest",
                          "why": "Back under the %s pivot, holding the 20 EMA %s." % (C.px(cur.pivot), C.px(S.e20[j])),
                          "trigger": cur.pivot, "invalid": min(S.l[cur.breakout_k:j + 1])})
        in_top = S.l[j] >= cur.low + IN_TOP * (cur.pivot - cur.low) and S.c[j] <= cur.pivot * (1 + BUY_ZONE)
        if S.h[j] <= S.h[j - 1] and S.l[j] >= S.l[j - 1] and in_top:
            cands.append({"rank": 5, "k": j, "name": "Inside day",
                          "why": "Inside the prior session at the top of the %s." % _name(cur).lower(),
                          "trigger": S.h[j], "invalid": S.l[j]})
        downs = [S.v[i] for i in range(max(1, j - 10), j) if S.c[i] < S.c[i - 1]]
        if S.c[j] > S.c[j - 1] and downs and S.v[j] > max(downs) and in_top and S.c[j] < cur.pivot:
            cands.append({"rank": 6, "k": j, "name": "Pocket pivot",
                          "why": "Up-day volume over every down day of the last 10.",
                          "trigger": S.h[j], "invalid": S.l[j]})
    if not cands:
        return None
    return min(cands, key=lambda x: (x["rank"], -x["k"]))


def prior_base(S, cur: Pattern, lows: list) -> Optional[Pattern]:
    """The clean, named base (4+ weeks) whose breakout came within PRIOR_GAP sessions before the current left high.
    Card text only: it is never drawn."""
    best = None
    for R in range(max(PRIOR_GAP, cur.k0 - PRIOR_GAP), cur.k0 - 1):
        b = R + 1
        if not _is_breakout_bar(S, b):
            continue
        for p in candidates(S, R, lows):
            if not p.clean or p.length < PRIOR_MIN:
                continue
            p.breakout_k = b
            if best is None or RANK[p.type] * p.length > RANK[best.type] * best.length:
                best = p
    if best:
        best.state = "worked" if max(S.c[best.breakout_k:]) >= best.pivot * 1.2 else "broke out"
    return best


# ---- the read -------------------------------------------------------------------------------------------------------
def _downtrend(S, ctx) -> bool:
    """ctx.regime is the authority; under SHORT_HISTORY bars (no 50-day yet: an IPO) pattern.md's fallback applies:
    close under a 20 EMA that is falling over 5 sessions, with the 10 EMA under the 20."""
    k = S.n - 1
    if S.s50[k] is not None:
        return bool(ctx.regime.get("downtrend"))
    if k < SHORT_SLOPE:
        return False
    return S.c[k] < S.e20[k] and S.e20[k] < S.e20[k - SHORT_SLOPE] and S.e10[k] < S.e20[k]


def read(S, ctx) -> dict:
    """The area's analysis: {cur, nested, ep, setup, prior, downtrend, stage4, note}. Pure; reads nothing past S.n - 1."""
    k = S.n - 1
    lows = _lows(S)
    downtrend = _downtrend(S, ctx)
    # False under 200 bars: the gate is skipped (IPOs). Confirmed by STAGE4_CLOSES sessions in a row: CELH sat on its
    # 200-day 2026-12-01..03 and the cup was drawn, hidden, drawn; TSLA lost its W for one close 0.3% under it (11/25)
    stage4 = bool(ctx.regime.get("stage4")) and all(C.regime(S, k - i)["stage4"] for i in range(1, STAGE4_CLOSES)
                                                    if k - i >= 0)
    eps = [e for e in episodic_pivots(S) if e["held"]]      # a gap that was given back is not a catalyst any more
    cur, nested = pick_current(S, lows, eps[-1]["k"] if eps else None, downtrend)
    if cur is not None and not actionable(S, cur, downtrend):
        cur, nested = None, None
    if cur is not None and stage4 and cur.after_ep is None:   # only a PEG flag may launch from under a falling 200-day
        cur, nested = None, None
    ep = eps[-1] if eps and eps[-1]["k"] >= k - EP_LOOK else None
    setup = best_setup(S, cur, eps)
    prior = prior_base(S, cur, lows) if cur is not None else None
    if prior is not None and (prior.k0 < ctx.w0 or (ep and prior.k1 < ep["k"] < cur.k0)):
        prior = None                      # out of view, or the EP (not a base) launched the run
    note = None
    if cur is None:
        note = NOTE_DOWNTREND if downtrend else NOTE_STAGE4 if stage4 else NOTE_NONE
    return {"cur": cur, "nested": nested, "ep": ep, "setup": setup, "prior": prior, "downtrend": downtrend,
            "stage4": stage4, "note": note}


# ---- the marks ------------------------------------------------------------------------------------------------------
def _name(p: Pattern) -> str:
    """The vocabulary name: a flag right after an EP is a PEG flag."""
    if p.after_ep is not None and p.type == "Flag" and p.length <= PEG_MAX:
        return "PEG flag"
    return VOCAB.get(p.type, p.type)


def _span(p: Pattern) -> int:
    """Bars the label counts: a W counts from its own lip (the drawing), everything else from the left high."""
    return p.k1 - p.pts[0][0] + 1 if p.type == "Double bottom" else p.length


def label(p: Pattern) -> str:
    return C.pattern_label(_name(p), _span(p))


def shape_type(p: Pattern) -> str:
    return "bowl" if p.type.startswith("Cup") else "w" if p.type == "Double bottom" else "box"


def buy_zone(p: Pattern) -> Optional[list]:
    return [C.rp(p.pivot), C.rp(p.pivot * (1 + BUY_ZONE))] if p.state in ("forming", "buy zone", "retest") else None


def bowl_curve(pts: list, xs: list) -> list:
    """Reference monotone cubic (Fritsch-Carlson PCHIP) through [(x, y)] evaluated at xs: what the client draws for a
    bowl (d3 curveMonotoneX is the same family). Points with equal x keep the first."""
    px_, py_ = [], []
    for x, y in pts:
        if px_ and x <= px_[-1]:
            continue
        px_.append(float(x))
        py_.append(float(y))
    n = len(px_)
    if n == 1:
        return [py_[0] for _ in xs]
    h = [px_[i + 1] - px_[i] for i in range(n - 1)]
    dl = [(py_[i + 1] - py_[i]) / h[i] for i in range(n - 1)]
    m = [0.0] * n
    m[0], m[-1] = dl[0], dl[-1]
    for i in range(1, n - 1):
        if dl[i - 1] * dl[i] <= 0:
            m[i] = 0.0
        else:
            w1, w2 = 2 * h[i] + h[i - 1], h[i] + 2 * h[i - 1]
            m[i] = (w1 + w2) / (w1 / dl[i - 1] + w2 / dl[i])
    if n > 2:
        for i in (0, n - 1):                                 # keep the end slopes from overshooting
            j = 0 if i == 0 else n - 2
            if m[i] * dl[j] <= 0:
                m[i] = 0.0
            elif abs(m[i]) > 3 * abs(dl[j]):
                m[i] = 3 * dl[j]
    out = []
    for x in xs:
        if x <= px_[0]:
            out.append(py_[0])
            continue
        if x >= px_[-1]:
            out.append(py_[-1])
            continue
        i = max(j for j in range(n - 1) if px_[j] <= x)
        t = (x - px_[i]) / h[i]
        h00, h10 = 2 * t ** 3 - 3 * t ** 2 + 1, t ** 3 - 2 * t ** 2 + t
        h01, h11 = -2 * t ** 3 + 3 * t ** 2, t ** 3 - t ** 2
        out.append(h00 * py_[i] + h10 * h[i] * m[i] + h01 * py_[i + 1] + h11 * h[i] * m[i + 1])
    return out


def _md(S, k: int, ctx) -> str:
    return C.md(S.t(k), ref=ctx.asof)


def _state_words(p: Pattern) -> str:
    return {"forming": "forming", "buy zone": "in the buy zone", "extended": "extended past the buy zone",
            "retest": "back under the pivot after a breakout"}.get(p.state, p.state)


def _shape_mark(S, ctx, p: Pattern, nested: Optional[Pattern]) -> dict:
    d = lambda k: S.t(k)
    name = _name(p)
    lab = label(p)
    typ = shape_type(p)
    start = p.pts[0][0] if p.type == "Double bottom" else p.k0
    geom = {"pts": [(d(k), v) for k, v in p.pts]}
    if typ == "box":
        geom["pts2"] = [(d(k), v) for k, v in p.pts2]
    title = "%s · %s" % (lab, p.state)
    text = "From %s: pivot %s, low %s on %s, %.1f%% deep. %s." % (
        _md(S, start, ctx), C.px(p.pivot), C.px(p.low), _md(S, p.low_k, ctx), 100 * p.depth,
        _state_words(p).capitalize())
    if p.state == "forming":
        text += " A close over %s confirms it." % C.px(p.pivot)
    detail = {"name": name, "state": p.state, "start": d(start), "end": d(p.k1), "pivot": C.rp(p.pivot),
              "pivot_d": d(p.pivot_k), "low": C.rp(p.low), "low_d": d(p.low_k), "depth_pct": round(100 * p.depth, 1),
              "weeks": round(_span(p) / 5, 1), "breakout_d": d(p.breakout_k) if p.breakout_k is not None else None,
              "buy_zone": buy_zone(p), "clean": p.clean, "sloped": p.sloped,
              "handle": ({"start": d(p.handle[0]), "end": d(p.handle[1]), "high": C.rp(p.handle[2]),
                          "low": C.rp(p.handle[3])} if p.handle else None),
              "nested": ({"type": _name(nested), "start": d(nested.k0), "pivot": C.rp(nested.pivot)}
                         if nested else None),
              "after_ep": d(p.after_ep) if p.after_ep is not None else None}
    if p.type == "Base":
        geom["dash"] = True                                     # an unnamed range: dashed, no fill (C11)
    return K.mark(AREA, typ, "bull", lab, anchors=(_slug(name), d(p.k0)), priority=PRIORITY["shape"],
                  status=STATUS.get(p.state, "active"), hover_title=title[:K.HOVER_TITLE_MAX], hover_text=text,
                  detail=detail, d0=d(start), d1=d(p.k1), **geom)


def _pivot_mark(S, ctx, p: Pattern) -> dict:
    bz = buy_zone(p)
    text = "%s pivot from %s, %s." % (label(p), _md(S, p.pivot_k, ctx), _state_words(p))
    if bz:
        text += " Buy zone %s-%s." % (C.px(bz[0]), C.px(bz[1]))
    if p.state == "forming":
        text += " A close over %s confirms it." % C.px(p.pivot)
    elif p.breakout_k is not None:
        text += " Broke out %s. A close under %s ends it." % (_md(S, p.breakout_k, ctx),
                                                             C.px(max(p.low, p.pivot * (1 - FAIL_CUT))))
    return K.mark(AREA, "pivot", "pivot", C.pivot_label(p.pivot), anchors=("pivot", S.t(p.pivot_k)),
                  priority=PRIORITY["pivot"], status=STATUS.get(p.state, "active"),
                  hover_title=("Pivot %s · %s" % (C.px(p.pivot), p.state))[:K.HOVER_TITLE_MAX], hover_text=text,
                  detail={"state": p.state, "buy_zone": bz}, price=p.pivot, d0=S.t(p.pivot_k), d1=None)


def _ep_mark(S, ctx, e: dict, setup_today: bool) -> dict:
    d0 = S.t(e["k"])
    text = "Opened %+.1f%% on %.1fx volume and has held the gap-day low %s since." % (
        100 * e["gap"], e["vol"], C.px(S.l[e["k"]]))
    return K.mark(AREA, "marker", "bull", "EP", anchors=("ep", d0), priority=PRIORITY["ep"], status="confirmed",
                  yields_to=[C.mark_id("gap", d0)], hover_title="Episodic pivot %s" % _md(S, e["k"], ctx),
                  hover_text=text, d0=d0, at="low",
                  detail={"gap_pct": round(100 * e["gap"], 1), "vol_x": round(e["vol"], 1), "p": C.rp(S.l[e["k"]]),
                          "setup_today": setup_today})


def _setup_mark(S, ctx, x: dict) -> dict:
    d0 = S.t(x["k"])
    text = "%s A close over %s confirms it; a close under %s ends it." % (x["why"], C.px(x["trigger"]),
                                                                         C.px(x["invalid"]))
    return K.mark(AREA, "marker", "bull", x["name"], anchors=("setup", d0), priority=PRIORITY["setup"],
                  status="active", hover_title=("%s %s" % (x["name"], _md(S, x["k"], ctx)))[:K.HOVER_TITLE_MAX],
                  hover_text=text.strip(), d0=d0, at="low",
                  detail={"trigger": C.rp(x["trigger"]), "invalid": C.rp(x["invalid"]), "p": C.rp(S.l[x["k"]]),
                          "light_volume": bool(x.get("light"))})


def _slug(name: str) -> str:
    return name.lower().replace("/", "").replace(" ", "_").replace("__", "_")


def _prior_text(S, ctx, q: Pattern) -> str:
    lab = label(q)
    return "Prior base: %s%s, broke out %s." % (lab[:1].lower(), lab[1:], _md(S, q.breakout_k, ctx))


def find(S, ctx, prev=None) -> dict:
    """Area entry point (AREA_API.md). Marks ranked shape > pivot > setup > EP; the composer caps at 3."""
    r = read(S, ctx)
    cur, ep, x = r["cur"], r["ep"], r["setup"]
    marks = []
    if cur is not None:
        marks.append(_shape_mark(S, ctx, cur, r["nested"]))
        marks.append(_pivot_mark(S, ctx, cur))
    setup_today = bool(x and x["name"] == "EP" and ep is not None and ep["k"] == x["k"])
    if x is not None and x["name"] != "EP":
        marks.append(_setup_mark(S, ctx, x))
    if ep is not None:
        marks.append(_ep_mark(S, ctx, ep, setup_today))
    card = {"prior_base": _prior_text(S, ctx, r["prior"])} if r["prior"] is not None else None
    return {"marks": marks, "note": r["note"], "card": card, "now": None}
