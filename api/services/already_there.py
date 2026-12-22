# -*- coding: utf-8 -*-
"""(2026-12-21, rig grades: "a follow-up asking for settings that already exist is answered as a fresh change", 79 of
117 graded builds of set N N041 and 26 of 44 of N902) A FOLLOW-UP THAT ASKS FOR WHAT THE SCRIPT ALREADY HAS IS TOLD SO.

"make the 4% a setting for each side", sent to a script whose `Up day %` and `Down day %` settings both default to 4,
went to the writer as an edit. The writer wrote the script again, renamed its settings and outputs, sometimes moved a
rule nobody named, and the reply said the member "now" had two settings. Nothing needed writing.

Two things here, both read off the script the door holds:

  * `answer`: the member asks for a NUMBER to be made a setting, and the working script already declares a setting
    with that number as its default, uses it, and holds that number nowhere else in its code. The door says which
    setting it is and that nothing changed: no model call, the working script untouched. Read narrowly on purpose (a
    wrong "it is already there" leaves the member with nothing done): the whole message must be that one ask; "for each
    side" needs exactly two such settings; a script that still has the number written into its code (a guide line at
    70 beside a setting of 70) is not answered here, because there the member may be right that something is fixed.
    Anything this does not read goes to the writer as before.
  * `same_program` / `without_change_claims`: an edit that came back as the SAME program (comments and spacing aside)
    changed nothing, so its reply may not say it did: "You now have two settings" reads "You have two settings", and a
    sentence that reports an act ("I added ...", "Changed the ...") goes. `script_conversation.unchanged_answer` then
    says, once, that nothing in the script changed.

A colour that is already that colour and an output that is already drawn are NOT answered here: the same grades hold
the opposite failure for those (a teal shade called "already green", guide lines "already there" that could not be
seen), and neither can be settled from the script's text alone.

Kill switch: ``DOOR_ALREADY_THERE=off``. Pure functions over text; NEVER RAISES.
"""
from __future__ import annotations

import os
import re
from typing import Any, Dict, List, Mapping, Optional, Tuple

ENV = "DOOR_ALREADY_THERE"
#: more settings than this holding the one number: not answered here
MAX_NAMED = 3
NOTHING_CHANGED = "Nothing in the script changed."

_LEAD = r"^\W*(?:(?:please|now|ok(?:ay)?|and|also|then|just|hey|hi)[,\s]+)*"
_NUMBER = r"(?P<n>\d{1,9}(?:\.\d{1,6})?)\s*(?P<pct>%|percent\b|pct\b)?"
#: what the member may call the number
_NOUN = (r"(?:\s+(?:level|levels|line|lines|threshold|thresholds|number|numbers|value|values|cut-?off|figure|limit|"
         r"mark|percentage|percent|pct|move|rule))?")
_KIND = (r"(?:(?:user\s+|separate\s+|its\s+own\s+|own\s+)?(?:settings?|inputs?|parameters?|options?)|adjustable|"
         r"configurable|editable|changeable|customi[sz]able|tunable)")
#: "for each side", "for up and down separately": one setting a side
_SIDES = (r"(?P<sides>\s+(?:(?:for|on)\s+(?:each|both|either)\s+sides?|per\s+side|each\s+side|"
          r"(?:for|on)\s+(?:the\s+)?up(?:\s+side)?\s+and\s+(?:the\s+)?down(?:\s+side)?(?:\s+sides?)?|separately|each))?")
_TAIL = (r"(?:\s+(?:please|too|as\s+well|instead|i\s+can\s+(?:change|adjust|set)|"
         r"so\s+i\s+can\s+(?:change|adjust|set|tune|tweak)\s+(?:it|them)))?\s*[.!?]*\s*$")
_THE = r"(?:(?:the|that|those|these|both|each|my)\s+)?"
#: the whole message is one ask: this number, made a setting
_ASKS = [
    # "make the 4% a setting for each side", "turn the 70 into an input", "make 70 adjustable"
    re.compile(_LEAD + r"(?:can\s+you\s+|could\s+you\s+|i\s+want\s+to\s+|i(?:'d|\s+would)\s+like\s+to\s+)?"
               r"(?:make|turn|have|expose)\s+" + _THE + _NUMBER + _NOUN
               + r"\s+(?:(?:in)?to\s+|as\s+|be\s+)?(?:an?\s+)?(?:separate\s+)?" + _KIND + _SIDES + _TAIL, re.I),
    # "add a setting for the 70", "give me settings for the 4% on each side"
    re.compile(_LEAD + r"(?:can\s+you\s+|could\s+you\s+)?(?:add|give\s+me|i\s+want|i(?:'d|\s+would)\s+like|"
               r"can\s+i\s+(?:have|get)|put\s+in)\s+(?:an?\s+)?(?:separate\s+)?(?:settings?|inputs?|parameters?|options?)"
               r"\s+for\s+" + _THE + _NUMBER + _NOUN + _SIDES + _TAIL, re.I),
    # "can the 70 be a setting", "should the 4% be adjustable for each side"
    re.compile(_LEAD + r"(?:can|could|should)\s+" + _THE + _NUMBER + _NOUN + r"\s+be\s+(?:an?\s+)?" + _KIND
               + _SIDES + _TAIL, re.I),
]


