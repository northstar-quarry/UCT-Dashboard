"""Custom-metric expressions (design §2.5): arithmetic over a table's own columns, parsed into a small AST.

  expr   := term (("+" | "-") term)*
  term   := unary (("*" | "/") unary)*
  unary  := "-" unary | atom
  atom   := number | field | "(" expr ")"

* TOKENS: study/expr_lex.py, a drift-tested COPY of the screener grammar's lexer pieces (`_TOKEN`, `Tok`, `SUFFIX`,
  `MAX_TEXT`, `_plain_number`): fields, numbers with k / m / b / t suffixes, `+ - * /`, parentheses. The grammar's
  `tokenize` gate (arithmetic refused while the screener's FT-029 v2 flag is off) is not applied (AUDIT S6: approved).
  Same rules: `-` is an operator only before a space or `(`, so `a-b` reads as one name and `-5` as a number.
  Strings, comparisons, scopes and lists are refused.
* NO CODE EXECUTION: no eval, no attribute access, no strings, no loops, no regex of the member's. Functions
  (`abs`, `log`, `sma`, …) are not in this version and are refused with a sentence.
* BOUNDS: at most 20 AST nodes and depth 8 (a number, a field, a unary minus and each operator are one node each;
  parentheses are not nodes). Anything else is refused with a clear sentence.
* FIELDS: only the input table's numeric columns. A hidden field (scan/hidden.py, F-16 and flow) is refused with
  the F-16 sentence BEFORE anything else, an unknown one with the nearest names.
* UNITS (AUDIT S6), under + and -: two different declared units are refused (a percent and a price); a column with
  NO declared unit beside a unit-bearing side is refused, naming the column; a COMPOUND side (a product or ratio
  that involves a unit, which is not one unit) beside any column is refused. A number scales any side; columns
  without a declared unit combine with each other. `UNITS_RULE` is the member's sentence.
* NULL SEMANTICS (the grammar's rule): an unknown input gives null and nulls propagate; division by zero gives null
  and is COUNTED; a non-finite result (overflow) gives null and is COUNTED. Never 0, never an error.
* DETERMINISTIC: evaluation is left to right over IEEE doubles; the same row gives the same value.

The AST uses the screener's `arith` leaf shapes (`{"f": key}`, `{"n": number}`, `{"o": op, "a", "b"}`) plus
`{"neg": x}`, so a pure-arithmetic metric can be pushed down to the screener unchanged (ops/metric.py).
"""
from __future__ import annotations

import difflib
import math
from dataclasses import dataclass
from typing import Any, Optional

MAX_NODES = 20
MAX_DEPTH = 8
MAX_NAME = 40
ADD_OPS, MUL_OPS = ("+", "-"), ("*", "/")
#: column types that are not numbers (a metric can't read them)
NON_NUMERIC = frozenset({"text", "date", "bool", "enum", "ticker"})
#: unit kinds (bind): a bare number, one declared unit, a column with NO declared unit, a product / ratio with a unit
BARE, UNIT, UNDECLARED, COMPOUND = "bare", "unit", "undeclared", "compound"
#: the units rule, as the member reads it (a note on every metric that reads a column with no declared unit)
UNITS_RULE = ("a column with no declared unit can be added to or subtracted from numbers and other columns without a "
              "unit, never from a column that has a unit or from a product or ratio that involves one")
#: row-level reasons a value is null (counted by the metric operator)
NULL_INPUT, DIV_ZERO, NON_FINITE = "null_input", "div_by_zero", "non_finite"


class ExprError(ValueError):
    """A sentence the member can act on."""


@dataclass(frozen=True)
class Expr:
    ast: dict
    fields: tuple          # field keys read, in first-use order
    nodes: int
    depth: int


def _lex(text: str) -> list:
    from api.services.uct_agent.study import expr_lex as G
    if not isinstance(text, str) or not text.strip():
        raise ExprError("a metric needs an expression, like price * avg_volume_30d")
    if len(text) > G.MAX_TEXT:
        raise ExprError(f"a metric expression is limited to {G.MAX_TEXT} characters")
    out, i = [], 0
    while i < len(text):
        m = G._TOKEN.match(text, i)
        if not m:
            raise ExprError(f"I can't read '{text[i]}' at position {i + 1} in the metric")
        kind = m.lastgroup
        if kind == "ws":
            i = m.end()
            continue
        if kind in ("str", "op", "scope") or (kind == "punct" and m.group() not in "()"):
            raise ExprError(f"'{m.group()}' at position {m.start() + 1} is not allowed in a metric: use fields, "
                            "numbers, + - * / and parentheses")
        out.append(G.Tok(kind, m.group(), m.start()))
        i = m.end()
    return out


