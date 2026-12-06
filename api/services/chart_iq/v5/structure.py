"""Bases: every base in view, at every scale, classified, sequenced and staged.

How a base is found (O'Neil/IBD conventions, team vocabulary where it differs):
  1. A LEFT-SIDE HIGH is a swing high (any zigzag scale) that ended a prior advance of >= 20% (15% for a flag) from the lowest
     low of the 120 sessions before it. Recent IPOs (little history) are exempt from the advance rule.
  2. The base runs from that high until the first CLOSE above its pivot (the breakout), or to the as-of bar (still forming).
     A drop of more than 50% from the left high is not a base.
  3. The shape is classified with continuous fit scores (a near miss lowers confidence instead of flipping the label):
       Flag at highs     5-24 sessions, <= 15% deep (team term; High tight flag when the advance was >= 90% in <= 40 sessions
                         and the flag is <= 25% deep)
       Flat base         >= 25 sessions, <= 15% deep
       Double bottom     two lows, the second UNDERCUTTING the first by up to 10% (the shakeout), a middle peak; pivot = the
                         middle peak
       Cup with handle   12-50% deep, >= 30 sessions, low in the middle 60%, right side back to within 15% of the left high,
                         then a handle of >= 5 sessions, <= 15% deep, in the upper half; pivot = the handle high
       Cup               the same without a handle; pivot = the left-side high
       VCP               successive pullbacks inside the base each shallower than the last, the last <= 10%
       Consolidation     anything else up to 35% deep and >= 15 sessions (deeper is a decline, not a base; only a cup may
                         reach 50%, the bear-market allowance, and is flagged wide and loose)
  4. Overlapping candidates: the better fit wins; a candidate wholly inside a kept one is dropped (it is a handle or a
     pullback inside the bigger base, not a separate base).
  5. Stage: the first base after a close below the 200-day (or the first in the data) is stage 1. Each later base whose left
     high is >= 20% above the prior base's pivot advances the stage; otherwise it is the same stage, next letter (2b).
     A base whose low undercuts the prior base's low resets to 1.
Lifecycle at the as-of bar: forming -> actionable (broke out, within 5% of the pivot) -> extended (past the buy zone) ->
failed (closed 8% under the pivot or under the base low after breaking out).
"""
from __future__ import annotations

from dataclasses import dataclass, field

from . import swings as SW

MIN_ADV_BASE = 0.20
MIN_ADV_FLAG = 0.15
MAX_DEPTH = 0.50
BUY_ZONE = 0.05
FAIL_CUT = 0.08
FLAT_TOP = 0.01           # a swing high within 1% of the pivot, 5+ sessions from the last test, is a test; 3+ make a flat top


@dataclass
class Base:
    k0: int                 # left-side high bar
    kend: int               # last bar of the base (the bar before the breakout, or the as-of bar)
    left_high: float
    low: float
    low_k: int
    pivot: float
    pivot_k: int
    type: str
    fit: float              # 0..1, how well the shape fits its type
    depth: float            # fraction
    length: int             # sessions
    advance: float          # prior advance into the left high (fraction)
    breakout_k: int | None = None
    breakout_vol: float | None = None     # breakout-day volume / 50-day average
    status: str = "forming"
    stage: str = ""
    faults: list = field(default_factory=list)
    vcp: list = field(default_factory=list)            # contraction depths (fractions), oldest first
    handle: tuple | None = None                        # (start_k, low) of the handle
    factors: dict = field(default_factory=dict)

    def label(self, S):
        """The answer-key shape (score.py)."""
        return {"start": S.t(self.k0), "end": S.t(self.kend), "pivot": {"d": S.t(self.pivot_k), "p": round(self.pivot, 4)},
                "type": self.type}


def _iou(a0, a1, b0, b1):
    inter = max(0, min(a1, b1) - max(a0, b0) + 1)
    return inter / ((a1 - a0 + 1) + (b1 - b0 + 1) - inter)


def _tri(x, lo, ideal_lo, ideal_hi, hi):
    """1 inside [ideal_lo, ideal_hi], falling linearly to 0 at lo / hi."""
    if x < lo or x > hi:
        return 0.0
    if x < ideal_lo:
        return (x - lo) / max(1e-9, ideal_lo - lo)
    if x > ideal_hi:
        return (hi - x) / max(1e-9, hi - ideal_hi)
    return 1.0


def _contractions(S, k0, k1, piv_small):
    """Pullback depths inside [k0, k1] from the small-scale zigzag (H then the next L), oldest first."""
    pts = [p for p in piv_small if k0 <= p.k <= k1]
    out = []
    for a, b in zip(pts, pts[1:]):
        if a.kind == "H" and b.kind == "L":
            out.append(1 - b.p / a.p)
    return out


