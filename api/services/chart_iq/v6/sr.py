"""Chart IQ v6 area `sr`: horizontal support and resistance, the way a swing trader draws it by hand.

Spec: lab/chart_iq_rebuild/specs/sr.md (b)-(d) WITH its veteran review, and BUILD-PLAN U2 / C7 / C10 / D10 / 1.5.
Port of the reviewed prototypes scratch/sr/sr_levels.py + scratch/sr_review/sr_v2.py. Thresholds are in ATR = the
14-day Wilder ATR on the as-of bar (S.atr[k]); a swing's reaction and approach use the ATR at the swing bar. Only
bars[0..k] are read (k = the as-of bar), so nothing here can look ahead.

  1. SWINGS. A bar whose high (low) is the extreme of f bars each side; `frac` = the largest f in 1..3 that holds, with
     the right side allowed to be short near today but at least 2 bars. reaction / approach = the move away / into it
     over 20 bars.  test: frac >= 2, reaction >= 0.75.  major: frac >= 3, reaction >= 2.0 (1.5 if the swing is in the
     last 20 bars), approach >= 1.0.  huge: major with reaction >= 3.0 and approach >= 2.0.
  2. LEVELS. Every major swing seeds a level; every test (high or low) within 0.5 ATR of the seed is a test of it, one
     per episode (tests under 5 bars apart are one; the larger reaction is kept).
  3. CHOP. Walking back from the newest test, a test is dropped (with everything older) once price has closed through
     the level by more than 0.25 ATR more than 3 times since it. Over 3 such crosses on what is left drops the level
     unless it is tagged (structure, broken pivot, 52-week extreme).
  4. QUALIFY. 2+ tests, or huge, or structure (the last major swing high not exceeded since / low not undercut since),
     or the last broken pivot (the newest swing high with a major-sized reaction, made in the last 60 bars, closed
     above in the last 40 bars, today's close still above it: old resistance, now support; mirrored for lows), or the
     52-week high / low unless today's or yesterday's bar made it.
  5. SCORE (ranking only, never shown) and a 2.5 floor; +0.5 for a level drawn yesterday (BUILD-PLAN 1.5).
  6. SELECT within reach min(6 ATR, max(25% of price, 3 ATR)); strongest first, clashes dropped (nearer and 0.85x as
     strong wins); 2 nearest per side; then same-side spacing: a second level on a side needs 1.0 ATR of clear chart
     from the first, else the two merge (union <= 1.0 ATR) or one is dropped (the nearer stays from 0.6x as strong).
  7. ROLE by position; a close inside the band takes the side price came from (mean close of the prior 5 sessions).
  8. ZONE when the tests spread wider than 0.35 ATR (wick to wick, capped at 1 ATR around the median), else a LINE.
  9. EDGES. Under 30 bars nothing. Under 252 bars the extreme is the "high since listing". Flip wording by chronology.
     Prices tick-aware (common.px). A one-bar move over 40% with the prior close outside the new bar's range (an
     unadjusted split) drops every level from before that bar.

What is NOT S/R here (other areas or deleted): gap lines, flat tops / pivots, plan stop/target, HVC levels, moving
averages, round numbers.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from statistics import median
from typing import Optional

from . import common as C
from . import contract as K

USES_PREV = True            # the composer passes yesterday's S/R marks as `prev` (stickiness, BUILD-PLAN 1.5)

# ------------------------------------------------------------------------------------------------------- thresholds

LOOK = 250                  # sessions of history a level may come from
SIDE = 20                   # bars over which reaction / approach are measured
TOUCH_REACT = 0.75
MAJOR_REACT, MAJOR_APPROACH = 2.0, 1.0
HUGE_REACT, HUGE_APPROACH = 3.0, 2.0
FRESH_REACT = 1.5           # a swing of the last SIDE bars is major on this much reaction (its move is still running)
TOL = 0.5                   # swings within this of a seed are tests of it
EPISODE = 5                 # tests closer than this (bars) are one
CROSS_TOL = 0.25            # a decisive close through a level
MAX_CROSSES = 3
# Tags that exempt a level from the chop drop. sr.md rule 3 names only structure and the 52-week extremes; the reviewed
# prototype exempts every tag, "huge" included, and the acceptance rows were judged on that. Dropping "huge" changes
# NVDA, HOOD and DKNG as of 2026-09-15 (none as of 12-04): a lead decision, reported, not made here.
CHOP_EXEMPT = ("structure", "broken", "52w", "huge")
RECENT = 120                # a test this recent counts 1.0, older OLD_TEST
OLD_TEST = 0.6
YEAR = 252                  # sessions in "52 weeks"

# score (sr.md (b) 5)
TEST_CAP = 5
FLIP_BONUS = 1.0
HUGE_BONUS = 0.5
REACT_W, REACT_CAP = 0.25, 8.0
STRUCT_BONUS = 2.0
BROKEN_BONUS = 1.5          # not stacked with structure
EXT_BONUS = 1.5
CROSS_PEN = 0.5
AGE_DIV = 125.0
MIN_SCORE = 2.5

# last broken pivot (veteran review)
BROKEN_MADE = 60            # the pivot was made within this many bars
BROKEN_BARS = 40            # ... and first closed through within this many

# selection
RANGE_ATR, RANGE_PCT, RANGE_MIN_ATR = 6.0, 0.25, 3.0
SEP_ATR, SEP_EXT_ATR = 1.0, 0.5
BAND_GAP_ATR = 0.5
NEAR_WINS = 0.85
MAX_PER_SIDE, MAX_TOTAL = 2, 4
SIDE_GAP_ATR = 1.0          # same-side spacing (veteran review)
MERGE_MAX_ATR = 1.0
# Same-side spacing: the nearer of two levels that cannot merge stays if at least this strong (veteran review said
# 0.85, the clash rule's figure). Lab check 2026-12-07 (png/v6_sr_check/spacing_*): at 0.85 a nearer 3-4 test level lost
# to a far one and the first mark on a side sat 3-4 ATR away (CRWD 11-30 close 235: S 174-181 over the 195-204 lows;
# NVDA 11-23 close 165: R 185-195 over the 165-176 breakdown shelf; DKNG 12-03 close 17.9: R 19.93 over 18.2-18.9).
# The nearest level is the decision point (C8). 28 of 340 chart-days change, none as of 12-04; carry-over 80.9 -> 81.3%.
SPACING_NEAR_WINS = 0.6
ZONE_MIN_ATR, ZONE_MAX_ATR = 0.35, 1.0
PRIOR_CLOSES = 5            # role of a level price sits inside: the side the prior 5 closes came from

# edges and stability
MIN_BARS = C.FLOORS["sr"]
SPLIT_MOVE = 0.40
STICKY_BONUS = 0.5          # BUILD-PLAN 1.5: a level drawn yesterday
STICKY_TOL = 0.25           # ... matched within this of yesterday's line or band
STICKY_REACH = 1.0          # ... and may sit this much past the reach (soft gate). 1.25 bought 1.7 points of carry-over
                            # but drew CELH S 23.56 (30% under) and SKHY R 166.76 (26% over): off until the owner rules
STICKY_STEP = 0.1           # yesterday's levels are ordered by how close they sit to yesterday's line, in these steps
# Memory switches, set by the lab grid (scratch/sr/v6_grid.py, 2026-12-07: acceptance rows on the composed payload vs
# carry-over 11/06-12/04). ORDER and SPACING buy ~1 point of carry-over but keep a stale level over the right one
# (NVDA's 160-164 lost to yesterday's 170-176, CELH's tested 33.3-34.5 ceiling lost to 35.2-36.5), so they are off.
STICKY_ORDER = False        # yesterday's levels are selected first and a new level never replaces one (near-wins)
STICKY_SLOT = True          # the second slot of a side goes to yesterday's level
STICKY_SPACING = False      # same-side spacing keeps yesterday's level
MEMORY_DEEP = True          # the composer's yesterday run carries its own one-step memory

PRIORITY_NEAR, PRIORITY_SECOND = 90, 70      # C8: the nearest level per side is never dropped

_MONTHS = ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")


# ----------------------------------------------------------------------------------------------------------- model

@dataclass(frozen=True)
class Swing:
    k: int
    p: float
    kind: str               # "H" | "L"
    react: float            # ATR moved away over the next SIDE bars
    approach: float         # ATR travelled into it over the prior SIDE bars
    frac: int               # bars either side it is the extreme of
    fresh: bool = False     # fewer than SIDE bars to its right

    @property
    def key(self):
        return (self.kind, self.k)

    @property
    def major(self) -> bool:
        need = FRESH_REACT if self.fresh else MAJOR_REACT
        return self.frac >= 3 and self.react >= need and self.approach >= MAJOR_APPROACH

    @property
    def huge(self) -> bool:
        return self.major and self.react >= HUGE_REACT and self.approach >= HUGE_APPROACH


@dataclass
class Level:
    price: float                                 # median test price (a merged zone: its centre)
    lo: float                                    # lowest / highest test
    hi: float
    tests: list = field(default_factory=list)    # Swing, one per episode
    ep0: dict = field(default_factory=dict)      # test key -> first bar of its episode (d_fill, C7)
    flip: bool = False
    tags: list = field(default_factory=list)     # structure-high|-low, broken-high|-low, 52w-high|-low, huge
    crosses: int = 0
    score: float = 0.0
    role: str = ""                               # "S" | "R"
    sticky: bool = False                         # drawn yesterday
    prev_d: float = 0.0                          # ATR from yesterday's line (sticky only)
    broke: Optional[int] = None                  # bar of the break (broken pivots)
    band: Optional[tuple] = None                 # drawn band, set once selected
    members: list = field(default_factory=list)  # a merged zone's two member prices


# ----------------------------------------------------------------------------------------------------------- swings

def split_start(S: C.Series, k: int) -> int:
    """First bar the levels may read: after the last one-bar move over SPLIT_MOVE whose prior close sits outside the new
    bar's range (an unadjusted split or similar). 0 when there is none."""
    start = 0
    for j in range(1, k + 1):
        pc = S.c[j - 1]
        if abs(S.c[j] / pc - 1.0) > SPLIT_MOVE and not (S.l[j] <= pc <= S.h[j]):
            start = j
    return start


