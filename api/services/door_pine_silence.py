"""THE PINE LANE'S HALF OF TWO SELF-CHECK RULES THE JAVASCRIPT LANE HAS.

(2026-12-21, shortfall triage theme 1: "alert never exercised" 54 grade notes, "problem flagged but shipped unrepaired"
29.) Both rules were written for a JavaScript program; a Pine script had neither.

1. AN OUTPUT THAT SHOWS NOTHING IS REPAIRED BEFORE IT IS SAID (`door_self_verify.SHOWS_NOTHING_CODES`). A plot with no
   value on any bar, or a shape that never fired, on the chart's whole history got its one repair only inside the hint
   budget (`soft_repair_fits`), so after a slow first call the script shipped with the finding as a note. `repair_wanted`
   says when the Pine turn starts that repair whenever a call fits the turn. Never for a part the chart withholds (no
   rewrite in Pine fixes that, `pine_cannot_draw`), and never for a signal quiet in a few held sessions only.

2. AN ALERT CONDITION IS COUNTED, ON THE LONGER HISTORY, AND SAID. An `alertcondition` draws nothing, so the engine's
   run holds no column of it and the check line never named it: "only the source confirms the alert". `counted` runs
   the script once more with one probe shape per condition (`probe_source`: `plotshape(<the condition>)` added at the
   end, for this run only) on the chart's longer history, and adds each condition to the facts' events under its own
   title: "`VI+ crosses above VI-` fired 6 times, most recently 4 Dec", or "has not fired". Put first when the ask names
   an alert. A condition that never fired is a fact, never a finding: rare is what an alert may be for.

The probe is never shown, saved or sent to the member. A script the probe run cannot answer (another symbol's bars, a
refusal) keeps the facts the check made.
"""
from __future__ import annotations

import re
from typing import Any, Dict, List, Mapping, Optional, Sequence, Tuple

PROBE_TITLE = "__uct_alert_"
ALERT_KEY = "__alert"
#: the most conditions one script is probed for
PROBES_MAX = 8
_CALL_RX = re.compile(r"(?m)^[ \t]*alertcondition[ \t]*\(")
_STRING_RX = re.compile(r"""^\s*(?:title\s*=\s*)?(["'])(.*)\1\s*$""", re.S)
_NAMED_ARG_RX = re.compile(r"^\s*([A-Za-z_]\w*)\s*=(?!=)\s*(.*)$", re.S)
#: a condition that reads where the chart ENDS cannot fire on a finished bar: its count says nothing
_LIVE_RX = re.compile(r"\b(?:barstate\s*\.\s*(?:islast|isrealtime|islastconfirmedhistory|isnew)|timenow|last_bar_index|"
                      r"last_bar_time)\b")
#: an ask that names an alert. The JavaScript lane's own list (`door_self_verify._ALERT_ASK_RX`) is read where it
#: exists, so the two lanes never disagree on what "asked for an alert" means; these are its words until then
_ASK_WORDS = r"\b(?:alerts?|alarms?|notif(?:y|ies|ication)s?|ping\s+me|tell\s+me\s+when|let\s+me\s+know)\b"


def asks_for_alert(message: Any) -> bool:
    from api.services import door_self_verify as dsv
    rx = getattr(dsv, "_ALERT_ASK_RX", None) or re.compile(_ASK_WORDS, re.I)
    return isinstance(message, str) and bool(rx.search(message))


def _without_comments(source: str) -> str:
    """The source with every `//` comment blanked (a `//` inside a string is kept), line for line."""
    out = []
    for line in source.splitlines():
        quote, i, cut = "", 0, len(line)
        while i < len(line):
            ch = line[i]
            if quote:
                if ch == "\\":
                    i += 1
                elif ch == quote:
                    quote = ""
            elif ch in "\"'":
                quote = ch
            elif ch == "/" and line[i + 1:i + 2] == "/":
                cut = i
                break
            i += 1
        out.append(line[:cut])
    return "\n".join(out)


def _arguments(code: str, start: int) -> Optional[List[str]]:
    """The top-level arguments of the call whose opening bracket is at ``start - 1``, or None when it never closes."""
    depth, quote, args, cur, i = 1, "", [], [], start
    while i < len(code):
        ch = code[i]
        if quote:
            cur.append(ch)
            if ch == "\\" and i + 1 < len(code):
                cur.append(code[i + 1])
                i += 1
            elif ch == quote:
                quote = ""
        elif ch in "\"'":
            quote = ch
            cur.append(ch)
        elif ch in "([{":
            depth += 1
            cur.append(ch)
        elif ch in ")]}":
            depth -= 1
            if depth == 0:
                args.append("".join(cur))
                return [a.strip() for a in args]
            cur.append(ch)
        elif ch == "," and depth == 1:
            args.append("".join(cur))
            cur = []
        else:
            cur.append(ch)
        i += 1
    return None


def alert_conditions(source: Any) -> List[Tuple[str, str]]:
    """``[(condition, title)]`` for each `alertcondition(...)` a Pine script declares, in order (comments not read): the
    condition as written (its first argument, or `condition=`), and its title (the second, or `title=`; "Alert N" when
    it is not a plain string). A condition that reads where the chart ends (`_LIVE_RX`) is left out. Never raises."""
    out: List[Tuple[str, str]] = []
    if not isinstance(source, str):
        return out
    try:
        code = _without_comments(source)
        for n, m in enumerate(_CALL_RX.finditer(code), 1):
            args = _arguments(code, m.end())
            if not args or not args[0]:
                continue
            named: Dict[str, str] = {}
            plain: List[str] = []
            for a in args:
                hit = _NAMED_ARG_RX.match(a)
                if hit:
                    named[hit.group(1)] = hit.group(2).strip()
                else:
                    plain.append(a)
            cond = named.get("condition") or (plain[0] if plain else "")
            raw = named.get("title") or (plain[1] if len(plain) > 1 else "")
            lit = _STRING_RX.match(raw)
            title = re.sub(r"\s+", " ", lit.group(2)).strip() if lit else ""
            cond = " ".join(cond.split())
            if cond and not _LIVE_RX.search(cond):
                out.append((cond, title or f"Alert {n}"))
    except Exception:                                  # noqa: BLE001 -- unreadable: no condition is probed
        return []
    return out[:PROBES_MAX]


