"""⭐⭐ (2026-12-03, the frontier evaluation set and the sealed variety set) HOW A FORMULA IS COMPOSED FROM THE WORDS.

Six classes of wrong build or dishonest reply, each fixed as a RULE the assistant is given (with the door's own facts
beside it where the door can work them out) and, where the door can see it structurally, a read-back line. No new
gate: a per-word gate over-reaches both ways, and each of these has a correct build the door must never refuse.

  E. A LENGTH IN DAYS ON A WEEKLY OR MONTHLY CHART IS SETTLED BY ITS UNIT. "The 200 day average on the weekly chart"
     was answered with a question (200 weekly bars, or the 200-day?). The member named days. A formula never reads a
     timeframe below the chart's, so the build is the same span in this chart's bars, said as such
     (`DAYS_ABOVE_A_DAY_RULE`; the door works the count out: `day_lengths_above_a_day`).
  F. AN EVENT IN TWO STEPS, AND A CROSS IN A ZONE (`EVENT_SHAPES_RULE`). "Above 27 then back below 26.5" was built as
     every bar under 26.5 within a window (a state); "%K crosses %D below 20" as K crossing DOWN through D. The level of
     a zone says where the cross happens, never which way.
  J. EVERY CONDITION THE MEMBER LISTS IS BUILT, and a candle-shape test that measures parts of the bar holds a bar
     with no range out (`LISTED_CONDITIONS_RULE`): every part of a flat bar is 0, so 0 >= 2 * 0 marked it.
  K. AN EDIT TO AN OUTPUT OTHER ELEMENTS READ (`CONSUMERS_RULE`, `consumer_lines`). A follow-up rewrote a hidden
     helper's rule from a state to an event while the two-colour paint reading it was left as it was, so its second
     colour painted every other bar, and the reply named only the helper. The assistant is told to list and settle
     each reader; the door says which visible elements read the changed output and were left as they were.
  I. A NAMED FORMULA THAT FOLLOWS ONE FORM OF SEVERAL (`NAMED_FORM_RULE`): TRIX is built as 10,000 x the one-bar
     change of a triple EMA of the log of price (the captured built-in, graded equal); the reply never said so, and
     the published pages describe a percent change about a hundredth of that size.
  H2. A UCT READ MEASURES ITS OWN WINDOW (`data_catalogue.WINDOW_RULE`, in the catalogue every lane carries).

Standard library only at import (the door module is imported lazily inside the functions that need it).
"""
from __future__ import annotations

from typing import Any, Dict, List, Mapping, Optional, Tuple

# ── E. a length in days on a weekly or monthly chart ────────────────────────────────────────────────────────────────

#: trading days in one bar of a chart above a day (a week is 5 sessions, a month about 21)
DAYS_PER_BAR: Mapping[str, int] = {"W": 5, "M": 21}
_UNIT = {"W": "week", "M": "month"}

DAYS_ABOVE_A_DAY_RULE = (
    "  ON A WEEKLY OR MONTHLY CHART A LENGTH IN DAYS IS SETTLED BY ITS UNIT (\"the 200 day average on the weekly "
    "chart\", \"a 50 day high\"): the member named days, so never ask whether they meant this chart's bars or days. A "
    "formula never reads a timeframe below the chart's, so build the same span in THIS chart's bars: "
    "`uct_language_notes.day_lengths_above_a_day` gives each length in them (a week is 5 trading days, a month about "
    "21: the 200 day average on a weekly chart is sma(close, 40)). Name it for what it is (\"40-week SMA, the weekly "
    "equivalent of the 200-day\"), say the equivalence in `assumptions`, and never call it the N-bar line. Only words "
    "that name BARS (\"200 bars\", \"the 200 bar average\") are this chart's bars.\n")


def day_lengths_above_a_day(message: Any, chart: Any) -> Dict[str, Any]:
    """What a turn on a WEEKLY or MONTHLY chart is told about the lengths in days the member wrote: each one with the
    count of this chart's bars that spans it (`days` / 5 on a weekly chart, / 21 on a monthly one, at least 1) and the
    words for it. {} on any other chart, on a chart that does not say its timeframe, and when no length is in days."""
    from api.services import definition_conversation as dc   # noqa: PLC0415 -- the door imports this module
    raw = chart.get("tf") if isinstance(chart, Mapping) else None
    if raw is None or not str(raw).strip():
        return {}
    tf = dc._chart_tf(chart)
    per = DAYS_PER_BAR.get(tf)
    if per is None:
        return {}
    unit = _UNIT[tf]
    rows = []
    for n in dc.day_lengths(message):
        bars = max(1, round(n / per))
        exact = bars * per == n
        rows.append({"days": n, "bars": bars,
                     "say": f"{bars} {unit}{'' if bars == 1 else 's'}, "
                            f"{'the same span as' if exact else 'about'} {n} trading days"})
    return {"day_lengths_above_a_day": rows} if rows else {}


