"""⭐⭐ (2026-12-02, hidden set H14) A MEMBER'S OWN JOURNAL SERIES IS NEVER A PRICE, IN ANY LANE THAT READS ONE.

THE FINDING (a sealed hidden-set run, paraphrased). A member asked for a line at the average cost of their position, taken
from their broker account. The build read ``MY:OWN_ENTRIES`` / ``MY:OWN_EXITS`` and drew them as an "Avg cost" line on
the price chart: it sat at about 1, because those series are COUNTS (positions opened, exits recorded that session),
and the reply never said UCT cannot read the broker account or hold an average cost.

THE RULE, about what is BUILT (never the request's words). Every own-data series has a unit
(``member_own_data.UNITS``: a count, shares, dollars of P&L, an R multiple, a percent), and none is a price. A value
of one of them is refused when it is
  * added to, subtracted from, compared or crossed with, or put in a max / min / either-or with a price (open, high,
    low, close, hl2 / hlc3 / ohlc4, VWAP, a session's open / high / low, an average or extreme of price);
  * drawn over the candles (a line or histogram on the price pane; a marker or a background there is a mark, and
    stays legal: ``sym('MY:OWN_ENTRIES', close) > 0`` marks a session with an entry);
  * labelled with a price word (cost, price, basis, level, break-even), or put under an indicator name of one when it
    is all that indicator draws.

ONE CLASSIFIER, TWO LANES. The formula lane's trees are judged as they are (``envelope_problems``). A JavaScript program
(``bar.data('MY:OWN_ENTRIES')``) is read into the same tree shape by a small expression reader (``js_problems``): its
assignments, the values ``compute`` returns, the y of each drawing and each condition, so both lanes keep one rule. The
Pine lane reads no own-data series at all (``request.security('MY:OWN_ENTRIES', ...)`` names no ticker it serves:
``pine.js::pineSymbolSpelling``), so there is nothing of its to judge.

HARD (data and unit gates stay hard under the fail-soft rule). The repair (``REPAIR``) says the journal holds counts,
not the member's fills' prices; UCT cannot read their broker's average cost; and offers a setting they type it into.
"""
from __future__ import annotations

import re
from typing import Any, Dict, List, Mapping, Optional, Tuple

from api.services import member_own_data

#: The door's gate (``definition_conversation.GUARD_REFUSALS``; the JavaScript lane refuses under the same name).
GATE = "envelope:own-data-not-a-price"

#: The chart's price series, as a formula and a program name them.
PRICE_SERIES = frozenset({"open", "high", "low", "close", "hl2", "hlc3", "ohlc4", "hlcc4", "vwap"})
#: Calls that read the chart's price with no argument.
PRICE_CALLS = frozenset({"vwap", "sessionOpen", "sessionHigh", "sessionLow", "sessionClose"})
#: Calls whose value is a level of their first (value) argument: an average or an extreme of price is a price.
LEVEL_CALLS = frozenset({"sma", "ema", "wma", "rma", "hma", "smma", "dema", "tema", "vwma", "alma", "kama", "t3",
                         "zlema", "trima", "lsma", "linreg", "highest", "lowest", "median", "nz", "fixnan"})
#: Calls whose value is one of their arguments: an own series and a price inside one put a count among prices.
EITHER_CALLS = frozenset({"max", "min", "nz"})
#: Calls that compare or cross two values: a count against a price is a count read as a price.
CROSS_CALLS = frozenset({"crossover", "crossunder", "cross", "crossOver", "crossUnder"})
#: Calls whose value is true or false.
BOOL_CALLS = CROSS_CALLS | frozenset({"rising", "falling", "na", "isna"})
COMPARE_OPS = frozenset({">", "<", ">=", "<=", "==", "!="})
LOGIC_OPS = frozenset({"&&", "||", "!", "and", "or", "not"})

#: A price word in a label or a name.
PRICE_WORD = re.compile(r"\b(?:costs?|prices?|priced|basis|levels?|break[\s-]?even|avg\.?\s+entry|average\s+entry)\b",
                        re.I)