class _Parser:
    def __init__(self, toks: list):
        self.toks, self.i, self.nodes, self.parens = toks, 0, 0, 0
        self.fields: list = []

    def peek(self):
        return self.toks[self.i] if self.i < len(self.toks) else None

    def _node(self, n: dict) -> dict:
        self.nodes += 1
        if self.nodes > MAX_NODES:
            raise ExprError(f"a metric can hold at most {MAX_NODES} terms and operators")
        return n

    def _is(self, ops) -> bool:
        t = self.peek()
        return t is not None and t.kind == "arith" and t.text in ops

    def parse(self) -> dict:
        node = self.expr()
        t = self.peek()
        if t is not None:
            raise ExprError(f"unexpected '{t.text}' at position {t.pos + 1} in the metric "
                            "(write a space after a minus: a - b)")
        return node

    def expr(self) -> dict:
        node = self.term()
        while self._is(ADD_OPS):
            op = self.toks[self.i].text
            self.i += 1
            node = self._node({"o": op, "a": node, "b": self.term()})
        return node

    def term(self) -> dict:
        node = self.unary()
        while self._is(MUL_OPS):
            op = self.toks[self.i].text
            self.i += 1
            node = self._node({"o": op, "a": node, "b": self.unary()})
        return node

    def unary(self) -> dict:
        if self._is(("-",)):
            self.i += 1
            return self._node({"neg": self.unary()})
        return self.atom()

    def atom(self) -> dict:
        from api.services.uct_agent.study import expr_lex as G
        t = self.peek()
        if t is None:
            raise ExprError("the metric ends too early")
        self.i += 1
        if t.kind == "punct" and t.text == "(":
            self.parens += 1
            if self.parens > MAX_DEPTH:
                raise ExprError(f"a metric can nest at most {MAX_DEPTH} levels")
            node = self.expr()
            close = self.peek()
            if close is None or close.kind != "punct" or close.text != ")":
                raise ExprError("a parenthesis in the metric is not closed")
            self.i += 1
            self.parens -= 1
            return node
        if t.kind == "num":
            if t.text.endswith("%"):
                raise ExprError(f"'{t.text}': inside a metric write the plain number (a percent field's 5% is 5)")
            return self._node({"n": G._plain_number(t)})
        if t.kind == "word":
            if self._next_is_paren():
                raise ExprError(f"functions like {t.text}(...) are not in metrics yet; use + - * / and parentheses")
            key = t.text.lower()
            if key not in self.fields:
                self.fields.append(key)
            return self._node({"f": key})
        raise ExprError(f"expected a number or a field at position {t.pos + 1} in the metric, found '{t.text}'")

    def _next_is_paren(self) -> bool:
        t = self.peek()
        return t is not None and t.kind == "punct" and t.text == "("


def depth_of(ast: dict) -> int:
    if "o" in ast:
        return 1 + max(depth_of(ast["a"]), depth_of(ast["b"]))
    if "neg" in ast:
        return 1 + depth_of(ast["neg"])
    return 1


def parse(text: Any, *, check_hidden: bool = True) -> Expr:
    """The AST of a metric expression, or ExprError. PURE apart from the static hidden-field registry.
    `check_hidden=False` is for the plan validator only, which refuses hidden fields itself (code `hidden_field`,
    the F-16 sentence) through the operator's `columns_used`."""
    from api.services.uct_agent.scan import hidden
    p = _Parser(_lex(text))
    ast = p.parse()
    why = hidden.refusal_for(p.fields) if check_hidden else None
    if why:
        raise ExprError(why)
    if not p.fields:
        raise ExprError("a metric needs at least one field")
    d = depth_of(ast)
    if d > MAX_DEPTH:
        raise ExprError(f"a metric can nest at most {MAX_DEPTH} levels")
    return Expr(ast=ast, fields=tuple(p.fields), nodes=p.nodes, depth=d)


def fields_of(text: Any) -> tuple:
    """The fields a metric reads, or () when it does not parse (the plan validator's hidden-field check)."""
    try:
        return parse(text, check_hidden=False).fields
    except ExprError:
        return ()


