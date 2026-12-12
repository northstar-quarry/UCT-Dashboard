"""⭐⭐ (2026-12-02 capability sweep, themes D and E) FORMULA SHAPES THAT DRAW A WRONG NUMBER, AND READS UNDER ANOTHER NAME.

Each finding of the sweep, made a rule about the SHAPE of a change rather than about one request:

  * T129 ``check_never_together``: one bar asked for two things that cannot both hold ("an inside bar, then a close above
    the prior high", written on the SAME bar: high <= high[1] && close > high[1]; a close is never above its own high);
  * T071 ``check_bars_of_a_higher_timeframe``: rising / falling over a weekly (monthly) read on a chart of shorter bars
    compares the chart's own bars of a value that holds still all week, so ``rising(tf(x, W), 2)`` never fires; the bars
    it means are the read's own (``tf(x, W) > tf(x[1], W)``);
  * T235 ``check_own_count_floor``: a running count of the member's own journal events less a number (``cum(entries) - 1``,
    "adds since the first buy") draws below zero before the first event;
  * T273 ``check_read_names``: a data read titled with the name of a DIFFERENT index (FRED's broad dollar index
    DTWEXBGS called the US Dollar Index, ICE's DXY); and ``read_name_notes`` says which index it is, every time;
  * T211 ``ttm_quarter_claims`` (live verify; the gate is ``definition_conversation.check_ttm_quarter``): a difference of trailing-twelve-month reads (4 * TTM now - 3 * TTM a
    quarter ago) called a quarter's margin; no quarter of it is held, so none can be recovered;
  * T128 ``session_vwap_notes``: on a chart of daily (or longer) bars a session VWAP has ONE bar to weigh, so it is that
    bar's typical price, (high + low + close) / 3. A formula reads no bars shorter than the chart's: the door says so.

The gates raise the door's own ``_Refused`` with a repair the model can act on; each gate's member sentence is in
``definition_conversation.REFUSALS``. Called once from ``definition_conversation._converse_turn``.
"""
from __future__ import annotations

import json
import re
from typing import Any, Dict, List, Mapping, Optional, Tuple

NEVER_TOGETHER_GATE = "envelope:never-together"
HIGHER_TF_BARS_GATE = "envelope:higher-tf-bars"
OWN_COUNT_FLOOR_GATE = "envelope:own-count-below-zero"
READ_NAME_GATE = "envelope:read-misnamed"

#: The chart codes in the order of their bar length (minutes first).
_TF_MINUTES = {"1": 1, "5": 5, "15": 15, "30": 30, "60": 60, "120": 120, "240": 240, "D": 1440, "W": 7 * 1440,
               "M": 31 * 1440}


def _dc():
    from api.services import definition_conversation as dc        # noqa: PLC0415 -- the door imports this module
    return dc


def _formula(node: Any) -> str:
    """A tree as the formula text the model writes (the planner's own printer); a tree it cannot print, as JSON."""
    try:
        from api.services import definition_concierge                 # noqa: PLC0415
        return definition_concierge.formula_for(node)
    except Exception:                                                 # noqa: BLE001 -- the repair text only
        return _key(node)


def _key(node: Any) -> str:
    return json.dumps(node, sort_keys=True, default=str)


def _series(node: Any, name: str) -> bool:
    return isinstance(node, Mapping) and node.get("type") == "series" and node.get("name") == name


def _conjuncts(tree: Any) -> List[Any]:
    """The parts an `&&` chain asks of one bar, flattened."""
    if isinstance(tree, Mapping) and tree.get("type") == "op" and tree.get("name") == "&&":
        return [c for a in tree.get("args") or [] for c in _conjuncts(a)]
    return [tree]


