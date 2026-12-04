"""⭐⭐ (2026-12-03, the frontier evaluation set and the sealed variety set) HOW A FORMULA IS COMPOSED FROM THE WORDS.

Six classes of wrong build or dishonest reply, each fixed as a RULE the assistant is given (with the door's own facts
beside it where the door can work them out) and, where the door can see it structurally, a read-back line. No new
gate: a per-word gate over-reaches both ways, and each of these has a correct build the door must never refuse.

  E. A LENGTH IN DAYS ON A WEEKLY OR MONTHLY CHART IS SETTLED BY ITS WORDS. "The 200 day average on the weekly chart"
     was answered with a question (200 weekly bars, or the 200-day?). The member named days. A formula never reads a
     timeframe below the chart's. A WINDOW (an average, a highest or lowest, a return) is the same span in this chart's
     bars; an indicator's PERIOD (RSI, ATR, a stochastic) keeps the member's number on this chart's bars; a length under
     two of this chart's bars is said to be so (`DAYS_ABOVE_A_DAY_RULE`; the door reads each: `day_lengths_above_a_day`).
  F. AN EVENT IN TWO STEPS, AND A CROSS IN A ZONE (`EVENT_SHAPES_RULE`). "Above 27 then back below 26.5" was built as
     every bar under 26.5 within a window (a state); "%K crosses %D below 20" as K crossing DOWN through D. The level of
     a zone says where the cross happens, never which way.
  J. EVERY CONDITION THE MEMBER LISTS IS BUILT, and a candle-shape test that measures parts of the bar holds a bar
     with no range out (`LISTED_CONDITIONS_RULE`): every part of a flat bar is 0, so 0 >= 2 * 0 marked it.
  K. AN EDIT THAT TURNS A STATE INTO AN EVENT UNDER A TWO-COLOUR READER (`CONSUMERS_RULE`, `consumer_lines`).
     A follow-up rewrote a hidden helper's rule from a state to an event while the two-colour paint reading it was left
     as it was, so its second colour painted every other bar, and the reply named only the helper. The assistant is
     told to list and settle each reader; the door says which visible two-colour elements read the output whose kind
     changed and were left as they were.
  I. A NAMED FORMULA THAT FOLLOWS ONE FORM OF SEVERAL (`NAMED_FORM_RULE`): TRIX is built as 10,000 x the one-bar
     change of a triple EMA of the log of price (the captured built-in, graded equal); the reply never said so, and
     the published pages describe a percent change about a hundredth of that size.
  H2. A UCT READ MEASURES ITS OWN WINDOW (`data_catalogue.WINDOW_RULE`, in the catalogue every lane carries).

Standard library only at import (the door module is imported lazily inside the functions that need it).
"""
from __future__ import annotations

import copy
import re
from typing import Any, Dict, List, Mapping, Optional, Tuple

# ── E. a length in days on a weekly or monthly chart ────────────────────────────────────────────────────────────────

#: trading days in one bar of a chart above a day (a week is 5 sessions, a month about 21)
DAYS_PER_BAR: Mapping[str, int] = {"W": 5, "M": 21}
_UNIT = {"W": "week", "M": "month"}
#: fewer bars than this is no window on this chart: the length is said to be too short, never rounded up to it
MIN_WINDOW_BARS = 2

DAYS_ABOVE_A_DAY_RULE = (
    "  ON A WEEKLY OR MONTHLY CHART A LENGTH IN DAYS IS SETTLED BY ITS WORDS: never ask whether the member meant this "
    "chart's bars or days. A formula never reads a timeframe below the chart's. "
    "`uct_language_notes.day_lengths_above_a_day` gives, for each length in days, the FACT: about how many of this "
    "chart's bars it spans (a week is about 5 trading days, a month about 21). YOU decide what each length is. A length "
    "that is a WINDOW OVER TIME (an average, a highest or lowest, a return or change, a look-back, a holding span) uses "
    "that bar count: the 200 day average on a weekly chart is sma(close, 40); name it for what it is (\"40-week SMA, "
    "about the 200-day\") and say the equivalence, with \"about\", in `assumptions`. An indicator's OWN PERIOD (RSI, "
    "ATR, a stochastic, CCI, ADX and the like) keeps the member's number as its length on this chart's bars: say so in "
    "one sentence of `reply` and offer the daily chart for the daily reading. Examples on a weekly chart: \"the 14 day "
    "RSI\" is rsi(close, 14) on weekly bars, said so; \"price above the 200 day and RSI above 50\": the 200 is a window, "
    "close > sma(close, 40), and the RSI keeps its own period; \"2 ATR above the 50 day\": the 50 is a window, "
    "sma(close, 10) + 2 * atr(14), and ATR's own period is separate; \"a 20 day high\" is highest(high, 4). A window "
    "SHORTER than two of this chart's bars (the fact says so) is said to be too short for this chart, with the daily "
    "chart offered. \"N days in a row\" is a count of bars, not a window. Only words that name BARS (\"200 bars\", "
    "\"the 200 bar average\") are this chart's bars.\n")

