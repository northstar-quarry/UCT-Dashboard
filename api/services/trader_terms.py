"""TRADER WORDS IN THE CREATE INDICATOR CONVERSATION (G4).

A member says "pocket pivot", "undercut and rally", "tight closes", "inside week", "distribution day" or
"follow-through day". Each is a word with a meaning at the firm, and the conversation must build THAT meaning, say it,
and let the member change it. A word the firm has no published rule for is asked about, never guessed.

⭐ THIS MODULE OWNS NO VOCABULARY. The words, the definitions and the citations are DATA
(``api/data/trader_terms.json``). Every ``defined`` term cites a firm artifact that already exists: a house indicator
(``houseIndicators.json``) or an entry of the checked library (``checkedLibrary.json``); ``tests/test_trader_terms.py``
resolves each citation and fails on a number the definition holds that the artifact does not. A term with an ``ask``
is one the firm names (``setupGroups.js``) and has not published a rule or a number for: the door asks.

What the door does with them (``definition_conversation._converse_turn``):
  * ``found(words)``: the terms a request names, longest phrase first, never two over one span;
  * ``open_question(found, words)``: the ONE question asked before any model call, for a term the request does not
    settle, as a clarify turn the browser shows with its choices;
  * ``pending(message, turns)``: the member's answer to that question, read as the request plus the answer;
  * ``turn_notes(found, words)``: what the assistant is told (the definition, the firm's own formula where there is
    one, and the rule for it), as data in the user turn;
  * ``door_notes(found, words)``: the sentence the member reads in the read-back of a change, with the way to change it.
"""
from __future__ import annotations

import functools
import json
import re
from pathlib import Path
from typing import Any, Dict, List, Mapping, Optional, Tuple

ROOT = Path(__file__).resolve().parents[2]
TERMS_PATH = ROOT / "api" / "data" / "trader_terms.json"
HOUSE_PATH = ROOT / "app" / "src" / "components" / "chart" / "house" / "houseIndicators.json"
CHECKED_PATH = ROOT / "app" / "src" / "components" / "chart" / "builder" / "authoring" / "checkedLibrary.json"
CONTRACT = "uct.trader-terms/1"

#: The question id a term's question is asked under (the browser shows it like any clarify question).
QUESTION_PREFIX = "term-"

#: A request SETTLES a term with choices when it carries a number (the lookback the choices offer).
_NUMBER = re.compile(r"(?<![\w.])(\d{1,4})(?![\d.])")
#: A request settles a term with no published rule when it states one: a number or a comparison in its own words.
_RULE_WORDS = re.compile(
    r"\d|\b(?:above|below|over|under|cross(?:es|ed|ing)?|higher|lower|greater|less|than|break(?:s|ing)?|"
    r"closes?|reclaims?|within|percent|%)\b", re.I)

DEFINED_RULE = (
    "a TRADER TERM with UCT's own definition (`definition`, and `firm_formula` where UCT has one). Build exactly that "
    "definition, with its numbers, unless the member states their own rule or their own number for it in this request: "
    "then build theirs and say in `assumptions` how it differs from UCT's. A LIST of rules the member gives is their "
    "rule: build exactly the rules they list, never one of UCT's they did not list (offer it in `reply` instead). "
    "Never a third meaning")
MEMBER_RULE = (
    "a TRADER TERM UCT has no published rule for. The member's own words in this request ARE the rule: build exactly "
    "what they wrote, and say in `assumptions` what you read each part as")
NOT_BUILT_RULE = ("`not_built` is part of UCT's pattern that this chart formula does not test: say so in one sentence of "
                  "`reply`, never claim it was built")
UNKNOWN_TERM_RULE = (
    "a trader term the member uses that is not listed in `trader_terms` and that their words do not define (a setup "
    "or pattern name such as a 'power play' or a 'gilligan'): never guess its meaning. Answer with disposition "
    "`clarify` and ONE question asking what it should mark")


@functools.lru_cache(maxsize=1)
def load() -> Dict[str, Any]:
    """The trader-term file, read once."""
    data = json.loads(TERMS_PATH.read_text(encoding="utf-8"))
    if data.get("contract") != CONTRACT:
        raise ValueError(f"trader_terms.json: contract {data.get('contract')!r} != {CONTRACT!r}")
    return data


def terms() -> List[Dict[str, Any]]:
    return list(load()["terms"])