def _bounds(part: Any) -> List[Tuple[str, str, bool, Any]]:
    """``(price, side, strict, level)`` for one conjunct: ``high <= X`` is ("high", "below", False, X), ``close > X``
    ("close", "above", True, X), ``crossOver(close, X)`` ("close", "above", True, X), and ``close == X`` (either order)
    BOTH ("close", "above", False, X) and ("close", "below", False, X) (follow-up review of #3808: an equality sits AT
    the level, so ``close == high[1] && high < high[1]`` never holds, while ``close == X && high <= X`` can)."""
    if not isinstance(part, Mapping):
        return []
    args = part.get("args") or []
    if part.get("type") == "call" and part.get("name") in ("crossOver", "crossUnder") and len(args) == 2:
        if _series(args[0], "close"):
            return [("close", "above" if part["name"] == "crossOver" else "below", True, args[1])]
        return []
    if part.get("type") != "op" or len(args) != 2:
        return []
    name, a, b = part.get("name"), args[0], args[1]
    if not isinstance(name, str):
        return []
    out = []
    if name == "==":                   # (follow-up review of #3808) AT the level: both sides, neither strict
        return [(price.get("name"), side, False, level) for price, level in ((a, b), (b, a))
                if isinstance(price, Mapping) and price.get("type") == "series" for side in ("above", "below")]
    for op, price, level in ((name, a, b), (_FLIP.get(name), b, a)):
        # ⭐⭐ (2026-12-03) ONLY AN ORDERING (OR `==`, above) BOUNDS A PRICE. Every other two-argument op (`!=`, `+`, `-`,
        # `*`, `/`, `||`, ...) puts nothing on a side, so it is no bound. ⚰️ The side was read with `[op]`: a conjunct of
        # an `&&` comparing a price series with `==` raised KeyError('==') out of the gate, and the door answered
        # internal:error to a turn it could have judged (and here passed).
        side = _SIDES.get(op)
        if side is None or not isinstance(price, Mapping) or price.get("type") != "series":
            continue
        out.append((price.get("name"), side, op in (">", "<"), level))
    return out


#: The orderings ``_bounds`` reads, the side each puts its left operand on, and each one's mirror (``a > b`` is
#: ``b < a``). Nothing else bounds a price (``==`` is read before them: both non-strict sides).
_SIDES = {">": "above", ">=": "above", "<": "below", "<=": "below"}
_FLIP = {">": "<", "<": ">", ">=": "<=", "<=": ">="}


def _equal_said(conjuncts: List[Any], price: str, level: Any) -> bool:
    """Is ``price == level`` (either order) one of the conjuncts, so the refusal quotes the ``==`` it was written as?"""
    for c in conjuncts:
        args = c.get("args") if isinstance(c, Mapping) and c.get("type") == "op" and c.get("name") == "==" else None
        if isinstance(args, list) and len(args) == 2:
            for p, lv in ((args[0], args[1]), (args[1], args[0])):
                if _series(p, price) and _key(lv) == _key(level):
                    return True
    return False


def never_together(tree: Any) -> Optional[Tuple[str, str]]:
    """The first pair of conditions an `&&` chain asks of ONE bar that cannot both hold, as their two texts, or None.
    A close is never above its own high nor below its own low: ``high <= X`` with ``close > X`` (or a cross of the close
    over X), and ``low >= X`` with ``close < X``."""
    conjuncts = _conjuncts(tree)
    parts = [b for c in conjuncts for b in _bounds(c)]
    for price, side, strict, level in parts:
        if price != "close":
            continue
        cap, against = ("high", "below") if side == "above" else ("low", "above")
        for p2, s2, strict2, level2 in parts:
            if p2 == cap and s2 == against and _key(level2) == _key(level) and (strict or strict2):
                said = _formula(level)
                bound = ("<" if strict2 else "<=") if cap == "high" else (">" if strict2 else ">=")
                close = f"{'>' if side == 'above' else '<'}{'' if strict else '='}"
                # a non-strict side read from an equality is quoted as the `==` the build wrote
                bound = "==" if not strict2 and _equal_said(conjuncts, cap, level) else bound
                close = "==" if not strict and _equal_said(conjuncts, "close", level) else close
                return f"{cap} {bound} {said}", f"close {close} {said}"
    return None


def check_never_together(envelope: Mapping[str, Any]) -> None:
    """⭐⭐ (T129) ONE BAR NEVER ASKED FOR TWO THINGS THAT CANNOT BOTH HOLD. Refused with the two-bar shape as its repair."""
    if envelope.get("disposition") not in (None, "change"):
        return
    dc = _dc()
    for where, tree in dc._trees_of(envelope):
        for node in dc._walk(tree):
            if not (isinstance(node, Mapping) and node.get("type") == "op" and node.get("name") == "&&"):
                continue
            pair = never_together(node)
            if pair:
                raise dc._Refused(
                    NEVER_TOGETHER_GATE,
                    f"{where}: `{pair[0]}` and `{pair[1]}` are asked of the SAME bar, and a bar's close is never above "
                    "its own high (nor below its own low), so this never fires. " + TWO_BARS_REPAIR)