#: What the model is told, in either lane, after the finding.
REPAIR = (
    "The member's journal holds counts, not the prices of their fills: MY:OWN_ENTRIES and MY:OWN_EXITS count the "
    "positions opened and the exits recorded that session, MY:OWN_SHARES is a number of shares, MY:OWN_PNL and "
    "MY:OWN_CUM_PNL are dollars of profit or loss, MY:OWN_AVG_R is an R multiple, MY:OWN_WINRATE and MY:OWN_WL_* are "
    "percents. No series holds the member's average cost, cost basis or entry, exit or stop prices, and UCT cannot read "
    "their broker's average cost. Never stand one of these series in for a price. Either build nothing and say in "
    "`reply` that UCT cannot read their broker's average cost, or offer a setting the member types their average cost "
    "into (drawn only once filled) and say so in `reply`. A journal series may still be drawn in its own pane, or as a "
    "marker or background (a session with an entry is when MY:OWN_ENTRIES is above 0).")
#: The way back, in each lane's own words.
REPAIR_FORMULA = (" In a formula: a setting `avgCost` (default 0) drawn as `avgCost > 0 ? avgCost : 0 / 0` on the "
                  "price chart, or answer `unsupported`.")
REPAIR_JS = (" In a program: `inputs: { avgCost: { type: 'float', default: 0, label: 'Your average cost' } }`, "
             "returned as `bar.input.avgCost > 0 ? bar.input.avgCost : null` on `pane: 'price'`, or answer with "
             "disposition `unsupported`.")


# ── one classifier over the formula lane's tree shape ───────────────────────────────────────────────────────────────

OWN, PRICE, BOOL = "own", "price", "bool"
#: A US listing's ticker (a class share's `.B` too): its bars are a price; any other read is in its own unit.
_LISTING = re.compile(r"^[A-Z]{1,5}(?:\.[A-Z])?$")


def _num(node: Any) -> bool:
    return isinstance(node, Mapping) and node.get("type") in ("num", "null")