def _frac(x: list, j: int, k: int, high: bool) -> int:
    """Largest f in 1..3 for which bar j is the extreme of f bars each side (right side cut at k)."""
    got = 0
    for f in (1, 2, 3):
        win = x[j - f:min(k + 1, j + f + 1)]
        if (high and x[j] >= max(win)) or (not high and x[j] <= min(win)):
            got = f
        else:
            break
    return got


def _approach(S: C.Series, j: int, kind: str, start: int) -> float:
    """common.approach with the look-back clipped at `start` (the split guard)."""
    seg = range(max(start, j - SIDE), j)
    if not seg:
        return 0.0
    a = S.atr[j]
    return ((S.h[j] - min(S.l[i] for i in seg)) if kind == "H" else (max(S.h[i] for i in seg) - S.l[j])) / a


def swings(S: C.Series, k0: int, k: int, start: int = 0) -> list:
    """Every test-grade swing (frac >= 2, reaction >= TOUCH_REACT) from k0 to k - 2 (at least 2 bars to its right)."""
    out = []
    for j in range(max(3, k0), k - 1):
        for kind in ("H", "L"):
            x = S.h if kind == "H" else S.l
            frac = _frac(x, j, k, kind == "H")
            if frac < 2:
                continue
            react = C.reaction(S, j, kind, SIDE, k_end=k)
            if react >= TOUCH_REACT:
                out.append(Swing(j, x[j], kind, react, _approach(S, j, kind, start), frac, fresh=k - j < SIDE))
    return out


