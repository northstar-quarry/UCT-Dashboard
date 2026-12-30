"""BARS-API: the W / M rows members are SERVED, published for the seed builder (2026-12-10).

A device holds the whole daily and can build any week or month from it. The server's stored weekly / monthly rows are not
always that (an old vendor value, a correction, a week frozen as its first days), so the nightly seed build ships the rows
that differ (`ffseed_wm_exceptions`). Which rows differ is a question about what members are SERVED, and the store that
serves them is this process's: the worker's W / M rows are its own. So once a session, after the live daily poll has settled
(bars_fetch `_wm_daily_poll_settled`: until then the served rows are not yet the settled ones) and this store's own split pass
is over (`_splits_settling`: a split mended when a chart is served moves no history_rev), the leader writes the newest
`ffseed.WM_TAIL_READ` served rows of every ticker, COMPLETED periods only, as one W and one M pack to R2
(`wm-served/<tf>.ffs`), each ticker with the `history_rev` /api/bars answers for it.

⭐ (2026-12-15) A SERIES THAT ENDED (`ended_on`: halted, acquired, thin; its stored daily's last session is before the
as-of one, and /api/bars answers it from this store, not the delisted branch). Its W / M are NOT the daily resampled:
`bars_fetch._wm_overlay` derives only from a daily that runs into the present (`_wm_daily_source`), so the serve path
answers the STORED W / M rows (`_wm_completed_only`'s corrections behind the daily's period included; the provider's
revalidation then finds no new bar). So the stored rows are published as they are, EVERY period through the one holding
its last session (that period is complete as of it), the ticker marked `ended` with that session. Only rows the serve
path would answer unchanged: a pending `_wm_completed_only` correction (`ended-unsettled`) leaves the ticker out tonight
(the first read writes it). The seed builder proves the daily + exceptions against them (ffseed_wm_exceptions).

⭐ (2026-12-21) WHY A TICKER IS NOT IN THESE PACKS (`LEFT_KEY`, `wm-served/left-out.json`: {asof, W: {ticker: reason},
M: {...}}), written BEFORE the packs of the same session. A ticker left out here has no device W / M (the seed build can
prove nothing of it: its `not-served`), and the build could not say why: on build 20261219T1041Z 65 of the main D pack's
3,585 tickers had no weekly copy for a reason only this process knew (an overlay rule, a row past the grain, a series
that ended with a correction pending). The reason is the one the read itself told (`ffseed.wm_store_read`'s, the
overlay's own `overlay-<rule>`, `ended-unsettled`, `basis-unknown`, `moved`, and since 2026-12-29 `short`: a period that
has ended is stored without days the daily holds, so /api/bars asks the provider first), `no-rows` / `no-completed` / `pre-1970`
where it told none, `error-<Type>` for a row the pack cannot hold; a series that ENDED carries `ended:` first. The seed
build names it beside each main ticker it leaves out (ffseed_wm_exceptions `main`). Best effort: a failed write is
logged and the packs are published all the same.

⭐ (2026-12-30) THE ROWS OF A TICKER LEFT OUT FOR A HOLE IN ITS DAILY (`APART_KEY`, `wm-served/<tf>.left-out.ffs`: a second pack a
timeframe). In build 20261229T0754Z this export had stated nothing of 356 tickers with a whole daily for W and of 728 for M; of
the 42 on the main list 37 for the period IN PROGRESS alone: a session without a trade in it is a hole in the daily
(`overlay-daily-hole`), so the overlay refuses it. Their completed periods are not in doubt, and /api/bars answers them. So the
rows the serve path answers are published apart (`answered`: its own steps, without their writes; the period in progress as
stored). Nothing is claimed of them here: the seed build proves each against its own daily, behind a switch of its own
(ffseed_wm_left_out, FFSEED_WM_LEFT_OUT, off), and nobody else reads this pack. Every other reason stays without rows: a stored
candle past the daily's cannot be its candle, and a series that ended before a correction was written is answered as stored
first and corrected after. Best effort too: whatever goes wrong with it is counted (`apart` in the log line, with the seconds
it took) and costs the two packs above nothing. They wait for it, so it ends after APART_SECS of work, a quarter of an hour with
the pauses; whoever has not had a turn by then is `late`.

⭐ (2026-12-30) BOTH ENDS OF EVERY STORED DAILY (`ENDS_KEY`, `wm-served/daily-ends.json`: {asof, first: {ticker: YYYYMMDD},
last: {ticker: YYYYMMDD}}), written before anything else: two index seeks a ticker. `last` names only the dailies that end
before the session (one that is in `first` alone runs through it). The seed builder holds its own dailies against `first`
(`ffseed_daily_start`): one that starts later lacks days members are served. Best effort, like the reasons.

READ ONLY: no store write, no provider call but the one split list the seed build reads too. Leader only, outside 04:00 to
20:45 ET, busy a third of the time at most. Off: FFSEED_WM=0.
"""
from __future__ import annotations

