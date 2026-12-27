"""⭐⭐ (2026-12-27, rig set n N042: a position-size table whose dashed stop line shipped zero bars long, three drives,
base and candidate alike) A LEVEL LINE DRAWN ONE BAR LONG IS GIVEN ITS LENGTH, with no model call.

`door_short_line` finds a build whose only lines are flat one-bar stubs at the right edge and gives it ONE repair; where
that repair cannot be made (the turn's one repair round went to another finding, as it did in each failing drive: the
first build showed no line at all, a table of n/a, and the line only appeared in the build the repair returned) the
member got a sentence saying the line is a dash, and the chart showed nothing a member reads as a level.

The mend, only where that sentence would otherwise be said (the run's own fact holds, the member asked for no short
mark, no repair for it was tried this turn):

* each ``bar.line(id, x1, y, bar.index, y, ...)`` call (read token by token, strings and comments skipped) whose two
  prices are the SAME expression (a level, so the meaning cannot change) and whose end is the newest bar
  (``bar.index``), with a start that is a plain expression (names, numbers, ``.``, ``[]``, arithmetic, ``??``, ``?:``
  and ``Math.*`` calls; never an assignment or another call), has its start rewritten to `LEVEL_BARS` bars back WHERE
  THE START IS WITHIN ONE BAR OF THE END: ``bar.index`` / ``bar.index - 1`` become ``Math.max(0, bar.index - 20)``;
  any other start keeps every value it had at least two bars back (``(x >= bar.index - 1 ? Math.max(0, bar.index - 20)
  : x)``);
* anything else is left as written: a sloped line, an end that is not ``bar.index``, a call read through another name,
  a source the reader cannot follow (an unclosed string, a template with ``${``).

The mend is KEPT only when the mended program passes the lane's check, its run no longer holds the one-bar fact, and
its run finds nothing the original's did not (`script_js_conversation.js_turn`'s ``ship``). ``DOOR_SHORT_LINE_MEND=off``
(or ``DOOR_SHORT_LINE=off``): the door as it was. Never raises: on any doubt the program stands as written."""
from __future__ import annotations

import os
import re
from typing import Any, Callable, Iterable, List, Mapping, Optional, Tuple

ENV = "DOOR_SHORT_LINE_MEND"
#: the trace flag `definition_conversation.JS_STEP_FLAGS` names
FLAG = "short_line_mended"
#: how many bars back a level drawn one bar long is started (a stretch the member sees on the first view)
LEVEL_BARS = 20
#: `door_short_line.LONG_MAX`: a start this many bars before the end, or nearer, is a stub
NEAR = 1

_NEWEST = ["bar", ".", "index"]
#: words a plain start may hold besides names: never a keyword that assigns, defines or calls on its own
_KEYWORDS = {"function", "new", "delete", "await", "yield", "class", "this", "var", "let", "const", "return", "void",
             "typeof", "instanceof", "in", "of", "if", "else", "for", "while", "do", "switch", "case", "throw", "try",
             "import", "export", "super"}
#: operators a plain start may hold
_PLAIN_OPS = {".", "[", "]", "(", ")", "+", "-", "*", "/", "%", "??", "?", ":", ",", "?.", "||", "&&", "<", ">", "<=",
              ">=", "===", "!==", "==", "!=", "!"}
_PUNCT = sorted(["===", "!==", "**=", "...", "<<=", ">>=", ">>>", "&&=", "||=", "??=", "=>", "==", "!=", "<=", ">=",
                 "&&", "||", "??", "?.", "++", "--", "+=", "-=", "*=", "/=", "%=", "&=", "|=", "^=", "**", "<<", ">>"],
                key=len, reverse=True)
_IDENT = re.compile(r"[A-Za-z_$][\w$]*")
_NUMBER = re.compile(r"(?:0[xX][0-9a-fA-F_]+|(?:\d[\d_]*\.?\d*|\.\d+)(?:[eE][+-]?\d+)?n?)")
#: after these a ``/`` opens a regular expression, never a division
_REGEX_AFTER = set("(,=:[!&|?{};+-*%<>~^") | {"return", "typeof", "case", "do", "else", "in", "of", "void", "=>"}


