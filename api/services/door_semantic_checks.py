"""⭐⭐ (2026-12-12, fix lane G, canary A0's largest loss class "wrong logic") DOES THE RUN BEHAVE AS THE ASK IMPLIES?

`door_self_verify` asks whether a build is healthy (it plots, it fires). These checks ask whether what it did is
PLAUSIBLE for the words the member used. Each is a FINDING (repaired once, with the evidence in its sentence), so each
is built to say nothing unless the ask itself sets the expectation:

* ``state-unreachable``  a state value the run shows only before the first change, never again (state_machine-007: exits
                         equal to the opposite entries, so Neutral is never re-entered);
* ``event-rate``         an event with a KNOWN CALENDAR (an earnings report, a half day, a Fed meeting) marked far too
                         often or far too rarely for the bars' own dates (session_seasonal-023: every session a half day;
                         multi_part-027: one report in six years, where the read can be run). An event with no calendar has no expected rate and is
                         never judged: some asks are meant to fire often;
* ``partial-vs-full``    a number still building up inside its period is compared with an average of COMPLETE periods, so
                         every period opens looking tiny (session_seasonal-004, every canary run);
* ``still-steps``        the edit asked for smooth lines and every line still changes value on a few bars only
                         (multi_timeframe-001, every canary run: only the plot style changed);
* ``drawings-vanish``    the newest completed event's own drawings are gone at the end of the run (drawing_set-026);
* ``table-missing``      a table was asked for and the build makes none (stats_table-008);
* ``part-table-only``    a line was asked for and its value is only a number in a table (multi_part-008).

⛔ The checks of LOGIC (`run_checks`, `check_vanished`) are never run on an edit: a finding there would send back a rule
the member's edit did not mention. An edit is judged on what THIS message asked (`check_still_steps`, `built_checks`); one
that makes the drawing complete for the FIRST time is judged on what it completed. Pure but for the JavaScript re-run handed to
`vanished`; every function is total (never raises into a turn)."""
from __future__ import annotations

import logging
import math
import re
from typing import Any, Callable, Dict, List, Mapping, Optional, Sequence, Tuple

logger = logging.getLogger(__name__)

#: each code's repair, read by `door_self_verify.repair_note`
REPAIRS: Dict[str, str] = {
    "state-unreachable": (
        "Every state the member named can be entered from every other state they describe: give the state its own entry "
        "(leaving one state does not by itself enter the opposite one). When the member's own rules truly leave no bar "
        "for it, keep their rules and say so in the reply."),
    "event-rate": (
        "Correct only how that event is DETECTED so it is marked on the dates it really happens: a session is judged "
        "once it is complete, never from its first bar, and every event in the history is read, not only the latest. "
        "Never hide a wrong rate with a cap or a filter the member did not ask for."),
    "partial-vs-full": (
        "Compare like with like: on each bar, the average is of the same period's running total UP TO THE SAME POINT in "
        "it over the past periods (keep one history per period and per bar within it). If the member wants whole "
        "periods, show a period's number only when it is complete."),
    "still-steps": (
        "Change the VALUES, not the plot style: average the stepped series over the bars of one of its steps (5 daily "
        "bars for a weekly value) so it moves on every bar, with no future bar read, and say that this adds a short lag."),
    "drawings-vanish": (
        "Remove only the drawings of an attempt that FAILED. The drawings of a completed one stay on the chart: start "
        "the next one with new ids and an empty list, never by removing the finished one's."),
    "table-missing": "Build the table the member asked for now, with a cell for each value they named.",
    "part-table-only": (
        "Draw it as a line the member can see over time. When its size does not suit the other lines' scale, give it "
        "room another way and say how; a number in a table is not a line."),
}


def _finding(code: str, key: str, sentence: str, bars: Sequence[int] = ()) -> Any:
    from api.services.door_self_verify import Finding
    return Finding(code, key, sentence, list(bars))


def _num(v: Any) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


# ── a state no bar reaches ──────────────────────────────────────────────────────────────────────────────────────────

STATE_MAX = 8
STATE_MIN_BARS = 100
#: the other states must alternate at least this many times: a count that only climbs is not a state machine
STATE_MIN_RUNS = 4
_LINE = ("line", "histogram", "value", "area", "step")


def _runs(col: Sequence[Any]) -> List[Tuple[float, int, int]]:
    """``[(value, first bar, last bar)]`` over the defined bars."""
    out: List[Tuple[float, int, int]] = []
    for i, v in enumerate(col or []):
        if not _num(v):
            continue
        if out and out[-1][0] == v:
            out[-1] = (v, out[-1][1], i)
        else:
            out.append((float(v), i, i))
    return out


