"""⭐⭐ (2026-12-23, rig drives of #5987 came back level twice: its sentence fired on the failing builds, and the graders
still failed them because the chart was still empty) ONE REPAIR FOR A BUILD WHOSE DRAWINGS ARE NOT IN THE FIRST VIEW,
only where a machine fact names the cause.

`door_in_view` says when nothing a build draws is on the bars a member sees on open. Read against the scripts, two of
the causes are the program's own doing and a writer can undo them:

* ``drawings-removed-on-break``: the program takes a drawing off with ``bar.remove`` when price breaks or crosses
  THAT SAME drawing (read off the source, `removes_on_break`), the run made at least `MADE_MIN` drawings, and fewer than
  `IN_VIEW_MIN` are on the chart's first view now. The writer obeyed the contract's old words for ``bar.remove``
  ("a level that broke"): a broken line deleted is a chart with nothing on it.
* ``level-latched-at-start``: a flat line or a box still standing on the first view whose anchor is in the first
  `LATCH_SHARE` of the bars the run read, at a price those bars traded at, and wholly off the prices on screen now
  (`door_in_view.price_band`, the one place that says which prices are on screen). A level taken from the first event
  in history and never replaced (a 1980s price under a chart trading in the hundreds).

"The rule is rare" is NEVER repaired: a strict rule whose newest drawing is months back is the member's rule, and
`door_in_view`'s sentence says where it is.

The facts are the check's own (`check`: the run that already ran, with the count of drawings it made from the
recorder `door_in_view.RECORDER_JS` keeps); no model call computes them. The repair is ONE call while one fits the turn
(`script_js_conversation.js_turn`, ``definition_conversation.another_call_fits("js_repair")``). If the repaired build
still holds the fact, it ships with the honest sentence (#5987's, or `said_line` where that one says nothing).

⛔ THE MEMBER'S OWN WORDS WIN (`asked_removal`, `asked_all_time`, the scope words in one place): a member who asked
for broken ones to go, or for an all-time level, gets neither finding.

``DOOR_IN_VIEW_REPAIR=off``: no fact, no finding, no repair, no sentence: the door as #5987 left it.

⭐⭐ (2026-12-25, rig ask capability N346: falling trendlines made 50 to 62 times on 1,500 daily bars, none of them on
the first view, on all 6 builds of that ask, each graded FAIL with "scroll back" said) A THIRD FINDING, with no cause
read off the code: ``none-in-view-many-made``. The run made at least `MANY_MADE` drawings, spread so that at least
`MANY_EXPECTED` of them would stand on the first view if they were spread evenly over the bars it read
(``made * first / bars``), and none is there. A rule that fires that often and has drawn nothing for half a year is the
program's doing (on N346 a line that price crossed while its swing was still being confirmed was thrown away, so nothing
recent survived). The rare rule is still never repaired: on the saved builds of 2026-12-24/25, every other build with
nothing in view made 16 drawings or fewer, at most 0.4 expected in view (a 1980s level made 8 or 16 times on 11,592 bars,
five rare events on 1,500). ONE repair note, in the same one call as the others; a repaired build still empty in view
keeps #5987's "scroll back" sentence. ``DOOR_NONE_IN_VIEW_REPAIR=off``: this finding only, as before."""
from __future__ import annotations

import logging
import math
import os
import re
from typing import Any, Dict, Iterable, List, Mapping, Optional, Sequence, Set

logger = logging.getLogger(__name__)

ENV = "DOOR_IN_VIEW_REPAIR"
#: the fact's key in a verdict's facts
FACT = "in_view_check"
REMOVED = "drawings-removed-on-break"
LATCHED = "level-latched-at-start"
MANY = "none-in-view-many-made"
#: (2026-12-25) the switch of `MANY` alone
MANY_ENV = "DOOR_NONE_IN_VIEW_REPAIR"
#: ⭐ the many-made finding needs a run that made at least this many drawings (the saved builds: 50 to 62 on the
#: failing ask, 16 at most on every other build with nothing in view)...
MANY_MADE = 20
#: ...that, spread evenly over the bars the run read, would put at least this many on the first view (the failing ask:
#: 4.2 to 5.2; every other build with nothing in view: 0.42 at most)
MANY_EXPECTED = 2.0
#: the removal finding needs a run that made at least this many drawings...
MADE_MIN = 3
#: ...and fewer than this many of them on the chart's first view now
IN_VIEW_MIN = 2
#: a level whose anchor is in this share of the first bars the run read was taken "at the start of history"
LATCH_SHARE = 0.05
#: ...on a run of at least this many bars (a shorter run has no "start" to speak of)
LATCH_BARS_MIN = 200
#: ...and its price is one the bars right after its anchor traded at (it was taken there, not moved there later)
LATCH_TAKEN_BARS = 3
#: at most this many latched levels are named
LATCHED_MAX = 2

