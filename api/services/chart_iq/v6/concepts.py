"""Chart IQ v6 concepts (r19 B7, owner 12/09 grade 6.1: "doesn't include a lot of really important concepts").

The setups the six traders name most that no area drew (ledger CALL counts in brackets), each from their own definitions:

  MA pullback  [980]  an uptrend's pullback that tags the 8/10/21 EMA or the 50-day and closes back over it, after price
                      was 1.5+ ATR over that average in the 10 sessions before ("21 EMA test", "10-day tap", "50 SMA bounce")
  Launch pad   [655]  price sitting on the 8, 21 and 50 (better with the 200), the averages bunched within LP_SPREAD ATR
                      and turning up, a tight range (Manrav 6/2, 8/9); the mirror under falling averages is a bear pad
  MA reclaim   [348]  the first close over the 50-day (200-day) after RC_UNDER+ closes under it, on volume ("remount")
  Higher low   [106]  day 1 / day 2 after a higher swing low in an uptrend (TSDR: "buy only day 1 or 2 of a higher low")
  Go signal    [46]   a weak open that sweeps the prior low or an average, buyers form a lower wick, a green close (TSDR's
                      daily read of it: the 30-minute version is intraday)
  Volume dry-up       3+ of the last 5 sessions under VDU_X of the 50-day volume on a tight range, inside a base or pullback
  Stage 1 base [92]   a 6-month+ range after a Stage 4 decline, the 200-day flattening, price working over it

IBD / Market School (owner 12/09: "I like the powertrend and most IBD/Market School concepts"):
  Power trend         Webster: the low over the 21 EMA 10 sessions, the 21 EMA over the 50-day 5 sessions, the 50-day
                      rising, an up close -> starts; the 21 EMA closing under the 50-day ends it
  Shakeout +3         a base undercuts an earlier low, then closes at the shakeout low + SO3_PCT (3 points on a ~$43 stock)
  DR buyback          a downside reversal day (a new high, then a close in the lower part, down), bought back over its high
                      within DR_BACK sessions
  Stalling            near the high, up under 0.5% on higher, above-average volume, closing in the lower half (level 4+)

Every concept is a dated marker (or a band for the launch pad) in the pattern area with `sens`: 3 when it fired in the last
LIVE sessions, 4 within RECENT, 5 anywhere else in the window. CONCEPTS_ON / per-concept OFF switches below. Facts only.
"""
from __future__ import annotations

from typing import Optional

from . import common as C
from . import contract as K

AREA = "concepts"                 # r19 B7: its own switch, "Setups & signals"
CONCEPTS_ON = True
OFF: set = set()                  # concept names switched off (the owner narrows; the engine draws first)
LIVE, RECENT = 3, 20
PRIORITY = 30                     # under every drawn shape, setup and pivot
MAX_PER_CONCEPT = 3               # the newest N of each concept in the window

PB_AWAY, PB_TOUCH = 1.5, 0.35     # pullback: 1.5+ ATR over the average in the prior 10 sessions; low within 0.35 ATR
LP_SPREAD, LP_RANGE, LP_BARS = 1.0, 1.6, 5   # launch pad: 8/21/50 within 1 ATR, 5-day range under 1.6 ATR
RC_UNDER, RC_VOL = 10, 1.2        # reclaim: 10+ closes under, volume 1.2x the 50-day
HL_LOOK = 40
GO_WICK = 0.45                    # go signal: lower wick 45%+ of the range
VDU_X, VDU_N, VDU_RANGE = 0.6, 3, 1.0
S1_LEN, S1_DECLINE = 120, 0.35
PT_LOW_DAYS, PT_CROSS_DAYS = 10, 5
SO3_PCT, SO3_WITHIN, SO3_LOOK = 0.07, 15, 40
SO3_UNDER, SO3_BOX = 0.05, 0.35       # a shallow undercut of a base's low (the range within 35%)
DR_BACK = 3

# the name each concept's own on/off switch carries in the panel (detail.kind_label; the client lists the kinds a chart has)
KIND_LABELS = {"ma_pullback": "MA pullback", "launch_pad": "Launch pad", "reclaim": "MA reclaim",
               "higher_low": "Higher low d1/d2", "go_signal": "Go signal", "dry_up": "Volume dry-up",
               "stage1": "Stage 1 base", "power_trend": "Power trend", "shakeout3": "Shakeout +3",
               "dr_buyback": "DR buyback", "stalling": "Stalling"}