def _episodes(sw: list):
    """One test per episode (swings under EPISODE bars apart), the larger reaction kept. Returns (tests, ep0)."""
    out, ep0 = [], {}
    for s in sorted(sw, key=lambda s: s.k):
        if out and s.k - out[-1].k < EPISODE:
            first = ep0.pop(out[-1].key)
            if s.react > out[-1].react:
                out[-1] = s
            ep0[out[-1].key] = first
            continue
        out.append(s)
        ep0[s.key] = s.k
    return out, ep0


def _crosses(S: C.Series, price: float, tol: float, k_from: int, k: int) -> int:
    """Decisive closes through `price` (beyond tol) from k_from to k."""
    side, n = 0, 0
    for j in range(k_from, k + 1):
        c = S.c[j]
        s = 1 if c > price + tol else -1 if c < price - tol else 0
        if s and side and s != side:
            n += 1
        if s:
            side = s
    return n


def _since_chop(S: C.Series, tests: list, price: float, tol: float, k: int) -> list:
    """The level's live history: tests newer than the point where price had already closed through it MAX_CROSSES
    times."""
    tests = sorted(tests, key=lambda t: -t.k)
    keep = tests[:1]
    for t in tests[1:]:
        if _crosses(S, price, tol, t.k, k) > MAX_CROSSES:
            break
        keep.append(t)
    return keep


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
    """The last broken pivot per kind: {tag: (swing, break bar)}. Only the single newest qualifying swing is looked at;
    if it is not broken it is the structure high / low instead."""
    out = {}
    c = S.c[k]
    for kind in ("H", "L"):
        cand = [s for s in sw if s.kind == kind and s.frac >= 2 and s.approach >= MAJOR_APPROACH
                and s.react >= (FRESH_REACT if s.fresh else MAJOR_REACT)]
        if not cand:
            continue
        s = max(cand, key=lambda s: s.k)
        if k - s.k > BROKEN_MADE:
            continue
        brk = next((j for j in range(s.k + 1, k + 1) if (S.c[j] > s.p if kind == "H" else S.c[j] < s.p)), None)
        if brk is None or k - brk > BROKEN_BARS:
            continue
        if (kind == "H" and c > s.p) or (kind == "L" and c < s.p):
            out["broken-high" if kind == "H" else "broken-low"] = (s, brk)
    return out


