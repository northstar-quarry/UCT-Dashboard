"""⭐ SWEEP FIX LANE "patterns" (2026-12-02 final capability sweep): the independent calculations for the library entries
added for T104 (Heikin Ashi Trend), T106 (Smash Day Reversal), T107 (Holy Grail Setup), T109 (Darvas Box) and T257
(Kalman Filter).

Each reference is written HERE in plain Python from the definition the entry cites (`evidence.published.says`), with no
engine code and nothing copied from the entry's formula. The running values (the HA open, the Kalman state) are CARRIED
from the first bar, as the published recursion runs; the engine restarts them 300 bars back, and the values file's rails
hold the two equal on the compared bars. `tests/test_named_indicators_values.py` reads ``REFERENCES_SWEEP``,
``OTHER_SWEEP`` and ``BLANKS_SWEEP`` into its own tables.

Not collected by pytest by itself (no ``test_`` prefix): it is a table, and its rails are the values file's.
"""
from __future__ import annotations

import math

from tests.named_indicators_values_l1 import NAN, col, ema, ok


def _ha(bars):
    """HA-Close = (O + H + L + C) / 4; HA-Open = (prior HA-Open + prior HA-Close) / 2, the first (O + C) / 2."""
    hac = [(b["o"] + b["h"] + b["l"] + b["c"]) / 4 for b in bars]
    hao = []
    for i, b in enumerate(bars):
        hao.append((b["o"] + b["c"]) / 2 if i == 0 else (hao[i - 1] + hac[i - 1]) / 2)
    return hao, hac


def ha_open(bars):
    return _ha(bars)[0]


def ha_close(bars):
    return _ha(bars)[1]


def ha_strong(up):
    """A strong bull candle: HA close above HA open and no lower shadow (HA-Low, the minimum of the low, HA open and HA
    close, IS the HA open). The bear candle mirrors it with HA-High."""
    def ref(bars):
        hao, hac = _ha(bars)
        out = []
        for b, o, c in zip(bars, hao, hac):
            if up:
                out.append(1.0 if c > o and min(b["l"], o, c) == o else 0.0)
            else:
                out.append(1.0 if c < o and max(b["h"], o, c) == o else 0.0)
        return out
    return ref


def smash(up):
    """Williams: a smash day closes below the prior day's low (buy side); the signal is the NEXT bar renewing the smash
    day's high. The sell side mirrors it."""
    def ref(bars):
        out = [0.0, 0.0]
        for i in range(2, len(bars)):
            s, prior, now = bars[i - 1], bars[i - 2], bars[i]
            hit = (s["c"] < prior["l"] and now["h"] > s["h"]) if up else (s["c"] > prior["h"] and now["l"] < s["l"])
            out.append(1.0 if hit else 0.0)
        return out
    return ref


def holy_grail(up):
    """Raschke & Connors: ADX(14) above 30; price retraces to the 20 EMA (the first bar whose low reaches it, from above);
    the signal is the next bar taking out that touch bar's high. The short mirrors it."""
    def ref(bars, adx_length=14, level=30, ema_length=20):
        from tests.test_named_indicators_values import adx_line    # (lazy: that file imports this one)
        a, e = adx_line(bars, adx_length), ema(col(bars, "c"), ema_length)
        h, l = col(bars, "h"), col(bars, "l")
        out = []
        for i in range(len(bars)):
            if i < 2 or not (ok(a[i - 1]) and ok(e[i - 1]) and ok(e[i - 2])):
                out.append(0.0)
                continue
            if up:
                touch = l[i - 1] <= e[i - 1] and l[i - 2] > e[i - 2]
                hit = a[i - 1] > level and touch and h[i] > h[i - 1]
            else:
                touch = h[i - 1] >= e[i - 1] and h[i - 2] < e[i - 2]
                hit = a[i - 1] > level and touch and l[i] < l[i - 1]
            out.append(1.0 if hit else 0.0)
        return out
    return ref


def _darvas_tops(bars, lookback):
    """{confirming bar: the top}: a high that is the highest of the `lookback` bars ending with it (a new high) and that
    the three bars after it all stay below; known on the third of them."""
    h = col(bars, "h")
    tops = {}
    for t in range(3, len(bars)):
        k = t - 3
        if k - lookback + 1 < 0:
            continue
        if h[k] >= max(h[k - lookback + 1:k + 1]) and h[k] > max(h[k + 1:t + 1]):
            tops[t] = h[k]
    return tops


