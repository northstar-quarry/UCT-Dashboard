"""Chart IQ v7, area `pattern`: chart patterns and setups (spec: lab/chart_iq_rebuild/v7/specs/pattern.md).

What a swing trader of the IBD / MarketSurge / Deepvue / Minervini / Qullamaggie school draws, and nothing more:

  1. THE BASE HISTORY. One pass over the whole series (up to five years) cuts it into bases the IBD way: a base starts at
     a left-side high reached after an advance and lasts until a close above its pivot. Each base is named with Deepvue's
     list (Cup w/ handle, Cup, Saucer, Double bottom, Flat base, High tight flag, Ascending base, Base on base, IPO base,
     Consolidation) or Minervini's VCP (with its contraction count), and counted (1st, 2nd, 3rd stage base; the count
     resets when a base undercuts the prior base's low). Bases in the visible year are drawn with their outcome.
  2. THE CURRENT PATTERN: the base, flag, pennant, triangle, wedge or head and shoulders price is in now (or broke out of
     in the last BREAKOUT_RECENT sessions), with its pivot (buy point) and a 5% buy zone; or a tight range that just
     broke DOWN (a bearish bracket, no buy point). At most one.
  3. THE CATALYSTS in view: PEG (power earnings gap), ER Gapper (an earnings gap UP that is not a PEG), ER gap down and
     HVE (the highest volume session in the bars we have). The word "EP" is never shown. Earnings sessions come from
     confirmed dates when routed, else from the report calendar tracked in the bars (earnings_calendar).
  4. THE SETUP of the last 3 sessions: Breakout, UnR (of a swing low, the base low, or the 50/200-day within 3 weeks),
     Pullback 10 EMA / 21 EMA / 50-day, Breakout retest, Pocket pivot, Inside day. At most one.

Fix round (owner proxy 12/07, 4.0/10 "a ZigZag indicator, not a base"): a base is drawn the way a pro draws it by hand
(`detail.path`, `detail.draw`): a flat base / consolidation / flag is a BRACKET (box, open on the right while forming),
a cup is ONE U under the lows (+ handle), a double bottom is a 5-point W, a VCP its contraction legs. A base starts at the
true left-side high (a 35-50% drop from it is a deep, unnamed, uncounted "Base", never a "Consolidation" from a lower
high under overhead supply); cups and Ws are capped at 35% (50% for a stock listed inside the data); a breakout fails
only within FAIL_WINDOW sessions; the pivot is a short stub at the right edge. The contract geometry stays v6 (box = top
rail pts + bottom rail pts2, bowl = support envelope, w = 5 pts; a past base is a `line`).

v8 (measured against hand-drawn charts, not opinion): the current pattern is read at the RIGHT EDGE first, the way a
trader draws it: a flag after a pole (two short rails on the pullback; converging = falling wedge, rising lows =
pennant), a triangle or wedge laid from the structure's major high through the next lower high (two pivots per line),
an inverse head and shoulders with its right shoulder still forming (flat neckline at the higher peak), a flat top
(price back at an older high it never closed over), a tight pause over a fresh breakout (base on base). A named base
still forming keeps the current slot and the edge read is drawn beside it (`second`). History is at most HIST_MAX named
bases mostly inside the window; old ER Gapper / ER gap down markers are left to the gap area's bands.

Every threshold is a module constant carrying the trader rule it encodes. Nothing reads past the as-of bar.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Optional

from . import common as C
from . import facts as F
from . import contract as K

AREA = "pattern"
USES_PREV = True                 # r15 H8: the composer passes yesterday's pattern marks (name hysteresis, hold_name)

# ---- swings ---------------------------------------------------------------------------------------------------------
SW_MIN, SW_ATR = 0.035, 1.5      # a swing is a reversal of >= 3.5% AND >= 1.5 ATR (percent of price): bases are % shapes

# ---- the base (IBD) -------------------------------------------------------------------------------------------------
BASE_MIN = 23                    # a base is 5+ weeks (23 sessions rounds to 5w; XLE 9-10/2026); shorter = a flag
TOP_AFTER = 5                    # ... and stayed under it for a week (a breakout-day wick is the breakout)
TOP_OVER = 0.02                  # a later high 2%+ over the left high means the base is not the one from that high (a 1%
                                 #     wick is the base's own high: AAPL 10/13/2026)
BASE_MAX = 325                   # ... and at most 65 weeks
DEPTH_MAX = 0.35                 # deeper than 35% is a correction, not a named base ...
ROUND_MAX = 0.35                 # ... a cup, saucer or double bottom too (IBD: about 33%; 50% only in a bear market,
                                 #     and a 47% "cup" over 40 weeks reads as a broken stock to this school: PLTR 2026)
DEPTH_MAX_ROUND = 0.50           # ... an IPO base may reach 50%; a 35-50% range from a true peak is a deep "Base"
                                 #     (drawn as a bracket, never named or counted: TSLA 2026, 40% off its high)
DB_NEAR_52W = 0.75               # r17 S3: a W may follow a shallower advance when its left high is within 25% of the 52w high
DB_EDGE_RECENT = 25              # r17 S3: a W at the right edge (second low in the last 5 weeks, price over its midpoint) ...
DB_EDGE_FLOOR_ATR = 1.0          # ... beats a falling wedge / descending triangle whose floor runs through its lows
PRIOR_ADV, PRIOR_ADV_BARS = 0.20, 130   # a base follows an advance of 20%+ off the lowest low of the prior ~6 months
NEAR_HIGH = 0.85                 # ... from a left high within 15% of the prior 6-month high (else a bear-rally top)
FAR_ADV = 0.30                   # ... or, from further down (a stage-1 base after a decline), an advance of 30%+
FLAT_DEPTH = 0.15                # flat base: <= 15% deep, 5+ weeks
FLAT_TOL = 0.04                  # ... and a flat top: highs within 4% of the pivot belong to the same base
FLAT_GUARD_PIVOT = True         # r18 S6: the name guard reads the reported depth (name_guard)
FLAT_RISE = 0.40                 # ... and does not trend: the regression rise of closes <= 40% of its height
CUP_MIN, CUP_DEPTH = 30, 0.12    # cup: 6+ weeks, 12%+ deep
CUP_LOW_POS = (0.2, 0.8)         # the low in the middle 60% of the cup (not a V at either end)
CUP_RECOVER = 0.80               # the right side rebuilds 80%+ of the depth
CUP_MEAN = 0.55                  # the cup's closes average in the lower 55% of its depth (it spends time down there)
CUP_LEFT = 0.80                  # once the left side is half way down, no rally back over 80% of the depth
CUP_BOTTOM = 0.12                # 12%+ of the cup's bars trade in its bottom quarter (rounded, not a V)
CUP_CRASH, CRASH_ATR = 0.10, 5.0 # a 10%+, 5-ATR one-day close drop on the left side is a breakdown, not a rounding
HANDLE_MIN, HANDLE_MAX = 5, 25   # a handle is 1-5 weeks ...
HANDLE_DEPTH = 0.15              # ... gives back <= 15% (IBD 8-12%, 15% in volatile names) ...
HANDLE_UPPER = 0.50              # ... and stays in the upper half of the cup
HANDLE_RIM = 3                   # r17 S5: an edge flag whose high is the cup's rim (within 3 sessions of where the cup's
HANDLE_RIM_OVER = 0.05           # walk ended, the rim at most 5% over the left high) is the cup's HANDLE
SAUCER_MIN, SAUCER_DEPTH, SAUCER_FLAT = 50, 0.30, 0.30   # saucer: 10+ weeks, <= 30% deep, 30%+ of bars in its bottom third
DB_MIN, DB_SEP = 23, 10          # double bottom: 5+ weeks (23 sessions; PLUG 2-3/2026), the lows 2+ weeks apart
DB_OVER = 0.01                   # the second low undercuts the first or ends within 1% over it (IBD: undercut)
DB_UNDERCUT = 0.05               # r15 H11: ... by at most 5% (a 10-17% undercut is a new low, not a W; the setup library
                                 # has no name for a deeper one, so it is not a double bottom)
DB_CLEAN = 0.60                  # ... and is a clean W: no rally back over 60% of the left side before the first low,
DB_MID_LEG = 0.05                # ... and no swing inside the middle legs that gives back 95%+ of the leg (a higher-low
                                 #     retest inside a leg is still a W: XLE 4/17-5/20/2026)
DB_LEFT_DOWN = 0.60              # the clean-W rally test starts once the left side has fallen 60% of the way to low 1
                                 #     (a lower high two days off the peak is part of the left side, not a rally)
LATER_TOP = 0.97                 # a later, cleaner base may replace a Consolidation only from a top within 3% of its
                                 #     left high (further down, the earlier high is overhead supply: XLE 3/30 vs 5/20)
DB_MID = 0.40                    # the middle peak rebuilds 40%+ of the depth
DB_LOW_ZONE = 0.30               # each low of the W sits in the bottom 30% of the base
DB_DEPTH = 0.12                  # a W is 12%+ deep; a shallower range with two dips is a flat base (with the middle-leg
                                 #     rule relaxed for XLE/AAPL 2026, depth is what keeps a flat base from reading as a W)
HTF_POLE, HTF_POLE_BARS, HTF_DEPTH, HTF_MAX = 1.00, 40, 0.25, 30   # high tight flag: +100% in 8 weeks, then <= 25% over <= 6w
# r15 H11: the pole is +100% (the setup library's textbook high tight flag: "flagpole up 100% or more over typically
# 4-8 weeks"; three charts named one on a 48-58% pole at 90% under a looser window)
FLAG_POLE, FLAG_POLE_BARS = 0.20, 25   # a flag (or pennant) needs a pole: +20% in 5 weeks into its high
FLAG_MIN, FLAG_DEPTH = 5, 0.15   # ... is 1-5 weeks (5 to BASE_MIN-1 bars) and gives back <= 15%
PEG_FLAG_NEAR, PEG_FLAG_DEPTH = 10, 0.25   # a flag starting within 10 sessions of a PEG: the gap is its pole
PEG_HOLD = 10                    # ... while the gap-day low held for the next 10 sessions
RANGE_DEPTH, RANGE_BREAK, RANGE_RECENT = 0.07, 0.01, 40   # a tight range (<= 7%) broken by a close 1% under its floor
                                                          # in the last 8 weeks: a bearish bracket (distribution)
ASC_PULL = (0.10, 0.20)          # ascending base: 3 pullbacks of 10-20% (IBD; r15 H11: 7% dips on a straight run were named one) ...
ASC_SPAN = (35, 95)              # ... over 7-19 weeks, each high and each low higher than the one before
ASC_GAP = 15                     # ... the next pullback starts within 3 weeks of the prior one's new high
BOB_ADV, BOB_NEAR = 0.20, 40     # base on base: a breakout that never advanced 20% before the next base began ...
BOB_FLOOR = 0.95                 # ... and the new base holds within 5% of the old pivot
BOB_EDGE_MIN = 10                # a pause over a pivot is a base on base once it has lasted 2 weeks (shorter: a flag)
IPO_BARS, IPO_MIN = 150, 15      # IPO base: the first base, starting within ~7 months of the first session, 3+ weeks
VCP_MIN_T, VCP_SHRINK = 2, 0.85  # VCP: 2+ contractions, each <= 85% of the one before ...
VCP_FIRST, VCP_LAST = 0.08, 0.12 # ... the first 8%+, the last <= 12%, under highs within 15% of the pivot
VCP_TOP = 0.85
FLAT_SHORT = 20                  # r17 S10: a 20-22 session range <= 15% deep after a 20%+ advance is a flat base, not a
                                 # flag (ledger flat bases p25 4.2 weeks; a 4-week base read Flag x15 in the library)
VCP_MIN_LEN = 20

BK_TIE = 5                       # two shapes whose pivots clear within a week of each other: the better-ranked name
MIN_LEN = {"Cup w/ handle": CUP_MIN, "Cup": CUP_MIN, "Saucer": SAUCER_MIN, "Double bottom": DB_MIN, "VCP": VCP_MIN_LEN,
           "IPO base": IPO_MIN, "High tight flag": 10}

# ---- states ---------------------------------------------------------------------------------------------------------
BUY_ZONE = 0.05                  # buy zone: pivot to +5%
FAIL_CUT = 0.08                  # a close 8% under the pivot (or under the base low) after a breakout fails it (IBD 7-8%)
FAIL_WINDOW = 30                 # ... within 6 weeks of the breakout; later damage belongs to the NEXT base (SPY 2026: a
                                 #     July breakout is not "failed" by a November selloff)
PIVOT_STUB = 12                  # the pivot line and buy zone are a short stub at the right edge, not a year-long box
EXTEND_CLEAR = 0.01              # a flat base never absorbs a high made after a close 1%+ over its earlier top (that
                                 #     close was a breakout: AAPL 11/2026 cleared 348 and ran to 360.83)
WORKED = 0.20                    # +20% from the pivot before failing = the breakout worked (and the base count advances)
BREAKOUT_RECENT = 15             # a breakout this many sessions old still makes its base "current"
RIGHT_SIDE = 0.60                # a forming base is drawn once price has rebuilt 60%+ of its depth ...
NEAR_PIVOT = 0.15                # ... and is within 15% of the pivot
DOWNTREND_BUILT = 0.75           # in a downtrend a forming base must be clean and 75%+ built
STAGE4_CLOSES = 2
HIST_CLIP = 0.35                 # ... and at least 65% of it inside the visible window
HIST_FAR = 0.25                  # ... within 25% of today's close (v8)
HIST_MAX_WITH_CUR = 1            # ... and only the prior one while a current pattern is drawn
HIST_MAX = 2                     # at most 2 historical bases in the visible window, named ones only (v8: the team draws
                                 #     the current structure and at most the prior base; a wall of old boxes is clutter)
SENS_HIST_MAX = 4                # v6.13 sensitivity: past named bases considered for levels 4-5 (newest first) ...
SENS_HIST_FAR = 0.50             # ... while price is within 50% of the pivot (HIST_FAR is the level-4 line)
SENS_PRIORITY = 40               # ... ranked under every drawn pattern mark
VIEW_MULT, VIEW_MIN, VIEW_MAX = 2.5, 90, 200   # the pattern view's zoom: 2.5x the current pattern, 90-200 sessions
BO_VOL = 1.4                     # under 1.4x the 50-day volume a breakout is "on light volume"

# ---- classical (current only) ---------------------------------------------------------------------------------------
CL_LOOK = (20, 120)              # a triangle / wedge spans 4-24 weeks
CL_TOUCHES = 5                   # ... 5+ touches in all (3 on each sloped line of a wedge or symmetrical triangle)
CL_TOUCH_ATR = 0.6               # a touch: a swing within 0.6 ATR of the line
CL_FLAT = 0.03                   # a "flat" line moves under 3% across the pattern
CL_GAP_ATR = 2.0                 # an opening gap of 2+ ATR inside the span: not a triangle or wedge
CL_RECENT = 10                   # the last touch (or the breakout) is within the last 10 sessions
WEDGE_DROP = 0.40                # a falling wedge spans at most a 40% decline (deeper is a collapse, not a pullback)
HS_SHOULDER = 0.10               # head and shoulders: shoulders within 10% of each other, the head 3%+ over both
HS_HEAD = 0.03
HS_MIN = 30                      # ... and span 6+ weeks from shoulder to shoulder
HS_SYM = (0.33, 3.0)             # ... the right shoulder 1/3x-3x as long as the left
HS_RECENT = 15                   # ... drawn while it is forming near the neckline or broke it in the last 15 sessions

# ---- the right-edge flag (v8: most hand-drawn patterns are short flags / falling wedges after a pole) ------------------
EF_BACK = 30                     # the pole's high is in the last 6 weeks ...
EF_MIN = 2                       # ... with 2+ sessions under it (traders post a flag on its 2nd or 3rd day)
EF_POLE, EF_POLE_ATR, EF_POLE_BARS = 0.15, 3.5, 25   # a pole: +15% and 3.5 ATR into the high within 5 weeks
EF_DEPTH, EF_RETRACE = 0.25, 0.70                    # the flag gives back <= 25% of price and <= 70% of the pole
EF_FLOOR_BACK, EF_WICK, EF_TOUCH = 3, 0.15, 0.25   # the floor: may start on the pole's last 3 lows; wick; a touch
EF_FLOOR_SHORT = 4               # ... only a flag under 4 sessions old reaches back (r17 S4: was 5; it has too few
                                 #     lows of its own; U 7/2025's 7-day wedge does not start on the gap day's low)
EF_RISE = 0.02                   # a pennant's floor rises 1%+ (a flat floor under falling highs is a flag)
EF_WEDGE, EF_WEDGE_MIN = 0.55, 5 # both rails falling and the width shrinking under 55%: a falling wedge (5+ sessions)
# r18 S3: a pennant by its regression rails (Bulkowski: a small symmetrical triangle after a pole). The drawn rails
# (_hug on the highs, _flag_floor on the lows) follow single bars: a floor through two lows reads flat under a coil
# whose lows rise (pennant 16.5% of the library at level 3, most of the misses read "Flag"). A flag of PN_MIN+
# sessions whose least-squares line through every high falls PN_SLOPE+ ATR a session, through every low after the
# high rises PN_SLOPE+, the two converging to under PN_CONV of the start width, is the pennant. (r17's slope test on
# the drawn rails renamed bull flags one for one; on 123 bull flag rows this test names 1.)
PN_ON = True
PN_MIN, PN_SLOPE, PN_CONV = 4, 0.03, 0.60
# r17 S1: the bear flag (Bulkowski: a sharp drop, then a 1-4 week drift up or sideways retracing under half of it).
# Library ranges (ledger): pole drop p25/50/75 13/20/31%, pole 10-29 sessions, flag 5-22 sessions, retrace p50 40%.
BF_BACK = 30                     # the pole's low is in the last 6 weeks ...
BF_LEN = (3, 20)                 # ... with a 3-20 session bounce that never undercut it ...
BF_DROP, BF_DROP_ATR, BF_POLE_BARS = 0.15, 3.5, 25   # ... after a drop of 15%+ and 3.5+ ATR within 5 weeks ...
BF_RETRACE = 0.50                # ... retracing at most half of the drop ...
BEAR_SECOND = ("Rising wedge", "H&S top")   # r17 S1 gate: the bearish classics this read adds (a descending triangle
                                            # added here raised its near-miss false names 20.6% -> 26.5%)
BF_FLOOR = -0.02                 # ... on a rising or flat floor (lows regression >= -0.02 ATR per session) ...
BF_UP_POLE = 0                   # r18 S5 (gate: OFF; at 3 bear flag 45.6 -> 37.8%, near-miss false names 3.0 -> 3.0,
                                 # confusable 4.3 -> 3.6: it cut 7 library bear flags to drop one false read). At 3:
                                 # over the 200-day the second half of the pole's drop takes 3+ sessions: a
                                 # one- or two-day drop at the end of a falling wedge in an uptrend is no bear flag pole
                                 # (CW 2/2025: a 2-day flush under a 6-week wedge, the 4-day bounce read "Bear flag")
                                 # ... and price under the 21 EMA or the 50-day (it is weak)
# r18 S1: the rising wedge (Bulkowski: both rails rise and converge, the floor steeper; bearish). Laid on the
# structure's coarse swings (a reversal of 2.5x the median ATR%, 4-15%: the classic swings, not every 1.5-ATR wiggle)
# from a swing low, the last RW_PIVOTS swings of RW_LOOK sessions, a regression line through the highs and one
# through the lows. The 1.5-ATR swings put the start in the last 6 weeks of a 4-month wedge (1 of 59 library rows).
WARN_SECOND = ("Rising wedge", "H&S top")  # r18 gate S1: as a second mark these rank under the setup, the
WARN_PRIORITY = 74                            # words and a recent catalyst (a rising wedge at 88 pushed 3 weeks tight
                                              # to level 4: 83.0 -> 61.7%)
RW_LOOK, RW_PIVOTS, RW_MIN = 120, 6, 20          # 4-24 weeks, the last 6 swings, starting on a swing low
RW_ZZ = (2.5, 0.04, 0.15)                        # swing size: 2.5x the median ATR% of 500 sessions, kept in 4-15%
RW_TOP, RW_FLOOR = 0.03, 0.04                    # the top rail rises 3%+ (a flatter top is an ascending triangle),
                                                 # the floor 4%+ and faster than the top ...
RW_CONV = 0.75                                   # ... converging: the width at the end under 75% of the start
RW_ON = True
RW_FROM_LOW = True               # r18 render check: the wedge starts at its lowest swing low
RW_INSIDE = 0.90                                 # 90%+ of the closes within 0.5 ATR of the rails
RW_HEIGHT = 0.35                                 # at most 35% tall at its start
# r18 S2: head and shoulders on the same coarse swings (the 1.5-ATR swings split a shoulder into two or three swings:
# H&S top 5.5% of the library at level 3). Five alternating swings (H L H L H for a top), the right shoulder in the
# last HS2_RECENT sessions, the head HS_HEAD+ beyond both shoulders, shoulders within HS_SHOULDER of each other and
# HS_SYM in time, after a HS2_PRIOR+ move into the left shoulder; price at or through the neckline (top: a close
# at most HS2_NECK_UP over it; inverse: at most HS2_NECK_DN under it).
HS2_ON = True
IHS2_ON = True
HS2_LOOK, HS2_RECENT, HS2_MIN = 160, 20, 30
HS2_PRIOR = 0.12
HS2_NECK_UP, HS2_NECK_DN = 0.02, 0.05
# r19 B4 (owner 12/09, ADNT 10/2024 drew an H&S top on a 12% bounce): a top needs a real uptrend into its left shoulder,
# an advance of HS_PRIOR_ADV+ from the lowest low of the HS_PRIOR_LOOK sessions before it, or the shoulder over a 200-day
# that rose over the HS_PRIOR_RISE sessions before. One that fails ships at level 5 (Pattern.weak). The inverse keeps its
# own prior-decline tests (a 25% rule there halved the traders' drawn inverse H&S at level 3).
HS_PRIOR_ADV = 0.25
HS_PRIOR_LOOK = 60
HS_PRIOR_RISE = 22
# a triangle / wedge drawn from the structure's major high (two pivots per line, not five touches)
IH_LOOK, IH_GAP, IH_SIDE = 80, 8, 45   # inverse H&S: the head in the last 16 weeks, 8+ sessions back; the left side 9w
IH_RALLY = 0.04                  # ... a 4%+ rally from the left shoulder to the first neckline peak
IH_SHOULDER = 0.03               # r16 N1: each shoulder 3%+ over the head (8% was tried: it lost a truth iHS in the gate)
IH_SH = 2.0                      # ... the shoulders' depths under their neckline peaks within 2x of each other
IH_FLAT = 0.06                   # ... neckline peaks within 6%: a FLAT neckline at the higher one (how it is drawn)
IH_DEPTH, IH_MAXD = 0.08, 0.40   # ... the head 8-40% under the neckline
IH_PRIOR = 0.12                  # ... after a decline of 12%+ into the left shoulder
IH_LOW = 0.75                    # ... each shoulder low in the lower 75% of the head-to-neckline height (v8 ARKK 5/2025:
                                 #     shoulders 46.9 / 48.5 under a 54.5 neckline over a 38.6 head sit at 60-70%)
IH_FALL = 0.02                   # ... a right neckline peak 2%+ under the left one: the neckline FALLS through both
                                 #     (ARKK: drawn 54.51 -> 52.58, not flat at the higher)
IH_UPPER = 0.50                  # ... price in the upper half of the head-to-neckline height
IH_MAXLEN = 75                   # ... at most 15 weeks from the left shoulder to today
IH_TRI_EARLY = 10                # a triangle starting 2+ weeks before an iHS's left shoulder is the structure
IH_NEAR = 0.05                   # ... price not more than 5% over the neckline
FT_LOOK, FT_MIN, FT_RECENT = 130, 20, 15   # flat top: the high 4-26 weeks back, retested in the last 3 weeks
FT_TOL, FT_OVER = 0.025, 0.01    # ... the retest within 2.5% under it (or a 1% wick over it), never a close over it
FT_DEPTH, FT_FLAT = (0.08, 0.35), 0.15   # ... after an 8-35% pullback (r15 H11: named a flat base to 15%, else Consolidation)
FT_CLEAN = 0.25                  # ... a clean flat top to 25% (the selection's clean flag, unchanged by H11)
FT_SUPPLY = 250                  # ... and that top is the high of the year before it (no overhead supply)
FT_NEAR = 0.10                   # ... and price within 10% of the top now
RAIL_START_GUARD = False         # r16 N7: OFF. Measured on the gate: it lost 1.7 truth patterns (the team draws some of
                                 # these late-floor triangles); the classic finder keeps its own first-third rule
RAIL_START_SHARE = 1.0 / 3       # r16 N7: a triangle's two rails start within the first third of its span (a floor
                                 # starting three months after the top line was two drawings, not one triangle)
TL_LOOK = (12, 120)              # the major high is 12-120 sessions back
TL_SEP = 6                       # each line's second pivot is 6+ sessions from its anchor
TL_CONV = 0.80                   # the lines converge: today's width <= 80% of the width at the start
TL_HEIGHT = 0.40                 # the pattern is at most 40% tall at its start ...
TL_HEIGHT_DESC = 0.50            # ... a descending triangle over a flat floor 50% (v8: CIFR's Nov-Feb triangle from 25.52
                                 #     over a 13.1 floor is 49% tall; NBIS's 45% "triangle" in a cup is not one)
TL_APEX = 0.15                   # ... and not yet at the apex (width still 15%+ of the start)
TL_FLAT = 0.03                   # a "flat" line moves under 3% across the pattern
TL_BREAK = 1                     # today may be the breakout (the lines are laid on the bars before it) ...
TL_BREAK_MAX = 3                 # ... or the breakout is up to 3 sessions old (AFRM 11/2024: out of the wedge 11/6, posted 11/8)
TL_SLACK = 0.35                  # closes stay inside the lines within 0.35 ATR
TL_WICK = 0.30                   # a wick may poke through a line by 0.3 ATR (traders draw through the bodies' extremes)
TL_SHAKE = 2                     # ... and up to 2 more bars may wick through further if they close back inside (EVGO 8/5/24)
TL_LBACK = 12                    # the floor may start up to 12 sessions before the major high: the pole's last lows (FLGT
                                 #     11/14/25, AFRM 10/10/24, EVGO 7/12/24) or the slide's low before a lower high (IBIT 11/21/25)
TL_PIV = 2                       # a line's pivots: 2-bar fractals
TL_TOUCH = 0.5                   # a pivot within 0.5 ATR of a line touches it
TL_MIN_TOUCH = 4                 # 4+ touches on the two lines together, 2+ on each (anchors included; HPE 7/2024 is 2+2)
TL_RECLAIM = 2                   # ... a close through it too, when the next 2 sessions close back inside
TL_SHAKE_COST = 0.75             # each shakeout a line needs costs it 3/4 of a touch (CENX 3/2025: the flat 16.4 floor
                                 #     across two lows beats a falling line that two lows pierce)
TL_FLAT_PREF = 1.0               # a horizontal line (the key lows, a flat top) wins a near tie: traders draw levels flat
TL_MAJOR, TL_MAJOR_PREF = 20, 3  # a high that is also the high of the month before it is the structure's major high
OUT_RANGE = 2.5                  # an event spike the trader masks out of the fit: a 2.5+ ATR range or a CL_GAP_ATR gap
OUT_MAX = 2                      # ... at most 2 in a pattern (more is an event chart, not a coil)

# ---- catalysts ------------------------------------------------------------------------------------------------------
EV_VOL = 2.0                     # a catalyst marker: an earnings session that opened 3%+ away on 2x+ the 50-day volume
EV_PARTNER_GAP = 0.025           # (a confirmed report session needs only a 2.5% gap or 2x volume)
HVE_VM = 2.0                     # HVE: the highest-volume session in the bars we have, at 2x+ its 50-day average
# earnings inference without confirmed dates: TRACK the report calendar. Start from the strongest reaction session
# (big volume x (opening gap + half the day's move), the volume high of +-10 sessions), step one fiscal quarter
# (91.3 days) at a time both ways, take the strongest reaction within +-18 days of the expected date (a small pull to the
# expected date breaks ties) and re-centre on it (report dates drift through the year). The calendar is trusted only
# when 70%+ of the quarters show a reaction; a stock whose reports barely move it falls back to the gap area's stricter
# year-over-year rule. Measured on the 12 tuning names: keeps CRWV 8/12 and 11/11, NKE 6/27, PLTR, CRWD, MSFT, ANF.
QD_DAYS, Q_WIN, Q_PULL = 91.31, 18, 0.004
REACT_VM, REACT_MIN, REACT_LOCAL = 1.5, 0.06, 10
TRACK_QUALITY = 0.70
SUSPECT_GAP, SUSPECT_ATR = 0.15, 8.0   # an opening gap of 15%+ AND 8x+ the quietest daily range of the prior 6 weeks
                                       # is checked as a data error (NVDA 11/23/2026 +33% on a $3.6T stock), not a PEG

# ---- setups ---------------------------------------------------------------------------------------------------------
SETUP_LOOK = 3
EMA_TOUCH, EMA_EXT = 0.005, 0.04 # a pullback: the low within 0.5% of the EMA after a high 4%+ over it in 10 sessions
IN_TOP = 0.60
MA50_EXT, MA50_TOUCH, MA50_UNDER, MA50_FAIL = 0.08, 0.01, 0.015, 0.03   # Pullback 50-day: after a run 8%+ over it, a low
                                                                        # within 1% (an undercut to 1.5% allowed), and
                                                                        # a close 3% under it ends it
UNR_LOOK, UNR_SLACK = 15, 0.01   # UnR of the 50-day / 200-day: the undercut in the last 15 sessions, held since

PRIORITY = {"shape": 95, "pivot": 92, "second": 88, "setup": 82, "failed_bo": 80, "event_recent": 76, "hist": 72, "peg": 62,
            "hve": 56, "event": 46}
FB_CUT = 0.03                    # r17 S7: a failed breakout = the first close 3%+ back under the pivot ...
FB_WINDOW = 15                   # ... within 15 sessions of the breakout (the traders' failure; FAIL_CUT 8% stays the sell rule)
FB_RECENT = 20                   # ... marked while it is in the last 4 weeks
WORD_ROOM = None                 # r17 S9 gate: no room rule. With 3 (the pattern ladder at level 3) failed breakout fell
                                 # 35.8 -> 13.4% and 3 weeks tight 70 -> 30%; the PEG it protected was lost to the
                                 # Slingshot / Exhaustion words, now off (None = every word at the default level)
# r17 S9: the traders' words the engine lacked
SLING_UNDER = 3                  # Slingshot: a close over the 4-EMA of the highs after 3+ closes under it, in an uptrend
                                 # (21 EMA over a rising 50-day, close over the 50-day), in the last SETUP_LOOK sessions
TWT_WEEKS, TWT_SPREAD = 3, 0.015 # 3 weeks tight: 3 weekly closes within 1.5% ...
TWT_ADV, TWT_ADV_BARS = 0.20, 60 # ... after a 20%+ advance off the 12-week low, in an uptrend
# r17 S9 gate (structures train, L3): Slingshot 0 -> 75.0% but its confusable false names 0 -> 9.2% (pullback / EMA
# crossback examples read Slingshot); Exhaustion gap 0 -> 45.2%, confusable false names 0 -> 10.0%. Both measured and
# OFF until the owner rules on the overlap (the detectors stay, tested); 3 weeks tight (0 -> 70.2%, no false name) is on
SLINGSHOT_ON = False
# r19 B6 (owner 12/09: "even the highest sensitivity misses a lot of stuff"): level 5 draws every shape a detector found
# that the read did not pick (L5_MAX newest first, named shapes; an unnamed range only while forming), plus the words
# that are off at the default levels (slingshot, exhaustion gap). Levels 1-4 never change.
L5_ON = True
L5_MAX = 10
L5_PRIORITY = 20
EXHAUSTION_ON = False
CONSOL_DROP = 14                 # a past Consolidation ranks under a past PEG
HIST_STEP = 8                    # each older historical base ranks 8 lower
EVENT_RECENT = 40

NOTE_DOWNTREND = "Downtrend: no long pattern"
NOTE_STAGE4 = "Under the 200-day: no long base yet"
NOTE_NONE = "No base a trader would act on right now"

DOWN_PIVOT_ATR = 1.0             # r16 N2: in a downtrend a forming bull pivot more than 1 ATR over the close is level 4
STATUS = {"reclaimed": "confirmed", "broke out": "confirmed", "forming": "forming", "buy zone": "confirmed", "extended": "confirmed", "retest": "active",
          "worked": "confirmed", "failed": "broken", "open": "confirmed", "broke down": "confirmed"}
LONG_NAMES = ("Cup w/ handle", "Cup", "Saucer", "Double bottom", "Flat base", "Ascending base", "Base on base",
              "IPO base", "Consolidation", "VCP", "High tight flag", "Base")
UNNAMED = ("Consolidation", "Base")      # drawn as a dashed bracket; never counted
SHORT_NAMES = ("Flag", "PEG flag", "Pennant")
CLASSIC_BULL = ("Asc. triangle", "Sym. triangle", "Falling wedge", "Inverse H&S")
CLASSIC_BEAR = ("Desc. triangle", "Rising wedge", "H&S top", "Bear flag")
RANK = {"Cup w/ handle": 9, "High tight flag": 9, "Double bottom": 8, "Saucer": 8, "Cup": 7, "Ascending base": 7,
        "VCP": 7, "Flat base": 6, "Base on base": 6, "IPO base": 5, "PEG flag": 6, "Flag": 5, "Pennant": 5,
        "Inverse H&S": 6, "Asc. triangle": 5, "Falling wedge": 5, "Sym. triangle": 3, "H&S top": 6,
        "Desc. triangle": 4, "Rising wedge": 4, "Bear flag": 4, "Consolidation": 1, "Base": 0}
FULL = {"Cup w/ handle": "Cup with handle", "Saucer": "Saucer", "Asc. triangle": "Ascending triangle",
        "Desc. triangle": "Descending triangle", "Sym. triangle": "Symmetrical triangle",
        "H&S top": "Head and shoulders top", "Inverse H&S": "Inverse head and shoulders"}


# ---- the pattern ----------------------------------------------------------------------------------------------------
@dataclass
class Pattern:
    name: str                       # vocabulary name (LONG_NAMES, SHORT_NAMES, CLASSIC_*)
    k0: int                         # first bar (the left-side high for a base)
    k1: int                         # last bar (the bar before the breakout, or the as-of bar)
    top: float                      # left-side high
    pivot: float
    pivot_k: int
    low: float
    low_k: int
    path: list = field(default_factory=list)     # [(k, price)] connected swing pivots tracing it
    shape: str = "box"              # box | bowl | w
    pts: list = field(default_factory=list)
    pts2: list = field(default_factory=list)
    bk: Optional[int] = None        # breakout (or breakdown) bar
    state: str = "forming"
    role: str = "bull"
    stage: Optional[int] = None     # base count
    contractions: list = field(default_factory=list)
    handle: Optional[tuple] = None  # (k_start, k_end, high, low)
    facts: list = field(default_factory=list)    # extra hover sentences
    lines: list = field(default_factory=list)    # [[(k, p), (k, p)], ...] boundary lines (triangles, wedges, necklines)
    after_peg: Optional[int] = None
    long: bool = True
    clean: bool = True
    peak_gain: float = 0.0
    fail_k: Optional[int] = None
    weak: bool = False              # r19 B4: failed a strictness rule (H&S prior move); drawn at sensitivity 5 only

    @property
    def depth(self) -> float:
        hi = max(self.top, self.pivot) if self.role == "bull" else self.top
        return 1 - self.low / hi if hi else 0.0

    @property
    def length(self) -> int:
        return self.k1 - self.k0 + 1


# ---- swings ---------------------------------------------------------------------------------------------------------
def swings(S) -> list:
    """Percent zigzag on highs and lows: [(k, price, 'H'|'L')], alternating, oldest first. A swing is confirmed by a
    reversal of max(SW_MIN, SW_ATR x ATR%) from it; the last, unconfirmed extreme is appended too (drawing only)."""
    n = S.n
    if n < 3:
        return []

    def thr(k):
        return max(SW_MIN, SW_ATR * S.atr[k] / S.c[k]) if S.c[k] > 0 else SW_MIN

    out, trend, hk, lk = [], 0, 0, 0
    for k in range(1, n):
        if trend >= 0:
            if S.h[k] > S.h[hk]:
                hk = k
            if hk < k and S.l[k] <= S.h[hk] * (1 - thr(hk)):
                if trend == 0 and lk < hk:
                    out.append((lk, S.l[lk], "L"))
                out.append((hk, S.h[hk], "H"))
                trend, lk = -1, k
                continue
        if trend <= 0:
            if S.l[k] < S.l[lk]:
                lk = k
            if lk < k and S.h[k] >= S.l[lk] * (1 + thr(lk)):
                if trend == 0 and hk < lk:
                    out.append((hk, S.h[hk], "H"))
                out.append((lk, S.l[lk], "L"))
                trend, hk = 1, k
    if trend == -1:
        out.append((lk, S.l[lk], "L"))
    elif trend == 1:
        out.append((hk, S.h[hk], "H"))
    return out


def _crash(S, a: int, b: int) -> bool:
    return any(S.c[j] / S.c[j - 1] - 1 <= -CUP_CRASH and S.c[j - 1] - S.c[j] >= CRASH_ATR * S.atr[j - 1]
               for j in range(max(a, 1), b + 1))


def _rise(S, k0: int, k1: int, P: float, L: float) -> float:
    ys = S.c[k0:k1 + 1]
    n = len(ys)
    if n < 3:
        return 0.0
    mx = (n - 1) / 2.0
    my = sum(ys) / n
    den = sum((x - mx) ** 2 for x in range(n))
    sl = sum((x - mx) * (y - my) for x, y in zip(range(n), ys)) / max(1e-9, den)
    return sl * (n - 1) / max(1e-9, P - L)


def _first_close_over(S, price: float, start: int, end: Optional[int] = None) -> Optional[int]:
    end = S.n - 1 if end is None else end
    for j in range(max(0, start), end + 1):
        if S.c[j] > price:
            return j
    return None


# ---- one segment -> its name ----------------------------------------------------------------------------------------
class _Ctx:
    """Per-chart facts the classifier needs (computed once)."""

    def __init__(self, S, sw, ipo: bool, pegs: list):
        self.S, self.sw, self.ipo, self.pegs = S, sw, ipo, pegs
        self.sw_k = [s[0] for s in sw]
        self.had_base = False       # an IPO base is the FIRST base after the listing


def _inner(cx: _Ctx, a: int, b: int) -> list:
    """Swings with a < k <= b."""
    import bisect
    i = bisect.bisect_right(cx.sw_k, a)
    j = bisect.bisect_right(cx.sw_k, b)
    return cx.sw[i:j]


def _prior_ok(cx: _Ctx, k0: int) -> bool:
    S = cx.S
    if cx.ipo and k0 <= IPO_BARS:
        return True
    a = max(0, k0 - PRIOR_ADV_BARS)
    if k0 - a < 20:
        return False
    lo = min(S.l[a:k0 + 1])
    hi = max(S.h[a:k0 + 1])
    adv = S.h[k0] / lo - 1
    return adv >= (PRIOR_ADV if S.h[k0] >= NEAR_HIGH * hi else FAR_ADV)


def _near_52w(S, k0: int) -> bool:
    """r17 S3: the bar's high is within 25% of the highest high of the year before it."""
    return S.h[k0] >= DB_NEAR_52W * max(S.h[max(0, k0 - 252):k0 + 1])


