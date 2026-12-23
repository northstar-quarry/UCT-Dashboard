"""Ratio / spread symbols (`QQQ/SPY`, `(XLK+XLC)/SPY`, `1/SPY`): the server's reader.

A ratio is not an instrument: it has no bars, quote or company of its own. Its value is the expression over its LEGS'
values. The browser computes charts and quotes itself; the server needs this for price alerts and for jobs that read
member symbols (they take the legs: `expand`).

⛔ THE TWIN OF app/src/lib/ratioSymbol.js. The grammar, the canonical spelling and the leg order must not drift: both
read `app/src/lib/ratioSymbol.cases.json` in their tests (tests/test_ratio_symbol.py). The grammar is described there.
"""
from __future__ import annotations

import math
import re
from decimal import Decimal
from functools import lru_cache
from typing import Callable, Iterable, NamedTuple, Optional

MAX_LEGS = 10
MAX_LENGTH = 120

_HAS_OP = re.compile(r"[/*+^()÷×−–-]")
_TICKER = re.compile(r"^[A-Z$][A-Z0-9.:$_&]*$")
_CLASS = re.compile(r"^(?:[A-Z]|USDT?|WS|WT|UN|RT|P[A-Z]|OLD|(?:19|20)[0-9][0-9])$")
# the second part a warrant suffix takes: its series letter (`NE-WS-A` is one ticker; the browser's SERIES_AFTER)
_SERIES_AFTER = re.compile(r"^(?:WS|WT)$")
_SERIES = re.compile(r"^[A-Z]$")
_NUMBER = re.compile(r"(?:[0-9]+\.?[0-9]*|\.[0-9]+)(?![A-Z0-9.:])")
_WORD = re.compile(r"[A-Z0-9$][A-Z0-9.:$_&]*")
_PREC = {"+": 1, "-": 1, "*": 2, "/": 2, "neg": 3, "^": 4}


class Ratio(NamedTuple):
    symbol: str                      # the canonical spelling
    legs: tuple                      # ordinary symbols, in order of first use
    ast: tuple                       # ("sym", s) | ("num", v) | ("neg", a) | (op, a, b)

    def value(self, prices: dict) -> Optional[float]:
        """The expression over `prices[leg]`, or None when a leg has no price or the result is not a number."""
        try:
            v = _eval(self.ast, prices)
        except (KeyError, TypeError, ValueError, ZeroDivisionError, OverflowError):
            return None
        return float(v) if isinstance(v, (int, float)) and math.isfinite(v) else None


def _eval(n: tuple, prices: dict):
    k = n[0]
    if k == "sym":
        return float(prices[n[1]])
    if k == "num":
        return n[1]
    a = _eval(n[1], prices)
    if k == "neg":
        return -a
    b = _eval(n[2], prices)
    if k == "+":
        return a + b
    if k == "-":
        return a - b
    if k == "*":
        return a * b
    if k == "/":
        return a / b
    return a ** b                    # a fractional power of a negative is complex: refused by `value`


def _tokenize(text: str) -> Optional[list]:
    s = text.upper().replace("÷", "/").replace("×", "*").replace("−", "-").replace("–", "-")
    out: list = []
    i, want = 0, True
    while i < len(s):
        ch = s[i]
        if ch.isspace():
            i += 1
        elif ch == "(" or ch == ")":
            if (ch == "(") != want:
                return None
            out.append((ch, None))
            i += 1
        elif want and ch == "-":
            out.append(("neg", None))
            i += 1
        elif want:
            m = _NUMBER.match(s, i)
            if m:
                v = float(m.group())
                if len(m.group()) > 15 or 0 < v < 1e-6:        # (JS prints it as 1e-7, which would not read back)
                    return None
                out.append(("num", v))
                i, want = m.end(), False
                continue
            caret = "^" if ch == "^" else ""
            m = _WORD.match(s, i + len(caret))
            if not m:
                return None
            sym, end = m.group(), m.end()
            if s[end:end + 1] == "-":
                x = _WORD.match(s, end + 1)
                if x and _CLASS.match(x.group()):
                    sym, end = f"{sym}-{x.group()}", x.end()
                    y = _WORD.match(s, end + 1) if _SERIES_AFTER.match(x.group()) and s[end:end + 1] == "-" else None
                    if y and _SERIES.match(y.group()):
                        sym, end = f"{sym}-{y.group()}", y.end()
            if not _TICKER.match(sym.split("-")[0]) and not re.search("[A-Z]", sym):
                return None
            if sym[-1] in ":.":
                return None
            out.append(("sym", caret + sym))
            i, want = end, False
        elif ch in "+-*/^":
            out.append((ch, None))
            i, want = i + 1, True
        else:
            return None
    return None if want else out


