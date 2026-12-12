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
#: Calls whose value is a price level whatever their arguments (a length, a multiplier, an anchor): VWAPs, a session's
#: levels, the bands and channels drawn over price (review of #3793, F6).
PRICE_CALLS = frozenset({"vwap", "avwap", "vwapAnchor", "anchoredVwap", "sessionOpen", "sessionHigh", "sessionLow",
                         "sessionClose", "supertrend", "sar", "psar", "bbUpper", "bbLower", "bbMiddle", "bbBasis"})
#: ...and every call named by one of these families (Donchian, Keltner, opening range, Ichimoku lines)
PRICE_CALL_FAMILY = re.compile(r"^(?:donchian|kc|keltner|openingRange|ichimoku)(?!.*(?:width|pct|percent|position))",
                               re.I)
#: Calls whose value is a level of their first (value) argument: an average or an extreme of price is a price.
LEVEL_CALLS = frozenset({"sma", "ema", "wma", "rma", "hma", "smma", "dema", "tema", "vwma", "alma", "kama", "t3",
                         "zlema", "trima", "lsma", "linreg", "highest", "lowest", "median", "nz", "fixnan"})
#: Calls whose value is one of their arguments: an own series and a price inside one put a count among prices.
EITHER_CALLS = frozenset({"max", "min", "nz"})
#: Calls that compare or cross two values: a count against a price is a count read as a price.
CROSS_CALLS = frozenset({"crossover", "crossunder", "cross", "crossOver", "crossUnder", "crossAny"})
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
#: (review of #3793, N3) THE UNREADABLE CASE IS NOT THE AVERAGE-COST CASE. A program this reader cannot follow on the
#: price pane is refused because UCT could not CHECK it, never because it used a count as a price: its repair and its
#: member sentence say that, and nothing about an average cost. Every unreadable finding carries `UNREAD_TAG`.
UNREAD_TAG = "cannot be read"
UNREAD_REPAIR = (
    "This program reads the member's own journal series and draws on the price chart, so UCT checks that nothing it "
    "draws there is one of those series (they are counts, shares, P&L, R and percents, never a price). Write each drawn "
    "value directly in compute: no helper function, array, destructuring or computed id for a drawn line, a fill's "
    "edge or a drawing's y, and return an object literal from compute. A member series may still feed a marker or a "
    "background, through a helper or not.")
#: what the member reads when the last call is still unreadable (said in place of the gate's own sentence)
UNREAD_MEMBER = ("the assistant wrote a program that reads your journal on the price chart in a way UCT could not check, "
                 "so nothing was offered to apply")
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
        if name in PRICE_CALLS or PRICE_CALL_FAMILY.match(name):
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
            return kinds[0] if kinds[0][0] in (OWN, PRICE) else (None, None)   # (F6) -close is still on price's axis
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
    """What is wrong with one output whose value is ``kind``. ⭐ (review of #3793, F2) the label rule holds only where
    the output is DRAWN ON PRICE: "P&L level" or "Win rate level" in their own pane name a level of their own unit."""
    if kind[0] != OWN or not (on_price and drawn):
        return []
    unit = member_own_data.unit_of(kind[1])
    what = f"{kind[1]} ({member_own_data.UNIT_WORDS.get(unit, 'not a price')})"
    out = [f"{where} draws {what} over the candles, on the price scale"]
    word = _price_word(label) or _price_word(key)
    if word:
        out.append(f"{where} labels {what} with the price word {word!r}")
    return out


def _view_state(view: Any) -> Tuple[Optional[str], Dict[str, Dict[str, Any]], Any]:
    """``(placement, outputs, name)`` of the indicator on the bench (``view.definition``), before the patch.
    ⚠️ (re-review of #3793, N4 / N5) the compact view may drop an output's tree (truncated): such an output reads as
    no member series, so a move or an unhide of it is not judged; and ``presentation.paint`` is never sent by the
    compact view, so a bench output painted before this patch reads as drawn (stricter, never looser)."""
    definition = view.get("definition") if isinstance(view, Mapping) and not view.get("empty") else None
    if not isinstance(definition, Mapping):
        return None, {}, None
    outs: Dict[str, Dict[str, Any]] = {}
    for o in definition.get("outputs") or []:
        if isinstance(o, Mapping) and isinstance(o.get("key"), str):
            pres = o.get("presentation") if isinstance(o.get("presentation"), Mapping) else {}
            outs[o["key"]] = {"tree": o.get("tree"), "label": o.get("label"), "hidden": bool(pres.get("hidden") or
                                                                                         o.get("hidden")),
                              "marked": bool(pres.get("marker")), "painted": bool(pres.get("paint")),
                              "touched": False, "where": f"output {o['key']!r}"}
    return definition.get("placement"), outs, definition.get("name")