# ------------------------------------------------------------------------------------------------ the scope words
#: ⭐⭐ THE ONE PLACE THE MEMBER'S SCOPE WORDS LIVE. Broken ones asked to go: neither repair says otherwise.
REMOVAL_WORDS = re.compile(
    r"\b(?:remov\w*|delet\w*|disappear\w*|vanish\w*|eras\w*|unbroken|"
    r"only\s+(?:the\s+)?(?:active|live|intact|valid|unbroken|current)\b)", re.I)
#: an all-time level asked for: a level from the start of history is what was asked
ALL_TIME_WORDS = re.compile(
    r"\b(?:all[- ]time|of all time|ever|first[- ]ever|since\s+(?:the\s+|its\s+)?(?:ipo|listing|inception|start|beginning)|"
    r"ipo|inception|(?:whole|entire|full|all)\s+(?:of\s+)?(?:the\s+|its\s+)?history)\b", re.I)


def on() -> bool:
    try:
        return (os.environ.get(ENV) or "on").strip().lower() not in ("0", "off", "false", "no")
    except Exception:                                  # noqa: BLE001
        return True


def many_on() -> bool:
    try:
        return on() and (os.environ.get(MANY_ENV) or "on").strip().lower() not in ("0", "off", "false", "no")
    except Exception:                                  # noqa: BLE001
        return True


def _many(got: Mapping[str, Any]) -> bool:
    """Did the run make many drawings, often enough that some would be on the first view, and is none there?"""
    made, bars, first = int(got.get("made") or 0), int(got.get("bars") or 0), int(got.get("first") or 0)
    return (made >= MANY_MADE and int(got.get("in_view") or 0) == 0 and bars > 0 and first > 0
            and made * first / bars >= MANY_EXPECTED)


def _words(message: Any, earlier: Iterable[Any] = ()) -> str:
    return " ".join(str(t) for t in [message, *list(earlier or [])] if isinstance(t, str))


def asked_removal(message: Any, earlier: Iterable[Any] = ()) -> bool:
    """Did the member ask for drawings to go (removed, deleted, gone when broken, only the unbroken ones)?"""
    return bool(REMOVAL_WORDS.search(_words(message, earlier)))


def asked_all_time(message: Any, earlier: Iterable[Any] = ()) -> bool:
    """Did the member ask for a level from all of history (all-time, ever, since the listing)?"""
    return bool(ALL_TIME_WORDS.search(_words(message, earlier)))


# --------------------------------------------------------------------------------- the program: removed on a break
_REMOVE = re.compile(r"\bbar\s*\.\s*remove\s*\(")
_IF = re.compile(r"\bif\s*\(")
_DRAW = re.compile(r"\bbar\s*\.\s*(?:line|box|label|polyline)\s*\(")
_ALIAS = re.compile(r"\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*([^;\n]+)")
_ROOT = re.compile(r"(?<![\w$.])([A-Za-z_$][\w$]*)")
#: a price the bar trades at, read by the program
_PRICE = re.compile(r"\bbar\s*\.\s*(?:close|high|low|open|hl2|hlc3|ohlc4)\b|\bbar\s*\.\s*past\s*\(\s*['\"](?:close|high|low|open)")
_COMPARE = re.compile(r"(?<![=!<>])(?:<=?|>=?)(?!=)")
#: a removal that makes room (the oldest of a list) is never a break
_MAKES_ROOM = re.compile(r"\.\s*(?:shift|pop|splice)\s*\(")
_STRINGS = re.compile(r"'(?:\\.|[^'\\])*'|\"(?:\\.|[^\"\\])*\"|`(?:\\.|[^`\\])*`")
_NOT_ROOTS = frozenset({"bar", "Math", "Number", "null", "undefined", "true", "false", "NaN", "Infinity", "const", "let",
                        "var", "return", "if", "else", "new", "typeof", "this", "of", "in"})


def _aliases(text: str) -> Dict[str, str]:
    out: Dict[str, str] = {}
    for m in _ALIAS.finditer(text):
        out.setdefault(m.group(1), m.group(2))
    return out


