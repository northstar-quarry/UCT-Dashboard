"""⭐ LANE L1 part 3 (2026-12-01): THE BUILT-INS THE CHECKED LIBRARY LEAVES TO THE ENGINE, EACH AGAINST ITS PUBLISHED
DEFINITION.

The named library (`api/data/named_indicators.json`) holds a checked formula for a classic indicator the engine has no
function for. For the classics the engine DOES have (Hull, ALMA, CCI, Williams %R, MFI, Parabolic SAR, SuperTrend,
Keltner, Donchian, the Bollinger family, anchored VWAP, ATR %, Balance of Power) and for the UCT built-ins the door
answers by name (MA Envelope, Chaikin Oscillator, Historical Volatility, the UCT RS line, Mansfield RS), the library
leaves the maths to the engine. The rule is the same either way: a named classic is its published definition, never
the model's memory and never a wrong value. So each one is here twice:

* ``SOURCES`` -- where the definition was READ (a page a person can open), on what date, what it says in its own
  terms, which engine code computes it, and where UCT's answer deliberately differs from another vendor's;
* a value check -- the engine's own column against a calculation written HERE in plain Python from what the source
  says, with no engine code.

Two lanes are checked:

1. FORMULA functions (the Create Indicator language): each call is evaluated by the server's evaluator
   (``ast_interpret.interpret``, the Python twin of the browser's, held to it by the conformance corpus) over the
   deterministic daily bars of ``tests/test_house_indicators_values.py``.
2. NATIVE studies (``app/src/components/chart/technicalStudies.js``): the browser computes these, and
   ``technicalStudies.oracle.test.js`` holds them, to 1e-9, to ``tests/fixtures/technical_library/oracle.json`` (a
   NumPy oracle cross-checked against TA-Lib). Here the plain-Python reference of the cited definition is held to the
   SAME oracle columns, so the chain is: source -> this reference == oracle == the shipped JavaScript.

What was found (2026-12-01): every built-in agrees with its cited definition on every compared bar; nothing needed a
fix. The differences between vendors that a member could meet are written in ``SOURCES[...]["differs"]``.
"""
from __future__ import annotations

import calendar
import datetime as dt
import json
import math
import pathlib
import re

import pytest

from api.services import ast_interpret, call_expansions, relative_strength
from tests.test_house_indicators_values import _walk

ROOT = pathlib.Path(__file__).resolve().parents[1]
NAN = float("nan")
READ = "2026-12-01"


def ok(v):
    return v is not None and not (isinstance(v, float) and math.isnan(v))


def num(v):
    if v is True:
        return 1.0
    if v is False:
        return 0.0
    return float(v) if ok(v) else NAN


# ═══ what each built-in is, where it was read ════════════════════════════════════════════════════════════════════════

