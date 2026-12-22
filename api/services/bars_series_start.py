"""A symbol's INTRADAY rows before its current company's first day are another company's (2026-12-22).

WHY. The vendor keys intraday bars by the symbol a company traded as at the time, and a symbol passes from one
company to another. Whatever was ever fetched under a symbol sits in the store under it: MMA 15m held Municipal
Mortgage & Equity's 2003-2008 bars in front of Mixed Martial Arts Group's (listed 2024-03-28), and a chart sent to
2006, or to a date in the sixteen empty years between, drew them as MMA's. Measured 2026-12-21 over the history
lake: 984 symbols (the vendor's events name the other company for 52; 922 were dark 150 days before the current
run; 10 have a prior-holder record naming another company), 364 of them in the charted universe. The daily chart
never showed such bars (`bars_sanitize._apply_listing_cutoff`, `listing_break`); the intraday series had no rule.

THE TABLE (api/data/bars_series_start.json, written by tools/history_lake/series_start.py from the lake's indexes
with tools/history_lake/identity.py's plan, the one the lake's publish applies to the device's pieces): the first
day of each such symbol's current company. A symbol not in it is untouched. Nothing is deleted.

THE RULE, at the store's read door (`bars_sqlite._door`, and `get_bars_first`'s own bound): an intraday row
(1 / 5 / 15 / 30 / 60) keyed before 00:00 New York time of that day is not read, so every reader of the store
(the chart's newest rows, a dated window, the earliest rows beside an empty window, the device packs) starts the
series at the listing. Two callers ask more:
  * a dated window whose cutoff is before that day answers the settled `no_intraday_history`
    (`bars_fetch._get_bars_to_response`), with the listing's first rows as `earliest`;
  * a window fill never asks the vendor for days before it, and reaching it ends the fill "listing"
    (`bars_fetch._fill_to_window`): the window is complete there.
D / W / M are not touched (their own rules: `listing_break`, `bars_identity`), and a read inside
`bars_corrections.raw_reads()` (a read-modify-write caller) sees the rows as stored.

ONE SWITCH, BARS_SERIES_START, read on every call: "dry" (the default: nothing changes; the reads that WOULD lose
rows are counted per symbol and logged on `[series-start] (dry)` every LOG_EVERY_S) | "1" (the rule) | "0" (off,
nothing counted). Never raises.
"""
from __future__ import annotations

import bisect
import datetime as _dt
import functools
import json
import logging
import os
import threading
import time
from operator import itemgetter
from pathlib import Path
from typing import Optional
from zoneinfo import ZoneInfo

log = logging.getLogger(__name__)

ENV = "BARS_SERIES_START"
TABLE = Path(__file__).resolve().parents[1] / "data" / "bars_series_start.json"
INTRADAY_TFS = frozenset(("1", "5", "15", "30", "60"))
LOG_EVERY_S = 1800.0
_NY = ZoneInfo("America/New_York")
_ts = itemgetter(0)

_lock = threading.Lock()
_dry: dict = {}                    # symbol -> [reads that would lose rows, rows]
_logged = {"at": 0.0}


def mode() -> str:
    m = os.environ.get(ENV, "dry").strip().lower()
    return m if m in ("1", "0") else "dry"


@functools.lru_cache(maxsize=1)
def _table() -> dict:
    """{symbol: (day, epoch seconds of 00:00 New York time on it)}, the app's spelling beside the vendor's
    (BRK-B and BRK.B)."""
    try:
        doc = json.loads(TABLE.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    out = {}
    for day, syms in (doc.get("start") or {}).items():
        try:
            y, m, d = (int(x) for x in str(day).split("-"))
            key = int(_dt.datetime(y, m, d, tzinfo=_NY).timestamp())
        except (TypeError, ValueError):
            continue
        for s in str(syms or "").split():
            out[s.upper()] = (str(day), key)
            out[s.upper().replace(".", "-")] = (str(day), key)
    return out


def start_of(ticker: str) -> Optional[tuple]:
    """(day, key) of the symbol's current company's first day, or None (not in the table)."""
    return _table().get(str(ticker or "").upper())


def cut_key(ticker: str, tf: str) -> Optional[int]:
    """The key an intraday read of `ticker` starts at while the rule is ON, else None."""
    if str(tf) not in INTRADAY_TFS or mode() != "1":
        return None
    hit = start_of(ticker)
    return hit[1] if hit else None


def cut_day(ticker: str, tf: str) -> Optional[str]:
    """`cut_key`'s day (YYYY-MM-DD)."""
    if str(tf) not in INTRADAY_TFS or mode() != "1":
        return None
    hit = start_of(ticker)
    return hit[0] if hit else None


def _note_dry(sym: str, rows: int) -> None:
    now = time.monotonic()
    line = None
    with _lock:
        c = _dry.setdefault(sym, [0, 0])
        c[0] += 1
        c[1] += rows
        if now - _logged["at"] >= LOG_EVERY_S:
            _logged["at"] = now
            line = " ".join(f"{s}:{n}/{r}" for s, (n, r) in sorted(_dry.items()))
            _dry.clear()
    if line:
        log.warning("[series-start] (dry) reads that would lose another company's rows (symbol:reads/rows): %s", line)


def clip(ticker: str, tf: str, rows):
    """`rows` (oldest first, key first) without the rows before the symbol's current company. The SAME object when
    nothing is cut: a symbol outside the table, D / W / M, the switch off or dry, a read inside `raw_reads()`."""
    try:
        if not rows or str(tf) not in INTRADAY_TFS:
            return rows
        m = mode()
        if m == "0":
            return rows
        hit = start_of(ticker)
        if hit is None or rows[0][0] >= hit[1]:
            return rows
        from api.services import bars_corrections as _cor
        if _cor._raw.get():
            return rows
        i = bisect.bisect_left(rows, hit[1], key=_ts)
        if m != "1":
            _note_dry(str(ticker).upper(), i)
            return rows
        return rows[i:]
    except Exception:  # noqa: BLE001 - the stored rows still read
        return rows


def _reset_for_tests() -> None:
    with _lock:
        _dry.clear()
        _logged["at"] = 0.0
    clear = getattr(_table, "cache_clear", None)
    if clear is not None:
        clear()