def extremes(S: C.Series, k: int, start: int = 0) -> dict:
    """{'52w-high': bar, '52w-low': bar} over the last YEAR sessions (from `start`)."""
    lo_k = max(start, k - YEAR + 1)
    rng = range(lo_k, k + 1)
    return {"52w-high": max(rng, key=lambda j: S.h[j]), "52w-low": min(rng, key=lambda j: S.l[j])}


# ------------------------------------------------------------------------------------------------------- candidates

def _chop_drops(lv: Level) -> bool:
    """Rule 3: more than MAX_CROSSES decisive crosses over what is left of its history, and no exempting tag."""
    return lv.crosses > MAX_CROSSES and not any(t.startswith(CHOP_EXEMPT) for t in lv.tags)


def _at_extreme(j: int, k: int) -> bool:
    """Rule 4: a 52-week extreme made today or yesterday is not drawn (price is AT it)."""
    return j >= k - 1


def _score(lv: Level, k: int) -> float:
    tags = lv.tags
    n_eff = sum(1.0 if k - t.k <= RECENT else OLD_TEST for t in lv.tests)
    last = max(t.k for t in lv.tests)
    return (min(n_eff, TEST_CAP) + (FLIP_BONUS if lv.flip else 0.0) + (HUGE_BONUS if "huge" in tags else 0.0)
            + REACT_W * min(max(t.react for t in lv.tests), REACT_CAP)
            + (STRUCT_BONUS if any(t.startswith("structure") for t in tags)
               else BROKEN_BONUS if any(t.startswith("broken") for t in tags) else 0.0)
            + (EXT_BONUS if any(t.startswith("52w") for t in tags) else 0.0)
            - CROSS_PEN * max(0, lv.crosses - 1) - (k - last) / AGE_DIV)