import json
import logging
import os
import time
from datetime import date, datetime
from typing import Callable, Iterable, List, Optional, Tuple

_log = logging.getLogger(__name__)
KEY = "wm-served/{tf}.ffs"
LEFT_KEY = "wm-served/left-out.json"   # why each ticker of the roster is in no pack (see the header)
ENDS_KEY = "wm-served/daily-ends.json"     # both ends of every stored daily (see the header)
APART_KEY = "wm-served/{tf}.left-out.ffs"  # the rows /api/bars answers of those left out as `ANSWERED` (see the header)
ANSWERED = "overlay-daily-hole"
APART_NAMED = 40                       # the log line names so many a reason
APART_SECS = 300.0
DEEPEST = {"W": 4000, "M": 1200}      # as deep as a view asks (`bars=`): a longer series is read at both depths (`answered`)
READY_MIN = 20 * 60 + 45          # ET: the live daily poll's window has closed, and the split pass begun at 20:00 is over
SPLITS_UNTIL_MIN = 23 * 60 + 30   # ...waited for until then, no longer (the seed build leaves every split ticker in doubt out)
RETRY_S = 30 * 60
_MARK = ".wm_served.json"


def _daily_ends() -> List[Tuple[str, Optional[int]]]:
    """(ticker, its stored daily's newest session) of every stored daily."""
    from api.services import bars_sqlite
    return [(t, bars_sqlite.get_last_ts(t, "D")) for (t,) in bars_sqlite._conn().execute(
        "SELECT DISTINCT ticker FROM series_meta WHERE tf='D' ORDER BY ticker").fetchall()]


def symbols(asof_ymd: int) -> List[str]:
    """The tickers whose stored daily ends on `asof_ymd`."""
    return [t for t, last in _daily_ends() if last == asof_ymd]


def _answered_from_store(sym: str) -> bool:
    """Does /api/bars answer `sym` from the store's live-stock path (routers/bars.serve_family: the provider family,
    under its own name), and not the delisted branch, an alias, an index or another local family? Any doubt: no."""
    try:
        from api.routers import bars as _r
        return _r.serve_family(sym) == (_r.PROVIDER, sym)
    except Exception:  # noqa: BLE001
        return False


def ended_on(sym: str, asof_ymd: int, last: Optional[int] = None) -> Optional[int]:
    """The last session (YYYYMMDD) of `sym`'s stored daily when it ENDED before `asof_ymd` and /api/bars answers it from
    this store (`_answered_from_store`); else None. `last`: the daily's newest session, when already read. Asked after
    this session's daily poll has settled (`due`): a ticker that printed on it holds a row dated `asof_ymd`."""
    if last is None:
        from api.services import bars_sqlite
        last = bars_sqlite.get_last_ts(str(sym).upper(), "D")
    if not last or int(last) >= int(asof_ymd) or not _answered_from_store(str(sym).upper()):
        return None
    return int(last)


def history_rev(sym: str, tf: str, rows: list) -> Optional[int]:
    """The `history_rev` an /api/bars answer of (sym, tf) states now (bar_contract: the one authority)."""
    from api.services import bar_contract
    r = bar_contract.compute(sym, tf, None, rows[-1:], reconcile=False).get("history_rev")
    return int(r) if r is not None and int(r) >= 0 else None


