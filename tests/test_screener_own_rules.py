"""The rule language of the Create box (`api/services/screener/own_rules.py`).

Every word is held to a calculation written here by hand, on made-up bars: the engine never marks its own work. The oracles
are slow and plain on purpose.
"""
from __future__ import annotations

import ast
import datetime
import json
import os
import pathlib
import random
import re

import pytest

from api.services import ast_interpret, user_definitions
from api.services.screener import own_rules as own

N = 420
FROM = 330          # compared from here on: every window below is full


def _bars(seed: int, n: int = N) -> list[dict]:
    rnd, day, px, out = random.Random(seed), datetime.date(2025, 1, 6), 50.0, []
    while len(out) < n:
        op = px * (1 + rnd.gauss(0, .012))
        close = op * (1 + rnd.gauss(.0004, .02))
        out.append({"t": int(day.strftime("%Y%m%d")), "o": op, "h": max(op, close) * (1 + rnd.random() * .01),
                    "l": min(op, close) * (1 - rnd.random() * .01), "c": close, "v": round(rnd.uniform(.5, 2.5) * 1e6)})
        px = close
        day += datetime.timedelta(days=3 if day.weekday() == 4 else 1)
    return out


BARS, SPY = _bars(4), _bars(9)
O, H, L, C, V = ([b[k] for b in BARS] for k in "ohlcv")
S = [b["c"] for b in SPY]
R = range(N)


def column(tree: dict, bars=None, spy=None) -> list:
    opts = {"tf": "D", "symbols": {"SPY": SPY if spy is None else spy}, "semantics": ast_interpret.SEMANTICS_UNKNOWN_PROPAGATES}
    return ast_interpret.interpret(tree, BARS if bars is None else bars, opts=opts)


def value(text: str) -> list:
    return column(own._Reader(text).value(ast.parse(text, mode="eval").body, []))


def cond(text: str) -> list:
    return column(own.definition(text)["compute"]["ast"])


# ── the calculations, by hand ─────────────────────────────────────────────────────────────────────────

def last(x, i, n): return x[i - n + 1:i + 1]
def mean(xs): return sum(xs) / len(xs)
def roll(f, x, n): return [f(last(x, i, n)) if i >= n - 1 else None for i in R]
def dev(xs): return (sum((v - mean(xs)) ** 2 for v in xs) / len(xs)) ** .5
def back(x, n): return [x[i - n] if i >= n else None for i in R]


def smooth(x, a, start):
    """x smoothed by a, from the plain average of its first `start` values on. The start is forgotten long before FROM."""
    out, now = [None] * N, None
    first = next(i for i in R if x[i] is not None)
    for i in range(first + start - 1, N):
        now = mean(x[first:first + start]) if now is None else now + a * (x[i] - now)
        out[i] = now
    return out


def ema(x, n): return smooth(x, 2 / (n + 1), n)
def wilder(x, n): return smooth(x, 1 / n, n)


def both(f, *cols): return [None if any(c[i] is None for c in cols) else f(*(c[i] for c in cols)) for i in R]


UP = [None] + [max(C[i] - C[i - 1], 0) for i in R[1:]]
DOWN = [None] + [max(C[i - 1] - C[i], 0) for i in R[1:]]
RANGE = [H[0] - L[0]] + [max(H[i], C[i - 1]) - min(L[i], C[i - 1]) for i in R[1:]]
TYPICAL = [(H[i] + L[i] + C[i]) / 3 for i in R]
MACD = both(lambda a, b: a - b, ema(C, 12), ema(C, 26))


def adx(n):
    up = [None] + [H[i] - H[i - 1] for i in R[1:]]
    dn = [None] + [L[i - 1] - L[i] for i in R[1:]]
    plus = both(lambda u, d: u if u > d and u > 0 else 0, up, dn)
    minus = both(lambda u, d: d if d > u and d > 0 else 0, up, dn)
    return wilder(both(lambda p, m: 100 * abs(p - m) / (p + m), wilder(plus, n), wilder(minus, n)), n)


