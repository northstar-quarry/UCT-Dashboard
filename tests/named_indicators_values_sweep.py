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


REFERENCES_SWEEP = {
    "heikin_ashi_trend": {"ha_open": ha_open, "ha_close": ha_close, "strong_bull": ha_strong(True),
                          "strong_bear": ha_strong(False)},
    "smash_day_reversal": {"buy": smash(True), "sell": smash(False)},
    "holy_grail_setup": {"buy": holy_grail(True), "sell": holy_grail(False)},
    "darvas_box": {"top": darvas_top, "bottom": darvas_bottom},
    "kalman_filter": {"kalman": kalman},
    # (2026-12-03 regression re-check, T046) Twiggs' Wilder smoothing, never a 21-bar EMA
    "twiggs_money_flow": {"tmf": twiggs_money_flow},
}

OTHER_SWEEP = {
    "heikin_ashi_trend": {},
    "smash_day_reversal": {},
    "holy_grail_setup": {"adx_length": 10, "level": 15, "ema_length": 10},
    "darvas_box": {"lookback": 20},
    "kalman_filter": {"q": 0.05, "r": 0.5},
    "twiggs_money_flow": {"length": 14},
}

#: The outputs that are BLANK on some compared bars by definition (a Darvas bottom before three bars have held above it):
#: there the engine must be blank too, and the rails still require enough valued bars to compare.
BLANKS_SWEEP = {("darvas_box", "bottom")}


def is_blank(v):
    return v is None or (isinstance(v, float) and math.isnan(v))
