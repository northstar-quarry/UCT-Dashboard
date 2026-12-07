"""Chart IQ v6, area `gap`: the few unfilled gaps a gap trader would shade by hand.

Port of the reviewed prototype (lab `scratch/gap/gaps_proto.py`) with the veteran-review fixes R1-R5 written in, and the
BUILD-PLAN rulings for this area (U1, C6, C7, C10, D4). What it does, in order:

  1. DETECT  a gap up is a session whose whole range sits above the prior CLOSE (low > prior close). Its zone runs from
             the prior close (the fill price) to the gap-day low. A gap down mirrors it. A session that only OPENED away and
             traded back through the prior close leaves no zone and is not drawn here (that is the candle layer's).
  2. TRACK   later bars shrink the zone by their wicks; the unfilled remainder is what is drawn. Filled = a print at or
             through the prior close, or a sliver left. A test that CLOSES back outside the zone is a hold.
  3. CLASS   earnings (confirmed report date only) > power > breakaway (needs volume, R2) > exhaustion > large > runaway >
             common. Only earnings, power, breakaway/breakdown and island are NAMED on the chart (R4).
  4. SELECT  per side of price: the nearest qualifying gap, then major gaps, then at most one ordinary gap close by; at most
             2 per side (a 3rd only an event gap), at most 3 in all (D4: farthest dropped first, zones within 1 ATR of
             the farthest tie and the weakest goes), never overlapping. A gap beyond 20% of price must be a recent
             event gap with half its zone left (R3). A thin event-gap sliver touching a zone twice its height is folded
             into that zone's mark (detail.joins + hover) instead of stacking a second label on one hole.
  5. MARK    one `band` per gap: lo/hi = the unfilled remainder, d0 = the gap day, label "<word> M/D". Two adjacent
             ordinary zones on one side share one label "Gaps M/D + M/D" (R5). No tag-column entry (C7).

Pure: reads only `S` (bars up to the as-of bar) and `ctx`. The one input from outside the bars is the list of CONFIRMED
report dates, routed in by the caller as `ctx.opts["earnings"]`; without it no gap is called an earnings gap (the size and
volume of such a gap make it a power gap instead, which is still the right mark).
"""
from __future__ import annotations

import bisect
from dataclasses import dataclass, field
from typing import Optional

from . import common as C
from . import contract as K

AREA = "gap"

# ---- detect / track ---------------------------------------------------------------------------------------------------
MIN_PCT = 0.75          # a zone is >= 0.75% of the prior close ...
MIN_ATR = 0.20          # ... and >= 0.2 ATR tall (the PRIOR bar's ATR: a gap inflates its own)
SLIVER = 0.15           # a remainder <= 15% of the zone and < 0.15 ATR counts as filled
LOOKBACK = 250          # gaps of the last year

# ---- classify ---------------------------------------------------------------------------------------------------------
ER_OPEN_PCT, ER_VM = 3.0, 2.0       # earnings: opened >= 3% away or traded >= 2x volume, on the report's reaction session
POWER_PCT, POWER_VOL = 4.0, 2.0     # power: opened >= 4% away on >= 2x the 50-day average volume
BREAK_LOOK = 20         # breakaway: clears the highest high (lowest low) of the prior 20 sessions ...
BREAK_RUN = 0.15        # ... which had not already run > 15% that way ...
BREAK_VM = 1.5          # ... on >= 1.5x volume (R2)
EXT_ATR = 5.0           # exhaustion: prior close >= 5 ATR beyond the 50-day, and filled within 5 sessions or faded
EXH_FILL = 5
LARGE_PCT, LARGE_ATR = 4.0, 1.0     # large: opened >= 4% and >= 1 ATR away ...
VOL_PCT, VOL_VM = 2.0, 2.0          # ... or >= 2% away on >= 2x volume
VM_LOOK, VM_MIN = 50, 10            # volume multiple: prior 50 sessions; IPO fallback needs >= 10 (R1)
SLOPE_BARS = 10         # runaway: the 50-day sloping the gap's way over 10 sessions

