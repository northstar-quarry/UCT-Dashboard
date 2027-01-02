"""ON A FOLLOW-UP, EVERY PART THE CHANGE ADDED OR ALTERED IS CHECKED, AND ONLY A PART THAT IS NOT WORKING IS SAID.

(2026-12-21, shortfall triage theme 1: 53 grade notes "follow-up parts never exercised": capability-N070 "only the default
EMA pair was run, so the new average choices were never checked working", capability-N145 "did not compare drawing counts
before and after the change", capability-M038 "did not compare before and after".) The check line of a follow-up read
like a first build's: the first two markers of the whole program, whether or not this turn touched them.

`with_changed_parts` runs the PREVIOUS program on the same bars the check's facts are of, and compares it with the new
one, output by output:

* an output is NEW when the previous run declares none of its key, and CHANGED when its type or its values differ;
* the drawings are changed when their number, their kinds or their tables differ;
* the alert is changed when the bars it fired on differ, or the new program calls `bar.alert(` more often.

Each part is then WORKING or not (`ok`): a line with no value on any bar, and a marker, a bar colour or an alert that
fired on none, are not. The parts ride on the answer as ``verified.changed``, and the changed markers (and a changed
alert) go first among the facts' events, those not working first of all, so the two the check line names are this turn's.

⭐⭐ WHAT THE MEMBER READS (rig P5782 on sets m and n: all grades still PASS, communication from the mid-70s to 56-60;
"internal self-check lines (series value counts ...) are pasted into the member-facing reply", "a 'same bars' reference
with nothing before it", "'6 labels are on the chart' ... the member's 5000-bar chart draws 12"):

* A PART THAT WORKS IS NOT SAID. Its value count ("`Level band` has a value on 260 bars (newest 70.00)") is this
  check's own arithmetic, its name is often a helper the member never asked for (the two edges of a shading), and a
  count of drawings on this run's bars is not the count on the member's chart, which calculates on more of them.
* A PART THAT IS NOT WORKING IS SAID ONCE, by the check line itself where it names it ("`Exit` has not fired"), else by
  `changed_line` in ONE sentence that carries its own bars ("On the last 1500 daily bars, ending 11 Dec, ..."). The dock
  takes the check line's count sentence out of the reply (`dockText.withoutCountLine`), so a sentence that leaned on it
  ("Checked on the same bars ...") was left pointing at nothing; this one never refers to another sentence, and the
  dock keeps it whole because it holds no count of fires.

A restyle (a colour, a width, a label) changes no value and says nothing. Bounded: two sandbox runs on a worker that is
left behind after `FOLLOWUP_CEILING_S`; any refusal, missing read or mismatch of bars leaves the verdict as it was.
"""
from __future__ import annotations

import math
import re
import threading
from typing import Any, Dict, List, Mapping, Optional, Sequence

#: the longest the comparison may hold a turn; past it the verdict is returned as the check made it
FOLLOWUP_CEILING_S = 4.0
#: a check that itself took longer than this is not followed by two more runs
CHECK_TOO_SLOW_S = 6.0
#: the most parts that are not working the sentence names; the rest are counted
NOT_WORKING_SAID_MAX = 3
ALERT_KEY = "__alert"
#: the output types whose silence is "has not coloured a bar" (they mark nothing: they colour the candles)
_COLOUR_TYPES = ("barcolor",)
#: what the check line (or its quiet / never-showed sentence) says of a part it has already called silent
_SAID_SILENT = re.compile(r"\b(?:has not fired|never fired|did not fire|never showed|has no value)\b")
_ALERT_CALL_RX = re.compile(r"\bbar\s*\.\s*alert\s*\(")


def _code(source: str) -> str:
    return "\n".join(line.split("//", 1)[0] for line in source.splitlines())


def _same_column(a: Any, b: Any) -> bool:
    from api.services import door_self_verify as dsv
    a, b = list(a or []), list(b or [])
    return len(a) == len(b) and all(dsv._same(x, y) for x, y in zip(a, b))