#: ⭐⭐ (live verify of #3712, T129) THE REPAIR NAMES THE OFFSET FIX ITSELF, for any set-up and trigger: the member's
#: "then", "after", "next", "yesterday ... today" put the set-up on an EARLIER bar than the trigger.
TWO_BARS_REPAIR = (
    "When the request sets something up and THEN triggers (\"then\", \"after\", \"next\", \"yesterday ... today\"), the "
    "set-up is an EARLIER bar: move that whole condition one bar back, every read in it one bar earlier (x becomes "
    "x[1], x[1] becomes x[2]), and test the trigger on this bar against the set-up bar's level (close > high[1], or "
    "crossOver(close, high[1]) for the first close through it). An inside bar then a break of its high is "
    "high[1] <= high[2] && low[1] >= low[2] && crossOver(close, high[1]). On a chart below a day a DAY's set-up is "
    "read inside the last finished day instead: tf(high <= high[1] && low >= low[1], D) && crossOver(close, tf(high, D)).")


# ── T071: the bars of a higher-timeframe read ────────────────────────────────────────────────────────────────────────

def _chart_minutes(chart: Any) -> Optional[int]:
    tf = chart.get("tf") if isinstance(chart, Mapping) else None
    return _TF_MINUTES.get(str(tf)) if tf is not None else None


def higher_tf_only(tree: Any, chart_minutes: int) -> Optional[str]:
    """The timeframe code when every bar value the tree reads is inside a closed read (``tf``) of a timeframe LONGER
    than the chart's, else None. Numbers read no bars; another symbol's read is judged by what it wraps."""
    codes: List[str] = []

    def go(n: Any) -> bool:
        if not isinstance(n, Mapping):
            return True
        t = n.get("type")
        if t == "tf":
            m = _TF_MINUTES.get(str(n.get("value")))
            if m is None or m <= chart_minutes:
                return False
            codes.append(str(n.get("value")))
            return True
        if t in ("series", "tf_live", "input", "ref", "var", "setting"):
            return False
        return all(go(a) for a in n.get("args") or [])
    return codes[0] if go(tree) and codes else None


def check_bars_of_a_higher_timeframe(envelope: Mapping[str, Any], chart: Any) -> None:
    """⭐⭐ (T071) RISING OR FALLING OVER A WEEKLY READ COUNTS WEEKS, NOT THE CHART'S DAYS. ``rising(tf(x, W), 2)`` on a
    daily chart asks the weekly value to rise on two daily bars in a row; it holds still all week, so it never does.
    Over ONE bar (``rising(tf(x, W), 1)``) it fires on the first daily bar after a higher weekly close, which is a real
    signal, and passes."""
    if envelope.get("disposition") not in (None, "change"):
        return
    minutes = _chart_minutes(chart)
    if minutes is None:
        return
    dc = _dc()
    for where, tree in dc._trees_of(envelope):
        for node in dc._walk(tree):
            if not (isinstance(node, Mapping) and node.get("type") == "call" and node.get("name") in ("rising", "falling")):
                continue
            args = node.get("args") or []
            code = higher_tf_only(args[0], minutes) if args else None
            if code is None:
                continue
            n = args[1].get("value") if len(args) > 1 and isinstance(args[1], Mapping) else 1
            if not isinstance(n, (int, float)) or n < 2:
                continue        # rising(tf(x, W), 1) fires on the first chart bar after a higher weekly close: legitimate
            raise dc._Refused(
                HIGHER_TF_BARS_GATE,
                f"{where}: {node['name']}(..., {n}) is taken over the chart's own {chart.get('tf')} bars of a value read "
                f"on {code} bars, which holds still until each {code} bar closes, so it compares bars of the same value "
                f"and (nearly) never fires. Count the {code} bars INSIDE the read: rising over 2 closed weeks of x is "
                f"tf(x, {code}) > tf(x[1], {code}) && tf(x[1], {code}) > tf(x[2], {code}) (falling: <).")


# ── T235: a count of the member's own events, less a number ──────────────────────────────────────────────────────────

def _reads_own(tree: Any) -> bool:
    dc = _dc()
    return any(isinstance(n, Mapping) and n.get("type") == "sym" and str(n.get("value") or "").startswith("MY:OWN_")
               for n in dc._walk(tree))


#: A subtraction under these is TESTED, never drawn ("cum(own) - 1 >= 2" is true or false, never -1): not held.
_TESTS = (">", ">=", "<", "<=", "==", "!=", "&&", "||", "!", "and", "or", "not")
_TESTS_CALLS = ("crossOver", "crossUnder", "crossAny", "crossover", "crossunder", "cross")


