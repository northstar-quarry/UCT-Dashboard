# -*- coding: utf-8 -*-
"""(2026-12-22, logic-misreads class 7: "the follow-up did not propagate") A RULE OVER ALL THE LINES REACHES THE LINE A
FOLLOW-UP ADDS.

A build drew two moving averages and coloured the candles when price was above both
(`const up = bar.close > a && bar.close > b`). The member asked for a third line; the edit added it and left the
candle rule naming only the first two, because the edit task asks for everything not asked to stay line for line. In
every graded sample of that ask the grader named the left-out line.

THE CHECK (`findings`), on the prior program and the edited one, read off the text the way the door reads every
program (`edit_keeps_rest.js_declaration`, its `_split` / `_close`):

  * the line-like outputs (`line`, `step`, `histogram`, `area`) and the variable each returns, in both programs;
  * an ADDED output is one new in the edited program whose variable no prior output returned;
  * it fires when a comparison joined by `&&` / `||` in the edited program names the variables of EVERY prior output
    (at least two) and not the added one, and the added one is bound to the same call family (`bar.tfTa`, `bar.tf`,
    `bar.ta`) as the prior ones.

Measured over the 476 saved follow-up edit pairs: 9 fires, all on the one ask above, and the grader names the left-out
line in each; 0 fires on the other 467. A wider rule ("a changed expression whose structural twin stayed") was tried
on the same pairs and fired once, on a member who named one of the twins: it is not here.

Never on a first build, and never when the member's words keep the rule to some lines ("only on the daily", "just the
upper band", "keep the candle rule on the first two"). A finding gets ONE repair (`repair_note`); a program that ships
with it still standing says so in one plain sentence (`member_line`) unless the reply already does (`reply_says`).
Kill switch: ``DOOR_EDIT_PROPAGATION=off`` (no fact in the edit task, no check). Pure functions; NEVER RAISES.
"""
from __future__ import annotations

import os
import re
from typing import Any, Dict, List, Mapping, Optional, Sequence

ENV = "DOOR_EDIT_PROPAGATION"
CODE = "edit-not-propagated"
#: the one fact the edit task carries while this is on (`script_conversation.edit_text`, the JavaScript lane)
EDIT_FACT = ("A rule over all the lines or conditions includes one the member adds; a changed rule changes wherever it "
             "is computed; `reply` names any place kept as it was.")
#: output types that draw a value a rule can compare against
_LINE_TYPES = ("line", "step", "histogram", "area")
_BOUND = re.compile(r"\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=")
_IDENT = re.compile(r"(?<![.\w$])([A-Za-z_$][\w$]*)")
_JOINED = re.compile(r"&&|\|\|")
_COMPARES = re.compile(r"[<>]=?")
#: the member's words keep the change to some places: no finding
_SCOPED = re.compile(
    r"\b(?:only|just|solely)\s+(?:(?:on|for|to|in|at)\s+)?(?:the|this|that|my|one|first|second|upper|lower|top|bottom|"
    r"daily|weekly|monthly|hourly|intraday|long|short)\b"
    r"|\b(?:keep|leave)\b[^.?!]{0,40}\b(?:rule|condition|colou?r(?:ing)?|candles?|background|signal|alert|marker)s?\b"
    r"|\b(?:not|don'?t|do not|never|without)\b[^.?!]{0,30}\b(?:in|into|part of|affect|change|include)\w*\b[^.?!]{0,20}"
    r"\b(?:rule|condition|colou?r(?:ing)?|candles?|background|signal|alert|marker)s?\b"
    r"|\bseparately\b|\bon its own\b|\bindependent(?:ly)?\b", re.I)
#: a reply sentence that says the rule was left as it was
_KEPT_WORD = re.compile(r"\b(?:still|only|not|n't|leave|leaves|left|kept|keeps?|stays?|unchanged|out of|excluded?)\b", re.I)
_RULE_WORD = re.compile(r"\b(?:rule|condition|colou?r(?:ing|s)?|candles?|background|signal|alert|marker|shading|"
                        r"first two|other two|both|original)\b", re.I)


def on() -> bool:
    try:
        return (os.environ.get(ENV) or "on").strip().lower() not in ("0", "off", "false", "no")
    except Exception:                              # noqa: BLE001
        return True


def scoped(message: Any) -> bool:
    """Do the member's words keep the change to some places ("only on the daily", "keep the candle rule as is")?"""
    return isinstance(message, str) and bool(_SCOPED.search(message))


def _plain(value: Optional[str]) -> str:
    return (value or "").strip().strip("'\"`")


def _outputs(source: str) -> Dict[str, Dict[str, str]]:
    """``{key: {type, label}}`` of the line-like outputs the program declares with a type."""
    from api.services import edit_keeps_rest as ekr
    decl = ekr.js_declaration(source) or {}
    out: Dict[str, Dict[str, str]] = {}
    for key, props in (decl.get("outputs") or {}).items():
        kind = _plain(props.get("type"))
        if kind in _LINE_TYPES:
            out[key] = {"type": kind, "label": _plain(props.get("label"))}
    return out


def _labels(source: str) -> Dict[str, str]:
    """``{key: label}`` of every output the program declares (a key stands for a label it does not give)."""
    from api.services import edit_keeps_rest as ekr
    return {k: _plain(p.get("label")) or k for k, p in ((ekr.js_declaration(source) or {}).get("outputs") or {}).items()}


