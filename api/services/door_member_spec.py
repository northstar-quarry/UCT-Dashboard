"""⭐⭐ (2026-12-02, hidden set H05 / H40) THE MEMBER'S EXPLICIT SPEC WINS OVER A HOUSE RECIPE.

A sealed hidden-set run found one failure class twice: a house definition overrode what the member had spelled out.

  * H05 (paraphrased): a trailing stop for LONGS that ratchets up, never moves down, and restarts under price after a
    close below it. The door built UCT's checked ATR Trailing Stop, a long/short FLIP stop: after a break the line
    jumped above price and ratcheted DOWN, against "longs" and "never down". The reply only said it "flips".
  * H40 (paraphrased): five trend-template rules, listed. The door built UCT's whole published template and ADDED a
    rule the member had not listed (the close at least 1.3 times the year's low), which can switch the result off.

Why the recipe won. The instructions offered two stops only (a running value that never resets, or the flip), so a
one-sided stop that restarts fell to the flip; a named library stop is "copied exactly" (`NAMED_RULE`); and the
published-rule gate (`check_house_rules`) refused any build that left out one of the rule's numbers, so a member's
shorter list was "repaired" into the house rule.

What this module holds (the door calls it; the gates that raise live in `definition_conversation`, where the guard
registry reads them):

  * `SPEC_WINS_RULE`: a recipe is a starting point, adapted to every explicit constraint; an explicit list is built
    exactly, a house extra is OFFERED in the reply, never built in;
  * `stop_side`: the side a member's words fix for a stop ("for longs", "never moves down"; the short mirror), None when
    they ask for the flip or say neither. Read only from words ABOUT a side or a direction, never a bare "long";
  * `flip_reason`: how a built stop leaves that side (it ratchets the other way, or sits on the other side of price);
  * `constrained_names`: a named library entry whose checked formula flips is taken away from a one-sided ask, and the
    model is handed it as a starting point instead (`CONSTRAINED_NAME_RULE`);
  * `variant_names` (review of #3817): a named library entry whose words change ONE component of it (an average kind, a
    source, a scale) is kept, and the build is held to the member's variant of it (`variant_entry`, `VARIANT_RULE`);
  * `listed_rules` / `house_version_asked` / `held_numbers` / `house_extras`: an explicit list of rules beside a
    published house term, and the house RATIO conditions a build adds to it that the member's list never asks for.
    The door never cuts them: it asks for them to be dropped, and on the last attempt discloses them.
"""
from __future__ import annotations

import re
from typing import Any, Dict, List, Mapping, Optional, Tuple

#: the gates (raised in `definition_conversation`, sentences in its `GUARD_REFUSALS`)
STOP_SIDE_GATE = "envelope:stop-flips-side"
HOUSE_EXTRA_GATE = "envelope:house-rule-added"

SPEC_WINS_RULE = (
    "THE MEMBER'S EXPLICIT SPEC WINS OVER ANY HOUSE RECIPE: a checked formula, a house definition, a published rule or "
    "a worked example is a STARTING POINT. Adapt it to EVERY constraint the member states: the side (long only, short "
    "only), the direction (never moves down, never moves up), what happens after a close through it (restarts on its "
    "own side, or flips) and an exact list of rules. When the member LISTS the rules or conditions, build exactly "
    "those, no more: never add a rule, filter or condition they did not list; OFFER a house extra in `reply` instead "
    "(\"UCT's version also uses X; say if you want it added\"). The recipe is built as it stands only when the member "
    "asks for UCT's (or the full, standard) version, or states no constraint of their own. ")

#: The trailing-stop clause of the instructions: the stop that lives between "never resets" and "flips".
ONE_SIDED_STOP_RULE = (
    "A stop for ONE SIDE (\"for longs\", \"long only\", \"never moves down\"; the short mirror) that RESTARTS after a "
    "close through it restarts on ITS OWN side (for a long: D again, under price) and NEVER flips to the other side of "
    "price: accum(D, close < self ? D : max(self, D), 300) with D = close - M * atr(high, low, close, L). ")

# ── the side a member's words fix for a stop ──────────────────────────────────────────────────────────────────────────

#: words that ask for the flip (both sides) WITHOUT naming the other side: the house stop is what they asked for. ("longs
#: and shorts", "reverses to short", "turns into a short stop" name the other side outside a denial, so the one rule in
#: `stop_side` already gives None for them: a second copy here could never be proved, review of #3814's mutants)
_FLIP_ASK = re.compile(
    r"\b(?:flips?|flipping|flipped|revers(?:es?|ing)\s+(?:sides?|direction)|"
    r"switch(?:es)?\s+sides?|both\s+(?:sides|directions|ways))\b", re.I)
#: (review of #3800, item 1) "reverses on / when / after a close below" names WHEN the stop restarts, never WHERE: a flip
#: ask unless the member says where it restarts, on its own side (`_OWN_SIDE_RESTART`)
_WEAK_FLIP_ASK = re.compile(r"\brevers(?:es?|ing)\s+(?:on|after|when|once|if)\b", re.I)
#: the member says the stop restarts on the side's own side of price: "restart below price", "starts again under the
#: close" for a long; the mirror for a short
_RESTART = r"\b(?:re-?starts?|re-?starting|resets?|resetting|re-?seeds?|starts?\s+(?:again|over)|begins?\s+again)\s+(?:\w+\s+){0,2}?"
_OWN_SIDE_RESTART = {
    "long": re.compile(_RESTART + r"(?:below|under(?:neath)?)\s+(?:the\s+)?(?:price|close|bars?|candles?)\b", re.I),
    "short": re.compile(_RESTART + r"(?:above|over)\s+(?:the\s+)?(?:price|close|bars?|candles?)\b", re.I)}
#: a flip the words DENY ("never flips", "does not flip", "without flipping", "never switches to short") is no flip ask
_FLIP_DENIED = re.compile(
    r"\b(?:never|not|no|without|don['’]?t|doesn['’]?t|does\s+not|do\s+not|won['’]?t|shouldn['’]?t|"
    r"must\s+not|instead\s+of)\s+"
    r"(?:\w+\s+){0,2}?(?:flips?|flipping|flipped|revers\w*|switch\w*)\b"
    r"(?:\s+sides?|\s+(?:to|into)\s+(?:an?\s+)?(?:longs?|shorts?)\b)?", re.I)
#: ⭐⭐ (coordinator's ruling on #3814) ONE RULE, NO SELF-STATEMENT READING. Every reading of words about the member
#: ("(I trade longs and shorts)", "the short side I handle myself") was beaten in the next round, both ways, and this is
#: a HARD gate: a false side dead-ends the build the member asked for. So a side is fixed only when the OTHER side's
#: word ("short", "shorts", "short side", "short positions", ...; the long mirror) appears NOWHERE in the message except
#: inside a denial ("never short", "no shorts", "I don't trade shorts"). Named anywhere else, it is None: the house
#: flip, as before any self-statement reading (fail-open is the safe direction).
#: (follow-up of #3814, F2) a curly apostrophe is an apostrophe: "I don’t short"
_DENIER = r"\b(?:never|no|not|don['’]?t|doesn['’]?t|won['’]?t|without)\s+"
#: (follow-up of #3814, F1) the only words that may sit between a denier and the side: trading verbs and quantifiers
#: ("I never trade shorts", "never go short", "won't turn short", "never take any shorts"). Any other word makes the
#: negation one of something else ("no different on shorts", "never mind shorts", "should not differ on shorts"); so do
#: want / need / do ("I don't want shorts treated differently", "I don't do shorts any differently": re-review of #3833)
_DENIAL_GAP = (r"(?:(?:trad(?:e|es|ed|ing)|tak(?:e|es|en|ing)|go|goes|going|play(?:s|ing)?|"
               r"turns?|turning|any|ever|really|to|a|an)\s+){0,2}?")
