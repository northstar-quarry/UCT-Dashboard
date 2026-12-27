"""Chart IQ v7, area `gap`: Deepvue "DV - Drendel Gaps", drawn the way the owner's Deepvue draws them.

Spec: lab/chart_iq_rebuild/v7/specs/gap.md (source rules: lab/chart_iq_rebuild/specs/gap_v7_deepvue.md).

  1. DETECT  a DRENDEL gap: bar k's whole range clears bar k-1's CLOSE (not its high/low). Gap up: low[k] > close[k-1],
             zone close[k-1]..low[k]. Gap down: high[k] < close[k-1], zone high[k]..close[k-1]. No minimum size (a sliver
             is drawn as a thin line). Measured on the owner's Deepvue 12/07 (v8 round 1): every zone edge sits on the
             prior CLOSE (SKE 3/3 box tops at the 3/2 close 37.64, not its low 36.49; SKE 11/23 23.83-25.01 and NVDA
             11/23 overlap the prior bar's range yet Deepvue draws them). The old true-gap rule missed 6 of 10 SKE zones.
  2. TRACK   from bar k+1 to the as-of bar:
               - a WICK that touches the zone TAGS it (gray -> green for a gap up / red for a gap down);
               - a CLOSE inside the zone TRIMS it to the still-open part (gap up: top = that close; gap down: bottom);
               - a CLOSE at or through the far edge FILLS it: the zone is removed (wicks never fill).
  3. KEEP    unfilled gaps whose gap bar is within the last 252 sessions (Deepvue Lookback Days), the newest 50 (Gap
             Limit: the oldest drop first). Every zone runs from the gap bar to the right edge (d1 null).
  4. NAME    the gap session itself, when it is an event: PEG (earnings gap up, big volume, strong close), ER Gapper
             (any other earnings gap), HVE (a non-earnings gap on the highest volume in the bars we have). Never "EP".
             PEG / ER Gapper are printed ONLY on CONFIRMED report dates (ctx.opts["earnings"], routed from the
             platform's earnings history). Without them the engine still INFERS a likely report session from the bars
             (a big-volume opening gap that repeats on the report calendar), but an inferred session never prints a
             word: it reads "Possibly an earnings reaction (date not confirmed)" in the hover only (fix round 12/07:
             the inference named NVDA 11/23 and HOOD's S&P-inclusion gap as earnings; a wrong word costs more than
             a missing one). HVE needs no calendar and always prints.
  5. MARK    one `band` per zone, `detail.state` = untagged | support | resistance | today_up | today_down for the
             renderer's colour. No text on the zones: plain gaps carry detail.show_label False (hover only); event gaps
             carry detail.tag_text ("PEG", "ER Gapper", "HVE") for a small tag at the gap BAR on the side AWAY from
             the zone (detail.tag_at = "high" for a gap up, "low" for a gap down), never inside it. Drawing hints:
             detail.x0_d = the bar BEFORE the gap (Deepvue starts the box there so a fresh gap reads as a gap),
             detail.sliver = a hairline-thin zone (draw one quiet 1px line, not two borders).
  6. RANK    (v8) detail.sig (0..1) = how big the gap WAS (orig height in ATR, volume multiple, opening jump).
             detail.team_score (0..1) = how likely the team draws it NOW: the same size terms on the zone that is
             still OPEN (a trimmed-down sliver no longer counts as big), scaled by PROXIMITY of the close to the
             original zone (near = 1 inside it, 0 at 4 ATR away), plus a little recency:
             (size x (0.2 + 0.8 near) + 0.3 near + 0.1 recency) / 1.4. A big gap far from price keeps only a fifth
             of its size credit, so it never outranks the gap price is testing. detail.key = the team view: at most
             3 zones with team_score >= 0.30/1.4, never a sliver. Fix round 12/07 (judge: key picked big OLD gaps far
             from price, KRE 2023 at 41 while price was 53, MRVL 75-93 at 134, and a 0.34-pt POWL sliver): on the 28
             charts with a trader gap, key holds the trader's gap on 12/14 train and 13/18 test (was 12/14, 8/18) at
             ~1.7 zones per chart (one box per move: a same-direction key zone within 0.5 ATR of a better one is
             dropped), and a key zone more than 3 ATR from the close fell from ~0.45 to ~0.07 per chart.
             detail.team = the team-view drawing: the ORIGINAL zone lo/hi (traders draw the whole gap: NBIS 9/09
             66-83, not the trimmed 64-75), open_lo/open_hi (the still-open part, to draw solid with the trimmed rest
             faded) and a state coloured by DIRECTION even when untagged (green up / red down; Deepvue's gray
             "untagged" made the most important gap, MP's 7/10 monster gap, read as inert).
             v9 (owner 12/08, decided): the ALL view draws only the KEY gaps, the Gaps view the full Deepvue set.
             detail.key is now the live unfilled zone(s) NEAREST the close: the gap (its ORIGINAL zone: the trader draws
             the whole gap, NBIS 9/09 66-83 with price back at 89 after testing it) within KEY_NEAR_ATR (1.5) daily
             ranges of the close (detail.dist_atr, 0 inside it), never a sliver, one box per move (the bigger of
             two touching same-direction zones), at most 3, nearest first (detail.key_why = "near"). The composer adds the gap the current setup sits on
             (key_why = "setup", compose C13). The judge's v9 defect 1: 10-25 historical boxes far from price on every
             chart, where a trader draws at most one live gap.
             The Deepvue view keeps lo/hi (trimmed) and detail.state. Filled gaps are NOT emitted: measured, keeping
             recently filled gaps as terminated boxes added 0 trader gaps (the ORCL 1/02 and HOOD 1/26 truth rows sit
             on sessions with no Drendel gap at that price; NVDA 5/28 ranks 4th) and only added boxes.

Pure: reads only S (bars up to the as-of bar) and ctx.
"""
from __future__ import annotations