def check_own_count_floor(envelope: Mapping[str, Any]) -> None:
    """⭐⭐ (T235) ``cum(<the member's own entries>) - 1`` ("the adds since my first buy") draws -1 on every bar before the
    first entry, while the reply says it stays at 0. A count of the member's own events less a positive number is
    floored at zero (``max(..., 0)``) or blank before the first event (a ``?:`` over it), or refused for that repair.
    Only a DRAWN subtraction is held: one inside a comparison (``cum(own) - 1 >= 2``) is tested, never drawn."""
    if envelope.get("disposition") not in (None, "change"):
        return
    dc = _dc()

    def go(n: Any, guarded: bool, where: str) -> None:
        if not isinstance(n, Mapping):
            return
        args = n.get("args") or []
        if n.get("type") == "op" and n.get("name") == "-" and len(args) == 2 and not guarded:
            left, right = args
            if (isinstance(right, Mapping) and right.get("type") == "num" and isinstance(right.get("value"), (int, float))
                    and right["value"] > 0 and isinstance(left, Mapping) and left.get("type") == "call"
                    and left.get("name") == "cum" and _reads_own(left)):
                raise dc._Refused(
                    OWN_COUNT_FLOOR_GATE,
                    f"{where}: `{_formula(n)}` is {-right['value']:g} on every bar before the member's first "
                    "recorded event (the running count is 0 there), so the line sits below zero. Floor it: "
                    f"max({_formula(n)}, 0), or leave it blank until the first event "
                    f"({_formula(left)} >= 1 ? {_formula(n)} : 0/0), and say which in `reply`.")
        held = (guarded or (n.get("type") == "call" and n.get("name") in ("max",) + _TESTS_CALLS)
                or (n.get("type") == "op" and n.get("name") in ("?:",) + _TESTS))
        for a in args:
            go(a, held, where)

    for where, tree in dc._trees_of(envelope):
        go(tree, False, where)


# ── T273: a read under another index's name ──────────────────────────────────────────────────────────────────────────

#: A data read that is NOT the better-known index members call by a similar name: the read, the words that name the
#: other index (never this read's own name), the words that do name this read, and the door's sentence for it.
MISNAMED_READS: Dict[str, Dict[str, str]] = {
    "FRED:DTWEXBGS": {
        "other": r"\bdxy\b|\bdx[\s-]*y\b|^\s*(?:the\s+)?(?:u\.?s\.?\s+)?dollar\s+index\s*$|\bu\.?s\.?\s+dollar\s+index\b",
        "own": r"\bbroad\b|dtwexbgs|trade[\s-]*weighted|\bfed\b|federal\s+reserve",
        "title": "Broad Dollar Index (FRED DTWEXBGS)",
        "note": ("This is the Federal Reserve's nominal broad dollar index (FRED DTWEXBGS, the dollar against a basket "
                 "of 26 currencies), not ICE's US Dollar Index (DXY, 6 currencies): the two move together but are "
                 "different numbers."),
    },
}


def _named(text: Any, row: Mapping[str, str]) -> bool:
    return isinstance(text, str) and bool(re.search(row["other"], text, re.I)) and not re.search(row["own"], text, re.I)


def check_read_names(envelope: Mapping[str, Any]) -> None:
    """⭐⭐ (T273) A READ IS NEVER TITLED WITH ANOTHER INDEX'S NAME: an indicator, output label or key that calls FRED's
    broad dollar index "US Dollar Index" or "DXY" is refused, with its own name as the repair."""
    if envelope.get("disposition") not in (None, "change"):
        return
    dc = _dc()
    for op in envelope.get("ops") or []:
        if not isinstance(op, Mapping):
            continue
        outputs = op.get("outputs") if op.get("op") == "create" else [op] if op.get("op") == "add_output" else []
        reads = {str(n.get("value")) for o in outputs or [] if isinstance(o, Mapping)
                 for n in dc._walk(o.get("tree")) if isinstance(n, Mapping) and n.get("type") == "sym"}
        for read, row in MISNAMED_READS.items():
            if read not in reads:
                continue
            drawn = [o for o in outputs if isinstance(o, Mapping) and o.get("tree") is not None]
            own = [o for o in drawn if read in _dc_reads(o.get("tree"))]
            # the indicator's name is this read's only when EVERY output is it ("DXY Comparison" with a DXY output and
            # a broad-dollar output names the DXY one, rightly)
            said = ([op.get("name")] if own and len(own) == len(drawn) else []) + [
                w for o in own for w in (o.get("label"), o.get("key"))]
            wrong = next((w for w in said if _named(w, row)), None)
            if wrong is not None:
                raise dc._Refused(
                    READ_NAME_GATE,
                    f'"{wrong}" names a different index than {read} reads. Title it by its own name ("{row["title"]}"), '
                    f"label and key it the same way, and say in `reply`: {row['note']}")