def _roots(expr: str, aliases: Mapping[str, str], depth: int = 2) -> Set[str]:
    """The names an expression is built from, a local followed to what it was set to (twice at most), ``bar`` and an
    alias of ``bar``'s (``const I = bar.input``) left out."""
    out: Set[str] = set()
    for name in _ROOT.findall(_STRINGS.sub(" ", expr)):
        if name in _NOT_ROOTS:
            continue
        if depth > 0 and name in aliases:
            got = _roots(aliases[name], aliases, depth - 1)
            if not got and re.search(r"\bbar\b", aliases[name]):
                continue                               # an alias of the bar's own reads
            out |= got or {name}
        else:
            out.add(name)
    return out


def _prices(expr: str, aliases: Mapping[str, str], depth: int = 2) -> bool:
    """Does an expression read a price of the bar (directly, or through a local set from one)?"""
    if _PRICE.search(expr):
        return True
    if depth <= 0:
        return False
    return any(_prices(aliases[n], aliases, depth - 1) for n in _ROOT.findall(_STRINGS.sub(" ", expr)) if n in aliases)


def _blocks(text: str) -> List[tuple]:
    """Each ``if (cond) body [else body]`` of the program: ``(cond, body_from, body_to, else_from, else_to)``."""
    from api.services import edit_keeps_rest as ekr
    out = []
    for m in _IF.finditer(text):
        paren = m.end() - 1
        end = ekr._close(text, paren)
        if end < 0:
            continue
        cond = text[paren + 1:end - 1]
        i = end
        while i < len(text) and text[i] in " \t\r\n":
            i += 1
        if i < len(text) and text[i] == "{":
            body_to = ekr._close(text, i)
        else:
            stops = [p for p in (text.find(";", i), text.find("\n", i)) if p >= 0]
            body_to = (min(stops) + 1) if stops else len(text)
        if body_to < 0:
            continue
        j = body_to
        while j < len(text) and text[j] in " \t\r\n;":
            j += 1
        else_from = else_to = -1
        if text.startswith("else", j) and not re.match(r"else\s+if\b", text[j:j + 12]):
            k = j + 4
            while k < len(text) and text[k] in " \t\r\n":
                k += 1
            if k < len(text) and text[k] == "{":
                else_from, else_to = k, ekr._close(text, k)
        out.append((cond, i, body_to, else_from, else_to))
    return out


def removes_on_break(source: Any) -> bool:
    """⭐⭐ Does the program take a drawing off when price breaks or crosses THAT drawing? A ``bar.remove(x)`` whose
    nearest enclosing ``if`` compares a price of the bar with a value built from the same names as ``x`` or as the
    drawing ``x`` names (``if (bar.close > l.hi) bar.remove(l.id)``). A removal that makes room (``.shift()``), one on a
    count, an index or a flag, and one whose condition reads no price, is not. Never raises."""
    try:
        if not isinstance(source, str) or "remove" not in source:
            return False
        from api.services import edit_keeps_rest as ekr
        text = ekr._uncomment(source)
        aliases = _aliases(text)
        blocks = _blocks(text)
        draws: Dict[str, List[str]] = {}
        for m in _DRAW.finditer(text):
            end = ekr._close(text, m.end() - 1)
            args = ekr._split(text[m.end():end - 1]) if end > 0 else []
            if args:
                draws.setdefault(re.sub(r"\s+", "", args[0]), []).extend(args[1:])
        for m in _REMOVE.finditer(text):
            end = ekr._close(text, m.end() - 1)
            if end < 0:
                continue
            arg = text[m.end():end - 1]
            if _MAKES_ROOM.search(arg):
                continue
            inside = [(b[1], b[0]) for b in blocks if b[1] <= m.start() < b[2]]
            inside += [(b[3], b[0]) for b in blocks if b[3] >= 0 and b[3] <= m.start() < b[4]]
            if not inside:
                continue
            cond = max(inside)[1]                      # the nearest enclosing condition
            if not (_COMPARE.search(cond) and _prices(cond, aliases)):
                continue
            mine = _roots(arg, aliases)
            for more in draws.get(re.sub(r"\s+", "", arg), []):
                mine |= _roots(more, aliases)
            if mine & _roots(cond, aliases):
                return True
        return False
    except Exception:                                  # noqa: BLE001 -- not read: no finding
        logger.debug("[in-view-repair] source not read", exc_info=True)
        return False