import bisect
import datetime as _dt
from dataclasses import dataclass, field
from typing import Optional

from . import common as C
from . import contract as K

AREA = "gap"

# ---- Deepvue defaults (gap_v7_deepvue.md) ----------------------------------------------------------------------------
LOOKBACK = 252          # Lookback Days: a gap bar older than 252 sessions drops off
GAP_LIMIT = 50          # Gap Limit: at most 50 zones, oldest dropped first
CAP = GAP_LIMIT

# ---- drawing hints ---------------------------------------------------------------------------------------------------
THIN_PCT = 0.25         # a zone under 0.25% of the close ...
THIN_ATR = 0.10         # ... or under 0.1 of the daily range average is drawn as a thin line (detail.thin)
SLIVER_PCT = 0.35       # a SLIVER (drawn as a quiet hairline, never a bright box): under 0.35% of the close ...
SLIVER_ATR = 0.15       # ... or under 0.15 of the daily range average (PLUG 2.02-2.03, AAPL 351.72-352.11, XLE)
SIG_H_ATR, SIG_VM, SIG_OPEN_PCT = 2.0, 4.0, 10.0  # significance saturates at a 2-ATR zone, 5x volume, a 10% open
TEAM_FAR_SIZE = 0.2                 # team_score: a gap far from price keeps 20% of its size credit ...
TEAM_W_NEAR, TEAM_W_REC = 0.3, 0.1  # ... plus 0.3 x proximity and 0.1 x recency
TEAM_MAX = 1.0 + TEAM_W_NEAR + TEAM_W_REC          # normalises team_score to 0..1
TEAM_NEAR_ATR = 4.0                 # proximity reaches 0 when the close is 4 daily ranges from the original zone
KEY_SCORE, KEY_MAX = 0.30 / TEAM_MAX, 3            # (v8 rank floor, kept for the priority docs) / at most 3 key zones
KEY_NEAR_ATR = 1.5                  # v9 (owner 12/08): a key zone is a LIVE gap within 1.5 ATR of the close (its whole gap)
KEY_TOUCH_ATR = 0.50                # two same-direction key zones this close are one move: keep the nearer
RECENT_FILL = 5         # card: gaps filled by a close in the last 5 sessions
BIG_OPEN_PCT, BIG_VM = 5.0, 2.0     # every gap that opened >= 5% away on >= 2x volume states both in its hover

# ---- events (PEG / ER Gapper / HVE) ----------------------------------------------------------------------------------
VM_LOOK, VM_MIN = 50, 10            # volume multiple vs the prior 50 sessions (IPO fallback: >= 10 sessions)
ER_OPEN_PCT, ER_VM = 3.0, 2.0       # an earnings reaction: opened >= 3% away AND traded >= 2x volume
ER_MIN_ATR, ER_MIN_VM = 0.75, 1.5    # r16 N4: a CONFIRMED report session prints an ER word only on a real gap: it opened at
                                     # least max(3%, 0.75 prior ATR) away on 1.5x+ volume (a -0.4% open read "ER gap down")


def real_er_gap(S: C.Series, k: int) -> bool:
    """r16 N4: session k opened far enough away on enough volume to carry an earnings word."""
    if not (1 <= k < S.n) or S.c[k - 1] <= 0:
        return False
    move = abs(S.o[k] - S.c[k - 1])
    need = max(ER_OPEN_PCT / 100.0 * S.c[k - 1], ER_MIN_ATR * C.atr_prior(S, k))
    return move >= need and volume_mult(S, k) >= ER_MIN_VM
PEG_OPEN_PCT = 4.0                  # PEG: an earnings gap UP that opened >= 4% over the prior close ...
PEG_VM = 2.0                        # ... on >= 2x the 50-day average volume ...
PEG_CLOSE_POS = 0.5                 # ... and closed in the upper half of its range, at or above the prior close
HVE_MIN_HISTORY = 120               # HVE needs >= 120 prior sessions (a 3-week-old IPO's "highest ever" means little)
# earnings inference (no confirmed dates): a candidate session that repeats on the earnings calendar. Report dates
# repeat YEAR OVER YEAR within about a week (the strongest tell) and roughly every quarter (a looser one, Q4 runs late).
QUARTER_DAYS = 91.3                 # calendar days per fiscal quarter
YOY_QUARTERS, YOY_TOL = (-8, -4, 4, 8), 10          # the same report 1 and 2 years away, +-10 calendar days
QTR_QUARTERS, QTR_TOL = (-3, -2, -1, 1, 2, 3), 8    # the other quarters, +-8 days (+1 per extra quarter away)
RHYTHM_YOY_MIN, RHYTHM_MIN = 1, 4   # inferred = >= 1 year-over-year match AND >= 4 matches in all (measured on the 12:
                                    # keeps every CRWD/MSFT/ANF report, drops CRWD 9/18 and PLTR 2/20 news gaps;
                                    # +-10 not 8 finds AAPL 7/31 and NKE 4/1, +-12 swapped CRWD 12/3 for 11/23)
ONE_PER_DAYS = 25                   # one report per quarter: of two candidates within 25 days the bigger volume wins
ANCHOR_TOL = 8                      # with confirmed dates: the same calendar slot 1-4 years earlier, +-8 days
COVER_DAYS = 100                    # confirmed dates COVER [first - 100 d, last + 100 d]: inside it the calendar is
                                    # known, so nothing there is inferred (NVDA 11/23 sits 5 days after a report)
