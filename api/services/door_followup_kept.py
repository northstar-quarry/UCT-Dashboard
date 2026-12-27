# -*- coding: utf-8 -*-
"""A FOLLOW-UP THAT ONLY ADDS OR SHOWS SOMETHING LEAVES THE PARTS THAT WERE THERE GIVING THE SAME RESULTS.

(2026-12-22, rig grades: "follow-up rewrite changed untouched logic", "a follow-up that only asked to show results in a
table rewrote a running stat's logic", "a follow-up that only added labels also silently changed when squeezes are
marked".) The edit checks that exist read what a program DECLARES: a setting or an output that is gone
(`script_js_conversation.lost_in_edit`), a declared look or bound that moved (`edit_keeps_rest`), the share of lines
rewritten (`script_conversation.rewrite_note`). None of them sees a rule that was rewritten under the same name.

`door_selfcheck_followup.with_changed_parts` already runs the previous program on the bars the check read. `kept_changes`
reads the two runs for each part that was THERE BEFORE the follow-up:

* an output (same key, else same label, else a new output of the same type with the very same values): a marker, a
  background or a bar colour CHANGED when the bars it is on differ; a line or a value when its numbers do;
* a legend value that became a row of a table: CHANGED when the row's number is not the value's last one;
* a row of a table both runs draw, by its label; the alert, by the bars it fired on;
* GONE: an output with no counterpart, a kind of drawing no longer drawn.

"UNASKED" IS READ NARROWLY, so a finding is rare (`unasked`). Most follow-ups are MEANT to move what is there ("make it
40 days", "only the first signal", "flip it"), and no reading of the words tells which outputs a new length feeds. So
nothing is judged unless the message plainly only ADDS or SHOWS something or turns a number into a setting
(`only_adds_or_shows`: it opens that way and holds no word that changes a rule), and then only when the member's words
name NONE of the parts that moved. Replayed over the 653 saved rig follow-ups whose two programs both run here, it
finds 18: none among the 367 turns graded PASS with no follow-up shortfall, 10 among the 47 graded with this shortfall.

What is done with a finding (`script_js_conversation.js_turn`): ONE repair while a call is left and the turn has room
(`repair_note`: which part, what it gave before and gives now, "put it back, make only the asked change"), with this
program as its fallback; and whenever the program that ships still carries one, ONE plain sentence in the reply
(`said_line`), never silence. Kill switch: ``DOOR_FOLLOWUP_KEPT=off``. Pure functions; ⛔ NEVER RAISES.
"""
from __future__ import annotations

import math
import os
import re
from typing import Any, Dict, List, Mapping, Optional

ENV = "DOOR_FOLLOWUP_KEPT"
#: (2026-12-27) the gone-row branch (`gone_rows`): a table row the previous turn drew and this one does not. OFF unless
#: set to on: a finding there sends the writer a repair note in a call master never made, and no rig drive has yet
#: measured it (the stored-repair replay compared repairs with their drafts, not follow-ups with the turn before)
GONE_ROW_ENV = "DOOR_FOLLOWUP_GONE_ROW"
#: where the findings ride on the check's facts (and so on the answer's ``verified``)
FACT = "kept_unasked"
#: where the raw comparison rides (every kept part that moved, asked for or not): the trace's own record
RAW_FACT = "kept_changed"
#: the most parts the repair note names, and the most the member's sentence does
MAX_NOTED = 5
MAX_SAID = 2
#: a line whose numbers differ on fewer bars than this share of the run is not a finding (a warm-up bar, a tie broken
#: the other way): a rule that was rewritten moves more than a bar or two of a continuous line
LINE_MIN_SHARE = 0.01

#: how a message that only adds or shows something opens...
_LEAD = (r"^\W*(?:(?:please|now|ok(?:ay)?|and|also|then|just|can\s+you|could\s+you|i\s+want\s+(?:you\s+)?to|"
         r"i(?:'d|\s+would)\s+like\s+(?:you\s+)?to)[,\s]+)*")
_ADDS = re.compile(_LEAD + r"(?:add|include|show|display|put|draw|plot|list|print|write|mark|label|count|tally|alert|"
                           r"notify|ping|tell|shade|fill|tint|colou?r|highlight|give)\b", re.I)
#: ...or it turns a number that is there into a setting ("make the 70 a setting", "let me change the levels in the settings")
_EXPOSES = re.compile(r"\b(?:an?|as\s+an?|into\s+an?|its\s+own)\s+(?:setting|input|option|parameter)s?\b|"
                      r"\b(?:in|from)\s+(?:the\s+)?settings\b|\b(?:adjustable|configurable|editable)\b", re.I)