#: ⭐⭐ (final delta of #3848, C1: SIMPLIFIED) the door hands FACTS, never a kind. Every round of per-word rules
#: (a period word after the length, anywhere in its clause, in its own phrase, the bare line) uncovered another
#: phrasing read the wrong way ("2 ATR above the 50 day" made the 50 a period: a 50-week line). The model reads the
#: words and decides window or period by `DAYS_ABOVE_A_DAY_RULE`; the door says only what each length spans here.
#: "N days in a row" / "straight" / "running" is a count of bars: no fact is handed for it
_COUNT_AFTER = re.compile(r"\s*(?:in\s+a\s+row|straight|running)\b", re.I)


def day_lengths_above_a_day(message: Any, chart: Any) -> Dict[str, Any]:
    """What a turn on a WEEKLY or MONTHLY chart is told about each length in days the member wrote, as one FACT row
    (never whether it is a window or an indicator's period: the model decides that by `DAYS_ABOVE_A_DAY_RULE`):
      * {days, bars, say}: about how many of this chart's bars it spans (`days` / 5, / 21), said with "about";
      * {days, too_short, say} when it is under one bar, or rounds to under `MIN_WINDOW_BARS`: no count is handed.
    A count ("3 days in a row") gets no row. {} on any other chart, on a chart that does not say its timeframe, and
    when no row is left."""
    from api.services import definition_conversation as dc   # noqa: PLC0415 -- the door imports this module
    raw = chart.get("tf") if isinstance(chart, Mapping) else None
    if raw is None or not str(raw).strip() or not isinstance(message, str):
        return {}
    tf = dc._chart_tf(chart)
    per = DAYS_PER_BAR.get(tf)
    if per is None:
        return {}
    unit = _UNIT[tf]
    lengths = set(dc.day_lengths(message))              # the door's own reading: 2 or more, never one given in bars
    rows, seen = [], set()
    for m in dc._DAY_LENGTH.finditer(message):
        n = int(m.group(1))
        if n not in lengths or n in seen or _COUNT_AFTER.match(message, m.end()):
            continue
        seen.add(n)
        bars = round(n / per)
        if n < per or bars < MIN_WINDOW_BARS:
            rows.append({"days": n, "too_short": True,
                         "say": f"shorter than {'one bar' if n < per else 'two bars'} of this chart (one {unit} is "
                                f"about {per} trading days): as a window, say so and offer the daily chart"})
            continue
        rows.append({"days": n, "bars": bars, "say": f"about {n} trading days = about {bars} {unit}ly bars"})
    return {"day_lengths_above_a_day": rows} if rows else {}


# ── F. an event in two steps; a cross in a zone ─────────────────────────────────────────────────────────────────────

