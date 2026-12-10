"""ODD-LOT BARS ARE NOT DRAWN (2026-12-10). OFF unless BARS_HIDE_ODD_LOTS=1.

WHY. Until #4511 (2026-12-10) a stretch Massive held no bar of was filled from another vendor, whose bars include trades
under 100 shares. A trade that small sets no price on the tape, so Massive, TradingView and everyone else draw nothing
there. We still hold those bars: wrong prices, some with no volume at all, most of them on thinly traded names.

WHAT. A stored intraday bar of under SHARES shares at under $PRICE is left out of what is SERVED (a chart, and the device
packs, which read the same way) and out of the 30m / 60m made from it. ⛔ NOTHING IS DELETED: off, every bar is back.

⛔ THREE SMALL BARS ARE REAL, and stay:
  * one from before its stock's reverse split: our history is adjusted, so 1,000 real shares can read as 20 today;
  * an over-the-counter stock's: its trades set prices at any size;
  * a name no exchange session governs (an index, crypto, breadth): decided by the caller's own clamp rule.
So a name is touched only when a file made from Massive's own lists (`refresh`: the names its recent daily bars hold,
which are the listed ones; its reverse splits) says so. No such file, or an old one: nothing is hidden.

Only bars of [START, END): before it no chart holds one; from END on no other vendor's bar is stored, and a bar still
forming must never blink.
"""
from __future__ import annotations

import json
import logging
import os
import time
from datetime import date, datetime, timedelta
from typing import Optional
from zoneinfo import ZoneInfo

_log = logging.getLogger(__name__)
_ET = ZoneInfo("America/New_York")
SHARES, PRICE = 100, 100.0
FIRST_DAY = date(2025, 10, 1)
START, END = (int(datetime(*d, tzinfo=_ET).timestamp()) for d in ((2025, 10, 1), (2026, 12, 11)))
LISTED_SESSIONS = 5                          # a name that did not trade in this many sessions is left alone
LISTED_MIN = 8000                            # a shorter list is not the market's
REFRESH_S, OLD_S = 12 * 3600.0, 4 * 86400.0
_CHECK_S = 60.0
_held: dict = {"next": 0.0, "stamp": None, "state": None}


def enabled() -> bool:
    return os.environ.get("BARS_HIDE_ODD_LOTS", "0") == "1"


def _path() -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), "odd_lots.json")


def _name(ticker: str) -> str:
    return ticker.upper().replace(".", "-")


def _state() -> Optional[dict]:
    """{"at", "listed": frozenset, "reversed": {name: day}} of the file, or None. One stat a minute."""
    now = time.monotonic()
    if now >= _held["next"]:
        _held["next"] = now + _CHECK_S
        try:
            st = os.stat(_path())
            stamp = (st.st_mtime_ns, st.st_size)
            if stamp != _held["stamp"]:
                with open(_path(), encoding="utf-8") as f:
                    got = json.load(f)
                _held["state"] = {"at": float(got["at"]), "listed": frozenset(got["listed"]),
                                  "reversed": dict(got["reversed"])}
                _held["stamp"] = stamp
        except Exception as e:  # noqa: BLE001 - no list, nothing is hidden
            if _held["stamp"] is not None or not isinstance(e, FileNotFoundError):
                _log.warning("[odd-lots] the list could not be read: %s", type(e).__name__)
            _held.update(stamp=None, state=None)
    got = _held["state"]
    return got if got is not None and time.time() - got["at"] < OLD_S else None


def _from(ticker: str) -> Optional[int]:
    """The instant from which `ticker`'s odd-lot bars are left out; None: none are."""
    got = _state()
    if got is None or _name(ticker) not in got["listed"]:
        return None
    day = got["reversed"].get(_name(ticker))
    return START if day is None else max(START, int(datetime.combine(date.fromisoformat(day), datetime.min.time(),
                                                                     tzinfo=_ET).timestamp()))


def hide(rows: list, ticker: str) -> list:
    """`rows` (stored: (t, o, h, l, c, v), oldest first, one intraday series) without the odd lots. Never raises."""
    try:
        if not rows or int(rows[0][0]) >= END:
            return rows
        lo = _from(ticker)
        if lo is None:
            return rows
        return [r for r in rows
                if not (r[5] is not None and r[5] < SHARES and r[4] is not None and r[4] < PRICE and lo <= r[0] < END)]
    except Exception as e:  # noqa: BLE001 - a chart is never blanked for this
        _log.warning("[odd-lots] %s: %s", ticker, type(e).__name__)
        return rows


# ---- the list ---------------------------------------------------------------------------------------------------

def refresh(today: Optional[date] = None) -> dict:
    """Make the file again from Massive's lists. RAISES when either answer was not whole: the last one stands."""
    from api.services import massive, reference_corp_actions as rca, rth_calendar as cal
    today = today or datetime.now(_ET).date()
    listed, day, n = set(), today, 0
    while n < LISTED_SESSIONS:
        day -= timedelta(days=1)
        if not cal.is_trading_day(day):
            continue
        got = massive.get_grouped_daily_closes(day.isoformat(), adjusted=False)     # (no over-the-counter names)
        if len(got) < LISTED_MIN:
            raise ValueError(f"{len(got)} names on {day}")
        listed.update(_name(t) for t in got)
        n += 1
    back, lo, end = {}, FIRST_DAY, today + timedelta(days=1)
    while lo <= end:
        hi = min(end, lo + timedelta(days=89))
        for r in rca.fetch_confirmed_splits_strict(lo.isoformat(), hi.isoformat(), timeout=20.0):
            if float(r["split_from"]) > float(r["split_to"]):
                t, d = _name(str(r["ticker"])), str(r["execution_date"])[:10]
                back[t] = max(d, back.get(t, ""))
        lo = hi + timedelta(days=1)
    body = {"at": time.time(), "listed": sorted(listed), "reversed": back}
    tmp = _path() + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(body, f)
    os.replace(tmp, _path())
    return {"listed": len(listed), "reversed": len(back)}


def start() -> bool:
    """Keep the list: a background thread, where this is on (bars-api's leader; the worker, for the packs)."""
    from api.services import bars_api_roles, bars_cpu_pin
    if not enabled() or bars_api_roles.role() == "follower":
        return False

    def _loop():
        while True:
            try:
                _log.info("[odd-lots] %s", refresh())
                wait = REFRESH_S
            except Exception as e:  # noqa: BLE001
                _log.warning("[odd-lots] the list could not be made: %s", type(e).__name__)
                wait = 600.0
            time.sleep(wait)
    bars_cpu_pin.background_thread(_loop, "bars-odd-lots").start()
    return True