SC = "https://chartschool.stockcharts.com/table-of-contents/technical-indicators-and-overlays"
SOURCES = {
    "hull": {
        "engine": "ast_interpret._hma_col / interpret.js FN.hma (hma(source, n))",
        "url": "https://alanhull.com/hull-moving-average",
        "says": "Integer(SquareRoot(Period)) WMA [2 x Integer(Period/2) WMA(Price) - Period WMA(Price)]",
        "differs": "StockCharts' HMA page rounds n/2 and sqrt(n) to the NEAREST whole number (n=11: WMA(6) inside); "
                   "Hull's own Integer() truncates, and so does TradingView's ta.hma (measured, closedTable "
                   "_functions_hull). UCT is Hull's: for an odd n the StockCharts line differs.",
    },
    "alma": {
        "engine": "ast_interpret._alma_col / interpret.js almaCol (alma(source, n, offset, sigma))",
        "url": "https://www.tradingview.com/support/solutions/43000594683/",
        "says": "a weighted sum over the window with Gaussian weights peaking at the offset (default 0.85) and of a "
                "width set by sigma (default 6), divided by the sum of the weights; window 9",
        "differs": "the page gives no arithmetic; the engine's is TradingView's published pine_alma (peak at offset "
                   "x (window - 1) bars from the oldest bar, width window / sigma), measured against TradingView "
                   "(ast_interpret._alma_col). A peak floored to a whole bar is a different line (the CONTROL below).",
    },
    "cci": {
        "engine": "indicator_compute.compute_cci_raw (cci(high, low, close, n))",
        "url": f"{SC}/technical-indicators/commodity-channel-index-cci",
        "says": "CCI = (Typical Price - 20-period SMA of TP) / (.015 x Mean Deviation); TP = (H + L + C)/3; mean "
                "deviation = the mean of |TP - the SMA| over the period",
        "differs": "a window whose mean deviation is 0 answers 0 (the chart's own rule); the source does not say.",
    },
    "williams_r": {
        "engine": "indicator_compute.compute_williams_r_raw (williamsR(high, low, close, n))",
        "url": f"{SC}/technical-indicators/williams-r",
        "says": "%R = (Highest High - Close)/(Highest High - Lowest Low) * -100, default 14 periods",
        "differs": "a window with no range answers 0; the source does not say.",
    },
    "mfi": {
        "engine": "indicator_compute.compute_mfi_raw (mfi(high, low, close, volume, n))",
        "url": f"{SC}/technical-indicators/money-flow-index-mfi",
        "says": "TP = (H + L + C)/3; raw money flow = TP x volume, positive when TP rises, negative when it falls, "
                "not used when TP is unchanged; MFI = 100 - 100/(1 + 14-period positive / 14-period negative)",
        "differs": "Pine's ta.mfi counts bar 0's flow on both sides, so its first value is one bar earlier "
                   "(mfiPine, reached only from pasted Pine); from bar n on the two agree.",
    },
    "parabolic_sar": {
        "engine": "call_expansions.sar_trees (sar(step, maxStep) / sarDirection)",
        "url": f"{SC}/technical-overlays/parabolic-sar",
        "says": "rising SAR = prior SAR + prior AF x (prior EP - prior SAR), never above the prior two lows; falling "
                "the mirror, never below the prior two highs; AF starts at .02, steps .02 at each new extreme, "
                "maximum .20; it stops and reverses when price breaks it (Wilder)",
        "differs": "the formula function re-seeds over 400 bars (measured equal to the full-history SAR on 1,039,563 "
                   "bars) and offers steps of at least 0.02 and maxima of at least 0.2; the chart's Parabolic SAR "
                   "indicator takes any setting.",
    },
    "supertrend": {
        "engine": "call_expansions.supertrend_trees (supertrend(factor, atrPeriod)); native technicalStudies.superTrend",
        "url": "https://www.tradingview.com/support/solutions/43000634738/",
        "says": "basic bands = hl2 +/- multiplier x ATR; upperBand = basicUpper < prev upper or prev close > prev "
                "upper ? basicUpper : prev upper (lower the mirror); trend is down until the ATR exists, then flips "
                "when the close crosses the active band; the line is the lower band in an up-trend, else the upper "
                "(Olivier Seban)",
        "differs": "the formula function reads Pine's ATR (bar 0's true range is high - low); the native SuperTrend "
                   "reads Wilder's ATR (true range from bar 1), so its first values sit one bar later and differ "
                   "until the ATR seeds converge.",
    },
    "keltner": {
        "engine": "native technicalStudies.keltner; formula call_expansions kcUpper/kcMiddle/kcLower",
        "url": f"{SC}/technical-overlays/keltner-channels",
        "says": "Middle Line: 20-day EMA; Upper: 20-day EMA + (2 x ATR(10)); Lower: 20-day EMA - (2 x ATR(10)) "
                "(Linda Raschke's version; Chester Keltner's 1960 original was a 10-day SMA of the typical price "
                "with a 10-day SMA of the range)",
        "differs": "the native Keltner IS StockCharts' (EMA 20, Wilder ATR 10, 2x). The formula functions kcUpper / "
                   "kcLower are Pine's ta.kc: EMA(source, n) +/- mult x EMA(true range, n), ONE length for both.",
    },
    "donchian": {
        "engine": "indicator_compute.compute_donchian_raw (donchianUpper/Middle/Lower(high, low, n))",
        "url": "https://www.tradingview.com/support/solutions/43000502253/",
        "says": "upper = the highest high of the period, lower = the lowest low, the basis = their average "
                "(Richard Donchian)",
        "differs": "none known.",
    },
    "bollinger_percent_b": {
        "engine": "native technicalStudies.bollingerDerived.percentB; formula (close - bbLower) / (bbUpper - bbLower)",
        "url": f"{SC}/technical-indicators/b-indicator",
        "says": "%B = (Price - Lower Band)/(Upper Band - Lower Band); the bands are a 20-period SMA +/- 2 standard "
                "deviations",
        "differs": "the standard deviation is the population one (divide by n), Bollinger's; a zero-width band has "
                   "no %B.",
    },
    "bollinger_bandwidth": {
        "engine": "native technicalStudies.bollingerDerived.bandwidth; formula bbw(source, n, mult)",
        "url": f"{SC}/technical-indicators/bollinger-bandwidth",
        "says": "( (Upper Band - Lower Band) / Middle Band) * 100",
        "differs": "some vendors plot the bare ratio (no x 100); UCT plots StockCharts' percent, as TradingView's "
                   "ta.bbw does (measured, closedTable _functions_vendor_parity_resolutions).",
    },
    "anchored_vwap": {
        "engine": "indicator_compute.compute_avwap_raw (avwap(anchorEpoch))",
        "url": f"{SC}/technical-overlays/volume-weighted-average-price-vwap",
        "says": "typical price (H+L+C)/3 x volume, a running total of it, divided by the running total of volume; "
                "the anchored VWAP is the same formula started at a bar the chartist chooses",
        "differs": "a bar more than 960 bars past the anchor is not computed (the declared window).",
    },
    "atr_percent": {
        "engine": "native technicalStudies.atrPercent; Screener twin chart_twins atr_pct "
                  "(atr(high, low, close, 14) / close * 100)",
        "url": "https://ta-lib.org/functions/natr.html",
        "says": "NATR = ATR / close x 100 (TA-Lib's Normalized ATR); ATR per StockCharts: TR = the greatest of H - L, "
                "|H - prior close|, |L - prior close|; the first ATR is the mean of the first 14 TR, then "
                "(prior ATR x 13 + TR) / 14",
        "differs": "none: Wilder's ATR, true range from the second bar.",
    },
    "balance_of_power": {
        "engine": "native technicalStudies.balanceOfPower; formula bop(n)",
        "url": f"{SC}/technical-indicators/balance-of-power-bop",
        "says": "BOP = (Close - Open) / (High - Low), typically smoothed; Livshin (S&C, August 2001) recommends a "
                "14-period SMA",
        "differs": "TradingView's built-in plots the raw ratio (smoothing 1 here); a bar with no range is 0 in the "
                   "native study and a hole in bop(n).",
    },
    "ma_envelope": {
        "engine": "native technicalStudies.envelope",
        "url": f"{SC}/technical-overlays/moving-average-envelopes",
        "says": "Upper Envelope: 20-day SMA + (20-day SMA x .025); Lower Envelope: 20-day SMA - (20-day SMA x .025); "
                "default (20, 2.5)",
        "differs": "none.",
    },
    "chaikin_oscillator": {
        "engine": "native technicalStudies.chaikinOscillator",
        "url": f"{SC}/technical-indicators/chaikin-oscillator",
        "says": "Money Flow Multiplier = [(Close - Low) - (High - Close)] /(High - Low); Money Flow Volume = it x "
                "volume; ADL = previous ADL + money flow volume; Chaikin Oscillator = (3-day EMA of ADL) - (10-day "
                "EMA of ADL)",
        "differs": "the ADL starts from the first loaded bar (its level depends on the history loaded; the "
                   "oscillator, a difference of two averages of it, settles within a few dozen bars).",
    },
    "historical_volatility": {
        "engine": "native technicalStudies.historicalVolatility",
        "url": "https://macroption.com/historical-volatility-calculation",
        "says": "the returns are ln(close / prior close); their SAMPLE standard deviation (divide by n - 1), "
                "annualised by the square root of 252 trading days, in percent",
        "differs": "vendors annualise differently (365 calendar days is common in scripts); UCT uses 252 trading "
                   "sessions on daily bars (52 weekly, 12 monthly), from the bars' own spacing.",
    },
    "uct_rs_line": {
        "engine": "indicator_compute.compute_rs_line_raw / relative_strength.rs_line (UCT built-in rsLine)",
        "url": "docs (house definition): api/services/indicator_compute.py::compute_rs_line_raw",
        "says": "UCT's RS line: this symbol's close divided by SPY's close at the same bar; its average is the 21 "
                "EMA of that ratio (relative_strength.DEFAULT_MA_LENGTH)",
        "differs": "a house line (IBD's page, the usual citation, refuses automated reads): joined by bar time, never "
                   "by index, so a missing benchmark bar is a gap on that bar alone.",
    },
    "mansfield_rs": {
        "engine": "relative_strength.mansfield_column (Screener mansfield) and chart_twins._mansfield (the chart's)",
        "url": "docs (house definition): api/services/relative_strength.py::mansfield_column",
        "says": "UCT's house definition, after Stan Weinstein / Mansfield: RP = price / SPY x 100; "
                "MRS = (RP / SMA(RP, n) - 1) x 100, n = 52 on weekly bars and 200 on daily",
        "differs": "a HOUSE term (the library holds no second formula for it): Weinstein's 52 weeks read as 200 daily "
                   "sessions.",
    },
}