def money_flow(n):
    out = [None] * N
    for i in range(n, N):
        days = range(i - n + 1, i + 1)
        up = sum(TYPICAL[d] * V[d] for d in days if TYPICAL[d] > TYPICAL[d - 1])
        dn = sum(TYPICAL[d] * V[d] for d in days if TYPICAL[d] < TYPICAL[d - 1])
        out[i] = 100 * up / (up + dn)
    return out


def swing_lows():
    """The days whose low was the lowest of the three before, itself and the three after."""
    return [d for d in range(3, N - 3) if L[d] == min(L[d - 3:d + 4])]


def at_swing(x, k):
    known = swing_lows()
    return [([None] * k + [x[d] for d in known if d + 3 <= i])[-k] for i in R]


def on_best(x, y, n, best): return [x[max(range(i - n + 1, i + 1), key=lambda d: (y[d] if best is max else -y[d], d))] if i >= n else None for i in R]


RISE = [0] + [100 * (C[i] / C[i - 1] - 1) for i in R[1:]]
GAP = [0] + [100 * (O[i] / C[i - 1] - 1) for i in R[1:]]

BY_HAND = {
    "sma(20)": roll(mean, C, 20), "sma(volume, 50)": roll(mean, V, 50), "ema(21)": ema(C, 21),
    "wma(10)": roll(lambda xs: sum((k + 1) * v for k, v in enumerate(xs)) / 55, C, 10),
    "highest(high, 20)[1]": back(roll(max, H, 20), 1), "lowest(low, 30)": roll(min, L, 30), "total(volume, 5)": roll(sum, V, 5),
    "stdev(20)": roll(dev, C, 20), "percentile(volume, 100)": [100 * sum(v <= V[i] for v in V[i - 100:i]) / 100 if i >= 100 else None for i in R],
    "rsi(14)": both(lambda u, d: 100 * u / (u + d), wilder(UP, 14), wilder(DOWN, 14)), "atr(14)": wilder(RANGE, 14), "adx(14)": adx(14),
    "stoch(14)": both(lambda c, lo, hi: 100 * (c - lo) / (hi - lo), C, roll(min, L, 14), roll(max, H, 14)),
    "williams_r(14)": both(lambda c, lo, hi: -100 * (hi - c) / (hi - lo), C, roll(min, L, 14), roll(max, H, 14)),
    "mfi(14)": money_flow(14), "cci(20)": roll(lambda xs: (xs[-1] - mean(xs)) / (.015 * mean([abs(v - mean(xs)) for v in xs])), TYPICAL, 20),
    "bb_upper(20)": roll(lambda xs: mean(xs) + 2 * dev(xs), C, 20), "bb_lower(20)": roll(lambda xs: mean(xs) - 2 * dev(xs), C, 20),
    "bb_width(20)": roll(lambda xs: 100 * 4 * dev(xs) / mean(xs), C, 20),
    "macd()": MACD, "macd_signal()": ema(MACD, 9),
    "change_pct(5)": [100 * (C[i] / C[i - 5] - 1) if i >= 5 else None for i in R], "gap_pct()": GAP,
    "range_pct()": [100 * (H[i] / L[i] - 1) for i in R], "close_position()": [(C[i] - L[i]) / (H[i] - L[i]) for i in R],
    "dollar_volume()": [C[i] * V[i] for i in R], "rs_line()": [C[i] / S[i] for i in R],
    "bars_since(gap_pct() > 1, 40)": [next((k for k in range(40) if GAP[i - k] > 1), 40) for i in R],
    "when(volume, close > close[1])": [V[i] if i and C[i] > C[i - 1] else 0 for i in R],
    "at_highest(volume, change_pct(1), 63)": on_best(V, RISE, 63, max), "at_lowest(close, volume, 20)": on_best(C, V, 20, min),
    "at_swing_low(low, 1)": at_swing(L, 1), "at_swing_low(close, 2)": at_swing(C, 2),
    "abs(change_pct(1))": [abs(v) for v in RISE], "max(sma(10), sma(20), open)": both(max, roll(mean, C, 10), roll(mean, C, 20), O),
    "min(open, close) - 1.5 * low / 2": [min(O[i], C[i]) - 1.5 * L[i] / 2 for i in R], "-close[3]": both(lambda c: -c, back(C, 3)),
    'market("SPY", sma(20))': roll(mean, S, 20),
}