def served(sym: str, tf: str, asof_ymd: int, recent: Optional[frozenset], why: dict) -> Optional[Tuple[list, int]]:
    """(the newest served rows of completed periods, their history_rev), or None."""
    from api.services import bars_fetch as bf, bars_sanitize, ffseed
    before = history_rev(sym, tf, [])
    rows, _raw, derived = ffseed.wm_store_read(sym, tf, ffseed.WM_TAIL_READ, asof_ymd, recent=recent, why=why)
    if not derived:
        return None
    now_in = bf._wm_key_of(tf, asof_ymd)
    done = [b for b in rows if int(b["t"].replace("-", "")) < now_in]
    if not done or done[0]["t"] < "1970":
        k = "pre-1970" if done else "no-completed"          # (a listing inside the period in progress has none yet)
        why[k] = why.get(k, 0) + 1
        return None
    with bars_sanitize.suppress_meta_warm():
        short = bf._wm_short_since(str(sym).upper(), tf, [(int(b["t"].replace("-", "")), *(b[f] for f in "ohlcv")) for b in done],
                                   asof_ymd)
    if short is not None:
        why["short"] = why.get("short", 0) + 1              # the serve path asks the provider before it answers these
        return None
    # ⛔ THE REVISION ON BOTH SIDES OF THE READ: a write between them would stamp the old rows as the new history
    rev = history_rev(sym, tf, done)
    if rev is None or rev != before:
        why["moved"] = why.get("moved", 0) + 1
        return None
    return done, rev


def served_ended(sym: str, tf: str, end_ymd: int, recent: Optional[frozenset], why: dict) -> Optional[Tuple[list, int]]:
    """(the served rows of a series that ENDED on `end_ymd`, every period included, their history_rev), or None. The rows
    the serve path answers: the stored ones, published only when `_wm_completed_only` would correct none of them and
    `_wm_short_since` would not ask the provider first."""
    from api.services import bars_fetch as bf, bars_sanitize, ffseed
    from api.services.massive import to_polygon_symbol
    S = str(sym).upper()
    before = history_rev(sym, tf, [])
    with bars_sanitize.suppress_meta_warm():
        # (wm_store_read's rule: cold corporate-action metadata is trusted only where the split list clears the ticker)
        if ffseed.meta_is_cold(bars_sanitize._meta_cached(S)) and (recent is None or to_polygon_symbol(S).upper() in recent):
            why["basis-unknown"] = why.get("basis-unknown", 0) + 1
            return None
        raw = bf.read_newest(sym, tf, ffseed.WM_TAIL_READ)
        if not raw:
            return None
        if (bf._wm_completed_only(S, tf, raw, int(end_ymd), write=False) is not None
                or bf._wm_short_since(S, tf, raw, int(end_ymd)) is not None):
            why["ended-unsettled"] = why.get("ended-unsettled", 0) + 1
            return None
        rows = bf._fmt_sqlite_bars(raw, tf, sym)
    if not rows or rows[0]["t"] < "1970":
        if rows:
            why["pre-1970"] = why.get("pre-1970", 0) + 1
        return None
    rev = history_rev(sym, tf, rows)
    if rev is None or rev != before:
        why["moved"] = why.get("moved", 0) + 1
        return None
    return rows, rev


def _answer(sym: str, tf: str, n: int) -> list:
    """The rows `/api/bars?bars=n` answers (sym, tf) with from the store now, the period in progress included: the serve
    path's own steps (bars_fetch `_get_bars_body`: the overlay, else the completed periods' corrections, else the rows as
    stored; then BARS_WM_SOURCE; then the serve-time cleaning), asked without their writes. No provider is asked."""
    from api.services import bars_fetch as bf, bars_sanitize, bars_sqlite, wm_source
    S = str(sym).upper()
    with bars_sanitize.suppress_meta_warm():
        rows = bf.read_newest(sym, tf, n)
        if not rows:
            return []
        d_last = bars_sqlite.get_last_ts(S, "D")
        over = bf._wm_overlay(S, tf, rows, n, d_last, write=False)
        rows = over[0] if over is not None else bf._wm_completed_only(S, tf, rows, d_last, write=False) or rows
        if wm_source.mode() == "d" and d_last:
            rows = wm_source.apply(S, tf, rows, d_last, write=False) or rows
        return bf._fmt_sqlite_bars(rows, tf, sym)


