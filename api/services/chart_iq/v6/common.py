"""Chart IQ v6 shared helpers: the ONE place for everything two or more areas need.

Area modules import from here and never restate any of it (BUILD-PLAN 1.1: one indicator authority, one regime authority,
one text guard, one vocabulary). Nothing here looks past the bar it describes: series[k] uses bars[0..k] only.

Sections:
  bars      load_bars (the engine's own loader), clean, build -> Series (v5 series, re-exported, not copied)
  series    ema, sma, true_range, Wilder ATR (S.atr), atr_prior, avg_volume / vol_mult
  swings    fractal pivots (S/R, trend, candle "at a level"), reaction/approach, zigzag (re-export, pattern)
  regime    regime(S) -> up | down | sideways (+ downtrend, stage4). The ONE authority for "Downtrend".
  context   Ctx (what find() receives besides S), make_ctx, WINDOW
  stability yesterday(S, ctx) for the one-step memory (BUILD-PLAN 1.5); prev helpers
  ids       mark_id(area, *anchors)
  text      px, md, check (the banned-word guard), label builders
  vocab     AREAS, LABEL_RES per area (C10), LABEL_MAX
  style     BUDGET (C8), STYLE (C11), DEFAULT_AREAS
"""
from __future__ import annotations

import contextvars
import math
import re
from dataclasses import dataclass, field
from typing import Optional

from ..v5 import series as _series
from ..v5 import swings as _swings

# ---------------------------------------------------------------------------------------------------------------- bars

Series = _series.Series
build = _series.build            # bars -> Series (c/h/l/o/v, e9/e10/e20, s50/s200, Wilder atr, av50)


#: (2026-12-26) The chart being read is a COIN's: seven sessions a week, 365 a year, no reports. Set by the pipeline around one
#: read; a stock's read never sees it. ⛔ Every "5 sessions a week" and "252 a year" that ends in a word or a 52-week check
#: asks `week_len()` / `year_len()`.
COIN: contextvars.ContextVar = contextvars.ContextVar("chart_iq_coin", default=False)


def coin() -> bool:
    return COIN.get()


def week_len() -> int:
    return 7 if COIN.get() else 5


def year_len() -> int:
    return 365 if COIN.get() else 252


def week_over(d: str) -> bool:
    """Is `d` the last session of its week: a Friday, on a coin the Sunday (its week is Monday to Sunday, UTC)."""
    import datetime as _d
    return _d.date.fromisoformat(d).weekday() == (6 if COIN.get() else 4)


def _finite(x) -> bool:
    return isinstance(x, (int, float)) and not isinstance(x, bool) and x == x and x not in (float("inf"), float("-inf"))


def clean(bars):
    """Drop broken bars, repair h/l, clip lone vendor wicks (v5 series.clean), after dropping any bar whose open / high /
    low / close is not a finite number and zeroing a non-finite volume. r19 B2: a NaN price passed v5's truthiness test
    (NaN is truthy and never <= 0) and reached the payload, whose JSON encoder refuses NaN: a 500 on the route."""
    out = []
    for b in bars or []:
        if not isinstance(b, dict) or not all(_finite(b.get(x)) for x in ("o", "h", "l", "c")):
            continue
        v = b.get("v")
        if v is not None and not _finite(v):
            b = dict(b, v=0)
        out.append(b)
    return _series.clean(out)

ema = _series.ema
sma = _series.sma
wilder_atr = _series.wilder_atr

WINDOW = 252          # the visible window: one trading year (owner 12/07: "go back historically over 250 days")
N_BARS = 1260         # what the loader reads: five years, so S/R and bases can reach multi-year history
MIN_BARS = 30         # global floor (BUILD-PLAN 1.2): under it the payload is empty with a notice
FLOORS = {"sr": 30, "trend": 40, "candle": 21, "cycle": 60, "pattern": 10, "gap": 11,     # BUILD-PLAN section 4
          "ref": 30, "concepts": 60}                    # r19 B3: the reference lines (v6/ref.py)
SHORT_HISTORY_NOTICE = "◆ Chart IQ needs ~6 weeks of daily history"


def latest_day():
    from .. import pipeline
    return pipeline.latest_day()


# ------------------------------------------------------------------------------------------------- bad-data guard (H1)
# r15 H1 (stress audit 12/08): an unadjusted split, a run of missing sessions or a one-day move over +300% inside the
# window read as real price action (a resistance at 22x the price, a gap box under the whole chart, a "3093% run").
# The pipeline runs bars_sanitize first (it heals the splits it knows); this is the guard for what it cannot fix. The
# engine reads only the bars AFTER the latest break in the visible window and says so; the plan is withheld.
SPLIT_RATIOS = (2, 3, 4, 5, 8, 10, 15, 20, 25, 30, 40, 50)   # a split or a reverse split (1:R / R:1)
SPLIT_TOL = 0.03              # the close ratio within 3% of 1/R (or R) ...
SPLIT_OPEN_TOL = 0.06         # ... and the open ratio within 6% of it (the whole session is on the new basis) ...
SPLIT_VOL = 0.6               # ... and the volume moves the other way: x R (at least 0.6 R) after a split, under 2.5 / R
SPLIT_VOL_REV = 2.5           #     after a reverse split; no volume (zeros) = not judged by the split rule
SPLIT_VOL_BARS = 10           # sessions averaged on each side for that volume test
SPLIT_VOL_MAX = 1.6           # ... and no more than 1.6 R (the day itself too): a -50% crash on 18x volume is no split
BREAK_MOVE = 4.0              # a one-day close ratio of 4x (+300%) or 1/4 is a break whatever its cause
BREAK_GAP_DAYS = 10           # more than this many calendar days between two sessions: a run of missing sessions
DATA_CHECK = "Data check"


