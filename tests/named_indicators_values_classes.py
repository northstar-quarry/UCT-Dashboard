"""(2026-12-11, 1,200-idea eval set A class #10: a named indicator built as a proxy) the independent calculations for
the library entries that class added: the WaveTrend Oscillator (picture-018 rebuilt it as an EMA 12/26 difference).

Each reference is written HERE in plain Python from the definition the entry cites (`evidence.published.says`), with no
engine code and nothing copied from the entry's formula. `tests/test_named_indicators_values.py` reads
``REFERENCES_CLASSES`` and ``OTHER_CLASSES`` into its own tables. Not collected by pytest by itself (no ``test_``
prefix): it is a table, and its rails are the values file's.
"""
from __future__ import annotations

from tests.named_indicators_values_l1 import NAN, ema, ok, sma


def wavetrend(bars, channel=10, average=21):
    """LazyBear: ap = hlc3; esa = ema(ap, n1); d = ema(abs(ap - esa), n1); ci = (ap - esa) / (0.015 * d);
    wt1 = ema(ci, n2)."""
    ap = [(b["h"] + b["l"] + b["c"]) / 3 for b in bars]
    esa = ema(ap, channel)
    dev = [abs(a - e) if ok(e) else NAN for a, e in zip(ap, esa)]
    d = ema(dev, channel)
    ci = [(a - e) / (0.015 * x) if ok(e) and ok(x) and x != 0 else NAN for a, e, x in zip(ap, esa, d)]
    return ema(ci, average)


def wavetrend_signal(bars, channel=10, average=21, signal=4):
    """wt2 = sma(wt1, 4)."""
    return sma(wavetrend(bars, channel, average), signal)


REFERENCES_CLASSES = {
    "wavetrend_oscillator": {"wt1": wavetrend, "wt2": wavetrend_signal},
}

OTHER_CLASSES = {
    "wavetrend_oscillator": {"channel": 9, "average": 18, "signal": 5},
}