# ---- islands ----------------------------------------------------------------------------------------------------------
ISLAND_MAX = 10         # gap A, <= 10 sessions beyond it at a 20-session extreme, then gap B back over the same prices
ISLAND_EXTREME = 20
SUSPECT_MOVE = 0.10     # data guard: a ONE-bar island whose move in and jump out are both > 10% ...
SUSPECT_VM = 1.0        # ... is drawn only when both bars traded at least average volume (a bad print rarely does)

# ---- select -----------------------------------------------------------------------------------------------------------
NEAR_PCT = 0.40         # nothing beyond 40% of price
SECOND_PCT = 0.20       # slots 2-3: a major gap within 20% of price ...
MAJOR_REM = 0.5         # ... or, beyond it, an event gap with >= half its zone unfilled ...
FAR_AGE = 120           # ... and no older than 120 sessions (R3)
ORD_PCT = 0.10          # at most one ordinary gap, within 10% of price
IN_PLAY_ATR = 2.0       # slot 1 falls back to any tall open gap within 2 ATR of price
HELD_LOOK = 20          # proven: a test that closed back outside the zone in the last 20 sessions
MIN_REM_ATR, MIN_REM_PCT = 0.4, 2.0      # an old gap's remainder: >= 0.4 ATR or >= 2% of price
FRESH_REM_ATR, FRESH_REM_PCT = 0.2, 1.0  # a major or fresh gap's: >= 0.2 ATR or >= 1% of price
OLD_SMALL_ATR = 0.75    # an old ordinary gap must have been >= 0.75 ATR tall on its day
FRESH = 10              # a gap <= 10 sessions old is fresh
PER_SIDE, PER_SIDE_EVENT = 2, 3          # per side; the 3rd only for an event gap
CAP = 3                 # D4: at most 3 gap bands per chart
MERGE_ATR = 0.5         # R5: same-side ordinary zones closer than 0.5 ATR share one label; a thin event-gap sliver
                        # touching a zone twice its height is folded into it (one hole, one mark)
ABSORB_EDGE_ATR = 0.2   # ... "that close" = edges under 0.2 ATR apart: touching (APP 11/23 sits 0.38 ATR clear of 11/5: two)
TIE_ATR = 1.0           # D4 cap: zones within 1 ATR of the farthest count as equally far; the weakest is dropped
RECENT_FILL = 5         # card: a major gap filled in the last 5 sessions

CLASS_RANK = {"earnings": 6, "power": 5, "breakaway": 4, "exhaustion": 3, "large": 3, "runaway": 1, "common": 0}
MAJOR = ("earnings", "power", "breakaway", "large")
EVENT = ("earnings", "power", "breakaway")          # named events: a 3rd slot, the far-gap pass, never share a label

PRIORITY_FIRST = 70     # each side's nearest gap
PRIORITY_REST = 60      # the others, minus 5 per step of distance rank (C8 drops the farthest gap first)


@dataclass
class Gap:
    k: int                      # gap-day index
    up: bool
    bot: float                  # unfilled remainder
    top: float
    orig_bot: float
    orig_top: float
    fill: float                 # the prior close: where the gap fills
    true_gap: bool              # the range also cleared the prior bar's high (up) / low (down)
    open_pct: float             # gap-day open vs the prior close, %
    vm: float                   # gap-day volume / average volume (0.0 when the history is too short to say)
    cls: str = "common"
    state: str = "open"         # open | partial | filled
    filled_k: Optional[int] = None
    tests: list = field(default_factory=list)       # [(j, held)]: bars that traded into it; held = closed back outside
    score: float = 0.0
    island_k: Optional[int] = None                  # this gap closes an island opened by the gap on bar island_k
    suspect: bool = False                           # data guard failed: not drawn
    joins: list = field(default_factory=list)       # thin gaps touching this zone, folded into its mark (_absorbs)


# ---- 1+2: detect and track --------------------------------------------------------------------------------------------