def _edge_double_bottom(cx: _Ctx) -> Optional[Pattern]:
    """r17 S3: the W at the right edge: from the latest left high nothing has cleared since (a swing high 5+ weeks
    back, after an advance or near the 52-week high), a double bottom whose second low is in the last DB_EDGE_RECENT
    sessions, with price over the W's midpoint, not failed."""
    S = cx.S
    n = S.n
    end = n - 1
    for A, pA, kind in reversed(cx.sw):
        if kind != "H" or A > end - DB_MIN + 1:
            continue
        if A < end - PRIOR_ADV_BARS:
            break
        if max(S.h[A + 1:n]) > pA:
            continue
        if not (_prior_ok(cx, A) or _near_52w(S, A)):
            continue
        L = min(S.l[A:n])
        if 1 - L / pA > ROUND_MAX:
            continue
        w = _double_bottom(cx, A, end, pA, L, _inner(cx, A, end))
        if w is None:
            continue
        a, m, b = w._w                                   # noqa: SLF001
        if b[0] < end - DB_EDGE_RECENT or S.c[end] <= (m[1] + L) / 2:
            continue
        _resolve(S, w)
        if w.bk is not None:
            if w.bk < end - BREAKOUT_RECENT + 1:
                continue
            _live_state(S, w)
            if w.state == "failed":
                continue
        return w
    return None


def _floor_on(p: Pattern, ks: list, S) -> bool:
    """r17 S3: the pattern's lower rail runs through these bars' lows (within DB_EDGE_FLOOR_ATR ATR)."""
    if not p.lines or len(p.lines) < 2:
        return False
    (a0, pa0), (a1, pa1) = p.lines[1][0], p.lines[1][-1]
    if a1 == a0:
        return False
    d = lambda k: pa0 + (pa1 - pa0) * (k - a0) / (a1 - a0)        # noqa: E731
    return all(abs(S.l[k] - d(k)) <= DB_EDGE_FLOOR_ATR * S.atr[k] for k in ks)


def _pole(S, k0: int, bars: int) -> float:
    a = max(0, k0 - bars)
    return S.h[k0] / min(S.l[a:k0 + 1]) - 1


def classify(cx: _Ctx, k0: int, E: Optional[int]) -> Optional[Pattern]:
    """The best name for the segment from the left high k0 to E (the first close over the running high; None = still
    in it). Returns None when it is not a base or a flag."""
    S = cx.S
    n = S.n
    end = (E - 1) if E is not None else n - 1
    if end - k0 + 1 < FLAG_MIN:
        return None
    P0 = S.h[k0]
    lk = min(range(k0, end + 1), key=lambda j: S.l[j])
    L = S.l[lk]
    depth = 1 - L / P0
    seg_n = end - k0 + 1
    if depth > DEPTH_MAX_ROUND or seg_n > BASE_MAX or depth <= 0:
        return None
    top = max(S.h[k0:end + 1])
    top_k = max(range(k0, end + 1), key=lambda j: S.h[j])
    if top > P0 * (1 + TOP_OVER) and seg_n >= BASE_MIN and end - top_k >= TOP_AFTER:
        return None                 # price traded through the left high and came back in: that high is not the top
    inner = [s for s in _inner(cx, k0, end)]
    ipo = cx.ipo and k0 <= IPO_BARS and not cx.had_base

    def mk(name, pivot, pivot_k, **kw):
        p = Pattern(name=name, k0=k0, k1=end, top=P0, pivot=pivot, pivot_k=pivot_k, low=L, low_k=lk, **kw)
        return p

    # r17 S10: a 4-week range, <= 15% deep and not trending, after an advance is a flat base (not a flag); a high
    # tight flag's pole still wins
    if FLAT_SHORT <= seg_n < BASE_MIN and depth <= FLAT_DEPTH and _rise(S, k0, end, top, L) <= FLAT_RISE \
            and not (_pole(S, k0, HTF_POLE_BARS) >= HTF_POLE and depth <= HTF_DEPTH) and _prior_ok(cx, k0) \
            and not any(0 <= k0 - g <= PEG_FLAG_NEAR for g in cx.pegs):
        return mk("Flat base", top, max(range(k0, end + 1), key=lambda j: S.h[j]))
    # short: flags, pennants, PEG flags, high tight flags
    if seg_n < BASE_MIN and not (ipo and seg_n >= IPO_MIN):
        peg = next((g for g in cx.pegs if 0 <= k0 - g <= PEG_FLAG_NEAR), None)
        if peg is not None and depth <= PEG_FLAG_DEPTH:
            return _flag(cx, mk, k0, end, "PEG flag", after_peg=peg)
        if _pole(S, k0, HTF_POLE_BARS) >= HTF_POLE and depth <= HTF_DEPTH:
            return _flag(cx, mk, k0, end, "High tight flag")     # r13 fix 6: checked before Flag, any length
        if _pole(S, k0, FLAG_POLE_BARS) >= FLAG_POLE and depth <= FLAG_DEPTH:
            return _flag(cx, mk, k0, end, "Flag")
        return None
    if not _prior_ok(cx, k0):
        # r17 S3: a W after a shallower advance still counts when its left high is near the 52-week high (structure
        # library: Ws after a 20-30% advance were dropped, 41% of the scan misses)
        if depth <= ROUND_MAX and _near_52w(S, k0):
            return _double_bottom(cx, k0, end, P0, L, inner)
        return None
    if seg_n <= HTF_MAX and _pole(S, k0, HTF_POLE_BARS) >= HTF_POLE and depth <= HTF_DEPTH:
        return _flag(cx, mk, k0, end, "High tight flag")
    cands = []
    # a young stock (listed inside the bars we hold) corrects deeper: IBD allows its cups and Ws to 50% (CRWV 2026)
    if depth <= (DEPTH_MAX_ROUND if cx.ipo else ROUND_MAX):
        db = _double_bottom(cx, k0, end, P0, L, inner)
        if db is not None:
            cands.append(db)
        cup = _cup(cx, k0, end, P0, L, lk, mk)
        if cup is not None:
            cands.append(cup)
    if depth <= DEPTH_MAX:
        vcp = _vcp(cx, k0, end, P0, L, inner)
        if depth <= FLAT_DEPTH and _rise(S, k0, end, top, L) <= FLAT_RISE:
            cands.append(mk("Flat base", top, max(range(k0, end + 1), key=lambda j: S.h[j])))
        if vcp is not None:
            ks, cs, piv_k, legs = vcp
            p = mk("VCP", S.h[piv_k], piv_k)
            p.contractions = cs
            p._legs = legs          # noqa: SLF001  the contraction legs, for the drawing
            cands.append(p)
        cands.append(mk("Consolidation", top, max(range(k0, end + 1), key=lambda j: S.h[j]), clean=False))
    elif ipo and seg_n >= IPO_MIN:
        cands.append(mk("IPO base", top, max(range(k0, end + 1), key=lambda j: S.h[j])))
    elif seg_n >= BASE_MIN:
        # 35-50% off a true peak: a deep base, drawn as a quiet bracket from the real left-side high (its pivot is that
        # high), never named, never counted. Without it the walk let a lower high inside it start a "base" under
        # unbroken overhead supply (TSLA 2026: a 454.30 pivot under the 498.83 high).
        cands.append(mk("Base", top, max(range(k0, end + 1), key=lambda j: S.h[j]), clean=False))
    if not cands:
        return None
    # the market trades the pivot it clears first: among the named shapes, the one whose pivot was cleared first wins
    # (MSFT 2025-26: the W's middle peak was cleared in August; calling the whole thing a 64-week cup with a handle
    # pivot in November skips the breakout that happened); ties within BK_TIE sessions go to the shape rank
    named = [p for p in cands if p.name != "Consolidation"]
    if len(named) > 1:
        for p in named:
            _resolve(S, p)
        first = min((p.bk if p.bk is not None else n + BK_TIE) for p in named)
        named = [p for p in named if (p.bk if p.bk is not None else n + BK_TIE) <= first + BK_TIE]
        best = max(named, key=lambda p: RANK[p.name])
        best.k1, best.bk, best.state = end, None, "forming"
    else:
        best = max(cands, key=lambda p: RANK[p.name])
    if ipo and best.name in ("Consolidation", "Flat base"):
        best.name = "IPO base"
        best.clean = True
    # VCP contractions are a fact of any base (Minervini reads cups and flat bases as VCPs too)
    if best.name != "VCP" and depth <= DEPTH_MAX:
        v = _vcp(cx, k0, end, P0, L, inner)
        if v is not None:
            best.contractions = v[1]
    best.k1 = end
    return best


# r13 fix 6: ONE naming function for every two-rail pattern (the flag walk, the right-edge flag, the swing-fit
# triangles / wedges and the major-high triangles named the same rails three different ways).
NR_FLAT = 0.03          # a rail that moves under 3% of the mid price across the pattern is flat ...
NR_FLAT_ATR = 0.5       # ... a short flag's rail: under 0.5 ATR
NR_CONV = 0.80          # the rails converge when the width at the end is under 80% of the width at the start


def name_from_rails(ru: float, rd: float, w0: float, w1: float, flat: float = NR_FLAT, short: bool = False,
                    htf: bool = False) -> Optional[str]:
    """The trader's name for two rails. ru / rd: the top / bottom rail's move across the pattern as a share of the mid
    price; w0 / w1: the width at the start / end; flat: the share under which a rail is flat. short = the flag family
    after a pole: High tight flag (htf: the pole qualifies; checked first), falling highs over rising lows a Pennant,
    both rails falling and converging a Falling wedge, else a Flag. Otherwise: flat top + rising floor Asc. triangle,
    falling top + flat floor Desc. triangle, falling top + rising floor Sym. triangle, both falling and converging
    Falling wedge, both rising and converging Rising wedge, else None (parallel rails are a channel, not a pattern)."""
    conv = w0 > 0 and 0 < w1 < NR_CONV * w0
    if short:
        if htf:
            return "High tight flag"
        if ru < -flat and rd > flat:
            return "Pennant"
        if ru < -flat and rd < -flat and conv:
            return "Falling wedge"
        return "Flag"
    if abs(ru) <= flat and rd > flat:
        return "Asc. triangle"
    if ru < -flat and abs(rd) <= flat:
        return "Desc. triangle"
    if ru < -flat and rd > flat:
        return "Sym. triangle"
    if ru < -flat and rd < -flat and conv:
        return "Falling wedge"
    if ru > flat and rd > flat and conv:
        return "Rising wedge"
    return None


def _lsq_pennant(S, hk: int, end: int):
    """r18 S3: the pennant's regression rails from the flag high hk to end (PN_*), each moved out to its farthest bar,
    or None when they do not read a pennant. Returns ((k, p) top start, top end, floor start, floor end)."""
    if not PN_ON or end - hk < PN_MIN:
        return None
    ks = list(range(hk, end + 1))
    su, iu = _lsq(ks, [S.h[j] for j in ks])
    sd, idn = _lsq(ks[1:], [S.l[j] for j in ks[1:]])
    a = S.atr[end]
    w0, w1 = (iu + su * hk) - (idn + sd * hk), (iu + su * end) - (idn + sd * end)
    if a <= 0 or w0 <= 0 or su >= -PN_SLOPE * a or sd <= PN_SLOPE * a or w1 > PN_CONV * w0:
        return None
    ou = max(S.h[j] - (iu + su * j) for j in ks)
    od = min(S.l[j] - (idn + sd * j) for j in ks[1:])
    u = lambda k: iu + ou + su * k                         # noqa: E731
    d = lambda k: idn + od + sd * k                        # noqa: E731
    if u(end) <= d(end):
        return None
    return (hk, u(hk)), (end, u(end)), (hk, d(hk)), (end, d(end))


