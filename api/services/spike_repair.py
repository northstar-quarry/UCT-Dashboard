"""THE STORED-BAR SPIKE REPAIR: a vendor bar whose wick came from a print TradingView (and our live fold) never counts
(2026-11-26, the spike probe).

The vendor's own aggregates count derivatively priced (10), sold out of sequence (32/33) and contingent (52/53) prints
toward a bar's high/low (SPY 2025-12-22 15:00 low, 2026-08-28 15:00 high; RDDT 2024-05-20 13:30 low, trades reported
four hours late). The live fold now pins them out (`trade_conditions._HL_PINNED`), but a STORED bar is the vendor's,
and re-reading the vendor (the settle) returns the same wick. Only the bar's trades can repair it, so the repair is
TARGETED:

  * FLAG a stored bar (of the extended session: an overnight bar is neither judged nor counted) only when its high reaches above max(open, close), or its low below min(open, close), by MORE
    than max(3 x that ET day's median bar range for the same timeframe, 0.3% of the price) (coordinator's rule);
  * RE-AGGREGATE a flagged bar's high/low from the vendor's trades of its bucket with the live fold's rule
    (`trade_conditions.classify3`, the pinned codes included), clamped to its own open/close;
  * REPLACE only the FLAGGED side (the high, the low, or both) and only when that differs; open, close, volume and an
    unflagged extreme stay the vendor's. One write per series (one history_rev bump when the day is held history).

Where the day holds 5m, the base rows are repaired (1m too, where held) and the day's 15m/30m/60m are re-derived by the
caller's `rederive` (the settle's own, material rows only); a day without 5m (older history) repairs its 15m and
re-derives 30m/60m from it. No statistical filter: an extreme that every eligible trade supports is a real move and
stays (TradingView's pre-market bad-tick filter is a documented definition difference, as is the same-timestamp tie).

WHEN. Inside the settle (`bars_live_store.settle_pass`, today, every covered ticker) and as a one-off backfill of the
last HISTORY_DAYS trading days, newest first, one day per settle-loop turn after the close; both under the settle's
share of the vendor budget. A finished day is kept in bars.db (`spike_repair_done`).
"""
from __future__ import annotations

import logging
import statistics
import time
from datetime import date, datetime, timedelta
from typing import Callable, Optional
from zoneinfo import ZoneInfo

from api.services import pass_beat

#: at work, on disk, once per ticker (`pass_beat`): what a process of its own can see
BEAT_FILE = pass_beat.file("spike_repair")

_log = logging.getLogger(__name__)
_ET = ZoneInfo("America/New_York")
FLAG_RANGE_MULT = 3.0
FLAG_PRICE_PCT = 0.003
HISTORY_DAYS = 30                          # trading days the one-off backfill reaches back
#: Of the newest WHOLE_DAYS sessions, one marked repaired over fewer tickers than this share of those covered now is not.
#: (2026-12-10: a deploy cut the settle; the pass that resumed it repaired the tickers still to go, and marked the day.)
WHOLE_DAYS, WHOLE_SHARE = 3, 0.8
_DDL = ("CREATE TABLE IF NOT EXISTS spike_repair_done ("
        "ymd INTEGER PRIMARY KEY, saved_at REAL NOT NULL, tickers INTEGER NOT NULL, flagged INTEGER NOT NULL, "
        "replaced INTEGER NOT NULL)")


#: ⭐ THE REPAIRED KEYS (2026-11-29): every row this module replaced, with its ET day, so a later vendor reconcile
#: (`reseal_backfill._assess`) exempts EXACTLY these and never writes the vendor's wick back over a repair. Recorded
#: BEFORE the repair's write (review of #3338, F1): a crash between the two leaves a key recorded over the vendor's own
#: row (harmless: the reconcile finds nothing to replace there), never a repaired row unrecorded.
_KEYS_DDL = ("CREATE TABLE IF NOT EXISTS spike_repaired_keys (ticker TEXT NOT NULL, tf TEXT NOT NULL, ts INTEGER NOT NULL, "
             "ymd INTEGER NOT NULL, at REAL NOT NULL, PRIMARY KEY (ticker, tf, ts)) WITHOUT ROWID")
#: the days repaired BEFORE the keys were recorded (F3): snapshotted from `spike_repair_done` once, when the keys table is
#: first made; the reconcile's inside-the-range fallback applies on exactly these days.
_LEGACY_DDL = "CREATE TABLE IF NOT EXISTS spike_repair_legacy_days (ymd INTEGER PRIMARY KEY) WITHOUT ROWID"


