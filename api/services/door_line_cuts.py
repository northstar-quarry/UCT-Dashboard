"""⭐⭐ (2026-12-26, rig ask capability N346: every base sample failed, average 49 against 73) A LINE THE MEMBER SAID MUST
NEVER CUT A CANDLE IS CHECKED AGAINST EACH CANDLE'S HIGH (or low), with no model call.

The ask: trendlines over price that may not cut a candle, each kept until price breaks it. Three of the six stored builds
ended a line only on a CLOSE above it, so every wick above the line while the close stayed under it cut the line (19 or
20 bars over 9 lines on 1,500 daily bars), and the reply said so as if it were the member's rule.

The fact is read off the run the door's check already made (`door_in_view.with_fact`: the bars it read, and where each
drawing alive after the last bar stands, `door_in_view.placed`):

* a SLOPED ``line`` on the price chart (a flat level and a box are never judged), with an anchor ON a bar's high (a line
  over price) or ON its low (a line under price): one whose anchors are neither is not judged;
* each bar STRICTLY between its two ends (and along its extension when it is carried on) whose high is above the line
  (for a line under price: whose low is below it) by more than `TOLERANCE` of the line's price. The bar a line ends on is
  never counted: a line that ends where price breaks it is the member's rule.

The finding is gated on the MEMBER'S OWN WORDS (`asked_no_cut`, this turn and the ones before): the line must not cut,
cross or go through candles, bars, highs, lows or wicks. Where the member said the line ends on a CLOSE through it
(`asked_close_end`), a wick through it after its last pivot is what was asked and is never counted: only the bars
between its two points are (capability N768: no cut between its pivots, then a close ends it).

ONE repair note, carrying the count and one example (the newest cut: its day, the line's price there, that bar's high or
low), through the lane's one repair: it rides the self-check's or the in-view repair's call when one is made
(`also_note`), else it is a call of its own while one fits (`script_js_conversation.js_turn`). The build that ships is
checked again; if it still cuts, the reply says so in one plain sentence (`with_said`).

``DOOR_LINE_CUTS=off``: no fact, no finding, no repair, no sentence: the door as it was."""
from __future__ import annotations

import logging
import math
import os
import re
from typing import Any, Dict, Iterable, List, Mapping, Optional, Sequence

logger = logging.getLogger(__name__)

ENV = "DOOR_LINE_CUTS"
#: the fact's key in a verdict's facts
FACT = "line_cuts"
CODE = "line-cuts-candles"
#: the trace flags `definition_conversation.JS_STEP_FLAGS` names
REPAIRED = "line_cuts_repaired"
SAID = "line_cuts_said"
#: ⭐ A BAR CUTS A LINE when its high is above the line (its low below it) by more than this share of the line's price.
#: Read off the six stored builds of N346, rerun on the rig's AAPL daily bars (1,500): a bar ON a line (its own pivot)
#: sits within 0.0043% of it, and the smallest wick through a line was 0.025% of its price (median 0.3% to 0.4%, largest
#: 1.2%). 1e-4 (0.01%, a cent on a $100 stock) is between the two: float noise and a touch are not a cut.
TOLERANCE = 1e-4
#: an anchor is ON a bar's high (low) when it is within this share of it: a line taken from the bar's own price
ANCHOR_TOLERANCE = 1e-6
#: past this many bars tested in all, nothing is judged (the run's positions are kept for 2,500 drawings at most)
WORK_MAX = 400_000

# ------------------------------------------------------------------------------------------------ the member's words
_NEG = r"(?:never|not|no|without|don'?t|doesn'?t|mustn'?t|shouldn'?t|cannot|can'?t|won'?t|avoid\w*)"
_VERB = (r"(?:cut\w*|cross\w*|pierc\w*|slic\w*|intersect\w*|touch\w*|"
         r"(?:go|goes|going|pass|passes|passing|run|runs|running|cut|cuts|cutting)\s+(?:through|across))")