def _constants(tree: Any) -> Optional[set]:
    """Every number a formula's state output can hold (the constant branches of its ``?:`` chain, through ``accum``;
    ``self`` keeps the state it had). None when any branch is computed."""
    if not isinstance(tree, Mapping):
        return None
    kind, name, args = tree.get("type"), tree.get("name"), tree.get("args") or []
    if kind == "num" and _num(tree.get("value")):
        return {float(tree["value"])}
    if kind == "series" and name == "self":
        return set()
    if kind == "op" and name == "u-" and len(args) == 1:
        inner = _constants(args[0])
        return None if inner is None else {-v for v in inner}
    picked = args[1:] if kind == "op" and name == "?:" else args[:2] if kind == "call" and name == "accum" else None
    if not picked:
        return None
    parts = [_constants(x) for x in picked]
    return None if any(x is None for x in parts) else set().union(*parts)


def declared_states(envelope: Any) -> Dict[str, set]:
    """``{output key: the numbers it can hold}`` for a new formula build's state outputs."""
    out = {}
    for o in _ops(envelope):
        for m in (o.get("outputs") or []) if o.get("op") == "create" else []:
            held = _constants(m.get("tree")) if isinstance(m, Mapping) else None
            if held:
                out[str(m.get("key"))] = held
    return out


def check_unreachable(meta: Mapping[str, Any], columns: Mapping[str, Any], states: bool,
                      declared: Optional[Mapping[str, set]] = None) -> List[Any]:
    """A state BETWEEN two others (a neutral between up and down) the run never enters: seen only before the first change,
    or written in the formula and never seen. ⛔ Only a middle one: a lowest code seen once is "not started yet" (a
    contraction count's 0, state_machine-008, a PASS)."""
    if not states:
        return []
    from api.services.door_self_verify import _label, _outputs
    out = []
    for key, spec in _outputs(meta).items():
        if spec.get("type", "line") not in _LINE:
            continue
        runs = _runs(columns.get(key) or [])
        if not runs or sum(r[2] - r[1] + 1 for r in runs) < STATE_MIN_BARS:
            continue
        seen = {r[0] for r in runs}
        held = seen | set((declared or {}).get(key) or ())
        if not 3 <= len(held) <= STATE_MAX or any(v != round(v) for v in held):
            continue
        rest = runs if len(seen) < len(held) else runs[1:]
        visits = {v: sum(1 for r in rest if r[0] == v) for v in held}
        never = [v for v, n in visits.items() if n == 0]
        if len(never) != 1 or not min(held) < never[0] < max(held) or len(rest) < STATE_MIN_RUNS:
            continue
        if any(n < 2 for v, n in visits.items() if v != never[0]):
            continue
        start = runs[0] if rest is not runs else None
        where = (f"is {never[0]:g} only on its first {start[2] - start[1] + 1} bars, before the first change, and never again"
                 if start else f"never takes the value {never[0]:g}")
        out.append(_finding("state-unreachable", key,
                            f"`{_label(key, spec)}` {where} over {len(rest)} changes of state: no bar can reach that state",
                            [start[2]] if start else []))
    return out


# ── an event with a calendar ────────────────────────────────────────────────────────────────────────────────────────

#: (name, words, fewest a year, most a year). The fewest is 0 where a symbol may simply have none.
CALENDAR: Tuple[Tuple[str, "re.Pattern[str]", float, float], ...] = (
    ("an earnings report", re.compile(r"\bearnings\b", re.I), 4, 4),
    ("a half day", re.compile(r"\b(?:half[\s-]?days?|early[\s-]close|short(?:ened)?[\s-]sessions?)\b", re.I), 0, 4),
    ("a Fed meeting", re.compile(r"\bfomc\b|\bfed\s+(?:meetings?|days?|decisions?)\b", re.I), 8, 9),
    ("a monthly options expiration", re.compile(r"\b(?:monthly\s+)?(?:opex|options?\s+expir\w+)\b", re.I), 4, 12),
)
#: an output that is ABOUT the event rather than the event's own mark (a window, a reaction, a subset) has no calendar
_DERIVED = re.compile(r"\d|%|\b(?:after|before|since|until|post|pre|window|zone|days?\s+(?:to|from)|drift|gap\w*|up|"
                      r"down|beat\w*|miss\w*|above|below|near|adjacent|season|week|range|high|low|avwap|vwap|anchor\w*|"
                      r"line|level|reaction|positive|negative|bull\w*|bear\w*|weekly|quad\w*|triple)\b", re.I)
