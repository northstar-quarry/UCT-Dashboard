"""(2026-12-25, rig grades on level asks: "which line is the stop?", "the levels carry no price") LEVEL LINES CARRY A
NAME AND A PRICE AT THEIR RIGHT END, riding a self-check repair the turn makes anyway, never a call of its own.

A build asked for levels (an entry, a stop, a target, support and resistance) drew them with ``bar.line`` on the price
chart as flat lines reaching the newest bar, with no label at any of them and no ``legend: true`` value: a member sees
two or more coloured lines and cannot tell which is which or read its price. On the stored rig builds since #6165 the
shape stood on capability-N086 (23 builds), N155 (4), N110 (1) and others; the builds of the same asks that label each
line ("Entry 349.50") were not graded down for it.

THE FACT (`check`, kept in the verdict's facts under `FACT` through `door_in_view.with_fact`, from the run the door
already made; no model call): at least `LEVELS_MIN` and at most `LEVELS_MAX` distinct prices of flat ``bar.line``
drawings standing after the last bar on the price chart, each reaching the newest bar (or carried right) and more than
one bar long in the bars (a one-bar stub, carried right or not, is never counted: a label at its end would sit on top of
it and hide it; `door_short_line` and `door_short_line_mend` own stubs), with no standing label at any of those prices.

THE FINDING (`finding`, `repair_note`) NEVER STARTS A CALL (2026-12-27, Rework 3; the last drive of #6480: as a finding
of its own it started a repair in 5 of 8 turns, about 20 s each, for no gain in grade). It only RIDES ALONG
(`also_note`, as `door_short_line.also_note` does) when the self-check is already sending the program back for another
finding (`script_js_conversation.js_turn`): the same one call is asked for a ``bar.label`` at each line's right end, in
the line's colour, reading its name and price, leaving the lines as drawn. No repair: no call, no sentence. None when:
* the member's words, this turn or before, ask for no labels or text (`NO_LABEL_WORDS`), or ask for no level (`ASKED`);
* the program declares a ``legend: true`` value or the run stands a label at any line's price (it labels them already).

If the repair does not land, nothing is said. Kill switch ``DOOR_LEVEL_LABELS=off``: no fact, no note. Route tag
(`definition_conversation.JS_STEP_FLAGS`): ``level_labels_repaired`` (the note rode a repair). Never raises.

THE DRAFT'S REPLY IS KEPT (`kept_reply`, 2026-12-27; the re-drive of #6480 read every repair's call record): the repair
answer always writes a new reply, and in all six repaired builds it rewrote 3 to 6 of the draft's sentences while the
program gained only its labels; one moved the levels sentence under the fold. Where the repaired program differs from
the draft's only by added ``bar.label`` calls (`only_labels_added`), it ships with the draft's reply, which still says
what it draws. Since the repair is now for another finding, "only" means the label calls are the SOLE difference: a
repair whose program changed anywhere else (the other finding's fix) keeps its own reply, and so does one whose other
finding was in the draft's reply (`REPLY_FOUND`: the fix may be the reply itself). Route tag ``level_labels_reply_kept``;
``DOOR_LEVEL_LABELS_REPLY=off``: the repair's reply, as before.
"""
from __future__ import annotations

import difflib
import logging
import math
import os
import re
from collections import Counter
from typing import Any, Dict, Iterable, List, Mapping, Optional

logger = logging.getLogger(__name__)

ENV = "DOOR_LEVEL_LABELS"
REPLY_ENV = "DOOR_LEVEL_LABELS_REPLY"
FACT = "level_lines"
CODE = "level-lines-unlabelled"
REPAIRED = "level_labels_repaired"
REPLY_KEPT = "level_labels_reply_kept"
LEVELS_MIN = 2
LEVELS_MAX = 6
#: a label stands at a line's price when it is within this share of the price (a label sits on, above or below it)
AT_PRICE = 0.004

#: the member asked for levels
ASKED = re.compile(
    r"\b(?:levels?|entry|entries|stops?|stop[- ]loss|targets?|take[- ]profit|support|resistance|pivots?|ceiling|floor|"
    r"thresholds?|triggers?|breakout (?:price|line)|buy point|risk)\b", re.I)
#: ...or asked for no label, no text, a clean chart
NO_LABEL_WORDS = re.compile(
    r"\b(?:no|without|skip|remove|drop|hide|don'?t (?:want|need|add|show))\s+(?:the\s+|any\s+)?(?:price\s+)?"
    r"(?:labels?|text|tags?|names?|prices?)\b|\bunlabell?ed\b|\blines? only\b|\bjust the lines?\b", re.I)
_LEGEND_VALUE = re.compile(r"\blegend\s*:\s*true\b")

#: (2026-12-27, re-drive of #6480: one build's labels, text-only and nudged right with offsetX, were cut off at the
#: chart's edge) a label with a body at the newest bar is one the chart makes room for (`labelRoom.js`); bare text is not
REPAIR = ("At the newest bar add one bar.label "
          "per line, style 'left' with no offsetX so it shows whole, in the line's own colour reading its name and its "
          "price (\"Stop 41.20\"), drawn once so the labels are not repeated across history; leave the lines as drawn.")