def _ordinal(t: str) -> int:
    import datetime as _d
    return _d.date.fromisoformat(str(t)[:10]).toordinal()


def _mean_v(bars: list, a: int, b: int) -> float:
    xs = [float(x.get("v") or 0) for x in bars[max(0, a):max(0, b)]]
    return sum(xs) / len(xs) if xs else 0.0


def data_break(bars: list, look: int = WINDOW) -> Optional[dict]:
    """The latest bad-data break among the last `look` sessions, or None. Pure, never raises on a well-formed list.

    {"k": index of the first bar AFTER the break, "kind": split | reverse split | move | missing, "d": its date,
     "ratio": close ratio, "missing": sessions missing (kind missing), "read": <= 90-char read line, "notice": sentence}"""
    n = len(bars)
    found = None
    try:
        for k in range(max(1, n - look), n):
            a, b = bars[k - 1], bars[k]
            pc = float(a.get("c") or 0)
            c = float(b.get("c") or 0)
            if pc <= 0 or c <= 0:
                continue
            r = c / pc
            ro = float(b.get("o") or c) / pc
            kind, ratio = None, None
            v0 = _mean_v(bars, k - SPLIT_VOL_BARS, k)
            v1 = _mean_v(bars, k, k + SPLIT_VOL_BARS)
            for R in SPLIT_RATIOS:
                vd = float(b.get("v") or 0)
                if abs(r * R - 1) <= SPLIT_TOL and abs(ro * R - 1) <= SPLIT_OPEN_TOL and v0 > 0 and                         SPLIT_VOL * R * v0 <= v1 <= SPLIT_VOL_MAX * R * v0 and vd <= SPLIT_VOL_MAX * R * v0:
                    kind, ratio = "split", R
                    break
                if abs(r / R - 1) <= SPLIT_TOL and abs(ro / R - 1) <= SPLIT_OPEN_TOL and v0 > 0 and v1 * R <= SPLIT_VOL_REV * v0:
                    kind, ratio = "reverse split", R
                    break
            if kind is None and (r >= BREAK_MOVE or r <= 1.0 / BREAK_MOVE):
                kind = "move"
            miss = 0
            days = _ordinal(b["t"]) - _ordinal(a["t"])
            if kind is None and days > BREAK_GAP_DAYS:
                kind = "missing"
                miss = max(1, int(round(days * week_len() / 7.0)) - 1)
            if kind is not None:
                found = {"k": k, "kind": kind, "d": b["t"], "ratio": round(r, 4), "split": ratio, "missing": miss}
    except (KeyError, TypeError, ValueError):
        return None
    if found is None:
        return None
    when = md(found["d"])
    if found["kind"] == "split":
        what = "an unadjusted %d:1 split on %s" % (found["split"], when)
        short = "unadjusted %d:1 split %s" % (found["split"], when)
    elif found["kind"] == "reverse split":
        what = "an unadjusted 1:%d reverse split on %s" % (found["split"], when)
        short = "unadjusted 1:%d reverse split %s" % (found["split"], when)
    elif found["kind"] == "move":
        pct = 100 * (found["ratio"] - 1)
        what = "a one-day move of %+.0f%% on %s" % (pct, when)
        short = "one-day move %+.0f%% %s" % (pct, when)
    else:
        what = "about %d missing sessions before %s" % (found["missing"], when)
        short = "%d missing sessions before %s" % (found["missing"], when)
    found["read"] = ("%s: %s; read starts there, no plan" % (DATA_CHECK, short))[:90]
    found["notice"] = "%s: the price history has %s. Chart IQ reads only the sessions from %s on and shows no plan." % (
        DATA_CHECK, what, when)
    return found


def load_bars(ticker: str, asof: Optional[str] = None, n: int = N_BARS) -> list:
    """Daily bars for one ticker up to and including `asof` (latest session when None), cleaned. Reads bars.db read-only
    through the engine's own loader (pipeline._daily; CHART_IQ_BARS_DB overrides the path)."""
    from .. import pipeline
    asof = asof or pipeline.latest_day()
    if not asof:
        return []
    return clean(pipeline._daily(ticker.upper().strip(), asof, n))


def cut(bars: list, asof: Optional[str]) -> list:
    """bars up to and including `asof` (YYYY-MM-DD). For point-in-time runs on a fixture."""
    return bars if not asof else [b for b in bars if b["t"] <= asof]


# -------------------------------------------------------------------------------------------------------------- series

def true_range(S: Series) -> list:
    """True range per bar; bar 0 is its own high-low."""
    out = []
    for k in range(S.n):
        if k == 0:
            out.append(S.h[0] - S.l[0])
        else:
            pc = S.c[k - 1]
            out.append(max(S.h[k] - S.l[k], abs(S.h[k] - pc), abs(S.l[k] - pc)))
    return out


def atr_prior(S: Series, k: int) -> float:
    """The PRIOR bar's Wilder ATR: the yardstick for judging bar k itself (a gap or a wide bar inflates its own ATR).
    Candle and gap thresholds use this; levels and lines use S.atr[k]."""
    return S.atr[k - 1] if k > 0 else S.atr[0]


def avg_volume(S: Series, k: int, n: int = 50, min_n: int = 10, include_today: bool = False) -> Optional[float]:
    """Mean volume of the n sessions before bar k (or ending at k with include_today). With fewer than n sessions it
    uses what exists if at least `min_n` (the IPO fallback); under that, None."""
    end = k + 1 if include_today else k
    start = max(0, end - n)
    if start >= end:
        return None
    pre = _vol_prefix(S)
    cnt = pre[1][end] - pre[1][start]
    if cnt < min_n:
        return None
    return (pre[0][end] - pre[0][start]) / cnt