class _Judge:
    """Walks a tree once, returning what its value is (``(OWN, ticker)``, ``(PRICE, None)``, ``(BOOL, None)`` or
    ``(None, None)``) and collecting every place an own series is used as a price in ``found``. ``env`` resolves a
    JavaScript program's names (``{"type": "name"}`` nodes) to the trees assigned to them."""

    def __init__(self, env: Optional[Mapping[str, List[Any]]] = None):
        self.env = env or {}
        self.found: List[str] = []
        self._busy: set = set()
        self._memo: Dict[str, Tuple[Optional[str], Optional[str]]] = {}

    def say(self, text: str) -> None:
        if text not in self.found:
            self.found.append(text)

    @staticmethod
    def _what(kind: Tuple[Optional[str], Optional[str]]) -> str:
        if kind[0] == OWN:
            unit = member_own_data.unit_of(kind[1])
            return f"{kind[1]} ({member_own_data.UNIT_WORDS.get(unit, 'not a price')})"
        return "a price"

    def mixed(self, how: str, a: Tuple, b: Tuple) -> None:
        own, price = (a, b) if a[0] == OWN else (b, a)
        self.say(f"{self._what(own)} is {how} {self._what(price)}")

    def either(self, kinds: List[Tuple[Optional[str], Optional[str]]], how: str) -> Tuple[Optional[str], Optional[str]]:
        """The value of something that is one of ``kinds`` (an either-or, a max / min, a name assigned twice)."""
        owns = [k for k in kinds if k[0] == OWN]
        prices = [k for k in kinds if k[0] == PRICE]
        if owns and prices:
            self.mixed(how, owns[0], prices[0])
            return None, None
        if owns:
            return owns[0]
        if prices:
            return PRICE, None
        if kinds and all(k[0] == BOOL for k in kinds):
            return BOOL, None
        return None, None

    def kind(self, node: Any) -> Tuple[Optional[str], Optional[str]]:
        if not isinstance(node, Mapping):
            return None, None
        t = node.get("type")
        args = node.get("args") if isinstance(node.get("args"), list) else []
        if t == "sym":
            ticker = node.get("value")
            if member_own_data.unit_of(ticker):
                return OWN, str(ticker).split("@")[0]
            inner = self.kind(args[0]) if args else (None, None)
            # another listing's price is a price; a data read (`EV-FRA-D0`, `US:A50`, `FRED:...`) is in its own unit
            if (isinstance(ticker, str) and _LISTING.match(ticker.strip().upper()) and inner[0] == PRICE
                    and node.get("data") is not True):
                return PRICE, None
            return None, None
        if t == "series":
            return (PRICE, None) if node.get("name") in PRICE_SERIES else (None, None)
        if t in ("offset", "tf", "ltf", "tf_merge", "tf_live"):
            return self.kind(args[0]) if args else (None, None)
        if t == "name":
            return self.name(str(node.get("value")))
        if t == "object":
            props = node.get("props") if isinstance(node.get("props"), Mapping) else {}
            return self.kind(props.get("value"))
        if t == "call":
            return self.call(str(node.get("name")), args)
        if t == "op":
            return self.op(str(node.get("name")), args)
        return None, None

    def name(self, name: str) -> Tuple[Optional[str], Optional[str]]:
        if name in self._memo:
            return self._memo[name]
        if name in self._busy or name not in self.env:
            return None, None
        self._busy.add(name)
        try:
            got = self.either([self.kind(t) for t in self.env[name]], f"assigned to `{name}` beside")
        finally:
            self._busy.discard(name)
        self._memo[name] = got
        return got

    def call(self, name: str, args: List[Any]) -> Tuple[Optional[str], Optional[str]]:
        kinds = [self.kind(a) for a in args]
        if name in CROSS_CALLS and len(kinds) >= 2:
            if {kinds[0][0], kinds[1][0]} == {OWN, PRICE}:
                self.mixed("crossed with", kinds[0], kinds[1])
            return BOOL, None
        if name in BOOL_CALLS:
            return BOOL, None
        if name in EITHER_CALLS:
            return self.either([k for k in kinds if k[0] is not None], f"put in a {name}() with")
        if name in PRICE_CALLS and not args:
            return PRICE, None
        value = kinds[1:2] if name == "valuewhen" else kinds[:1]
        if value and value[0][0] == PRICE and name in LEVEL_CALLS | {"valuewhen"}:
            return PRICE, None
        values = [k for k in (kinds[1:2] if name == "valuewhen" else kinds) if k[0] in (OWN, PRICE)]
        if values and all(k[0] == OWN for k in values):
            return values[0]
        return None, None

    def op(self, name: str, args: List[Any]) -> Tuple[Optional[str], Optional[str]]:
        kinds = [self.kind(a) for a in args]
        if name in LOGIC_OPS:
            return BOOL, None
        if name == "?:" and len(args) == 3:
            return self.either([k for k, a in zip(kinds[1:], args[1:]) if not _num(a)], "drawn on the same line as")
        if len(kinds) == 1 and name == "-":
            return kinds[0] if kinds[0][0] == OWN else (None, None)
        if len(kinds) != 2:
            return None, None
        a, b = kinds
        pair = {a[0], b[0]}
        if name in COMPARE_OPS:
            if pair == {OWN, PRICE}:
                self.mixed("compared with", a, b)
            return BOOL, None
        if name in ("+", "-"):
            if pair == {OWN, PRICE}:
                self.mixed("added to" if name == "+" else "subtracted from" if b[0] == OWN else "reduced by", a, b)
                return None, None
            if OWN in pair and (pair <= {OWN, None}):
                return a if a[0] == OWN else b
            if pair == {PRICE} and name == "+":
                return None, None                  # (high + low) is no level until it is halved: not judged
            if PRICE in pair and (_num(args[0]) or _num(args[1])):
                return PRICE, None                 # a price moved by a number (close + 2) is still a price
            return None, None
        if name in ("*", "/"):
            # a number of shares times the close is the position's dollar value, never a price: not held. A value
            # scaled by a number keeps its unit (a number over it does not).
            if a[0] in (OWN, PRICE) and _num(args[1]):
                return a
            if name == "*" and b[0] in (OWN, PRICE) and _num(args[0]):
                return b
            return None, None
        return None, None


