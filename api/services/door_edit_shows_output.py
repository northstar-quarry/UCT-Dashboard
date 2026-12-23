"""(2026-12-23, rig edit_followup-D004) A FOLLOW-UP THAT EDITS A LINE THE BUILD LEFT OFF SHOWS THAT LINE.

A first build may leave a line off by default behind a switch of its own (a bool setting such as ``showMid`` that
starts ``false``, read by ``showWhen: 'showMid'`` on the output, or by a compute that returns the line only while it is
on). A follow-up then asks for that very line to be changed (another kind of average): the edit was made, the switch
still started off, and the member saw no line at all. The reply asked whether to switch it on, the self-check passed
with the edited line empty on every bar, and the line's new setting was greyed out until the member found the switch.
Both sides of a rig comparison failed it.

`plan` finds it by RUNNING the programs on the door's probe bars, never by reading the code: a bool setting that starts
off in both programs, an output that shows nothing at the defaults and something with that setting on, and whose values
(or declaration) with it on differ from the previous program's with it on: the output this turn edited. Only a LINE
that the previous program already had and already left off, behind a switch that brings on nothing else: an output
added this turn (a second average with its own off-by-default copies), a marker, and a rule's own switch that turns
on other parts are left as written (two such ideas in the rig archive: replay changes neither). Then:

* the setting's default becomes ``true`` (the setting stays, so the member can still hide the line), kept only when the
  run at the new defaults is the run with the switch on, and every OTHER output, every drawing, trade and alert is the
  same as the edited program's at its old defaults;
* the reply stops saying the line is off or offering to switch it on, and says it now starts on (`reply_after`);
* when the member's message asks for the line hidden or off, or the proof fails, the program stands as written and the
  reply is made to say the line is off (it never reads as shown), unless it already says so.

``DOOR_EDIT_SHOWS_OUTPUT=off`` turns it all off. Never raises: on any failure the program and reply stand as written.
"""
from __future__ import annotations

import os
import re
from typing import Any, Dict, List, Mapping, Optional, Sequence, Tuple

ENV = "DOOR_EDIT_SHOWS_OUTPUT"
#: the trace flag (a JavaScript step, `definition_conversation.JS_STEP_FLAGS`)
ROUTE = "edited_output_shown"

#: the member asks for the line kept hidden or off: the program is left as written
_KEEP_OFF = re.compile(
    r"\b(?:hid(?:e|es|den|ing)|invisible|off|disabled?|toggle(?:d|able)?)\b"
    r"|\b(?:do\s+not|don'?t|never|not)\s+(?:be\s+)?(?:show(?:n|ing)?|draw(?:n|ing)?|display(?:ed)?|plot(?:ted)?|visible)\b",
    re.I)
#: a sentence that says a line starts off, or offers to switch it on
_OFFISH = re.compile(
    r"\b(?:off by default|(?:still|starts?|stays?|left|is|are|kept|remains?)\s+(?:switched\s+|turned\s+)?off"
    r"|hidden by default|(?:shown|visible|on) by default"
    r"|(?:switch|turn)(?:ed|ing)?\s+(?:it\s+|them\s+|that\s+)?on)\b", re.I)
_SENTENCE = re.compile(r"(?<=[.!?])\s+")
_LINE_KINDS = ("line", "step", "area", "histogram", "value")


def on() -> bool:
    return os.environ.get(ENV, "").strip().lower() not in ("off", "0", "false", "no")


def _run(source: str, inputs: Optional[Mapping[str, Any]] = None) -> Optional[Dict[str, Any]]:
    """One run on the door's probe bars at the defaults (with ``inputs`` set over them), or None when it cannot be made
    here: a program that reads another symbol or timeframe is not run (its reads would be made up)."""
    from api.services import script_js_conversation as sjs
    from api.services import script_server_lane as ssl
    try:
        if not ssl.available() or sjs.declared_symbols(source) or sjs.declared_timeframes(source):
            return None
        bars = sjs._probe_bars()
        kwargs: Dict[str, Any] = {"ticker": sjs.PROBE_TICKER, "raw_drawings": True}
        data = sjs._probe_data_columns(sjs.declared_data(source), len(bars))
        if data:
            kwargs["data_columns"] = data
        if inputs:
            kwargs["inputs"] = dict(inputs)
        return ssl.run(source, bars, **kwargs)
    except Exception:                                  # noqa: BLE001 -- a program that does not run is not changed
        return None


def _meta(run: Mapping[str, Any], part: str) -> Dict[str, Mapping[str, Any]]:
    got = (run.get("meta") or {}).get(part) if isinstance(run.get("meta"), Mapping) else None
    return {str(k): v for k, v in (got or {}).items() if isinstance(v, Mapping)} if isinstance(got, Mapping) else {}


