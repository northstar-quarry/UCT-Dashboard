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

A REUSED SYMBOL WHOSE EARLIER HOLDER STOPPED LONG BEFORE ITS CURRENT COMPANY (2026-12-26). The rig's go-to-date
windows on APP (AppLovin; American Apparel's symbol to 2015-10-05) at 2020-08-01 and RKT (Rocket; Rock-Tenn's to
2015-07-01) at 2017-04-17 failed on every visit: the vendor answers "has" (the earlier company's bars), so the window
took the slow path and its 20 s of warming 503s, and the chart gave up. CRWD, PLTR, KDP (no earlier holder) settled at
once. Such a window now settles at once too, with the SAME answer (0 rows, `no_intraday_history`), when ALL hold:
  * the symbol's CURRENT company's first day is known: `bars_series_start`'s table (the history lake's identity plan:
    another company's bars sit under the symbol), read whatever its switch says (dry, 1 or 0), and the cutoff is
    before it;
  * the symbol is not one whose history the lake STITCHES (META from FB's 2012 bars: the device holds the company's
    own bars before the symbol's run, so "nothing before" would be false) and has no curated identity window
    (`bars_identity`: META, CALY, CCC, MSGE ... keep their own rules);
  * the rule's own switch, BARS_REUSED_PRELISTING_SETTLE_ENABLED, is not "0" (default on; "0" = today's answers);
  * the vendor's NEWEST bar before that day (the same one probe, which now also reads its time) is at least
    EARLIER_HOLDER_GAP_DAYS (150) before it: the earlier holder was gone, not handing the symbol over.
The earlier holder's bars are never served: not as the window, and not as `earliest` (the rows beside the answer start
at the current company's first day). D / W / M windows follow the same rule from the store's own rows
(`daily_settles`, called by `_get_bars_to_response`: the listing cut cannot see a break that is not inside the window).
A cutoff on or after the current company's first day, a symbol outside the table, a short gap, a probe that fails or is
late: today's path, unchanged.

WHY META KEEPS THE SLOW PATH. META's earlier holder (Roundhill's Metaverse ETF) traded under META until 2022-01-28
(`bars_identity`), 132 days before Meta took the symbol on 2022-06-09, and Meta's own 2012-2022 history is FB's,
which the lake stitches in: a settled "no_intraday_history" before 2022-06-09 would tell the device the series starts
there (network.js `_beforeStartRows`) while it holds a decade of the company's bars. Both guards keep it: META is
stitched, and its gap is under 150 days. The gap: of the table's 1,345 symbols with a prior-holder record
(tools/history_lake/prior_holders.json, the vendor's reference at the symbol's last bar before the run), 1,268 were
dark a year or more before the current company (APP 2,019 days, RKT 1,862) and 10 under 150 (AI 46, COHR 70, VXX 93:
handoffs and returns, which keep the slow path). 150 is the repo's own "another security" bar
(`listing_break.GAP_STANDALONE_DAYS`, `tools/history_lake/identity.py` DARK_DAYS).