# ═══ independent calculations (plain lists, NaN where there is no value) ═════════════════════════════════════════════

def col(bars, k):
    return [b[k] for b in bars]


def sma(xs, n):
    out = []
    for i in range(len(xs)):
        w = xs[i - n + 1:i + 1] if i >= n - 1 else []
        out.append(sum(w) / n if len(w) == n and all(ok(v) for v in w) else NAN)
    return out


def ema(xs, n):
    """alpha = 2 / (n + 1), started from the simple average of the first n known values in a row."""
    out, prev, run = [], None, []
    a = 2.0 / (n + 1)
    for v in xs:
        if not ok(v):
            prev, run = None, []
            out.append(NAN)
            continue
        if prev is None:
            run.append(v)
            if len(run) == n:
                prev = sum(run) / n
            out.append(NAN if prev is None else prev)
        else:
            prev = prev + a * (v - prev)
            out.append(prev)
    return out


def wilder(xs, n):
    """Wilder's average: the simple mean of the first n known values, then (prev x (n - 1) + x) / n."""
    out, prev, run = [], None, []
    for v in xs:
        if not ok(v):
            out.append(NAN if prev is None else prev)
            continue
        if prev is None:
            run.append(v)
            if len(run) == n:
                prev = sum(run) / n
            out.append(NAN if prev is None else prev)
        else:
            prev = (prev * (n - 1) + v) / n
            out.append(prev)
    return out


