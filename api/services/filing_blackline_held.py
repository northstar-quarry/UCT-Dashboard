"""READ ONLY: one company's filing-to-filing blackline (FIL, gap audit A2, data wave 16) as this server already holds it.

The FIL route (`GET /api/research/blackline/{sym}`) answers `filing_blackline.blackline_snapshot`, which reads the
service's cache entry and, on a miss, QUEUES one refresh on the module's own worker: a submissions read and two documents
from SEC EDGAR. A reader that must never cause that work (the UCT Agent's `filings.blackline` data kind) reads through
`held_blackline()` instead: the service's own entry under its own key and expiry (`_key`, `cache.get`), or nothing. It never
queues a refresh, never asks the SEC and changes no state.

⚠️ COUPLING, stated: the cache key (`filing_blackline._key`) is private to the service. A rail stores an entry through the
service's own `_refresh` over invented SEC answers and reads it back here, so a rename fails by name.

It lives beside the service and not inside it, so the service's own calls are unchanged.
"""
from __future__ import annotations

from typing import Optional


def held_blackline(sym: str, form: str = "10-K") -> Optional[dict]:
    """READ ONLY: the snapshot the FIL route would answer from its cache (`state` ok, partial, sections_unlocated,
    not_found or unavailable), or None when nothing is held (where the route would queue a refresh and say `pending`)."""
    from api.services import filing_blackline as svc
    s = (sym or "").upper().strip()
    if not s or form not in svc.FORM_SECTIONS:
        return None
    got = svc.cache.get(svc._key(s, form))
    return dict(got) if isinstance(got, dict) else None