def answered(sym: str, tf: str) -> Tuple[Optional[list], object]:
    """(the rows /api/bars answers (sym, tf) with, their history_rev), or (None, why not): "no-rows", "pre-1970", "depth" (the
    page's first depth and the deepest a view asks are cleaned into different rows), "moved" (written meanwhile).
    ⚠ A stored tail behind the daily (`_wm_cold_behind`) makes the page wait for the provider first, whose rows replace the
    newest period: of these rows only the completed ones are its answer then. The seed build ships no period in progress, and
    holds the newest of these rows against the daily."""
    from api.services import ffseed
    before = history_rev(sym, tf, [])
    rows = _answer(sym, tf, ffseed.WM_TAIL_READ)
    if not rows or rows[0]["t"] < "1970":
        return None, "pre-1970" if rows else "no-rows"
    if len(rows) >= ffseed.WM_TAIL_READ and _answer(sym, tf, DEEPEST[tf])[-len(rows):] != rows:
        return None, "depth"
    rev = history_rev(sym, tf, rows)
    return (rows, rev) if rev is not None and rev == before else (None, "moved")


def _told(before: dict, after: dict) -> Optional[str]:
    """The reason a read just told the counter `after` (`before`: its copy from before the read), or None when it told
    none. The overlay's own rule (`overlay-<rule>`, counted beside `overlay`) before anything else."""
    new = sorted(k for k, v in after.items() if v != before.get(k, 0))
    return next((k for k in new if k.startswith("overlay-")), new[0] if new else None)


def _put_ends(asof: date, ends: Iterable[Tuple[str, Optional[int]]], put, rest: Callable[[float], None]) -> List[int]:
    """Write ENDS_KEY from `ends`, [(ticker, its stored daily's newest session)]: [the tickers named, those that end before
    the session] ([0, 0]: not written). Never raises."""
    from api.services import bars_sqlite
    try:
        first, last, ymd, t0 = {}, {}, int(asof.strftime("%Y%m%d")), time.monotonic()
        for n, (t, newest) in enumerate(ends, 1):
            f = bars_sqlite.get_first_ts(t, "D")
            if f is not None:
                first[str(t).upper()] = int(f)
                if newest and int(newest) < ymd:
                    last[str(t).upper()] = int(newest)
            if n % 100 == 0:
                rest(time.monotonic() - t0)
                t0 = time.monotonic()
        body = json.dumps({"asof": asof.isoformat(), "first": first, "last": last}, sort_keys=True,
                          separators=(",", ":")).encode("utf-8")
        if put(ENDS_KEY, body, "application/json"):
            return [len(first), len(last)]
        _log.warning("[wm-served] the dailies' ends were not written (the packs are published without them)")
    except Exception as e:  # noqa: BLE001 - they never cost the packs
        _log.warning("[wm-served] the dailies' ends were not written: %s", type(e).__name__)
    return [0, 0]


def _add_apart(pb, sym: str, tf: str, apart: dict) -> None:
    """Add the rows /api/bars answers of a ticker in no pack to the second pack `pb` (APART_KEY). Never raises."""
    t0 = time.monotonic()
    apart["tried"] += 1
    try:
        rows, said = answered(sym, tf) if apart["secs"] < APART_SECS else (None, "late")
        if rows:
            pb.add_served(sym, rows)
            pb.mark_series_from(sym, said)
    except Exception as e:  # noqa: BLE001 - it is left out here too
        rows, said = None, f"error-{type(e).__name__}"
    if not rows:
        apart["why"].setdefault(said, []).append(f"{str(sym).upper()} {tf}")
    apart["secs"] += time.monotonic() - t0