REVISION_DAYS = 20                  # two confirmed dates this close are one report rescheduled, not two
SPIKE_VM = 1.5                      # a reaction spike: >= 1.5x volume, the biggest volume of +-10 sessions ...
SPIKE_LOCAL = 10
SPIKE_MOVE_PCT = 2.0                # ... that opened >= 2% away or moved >= 1.4x its normal range
SPIKE_RANGE = 1.4
# data guard: a one-bar island out and back, both jumps > 15%, on below-average volume, is a bad print
SUSPECT_MOVE, SUSPECT_VM = 0.15, 1.0

# r17 S8: an INFERRED report session prints its word when the quarterly rhythm is proved by the bars: 2+ earlier
# reaction sessions (big volume, the local volume high, a real move), each about one quarter (63 +-4 sessions) before
# the next (structure library: PEG / ER Gapper gaps were found 78-81% of the time but named 23-31%: the stale calendar
# left most report gaps "inferred", never printed). The hover says the date is inferred.
RHYTHM_SESSIONS, RHYTHM_TOL, RHYTHM_EARLIER = 63, 4, 2    # r17 S8 gate: +-4 (6 named 2 more calendar-less gaps)

# r17 S9: the gap's TYPE as a word on the band (Edwards & Magee / the traders' vocabulary), true gaps only (the low
# clears the prior HIGH / the high under the prior LOW):
#   breakaway  a gap up out of a <= 25% 30-session range, opening over its high on 1.5x+ volume, held 3 sessions
#   runaway    a gap up mid-trend (+15-35% off the 20-session low, close > 10 EMA > 21 EMA, opening < 3 ATR over the
#              10 EMA), held 3 sessions
#   island     a gap that strands the bars since an opposite gap within 10 sessions (an island top / bottom)
# (an exhaustion gap fills within days, so it is a dated pattern marker: exhaustion_gaps below)
GT_RANGE, GT_RANGE_BARS, GT_VM, GT_HOLD = 0.25, 30, 1.5, 3
GT_RUN_BARS, GT_RUN = 20, (0.15, 0.35)
GT_EXT_ATR = 3.0
GT_EXH_RUN, GT_EXH_FILL, GT_EXH_RECENT = 0.30, 5, 20
GAP_TYPE_WORDS = ("Breakaway gap", "Runaway gap", "Island")
# r17 S9 gate (structures train, L3): breakaway 0 -> 53.8% (confusable false names 0 -> 14.4%), runaway 0 -> 28.9%
# (near-miss false names 0 -> 6.2%), island 2.4 -> 81.0% (near-miss 0 -> 16.1%, confusable 0 -> 9.5%). Measured and
# OFF until the owner rules on those false names; gap_type() stays (tested)
GAP_TYPES_ON = False

EVENT_WORD = {"peg": "PEG", "er": "ER Gapper", "hve": "HVE"}
ER_DOWN = "ER gap down"      # r15 H10: an earnings gap DOWN is never an "ER Gapper" (in this school a gapper gaps up)


def word_of(kind: Optional[str], up: bool) -> Optional[str]:
    """The printed word of an event gap: EVENT_WORD, with "ER gap down" for an earnings gap down. None for no event."""
    if not kind:
        return None
    return ER_DOWN if (kind == "er" and not up) else EVENT_WORD[kind]


@dataclass
class Gap:
    k: int                      # gap-bar index
    up: bool
    orig_lo: float              # the zone as it opened
    orig_hi: float
    lo: float                   # the still-open part (trimmed by closes)
    hi: float
    vm: float = 0.0             # gap-bar volume / prior 50-day average (0.0 = too little history)
    open_pct: float = 0.0       # gap-bar open vs the prior close, %
    tags: list = field(default_factory=list)        # bars whose wick touched the zone
    trims: list = field(default_factory=list)       # [(j, close)] closes that entered the zone
    filled_k: Optional[int] = None
    event: Optional[str] = None                     # peg | er | hve (printed); never set from an inferred date
    hve: bool = False                               # the gap bar is the highest volume in the bars we hold
    er_source: Optional[str] = None                 # confirmed | inferred
    er_guess: Optional[str] = None                  # peg | er: what an INFERRED earnings session would be (hover only)
    suspect: bool = False


# ---- 1+2: detect and track -------------------------------------------------------------------------------------------

def volume_mult(S: C.Series, k: int) -> float:
    if k >= VM_LOOK:
        return C.vol_mult(S, k, VM_LOOK, VM_MIN) or 0.0
    xs = [x for x in S.v[1:k] if x > 0]                 # IPO: skip the IPO day itself
    return S.v[k] / (sum(xs) / len(xs)) if len(xs) >= VM_MIN else 0.0


def _true_gap(S: C.Series, k: int, up: bool) -> bool:
    return 1 <= k < S.n and (S.l[k] > S.h[k - 1] if up else S.h[k] < S.l[k - 1])


def _island(S: C.Series, k: int, up: bool) -> bool:
    """r17 S9: gap k strands the bars since an opposite true gap within 10 sessions (island bottom for a gap up)."""
    if not _true_gap(S, k, up):
        return False
    for a in range(k - 1, max(1, k - 10), -1):
        if up and _true_gap(S, a, False) and max(S.h[a:k]) < min(S.l[k], S.l[a - 1]):
            return True
        if not up and _true_gap(S, a, True) and min(S.l[a:k]) > max(S.h[k], S.h[a - 1]):
            return True
    return False