def envelope_problems(envelope: Mapping[str, Any], view: Any = None) -> List[str]:
    """Every place a formula patch uses a member's own series as a price (``[]`` when none does).

    ⭐⭐ (review of #3793, F1 / F3) JUDGED ON THE INDICATOR AS THE PATCH LEAVES IT, op by op: its placement (create, then
    set_placement, else the bench's own), each output's tree (create, add_output, set_output_tree) and whether it is
    drawn as a line at all (a set_marker draws marks, a set_style hidden or a set_paint / set_color_states channel draws
    no line; remove_marker / remove_paint / a set_style with a style draws it again). An output is judged when the patch
    touched it, or every output when the patch moved the indicator."""
    ops = envelope.get("ops") if isinstance(envelope.get("ops"), list) else []
    judge = _Judge()
    placement, outs, name = _view_state(view)
    moved = False
    for i, op in enumerate(ops):
        if not isinstance(op, Mapping):
            continue
        kind_of_op = op.get("op")
        key = op.get("output") if isinstance(op.get("output"), str) else None
        if kind_of_op == "create":
            placement, name, outs, moved = op.get("placement"), op.get("name"), {}, True
            for j, o in enumerate(op.get("outputs") or [] if isinstance(op.get("outputs"), list) else []):
                if isinstance(o, Mapping) and "tree" in o:
                    k = o.get("key") if isinstance(o.get("key"), str) else f"#{j}"
                    outs[k] = {"tree": o.get("tree"), "label": o.get("label"), "hidden": bool(o.get("hidden")),
                               "marked": False, "painted": False, "touched": True, "where": f"ops[{i}].outputs[{j}]"}
        elif kind_of_op == "set_placement":
            placement, moved = op.get("target"), True
        elif kind_of_op == "add_output" and isinstance(op.get("key"), str) and "tree" in op:
            outs[op["key"]] = {"tree": op.get("tree"), "label": op.get("label"), "hidden": bool(op.get("hidden")),
                               "marked": False, "painted": False, "touched": True, "where": f"ops[{i}]"}
        elif key is not None:
            row = outs.setdefault(key, {"tree": None, "label": None, "hidden": False, "marked": False,
                                        "painted": False, "touched": False, "where": f"ops[{i}]"})
            row["touched"] = True
            if kind_of_op == "set_output_tree" and "tree" in op:
                row["tree"], row["where"] = op.get("tree"), f"ops[{i}]"
            elif kind_of_op == "set_marker":
                row["marked"] = True
            elif kind_of_op == "remove_marker":
                row["marked"] = False
            elif kind_of_op == "set_style":
                if "hidden" in op:
                    row["hidden"] = bool(op.get("hidden"))
                if "style" in op:
                    row["marked"] = False                   # a new drawing style: drawn as that style again
            elif kind_of_op == "set_paint" or (kind_of_op == "set_color_states" and op.get("channel")):
                row["painted"] = True
            elif kind_of_op == "remove_paint":
                row["painted"] = False
            elif kind_of_op == "remove_output":
                outs.pop(key, None)
            elif kind_of_op in ("set_label", "rename_output") and "label" in op:
                row["label"] = op.get("label")
        for s in op.get("states") or [] if isinstance(op.get("states"), list) else []:
            if isinstance(s, Mapping):
                judge.kind(s.get("when"))
        if "tree" in op and kind_of_op not in ("add_output", "set_output_tree"):
            judge.kind(op.get("tree"))
    on_price = str(placement or "").lower() in ("price", "overlay")
    out: List[str] = []
    own_drawn: List[bool] = []
    for k, row in outs.items():
        kind = judge.kind(row["tree"])
        drawn = not (row["hidden"] or row["marked"] or row["painted"])
        if row["touched"] or moved:
            out += _drawn_problems(row["where"], kind, on_price=on_price, drawn=drawn, label=row["label"], key=k)
        if drawn:
            own_drawn.append(kind[0] == OWN)
    word = _price_word(name) if moved else None
    if word and on_price and own_drawn and all(own_drawn):
        out.append(f"an indicator on the price chart that draws only the member's own series has the price word "
                   f"{word!r} in its name")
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
#: the condition of a `??` / `||` read as an either-or: known (it decides which side, never what the value is)
_EITHER = {"type": "either"}
#: (follow-up review of #3799, B3) a spread argument: which parameter it fills is unknown
_SPREAD = {"type": "spread"}
#: bar fields that are no price and no member series
_BAR_FIELDS = frozenset({"index", "time", "count", "isFirst", "isLast"})


COMPUTE = "compute"
_BLOCK_WORDS = frozenset({"if", "for", "while", "switch", "catch", "with", "else", "try", "finally", "do"})