# ------------------------------------------------------------------------------------------------- the run's fact
def _num(v: Any) -> Optional[float]:
    return float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) else None


def check(tf: Any, bars: Sequence[Mapping[str, Any]], meta: Any, drawings: Any) -> Optional[Dict[str, Any]]:
    """⭐⭐ THE CHECK, from one run the door already made: ``{"made", "alive", "in_view", "first", "bars", "view_lo",
    "view_hi", "latched": [{"k", "x", "y", "on"}]}`` for a build that draws lines, boxes, labels or paths, else None.
    ``made``: drawings the run created (its recorder); ``in_view``: drawings alive after the last bar that reach the
    chart's first view (`door_in_view.sure`) at the prices on screen there (`door_in_view.price_band`). One the door
    cannot place for certain (its own pane, unknown prices) counts as in view. Never raises."""
    try:
        if not on() or not isinstance(meta, Mapping) or not isinstance(drawings, Mapping) or len(bars) < 30:
            return None
        from api.services import door_in_view as div
        from api.services import door_self_verify as dsv
        drew = drawings.get("drew") if isinstance(drawings.get("drew"), Mapping) else None
        made_by = (drew or {}).get("made") if drew else None
        rows = drawings.get(div.STAND)
        if not isinstance(made_by, Mapping) or not isinstance(rows, list):
            return None
        made = sum(int(v) for k, v in made_by.items() if k in div.PLACED_KINDS and isinstance(v, int))
        placed = [r for r in rows if isinstance(r, Mapping) and r.get("k") in div.PLACED_KINDS]
        if not made and not placed:
            return None
        n = len(bars)
        first, last = max(0, n - div.sure(tf)), n - 1
        view = list(bars)[first:]
        on_price = meta.get("pane") == "price"
        reach = []
        for r in placed:
            _newest, span = div._reach(r, first, last + div.RIGHT_PAD_BARS)
            reach.append((r, span))
        band = div.price_band(view, [(*s, _r.get("k")) for _r, s in reach if s and (on_price or _r.get("p"))])
        if band is None:
            return None
        low, high, band_lo, band_hi = band
        in_view = 0
        for r, span in reach:
            if span == ():
                continue                               # not on the first view's bars
            if span is None or not (on_price or r.get("p")) or (span[1] >= band_lo and span[0] <= band_hi):
                in_view += 1
        latched: List[Dict[str, Any]] = []
        # ⭐ a level latched at the start BLOCKS newer ones (the first event, kept for good): where a line or a box on
        # the first view starts after the start of the run, the program does make newer levels, and an old one still
        # standing is the member's rule (an unbroken high from long ago), never latched
        newer = any(_anchor(r) is None or _anchor(r) > LATCH_SHARE * n
                    for r, span in reach if span and r.get("k") in ("line", "box"))
        if n >= LATCH_BARS_MIN and not newer:
            for r, span in reach:
                at = _latched(r, span, bars, band_lo, band_hi, on_price)
                if at is not None and len(latched) < LATCHED_MAX:
                    latched.append({"k": str(r.get("k")), "x": at[0], "y": at[1],
                                    "on": dsv._said_on(dsv.session_date(bars, at[0]), bars)})
        return {"made": made, "alive": len(placed), "in_view": in_view, "first": n - first, "bars": n,
                "tf": str(tf), "to": str(dsv.session_date(bars) or ""), "view_lo": low, "view_hi": high,
                "latched": latched}
    except Exception:                                  # noqa: BLE001 -- a fact that cannot be read is not used
        logger.debug("[in-view-repair] no check", exc_info=True)
        return None


def _anchor(row: Mapping[str, Any]) -> Optional[int]:
    """The first bar a line or a box stands on, or None."""
    g = row.get("g") or [None] * 4
    x1, x2 = _num(g[0]), _num(g[2])
    return None if x1 is None or x2 is None else int(min(x1, x2))