def _put_apart(more: dict, put, content_type: str) -> dict:
    """Publish the second packs, before the first ones as the reasons are: {tf: what was written}. Never raises."""
    out = {}
    for tf, pb in more.items():
        try:
            data = pb.finish()
            out[tf] = {"symbols": len(pb), "bytes": len(data)}
            if not put(APART_KEY.format(tf=tf), data, content_type):
                out[tf]["error"] = "upload failed"
        except Exception as e:  # noqa: BLE001 - the two packs are published without them
            out[tf] = {"error": type(e).__name__}
    return out


def export(asof: date, *, names: Optional[Iterable[str]] = None, recent=None, put=None,
           rest: Callable[[float], None] = lambda s: time.sleep(max(0.005, min(2.0, 2 * s)))) -> dict:
    """Publish both packs. `rest(seconds the last ticker took)`: between two tickers. Raises when an upload fails."""
    from api.services import data_sync, ffseed, ffseed_format as fmt
    put = put or data_sync.put_bytes
    ymd = int(asof.strftime("%Y%m%d"))
    recent = ffseed.wm_recent_splits(asof) if recent is None else recent
    # (2026-12-29, FFSEED_ROUND_TO_GRAIN) a price past the store's grain at the grain: every row here is one the first answer
    # of a W / M chart holds, so `at_grain` asks the strict rule of each (was `error-OffGrainError`)
    pbs = {tf: fmt.PackBuilder(tf, asof=asof.isoformat(), build=ffseed.build_id(), depth=ffseed.WM_TAIL_READ,
                               to_grain=ffseed.round_to_grain()) for tf in ffseed.WM_TFS}
    more = {tf: fmt.PackBuilder(tf, asof=asof.isoformat(), build=ffseed.build_id(), depth=ffseed.WM_TAIL_READ,
                                to_grain=ffseed.round_to_grain()) for tf in ffseed.WM_TFS}       # (APART_KEY)
    apart: dict = {"tried": 0, "secs": 0.0, "why": {}}
    stats: dict = {"asof": asof.isoformat(), "failed": 0, "why": {}, "ended": 0}
    left: dict = {tf: {} for tf in ffseed.WM_TFS}           # {tf: {ticker: why it is in no pack}} (LEFT_KEY)
    if names is not None:
        from api.services import bars_sqlite
        ends = [(s, bars_sqlite.get_last_ts(str(s).upper(), "D")) for s in names]
        roster = [(s, ended_on(s, ymd, last)) for s, last in ends]
    else:                                                   # every daily ending on the session, then every one that ENDED
        ends = _daily_ends()
        roster = [(t, None) for t, last in ends if last == ymd]
        roster += [(t, e) for t, last in ends if last and (e := ended_on(t, ymd, last)) is not None]
    stats["daily_ends"] = _put_ends(asof, ends, put, rest)
    for sym, end in roster:
        t0 = time.monotonic()
        stats["ended"] += end is not None
        for tf, pb in pbs.items():
            told = dict(stats["why"])
            try:
                got = (served(sym, tf, ymd, recent, stats["why"]) if end is None
                       else served_ended(sym, tf, end, recent, stats["why"]))
                if got is not None:
                    if end is not None:                     # (first: a mark on a ticker not added is never written)
                        pb.mark_ended(sym, fmt._day_seconds(f"{str(end)[:4]}-{str(end)[4:6]}-{str(end)[6:]}"))
                    pb.add_served(sym, got[0])
                    pb.mark_series_from(sym, got[1])
                else:
                    why = _told(told, stats["why"]) or "no-rows"
                    left[tf][str(sym).upper()] = ("ended:" if end is not None else "") + why
                    if why == ANSWERED:
                        _add_apart(more[tf], sym, tf, apart)
            except Exception as e:  # noqa: BLE001 - one ticker never ends the night; it is left out
                stats["failed"] += 1
                left[tf][str(sym).upper()] = ("ended:" if end is not None else "") + f"error-{type(e).__name__}"
                _log.warning("[wm-served] %s %s: %s", sym, tf, type(e).__name__)
        rest(time.monotonic() - t0)
    # BEFORE the packs: whoever reads a pack of this session finds the reasons of this session (the reader checks `asof`)
    try:
        body = json.dumps({"asof": asof.isoformat(), **left}, sort_keys=True, separators=(",", ":")).encode("utf-8")
        if not put(LEFT_KEY, body, "application/json"):
            _log.warning("[wm-served] the left-out reasons were not written (the packs are published without them)")
    except Exception as e:  # noqa: BLE001 - the reasons never cost the packs
        _log.warning("[wm-served] the left-out reasons were not written: %s", type(e).__name__)
    stats["apart"] = {"tried": apart["tried"], "secs": round(apart["secs"], 1),
                      "why": {k: {"n": len(v), "names": v[:APART_NAMED]} for k, v in sorted(apart["why"].items())},
                      **_put_apart(more, put, ffseed.CONTENT_TYPE)}
    for tf, pb in pbs.items():
        data = pb.finish()
        stats[tf] = {"symbols": len(pb), "bytes": len(data), "left": len(left[tf])}
        if pb.grained:                                      # {ticker: its rows that changed}, the first 40 named
            stats[tf]["grained"] = {"series": len(pb.grained), "most": round(max(m for _n, m in pb.grained.values()), 7),
                                    "names": {s: pb.grained[s][0] for s in sorted(pb.grained)[:40]}}
        if not put(KEY.format(tf=tf), data, ffseed.CONTENT_TYPE):
            raise RuntimeError(f"upload failed: {tf}")
    _log.warning("[wm-served] %s", json.dumps(stats, sort_keys=True))
    return stats


