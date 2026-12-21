"""ON A FOLLOW-UP, EVERY PART THE CHANGE ADDED OR ALTERED IS COUNTED AND SAID.

(2026-12-21, shortfall triage theme 1: 53 grade notes "follow-up parts never exercised": capability-N070 "only the default
EMA pair was run, so the new average choices were never checked working", capability-N145 "did not compare drawing counts
before and after the change", capability-M038 "did not compare before and after".) The check line of a follow-up read
like a first build's: the first two markers of the whole program, whether or not this turn touched them, and no word of a
line, a level, a table or a drawing the change added.

`with_changed_parts` runs the PREVIOUS program on the same bars the check's facts are of, and compares it with the new
one, output by output:

* an output is NEW when the previous run declares none of its key, and CHANGED when its type or its values differ;
* the drawings are changed when their number, their kinds or their tables differ;
* the alert is changed when the bars it fired on differ, or the new program calls `bar.alert(` more often.

Then (1) the changed markers (and a changed alert) go first among the facts' events, so the two the line names are this
turn's, and (2) `changed_line` says every other changed part once: "`Signal line` has a value on 1,480 bars (newest
52.31)", "`Stop level` is drawn at 1.2", "12 labels are on the chart".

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
#: the most parts the sentence names; the rest are counted
CHANGED_SAID_MAX = 3
ALERT_KEY = "__alert"
#: the sentence's opening under a check line that has already named the bars (`reply_claims.DOOR_LINE` knows "Checked on")
SAME_BARS_LEAD = "Checked on the same bars for this change: "
_ALERT_CALL_RX = re.compile(r"\bbar\s*\.\s*alert\s*\(")
_KIND_WORDS = {"label": "labels", "line": "lines", "box": "boxes", "table": "tables", "polyline": "lines"}


def _code(source: str) -> str:
    return "\n".join(line.split("//", 1)[0] for line in source.splitlines())


def _same_column(a: Any, b: Any) -> bool:
    from api.services import door_self_verify as dsv
    a, b = list(a or []), list(b or [])
    return len(a) == len(b) and all(dsv._same(x, y) for x, y in zip(a, b))


def _run(source: str, rows: List[Mapping[str, Any]], sym: str, tf: str) -> Optional[Dict[str, Any]]:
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
        return ssl.run(source, rows, **supply(rows))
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
            if kind in dsv.FIRING_TYPES + ("barcolor",):
                parts.append({**part, "kind": "event", "on": len(dsv._fired(col))})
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
            parts.append({"key": ALERT_KEY, "label": "Alert", "kind": "alert", "new": not calls(old_source),
                          "on": len(fired(new))})
    except Exception:                                  # noqa: BLE001 -- what cannot be compared is not said
        return []
    return parts


def _events_first(events: Sequence[Mapping[str, Any]], keys: Sequence[str]) -> List[Mapping[str, Any]]:
    """``events`` with those of ``keys`` first, each group in its own order. An alert the check already put first (the
    member asked for it by name) stays first."""
    events = list(events or [])
    head = events[:1] if events and events[0].get("key") == ALERT_KEY else []
    rest = events[len(head):]
    return head + [e for e in rest if e.get("key") in keys] + [e for e in rest if e.get("key") not in keys]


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

        def compare() -> None:
            rows = _rows(facts)
            if rows is None:
                return
            new = _run(source, rows, facts["sym"], facts["tf"])
            old = _run(prior_source, rows, facts["sym"], facts["tf"]) if new is not None else None
            if new is not None and old is not None:
                got.append(changed_parts(new, old, len(rows), source, prior_source))

        worker = threading.Thread(target=compare, name="door-followup-parts", daemon=True)
        worker.start()
        worker.join(FOLLOWUP_CEILING_S)
        if not got or not got[0]:
            return verdict
        parts = got[0]
        keys = [p["key"] for p in parts if p["kind"] in ("event", "alert")]
        verdict.facts = {**facts, "changed": parts, "events": _events_first(facts.get("events") or [], keys)}
    except Exception:                                  # noqa: BLE001 -- the verdict as the check made it
        pass
    return verdict


def _named_first(facts: Mapping[str, Any]) -> List[str]:
    """The keys of the events `door_self_verify.verified_line` names (its own rule: no state, no raw name, two at most)."""
    from api.services import door_self_verify as dsv
    bars = facts.get("bars") or 0
    events = [e for e in facts.get("events") or [] if not (bars and e.get("on", e.get("count", 0)) > dsv.STATE_SHARE * bars)]
    named = [e for e in events if not dsv._RAW_NAME.search(str(e.get("label")))]
    return [str(e.get("key")) for e in (named[:2] or (events[:1] if len(events) == 1 else []))]


def _said(part: Mapping[str, Any], facts: Mapping[str, Any]) -> Optional[str]:
    from api.services import door_self_verify as dsv
    name = f"`{part['label']}`"
    if part["kind"] == "line":
        if not part.get("values"):
            return None                                # an empty line is the check's own finding, never said here
        return f"{name} has a value on {part['values']:,} bars (newest {dsv._fact_number(float(part['last']))})"
    if part["kind"] == "level":
        return f"{name} is drawn at {dsv._fact_number(float(part['at']))}"
    if part["kind"] in ("event", "alert"):
        event = next((e for e in facts.get("events") or [] if e.get("key") == part["key"]), None)
        if event is None or dsv._RAW_NAME.search(str(event.get("label"))):
            return None
        count, bars = int(event.get("count") or 0), facts.get("bars") or 0
        if not count:
            return f"{name} has not fired"
        if bars and event.get("on", count) > dsv.STATE_SHARE * bars:
            return f"{name} is on for {int(event.get('on', count)):,} bars"
        return (f"{name} fired {'once' if count == 1 else f'{count:,} times'}, "
                f"{'on' if count == 1 else 'most recently'} {event.get('last')}")
    if part["kind"] == "drawings":
        kinds = list(dict.fromkeys(_KIND_WORDS.get(k, k) for k in part.get("kinds") or []))
        one = part["count"] == 1
        if len(kinds) == 1:                            # "12 labels are on the chart"
            return f"{part['count']:,} {kinds[0][:-2 if kinds[0] == 'boxes' else -1] if one else kinds[0]} {'is' if one else 'are'} on the chart"
        return (f"{part['count']:,} drawing{'' if one else 's'} {'is' if one else 'are'} on the chart"
                + (f" ({', '.join(kinds)})" if kinds else ""))
    return None


def changed_line(facts: Any) -> Optional[str]:
    """The sentence for the parts a follow-up changed (``facts["changed"]``) that the check line has not already named:
    "Checked on the same bars for this change: ..." under the check's own line, else "On the last 1500 daily bars,
    ending 11 Dec, from this change: ...". None when there is nothing more to say. Never raises."""
    try:
        from api.services import door_self_verify as dsv
        if not isinstance(facts, Mapping) or not facts.get("changed") or not facts.get("bars") or not facts.get("tf"):
            return None
        if facts.get("quiet"):
            return None
        named = _named_first(facts) if not facts.get("results") else [str(e.get("key")) for e in facts.get("events") or []]
        said = [s for p in facts["changed"] if p.get("key") not in named for s in [_said(p, facts)] if s]
        if not said:
            return None
        more = len(said) - CHANGED_SAID_MAX
        listed = "; ".join(said[:CHANGED_SAID_MAX]) + (f"; and {more} more" if more > 0 else "")
        # one opening per reply: after the check's own line ("On the last 1500 daily bars, ...") the bars are not said again
        above = str(dsv.verified_line({k: v for k, v in facts.items() if k != "changed"}) or "")
        lead = SAME_BARS_LEAD if above.startswith("On the last ") else dsv._checked_on(facts) + "from this change: "
        return lead + listed + "."
    except Exception:                                  # noqa: BLE001 -- a note is never a failure
        return None