_OTHER = {"long": r"shorts?", "short": r"longs?"}
#: (re-review of #3833) the denied side ENDS its phrase: a word it modifies after it ("without any shorts logic
#: changes") makes the denial one of that thing, not of the side
_DENIAL_END = (r"(?=\s*(?:$|[.,;:!?)]|(?:and|or|but|either|ever|too|also|at|here|with|in|on|for|then|so|because|"
               r"anyway|myself|please|positions?|trades?|side|setups?|entries)\b))")
_DENIED_OTHER = {side: re.compile(_DENIER + _DENIAL_GAP + r"\b" + word + r"\b" + _DENIAL_END, re.I)
                 for side, word in _OTHER.items()}
_OTHER_NAMED = {side: re.compile(r"\b" + word + r"\b", re.I) for side, word in _OTHER.items()}
_SIDE_WORDS = {
    "long": re.compile(
        # (review of #3794, M1) a SIDE is "longs", "long only", the long side or long positions: never a bare
        # "long" ("for the long haul", "for long periods", "long swings")
        r"\bfor\s+(?:my\s+|the\s+)?longs\b|\blongs?[\s-]+(?:side[\s-]+)?only\b|"
        # (review of #3800, item 1) "for my long", ending its clause ("for my long-term ...", "for my long haul" are
        # not). A short named anywhere else in the message is `_OTHER_NAMED`'s, in `stop_side`
        r"\bfor\s+my\s+long(?=\s*(?:[.,;:!?)]|$))|"
        r"\bonly\s+(?:for\s+)?longs\b|\blong[\s-]+side\b|"
        r"\blong\s+(?:positions?|trades?|entr(?:y|ies)|setups?)\b|"
        r"\bnever\s+(?:moves?|goes?|steps?|drops?|ratchets?|ticks?|comes?)\s+(?:back\s+)?down\b|"
        r"\bnever\s+(?:falls?|drops?|lowers?|decreases?|declines?)\b|"
        r"\bonly\s+(?:ever\s+)?(?:rises?|moves?\s+up|goes?\s+up|ratchets?\s+up|steps?\s+up|ticks?\s+up)\b|"
        r"\bratchets?\s+(?:only\s+)?up(?:wards?)?\b", re.I),
    "short": re.compile(
        r"\bfor\s+(?:my\s+|the\s+)?shorts\b|\bshorts?[\s-]+(?:side[\s-]+)?only\b|"
        r"\bfor\s+my\s+short(?=\s*(?:[.,;:!?)]|$))|"
        r"\bonly\s+(?:for\s+)?shorts\b|\bshort[\s-]+side\b|"
        r"\bshort\s+(?:positions?|trades?|entr(?:y|ies)|setups?)\b|"
        r"\bnever\s+(?:moves?|goes?|steps?|ratchets?|ticks?|comes?)\s+(?:back\s+)?up\b|"
        r"\bnever\s+(?:rises?|increases?|climbs?)\b|"
        r"\bonly\s+(?:ever\s+)?(?:falls?|moves?\s+down|goes?\s+down|ratchets?\s+down|steps?\s+down|ticks?\s+down)\b|"
        r"\bratchets?\s+(?:only\s+)?down(?:wards?)?\b", re.I),
}


def stop_side(message: Any) -> Optional[str]:
    """``"long"`` or ``"short"`` when the member's words fix ONE side for a stop ("a trailing stop for longs", "it never
    moves down"; the mirror) and never name the other side outside a denial ("for my long, never short"), else None:
    when they ask for the flip ("flips", "long and short", "both sides"), name both sides, name the other side's word
    anywhere ("the short side I handle myself", "short positions too"), or name neither. Pure; never raises."""
    if not isinstance(message, str) or not message.strip():
        return None
    text = _side_text(message)
    if _FLIP_ASK.search(text):
        return None
    sides = [side for side, rx in _SIDE_WORDS.items() if rx.search(text)]
    if len(sides) != 1:
        return None
    if _OTHER_NAMED[sides[0]].search(_DENIED_OTHER[sides[0]].sub(" ", text)):
        return None                                # the other side is named, undenied: no side is fixed
    if _WEAK_FLIP_ASK.search(text) and not _OWN_SIDE_RESTART[sides[0]].search(text):
        return None                                # it reverses, and nothing says it restarts on its own side
    return sides[0]


def _side_text(message: Any) -> str:
    """The member's words a side is read from: a flip they deny taken out."""
    return _FLIP_DENIED.sub(" ", str(message or ""))


def side_words(message: Any, side: str) -> str:
    """The member's own words that fixed the side, as said (for the repair and the note)."""
    rx = _SIDE_WORDS.get(side)
    found = [m.group(0) for m in rx.finditer(_side_text(message))] if rx else []
    return ", ".join(dict.fromkeys(f'"{w.strip()}"' for w in found)) or f'"{side} only"'


# ── how a built stop leaves that side ────────────────────────────────────────────────────────────────────────────────

_PRICE = frozenset({"close", "open", "high", "low", "hl2", "hlc3", "ohlc4", "hlcc4"})
_PRICE_CALLS = frozenset({"highest", "lowest", "sma", "ema", "wma", "rma", "hma", "vwma"})


def _dc():
    from api.services import definition_conversation as dc        # noqa: PLC0415 -- the door imports this module
    return dc


def _values(node: Any):
    """Every node of a tree that is part of a VALUE: the condition of each ``?:`` is skipped (``close > self + x`` is a
    test, not where the stop is put)."""
    stack = [node]
    while stack:
        n = stack.pop()
        if not isinstance(n, Mapping):
            continue
        yield n
        args = n.get("args") if isinstance(n.get("args"), list) else []
        stack.extend(args[1:] if n.get("type") == "op" and n.get("name") == "?:" else args)


def _is_price(node: Any) -> bool:
    if not isinstance(node, Mapping):
        return False
    if node.get("type") == "series":
        return node.get("name") in _PRICE
    return node.get("type") == "call" and node.get("name") in _PRICE_CALLS


def _is_distance(node: Any) -> bool:
    """A measured amount (an ATR, a deviation, a true range), never a price."""
    if not isinstance(node, Mapping) or node.get("type") != "call":
        return False
    name = str(node.get("name") or "").lower()
    return "atr" in name or "stdev" in name or name in ("tr", "truerange", "dev")


def _placed(node: Any) -> Optional[str]:
    """``"above"`` when a value is a price PLUS a distance, ``"below"`` when it is a price MINUS one, else None."""
    terms = _dc()._linear_terms(node)
    if not terms or len(terms) < 2:
        return None
    price = [w for w, t in terms if _is_price(t)]
    dist = [w for w, t in terms if _is_distance(t)]
    if not price or not dist or not all(w > 0 for w in price):
        return None
    if all(w > 0 for w in dist):
        return "above"
    if all(w < 0 for w in dist):
        return "below"
    return None