def _function_owner(tokens: List[Tuple[str, str]]) -> Dict[int, Optional[str]]:
    """(review of #3793, N2) For each ``return`` token, the function body it returns from: ``COMPUTE`` for ``compute``'s
    own body (a method ``compute(bar) {``, ``compute: function (bar) {`` or ``compute: (bar) => {``), ``"helper"`` for
    any other function's, None outside every function. ``{`` opens a function body after ``=>``, after the ``)`` of a
    ``function``'s or a method's parameters; any other ``{`` is a block or an object."""
    def opener(i: int) -> Optional[str]:
        before = tokens[i - 1][1] if i else ""
        if before == "=>":
            k = i - 2
            if k >= 0 and tokens[k][1] == ")":
                level = 0
                while k >= 0:
                    if tokens[k][1] == ")":
                        level += 1
                    elif tokens[k][1] == "(":
                        level -= 1
                        if level == 0:
                            break
                    k -= 1
            name_at = k - 2 if k >= 2 and tokens[k - 1][1] == ":" else None
            return COMPUTE if name_at is not None and tokens[name_at][1] == COMPUTE else "helper"
        if before == ")":
            k, level = i - 1, 0
            while k >= 0:
                if tokens[k][1] == ")":
                    level += 1
                elif tokens[k][1] == "(":
                    level -= 1
                    if level == 0:
                        break
                k -= 1
            word = tokens[k - 1][1] if k >= 1 else ""
            if word in _BLOCK_WORDS:
                return None
            if word == "function":
                return COMPUTE if k >= 3 and tokens[k - 2][1] == ":" and tokens[k - 3][1] == COMPUTE else "helper"
            if k >= 2 and tokens[k - 2][1] == "function":
                return "helper"                             # `function piv(...) {`
            if tokens[k - 1][0] == "id":
                return COMPUTE if word == COMPUTE else "helper"   # a method: `compute(bar) {`, `name(x) {`
        return None

    stack: List[Optional[str]] = []
    out: Dict[int, Optional[str]] = {}
    for i, (kind, text) in enumerate(tokens):
        if kind == "op" and text == "{":
            stack.append(opener(i))
        elif kind == "op" and text == "}":
            if stack:
                stack.pop()
        elif kind == "id" and text == "return":
            out[i] = next((f for f in reversed(stack) if f is not None), None)
    return out


#: words that follow an operand without ending its statement (``v instanceof X``), and words an operand follows
#: without starting a new one (``typeof v``, ``return v``)
_JOINS_AFTER = frozenset({"instanceof", "in", "of"})
_JOINS_BEFORE = _JOINS_AFTER | frozenset({"typeof", "new", "void", "await", "delete", "return", "yield", "case", "throw"})


def _open_paren(tokens: List[Tuple[str, str]], close: int) -> int:
    """The index of the ``(`` the ``)`` at ``close`` closes (-1 when none)."""
    level, k = 0, close
    while k >= 0:
        if tokens[k] == ("op", ")"):
            level += 1
        elif tokens[k] == ("op", "("):
            level -= 1
            if level == 0:
                return k
        k -= 1
    return -1


def _params_in(tokens: List[Tuple[str, str]], start: int, close: int) -> List[int]:
    """The token indices of the names a parameter list between ``(`` at ``start`` and ``)`` at ``close`` binds: plain
    names, a rest name and destructured names; never a default value's names or a destructuring key."""
    out: List[int] = []
    depth, skip_at = 0, None
    for k in range(start + 1, close):
        kind, text = tokens[k]
        if kind == "op" and text in "([{":
            depth += 1
        elif kind == "op" and text in ")]}":
            depth -= 1
            if skip_at is not None and depth < skip_at:
                skip_at = None
        elif kind == "op" and text == "," and skip_at is not None and depth == skip_at:
            skip_at = None
        elif kind == "op" and text == "=" and skip_at is None:
            skip_at = depth                                 # a default value: its names are the caller's
        elif (kind == "id" and skip_at is None and tokens[k - 1][1] in ("(", ",", "{", "[", "...", ":")
              and tokens[k + 1][1] != ":"):
            out.append(k)
    return out


def _expression_end(tokens: List[Tuple[str, str]], start: int) -> int:
    """The index just past an arrow's expression body that starts at ``start``: a ``,`` / ``;`` or a closing bracket at
    its own level, or two operands in a row (a statement ended by a line break)."""
    depth, k = 0, start
    while k < len(tokens):
        kind, text = tokens[k]
        if kind == "op" and text in "([{":
            depth += 1
        elif kind == "op" and text in ")]}":
            if depth == 0:
                return k
            depth -= 1
        elif kind == "op" and text in (",", ";") and depth == 0:
            return k
        elif (depth == 0 and k > start and kind in ("id", "num", "str") and text not in _JOINS_AFTER
              and (tokens[k - 1][0] in ("num", "str") or tokens[k - 1][1] in (")", "]")
                   or (tokens[k - 1][0] == "id" and tokens[k - 1][1] not in _JOINS_BEFORE))):
            return k
        k += 1
    return k


def _function_params(tokens: List[Tuple[str, str]]) -> Tuple[Dict[int, List[int]], Dict[int, Tuple[int, List[int]]]]:
    """⭐ (follow-up review of #3799, B2) Where each function's parameters are bound: ``(block, expression)``. ``block``
    maps the ``{`` that opens a function body (an arrow's, a ``function``'s, a method's, a ``catch``'s) to its
    parameter token indices; ``expression`` maps the first token of an arrow's expression body to ``(end, params)``."""
    block: Dict[int, List[int]] = {}
    expression: Dict[int, Tuple[int, List[int]]] = {}
    for i, (kind, text) in enumerate(tokens):
        if kind == "op" and text == "=>" and i:
            if tokens[i - 1] == ("op", ")"):
                start = _open_paren(tokens, i - 1)
                params = _params_in(tokens, start, i - 1) if start >= 0 else []
            elif tokens[i - 1][0] == "id":
                params = [i - 1]
            else:
                continue
            body = i + 1
            if body < len(tokens) and tokens[body] == ("op", "{"):
                block[body] = params
            elif body < len(tokens):
                expression[body] = (_expression_end(tokens, body), params)
        elif kind == "op" and text == "{" and i and tokens[i - 1] == ("op", ")"):
            start = _open_paren(tokens, i - 1)
            word = tokens[start - 1] if start >= 1 else ("", "")
            if word[0] == "id" and (word[1] not in _BLOCK_WORDS or word[1] == "catch"):
                block[i] = _params_in(tokens, start, i - 1)
    return block, expression


