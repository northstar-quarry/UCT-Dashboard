"""⭐ BUILT-IN GAPS (2026-12-07): the independent calculations for the TradingView built-ins the parity inventory
(`docs/indicators/builtin-parity-inventory.json`) listed as expressible in a formula but missing from the library.

Each reference is written HERE in plain Python from the definition the entry cites (`evidence.published.says`), with no
engine code and nothing copied from the entry's formula. NONE of these entries has a TradingView capture yet: each is
"reference-checked, capture pending" (the captures are listed in BUILTIN-CAPTURES-NEEDED.md) and claims nothing about
TradingView until graded. `tests/test_named_indicators_values.py` reads ``REFERENCES_BUILTIN_GAPS`` and
``OTHER_BUILTIN_GAPS`` into its own tables.

Not collected by pytest by itself (no ``test_`` prefix): it is a table, and its rails are the values file's.
"""
from __future__ import annotations

import math

from tests.named_indicators_values_l1 import NAN, col, ema, ok, sma, stdev_population, true_range, wilder, wma


def _sum(xs, n):
    return [v * n if ok(v) else NAN for v in sma(xs, n)]


def _zip(f, *cols):
    return [f(*vals) if all(ok(v) for v in vals) else NAN for vals in zip(*cols)]


# ── moving averages ──────────────────────────────────────────────────────────

def alma(bars, length=9, offset=0.85, sigma=6):
    """m = offset x (n - 1), s = n / sigma; weight i = exp(-(i - m)^2 / (2 s^2)), i = 0 the OLDEST bar of the window;
    ALMA = sum(weight x price) / sum(weight)."""
    xs, m, s = col(bars, "c"), offset * (length - 1), length / sigma
    w = [math.exp(-((i - m) ** 2) / (2 * s * s)) for i in range(length)]
    out = []
    for t in range(len(xs)):
        if t < length - 1:
            out.append(NAN)
            continue
        win = xs[t - length + 1:t + 1]
        out.append(sum(a * b for a, b in zip(w, win)) / sum(w))
    return out