def volume_mult(S: C.Series, k: int) -> float:
    """Bar k's volume over the 50-day average of the sessions before it. While that average is warming up (an IPO's first
    50 sessions) use every prior session except the first (the IPO day), once 10 exist (R1). 0.0 = not enough history."""
    if k >= VM_LOOK:
        return C.vol_mult(S, k, VM_LOOK, VM_MIN) or 0.0
    xs = [x for x in S.v[1:k] if x > 0]
    return S.v[k] / (sum(xs) / len(xs)) if len(xs) >= VM_MIN else 0.0


def detect(S: C.Series, start: int = 1) -> list:
    out = []
    for k in range(max(1, start), S.n):
        pc = S.c[k - 1]
        up, dn = S.l[k] > pc, S.h[k] < pc
        if not (up or dn):
            continue
        bot, top = (pc, S.l[k]) if up else (S.h[k], pc)
        if 100 * (top - bot) / pc < MIN_PCT or (top - bot) < MIN_ATR * C.atr_prior(S, k):
            continue
        g = Gap(k, up, bot, top, bot, top, pc, (S.l[k] > S.h[k - 1]) if up else (S.h[k] < S.l[k - 1]),
                100 * (S.o[k] / pc - 1), volume_mult(S, k))
        out.append(track(S, g))
    return out


def track(S: C.Series, g: Gap) -> Gap:
    """Shrink the zone by every later wick that trades into it; a test is a HOLD when that bar closed back outside the
    edge it found (a close inside the zone is a gap being filled, not a gap holding)."""
    for j in range(g.k + 1, S.n):
        if g.up and S.l[j] < g.top:
            g.tests.append((j, S.c[j] >= g.top))
            g.top, g.state = max(g.bot, S.l[j]), "partial"
        elif not g.up and S.h[j] > g.bot:
            g.tests.append((j, S.c[j] <= g.bot))
            g.bot, g.state = min(g.top, S.h[j]), "partial"
        if g.top <= g.bot or g.top - g.bot <= min(SLIVER * (g.orig_top - g.orig_bot), SLIVER * S.atr[j]):
            g.state, g.filled_k = "filled", j
            break
    return g


# ---- 3: classify ------------------------------------------------------------------------------------------------------

def earnings_sessions(S: C.Series, earnings) -> list:
    """Confirmed report dates -> the sessions that can carry the reaction, one list per report. Each item is a date
    ('YYYY-MM-DD') or {"date", "timing": "bmo"|"amc"|None}: before the open = that session, after the close = the next,
    unknown = either (the bigger opening wins). A date that is not a session reacts on the next session."""
    dates = [b["t"] for b in S.bars]
    out = []
    for e in earnings or ():
        d, timing = (e.get("date"), e.get("timing")) if isinstance(e, dict) else (e, None)
        if not isinstance(d, str) or len(d) < 10:
            continue
        s = bisect.bisect_left(dates, d[:10])
        on_session = s < len(dates) and dates[s] == d[:10]
        if timing == "bmo" or not on_session:
            win = [s]
        elif timing == "amc":
            win = [s + 1]
        else:
            win = [s, s + 1]
        win = [j for j in win if 1 <= j < S.n]
        if win:
            out.append(win)
    return out


def _open_gap(S: C.Series, j: int) -> float:
    return abs(S.o[j] / S.c[j - 1] - 1)