def wma(xs, n):
    out, denom = [], n * (n + 1) / 2
    for i in range(len(xs)):
        w = xs[i - n + 1:i + 1] if i >= n - 1 else []
        out.append(sum(w[k] * (k + 1) for k in range(n)) / denom if len(w) == n and all(ok(v) for v in w) else NAN)
    return out


def pstdev(xs, n):
    out = []
    for i in range(len(xs)):
        w = xs[i - n + 1:i + 1] if i >= n - 1 else []
        if len(w) == n and all(ok(v) for v in w):
            m = sum(w) / n
            out.append(math.sqrt(sum((v - m) ** 2 for v in w) / n))
        else:
            out.append(NAN)
    return out


def true_range(bars, first="none"):
    """The greatest of H - L, |H - prior close|, |L - prior close|. Bar 0 has no prior close: NaN (Wilder's ATR, from
    the second bar) or H - L (Pine's ta.tr(true))."""
    out = [bars[0]["h"] - bars[0]["l"] if first == "hl" else NAN]
    for i in range(1, len(bars)):
        h, lo, pc = bars[i]["h"], bars[i]["l"], bars[i - 1]["c"]
        out.append(max(h - lo, abs(h - pc), abs(lo - pc)))
    return out


def hull(xs, n):
    half, root = int(n / 2), int(math.sqrt(n))         # Hull's Integer(): a whole number by truncation
    a, b = wma(xs, half), wma(xs, n)
    return wma([2 * p - q if ok(p) and ok(q) else NAN for p, q in zip(a, b)], root)


def alma(xs, n, offset, sigma):
    m, s = offset * (n - 1), n / sigma
    w = [math.exp(-((k - m) ** 2) / (2 * s * s)) for k in range(n)]      # k = 0 is the OLDEST bar of the window
    out = []
    for i in range(len(xs)):
        win = xs[i - n + 1:i + 1] if i >= n - 1 else []
        out.append(sum(x * wk for x, wk in zip(win, w)) / sum(w) if len(win) == n else NAN)
    return out


def cci(bars, n):
    tp = [(b["h"] + b["l"] + b["c"]) / 3 for b in bars]
    out = []
    for i in range(len(bars)):
        if i < n - 1:
            out.append(NAN)
            continue
        win = tp[i - n + 1:i + 1]
        avg = sum(win) / n
        md = sum(abs(t - avg) for t in win) / n
        out.append((tp[i] - avg) / (0.015 * md) if md else 0.0)
    return out


def williams_r(bars, n):
    out = []
    for i in range(len(bars)):
        if i < n - 1:
            out.append(NAN)
            continue
        hh = max(b["h"] for b in bars[i - n + 1:i + 1])
        ll = min(b["l"] for b in bars[i - n + 1:i + 1])
        out.append((hh - bars[i]["c"]) / (hh - ll) * -100 if hh != ll else 0.0)
    return out


def mfi(bars, n):
    tp = [(b["h"] + b["l"] + b["c"]) / 3 for b in bars]
    pos = [NAN] + [tp[i] * bars[i]["v"] if tp[i] > tp[i - 1] else 0.0 for i in range(1, len(bars))]
    neg = [NAN] + [tp[i] * bars[i]["v"] if tp[i] < tp[i - 1] else 0.0 for i in range(1, len(bars))]
    out = []
    for i in range(len(bars)):
        if i < n:
            out.append(NAN)
            continue
        p, q = sum(pos[i - n + 1:i + 1]), sum(neg[i - n + 1:i + 1])
        out.append(100.0 if q == 0 else 100 - 100 / (1 + p / q))
    return out


def parabolic_sar(bars, step=0.02, top=0.2):
    """Wilder's Parabolic SAR as StockCharts states it. Started on bar 1 from the direction of its close; compared only
    far past the start, where every state is set by the bars since the last reversal."""
    n = len(bars)
    H, L, C = col(bars, "h"), col(bars, "l"), col(bars, "c")
    value, trend_out = [NAN] * n, [NAN] * n
    up = C[1] > C[0]
    sar, ep, af = (L[1], H[1], step) if up else (H[1], L[1], step)
    for i in range(2, n):
        if up:
            stop = min(sar + af * (ep - sar), L[i - 1], L[i - 2])
            if L[i] < stop:                                   # broken: stop and reverse at the extreme point
                up, sar, ep, af = False, ep, L[i], step
            else:
                sar = stop
                if H[i] > ep:
                    ep, af = H[i], min(af + step, top)
        else:
            stop = max(sar - af * (sar - ep), H[i - 1], H[i - 2])
            if H[i] > stop:
                up, sar, ep, af = True, ep, H[i], step
            else:
                sar = stop
                if L[i] < ep:
                    ep, af = L[i], min(af + step, top)
        value[i], trend_out[i] = sar, (1.0 if up else -1.0)
    return value, trend_out