def gap_type(S: C.Series, k: int, up: bool) -> Optional[str]:
    """r17 S9: Breakaway gap | Runaway gap | Island for the gap at session k, else None (see GT_* above)."""
    if k < GT_RANGE_BARS + 1 or not _true_gap(S, k, up):
        return None
    if _island(S, k, up):
        return "Island"
    if not up:
        return None
    after = S.l[k + 1:min(S.n, k + 1 + GT_HOLD)]
    held = len(after) > 0 and min(after) > S.h[k - 1]
    if not held:
        return None
    hi = max(S.h[k - GT_RANGE_BARS:k])
    lo = min(S.l[k - GT_RANGE_BARS:k])
    if S.o[k] > hi and 1 - lo / hi <= GT_RANGE and volume_mult(S, k) >= GT_VM:
        return "Breakaway gap"
    adv = S.c[k - 1] / min(S.l[k - GT_RUN_BARS:k]) - 1
    a = C.atr_prior(S, k) or 0.0
    if GT_RUN[0] <= adv < GT_RUN[1] and S.c[k - 1] > S.e10[k - 1] > S.e20[k - 1] and             (not a or (S.o[k] - S.e10[k - 1]) < GT_EXT_ATR * a):
        return "Runaway gap"
    return None


def exhaustion_gaps(S: C.Series) -> list:
    """r17 S9: exhaustion gaps of the last GT_EXH_RECENT sessions: a true gap up after +30% off the 20-session low (or
    opening 3+ ATR over the 10 EMA) that a close filled within GT_EXH_FILL sessions. -> [(k, fill_k)]."""
    out = []
    for k in range(max(GT_RUN_BARS + 1, S.n - GT_EXH_RECENT), S.n):
        if not _true_gap(S, k, True):
            continue
        adv = S.c[k - 1] / min(S.l[k - GT_RUN_BARS:k]) - 1
        a = C.atr_prior(S, k) or 0.0
        if not (adv >= GT_EXH_RUN or (a and S.o[k] - S.e10[k - 1] >= GT_EXT_ATR * a)):
            continue
        fk = next((j for j in range(k + 1, min(S.n, k + GT_EXH_FILL + 1)) if S.c[j] < S.h[k - 1]), None)
        if fk is not None:
            out.append((k, fk))
    return out


def detect(S: C.Series, start: int = 1) -> list:
    """Every Drendel gap (range clears the prior close) from bar `start` to the last bar, tracked to the last bar."""
    out = []
    for k in range(max(1, start), S.n):
        pc = S.c[k - 1]                                  # Drendel: the gap is measured from the prior CLOSE
        if S.l[k] > pc:
            g = Gap(k, True, pc, S.l[k], pc, S.l[k])
        elif S.h[k] < pc:
            g = Gap(k, False, S.h[k], pc, S.h[k], pc)
        else:
            continue
        g.vm = volume_mult(S, k)
        g.open_pct = 100.0 * (S.o[k] / S.c[k - 1] - 1) if S.c[k - 1] else 0.0
        out.append(track(S, g))
    return out


def track(S: C.Series, g: Gap, k_end: Optional[int] = None) -> Gap:
    """Deepvue: a wick tags, a close inside trims, a close at or through the far edge fills (removes)."""
    k_end = S.n - 1 if k_end is None else k_end
    for j in range(g.k + 1, k_end + 1):
        c = S.c[j]
        if g.up:
            if S.l[j] <= g.hi:
                g.tags.append(j)
            if c <= g.lo:
                g.filled_k = j
                break
            if c < g.hi:
                g.hi = c
                g.trims.append((j, c))
        else:
            if S.h[j] >= g.lo:
                g.tags.append(j)
            if c >= g.hi:
                g.filled_k = j
                break
            if c > g.lo:
                g.lo = c
                g.trims.append((j, c))
    return g


def suspects(S: C.Series, gaps: list) -> None:
    """A one-bar island (gap out, gap straight back) with both jumps > 15% on below-average volume is a bad print."""
    by_k = {g.k: g for g in gaps}
    for g in gaps:
        b = by_k.get(g.k + 1)
        if b is None or b.up == g.up:
            continue
        j = g.k
        move_in = abs(S.c[j - 1] and (S.o[j] / S.c[j - 1] - 1))
        move_out = abs(S.o[j + 1] / S.c[j] - 1) if S.c[j] else 0.0
        if move_in > SUSPECT_MOVE and move_out > SUSPECT_MOVE and g.vm < SUSPECT_VM and b.vm < SUSPECT_VM:
            g.suspect = b.suspect = True


# ---- 4: events --------------------------------------------------------------------------------------------------------

def _date(s: str) -> _dt.date:
    return _dt.date(int(s[:4]), int(s[5:7]), int(s[8:10]))


def _report_dates(earnings) -> list:
    """ctx.opts["earnings"] -> [(date 'YYYY-MM-DD', timing bmo|amc|None)], sorted. Accepts 'YYYY-MM-DD' strings and
    dicts with "date" or "report_date" (the platform's earnings-history rows) and an optional "timing" / "hour"."""
    out = []
    for e in earnings or ():
        if isinstance(e, dict):
            d = e.get("date") or e.get("report_date")
            timing = str(e.get("timing") or e.get("hour") or "").lower() or None
        else:
            d, timing = e, None
        if isinstance(d, str) and len(d) >= 10:
            out.append((d[:10], timing if timing in ("bmo", "amc") else None))
    return sorted(set(out))


def _reaction(S: C.Series, j: int) -> float:
    """How hard session j reacted: |open vs prior close| x volume multiple (picks the session of an untimed report)."""
    if not (1 <= j < S.n) or not S.c[j - 1]:
        return -1.0
    return abs(S.o[j] / S.c[j - 1] - 1) * max(volume_mult(S, j), 0.1)


def confirmed_sessions(S: C.Series, earnings) -> set:
    """Confirmed report dates -> the ONE session that carried each report's reaction. Before the open = that session;
    after the close = the next; timing unknown = whichever of the two reacted harder (open gap x volume). Two dates
    within 20 days are one report rescheduled (the calendar keeps the old date as prev_date): one session for both."""
    dates = [b["t"] for b in S.bars]
    reps = _report_dates(earnings)
    groups, last = [], None
    for d, timing in reps:
        o = _date(d).toordinal()
        if last is not None and o - last <= REVISION_DAYS:
            groups[-1].append((d, timing))
        else:
            groups.append([(d, timing)])
        last = o
    out = set()
    for grp in groups:
        win = set()
        for d, timing in grp:
            s = bisect.bisect_left(dates, d)
            on = s < len(dates) and dates[s] == d
            win.update([s] if (timing == "bmo" or not on) else [s + 1] if timing == "amc" else [s, s + 1])
        win = [j for j in win if 1 <= j < S.n]
        if win:
            out.add(max(win, key=lambda j: (_reaction(S, j), -j)))
    return out


