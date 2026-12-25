"""A member's own rule, as the Create box writes it: one short condition on a stock's price and volume bars.

    count(volume < sma(volume, 50), 5) >= 3 and within(crossed_above(close, sma(50)), 15)

WHY A SMALL LANGUAGE AND NOT THE ENGINE'S TREE. Asked for the tree itself, the model answered 9 of 19 real requests and at
least 3 of the 9 were wrong without a word: a weekly average written in days, a stochastic with its inputs in the wrong
order, "held every time" never checked (measured 2026-12-25, uct-screener-board/PLAN.md). Here the price inputs are filled
in by us, a rule says which bars it is about, and "every", "at least N of M" and "since" are words of their own.

IT IS NOT A SECOND ENGINE. The text is read with Python's own parser (never run), each word is one fixed tree in the
engine's vocabulary, and the engine's doors decide whether the tree is a scan (`scan_definition.assert_scannable`). What is
stored, swept and hashed is that tree. Every word looks back a stated number of bars: the engine's own running "since" totals
are refused by the nightly sweep, because their answer can depend on how much history was read. `say` and `evidence` read the
TREE back, never the text or the model's words, so they say what is run.
"""
from __future__ import annotations

import ast
import datetime
import functools
import re
from typing import Any, Callable, Optional

MAX_TEXT = 600
MAX_RULES = 3
#: the longest window, by the bars it counts
MAX_WINDOW = {"D": 260, "W": 156, "M": 60}
UNIT = {"D": "day", "W": "week", "M": "month"}
#: days either side of a low that make it a swing low, and how far back one is looked for
SWING, SWING_BACK = 3, 60
#: how far apart two of "the last k times" can be
TIMES_APART, MAX_TIMES = 40, 8
#: how much a rule may come to. The words share their parts, and the engine walks every copy as its own: 99 typed characters were
#: 11.6 million nodes and minutes of work. The largest of 123 real rules was 160 nodes, 9 deep. Asked while it is read, so a rule is
#: refused before anything walks it.
MAX_NODES, MAX_DEEP = 1500, 40


class RuleError(ValueError):
    """What is wrong with a rule, for whoever wrote it."""


# ── nodes of the engine's tree ────────────────────────────────────────────────────────────────────────

def _num(v): return {"type": "num", "value": v}
def _bar(name): return {"type": "series", "name": name}
def _call(fn, *a): return {"type": "call", "name": fn, "args": list(a)}
def _op(sign, *a): return {"type": "op", "name": sign, "args": list(a)}
def _ago(x, n): return {"type": "offset", "value": n, "args": [x]}


O, H, L, C, V = (_bar(k) for k in ("open", "high", "low", "close", "volume"))
BARS = {"open": O, "high": H, "low": L, "close": C, "volume": V}


def _both(a, b): return _op("&&", a, b)
def _within(c, n): return _op(">", _call("sum", c, _num(n)), _num(0))
def _macd(): return _call("macd", C, _num(12), _num(26))
def _pct(a, b): return _op("*", _op("-", _op("/", a, b), _num(1)), _num(100))
def _swing_low(): return _op("==", _ago(L, SWING), _call("lowest", L, _num(2 * SWING + 1)))      # known SWING days later
def _sure(c): return _op(">", _call("nz", c, _num(0)), _num(0))      # what cannot be known of something that did not happen is a no
SELF = _bar("state1")      # in a step: the answer of the bar before


def _run(seed, step, n):
    # The engine's word for two running values, the second unused: it answers as `accum` does and picks up where the bar before left
    # off, where `accum` starts over (45 against 16 ms a stock for 63 bars, 2026-12-25).
    return _call("accum2", _num(1), _num(n), seed, _num(0), step, _num(0))


def _nth_latest(c, e, i, apart):
    """c on the bar where e was true the latest time (0), the time before that (1), ..."""
    out = _call("valuewhen", e, c, _num(apart))
    for _ in range(i):
        out = _call("valuewhen", e, _ago(out, 1), _num(apart))
    return out


def _where(x, best, y, n):
    # Of two bars that tie, the later. The engine gives no answer on a tie in a worked-out value, and the stock would silently miss
    # the list. A trillionth for each bar (of the value, and of 1 for a value of 0) parts exact ties and nothing else.
    later = _op("/", _op("*", _op("+", _call("abs", y), _num(1)), _op("/", _bar("barindex"), _num(1000000))), _num(1000000))
    return _call("barsAgo", x, _call(best, _op("+" if best == "highestbars" else "-", y, later), _num(n)), _num(n))


