"""Complete 5m / 15m / 30m / 60m sessions for the first-frame seed: a post-close pass, and the proof
the builder packs by.

WHY (measured 2026-11-21 on build 20261121T0137Z, as of Friday 2026-11-20). The seed reads the WORKER's
bars.db. There the prewarm fetches a symbol's 15m / 30m / 60m ONCE per session: `bars_prewarm._warm_one`
skips every intraday series whose newest bar already bears the session's date (`_boot_can_skip`, added
2026-09-23 for the boot pass, but `_warm_one` is the steady refresh loop's job too), and outside 04:00 to
20:00 ET the loop does not scan at all. So a series holds whatever the first fetch of the morning returned,
its last row a bucket caught WHILE FORMING, and nothing asks again. Symbol A's 30m: last provider check and
last write 10:16:56 ET, last row the 10:00 bucket (L 173.76, C 174.29, V 43,567 against L 172.23, C 172.34,
V 84,444 from its own minutes). 6 of 3,541 symbols' 30m reached the session's last bucket. The long tail's
5m has the same rule in its own writer (`bars_universe_crawler._default_is_stale`: stale only when the
newest bar predates the session), so it holds the crawler's one visit of the day (symbol A: 11:19:32 ET,
last row the 11:15 bucket).

THE PASS (`complete_session`). Runs inside the nightly seed build (`ffseed.nightly`), and only in the QUIET
GAP of its session (`cannot_run`): after the as-of session's EXTENDED hours have ended and before the next
trading day's extended session opens (04:00 ET). Before the gap a "whole session" is not whole; after it
the store is being written by the day's own fetches (which void the proofs anyway) and ~7,300 requests and
~14,400 series writes would land on a live session. A pass still running when the gap closes stops there
(`not_reached`). For every seed-universe symbol:

  * 5m and 15m are PROVIDER series: the as-of session (and the days back to the stored tail, when the store
    stops before it) is fetched at that timespan with the same provider read the serve path's range repairs
    use (`bars_fetch._fetch_intraday_range`, split-adjusted) and written the same way (`put_bars` inside
    `provider_check`). 2 requests a symbol.
  * 30m and 60m are DERIVED series: the serve path's rule is that a stored 30m / 60m bucket is always the
    resample of the STORED 15m rows in it (`bars_fetch._derive_from_stored_base`, the one derivation path).
    The pass re-derives them from the 15m it has just completed, over exactly the days it refetched: the
    15m request starts at the oldest of the three tails (15m, 30m, 60m), so no day is resampled from 15m
    rows the pass did not just read whole. No provider call.

⛔ NOT DERIVED FROM 1m. Rolling a symbol's provider 1m up to 5m does not give the provider's 5m: measured
on symbol A (2026-11-20, complete buckets only), all 21 comparable 5m buckets had equal prices and 19 had
a volume 1 to 2 shares above the sum of their minutes (15m: 3 to 5 shares). The provider's volumes are
fractional and the store keeps each bar's integer part, so a sum of truncated minutes is not the truncated
sum. `/api/bars` answers 5m and 15m with the provider's aggregates at that timespan, so the seed must hold
those.

THE PROOF (`known_complete`). A (symbol, timeframe) is COMPLETE for the as-of session when THIS pass, in
that session's quiet gap, asked the provider for the whole session (or derived it from a 15m that is
complete), the answer was WHOLE, its rows reached the store, and the series has not been written since.

WHOLE (`later_trade`) is a rule about the answer, not about what the store held: the answer has bars OF the
as-of day (an empty answer, or one with other days only, proves nothing), and NO OTHER RECORD of that
symbol's as-of day shows a trade in a later bucket. The records: the newest as-of-day bar the store holds
at 1m (the 1m pass's own, separate provider read), at 5m, 15m, 30m and 60m (read before this pass writes;
a stored 30m / 60m bar's START is mapped onto the answer's grid, which never asks for more than it holds),
and the newest as-of-day bar of the other timeframe's answer in this same pass (a separate request). A
trade in any of them is a trade the provider's bar at this timeframe must hold, so an answer that ends
before its bucket was cut short. Whichever record is missing is simply not consulted; the two answers
always check each other. The ledger (<DATA_DIR>/ffseed_intraday_complete.json) records, per timeframe and
symbol, `[the store's revision of the series right after the pass's write, the first day written, the
check instant of the rows written]`; a later write (or a store replaced wholesale) changes the revision
and the entry no longer proves anything, so the next pass asks again. A re-derived 30m / 60m write carries
its 15m's check instant (this run's, or the one the 15m's entry recorded; the 15m's own seal when a later
provider check sealed it), never the wall clock, so a newer check's seal still wins over it. A symbol with no print in the session's last bucket is complete all
the same: every record agrees its trading ended earlier.
`ffseed.build_tf` packs an intraday symbol only on this proof; everything else is left out of that
timeframe and counted (`incomplete`).

A QUIET SESSION (2026-12-05). A symbol that did not trade on the as-of day has no bar of that day, at any
timeframe, and until now that read as "an empty answer": never proved, so the symbol was in no pack (measured on
the 2026-12-04 pass: 1,598 symbols at 5m, 1,659 at 15m, of 13,413) and a visit to it waited on the network. Its
series is complete all the same when the provider SAYS the day was quiet, which an answer does only when
  * the request started on an EARLIER day, the day of the stored tail, and the answer holds that day's bars
    (so it is this symbol's answer and the provider knows the range: an answer with no bar at all proves nothing,
    as before, and neither does a request for the as-of day alone);
  * the answer holds no bar of the as-of day;
  * every provider timeframe was answered in this pass or was already proven (a failed read is not a record; nor is
    an empty list, unless it is the provider's clean and complete "nothing", `CleanEmpty`: see `answered`); and
  * NO RECORD shows a trade on the as-of day: not the stored 1m (the 1m pass's own read), not the stored 5m / 15m /
    30m / 60m, not the other timeframe's answer.
Such a series is written and proven like any other (`quiet` counts them); the pack then holds a symbol whose
last bar is an earlier session's, complete through the as-of session. `quiet_day` answers which symbols those are.

A THIN DAY (2026-12-07, `thin_day`). Measured on the 2026-12-04 pass: 1,357 symbols' 5m and 1,342 symbols' 15m
were `empty` (no bar of the as-of day, the day not proven quiet), so they were in no pack and every visit waited on
the network. A sample of 60 of them through `/api/bars`: 38 had a DAILY bar of the day with 6 to 236 shares (none
above 236) and either no intraday bar of the day at all or bars of zero volume at one timeframe and none at the
other; 18 had a daily bar of zero volume. Those are days of odd-lot and sub-share prints: the provider's daily
counts them and its intraday aggregates need not hold a bar for them, and the serve path answers the same rows. So
an answer with no bar of the as-of day also proves the series complete when
  * the answer meets the quiet rule's own first three conditions (asked from the stored tail's earlier day and
    holding that day's bars; every provider timeframe answered or already proven);
  * the stored DAILY bar of the as-of day (or a newer stored day's absence of one) shows under
    `FFSEED_THIN_DAY_SHARES` shares (default 1,000; 0 turns the rule off); and
  * no intraday record of the as-of day carries a share of volume: not a stored 1m / 5m / 15m / 30m / 60m bar, not
    a bar of either answer.
A symbol whose daily shows real volume and whose intraday shows none stays out, as before (that is a fault to
repair, not a thin day). Counted `thin` (and `quiet`: the write and the proof are the quiet session's).
`ffseed.build_tf` packs such a timeframe though its last bar is an earlier day's (`thin_day`).

DEPTH (2026-12-05, `_DEPTH_DAYS`). A provider series this store holds too few rows of to fill a pack is asked for
ONCE from further back (5m: 120 days, 15m: 230; the derived series are re-derived over the whole range), whether or
not the session was already proven; the day asked is recorded in <DATA_DIR>/ffseed_intraday_depth.json so a symbol
that simply trades little is not asked again. The day is recorded for a series only once the answer's rows are IN
THE STORE (2026-12-10): recorded at the ask, an answer the pass then threw away (a short answer, another price basis,
no proof of the as-of day) read as held, and the pack called a copy of one bar the symbol's whole series. With nothing stored, such an answer that holds earlier sessions and no
bar of the as-of day proves a quiet session as a stored tail's does. Off: `FFSEED_INTRADAY_DEPTH_DAYS_<tf>=0`.

SPANS (2026-12-23, `spans_enabled`, dark by default: FFSEED_INTRADAY_SPANS=1). Every answer the pass writes of a series
short of a pack's depth, read to its end, notes the provider's span it covered (`bars_fetch.note_provider_span`, the
server's own proof), read back from the store first, never before the series' current company; a short series whose
stored rows are not yet inside one standing span is asked once from its first stored day. A pack's copy is then no
longer cut at a no-trade stretch of over 7 days that the store holds the series whole across. See SPANS below.

THE LONG ASK (2026-12-29, `long_mode`, dark by default: FFSEED_INTRADAY_LONG=1). A series given its 400 days of 15m that
still holds fewer regular rows than a chart's first view is asked for once from further back, in place of that night's
own 15m request: far enough to fill a pack, or from as far as the server itself reads, which is what lets a pack name
the copy whole at 15m / 30m / 60m. See THE LONG ASK below.

ABSENT (2026-12-06, `_ABSENT_FILE`). A symbol the provider holds NO intraday bars of is in no pack, so a device
cannot tell it from one the build merely left out and waits on the network to say "no data". The pass records, per
provider timeframe, the range of days over which the provider answered such a symbol with nothing at all
(`[from, to]`), and `proved_absent` names the symbols both timeframes prove empty through the as-of session; the
manifest carries them (`ffseed.build`, field `absent`). Off: `FFSEED_ABSENT=0`.

Bounded like the 1m pass: `FFSEED_INTRADAY_WORKERS` threads (default 2), `FFSEED_INTRADAY_DEADLINE_S`
(default 5400 s; past it the pass stops, the build goes ahead, and what the pass did not reach is left
out). Off: `FFSEED_INTRADAY_BACKFILL=0` (the build then refuses every gated timeframe: fail closed).
A symbol's failure is counted, never fatal. Memory: one symbol's rows per thread at a time.
"""
from __future__ import annotations

import bisect
import json
import logging
import math
import os
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta
from typing import Callable, Dict, Iterable, List, NamedTuple, Optional, Tuple

from api.services import ffseed
from api.services import ffseed_onemin as onemin

log = logging.getLogger(__name__)

#: Seconds after the extended session's end before the pass may ask (the bar contract's own seal lag,
#: `bar_contract.SEAL_LAG_S`, is 45 s: a bucket is final once the provider was asked that long after it ended).
SETTLE_S = 60
_SAVE_EVERY = 200
#: Names kept per (timeframe, reason) of the pass's `empty_samples` (diagnostics: complete_session, WHY EMPTY).
EMPTY_SAMPLES = 8
#: (2026-12-09) Symbols kept per (timeframe, reason) of the pass's `empty_tails`, for the reasons that say the answer does
#: not hold the stored tail (`TAIL_REASONS`): each with the facts that name what wrote that tail (complete_session).
EMPTY_TAILS = 16
TAIL_REASONS = ("no-rows", "no-bar-of-the-stored-tails-day")


def _int_env(name: str, default: int) -> int:
    try:
        return int(os.environ.get(name, "") or default)
    except (TypeError, ValueError):
        return default


def enabled() -> bool:
    return os.environ.get("FFSEED_INTRADAY_BACKFILL", "1").strip() != "0"


def workers() -> int:
    return max(1, _int_env("FFSEED_INTRADAY_WORKERS", 2))


def deadline_s() -> int:
    return max(1, _int_env("FFSEED_INTRADAY_DEADLINE_S", 5400))


# --------------------------------------------------------------------------------------------
# which timeframes are fetched and which are derived: the serve path's own split, never restated
# --------------------------------------------------------------------------------------------

#: the 5m: the one provider timeframe, and the base of every derived one, under BARS_DERIVE_FROM_BASE=1 (`tf_roles`)
_BASE_5M = "5"


def tf_roles() -> Tuple[Tuple[str, ...], Tuple[str, ...], str]:
    """(provider timeframes, derived timeframes, the derived ones' base) among the seed's gated
    timeframes, as `bars_fetch` defines them (30m / 60m derive from the stored 15m).
    ⭐ ONE RULE FOR A DERIVED BAR (BARS_DERIVE_FROM_BASE=1, `bars_fetch.derive_mode`): the 15m is DERIVED too, from the
    stored 5m, never read from the vendor (a native 15m can carry a late print its own 5m never had). Then the 5m is
    the only provider timeframe and the base the pass proves the derived ones on; 15m comes first among the derived,
    so 30m / 60m are built from the 15m the same pass has just derived. Off or dry: as before."""
    from api.services import bars_fetch
    if bars_fetch.derive_mode() == "on":
        derived = tuple(tf for tf in ffseed.GATED_TFS
                        if tf in (bars_fetch._DERIVED_BASE_TF,) + tuple(bars_fetch._DERIVED_TFS))
        derived = tuple(sorted(derived, key=lambda tf: tf != bars_fetch._DERIVED_BASE_TF))
        base = tuple(tf for tf in ffseed.GATED_TFS if tf not in derived)
        return base, derived, bars_fetch._LIVE_BASE_TF
    derived = tuple(tf for tf in ffseed.GATED_TFS if tf in bars_fetch._DERIVED_TFS)
    base = tuple(tf for tf in ffseed.GATED_TFS if tf not in derived)
    return base, derived, bars_fetch._DERIVED_BASE_TF


def settled_at(asof: date) -> int:
    """The first instant the pass may ask for `asof`: its extended session's end plus `SETTLE_S`."""
    from api.services import bars_fetch
    _open_ts, close_ts = bars_fetch._session_window(asof, "eth")
    return int(close_ts) + SETTLE_S


def gap_end(asof: date) -> int:
    """The instant the quiet gap of `asof` closes: the next trading day's extended session opens."""
    from api.services import bars_fetch
    open_ts, _close_ts = bars_fetch._session_window(ffseed.next_session(asof), "eth")
    return int(open_ts)


def cannot_run(asof: date, now_ts: float) -> Optional[str]:
    """Why the pass for `asof` must not run at `now_ts`, or None: it runs only in the quiet gap between
    the end of `asof`'s extended session (+ `SETTLE_S`) and the next trading day's extended open."""
    if now_ts < settled_at(asof):
        return "session not settled"
    if now_ts >= gap_end(asof):
        return f"a later session has begun ({ffseed.next_session(asof).isoformat()})"
    return None


def _et_day(ts: int) -> date:
    return datetime.fromtimestamp(int(ts), ffseed.ET).date()


def day_bounds(d: date) -> Tuple[int, int]:
    """[start, end) of the ET calendar day `d`, unix seconds."""
    n = d + timedelta(days=1)
    return (int(datetime(d.year, d.month, d.day, tzinfo=ffseed.ET).timestamp()),
            int(datetime(n.year, n.month, n.day, tzinfo=ffseed.ET).timestamp()))


def last_bar_of_day(rows: list, d: date) -> Optional[int]:
    """Start of the newest bar of `rows` that lies in the ET day `d`, or None."""
    lo, hi = day_bounds(d)
    ts = [int(b["t"]) for b in rows or () if lo <= int(b["t"]) < hi]
    return max(ts) if ts else None


def later_trade(tf: str, last_bar: int, records: Iterable[Tuple[str, int]]) -> Optional[Tuple[str, int]]:
    """The first record (label, instant of a traded bar) whose bucket on `tf`'s grid lies AFTER `last_bar`,
    or None. A traded bar at any timeframe is a trade, and the provider's `tf` bar for that bucket must
    exist: an answer whose newest bar is before it does not cover the session's last traded bucket."""
    from api.services import bars_fetch
    for label, t in records:
        if int(last_bar) < int(bars_fetch._derived_bucket_start(tf, int(t))):
            return label, int(t)
    return None


