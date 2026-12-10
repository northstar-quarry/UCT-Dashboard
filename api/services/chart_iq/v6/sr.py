"""Chart IQ area `sr` (v7): horizontal support and resistance over the whole history, the way a pro draws it by hand.

Spec: lab/chart_iq_rebuild/v7/specs/sr.md. The owner's verdict on v6 (12/07): "Support and resistance can have more lines
and go back historically over 250 days." v7 reads every bar the loader gives (up to common.N_BARS = 5 years), finds the
prices the market has respected again and again, and draws the nearest ones on each side plus the major historical ones.
Only bars[0..k] are read (k = the as-of bar): no lookahead.

  1. PIVOTS. Every bar whose high (low) is the extreme of f bars each side; f = the largest width up to 20 that holds
     (the "order": 2-3 a minor swing, 5+ a real turn, 10+ a base high / low). Two bars to its right at least. Its
     reaction / approach = the move away / into it over 20 bars, in the ATR AT THE PIVOT (so a 2021 swing is judged in
     2021's volatility). A touch: order >= 2 and reaction >= 0.75. Big gap edges (gap >= 1.5 ATR on >= 1.5x volume)
     are touches too (the bar before the gap: its high for a gap up, its low for a gap down).
  2. TOLERANCE. Price levels five years apart sit at different prices, so the tolerance is a PERCENT of the level:
     0.5 x the current ATR% (median of the last 63 bars), clamped to 0.6%..4%.
  3. CLUSTERS. Every seed (a pivot of order >= 3 with reaction >= 1.25, or a special: ATH, 52-week extreme, structure
     high / low, last broken pivot) gathers every touch within the tolerance; the centre is the MEDOID (a real swing
     price, so the line sits exactly on a high or low on the chart); members are re-gathered around it; touches under 5
     bars apart are one episode. History older than the point where price had closed through the level more than 4
     times is dropped (the level's "life" restarts).
  4. QUALIFY. 2+ episodes; or a big turn standing alone (order >= 10, reaction >= 3, approach >= 1.5: a prior base high
     or low); or a special.
  5. STRENGTH (ranking only, never shown): recency-weighted touches (cap 6), reaction size, role reversal, heavy volume
     at a touch and volume traded at the price (a volume-at-price profile of the last 2 years), the special tags,
     minus closes through it and minus age. +0.5 for a level drawn yesterday (stability).
  6. SHOW (fix round 12/07, the owner-proxy judge: "the engine skips the level a pro draws first"). Inside the
     visible price range of the 252-bar window (3% slack), plus at most one level beyond the window's top (bottom).
     Order: (a) the pro's checklist, before anything far: the latest swing low / high (yesterday's high counts once
     today rejected it by 1 ATR), the base floor / top (structure), the just-broken pivot, the ATH / 52-week extreme
     within 25%; an anchor that clashes with a drawn shelf joins it as one zone (SPY ATH 781.62 + 774-779); (b) the
     3 nearest a side within 12% of price; (c) the ATH (else the 52-week high) anywhere in view; (d) the rest by
     strength discounted by distance, at most 2 a side farther than 35%. Never a level inside a tight base (floor
     and top within 3.5 ATR), never a congestion midline (4+ closes through it in 40 bars). Spacing: max(0.6 ATR,
     3% of the window's range) on one side; a support and a resistance either side of price need only 0.1 ATR.
     Shelves of one structure on one side within 1.1 ATR become one zone. At most 5 a side, BUDGET['desktop']['sr'].
  7. DRAW. A LINE at the medoid when the touches sit within 0.35 ATR of each other, else a ZONE whose edges are real
     touch prices (outer touch on each side within 0.6 ATR of the centre, one outlier trimmed from 5+ touches); an
     ATH / 52-week zone has the extreme as its outer edge. Role by position; a close inside a zone takes the side
     price came from. The tag shows ONE price, the edge facing price (the range is in the hover title). A level whose
     history is older than the window starts 3 bars before its first test inside it (no full-width lines through
     unrelated price action). detail.flip_d / detail.was date a role reversal for the renderer.
  8. EDGES. Under 30 bars nothing. An unadjusted split (one-bar move > 40% with the prior close outside the new bar)
     drops every bar before it.

v8 (12/07, scored against hand-drawn reference levels in the lab; spec lab/chart_iq_rebuild/v8/specs/sr.md). A pro
draws 1-2 levels a chart, each on an obvious price; v7 drew ~7. Changes:
  - THREE MORE SPECIALS, the lines traders label by name: the heaviest-volume CLOSE of the last 3 years ('HVE close',
    hve()); the holding gap-day low / high of the latest big gap (gap_day()); and the current tight range's top and
    floor plus the top (floor) of the range price broke out of (steps(): bodies within 2.5 ATR for 6+ bars; the line is
    the median of its 3 highest highs, so one wick does not move it). Each is an anchor near price.
  - No 52-week-low special (never drawn as such). The broken pivot is the one NEAREST price among those cleared in the
    last 40 bars (made within 120). A tight base is also under 12% of price.
  - FEWER, NEARER: the strength pass stops at 15% from the close, then one level a side beyond it; no level but the ATH
    past 60%; the ATH pass only within 25%. Over TRIM (4) the least drawable levels go (_draw, a logistic fit on the
    train split, rounded), but the strongest historical level (score 9+) beyond 15% keeps its place: multi-year
    history stays, one line of it.

Fix round 12/07 (the owner-proxy judge's D1-D9 on the v8 test charts; train/test scored in lab/chart_iq_rebuild/v8):
  - HVE close: 2.5x (was 3.0x: CRWV's 136.85 traded 2.74x), and the heaviest qualifying bar of the last YEAR whose close
    sits within 20% of price (was the single 3-year maximum, which was usually too far to draw and hid the near one).
  - Gap-day edge: a 0.5 ATR gap counts on 3x+ volume (NVTS's 4/21 gap low 14.19: 0.81 ATR on 4.2x).
  - Per side: at most 2 resistances and 3 supports (HOOD stacked 3 overhead; traders draw <= 2 above, now and then a
    3-rung stop ladder below). No level but the ATH past 40% from price.
  - The one far slot a side prefers a prior base top / breakout shelf / role reversal, recent over old (_far_key).
  - Lines, not bands: a zone wider than 0.6 ATR or 2% of price is drawn as ONE line at its medoid / extreme (the touch
    range stays in the hover title and detail.zone). This costs scored recall: part of the old credit was band width.
  - Measured and rejected: reading step lines off bars before today (D4, train -3); 'latest' HVE instead of heaviest.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field
from statistics import median
from typing import Optional

from . import common as C
from . import contract as K
from . import vprofile as VP

USES_PREV = True            # the composer passes yesterday's S/R marks as `prev` (stickiness, BUILD-PLAN 1.5)

# ------------------------------------------------------------------------------------------------------- thresholds

F_MAX = 20                  # widest pivot order measured
SIDE = 20                   # bars over which reaction / approach are measured
TOUCH_F, TOUCH_REACT = 2, 0.75
SEED_F, SEED_REACT = 3, 1.25
MAJOR_F, MAJOR_REACT, MAJOR_APPROACH = 5, 2.0, 1.0
FRESH_REACT = 1.5           # a pivot of the last SIDE bars is major on this much reaction (its move is still running)
BIG_F, BIG_REACT, BIG_APPROACH = 10, 3.0, 1.5     # a base high / low: may stand alone
GAP_ATR, GAP_VOL = 1.5, 1.5 # a gap this big on this much volume leaves an edge that is a touch
EPISODE = 5                 # touches closer than this (bars) are one
TOL_ATR = 0.5               # cluster tolerance, in current ATR%, applied as a percent of the level price
TOL_MIN_PCT, TOL_MAX_PCT = 0.006, 0.04
ATR_PCT_BARS = 63
CROSS_FRAC = 0.5            # a decisive close through a level: beyond CROSS_FRAC x the tolerance
MAX_CROSSES = 4             # more than this many crosses since a touch ends the level's life before it
YEAR = 252

# strength
TEST_CAP = 6.0
W_RECENT, W_2Y, W_OLD = 1.0, 0.75, 0.5        # a touch in the last year / two years / older
GAP_TOUCH_W = 0.6
REACT_W, REACT_CAP = 0.25, 8.0
REACT_SUM_W, REACT_SUM_CAP = 0.08, 12.0
FLIP_BONUS = 1.0
HEAVY_VOL = 1.8             # a touch on this much volume
HEAVY_BONUS = 0.5
HVN_RATIO = 1.4             # volume traded at the level's price vs the profile's mean
HVN_BONUS = 0.75
STRUCT_BONUS = 2.0
BROKEN_BONUS = 1.5
EXT_BONUS = 1.5             # 52-week extreme or all-time high
BIG_BONUS = 1.0
CROSS_PEN = 0.4
AGE_PEN, AGE_DIV = 0.75, 250.0
STICKY_BONUS = 0.5
RECENT_REACT_BONUS = 0.0    # r19 B2 item 9: a real reaction (a pivot, SEED_REACT+) in the last RECENT_REACT_BARS sessions
RECENT_REACT_BARS = 63      # ... would rank a level over an equal one whose last reaction is older. MEASURED at 0.4: the
                            # truth gate's Focus S/R credit fell 81.70 -> 80.00 (over its one-object limit), so it is OFF;
                            # touch count and recency already rank through the recency-weighted count (_w) and AGE_PEN
STICKY_TOL = 0.25           # ATR: yesterday's line or band within this of today's
# r19 B3 item 14: volume-by-price shelves (v6/vprofile.py, the port of the chart's own volume profile) as S/R candidates:
# the point of control and the top 1-2 high-volume nodes of the last year. A shelf within VP_MERGE_ATR (or the cluster
# tolerance) of a level already found JOINS it (a tag, a hover phrase, the bonus): never a second line at that price.
# A shelf with no level near it becomes its own candidate (one 'P' touch at the latest session that traded through it)
# and competes in select() like every other level. The bonus is the shelf's only strength term (sr's own Profile above
# stays the internal heavy-volume bonus, a different, log-binned measure; both read the same bars).
USE_VP = True
VP_MERGE_ATR = 0.5
VP_BONUS = {"vp-poc": 2.0, "vp-node": 1.5}
VP_HOST_BONUS = {"vp-poc": 1.0, "vp-node": 0.5}   # a level a shelf joined gains this much (the full VP_BONUS is a
                            # lone shelf's whole strength). Measured: the full bonus on hosts +1.7 truth objects but it
                            # re-ranked a few levels the rotation then found drawn off their touches; none: +0
MIN_SCORE = 3.0
MIN_NEAR = 2.5              # the nearest level per side (and an anchor) may be a little weaker
NEAR_LOSES = 1.4           # ... unless a clashing one is this much stronger

# the heaviest-volume close and the gap day's edge (the 'HVE close' and 'gap low' lines of a hand-drawn chart)
HVE_BARS = 756
HVE_SKIP = 15
HVE_MULT = 2.5               # fix round 12/07: CRWV's 'HVE close 136.85' traded 2.74x
GAPDAY_BARS = 126
GAPDAY_SLACK = 1.0         # ATR: a close this far through the gap-day edge ends it (a retest may undercut it)
GAPDAY_ATR = 1.0
GAPDAY_ATR_HV, GAPDAY_VOL_HV = 0.5, 3.0   # a smaller gap counts on heavy volume (NVTS 4/21: 0.81 ATR on 4.2x)
GAPDAY_DIST = 0.15          # a holding gap-day edge is an anchor within this of the close
HVE_DIST = 0.20             # fix round 12/07: the HVE close drawn is the heaviest bar (>= HVE_MULT) whose close sits
HVE_WIN = 252               # within this of price, in the last year ('latest' instead of 'heaviest' measured train -9;
HVE_PICK = "heaviest"       # a 30% reach drew KTOS's 51.71 and lost a hit)

STEP_DIST = 0.15

# last broken pivot / structure / the latest swing either side
BROKEN_MADE = 120
BROKEN_BARS = 40
LAST_F, LAST_REACT = 3, 1.0     # the latest swing high above (low below) price: order 3+ (or cut by today), 1 ATR move

# the pro's checklist (judge round 12/07): these are drawn before any level more than ANCHOR_DIST from price
ANCHOR_TAGS = ("structure-low", "structure-high", "last-low", "last-high", "broken-high", "broken-low")
ANCHOR_DIST = 0.30          # a structure / last-swing / broken level farther than this from the close is no anchor
EXT_DIST = 0.25             # the all-time / 52-week high (low) is an anchor within this of the close
FAR_DIST = 0.35             # a level this far from the close is "far": at most FAR_MAX a side (the ATH first)
FAR_MAX = 2
STRENGTH_DIST = 0.15        # v8: the strength pass only reaches this far from the close ...
FAR_SHELF, FAR_AGE = 3.0, 4.0   # the far pick's preference for a shelf / flip, and against age (per year)
FAR_BASE = 2.0              # ... and more for a prior base's top / floor (a flip alone is any old swing)
FAR_PICK = 1                # ... then at most this many levels a side farther than that, strongest first
TOP_DIST = 0.25             # the ATH / 52-week high pass only reaches this far
MAX_DIST = 0.40             # no level (but the ATH) farther than this from the close (IREN's 9.77 under 45; fix round
                            # 12/07 from 0.6: NVTS 7.71, KC 7.42, KTOS 34.06 were 48-57% away and never drawn)
BASE_MAX_PCT = 0.12         # a tight base is also within this of price (30% on an 8% ATR chart is no tight base)
BROKEN_NEAREST = True       # the broken pivot nearest price, not merely the latest one (INTC gapping over 26.5)
USE_HVE = True              # v8 specials, each a switch for the lab: the heaviest-volume close ...
USE_GAPDAY = True           # ... the holding gap-day edge ...
USE_STEPS = True            # ... the current tight range's top and floor and the range price broke out of ...
USE_52L = False             # ... and the 52-week low, which is almost never drawn as such
STEP_BARS = 120
STEP_MIN = 6
STEP_ATR = 2.5
STEP_SHELVES = 2            # the current step and the one before it (3 measured: train -2)
OLD_STEPS = 1               # ... and the one before those tags its level 'base-top' (the far slot's preference)
STEP_AGE = 10               # the newest step must reach this close to today to be "the current base"

# v8 trim: a pro draws 1-2 lines a chart; at most TRIM levels, the least drawable dropped first
TRIM = 4
SIDE_TRIM = {"R": 2, "S": 3}   # fix round 12/07: at most this many a side (HOOD drew 3 overhead, the trader one; the
                            # hand-drawn charts carry <= 2 resistances and now and then 3 supports: a stop ladder)
SIDE_MIN_DIST = 0.30        # ... and the best one a side within this of price always stays (NVDA: no support at all)
FAR_KEEP = 9.0              # ... but the strongest level farther than STRENGTH_DIST stays when this strong
# _draw: a logistic fit on the train split's drawn levels (lab/chart_iq_rebuild/v8), rounded by hand
DW_B, DW_D, DW_D10, DW_AGE, DW_SCORE, DW_N = -1.95, 2.6, 1.1, 0.45, 0.7, 0.3
DW_R, DW_CHOP, DW_HVE, DW_LASTH, DW_ATH, DW_BIG, DW_GAP, DW_52L = 0.45, 0.4, 0.95, 0.3, 0.4, 0.25, 0.0, 1.2
DW_STEP = 0.5
DIST_PEN = 6.0              # the strength pass ranks by score - DIST_PEN x (distance beyond DIST_FREE)
DIST_FREE = 0.15
CHOP_BARS = 40              # a level the last CHOP_BARS closes crossed CHOP_MAX+ times is a congestion midline
CHOP_MAX = 4
OPP_GAP_ATR = 0.1           # a support and a resistance either side of price only need this much clear chart
MERGE_GAP_ATR = 1.1         # two drawn shelves on one side this close (edge to edge) become one zone ...
MERGE_MAX_ATR = 1.6         # ... when the merged zone stays this narrow
MERGE_MAX_PCT = 0.035       # ... and this narrow in percent of price, or one ATR% on a wild chart (a 12-point
                            # PLTR zone is two levels; CRWV's 60.55-64.39 on a 13% ATR is one)
BASE_ATR = 3.5              # a base whose floor and top anchors sit this close: no level drawn inside it
LINES_ONLY = True           # fix round 12/07: a zone of touches is drawn as one line ...
ZONE_KEEP_ATR = 0.6         # ... unless it is this narrow (a tight shelf reads as one thick line)
ZONE_KEEP_PCT = 0.02        # ... and this narrow in percent (GLW's 162-170 on a 9% ATR is a scatter, not a shelf)
LINE_AT = "price"           # ... at the edge facing price ('near') or the medoid / extreme ('price')
RAY_FRAME = 126             # r13 fix 11: compose.DEFAULT_VIEW_BARS (sr cannot import compose)
RAY_STUB = 3                # a line whose history starts before the window starts this many bars before its
                            # first in-window test (TradingView rays start at the pivot, not the chart's left edge)

# selection
VIEW_SLACK = 0.03
EDGE_NEAR = 0.12            # price within 12% of the window's top / bottom: one level beyond it may show
BEYOND_MAX = 0.20          # ... at most 20% from the close (a farther one squashes the chart)
SEP_ATR, SEP_RANGE = 0.6, 0.03
BAND_GAP = 0.4              # bands need this x SEP of clear chart between them
MAX_PER_SIDE = 5
NEAR_N = 3                  # the nearest 3 a side first, then the major ones by strength
NEAR_DIST = 0.12            # ... "nearest" means within this of the close (farther ones compete on strength)
ZONE_MIN_ATR, ZONE_MAX_ATR = 0.35, 1.2
PRIOR_CLOSES = 5
PROFILE_BARS = 504
PRIORITIES = (90, 80, 70, 62, 55)

MIN_BARS = C.FLOORS["sr"]
SPLIT_MOVE = 0.40
SPLIT_RATIOS = (2.0, 3.0, 4.0, 5.0, 8.0, 10.0, 15.0, 20.0)
SPLIT_RATIO_TOL = 0.04

PIV = ("H", "L")            # swing kinds that are pivots (G / V / D are touches of another kind)

_MONTHS = ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")


# ----------------------------------------------------------------------------------------------------------- model

@dataclass(frozen=True)
class Swing:
    k: int
    p: float
    kind: str               # "H" | "L" | "G" (a gap edge) | "V" (the heaviest-volume close) | "D" (a gap day's edge)
    react: float            # ATR (at the pivot) moved away over the next SIDE bars
    approach: float         # ATR travelled into it over the prior SIDE bars
    frac: int               # pivot order
    fresh: bool = False     # fewer than SIDE bars to its right
    vm: float = 0.0         # volume multiple of the pivot bar

    @property
    def key(self):
        return (self.kind, self.k)

    @property
    def major(self) -> bool:
        need = FRESH_REACT if self.fresh else MAJOR_REACT
        return self.kind in PIV and self.frac >= MAJOR_F and self.react >= need and self.approach >= MAJOR_APPROACH

    @property
    def big(self) -> bool:
        return (self.kind in PIV and self.frac >= BIG_F and self.react >= BIG_REACT
                and self.approach >= BIG_APPROACH)


@dataclass
class Level:
    price: float
    lo: float
    hi: float
    tests: list = field(default_factory=list)    # Swing, one per episode
    ep0: dict = field(default_factory=dict)      # test key -> first bar of its episode
    flip: bool = False
    tags: list = field(default_factory=list)
    crosses: int = 0
    score: float = 0.0
    role: str = ""
    sticky: bool = False
    broke: Optional[int] = None
    band: Optional[tuple] = None
    hvn: float = 0.0
    beyond: bool = False
    chop: int = 0           # closes through the level in the last CHOP_BARS bars
    merged: bool = False    # two drawn shelves of one structure joined into one zone
    why: str = ""           # the selection step that drew it (diagnostics)


@dataclass
class Env:
    """Per-chart constants every step needs."""
    k: int
    start: int
    a: float                # current ATR
    tol_pct: float
    w0: int
    wlo: float
    whi: float
    ext: dict = field(default_factory=dict)     # tag -> the extreme's price (ath, 52w-high, 52w-low)


# ----------------------------------------------------------------------------------------------------------- pivots

def _split_ratio(r: float) -> bool:
    """r (prior close / open, or its inverse) within SPLIT_RATIO_TOL of a common split ratio."""
    r = r if r >= 1 else 1.0 / r
    return any(abs(r / q - 1.0) <= SPLIT_RATIO_TOL for q in SPLIT_RATIOS)


def split_start(S: C.Series, k: int) -> int:
    """First bar the levels may read: after the last one-bar move over SPLIT_MOVE whose prior close sits outside the
    new bar's range AND whose open-to-prior-close ratio is a common split ratio (2, 3, 4, 5, 8, 10, 15, 20, 1/x). A
    real earnings gap (APP +46% 11/2024) is not a split. 0 when there is none."""
    start = 0
    for j in range(1, k + 1):
        pc = S.c[j - 1]
        if (pc > 0 and S.o[j] > 0 and abs(S.c[j] / pc - 1.0) > SPLIT_MOVE and not (S.l[j] <= pc <= S.h[j])
                and _split_ratio(pc / S.o[j])):
            start = j
    return start


def atr_pct(S: C.Series, k: int, start: int = 0) -> float:
    xs = [S.atr[j] / S.c[j] for j in range(max(start, k - ATR_PCT_BARS + 1), k + 1) if S.c[j] > 0 and S.atr[j]]
    return median(xs) if xs else 0.03


def tolerance_pct(S: C.Series, k: int, start: int = 0) -> float:
    return min(TOL_MAX_PCT, max(TOL_MIN_PCT, TOL_ATR * atr_pct(S, k, start)))


def _order(x: list, j: int, start: int, k: int, high: bool) -> int:
    """Pivot order: the largest f <= F_MAX for which bar j is the extreme of f bars each side (ties allowed; the right
    side is cut at k, the left at `start`)."""
    v = x[j]
    f = 0
    for d in range(1, F_MAX + 1):
        lft, rgt = j - d, j + d
        if lft < start:
            break
        if (x[lft] > v) if high else (x[lft] < v):
            break
        if rgt <= k and ((x[rgt] > v) if high else (x[rgt] < v)):
            break
        f = d
    return f


def _react(S: C.Series, j: int, kind: str, k: int) -> float:
    a = S.atr[j] or 1e-9
    hi = min(k, j + SIDE)
    if hi <= j:
        return 0.0
    if kind == "H":
        return (S.h[j] - min(S.l[j + 1:hi + 1])) / a
    return (max(S.h[j + 1:hi + 1]) - S.l[j]) / a


def _approach(S: C.Series, j: int, kind: str, start: int) -> float:
    lo = max(start, j - SIDE)
    if lo >= j:
        return 0.0
    a = S.atr[j] or 1e-9
    if kind == "H":
        return (S.h[j] - min(S.l[lo:j])) / a
    return (max(S.h[lo:j]) - S.l[j]) / a


def pivots(S: C.Series, k: int, start: int = 0) -> list:
    """Every touch-grade pivot (order >= 2, reaction >= TOUCH_REACT, 2+ bars to its right) from `start` to k - 2, plus
    yesterday's bar when today already rejected it by LAST_REACT ATR."""
    out = []
    for j in range(start + 2, k - 1):
        for kind, x in (("H", S.h), ("L", S.l)):
            # cheap pre-check: a pivot of order 2 at least
            v = x[j]
            if kind == "H" and (x[j - 1] > v or x[j + 1] > v or x[j - 2] > v or x[j + 2] > v):
                continue
            if kind == "L" and (x[j - 1] < v or x[j + 1] < v or x[j - 2] < v or x[j + 2] < v):
                continue
            f = _order(x, j, start, k, kind == "H")
            if f < TOUCH_F:
                continue
            r = _react(S, j, kind, k)
            if r < TOUCH_REACT:
                continue
            vm = C.vol_mult(S, j) or 0.0
            out.append(Swing(j, v, kind, r, _approach(S, j, kind, start), f, fresh=k - j < SIDE, vm=vm))
    # yesterday's bar, rejected today: a swing already when today moved LAST_REACT ATR away from it (CBRS 131.30 on
    # 12/3, CRWV 56.93: the high price just failed at is the first line a trader draws). One bar to its right.
    j = k - 1
    if j - 2 >= start:
        for kind, x in (("H", S.h), ("L", S.l)):
            v = x[j]
            if (x[k] < v if kind == "H" else x[k] > v) and (x[j - 1] <= v and x[j - 2] <= v if kind == "H"
                                                             else x[j - 1] >= v and x[j - 2] >= v):
                f = _order(x, j, start, k, kind == "H")
                r = _react(S, j, kind, k)
                if f >= TOUCH_F and r >= LAST_REACT:
                    out.append(Swing(j, v, kind, r, _approach(S, j, kind, start), f, fresh=True,
                                     vm=C.vol_mult(S, j) or 0.0))
    return out