#: word -> (its parts, the tree, how it reads). A part: "x" or "y" a value (the close when left out in front), "c" a condition,
#: "e" the event a "since" counts from, "n" a number of bars, "k" a small count. `=14` is what it is when left out.
Word = tuple[tuple[str, ...], Callable[..., dict], str]
VALUES: dict[str, Word] = {
    "sma": (("x", "n"), lambda x, n: _call("sma", x, _num(n)), "the {n}-{u} average{of}"),
    "ema": (("x", "n"), lambda x, n: _call("ema", x, _num(n)), "the {n}-{u} exponential average{of}"),
    "wma": (("x", "n"), lambda x, n: _call("wma", x, _num(n)), "the {n}-{u} weighted average{of}"),
    "highest": (("x", "n"), lambda x, n: _call("highest", x, _num(n)), "the highest {x} of the last {n} {u}s"),
    "lowest": (("x", "n"), lambda x, n: _call("lowest", x, _num(n)), "the lowest {x} of the last {n} {u}s"),
    "total": (("x", "n"), lambda x, n: _call("sum", x, _num(n)), "total {x} of the last {n} {u}s"),
    "stdev": (("x", "n"), lambda x, n: _call("stdev", x, _num(n)), "the {n}-{u} standard deviation{of}"),
    "percentile": (("x", "n"), lambda x, n: _call("percentrank", x, _num(n)), "where {x} ranks against its last {n} {u}s, 0 to 100"),
    "rsi": (("x", "n=14"), lambda x, n: _call("rsi", x, _num(n)), "the {n}-{u} RSI{of}"),
    "atr": (("n=14",), lambda n: _call("atr", H, L, C, _num(n)), "the {n}-{u} ATR"),
    "adx": (("n=14",), lambda n: _call("adx", H, L, C, _num(n)), "the {n}-{u} ADX"),
    "stoch": (("n=14",), lambda n: _call("stoch", H, L, C, _num(n)), "the {n}-{u} stochastic"),
    "mfi": (("n=14",), lambda n: _call("mfi", H, L, C, V, _num(n)), "the {n}-{u} money flow"),
    "cci": (("n=20",), lambda n: _call("cci", H, L, C, _num(n)), "the {n}-{u} CCI"),
    "williams_r": (("n=14",), lambda n: _call("williamsR", H, L, C, _num(n)), "the {n}-{u} Williams %R"),
    "bb_width": (("n=20",), lambda n: _call("bbw", C, _num(n), _num(2)), "the {n}-{u} Bollinger Band width"),
    "bb_upper": (("n=20",), lambda n: _op("+", _call("sma", C, _num(n)), _op("*", _num(2), _call("stdev", C, _num(n)))), "the upper {n}-{u} Bollinger Band"),
    "bb_lower": (("n=20",), lambda n: _op("-", _call("sma", C, _num(n)), _op("*", _num(2), _call("stdev", C, _num(n)))), "the lower {n}-{u} Bollinger Band"),
    "macd": ((), _macd, "the MACD line"),
    "macd_signal": ((), lambda: _call("ema", _macd(), _num(9)), "the MACD signal line"),
    "change_pct": (("n=1",), lambda n: _pct(C, _ago(C, n)), "the {n}-{u} change"),
    "gap_pct": ((), lambda: _pct(O, _ago(C, 1)), "the opening gap"),
    "range_pct": ((), lambda: _pct(H, L), "the {u}'s range"),
    "close_position": ((), lambda: _op("/", _op("-", C, L), _op("-", H, L)), "where the close sits in the {u}'s range, 0 at the low and 1 at the high"),
    "dollar_volume": ((), lambda: _op("*", C, V), "dollar volume"),
    "bars_since": (("c", "n"), lambda c, n: _call("barssince", c, _num(n)), "{u}s since {c}"),
    "when": (("x", "c"), lambda x, c: _op("?:", c, x, _num(0)), "{x} on {u}s with {c}"),
    "at_highest": (("x", "y", "n"), lambda x, y, n: _where(x, "highestbars", y, n), "{x} on the {u} with the highest {y} of the last {n} {u}s"),
    "at_lowest": (("x", "y", "n"), lambda x, y, n: _where(x, "lowestbars", y, n), "{x} on the {u} with the lowest {y} of the last {n} {u}s"),
    "at_swing_low": (("x", "k=1"), lambda x, k: _nth_latest(_ago(x, SWING), _swing_low(), k - 1, SWING_BACK), "{x} at {k}"),
    "rs_line": ((), lambda: _op("/", C, {"type": "sym", "value": "SPY", "args": [C]}), "the RS line"),
}
#: a count before its event: it stays as it is, so the engine has nothing to work out again
_NOT_YET = _op("u-", _num(1))
#: values counted from an event: each needs the event to be inside its window (`_guard`)
SINCE: dict[str, Word] = {
    "value_at": (("x", "e", "n"), lambda x, e, n: _call("valuewhen", e, x, _num(n)), "{x} on that {u}"),
    "highest_since": (("x", "e", "n"), lambda x, e, n: _run(_op("u-", _num(10 ** 15)), _op("?:", e, x, _call("max", SELF, x)), n), "the highest {x} since then"),
    "lowest_since": (("x", "e", "n"), lambda x, e, n: _run(_num(10 ** 15), _op("?:", e, x, _call("min", SELF, x)), n), "the lowest {x} since then"),
    "count_since": (("c", "e", "n"), lambda c, e, n: _run(_NOT_YET, _op("?:", e, _num(0), _op("?:", _op("<", SELF, _num(0)), SELF, _op("+", SELF, c))), n), "{u}s after that with {c}"),
}
CONDITIONS: dict[str, Word] = {
    "crossed_above": (("x", "x"), lambda a, b: _call("crossOver", a, b), "{a} crossing above {b}"),
    "crossed_below": (("x", "x"), lambda a, b: _call("crossUnder", a, b), "{a} crossing below {b}"),
    "within": (("c", "n"), _within, "in the last {n} {u}s: {c}"),
    "every": (("c", "n"), lambda c, n: _op("==", _call("sum", c, _num(n)), _num(n)), "every {u} for {n} {u}s: {c}"),
    "every_since": (("c", "e", "n"), lambda c, e, n: _op(">", _call("barssince", _both(_op("!", c), _op("!", e)), _num(n)), _call("barssince", e, _num(n))), "every {u} after that: {c}"),
}
#: values that are percentages: a number beside one is said as one
PERCENT = ("change_pct", "gap_pct", "range_pct")
BENCHMARKS = {"SPY": "the S&P 500", "QQQ": "the Nasdaq 100", "IWM": "the Russell 2000", "DIA": "the Dow"}
_MATHS = {ast.Add: "+", ast.Sub: "-", ast.Mult: "*", ast.Div: "/"}
_COMPARES = {ast.Gt: ">", ast.GtE: ">=", ast.Lt: "<", ast.LtE: "<=", ast.Eq: "==", ast.NotEq: "!="}