def on() -> bool:
    try:
        from api.services import door_short_line
        own = (os.environ.get(ENV) or "on").strip().lower() not in ("0", "off", "false", "no")
        return own and door_short_line.on()
    except Exception:                                  # noqa: BLE001
        return False


class _Unread(Exception):
    """A source the reader cannot follow: nothing is mended."""


def tokens(source: str) -> List[Tuple[str, int, int]]:
    """``(text, start, end)`` for each code token of ``source``; strings are one token each, comments are skipped.
    Raises `_Unread` on an unclosed string or comment, or a template string holding ``${``."""
    out: List[Tuple[str, int, int]] = []
    i, n = 0, len(source)
    while i < n:
        c = source[i]
        if c.isspace():
            i += 1
            continue
        if source.startswith("//", i):
            j = source.find("\n", i)
            i = n if j < 0 else j
            continue
        if source.startswith("/*", i):
            j = source.find("*/", i + 2)
            if j < 0:
                raise _Unread("comment")
            i = j + 2
            continue
        if c in "'\"`":
            j = i + 1
            while j < n and source[j] != c:
                if source[j] == "\\":
                    j += 1
                elif c != "`" and source[j] == "\n":
                    raise _Unread("string")
                elif c == "`" and source.startswith("${", j):
                    raise _Unread("template")
                j += 1
            if j >= n:
                raise _Unread("string")
            out.append((source[i:j + 1], i, j + 1))
            i = j + 1
            continue
        if c == "/" and (not out or out[-1][0] in _REGEX_AFTER):
            j, klass = i + 1, False
            while j < n and (klass or source[j] != "/"):
                if source[j] == "\\":
                    j += 1
                elif source[j] == "[":
                    klass = True
                elif source[j] == "]":
                    klass = False
                elif source[j] == "\n":
                    raise _Unread("regex")
                j += 1
            if j >= n:
                raise _Unread("regex")
            j += 1
            while j < n and (source[j].isalnum() or source[j] == "_"):
                j += 1
            out.append((source[i:j], i, j))
            i = j
            continue
        m = _IDENT.match(source, i)
        if m:
            out.append((m.group(0), i, m.end()))
            i = m.end()
            continue
        m = _NUMBER.match(source, i)
        if m and m.end() > i:
            out.append((m.group(0), i, m.end()))
            i = m.end()
            continue
        p = next((p for p in _PUNCT if source.startswith(p, i)), c)
        out.append((p, i, i + len(p)))
        i += len(p)
    return out


def _args(toks: List[Tuple[str, int, int]], at: int) -> Optional[Tuple[List[List[Tuple[str, int, int]]], int]]:
    """The arguments of the call whose ``(`` is ``toks[at]`` (each a token list) and the index of its ``)``."""
    depth, args, cur = 0, [], []
    for k in range(at, len(toks)):
        t = toks[k][0]
        if t in "([{" and len(t) == 1:
            depth += 1
            if depth == 1:
                continue
        elif t in ")]}" and len(t) == 1:
            depth -= 1
            if depth == 0:
                args.append(cur)
                return args, k
        elif t == "," and depth == 1:
            args.append(cur)
            cur = []
            continue
        cur.append(toks[k])
    return None


def _texts(arg) -> List[str]:
    return [t[0] for t in arg]


def _plain(arg) -> bool:
    """A start with no side effect, read twice safely: names, numbers, member reads, arithmetic, ``??``, ``?:`` and
    ``Math.*`` calls."""
    words = _texts(arg)
    if not words:
        return False
    for k, w in enumerate(words):
        if _IDENT.fullmatch(w):
            if w in _KEYWORDS:
                return False
            nxt = words[k + 1] if k + 1 < len(words) else None
            if nxt == "(" and not (k >= 2 and words[k - 1] == "." and words[k - 2] == "Math"):
                return False                           # a call of anything but Math.*
        elif _NUMBER.fullmatch(w):
            continue
        elif w not in _PLAIN_OPS:
            return False
    return True