def _off_switches(run: Mapping[str, Any]) -> Dict[str, str]:
    """The bool settings that start off: key -> label."""
    return {k: str(s.get("label") or k) for k, s in _meta(run, "inputs").items()
            if s.get("type") == "bool" and s.get("default") is False}


def _shows(run: Mapping[str, Any], key: str, inputs: Mapping[str, Any]) -> bool:
    """Does output ``key`` show anything in this run: not hidden, its ``showWhen`` setting on, and a value on a bar (a
    marker or a background: one that fired)."""
    from api.services import door_self_verify as dsv
    spec = _meta(run, "outputs").get(key)
    if spec is None or spec.get("hidden") or spec.get("visible") is False:
        return False
    gate = spec.get("showWhen")
    if gate is not None:
        if not isinstance(gate, str):
            return False
        setting = _meta(run, "inputs").get(gate) or {}
        if not (inputs[gate] if gate in inputs else setting.get("default")):
            return False
    col = (run.get("columns") or {}).get(key)
    kind = str(spec.get("type") or "line")
    return bool(dsv._fired(col) if kind in dsv.FIRING_TYPES else dsv._finite(col))


def _same_col(a: Any, b: Any) -> bool:
    from api.services import door_self_verify as dsv
    a, b = list(a or []), list(b or [])
    return len(a) == len(b) and all(dsv._same(x, y) if not (isinstance(x, str) or isinstance(y, str)) else x == y
                                    for x, y in zip(a, b))


def _owned(column: str, keys: Sequence[str]) -> bool:
    """Is this run column one of ``keys`` outputs' own (the value, or its ``<key>__color`` and the like)?"""
    return any(column == k or column.startswith(k + "__") for k in keys)


def _with_default_on(source: str, key: str) -> Optional[str]:
    """``source`` with setting ``key``'s ``default: false`` written ``default: true``, inside its one declaration in
    ``inputs``; None when that cannot be done for certain."""
    from api.services import door_lints
    block = door_lints._inputs_block(source)
    if not block or source.count(block) != 1:
        return None
    decl = list(re.finditer(r"(?<![\w$])['\"]?" + re.escape(key) + r"['\"]?\s*:\s*\{[^{}]*\}", block))
    if len(decl) != 1:
        return None
    body = decl[0].group(0)
    if len(re.findall(r"\bdefault\s*:\s*false\b", body)) != 1:
        return None
    at = source.index(block) + decl[0].start()
    return source[:at] + re.sub(r"\bdefault(\s*):(\s*)false\b", r"default\1:\2true", body, count=1) + \
        source[at + len(body):]


def plan(prior_source: Any, source: Any, message: Any = "") -> Optional[Dict[str, Any]]:
    """What this follow-up did to an output a switch of the program's own leaves off: None when it did nothing of the
    kind. Else ``{"hits": [{switch, switch_label, outputs: [(key, label, kind)]}], "other_off_labels": the labels of the
    settings that still start off, "source": the program with each such switch starting on, or None when it is not
    changed, "why": "shown" | "asked_off" | "not_same" | "not_written"}``."""
    if (not isinstance(prior_source, str) or not isinstance(source, str) or not prior_source.strip()
            or source.strip() == prior_source.strip()):
        return None
    base, was = _run(source), _run(prior_source)
    if base is None or was is None:
        return None
    switches = {k: lab for k, lab in _off_switches(base).items() if k in _off_switches(was)}
    hits: List[Dict[str, Any]] = []
    for key, label in switches.items():
        flip, was_flip = _run(source, {key: True}), _run(prior_source, {key: True})
        if flip is None or was_flip is None:
            continue
        outs, was_outs = _meta(flip, "outputs"), _meta(was_flip, "outputs")
        edited, brought = [], 0
        for out, spec in outs.items():
            if _shows(base, out, {}) or not _shows(flip, out, {key: True}):
                continue                               # shows already, or this switch does not bring it on
            brought += 1
            if out not in _meta(was, "outputs") or _shows(was, out, {}):
                continue                               # new this turn, or it showed before: this turn chose it off
            if str(spec.get("type") or "line") not in _LINE_KINDS:
                continue                               # a marker the probe bars may never fire: not read here
            cols = [c for c in (flip.get("columns") or {}) if _owned(c, [out])]
            moved = (out not in was_outs or dict(spec) != dict(was_outs[out])
                     or any(not _same_col((flip.get("columns") or {}).get(c), (was_flip.get("columns") or {}).get(c))
                            for c in cols))
            if moved:
                edited.append((out, str(spec.get("label") or out), str(spec.get("type") or "line")))
        # the switch is this line's alone: one that also brings on a part the member did not touch is left as written
        if edited and len(edited) == brought:
            hits.append({"switch": key, "switch_label": label, "outputs": edited})
    if not hits:
        return None
    flipping = {h["switch"] for h in hits}
    others = [lab for k, lab in _off_switches(base).items() if k not in flipping]
    hits_ = {"hits": hits, "other_off_labels": others}
    if isinstance(message, str) and _KEEP_OFF.search(message):
        return {**hits_, "source": None, "why": "asked_off"}
    new = source
    for hit in hits:
        new = _with_default_on(new, hit["switch"]) if new is not None else None
    if new is None:
        return {**hits_, "source": None, "why": "not_written"}
    after = _run(new)
    shown = [o[0] for h in hits for o in h["outputs"]]
    flipped = _run(source, {h["switch"]: True for h in hits})
    if after is None or flipped is None or not _same_run(after, flipped, ()) or not _same_run(after, base, shown):
        return {**hits_, "source": None, "why": "not_same"}
    return {**hits_, "source": new, "why": "shown"}