def covered(earnings, ord_k: int) -> bool:
    """True when confirmed dates span calendar ordinal ord_k (first - 100 d .. last + 100 d): the calendar is known
    there, so a session that is not a confirmed reaction is NOT an earnings session, whatever the volume says."""
    if C.coin():
        return True                     # a coin reports nothing: no session of it is ever a guess at a report
    reps = _report_dates(earnings)
    if not reps:
        return False
    return _date(reps[0][0]).toordinal() - COVER_DAYS <= ord_k <= _date(reps[-1][0]).toordinal() + COVER_DAYS


def _spikes(S: C.Series, ords: list) -> list:
    """Sessions that look like an earnings reaction: big volume, the local volume high, a real move. Returns the
    calendar ordinals of those sessions (sorted)."""
    tr = C.true_range(S)
    out = []
    for j in range(1, S.n):
        lo, hi = max(0, j - SPIKE_LOCAL), min(S.n, j + SPIKE_LOCAL + 1)
        if S.v[j] < max(S.v[lo:hi]):
            continue
        if volume_mult(S, j) < SPIKE_VM:
            continue
        a = C.atr_prior(S, j)
        opened = abs(S.o[j] / S.c[j - 1] - 1) * 100 if S.c[j - 1] else 0.0
        if opened >= SPIKE_MOVE_PCT or (a and tr[j] >= SPIKE_RANGE * a):
            out.append(ords[j])
    return out


def _hits(spikes: list, d: int, quarters: tuple, tol0: int, step: int) -> int:
    hits = 0
    for q in quarters:
        c = d + q * QUARTER_DAYS
        tol = tol0 + step * (abs(q) - 1)
        i = bisect.bisect_left(spikes, c - tol)
        if i < len(spikes) and spikes[i] <= c + tol:
            hits += 1
    return hits


def rhythm(spikes: list, d: int) -> tuple:
    """(year-over-year matches, other-quarter matches) around calendar ordinal d."""
    return _hits(spikes, d, YOY_QUARTERS, YOY_TOL, 0), _hits(spikes, d, QTR_QUARTERS, QTR_TOL, 1)


def anchored(S: C.Series, conf: set, ords: list, k: int) -> bool:
    """With confirmed report sessions: bar k sits in the same calendar slot as one of them, 1-4 years earlier."""
    for j in conf:
        for yrs in (1, 2, 3, 4):
            if abs(ords[j] - 365.25 * yrs - ords[k]) <= ANCHOR_TOL:
                return True
    return False


def spike_sessions(S: C.Series) -> list:
    """r17 S8: the reaction sessions (same rule as _spikes) as session indices."""
    tr = C.true_range(S)
    out = []
    for j in range(1, S.n):
        lo, hi = max(0, j - SPIKE_LOCAL), min(S.n, j + SPIKE_LOCAL + 1)
        if S.v[j] < max(S.v[lo:hi]) or volume_mult(S, j) < SPIKE_VM:
            continue
        a = C.atr_prior(S, j)
        opened = abs(S.o[j] / S.c[j - 1] - 1) * 100 if S.c[j - 1] else 0.0
        if opened >= SPIKE_MOVE_PCT or (a and tr[j] >= SPIKE_RANGE * a):
            out.append(j)
    return out


def quarterly_rhythm(spikes: list, k: int) -> bool:
    """r17 S8: RHYTHM_EARLIER+ earlier reaction sessions in a quarterly chain before session k (each RHYTHM_SESSIONS
    +-RHYTHM_TOL sessions before the next)."""
    have, cur = 0, k
    while have < RHYTHM_EARLIER:
        prev = [j for j in spikes if abs(cur - j - RHYTHM_SESSIONS) <= RHYTHM_TOL]
        if not prev:
            return False
        cur = min(prev, key=lambda j: abs(cur - j - RHYTHM_SESSIONS))
        have += 1
    return True


def inferred_sessions(S: C.Series, ords: list) -> set:
    """Earnings reaction sessions inferred from the bars alone (no confirmed dates): a big-volume opening gap
    (>= 3% away, >= 2x volume) that sits on the report calendar (rhythm), the biggest volume of such sessions within
    25 days (a tariff week or a news cluster yields one session at most). Conservative by design."""
    spikes = _spikes(S, ords)
    cands = []
    for k in range(1, S.n):
        if not S.c[k - 1]:
            continue
        if abs(S.o[k] / S.c[k - 1] - 1) * 100 < ER_OPEN_PCT or volume_mult(S, k) < ER_VM:
            continue
        y, q = rhythm(spikes, ords[k])
        if y >= RHYTHM_YOY_MIN and y + q >= RHYTHM_MIN:
            cands.append(k)
    out = set()
    for k in cands:
        if all(S.v[k] >= S.v[j] for j in cands if j != k and abs(ords[j] - ords[k]) <= ONE_PER_DAYS):
            out.add(k)
    return out