def _short_name(S, k0: int, end: int, htf: bool = False) -> str:
    """name_from_rails over a short pullback's rails as they are drawn (_hug on the highs, _flag_floor on the lows)."""
    if htf:
        return "High tight flag"
    if end - k0 < 2:
        return "Flag"
    up = _hug(S, k0, end, "H")
    dn = _flag_floor(S, k0, end)
    if dn is None:
        return "Flag"
    u = lambda k: up[1] + up[2] * (k - up[0])        # noqa: E731
    d = lambda k: dn[1] + dn[2] * (k - dn[0])        # noqa: E731
    mid = max(1e-9, (u(end) + d(end)) / 2)
    flat = NR_FLAT_ATR * S.atr[end] / mid
    nm = name_from_rails((u(end) - u(k0)) / mid, (d(end) - d(k0)) / mid, u(k0) - d(k0), u(end) - d(end), flat,
                         short=True)
    if nm == "Flag" and _lsq_pennant(S, k0, end) is not None:
        nm = "Pennant"                                     # r18 S3
    return nm


def _flag(cx, mk, k0, end, name, after_peg=None) -> Pattern:
    """A flag is a short pullback after a pole. It is a PENNANT when its highs fall and its lows rise (converging)."""
    S = cx.S
    hk = [s for s in _inner(cx, k0, end) if s[2] == "H"]
    lows = [s for s in _inner(cx, k0, end) if s[2] == "L"]
    piv_k = k0
    if name in ("Flag", "PEG flag") and hk:
        piv_k = hk[-1][0]                          # the flag's last lower high is the breakout trigger
    if name == "Flag":
        name = _short_name(S, k0, end)            # r13 fix 6: Flag / Pennant / Falling wedge from the drawn rails
    p = mk(name, S.h[piv_k], piv_k, long=(name == "High tight flag"), after_peg=after_peg)
    return p


def _double_bottom(cx, k0, end, P0, L, inner) -> Optional[Pattern]:
    S = cx.S
    if end - k0 + 1 < DB_MIN or 1 - L / P0 < DB_DEPTH:
        return None
    # both lows sit in the bottom 30% of the base (the first may be over the base low: the second undercuts it); a
    # dip 7% off the high is the left side of the base, not the first low of a W (AAPL 12/18/2025)
    lows = [s for s in inner if s[2] == "L" and s[1] <= L + DB_LOW_ZONE * (P0 - L)]
    best = None
    for i, a in enumerate(lows):
        for b in lows[i + 1:]:
            if b[0] - a[0] < DB_SEP or b[1] > a[1] * (1 + DB_OVER) or b[1] < a[1] * (1 - DB_UNDERCUT):
                continue
            if min(a[1], b[1]) > L * 1.01:
                continue
            mids = [s for s in inner if s[2] == "H" and a[0] < s[0] < b[0]]
            if not mids:
                continue
            m = max(mids, key=lambda s: s[1])
            if m[1] < L + DB_MID * (P0 - L) or m[1] >= P0 * 0.995:
                continue
            # each low is THE low of its side of the W (a line from a higher low would cut the candles under it)
            if a[1] > min(S.l[k0:m[0] + 1]) * 1.001 or b[1] > min(S.l[m[0]:end + 1]) * 1.001:
                continue
            if _crash(S, k0 + 1, a[0]):
                continue
            # a clean W: no rally of DB_CLEAN+ of the left side back up before the first low, no dip of DB_CLEAN+ of
            # each leg inside the middle peak's two legs (a choppy 9-month range with two low points is not a W)
            fell = next((s[0] for s in inner if s[2] == "L" and k0 < s[0] <= a[0]
                         and s[1] <= P0 - DB_LEFT_DOWN * (P0 - a[1])), a[0])
            if any(s[2] == "H" and fell < s[0] < a[0] and s[1] > a[1] + DB_CLEAN * (P0 - a[1]) for s in inner):
                continue
            if any(s[2] == "L" and a[0] < s[0] < m[0] and s[1] < a[1] + DB_MID_LEG * (m[1] - a[1]) for s in inner):
                continue
            if any(s[2] == "H" and m[0] < s[0] < b[0] and s[1] > m[1] - DB_MID_LEG * (m[1] - b[1]) for s in inner):
                continue
            sc = (1.0 if b[1] < a[1] else 0.85) * (m[1] - L)
            if best is None or sc > best[0]:
                best = (sc, a, m, b)
    if best is None:
        return None
    _, a, m, b = best
    p = Pattern(name="Double bottom", k0=k0, k1=end, top=P0, pivot=m[1], pivot_k=m[0], low=L,
                low_k=a[0] if a[1] <= b[1] else b[0], shape="w")
    p.facts.append("Second low %s %s the first." % (C.px(b[1]), "undercut" if b[1] < a[1] else "matched"))
    p.handle = None
    p._w = (a, m, b)            # noqa: SLF001  (the W's own points, for the 5-point geometry)
    return p


def _cup(cx, k0, end, P0, L, lk, mk) -> Optional[Pattern]:
    S = cx.S
    n_seg = end - k0 + 1
    depth = 1 - L / P0
    if n_seg < CUP_MIN or depth < CUP_DEPTH:
        return None
    if lk >= end:
        return None
    rk = max(range(lk + 1, end + 1), key=lambda j: S.h[j])
    RH = S.h[rk]
    if RH < L + CUP_RECOVER * (P0 - L):
        return None
    pos = (lk - k0) / max(1, rk - k0)
    if not (CUP_LOW_POS[0] <= pos <= CUP_LOW_POS[1]) or rk - k0 < CUP_MIN - 5:
        return None
    span = rk - k0 + 1
    bottom = sum(1 for j in range(k0, rk + 1) if S.l[j] <= L + 0.25 * (P0 - L)) / span
    if bottom < CUP_BOTTOM or _crash(S, k0 + 1, lk):
        return None
    # the left side declines into the cup: no rally back over CUP_LEFT of the depth before the low
    left = [q for q in _inner(cx, k0, lk - 1)]
    first_low = next((i for i, q in enumerate(left) if q[2] == "L" and q[1] <= L + 0.5 * (P0 - L)), None)
    if first_low is not None and any(q[2] == "H" and q[1] > L + CUP_LEFT * (P0 - L) for q in left[first_low:]):
        return None
    if sum((S.c[j] - L) / (P0 - L) for j in range(k0, rk + 1)) / span > CUP_MEAN:
        return None                 # most of the time near the top with one dip: a pullback, not a cup
    third = sum(1 for j in range(k0, rk + 1) if S.l[j] <= L + 0.34 * (P0 - L)) / span
    saucer = span >= SAUCER_MIN and depth <= SAUCER_DEPTH and third >= SAUCER_FLAT
    hn = end - rk
    if hn >= HANDLE_MIN:
        if hn > HANDLE_MAX:
            return None
        hl = min(S.l[rk + 1:end + 1])
        hlk = min(range(rk + 1, end + 1), key=lambda j: S.l[j])
        if 1 - hl / RH > HANDLE_DEPTH or hl < L + HANDLE_UPPER * (P0 - L) or RH > P0 * 1.005:
            return None
        p = mk("Saucer" if saucer else "Cup w/ handle", RH, rk, shape="bowl")
        p.handle = (rk, end, RH, hl, hlk)
        if saucer:
            p.facts.append("Handle %s-%s." % (C.px(hl), C.px(RH)))
        return p
    return mk("Saucer" if saucer else "Cup", P0, k0, shape="bowl")


def _cup_with_edge_handle(cx: _Ctx, cups: list, flag: Optional[Pattern]) -> Optional[Pattern]:
    """r17 S5: a right-edge flag that starts at a cup's right rim (its high within HANDLE_RIM sessions of where the cup's
    walk ended, at most HANDLE_RIM_OVER over the left high), stays in the cup's upper half and gives back at most
    HANDLE_DEPTH is the cup's handle: one "Cup w/ handle" from the cup's lip to today, pivot = the handle's high (the
    structure library's cups with handle read "Flag" x26: the handle won as an edge flag and the cup was dropped)."""
    if flag is None:
        return None
    S = cx.S
    end = S.n - 1
    for c in sorted(cups, key=lambda q: -q.k0):
        if c.name not in ("Cup", "Saucer") or c.low_k >= flag.k0:
            continue
        rim_end = min(end, (c.bk if c.bk is not None else c.k1) + HANDLE_RIM)
        rk = max(range(c.low_k + 1, rim_end + 1), key=lambda j: S.h[j]) if rim_end > c.low_k else None
        if rk is None or abs(flag.k0 - rk) > HANDLE_RIM:
            continue
        RH, hl = flag.top, flag.low
        if RH > c.top * (1 + HANDLE_RIM_OVER) or RH < c.low + CUP_RECOVER * (c.top - c.low):
            continue
        if 1 - hl / RH > HANDLE_DEPTH or hl < c.low + HANDLE_UPPER * (c.top - c.low):
            continue
        p = Pattern(name="Cup w/ handle", k0=c.k0, k1=end, top=c.top, pivot=RH,
                    pivot_k=flag.k0, low=c.low, low_k=c.low_k, shape="bowl", stage=c.stage, after_peg=c.after_peg)
        p.handle = (flag.k0, end, RH, hl, flag.low_k)
        p.facts.append("Handle %s-%s." % (C.px(hl), C.px(RH)))
        if S.c[end] > RH:
            p.bk, p.state = end, "buy zone"
        _geom(cx, p)
        return p
    return None


def _vcp(cx, k0, end, P0, L, inner):
    """Minervini: successive pullbacks from highs near the pivot, each shallower than the last. Returns
    (bars, [depths], pivot bar) or None."""
    S = cx.S
    if end - k0 + 1 < VCP_MIN_LEN:
        return None
    pts = [(k0, P0, "H")] + [s for s in inner]
    legs = []
    for i in range(len(pts) - 1):
        a, b = pts[i], pts[i + 1]
        if a[2] == "H" and b[2] == "L":
            legs.append((a, b, 1 - b[1] / a[1]))
    # the first contraction is the drop off the LEFT HIGH; every later one is shallower, so the first is the deepest
    if len(legs) < VCP_MIN_T or legs[0][0][0] != k0 or legs[0][1][1] > L * 1.02:
        return None
    seq = []
    for a, b, d in legs:
        if a[1] < VCP_TOP * P0:
            continue
        if seq and d > seq[-1][2] * VCP_SHRINK:
            # a deeper later leg breaks the contraction: restart is not allowed (not a VCP)
            return None
        if seq and b[1] <= seq[-1][1][1]:
            return None                           # the lows must rise
        seq.append((a, b, d))
    if len(seq) < VCP_MIN_T or seq[0][2] < VCP_FIRST or seq[-1][2] > VCP_LAST:
        return None
    piv = seq[-1][0]
    # the pivot is the high of the last contraction; nothing after it may close over it before E (else it broke out)
    return (end - k0 + 1, [round(100 * d) for _, _, d in seq], piv[0], [(a, b) for a, b, _ in seq])


# ---- the history scan -----------------------------------------------------------------------------------------------
def _segments(cx: _Ctx, after: int = -1) -> list:
    """Walk the swing highs oldest first; each starts a segment that ends at the first close over its running high.
    A segment that names a pattern is kept and the walk resumes after its breakout; one that does not (too deep, too
    long, no prior advance) lets the swing highs inside it try."""
    S = cx.S
    n = S.n
    out = []
    highs = [s for s in cx.sw if s[2] == "H"]
    # the last unconfirmed extreme may be a high still being made: it is not a left high yet
    if cx.sw and cx.sw[-1][2] == "H":
        highs = highs[:-1]
    resume = after
    for (k0, p0, _) in highs:
        if k0 <= resume:
            continue
        # a left high is the highest high of the bars just before it (not a lower high under a recent peak)
        if k0 >= 3 and max(S.h[k0 - 3:k0]) > S.h[k0]:
            continue
        run, E = S.h[k0], None
        for j in range(k0 + 1, n):
            if S.c[j] > run:
                E = j
                break
            run = max(run, S.h[j])
        last = (E - 1) if E is not None else n - 1
        lk = min(range(k0, last + 1), key=lambda j: S.l[j])
        pk = max(range(k0, lk + 1), key=lambda j: (S.h[j], -j))     # the true peak is on the LEFT side of the low
        if pk != k0 and S.h[pk] > S.h[k0] * 1.005:
            k0 = pk                     # a later wick over the left high (no close over it): the true peak starts it
        p = classify(cx, k0, E)
        if p is None and E is None:
            p = _flat_extend(cx, k0)
        if p is None:
            continue
        # a Consolidation may hold a later, cleaner base from a second top within 5% (the tighter shape is the base)
        if p.name in UNNAMED:
            for (k2, p2, _) in highs:
                if k2 <= k0 + BASE_MIN - 5 or k2 >= p.k1 - FLAG_MIN or p2 < S.h[k0] * LATER_TOP:
                    continue
                q = classify(cx, k2, E)
                if q is not None and q.name not in UNNAMED and q.long and q.name not in SHORT_NAMES:
                    p = q
                    break
        _resolve(S, p)
        if p.long and p.k1 - p.k0 + 1 < MIN_LEN.get(p.name, BASE_MIN):
            continue                    # the pivot was cleared before the base was long enough to be one
        out.append(p)
        if p.long:
            cx.had_base = True
        if p.bk is None:
            break
        resume = p.bk
    return out


def _range_break(cx: _Ctx, p: Pattern) -> Optional[Pattern]:
    """The first close 1%+ under the floor of a tight (<= 7% deep) range of 5+ weeks that started at the left high of
    the base price is in now, within the last RANGE_RECENT sessions."""
    S = cx.S
    n = S.n
    for j in range(p.k0 + BASE_MIN, n):
        hi, lo = max(S.h[p.k0:j]), min(S.l[p.k0:j])
        if 1 - lo / hi > RANGE_DEPTH:
            return None
        if S.c[j] < lo * (1 - RANGE_BREAK):
            if j < n - RANGE_RECENT:
                return None
            lk = min(range(p.k0, j), key=lambda i: S.l[i])
            q = Pattern(name="Consolidation", k0=p.k0, k1=j - 1, top=hi, pivot=lo, pivot_k=lk, low=lo, low_k=lk,
                        role="bear", long=False, clean=False)
            q.bk, q.state = j, "broke down"
            q.facts.append("Range %s-%s." % (C.px(lo), C.px(hi)))
            return q
    return None


def _peg_flags(cx: _Ctx) -> list:
    """The flag after each held PEG, found from the gap itself (a volatile name's 4% pullback is no zigzag swing, so the
    walk can miss it: PLTR 8/2026): from the highest high of the 10 sessions after the gap to the first close over it,
    1-5 weeks, at most 25% deep."""
    S = cx.S
    out = []
    for g in cx.pegs:
        a, b = g, min(S.n - 1, g + PEG_FLAG_NEAR)
        if b - a < 2:
            continue
        k0 = max(range(a, b + 1), key=lambda j: (S.h[j], -j))
        E = _first_close_over(S, S.h[k0], k0 + 1)
        end = (E - 1) if E is not None else S.n - 1
        if not (FLAG_MIN <= end - k0 + 1 < BASE_MIN):
            continue
        lk = min(range(k0, end + 1), key=lambda j: S.l[j])
        if 1 - S.l[lk] / S.h[k0] > PEG_FLAG_DEPTH or S.l[lk] < S.l[g]:
            continue
        hs = [s for s in _inner(cx, k0, end) if s[2] == "H"]
        piv_k = hs[-1][0] if hs and hs[-1][1] < S.h[k0] else k0
        p = Pattern(name="PEG flag", k0=k0, k1=end, top=S.h[k0], pivot=S.h[piv_k], pivot_k=piv_k, low=S.l[lk],
                    low_k=lk, long=False, after_peg=g)
        _resolve(S, p)
        out.append(p)
    return out


def _inside(cx: _Ctx, parent: Pattern, most: int = 2) -> list:
    """Named bases (and PEG flags) built INSIDE a past unnamed range from one of its lower highs, that broke out no later
    than the range itself: the structure the market actually traded. Earliest breakout first, never overlapping."""
    S = cx.S
    found = []
    for (k0, _, kind) in cx.sw:
        if kind != "H" or not (parent.k0 < k0 < parent.bk):
            continue
        run, E = S.h[k0], None
        for j in range(k0 + 1, parent.bk + 1):
            if S.c[j] > run:
                E = j
                break
            run = max(run, S.h[j])
        if E is None:
            continue
        q = classify(cx, k0, E)
        if q is None or not ((q.long and q.name not in UNNAMED) or q.name in ("PEG flag", "High tight flag")):
            continue
        _resolve(S, q)
        if q.bk is None or q.bk > parent.bk or (q.long and q.k1 - q.k0 + 1 < MIN_LEN.get(q.name, BASE_MIN)):
            continue
        q.stage = None
        found.append(q)
    out = []
    for q in sorted(found, key=lambda q: (q.bk, -RANK.get(q.name, 0))):
        if all(q.k0 > o.bk or q.bk < o.k0 for o in out):
            out.append(q)
    return out[:most]


def _flat_extend(cx: _Ctx, k0: int) -> Optional[Pattern]:
    """A short forming range under a new high that sits on an older top within FLAT_TOL (a breakout that never
    followed through, then a marginal new high): the flat base runs from the earliest of those tops (IBD: the base
    simply got longer). Only for the range price is in now."""
    S = cx.S
    n = S.n
    P = S.h[k0]
    start = None
    for j in range(k0 - 1, max(-1, k0 - BASE_MAX), -1):
        if S.h[j] > P * 1.005 or 1 - min(S.l[j:n]) / P > FLAT_DEPTH:
            break
        if S.h[j] >= P * (1 - FLAT_TOL) and S.h[j] == max(S.h[max(0, j - 3):j + 4]):
            if max(S.c[j + 1:k0 + 1]) > S.h[j] * (1 + EXTEND_CLEAR):
                break                   # a close 2%+ over this top was its breakout: the new high is not this base
            start = j
    if start is None or n - start < BASE_MIN or not _prior_ok(cx, start):
        return None
    lk = min(range(start, n), key=lambda j: S.l[j])
    if _rise(S, start, n - 1, P, S.l[lk]) > FLAT_RISE:
        return None
    p = Pattern(name="Flat base", k0=start, k1=n - 1, top=S.h[start], pivot=P, pivot_k=k0, low=S.l[lk], low_k=lk)
    p.facts.append("Tops %s and %s." % (C.px(S.h[start]), C.px(P)))
    return p


def _resolve(S, p: Pattern) -> None:
    """Breakout over the pivot after its bar, then the outcome: worked (+20% first), failed (a close 8% under the pivot
    or under the base low first), else open; with no breakout it is forming."""
    n = S.n
    start = max(p.pivot_k + 1, p.handle[0] + 1 if p.handle else 0)
    if p.name == "Double bottom":
        start = max(start, p._w[2][0] + 1)               # noqa: SLF001  over the middle peak after the second low
    if p.name == "VCP":
        start = max(start, p.pivot_k + 1)
    bk = _first_close_over(S, p.pivot, start, p.k1 + 1 if p.k1 + 1 < n else n - 1)
    if bk is None and p.k1 < n - 1:
        bk = _first_close_over(S, p.pivot, start)
    p.bk = bk
    if bk is None:
        p.k1 = n - 1
        p.state = "forming"
        return
    p.k1 = bk - 1
    peak = p.pivot
    for j in range(bk, n):
        peak = max(peak, S.c[j])
        if j - bk <= FAIL_WINDOW and (S.c[j] < p.pivot * (1 - FAIL_CUT) or S.c[j] < p.low):
            p.state, p.fail_k = "failed", j
            p.peak_gain = peak / p.pivot - 1
            return
        if peak >= p.pivot * (1 + WORKED):
            p.state = "worked"
            break
    p.peak_gain = max(S.c[bk:]) / p.pivot - 1
    if p.state == "worked":
        # a worked breakout that later collapsed is still "worked" for the count; the read shows today's state
        pass
    else:
        p.state = "open"


def _ascending(cx: _Ctx, pulls: list) -> list:
    """Ascending bases from runs of 3 pullbacks: each 7-25% deep, each high and low higher than the one before, the
    next starting within ASC_GAP sessions of the prior one's new high, 7-19 weeks in all."""
    S = cx.S
    out = []
    i = 0
    while i + 2 < len(pulls):
        a, b, c = pulls[i], pulls[i + 1], pulls[i + 2]
        ok = all(ASC_PULL[0] <= x["depth"] <= ASC_PULL[1] for x in (a, b, c))
        ok = ok and a["hi"] < b["hi"] < c["hi"] and a["lo"] < b["lo"] < c["lo"]
        ok = ok and a["end"] is not None and b["end"] is not None
        ok = ok and b["k0"] - a["end"] <= ASC_GAP and c["k0"] - b["end"] <= ASC_GAP
        span = (c["end"] if c["end"] is not None else S.n) - a["k0"]
        ok = ok and ASC_SPAN[0] <= span <= ASC_SPAN[1] and _prior_ok(cx, a["k0"])
        if ok:
            p = Pattern(name="Ascending base", k0=a["k0"], k1=(c["end"] - 1) if c["end"] else S.n - 1, top=a["hi"],
                        pivot=c["hi"], pivot_k=c["k0"], low=a["lo"], low_k=a["lk"])
            p._pulls = (a, b, c)   # noqa: SLF001
            p.facts.append("Pullbacks %d%%, %d%%, %d%%." % tuple(round(100 * x["depth"]) for x in (a, b, c)))
            out.append(p)
            i += 3
        else:
            i += 1
    return out


def _pullbacks(cx: _Ctx) -> list:
    """Every swing high followed by a pullback and a close back over its high: the raw steps of an advance."""
    S = cx.S
    out = []
    highs = [s for s in cx.sw if s[2] == "H"]
    for (k0, p0, _) in highs:
        end = _first_close_over(S, p0, k0 + 1)
        last = (end - 1) if end is not None else S.n - 1
        if last - k0 < 3:
            continue
        lk = min(range(k0, last + 1), key=lambda j: S.l[j])
        out.append({"k0": k0, "hi": p0, "lo": S.l[lk], "lk": lk, "end": end, "depth": 1 - S.l[lk] / p0})
        if end is None:
            break
    # keep only non-overlapping pullbacks in time order
    res, last_end = [], -1
    for x in out:
        if x["k0"] <= last_end:
            continue
        res.append(x)
        last_end = x["end"] if x["end"] is not None else S.n
    return res


BEAR_DD = 0.15                   # r19 B2: a market close this far under its 52-week high close is a bear leg ...
BEAR_LOOK = 252                  # ... (SPY's held closes, ctx.opts["market"]); the next base counts from 1 again


def bear_bars(S, ctx) -> set:
    """r19 B2: the sessions (indexes of S) on which the market (SPY's closes routed in ctx.opts["market"]["closes"],
    {date: close}) closed BEAR_DD+ under its own 252-session high close. Empty when the market is not held (the lab's
    bars-only runs) or the chart is SPY's own (its bars are the market)."""
    opts = getattr(ctx, "opts", None) or {}
    mk = opts.get("market")
    closes = mk.get("closes") if isinstance(mk, dict) else None
    if not isinstance(closes, dict) or not closes:
        return set()
    days = sorted(closes)
    from collections import deque
    out_days = set()
    dq = deque()                     # monotonic max over the last BEAR_LOOK closes
    for i, d in enumerate(days):
        c = closes[d]
        while dq and closes[days[dq[-1]]] <= c:
            dq.pop()
        dq.append(i)
        if dq[0] <= i - BEAR_LOOK:
            dq.popleft()
        top = closes[days[dq[0]]]
        if top > 0 and c <= top * (1 - BEAR_DD):
            out_days.add(d)
    return {k for k in range(S.n) if S.t(k) in out_days}


def _stage(S, bases: list, bear: Optional[set] = None) -> None:
    """IBD base count over the long bases, oldest first: a base after a breakout that worked (+20%) counts one more; a
    base whose low undercuts the prior base's low resets to 1; a base after a breakout that did not work keeps the count
    (base on base). The first base is 1 only when it comes out of a 35%+ decline (or is an IPO base); else unknown.
    r19 B2: a bear leg in the market (`bear`, bear_bars) after the prior base ended and before this one ends restarts
    the count at 1 (a base built in or out of a bear market is a first-stage base)."""
    prev = None
    bear = bear or set()
    for b in bases:
        if not b.long:
            continue
        if prev is not None and bear and any(prev.k1 < j <= b.k1 for j in bear):
            b.stage = 1
            prev = b
            continue
        if prev is None:
            a = max(0, b.k0 - 250)
            hi = max(S.h[a:b.k0 + 1])
            lo_k = min(range(a, b.k0 + 1), key=lambda j: S.l[j])
            fell = 1 - S.l[lo_k] / max(S.h[a:lo_k + 1]) if lo_k > a else 0
            b.stage = 1 if (b.name == "IPO base" or fell >= 0.35 or b.k0 < 40) else None
            del hi
        elif b.low < prev.low or min(S.l[prev.k1:b.k0 + 1] or [prev.low]) < prev.low:
            b.stage = 1             # the base, or the decline into it, undercut the prior base's low
        elif prev.bk is not None and b.k0 > prev.bk and max(S.c[prev.bk:b.k0 + 1]) >= prev.pivot * (1 + WORKED):
            b.stage = prev.stage + 1 if prev.stage else None
        else:
            b.stage = prev.stage
        prev = b


def _base_on_base(S, bases: list) -> None:
    prev = None
    for b in bases:
        if not b.long:
            continue
        if (prev is not None and prev.bk is not None and b.name in ("Consolidation", "Flat base")
                and 0 <= b.k0 - prev.bk <= BOB_NEAR and b.top < prev.pivot * (1 + BOB_ADV)
                and b.low >= prev.pivot * BOB_FLOOR):
            b.name = "Base on base"
            b.clean = True
        prev = b


# ---- geometry -------------------------------------------------------------------------------------------------------
SHELF_NAMES = ("Consolidation", "Base", "Flat base", "Base on base", "IPO base")   # bracket bases (v11 shelf top)
SHELF_SPIKE_ATR = 1.0          # a high this far (x ATR, or SHELF_SPIKE_PCT) over every other high of the base ...
SHELF_SPIKE_PCT = 0.03
SHELF_SPIKE_BARS = 2           # ... made on at most this many adjacent bars, is a spike, not the shelf