def supertrend(bars, factor, n, atr_first="hl", start_down_sign=1):
    """TradingView's published SuperTrend. ``atr_first``: "hl" = Pine's ATR (bar 0's TR is H - L, Wilder-smoothed);
    "none" = Wilder's own (TR from bar 1). Returns (line, direction) with direction +1 DOWN / -1 UP (Pine's sign)."""
    atr = wilder(true_range(bars, atr_first), n)
    line, direction = [NAN] * len(bars), [NAN] * len(bars)
    upper = lower = None
    d = None
    for i, b in enumerate(bars):
        if not ok(atr[i]):
            continue
        mid = (b["h"] + b["l"]) / 2
        bu, bl = mid + factor * atr[i], mid - factor * atr[i]
        pc = bars[i - 1]["c"] if i else NAN
        nu = bu if upper is None or bu < upper or pc > upper else upper
        nl = bl if lower is None or bl > lower or pc < lower else lower
        if d is None:
            d = 1                                             # down until the ATR exists
        elif d == 1:                                          # the line was the upper band
            d = -1 if b["c"] > nu else 1
        else:
            d = 1 if b["c"] < nl else -1
        upper, lower = nu, nl
        line[i], direction[i] = (lower if d == -1 else upper), float(d)
    return line, direction


def vwap_from(bars, start):
    out, pv, vv = [], 0.0, 0.0
    for i, b in enumerate(bars):
        if i < start:
            out.append(NAN)
            continue
        pv += (b["h"] + b["l"] + b["c"]) / 3 * b["v"]
        vv += b["v"]
        out.append(pv / vv)
    return out


# ═══ 1. the formula functions, evaluated by the engine ═══════════════════════════════════════════════════════════════

S = lambda n: {"type": "series", "name": n}  # noqa: E731
N = lambda v: {"type": "num", "value": v}  # noqa: E731


def call(name, *args):
    return {"type": "call", "name": name, "args": list(args)}


def op(name, *args):
    return {"type": "op", "name": name, "args": list(args)}


HLC = (S("high"), S("low"), S("close"))
BARS = _walk(7)
LONG = _walk(7, n=1250)                 # SuperTrend and SAR re-seed over 200/400 bars: their last 300 need a longer walk
SPY = _walk(11, vol=0.008, gaps=False)


def _bb(sign, n=20, k=2):
    return call("bbUpper" if sign == "+" else "bbLower", S("close"), N(n), N(k))


def _ref_bb(bars, sign, n=20, k=2):
    m, sd = sma(col(bars, "c"), n), pstdev(col(bars, "c"), n)
    return [a + (k * s if sign == "+" else -k * s) if ok(a) else NAN for a, s in zip(m, sd)]


def _ref_kc(bars, sign, n=20, k=2):
    mid, rng = ema(col(bars, "c"), n), ema(true_range(bars), n)
    if sign == "0":
        return mid
    return [m + (k * r if sign == "+" else -k * r) if ok(m) and ok(r) else NAN for m, r in zip(mid, rng)]


def _percent_b(bars):
    up, lo = _ref_bb(bars, "+"), _ref_bb(bars, "-")
    return [(b["c"] - lw) / (u - lw) if ok(u) and u != lw else NAN for b, u, lw in zip(bars, up, lo)]


def _bandwidth(bars, n=20, k=2):
    m, sd = sma(col(bars, "c"), n), pstdev(col(bars, "c"), n)
    return [100 * (2 * k * s) / a if ok(a) and a else NAN for a, s in zip(m, sd)]


def _atr_pct(bars, n=14):
    a = wilder(true_range(bars), n)
    return [100 * x / b["c"] if ok(x) else NAN for x, b in zip(a, bars)]


def _bop(bars, n=14):
    raw = [(b["c"] - b["o"]) / (b["h"] - b["l"]) if b["h"] != b["l"] else NAN for b in bars]
    return sma(raw, n)


def _mansfield(bars, spy, n=200):
    at = {b["t"]: b["c"] for b in spy}
    rp = [b["c"] / at[b["t"]] * 100 if b["t"] in at else NAN for b in bars]
    avg = sma(rp, n)
    return [(p / m - 1) * 100 if ok(m) else NAN for p, m in zip(rp, avg)]