def term(term_id: str) -> Optional[Dict[str, Any]]:
    return next((t for t in terms() if t["id"] == term_id), None)


@functools.lru_cache(maxsize=1)
def _patterns() -> List[tuple]:
    """(compiled phrase, term) pairs, the longest phrase first, so "tight weekly closes" wins over "tight closes"."""
    pairs = [(p, t) for t in terms() for p in t["phrases"]]
    pairs.sort(key=lambda pair: -len(pair[0]))
    # (2026-12-01) `not_followed_by`: the words after which a phrase is part of another name ("the Squeeze Momentum")
    return [(re.compile(r"(?<![A-Za-z0-9])" + re.escape(p) + r"(?![A-Za-z0-9])"
                        + "".join(r"(?!\s+" + re.escape(w) + r"\b)" for w in t.get("not_followed_by") or ()), re.I), t)
            for p, t in pairs]


def found(words: Any) -> List[Dict[str, Any]]:
    """The terms a request names, each once, in the order written: ``[{id, wrote, term}]``. A phrase inside a span a
    longer phrase already took is not read again ("tight weekly closes" is one term, never two)."""
    text = str(words or "")
    taken: List[tuple] = []
    hits: List[tuple] = []
    for pattern, t in _patterns():
        # ⭐⭐ (review of #3751) A HOUSE TERM NEVER OVERRIDES WHAT THE WORDS SAY: a term whose reading needs words the
        # request does not have (`requires`: a break of the HIGH), or that the request contradicts (`unless`: a break
        # of the low, to the downside), is not read at all ("an inside day yesterday" alone is no breakout)
        if (t.get("requires") and not re.search(t["requires"], text, re.I)) or (
                t.get("unless") and re.search(t["unless"], text, re.I)):
            continue
        for m in pattern.finditer(text):
            span = (m.start(), m.end())
            if any(span[0] < b and a < span[1] for a, b in taken):
                continue
            taken.append(span)
            if all(h[1]["id"] != t["id"] for h in hits):
                hits.append((span[0], t, m.group(0)))
    hits.sort(key=lambda h: h[0])
    return [{"id": t["id"], "wrote": wrote, "term": t} for _at, t, wrote in hits]


def member_number(words: Any) -> Optional[int]:
    """The first whole number the member wrote, or None."""
    m = _NUMBER.search(str(words or ""))
    return int(m.group(1)) if m else None


def settled(t: Mapping[str, Any], words: Any) -> bool:
    """Does this request settle the term? A defined term with nothing open always does. A term whose question offers
    choices (a lookback) is settled by a number; a term with no published rule, by a rule in the member's words."""
    ask = t.get("ask")
    if not ask:
        return True
    text = str(words or "")
    if ask.get("choices"):
        return member_number(text) is not None
    # the term's own words are not a rule: "a 2b reversal" says nothing about what crosses what
    rest = text
    for p in t["phrases"]:
        rest = re.sub(r"(?<![A-Za-z0-9])" + re.escape(p) + r"(?![A-Za-z0-9])", " ", rest, flags=re.I)
    return bool(_RULE_WORDS.search(rest))


def question_id(t: Mapping[str, Any]) -> str:
    return (QUESTION_PREFIX + t["id"].replace("_", "-"))[:24]


def open_question(hits: List[Dict[str, Any]], words: Any) -> Optional[Dict[str, Any]]:
    """The ONE question the door asks for a term this request leaves open (the first such term), or None."""
    for h in hits:
        t = h["term"]
        if not settled(t, words):
            q: Dict[str, Any] = {"id": question_id(t), "text": t["ask"]["text"]}
            if t["ask"].get("choices"):
                q["choices"] = list(t["ask"]["choices"])
            return q
    return None


def _asked_in(text: Any) -> Optional[Dict[str, Any]]:
    said = str(text or "")
    return next((t for t in terms() if t.get("ask") and t["ask"]["text"] in said), None)


