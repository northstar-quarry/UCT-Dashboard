"""⭐⭐ (2026-12-24, the first intraday-only baseline: 12 asks on a 5-minute chart in its extended-hours view) A READOUT
DRAWN ONLY ON THE NEWEST BAR THAT THE NEWEST BAR NEVER REACHES.

A build drew a label "on the newest bar" inside ``if (bar.isLast) ...`` and, earlier in `compute`, returned on every bar
outside the regular session. On a chart whose newest bar is an after-hours bar (19:55), the program returned before it
reached that line, so the label was never drawn. The self-check passed: it counts drawings BY KIND, and the build's other
labels (one per session, at its lines) were there. The reply described the missing label.

This module answers one question from the run the check already made, with no model call: a drawing the program makes
ONLY on the newest bar, with an id written out in the source, is it on the chart at the end of the run? Only when

  * the call is guarded by ``if (<bar>.isLast)`` and nothing else (no ``&&``, no condition around it inside the block):
    an unconditional readout, never a signal that may simply not have occurred (`last_bar_drawings`);
  * the chart is intraday and its newest bar is outside the regular session (`ffseed.is_rth_bar`);
  * the run on the chart's bars leaves no drawing with that id (`alive_ids`, from `script_server_lane.run`);
  * and the SAME program on the same bars cut at the last regular-session bar DOES leave it: the cause is proved to be the
    newest bar's session, not a warm-up, a read with no value or a rule of the member's;

the fact ``last_bar_unseen`` is kept. It gets ONE repair through the turn's existing single repair while a call fits
(`script_js_conversation.js_turn`, ``another_call_fits("js_repair")``), naming the drawing and the plain reason. A build
that ships still holding the fact (no call fitted, another finding took the one repair, or the repair did not move it)
says so in one plain sentence (`with_said`). Never a second repair.

``DOOR_LAST_BAR_DRAWING=off``: no ids kept, no fact, no repair, no sentence. Deterministic. Never raises."""
from __future__ import annotations

import os
import re
from typing import Any, Callable, Dict, List, Mapping, Optional, Sequence, Tuple

ENV = "DOOR_LAST_BAR_DRAWING"
#: the fact's key in a verdict's facts
FACT = "last_bar_unseen"
#: the repair note's tag
TAG = "[js:last-bar]"
#: the drawing calls of the JavaScript lane (`script_lane_contract.md`) and the member's word for each
KIND_WORDS = {"label": "label", "line": "line", "box": "box", "table": "table", "polyline": "path"}
#: a run leaving more drawings than this keeps no ids: nothing is said of what it cannot list whole
IDS_MAX = 2000
#: the cut run needs at least this many bars to say anything (the check's own floor, `door_self_verify`)
CUT_MIN_BARS = 30

_PARAM = re.compile(r"\bcompute\s*(?::\s*function\s*)?\(\s*([A-Za-z_$][\w$]*)\s*\)")
_COMMENT = re.compile(r"//[^\n]*|/\*.*?\*/", re.S)
_OPENS_CONTROL = re.compile(r"(?:if|for|while|switch|else|do|return)\b")


def on() -> bool:
    try:
        return (os.environ.get(ENV) or "on").strip().lower() not in ("0", "off", "false", "no")
    except Exception:                                  # noqa: BLE001
        return True


# ------------------------------------------------------------------------------------------------ the source

def _block_end(s: str, i: int) -> int:
    """The index of the ``}`` that closes the ``{`` at ``i`` (strings skipped), or -1."""
    depth, quote = 0, None
    j = i
    while j < len(s):
        c = s[j]
        if quote:
            if c == "\\":
                j += 2
                continue
            if c == quote:
                quote = None
        elif c in "'\"`":
            quote = c
        elif c == "{":
            depth += 1
        elif c == "}":
            depth -= 1
            if depth == 0:
                return j
        j += 1
    return -1


def _top_level(body: str) -> str:
    """``body`` with everything inside its own nested braces blanked: what runs whenever the block runs."""
    out, depth = [], 0
    for c in body:
        if c == "}":
            depth -= 1
        out.append(c if depth == 0 else " ")
        if c == "{":
            depth += 1
    return "".join(out)


