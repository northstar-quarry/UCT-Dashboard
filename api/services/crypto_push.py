"""crypto_push.py: tells every page showing a coin the moment its price changed, so no page has to ask on a clock.

WHY (owner, 2026-12-28: "tick by tick ... the best for what we have now"). FMP writes a coin's price about once a second
and the leader reads it twice a second, but a page asked for it once a second (a day chart every two): on production it
showed about three of every four prices, each up to a second late. A stock's price is pushed; a coin's now is too.

HOW
  * `GET /api/stream/coins?pairs=BTCUSD,ETHUSD` (api/routers/crypto_stream.py) is one event stream per page. It carries
    NAMES, never prices: `data: ["BTCUSD"]` = "it changed, read it now". The chart and the header then make the reads
    they always made (`/api/bars`, `/api/crypto/quote`), so one place still folds the price into the candle and every
    pane moves in the same instant.
  * ONE thread per process (`_pump`) runs while a page is listening. Every `PUMP_S` it compares the newest price of each
    coin listened to with the last one it told, and wakes the pages that show it. On a web follower it first takes in
    what the leader wrote (`crypto_mirror.sync`).
  * It keeps those coins viewed, exactly as a page's own reads do (`crypto_bars._live_watch`; on a follower that names
    them to the leader).
  * ⛔ It asks no vendor. `live` False (the feed is behind, or this process has not caught up) sends the pages back to
    their own clock, and so does a stream that ends: a page never depends on this to be right, only to be early.
"""
from __future__ import annotations

import asyncio
import logging
import threading
import time
from typing import Dict, Iterable, List, Optional

logger = logging.getLogger(__name__)

#: How often the newest prices are looked at while a page listens.
PUMP_S = 0.1
#: ...and while live coins are asked for too often in all (`crypto_live.busy`): the pace pages are told to ask at then.
PUMP_BUSY_S = 2.0
#: How often the coins listened to are marked viewed (`crypto_fmp_live.VIEW_IDLE_S` is 30 s, `crypto_mirror.WANT_S` 10 s).
VIEW_EVERY_S = 4.0
#: Coins one page may listen to, and pages one process listens for. A page refused keeps its own clock.
MAX_PAIRS = 40
MAX_LISTENERS = 500

_lock = threading.Lock()
_listeners: set = set()
_state: Dict[str, object] = {"thread": None, "live": False, "told": 0}
_told: Dict[str, float] = {}                      # pair -> the price the pages were last told of


class Listener:
    """One page: the coins it shows, and those that changed since it last looked."""
    __slots__ = ("pairs", "changed", "event", "loop")

    def __init__(self, pairs: Iterable[str], loop, event):
        self.pairs, self.changed = frozenset(pairs), set()
        self.loop, self.event = loop, event

    def take(self) -> List[str]:
        with _lock:
            out = sorted(self.changed)
            self.changed.clear()
        return out


def named(text: str) -> List[str]:
    """The coins in a page's list, once each, at most `MAX_PAIRS`."""
    from api import crypto_bars
    out: List[str] = []
    for raw in (text or "").split(",")[:4 * MAX_PAIRS]:
        if raw.strip() and crypto_bars.is_pair(raw):
            p = crypto_bars.normalize(raw)
            if p not in out:
                out.append(p)
    return out[:MAX_PAIRS]


def listen(pairs: Iterable[str]) -> Optional[Listener]:
    """Start listening (on the event loop), or None: this process is full."""
    one = Listener(pairs, asyncio.get_running_loop(), asyncio.Event())
    with _lock:
        if len(_listeners) >= MAX_LISTENERS:
            return None
        for p in one.pairs:                       # what the page read a moment ago is no news
            if p not in _told:
                _told[p] = _price(p)
        _listeners.add(one)
        start = _state["thread"] is None
        if start:
            _state["thread"] = "starting"
    if start:
        _spawn()
    return one


def leave(one: Listener) -> None:
    with _lock:
        _listeners.discard(one)


def live() -> bool:
    return bool(_state["live"])


def _price(pair: str) -> Optional[float]:
    from api.services import crypto_fmp_live
    row = crypto_fmp_live.last_read(pair)
    return row["price"] if row else None


def _spawn() -> None:
    from api.services import bars_cpu_pin
    t = threading.Thread(target=bars_cpu_pin.bg(_pump), name="crypto-push", daemon=True)
    with _lock:
        _state["thread"] = t
    t.start()


def _turn(view: bool) -> int:
    """One look: the number of pages woken."""
    from api import crypto_bars
    from api.services import crypto_fmp_live, crypto_mirror
    if crypto_mirror.on_follower():
        crypto_mirror.sync()
        up = crypto_mirror.current()
    else:
        up = crypto_fmp_live.healthy()
    with _lock:
        pages = list(_listeners)
    pairs = set().union(*(o.pairs for o in pages)) if pages else set()
    if view:
        for p in pairs:
            crypto_bars._live_watch(p)
    moved = set()
    for p in pairs:
        px = _price(p)
        if px is not None and px != _told.get(p):
            _told[p] = px
            moved.add(p)
    turned = up != _state["live"]
    _state["live"] = up
    woken = 0
    for o in pages:
        mine = o.pairs & moved
        if not mine and not turned:
            continue
        with _lock:
            o.changed |= mine
        try:
            o.loop.call_soon_threadsafe(o.event.set)
            woken += 1
        except RuntimeError:                      # its loop has ended
            leave(o)
    _state["told"] = int(_state["told"]) + len(moved)
    return woken


def _wait_s() -> float:
    from api.services import crypto_live
    return PUMP_BUSY_S if crypto_live.busy() else PUMP_S


def _pump() -> None:
    viewed = 0.0
    while True:
        with _lock:
            if not _listeners:
                _state["thread"], _state["live"] = None, False
                _told.clear()
                return
        now = time.monotonic()
        view = now - viewed >= VIEW_EVERY_S
        if view:
            viewed = now
        try:
            _turn(view)
        except Exception as e:                    # noqa: BLE001 - the thread never dies of one turn
            logger.warning("[crypto_push] turn raised %s", type(e).__name__)
        time.sleep(_wait_s())


def status() -> dict:
    """Counts only."""
    with _lock:
        return {"listeners": len(_listeners), "coins": len(_told), "live": bool(_state["live"]), "told": _state["told"]}


def _reset_for_tests() -> None:
    with _lock:
        _listeners.clear()
        _told.clear()
        _state.update({"thread": None, "live": False, "told": 0})