def _double_bottom(S, k0, k1, piv_small, left_high):
    """A real W: the SECOND low is the base's lowest point and undercuts the first by up to 10%; the lows are >= 15 sessions
    apart; the middle peak recovers >= 40% of the decline (and stays under the left high); and price has already lifted off
    the second low (>= 30% of the way back to the middle peak), so the right side has begun."""
    seg_low = min(S.l[j] for j in range(k0, k1 + 1))
    lows = [p for p in piv_small if k0 < p.k <= k1 and p.kind == "L"]
    best = None
    for i, a in enumerate(lows):
        for b in lows[i + 1:]:
            if b.k - a.k < 15 or b.p > seg_low * 1.001:
                continue
            if not (a.p * 0.90 <= b.p < a.p):
                continue
            mid = max(range(a.k, b.k + 1), key=lambda j: S.h[j])
            m = S.h[mid]
            if m > left_high or (m - b.p) < 0.4 * (left_high - b.p):
                continue
            if max(S.h[j] for j in range(b.k, k1 + 1)) < b.p + 0.3 * (m - b.p):
                continue
            sc = _tri(1 - b.p / a.p, 0.0, 0.01, 0.05, 0.10) * _tri(m / b.p - 1, 0.05, 0.10, 0.30, 0.45)
            if best is None or sc > best[0]:
                best = (sc, a, b, mid, m)
    return best


def _classify(S, k0, k1, H0, adv, adv_k, piv_small):
    seg = range(k0, k1 + 1)
    low_k = min(seg, key=lambda j: S.l[j])
    low = S.l[low_k]
    length = k1 - k0 + 1
    depth = 1 - low / H0
    pos = (low_k - k0) / max(1, length - 1)
    res = {"low_k": low_k, "low": low, "depth": depth, "length": length}
    vcp = _contractions(S, k0, k1, piv_small)
    is_vcp = len(vcp) >= 2 and all(b < a * 0.85 for a, b in zip(vcp, vcp[1:])) and vcp[-1] <= 0.10
    res["vcp"] = vcp if is_vcp else []

    # Flag at highs / High tight flag
    if length < 25 and depth <= 0.25:
        if length < (5 if k1 == S.n - 1 else 8) or H0 < max(S.h[max(0, k0 - 60):k0 + 1]):
            return None
        htf = adv >= 0.90 and (k0 - adv_k) <= 40 and depth <= 0.25 and length >= 10
        if htf:
            return dict(res, type="High tight flag", pivot=H0, pivot_k=k0, fit=0.6 + 0.4 * _tri(depth, 0, 0.08, 0.20, 0.25))
        if depth <= 0.15:
            return dict(res, type="Flag at highs", pivot=H0, pivot_k=k0,
                        fit=_tri(depth, 0.0, 0.03, 0.10, 0.15) * _tri(length, 4, 8, 20, 25) * (0.5 + 0.5 * min(1, adv / 0.3)))
        return None
    if length < 15:
        return None

    # Double bottom
    db = _double_bottom(S, k0, k1, piv_small, H0)
    if db and length >= 30 and depth <= 0.40:
        sc, a, b, mid, m = db
        return dict(res, type="Double bottom", pivot=m, pivot_k=mid, fit=0.5 + 0.5 * sc * _tri(depth, 0.08, 0.15, 0.33, 0.40),
                    db=(a.k, b.k, mid))

    # Cup / cup with handle
    if 0.12 <= depth <= MAX_DEPTH and length >= 30 and 0.2 <= pos <= 0.8:
        rk = max(range(low_k, k1 + 1), key=lambda j: S.h[j])
        RH = S.h[rk]
        recov = (RH - low) / max(1e-9, H0 - low)
        if recov >= 0.85:
            shape = _tri(pos, 0.2, 0.35, 0.65, 0.8) * _tri(depth, 0.12, 0.15, 0.33, MAX_DEPTH)
            if k1 - rk >= 5:
                hk = min(range(rk + 1, k1 + 1), key=lambda j: S.l[j])
                hl = S.l[hk]
                hdepth = 1 - hl / RH
                upper = hl >= low + 0.5 * (H0 - low)
                if hdepth <= 0.15 and upper:
                    return dict(res, type="Cup with handle", pivot=RH, pivot_k=rk, handle=(rk, hl),
                                fit=0.5 + 0.5 * shape * _tri(hdepth, 0.0, 0.03, 0.12, 0.15))
            return dict(res, type="Cup", pivot=H0, pivot_k=k0, fit=0.4 + 0.5 * shape)

    if is_vcp and depth <= 0.35:
        lastH = max((p for p in piv_small if k0 <= p.k <= k1 and p.kind == "H"), key=lambda p: p.k, default=None)
        pk = lastH.k if lastH else k0
        return dict(res, type="VCP", pivot=S.h[pk] if lastH else H0, pivot_k=pk, fit=0.6 + 0.4 * _tri(vcp[-1], 0, 0.02, 0.08, 0.10))

    if depth <= 0.15 and length >= 25:
        return dict(res, type="Flat base", pivot=H0, pivot_k=k0, fit=_tri(depth, 0, 0.04, 0.12, 0.15) * _tri(length, 20, 25, 80, 160))

    if depth <= 0.35:
        return dict(res, type="Consolidation", pivot=H0, pivot_k=k0, fit=0.35 * _tri(depth, 0, 0.08, 0.25, 0.35))
    return None