_OBJ = r"(?:candles?|candlesticks?|bars?|highs?|lows?|wicks?|bod(?:y|ies)|prices?)"
#: ⭐⭐ THE MEMBER SAID A LINE MUST NOT CUT A CANDLE: "never cutting through a candle", "without crossing any bars",
#: "no candle cuts it", "a line no wick goes through"
NO_CUT_WORDS = re.compile(
    rf"\b{_NEG}\b(?:\W+\w+){{0,3}}?\W+{_VERB}(?:\W+\w+){{0,3}}?\W+{_OBJ}\b|"
    rf"\b{_NEG}\W+(?:\w+\W+){{0,2}}?{_OBJ}\W+(?:\w+\W+){{0,2}}?{_VERB}\b", re.I)
#: ⭐⭐ ...UNLESS THE MEMBER SAID IT ENDS ON A CLOSE: "until a close breaks it", "retire it on a close above",
#: "when price closes through it". Then a wick through it is the member's own rule.
CLOSE_END_WORDS = re.compile(
    r"\bclos(?:e|es|ed|ing)\b(?:\W+\w+){0,2}?\W+(?:above|below|through|beyond|over|under|past|across|"
    r"break\w*|broke|cross\w*)\b|\b(?:daily|candle|bar)\s+close\b|\bon\s+(?:a|the)\s+close\b", re.I)


def on() -> bool:
    try:
        return (os.environ.get(ENV) or "on").strip().lower() not in ("0", "off", "false", "no")
    except Exception:                                  # noqa: BLE001
        return True


def _words(message: Any, earlier: Iterable[Any] = ()) -> str:
    from api.services import door_in_view_repair
    return door_in_view_repair._words(message, earlier)


def asked_no_cut(message: Any, earlier: Iterable[Any] = ()) -> bool:
    """Did the member say a line must not cut, cross or go through candles (bars, highs, lows, wicks)?"""
    return bool(NO_CUT_WORDS.search(_words(message, earlier)))


def asked_close_end(message: Any, earlier: Iterable[Any] = ()) -> bool:
    """Did the member say a line ends on a CLOSE through it?"""
    return bool(CLOSE_END_WORDS.search(_words(message, earlier)))


# ------------------------------------------------------------------------------------------------------ the fact
def _num(v: Any) -> Optional[float]:
    return float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) else None


def _side(bars: Sequence[Mapping[str, Any]], x: float, y: float) -> Optional[str]:
    """"over" when the point is ON bar ``x``'s high, "under" when on its low, else None."""
    if x != int(x) or not 0 <= int(x) < len(bars):
        return None
    b = bars[int(x)]
    h, lo = _num(b.get("h")), _num(b.get("l"))
    tol = ANCHOR_TOLERANCE * max(1e-9, abs(y))
    if h is not None and abs(y - h) <= tol:
        return "over"
    if lo is not None and abs(y - lo) <= tol:
        return "under"
    return None


def _cuts(bars: Sequence[Mapping[str, Any]], row: Mapping[str, Any]) -> Optional[Dict[str, Any]]:
    """``{"side", "bars": [(bar, line price, high or low, between), ...]}`` for one sloped line anchored on a high or a
    low, or None when it is not judged. ``between``: the bar is before the newest bar whose high (low) the line passes
    through, its last pivot: a line carried on bar by bar after its second point has no other mark of where it is."""
    g = row.get("g")
    if row.get("k") != "line" or not isinstance(g, (list, tuple)) or len(g) != 4:
        return None
    x1, y1, x2, y2 = (_num(v) for v in g)
    if x1 is None or y1 is None or x2 is None or y2 is None or x1 == x2 or y1 == y2:
        return None                                    # a flat level, or a vertical stroke: never judged
    if x1 > x2:
        x1, y1, x2, y2 = x2, y2, x1, y1
    side = _side(bars, x1, y1) or _side(bars, x2, y2)
    if side is None:
        return None
    slope = (y2 - y1) / (x2 - x1)
    n, ext = len(bars), row.get("e")
    lo_i = 0 if ext in ("left", "both") else int(math.floor(x1)) + 1
    hi_i = n - 1 if ext in ("right", "both") else int(math.ceil(x2)) - 1
    key = "h" if side == "over" else "l"
    out = []
    pivot = int(x1)
    for i in range(max(0, lo_i), min(n - 1, hi_i) + 1):
        if i in (x1, x2):
            continue                                   # an anchor, and the bar a line ends on
        v = y1 + slope * (i - x1)
        p = _num(bars[i].get(key))
        if p is None:
            continue
        if x1 < i <= x2 and abs(p - v) <= ANCHOR_TOLERANCE * max(1e-9, abs(v)):
            pivot = i                                  # the line passes through this bar's own high (low)
        tol = TOLERANCE * abs(v)
        if (side == "over" and p > v + tol) or (side == "under" and p < v - tol):
            out.append((i, v, p))
    if _side(bars, x2, y2) == side:
        pivot = int(x2)
    return {"side": side, "bars": [(i, v, p, i < pivot) for i, v, p in out]}


