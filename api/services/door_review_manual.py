"""(2026-12-31) THE MANUAL ENTRIES A REVIEW NEEDS (`door_review`): what the functions, options and data codes ONE program uses
mean, in the words of the contract it was written from.

Live, 4 of the first 10 faults the review acted on were about a tool it did not know: it read `barColor: true` on a line as
"repaints the candles" (it lets the line take a colour a bar) and guessed which way round `bar.ta.swings` lists its pivots.
The writer has the whole contract; the reviewer gets the few entries its program touches. Read from the contract itself, so
an entry cannot drift from what the writer is told. No model call. Never raises.
"""
from __future__ import annotations

import functools
import re
from typing import Any, List, Tuple

#: the excerpt's whole length, and the most of one entry
MAX_CHARS = 7000
ENTRY_MAX = 700
#: what any reader knows: no entry is looked up for these
PLAIN = frozenset("open high low close volume index count isFirst isLast input state time hl2 hlc3 ohlc4 name type label color "
                  "default min max pane outputs inputs text value compute data symbols timeframes options step length len key".split())
_CALL = re.compile(r"\bbar\s*\.\s*(?:(ta)\s*\.\s*)?([A-Za-z_]\w*)")
_KEY = re.compile(r"(?<![\w.'\"])([A-Za-z_]\w*)\s*:(?!:)")
_DATA = re.compile(r"\bbar\s*\.\s*data\s*\(\s*['\"]([^'\"@]+)")
_COMMENT = re.compile(r"//[^\n]*|/\*.*?\*/", re.S)
_START = re.compile(r"^(?:[-*] |\d+\. |#+ |\|)")


@functools.lru_cache(maxsize=1)
def entries() -> Tuple[str, ...]:
    """The contract and every tool it may be given, as separate entries (a bullet, a rule, a table row, a paragraph), code
    examples left out."""
    from api.services import script_js_conversation as sjs
    out: List[List[str]] = []
    fenced = False
    doc = sjs._helper_doc()
    tools = [row for _, row in sjs._helper_rows(doc)] + [f"- {g['say']}" for g in doc["gated"].values() if g.get("say")]
    for line in (sjs.contract() + "\n\n" + "\n".join(tools)).splitlines():
        if line.strip().startswith("```"):
            fenced, out = not fenced, out + [[]]
            continue
        if fenced:
            continue
        if not line.strip() or _START.match(line) or not out:
            out.append([])
        out[-1].append(line.strip())
    return tuple(e for e in (" ".join(x for x in parts if x) for parts in out) if len(e) > 30 and not e.startswith("#"))


def names_of(source: Any) -> List[str]:
    """The names worth looking up, in the order the program uses them: what it calls on `bar`, then its option keys."""
    code = _COMMENT.sub(" ", str(source or ""))
    keys = {m.group(1) for m in re.finditer(r"`(?:\{ )?([A-Za-z_]\w*):", " ".join(entries()))}
    found = [m.group(2) for m in _CALL.finditer(code)] + [k for k in _KEY.findall(code) if k in keys]
    return [n for n in dict.fromkeys(found) if n not in PLAIN]


def _about(name: str) -> str:
    """The one entry that is most about ``name``: the one that opens with it as code, else the one that says it earliest;
    the shorter of two alike."""
    rx = re.compile(rf"(?<![\w]){re.escape(name)}(?![\w])")
    own = re.compile(rf"^(?:[-*|] |\d+\. )?(?:[^`]{{0,40}})`(?:bar\.(?:ta\.)?)?{re.escape(name)}(?![\w])")
    best = ""
    rank = None
    for e in entries():
        m = rx.search(e)
        if m:
            at = (0 if own.search(e) else 1, m.start() // 80, len(e))
            if rank is None or at < rank:
                best, rank = e, at
    if len(best) <= ENTRY_MAX:
        return best
    at = max(0, rx.search(best).start() - ENTRY_MAX // 4)
    return ("…" if at else "") + best[at:at + ENTRY_MAX] + "…"


def data_lines(source: Any) -> List[str]:
    """What each data code the program reads is, in the catalogue's words."""
    from api.services import data_catalogue
    index, out = data_catalogue.index_text(), []
    for code in dict.fromkeys(_DATA.findall(str(source or ""))):
        m = re.search(rf"(?<![\w:-]){re.escape(code)}: ([^;\n]{{3,260}})", index)
        if m:
            out.append(f"- `{code}`: {m.group(1).strip()}")
    return out


def excerpt(source: Any) -> str:
    """The entries of this program's names and data codes, or ''. Never raises."""
    try:
        out: List[str] = data_lines(source)
        for name in names_of(source):
            e = _about(name)
            if e and not any(e[:80] in x for x in out):
                out.append(e)
        text = ""
        for e in out:
            if len(text) + len(e) + 1 > MAX_CHARS:
                break
            text += e + "\n"
        return text.strip()
    except Exception:                                  # noqa: BLE001 -- the review reads the code without it
        return ""