def _near_newest(words: List[str]) -> bool:
    """``bar.index``, ``bar.index - 1`` or ``Math.max(0, bar.index - 1)``: a start one bar or less from the end."""
    inner = words
    if words[:5] == ["Math", ".", "max", "(", "0"] and words[5:6] == [","] and words[-1:] == [")"]:
        inner = words[6:-1]
    return inner == _NEWEST or (inner[:4] == _NEWEST + ["-"] and len(inner) == 5 and inner[4] in ("0", "1"))


def _start(words: List[str], text: str) -> str:
    back = f"Math.max(0, bar.index - {LEVEL_BARS})"
    if _near_newest(words):
        return back
    x = text if _IDENT.fullmatch(text) else f"({text})"
    return f"({x} >= bar.index - {NEAR} ? {back} : {x})"


def mended(source: Any) -> Optional[str]:
    """The program with each flat ``bar.line`` ending on the newest bar started `LEVEL_BARS` bars back where it starts
    within one bar of its end; None when switched off or nothing is mended. Never raises."""
    try:
        if not on() or not isinstance(source, str) or "bar.line" not in source:
            return None
        toks = tokens(source)
        edits: List[Tuple[int, int, str]] = []
        for k in range(len(toks) - 3):
            if ([t[0] for t in toks[k:k + 4]] != ["bar", ".", "line", "("]
                    or (k > 0 and toks[k - 1][0] in (".", "?."))):
                continue
            got = _args(toks, k + 3)
            if not got:
                return None
            args, _ = got
            if len(args) < 5:
                continue
            x1, y1, x2, y2 = args[1:5]
            if (_texts(x2) != _NEWEST or not _texts(y1) or _texts(y1) != _texts(y2) or not _plain(x1)
                    or _texts(x1) == ["bar", ".", "index", "-", str(LEVEL_BARS)]):
                continue
            a, b = x1[0][1], x1[-1][2]
            edits.append((a, b, _start(_texts(x1), source[a:b])))
        if not edits:
            return None
        out = source
        for a, b, text in sorted(edits, reverse=True):
            out = out[:a] + text + out[b:]
        return out if out != source else None
    except _Unread:
        return None
    except Exception:                                  # noqa: BLE001 -- the program stands as written
        return None


def kept(answer: Any, source: Any, before: Any, verified: Callable[[str], Any], check: Callable[[str], Any],
         message: Any, earlier: Iterable[Any] = (), trace: Any = None) -> Any:
    """⭐⭐ The program that ships: `mended` where the one-bar sentence would otherwise be said (``before``, the run the
    turn already made of this program, holds `door_short_line.FACT`, the member asked for no short mark, and no repair
    for it was tried: ``short_line_repaired`` not in ``trace``), and only when the mended program passes ``check`` (the
    lane's `program_check`), its run (``verified``) no longer holds the fact and finds nothing the original's did not.
    Then ``answer["source"]`` is the mended program too and `FLAG` is in ``trace``. ``source`` as it was otherwise (and
    with no run made: no earlier run, no mend). Never raises."""
    try:
        from api.services import door_short_line as S
        if (not on() or not isinstance(source, str) or (isinstance(trace, Mapping) and trace.get(S.REPAIRED))
                or "bar.line" not in source):
            return source
        if not getattr(before, "ran", False) or not S.finding(getattr(before, "facts", None) or {}, message, earlier):
            return source
        fixed = mended(source)
        if not fixed or check(fixed)[0] is not None:
            return source
        after = verified(fixed)
        old = {getattr(f, "code", None) for f in getattr(before, "findings", None) or []}
        if (not getattr(after, "ran", False) or S.FACT in (getattr(after, "facts", None) or {})
                or any(getattr(f, "code", None) not in old for f in getattr(after, "findings", None) or [])):
            return source
        if isinstance(answer, dict):
            answer["source"] = fixed
        if isinstance(trace, dict):
            trace[FLAG] = True
        return fixed
    except Exception:                                  # noqa: BLE001 -- the program stands as written
        return source
