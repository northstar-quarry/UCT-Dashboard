"""WHERE A PINE SOURCE'S TEXTS AND COMMENTS ARE, BY OFFSET (2026-12-23, after engine 145).

Engine 145 reads a Pine v6 text in triple quotes (`\"\"\"...\"\"\"`, `'''...'''`): line breaks, `//` and single
quotes in it are text. Three readers on the Python side (`door_pine_silence`, `pine_authoring`,
`tools/pine_coverage/language_coverage.py`) walked quotes on their own and did not know it, so a triple-quoted text
that holds `alertcondition(...)`, `plot(...)`, `request.security(...)` or an apostrophe was read as code, or ended
the reading early. They read texts here now.

THE RULE is the engine's (`pine.js::lexPine`, mirrored rule for rule by `runtime_repaint.lex`, which the rail
`tests/test_pine_texts.py` holds this module to):
  - a text opens with one quote, or three of the same quote, and runs (across lines) to the same close;
  - a backslash keeps the character after it inside the text;
  - `//` outside a text is a comment to the end of its line (the line break is not the comment's).

Why not `runtime_repaint.lex` or `pine_capabilities.strip_code` themselves: these readers need WHERE each text is
(they find a call in the code and read its arguments as written, at the same offsets), and both of those answer
only WHAT the texts say. `strip_code` also ends a one-quote text at a line break, which the engine does not
(`lexPine`: a long `tooltip =` text wrapped over two lines runs as one text).
"""
from __future__ import annotations

from functools import lru_cache
from typing import Optional, Tuple

#: (kind, start, end, inner_start, inner_end): kind is "text" or "comment"; `src[start:end]` is the whole span
#: (a text's quotes included), `src[inner_start:inner_end]` what it holds. A text with `inner_end == end` never closed.
Span = Tuple[str, int, int, int, int]


@lru_cache(maxsize=32)
def spans(src: str) -> Tuple[Span, ...]:
    """Every text and `//` comment of ``src``, in order."""
    out, i, n = [], 0, len(src)
    while i < n:
        c = src[i]
        if c == "/" and src.startswith("//", i):
            j = src.find("\n", i)
            j = n if j < 0 else j
            out.append(("comment", i, j, i, j))
            i = j
            continue
        if c in "\"'":
            close = c * 3 if src.startswith(c * 3, i) else c
            j = i + len(close)
            while j < n and not src.startswith(close, j):
                j += 2 if src[j] == "\\" and j + 1 < n else 1
            j = min(j, n)
            end = j + len(close) if j < n else n
            out.append(("text", i, end, i + len(close), j))
            i = end
            continue
        i += 1
    return tuple(out)


def closed(src: str) -> bool:
    """Does every text of ``src`` close?"""
    return all(s[4] < s[2] for s in spans(src) if s[0] == "text")


def without_comments(src: str) -> str:
    """``src`` with its `//` comments taken out (a `//` inside a text is the text's); texts as written."""
    out, last = [], 0
    for kind, start, end, _a, _b in spans(src):
        if kind == "comment":
            out.append(src[last:start])
            last = end
    return "".join(out) + src[last:] if out else src


@lru_cache(maxsize=32)
def texts_blanked(src: str) -> str:
    """``src`` with what every text holds blanked, the same length: quotes and line breaks kept, every other character
    of a text a space. Comments as written. A call named inside a text is prose, and prose is never matched."""
    parts, last = [], 0
    for kind, _start, _end, a, b in spans(src):
        if kind == "text" and b > a:
            parts += [src[last:a], "".join("\n" if ch == "\n" else " " for ch in src[a:b])]
            last = b
    return "".join(parts) + src[last:] if parts else src


def text_value(literal: str) -> Optional[str]:
    """What ``literal`` holds when it is exactly one text that closes (`"x"`, `'x'`, `\"\"\"x\"\"\"`), else None."""
    s = literal.strip()
    found = spans(s)
    if len(found) == 1 and found[0][0] == "text" and found[0][1] == 0 and found[0][2] == len(s) and found[0][4] < len(s):
        return s[found[0][3]:found[0][4]]
    return None