def _run(source: str, rows: List[Mapping[str, Any]], sym: str, tf: str,
         inputs: Optional[Mapping[str, Any]] = None) -> Optional[Dict[str, Any]]:
    """One sandbox run of ``source`` on ``rows`` with the reads it declares, or None when it cannot be run here."""
    from api.services import door_chart_reads as der
    from api.services import door_self_verify as dsv
    from api.services import script_server_lane as ssl
    try:
        if dsv.BUILT_READ_LIST.search(source):
            return None
        supply = dsv.js_supply(source, sym, tf)
        if supply is None:
            return None
        # (2026-12-25) the drawings themselves too, when the gone-row branch is on: a table row the follow-up took out
        from api.services import door_followup_kept   # noqa: PLC0415
        return ssl.run(source, rows, raw_drawings=door_followup_kept.gone_row_on(),
                       **({"inputs": dict(inputs)} if inputs else {}), **supply(rows))
    except (ssl.ScriptRefused, der.NotSupplied, LookupError):
        return None


def _rows(facts: Mapping[str, Any]) -> Optional[List[Dict[str, Any]]]:
    """The bars the facts are of, read again: the same number, ending on the same day. None when they cannot be had."""
    from api.services import door_self_verify as dsv
    sym, tf, n = facts.get("sym"), facts.get("tf"), facts.get("bars")
    if not isinstance(sym, str) or not isinstance(tf, str) or not isinstance(n, int) or n < 30:
        return None
    rows = dsv.read_history(sym, tf, n)
    if len(rows) != n or str(dsv.bar_date(rows[-1].get("t")) or "") != str(facts.get("to") or ""):
        return None
    return rows


def _level(spec: Mapping[str, Any], meta: Mapping[str, Any]) -> Optional[float]:
    """The price a level output is drawn at: its own number, or the default of the setting it names."""
    at = spec.get("price", spec.get("value"))
    if isinstance(at, str):
        setting = (meta.get("inputs") or {}).get(at) if isinstance(meta.get("inputs"), Mapping) else None
        at = setting.get("default") if isinstance(setting, Mapping) else None
    return float(at) if isinstance(at, (int, float)) and not isinstance(at, bool) and math.isfinite(at) else None


def changed_parts(new: Mapping[str, Any], old: Mapping[str, Any], n_bars: int,
                  new_source: str = "", old_source: str = "") -> List[Dict[str, Any]]:
    """The parts of the ``new`` run that the ``old`` run did not have, or had with other values: ``[{key, label, kind,
    new, ...}]`` with ``kind`` one of event, line, level, drawings, alert. Hidden outputs are not parts. Never raises."""
    from api.services import door_self_verify as dsv
    parts: List[Dict[str, Any]] = []
    try:
        meta, cols = new.get("meta") or {}, new.get("columns") or {}
        was_meta, was_cols = old.get("meta") or {}, old.get("columns") or {}
        was_outs = dsv._outputs(was_meta)
        for key, spec in dsv._outputs(meta).items():
            if spec.get("hidden"):
                continue
            kind, was = str(spec.get("type", "line")), was_outs.get(key)
            part: Dict[str, Any] = {"key": key, "label": dsv._label(key, spec), "new": was is None}
            if kind == "hline":
                at = _level(spec, meta)
                if at is None or (was is not None and str(was.get("type")) == kind and _level(was, was_meta) == at):
                    continue
                parts.append({**part, "kind": "level", "at": at})
                continue
            if was is not None and str(was.get("type", "line")) == kind and _same_column(cols.get(key), was_cols.get(key)):
                continue
            col = list(cols.get(key) or [])[:n_bars]
            if kind in dsv.FIRING_TYPES + _COLOUR_TYPES:
                parts.append({**part, "kind": "event", "on": len(dsv._fired(col)),
                              **({"colours": True} if kind in _COLOUR_TYPES else {})})
            else:
                vals = dsv._finite(col)
                parts.append({**part, "kind": "line", "values": len(vals), **({"last": vals[-1]} if vals else {})})
        drawn, drew = new.get("drawings") or {}, old.get("drawings") or {}
        shape = lambda d: (int(d.get("count") or 0), tuple(d.get("kinds") or ()), repr(d.get("tables") or []))  # noqa: E731
        if int(drawn.get("count") or 0) and shape(drawn) != shape(drew):
            parts.append({"key": "__drawings", "label": "", "kind": "drawings", "new": not int(drew.get("count") or 0),
                          "count": int(drawn["count"]), "kinds": list(drawn.get("kinds") or []),
                          "rows": sum(len(t) for t in drawn.get("tables") or [])})
        fired = lambda run: sorted(i for i, said in (run.get("alerts") or {}).items() if said)  # noqa: E731
        calls = lambda src: len(_ALERT_CALL_RX.findall(_code(src))) if isinstance(src, str) else 0  # noqa: E731
        if fired(new) != fired(old) or calls(new_source) > calls(old_source):
            # (an alert made only where the chart ends cannot fire on a finished bar: its silence here says nothing,
            # `door_self_verify.calls_alert`)
            parts.append({"key": ALERT_KEY, "label": "Alert", "kind": "alert", "new": not calls(old_source),
                          "on": len(fired(new)), **({} if dsv.calls_alert(new_source) else {"live_only": True})})
    except Exception:                                  # noqa: BLE001 -- what cannot be compared is not said
        return []
    return [{**p, "ok": works(p)} for p in parts]


