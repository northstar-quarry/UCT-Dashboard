"""The server result store (design §2.2): every row stays on the server.

* Keyed `(user_id, turn_id, node_id)`; the handle ref is `rs:<turn_id>:<node_id>` (M1's `rs:<row>:<step>`).
  A lookup ALWAYS takes the caller's user id, so another user's ref (same turn id, forged node) finds nothing (D2).
* In memory only: never written to disk, never logged, gone on restart. TTL 10 minutes; LRU capped at 64 entries
  and about 32 MB (JSON size of the rows plus the meta, which holds an event study's baseline values).
* `describe(..., for_model=True)` is the IC-7 projection through `policy.project_for_model` (default-deny): at
  `none` it is `{type}` only. Without `for_model` it is UCT's own view (type, rowCount, columns).
"""
from __future__ import annotations

import json
import threading
import time
from collections import OrderedDict
from typing import Any, Optional

TTL_S = 600
MAX_ENTRIES = 64
MAX_BYTES = 32 * 1024 * 1024


def _size(rows) -> int:
    try:
        return len(json.dumps(rows, separators=(",", ":"), default=str))
    except (TypeError, ValueError):          # e.g. a non-string dict key in meta: still counted, never free
        return len(repr(rows))


def ref_for(turn_id: str, node_id: str) -> str:
    return f"rs:{turn_id}:{node_id}"


def parse_ref(ref: Any) -> Optional[tuple]:
    if not isinstance(ref, str) or not ref.startswith("rs:"):
        return None
    turn, sep, node = ref[3:].rpartition(":")
    return (turn, node) if sep and turn and node else None


class ResultStore:
    def __init__(self, ttl_s: float = TTL_S, max_entries: int = MAX_ENTRIES, max_bytes: int = MAX_BYTES,
                 clock=time.monotonic) -> None:
        self._d: OrderedDict = OrderedDict()
        self._bytes = 0
        self._lock = threading.Lock()
        self.ttl_s, self.max_entries, self.max_bytes, self._clock = ttl_s, max_entries, max_bytes, clock

    def _drop(self, key) -> None:
        _t, size, _v = self._d.pop(key)
        self._bytes -= size

    def _expire(self) -> None:
        now = self._clock()
        for k in [k for k, (t, _s, _v) in self._d.items() if now - t > self.ttl_s]:
            self._drop(k)

    def put(self, user_id: Any, turn_id: str, node_id: str, table) -> Optional[str]:
        """Store a table; returns its ref, or None when it alone exceeds the byte cap (then it is not kept)."""
        # rows AND meta (AUDIT S3: event_study keeps its baseline values in meta), so the byte cap bounds both
        size = _size(table.rows) + _size(table.meta or {})
        if size > self.max_bytes:
            return None
        key = (str(user_id), turn_id, node_id)
        with self._lock:
            self._expire()
            if key in self._d:
                self._drop(key)
            while self._d and (len(self._d) >= self.max_entries or self._bytes + size > self.max_bytes):
                self._drop(next(iter(self._d)))
            self._d[key] = (self._clock(), size, table)
            self._bytes += size
        return ref_for(turn_id, node_id)

    def get(self, user_id: Any, ref: str):
        p = parse_ref(ref)
        if p is None:
            return None
        key = (str(user_id), p[0], p[1])
        with self._lock:
            self._expire()
            hit = self._d.get(key)
            if hit is None:
                return None
            self._d.move_to_end(key)
            return hit[2]

    def describe(self, user_id: Any, ref: str, *, for_model: bool = False) -> Optional[dict]:
        from api.services.uct_agent.study import policy
        t = self.get(user_id, ref)
        if t is None:
            return None
        view = {"type": t.type, "rowCount": len(t.rows), "columns": t.keys()}
        if for_model:
            from api.services.uct_agent.study.exec import model_level
            return policy.project_for_model("handle", view, level=model_level(t))
        return view

    def __len__(self) -> int:
        with self._lock:
            return len(self._d)

    def nbytes(self) -> int:
        with self._lock:
            return self._bytes

    def clear(self) -> None:
        with self._lock:
            self._d.clear()
            self._bytes = 0


STORE = ResultStore()