#: name -> (bars, tree, reference, source key)
FORMULA_CASES = {
    "hma 9": (BARS, call("hma", S("close"), N(9)), lambda b: hull(col(b, "c"), 9), "hull"),
    "hma 14": (BARS, call("hma", S("close"), N(14)), lambda b: hull(col(b, "c"), 14), "hull"),
    "hma 21": (BARS, call("hma", S("close"), N(21)), lambda b: hull(col(b, "c"), 21), "hull"),
    "alma 9 0.85 6": (BARS, call("alma", S("close"), N(9), N(0.85), N(6)), lambda b: alma(col(b, "c"), 9, 0.85, 6),
                      "alma"),
    "alma 20 0.5 4": (BARS, call("alma", S("close"), N(20), N(0.5), N(4)), lambda b: alma(col(b, "c"), 20, 0.5, 4),
                      "alma"),
    "cci 20": (BARS, call("cci", *HLC, N(20)), lambda b: cci(b, 20), "cci"),
    "williamsR 14": (BARS, call("williamsR", *HLC, N(14)), lambda b: williams_r(b, 14), "williams_r"),
    "mfi 14": (BARS, call("mfi", *HLC, S("volume"), N(14)), lambda b: mfi(b, 14), "mfi"),
    "sar 0.02 0.2": (LONG, call("sar", N(0.02), N(0.2)), lambda b: parabolic_sar(b)[0], "parabolic_sar"),
    "sarDirection 0.02 0.2": (LONG, call("sarDirection", N(0.02), N(0.2)), lambda b: parabolic_sar(b)[1],
                              "parabolic_sar"),
    "sar 0.03 0.25": (LONG, call("sar", N(0.03), N(0.25)), lambda b: parabolic_sar(b, 0.03, 0.25)[0],
                      "parabolic_sar"),
    "supertrend 3 10": (LONG, call("supertrend", N(3), N(10)), lambda b: supertrend(b, 3, 10)[0], "supertrend"),
    "supertrendDirection 3 10": (LONG, call("supertrendDirection", N(3), N(10)), lambda b: supertrend(b, 3, 10)[1],
                                 "supertrend"),
    "kcUpper 20 2": (BARS, call("kcUpper", S("close"), N(20), N(2)), lambda b: _ref_kc(b, "+"), "keltner"),
    "kcMiddle 20": (BARS, call("kcMiddle", S("close"), N(20)), lambda b: _ref_kc(b, "0"), "keltner"),
    "kcLower 20 2": (BARS, call("kcLower", S("close"), N(20), N(2)), lambda b: _ref_kc(b, "-"), "keltner"),
    "donchianUpper 20": (BARS, call("donchianUpper", S("high"), S("low"), N(20)),
                         lambda b: [max(col(b, "h")[i - 19:i + 1]) if i >= 19 else NAN for i in range(len(b))],
                         "donchian"),
    "donchianLower 20": (BARS, call("donchianLower", S("high"), S("low"), N(20)),
                         lambda b: [min(col(b, "l")[i - 19:i + 1]) if i >= 19 else NAN for i in range(len(b))],
                         "donchian"),
    "donchianMiddle 20": (BARS, call("donchianMiddle", S("high"), S("low"), N(20)),
                          lambda b: [(max(col(b, "h")[i - 19:i + 1]) + min(col(b, "l")[i - 19:i + 1])) / 2
                                     if i >= 19 else NAN for i in range(len(b))], "donchian"),
    "percent b 20 2": (BARS, op("/", op("-", S("close"), _bb("-")), op("-", _bb("+"), _bb("-"))), _percent_b,
                       "bollinger_percent_b"),
    "bbw 20 2": (BARS, call("bbw", S("close"), N(20), N(2)), _bandwidth, "bollinger_bandwidth"),
    "atr % 14": (BARS, op("*", op("/", call("atr", *HLC, N(14)), S("close")), N(100)), _atr_pct, "atr_percent"),
    "bop 14": (BARS, call("bop", N(14)), _bop, "balance_of_power"),
}


def _run(tree, bars, ctx=None):
    expanded = call_expansions.expand_calls(tree)
    return [num(x) for x in ast_interpret.interpret(expanded, bars, {}, None, None, ctx or {"tf": "D"})]


def _agree(got, exp, label, tail=300, rel=1e-9):
    span = range(len(exp) - tail, len(exp))
    both = [i for i in span if ok(got[i]) and ok(exp[i])]
    assert len(both) >= 200, f"{label}: only {len(both)} comparable bars, the check would prove nothing"
    where = [i for i in span if ok(got[i]) != ok(exp[i])]
    assert not where, f"{label}: the two disagree about WHICH bars have a value, first at {where[:3]}"
    bad = [(i, got[i], exp[i]) for i in both if abs(got[i] - exp[i]) > rel * max(1.0, abs(exp[i]))]
    assert not bad, f"{label}: {bad[:3]}"


@pytest.mark.parametrize("case", sorted(FORMULA_CASES))
def test_a_formula_built_in_is_its_published_definition_on_every_bar(case):
    bars, tree, reference, _ = FORMULA_CASES[case]
    _agree(_run(tree, bars), reference(bars), case)