def last_bar_drawings(source: Any) -> List[Tuple[str, str]]:
    """``[(kind, id)]``: the drawings the program makes on the newest bar and on no condition but that, each with its id
    written out as a string: ``if (bar.isLast) bar.label('pct', ...)``, or such a call at the top level of an
    ``if (bar.isLast) { ... }`` block. A call behind any other condition (``&&``, ``?``, an ``if`` or a loop inside the
    block) is not one: it may simply not occur. [] on any doubt. Never raises."""
    try:
        if not isinstance(source, str) or "isLast" not in source:
            return []
        s = _COMMENT.sub(lambda m: " " * len(m.group(0)), source)
        m = _PARAM.search(s)
        if not m:
            return []
        p = re.escape(m.group(1))
        guard = re.compile(r"\bif\s*\(\s*" + p + r"\s*\.\s*isLast\s*\)\s*")
        call = re.compile(p + r"\s*\.\s*(" + "|".join(KIND_WORDS) + r")\s*\(\s*(['\"])([^'\"\\\n]{1,40})\2\s*[,)]")
        out: List[Tuple[str, str]] = []
        for g in guard.finditer(s):
            at = g.end()
            if s[at:at + 1] == "{":
                end = _block_end(s, at)
                if end < 0:
                    continue
                statements = re.split(r"[;\n]", _top_level(s[at + 1:end]))
            else:
                statements = re.split(r"[;\n]", s[at:], maxsplit=1)[:1]
            for st in statements:
                st = st.strip()
                if _OPENS_CONTROL.match(st):
                    continue
                c = call.match(st)
                if c:
                    out.append((c.group(1), c.group(3)))
        return list(dict.fromkeys(out))
    except Exception:                                  # noqa: BLE001
        return []


# ------------------------------------------------------------------------------------------------ the run

def alive_ids(drawings: Any) -> Optional[List[str]]:
    """The ids of the drawings alive after a check's run (`script_server_lane.run`), for this check only: None outside
    the door's own check (`door_in_view.watching`), switched off, or past `IDS_MAX`. Never raises."""
    try:
        from api.services import door_in_view
        if not on() or not door_in_view.watching() or not isinstance(drawings, list) or len(drawings) > IDS_MAX:
            return None
        return sorted({str(d.get("id")) for d in drawings if isinstance(d, Mapping) and d.get("id") is not None})
    except Exception:                                  # noqa: BLE001
        return None


def _et_clock(t: Any) -> Optional[str]:
    try:
        from api.services import ffseed
        return ffseed._et(int(t)).strftime("%H:%M")
    except Exception:                                  # noqa: BLE001
        return None


def check(source: Any, tf: Any, bars: Sequence[Mapping[str, Any]], drawings: Any,
          rerun: Callable[[List[Mapping[str, Any]]], Any]) -> Optional[Dict[str, Any]]:
    """The fact, or None. ``drawings``: the run's drawing facts (with ``ids``); ``rerun(bars)``: the same program run on
    other bars, as the check runs it. The cut run is made only when a newest-bar drawing is missing. Never raises."""
    try:
        if not on() or not str(tf or "").isdigit() or not bars:
            return None
        wanted = last_bar_drawings(source)
        if not wanted:
            return None
        ids = drawings.get("ids") if isinstance(drawings, Mapping) else None
        if not isinstance(ids, list):
            return None
        missing = [(k, i) for k, i in wanted if i not in set(ids)]
        if not missing:
            return None
        from api.services import ffseed
        newest = bars[-1].get("t")
        if ffseed.is_rth_bar(int(newest)):
            return None                                # the cause is not the newest bar's session: nothing said
        last = max((n for n, b in enumerate(bars) if ffseed.is_rth_bar(int(b.get("t")))), default=-1)
        if last + 1 < CUT_MIN_BARS:
            return None
        cut = (rerun(list(bars[:last + 1])) or {}).get("drawings")
        cut_ids = cut.get("ids") if isinstance(cut, Mapping) else None
        if not isinstance(cut_ids, list):
            return None
        proved = [(k, i) for k, i in missing if i in set(cut_ids)]
        if not proved:
            return None                                # not drawn on a session bar either: not this cause
        return {"drawings": [{"k": k, "id": i} for k, i in proved], "newest": _et_clock(newest),
                "session_last": _et_clock(bars[last].get("t"))}
    except Exception:                                  # noqa: BLE001 -- no fact: nothing is said
        return None