def classify(S: C.Series, gaps: list, earnings=None) -> None:
    """Name the event gaps (PEG / ER Gapper / HVE). Only the gaps passed in are classified."""
    if not gaps:
        return
    conf = confirmed_sessions(S, earnings)
    ords = [_date(b["t"]).toordinal() for b in S.bars]
    inferred = None
    spikes = None
    # HVE = THE highest-volume session in the bars we hold up to the as-of bar (owner 12/07): one per chart, and a
    # later, bigger session takes the word away (CRWV 10/14 stops being HVE once a November session beats it).
    hve_k = max(range(S.n), key=lambda j: (S.v[j], -j)) if S.n else -1     # ties: the first to print it
    for g in gaps:
        k = g.k
        big = abs(g.open_pct) >= ER_OPEN_PCT and g.vm >= ER_VM
        g.hve = k == hve_k and k >= HVE_MIN_HISTORY and S.v[k] > 0 and g.vm >= ER_VM
        er = None
        if k in conf and real_er_gap(S, k):
            er = "confirmed"
        elif big and not covered(earnings, ords[k]):
            # outside the confirmed calendar (or with none routed): a likely report session, for the hover only
            if conf and anchored(S, conf, ords, k):
                er = "inferred"
            else:
                if inferred is None:
                    inferred = inferred_sessions(S, ords)
                if k in inferred:
                    er = "inferred"
        printed = er == "confirmed"
        if big and not covered(earnings, ords[k]) and real_er_gap(S, k):
            if spikes is None:
                spikes = spike_sessions(S)
            if quarterly_rhythm(spikes, k) and not g.hve:      # the HVE word stays on its day
                er, printed = "inferred", True          # r17 S8: the rhythm is proved: print the word, say inferred
        if er:
            g.er_source = er
            rng = S.h[k] - S.l[k]
            pos = (S.c[k] - S.l[k]) / rng if rng > 0 else 1.0
            strong = pos >= PEG_CLOSE_POS and S.c[k] >= S.c[k - 1]
            kind = "peg" if (g.up and g.open_pct >= PEG_OPEN_PCT and g.vm >= PEG_VM and strong) else "er"
            if printed:
                g.event = kind
            else:
                g.er_guess = kind            # never printed: a guessed report date is not a fact
        if g.event is None and g.hve:
            g.event = "hve"


# ---- 5: marks ---------------------------------------------------------------------------------------------------------

def state_of(g: Gap, k_last: int) -> str:
    if g.k == k_last:
        return "today_up" if g.up else "today_down"
    if g.tags:
        return "support" if g.up else "resistance"
    return "untagged"


def _since(S: C.Series) -> str:
    """'in 5 years of data' when the full read is loaded, else 'since Mar 2025' (the first bar we hold: an IPO or a
    short history). The HVE claim is only ever as long as the bars behind it (judge 12/07, defect 8)."""
    if S.n >= C.N_BARS:
        return "in %d years of data" % round(S.n / C.year_len())
    d = _date(S.t(0))
    return "since %s %d" % (("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov",
                             "Dec")[d.month - 1], d.year)


def _hover(S: C.Series, ctx: C.Ctx, g: Gap, state: str) -> tuple:
    """Title: '<PEG|ER Gapper|HVE|Gap up|Gap down> M/D · lo–hi'. Text, most useful first, whole sentences within 160."""
    d = S.t(g.k)
    when = C.md(d, ref=ctx.asof)
    gt = gap_type(S, g.k, g.up) if GAP_TYPES_ON else None
    word = word_of(g.event, g.up) or gt or "Gap %s" % ("up" if g.up else "down")
    title = ("%s %s · %s–%s" % (word, when, C.px(g.lo), C.px(g.hi)))[:K.HOVER_TITLE_MAX]
    bits = []
    if gt == "Island":
        bits.append("Island %s: it strands the sessions since the opposite gap." % ("bottom" if g.up else "top"))
    elif gt and g.event:
        bits.append("%s." % gt)
    facts = "opened %+.1f%% on %.1fx volume" % (g.open_pct, g.vm)
    big = abs(g.open_pct) >= BIG_OPEN_PCT and g.vm >= BIG_VM
    if g.event in ("peg", "er") and g.er_source == "inferred":
        bits.append("Earnings date inferred from its quarterly rhythm: %s." % facts)       # r17 S8
    elif g.event == "peg":
        bits.append("Power earnings gap: %s, strong close." % facts)
    elif g.event == "er":
        bits.append("Earnings gap %s: %s." % ("up" if g.up else "down", facts))
    elif g.event == "hve":
        bits.append("Highest volume %s: %s." % (_since(S), facts))
    elif g.er_source == "inferred":
        bits.append("Possibly an earnings reaction (date not confirmed): %s." % facts)
    elif big:
        bits.append("%s." % (facts[0].upper() + facts[1:]))
    if state in ("today_up", "today_down"):
        bits.append("Gapped today.")
    elif g.tags:
        n = len(g.tags)
        bits.append("Tagged %d time%s, last %s; held as %s." % (n, "" if n == 1 else "s", C.md(S.t(g.tags[-1]), ref=ctx.asof),
                                                            "support" if g.up else "resistance"))
    else:
        bits.append("Not tagged since.")
    bits.append("A close %s %s fills it." % ("under" if g.up else "over", C.px(g.lo if g.up else g.hi)))
    if g.trims:
        bits.append("Part filled by the %s close." % C.md(S.t(g.trims[-1][0]), ref=ctx.asof))
    if g.event in ("peg", "er") and g.hve:
        bits.append("Highest volume %s." % _since(S))
    text = ""
    for b in bits:                                   # keep whole sentences within the 160-char cap
        cand = (text + " " + b).strip()
        if len(cand) <= K.HOVER_TEXT_MAX:
            text = cand
    return title, text