def _latched(row: Mapping[str, Any], span: Any, bars: Sequence[Mapping[str, Any]], band_lo: float, band_hi: float,
             on_price: bool) -> Optional[tuple]:
    """``(anchor bar, price)`` of a flat line or a box latched at the start of the run and off the prices on screen,
    else None."""
    if not span or not (on_price or row.get("p")) or row.get("k") not in ("line", "box"):
        return None
    g = row.get("g") or [None] * 4
    x1, y1, x2, y2 = (_num(v) for v in g)
    if x1 is None or x2 is None or y1 is None or y2 is None or row.get("e") in ("left", "both"):
        return None
    if row["k"] == "line" and y1 != y2:
        return None                                    # a sloped line is not a level
    anchor = int(min(x1, x2))
    if anchor < 0 or anchor > LATCH_SHARE * len(bars):
        return None
    if span[1] >= band_lo and span[0] <= band_hi:
        return None                                    # at the prices on screen
    near = list(bars)[anchor:anchor + LATCH_TAKEN_BARS]
    if not near:
        return None
    lo, hi = min(float(b["l"]) for b in near), max(float(b["h"]) for b in near)
    tol = 1e-9 * max(1.0, abs(hi))
    taken = [y for y in ((y1,) if row["k"] == "line" else (y1, y2)) if lo - tol <= y <= hi + tol]
    if not taken:
        return None                                    # not a price of the bars it starts on: set there later
    return anchor, taken[0]


def with_check(facts: Any, tf: Any, bars: Sequence[Mapping[str, Any]], meta: Any, drawings: Any) -> Any:
    """``facts`` with this run's check under `FACT` (and without an earlier run's). Never raises."""
    try:
        out = {k: v for k, v in dict(facts).items() if k != FACT}
        got = check(tf, bars, meta, drawings)
        return {**out, FACT: got} if got else out
    except Exception:                                  # noqa: BLE001
        return facts


def at_depth(facts: Any, tf: Any, deep: Any) -> Any:
    """⭐⭐ (capability M001: a level from the first gap of the 1980s, never broken, under a chart trading in the hundreds;
    the check's 1,500 bars began in 2020 and saw a level broken in 2024) the facts of the run AT THE CHART'S DEPTH
    (`door_chart_depth.at_depth`, adopted by the check where it reads the newest bars differently): what is in view, and
    this check, are that run's, as the member's chart is. ``facts`` as they were when switched off. Never raises."""
    try:
        if not on() or not isinstance(deep, Mapping) or not isinstance(deep.get("rows"), list):
            return facts
        from api.services import door_in_view as div
        return div.with_fact(facts, tf, deep["rows"], deep.get("meta"), deep.get("columns"), deep.get("drawings"))
    except Exception:                                  # noqa: BLE001
        return facts


# -------------------------------------------------------------------------------------------------- the findings
def findings(facts: Any, source: Any, message: Any, earlier: Iterable[Any] = ()) -> List[Dict[str, Any]]:
    """⭐⭐ THE TWO FINDINGS, each only where a machine fact names its cause (`REMOVED`, `LATCHED`). [] when switched
    off, when the member's own words asked for it (`asked_removal`, `asked_all_time`), or on any doubt. Never raises."""
    try:
        if not on() or not isinstance(facts, Mapping):
            return []
        got = facts.get(FACT)
        if not isinstance(got, Mapping):
            return []
        earlier = list(earlier or [])
        out: List[Dict[str, Any]] = []
        if (int(got.get("made") or 0) >= MADE_MIN and int(got.get("in_view") or 0) < IN_VIEW_MIN
                and removes_on_break(source) and not asked_removal(message, earlier)):
            out.append({"code": REMOVED, "made": int(got["made"]), "in_view": int(got.get("in_view") or 0)})
        elif many_on() and _many(got) and not asked_removal(message, earlier):   # (2026-12-25) no cause in the code
            out.append({"code": MANY, "made": int(got["made"])})
        if got.get("latched") and not asked_all_time(message, earlier):
            out.append({"code": LATCHED, "levels": list(got["latched"])})
        return out
    except Exception:                                  # noqa: BLE001
        return []


def _bars_words(got: Mapping[str, Any]) -> str:
    from api.services import door_self_verify as dsv
    return f"the newest {got.get('first')} {dsv.tf_word(str(got.get('tf') or 'D'))} bars"