def pending(message: Any, turns: List[Mapping[str, Any]]) -> Optional[Dict[str, Any]]:
    """⭐ AN ANSWER IS THE REQUEST PLUS THE ANSWER. When the last thing said was one of these questions, the member's
    words before it and this message are read as one request: "Mark an undercut and rally. The lowest low of the last 20
    bars". Returned only when that settles the term (``{term, message}``); otherwise the message stands alone."""
    if not turns or len(turns) < 2:
        return None
    last, before = turns[-1], turns[-2]
    if last.get("role") != "assistant" or before.get("role") != "member":
        return None
    t = _asked_in(last.get("text"))
    if t is None:
        return None
    original = str(before.get("text") or "").strip().rstrip(".")
    combined = f"{original}. {str(message or '').strip()}"
    if not original or not settled(t, combined):
        return None
    return {"term": t["id"], "message": combined}


def _house(slug: str) -> Optional[Mapping[str, Any]]:
    data = json.loads(HOUSE_PATH.read_text(encoding="utf-8"))
    return next((i for i in data.get("indicators") or [] if i.get("slug") == slug), None)


def firm_tree(t: Mapping[str, Any]) -> Optional[Any]:
    """The tree of the firm artifact a defined term cites, or None (a term with no single tree)."""
    src = t.get("source") or {}
    if src.get("kind") == "house":
        entry = _house(src.get("slug"))
        compute = ((entry or {}).get("definition") or {}).get("compute") or {}
        if src.get("then") == "break_high" and compute.get("ast") is not None:
            # ⭐⭐ (live verify of #3712, T129) the house bar the day BEFORE, then this bar's close through its high
            return _op("&&", _one_bar_back(compute["ast"]), _call("crossOver", _s("close"), back(1, "high")))
        return compute.get("ast")
    if src.get("kind") == "checked_library":
        data = json.loads(CHECKED_PATH.read_text(encoding="utf-8"))
        entry = next((i for i in data.get("indicators") or [] if i.get("id") == src.get("id")), None)
        outs = (entry or {}).get("outputs") or []
        if src.get("output"):
            # (2026-12-01) one named output of a checked entry: the squeeze is the Squeeze Momentum's `squeeze_on`
            return next((o.get("tree") for o in outs if o.get("key") == src.get("output")), None)
        return outs[0].get("tree") if len(outs) == 1 else None
    if src.get("kind") == "detector" and t.get("id") in DETECTOR_TREES:
        return DETECTOR_TREES[t["id"]](detector_constants(src))
    if src.get("kind") == "chart_twin":
        # ⭐ G6: a Screener column's per-bar twin (`chart_twins.TWINS`, held equal to the column by its parity test)
        from api.services import chart_twins
        return chart_twins.TWINS.get(src.get("column"))
    if src.get("kind") == PUBLISHED and t.get("id") in PUBLISHED_TREES:
        return PUBLISHED_TREES[t["id"]]()
    return None


def _s(name: str) -> Dict[str, Any]:
    return {"type": "series", "name": name}


def _n(v: Any) -> Dict[str, Any]:
    return {"type": "num", "value": v}


def _op(name: str, *args: Any) -> Dict[str, Any]:
    return {"type": "op", "name": name, "args": list(args)}


def _call(name: str, *args: Any) -> Dict[str, Any]:
    return {"type": "call", "name": name, "args": list(args)}


def back(n: int, name: str) -> Dict[str, Any]:
    """``name[n]``, the price ``n`` bars back."""
    return {"type": "offset", "value": n, "args": [_s(name)]} if n else _s(name)


def _one_bar_back(tree: Any) -> Any:
    """``tree`` as it stood one bar earlier, every read moved back by one: ``high <= high[1]`` is ``high[1] <= high[2]``."""
    if not isinstance(tree, Mapping):
        return tree
    if tree.get("type") == "series":
        return back(1, tree["name"])
    if tree.get("type") == "offset" and len(tree.get("args") or []) == 1:
        return {**tree, "value": int(tree["value"]) + 1}
    return {**tree, "args": [_one_bar_back(a) for a in tree.get("args") or []]} if "args" in tree else dict(tree)