def without_switched_off(parts: List[Dict[str, Any]], new: Mapping[str, Any], run: Any) -> List[Dict[str, Any]]:
    """(2027-01-01) "Take one name out" left its line behind a switch that starts off, and the reply ended "a line it added has
    no value on any bar". ``parts`` less each line that is empty only because of such a switch: the follow-up is run once more
    with every switch that starts off turned on (`door_self_verify.off_by_setting`, the same rule for a whole build)."""
    from api.services import door_self_verify as dsv
    empty = {p["key"] for p in parts if p.get("kind") == "line" and not p.get("values")}
    off = [str(k) for k, spec in ((new.get("meta") or {}).get("inputs") or {}).items()
           if isinstance(spec, Mapping) and spec.get("type") == "bool" and spec.get("default") is False]
    if not empty or not off:
        return parts
    columns = (run({k: True for k in off}) or {}).get("columns") or {}
    return [p for p in parts if not (p["key"] in empty and dsv._finite(columns.get(p["key"])))]


def works(part: Mapping[str, Any]) -> bool:
    """Did this part of the change do anything on the bars read? A line with no value on any bar, and a marker, a bar
    colour or an alert that fired on none, did not. A level and the drawings are parts only when they are there."""
    kind = part.get("kind")
    if kind == "line":
        return bool(part.get("values"))
    if kind == "alert":
        return bool(part.get("on")) or bool(part.get("live_only"))
    if kind == "event":
        return bool(part.get("on"))
    return True


def _events_first(events: Sequence[Mapping[str, Any]], keys: Sequence[str],
                  silent: Sequence[str] = ()) -> List[Mapping[str, Any]]:
    """``events`` with those of ``keys`` first, the ``silent`` ones (changed and not working) before the other changed
    ones, each group in its own order. An alert the check already put first (the member asked for it by name) stays first."""
    events = list(events or [])
    head = events[:1] if events and events[0].get("key") == ALERT_KEY else []
    rest = events[len(head):]
    return (head + [e for e in rest if e.get("key") in keys and e.get("key") in silent]
            + [e for e in rest if e.get("key") in keys and e.get("key") not in silent]
            + [e for e in rest if e.get("key") not in keys])