def _vol_prefix(S: Series) -> tuple:
    """r19 B2 (perf): running sums of the positive volumes and their count, kept on the Series, so avg_volume is O(1)
    (it was a 50-bar list per call, ~300k calls a chart: the largest single cost of a build). Volumes are whole
    numbers of shares, so the sums are exact in a float and every average equals the one the slice gave."""
    pre = getattr(S, "_vpre", None)
    if pre is None or pre[2] is not S.v or len(pre[0]) != len(S.v) + 1:
        s, c = [0.0], [0]
        for x in S.v:
            if x > 0:
                s.append(s[-1] + x)
                c.append(c[-1] + 1)
            else:
                s.append(s[-1])
                c.append(c[-1])
        pre = (s, c, S.v)
        try:
            S._vpre = pre
        except AttributeError:      # a frozen / slotted Series: compute every time
            pass
    return pre


def vol_mult(S: Series, k: int, n: int = 50, min_n: int = 10) -> Optional[float]:
    """Bar k's volume as a multiple of the prior-n average (None when the history is too short to say)."""
    a = avg_volume(S, k, n, min_n)
    return S.v[k] / a if a else None


# -------------------------------------------------------------------------------------------------------------- swings

@dataclass(frozen=True)
class Swing:
    k: int            # bar of the extreme
    p: float          # the high (H) or the low (L)
    kind: str         # "H" | "L"
    f: int            # bars on each side it beats (or ties)
    confirmed: int    # first bar on which it is knowable: k + f


def fractal(S: Series, f: int, kind: str = "both", k_end: Optional[int] = None, k_start: int = 0) -> list:
    """Swing points: bar j whose high is the highest (low the lowest) of the f bars on each side, ties allowed (the
    S/R and trend prototypes' rule). Only swings CONFIRMED by k_end (default the last bar) are returned: j + f <= k_end.
    S/R uses f=2/3, trend f=4, candle f=5; each area keeps its own f."""
    k_end = S.n - 1 if k_end is None else k_end
    out = []
    for j in range(max(f, k_start), k_end - f + 1):
        lo, hi = j - f, j + f + 1
        if kind in ("both", "H") and S.h[j] >= max(S.h[lo:hi]):
            out.append(Swing(j, S.h[j], "H", f, j + f))
        if kind in ("both", "L") and S.l[j] <= min(S.l[lo:hi]):
            out.append(Swing(j, S.l[j], "L", f, j + f))
    return out


def fractal_order(S: Series, j: int, kind: str, max_f: int = 3, k_end: Optional[int] = None) -> int:
    """The largest f <= max_f for which bar j is a fractal (0 when it is not even f=1). S/R grades swings by this."""
    k_end = S.n - 1 if k_end is None else k_end
    x = S.h if kind == "H" else S.l
    got = 0
    for f in range(1, max_f + 1):
        if j - f < 0 or j + f > k_end:
            break
        win = x[j - f:j + f + 1]
        if (kind == "H" and x[j] >= max(win)) or (kind == "L" and x[j] <= min(win)):
            got = f
        else:
            break
    return got


def reaction(S: Series, j: int, kind: str, bars: int, k_end: Optional[int] = None) -> float:
    """How far price moved AWAY from swing j over the next `bars` bars (to k_end), in ATR at j. H: high - lowest low."""
    k_end = S.n - 1 if k_end is None else k_end
    seg = range(j + 1, min(k_end, j + bars) + 1)
    if not seg:
        return 0.0
    a = S.atr[j]
    return ((S.h[j] - min(S.l[i] for i in seg)) if kind == "H" else (max(S.h[i] for i in seg) - S.l[j])) / a


def approach(S: Series, j: int, kind: str, bars: int) -> float:
    """How far price travelled INTO swing j over the `bars` bars before it, in ATR at j."""
    seg = range(max(0, j - bars), j)
    if not seg:
        return 0.0
    a = S.atr[j]
    return ((S.h[j] - min(S.l[i] for i in seg)) if kind == "H" else (max(S.h[i] for i in seg) - S.l[j])) / a


zigzag = _swings.zigzag          # ATR zigzag, pivots carry their confirmation bar (pattern uses it)
Pivot = _swings.Pivot


# -------------------------------------------------------------------------------------------------------------- regime

REGIME_SLOPE_BARS = 10        # "the 50-day is rising" = s50[k] >= s50[k-10]
STAGE_LOOK = 20               # stage 4: the 200-day falling over 20 bars (pattern review)
TREND_LABEL = {"up": "Uptrend", "down": "Downtrend", "sideways": "Sideways"}


# r15 H5 / H12 (stress audit 12/08): two tapes where the normal read is wrong. A PINNED stock (a pending deal: a month
# of sub-0.6% days in a few-percent range) read "Uptrend, pullback to the EMAs" with a 0.19% stop at full size; an
# EXTREME one (ADR over 15%, or a sub-$3 lottery name) read "Uptrend" 30% under its 20 EMA, with a normal plan.
PIN_ADR = 0.6                 # % mean daily range ...
PIN_BARS = 30                 # ... over this many sessions ...
PIN_RANGE = 6.0               # ... inside a range this narrow (% high over low): pinned (likely a pending deal)
EXTREME_ADR = 15.0            # % mean daily range over the last ADR_BARS sessions: high volatility
EXTREME_PRICE = 3.0           # a close under $3: a lottery price
ADR_BARS = 20


def adr_pct_at(h: list, l: list, k: int, n: int = ADR_BARS) -> Optional[float]:
    """Mean (high / low - 1) in % over the n sessions ending at k (the community's ADR%); None without data."""
    xs = [h[j] / l[j] - 1 for j in range(max(0, k - n + 1), k + 1) if l[j] and l[j] > 0]
    return 100.0 * sum(xs) / len(xs) if xs else None


