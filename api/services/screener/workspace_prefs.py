"""The `screener_workspace` preference: what the server will store.

A member's Screener boards (which widgets, where, with what settings) are one JSON blob; a tablet
keeps its own under `screener_workspace_tablet`, a phone under `screener_workspace_phone`. The client model is
`app/src/pages/screener/workspace/boardModel.js` and every ceiling below is pinned equal to it by
`tests/test_screener_workspace_preference.py`, which READS the JS constants, so a state the client
writes is never refused. The widget limit is the Charts board's own (`board_bound`).

The server checks SHAPE and SIZE only. Widget types and what their options mean are client facts: a
server copy of that registry would be a second authority, and a type a newer build writes must
survive an older server. A Results widget's screen is not judged here either: `/api/screener/scan`
validates a spec every time it is run. Unknown fields are carried.
"""
from __future__ import annotations

import json
import re

from api.services.board_bound import MAX_BOARD_WIDGETS as MAX_WIDGETS

VERSION = 1
COLS = 24
ROWS = 20
MAX_BOARDS = 24
MAX_TABS = 12
MAX_NAME = 40
MAX_TITLE = 60
MAX_ID = 40
MAX_DEPTH = 14
MAX_KEYS = 400
MAX_LIST = 1000
MAX_TEXT = 8000
MAX_BYTES = 524288
REFUSAL = "Those boards could not be saved. Reload the Screener and try again."

_ID = re.compile(r"[A-Za-z0-9_-]+")
_TYPE = re.compile(r"[A-Za-z0-9_.:-]+")
_COLOR = re.compile(r"[A-HN]")


class WorkspaceRefused(ValueError):
    """The blob is not a workspace the client could have saved."""


def _no_constant(name):
    raise ValueError(name)  # NaN, Infinity, -Infinity: not JSON, and the browser cannot parse them


def _need(ok, what: str) -> None:
    if not ok:
        raise WorkspaceRefused(what)


def _is_int(v, lo, hi) -> bool:
    return isinstance(v, int) and not isinstance(v, bool) and lo <= v <= hi


def _is_id(v, lead: str = "") -> bool:
    return isinstance(v, str) and len(lead) < len(v) <= MAX_ID and v.startswith(lead) and _ID.fullmatch(v) is not None


def _is_type(v) -> bool:
    return isinstance(v, str) and 0 < len(v) <= MAX_ID and _TYPE.fullmatch(v) is not None


def _is_text(v, most: int) -> bool:
    return isinstance(v, str) and len(v) <= most


def _check_plain(v, depth: int = 0) -> None:
    """Plain JSON of any shape, inside the limits. Lists and objects may nest MAX_DEPTH deep."""
    if v is None or isinstance(v, (bool, int, float)):
        return
    if isinstance(v, str):
        _need(len(v) <= MAX_TEXT, "text length")
        return
    _need(depth < MAX_DEPTH, "too deep")
    if isinstance(v, list):
        _need(len(v) <= MAX_LIST, "list length")
        for x in v:
            _check_plain(x, depth + 1)
        return
    _need(len(v) <= MAX_KEYS, "too many keys")
    for k, x in v.items():
        _need(len(k) <= MAX_TEXT, "key length")
        _check_plain(x, depth + 1)


def _check_bag(v) -> None:
    _need(isinstance(v, dict), "bag")
    _check_plain(v)


def _check_color(v) -> None:
    _need(isinstance(v, str) and _COLOR.fullmatch(v) is not None, "colour")


def _check_widget(w, seen: set) -> None:
    _need(isinstance(w, dict) and _is_id(w.get("id"), "w-") and w["id"] not in seen, "widget id")
    seen.add(w["id"])
    _need(_is_type(w.get("type")), "widget type")
    _need(_is_int(w.get("w"), 1, COLS) and _is_int(w.get("h"), 1, ROWS), "widget size")
    _need(_is_int(w.get("x"), 0, COLS - w["w"]) and _is_int(w.get("y"), 0, ROWS - w["h"]), "widget place")
    _check_color(w.get("color"))
    for key in ("title", "mainTabName"):
        _need(key not in w or _is_text(w[key], MAX_TITLE), key)
    if "opts" in w:
        _check_bag(w["opts"])
    tabs = w.get("wtabs", [])
    _need(isinstance(tabs, list) and len(tabs) <= MAX_TABS, "tabs")
    tab_ids: set = set()
    for t in tabs:
        _need(isinstance(t, dict) and _is_id(t.get("id")) and t["id"] not in tab_ids, "tab id")
        tab_ids.add(t["id"])
        _need(_is_type(t.get("type")), "tab type")
        _check_color(t.get("color"))
        _check_bag(t.get("opts", {}))
        _need("name" not in t or _is_text(t["name"], MAX_TITLE), "tab name")
    _need(_is_int(w.get("activeWtab", 0), 0, len(tabs)), "open tab")
    order = w.get("wtabOrder", [])
    _need(isinstance(order, list) and len(order) <= MAX_TABS + 1 and all(_is_id(i) for i in order), "tab order")


def check(raw) -> None:
    """Raise `WorkspaceRefused` unless `raw` is a workspace the client could have saved: a JSON object
    `{v: 1, boardId, boards, settings}` within MAX_BYTES, 1..MAX_BOARDS boards of at most MAX_WIDGETS
    widgets. A widget is a Charts widget `{id: "w-...", type, x, y, w, h, color}` in whole cells of the
    24 x 20 board, with optional `title`, `opts` (plain JSON) and widget tabs. "" and None are the
    client's "cleared" write."""
    if raw == "" or raw is None:
        return
    _need(isinstance(raw, str), "not text")
    try:
        size = len(raw.encode("utf-8"))  # a lone surrogate cannot be encoded
    except UnicodeEncodeError as e:
        raise WorkspaceRefused("unreadable") from e
    _need(size <= MAX_BYTES, "too large")
    try:
        blob = json.loads(raw, parse_constant=_no_constant)
    except (ValueError, TypeError, RecursionError) as e:
        raise WorkspaceRefused("unreadable") from e
    _need(isinstance(blob, dict) and _is_int(blob.get("v"), VERSION, VERSION), "version")
    boards = blob.get("boards")
    _need(isinstance(boards, list) and 1 <= len(boards) <= MAX_BOARDS, "boards")
    _check_bag(blob.get("settings", {}))
    board_ids: set = set()
    for b in boards:
        _need(isinstance(b, dict) and _is_id(b.get("id"), "b-") and b["id"] not in board_ids, "board id")
        board_ids.add(b["id"])
        _need(_is_text(b.get("name"), MAX_NAME) and b["name"].strip(), "board name")
        _need(b.get("preset") is None or _is_type(b["preset"]), "preset")
        _need(isinstance(b.get("changed", False), bool), "changed")
        widgets = b.get("widgets")
        _need(isinstance(widgets, list) and len(widgets) <= MAX_WIDGETS, "widgets")
        seen: set = set()
        for w in widgets:
            _check_widget(w, seen)
    _need(isinstance(blob.get("boardId"), str) and blob["boardId"] in board_ids, "open board")