#: what the model is told. The words come from the tables above; a test holds the two together.
LANGUAGE = """One condition per rule, on one stock's bars. Every bar is a finished trading day unless weekly(...) or monthly(...) says otherwise.
Values: open, high, low, close, volume, numbers, + - * /, abs(a), min(a, b, ...), max(a, b, ...). x[n] is x n bars earlier: close[1] is the close before.
  sma(n), ema(n), wma(n) of the close, or sma(x, n) of anything: sma(volume, 50). highest(x, n), lowest(x, n), total(x, n), stdev(x, n) over the last n bars, this one included. "Before today" is highest(high, 20)[1].
  A percent is measured from what it is said of: 30% below x is close <= x * 0.7, never x >= close * 1.3.
  percentile(x, n): where x stands against its last n bars, 0 to 100. rsi(n), atr(n), adx(n), stoch(n), mfi(n), cci(n), williams_r(n), bb_width(n), bb_upper(n), bb_lower(n), macd(), macd_signal().
  change_pct(n): % change of the close over n bars. gap_pct(): today's open against the last close, in %. range_pct(): high against low, in %. rs_line(): the close divided by the S&P 500's. close_position(): 0 at the low of the day, 1 at the high. dollar_volume().
  when(x, c): x on the bars where c is true and 0 on the others: total(when(volume, close > close[1]), 50) is the volume of up days.
  at_highest(x, y, n), at_lowest(x, y, n): x on the bar where y was highest or lowest of the last n: at_highest(volume, change_pct(1), 63).
  bars_since(c, n): bars since c was last true, looking back n. at_swing_low(x, 1): x on the bar of the latest swing low, at_swing_low(x, 2) at the one before it.
Conditions: > >= < <= == !=, and, or, not. crossed_above(a, b), crossed_below(a, b): on that bar.
  within(c, n): true on at least one of the last n bars. every(c, n): on each of them. count(c, n): how many of them, to compare with a number.
Events in order. e is the event, and it must be in the last n bars; its latest time counts:
  every_since(c, e, n): c on every bar after e. count_since(c, e, n): bars after e with c. value_at(x, e, n): x on the bar of e. highest_since(x, e, n), lowest_since(x, e, n): from the bar of e on.
  of_last_times(c, e, k): of the last k times e was true, how many had c true on the same bar.
weekly(...), monthly(...): the same words on weekly or monthly bars, where n counts weeks or months. They read the week or month BEFORE the current one, on its last day too. A 10-week average is weekly(sma(10)), never sma(50). For this week so far compare today with it: close > weekly(close) is up on the week, close > weekly(sma(10)) is above the 10-week average now.
market("SPY", x): x of the S&P 500 on the same day; also QQQ, IWM and DIA. market("SPY", close < close[1]) is a day the S&P 500 fell.
A month is 21 bars, a week 5, three months 63, six months 126, a year 252. The longest look back is 260 days, 156 weeks or 60 months."""


# ── text -> tree ──────────────────────────────────────────────────────────────────────────────────────

