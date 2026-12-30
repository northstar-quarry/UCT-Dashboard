"""What a rebuilt row asks for a second time, answered from the first: the same numbers in two thirds of the time.

A past day's row is made by the nightly builder from 1,300 bars, all but one of them those of the day before. So a rebuild worked
out each stock's weeks, its long averages and its swings anew for every day, and the benchmark's for every stock. Here the answers
are kept while a stock's days are built.

For a process that builds past days alone (`asof_scan._cache_flags_in_worker`): the web process, and the nightly build in it, never
installs this. ⛔ NO SECOND AUTHORITY: every number is the builder's own function's, either its answer to an equal question or put
together of its answers for the parts the whole is made of, and each function here says why that is the same number. `_place` compares
the bars themselves, object by object, so other bars than the stock's own go to the builder's function as ever. Whole rows with and
without it are the same in every value (`tests/test_screener_asof_remember.py`).
"""
from __future__ import annotations

import importlib

_S = "api.services.screener."
#: What is answered here, by module; the names are those of the functions below.
ANSWERED = {_S + "technicals": ("usable_bars", "_seam_ratios"), _S + "rs_columns": ("_weekly", "_span", "_trim_to"),
            _S + "candles": ("_atr", "_ema"), "api.services.bars_fetch": ("_resample_weekly_iso", "_resample_monthly_iso"),
            "api.services.relative_strength": ("compute_sma", "_atr_by_time"), "api.services.pattern_engine.primitives.zigzag": ("_trailing_sigma",)}

_own: dict = {}         # the builder's functions, by name
_now: list = [None]     # the stock whose rows are being built
_bench: dict = {}       # what was asked of the benchmark's bars: {which bars: (the bars, {question: answer})}
_ranges: dict = {}      # the average true range of a list `_span` has answered with, by the list's id: (the list, {length: range})
_dates: dict = {}       # {resampler: {day: its week}}
#: The bars the relative-strength step reads: a stock that traded every session is set against the benchmark's own last so many.
WINDOW = 652


class _Stock:
    """A stock's usable bars, oldest first, and what was worked out of them."""

    def __init__(self, bars: list):
        self.bars, self.place = bars, {id(b): i for i, b in enumerate(bars)}
        self.buckets, self.means, self.sigmas, self.ema = {}, {}, {}, None
        self.text, self.seams, self.walked = None, None, (None, None)


class _Buckets:
    """The weeks (or months) of a stock's bars by the builder's own resampler. One is made of its days alone: those of a stretch of
    days are the whole series', but for the first and the last, of which the stretch may hold a part. These are made of their days."""

    def __init__(self, bars: list, first: int, make, named: dict):
        self.first, self.bars, self.make = first, bars[first:], make
        self.whole = make(self.bars)
        self.run, self.starts, names = [], [], []
        for i, b in enumerate(self.bars):
            t = b["t"]
            if t not in named:                       # which week a day is in, by the same resampler
                named[t] = next((w["t"] for w in make([{"t": t, "o": 1.0, "h": 1.0, "l": 1.0, "c": 1.0, "v": 1}])), None)
            if not names or named[t] != names[-1]:
                names.append(named[t])
                self.starts.append(i)
            self.run.append(len(names) - 1)
        self.starts.append(len(self.bars))
        self.sound = names == [w["t"] for w in self.whole]     # every day has a week, and no week comes twice

    def of(self, i: int, j: int) -> list:
        """Those of the stock's bars from i up to j."""
        i, j = i - self.first, j - self.first
        a, b = self.run[i], self.run[j - 1]
        head, tail = i != self.starts[a], j != self.starts[b + 1]
        if a == b and (head or tail):
            return self.make(self.bars[i:j])
        out = [dict(w) for w in self.whole[a + head:b + 1 - tail]]
        if head:
            out[:0] = self.make(self.bars[i:self.starts[a + 1]])
        if tail:
            out += self.make(self.bars[self.starts[b]:j])
        return out


def install() -> None:
    """Put the functions below in the place of the builder's, in this process."""
    if _own:
        return
    for path, names in ANSWERED.items():
        mod = importlib.import_module(path)
        for name in names:
            _own[name] = getattr(mod, name)
            setattr(mod, name, globals()[name])


def stock(bars: list) -> None:
    """The next rows are of the stock with these daily bars (oldest first)."""
    _now[0] = _Stock(_own["usable_bars"](bars)) if _own else None


def another_block() -> None:
    """The benchmark's bars are read anew."""
    _bench.clear()
    _ranges.clear()


def _place(bars):
    """Where these bars begin among the stock's own; None if they are not the stock's very bars, one after the other."""
    s = _now[0]
    i = s.place.get(id(bars[0])) if s is not None and bars else None
    return i if i is not None and bars == s.bars[i:i + len(bars)] else None


def usable_bars(bars):
    """The stock's bars were asked once."""
    return _own["usable_bars"](bars) if _place(bars) is None else list(bars)


def _in_buckets(kind: str, series: list, i: int, j: int):
    """The weeks of `series[i:j]`, or None where they cannot be told apart."""
    s, own = _now[0], _own[kind]
    got = s.buckets.get(kind)
    if got is None or i < got.first:
        # the oldest bar this day asks for, or somewhat before it: a row asks for the weeks of 200 to 520 days
        got = s.buckets[kind] = _Buckets(series, min(i, max(0, len(series) - 620)), own, _dates.setdefault(kind, {}))
    return got.of(i, j) if got.sound else None


