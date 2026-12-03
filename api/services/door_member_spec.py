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

#: words that ask for the flip (both sides): the house stop is what they asked for
_FLIP_ASK = re.compile(
    r"\b(?:flips?|flipping|flipped|revers(?:es?|ing)\s+(?:sides?|direction)|"
    r"switch(?:es)?\s+sides?|longs?\s*(?:/|and|or|&)\s*shorts?|shorts?\s*(?:/|and|or|&)\s*longs?|"
    r"both\s+(?:sides|directions|ways)|"
    # (follow-up review of #3800, item 2) the stop BECOMES the other side's: "reverses to short", "switches to a long",
    # "turns into a short stop"
    r"(?:revers\w*|switch\w*)\s+(?:to|into)\s+(?:an?\s+)?(?:longs?|shorts?)|"
    r"turns?\s+into\s+(?:an?\s+)?(?:longs?|shorts?))\b", re.I)
#: (review of #3800, item 1) "reverses on / when / after a close below" names WHEN the stop restarts, never WHERE: a flip
#: ask unless the member says where it restarts, on its own side (`_OWN_SIDE_RESTART`)
_WEAK_FLIP_ASK = re.compile(r"\brevers(?:es?|ing)\s+(?:on|after|when|once|if)\b", re.I)
#: the member says the stop restarts on the side's own side of price: "restart below price", "starts again under the
#: close" for a long; the mirror for a short
_RESTART = r"\b(?:re-?starts?|re-?starting|resets?|resetting|re-?seeds?|starts?\s+(?:again|over)|begins?\s+again)\s+(?:\w+\s+){0,2}?"
_OWN_SIDE_RESTART = {
    "long": re.compile(_RESTART + r"(?:below|under(?:neath)?)\s+(?:the\s+)?(?:price|close|bars?|candles?)\b", re.I),
    "short": re.compile(_RESTART + r"(?:above|over)\s+(?:the\s+)?(?:price|close|bars?|candles?)\b", re.I)}
#: (review of #3800, item 1) words about the MEMBER, never about the stop: "(I trade longs and shorts)", "the short side
#: I handle myself", "I manage the short side on my own". They name no side the stop is for and ask for no flip.
_SELF_DONE = r"(?:myself|on\s+my\s+own|by\s+hand|manually|separately)"
_SELF_VERB = r"(?:handle|manage|do|trade|run|cover|watch|take\s+care\s+of|deal\s+with)"
#: (follow-up review of #3800, item 2) up to two words between the member and the verb ("I usually trade", "I swing
#: trade"), never a want or a modal ("I want to trade longs and shorts with it", "that I can run both ways" are about
#: the stop)
_FILLER = (r"(?:(?!(?:want|wants|need|needs|like|would|to|can|could|will|should|might|may|must|it|this|that)\b)"
           r"[\w']+\s+){0,2}?")
_OWN_VERB = r"(?:handle|manage|cover|take\s+care\s+of|deal\s+with)"   # never "trade": the side traded is a side
_SIDE_SIDE = r"(?<!\bfor\s)(?<!\bfor\sthe\s)(?<!\bfor\smy\s)\b(?:the\s+|my\s+)?(?:long|short)[\s-]+side\b"
_ABOUT_THE_MEMBER = re.compile(
    r"\b(?:I|we)\s+" + _FILLER + r"(?:also\s+|both\s+)?(?:trade|take|play|swing|run|hold|do|go)\s+"
    r"(?:(?:both\s+)?(?:longs?\s*(?:/|and|or|&)\s*shorts?|shorts?\s*(?:/|and|or|&)\s*longs?)|"
    r"both\s+(?:sides|directions|ways))\b"
    r"|\b(?:the\s+|my\s+)?(?:longs?|shorts?)(?:[\s-]+side)?\s+I(?:\s+will|['’]ll|\s+can)?\s+" + _SELF_VERB
    + r"\s+(?:it\s+|them\s+)?" + _SELF_DONE + r"\b"
    r"|\bI(?:['’]ll|\s+will|\s+can)?\s+" + _SELF_VERB + r"\s+(?:the\s+|my\s+)?(?:longs?|shorts?)(?:[\s-]+side)?\s+"
    + _SELF_DONE + r"\b"
    # (item 2) "the short side" with the member's own verb, or handled / managed, needs no "myself": "the short side
    # I'll manage", "short side handled separately", "I handle the short side in another script". Never "for the short
    # side" (the side the stop is for)
    r"|" + _SIDE_SIDE + r"\s+(?:I|we)(?:\s+will|['’]ll|\s+can)?\s+" + _OWN_VERB + r"\b"
    r"|" + _SIDE_SIDE + r"\s+(?:is\s+|gets\s+|will\s+be\s+)?(?:handled|managed|covered|done)\b"
    r"|\b(?:I|we)(?:['’]ll|\s+will|\s+can)?\s+" + _OWN_VERB + r"\s+" + _SIDE_SIDE, re.I)