def _to_ast(tokens: list) -> Optional[tuple]:
    pos = 0

    def expr(least: int):
        nonlocal pos
        if pos >= len(tokens):
            return None
        k, v = tokens[pos]
        pos += 1
        if k == "neg":
            a = expr(_PREC["neg"])
            left = ("neg", a) if a else None
        elif k in ("num", "sym"):
            left = (k, v)
        elif k == "(":
            left = expr(0)
            if pos >= len(tokens) or tokens[pos][0] != ")":
                return None
            pos += 1
        else:
            return None
        while left:
            op = tokens[pos][0] if pos < len(tokens) else None
            prec = _PREC.get(op, 0) if op != "neg" else 0
            if not prec or prec < least:
                return left
            pos += 1
            right = expr(prec if op == "^" else prec + 1)
            left = (op, left, right) if right else None
        return None

    ast = expr(1)
    return ast if ast and pos == len(tokens) else None


def _num(v: float) -> str:
    return str(int(v)) if v == int(v) else format(Decimal(repr(v)), "f")


def _print(n: tuple) -> str:
    k = n[0]
    if k == "sym":
        return n[1]
    if k == "num":
        return _num(n[1])

    def prec(x):
        return _PREC.get(x[0], 9)

    def wrap(x, on):
        return f"({_print(x)})" if on else _print(x)

    if k == "neg":
        return "-" + wrap(n[1], prec(n[1]) <= _PREC["neg"])
    power = k == "^"
    a = wrap(n[1], prec(n[1]) <= _PREC["^"] if power else prec(n[1]) < prec(n))
    on_b = prec(n[2]) < _PREC["^"] if power else prec(n[2]) <= prec(n)
    on_b = on_b or n[2][0] == "neg"
    b = wrap(n[2], on_b)
    if k == "-" and not on_b and re.search(r"[A-Z]$", re.sub(r"[0-9.]+$", "", a)):
        head = re.match(r"[A-Z0-9.:$_&]+", b)
        if head and _CLASS.match(head.group()):
            b = f"({b})"
    if power and b[0] == "^":
        b = f"({b})"
    return f"{a}{k}{b}"


def _legs(n: tuple, out: list) -> list:
    if n[0] == "sym":
        if n[1] not in out:
            out.append(n[1])
    elif n[0] != "num":
        for x in n[1:]:
            _legs(x, out)
    return out


@lru_cache(maxsize=2048)
def _parse(text: str) -> Optional[Ratio]:
    tokens = _tokenize(text)
    ast = _to_ast(tokens) if tokens else None
    if not ast or ast[0] in ("sym", "num"):
        return None
    legs = _legs(ast, [])
    if not legs or len(legs) > MAX_LEGS or any(s.startswith(("ECON:", "$")) for s in legs):
        return None
    return Ratio(_print(ast), tuple(legs), ast)


def parse(text) -> Optional[Ratio]:
    """The ratio `text` names, or None (an ordinary ticker, a number, anything malformed)."""
    if not isinstance(text, str) or len(text) > MAX_LENGTH or not _HAS_OP.search(text):
        return None
    return _parse(text)


def is_ratio(sym) -> bool:
    return parse(sym) is not None


def expand(symbols: Iterable[str]) -> list:
    """`symbols` with every ratio replaced by its legs, each once, in order."""
    out: dict = {}
    for s in symbols:
        r = parse(s)
        for x in (r.legs if r else (s,)):
            out[x] = None
    return list(out)


def add_prices(prices: dict, symbols: Iterable[str], price_of: Callable = lambda row: row) -> dict:
    """`{ratio: value}` for each ratio in `symbols` whose legs all have a price in `prices` (`price_of(row)` reads one)."""
    out = {}
    for s in symbols:
        r = parse(s)
        if not r:
            continue
        v = r.value({x: price_of(prices[x]) for x in r.legs if prices.get(x) is not None})
        if v is not None:
            out[s] = v
    return out
