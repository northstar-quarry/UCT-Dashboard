"""Shared per-chart series for v5: computed once per read, read by every layer (swings, structure, gaps, levels, cycle,
setups). Bars are [{"t": "YYYY-MM-DD", "o", "h", "l", "c", "v"}] ascending, last bar = the as-of session. Nothing here
looks past the bar it describes: series[k] uses bars[0..k] only."""
from __future__ import annotations

from dataclasses import dataclass


def ema(xs, n):
    out, a, k = [], None, 2.0 / (n + 1)
    for x in xs:
        a = x if a is None else a + k * (x - a)
        out.append(a)
    return out


def sma(xs, n):
    out, s = [], 0.0
    for k, x in enumerate(xs):
        s += x
        if k >= n:
            s -= xs[k - n]
        out.append(s / n if k >= n - 1 else None)
    return out


def wilder_atr(bars, n=14):
    out, a = [], None
    for k, b in enumerate(bars):
        tr = b["h"] - b["l"] if k == 0 else max(b["h"] - b["l"], abs(b["h"] - bars[k - 1]["c"]), abs(b["l"] - bars[k - 1]["c"]))
        if a is None:
            a = tr
        elif k < n:
            a = (a * k + tr) / (k + 1)          # simple mean while warming up
        else:
            a = (a * (n - 1) + tr) / n
        out.append(max(a, 1e-9))
    return out


@dataclass
class Series:
    bars: list
    c: list
    h: list
    l: list
    o: list
    v: list
    e10: list
    e20: list
    e9: list
    s50: list
    s200: list
    atr: list
    av50: list            # 50-day average volume (None while warming up)

    @property
    def n(self):
        return len(self.bars)

    def t(self, k):
        return self.bars[k]["t"]

    def idx(self):
        return {b["t"]: k for k, b in enumerate(self.bars)}


def build(bars) -> Series:
    c = [b["c"] for b in bars]
    v = [float(b.get("v") or 0) for b in bars]
    return Series(bars=bars, c=c, h=[b["h"] for b in bars], l=[b["l"] for b in bars], o=[b["o"] for b in bars], v=v,
                  e10=ema(c, 10), e20=ema(c, 20), e9=ema(c, 9), s50=sma(c, 50), s200=sma(c, 200), atr=wilder_atr(bars),
                  av50=sma(v, 50))


SPIKE = 1.25          # a wick 25%+ past its body and past both neighbours is a bad print ...
QUIET = 0.05          # ... when the body itself stayed within 5% of the prior close


def clean(bars):
    """Drop bars without a positive open/close or with an inverted range; repair h/l to contain o/c (vendor glitches)."""
    out = []
    for b in bars:
        o, h, l, c = b.get("o"), b.get("h"), b.get("l"), b.get("c")
        if not (o and c and h and l) or o <= 0 or c <= 0:
            continue
        out.append({"t": b["t"], "o": o, "c": c, "h": max(h, o, c), "l": min(l, o, c), "v": b.get("v") or 0})
    # A lone wick far outside a quiet body AND both neighbours is a vendor print, not a trade (NVDA 2024-06-10, the split day:
    # open 120.37, close 121.79, high 195.95). Clip it to the neighbours so it cannot stretch the chart or become a level.
    for i in range(1, len(out) - 1):
        b, p, n = out[i], out[i - 1], out[i + 1]
        top, bot = max(b["o"], b["c"]), min(b["o"], b["c"])
        if abs(b["o"] / p["c"] - 1) > QUIET or abs(b["c"] / p["c"] - 1) > QUIET:
            continue                    # the body moved: an event day (squeeze, earnings, debut), its wick is real
        if b["h"] > top * SPIKE and b["h"] > max(p["h"], n["h"]) * SPIKE:
            b["h"] = max(top, p["h"], n["h"])
        if b["l"] < bot / SPIKE and b["l"] < min(p["l"], n["l"]) / SPIKE:
            b["l"] = min(bot, p["l"], n["l"])
    return out