def _summary(bars: Sequence[Mapping[str, Any]], hit: Sequence[tuple]) -> Optional[Dict[str, Any]]:
    """``{"cuts", "cut_lines", "side", "at", "on", "y", "p"}`` for ``(side, line number, cut)`` rows; None for none.
    ``at`` / ``on`` / ``y`` / ``p``: the newest cut (its bar, its day, the line's price there, that bar's high or low)."""
    if not hit:
        return None
    from api.services import door_self_verify as dsv
    side, _n, (at, y, p, _between) = max(hit, key=lambda h: h[2][0])
    return {"cuts": len(hit), "cut_lines": len({h[1] for h in hit}), "side": side, "at": at,
            "on": dsv._said_on(dsv.session_date(bars, at), bars), "y": round(y, 6), "p": round(p, 6)}


def check(bars: Sequence[Mapping[str, Any]], meta: Any, drawings: Any) -> Optional[Dict[str, Any]]:
    """⭐⭐ THE FACT, from one run the door already made: ``{"lines", "all": summary, "between": summary | None, "bars",
    "to"}`` when at least one judged line is cut by a bar, else None. ``all`` counts every bar the line crosses (but its
    two ends); ``between`` only those before its last pivot (`_cuts`), for a member who said it ends on a close. A summary
    is `_summary`'s. Never raises."""
    try:
        if not on() or not isinstance(meta, Mapping) or not isinstance(drawings, Mapping) or len(bars) < 2:
            return None
        from api.services import door_in_view as div
        rows = drawings.get(div.STAND)
        if not isinstance(rows, list):
            return None
        on_price = meta.get("pane") == "price"
        lines = [r for r in rows if isinstance(r, Mapping) and r.get("k") == "line" and (on_price or r.get("p"))]
        if not lines or len(lines) * len(bars) > WORK_MAX:
            return None
        judged = [c for c in (_cuts(bars, r) for r in lines) if c is not None]
        hit = [(c["side"], n, b) for n, c in enumerate(judged) for b in c["bars"]]
        every = _summary(bars, hit)
        if every is None:
            return None
        from api.services import door_self_verify as dsv
        return {"lines": len(judged), "all": every, "between": _summary(bars, [h for h in hit if h[2][3]]),
                "bars": len(bars), "to": str(dsv.session_date(bars) or "")}
    except Exception:                                  # noqa: BLE001 -- a fact that cannot be read is not used
        logger.debug("[line-cuts] no fact", exc_info=True)
        return None


def with_fact(facts: Any, tf: Any, bars: Sequence[Mapping[str, Any]], meta: Any, drawings: Any) -> Any:
    """``facts`` with this run's fact under `FACT` (and without an earlier run's). Never raises."""
    try:
        out = {k: v for k, v in dict(facts).items() if k != FACT}
        got = check(bars, meta, drawings)
        if got:
            got["tf"] = str(tf)
        return {**out, FACT: got} if got else out
    except Exception:                                  # noqa: BLE001
        return facts