def pinned(h: list, l: list, k: Optional[int] = None) -> Optional[dict]:
    """{"adr", "range"} when the last PIN_BARS sessions to k are pinned (H5), else None."""
    k = len(h) - 1 if k is None else k
    if k + 1 < PIN_BARS:
        return None
    adr = adr_pct_at(h, l, k, PIN_BARS)
    lo = min(l[k - PIN_BARS + 1:k + 1])
    rng = 100.0 * (max(h[k - PIN_BARS + 1:k + 1]) / lo - 1) if lo > 0 else None
    if adr is None or rng is None or adr >= PIN_ADR or rng >= PIN_RANGE:
        return None
    return {"adr": round(adr, 2), "range": round(rng, 1)}


def extreme(h: list, l: list, c: list, k: Optional[int] = None) -> Optional[dict]:
    """{"adr", "close", "why"} when the tape is extreme at k (H12): ADR over EXTREME_ADR or a close under $3."""
    k = len(c) - 1 if k is None else k
    if k < 0:
        return None
    adr = adr_pct_at(h, l, k)
    if adr is not None and adr > EXTREME_ADR:
        return {"adr": round(adr, 1), "close": c[k], "why": "ADR %.0f%%" % adr}
    if 0 < c[k] < EXTREME_PRICE and not COIN.get():      # (a coin's unit price says nothing about it)
        return {"adr": round(adr, 1) if adr is not None else None, "close": c[k], "why": "under $3"}
    return None


def regime(S: Series, k: Optional[int] = None) -> dict:
    """The ONE trend-state authority (pattern's regime gate, the read line, cycle NOW).

    down      close under a 50-day that is not rising, and the 10 EMA under the 20 (pattern review)
    up        close over a rising 50-day, and not under a 200-day that is falling or over the 50 (r16 N5: a -42% chart
              bouncing under a falling 200-day read "Uptrend")
    sideways  anything else, and any chart under 50 bars
    stage4    close under a 200-day that is falling (or the 50-day under it); False under 200 bars (gate skipped)
    r15 H12: on an EXTREME tape (ADR over 15% or a close under $3) the 50-day is too slow to be honest (a name 30%
    under its 20 EMA read "Uptrend"; one up 387% in two weeks read "Sideways"): the state comes from the 10/20 EMA
    (up: close over the 20 and the 10 over the 20; down: both under; else sideways) and `extreme` carries why.
    """
    k = S.n - 1 if k is None else k
    ex = extreme(S.h, S.l, S.c, k)
    if ex is not None:
        c, e10, e20 = S.c[k], S.e10[k], S.e20[k]
        st = "up" if (c > e20 and e10 > e20) else "down" if (c < e20 and e10 < e20) else "sideways"
        s200 = S.s200[k]
        s200p = S.s200[k - STAGE_LOOK] if k >= STAGE_LOOK else None
        s50 = S.s50[k]
        s50p = S.s50[k - REGIME_SLOPE_BARS] if k >= REGIME_SLOPE_BARS else None
        stage4 = bool(s200 and s200p and c < s200 and (s200 < s200p or (s50 or 0) < s200))
        return {"state": st, "label": TREND_LABEL[st], "tone": st, "downtrend": st == "down", "stage4": stage4,
                "s50_rising": bool(s50 is not None and s50p is not None and s50 >= s50p), "extreme": ex}
    s50 = S.s50[k]
    s50p = S.s50[k - REGIME_SLOPE_BARS] if k >= REGIME_SLOPE_BARS else None
    rising = bool(s50 is not None and s50p is not None and s50 >= s50p)
    c = S.c[k]
    downtrend = bool(s50 is not None and c < s50 and not rising and S.e10[k] < S.e20[k])
    up = bool(s50 is not None and c > s50 and rising)
    s200 = S.s200[k]
    s200p = S.s200[k - STAGE_LOOK] if k >= STAGE_LOOK else None
    if up and s200 is not None and c < s200 and (s50 < s200 or (s200p is not None and s200 < s200p)):
        up = False          # r16 N5: a bounce over a rising 50-day under a falling (or overhead) 200-day is no uptrend
    stage4 = bool(s200 and s200p and c < s200 and (s200 < s200p or (s50 or 0) < s200))
    state = "down" if downtrend else "up" if up else "sideways"
    return {"state": state, "label": TREND_LABEL[state], "tone": state, "downtrend": downtrend, "stage4": stage4,
            "s50_rising": rising}


# ------------------------------------------------------------------------------------------------------------- context

@dataclass
class Ctx:
    """What every area's find() receives besides S. Read-only by convention."""
    ticker: str
    asof: str                 # S.t(k): the as-of session
    k: int                    # as-of index = S.n - 1 (no area reads past it)
    w0: int                   # first index of the visible window: max(0, k - WINDOW + 1)
    window: int               # WINDOW (252)
    regime: dict              # regime(S)
    atr: float                # S.atr[k]
    close: float              # S.c[k]
    is_prev: bool = False     # True on the yesterday run that produces `prev`
    opts: dict = field(default_factory=dict)   # optional per-request switches (lab only; empty in production)

    def in_window(self, j: int) -> bool:
        return self.w0 <= j <= self.k


def make_ctx(S: Series, ticker: str, window: int = WINDOW, is_prev: bool = False, opts: Optional[dict] = None) -> Ctx:
    k = S.n - 1
    return Ctx(ticker=ticker, asof=S.t(k), k=k, w0=max(0, k - window + 1), window=window, regime=regime(S, k),
               atr=S.atr[k], close=S.c[k], is_prev=is_prev, opts=dict(opts or {}))


# ----------------------------------------------------------------------------------------------------------- stability