def _et_ymd(t) -> int:
    return int(datetime.fromtimestamp(int(t), _ET).strftime("%Y%m%d"))


def _ensure_keys(c) -> None:
    """The keys table, and (the first time it is made) the legacy-days snapshot. On the caller's connection, in its
    transaction."""
    made = c.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='spike_repaired_keys'").fetchone()
    c.execute(_KEYS_DDL)
    c.execute(_LEGACY_DDL)
    if not made:
        try:
            c.execute("INSERT OR IGNORE INTO spike_repair_legacy_days(ymd) "
                      "SELECT ymd FROM spike_repair_done WHERE replaced > 0")
        except Exception:  # noqa: BLE001 - no done table yet: no legacy day
            pass


def record_keys(sym: str, tf: str, keys, at: float) -> None:
    from api.services import bars_sqlite
    keys = sorted({int(k) for k in keys})
    if not keys:
        return
    with bars_sqlite._WRITE_LOCK:
        c = bars_sqlite._conn()
        _ensure_keys(c)
        c.executemany("INSERT OR REPLACE INTO spike_repaired_keys(ticker, tf, ts, ymd, at) VALUES (?, ?, ?, ?, ?)",
                      [(sym.upper(), str(tf), k, _et_ymd(k), float(at)) for k in keys])
        c.commit()


def forget_keys(sym: str, tf: str, keys) -> int:
    """Take `keys` out of the record (an undo: `bars_own_wicks`). How many were in it."""
    from api.services import bars_sqlite
    keys, n = sorted({int(k) for k in keys}), 0
    if not keys:
        return 0
    with bars_sqlite._WRITE_LOCK:
        c = bars_sqlite._conn()
        _ensure_keys(c)
        for k in keys:
            n += c.execute("DELETE FROM spike_repaired_keys WHERE ticker=? AND tf=? AND ts=?",
                           (sym.upper(), str(tf), k)).rowcount
        c.commit()
    return n


def repaired_keys(sym: str, tf: str, lo: int, hi: int) -> set:
    """The keys of (sym, tf) in [lo, hi) this module replaced. READ-ONLY."""
    from api.services import bars_sqlite
    try:
        return {int(r[0]) for r in bars_sqlite._conn().execute(
            "SELECT ts FROM spike_repaired_keys WHERE ticker=? AND tf=? AND ts>=? AND ts<?",
            (sym.upper(), str(tf), int(lo), int(hi))).fetchall()}
    except Exception:  # noqa: BLE001 - no table yet
        return set()


def unrecorded_repair_days() -> set:
    """ET days (yyyymmdd) repaired BEFORE the keys were recorded (F3): the snapshot taken when the keys table was made;
    with no keys table yet, every day the backfill marked done with replacements. READ-ONLY."""
    from api.services import bars_sqlite
    c = bars_sqlite._conn()
    try:
        made = c.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='spike_repair_legacy_days'").fetchone()
        if made:
            return {int(r[0]) for r in c.execute("SELECT ymd FROM spike_repair_legacy_days").fetchall()}
        return {int(r[0]) for r in c.execute("SELECT ymd FROM spike_repair_done WHERE replaced > 0").fetchall()}
    except Exception:  # noqa: BLE001 - no table yet
        return set()


def flag_threshold(median_range: float, o: float, c: float) -> float:
    """How far past what it is judged against an extreme must reach to be a spike: max(FLAG_RANGE_MULT x the median bar
    range, FLAG_PRICE_PCT x the price (the body's middle)). The one definition (`flag_sides`, and the derived-bar
    rule's base guard `bars_fetch._derive_guard`)."""
    return max(FLAG_RANGE_MULT * float(median_range), FLAG_PRICE_PCT * (float(o) + float(c)) / 2.0)


def flag_sides(rows) -> list:
    """[(row, high_flagged, low_flagged)] for the rows (ts, o, h, l, c, v) of ONE ET day and ONE timeframe whose wick
    beyond the body exceeds max(FLAG_RANGE_MULT x the day's median bar range, FLAG_PRICE_PCT x the price)."""
    good = [r for r in rows if None not in r[1:5]]
    if not good:
        return []
    med = statistics.median(float(r[2]) - float(r[3]) for r in good)
    out = []
    for r in good:
        o, h, l, c = (float(x) for x in r[1:5])
        thr = flag_threshold(med, o, c)
        up, dn = h - max(o, c) > thr, min(o, c) - l > thr
        if up or dn:
            out.append((r, up, dn))
    return out