def with_changed_parts(verdict: Any, source: Any, prior_source: Any) -> Any:
    """``verdict`` (the check of ``source``) with the parts this follow-up added or altered since ``prior_source``:
    ``facts["changed"]`` (`changed_parts`), and the changed markers first among ``facts["events"]``. The verdict as it
    was for a first build, an unchanged program, a check that did not run or found a fault, or a comparison that cannot
    be made in `FOLLOWUP_CEILING_S`. Never raises."""
    try:
        from api.services import door_self_verify as dsv
        if (not isinstance(verdict, dsv.Verdict) or not verdict.ran or verdict.findings
                or not isinstance(source, str) or not isinstance(prior_source, str)
                or not prior_source.strip() or source.strip() == prior_source.strip()
                or verdict.facts.get("unread") or verdict.seconds > CHECK_TOO_SLOW_S):
            return verdict
        facts = verdict.facts
        got: List[List[Dict[str, Any]]] = []
        kept: List[List[Dict[str, Any]]] = []     # (2026-12-22) what the change did to the parts that were there before

        def compare() -> None:
            rows = _rows(facts)
            if rows is None:
                return
            new = _run(source, rows, facts["sym"], facts["tf"])
            old = _run(prior_source, rows, facts["sym"], facts["tf"]) if new is not None else None
            if new is not None and old is not None:
                from api.services import door_followup_kept   # noqa: PLC0415 -- read where it is used
                kept.append(door_followup_kept.kept_changes(new, old, len(rows)))
                parts = changed_parts(new, old, len(rows), source, prior_source)
                got.append(without_switched_off(parts, new, lambda on: _run(source, rows, facts["sym"], facts["tf"], on)))

        worker = threading.Thread(target=compare, name="door-followup-parts", daemon=True)
        worker.start()
        worker.join(FOLLOWUP_CEILING_S)
        if kept and kept[0]:                       # rides on the facts whether or not a part was added or altered
            facts = verdict.facts = {**facts, "kept_changed": list(kept[0])}
        if not got or not got[0]:
            return verdict
        parts = got[0]
        keys = [p["key"] for p in parts if p["kind"] in ("event", "alert")]
        silent = [p["key"] for p in parts if not p["ok"]]
        verdict.facts = {**facts, "changed": parts, "events": _events_first(facts.get("events") or [], keys, silent)}
    except Exception:                                  # noqa: BLE001 -- the verdict as the check made it
        pass
    return verdict


def _not_working(part: Mapping[str, Any]) -> str:
    """One part that is not working, as a member reads it. A name the member did not write and would not say
    (`door_self_verify._RAW_NAME`: a formula spelled out, a raw variable) is never said: the part is said by what it is."""
    from api.services import door_self_verify as dsv
    kind, label = part.get("kind"), str(part.get("label") or "")
    plain = bool(label.strip()) and not dsv._RAW_NAME.search(label)
    if kind == "alert":
        return "the alert has not fired"
    if kind == "line":
        return f"`{label}` has no value on any bar" if plain else "a line it added has no value on any bar"
    if part.get("colours"):
        return f"`{label}` has not coloured a bar" if plain else "a bar colour it added has not coloured a bar"
    return f"`{label}` has not fired" if plain else "a marker it added has not fired"


def _already_said(part: Mapping[str, Any], above: str, facts: Mapping[str, Any]) -> bool:
    """Has the check's own line already said this part is silent? By its name in a sentence that says so; the alert as
    "`Alert` has not fired"; the one unnamed event of a run as "it has not fired"."""
    from api.services import door_self_verify as dsv
    label = str(part.get("label") or "")
    name = "`Alert`" if part.get("kind") == "alert" else f"`{label}`"
    for clause in re.split(r"(?<=\.)\s+|;\s+", above):
        if not _SAID_SILENT.search(clause):
            continue
        if name in clause:
            return True
        events = facts.get("events") or []
        if (len(events) == 1 and events[0].get("key") == part.get("key") and dsv._RAW_NAME.search(label)
                and re.search(r"\bit has not fired\b", clause)):
            return True
    return False


def changed_line(facts: Any) -> Optional[str]:
    """The ONE sentence for the parts a follow-up added or altered (``facts["changed"]``) that are NOT WORKING and that
    the check's own line has not already said so of: "On the last 1500 daily bars, ending 11 Dec, from this change:
    `Exit` has not fired." It carries its own bars and refers to no other sentence. None when every changed part works
    (a working part is never said: see the module's note) or when each silent one is already said. Never raises."""
    try:
        from api.services import door_self_verify as dsv
        if not isinstance(facts, Mapping) or not facts.get("changed") or not facts.get("bars") or not facts.get("tf"):
            return None
        silent = [p for p in facts["changed"] if isinstance(p, Mapping) and not p.get("ok", works(p))]
        if not silent:
            return None
        above = str(dsv.verified_line({k: v for k, v in facts.items() if k != "changed"}) or "")
        said = list(dict.fromkeys(_not_working(p) for p in silent if not _already_said(p, above, facts)))
        if not said:
            return None
        more = len(said) - NOT_WORKING_SAID_MAX
        listed = "; ".join(said[:NOT_WORKING_SAID_MAX]) + (
            f"; and {more} more part{'' if more == 1 else 's'} of it did nothing" if more > 0 else "")
        return dsv._checked_on(facts) + "from this change: " + listed + "."
    except Exception:                                  # noqa: BLE001 -- a note is never a failure
        return None