def _e(S, n):
    if not hasattr(S, "_ce"):
        S._ce = {}
    if n not in S._ce:
        S._ce[n] = C.ema(S.c, n)
    return S._ce[n]


def _level(k_end: int, j: int) -> int:
    age = k_end - j
    return 3 if age < LIVE else 4 if age <= RECENT else 5


def _rising(x, j, n=5):
    return j >= n and x[j] is not None and x[j - n] is not None and x[j] >= x[j - n]


def ma_pullback(S, j):
    """-> the average's name when bar j is an uptrend pullback that tagged it and closed back over it."""
    a = S.atr[j]
    if not a or j < 60 or S.s50[j] is None or not _rising(S.s50, j, 10) or S.c[j] < S.s50[j]:
        return None
    for name, ma in (("8 EMA", _e(S, 8)), ("21 EMA", _e(S, 21)), ("50-day", S.s50)):
        m = ma[j]
        if m is None:
            continue
        if not (S.l[j] <= m + PB_TOUCH * a and S.c[j] >= m and S.l[j] >= m - PB_TOUCH * a * 2):
            continue
        if max(S.c[j - 10:j]) - max(ma[j - 10:j] or [m]) < PB_AWAY * a:
            continue
        if S.l[j - 1] <= ma[j - 1] + PB_TOUCH * a:
            continue                                  # the first tag of the run, not the third day sitting on it
        return name
    return None


def launch_pad(S, j):
    """-> 'bull' | 'bear' when the 8/21/50 are bunched under (over) a tight price that sits on them."""
    a = S.atr[j]
    if not a or j < 60 or S.s50[j] is None:
        return None
    e8, e21, s50 = _e(S, 8)[j], _e(S, 21)[j], S.s50[j]
    if max(e8, e21, s50) - min(e8, e21, s50) > LP_SPREAD * a:
        return None
    hi, lo = max(S.h[j - LP_BARS + 1:j + 1]), min(S.l[j - LP_BARS + 1:j + 1])
    if hi - lo > LP_RANGE * a:
        return None
    if S.c[j] >= max(e8, e21) and _rising(_e(S, 8), j, 3) and S.c[j] >= s50:
        return "bull"
    if S.c[j] <= min(e8, e21) and not _rising(_e(S, 8), j, 3) and S.c[j] <= s50:
        return "bear"
    return None


def reclaim(S, j):
    for name, ma in (("50-day", S.s50), ("200-day", S.s200)):
        if j < RC_UNDER + 1 or ma[j] is None or ma[j - 1] is None:
            continue
        if S.c[j] > ma[j] and all(ma[i] is not None and S.c[i] < ma[i] for i in range(j - RC_UNDER, j)):
            vm = C.vol_mult(S, j)
            if vm is not None and vm >= RC_VOL:
                return name
    return None


def higher_low(S, j, sw_lows):
    """-> 1 | 2 when bar j is day 1 / day 2 after a higher low (in an up or sideways tape): the lowest low of the last 6
    sessions was 1-2 sessions ago, over the previous confirmed swing low (within HL_LOOK)."""
    if j < 10:
        return None
    x = min(range(j - 5, j + 1), key=lambda i: (S.l[i], -i))
    if not 1 <= j - x <= 2:
        return None
    prev = [y for y in sw_lows if y < x - 3 and x - y <= HL_LOOK]
    if not prev or S.l[x] <= S.l[prev[-1]] or C.regime(S, j)["downtrend"]:
        return None
    if S.c[j] <= S.h[x]:
        return None                                   # day 1/2 means it is moving: over the low day's high
    return j - x


def go_signal(S, j):
    a = S.atr[j]
    if not a or j < 30:
        return False
    rng = S.h[j] - S.l[j]
    if rng <= 0:
        return False
    swept = S.l[j] < S.l[j - 1] or S.l[j] <= _e(S, 21)[j] <= S.c[j] or S.l[j] <= S.e10[j] <= S.c[j]
    wick = (min(S.o[j], S.c[j]) - S.l[j]) / rng
    return bool(swept and S.o[j] <= S.c[j - 1] and S.c[j] > S.o[j] and S.c[j] > S.c[j - 1] and wick >= GO_WICK
                and not C.regime(S, j)["downtrend"])