def on() -> bool:
    try:
        return (os.environ.get(ENV) or "on").strip().lower() not in ("0", "off", "false", "no")
    except Exception:                                  # noqa: BLE001
        return True


def asked_number(message: Any) -> Optional[Dict[str, Any]]:
    """``{"text", "values", "sides"}`` when the whole message asks for one number to be made a setting: the number as
    written, what it may be as a default (4% is 4, or 0.04), and whether one a side is asked. None for anything else."""
    if not isinstance(message, str) or len(message) > 160:
        return None
    for rx in _ASKS:
        m = rx.match(message.strip())
        if m:
            n = float(m.group("n"))
            return {"text": m.group("n") + ("%" if m.group("pct") else ""),
                    "values": [n] + ([n / 100.0] if m.group("pct") else []), "sides": bool(m.group("sides"))}
    return None


def _plain(source: str, keep_strings: bool = False) -> str:
    """The JavaScript source with its comments blanked (and, unless kept, the text inside its strings)."""
    out: List[str] = []
    i, n, quote = 0, len(source), ""
    while i < n:
        ch = source[i]
        if quote:
            if ch == "\\" and i + 1 < n:
                out.append(source[i:i + 2] if keep_strings else "  ")
                i += 2
                continue
            if ch == quote:
                quote = ""
                out.append(ch)
            else:
                out.append(ch if keep_strings or ch == "\n" else " ")
        elif ch in "'\"`":
            quote = ch
            out.append(ch)
        elif source.startswith("//", i):
            j = source.find("\n", i)
            j = n if j < 0 else j
            out.append(" " * (j - i))
            i = j
            continue
        elif source.startswith("/*", i):
            j = source.find("*/", i + 2)
            j = n if j < 0 else j + 2
            out.append(re.sub(r"[^\n]", " ", source[i:j]))
            i = j
            continue
        else:
            out.append(ch)
        i += 1
    return "".join(out)


def _inputs_span(code: str) -> Optional[Tuple[int, int]]:
    """Where the braces of the program's ``inputs: {...}`` open and close in ``code`` (comments and strings blanked)."""
    m = re.search(r"\binputs\s*:\s*\{", code)
    if not m:
        return None
    depth, i = 0, m.end() - 1
    while i < len(code):
        depth += {"{": 1, "}": -1}.get(code[i], 0)
        if depth == 0:
            return m.end() - 1, i
        i += 1
    return None


def number_settings(source: Any) -> List[Dict[str, Any]]:
    """Each int or float setting a JavaScript program declares: ``{key, label, default, said}`` (``said``: the default
    as the script writes it), in order. [] for anything that is not such a program."""
    if not isinstance(source, str):
        return []
    code = _plain(source)
    span = _inputs_span(code)
    if span is None:
        return []
    out: List[Dict[str, Any]] = []
    i = span[0] + 1
    for e in re.finditer(r"([A-Za-z_$][\w$]*)\s*:\s*\{", code[span[0] + 1:span[1]]):
        at = span[0] + 1 + e.start()
        if at < i:
            continue
        depth, j = 0, span[0] + 1 + e.end() - 1
        while j < span[1]:
            depth += {"{": 1, "}": -1}.get(code[j], 0)
            if depth == 0:
                break
            j += 1
        i = j
        inner_code, inner = code[at:j], source[at:j]
        kind = re.search(r"""\btype\s*:\s*['"](\w+)['"]""", inner)
        default = re.search(r"\bdefault\s*:\s*(-?\d+(?:\.\d+)?)\s*(?=[,}\n]|$)", inner_code)
        if not kind or kind.group(1) not in ("int", "float") or not default:
            continue
        label = re.search(r"\blabel\s*:\s*(['\"`])((?:(?!\1).){1,120})\1", inner)
        out.append({"key": e.group(1), "label": label.group(2).strip() if label else "",
                    "default": float(default.group(1)), "said": default.group(1)})
    return out


def _same(a: float, b: float) -> bool:
    return abs(a - b) <= 1e-9 * max(1.0, abs(a), abs(b))


def already_settings(message: Any, source: Any) -> List[Dict[str, Any]]:
    """The settings of ``source`` that already are what ``message`` asks for; [] unless that is certain (see the module's
    words): every one is read by the program's code, and the number stands nowhere else in that code."""
    try:
        asked = asked_number(message)
        if asked is None or not isinstance(source, str):
            return []
        code = _plain(source)
        span = _inputs_span(code)
        if span is None or not re.search(r"\bindicator\s*\(\s*\{", code):
            return []
        held = [s for s in number_settings(source) if any(_same(s["default"], v) for v in asked["values"])]
        if not held or len(held) > MAX_NAMED or len({s["default"] for s in held}) != 1:
            return []
        if asked["sides"] and len(held) != 2:
            return []
        rest = code[:span[0]] + code[span[1] + 1:]
        # the number written into the code itself (a level, a guide line, a comparison): that part is NOT a setting
        for tok in re.finditer(r"(?<![\w$.])\d+(?:\.\d+)?(?:[eE][-+]?\d+)?(?![\w$])", rest):
            try:
                if any(_same(float(tok.group(0)), v) for v in asked["values"]):
                    return []
            except ValueError:
                return []
        for s in held:                                 # a setting the code never reads moves nothing
            if not re.search(r"(?:\.\s*|\[\s*['\"]|[{,]\s*)" + re.escape(s["key"]) + r"(?![\w$])", rest):
                return []
        return held
    except Exception:                                  # noqa: BLE001 -- not answered here
        return []