def _morning_star_tree(k: Mapping[str, Any]) -> Dict[str, Any]:
    """⭐⭐ (2026-12-02 capability sweep, T094) UCT's morning star as ONE checked tree, marked on the bar that completes it,
    from the house candlestick detector's own constants (`pattern_engine/detectors/candlestick/morning_star.py`), never
    restated: two bars back a DOWN bar whose body is at least `_MIN_LONG_BODY_PCT` of its range; one bar back a star whose
    body is at most `_MAX_STAR_BODY_RATIO` of that first body; this bar UP, its body at least `_MIN_LONG_BODY_PCT` of its
    range, closing above the first body's midpoint; the star has a range (its high above its low: the detector skips a
    bar with none). The star's gap below the first body is GRADED by the detector, never
    required, so it is not a test here (review of #3712)."""
    long_body, star = _n(float(k["_MIN_LONG_BODY_PCT"])), _n(float(k["_MAX_STAR_BODY_RATIO"]))

    def back(n: int, name: str) -> Dict[str, Any]:
        return {"type": "offset", "value": n, "args": [_s(name)]} if n else _s(name)
    first_body = _op("-", back(2, "open"), back(2, "close"))
    tests = [
        _op("<", back(2, "close"), back(2, "open")),
        _op(">=", first_body, _op("*", long_body, _op("-", back(2, "high"), back(2, "low")))),
        _op("<=", _call("abs", _op("-", back(1, "close"), back(1, "open"))), _op("*", star, first_body)),
        _op(">", back(1, "high"), back(1, "low")),
        _op(">", _s("close"), _s("open")),
        _op(">=", _op("-", _s("close"), _s("open")), _op("*", long_body, _op("-", _s("high"), _s("low")))),
        _op(">", _s("close"), _op("/", _op("+", back(2, "open"), back(2, "close")), _n(2))),
    ]
    tree = tests[0]
    for t in tests[1:]:
        tree = _op("&&", tree, t)
    return tree


def _high_tight_flag_tree(k: Mapping[str, Any]) -> Dict[str, Any]:
    """⭐⭐ (2026-12-01 re-sweep, S129) UCT's high tight flag as ONE checked tree, from the house detector's own constants
    (`pattern_engine/detectors/uct/high_tight_flag.py`), never restated: over the last pole + flag bars, the high is
    3 (`_MIN_FLAG_BARS`) to 25 (`_MAX_FLAG_BARS`) bars back, so no new high in the last 3 bars and a flag of at most 25;
    the low comes BEFORE the high (an UP pole) and at most 40 (`_MAX_POLE_BARS`) bars before it; the high is 90%
    (`_MIN_POLE_PCT`) or more above the low; the close is within 25% (`_MAX_FLAG_RETRACE`) of the pole's height below
    the high. The flag's volume test (`_MAX_FLAG_VOLUME_RATIO`) needs windows that move with the pattern, which a fixed
    tree cannot hold: the definition says so."""
    pole, f_min, f_max = int(k["_MAX_POLE_BARS"]), int(k["_MIN_FLAG_BARS"]), int(k["_MAX_FLAG_BARS"])
    span = _n(pole + f_max)
    top, bottom = _call("highest", _s("high"), span), _call("lowest", _s("low"), span)
    hb, lb = _call("highestbars", _s("high"), span), _call("lowestbars", _s("low"), span)
    tests = [
        _op(">=", hb, _n(f_min)),
        _op("<=", hb, _n(f_max)),
        _op(">", lb, hb),
        _op("<=", _op("-", lb, hb), _n(pole)),
        _op(">=", top, _op("*", _n(round(1 + float(k["_MIN_POLE_PCT"]), 6)), bottom)),
        _op(">=", _s("close"), _op("-", top, _op("*", _n(float(k["_MAX_FLAG_RETRACE"])), _op("-", top, bottom)))),
    ]
    tree = tests[0]
    for t in tests[1:]:
        tree = _op("&&", tree, t)
    return tree


#: A detector-sourced term whose definition the door builds as ONE fixed tree (`firm_tree`), by term id.
DETECTOR_TREES = {"high_tight_flag": _high_tight_flag_tree}

#: ⭐⭐ (2026-12-02 final sweep, T237 / T088) A ``published`` source: a rule its author published in full, which UCT
#: builds as written (the source names the author and the work). Its numbers are here, ONCE, and the definition the
#: member reads restates them (``tests/test_trader_terms.py`` holds the two equal).
PUBLISHED = "published"
#: Minervini's Trend Template (Trade Like a Stock Market Wizard, 2013): price rules 1 to 7. Rule 8, a relative strength
#: ranking of 70 or more, is IBD's RS Rating, another publisher's number, and is the term's `not_built`. Its lengths are
#: SESSIONS; on a weekly chart they are the same spans in weeks (the 10, 30 and 40-week averages, a 52-week year).
#: ⭐⭐ (review of 2026-12-02, M1) "the 200-day higher than a month ago" is AT LEAST a month (Minervini prefers five),
#: so any span of a month or more is his rule; a year is 250 to 252 sessions.
TREND_TEMPLATE = {"fast": 50, "mid": 150, "slow": 200, "rising_bars": 21, "year_bars": 252,
                  "above_low": 1.3, "near_high": 0.75}