def _scoped_ids(tokens: List[Tuple[str, str]]) -> Dict[int, str]:
    """⭐ (review of #3793, F5) Each identifier token's name AS DECLARED IN ITS BLOCK: ``v@12`` for the ``const v`` at token
    12, so two block-scoped ``const v`` (one a member series, one an EMA) are two names. A name declared nowhere keeps
    its own spelling. ``{`` opens a block and ``}`` closes it; ``const`` / ``let`` / ``var`` / ``function`` declare.

    ⭐ (follow-up review of #3799, B2) A function's PARAMETERS are declared in the scope its body opens (a block, or an
    arrow's expression body up to its end): ``(v) => { bar.state.c = v }`` stores the parameter, never an outer ``v``.
    (B4) A name declared in a block is that block's from its first token (a ``function`` declared below its call, a
    helper's body naming a ``const`` declared after the helper), as JavaScript scopes it."""
    block_params, expression_params = _function_params(tokens)
    out: Dict[int, str] = {}
    for params in list(block_params.values()) + [p for _e, p in expression_params.values()]:
        for k in params:
            out[k] = f"{tokens[k][1]}@{k}"
    hoisted: Dict[int, Dict[str, str]] = {-1: {}}      # the `{` index of each block (-1: the top) -> its first declarations
    opened: List[int] = [-1]
    for i, (kind, text) in enumerate(tokens):
        if kind == "op" and text == "{":
            opened.append(i)
            hoisted[i] = {}
        elif kind == "op" and text == "}":
            if len(opened) > 1:
                opened.pop()
        elif kind == "id" and i not in out and i and tokens[i - 1][1] in ("const", "let", "var", "function"):
            hoisted[opened[-1]].setdefault(text, f"{text}@{i}")
    frames: List[Dict[str, str]] = [dict(hoisted[-1])]
    ends: List[Optional[int]] = [None]                 # an expression body's frame ends at its index; a block's at `}`
    for i, (kind, text) in enumerate(tokens):
        while len(frames) > 1 and ends[-1] is not None and ends[-1] <= i:
            frames.pop()
            ends.pop()
        if i in expression_params:
            end, params = expression_params[i]
            frames.append({tokens[k][1]: out[k] for k in params})
            ends.append(end)
        if kind == "op" and text == "{":
            frames.append({**{tokens[k][1]: out[k] for k in block_params.get(i, [])}, **hoisted.get(i, {})})
            ends.append(None)
        elif kind == "op" and text == "}":
            while len(frames) > 1 and ends[-1] is not None:
                frames.pop()
                ends.pop()
            if len(frames) > 1:
                frames.pop()
                ends.pop()
        elif kind == "id":
            if i in out:
                continue                                # a parameter: declared where its body opens
            before = tokens[i - 1][1] if i else ""
            if before in (".", "?."):
                continue
            if before in ("const", "let", "var", "function"):
                frames[-1][text] = f"{text}@{i}"
                out[i] = frames[-1][text]
                continue
            for frame in reversed(frames):
                if text in frame:
                    out[i] = frame[text]
                    break
    return out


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
        self.ids = _scoped_ids(tokens)              # (F5) token index -> the name as declared in its block
        self.env: Dict[str, List[Any]] = {}         # (N2) the program's names, for a helper read through at its call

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
                left = {"type": "op", "name": "?:", "args": [_EITHER, left, right]}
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
            spread = self.at(i)[1] == "..."
            if spread:
                i += 1
            node, j = self.expr(i, depth + 1)
            out.append(_SPREAD if spread else node)        # (B3) `f(...xs)`: which argument is which is unknown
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
            if self.at(self.skip_to(i + 1, ")") + 1)[1] == "=>":       # an arrow function: a helper (N2)
                return self.function_at(i, depth)
            node, j = self.expr(i + 1, depth + 1)
            return node, (j + 1 if self.at(j)[1] == ")" else self.skip_to(j, ")") + 1)
        if kind == "op" and text == "[":
            items: List[Any] = []
            j = i + 1
            while self.at(j)[0] != "eof" and self.at(j)[1] != "]":
                node, k = self.expr(j, depth + 1)
                items.append(node)
                j = k if k > j else self.skip_item(j)
                if self.at(j)[1] == ",":
                    j += 1
                elif self.at(j)[1] != "]":
                    j = self.skip_to(j, "]")
                    break
            return {"type": "array", "items": items}, j + 1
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
        if self.at(i + 1)[1] == "=>":                                    # `x => ...`
            return self.function_at(i, depth)
        head = self.ids.get(i, text)
        chain = [text]
        i += 1
        while self.at(i)[1] in (".", "?.") and self.at(i + 1)[0] == "id":
            chain.append(self.at(i + 1)[1])
            i += 2
        node: Any = self.member(chain, head)
        while True:
            nxt = self.at(i)[1]
            if nxt == "(":
                args, i = self.args(i, depth)
                node = self.call(chain, args, head if len(chain) == 1 else None) if node is not None else _UNKNOWN
                chain = []
            elif nxt == "[":
                i = self.skip_to(i + 1, "]") + 1
                node, chain = _UNKNOWN, []
            elif nxt in (".", "?.") and self.at(i + 1)[0] == "id":
                if chain:
                    chain.append(self.at(i + 1)[1])
                    node = self.member(chain, head)
                else:
                    node = _UNKNOWN             # a method of a value (`.toFixed()`): not a number read here
                i += 2
            else:
                break
        return (node if node is not None else _UNKNOWN), i

    def function_at(self, i: int, depth: int = 0) -> Any:
        """(N2) The helper whose parameters start at ``i`` (``(a, b) => ...``, ``x => ...`` or a ``function``'s ``(``):
        ``({"type": "fn", "params": [...], "body": tree or None}, end)``. Its body is read when it is ONE expression,
        or a block whose only ``return`` is at its own level; otherwise ``None`` (a call of it is unknown)."""
        params: Optional[List[str]] = []
        if self.at(i)[1] == "(":
            close = self.skip_to(i + 1, ")")
            inner = [t for t in self.t[i + 1:close]]
            if any(k != "id" and t != "," for k, t in inner):
                params = None                                      # a default or a destructured parameter
            else:                                                  # (B2) each as declared in the helper's body
                params = [self.ids.get(i + 1 + n, t) for n, (k, t) in enumerate(inner) if k == "id"]
            j = close + 1
        else:
            params, j = [self.ids.get(i, self.at(i)[1])], i + 1
        if self.at(j)[1] == "=>":
            j += 1
        if self.at(j)[1] != "{":
            body, end = self.expr(j, depth + 1)
            return {"type": "fn", "params": params, "body": body if params is not None else None}, end
        close = self.skip_to(j + 1, "}")
        level, found = 0, []
        for k in range(j + 1, close):
            kind, text = self.at(k)
            if kind == "op" and text in "{([":
                level += 1
            elif kind == "op" and text in "})]":
                level -= 1
            elif kind == "id" and text == "return":
                found.append((k, level))
        body = None
        if params is not None and len(found) == 1 and found[0][1] == 0:
            body, _e = self.expr(found[0][0] + 1, depth + 1)
        return {"type": "fn", "params": params, "body": body}, close + 1

    def inline(self, head: str, args: List[Any], depth: int = 0) -> Any:
        """(N2) A call of a helper: its body with each parameter replaced by its argument, or unknown.

        ⭐⭐ (follow-up review of #3799, B1 / B4) read against the WHOLE program's assignments (`resolve`, after every
        assignment is collected), never the names known so far: a helper assigned more than once (``let f = ...;
        f = ...``), or as anything but one function, reads as unknown, and one declared after its call reads through."""
        entries = self.env.get(head, [])
        fn = entries[0] if len(entries) == 1 else None
        if (not isinstance(fn, Mapping) or fn.get("type") != "fn" or fn.get("body") is None or fn.get("params") is None
                or depth > 8):
            return _UNKNOWN
        params = list(fn["params"])
        bound = dict(zip(params, args))

        def put(node: Any) -> Any:
            if isinstance(node, Mapping):
                if node.get("type") == "name":
                    value = str(node.get("value"))
                    if value in bound:
                        return bound[value]
                    if value in params:
                        return {"type": "null"}            # a parameter the call left out is undefined
                return {k: (put(v) if k in ("args", "items") else {pk: put(pv) for pk, pv in v.items()}
                            if k == "props" and isinstance(v, Mapping) else v) for k, v in node.items()}
            if isinstance(node, list):
                return [put(x) for x in node]
            return node

        return self.resolve(put(fn["body"]), depth + 1)

    def resolve(self, node: Any, depth: int = 0) -> Any:
        """(B1 / B4) ``node`` with each helper's call (``{"type": "inl"}``) read through against the whole program."""
        if isinstance(node, list):
            return [self.resolve(x, depth) for x in node]
        if not isinstance(node, Mapping) or node.get("type") == "fn":
            return node                                     # a helper's own body is read at its call
        if node.get("type") == "inl":
            return self.inline(str(node.get("head")), [self.resolve(a, depth) for a in node.get("args") or []], depth)
        return {k: (self.resolve(v, depth) if k in ("args", "items") else
                    {pk: self.resolve(pv, depth) for pk, pv in v.items()} if k == "props" and isinstance(v, Mapping)
                    else v) for k, v in node.items()}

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
                props[text] = {"type": "name", "value": self.ids.get(i, text)}  # `{ cost }`
                i += 1
            if self.at(i)[1] not in (",", "}"):
                i = self.skip_item(i)
            if self.at(i)[1] == ",":
                i += 1
            elif self.at(i)[1] != "}":
                break
        return {"type": "object", "props": props}, i + 1

    def member(self, chain: List[str], head: Optional[str] = None) -> Any:
        if len(chain) == 2 and chain[0] == "bar" and chain[1] in _PRICE_KEYS | {"volume"}:
            return {"type": "series", "name": chain[1]}
        if len(chain) == 3 and chain[:2] == ["bar", "input"]:
            return {"type": "series", "name": chain[2]}                      # a member's setting
        if len(chain) == 2 and chain[0] == "bar" and chain[1] in _BAR_FIELDS:
            return {"type": "barfield"}                                      # bar.index, bar.time, ...: no price
        if len(chain) == 1:
            return {"type": "name", "value": head or chain[0]}
        return {"type": "name", "value": ".".join(chain)}

    def source(self, node: Any) -> Any:
        """A helper's source argument: a quoted series (``'close'``, or a name ``bar.set`` recorded), or a value."""
        if isinstance(node, Mapping) and node.get("type") == "str":
            name = node.get("value")
            if name in _PRICE_KEYS | {"volume"}:
                return {"type": "series", "name": name}
            return {"type": "name", "value": f"'{name}"}
        return node

    def call(self, chain: List[str], args: List[Any], head: Optional[str] = None) -> Any:
        if any(a is _SPREAD for a in args):
            return _UNKNOWN                                 # (B3) `f(...[bar.close, e])`: unknown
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
        if len(chain) == 1 and head is not None:
            # (N2) a helper of the program's own, read through once every assignment is known (B1 / B4: `resolve`)
            return {"type": "inl", "head": head, "args": args}
        return _UNKNOWN