def with_fact(facts: Any, source: Any, tf: Any, bars: Sequence[Mapping[str, Any]], drawings: Any,
              rerun: Callable[[List[Mapping[str, Any]]], Any]) -> Any:
    """``facts`` with `FACT` when `check` holds one; ``facts`` as they were otherwise. Never raises."""
    try:
        got = check(source, tf, bars, drawings, rerun)
        return {**facts, FACT: got} if got and isinstance(facts, Mapping) else facts
    except Exception:                                  # noqa: BLE001
        return facts


# ------------------------------------------------------------------------------------------------ the words

def _fact(facts: Any) -> Optional[Mapping[str, Any]]:
    got = facts.get(FACT) if on() and isinstance(facts, Mapping) else None
    return got if isinstance(got, Mapping) and got.get("drawings") else None


def findings(facts: Any) -> List[Dict[str, Any]]:
    """``[{"code": "last-bar-unseen", "drawings": [...]}]`` when the fact holds, else []. Never raises."""
    try:
        got = _fact(facts)
        return [{"code": "last-bar-unseen", "drawings": list(got["drawings"])}] if got else []
    except Exception:                                  # noqa: BLE001
        return []


def _kinds(got: Mapping[str, Any]) -> List[str]:
    return list(dict.fromkeys(KIND_WORDS.get(str(d.get("k")), "drawing") for d in got["drawings"]))


def _listed(words: Sequence[str]) -> str:
    return words[0] if len(words) == 1 else ", ".join(words[:-1]) + " and " + words[-1]


def repair_note(facts: Any) -> Optional[str]:
    """The ONE repair note: which drawing, and the plain reason the newest bar never reaches it. None for none."""
    try:
        got = _fact(facts)
        if not got:
            return None
        calls = ", ".join(f"`{d['k']}('{d['id']}', ...)`" for d in got["drawings"])
        return (f"{TAG} The program draws {calls} only on the newest bar (`if (bar.isLast)`), and on this chart that "
                f"never happens: the chart's newest bar, {got.get('newest')} ET, is outside the regular session, and the "
                f"program returns before that line on such bars (on the same bars ending at the last regular-session "
                f"bar, {got.get('session_last')} ET, it is drawn). Draw it on the newest bar whatever its session: make "
                "the newest-bar drawing before any early return for out-of-session bars, from values kept in bar.state "
                "on the session's bars. Keep every other read, setting and drawing exactly as written, and say in `reply` "
                "where it shows.")
    except Exception:                                  # noqa: BLE001
        return None


def said_line(facts: Any) -> Optional[str]:
    """The member's ONE sentence for a build that ships with the fact, opening as the check's count lines do
    (`reply_claims.DOOR_LINE` knows "On the last N <timeframe> bars,"). None for none. Never raises."""
    try:
        got = _fact(facts)
        if not got or not facts.get("tf"):
            return None
        from api.services import door_self_verify as dsv
        kinds = _kinds(got)
        one = len(got["drawings"]) == 1
        return (f"{dsv._checked_on(facts)}the {_listed(kinds)} it draws on the newest bar "
                f"{'is' if one else 'are'} not on the chart: that bar ({got.get('newest')} ET) is outside the regular "
                f"session, and the script stops before drawing {'it' if one else 'them'} there.")
    except Exception:                                  # noqa: BLE001
        return None


def with_said(said: Any, verdict: Any, trace: Any = None) -> Any:
    """``said`` with `said_line` added when the build that ships holds the fact (``last_bar_said`` in the trace).
    Never raises."""
    try:
        if not isinstance(said, str) or verdict is None or not getattr(verdict, "ran", False):
            return said
        line = said_line(getattr(verdict, "facts", None))
        if not line:
            return said
        if line not in said:
            said = f"{said} {line}".strip()
        if isinstance(trace, dict):
            trace["last_bar_said"] = True
        return said
    except Exception:                                  # noqa: BLE001
        return said