def _price_word(text: Any) -> Optional[str]:
    raw = text.get("untrusted_text") if isinstance(text, Mapping) else text
    m = PRICE_WORD.search(raw) if isinstance(raw, str) else None
    return m.group(0) if m else None


def _drawn_problems(where: str, kind: Tuple[Optional[str], Optional[str]], *, on_price: bool, drawn: bool,
                    label: Any, key: Any) -> List[str]:
    if kind[0] != OWN:
        return []
    unit = member_own_data.unit_of(kind[1])
    what = f"{kind[1]} ({member_own_data.UNIT_WORDS.get(unit, 'not a price')})"
    out = []
    if on_price and drawn:
        out.append(f"{where} draws {what} over the candles, on the price scale")
    word = _price_word(label) or _price_word(key)
    if word:
        out.append(f"{where} labels {what} with the price word {word!r}")
    return out


def envelope_problems(envelope: Mapping[str, Any]) -> List[str]:
    """Every place a formula patch uses a member's own series as a price (``[]`` when none does)."""
    ops = envelope.get("ops") if isinstance(envelope.get("ops"), list) else []
    out: List[str] = []
    judge = _Judge()
    for i, op in enumerate(ops):
        if not isinstance(op, Mapping):
            continue
        on_price = str(op.get("placement") or "").lower() in ("price", "overlay")
        outputs = op.get("outputs") if op.get("op") == "create" else [op] if op.get("op") == "add_output" else []
        own_drawn: List[bool] = []
        for j, o in enumerate(outputs if isinstance(outputs, list) else []):
            if not isinstance(o, Mapping) or "tree" not in o:
                continue
            where = f"ops[{i}].outputs[{j}]" if op.get("op") == "create" else f"ops[{i}]"
            kind = judge.kind(o.get("tree"))
            marker = isinstance(o.get("presentation"), Mapping) and bool(o["presentation"].get("marker"))
            drawn = not o.get("hidden") and not marker
            label = o.get("label") if o.get("label") is not None else None
            out += _drawn_problems(where, kind, on_price=on_price and op.get("op") == "create", drawn=drawn,
                                   label=label, key=o.get("key"))
            if drawn:
                own_drawn.append(kind[0] == OWN)
        word = _price_word(op.get("name")) if op.get("op") == "create" else None
        if word and own_drawn and all(own_drawn):
            out.append(f"ops[{i}] gives an indicator that draws only the member's own series the price word "
                       f"{word!r} in its name")
        for j, s in enumerate(op.get("states") or [] if isinstance(op.get("states"), list) else []):
            if isinstance(s, Mapping):
                judge.kind(s.get("when"))
        if "tree" in op and op.get("op") != "add_output":
            judge.kind(op.get("tree"))
    return list(dict.fromkeys(judge.found + out))


# ── the JavaScript lane: the program read into the same tree shape ──────────────────────────────────────────────────

_TOKEN = re.compile(r"""
    (?P<ws>\s+) | (?P<line>//[^\n]*) | (?P<block>/\*.*?\*/)
  | (?P<str>'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`)
  | (?P<num>(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)
  | (?P<id>[A-Za-z_$][\w$]*)
  | (?P<op>===|!==|\*\*=|\.\.\.|\?\?=|=>|==|!=|<=|>=|&&|\|\||\?\?|\?\.|\+\+|--|\+=|-=|\*=|/=|\*\*|[{}()\[\];,.<>+\-*/%!?:=&|^~])
""", re.X | re.S)

_BINARY = {"??": 1, "||": 2, "&&": 3, "|": 4, "^": 5, "&": 6, "==": 7, "!=": 7, "===": 7, "!==": 7,
           "<": 8, ">": 8, "<=": 8, ">=": 8, "+": 10, "-": 10, "*": 11, "/": 11, "%": 11, "**": 12}
_PRICE_KEYS = {"open", "high", "low", "close", "hl2", "hlc3", "ohlc4", "hlcc4", "vwap"}
_UNKNOWN = {"type": "unknown"}


def _tokens(source: str) -> List[Tuple[str, str]]:
    out = []
    for m in _TOKEN.finditer(source or ""):
        kind = m.lastgroup
        if kind in ("ws", "line", "block"):
            continue
        out.append((kind, m.group(0)))
    return out