def candidates(S: C.Series, k: Optional[int] = None, prev: Optional[list] = None):
    """Every qualifying level with its score (rules 1-5). Returns (levels, atr, start)."""
    k = S.n - 1 if k is None else k
    a = S.atr[k]
    start = split_start(S, k)
    sw = swings(S, max(3, k - LOOK, start + 3 if start else 0), k, start)
    tagged, broke = {}, {}
    seeds = [s for s in sw if s.major]
    special = dict(_structure(S, sw, k))
    for t, (s, brk) in _broken(S, sw, k).items():
        special[t] = s
        broke[s.key] = brk
    for t, s in special.items():
        tagged.setdefault(s.key, []).append(t)
        if s not in seeds:
            seeds.append(s)
    for t, j in extremes(S, k, start).items():
        if _at_extreme(j, k):
            continue                    # price is AT the extreme (today or yesterday): nothing beyond it to draw
        kind = "H" if t == "52w-high" else "L"
        s = next((s for s in sw if s.k == j and s.kind == kind), None)
        if s is None:
            s = Swing(j, S.h[j] if kind == "H" else S.l[j], kind, 0.0, 0.0, 0)
            sw.append(s)
        if s not in seeds:
            seeds.append(s)
        tagged.setdefault(s.key, []).append(t)
    out = []
    for s in seeds:
        tests, ep0 = _episodes([t for t in sw if abs(t.p - s.p) <= TOL * a])
        if s not in tests:              # the seed is always one of its own tests
            tests, ep0 = _episodes(tests + [s])
        tests = _since_chop(S, tests, s.p, CROSS_TOL * a, k)
        tags = list(tagged.get(s.key, []))
        if s not in tests and not tags:
            continue                    # its own history was chopped away: another seed owns the level
        if s.huge:
            tags.append("huge")
        if len(tests) < 2 and not tags:
            continue
        pxs = [t.p for t in tests]
        lv = Level(price=median(pxs), lo=min(pxs), hi=max(pxs), tests=tests,
                   ep0={t.key: ep0.get(t.key, t.k) for t in tests},
                   flip={t.kind for t in tests} == {"H", "L"}, tags=tags, broke=broke.get(s.key))
        lv.crosses = _crosses(S, lv.price, CROSS_TOL * a, min(t.k for t in tests), k)
        if _chop_drops(lv):
            continue                    # traded back and forth: not a level
        lv.score = _score(lv, k)
        m = C.prev_near(prev, lv.price, STICKY_TOL * a) if prev else None
        if m is not None:
            lv.sticky = True
            lv.prev_d = abs(lv.price - m.get("price", lv.price)) / a
            lv.score += STICKY_BONUS
        out.append(lv)
    return out, a, start


# --------------------------------------------------------------------------------------------------------- selection

def _band(x: Level, a: float) -> tuple:
    """Wick to wick when the tests spread wider than ZONE_MIN_ATR (capped at ZONE_MAX_ATR around the median), else the
    median line."""
    if x.band is not None:
        return x.band
    if x.hi - x.lo <= ZONE_MIN_ATR * a:
        return x.price, x.price
    return max(x.lo, x.price - ZONE_MAX_ATR * a / 2), min(x.hi, x.price + ZONE_MAX_ATR * a / 2)


def _is_ext(x: Level) -> bool:
    return any(t.startswith("52w") for t in x.tags)


def _clash(x: Level, y: Level, a: float) -> bool:
    (xl, xh), (yl, yh) = _band(x, a), _band(y, a)
    gap = max(yl - xh, xl - yh)
    sep = (SEP_EXT_ATR if (_is_ext(x) or _is_ext(y)) else SEP_ATR) * a
    return abs(x.price - y.price) < sep or gap < BAND_GAP_ATR * a


def _side(x: Level, S: C.Series, k: int, a: float) -> str:
    lo, hi = _band(x, a)
    c = S.c[k]
    if c > hi:
        return "S"
    if c < lo:
        return "R"
    if "broken-low" in x.tags:           # a pivot just lost is resistance even while price sits in its band
        return "R"
    if "broken-high" in x.tags:
        return "S"
    n = min(PRIOR_CLOSES, k)
    prior = sum(S.c[k - n:k]) / max(1, n)
    return "S" if prior >= x.price else "R"