def _dc_reads(tree: Any) -> set:
    return {str(n.get("value")) for n in _dc()._walk(tree) if isinstance(n, Mapping) and n.get("type") == "sym"}


def read_name_notes(envelope: Mapping[str, Any]) -> List[Dict[str, Any]]:
    """The door's own sentence for each such read a change draws, once."""
    if envelope.get("disposition") != "change":
        return []
    used = set()
    for _where, tree in _dc()._trees_of(envelope):
        used |= _dc_reads(tree)
    return [{"text": row["note"]} for read, row in MISNAMED_READS.items() if read in used]


# ── T128: a session VWAP on a chart of whole sessions ────────────────────────────────────────────────────────────────

SESSION_VWAP_FNS = ("vwap", "vwapOf")
#: (2026-12-03, frontier F119) within the 300 characters a note may hold: at 314 the browser refused the whole change
SESSION_VWAP_NOTE = (
    "On this chart each bar is a whole session or more, and a formula reads no shorter bars, so a session VWAP here "
    "has no intraday trades to weigh: it can be at most each bar's typical price, (high + low + close) / 3. Open it on "
    "an intraday chart for the real session VWAP.")


def session_vwap_notes(envelope: Mapping[str, Any], chart: Any) -> List[Dict[str, Any]]:
    """⭐⭐ (T128) A change that draws ``vwap()`` (or ``vwapOf``) on a daily, weekly or monthly chart is told, by the door,
    that it is the bar's typical price there."""
    minutes = _chart_minutes(chart)
    if envelope.get("disposition") != "change" or minutes is None or minutes < _TF_MINUTES["D"]:
        return []
    dc = _dc()
    for _where, tree in dc._trees_of(envelope):
        if any(isinstance(n, Mapping) and n.get("type") == "call" and n.get("name") in SESSION_VWAP_FNS
               for n in dc._walk(tree)):
            return [{"text": SESSION_VWAP_NOTE}]
    return []


# ── T211 (live verify): a quarter's value from trailing-twelve-month reads ───────────────────────────────────────────

TTM_QUARTER_GATE = "envelope:ttm-quarter"


def ttm_quarter_claims(envelope: Mapping[str, Any]) -> List[str]:
    """⭐⭐ (live verify 2026-12-02, T211) The sentences of a change's reply, indicator names and output labels that
    present a single quarter's value of a series its formulas read only as trailing twelve months
    (``data_catalogue.ttm_quarter_claims``: the one rule both lanes keep), or []."""
    if envelope.get("disposition") != "change":
        return []
    from api.services import data_catalogue                       # noqa: PLC0415
    dc = _dc()
    reads = set()
    for _where, tree in dc._trees_of(envelope):
        reads |= _dc_reads(tree)
    texts = [envelope.get("reply")]
    for op in envelope.get("ops") or []:
        if not isinstance(op, Mapping):
            continue
        texts.append(op.get("name"))
        outputs = op.get("outputs") if op.get("op") == "create" else [op] if op.get("op") == "add_output" else []
        texts.extend(o.get("label") for o in outputs or [] if isinstance(o, Mapping))
    return data_catalogue.ttm_quarter_claims([t for t in texts if isinstance(t, str)], reads)


# the gate itself is ``definition_conversation.check_ttm_quarter``: a guard gate in ``GUARD_REFUSALS`` (a WORDING gate,
# ``SOFT_GATES``), raised by one function of the door's own module (#3751 review, F6)


def check_all(envelope: Mapping[str, Any], chart: Any) -> None:
    """The gates above, in one call at the door."""
    check_never_together(envelope)
    check_bars_of_a_higher_timeframe(envelope, chart)
    check_own_count_floor(envelope)
    check_read_names(envelope)


def notes(envelope: Mapping[str, Any], chart: Any) -> List[Dict[str, Any]]:
    """The door's own sentences above, in one call."""
    return read_name_notes(envelope) + session_vwap_notes(envelope, chart)