def repair_note(facts: Any, found: Sequence[Mapping[str, Any]]) -> Optional[str]:
    """The ONE repair note for `findings`, naming the fact. None for none. Never raises."""
    try:
        got = facts.get(FACT) if isinstance(facts, Mapping) else None
        if not found or not isinstance(got, Mapping):
            return None
        from api.services import door_in_view as div
        parts = []
        for f in found:
            if f.get("code") == REMOVED:
                parts.append(
                    f"The program takes a drawing off with bar.remove when price breaks it: the run on the chart's bars "
                    f"made {f['made']} drawings and {'none' if not f['in_view'] else 'only ' + str(f['in_view'])} of "
                    f"them {'is' if f['in_view'] <= 1 else 'are'} on {_bars_words(got)}, so the chart "
                    "opens with nothing to see. End a broken line at its break bar and keep it there (draw it to that bar "
                    "and stop extending it; a dashed or grey style may mark it broken). Remove a drawing only if the member "
                    "asked for broken ones to disappear, or when the script replaces it.")
            elif f.get("code") == MANY:
                parts.append(
                    f"The run on the chart's bars made {f['made']} drawings and none of them is on {_bars_words(got)}, "
                    "so the chart opens with nothing to see, though the rule fires often. Find why nothing recent is "
                    "kept: a line or a level that price already crossed while the point it starts from was still being "
                    "confirmed must still be drawn (ending at the bar where price crossed it), never skipped or thrown "
                    "away, so that the newest bars show the rule's newest drawings. Keep every rule and number the "
                    "member gave, and change nothing else.")
            elif f.get("code") == LATCHED:
                levels = "; ".join(f"its {lv['k']} at {div.price(float(lv['y']))} was taken on {lv['on']}"
                                   for lv in f.get("levels") or [])
                parts.append(
                    f"A level was taken at the start of the history the chart reads and never replaced: {levels}. It "
                    f"sits off the price axis now ({_bars_words(got)} trade from {div.price(float(got['view_lo']))} to "
                    f"{div.price(float(got['view_hi']))}). Compute it from the window the member asked for, or let a "
                    "newer event replace it, not from the first bars of history.")
        return ("[js:in-view] " + " ".join(parts)) if parts else None
    except Exception:                                  # noqa: BLE001
        return None


def said_line(facts: Any, found: Sequence[Mapping[str, Any]]) -> Optional[str]:
    """The member's ONE sentence when a finding still holds and `door_in_view` says nothing of it, opening as the check's
    count lines do (`reply_claims.DOOR_LINE` knows it). None for none. Never raises."""
    try:
        got = facts.get(FACT) if isinstance(facts, Mapping) else None
        if not found or not isinstance(got, Mapping):
            return None
        from api.services import door_in_view as div
        from api.services import door_self_verify as dsv
        head = dsv._checked_on(got)
        codes = {f.get("code"): f for f in found}
        if LATCHED in codes:
            lv = (codes[LATCHED].get("levels") or [None])[0]
            if not lv or not lv.get("on"):
                return None
            side = "below" if float(lv["y"]) < float(got["view_lo"]) else "above"
            return (f"{head}its {lv['k']} at {div.price(float(lv['y']))} was set on {lv['on']}, at the start of these "
                    f"bars, and is {side} the prices on screen ({div.price(float(got['view_lo']))} to "
                    f"{div.price(float(got['view_hi']))}), {div.PRICE_ADVICE.replace('them', 'it')}.")
        f = codes.get(REMOVED)
        if f:
            shown = "none is" if not f["in_view"] else "only one is"
            return (f"{head}it takes each drawing off when price breaks it, so of the {f['made']} it drew {shown} on "
                    f"{_bars_words(got)}.")
        return None
    except Exception:                                  # noqa: BLE001
        return None


def with_said(said: Any, verdict: Any, source: Any, message: Any, earlier: Iterable[Any] = (),
              trace: Any = None) -> Any:
    """⭐ A finding that still holds on the build that ships is SAID: `door_in_view`'s sentence where it already stands
    in ``said``, else `said_line` after it. ``in_view_said`` in the trace either way. Never raises."""
    try:
        if not on() or not isinstance(said, str) or verdict is None or not getattr(verdict, "ran", False):
            return said
        facts = getattr(verdict, "facts", None) or {}
        found = findings(facts, source, message, earlier)
        if isinstance(trace, dict):                    # (2026-12-25) the many-made finding's own tags
            if any(f["code"] == MANY for f in found):
                trace["none_in_view_said"] = True
            elif MANY in (trace.get("in_view_repaired") or []):
                trace["none_in_view_repaired"] = True
        if not found:
            return said
        from api.services import door_in_view as div
        own = div.sentence(facts.get(div.FACT))
        if not (own and own in said):
            line = said_line(facts, found)
            if not line:
                return said
            if line not in said:
                said = f"{said} {line}".strip()
        if isinstance(trace, dict):
            trace["in_view_said"] = [f["code"] for f in found]
        return said
    except Exception:                                  # noqa: BLE001
        return said