def darvas_top(bars, lookback=252):
    tops, out, last = _darvas_tops(bars, lookback), [], NAN
    for t in range(len(bars)):
        last = tops.get(t, last)
        out.append(last)
    return out


def darvas_bottom(bars, lookback=252):
    """The lowest low since the top's own bar, shown once the three latest bars all stay above it (three days with no
    new lowest low); blank before that."""
    tops, low = _darvas_tops(bars, lookback), col(bars, "l")
    out, event = [], None
    for t in range(len(bars)):
        if t in tops:
            event = t
        if event is None or t < 2:
            out.append(NAN)
            continue
        since = min(low[event - 3:t + 1])
        out.append(since if min(low[t - 2:t + 1]) > since else NAN)
    return out


def kalman(bars, q=0.01, r=1.0):
    """The textbook one-dimensional Kalman filter of the close (F = H = 1), carried from the first bar: predict
    P = P + Q; K = P / (P + R); x = x + K (z - x); P = (1 - K) P. Started at x = the first close, P = R."""
    c = col(bars, "c")
    out, x, p = [], None, r
    for z in c:
        if x is None:
            x = z
            out.append(x)
            continue
        p = p + q
        k = p / (p + r)
        x = x + k * (z - x)
        p = (1 - k) * p
        out.append(x)
    return out


def twiggs_money_flow(bars, length=21):
    """(2026-12-03 regression re-check, T046) Colin Twiggs: TRH = max(high, prior close), TRL = min(low, prior close);
    AD = ((close - TRL) - (TRH - close)) / (TRH - TRL) x volume (0 on a bar with no true range); TMF = the Wilder sum of
    AD over the Wilder sum of volume (each day: the running sum x (n - 1) / n plus the day's value), started as the
    plain sum of the first n days. Written from the cited page's steps, with no engine code."""
    ad, vol = [], []
    for i, b in enumerate(bars):
        if i == 0:
            ad.append(NAN)
            vol.append(NAN)
            continue
        trh, trl = max(b["h"], bars[i - 1]["c"]), min(b["l"], bars[i - 1]["c"])
        ad.append(0.0 if trh == trl else ((b["c"] - trl) - (trh - b["c"])) / (trh - trl) * b["v"])
        vol.append(b["v"])

    def wilder_sum(xs):
        out, run, seen = [], None, []
        for x in xs:
            if not ok(x):
                out.append(NAN if run is None else run)
                continue
            if run is None:
                seen.append(x)
                if len(seen) == length:
                    run = sum(seen)
            else:
                run = run * (length - 1) / length + x
            out.append(NAN if run is None else run)
        return out

    a, v = wilder_sum(ad), wilder_sum(vol)
    return [x / y if ok(x) and ok(y) and y != 0 else NAN for x, y in zip(a, v)]


# ── (2026-12-03, checked smoothing recipes) six catalogue-only names, each from its originator's definition ──────────
#: The running values (FRAMA, the SuperSmoother) restart this many bars back on every bar, as each entry's text says.
RESTART = 300


def _midpoints(bars):
    return [(b["h"] + b["l"]) / 2 for b in bars]


def _frama_alphas(bars, half):
    """John Ehlers, 'FRAMA - Fractal Adaptive Moving Average' (mesasoftware.com/papers/FRAMA.pdf), with N = 2 x half:
    N1 = (highest high - lowest low) of the newest N/2 bars / (N/2), N2 the same of the N/2 bars before them, N3 the
    same of all N bars / N; Dimen = (log(N1 + N2) - log(N3)) / log(2) when all three are above 0, else its last value;
    alpha = exp(-4.6 x (Dimen - 1)), floored at 0.01 and capped at 1. Loops over the bars, as his code does."""
    h, lo = col(bars, "h"), col(bars, "l")
    n = 2 * half
    alphas, dimen = [], None
    for j in range(len(bars)):
        if j < n - 1:
            alphas.append(NAN)
            continue
        new_h, new_l = max(h[j - half + 1:j + 1]), min(lo[j - half + 1:j + 1])
        old_h, old_l = max(h[j - n + 1:j - half + 1]), min(lo[j - n + 1:j - half + 1])
        n1, n2 = (new_h - new_l) / half, (old_h - old_l) / half
        n3 = (max(h[j - n + 1:j + 1]) - min(lo[j - n + 1:j + 1])) / n
        if n1 > 0 and n2 > 0 and n3 > 0:
            dimen = (math.log(n1 + n2) - math.log(n3)) / math.log(2)
        if dimen is None:
            alphas.append(NAN)
            continue
        alphas.append(min(max(math.exp(-4.6 * (dimen - 1)), 0.01), 1.0))
    return alphas