class _Reader:
    def __init__(self, text: str):
        self.text, self.tf, self.market = text, "D", False
        self.sizes, self.deep = {}, 0

    def read(self) -> dict:
        try:
            body = ast.parse(self.text.strip(), mode="eval").body
        except (SyntaxError, ValueError, RecursionError, MemoryError):
            raise RuleError(f"'{self.text[:80]}' is not one condition in the RULE LANGUAGE") from None
        return self.cond(body)

    def cond(self, n) -> dict:
        return self.bounded(self._cond, n)

    def value(self, n, events: list) -> dict:
        return self.bounded(self._value, n, events)

    def bounded(self, build, *a) -> dict:
        self.deep += 1
        try:
            if self.deep > MAX_DEEP:
                raise RuleError("the rule has too many parts inside each other")
            out = build(*a)
            if self.size(out) > MAX_NODES:
                raise RuleError("the rule comes to too much once it is written out: use fewer parts inside each other, or a smaller count of last times")
            return out
        finally:
            self.deep -= 1

    def size(self, tree: dict) -> int:
        """The nodes of the tree with every shared part counted each time it stands there. (A node is kept beside its size, so its id stays its own.)"""
        todo = [tree]
        while todo:
            n = todo[-1]
            left = [a for a in n.get("args", ()) if id(a) not in self.sizes]
            if left:
                todo.extend(left)
                continue
            todo.pop()
            self.sizes[id(n)] = (1 + sum(self.sizes[id(a)][0] for a in n.get("args", ())), n)
        return self.sizes[id(tree)][0]

    # A condition and a value are told apart here, so "sma(50)" alone is never taken for a yes or no.
    def _cond(self, n) -> dict:
        if isinstance(n, ast.BoolOp):
            parts = [self.cond(v) for v in n.values]
            out = parts[0]
            for p in parts[1:]:
                out = _op("&&" if isinstance(n.op, ast.And) else "||", out, p)
            return out
        if isinstance(n, ast.UnaryOp) and isinstance(n.op, ast.Not):
            return _op("!", self.cond(n.operand))
        if isinstance(n, ast.Compare):
            return self.compare(n)
        if isinstance(n, ast.Subscript):
            return _ago(self.cond(n.value), self.back(n))
        if isinstance(n, ast.Call):
            name = self.name_of(n)
            if name in ("weekly", "monthly", "market"):
                return self.other_bars(name, n, self.cond)
            if name in CONDITIONS:
                got = self.parts(name, CONDITIONS[name][0], n)
                tree = CONDITIONS[name][1](*got)
                return _both(_within(got[1], got[2]), _sure(tree)) if name == "every_since" else tree
            if name in VALUES or name in SINCE or name in ("count", "of_last_times"):
                raise RuleError(f"{name}(...) is a number: compare it with something")
        if isinstance(n, ast.Name) and n.id in BARS:
            raise RuleError(f"{n.id} is a number: compare it with something")
        return self.unknown(n)

    def compare(self, n) -> dict:
        sides, out = [n.left, *n.comparators], None
        for left, sign, right in zip(sides, n.ops, sides[1:]):
            if type(sign) not in _COMPARES:
                raise RuleError("only > >= < <= == != compare two values")
            events: list = []
            one = _op(_COMPARES[type(sign)], self.value(left, events), self.value(right, events))
            if events:                               # nothing "since" an event that did not happen
                one = _sure(one)
            for guard in reversed([e for e in events if e]):
                one = _both(guard, one)
            out = one if out is None else _both(out, one)
        return out

    def _value(self, n, events: list) -> dict:
        if isinstance(n, ast.Constant) and type(n.value) in (int, float) and abs(n.value) < 1e15:
            return _num(n.value)
        if isinstance(n, ast.Name) and n.id in BARS:
            return BARS[n.id]
        if isinstance(n, ast.UnaryOp) and isinstance(n.op, ast.USub):
            return _op("u-", self.value(n.operand, events))
        if isinstance(n, ast.BinOp) and type(n.op) in _MATHS:
            return _op(_MATHS[type(n.op)], self.value(n.left, events), self.value(n.right, events))
        if isinstance(n, ast.Subscript):
            k = self.back(n)
            return _ago(self.moved(n.value, events, lambda g: _ago(g, k)), k)
        if isinstance(n, ast.Call):
            name = self.name_of(n)
            if name in ("abs", "min", "max"):
                if not (len(n.args) == 1 if name == "abs" else 2 <= len(n.args) <= 6):
                    raise RuleError(f"{name} takes {'one value' if name == 'abs' else 'two to six values'}")
                got = [self.value(a, events) for a in n.args]
                out = got[-1]
                for a in reversed(got[:-1]):
                    out = _call(name, a, out)
                return _call(name, out) if name == "abs" else out
            if name in ("weekly", "monthly", "market"):
                kind = {"weekly": ("tf", "W"), "monthly": ("tf", "M")}.get(name) or ("sym", n.args[0].value if n.args and isinstance(n.args[0], ast.Constant) else None)
                return self.other_bars(name, n, lambda a: self.moved(a, events, lambda g: {"type": kind[0], "value": kind[1], "args": [g]}))
            if name == "count":
                c, k = self.parts(name, ("c", "n"), n)
                return _call("sum", c, _num(k))
            if name == "of_last_times":
                c, e, k = self.parts(name, ("c", "e", "k"), n)
                events.append(None)                  # fewer than k times is a no, not an unknown
                return times(c, e, k)
            if name in VALUES:
                if name == "rs_line" and (self.market or self.tf != "D"):
                    raise RuleError("rs_line() is a daily line: it cannot go inside weekly, monthly or market")
                if name == "at_swing_low":
                    events.append(None)
                return VALUES[name][1](*self.parts(name, VALUES[name][0], n, events))
            if name in SINCE:
                got = self.parts(name, SINCE[name][0], n, events)
                guard = _within(got[1], got[2])
                if guard not in events:
                    events.append(guard)
                return SINCE[name][1](*got)
            if name in CONDITIONS:
                raise RuleError(f"{name}(...) is a yes or no, not a number")
        return self.unknown(n)

    def moved(self, n, events: list, where) -> dict:
        """A value read on other bars: whether its event happened is asked on those bars too."""
        inside: list = []
        out = self.value(n, inside)
        for g in inside:
            events.append(where(g) if g else None)
        return out

    def parts(self, name, wanted, n, events=None) -> list:
        """The arguments of a word, each read as what it is. A value left out in front is the close: sma(50)."""
        given, first = list(n.args), wanted[0] if wanted else ""
        if first == "x" and len(wanted) > 1 and wanted[1][0] in "nk" and (not given or (len(given) < len(wanted) and self.count_of(given[0]) is not None)):
            given.insert(0, ast.Name("close"))
        if len(given) > len(wanted):
            raise RuleError(f"{name} takes {', '.join(w.split('=')[0] for w in wanted) or 'nothing'}")
        out = []
        for i, w in enumerate(wanted):
            kind, _, default = w.partition("=")
            if i >= len(given):
                if not default:
                    raise RuleError(f"{name} is missing its {'number of bars' if kind == 'n' else 'count' if kind == 'k' else 'condition' if kind in 'ce' else 'value'}")
                out.append(self.window(int(default)) if kind == "n" else self.small(name, int(default)))
            elif kind in "nk":
                v = self.count_of(given[i])
                if v is None:
                    raise RuleError(f"the {'number of bars' if kind == 'n' else 'count'} of {name} must be a whole number")
                out.append(self.window(v) if kind == "n" else self.small(name, v))
            elif kind in "xy":
                out.append(self.value(given[i], events if events is not None else self.plain(name)))
            else:
                out.append(self.cond(given[i]))
        return out

    @staticmethod
    def plain(name):
        class _No(list):
            def append(self, _):
                raise RuleError(f"a value since an event cannot go inside {name}: compare it on its own")
        return _No()

    @staticmethod
    def small(name, v) -> int:
        top = 2 if name == "at_swing_low" else MAX_TIMES
        if not 1 <= v <= top:
            raise RuleError(f"the count of {name} is 1 to {top}")
        return v

    @staticmethod
    def count_of(n) -> Optional[int]:
        return n.value if isinstance(n, ast.Constant) and type(n.value) is int else None

    def window(self, v: int) -> int:
        if not 1 <= v <= MAX_WINDOW[self.tf]:
            raise RuleError(f"{v} {UNIT[self.tf]}s is outside 1 to {MAX_WINDOW[self.tf]}")
        return v

    def back(self, n) -> int:
        v = self.count_of(n.slice)
        if v is None:
            raise RuleError("[n] takes a whole number of bars, counted back: close[1]")
        return self.window(v)

    def other_bars(self, name, n, inside) -> dict:
        if name == "market":
            who = n.args[0].value if len(n.args) == 2 and isinstance(n.args[0], ast.Constant) else None
            if who not in BENCHMARKS:
                raise RuleError('market takes "SPY", "QQQ", "IWM" or "DIA", then what to read of it')
            if self.market or self.tf != "D":
                raise RuleError("market(...) cannot go inside market, weekly or monthly. Put weekly inside it: market(\"SPY\", weekly(close))")
            self.market = True
            try:
                return {"type": "sym", "value": who, "args": [inside(n.args[1])]}
            finally:
                self.market = False
        if len(n.args) != 1 or self.tf != "D":
            raise RuleError(f"{name} takes one part, and cannot go inside weekly or monthly")
        self.tf = "W" if name == "weekly" else "M"
        try:
            return {"type": "tf", "value": self.tf, "args": [inside(n.args[0])]}
        finally:
            self.tf = "D"

    @staticmethod
    def name_of(n) -> str:
        if not isinstance(n.func, ast.Name) or n.keywords or any(isinstance(a, ast.Starred) for a in n.args):
            raise RuleError("words are written like sma(50), without names for their parts")
        return n.func.id

    def unknown(self, n) -> dict:
        name = n.id if isinstance(n, ast.Name) else n.func.id if isinstance(n, ast.Call) and isinstance(n.func, ast.Name) else None
        if name:
            from . import filters
            if name in filters.FILTERS:
                raise RuleError(f"{name} is a field: put it in criteria, not in own_rules")
            raise RuleError(f"'{name}' is not a word of the RULE LANGUAGE")
        raise RuleError(f"'{ast.unparse(n)[:60]}' does not fit there")