def _program_parts(source: str) -> Dict[str, Any]:
    """The program as the rule reads it: the names' assignments, the values ``compute`` returns per output key, the
    y of each drawing, each condition, and the declared outputs."""
    toks = _tokens(source)
    r = _Reader(toks)
    env: Dict[str, List[Any]] = {}
    r.env = env                                            # (N2) a helper is read through at its call
    owner = _function_owner(toks)                          # (N2) which function body each token is in
    returns: Dict[str, List[Any]] = {}
    drawings: List[Tuple[str, Any]] = []
    tested: List[Any] = []
    outputs: Dict[str, Dict[str, Any]] = {}
    unread: List[Any] = []
    name: Optional[str] = None
    pane: Optional[str] = None
    declared = outputs_read = False
    n = len(toks)
    i = 0
    while i < n:
        kind, text = toks[i]
        nxt = r.at(i + 1)[1]
        if kind == "id" and text in ("const", "let", "var") and r.at(i + 1)[0] == "id":
            j = i + 1
            while r.at(j)[0] == "id":                          # `let a = 1, b = 2`
                target = r.ids.get(j, r.at(j)[1])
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
            target = r.ids.get(i, text) if len(chain) == 1 else ".".join(chain)
            node, _k = r.expr(i + 2)
            if nxt != "=":
                node = {"type": "op", "name": nxt[0], "args": [{"type": "name", "value": target}, node]}
            env.setdefault(target, []).append(node)
        if kind == "id" and text == "function" and r.at(i + 1)[0] == "id" and r.at(i + 2)[1] == "(":
            fid = r.ids.get(i + 1, r.at(i + 1)[1])        # `function piv(h, l, c) { return ... }`: read through
            env.setdefault(fid, []).append(r.function_at(i + 2)[0])
        if kind == "id" and text == "return" and owner.get(i) not in (COMPUTE, None):
            i += 1
            continue                                        # (N2) a helper's own return: read at its call, if drawn
        if kind == "id" and text == "return":
            if r.at(i + 1)[1] in (";", "}", ""):
                i += 1
                continue                                    # a bare `return`: nothing drawn on this bar
            node, _k = r.expr(i + 1)
            if isinstance(node, Mapping) and node.get("type") == "object":
                for key, value in node["props"].items():
                    returns.setdefault(key, []).append(value)
            elif not (isinstance(node, Mapping) and node.get("type") == "null"):
                unread.append(node)                         # (F4) `return out`, a helper's `return v`: not read here
        if kind == "id" and text in ("if", "while") and nxt == "(":
            node, _k = r.expr(i + 2)
            tested.append(node)
        if kind == "id" and text == "bar" and r.at(i + 1)[1] == "." and r.at(i + 3)[1] == "(":
            method = r.at(i + 2)[1]
            if method in ("set", "label", "line", "box"):
                args, _k = r.args(i + 3, 0)
                if method != "set" and any(a is _SPREAD for a in args):
                    drawings.append((f"bar.{method}(...)", _UNKNOWN))   # (B3) which argument is the y is unknown
                elif method == "set" and len(args) >= 2 and isinstance(args[0], Mapping) and args[0].get("type") == "str":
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
            declared = True
            said = props.get("name")
            if isinstance(said, Mapping) and said.get("type") == "str":
                name = said.get("value")
            text_of = lambda v: v.get("value") if isinstance(v, Mapping) and v.get("type") == "str" else None  # noqa: E731
            # (F4) the pane as written: 'own' when it is not given (the sandbox's default), None when it cannot be read
            pane = "own" if "pane" not in props else text_of(props.get("pane"))
            outs = props.get("outputs")
            outputs_read = "outputs" not in props or (isinstance(outs, Mapping) and outs.get("type") == "object")
            for key, o in ((outs or {}).get("props") or {}).items() if isinstance(outs, Mapping) else []:
                p = o.get("props") if isinstance(o, Mapping) and o.get("type") == "object" else {}
                between = p.get("between")
                outputs[key] = {"type": text_of(p.get("type")) or "line", "label": text_of(p.get("label")),
                                "between": [text_of(e) for e in between.get("items") or []]
                                if isinstance(between, Mapping) and between.get("type") == "array" else None}
        i += 1
    # ⭐⭐ (follow-up review of #3799, B1 / B4) THE SECOND PASS: every assignment is collected now, so each helper's call
    # is read through against the whole program (one assigned twice is unknown; one declared after its call is read)
    done = {key: r.resolve(trees) for key, trees in env.items()}
    return {"env": done, "returns": {k: r.resolve(v) for k, v in returns.items()},
            "drawings": [(where, r.resolve(y)) for where, y in drawings], "tested": r.resolve(tested),
            "outputs": outputs, "name": name, "unread": r.resolve(unread), "pane": pane if declared else None,
            "declared": declared, "outputs_read": outputs_read}