@pytest.mark.parametrize("text", BY_HAND)
def test_a_value_is_what_a_hand_calculation_says(text):
    got, want = value(text), BY_HAND[text]
    assert got[FROM:] == pytest.approx(want[FROM:], rel=1e-6, abs=1e-6)
    assert len({round(v, 9) for v in want[FROM:]}) > 3, "these bars cannot tell a wrong answer from a right one"


def test_every_value_word_has_a_hand_calculation():
    used = {w for text in BY_HAND for w in re.findall(r"[a-z_]+(?=\()", text)}
    assert set(own.VALUES) <= used


CROSS = [bool(i > 50 and C[i] > BY_HAND["sma(20)"][i] and C[i - 1] <= BY_HAND["sma(20)"][i - 1]) for i in R]
UNDER = [bool(i > 50 and C[i] < BY_HAND["sma(20)"][i] and C[i - 1] >= BY_HAND["sma(20)"][i - 1]) for i in R]
QUIET = [bool(i >= 49 and V[i] < mean(last(V, i, 50))) for i in R]
UPDAY = [bool(i and C[i] > C[i - 1]) for i in R]
SPYDOWN = [bool(i and S[i] < S[i - 1]) for i in R]
E = "crossed_above(close, sma(20))"


def since(i, n, happened=CROSS):
    """The day of the latest event in the last n days, or None."""
    return next((d for d in range(i, max(-1, i - n), -1) if happened[d]), None)


def after(n, test): return [bool((d := since(i, n)) is not None and test(i, d)) for i in R]


def of_last(k, c, e):
    out = []
    for i in R:
        days = [d for d in range(i + 1) if e[d]][-k:]
        out.append(sum(c[d] for d in days) if len(days) == k else -1)
    return out


SAID = {
    E: CROSS, "crossed_below(close, sma(20))": UNDER,
    f"within({E}, 10)": [any(CROSS[i - 9:i + 1]) for i in R],
    f"not within({E}, 10)": [not any(CROSS[i - 9:i + 1]) for i in R],
    "every(volume < sma(volume, 50), 3)": [i > 5 and all(last(QUIET, i, 3)) for i in R],
    "count(volume < sma(volume, 50), 10) >= 6": [i > 10 and sum(last(QUIET, i, 10)) >= 6 for i in R],
    "4 < count(close > close[1], 10) <= 6": [i > 10 and 4 < sum(last(UPDAY, i, 10)) <= 6 for i in R],
    "close > close[1] and (volume < sma(volume, 50) or gap_pct() > 1)": [UPDAY[i] and (QUIET[i] or GAP[i] > 1) for i in R],
    f"count_since(volume < sma(volume, 50), {E}, 15) >= 3": after(15, lambda i, d: sum(QUIET[d + 1:i + 1]) >= 3),
    f"every_since(close > sma(20), {E}, 15)": after(15, lambda i, d: all(C[x] > BY_HAND["sma(20)"][x] for x in range(d + 1, i + 1))),
    f"close > value_at(high, {E}, 15)": after(15, lambda i, d: C[i] > H[d]),
    f"highest_since(high, {E}, 15) > value_at(high, {E}, 15) * 1.03": after(15, lambda i, d: max(H[d:i + 1]) > H[d] * 1.03),
    f"lowest_since(low, {E}, 15) < value_at(low[1], {E}, 15)": after(15, lambda i, d: min(L[d:i + 1]) < L[d - 1]),
    'of_last_times(close > close[1], market("SPY", close < close[1]), 5) >= 3': [n >= 3 for n in of_last(5, UPDAY, SPYDOWN)],
    "at_swing_low(low, 1) < at_swing_low(low, 2)": both(lambda a, b: a < b, at_swing(L, 1), at_swing(L, 2)),
}


@pytest.mark.parametrize("text", SAID)
def test_a_condition_is_what_a_hand_count_says(text):
    got, want = cond(text)[FROM:], [int(bool(v)) for v in SAID[text][FROM:]]
    assert got == want
    assert 0 < sum(want) < len(want), "these bars cannot tell a wrong answer from a right one"


def test_every_condition_word_has_a_hand_count():
    used = {w for text in SAID for w in re.findall(r"[a-z_]+(?=\()", text)}
    assert set(own.CONDITIONS) | set(own.SINCE) | {"count", "of_last_times"} <= used