def frama(bars, half=8):
    """Filt = alpha x price + (1 - alpha) x previous Filt, price the bar's midpoint; started from the midpoint
    ``RESTART`` bars back on every bar (the entry's restart, where Ehlers starts at the chart's first bars)."""
    price, alpha = _midpoints(bars), _frama_alphas(bars, half)
    out = []
    for i in range(len(bars)):
        if i < RESTART:
            out.append(NAN)
            continue
        filt = price[i - RESTART]
        for j in range(i - RESTART + 1, i + 1):
            filt = alpha[j] * price[j] + (1 - alpha[j]) * filt if ok(alpha[j]) and ok(filt) else NAN
        out.append(filt)
    return out


def super_smoother(bars, length=10):
    """John Ehlers' SuperSmoother ('Predictive Indicators', Code Listing 1): a1 = exp(-1.414 x 3.14159 / period);
    b1 = 2 x a1 x cos(1.414 x 180 / period, in DEGREES); c2 = b1; c3 = -a1^2; c1 = 1 - c2 - c3;
    Filt = c1 x (close + close[1]) / 2 + c2 x Filt[1] + c3 x Filt[2]. Restarted from the close ``RESTART`` bars back."""
    c = col(bars, "c")
    a1 = math.exp(-1.414 * 3.14159 / length)
    b1 = 2 * a1 * math.cos(math.radians(1.414 * 180 / length))
    c2, c3 = b1, -a1 * a1
    c1 = 1 - c2 - c3
    out = []
    for i in range(len(bars)):
        if i < RESTART:
            out.append(NAN)
            continue
        f1 = f2 = c[i - RESTART]
        for j in range(i - RESTART + 1, i + 1):
            f1, f2 = c1 * (c[j] + c[j - 1]) / 2 + c2 * f1 + c3 * f2, f1
        out.append(f1)
    return out


def _impulse_parts(bars, ema_length, fast, slow, signal):
    """Alexander Elder's Impulse System: the 13-bar EMA and the MACD-Histogram of MACD(12, 26, 9), every one an EMA."""
    c = col(bars, "c")
    trend = ema(c, ema_length)
    f, s = ema(c, fast), ema(c, slow)
    line = [a - b if ok(a) and ok(b) else NAN for a, b in zip(f, s)]
    sig = ema(line, signal)
    hist = [a - b if ok(a) and ok(b) else NAN for a, b in zip(line, sig)]
    return trend, hist


def impulse(colour):
    """Green: the EMA AND the histogram both above the bar before (strictly); red: both below; blue: neither."""
    def ref(bars, ema_length=13, fast=12, slow=26, signal=9):
        trend, hist = _impulse_parts(bars, ema_length, fast, slow, signal)
        out = [NAN]
        for i in range(1, len(bars)):
            vals = (trend[i], trend[i - 1], hist[i], hist[i - 1])
            if not all(ok(v) for v in vals):
                out.append(NAN)
                continue
            green = trend[i] > trend[i - 1] and hist[i] > hist[i - 1]
            red = trend[i] < trend[i - 1] and hist[i] < hist[i - 1]
            out.append(float(green if colour == "green" else red if colour == "red" else not (green or red)))
        return out
    return ref


def smma(xs, n):
    """Bill Williams' smoothed moving average (MetaQuotes' SMMA): the simple average of the first N values, then
    (previous SMMA x (N - 1) + this value) / N."""
    out, prev, seen = [], None, []
    for x in xs:
        if prev is None:
            seen.append(x)
            if len(seen) == n:
                prev = sum(seen) / n
        else:
            prev = (prev * (n - 1) + x) / n
        out.append(NAN if prev is None else prev)
    return out


