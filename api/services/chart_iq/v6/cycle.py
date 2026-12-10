"""Chart IQ v7, area `cycle`: Oliver Kell's cycle of price action on the 10 and 20 EMA, marked the way a trader marks it
by hand. Spec: lab/chart_iq_rebuild/v7/specs/cycle.md (fix round 1: section 5).

The cycle, in order:

    down phase   Bear crossback (x n: rallies into the falling EMAs fail) ... Reversal ext. (capitulation low)
    turn up      Wedge pop (the first decisive close back over the 10/20 EMA, or a gap over them)
    up phase     EMA crossback (x n: pullbacks to the EMAs that hold) / Base n' break (x n) -> Exhaustion ext.
    turn down    Wedge drop (the first decisive close back under the 10/20 EMA) -> the next down phase

HOW:

  * ONE causal walk over every bar the loader gives (up to five years), bar by bar, in a two-state machine (up / down
    phase). Every decision at bar k reads bars 0..k only. A stage is PRINTED at the bar that defines it (the low, the
    high, the pop or the break bar) from the bar that CONFIRMS it, and is never moved or removed afterwards (a later
    session may only mark a reversal / exhaustion extreme as exceeded: status "broken", hollow).
  * A turn (pop / drop) is pending for two closes (undone by a close under the pop bar's low / back over both EMAs).
    It is DRAWN once the phase it opens is real (8+ bars old, a close 1 ATR past the 10 EMA, the EMAs stacked its way
    for 5 bars and the 20 EMA sloping its way), and only if the last drawn turn was the other kind. A turn undone before
    its phase is real is a failed turn: the interrupted real phase resumes (an undercut and reclaim inside an up trend
    is not a drop + a pop). The stages of a phase that is not real yet are HELD and printed only once it is real, so no
    up-phase stage ever lands inside a down phase. When a turn is taken back and then comes again without the phase
    having made a new extreme in between, the turn is dated at its FIRST decisive close.
  * Flat, tangled EMAs (a range): a turn needs a close through the range, not an EMA cross.
  * Up phase: a crossback on EVERY pullback to the 10/20 EMA that holds and is reclaimed (8+ bars apart, each after a
    fresh push away; an undercut of the 20 that is reclaimed at once still counts); a base n' break over any 5-40 bar
    base whose EMAs caught up (a gap out of the base counts); an exhaustion extension at a stretched high (the first of
    a phase needs a big stretch) and, when the wedge drop comes, at the top of the leg if nothing marked it.
  * Down phase: a bear crossback on every failed rally into the falling EMAs (8+ bars apart, max 3); a reversal
    extension at a stretched low, and a lower low that undercuts it qualifies again (the old one shows as failed); the
    leg's low is marked when the wedge pop comes if nothing marked it.
  * NOW (cycle_now) is the stage on the last bar in plain words, including a turn that failed in the last few days.
  * v8 (sparse, lab/chart_iq_rebuild/v8/specs/cycle.md): the chart draws the live leg and the one before it (from the
    second-last printed turn with the extreme that paired with it; at most SHOW_MAX), continuation stages on the live leg
    only (its latest SEC_MAX), an undercut extreme only until a later one of its kind is drawn; plus the stage FORMING at
    the right edge, hollow (status pending / forming): a pop / drop the day after, a turn whose phase is not real yet, a
    base n' break waiting for its closes, a pullback to the rising 10/20 EMA that holds. Forming marks are never printed
    stages: they vanish if they fail, and keep their id when they print.
  * v8 fix 2 (judge 12/07): (a) a turn taken back before its phase is real prints the real phase's continuation stage
    (a reclaimed drop = an undercut EMA crossback at the dip low; a failed pop = a bear crossback at the rally high), and
    NOW names that drawn stage instead of "Failed drop" / "Failed pop"; (b) nothing older than HIST_BARS, continuation
    stages only SEC_RECENT old; (c) the live leg's real high / low (the team's "Hi:" / "Lo:") is marked when no stage sits
    on it, replacing an undercut / exceeded extreme; (d) a 10/20 EMA down phase above a rising 50 SMA reads "Pullback in
    uptrend" (neutral) and draws no forming drop; (e) a stage named by NOW is drawn on its bar; (f) cycle_now.legs gives
    the client the phase band from the walk's phases.

ATR (Wilder 14) is internal only. Member text says "% over the 10 EMA" and "a close under X ends it" (BUILD-PLAN 1.4).
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Optional

from . import common as C
from . import contract as K

# ---- knobs (in ATR = Wilder 14 unless said; reasons in the spec) ---------------------------------------------------------
START = 20              # first bar the walk reads (EMA20 seed)
MIN_BARS = C.FLOORS["cycle"]   # 60: no cycle read on less history
AWAY_ATR = 1.0          # a phase is real once a close got this far from the 10 EMA (over in an up phase, under in a down)
AWAY_PCT = 0.055        # ... or this far in percent, whichever is less (a blow-off inflates the ATR: CRWV Aug-Sep)
REAL_STACK = 5          # ... the 10 EMA sat on the phase's side of the 20 for this many bars ...
REAL_AGE = 8            # ... the phase is at least this many bars old ...
SLOPE_BARS = 5          # ... and the 20 EMA is higher (lower) than this many bars ago
TOUCH_ATR = 0.25        # "tagged the 10 EMA": the low within this over it (high within this under it in a down phase)
POP_CLEAR = 0.05        # wedge pop: close this far over the higher of the 10/20 EMA ...
POP_HIGHS = 3           # ... and over the highs of the last 3 bars (it clears the wedge), upper half of its range
GAP_POP_VOL = 1.5       # ... or a gap open over both EMAs and the last 3 highs, on 1.5x volume, closing over the EMAs
DROP_CLEAR = 0.10       # wedge drop: close this far under the lower EMA, and under the last 3 lows or a 2nd close under
TURN_CONFIRM = 2        # a pop / drop is confirmed by this many later closes that do not undo it
ORIGIN_BARS = 15        # a retaken turn is dated at its first attempt when that came at most this many bars before
FLAT_LOOK = 20          # a range: over the last 20 bars ...
FLAT_TANGLED = 14       # ... the 10/20 EMA were within FLAT_SPREAD of each other on 14 ...
FLAT_SPREAD = 0.5
FLAT_SLOPE = 1.0        # ... and the 20 EMA moved less than this over 10 bars
RANGE_BARS = 15         # in a range a pop must close over the 15-bar high (a drop under the 15-bar low)
REV_ATR = 2.0           # reversal extension: the low this far under the 10 EMA ...
REV_RETEST_ATR = 1.5    # ... (a lower low within RETEST_BARS of a printed one: this far) ...
RETEST_BARS = 20
REV_TURN = 12           # ... confirmed by a close over that bar's high within this many bars ...
REV_MIN_AGE = 8         # ... in a down phase at least this old (a stretch right after the drop is the drop) ...
REV_DEEP_ATR = 3.0      # ... unless the low is this far under the 10 EMA (a crash)
REV_MAX = 3
EXH_FIRST_ATR = 3.0     # exhaustion extension: the first of a phase needs the high this far over the 10 EMA ...
EXH_FIRST_CLOSE = 2.0   # ... and the close this far over it; a later one (a higher high) ...
EXH_ATR = 2.4           # ... this far ...
EXH_CLOSE_ATR = 1.6     # ... and this far
EXH_MIN_AGE = 8         # at least this many bars into the up phase (not the pop's own launch), at a new phase high
EXH_AFTER_BREAK = 5     # and not within 5 bars of a base n' break (a gap out of a base is a launch, not a blow-off)
EXH_FADE_ATR = 0.5      # a higher high this far over an unconfirmed extension top voids it
EXH_MAX = 2             # per up phase
LEG_ATR = 2.25          # leg top / low marked at the turn: the extreme at least this far past the 20 EMA ...
LEG_PCT = 0.08          # ... (or this far in percent, whichever is less) ...
LEG_RECENT = 25         # ... at most this many bars before the turn (an old high with a range after it is not one) ...
LEG_NEAR = 0.03         # ... and no extension printed within 3% of it
XB_TOUCH_ATR = 0.10     # a crossback low reaches the 10 EMA (within this over it)
XB_MIN_AFTER_POP = 3    # a crossback is at least this many bars after the pop
XB_HOLD_ATR = 1.25      # the crossback low holds within this under the 20 EMA (an undercut that is reclaimed counts)
XB_UNDER = 4            # at most this many decisive closes under both EMAs inside the pullback
XB_CONFIRM = 3          # after the reclaim (a close over the low bar's high and the 10 EMA), this many closes hold the EMAs
XB_SPACING = 8          # bars between two crossbacks
XB_MAX = 4              # per up phase
BASE_MIN = 5            # base n' break: a base of >= 5 bars ...
BASE_MAX = 40           # ... up to 8 weeks ...
BASE_PRE = 20           # ... that may start up to 20 bars before the pop (the base the pop came out of) ...
BASE_RANGE0 = 3.5       # ... whose range is <= (3.5 + 0.1 per bar) ATR ...
BASE_RANGE_PER = 0.10
BASE_DEPTH = 0.25       # ... and <= 25% deep ...
BASE_CATCHUP_ATR = 0.5  # ... where the EMAs caught up (some low within 0.5 ATR of the 10 EMA) ...
BASE_LOST20_ATR = 2.5   # ... with no close more than this under the 20 EMA (an undercut is allowed) ...
BASE_NEAR_HIGH = 0.97   # ... with its high within 3% of the phase high; the break closes in its upper half or gapped over
BNB_CONFIRM = 2         # a break is confirmed by 2 closes that stay over the middle of the base
BXB_MAX = 3             # bear crossbacks per down phase
BXB_FROM_LOW = 2        # the rally bar is at least this many bars after the phase low (not the low's own bounce)
BXB_SPACING = 6         # bars between two bear crossbacks
BXB_OVER_ATR = 0.3      # the rally bar may close up to this far over the higher EMA (a poke that fails is still one)
SPACING = 8             # bars between two exhaustions
HOLD = 1                # a reversal / exhaustion extreme prints once it held this many bars after the turn bar
TURN_MIN_AGE = REAL_AGE # a turn needs the phase it ends to be as old as a phase must be to be real
CAP = C.BUDGET["desktop"]["cycle"]
NEAR_BARS = 3           # two stages on one side this close are one annotation
RECENCY_W = 40          # selection over the cap: value = rank + up to this much by recency ...
BROKEN_PEN = 12         # ... less this for an extreme that was later undercut / exceeded
NOW_EXT_ATR = 2.5       # NOW: a close this far over the 10 EMA reads "extended"
NOW_FAILED_BARS = 5     # NOW: a turn taken back within this many bars is named
WIDE_EXIT_PCT = 0.15    # NOW: an exit further than this under the close is flagged
CHOP_SPREAD_ATR = 0.3
# v8 (sparse, decisive; owner 12/07: "the team draws few lines; clutter is a defect")
SHOW_MAX = 6            # drawn stages at most (the budget CAP stays the composer's ceiling)
SEC_MAX = 2             # continuation stages (crossback / base n' break / bear crossback): the live leg's latest 2 only
FORM_BARS = 3           # a forming crossback / break is drawn while its bar is at most this many sessions old
FORM_TURN_BARS = 10     # a turn waiting for its phase to become real is drawn (hollow) for at most this long (a turn
                        # that has not made its phase real in 2 weeks has stalled: PATH 12/15-1/05 2026, a flat flag)
FORM_MAX = 2            # forming marks at the right edge at most
FORM_HOLD_ATR = 0.25    # a forming crossback needs the close to hold within this under the 20 EMA
# v8 fix 2 (judge 12/07: "history beats the right edge"; "the header and the drawn marks disagree"; "a pullback inside an
# uptrend gets read as a new down leg"; "the extreme should be the actual leg high or low")
HIST_BARS = 85          # nothing older than this many sessions is drawn (the team's charts run 3-6 months)
SEC_RECENT = 30         # continuation stages only this recent (the setup a trader acts on is at the right edge)
MAJ_BARS = 70           # the major high / low of the last 70 sessions is marked (the trader's "Hi:" / "Lo:") ...
MAJ_PIVOT = 20          # ... when it is the extreme of the 20 bars before it too (not a window-edge artefact) ...
MAJ_AGE = 3             # ... at least 3 sessions old ...
MAJ_PCT = 0.08          # ... and price has since moved this far off it (or 2.5 ATR, whichever is more), or a turn followed
MAJ_ATR = 2.5
HTF_ATR = 1.5           # a pullback in an uptrend: rising 50 SMA over the 200, close at most 1.5 ATR under the 50
CHOP_BARS = 14
CHOP_LOOK = 20
CHOP_SLOPE_ATR = 0.1

REV, POP, XB, BNB, EXH, DROP, BXB = ("Reversal extension", "Wedge pop", "EMA crossback", "Base n' break",
                                     "Exhaustion extension", "Wedge drop", "Bear crossback")
BULL = (REV, POP, XB, BNB)
BEAR = (EXH, DROP, BXB)
TURNS = (POP, DROP)
LABEL = {REV: "Reversal ext.", POP: "Wedge pop", XB: "EMA crossback", BNB: "Base n' break", EXH: "Exhaustion ext.",
         DROP: "Wedge drop", BXB: "Bear crossback"}
SLUG = {REV: "reversal-ext", POP: "wedge-pop", XB: "ema-crossback", BNB: "base-n-break", EXH: "exhaustion-ext",
        DROP: "wedge-drop", BXB: "bear-crossback"}
RANK = {POP: 30, DROP: 30, REV: 24, EXH: 24, XB: 20, BNB: 18, BXB: 12}
SECONDARY = (XB, BNB, BXB)
PAIRS = ({EXH, DROP}, {REV, POP})   # the extreme and the turn after it: both drawn, a few bars apart
NOT_ENOUGH = "Not enough history"


# ---- helpers -----------------------------------------------------------------------------------------------------------------
def _hi_ema(S, k):
    return max(S.e10[k], S.e20[k])


def _lo_ema(S, k):
    return min(S.e10[k], S.e20[k])


def _upper_half(S, k):
    r = S.h[k] - S.l[k]
    return r <= 0 or (S.c[k] - S.l[k]) / r >= 0.5


def _pct(x, ref) -> str:
    v = abs(x / ref - 1.0) * 100.0 if ref else 0.0
    return ("%.1f%%" % v) if v < 10 else ("%d%%" % round(v))


def _exit(level, c) -> str:
    s = "a close under %s ends it" % C.px(level)
    if c > 0 and (c - level) / c > WIDE_EXIT_PCT:
        s += " (%s away: too wide, wait for a tighter entry)" % _pct(level, c)
    return s


def _md(S, k):
    return C.md(S.t(k))


def _vol(S, k):
    av = S.av50[k] if S.av50 else None
    return (S.v[k] / av) if av else 1.0


def _away(S, k) -> float:
    return min(AWAY_ATR * S.atr[k], AWAY_PCT * S.c[k])


def _flat(S, k) -> bool:
    """A range: the 10/20 EMA tangled on most of the last 20 bars and the 20 EMA about flat. Reads bars <= k."""
    if k < FLAT_LOOK + 10:
        return False
    a = S.atr[k]
    tangled = sum(1 for j in range(k - FLAT_LOOK + 1, k + 1) if abs(S.e10[j] - S.e20[j]) < FLAT_SPREAD * S.atr[j])
    return tangled >= FLAT_TANGLED and abs(S.e20[k] - S.e20[k - 10]) < FLAT_SLOPE * a


# ---- events and phases -------------------------------------------------------------------------------------------------------
@dataclass
class Ev:
    k: int              # the defining bar (where the mark sits)
    phase: str
    price: float
    why: str
    conf: int           # the bar that confirmed it (== k for none; it is printed from this bar on)
    ph: int = 0         # index of the phase it belongs to
    tags: dict = field(default_factory=dict)

    @property
    def bear(self):
        return self.phase in BEAR


@dataclass
class Phase:
    up: bool
    s: int              # first bar (the turn bar, or START)
    e: int              # last bar so far
    real: bool = False  # the phase became real (see the module docstring)
    turn: Optional[int] = None    # index into events of the printed pop / drop that opened it
    resumed: Optional[int] = None  # set when this phase is a resumed earlier phase (its tracker's start bar)
    turn_ev: Optional["Ev"] = None  # the pop / drop that opened it, waiting for the phase to become real to be drawn
    prev: object = None             # the tracker of the real phase this one ended (for the leg's top / low)


class _Up:
    """Stage tracking inside one up phase. feed(j) reads bars <= j only and returns the events it confirms at j."""

    def __init__(self, S, s, idx):
        self.S, self.s, self.idx = S, s, idx
        self.hi_k = s
        self.away = False       # a close AWAY_ATR over the 10 EMA since the last crossback: the next one is armed
        self.real = False
        self.stacked = 0        # bars in the phase with the 10 EMA over the 20
        self.went = False       # a close got AWAY_ATR over the 10 EMA
        self.xb = []            # crossback bars
        self.xb_cand = self.xb_rec = None
        self.xb_under = 0
        self.bnb_last = s       # the last break attempt (a new base starts after it)
        self.bnb_pend = None
        self.exh_cand = None
        self.exh_trig = None
        self.exh = []           # confirmed exhaustion bars

    @property
    def xb_done(self):
        return bool(self.xb)

    def _xb_reset(self):
        self.xb_cand = self.xb_rec = None
        self.xb_under = 0
        self.away = False

    def feed(self, j):
        S, out = self.S, []
        a = S.atr[j]
        prev_hi = S.h[self.hi_k]
        if S.h[j] > prev_hi:
            self.hi_k = j
        if S.c[j] - S.e10[j] >= _away(S, j):
            self.away = self.went = True
        self.stacked += S.e10[j] > S.e20[j]
        self.real = self.real or (self.went and self.stacked >= REAL_STACK and j - self.s >= REAL_AGE
                                  and S.e20[j] > S.e20[max(0, j - SLOPE_BARS)])
        # EMA crossback: every pullback to the 10/20 EMA after a push away that holds and is reclaimed
        last = self.xb[-1] if self.xb else None
        if (self.away and self.xb_rec is None and j - self.s >= XB_MIN_AFTER_POP and len(self.xb) < XB_MAX
                and (last is None or j - last >= XB_SPACING)):
            if S.l[j] <= S.e10[j] + XB_TOUCH_ATR * a and (self.xb_cand is None or S.l[j] < S.l[self.xb_cand]):
                self.xb_cand = j
        x = self.xb_cand
        if x is not None:
            if S.l[x] < S.e20[x] - XB_HOLD_ATR * S.atr[x]:
                self._xb_reset()                                    # broke the 20: an undercut, not a crossback
            elif self.xb_rec is not None:
                if S.c[j] < _lo_ema(S, j):
                    self._xb_reset()                                # reclaimed, then lost again: no crossback
                elif j - self.xb_rec >= XB_CONFIRM:
                    n = len(self.xb) + 1
                    out.append(Ev(x, XB, S.l[x], "%s to the 10/20 EMA (%s/%s) held at %s; reclaimed %s." % (
                        "First pullback" if n == 1 else "Pullback %d" % n, C.px(S.e10[x]), C.px(S.e20[x]),
                        C.px(S.l[x]), _md(S, self.xb_rec)), j, self.idx, {"n": n}))
                    self.xb.append(x)
                    self._xb_reset()
            elif j > x:
                if S.c[j] < _lo_ema(S, j) - DROP_CLEAR * a:
                    self.xb_under += 1
                    if self.xb_under > XB_UNDER:
                        self._xb_reset()
                elif S.c[j] > S.h[x] and S.c[j] > S.e10[j]:
                    self.xb_rec = j
        # base n' break: confirm a pending break, else look for a new one on this bar
        if self.bnb_pend is not None:
            b = self.bnb_pend
            mid = (b["pivot"] + b["lo"]) / 2.0
            if S.c[j] < mid:
                self.bnb_pend = None                                # broke back into the base: no break
            elif j - b["k"] >= BNB_CONFIRM:
                k = b["k"]
                out.append(Ev(k, BNB, S.c[k], "%s %s over a %d-day base (%s-%s) after the EMAs caught up." % (
                    "Gapped and closed" if S.o[k] > b["pivot"] else "Closed", C.px(S.c[k]), b["len"], C.px(b["lo"]),
                    C.px(b["pivot"])), j, self.idx, {"base_hi": b["pivot"], "base_lo": b["lo"], "base_start": b["hk"]}))
                self.bnb_pend = None
        if self.bnb_pend is None:
            b = self._base_break(j, prev_hi)
            if b is not None:
                self.bnb_pend, self.bnb_last = b, j
        # exhaustion extension: the most stretched new high, confirmed by a close under that bar's low
        st, cst = (S.h[j] - S.e10[j]) / a, (S.c[j] - S.e10[j]) / a
        last = self.exh[-1] if self.exh else None
        th, tc = (EXH_FIRST_ATR, EXH_FIRST_CLOSE) if last is None else (EXH_ATR, EXH_CLOSE_ATR)
        qual = (j - self.s >= EXH_MIN_AGE and st >= th and cst >= tc and self.hi_k == j
                and j - self.bnb_last >= EXH_AFTER_BREAK and len(self.exh) < EXH_MAX
                and (last is None or (S.h[j] > S.h[last] and j - last >= SPACING)))
        if qual and (self.exh_cand is None or S.h[j] > S.h[self.exh_cand]):
            self.exh_cand, self.exh_trig = j, None
        x = self.exh_cand
        if x is not None and j > x:
            if S.h[j] > S.h[x]:
                if S.h[j] > S.h[x] + EXH_FADE_ATR * a or self.exh_trig is not None:
                    self.exh_cand = self.exh_trig = None            # it kept going: that was not the exhaustion
            elif self.exh_trig is None and S.c[j] < S.l[x]:
                self.exh_trig = j                                   # rolled over: confirmed once the top holds
            if self.exh_cand is not None and self.exh_trig is not None and j - self.exh_trig >= HOLD:
                out.append(Ev(x, EXH, S.h[x], "High %s, %s over the 10 EMA (%s); closed back under that day's low %s." % (
                    C.px(S.h[x]), _pct(S.h[x], S.e10[x]), C.px(S.e10[x]), _md(S, self.exh_trig)), j, self.idx))
                self.exh.append(x)
                self.exh_cand = self.exh_trig = None
        return out

    def _base_break(self, j, prev_hi):
        """A first close over a 5-40 bar base whose EMAs caught up, near the phase high. Reads bars <= j."""
        S = self.S
        a = S.atr[j]
        lo0 = max(self.s - BASE_PRE, self.bnb_last + 1, j - BASE_MAX, 1)
        if j - lo0 < BASE_MIN + 1:
            return None
        # the base high: the highest high before the bar ahead of the break (that bar may already poke over it)
        hk = max(range(lo0, j - 1), key=lambda q: (S.h[q], -q))
        L = j - hk
        if L < BASE_MIN:
            return None
        pivot = S.h[hk]
        if not (S.c[j] > max(pivot, S.h[j - 1] if S.c[j - 1] > pivot else pivot) and S.c[j - 1] <= pivot
                and (_upper_half(S, j) or S.o[j] > pivot)):
            return None
        if pivot < BASE_NEAR_HIGH * prev_hi:
            return None
        lo = min(S.l[hk:j])
        if pivot - lo > (BASE_RANGE0 + BASE_RANGE_PER * L) * a or (pivot - lo) / pivot > BASE_DEPTH:
            return None
        if min(S.l[q] - S.e10[q] for q in range(hk, j)) > BASE_CATCHUP_ATR * a:
            return None                                             # a flag far over the EMAs: not a base n' break
        inside = range(max(hk, self.s), j)                          # (a base the pop came out of sat under the EMAs)
        if inside and min(S.c[q] - S.e20[q] for q in inside) < -BASE_LOST20_ATR * a:
            return None                                             # lost the 20 EMA inside the base
        return {"k": j, "pivot": pivot, "lo": lo, "hk": hk, "len": L}


class _Down:
    """Stage tracking inside one down phase."""

    def __init__(self, S, s, idx):
        self.S, self.s, self.idx = S, s, idx
        self.lo_k = s
        self.away = False
        self.real = False
        self.stacked = 0
        self.went = False
        self.rev_cand = None
        self.rev_trig = None
        self.rev = []
        self.bxb_cand = None
        self.bxb = []

    def feed(self, j):
        S, out = self.S, []
        a = S.atr[j]
        if S.l[j] < S.l[self.lo_k]:
            self.lo_k = j
        if S.e10[j] - S.c[j] >= _away(S, j):
            self.away = self.went = True
        self.stacked += S.e10[j] < S.e20[j]
        self.real = self.real or (self.went and self.stacked >= REAL_STACK and j - self.s >= REAL_AGE
                                  and S.e20[j] < S.e20[max(0, j - SLOPE_BARS)])
        # reversal extension: the most stretched new low, confirmed by a close over that bar's high; a lower low soon
        # after a printed one qualifies with less stretch (the first bounce failed: the real low is lower)
        st = (S.e10[j] - S.l[j]) / a
        last = self.rev[-1] if self.rev else None
        retest = last is not None and j - last <= RETEST_BARS
        qual = (st >= (REV_RETEST_ATR if retest else REV_ATR) and self.lo_k == j and len(self.rev) < REV_MAX
                and (j - self.s >= REV_MIN_AGE or st >= REV_DEEP_ATR)
                and (last is None or S.l[j] < S.l[last]))
        if qual and (self.rev_cand is None or S.l[j] < S.l[self.rev_cand]):
            self.rev_cand, self.rev_trig = j, None
        x = self.rev_cand
        if x is not None and j > x:
            if S.l[j] < S.l[x]:
                if S.l[j] < S.l[x] - EXH_FADE_ATR * a or self.rev_trig is not None:
                    self.rev_cand = self.rev_trig = None            # undercut: that was not the low
            elif self.rev_trig is None and S.c[j] > S.h[x]:
                self.rev_trig = j                                   # turned up: confirmed once the low holds
            elif self.rev_trig is None and j - x > REV_TURN:
                self.rev_cand = None
            if self.rev_cand is not None and self.rev_trig is not None and j - self.rev_trig >= HOLD:
                out.append(Ev(x, REV, S.l[x], "Low %s, %s under the 10 EMA (%s); closed over that day's high %s." % (
                    C.px(S.l[x]), _pct(S.l[x], S.e10[x]), C.px(S.e10[x]), _md(S, self.rev_trig)), j, self.idx))
                self.rev.append(x)
                self.rev_cand = self.rev_trig = None
        # bear crossback: after a push away, a rally whose high tags the falling 10 EMA and fails (a close under the
        # rally bar's low and under both EMAs). Not the low's own bounce bar.
        lastb = self.bxb[-1] if self.bxb else None
        if self.away and len(self.bxb) < BXB_MAX and (lastb is None or j - lastb >= BXB_SPACING):
            if (S.h[j] >= S.e10[j] - TOUCH_ATR * a and S.c[j] <= _hi_ema(S, j) + BXB_OVER_ATR * a and not _pop_bar(S, j)
                    and S.h[j] > S.h[j - 1] and j - self.lo_k >= BXB_FROM_LOW):
                if self.bxb_cand is None or S.h[j] > S.h[self.bxb_cand]:
                    self.bxb_cand = j
        x = self.bxb_cand
        if x is not None and j > x:
            if S.c[j] > _hi_ema(S, j) + BXB_OVER_ATR * a or j - x > BXB_SPACING + 2:
                self.bxb_cand = None
            elif S.c[j] < S.l[x] and S.c[j] < _lo_ema(S, j):
                out.append(Ev(x, BXB, S.h[x], "Rally into the falling 10/20 EMA (%s/%s) topped at %s and failed %s." % (
                    C.px(S.e10[x]), C.px(S.e20[x]), C.px(S.h[x]), _md(S, j)), j, self.idx))
                self.bxb.append(x)
                self.bxb_cand, self.away = None, False
        return out


def _pop_bar(S, k) -> bool:
    if k < POP_HIGHS:
        return False
    a = S.atr[k]
    over = S.c[k] > _hi_ema(S, k) + POP_CLEAR * a and S.c[k] > max(S.h[k - POP_HIGHS:k])
    if over and _upper_half(S, k):
        return True
    # a gap over the coil on volume that holds over the EMAs (CBRS 12/01: +17% open, closed off the high)
    return (S.o[k] > max(S.h[k - POP_HIGHS:k]) and S.o[k] > _hi_ema(S, k) and S.c[k] > _hi_ema(S, k) + POP_CLEAR * a
            and _vol(S, k) >= GAP_POP_VOL)


def _drop_bar(S, k) -> bool:
    a = S.atr[k]
    if not (k >= 3 and S.c[k] < _lo_ema(S, k) - DROP_CLEAR * a):
        return False
    return S.c[k] < min(S.l[k - 3:k]) or S.c[k - 1] < _lo_ema(S, k - 1)


def _turn_bar(S, k, up_phase: bool) -> bool:
    """A turn against the phase on bar k; in a range (flat, tangled EMAs) it must also close through the range."""
    if up_phase:
        if not _drop_bar(S, k):
            return False
        return not _flat(S, k) or S.c[k] < min(S.l[k - RANGE_BARS:k])
    if not _pop_bar(S, k):
        return False
    return not _flat(S, k) or S.c[k] > max(S.h[k - RANGE_BARS:k])


def _turn_why(S, k, up):
    return "First decisive close %s back %s the 10/20 EMA (%s/%s) after the %s phase." % (
        C.px(S.c[k]), "over" if up else "under", C.px(S.e10[k]), C.px(S.e20[k]), "down" if up else "up")


def _reclaim(S, trk, s: int, back: int, j: int) -> Optional[Ev]:
    """v8 fix 2: a turn against a real phase that is taken back before its own phase became real is the real phase's
    continuation stage: a wedge drop reclaimed inside an up phase is an undercut EMA crossback at the dip's low (KC 2/27 ->
    3/11 2025, ASAN 1/08 -> 1/21 2025); a wedge pop that fails inside a down phase is a bear crossback at the rally's high.
    Printed at j, the bar that resumed the phase (reads bars <= j only)."""
    if back - s < 1:
        return None
    if isinstance(trk, _Up):
        x = min(range(s, back + 1), key=lambda q: (S.l[q], -q))
        if trk.xb and x - trk.xb[-1] < NEAR_BARS:
            return None
        n = len(trk.xb) + 1
        trk.xb.append(x)
        trk._xb_reset()
        return Ev(x, XB, S.l[x], "Undercut of the 10/20 EMA (%s/%s) to %s; the wedge drop %s was taken back %s." % (
            C.px(S.e10[x]), C.px(S.e20[x]), C.px(S.l[x]), _md(S, s), _md(S, back)), j, trk.idx, {"n": n, "reclaim": True})
    x = max(range(s, back + 1), key=lambda q: (S.h[q], -q))
    if trk.bxb and x - trk.bxb[-1] < NEAR_BARS:
        return None
    trk.bxb.append(x)
    trk.bxb_cand = None
    return Ev(x, BXB, S.h[x], "Wedge pop %s failed %s: the rally topped at %s and closed back under the 10/20 EMA." % (
        _md(S, s), _md(S, back), C.px(S.h[x])), j, trk.idx, {"failed_pop": True})


def walk(S, start: int = START, trace: Optional[list] = None) -> dict:
    """The causal walk. Returns {"events": [Ev] in confirmation order, "phases": [Phase], "pending": {...}, "trk": the
    live phase's tracker, "failed": the last turn taken back}. Every event's `conf` <= the last bar; nothing reads past
    S.n - 1, and nothing printed is ever removed or moved."""
    n = S.n
    k0 = min(start, n - 1)
    phases = [Phase(S.e10[k0] >= S.e20[k0], k0, k0, real=True)]
    trk = _Up(S, k0, 0) if phases[0].up else _Down(S, k0, 0)
    trk.real = True
    events = []
    st = {"last_turn": None, "failed": None}
    shadow, shadow_buf = None, []
    hold = []                   # stages of the live phase while it is not real
    origin = {}                 # kind -> [(bar, extreme of the real phase then)]: attempts of a turn that were taken back
    pend = None                 # {"kind": POP|DROP, "k": bar, "origin": bar}

    def tr(j, msg):
        if trace is not None:
            trace.append("%s %s" % (S.t(j), msg))

    def emit(evs, j):
        for ev in evs:
            ev.conf = j
            events.append(ev)

    def leg_extreme(ph, j):
        """At a drawn turn: the top (low) of the leg it ended, if no extension marked it. v8: an extension the leg then
        exceeded (undercut) does not count as marking it: the real extreme gets its own mark (CRM 8/12 -> 11/21 2025)."""
        t = ph.prev
        ev = ph.turn_ev
        if t is None or ev is None:
            return
        lo, hi = max(t.s, 0), ev.k
        if hi - lo < 3:
            return
        if isinstance(t, _Up) and ev.phase == DROP:
            x = max(range(lo, hi), key=lambda q: (S.h[q], -q))
            p = S.h[x]
            if hi - x > LEG_RECENT or any(p * (1 - LEG_NEAR) <= S.h[q] and S.h[q] >= p / 1.005 for q in t.exh) or p - S.e20[x] < min(LEG_ATR * S.atr[x], LEG_PCT * p):
                return
            emit([Ev(x, EXH, p, "Top of the up leg: high %s, %s over the 10 EMA (%s); the wedge drop %s followed." % (
                C.px(p), _pct(p, S.e10[x]), C.px(S.e10[x]), _md(S, ev.k)), j, t.idx, {"leg": True})], j)
        elif isinstance(t, _Down) and ev.phase == POP:
            x = min(range(lo, hi), key=lambda q: (S.l[q], -q))
            p = S.l[x]
            if hi - x > LEG_RECENT or any(S.l[q] <= p * (1 + LEG_NEAR) and S.l[q] <= p * 1.005 for q in t.rev) or S.e20[x] - p < min(LEG_ATR * S.atr[x], LEG_PCT * p):
                return
            emit([Ev(x, REV, p, "Low of the down leg: %s, %s under the 10 EMA (%s); the wedge pop %s followed." % (
                C.px(p), _pct(p, S.e10[x]), C.px(S.e10[x]), _md(S, ev.k)), j, t.idx, {"leg": True})], j)

    def settle(j):
        ph = phases[-1]
        if not trk.real:
            return
        if not ph.real:
            tr(j, "phase real (%s)" % ("up" if ph.up else "down"))
        ph.real = True
        if ph.turn_ev is not None:
            ev, ph.turn_ev = ph.turn_ev, None
            if st["last_turn"] != ev.phase:
                ph.turn_ev = ev
                leg_extreme(ph, j)
                ph.turn_ev = None
                ev.conf = j
                events.append(ev)
                ph.turn = len(events) - 1
                st["last_turn"] = ev.phase
                origin.pop(ev.phase, None)
        if hold:
            emit(hold, j)
            hold.clear()

    def extreme(t):
        return S.h[t.hi_k] if isinstance(t, _Up) else S.l[t.lo_k]

    def remember(kind, k, real_trk):
        """A turn of `kind` at bar k was taken back while `real_trk` held: remember its first attempt."""
        if real_trk is not None:
            xs = origin.setdefault(kind, [])
            if all(q != k for q, _ in xs):
                xs.append((k, extreme(real_trk)))

    for j in range(k0 + 1, n):
        cur = phases[-1]
        # 1. a pending turn: undone, confirmed, or still waiting
        if pend is not None:
            pk = pend["k"]
            undone = S.c[j] < S.l[pk] if pend["kind"] == POP else S.c[j] > _hi_ema(S, j)
            if undone:
                tr(j, "pending %s %s undone" % (pend["kind"], S.t(pk)))
                if trk.real:
                    remember(pend["kind"], pk, trk)
                st["failed"] = {"kind": pend["kind"], "k": pend["origin"], "at": j, "pk": pk}
                pend = None
            elif j - pk >= TURN_CONFIRM:
                up = pend["kind"] == POP
                ok = pend["origin"]
                pend = None
                cur.e = pk - 1
                if shadow is not None and not trk.real and isinstance(shadow, _Up) == up:
                    # the phase that interrupted a real one never became real: an undercut (or a failed pop) that was
                    # taken back. The interrupted phase resumes, with what it confirmed meanwhile.
                    if cur.turn_ev is not None:
                        remember(cur.turn_ev.phase, cur.s, shadow)
                        st["failed"] = {"kind": cur.turn_ev.phase, "k": cur.turn_ev.k, "at": pk, "pk": pk}
                    tr(j, "turn %s %s confirmed: resume the real phase" % ("POP" if up else "DROP", S.t(pk)))
                    trk = shadow
                    shadow_buf += trk.feed(j)
                    rc = _reclaim(S, trk, cur.s, pk, j)
                    if rc is not None:
                        shadow_buf.append(rc)
                    emit(shadow_buf, j)
                    if shadow_buf:
                        origin.clear()
                    shadow, shadow_buf = None, []
                    hold.clear()
                    phases.append(Phase(up, pk, j, real=True, resumed=trk.s))
                    continue
                prev = trk if trk.real else None
                tr(j, "turn %s %s (origin %s) confirmed: new phase" % ("POP" if up else "DROP", S.t(pk), S.t(ok)))
                shadow, shadow_buf = prev, []
                hold.clear()
                tag = {"low": S.l[ok]} if up else {"high": S.h[ok]}
                if ok != pk:
                    tag["retaken"] = S.t(pk)
                why = _turn_why(S, ok, up)
                if ok != pk:
                    why = why[:-1] + "; taken back, then again %s." % _md(S, pk)
                phases.append(Phase(up, pk, j, turn_ev=Ev(ok, POP if up else DROP, S.c[ok], why, j, len(phases), tag),
                                    prev=prev))
                trk = _Up(S, pk, len(phases) - 1) if up else _Down(S, pk, len(phases) - 1)
                for q in range(pk + 1, j + 1):          # replay the confirmation bars into the new phase
                    hold += trk.feed(q)
                settle(j)
                continue
        # 1b. a turn whose phase is not real yet is undone the same way a pending one is (a close under the pop bar's
        #     low, a close back over both EMAs and the drop bar's high): a failed turn. The interrupted real phase resumes; with no
        #     real phase to resume, the state flips back and that flip is the next turn (drawn once its phase is real).
        ev0 = cur.turn_ev
        #     v8: a pop fails on a close under its bar's low AND under both EMAs (a drop needs both already). A pop dated
        #     late in a range breakout (a gap bar) gives back part of the gap without failing (PRIM 9/19-9/24 2024: the
        #     close under the gap bar's low held the rising EMAs, and the old rule flipped it to a "falling EMA" phase).
        if pend is None and ev0 is not None and not trk.real and (
                S.c[j] < min(S.l[cur.s], _lo_ema(S, j)) if ev0.phase == POP
                else S.c[j] > max(_hi_ema(S, j), S.h[cur.s])):
            cur.e = j - 1
            cur.turn_ev = None
            tr(j, "failed turn %s %s (phase not real)" % (ev0.phase, S.t(ev0.k)))
            st["failed"] = {"kind": ev0.phase, "k": ev0.k, "at": j, "pk": cur.s}
            hold.clear()
            if shadow is not None and isinstance(shadow, _Up) != cur.up:
                remember(ev0.phase, cur.s, shadow)
                trk = shadow
                shadow_buf += trk.feed(j)
                rc = _reclaim(S, trk, cur.s, j, j)
                if rc is not None:
                    shadow_buf.append(rc)
                emit(shadow_buf, j)
                if shadow_buf:
                    origin.clear()
                phases.append(Phase(not cur.up, j, j, real=True, resumed=trk.s))
            else:
                up = not cur.up
                phases.append(Phase(up, j, j, turn_ev=Ev(j, POP if up else DROP, S.c[j], _turn_why(S, j, up), j,
                                                         len(phases), {"low": S.l[j]} if up else {"high": S.h[j]})))
                trk = _Up(S, j, len(phases) - 1) if up else _Down(S, j, len(phases) - 1)
            shadow, shadow_buf = None, []
            continue
        # 2. the live phase's stages (held while it is not real), and the interrupted real phase's
        evs = [ev for ev in trk.feed(j) if pend is None or ev.k < pend["k"]]
        if trk.real:
            emit(evs, j)
            if evs:
                origin.clear()              # a turn dated before a printed stage of its own phase would contradict it
                if pend is not None and any(ev.k >= pend["origin"] for ev in evs):
                    pend["origin"] = pend["k"]
        else:
            hold += evs
        if shadow is not None:
            if trk.real:
                shadow, shadow_buf = None, []
            else:
                shadow_buf += shadow.feed(j)
        cur.e = j
        settle(j)
        # a real phase that made a new extreme forgets the first attempt of a turn against it
        live = trk if trk.real else shadow
        for kind in list(origin):
            origin[kind] = [(q, x) for q, x in origin[kind] if j - q <= ORIGIN_BARS
                            and (live is None or extreme(live) == x)]
            if not origin[kind]:
                origin.pop(kind)
        # 3. a new turn, once the phase is TURN_MIN_AGE old
        if pend is None and j - trk.s >= TURN_MIN_AGE and _turn_bar(S, j, cur.up):
            kind = DROP if cur.up else POP
            o = origin.get(kind)
            pend = {"kind": kind, "k": j, "origin": min(q for q, _ in o) if o else j}
            tr(j, "pending %s" % kind)
    return {"events": events, "phases": phases, "pending": pend, "trk": trk, "failed": st["failed"]}


# ---- selection ---------------------------------------------------------------------------------------------------------------
def select(events: list, first: int, cap: int = CAP, broken: Optional[set] = None) -> list:
    """What is drawn: every printed stage inside the window, in time order; one per bar and one per side within
    NEAR_BARS (the higher-ranked stage wins: a pop over the crossback that follows it, a crossback over a break the next
    day; an extreme and the turn after it are both kept). Over the cap the stage of least value goes first: value = its
    rank (turn > extreme > break > crossback > bear crossback) + up to RECENCY_W by recency, less BROKEN_PEN for a
    reversal / exhaustion that was later undercut / exceeded (`broken`: {(k, phase)}). The recent cycle stays complete
    with its continuation stages; old secondary stages and failed extremes go first."""
    keep = []
    for ev in sorted((e for e in events if e.k >= first), key=lambda e: (e.k, -RANK[e.phase])):
        clash = next((q for q in keep if q.k == ev.k or (q.bear == ev.bear and abs(q.k - ev.k) <= NEAR_BARS
                                                          and {q.phase, ev.phase} not in PAIRS)), None)
        if clash is None:
            keep.append(ev)
        elif RANK[ev.phase] > RANK[clash.phase]:
            keep[keep.index(clash)] = ev
    keep.sort(key=lambda e: e.k)
    if len(keep) > cap:
        k0, k1 = keep[0].k, max(keep[-1].k, keep[0].k + 1)
        broken = broken or set()

        def value(e):
            return (RANK[e.phase] + RECENCY_W * (e.k - k0) / (k1 - k0)
                    - (BROKEN_PEN if (e.k, e.phase) in broken else 0), e.k)
        best = set(id(e) for e in sorted(keep, key=value, reverse=True)[:cap])
        keep = [e for e in keep if id(e) in best]
        while keep and keep[0].phase in SECONDARY:
            keep.pop(0)                     # a cut never opens on a continuation stage whose turn fell off
    return keep


def failed_extreme(S, ev: Ev, events: list) -> Optional[int]:
    """A reversal low undercut (an exhaustion high exceeded) later in its own phase: the bar that did it, else None."""
    if ev.phase not in (REV, EXH):
        return None
    end = next((e.k for e in sorted(events, key=lambda e: e.k)
                if e.k > ev.k and e.phase == (POP if ev.phase == REV else DROP)), S.n)
    for q in range(ev.k + 1, min(end, S.n)):
        if (S.l[q] < ev.price) if ev.phase == REV else (S.h[q] > ev.price):
            return q
    return None


# ---- NOW ---------------------------------------------------------------------------------------------------------------------
def _chop(S, k) -> bool:
    if k < CHOP_LOOK + 10:
        return False
    tangled = sum(1 for j in range(k - CHOP_LOOK + 1, k + 1) if abs(S.e10[j] - S.e20[j]) < CHOP_SPREAD_ATR * S.atr[j])
    slope = abs(S.e20[k] - S.e20[k - 10]) / 10.0
    now_tangled = abs(S.e10[k] - S.e20[k]) < CHOP_SPREAD_ATR * S.atr[k]
    return tangled >= CHOP_BARS and now_tangled and slope < CHOP_SLOPE_ATR * S.atr[k]


def now(S, W: dict, shown: list) -> tuple:
    """(phase, line, tone) on the last bar, from the walk's end state: the stage the chart is in TODAY, in plain words,
    with the price that changes it. Cites only dated marks that are drawn (or the bar of a turn on the tape)."""
    k = S.n - 1
    c, e10, e20, a = S.c[k], S.e10[k], S.e20[k], S.atr[k]
    ph = W["phases"][-1]
    trk = W["trk"]
    pend = W["pending"]
    drawn = {(e.k, e.phase) for e in shown}
    mine = [e for e in shown if e.ph == trk.idx]
    last = mine[-1] if mine else None
    up = isinstance(trk, _Up)
    when = lambda q: "today" if q == k else _md(S, q)       # noqa: E731

    def cite(ev):
        return "%s %s" % (LABEL[ev.phase].lower(), _md(S, ev.k)) if (ev.k, ev.phase) in drawn else "the last turn"

    # a turn on the tape that is not confirmed yet: NOW says so, the chart waits
    if pend is not None:
        pk = pend["k"]
        if pend["kind"] == POP:
            return POP, "closed %s back over the 10/20 EMA (%s), unconfirmed; %s" % (
                C.px(S.c[pk]), when(pk), _exit(min(S.l[pk:k + 1]), c)), "bull"
        if _htf_up(S, k):
            return _pullback(S, k)
        return DROP, "closed %s under the 10/20 EMA (%s), unconfirmed; a close back over %s undoes it" % (
            C.px(S.c[pk]), when(pk), C.px(_hi_ema(S, k))), "bear"
    if ph.turn_ev is not None and not trk.real:
        ev = ph.turn_ev
        if ev.phase == POP:
            if c >= _lo_ema(S, k):
                return POP, "wedge pop %s holding over the 10/20 EMA (%s/%s), not yet an up phase; %s" % (
                    _md(S, ev.k), C.px(e10), C.px(e20), _exit(min(S.l[ph.s:k + 1]), c)), "bull"
            return "Testing the EMAs", "the %s pop is back under the 10/20 EMA (%s/%s); %s is the line" % (
                _md(S, ev.k), C.px(e10), C.px(e20), C.px(min(S.l[ph.s:k + 1]))), "neutral"
        if c <= _hi_ema(S, k) and _htf_up(S, k):
            return _pullback(S, k)
        if c <= _hi_ema(S, k):
            return DROP, "wedge drop %s, under the 10/20 EMA (%s/%s): no new longs; a close over %s undoes it" % (
                _md(S, ev.k), C.px(e10), C.px(e20), C.px(_hi_ema(S, k))), "bear"
    # a turn taken back in the last few sessions: the first thing a trader wants to hear
    f = W.get("failed")
    if f is not None and k - f["at"] < NOW_FAILED_BARS:
        if f["kind"] == POP and not up:
            hi = max(S.h[f["pk"]:k + 1])
            return BXB, "the %s wedge pop failed %s (closed %s, back under its low): a bear crossback; no long until %s is reclaimed" % (
                _md(S, f["k"]), when(f["at"]), C.px(S.c[f["at"]]), C.px(hi)), "bear"
        if f["kind"] == DROP and up:
            lo = min(S.l[f["pk"]:k + 1])
            return XB, "undercut and reclaim: the %s wedge drop was taken back %s (closed over the 10/20 EMA); the up phase holds while %s holds" % (
                _md(S, f["k"]), when(f["at"]), C.px(lo)), "bull"
    chop = _chop(S, k)
    chop_line = "10/20 EMA flat and tangled (%s/%s): no edge; a decisive close over %s or under %s starts a phase" % (
        C.px(e10), C.px(e20), C.px(max(S.h[k - 9:k + 1])), C.px(min(S.l[k - 9:k + 1])))
    if up:
        st = (c - e10) / a
        fresh = last is not None and k - last.k <= 5 and last.phase in (POP, BNB)
        if chop and not fresh:
            return "Chop", chop_line, "neutral"
        if c < _lo_ema(S, k):
            return "Testing the EMAs", "closed %s under the 10/20 EMA (%s/%s): a close under %s is a wedge drop" % (
                C.px(c), C.px(e10), C.px(e20), C.px(min(_lo_ema(S, k) - DROP_CLEAR * a, min(S.l[k - 3:k])))), "neutral"
        if st >= NOW_EXT_ATR or trk.exh_cand is not None:
            return EXH, "%s over the 10 EMA (%s): extended; trim into strength, do not chase" % (
                _pct(c, e10), C.px(e10)), "bear"
        if trk.bnb_pend is not None:
            b = trk.bnb_pend
            return BNB, "closed %s over a %d-day base (%s), unconfirmed; holds while closes stay over %s" % (
                C.px(S.c[b["k"]]), b["len"], C.px(b["pivot"]), C.px((b["pivot"] + b["lo"]) / 2.0)), "bull"
        if S.l[k] <= e10 + TOUCH_ATR * a and c >= e20 - 0.25 * a and k - trk.s >= XB_MIN_AFTER_POP:
            first = not trk.xb
            return (XB if first else "Pullback to the EMAs"), "%s to the 10 EMA (%s) holding the 20 (%s): %s; %s" % (
                "first pullback" if first else "pullback", C.px(e10), C.px(e20),
                "a crossback buy on a close over %s" % C.px(S.h[k]) if first else "a buy only on a close over %s" % C.px(S.h[k]),
                _exit(min(min(S.l[k - 1:k + 1]), e20), c)), "bull"
        hi7, lo7 = max(S.h[k - 6:k + 1]), min(S.l[k - 6:k + 1])
        if hi7 - lo7 <= 3.0 * a and lo7 <= e10 + BASE_CATCHUP_ATR * a and c < hi7 and lo7 >= e20 - 0.5 * a:
            return "Basing", "tight %s-%s on the rising 10/20 EMA: a close over %s is the base n' break" % (
                C.px(lo7), C.px(hi7), C.px(hi7)), "bull"
        if last is not None and k - last.k <= 5 and last.phase in (POP, XB, BNB):
            return last.phase, "%s, %s %s the 10 EMA; %s" % (cite(last), _pct(c, e10), "over" if c >= e10 else "under",
                                                              _exit(min(S.l[last.k:k + 1]), c)), "bull"
        since = ("; last: %s" % cite(last)) if last is not None else ""
        return "Up phase", "riding the rising 10/20 EMA, %s over the 10%s; next buy is a pullback to %s" % (
            _pct(c, e10), since, C.px(e10)), "bull"
    # down phase
    if chop:
        return "Chop", chop_line, "neutral"
    if c > _hi_ema(S, k):
        return "Testing the EMAs", "closed %s over the 10/20 EMA (%s/%s): the wedge pop is a decisive close over %s" % (
            C.px(c), C.px(e10), C.px(e20), C.px(max(S.h[k - POP_HIGHS:k]))), "neutral"
    if _htf_up(S, k):
        return _pullback(S, k)
    rev = next((e for e in reversed(mine) if e.phase == REV), None)
    if trk.rev_cand is not None or (e10 - S.l[k]) / a >= REV_ATR:
        x = trk.rev_cand if trk.rev_cand is not None else k
        under = ""
        if rev is not None and min(S.l[rev.k + 1:k + 1] or [rev.price]) < rev.price:
            under = "undercut the %s reversal low (%s), " % (_md(S, rev.k), C.px(rev.price))
        return "Stretched down", "%s%s under the 10 EMA (%s): a reversal extension needs a close over %s; no longs yet" % (
            under, _pct(S.l[x], S.e10[x]), C.px(S.e10[x]), C.px(S.h[x])), "bear"
    if rev is not None:
        if min(S.l[rev.k + 1:k + 1] or [rev.price]) < rev.price:
            return "Down phase", "undercut the %s reversal low (%s), under the falling 10/20 EMA: no longs until a wedge pop over %s" % (
                _md(S, rev.k), C.px(rev.price), C.px(_hi_ema(S, k))), "bear"
        bounce = max(S.h[rev.k + 1:k + 1] or [rev.price])
        if c < e10 and c < bounce - 0.5 * (bounce - rev.price):
            return "Down phase", "bounce from %s failed under the falling 10/20 EMA (%s/%s), lower high %s; retesting the %s low: no longs" % (
                C.px(rev.price), C.px(e10), C.px(e20), C.px(_lower_high(S, rev.k, k)), _md(S, rev.k)), "bear"
        return REV, "turned up from %s (%s), still under the 10/20 EMA: the wedge pop is a close over %s" % (
            C.px(rev.price), _md(S, rev.k), C.px(_hi_ema(S, k))), "neutral"
    if S.h[k] >= e10 - TOUCH_ATR * a:
        if c < S.c[k - 1]:
            return BXB, "turned down at the falling 10/20 EMA (%s/%s) today: resistance held; no longs until a close over %s" % (
                C.px(e10), C.px(e20), C.px(_hi_ema(S, k))), "bear"
        return BXB, "rallying into the falling 10/20 EMA (%s/%s): resistance; no longs until a close over %s" % (
            C.px(e10), C.px(e20), C.px(_hi_ema(S, k))), "bear"
    return "Down phase", "under the falling 10/20 EMA (%s/%s): no longs until a wedge pop" % (C.px(e10), C.px(e20)), "bear"


def _htf_up(S, k) -> bool:
    """A pullback inside an uptrend: the 50 SMA rising (10 bars) and over the 200, the close at most HTF_ATR under it. A
    10/20 EMA down phase here is the pullback the pullback_ma / slingshot trader buys, not a new down leg (XHB 7/30, LMND
    10/22, JMIA 1/28)."""
    s50 = S.s50[k]
    if s50 is None or k < 10 or S.s50[k - 10] is None or s50 <= S.s50[k - 10]:
        return False
    if S.s200[k] is not None and s50 <= S.s200[k] and S.c[k] <= s50:
        return False
    return S.c[k] >= s50 - HTF_ATR * S.atr[k]


def _pullback(S, k):
    lo = min(S.l[k - 9:k + 1])
    return "Pullback in uptrend", "10/20 EMA rolled over above a rising 50 SMA (%s): a pullback, not a down leg; the long is a close back over %s; %s" % (
        C.px(S.s50[k]), C.px(_hi_ema(S, k)), _exit(min(lo, S.s50[k]) if S.c[k] > S.s50[k] else lo, S.c[k])), "neutral"


def _lower_high(S, k0, k):
    """The latest swing high after bar k0 (a bar higher than both neighbours), else the highest high since."""
    for q in range(k - 1, k0 + 1, -1):
        if S.h[q] >= S.h[q - 1] and S.h[q] >= S.h[q + 1]:
            return S.h[q]
    return max(S.h[k0 + 1:k + 1] or [S.h[k0]])


# ---- the area ----------------------------------------------------------------------------------------------------------------
def recent(shown: list, forming_turn: bool, first: int, broken: Optional[set] = None, cap: int = SHOW_MAX,
           k_last: Optional[int] = None) -> list:
    """v8 sparse selection over the deduped stages (`select` with no cap): the live leg and the one before it, the way a
    trader marks a chart. From the second-last drawn turn (the last one when a new turn is forming at the right edge),
    with the extreme that paired with it (the reversal low before a pop, the exhaustion high before a drop); older legs
    are history the chart does not need. Continuation stages only on the live leg, its latest SEC_MAX. Over `cap` the
    least value goes (`select`)."""
    turns = [e for e in shown if e.phase in TURNS]
    need = 1 if forming_turn else 2
    start = first
    if len(turns) >= need:
        a = turns[-need]
        start = a.k
        pre = [e for e in shown if e.k < a.k and {e.phase, a.phase} in PAIRS and a.k - e.k <= LEG_RECENT]
        if pre:
            start = pre[-1].k
    keep = [e for e in shown if e.k >= start]
    if k_last is not None:              # fix 2: the current leg only, never months of history
        keep = [e for e in keep if e.k >= k_last - HIST_BARS
                and (e.phase not in SECONDARY or e.k >= k_last - SEC_RECENT)]
    if broken:                          # an undercut / exceeded extreme goes when a later one of its kind is drawn
        keep = [e for e in keep if (e.k, e.phase) not in broken
                or not any(q.phase == e.phase and q.k > e.k for q in keep)]
    last_turn = turns[-1].k if turns else -1
    sec = [e for e in keep if e.phase in SECONDARY and e.k > last_turn][-SEC_MAX:]
    keep = [e for e in keep if e.phase not in SECONDARY or any(e is q for q in sec)]
    if len(keep) > cap:
        keep = select(keep, first, cap=cap, broken=broken)
    return keep


def forming(S, W: dict, shown: list) -> list:
    """v8: the stage being made at the right edge, drawn hollow (status pending / forming), the way a trader marks a pop or
    a pullback to the EMAs the day it happens. Never a printed stage: it can still fail, and then it is simply gone (the
    printed record stays causal). [(Ev, status)], at most FORM_MAX, newest first in priority: a pending turn, a turn whose
    phase is not real yet, a base n' break waiting for its 2 closes, a pullback to the rising 10/20 EMA that holds."""
    k = S.n - 1
    out = []
    pend, trk, ph = W["pending"], W["trk"], (W["phases"][-1] if W["phases"] else None)
    htf = _htf_up(S, k)
    if pend is not None and not (htf and pend["kind"] == DROP):
        pk, up = pend["k"], pend["kind"] == POP
        why = "Closed %s back %s the 10/20 EMA (%s/%s), unconfirmed; %s." % (
            C.px(S.c[pk]), "over" if up else "under", C.px(S.e10[pk]), C.px(S.e20[pk]),
            ("a close under %s ends it" % C.px(min(S.l[pk:k + 1]))) if up else
            ("a close back over %s undoes it" % C.px(_hi_ema(S, k))))
        out.append((Ev(pk, pend["kind"], S.c[pk], why, k, len(W["phases"]) - 1), "pending"))
    elif (pend is None and ph is not None and ph.turn_ev is not None and not trk.real and k - ph.s <= FORM_TURN_BARS
          and not (htf and ph.turn_ev.phase == DROP)):
        ev = ph.turn_ev
        why = ev.why[:-1] + "; holding, not yet an %s phase." % ("up" if ev.phase == POP else "down")
        out.append((Ev(ev.k, ev.phase, ev.price, why, k, ev.ph, dict(ev.tags)), "forming"))
    # a continuation stage only on a leg whose turn is on the chart (printed, or forming above): never an orphan
    if isinstance(trk, _Up) and (trk.real or out):
        b = trk.bnb_pend
        if b is not None and k - b["k"] <= FORM_BARS:
            q = b["k"]
            why = "Closed %s over a %d-day base (%s-%s), unconfirmed; holds while closes stay over %s." % (
                C.px(S.c[q]), b["len"], C.px(b["lo"]), C.px(b["pivot"]), C.px((b["pivot"] + b["lo"]) / 2.0))
            out.append((Ev(q, BNB, S.c[q], why, k, trk.idx, {"base_hi": b["pivot"], "base_lo": b["lo"],
                                                              "base_start": b["hk"]}), "pending"))
        x = trk.xb_cand
        if (x is not None and k - x <= FORM_BARS and S.c[k] >= S.e20[k] - FORM_HOLD_ATR * S.atr[k]
                and S.e10[k] > S.e20[k]):
            rec = trk.xb_rec is not None
            why = "Pullback to the rising 10/20 EMA (%s/%s) holding at %s; %s." % (
                C.px(S.e10[x]), C.px(S.e20[x]), C.px(S.l[x]),
                ("reclaimed %s, confirming" % _md(S, trk.xb_rec)) if rec else
                ("a close over %s confirms it" % C.px(max(S.h[x], S.e10[k]))))
            out.append((Ev(x, XB, S.l[x], why, k, trk.idx, {"n": len(trk.xb) + 1}), "pending" if rec else "forming"))
    taken = {e.k for e in shown}
    res, seen = [], set()
    for ev, st in out:
        if ev.k in seen or (ev.k in taken and not any(e.k == ev.k and e.phase == ev.phase for e in shown)):
            continue
        if any(e.k == ev.k and e.phase == ev.phase for e in shown):
            continue
        seen.add(ev.k)
        res.append((ev, st))
    return res[:FORM_MAX]


def majors(S, k: int, have: list, since: int = 0, broken: Optional[set] = None) -> list:
    """Fix 2: the major high and low of the last MAJ_BARS sessions, the way the team labels "Hi: 71.82" / "Lo: 94.73",
    when no stage of that kind already sits on it: an Exhaustion ext. at the top, a Reversal ext. at the low. Each must
    be a real pivot (the extreme of the MAJ_PIVOT bars before it too), MAJ_AGE+ sessions old, and price must have moved
    MAJ_PCT (or MAJ_ATR) off it since, or a turn the other way must be on the chart. Only on the LIVE leg (from the last
    printed turn `since`): the high of the decline / the low of the rally a trader labels, not an older swing. Reads
    bars <= k."""
    lo0 = max(START, k - MAJ_BARS + 1, since)
    if k - lo0 < 10:
        return []
    out = []
    for top in (True, False):
        ser = S.h if top else S.l
        x = (max if top else min)(range(lo0, k + 1), key=lambda q: (ser[q], -q) if top else (ser[q], q))
        p = ser[x]
        if k - x < MAJ_AGE or x - lo0 < 3:
            continue
        before = ser[max(0, x - MAJ_PIVOT):x]
        if before and ((max(before) > p) if top else (min(before) < p)):
            continue
        moved = (p - min(S.l[x + 1:k + 1])) / p if top else (max(S.h[x + 1:k + 1]) - p) / p
        kind, turn = (EXH, DROP) if top else (REV, POP)
        turned = any(e.phase == turn and e.k > x for e in have)
        if moved < max(MAJ_PCT, MAJ_ATR * S.atr[x] / p) and not turned:
            continue
        if any(e.phase == kind and abs(e.k - x) <= NEAR_BARS and (e.k, e.phase) not in (broken or ()) for e in have):
            continue                    # (an undercut / exceeded one next to it is replaced by the real extreme)
        why = ("Top of the move: high %s, %s over the 10 EMA (%s); %s off it since." if top else
               "Low of the move: %s, %s under the 10 EMA (%s); %s off it since.") % (
            C.px(p), _pct(p, S.e10[x]), C.px(S.e10[x]), _pct(min(S.l[x + 1:k + 1]) if top else max(S.h[x + 1:k + 1]), p))
        out.append(Ev(x, kind, p, why, k, -1, {"major": True}))
    return out


def stage_mark(S, W: dict, phase: str, drawn: list) -> Optional[tuple]:
    """Fix 2: the header names a stage -> that stage is drawn on its bar. When cycle_now's phase is a stage word and no
    drawn mark of that stage sits in the last FORM_TURN_BARS sessions, the stage forming at the right edge is added
    (hollow): a bear crossback on the rally bar into the falling EMAs, an exhaustion at the phase high, a crossback at
    the pullback low, a pop / drop on its turn bar, a base n' break on its break bar. (Ev, status) or None."""
    k = S.n - 1
    if phase not in LABEL:
        return None
    if any(e.phase == phase and k - e.k <= FORM_TURN_BARS for e in drawn):
        return None
    trk, ph, pend = W["trk"], W["phases"][-1], W["pending"]
    idx = trk.idx
    if phase == BXB:
        x = max(range(k - 2, k + 1), key=lambda q: (S.h[q], q))
        return Ev(x, BXB, S.h[x], "Rally into the falling 10/20 EMA (%s/%s) topped at %s; a close over %s ends it." % (
            C.px(S.e10[x]), C.px(S.e20[x]), C.px(S.h[x]), C.px(_hi_ema(S, k))), k, idx), "forming"
    if phase == EXH and isinstance(trk, _Up):
        x = trk.exh_cand if trk.exh_cand is not None else trk.hi_k
        return Ev(x, EXH, S.h[x], "High %s, %s over the 10 EMA (%s): extended, not confirmed until a close under %s." % (
            C.px(S.h[x]), _pct(S.h[x], S.e10[x]), C.px(S.e10[x]), C.px(S.l[x])), k, idx), "forming"
    if phase == XB:
        x = min(range(k - 2, k + 1), key=lambda q: (S.l[q], -q))
        return Ev(x, XB, S.l[x], "Pullback to the 10/20 EMA (%s/%s) holding at %s; a close over %s confirms it." % (
            C.px(S.e10[x]), C.px(S.e20[x]), C.px(S.l[x]), C.px(S.h[k])), k, idx), "forming"
    if phase in TURNS:
        q = pend["k"] if pend is not None else (ph.turn_ev.k if ph.turn_ev is not None else None)
        if q is None:
            return None
        return Ev(q, phase, S.c[q], _turn_why(S, q, phase == POP), k, idx), "forming"
    if phase == BNB and isinstance(trk, _Up) and trk.bnb_pend is not None:
        q = trk.bnb_pend["k"]
        return Ev(q, BNB, S.c[q], "Closed %s over a %d-day base, unconfirmed." % (C.px(S.c[q]), trk.bnb_pend["len"]),
                  k, idx), "pending"
    return None


def legs(S, W: dict, first: int, tone_now: str) -> list:
    """Fix 2: the phase band as the walk's phases (not the last mark's colour): [{"d", "tone"}] from the first visible
    bar. An up phase is bull, a down phase bear (neutral when it is a pullback inside an uptrend), a turn that never
    became real neutral; the live leg takes cycle_now's tone (a pending turn starts its own leg)."""
    out = []
    P = W["phases"]
    k = S.n - 1
    for i, ph in enumerate(P):
        live = i == len(P) - 1
        if not live and (P[i + 1].s <= first or not ph.real):
            continue                    # a turn taken back before its phase was real does not recolour the band
        if ph.up:
            tone = "bull" if ph.real else "neutral"
        else:                           # a down phase that stayed a pullback inside an uptrend (start and end) is neutral
            tone = "neutral" if (_htf_up(S, ph.s) and _htf_up(S, min(ph.e, k))) or not ph.real else "bear"
        out.append([max(ph.s, first), tone])
    if not out:
        return []
    if W["pending"] is not None and W["pending"]["k"] > out[-1][0]:
        out.append([W["pending"]["k"], tone_now])
    else:
        out[-1][1] = tone_now
    res = []
    for d, t in out:
        if res and res[-1]["tone"] == t:
            continue
        res.append({"d": S.t(d), "tone": t})
    return res


def read(S, first: Optional[int] = None) -> dict:
    """The whole read: the walk, the drawn stages, the forming stage at the right edge and NOW. `first` = first bar of the
    visible window."""
    if S.n < MIN_BARS:
        return {"phases": [], "events": [], "shown": [], "forming": [], "pending": None, "failed": None,
                "now": (NOT_ENOUGH, "%d daily bars; the cycle needs %d" % (S.n, MIN_BARS), "neutral")}
    first = max(0, S.n - C.WINDOW) if first is None else first
    W = walk(S)
    broken = {(e.k, e.phase) for e in W["events"] if e.k >= first and failed_extreme(S, e, W["events"]) is not None}
    deduped = select(W["events"], first, cap=10 ** 6, broken=broken)
    fm = forming(S, W, deduped)
    k = S.n - 1
    shown = recent(deduped, any(e.phase in TURNS for e, _ in fm), first, broken=broken,
                   cap=10 ** 6, k_last=k)
    tk = [e.k for e in deduped if e.phase in TURNS]
    mj = majors(S, k, shown + [e for e, _ in fm], since=tk[-1] if tk else 0, broken=broken)
    if mj:
        shown = sorted(shown + mj, key=lambda e: e.k)
        # an undercut / exceeded extreme goes once the real extreme of its kind is drawn after it
        shown = [e for e in shown if (e.k, e.phase) not in broken
                 or not any(q.phase == e.phase and q.k > e.k for q in shown)]
    cap = max(1, SHOW_MAX - len(fm))
    if len(shown) > cap:
        shown = select(shown, first, cap=cap, broken=broken)
    fm = [(e, st) for e, st in fm if not any(q.k == e.k for q in shown)]
    nw = now(S, W, shown)
    sm = stage_mark(S, W, nw[0], shown + [e for e, _ in fm])
    if sm is not None and not any(q.k == sm[0].k for q in shown) and not any(e.k == sm[0].k for e, _ in fm):
        fm = (fm + [sm])[-FORM_MAX:]
        if len(shown) + len(fm) > SHOW_MAX:
            shown = shown[len(shown) + len(fm) - SHOW_MAX:]
    return {"phases": W["phases"], "events": W["events"], "shown": shown, "forming": fm, "pending": W["pending"],
            "failed": W["failed"], "now": nw, "legs": legs(S, W, first, nw[2]), "deduped": deduped}


def _to_mark(S, ev: Ev, asof: str, events: list, n_shown: int, i: int, status: Optional[str] = None) -> dict:
    d = S.t(ev.k)
    bear = ev.bear
    detail = {"phase": ev.phase, "confirmed": S.t(ev.conf), "stage": [REV, POP, XB, BNB, EXH, DROP, BXB].index(ev.phase)}
    if "base_hi" in ev.tags:
        detail["base"] = {"start": S.t(ev.tags["base_start"]), "hi": C.rp(ev.tags["base_hi"]),
                          "lo": C.rp(ev.tags["base_lo"])}
    why = ev.why
    if status is None:
        status = "confirmed"
        fq = failed_extreme(S, ev, events)
        if fq is not None:
            status = "broken"
            detail["failed"] = S.t(fq)
            why = "%s %s %s." % (why, "Undercut" if ev.phase == REV else "Exceeded", _md(S, fq))
    else:
        detail["confirmed"] = None          # forming at the right edge: not a printed stage yet
    pr = min(100, 40 + RANK[ev.phase] + int(30 * (i + 1) / max(1, n_shown)) - (10 if status == "broken" else 0))
    return K.mark("cycle", "marker", "bear" if bear else "bull", LABEL[ev.phase], anchors=(d, SLUG[ev.phase]),
                  priority=pr, status=status, hover_title="%s %s" % (LABEL[ev.phase], C.md(d, ref=asof)),
                  hover_text=why[:K.HOVER_TEXT_MAX], detail=detail, price=ev.price, d0=d,
                  at="high" if bear else "low")


UP_STAGES = (XB, BNB, EXH)
DOWN_STAGES = (BXB, REV)
DROP_DEFAULT = False      # r13 fix 9: the wedge drop is never drawn at levels 1-3 (0 of 9 ledger calls; level 4 shows it)


def state_line(S, W: dict) -> Optional[str]:
    """r13 fix 9, the cycle as a STATE (the team: "wedge pop 3/20, crossback day 4"): the turn that opened the live leg,
    the latest stage since, and the session count from that stage (its own bar is day 1), e.g. "Wedge pop 3/20 ->
    EMA crossback, day 4". None without a dated turn in the live leg."""
    P = W.get("phases") or []
    if not P:
        return None
    k = S.n - 1
    cur = P[-1]
    want = POP if cur.up else DROP
    start = min(cur.s, cur.resumed if cur.resumed is not None else cur.s)
    turns = [e for e in W.get("events") or [] if e.phase == want and start - 3 <= e.k <= k]
    if cur.turn_ev is not None and cur.turn_ev.phase == want and cur.turn_ev.k <= k:
        turns.append(cur.turn_ev)
    if not turns:
        return None
    op = max(turns, key=lambda e: e.k)
    kinds = UP_STAGES if cur.up else DOWN_STAGES
    st = [e for e in W.get("events") or [] if e.phase in kinds and op.k < e.k <= k]
    head = "%s %s" % (LABEL[op.phase], _md(S, op.k))
    if st:
        last = max(st, key=lambda e: e.k)
        return "%s → %s, day %d" % (head, LABEL[last.phase], k - last.k + 1)
    return "%s, day %d" % (head, k - op.k + 1)


def find(S, ctx, prev=None) -> dict:
    """Area entry point (AREA_API.md): the live leg and the one before it (v8 sparse, at most SHOW_MAX), oldest first,
    then the stage forming at the right edge (hollow), and `now` -> cycle_now."""
    r = read(S, first=ctx.w0)
    phase, line, tone = r["now"]
    P = r["phases"]
    nw = {"phase": phase, "line": line, "tone": tone, "d": ctx.asof,
          "leg": ({"up": P[-1].up, "since": S.t(P[-1].s)} if P else None), "legs": r.get("legs") or []}
    try:
        stl = state_line(S, {"phases": P, "events": r["events"]})
    except Exception:  # noqa: BLE001  the chip falls back to the phase word
        stl = None
    if stl:
        # the phase word joins the leg when it says something the leg does not (a pending turn against it, a test of
        # the EMAs, chop): "Wedge pop 9/12 -> Base n' break, day 19; wedge drop" never hides today's turn
        if phase and phase not in ("Up phase", "Down phase") and phase not in stl:
            stl = "%s; %s" % (stl, phase[0].lower() + phase[1:])
        nw["state"] = stl
    shown = r["shown"]
    n = len(shown) + len(r["forming"])
    out = [_to_mark(S, ev, ctx.asof, r["events"], n, i) for i, ev in enumerate(shown)]
    out += [_to_mark(S, ev, ctx.asof, r["events"], n, n - 1, status=st) for ev, st in r["forming"]]
    extra = []
    if SENS_EXTRAS:
        try:
            extra = sens_extras(S, ctx, r, out)
        except Exception:  # noqa: BLE001  the extras are optional; the default read still ships
            extra = []
    if not DROP_DEFAULT:
        drops = [m for m in out if m["label"] == LABEL[DROP]]
        out = [m for m in out if m["label"] != LABEL[DROP]]
        extra = [dict(m, sens=4) for m in drops] + extra
    return {"marks": out, "note": None, "card": None, "now": nw, "extra": extra}


# v6.13 sensitivity (owner 12/08): the stages a member sees at levels 4-5 of the cycle control. Every printed stage in
# the window (select's one-per-bar dedupe, the same walk and the same confirmation rules) that the sparse read left out
# (the live leg and the one before it, SHOW_MAX, SEC_MAX, HIST_BARS): within SENS_RECENT_4 sessions level 4, else 5.
SENS_EXTRAS = True
SENS_RECENT_4 = 126           # sessions: the default frame (compose.DEFAULT_VIEW_BARS)
SENS_PRIORITY = {4: 30, 5: 20}  # under every drawn stage's priority (those start at 40)


def sens_extras(S, ctx, r: dict, drawn: list) -> list:
    """The level 4-5 cycle marks: deduped printed stages not drawn, newest first."""
    k = S.n - 1
    have = {m["d0"] for m in drawn}
    out = []
    evs = sorted((e for e in r.get("deduped") or [] if S.t(e.k) not in have), key=lambda e: -e.k)
    for i, ev in enumerate(evs):
        lvl = 4 if k - ev.k <= SENS_RECENT_4 else 5
        m = _to_mark(S, ev, ctx.asof, r["events"], 1, 0)
        m["priority"] = max(1, SENS_PRIORITY[lvl] - i // 2)
        m["sens"] = lvl
        out.append(m)
    return out
