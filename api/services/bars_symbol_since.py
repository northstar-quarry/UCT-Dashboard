"""A dated intraday window before its symbol's own run settles AT ONCE (2026-12-17).

WHY. The vendor keys intraday aggregates by the symbol a company traded as at the time, while its DAILY series of a
renamed company is grafted back across the rename (MAGN: Glatfelter's daily from 1994, intraday from the 2024-11-05
rename; ENOV: Colfax's daily from 2008, intraday from 2022). A chart's `to=` window before the rename
(`bars_fetch._get_bars_to_response`) walked back two empty fill rounds, the daily said the series traded, so the fill
ended "gap"; the window then settles only on a SECOND gap end at least `_TO_WINDOW_FAIL_TTL` (20 s) after the first,
plus the vendor's affirmative "nothing at or before" (`_vendor_has_intraday_before`). Every date before the rename
(each its own window key) paid the warming 503 for 20 s and more before the chart could show its answer, which is the
settled empty window (`no_intraday_history`, with the series' earliest held rows).

THE FACT, PREPARED AHEAD. The vendor's ticker events (`tools/history_lake/identity.py`'s `ref/ticker_events.jsonl`)
say on which day each current symbol's own run began (`api/data/bars_symbol_since.json`, written by
`tools/history_lake/symbol_since.py`). A window whose cutoff is before that day asks the vendor ONCE per
(symbol, timeframe) whether it holds any bar before the run (`_vendor_has_intraday_before` at the run's first day minus
one second: the same read, the same affirmative-empty rule, read twice). "None" covers EVERY cutoff before the run, so
the window answers the settled 200 at once (`bars_fetch._no_intraday_response`, the answer the slow path reaches 20 s
later), and so does every later date before the run.

⛔ THE TABLE ONLY SAYS WHEN TO ASK; THE VENDOR DECIDES. The events are noisy (Agilent's record names AWD from 2005) and
a reused symbol's earlier holder still has bars under it (META's Roundhill window): the vendor holding ANY bar before
the run (or failing, or not answering inside `PROBE_WAIT_S`) leaves the window to `_get_bars_to_response` exactly as
before. A cutoff on or after the run's first day is never touched.

Never raises (`settled_window` answers None on anything unexpected).
"""
from __future__ import annotations

import datetime as _dt
import functools
import json
import threading
import time
from pathlib import Path
from typing import Optional
from zoneinfo import ZoneInfo

TABLE = Path(__file__).resolve().parents[1] / "data" / "bars_symbol_since.json"
INTRADAY_TFS = ("1", "5", "15", "30", "60")
_NY = ZoneInfo("America/New_York")
#: How long the request waits for its probe (a vendor read, twice); past it the window takes the slow path while the
#: probe finishes in the background and its answer serves the next ask (the client re-asks in 3 s).
PROBE_WAIT_S = 1.5
#: How long a probe's answer stands: history before a day does not change.
VERDICT_TTL_S = 6 * 3600
#: A probe that failed is not asked again for this long (the slow path answers meanwhile).
FAULT_TTL_S = 60

_lock = threading.Lock()
_verdicts: dict = {}     # (sym, tf) -> (expires_monotonic, "none" | "has" | "fault")
_inflight: dict = {}     # (sym, tf) -> threading.Event