def flip_reason(tree: Any, side: str) -> Optional[str]:
    """Why a stop built in ``tree`` is not a ``side``-only stop, in words, or None. A stop is a running value
    (``accum``) that ratchets on a distance from price; it leaves a long's side when it ratchets DOWN
    (``min(self, x)``) or is put ABOVE price (a price plus a distance), and the mirror for a short. UCT's ATR
    Trailing Stop does both after a close through it: that is its flip."""
    dc = _dc()
    wrong_fn, wrong_place = ("min", "above") if side == "long" else ("max", "below")
    for init, body in _running_values(tree):
        if not dc._ratchets_on_a_distance(body):
            continue
        for n in list(_values(init)) + list(_values(body)):
            args = n.get("args") or []
            if (n.get("type") == "call" and n.get("name") == wrong_fn and len(args) == 2
                    and any(dc._is_self(a) for a in args)):
                return (f"it ratchets {'DOWN' if side == 'long' else 'UP'} ({wrong_fn}(self, ...)), the other side's "
                        "stop")
            if n.get("type") == "op" and n.get("name") in ("+", "-") and _placed(n) == wrong_place:
                from api.services.definition_concierge import formula_for
                return (f"it puts the stop {wrong_place.upper()} price, {formula_for(n)}, on the other side of "
                        "price")
    return None


#: the names an update of a several-value running value (`accum2`..`accum4`) reads the values by (`running_values`)
_STATES = {"accum2": 2, "accum3": 3, "accum4": 4}


def _as_self(node: Any, names: frozenset) -> Any:
    """``node`` with each read of a state in ``names`` written as ``self``."""
    if not isinstance(node, Mapping):
        return node
    if node.get("type") == "series" and node.get("name") in names:
        return {**node, "name": "self"}
    args = node.get("args")
    return {**node, "args": [_as_self(a, names) for a in args]} if isinstance(args, list) else node


def _running_values(tree: Any) -> List[Tuple[Any, Any]]:
    """``(seed, update)`` of every running value of ``tree``, its earlier values read as ``self``: each ``accum``, and
    (review of #3800, item 1) each value of an ``accum2``..``accum4`` (a flip stop written as a direction state and a
    stop: ``accum2(2, w, 1, D, dir', dir > 0 ? max(state2, D) : min(state2, U))``)."""
    out: List[Tuple[Any, Any]] = []
    for node in _nodes(tree):
        args = node.get("args") if isinstance(node.get("args"), list) else []
        if node.get("type") != "call":
            continue
        if node.get("name") == "accum" and len(args) == 3:
            out.append((args[0], args[1]))
        k = _STATES.get(str(node.get("name")))
        if k and len(args) == 2 + 2 * k:
            names = frozenset(f"state{i}" for i in range(1, k + 1))
            out.extend((_as_self(args[2 + i], names), _as_self(args[2 + k + i], names)) for i in range(k))
    return out


#: (review of #3800, item 1) the built-ins that ARE a flip stop: each moves to the other side of price after a close
#: through it
FLIP_CALLS = frozenset({"supertrend", "sar", "psar"})
_DIRECTION_CALLS = frozenset({"supertrendDirection", "sarDirection"})
#: the member's words naming one: their named indicator is what they asked for
_FLIP_CALL_NAMED = re.compile(r"\bsuper[\s-]*trend\b|\bparabolic\b|\bp?sar\b", re.I)


def flip_call_reason(tree: Any, message: Any = None) -> Optional[str]:
    """Why ``tree`` puts a flip built-in (`FLIP_CALLS`) where a one-sided stop should be, or None: a supertrend or SAR
    that IS the drawn level (`_plotted_paths`: never one only compared with), not shown only on one side of a choice
    that reads its direction or itself (``supertrendDirection(3, 10) < 0 ? supertrend(3, 10) : na`` is the member's
    one-sided view). A member who names the built-in gets it."""
    if _FLIP_CALL_NAMED.search(str(message or "")):
        return None
    # (follow-up review of #3800) judged per DRAWN PATH: a choice that reads the flip gates only the values under it,
    # never a supertrend drawn beside it ("any gated choice anywhere" let `(dir < 0 ? 1 : 0) + supertrend(...)` through)
    for n, gated in _plotted_paths(tree):
        if not gated and n.get("type") == "call" and n.get("name") in FLIP_CALLS:
            return f"it is a {n['name']}(...) line, which moves to the other side of price after a close through it"
    return None


def _reads_a_flip(node: Any) -> bool:
    return any(m.get("type") == "call" and m.get("name") in FLIP_CALLS | _DIRECTION_CALLS for m in _nodes(node))


def _plotted_paths(node: Any):
    """Every node of a tree that IS the drawn level (through arithmetic, ``nz`` / ``max`` / ``min`` and the values a
    ``?:`` picks; a comparison or any other call ends the walk), each with whether a ``?:`` above it on its drawn path
    reads a flip built-in or its direction (the member's one-sided view of it)."""
    stack = [(node, False)]
    while stack:
        n, gated = stack.pop()
        if not isinstance(n, Mapping):
            continue
        yield n, gated
        args = n.get("args") if isinstance(n.get("args"), list) else []
        if n.get("type") == "op" and n.get("name") == "?:":
            under = gated or bool(args and _reads_a_flip(args[0]))
            stack.extend((a, under) for a in args[1:])
        elif (n.get("type") == "op" and n.get("name") in _LEVEL_OPS) or (
                n.get("type") == "call" and n.get("name") in _LEVEL_CALLS):
            stack.extend((a, gated) for a in args)


#: the ops and calls a drawn line passes through and stays a price level (never a comparison: its yes / no is no line)
_LEVEL_OPS = frozenset({"+", "-", "*", "/", "u-"})
_LEVEL_CALLS = frozenset({"nz", "max", "min"})


def flips_in_entry(entry: Mapping[str, Any]) -> bool:
    """Does a library entry's checked formula flip sides (a long's ratchet AND a short's in one stop)?"""
    for o in entry.get("outputs") or []:
        tree = o.get("tree") if isinstance(o, Mapping) else None
        if tree is not None and flip_reason(tree, "long") and flip_reason(tree, "short"):
            return True
    return False


def one_sided_stop_repair(where: str, side: str, message: Any, why: str) -> str:
    """The repair for a stop that leaves the side the member fixed: their words, and the one-sided stop."""
    if side == "long":
        dist, keep, test, other = "close - M * atr(high, low, close, L)", "max", "close < self", "above"
    else:
        dist, keep, test, other = "close + M * atr(high, low, close, L)", "min", "close > self", "below"
    return (f"{where}: the member asked for a stop for {side.upper()}S ONLY ({side_words(message, side)}), and {why}. "
            f"Build their stop, never UCT's flip stop in its place: it ratchets with {keep}(self, D) only and is never "
            f"put {other} price. If they asked it to restart after a close through it, it restarts on its OWN side: "
            f"accum(D, {test} ? D : {keep}(self, D), 300); otherwise accum(D, {keep}(self, D), 300); D = {dist} with "
            f"their multiple M and length L. Say in `reply` that it is a {side}-only stop and what it does after a "
            "close through it.")


# ── a named library entry that the member's constraint contradicts ───────────────────────────────────────────────────

CONSTRAINED_NAME_RULE = (
    "the member named this indicator AND gave a constraint (`constraint`) that UCT's checked formula for it (`not`) "
    "breaks: that formula flips to the other side of price. Build THE MEMBER'S version: start from `start_from` and "
    "adapt it to the constraint (a long-only stop ratchets with max(self, D) only and restarts UNDER price after a "
    "close below it, never min(self, ...) and never a price plus a distance; the short mirror). Label it for what it "
    "is (for example 'Long-only ATR stop'), and say in `reply` how it differs from UCT's checked formula.")


