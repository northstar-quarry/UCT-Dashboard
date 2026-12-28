"""A UCT Terminal board as a member shares it: what may leave with it, and what never does.

`screener_layout_gallery.py` keeps and lists shared boards (review first, reports, limits); this is the shape of a Terminal one,
`{"v": 3, "count": 1-8, "arr": "4a", "panels": [{"code", "args"?, "view"?, "table"?}]}`. The client's side is
`app/src/pages/terminal/sharedBoard.js`; `tests/test_terminal_shared_board.py` holds the two together.

  * WHAT LEAVES: how many panels, how they are arranged, which tool each one shows, its settings (a chart's timeframe, a span), its
    sort, hidden columns and filters; a table's columns, order and conditions (fields of the Screener's own registry only, so never
    typed tickers, a list or a saved screen of the member's).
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
S_TABLE = "The table on that board can't be shared."
MAX_TABLE_FILTERS = 24
MAX_TABLE_COLUMNS = 40
MAX_VALUES = 40

_CODE = re.compile(r"[A-Z][A-Z0-9]{0,7}")
_ARG = re.compile(r"[A-Z0-9][A-Z0-9%.+-]{0,15}")
_KEY = re.compile(r"[A-Za-z][A-Za-z0-9_.-]{0,39}")
_WORD = re.compile(r"[A-Za-z0-9_.%+-]{1,24}")
_FIELD = re.compile(r"[A-Za-z][A-Za-z0-9_]{0,39}")
_VALUE = re.compile(r"[A-Za-z0-9][A-Za-z0-9 &,.'()/+%_-]{0,59}")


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


def _plain(v: Any) -> bool:
    return isinstance(v, bool) or (isinstance(v, (int, float)) and math.isfinite(v)) or _match(_VALUE, v)


def _table(raw: Any) -> dict[str, Any]:
    """A table's setup. A condition that cannot be kept refuses the table: without it, it would show other stocks."""
    from api.services.screener.filters import FILTERS, is_valid_op
    filters, columns, sort = (raw.get("filters"), raw.get("columns"), raw.get("sort")) if isinstance(raw, dict) else (None, None, None)
    if (not isinstance(filters, list) or len(filters) > MAX_TABLE_FILTERS or not isinstance(columns, list)
            or not 1 <= len(columns) <= MAX_TABLE_COLUMNS or not all(_match(_FIELD, c) for c in columns)):
        raise TerminalBoardRefused(S_TABLE)
    out = []
    for f in filters:
        key, op = (f.get("key"), f.get("op")) if isinstance(f, dict) else (None, None)
        universe = key == "universe" and op == "eq"
        if not isinstance(key, str) or not isinstance(op, str) or not (universe or (key in FILTERS and is_valid_op(key, op))):
            raise TerminalBoardRefused(S_TABLE)
        kept: dict[str, Any] = {"key": key, "op": op}
        for k in ("value", "min", "max"):
            if f.get(k) is not None:
                if not _plain(f[k]):
                    raise TerminalBoardRefused(S_TABLE)
                kept[k] = f[k]
        if f.get("values") is not None:
            if not isinstance(f["values"], list) or len(f["values"]) > MAX_VALUES or not all(_plain(v) for v in f["values"]):
                raise TerminalBoardRefused(S_TABLE)
            kept["values"] = f["values"]
        out.append(kept)
    got: dict[str, Any] = {"filters": out, "columns": columns}
    if isinstance(sort, dict) and _match(_FIELD, sort.get("key")) and sort.get("dir") in ("asc", "desc"):
        got["sort"] = {"key": sort["key"], "dir": sort["dir"]}
    return got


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
        table = _table(p["table"]) if p["code"] == "TABLE" and p.get("table") is not None else None
        out.append({"code": p["code"], **({"args": args} if args else {}), **({"view": view} if view else {}), **({"table": table} if table else {})})
    return {"v": VERSION, "count": count, "arr": arr, "panels": out}