EVENT_SHAPES_RULE = (
    "  AN EVENT IN TWO STEPS (\"above 27 then back below 26.5\", \"a reversal bulge\", \"dips under 20 and then "
    "crosses back above it\") is the bar of the SECOND step, and only when the first step came before it: "
    "crossUnder(x, 26.5) && offset 1 of barssince(x > 27, n) < N with the look-back N said in `assumptions` (or since "
    "the last mark: an accum that arms on the first step and fires and disarms on the second). Never x < 26.5 && "
    "highest(x, N) > 27: that marks EVERY bar under the level in the window, a state. Two levels the SAME way (\"a dot "
    "below 30, then below 20 a bigger dot\") are tiers of a state, not two steps.\n"
    "  A CROSS IN A ZONE (\"%K crosses %D below 20\", \"the fast line crosses the slow one above 80\"): the level says "
    "WHERE the cross happens, never which way. The cross is the one traders mean in that zone: under a LOW level "
    "(oversold) the first line crosses ABOVE the second, crossOver(k, d) && k < 20; over a HIGH level (overbought) it "
    "crosses BELOW, crossUnder(k, d) && k > 80. Say the direction, and which line must be in the zone, in "
    "`assumptions`, and offer the other direction in one sentence of `reply`. Against a LEVEL alone the words give the "
    "direction (\"crosses above 80\" is crossOver(x, 80), \"crosses below 20\" is crossUnder(x, 20)); against a line, "
    "\"crosses above the signal\" is crossOver(x, signal).\n")


# ── J. every condition the member lists ──────────────────────────────────────────────────────────────────────────────

LISTED_CONDITIONS_RULE = (
    "EVERY CONDITION THE MEMBER LISTS IS IN THE BUILD, each as written: a guard (\"high > low\", \"volume above zero\", "
    "\"no zero-range bars\"), a filter or a threshold. Never drop one because it looks redundant or another seems to "
    "imply it. A CANDLE-SHAPE TEST THAT MEASURES PARTS OF THE BAR (a lower wick at least 2x the body, an upper wick at "
    "most 10% of the range, a body under a third of the range) holds on a bar with NO range: open = high = low = close "
    "makes every part 0, and 0 >= 2 * 0. Add high > low to it and say so in `assumptions`, unless the member's shape "
    "counts a flat bar (a four-price doji). ")


# ── K. an edit that turns a state into an event (or back) under a two-colour reader ─────────────────────────────────

CONSUMERS_RULE = (
    "AN EDIT TO AN OUTPUT OTHER ELEMENTS READ: before you change an output's rule (set_output_tree, add_clause, "
    "remove_clause), list what reads it in <uct_indicator_data>: a fill coloured by it (another output's "
    "`presentation.fill.when`), a line coloured by it (`presentation.colorRule.when`), a candle or background colour on "
    "it (its own `presentation.paints`; `own: false` paints a SECOND colour on every bar it is false), its marker and "
    "an alert on it. Update each one to the new rule, or keep it on purpose, and say which in `reply`. A state made an "
    "event (true on one bar) under a two-colour fill or paint paints the second colour on every other bar: give that "
    "element one colour (the other bars unpainted), or keep the old state as an output of its own for it. ")

#: at most this many changed outputs, and readers of each, are said (the reply has a length)
_MAX_CHANGED = 3
_MAX_READERS = 4
_LABEL_MAX = 40
_CHANNEL_WORDS = {"barcolor": "the candle colour", "bgcolor": "the background colour"}
_JOIN_OPS = {"and": "&&", "or": "||"}


def _label(o: Optional[Mapping[str, Any]], key: Any = None) -> str:
    lab = o.get("label") if isinstance(o, Mapping) else None
    lab = lab.get("untrusted_text") if isinstance(lab, Mapping) else lab
    said = " ".join(str(lab).split()) if isinstance(lab, str) and lab.strip() else str(key or (o or {}).get("key") or "")
    return said[:_LABEL_MAX]


def _join(words: List[str]) -> str:
    return words[0] if len(words) == 1 else ", ".join(words[:-1]) + " and " + words[-1]


def clause_output(clause: Any) -> Optional[str]:
    """The output a clause id names ("bull#1" -> "bull"): `remove_clause` carries the clause, never the output."""
    return str(clause).split("#", 1)[0] if isinstance(clause, str) and "#" in clause else None


def _op_output(o: Mapping[str, Any]) -> Any:
    return clause_output(o.get("clause")) if o.get("op") == "remove_clause" else o.get("output")


