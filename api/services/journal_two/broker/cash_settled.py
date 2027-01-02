"""What an option on an index paid when it ended.

It ends in cash: no shares come that could hold what it had made. The broker's record of its end may name that cash. Where it does not, most of them
settle on the index's own close of their last day, and this server holds that (api/index_bars.py). Not known here are those that settle on a special
print of the morning: SPX, NDX and RUT on a third Friday under their own name, the VIX, DJX. Until 2027-01-02 every one of them ended at nothing: a
call $30 in the money was a loss of all it had cost, and a put sold and owed for was a gain.
"""
from __future__ import annotations

import os
import time
from datetime import date, datetime, timedelta, timezone

from api.services.journal_two import trading_days
from api.services.journal_two.broker import snaptrade_adapter as adapter

# The contract's root: the index whose close it settles on, and how many times smaller it is.
_ON_THE_CLOSE = {"SPXW": ("SPX", 1), "XSP": ("XSP", 1), "NDXP": ("NDX", 1), "XND": ("XND", 1), "RUTW": ("RUT", 1), "MRUT": ("RUT", 10)}
_WEEKLY = {"SPX": "SPXW", "NDX": "NDXP", "RUT": "RUTW"}      # a broker may call them all by the index's name: on every day but the monthly one it is one of these
_read: dict[str, tuple[float, float, dict[str, float]]] = {}      # index: (which copy of its bars was read, when that was stored, its closes by day)


def _closes(index: str) -> tuple[float, dict[str, float]]:
    """When this server's bars of an index were stored, and its closes by day. Each copy is read once: after a restart they are only on the disk, 0.7 MB
    for an index, and with a thousand ended options they were read a thousand times in every sync (ten seconds, 2027-01-02)."""
    from api import index_bars
    entry = index_bars._in_memory(index, "D")
    try:
        copy = float(entry.get("saved_at") or 0) if entry else os.stat(index_bars._disk_path(index, "D")).st_mtime_ns
    except OSError:
        return 0.0, {}      # it holds nothing of it
    if index not in _read or _read[index][0] != copy:
        entry = entry or index_bars._load_disk(index, "D") or {}
        _read[index] = copy, float(entry.get("saved_at") or 0), {
            datetime.fromtimestamp(b["t"], timezone.utc).date().isoformat(): float(b["c"]) for b in entry.get("series") or []}
    return _read[index][1:]


def _close(index: str, day: date) -> float | None:
    """The index's close of a day that is over, from the bars this server holds; no vendor is asked."""
    if day >= trading_days.today_et():
        return None
    from api import index_bars
    stored, closes = _closes(index)
    if day.isoformat() == max(closes, default="") and index_bars._settled_since_saved("D", stored, time.time()):
        return None      # read before that day had ended
    return closes.get(day.isoformat())


def _root(ev: dict, day: date) -> str:
    root = ev.get("root") or adapter.letters(ev["underlying"])
    third = date(day.year, day.month, 15)
    third += timedelta(days=(4 - third.weekday()) % 7)
    return root if day == trading_days.session_on_or_before(third) else _WEEKLY.get(root, root)


def paid(ev: dict, bought: bool | None = None) -> float | None:
    """What it paid for one share, None where nobody knows it, and for every option on shares. `ev`: the record of its end
    (snaptrade_adapter.to_option_event). `bought`: was it, when that is known."""
    if not adapter.ends_in_cash(ev["underlying"]):
        return None
    cash, many, strike, own = ev.get("settledCash"), ev.get("contracts") or 0, float(ev["strike"]), _on_the_close(ev)
    if cash and many > 0:
        each = round(abs(cash) / (many * 100), 6)
        # A bought one brings money and a written one costs some: anything else is a mere fee, and so is what is far from the index's own close.
        # And the strike is a price, not what was paid, also with a fee in it.
        if (bought is None or (cash > 0) == bought) and abs(each - strike) > 0.25 and (own is None or abs(each - own) <= 0.5 + own / 4):
            return each
    return own


def _on_the_close(ev: dict) -> float | None:
    """What it was worth at the index's own close of its last day, None where that does not say it."""
    strike = float(ev["strike"])
    try:
        day = date.fromisoformat(str(ev["expiration"])[:10])
    except ValueError:
        return None
    index, smaller = _ON_THE_CLOSE.get(_root(ev, day), (None, 1))
    close = _close(index, day) if index else None
    if close is None:
        return None
    return round(max(0.0, (close / smaller - strike) * (1 if ev["contractType"] == "call" else -1)), 2)


def unsaid(t: dict) -> bool:
    """An index option that stands at nothing in the journal: is that not what is known of its end? `t`: as option_marks reads it."""
    return adapter.ends_in_cash(t["underlying"]) and paid(
        {"underlying": t["underlying"], "strike": t["strike"], "expiration": t["expiration"], "contractType": t["contract_type"]}) != 0


def nobody_knows(t: dict) -> bool:
    """An index option of which nothing says what it paid. `t`: a trade as hand_over reads it, whose record named no cash."""
    return adapter.ends_in_cash(t["underlying"]) and paid(
        {"underlying": t["underlying"], "strike": t["leg_strike"], "expiration": t["leg_expiration"], "contractType": t["leg_type"]}) is None
