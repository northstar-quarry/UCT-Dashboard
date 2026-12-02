"""The priority ticker set (UCT20 + the wire's candidates + public watchlists), one resolver for every process.

⭐ (2026-12-01) Moved out of api/main.py so the bars-continuous-audit's hourly sweep can run in web's jobs process,
which must never import api.main (jobs_split). Both sources are read from what every process can read: the wire data
(memory, else the volume copy, `engine._load_wire_data`) and the public watchlists (auth.db). `api.main.
_resolve_priority_tickers` is this function under its old name. Never raises: an unavailable source is skipped.
"""
from __future__ import annotations


def resolve() -> list[str]:
    """Resolve UCT20 + candidates + public watchlists into a deduped sorted ticker list (empty when nothing is
    available yet, e.g. no wire data pushed)."""
    tickers: set[str] = set()

    # UCT20 + candidates from wire_data
    try:
        from api.services import engine
        wd = engine._load_wire_data() or {}
        uct20 = wd.get("uct20") or {}
        for sym in uct20.get("symbols", []) or []:
            if sym:
                tickers.add(sym.upper())
        candidates = wd.get("candidates") or {}
        for bucket_name in ("pullback_ma", "remount", "gappers"):
            bucket = candidates.get(bucket_name) or []
            for c in bucket:
                sym = c.get("sym") if isinstance(c, dict) else None
                if sym:
                    tickers.add(sym.upper())
    except Exception:
        pass

    # Public watchlists
    try:
        from api.services import watchlist_service
        for wl in (watchlist_service.list_public_watchlists() or []):
            items = wl.get("items", []) if isinstance(wl, dict) else []
            for item in items:
                sym = item.get("sym") if isinstance(item, dict) else None
                if sym:
                    tickers.add(sym.upper())
    except Exception:
        pass

    return sorted(tickers)
