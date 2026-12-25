"""⭐⭐ (2026-12-25, drive P6414x, set x challenge-X050) A SELF-CHECK REPAIR MAY NOT TAKE OUT WHAT THE DRAFT HAD.

A multi-timeframe table read n/a on its 15 min and hourly rows on a daily chart; the repair note asked for the reason in
one note row, and in 3 of 3 repairs the writer DELETED the two rows the member asked for, and the repair shipped. Nothing
caught it: `door_repair_choice.repair_is_worse` counts the check's findings (the repair had fewer), and
`door_followup_kept` compares a follow-up with the turn before, never a repair with its own draft.

`lost` runs the draft and the repaired program on the same bars (`script_server_lane.run`, the check's own bars) and lists
what the draft drew that the repair does not:

* a table ROW, by its first cell, when that text is written in the draft's own code (a row the member asked for is
  named in the program; a date or a number a row is labelled with is not) and no row of the repair carries the same
  words (the same label with another count, "Score 7/12" and "Score 9/16", is the same row);
* an OUTPUT, by its key or its label, that the draft showed (not hidden, a value on some bar; a bare `value` with no
  label, the placeholder a table-only build declares, is never one);
* a KIND of drawing (a table, labels, lines, boxes) the draft drew and the repair draws none of;
* the ALERT, when the draft's fired and the repair's never does.

Settings are not compared (the census over the stored repairs: 16 static hits, none real). A part the repair note itself
names next to "remove", "leave out", "take out" or "drop" is exempt: the repair was told to take it out.

What the turn does with a loss (`script_js_conversation.js_turn`, beside `repair_is_worse`): the DRAFT ships with its
honest finding line, so the member keeps what they asked for (route ``js:repair_kept_draft``). Except when the draft's
own finding is one that shows nothing or does not run (`door_repair_choice.SHOWS_NOTHING`: a runtime error, an empty
pane, a marker that never fires): that draft is no answer, so the repair ships and the reply says what it leaves out
(`said_line`, route ``js:repair_loss_said``).

Kill switch: ``DOOR_REPAIR_KEEPS=off``. Never raises; a run that cannot be made, or takes longer than `CEILING_S`, finds
nothing.
"""
from __future__ import annotations

import os
import re
import threading
from typing import Any, Dict, List, Mapping, Optional, Sequence

ENV = "DOOR_REPAIR_KEEPS"
#: the trace flags (`definition_conversation.JS_STEP_FLAGS`)
KEPT_DRAFT = "repair_kept_draft"
LOSS_SAID = "repair_loss_said"
#: where the parts lost ride on the trace (a list, never a route)
TRACE = "repair_lost"
#: the two runs together may take this long; past it nothing is found
CEILING_S = 8.0
#: the most parts the member's sentence names
MAX_SAID = 3
#: a row label longer than this, or of more words, is a note ("Stop is on the wrong side of price"), not a row
LABEL_MAX = 60
LABEL_WORDS = 5
_REMOVE = re.compile(r"\b(?:remove|removed|leave\s+(?:it|them|that|this|\w+)?\s*out|take\s+(?:it|them)?\s*out|drop|"
                     r"delete)\b", re.I)
_LETTERS = re.compile(r"[a-z]+")


def on() -> bool:
    try:
        return (os.environ.get(ENV) or "on").strip().lower() not in ("0", "off", "false", "no")
    except Exception:                                  # noqa: BLE001
        return True


# ------------------------------------------------------------------------------------------------ what a run drew
def row_labels(drawings: Any) -> List[str]:
    """The first cell of every row of every table a run drew (``drawings_raw``), in row order, stripped."""
    out: List[str] = []
    for d in drawings if isinstance(drawings, list) else []:
        if not isinstance(d, Mapping) or d.get("kind") != "table":
            continue
        firsts: Dict[Any, str] = {}
        for c in d.get("cells") or []:
            q = c.get("props") if isinstance(c, Mapping) and isinstance(c.get("props"), Mapping) else {}
            if isinstance(c, Mapping) and c.get("col") == 0 and isinstance(q.get("text"), str):
                firsts[c.get("row")] = q["text"].strip()
        out += [t for _, t in sorted(firsts.items(), key=lambda kv: (not isinstance(kv[0], int), kv[0]))
                if t and len(t) <= LABEL_MAX]
    return out


def _skeleton(label: str) -> str:
    """A label's words without its numbers: "Score 7/12" and "Score 9/16" are one row."""
    return " ".join(_LETTERS.findall(label.lower()))