def classify(S: C.Series, g: Gap, er_windows=()) -> Gap:
    k, sgn = g.k, (1 if g.up else -1)
    if abs(g.open_pct) >= ER_OPEN_PCT or g.vm >= ER_VM:
        for win in er_windows:
            if k in win and all(_open_gap(S, k) >= _open_gap(S, j) for j in win):
                g.cls = "earnings"
                return g
    a = C.atr_prior(S, k)
    if abs(g.open_pct) >= POWER_PCT and g.vm >= POWER_VOL:
        g.cls = "power"
        return g
    lo = max(0, k - BREAK_LOOK)
    if k - lo >= 10 and g.vm >= BREAK_VM:
        run = S.c[k - 1] / S.c[lo] - 1
        if (g.up and S.l[k] > max(S.h[lo:k]) and run < BREAK_RUN) or \
                (not g.up and S.h[k] < min(S.l[lo:k]) and run > -BREAK_RUN):
            g.cls = "breakaway"
            return g
    s50, s50p = S.s50[k - 1], S.s50[max(0, k - 1 - SLOPE_BARS)]
    if s50 and s50p:
        ext = sgn * (S.c[k - 1] - s50) / a
        quick = g.filled_k is not None and g.filled_k - k <= EXH_FILL
        faded = sgn * (S.c[k] - S.o[k]) < 0 and abs(S.c[k] - S.o[k]) > 0.5 * (S.h[k] - S.l[k])
        if ext >= EXT_ATR and (quick or faded):
            g.cls = "exhaustion"
            return g
    if (abs(g.open_pct) >= LARGE_PCT and abs(S.o[k] - S.c[k - 1]) >= LARGE_ATR * a) or \
            (abs(g.open_pct) >= VOL_PCT and g.vm >= VOL_VM):
        g.cls = "large"
        return g
    if s50 and s50p and sgn * (S.c[k - 1] - s50) > 0 and sgn * (s50 - s50p) > 0:
        g.cls = "runaway"
        return g
    g.cls = "common"
    return g


def islands(S: C.Series, gaps: list) -> list:
    """Gap B closes an island when an earlier opposite gap A (<= 10 sessions before) left bars that all traded beyond A's
    prior close, made the 20-session extreme (a reversal, not a pause in a slide), and B jumps back over A's prices.
    Data guard (BUILD-PLAN U1, gap.md risk 2): a one-bar island whose move in and jump out are both over 10% is a possible
    bad print; it is kept only when both bars traded at least average volume."""
    for i, b in enumerate(gaps):
        for a in reversed(gaps[:i]):
            if b.k - a.k > ISLAND_MAX:
                break
            if a.up == b.up or a.island_k is not None:
                continue
            isl = range(a.k, b.k)
            if a.up:
                ok = min(S.l[j] for j in isl) > a.orig_bot
            else:
                ok = max(S.h[j] for j in isl) < a.orig_top
            lo = max(0, a.k - ISLAND_EXTREME)
            extreme = (max(S.h[j] for j in isl) >= max(S.h[lo:b.k]) if a.up
                       else min(S.l[j] for j in isl) <= min(S.l[lo:b.k]))
            if ok and extreme and b.orig_bot <= a.orig_top and b.orig_top >= a.orig_bot:
                b.island_k = a.k
                if b.k - a.k == 1:
                    move_in = abs(S.c[a.k] / a.fill - 1)
                    jump_out = abs(S.o[b.k] / S.c[a.k] - 1)
                    if move_in > SUSPECT_MOVE and jump_out > SUSPECT_MOVE and \
                            (volume_mult(S, a.k) < SUSPECT_VM or b.vm < SUSPECT_VM):
                        a.suspect = b.suspect = True
                break
    return gaps


# ---- 4: select --------------------------------------------------------------------------------------------------------

def near(g: Gap, price: float) -> float:
    """Distance from price to the zone's near edge (0 when price is inside it)."""
    return (price - g.top) if g.top <= price else (g.bot - price) if g.bot >= price else 0.0


def side(g: Gap, price: float) -> str:
    if g.top <= price:
        return "support"
    if g.bot >= price:
        return "resistance"
    return "support" if g.up else "resistance"      # price inside: an up gap is support being tested


def score(S: C.Series, g: Gap, k: int, price: float) -> float:
    """Ranking only, never shown."""
    a = S.atr[k]
    return round(2.0 * CLASS_RANK[g.cls] + 0.5 * min((g.top - g.bot) / a, 4) + 0.3 * min(g.vm, 5) - (k - g.k) / 120.0
                 - 0.3 * near(g, price) / a, 3)


def _tall(g: Gap, a: float, price: float, floor_atr: float, floor_pct: float) -> bool:
    return (g.top - g.bot) >= floor_atr * a or 100 * (g.top - g.bot) / price >= floor_pct


def proven(g: Gap, k: int) -> bool:
    return any(held and j >= k - HELD_LOOK for j, held in g.tests)