def _mark_path() -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), _MARK)


def _done(asof: date) -> bool:
    try:
        with open(_mark_path(), encoding="ascii") as f:
            return json.load(f).get("asof") == asof.isoformat()
    except (OSError, ValueError):
        return False


def _splits_settling(now: datetime) -> bool:
    """Is this store's split pass (split_auto, from 20:00 ET; none where that is off or absent) still to come or at work?"""
    if not READY_MIN <= now.hour * 60 + now.minute < SPLITS_UNTIL_MIN:
        return False
    try:
        from api.services import split_auto
        return split_auto.mode() == "on" and bool(split_auto._status.get("running") or split_auto.due(now))
    except Exception:  # noqa: BLE001 - no such pass here
        return False


def due(now: datetime) -> Optional[date]:
    """The session to publish now (ET), or None: in the day's trading hours, already done, the daily not yet settled, or
    this store's split pass not over."""
    from api.services import bars_fetch as bf, ffseed
    m = now.hour * 60 + now.minute
    if not ffseed.wm_exceptions_enabled() or (ffseed.is_trading_day(now.date()) and 240 <= m < READY_MIN):
        return None
    asof = ffseed.last_closed_session(now, after_min=READY_MIN)
    return None if _done(asof) or not bf._wm_daily_poll_settled(now) or _splits_settling(now) else asof


def tick(now: datetime, seen: dict) -> bool:
    """One minute of the loop. `seen`: its memory (a failure waits RETRY_S)."""
    if time.monotonic() < seen.get("not_before", -1.0):
        return False
    asof = due(now)
    if asof is None:
        return False
    seen["not_before"] = time.monotonic() + RETRY_S
    export(asof)
    tmp = f"{_mark_path()}.tmp.{os.getpid()}"
    with open(tmp, "w", encoding="ascii") as f:
        json.dump({"asof": asof.isoformat()}, f)
    os.replace(tmp, _mark_path())
    return True


def start_nightly_loop() -> bool:
    """bars-api's leader (api/bars_api_main.py)."""
    from api.services import bars_api_roles, bars_cpu_pin, ffseed
    if not ffseed.wm_exceptions_enabled() or bars_api_roles.role() == "follower":
        return False

    def _loop():
        seen: dict = {}
        while True:
            time.sleep(60)
            try:
                tick(datetime.now(ffseed.ET), seen)
            except Exception as e:  # noqa: BLE001
                _log.warning("[wm-served] failed: %s: %s", type(e).__name__, e)
    bars_cpu_pin.background_thread(_loop, "wm-served-nightly").start()
    return True