def times(c: dict, e: dict, k: int) -> dict:
    """Of the last k times e was true, how many had c true."""
    out = _nth_latest(c, e, 0, TIMES_APART)
    for i in range(1, k):
        out = _op("+", out, _nth_latest(c, e, i, TIMES_APART))
    return out


def read(text: str) -> dict:
    """The rule's tree. RuleError with a sentence when it is not one."""
    if not isinstance(text, str) or not text.strip():
        raise RuleError("a rule is empty")
    if len(text) > MAX_TEXT:
        raise RuleError(f"a rule is at most {MAX_TEXT} characters")
    return _Reader(text).read()


# ── tree -> words ─────────────────────────────────────────────────────────────────────────────────────

class _Hole:
    def __init__(self, name): self.name = name


def _fits(shape: Any, node: Any, got: dict) -> bool:
    if isinstance(shape, _Hole):
        if shape.name in got:
            return got[shape.name] == node
        got[shape.name] = node
        return True
    if isinstance(shape, dict):
        return isinstance(node, dict) and shape.keys() == node.keys() and all(_fits(v, node[k], got) for k, v in shape.items())
    if isinstance(shape, list):
        return isinstance(node, list) and len(shape) == len(node) and all(_fits(a, b, got) for a, b in zip(shape, node))
    return shape == node


def _shape(word: Word, k: int = 1) -> dict:
    names = ["ab"[i] if word[0] == ("x", "x") else p.partition("=")[0] for i, p in enumerate(word[0])]
    return word[1](*(k if n == "k" else _Hole(n) for n in names))


def _shapes():
    for table in (VALUES, SINCE, CONDITIONS):
        for parts, tree, said in table.values():
            for k, which in ((1, "the latest swing low"), (2, "the swing low before it")) if "{k}" in said else ((1, ""),):
                word = (parts, tree, said.replace("{k}", which))
                yield word, _shape(word, k)


_SURE = _sure(_Hole("c"))
#: the widest shapes first: "the upper band" before the average inside it
_KNOWN = sorted(_shapes(), key=lambda p: -len(repr(p[1])))
_BARS_SAID = {"open": "the open", "high": "the high", "low": "the low", "close": "the close", "volume": "volume"}
_SIGNS = {">": "above", ">=": "at or above", "<": "below", "<=": "at or below", "==": "equal to", "!=": "not equal to"}
_MATHS_SAID = {"+": "plus", "-": "minus", "*": "times", "/": "divided by"}


def _match(node) -> Optional[tuple[Word, dict]]:
    for word, shape in _KNOWN:
        got: dict = {}
        if _fits(shape, node, got):
            return word, got
    return None


def _bare(s: str) -> str:
    return s[4:] if s.startswith("the ") else s


def _times_of(node) -> Optional[tuple[dict, dict, int]]:
    chain, k = node, 1
    while isinstance(chain, dict) and chain.get("type") == "op" and chain.get("name") == "+":
        chain, k = chain["args"][0], k + 1
    if isinstance(chain, dict) and chain.get("name") == "valuewhen":
        e, c = chain["args"][0], chain["args"][1]
        if k <= MAX_TIMES and node == times(c, e, k) and _yes_no(c):
            return c, e, k
    return None


def _yes_no(node) -> bool:
    from api.services import scan_definition
    return scan_definition.is_boolean_tree(node)


def _open_up(node: dict) -> dict:
    """What `_sure` holds: said and looked at as itself."""
    got: dict = {}
    return got["c"] if _fits(_SURE, node, got) and _yes_no(got["c"]) else node