def _unquote(text: str) -> str:
    return text[1:-1] if len(text) >= 2 and text[0] in "'\"`" else text


class _Reader:
    """A small Pratt reader of JavaScript expressions into the formula lane's tree shape. It never raises: what it does
    not know is ``{"type": "unknown"}``."""

    def __init__(self, tokens: List[Tuple[str, str]]):
        self.t = tokens
        self.series: Dict[str, List[Any]] = {}     # bar.set('name', ...) -> what was set

    def at(self, i: int) -> Tuple[str, str]:
        return self.t[i] if 0 <= i < len(self.t) else ("eof", "")

    def expr(self, i: int, depth: int = 0) -> Tuple[Any, int]:
        if depth > 60:
            return _UNKNOWN, len(self.t)
        cond, i = self.binary(i, 0, depth)
        if self.at(i)[1] == "?":
            a, i = self.expr(i + 1, depth + 1)
            if self.at(i)[1] == ":":
                b, i = self.expr(i + 1, depth + 1)
                return {"type": "op", "name": "?:", "args": [cond, a, b]}, i
            return _UNKNOWN, i
        return cond, i

    def binary(self, i: int, floor: int, depth: int) -> Tuple[Any, int]:
        left, i = self.unary(i, depth)
        while True:
            kind, text = self.at(i)
            prec = _BINARY.get(text) if kind == "op" else None
            if prec is None or prec <= floor:
                return left, i
            right, i = self.binary(i + 1, prec - (1 if text == "**" else 0), depth + 1)
            name = {"===": "==", "!==": "!="}.get(text, text)
            if name in ("??", "||") and not (self.boolish(left) and self.boolish(right)):
                # the value is one side or the other: an either-or, like `?:`
                left = {"type": "op", "name": "?:", "args": [_UNKNOWN, left, right]}
            else:
                left = {"type": "op", "name": name, "args": [left, right]}

    @staticmethod
    def boolish(node: Any) -> bool:
        return isinstance(node, Mapping) and node.get("type") == "op" and node.get("name") in COMPARE_OPS | LOGIC_OPS

    def unary(self, i: int, depth: int) -> Tuple[Any, int]:
        kind, text = self.at(i)
        if kind == "op" and text in ("!", "-", "+", "~"):
            inner, j = self.unary(i + 1, depth + 1)
            return ({"type": "op", "name": "!", "args": [inner]} if text == "!" else
                    {"type": "op", "name": "-", "args": [inner]} if text == "-" else inner), j
        if kind == "id" and text in ("typeof", "void", "await"):
            _x, j = self.unary(i + 1, depth + 1)
            return _UNKNOWN, j
        return self.postfix(i, depth)

    def args(self, i: int, depth: int) -> Tuple[List[Any], int]:
        """``(...)`` from its opening bracket at ``i``."""
        out: List[Any] = []
        i += 1
        while self.at(i)[0] != "eof" and self.at(i)[1] != ")":
            if self.at(i)[1] == "...":
                i += 1
            node, j = self.expr(i, depth + 1)
            out.append(node)
            i = j if j > i else i + 1
            if self.at(i)[1] == ",":
                i += 1
            elif self.at(i)[1] != ")":
                i = self.skip_to(i, ")")
                break
        return out, i + 1

    def skip_to(self, i: int, close: str) -> int:
        """The index of the bracket ``close`` that closes the group ``i`` is inside."""
        level = 0
        while self.at(i)[0] != "eof":
            text = self.at(i)[1]
            if text in "([{" and self.at(i)[0] == "op":
                level += 1
            elif text in ")]}" and self.at(i)[0] == "op":
                if level == 0 and text == close:
                    return i
                level -= 1
                if level < 0:
                    return i
            i += 1
        return i

    def postfix(self, i: int, depth: int) -> Tuple[Any, int]:
        kind, text = self.at(i)
        if kind == "num":
            return {"type": "num", "value": float(text)}, i + 1
        if kind == "str":
            return {"type": "str", "value": _unquote(text)}, i + 1
        if kind == "op" and text == "(":
            if self.at(self.skip_to(i + 1, ")") + 1)[1] == "=>":       # an arrow function: not a value read here
                j = self.skip_to(i + 1, ")") + 2
                if self.at(j)[1] == "{":
                    return _UNKNOWN, self.skip_to(j + 1, "}") + 1
                _body, j = self.expr(j, depth + 1)
                return _UNKNOWN, j
            node, j = self.expr(i + 1, depth + 1)
            return node, (j + 1 if self.at(j)[1] == ")" else self.skip_to(j, ")") + 1)
        if kind == "op" and text == "[":
            return _UNKNOWN, self.skip_to(i + 1, "]") + 1
        if kind == "op" and text == "{":
            return self.object(i, depth)
        if kind != "id":
            return _UNKNOWN, i + 1
        if text in ("null", "undefined", "NaN", "Infinity"):
            return {"type": "null"}, i + 1
        if text in ("true", "false"):
            return {"type": "op", "name": "!", "args": [_UNKNOWN]}, i + 1
        if text == "new":
            _x, j = self.postfix(i + 1, depth + 1)
            return _UNKNOWN, j
        if self.at(i + 1)[1] == "=>":
            if self.at(i + 2)[1] == "{":
                return _UNKNOWN, self.skip_to(i + 3, "}") + 1
            _body, j = self.expr(i + 2, depth + 1)
            return _UNKNOWN, j
        chain = [text]
        i += 1
        while self.at(i)[1] in (".", "?.") and self.at(i + 1)[0] == "id":
            chain.append(self.at(i + 1)[1])
            i += 2
        node: Any = self.member(chain)
        while True:
            nxt = self.at(i)[1]
            if nxt == "(":
                args, i = self.args(i, depth)
                node = self.call(chain, args) if node is not None else _UNKNOWN
                chain = []
            elif nxt == "[":
                i = self.skip_to(i + 1, "]") + 1
                node, chain = _UNKNOWN, []
            elif nxt in (".", "?.") and self.at(i + 1)[0] == "id":
                if chain:
                    chain.append(self.at(i + 1)[1])
                    node = self.member(chain)
                else:
                    node = _UNKNOWN             # a method of a value (`.toFixed()`): not a number read here
                i += 2
            else:
                break
        return (node if node is not None else _UNKNOWN), i

    def skip_item(self, i: int) -> int:
        """The index of the ``,`` or the closing bracket that ends the item ``i`` is in (nesting skipped)."""
        level = 0
        while self.at(i)[0] != "eof":
            kind, text = self.at(i)
            if kind == "op" and text in "([{":
                level += 1
            elif kind == "op" and text in ")]}":
                if level == 0:
                    return i
                level -= 1
            elif kind == "op" and text == "," and level == 0:
                return i
            i += 1
        return i

    def object(self, i: int, depth: int) -> Tuple[Any, int]:
        """``{ key: value, ... }`` from its opening brace at ``i``; a method (``compute(bar) {...}``) or a spread is
        skipped as one item."""
        props: Dict[str, Any] = {}
        i += 1
        while self.at(i)[0] != "eof" and self.at(i)[1] != "}":
            kind, text = self.at(i)
            if kind in ("id", "str", "num") and self.at(i + 1)[1] == ":":
                node, j = self.expr(i + 2, depth + 1)
                props[_unquote(text)] = node
                i = j if j > i + 2 else i + 3
            elif kind == "id" and self.at(i + 1)[1] in (",", "}"):
                props[text] = {"type": "name", "value": text}                  # `{ cost }`
                i += 1
            if self.at(i)[1] not in (",", "}"):
                i = self.skip_item(i)
            if self.at(i)[1] == ",":
                i += 1
            elif self.at(i)[1] != "}":
                break
        return {"type": "object", "props": props}, i + 1

    def member(self, chain: List[str]) -> Any:
        if len(chain) == 2 and chain[0] == "bar" and chain[1] in _PRICE_KEYS | {"volume"}:
            return {"type": "series", "name": chain[1]}
        if len(chain) == 3 and chain[:2] == ["bar", "input"]:
            return {"type": "series", "name": chain[2]}                      # a member's setting
        if len(chain) >= 1 and chain[0] == "bar" and (len(chain) < 3 or chain[1] != "state"):
            return {"type": "name", "value": ".".join(chain)}
        return {"type": "name", "value": ".".join(chain)}

    def source(self, node: Any) -> Any:
        """A helper's source argument: a quoted series (``'close'``, or a name ``bar.set`` recorded), or a value."""
        if isinstance(node, Mapping) and node.get("type") == "str":
            name = node.get("value")
            if name in _PRICE_KEYS | {"volume"}:
                return {"type": "series", "name": name}
            return {"type": "name", "value": f"'{name}"}
        return node

    def call(self, chain: List[str], args: List[Any]) -> Any:
        name = ".".join(chain)
        first = args[0] if args else None
        if name == "bar.data" and isinstance(first, Mapping) and first.get("type") == "str":
            return {"type": "sym", "value": first.get("value"), "data": True, "args": [{"type": "series", "name": "close"}]}
        if name == "bar.symbol" and isinstance(first, Mapping) and first.get("type") == "str":
            src = args[1] if len(args) > 1 else {"type": "str", "value": "close"}
            return {"type": "sym", "value": first.get("value"), "args": [self.source(src)]}
        if name == "bar.past" and args:
            return {"type": "offset", "value": 1, "args": [self.source(first)]}
        if name == "bar.tf" and len(args) >= 1:
            src = args[1] if len(args) > 1 else {"type": "str", "value": "close"}
            return {"type": "tf", "value": "?", "args": [self.source(src)]}
        if len(chain) == 3 and chain[:2] == ["bar", "ta"]:
            return {"type": "call", "name": chain[2], "args": [self.source(a) for a in args]}
        if len(chain) == 2 and chain[0] == "Math":
            return {"type": "call", "name": chain[1], "args": args}
        if name in ("Number", "parseFloat"):
            return first if first is not None else _UNKNOWN
        return _UNKNOWN


