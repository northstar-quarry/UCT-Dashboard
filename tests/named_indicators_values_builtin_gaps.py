"""⭐ BUILT-IN GAPS (2026-12-07): the independent calculations for the TradingView built-ins the parity inventory
(`docs/indicators/builtin-parity-inventory.json`) listed as expressible in a formula but missing from the library.

Each reference is written HERE in plain Python from the definition the entry cites (`evidence.published.says`), with no
engine code and nothing copied from the entry's formula. All six were graded EQUAL against
TradingView's built-ins on 2026-12-08 (capture builtin5-2026-12-08, docs/indicators/evidence/2026-12-08-builtin5/). `tests/test_named_indicators_values.py` reads ``REFERENCES_BUILTIN_GAPS`` and
``OTHER_BUILTIN_GAPS`` into its own tables.

Not collected by pytest by itself (no ``test_`` prefix): it is a table, and its rails are the values file's.
"""
from __future__ import annotations

import math

from tests.named_indicators_values_l1 import NAN, col, ema, ok, sma, stdev_population, true_range, wilder


def _zip(f, *cols):
    return [f(*vals) if all(ok(v) for v in vals) else NAN for vals in zip(*cols)]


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


def _true_range_first_bar_range(bars):
    """TradingView's ``ta.tr(true)``, which its ``ta.atr`` smooths: on the first bar (no prior close) the true range is
    high - low, not empty. The Median built-in's bands are ``ta.atr``; capture builtin5-2026-12-08 settled it (with the
    first bar empty the ATR seeds a bar later and the bands differed from TradingView's for about 200 bars)."""
    return [bars[0]["h"] - bars[0]["l"]] + true_range(bars)[1:]


def _atr(bars, n):
    return wilder(_true_range_first_bar_range(bars), n)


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
    tp = [b["h"] + b["l"] + b["c"] for b in bars]          # the typical price x 3: only its rise is read
    return [-b["v"] if i == 0 else (b["v"] if tp[i] >= tp[i - 1] else -b["v"]) for i, b in enumerate(bars)]  # bar 0: no rise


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


REFERENCES_BUILTIN_GAPS = {
    "median_atr_bands": {"median": median_line, "median_ema": median_ema,
                         "upper": _median_band(1), "lower": _median_band(-1)},
    "bbtrend": {"bbtrend": bbtrend},
    "klinger_oscillator": {"kvo": klinger, "signal": klinger_signal},
    "percentage_volume_oscillator": {"pvo": pvo, "signal": pvo_signal, "histogram": pvo_histogram},
    "smi_ergodic_indicator": {"smi": smi_ergodic, "signal": smi_ergodic_signal},
    "smi_ergodic_oscillator": {"oscillator": smi_ergodic_oscillator},
}

OTHER_BUILTIN_GAPS = {
    "median_atr_bands": {"length": 5, "atr_length": 10, "multiplier": 1.5},
    "bbtrend": {"short": 15, "long": 40, "multiplier": 1.5},
    "klinger_oscillator": {"fast": 20, "slow": 40, "signal": 9},
    "percentage_volume_oscillator": {"fast": 8, "slow": 20, "signal": 6},
    "smi_ergodic_indicator": {"long": 25, "short": 8, "signal": 7},
    "smi_ergodic_oscillator": {"long": 25, "short": 8, "signal": 7},
}
