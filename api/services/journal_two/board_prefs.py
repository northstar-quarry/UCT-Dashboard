"""The `journal_boards` preference (Journal workspace): what the server will store.

A member's boards (which widgets, where, with what settings) are one JSON blob; a tablet keeps its
own under `journal_boards_tablet`. The client model is `app/src/pages/journal-2-0/board/boardModel.js`
and every ceiling below is pinned equal to it by `tests/test_journal_boards_preference.py`, which
READS the JS constants, so a state the client writes is never refused.

The server checks SHAPE and SIZE only. Widget types are a client fact: a server copy of that
registry would be a second authority, and a type a newer build writes must survive an older server.
Unknown fields are carried.
"""
from __future__ import annotations

import json
import re

VERSION = 1
MAX_BYTES = 131072
MAX_BOARDS = 24
MAX_WIDGETS = 40
MAX_ROWS = 400
COLS = 12
MAX_NAME = 40
MAX_TITLE = 60
MAX_ID = 40
MAX_OPTS = 24
MAX_OPT_TEXT = 200
MAX_OPT_LIST = 30
MAX_SETTINGS = 60
REFUSAL = "Those boards could not be saved. Reload the Journal and try again."

_ID = re.compile(r"^[A-Za-z0-9_-]+$")
_TYPE = re.compile(r"^[A-Za-z0-9_.:-]+$")


class BoardsRefused(ValueError):
    """The blob is not a boards state the client could have saved."""


def _no_constant(name):
    raise ValueError(name)  # NaN, Infinity, -Infinity: not JSON, and the browser cannot parse them


def _is_int(v, lo, hi) -> bool:
    return isinstance(v, int) and not isinstance(v, bool) and lo <= v <= hi


def _is_id(v, lead: str) -> bool:
    return (isinstance(v, str) and len(lead) < len(v) <= MAX_ID and v.startswith(lead)
            and _ID.match(v) is not None)


def _is_type(v) -> bool:
    return isinstance(v, str) and 0 < len(v) <= MAX_ID and _TYPE.match(v) is not None


def _is_scalar(v) -> bool:
    if isinstance(v, str):
        return len(v) <= MAX_OPT_TEXT
    return v is None or isinstance(v, (bool, int, float))


def _check_bag(bag, most: int) -> None:
    """A flat bag: text, a number, true / false, null, or a short list of text and numbers."""
    if not isinstance(bag, dict) or len(bag) > most:
        raise BoardsRefused("bag")
    for k, v in bag.items():
        if not _is_type(k):
            raise BoardsRefused("bag key")
        if isinstance(v, list):
            if len(v) > MAX_OPT_LIST:
                raise BoardsRefused("list length")
            for x in v:
                if isinstance(x, bool) or not isinstance(x, (str, int, float)) or not _is_scalar(x):
                    raise BoardsRefused("list item")
        elif not _is_scalar(v):
            raise BoardsRefused("bag value")


def _check_widget(w, seen: set) -> None:
    if not isinstance(w, dict) or not _is_id(w.get("id"), "w-") or w["id"] in seen:
        raise BoardsRefused("widget id")
    seen.add(w["id"])
    if not _is_type(w.get("type")):
        raise BoardsRefused("widget type")
    if not (_is_int(w.get("w"), 1, COLS) and _is_int(w.get("h"), 1, MAX_ROWS)):
        raise BoardsRefused("widget size")
    if not (_is_int(w.get("x"), 0, COLS - w["w"]) and _is_int(w.get("y"), 0, MAX_ROWS - w["h"])):
        raise BoardsRefused("widget place")
    if "title" in w and (not isinstance(w["title"], str) or len(w["title"]) > MAX_TITLE):
        raise BoardsRefused("widget title")
    if "opts" in w:
        _check_bag(w["opts"], MAX_OPTS)


def check(raw) -> None:
    """Raise `BoardsRefused` unless `raw` is a boards state the client could have saved: a JSON object
    `{v: 1, boardId, boards, settings}` of at most 128 KB, with 1..24 boards of at most 40 widgets
    each. A widget is `{id: "w-...", type, x, y, w, h}` in whole numbers inside 12 columns and 400
    rows, with an optional `title` and a flat `opts` bag; `settings` is a flat bag too. "" and None
    are the client's "cleared" write."""
    if raw == "" or raw is None:
        return
    if not isinstance(raw, str):
        raise BoardsRefused("not text")
    try:
        size = len(raw.encode("utf-8"))  # a lone surrogate cannot be encoded
    except UnicodeEncodeError as e:
        raise BoardsRefused("unreadable") from e
    if size > MAX_BYTES:
        raise BoardsRefused("too large")
    try:
        blob = json.loads(raw, parse_constant=_no_constant)
    except (ValueError, TypeError, RecursionError) as e:
        raise BoardsRefused("unreadable") from e
    if not isinstance(blob, dict) or isinstance(blob.get("v"), bool) or blob.get("v") != VERSION:
        raise BoardsRefused("version")
    boards = blob.get("boards")
    if not isinstance(boards, list) or not 1 <= len(boards) <= MAX_BOARDS:
        raise BoardsRefused("boards")
    _check_bag(blob.get("settings", {}), MAX_SETTINGS)
    board_ids: set = set()
    for b in boards:
        if not isinstance(b, dict) or not _is_id(b.get("id"), "b-") or b["id"] in board_ids:
            raise BoardsRefused("board id")
        board_ids.add(b["id"])
        name = b.get("name")
        if not isinstance(name, str) or not name.strip() or len(name) > MAX_NAME:
            raise BoardsRefused("board name")
        if b.get("preset") is not None and not _is_type(b.get("preset")):
            raise BoardsRefused("preset")
        if not isinstance(b.get("changed", False), bool):
            raise BoardsRefused("changed")
        widgets = b.get("widgets")
        if not isinstance(widgets, list) or len(widgets) > MAX_WIDGETS:
            raise BoardsRefused("widgets")
        seen: set = set()
        for w in widgets:
            _check_widget(w, seen)
    if blob.get("boardId") not in board_ids:
        raise BoardsRefused("open board")