def _candidates(S, piv):
    small = piv[min(piv)]
    seen = {}
    for m, ps in piv.items():
        for p in ps:
            if p.kind == "H":
                seen[p.k] = max(seen.get(p.k, 0), m)
    hk = max(range(max(0, S.n - 40), S.n), key=lambda j: S.h[j])      # the forming pullback's high, confirmed or not
    if hk < S.n - 1 and hk not in seen:
        seen[hk] = 0.0
    out = []
    ipo = S.n < 400
    for k0 in sorted(seen):
        H0 = S.h[k0]
        lo_k = min(range(max(0, k0 - 120), k0 + 1), key=lambda j: S.l[j])
        adv = H0 / S.l[lo_k] - 1
        young = ipo and k0 < 80
        lowest, end, aborted = H0, None, False
        for j in range(k0 + 1, S.n):
            if S.c[j] > H0:
                end = j
                break
            lowest = min(lowest, S.l[j])
            if lowest < H0 * (1 - MAX_DEPTH):
                aborted = True
                break
        if aborted:
            continue
        k1 = (end - 1) if end is not None else S.n - 1
        if k1 - k0 + 1 < 5:
            continue
        c = _classify(S, k0, k1, H0, adv, lo_k, small)
        if not c:
            continue
        if c["type"] in ("Flag at highs", "High tight flag") and adv < MIN_ADV_FLAG and not young:
            continue
        if c["type"] not in ("Flag at highs", "High tight flag") and adv < MIN_ADV_BASE and not young:
            if not (c["depth"] <= 0.15 and c["length"] >= 15):
                continue
            c = dict(c, type="Consolidation", fit=0.3, pivot=H0, pivot_k=k0)     # a tight range without a prior run-up
            c["no_prior_uptrend"] = True
        # A handle (or a lower pivot) breaks out before the left high is cleared: the base ends at that breakout.
        bk = None
        for j in range(c["pivot_k"] + 1, S.n):
            if S.c[j] > c["pivot"]:
                bk = j
                break
        if bk is not None and bk - 1 < k1:
            k1 = bk - 1
        b = Base(k0=k0, kend=k1, left_high=H0, low=c["low"], low_k=c["low_k"], pivot=c["pivot"], pivot_k=c["pivot_k"],
                 type=c["type"], fit=round(c["fit"], 3), depth=c["depth"], length=k1 - k0 + 1, advance=adv,
                 breakout_k=bk, vcp=c.get("vcp") or [], handle=c.get("handle"))
        ks = sorted({p.k for p in small if k0 <= p.k <= k1 and p.kind == "H" and abs(p.p / c["pivot"] - 1) <= FLAT_TOP} | {c["pivot_k"]})
        spaced = [x for i, x in enumerate(ks) if i == 0 or x - ks[i - 1] >= 5]
        b.factors["flat_top"] = len(spaced) if c["type"] in ("Flag at highs", "Flat base", "Consolidation", "VCP") else 0
        b.factors["young"] = young
        b.factors["no_prior_uptrend"] = bool(c.get("no_prior_uptrend"))
        b.factors["scale"] = seen[k0]
        out.append(b)
    return out


CUP_TYPES = ("Cup", "Cup with handle")