def yesterday(S: Series, ctx: Ctx):
    """(S_y, ctx_y): the same chart one session earlier, for the one-step memory (BUILD-PLAN 1.5). None when the chart
    is too short. The composer calls this; an area never needs to."""
    if S.n - 1 < MIN_BARS:
        return None
    Sy = build(S.bars[:-1])
    return Sy, make_ctx(Sy, ctx.ticker, ctx.window, is_prev=True, opts=ctx.opts)


def prev_ids(prev) -> set:
    return {m["id"] for m in (prev or [])}


def prev_near(prev, price: float, tol: float, role: Optional[str] = None) -> Optional[dict]:
    """Yesterday's horizontal mark (level/band/pivot) whose price or zone sits within `tol` of `price` (tol in price
    units: pass k_atr * ctx.atr). The S/R +0.5 hook and the candle bonus use this."""
    best, bd = None, None
    for m in prev or []:
        if role and m.get("role") != role:
            continue
        lo = m.get("lo") if m.get("lo") is not None else m.get("price")
        hi = m.get("hi") if m.get("hi") is not None else m.get("price")
        if lo is None:
            continue
        d = 0.0 if lo <= price <= hi else min(abs(price - lo), abs(price - hi))
        if d <= tol and (bd is None or d < bd):
            best, bd = m, d
    return best


# ----------------------------------------------------------------------------------------------------------------- ids

def mark_id(area: str, *anchors) -> str:
    """Stable id: area + its anchors (a date, a price, a kind), so feedback can cite a mark across days.
    mark_id("sr", 338.3) -> "sr:338.30"; mark_id("gap", "2026-11-05") -> "gap:2026-11-05";
    mark_id("trend", "2026-09-28", "support") -> "trend:2026-09-28:support". Floats go through px()."""
    parts = [area]
    for a in anchors:
        parts.append(px(a) if isinstance(a, float) else str(a))
    return ":".join(parts)


# ---------------------------------------------------------------------------------------------------------------- text

def _decimals(p: float) -> int:
    if COIN.get() and 0 < abs(p) < 10:             # as its price is written on the chart (`lib/priceDecimals.js`)
        return 4 if abs(p) >= 1 else min(12, 3 - math.floor(math.log10(abs(p))))
    return 4 if abs(p) < 1 else 2


def px(p) -> str:
    """Price text: 2 decimals at $1 and over, 4 under $1 (a small coin: its first four figures)."""
    p = float(p)
    return "%.*f" % (_decimals(p), p)


def rp(p) -> float:
    """A price rounded the way px() prints it (for JSON geometry)."""
    p = float(p)
    return round(p, _decimals(p))


def md(d: str, ref: Optional[str] = None) -> str:
    """'2026-11-05' -> '11/5'; with `ref` (the as-of date) in a later year -> '11/5/25'. Labels use md(d) only."""
    m, dd = int(d[5:7]), int(d[8:10])
    if ref and ref[:4] != d[:4]:
        return "%d/%d/%s" % (m, dd, d[2:4])
    return "%d/%d" % (m, dd)


PERSONAS = ("Minervini", "Qullamaggie", "Kell", "Drendel")
_BANNED = [
    (re.compile(r"\bodds\b", re.I), "odds"),
    (re.compile(r"\brecords?\b", re.I), "record"),
    (re.compile(r"\bn\s*=", re.I), "n="),
    (re.compile(r"\brandom\b", re.I), "random"),
    (re.compile(r"\bscor(e|es|ed|ing)\b", re.I), "score"),
    (re.compile(r"\bATR\b"), "ATR"),
    (re.compile(r"(?<![\w.])[+-]?\d+(?:\.\d+)?\s?R\b"), "R multiple"),
    (re.compile(r"\bstop(s|ped)?\b", re.I), "stop"),
    (re.compile(r"\btargets?\b", re.I), "target"),
    (re.compile(r"\bsize\b|\bsizing\b", re.I), "size"),
    (re.compile(r"\bpositions?\b", re.I), "position"),
    (re.compile(r"\bwin[- ]?rate\b|\bhit[- ]?rate\b|\bexpectancy\b|\bprobabilit", re.I), "odds"),
    (re.compile(r"\bEPs?\b"), "EP (say PEG, ER Gapper or HVE)"),
    (re.compile(r"\bepisodic\b", re.I), "EP (say PEG, ER Gapper or HVE)"),
] + [(re.compile(r"\b%s\b" % p, re.I), "persona") for p in PERSONAS]

_LABEL_FACTS = [
    (re.compile(r"%"), "% in a label"),
    (re.compile(r"\d(?:\.\d+)?x\b", re.I), "x-volume in a label"),
    (re.compile(r"\b\d{1,2}/\d{1,2}\b"), "date in a label"),
]


def check(s, label: bool = False, allow_date: bool = False) -> list:
    """The ONE text guard (BUILD-PLAN 1.4). Returns a list of problems (empty = fine). `label=True` adds the label rules
    (no %, no x-volume, no dates; `allow_date` for the gap label's M/D)."""
    if s is None:
        return []
    if not isinstance(s, str):
        return ["not text: %r" % (s,)]
    out = ["banned word (%s): %r" % (why, s) for rx, why in _BANNED if rx.search(s)]
    if label:
        for rx, why in _LABEL_FACTS:
            if why.startswith("date") and allow_date:
                continue
            if rx.search(s):
                out.append("%s: %r" % (why, s))
    return out


# --------------------------------------------------------------------------------------------------------------- vocab

AREAS = ("sr", "trend", "pattern", "candle", "cycle", "gap",     # composer order; also the payload's `areas` keys
         "ref",                  # r19 B3 (v6.20): AVWAP + weekly levels, built after the cross-area pass (v6/ref.py)
         "concepts")             # r19 B7 (v6.22): the traders' named setups + IBD / Market School signals (v6/concepts.py)
