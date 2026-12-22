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

WHAT THE SERVER STATES (review of #5858). `held_from` / `series_from` (and the device packs' copy of it) are the first
row the DOOR serves (`bars_sqlite.get_first_served_ts`), never the earlier holder's first stored row: a client
proves "nothing older" only when its first row is at or before that key. For a symbol the lake also STITCHES a
predecessor into (the table's `stitched`: META from FB's 2012 bars), the stated key is the day the stitched series
begins (`stated_first`): the device holds the company's bars from there, the server's own rows start at the rename,
so the server never claims its first row is the series' start and the device's stitched bars stay the authority.
The bar contract carries `series_start` ({"own": the door's key, "from": the stated key}) and a per-symbol term in
`history_rev` (`history_epoch`) for a table symbol while the rule is ON, so a device can tell a copy taken before the
rule from one taken after.

THE SERVER'S WORD IS ALWAYS EXPLICIT, AND ITS TERM ONLY EVER GOES UP (review of #5884, items 2 and 3a). A device reads
a missing `series_start` as NO WORD (a dry server, an older build, the store-less yfinance answer), never as "off":
  * "1" (ON): a table symbol's intraday contract states `{own, from}`; every OTHER intraday contract states
    `series_start: null` (the symbol is not, or no longer, in the table: a device clears what it held for it). The
    term of a table symbol is 2 x version x EPOCH_STEP.
  * "0" (ROLLED BACK): every intraday contract states `series_start: null`, and a table symbol's term is
    (2 x version + 1) x EPOCH_STEP: HIGHER than ON's, so an open page that took an armed answer takes the rolled-back
    answer as a NEWER history (a lower term would be refused as an older one for the page's life) and clears the
    statement. ⛔ ROLL BACK WITH "0", NEVER BY UNSETTING / "dry" (dry is the never-armed state: its term is 0, below
    ON's, so open pages would refuse its answers as older history). Re-arming after a rollback ("0" -> "1") needs a
    NEW table version (version + 1: 2(v+1) > 2v + 1), or the armed answers are older than the rolled-back ones.
  * "dry" / unset (never armed): no field, term 0, the answer exactly as before the rule.
The table's version stays at or under MAX_VERSION, 49 (2 x 49 + 1 = 99 units of EPOCH_STEP stay under serve_epoch's
STEP; a rail reads the REAL table). IN CODE, NOT ONLY IN A RUNBOOK (review of #5884, M2): a rolled-back version is
recorded in the table (`rolled_back`, `tools/history_lake/series_start.py rolled-back`), and "1" at a listed version
is served as "0" with a log line, so re-arming without a new version cannot serve answers older than the rollback's.
EVERY WORD CARRIES THE SERVER'S TERM (`series_start_term`: `term()`, 2 x version ON, + 1 rolled back): a device keeps
the highest term it has seen and ignores a word from a lower one (a cached answer: a dated window is cached an hour).
THE CLIENT HALF (app/src/data/barStore/seriesStart.js, reducer `reduce`): a device that meets `series_start` drops
every row it holds keyed before `own`, takes no row before it again (before `from` from nobody; between the two from
the history lake alone), saves the cut, and reads a dated window's settled `no_intraday_history` (which states
`series_start` too, `bars_fetch._no_intraday_response`) as "before the series starts". ⛔ ARM ONLY ONCE THAT BUILD IS
THE ONE MEMBERS RUN: an older build keeps an earlier holder's rows through the `history_rev` rise (its reducer: an end
never deletes held rows older than its window).

A SERIES THAT REACHES ITS START IS WHOLE (`bars_fetch._whole_from_listing`): fewer rows than asked is all there is
once the provider has answered a stretch from the listing day on, so no deep fetch re-pulls the earlier holder's rows.

ONE SWITCH, BARS_SERIES_START, read on every call: "dry" (the default: nothing changes; the reads that WOULD lose
rows are counted per symbol and logged on `[series-start] (dry)` every LOG_EVERY_S) | "1" (the rule) | "0" (ROLLED
BACK: the rows are read as stored, nothing counted, and the contract says the rule is off: see above). Never raises.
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
#: The history term's unit (`history_epoch`: 2 x version x EPOCH_STEP while ON, one more while rolled back). Below
#: serve_epoch's STEP (1e6), the only other intraday term, so the two never cancel: the table's version stays at or
#: under MAX_VERSION (2 x 49 + 1 = 99 units; tests/test_bars_series_start.py reads the REAL table's version).
EPOCH_STEP = 10_000
MAX_VERSION = 49
_NY = ZoneInfo("America/New_York")
_ts = itemgetter(0)

_lock = threading.Lock()
_dry: dict = {}                    # symbol -> [reads that would lose rows, rows]
_logged = {"at": 0.0}


def _switch() -> str:
    m = os.environ.get(ENV, "dry").strip().lower()
    return m if m in ("1", "0") else "dry"


def rolled_back_versions() -> frozenset:
    """The table versions the owner rolled back (the table's `rolled_back`: [version, ...]). A version is rolled back
    for good: re-arming takes a NEW version (module doc), so "1" at a listed version is served as "0"."""
    out = set()
    for v in (_doc().get("rolled_back") or []):
        try:
            out.add(int(v))
        except (TypeError, ValueError):
            continue
    return frozenset(out)


def _version() -> int:
    try:
        return max(1, int(_doc().get("version") or 1))
    except (TypeError, ValueError):
        return 1


_said_rolled = {"at": -1e18}


def mode() -> str:
    """The rule's EFFECTIVE mode: the switch, except that "1" at a table version listed in `rolled_back` is "0" (review
    of #5884, M2: the rollback rules in code, never only in a runbook). Said once per LOG_EVERY_S when it applies."""
    m = _switch()
    if m == "1" and _version() in rolled_back_versions():
        now = time.monotonic()
        if now - _said_rolled["at"] >= LOG_EVERY_S:
            _said_rolled["at"] = now
            log.warning("[series-start] %s=1 at table version %s, which the table lists as rolled back: served as 0 "
                        "(rolled back). Re-arm with a NEW table version (tools/history_lake/series_start.py).",
                        ENV, _version())
        return "0"
    return m


@functools.lru_cache(maxsize=1)
def _doc() -> dict:
    try:
        doc = json.loads(TABLE.read_text(encoding="utf-8"))
        return doc if isinstance(doc, dict) else {}
    except (OSError, ValueError):
        return {}


def _by_symbol(days: dict) -> dict:
    out = {}
    for day, syms in (days or {}).items():
        try:
            y, m, d = (int(x) for x in str(day).split("-"))
            key = int(_dt.datetime(y, m, d, tzinfo=_NY).timestamp())
        except (TypeError, ValueError):
            continue
        for s in str(syms or "").split():
            out[s.upper()] = (str(day), key)
            out[s.upper().replace(".", "-")] = (str(day), key)
    return out


@functools.lru_cache(maxsize=1)
def _table() -> dict:
    """{symbol: (day, epoch seconds of 00:00 New York time on it)}, the app's spelling beside the vendor's
    (BRK-B and BRK.B)."""
    return _by_symbol(_doc().get("start"))


@functools.lru_cache(maxsize=1)
def _stitched() -> dict:
    """{symbol: (day, key)} of the table symbols the lake stitches a predecessor into: the day that series begins."""
    return _by_symbol(_doc().get("stitched"))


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


def stated_first(ticker: str, tf: str, first_served):
    """The key the server STATES as the series' first (`held_from`, `series_from`), given the first row the door
    serves. A symbol the lake stitches a predecessor into states the day the stitched series begins (never later
    than the row itself); every other symbol, and every symbol while the rule is not ON, states the row's key."""
    if first_served is None or cut_key(ticker, tf) is None:
        return first_served
    hit = _stitched().get(str(ticker or "").upper())
    return min(int(first_served), hit[1]) if hit else first_served


def term() -> Optional[int]:
    """THE SERVER'S TERM for what it says about series starts (review of #5884, M1): 2 x version while ON, one more
    while rolled back, None while dry (it says nothing). Global, not per symbol: it moves only when the mode or the
    table's version does, and only up (module doc). Every word the contract carries (`series_start` or its negative)
    is sent beside it (`series_start_term`), so a device ignores a word from an earlier term: a cached answer (a dated
    window is cached an hour, the settled empty answer five minutes) never writes an old statement back."""
    m = mode()
    if m == "1":
        return 2 * _version()
    if m == "0":
        return 2 * _version() + 1
    return None


def history_epoch(ticker: str, tf: str) -> int:
    """What to add to `ticker`'s served history_rev at `tf`, for an intraday series of a table symbol: ON ("1")
    2 x version x EPOCH_STEP, ROLLED BACK ("0") one EPOCH_STEP more (the term only ever goes up: module doc), else 0
    (dry, never armed; a symbol outside the table; D / W / M)."""
    if str(tf) not in INTRADAY_TFS or start_of(ticker) is None:
        return 0
    t = term()
    return 0 if t is None else t * EPOCH_STEP


def contract_fields(ticker: str, tf: str) -> dict:
    """What an intraday contract says about where `ticker`'s series starts (module doc): ON, a table symbol
    {"series_start": {"own": the door's key, "from": the stated key}}; ON outside the table, or ROLLED BACK ("0"),
    the explicit negative {"series_start": None}; each beside the server's `series_start_term` (`term()`); dry (never
    armed) and D / W / M: {} (the contract unchanged)."""
    if str(tf) not in INTRADAY_TFS:
        return {}
    t = term()
    if t is None:
        return {}
    key = cut_key(ticker, tf)
    if key is None:
        return {"series_start": None, "series_start_term": t}
    return {"series_start": {"own": int(key), "from": int(stated_first(ticker, tf, key))}, "series_start_term": t}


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
        _said_rolled["at"] = -1e18
    for f in (_table, _stitched, _doc):
        clear = getattr(f, "cache_clear", None)      # (a test may have swapped one for a plain function)
        if clear is not None:
            clear()