# ── weeks and months ──────────────────────────────────────────────────────────────────────────────────

def _periods(key):
    """For each day: the closes, highs, lows and volumes of the periods before the one it is in, oldest first."""
    days = [datetime.datetime.strptime(str(b["t"]), "%Y%m%d").date() for b in BARS]
    done, now, out = [], [], []
    for i, d in enumerate(days):
        if i and key(d) != key(days[i - 1]):
            done, now = [*done, now], []
        now.append(i)
        out.append([(C[p[-1]], max(H[x] for x in p), min(L[x] for x in p), sum(V[x] for x in p)) for p in done])
    return out


WEEKS, MONTHS = _periods(lambda d: d.isocalendar()[:2]), _periods(lambda d: (d.year, d.month))


@pytest.mark.parametrize("text, want", [
    ("weekly(close > sma(10))", [len(w) > 10 and w[-1][0] > mean([x[0] for x in w[-10:]]) for w in WEEKS]),
    ("weekly(count(close > close[1], 10)) >= 6", [len(w) > 11 and sum(w[-k][0] > w[-k - 1][0] for k in range(1, 11)) >= 6 for w in WEEKS]),
    ("weekly(volume) > weekly(highest(volume, 4)[1])", [len(w) > 6 and w[-1][3] > max(x[3] for x in w[-5:-1]) for w in WEEKS]),
    ("close > weekly(highest(high, 5))", [len(w) > 5 and C[i] > max(x[1] for x in w[-5:]) for i, w in enumerate(WEEKS)]),
    ("monthly(low > low[1])", [len(m) > 2 and m[-1][2] > m[-2][2] for m in MONTHS]),
    ("weekly(value_at(low, volume == highest(volume, 6), 12)) < close",
     [bool(len(w) > 20 and (hit := next((x for x in range(len(w) - 1, len(w) - 13, -1) if w[x][3] == max(y[3] for y in w[x - 5:x + 1])), None)) is not None and w[hit][2] < C[i])
      for i, w in enumerate(WEEKS)]),
])
def test_weeks_and_months_are_the_ones_before_this_one(text, want):
    assert cond(text)[FROM:] == [int(v) for v in want[FROM:]]
    assert 0 < sum(want[FROM:]) < N - FROM


# ── an event that never happened ──────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("text", [
    "lowest_since(low, gap_pct() > 90, 30) > 0", "highest_since(low, gap_pct() > 90, 30) > 0", "value_at(close, gap_pct() > 90, 30) != 7",
    "count_since(close > 0, gap_pct() > 90, 30) >= 0", "every_since(close > 0, gap_pct() > 90, 30)", "of_last_times(close > 0, gap_pct() > 90, 2) >= 0",
    "weekly(value_at(close, close > 9999, 10)) != 7", "value_at(close, gap_pct() > 90, 30)[2] != 7",
])
def test_nothing_is_true_since_an_event_that_never_happened(text):
    assert set(cond(text)[FROM:]) == {0}, "a no, never an unknown: an unknown drops the stock from the count of those checked"


def test_the_event_is_looked_for_on_the_bars_it_is_about():
    """Inside weekly the event is a weekly one, and [2] asks two days back."""
    week, two = own.read("weekly(value_at(close, close > 9999, 10)) > 1"), own.read("value_at(close, gap_pct() > 9, 30)[2] > 1")
    assert week["args"][0]["type"] == "tf" and two["args"][0] == own._ago(two["args"][0]["args"][0], 2)


# ── what is refused, and how it is said ───────────────────────────────────────────────────────────────