# ── F. an event in two steps; a cross in a zone ─────────────────────────────────────────────────────────────────────

EVENT_SHAPES_RULE = (
    "  AN EVENT IN TWO STEPS (\"above 27 then back below 26.5\", \"a reversal bulge\", \"dips under 20 and then "
    "crosses back above it\") is the bar of the SECOND step, and only when the first step came before it: "
    "crossUnder(x, 26.5) && offset 1 of barssince(x > 27, n) < N with the look-back N said in `assumptions` (or since "
    "the last mark: an accum that arms on the first step and fires and disarms on the second). Never x < 26.5 && "
    "highest(x, N) > 27: that marks EVERY bar under the level in the window, a state.\n"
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
    "makes every part 0, and 0 >= 2 * 0. Add high > low to it and say so in `assumptions`. ")


# ── K. an edit to an output other elements read ──────────────────────────────────────────────────────────────────────

CONSUMERS_RULE = (
    "AN EDIT TO AN OUTPUT OTHER ELEMENTS READ: before you change an output's rule (set_output_tree, add_clause, "
    "remove_clause), list what reads it in <uct_indicator_data>: a fill coloured by it (another output's "
    "`presentation.fill.when`), a line coloured by it (`presentation.colorRule.when`), a candle or background colour on "
    "it (its own `presentation.paints`; `own: false` paints a SECOND colour on every bar it is false), its marker, an "
    "alert on it, and every other output whose formula holds its old formula. Update each one to the new rule, or keep "
    "it on purpose, and say which in `reply`. A state made an event (true on one bar) under a two-colour fill or paint "
    "paints the second colour on every other bar: give that element one colour (the other bars unpainted), or keep the "
    "old state as an output of its own for it. ")

#: the ops that rewrite which bars an output holds (a set_slot moves a number of it, never its shape)
_RULE_OPS = frozenset({"set_output_tree", "add_clause", "remove_clause"})
#: at most this many changed outputs, and readers of each, are said (the reply has a length)
_MAX_CHANGED = 3
_MAX_READERS = 4
_LABEL_MAX = 40
_CHANNEL_WORDS = {"barcolor": "the candle colour", "bgcolor": "the background colour"}


def _label(o: Optional[Mapping[str, Any]], key: Any = None) -> str:
    lab = o.get("label") if isinstance(o, Mapping) else None
    lab = lab.get("untrusted_text") if isinstance(lab, Mapping) else lab
    said = " ".join(str(lab).split()) if isinstance(lab, str) and lab.strip() else str(key or (o or {}).get("key") or "")
    return said[:_LABEL_MAX]


def _join(words: List[str]) -> str:
    return words[0] if len(words) == 1 else ", ".join(words[:-1]) + " and " + words[-1]


def _holds(tree: Any, part: Any) -> bool:
    """Does ``tree`` hold ``part`` as a whole subtree (an output written with another's formula inside it)?"""
    if tree == part:
        return True
    if isinstance(tree, Mapping):
        return any(_holds(a, part) for a in tree.get("args") or [])
    return False


def _handled(ops: List[Mapping[str, Any]]) -> set:
    """What this change itself settles: (kind, output[, channel]) for each element an op of it sets or removes."""
    out: set = set()
    for o in ops:
        name, key = o.get("op"), o.get("output")
        if name in ("set_fill", "remove_fill"):
            out.add(("fill", key))
        elif name in ("set_color_rule", "set_color_states"):
            out.add(("colour", key))
            if o.get("channel"):
                out.add(("paint", None, o.get("channel")))
        elif name in ("set_paint", "remove_paint"):
            out.add(("paint", key, o.get("channel")))
        elif name in ("request_alert", "cancel_request"):
            out.add(("alert", key))
        elif name in _RULE_OPS:
            out.add(("tree", key))
        elif name == "remove_output":
            out.add(("gone", key))
    return out


