"""A UCT Terminal board as a member shares it: what may leave with it, and what never does.

`screener_layout_gallery.py` keeps and lists shared boards (review first, reports, limits); this is the shape of a Terminal one,
`{"v": 3, "count": 1-8, "arr": "4a", "panels": [{"code", "args"?, "view"?}]}`. The client's side is
`app/src/pages/terminal/sharedBoard.js`; `tests/test_terminal_shared_board.py` holds the two together.

  * WHAT LEAVES: how many panels, how they are arranged, which tool each one shows, its settings (a chart's timeframe, a span), its
    sort, hidden columns and filters.
  * WHAT NEVER DOES: a stock, a watchlist, a position, a note, a screen of the member's own, words they typed. The client takes them out; a
    key that is not named here is dropped, and a board that is not one is refused with a sentence for the member.
  * Which codes exist is the client's to know: a panel no page can draw is left out by the page that opens the board.
"""
from __future__ import annotations

import math
import re
from typing import Any

VERSION = 3
COUNTS = (1, 2, 3, 4, 6, 8)
MAX_ARGS = 6
MAX_HIDDEN = 24
MAX_FILTERS = 8
S_UNREADABLE = "That board can't be read."
S_PANEL = "That board has a panel that can't be read."

_CODE = re.compile(r"[A-Z][A-Z0-9]{0,7}")
_ARG = re.compile(r"[A-Z0-9][A-Z0-9%.+-]{0,15}")
_KEY = re.compile(r"[A-Za-z][A-Za-z0-9_.-]{0,39}")
_WORD = re.compile(r"[A-Za-z0-9_.%+-]{1,24}")


class TerminalBoardRefused(ValueError):
    """Not a board the client could have shared; the text is a sentence for the member."""


def is_terminal_board(raw: Any) -> bool:
    return isinstance(raw, dict) and raw.get("v") == VERSION


def _match(pattern: re.Pattern, v: Any) -> bool:
    return isinstance(v, str) and bool(pattern.fullmatch(v))


def _view(raw: Any) -> dict[str, Any]:
    out: dict[str, Any] = {}
    if not isinstance(raw, dict):
        return out
    sort, cols, filters = raw.get("sort"), raw.get("cols"), raw.get("filters")
    if isinstance(sort, dict) and _match(_KEY, sort.get("key")) and sort.get("dir") in ("asc", "desc"):
        out["sort"] = {"key": sort["key"], "dir": sort["dir"]}
    if isinstance(cols, dict) and isinstance(cols.get("hidden"), list):
        hidden = list(dict.fromkeys(k for k in cols["hidden"] if _match(_KEY, k)))[:MAX_HIDDEN]
        if hidden:
            out["cols"] = {"hidden": hidden}
    if isinstance(filters, dict):
        kept = {k: v for k, v in filters.items() if _match(_KEY, k) and (
            isinstance(v, bool) or (isinstance(v, (int, float)) and math.isfinite(v)) or _match(_WORD, v))}
        if kept:
            out["filters"] = dict(list(kept.items())[:MAX_FILTERS])
    return out


def validate(raw: Any) -> dict[str, Any]:
    """The board as it is stored and handed to other members, or `TerminalBoardRefused`."""
    if not is_terminal_board(raw) or type(raw.get("count")) is not int or raw["count"] not in COUNTS:
        raise TerminalBoardRefused(S_UNREADABLE)
    count, arr, panels = raw["count"], raw.get("arr"), raw.get("panels")
    if not _match(re.compile(rf"{count}[a-d]"), arr) or not isinstance(panels, list) or len(panels) != count:
        raise TerminalBoardRefused(S_UNREADABLE)
    out = []
    for p in panels:
        if not isinstance(p, dict) or not _match(_CODE, p.get("code")):
            raise TerminalBoardRefused(S_PANEL)
        args = p.get("args", [])
        if not isinstance(args, list) or len(args) > MAX_ARGS or not all(_match(_ARG, a) for a in args):
            raise TerminalBoardRefused(S_PANEL)
        view = _view(p.get("view"))
        out.append({"code": p["code"], **({"args": args} if args else {}), **({"view": view} if view else {})})
    return {"v": VERSION, "count": count, "arr": arr, "panels": out}