def qualifies(S: C.Series, g: Gap, k: int, price: float) -> bool:
    a = S.atr[k]
    if g.cls in MAJOR or k - g.k <= FRESH:
        return _tall(g, a, price, FRESH_REM_ATR, FRESH_REM_PCT)
    if proven(g, k):
        return (g.top - g.bot) >= FRESH_REM_ATR * a
    if g.cls == "common" or (g.orig_top - g.orig_bot) < OLD_SMALL_ATR * S.atr[g.k - 1]:
        return False                                  # an old small gap: the market has moved on
    return _tall(g, a, price, MIN_REM_ATR, MIN_REM_PCT)


def far_ok(g: Gap, k: int, price: float) -> bool:
    """R3: a gap beyond 20% of price is drawn only as a recent event gap with at least half its zone unfilled."""
    if near(g, price) / price <= SECOND_PCT:
        return True
    return (g.cls in EVENT and k - g.k <= FAR_AGE
            and (g.top - g.bot) >= MAJOR_REM * (g.orig_top - g.orig_bot))


def _apart(g: Gap, p: Gap) -> bool:
    return g.bot >= p.top or p.bot >= g.top


def _absorbs(big: Gap, small: Gap, a: float) -> bool:
    """`small` is a thin remainder (< 0.5 ATR) touching `big` (edges < 0.2 ATR apart), at most half its height, and
    the two cannot share a label (one is an event or island gap, R5). A trader sees one hole there, not two: only the big
    zone is drawn (HONA-type: a 1.6-point power-gap sliver stacked under a 26-point power gap, two labels on one hole)."""
    if big is small or not _apart(big, small):
        return False
    hb, hs = big.top - big.bot, small.top - small.bot
    edge = max(big.bot, small.bot) - min(big.top, small.top)
    shareable = all(x.cls not in EVENT and x.island_k is None for x in (big, small))
    return not shareable and hs < MERGE_ATR * a and hs <= 0.5 * hb and edge < ABSORB_EDGE_ATR * a


def select(S: C.Series, gaps: list, k: Optional[int] = None) -> list:
    """The gaps to draw, most important first (each side's nearest, then the rest nearest first), at most CAP."""
    k = S.n - 1 if k is None else k
    price, a = S.c[k], S.atr[k]
    live = [g for g in gaps if g.state != "filled" and not g.suspect and g.k >= k - LOOKBACK
            and near(g, price) / price <= NEAR_PCT and far_ok(g, k, price)]
    for g in live:
        g.score = score(S, g, k, price)
        g.joins = []
    firsts, rest_all = [], []
    for sd in ("support", "resistance"):
        mine = []
        cand = sorted((g for g in live if side(g, price) == sd), key=lambda g: (near(g, price), -g.k))
        first = next((g for g in cand if qualifies(S, g, k, price)), None)
        if first is None or near(first, price) > IN_PLAY_ATR * a:
            first = next((g for g in cand if near(g, price) <= IN_PLAY_ATR * a
                          and _tall(g, a, price, MIN_REM_ATR, MIN_REM_PCT)), first)
        if first is not None:
            mine.append(first)
        rest = [g for g in cand if g is not first and qualifies(S, g, k, price) and (
                near(g, price) / price <= (SECOND_PCT if g.cls in MAJOR else ORD_PCT)
                or (g.cls in MAJOR and (g.top - g.bot) >= MAJOR_REM * (g.orig_top - g.orig_bot)))]
        ordinary = 0
        for g in sorted(rest, key=lambda g: (g.cls not in MAJOR, near(g, price) / price > SECOND_PCT, -g.score)):
            sliver = next((p for p in mine if _absorbs(g, p, a)), None)
            if sliver is not None:                    # g is the big zone a picked sliver sits against: g replaces it
                if all(_apart(g, p) for p in mine if p is not sliver):
                    mine[mine.index(sliver)] = g
                    g.joins.append(sliver)
                    ordinary += (g.cls not in MAJOR) - (sliver.cls not in MAJOR)
                continue
            if len(mine) >= (PER_SIDE_EVENT if g.cls in EVENT else PER_SIDE):
                continue
            if g.cls not in MAJOR and ordinary >= 1:
                continue
            big = next((p for p in mine if _absorbs(p, g, a)), None)
            if big is not None:                       # g is a sliver against a picked zone: one hole, one mark
                big.joins.append(g)
                continue
            if all(_apart(g, p) for p in mine):
                mine.append(g)
                ordinary += g.cls not in MAJOR
        mine.sort(key=lambda g: near(g, price))       # the side's first is its nearest drawn zone
        firsts += mine[:1]
        rest_all += mine[1:]
    firsts.sort(key=lambda g: near(g, price))
    rest_all.sort(key=lambda g: (near(g, price), -g.score))
    while rest_all and len(firsts) + len(rest_all) > CAP:
        # D4: the farthest goes first; zones within 1 ATR of the farthest count as tied, and the weakest of them goes
        # (else a sliver a hair nearer evicts a big event gap, and the mark flickers as price moves a few cents)
        far = near(rest_all[-1], price)
        tied = [g for g in rest_all if far - near(g, price) < TIE_ATR * a]
        rest_all.remove(min(tied, key=lambda g: (g.score, -near(g, price))))
    return firsts + rest_all