def probe_source(source: str, conditions: Sequence[Tuple[str, str]]) -> str:
    """``source`` with one shape per alert condition added at its end, titled `PROBE_TITLE` and its number: what the
    engine is run on to count them. Never what the member is shown."""
    lines = [f'plotshape({cond}, title="{PROBE_TITLE}{i}")' for i, (cond, _title) in enumerate(conditions, 1)]
    return source.rstrip("\n") + "\n" + "\n".join(lines) + "\n"


def _probe_keys(meta: Mapping[str, Any]) -> Dict[int, str]:
    """``{condition number: output key}`` of the probe shapes in a run's meta."""
    out: Dict[int, str] = {}
    for key, spec in ((meta.get("outputs") or {}) if isinstance(meta, Mapping) else {}).items():
        label = spec.get("label") if isinstance(spec, Mapping) else None
        if isinstance(label, str) and label.startswith(PROBE_TITLE) and label[len(PROBE_TITLE):].isdigit():
            out[int(label[len(PROBE_TITLE):])] = str(key)
    return out


def counted(verdict: Any, source: Any, message: Any, chart: Any, bars: Optional[Sequence[Mapping[str, Any]]] = None) -> Any:
    """``verdict`` (the check of a Pine ``source``) with each alert condition as an event of its facts, counted on the
    chart's longer history (``bars`` when the check was given its own). The facts' other counts move to that history
    with them, so one line names one run. The verdict as it was when the script declares no alert condition, the check
    did not run or found a fault, or the probe run cannot answer. Never raises."""
    try:
        from api.services import door_self_verify as dsv
        from api.services import door_verify_engine as dve
        if not isinstance(verdict, dsv.Verdict) or not verdict.ran or verdict.skipped or verdict.findings:
            return verdict
        facts = verdict.facts
        conditions = alert_conditions(source)
        where = dsv.chart_of(chart)
        if not conditions or where is None or not isinstance(facts.get("bars"), int):
            return verdict
        sym, tf = where
        rows = list(bars) if bars is not None else dsv.read_history(sym, tf, dsv.confirm_cap(tf))
        if bars is None and len(rows) < facts["bars"]:
            rows = dsv.read_bars(sym, tf)              # no longer history is held: the check's own bars
        if len(rows) < facts["bars"]:
            return verdict
        own_exchange = dsv.Lookup().ask(None, dsv.read_exchange, sym)   # as the check binds the chart's symbol
        answer = dve.run({"lane": "pine", "source": probe_source(source, conditions), "bars": dve.chart_bars(rows),
                          "sym": sym, "tf": tf, "cut": 0, "rerunMs": 0, **dsv.pine_windows(),
                          **({"chartExchange": own_exchange} if own_exchange else {})})
        if not answer or not answer.get("ok"):
            return verdict
        meta, cols = answer.get("meta") or {}, answer.get("columns") or {}
        probes = _probe_keys(meta)
        if len(probes) != len(conditions):
            return verdict
        if len(rows) > facts["bars"]:
            # the longer run's counts for the script's own outputs too: the line names one run
            own = {**meta, "outputs": {k: s for k, s in (meta.get("outputs") or {}).items() if k not in probes.values()}}
            facts = {**facts, **dsv._facts(sym, tf, rows, own, cols, False),
                     "lookahead_checked": facts.get("lookahead_checked", False)}
        events = list(facts.get("events") or [])
        seen = {(e.get("count"), e.get("last")) for e in events if e.get("count")}
        alerts = []
        for i, (_cond, title) in enumerate(conditions, 1):
            fired = [x for x in dsv._fired(cols.get(probes[i])) if x < len(rows)]
            last = dsv._said_on(dsv.bar_date(rows[fired[-1]].get("t")), rows) if fired else None
            if fired and (len(fired), last) in seen:
                continue                               # a shape of the script already marks these very bars
            alerts.append({"key": f"{ALERT_KEY}:{i}", "label": title, "count": len(fired), "on": len(fired),
                           "last": last, "unmarked": True, **({"back": len(rows) - 1 - fired[-1]} if last else {})})
        if not alerts:
            return verdict
        verdict.facts = {**facts, "events": alerts + events if asks_for_alert(message) else events + alerts}
    except Exception:                                  # noqa: BLE001 -- the verdict as the check made it
        pass
    return verdict


def repair_wanted(verdict: Any) -> bool:
    """Does this Pine check hold an output that shows nothing on the whole history read (`SHOWS_NOTHING_CODES`), which a
    rewrite in Pine can fix (not a part the chart withholds)? Never raises."""
    try:
        from api.services import door_self_verify as dsv
        found = [f for f in getattr(verdict, "findings", None) or []
                 if getattr(f, "code", None) in dsv.SHOWS_NOTHING_CODES and not getattr(f, "sessions", 0)]
        return bool(found) and not all(dsv.pine_cannot_draw([dsv.finding_tag(f)]) for f in verdict.findings)
    except Exception:                                  # noqa: BLE001 -- a gate never breaks a turn
        return False