def constrained_names(understanding: Mapping[str, Any], words: Any) -> Tuple[Mapping[str, Any], List[Dict[str, Any]]]:
    """``(understanding, [{wrote, entry, name, constraint, start_from}])``: each named library match whose checked
    formula flips sides, taken away when the member's words fix one side (`stop_side`). The member asked for a variant
    of the checked formula; "copy it exactly" (`NAMED_RULE`) would build the very thing they ruled out. A request with
    no such constraint (or one that asks for the flip) keeps the match. Pure; never raises."""
    try:
        side = stop_side(words)
        if side is None:
            return understanding, []
        from api.services import named_indicators
        dropped: List[Dict[str, Any]] = []
        kept = []
        for t in understanding.get("terms") or []:
            e = (named_indicators.entry(t.get("name"))
                 if isinstance(t, Mapping) and t.get("section") == named_indicators.SECTION else None)
            if e is not None and named_indicators.passes(e) and flips_in_entry(e):
                at = named_indicators.defaults(e)
                dropped.append({"wrote": t.get("matched_as") or e["name"], "entry": e["id"], "name": e["name"],
                                "constraint": side_words(words, side),
                                "start_from": "; ".join(f"{o['key']} = {named_indicators.formula_at(o['formula'], at)}"
                                                        for o in e["outputs"])})
                continue
            kept.append(t)
        return ({**understanding, "terms": kept}, dropped) if dropped else (understanding, [])
    except Exception:                              # noqa: BLE001 -- the planner's reading stands
        return understanding, []


