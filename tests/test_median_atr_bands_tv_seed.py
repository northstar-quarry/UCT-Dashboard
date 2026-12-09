"""The Median built-in's ATR bands seed like TradingView's ``ta.atr`` (capture builtin5-2026-12-08).

TradingView's ``ta.atr(n)`` is ``ta.rma(ta.tr(true), n)``: on the first bar (no prior close) the true range is
high - low, so the first ATR is the mean of bars 0..n-1. Version 1 of ``median_atr_bands`` left bar 0's true range
empty, which seeds one bar later; its bands then differed from TradingView's for about 200 bars on both captured
charts. This rail holds every band value, from the first, to a plain-Python ``ta.atr`` written here; a CONTROL shows
the check can tell the two seeds apart (mutant MB-1 in ci/mutants/median-atr-bands-tv-seed.json).
"""
from __future__ import annotations

import math

from api.services import ast_interpret, call_expansions
from api.services import named_indicators as ni

E = next(e for e in ni.entries() if e["id"] == "median_atr_bands")


def _bars(n=80):
    out, c = [], 100.0
    for i in range(n):
        o = c
        c = o + math.sin(i * 0.7) * 2.0 + (i % 5 - 2) * 0.3
        h = max(o, c) + 1.0 + (i % 3) * 0.5
        lo = min(o, c) - 0.8 - (i % 4) * 0.25
        out.append({"t": i, "o": o, "h": h, "l": lo, "c": c, "v": 1000 + i})
    return out


def _ta_atr(bars, n, first_bar_range=True):
    tr = [bars[0]["h"] - bars[0]["l"] if first_bar_range else None]
    for i in range(1, len(bars)):
        b, pc = bars[i], bars[i - 1]["c"]
        tr.append(max(b["h"] - b["l"], abs(b["h"] - pc), abs(b["l"] - pc)))
    out, s, seen = [], None, []
    for v in tr:
        if v is None:
            out.append(None)
            continue
        if s is None:
            seen.append(v)
            if len(seen) == n:
                s = sum(seen) / n
            out.append(s)
            continue
        s = (s * (n - 1) + v) / n
        out.append(s)
    return out


def _median(bars, n):
    hl2 = [(b["h"] + b["l"]) / 2 for b in bars]
    return [None if i < n - 1 else sorted(hl2[i - n + 1:i + 1])[math.ceil(0.5 * n) - 1] for i in range(len(bars))]


def _entry(key, bars):
    o = next(x for x in E["outputs"] if x["key"] == key)
    return ast_interpret.interpret(call_expansions.expand_calls(ni.tree_at(o, ni.defaults(E))), bars)


def _close(a, b):
    return a is not None and b is not None and not math.isnan(a) and math.isclose(a, b, rel_tol=1e-12, abs_tol=1e-12)


def test_the_bands_seed_like_tradingviews_ta_atr_from_the_first_bar():
    bars = _bars()
    d = ni.defaults(E)
    med, atr = _median(bars, d["length"]), _ta_atr(bars, d["atr_length"])
    first = d["atr_length"] - 1
    for key, sign in (("upper", 1), ("lower", -1)):
        got = _entry(key, bars)
        for i in range(first, len(bars)):
            assert _close(got[i], med[i] + sign * d["multiplier"] * atr[i]), (key, i)


def test_control_the_check_tells_the_late_seed_apart():
    bars = _bars()
    d = ni.defaults(E)
    late = _ta_atr(bars, d["atr_length"], first_bar_range=False)
    med = _median(bars, d["length"])
    got = _entry("upper", bars)
    i = d["atr_length"]
    assert late[i] is not None and not _close(got[i], med[i] + d["multiplier"] * late[i])