#: findings read from the draft's REPLY, not its program (`door_self_verify.offered_parts`): a repair carrying one may
#: fix it in the reply alone, so that repair's reply is never swapped for the draft's
REPLY_FOUND = ("part-offered",)


def on() -> bool:
    try:
        return (os.environ.get(ENV) or "on").strip().lower() not in ("0", "off", "false", "no")
    except Exception:                                  # noqa: BLE001
        return True


def _words(message: Any, earlier: Iterable[Any] = ()) -> str:
    return " ".join(str(t) for t in [message, *list(earlier or [])] if isinstance(t, str))


def _num(v: Any) -> Optional[float]:
    return float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) else None


def check(drawings: Any, meta: Any, newest: Any) -> Optional[Dict[str, Any]]:
    """THE FACT: ``{"levels": [price, ...]}`` (sorted) for a run that stands `LEVELS_MIN`..`LEVELS_MAX` unlabelled flat
    level lines on the price chart reaching bar ``newest``; None otherwise or on any doubt. Never raises."""
    try:
        if not on() or not isinstance(drawings, Mapping) or _num(newest) is None:
            return None
        from api.services import door_in_view as div
        rows = drawings.get(div.STAND)
        if not isinstance(rows, list):
            return None
        price_pane = isinstance(meta, Mapping) and meta.get("pane") == "price"
        levels: List[float] = []
        labels: List[float] = []
        for r in rows:
            if not isinstance(r, Mapping) or not isinstance(r.get("g"), (list, tuple)) or len(r["g"]) != 4:
                continue
            x1, y1, x2, y2 = (_num(v) for v in r["g"])
            if r.get("k") == "label" and y1 is not None:
                labels.append(y1)
            if r.get("k") != "line" or None in (x1, y1, x2, y2) or y1 != y2 or not (price_pane or r.get("p")):
                continue
            reaches = max(x1, x2) >= float(newest) - 1 or r.get("e") in ("right", "both")
            if reaches and abs(x2 - x1) > 1:           # a one-bar stub, carried right or not, is hidden by a label
                levels.append(round(y1, 6))
        levels = sorted(set(levels))
        if not LEVELS_MIN <= len(levels) <= LEVELS_MAX:
            return None
        if any(abs(y - p) <= AT_PRICE * max(abs(p), 1e-9) for p in levels for y in labels):
            return None                                # it labels them already
        return {"levels": levels}
    except Exception:                                  # noqa: BLE001 -- a fact that cannot be read is not used
        logger.debug("[level-labels] no fact", exc_info=True)
        return None


def with_fact(facts: Any, drawings: Any, meta: Any, bars: Any) -> Any:
    """``facts`` with this run's fact under `FACT` (and without an earlier run's). Never raises."""
    try:
        out = {k: v for k, v in dict(facts).items() if k != FACT}
        n = len(bars) if isinstance(bars, (list, tuple)) else None
        got = check(drawings, meta, n - 1 if n else None)
        return {**out, FACT: got} if got else out
    except Exception:                                  # noqa: BLE001
        return facts


def finding(facts: Any, source: Any, message: Any, earlier: Iterable[Any] = ()) -> Optional[Dict[str, Any]]:
    """``{"code", "levels"}`` where the fact holds, the member asked for levels and not for no labels, and the program
    shows no ``legend: true`` value; None otherwise. Never raises."""
    try:
        if not on() or not isinstance(facts, Mapping) or not isinstance(facts.get(FACT), Mapping):
            return None
        words = _words(message, earlier)
        if not ASKED.search(words) or NO_LABEL_WORDS.search(words):
            return None
        if not isinstance(source, str) or _LEGEND_VALUE.search(source):
            return None
        levels = [float(y) for y in facts[FACT].get("levels") or []]
        return {"code": CODE, "levels": levels} if len(levels) >= LEVELS_MIN else None
    except Exception:                                  # noqa: BLE001
        return None


def repair_note(found: Any) -> Optional[str]:
    """The note for `finding`, naming each line by its price, for the end of another repair's note. None for none."""
    try:
        if not isinstance(found, Mapping) or found.get("code") != CODE or len(found.get("levels") or []) < LEVELS_MIN:
            return None
        from api.services import door_in_view as div
        prices = [div.price(float(y)) for y in found["levels"]]
        listed = ", ".join(prices[:-1]) + " and " + prices[-1]
        return (f"[js:level-labels] Its level lines at {listed} carry no name or price where they end, so none can be "
                f"told apart. {REPAIR}")
    except Exception:                                  # noqa: BLE001
        return None


def also_note(note: Any, facts: Any, source: Any, message: Any, earlier: Iterable[Any] = (), trace: Any = None) -> Any:
    """The self-check's one repair note with this finding's note after it, where the finding holds (`REPAIRED` in the
    trace): it rides a call made for another finding and never makes one. ``note`` as it was otherwise. Never raises."""
    try:
        also = repair_note(finding(facts, source, message, earlier))
        if not also or not isinstance(note, str) or not note.strip():
            return note
        if isinstance(trace, dict):
            trace[REPAIRED] = True
        return f"{note} {also}"
    except Exception:                                  # noqa: BLE001
        return note