#: ...and holds none of these: a word that changes, narrows, replaces or removes what is there, or names what a rule
#: is made of. One of them and nothing is judged (the list errs wide on purpose)
_CHANGES = re.compile(
    r"\b(?:only|instead|rather|chang\w+|replac\w+|swap\w*|switch\w*|us(?:e|es|ing)|remov\w+|delet\w+|drop\w*|hid\w+|"
    r"without|no\s+(?:longer|more)|stop\w*|flip\w*|invert\w*|revers\w+|undo|revert\w*|reset\w*|restor\w+|back\s+to|"
    r"actually|fix\w*|wrong|bug\w*|broken|should|must|needs?|requir\w+|filter\w*|condition\w*|rules?|unless|except\w*|"
    r"ignor\w+|skip\w*|wait\w*|hold\w*|held|delay\w*|confirm\w*|smooth\w*|round\w*|limit\w*|cap(?:ped|s)?|"
    r"at\s+(?:least|most)|length\w*|period\w*|look-?back|window|timeframe|weekly|daily|monthly|hourly|intraday|"
    r"faster|slower|tighter|looser|strict\w*|sensitiv\w+|targets?|exits?|entr(?:y|ies)|trail\w*|sizing|risk|"
    r"commission\w*|slippage|fees?|fewer|less|more\s+often|anchor\w*|recalculat\w+|recomput\w+|redefin\w+|"
    r"rewrit\w+|redo|simplif\w+|overhaul|everything|whole|convert\w*|adjust\w*|tweak\w*|tune|rais\w+|lower\s+the|"
    r"increas\w+|decreas\w+|reduc\w+|doubl\w+|halv\w+|extend\w*|shorten\w*|bigger|smaller|higher|wider|narrower)\b",
    re.I)
#: a table cell that says "no number here"
_BLANK_CELL = re.compile(r"^\s*(?:n/?a|none|null|nan|-+|\u2014|\u2013|)\s*$", re.I)
_CELL_NUMBER = re.compile(r"[-+\u2212]?\d[\d,]*(?:\.\d+)?|[-+\u2212]?\.\d+")


def on() -> bool:
    try:
        return (os.environ.get(ENV) or "on").strip().lower() not in ("0", "off", "false", "no")
    except Exception:                              # noqa: BLE001
        return True


def gone_row_on() -> bool:
    """Is the gone-row branch on? Only when `GONE_ROW_ENV` says so (1, on, true, yes); unset is off."""
    try:
        return (os.environ.get(GONE_ROW_ENV) or "").strip().lower() in ("1", "on", "true", "yes")
    except Exception:                              # noqa: BLE001
        return False


# ----------------------------------------------------------------------------------------- what the words ask for
def only_adds_or_shows(message: Any) -> bool:
    """Do the member's words plainly only ADD or SHOW something, or turn a number into a setting, with no word that
    changes a rule (`_CHANGES`)? Only then is a moved part a finding. Never raises (False)."""
    try:
        if not isinstance(message, str) or not message.strip() or len(message) > 400:
            return False
        if _CHANGES.search(message):
            return False
        return bool(_ADDS.search(message) or _EXPOSES.search(message))
    except Exception:                              # noqa: BLE001
        return False


def _named(message: str, part: Mapping[str, Any]) -> bool:
    """Do the member's words name this part: a word of its label or its key (`edit_keeps_rest._names`)?"""
    from api.services import edit_keeps_rest
    key = str(part.get("key") or "")
    return edit_keeps_rest._names(message, "" if key.startswith("__") else key, str(part.get("label") or ""))


def unasked(changes: Any, message: Any) -> List[Dict[str, Any]]:
    """The ``changes`` (`kept_changes`) that the member's words did not ask for: all of them when the message only adds
    or shows something and names none of the parts that moved; otherwise none. Never raises ([])."""
    try:
        parts = [c for c in (changes or []) if isinstance(c, Mapping)]
        if not on() or not parts or not only_adds_or_shows(message):
            return []
        if any(_named(message, c) for c in parts):
            return []                              # the words are about one of them: the others may follow from it
        return [dict(c) for c in parts]
    except Exception:                              # noqa: BLE001
        return []


# --------------------------------------------------------------------------------------------- reading two runs
def _visible(meta: Any) -> Dict[str, Mapping[str, Any]]:
    from api.services import door_self_verify as dsv
    return {k: s for k, s in dsv._outputs(meta if isinstance(meta, Mapping) else {}).items() if not s.get("hidden")}


