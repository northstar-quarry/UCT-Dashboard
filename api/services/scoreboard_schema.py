"""The admin scoreboard's file shape (`api/data/scoreboard.json`): an ALLOWLIST of keys and value shapes.

Written by `tools/scoreboard_publish.py` and re-checked by `api/routers/admin_scoreboard.py` on every read. ⛔⛔ THE
REPO IS PUBLIC: the board carries counts, percents, seconds, dollars, commit shas, dates and arm/census names only. A
key outside the list, or a free-text string, is REFUSED (never trimmed), so an idea's text, a grade's words, a script
key, sealed material or member data cannot ride in.
"""
from __future__ import annotations

import re
from typing import Any

SCHEMA = "uct.admin-scoreboard/1"

_SHA = re.compile(r"^[0-9a-f]{7,40}$")
_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.+-]{0,39}$")         # an arm or census name, a kind/timeframe key
_STAMP = re.compile(r"^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2})?Z?)?$")

#: every key the file may hold, and the shape of its value
_FIELDS: dict = {
    "schema": "schema", "published_at": "stamp",
    "eval": "list", "live_check": "list", "census": "list", "alerts": "dict",
    # an eval arm
    "arm": "name", "commit": "sha", "at": "stamp", "ideas": "int", "headline": "num", "strict": "num", "mean": "num",
    "p50_s": "num", "p90_s": "num", "raw_p50_s": "num", "raw_p90_s": "num", "turns": "int",
    # a live check run
    "complete": "bool", "passed": "int", "asks": "int", "usd": "num", "max_s": "num",
    # a census
    "name": "name", "scripts": "int", "servable": "int", "served": "int", "coverage": "num",
    # alert parity
    "by": "dict", "options": "int", "options_equal": "int", "chart_fires": "int", "missed": "int", "extra": "int",
    "unoffered": "int",
}


def _ok_value(kind: str, v: Any) -> bool:
    if v is None:
        return kind not in ("schema", "list", "dict")
    if kind == "int":
        return isinstance(v, int) and not isinstance(v, bool)
    if kind == "num":
        return isinstance(v, (int, float)) and not isinstance(v, bool)
    if kind == "bool":
        return isinstance(v, bool)
    if kind == "sha":
        return isinstance(v, str) and bool(_SHA.match(v))
    if kind == "name":
        return isinstance(v, str) and bool(_NAME.match(v))
    if kind == "stamp":
        return isinstance(v, str) and bool(_STAMP.match(v))
    if kind == "schema":
        return v == SCHEMA
    if kind == "list":
        return isinstance(v, list)
    if kind == "dict":
        return isinstance(v, dict)
    return False


class Refused(ValueError):
    """The board would carry something it may not (a key or a value outside the allowlist)."""


def sanitize(doc: Any, path: str = "$") -> Any:
    """`doc` unchanged when every key and value is on the allowlist; raises `Refused` naming the first that is not.

    Inside `alerts.by` the keys are `<kind>/<timeframe>` names (each checked as a name), not field names."""
    if isinstance(doc, dict):
        for k, v in doc.items():
            here = f"{path}.{k}"
            if path.endswith(".by"):
                if not (isinstance(k, str) and all(_NAME.match(p) for p in k.split("/"))) or not isinstance(v, dict):
                    raise Refused(f"{here}: not a <kind>/<timeframe> group")
                sanitize(v, here)
                continue
            kind = _FIELDS.get(k)
            if kind is None:
                raise Refused(f"{here}: not a scoreboard field")
            if not _ok_value(kind, v):
                raise Refused(f"{here}: {type(v).__name__} is not a {kind}")
            if isinstance(v, (dict, list)):
                sanitize(v, here)
        return doc
    if isinstance(doc, list):
        for i, x in enumerate(doc):
            if not isinstance(x, dict):
                raise Refused(f"{path}[{i}]: a list holds rows only")
            sanitize(x, f"{path}[{i}]")
        return doc
    raise Refused(f"{path}: not an object")
