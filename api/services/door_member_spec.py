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
    published house term, and the house conditions a build adds to it that the member's words never wrote.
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
    r"\b(?:flips?|flipping|flipped|revers(?:es?|ing)\s+(?:sides?|direction|on|after|when|once|if)|"
    r"switch(?:es)?\s+sides?|longs?\s*(?:/|and|or|&)\s*shorts?|shorts?\s*(?:/|and|or|&)\s*longs?|"
    r"both\s+(?:sides|directions|ways))\b", re.I)
#: a flip the words DENY ("never flips", "does not flip", "without flipping") is no flip ask
_FLIP_DENIED = re.compile(
    r"\b(?:never|not|no|without|don'?t|doesn'?t|does\s+not|do\s+not|won'?t|shouldn'?t|must\s+not|instead\s+of)\s+"
    r"(?:\w+\s+){0,2}?(?:flips?|flipping|flipped|revers\w*|switch\w*)\b(?:\s+sides?)?", re.I)
_SIDE_WORDS = {
    "long": re.compile(
        # (review of #3794, M1) a SIDE is "longs", "long only", the long side or long positions: never a bare
        # "long" ("for the long haul", "for long periods", "long swings")
        r"\bfor\s+(?:my\s+|the\s+)?longs\b|\blongs?[\s-]+(?:side[\s-]+)?only\b|"
        r"\bonly\s+(?:for\s+)?longs\b|\blong[\s-]+side\b|"
        r"\blong\s+(?:positions?|trades?|entr(?:y|ies)|setups?)\b|"
        r"\bnever\s+(?:moves?|goes?|steps?|drops?|ratchets?|ticks?|comes?)\s+(?:back\s+)?down\b|"
        r"\bnever\s+(?:falls?|drops?|lowers?|decreases?|declines?)\b|"
        r"\bonly\s+(?:ever\s+)?(?:rises?|moves?\s+up|goes?\s+up|ratchets?\s+up|steps?\s+up|ticks?\s+up)\b|"
        r"\bratchets?\s+(?:only\s+)?up(?:wards?)?\b", re.I),
    "short": re.compile(
        r"\bfor\s+(?:my\s+|the\s+)?shorts\b|\bshorts?[\s-]+(?:side[\s-]+)?only\b|"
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
    text = _FLIP_DENIED.sub(" ", message)
    if _FLIP_ASK.search(text):
        return None
    sides = [side for side, rx in _SIDE_WORDS.items() if rx.search(text)]
    return sides[0] if len(sides) == 1 else None


def side_words(message: Any, side: str) -> str:
    """The member's own words that fixed the side, as said (for the repair and the note)."""
    rx = _SIDE_WORDS.get(side)
    found = [m.group(0) for m in rx.finditer(_FLIP_DENIED.sub(" ", str(message or "")))] if rx else []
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
    for node in dc._accum_nodes(tree):
        init, body = node["args"][0], node["args"][1]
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
# ⭐⭐ (review of #3794, H1-H3, M2, M3) WHEN IN DOUBT, NOTHING IS CUT. Cutting one of the member's own rules (or writing a
# note that says a rule was cut when it was theirs) is worse than the H40 failure itself. So an "extra" is ONLY a part of
# the build that IS one of the published rule's own conditions, written as the house writes it, that NOTHING in the
# member's words can be read as asking for; a request that asks for the house rule in any way ("UCT's trend template",
# "the trend template plus ...", the term written as one item of the list) has no extras at all.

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
#: the words, written right after the term, that ADD to the house rule ("the trend template plus ...")
_ADDS = (r"\s*,?\s+(?:plus|and\s+also|along\s+with|together\s+with|as\s+well\s+as|and\s+add|then\s+add|on\s+top|"
         r"with\s+(?!(?:these|those|the\s+following|this|only|just|exactly|my\s+own|\w+\s+(?:rules?|conditions?|"
         r"criteria|checks?))\b))")


def _term_alternation(t: Optional[Mapping[str, Any]]) -> Optional[str]:
    phrases = [p for p in ((t or {}).get("phrases") or ()) if isinstance(p, str) and p.strip()]
    if not phrases:
        return None
    return "(?:" + "|".join(re.escape(p).replace(r"\ ", r"\s+") for p in sorted(phrases, key=len, reverse=True)) + ")"


def house_version_asked(message: Any, t: Optional[Mapping[str, Any]] = None) -> bool:
    """Does the member ask for the house rule itself: "the full trend template", "all of its rules", "UCT's trend
    template", "use the trend template plus these two", or the term written AS one item of a list ("1) the trend
    template 2) RSI 14")? Any of these is a house ask: the house rule is built whole and nothing of it is an extra."""
    text = str(message or "")
    if _HOUSE_VERSION.search(text):
        return True
    term = _term_alternation(t)
    if term is None:
        return False
    return bool(
        re.search(r"\buct['’]?s\s+(?:own\s+|house\s+|usual\s+)?" + term + r"\b", text, re.I)
        or re.search(r"\b" + term + r"\b" + _ADDS, text, re.I)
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


def _span_mentioned(v: float, message: Any, rules: List[Tuple[float, Tuple[str, ...], Any]], years: set,
                    tf: str) -> bool:
    """Is a span of the house rule (an average's length, a window) in the member's words: a number the rule accepts for
    it (`trader_terms._rule_constants`), the same span in weeks or months, or, for the year, a year in words?"""
    accepts = [accept for _said, kinds, accept in rules if "num" in kinds and accept(v)] or [lambda x: x == v]
    if any(accept(n) for n in message_numbers(message, tf) for accept in accepts):
        return True
    return bool(v in years and _YEAR_WORDS.search(str(message or "")))


#: the extremes a condition reads, and the member's words for them
_EXTREME_WORDS = {"highest": re.compile(r"\b(?:highs?|highest|peak)\b", re.I),
                  "lowest": re.compile(r"\b(?:lows?|lowest|bottom)\b", re.I)}
_LENGTH_CALLS = frozenset({"sma", "ema", "wma", "rma", "hma", "highest", "lowest", "sum"})


def _cues(part: Any) -> Tuple[List[float], List[str]]:
    """What a member writes to ask for one condition: its spans (every average's length and window; never a ratio,
    which the model may fill in, nor an offset) and the extreme it reads (high or low)."""
    spans: List[float] = []
    extremes: List[str] = []
    stack = [part]
    while stack:
        n = stack.pop()
        if not isinstance(n, Mapping):
            continue
        args = n.get("args") if isinstance(n.get("args"), list) else []
        if n.get("type") == "call" and n.get("name") in _LENGTH_CALLS and len(args) == 2:
            v = args[1].get("value") if isinstance(args[1], Mapping) and args[1].get("type") == "num" else None
            if isinstance(v, (int, float)) and not isinstance(v, bool):
                spans.append(float(v))
            if n["name"] in _EXTREME_WORDS:
                extremes.append(n["name"])
        stack.extend(args)
    return spans, extremes


def _asked_for(part: Any, message: Any, rules: List[Tuple[float, Tuple[str, ...], Any]], years: set, tf: str) -> bool:
    """Could anything in the member's words be read as asking for this condition? Every span it reads is written (in
    any spelling), and so is the extreme it reads. In doubt, yes: a condition with no cue at all is theirs."""
    spans, extremes = _cues(part)
    if not spans and not extremes:
        return True
    return (all(_span_mentioned(v, message, rules, years, tf) for v in spans)
            and all(_EXTREME_WORDS[e].search(str(message or "")) for e in extremes))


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
    said = trader_terms._said_as(value)
    if any(round(n, 6) in said for n in message_numbers(message, tf)):
        return True
    return _span_mentioned(value, message, rules, years, tf)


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


def house_extras(t: Mapping[str, Any], trees: List[Any], message: Any, tf: str = "D") -> List[Any]:
    """The conditions a change ADDS to the member's own list of rules from a published house rule. A part of a && chain
    is an extra ONLY when (1) it IS one of the published rule's conditions as the house writes it (read in house names:
    `definition_conversation.house_tree`), and (2) nothing in the member's words asks for it (`_asked_for`). [] when the
    request is no list of the member's (`own_list`), when the term has no published rule here, or when EVERY part of a
    chain would be an extra (that is a reading gone wrong, never a cut). When in doubt, nothing is an extra."""
    from api.services import trader_terms
    house = trader_terms.published_tree(t, tf)
    if house is None or not own_list(message, t):
        return []
    house_parts = conjuncts(house)
    rules = trader_terms._rule_constants(str(t.get("id")), tf)
    years = _year_constants(str(t.get("id")), tf)
    dc = _dc()
    out: List[Any] = []
    for tree in trees or ():
        parts = conjuncts(tree)
        if len(parts) < 2:
            continue
        extra = [p for p in parts if dc.house_tree(p) in house_parts and not _asked_for(p, message, rules, years, tf)]
        if len(extra) == len(parts):
            continue                               # every part an extra: the reading is wrong, nothing is cut
        out.extend(p for p in extra if p not in out)
    return out


def without_parts(envelope: Mapping[str, Any], parts: List[Any], trees: List[Any]) -> Dict[str, Any]:
    """The change with each of ``parts`` taken out of the && chains of ``trees`` only (the trees that build the term:
    another indicator beside it is never touched). A chain is never emptied; a `chain ? 1 : 0` keeps its wrapper."""
    def rebuild(tree: Any) -> Any:
        if tree not in trees:
            return tree
        chain = conjuncts(tree)
        kept = [p for p in chain if p not in parts]
        if not kept or len(kept) == len(chain):
            return tree
        out = kept[0]
        for p in kept[1:]:
            out = {"type": "op", "name": "&&", "args": [out, p]}
        return {**tree, "args": [out] + list(tree["args"][1:])} if _is_flag(tree) else out

    ops = []
    for op in envelope.get("ops") or []:
        if isinstance(op, Mapping):
            op = dict(op)
            if "tree" in op:
                op["tree"] = rebuild(op["tree"])
            if isinstance(op.get("outputs"), list):
                op["outputs"] = [{**o, "tree": rebuild(o["tree"])} if isinstance(o, Mapping) and "tree" in o else o
                                 for o in op["outputs"]]
        ops.append(op)
    return {**envelope, "ops": ops}