def _true_left_lip(cands):
    """One cup, many possible left lips: every swing high on the way down that the price never closed above starts a
    candidate with the SAME low. A later, lower lip makes the cup look shallower and so scores better, which put the pivot
    on a lower high than a trader would (RKLB 2026-01: 67.39 against the October peak, 73.97). The cup starts at the peak:
    of the cup candidates that share a low, keep the one with the highest left high (the earliest on a tie)."""
    best = {}
    for b in cands:
        if b.type in CUP_TYPES:
            q = best.get(b.low_k)
            if q is None or b.left_high > q.left_high or (b.left_high == q.left_high and b.k0 < q.k0):
                best[b.low_k] = b
    return [b for b in cands if b.type not in CUP_TYPES or best[b.low_k] is b]


def _suppress(cands, last):
    """The better fit wins an overlap. One exception: a FORMING flag at the right edge of a bigger base is kept as a nested
    structure (the team trades the flag/handle; MarketSurge shows the parent base: both are true)."""
    kept = []
    for b in sorted(cands, key=lambda x: -(x.fit * (1 + min(x.length, 120) / 120))):
        clash = False
        for q in kept:
            if q.k0 <= b.k0 and b.kend <= q.kend and b.kend == last and b.type in ("Flag at highs", "High tight flag")                     and q.length >= 2 * b.length:
                b.factors["nested_in"] = q.type
                continue
            if (q.k0 <= b.k0 and b.kend <= q.kend) or (b.k0 <= q.k0 and q.kend <= b.kend):   # one inside the other
                clash = True
                break
            if _iou(b.k0, b.kend, q.k0, q.kend) >= 0.3:
                clash = True
                break
        if not clash:
            kept.append(b)
    return sorted(kept, key=lambda x: x.k0)


def _lifecycle(S, b):
    """forming | actionable (0-5% over the pivot) | retest (broke out, back under the pivot, not yet failed) | extended |
    worked (ran 20%+ before any 8% cut) | failed."""
    last = S.n - 1
    if b.breakout_k is None:
        b.status = "forming"
        return
    k = b.breakout_k
    b.breakout_vol = round(S.v[k] / S.av50[k - 1], 2) if S.av50[k - 1] else None
    for j in range(k, last + 1):
        if S.c[j] >= b.pivot * 1.20:
            b.status = "worked"
            return
        if S.c[j] < b.pivot * (1 - FAIL_CUT) or S.c[j] < b.low:
            b.status = "failed"
            return
    c = S.c[last]
    b.status = "retest" if c < b.pivot else "actionable" if c <= b.pivot * (1 + BUY_ZONE) else "extended"


def _faults(S, b, prev):
    f = []
    if b.depth > 0.35:
        f.append("wide and loose (%.0f%% deep)" % (100 * b.depth))
    if b.type == "Cup":
        left = b.low_k - b.k0
        right = b.kend - b.low_k
        if left > 0 and right < 0.35 * left:
            f.append("V-shaped: little time at the lows")
    if b.type == "Cup with handle" and b.handle:
        hk = b.handle[0]
        lows = [S.l[j] for j in range(hk, b.kend + 1)]
        if len(lows) >= 6 and lows[-1] > lows[0] and min(lows[len(lows) // 2:]) > min(lows[: len(lows) // 2]):
            f.append("handle wedging up")
    s200 = S.s200[b.low_k]
    if s200 and b.low < s200:
        f.append("undercut the 200-day")
    if b.breakout_vol is not None and b.breakout_vol < 1.4:
        f.append("light breakout volume (%.1fx)" % b.breakout_vol)
    if b.stage and b.stage[0].isdigit() and int(b.stage.rstrip("abcdefgh") or 0) >= 4:
        f.append("late-stage base")
    b.faults = f


def counts_for_stage(b):
    return b.length >= 25 or b.type == "High tight flag"


def stage_sequence(S, bases):
    """IBD counting over bases of 5+ weeks; a flag carries no stage of its own."""
    stage, letter, prev = 1, 0, None
    for b in bases:
        if not counts_for_stage(b):
            b.stage = ""
            continue
        if prev is not None:
            dipped = any(S.s200[j] and S.c[j] < S.s200[j] for j in range(prev.kend, b.k0 + 1))
            if dipped or b.low < prev.low:
                stage, letter = 1, 0
            elif b.left_high >= prev.pivot * 1.20:
                stage, letter = stage + 1, 0
            else:
                letter += 1
        b.stage = "%d%s" % (stage, "" if not letter else "abcdefgh"[min(letter, 7)])
        prev = b


def find(S, piv=None):
    piv = piv or SW.all_scales(S)
    bases = _suppress(_true_left_lip(_candidates(S, piv)), S.n - 1)
    for b in bases:
        _lifecycle(S, b)
    stage_sequence(S, bases)
    prev = None
    for b in bases:
        _faults(S, b, prev)
        prev = b
    return bases