def _is_event(kind: str) -> bool:
    from api.services import door_self_verify as dsv
    return kind in dsv.FIRING_TYPES + ("barcolor",)


def _on_bars(col: Any, n: int) -> List[int]:
    from api.services import door_self_verify as dsv
    return dsv._fired(list(col or [])[:n])


def _numbers(col: Any, n: int) -> List[Optional[float]]:
    return [float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) else None
            for v in list(col or [])[:n]]


def _bars_apart(a: List[Optional[float]], b: List[Optional[float]]) -> int:
    from api.services import door_self_verify as dsv
    return sum(1 for x, y in zip(a, b) if not dsv._same(x, y)) + abs(len(a) - len(b))


def _last(col: List[Optional[float]]) -> Optional[float]:
    return next((v for v in reversed(col) if v is not None), None)


def _rows(run: Mapping[str, Any]) -> Dict[str, str]:
    """``{row label, lower case: its value}`` over the two-column tables a run drew; a label two rows share is left out."""
    out: Dict[str, str] = {}
    twice = set()
    for table in (run.get("drawings") or {}).get("tables") or []:
        for row in table or []:
            if not isinstance(row, (list, tuple)) or len(row) < 2:
                continue
            label = str(row[0]).strip().lower()
            if label in out or label in twice:
                out.pop(label, None)
                twice.add(label)
            elif label:
                out[label] = str(row[1])
    return out


def _row_names(run: Mapping[str, Any]) -> List[str]:
    """The first cell of every table row a run drew: off the drawings when the run kept them (any number of columns),
    else the two-column tables' labels (`_rows`)."""
    from api.services import door_repair_keeps
    raw = run.get("drawings_raw")
    return door_repair_keeps.row_labels(raw) if isinstance(raw, list) else list(_rows(run))


def gone_rows(old: Any, new: Any) -> List[str]:
    """(2026-12-25) The table rows ``old`` drew that ``new`` does not, by their first cell, while ``new`` still draws a
    table (a table gone altogether is the drawing that is gone), read as `door_repair_keeps.row_gone` reads it."""
    from api.services import door_repair_keeps
    try:
        if not isinstance(old, Mapping) or not isinstance(new, Mapping):
            return []
        now = _row_names(new)
        if not now:
            return []
        return [label for label in dict.fromkeys(_row_names(old)) if door_repair_keeps.row_gone(label, now)]
    except Exception:                              # noqa: BLE001
        return []


def _cell_differs(was: float, cell: str) -> Optional[bool]:
    """Is a table cell another number than ``was``? Read at the cell's own precision, as a percent of a fraction too.
    None when the cell holds no one number (nothing is said of it)."""
    if _BLANK_CELL.match(cell):
        return True
    found = _CELL_NUMBER.findall(cell)
    if len(found) != 1:
        return None
    text = found[0].replace(",", "").replace("\u2212", "-")
    try:
        shown = float(text)
    except ValueError:
        return None
    decimals = len(text.split(".", 1)[1]) if "." in text else 0
    scales = (1.0, 100.0) if "%" in cell else (1.0,)
    return not any(abs(was * k - shown) <= 0.5 * 10 ** -decimals + 1e-9 * max(1.0, abs(was * k)) for k in scales)


def _g(v: Optional[float]) -> str:
    return "no value" if v is None else f"{v:.4g}"