#: a flip the words DENY ("never flips", "does not flip", "without flipping") is no flip ask
_FLIP_DENIED = re.compile(
    r"\b(?:never|not|no|without|don'?t|doesn'?t|does\s+not|do\s+not|won'?t|shouldn'?t|must\s+not|instead\s+of)\s+"
    r"(?:\w+\s+){0,2}?(?:flips?|flipping|flipped|revers\w*|switch\w*)\b(?:\s+sides?)?", re.I)
_UNDENIED = r"(?<!\bnever\s)(?<!\bno\s)(?<!\bnot\s)"
_SIDE_WORDS = {
    "long": re.compile(
        # (review of #3794, M1) a SIDE is "longs", "long only", the long side or long positions: never a bare
        # "long" ("for the long haul", "for long periods", "long swings")
        r"\bfor\s+(?:my\s+|the\s+)?longs\b|\blongs?[\s-]+(?:side[\s-]+)?only\b|"
        # (review of #3800, item 1) "for my long", ending its clause ("for my long-term ...", "for my long haul" are
        # not); (re-review H2) and never with a short named anywhere after it ("for my long, short too")
        # (follow-up review of #3800, item 2) a short DENIED after it ("never short", "no shorts", "I never short") is
        # no second side
        r"\bfor\s+my\s+long(?=\s*(?:[.,;:!?)]|$))(?![\s\S]*" + _UNDENIED + r"\bshorts?\b)|"
        r"\bonly\s+(?:for\s+)?longs\b|\blong[\s-]+side\b|"
        r"\blong\s+(?:positions?|trades?|entr(?:y|ies)|setups?)\b|"
        r"\bnever\s+(?:moves?|goes?|steps?|drops?|ratchets?|ticks?|comes?)\s+(?:back\s+)?down\b|"
        r"\bnever\s+(?:falls?|drops?|lowers?|decreases?|declines?)\b|"
        r"\bonly\s+(?:ever\s+)?(?:rises?|moves?\s+up|goes?\s+up|ratchets?\s+up|steps?\s+up|ticks?\s+up)\b|"
        r"\bratchets?\s+(?:only\s+)?up(?:wards?)?\b", re.I),
    "short": re.compile(
        r"\bfor\s+(?:my\s+|the\s+)?shorts\b|\bshorts?[\s-]+(?:side[\s-]+)?only\b|"
        r"\bfor\s+my\s+short(?=\s*(?:[.,;:!?)]|$))(?![\s\S]*" + _UNDENIED + r"\blongs?\b)|"
        r"\bonly\s+(?:for\s+)?shorts\b|\bshort[\s-]+side\b|"
        r"\bshort\s+(?:positions?|trades?|entr(?:y|ies)|setups?)\b|"
        r"\bnever\s+(?:moves?|goes?|steps?|ratchets?|ticks?|comes?)\s+(?:back\s+)?up\b|"
        r"\bnever\s+(?:rises?|increases?|climbs?)\b|"
        r"\bonly\s+(?:ever\s+)?(?:falls?|moves?\s+down|goes?\s+down|ratchets?\s+down|steps?\s+down|ticks?\s+down)\b|"
        r"\bratchets?\s+(?:only\s+)?down(?:wards?)?\b", re.I),
}


def stop_side(message: Any) -> Optional[str]:
    """``"long"`` or ``"short"`` when the member's words fix ONE side for a stop ("a trailing stop for longs", "it never
    moves down"; the mirror), else None: when they ask for the flip ("flips", "long and short", "both sides"), name
    both sides, or name neither. Pure; never raises."""
    if not isinstance(message, str) or not message.strip():
        return None
    text = _side_text(message)
    if _FLIP_ASK.search(text):
        return None
    sides = [side for side, rx in _SIDE_WORDS.items() if rx.search(text)]
    if len(sides) != 1:
        return None
    if _WEAK_FLIP_ASK.search(text) and not _OWN_SIDE_RESTART[sides[0]].search(text):
        return None                                # it reverses, and nothing says it restarts on its own side
    return sides[0]


def _side_text(message: Any) -> str:
    """The member's words a side is read from: a flip they deny, and words about THEMSELVES (`_ABOUT_THE_MEMBER`),
    taken out."""
    return _ABOUT_THE_MEMBER.sub(" ", _FLIP_DENIED.sub(" ", str(message or "")))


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