def dry_up(S, j):
    if j < 60 or not S.atr[j]:
        return False
    n = 0
    for i in range(j - 4, j + 1):
        vm = C.vol_mult(S, i)
        if vm is not None and vm < VDU_X and S.h[i] - S.l[i] <= VDU_RANGE * S.atr[i]:
            n += 1
    vm = C.vol_mult(S, j)
    return n >= VDU_N and vm is not None and vm < VDU_X


def stage1(S, j):
    """A long range after a big decline, the 200-day flattening, price over it."""
    if j < S1_LEN + 120 or S.s200[j] is None or S.s200[j - 20] is None:
        return False
    a = j - S1_LEN
    top_before = max(S.h[max(0, a - 250):a])
    lo = min(S.l[a:j + 1])
    hi = max(S.h[a:j + 1])
    if 1 - lo / top_before < S1_DECLINE or hi / lo - 1 > 0.6:
        return False
    flat = abs(S.s200[j] / S.s200[j - 20] - 1) <= 0.02
    return bool(flat and S.c[j] > S.s200[j] and S.c[j] >= hi * 0.9)


def power_trend(S):
    """-> [(start, end_or_None)] Webster power trends over the series."""
    e21, s50 = _e(S, 21), S.s50
    out, on = [], None
    for j in range(PT_LOW_DAYS + 1, S.n):
        if s50[j] is None or s50[j - 1] is None:
            continue
        if on is None:
            if (all(S.l[i] > e21[i] for i in range(j - PT_LOW_DAYS + 1, j + 1))
                    and all(s50[i] is not None and e21[i] > s50[i] for i in range(j - PT_CROSS_DAYS + 1, j + 1))
                    and s50[j] > s50[j - 1] and S.c[j] > S.c[j - 1]):
                on = j
        elif e21[j] < s50[j]:
            out.append((on, j))
            on = None
    if on is not None:
        out.append((on, None))
    return out


def shakeout3(S, j):
    """-> the shakeout low when bar j is the first close at it + SO3_PCT, within SO3_WITHIN of an undercut."""
    if j < SO3_LOOK + 5:
        return None
    for u in range(j - 1, max(j - SO3_WITHIN, SO3_LOOK) - 1, -1):
        prior = min(S.l[u - SO3_LOOK:u - 3])
        box_hi = max(S.h[u - SO3_LOOK:u])
        if (S.l[u] < prior and S.l[u] >= prior * (1 - SO3_UNDER) and S.l[u] == min(S.l[u:j + 1])
                and box_hi / prior - 1 <= SO3_BOX and not C.regime(S, u)["downtrend"]):
            trig = S.l[u] * (1 + SO3_PCT)
            if S.c[j] >= trig and all(S.c[i] < trig for i in range(u, j)) and S.c[j] < prior * 1.15:
                return S.l[u]
            return None
    return None


def dr_buyback(S, j):
    for d in range(j - 1, max(j - DR_BACK, 2) - 1, -1):
        rng = S.h[d] - S.l[d]
        if (rng > 0 and S.h[d] >= max(S.h[d - 20:d]) and S.c[d] < S.c[d - 1]
                and (S.c[d] - S.l[d]) / rng < 0.4):
            if S.c[j] > S.h[d] and all(S.c[i] <= S.h[d] for i in range(d + 1, j)):
                return d
            return None
    return None


def stalling(S, j):
    rng = S.h[j] - S.l[j]
    if j < 60 or rng <= 0 or S.c[j] < 0.95 * max(S.h[j - 60:j]):
        return False
    vm = C.vol_mult(S, j)
    up = S.c[j] / S.c[j - 1] - 1
    return bool(0 <= up < 0.005 and S.v[j] > S.v[j - 1] and vm is not None and vm >= 1.0
                and (S.c[j] - S.l[j]) / rng < 0.5)


def _marker(S, ctx, j, label, role, text, lvl, kind):
    d0 = S.t(j)
    m = K.mark(AREA, "marker", role, label, anchors=("cx", kind, d0), priority=PRIORITY - (lvl - 3) * 5,
               status="active" if lvl == 3 else "confirmed",
               hover_title=("%s %s" % (label, C.md(d0, ctx.asof)))[:K.HOVER_TITLE_MAX],
               hover_text=text[:K.HOVER_TEXT_MAX], d0=d0, at="low" if role == "bull" else "high",
               detail={"kind": kind, "kind_label": KIND_LABELS.get(kind, kind), "concept": True})
    m["sens"] = lvl
    return m