# --------------------------------------------------------------------------------------------------- the finding
def finding(facts: Any, message: Any, earlier: Iterable[Any] = ()) -> Optional[Dict[str, Any]]:
    """⭐⭐ THE FINDING, where the member said a line must not cut a candle: every bar that crosses a line, or, where the
    member also said a line ends on a CLOSE through it, only the bars between its two points (a wick after them is the
    member's own rule). None when switched off, when no such bar is left, on any doubt, or for any other ask. Never
    raises."""
    try:
        if not on() or not isinstance(facts, Mapping):
            return None
        got = facts.get(FACT)
        if not isinstance(got, Mapping) or not asked_no_cut(message, earlier):
            return None
        part = got.get("between" if asked_close_end(message, earlier) else "all")
        if not isinstance(part, Mapping) or not part.get("cuts") or not part.get("on"):
            return None
        return {"code": CODE, **{k: part[k] for k in ("cuts", "cut_lines", "side", "on", "y", "p")},
                **{k: got[k] for k in ("lines", "bars", "tf", "to") if k in got}}
    except Exception:                                  # noqa: BLE001
        return None


def _example(found: Mapping[str, Any]) -> str:
    from api.services import door_in_view as div
    which = "high" if found.get("side") == "over" else "low"
    return f"on {found['on']} a line is at {div.price(float(found['y']))} and that bar's {which} is {div.price(float(found['p']))}"


def repair_note(found: Any) -> Optional[str]:
    """The ONE repair note for `finding`, with the count and one example. None for none. Never raises."""
    try:
        if not isinstance(found, Mapping) or found.get("code") != CODE or not found.get("cuts"):
            return None
        over = found.get("side") == "over"
        which, part = ("high", "above") if over else ("low", "below")
        n = int(found["cuts"])
        return (f"[js:line-cuts] The member said no line may cut through a candle, and on the run over the chart's "
                f"bars {n} {'bar' if n == 1 else 'bars'} between a line's two ends {'has its' if n == 1 else 'have their'} "
                f"{which} {part} the line ({_example(found)}). Test each bar's {which}, never its close: end a line on "
                f"the first bar whose {which} crosses it, and never draw one that a {which} between its two points "
                "crosses. Keep every other rule, number and setting the member gave, and change nothing else.")
    except Exception:                                  # noqa: BLE001
        return None


def said_line(found: Any) -> Optional[str]:
    """The member's ONE plain sentence for a finding still holding on the build that ships, opening as the check's count
    lines do (`reply_claims.DOOR_LINE` knows "On the last N daily bars,"). None for none. Never raises."""
    try:
        if not isinstance(found, Mapping) or found.get("code") != CODE or not found.get("cuts"):
            return None
        from api.services import door_self_verify as dsv
        n = int(found["cuts"])
        return (f"{dsv._checked_on(found)}{n} {'candle crosses' if n == 1 else 'candles cross'} its lines, though "
                f"you asked that no line cut a candle: {_example(found)}.")
    except Exception:                                  # noqa: BLE001
        return None


def also_note(note: Any, facts: Any, message: Any, earlier: Iterable[Any] = (), trace: Any = None) -> Any:
    """⭐ The turn's one repair note with this finding's note after it, where the finding holds (``line_cuts_repaired``
    in the trace): the same one call says both. ``note`` as it was otherwise. Never raises."""
    try:
        also = repair_note(finding(facts, message, earlier))
        if not also or not isinstance(note, str) or also in note:
            return note
        if isinstance(trace, dict):
            trace[REPAIRED] = True
        return f"{note} {also}"
    except Exception:                                  # noqa: BLE001
        return note


def with_said(said: Any, verdict: Any, message: Any, earlier: Iterable[Any] = (), trace: Any = None) -> Any:
    """⭐ A finding that still holds on the build that ships is SAID, once, whether or not a repair was tried
    (``line_cuts_said`` in the trace). Never raises."""
    try:
        if not on() or not isinstance(said, str) or verdict is None or not getattr(verdict, "ran", False):
            return said
        line = said_line(finding(getattr(verdict, "facts", None) or {}, message, earlier))
        if not line or line in said:
            return said
        if isinstance(trace, dict):
            trace[SAID] = True
        return f"{said} {line}".strip()
    except Exception:                                  # noqa: BLE001
        return said
