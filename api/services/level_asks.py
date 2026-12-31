"""⭐⭐ (2026-12-30) A LEVEL A PROGRAM READS IS WORKED OUT BECAUSE IT READS IT.

The current levels (the GEX walls and zero gamma, the dark-pool zones, max pain) were served to a formula or a program only
from what the server happened to hold: "one is computed while its GEX Walls overlay is open". So `bar.data('UCT_GEX_CALL_WALL')`
drew nothing on a chart whose member had not also opened the overlay, and an alert on it never spoke.

``ask(symbol, groups)`` starts the SAME computation the overlay starts, through the same slot and cache (`signature._serve_gxw`,
`_serve_dpl`; `positioning.levels`), off the request's thread (an options chain can take 25 s), and says whether an answer is
still on its way. ⛔ Only for a chart or an alert that reads the level (`groups_of`), never for a sweep over many symbols.
Bounded: ``WORKERS`` at once, ``WAITING_MAX`` asked and not yet finished (past it nothing is started and the read says it has
no level, as before); one ask per symbol and group at a time; one that came back with nothing is not asked again for
``QUIET_S``. Kill switch: ``PINE_LEVELS_ON_ASK=0`` (every read is then of what is held, as before)."""
from __future__ import annotations

import asyncio
import functools
import logging
import os
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Callable, Dict, Iterable, Mapping, Optional, Set, Tuple

from api.services import chart_pictures

log = logging.getLogger(__name__)

ENV = "PINE_LEVELS_ON_ASK"
WORKERS = 3
WAITING_MAX = 60
QUIET_S = 120.0
#: past this an ask is no longer waited for (its thread may still finish and fill the cache)
GIVE_UP_S = 45.0

#: catalog series -> the computation that answers it, and the held payload it lands in (`pine_financial_uct.held_levels`)
GROUPS: Dict[str, Tuple[str, ...]] = {
    "gex": ("call_wall", "put_wall", "zero_gamma", "busiest_strike"),
    "dpl": ("dark_pool_level", "dark_pool_zone_low", "dark_pool_zone_high"),
    "posn": ("max_pain",),
    # (2026-12-31) the lists a program reads as they stand now, and the disclosed counts (`chart_pictures`)
    **{g: tuple(s for s, of in chart_pictures.SERIES.items() if of == g) for g in chart_pictures.GROUPS},
}
HELD_AS = {"gex": "gxw", "dpl": "dpl", "posn": "posn", **{g: g for g in chart_pictures.GROUPS}}

_lock = threading.Lock()
_running: Dict[Tuple[str, str], float] = {}
_quiet: Dict[Tuple[str, str], float] = {}
_pool: Optional[ThreadPoolExecutor] = None


def on() -> bool:
    return os.environ.get(ENV, "1").strip() != "0"


def group_of(series: Any) -> Optional[str]:
    return next((g for g, names in GROUPS.items() if series in names), None)


def group_of_field(spec: Any) -> Optional[str]:
    """The group of a catalog field worked out because it is read: a CURRENT level (its recorded history is not), or a field
    of `chart_pictures`. None for every other."""
    if not isinstance(spec, Mapping) or (spec.get("current") is not True and spec.get("store") != chart_pictures.STORE):
        return None
    return group_of((spec.get("periods") or {}).get("D"))


def groups_said(raw: Any) -> Set[str]:
    """The groups a request names (``?levels=gex,posn``); an unknown word is left out."""
    return {w for w in str(raw or "").lower().split(",") if w in GROUPS}


def _gex(sym: str) -> None:
    from api.routers import signature
    signature._serve_gxw(sym)


def _dpl(sym: str) -> None:
    from api.routers import signature
    signature._serve_dpl(sym)


def _posn(sym: str) -> None:
    from api.services.options_analytics import flags, positioning
    if flags.is_on("OPTIONS_POSITIONING_VOCAB_ENABLED"):
        asyncio.run(positioning.levels(sym))


BUILDERS: Dict[str, Callable[[str], None]] = {"gex": _gex, "dpl": _dpl, "posn": _posn, **{
    g: functools.partial(chart_pictures.build, g) for g in chart_pictures.GROUPS}}


def _held(sym: str) -> Mapping[str, Any]:
    from api.services import pine_financial_uct
    return pine_financial_uct.held_levels(sym)


def _run(key: Tuple[str, str]) -> None:
    sym, group = key
    try:
        BUILDERS[group](sym)
    except Exception:  # noqa: BLE001 -- the read says it has no level
        log.warning("level_asks: %s for %s failed", group, sym, exc_info=True)
    finally:
        with _lock:
            _running.pop(key, None)
            _quiet[key] = time.monotonic()
            if len(_quiet) > 2000:
                for old in sorted(_quiet, key=_quiet.get)[:1000]:
                    _quiet.pop(old, None)


def ask(symbol: Any, groups: Iterable[str]) -> bool:
    """Start what is not held for these groups; True while an answer is on its way. Never raises (False)."""
    global _pool
    try:
        sym = str(symbol or "").strip().upper()
        wanted = [g for g in groups if g in GROUPS]
        if not on() or not sym or not wanted:
            return False
        held, now, waiting = _held(sym), time.monotonic(), False
        for g in wanted:
            if held.get(HELD_AS[g]) is not None:
                continue
            key = (sym, g)
            with _lock:
                began = _running.get(key)
                if began is not None:
                    waiting = waiting or now - began < GIVE_UP_S
                    continue
                if now - _quiet.get(key, -QUIET_S) < QUIET_S or len(_running) >= WAITING_MAX:
                    continue
                _running[key] = now
                if _pool is None:
                    _pool = ThreadPoolExecutor(max_workers=WORKERS, thread_name_prefix="level-ask")
                pool = _pool
            try:
                pool.submit(_run, key)
            except RuntimeError:                     # the process is going down
                with _lock:
                    _running.pop(key, None)
                continue
            waiting = True
        return waiting
    except Exception:  # noqa: BLE001
        log.exception("level_asks failed for %s", symbol)
        return False