def reach(close: float, a: float) -> float:
    return min(RANGE_ATR * a, max(RANGE_PCT * close, RANGE_MIN_ATR * a))


def _order(lv: Level):
    """Selection order. Without memory: strongest first. With it (BUILD-PLAN 1.5), a level drawn yesterday goes first
    (the one nearest yesterday's line first, so its edges do not jump), then everything new by strength."""
    if lv.sticky and STICKY_ORDER:
        return (0, round(lv.prev_d / STICKY_STEP), -lv.score)
    return (1, 0, -lv.score)


def select(cands: list, S: C.Series, k: int, a: float) -> list:
    """Rule 6 up to the per-side cut: strongest first, clashes dropped or replaced by a nearer, nearly as strong one;
    roles; the 2 nearest per side, 4 overall.

    Memory (BUILD-PLAN 1.5): a level drawn yesterday (`sticky`, +STICKY_BONUS to its score) bends only SOFT gates, each
    behind a named switch: the second slot of a side (STICKY_SLOT), the order and the near-wins replacement
    (STICKY_ORDER), the reach (STICKY_REACH). The hard rules never bend: score floor, chop, clash, same-side spacing and
    the 2 / 4 caps. The nearest level per side is always drawn, new or not (the next decision point)."""
    close = S.c[k]
    r = reach(close, a)
    pool = sorted((lv for lv in cands if lv.score >= MIN_SCORE
                   and abs(lv.price - close) <= (r * STICKY_REACH if lv.sticky else r)), key=_order)
    kept = []
    for lv in pool:
        clash = [u for u in kept if _clash(lv, u, a)]
        for u in clash:                  # the survivor keeps a near-identical loser's 52-week / structure tags
            if abs(u.price - lv.price) < SEP_EXT_ATR * a:
                u.tags = sorted(set(u.tags) | set(lv.tags))
        if not clash:
            kept.append(lv)
            continue
        if all(abs(lv.price - close) < abs(u.price - close) and lv.score >= NEAR_WINS * u.score and not _is_ext(u)
               and (lv.sticky or not u.sticky or not STICKY_ORDER) for u in clash):
            for u in clash:
                kept.remove(u)
            kept.append(lv)
    for lv in kept:
        lv.role = _side(lv, S, k, a)
    out = []
    for side in ("S", "R"):
        mine = sorted((lv for lv in kept if lv.role == side), key=lambda x: abs(x.price - close))
        if STICKY_SLOT:                  # nearest first; the second slot goes to yesterday's level when there is one
            mine = mine[:1] + sorted(mine[1:], key=lambda x: (not x.sticky, abs(x.price - close)))
        out += mine[:MAX_PER_SIDE]
    out.sort(key=lambda x: abs(x.price - close))
    return out[:MAX_TOTAL]


def _prev_zone(prev: Optional[list], x: Level, y: Level, a: float) -> Optional[tuple]:
    """Yesterday's edges for a merged zone whose two members both survive today (BUILD-PLAN 1.5)."""
    tol = STICKY_TOL * a
    for m in prev or []:
        mem = (m.get("detail") or {}).get("members") or []
        if m.get("type") != "band" or len(mem) != 2:
            continue
        p, q = sorted(mem)
        u, v = sorted((x.price, y.price))
        if abs(p - u) <= tol and abs(q - v) <= tol:
            return float(m["lo"]), float(m["hi"])
    return None


