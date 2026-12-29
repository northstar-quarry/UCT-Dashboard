"""One pass over the stored FMP stories whose New York time was filed as UTC (fixed for new ones on 2026-12-28).

Runs at the head of the 5-minute FMP poll, newest first, a bounded time per poll, until it is through; then it costs one
small read. Each story is moved ONCE: `clock` says it was done, so a restart, a second process or a story FMP sends again
can never move it twice. Coins' stories were right from their first day (2026-12-26) and are left alone.
"""

from __future__ import annotations

import contextlib
import json
import logging
import time
from datetime import datetime, timedelta, timezone
from typing import Any

from api.services.news import store
from api.services.news.adapters.fmp_news import from_new_york

_log = logging.getLogger(__name__)

JOB = "fmp-new-york-clock"
BATCH = 500
#: Between two batches, so other writers of the file get their turn.
REST_S = 0.02
#: A corrected time this far past the moment we RECEIVED the story cannot be right: such a row keeps the time it has.
LATEST_AFTER_ARRIVAL = timedelta(hours=1)


def _moved(stamp: str, ingested: str) -> str | None:
    """The stored stamp read as New York time; None when it cannot be (unreadable, or later than its own arrival)."""
    try:
        wall = datetime.fromisoformat(stamp)
        if wall.tzinfo is not None:
            wall = wall.astimezone(timezone.utc).replace(tzinfo=None)
        right = from_new_york(wall)
        if ingested and right > datetime.fromisoformat(ingested) + LATEST_AFTER_ARRIVAL:
            return None
        return right.isoformat()
    except (ValueError, TypeError):
        return None


def _batch(c, after: list) -> tuple[list | None, int, int]:
    rows = c.execute(
        "SELECT id, published_at, ingested_at, provider, raw_ref, clock FROM news_items "
        "WHERE published_at < ? OR (published_at = ? AND id < ?) ORDER BY published_at DESC, id DESC LIMIT ?",
        (after[0], after[0], after[1], BATCH)).fetchall()
    if not rows:
        return None, 0, 0
    versions = c.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='news_item_versions'").fetchone()
    moved = kept = 0
    for r in rows:
        if r["provider"] != "fmp" or r["clock"] or r["raw_ref"] == "coin":
            continue
        right = _moved(r["published_at"], r["ingested_at"])
        c.execute("UPDATE news_items SET published_at=?, clock=? WHERE id=?",
                  (right or r["published_at"], "et" if right else "kept", r["id"]))
        moved, kept = moved + bool(right), kept + (not right)
        if right and versions:
            for v in c.execute("SELECT version_no, published_at FROM news_item_versions WHERE news_id=?",
                               (r["id"],)).fetchall():
                c.execute("UPDATE news_item_versions SET published_at=? WHERE news_id=? AND version_no=?",
                          (_moved(v["published_at"], "") or v["published_at"], r["id"], v["version_no"]))
    return [rows[-1]["published_at"], rows[-1]["id"]], moved, kept


def step(budget_s: float = 40.0) -> str:
    """As much of the pass as fits in `budget_s`. Never raises: a fault here never costs a poll its news."""
    try:
        state: dict[str, Any] = store.get_backfill(JOB) or {}
        if state.get("done"):
            return "done"
        after = json.loads(state.get("cursor") or "null") or ["~", 0]
        n = json.loads(state.get("note") or "null") or {"moved": 0, "kept": 0}
        until = time.monotonic() + budget_s
        while time.monotonic() < until:
            with store._WRITE_LOCK, contextlib.closing(store._connect()) as c:  # noqa: SLF001
                c.execute("BEGIN IMMEDIATE")          # read and write as one: nobody changes a row in between
                nxt, moved, kept = _batch(c, after)
                c.commit()
            n = {"moved": n["moved"] + moved, "kept": n["kept"] + kept}
            store.set_backfill(JOB, json.dumps(nxt or after), done=nxt is None, note=json.dumps(n))
            if nxt is None:
                return f"done {n}"
            after = nxt
            time.sleep(REST_S)
        return f"at {after[0][:10]} {n}"
    except Exception as e:  # noqa: BLE001
        _log.exception("news clock repair failed")
        return f"error ({type(e).__name__})"