def _same_run(a: Mapping[str, Any], b: Mapping[str, Any], apart: Sequence[str]) -> bool:
    """Every column but those of ``apart``, and the drawings, trades and alerts, the same in both runs."""
    ca, cb = a.get("columns") or {}, b.get("columns") or {}
    keys = {k for k in (*ca, *cb) if not _owned(k, apart)}
    return (all(_same_col(ca.get(k), cb.get(k)) for k in keys)
            and all(a.get(p) == b.get(p) for p in ("drawings", "drawings_raw", "trades", "alerts")))


def _names(hit_outputs: Sequence[Tuple[str, str, str]]) -> Tuple[str, bool]:
    names = [(f"the {lab}" if re.search(r"\blines?$", lab, re.I) else f"the {lab} line") if kind in _LINE_KINDS
             else f"'{lab}'" for _k, lab, kind in hit_outputs]
    said = names[0] if len(names) == 1 else ", ".join(names[:-1]) + " and " + names[-1]
    return said, len(names) > 1


def reply_after(reply: Any, got: Optional[Mapping[str, Any]], cap: int) -> Any:
    """The reply for what `plan` did. Shown: the sentences saying the line is off, or offering to switch it on, are
    taken out, and one sentence says it now starts on. Not shown: a reply that does not already say the line is off is
    given the sentence that does. Never raises."""
    try:
        if not isinstance(reply, str) or not got or not got.get("hits"):
            return reply
        from api.services import script_conversation as _sc
        hits = got["hits"]
        labels = [h["switch_label"] for h in hits]
        mentions = lambda s: any(lab.lower() in s.lower() for lab in labels)  # noqa: E731
        lines = []
        for h in hits:
            said, many = _names(h["outputs"])
            if got.get("source"):
                lines.append(f"'{h['switch_label']}' now starts on, so {said} {'are' if many else 'is'} drawn; turn it "
                             f"off in the settings to hide {'them' if many else 'it'}.")
            else:
                lines.append(f"{said[0].upper()}{said[1:]} {'are' if many else 'is'} off by default: turn on "
                             f"'{h['switch_label']}' in the settings to see {'them' if many else 'it'}.")
        if not got.get("source"):
            if mentions(reply) or _OFFISH.search(reply):
                return reply                           # it already says the line is off
            return _sc.said_with_line(reply, " ".join(lines), cap)
        others = _other_off_labels(got)
        kept = [s for s in _SENTENCE.split(reply.strip())
                if not ((mentions(s) or _OFFISH.search(s)) and not any(o.lower() in s.lower() for o in others))]
        body = " ".join(kept).strip()
        return _sc.said_with_line(body, " ".join(lines), cap) if body else " ".join(lines)
    except Exception:                                  # noqa: BLE001 -- the reply as written
        return reply


def _other_off_labels(got: Mapping[str, Any]) -> List[str]:
    return [lab for lab in got.get("other_off_labels") or [] if isinstance(lab, str) and lab.strip()]


def applied(prior_source: Any, source: Any, message: Any, reply: Any, cap: int) -> Tuple[Any, Any, Optional[str]]:
    """``(source, reply, why)`` for one follow-up: the program with the edited line shown when that is proved safe, the
    reply that says what is true of it, and why (`plan`'s ``why``), or the two as given and None. Never raises."""
    try:
        if not on():
            return source, reply, None
        got = plan(prior_source, source, message)
        if not got:
            return source, reply, None
        return (got["source"] or source), reply_after(reply, got, cap), got["why"]
    except Exception:                                  # noqa: BLE001 -- the program and reply as written
        return source, reply, None