_TREND_TEMPLATE_SPANS = {
    "D": {"fast": 50, "mid": 150, "slow": 200, "rising": (21, None), "year": (250, 252)},
    "W": {"fast": 10, "mid": 30, "slow": 40, "rising": (4, None), "year": (52, 52)},
}
#: MarketSmith's Ants: 12 or more up closes in the last 15 sessions, the price up 20% or more over them, on rising volume
#: (UCT's reading of "rising volume": the 15 sessions' average volume above that of the 15 before them). A daily rule.
ANTS = {"window": 15, "up_closes": 12, "gain": 1.2}


def _all(*tests: Any) -> Dict[str, Any]:
    tree = tests[0]
    for t in tests[1:]:
        tree = _op("&&", tree, t)
    return tree


def _back(n: int, x: Any) -> Dict[str, Any]:
    return {"type": "offset", "value": n, "args": [x]}


def _trend_template_tree(tf: str = "D") -> Dict[str, Any]:
    """The close above its 150 and 200-day averages, the 150 above the 200, the 200 rising over a month (21 bars), the
    50 above the 150 and the 200, the close above the 50, the close 30% or more above the year's lowest low and within
    25% of its highest high (252 bars). On a weekly chart, the same spans in weeks."""
    k, span = TREND_TEMPLATE, _TREND_TEMPLATE_SPANS.get(tf) or _TREND_TEMPLATE_SPANS["D"]
    avg = {n: _call("sma", _s("close"), _n(span[n])) for n in ("fast", "mid", "slow")}
    year = _n(span["year"][1])
    return _all(
        _op(">", _s("close"), avg["mid"]),
        _op(">", _s("close"), avg["slow"]),
        _op(">", avg["mid"], avg["slow"]),
        _op(">", avg["slow"], _back(span["rising"][0], avg["slow"])),
        _op(">", avg["fast"], avg["mid"]),
        _op(">", avg["fast"], avg["slow"]),
        _op(">", _s("close"), avg["fast"]),
        _op(">=", _s("close"), _op("*", _n(k["above_low"]), _call("lowest", _s("low"), year))),
        _op(">=", _s("close"), _op("*", _n(k["near_high"]), _call("highest", _s("high"), year))),
    )


def _ants_tree(tf: str = "D") -> Dict[str, Any]:
    """12 or more up closes in the last 15 bars, the close 20% or more above the close 15 bars earlier, and the 15 bars'
    average volume above that of the 15 before them."""
    k = ANTS
    n = k["window"]
    up = _op("?:", _op(">", _s("close"), _back(1, _s("close"))), _n(1), _n(0))
    volume = _call("sma", _s("volume"), _n(n))
    return _all(
        _op(">=", _call("sum", up, _n(n)), _n(k["up_closes"])),
        _op(">=", _s("close"), _op("*", _n(k["gain"]), _back(n, _s("close")))),
        _op(">", volume, _back(n, volume)),
    )


#: A ``published`` term's tree, by term id.
PUBLISHED_TREES = {"trend_template": _trend_template_tree, "ants": _ants_tree}
#: The chart timeframes each ``published`` rule is written for (a rule held on any other is the member's to adapt).
PUBLISHED_TIMEFRAMES = {"trend_template": tuple(_TREND_TEMPLATE_SPANS), "ants": ("D",)}


def published_tree(t: Mapping[str, Any], tf: Any = "D") -> Optional[Any]:
    """A ``published`` term's tree on a chart of timeframe ``tf``; None where its rule is not one of that timeframe."""
    build = PUBLISHED_TREES.get(str(t.get("id")))
    if build is None or tf not in PUBLISHED_TIMEFRAMES.get(str(t.get("id")), ()):
        return None
    return build(tf)