def _returned(code: str) -> Dict[str, List[str]]:
    """``{output key: the variables its value names, in order}`` off the program's last ``return {...}``."""
    from api.services import edit_keeps_rest as ekr
    starts = [m.end() - 1 for m in re.finditer(r"\breturn\s*\{", code)]
    if not starts:
        return {}
    end = ekr._close(code, starts[-1])
    if end < 0:
        return {}
    bound = set(_BOUND.findall(code))
    out: Dict[str, List[str]] = {}
    for piece in ekr._split(code[starts[-1] + 1:end - 1]):
        m = re.match(r"(?:['\"]([^'\"]+)['\"]|([A-Za-z_$][\w$]*))\s*:(.*)$", piece, re.S)
        if not m:
            continue
        names = [x for x in _IDENT.findall(m.group(3)) if x in bound]
        if names:
            out[m.group(1) or m.group(2)] = names
    return out


def _family(code: str, var: str) -> Optional[str]:
    """The call a variable is bound to, to two parts: ``const a = bar.tfTa(...)`` -> 'bar.tfTa', ``bar.ta.ema`` -> 'bar.ta'."""
    m = re.search(r"\b(?:const|let|var)\s+(?:[^=;\n]*?[,\s{])?" + re.escape(var) + r"\s*=\s*([\w$.]+)\s*\(", code)
    return ".".join(m.group(1).split(".")[:2]) if m else None


def _names(var: str, line: str) -> bool:
    return re.search(r"(?<![\w$.])" + re.escape(var) + r"(?![\w$])", line) is not None


def findings(prior_source: Any, source: Any, message: Any = None) -> List[Dict[str, Any]]:
    """Each output the edit ADDED that a rule over every prior output leaves out: ``{code, key, label, var, line, rule,
    kept: [labels], used_by: [labels]}``, one per added output. [] when off, on a first build, when the words scope
    the change, or when either program cannot be read. Never raises."""
    try:
        if not on() or not isinstance(prior_source, str) or not isinstance(source, str) or scoped(message):
            return []
        from api.services import edit_keeps_rest as ekr
        was_code, now_code = ekr._uncomment(prior_source), ekr._uncomment(source)
        was_out, now_out = _outputs(prior_source), _outputs(source)
        was_ret, now_ret = _returned(was_code), _returned(now_code)
        was = {k: was_ret[k][0] for k in was_out if k in was_ret}
        now = {k: now_ret[k][0] for k in now_out if k in now_ret}
        added = [(k, v) for k, v in now.items() if k not in was and v not in was.values()]
        old_vars = [v for k, v in now.items() if k in was]
        if not added or len(was) < 2 or len(old_vars) < 2:
            return []
        families = {_family(now_code, v) for v in old_vars} - {None}
        out: List[Dict[str, Any]] = []
        for raw in now_code.split("\n"):
            line = raw.strip()
            if not (_JOINED.search(line) and _COMPARES.search(line)) or not all(_names(v, line) for v in old_vars):
                continue
            rule = (re.match(r"(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=", line) or [None, None])[1]
            for key, var in added:
                if _names(var, line) or any(f["key"] == key for f in out) or _family(now_code, var) not in families:
                    continue
                labels = _labels(source)
                used_by = [labels.get(k) or k for k, names in now_ret.items() if rule in names] if rule else []
                out.append({"code": CODE, "key": key, "label": now_out[key]["label"] or key, "var": var,
                            "line": line[:120], "rule": rule,
                            "kept": [was_out[k]["label"] or k for k in was], "kept_vars": old_vars,
                            "used_by": used_by})
        return out
    except Exception:                              # noqa: BLE001 -- a check never breaks a turn
        return []


def _and(items: Sequence[str]) -> str:
    items = [i for i in items if i]
    return items[0] if len(items) == 1 else ", ".join(items[:-1]) + " and " + items[-1] if items else ""


def repair_note(found: Sequence[Mapping[str, Any]], label: str = "js") -> Optional[str]:
    """The one repair's note (under 40 words), naming the added output and the rule that leaves it out."""
    if not found:
        return None
    f = found[0]
    where = f"`{f['rule']}`" if f.get("rule") else f"`{f['line'][:40]}`"
    olds = _and([f"`{v}`" for v in f.get("kept_vars") or []]) or _and(f["kept"])
    return (f"[{label}:{CODE}] You added the {f['label']} (`{f['var']}`), but {where} still names only {olds}. Apply "
            f"the same rule to `{f['var']}` there, or say in `reply` why it stays out.")


def member_line(found: Sequence[Mapping[str, Any]]) -> Optional[str]:
    """The plain sentence a program that ships with the finding says ("I added ...; ... still uses ...")."""
    if not found:
        return None
    f = found[0]
    rule = f"the {_and(f['used_by'])} rule" if f.get("used_by") else "the rule built on them"
    return (f"I added the {f['label']}; {rule} still uses only the {_and(f['kept'])}: tell me if you want it to "
            "include the new line too.")


def reply_says(reply: Any, found: Sequence[Mapping[str, Any]]) -> bool:
    """Does ``reply`` already say the rule was left as it was (one sentence with a kept word and a rule word)?"""
    if not isinstance(reply, str) or not found:
        return False
    names = [n for f in found for n in (f.get("used_by") or []) if n]
    for sentence in re.split(r"(?<=[.!?])\s+", reply):
        if _KEPT_WORD.search(sentence) and (_RULE_WORD.search(sentence)
                                            or any(n.lower() in sentence.lower() for n in names)):
            return True
    return False