def flag(rows) -> list:
    """The flagged rows of `flag_sides`."""
    return [r for r, _up, _dn in flag_sides(rows)]


def minute_extremes(pages) -> dict[int, tuple[float, float]]:
    """{minute start (unix s): (high, low)} of the prints whose conditions update high/low (`trade_conditions.classify3`,
    the live fold's rule, the pinned codes included), page by page: only per-minute extremes are kept, never the trades.
    A minute with no qualifying print is absent. A page that raises propagates."""
    from api.services.trade_conditions import classify3
    mins: dict[int, tuple[float, float]] = {}
    for page in pages:
        for t in page:
            try:
                p = float(t["price"])
                ts_ns = int(t.get("sip_timestamp") or t.get("participant_timestamp"))
                m = ts_ns // 1_000_000_000 // 60 * 60
            except (TypeError, ValueError, KeyError):
                continue
            hl_ok, _last_ok, _vol_ok = classify3(t.get("conditions"), ts_ms=ts_ns // 1_000_000)
            if not hl_ok:
                continue
            hi_lo = mins.get(m)
            mins[m] = (p, p) if hi_lo is None else (max(hi_lo[0], p), min(hi_lo[1], p))
        page = None
    return mins


def window_hl(mins: dict, lo: int, hi: int) -> Optional[tuple[float, float]]:
    """(high, low) over the minutes of `minute_extremes` in [lo, hi); None when none qualifies."""
    got = [v for m, v in mins.items() if lo <= m < hi]
    return (max(v[0] for v in got), min(v[1] for v in got)) if got else None


def reaggregate_hl(pages) -> Optional[tuple[float, float]]:
    """(high, low) of all the qualifying prints in `pages` (see `minute_extremes`); None when no print qualifies."""
    return window_hl(minute_extremes(pages), 0, 1 << 62)


def _day_rows(sym: str, tf: str, lo: int, hi: int) -> list:
    """The stored bars of one ET day that a chart of it draws: a US-listed name's of the EXTENDED session only. ⛔ Since
    2026-12-07 the calendar day also holds bars of two overnight sessions. They are quiet, so counted in they shrink the
    day's median range, and ordinary daytime wicks are flagged and read from the vendor for nothing."""
    from api.services import bars_sqlite, extended_session as ext
    rows = bars_sqlite._conn().execute(
        "SELECT ts, o, h, l, c, v FROM ohlcv WHERE ticker=? AND tf=? AND ts>=? AND ts<? ORDER BY ts",
        (sym.upper(), tf, int(lo), int(hi))).fetchall()
    return [r for r in rows if ext.inside(r[0])] if ext.applies(sym) else rows


def repair_day(sym: str, d: date, take: Callable[[], None], checked_at: Optional[float] = None,
               rederive: Optional[Callable] = None, trade_pages: Optional[Callable] = None) -> dict:
    """Flag and repair `sym`'s stored bars of ET day `d` (see the module doc). {"flagged", "replaced"}. Raises on a
    provider failure (nothing of that ticker is written then)."""
    from api.services import bars_sqlite
    if trade_pages is None:
        from api.services.halfday_gap import trade_pages
    day_lo = int(datetime(d.year, d.month, d.day, tzinfo=_ET).timestamp())
    day_hi = int((datetime(d.year, d.month, d.day, tzinfo=_ET) + timedelta(days=1)).timestamp())
    held = {tf: _day_rows(sym, tf, day_lo, day_hi) for tf in ("1", "5", "15")}
    tfs = [tf for tf in ("1", "5") if held[tf]] if held["5"] else (["15"] if held["15"] else [])
    flagged = replaced = skipped = 0
    plan: dict[str, list] = {}
    # One read per bucket: on a day holding 5m a spike flags its 1m AND its 5m bar, so both are judged from ONE read of
    # the 5m bucket (its per-minute extremes; #2825 review). A 15m-only day reads the 15m bucket.
    read = 900 if tfs == ["15"] else 300
    reads: dict[int, dict] = {}
    for tf in tfs:
        step = int(tf) * 60
        for r, up, dn in flag_sides(held[tf]):
            flagged += 1
            t0 = int(r[0])
            b0 = t0 // read * read
            if b0 not in reads:
                reads[b0] = minute_extremes(trade_pages(sym, b0, b0 + read, take))
            hl = window_hl(reads[b0], t0, t0 + step)
            if hl is None:
                continue
            o, h, l, c, v = (float(r[1]), float(r[2]), float(r[3]), float(r[4]), r[5])
            if not overlaps_body(hl, o, c):
                skipped += 1                              # the trades are on another scale (a split since): never written
                continue
            # only the FLAGGED side moves: the other extreme stays the vendor's
            nh = max(hl[0], o, c) if up else h
            nl = min(hl[1], o, c) if dn else l
            if round(nh, 4) == round(h, 4) and round(nl, 4) == round(l, 4):
                continue
            plan.setdefault(tf, []).append({"t": t0, "o": o, "h": nh, "l": nl, "c": c, "v": v})
    at = time.time() if checked_at is None else float(checked_at)
    for tf, rows in plan.items():
        record_keys(sym, tf, [r["t"] for r in rows], at)       # BEFORE the write (F1)
        bars_sqlite.put_bars(sym, tf, rows, checked_at=at)
        replaced += len(rows)
    if plan and rederive is not None:
        rederive(sym, day_lo, day_hi, at)
    out = {"flagged": flagged, "replaced": replaced}
    if skipped:
        out["off_scale"] = skipped
        _log.info("[spike-repair] %s %s: %d flagged bar(s) whose trades do not overlap the body, left as stored",
                  sym, d, skipped)
    return out


#: (review of #4744) slack of `overlaps_body`: rounding of the stored prices, never a scale. Relative, and absolute for
#: the 4 decimals prices are stored to (review of #4754: a doji under ~$0.05 read off_scale from rounding alone)
BODY_OVERLAP_TOL = 0.001
BODY_OVERLAP_ABS = 0.00005


def overlaps_body(hl: tuple, o: float, c: float) -> bool:
    """The bar's re-aggregated trades (high, low) overlap its stored body [min(o, c), max(o, c)].

    WHY (review of #4744). The repair compares a STORED bar with the vendor's RAW trades. Once a split has rescaled the
    stored day, the trades are on the old scale: a forward split's trades lie far ABOVE the body (a huge false high),
    a reverse split's far BELOW it (real wicks cut to the body). A bar's open and close are among its own trades, so
    real trades always reach its body; trades that do not are on another scale, and the bar is left as stored. Chosen
    over "skip names with a split since that day": it needs no split list (which can lag, or miss one), costs nothing,
    and covers any rescaling of the stored rows; a ratio near 1 (a small stock dividend) that still overlaps moves a
    wick by that ratio at most, against a flag threshold of 3 x the day's median range."""
    hi, lo = float(hl[0]), float(hl[1])
    blo, bhi = min(o, c), max(o, c)
    return (hi >= blo * (1 - BODY_OVERLAP_TOL) - BODY_OVERLAP_ABS
            and lo <= bhi * (1 + BODY_OVERLAP_TOL) + BODY_OVERLAP_ABS)


def run_day(d: date, tickers: list[str], take: Callable[[], None], rederive: Optional[Callable] = None,
            checked_at: Optional[float] = None, stop: Optional[Callable[[], bool]] = None) -> dict:
    """`repair_day` for every ticker; counts flagged / replaced / failed. `stop()` true ends it, the day not marked."""
    counts = {"tickers": len(tickers), "flagged": 0, "replaced": 0, "failed": 0}
    # (review of #4744, LOW) A RESUME POINT: the names a cut run of this day already repaired are not asked again, so a
    # night of deploys no longer starts every run from A and leaves the end of the alphabet out. Kept in bars.db
    # (`spike_repair_progress`), flushed every PROGRESS_FLUSH names and when the run ends; cleared once the day is marked.
    done = progress(d)
    if done:
        counts["resumed_skipped"] = sum(1 for s_ in tickers if str(s_).upper() in done)
    buf: list = []
    for i, sym in enumerate(tickers):
        if str(sym).upper() in done:
            continue
        if stop is not None and stop():
            _progress_add(d, buf)
            counts["stopped_after"] = i
            _log.info("[spike-repair] %s stopped, to run again: %s", d, counts)
            return counts
        pass_beat.beat(BEAT_FILE)
        try:
            got = repair_day(sym, d, take, checked_at=checked_at, rederive=rederive)
            counts["flagged"] += got["flagged"]
            counts["replaced"] += got["replaced"]
            buf.append(str(sym).upper())
            if len(buf) >= PROGRESS_FLUSH:
                _progress_add(d, buf)
                buf = []
        except Exception as e:  # noqa: BLE001 - one ticker's failure leaves its rows as they are
            counts["failed"] += 1
            from api.services.log_redaction import redact
            _log.debug("[spike-repair] %s %s failed: %s", sym, d, redact(str(e)))
    _progress_add(d, buf)
    # the day counts as repaired (the backfill never re-reads it) unless more than max(5, 1%) of the reads failed;
    # the settle's same-day run marks today so (#2825 review), as the backfill marks a past day
    if counts["failed"] <= max(5, len(tickers) // 100):
        mark_done(d, counts)
        _progress_clear(d)
        # (2026-12-11) the day's repaired rows to R2, for the worker and its device packs (`spike_share`; never raises)
        from api.services import spike_share
        spike_share.publish_day(d)
    _log.info("[spike-repair] %s: %s", d, counts)
    return counts


# ── the one-off backfill's per-day ledger (bars.db) ──────────────────────────────────────────────────────────────

def _marks() -> dict:
    """{day marked repaired: over how many tickers}."""
    from api.services import bars_sqlite
    try:
        return {int(r[0]): int(r[1]) for r in bars_sqlite._conn().execute(
            "SELECT ymd, tickers FROM spike_repair_done").fetchall()}
    except Exception:  # noqa: BLE001 - no table yet
        return {}


def done_days() -> set[int]:
    return set(_marks())


PROGRESS_FLUSH = 25
_PROGRESS_DDL = ("CREATE TABLE IF NOT EXISTS spike_repair_progress (ymd INTEGER NOT NULL, ticker TEXT NOT NULL, "
                 "PRIMARY KEY (ymd, ticker)) WITHOUT ROWID")


def progress(d: date) -> set:
    """The names a cut run of day `d` already repaired (`run_day`'s resume point); empty when none or unreadable."""
    from api.services import bars_sqlite
    try:
        return {str(r[0]) for r in bars_sqlite._conn().execute(
            "SELECT ticker FROM spike_repair_progress WHERE ymd=?", (int(d.strftime("%Y%m%d")),)).fetchall()}
    except Exception:  # noqa: BLE001 - no table yet
        return set()


def _progress_add(d: date, syms: list) -> None:
    if not syms:
        return
    from api.services import bars_sqlite
    try:
        with bars_sqlite._WRITE_LOCK:
            c = bars_sqlite._conn()
            c.execute(_PROGRESS_DDL)
            ymd = int(d.strftime("%Y%m%d"))
            c.executemany("INSERT OR IGNORE INTO spike_repair_progress(ymd, ticker) VALUES (?, ?)",
                          [(ymd, s_) for s_ in syms])
            c.commit()
    except Exception as e:  # noqa: BLE001 - a lost resume point only costs a re-read
        _log.debug("[spike-repair] progress not saved: %s", e)


def _progress_clear(d: date) -> None:
    """The marked day's resume point, and every one older than the backfill can still reach (`pending_days`' horizon,
    review of #4754): a day cut there and never finished would otherwise keep its rows for good."""
    from api.services import bars_sqlite
    horizon = int((d - timedelta(days=HISTORY_DAYS * 2 + 14)).strftime("%Y%m%d"))
    try:
        with bars_sqlite._WRITE_LOCK:
            c = bars_sqlite._conn()
            c.execute(_PROGRESS_DDL)
            c.execute("DELETE FROM spike_repair_progress WHERE ymd=? OR ymd<?", (int(d.strftime("%Y%m%d")), horizon))
            c.commit()
    except Exception as e:  # noqa: BLE001
        _log.debug("[spike-repair] progress not cleared: %s", e)


def mark_done(d: date, counts: dict) -> None:
    from api.services import bars_sqlite
    with bars_sqlite._WRITE_LOCK:
        c = bars_sqlite._conn()
        c.execute(_DDL)
        c.execute("INSERT OR REPLACE INTO spike_repair_done(ymd, saved_at, tickers, flagged, replaced) "
                  "VALUES (?, ?, ?, ?, ?)", (int(d.strftime("%Y%m%d")), time.time(), int(counts.get("tickers", 0)),
                                             int(counts.get("flagged", 0)), int(counts.get("replaced", 0))))
        c.commit()


def pending_days(today: date, days: int = HISTORY_DAYS, covered: int = 0) -> list[date]:
    """The last `days` trading days before `today` not yet repaired, newest first; `covered` tickers are covered now
    (WHOLE_SHARE)."""
    from api.services import session_calendar as _sc
    done = _marks()
    out, seen, d = [], 0, today - timedelta(days=1)
    while seen < days and d > today - timedelta(days=days * 2 + 14):
        if _sc.is_trading_day(d):
            seen += 1
            had = done.get(int(d.strftime("%Y%m%d")))
            if had is None or (seen <= WHOLE_DAYS and had < WHOLE_SHARE * covered):
                out.append(d)
        d -= timedelta(days=1)
    return out