def _reads_own(tokens: List[Tuple[str, str]]) -> bool:
    """(F4) Does the program name a member series: any string literal that starts ``MY:OWN_``."""
    return any(k == "str" and _unquote(t).strip().upper().startswith("MY:OWN_") for k, t in tokens)


def _resolved(tree: Any, env: Mapping[str, List[Any]], busy: Optional[set] = None) -> bool:
    """(F4, FAIL CLOSED) Is every leaf of ``tree`` a value this reader knows (a price, a number, a setting, a data read,
    a name whose every assignment is known)? A helper's call, an array element, a destructured or computed name is
    not."""
    busy = busy if busy is not None else set()
    if not isinstance(tree, Mapping):
        return False
    t = tree.get("type")
    if t in ("num", "null", "str", "series", "barfield", "either"):
        return True
    if t == "name":
        key = str(tree.get("value"))
        if key in busy:
            return True
        if key not in env:
            return False
        busy.add(key)
        try:
            return all(_resolved(x, env, busy) for x in env[key])
        finally:
            busy.discard(key)
    if t == "object":
        props = tree.get("props") if isinstance(tree.get("props"), Mapping) else {}
        return "value" in props and _resolved(props["value"], env, busy)
    if t in ("sym", "call", "op", "offset", "tf"):
        return all(_resolved(a, env, busy) for a in tree.get("args") or [])
    return False