def first_day(asof: date, last_ts: Optional[int], reach_days: int) -> Optional[date]:
    """The first ET day to write so the series stays contiguous: `asof` when the store already holds
    part of it (or nothing at all), else the day of the stored tail. None when that tail is more than
    `reach_days` back: the series is left alone (its own repair owns the gap) and the symbol left out."""
    if last_ts is None:
        return asof
    d = _et_day(last_ts)
    if d >= asof:
        return asof
    return d if (asof - d).days <= int(reach_days) else None


# --------------------------------------------------------------------------------------------
# the ledger: what this pass proved complete for ONE as-of session
# --------------------------------------------------------------------------------------------

# the ledger's reader lives in ffseed_intraday_proof (2026-12-20): bars_prewarm reads it at boot, and this module's
# thread pools must stay out of bars-api's import graph (tests/test_bars_spawns_leave_serving_cpu.py)
from api.services.ffseed_intraday_proof import (  # noqa: E402,F401 - re-exported: the one reader
    _LEDGER_FILE, _empty, _holds, _ledger_path, _store_rev, known_complete, load_ledger)


def save_ledger(led: dict) -> None:
    try:
        tmp = _ledger_path() + ".tmp"
        with open(tmp, "w", encoding="ascii") as f:
            json.dump(led, f, sort_keys=True, separators=(",", ":"))
        os.replace(tmp, _ledger_path())
    except Exception:  # noqa: BLE001
        log.warning("[ffseed-intraday] could not write the ledger")




# --------------------------------------------------------------------------------------------
# the provider read, the derivation and the write (the serve path's own)
# --------------------------------------------------------------------------------------------

def _stored_last_ts(sym: str, tf: str) -> Optional[int]:
    from api.services import bars_sqlite
    return bars_sqlite.get_last_ts(sym, tf)


class CleanEmpty(list):
    """An EMPTY provider answer that was clean and complete: one page, status OK, a result count of zero, no further
    page (`bars_fetch._fetch_intraday_range`, `facts`). Any other empty list (a 200 body carrying an error or delayed
    status, a body with no count) is a plain `[]`: it is no rows, and it is NOT a statement that the provider holds
    nothing. Only this one is ever recorded in the absent ledger (2026-12-06)."""


class CompleteAnswer(list):
    """(2026-12-23) A provider answer WITH rows that was read to its end: every page said status OK and the last one named
    no further page (`bars_fetch._fetch_intraday_range`, `facts["complete"]`). Only such an answer says the provider has
    nothing else in the range asked, and only it ever proves a span (SPANS). A plain list (a test's, a page cap reached,
    a page with another status) is rows and nothing more."""


def _fetch(sym: str, tf: str, frm: date, to: date) -> list:
    """The provider's split-adjusted aggregates AT `tf` for [frm, to] (whole ET days); raises on failure.
    Only ever called with a provider timeframe: `_fetch_intraday_range` resamples 30 / 60 in memory, which
    is not the stored-base derivation the serve path keeps. An empty answer the provider gave cleanly and
    completely comes back as `CleanEmpty`."""
    from api.services import bars_fetch
    if tf in bars_fetch._DERIVED_TFS:
        raise ValueError(f"tf {tf} is derived, never fetched")
    facts: dict = {}
    rows = bars_fetch._fetch_intraday_range(sym, tf, frm.isoformat(), to.isoformat(), raise_errors=True, facts=facts)
    if not rows:
        return CleanEmpty() if facts.get("clean_empty") is True else rows
    return CompleteAnswer(rows) if facts.get("complete") is True else rows


def _tail_source(sym: str, tf: str, ts: int) -> Optional[str]:
    """The source `bar_provenance` recorded for the stored bar (sym, tf, ts) (`bars_disk_cache.put` records each clean
    bar it caches), or None: no record, no provenance store, or any error. READ-ONLY (`mode=ro`: never creates the
    file, never writes); diagnostics only (`empty_tails`)."""
    import sqlite3
    try:
        from api.services import bar_provenance
        path = bar_provenance._DB_PATH
        if not os.path.exists(path):
            return None
        c = sqlite3.connect(f"file:{path}?mode=ro", uri=True, timeout=2.0)
        try:
            row = c.execute("SELECT source FROM bar_provenance WHERE ticker=? AND tf=? AND bar_time=?",
                            (sym.upper(), str(tf), int(ts))).fetchone()
        finally:
            c.close()
        return str(row[0]) if row else None
    except Exception:  # noqa: BLE001 - diagnostics never fail a symbol
        return None


def _derive(sym: str, tf: str, from_ts: int) -> list:
    """The derived `tf` buckets from `from_ts` on, built from the STORED base (the serve path's one
    derivation: `bars_fetch._derive_from_stored_base`). With BARS_DERIVE_FROM_BASE=1 a 15m is built from the stored
    5m (`bars_fetch.derive_base_of`)."""
    from api.services import bars_fetch
    b0 = bars_fetch._derived_bucket_start(tf, int(from_ts))
    if bars_fetch.derive_mode() == "on":
        return bars_fetch._derive_from_stored_base(sym, tf, b0, bars_fetch.derive_base_of(tf))
    return bars_fetch._derive_from_stored_base(sym, tf, b0)


def _store(sym: str, tf: str, rows: list, checked_at: float) -> int:
    """The range-repair write: rows a newer provider check sealed are never overwritten."""
    from api.services import bars_fetch, bars_sqlite
    with bars_fetch._provider_write(checked_at):
        return bars_sqlite.put_bars(sym, tf, rows)


def _seal_checked(sym: str, tf: str) -> Optional[float]:
    """The check instant of the provider answer that sealed the stored series (`sealed_checked_at`, as the
    store states it: void past a floor), or None. A seal is not a write: it does not change the revision."""
    from api.services import bars_sqlite
    ck = bars_sqlite.series_meta(sym, tf).get("sealed_checked_at")
    return float(ck) if ck is not None else None


#: A stored bar and the provider's bar for the same bucket open at the same price unless the price BASIS moved between
#: the two reads (a split or reverse split the provider has since applied): the open is the bucket's first trade, the
#: same in a bar caught while forming and in the finished one. Past this relative difference the answer is on another
#: basis than the rows already stored before it, and joining the two would put a price cliff inside a "complete" series.
SEAM_OPEN_TOL = 0.005


#: How many of the newest stored bars are compared with the answer. A basis change moves every one of them by the same
#: ratio; a single bucket the provider later corrected moves one. So ONE agreeing bucket is enough to join.
SEAM_BARS = 3


def _stored_bar(sym: str, tf: str, ts: int) -> Optional[list]:
    """The newest `SEAM_BARS` stored bars of (sym, tf) up to the one starting at `ts`, as [{t, o}], or None."""
    from api.services import bars_sqlite
    rows = bars_sqlite.get_bars_before(sym, tf, SEAM_BARS, int(ts))
    return [{"t": int(r[0]), "o": float(r[1])} for r in rows] if rows else None


def same_basis(stored: Optional[list], rows: list) -> Optional[bool]:
    """Does the answer `rows` open ANY of the stored tail buckets at its stored open (within `SEAM_OPEN_TOL`)? False
    when it holds some of those buckets and opens every one elsewhere (another price basis); None when it holds none
    of them (nothing to compare: not proof either way)."""
    if not stored:
        return None
    by_t = {int(b["t"]): float(b["o"]) for b in rows or ()}
    seen = False
    for sb in stored:
        o = by_t.get(int(sb["t"]))
        a = float(sb["o"])
        if o is None or a <= 0 or o <= 0:
            continue
        seen = True
        if abs(o - a) <= SEAM_OPEN_TOL * max(a, o):
            return True
    return False if seen else None


def basis_ratio(stored: Optional[list], rows: list) -> Optional[float]:
    """The answer's open over the stored open of the NEWEST stored tail bucket the answer holds (a 1-for-10 reverse split
    reads 10.0, a 2-for-1 split 0.5), or None when it holds none of them. Diagnostics only (`basis_samples`)."""
    by_t = {int(b["t"]): float(b["o"]) for b in rows or ()}
    for sb in sorted(stored or (), key=lambda b: int(b["t"]), reverse=True):
        o, a = by_t.get(int(sb["t"])), float(sb["o"])
        if o is not None and o > 0 and a > 0:
            return round(o / a, 4)
    return None


def _daily_ymd(sym: str) -> Optional[int]:
    """YYYYMMDD of the newest stored DAILY bar of `sym` (the store keeps D keyed by day), or None."""
    from api.services import bars_sqlite
    lt = bars_sqlite.get_last_ts(sym, "D")
    return int(lt) if lt is not None else None


def thin_day_shares() -> int:
    """The DAILY volume under which a day with no volume-bearing intraday bar is a THIN DAY (module doc). 0: off."""
    return max(0, _int_env("FFSEED_THIN_DAY_SHARES", 1000))


def _daily_shares(sym: str, d: date) -> Optional[float]:
    """Volume of the stored DAILY bar of the ET day `d`; 0.0 when the newest stored daily is an EARLIER day (the
    store holds no bar of `d`); None when the store holds no daily of the symbol at all."""
    from api.services import bars_sqlite
    ymd = int(d.strftime("%Y%m%d"))
    rows = bars_sqlite.get_bars_before(sym, "D", 1, ymd)
    if not rows:
        return None
    return float(rows[-1][5] or 0.0) if int(rows[-1][0]) == ymd else 0.0


#: The most rows one ET day holds at any stored intraday timeframe (1m, 04:00 to 20:00) and some room.
_DAY_ROWS = 1000


def _stored_day_volume(sym: str, tf: str, d: date) -> float:
    """Summed volume of the STORED (sym, tf) bars that lie in the ET day `d`. One bounded read."""
    from api.services import bars_sqlite
    lo, hi = day_bounds(d)
    return float(sum(float(r[5] or 0.0) for r in bars_sqlite.get_bars_before(sym, tf, _DAY_ROWS, hi - 1)
                     if int(r[0]) >= lo))


def day_volume_of(rows: list, d: date) -> float:
    """Summed volume of the bars of `rows` that lie in the ET day `d`."""
    lo, hi = day_bounds(d)
    return float(sum(float(b.get("v") or 0.0) for b in rows or () if lo <= int(b["t"]) < hi))


def thin_day(asof: date, *, day_shares: Callable[[str, date], Optional[float]] = None,
             limit: Optional[int] = None) -> Callable[[str], bool]:
    """`symbol -> did the stored DAILY show under the thin-day limit on `asof`` (module doc, A THIN DAY). False when
    the rule is off, when the store holds no daily of the symbol, and when it cannot be read."""
    day_shares = day_shares or _daily_shares
    cap = thin_day_shares() if limit is None else int(limit)

    def thin(sym: str) -> bool:
        if cap <= 0:
            return False
        try:
            v = day_shares(str(sym).upper(), asof)
            return v is not None and float(v) < cap
        except Exception:  # noqa: BLE001 - unknown is not thin
            return False

    return thin


def reach_days() -> int:
    """How far back (calendar days) a stored tail may be for the pass to join it. The serve path's tail
    repair fetches from the stored tail's day however old; this bounds one symbol's request.

    400 since 2026-12-05 (was 30). Measured on the worker's store for the 2026-12-04 build (13,413 symbols):
    2,611 symbols' 5m were left out as `behind` every night, their stored tail 31 to 90 days back (2,549) or
    91 to 365 (41), because the long tail's 5m is written once by the crawler and nothing joins it again
    (15m: 203). A year and a month reaches every one of them; a tail the pass has joined is the session's
    from then on, so the long request is made once per symbol."""
    return max(1, _int_env("FFSEED_INTRADAY_REACH_DAYS", 400))


#: DEPTH (2026-12-05). The pack holds a symbol's newest `ffseed.depth_for(tf)` regular-session rows, read from this
#: store, and a chart's first paint needs ~600 of them. Measured on build 20261205T1816Z: of ~8,100 long-tail symbols,
#: 4,136 were packed short of that depth at 5m, 3,184 at 15m, 3,479 at 30m and 3,901 at 60m (one liquid symbol's 60m:
#: 7 rows on the device, 1,138 from `/api/bars`), because the long tail's intraday is written once by the crawler and
#: the derived series only over the days this pass refetched. A visit to one of them painted nothing from the device
#: and waited on the network. So a series this store holds fewer rows of than a pack needs is asked for ONCE from
#: `depth_days` back (the same provider read, the same write, the derived series re-derived over that whole range), and
#: the day that was asked is recorded: a symbol that simply trades little is not asked again every night.
#: HOW FAR BACK (2026-12-06). It was 120 days at 5m and 230 at 15m, which fills a pack's depth for a symbol that prints
#: most buckets. A thin one (a warrant, a unit, a small ETF) does not: measured on build 20261206T0545Z, 3,030 of the
#: 8,289 long-tail 5m symbols were still packed short (one: 376 regular-session rows on the device, where the chart
#: needs ~600 and `/api/bars` reaches a year back for it), and a symbol whose last trade was older than the window
#: proved nothing and got no pack at all (1,463 at 5m). Typed on a device, each waited 100-380 ms on the network.
#: Now 5m reaches what the serve path itself reaches (`bars_fetch` max_lookback 5: 365 days) and 15m the fill pass's
#: own reach (`reach_days`, 400). A larger window is asked again once per symbol (`wants_depth`), the range read is
#: paginated, and only a series held short of a pack's depth is asked at all.
#: ⛔⛔ THE RECORD SAYS WHAT IS HELD (2026-12-10, the ticker sweep: QSE drew 2 bars, then 18, then 38). `whole_series`
#: proves a pack's `rth_whole` name from it, and it was written when the provider was ASKED: an answer the pass then
#: discarded (refused short, on another basis, no proof of the as-of day, a failed write) left "asked 400 days back"
#: beside a store of one bar, for good. In build 20261209T0211Z, 123 of 1,036 symbols named whole at 15m (128 of 1,407
#: at 60m) lacked bars their own 5m pack holds. So a day is recorded per series (a derived one its own) once its rows
#: are stored, and version 1 of the file, which cannot tell the two apart, is not read: each short symbol is asked
#: once more on the next pass, before that night's build.
_DEPTH_FILE = "ffseed_intraday_depth.json"
_DEPTH_V = 2
_DEPTH_DAYS = {"5": 365, "15": 400}


def depth_days(tf: str) -> int:
    """How far back (calendar days) a provider timeframe's short series is asked for; 0: never (the derived timeframes
    have no request of their own). `FFSEED_INTRADAY_DEPTH_DAYS_<tf>`, 0 turns it off."""
    return max(0, _int_env(f"FFSEED_INTRADAY_DEPTH_DAYS_{tf}", _DEPTH_DAYS.get(str(tf), 0)))


def depth_rows(tf: str) -> int:
    """The stored rows under which a series is SHORT of a pack's depth. The store keeps the extended session too (up to
    ~2.5 rows a regular-session one), so 2.5 times the pack's depth: a count that never calls a deep series short."""
    return max(0, _int_env(f"FFSEED_INTRADAY_DEPTH_ROWS_{tf}", ffseed.depth_for(str(tf)) * 5 // 2))


def _stored_count(sym: str, tf: str) -> int:
    from api.services import bars_sqlite
    return int(bars_sqlite.get_count(sym, tf) or 0)


def _depth_path() -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), _DEPTH_FILE)