def _rule_constants(term_id: str, tf: str) -> List[Tuple[float, Tuple[str, ...], Any]]:
    """⭐⭐ (review of 2026-12-02, H3 / M1) THE RULE'S OWN CONSTANTS, AND ONLY THEM: ``[(the number as said, the kinds of
    node that may write it, the values a change may write for it)]`` on a chart of ``tf``. Every other number of a
    change (an up close written ``? 1 : 0``, a one-bar offset) is the change's own and is never held."""
    lit, off, both = ("num",), ("offset",), ("num", "offset")
    if term_id == "trend_template" and tf in _TREND_TEMPLATE_SPANS:
        span, k = _TREND_TEMPLATE_SPANS[tf], TREND_TEMPLATE
        lo, hi = span["rising"]
        ylo, yhi = span["year"]
        return [(float(span["fast"]), lit, lambda v, x=span["fast"]: v == x),
                (float(span["mid"]), lit, lambda v, x=span["mid"]: v == x),
                (float(span["slow"]), lit, lambda v, x=span["slow"]: v == x),
                (float(lo), off, lambda v: v >= lo and (hi is None or v <= hi)),
                (float(yhi), lit, lambda v: ylo <= v <= yhi),
                (k["above_low"], lit, lambda v: v in _said_as(k["above_low"])),
                (k["near_high"], lit, lambda v: v in _said_as(k["near_high"]))]
    if term_id == "ants" and tf == "D":
        k = ANTS
        return [(float(k["window"]), both, lambda v: v == k["window"]),
                (float(k["up_closes"]), lit, lambda v: v == k["up_closes"]),
                (k["gain"], lit, lambda v: v in _said_as(k["gain"]))]
    return []


def tree_values(tree: Any) -> List[Tuple[str, float]]:
    """Every ``(kind, number)`` a tree is built with: its literals (``num``) and its offsets (``offset``)."""
    out: List[Tuple[str, float]] = []
    stack = [tree]
    while stack:
        n = stack.pop()
        if isinstance(n, Mapping):
            v = n.get("value")
            if n.get("type") in ("num", "offset") and isinstance(v, (int, float)) and not isinstance(v, bool):
                out.append((n["type"], round(float(v), 6)))
            stack.extend(n.get("args") or [])
    return out


def dropped_numbers(t: Mapping[str, Any], built_trees: Any, tf: Any = "D") -> List[float]:
    """⭐⭐ (2026-12-02 final sweep, T237) The constants of a ``published`` term's rule that a change does not build with
    (T237 built the Trend Template with the close 25% above the year's low, Minervini's is 30%), on a chart of ``tf``.
    [] for any other term, on a timeframe the rule is not written for, or when every constant is there."""
    if (t.get("source") or {}).get("kind") != PUBLISHED:
        return []
    have = [kv for tree in built_trees or () for kv in tree_values(tree)]
    return sorted(said for said, kinds, accept in _rule_constants(str(t.get("id")), str(tf or "D"))
                  if not any(kind in kinds and accept(v) for kind, v in have))


def resembles(t: Mapping[str, Any], built_trees: Any, tf: Any = "D") -> bool:
    """⭐⭐ (re-review of 2026-12-02, N5) Is a change's indicator BUILT LIKE a ``published`` term's rule: at least two of
    the rule's own numbers in it, and at least half of them? An RSI under "the trend template" is not."""
    if (t.get("source") or {}).get("kind") != PUBLISHED:
        return False
    rules = _rule_constants(str(t.get("id")), str(tf or "D"))
    if not rules:
        return False
    found = len(rules) - len(dropped_numbers(t, built_trees, tf))
    return found >= 2 and 2 * found >= len(rules)


def _said_as(v: float) -> set:
    """The ways a change may write one of the rule's numbers: itself, and a fraction's other spellings (1.3 times the low
    is the low plus 0.3 of it, or 30 percent; within 0.75 of the high is within 0.25 of it, or 25 percent)."""
    if float(v).is_integer():
        return {round(v, 6)}
    return {round(x, 6) for x in (v, v - 1, 1 - v, v * 100, (v - 1) * 100, (1 - v) * 100)}


PLAYBOOKS_PATH = ROOT / "app" / "src" / "pages" / "modelbook" / "setupPlaybooks.js"


def detector_constants(src: Mapping[str, Any]) -> Dict[str, Any]:
    """⭐⭐ (2026-12-01, capability sweep S109-S129) the constants a ``detector`` source cites, read from the house pattern
    detector itself (``api/services/pattern_engine/detectors``), never restated: ``{name: value}`` of those it names."""
    import importlib
    module = importlib.import_module(str(src.get("module")))
    return {name: getattr(module, name) for name in src.get("constants") or () if hasattr(module, name)}