def constrained_notes(dropped: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """What the model is handed for each taken-away name (`uct_language_notes.constrained_names`)."""
    return [{"wrote": d["wrote"], "not": d["name"], "constraint": d["constraint"], "start_from": d["start_from"],
             "rule": CONSTRAINED_NAME_RULE} for d in dropped]


# ── a named library entry with ONE component the member's words change (their variant) ──────────────────────────────
#
# ⭐⭐ (review of #3817, B1) THE MEMBER MAY ASK FOR A VARIANT BY NAME. "Williams Alligator using EMA instead of SMMA",
# "Ehlers super smoother of hl2", "market facilitation index times 100000": each names a checked entry AND changes one
# component of it. "Copy it exactly" (`NAMED_RULE`) refused every one of them, where the same words built before the name
# was checked. Like `constrained_names`, the member's words win over the checked formula; unlike it, the match is NOT
# taken away: the door works out the variant itself (the checked trees with exactly that component changed) and holds the
# build to THAT, so a build that differs anywhere the member did not ask is still refused. Three components, each read
# only from words that name it explicitly:
#   * the average kind: "using / with EMA | SMA | WMA | RMA | HMA (SMMA, Wilder's)", "instead of <kind>";
#   * the source: "of / on hl2 | hlc3 | ohlc4 | close | open | high | low | typical price | median price";
#   * a scale of each value line: "times N", "x N", "scaled by N", "multiplied by N".
# Only when the turn names ONE library entry (two names leave the words' owner unknown), and only when the change applies
# to that entry's formula (a source on a formula that reads several prices, a kind on one with no average, is no variant).
# The variant is named for what it is ("Williams Alligator (EMA variant)") and said as the member's own, never as UCT's
# checked formula.

#: the average kinds a variant may swap between (same arguments: a series and a whole length)
AVERAGE_KINDS = ("sma", "ema", "wma", "rma", "hma")
_KIND_WORDS = {"sma": "sma", "simple": "sma", "ema": "ema", "exponential": "ema", "wma": "wma", "weighted": "wma",
               "rma": "rma", "smma": "rma", "wilder": "rma", "wilders": "rma", "wilder's": "rma", "hma": "hma",
               "hull": "hma"}
#: (re-review of #3817, V3) an abbreviation is a kind on its own (EMAs, SMAs too); a word ("simple", "weighted") is a kind
#: only before "average(s)", "moving average(s)", "MA" or "smoothing": "simple settings", "weighted colors" are no kind
_ABBR = r"(sma|ema|wma|rma|smma|hma)s?"
_WORDY = r"(simple|exponential|weighted|hull|wilder(?:'?s)?)\s+(?:moving\s+averages?|averages?|mas?|smoothing)"
_KIND_USED = re.compile(r"\b(?:using|with|uses|use)\s+(?:an?\s+|the\s+)?(?:" + _ABBR + "|" + _WORDY + r")\b"
                        r"(?:\s+(?:moving\s+averages?|averages?|mas?|smoothing)\b)?(?:\s+(\d{1,4})(?![\w.]))?"
                        # an average the member ADDS (a signal line, a cross, one on the chart as well) is no variant (V4)
                        r"(?!\s*(?:[\w-]+\s+){0,2}?(?:signals?|lines?|cross\w*|overlay|filter|trigger|"
                        r"on\s+(?:the\s+|this\s+)?chart|as\s+well|too|plus|also|beside)\b)", re.I)
_KIND_INSTEAD = re.compile(r"\b(?:instead\s+of|rather\s+than)\s+(?:an?\s+|the\s+)?(?:" + _ABBR + "|" +
                           r"(simple|exponential|weighted|hull|wilder(?:'?s)?))\b", re.I)
_SOURCES = {"hl2": "hl2", "median price": "hl2", "midpoint": "hl2", "hlc3": "hlc3", "typical price": "hlc3",
            "ohlc4": "ohlc4", "close": "close", "open": "open", "high": "high", "low": "low"}
#: (re-review of #3817, V2) a composite price names a source wherever it is written ...
_SOURCE_ANY = re.compile(r"\b(hl2|hlc3|ohlc4|typical\s+price|median\s+price|midpoint)\b", re.I)
#: ... and close / open / high / low only right after the name ("of", "applied to") or after "applied to" / "source",
#: never before a timeframe, a chart, a bar or a time word ("the high timeframe", "from the open")
_PRICE_WORD = r"(close|open|high|low)s?\b(?!\s*(?:time\s*frames?|tf|charts?|bars?|candles?|sessions?|minutes?|hours?|days?)\b)"
_SOURCE_LEAD = r"(?:\bapplied\s+to\s+(?:the\s+)?|\bsource\s*(?:=|:|is|of)?\s*(?:the\s+)?)"
#: (re-review of #3817, V1) a scale is "times / multiplied by / scaled by N" right after the name or its line
_SCALE_TAIL = r"\s+(?:times|multiplied\s+by|scaled\s+by)\s*(\d+(?:\.\d+)?)(?![\w.])"
_LINE_WORDS = r"\b(?:the\s+)?(?:line|lines|value|values|result|it)"


def _said(wrote: Any) -> Optional[str]:
    """The member's spelling of the name, as a pattern (any spacing), or None."""
    text = str(wrote or "").strip()
    return re.escape(text).replace(r"\ ", r"\s+") if text else None


VARIANT_RULE = (
    "the member named this indicator AND changed one part of it (`variant`): build THEIR variant. Copy each output's "
    "`tree` exactly: it is UCT's checked formula with only that part changed. The only numbers that may differ are the "
    "ones in `numbers`. Name the indicator `named_indicator`, and say in `reply` which part differs from UCT's checked "
    "formula. If the member's words did not in fact ask to change it, build `checked_outputs` instead and name it "
    "`checked_named_indicator`: both are accepted. Change nothing else.")


def _s(name: str) -> Dict[str, Any]:
    return {"type": "series", "name": name}


def _n(v: float) -> Dict[str, Any]:
    return {"type": "num", "value": v}


def _o(name: str, *args: Any) -> Dict[str, Any]:
    return {"type": "op", "name": name, "args": list(args)}


#: each source the words can name, as the tree the formulas write it with
SOURCE_TREES: Mapping[str, Dict[str, Any]] = {
    "close": _s("close"), "open": _s("open"), "high": _s("high"), "low": _s("low"),
    "hl2": _o("/", _o("+", _s("high"), _s("low")), _n(2)),
    "hlc3": _o("/", _o("+", _o("+", _s("high"), _s("low")), _s("close")), _n(3)),
    "ohlc4": _o("/", _o("+", _o("+", _o("+", _s("open"), _s("high")), _s("low")), _s("close")), _n(4)),
}
_PRICES = frozenset(("open", "high", "low", "close"))


def _walk(node: Any):
    if isinstance(node, dict):
        yield node
        for a in node.get("args") or []:
            yield from _walk(a)


def _replace(node: Any, find: Any, put: Any) -> Any:
    if node == find:
        return put
    if isinstance(node, dict) and node.get("args"):
        return {**node, "args": [_replace(a, find, put) for a in node["args"]]}
    return node


def _prices_outside(node: Any, source: Any) -> bool:
    """Does `node` read a price series anywhere but inside `source`?"""
    if node == source:
        return False
    if isinstance(node, dict):
        if node.get("type") == "series" and node.get("name") in _PRICES:
            return True
        return any(_prices_outside(a, source) for a in node.get("args") or [])
    return False


def entry_source(e: Mapping[str, Any]) -> Optional[str]:
    """The ONE source every output of an entry reads its prices through (`SOURCE_TREES`), or None (a formula that reads
    several prices, as a range or a true range does, has no one source to swap)."""
    trees = [o["tree"] for o in e.get("outputs") or []]
    for name in ("hl2", "hlc3", "ohlc4", "close", "open", "high", "low"):
        src = SOURCE_TREES[name]
        if any(any(n == src for n in _walk(t)) for t in trees) and not any(_prices_outside(t, src) for t in trees):
            return name
    return None


def _kinds_in(e: Mapping[str, Any]) -> List[str]:
    return sorted({n["name"] for o in e.get("outputs") or [] for n in _walk(o["tree"])
                   if n.get("type") == "call" and n.get("name") in AVERAGE_KINDS})


def _average_calls(e: Mapping[str, Any]) -> List[Tuple[str, Optional[str], Any]]:
    """(kind, the setting at its length or None, the length's number) for every average call of the entry."""
    defaults = {p["key"]: p["default"] for p in e["params"]}
    out = []
    for o in e.get("outputs") or []:
        sites = {tuple(p): k for k, paths in (o.get("sites") or {}).items() for p in paths}

        def walk(node: Any, path: Tuple[int, ...]) -> None:
            if not isinstance(node, dict):
                return
            args = node.get("args") or []
            if node.get("type") == "call" and node.get("name") in AVERAGE_KINDS and len(args) > 1:
                key = sites.get(path + (1,))
                out.append((node["name"], key, defaults.get(key) if key else (args[1] or {}).get("value")))
            for i, a in enumerate(args):
                walk(a, path + (i,))
        walk(o["tree"], ())
    return out


def trend_settings(e: Mapping[str, Any]) -> Optional[List[str]]:
    """(re-review of #3817, V5) The settings whose averages a kind word with no length changes: every one when the
    entry's averages are all one role (a single length setting), else the ones it names as its trend
    (``trend_averages``: Elder's 13-bar EMA, never its MACD's); None when it names none."""
    keys = {k for _kind, k, _n in _average_calls(e)}
    if len(keys) <= 1:
        return sorted(k for k in keys if k)
    named = e.get("trend_averages")
    return list(named) if isinstance(named, list) and named else None


def variant_of(words: Any, e: Mapping[str, Any], wrote: Any = None) -> Optional[Dict[str, Any]]:
    """The component(s) the member's words change in entry `e` (written ``wrote``): ``{kind?: {from, to, length? |
    settings?}, source?: {from, to}, scale?: N}``, or None when the words change nothing in it (or name a change its
    formula cannot take). Read only from clear asks (V1-V5 of the re-review of #3817)."""
    text = str(words or "")
    name = _said(wrote)
    spec: Dict[str, Any] = {}
    calls = _average_calls(e)
    kinds = sorted({k for k, _key, _n in calls})
    used = _KIND_USED.search(text)
    if used and kinds:
        to = _KIND_WORDS[(used.group(1) or used.group(2)).lower()]
        length = int(used.group(3)) if used.group(3) else None
        instead = _KIND_INSTEAD.search(text)
        frm = _KIND_WORDS[(instead.group(1) or instead.group(2)).lower()] if instead else None
        if length is not None:
            pick = [c for c in calls if c[2] == length and (frm is None or c[0] == frm)]
            extra = {"length": length}
        else:
            keys = trend_settings(e)
            pick = [c for c in calls if keys is not None and c[1] in keys and (frm is None or c[0] == frm)]
            extra = {"settings": keys} if keys and len({c[1] for c in calls}) > 1 else {}
        froms = sorted({c[0] for c in pick})
        if len(froms) == 1 and froms[0] != to:
            spec["kind"] = {"from": froms[0], "to": to, **extra}
    have = entry_source(e)
    said = _SOURCE_ANY.search(text)
    if not said:
        lead = (r"\b" + name + r"\s+(?:of|applied\s+to)\s+(?:the\s+)?|" if name else "") + _SOURCE_LEAD
        said = re.search(r"(?:" + lead + r")" + _PRICE_WORD, text, re.I)
    if said and have:
        to = _SOURCES[re.sub(r"\s+", " ", said.group(1).lower())]
        if to != have:
            spec["source"] = {"from": have, "to": to}
    scale = re.search(r"(?:\b" + name + "|" + _LINE_WORDS + ")" + _SCALE_TAIL, text, re.I) if name else \
        re.search(_LINE_WORDS + _SCALE_TAIL, text, re.I)
    multiplier = any(not p.get("integer") or "multipl" in str(p.get("label")).lower() for p in e["params"])
    if scale and not multiplier and any(o.get("type") == "value" for o in e.get("outputs") or []):
        n = float(scale.group(1))
        if n not in (0.0, 1.0) and n not in {float(p["default"]) for p in e["params"]}:
            spec["scale"] = int(n) if n.is_integer() else n
    # a component that changes no tree of the entry (a length no average of it has) is no variant
    for part in list(spec):
        trees = [o["tree"] for o in variant_entry(e, {part: spec[part]})["outputs"]]
        if trees == [o["tree"] for o in e["outputs"]]:
            del spec[part]
    return spec or None


def _renamed(node: Any, path: Tuple[int, ...], kind: Mapping[str, Any], sites: Mapping, defaults) -> Any:
    if not isinstance(node, dict):
        return node
    out = dict(node)
    if node.get("type") == "call" and node.get("name") == kind["from"] and len(node.get("args") or []) > 1:
        key = sites.get(path + (1,))
        n = defaults.get(key) if key else (node["args"][1] or {}).get("value")
        if ("length" not in kind or n == kind["length"]) and ("settings" not in kind or key in kind["settings"]):
            out["name"] = kind["to"]
    if node.get("args"):
        out["args"] = [_renamed(a, path + (i,), kind, sites, defaults) for i, a in enumerate(node["args"])]
    return out


def _render(node: Any, path: Tuple[int, ...], sites: Mapping[Tuple[int, ...], str]) -> str:
    """A formula text for `node` with `{param}` at each site (the library's own form of a formula)."""
    from api.services import named_indicators
    key = sites.get(path)
    t = node.get("type")
    if t == "num":
        return "{" + key + "}" if key else named_indicators.number_text(node.get("value"))
    if t == "series":
        return str(node.get("name"))
    args = node.get("args") or []
    inner = [_render(a, path + (i,), sites) for i, a in enumerate(args)]
    if t == "offset":
        v = "{" + key + "}" if key else named_indicators.number_text(node.get("value"))
        bare = args and isinstance(args[0], dict) and args[0].get("type") in ("series", "call")
        return f"{inner[0]}[{v}]" if bare else f"({inner[0]})[{v}]"
    if t == "call":
        return f"{node.get('name')}({', '.join(inner)})"
    if t == "op":
        wrap = [f"({s})" if isinstance(a, dict) and a.get("type") == "op" else s for a, s in zip(args, inner)]
        name = node.get("name")
        if name == "u-":
            return f"-{wrap[0]}"
        if name == "!":
            return f"!{wrap[0]}"
        if name == "?:":
            return f"{wrap[0]} ? {wrap[1]} : {wrap[2]}"
        return f" {name} ".join(wrap)
    raise ValueError(f"no formula text for a {t} node")


def variant_words(spec: Mapping[str, Any]) -> str:
    """The variant in a few words, for its name: "EMA", "hl2", "x 100000"."""
    parts = []
    if "kind" in spec:
        parts.append(spec["kind"]["to"].upper())
    if "source" in spec:
        parts.append(spec["source"]["to"])
    if "scale" in spec:
        parts.append(f"x {spec['scale']}")
    return ", ".join(parts)


def _an(letters: str) -> str:
    """'an' before a letter said with a vowel sound (an EMA, an SMA, an RMA, an HMA), else 'a' (a WMA)."""
    return "an" if letters[:1].upper() in "AEFHILMNORSX" else "a"


def variant_change(spec: Mapping[str, Any], e: Optional[Mapping[str, Any]] = None) -> str:
    """What differs from the checked formula, in the member's words."""
    labels = {p["key"]: str(p.get("label") or p["key"]).lower() for p in (e or {}).get("params") or []}
    out = []
    if "kind" in spec:
        k = spec["kind"]
        at = f" (the {k['length']}-bar one)" if k.get("length") else (
            f" ({', '.join(labels.get(x, x) for x in k['settings'])})" if k.get("settings") else "")
        to = k["to"].upper()
        out.append(f"its {k['from'].upper()} average{at} is {_an(to)} {to}")
    if "source" in spec:
        out.append(f"it reads {spec['source']['to']} in place of {spec['source']['from']}")
    if "scale" in spec:
        out.append(f"each value line is multiplied by {spec['scale']}")
    return "; ".join(out)


def variant_entry(e: Mapping[str, Any], spec: Mapping[str, Any]) -> Dict[str, Any]:
    """The member's variant of library entry `e`: a copy whose output trees (and sites, and formula texts) carry exactly
    the components `spec` changes, named for what it is, with ``variant`` saying what differs. Every other part is the
    checked formula's, so `named_indicators.held` holds a build to the variant and refuses any other change."""
    defaults = {p["key"]: p["default"] for p in e["params"]}
    outputs = []
    for o in e["outputs"]:
        tree = o["tree"]
        sites = {tuple(p): k for k, paths in (o.get("sites") or {}).items() for p in paths}
        if "kind" in spec:
            tree = _renamed(tree, (), spec["kind"], sites, defaults)
        if "source" in spec:
            tree = _replace(tree, SOURCE_TREES[spec["source"]["from"]], SOURCE_TREES[spec["source"]["to"]])
        if "scale" in spec and o.get("type") == "value":
            if spec.get("scale_left"):                 # (re-review 2 of #3817, R4) N * line, the same scale
                tree = _o("*", _n(spec["scale"]), tree)
                sites = {(1,) + p: k for p, k in sites.items()}
            else:
                tree = _o("*", tree, _n(spec["scale"]))
                sites = {(0,) + p: k for p, k in sites.items()}
        new_sites: Dict[str, List[List[int]]] = {}
        for p, k in sorted(sites.items()):
            new_sites.setdefault(k, []).append(list(p))
        try:
            formula = _render(tree, (), sites)
        except ValueError:
            formula = o["formula"]
        outputs.append({**o, "tree": tree, "sites": new_sites, "formula": formula})
    return {**e, "name": f"{e['name']} ({variant_words(spec)} variant)", "outputs": outputs,
            "variant": {"of": e["name"], "spec": dict(spec), "change": variant_change(spec, e)}}


def variant_names(understanding: Mapping[str, Any], words: Any) -> Tuple[Mapping[str, Any], List[Dict[str, Any]]]:
    """``(understanding, [{wrote, entry, spec}])``: the planner's reading with the ONE named library entry's term marked
    with the member's variant (`variant_of`), when the words change a component of it. Two or more library names, or
    words that change nothing in the entry: the reading stands. Pure; never raises."""
    try:
        from api.services import named_indicators
        terms = understanding.get("terms") or []
        named = [t for t in terms if isinstance(t, Mapping) and t.get("section") == named_indicators.SECTION]
        if len({t.get("name") for t in named}) != 1:
            return understanding, []
        e = named_indicators.entry(named[0].get("name"))
        if e is None or not named_indicators.passes(e):
            return understanding, []
        spec = variant_of(words, e, named[0].get("matched_as"))
        if spec is None:
            return understanding, []
        marked = [{**t, "variant": spec} if t in named else t for t in terms]
        return {**understanding, "terms": marked}, [{"wrote": named[0].get("matched_as") or e["name"], "entry": e["id"],
                                                     "spec": spec}]
    except Exception:                              # noqa: BLE001 -- the planner's reading stands
        return understanding, []


def variant_sentence(e: Mapping[str, Any], values: Mapping[str, Any]) -> str:
    """What the member is told about a build of their variant: it is THEIR version, with what differs; never UCT's."""
    v = e["variant"]
    numbers = ", ".join(f"{p['label'].lower()} {values[p['key']]:g}" for p in e["params"]
                        if isinstance(values.get(p["key"]), (int, float)))
    at = f" ({numbers})" if numbers else ""
    return (f"Built as your variant of {v['of']}{at}: {v['change']}. That makes it your own version, not UCT's checked "
            f"formula; every other part is the checked one.")


# ── an explicit list of rules beside a published house term ──────────────────────────────────────────────────────────
#
# ⭐⭐ (coordinator's decision on the re-review of #3794) NOTHING IS EVER CUT. A mend that removes conditions from a build
# cannot be made safe by matching words: a member writes "close near its high", "well off its lows", "the slow MA",
# "stacked moving averages", and any cut built on word matching removes a rule they DID write. So the gate never changes
# the build. Before the last attempt it asks the model to drop a house extra unless one of the member's rules asks for it;
# on the last attempt the build ships AS BUILT with a line that discloses the extra and offers to remove it.
#
# And only ONE class is ever flagged: the H40 class, a RATIO against the year's extreme (the close at least 1.3 times the
# year's low, within 0.75 of its high), read by meaning (any order, any comparison, any spelling of the ratio). A moving
# average condition is never flagged: the words members use for averages are too many to read.

_NUMBERED = re.compile(r"(?:^|[\s(;:,])\(?(\d{1,2})[).]\s+(?=[A-Za-z(\d])", re.M)
_LETTERED = re.compile(r"(?:^|[\s;:,])\(?([a-h])\)\s+(?=[A-Za-z(\d])", re.M)
_BULLET = re.compile(r"^\s*(?:[-*•])\s+\S", re.M)
_COUNT_WORDS = {"two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7, "eight": 8, "nine": 9, "ten": 10}
_COUNTED = re.compile(
    r"\b(two|three|four|five|six|seven|eight|nine|ten|[2-9]|1[0-2])\s+(?:\w+\s+)?(?:rules?|conditions?|criteria|checks?|"
    r"filters?|tests?|requirements?|parts?)\b(?:\s+only)?\s*(?:[:\-—]|(?=\s*\(?(?:1|a)[).]))", re.I)
#: the member asks for the WHOLE house rule, whatever term it is
_HOUSE_VERSION = re.compile(
    r"\b(?:the\s+)?(?:full|complete|whole|entire|standard|official)\s+(?:\w+\s+){0,3}?(?:template|rules?|version|"
    r"definition|criteria|checklist)\b|\ball\s+(?:of\s+)?(?:the\s+|its\s+)?(?:\w+\s+)?(?:rules|conditions|criteria)\b",
    re.I)
#: (re-review N3) the member's OWN version: never a house ask, whatever else the request says
_OWN_VERSION = re.compile(r"\bmy\s+own\s+(?:version|take|spin|variant|variation|flavou?r)\b", re.I)
#: (re-review N3) words right before "UCT's <term>" that turn it away ("not UCT's", "unlike UCT's", "instead of UCT's")
_TURNED_AWAY = re.compile(r"\b(?:not|unlike|instead\s+of|rather\s+than|other\s+than|than|versus|vs\.?)\s+(?:\w+\s+){0,2}$",
                          re.I)
#: the words, written right after the term, that ADD to the house rule ("the trend template plus ...")
_ADDS = (r"\s*,?\s+(?:plus|and\s+also|along\s+with|together\s+with|as\s+well\s+as|and\s+add|then\s+add|on\s+top|"
         r"(with)\s+(?!(?:(?:these|those|the\s+following|this|only|just|exactly|my\s+own|\w+\s+(?:rules?|conditions?|"
         r"criteria|checks?))\b|\(?\d|\(?[a-h]\))))")


#: (review of #3800, item 5) "a / my trend template with the 150 above the 200 ..." describes the member's OWN template:
#: "with" adds to the house rule only after "the" or "UCT's" ("the trend template with RSI above 60")
_OWN_ARTICLE = re.compile(r"\b(?:a|an|my|our)\s+$", re.I)


def _term_alternation(t: Optional[Mapping[str, Any]]) -> Optional[str]:
    phrases = [p for p in ((t or {}).get("phrases") or ()) if isinstance(p, str) and p.strip()]
    if not phrases:
        return None
    return "(?:" + "|".join(re.escape(p).replace(r"\ ", r"\s+") for p in sorted(phrases, key=len, reverse=True)) + ")"


def house_version_asked(message: Any, t: Optional[Mapping[str, Any]] = None) -> bool:
    """Does the member ask for the house rule itself: "the full trend template", "all of its rules", "UCT's trend
    template" (never "not UCT's ...", "unlike UCT's ..."), "use the trend template plus these two", or the term written AS
    one item of a list ("1) the trend template 2) RSI 14")? "My own version" is never a house ask."""
    text = str(message or "")
    if _OWN_VERSION.search(text):
        return False
    if _HOUSE_VERSION.search(text):
        return True
    term = _term_alternation(t)
    if term is None:
        return False
    for m in re.finditer(r"\buct['’]?s\s+(?:own\s+|house\s+|usual\s+)?" + term + r"\b", text, re.I):
        if not _TURNED_AWAY.search(text[max(0, m.start() - 40):m.start()]):
            return True
    return bool(
        any(not (m.group(1) and _OWN_ARTICLE.search(text[:m.start()]))
            for m in re.finditer(r"\b" + term + r"\b" + _ADDS, text, re.I))
        or re.search(r"(?:^|[\s(;:,])\(?(?:\d{1,2}|[a-h])[).]\s+(?:(?:the|a|an|my|our|uct['’]?s)\s+)?" + term + r"\b",
                     text, re.I | re.M)
        or re.search(r"^\s*[-*•]\s+(?:(?:the|a|an|my|our|uct['’]?s)\s+)?" + term + r"\b", text, re.I | re.M))


def listed_rules(message: Any) -> Optional[int]:
    """How many rules the member LISTS in this request, or None when they list none: numbered items ("1) ... 2) ..."),
    lettered ones, bullet lines, or a count with a colon ("these five rules: ..."). Read only from list marks, never
    from the rules' own words."""
    text = str(message or "")
    numbers = [int(n) for n in _NUMBERED.findall(text)]
    if 1 in numbers and 2 in numbers:
        run = 1
        while run + 1 in numbers:
            run += 1
        return run
    letters = _LETTERED.findall(text.lower())
    if "a" in letters and "b" in letters:
        return len(dict.fromkeys(letters))
    if len(_BULLET.findall(text)) >= 2:
        return len(_BULLET.findall(text))
    m = _COUNTED.search(text)
    if m:
        w = m.group(1).lower()
        return _COUNT_WORDS.get(w) or int(w)
    return None


def list_text(message: Any) -> str:
    """The member's list items, and nothing before them (re-review N2: ", and no new lows this month" said before the
    list is not one of its rules): from the first numbered or lettered mark, the bullet lines, or what follows a count
    with a colon. "" when the request lists nothing."""
    text = str(message or "")
    for rx, first in ((_NUMBERED, "1"), (_LETTERED, "a")):
        for m in rx.finditer(text):
            if m.group(1).lower() == first:
                return text[m.start():]
    bullets = [ln for ln in text.splitlines() if _BULLET.match(ln)]
    if len(bullets) >= 2:
        return "\n".join(bullets)
    m = _COUNTED.search(text)
    return text[m.end():] if m else ""


def own_list(message: Any, t: Optional[Mapping[str, Any]] = None) -> bool:
    """Is this request the member's own list of rules for the term (a list, and no house ask: `house_version_asked`)?"""
    return listed_rules(message) is not None and not house_version_asked(message, t)


_YEAR_WORDS = re.compile(r"\b(?:52[\s-]*weeks?|year(?:ly)?|annual|12[\s-]*months?|twelve[\s-]*months?)\b", re.I)
#: a number as the member wrote it: "150", "SMA50", "0.75" (never a digit inside another number)
_NUM = re.compile(r"(?<![\d.])(\d+(?:\.\d+)?)(?![\d.])")
_SPAN = re.compile(r"(?<![\d.])(\d{1,3})[\s-]*(weeks?|wk|months?|mo)\b", re.I)


def message_numbers(message: Any, tf: str = "D") -> List[float]:
    """Every number in the member's words, and on a daily chart each span in weeks or months also as sessions (a
    30-week average is the 150-day one; a month is 21 sessions)."""
    text = str(message or "")
    out = [float(n) for n in _NUM.findall(text)]
    if tf == "D":
        for n, unit in _SPAN.findall(text):
            out.append(float(n) * (5 if unit.lower().startswith("w") else 21))
    return out


def _year_constants(term_id: str, tf: str) -> set:
    from api.services import trader_terms
    if term_id == "trend_template":
        span = trader_terms._TREND_TEMPLATE_SPANS.get(tf) or {}
        return {float(span["year"][0]), float(span["year"][1])} if span else set()
    return set()


def mentioned(value: float, message: Any, tf: str = "D", t: Optional[Mapping[str, Any]] = None) -> bool:
    """Does the member's request write this rule number: a number the rule accepts for it (`trader_terms._rule_constants`
    for the term ``t``), one of its spellings (`trader_terms._said_as`: 1.3 times is also 30%), the same span in weeks
    or months, or, for the year's span, a year in words?"""
    from api.services import trader_terms
    rules = trader_terms._rule_constants(str((t or {}).get("id")), tf) if t else []
    years = _year_constants(str((t or {}).get("id")), tf) if t else set()
    numbers = message_numbers(message, tf)
    if any(round(n, 6) in trader_terms._said_as(value) for n in numbers):
        return True
    accepts = [accept for _said, kinds, accept in rules if "num" in kinds and accept(value)] or [lambda x: x == value]
    if any(accept(n) for n in numbers for accept in accepts):
        return True
    return bool(value in years and _YEAR_WORDS.search(str(message or "")))


def held_numbers(t: Mapping[str, Any], dropped: List[float], message: Any, tf: str = "D") -> List[float]:
    """The dropped rule numbers the published-rule gate still holds a change to. Beside the member's OWN list of rules
    (`own_list`) only the numbers their words write are theirs to keep; a rule of the house they did not list is not
    "dropped". A house ask ("UCT's trend template plus ...") keeps every one, as before."""
    if not own_list(message, t):
        return list(dropped)
    return [v for v in dropped if mentioned(v, message, tf, t)]


def conjuncts(tree: Any) -> List[Any]:
    """The parts of a tree joined by && at its root (one part when it is not a && chain). A yes/no written as a number
    (`chain ? 1 : 0`) is read through to its chain."""
    tree = _through_flag(tree)
    if isinstance(tree, Mapping) and tree.get("type") == "op" and tree.get("name") == "&&" and len(tree.get("args") or []) == 2:
        return conjuncts(tree["args"][0]) + conjuncts(tree["args"][1])
    return [tree]


def _is_flag(tree: Any) -> bool:
    args = tree.get("args") if isinstance(tree, Mapping) else None
    return (isinstance(tree, Mapping) and tree.get("type") == "op" and tree.get("name") == "?:" and isinstance(args, list)
            and len(args) == 3 and all(isinstance(a, Mapping) and a.get("type") == "num" for a in args[1:]))


def _through_flag(tree: Any) -> Any:
    return tree["args"][0] if _is_flag(tree) else tree


def _nodes(tree: Any):
    stack = [tree]
    while stack:
        n = stack.pop()
        if isinstance(n, Mapping):
            yield n
            stack.extend(n.get("args") if isinstance(n.get("args"), list) else [])


#: the member's words for each extreme
_EXTREME_WORDS = {"highest": re.compile(r"\b(?:highs?|highest|peaks?|tops?)\b", re.I),
                  "lowest": re.compile(r"\b(?:lows?|lowest|bottoms?|troughs?)\b", re.I)}


def ratio_rules(t: Mapping[str, Any], tf: str = "D") -> List[Tuple[str, float, Any, str]]:
    """The published rule's RATIO conditions, derived from its own tree: ``[(extreme, ratio, window accept, words)]``,
    one per condition that holds a ratio (a number that is not whole) against the highest or lowest of a window (the
    trend template's close >= 1.3 x the year's low, close >= 0.75 x the year's high). [] for a rule with none."""
    from api.services import trader_terms
    house = trader_terms.published_tree(t, tf)
    if house is None:
        return []
    windows = [accept for _said, kinds, accept in trader_terms._rule_constants(str(t.get("id")), tf) if "num" in kinds]
    out: List[Tuple[str, float, Any, str]] = []
    for part in conjuncts(house):
        nodes = list(_nodes(part))
        ext = [n for n in nodes if n.get("type") == "call" and n.get("name") in _EXTREME_WORDS]
        ratios = [float(n["value"]) for n in nodes if n.get("type") == "num" and isinstance(n.get("value"), (int, float))
                  and not float(n["value"]).is_integer()]
        if len(ext) != 1 or len(ratios) != 1:
            continue
        w = (ext[0].get("args") or [None, None])[1]
        wv = float(w["value"]) if isinstance(w, Mapping) and w.get("type") == "num" else None
        accept = next((a for a in windows if wv is not None and a(wv)), None)
        if accept is None:
            continue
        name, k = ext[0]["name"], ratios[0]
        pct = named_pct(k)
        words = (f"close at least {pct}% above its lowest low of the last {int(wv)} bars" if name == "lowest"
                 else f"close within {pct}% of its highest high of the last {int(wv)} bars")
        out.append((name, k, accept, words))
    return out


def named_pct(k: float) -> str:
    v = abs(k - 1) * 100 if k > 1 else (1 - k) * 100
    return f"{v:g}"


def _ratio_class(part: Any, rule: Tuple[str, float, Any, str]) -> bool:
    """Is this part the rule's ratio condition BY MEANING: a highest / lowest call over a window the rule accepts, and a
    number that spells the rule's ratio (`trader_terms._said_as`: 1.3, 0.3, 30, 130), in any operand order and any
    comparison (low * 1.3 <= close, close / low >= 1.3, low + 0.3 * low <= close)?"""
    from api.services import trader_terms
    name, k, accept, _words = rule
    nodes = list(_nodes(part))
    has_extreme = any(n.get("type") == "call" and n.get("name") == name and len(n.get("args") or []) == 2
                      and isinstance(n["args"][1], Mapping) and n["args"][1].get("type") == "num"
                      and accept(float(n["args"][1]["value"])) for n in nodes)
    said = trader_terms._said_as(k)
    has_ratio = any(n.get("type") == "num" and isinstance(n.get("value"), (int, float))
                    and round(float(n["value"]), 6) in said for n in nodes)
    return has_extreme and has_ratio


#: (review of #3800, item 5) an extreme named as a NEW one ("no new lows", "higher highs") is another rule (a new
#: extreme made), never the distance from it
_NEW_EXTREME = re.compile(r"\b(?:new|fresh|higher|lower)\s+(?:\d+[\s-]*\w+\s+|\w+[\s-]+(?:week|month|day|year)\s+)?$",
                          re.I)
#: (review of #3800, item 5) a threshold WITH ITS UNIT: "30%", "30 percent", "1.3x", "1.3 times" (a bare shared number,
#: "30-week", "ADX 25", is no threshold of this rule)
_THRESHOLD = re.compile(r"(?<![\d.])(\d+(?:\.\d+)?)\s*(?:%|percent\b|pct\b|x\b|times\b)", re.I)


def _ratio_asked(rule: Tuple[str, float, Any, str], message: Any) -> bool:
    """Do the member's LIST ITEMS (`list_text`) ask for this ratio condition, by the rule itself: they name its extreme
    (high, peak, top; low, bottom, trough), never as a new one ("no new lows"), or write its threshold with its unit in
    any spelling (30%, 1.3 times)? No span is needed, and a bare number they share with the rule ("30-week", "ADX 25")
    is none. In doubt, yes."""
    from api.services import trader_terms
    name, k, _accept, _words = rule
    items = list_text(message)
    if any(not _NEW_EXTREME.search(items[:m.start()]) for m in _EXTREME_WORDS[name].finditer(items)):
        return True
    said = trader_terms._said_as(k)
    return any(round(float(n), 6) in said for n in _THRESHOLD.findall(items))


def house_extras(t: Mapping[str, Any], trees: List[Any], message: Any, tf: str = "D") -> List[Tuple[Any, str]]:
    """The house RATIO conditions a change adds to the member's own list of rules, as ``[(part, words)]``: a part of a &&
    chain (of two or more) that is one of the published rule's ratio conditions by meaning (`_ratio_class`) and that the
    member's list items do not ask for (`_ratio_asked`). [] when the request is no list of the member's (`own_list`), the
    rule has no ratio condition, or every part of a chain would be one. A moving average is never an extra. The door
    never cuts what this returns: it asks for it to be dropped, and on the last attempt discloses it."""
    rules = ratio_rules(t, tf)
    if not rules or not own_list(message, t):
        return []
    out: List[Tuple[Any, str]] = []
    for tree in trees or ():
        parts = conjuncts(tree)
        if len(parts) < 2:
            continue
        extra = [(p, rule[3]) for p in parts for rule in rules
                 if _ratio_class(p, rule) and not _ratio_asked(rule, message)]
        if len({id(p) for p, _w in extra}) == len(parts):
            continue                               # every part an extra: a reading gone wrong, nothing is said
        out.extend(x for x in extra if x not in out)
    return out
