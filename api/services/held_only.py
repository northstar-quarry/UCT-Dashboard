"""(2026-12-12) HELD DATA ONLY, for one call: while ``reading()`` is open, nothing under it asks a vendor, starts a rebuild
or computes a series that is not already held. It answers from what this process and its disk have, or not at all.

⚰️ The door's self-check reads another symbol through the chart's own producers (`routers.bars.held_series`). Those serve a
held series at once AND start a refresh behind it: a breadth series kicked the live breadth engine (a full market snapshot and
months of per-stock frames, in this process), and an exchange lookup with nothing cached ran the whole vendor chain. One
member's first message spent 65 s in our own server with no model call (canary breadth-004, 2026-12-12).

⛔ A new producer that can start work asks ``active()`` first. The rail runs every family the check reads with no network and
no thread allowed (`tests/test_self_check_lookup_limit.py`).
"""
from __future__ import annotations

from contextlib import contextmanager
from contextvars import ContextVar

_ON: ContextVar[bool] = ContextVar("held_only", default=False)


def active() -> bool:
    return _ON.get()


@contextmanager
def reading():
    token = _ON.set(True)
    try:
        yield
    finally:
        _ON.reset(token)