# ── the draft's reply, kept when the repair only added labels ──────────────────────────────────────────────────────
#: a ``bar.label(`` call (not ``foo.bar.label(``)
_LABEL_CALL = re.compile(r"(?<![\w.$])bar\s*\.\s*label\s*\(")
#: a line (as tokens) that only names one helper arrow function (no comma, no second statement): moved to sit before
#: the labels that use it, it does the same thing wherever it stands in the block
_ARROW_HELPER = re.compile(r"^const \w+ = (?:\w+|\( [\w ,]* \)) = > [^,;]*$")


def reply_on() -> bool:
    try:
        return (os.environ.get(REPLY_ENV) or "on").strip().lower() not in ("0", "off", "false", "no")
    except Exception:                                  # noqa: BLE001
        return True


def _tokens(text: str) -> str:
    return " ".join(re.findall(r"\w+|\S", text))


def _close(src: str, at: int) -> Optional[int]:
    """The index of the ``)`` closing the ``(`` at ``at``, over strings and template text; None when unread."""
    depth, i, n = 0, at, len(src)
    while i < n:
        c = src[i]
        if c in "'\"`":
            j = i + 1
            while j < n and src[j] != c:
                j += 2 if src[j] == "\\" else 1
            if j >= n:
                return None
            i = j
        elif c in "([{":
            depth += 1
        elif c in ")]}":
            depth -= 1
            if depth == 0:
                return i if c == ")" else None
        i += 1
    return None


def _cut_labels(src: str) -> Optional[tuple]:
    """``(src without its bar.label(...) calls, [each call as tokens])``; a ``;`` right after a call goes with it.
    None when a call cannot be read to its end."""
    out: List[str] = []
    calls: List[str] = []
    i = 0
    for m in _LABEL_CALL.finditer(src):
        if m.start() < i:
            return None                                # a label call inside another's arguments
        end = _close(src, m.end() - 1)
        if end is None:
            return None
        out.append(src[i:m.start()])
        calls.append(_tokens(src[m.start():end + 1]))
        semi = re.match(r"[ \t]*;", src[end + 1:])
        i = end + 1 + (semi.end() if semi else 0)
    out.append(src[i:])
    return "".join(out), calls


def only_labels_added(draft: Any, repaired: Any) -> bool:
    """Does ``repaired`` differ from ``draft`` ONLY by added ``bar.label`` calls? Both are read as tokens (spacing and
    line breaks aside): every label call of the draft is still there, word for word, at least one is new, and with the
    label calls taken out the two programs are the same lines in the same order, but for a helper arrow function moved
    (`_ARROW_HELPER`: the labels' number format, declared before them). Any other change (an input, an output, a line's
    end, a table row, a rule) is False. Never raises."""
    try:
        if not isinstance(draft, str) or not isinstance(repaired, str):
            return False
        a, b = _cut_labels(draft), _cut_labels(repaired)
        if a is None or b is None or len(b[1]) <= len(a[1]) or Counter(a[1]) - Counter(b[1]):
            return False
        la = [t for t in (_tokens(x) for x in a[0].splitlines()) if t]
        lb = [t for t in (_tokens(x) for x in b[0].splitlines()) if t]
        if la == lb:
            return True
        gone: List[str] = []
        new: List[str] = []
        for op, i1, i2, j1, j2 in difflib.SequenceMatcher(None, la, lb, autojunk=False).get_opcodes():
            if op != "equal":
                gone += la[i1:i2]
                new += lb[j1:j2]
        return Counter(gone) == Counter(new) and all(_ARROW_HELPER.match(x) for x in gone)
    except Exception:                                  # noqa: BLE001 -- not read: not only labels
        return False


def kept_reply(draft: Any, source: Any, reply: Any, trace: Any) -> Any:
    """``reply``, or the draft's reply where this turn's one repair carried this note (``trace[REPAIRED]``), none of the
    repair's other findings was read from the draft's reply (``trace["verify_repaired"]`` holds no `REPLY_FOUND` code),
    and its program ``source`` differs from the draft's ONLY by added labels (`only_labels_added`: the other finding's
    fix changed nothing). ``draft``: the turn's fallback, ``(answer, reply, source)`` as the repair was asked. Marks
    ``trace[REPLY_KEPT]``. Never raises."""
    try:
        if not (reply_on() and isinstance(trace, dict) and trace.get(REPAIRED) is True
                and isinstance(draft, (tuple, list)) and len(draft) == 3):
            return reply
        if any(c in REPLY_FOUND for c in trace.get("verify_repaired") or []):
            return reply
        said, was = draft[1], draft[2]
        if not isinstance(said, str) or not said.strip() or not only_labels_added(was, source):
            return reply
        trace[REPLY_KEPT] = True
        return said
    except Exception:                                  # noqa: BLE001
        return reply