#: the member asked for a part of the history
_SUBSET = re.compile(r"\b(?:last|latest|most\s+recent|newest|current|next|upcoming|only|if|when|above|below|over|under|"
                     r"more\s+than|less\s+than|at\s+least)\b", re.I)
#: too often: past this many times the calendar's most, plus this many. Too rarely: under this share of its fewest,
#: over at least this many years.
RATE_HIGH, RATE_SPARE, RATE_LOW, RATE_YEARS = 2.0, 2, 0.25, 2.0


def check_event_rate(meta: Mapping[str, Any], columns: Mapping[str, Any], bars: Sequence[Mapping[str, Any]],
                     message: Any) -> List[Any]:
    """Event outputs NAMED for a calendar event, counted by SESSION against that calendar over the bars' own dates."""
    from api.services.door_self_verify import EVENT_TYPES, _fired, _label, _outputs, bar_date
    words = message if isinstance(message, str) else ""
    days = [bar_date(b.get("t")) for b in bars]
    known = [d for d in days if d is not None]
    if len(known) < 30:
        return []
    years = max((known[-1] - known[0]).days, 1) / 365.25
    out = []
    for key, spec in _outputs(meta).items():
        # ⛔ a formula's paint reads a HIDDEN output, whose column this run does not carry (it comes back all null): not judged
        if spec.get("type") not in EVENT_TYPES or spec.get("hidden"):
            continue
        label = _label(key, spec)
        hit = next((c for c in CALENDAR if c[1].search(label) and c[1].search(words)), None)
        if hit is None or _DERIVED.search(hit[1].sub("", label)):
            continue
        name, _rx, fewest, most = hit
        fired = [i for i in _fired(columns.get(key)) if i < len(days) and days[i] is not None]
        sessions = sorted({days[i] for i in fired})
        n = len(sessions)
        span = f"{years:.1f} years" if years >= 1 else f"{len(set(known))} sessions"
        often = n > RATE_SPARE + RATE_HIGH * most * years
        rarely = (0 < n < RATE_LOW * fewest * years and years >= RATE_YEARS and not _SUBSET.search(words))
        if often or rarely:
            usual = f"about {most:g} a year" if fewest == most else f"at most {most:g} a year"
            out.append(_finding("event-rate", key,
                                f"`{label}` marks {n} session{'s' if n != 1 else ''} in {span}, but {name} happens "
                                f"{usual}, so it is {'marked on sessions that are not one' if often else 'missing most of them'}",
                                fired[:50]))
    return out


# ── a period still building against whole ones ──────────────────────────────────────────────────────────────────────

_COMPARES = re.compile(r"\b(?:average|avg|vs\.?|versus|compar\w*|usual|normal|typical|expected|relative|percent\s+of)\b",
                       re.I)
PARTIAL_MIN_PERIODS, PARTIAL_SHARE, PARTIAL_OPENS = 10, 0.8, 0.5


def check_partial(meta: Mapping[str, Any], columns: Mapping[str, Any], message: Any) -> List[Any]:
    """Two drawn lines: one FLAT through each period (the average), the other climbing from near nothing to about that
    level inside every period and starting over in the next. Their comparison is wrong on every bar but a period's last."""
    if not _COMPARES.search(str(message or "")):
        return []
    from api.services.door_self_verify import _label, _outputs
    outs = {k: s for k, s in _outputs(meta).items() if s.get("type", "line") in _LINE and not s.get("hidden")}
    for flat, fspec in outs.items():
        base = [r for r in _runs(columns.get(flat) or [])[1:-1] if r[2] - r[1] >= 2 and r[0] > 0]
        if len(base) < PARTIAL_MIN_PERIODS:
            continue
        for key, spec in outs.items():
            col = columns.get(key) or []
            periods = [(level, [col[i] for i in range(a, b + 1) if i < len(col) and _num(col[i])]) for level, a, b in base]
            periods = [(level, vals) for level, vals in periods if len(vals) >= 3 and vals[-1] > 0]
            if key == flat or len(periods) < PARTIAL_MIN_PERIODS:
                continue
            climbs = [level for level, vals in periods
                      if all(y >= x for x, y in zip(vals, vals[1:])) and vals[0] < PARTIAL_OPENS * vals[-1]]
            closes = sorted(vals[-1] / level for level, vals in periods)
            opens = sorted(vals[0] / level for level, vals in periods)
            mid = len(periods) // 2
            if len(climbs) >= PARTIAL_SHARE * len(periods) and 0.5 <= closes[mid] <= 2.0:
                return [_finding("partial-vs-full", key,
                                 f"`{_label(key, spec)}` starts each period at about {100 * opens[mid]:.0f}% of "
                                 f"`{_label(flat, fspec)}` and only reaches it at the period's last bar (in {len(climbs)} of "
                                 f"{len(periods)} periods): a partial period is compared with whole ones")]
    return []