@pytest.mark.parametrize("text, why", [
    ("sma(50)", "is a number"), ("close", "is a number"), ("rs_rank > 80", "put it in criteria"), ("sma(500) > close", "outside 1 to 260"),
    ("weekly(sma(200)) < close", "200 weeks is outside"), ("foo(3) > 1", "not a word"), ("every(close, 3)", "is a number"),
    ("within(close > 1, 3) > 2", "yes or no"), ("monthly(weekly(close)) > 3", "cannot go inside"), ('weekly(market("SPY", close)) > 3', "Put weekly inside"),
    ('market("AAPL", close) > 3', "takes"), ("weekly(rs_line()) > 1", "daily line"), ("close[-1] > 3", "whole number"), ("sma(volume, 2.5) > 3", "whole number"),
    ("sma(volume) > 3", "missing its number of bars"), ("close > 5 if open else 3", "does not fit"), ("__import__('os').system('x')", "without names"),
    ("sma(n=5) > 3", "without names"), ("close > 'a'", "does not fit"), ("close > True", "does not fit"), ("(lambda: 1)() > 0", "without names"),
    ("close >", "not one condition"), ("", "empty"), ("close > 1 and " * 60 + "close > 1", "at most 600"), ("close is 3", "compare two values"),
    ("every(value_at(close, gap_pct() > 5, 9) > 3, volume)", "whole number"), ("of_last_times(close > 1, close > 2, 40) > 3", "is 1 to 8"),
])
def test_what_is_not_a_rule_is_refused_with_the_reason(text, why):
    with pytest.raises(own.RuleError, match=re.escape(why)):
        own.definition(text)


def test_the_language_the_model_reads_names_every_word():
    told = set(re.findall(r"[a-z_]+(?=\()", own.LANGUAGE))
    ours = set(own.VALUES) | set(own.SINCE) | set(own.CONDITIONS) | {"count", "of_last_times", "abs", "min", "max", "weekly", "monthly", "market"}
    assert told == ours


# ── the scan it becomes ───────────────────────────────────────────────────────────────────────────────

def test_it_is_filed_under_the_name_the_saved_scan_will_have():
    """Run before it is saved and swept after: one set of answers."""
    from api.services import scan_definition, user_definitions
    doc = own.definition("every(close > close[1], 3)", "Three up days")
    user_definitions.save("u1", "u_0123456789ab", {**doc, "id": "u_0123456789ab"})
    kept = user_definitions.get("u1", "u_0123456789ab")
    assert scan_definition.def_hash(kept["definition"]) == own.handle(doc) and own.handle(doc).endswith("~s2")
    assert own.handle(own.definition("every(close > close[1],3)", "Another name")) == own.handle(doc)
    assert doc["meta"]["name"] == "Three up days"


@pytest.mark.parametrize("text", [*SAID, "weekly(close > sma(10))", "rs_line() > sma(rs_line(), 50)"])
def test_the_nightly_sweep_takes_it(text):
    from api.services import user_definitions
    doc = own.definition(text)
    assert user_definitions.consumer_refusal("sweep", user_definitions.requirement_tags(doc), doc) is None