def load_depth() -> dict:
    """`{tf: {symbol: the ET day a depth request for it started whose rows this store took}}`, one entry per series
    (the derived timeframes their own); missing, unreadable or an older version: nothing asked."""
    out: Dict[str, Dict[str, str]] = {}
    try:
        with open(_depth_path(), encoding="ascii") as f:
            led = json.load(f)
        if isinstance(led, dict) and led.get("v") == _DEPTH_V and isinstance(led.get("tfs"), dict):
            for tf, e in led["tfs"].items():
                if isinstance(e, dict):
                    out[str(tf)] = {str(k): str(v) for k, v in e.items() if isinstance(v, str)}
    except Exception:  # noqa: BLE001
        pass
    return out


def save_depth(asked: dict) -> None:
    try:
        tmp = _depth_path() + ".tmp"
        with open(tmp, "w", encoding="ascii") as f:
            json.dump({"v": _DEPTH_V, "tfs": asked}, f, sort_keys=True, separators=(",", ":"))
        os.replace(tmp, _depth_path())
    except Exception:  # noqa: BLE001
        log.warning("[ffseed-intraday] could not write the depth record")


def serve_reach_days(tf: str) -> int:
    """The furthest back (calendar days) the serve path reads a timeframe from the provider (`bars_fetch` max_lookback).
    Read from its source, so the two cannot drift (`tests/test_ffseed_intraday.py` holds this to the number there)."""
    import inspect
    import re
    from api.services import bars_fetch
    m = re.search(r"max_lookback\s*=\s*\{([^}]*)\}", inspect.getsource(bars_fetch))
    table = {int(k): int(v) for k, v in re.findall(r"(\d+)\s*:\s*(\d+)", m.group(1))} if m else {}
    return table[int(tf)]


#: A listing this many days or more after the day a depth request started lies INSIDE the request: nothing older exists
#: (the serve path's own rule for a young listing, `bars_fetch` `starts_inside`).
LISTED_INSIDE_DAYS = 7


def whole_series(asof: date, *, asked: Optional[dict] = None,
                 first_daily: Optional[Callable[[str], Optional[int]]] = None,
                 daily_count: Optional[Callable[[str], int]] = None,
                 reach: Optional[Callable[[str], int]] = None) -> Callable[[str, str], bool]:
    """`(symbol, tf) -> bool`: has this store been given EVERY regular-session bar of the series that the server can
    serve as of `asof`? What lets a pack name a short copy complete (`ffseed.build_tf`, trailer `rth_whole`), so a
    device paints a thin or young ticker at once instead of waiting on the server for rows that do not exist.

    Proved only from the depth record (`load_depth`: the day a provider request began whose rows this store took for
    this very series), one of two ways:
      REACH    the request began on or before the day the serve path itself reads back to (`serve_reach_days`);
      LISTING  the symbol's first DAILY bar is `LISTED_INSIDE_DAYS` or more after the day the request began, and the
               daily series is short enough to be the store's whole one (under the daily pack's depth): it listed
               inside the request, so there is nothing older.
    Anything unknown or unreadable: False (the copy is then an ordinary short one, as before)."""
    led = asked if asked is not None else load_depth()
    reach = reach or serve_reach_days

    def _first_daily(sym: str) -> Optional[int]:
        from api.services import bars_sqlite
        ft = bars_sqlite.get_first_ts(sym, "D")
        return int(ft) if ft is not None else None

    def _daily_count(sym: str) -> int:
        from api.services import bars_sqlite
        return int(bars_sqlite.get_count(sym, "D") or 0)

    first_daily = first_daily or _first_daily
    daily_count = daily_count or _daily_count

    def proved(sym: str, tf: str) -> bool:
        try:
            was = (led.get(str(tf)) or {}).get(sym)
            if not was:
                return False
            began = date.fromisoformat(was)
            if began <= asof - timedelta(days=int(reach(str(tf)))):
                return True
            ymd = first_daily(sym)
            if ymd is None or not (0 < daily_count(sym) < ffseed.depth_for("D")):
                return False
            listed = date(int(ymd) // 10000, int(ymd) // 100 % 100, int(ymd) % 100)
            return listed >= began + timedelta(days=LISTED_INSIDE_DAYS)
        except Exception:  # noqa: BLE001 - a proof that cannot be read is no proof
            return False

    return proved


# ---- SPANS (2026-12-23): the provider's no-trade stretches, proven, so a thin series is never packed cut at one ----------
#
# WHY. A pack's intraday copy is the serve path's read of the worker's store (`ffseed.store_read` -> `bars_fetch.read_newest`),
# CUT at the newest gap of over 7 days that nothing proves empty (`_contiguous_tail`: NO SPLICE ACROSS AN UNPROVEN GAP).
# The proof is the provider's span (`bars_fetch.note_provider_span`: "asked for [lo, hi], and what it had there is
# stored"), and this pass, the worker's only intraday reader, never noted one: measured 2026-12-23 on the worker's store
# for build 20261222T0754Z, of the ext packs' short copies with no whole-series name (fewer than 600 rows: the device
# waits on the network for every one), 1,802 of 1,803 at 5m and 1,694 of 1,916 at 60m were cut at such a gap while the
# store held the series whole behind it (IDACU 60m: 1 row packed, 142 stored since 2026-05-15, its last trade before
# 2026-12-21 eighteen days earlier). A cut copy proves nothing (`store_read` counts it `CUT`), so neither `rth_whole`
# (`whole_series`, above) nor `series_from` could ever be named for it, and a typed switch to it waited 100-1,600 ms.
#
# WHAT (FFSEED_INTRADAY_SPANS=1; dark by default):
#   * THE SPAN OF AN ANSWER. Every provider answer this pass WROTE, of a series still short of a pack's depth
#     (`depth_rows`), read to its end (`CompleteAnswer`: every page OK, no next page), proves [00:00 ET of the first day
#     asked, the check instant (at most the as-of day's end)]: the provider has no bar there but the answer's, once EVERY
#     row of the answer inside it is in the store (read back, `held_keys`; one missing: nothing is noted). The derived
#     30m / 60m (15m too, BARS_DERIVE_FROM_BASE=1) re-derived over the base's refetched days carry the base's span, under
#     the same read-back. The server's own rule for a full fetch (`bars_fetch._note_fetch_span`), never a second one.
#   * NEVER ACROSS A HOLE (`traded_gap_end`, review of #6116 R1): a complete answer can still lack days the vendor never
#     aggregated intraday (a small-cap / OTC failure: the daily has bars, the intraday none). A gap of over the splice gap
#     inside the span holding a whole day the store's DAILY shows traded (volume > 0) is such a hole: the span starts at
#     the first stored row after the newest one (`span_hole`), or is not noted when it runs to the span's end.
#   * NEVER BEFORE THE SERIES' CURRENT COMPANY (`span_floor_ts`): a span starts no earlier than the first day of the
#     symbol's served daily (the daily serve path's listing cutoff) nor its current run (`bars_symbol_since`,
#     `bars_series_start`). An earlier company's rows under a reused symbol stay behind an unproven gap: the copy is cut
#     there as before and never shows them. No served daily: no span.
#   * ONCE, FROM THE SERIES' FIRST ROW (the span re-ask). A short series whose stored rows are not all inside one standing
#     span (a gap that formed before this rule) is asked from its first stored day (never before the floor) instead of its
#     tail's day: the same ONE request a night, a wider range (a thin series answers in one page). The provider
#     timeframe's depth record (`note_depth`, the `rth_whole` proof) is never moved by it; a derived series re-derived
#     over a re-ask that reaches the depth window's start records that day, as after a depth request (it is the range it
#     was re-derived over). Bounded: FFSEED_INTRADAY_SPAN_ASKS a night per provider
#     timeframe (default 3000), only in the first half of the pass's time (`SPAN_ASK_SHARE`), never across a listed split
#     (`split_in_window`, an unreadable list counting as a split). A series proven once is not asked so again: each later
#     night's answer begins on the stored tail's day, inside the standing span, and extends it.
#
# EVERY RULE HERE ADDS A PROOF; NONE MAKES A CLAIM. What a device paints is decided where it was: an uncut copy that
# covers the view needs no proof; a short one is named `rth_whole` only by `whole_series` (the depth record: REACH or
# LISTING) and `series_from` only by bars_fetch.series_from. A copy still cut, or still unproven, waits on the network
# exactly as before. The build reads the store's spans while this is armed (`ffseed_parallel.take_state`), so a restart
# between the pass and the build keeps them. Rollback: unset FFSEED_INTRADAY_SPANS: no span is noted and no re-ask is made
# from the next pass; the spans already stored are the provider's facts and stay (BARS_PROVEN_SPAN_PERSIST=0 stops every
# process reading them). Rails: tests/test_ffseed_intraday_spans.py.

#: The share of the pass's own time a span re-ask may START in: the rest is the night's other work's.
SPAN_ASK_SHARE = 0.5


def spans_enabled() -> bool:
    """SPANS (above): dark unless FFSEED_INTRADAY_SPANS=1."""
    return os.environ.get("FFSEED_INTRADAY_SPANS", "0").strip() == "1"


#: ---- THIN HOLES (2026-12-24, FFSEED_SPAN_THIN_HOLES=1; dark by default) ------------------------------------------------
#: WHY. The hole rule above (`traded_gap_end`) reads EVERY day the store's daily shows volume on as traded. Measured on the
#: worker for build 20261224T0754Z (the first night of SPANS): of the ext packs' short copies with no whole-series name, 1,168
#: of 1,175 at 5m, 1,169 of 1,460 at 15m and ~1,100 of 1,636 at 60m were still CUT, nearly all with a span that starts AT the
#: cut (span_hole: 958 of the 3,000 re-asks at 5m, 573 at 15m). Sampled (129 / 132 / 135 of them): 81-97 a timeframe hold
#: no hole but days whose daily shows UNDER the thin-day limit (`thin_day_shares`, 1,000 shares: odd lots, prints the
#: vendor's intraday aggregates do not carry; AAEQ 5m: 9-, 10-, 12-share days), and only 4-11 a heavier one. The same limit
#: already proves a session quiet (A THIN DAY, `thin_day`): a day under it with no intraday bar is the vendor's normal
#: answer, not a failure to aggregate. The server's own full fetch notes its span with no hole rule at all
#: (`bars_fetch._note_fetch_span`), so such a copy, uncut, is what the server's chart already shows.
#: WHAT. Armed, a gap whose traded days are ALL under the thin-day limit is not a hole: the span stands as asked. A gap
#: holding one day at or over the limit is a hole exactly as before. `span_thin` counts the spans this rule let stand
#: further back than the old rule would have. Nothing here names a copy whole: an uncut copy is named only by the
#: existing proofs (`whole_series`: REACH / LISTING, `bars_fetch.series_from`), and a copy holding 600 rows needs none.
#: A thin-day limit of 0 (FFSEED_THIN_DAY_SHARES=0) turns this off too. Rollback: unset it; the spans it let stand are
#: provider facts, dropped with BARS_PROVEN_SPAN_IGNORE_TFS=5,15,30,60 if ever needed.
def span_thin_holes_enabled() -> bool:
    """THIN HOLES (above): dark unless FFSEED_SPAN_THIN_HOLES=1."""
    return os.environ.get("FFSEED_SPAN_THIN_HOLES", "0").strip() == "1"


def span_asks_per_night() -> int:
    """The span re-asks a pass makes per provider timeframe (FFSEED_INTRADAY_SPAN_ASKS, default 3000; 0: none)."""
    return max(0, _int_env("FFSEED_INTRADAY_SPAN_ASKS", 3000))


def span_floor_ts(sym: str) -> Optional[int]:
    """00:00 ET of the first day a span of `sym` may begin, or None (no span): the first day of its SERVED daily (the
    newest `ffseed_onemin_depth.DAILY_READ` rows; the daily serve path's listing cutoff drops an earlier company's days),
    and never before its current run (`bars_symbol_since.since_of`), its current company's first day
    (`bars_series_start`) or the end of a silent stretch of that daily that nothing has judged since
    (`bars_series_start.unjudged_from`). Any of them unreadable: None (a span that cannot be bounded is not noted)."""
    try:
        from api.services import bars_series_start, bars_symbol_since, ffseed_onemin_depth
        bars, _n = ffseed.store_read(sym, "D", ffseed_onemin_depth.DAILY_READ)
        if not bars:
            return None
        days = [date.fromisoformat(str(b["t"])[:10]) for b in bars]
        lo = days[0]
        d = bars_symbol_since.since_of(sym)
        if d:
            lo = max(lo, date.fromisoformat(str(d)[:10]))
        hit = bars_series_start.start_of(sym)
        if hit:
            lo = max(lo, date.fromisoformat(str(hit[0])[:10]))
        lo = bars_series_start.unjudged_from(sym, [d for d in days if d >= lo]) or lo
        return day_bounds(lo)[0]
    except Exception:  # noqa: BLE001 - no bound, no span
        return None


def _held_keys(sym: str, tf: str, lo: int, hi: int) -> set:
    """The keys the store holds of (sym, tf) in [lo, hi], AS STORED (the span's read-back)."""
    from api.services import bars_sqlite
    return {int(r[0]) for r in bars_sqlite._conn().execute(
        "SELECT ts FROM ohlcv WHERE ticker=? AND tf=? AND ts>=? AND ts<=?", (str(sym).upper(), str(tf), int(lo), int(hi)))}


def _first_ts(sym: str, tf: str) -> Optional[int]:
    from api.services import bars_sqlite
    t = bars_sqlite.get_first_ts(str(sym).upper(), str(tf))
    return int(t) if t is not None else None


def _proven(sym: str, tf: str) -> list:
    from api.services import bars_fetch
    return bars_fetch.proven_spans(sym, tf)


def _note_span(sym: str, tf: str, lo: int, hi: int) -> None:
    from api.services import bars_fetch
    bars_fetch.note_provider_span(sym, tf, lo, hi)


def covered(spans: Iterable[Tuple[int, int]], lo: int, hi: int) -> bool:
    """Does one of `spans` hold all of [lo, hi]?"""
    return any(int(a) <= int(lo) and int(hi) <= int(b) for a, b in spans or ())


def _daily_traded(sym: str, a: date, b: date, min_shares: int = 0) -> list:
    """The ET days in [a, b] on which the store's DAILY of `sym` has a bar with volume (the vendor's own daily); with
    `min_shares`, only the days of at least that many shares (THIN HOLES)."""
    from api.services import bars_sqlite
    lo, hi = int(a.strftime("%Y%m%d")), int(b.strftime("%Y%m%d"))
    return [date(int(t) // 10000, int(t) // 100 % 100, int(t) % 100) for (t,) in bars_sqlite._conn().execute(
        "SELECT ts FROM ohlcv WHERE ticker=? AND tf='D' AND ts>=? AND ts<=? AND v>0 AND v>=?",
        (str(sym).upper(), lo, hi, max(0, int(min_shares))))]


def traded_gap_end(lo: int, hi: int, held: Iterable[int], traded: Iterable[date]) -> Optional[int]:
    """(R1 of the #6116 review) A complete answer with no bar over a stretch the vendor's DAILY shows traded is a HOLE in
    its intraday aggregates, not a no-trade stretch, and a span over it would let the copy splice across the hole. Of the
    gaps longer than the serve path's splice gap (`bars_fetch._SPLICE_GAP_S`) between `lo`, the stored rows `held` and
    `hi`, the newest one holding a whole ET day of `traded`: the start of the first stored row after it (the span starts
    there), `hi + 1` when that gap runs to `hi` (no span), or None (no such gap: the span stands as asked). Shorter gaps
    are never cut at, so they are not asked about."""
    from api.services import bars_fetch
    days = sorted(set(traded or ()))
    if not days:
        return None
    pts = [int(lo) - 1] + sorted(int(t) for t in held if lo <= int(t) <= hi) + [int(hi) + 1]
    bounds = [day_bounds(d) for d in days]
    starts = [s for s, _e in bounds]
    out = None
    for a, b in zip(pts, pts[1:]):
        if b - a <= bars_fetch._SPLICE_GAP_S:
            continue
        i = bisect.bisect_right(starts, a)               # the first day that starts after `a` is the first to end, too
        if i < len(bounds) and bounds[i][1] <= b:
            out = b
    return out


# ---- THE LONG ASK (2026-12-29): a thin ticker's 15m from as far back as the server reads ---------------------------------
#
# WHY. A device paints a ticker at once when its copy covers the first view (600 regular rows) or when the pack names the
# copy the whole series (`whole_series`). The 5m depth request reaches as far as the server reads 5m (365 days), so REACH
# names a short 5m copy. The 15m one reaches 400 days where the server reads 3,200 (15m / 30m / 60m alike): REACH can never
# hold there, and LISTING holds only for a ticker listed inside the 400 days. In the packs of 2026-12-28 that left 810
# copies at 15m, 903 at 30m and 1,079 at 60m (1,112 tickers) short and unnamed, and every switch to one waited on the
# network. (FFSEED_INTRADAY_DEPTH_DAYS_15=3200 would pull 8.8 years for thousands of tickers that need none of it.)
#
# WHAT (FFSEED_INTRADAY_LONG=1; "dry" counts what it would ask and asks nothing; dark by default). A ticker whose 15m /
# 30m / 60m were all given their depth request, one of them neither named nor covering the view, has that night's ONE 15m
# request start further back, the 30m / 60m rebuilt over the same days (`plan_long`):
#   fill    it traded on enough days: from the day that gives each short series a full pack at the rate its stored rows
#           show. The copy then covers the view by itself; no claim is made of it.
#   whole   it did not (it trades too little, or listed too late): from the day the server itself reads back to. The depth
#           record says so and `whole_series` names the copy by REACH, its rule unchanged.
#
# NEVER ANOTHER COMPANY'S ROWS, NEVER A WRONG NAME:
#   * Rows are taken from the current company's first day on (`long_facts`: the served daily's first day, never before
#     bars_symbol_since / bars_series_start; `span_floor_ts` over the whole reach). `whole` asks from before that day on
#     purpose: one row there, in the answer or already in this store, says another company traded under the symbol and
#     the server may hold its rows, so the copy earns no name (`earlier`). Those rows are never stored.
#   * `whole` is for a ticker this store knows no earlier company of: not in bars_series_start, no older daily row.
#   * A silent stretch in the daily (`bars_series_start.SILENT_DAYS`) can hide a change of company that the daily's own
#     cutoff sees only with the listing day. A range over one that nothing has judged since it ended
#     (`bars_series_start.judged_by`) is not asked for (`listing_unknown`).
#   * ONE PRICE BASIS. An answer that opens none of the oldest stored buckets at its stored open (`basis`), shows a
#     declared split unapplied (`split`, `ffseed.unapplied_splits`), or closes its sessions away from the served daily
#     (`price`, `closes_agree`) is refused.
#   * An ask that failed (`failed`), was not read to its end (`incomplete`) or was refused leaves the night exactly as it
#     would have been: the ordinary request's own days are written, nothing is recorded, and it is asked again next night.
#   * The record states a name's day only for a series whose span this pass has just proven: every row of the answer read
#     back from the store (`unproven` counts the others). A span that starts after a hole in the vendor's intraday
#     (`traded_gap_end`, counted `hole`) leaves the copy cut there, and a cut copy is never named.
#
# ONCE. The day asked from is kept in the depth record under `LONG`, and no later plan asks again unless it starts
# LONG_STEP_DAYS further back (a fill whose older days were thinner than its newest). ⛔ That entry also keeps the
# ticker's series counted SHORT for SPANS for good (`is_short`): grown past `depth_rows`, its next quiet week would
# otherwise go unproven and cut the copy right there.
#
# BOUNDED: FFSEED_INTRADAY_LONG_ASKS a night (default 1500), started only in the first `SPAN_ASK_SHARE` of the pass's time,
# one vendor request more only for an ask that failed or was incomplete. Needs SPANS (a copy cut at a quiet week earns no
# name) and the depth requests; never under BARS_DERIVE_FROM_BASE=1 (no 15m request) nor in the pre-open re-read (no depth
# requests). `[ffseed-intraday] long ask` in the log counts the asks and every reason, with a few names of each.
# Rollback: unset it: nothing is asked so from the next pass. Rails: tests/test_ffseed_intraday_long.py.

#: The regular rows a chart's first view needs, below which a device waits unless the copy is named whole (the app's own
#: number: app/src/data/barStore/coverRows.js COVER_ROWS; a rail holds the two together).
LONG_VIEW_ROWS = 600
#: Room over a pack's depth in the trading days a fill counts back: a thin ticker's older days may be thinner still.
LONG_MARGIN = 1.25
#: A second long ask of the same ticker starts at least this many days before the first.
LONG_STEP_DAYS = 30
#: Daily rows read back: more sessions than the serve path's reach holds (3,200 calendar days: about 2,200).
LONG_DAILY_READ = 2400
#: The price check (`closes_agree`): how close a session's last regular close must be to the served daily's, the share of
#: the sessions that must be, and how many of the oldest are looked at on their own. Measured on the packs of 2026-12-28:
#: 99.85% of 270,000 sessions of thin tickers lie inside the 10%, and 1,070 of 1,073 series pass.
LONG_CLOSE_TOL = 0.10
LONG_CLOSE_SHARE = 0.9
LONG_OLDEST = 5
#: A copy that earned no name may not read as REACH later either, as the days pass: its recorded day stays this far
#: inside the serve path's reach.
LONG_NO_CLAIM_DAYS = 365
#: The depth record's own entry for the long ask: {symbol: the day it was asked from} (never a timeframe).
LONG = "long"


def long_mode() -> str:
    """THE LONG ASK (above): "1", "dry" (counted, nothing asked) or "0" (the default)."""
    v = os.environ.get("FFSEED_INTRADAY_LONG", "0").strip().lower()
    return v if v in ("1", "dry") else "0"


def long_asks_per_night() -> int:
    """The long asks a pass makes at most (FFSEED_INTRADAY_LONG_ASKS, default 1500; 0: none)."""
    return max(0, _int_env("FFSEED_INTRADAY_LONG_ASKS", 1500))


class LongFacts(NamedTuple):
    """What a long ask is planned from (`long_facts`)."""
    first: date                   # the current company's first day in the served daily
    closes: Dict[date, float]     # the served daily's close of each day from there on
    alone: bool                   # this store knows no earlier company under the symbol
    judged: Optional[date]        # a silent stretch that ended by this day hides no change of company (None: any may)


class LongPlan(NamedTuple):
    kind: str                     # "whole" (its copy may be named) or "fill"
    start: date                   # the first day asked
    first: date                   # the first day whose rows are taken


class LongTaken(NamedTuple):
    """An answer to a long ask the pass may write, and the day the depth record states of a series once it did: `claim`
    when every row of it was read back from the store (its span is proven), `given` when not."""
    plan: LongPlan
    claim: date
    given: date


def long_facts(sym: str) -> Optional[LongFacts]:
    """`sym`'s served daily and what is known of its listing, or None: no served daily. No vendor call."""
    from api.services import bars_series_start, bars_sqlite, bars_symbol_since
    s = str(sym).upper()
    bars, _n = ffseed.store_read(s, "D", LONG_DAILY_READ)
    if not bars:
        return None
    closes = {date.fromisoformat(str(b["t"])[:10]): float(b["c"]) for b in bars}
    since, hit = bars_symbol_since.since_of(s), bars_series_start.start_of(s)
    first = min(closes)
    for d in (since, hit[0] if hit else None):
        if d:
            first = max(first, date.fromisoformat(str(d)[:10]))
    oldest = bars_sqlite.get_first_ts(s, "D")            # as stored: an earlier company's days the served daily leaves out
    return LongFacts(first, {d: c for d, c in closes.items() if d >= first},
                     hit is None and oldest is not None and int(oldest) >= int(first.strftime("%Y%m%d")),
                     bars_series_start.judged_by(s))


def plan_long(asof: date, held: Dict[str, int], since: date, facts: LongFacts,
              reach: int) -> Tuple[Optional[LongPlan], str]:
    """(the long ask of a ticker, its kind), or (None, why there is none). `held`: the regular rows stored from `since` on
    (the days its series were given whole) of each of its short series; `reach`: how far back the serve path reads."""
    from api.services.bars_series_start import SILENT_DAYS
    far = asof - timedelta(days=int(reach))
    days = sorted(d for d in facts.closes if far <= d <= asof)
    seen = sum(1 for d in days if d >= since)
    if not seen or not all(held.values()):
        return None, "no_rows"
    # the trading days that give every short series a full pack at its own rate, with room
    need = max(math.ceil(ffseed.depth_for(tf) * LONG_MARGIN * seen / n) for tf, n in held.items())
    if need <= len(days):
        plan = LongPlan("fill", days[-need], days[-need])
    elif facts.alone and facts.first >= far + timedelta(days=LISTED_INSIDE_DAYS):
        plan = LongPlan("whole", far, facts.first)
    elif max(held.values()) * len(days) / seen >= LONG_VIEW_ROWS * LONG_MARGIN:
        plan = LongPlan("fill", days[0], days[0])        # no name can be earned, and all of it still covers a view
    else:
        return None, "older_listing" if facts.first < far + timedelta(days=LISTED_INSIDE_DAYS) else "earlier_company"
    asked_over = [d for d in days if d >= plan.first]
    if any((b - a).days >= SILENT_DAYS and (facts.judged is None or b > facts.judged)
           for a, b in zip(asked_over, asked_over[1:])):
        return None, "listing_unknown"
    return plan, plan.kind


def closes_agree(rows: list, closes: Dict[date, float]) -> bool:
    """Do an intraday answer's sessions close where the served daily does: LONG_CLOSE_SHARE of all of them within
    LONG_CLOSE_TOL, and one of the oldest LONG_OLDEST? (A split applied on one side only moves every session before it.)
    False when no session can be compared."""
    last: Dict[date, float] = {}
    for b in sorted(rows or (), key=lambda b: int(b["t"])):
        if ffseed.is_rth_bar(int(b["t"])):
            last[_et_day(b["t"])] = float(b["c"])        # the session's last regular bar stays
    near = [abs(c / closes[d] - 1) <= LONG_CLOSE_TOL for d, c in sorted(last.items()) if closes.get(d)]
    return bool(near) and any(near[:LONG_OLDEST]) and sum(near) >= LONG_CLOSE_SHARE * len(near)


def _view_rows(sym: str, tf: str, asof: date) -> int:
    """The regular rows a pack would take of the stored series as it stands (the build's own read), up to the view's."""
    return len(ffseed.seed_window_all(sym, tf, LONG_VIEW_ROWS, int(asof.strftime("%Y%m%d")))[0])


def _oldest_bars(sym: str, tf: str, lo: int) -> Optional[list]:
    """The oldest `SEAM_BARS` stored bars of (sym, tf) from `lo` on, as `_stored_bar` gives the newest ones, or None."""
    from api.services import bars_sqlite
    rows = bars_sqlite._conn().execute("SELECT ts,o FROM ohlcv WHERE ticker=? AND tf=? AND ts>=? ORDER BY ts LIMIT ?",
                                       (str(sym).upper(), str(tf), int(lo), SEAM_BARS)).fetchall()
    return [{"t": int(t), "o": float(o)} for t, o in rows] if rows else None


#: ABSENT (2026-12-06). Measured on the 2026-12-04 pass: 1,451 of 13,413 symbols answered EMPTY at 5m. Such a symbol
#: is in no pack, a typed visit to it waited a server round trip (200 to 700 ms) to learn there is nothing to draw, and
#: nothing recorded that the provider had been asked and holds nothing. This ledger does: per provider timeframe and
#: symbol, `[first day, last day]` of the range the provider answered with ZERO rows, fault-free, while this store held
#: nothing of the series. Recorded only from a request that began a full depth window back (`depth_days`), then
#: extended nightly by a request that begins the day after the entry ends, so the range never has a gap. Any row at
#: all deletes the entry; a failed read records nothing.
_ABSENT_FILE = "ffseed_intraday_absent.json"


def absent_enabled() -> bool:
    return os.environ.get("FFSEED_ABSENT", "1").strip() != "0"


def _absent_path() -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), _ABSENT_FILE)