def _program_parts(source: str) -> Dict[str, Any]:
    """The program as the rule reads it: the names' assignments, the values ``compute`` returns per output key, the
    y of each drawing, each condition, and the declared outputs."""
    toks = _tokens(source)
    r = _Reader(toks)
    env: Dict[str, List[Any]] = {}
    returns: Dict[str, List[Any]] = {}
    drawings: List[Tuple[str, Any]] = []
    tested: List[Any] = []
    outputs: Dict[str, Dict[str, Any]] = {}
    name: Optional[str] = None
    n = len(toks)
    i = 0
    while i < n:
        kind, text = toks[i]
        nxt = r.at(i + 1)[1]
        if kind == "id" and text in ("const", "let", "var") and r.at(i + 1)[0] == "id":
            j = i + 1
            while r.at(j)[0] == "id":                          # `let a = 1, b = 2`
                target = r.at(j)[1]
                if r.at(j + 1)[1] != "=":
                    j += 1
                    if r.at(j)[1] == ",":
                        j += 1
                        continue
                    break
                node, k = r.expr(j + 2)
                env.setdefault(target, []).append(node)
                j = k
                if r.at(j)[1] == ",":
                    j += 1
                    continue
                break
            i += 1
            continue
        if kind == "id" and nxt in ("=", "+=", "-=") and r.at(i - 1)[1] not in ("const", "let", "var", ","):
            # `x = ...`, or a chain ending here: `bar.state.cost = ...`
            j = i
            chain = [text]
            while r.at(j - 1)[1] in (".", "?.") and r.at(j - 2)[0] == "id":
                chain.insert(0, r.at(j - 2)[1])
                j -= 2
            target = ".".join(chain)
            node, _k = r.expr(i + 2)
            if nxt != "=":
                node = {"type": "op", "name": nxt[0], "args": [{"type": "name", "value": target}, node]}
            env.setdefault(target, []).append(node)
        if kind == "id" and text == "return":
            node, _k = r.expr(i + 1)
            if isinstance(node, Mapping) and node.get("type") == "object":
                for key, value in node["props"].items():
                    returns.setdefault(key, []).append(value)
        if kind == "id" and text in ("if", "while") and nxt == "(":
            node, _k = r.expr(i + 2)
            tested.append(node)
        if kind == "id" and text == "bar" and r.at(i + 1)[1] == "." and r.at(i + 3)[1] == "(":
            method = r.at(i + 2)[1]
            if method in ("set", "label", "line", "box"):
                args, _k = r.args(i + 3, 0)
                if method == "set" and len(args) >= 2 and isinstance(args[0], Mapping) and args[0].get("type") == "str":
                    env.setdefault(f"'{args[0]['value']}", []).append(args[1])
                elif method == "label" and len(args) >= 3:
                    drawings.append((f"bar.label({_say(args[0])})", args[2]))
                elif method in ("line", "box"):
                    for y in (2, 4):
                        if len(args) > y:
                            drawings.append((f"bar.{method}({_say(args[0])})", args[y]))
        if kind == "id" and text == "indicator" and nxt == "(" and r.at(i + 2)[1] == "{":
            decl, _k = r.object(i + 2, 0)
            props = decl.get("props") or {}
            said = props.get("name")
            if isinstance(said, Mapping) and said.get("type") == "str":
                name = said.get("value")
            outs = props.get("outputs")
            for key, o in ((outs or {}).get("props") or {}).items() if isinstance(outs, Mapping) else []:
                p = o.get("props") if isinstance(o, Mapping) and o.get("type") == "object" else {}
                text_of = lambda v: v.get("value") if isinstance(v, Mapping) and v.get("type") == "str" else None  # noqa: E731
                outputs[key] = {"type": text_of(p.get("type")) or "line", "label": text_of(p.get("label"))}
        i += 1
    return {"env": env, "returns": returns, "drawings": drawings, "tested": tested, "outputs": outputs, "name": name}