def find(S, ctx, prev=None) -> dict:
    """-> {"marks": the level-3 marks (live), "extra": the level-4/5 marks with their `sens` hint}."""
    if not CONCEPTS_ON:
        return {"marks": [], "extra": []}
    k = S.n - 1
    w0 = ctx.w0
    out = {}
    sw_lows = sorted(x.k for x in C.fractal(S, 3, "L", k_end=k))

    def add(kind, j, label, role, text):
        if kind in OFF:
            return
        out.setdefault(kind, []).append(_marker(S, ctx, j, label, role, text, _level(k, j), kind))

    for j in range(max(w0, 60), k + 1):
        pb = ma_pullback(S, j)
        if pb:
            add("ma_pullback", j, "%s pullback" % pb, "bull",
                "Pulled back to the %s in an uptrend and closed over it (%s)." % (pb, C.px(S.c[j])))
        lp = launch_pad(S, j)
        if lp and not (j > w0 and launch_pad(S, j - 1) == lp):
            add("launch_pad", j, "Launch pad" if lp == "bull" else "Bear launch pad", lp,
                "Price sitting on the 8 / 21 EMAs and the 50-day, bunched within about a day's average range, "
                "in a tight %d-day range." % LP_BARS)
        rc = reclaim(S, j)
        if rc:
            add("reclaim", j, "%s reclaim" % rc, "bull",
                "First close over the %s after %d+ closes under it, on %.1fx volume."
                % (rc, RC_UNDER, C.vol_mult(S, j) or 0))
        hl = higher_low(S, j, sw_lows)
        if hl:
            add("higher_low", j, "Higher low d%d" % hl, "bull",
                "Day %d after a higher low; over the low day's high %s." % (hl, C.px(S.h[j - hl])))
        if go_signal(S, j):
            add("go_signal", j, "Go signal", "bull",
                "Opened weak and swept the prior low or an average, then closed green with a long lower wick.")
        if dry_up(S, j) and not (j > w0 and dry_up(S, j - 1)):
            add("dry_up", j, "Volume dry-up", "neutral",
                "%d+ of the last 5 sessions under %.0f%% of the 50-day volume on tight ranges." % (VDU_N, 100 * VDU_X))
        so = shakeout3(S, j)
        if so:
            add("shakeout3", j, "Shakeout +3", "bull",
                "Undercut the base's low to %s, then closed %.0f%% over it at %s." % (C.px(so), 100 * SO3_PCT, C.px(S.c[j])))
        dr = dr_buyback(S, j)
        if dr is not None:
            add("dr_buyback", j, "DR buyback", "bull",
                "Closed back over the %s downside reversal's high %s." % (C.md(S.t(dr), ctx.asof), C.px(S.h[dr])))
        if stalling(S, j):
            if "stalling" not in OFF:
                m = _marker(S, ctx, j, "Stalling", "bear",
                            "Near the high, up under 0.5% on higher volume and closing in the lower half.",
                            max(4, _level(k, j)), "stalling")
                out.setdefault("stalling", []).append(m)
    for a_, b_ in power_trend(S):
        if (b_ if b_ is not None else k) < w0:
            continue
        if "power_trend" in OFF:
            break
        if b_ is None:
            m = _marker(S, ctx, max(a_, w0), "Power trend", "bull",
                        "Power trend since %s: the low held over the 21 EMA 10 sessions, the 21 EMA over the rising "
                        "50-day. Ends when the 21 EMA closes under the 50-day." % C.md(S.t(a_), ctx.asof), 3, "power_trend")
        else:
            m = _marker(S, ctx, b_, "Power trend ends", "bear",
                        "The power trend from %s ended: the 21 EMA crossed under the 50-day." % C.md(S.t(a_), ctx.asof),
                        _level(k, b_) if _level(k, b_) > 3 else 3, "power_trend")
        out.setdefault("power_trend", []).append(m)
    if stage1(S, k):
        add("stage1", k, "Stage 1 base", "bull",
            "A %d-week range after a %.0f%%+ decline; the 200-day is flattening and price is over it."
            % (S1_LEN // 5, 100 * S1_DECLINE))
    marks, extra = [], []
    for kind, ms in out.items():
        for m in ms[-MAX_PER_CONCEPT:]:
            if m["sens"] <= 3:
                m.pop("sens")
                marks.append(m)
            else:
                extra.append(m)
    return {"marks": marks, "extra": extra}