def load_absent() -> Optional[dict]:
    """`{tf: {symbol: [first ET day, last ET day]}}` of the ranges the provider answered empty; None when the ledger
    is missing or unreadable (nothing is known absent: `proved_absent` then makes no claim at all)."""
    try:
        with open(_absent_path(), encoding="ascii") as f:
            led = json.load(f)
        if isinstance(led, dict) and led.get("v") == 1 and isinstance(led.get("tfs"), dict):
            return {str(tf): dict(e) for tf, e in led["tfs"].items() if isinstance(e, dict)}
    except Exception:  # noqa: BLE001
        pass
    return None


def save_absent(absent: dict) -> None:
    try:
        tmp = _absent_path() + ".tmp"
        with open(tmp, "w", encoding="ascii") as f:
            json.dump({"v": 1, "tfs": absent}, f, sort_keys=True, separators=(",", ":"))
        os.replace(tmp, _absent_path())
    except Exception:  # noqa: BLE001
        log.warning("[ffseed-intraday] could not write the absent record")


def _absent_range(entry) -> Optional[Tuple[date, date]]:
    """An absent entry as (first day, last day), or None when it is not one."""
    try:
        if isinstance(entry, list) and len(entry) == 2:
            frm, to = date.fromisoformat(entry[0]), date.fromisoformat(entry[1])
            return (frm, to) if frm <= to else None
    except (TypeError, ValueError):
        pass
    return None


def proved_absent(asof: date, universe: Optional[Iterable[str]] = None, *,
                  last_ts: Callable[[str, str], Optional[int]] = None,
                  days: Optional[Dict[str, int]] = None,
                  reach: Optional[Callable[[str], int]] = None) -> Optional[List[str]]:
    """The symbols PROVEN to have no intraday bars through `asof` (sorted), or None: the feature is off
    (`FFSEED_ABSENT=0`) or the ledger cannot be read, and then nothing is claimed, not even an empty list.

    A symbol is named only when EVERY provider timeframe (5m and 15m) has an entry that reaches `asof` and began at
    least that timeframe's depth window before it AND at least as far back as the serve path reads every timeframe the
    entry speaks for (`reach`, default `serve_reach_days`: 5m its own, 15m the 15m / 30m / 60m it feeds), the store
    holds nothing of it at 1m / 5m / 15m / 30m / 60m, and it is in `universe` (default: the builder's fill universe).
    Anything that cannot be read leaves the symbol out.
    ⛔ (2026-12-09) THE CLAIM SPEAKS FOR THE WHOLE CHART, SO ITS PROOF SPANS WHAT THE CHART CAN ASK FOR. The list names
    a symbol "no data" at 5m / 15m / 30m / 60m; the serve path reads 15m / 30m / 60m back 3,200 days (`bars_fetch`
    max_lookback). Proved over the 15m depth window alone (400 days), SJW (renamed in 2025, last 60m bar 2025-09) was
    named absent on 2026-12-07 while every 60m ask of it answered rows: a device painted "no data" for a ticker with
    data. An entry shorter than that reach proves nothing: no claim."""
    if not absent_enabled():
        return None
    led = load_absent()
    if led is None:
        return None
    last_ts = last_ts or _stored_last_ts
    base_tfs, derived_tfs, _base = tf_roles()
    try:
        uni = {str(s).upper() for s in (universe if universe is not None else ffseed.fill_universe()) if s}
    except Exception:  # noqa: BLE001 - no universe: no claim
        return None
    reach = reach or serve_reach_days
    cand: Optional[set] = None
    for tf in base_tfs:
        window = int((days if days is not None else {t: depth_days(t) for t in base_tfs}).get(tf, 0) or 0)
        ok = set()
        try:
            spoken = max(int(reach(t)) for t in (tf,) + (tuple(derived_tfs) if tf == _base else ()))
        except Exception:  # noqa: BLE001 - a reach that cannot be read: no claim
            return []
        if window > 0:                               # the depth request off: nothing was ever asked that far back
            start = asof - timedelta(days=max(window, spoken))
            for sym, e in (led.get(tf) or {}).items():
                r = _absent_range(e)
                if r is not None and r[0] <= start and r[1] >= asof:
                    ok.add(str(sym).upper())
        cand = ok if cand is None else (cand & ok)
    out = []
    for sym in sorted((cand or set()) & uni):
        try:
            if all(last_ts(sym, tf) is None for tf in ("1",) + base_tfs + derived_tfs):
                out.append(sym)
        except Exception:  # noqa: BLE001 - a store that cannot be read: not proven
            continue
    return out