def _say(node: Any) -> str:
    if isinstance(node, Mapping) and node.get("type") == "str":
        return repr(node.get("value"))
    return "..."


#: Output types a program draws as a number on its pane's scale.
_DRAWN_TYPES = ("line", "histogram")
#: the values a 'candles' output returns, each drawn on its pane's scale
_CANDLE_PARTS = ("open", "high", "low", "close")


def _candle_parts(tree: Any) -> Optional[Dict[str, Any]]:
    """A 'candles' output's returned value as ``{part: tree}`` (``{}`` for nothing drawn), or None when it cannot be
    read: an object literal ``{ open, high, low, close }``, ``null``, or an either-or of those."""
    if not isinstance(tree, Mapping):
        return None
    if tree.get("type") == "null":
        return {}
    if tree.get("type") == "object":
        props = tree.get("props") if isinstance(tree.get("props"), Mapping) else {}
        return {part: props[part] for part in _CANDLE_PARTS if part in props}
    args = tree.get("args") if isinstance(tree.get("args"), list) else []
    if tree.get("type") == "op" and tree.get("name") == "?:" and len(args) == 3:
        a, b = _candle_parts(args[1]), _candle_parts(args[2])
        if a is None or b is None:
            return None
        both: Dict[str, Any] = {}
        for part in _CANDLE_PARTS:
            sides = [x[part] for x in (a, b) if part in x]
            if sides:
                both[part] = sides[0] if len(sides) == 1 else {"type": "op", "name": "?:", "args": [_EITHER, *sides]}
        return both
    return None