def row_gone(label: str, now: Sequence[str]) -> bool:
    """Is the row labelled ``label`` gone from the rows ``now``? Not when its label is a note (`LABEL_WORDS`) or holds no
    words (a date, a number), and not when a row of ``now`` is the same row: the same words with other numbers ("Score
    7/12", "Score 9/16"), or the label with what it is read from added ("Stop" and "Stop (Today)")."""
    skel = _skeleton(label)
    if len(skel.replace(" ", "")) < 2 or len(label.split()) > LABEL_WORDS:
        return False
    low = label.strip().lower()
    for other in now:
        o = other.strip().lower()
        if o == low or _skeleton(other) == skel or (o.startswith(low) and o[len(low):len(low) + 2].strip()[:1] in "(:-"):
            return False
    return True


def _shown_outputs(run: Mapping[str, Any]) -> Dict[str, str]:
    """``{key: label}`` of the outputs a run shows: not hidden, a value on some bar, never a bare unlabelled value."""
    from api.services import door_self_verify as dsv
    meta, cols = run.get("meta") or {}, run.get("columns") or {}
    out: Dict[str, str] = {}
    for key, spec in dsv._outputs(meta if isinstance(meta, Mapping) else {}).items():
        if spec.get("hidden"):
            continue
        named = str(spec.get("label") or spec.get("title") or "").strip()
        if str(spec.get("type", "line")) == "value" and named.lower() in ("", key.lower()):
            continue                                   # the placeholder a drawing-only build declares (its label: its key)
        col = cols.get(key) or []
        if not any(v not in (None, False, 0) and not (isinstance(v, float) and v != v) for v in col):
            continue                                   # shows nothing on any bar: not a part the member has
        out[key] = dsv._label(key, spec)
    return out


def _fired(run: Mapping[str, Any]) -> bool:
    return any(bool(said) for said in (run.get("alerts") or {}).values()) if isinstance(run.get("alerts"), Mapping) \
        else bool(run.get("alerts"))


def _exempt(name: str, note: str) -> bool:
    """Does the repair note name this part beside a word that takes it out?"""
    if not name or not note:
        return False
    for sentence in re.split(r"(?<=[.;!?])\s+", note):
        if _REMOVE.search(sentence) and re.search(r"(?<![\w])" + re.escape(name.lower()) + r"(?![\w])", sentence.lower()):
            return True
    return False


def lost(draft: Any, repaired: Any, draft_source: Any, note: Any = "") -> List[Dict[str, Any]]:
    """What the ``draft`` run drew that the ``repaired`` run (same bars) does not: ``[{kind, label}]``, kind one of row,
    output, drawing, alert. [] when nothing is lost, either run is missing, or the switch is off. Never raises."""
    from api.services import door_self_verify as dsv
    try:
        if not on() or not isinstance(draft, Mapping) or not isinstance(repaired, Mapping):
            return []
        text, note = (draft_source if isinstance(draft_source, str) else ""), (note if isinstance(note, str) else "")
        out: List[Dict[str, Any]] = []
        was_d, now_d = draft.get("drawings") or {}, repaired.get("drawings") or {}
        was_kinds = set(was_d.get("kinds") or []) if int(was_d.get("count") or 0) else set()
        now_kinds = set(now_d.get("kinds") or []) if int(now_d.get("count") or 0) else set()
        for kind in sorted(was_kinds - now_kinds):
            word = dsv._FAMILY_WORDS.get(str(kind), str(kind))
            if not _exempt(word, note) and not _exempt(str(kind), note):
                out.append({"kind": "drawing", "label": word, "family": kind})
        if "table" in was_kinds and "table" in now_kinds:
            now_rows = row_labels(repaired.get("drawings_raw"))
            for label in dict.fromkeys(row_labels(draft.get("drawings_raw"))):
                if label in text and row_gone(label, now_rows) and not _exempt(label, note):
                    out.append({"kind": "row", "label": label})
        was_out, now_out = _shown_outputs(draft), _shown_outputs(repaired)
        now_keys = set(now_out) | set(dsv._outputs(repaired.get("meta") or {}))
        now_labels = {v.strip().lower() for v in now_out.values()}
        for key, label in was_out.items():
            if key in now_keys or label.strip().lower() in now_labels or _exempt(label, note) or _exempt(key, note):
                continue
            out.append({"kind": "output", "key": key, "label": label})
        if _fired(draft) and not _fired(repaired) and not _exempt("alert", note):
            out.append({"kind": "alert", "label": "Alert"})
        return out
    except Exception:                                  # noqa: BLE001 -- what cannot be compared is not said
        return []


# --------------------------------------------------------------------------------------------- running the two
def _bars(verdict: Any) -> Optional[List[Dict[str, Any]]]:
    """The bars the check read for ``verdict``, read again (`door_selfcheck_followup._rows`)."""
    from api.services import door_selfcheck_followup as sf
    facts = getattr(verdict, "facts", None)
    return sf._rows(facts) if isinstance(facts, Mapping) else None