def _stored_day_tail(sym: str, tf: str, d: date) -> Optional[int]:
    """Start of the newest STORED bar of (sym, tf) that lies in the ET day `d`, or None. One tail read;
    a second, bounded one only when the store already holds a later day (a late run)."""
    from api.services import bars_sqlite
    lt = bars_sqlite.get_last_ts(sym, tf)
    if lt is None:
        return None
    lo, hi = day_bounds(d)
    if int(lt) < lo:
        return None
    if int(lt) < hi:
        return int(lt)
    rows = bars_sqlite.get_bars_before(sym, tf, 1, hi - 1)
    ts = int(rows[-1][0]) if rows else None
    return ts if ts is not None and ts >= lo else None


# --------------------------------------------------------------------------------------------
# the pass
# --------------------------------------------------------------------------------------------

def complete_session(asof: date, symbols: Optional[Iterable[str]] = None, *,
                     fetch: Callable[[str, str, date, date], list] = None,
                     derive: Callable[[str, str, int], list] = None,
                     store: Callable[[str, str, list, float], int] = None,
                     rev: Callable[[str, str], int] = None,
                     last_ts: Callable[[str, str], Optional[int]] = None,
                     day_tail: Callable[[str, str, date], Optional[int]] = None,
                     seal_checked: Callable[[str, str], Optional[float]] = None,
                     stored_bar: Callable[[str, str, int], Optional[dict]] = None,
                     daily_ymd: Callable[[str], Optional[int]] = None,
                     day_shares: Callable[[str, date], Optional[float]] = None,
                     day_volume: Callable[[str, str, date], float] = None,
                     count: Callable[[str, str], int] = None,
                     tail_source: Callable[[str, str, int], Optional[str]] = None,
                     depth: Optional[Dict[str, int]] = None,
                     n_workers: Optional[int] = None, deadline: Optional[float] = None,
                     clock: Callable[[], float] = time.monotonic,
                     now: Optional[float] = None, reread: Optional[Iterable[str]] = None,
                     reask: Optional[Iterable[str]] = None,
                     spans: Optional[bool] = None,
                     span_floor: Callable[[str], Optional[int]] = None,
                     held_keys: Callable[[str, str, int, int], set] = None,
                     first_ts: Callable[[str, str], Optional[int]] = None,
                     proven: Callable[[str, str], list] = None,
                     note_span: Callable[[str, str, int, int], None] = None,
                     split_listed: Callable[[str, date, date], bool] = None,
                     daily_traded: Callable[[str, date, date], list] = None,
                     thin_holes: Optional[bool] = None,
                     daily_heavy: Callable[[str, date, date], list] = None,
                     long: Optional[str] = None,
                     facts_of: Callable[[str], Optional[LongFacts]] = None,
                     view_rows: Callable[[str, str], int] = None,
                     oldest_bars: Callable[[str, str, int], Optional[list]] = None,
                     named: Callable[[str, str], bool] = None,
                     unapplied: Callable[[str, list], list] = None) -> dict:
    """Bring every universe symbol's 5m / 15m / 30m / 60m for `asof` to completeness and record the proof.
    Never raises for a symbol. Returns the pass's stats; `requests` is the provider calls made, and
    `skipped` (with nothing fetched and nothing proved) says why the pass could not run now.
    `reread`: symbols whose request starts no later than the session before `asof` (late reports, ffseed_eth
    `reread_symbols`, its default; `reread` counts them).
    `reask`: symbols whose as-of session is asked again though this pass already proved it (the pre-open re-read,
    `ffseed_preopen`: late prints reported after the night's read; `reask` counts them). Proven by the same rules; an
    answer the rules turn down writes nothing, so the proof the series had stands.
    `spans` (default `spans_enabled()`): SPANS, above (the other new arguments are its reads and its write, for tests).
    `thin_holes` (default `span_thin_holes_enabled()`): THIN HOLES, above; `daily_heavy` its read (the daily's days at or
    over the thin-day limit), for tests.
    `long` (default `long_mode()`): THE LONG ASK, above (the arguments after it are its reads, for tests)."""
    fetch, derive, store = fetch or _fetch, derive or _derive, store or _store
    rev, last_ts, day_tail = rev or _store_rev, last_ts or _stored_last_ts, day_tail or _stored_day_tail
    seal_checked = seal_checked or _seal_checked
    stored_bar = stored_bar or _stored_bar
    daily_ymd = daily_ymd or _daily_ymd
    is_thin = thin_day(asof, day_shares=day_shares)
    day_volume = day_volume or _stored_day_volume
    count = count or _stored_count
    tail_source = tail_source or _tail_source
    asof_ymd = int(asof.strftime("%Y%m%d"))
    # the device universe first, the ext symbols after it: a pass cut short by its deadline leaves only ext symbols
    # (ffseed.main_first). A caller's own list keeps the sorted order it always had.
    syms = (sorted({str(s).upper() for s in symbols if s}) if symbols is not None
            else ffseed.main_first(ffseed.fill_universe()))
    base_tfs, derived_tfs, derived_base = tf_roles()
    # (BARS_DERIVE_FROM_BASE=1) the 15m is derived from the 5m like the 30m / 60m: their STORED rows are no record of a
    # trade the 5m lacks (a native 15m's late print is exactly what the rule leaves out), so `later_trade` and the thin
    # day read the 1m and the 5m only
    rule_on = derived_base == _BASE_5M
    counters = ("current", "done", "rows", "empty", "failed", "short_answer", "behind", "no_base", "not_reached", "quiet",
                "basis", "deepened", "absent", "thin", "reread", "reask")
    # SPANS (above): its reads, its write and its counters (`span_ask` re-asks made, `span_budget` / `span_basis` held
    # back, `spanned` spans noted, `span_unproven` an answer written whose span was not noted: no floor, a row not read back;
    # of them `span_incomplete` an answer not read to its end (a DELAYED / non-OK page, the page cap), `span_hole` a long
    # gap the store's daily shows traded, so the span starts after it or is not noted)
    spans_on = spans_enabled() if spans is None else bool(spans)
    if spans_on:
        counters += ("span_ask", "span_budget", "span_basis", "spanned", "span_unproven", "span_incomplete", "span_hole")
    # THIN HOLES (above): only with SPANS, and only while the thin-day limit is on
    thin_cap = thin_day_shares()
    thin_holes_on = spans_on and thin_cap > 0 and (span_thin_holes_enabled() if thin_holes is None else bool(thin_holes))
    if thin_holes_on:
        counters += ("span_thin",)
    span_floor = span_floor or span_floor_ts
    held_keys = held_keys or _held_keys
    first_ts = first_ts or _first_ts
    proven = proven or _proven
    note_span = note_span or _note_span
    split_listed = split_listed or (lambda s, a, b: split_in_window(s, a, b, on_error=True))
    daily_traded = daily_traded or _daily_traded
    daily_heavy = daily_heavy or (lambda s, a, b: _daily_traded(s, a, b, min_shares=thin_cap))
    if reread is None:
        from api.services import ffseed_eth
        reread = ffseed_eth.reread_symbols(asof)
    again = frozenset(str(s).upper() for s in reread)
    anew = frozenset(str(s).upper() for s in (reask or ()))
    prev = onemin.prev_session(asof)
    stats: Dict[str, object] = {"asof": asof.isoformat(), "symbols": len(syms), "requests": 0, "secs": 0.0,
                                "tfs": {tf: dict.fromkeys(counters, 0) for tf in base_tfs + derived_tfs}}
    now_ts = time.time() if now is None else float(now)
    why = cannot_run(asof, now_ts)
    if why is not None:
        stats["skipped"] = why
        log.warning("[ffseed-intraday] pass for %s skipped: %s (it runs only between that session's extended "
                    "close + %ds and the next trading day's 04:00 ET)", asof, why, SETTLE_S)
        return stats
    t0 = clock()
    # the deadline, and never past the end of the quiet gap: the next session's writes are not ours to race
    stop_at = t0 + min(float(deadline if deadline is not None else deadline_s()), gap_end(asof) - now_ts)
    reach = reach_days()
    _day_start, day_end = day_bounds(asof)
    led = load_ledger(asof)
    lock = threading.Lock()
    unsaved = [0]
    # DEPTH (see `_DEPTH_DAYS`): the calendar days a short provider series is asked back, and what was asked before
    deep_days = {tf: int((depth if depth is not None else {t: depth_days(t) for t in base_tfs}).get(tf, 0) or 0)
                 for tf in base_tfs}
    asked = load_depth() if any(deep_days.values()) else {}
    asked_new = [0]

    def wants_depth(sym: str, tf: str) -> Optional[date]:
        """The day a depth request for (sym, tf) starts, or None: off, or every series the request feeds (its own, and
        for the derived base the derived ones) was already given that far back, or every one holds a pack's depth."""
        days = deep_days.get(tf, 0)
        if days <= 0:
            return None
        start = asof - timedelta(days=days)
        fed = (tf,) + (tuple(derived_tfs) if tf == derived_base else ())
        with lock:
            was = [asked.get(t, {}).get(sym) for t in fed]
        try:
            if all(w is not None and date.fromisoformat(w) <= start for w in was):
                return None
        except ValueError:
            pass
        try:
            if all(int(count(sym, t) or 0) >= depth_rows(t) for t in fed):
                return None
        except Exception:  # noqa: BLE001 - a count that cannot be read: nothing is asked
            return None
        return start

    def note_depth(sym: str, tf: str, start: date) -> None:
        """This store took the rows of a request for (sym, tf) that began at `start`: never called for an answer the
        pass did not write (see `_DEPTH_FILE`)."""
        with lock:
            was = asked.get(tf, {}).get(sym)
            if was is not None and was <= start.isoformat() and sym in asked.get(LONG, {}):
                return                               # (THE LONG ASK) the record of a longer request stands
            asked.setdefault(tf, {})[sym] = start.isoformat()
            asked_new[0] += 1

    # SPANS (above)
    floors: Dict[str, Optional[int]] = {}
    span_asks: Dict[str, int] = {tf: 0 for tf in base_tfs}
    span_cap = span_asks_per_night()
    span_until = t0 + SPAN_ASK_SHARE * max(0.0, stop_at - t0)

    def floor_of(sym: str) -> Optional[int]:
        with lock:
            if sym in floors:
                return floors[sym]
        try:
            f = span_floor(sym)
        except Exception:  # noqa: BLE001 - no bound, no span
            f = None
        f = int(f) if f is not None else None
        with lock:
            floors[sym] = f
        return f

    def is_short(sym: str, tf: str) -> bool:
        """Is (sym, tf) short of a pack's depth? ⛔ A ticker given a long ask counts as short for good at what that ask
        fed (THE LONG ASK, ONCE): its quiet weeks stay proven however many rows it holds."""
        if tf == derived_base or tf in derived_tfs:
            with lock:
                if sym in asked.get(LONG, {}):
                    return True
        return int(count(sym, tf) or 0) < depth_rows(tf)

    def short_of(sym: str, tf: str) -> Tuple[str, ...]:
        """The series a request at `tf` feeds (its own, and for the derived base the derived ones) still short of a
        pack's depth: the only ones a span is noted for (its cost is bounded to them)."""
        fed = (tf,) + (tuple(derived_tfs) if tf == derived_base else ())
        return tuple(t for t in fed if is_short(sym, t))

    def wants_span(sym: str, tf: str, frm: date) -> Optional[date]:
        """The day a span re-ask of (sym, tf) starts, earlier than `frm`, or None: off, nothing short, every short
        series' stored rows (from the floor) already inside one standing span, no floor, a listed split in the range,
        or the night's budget (count, time) spent."""
        if not spans_on:
            return None
        try:
            short = short_of(sym, tf)
            if not short:
                return None
            floor = floor_of(sym)
            if floor is None:
                return None
            lo = None
            for t in short:
                f, last = first_ts(sym, t), last_ts(sym, t)
                if f is None or last is None:
                    continue
                f = max(int(f), floor)
                if f > int(last) or covered(proven(sym, t), f, int(last)):
                    continue                         # nothing stored from the floor, or proven already
                lo = f if lo is None else min(lo, f)
            if lo is None:
                return None
            start = _et_day(lo)
            if start >= frm:
                return None                          # tonight's own request reaches it already
        except Exception:  # noqa: BLE001 - a read that fails asks nothing wider
            return None
        if clock() > span_until:
            bump(tf, "span_budget")
            return None
        if split_listed(sym, start, asof):
            bump(tf, "span_basis")
            return None
        with lock:
            if span_asks[tf] >= span_cap:
                stats["tfs"][tf]["span_budget"] += 1
                return None
            span_asks[tf] += 1
            stats["tfs"][tf]["span_ask"] += 1
        return start

    def prove_span(sym: str, tf: str, frm: date, checked: float, rows: list,
                   short: Tuple[str, ...]) -> Optional[Tuple[int, int]]:
        """Note the span of an answer this pass has just WRITTEN for (sym, tf) asked from `frm` (SPANS, above), and return
        it, or None (counted `span_unproven` when the answer could have proved one). Never raises."""
        if not spans_on or not short:
            return None
        try:
            floor = floor_of(sym)
        except Exception:  # noqa: BLE001
            floor = None
        if floor is None or not isinstance(rows, CompleteAnswer):
            if floor is not None and rows:
                bump(tf, "span_incomplete")
            bump(tf, "span_unproven")
            return None
        return prove(sym, tf, max(day_bounds(frm)[0], floor), min(int(checked), day_bounds(asof)[1] - 1), rows)

    def prove(sym: str, tf: str, lo: int, hi: int, rows: list) -> Optional[Tuple[int, int]]:
        """Note [lo, hi] for (sym, tf) once every row of `rows` inside it is read back from the store, starting after the
        newest long gap the store's daily shows traded (`traded_gap_end`); (lo, hi) or None."""
        try:
            want = {int(b["t"]) for b in rows if lo <= int(b["t"]) <= hi}
            held = held_keys(sym, tf, lo, hi) if want else set()
            if hi <= lo or not want or not want <= held:
                bump(tf, "span_unproven")
                return None
            cut = traded_gap_end(lo, hi, held, daily_traded(sym, _et_day(lo), _et_day(hi)))
            if cut is not None and thin_holes_on:
                # THIN HOLES (above): a gap only days under the thin-day limit traded in is no hole
                thin_cut = traded_gap_end(lo, hi, held, daily_heavy(sym, _et_day(lo), _et_day(hi)))
                if thin_cut != cut:
                    bump(tf, "span_thin")
                    cut = thin_cut
            if cut is not None:
                bump(tf, "span_hole")
                lo = cut
                want = {t for t in want if t >= lo}
                if hi <= lo or not want:
                    bump(tf, "span_unproven")
                    return None
            note_span(sym, tf, lo, hi)
        except Exception as e:  # noqa: BLE001 - a span not noted costs the cut, never a wrong answer
            log.info("[ffseed-intraday] %s tf=%s span not noted: %s", sym, tf, type(e).__name__)
            bump(tf, "span_unproven")
            return None
        bump(tf, "spanned")
        return lo, hi

    # THE LONG ASK (above): tonight's plans, each judged once, and the answers taken
    long_fed = (derived_base,) + tuple(derived_tfs)
    long_now = long_mode() if long is None else str(long)
    reaches: Dict[str, int] = {}
    if long_now != "0" and spans_on and not rule_on and deep_days.get(derived_base, 0) > 0:
        try:
            reaches = {t: int(serve_reach_days(t)) for t in long_fed}
        except Exception:  # noqa: BLE001 - a reach that cannot be read: nothing is asked
            reaches = {}
    long_reach = max(reaches.values(), default=0)
    long_plans: Dict[str, Optional[LongPlan]] = {}
    long_taken: Dict[str, LongTaken] = {}
    long_count = [0]
    long_cap = long_asks_per_night()
    if long_reach:
        stats["long"] = {"mode": long_now, "names": {}}
        facts_of = facts_of or long_facts
        view_rows = view_rows or (lambda s, t: _view_rows(s, t, asof))
        oldest_bars = oldest_bars or _oldest_bars
        named = named or whole_series(asof, asked=asked, reach=lambda t: reaches[t])
        unapplied = unapplied or ffseed.unapplied_splits

    def note_long(key: str, sym: str) -> None:
        with lock:
            st = stats["long"]
            st[key] = st.get(key, 0) + 1
            names = st["names"].setdefault(key, [])
            if len(names) < EMPTY_SAMPLES:
                names.append(sym)

    def long_plan_of(sym: str) -> Optional[LongPlan]:
        depth_from = asof - timedelta(days=deep_days[derived_base])
        with lock:
            was = [asked.get(t, {}).get(sym) for t in long_fed]
            before = asked.get(LONG, {}).get(sym)
        if any(w is None or date.fromisoformat(w) > depth_from for w in was):
            return None                              # its ordinary depth request comes first
        since = max(date.fromisoformat(w) for w in was)       # its series were given whole from here on
        rth = {}
        for t in short_of(sym, derived_base):
            if named(sym, t):
                continue
            keys = [k for k in held_keys(sym, t, day_bounds(since)[0], day_end - 1) if ffseed.is_rth_bar(k)]
            if len(keys) < LONG_VIEW_ROWS and int(view_rows(sym, t)) < LONG_VIEW_ROWS:
                rth[t] = keys
        if not rth:
            return None                              # named, or every copy covers the view
        facts = facts_of(sym)
        if facts is None:
            note_long("no_daily", sym)
            return None
        since = max(since, facts.first)
        lo = day_bounds(since)[0]
        held = {t: sum(1 for k in keys if k >= lo) for t, keys in rth.items()}
        # (a derived series that lost rows is not that thin: its base's rows say how many buckets there are at least)
        base_n = sum(1 for k in held_keys(sym, derived_base, lo, day_end - 1) if ffseed.is_rth_bar(k))
        held = {t: max(n, -(-base_n * int(derived_base) // int(t))) for t, n in held.items()}
        plan, why = plan_long(asof, held, since, facts, long_reach)
        if plan is None:
            note_long(why, sym)
            return None
        if before is not None and plan.start > date.fromisoformat(before) - timedelta(days=LONG_STEP_DAYS):
            note_long("asked_before", sym)
            return None
        with lock:
            over = long_count[0] >= long_cap or clock() > span_until
            if not over:
                long_count[0] += 1
        if over:
            note_long("budget", sym)
            return None
        note_long(why, sym)
        return plan if long_now == "1" else None

    def wants_long(sym: str, tf: str) -> Optional[LongPlan]:
        """THE LONG ASK (above): the plan of tonight's request for `sym`, or None."""
        if not long_reach or tf != derived_base:
            return None
        with lock:
            if sym in long_plans:
                return long_plans[sym]
        try:
            plan = long_plan_of(sym)
        except Exception as e:  # noqa: BLE001 - facts that cannot be read: the ordinary request
            log.info("[ffseed-intraday] %s long ask not planned: %s", sym, type(e).__name__)
            note_long("unreadable", sym)
            plan = None
        with lock:
            long_plans[sym] = plan
        return plan

    def ask_long(sym: str, tf: str, plan: LongPlan, frm: date) -> Optional[Tuple[list, date]]:
        """(the rows to write, their first day) of `plan`'s request, or None: the ordinary request is then made. A refused
        answer is cut back to that request's own days (from `frm`)."""
        with lock:
            stats["requests"] += 1
        try:
            rows = fetch(sym, tf, plan.start, asof)
        except Exception as e:  # noqa: BLE001 - the night's own request is still to be made
            log.info("[ffseed-intraday] %s long ask failed: %s", sym, type(e).__name__)
            note_long("failed", sym)
            return None
        if not isinstance(rows, CompleteAnswer):
            note_long("incomplete", sym)
            return None
        lo = day_bounds(plan.first)[0]
        took = [b for b in rows if int(b["t"]) >= lo]
        why, clean = None, False
        try:
            if same_basis(oldest_bars(sym, tf, lo), took) is False:
                why = "basis"
            elif unapplied(sym, took):
                why = "split"
            elif not closes_agree(took, facts_of(sym).closes):
                why = "price"
            clean = len(took) == len(rows) and not any((first_ts(sym, t) or lo) < lo for t in long_fed)
        except Exception as e:  # noqa: BLE001 - what cannot be judged is not taken
            log.info("[ffseed-intraday] %s long ask not judged: %s", sym, type(e).__name__)
            why = "unreadable"
        if why is not None:
            note_long(why, sym)
            own = [b for b in rows if int(b["t"]) >= day_bounds(frm)[0]]
            return (CompleteAnswer(own) if own else CleanEmpty()), frm
        # a copy that earned no name never reads as REACH (LONG_NO_CLAIM_DAYS)
        given = max(plan.first, asof - timedelta(days=long_reach - LONG_NO_CLAIM_DAYS))
        if plan.kind == "whole" and not clean:
            note_long("earlier", sym)
        with lock:
            floors[sym] = lo                         # the span of this answer reaches back to its first day taken
            long_taken[sym] = LongTaken(plan, plan.start if plan.kind == "whole" and clean else given, given)
        return CompleteAnswer(took), plan.first

    def note_long_written(sym: str) -> None:
        """The long answer's 15m rows are in the store: it is not asked again, and its series count as short for good."""
        with lock:
            asked.setdefault(LONG, {})[sym] = long_taken[sym].plan.start.isoformat()
            asked_new[0] += 1
        note_long("written", sym)

    def note_long_depth(sym: str, tf: str, span: Optional[Tuple[int, int]]) -> None:
        """The depth record of one series written from a long ask: its claim only once its `span` is proven."""
        took = long_taken[sym]
        if span is None:
            note_long("unproven", sym)
        elif span[0] > day_bounds(took.plan.first)[0]:
            note_long("hole", sym)                   # (`traded_gap_end`) its copy stays cut there, and so unnamed
        note_depth(sym, tf, took.claim if span is not None else took.given)

    # ABSENT (see `_ABSENT_FILE`): the ranges the provider answered empty. An unreadable ledger starts over (every
    # entry is then earned again by a request a full depth window back)
    absent_on = absent_enabled()
    absent = (load_absent() or {}) if absent_on else {}
    absent_new = [0]

    def absent_of(sym: str, tf: str) -> Optional[Tuple[date, date]]:
        with lock:
            return _absent_range(absent.get(tf, {}).get(sym))

    def note_absent(sym: str, tf: str, frm: date, empty: bool, held: Optional[Tuple[date, date]]) -> None:
        """Record what one fault-free answer says. `empty`: the store holds nothing of the series AND the answer has
        no row. Not empty: the symbol is not absent, and its entry goes. Empty: extends an entry the request continued
        without a gap, or starts one when the request began a full depth window back; anything else records nothing
        (an entry it had stands as it was: it still says only what was asked)."""
        entry = None
        if empty:
            if held is not None and frm <= held[1] + timedelta(days=1):
                entry = [min(held[0], frm).isoformat(), max(held[1], asof).isoformat()]
            elif deep_days.get(tf, 0) > 0 and frm <= asof - timedelta(days=deep_days[tf]):
                entry = [frm.isoformat(), asof.isoformat()]
            else:
                return
        with lock:
            if entry is not None:
                if absent.get(tf, {}).get(sym) != entry:
                    absent.setdefault(tf, {})[sym] = entry
                    absent_new[0] += 1
                stats["tfs"][tf]["absent"] += 1
            elif absent.get(tf, {}).pop(sym, None) is not None:
                absent_new[0] += 1

    def bump(tf: str, key: str, n: int = 1) -> None:
        with lock:
            stats["tfs"][tf][key] += n

    # WHY EMPTY (2026-12-08, diagnostics only: nothing below decides anything). A provider timeframe counted `empty`
    # left its symbol out of every pack of that timeframe; on the 2026-12-07 pass that was 1,130 symbols at 5m, 398 of
    # them proven absent, and ~600 of the rest had a daily bar of the session under the thin-day limit. Which clause of
    # the quiet / thin rules turned each one down is counted here (`empty_why`, by timeframe) with a few names of each
    # (`empty_samples`), so the pass log says what holds them out.
    stats["empty_why"] = {tf: {} for tf in base_tfs}
    stats["empty_samples"] = {tf: {} for tf in base_tfs}
    # EMPTY TAILS (2026-12-09, diagnostics only). `no-rows` (456 symbols at 5m on the 2026-12-08 pass) and
    # `no-bar-of-the-stored-tails-day` (37) say the provider's answer does not hold the STORED tail's day: a row the
    # vendor does not hold was stored (an off-session print, a fallback vendor's bar, a stream-only bar...). Which one
    # is not knowable from the pass's counts, so for a few names of each it records the stored tail bar (ET time,
    # inside the extended session or not, the source `bar_provenance` recorded for it) and the window asked.
    stats["empty_tails"] = {tf: {} for tf in base_tfs}
    # BASIS SAMPLES (2026-12-09, diagnostics only: nothing below decides anything). `basis` (91 symbols' 5m and 21
    # symbols' 15m on the 2026-12-08 pass) leaves a series out because the answer is on another price basis than its
    # stored tail. The pass never rewrites the stored history for that: the store's basis has ONE authority, the
    # intraday split heal (`split_heal_driver` / `split_heal_rows.plan_rows`: every row judged against the vendor's
    # adjusted row, a declared split behind it, writes only of an approved plan). For a few names per timeframe this
    # records the ratio of the answer's open to the stored one (`basis_ratio`), so the pass log says whether these are
    # split factors that authority can prove, or something else.
    stats["basis_samples"] = {tf: [] for tf in base_tfs}

    def note_basis(tf: str, sym: str, tail, rows: list) -> None:
        with lock:
            held = stats["basis_samples"][tf]
            if len(held) >= EMPTY_TAILS:
                return
            held.append({"sym": sym})
            entry = held[-1]
        try:
            entry.update({"tail": datetime.fromtimestamp(int(tail[-1]["t"]), ffseed.ET).strftime("%Y-%m-%d %H:%M"),
                          "ratio": basis_ratio(tail, rows)})
        except Exception as e:  # noqa: BLE001 - diagnostics never fail a symbol
            entry["error"] = type(e).__name__

    def note_empty(tf: str, why: str, sym: str) -> None:
        with lock:
            n = stats["empty_why"][tf]
            n[why] = n.get(why, 0) + 1
            names = stats["empty_samples"][tf].setdefault(why, [])
            if len(names) < EMPTY_SAMPLES:
                names.append(sym)

    def note_tail(tf: str, why: str, sym: str, rows: list, frm: date, tail, deep) -> None:
        """EMPTY TAILS (above): the facts of one left-out series whose answer does not hold its stored tail. Reads only
        the stored tail the pass already holds and one provenance row; never raises."""
        with lock:
            held = stats["empty_tails"][tf].setdefault(why, [])
            if len(held) >= EMPTY_TAILS:
                return
            held.append({"sym": sym})                 # claimed under the lock, filled outside it
            entry = held[-1]
        try:
            from api.services import extended_session
            t = int(tail[-1]["t"]) if tail else None
            last = max(int(b["t"]) for b in rows) if rows else None
            entry.update({
                "tail": datetime.fromtimestamp(t, ffseed.ET).strftime("%Y-%m-%d %H:%M") if t is not None else None,
                "tail_in_session": (bool(extended_session.inside(t)) if t is not None
                                    and extended_session.applies(sym) else None),
                "tail_source": tail_source(sym, tf, t) if t is not None else None,
                "asked": [frm.isoformat(), asof.isoformat()], "deep": bool(deep), "rows": len(rows or ()),
                "clean": isinstance(rows, CleanEmpty),
                "answer_last": datetime.fromtimestamp(last, ffseed.ET).strftime("%Y-%m-%d %H:%M") if last else None})
        except Exception as e:  # noqa: BLE001 - diagnostics never fail a symbol
            entry["error"] = type(e).__name__

    def mark(tf: str, sym: str, frm: date, checked: float) -> None:
        r = rev(sym, tf)
        with lock:
            led["tfs"][tf][sym] = [int(r), frm.isoformat(), float(checked)]
            unsaved[0] += 1
            if unsaved[0] >= _SAVE_EVERY:
                unsaved[0] = 0
                save_ledger(led)

    def is_done(tf: str, sym: str) -> bool:
        with lock:
            e = led["tfs"][tf].get(sym)
        return _holds(e, sym, tf, rev)

    def ask(sym: str, tf: str) -> Optional[tuple]:
        """(rows, first day asked, check instant, the stored tail, the seam day, the day a depth request began or
        None) of one provider timeframe, or None (counted)."""
        if clock() > stop_at:
            bump(tf, "not_reached")
            return None
        frm = first_day(asof, last_ts(sym, tf), reach)
        if frm is None:
            bump(tf, "behind")
            return None
        if tf == derived_base:
            # the derived series are rebuilt over the days asked for here and no others, so the request
            # starts at the oldest of the three tails (one request either way)
            for d_tf in derived_tfs:
                own = first_day(asof, last_ts(sym, d_tf), reach)
                if own is not None and own < frm:
                    frm = own
        # DEPTH: a series short of a pack's depth is asked from further back, once. `seam` stays the day the answer
        # joins the stored tail at (the quiet rule reads it)
        seam = frm
        deep = wants_depth(sym, tf)
        if deep is not None and deep < frm:
            frm = deep
        else:
            deep = None
        # the stored tail bar, read BEFORE this pass writes: the seam the answer is joined at (`same_basis`)
        lt = last_ts(sym, tf)
        tail = stored_bar(sym, tf, lt) if lt is not None else None
        # SPANS (above): a short series not yet inside a standing span is asked from its first stored day, once. The
        # depth record (`deep`, the rth_whole proof) is left as it was: it names the request it was made for
        if lt is not None:
            span_from = wants_span(sym, tf, frm)
            if span_from is not None:
                frm = span_from
        # ABSENT (2026-12-06): a series this store holds NOTHING of. With an entry, the request starts the day after
        # the entry ends (so an empty answer extends it without a gap, however many passes were missed); without one
        # it starts a full depth window back, even when the depth request was already made once: only an answer over
        # that whole range can say the provider holds nothing. One request either way, as before.
        held = None
        if absent_on and lt is None:
            held = absent_of(sym, tf)
            if held is not None:
                frm = min(frm, held[1] + timedelta(days=1))
            elif deep_days.get(tf, 0) > 0 and asof - timedelta(days=deep_days[tf]) < frm:
                frm = deep = asof - timedelta(days=deep_days[tf])
        # LATE REPORTS (ffseed_eth `reread_symbols`): an extended-pack symbol's previous session is asked again, in
        # this same request (the derived 30m / 60m follow: they are rebuilt over the days the 15m request asked for)
        if sym in again and prev < frm:
            frm = prev
            bump(tf, "reread")
        checked = time.time()
        # THE LONG ASK (above): in place of the night's own request when its answer can be used
        plan = wants_long(sym, tf) if lt is not None and deep is None else None
        got = ask_long(sym, tf, plan, frm) if plan is not None and plan.start < frm and plan.first <= frm else None
        if got is not None:
            rows, frm = got
        else:
            with lock:
                stats["requests"] += 1
            rows = fetch(sym, tf, frm, asof)             # raises on a failed read: nothing below is then recorded
        if absent_on:
            # no rows, and not the provider's clean "I hold nothing" (`CleanEmpty`): it says nothing either way
            if rows or lt is not None or isinstance(rows, CleanEmpty):
                note_absent(sym, tf, frm, lt is None and not rows, held)
        if deep is not None:
            bump(tf, "deepened")
            if lt is None and isinstance(rows, CleanEmpty):
                # the provider holds nothing and neither does this store: there is nothing to take, here or derived
                for t in (tf,) + (tuple(derived_tfs) if tf == derived_base else ()):
                    if last_ts(sym, t) is None:
                        note_depth(sym, t, deep)
        return rows, frm, checked, tail, seam, deep

    def refuse_short(sym: str, tf: str, last: int, gap: Tuple[str, int]) -> None:
        bump(tf, "short_answer")
        log.info("[ffseed-intraday] %s tf=%s short answer: ends %s ET, but %s holds a bar at %s ET",
                 sym, tf, datetime.fromtimestamp(last, ffseed.ET).strftime("%H:%M"), gap[0],
                 datetime.fromtimestamp(gap[1], ffseed.ET).strftime("%m-%d %H:%M"))

    def one(sym: str) -> None:
        state: Dict[str, Optional[str]] = {}
        answers: Dict[str, tuple] = {}
        base_spans: Dict[str, Tuple[int, int]] = {}     # SPANS: the provider timeframes' spans noted for `sym` this pass
        for tf in base_tfs:
            state[tf] = None
            try:
                # (DEPTH) a series proven for the session and still short of a pack's depth is asked again, from
                # further back: the answer holds the session too, so it is proven again by the same rules
                if is_done(tf, sym) and wants_depth(sym, tf) is None and wants_long(sym, tf) is None:
                    if sym not in anew:
                        bump(tf, "current")
                        state[tf] = "current"
                        continue
                    bump(tf, "reask")           # (ffseed_preopen) proven, and asked again for the late prints
                got = ask(sym, tf)
                if got is not None:
                    answers[tf] = got
            except Exception as e:  # noqa: BLE001 - one symbol never stops the pass
                log.info("[ffseed-intraday] %s tf=%s failed: %s", sym, tf, type(e).__name__)
                bump(tf, "failed")
        # every record of the symbol's as-of day: what the store holds at 1m, at the provider timeframes and
        # at the derived ones (read before this pass writes), and what each answer of this pass holds (see
        # WHOLE in the module doc)
        records: List[Tuple[str, int]] = []
        stored_day: List[str] = []                  # the stored timeframes that hold a bar of the as-of day
        try:
            for r_tf in ("1",) + base_tfs + (() if rule_on else derived_tfs):
                t = day_tail(sym, r_tf, asof)
                if t is not None:
                    records.append((f"the stored {r_tf}m", t))
                    stored_day.append(r_tf)
        except Exception as e:  # noqa: BLE001 - records that cannot be read: nothing is proved
            log.info("[ffseed-intraday] %s records unreadable: %s", sym, type(e).__name__)
            for tf in answers:
                bump(tf, "failed")
            answers = {}
        for tf, (rows, _frm, _checked, _tail, _seam, _deep) in answers.items():
            t = last_bar_of_day(rows, asof)
            if t is not None:
                records.append((f"the {tf}m answer", t))
        checked_base: Optional[float] = None

        def answered(tf: str) -> bool:
            """Is provider timeframe `tf` a record the quiet / thin rules may read: proven earlier, or answered in this
            pass with rows, or with the provider's clean and complete "nothing" (`CleanEmpty`: one page, status OK, a
            count of zero), which says no bar of `tf` lies anywhere in the range asked, the as-of day included.
            (review of #3950) A failed read, and an empty list WITHOUT that statement, are no record.
            WHY (2026-12-09): on the 2026-12-08 pass 231 symbols' 5m and 70 symbols' 15m were answered with rows and no
            bar of the as-of day, and were turned down before any other clause because the OTHER timeframe's answer
            was empty (`other-timeframe-unanswered`); every one of that night's 398 empty answers with nothing stored
            was the clean statement (`absent` 398). The timeframe being proven still needs its own rows holding the
            seam day (`quiet` below), and every other record still counts.
            ⛔ (review of #4345) A clean "nothing" whose range reaches back to a day ANOTHER timeframe's answer has bars
            on contradicts that answer: the vendor disagrees with itself there, so it is no evidence about the as-of
            day either. It counts only when its range STARTS AFTER the day of every other answer's last bar, and only
            for a symbol whose stored DAILY can be read (the daily is the record a quiet proof leans on when an
            intraday answer says nothing; without it, nothing is proven)."""
            if state.get(tf) == "current":
                return True
            if tf not in answers:
                return False
            rows, frm_tf = answers[tf][0], answers[tf][1]
            if rows:
                return True
            if not isinstance(rows, CleanEmpty):
                return False
            for t, a in answers.items():
                if t != tf and a[0] and frm_tf <= _et_day(max(int(b["t"]) for b in a[0])):
                    return False
            try:
                return daily_ymd(sym) is not None
            except Exception:  # noqa: BLE001 - a daily that cannot be read: no record
                return False

        # a QUIET session (module doc): nothing anywhere shows a trade on the as-of day, and every provider
        # timeframe has an answer of this pass or an earlier proof behind it (`answered`)
        # (review of #3950) the stored DAILY is a record too: a daily bar of the as-of day is a trade that day,
        # whatever the intraday answers say
        no_trade = not records and all(answered(tf) for tf in base_tfs)
        if no_trade:
            try:
                d_ymd = daily_ymd(sym)
                if d_ymd is not None and int(d_ymd) >= asof_ymd:
                    no_trade = False
            except Exception:  # noqa: BLE001 - a daily that cannot be read: nothing is proved quiet
                no_trade = False
        # A THIN DAY (module doc): records of the as-of day there are, and none of them carries a share of volume
        # beyond the daily's odd lots. Read only for a symbol the quiet rule has just turned down.
        thin = False
        if not no_trade and answers and all(answered(tf) for tf in base_tfs):
            try:
                thin = bool(is_thin(sym)
                            and not any(day_volume_of(a[0], asof) >= 1.0 for a in answers.values())
                            and not any(day_volume(sym, r_tf, asof) >= 1.0 for r_tf in stored_day))
            except Exception:  # noqa: BLE001 - a volume that cannot be read: nothing is proved thin
                thin = False

        def why_empty(rows: list, tail) -> str:
            """WHY EMPTY (diagnostics, see `note_empty`): the first clause of the quiet / thin rules this answer failed.
            Reads again what the rules read; decides nothing (the rules above already did)."""
            if not rows:
                return "no-rows" if tail is not None else "no-rows-nothing-stored"
            if no_trade or thin:
                return "no-bar-of-the-stored-tails-day"     # the rules held; the answer does not hold the seam day
            if not all(answered(t) for t in base_tfs):
                return "other-timeframe-unanswered"
            try:
                if not is_thin(sym):
                    return "daily-not-thin"                  # the daily shows the session at or over the limit, or none
                for t, a in answers.items():
                    if day_volume_of(a[0], asof) >= 1.0:
                        return f"answer-volume-{t}m"
                for r_tf in stored_day:
                    if day_volume(sym, r_tf, asof) >= 1.0:
                        return f"stored-volume-{r_tf}m"
            except Exception:  # noqa: BLE001 - diagnostics never fail a symbol
                return "unreadable"
            return "unexplained"

        for tf, (rows, frm, checked, tail, seam, deep) in answers.items():
            try:
                # ⛔ (review of #3948) THE ANSWER IS ON THE PROVIDER'S BASIS AS OF NOW; the rows stored before the tail
                # are on the basis of their own read. A split between the two would leave a price cliff inside a
                # series marked complete, and a tail up to `reach_days` old makes that 13 months of splits. Joined only
                # unless the answer holds the stored tail's buckets and opens EVERY one of them elsewhere (`same_basis`).
                if tail is not None and rows and same_basis(tail, rows) is False:
                    bump(tf, "basis")
                    note_basis(tf, sym, tail, rows)
                    log.info("[ffseed-intraday] %s tf=%s not joined: the answer opens none of the stored tail's buckets "
                             "(to %s ET) at its stored open", sym, tf,
                             datetime.fromtimestamp(int(tail[-1]["t"]), ffseed.ET).strftime("%m-%d %H:%M"))
                    continue
                last = last_bar_of_day(rows, asof)
                quiet = False
                if last is None:
                    # no bar of the as-of day: proof only of a quiet session, and only when the answer began on
                    # the stored tail's EARLIER day and holds that day's bars
                    # (DEPTH) ...or, with NOTHING stored (no tail to start on), when a depth request's answer holds
                    # earlier bars: they are the proof that it is this symbol's answer over the range
                    quiet = bool((no_trade or thin) and rows
                                 and ((seam < asof and last_bar_of_day(rows, seam) is not None)
                                      or (deep and seam >= asof)))
                    if not quiet:
                        bump(tf, "empty")
                        why = why_empty(rows, tail)
                        note_empty(tf, why, sym)
                        if why in TAIL_REASONS:
                            note_tail(tf, why, sym, rows, frm, tail, deep)
                        continue
                else:
                    gap = later_trade(tf, last, records)
                    if gap is not None:
                        refuse_short(sym, tf, last, gap)
                        continue
                n = int(store(sym, tf, rows, checked) or 0)
                if not n:
                    bump(tf, "failed")            # the provider answered and nothing reached the store
                    continue
                mark(tf, sym, frm, checked)
                if deep is not None:
                    # asked that far back and stored: a symbol that trades little is not asked that far back again
                    note_depth(sym, tf, deep)
                is_long = tf == derived_base and sym in long_taken
                if is_long:
                    note_long_written(sym)
                if spans_on:
                    # SPANS: the provider's stretch this answer covered, read back from the store (derived ones carry it)
                    got_span = prove_span(sym, tf, frm, checked, rows, short_of(sym, tf))
                    if got_span is not None:
                        base_spans[tf] = got_span
                    if is_long:
                        note_long_depth(sym, tf, got_span)
                bump(tf, "done")
                bump(tf, "rows", n)
                if quiet:
                    bump(tf, "quiet")
                    if not no_trade:
                        bump(tf, "thin")
                state[tf] = "done"
                if tf == derived_base:
                    checked_base = checked
            except Exception as e:  # noqa: BLE001
                log.info("[ffseed-intraday] %s tf=%s failed: %s", sym, tf, type(e).__name__)
                bump(tf, "failed")
        for tf in derived_tfs:
            if not state.get(derived_base):
                bump(tf, "no_base")               # its 15m is not complete: nothing to derive from
                continue
            try:
                # proven AND its base untouched since: nothing to do. A base fetched again in this run
                # is derived again, so the stored bucket stays the resample of the stored base.
                if state[derived_base] == "current" and is_done(tf, sym):
                    bump(tf, "current")
                    continue
                with lock:
                    base_e = led["tfs"][derived_base].get(sym)
                base_from = date.fromisoformat(base_e[1])   # the first day whose 15m this pass refetched
                # the derived rows are as old as the stored 15m they resample: its check instant, this run's or
                # the one its ledger entry recorded; an entry without one (written before 2026-11-22) gets the
                # session's settle instant, which no check of the pass can predate. Never the wall clock: a
                # newer check's seal wins over this write.
                base_checked = (checked_base if checked_base is not None
                                else float(base_e[2]) if len(base_e) > 2 else float(settled_at(asof)))
                # ... unless a later provider check SEALED the 15m (a seal is not a write, so the 15m proof
                # stands): the rows inside that seal are final as of its check, the instant the serve path's
                # own derivation seals the derived series at (bars_fetch._local_tail_repair). Read before
                # the rows are built, as that path does. Without it a 30m / 60m that path rebuilt and sealed
                # at that check could not be rewritten (every row dropped, put_bars 0) and stays unproven.
                base_seal = seal_checked(sym, derived_base)
                if base_seal is not None and base_seal > base_checked:
                    base_checked = base_seal
                if rule_on:
                    # (BARS_DERIVE_FROM_BASE=1) the rows are the stored base's resample as it stands NOW: a seal of the
                    # derived series' own (a provider read of it before the rule) may not drop them
                    own_seal = seal_checked(sym, tf)
                    if own_seal is not None and own_seal > base_checked:
                        base_checked = own_seal
                own_from = first_day(asof, last_ts(sym, tf), reach)
                if own_from is None or own_from < base_from:
                    bump(tf, "behind")            # its tail is on a day whose 15m was not refetched
                    continue
                # the refetched days and no others: nothing after the as-of day is resampled either
                rows = [r for r in derive(sym, tf, onemin.session_start_ts(base_from)) if int(r["t"]) < day_end]
                last = last_bar_of_day(rows, asof)
                quiet = False
                if last is None:
                    # derived from a base that is proven and holds no bar of the as-of day: the same quiet session
                    quiet = bool((no_trade or thin) and rows and day_tail(sym, derived_base, asof) is None)
                    if not quiet:
                        bump(tf, "empty")
                        continue
                else:
                    gap = later_trade(tf, last, records)
                    if gap is not None:
                        refuse_short(sym, tf, last, gap)
                        continue
                n = int(store(sym, tf, rows, base_checked) or 0)
                if not n:
                    bump(tf, "failed")
                    continue
                mark(tf, sym, base_from, base_checked)
                deep_base = deep_days.get(derived_base, 0)
                if sym not in long_taken and deep_base > 0 and base_from <= asof - timedelta(days=deep_base):
                    note_depth(sym, tf, base_from)     # re-derived over the whole range of its base's depth request
                # SPANS: re-derived over its base's refetched days, from a base whose span this pass noted from the
                # first of those days: the base's span is this series' too, once its rows are read back
                b_span, got_span = base_spans.get(derived_base), None
                if (spans_on and b_span is not None and b_span[0] >= day_bounds(base_from)[0]
                        and is_short(sym, tf)):
                    got_span = prove(sym, tf, b_span[0], b_span[1], rows)
                if sym in long_taken:
                    note_long_depth(sym, tf, got_span)
                bump(tf, "done")
                bump(tf, "rows", n)
                if quiet:
                    bump(tf, "quiet")
                    if not no_trade:
                        bump(tf, "thin")
            except Exception as e:  # noqa: BLE001
                log.info("[ffseed-intraday] %s tf=%s failed: %s", sym, tf, type(e).__name__)
                bump(tf, "failed")

    with ThreadPoolExecutor(max_workers=n_workers or workers(), thread_name_prefix="ffseed-intra") as ex:
        list(ex.map(one, syms))
    save_ledger(led)
    if asked_new[0]:
        save_depth(asked)
    if absent_new[0]:
        save_absent(absent)
    stats["secs"] = round(clock() - t0, 1)
    if long_reach:
        log.info("[ffseed-intraday] long ask %s", stats["long"])
    log.info("[ffseed-intraday] pass %s", stats)
    return stats


def quiet_day(asof: date, *, complete: Optional[Callable[[str, str], bool]] = None,
              last_ts: Callable[[str, str], Optional[int]] = None,
              daily_ymd: Callable[[str], Optional[int]] = None) -> Callable[[str], Optional[date]]:
    """`symbol -> the ET day of its last trade`, for a symbol PROVEN quiet on `asof` (module doc), else None: its
    15m (the base every other intraday timeframe is checked against) is proven complete for `asof` and the stored
    15m ends on an earlier day. The daily pack reads this: such a symbol's daily series rightly ends on that day.
    Never for a symbol whose stored DAILY holds a bar of the as-of day (a daily that arrived after the pass is a
    trade the intraday answers did not show: review of #3950)."""
    complete = complete or known_complete(asof)
    last_ts = last_ts or _stored_last_ts
    daily_ymd = daily_ymd or _daily_ymd
    asof_ymd = int(asof.strftime("%Y%m%d"))
    _b, _d, base = tf_roles()

    def day(sym: str) -> Optional[date]:
        try:
            s = str(sym).upper()
            if not complete(s, base):
                return None
            lt = last_ts(s, base)
            if lt is None:
                return None
            d = _et_day(lt)
            if d >= asof:
                return None
            dy = daily_ymd(s)
            return None if (dy is not None and int(dy) >= asof_ymd) else d
        except Exception:  # noqa: BLE001 - unknown is not quiet
            return None

    return day


def run_pass(asof: date, **kw) -> dict:
    return complete_session(asof, **kw)


def status(asof: date) -> dict:
    led = load_ledger(asof)
    return {"enabled": enabled(), "asof": led["asof"], "proved": {tf: len(v) for tf, v in led["tfs"].items()}}


# --------------------------------------------------------------------------------------------
# THE EXTENDED PACKS' POST-MARKET CATCH-UP (once, 2026-12-11)
# --------------------------------------------------------------------------------------------
# The extended-hours packs (`ffseed_eth`) read this store's 5m / 15m (and the 30m / 60m derived from the 15m) back
# `ffseed_eth.depth()` rows a symbol, and the 60m is the hourly resample of the 15m: 1,000 extended hours reach ~63
# sessions back. The nightly pass writes only the as-of session (and the days back to the stored tail), so a post-market
# the store caught short in an older session (a daytime read, a pass from before the quiet-gap rule, the half day's
# 13:00-17:00) stays short in every pack until it ages out: measured 2026-12-11, KKR 12-10 17:00 with 599 shares against
# 20,295, DLR 5m 16:30 missing, TLT / UBER 12-08 16:00, ENSG 11-27 13:00 (the half day). `ffseed_onemin.eth_catchup`
# re-reads the 1m only, five sessions back; it never touches these series.
# ONCE, for the extended packs' own symbols (`ffseed_eth.universe`): per symbol ONE 15m read over the window the 60m
# pack needs and ONE 5m read over the 5m pack's, only the post-market rows written (`onemin.post_market_rows`), the
# 30m / 60m post-market buckets re-derived from the stored 15m (the serve path's one derivation, `_derive`). A symbol
# whose answer is on another price basis than its stored tail (a split the store has not applied yet, `same_basis`) is
# skipped and counted. Paced as the 1m catch-up (`onemin.eth_per_min`, 150/min), resumable (the symbols done are kept in
# <DATA_DIR>/ffseed_eth_catchup.json), bounded by `deadline_s` per run. It runs only after the session's extended packs
# are published (`eth_catchup_due`): its writes void that night's proofs, and the next nightly pass proves them again.
# COST: 2 provider reads a symbol, 3,000 for the 1,500 default symbols (about 20 minutes at 150/min); at most ~1,350
# post-market rows a symbol (64 sessions x 16 at 15m + 8 x 48 at 5m, before the derived 30m / 60m), about 2M rows
# written once for a universe that prints in every post-market minute, far fewer in practice.
# Off: `FFSEED_ETH_CATCHUP=0`.

_ETH_CATCHUP_FILE = "ffseed_eth_catchup.json"
#: extended-session bars of a full day at a timeframe (04:00 to 20:00): what one session holds of a pack's rows
_ETH_PER_SESSION = {"5": 192, "15": 64, "60": 16}


def eth_catchup_enabled() -> bool:
    return os.environ.get("FFSEED_ETH_CATCHUP", "1").strip() != "0"


def eth_catchup_sessions(tf: str, rows: Optional[int] = None) -> int:
    """Sessions back the catch-up reads at provider timeframe `tf`: what the extended pack's `rows` (default its depth)
    reach, plus two (a half day holds fewer). The 15m serves the 60m pack, so it reaches the 60m's window."""
    from api.services import ffseed_eth
    n = int(ffseed_eth.depth() if rows is None else rows)
    per = _ETH_PER_SESSION["60" if tf == "15" else tf]
    return -(-n // per) + 2


def _eth_catchup_path() -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), _ETH_CATCHUP_FILE)


def load_eth_catchup() -> dict:
    try:
        with open(_eth_catchup_path(), encoding="ascii") as f:
            st = json.load(f)
        if isinstance(st, dict) and st.get("v") == 1 and isinstance(st.get("done"), list):
            return st
    except Exception:  # noqa: BLE001
        pass
    return {"v": 1, "asof": None, "done": [], "complete": False}


def save_eth_catchup(st: dict) -> None:
    try:
        tmp = _eth_catchup_path() + ".tmp"
        with open(tmp, "w", encoding="ascii") as f:
            json.dump(st, f, sort_keys=True, separators=(",", ":"))
        os.replace(tmp, _eth_catchup_path())
    except Exception:  # noqa: BLE001
        log.warning("[ffseed-intraday] could not write the extended packs' catch-up state")


def _eth_published_asof() -> Optional[str]:
    """The as-of session of the published extended packs, or None."""
    try:
        from api.services import ffseed_eth
        held = ffseed_eth._held()
        return str((held or {}).get("asof") or "") or None
    except Exception:  # noqa: BLE001
        return None


def eth_catchup_due(now: Optional[datetime] = None, *, published: Callable[[], Optional[str]] = None) -> Optional[date]:
    """The newest session of the catch-up's window when a run is due now, else None: on, the extended packs on and not
    complete, outside the hours the seed loop has other work (a trading day's 04:00 to the build), and only once the
    newest closed session's extended packs are published (the catch-up's writes void that night's proofs)."""
    from api.services import ffseed_eth
    if not (eth_catchup_enabled() and ffseed_eth.enabled()):
        return None
    now = now or datetime.now(ffseed.ET)
    st = load_eth_catchup()
    if st.get("complete"):
        return None
    m = now.hour * 60 + now.minute
    if ffseed.is_trading_day(now.date()) and 4 * 60 <= m < ffseed.BUILD_AFTER_MIN:
        return None
    asof = ffseed.last_closed_session(now, after_min=ffseed.BUILD_AFTER_MIN)
    held = (published or _eth_published_asof)()
    if not held or held < asof.isoformat():
        return None
    return date.fromisoformat(st["asof"]) if st.get("asof") else asof


# ⛔ THE PRICE BASIS, SESSION BY SESSION (review of #4765). A ticker that split inside the window holds its older sessions
# on the OLD basis until the split repair rescales them (split_auto is dry: ~100 such tickers today), while the vendor
# answers every session split-adjusted. Post-market rows of such a session written on the NEW basis beside its old-basis
# regular rows would jump at every close and back at every open, in the store and every pack, and nothing re-reads them.
# Checked against the newest stored rows only, the answer agrees (they are post-split) and passes. So:
#   * a symbol whose LISTED split (`split_known.splits`, the vendor's and FMP's) falls inside the window is skipped;
#   * and each session's post-market is written only when the answer and the store agree on that session's newest
#     regular-session bucket both hold (by its OPEN, which a bucket caught while forming shares with the finished one,
#     within SEAM_OPEN_TOL). A session the store holds no regular bucket of is not written.
#: newest regular-session buckets of a session the check walks back through to find one the store holds
AGREE_LOOKBACK = 12


def _stored_open(sym: str, tf: str, ts: int) -> Optional[float]:
    """The stored open of (sym, tf) at exactly `ts`, or None."""
    try:
        from api.services import bars_sqlite
        rows = bars_sqlite.get_bars_before(sym, tf, 1, int(ts))
    except Exception:  # noqa: BLE001
        return None
    return float(rows[-1][1]) if rows and int(rows[-1][0]) == int(ts) else None


def agreeing_post_market(sym: str, tf: str, answer: list,
                         stored_open: Callable[[str, str, int], Optional[float]] = None) -> Tuple[list, int]:
    """(the post-market rows of `answer` of every session whose newest regular bucket held on both sides opens at the
    stored open, the number of sessions refused). See THE PRICE BASIS, SESSION BY SESSION."""
    rows, _ok, refused = agreeing_sessions(sym, tf, answer, stored_open)
    return rows, len(refused)


def agreeing_sessions(sym: str, tf: str, answer: list,
                      stored_open: Callable[[str, str, int], Optional[float]] = None) -> Tuple[list, set, set]:
    """`agreeing_post_market` with its sessions named: (rows, sessions written, sessions refused)."""
    stored_open = stored_open or _stored_open
    days: Dict[date, list] = {}
    for b in answer or ():
        days.setdefault(_et_day(int(b["t"])), []).append(b)
    out, written, refused = [], set(), set()
    for d in sorted(days):
        rows = days[d]
        pm = onemin.post_market_rows(rows)
        if not pm:
            continue
        close = onemin.rth_close_ts(d)
        open_ts = int(datetime(d.year, d.month, d.day, 9, 30, tzinfo=ffseed.ET).timestamp())
        regular = sorted((b for b in rows if open_ts <= int(b["t"]) < close), key=lambda b: -int(b["t"]))
        agree = False
        for b in regular[:AGREE_LOOKBACK]:
            s_ = stored_open(sym, tf, int(b["t"]))
            if s_ is None:
                continue
            a_ = float(b["o"])
            agree = s_ > 0 and a_ > 0 and abs(a_ - s_) <= SEAM_OPEN_TOL * max(a_, s_)
            break
        if agree:
            out.extend(pm)
            written.add(d)
        else:
            refused.add(d)
    return out, written, refused


def split_in_window(sym: str, frm: date, asof: date, on_error: bool = False) -> bool:
    """A split of `sym` listed effective after `frm` and on or before `asof`: sessions of the window lie on both sides of
    it. The list is `split_known.splits` with FMP's own, the stored FMP answer (`known(sym)["meta"]["splits"]`), beside
    the vendor's (review of #4765: without it only the vendor's local table was read). split_known off, no list, an
    error: `on_error` (False, and the session check still stands; the span re-ask passes True: a list that cannot be read
    is a split, SPANS)."""
    try:
        from api.services import split_known
        meta = split_known.known(sym).get("meta") or {}
        for d, _r in split_known.splits(sym, fmp=meta.get("splits") or ()):
            if frm < date.fromisoformat(str(d)[:10]) <= asof:
                return True
    except Exception:  # noqa: BLE001
        return bool(on_error)
    return False


def eth_catchup(asof: date, symbols: Optional[Iterable[str]] = None, *,
                fetch: Callable[[str, str, date, date], list] = None,
                store: Callable[[str, str, list, float], int] = None,
                derive: Callable[[str, str, int], list] = None,
                stored_open: Callable[[str, str, int], Optional[float]] = None,
                split_listed: Callable[[str, date, date], bool] = None,
                n_workers: Optional[int] = None, deadline: Optional[float] = None,
                clock: Callable[[], float] = time.monotonic, per_min: Optional[float] = None) -> dict:
    """See THE EXTENDED PACKS' POST-MARKET CATCH-UP above. Never raises for a symbol."""
    from api.services import ffseed_eth
    fetch = fetch or _fetch
    store = store or _store
    derive = derive or _derive
    split_listed = split_listed or split_in_window
    st = load_eth_catchup()
    if st.get("asof") != asof.isoformat():
        st = {"v": 1, "asof": asof.isoformat(), "done": [], "complete": False}
    done = set(st["done"])
    syms = list(symbols) if symbols is not None else ffseed_eth.universe(asof)
    todo = [x for x in syms if str(x).upper() not in done]
    frm = {tf: onemin.sessions_back(asof, eth_catchup_sessions(tf)) for tf in ("15", "5")}
    t0 = clock()
    stop_at = t0 + (deadline if deadline is not None else deadline_s())
    stats = {"asof": asof.isoformat(), "from": {k: v.isoformat() for k, v in frm.items()}, "symbols": len(syms),
             "todo": len(todo), "fetched": 0, "rows": {"5": 0, "15": 0, "30": 0, "60": 0}, "basis": 0,
             "sessions_refused": 0, "only_15m": 0, "failed": 0, "not_reached": 0, "secs": 0.0}
    lock = threading.Lock()
    pace = onemin.Pacer(onemin.eth_per_min() if per_min is None else per_min)

    def one(sym):
        if clock() > stop_at:
            with lock:
                stats["not_reached"] += 1
            return
        try:
            if split_listed(sym, min(frm.values()), asof):
                with lock:
                    stats["basis"] += 1
                    done.add(str(sym).upper())             # left as stored, counted: never two bases in a series
                return
            wrote: Dict[str, int] = {}
            refused = 0
            sessions: Dict[str, Tuple[set, set]] = {}
            for tf in ("15", "5"):
                pace.take()
                checked = time.time()
                answer = fetch(sym, tf, frm[tf], asof)
                rows, ok_, no_ = agreeing_sessions(sym, tf, answer, stored_open)
                sessions[tf] = (ok_, no_)
                refused += len(no_)
                wrote[tf] = store(sym, tf, rows, checked) if rows else 0
                if tf == "15" and rows:
                    first = min(int(b["t"]) for b in rows)
                    for d_tf in ("30", "60"):
                        drows = onemin.post_market_rows(derive(sym, d_tf, first))
                        wrote[d_tf] = store(sym, d_tf, drows, checked) if drows else 0
            # (review of #4765) a session whose 15m post-market was written while its 5m was refused: the 15m / 30m / 60m
            # packs hold it whole and the 5m does not (the 5m's own rows on another basis than the store's, or not held)
            split = sorted(sessions["15"][0] & sessions["5"][1])
            if split:
                log.info("[ffseed-intraday] eth catch-up %s: 15m written, 5m refused for %s", sym,
                         ", ".join(d.isoformat() for d in split[:5]))
            with lock:
                stats["fetched"] += 1
                stats["sessions_refused"] += refused
                stats["only_15m"] += len(split)
                for k, v in wrote.items():
                    stats["rows"][k] += int(v or 0)
                done.add(str(sym).upper())
        except Exception as e:  # noqa: BLE001 - one symbol never stops the run; it is asked again next run
            log.info("[ffseed-intraday] eth catch-up %s failed: %s", sym, type(e).__name__)
            with lock:
                stats["failed"] += 1

    with ThreadPoolExecutor(max_workers=n_workers or workers(), thread_name_prefix="ffseed-eth-catchup") as ex:
        list(ex.map(one, todo))
    st["done"] = sorted(done)
    st["complete"] = not stats["not_reached"]        # every symbol asked once (a failure is logged, not chased)
    save_eth_catchup(st)
    stats["complete"] = st["complete"]
    stats["secs"] = round(clock() - t0, 1)
    log.info("[ffseed-intraday] extended packs' post-market catch-up %s", stats)
    return stats

__all__: List[str] = ["complete_session", "known_complete", "run_pass", "enabled", "tf_roles", "settled_at",
                      "gap_end", "cannot_run", "later_trade", "last_bar_of_day", "first_day", "load_ledger",
                      "save_ledger", "status", "quiet_day", "thin_day", "absent_enabled", "load_absent",
                      "save_absent", "proved_absent"]
