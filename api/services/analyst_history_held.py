"""READ ONLY: one day's analyst actions from the dated store behind `UPDG` (`analyst_history.py`), as this server holds it.

The UPDG route (`GET /api/analyst-actions?date=...&full=1`) answers `analyst_history.actions_view`, which reads the live
Morning Wire and the dated table in the analyst pass's SQLite file. It opens that file through `analyst_history._connect`,
which CREATES the file and the table when they are missing. A reader that must never cause work (the UCT Agent's
`analyst.actions` data kind) reads through `held_view()` instead:

* the store file is there and holds the table: the route's own answer (`actions_view(ymd, limit)`);
* it is not: nothing is opened or created. For the latest day the live wire's own list is still answered, folded the
  same way the route folds it (`analyst_history.merge` / `split`), with `store_ok: False` and no FMP rows; for a dated
  read the answer is `held: False` (never a neighbouring day).

It never asks a vendor and never writes a row. It lives beside the service and not inside it, so the service's own calls
are unchanged.
"""
from __future__ import annotations

import os
import sqlite3
from typing import Optional


def _store_ready(path: str) -> bool:
    """The store file exists AND holds the dated table, read through a READ-ONLY connection (never creates either)."""
    if not path or not os.path.isfile(path):
        return False
    try:
        conn = sqlite3.connect(f"file:{path}?mode=ro", uri=True, timeout=5)
        try:
            from api.services import analyst_history as svc
            row = conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (svc.TABLE,)).fetchone()
            return row is not None
        finally:
            conn.close()
    except sqlite3.Error:
        return False


def held_view(ymd: Optional[str] = None, limit: Optional[int] = None) -> dict:
    """READ ONLY: one day's actions, the shape of `analyst_history.actions_view`. Raises ValueError for a `ymd` that is not
    a real date (as the service does); never creates the store, never asks a vendor."""
    from api.services import analyst_history as svc
    asked = svc.parse_date(ymd) if ymd is not None else None
    if _store_ready(svc._db_path()):
        return svc.actions_view(asked, limit)
    from api.services import engine
    wire = engine._load_wire_data()
    live_list = wire.get("analyst_actions") if isinstance(wire, dict) else None
    try:
        live_date = svc.parse_date((wire or {}).get("date")) if isinstance(wire, dict) else None
    except ValueError:
        live_date = None
    use_live = isinstance(live_list, list) and (asked is None or asked == live_date)
    items = [{**a, "source": "wire"} for a in (live_list or []) if isinstance(a, dict) and svc._text(a.get("ticker"))] if use_live else []
    out = svc.split(svc.merge(items, []), limit)
    target = asked or live_date
    wire_date = target if use_live else None
    out.update({
        "date": target, "requested_date": asked, "latest": asked is None, "held": bool(use_live),
        "wire_date": wire_date, "wire_status": engine.wire_freshness(wire_date) if asked is None else None,
        "sources": {"wire": {"held": bool(use_live), "count": len(items), "recorded_at": None},
                    "fmp": {"count": 0, "held_rows": 0, "may_grow": False, "settle_days": svc.FMP_SETTLE_DAYS}},
        "store_ok": False, "dates": [live_date] if live_date else [], "retention_days": svc.RETENTION_DAYS, "full": True,
    })
    return out