def significance(g: Gap, ctx: C.Ctx) -> float:
    """0..1: how much a trader would care about this gap. The team marks the BIG gaps (v8 train, 13 drawn gaps: the
    median one opened 15% away on 4x volume and is 7% of price tall): height in daily ranges, the volume multiple and
    the opening jump, weighted .4/.3/.3. A 0.1-ATR sliver on average volume scores ~0."""
    h = max(0.0, g.orig_hi - g.orig_lo)
    h_atr = h / ctx.atr if ctx.atr else 0.0
    return (0.4 * min(1.0, h_atr / SIG_H_ATR) + 0.3 * min(1.0, max(0.0, g.vm - 1.0) / SIG_VM)
            + 0.3 * min(1.0, abs(g.open_pct) / SIG_OPEN_PCT))


def dist_atr(g: Gap, ctx: C.Ctx) -> float:
    """How far the close sits from the ORIGINAL zone, in daily ranges (0 inside it)."""
    if not ctx.atr:
        return 0.0
    if ctx.close > g.orig_hi:
        return (ctx.close - g.orig_hi) / ctx.atr
    if ctx.close < g.orig_lo:
        return (g.orig_lo - ctx.close) / ctx.atr
    return 0.0


def dist_open_atr(g: Gap, ctx: C.Ctx) -> float:
    """How far the close sits from the still-OPEN part of the zone (lo/hi, trimmed), in daily ranges (0 inside it)."""
    if not ctx.atr:
        return 0.0
    if ctx.close > g.hi:
        return (ctx.close - g.hi) / ctx.atr
    if ctx.close < g.lo:
        return (g.lo - ctx.close) / ctx.atr
    return 0.0


def team_score(g: Gap, ctx: C.Ctx) -> float:
    """0..1: how likely the team draws this gap TODAY. Size is scored on what is still OPEN (a gap trimmed to a sliver
    is a sliver), then the close's proximity to the zone (traders draw the gap price is testing, not an old gap 10 ATR
    away) and a little recency. Slivers score 0."""
    if sliver(g, ctx):
        return 0.0
    h_atr = max(0.0, g.hi - g.lo) / ctx.atr if ctx.atr else 0.0
    size = (0.4 * min(1.0, h_atr / SIG_H_ATR) + 0.3 * min(1.0, max(0.0, g.vm - 1.0) / SIG_VM)
            + 0.3 * min(1.0, abs(g.open_pct) / SIG_OPEN_PCT))
    near = max(0.0, 1 - dist_atr(g, ctx) / TEAM_NEAR_ATR)
    rec = max(0.0, 1 - (ctx.k - g.k) / float(LOOKBACK))
    return (size * (TEAM_FAR_SIZE + (1 - TEAM_FAR_SIZE) * near) + TEAM_W_NEAR * near + TEAM_W_REC * rec) / TEAM_MAX


def priority(g: Gap, ctx: C.Ctx) -> int:
    """20-100: the order a capped view (phone, global cap) keeps the zones in. Deepvue draws every zone, so this only
    matters when something must go: led by team_score (open-zone size, near price, recent), event gaps ahead, slivers
    last. Fix round 12/07: significance alone kept big old gaps far from price ahead of the gap price was testing."""
    p = 20 + 60 * team_score(g, ctx)
    if g.event:
        p += 15 if g.event == "peg" else 10
    if sliver(g, ctx) and not g.event:
        p -= 8                                   # a hairline yields first on a capped (phone) view
    return int(max(0, min(100, round(p))))


def sliver(g: Gap, ctx: C.Ctx) -> bool:
    """A zone too thin to matter as a box (under 0.35% of price or 0.15 of the daily range average): the renderer
    draws it as one quiet hairline so it never shouts louder than a real zone (judge 12/07, defects 3-4)."""
    h = g.hi - g.lo
    return h <= 0 or (ctx.close and 100 * h / ctx.close < SLIVER_PCT) or bool(ctx.atr and h < SLIVER_ATR * ctx.atr)


def to_mark(S: C.Series, ctx: C.Ctx, g: Gap) -> dict:
    d = S.t(g.k)
    state = state_of(g, ctx.k)
    gt = gap_type(S, g.k, g.up) if GAP_TYPES_ON else None     # r17 S9: the type word (off: see GAP_TYPES_ON)
    word = word_of(g.event, g.up) or gt or "Gap"
    title, text = _hover(S, ctx, g, state)
    h = g.hi - g.lo
    thin = h <= 0 or 100 * h / ctx.close < THIN_PCT or (ctx.atr and h < THIN_ATR * ctx.atr)
    detail = {
        "state": state, "dir": "up" if g.up else "down", "show_label": bool(g.event or gt),
        "tag_text": word_of(g.event, g.up) or gt, "event": word_of(g.event, g.up), "gap_type": gt,
        "event_kind": g.event, "er_source": g.er_source, "tagged": bool(g.tags),
        "hve": g.hve, "thin": bool(thin), "dotted": state in ("today_up", "today_down"),
        "orig_lo": C.rp(g.orig_lo), "orig_hi": C.rp(g.orig_hi), "trimmed": bool(g.trims),
        "tags": len(g.tags), "vm": round(g.vm, 2), "open_pct": round(g.open_pct, 2), "behind": True,
        # drawing hints (renderer / app overlay)
        "tag_at": "high" if g.up else "low",          # the event word goes beyond the gap bar, AWAY from the zone
        "x0_d": S.t(g.k - 1),                          # the box starts at the bar BEFORE the gap (Deepvue)
        "sliver": bool(sliver(g, ctx)),                # one quiet 1px line, never two borders or full colour
        "er_guess": word_of(g.er_guess, g.up),   # inferred only: hover, never printed
        "sig": round(significance(g, ctx), 2),         # 0..1, how big a gap this WAS (orig height, volume, opening jump)
        "team_score": round(team_score(g, ctx), 3),    # 0..1, how likely the team draws it today (open size, near, recent)
        "dist_atr": round(dist_atr(g, ctx), 2),        # close to the original zone, in daily ranges (0 inside)
        "dist_open_atr": round(dist_open_atr(g, ctx), 2),   # close to the still-open part (the key rule's tie-break)
        "key": False,                                  # set in find() (near) or compose C13 (setup): the ALL view's gaps
        "key_why": None,                               # "near" | "setup"
        # team-view drawing (used only for key zones): the WHOLE original gap, coloured by direction even untagged
        # (open_lo/open_hi = the part still open: draw it solid and the trimmed rest faded)
        "team": {"lo": C.rp(g.orig_lo), "hi": C.rp(g.orig_hi), "open_lo": C.rp(g.lo), "open_hi": C.rp(g.hi),
                 "state": state if state.startswith("today") else ("support" if g.up else "resistance")},
    }
    kw = dict(anchors=(d,), lo=g.lo, hi=g.hi, d0=d, d1=None, priority=priority(g, ctx),
              status="partial" if g.trims else "active", hover_title=title, hover_text=text, detail=detail)
    if g.tags:
        kw["d_fill"] = S.t(g.tags[-1])
    return K.mark(AREA, "band", "support" if g.up else "resistance", C.gap_label(word, d), **kw)