def spacing(lv: list, S: C.Series, k: int, a: float, prev: Optional[list] = None) -> list:
    """Same-side spacing (veteran review): a second level on a side needs SIDE_GAP_ATR of clear chart from the first;
    else the two MERGE into one zone (union at most MERGE_MAX_ATR wide) or the nearer is kept if at least
    SPACING_NEAR_WINS (0.6x) as strong, else the stronger. No backfill."""
    close = S.c[k]
    out = []
    for side in ("S", "R"):
        mine = sorted((x for x in lv if x.role == side), key=lambda x: abs(x.price - close))
        if len(mine) == 2:
            x, y = mine
            (xl, xh), (yl, yh) = _band(x, a), _band(y, a)
            if max(yl - xh, xl - yh) < SIDE_GAP_ATR * a:
                lo, hi = min(xl, yl), max(xh, yh)
                if hi - lo <= MERGE_MAX_ATR * a:
                    keep = _prev_zone(prev, x, y, a)
                    if keep is not None:
                        lo, hi = keep
                    tests = sorted(x.tests + y.tests, key=lambda t: t.k)
                    m = Level(price=(lo + hi) / 2, lo=lo, hi=hi, tests=tests, ep0={**y.ep0, **x.ep0},
                              flip=x.flip or y.flip, tags=sorted(set(x.tags) | set(y.tags)), crosses=max(x.crosses, y.crosses),
                              score=max(x.score, y.score), role=side, sticky=x.sticky or y.sticky,
                              broke=x.broke if x.broke is not None else y.broke, band=(lo, hi),
                              members=sorted((x.price, y.price)))
                    mine = [m]
                elif STICKY_SPACING and x.sticky != y.sticky:       # memory: yesterday's level keeps the side
                    mine = [x if x.sticky else y]
                else:
                    mine = [x if x.score >= SPACING_NEAR_WINS * y.score else y]
        out += mine
    return out


def levels(S: C.Series, prev: Optional[list] = None, k: Optional[int] = None):
    """The drawn levels (rules 1-8) as Level objects, plus the ATR: (levels, atr). [] under MIN_BARS."""
    k = S.n - 1 if k is None else k
    if k + 1 < MIN_BARS:
        return [], (S.atr[k] if S.n else 0.0)
    cands, a, start = candidates(S, k, prev)
    if k - start + 1 < MIN_BARS:
        return [], a
    out = spacing(select(cands, S, k, a), S, k, a, prev)
    for x in out:
        x.band = _band(x, a)
    return out, a


# ------------------------------------------------------------------------------------------------------------- marks

def _day(d: str, asof: str) -> str:
    """'2026-09-28' -> 'Sep 28' (', 2025' added for another year)."""
    s = "%s %d" % (_MONTHS[int(d[5:7]) - 1], int(d[8:10]))
    return s if d[:4] == asof[:4] else "%s, %s" % (s, d[:4])


def _flip_words(x: Level, S: C.Series, k: int) -> Optional[str]:
    """Flip wording by CHRONOLOGY (rule 9): 'resistance turned support' only when a swing-high test is older than the
    newest swing-low test and the close is above the band; mirrored for 'support turned resistance'."""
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
    """A level whose tests are all swing highs with price now above the band is old resistance (all lows with price
    below: old support), and the hover says so with the day of the close that cleared it. Without this a cleared ceiling
    read only 'Swing high of Nov 5.' under a green Support tag (ANF 172.00, KLAR 14.15 as of 2026-12-04)."""
    kinds = {t.kind for t in x.tests}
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
    for tag, word in (("52w-high", "high"), ("52w-low", "low")):
        if tag in x.tags:
            if k - start + 1 >= YEAR:
                return "the 52-week %s" % word
            if start == 0:
                return "the %s since listing" % word
            return "the %s since %s" % (word, _day(S.t(start), S.t(k)))
    return None


