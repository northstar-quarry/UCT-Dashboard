"""One metric per day out of `breadth_snapshots`, without decoding the days.

⚰️ WHY (2026-12-23, 19:37Z). A snapshot is about 660 KB of JSON and there were 245 of them: reading ONE number per day
with `json.loads` decoded 162 MB, holding the GIL for 3 to 6 s. Opening Breadth's Positioning tab after a deploy did it
several times side by side, and web's event loop stopped for 1.0 to 3.5 s six times in 17 s. SQLite picks the number out
in 0.4 s, and with the GIL released, so no request waits for it. Same values on every one of the 245 production rows.
"""
from __future__ import annotations

import json
from typing import Any, Iterator


def by_day(conn, *keys: str) -> Iterator[tuple]:
    """`(date, value, ...)` per snapshot, oldest first: each key's value as `json.loads(metrics).get(key)` gives it, None
    when the day has none or its record cannot be read. Keys are the module's own constants, never a member's text."""
    if not keys or any('"' in k for k in keys):
        raise ValueError("by_day needs plain metric names")
    picks = ", ".join(["CASE WHEN json_valid(metrics) THEN json_extract(metrics, ?) END"] * len(keys))
    sql = (f"SELECT date, CASE WHEN json_valid(metrics) THEN NULL ELSE metrics END, {picks} "
           "FROM breadth_snapshots ORDER BY date ASC")
    for row in conn.execute(sql, tuple(f'$."{k}"' for k in keys)):
        raw, values = row[1], tuple(row)[2:]
        if raw:                              # Python's own dialect (NaN, Infinity), which SQLite refuses
            values = _decoded(raw, keys)
        yield (row[0], *values)


def _decoded(raw: Any, keys: tuple) -> tuple:
    try:
        m = json.loads(raw)
    except Exception:  # noqa: BLE001 - an unreadable day is a day without a value
        m = None
    return tuple(m.get(k) if isinstance(m, dict) else None for k in keys)