Never raises (`settled_window` and `daily_settles` answer None / False on anything unexpected).
"""
from __future__ import annotations

import datetime as _dt
import functools
import json
import os
import threading
import time
from pathlib import Path
from typing import Optional
from zoneinfo import ZoneInfo

from api.services import listing_break as _listing_break

TABLE = Path(__file__).resolve().parents[1] / "data" / "bars_symbol_since.json"
INTRADAY_TFS = ("1", "5", "15", "30", "60")
DATE_TFS = ("D", "W", "M")
#: THE RULE'S OWN SWITCH (2026-12-26, review of #6524), read on every call: "1" (the default: on) | "0" (off: today's
#: answers, for the intraday settle and `daily_settles` alike). It is the series-start table's first member-facing use
#: and is independent of BARS_SERIES_START (that switch's "0" does not stop it; this one does).
ENV = "BARS_REUSED_PRELISTING_SETTLE_ENABLED"
#: An earlier holder whose newest bar under the symbol is at least this many calendar days before the current company's
#: first day was GONE (module doc: the measured gaps); a shorter gap keeps today's slow path.
EARLIER_HOLDER_GAP_DAYS = _listing_break.GAP_STANDALONE_DAYS
_NY = ZoneInfo("America/New_York")
#: How long the request waits for its probe (a vendor read, twice); past it the window takes the slow path while the
#: probe finishes in the background and its answer serves the next ask (the client re-asks in 3 s).
PROBE_WAIT_S = 1.5
#: How long a probe's answer stands: history before a day does not change.
VERDICT_TTL_S = 6 * 3600
#: A probe that failed is not asked again for this long (the slow path answers meanwhile).
FAULT_TTL_S = 60

_lock = threading.Lock()
_verdicts: dict = {}     # (sym, tf, before_key) -> (expires_monotonic, "none" | "has" | "fault", newest bar's unix s | None)
_inflight: dict = {}     # (sym, tf, before_key) -> threading.Event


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
    """(verdict, newest bar's unix s or None), or None (no standing verdict)."""
    with _lock:
        hit = _verdicts.get(key)
        if hit is not None and hit[0] > time.monotonic():
            return hit[1], hit[2]
        return None


def _probe(sym: str, tf: str, before_key: int):
    """('none' | 'has' | 'fault', newest bar's unix s or None), or None (still running past PROBE_WAIT_S). 'none': the
    vendor holds no `tf` bar at or before `before_key`; 'has' carries the newest one's time when the vendor gave it. One
    probe per (sym, tf, before_key) in flight; its answer is kept for every later ask."""
    from api.services import bars_fetch as _bf
    from api.services import bars_cpu_pin as _cpu_pin
    key = (sym, tf, int(before_key))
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
                last = None
                try:
                    has, last = _bf._vendor_intraday_before(sym, tf, before_key)
                    got = "has" if has else "none"
                    ttl = VERDICT_TTL_S
                except Exception:  # noqa: BLE001 - no affirmative answer: the slow path decides
                    got, ttl = "fault", FAULT_TTL_S
                with _lock:
                    _verdicts[key] = (time.monotonic() + ttl, got, last)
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


def enabled() -> bool:
    """ENV is not "0" (the default is on)."""
    return os.environ.get(ENV, "1").strip() != "0"


def reused_start(sym: str) -> Optional[tuple]:
    """(day, 00:00 New York key) of a REUSED symbol's current company's first day, for the symbols this rule may settle
    (module doc): in `bars_series_start`'s table (read whatever its switch says), not stitched, no `bars_identity`
    window, and the rule's own switch (ENV) not "0". None otherwise (today's path)."""
    if not enabled():
        return None
    from api.services import bars_identity as _identity
    from api.services import bars_series_start as _start
    sym = str(sym or "").upper()
    hit = _start.start_of(sym)
    if not hit or sym in _start._stitched() or _identity.windows_for(sym):
        return None
    return str(hit[0]), int(hit[1])


def _gone_before(last_s, start_key: int) -> bool:
    """The earlier holder's newest bar (unix s) is at least EARLIER_HOLDER_GAP_DAYS before the current company's first
    day. An unknown time proves nothing."""
    if last_s is None or isinstance(last_s, bool) or not isinstance(last_s, (int, float)) or last_s <= 0:
        return False
    return int(start_key) - int(last_s) >= EARLIER_HOLDER_GAP_DAYS * 86400


def _ymd_minus(ymd: int, days: int) -> int:
    d = _dt.date(ymd // 10000, ymd // 100 % 100, ymd % 100) - _dt.timedelta(days=days)
    return d.year * 10000 + d.month * 100 + d.day


def daily_settles(ticker: str, tf: str, to_str: str) -> bool:
    """A D / W / M `to=` window of a reused symbol (`reused_start`) whose cutoff is before its current company's first
    day, and whose store holds no row in the EARLIER_HOLDER_GAP_DAYS before that day while it holds the earlier holder's
    older rows: every row at or before the cutoff is the earlier holder's, so the window is empty for this company.
    Read from the store's own rows (no vendor read). A monthly row is keyed on its month's first day, so the month the
    company started in is not counted as the earlier holder's. False on anything else (today's path)."""
    try:
        tf = str(tf)
        if tf not in DATE_TFS:
            return False
        to_day = str(to_str or "")[:10]
        if len(to_day) != 10:
            return False
        start = reused_start(ticker)
        if start is None or not to_day < start[0]:
            return False
        from api.services import bars_fetch as _bf
        sym = str(ticker or "").upper()
        start_ymd = int(start[0].replace("-", ""))
        before = start_ymd // 100 * 100 + 1 if tf == "M" else start_ymd       # (the start's own month is the company's)
        rows = _bf._sqlite.get_bars_before(sym, tf, 1, before - 1)
        if not rows:
            return False
        last = int(rows[-1][0])
        if tf == "M":                                       # the earlier holder's month counts to its last day
            y, m = last // 10000, last // 100 % 100
            nxt = _dt.date(y + (m == 12), m % 12 + 1, 1) - _dt.timedelta(days=1)
            last = nxt.year * 10000 + nxt.month * 100 + nxt.day
        return last <= _ymd_minus(start_ymd, EARLIER_HOLDER_GAP_DAYS)
    except Exception:  # noqa: BLE001 - never a chart's error: the window is served as before
        return False


def _reused_window(sym: str, tf: str, bars: int, to_day: str, to_key: int, start: tuple):
    """The settled answer for an intraday window before a reused symbol's current company whose earlier holder was gone
    EARLIER_HOLDER_GAP_DAYS before it (module doc), or None (today's path). Rows the store holds before the company
    are the earlier holder's when none is newer than the vendor's newest bar before it: they are not served, and
    `earliest` starts at the company's first day. The store is read up to the company's first day, as `daily_settles`
    reads it (review of #6524: a row between the cutoff and the start that the vendor does not know of proves nothing)."""
    from api.services import bars_fetch as _bf
    got = _probe(sym, tf, start[1] - 1)
    if not got:
        return None
    verdict, last = got
    held = _bf._sqlite.get_bars_before(sym, tf, 1, start[1] - 1)
    if verdict == "none":
        if held:
            return None                                    # (as before: held rows the vendor does not know of)
    elif verdict != "has" or not _gone_before(last, start[1]):
        return None
    elif held and int(held[-1][0]) > int(last):
        return None                                        # the store holds a row newer than the vendor's: not proven
    return _bf._no_intraday_response(sym, tf, sym, bars, "no_intraday_history", earliest_from=start[1])


def settled_window(ticker: str, tf: str, bars: int, to_str: str):
    """The settled `no_intraday_history` answer for an intraday `to=` window whose cutoff is before its symbol's own run
    and before which the vendor holds nothing, or before a reused symbol's current company whose earlier holder was gone
    long before it (`_reused_window`); None (take `_get_bars_to_response`) otherwise."""
    try:
        tf = str(tf)
        sym = str(ticker or "").upper()
        to_day = str(to_str or "")[:10]
        if tf not in INTRADAY_TFS or len(to_day) != 10:
            return None
        since = since_of(sym)
        start = reused_start(sym)
        if start is not None and not to_day < start[0]:
            start = None
        if start is None and (since is None or not to_day < since):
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
        if start is not None:
            return _reused_window(sym, tf, bars, to_day, to_key, start)
        if _bf._sqlite.get_bars_before(sym, tf, 1, to_key):
            return None
        got = _probe(sym, tf, _run_start_key(since) - 1)
        if not got or got[0] != "none":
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