def _without_clause(tree: Any, clause: str) -> Any:
    """``tree`` with the clause at ``clause``'s path taken out of its && / || chain (`slots.js::clausesOfTree`: the
    path walks the chain's own operator, and a chain left with one argument is that argument). None when the path
    names no clause of it."""
    path = clause.split("#", 1)[1] if "#" in clause else ""
    try:
        segs = [int(s) for s in path.split(".")] if path and path != "root" else []
    except ValueError:
        return None
    if not segs or not isinstance(tree, Mapping) or tree.get("name") not in ("&&", "||"):
        return None
    work = copy.deepcopy(dict(tree))
    trail = [work]
    node = work
    for s in segs[:-1]:
        args = node.get("args") if isinstance(node, Mapping) else None
        if not isinstance(args, list) or s >= len(args) or args[s].get("name") != tree["name"]:
            return None
        node = args[s]
        trail.append(node)
    args = node.get("args") if isinstance(node, Mapping) else None
    if not isinstance(args, list) or segs[-1] >= len(args):
        return None
    del args[segs[-1]]
    if len(args) != 1:
        return work
    if len(trail) == 1:
        return args[0]
    trail[-2]["args"][segs[-2]] = args[0]
    return work


def _new_tree(o: Mapping[str, Any], old: Any) -> Any:
    """The tree an output holds after this op: a new tree, a clause joined on, or a clause taken out."""
    name = o.get("op")
    if name == "set_output_tree":
        return o.get("tree")
    if name == "add_clause" and o.get("join") in _JOIN_OPS and isinstance(old, Mapping):
        return {"type": "op", "name": _JOIN_OPS[o["join"]], "args": [old, o.get("tree")]}
    if name == "remove_clause" and isinstance(o.get("clause"), str):
        return _without_clause(old, o["clause"])
    return None


def _settings(envelope: Mapping[str, Any], view: Any) -> Dict[str, float]:
    """Every setting a tree may read, at its default: the view's own (`memberInputs`), then this change's
    (`definition_conversation._input_defaults`), as `check_event_words` reads them."""
    from api.services import definition_conversation as dc   # noqa: PLC0415
    d = (view or {}).get("definition") if isinstance(view, Mapping) else None
    out: Dict[str, float] = {}
    for i in ((d or {}).get("memberInputs") or []) if isinstance(d, Mapping) else []:
        if (isinstance(i, Mapping) and isinstance(i.get("key"), str) and isinstance(i.get("default"), (int, float))
                and not isinstance(i.get("default"), bool)):
            out[i["key"]] = float(i["default"])
    return {**out, **dc._input_defaults(envelope)}


def _kind(tree: Any, key: str, authored: Mapping[str, Any], settings: Mapping[str, float]) -> Optional[bool]:
    """True a state, False an event, None when it cannot be told (not a yes/no, or not readable on plain bars)."""
    from api.services import definition_conversation as dc   # noqa: PLC0415
    if not isinstance(tree, Mapping) or not dc._is_condition_tree(tree):
        return None
    try:
        whole = dc._inline_refs(tree, key, authored, dc._formula_names() | frozenset(settings), (), [0])
        return dc.reads_as_state(whole, dict(settings))
    except Exception:                                  # noqa: BLE001 -- unread is no kind
        return None


def _handled(ops: List[Mapping[str, Any]]) -> set:
    """What this change itself settles: (kind, output[, channel]) for each element an op of it sets or removes."""
    out: set = set()
    for o in ops:
        name, key = o.get("op"), _op_output(o)
        if name in ("set_fill", "remove_fill"):
            out.add(("fill", key))
        elif name in ("set_color_rule", "set_color_states"):
            out.add(("colour", key))
            if o.get("channel"):
                out.add(("paint", None, o.get("channel")))
        elif name in ("set_paint", "remove_paint"):
            out.add(("paint", key, o.get("channel")))
        elif name == "remove_output":
            out.add(("gone", key))
    return out