def gap_edges(S: C.Series, k: int, start: int = 0) -> list:
    """The pre-gap edge of every big gap (>= GAP_ATR prior ATR on >= GAP_VOL volume) as a touch of kind G."""
    out = []
    for j in range(start + 1, k + 1):
        a = C.atr_prior(S, j) or 1e-9
        vm = C.vol_mult(S, j) or 0.0
        if vm < GAP_VOL:
            continue
        if S.l[j] > S.h[j - 1] and (S.l[j] - S.h[j - 1]) >= GAP_ATR * a:
            out.append(Swing(j - 1, S.h[j - 1], "G", (S.l[j] - S.h[j - 1]) / a, 0.0, 0, vm=vm))
        elif S.h[j] < S.l[j - 1] and (S.l[j - 1] - S.h[j]) >= GAP_ATR * a:
            out.append(Swing(j - 1, S.l[j - 1], "G", (S.l[j - 1] - S.h[j]) / a, 0.0, 0, vm=vm))
    return out


def _episodes(sw: list):
    """One test per episode (touches under EPISODE bars apart), the larger reaction kept (a pivot beats a gap edge).
    Returns (tests, ep0)."""
    out, ep0 = [], {}
    for s in sorted(sw, key=lambda s: (s.k, s.kind not in PIV)):
        if out and s.k - out[-1].k < EPISODE:
            first = ep0.pop(out[-1].key)
            cur = out[-1]
            if (s.kind in PIV, s.react) > (cur.kind in PIV, cur.react):
                out[-1] = s
            ep0[out[-1].key] = first
            continue
        out.append(s)
        ep0[s.key] = s.k
    return out, ep0