def playbook_text(setup: Any) -> str:
    """The firm playbook's own block for one setup (``setupPlaybooks.js``), as text; "" when it has none."""
    text = PLAYBOOKS_PATH.read_text(encoding="utf-8")
    m = re.search(r"\n  '" + re.escape(str(setup)) + r"': \{(.*?)\n  \},", text, re.S)
    return m.group(1) if m else ""


def _source_numbers(src: Mapping[str, Any]) -> set:
    """The numbers a ``detector`` or ``playbook`` source publishes (a fraction is also read as its percent)."""
    out: set = set()
    if src.get("kind") == "detector":
        for v in detector_constants(src).values():
            if isinstance(v, (int, float)) and not isinstance(v, bool):
                out.add(float(v))
                if 0 < abs(v) < 1:
                    out.add(round(float(v) * 100, 6))
    elif src.get("kind") == "playbook":
        out |= {float(n) for n in re.findall(r"(?<![\w.])(\d+(?:\.\d+)?)", playbook_text(src.get("setup")))}
    return out


def published_numbers(t: Mapping[str, Any]) -> set:
    """Every number the artifact a term cites publishes (its tree's literals, or a detector's constants, or the playbook's
    own numbers): what its definition may say. Used by ``tests/test_trader_terms.py``."""
    src = t.get("source") or {}
    out = _source_numbers(src) | _source_numbers(t.get("default_source") or {})
    tree = firm_tree(t)

    def go(n: Any) -> None:
        if isinstance(n, Mapping):
            if n.get("type") in ("num", "offset") and isinstance(n.get("value"), (int, float)):
                out.add(float(n["value"]))
            for a in n.get("args") or []:
                go(a)
    go(tree)
    return out


def apply_defaults(message: str, hits: List[Dict[str, Any]], max_chars: int = 10_000) -> tuple:
    """⭐⭐ (2026-12-01, capability sweep S124) ``(message, [{id, wrote, choice}])``: a term whose question has a HOUSE
    default (``default``, one of its own choices, cited to the house artifact that uses it: ``default_source``) is not
    asked when the request leaves it open. The default choice is written into the request, as the member's answer would
    be, and the read-back says it was UCT's (``door_notes``); the other choices are offered as flips."""
    used: List[Dict[str, Any]] = []
    for h in hits:
        t = h["term"]
        choice = t.get("default")
        if not choice or choice not in ((t.get("ask") or {}).get("choices") or ()) or settled(t, message):
            continue
        joined = f"{message.strip().rstrip('.')}. {choice}"
        if len(joined) > max_chars:
            continue
        message = joined
        used.append({"id": t["id"], "wrote": h["wrote"], "choice": choice})
    return message, used


def definition_of(t: Mapping[str, Any], words: Any) -> Optional[str]:
    """The definition the member reads, with their own number where it takes one; None for a term with none."""
    text = t.get("definition")
    if not text:
        return None
    if "{n}" in text:
        n = member_number(words)
        return text.replace("{n}", str(n)) if n is not None else None
    return text


def turn_notes(hits: List[Dict[str, Any]], words: Any, formula_for: Any = None) -> Dict[str, Any]:
    """What the assistant is told about the terms of this request, as data: ``{trader_terms: [...]}`` (always with the
    rule for a trader term that is NOT listed), or {} when the request names none."""
    out: List[Dict[str, Any]] = []
    for h in hits:
        t = h["term"]
        said = definition_of(t, words)
        row: Dict[str, Any] = {"wrote": h["wrote"], "term": t["id"]}
        if said:
            row["definition"] = said
            tree = firm_tree(t) if formula_for is not None else None
            if tree is not None:
                try:
                    row["firm_formula"] = formula_for(tree)
                except Exception:                  # noqa: BLE001 -- a formula the reader cannot print is left out
                    pass
            if (t.get("source") or {}).get("on") == "W":
                row["bars"] = "weekly bars: on a weekly chart the bar itself, below a week read with tf W"
            if (t.get("source") or {}).get("then") == "break_high":
                # ⭐⭐ (live verify of #3712, T129) the set-up is the bar BEFORE the break, never the same bar
                row["bars"] = INSIDE_DAY_BREAK_BARS
            if t.get("not_built"):
                # ⭐⭐ (2026-12-01 re-sweep, S109 / S129) what the house detector tests that this definition does not
                row["not_built"] = t["not_built"]
                row["not_built_rule"] = NOT_BUILT_RULE
            row["rule"] = DEFINED_RULE
        else:
            row["rule"] = MEMBER_RULE
        out.append(row)
    return {"trader_terms": out, "unknown_trader_term_rule": UNKNOWN_TERM_RULE} if out else {}