# ── what an edit changed ────────────────────────────────────────────────────────────────────────────────────────────

_SMOOTH = re.compile(r"\bsmooth\w*\b|\b(?:instead\s+of|no|not|without)\s+(?:the\s+|in\s+)?(?:steps?|stair\w*)\b", re.I)
_SMOOTH_COLOUR = re.compile(r"\b(?:colou?r\w*|gradient\w*|shad\w*|transition\w*|fade\w*)\b", re.I)
STEP_SHARE, STEP_MIN_CHANGES = 1 / 3, 5


def check_still_steps(meta: Mapping[str, Any], columns: Mapping[str, Any], message: Any) -> List[Any]:
    """"Make it smooth": EVERY drawn line still holds its value on most bars, so it is the same staircase."""
    words = str(message or "")
    if not _SMOOTH.search(words) or _SMOOTH_COLOUR.search(words):
        return []
    from api.services.door_self_verify import _label, _outputs
    stepped = []
    for key, spec in _outputs(meta).items():
        if spec.get("type", "line") not in ("line", "area", "step") or spec.get("hidden"):
            continue
        runs = _runs(columns.get(key) or [])
        bars = sum(r[2] - r[1] + 1 for r in runs)
        if len(runs) <= STEP_MIN_CHANGES or len(runs) - 1 > STEP_SHARE * bars:
            return []                                  # a level, or a line that does move: nothing to say
        stepped.append((_label(key, spec), len(runs) - 1, bars))
    if not stepped:
        return []
    name, moves, bars = stepped[0]
    return [_finding("still-steps", "", f"smooth lines were asked for and `{name}` still changes value on only {moves} of "
                                        f"{bars} bars: it is the same staircase drawn with another line style")]


# ── completed drawings that vanish (JavaScript) ─────────────────────────────────────────────────────────────────────

#: the member asked for drawings to go away
_REMOVAL_ASKED = re.compile(r"\b(?:until|remov\w*|delet\w*|clear\w*|eras\w*|expir\w*|disappear\w*|unfilled|unbroken|"
                            r"untested|active|open|last|latest|current|most\s+recent|newest|only|filled|mitigated|"
                            r"invalidat\w*)\b", re.I)
_REMOVES = re.compile(r"\bbar\s*\.\s*remove\s*\(")


def may_vanish(source: Any, message: Any) -> bool:
    """Does the program remove drawings the member never asked to lose?"""
    return (isinstance(source, str) and bool(_REMOVES.search(source))
            and not _REMOVAL_ASKED.search(str(message or "")))


def check_vanished(full: Mapping[str, Any],
                   rerun: Callable[[int], Optional[Mapping[str, Any]]]) -> List[Any]:
    """``full`` is the whole run with its drawings (``drawings_raw``); ``rerun(n)`` the same program on the first ``n``
    bars. The newest bar a visible marker fired on is a COMPLETION; the boxes, lines and labels standing there are its
    own. All of them gone at the end (in an ask that wants no removal, `may_vanish`) is the finding. A program that keeps only its
    newest N keeps the newest completion's, so a cap is never one."""
    from api.services.door_self_verify import _fired, _label, _outputs
    cols = full.get("columns") or {}
    marks = [(key, spec, _fired(cols.get(key))) for key, spec in _outputs(full.get("meta") or {}).items()
             if spec.get("type") == "marker" and not spec.get("hidden")]
    marks = [m for m in marks if m[2]]
    if len(marks) != 1:
        return []                                      # two kinds of mark: which one completes is a guess
    key, spec, fired = marks[0]
    last = fired[-1]
    n = max(len(c) for c in cols.values())
    if last >= n - 1:
        return []
    then = rerun(last + 1)
    if then is None:
        return []
    ids = lambda run: {d.get("id") for d in (run.get("drawings_raw") or [])                # noqa: E731
                       if isinstance(d, Mapping) and d.get("kind") in ("box", "line", "label")}
    standing, left = ids(then), ids(full)
    if len(standing) < 2 or standing & left:
        return []
    return [_finding("drawings-vanish", key,
                     f"`{_label(key, spec)}` fired on {len(fired)} bar{'s' if len(fired) != 1 else ''}, and the "
                     f"{len(standing)} drawings standing when it last fired are all gone by the newest bar: the completed "
                     f"drawing is erased and the member never sees it", [last])]


# ── what the build is made of ───────────────────────────────────────────────────────────────────────────────────────