def recent_fills(S: C.Series, gaps: list, k: Optional[int] = None) -> list:
    k = S.n - 1 if k is None else k
    return [g for g in gaps if g.state == "filled" and g.filled_k >= k - RECENT_FILL and g.cls in MAJOR]


# ---- 5: words and marks -----------------------------------------------------------------------------------------------

def chart_word(g: Gap) -> str:
    """The closed-vocabulary word (C10): only what the bars settle is named (R4)."""
    if g.cls == "earnings":
        return "Earnings gap"
    if g.cls == "power":
        return "Power gap"
    if g.cls == "breakaway":
        return "Breakaway gap" if g.up else "Breakdown gap"
    if g.island_k is not None:
        return "Island"
    return "Gap"


_LONG_UP = {"earnings": "Earnings gap", "power": "Power gap", "breakaway": "Breakaway gap"}
_LONG_DN = {"earnings": "Earnings gap down", "power": "Power gap down", "breakaway": "Breakdown gap"}


def long_name(g: Gap) -> str:
    """The hover / card name: direction spelled out, the island named."""
    if g.island_k is not None and g.cls not in EVENT:
        return "Island reversal"
    name = (_LONG_UP if g.up else _LONG_DN).get(g.cls) or ("Gap up" if g.up else "Gap down")
    return name


_CLS_NOTE = {"runaway": "In the direction of the 50-day.", "exhaustion": "After a long extended run.",
             "large": None, "common": None}


def hover(S: C.Series, g: Gap, asof: str) -> tuple:
    d = S.t(g.k)
    title = "%s %s" % (long_name(g), C.md(d, ref=asof))
    if g.island_k is not None and g.cls in EVENT:
        title += " · island"
    parts = ["Opened %+.1f%%%s." % (g.open_pct, " on %.1fx volume" % g.vm if g.vm else "")]
    if g.state == "open":
        parts.append("Gap %s–%s, untouched." % (C.px(g.orig_bot), C.px(g.orig_top)))
    else:
        parts.append("Gap %s–%s, partly filled; %s–%s left." % (C.px(g.orig_bot), C.px(g.orig_top), C.px(g.bot),
                                                              C.px(g.top)))
    for j in g.joins:
        parts.append("Touches the %s gap at %s–%s." % (C.md(S.t(j.k), ref=asof), C.px(j.bot), C.px(j.top)))
    parts.append("Fills at %s." % C.px(g.fill))
    if g.island_k is not None:
        parts.append("Island from %s." % C.md(S.t(g.island_k), ref=asof))
    elif _CLS_NOTE.get(g.cls):
        parts.append(_CLS_NOTE[g.cls])
    text = " ".join(parts)
    while len(text) > K.HOVER_TEXT_MAX and len(parts) > 2:
        parts.pop()
        text = " ".join(parts)
    return title[:K.HOVER_TITLE_MAX], text[:K.HOVER_TEXT_MAX]