def _and_parts(node: dict) -> list[dict]:
    node = _open_up(node)
    return [p for a in node["args"] for p in _and_parts(a)] if node.get("type") == "op" and node.get("name") == "&&" else [node]


def _after(c: dict, e: dict) -> dict:
    """The condition without what goes without saying after the event: that the event was there."""
    kept = [p for p in _and_parts(c) if not (_fits(_shape(CONDITIONS["within"]), p, got := {}) and got["c"] == e)] or [c]
    out = kept[0]
    for p in kept[1:]:
        out = _both(out, p)
    return out


def _list(names: list[str]) -> str:
    return f"{', '.join(names[:-1])} and {names[-1]}"


#: values that are a price when what they are of is one
_OF_PRICES = [w[k][2] for w, ks in ((VALUES, ("sma", "ema", "wma", "highest", "lowest", "at_highest", "at_lowest", "at_swing_low")), (SINCE, ("value_at", "highest_since", "lowest_since"))) for k in ks]
_BANDS = [VALUES[k][2] for k in ("bb_upper", "bb_lower")]


def _is_price(node) -> bool:
    if node.get("type") == "series":
        return node["name"] in ("open", "high", "low", "close")
    if node.get("type") in ("offset", "tf", "sym"):
        return _is_price(node["args"][0])
    known = _match(node)
    return bool(known) and (known[0][2] in _BANDS or "x" in known[1] and any(known[0][2].startswith(s.split("{k}")[0]) for s in _OF_PRICES) and _is_price(known[1]["x"]))


def _a_little_off(node) -> Optional[tuple[dict, float]]:
    """A price times 0.7 is that price minus 30%, and anything else times 1.1 is that plus 10%, up to a quarter away: (what it is
    of, how many percent), or None. "Half its average volume" stays times 0.5."""
    x, k = node["args"] if node["args"][1].get("type") == "num" else node["args"][::-1]
    if k.get("type") != "num" or x.get("type") == "num" or k["value"] == 1:
        return None
    if not (0 < k["value"] < 2 if _is_price(x) else .75 <= k["value"] <= 1.25):
        return None
    percent = lambda n: (m := _match(n)) and m[0][2] in [VALUES[p][2] for p in PERCENT] or any(map(percent, n.get("args", ())))   # noqa: E731
    if percent(x):                                                          # "the 5-day change plus 1%" could be read two ways
        return None
    return x, round((k["value"] - 1) * 100, 4)


def _is_sum(node) -> bool:
    return node.get("type") == "op" and node.get("name") in _MATHS_SAID and not _match(node)


def _in_sum(node, u, within: str, second: bool) -> str:
    """A part of a sum, in brackets where the words could be read another way: "0.5 times (the high minus the low)"."""
    own = node.get("name")
    loose = _is_sum(node) and (own in "+-" and (within in "*/" or within == "-" and second) or within == "/" and second or own == "*" and bool(_a_little_off(node)))
    return f"({words(node, u)})" if loose else words(node, u)


def _said_number(node, beside, u) -> str:
    known = _match(beside if beside.get("name") != "abs" else beside["args"][0])
    number = node["args"][0] if node.get("name") == "u-" else node
    return words(node, u) + ("%" if number.get("type") == "num" and known and known[0][2] in [VALUES[p][2] for p in PERCENT] else "")


def words(node: dict, u: str = "day") -> str:
    """A value or a condition in words. `u`: what one bar is."""
    node = _open_up(node)
    kind, name = node.get("type"), node.get("name")
    if kind == "num":
        return f"{node['value']:,}" if isinstance(node["value"], int) else f"{node['value']:,.10g}"
    if kind == "series":
        return _BARS_SAID.get(name, name)
    if kind == "sym":
        inner, who = node["args"][0], BENCHMARKS.get(node["value"], node["value"])
        return f"{words(inner, u)} for {who}" if _yes_no(inner) else f"{who}'s {_bare(words(inner, u))}"
    if kind == "tf":
        unit, inner = UNIT[node["value"]], node["args"][0]      # the engine reads the period before the one the bar is in
        return f"as of last {unit}, {words(inner, unit)}" if _yes_no(inner) else f"{words(inner, unit)} as of last {unit}"
    if kind == "op" and name in _SIGNS:
        return _compared(node, u)
    known = _match(node)
    if known:
        (_parts, _tree, said), got = known
        return _filled(said, got, u)
    if kind == "offset":
        return _earlier(node["args"][0], node["value"], u)
    if name in ("min", "max"):
        same, rest = [node["args"][0]], node["args"][1]
        while rest.get("name") == name:
            same, rest = [*same, rest["args"][0]], rest["args"][1]
        each = [*same, rest]
        return f"the {'lowest' if name == 'min' else 'highest'} of {_list([words(a, u) for a in each])}"
    args = [words(a, u) for a in node.get("args", ())]
    if kind == "op":
        if name == "&&":
            return _list([words(p, u) for p in _and_parts(node)])
        if name == "||":
            return f"either {args[0]}, or {args[1]}"
        if name == "!":
            return f"not {args[0]}"
        if name == "u-":
            return f"-{args[0]}" if node["args"][0].get("type") == "num" else f"minus {args[0]}"
        near = _a_little_off(node) if name == "*" else None
        if near:
            what = f"({words(near[0], u)})" if _is_sum(near[0]) else words(near[0], u)
            return f"{what} {'plus' if near[1] > 0 else 'minus'} {abs(near[1]):g}%"
        if name in _MATHS_SAID:
            a, b = node["args"]
            return f"{_in_sum(a, u, name, False)} {_MATHS_SAID[name]} {_in_sum(b, u, name, True)}"
    if name == "abs":
        return f"{args[0]}, up or down,"
    return f"{name}({', '.join(args)})"