def hma(bars, length=9):
    """HMA = WMA(2 x WMA(n / 2) - WMA(n), sqrt(n)), both halves floored (Pine's ta.hma)."""
    xs = col(bars, "c")
    raw = _zip(lambda a, b: 2 * a - b, wma(xs, length // 2), wma(xs, length))
    return wma(raw, int(math.floor(math.sqrt(length))))


def smma(bars, length=7):
    """The first value is the simple mean of the first n closes; then (previous x (n - 1) + close) / n."""
    return wilder(col(bars, "c"), length)


def vwma(bars, length=20):
    """sum(close x volume, n) / sum(volume, n)."""
    pv = [b["c"] * b["v"] for b in bars]
    return _zip(lambda a, b: a / b, _sum(pv, length), _sum(col(bars, "v"), length))


def _ribbon(key, default):
    def ref(bars, **kw):
        return sma(col(bars, "c"), kw.get(key, default))
    return ref


# ── median with ATR bands ────────────────────────────────────────────────────

def _nearest_rank_median(xs, n):
    out = []
    for t in range(len(xs)):
        if t < n - 1:
            out.append(NAN)
            continue
        w = sorted(xs[t - n + 1:t + 1])
        out.append(w[math.ceil(0.5 * n) - 1])
    return out


def _atr(bars, n):
    return wilder(true_range(bars), n)


def median_line(bars, length=3):
    return _nearest_rank_median([(b["h"] + b["l"]) / 2 for b in bars], length)


def median_ema(bars, length=3):
    return ema(median_line(bars, length), length)


def _median_band(sign):
    def ref(bars, length=3, atr_length=14, multiplier=2):
        return _zip(lambda m, a: m + sign * multiplier * a, median_line(bars, length), _atr(bars, atr_length))
    return ref


# ── oscillators ──────────────────────────────────────────────────────────────

def _bb(xs, n, k, sign):
    return _zip(lambda m, s: m + sign * k * s, sma(xs, n), stdev_population(xs, n))


def bbtrend(bars, short=20, long=50, multiplier=2):
    """(|lower(short) - lower(long)| - |upper(short) - upper(long)|) / middle(short) x 100."""
    xs = col(bars, "c")
    return _zip(lambda ls, ll, us, ul, m: (abs(ls - ll) - abs(us - ul)) / m * 100,
                _bb(xs, short, multiplier, -1), _bb(xs, long, multiplier, -1),
                _bb(xs, short, multiplier, 1), _bb(xs, long, multiplier, 1), sma(xs, short))


def _klinger_sv(bars):
    tp = [(b["h"] + b["l"] + b["c"]) / 3 for b in bars]
    return [NAN if i == 0 else (b["v"] if tp[i] >= tp[i - 1] else -b["v"]) for i, b in enumerate(bars)]


def klinger(bars, fast=34, slow=55):
    sv = _klinger_sv(bars)
    return _zip(lambda a, b: a - b, ema(sv, fast), ema(sv, slow))


def klinger_signal(bars, fast=34, slow=55, signal=13):
    return ema(klinger(bars, fast, slow), signal)


def pvo(bars, fast=12, slow=26):
    v = col(bars, "v")
    return _zip(lambda f, s: (f - s) / s * 100, ema(v, fast), ema(v, slow))


def pvo_signal(bars, fast=12, slow=26, signal=9):
    return ema(pvo(bars, fast, slow), signal)


def pvo_histogram(bars, fast=12, slow=26, signal=9):
    return _zip(lambda a, b: a - b, pvo(bars, fast, slow), pvo_signal(bars, fast, slow, signal))


def _rci(xs, n):
    """Spearman: time rank newest = 1, price rank highest = 1; (1 - 6 sum(d^2) / (n (n^2 - 1))) x 100."""
    out = []
    for t in range(len(xs)):
        if t < n - 1:
            out.append(NAN)
            continue
        win = xs[t - n + 1:t + 1][::-1]                      # newest first: time rank k + 1
        order = sorted(range(n), key=lambda k: -win[k])
        prank = [0] * n
        for r, k in enumerate(order):
            prank[k] = r + 1
        d2 = sum((k + 1 - prank[k]) ** 2 for k in range(n))
        out.append((1 - 6 * d2 / (n * (n * n - 1))) * 100)
    return out


def _rci_of(key, default):
    def ref(bars, **kw):
        return _rci(col(bars, "c"), kw.get(key, default))
    return ref


def _change(bars):
    c = col(bars, "c")
    return [NAN] + [c[i] - c[i - 1] for i in range(1, len(c))]


def smi_ergodic(bars, long=20, short=5):
    """ema(ema(change, long), short) / ema(ema(|change|, long), short): TradingView's ta.tsi, not scaled by 100."""
    ch = _change(bars)
    num = ema(ema(ch, long), short)
    den = ema(ema([abs(x) if ok(x) else NAN for x in ch], long), short)
    return _zip(lambda a, b: a / b, num, den)


def smi_ergodic_signal(bars, long=20, short=5, signal=5):
    return ema(smi_ergodic(bars, long, short), signal)


def smi_ergodic_oscillator(bars, long=20, short=5, signal=5):
    return _zip(lambda a, b: a - b, smi_ergodic(bars, long, short), smi_ergodic_signal(bars, long, short, signal))


def trend_strength(bars, length=14):
    """The Pearson correlation of the close with the bar's index over n bars."""
    xs = col(bars, "c")
    out = []
    for t in range(len(xs)):
        if t < length - 1:
            out.append(NAN)
            continue
        ys, ks = xs[t - length + 1:t + 1], list(range(t - length + 1, t + 1))
        my, mk = sum(ys) / length, sum(ks) / length
        cov = sum((y - my) * (k - mk) for y, k in zip(ys, ks))
        vy, vk = sum((y - my) ** 2 for y in ys), sum((k - mk) ** 2 for k in ks)
        out.append(cov / math.sqrt(vy * vk))
    return out


def _cci(bars, n):
    """(typical - sma(typical, n)) / (0.015 x mean |typical - sma|), typical = (H + L + C) / 3."""
    tp = [(b["h"] + b["l"] + b["c"]) / 3 for b in bars]
    out = []
    for t in range(len(tp)):
        if t < n - 1:
            out.append(NAN)
            continue
        w = tp[t - n + 1:t + 1]
        m = sum(w) / n
        md = sum(abs(x - m) for x in w) / n
        out.append(0.0 if md == 0 else (tp[t] - m) / (0.015 * md))
    return out


def _cci_of(key, default):
    def ref(bars, **kw):
        return _cci(bars, kw.get(key, default))
    return ref


REFERENCES_BUILTIN_GAPS = {
    "arnaud_legoux_moving_average": {"alma": alma},
    "hull_moving_average": {"hma": hma},
    "smoothed_moving_average": {"smma": smma},
    "volume_weighted_moving_average": {"vwma": vwma},
    "moving_average_ribbon": {"ma1": _ribbon("length1", 20), "ma2": _ribbon("length2", 50),
                              "ma3": _ribbon("length3", 100), "ma4": _ribbon("length4", 200)},
    "median_atr_bands": {"median": median_line, "median_ema": median_ema,
                         "upper": _median_band(1), "lower": _median_band(-1)},
    "bbtrend": {"bbtrend": bbtrend},
    "klinger_oscillator": {"kvo": klinger, "signal": klinger_signal},
    "percentage_volume_oscillator": {"pvo": pvo, "signal": pvo_signal, "histogram": pvo_histogram},
    "rank_correlation_index": {"rci": _rci_of("length", 10)},
    "rci_ribbon": {"short": _rci_of("short", 10), "middle": _rci_of("middle", 30), "long": _rci_of("long", 50)},
    "smi_ergodic_indicator": {"smi": smi_ergodic, "signal": smi_ergodic_signal},
    "smi_ergodic_oscillator": {"oscillator": smi_ergodic_oscillator},
    "trend_strength_index": {"tsi": trend_strength},
    "woodies_cci": {"cci": _cci_of("length", 14), "turbo": _cci_of("turbo_length", 6)},
}

OTHER_BUILTIN_GAPS = {
    "arnaud_legoux_moving_average": {"length": 15, "offset": 0.6, "sigma": 4},
    "hull_moving_average": {"length": 16},
    "smoothed_moving_average": {"length": 12},
    "volume_weighted_moving_average": {"length": 14},
    "moving_average_ribbon": {"length1": 10, "length2": 30, "length3": 60, "length4": 120},
    "median_atr_bands": {"length": 5, "atr_length": 10, "multiplier": 1.5},
    "bbtrend": {"short": 15, "long": 40, "multiplier": 1.5},
    "klinger_oscillator": {"fast": 20, "slow": 40, "signal": 9},
    "percentage_volume_oscillator": {"fast": 8, "slow": 20, "signal": 6},
    "rank_correlation_index": {"length": 14},
    "rci_ribbon": {"short": 9, "middle": 26, "long": 52},
    "smi_ergodic_indicator": {"long": 25, "short": 8, "signal": 7},
    "smi_ergodic_oscillator": {"long": 25, "short": 8, "signal": 7},
    "trend_strength_index": {"length": 20},
    "woodies_cci": {"length": 20, "turbo_length": 8},
}