def test_anchored_vwap_from_an_instant():
    """``avwap(anchor)`` reads bar instants: the same walk with each daily bar at its UTC midnight in seconds."""
    bars = [dict(b, t=calendar.timegm(dt.date.fromisoformat(b["t"]).timetuple())) for b in BARS]
    start = 200
    got = _run(call("avwap", N(bars[start]["t"])), bars)
    exp = vwap_from(bars, start)
    span = range(start, len(bars))
    assert all(ok(got[i]) for i in span) and not any(ok(got[i]) for i in range(start))
    bad = [(i, got[i], exp[i]) for i in span if abs(got[i] - exp[i]) > 1e-9 * exp[i]]
    assert not bad, bad[:3]


def test_mansfield_and_the_rs_line_are_the_house_definition():
    """The chart's Mansfield (the Screener column's twin) and the RS line, each against the house definition."""
    from api.services.chart_twins import TWINS
    got = _run(TWINS["mansfield"], BARS, {"tf": "D", "symbols": {"SPY": SPY}})
    _agree(got, _mansfield(BARS, SPY), "mansfield twin", rel=1e-9)
    rs = relative_strength.rs_line(BARS, SPY)
    at = {b["t"]: b["c"] for b in SPY}
    assert rs == [b["c"] / at[b["t"]] if b["t"] in at else None for b in BARS]
    column = [num(x) for x in relative_strength.mansfield_column(rs, 200)]
    _agree(column, _mansfield(BARS, SPY), "mansfield column", rel=1e-9)
    ma = [num(x) for x in relative_strength.rs_moving_average(rs, 21, "EMA")]
    _agree(ma, ema([num(x) for x in rs], 21), "rs 21 ema", rel=1e-9)
    # a benchmark bar missing is a gap on THAT bar, never a shifted ratio on every later one
    short = [b for b in SPY if b["t"] != BARS[400]["t"]]
    holed = relative_strength.rs_line(BARS, short)
    assert holed[400] is None and holed[401] == rs[401]


# ═══ 2. the native studies, through the oracle the shipped JavaScript is held to ═════════════════════════════════════

ORACLE = json.loads((ROOT / "tests/fixtures/technical_library/oracle.json").read_text(encoding="utf-8"))
OB = ORACLE["bars"]
OE = ORACLE["expected"]


def _native_supertrend(bars, which):
    """The native study: Wilder's ATR (TR from bar 1), the same ratchet; ``up`` is the line while trending up."""
    line, d = supertrend(bars, 3, 10, atr_first="none")
    return [v if ok(v) and (d[i] == -1) == (which == "up") else NAN for i, v in enumerate(line)]


def _envelope(bars, part):
    m = sma(col(bars, "c"), 20)
    f = {"upper": 1.025, "middle": 1.0, "lower": 0.975}[part]
    return [x * f if ok(x) else NAN for x in m]


def _keltner_sc(bars, part):
    mid, a = ema(col(bars, "c"), 20), wilder(true_range(bars), 10)
    k = {"upper": 2, "middle": 0, "lower": -2}[part]
    return [m + k * x if ok(m) and ok(x) else NAN for m, x in zip(mid, a)]


def _chaikin_osc(bars):
    ad, run = [], 0.0
    for b in bars:
        r = b["h"] - b["l"]
        run += ((b["c"] - b["l"]) - (b["h"] - b["c"])) / r * b["v"] if r else 0.0
        ad.append(run)
    f, s = ema(ad, 3), ema(ad, 10)
    return [x - y if ok(x) and ok(y) else NAN for x, y in zip(f, s)]


def _hv(bars, n=20, per_year=252):
    lr = [NAN] + [math.log(bars[i]["c"] / bars[i - 1]["c"]) for i in range(1, len(bars))]
    out = []
    for i in range(len(bars)):
        w = lr[i - n + 1:i + 1] if i >= n else []
        if len(w) == n and all(ok(v) for v in w):
            m = sum(w) / n
            out.append(math.sqrt(sum((v - m) ** 2 for v in w) / (n - 1)) * math.sqrt(per_year) * 100)
        else:
            out.append(NAN)
    return out


def _bop_native(bars, n=14):
    return sma([(b["c"] - b["o"]) / (b["h"] - b["l"]) if b["h"] != b["l"] else 0.0 for b in bars], n)