def shelf_top(S, k0: int, k1: int) -> float:
    """The top a trader draws over a base: its highest high, unless that high is a SPIKE (at most SHELF_SPIKE_BARS
    adjacent bars more than max(SHELF_SPIKE_ATR ATR, SHELF_SPIKE_PCT) over the highest high of the rest of the base),
    then the rest's highest high (once: a second spike is part of the shelf). Pure."""
    hs = list(S.h[k0:k1 + 1])
    if len(hs) < 8:
        return max(hs)
    j = max(range(len(hs)), key=lambda i: hs[i])
    rest = [h for i, h in enumerate(hs) if abs(i - j) > SHELF_SPIKE_BARS]
    if not rest:
        return hs[j]
    r = max(rest)
    a = S.atr[k1] or 0.0
    return r if hs[j] - r > max(SHELF_SPIKE_ATR * a, SHELF_SPIKE_PCT * r) else hs[j]


def _geom(cx: _Ctx, p: Pattern) -> None:
    """The drawing a pro makes by hand (owner proxy 12/07: "a ZigZag indicator, not a base"), in `path`, and the contract
    geometry (pts / pts2). Never a line through every swing:
      - a flat base, consolidation, deep base, IPO base, base on base, flag, pennant, PEG flag, high tight flag: a
        BRACKET, the box from the left high to the breakout (or today) between its top and its floor;
      - a cup / saucer: ONE U, the support envelope under the lows from the lip to the rim (it never cuts a candle),
        then the handle (rim, handle low, breakout);
      - a double bottom: the W, exactly 5 points (left high, low 1, middle peak, low 2, breakout or today);
      - an ascending base: its three pullbacks; a VCP: its contraction legs only; classical patterns: their lines."""
    S = cx.S
    n = S.n
    end = p.k1
    tail_k = p.bk if p.bk is not None else n - 1
    tail = (tail_k, p.pivot if p.bk is not None else S.c[n - 1])
    top = max(S.h[p.k0:end + 1])
    if p.name in SHELF_NAMES:
        shelf = shelf_top(S, p.k0, end)
        if shelf < top:
            # v11 (judge 12/08 defect 5: "base top at a spike high instead of the shelf"): a one- or two-day spike over
            # the highs the base keeps returning to is not its top; the box (and an unnamed range's pivot) sit at the shelf
            top = shelf
            if p.name in UNNAMED and p.pivot > shelf:
                p.pivot = shelf
                p.facts.append("Top drawn at the shelf %s (a spike to %s left out)." % (
                    C.px(shelf), C.px(max(S.h[p.k0:end + 1]))))
    p.pts, p.pts2 = [(p.k0, top), (end, top)], [(p.k0, p.low), (end, p.low)]
    p.rect = False
    if p.name == "Double bottom":
        a, m, b = p._w                                  # noqa: SLF001
        p.pts = [(p.k0, p.top), (a[0], a[1]), (m[0], m[1]), (b[0], b[1]), tail]
        p.path = list(p.pts)
        p.shape = "w"
        return
    if p.name == "Ascending base":
        a, b, c = p._pulls                              # noqa: SLF001
        p.path = [(a["k0"], a["hi"]), (a["lk"], a["lo"]), (b["k0"], b["hi"]), (b["lk"], b["lo"]), (c["k0"], c["hi"]),
                  (c["lk"], c["lo"]), tail]
        return
    if p.name == "VCP" and getattr(p, "_legs", None):
        path = []
        for a, b in p._legs:                            # noqa: SLF001
            if not path or a[0] > path[-1][0]:
                path.append((a[0], a[1]))
            path.append((b[0], b[1]))
        if tail[0] > path[-1][0]:
            path.append(tail)
        p.path = path
        return
    if p.name in ("Cup", "Cup w/ handle", "Saucer"):
        rk = p.handle[0] if p.handle else max(range(p.low_k + 1, end + 1), key=lambda j: S.h[j])             if p.low_k < end else end
        u = _bowl(S, p.k0, p.low_k, rk)
        p.bowl = list(u)
        path = _thin_u(u, 0.04 * max(1e-9, p.top - p.low), p.low_k)
        if p.handle:
            hk = p.handle[4] if len(p.handle) > 4 else p.handle[1]
            if hk > path[-1][0]:
                path.append((hk, p.handle[3]))
            if tail[0] > path[-1][0]:
                path.append(tail)
        elif p.bk is not None and tail[0] > path[-1][0]:
            path.append(tail)       # a cup without a handle ends at its rim (a hook to today's close is no handle yet)
        p.path = path
        p.shape = "bowl"
        return
    # a bracket: the box from the left high to the breakout bar between its top and its floor; a base still forming is
    # open on the right ("[" from the left high to today: its right side is not built yet)
    x1 = tail_k
    if p.bk is None:
        p.path = [(x1, top), (p.k0, top), (p.k0, p.low), (x1, p.low)]
    else:
        p.path = [(p.k0, top), (x1, top), (x1, p.low), (p.k0, p.low), (p.k0, top)]
    p.rect = True


def _thin_u(pts: list, tol: float, keep_k: int) -> list:
    """Douglas-Peucker on the convex support envelope: a few points that keep the U (and the low) within `tol`."""
    if len(pts) <= 3:
        return list(pts)

    def rec(a, b):
        (ka, pa), (kb, pb) = pts[a], pts[b]
        best, bi = -1.0, None
        for i in range(a + 1, b):
            k, q = pts[i]
            d = abs(q - (pa + (pb - pa) * (k - ka) / max(1, kb - ka)))
            if pts[i][0] == keep_k:
                d = float("inf")
            if d > best:
                best, bi = d, i
        if bi is None or best <= tol:
            return [a, b]
        return rec(a, bi)[:-1] + rec(bi, b)

    return [pts[i] for i in rec(0, len(pts) - 1)]


def _bowl(S, k0: int, lk: int, rk: int) -> list:
    """Lower convex hull of the lip, every low inside the cup and the rim (a support envelope under price)."""
    pts = [(k0, S.h[k0])] + [(j, S.l[j]) for j in range(k0 + 1, rk)] + [(rk, S.h[rk])]
    hull = []
    for q in pts:
        while len(hull) >= 2 and ((hull[-1][0] - hull[-2][0]) * (q[1] - hull[-2][1])
                                  - (hull[-1][1] - hull[-2][1]) * (q[0] - hull[-2][0])) <= 0:
            hull.pop()
        hull.append(q)
    if all(k != lk for k, _ in hull):
        hull = sorted(hull + [(lk, S.l[lk])])
    if len(hull) < 3:
        hull = sorted(set(hull + [(lk, S.l[lk])]))
    if len(hull) < 3:
        mid = (k0 + rk) // 2
        hull = sorted(set(hull + [(mid, min(S.l[mid], S.h[k0]))]))
    return hull


# ---- classical patterns (current only) ------------------------------------------------------------------------------
def _fit_line(pts, kind):
    """The tightest line through 2+ swings that no swing crosses: for highs, the upper hull edge through the first
    point with the most touches. Returns (k_a, p_a, slope) or None."""
    best = None
    for i, (ka, pa, _) in enumerate(pts):
        for kb, pb, _ in pts[i + 1:]:
            s = (pb - pa) / (kb - ka)
            ok = all((p <= pa + s * (k - ka) * 1.0 + 1e-9) if kind == "H" else (p >= pa + s * (k - ka) - 1e-9)
                     for k, p, _ in pts)
            if not ok:
                continue
            span = kb - ka
            if best is None or span > best[0]:
                best = (span, ka, pa, s)
    return None if best is None else best[1:]


def _classic(cx: _Ctx, ctx, atr: float) -> list:
    """Triangles and wedges from the swings of the last CL_LOOK sessions; head and shoulders from 5 swings."""
    S = cx.S
    n = S.n
    out = []
    sw = [s for s in cx.sw if s[0] >= n - CL_LOOK[1]]
    # confirmed swings only for the lines
    conf = sw[:-1] if sw else []
    for start in range(len(conf)):
        seg = conf[start:]
        hs = [s for s in seg if s[2] == "H"]
        ls = [s for s in seg if s[2] == "L"]
        if len(hs) < 2 or len(ls) < 2 or len(hs) + len(ls) < 5:
            break
        k0 = seg[0][0]
        if n - 1 - k0 < CL_LOOK[0]:
            break
        up = _fit_line(hs, "H")
        dn = _fit_line(ls, "L")
        if up is None or dn is None:
            continue
        ua, upa, us = up
        la, lpa, ls_ = dn
        span = n - 1 - k0
        u = lambda k: upa + us * (k - ua)                # noqa: E731
        d = lambda k: lpa + ls_ * (k - la)               # noqa: E731
        tuk = [k for k, p, _ in hs if abs(p - u(k)) <= CL_TOUCH_ATR * S.atr[k]]
        tdk = [k for k, p, _ in ls if abs(p - d(k)) <= CL_TOUCH_ATR * S.atr[k]]
        tu, td = len(tuk), len(tdk)
        if tu < 2 or td < 2 or tu + td < CL_TOUCHES:
            continue
        # each line starts at its own first touch, and both start in the first third of the pattern (a line that
        # only meets price at its two ends is a guess, not a boundary)
        fu, fl = min(tuk), min(tdk)
        k0 = min(fu, fl)
        span = n - 1 - k0
        if span < CL_LOOK[0] or max(fu, fl) > k0 + span / 3:
            continue
        last_touch = max(k for k, _, _ in seg)
        mid = (u(n - 1) + d(n - 1)) / 2
        ru = us * span / max(1e-9, mid)
        rd = ls_ * span / max(1e-9, mid)
        if u(n - 1) <= d(n - 1) or u(k0) <= d(k0):
            continue                                       # the lines crossed: the apex is behind us
        name = name_from_rails(ru, rd, u(k0) - d(k0), u(n - 1) - d(n - 1), CL_FLAT)
        if name is None:
            continue
        if name in ("Falling wedge", "Rising wedge", "Sym. triangle") and min(tu, td) < 3:
            continue                    # two sloped lines need three touches each
        # each line is touched in BOTH halves of the pattern (a lower line untouched for three months is a guess:
        # CBRS 8-11/2026), and a falling wedge is a pullback, not a collapse (a 60% IPO decline is no wedge)
        half = k0 + span / 2
        if not (any(k < half for k in tuk) and any(k >= half for k in tuk)
                and any(k < half for k in tdk) and any(k >= half for k in tdk)):
            continue
        if name == "Falling wedge" and 1 - min(p for _, p, _ in ls) / max(p for _, p, _ in hs) > WEDGE_DROP:
            continue
        # no event gap inside (a 28% earnings gap is not a wedge's swing), and contained: no close far outside the
        # lines before the last 3 bars
        if any(abs(S.o[j] / S.c[j - 1] - 1) >= CL_GAP_ATR * S.atr[j - 1] / S.c[j - 1] for j in range(k0 + 1, n)):
            continue
        body = range(k0, max(k0, n - 3))
        if any(S.c[j] > u(j) + 0.5 * S.atr[j] or S.c[j] < d(j) - 0.5 * S.atr[j] for j in body):
            continue
        bull = name in CLASSIC_BULL
        # breakout through the line in the last 3 sessions or still inside; last touch recent
        bk = None
        for j in range(n - 3, n):
            if bull and S.c[j] > u(j) and (j == 0 or S.c[j - 1] <= u(j - 1)):
                bk = j
            if not bull and S.c[j] < d(j) and (j == 0 or S.c[j - 1] >= d(j - 1)):
                bk = j
        if last_touch < n - 1 - CL_RECENT and bk is None:
            continue
        # a pop through the line that reversed (a high over it in the last 3 sessions, today a close back in the
        # lower half of the pattern) is a failed breakout, not a pattern still forming (CBRS 12/3-12/4/2026)
        if bull and bk is None and any(S.h[j] > u(j) for j in range(n - 3, n)) and \
                S.c[n - 1] < (u(n - 1) + d(n - 1)) / 2:
            continue
        piv = u(n - 1) if bull else d(n - 1)
        p = Pattern(name=name, k0=k0, k1=n - 1, top=max(p for _, p, _ in hs), pivot=piv,
                    pivot_k=max(k for k, _, _ in (hs if bull else ls)), low=min(p for _, p, _ in ls),
                    low_k=min(ls, key=lambda s: s[1])[0], long=False, role="bull" if bull else "bear")
        p.bk = bk
        p.state = ("broke down" if not bull else "buy zone") if bk is not None else "forming"
        p.lines = [[(fu, u(fu)), (n - 1, u(n - 1))], [(fl, d(fl)), (n - 1, d(n - 1))]]
        p.path = [(n - 1, u(n - 1)), (fu, u(fu)), (fl, d(fl)), (n - 1, d(n - 1))]
        p.pts = [(k0, u(k0)), (n - 1, u(n - 1))]
        p.pts2 = [(k0, d(k0)), (n - 1, d(n - 1))]
        p.facts.append("%d touches on top, %d below." % (tu, td))
        out.append(p)
        break
    out += _head_shoulders(cx, ctx)
    return out


def _head_shoulders(cx: _Ctx, ctx) -> list:
    S = cx.S
    n = S.n
    out = []
    conf = [s for s in cx.sw[:-1] if s[0] >= n - 160]
    for top in (True, False):
        kind = "H" if top else "L"
        for i in range(len(conf) - 4, -1, -1):
            q = conf[i:i + 5]
            if len(q) < 5 or q[0][2] != kind:
                continue
            ls, t1, hd, t2, rs = q
            if rs[0] < n - 1 - 60:
                break
            sgn = 1 if top else -1
            if not (sgn * (hd[1] - max(ls[1], rs[1]) if top else min(ls[1], rs[1]) - hd[1]) > 0):
                continue
            if top and hd[1] < max(ls[1], rs[1]) * (1 + HS_HEAD):
                continue
            if not top and hd[1] > min(ls[1], rs[1]) * (1 - HS_HEAD):
                continue
            if abs(ls[1] - rs[1]) / max(ls[1], rs[1]) > HS_SHOULDER:
                continue
            if rs[0] - ls[0] < HS_MIN:
                continue
            ratio = (rs[0] - hd[0]) / max(1, hd[0] - ls[0])
            if not (HS_SYM[0] <= ratio <= HS_SYM[1]):
                continue
            # a top needs a prior advance into it; an inverse one a prior decline
            a = max(0, ls[0] - 60)
            if top and ls[1] / min(S.l[a:ls[0] + 1]) - 1 < 0.20:
                continue
            if not top and 1 - ls[1] / max(S.h[a:ls[0] + 1]) < 0.20:
                continue
            s = (t2[1] - t1[1]) / (t2[0] - t1[0])
            neck = lambda k: t1[1] + s * (k - t1[0])     # noqa: E731
            bk = None
            for j in range(rs[0] + 1, n):
                if (top and S.c[j] < neck(j)) or (not top and S.c[j] > neck(j)):
                    bk = j
                    break
            if bk is not None and bk < n - HS_RECENT:
                continue
            if bk is None and abs(S.c[n - 1] / neck(n - 1) - 1) > 0.06:
                continue
            if bk is not None and ((top and S.c[n - 1] > rs[1]) or (not top and S.c[n - 1] < rs[1])):
                continue
            name = "H&S top" if top else "Inverse H&S"
            end_k = bk if bk is not None else n - 1
            p = Pattern(name=name, k0=ls[0], k1=end_k, top=max(x[1] for x in q), pivot=neck(end_k), pivot_k=t2[0],
                        low=min(x[1] for x in q), low_k=min(q, key=lambda x: x[1])[0], shape="w", long=False,
                        role="bear" if top else "bull")
            p.bk = bk
            p.state = ("broke down" if top else "buy zone") if bk is not None else "forming"
            p.pts = [(x[0], x[1]) for x in q]
            p.path = [(x[0], x[1]) for x in q] + [(end_k, neck(end_k))]
            p.lines = [[(t1[0], t1[1]), (end_k, neck(end_k))]]
            p.facts.append("Neckline %s." % C.px(neck(n - 1)))
            out.append(p)
            break
    return out