def consumers(envelope: Mapping[str, Any], view: Any) -> List[Tuple[str, List[str]]]:
    """(the output's label, [the visible two-colour elements that read it by its key and that this change left as they
    were]) for each output already on the chart whose rule this change rewrites FROM A STATE INTO AN EVENT
    (`reads_as_state` of the old tree against the new, settings at their defaults): the documented failure, where the
    second colour then paints nearly every bar. The readers: a fill coloured by it, a line coloured by it, a candle or
    background colour on it in two colours; a hidden reader draws nothing and is never one. A helper column (re-derived
    from its owner) is never a rewritten output. [] when there is nothing to say. Never raises."""
    try:
        d = (view or {}).get("definition") if isinstance(view, Mapping) else None
        outs = [o for o in ((d or {}).get("outputs") or []) if isinstance(o, Mapping) and isinstance(o.get("key"), str)]
        by_key = {o["key"]: o for o in outs}
        ops = [o for o in (envelope.get("ops") or []) if isinstance(o, Mapping)]
        trees = {k: o.get("tree") for k, o in by_key.items() if isinstance(o.get("tree"), Mapping)}
        changed: Dict[str, Any] = {}
        for o in ops:
            key = _op_output(o)
            if key not in by_key or by_key[key].get("role"):
                continue
            new = _new_tree(o, changed.get(key, trees.get(key)))
            if isinstance(new, Mapping):
                changed[key] = new
        if not changed:
            return []
        done = _handled(ops)
        authored = {**trees, **changed}
        settings = _settings(envelope, view)
        found = []
        for x, new in list(changed.items())[:_MAX_CHANGED]:
            # only a state made an event (an identical tree, or one of the same kind, flips nothing)
            if not (_kind(trees.get(x), x, trees, settings) is True and _kind(new, x, authored, settings) is False):
                continue
            reads: List[str] = []
            for o in outs:
                k = o["key"]
                pres = o.get("presentation") if isinstance(o.get("presentation"), Mapping) else {}
                if k == x or o.get("role") or ("gone", k) in done or pres.get("hidden"):
                    continue
                fill = pres.get("fill") if isinstance(pres.get("fill"), Mapping) else {}
                if fill.get("when") == x and ("fill", k) not in done:
                    reads.append(f"the fill between {_label(o)} and {_label(by_key.get(fill.get('with')), fill.get('with'))}")
                rule = pres.get("colorRule") if isinstance(pres.get("colorRule"), Mapping) else {}
                if rule.get("rule") == "condition" and rule.get("when") == x and ("colour", k) not in done:
                    reads.append(f"the colour of {_label(o)}")
            # a paint in ONE colour follows it as the member asked; a SECOND colour paints every bar it is false
            own = by_key[x].get("presentation") if isinstance(by_key[x].get("presentation"), Mapping) else {}
            for p in own.get("paints") or []:
                ch = p.get("channel") if isinstance(p, Mapping) else None
                if (ch in _CHANNEL_WORDS and not p.get("own") and ("paint", x, ch) not in done
                        and ("paint", None, ch) not in done):
                    reads.append(_CHANNEL_WORDS[ch] + " in two colours")
            if reads:
                found.append((_label(by_key[x]), reads[:_MAX_READERS]))
        return found
    except Exception:                                  # noqa: BLE001 -- a read-back never costs the turn
        return []


def consumer_lines(envelope: Mapping[str, Any], view: Any) -> List[str]:
    """The member's sentence for each of `consumers`: the output is now an event, and the two-colour elements reading
    it were left as they were. [] when there is nothing to say."""
    lines = []
    for label, reads in consumers(envelope, view):
        one = len(reads) == 1
        lines.append(f"\"{label}\" is now an event (true on single bars, not runs); {_join(reads)} "
                     f"{'was' if one else 'were'} left as {'it was' if one else 'they were'}, so a second colour there "
                     "now covers nearly every bar.")
    return lines


# ── I. a named formula that follows one form of several ─────────────────────────────────────────────────────────────

NAMED_FORM_RULE = (
    "this checked formula follows ONE form of the indicator and other references describe another (`form`): say in "
    "`reply`, in a few words, the form and scale it is drawn in, so the member never reads its numbers as the other "
    "form's")


def named_form(e: Mapping[str, Any]) -> Dict[str, Any]:
    """`{form, form_rule}` for a library entry that follows a graded capture whose form other references describe
    differently (`named_indicators.follows_a_capture`); {} for every other entry, and for a member's VARIANT of one
    (its own component changed: it is never described as the captured form)."""
    from api.services import named_indicators            # noqa: PLC0415
    if e.get("variant"):
        return {}
    follows = named_indicators.follows_a_capture(e)
    if not follows:
        return {}
    return {"form": f"{follows['what']}. {follows['others']}", "form_rule": NAMED_FORM_RULE}