# ── how it reads ──────────────────────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("text, lines", [
    ("within(crossed_above(close, sma(50)), 15) and count_since(volume < sma(volume, 50), crossed_above(close, sma(50)), 15) >= 3",
     ["In the last 15 days: the close crossing above the 50-day average", "After that, on at least 3 days: volume below its 50-day average"]),
    ("count(close_position() >= 0.75, 5) >= 4", ["On at least 4 of the last 5 days: the close in the top 25% of the day's range"]),
    ("weekly(close > sma(10) and not within(close > sma(10), 13)[1])", ["As of last week, the close above the 10-week average", "As of last week, not in the 13 weeks before: the close above the 10-week average"]),
    ("atr(14) <= lowest(atr(14), 126)", ["The lowest 14-day ATR of the last 126 days"]),
    ("change_pct(63) >= 100 or gap_pct() > 5", ["Either the 63-day change at or above 100%, or the opening gap above 5%"]),
    ("lowest_since(low, gap_pct() >= 8, 30) > value_at(close[1], gap_pct() >= 8, 30)",
     ["In the last 30 days: the opening gap at or above 8%", "The lowest low since then above the close the day before it"]),
    ("of_last_times(close > close[1], market('SPY', close < close[1]), 5) >= 4", ["At least 4 of the last 5 times there was a down day for the S&P 500: an up day"]),
    ("at_swing_low(low, 1) < at_swing_low(low, 2)", ["The low at the latest swing low below the low at the swing low before it"]),
    ("every(close >= ema(21), 42) and stoch() < 30", ["Every day for 42 days: the close at or above the 21-day exponential average", "The 14-day stochastic below 30"]),
    ("weekly(count(close > close[1], 10)) >= 8", ["As of last week, on at least 8 of the last 10 weeks: an up week"]),
    ("low <= sma(50) * 1.01 and close > 0.95 * highest(high, 63)", ["The low at or below the 50-day average plus 1%", "The close above the highest high of the last 63 days minus 5%"]),
    ("close >= sma(50) * 1.3 and change_pct() > sma(change_pct(), 20) * 1.1", ["The close at or above the 50-day average plus 30%", "The 1-day change above the 20-day average of 1-day change times 1.1"]),
    ("close <= highest_since(high, crossed_above(close, sma(200)), 252) * 0.7", ["In the last 252 days: the close crossing above the 200-day average", "The close at or below the highest high since then minus 30%"]),
    ("close[3] <= at_swing_low(low, 2) * 0.6 and close > bb_lower() * 1.4 and close >= 2 * lowest(low, 60)",
     ["The close 3 days earlier at or below the low at the swing low before it minus 40%", "The close above the lower 20-day Bollinger Band plus 40%", "The close at or above 2 times the lowest low of the last 60 days"]),
    ("volume < 0.5 * sma(volume, 50) and high - low < 0.6 * sma(high - low, 20) and atr() < 0.7 * atr(50)",
     ["Volume below 0.5 times the 50-day average of volume", "The high minus the low below 0.6 times the 20-day average of (the high minus the low)", "The 14-day ATR below 0.7 times the 50-day ATR"]),
    ("close <= highest(high, 60) - 0.5 * (highest(high, 60) - lowest(low, 60)) and close > (high + low) / 2",
     ["The close at or below the highest high of the last 60 days minus 0.5 times (the highest high of the last 60 days minus the lowest low of the last 60 days)", "The close above (the high plus the low) divided by 2"]),
    ("high - low > (high[1] - low[1]) * 1.2 and close - (high - low) > low[1] and atr() / (sma(20) / atr(50)) > 1 and high - close * 1.02 > 0",
     ["The high minus the low above (the high the day before minus the low the day before) plus 20%", "The close minus (the high minus the low) above the low the day before",
      "The 14-day ATR divided by (the 20-day average divided by the 50-day ATR) above 1", "The high minus (the close plus 2%) above 0"]),
    ("close > close[20] * 1.3 and low[1] < lowest(low, 20)[5] * 0.6",
     ["The close above the close 20 days earlier plus 30%", "The low the day before below the lowest low of the last 20 days 5 days earlier minus 40%"]),
    ("change_pct() < -8 and williams_r() < -80 and gap_pct() > -2.5", ["The 1-day change below -8%", "The 14-day Williams %R below -80", "The opening gap above -2.5%"]),
    ("close > weekly(highest(high, 5))", ["The close above the highest high of the last 5 weeks as of last week"]),
])
def test_it_reads_as_plain_lines(text, lines):
    assert own.say(own.read(text)) == lines


@pytest.mark.parametrize("text", [*(f"{t} > 1" for t in BY_HAND), *SAID])
def test_no_line_shows_the_engine(text):
    for line in own.say(own.read(text)):
        assert not re.search(r"[&|{}_=]|\bnz\b|accum|barssince|valuewhen|state1|\w\(", line.replace("S&P", "")), line


# ── when it happened ──────────────────────────────────────────────────────────────────────────────────

def _iso(i): return datetime.datetime.strptime(str(BARS[i]["t"]), "%Y%m%d").date().isoformat()


def _cut(want):
    """The last day on which `want` holds: the bars are cut there, so there is something to name."""
    return max(i for i in range(FROM, N) if want[i])


def test_the_days_it_happened_are_named():
    end = _cut(SAID[f"count_since(volume < sma(volume, 50), {E}, 15) >= 3"])
    text = f"within({E}, 15) and count_since(volume < sma(volume, 50), {E}, 15) >= 3"
    rows = own.evidence(own.read(text), BARS[:end + 1])
    crossed = [d for d in range(end - 14, end + 1) if CROSS[d]]
    quiet = [d for d in range(crossed[-1] + 1, end + 1) if QUIET[d]]
    assert rows[0]["days"] == [_iso(d) for d in crossed[-4:]] and rows[0]["n"] == len(crossed)
    assert rows[1]["days"] == [_iso(d) for d in quiet[-4:]] and rows[1]["n"] == len(quiet) >= 3