def kept_changes(new: Any, old: Any, n_bars: int) -> List[Dict[str, Any]]:
    """What a follow-up did to each part that was there before it, from the two runs on the same bars: ``[{key, label,
    kind, status, ...}]`` with ``status`` "changed" or "gone" and ``kind`` one of event, line, value, row, drawing,
    alert. A part that gives what it gave is not listed, and neither is one that was only renamed, restyled or moved
    into a table with its number. Never raises ([])."""
    from api.services import door_self_verify as dsv
    out: List[Dict[str, Any]] = []
    try:
        if not isinstance(new, Mapping) or not isinstance(old, Mapping) or n_bars <= 0:
            return []
        was_outs, now_outs = _visible(old.get("meta")), _visible(new.get("meta"))
        was_cols, now_cols = old.get("columns") or {}, new.get("columns") or {}
        by_label: Dict[str, str] = {}
        for key, spec in now_outs.items():
            by_label.setdefault(dsv._label(key, spec).strip().lower(), key)
        was_rows, now_rows = _rows(old), _rows(new)
        taken = set()
        for key, spec in was_outs.items():
            kind, label = str(spec.get("type", "line")), dsv._label(key, spec)
            if kind == "hline":
                continue                           # a level is a declared number: `edit_keeps_rest` reads it
            event = _is_event(kind)
            part = {"key": key, "label": label, "kind": "event" if event else ("value" if kind == "value" else "line")}
            was_on, was_vals = _on_bars(was_cols.get(key), n_bars), _numbers(was_cols.get(key), n_bars)
            now_key = key if key in now_outs else by_label.get(label.strip().lower())
            if now_key is None:                    # under a new name: the same type with the very same values
                for other, other_spec in now_outs.items():
                    if other in was_outs or other in taken or str(other_spec.get("type", "line")) != kind:
                        continue
                    same = (_on_bars(now_cols.get(other), n_bars) == was_on if event
                            else not _bars_apart(_numbers(now_cols.get(other), n_bars), was_vals))
                    if same and (was_on if event else any(v is not None for v in was_vals)):
                        now_key = other
                        break
            if now_key is None:
                row = now_rows.get(label.strip().lower())
                last = _last(was_vals)
                if kind == "value" and row is not None and label.strip().lower() not in was_rows:
                    differs = _cell_differs(last, row) if last is not None else None
                    if differs:                    # the legend value became a table row with another number
                        out.append({**part, "status": "changed", "was": _g(last), "now": row.strip() or "no value"})
                    continue
                if kind == "value" and now_rows and not was_rows:
                    continue                       # a table was added and the value left the legend: moved, not judged
                out.append({**part, "status": "gone"})
                continue
            taken.add(now_key)
            if event != _is_event(str(now_outs[now_key].get("type", "line"))):
                continue                           # another kind of output altogether: the declared type's check
            if event:
                now_on = _on_bars(now_cols.get(now_key), n_bars)
                if now_on != was_on:
                    out.append({**part, "status": "changed", "was": len(was_on), "now": len(now_on),
                                "bars": len(set(now_on) ^ set(was_on))})
                continue
            now_vals = _numbers(now_cols.get(now_key), n_bars)
            apart = _bars_apart(now_vals, was_vals)
            last_moved = not dsv._same(_last(now_vals), _last(was_vals))
            if apart >= max(1.0, LINE_MIN_SHARE * n_bars) or (kind == "value" and apart and last_moved):
                out.append({**part, "status": "changed", "bars": apart, "was": _g(_last(was_vals)),
                            "now": _g(_last(now_vals))})
        for label, cell in was_rows.items():
            if label in now_rows and now_rows[label].strip() != cell.strip():
                out.append({"key": "__row", "label": label, "kind": "row", "status": "changed",
                            "was": cell.strip(), "now": now_rows[label].strip()})
        for label in gone_rows(old, new) if gone_row_on() else []:   # (2026-12-25) drawn before, not now
            out.append({"key": "__row", "label": label, "kind": "row", "status": "gone"})
        was_drawn, now_drawn = old.get("drawings") or {}, new.get("drawings") or {}
        for family in was_drawn.get("kinds") or []:
            if int(was_drawn.get("count") or 0) and family not in (now_drawn.get("kinds") or []):
                out.append({"key": "__drawing", "label": dsv._FAMILY_WORDS.get(str(family), str(family)),
                            "kind": "drawing", "status": "gone"})
        fired = lambda run: sorted(i for i, said in (run.get("alerts") or {}).items() if said)  # noqa: E731
        if fired(old) and fired(new) != fired(old):
            out.append({"key": "__alert", "label": "Alert", "kind": "alert",
                        "status": "changed" if fired(new) else "gone", "was": len(fired(old)), "now": len(fired(new))})
    except Exception:                              # noqa: BLE001 -- what cannot be compared is not said
        return []
    return out


def mark(verdict: Any, message: Any) -> Any:
    """``verdict`` with ``facts["kept_unasked"]``: the kept parts this follow-up moved that the member's words did not
    ask for (`unasked` over ``facts["kept_changed"]``, which `door_selfcheck_followup.with_changed_parts` left). The
    verdict as it was when there are none. Never raises."""
    try:
        facts = getattr(verdict, "facts", None)
        if not isinstance(facts, Mapping) or not facts.get(RAW_FACT):
            return verdict
        found = unasked(facts.get(RAW_FACT), message)
        if found:
            verdict.facts = {**facts, FACT: found}
    except Exception:                              # noqa: BLE001
        pass
    return verdict