def _weekly(bars):
    i = _place(bars)
    got = None if i is None else _in_buckets("_weekly", _now[0].bars, i, i + len(bars))
    return _own["_weekly"](bars) if got is None else got


def _resampled(kind: str, bars, ticker, sessions_only):
    """The candles ask with the same bars, each a copy with its day as text. Copies are equal when all they hold is."""
    s = _now[0]
    if s is not None and ticker is None and sessions_only and len(bars) > 60:
        if s.text is None or len(s.text[0]) < min(len(s.bars), len(bars) + 100):      # the weeks ask for two years, the months for five
            from . import candles
            text = [{**b, "t": candles._iso_date(b["t"])} for b in s.bars[max(0, len(s.bars) - len(bars) - 100):]]
            s.text = text, {b["t"]: i for i, b in enumerate(text)}
            for k in ("_resample_weekly_iso", "_resample_monthly_iso"):
                s.buckets.pop(k, None)
        text, at = s.text
        i = at.get(bars[0]["t"])
        if i is not None and bars == text[i:i + len(bars)]:
            got = _in_buckets(kind, text, i, i + len(bars))
            if got is not None:
                return got
    return _own[kind](bars, ticker, sessions_only)


def _resample_weekly_iso(daily_bars, ticker=None, sessions_only=True):
    return _resampled("_resample_weekly_iso", daily_bars, ticker, sessions_only)


def _resample_monthly_iso(daily_bars, ticker=None, sessions_only=True):
    return _resampled("_resample_monthly_iso", daily_bars, ticker, sessions_only)


def compute_sma(closes, period):
    """A window's mean is summed from that window alone: a day later all are the same but the newest."""
    own, s, n = _own["compute_sma"], _now[0], len(closes)
    if s is None or period < 2 or n <= period:
        return own(closes, period)
    closes = list(closes)
    for rolled in (True, False):                     # the value at the front has left, or the series has grown by one
        kept = s.means.get((period, n if rolled else n - 1), ())
        for k, (was, out) in enumerate(kept):
            if was[-1] == closes[-2] and (was[1:] if rolled else was) == closes[:-1]:
                newest = own(closes[-period:], period)[-1:]
                out = [None] * (period - 1) + out[period:] + newest if rolled else out + newest
                del kept[k]
                s.means.setdefault((period, n), []).append((closes, out))
                return list(out)
    out = own(closes, period)
    kept = s.means.setdefault((period, n), [])
    kept.append((closes, out))
    del kept[:-8]
    return list(out)


def _trailing_sigma(bars, i, window, logs=None):
    """The spread of the `window` returns that end at a bar, where that many come before it: no matter where the series starts."""
    s = _now[0]
    if s is not None and i >= window:
        if s.walked[0] is not bars:
            s.walked = bars, _place(bars)
        if s.walked[1] is not None:
            key = window, s.walked[1] + i
            if key not in s.sigmas:
                s.sigmas[key] = _own["_trailing_sigma"](bars, i, window, logs)
            return s.sigmas[key]
    return _own["_trailing_sigma"](bars, i, window, logs)


def _atr(bars, n=14):
    """The mean of the last n true ranges reads n + 1 bars."""
    return _own["_atr"](bars[-(n + 1):] if len(bars) > n else bars, n)


def _ema(values, n):
    """It runs forward from the first value: for the first part of a list it is the first part of the list's."""
    s = _now[0]
    if s is None:
        return _own["_ema"](values, n)
    if s.ema and s.ema[0] == n and len(values) <= len(s.ema[1]) and values == s.ema[1][:len(values)]:
        return s.ema[2][:len(values)]
    out = _own["_ema"](values, n)
    s.ema = n, list(values), list(out)
    return out


def _seam_ratios(bars):
    """Each is of two closes side by side: a stretch of days has the whole series', counted from its own first bar."""
    s, i = _now[0], _place(bars)
    if i is None:
        return _own["_seam_ratios"](bars)
    if s.seams is None:
        s.seams = _own["_seam_ratios"](s.bars)
    return [(k - i, ratio) for k, ratio in s.seams if i < k < i + len(bars)]


def _usual(bench, first, n: int) -> bool:
    """Is a window of n bars from the day `first` the benchmark's own last n? Those answers alone are kept, one for each day."""
    return n == WINDOW <= len(bench) and bench[-n].get("t") == first


def _kept(question, bench, ask):
    which = len(bench), id(bench[0]), id(bench[-1])
    got = _bench.get(which)
    if got is None or got[0] != bench:
        got = _bench[which] = bench, {}
    if question not in got[1]:
        got[1][question] = ask()
    return got[1][question]


def _span(bench, win):
    own = _own["_span"]
    if not win or not _usual(bench, win[0].get("t"), len(win)):
        return own(bench, win)
    out = _kept(("span", win[-1].get("t")), bench, lambda: own(bench, win))
    _ranges.setdefault(id(out), (out, {}))
    return out


def _atr_by_time(bars, length):
    """The benchmark's own range, asked for every stock."""
    out, known = _ranges.get(id(bars), (None, None))
    if out is not bars:
        return _own["_atr_by_time"](bars, length)
    if length not in known:
        known[length] = _own["_atr_by_time"](bars, length)
    return known[length]


def _trim_to(bench, times):
    own = _own["_trim_to"]
    if not times or len(times) != WINDOW or not _usual(bench, min(times), WINDOW):
        return own(bench, times)
    asked, out = _kept("trim", bench, lambda: (frozenset(times), own(bench, times)))
    return list(out) if asked == times else own(bench, times)