DEFAULT_AREAS = ("sr", "trend", "pattern", "gap")                # on by default; candle and cycle off (section 3)
LABEL_MAX = 18                # C10
GAP_LABEL_MAX = 19            # see AREA_API.md: "Breakaway gap 11/24" / "Breakdown gap 12/31" are 19 in the plan's own list

_P = r"\d+\.(?:\d{2}|\d{4}|0\d{4,11})"        # a px() price (the last form: a coin under a dime)
_MD = r"\d{1,2}/\d{1,2}"
_N = r"[1-9]\d{0,2}"

TREND_LABELS = ("Uptrend line", "Downtrend line", "Support line", "Resistance line", "Rising channel", "Falling channel")
PATTERN_NAMES = ("Flat base", "Cup", "Cup w/ handle", "Double bottom", "Flag", "High tight flag", "PEG flag", "Base")
SETUP_LABELS = ("Breakout", "Breakout retest", "UnR", "Inside day", "Pocket pivot")   # v7: the old EP word is gone
# r19 B7 (v6/concepts.py): the traders' named setups and the IBD / Market School stock signals (owner 12/09)
CONCEPT_LABELS = ("8 EMA pullback", "21 EMA pullback", "50-day pullback", "Launch pad", "Bear launch pad",
                  "50-day reclaim", "200-day reclaim", "Higher low d1", "Higher low d2", "Go signal", "Volume dry-up",
                  "Stage 1 base", "Power trend", "Power trend ends", "Shakeout +3", "DR buyback", "Stalling",
                  "Slingshot setup", "Delayed ER", "Rubber band", "Capitulation", "RS line new high", "Oops trigger")
# One binding (tests/test_no_shadowed_definitions.py): the v6 words, then the v7 library (owner 12/07: "much much better
# and more", every label <= 18 characters), v8's inside day (a candle read on the now bar; also a pattern setup label,
# C5 dedupes), and the fix round's setup-bar reads (with the trigger price).
CANDLE_LABELS = (
    "Key reversal", "Oops reversal", "Engulfing", "Kicker", "Gap reversal", "Hammer", "Shooting star", "Doji",
    "Gap & go", "Gap up", "Gap down", "Big volume", "Heavy selling", "Shakeout",
    "Upside reversal", "Downside reversal", "Outside day", "Piercing line", "Dark cloud cover", "Morning star",
    "Evening star", "Tweezer bottom", "Tweezer top", "Hanging man", "Inverted hammer", "Harami", "Harami cross",
    "Dragonfly doji", "Gravestone doji", "Long-legged doji", "Marubozu", "3 white soldiers", "3 black crows",
    "Undercut & reclaim", "HVE",
    "Inside day",
    "Red day", "Undercut")
CYCLE_LABELS = ("Reversal ext.", "Wedge pop", "EMA crossback", "Base n' break", "Exhaustion ext.", "Wedge drop",
                "Bear crossback",
                # r19 B2 (v6.19) health marks (v6/health.py): dated facts about holding the stock, never advice words
                "Climax run", "Largest down day", "50-day break", "Far over 200-day", "Late-stage base", "10-week break")
GAP_WORDS = ("Gap", "Power gap", "Earnings gap", "Breakaway gap", "Breakdown gap", "Island", "Runaway gap",
             "PEG", "ER Gapper", "ER gap down", "HVE")   # v7 (owner 12/07): never "EP"; r15 H10: "ER gap down"


REF_ANCHORS = ("PEG", "ER Gapper", "HVE", "52w high", "undercut low", "base low")   # r19 B3 AVWAP anchors


def _alt(xs):
    return "|".join(re.escape(x) for x in sorted(xs, key=len, reverse=True))


LABEL_RES = {
    "sr": re.compile(r"^(?:R|S) %s(?:–%s)?$" % (_P, _P)),
    "trend": re.compile(r"^(?:%s)$" % _alt(TREND_LABELS)),
    "pattern": re.compile(r"^(?:(?:Flat base|Cup|Cup w/ handle|Double bottom|High tight flag|Base) %sw"
                          r"|(?:Flag|PEG flag) %s[dw]"
                          r"|Pivot %s"
                          r"|%s)$" % (_N, _N, _P, _alt(SETUP_LABELS))),
    "concepts": re.compile(r"^(?:%s)$" % _alt(CONCEPT_LABELS)),
    "candle": re.compile(r"^(?:%s)$" % _alt(CANDLE_LABELS)),
    "cycle": re.compile(r"^(?:%s)$" % _alt(CYCLE_LABELS)),
    "gap": re.compile(r"^(?:(?:%s) %s|Gaps %s \+ %s)$" % (_alt(GAP_WORDS), _MD, _MD, _MD)),
    # r19 B3: the anchored VWAP lines (what they are anchored to; the date is in the hover) and the weekly levels
    "ref": re.compile(r"^(?:AVWAP (?:%s)|W (?:R|S) %s)$" % (_alt(REF_ANCHORS), _P)),
}

# v7 pattern vocabulary (ADDITIVE, pattern area, owner 12/07: Deepvue's base names, Minervini VCP, classical patterns,
# PEG / ER Gapper / HVE). The v6 forms above stay valid. The old "EP" setup word was REMOVED from the vocabulary and
# is banned by check() (owner 12/07: "Dont use the word EP"), so no label, hover, note or read line can carry it.
PATTERN_NAMES_V7 = ("Saucer", "Ascending base", "Base on base", "IPO base", "Consolidation", "Asc. triangle",
                    "Desc. triangle", "Sym. triangle", "Falling wedge", "Rising wedge", "H&S top", "Inverse H&S")