def findings(verdict: Any) -> List[Dict[str, Any]]:
    """The unasked changes a checked verdict carries ([] for none, and when the switch is off)."""
    try:
        facts = getattr(verdict, "facts", None)
        got = facts.get(FACT) if isinstance(facts, Mapping) and on() else None
        return [p for p in got if isinstance(p, Mapping)] if isinstance(got, list) else []
    except Exception:                              # noqa: BLE001
        return []


# ------------------------------------------------------------------------------------------------- what is said
def _tick(label: str) -> str:
    return "`" + label.replace("`", "'") + "`"


def _what_moved(part: Mapping[str, Any]) -> str:
    """One finding as the writer reads it: the part, what it gave before and what it gives now."""
    name, kind = _tick(str(part.get("label") or part.get("key") or "")), part.get("kind")
    if part.get("status") == "gone":
        return (f"the {part.get('label')} the working script drew are no longer drawn" if kind == "drawing"
                else "the alert no longer fires" if kind == "alert"
                else f"the table row {name} is no longer drawn" if kind == "row" else f"{name} is gone")
    if kind == "event":
        return f"{name} was on {part.get('was')} bars and is now on {part.get('now')}"
    if kind == "alert":
        return f"the alert fired on {part.get('was')} bars and now fires on {part.get('now')}"
    if kind == "row":
        return f"the table row {name} read {part.get('was')} and now reads {part.get('now')}"
    return f"{name} last read {part.get('was')} and now reads {part.get('now')}"


def repair_note(parts: Any) -> Optional[str]:
    """The ONE repair for a follow-up that moved parts the member did not ask about. None when there are none."""
    try:
        parts = [p for p in (parts or []) if isinstance(p, Mapping)]
        if not parts:
            return None
        more = len(parts) - MAX_NOTED
        listed = "; ".join(_what_moved(p) for p in parts[:MAX_NOTED]) + (f"; and {more} more" if more > 0 else "")
        return ("[js:edit-kept-values] The member's request only adds or shows something, but run beside the working "
                f"script on the same bars this program changed what parts that were already there give: {listed}. The "
                "member did not ask for that. Put each of them back to exactly what the working script in <current_script> "
                "computes (copy its lines for them) and make only the asked change. If one truly had to change for "
                "the asked change to work, keep it and say so plainly in `reply`.")
    except Exception:                              # noqa: BLE001
        return None


def _member_name(part: Mapping[str, Any]) -> Optional[str]:
    """How the member's sentence names a part, or None for a name they would not say (a raw variable, a formula)."""
    from api.services import door_self_verify as dsv
    kind, label = part.get("kind"), str(part.get("label") or "").strip()
    if kind == "alert":
        return "the alert"
    if kind == "drawing":
        return f"the {label}" if label else None
    if not label or dsv._RAW_NAME.search(label):
        return None
    return ("the table row " if kind == "row" else "") + _tick(label)


def said_line(facts: Any) -> Optional[str]:
    """The ONE sentence the member reads when the program that ships still moved kept parts they did not ask about:
    "This change also altered `Best open gain`, which your message did not ask to change." None when there are none.
    It holds no count and leans on no other sentence, so the dock keeps it whole. Never raises."""
    try:
        if not on() or not isinstance(facts, Mapping):
            return None
        parts = [p for p in (facts.get(FACT) or []) if isinstance(p, Mapping)]
        if not parts:
            return None
        gone = [n for n in dict.fromkeys(_member_name(p) for p in parts if p.get("status") == "gone") if n]
        moved = [n for n in dict.fromkeys(_member_name(p) for p in parts if p.get("status") != "gone") if n]
        unnamed = len(parts) - len([p for p in parts if _member_name(p)])

        def listed(names: List[str], rest: int) -> str:
            shown = names[:MAX_SAID]
            extra = len(names) - len(shown) + rest
            if not shown:
                return f"{extra} part{'' if extra == 1 else 's'} that {'was' if extra == 1 else 'were'} already there"
            tail = f" and {extra} more" if extra > 0 else ""
            return (" and ".join(shown) if not tail else ", ".join(shown)) + tail

        if moved or (unnamed and not gone):
            said = f"This change also altered {listed(moved, unnamed)}"
            if gone:
                said += f" and took out {listed(gone, 0)}"
        else:
            said = f"This change also took out {listed(gone, unnamed)}"
        return said + ", which your message did not ask to change."
    except Exception:                              # noqa: BLE001 -- a note is never a failure
        return None