def _named(s: Mapping[str, Any]) -> str:
    return f"\u201c{s['label'] or s['key']}\u201d"


def answer(message: Any, prior: Any) -> Optional[str]:
    """The door's reply to a follow-up that asks for a setting the working JavaScript script already has, or None (the
    turn goes on as it would). No model call is made for it and nothing changes."""
    try:
        if not on() or not isinstance(prior, Mapping) or prior.get("lane") != "js":
            return None
        held = already_settings(message, prior.get("source"))
        if not held:
            return None
        said = held[0]["said"]
        if len(held) == 1:
            lead = f"That is already a setting: {_named(held[0])}, set to {said}. Change it"
        else:
            names = [_named(s) for s in held]
            listed = " and ".join(names) if len(names) == 2 else ", ".join(names[:-1]) + " and " + names[-1]
            lead = (f"{'Both' if len(held) == 2 else 'Those'} are already settings: {listed}, each set to {said}. "
                    "Change them")
        return f"{lead} in the indicator's settings. {NOTHING_CHANGED}"
    except Exception:                                  # noqa: BLE001
        return None


# ------------------------------------------------------------- an edit that came back as the same program

def same_program(prior: Any, new: Any) -> bool:
    """Is ``new`` the JavaScript program ``prior`` with nothing but its comments and spacing different? (What a string
    says is part of the program: a label, a message.)"""
    try:
        if not on() or not isinstance(prior, str) or not isinstance(new, str) or not prior.strip():
            return False
        a, b = (re.sub(r"\s+", "", _plain(x, keep_strings=True)) for x in (prior, new))
        # spacing inside a string is the program's: compare the strings themselves as written
        strings = lambda x: re.findall(r"(['\"`])((?:\\.|(?!\1).)*)\1", _plain(x, keep_strings=True), re.S)  # noqa: E731
        return a == b and strings(prior) == strings(new)
    except Exception:                                  # noqa: BLE001
        return False


_SENTENCE = re.compile(r"[^.!?]*(?:[.!?]+(?=\s|$)|$)", re.S)
#: a sentence that reports an act of changing ("I added ...", "I've split ...", "Changed the ...", "Done.")
_REPORTS_AN_ACT = re.compile(
    r"^\W*(?:(?:i|we)(?:\s+have|['\u2019]ve)?(?:\s+(?:just|now|also))?\s+|now\s+)?"
    r"(?:added|changed|updated|made|split|turned|moved|replaced|converted|exposed|switched|renamed|removed|"
    r"separated|rewrote|rewritten|swapped|adjusted|modified|edited|done)\b", re.I)
#: "now" beside the verb it dates: "You now have", "is now", "it now uses"
_NOW_VERB = (r"(?:has|have|is|are|uses?|shows?|draws?|plots?|marks?|sends?|fires?|alerts?|reads?|takes?|gets?|"
             r"comes?|defaults?|holds?|carr(?:y|ies)|includes?|lets?|exposes?)")
#: ("right now is", "for now has", "until now are" date nothing: left)
_NOW_BEFORE = re.compile(r"(?<!right )(?<!for )(?<!until )(?<!till )(?<!by )(?<!from )(?<!as of )(?<!up to )(?<!just )"
                         r"\bnow\s+(?=" + _NOW_VERB + r"\b)", re.I)
_NOW_AFTER = re.compile(r"(\b(?:is|are|has|have)|['\u2019](?:s|re|ve))\s+now\b", re.I)


def without_change_claims(reply: Any) -> Any:
    """``reply`` for an edit that changed NOTHING: a sentence that reports an act of changing goes, and "now" beside a
    verb goes ("You now have two settings" reads "You have two settings"). Anything else is left as written; a reply
    that is not text, or the switch off, is returned as it came."""
    try:
        if not on() or not isinstance(reply, str) or not reply.strip():
            return reply
        kept = []
        for m in _SENTENCE.finditer(reply):
            s = m.group(0)
            if not s.strip() or _REPORTS_AN_ACT.match(s):
                continue
            s = _NOW_AFTER.sub(r"\1", _NOW_BEFORE.sub("", s))
            kept.append(s.strip())
        out = " ".join(k for k in kept if k)
        return out[:1].upper() + out[1:] if out else ""
    except Exception:                                  # noqa: BLE001 -- as written
        return reply