PATTERN_FLAGS_V7 = ("Pennant", "Bear flag")      # r17 S1: the bear flag
SETUP_LABELS_V7 = ("Pullback 10 EMA", "Pullback 21 EMA", "PEG", "ER Gapper", "HVE",
                   "ER gap down", "Pullback 50-day",    # v7 fix round: an earnings gap DOWN is not an "ER Gapper"
                   "Gap up", "Gap down",                # r15 H9: the window's biggest event when no other mark holds it
                   "Failed breakout",                   # r17 S7: the first close 3%+ back under a pivot after a breakout
                   "Slingshot", "3 weeks tight", "Exhaustion gap")     # r17 S9: the traders' words
_PATTERN_V6_RX = LABEL_RES["pattern"]
_PATTERN_V7_RX = re.compile(r"^(?:(?:%s) %sw|(?:%s) %s[dw]|VCP [1-9]T %sw|%s)$"
                            % (_alt(PATTERN_NAMES_V7), _N, _alt(PATTERN_FLAGS_V7), _N, _N, _alt(SETUP_LABELS_V7)))


class _EitherRx:
    """match() against the v6 pattern vocabulary OR the v7 additions (label_ok only calls .match)."""

    def __init__(self, *rxs):
        self.rxs = rxs
        self.pattern = "|".join(r.pattern for r in rxs)

    def match(self, s):
        for r in self.rxs:
            m = r.match(s)
            if m:
                return m
        return None


LABEL_RES["pattern"] = _EitherRx(_PATTERN_V6_RX, _PATTERN_V7_RX)


def label_ok(area: str, label: str) -> list:
    """Problems with one label for one area (vocabulary, length, text guard). Empty = fine."""
    out = []
    rx = LABEL_RES.get(area)
    if rx is None:
        return ["unknown area %r" % area]
    if not isinstance(label, str) or not rx.match(label):
        out.append("label %r not in the %s vocabulary" % (label, area))
        return out
    cap = GAP_LABEL_MAX if area == "gap" else LABEL_MAX
    if len(label) > cap:
        out.append("label %r is %d chars (max %d)" % (label, len(label), cap))
    if not label.startswith(("R ", "S ", "Pivot ")):          # S/R and pivot labels are prices by design
        out += check(label, label=True, allow_date=(area == "gap"))
    return out


# label builders: use these, never format a label by hand

def sr_label(role: str, lo: float, hi: Optional[float] = None) -> str:
    """'S 338.30–342.99' (zone) or 'R 433.23' (level)."""
    side = "S" if role == "support" else "R"
    if hi is None or rp(hi) == rp(lo):
        return "%s %s" % (side, px(lo))
    return "%s %s–%s" % (side, px(min(lo, hi)), px(max(lo, hi)))


def pivot_label(p: float) -> str:
    return "Pivot %s" % px(p)


def weeks(n_bars: int) -> int:
    return max(1, round(n_bars / week_len()))


def pattern_label(name: str, n_bars: int) -> str:
    """'Flat base 8w', 'Cup w/ handle 6w'; flags in days under 10 bars ('PEG flag 4d'), else weeks."""
    if name in ("Flag", "PEG flag") and n_bars < 10:
        return "%s %dd" % (name, max(1, n_bars))
    return "%s %dw" % (name, weeks(n_bars))


def gap_label(word: str, d: str) -> str:
    """'Power gap 11/5'. word is one of GAP_WORDS."""
    return "%s %s" % (word, md(d))


def gaps_label(d1: str, d2: str) -> str:
    """The shared label for two gaps drawn as one (R5): 'Gaps 11/16 + 12/3'."""
    return "Gaps %s + %s" % (md(d1), md(d2))


# --------------------------------------------------------------------------------------------------------------- style

BUDGET = {
    # v7 (owner 12/07, 3.5/10 "more lines, more patterns, more candles"): caps raised; gap 50 = Deepvue's Gap Limit.
    "desktop": {"sr": 10, "trend": 4, "pattern": 4, "candle": 8, "cycle": 12, "gap": 50, "ref": 3, "concepts": 8, "global": 90},
    "phone": {"sr": 4, "trend": 2, "pattern": 2, "candle": 3, "cycle": 4, "gap": 8, "ref": 1, "concepts": 2, "global": 20},
    # v6.13 sensitivity (owner 12/08: "5 different levels ... to show more stuff or less stuff for each of the
    # features"): how many marks an area shows at levels 1..5 (cumulative). Every mark carries `sens` = the lowest level
    # it shows at; 3 is the default and equals the pre-v6.13 read (the engine never trims at 3); 4-5 add the weaker
    # candidates the areas used to drop. Pattern counts the current shape + its pivot as one; gap: the key gaps by level
    # 3, the full Deepvue set by 5. The client caps an area at level 4-5 by these numbers (compose.level_cap).
    # r15 H13: level 2 is its own step under level 3 (S/R 2 -> 3; it was 4, so L2 == L3 on most charts) and the
    # gap ladder climbs 3 -> 6 -> 50 (the level-4 jump was 3 -> 12 key and hairline gaps at once)
    # r19 B6 (owner 12/09 "even the highest sensitivity misses a lot"): pattern level 5 = every shape a detector found
    # (pattern.L5_MAX more); B7: the concepts' own ladder (live ones by level 3, the window's history by 5)
    "sens": {"sr": [2, 3, 6, 9, 14], "trend": [1, 2, 3, 5, 20], "pattern": [1, 2, 3, 4, 16],
             "concepts": [1, 3, 8, 20, 40], "candle": [1, 3, 5, 8, 14],
             "cycle": [2, 4, 6, 9, 14], "gap": [1, 2, 3, 6, 50],
             # r19 B3: level 1 the event AVWAP, 2 the anchored AVWAP, 3 one weekly level, 4 the other weekly level
             "ref": [1, 2, 3, 4, 4]},
}
SENS_LEVELS = 5               # the control: Off, 1..5
SENS_DEFAULT = 3              # every area starts here; a mark without `sens` (an older payload) counts as this

