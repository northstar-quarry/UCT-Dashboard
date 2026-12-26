"""ONE NAME FOR A JAVASCRIPT INDICATOR (2026-12-22, set n N070).

A JS build carries its name twice: the writer's tool field (`script.name`, which the chart's legend, the settings panel
and the saved definition show: `jsScriptAnswer.definitionFromScript` reads it first and falls back to the program's) and
the program's own `indicator({ name: '...' })`, which is what the reply describes (the reply is written and checked
against the code). Where the two differed the member read "the indicator is now called MA Cross" under a legend that
said something else.

`one` makes them one as the answer ships, with no model call:

* the PROGRAM'S name is the authority on a first build, and on a follow-up whose program was renamed this turn (the
  writer changed the name in the code: an asked rename wins over a tool name left as it was);
* on a follow-up whose program keeps the name it had, the name the chart shows stands (the tool's, or the working
  program's shown name when the tool sent none) and the program's own is rewritten to it, so no rename the member did
  not ask for is introduced by this module;
* a program that declares no plain name, or a build with neither name, is left exactly as it was.

``DOOR_ONE_NAME=off`` (0 / false / off / no) is the kill switch: `one` then returns what it was given.
"""
from __future__ import annotations

import os
import re
from typing import Any, Optional, Tuple

ENV = "DOOR_ONE_NAME"

_OPEN = re.compile(r"\bindicator\s*\(\s*\{")
_NAME = re.compile(r"name\s*:\s*(['\"`])")
_DEPTH = {"{": 1, "[": 1, "(": 1, "}": -1, "]": -1, ")": -1}


def _off() -> bool:
    return str(os.environ.get(ENV, "")).strip().lower() in ("0", "false", "off", "no")


def _string_end(source: str, i: int) -> int:
    """The index just past the string literal that opens at ``source[i]`` (its closing quote), or -1."""
    q, j = source[i], i + 1
    while j < len(source):
        if source[j] == "\\":
            j += 2
            continue
        if source[j] == q:
            return j + 1
        if source[j] == "\n" and q != "`":
            return -1
        j += 1
    return -1


def declared(source: Any) -> Optional[Tuple[int, int, str, str]]:
    """``(start, end, quote, text)`` of the name the program itself declares: the `name: '...'` written directly in
    `indicator({ ... })` (never one inside its inputs, outputs or compute, a comment or another string), where it is a
    plain string. None for any other program (no `indicator({`, no name, a name worked out in code)."""
    if not isinstance(source, str):
        return None
    m = _OPEN.search(source)
    if not m:
        return None
    i, depth, fresh = m.end(), 1, True               # fresh: at the start of a property (after `{` or `,`)
    while i < len(source) and depth > 0:
        c = source[i]
        if source.startswith("//", i):
            nl = source.find("\n", i)
            i = len(source) if nl < 0 else nl
            continue
        if source.startswith("/*", i):
            end = source.find("*/", i + 2)
            i = len(source) if end < 0 else end + 2
            continue
        if depth == 1 and fresh and c == "n":
            n = _NAME.match(source, i)
            if n:
                end = _string_end(source, n.end() - 1)
                if end < 0:
                    return None
                text = source[n.end():end - 1]
                if "\\" in text or "\n" in text or (n.group(1) == "`" and "${" in text):
                    return None                        # an escape or a worked-out name: not ours to rewrite
                return n.end(), end - 1, n.group(1), text
        if c in "'\"`":
            end = _string_end(source, i)
            if end < 0:
                return None
            i, fresh = end, False
            continue
        if c in _DEPTH:
            depth += _DEPTH[c]
            fresh = depth == 1 and c == "{"
        elif c == ",":
            fresh = True
        elif not c.isspace():
            fresh = False
        i += 1
    return None


def _plain(text: Any) -> str:
    return re.sub(r"\s+", " ", text).strip() if isinstance(text, str) else ""


def name_of(source: Any) -> str:
    """The program's own declared name, whitespace collapsed; '' where it declares none (`declared`)."""
    d = declared(source)
    return _plain(d[3]) if d else ""


def one(prior: Any, written: Any, source: str, name: str, cap: int = 60) -> Tuple[str, str, str]:
    """``(source, name, authority)`` for the answer about to ship. ``prior``: the working program (`{source, name}`) on
    a follow-up, else None; ``written``: the program as the writer sent it this turn (before the title followed an
    edit); ``source`` / ``name``: the program and the tool name as they would ship. ``authority`` is 'program' (the
    tool name now reads as the program's), 'shown' (the program's name now reads as the shown one) or '' (nothing was
    changed). Never raises."""
    try:
        if _off() or not isinstance(source, str):
            return source, name, ""
        own = name_of(source)
        if not own:
            return source, name, ""                    # no plain name in the program: the tool's stands, as before
        tool = _plain(name)
        before = prior.get("source") if isinstance(prior, dict) else None
        renamed = name_of(written) != name_of(before) if isinstance(before, str) else True
        if not renamed and not tool:
            tool = _plain(prior.get("name"))[:cap]     # no tool name this turn: the name the chart was showing
        if tool == own:
            return source, name, ""
        if renamed or not tool:
            return source, own[:cap].rstrip(), "program"
        start, end, quote, _ = declared(source)        # type: ignore[misc]  # `own` is set, so it is declared
        # written so the program still parses: without its own quote or an escape (in a template, without a `$`)
        shown = _plain(re.sub(r"[\\$]" if quote == "`" else r"\\", "", tool.replace(quote, "")))
        if not shown:
            return source, name, ""
        return source[:start] + shown + source[end:], shown, "shown"
    except Exception:                                  # noqa: BLE001 -- a name never breaks a turn
        return source, name, ""