def _hover_text(x: Level, S: C.Series, k: int, start: int) -> str:
    asof = S.t(k)
    tests = sorted(x.tests, key=lambda t: t.k)
    if len(tests) >= 2:
        head = "Tested %d times since %s" % (len(tests), _day(S.t(tests[0].k), asof))
    else:
        t = tests[0]
        head = "%s of %s" % ("Swing high" if t.kind == "H" else "Swing low", _day(S.t(t.k), asof))
    bits = []
    fw = _flip_words(x, S, k)
    if fw:
        bits.append(fw)
    if x.broke is not None and "broken-high" in x.tags:
        bits.append("old resistance, cleared on %s" % _day(S.t(x.broke), asof))
    elif x.broke is not None and "broken-low" in x.tags:
        bits.append("old support, lost on %s" % _day(S.t(x.broke), asof))
    elif not fw and _crossed_words(x, S, k):
        bits.append(_crossed_words(x, S, k))
    ew = _ext_words(x, S, k, start)
    if ew:
        bits.append(ew)
    elif "structure-high" in x.tags:
        bits.append("the last swing high, not yet cleared")
    elif "structure-low" in x.tags:
        bits.append("the last swing low, still holding")
    lo, hi = x.band
    if lo <= S.c[k] <= hi and hi > lo:
        bits.append("price is testing it now")
    while True:
        txt = "; ".join([head] + bits) + "."
        if len(txt) <= K.HOVER_TEXT_MAX or not bits:
            return txt[:K.HOVER_TEXT_MAX]
        bits.pop()


def to_mark(x: Level, S: C.Series, k: int, start: int, priority: int) -> dict:
    """One drawn level as a v6 Mark: `level` (a line) or `band` (a zone; fill from the latest test episode, C7)."""
    role = "support" if x.role == "S" else "resistance"
    lo, hi = x.band
    zone = C.rp(hi) > C.rp(lo)              # tick-aware: a zone whose ends print the same is a line
    label = C.sr_label(role, lo, hi) if zone else C.sr_label(role, x.price)
    if len(label) > C.LABEL_MAX:            # very high prices: the zone is drawn, the tag carries the centre
        label = C.sr_label(role, x.price)
    tests = sorted(x.tests, key=lambda t: t.k)
    last = tests[-1]
    word = "Support" if role == "support" else "Resistance"
    title = "%s %s" % (word, label[2:])
    near = (hi if role == "support" else lo) if zone else x.price
    detail = {"tests": [S.t(t.k) for t in tests], "flip": x.flip, "tags": sorted(x.tags),
              "strength": round(x.score, 2), "near": C.rp(near)}
    if x.members:
        detail["members"] = [C.rp(p) for p in x.members]
    if x.sticky:
        detail["held_over"] = True
    common = dict(priority=priority, hover_title=title, hover_text=_hover_text(x, S, k, start), detail=detail,
                  d0=S.t(tests[0].k))
    if zone:
        return K.mark("sr", "band", role, label, anchors=(C.rp(lo),), price=x.price, lo=lo, hi=hi,
                      d_fill=S.t(x.ep0.get(last.key, last.k)), **common)
    return K.mark("sr", "level", role, label, anchors=(C.rp(x.price),), price=x.price, **common)


def find(S: C.Series, ctx: Optional[C.Ctx] = None, prev: Optional[list] = None) -> dict:
    """The S/R area: 0-4 marks (at most 2 a side), nearest first per side."""
    k = S.n - 1
    out = {"marks": [], "note": None, "card": None, "now": None}
    if S.n < MIN_BARS:
        return out
    if MEMORY_DEEP and prev is None and ctx is not None and ctx.is_prev and S.n - 1 >= MIN_BARS:
        # The composer's yesterday run carries its own one-step memory, so `prev` today is what was SHOWN yesterday
        # (as near as one extra run gets), not yesterday's memoryless answer. Bridges one-day flickers (lab:
        # scratch/sr/v6_stability.py). Stateless and bounded: this inner run gets no ctx, so it recurses no further.
        prev = find(C.build(S.bars[:-1]))["marks"]
    lv, a = levels(S, prev, k)
    if not lv:
        return out
    start = split_start(S, k)
    close = S.c[k]
    marks = []
    for side in ("S", "R"):
        mine = sorted((x for x in lv if x.role == side), key=lambda x: abs(x.price - close))
        for i, x in enumerate(mine):
            marks.append(to_mark(x, S, k, start, PRIORITY_NEAR if i == 0 else PRIORITY_SECOND))
    seen = set()
    uniq = []
    for m in marks:                          # two marks cannot share an id (same rounded price): keep the first
        if m["id"] not in seen:
            seen.add(m["id"])
            uniq.append(m)
    out["marks"] = uniq
    return out