#: oracle column -> (reference, source key, the `it(...)` in technicalStudies.oracle.test.js that holds the JS to it)
NATIVE_CASES = {
    "superTrend.up": (lambda b: _native_supertrend(b, "up"), "supertrend", "SuperTrend (10, 3)"),
    "superTrend.down": (lambda b: _native_supertrend(b, "down"), "supertrend", "SuperTrend (10, 3)"),
    "keltner.upper": (lambda b: _keltner_sc(b, "upper"), "keltner", "Keltner (20, 2, ATR 10)"),
    "keltner.middle": (lambda b: _keltner_sc(b, "middle"), "keltner", "Keltner (20, 2, ATR 10)"),
    "keltner.lower": (lambda b: _keltner_sc(b, "lower"), "keltner", "Keltner (20, 2, ATR 10)"),
    "envelope.upper": (lambda b: _envelope(b, "upper"), "ma_envelope", "MA Envelope (SMA 20, 2.5%)"),
    "envelope.middle": (lambda b: _envelope(b, "middle"), "ma_envelope", "MA Envelope (SMA 20, 2.5%)"),
    "envelope.lower": (lambda b: _envelope(b, "lower"), "ma_envelope", "MA Envelope (SMA 20, 2.5%)"),
    "percentB": (_percent_b, "bollinger_percent_b", "Bollinger %B and BandWidth (20, 2)"),
    "bandwidth": (_bandwidth, "bollinger_bandwidth", "Bollinger %B and BandWidth (20, 2)"),
    "atrPercent": (_atr_pct, "atr_percent", "ATR % (14)"),
    "balanceOfPower": (_bop_native, "balance_of_power", "Balance of Power (14)"),
    "chaikinOscillator": (_chaikin_osc, "chaikin_oscillator", "Chaikin Oscillator (3, 10)"),
    "historicalVolatility": (_hv, "historical_volatility", "Historical Volatility (20, daily"),
}


def _oracle(path):
    v = OE
    for k in path.split("."):
        v = v[k]
    return [NAN if x is None else float(x) for x in v]


@pytest.mark.parametrize("column", sorted(NATIVE_CASES))
def test_a_native_study_is_its_published_definition_through_the_oracle(column):
    reference, _, _ = NATIVE_CASES[column]
    exp, got = reference(OB), _oracle(column)
    both = [i for i in range(len(OB)) if ok(got[i]) and ok(exp[i])]
    assert len(both) >= 200, f"{column}: only {len(both)} comparable bars"
    bad = [(i, got[i], exp[i]) for i in both if abs(got[i] - exp[i]) > 1e-9 * max(1.0, abs(exp[i]))]
    assert not bad, f"{column}: {bad[:3]}"
    # and where the definition has a value the oracle does too, past the warm-up
    missing = [i for i in range(len(OB)) if ok(exp[i]) and not ok(got[i])]
    assert not missing, f"{column}: the oracle has no value at {missing[:3]}"


def test_the_javascript_is_held_to_each_of_those_oracle_columns():
    text = (ROOT / "app/src/components/chart/technicalStudies.oracle.test.js").read_text(encoding="utf-8")
    for column, (_, _, it_name) in NATIVE_CASES.items():
        assert f"it('{it_name}" in text, (column, it_name)


# ═══ 3. the census: every built-in named in the lane has a source and a value check ══════════════════════════════════

def test_every_built_in_has_a_read_source_and_a_value_check():
    checked = {v[3] for v in FORMULA_CASES.values()} | {v[1] for v in NATIVE_CASES.values()} | {
        "anchored_vwap", "uct_rs_line", "mansfield_rs"}
    assert checked == set(SOURCES), set(SOURCES) ^ checked
    for key, s in SOURCES.items():
        assert s["engine"] and s["says"] and s["differs"], key
        assert re.match(r"https://|docs \(house definition\)", s["url"]), key


def test_CONTROL_each_check_can_fail():
    """A rounded Hull window, a floored ALMA peak, a sample-deviation Bollinger, a 365-day volatility and Pine's ATR
    under the native SuperTrend are each a different line: the checks above tell them apart."""
    def differs(a, b, tail=300):
        return any(ok(x) and ok(y) and abs(x - y) > 1e-6 * max(1.0, abs(y)) for x, y in zip(a[-tail:], b[-tail:]))

    got = _run(call("hma", S("close"), N(11)), BARS)
    half, root = round(11 / 2 + 0.01), round(math.sqrt(11))          # StockCharts' nearest-whole-number reading
    c = col(BARS, "c")
    rounded = wma([2 * p - q if ok(p) and ok(q) else NAN for p, q in zip(wma(c, half), wma(c, 11))], root)
    assert differs(got, rounded) and not differs(got, hull(c, 11))
    floored = alma(c, 9, math.floor(0.85 * 8) / 8, 6)
    assert differs(_run(call("alma", S("close"), N(9), N(0.85), N(6)), BARS), floored)
    assert differs(_oracle("historicalVolatility"), _hv(OB, per_year=365), tail=500)
    assert differs(_oracle("superTrend.up"), [v if ok(v) and d == -1 else NAN for v, d in
                                              zip(*supertrend(OB, 3, 10, atr_first="hl"))], tail=600)
    sample_sd = [math.sqrt(x * x * 20 / 19) if ok(x) else NAN for x in pstdev(col(BARS, "c"), 20)]
    m = sma(col(BARS, "c"), 20)
    assert differs(_run(call("bbw", S("close"), N(20), N(2)), BARS),
                   [100 * 4 * s / a if ok(a) else NAN for a, s in zip(m, sample_sd)])