def js_problems(source: Any, *, name: Any = None, pane: Optional[str] = None) -> List[str]:
    """Every place a JavaScript program uses a member's own series as a price (``[]`` when none does, or when the
    program reads none: a program with no string literal starting ``MY:OWN_`` is never read).

    ⭐⭐ (review of #3793, F4) FAIL CLOSED: in a program that reads a member series and draws on the price pane (or a pane
    this reader cannot read), every drawn line or histogram, every edge of a fill and every drawing's y must READ as a
    price, a number or nothing. A helper's call, an array element, a destructured or computed name, a return that is
    not an object literal is not read here, so it is refused too (one repair, then the gate)."""
    if not isinstance(source, str):
        return []
    try:
        toks = _tokens(source)
        if not _reads_own(toks):
            return []
        parts = _program_parts(source)
    except Exception:                                   # noqa: BLE001 -- unreadable: held as unreadable below
        return ["the program cannot be read, and it reads the member's own series"]
    env = parts["env"]
    judge = _Judge(env)
    out: List[str] = []
    written = parts["pane"] if parts["declared"] else pane
    strict = written != "own"                          # 'price', or a pane that cannot be read
    for tree in [t for ts in env.values() for t in ts] + parts["tested"]:
        judge.kind(tree)
    unread = "cannot be read as a price, a number or nothing (a helper, an array element, a destructured or computed " \
             "value), and this program reads the member's own series on the price chart"
    if strict and not parts["declared"]:
        out.append("the program's indicator({...}) declaration cannot be read")
    if strict and parts["declared"] and not parts["outputs_read"]:
        out.append("the program's outputs cannot be read")
    if strict and parts["unread"]:
        out.append(f"a value compute returns {unread}")
    own_drawn: List[bool] = []
    kinds_of: Dict[str, Tuple[Optional[str], Optional[str]]] = {}
    for key, trees in parts["returns"].items():
        declared = parts["outputs"].get(key, {"type": "line", "label": None})
        kinds = [judge.kind(t) for t in trees]
        kind = judge.either([k for k in kinds if k[0] is not None], f"returned as `{key}` beside")
        kinds_of[key] = kind
        typ = declared.get("type")
        if typ == "candles":
            # ⭐ (follow-up review of #3799) a candle's open, high, low and close are each drawn on its pane's scale
            parts_of = [_candle_parts(t) for t in trees]
            if strict and any(p is None for p in parts_of):
                out.append(f"output `{key}` {unread}")
            leaves = {part: [p[part] for p in parts_of if p is not None and part in p] for part in _CANDLE_PARTS}
            kinds = {part: judge.either([k for k in (judge.kind(t) for t in ts) if k[0] is not None],
                                        f"returned as the {part} of `{key}` beside") for part, ts in leaves.items()}
            judge.either([k for k in kinds.values() if k[0] is not None], f"drawn in the candle `{key}` beside")
            for part, kind in kinds.items():
                out += _drawn_problems(f"output `{key}` ({part})", kind, on_price=strict, drawn=True,
                                       label=declared.get("label"), key=key)
                if leaves[part]:
                    own_drawn.append(kind[0] == OWN)
                if strict and kind[0] != OWN and not all(_resolved(t, env) for t in leaves[part]):
                    out.append(f"output `{key}` ({part}) {unread}")
            continue
        if typ not in _DRAWN_TYPES + ("value",):
            continue
        drawn = typ in _DRAWN_TYPES
        out += _drawn_problems(f"output `{key}`", kind, on_price=strict, drawn=drawn,
                               label=declared.get("label"), key=key)
        if drawn:
            own_drawn.append(kind[0] == OWN)
            if strict and kind[0] != OWN and not all(_resolved(t, env) for t in trees):
                out.append(f"output `{key}` {unread}")
    for key, declared in parts["outputs"].items():
        if declared.get("type") != "fill" or not strict:
            continue
        edges = declared.get("between")
        if edges is None:
            out.append(f"the fill `{key}`'s edges cannot be read")
            continue
        for edge in edges:
            if edge in parts["returns"]:
                trees = parts["returns"][edge]
                if kinds_of.get(edge, (None,))[0] == OWN:
                    out.append(f"the fill `{key}` shades from the member's own series (output `{edge}`) to the candles")
                elif not all(_resolved(t, env) for t in trees):
                    out.append(f"the fill `{key}`'s edge `{edge}` {unread}")
            elif edge is None:
                out.append(f"the fill `{key}` has an edge that cannot be read")
    for where, y in parts["drawings"]:
        kind = judge.kind(y)
        if strict and kind[0] == OWN:
            out += _drawn_problems(where, kind, on_price=True, drawn=True, label=None, key=None)
        elif strict and not _resolved(y, env):
            out.append(f"{where}'s y {unread}")
    said = name if isinstance(name, str) and name.strip() else parts["name"]
    word = _price_word(said)
    if strict and word and own_drawn and all(own_drawn):
        out.append(f"the indicator draws only the member's own series and has the price word {word!r} in its name")
    return list(dict.fromkeys(judge.found + out))


def unreadable_only(found: List[str]) -> bool:
    """(N3) Is every finding one this reader could not follow (none a member series used as a price)?"""
    return bool(found) and all(UNREAD_TAG in f for f in found)


def repair(found: List[str], lane: str) -> str:
    """The repair the model is told: what was found, then the rule and the way back in the lane's own words. A finding
    of a member series used as a price gets the average-cost repair; findings that are ALL unreadable get
    `UNREAD_REPAIR` (N3)."""
    shown = "; ".join(found[:4])
    if unreadable_only(found):
        return f"{shown}. {UNREAD_REPAIR}"
    return f"{shown}. {REPAIR}{REPAIR_JS if lane == 'js' else REPAIR_FORMULA}"