def test_the_days_of_the_last_times_are_named():
    text = 'of_last_times(close > close[1], market("SPY", close < close[1]), 5) >= 3'
    end = _cut(SAID[text])
    days = [d for d in [d for d in range(end + 1) if SPYDOWN[d]][-5:] if UPDAY[d]]
    assert own.evidence(own.read(text), BARS[:end + 1], symbols={"SPY": SPY[:end + 1]}) == [{"text": own.say(own.read(text))[0], "days": [_iso(d) for d in days[-4:]], "n": len(days)}]


def test_a_part_about_today_names_no_days():
    assert own.evidence(own.read("rsi(14) < 30 and weekly(close > sma(10))"), BARS) == [
        {"text": "The 14-day RSI below 30", "days": [], "n": 0}, {"text": "As of last week, the close above the 10-week average", "days": [], "n": 0}]


def test_of_two_days_that_tie_the_later_one_counts():
    """The engine answers nothing on a tie in a worked-out value (a stock was missing from a real list for it, 2026-12-25)."""
    from api.services import ast_interpret
    closes = [51.0] * 240
    closes[200], closes[220] = 50.0, 50.0                           # -1.96% twice, and +2% twice, to the last digit
    bars = [{"t": 1600000000 + i * 86400, "o": c, "h": c, "l": c, "c": c, "v": 1000 + i} for i, c in enumerate(closes)]
    for word, day in (("at_lowest", 220), ("at_highest", 221)):
        tree = own.read(f"{word}(volume, change_pct(1), 63) > 0")["args"][0]
        assert ast_interpret.interpret(tree, bars, opts={"tf": "D", "semantics": 2})[-1] == 1000 + day


def test_a_short_rule_that_comes_to_millions_of_parts_is_refused_before_anything_walks_it(monkeypatch):
    """99 characters were 11.6 million nodes: minutes of work and gigabytes in the web process, before any limit."""
    from api.services import ast_budget
    monkeypatch.setattr(ast_budget, "check_budget", lambda *a: pytest.fail("it was walked"))
    text = "close > 1"
    for _ in range(4):
        text = f"of_last_times(1 > 0, {text}, 8) > 1"
    for r in (text, f"highest_since(close, {text}, 9) > lowest_since(close, {text}, 9)"[:600], "not " * 100 + "close > 1", "-" * 500 + "1 > 0"):
        with pytest.raises(own.RuleError, match="too much|too many"):
            own.definition(r)


def test_the_largest_fair_rules_are_well_inside_the_size_a_rule_can_have():
    def nodes(t): return 1 + sum(map(nodes, t.get("args", ())))
    for r in ('of_last_times(close > close[1], market("SPY", close < close[1]), 8) >= 6', "every_since(volume < sma(volume, 50) and close > sma(20), crossed_above(close, sma(50)), 30)",
              " and ".join(["close > sma(50)"] * 25)):
        reader = own._Reader(r)
        tree = reader.read()
        assert reader.size(tree) == nodes(tree) < own.MAX_NODES / 3, "counted as the engine walks it"


SPELLED = pathlib.Path(__file__).parent / "fixtures" / "screener_own_rules_spelled.json"


def test_the_text_a_rule_is_saved_with_is_the_one_the_app_reads_back():
    """The formula builder opens a saved scan from its text. The app's own parser has to read every kind of rule back to the same
    maths: `ownRulesSpelled.test.js` does that over this file. UPDATE_OWN_RULES=1 writes it again."""
    rules = [*(f"{t} > 1" for t in BY_HAND), *SAID]
    now = []
    for r in rules:
        c = own.definition(r)["compute"]
        now.append({"rule": r, "source": c["source"], "hash": user_definitions.ast_hash(c["ast"])})
    if os.environ.get("UPDATE_OWN_RULES") == "1":
        SPELLED.write_text(json.dumps(now, indent=1) + "\n", encoding="utf-8", newline="\n")
    assert json.loads(SPELLED.read_text(encoding="utf-8")) == now