@functools.lru_cache(maxsize=1)
def _table() -> dict:
    """{symbol: "YYYY-MM-DD"}: the first day of the symbol's current run, per the vendor's ticker events."""
    try:
        doc = json.loads(TABLE.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    out = {}
    for day, syms in (doc.get("since") or {}).items():
        if not isinstance(day, str) or len(day) != 10:
            continue
        for s in str(syms or "").split():
            out[s.upper()] = day
    return out


def since_of(symbol: str) -> Optional[str]:
    return _table().get(str(symbol or "").upper())


def _run_start_key(day: str) -> int:
    """Epoch seconds of 00:00 New York time on `day`."""
    y, m, d = (int(x) for x in day.split("-"))
    return int(_dt.datetime(y, m, d, tzinfo=_NY).timestamp())


def _verdict(key):
    with _lock:
        hit = _verdicts.get(key)
        if hit is not None and hit[0] > time.monotonic():
            return hit[1]
        return None


def _probe(sym: str, tf: str, before_key: int) -> Optional[str]:
    """'none' (the vendor holds no `tf` bar at or before `before_key`), 'has', 'fault', or None (still running past
    PROBE_WAIT_S). One probe per (sym, tf) in flight; its answer is kept for every later ask."""
    from api.services import bars_fetch as _bf
    from api.services import bars_cpu_pin as _cpu_pin
    key = (sym, tf)
    v = _verdict(key)
    if v is not None:
        return v
    with _lock:
        ev = _inflight.get(key)
        mine = ev is None
        if mine:
            ev = threading.Event()
            _inflight[key] = ev
    if mine:
        def run(_ev=ev):
            try:
                try:
                    got = "has" if _bf._vendor_has_intraday_before(sym, tf, before_key) else "none"
                    ttl = VERDICT_TTL_S
                except Exception:  # noqa: BLE001 - no affirmative answer: the slow path decides
                    got, ttl = "fault", FAULT_TTL_S
                with _lock:
                    _verdicts[key] = (time.monotonic() + ttl, got)
            finally:
                with _lock:
                    _inflight.pop(key, None)
                _ev.set()
        try:
            threading.Thread(target=_cpu_pin.bg(run), daemon=True, name=f"bars-since-probe-{sym}-{tf}").start()
        except Exception:  # noqa: BLE001
            with _lock:
                _inflight.pop(key, None)
            ev.set()
            return None
    ev.wait(timeout=_bf._bounded_wait(PROBE_WAIT_S))
    return _verdict(key)


def settled_window(ticker: str, tf: str, bars: int, to_str: str):
    """The settled `no_intraday_history` answer for an intraday `to=` window whose cutoff is before its symbol's own run
    and before which the vendor holds nothing; None (take `_get_bars_to_response`) otherwise."""
    try:
        tf = str(tf)
        sym = str(ticker or "").upper()
        to_day = str(to_str or "")[:10]
        if tf not in INTRADAY_TFS or len(to_day) != 10:
            return None
        since = since_of(sym)
        if since is None or not to_day < since:
            return None
        from api.services import bars_fetch as _bf
        # the route's own era mapping (QQQ -> QQQQ) and its yfinance-only symbols keep their own path
        if _bf._is_yf_only_symbol(sym) or _bf._replay_effective_symbol(sym, to_day) != sym:
            return None
        # rows the store holds at or before the cutoff are the slow path's to serve, whatever the vendor says
        y, m, d = (int(x) for x in to_day.split("-"))
        to_key = int(_dt.datetime(y, m, d, 23, 59, 59, tzinfo=_NY).timestamp())
        # (2026-12-22) another company's bars sit under this symbol before its run (`bars_series_start`): the vendor
        # would answer "has", after a wait. `_get_bars_to_response` settles that window itself, with no vendor read.
        from api.services import bars_series_start as _start
        _key = _start.cut_key(sym, tf)
        if _key is not None and to_key < _key:
            return None
        if _bf._sqlite.get_bars_before(sym, tf, 1, to_key):
            return None
        if _probe(sym, tf, _run_start_key(since) - 1) != "none":
            return None
        return _bf._no_intraday_response(sym, tf, sym, bars, "no_intraday_history")
    except Exception:  # noqa: BLE001 - never a chart's error: the slow path answers
        return None


def _reset_for_tests() -> None:
    with _lock:
        _verdicts.clear()
        _inflight.clear()
    clear = getattr(_table, "cache_clear", None)   # (a test may have swapped the table for a plain function)
    if clear is not None:
        clear()