def _cross_bars(S: C.Series, price: float, tol: float, k_from: int, k: int) -> list:
    """Bars of decisive closes through `price` (beyond tol) from k_from to k."""
    side, out = 0, []
    for j in range(k_from, k + 1):
        c = S.c[j]
        s = 1 if c > price + tol else -1 if c < price - tol else 0
        if s and side and s != side:
            out.append(j)
        if s:
            side = s
    return out


def _structure(S: C.Series, sw: list, k: int) -> dict:
    """The last major swing high not exceeded since and the last major swing low not undercut since."""
    out = {}
    for kind in ("H", "L"):
        for s in sorted((s for s in sw if s.kind == kind and s.major), key=lambda s: -s.k):
            if kind == "H" and all(S.h[i] <= s.p for i in range(s.k + 1, k + 1)):
                out["structure-high"] = s
                break
            if kind == "L" and all(S.l[i] >= s.p for i in range(s.k + 1, k + 1)):
                out["structure-low"] = s
                break
    return out


def _broken(S: C.Series, sw: list, k: int) -> dict:
    """The last broken pivot per kind: {tag: (swing, break bar)} (old resistance now support; mirrored)."""
    out = {}
    c = S.c[k]
    for kind in ("H", "L"):
        cand = [s for s in sw if s.kind == kind and s.frac >= 2 and s.approach >= MAJOR_APPROACH
                and s.react >= (FRESH_REACT if s.fresh else MAJOR_REACT) and k - s.k <= BROKEN_MADE]
        if not cand:
            continue
        if BROKEN_NEAREST:
            # every swing cleared in the last BROKEN_BARS that price still holds beyond: the one nearest price is the
            # breakout level (INTC gapping over its August spike high 26.5 also clears the September minor highs)
            best = None
            for s in cand:
                brk = next((j for j in range(s.k + 1, k + 1) if (S.c[j] > s.p if kind == "H" else S.c[j] < s.p)), None)
                if brk is None or k - brk > BROKEN_BARS or not ((kind == "H" and c > s.p) or (kind == "L" and c < s.p)):
                    continue
                if best is None or (s.p > best[0].p if kind == "H" else s.p < best[0].p):
                    best = (s, brk)
            if best:
                out["broken-high" if kind == "H" else "broken-low"] = best
            continue
        for s in sorted(cand, key=lambda s: -s.k):          # the latest swing that has been broken
            brk = next((j for j in range(s.k + 1, k + 1) if (S.c[j] > s.p if kind == "H" else S.c[j] < s.p)), None)
            if brk is None:
                continue
            if k - brk <= BROKEN_BARS and ((kind == "H" and c > s.p) or (kind == "L" and c < s.p)):
                out["broken-high" if kind == "H" else "broken-low"] = (s, brk)
            break
    return out


def _last_swings(S: C.Series, sw: list, k: int) -> dict:
    """The latest swing high above the close not exceeded since ('last-high') and the latest swing low below it not
    undercut since ('last-low'): the first lines a trader draws (the lower high price just failed at, the stop under the
    bounce). Order LAST_F+ (or the full width today allows), a move of LAST_REACT ATR away from it."""
    out = {}
    c = S.c[k]
    for kind in ("H", "L"):
        for s in sorted((s for s in sw if s.kind == kind), key=lambda s: -s.k):
            if not (s.frac >= LAST_F or (s.k + s.frac >= k and s.frac >= TOUCH_F)) or s.react < LAST_REACT:
                continue
            if kind == "H" and s.p > c and all(S.h[i] <= s.p for i in range(s.k + 1, k + 1)):
                out["last-high"] = s
                break
            if kind == "L" and s.p < c and all(S.l[i] >= s.p for i in range(s.k + 1, k + 1)):
                out["last-low"] = s
                break
    return out


def extremes(S: C.Series, k: int, start: int = 0) -> dict:
    """{'52w-high': bar, '52w-low': bar, 'ath': bar} (ath = the highest high of all bars read)."""
    lo_k = max(start, k - YEAR + 1)
    rng = range(lo_k, k + 1)
    return {"52w-high": max(rng, key=lambda j: S.h[j]), "52w-low": min(rng, key=lambda j: S.l[j]),
            "ath": max(range(start, k + 1), key=lambda j: S.h[j])}


def hve(S: C.Series, k: int, start: int = 0) -> Optional[int]:
    """The heaviest-volume bar of the last HVE_BARS (the listing's first HVE_SKIP bars excluded: IPO churn), when it
    traded HVE_MULT x its prior average (today and yesterday excluded). Its CLOSE is the 'HVE close' a trader labels on
    a hand-drawn chart. None when there is no such bar."""
    j0 = max(start, k - HVE_BARS + 1)
    if start == 0 and S.n < C.N_BARS:
        j0 = max(j0, HVE_SKIP)
    if k - 1 < j0:
        return None
    # fix round 12/07: the heaviest QUALIFYING bar whose close sits within HVE_DIST of today's close, not the 3-year
    # maximum (MRVL's Sep 2025 62.87 was too far to draw and hid the Mar 6 HVC 89.57 a trader labels). Yesterday counts.
    c = S.c[k]
    best = None
    for i in range(max(j0, k - HVE_WIN), k):
        if abs(S.c[i] - c) > HVE_DIST * c:
            continue
        if best is None or HVE_PICK == "latest" or S.v[i] > S.v[best]:
            if (C.vol_mult(S, i) or 0.0) >= HVE_MULT:
                best = i
    return best


def gap_day(S: C.Series, k: int, start: int = 0) -> dict:
    """The latest big gap (>= GAP_ATR prior ATR on >= GAP_VOL volume) of the last GAPDAY_BARS whose gap-day extreme
    still holds: a gap up's LOW with no close under it since ('gap-low', TER's 10/29 earnings gap low 162.2), a gap
    down's HIGH with no close over it ('gap-high'). {tag: bar}."""
    out = {}
    for j in range(k - 1, max(start + 1, k - GAPDAY_BARS) - 1, -1):
        a = C.atr_prior(S, j) or 1e-9
        vm = C.vol_mult(S, j) or 0.0
        need = GAPDAY_ATR_HV if vm >= GAPDAY_VOL_HV else GAPDAY_ATR
        up = S.l[j] > S.h[j - 1] and S.l[j] - S.h[j - 1] >= need * a
        dn = S.h[j] < S.l[j - 1] and S.l[j - 1] - S.h[j] >= need * a
        if not (up or dn) or vm < GAP_VOL:
            continue
        tag = "gap-low" if up else "gap-high"
        if tag in out:
            continue
        p = S.l[j] if up else S.h[j]
        slack = GAPDAY_SLACK * (S.atr[k] or 0.0)
        if all((S.c[i] >= p - slack) if up else (S.c[i] <= p + slack) for i in range(j + 1, k + 1)):
            out[tag] = j
        if len(out) == 2:
            break
    return out