def consumers(envelope: Mapping[str, Any], view: Any) -> List[Tuple[str, List[str], List[str]]]:
    """(the changed output's label, [the visible elements that read it BY ITS KEY and that this change left as they
    were], [the other outputs whose formula still holds its OLD formula]) for each output already on the chart whose
    rule this change rewrites (`_RULE_OPS`). Only what the view shows is judged; a helper column (a colour rule's or a
    cloud's own, re-derived from its owner) is never one. [] when there is nothing to say. Never raises."""
    try:
        d = (view or {}).get("definition") if isinstance(view, Mapping) else None
        outs = [o for o in ((d or {}).get("outputs") or []) if isinstance(o, Mapping) and isinstance(o.get("key"), str)]
        by_key = {o["key"]: o for o in outs}
        ops = [o for o in (envelope.get("ops") or []) if isinstance(o, Mapping)]
        changed: List[str] = []
        for o in ops:
            key = o.get("output")
            if (o.get("op") in _RULE_OPS and key in by_key and not by_key[key].get("role") and key not in changed):
                changed.append(key)
        if not changed:
            return []
        done = _handled(ops)
        req = (view or {}).get("requests") if isinstance(view, Mapping) else None
        alerted = {r.get("plotKey") for r in ((req or {}).get("alerts") or []) if isinstance(r, Mapping)} \
            if isinstance(req, Mapping) else set()
        found = []
        for x in changed[:_MAX_CHANGED]:
            reads: List[str] = []
            stale: List[str] = []
            for o in outs:
                k = o["key"]
                if k == x or o.get("role") or ("gone", k) in done:
                    continue
                pres = o.get("presentation") if isinstance(o.get("presentation"), Mapping) else {}
                fill = pres.get("fill") if isinstance(pres.get("fill"), Mapping) else {}
                if fill.get("when") == x and ("fill", k) not in done:
                    reads.append(f"the fill between {_label(o)} and {_label(by_key.get(fill.get('with')), fill.get('with'))}")
                rule = pres.get("colorRule") if isinstance(pres.get("colorRule"), Mapping) else {}
                if rule.get("rule") == "condition" and rule.get("when") == x and ("colour", k) not in done:
                    reads.append(f"the colour of {_label(o)}")
                old = by_key[x].get("tree")
                if (isinstance(old, Mapping) and old.get("type") in ("op", "call") and ("tree", k) not in done
                        and _holds(o.get("tree"), old)):
                    stale.append(_label(o))
            own = by_key[x].get("presentation") if isinstance(by_key[x].get("presentation"), Mapping) else {}
            # a paint in ONE colour, and the output's own markers, follow it as the member asked; a SECOND colour
            # paints every bar it is false, which a state made an event turns into nearly every bar
            for p in own.get("paints") or []:
                ch = p.get("channel") if isinstance(p, Mapping) else None
                if (ch in _CHANNEL_WORDS and not p.get("own") and ("paint", x, ch) not in done
                        and ("paint", None, ch) not in done):
                    reads.append(_CHANNEL_WORDS[ch] + " in two colours")
            if x in alerted and ("alert", x) not in done:
                reads.append("its alert")
            if reads or stale:
                found.append((_label(by_key[x]), reads[:_MAX_READERS], stale[:_MAX_READERS]))
        return found
    except Exception:                                  # noqa: BLE001 -- a read-back never costs the turn
        return []


def consumer_lines(envelope: Mapping[str, Any], view: Any) -> List[str]:
    """The member's sentences for `consumers`: what reads each rewritten output and was left as it was (so it now
    follows the new rule), and which outputs still hold its old rule. [] when there is nothing to say."""
    lines = []
    for label, reads, stale in consumers(envelope, view):
        if reads:
            lines.append(f"The new rule for \"{label}\" also drives {_join(reads)}, left as "
                         f"{'it was' if len(reads) == 1 else 'they were'}.")
        if stale:
            lines.append(f"{_join([f'"{s}"' for s in stale])} still {'uses' if len(stale) == 1 else 'use'} the old "
                         f"rule for \"{label}\".")
    return lines


# ── I. a named formula that follows one form of several ─────────────────────────────────────────────────────────────

NAMED_FORM_RULE = (
    "this checked formula follows ONE form of the indicator and others differ (`form`): say in `reply`, in a few "
    "words, which form and scale it is drawn in (TRIX here is 10,000 x the one-bar change of a triple EMA of the log "
    "of price, not a percent), so the member never reads its numbers as the other form's")


def named_form(e: Mapping[str, Any]) -> Dict[str, Any]:
    """`{form, form_rule}` for a library entry that follows a graded capture whose form other references describe
    differently (`named_indicators.follows_a_capture`); {} for every other entry."""
    from api.services import named_indicators            # noqa: PLC0415
    follows = named_indicators.follows_a_capture(e)
    if not follows:
        return {}
    return {"form": f"{follows['what']}. {follows['others']}", "form_rule": NAMED_FORM_RULE}