_TABLE_ASKED = re.compile(r"\b(?:table|dashboard|scorecard)\b", re.I)
#: a table named to be taken away, or left alone
_TABLE_NOT_ASKED = re.compile(r"\b(?:remov\w*|delet\w*|hide|no|without|drop|instead\s+of|not)\s+(?:\w+\s+){0,2}"
                              r"(?:table|dashboard|scorecard)\b", re.I)
_DRAWS_TABLE = re.compile(r"\btable\s*\.\s*new\s*\(|\bbar\s*\.\s*table\s*\(")
_LINE_ASKED = re.compile(r"\b(?:lines?|plot\w*|own\s+(?:scale|pane|axis))\b", re.I)
_WORD = re.compile(r"[a-z][a-z'-]{3,}", re.I)
_COMMON = frozenset("line lines plot plotted with that this from show chart value values histogram signal close average "
                    "table number scale pane".split())


def _ops(envelope: Any) -> List[Mapping[str, Any]]:
    ops = envelope.get("ops") if isinstance(envelope, Mapping) else None
    return [o for o in (ops or []) if isinstance(o, Mapping)]


def _outputs_of(ops: Sequence[Mapping[str, Any]], working: Any) -> Dict[str, Dict[str, Any]]:
    """``{key: {label, hidden}}`` of the document once these ops are applied, as far as they say."""
    rows: Dict[str, Dict[str, Any]] = {}
    for p in (working.get("plots") or []) if isinstance(working, Mapping) else []:
        if isinstance(p, Mapping) and p.get("key"):    # (the label rule is `doorVerifyEntry.js::metaOf`'s)
            rows[str(p["key"])] = {"label": str(p.get("label") or p.get("title") or p["key"]),
                                   "hidden": p.get("hidden") is True}
    for o in ops:
        made = (o.get("outputs") or []) if o.get("op") == "create" else [o.get("output")] \
            if isinstance(o.get("output"), Mapping) else []
        for m in made:
            if isinstance(m, Mapping) and m.get("key"):
                rows[str(m["key"])] = {"label": str(m.get("label") or m["key"]), "hidden": m.get("hidden") is True}
        if o.get("op") == "set_style" and isinstance(o.get("output"), str) and "hidden" in o and o["output"] in rows:
            rows[o["output"]]["hidden"] = o.get("hidden") is True
    return rows


def built_checks(lane: str, built: Any, message: Any, working: Any = None) -> List[Any]:
    """The asked table and the asked line, read off the build itself (no run). [] on any failure."""
    try:
        words = message if isinstance(message, str) else ""
        out = []
        wants_table = bool(_TABLE_ASKED.search(words)) and not _TABLE_NOT_ASKED.search(words)
        if lane != "formula":
            if wants_table and isinstance(built, str) and not _DRAWS_TABLE.search(built):
                out.append(_finding("table-missing", "", "a table was asked for and the script never makes one"))
            return out
        ops = _ops(built)
        tables = [o for o in ops if o.get("op") == "set_table"]
        if wants_table and any(o.get("op") == "create" for o in ops) and not tables:
            out.append(_finding("table-missing", "", "a table was asked for and the build has none: its values are "
                                                     "computed and shown nowhere"))
        if not wants_table and _LINE_ASKED.search(words) and tables:
            rows = _outputs_of(ops, working)
            asked = {w.lower() for w in _WORD.findall(words)} - _COMMON
            for t in tables:
                for c in t.get("cells") or []:
                    row = rows.get(str(c.get("output"))) if isinstance(c, Mapping) else None
                    if not row or not row["hidden"] or any(f.key == c["output"] for f in out):
                        continue
                    if asked & {w.lower() for w in _WORD.findall(row["label"])}:
                        out.append(_finding("part-table-only", str(c["output"]),
                                            f"`{row['label']}` was asked for as a line and is only a number in a table: "
                                            f"its output is hidden, so nothing is drawn over time"))
        return out
    except Exception:                                  # noqa: BLE001 -- a check never breaks a turn
        logger.exception("[semantic] the build checks failed")
        return []


def run_checks(meta: Mapping[str, Any], columns: Mapping[str, Any], bars: Sequence[Mapping[str, Any]], message: Any,
               states: bool, built: Any = None) -> List[Any]:
    """The checks that read a run. [] on any failure."""
    try:
        return (check_unreachable(meta, columns, states, declared_states(built)) + check_event_rate(meta, columns, bars, message)
                + check_partial(meta, columns, message))
    except Exception:                                  # noqa: BLE001
        logger.exception("[semantic] the run checks failed")
        return []
