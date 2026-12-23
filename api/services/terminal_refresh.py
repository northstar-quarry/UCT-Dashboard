"""The Terminal's slow panels, refreshed overnight instead of by the first member who opens them.

WHY (measured on production, 2026-12-22): MKTH, ERNSC and SETH served answers built on 2026-11-24, and AUCT and RATES
answers of 2026-11-23. Each module rebuilds only when a member asks (`held_build`, the house rule that a request never
builds on its own thread), and answers that member from the OLD copy. A panel nobody opened for a month was a month old for
the next person who did. The long builds also had to finish between two deploys, 18 minutes apart (median) that day.

WHAT THIS DOES: `tick()` runs on the scheduler every ten minutes of the night (New York time) and asks ONE module for its
answer, exactly as a member's request would. The module's own `due` rule decides whether anything is built, on its own
background thread. Nothing here computes, holds or writes an answer, and nothing here can make a panel build twice.

ONE A TICK, CHOSEN BY THE CLOCK. The turn is the number of ten-minute steps since the epoch, never a counter: a process
restarted every 18 minutes would start a counter again at the first panel and never reach the last one.

THE LONG BUILDS (`LONG`) take turns only in `LONG_HOURS_ET`, when deploys are rare. `api/main.py` registers the job on the
scheduler's leader; the other processes read what it wrote (`held_build.HeldBuild._reread_if_changed`).
"""
from __future__ import annotations

import importlib
import logging
from datetime import datetime
from typing import Optional

from api.services.market_history import ET, quiet

_log = logging.getLogger(__name__)

STEP_MIN = 10
CRON_HOURS_ET = "20-23,0-6"
CRON_MINUTES = "*/10"
LONG_HOURS_ET = range(1, 6)

#: (Terminal code, module, function, keyword arguments). Each function is the one the panel's own route calls.
LIGHT = (
    ("RATES", "api.services.treasury_yields", "get_yields", {"wait_s": 0.0}),
    ("RATES real", "api.services.treasury_real_yields", "get_real", {"wait_s": 0.0}),
    ("AUCT", "api.services.treasury_auctions", "get_auctions", {"wait_s": 0.0}),
    ("MNA", "api.services.mergers", "get_latest", {"wait_s": 0.0}),
    ("IDXC", "api.services.index_changes", "get_changes", {"wait_s": 0.0}),
    ("DVD", "api.services.dividends_market", "get_market_dividends", {"wait_s": 0.0}),
    ("EEHSC", "api.services.estimate_revisions", "get_breadth", {}),
)
LONG = (
    ("MKTH", "api.services.market_history", "get_market_history", {"wait_s": 0.0}),
    ("ERNSC", "api.services.sector_earnings", "get_season", {}),
    ("SETH", "api.services.setup_history", "get_study", {}),
)


def now_et() -> datetime:
    return datetime.now(ET)


def turn(now: datetime) -> Optional[tuple]:
    """Pure: the one panel whose turn it is at `now`, or None outside the quiet span."""
    now = now.astimezone(ET)
    if not quiet(now):
        return None
    step = int(now.timestamp() // (STEP_MIN * 60))
    if now.hour in LONG_HOURS_ET:
        # every other step is a long one, so each long build is asked about once an hour
        return LONG[(step // 2) % len(LONG)] if step % 2 else LIGHT[(step // 2) % len(LIGHT)]
    return LIGHT[step % len(LIGHT)]


def carry_on(entry: tuple, now: datetime) -> tuple:
    """In the long hours a light panel gives its turn to a setup study a restart stopped part-way
    (`setup_history.unfinished`), so it goes on within 20 minutes instead of an hour. The light panels have the
    evening's turns too. Never raises."""
    if entry in LONG or now.astimezone(ET).hour not in LONG_HOURS_ET:
        return entry
    try:
        from api.services import setup_history
        waiting = setup_history.unfinished(now) is not None
    except Exception:  # noqa: BLE001 -- the light panel keeps its turn
        waiting = False
    return LONG[-1] if waiting else entry


def tick(now: Optional[datetime] = None) -> Optional[str]:
    """Ask the panel whose turn it is. Returns what was asked and what it said (the log's words). Never raises."""
    now = now or now_et()
    entry = turn(now)
    if entry is None:
        return None
    entry = carry_on(entry, now)
    code, module, name, kwargs = entry
    try:
        got = getattr(importlib.import_module(module), name)(**kwargs)
        said = f"{code}: {got.get('status')} built_at={got.get('built_at') or got.get('read_at')}"
        _log.info("[terminal-refresh] %s", said)
    except Exception as exc:  # noqa: BLE001 -- one panel's fault never costs the others their turn
        said = f"{code}: failed ({type(exc).__name__})"
        _log.warning("[terminal-refresh] %s", said)
    return said