# C11, dark theme, v8 (owner 12/10: "clean and simple", UCT Signature: docs/uct-signature-style.md: up / down #3fbf9a /
# #e8665a, greys for reference lines, steel-blue for the event AVWAP, UCT gold only on the key call: pivot, buy zone, setup). The ONE style table: the client's
# app/src/components/chart/chartIq/chartIqStyle.json must equal it (tests/test_chart_iq_v6_style.py compares the two), and the
# lab's v7/style7.py STYLE is its source (render7 / the review page). Change all three together.
STYLE = {'theme': {'bg': '#0f1217',
           'pane': '#0f1217',
           'grid': '#1a1f27',
           'axis_line': '#262c36',
           'text': '#ededed',
           'muted': '#a9a59b',
           'faint': '#55544f',
           'font': 'Instrument Sans',
           'mono': 'Instrument Sans',
           'label_px': 11,
           'tag_px': 11,
           'header_px': 15,
           'halo': '#0f1217',
           'chip_bg': '#1a1b1f',
           'chip_alpha': 0.92,
           'crosshair': '#6e7681'},
 'candle': {'up': '#26a69a', 'down': '#ef5350', 'body_w': 0.68, 'wick_w': 1.0},
 'volume': {'up': '#26a69a', 'down': '#ef5350', 'alpha': 0.42, 'avg': '#8b949e', 'avg_alpha': 0.7, 'pane_frac': 0.17},
 'ma': {'ema10': {'color': '#5b9cf6', 'width': 1.0, 'alpha': 0.55, 'label': 'EMA 10'},
        'ema21': {'color': '#b48ef5', 'width': 1.0, 'alpha': 0.5, 'label': 'EMA 21'},
        'sma50': {'color': '#e8a33d', 'width': 1.3, 'alpha': 0.7, 'label': 'SMA 50'},
        'sma200': {'color': '#c9d1d9', 'width': 1.5, 'alpha': 0.5, 'label': 'SMA 200'}},
 'sr': {'support': '#3fbf9a',
        'resistance': '#e8665a',
        'level_w': 1.2,
        'level_alpha': 0.7,
        'band_fill': 0.06,
        'band_edge_w': 1.0,
        'band_edge_alpha': 0.3,
        'broken_dash': [6, 4],
        'broken_alpha': 0.35,
        'test_dot_r': 2.2},
 'trend': {'color': '#a9a59b',
           'width': 1.3,
           'alpha': 0.8,
           'proj_dash': [2, 3],
           'proj_alpha': 0.4,
           'proj_w': 1.1,
           'channel_fill': 0.03,
           'mid_dash': [1, 4],
           'mid_alpha': 0.18,
           'broken_dash': [6, 4],
           'broken_alpha': 0.35,
           'break_mark_r': 3.5,
           'touch_dot_r': 2.4},
 'pattern': {'color': '#c9c6be',
             'width': 1.3,
             'alpha': 0.75,
             'forming_dash': [5, 3],
             'pivot': '#dcbb5e',
             'pivot_w': 1.3,
             'pivot_dash': [6, 3],
             'buy_zone_fill': 0.07,
             'buy_zone_edge_alpha': 0.35,
             'buy_zone_pct': 5.0,
             'setup': '#dcbb5e',
             'bear': '#e8665a',
             'bear_alpha': 0.7},
 'candle_mark': {'bull': '#3fbf9a',
                 'bear': '#e8665a',
                 'neutral': '#93939a',
                 'glyph_px': 7,
                 'gap_px': 5,
                 'pending_ring': '#ffffff'},
 'cycle': {'bull': '#3fbf9a',
           'bear': '#e8665a',
           'neutral': '#93939a',
           'ribbon_px': 3,
           'ribbon_alpha': 0.4,
           'dot_r': 3.0},
 'gap': {'untagged': {'fill': '#93939a', 'fill_alpha': 0.07, 'edge': '#93939a', 'edge_alpha': 0.35, 'dash': None},
         'tagged_up': {'fill': '#3fbf9a', 'fill_alpha': 0.07, 'edge': '#3fbf9a', 'edge_alpha': 0.45, 'dash': None},
         'tagged_down': {'fill': '#e8665a', 'fill_alpha': 0.07, 'edge': '#e8665a', 'edge_alpha': 0.45, 'dash': None},
         'today_up': {'fill': '#3fbf9a', 'fill_alpha': 0.11, 'edge': '#3fbf9a', 'edge_alpha': 0.7, 'dash': [2, 2]},
         'today_down': {'fill': '#e8665a', 'fill_alpha': 0.11, 'edge': '#e8665a', 'edge_alpha': 0.7, 'dash': [2, 2]},
         'edge_w': 1.0,
         'min_px': 1.0},
 'ref': {'avwap_event': '#6ba3be',
         'avwap_anchor': '#a9a59b',
         'avwap_w': 1.2,
         'avwap_alpha': 0.7,
         'weekly_dash': [8, 4],
         'weekly_w': 1.2,
         'weekly_alpha': 0.6},
 'concepts': {'bull': '#3fbf9a', 'bear': '#e8665a', 'neutral': '#93939a', 'glyph_px': 7},
 'tag': {'w_px': 118, 'h_px': 17, 'min_sep_px': 18, 'text_dark': '#0f1217', 'text_light': '#ffffff'},
 'z': {'grid': 0,
       'gap': 1,
       'sr_band': 2,
       'buy_zone': 2,
       'channel_fill': 2,
       'ma': 3,
       'candles': 5,
       'sr_line': 6,
       'trend': 6,
       'pattern': 6,
       'pivot': 7,
       'ref': 6,
       'concepts': 8,
       'ribbon': 7,
       'marker': 8,
       'label': 9,
       'tags': 10}}