def _filled(said: str, got: dict, u: str) -> str:
    if said == SINCE["value_at"][2] and got["x"].get("type") == "offset":
        n = got["x"]["value"]
        return f"{words(got['x']['args'][0], u)} {'the ' + u if n == 1 else f'{n} {u}s'} before it"
    if "e" in got and "c" in got:
        got = {**got, "c": _after(got["c"], got["e"])}
    text = {k: (v if isinstance(v, (int, float)) else words(v, u)) for k, v in got.items()}
    if "x" in text:
        if got["x"].get("type") == "op" and got["x"].get("name") in _MATHS_SAID and not _match(got["x"]):
            text["x"] = f"({text['x']})"
        text["of"] = "" if got["x"] == C else f" of {_bare(text['x'])}"
        text["x"] = _bare(text["x"]) if "{of}" in said or "est {x}" in said or "total {x}" in said else text["x"]
    if "y" in text:
        text["y"] = _bare(text["y"])
    if "n" in text and got["n"] == 1:
        said = said.replace("the last {n} {u}s", "the last {u}")
    return said.format(u=u, **text)


def _earlier(inner: dict, n: int, u: str) -> str:
    """ "the highest high of the 20 days before", "the close 3 days earlier"."""
    if n == 1:
        for word, shape in _KNOWN:
            got: dict = {}
            if "the last {n} {u}s" in word[2] and _fits(shape, inner, got):
                return _filled(word[2].replace("the last {n} {u}s", "the {n} {u}s before"), got, u)
    said = words(inner, u)
    if n == 1 and " the last " in f" {said}" and f" {u}s" in said:
        return said.replace("the last ", "the ", 1).replace(f" {u}s", f" {u}s before", 1)
    return f"{said} {'the ' + u + ' before' if n == 1 else f'{n} {u}s earlier'}"


_MANY = {">=": "at least {k}", ">": "more than {k}", "<=": "at most {k}", "<": "fewer than {k}", "==": "exactly {k}", "!=": "other than {k}"}


def _counted(node, u) -> Optional[str]:
    """ "on at least 3 of the last 5 days: ..." for a count compared with a number."""
    left, right = node["args"]
    if right.get("type") != "num":
        return None
    many = _MANY[node["name"]].format(k=words(right))
    of = _times_of(left)
    if of:
        return f"{many} of the last {of[2]} times there was {words(of[1], u)}: {words(of[0], u)}"
    if left.get("name") == "sum" and _yes_no(left["args"][0]):
        return f"on {many} of the last {left['args'][1]['value']} {u}s: {words(left['args'][0], u)}"
    got: dict = {}
    if _fits(_shape(SINCE["count_since"]), left, got):
        return f"after that, on {many} {u}{'' if right['value'] == 1 else 's'}: {words(_after(got['c'], got['e']), u)}"
    return None


def _compared(node, u) -> str:
    sign, (a, b) = node["name"], node["args"]
    if a.get("type") == "tf" and (b.get("type") == "num" or (b.get("type") == "tf" and b["value"] == a["value"])):
        return words({**a, "args": [_op(sign, a["args"][0], b if b["type"] == "num" else b["args"][0])]}, u)
    for word in (CONDITIONS["within"], CONDITIONS["every"], CONDITIONS["every_since"]):
        got: dict = {}
        if _fits(_shape(word), node, got) and _yes_no(got["c"]):
            return _filled(word[2], got, u)
    counted = _counted(node, u)
    if counted:
        return counted
    if a == C and b == _ago(C, 1) and sign in "<>":
        return f"{'an up' if sign == '>' else 'a down'} {u}"
    if node == _swing_low():
        return "a swing low"
    if a == _shape(VALUES["close_position"]) and b.get("type") == "num" and sign in _SIGNS and 0 < b["value"] < 1 and sign not in ("==", "!="):
        top = sign in (">", ">=")
        return f"the close in the {'top' if top else 'bottom'} {(1 - b['value'] if top else b['value']) * 100:.10g}% of the {u}'s range"
    for best, side in (("highest", ">="), ("lowest", "<=")):
        if sign in ("==", side) and b.get("name") == best and b["args"][0] == a:
            return words(b, u)
    if a.get("type") == "series" and b.get("name") in ("sma", "ema", "wma") and b["args"][0] == a and a != C:
        return f"{words(a, u)} {_SIGNS[sign]} its {_bare(words(b, u)).split(' of ')[0]}"
    return f"{words(a, u)} {_SIGNS[sign]} {_said_number(b, a, u)}".replace(",,", ",")


def pieces(tree: dict) -> list[tuple[dict, str]]:
    """The parts that must all hold, each with the bars it is about ("D", "W" or "M"). A part said twice is one part."""
    out: list = []

    def walk(node, tf):
        node = _open_up(node)
        if node.get("type") == "op" and node.get("name") == "&&":
            for a in node["args"]:
                walk(a, tf)
        elif node.get("type") == "tf" and node["args"][0].get("name") == "&&":
            walk(node["args"][0], node["value"])
        elif node.get("type") == "tf":
            walk(node["args"][0], node["value"])
        elif (node, tf) not in out:
            out.append((node, tf))
    walk(tree, "D")
    return out


def say(tree: dict) -> list[str]:
    """The rule in plain lines, one for each part, read off the tree that is run."""
    lines = []
    for node, tf in pieces(tree):
        s = words(node if tf == "D" else {"type": "tf", "value": tf, "args": [node]})
        lines.append(s[:1].upper() + s[1:])
    return lines


# ── the scan it is ────────────────────────────────────────────────────────────────────────────────────