def _shifted(xs, k):
    """A line drawn k bars forward: on each bar, the value worked out k bars before."""
    return [NAN] * k + xs[:len(xs) - k]


def _alligator(bars, length, shift):
    return _shifted(smma(_midpoints(bars), length), shift)


def alligator_jaw(bars, jaw_length=13, jaw_shift=8, **_others):
    return _alligator(bars, jaw_length, jaw_shift)


def alligator_teeth(bars, teeth_length=8, teeth_shift=5, **_others):
    return _alligator(bars, teeth_length, teeth_shift)


def alligator_lips(bars, lips_length=5, lips_shift=3, **_others):
    return _alligator(bars, lips_length, lips_shift)


def gator_upper(bars, jaw_length=13, jaw_shift=8, teeth_length=8, teeth_shift=5, **_others):
    jaw, teeth = _alligator(bars, jaw_length, jaw_shift), _alligator(bars, teeth_length, teeth_shift)
    return [abs(a - b) if ok(a) and ok(b) else NAN for a, b in zip(jaw, teeth)]


def gator_lower(bars, teeth_length=8, teeth_shift=5, lips_length=5, lips_shift=3, **_others):
    teeth, lips = _alligator(bars, teeth_length, teeth_shift), _alligator(bars, lips_length, lips_shift)
    return [-abs(a - b) if ok(a) and ok(b) else NAN for a, b in zip(teeth, lips)]


def market_facilitation_index(bars):
    """Bill Williams: (high - low) / volume, unscaled."""
    return [(b["h"] - b["l"]) / b["v"] if b["v"] else NAN for b in bars]


REFERENCES_SWEEP = {
    "heikin_ashi_trend": {"ha_open": ha_open, "ha_close": ha_close, "strong_bull": ha_strong(True),
                          "strong_bear": ha_strong(False)},
    "smash_day_reversal": {"buy": smash(True), "sell": smash(False)},
    "holy_grail_setup": {"buy": holy_grail(True), "sell": holy_grail(False)},
    "darvas_box": {"top": darvas_top, "bottom": darvas_bottom},
    "kalman_filter": {"kalman": kalman},
    # (2026-12-03 regression re-check, T046) Twiggs' Wilder smoothing, never a 21-bar EMA
    "twiggs_money_flow": {"tmf": twiggs_money_flow},
    # (2026-12-03, checked smoothing recipes) each fixes a smoothing or a formula a model gets wrong from memory
    "fractal_adaptive_moving_average": {"frama": frama},
    "super_smoother": {"filter": super_smoother},
    "elder_impulse_system": {"green": impulse("green"), "red": impulse("red"), "blue": impulse("blue")},
    "williams_alligator": {"jaw": alligator_jaw, "teeth": alligator_teeth, "lips": alligator_lips},
    "gator_oscillator": {"upper": gator_upper, "lower": gator_lower},
    "market_facilitation_index": {"mfi": market_facilitation_index},
}

OTHER_SWEEP = {
    "heikin_ashi_trend": {},
    "smash_day_reversal": {},
    "holy_grail_setup": {"adx_length": 10, "level": 15, "ema_length": 10},
    "darvas_box": {"lookback": 20},
    "kalman_filter": {"q": 0.05, "r": 0.5},
    "twiggs_money_flow": {"length": 14},
    "fractal_adaptive_moving_average": {"half": 10},
    "super_smoother": {"length": 20},
    "elder_impulse_system": {"ema_length": 21, "fast": 8, "slow": 21, "signal": 5},
    "williams_alligator": {"jaw_length": 21, "jaw_shift": 13, "teeth_length": 13, "teeth_shift": 8, "lips_length": 8,
                           "lips_shift": 5},
    "gator_oscillator": {"jaw_length": 21, "jaw_shift": 13, "teeth_length": 13, "teeth_shift": 8, "lips_length": 8,
                         "lips_shift": 5},
    "market_facilitation_index": {},
}

#: The outputs that are BLANK on some compared bars by definition (a Darvas bottom before three bars have held above it):
#: there the engine must be blank too, and the rails still require enough valued bars to compare.
BLANKS_SWEEP = {("darvas_box", "bottom")}


def is_blank(v):
    return v is None or (isinstance(v, float) and math.isnan(v))