def steps(S: C.Series, k: int, start: int = 0) -> list:
    """The tight ranges ('steps') of the last STEP_BARS bars, newest first: [(i, j, top, floor)]. A step is STEP_MIN+
    bars whose candle BODIES fit in STEP_ATR x the ATR (a wick may stick out: the shakeout under VIK's second base);
    its top is the median of its 3 highest highs and its floor the median of its 3 lowest lows (one spike does not move
    the line: AXTI's flat top 5.38 under the 5.67 wick). These are the lines a trader draws on a base-on-base chart:
    the current step's top and floor, and the top of the step price broke out of."""
    out = []
    lo_bound = max(start + 1, k - STEP_BARS)
    bt = [max(S.o[x], S.c[x]) for x in range(S.n)]
    bb = [min(S.o[x], S.c[x]) for x in range(S.n)]
    j = k
    while j - STEP_MIN + 1 >= lo_bound and len(out) < 3:
        a = S.atr[j] or 1e-9
        i, hi, lo = j, bt[j], bb[j]
        while i - 1 >= lo_bound:
            h2, l2 = max(hi, bt[i - 1]), min(lo, bb[i - 1])
            if h2 - l2 > STEP_ATR * a:
                break
            hi, lo, i = h2, l2, i - 1
        if j - i + 1 >= STEP_MIN:
            # (fix round 12/07, D4 measured and REJECTED: reading the line off bars before today moved AXTI's 5.35 flat
            # top, CRWV's 95.72 and FIGS's 14.3 off the traders' lines, train -3. A step's extreme on today's bar stays.)
            jj = j
            hs = sorted(S.h[i:jj + 1], reverse=True)[:3]
            ls = sorted(S.l[i:jj + 1])[:3]
            out.append((i, j, hs[len(hs) // 2], ls[len(ls) // 2]))
            j = i - 1
        else:
            j -= 1
    return out


# ---------------------------------------------------------------------------------------------------- volume profile

class Profile:
    """Volume at price over the last PROFILE_BARS bars: each bar's volume spread evenly over its high-low range, in
    log-price bins one tolerance wide."""

    def __init__(self, S: C.Series, k: int, start: int, tol_pct: float):
        import math
        j0 = max(start, k - PROFILE_BARS + 1)
        lo = min(S.l[j0:k + 1])
        hi = max(S.h[j0:k + 1])
        self.ok = lo > 0 and hi > lo
        self.lo_p, self.hi_p = lo, hi
        if not self.ok:
            return
        self.log = math.log
        self.l0 = math.log(lo)
        self.step = math.log(1 + tol_pct)
        n = int((math.log(hi) - self.l0) / self.step) + 1
        self.bins = [0.0] * n
        for j in range(j0, k + 1):
            v = S.v[j]
            if v <= 0 or S.l[j] <= 0:
                continue
            b0, b1 = self._bin(S.l[j]), self._bin(S.h[j])
            share = v / (b1 - b0 + 1)
            for b in range(b0, b1 + 1):
                self.bins[b] += share
        nz = [x for x in self.bins if x > 0]
        self.mean = sum(nz) / len(nz) if nz else 0.0

    def _bin(self, p: float) -> int:
        return max(0, min(len(self.bins) - 1, int((self.log(p) - self.l0) / self.step)))

    def ratio(self, lo: float, hi: float) -> float:
        """Mean volume of the bins lo..hi over the profile's mean (0 when outside the profile)."""
        if not self.ok or not self.mean or hi < self.lo_p or lo > self.hi_p:
            return 0.0
        b0, b1 = self._bin(lo), self._bin(hi)
        xs = self.bins[b0:b1 + 1]
        return (sum(xs) / len(xs)) / self.mean if xs else 0.0


# ------------------------------------------------------------------------------------------------------- candidates

def _medoid(ps: list) -> float:
    """The member price with the least total distance to the others (a real swing price)."""
    # in one dimension the member minimising the summed distance is the lower median (a tie takes the lower price);
    # O(n log n), where the pairwise sum was O(n^2) on a penny stock's hundred-touch cluster (QBTS 1.2 s)
    xs = sorted(ps)
    return xs[(len(xs) - 1) // 2]


def _w(t: Swing, k: int) -> float:
    age = k - t.k
    w = W_RECENT if age <= YEAR else W_2Y if age <= 2 * YEAR else W_OLD
    return w * (GAP_TOUCH_W if t.kind not in PIV else 1.0)


def _score(lv: Level, k: int) -> float:
    tags = lv.tags
    tests = lv.tests
    n_eff = sum(_w(t, k) for t in tests)
    reacts = sorted((min(t.react, REACT_CAP) for t in tests if t.kind in PIV), reverse=True)
    last = max(t.k for t in tests)
    s = (min(n_eff, TEST_CAP)
         + REACT_W * (reacts[0] if reacts else 0.0) + REACT_SUM_W * min(sum(reacts[1:]), REACT_SUM_CAP)
         + (FLIP_BONUS if lv.flip else 0.0)
         + (HEAVY_BONUS if any(t.vm >= HEAVY_VOL for t in tests) else 0.0)
         + (HVN_BONUS if lv.hvn >= HVN_RATIO else 0.0)
         + (STRUCT_BONUS if any(t.startswith("structure") for t in tags)
            else BROKEN_BONUS if any(t.startswith("broken") for t in tags) else 0.0)
         + (EXT_BONUS if any(t.startswith(("52w", "ath")) for t in tags) else 0.0)
         + _vp_bonus(lv)
         + (BIG_BONUS if "big" in tags else 0.0)
         - CROSS_PEN * max(0, lv.crosses - 1)
         - AGE_PEN * (k - last) / AGE_DIV
         + (RECENT_REACT_BONUS if any(t.kind in PIV and t.react >= SEED_REACT and k - t.k <= RECENT_REACT_BARS
                                      for t in tests) else 0.0))
    return s


def _vp_bonus(lv: "Level") -> float:
    """r19 B3: a volume shelf's strength (the POC over a node); a joined level only when VP_HOST_BONUS."""
    host = any(t.kind != "P" for t in lv.tests)
    table = (VP_HOST_BONUS or {}) if host else VP_BONUS
    return max((table.get(t, 0.0) for t in lv.tags), default=0.0)


def add_shelves(S: C.Series, k: int, start: int, out: list, env: "Env", prof: "Profile") -> None:
    """r19 B3 item 14: join each volume shelf to the level at its price, else add it as its own candidate (in place)."""
    a = env.a or 1e-9
    for sh in VP.shelves(S, k, start):
        tag, p = "vp-" + sh["kind"], sh["price"]
        reach = max(env.tol_pct * p, VP_MERGE_ATR * a)

        def dist(lv):
            lo, hi = lv.band if lv.band else (lv.lo, lv.hi)
            return 0.0 if lo <= p <= hi else min(abs(p - lo), abs(p - hi))

        near = [lv for lv in out if dist(lv) <= reach]
        if near:
            host = max(near, key=lambda lv: (lv.score, -dist(lv)))   # the strongest level there (the one drawn),
                                                                         # never a weaker one the bonus would promote
            if not any(t.startswith("vp-") for t in host.tags):
                host.tags = host.tags + [tag]
                _rescore(host, k)
            continue
        # a lone shelf is drawn on a real price (the chart's lines sit on a high or a low, never a row's middle): the
        # high or low of the last year inside the row nearest its middle, from the latest session that made it
        j0 = max(start, k - VP.SHELF_BARS + 1)
        real = [(abs(x - p), -j, j, x) for j in range(j0, k + 1) for x in (S.h[j], S.l[j]) if sh["lo"] <= x <= sh["hi"]]
        if not real:
            continue
        _, _, j, p = min(real)
        sw = Swing(j, p, "P", 0.0, 0.0, 0, fresh=k - j < SIDE, vm=0.0)
        lv = Level(price=p, lo=p, hi=p, tests=[sw], ep0={sw.key: j}, tags=[tag])
        lv.band = (p, p)
        tol = env.tol_pct * p
        lv.crosses = len(_cross_bars(S, p, CROSS_FRAC * tol, j, k))
        lv.hvn = prof.ratio(p - tol / 2, p + tol / 2)
        lv.chop = _chop(S, lv, env)
        _rescore(lv, k)
        out.append(lv)


def touch_facts(x: "Level", k: int) -> dict:
    """r19 B2 item 9: the level's history as numbers: touches (episodes), reactions (pivot turns among them), the last
    touch and how many sessions ago it was."""
    tests = sorted(x.tests, key=lambda t: t.k)
    last = tests[-1].k if tests else None
    return {"touches": len(tests), "reactions": sum(1 for t in tests if t.kind in PIV),
            "last_k": last, "last_ago": (k - last) if last is not None else None}


def _ago(n: Optional[int]) -> str:
    if n is None:
        return ""
    return "today" if n == 0 else "1 session ago" if n == 1 else "%d sessions ago" % n


def _band_of(prices: list, center: float, a_here: float) -> tuple:
    """Line or zone from the touch prices: a line at the centre when they sit within ZONE_MIN_ATR, else the outer touch
    prices on each side (one outlier trimmed from 5+), no wider than ZONE_MAX_ATR around the centre."""
    ps = sorted(prices)
    if len(ps) >= 5:
        ps = ps[1:-1]
    half = ZONE_MAX_ATR * a_here / 2
    ps = [p for p in ps if abs(p - center) <= half] or [center]
    lo, hi = min(ps + [center]), max(ps + [center])
    if hi - lo <= ZONE_MIN_ATR * a_here:
        return center, center
    return lo, hi


def candidates(S: C.Series, k: Optional[int] = None, prev: Optional[list] = None):
    """Every qualifying level with its strength (rules 1-5). Returns (levels, env)."""
    k = S.n - 1 if k is None else k
    start = split_start(S, k)
    a = S.atr[k]
    tp = tolerance_pct(S, k, start)
    w0 = max(start, k - C.WINDOW + 1)
    env = Env(k=k, start=start, a=a, tol_pct=tp, w0=w0, wlo=min(S.l[w0:k + 1]), whi=max(S.h[w0:k + 1]))
    sw = pivots(S, k, start)
    pool = sw + gap_edges(S, k, start)
    pool.sort(key=lambda s: s.p)
    prices = [s.p for s in pool]
    prof = Profile(S, k, start, tp)

    tagged, broke = {}, {}
    seeds = [s for s in sw if s.frac >= SEED_F and s.react >= SEED_REACT]
    special = dict(_structure(S, sw, k))
    special.update(_last_swings(S, sw, k))
    for t, (s, brk) in _broken(S, sw, k).items():
        special[t] = s
        broke[s.key] = brk
    for t, j in extremes(S, k, start).items():
        if t == "52w-low" and not USE_52L:
            continue                    # the 52-week low as such is almost never drawn
        if j >= k - 1:
            continue                    # price is AT the extreme (today or yesterday): nothing beyond it to draw
        kind = "L" if t == "52w-low" else "H"
        env.ext[t] = S.h[j] if kind == "H" else S.l[j]
        s = next((s for s in sw if s.k == j and s.kind == kind), None)
        if s is None:
            s = Swing(j, S.h[j] if kind == "H" else S.l[j], kind, _react(S, j, kind, k), _approach(S, j, kind, start),
                      _order(S.h if kind == "H" else S.l, j, start, k, kind == "H"), fresh=k - j < SIDE,
                      vm=C.vol_mult(S, j) or 0.0)
            pool.append(s)
            pool.sort(key=lambda s: s.p)
            prices = [x.p for x in pool]
        special[t] = s
    if USE_STEPS:
        st = steps(S, k, start)
        c = S.c[k]
        for n_, (i, j, top, floor) in enumerate(st[:STEP_SHELVES]):
            for tag, p, kind, x in (("step-top", top, "H", S.h), ("step-low", floor, "L", S.l)):
                if n_ == 1 and not ((tag == "step-top" and c > top) or (tag == "step-low" and c < floor)):
                    continue            # an older step counts for the edge price broke through (the breakout shelf)
                if n_ == 0 and j < k - STEP_AGE:
                    continue
                jj = min(range(i, j + 1), key=lambda q: abs(x[q] - p))
                tg = tag if n_ == 0 else tag.replace("step", "shelf")
                env.ext[tg] = p
                special[tg] = Swing(jj, p, kind, _react(S, jj, kind, k), _approach(S, jj, kind, start),
                                    _order(x, jj, start, k, kind == "H"), fresh=k - jj < SIDE,
                                    vm=C.vol_mult(S, jj) or 0.0)
    hj = hve(S, k, start) if USE_HVE else None
    if hj is not None:
        env.ext["hve"] = S.c[hj]
        special["hve"] = Swing(hj, S.c[hj], "V", 0.0, 0.0, 0, fresh=k - hj < SIDE, vm=C.vol_mult(S, hj) or 0.0)
    for t, j in (gap_day(S, k, start) if USE_GAPDAY else {}).items():
        p = S.l[j] if t == "gap-low" else S.h[j]
        env.ext[t] = p
        special[t] = Swing(j, p, "D", 0.0, 0.0, 0, fresh=k - j < SIDE, vm=C.vol_mult(S, j) or 0.0)
    for t, s in special.items():
        tagged.setdefault(s.key, []).append(t)
        if s not in seeds:
            seeds.append(s)

    import bisect
    out, seen = [], set()
    for s in seeds:
        tol = tp * s.p
        i0, i1 = bisect.bisect_left(prices, s.p - tol), bisect.bisect_right(prices, s.p + tol)
        mem = pool[i0:i1]
        hl = [t.p for t in mem if t.kind in PIV] or [s.p]
        center = _medoid(hl)
        tol = tp * center
        i0, i1 = bisect.bisect_left(prices, center - tol), bisect.bisect_right(prices, center + tol)
        mem = pool[i0:i1]
        if s not in mem:
            mem = mem + [s]
        tests, ep0 = _episodes(mem)
        # life: drop history older than MAX_CROSSES decisive closes through the level
        ct = CROSS_FRAC * tol
        cb = _cross_bars(S, center, ct, min(t.k for t in tests), k)
        tests = sorted(tests, key=lambda t: -t.k)
        keep = tests[:1]
        for t in tests[1:]:
            if sum(1 for j in cb if j > t.k) > MAX_CROSSES:
                break
            keep.append(t)
        tests = keep
        tags = list(tagged.get(s.key, []))
        if s.key not in {t.key for t in tests} and not tags:
            continue                    # its own history was cut away: another seed owns the level
        sig = frozenset(t.key for t in tests)
        if sig in seen and not tags:
            continue
        seen.add(sig)
        if s.big:
            tags.append("big")
        if sum(1 for t in tests if t.kind in PIV) < 2 and len(tests) < 2 and not tags:
            continue
        if len(tests) < 2 and not tags:
            continue
        hl_tests = [t for t in tests if t.kind in PIV] or tests
        center = _medoid([t.p for t in hl_tests])
        ext = [env.ext[t] for t in tags if t in env.ext]
        if ext:
            center = ext[0]             # the all-time / 52-week extreme is drawn AT its price, never beside it
        a_here = center * atr_pct(S, k, start)        # the current ATR, scaled to this price
        lo, hi = _band_of([t.p for t in hl_tests], center, a_here)
        if ext:
            lo, hi = _clip_ext(lo, hi, tags, env)
        kinds = {t.kind for t in hl_tests}
        lv = Level(price=center, lo=lo, hi=hi, tests=tests, ep0={t.key: ep0.get(t.key, t.k) for t in tests},
                   flip=kinds >= {"H", "L"}, tags=tags, broke=broke.get(s.key))
        lv.band = (lo, hi)
        lv.crosses = sum(1 for j in cb if j >= min(t.k for t in tests))
        lv.hvn = prof.ratio(lo - tol / 2, hi + tol / 2)
        m = C.prev_near(prev, lv.price, STICKY_TOL * a) if prev else None
        lv.sticky = m is not None
        _rescore(lv, k)
        out.append(lv)
    out = _consolidate(out, S, env)
    for lv in out:
        lv.chop = _chop(S, lv, env)
        # volume at the price is a fact about the band DRAWN, not about the seed that hosted it: _consolidate may widen
        # or re-centre the host's band, so the profile ratio is read again here (before 12/08 it stayed the host seed's,
        # and yesterday's sticky bonus, by changing which seed hosted, moved the score by more than the bonus)
        tol = tp * lv.price
        hvn = prof.ratio(lv.band[0] - tol / 2, lv.band[1] + tol / 2)
        if hvn != lv.hvn:
            lv.hvn = hvn
            _rescore(lv, k)
    if USE_STEPS and OLD_STEPS:
        # fix round 12/07 (D5): an OLDER base's top (floor) price has since cleared marks the level at that price as a
        # prior base, for the far slot only (KTOS's late-June base top 46.5, under a two-step staircase)
        c = S.c[k]
        for (i, j, top, floor) in st[STEP_SHELVES:STEP_SHELVES + OLD_STEPS]:
            for tag, p in (("base-top", top), ("base-low", floor)):
                if (tag == "base-top") != (c > p):
                    continue
                tol = 2 * tp * p
                hit = [lv for lv in out if abs(lv.price - p) <= tol]
                if hit:
                    lv = min(hit, key=lambda x: abs(x.price - p))
                    if tag not in lv.tags:
                        lv.tags = lv.tags + [tag]
    if USE_VP:
        add_shelves(S, k, start, out, env, prof)
    return out, env


def _clip_ext(lo: float, hi: float, tags: list, env: Env) -> tuple:
    """An extreme is the zone's outer edge: nothing of a 52-week / all-time HIGH zone sits above the high (CRWV's
    138.25 zone does not climb to 2025's 144), nothing of a LOW zone below the low."""
    for t in ("ath", "52w-high"):
        if t in tags and t in env.ext:
            hi = min(hi, env.ext[t])
            break
    if "52w-low" in tags and "52w-low" in env.ext:
        lo = max(lo, env.ext["52w-low"])
    return min(lo, hi), hi


def _rescore(lv: Level, k: int) -> None:
    lv.score = _score(lv, k) + (STICKY_BONUS if lv.sticky else 0.0)


def _chop(S: C.Series, lv: Level, env: Env) -> int:
    """Closes through the level (beyond half a tolerance past its edges) over the last CHOP_BARS bars."""
    lo, hi = lv.band
    ct = CROSS_FRAC * env.tol_pct * lv.price
    side, n = 0, 0
    for j in range(max(env.start, env.k - CHOP_BARS + 1), env.k + 1):
        c = S.c[j]
        s = 1 if c > hi + ct else -1 if c < lo - ct else 0
        if s and side and s != side:
            n += 1
        if s:
            side = s
    return n


def _consolidate(cands: list, S: C.Series, env: Env) -> list:
    """One candidate per price: seeds a tolerance apart describe the same level (PLTR 182.44 / 184.45 / 187.28 are
    one Aug-Oct supply). The strongest keeps the slot and inherits the others' tags (an ATH, structure or broken tag
    is a fact about the price, not about the seed that found it)."""
    k = env.k
    out = []
    for lv in sorted(cands, key=lambda x: -x.score):
        tol = env.tol_pct * lv.price
        c = S.c[k]
        host = next((u for u in out
                     if (abs(u.price - lv.price) <= tol and (u.price > c) == (lv.price > c))
                     or (u.band[0] <= lv.price <= u.band[1] and lv.band[0] <= u.price <= lv.band[1])), None)
        if host is None:
            out.append(lv)
            continue
        new = [t for t in lv.tags if t not in host.tags]
        if len(host.tests) < 3 and abs(lv.price - host.price) <= tol:
            # a thin level (an anchor found by one or two swings) takes the history of the cluster at its price:
            # NVDA's 11/23 rebound high 171.50 IS the Jan-Mar floor 168.41-171.03, now resistance
            lo, hi = min(host.band[0], lv.band[0]), max(host.band[1], lv.band[1])
            a_here = host.price * atr_pct(S, k, env.start)
            if hi - lo <= min(ZONE_MAX_ATR * a_here, MERGE_MAX_PCT * host.price):
                keys = {t.key for t in host.tests}
                host.tests = sorted(host.tests + [t for t in lv.tests if t.key not in keys], key=lambda t: t.k)
                host.ep0 = {**lv.ep0, **host.ep0}
                host.lo, host.hi, host.band = lo, hi, (lo, hi)
                host.flip = {t.kind for t in host.tests if t.kind in PIV} >= {"H", "L"}
                _rescore(host, k)
        if new:
            host.tags = host.tags + new
            if lv.broke is not None and host.broke is None:
                host.broke = lv.broke
            ext = [env.ext[t] for t in host.tags if t in env.ext]
            if ext:                     # re-centre the host on the extreme it inherited
                e = ext[0]
                a_here = e * atr_pct(S, k, env.start)
                hl = [t.p for t in host.tests if t.kind in PIV] or [e]
                lo, hi = _clip_ext(*_band_of(hl, e, a_here), host.tags, env)
                host.price, host.lo, host.hi, host.band = e, lo, hi, (lo, hi)
            _rescore(host, k)
    return out


# --------------------------------------------------------------------------------------------------------- selection

def _side(x: Level, S: C.Series, k: int) -> str:
    lo, hi = x.band
    c = S.c[k]
    if c > hi:
        return "S"
    if c < lo:
        return "R"
    if "broken-low" in x.tags:
        return "R"
    if "broken-high" in x.tags:
        return "S"
    n = min(PRIOR_CLOSES, k)
    prior = sum(S.c[k - n:k]) / max(1, n)
    return "S" if prior >= x.price else "R"


def _sep(env: Env) -> float:
    return max(SEP_ATR * env.a, SEP_RANGE * (env.whi - env.wlo))


def _clash(x: Level, y: Level, sep: float, a: float = 0.0) -> bool:
    """Two levels on one side need SEP centre to centre and BAND_GAP x SEP of clear chart between zones. A support
    and a resistance either side of price only need OPP_GAP_ATR of clear chart (TSLA 404-410 under 414-420: the
    pair a trader draws around the price)."""
    (xl, xh), (yl, yh) = x.band, y.band
    gap = max(yl - xh, xl - yh)
    if x.role and y.role and x.role != y.role:
        return gap < OPP_GAP_ATR * a
    return abs(x.price - y.price) < sep or gap < BAND_GAP * sep


def _in_view(x: Level, env: Env) -> bool:
    """The level's price sits inside the window's price range (VIEW_SLACK either way); a zone may hang over the edge
    (PLUG's 52-week-low zone 0.808-0.848 around the 0.834 low)."""
    return env.wlo * (1 - VIEW_SLACK) <= x.price <= env.whi * (1 + VIEW_SLACK)


def _beyond_ok(x: Level, env: Env, close: float) -> bool:
    """One level past the window's top (bottom) when price is near that edge: overhead supply / the floor under it."""
    if not ("ath" in x.tags or "big" in x.tags or x.score >= MIN_SCORE + 2):
        return False
    if x.price > env.whi:
        return (env.whi - close) / close <= EDGE_NEAR and x.price <= close * (1 + BEYOND_MAX)
    if x.price < env.wlo:
        return (close - env.wlo) / close <= EDGE_NEAR and x.price >= close * (1 - BEYOND_MAX)
    return False


def _anchor_rank(x: Level, close: float) -> Optional[int]:
    """The pro's checklist order, None for a level that is not on it: the last swing low / high and the structure
    (base floor / top) within ANCHOR_DIST, the just-broken pivot, then the ATH / 52-week extremes within EXT_DIST."""
    d = abs(x.price - close) / close
    ranks = [i for i, t in enumerate(ANCHOR_TAGS) if t in x.tags]
    if ranks and d <= ANCHOR_DIST:
        return min(ranks)
    if d <= EXT_DIST and any(t in x.tags for t in ("ath", "52w-high", "52w-low")):
        return len(ANCHOR_TAGS)
    if d <= GAPDAY_DIST and any(t in x.tags for t in ("gap-low", "gap-high")):
        return len(ANCHOR_TAGS) + 1
    if d <= HVE_DIST and "hve" in x.tags:
        return len(ANCHOR_TAGS) + 2
    if d <= STEP_DIST and any(t in x.tags for t in ("step-top", "step-low", "shelf-top", "shelf-low")):
        return len(ANCHOR_TAGS) + 3
    return None


def _draw(x: Level, close: float, k: int) -> float:
    """How likely a trader draws this level (a logistic fit on hand-drawn reference levels, rounded by hand): near price,
    tested lately, overhead, the heaviest-volume close, the last swing high. A 52-week low alone is almost never drawn."""
    d = abs(x.price - close) / close
    last = max(t.k for t in x.tests)
    age = k - last
    tags = x.tags
    v = (DW_B - DW_D * d - DW_D10 * min(d, 0.10) - DW_AGE * math.log1p(age / 21.0)
         + DW_SCORE * x.score / 10.0 + DW_N * min(len(x.tests), 8) / 8.0
         + (DW_R if x.role == "R" else 0.0) + (DW_CHOP if x.chop >= 1 else 0.0)
         + (DW_HVE if "hve" in tags else 0.0) + (DW_LASTH if "last-high" in tags else 0.0)
         + (DW_ATH if "ath" in tags else 0.0) + (DW_BIG if "big" in tags else 0.0)
         + (DW_GAP if ("gap-low" in tags or "gap-high" in tags) else 0.0)
         + (DW_STEP if any(t in tags for t in ("step-top", "step-low", "shelf-top", "shelf-low")) else 0.0)
         - (DW_52L if "52w-low" in tags and len(tags) == 1 else 0.0))
    return v


def select(cands: list, S: C.Series, env: Env, cap: Optional[int] = None, relax: Optional[dict] = None) -> list:
    """Rule 6: what is shown. Returns the drawn levels, nearest first per side.

    1. ANCHORS: the latest swing low / high, the base floor / top (structure), the just-broken pivot, the ATH or
       52-week extreme near price. A trader draws these first; they never lose a slot to a level far away.
    2. The NEAR_N nearest levels per side (not congestion midlines: CHOP_MAX+ closes through in CHOP_BARS bars).
    3. The ATH anywhere in view (overhead supply on a stock far below its high).
    4. The rest by strength, discounted by distance; at most FAR_MAX a side farther than FAR_DIST.
    5. At most one level beyond the window per side.
    Then shelves of one structure on one side are joined into one zone (_merge).

    `relax` (v6.13 sensitivity, SENS_RELAX): the soft gates loosened for the level 4-5 run (the trim, the per-side
    and far counts, the score floors, the distance cap); None is the default read, unchanged."""
    k = env.k
    close = S.c[k]
    cap = cap or C.BUDGET["desktop"]["sr"]
    r = relax or {}
    min_score, min_near = r.get("min_score", MIN_SCORE), r.get("min_near", MIN_NEAR)
    max_dist, max_side = r.get("max_dist", MAX_DIST), r.get("max_per_side", MAX_PER_SIDE)
    far_max, near_n, far_pick = r.get("far_max", FAR_MAX), r.get("near_n", NEAR_N), r.get("far_pick", FAR_PICK)
    near_dist, strength_dist = r.get("near_dist", NEAR_DIST), r.get("strength_dist", STRENGTH_DIST)
    trim, side_trim = r.get("trim", TRIM), r.get("side_trim", SIDE_TRIM)
    sep = _sep(env)
    a = env.a
    pool = []
    beyond = {"R": [], "S": []}
    for lv in cands:
        lv.role = _side(lv, S, k)
        if lv.score < min_near and not any(t in lv.tags for t in ("ath", "52w-high", "hve", "gap-low", "gap-high",
                                                                   "step-top", "step-low", "shelf-top", "shelf-low")):
            continue
        if abs(lv.price - close) / close > max_dist and "ath" not in lv.tags:
            continue                    # nobody draws a support 70% under price (IREN's 9.77 from a year before the run)
        if _in_view(lv, env):
            pool.append(lv)
        elif _beyond_ok(lv, env, close):
            lv.beyond = True
            beyond["R" if lv.price > close else "S"].append(lv)
    kept = []

    def dist(x):
        return abs(x.price - close) / close

    def free(lv):
        return not any(_clash(lv, u, sep, a) for u in kept)

    def room(lv):
        mine = [u for u in kept if u.role == lv.role]
        if len(kept) >= cap or len(mine) >= max_side:
            return False
        if dist(lv) > FAR_DIST and sum(1 for u in mine if dist(u) > FAR_DIST) >= far_max:
            return False
        return True

    def take(lv, why=""):
        if lv not in kept and room(lv) and free(lv):
            lv.why = why
            kept.append(lv)
            _merge(kept, S, env)        # shelves of one structure join at once, so they spend one slot
            return True
        return False

    ap = atr_pct(S, k, env.start)

    def fold(lv):
        """An anchor that clashes with ONE drawn level on its side joins it when the zone stays MERGE_MAX_ATR wide
        (SPY's ATH 781.62 and the 774-779 shelf under it are one 'R 775-782' supply zone)."""
        hit = [u for u in kept if _clash(lv, u, sep, a)]
        if len(hit) != 1 or hit[0].role != lv.role:
            return False
        u = hit[0]
        lo, hi = min(u.band[0], lv.band[0]), max(u.band[1], lv.band[1])
        if hi - lo > min(MERGE_MAX_ATR * ap, max(MERGE_MAX_PCT, ap)) * (lo + hi) / 2:
            return False
        _join(u, lv)
        return True

    # 1. anchors, in checklist order (nearest first within a rank)
    anchors = [(r, dist(x), x) for x in pool for r in [_anchor_rank(x, close)] if r is not None]
    for _, _, x in sorted(anchors, key=lambda t: (t[0], t[1])):
        if not take(x, "anchor") and x not in kept:
            fold(x)
    # a tight base (its floor and top anchors within BASE_ATR): nothing is drawn in the middle of it
    lows = [x for x in kept if x.role == "S" and any(t in x.tags for t in ("last-low", "structure-low"))]
    highs = [x for x in kept if x.role == "R" and any(t in x.tags for t in ("last-high", "structure-high"))]
    base = None
    if lows and highs:
        b_lo, b_hi = max(x.band[1] for x in lows), min(x.band[0] for x in highs)
        if b_hi - b_lo <= BASE_ATR * a and b_hi - b_lo <= BASE_MAX_PCT * close:
            base = (b_lo, b_hi)
    if base:
        pool = [x for x in pool if x in kept or not (base[0] < x.price < base[1])]
    # 2. the near_n nearest per side; the very nearest may be a little weaker (min_near)
    for side in ("S", "R"):
        mine = sorted((x for x in pool if x.role == side and x.chop < CHOP_MAX), key=dist)
        got = 0
        for x in mine:
            if got >= near_n:
                break
            if x in kept:
                got += 1
                continue
            if dist(x) > near_dist:
                break
            if got and x.score < min_score:
                continue
            # a much stronger clashing neighbour takes the slot
            rivals = [y for y in mine if y is not x and y not in kept and _clash(x, y, sep, a)
                      and y.score >= NEAR_LOSES * x.score and y.score >= min_score and free(y)]
            if (rivals and take(max(rivals, key=lambda y: y.score), "near")) or take(x, "near"):
                got += 1
    # 3. the all-time high anywhere in view (else the 52-week high: CRWV's 138.25 when the ATH is off the chart)
    top = [x for x in pool if "ath" in x.tags] or [x for x in pool if "52w-high" in x.tags]
    for x in top:
        if dist(x) <= TOP_DIST:
            take(x, "top")
    # 4. the rest by strength, discounted by distance
    for lv in sorted(pool, key=lambda x: -(x.score - DIST_PEN * max(0.0, dist(x) - DIST_FREE))):
        if len(kept) >= cap:
            break
        if lv.score < min_score or lv.chop >= CHOP_MAX or dist(lv) > strength_dist:
            continue
        take(lv, "strength")
    for side in ("S", "R"):
        got = 0
        for lv in sorted((x for x in pool if x.role == side and dist(x) > strength_dist), key=lambda x: -_far_key(x, k)):
            if got >= far_pick or len(kept) >= cap:
                break
            if lv.score < min_score or lv.chop >= CHOP_MAX:
                continue
            if take(lv, "far"):
                got += 1
    # 5. at most one level beyond the window per side
    for side in ("R", "S"):
        for lv in sorted(beyond[side], key=lambda x: -x.score):
            if take(lv, "beyond"):
                break
    if trim and len(kept) > trim:
        # over the trim the least drawable go, but the strongest historical level (the multi-year shelf: XLE's 47.26
        # breakout, eight months back) keeps its place; at most side_trim a side (fix round 12/07)
        far = [x for x in kept if dist(x) > strength_dist and x.score >= FAR_KEEP]
        keep = [max(far, key=lambda x: x.score)] if far else []
        rest = sorted((x for x in kept if x not in keep), key=lambda x: -_draw(x, close, k))
        out = list(keep)
        for x in rest:
            if len(out) >= trim:
                break
            if sum(1 for u in out if u.role == x.role) < side_trim[x.role]:
                out.append(x)
        kept = out
    elif side_trim:
        kept = _side_trim(kept, close, k, side_trim)
    kept.sort(key=lambda x: abs(x.price - close))
    return kept


def _far_key(x: Level, k: int) -> float:
    """Fix round 12/07 (D5): the one far slot a side goes to the prior base top / breakout shelf / role-reversal level
    a trader draws (KTOS 46.5, MRVL 102.64), not an old floor or volume spike (KTOS 34.06, NVTS 7.71)."""
    shelf = x.flip or any(t in x.tags for t in ("shelf-top", "shelf-low", "broken-high", "broken-low", "base-top",
                                                 "base-low"))
    age = (k - max(t.k for t in x.tests)) / YEAR
    base = any(t in x.tags for t in ("base-top", "base-low", "shelf-top", "shelf-low"))
    return x.score + (FAR_SHELF if shelf else 0.0) + (FAR_BASE if base else 0.0) - FAR_AGE * age


def _side_trim(kept: list, close: float, k: int, side_trim: Optional[dict] = None) -> list:
    """Fix round 12/07 (the owner-proxy judge, D6/D7): a trader draws one or two lines a side, not three stacked
    within 25%. At most SIDE_TRIM a side, the most drawable first; the best level a side within SIDE_MIN_DIST always
    stays, so a chart far above its lows still shows the support under it (NVDA's November low)."""
    out = []
    for side in ("S", "R"):
        mine = sorted((x for x in kept if x.role == side), key=lambda x: -_draw(x, close, k))
        out += mine[:(side_trim or SIDE_TRIM)[side]]
    return out


def _join(host: Level, other: Level) -> None:
    """`other` becomes part of `host`: one zone over both, every test, every tag."""
    tests = {t.key: t for t in host.tests + other.tests}
    host.tests = sorted(tests.values(), key=lambda t: t.k)
    host.ep0 = {**other.ep0, **host.ep0}
    host.tags = host.tags + [t for t in other.tags if t not in host.tags]
    lo, hi = min(host.band[0], other.band[0]), max(host.band[1], other.band[1])
    host.lo, host.hi, host.band = lo, hi, (lo, hi)
    host.flip = host.flip or other.flip or {t.kind for t in host.tests if t.kind in PIV} >= {"H", "L"}
    if host.broke is None:
        host.broke = other.broke
    host.merged = True


def _merge(kept: list, S: C.Series, env: Env) -> list:
    """Two drawn shelves on one side whose zones sit within MERGE_GAP_ATR of each other are one floor (XLE 59.55 and
    60.95-61.70: the Sep-Nov shelf): one zone from the outer real touch prices, when it stays MERGE_MAX_ATR wide."""
    k = env.k
    ap = atr_pct(S, k, env.start)
    changed = True
    while changed:
        changed = False
        for side in ("S", "R"):
            mine = sorted((x for x in kept if x.role == side), key=lambda x: x.price)
            for x, y in zip(mine, mine[1:]):
                a_here = (x.price + y.price) / 2 * ap
                gap = y.band[0] - x.band[1]
                lo, hi = min(x.band[0], y.band[0]), max(x.band[1], y.band[1])
                if (gap > MERGE_GAP_ATR * a_here or hi - lo > MERGE_MAX_ATR * a_here
                        or hi - lo > max(MERGE_MAX_PCT, ap) * (lo + hi) / 2):
                    continue
                host, other = (x, y) if x.score >= y.score else (y, x)
                _join(host, other)
                kept.remove(other)
                changed = True
                break
            if changed:
                break
    return kept


def levels(S: C.Series, prev: Optional[list] = None, k: Optional[int] = None, cap: Optional[int] = None):
    """The drawn levels as Level objects plus the chart env: (levels, env). [] under MIN_BARS."""
    k = S.n - 1 if k is None else k
    if k + 1 < MIN_BARS:
        return [], None
    start = split_start(S, k)
    if k - start + 1 < MIN_BARS:
        return [], None
    cands, env = candidates(S, k, prev)
    return select(cands, S, env, cap), env


# ------------------------------------------------------------------------------------------------------------- marks

def _day(d: str, asof: str) -> str:
    """'2026-09-28' -> 'Sep 28' (', 2025' added for another year)."""
    s = "%s %d" % (_MONTHS[int(d[5:7]) - 1], int(d[8:10]))
    return s if d[:4] == asof[:4] else "%s, %s" % (s, d[:4])


def _mon(d: str) -> str:
    return "%s %s" % (_MONTHS[int(d[5:7]) - 1], d[:4])


def _flip_words(x: Level, S: C.Series, k: int) -> Optional[str]:
    """Role reversal by CHRONOLOGY: 'resistance turned support' when a swing-high test is older than the newest
    swing-low test and the close is above the band; mirrored."""
    if not x.flip:
        return None
    hs = [t.k for t in x.tests if t.kind == "H"]
    ls = [t.k for t in x.tests if t.kind == "L"]
    lo, hi = x.band
    c = S.c[k]
    if hs and ls and min(hs) < max(ls) and c > hi:
        return "resistance turned support"
    if hs and ls and min(ls) < max(hs) and c < lo:
        return "support turned resistance"
    return None


def _crossed_words(x: Level, S: C.Series, k: int) -> Optional[str]:
    kinds = {t.kind for t in x.tests if t.kind in PIV}
    lo, hi = x.band
    if kinds == {"H"} and S.c[k] > hi:
        j = k
        while j - 1 >= 0 and S.c[j - 1] > hi:
            j -= 1
        return "old resistance, cleared on %s" % _day(S.t(j), S.t(k))
    if kinds == {"L"} and S.c[k] < lo:
        j = k
        while j - 1 >= 0 and S.c[j - 1] < lo:
            j -= 1
        return "old support, lost on %s" % _day(S.t(j), S.t(k))
    return None


def _ext_words(x: Level, S: C.Series, k: int, start: int) -> Optional[str]:
    if "ath" in x.tags:
        if start == 0 and S.n < C.N_BARS:
            return "the high since listing"
        return "the highest price since %s" % _mon(S.t(start))
    for tag, word in (("52w-high", "high"), ("52w-low", "low")):
        if tag in x.tags:
            if k - start + 1 >= YEAR:
                return "the 52-week %s" % word
            return "the %s since %s" % (word, "listing" if start == 0 else _day(S.t(start), S.t(k)))
    return None


def _hover_text(x: Level, S: C.Series, k: int, start: int) -> str:
    asof = S.t(k)
    tests = sorted(x.tests, key=lambda t: t.k)
    piv = [t for t in tests if t.kind in PIV]
    tf = touch_facts(x, k)
    if len(tests) >= 2:
        r = tf["reactions"]
        head = "Tested %d times since %s%s, last %s" % (
            len(tests), _day(S.t(tests[0].k), asof),
            " (%d reaction%s)" % (r, "" if r == 1 else "s") if r and r != len(tests) else "", _ago(tf["last_ago"]))
    else:
        t = tests[0]
        word = {"H": "Swing high", "L": "Swing low", "G": "Gap edge", "V": "Heaviest-volume close",
                "P": "Volume shelf",
                "D": "Gap-day low" if "gap-low" in x.tags else "Gap-day high"}[t.kind]
        if "big" in x.tags and t.kind in PIV:
            word = "Major high" if t.kind == "H" else "Major low"
        head = "%s of %s" % (word, _day(S.t(t.k), asof))
        if t.kind == "P":
            head = "Volume shelf at the %s %s" % ("high of" if S.h[t.k] == t.p else "low of", _day(S.t(t.k), asof))
    bits = []
    ew = _ext_words(x, S, k, start)
    if ew:
        bits.append(ew)
    fw = _flip_words(x, S, k)
    if fw:
        bits.append(fw)
    if x.broke is not None and "broken-high" in x.tags:
        bits.append("old resistance, cleared on %s" % _day(S.t(x.broke), asof))
    elif x.broke is not None and "broken-low" in x.tags:
        bits.append("old support, lost on %s" % _day(S.t(x.broke), asof))
    elif not fw and piv and _crossed_words(x, S, k):
        bits.append(_crossed_words(x, S, k))
    if not ew and "structure-high" in x.tags:
        bits.append("the last swing high, not yet cleared")
    elif not ew and "structure-low" in x.tags:
        bits.append("the last swing low, still holding")
    hv = [t for t in tests if t.kind == "V"]
    if "hve" in x.tags and hv and len(tests) >= 2:
        bits.insert(0, "close of the heaviest-volume day (%s)" % _day(S.t(hv[-1].k), asof))
    gd = [t for t in tests if t.kind == "D"]
    if gd and ("gap-low" in x.tags or "gap-high" in x.tags) and len(tests) >= 2:
        bits.insert(0, "%s of the %s gap day, still holding" % ("low" if "gap-low" in x.tags else "high",
                                                                 _day(S.t(gd[-1].k), asof)))
    if "step-top" in x.tags or "step-low" in x.tags:
        bits.append("the %s of the current tight range" % ("top" if "step-top" in x.tags else "floor"))
    elif "shelf-top" in x.tags or "shelf-low" in x.tags:
        bits.append("the %s of the range price broke %s" % (("top", "out of") if "shelf-top" in x.tags
                                                              else ("floor", "down from")))
    gaps = [t for t in tests if t.kind == "G"]
    if gaps:
        bits.append("edge of the %s gap" % _day(S.t(gaps[-1].k + 1), asof))
    if "vp-poc" in x.tags:
        bits.insert(0, "the most traded price of the last year (volume shelf)")
    elif "vp-node" in x.tags:
        bits.insert(0, "a high-volume shelf of the last year")
    elif x.hvn >= HVN_RATIO:
        bits.append("heavy volume traded here")
    lo, hi = x.band
    if lo <= S.c[k] <= hi and hi > lo:
        bits.append("price is testing it now")
    while True:
        txt = "; ".join([head] + bits) + "."
        if len(txt) <= K.HOVER_TEXT_MAX or not bits:
            return txt[:K.HOVER_TEXT_MAX]
        bits.pop()


def _ray_start(x: Level, S: C.Series, k: int, start: int) -> int:
    """Where the drawing starts. A level born inside the visible window starts at its first test (the pivot, like a
    TradingView ray). One whose history is older starts RAY_STUB bars before its first test inside the window, else
    before the first window bar that traded at it: no full-width line through a year of unrelated price action (the
    years-old tests stay in detail.tests and the hover)."""
    w0 = max(start, k - RAY_FRAME + 1)      # r13 fix 11: the default FRAME, not the 252-bar window (a level whose first
    ks = sorted(t.k for t in x.tests)       # counted test is older ran full width from the frame's left edge)
    if ks[0] >= w0:
        return ks[0]
    inside = [j for j in ks if j >= w0]
    lo, hi = x.band
    pad = 0.25 * (S.atr[k] or 0.0)
    if inside:
        j = inside[0]
    else:
        j = next((j for j in range(w0, k + 1) if S.l[j] <= hi + pad and S.h[j] >= lo - pad), w0)
    return max(w0, j - RAY_STUB)


def _flip_at(x: Level, S: C.Series, k: int) -> Optional[int]:
    """The bar a role-reversal level changed sides (the first close of the current run beyond it), when the level was
    tested from the other side before that bar: old resistance now support, old support now resistance. None else."""
    lo, hi = x.band
    c = S.c[k]
    if c > hi:
        j = k
        while j - 1 >= 0 and S.c[j - 1] > hi:
            j -= 1
        was = "H"
    elif c < lo:
        j = k
        while j - 1 >= 0 and S.c[j - 1] < lo:
            j -= 1
        was = "L"
    else:
        return None
    before = sorted((t for t in x.tests if t.k < j and t.kind in PIV), key=lambda t: t.k)
    # the level's last job before the break was the other role (a dip into a support that held is no flip)
    return j if before and before[-1].kind == was and j > 0 else None


def _line_price(x: Level, near: float) -> float:
    """Where a zone's one line goes (LINE_AT)."""
    lo, hi = x.band
    if LINE_AT == "near":
        return near
    if LINE_AT == "mid":
        return (lo + hi) / 2
    if LINE_AT == "last":
        piv = [t for t in x.tests if t.kind in PIV and lo <= t.p <= hi]
        return max(piv, key=lambda t: t.k).p if piv else x.price
    return x.price


def to_mark(x: Level, S: C.Series, k: int, start: int, priority: int) -> dict:
    """One drawn level as a Mark: `level` (a line) or `band` (a zone; filled from the latest test episode, C7)."""
    role = "support" if x.role == "S" else "resistance"
    lo, hi = x.band
    zone = C.rp(hi) > C.rp(lo)
    near = (hi if role == "support" else lo) if zone else x.price
    if LINES_ONLY and zone and (hi - lo > ZONE_KEEP_ATR * x.price * atr_pct(S, k, start)
                                or hi - lo > ZONE_KEEP_PCT * x.price):
        # fix round 12/07 (D8): every trader here draws ONE thin line at an exact price; the scatter of touches stays in
        # the hover title and detail.zone
        p = _line_price(x, near)
        x = Level(**{**x.__dict__, "price": p})
        x.band = (p, p)
        zone_rng = (lo, hi)
        lo = hi = p
        zone = False
        near = p
    else:
        zone_rng = None
    # the tag shows ONE price, the edge facing price (Deepvue / TradingView); the zone's range is in the hover title
    label = C.sr_label(role, near)
    tests = sorted(x.tests, key=lambda t: t.k)
    last = tests[-1]
    word = "Support" if role == "support" else "Resistance"
    rng = C.sr_label(role, *zone_rng) if zone_rng else C.sr_label(role, lo, hi) if zone else label
    if len(rng) > C.LABEL_MAX:
        rng = label
    title = "%s %s" % (word, rng[2:])
    detail = {"tests": [S.t(t.k) for t in tests], "flip": x.flip, "tags": sorted(x.tags),
              "strength": round(x.score, 2), "near": C.rp(near), "touch_prices": [C.rp(t.p) for t in tests],
              "first_test": S.t(tests[0].k)}
    tf = touch_facts(x, k)                     # r19 B2 item 9: touch count + recency (hover history, card)
    detail.update({"touches": tf["touches"], "reactions": tf["reactions"],
                   "last_touch": S.t(tf["last_k"]) if tf["last_k"] is not None else None, "last_ago": tf["last_ago"]})
    vp = next((t[3:] for t in x.tags if t.startswith("vp-")), None)
    if vp:
        detail["shelf"] = vp                   # r19 B3: a volume shelf sits at this level ("poc" | "node")
    if x.sticky:
        detail["held_over"] = True
    if x.beyond:
        detail["beyond_window"] = True
    if x.merged:
        detail["merged"] = True
    if zone_rng:
        detail["zone"] = [C.rp(zone_rng[0]), C.rp(zone_rng[1])]
    fl = _flip_at(x, S, k)
    if fl is not None:
        detail["flip_d"], detail["was"] = S.t(fl), ("resistance" if role == "support" else "support")
    common = dict(priority=priority, hover_title=title, hover_text=_hover_text(x, S, k, start), detail=detail,
                  d0=S.t(_ray_start(x, S, k, start)))
    if zone:
        return K.mark("sr", "band", role, label, anchors=(C.rp(lo),), price=x.price, lo=lo, hi=hi,
                      d_fill=S.t(x.ep0.get(last.key, last.k)), **common)
    return K.mark("sr", "level", role, label, anchors=(C.rp(x.price),), price=x.price, **common)


def find(S: C.Series, ctx: Optional[C.Ctx] = None, prev: Optional[list] = None) -> dict:
    """The S/R area: up to BUDGET['desktop']['sr'] marks, at most 5 a side, nearest first per side."""
    k = S.n - 1
    out = {"marks": [], "note": None, "card": None, "now": None}
    if S.n < MIN_BARS:
        return out
    lv, env = levels(S, prev, k)
    if not lv:
        return out
    close = S.c[k]
    marks = []
    for side in ("S", "R"):
        mine = sorted((x for x in lv if x.role == side), key=lambda x: abs(x.price - close))
        for i, x in enumerate(mine):
            marks.append(to_mark(x, S, k, env.start, PRIORITIES[min(i, len(PRIORITIES) - 1)]))
    seen, uniq = set(), []
    for m in marks:
        if m["id"] not in seen:
            seen.add(m["id"])
            uniq.append(m)
    if prev and HOLD_IDS:
        try:
            uniq = hold_identity(uniq, prev, S, k)
        except Exception:  # noqa: BLE001  stability is a refinement; today's levels still ship
            pass
    try:
        tag_structural(uniq, S, k)
    except Exception:  # noqa: BLE001  a tag is a hint; the levels still ship
        pass
    if TRIGGER_LEVEL:
        t = trigger_level(S, k)
        if t is not None and not any(
                abs(t["price"] - float(m[x])) <= TRIGGER_DUP_ATR * (S.atr[k] or 1e-9)
                for m in uniq for x in ("price", "lo", "hi") if m.get(x) is not None):
            # the trigger joins the resistance side in distance order (nearest first, PRIORITIES by rank, at most
            # MAX_PER_SIDE: the farthest resistance goes when the side is full)
            res = sorted([m for m in uniq if m["role"] == "resistance"] + [t],
                         key=lambda m: abs(m["price"] - close))
            res = res[:MAX_PER_SIDE]
            for i, m in enumerate(res):
                m["priority"] = PRIORITIES[min(i, len(PRIORITIES) - 1)]
            uniq = [m for m in uniq if m["role"] == "support"] + res
    out["marks"] = uniq
    if SENS_EXTRAS:
        try:
            out["extra"] = sens_extras(S, prev, k, uniq)
        except Exception:  # noqa: BLE001  the extras are optional; the default read still ships
            out["extra"] = []
    return out


# r15 H8 (stress audit: S/R day-over-day survival 59.6%, 29 levels re-issued under a new id within 2%, on-off-on
# flicker): one-step identity and keep rules over yesterday's drawn levels (`prev`, the composer's yesterday run on the
# same bars minus one: still a pure function of the bars). (1) A level today within HOLD_TOL of yesterday's level of
# the same role takes yesterday's id (the same level, not a new one; its price is today's measurement: moving it to
# yesterday's price cost Focus truth). (2) Yesterday's level that today
# lost only on ranking is kept while no hard rule kills it: the close has not crossed it by HOLD_CROSS_ATR, it is within
# HOLD_MAX_DIST of the close, and its side has room (MAX_PER_SIDE).
HOLD_IDS = True
HOLD_TOL_ATR, HOLD_TOL_PCT = 0.5, 0.02   # match: within max(0.5 ATR, 1%), never more than 2% of price
HOLD_CROSS_ATR = 0.25
HOLD_MAX_DIST = 0.15


def _near_of(m: dict) -> float:
    if m.get("lo") is not None and m.get("hi") is not None:
        return float(m["hi"] if m["role"] == "support" else m["lo"])
    return float(m["price"])


def hold_identity(marks: list, prev: list, S: C.Series, k: int) -> list:
    """H8 (module note above). Pure over today's marks, yesterday's and the bars."""
    a = S.atr[k] or 1e-9
    close = S.c[k]
    olds = [m for m in prev or [] if m.get("area") == "sr" and m.get("type") in ("level", "band")
            and not (m.get("detail") or {}).get("trigger")]
    today_ids = {m["id"] for m in marks}
    claimed = set()
    out = []
    for m in marks:
        if m["id"] in {o["id"] for o in olds} or (m.get("detail") or {}).get("trigger") or m.get("type") not in ("level", "band"):
            claimed.add(m["id"])
            out.append(m)
            continue
        p = _near_of(m)
        tol = min(HOLD_TOL_PCT * p, max(HOLD_TOL_ATR * a, 0.01 * p))
        best = None
        for o in olds:
            if o["role"] != m["role"] or o["id"] in claimed or o["id"] in today_ids:
                continue
            d = abs(_near_of(o) - p)
            if d <= tol and (best is None or d < best[0]):
                best = (d, o)
        if best is None:
            out.append(m)
            continue
        o = best[1]
        claimed.add(o["id"])
        out.append(dict(m, id=o["id"]))       # the same level: yesterday's id, today's measured price
    # (2) yesterday's levels lost only on ranking
    for o in olds:
        if o["id"] in claimed or any(x["id"] == o["id"] for x in out):
            continue
        p = _near_of(o)
        side = [x for x in out if x["role"] == o["role"] and not (x.get("detail") or {}).get("trigger")]
        crossed = (close < p - HOLD_CROSS_ATR * a) if o["role"] == "support" else (close > p + HOLD_CROSS_ATR * a)
        if crossed or abs(p / close - 1) > HOLD_MAX_DIST or len(side) >= MAX_PER_SIDE:
            continue
        if any(abs(_near_of(x) - p) <= HOLD_TOL_ATR * a for x in out):
            continue
        out.append(dict(o, priority=min([x["priority"] for x in side] or [PRIORITIES[-1]]) - 1,
                        detail=dict(o.get("detail") or {}, held=True)))
    return out


# v6.13 sensitivity (owner 12/08): the levels a member sees at levels 4-5 of the S/R control. The same candidates and the
# same select() with the soft gates loosened; every level is still a real cluster of touches (rules 1-5 untouched).
SENS_EXTRAS = True
SENS_RELAX = {
    # 4: the trims lifted (TRIM / SIDE_TRIM cut real levels to make room) and one more far level a side
    4: {"trim": 0, "side_trim": {"R": 4, "S": 4}, "far_max": 3, "far_pick": 2},
    # 5: everything over the near floor (MIN_NEAR instead of MIN_SCORE), farther from price, more a side
    5: {"trim": 0, "side_trim": {"R": 7, "S": 7}, "far_max": 4, "far_pick": 3, "near_n": 5, "max_per_side": 7,
        "min_score": MIN_NEAR, "min_near": 2.0, "max_dist": 0.55, "near_dist": 0.18, "strength_dist": 0.25},
}
SENS_CAP = {4: 10, 5: 14}         # the relaxed select's own cap (compose's ladder then decides what ships)
SENS_PRIORITY = {4: 50, 5: 40}    # under every drawn level's priority (PRIORITIES ends at 55)
SENS_DUP_ATR = 0.5                # an extra this near a drawn level is that level (compose C14d's LEVEL_DUP_ATR)


def sens_extras(S: C.Series, prev: Optional[list], k: int, drawn: list) -> list:
    """The level 4-5 S/R marks: what select() keeps with SENS_RELAX[4] then [5], minus anything at a drawn price.
    Each mark carries `sens` 4 or 5 (compose re-stamps within the ladder)."""
    close = S.c[k]
    a = S.atr[k] or 1e-9
    held = [float(m[x]) for m in drawn for x in ("price", "lo", "hi") if m.get(x) is not None]
    seen = {m["id"] for m in drawn}
    out = []
    for lvl in (4, 5):
        cands, env = candidates(S, k, prev)          # fresh: select() joins levels in place
        kept = select(cands, S, env, cap=SENS_CAP[lvl], relax=SENS_RELAX[lvl])
        for i, x in enumerate(sorted(kept, key=lambda x: abs(x.price - close))):
            m = to_mark(x, S, k, env.start, max(30, SENS_PRIORITY[lvl] - 2 * i))
            p = m.get("price") if m.get("price") is not None else m.get("lo")
            if m["id"] in seen or p is None or any(abs(float(p) - q) <= SENS_DUP_ATR * a for q in held):
                continue
            m["sens"] = lvl
            seen.add(m["id"])
            held.append(float(p))
            out.append(m)
    return out


TRIGGER_LEVEL = True        # v11 (judge 12/08 defect 4): the short trigger level over price
TRIGGER_NEAR_ATR = 1.0      # ... the prior-day high (an inside day's mother-bar high) within this of the close, above it
TRIGGER_DUP_ATR = 0.5       # ... and no drawn level this near it
TRIGGER_MIN_ATR = 0.25      # ... and not ON the close (compose C14c: a level within 0.25 ATR of the close is clutter)


def trigger_level(S: C.Series, k: int) -> Optional[dict]:
    """The trigger a trader marks over the last bars: on an inside day the mother bar's high, else the prior-day high,
    when it is over the close by at most TRIGGER_NEAR_ATR ATR and today closed at or over yesterday's low (price is
    coiling under it, not breaking down). A resistance level with
    detail.trigger; None otherwise. Pure; reads bars[0..k]."""
    if k < 2:
        return None
    a = S.atr[k] or 1e-9
    inside = S.h[k] <= S.h[k - 1] and S.l[k] >= S.l[k - 1]
    j = k - 1
    p = float(S.h[j])
    if not (S.c[k] + TRIGGER_MIN_ATR * a < p <= S.c[k] + TRIGGER_NEAR_ATR * a):
        return None
    if S.c[k] < S.l[j]:
        return None                       # a close under yesterday's low is a breakdown day, not a coil under a trigger
    kind = "inside-day high" if inside else "prior-day high"
    label = C.sr_label("resistance", p)
    text = "The %s: a close over it is the trigger." % kind
    return K.mark("sr", "level", "resistance", label, anchors=(C.rp(p), "trigger"), price=p, priority=PRIORITIES[-1],
                  hover_title="Resistance %s" % label[2:], hover_text=text, d0=S.t(j),
                  detail={"tests": [S.t(j)], "flip": False, "tags": ["trigger"], "trigger": kind,
                          "structural": "pressing", "reason": kind,
                          "touches": 1, "reactions": 0, "last_touch": S.t(j), "last_ago": k - j})


STRUCT_TAG_ATR = 0.35       # v11: a drawn level this near a structural one (or within 1%) carries its kind


def tag_structural(marks: list, S: C.Series, k: int) -> None:
    """v11: detail.structural / detail.reason on each drawn level that IS one of structural()'s levels (the hold /
    reclaim / pressing / breakout / base-floor line). The composer's C14 keeps a level on the close only when it is the
    hold / reclaim / pressing / breakout level."""
    a = S.atr[k] or 1e-9
    st = structural(S, k)
    for m in marks:
        ps = [float(m[x]) for x in ("price", "lo", "hi") if m.get(x) is not None]
        for x, kind, reason in st:
            if any(abs(p - x.price) <= max(STRUCT_TAG_ATR * a, 0.01 * x.price) for p in ps):
                m["detail"] = dict(m.get("detail") or {}, structural=kind, reason=reason)
                break


# ------------------------------------------------------------------------------------------- structural (lab pool)
# v9 lab (analyst candidate pool; never read by find()): the levels a trader keeps whatever else he draws, each with the
# reason. The analyst dropped exactly these (the reclaim / hold line under price, the prior breakout, the base floor).
STRUCT_HOLD_ATR = 1.0       # x ATR: a level price is sitting on (close, or a low of the last STRUCT_RECENT bars)
STRUCT_RECENT = 5
STRUCT_RECLAIM_BARS = 10    # a close under it (over it, for a resistance) this recently, back across now: reclaimed
STRUCT_BO_BARS = 60         # a swing-high level closes cleared within this many bars: the prior breakout
STRUCT_HVE_BARS = 756       # HVE closes: the heaviest bar (>= HVE_MULT) of 3 years within STRUCT_HVE_DIST ...
STRUCT_HVE_DIST = 0.35
STRUCT_FLOOR_DIST = 0.30    # a base floor / structure low within this of the close


def _n_tests(x: Level) -> int:
    return len(x.tests)


def structural(S: C.Series, k: Optional[int] = None, cands: Optional[list] = None, env: Optional[Env] = None) -> list:
    """[(Level, kind, reason)] the structural levels of the chart, strongest claim first, one Level per kind:
    'holding' (the most-tested level within STRUCT_HOLD_ATR of the close or of a recent low, price above it),
    'reclaimed' (closed back over it within STRUCT_RECLAIM_BARS), 'pressing' (the most-tested level just over price),
    'breakout' (the prior breakout level price still holds above), 'base-floor' (the floor of the current / prior base or
    the structure low), 'hve' (the heaviest-volume close of 3 years within STRUCT_HVE_DIST), 'gap-low' (a holding gap-day
    low). Reads bars[0..k] only. A lab hook: the drawn S/R set (find) never calls it."""
    k = S.n - 1 if k is None else k
    if k + 1 < MIN_BARS:
        return []
    if cands is None:
        start = split_start(S, k)
        if k - start + 1 < MIN_BARS:
            return []
        cands, env = candidates(S, k)
    a = S.atr[k] or 1e-9
    c = S.c[k]
    r0 = max(env.start, k - STRUCT_RECENT + 1)
    lo_r, hi_r = min(S.l[r0:k + 1]), max(S.h[r0:k + 1])
    out, used = [], set()

    def ref_date(j):
        return S.t(j)

    def add(x, kind, reason):
        if x is None:
            return
        key = round(x.price, 6)
        out.append((x, kind, reason))
        used.add(key)

    def best(xs):
        xs = [x for x in xs if round(x.price, 6) not in used] or xs
        return max(xs, key=lambda x: (_n_tests(x), x.score)) if xs else None

    # 1. holding / reclaimed: price sits on it (the close or a recent low within STRUCT_HOLD_ATR), closing above it
    hold = [x for x in cands if c >= x.price - 0.25 * a and
            (abs(c - x.price) <= STRUCT_HOLD_ATR * a or abs(lo_r - x.price) <= STRUCT_HOLD_ATR * a)
            and lo_r <= x.price + STRUCT_HOLD_ATR * a]
    rec = []
    for x in hold:
        j0 = max(env.start, k - STRUCT_RECLAIM_BARS)
        under = [j for j in range(j0, k) if S.c[j] < x.price - 0.25 * a]
        if under and c > x.price:
            rec.append((x, under[-1]))
    if rec:
        x, j = max(rec, key=lambda t: (_n_tests(t[0]), t[0].score))
        add(x, "reclaimed", "closed under it on %s, back over it now (%d tests)" % (ref_date(j), _n_tests(x)))
    x = best(hold)
    if x is not None and round(x.price, 6) not in used:
        add(x, "holding", "price is sitting on it, holding (%d tests, last %s)" % (
            _n_tests(x), ref_date(max(t.k for t in x.tests))))
    # 2. pressing: the most-tested level just over price
    press = [x for x in cands if x.price > c and (x.price - c <= STRUCT_HOLD_ATR * a or x.price - hi_r <= 0.25 * a)]
    x = best(press)
    if x is not None and round(x.price, 6) not in used:
        add(x, "pressing", "price is pressing it from under (%d tests)" % _n_tests(x))
    # 3. the prior breakout level: a swing-high level price closed over within STRUCT_BO_BARS and still holds above
    bo = []
    for x in cands:
        if x.price >= c or not any(t.kind == "H" for t in x.tests):
            continue
        tags = set(x.tags)
        j0 = max(env.start, k - STRUCT_BO_BARS)
        cross = next((j for j in range(j0 + 1, k + 1) if S.c[j] > x.price and S.c[j - 1] <= x.price), None)
        if cross is None and not tags & {"broken-high", "shelf-top", "base-top"}:
            continue
        if min(S.c[(cross or k):k + 1]) < x.price - 1.0 * a:
            continue                    # lost it since: no longer the line it broke out of
        bo.append((x, cross))
    if bo:
        x, j = max(bo, key=lambda t: (bool(set(t[0].tags) & {"broken-high", "shelf-top", "base-top"}),
                                      _n_tests(t[0]), -abs(t[0].price - c)))
        if round(x.price, 6) not in used:
            add(x, "breakout", "the level price broke out over%s (%d tests)" % (
                (" on %s" % ref_date(j)) if j is not None else "", _n_tests(x)))
    # 4. base floor: the current / prior base's floor or the structure low under price
    fl = [x for x in cands if x.price < c and (c - x.price) / c <= STRUCT_FLOOR_DIST and
          set(x.tags) & {"structure-low", "step-low", "shelf-low", "base-low", "last-low"}]
    if fl:
        x = max(fl, key=lambda x: (bool(set(x.tags) & {"step-low", "shelf-low", "base-low"}), x.price))
        if round(x.price, 6) not in used:
            add(x, "base-floor", "the base floor under price (%s)" % ",".join(sorted(x.tags)))
    # 5. HVE close (3 years, within STRUCT_HVE_DIST): an existing level there, else a one-test level at the close
    j0 = max(env.start, k - STRUCT_HVE_BARS + 1, HVE_SKIP if env.start == 0 else env.start)
    hv = None
    for i in range(j0, k):
        if abs(S.c[i] - c) > STRUCT_HVE_DIST * c:
            continue
        if hv is None or S.v[i] > S.v[hv]:
            if (C.vol_mult(S, i) or 0.0) >= HVE_MULT:
                hv = i
    if hv is not None:
        p = S.c[hv]
        tol = env.tol_pct * p
        near = [x for x in cands if abs(x.price - p) <= tol]
        if near:
            x = min(near, key=lambda x: abs(x.price - p))
        else:
            x = Level(price=p, lo=p, hi=p, tests=[Swing(hv, p, "V", 0.0, 0.0, 0, vm=C.vol_mult(S, hv) or 0.0)],
                      tags=["hve"])
            x.ep0 = {x.tests[0].key: hv}
            x.band = (p, p)
        if round(x.price, 6) not in used:
            add(x, "hve", "HVE close %s on %s (%.1fx volume)" % (C.px(p), ref_date(hv), C.vol_mult(S, hv) or 0.0))
    # 6. a holding gap-day low
    gl = [x for x in cands if "gap-low" in x.tags and x.price < c]
    if gl:
        x = max(gl, key=lambda x: x.price)
        if round(x.price, 6) not in used:
            add(x, "gap-low", "the gap-day low price still holds")
    for x, _, _ in out:
        if x.band is None:
            x.band = (x.lo, x.hi)
        x.role = _side(x, S, k)
    return out


def structural_marks(S: C.Series, k: Optional[int] = None) -> list:
    """structural() as Marks (detail.structural = kind, detail.reason); [] under MIN_BARS. Lab hook only."""
    k = S.n - 1 if k is None else k
    start = split_start(S, k)
    if k + 1 < MIN_BARS or k - start + 1 < MIN_BARS:
        return []
    cands, env = candidates(S, k)
    out = []
    for i, (x, kind, reason) in enumerate(structural(S, k, cands, env)):
        m = to_mark(x, S, k, env.start, PRIORITIES[min(i, len(PRIORITIES) - 1)])
        m["detail"] = dict(m["detail"], structural=kind, reason=reason)
        out.append(m)
    return out