def _unit(col: dict) -> Optional[str]:
    u = col.get("unit")
    if u is None and col.get("type") == "percent":
        return "%"
    return u if isinstance(u, str) and u else None


def bind(e: Expr, columns: list) -> dict:
    """{field: column} for every field the metric reads, checked against the input's columns, plus `unit` of the
    result (None when it is not one declared unit) and `undeclared` (the columns read with no declared unit).
    Refuses unknown and non-numeric fields and the unit combinations the UNITS rule refuses."""
    by_key = {c["key"].lower(): c for c in columns if isinstance(c.get("key"), str)}
    numeric = sorted(k for k, c in by_key.items() if c.get("type") not in NON_NUMERIC)
    out = {}
    for f in e.fields:
        c = by_key.get(f)
        if c is None:
            near = difflib.get_close_matches(f, numeric, n=3, cutoff=0.6)
            hint = f"; did you mean {', '.join(near)}?" if near else ""
            raise ExprError(f"'{f}' is not a column of this table{hint}")
        if c.get("type") in NON_NUMERIC:
            raise ExprError(f"'{f}' is not a number, so it cannot be used in a metric")
        out[f] = c

    undeclared: list = []

    def unit(n) -> tuple:
        """(kind, detail): (BARE, None) a number; (UNIT, u) one declared unit; (UNDECLARED, column) a column with no
        declared unit; (COMPOUND, None) a product or ratio that involves a unit (it is not one unit)."""
        if "f" in n:
            u = _unit(out[n["f"]])
            if u is None:
                if n["f"] not in undeclared:
                    undeclared.append(n["f"])
                return UNDECLARED, n["f"]
            return UNIT, u
        if "n" in n:
            return BARE, None
        if "neg" in n:
            return unit(n["neg"])
        (ka, va), (kb, vb) = unit(n["a"]), unit(n["b"])
        if n["o"] in ADD_OPS:
            if ka == BARE:                                   # a number added to anything keeps its kind
                return kb, vb
            if kb == BARE:
                return ka, va
            if {ka, kb} == {UNIT, UNDECLARED}:
                col, u = (va, vb) if ka == UNDECLARED else (vb, va)
                raise ExprError(f"a metric can't add or subtract {col}, which has no declared unit, and a {u} value")
            if COMPOUND in (ka, kb):
                raise ExprError("a metric can't add or subtract a product or ratio of columns and another column")
            if ka == kb == UNIT and va != vb:
                raise ExprError(f"a metric can't add or subtract a {va} and a {vb} value")
            return ka, va
        if kb == BARE:                                       # x * 2, x / 2: still x's kind
            return ka, va
        if ka == BARE and n["o"] == "*":                     # 2 * x
            return kb, vb
        if ka in (BARE, UNDECLARED) and kb == UNDECLARED:    # nothing declared: still nothing declared
            return UNDECLARED, va if ka == UNDECLARED else vb
        return COMPOUND, None

    kind, detail = unit(e.ast)
    return {"columns": out, "unit": detail if kind == UNIT else None, "undeclared": list(undeclared)}


def _cell(v) -> Optional[float]:
    if v is None or isinstance(v, bool) or not isinstance(v, (int, float)):
        return None
    f = float(v)
    return f if math.isfinite(f) else None


def evaluate(ast: dict, row: dict) -> tuple:
    """(value, None) or (None, reason) with reason NULL_INPUT / DIV_ZERO / NON_FINITE: the FIRST reason met, left to
    right. Deterministic; never raises on data."""
    if "n" in ast:
        return float(ast["n"]), None
    if "f" in ast:
        v = _cell(row.get(ast["f"]))
        return (v, None) if v is not None else (None, NULL_INPUT)
    if "neg" in ast:
        v, why = evaluate(ast["neg"], row)
        return (None, why) if why else (-v, None)
    a, wa = evaluate(ast["a"], row)
    if wa:
        return None, wa
    b, wb = evaluate(ast["b"], row)
    if wb:
        return None, wb
    op = ast["o"]
    if op == "/":
        if b == 0:
            return None, DIV_ZERO
        r = a / b
    elif op == "*":
        r = a * b
    elif op == "+":
        r = a + b
    else:
        r = a - b
    if not math.isfinite(r):
        return None, NON_FINITE
    return r, None