def _run(source: Any, rows: List[Mapping[str, Any]], sym: str, tf: str) -> Optional[Dict[str, Any]]:
    from api.services import door_chart_reads as der
    from api.services import door_self_verify as dsv
    from api.services import script_server_lane as ssl
    try:
        if not isinstance(source, str) or dsv.BUILT_READ_LIST.search(source):
            return None
        supply = dsv.js_supply(source, sym, tf)
        if supply is None:
            return None
        return ssl.run(source, rows, raw_drawings=True, **supply(rows))
    except (ssl.ScriptRefused, der.NotSupplied, LookupError):
        return None


def check(draft_source: Any, repaired_source: Any, draft_verdict: Any, note: Any = "") -> List[Dict[str, Any]]:
    """`lost` over the two programs run on the bars the draft's check read, inside `CEILING_S`. [] whenever the
    comparison cannot be made: the switch, a check that did not run, the same program, a run refused. Never raises."""
    try:
        if (not on() or not isinstance(draft_source, str) or not isinstance(repaired_source, str)
                or draft_source.strip() == repaired_source.strip() or not getattr(draft_verdict, "ran", False)):
            return []
        facts = draft_verdict.facts
        got: List[List[Dict[str, Any]]] = []

        def compare() -> None:
            rows = _bars(draft_verdict)
            if rows is None:
                return
            old = _run(draft_source, rows, facts["sym"], facts["tf"])
            new = _run(repaired_source, rows, facts["sym"], facts["tf"]) if old is not None else None
            if old is not None and new is not None:
                got.append(lost(old, new, draft_source, note))

        worker = threading.Thread(target=compare, name="door-repair-keeps", daemon=True)
        worker.start()
        worker.join(CEILING_S)
        return list(got[0]) if got else []
    except Exception:                                  # noqa: BLE001
        return []


def last_note(messages: Any) -> str:
    """The repair note the last call answered (`script_js_conversation._with_repair`): '' when there is none."""
    try:
        for m in reversed(messages if isinstance(messages, list) else []):
            if not isinstance(m, Mapping) or m.get("role") != "user":
                continue
            content = m.get("content")
            if isinstance(content, str):
                return content
            for block in content if isinstance(content, list) else []:
                if isinstance(block, Mapping) and block.get("type") == "tool_result":
                    c = block.get("content")
                    return c if isinstance(c, str) else ""
            return ""
    except Exception:                                  # noqa: BLE001
        pass
    return ""


def draft_ships(draft_findings: Any) -> bool:
    """May the draft ship in place of a repair that lost a part? Not when its own finding is that it shows nothing or
    does not run (`door_repair_choice.SHOWS_NOTHING`): then the repair ships and says what it leaves out."""
    from api.services import door_repair_choice
    try:
        return not any(getattr(f, "code", f) in door_repair_choice.SHOWS_NOTHING for f in draft_findings or ())
    except Exception:                                  # noqa: BLE001
        return True


# ------------------------------------------------------------------------------------------------- what is said
def _name(part: Mapping[str, Any]) -> Optional[str]:
    from api.services import door_self_verify as dsv
    kind, label = part.get("kind"), str(part.get("label") or "").strip()
    if kind == "alert":
        return "the alert"
    if kind == "drawing":
        return f"the {label}" if label else None
    if not label or dsv._RAW_NAME.search(label):
        return None
    return ("the table row " if kind == "row" else "") + "`" + label.replace("`", "'") + "`"


def said_line(parts: Any) -> Optional[str]:
    """The ONE sentence the member reads when the repair that ships left a part out (the `door_followup_kept.said_line`
    style: plain names, no count it leans on): "This build leaves out the table row `15 min` and the table row
    `Hourly`." None when there is nothing to say. Never raises."""
    try:
        parts = [p for p in (parts or []) if isinstance(p, Mapping)]
        names = [n for n in dict.fromkeys(_name(p) for p in parts) if n]
        rest = len(parts) - len([p for p in parts if _name(p)])
        if not on() or not parts:
            return None
        shown = names[:MAX_SAID]
        extra = len(names) - len(shown) + rest
        if not shown:
            listed = f"{extra} part{'' if extra == 1 else 's'} it was asked to draw"
        elif extra > 0:
            listed = ", ".join(shown) + f" and {extra} more"
        else:
            listed = shown[0] if len(shown) == 1 else ", ".join(shown[:-1]) + " and " + shown[-1]
        return f"This build leaves out {listed}."
    except Exception:                                  # noqa: BLE001
        return None