#: ⭐⭐ (live verify of #3712, T129) where the inside day and its break are read, on each kind of chart.
INSIDE_DAY_BREAK_BARS = (
    "two bars, never one: on a daily chart the inside day is the bar BEFORE and the break is this bar, the firm formula "
    "as written; on a chart below a day the inside day is the last finished day, tf(high <= high[1] && low >= low[1], D), "
    "and the break is this bar's close through that day's high, crossOver(close, tf(high, D)). The same bar is never "
    "both inside and above its own high")


def _calls_in(tree: Any) -> set:
    out: set = set()
    stack = [tree]
    while stack:
        n = stack.pop()
        if isinstance(n, Mapping):
            if n.get("type") == "call" and isinstance(n.get("name"), str):
                out.add(n["name"])
            stack.extend(n.get("args") or [])
    return out


def built_as_house(t: Mapping[str, Any], built_trees: Any) -> bool:
    """⭐⭐ (2026-12-02 final sweep, T093, lane L1) Does the change hold the house definition's own reads? A term says
    which calls its definition is made of (``holds``); a change that uses none of them
    was built from the member's words, and is never said to be UCT's definition. Unknown (no trees, nothing to hold):
    True, the sentence as before."""
    need = set(t.get("holds") or ())
    if not need or built_trees is None:
        return True
    have: set = set()
    for tree in built_trees:
        have |= _calls_in(tree)
    return need <= have


def door_notes(hits: List[Dict[str, Any]], words: Any, defaulted: Any = (),
               built_trees: Any = None) -> List[Dict[str, Any]]:
    """The member's sentence for each term a change was built for: what the word was read as, and how to change it.
    ``defaulted`` lists the terms whose number was UCT's house default (``apply_defaults``), never the member's.
    ``built_trees``: the change's formulas, so a term built from the member's own rule is never said to be UCT's."""
    notes: List[Dict[str, Any]] = []
    by_door = {d.get("id") for d in defaulted or () if isinstance(d, Mapping)}
    for h in hits:
        t = h["term"]
        src = t.get("source") or {}
        if src.get("kind") == "checked_library" and src.get("id") == t["id"]:
            # the named library says it already ("Built to UCT's checked formula for ..."): one sentence, one authority
            continue
        said = definition_of(t, words)
        if said and not built_as_house(t, built_trees):
            text = (f"“{h['wrote']}” is built from your own rule, not UCT's definition, which is: {said}. Say if you "
                    "want UCT's instead.")
            notes.append({"text": text[:300]})
            continue
        if said and t["id"] in by_door:
            why = f" ({t['default_said']})" if t.get("default_said") else ""
            text = f"“{h['wrote']}” is read as UCT's definition: {said}{why}. Pick another to change it."
        elif said and "{n}" not in (t.get("definition") or "") and member_number(words) is not None:
            # the member gave their own number: what was built is theirs, and UCT's is said beside it
            text = (f"“{h['wrote']}” is built with the numbers you gave. UCT's definition is: {said}. "
                    "Describe your own rule to change it.")
        elif said:
            text = f"“{h['wrote']}” is read as UCT's definition: {said}. Describe your own rule to change it."
        else:
            text = f"“{h['wrote']}” is built from your own words, since UCT has no published rule for it."
        notes.append({"text": text[:300]})
        if said and t.get("not_built"):
            # ⭐⭐ (2026-12-01 re-sweep, S109 / S129) a part of the house pattern the chart formula does not test is NAMED,
            # never silently dropped
            notes.append({"text": f"Not tested here: {t['not_built']}."[:300]})
    return notes


#: ⭐⭐ (2026-12-02 capability sweep, T094) the house morning star, one fixed tree from its detector's constants.
DETECTOR_TREES["morning_star"] = _morning_star_tree