# ---- the right-edge flag (v8) ------------------------------------------------------------------------------------------
def _hug(S, a: int, b: int, kind: str):
    """The line a trader lays on the highs (kind H) or lows (kind L) of bars a..b: anchored on the extreme bar of the
    first part, the slope that keeps every later bar on one side (it touches the next pivot). Returns (k0, p0, slope)."""
    if kind == "H":
        p0 = S.h[a]
        # through the next lower high, not the bar after the high (v8 FLGT: 31.04 -> 31.00 the next day ran the rail
        # over every December high); the bar after may poke through by 0.3 ATR
        s = max(((S.h[j] - p0) / (j - a) for j in range(a + 2, b + 1)), default=None)
        if s is None or S.h[a + 1] > p0 + s + TL_WICK * S.atr[a + 1]:
            s = max(((S.h[j] - p0) / (j - a) for j in range(a + 1, b + 1)), default=0.0)
        return a, p0, s
    first = a + max(1, (b - a + 1) // 2)
    k0 = min(range(a, first), key=lambda j: S.l[j])
    p0 = S.l[k0]
    s = min(((S.l[j] - p0) / (j - k0) for j in range(k0 + 1, b + 1)), default=None)
    if s is None:
        return None
    for j in range(a, k0):                      # the rail must not cut a low left of its anchor either
        if S.l[j] < p0 + s * (j - k0):
            s = (p0 - S.l[j]) / (k0 - j)
    return k0, p0, s


def _flag_floor(S, hk: int, end: int):
    """A flag's lower rail the way it is drawn: through two of its lows (the first may be one of the pole's last EF_FLOOR_BACK
    lows when it sits at the flag's level: IREN 9/2025's support at 25.4 under a 3-day flag), every low from there on over
    it (a 0.15-ATR wick allowed), touching the most lows. v8: the old rail, re-fitted to a low left of its anchor, cut the
    lows to its right (FLGT 1/2026: price under the drawn rail). Returns (k0, p0, slope) or None."""
    lo_now = min(S.l[hk:end + 1])
    back = EF_FLOOR_BACK if end - hk < EF_FLOOR_SHORT else 0
    starts = [i for i in range(max(0, hk - back), end)
              if i >= hk or abs(S.l[i] - lo_now) <= EF_TOUCH * 2 * S.atr[hk]]
    best = None
    for i in starts:
        for j in range(i + 1, end + 1):
            sl = (S.l[j] - S.l[i]) / (j - i)
            a = min(i, hk)
            if any(S.l[k] < S.l[i] + sl * (k - i) - EF_WICK * S.atr[k] for k in range(a, end + 1)):
                continue
            t = sum(1 for k in range(a, end + 1) if abs(S.l[k] - (S.l[i] + sl * (k - i))) <= EF_TOUCH * S.atr[k])
            key = (t, j - i, -abs(sl))
            if best is None or key > best[0]:
                best = (key, (i, S.l[i], sl))
    return best[1] if best else None


def _edge_flag(cx: _Ctx) -> Optional[Pattern]:
    """A short pullback at the right edge after a pole: the pole's high in the last EF_BACK sessions, a rise of EF_POLE+
    (and EF_POLE_ATR ATR) into it within EF_POLE_BARS, then EF_MIN+ sessions under it giving back at most EF_DEPTH of
    price and EF_RETRACE of the pole. Drawn as its two rails (a falling flag is two short lines on the pullback's highs
    and lows). Converging falling rails = falling wedge; falling highs over rising lows = pennant."""
    S = cx.S
    n = S.n
    if n < EF_POLE_BARS + EF_BACK:
        return None
    best = None
    for hk in range(n - 1 - EF_MIN, max(EF_POLE_BARS, n - 1 - EF_BACK) - 1, -1):
        H = S.h[hk]
        if H < max(S.h[max(0, hk - 5):hk + 1]) or max(S.c[hk + 1:n]) > H or max(S.h[hk + 1:n]) > H * 1.003:
            continue
        pk = min(range(hk - EF_POLE_BARS, hk + 1), key=lambda j: S.l[j])
        PL = S.l[pk]
        if PL <= 0 or H / PL - 1 < EF_POLE or H - PL < EF_POLE_ATR * S.atr[hk]:
            continue
        low = min(S.l[hk + 1:n])
        if 1 - low / H > EF_DEPTH or (H - low) / (H - PL) > EF_RETRACE:
            continue
        if best is None or H > best[1]:
            best = (hk, H, pk, PL, low)
    if best is None:
        return None
    hk, H, pk, PL, low = best
    end = n - 1
    up = _hug(S, hk, end, "H")
    dn = _flag_floor(S, hk, end)
    if dn is None:
        return None
    u = lambda k: up[1] + up[2] * (k - up[0])        # noqa: E731
    d = lambda k: dn[1] + dn[2] * (k - dn[0])        # noqa: E731
    w0, w1 = u(hk) - d(hk), u(end) - d(end)
    if w1 <= 0 or w0 <= 0:
        return None
    mid = max(1e-9, (u(end) + d(end)) / 2)
    htf = H / PL - 1 >= HTF_POLE and 1 - low / H <= HTF_DEPTH
    name = name_from_rails((u(end) - u(hk)) / mid, (d(end) - d(hk)) / mid, w0, w1, NR_FLAT_ATR * S.atr[end] / mid,
                           short=True, htf=htf)
    pn = _lsq_pennant(S, hk, end) if name == "Flag" else None
    if pn is not None:
        name = "Pennant"                                   # r18 S3: drawn on its regression rails
        (a1, ua), (b1, ub), (a2, da), (b2, db) = pn
        u = (lambda k0_, p0_, s_: (lambda k: p0_ + s_ * (k - k0_)))(a1, ua, (ub - ua) / max(1, b1 - a1))   # noqa: E731
        d = (lambda k0_, p0_, s_: (lambda k: p0_ + s_ * (k - k0_)))(a2, da, (db - da) / max(1, b2 - a2))   # noqa: E731
    lk = min(range(hk, end + 1), key=lambda j: S.l[j])
    p = Pattern(name=name, k0=hk, k1=end, top=H, pivot=u(end), pivot_k=hk, low=low, low_k=lk, long=False)
    if S.c[end] > u(end):
        p.bk, p.state = end, "buy zone"
    fk = hk                     # r16 N7: the lower rail is DRAWN from the flag-high bar (its fit may use a pole low)
    p.lines = [[(hk, u(hk)), (end, u(end))], [(fk, d(fk)), (end, d(end))]]
    p.path = [(end, u(end)), (hk, u(hk)), (hk, d(hk)), (end, d(end))]
    p.pts = [(hk, u(hk)), (end, u(end))]
    p.pts2 = [(hk, d(hk)), (end, d(end))]
    p.facts.append("Pole +%.0f%% from %s." % (100 * (H / PL - 1), C.px(PL)))
    p.pole_k = pk
    return p


def _weak(S, k: int) -> bool:
    """r17 S1: price is weak: a close under the 21 EMA or under the 50-day."""
    e21 = C.ema(S.c[:k + 1], 21)[k] if k >= 1 else S.c[k]
    return S.c[k] < e21 or (S.s50[k] is not None and S.c[k] < S.s50[k])


def _lsq(xs, ys):
    n = len(xs)
    mx, my = sum(xs) / n, sum(ys) / n
    vx = sum((x - mx) ** 2 for x in xs)
    sl = sum((x - mx) * (y - my) for x, y in zip(xs, ys)) / vx if vx else 0.0
    return sl, my - sl * mx


def _edge_bear_flag(cx: _Ctx) -> Optional[Pattern]:
    """r17 S1: a bear flag at the right edge: the pole's low in the last BF_BACK sessions and never undercut since, a
    drop of BF_DROP+ (and BF_DROP_ATR ATR) into it within BF_POLE_BARS, then a BF_LEN bounce retracing at most
    BF_RETRACE of the drop on a rising or flat floor, with price under the 21 EMA or the 50-day. Drawn as its two rails
    (the bounce's highs and lows); the breakdown level is the lower rail. Role bear."""
    S = cx.S
    n = S.n
    end = n - 1
    if n < BF_POLE_BARS + BF_BACK + 2 or not _weak(S, end):
        return None
    best = None
    for lk in range(end - BF_LEN[0], max(BF_POLE_BARS, end - min(BF_BACK, BF_LEN[1])) - 1, -1):
        L = S.l[lk]
        if L <= 0 or min(S.l[lk + 1:n]) < L:
            continue
        hk = max(range(lk - BF_POLE_BARS, lk), key=lambda j: S.h[j])
        H = S.h[hk]
        if 1 - L / H < BF_DROP or H - L < BF_DROP_ATR * S.atr[lk]:
            continue
        if BF_UP_POLE and S.s200[end] is not None and S.c[end] >= S.s200[end]:
            lo = min(range(hk, lk + 1), key=lambda j: S.l[j])          # the drop's own low (lk may sit later)
            half = max([j for j in range(hk, lo) if S.h[j] >= (H + S.l[lo]) / 2] or [hk])
            if lo - half < BF_UP_POLE:
                continue                    # the second half of the drop came in under 3 sessions
        fh = max(S.h[lk + 1:n])
        if (fh - L) / (H - L) > BF_RETRACE:
            continue
        ks = list(range(lk, n))
        sl, _ = _lsq(ks, [S.l[j] for j in ks])
        if sl < BF_FLOOR * S.atr[end]:
            continue
        if best is None or 1 - L / H > best[0]:
            best = (1 - L / H, lk, hk, H, L, fh)
    if best is None:
        return None
    drop, lk, hk, H, L, fh = best
    ks = list(range(lk, n))
    su, iu = _lsq(ks, [S.h[j] for j in ks])
    sd, idn = _lsq(ks, [S.l[j] for j in ks])
    iu += max(S.h[j] - (iu + su * j) for j in ks)          # the rails envelope the bounce
    idn += min(S.l[j] - (idn + sd * j) for j in ks[:-1] or ks)
    u = lambda k: iu + su * k                              # noqa: E731
    d = lambda k: idn + sd * k                             # noqa: E731
    if u(end) <= d(end):
        return None
    p = Pattern(name="Bear flag", k0=lk, k1=end, top=fh, pivot=d(end), pivot_k=lk, low=L, low_k=lk, long=False,
                role="bear")
    if S.c[end] < d(end):
        p.bk, p.state = end, "broke down"
    p.lines = [[(lk, u(lk)), (end, u(end))], [(lk, d(lk)), (end, d(end))]]
    p.path = [(end, u(end)), (lk, u(lk)), (lk, d(lk)), (end, d(end))]
    p.pts = [(lk, u(lk)), (end, u(end))]
    p.pts2 = [(lk, d(lk)), (end, d(end))]
    p.facts.append("Pole %.0f%% down from %s." % (-100 * drop, C.px(H)))
    p.pole_k = hk
    return p


def _coarse_swings(S, back: int) -> list:
    """r18 S1: a percent zigzag on highs / lows at the classic-pattern scale (RW_ZZ), the unconfirmed last extreme
    appended; [(k, price, 'H'|'L')] in the last `back` sessions, oldest first."""
    n = S.n
    xs = sorted(S.atr[j] / S.c[j] for j in range(max(0, n - 500), n) if S.c[j] > 0)
    pct = min(RW_ZZ[2], max(RW_ZZ[1], RW_ZZ[0] * (xs[len(xs) // 2] if xs else 0.03)))
    piv, up, hk, lk, ext = [], None, 0, 0, 0
    for i in range(n):
        if up is None:
            if S.h[i] >= S.h[hk]:
                hk = i
            if S.l[i] <= S.l[lk]:
                lk = i
            if hk > lk and S.h[hk] >= S.l[lk] * (1 + pct):
                piv.append((lk, S.l[lk], "L"))
                up, ext = True, hk
            elif lk > hk and S.l[lk] <= S.h[hk] * (1 - pct):
                piv.append((hk, S.h[hk], "H"))
                up, ext = False, lk
        elif up:
            if S.h[i] >= S.h[ext]:
                ext = i
            elif S.l[i] <= S.h[ext] * (1 - pct):
                piv.append((ext, S.h[ext], "H"))
                up, ext = False, i
        else:
            if S.l[i] <= S.l[ext]:
                ext = i
            elif S.h[i] >= S.l[ext] * (1 + pct):
                piv.append((ext, S.l[ext], "L"))
                up, ext = True, i
    out = [q for q in piv if q[0] >= n - 1 - back]
    if up is not None:
        tent = (ext, S.h[ext] if up else S.l[ext], "H" if up else "L")
        if not out or (tent[0] > out[-1][0] and out[-1][2] != tent[2]):
            out.append(tent)
    return out


def _hs_prior_ok(S, ls: int, top: bool) -> bool:
    """r19 B4: the move into a head and shoulders' left shoulder (session `ls`, real series) is a trend, not a bounce."""
    a = max(0, ls - HS_PRIOR_LOOK)
    if top:
        lo = min(S.l[a:ls]) if ls - a >= 10 else None
        if lo and S.h[ls] / lo - 1 >= HS_PRIOR_ADV:
            return True
        m, m0 = S.s200[ls], (S.s200[ls - HS_PRIOR_RISE] if ls >= HS_PRIOR_RISE else None)
        return bool(m and m0 and S.c[ls] > m and m > m0)
    return True       # r19 B4 gate (12/09): the inverse keeps its own prior-decline tests (IH_PRIOR / HS2_PRIOR); a 25%
                      # rule cut the traders' drawn inverse H&S in half at level 3 (26.4% -> 13.9%)


def _coarse_hs(cx: _Ctx, top: bool) -> Optional[Pattern]:
    """r18 S2: a head and shoulders (top) or an inverse one on the coarse swings (HS2_*). The neckline runs through the
    two troughs (peaks); it is the breakdown (breakout) level. A right shoulder on lighter volume than the left is said."""
    S = cx.S
    n = S.n
    end = n - 1
    if n < HS2_LOOK + 5:
        return None
    pv = _coarse_swings(S, HS2_LOOK)
    want = ["H", "L", "H", "L", "H"] if top else ["L", "H", "L", "H", "L"]
    for j in range(len(pv) - 1, 3, -1):
        q = pv[j - 4:j + 1]
        if [x[2] for x in q] != want:
            continue
        ls, t1, hd, t2, rs = q
        if end - rs[0] > HS2_RECENT or end - ls[0] < HS2_MIN:
            return None
        if top:
            head = hd[1] / max(ls[1], rs[1]) - 1
            a = max(0, ls[0] - 60)
            prior = S.c[ls[0]] / min(S.l[a:ls[0]]) - 1 if ls[0] - a >= 10 else 0.0
        else:
            head = 1 - hd[1] / min(ls[1], rs[1])
            prior = 1 - S.l[ls[0]] / max(S.h[max(0, ls[0] - 60):ls[0] + 1])
        ratio = (rs[0] - hd[0]) / max(1, hd[0] - ls[0])
        if head < HS_HEAD or abs(ls[1] - rs[1]) / max(ls[1], rs[1]) > HS_SHOULDER or prior < HS2_PRIOR or                 not (HS_SYM[0] <= ratio <= HS_SYM[1]):
            return None
        weak = not _hs_prior_ok(S, ls[0], top)      # r19 B4: no real trend into it -> level 5 only, not dropped
        sl = (t2[1] - t1[1]) / (t2[0] - t1[0])
        neck = lambda k: t1[1] + sl * (k - t1[0])          # noqa: E731
        if (top and S.c[end] > neck(end) * (1 + HS2_NECK_UP)) or (not top and S.c[end] < neck(end) * (1 - HS2_NECK_DN)):
            return None
        bk = None
        for i in range(rs[0] + 1, n):
            if (top and S.c[i] < neck(i)) or (not top and S.c[i] > neck(i)):
                bk = i
                break
        if bk is not None and ((top and S.c[end] > neck(end)) or (not top and S.c[end] < neck(end))):
            bk = None                                       # back on the other side: still forming at the neckline
        p = Pattern(name="H&S top" if top else "Inverse H&S", k0=ls[0], k1=end, top=max(x[1] for x in q),
                    pivot=neck(end), pivot_k=t2[0], low=min(x[1] for x in q), low_k=min(q, key=lambda x: x[1])[0],
                    shape="w", long=False, role="bear" if top else "bull")
        p.bk = bk
        p.weak = weak
        p.state = ("broke down" if top else "buy zone") if bk is not None else "forming"
        p.pts = [(x[0], x[1]) for x in q]
        p.path = [(x[0], x[1]) for x in q] + [(end, neck(end))]
        p.lines = [[(t1[0], t1[1]), (end, neck(end))]]
        p.facts.append("Neckline %s." % C.px(neck(end)))
        vl = sum(S.v[max(0, ls[0] - 2):ls[0] + 3])
        vr = sum(S.v[max(0, rs[0] - 2):rs[0] + 3])
        if vl > 0 and vr < 0.8 * vl:
            p.facts.append("Lighter volume on the right shoulder.")
        return p
    return None


def _rising_wedge(cx: _Ctx) -> Optional[Pattern]:
    """r18 S1: a rising wedge at the right edge (RW_*): from a swing low, the top rail rises RW_TOP+, the floor rises
    RW_FLOOR+ and faster, the rails converge under RW_CONV, the closes stay between them. Drawn as its two rails (each
    moved out to the farthest swing on its side); the breakdown level is the floor. Role bear."""
    S = cx.S
    n = S.n
    end = n - 1
    if n < RW_LOOK + 5:
        return None
    pv = _coarse_swings(S, RW_LOOK)[-RW_PIVOTS:]
    while pv and pv[0][2] != "L":
        pv = pv[1:]
    if RW_FROM_LOW and pv:
        lo = min((q for q in pv if q[2] == "L"), key=lambda q: q[1])
        pv = [q for q in pv if q[0] >= lo[0]]    # a rising wedge starts at its low: no lower low inside it (XPO 2/2025:
                                                 # a slide into April read as the wedge's first leg)
    hs = [q for q in pv if q[2] == "H"]
    ls = [q for q in pv if q[2] == "L"]
    if len(hs) < 2 or len(ls) < 2:
        return None
    k0 = pv[0][0]
    if end - k0 < RW_MIN:
        return None
    su, iu = _lsq([q[0] for q in hs], [q[1] for q in hs])
    sd, idn = _lsq([q[0] for q in ls], [q[1] for q in ls])
    u = lambda k: iu + su * k                              # noqa: E731
    d = lambda k: idn + sd * k                             # noqa: E731
    mid = (max(S.h[k0:n]) + min(S.l[k0:n])) / 2
    w0, w1 = u(k0) - d(k0), u(end) - d(end)
    if mid <= 0 or w0 <= 0 or w1 <= 0 or w0 / mid > RW_HEIGHT:
        return None
    cu, cd = (u(end) - u(k0)) / mid, (d(end) - d(k0)) / mid
    if not (cu >= RW_TOP and cd >= RW_FLOOR and cd > cu and w1 / w0 <= RW_CONV):
        return None
    a = S.atr[end]
    inside = sum(1 for j in range(k0, n) if d(j) - 0.5 * a <= S.c[j] <= u(j) + 0.5 * a) / (n - k0)
    if inside < RW_INSIDE:
        return None
    ou = max(q[1] - u(q[0]) for q in hs)                   # the drawn rails: moved out to the farthest swing
    od = min(q[1] - d(q[0]) for q in ls)
    U = lambda k: u(k) + ou                                # noqa: E731
    D = lambda k: d(k) + od                                # noqa: E731
    p = Pattern(name="Rising wedge", k0=k0, k1=end, top=max(q[1] for q in hs), pivot=D(end),
                pivot_k=max(q[0] for q in ls), low=min(q[1] for q in ls), low_k=min(ls, key=lambda q: q[1])[0],
                long=False, role="bear")
    for j in range(max(k0 + 1, end - 2), n):
        if S.c[j] < D(j) and S.c[j - 1] >= D(j - 1):
            p.bk = j
    p.state = "broke down" if p.bk is not None else "forming"
    p.lines = [[(hs[0][0], U(hs[0][0])), (end, U(end))], [(k0, D(k0)), (end, D(end))]]
    p.path = [(end, U(end)), (hs[0][0], U(hs[0][0])), (k0, D(k0)), (end, D(end))]
    p.pts = [(k0, U(k0)), (end, U(end))]
    p.pts2 = [(k0, D(k0)), (end, D(end))]
    p.facts.append("Top rail +%.0f%%, floor +%.0f%%: the floor rises faster." % (100 * cu, 100 * cd))
    return p


def _rail(S, a: int, pa: float, b: int, kind: str):
    """The line from the pivot (a, pa) through a later bar TL_SEP+ sessions away that keeps every bar from a to b on one
    side (a wick may poke through by TL_WICK ATR): over the highs (H) the lowest such line, under the lows (L) the highest.
    Returns (second pivot, slope) or None."""
    best = None
    for j in range(a + TL_SEP, b + 1):
        q = S.h[j] if kind == "H" else S.l[j]
        sl = (q - pa) / (j - a)
        if kind == "H":
            ok = all(S.h[i] <= pa + sl * (i - a) + TL_WICK * S.atr[i] for i in range(a + 1, b + 1))
            if ok and (best is None or sl < best[1]):
                best = (j, sl)
        else:
            ok = all(S.l[i] >= pa + sl * (i - a) - TL_WICK * S.atr[i] for i in range(a + 1, b + 1))
            if ok and (best is None or sl > best[1]):
                best = (j, sl)
    return best


def _outliers(S, a: int, b: int) -> set:
    """Event spikes a trader masks out of a pattern's lines (EVGO 8/1/2024, a 3.9-ATR earnings bar inside a 5-week
    triangle): a range of OUT_RANGE+ ATR or an opening gap of CL_GAP_ATR+ ATR (the prior bar's ATR)."""
    out = set()
    for j in range(max(1, a), b + 1):
        at = S.atr[j - 1] or S.atr[j]
        if at and ((S.h[j] - S.l[j]) >= OUT_RANGE * at or abs(S.o[j] - S.c[j - 1]) >= CL_GAP_ATR * at):
            out.add(j)
    return out


def _line_ok(S, i: int, pi: float, sl: float, a: int, b: int, kind: str, mask) -> Optional[list]:
    """Every unmasked bar a..b on its side of the line: over the highs (H) or under the lows (L), a wick through by
    TL_WICK ATR allowed and up to TL_SHAKE bars further when they close back inside (a shakeout the trader draws through).
    Returns the shakeout bars, or None when the line cuts price."""
    shake = []
    for k in range(a, b + 1):
        if k in mask:
            continue
        v = pi + sl * (k - i)
        at = S.atr[k]
        if kind == "H":
            if S.h[k] > v + TL_WICK * at:
                if S.c[k] > v + TL_SLACK * at and not _reclaim(S, k, i, pi, sl, kind):
                    return None
                shake.append(k)
        elif S.l[k] < v - TL_WICK * at:
            if S.c[k] < v - TL_SLACK * at and not _reclaim(S, k, i, pi, sl, kind):
                return None
            shake.append(k)
        if len(shake) > TL_SHAKE:
            return None
    return shake


def _reclaim(S, k: int, i: int, pi: float, sl: float, kind: str) -> bool:
    """A close through the line that the next TL_RECLAIM sessions take back (CIFR 2/5/2026 under the 13.1 floor, back
    over it by 2/9): the shakeout a trader draws the line through."""
    for m in range(k + 1, min(S.n, k + 1 + TL_RECLAIM)):
        v = pi + sl * (m - i)
        if (S.c[m] < v) if kind == "H" else (S.c[m] > v):
            return True
    return False


def _pivots(S, a: int, b: int, kind: str, f: int = TL_PIV) -> list:
    out = []
    for k in range(a, b + 1):
        lo, hi = max(a, k - f), min(b, k + f)
        if kind == "H" and S.h[k] >= max(S.h[lo:hi + 1]):
            out.append(k)
        elif kind == "L" and S.l[k] <= min(S.l[lo:hi + 1]):
            out.append(k)
    return out


def _touches(S, piv, i: int, pi: float, sl: float, kind: str, mask) -> int:
    arr = S.h if kind == "H" else S.l
    return sum(1 for k in piv if k not in mask and abs(arr[k] - (pi + sl * (k - i))) <= TL_TOUCH * S.atr[k])


def _best_lines(S, anchors, piv, body: int, kind: str, mask, start: Optional[int] = None,
                top: Optional[int] = 3) -> list:
    """The trader's line over (H) or under (L) price: through an anchor pivot and a second pivot TL_SEP+ sessions later,
    keeping price on one side (_line_ok) from `start` (default the anchor) to `body`; the most pivots touched wins (a flat
    line wins a near tie), then the most extreme anchor (the structure's low), then the flatter line. Returns the
    best `top` (None: all) as [(touches, i, pi, slope, j, quality)] (the next one is tried when the best makes no pattern: CIFR's floor
    through the 2/5/2026 shakeout low names a wedge 50% deep; the flat floor over it is the triangle)."""
    arr = S.h if kind == "H" else S.l
    out = []
    for i in anchors:
        for j in piv:
            if j < i + TL_SEP or j > body or j in mask:
                continue
            sl = (arr[j] - arr[i]) / (j - i)
            a = i if start is None else min(i, start)
            shake = _line_ok(S, i, arr[i], sl, a, body, kind, mask)
            if shake is None or any(k < i for k in shake):
                continue                          # a shakeout comes after the line's anchor, never under its start
            t = _touches(S, [k for k in piv if k >= a], i, arr[i], sl, kind, mask)
            flat = abs(sl) * max(1, body - i) <= TL_FLAT / 2 * arr[i]
            t -= sum(1 for k in shake if k in piv)    # a shakeout pivot is no touch ...
            key = (t + (TL_FLAT_PREF if flat else 0) - TL_SHAKE_COST * len(shake), arr[i] if kind == "H" else -arr[i],
                   -abs(sl))                         # ... and a line that needs shakeouts loses to a clean one
            out.append((key, (t, i, arr[i], sl, j, key[0])))
    out.sort(key=lambda x: x[0], reverse=True)
    return [x[1] for x in (out if top is None else out[:top])]


def _edge_lines(cx: _Ctx) -> Optional[Pattern]:
    """A triangle or wedge drawn the trader's way (v8: EVGO, IBIT, CIFR, FLGT, AFRM). The upper line from a MAJOR high of
    the structure (a high in the last TL_LOOK sessions nothing has cleared since, event spikes masked) through the lower
    high that touches the most pivots while keeping price under it; the lower line through two pivot lows (its first up
    to TL_LBACK sessions before the high: the pole's last lows, or the low of the slide before a lower high) touching the
    most pivots while keeping price over it. A wick or two may shake through and close back inside. The lines converge,
    price is still between them or broke out in the last TL_BREAK_MAX sessions, and every candidate high is tried: the
    most touched structure wins, then the longer one. Named by the slopes: flat top + rising floor = ascending triangle,
    falling top + flat floor = descending, falling top + rising floor = symmetrical, both falling = falling wedge, both
    rising = rising wedge."""
    S = cx.S
    n = S.n
    end = n - 1
    if n < TL_LOOK[1] + TL_LBACK + 5:
        return None
    if flat_tape(S, TL_LOOK[1] + TL_LBACK):
        return None                                   # r15 H14: a flat tape has no triangle (and made this 200x slower)
    a0 = n - 1 - TL_LOOK[1]
    mask_all = _outliers(S, a0 - TL_LBACK, end)
    best = None
    for br in (TL_BREAK, TL_BREAK_MAX):
        body = end - br
        pivH = _pivots(S, a0, body, "H")
        pivL = _pivots(S, a0 - TL_LBACK, body, "L")
        for A in range(a0, body - TL_LOOK[0] + 1):
            if A in mask_all or S.h[A] < max(S.h[max(0, A - 3):A + 1]):
                continue
            if any(S.h[j] > S.h[A] for j in range(A + 1, body + 1) if j not in mask_all):
                continue                              # the high is not behind us: price is at new highs
            ups = _best_lines(S, [A], [A] + [j for j in pivH if j > A], body, "H", mask_all)
            if not ups:
                continue
            floor = min(S.l[j] for j in range(A, body + 1) if j not in mask_all) - S.atr[A]
            anchorsL = [i for i in pivL if A - TL_LBACK <= i <= body - TL_SEP and i not in mask_all
                        and (i >= A or S.l[i] >= floor)]       # a floor before the high starts at the pattern's lows,
                                                               # never down in the pole
            dns = _best_lines(S, anchorsL, [j for j in pivL if j > A - TL_LBACK], body, "L", mask_all, start=A,
                              top=None)
            combos = [(up, dn) for up in ups for dn in dns]
            for up, dn in combos:
                tu, _, _, su, B, qu = up
                tl, La, la, sl, Lb, ql = dn
                if tu < 2 or tl < 2 or tu + tl < TL_MIN_TOUCH:
                    continue
                u = (lambda A_, s_: (lambda k: S.h[A_] + s_ * (k - A_)))(A, su)
                d = (lambda L_, p_, s_: (lambda k: p_ + s_ * (k - L_)))(La, la, sl)
                k0 = min(A, La)
                span = end - k0
                if RAIL_START_GUARD and abs(A - La) > RAIL_START_SHARE * span:
                    continue                              # r16 N7: both rails start in the first third of the span
                w0, w1 = u(k0) - d(k0), u(end) - d(end)
                if w0 <= 0 or w1 < TL_APEX * w0 or w1 > TL_CONV * w0:
                    continue                              # parallel, or already at its apex
                if w0 > TL_HEIGHT_DESC * u(k0):
                    continue                              # a 50%+ range is a collapse and a rebound, not a triangle
                if len([j for j in mask_all if j >= k0]) > OUT_MAX:
                    continue                              # an event chart, not a coil
                mid = (u(end) + d(end)) / 2
                ru, rd = su * span / mid, sl * span / mid
                name = name_from_rails(ru, rd, w0, w1, TL_FLAT)
                if name is None:
                    continue
                if name == "Falling wedge" and 1 - min(S.l[k0:n]) / S.h[A] > WEDGE_DROP:
                    continue
                if name != "Desc. triangle" and w0 > TL_HEIGHT * u(k0):
                    continue
                bull = name in CLASSIC_BULL
                bk = None
                for j in range(body + 1, n):
                    if bull and S.c[j] > u(j):
                        bk = j
                        break
                    if not bull and S.c[j] < d(j):
                        bk = j
                        break
                post = [j for j in range(body + 1, n) if j not in mask_all]
                if not bull and any(S.c[j] > u(j) + TL_SLACK * S.atr[j] for j in post):
                    continue
                if bull and any(S.c[j] < d(j) - TL_SLACK * S.atr[j] for j in post):
                    continue                              # it broke the wrong way: no longer the pattern
                if bk is None and br != TL_BREAK:
                    continue                              # the longer breakout window is only for a breakout
                major = S.h[A] >= max(S.h[max(0, A - TL_MAJOR):A + 1])
                score = (qu + ql + min(span, TL_LOOK[1]) / 15.0 + (TL_MAJOR_PREF if major else 0), -br)
                if best is None or score > best[0]:
                    best = (score, dict(name=name, A=A, B=B, La=La, la=la, Lb=Lb, u=u, d=d, k0=k0, bull=bull, bk=bk,
                                        tu=tu, tl=tl))
    if best is None:
        return None
    g = best[1]
    name, A, B, La, la, Lb, u, d, k0, bull, bk = (g[x] for x in ("name", "A", "B", "La", "la", "Lb", "u", "d", "k0",
                                                                "bull", "bk"))
    piv_k = bk if bk is not None else end
    p = Pattern(name=name, k0=k0, k1=end, top=S.h[A], pivot=u(piv_k) if bull else d(piv_k), pivot_k=B if bull else Lb,
                low=min(S.l[k0:n]), low_k=min(range(k0, n), key=lambda j: S.l[j]), long=False,
                role="bull" if bull else "bear")
    p.bk = bk
    p.state = ("buy zone" if bull else "broke down") if bk is not None else "forming"
    p.lines = [[(A, u(A)), (end, u(end))], [(La, d(La)), (end, d(end))]]
    p.path = [(end, u(end)), (A, u(A)), (La, d(La)), (end, d(end))]
    p.pts = [(k0, u(k0)), (end, u(end))]
    p.pts2 = [(k0, d(k0)), (end, d(end))]
    p.anchor = A
    p.facts.append("Top line %s to %s, floor from %s; %d touches." % (C.px(S.h[A]), C.px(S.h[B]), C.px(la),
                                                                      g["tu"] + g["tl"]))
    return p


class _Flip:
    """The series seen upside down (1/price: highs become lows), so one head-and-shoulders reader finds both."""

    def __init__(self, S):
        self.n = S.n
        self.h = [1.0 / x if x > 0 else 0.0 for x in S.l]
        self.l = [1.0 / x if x > 0 else float("inf") for x in S.h]
        self.c = [1.0 / x if x > 0 else 0.0 for x in S.c]


def _edge_ihs(cx: _Ctx, top_form: bool = False) -> Optional[Pattern]:
    """An inverse head and shoulders the way a trader circles it, right shoulder still forming allowed: the head is the
    lowest low of the last IH_LOOK sessions; the left shoulder the low of the IH_SIDE sessions before the head's
    decline, 3%+ over the head; a rally (the first neckline peak) between them; after the head a rally to the second
    neckline peak and a pullback (the right shoulder) that holds 3%+ over the head, within IH_SH of the left shoulder's
    depth. Price is between the right shoulder low and IH_NEAR over the neckline (or broke it in the last HS_RECENT)."""
    S = _Flip(cx.S) if top_form else cx.S
    n = S.n
    end = n - 1
    if n < IH_LOOK + IH_SIDE:
        return None
    hk = min(range(n - IH_LOOK, n - IH_GAP), key=lambda j: S.l[j])
    hd = S.l[hk]
    n2 = max(range(hk + IH_GAP // 2, n), key=lambda j: S.h[j], default=None)
    if n2 is None or n2 >= end:
        return None
    rs = min(range(n2 + 1, n), key=lambda j: S.l[j])
    # the left side mirrors the right: the left shoulder and the first neckline peak within 1.5x the right side's length
    w = max(2 * IH_GAP, min(IH_SIDE, int(1.5 * (rs - hk))))
    a = max(0, hk - w)
    if hk - a < IH_GAP:
        return None
    L2, N2 = S.l[rs], S.h[n2]
    if L2 < hd * (1 + HS_HEAD) or (N2 - hd) < IH_DEPTH * N2:
        return None
    # the first neckline peak: the highest local peak left of the head whose own trough (the left shoulder) makes a
    # shoulder that matches the right one; a peak on the decline from an older high has no such trough
    found = None
    peaks = [j for j in range(a, hk - 1) if S.h[j] >= max(S.h[max(0, j - 3):j + 4])]
    for n1 in sorted(peaks, key=lambda j: -S.h[j]):
        lo_a = max(0, n1 - w)
        if n1 - lo_a < 3:
            continue
        ls = min(range(lo_a, n1), key=lambda j: S.l[j])
        L1, N1 = S.l[ls], S.h[n1]
        if L1 < hd * (1 + IH_SHOULDER) or L2 < hd * (1 + IH_SHOULDER) or N1 < L1 * (1 + IH_RALLY):
            continue                                  # the head is IH_SHOULDER under both shoulders; a real rally between
        neck = max(N1, N2) if abs(N1 / N2 - 1) <= IH_FLAT and N2 >= N1 * (1 - IH_FALL) else None
        top = min(N1, N2)
        if max(L1, L2) > hd + IH_LOW * (top - hd):
            continue                                  # each shoulder dips into the lower part of the pattern
        if not (1 / IH_SH <= (N2 - L2) / (N1 - L1) <= IH_SH):
            continue
        if (N1 - hd) < IH_DEPTH * N1 or (N1 - hd) > IH_MAXD * N1:
            continue
        if not (1 / HS_SYM[1] <= (rs - hk) / max(1, hk - ls) <= HS_SYM[1]) or rs - ls < HS_MIN:
            continue
        found = (n1, ls, L1, N1, neck)
        break
    if found is None:
        return None
    n1, ls, L1, N1, neck = found
    if end - ls > IH_MAXLEN:
        return None                                   # a 28-week "iHS" (XHB 8/2025) is a base, not the shape drawn
    sl = 0.0 if neck is not None else (N2 - N1) / (n2 - n1)
    base = neck if neck is not None else N1
    nl = lambda k: base + sl * (k - n1)              # noqa: E731
    # a prior decline into the left shoulder
    if 1 - L1 / max(S.h[max(0, ls - 60):ls + 1]) < IH_PRIOR:
        return None
    weak = not _hs_prior_ok(cx.S, ls, top_form)       # r19 B4: level 5 only, not dropped
    bk = next((j for j in range(n2 + 1, n) if S.c[j] > nl(j)), None)
    if bk is not None and bk < n - HS_RECENT:
        return None
    c = S.c[end]
    if c < L2 or c > nl(end) * (1 + IH_NEAR) or c < hd + IH_UPPER * (nl(end) - hd):
        return None                                   # price is on the right shoulder's way up to the neckline
    if top_form and bk is None:
        return None                                   # a top is read once the neckline has gone (a bearish call)
    f = (lambda x: 1.0 / x) if top_form else (lambda x: x)      # noqa: E731  back to prices
    pts = [(ls, f(L1)), (n1, f(N1)), (hk, f(hd)), (n2, f(N2)), (rs, f(L2))]
    ps = [q for _, q in pts]
    # r16 N1: the neckline pivot is never projected over both neckline peaks (a rising neckline read 10.8% over the
    # year's high): capped at the higher peak
    piv = min(nl(end), max(N1, N2))
    p = Pattern(name="H&S top" if top_form else "Inverse H&S", k0=ls, k1=end, top=max(ps), pivot=f(piv),
                pivot_k=n2, low=min(ps), low_k=min(pts, key=lambda q: q[1])[0], shape="w", long=False,
                role="bear" if top_form else "bull")
    p.bk = bk
    p.weak = weak
    p.state = ("broke down" if top_form else "buy zone") if bk is not None else "forming"
    p.pts = pts
    p.path = list(pts) + ([(end, cx.S.c[end])] if rs < end else [])
    p.lines = [[(n1, f(nl(n1))), (end, f(nl(end)))]]
    p.facts.append("Neckline %s." % C.px(f(piv)))
    return p


def _edge_flat_top(cx: _Ctx) -> Optional[Pattern]:
    """A flat top: price is back at the high it topped at FT_MIN+ sessions ago (within FT_TOL, never closed over it),
    after a pullback of FT_DEPTH; the line across the two highs is the breakout level a trader draws, whatever the walk
    called the pieces in between (a W whose middle peak cleared does not clear the overhead high)."""
    S = cx.S
    n = S.n
    end = n - 1
    if n < FT_LOOK + 5:
        return None
    A = max(range(n - 1 - FT_LOOK, n - FT_MIN), key=lambda j: (S.h[j], -j))
    top = S.h[A]
    B = max(range(max(A + FT_MIN, n - 1 - FT_RECENT), n), key=lambda j: S.h[j], default=None)
    if B is None or not (top * (1 - FT_TOL) <= S.h[B] <= top * (1 + FT_OVER)):
        return None
    if max(S.h[A + 1:n]) > top * (1 + FT_OVER) or max(S.c[A + 1:n]) > max(top, S.h[B]):
        return None
    lk = min(range(A, B + 1), key=lambda j: S.l[j])
    depth = 1 - S.l[lk] / top
    if not (FT_DEPTH[0] <= depth <= FT_DEPTH[1]) or lk - A < 3 or B - lk < 3:
        return None
    if S.c[end] < top * (1 - FT_NEAR) or not _prior_ok(cx, A):
        return None
    if max(S.h[max(0, A - FT_SUPPLY):A + 1]) > top * (1 + FT_TOL):
        return None                                   # a lower high under overhead supply is no flat top
    piv = max(top, S.h[B])
    p = Pattern(name="Flat base" if depth <= FT_FLAT else "Consolidation", k0=A, k1=end, top=top, pivot=piv,
                pivot_k=B if S.h[B] >= top else A, low=S.l[lk], low_k=lk, long=True, clean=depth <= FT_CLEAN)
    p.facts.append("Tops %s and %s." % (C.px(top), C.px(S.h[B])))
    _geom(cx, p)
    return p


# ---- catalysts ------------------------------------------------------------------------------------------------------
def _suspects(S) -> set:
    """Sessions whose opening gap is implausible for the stock (a split not adjusted, a bad print): never a catalyst.
    Memoised on the Series (r19 B3: the reference lines read it too; a Series is one chart's immutable bars)."""
    memo = getattr(S, "_ciq_suspects", None)
    if memo is None:
        memo = _suspects_raw(S)
        try:
            S._ciq_suspects = memo
        except AttributeError:      # a frozen Series: no memo, same answer
            pass
    return memo


def _suspects_raw(S) -> set:
    out = set()
    for j in range(1, S.n):
        if S.c[j - 1] <= 0:
            continue
        g = abs(S.o[j] / S.c[j - 1] - 1)
        quiet = min((S.atr[i] / S.c[i] for i in range(max(1, j - 30), j) if S.c[i] > 0), default=0.0)
        if g >= SUSPECT_GAP and quiet > 0 and g >= SUSPECT_ATR * quiet:
            out.add(j)
    return out


def earnings_calendar(S, earnings=None, sus: Optional[set] = None) -> dict:
    """{session index: "confirmed" | "inferred"}: the report reaction sessions of the chart. Confirmed dates (the gap
    area's confirmed_sessions) win and cover their span; outside it the calendar is TRACKED from the bars (see
    QD_DAYS); a stock without a trackable rhythm falls back to the gap area's year-over-year inference."""
    from . import gap as G
    import bisect
    n = S.n
    sus = _suspects(S) if sus is None else sus
    conf = G.confirmed_sessions(S, earnings)
    out = {k: "confirmed" for k in conf}
    if n < 60:
        return out
    ords = [G._date(b["t"]).toordinal() for b in S.bars]
    vm = [G.volume_mult(S, j) if j else 0.0 for j in range(n)]

    def react(j):
        if j < 1 or S.c[j - 1] <= 0 or j in sus or vm[j] < REACT_VM:
            return 0.0
        if any(S.v[i] > S.v[j] for i in range(max(1, j - REACT_LOCAL), min(n, j + REACT_LOCAL + 1)) if i not in sus):
            return 0.0
        return vm[j] * (abs(S.o[j] / S.c[j - 1] - 1) + 0.5 * abs(S.c[j] / S.c[j - 1] - 1))

    R = [react(j) for j in range(n)]
    anchor = max(range(n), key=lambda j: R[j])
    picks, tries = set(), 1
    if R[anchor] > 0:
        picks.add(anchor)
        for sgn in (1, -1):
            base = ords[anchor]
            while True:
                c = base + sgn * QD_DAYS
                if c < ords[0] - 5 or c > ords[-1] + 5:
                    break
                tries += 1
                lo, hi = bisect.bisect_left(ords, c - Q_WIN), bisect.bisect_right(ords, c + Q_WIN)
                cand = max(range(lo, hi), key=lambda j: R[j] - Q_PULL * abs(ords[j] - c)) if hi > lo else None
                if cand is not None and R[cand] >= REACT_MIN:
                    picks.add(cand)
                    base = ords[cand]
                else:
                    base = c
    if len(picks) / tries < TRACK_QUALITY:
        picks = {k for k in G.inferred_sessions(S, ords) if k not in sus}
    for k in picks:
        if k not in out and not G.covered(earnings, ords[k]):
            out[k] = "inferred"
    return out


def _quarter_partner(S, cal: dict, k: int) -> bool:
    from . import gap as G
    o = G._date(S.t(k)).toordinal()
    for j in cal:
        if j != k and abs(abs(G._date(S.t(j)).toordinal() - o) - QD_DAYS) <= Q_WIN:
            return True
    return False


def _events(S, ctx) -> list:
    """_events_raw memoised on the Series for one earnings list (r19 B3: the reference lines anchor on the same
    catalysts the pattern area names; one reading, never two)."""
    key = id((getattr(ctx, "opts", None) or {}).get("earnings"))
    memo = getattr(S, "_ciq_events", None)
    if memo is not None and memo[0] == key:
        return memo[1]
    out = _events_raw(S, ctx)
    try:
        S._ciq_events = (key, out)
    except AttributeError:
        pass
    return out


def _events_raw(S, ctx) -> list:
    """Catalyst sessions: [{k, gap, vm, kind: PEG|ER Gapper|ER gap down|HVE, earnings: confirmed|inferred|None, hve,
    upper, held}]. PEG = an earnings gap up 4%+ on 2x+ volume closing in the upper half and up on the day (the gap
    area's PEG rule); ER Gapper = any other earnings gap UP; ER gap down = an earnings gap down; HVE = the highest
    volume in the bars we have on a non-earnings session."""
    from . import gap as G
    n = S.n
    sus = _suspects(S)
    cal = earnings_calendar(S, (getattr(ctx, "opts", None) or {}).get("earnings"), sus)
    hve_k = max(range(n), key=lambda j: (S.v[j], -j)) if n else None
    if hve_k is not None and (hve_k < G.HVE_MIN_HISTORY or G.volume_mult(S, hve_k) < HVE_VM or hve_k in sus):
        hve_k = None                # a 3-week-old listing's "highest ever", or a flat volume series: not an event
    out = []
    spikes = None
    for k in range(1, n):
        if S.c[k - 1] <= 0 or k in sus:
            continue
        gap = S.o[k] / S.c[k - 1] - 1
        vm = G.volume_mult(S, k)
        er = cal.get(k)
        if er is None and k != hve_k and 100 * abs(gap) >= G.ER_OPEN_PCT and vm >= G.ER_VM and G.real_er_gap(S, k) and                 not G.covered((getattr(ctx, "opts", None) or {}).get("earnings"), G._date(S.t(k)).toordinal()):
            if spikes is None:
                spikes = [j for j in G.spike_sessions(S) if j not in sus]
            if G.quarterly_rhythm(spikes, k):
                er = "rhythm"           # r17 S8: the gap area's quarterly-rhythm rule (2 earlier reactions ~63 apart)
        if er == "confirmed" and not G.real_er_gap(S, k):
            er = None               # r16 N4: the word only on a real gap (the gap area's one rule)
        if er == "inferred" and not (100 * abs(gap) >= G.ER_OPEN_PCT and vm >= EV_VOL):
            er = None               # an inferred report is drawn only when it GAPPED on big volume
        rhythm = er == "rhythm"
        if rhythm:
            er = "inferred"
        elif er == "inferred" and not _quarter_partner(S, cal, k):
            er = None               # ... and sits one fiscal quarter from another report session (v8 U 9/3/2024: a lone
                                    # +9% gap 6 months after the last inferred report is not an earnings date)
        if er is None and k != hve_k:
            continue
        rng = S.h[k] - S.l[k]
        upper = (S.c[k] - S.l[k]) / rng if rng > 0 else 0.5
        if er and gap > 0:
            strong = upper >= G.PEG_CLOSE_POS and S.c[k] >= S.c[k - 1]
            kind = "PEG" if (100 * gap >= G.PEG_OPEN_PCT and vm >= G.PEG_VM and strong) else "ER Gapper"
        elif er:
            kind = "ER gap down"     # in this school an "ER Gapper" gaps UP; a gap down is its own, bearish, word
        else:
            kind = "HVE"
        held = all(S.c[j] >= S.l[k] for j in range(k, n)) if gap >= 0 else \
            all(S.c[j] <= S.h[k] for j in range(k, n))
        out.append({"k": k, "gap": gap, "vm": vm, "kind": kind, "earnings": er, "hve": k == hve_k, "upper": upper,
                    "held": held, "rhythm": rhythm})
    return out


# ---- setups ---------------------------------------------------------------------------------------------------------
def _upper(S, k: int, f: float = 0.5) -> bool:
    r = S.h[k] - S.l[k]
    return r > 0 and (S.c[k] - S.l[k]) / r >= f


def best_setup(S, cur: Optional[Pattern], ema21: list, sw: list) -> Optional[dict]:
    """The single setup of the last SETUP_LOOK sessions, by rank: Breakout > UnR > Pullback 10/21 EMA > Breakout retest
    > Pocket pivot > Inside day; newest first within a rank. `trigger` = a close over it confirms; `invalid` = a close
    under it ends it."""
    k = S.n - 1
    if k < 25:
        return None
    s50 = S.s50[k]
    up = s50 is not None and S.c[k] > s50 and (S.s50[k - 10] or s50) <= s50
    up = up or (s50 is None and S.c[k] > S.e20[k] and S.e10[k] > S.e20[k])
    cands = []
    lows = [(kk, p) for kk, p, kind in sw[:-1] if kind == "L" and k - 60 <= kk]
    for j in range(max(25, k - SETUP_LOOK + 1), k + 1):
        av = C.avg_volume(S, j)
        vr = S.v[j] / av if av else None
        bull = cur is not None and cur.role == "bull"
        if bull and cur.bk == j:
            light = vr is not None and vr < BO_VOL
            why = "Closed over the %s pivot%s%s." % (C.px(cur.pivot), (" on %.1fx volume" % vr) if vr else "",
                                                     " (light volume)" if light else "")
            cands.append({"rank": 1, "k": j, "name": "Breakout", "why": why, "trigger": S.h[j], "pivot": cur.pivot,
                          "invalid": max(S.l[j], cur.pivot * (1 - FAIL_CUT)), "light": light})
        # UnR: undercut a swing low that held for 5+ sessions (or the base low) and closed back over it
        refs = [("swing low", p, kk) for kk, p in lows if kk < j - 4]
        if cur is not None and cur.role == "bull" and cur.low_k < j - 4:
            refs.append(("base low", cur.low, cur.low_k))
        for nm, ref, kk in sorted(refs, key=lambda r: -r[2]):
            if min(S.l[j], S.l[j - 1]) < ref < S.c[j] and _upper(S, j) and S.c[j] > S.o[j] \
                    and all(S.c[i] > ref for i in range(max(kk + 1, j - 6), j - 1)):
                cands.append({"rank": 2, "k": j, "name": "UnR",
                              "why": "Undercut the %s %s and closed back over it." % (nm, C.px(ref)),
                              "trigger": S.h[j], "invalid": min(S.l[j], S.l[j - 1])})
                break
        if up:
            for nm, e in (("Pullback 10 EMA", S.e10), ("Pullback 21 EMA", ema21)):
                ext = max(S.h[j - 10:j]) >= e[j] * (1 + EMA_EXT)
                held = all(S.c[i] > e[i] for i in range(j - 4, j))
                if ext and held and S.l[j] <= e[j] * (1 + EMA_TOUCH) and S.c[j] >= e[j] and (
                        nm == "Pullback 10 EMA" or S.l[j] < S.e10[j]):
                    cands.append({"rank": 3, "k": j, "name": nm,
                                  "why": "Pulled back to the %s EMA %s and held it." % (nm[-6:-4], C.px(e[j])),
                                  "trigger": S.h[j], "invalid": S.l[j]})
        # Pullback 50-day (O'Neil / Kell): in an uptrend, the first test of a rising 50-day after a run 8%+ over it
        m50 = S.s50[j]
        if m50 is not None and S.s50[j - 10] is not None and m50 >= S.s50[j - 10] and S.s200[j] is not None and \
                S.c[j] > S.s200[j] and max(S.h[j - 25:j]) >= m50 * (1 + MA50_EXT) and \
                S.l[j] <= m50 * (1 + MA50_TOUCH) and S.c[j] >= m50 * (1 - MA50_UNDER) and \
                all(S.l[i] > S.s50[i] for i in range(j - 15, j - 1) if S.s50[i] is not None):
            cands.append({"rank": 3, "k": j, "name": "Pullback 50-day",
                          "why": "First pullback to the rising 50-day %s after a run %.0f%% over it." % (
                              C.px(m50), 100 * (max(S.h[j - 25:j]) / m50 - 1)),
                          "trigger": S.h[j], "invalid": min(S.l[j], m50 * (1 - MA50_FAIL))})
        if bull and cur.bk is not None and cur.bk < j == k and S.c[j] < cur.pivot and S.c[j] >= S.e20[j]:
            cands.append({"rank": 4, "k": j, "name": "Breakout retest",
                          "why": "Back under the %s pivot, holding the 20 EMA %s." % (C.px(cur.pivot), C.px(S.e20[j])),
                          "trigger": cur.pivot, "invalid": min(S.l[cur.bk:j + 1])})
        downs = [S.v[i] for i in range(max(1, j - 10), j) if S.c[i] < S.c[i - 1]]
        near10 = S.l[j] <= S.e10[j] * 1.02 and S.c[j] <= S.e10[j] * 1.05 and S.c[j] >= S.e10[j]
        if up and S.c[j] > S.c[j - 1] and downs and S.v[j] > max(downs) and near10 and _upper(S, j):
            cands.append({"rank": 5, "k": j, "name": "Pocket pivot",
                          "why": "Up-day volume over every down day of the last 10, off the 10 EMA.",
                          "trigger": S.h[j], "invalid": S.l[j]})
        rj, rp_ = S.h[j] - S.l[j], S.h[j - 1] - S.l[j - 1]
        in_top = bull and S.l[j] >= cur.low + IN_TOP * (cur.pivot - cur.low) and S.c[j] <= cur.pivot * (1 + BUY_ZONE)
        if S.h[j] <= S.h[j - 1] and S.l[j] >= S.l[j - 1] and rj <= 0.7 * rp_ and (in_top or (up and S.c[j] > S.e10[j])):
            cands.append({"rank": 6, "k": j, "name": "Inside day",
                          "why": "Inside the prior session%s." % (" at the top of the base" if in_top else
                                                                  " over the 10 EMA"),
                          "trigger": S.h[j], "invalid": S.l[j]})
    # UnR of a moving average (Kell): an undercut of the 50-day or the 200-day in the last UNR_LOOK sessions, closed back
    # over it within 3 sessions, and held over it since (PLTR 11/21/2026: under the 200-day and back)
    for nm, ma in (("200-day", S.s200), ("50-day", S.s50)):
        for j in range(max(30, k - UNR_LOOK + 1), k + 1):
            if ma[j] is None or ma[j - 5] is None or not all(S.c[i] > ma[i] for i in range(j - 5, j)):
                continue
            if S.l[j] >= ma[j]:
                continue
            back = next((i for i in range(j, min(k, j + 3) + 1) if S.c[i] > ma[i]), None)
            if back is None or not all(S.c[i] > ma[i] * (1 - UNR_SLACK) for i in range(back, k + 1)):
                continue
            lo = min(S.l[j:back + 1])
            cands.append({"rank": 2, "k": back, "name": "UnR",
                          "why": "Undercut the %s %s on %s and closed back over it." % (nm, C.px(ma[j]), C.md(S.t(j))),
                          "trigger": S.h[back], "invalid": lo})
            break
    if not cands:
        return None
    return min(cands, key=lambda x: (x["rank"], -x["k"]))


# ---- the read -------------------------------------------------------------------------------------------------------
def _downtrend(S, ctx) -> bool:
    k = S.n - 1
    if S.s50[k] is not None:
        return bool(ctx.regime.get("downtrend"))
    if k < 5:
        return False
    return S.c[k] < S.e20[k] and S.e20[k] < S.e20[k - 5] and S.e10[k] < S.e20[k]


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


def _live_state(S, p: Pattern) -> None:
    """Today's state of a pattern that broke out recently: buy zone / extended / retest / failed."""
    if p.bk is None or p.role != "bull":
        return
    for j in range(p.bk, S.n):
        if S.c[j] < p.pivot * (1 - FAIL_CUT) or S.c[j] < p.low:
            p.state = "failed"
            return
    c = S.c[S.n - 1]
    p.state = "retest" if c < p.pivot else "buy zone" if c <= p.pivot * (1 + BUY_ZONE) else "extended"


RECLAIM = 0.02                   # r15 H6: a bearish pattern whose breakdown level is reclaimed by 2%+ on a close failed


def today_state(S, p: Pattern) -> None:
    """r15 H2 / H6: the state of a pattern that broke out (or down), re-checked against TODAY's close, whatever namer
    set it (the classic / edge namers set "buy zone" on the breakout bar and never looked again: a falling wedge read
    "in the buy zone" 9% under its pivot, an H&S top "broke down" 6% over its neckline).
      bull  a close under max(low, pivot - 8%) since the breakout -> failed (dated); else under the pivot -> retest;
            pivot .. +5% -> buy zone; over -> extended. A base that already worked (+20%) keeps "worked".
      bear  a close RECLAIM over the breakdown level since the breakdown -> failed (dated); over it -> retest; else
            broke down."""
    if p.bk is None or p.state in ("worked",):
        return
    n = S.n
    c = S.c[n - 1]
    if p.role == "bull":
        fail = max(p.low, p.pivot * (1 - FAIL_CUT))
        fk = next((j for j in range(p.bk, n) if S.c[j] < fail), None)
        if fk is not None:
            p.state, p.fail_k = "failed", fk
            return
        p.state = "retest" if c < p.pivot else "buy zone" if c <= p.pivot * (1 + BUY_ZONE) else "extended"
        return
    fk = next((j for j in range(p.bk, n) if S.c[j] > p.pivot * (1 + RECLAIM)), None)
    if fk is not None:
        p.state, p.fail_k = "failed", fk
        return
    p.state = "retest" if c > p.pivot else "broke down"


def _failed_breakout(S, pats: list) -> Optional[dict]:
    """r17 S7: the newest failed breakout in the last FB_RECENT sessions: a bull pattern that closed over its pivot and
    then, within FB_WINDOW sessions, closed FB_CUT+ back under it (the first such close). -> {k, bk, pivot, name}."""
    n = S.n
    best = None
    seen = set()
    for p in pats:
        if p is None or p.role != "bull" or p.bk is None or id(p) in seen:
            continue
        seen.add(id(p))
        fk = next((j for j in range(p.bk + 1, min(n, p.bk + FB_WINDOW + 1)) if S.c[j] <= p.pivot * (1 - FB_CUT)), None)
        if fk is None or fk < n - FB_RECENT:
            continue
        if best is None or fk > best["k"]:
            # r17 S7 gate: a failure price has since closed back over the pivot is history (level 4): a fresh breakout
            # after it read "Failed breakout" on 7 of 80 drawn breakouts
            best = {"k": fk, "bk": p.bk, "pivot": p.pivot, "name": p.name,
                    "reclaimed": any(S.c[j] > p.pivot for j in range(fk + 1, n))}
    return best


def _slingshot(S, ema21: list) -> Optional[int]:
    """r17 S9: the newest slingshot bar of the last SETUP_LOOK sessions (see SLING_UNDER), else None."""
    n = S.n
    if n < 60:
        return None
    e4h = C.ema(S.h, 4)
    for k in range(n - 1, max(SLING_UNDER + 50, n - SETUP_LOOK) - 1, -1):
        s50, s50p = S.s50[k], S.s50[k - 10]
        if s50 is None or s50p is None or not (ema21[k] > s50 and s50 > s50p and S.c[k] > s50):
            continue
        if S.c[k] > e4h[k] and all(S.c[k - i] < e4h[k - i] for i in range(1, SLING_UNDER + 1)):
            return k
    return None


def _three_weeks_tight(S) -> Optional[tuple]:
    """r17 S9: (k0, k1, top, low) of 3 weekly closes within TWT_SPREAD ending this week, after a TWT_ADV+ advance in an
    uptrend, else None. Weeks by ISO calendar week; the current week's latest close is its close."""
    import datetime as _dt
    n = S.n
    t = n - 1
    if n < TWT_ADV_BARS + 25 or S.s50[t] is None or S.s50[t - 10] is None:
        return None
    if not (S.c[t] > S.s50[t] >= S.s50[t - 10]):
        return None
    wk = lambda k: _dt.date.fromisoformat(S.t(k)).isocalendar()[:2]        # noqa: E731
    closes, starts, cur = [], [], None
    for k in range(t, max(0, t - 30), -1):
        w = wk(k)
        if w != cur:
            closes.append(S.c[k])
            starts.append(k)
            cur = w
        if len(closes) > TWT_WEEKS:
            break
    if len(closes) <= TWT_WEEKS:
        return None
    c3 = closes[:TWT_WEEKS]
    if max(c3) / min(c3) - 1 > TWT_SPREAD:
        return None
    if S.c[t] / min(S.l[t - TWT_ADV_BARS:t + 1]) - 1 < TWT_ADV:
        return None
    k0 = starts[TWT_WEEKS] + 1
    return k0, t, max(S.h[k0:t + 1]), min(S.l[k0:t + 1])


def name_guard(p: Pattern) -> None:
    """r15 H11: a name that no longer fits the geometry as drawn. The namers check their own thresholds on the bars they
    saw; a base that later grew (an extended flat base, a shelf top) can end deeper than its name allows: a "Flat base"
    17% deep is an unnamed Consolidation."""
    # r18 S6: measured the way the mark reports it (from the higher of the left high and the pivot: a flat base whose
    # pivot sits up to 2% over its left high read "16% deep" under the name; rotation ATI / BEAM / RL / TDY)
    deep = p.depth if FLAT_GUARD_PIVOT else (1 - p.low / p.top if p.top > 0 else 0.0)
    if p.name == "Flat base" and p.top > 0 and deep > FLAT_DEPTH + 1e-9:
        p.name, p.clean = "Consolidation", False


SPAN_GAP_PCT, SPAN_GAP_ATR, SPAN_GAP_VM = 0.08, 3.0, 2.5   # r16 N3: a catalyst gap a classic pattern may not span


def gap_inside(S, a: int, b: int) -> Optional[int]:
    """r16 N3: the first session in [a - 1, b] that opened at least max(8%, 3 prior ATR) away on 2.5x+ the 50-day volume
    (a catalyst gap), else None. A triangle / wedge / H&S fitted across one reads a crash or a pop as a coil; one
    anchored on the gap's own spike (its first bar the gap day or the day after) is the same fit."""
    for j in range(max(1, a - 1), min(b, S.n - 1) + 1):
        pc = S.c[j - 1]
        if pc <= 0:
            continue
        mv = abs(S.o[j] - pc)
        vm = C.vol_mult(S, j)
        if mv >= max(SPAN_GAP_PCT * pc, SPAN_GAP_ATR * C.atr_prior(S, j)) and vm is not None and vm >= SPAN_GAP_VM:
            return j
    return None


def read(S, ctx) -> dict:
    k = S.n - 1
    sw = swings(S)
    ipo = S.n < C.N_BARS and S.n < 600          # the data starts at the listing (a loader short of N_BARS)
    events = _events(S, ctx)
    # a PEG is a flag's pole while its gap-day low held for the next two weeks (a later breakdown does not undo the flag)
    pegs = [e["k"] for e in events if e["kind"] == "PEG" and not e.get("rhythm")    # r17 S8: a rhythm-only PEG
                                                                                     # is no flag pole (HTF stays)
            and all(S.c[j] >= S.l[e["k"]] for j in range(e["k"], min(S.n, e["k"] + PEG_HOLD + 1)))]
    cx = _Ctx(S, sw, ipo, pegs)
    pool = []                                         # r19 B6: every detector's shapes, for level 5
    pats = _segments(cx)
    asc = _ascending(cx, _pullbacks(cx))
    for a in asc:
        _resolve(S, a)
        # an ascending base replaces the short pieces it is made of; a named long base over the same bars wins
        if any(p.long and p.name != "Consolidation" and p.k0 < a.k1 and p.k1 > a.k0 for p in pats):
            continue
        pats = [p for p in pats if not (p.k0 < a.k1 and p.k1 > a.k0)]
        pats.append(a)
    pats.sort(key=lambda p: p.k0)
    _base_on_base(S, pats)
    _stage(S, pats, bear_bars(S, ctx))
    # inside a past UNNAMED range (a deep Base or a loose Consolidation) the market often traded a tighter, named base
    # on its right side first (PLUG 2026: the Feb-Mar base under the 11/2025 high launched the run; PLTR: the PEG flag
    # in August). Those are drawn in the history too (never counted: the count follows the outer walk).
    extra, covered = [], set()
    for p in pats:
        if p.bk is not None and p.name in UNNAMED:
            got = _inside(cx, p)
            if got:
                covered.add(id(p))      # the named base inside is what is drawn; the loose outer box would cage it
            extra += got
    flags = [f for f in _peg_flags(cx) if not any(abs(f.k0 - q.k0) <= 3 for q in pats + extra)]
    extra += [f for f in flags if f.bk is not None]
    for p in pats + extra:
        _geom(cx, p)
    # the right side of a base price is still in can hold its own, tighter structure (TSLA 11/2026: a W whose pivot
    # cleared 11/30 inside a 45-week range): it can be the current pattern but is not part of the base history/count
    inner = []
    if pats and pats[-1].bk is None and pats[-1].long and not pats[-1].clean:
        inner = [q for q in _segments(cx, after=pats[-1].low_k) if q.long or q.name in SHORT_NAMES]
    inner += [f for f in flags if f.bk is None]
    for q in inner:
        q.stage = None
        _geom(cx, q)
    downtrend = _downtrend(S, ctx)
    stage4 = bool(ctx.regime.get("stage4")) and all(C.regime(S, k - i)["stage4"] for i in range(1, STAGE4_CLOSES)
                                                    if k - i >= 0)
    # the current pattern: forming now, or broke out in the last BREAKOUT_RECENT sessions and not failed
    cur = None
    recent = [p for p in pats + inner if p.bk is not None and p.bk >= k - BREAKOUT_RECENT + 1]
    forming = [p for p in pats + inner if p.bk is None]
    for p in recent:
        _live_state(S, p)
    recent = [p for p in recent if p.state != "failed"]
    forming = [p for p in forming if actionable(S, p, downtrend)]
    if stage4:
        forming = [p for p in forming if p.after_peg is not None]
        recent = [p for p in recent if p.after_peg is not None or p.k0 > k - 30]
    if downtrend:
        forming = [p for p in forming if p.clean]
    cands = forming + recent
    cands = [p for p in cands if p.clean] or cands
    if cands:
        # the latest event wins: a base forming on top of a breakout, or a breakout out of the right side of a range
        cur = max(cands, key=lambda p: (p.k0 if p.bk is None else p.bk, RANK[p.name]))
    classic = [p for p in _classic(cx, ctx, ctx.atr) if gap_inside(S, p.k0, p.k1) is None]     # r16 N3
    for p in classic:
        today_state(S, p)
    if cur is None and classic:
        bulls = [p for p in classic if p.role == "bull" and not downtrend]
        bears = [p for p in classic if p.role == "bear"]
        pick = bulls or bears
        if pick:
            cur = max(pick, key=lambda p: RANK[p.name])
    elif cur is not None:
        # a head and shoulders top breaking down under a base that broke out is the more urgent read
        tops = [p for p in classic if p.name == "H&S top" and p.bk is not None and p.state == "broke down"]
        if tops and cur.state in ("retest",):
            cur = tops[0]
    # a flag at the right edge after a pole is THE pattern a trader draws now (it sits on top of any base it is part of)
    # unless it is the handle / right side of a named base the trader would draw instead (then both are drawn); a
    # triangle or wedge off the structure's major high replaces a loose bracket or a short segment flag
    second = None
    strong = cur is not None and cur.long and cur.name not in UNNAMED
    flag = _edge_flag(cx)
    cwh = _cup_with_edge_handle(cx, pats + inner, flag)      # r17 S5: the flag at the cup's rim is its handle
    pool += [x for x in (flag, cwh) if x is not None]
    if cwh is not None:
        cur, flag = cwh, None
        strong = True
    weak_pats = []                                    # r19 B4: shapes that failed a strictness rule -> level 5
    ihs = None
    for _top in (False, True):
        _h = _edge_ihs(cx, top_form=_top)
        if _h is not None and _h.weak:
            weak_pats.append(_h)
        elif _h is not None:
            ihs = _h
            break
    lines = _edge_lines(cx)
    if L5_ON:
        pool += [x for x in (ihs, lines, _edge_flat_top(cx)) if x is not None]
    if ihs is not None and gap_inside(S, ihs.k0, ihs.k1) is not None:
        ihs = None                                    # r16 N3: no H&S across a catalyst gap
    if lines is not None and gap_inside(S, lines.k0, lines.k1) is not None:
        lines = None                                  # r16 N3: no triangle / wedge across a catalyst gap
    tri = ihs or _edge_flat_top(cx) or lines
    if ihs is not None and lines is not None and "triangle" in lines.name and lines.k0 <= ihs.k0 - IH_TRI_EARLY:
        tri = lines                                   # v8 CIFR 2/2026: a "head" that is one shakeout under a flat floor
                                                      # months old is the descending triangle's floor, not an iHS
    if tri is not None and downtrend and tri.role == "bull" and tri.name not in ("Falling wedge", "Inverse H&S",
                                                                                 "Sym. triangle"):
        tri = None                                    # (a symmetrical coil after a slide is drawn: IBIT 12/2025)
    # a "flag" whose pole starts inside a triangle is the triangle's last swing; a triangle laid from the flag's own
    # high (flat floor or rising lows) is how a trader names a pullback of three weeks or more
    if flag is not None and tri is not None and (flag.pole_k >= tri.k0 or (
            tri.k0 >= flag.k0 - 2 and "triangle" in tri.name and flag.length >= 10) or (
            tri is lines and abs(getattr(tri, "anchor", tri.k0) - flag.k0) <= 2 and flag.length >= 10
            and flag.name == tri.name)):
        flag = None                                   # v8 FLGT: a 6-week converging pullback off the flag's own high is
                                                      # the falling wedge the trader names
    edge = flag or tri
    if edge is not None and strong and abs(edge.k0 - cur.k0) <= 3 and cur.bk is not None and \
            cur.pivot < edge.pivot * (1 - FT_TOL) and edge.name in ("Flat base", "Consolidation"):
        strong = False                                # broke out of a lower pivot inside the base; the top stands
    if edge is not None and strong and (abs(edge.k0 - cur.k0) <= 3 or (edge.role != cur.role and cur.bk is None
                                                                       and edge is not lines)):
        edge = None                                   # the same base from the same high (the walk's name stands), or a
                                                      # bearish read against a bullish base still forming (a triangle
                                                      # stays: its lines are the structure, CENX 3/2025)
    if edge is not None and not (cur is not None and cur.k0 >= edge.k0 and edge is flag):
        if strong and cur.bk is not None and cur.bk <= edge.k0:
            strong = False                            # the base broke out before this began: it is history now
        if strong:
            second = edge
        else:
            cur = edge
    for f in (cur, second):
        if f is not None and f.name in ("Flag", "Pennant") and f.length >= BOB_EDGE_MIN:
            # a tight pause of 2+ weeks just over a named base's pivot, before the breakout advanced 20%: base on base
            prior = [p for p in pats if p.long and p.name not in UNNAMED and p.bk is not None and p.bk <= f.k0]
            q = prior[-1] if prior else None
            if q is not None and f.k0 - q.bk <= BOB_NEAR and f.top < q.pivot * (1 + BOB_ADV) and \
                    f.low >= q.pivot * BOB_FLOOR:
                f.name, f.long = "Base on base", True
                f.facts.append("Over the %s pivot %s." % (q.name.lower(), C.px(q.pivot)))
    # r17 S3: a recent W beats a falling wedge / descending triangle laid on the same lows (the structure library's
    # drawn Ws read "Falling wedge" x40, "Desc. triangle" x21), and is the read when nothing else is
    dbw = _edge_double_bottom(cx) if not downtrend else None
    if L5_ON:
        _db5 = dbw if dbw is not None else _edge_double_bottom(cx)
        if _db5 is not None:
            _geom(cx, _db5)
            pool.append(_db5)
    if dbw is not None:
        a_, m_, b_ = dbw._w                                  # noqa: SLF001
        if cur is None or (cur.name in ("Falling wedge", "Desc. triangle") and _floor_on(cur, [a_[0], b_[0]], S)):
            _geom(cx, dbw)
            if second is cur:
                second = None
            cur = dbw
    # r17 S1: the bear side. A bear flag at the right edge, or the best bearish classic (rising wedge, H&S top,
    # descending triangle), is the read when nothing else is, and a SECOND mark beside a bull base that has not broken
    # out while price is weak (a forming bull base used to hide every bearish structure: rising wedge 1%, H&S top 8%,
    # bear flag 0% of the structure library at level 3)
    bear = None
    bflag = _edge_bear_flag(cx) if flag is None else None
    if bflag is not None:
        pool.append(bflag)
    if bflag is not None and gap_inside(S, bflag.k0, bflag.k1) is None:
        bear = bflag
    else:
        bc = [p for p in classic if p.role == "bear" and p.state != "failed" and p.name in BEAR_SECOND]
        if HS2_ON and not any(p.name == "H&S top" for p in bc + [cur, second] if p is not None):
            hs2 = _coarse_hs(cx, True)
            if hs2 is not None and hs2.weak:
                weak_pats.append(hs2)
                hs2 = None
            if hs2 is not None and gap_inside(S, hs2.k0, hs2.k1) is None:
                bc.append(hs2)
                pool.append(hs2)
        if RW_ON and not any(f is not None and f.name == "Rising wedge" for f in (cur, second)):
            rw = _rising_wedge(cx)
            if rw is not None:
                pool.append(rw)
            if rw is not None and gap_inside(S, rw.k0, rw.k1) is None:
                # the coarse-swing wedge replaces one the 1.5-ATR swings laid (XPO 7/2025: from a February low,
                # across the slide into April)
                bc = [p for p in bc if p.name != "Rising wedge"] + [rw]
        if bc:
            bear = max(bc, key=lambda p: RANK[p.name])
    if bear is not None and not any(bear is f for f in (cur, second)):
        if cur is None:
            cur = bear
        elif second is None and cur.role == "bull" and cur.bk is None and _weak(S, k):
            second = bear
        elif second is None and ((bear.name == "Rising wedge" and RW_ON) or (bear.name == "H&S top" and HS2_ON)):
            second = bear               # r18 S1/S2: a rising wedge or H&S top is drawn beside the read (the warning
                                        # in it; price is often still strong while it forms: 14 of 20 library hits)
    # r18 S2: an inverse head and shoulders on the coarse swings is the read when nothing else is, and a second mark
    # otherwise (beside a bull base on the same sessions it ships at level 4: one current shape per span)
    if HS2_ON and IHS2_ON and not any(f is not None and f.name == "Inverse H&S" for f in (cur, second)):
        ih2 = _coarse_hs(cx, False)
        if ih2 is not None and ih2.weak:
            weak_pats.append(ih2)
            ih2 = None
        if ih2 is not None:
            pool.append(ih2)
        if ih2 is not None and gap_inside(S, ih2.k0, ih2.k1) is None:
            if cur is None:
                cur = ih2
            elif second is None:
                second = ih2
    if cur is None and pats and pats[-1].bk is None:
        # a tight range that broke DOWN in the last weeks is the structure of the chart (SPY 11/2026: the Aug-Nov
        # 750-781 range); drawn as a bearish bracket with its breakdown level, never a buy point
        rb = _range_break(cx, pats[-1])
        if rb is not None:
            _geom(cx, rb)
            cur = rb
    for f in (cur, second):
        if f is not None:
            today_state(S, f)               # r15 H2/H6: every namer's state agrees with today's close
    for f in [cur, second] + pats + extra + inner:
        if f is not None:
            name_guard(f)                   # r15 H11: the name fits the drawn geometry
    down_far = None
    if downtrend:
        # r16 N2: in a downtrend a bull pattern is never "in the buy zone" (a fact: it broke out), and one still
        # forming with its pivot more than DOWN_PIVOT_ATR over the close is not the default read (level 4)
        for f in (cur, second):
            if f is not None and f.role == "bull" and f.bk is not None and f.state in ("buy zone", "extended", "retest"):
                f.state = "broke out"
        if cur is not None and cur.role == "bull" and cur.bk is None and S.c[k] < cur.pivot - DOWN_PIVOT_ATR * ctx.atr:
            down_far, cur = cur, None
            if second is not None and second.role == "bull" and second.bk is None:
                second = None
            if second is not None:
                cur, second = second, None          # r17 S1: the bear read stands alone
    # the base history in view: every base (and PEG flag) that started in the visible window and broke out; named
    # shapes first, newest first (a Consolidation is drawn after the named ones)
    hist = [p for p in pats + extra if p is not cur and p.bk is not None and p.bk >= ctx.w0 + 5
            and (p.long or p.name == "PEG flag") and id(p) not in covered]
    # named, and (nearly) whole on the chart: a base mostly left of the window is a clipped line across half of it
    named = sorted([p for p in hist if p.name not in UNNAMED and p.k0 >= ctx.w0 - HIST_CLIP * (p.bk - p.k0)],
                   key=lambda p: -p.bk)
    hist = named[:HIST_MAX]
    # v8 (judge 12/07): a past base the price has left 25%+ behind (either way), or any past base in a downtrend /
    # Stage 4, says nothing about the read today; it was most of the ink on IBIT, QQQ, NVDA and CIFR
    if downtrend or stage4:
        hist = []
    hist = [p for p in hist if abs(S.c[k] / p.pivot - 1) <= HIST_FAR]
    hist = hist[:HIST_MAX_WITH_CUR if cur is not None else HIST_MAX]
    # v6.13 sensitivity: the named past bases those soft gates dropped, for levels 4-5 of the pattern control. Level 4:
    # one cut only by the count (HIST_MAX / HIST_MAX_WITH_CUR); level 5: price has left it further (SENS_HIST_FAR), or
    # the trend is down. Never an unnamed range, never one mostly left of the window (HIST_CLIP stays).
    hist_extra = []
    for p in named[:SENS_HIST_MAX]:
        if any(p is q for q in hist):
            continue
        dist = abs(S.c[k] / p.pivot - 1)
        if dist > SENS_HIST_FAR:
            continue
        lvl = 4 if (dist <= HIST_FAR and not (downtrend or stage4)) else 5
        hist_extra.append((p, lvl))
    # catalysts in view: the recent ones, every PEG and the HVE; an old ER Gapper / ER gap down is the gap area's band
    eps_win = [e for e in events if e["k"] >= ctx.w0 and (e["k"] >= k - EVENT_RECENT or e["kind"] in ("PEG", "HVE"))]
    ema21 = C.ema(S.c, 21)
    setup = None if downtrend else best_setup(S, cur, ema21, sw)
    note = None
    if cur is None:
        note = NOTE_DOWNTREND if downtrend else NOTE_STAGE4 if stage4 else NOTE_NONE
    prior = None
    if cur is not None and cur.long:
        before = [p for p in pats if p.long and p.bk is not None and p.bk <= cur.k0 and p is not cur]
        prior = before[-1] if before else None
    failed_bo = _failed_breakout(S, [cur, second] + pats + extra + inner)
    sling = None if (downtrend or not SLINGSHOT_ON) else _slingshot(S, ema21)
    sling5 = _slingshot(S, ema21) if (L5_ON and not SLINGSHOT_ON and not downtrend) else None
    twt = None if downtrend else _three_weeks_tight(S)
    from . import gap as G
    exh = G.exhaustion_gaps(S) if EXHAUSTION_ON else []
    exh5 = G.exhaustion_gaps(S) if (L5_ON and not EXHAUSTION_ON) else []
    pool = pats + extra + inner + classic + pool
    return {"cur": cur, "hist": hist, "events": eps_win, "setup": setup, "downtrend": downtrend, "stage4": stage4,
            "note": note, "prior": prior, "all": pats, "second": second, "hist_extra": hist_extra, "down_far": down_far,
            "failed_bo": failed_bo, "slingshot": sling, "weak": weak_pats, "pool": pool,
            "slingshot5": sling5, "exhaustion5": exh5[-1] if exh5 else None, "twt": twt, "exhaustion": exh[-1] if exh else None}


# ---- the marks ------------------------------------------------------------------------------------------------------
def label(p: Pattern) -> str:
    n = p.k1 - (min(q[0] for q in p.path) if p.path else p.k0) + 1
    if p.name == "VCP":
        return "VCP %dT %dw" % (min(9, max(1, len(p.contractions))), C.weeks(n))
    if p.name in ("Flag", "PEG flag", "Pennant", "Bear flag"):
        return "%s %dd" % (p.name, max(1, n)) if n < 10 else "%s %dw" % (p.name, C.weeks(n))
    return "%s %dw" % (p.name, C.weeks(n))


def _ordinal(n: int) -> str:
    return "%d%s" % (n, {1: "st", 2: "nd", 3: "rd"}.get(n if n < 20 else n % 10, "th"))


def _md(S, k: int, ctx) -> str:
    return C.md(S.t(k), ref=ctx.asof)


def buy_zone(p: Pattern) -> Optional[list]:
    if p.role != "bull" or p.state in ("broke out", "failed"):     # r16 N2 / H6: no buy zone in a downtrend or failed
        return None
    return [C.rp(p.pivot), C.rp(p.pivot * (1 + BUY_ZONE))]


STATE_WORDS = {"forming": "forming", "buy zone": "in the buy zone", "extended": "extended past the buy zone",
               "retest": "back under the pivot after a breakout", "broke down": "broke down",
               "broke out": "broke out, in a downtrend (no buy zone)", "failed": "failed"}


def _fit(text: str, extra: list, cap: int = K.HOVER_TEXT_MAX) -> str:
    for s in extra:
        t = (text + " " + s).strip()
        if len(t) <= cap and not C.check(t):
            text = t
    return text[:cap]


def _trim(path, w0):
    """The path from the first visible bar: a leg that starts before the window starts at its value on bar w0."""
    out = []
    for i, (k, p) in enumerate(path):
        if k >= w0:
            if i > 0 and path[i - 1][0] < w0 and not out:
                k_a, p_a = path[i - 1]
                out.append((w0, p_a + (p - p_a) * (w0 - k_a) / max(1, k - k_a)))
            out.append((k, p))
    return out


def _clip(p: Pattern, w0: int) -> list:
    """The drawn path from the first visible bar: a bracket is clamped to the window (its rails start at w0); any
    other path keeps its legs, the first one cut at w0."""
    if getattr(p, "rect", False):
        return [(max(k, w0), q) for k, q in p.path]
    return _trim(p.path, w0)


def _counted(p: Pattern) -> bool:
    """A base count is shown only on a named, sound base (a loose Consolidation or a deep Base misleads: TSLA 35%)."""
    return bool(p.stage) and p.long and p.name not in UNNAMED and p.depth <= DEPTH_MAX


def _life(S, p: Pattern, current: bool) -> Optional[dict]:
    """r19 B2 item 8: facts.life for a shape: the current pattern's live steps, a past base's ending (failed, extended
    when it worked, else expired BREAKOUT_RECENT sessions after its breakout, the day it left the current read)."""
    if p.role != "bull":
        return None
    if current:
        return F.life(S, p.bk, p.pivot, p.state, p.fail_k, k0=p.k0)
    exp = None
    if p.bk is not None and p.state not in ("failed", "worked") and p.bk + BREAKOUT_RECENT < S.n:
        exp = p.bk + BREAKOUT_RECENT
    return F.life(S, p.bk, p.pivot, p.state, p.fail_k, k0=p.k0, expired_k=exp)


def _path_json(S, path):
    return [{"d": S.t(k), "p": C.rp(p)} for k, p in path]


def _shape_mark(S, ctx, p: Pattern, current: bool, rank: int = 0) -> dict:
    d = S.t
    lab = label(p)
    full = FULL.get(p.name, p.name)
    weeks = lab.rsplit(" ", 1)[-1] if p.name != "VCP" else lab[4:]
    stage = (" · %s base" % _ordinal(p.stage)) if _counted(p) else ""
    state = p.state if current else {"worked": "worked", "failed": "failed", "open": "broke out"}.get(p.state, p.state)
    if not current and p.state == "failed" and p.role == "bull" and S.c[S.n - 1] > p.pivot:
        state = "reclaimed"         # r16 N9: a failed base price has closed back over is not "failed" any more
    title = ("%s %s%s · %s" % (full, weeks, stage, state))
    if len(title) > K.HOVER_TITLE_MAX:
        title = ("%s%s · %s" % (lab, stage, state))[:K.HOVER_TITLE_MAX]
    start = min(q[0] for q in p.path) if p.path else p.k0
    if p.name == "Ascending base":
        text = "From %s: pivot %s." % (_md(S, start, ctx), C.px(p.pivot))
    elif p.role == "bull" and p.name not in CLASSIC_BULL:
        text = "From %s: pivot %s, low %s, %.0f%% deep." % (_md(S, start, ctx), C.px(p.pivot), C.px(p.low),
                                                             100 * p.depth)
    else:
        text = "From %s: %s %s." % (_md(S, start, ctx), "breakdown level" if p.role == "bear" else "pivot",
                                     C.px(p.pivot))
    extra = []
    if p.contractions and len(p.contractions) >= 2:
        extra.append("%dT contraction: %s." % (len(p.contractions), ", ".join("%d%%" % c for c in p.contractions)))
    extra += p.facts
    if p.after_peg is not None:
        extra.append("The PEG %s is its pole." % _md(S, p.after_peg, ctx))
    if p.bk is not None and p.role == "bull":
        if p.state == "worked":
            extra.insert(0, "Broke out %s, ran +%.0f%%." % (_md(S, p.bk, ctx), 100 * p.peak_gain))
        elif p.state == "failed" and p.fail_k is not None:
            extra.insert(0, "Broke out %s, failed %s%s." % (_md(S, p.bk, ctx), _md(S, p.fail_k, ctx),
                                                          ", reclaimed since" if state == "reclaimed" else ""))
        else:
            extra.insert(0, "Broke out %s." % _md(S, p.bk, ctx))
    elif p.bk is not None:
        if p.state == "failed" and p.fail_k is not None:
            extra.insert(0, "Broke down %s, reclaimed %s." % (_md(S, p.bk, ctx), _md(S, p.fail_k, ctx)))
        else:
            extra.insert(0, "Broke down %s." % _md(S, p.bk, ctx))
    elif current:
        extra.insert(0, "A close over %s confirms it." % C.px(p.pivot) if p.role == "bull" else
                     "A close under %s confirms it." % C.px(p.pivot))
    text = _fit(text, extra)
    geom = {"pts": [(d(k), v) for k, v in (p.bowl if p.shape == "bowl" and getattr(p, "bowl", None) else p.pts)]}
    if p.shape == "box":
        geom["pts2"] = [(d(k), v) for k, v in p.pts2]
    detail = {"name": p.name, "full_name": full, "state": state if not current else p.state, "current": current, "start": d(start),
              "end": d(p.k1), "pivot": C.rp(p.pivot), "pivot_d": d(p.pivot_k), "low": C.rp(p.low), "low_d": d(p.low_k),
              "depth_pct": round(100 * p.depth, 1), "weeks": round((p.k1 - start + 1) / 5, 1),
              "breakout_d": d(p.bk) if p.bk is not None else None, "buy_zone": buy_zone(p) if current else None,
              "fail_d": d(p.fail_k) if p.fail_k is not None else None,
              "base_count": p.stage if _counted(p) else None, "contractions": p.contractions or None,
              "life": _life(S, p, current),
              "clean": p.clean, "path": _path_json(S, _clip(p, ctx.w0) if not p.lines else p.path),
              "draw": ("bracket" if getattr(p, "rect", False) else "u" if p.shape == "bowl" else
                       "w" if p.name == "Double bottom" else "lines" if p.lines else "legs"),
              "lines": [_path_json(S, ln) for ln in p.lines] or None,
              "handle": ({"start": d(p.handle[0]), "end": d(p.handle[1]), "high": C.rp(p.handle[2]),
                          "low": C.rp(p.handle[3])} if p.handle else None),
              "after_peg": d(p.after_peg) if p.after_peg is not None else None,
              "bowl": _path_json(S, getattr(p, "bowl", None) or []) or None,
              # v8 (judge 12/07): a 3-day flag or a 5-week triangle is unreadable in a 252-bar window; the pattern view
              # zooms to about 2.5x the pattern (90-200 sessions), the way the team posts it
              "view_bars": (int(max(VIEW_MIN, min(VIEW_MAX, VIEW_MULT * (p.k1 - start + 1)))) if current else None)}
    if p.name in UNNAMED:
        geom["dash"] = True
    status = STATUS.get(state if not current else p.state, "active")
    pri = PRIORITY["shape"] if current else max(10, PRIORITY["hist"] - HIST_STEP * rank
                                                    - (CONSOL_DROP if p.name == "Consolidation" else 0))
    typ = p.shape
    if not current:
        # a past base is its outline (type "line"): the composer's one-current-shape rules (read line, C1, C2) never
        # mistake it for the current pattern
        typ = "line"
        vis = _clip(p, ctx.w0) or p.path
        if getattr(p, "rect", False):
            vis = vis[:2]           # the contract line is the bracket's top rail; detail.path carries the whole box
        geom = {"pts": [(d(k), v) for k, v in vis]}
        if len(geom["pts"]) < 2 or any(a[0] >= b[0] for a, b in zip(geom["pts"], geom["pts"][1:])):
            geom["pts"] = [(d(p.k0), p.top), (d(p.k1), p.pivot)]
    return K.mark(AREA, typ, p.role, lab, anchors=("base", d(p.k0)), priority=pri, status=status,
                  hover_title=title, hover_text=text, detail=detail, d0=d(start), d1=d(p.k1), **geom)


def _pivot_mark(S, ctx, p: Pattern, absorbed_prior: Optional[Pattern]) -> dict:
    bz = buy_zone(p)
    lab = label(p)
    text = "%s pivot, %s." % (lab, STATE_WORDS.get(p.state, p.state))
    extra = []
    if bz:
        extra.append("Buy zone %s-%s." % (C.px(bz[0]), C.px(bz[1])))
    if p.state == "forming":
        extra.append("A close over %s confirms it." % C.px(p.pivot) if p.role == "bull" else
                     "A close under %s confirms it." % C.px(p.pivot))
    elif p.bk is not None and p.role == "bull":
        extra.append("Broke out %s. A close under %s ends it." % (_md(S, p.bk, ctx),
                                                                 C.px(max(p.low, p.pivot * (1 - FAIL_CUT)))))
    if absorbed_prior is not None:
        extra.append("Prior base: %s, broke out %s." % (label(absorbed_prior).lower(),
                                                        _md(S, absorbed_prior.bk, ctx)))
    # r19 B1 item 1: the breakout day's facts (volume vs the 50-day, close in range, gap over the pivot, RS line at a
    # new high) and the pivot's state with the day it began (facts.py); the hover gets them last, the card all of them
    bo = ps = None
    if p.role == "bull":
        bo = F.breakout(S, p.bk, p.pivot, F.rs_nh_dates(ctx.opts)) if p.bk is not None else None
        ps = F.pivot_state(S, p.bk, p.pivot, p.state, p.fail_k)
        lf = F.life(S, p.bk, p.pivot, p.state, p.fail_k, k0=p.k0)
        if bo is not None:
            extra.insert(0, F.breakout_text(bo, ref=ctx.asof))
    text = _fit(text, extra)
    word = "Pivot" if p.role == "bull" else "Breakdown"
    since = (" since %s" % _md(S, S.idx()[ps["since"]], ctx)) if ps and ps.get("since") and ps["state"] != "active" else ""
    # r19 B2 item 8: "a refit gets a new id" was built (the anchor bar, pivot_k, in the id) and MEASURED: on the two
    # 100-stock rotations it added 11 on-off-on flickers each (NET, CRWV, HOOD, URI, NEM, ENTG: fits that alternate
    # between two anchor bars day to day), so the id stays the base start and the anchor bar is detail.pivot_d. The
    # alternating fit itself is the defect to fix (pattern hysteresis), not the id.
    return K.mark(AREA, "pivot", "pivot", C.pivot_label(p.pivot), anchors=("pivot", S.t(p.k0)),
                  priority=PRIORITY["pivot"], status=STATUS.get(p.state, "active"),
                  hover_title=("%s %s · %s%s" % (word, C.px(p.pivot), p.state, since))[:K.HOVER_TITLE_MAX],
                  hover_text=text,
                  detail={"state": p.state, "buy_zone": bz, "role": p.role, "pivot_d": S.t(p.pivot_k),
                          "breakout": bo, "pivot_state": ps, "life": lf if p.role == "bull" else None},
                  price=p.pivot, d0=S.t(max(p.pivot_k, S.n - 1 - PIVOT_STUB)), d1=None)


EVENT_WORDS = {"PEG": "Power earnings gap", "ER Gapper": "Earnings gap up", "ER gap down": "Earnings gap down",
               "HVE": "Highest volume ever"}
# one colour per catalyst (owner proxy 12/07): green PEG, amber ER Gapper, red earnings gap down, blue HVE
EVENT_COLOR = {"PEG": "#3fb950", "ER Gapper": "#e3b341", "ER gap down": "#f85149", "HVE": "#58a6ff"}


def _event_mark(S, ctx, e: dict) -> dict:
    k = e["k"]
    d0 = S.t(k)
    up = e["gap"] >= 0 if e["kind"] != "HVE" else S.c[k] >= S.c[k - 1] if k else True
    title = "%s %s" % (EVENT_WORDS[e["kind"]], _md(S, k, ctx))
    if e["kind"] == "HVE":
        text = "The highest-volume session in the bars we have (%.1fx the 50-day average)." % e["vm"]             if e["vm"] else "The highest-volume session in the bars we have."
        text = _fit(text, ["Not an earnings session."])
    else:
        text = "Opened %+.1f%% on %.1fx volume, closed %s of its range." % (
            100 * e["gap"], e["vm"], "in the upper half" if e["upper"] >= 0.5 else "in the lower half")
        if e["earnings"] == "inferred":
            text = _fit(text, ["Earnings date inferred: its big-volume gaps repeat on the report calendar."])
        if e.get("hve"):
            text = _fit(text, ["Highest volume in the bars we have."])
        if up:
            text = _fit(text, ["Has held the gap-day low %s." % C.px(S.l[k]) if e["held"] else
                               "Closed under the gap-day low %s since." % C.px(S.l[k])])
        else:
            text = _fit(text, ["Still under the gap-day high %s." % C.px(S.h[k]) if e["held"] else
                               "Has closed back over the gap-day high %s." % C.px(S.h[k])])
    recent = k >= S.n - EVENT_RECENT
    if e["kind"] == "HVE":
        pri = PRIORITY["hve"]
    elif e["kind"] == "ER gap down":
        pri = PRIORITY["event_recent"] - 6 if recent else PRIORITY["event"] - 6
    else:
        pri = PRIORITY["event_recent"] if recent else PRIORITY["peg"] if e["kind"] == "PEG" else PRIORITY["event"]
    # the marker sits OUTSIDE the bar on the side away from the gap: above a gap up, below a gap down
    return K.mark(AREA, "marker", "bull" if up else "bear", e["kind"], anchors=("event", d0), priority=pri,
                  status="confirmed", yields_to=[C.mark_id("gap", d0)] if e["kind"] != "HVE" else [],
                  hover_title=title[:K.HOVER_TITLE_MAX], hover_text=text[:K.HOVER_TEXT_MAX], d0=d0,
                  at="high" if up else "low",
                  detail={"kind": e["kind"], "color": EVENT_COLOR[e["kind"]], "gap_pct": round(100 * e["gap"], 1),
                          "vol_x": round(e["vm"], 1), "earnings": e["earnings"], "hve": bool(e.get("hve")),
                          "held": e["held"]})


def _setup_mark(S, ctx, x: dict) -> dict:
    d0 = S.t(x["k"])
    bo = None
    if x["name"] == "Breakout" and x.get("pivot") is not None:
        # r19 B1 item 1: the breakout bar's own facts (facts.breakout), dated, in the card and the hover
        bo = F.breakout(S, x["k"], x["pivot"], F.rs_nh_dates(ctx.opts))
    done = next((j for j in range(x["k"] + 1, S.n) if S.c[j] > x["trigger"]), None)
    if done is not None:
        text = "%s Confirmed by the close over %s on %s; a close under %s ends it." % (
            x["why"], C.px(x["trigger"]), _md(S, done, ctx), C.px(x["invalid"]))
    else:
        text = "%s A close over %s confirms it; a close under %s ends it." % (x["why"], C.px(x["trigger"]),
                                                                             C.px(x["invalid"]))
    if bo is not None:
        more = F.breakout_text(dict(bo, vol_x=None), ref=ctx.asof).split(": ", 1)[-1]   # its volume is said
        text = _fit(text, [more[0].upper() + more[1:]])
    return K.mark(AREA, "marker", "bull", x["name"], anchors=("setup", d0), priority=PRIORITY["setup"],
                  status="active", hover_title=("%s %s" % (x["name"], _md(S, x["k"], ctx)))[:K.HOVER_TITLE_MAX],
                  hover_text=text.strip()[:K.HOVER_TEXT_MAX], d0=d0, at="low",
                  detail={"trigger": C.rp(x["trigger"]), "invalid": C.rp(x["invalid"]), "p": C.rp(S.l[x["k"]]),
                          "light_volume": bool(x.get("light")), **({"breakout": bo} if bo is not None else {})})


def _word_marker(S, ctx, k: int, word: str, role: str, pri: int, text: str) -> dict:
    """r17 S9: a dated pattern-area word marker (Slingshot, Exhaustion gap)."""
    d0 = S.t(k)
    return K.mark(AREA, "marker", role, word, anchors=(word.lower().replace(" ", "_"), d0), priority=pri,
                  status="active" if role == "bull" else "confirmed",
                  hover_title=("%s %s" % (word, _md(S, k, ctx)))[:K.HOVER_TITLE_MAX], hover_text=text[:K.HOVER_TEXT_MAX],
                  d0=d0, at="low" if role == "bull" else "high", detail={"kind": word.lower()})


def _failed_mark(S, ctx, f: dict) -> dict:
    """r17 S7: the dated "Failed breakout" marker (role bear) on the first close 3%+ back under the pivot."""
    d0 = S.t(f["k"])
    text = "Broke out over %s on %s, closed %.1f%% back under it %d sessions later." % (
        C.px(f["pivot"]), _md(S, f["bk"], ctx), 100 * (1 - S.c[f["k"]] / f["pivot"]), f["k"] - f["bk"])
    return K.mark(AREA, "marker", "bear", "Failed breakout", anchors=("failed", d0), priority=PRIORITY["failed_bo"],
                  status="confirmed", hover_title=("Failed breakout %s" % _md(S, f["k"], ctx))[:K.HOVER_TITLE_MAX],
                  hover_text=text[:K.HOVER_TEXT_MAX], d0=d0, at="high",
                  detail={"pivot": C.rp(f["pivot"]), "breakout_d": S.t(f["bk"]), "pattern": f["name"]})


FLAT_TAPE = 0.005                # r15 H14: a window whose whole range is under 0.5% of the price is a flat tape


def flat_tape(S, bars: int) -> bool:
    """r15 H14: the last `bars` sessions trade inside FLAT_TAPE of the price (no structure to fit; every bar ties as a
    pivot and the rail search went quadratic: 16.5 s on a flat series)."""
    a = max(0, S.n - bars)
    lo = min(S.l[a:])
    return lo > 0 and max(S.h[a:]) / lo - 1 < FLAT_TAPE


SAME_SPAN = 0.5                  # r16 N6: two shapes sharing half of the LONGER one's sessions are one base (a W inside
                                 # a 15-week triangle is two structures the team draws together: the gate's truth)


def _overlap(a: Pattern, b: Pattern) -> float:
    lo, hi = max(a.k0, b.k0), min(a.k1, b.k1)
    return max(0, hi - lo + 1) / max(1, min(a.k1 - a.k0 + 1, b.k1 - b.k0 + 1))


def _level5(S, ctx, r: dict, seen: set) -> list:
    """r19 B6: every shape a detector found that no level drew, at sensitivity 5 (newest first, L5_MAX). A shape is the
    same as a drawn one when it has the same name and shares half its span. The default levels never change."""
    k = S.n - 1
    drawn = [x for x in [r.get("cur"), r.get("second"), r.get("down_far")] + list(r.get("hist") or [])
             + [p for p, _ in (r.get("hist_extra") or [])] + list(r.get("weak") or []) if x is not None]
    out, took = [], []
    pool = sorted({id(p): p for p in r.get("pool") or []}.values(), key=lambda p: -(p.bk if p.bk is not None else p.k1))
    for p in pool:
        if len(out) >= L5_MAX:
            break
        if p.k1 < ctx.w0 or (p.name in UNNAMED and p.bk is not None):
            continue
        if any(q.name == p.name and _overlap(p, q) >= 0.5 for q in drawn + took):
            continue
        if gap_inside(S, p.k0, p.k1) is not None and p.name not in ("PEG flag", "Flag", "High tight flag"):
            continue
        try:
            if not p.path and not p.pts and not p.lines:
                _geom(_Ctx(S, swings(S), False, []), p)
            today_state(S, p)
            name_guard(p)
            cur_like = p.bk is None or p.bk >= k - BREAKOUT_RECENT + 1
            m = _shape_mark(S, ctx, p, cur_like)
        except Exception:  # noqa: BLE001  a level-5 extra is optional
            continue
        if m["id"] in seen:
            m = dict(m, id="%s:l5:%s" % (m["id"], p.name.lower().replace(" ", "-").replace("&", "")))
            if m["id"] in seen:
                continue
        seen.add(m["id"])
        m["priority"] = max(5, L5_PRIORITY - len(out))
        m["sens"] = 5
        took.append(p)
        out.append(m)
    if r.get("slingshot5") is not None and r.get("slingshot") is None:
        j = r["slingshot5"]
        m = _word_marker(S, ctx, j, "Slingshot", "bull", L5_PRIORITY,
                         "Closed over the 4-day EMA of the highs after %d+ closes under it, in an uptrend. "
                         "A close over %s confirms it." % (SLING_UNDER, C.px(S.h[j])))
        if m["id"] not in seen:
            seen.add(m["id"])
            out.append(dict(m, sens=5))
    if r.get("exhaustion5") is not None and r.get("exhaustion") is None:
        k_, fk_ = r["exhaustion5"]
        m = _word_marker(S, ctx, k_, "Exhaustion gap", "bear", L5_PRIORITY,
                         "Gapped up after a run, then a close back under the gap on %s filled it within %d sessions."
                         % (_md(S, fk_, ctx), fk_ - k_))
        if m["id"] not in seen:
            seen.add(m["id"])
            out.append(dict(m, sens=5))
    return out


def same_span(a: Pattern, b: Pattern) -> bool:
    """r16 N6: do two patterns name the same sessions (overlap over SAME_SPAN of the longer)?"""
    lo, hi = max(a.k0, b.k0), min(a.k1, b.k1)
    long_ = max(a.k1 - a.k0, b.k1 - b.k0) + 1
    return hi >= lo and (hi - lo + 1) >= SAME_SPAN * long_


RAIL_NAMES = ("Asc. triangle", "Desc. triangle", "Sym. triangle", "Falling wedge", "Rising wedge")
NAME_HOLD = (0.6, 1.6)           # r15 H8: yesterday's two-rail name stands while today's rails still read it with the
NAME_HOLD_START = 5              # flat threshold scaled within this band (and the pattern starts within 5 sessions)


def hold_name(S, cur: Optional[Pattern], prev) -> None:
    """r15 H8 (stress audit: the current pattern's name changed 16 times in 60 transitions, Asc -> Sym -> Asc triangle):
    a two-rail pattern keeps yesterday's name unless the geometry changed clearly: today's rails, read with the flat
    threshold anywhere in NAME_HOLD x NR_FLAT, still give yesterday's name, the role is the same and the pattern starts
    within NAME_HOLD_START sessions of yesterday's. Pure over the bars and yesterday's marks."""
    if cur is None or not prev or cur.name not in RAIL_NAMES or len(cur.lines or []) < 2:
        return
    pm = next((m for m in prev if m.get("type") in SHAPES_ and (m.get("detail") or {}).get("current")), None)
    if pm is None:
        return
    pd = pm.get("detail") or {}
    pn = pd.get("name")
    if pn == cur.name or pn not in RAIL_NAMES or (pn in CLASSIC_BULL) != (cur.name in CLASSIC_BULL):
        return
    ix = S.idx()
    start = min(q[0] for q in cur.path) if cur.path else cur.k0
    if pd.get("start") not in ix or abs(ix[pd["start"]] - start) > NAME_HOLD_START:
        return
    (a0, pa0), (a1, pa1) = cur.lines[0][0], cur.lines[0][-1]
    (b0, pb0), (b1, pb1) = cur.lines[1][0], cur.lines[1][-1]
    if a1 == a0 or b1 == b0:
        return
    u = lambda k: pa0 + (pa1 - pa0) * (k - a0) / (a1 - a0)        # noqa: E731
    d = lambda k: pb0 + (pb1 - pb0) * (k - b0) / (b1 - b0)        # noqa: E731
    k0, end = cur.k0, S.n - 1
    mid = max(1e-9, (u(end) + d(end)) / 2)
    for f in NAME_HOLD:
        if name_from_rails((u(end) - u(k0)) / mid, (d(end) - d(k0)) / mid, u(k0) - d(k0), u(end) - d(end),
                           NR_FLAT * f) == pn:
            cur.name = pn
            return


SHAPES_ = ("box", "bowl", "w")


def find(S, ctx, prev=None) -> dict:
    """Area entry point (AREA_API.md). Marks ranked: current shape > pivot > setup > a recent PEG / ER Gapper >
    historical bases (newest first) > HVE > older catalysts. The composer caps the area."""
    r = read(S, ctx)
    cur = r["cur"]
    try:
        hold_name(S, cur, prev)
    except Exception:  # noqa: BLE001  stability is a refinement; today's name still ships
        pass
    marks = []
    if cur is not None:
        marks.append(_shape_mark(S, ctx, cur, True))
        if cur.role == "bull":
            marks.append(_pivot_mark(S, ctx, cur, None))
    late = []                                   # r16 N6: one current shape per span; a second name ships at level 4
    if r.get("second") is not None:
        m2 = _shape_mark(S, ctx, r["second"], True)
        m2["priority"] = PRIORITY["second"]
        if r["second"].name in WARN_SECOND:
            m2["priority"] = WARN_PRIORITY      # r18 gate: the warning takes only the room the words leave
        # r17 S1: a bearish second beside a bullish base is a different read, not a second name for the same span
        (late if cur is not None and same_span(cur, r["second"]) and cur.role == r["second"].role
         else marks).append(m2)
    if r["setup"] is not None:
        marks.append(_setup_mark(S, ctx, r["setup"]))
    words, late_words = [], []                  # r17: the round's word marks fill only the default level's free room
    if r.get("failed_bo") is not None:
        (late_words if r["failed_bo"].get("reclaimed") else words).append(_failed_mark(S, ctx, r["failed_bo"]))
    if r.get("slingshot") is not None:
        words.append(_word_marker(S, ctx, r["slingshot"], "Slingshot", "bull", PRIORITY["setup"] - 1,
                                  "Closed over the 4-day EMA of the highs after %d+ closes under it, in an uptrend. "
                                  "A close over %s confirms it." % (SLING_UNDER, C.px(S.h[r["slingshot"]]))))
    if r.get("exhaustion") is not None:
        k_, fk_ = r["exhaustion"]
        words.append(_word_marker(S, ctx, k_, "Exhaustion gap", "bear", PRIORITY["failed_bo"] - 1,
                                  "Gapped up after a run, then a close back under the gap on %s filled it within %d "
                                  "sessions." % (_md(S, fk_, ctx), fk_ - k_)))
    if r.get("twt") is not None:
        k0_, k1_, top_, low_ = r["twt"]
        words.append(K.mark(AREA, "line", "bull", "3 weeks tight", anchors=("twt", S.t(k0_)),
                            priority=PRIORITY["failed_bo"] - 2, status="active",
                            hover_title="3 weeks tight", hover_text=(
                                "Three weekly closes within %.1f%% after a 20%%+ advance; a move over %s ends the rest."
                                % (100 * TWT_SPREAD, C.px(top_)))[:K.HOVER_TEXT_MAX],
                            pts=[(S.t(k0_), top_), (S.t(k1_), top_)], d0=S.t(k0_), d1=S.t(k1_),
                            detail={"top": C.rp(top_), "low": C.rp(low_), "kind": "3wt"}))
    ev = [_event_mark(S, ctx, e) for e in r["events"]]
    marks += [m for m in ev if m["priority"] == PRIORITY["event_recent"]]
    for i, p in enumerate(r["hist"]):
        mh = _shape_mark(S, ctx, p, False, i)
        (late if cur is not None and same_span(cur, p) else marks).append(mh)
    marks += sorted([m for m in ev if m["priority"] != PRIORITY["event_recent"]], key=lambda m: -m["priority"])
    seen, out = set(), []
    for m in marks:
        if m["id"] in seen:
            continue
        seen.add(m["id"])
        out.append(m)
    # r17 rotation re-check: the default level shows WORD_ROOM pattern units (the shape and its pivot are one); the
    # round's word marks (Failed breakout, Slingshot, Exhaustion gap, 3 weeks tight) take only free room, else level 4
    # (they pushed a 4th unit to the default level on 2 of 100 charts: the sens ladder is 3 there)
    units = sum(1 for m in out if m["type"] != "pivot")
    for m in sorted(words, key=lambda m: -m["priority"]):
        if m["id"] in seen:
            continue
        seen.add(m["id"])
        if WORD_ROOM is None or units < WORD_ROOM:
            out.append(m)
            units += 1
        else:
            late_words.append(m)
    extra = [dict(m, priority=min(m["priority"], SENS_PRIORITY), sens=4) for m in late_words]
    for m in late:
        if m["id"] not in seen:
            seen.add(m["id"])
            extra.append(dict(m, priority=min(m["priority"], SENS_PRIORITY), sens=4))
    for i, (p, lvl) in enumerate(r.get("hist_extra") or []):
        try:
            m = _shape_mark(S, ctx, p, False, len(r["hist"]) + i)
        except Exception:  # noqa: BLE001  an extra is optional
            continue
        if m["id"] in seen:
            continue
        seen.add(m["id"])
        m["priority"] = max(10, min(m["priority"], SENS_PRIORITY) - 4 * i)
        m["sens"] = lvl
        extra.append(m)
    for p in r.get("weak") or []:
        # r19 B4: an H&S without the 25% move into it: level 5 only, said in the hover (never the default read)
        if gap_inside(S, p.k0, p.k1) is not None:
            continue
        try:
            today_state(S, p)
            name_guard(p)
            m = _shape_mark(S, ctx, p, True)
        except Exception:  # noqa: BLE001  an extra is optional
            continue
        if m["id"] in seen:
            continue
        seen.add(m["id"])
        h = dict(m.get("hover") or {})
        _t = (h.get("text", "") + " No 25% move into it: a weaker read.").strip()
        h["text"] = _t if len(_t) <= K.HOVER_TEXT_MAX else "No 25% move into it: a weaker read. " + h.get("text", "")[:100]
        h["text"] = h["text"][:K.HOVER_TEXT_MAX]
        m["hover"] = h
        m["priority"] = max(10, SENS_PRIORITY - 8)
        m["sens"] = 5
        extra.append(m)
    if L5_ON:
        extra += _level5(S, ctx, r, seen)
    try:                                        # r19 B7: the named concepts (their own sens levels)
        from . import concepts as CX
        for m in CX.find(S, ctx):
            if m["id"] not in seen:
                seen.add(m["id"])
                extra.append(m)
    except Exception:  # noqa: BLE001  a concept is optional; the read still ships
        pass
    if r.get("down_far") is not None:
        # r16 N2: a bull pattern forming far under its pivot in a downtrend ships at level 4 only
        for m in (_shape_mark(S, ctx, r["down_far"], True), _pivot_mark(S, ctx, r["down_far"], None)):
            if m["id"] in seen:
                continue
            seen.add(m["id"])
            m["priority"] = SENS_PRIORITY
            m["sens"] = 4
            extra.append(m)
    card = None
    if r["prior"] is not None and r["prior"].bk is not None:
        q = r["prior"]
        card = {"prior_base": "Prior base: %s, broke out %s." % (label(q)[:1].lower() + label(q)[1:],
                                                                 _md(S, q.bk, ctx))}
    # a session whose opening gap is implausible for the stock is never drawn as a catalyst; say so (NVDA 11/23/2026)
    sus = [j for j in sorted(_suspects(S)) if j >= ctx.w0]
    if sus:
        j = sus[-1]
        av = C.avg_volume(S, j)
        card = dict(card or {}, data_check="%s opened %+.0f%% on %.1fx volume, far outside its normal range: check the "
                    "data (a split or a bad print) before reading it as an event." % (
                        _md(S, j, ctx), 100 * (S.o[j] / S.c[j - 1] - 1), (S.v[j] / av) if av else 0.0))
    return {"marks": out, "note": r["note"], "card": card, "now": None, "extra": extra}