def analyze(S: C.Series, ctx: C.Ctx) -> tuple:
    """(kept gaps newest first, all detected gaps in the lookback)."""
    start = max(1, ctx.k - LOOKBACK + 1)
    gaps = detect(S, start)
    suspects(S, gaps)
    live = [g for g in gaps if g.filled_k is None and not g.suspect]
    live.sort(key=lambda g: -g.k)
    live = live[:GAP_LIMIT]
    classify(S, live + [g for g in gaps if g.filled_k is not None and ctx.k - g.filled_k < RECENT_FILL],
             (ctx.opts or {}).get("earnings"))
    return live, gaps


def recent_fills(S: C.Series, ctx: C.Ctx, gaps: list) -> list:
    out = []
    for g in sorted(gaps, key=lambda g: -(g.filled_k or 0)):
        if g.filled_k is None or g.suspect or ctx.k - g.filled_k >= RECENT_FILL:
            continue
        name = word_of(g.event, g.up) or "Gap %s" % ("up" if g.up else "down")
        out.append("%s %s filled by the %s close." % (name, C.md(S.t(g.k), ref=ctx.asof), C.md(S.t(g.filled_k))))
    return out[:3]


def events(S: C.Series, ctx: C.Ctx, k_from: Optional[int] = None) -> list:
    """THE authority on which sessions are PEG / ER Gapper / HVE (judge 12/07, defect 6): every Drendel-gap session from
    k_from (default: the gap lookback) to the as-of bar, drawn or already filled, that prints a word.
    [{k, d, word, dir, drawn, id, source: confirmed|hve}]. Other areas (pattern catalysts, candle volume marks, the
    read line) call this instead of re-deciding, so one bar is never named twice by two different rules. Pure."""
    start = max(1, ctx.k - LOOKBACK + 1) if k_from is None else max(1, k_from)
    gaps = detect(S, start)
    suspects(S, gaps)
    gaps = [g for g in gaps if not g.suspect]
    classify(S, gaps, (ctx.opts or {}).get("earnings"))
    return [{"k": g.k, "d": S.t(g.k), "word": word_of(g.event, g.up), "dir": "up" if g.up else "down",
             "drawn": g.filled_k is None, "id": C.mark_id(AREA, S.t(g.k)),
             "source": "hve" if g.event == "hve" else g.er_source} for g in gaps if g.event]


def mark_keys(marks: list, atr: float) -> list:
    """v9 key rule (owner 12/08): the live gaps nearest the close, the whole (original) zone within KEY_NEAR_ATR daily
    ranges of it, never a sliver, at most KEY_MAX, nearest first. One box per move: same-direction zones within 0.5 ATR
    of each other are one gap drawn twice, and the BIGGER one (team_score: open size, volume, jump) stands for the move
    (KRE 8/02 54.04-55.67 over the 8/05 53.08-53.83 sliver of the same drop; NBIS 9/09 over 8/07). Sets detail.key /
    detail.key_why in place; returns the key marks, nearest first. Pure over the marks' detail."""
    near = [m for m in marks if not m["detail"]["sliver"] and m["detail"]["dist_atr"] <= KEY_NEAR_ATR]
    movers = []
    for m in sorted(near, key=lambda m: (-m["detail"]["team_score"], m["detail"]["dist_atr"])):
        d = m["detail"]
        if any(k["detail"]["dir"] == d["dir"] and max(k["lo"], m["lo"]) - min(k["hi"], m["hi"]) <= KEY_TOUCH_ATR * atr
               for k in movers):
            continue
        movers.append(m)
    keys = sorted(movers, key=lambda m: (m["detail"]["dist_atr"], m["detail"]["dist_open_atr"],
                                         -m["detail"]["team_score"]))[:KEY_MAX]
    for m in keys:
        m["detail"]["key"], m["detail"]["key_why"] = True, "near"
    return keys


def find(S: C.Series, ctx: C.Ctx, prev=None) -> dict:
    if S.n < C.FLOORS[AREA]:
        return {"marks": [], "note": None, "card": None, "now": None}
    live, gaps = analyze(S, ctx)
    marks = [to_mark(S, ctx, g) for g in live]
    marks.sort(key=lambda m: -m["priority"])
    mark_keys(marks, ctx.atr)
    fills = recent_fills(S, ctx, gaps)
    events = [{"d": S.t(g.k), "word": word_of(g.event, g.up), "dir": "up" if g.up else "down",
               "id": C.mark_id(AREA, S.t(g.k)), "source": "hve" if g.event == "hve" else g.er_source}
              for g in live if g.event]
    card = {}
    if fills:
        card["gap_fills"] = fills
    if events:
        card["gap_events"] = events
    return {"marks": marks, "note": None, "card": card or None, "now": None}