def _spelled(tree: dict) -> str:
    """The tree as formula text, for the formula builder. `formula_for` knows every name but a running value's own (`state1`), so
    that one is spelled through a name no rule can hold."""
    from api.services.definition_concierge import formula_for

    def swap(n):
        if isinstance(n, dict):
            return _bar("minute") if n == SELF else {k: swap(v) for k, v in n.items()}
        return [swap(v) for v in n] if isinstance(n, list) else n
    return re.sub(r"\bminute\b", SELF["name"], formula_for(swap(tree)))      # no rule can hold the minute: its bars are days


def definition(text: str, name: str = "") -> dict:
    """The rule as the scan document a member's scans are stored as, stamped as a new one is when it is saved, so what is run
    before it is saved and what the nightly sweep runs are one scan. RuleError when the engine would not run it."""
    from api.services import ast_freshness, ast_interpret, ast_lint, scan_definition, user_definitions
    from api.services.ast_budget import BudgetExceeded, check_budget
    tree = read(text)
    try:
        check_budget(tree, None)
        if ast_lint.lint_repaint(tree)["mode"] != "non-repainting":
            raise RuleError("a rule may only read bars that are finished")
        source = _spelled(tree)
        short = " ".join(name.split())[:60] or say(tree)[0][:60]
        doc = {
            "schemaVersion": 1, "id": "u_000000000000", "version": 1,
            "compute": {"kind": "ast", "fn": user_definitions.ast_hash(tree), "rev": 1, "ast": tree, "source": source},
            "meta": {"name": short, "shortName": short[:24], "category": "Custom", "description": ". ".join(say(tree))[:600], "tags": ["custom"], "tier": "premium",
                     "repaint": "non-repainting", "freshness": ast_freshness.freshness_for(tree)["mode"], "semantics": ast_interpret.SEMANTICS_UNKNOWN_PROPAGATES},
            "placement": {"target": "pane", "pane": {"height": 0.15}}, "inputs": [],
            "plots": [{"key": "value", "label": short[:24], "style": "line", "color": "#c9a84c", "width": 2, "role": "primary", "legend": {"label": short[:24]}}],
        }
        scan_definition.assert_scannable(doc)
        refused = user_definitions.consumer_refusal("sweep", user_definitions.requirement_tags(doc), doc)
        if refused:
            raise RuleError(f"the engine cannot run it: {refused[:200]}")
    except RuleError:
        raise
    except (BudgetExceeded, scan_definition.ScanRefused, ValueError) as exc:
        raise RuleError(f"the engine cannot run it: {str(exc)[:200]}") from exc
    return doc


def handle(doc: dict) -> str:
    """The name its answers are filed under."""
    from api.services import scan_definition
    return scan_definition.def_hash(doc)


@functools.lru_cache(maxsize=1024)
def handle_now(text: str) -> Optional[str]:
    """The handle these words are filed under today, or None when they can no longer be read. A saved list holds the handle of the
    day it was made; a rule read better since then is filed under another."""
    try:
        return handle(definition(text))
    except RuleError:
        return None


# ── when it happened, on one stock ────────────────────────────────────────────────────────────────────

MAX_DAYS_SAID = 4


def _day(t) -> str:
    s = str(int(t))
    return f"{s[:4]}-{s[4:6]}-{s[6:8]}" if len(s) == 8 else datetime.datetime.fromtimestamp(int(t), datetime.timezone.utc).date().isoformat()


def _looked_at(node, tree) -> Optional[tuple[dict, dict | None, int]]:
    """(the condition whose days are worth naming, the event they are counted from, how many bars back)."""
    got: dict = {}
    node = _open_up(node)
    if _fits(_shape(CONDITIONS["every_since"]), node, got) or (node.get("name") in _MANY and _fits(_shape(SINCE["count_since"]), node["args"][0], got)):
        return _both(got["c"], _op("!", got["e"])), got["e"], MAX_WINDOW["D"]
    if node.get("name") in _MANY and node["args"][0].get("name") == "sum" and _yes_no(node["args"][0]["args"][0]):
        return node["args"][0]["args"][0], None, node["args"][0]["args"][1]["value"]
    of = _times_of(node["args"][0]) if node.get("name") in _MANY else None
    if of:
        return _both(of[0], of[1]), None, MAX_WINDOW["D"]
    return None


def evidence(tree: dict, bars: list, *, symbols: Optional[dict] = None) -> list[dict]:
    """[{"text", "days": the latest days it was true on, "n": how many there were}] for one stock's daily bars, oldest first.
    A part about the last bar alone has no days, and neither has one on weekly or monthly bars."""
    from api.services import ast_interpret
    opts = {"tf": "D", "symbols": symbols or {}, "semantics": ast_interpret.SEMANTICS_UNKNOWN_PROPAGATES}
    run = lambda t: ast_interpret.interpret(t, bars, opts=opts)      # noqa: E731
    out = []
    for (node, tf), text in zip(pieces(tree), say(tree)):
        row: dict = {"text": text, "days": [], "n": 0}
        found = _looked_at(node, tree) if tf == "D" and bars else None
        if found:
            cond, event, back = found
            start = max(0, len(bars) - back)
            if event is not None:
                start = max((i for i, v in enumerate(run(event)) if v), default=len(bars))
            hit = [i for i, v in enumerate(run(cond)) if v and i >= start]
            if _times_of(node["args"][0]):
                when = [i for i, v in enumerate(run(_times_of(node["args"][0])[1])) if v][-_times_of(node["args"][0])[2]:]
                hit = [i for i in hit if when and i >= when[0]]
            row.update(days=[_day(bars[i]["t"]) for i in hit[-MAX_DAYS_SAID:]], n=len(hit))
        out.append(row)
    return out