def shared_labels(S: C.Series, picked: list, atr: float, price: float) -> dict:
    """R5: two same-side zones less than 0.5 ATR apart, neither an event nor an island gap, share one label
    'Gaps M/D + M/D' (dates ascending). Pairs only (the label names two dates). -> {id(gap): (label, printer)}."""
    out = {}
    plain = [g for g in picked if g.cls not in EVENT and g.island_k is None]
    for i, g in enumerate(plain):
        if id(g) in out:
            continue
        for h in plain[i + 1:]:
            if id(h) in out or side(g, price) != side(h, price):
                continue
            gapd = max(g.bot, h.bot) - min(g.top, h.top)       # edge to edge (zones never overlap)
            if gapd < MERGE_ATR * atr:
                a, b = sorted((g, h), key=lambda x: x.k)
                lab = C.gaps_label(S.t(a.k), S.t(b.k))
                out[id(a)], out[id(b)] = (lab, a), (lab, a)
                break
    return out


def to_mark(S: C.Series, ctx: C.Ctx, g: Gap, priority: int, shared=None) -> dict:
    price = ctx.close
    d = S.t(g.k)
    label = shared[0] if shared else C.gap_label(chart_word(g), d)
    title, text = hover(S, g, ctx.asof)
    detail = {
        "fill_target": C.rp(g.fill), "orig": [C.rp(g.orig_bot), C.rp(g.orig_top)], "dir": "up" if g.up else "down",
        "cls": g.cls, "state": g.state, "true_gap": g.true_gap,
        "island_from": S.t(g.island_k) if g.island_k is not None else None,
        "open_pct": round(g.open_pct, 1), "vm": round(g.vm, 1), "tests": len(g.tests),
        "held": [S.t(j) for j, h in g.tests if h][-3:],
        "joins": [{"date": S.t(j.k), "lo": C.rp(j.bot), "hi": C.rp(j.top)} for j in g.joins],
        "show_label": True,
    }
    if shared:
        printer = shared[1]
        detail["label_shared_with"] = C.mark_id(AREA, S.t(printer.k)) if printer is not g else None
        detail["show_label"] = printer is g
    return K.mark(AREA, "band", side(g, price), label, anchors=(d,), lo=g.bot, hi=g.top, d0=d, priority=priority,
                  status="active" if g.state == "open" else "partial", hover_title=title, hover_text=text,
                  detail=detail)


def analyze(S: C.Series, ctx: C.Ctx) -> tuple:
    """(all gaps in the lookback, the picked gaps in draw-rank order). For the lab and tests."""
    k = ctx.k
    ers = earnings_sessions(S, (ctx.opts or {}).get("earnings"))
    gaps = [classify(S, g, ers) for g in detect(S, start=max(1, k - LOOKBACK))]
    islands(S, gaps)
    return gaps, select(S, gaps, k)


def find(S: C.Series, ctx: C.Ctx, prev=None) -> dict:
    if S.n < C.FLOORS[AREA]:
        return {"marks": [], "note": None, "card": None, "now": None}
    gaps, picked = analyze(S, ctx)
    price = ctx.close
    shared = shared_labels(S, picked, S.atr[ctx.k], price)
    first_ids = set()
    for sd in ("support", "resistance"):
        g = next((g for g in picked if side(g, price) == sd), None)
        if g is not None:
            first_ids.add(id(g))
    marks, step = [], 0
    for g in picked:
        if id(g) in first_ids:
            pr = PRIORITY_FIRST
        else:
            pr = max(1, PRIORITY_REST - 5 * step)
            step += 1
        marks.append(to_mark(S, ctx, g, pr, shared.get(id(g))))
    marks.sort(key=lambda m: m["d0"])
    fills = ["%s %s filled on %s" % (long_name(g), C.md(S.t(g.k), ref=ctx.asof), C.md(S.t(g.filled_k), ref=ctx.asof))
             for g in recent_fills(S, gaps, ctx.k)]
    return {"marks": marks, "note": None, "card": {"gap_fills": fills} if fills else None, "now": None}