def _say(node: Any) -> str:
    if isinstance(node, Mapping) and node.get("type") == "str":
        return repr(node.get("value"))
    return "..."


#: Output types a program draws as a number on its pane's scale.
_DRAWN_TYPES = ("line", "histogram")


def js_problems(source: Any, *, name: Any = None, pane: Optional[str] = None) -> List[str]:
    """Every place a JavaScript program uses a member's own series as a price (``[]`` when none does, or when the
    program reads none: a program that never names ``MY:OWN_`` is never read)."""
    if not isinstance(source, str) or "MY:OWN_" not in source.upper():
        return []
    try:
        parts = _program_parts(source)
    except Exception:                                   # noqa: BLE001 -- an unreadable program is the sandbox's to refuse
        return []
    judge = _Judge(parts["env"])
    out: List[str] = []
    on_price = pane == "price"
    for tree in [t for ts in parts["env"].values() for t in ts] + parts["tested"]:
        judge.kind(tree)
    own_drawn: List[bool] = []
    for key, trees in parts["returns"].items():
        declared = parts["outputs"].get(key, {"type": "line", "label": None})
        kinds = [judge.kind(t) for t in trees]
        kind = judge.either([k for k in kinds if k[0] is not None], f"returned as `{key}` beside")
        typ = declared.get("type")
        if typ not in _DRAWN_TYPES + ("value",):
            continue
        out += _drawn_problems(f"output `{key}`", kind, on_price=on_price, drawn=typ in _DRAWN_TYPES,
                               label=declared.get("label"), key=key)
        if typ in _DRAWN_TYPES:
            own_drawn.append(kind[0] == OWN)
    for where, y in parts["drawings"]:
        kind = judge.kind(y)
        if kind[0] == OWN and on_price:
            out += _drawn_problems(where, kind, on_price=True, drawn=True, label=None, key=None)
    said = name if isinstance(name, str) and name.strip() else parts["name"]
    word = _price_word(said)
    if word and own_drawn and all(own_drawn):
        out.append(f"the indicator draws only the member's own series and has the price word {word!r} in its name")
    return list(dict.fromkeys(judge.found + out))


def repair(found: List[str], lane: str) -> str:
    """The repair the model is told: what was found, then the rule and the way back in the lane's own words."""
    shown = "; ".join(found[:4])
    return f"{shown}. {REPAIR}{REPAIR_JS if lane == 'js' else REPAIR_FORMULA}"
