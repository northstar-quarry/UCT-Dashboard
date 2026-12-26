"""THE FALLBACK VENDOR'S ODD-LOT BARS, REMOVED (2026-12-19): stored intraday bars Massive never printed.

WHY. Until #4511 (merged 2026-12-10 05:19Z; live on bars-api from its 05:54Z deploy, on the worker from its 12:58Z one)
a fallback vendor (Yahoo / FMP) answered when Massive did not, and for thin names it made bars of ODD-LOT prints
(Massive trade condition 37, which sets no price, so Massive holds no bar there) or at prices that never traded, volume
0 or 1. Both stores still hold them, from ~June through 2026-12-09, and the device packs are built from the worker's:
LLDR 60m 146 of its 187 pack rows are bars Massive does not hold (124 of zero volume), EMDV 60m 139 of 181, BRAZ 5m 74 of
291 (BRAZ 09-16 09:45 c 32.3851: never traded that day). `bars_vendor_check` only COUNTS them (`odd_lots`), and
`bars_night_fill` only inserts.

THE RULE. An intraday row (1m / 5m / 15m / 30m / 60m; never D / W / M) is REMOVED only when ALL of these hold:
  1. it is keyed before the tier's CUTOFF (BARS_JUNK_REMOVE_BEFORE; default: bars-api 2026-12-10T06:30Z, worker
     2026-12-10T13:30Z: #4511's first deploy on each, read from Railway's deployment list, plus a margin), inside the
     extended session (04:00-20:00 ET), within the last DAYS (BARS_JUNK_REMOVE_DAYS, 240) before it;
  2. Massive was ASKED for that span and ANSWERED, proven complete (`bars_night_fill.read_proven`: every page status OK,
     every page read; a non-empty answer), and holds NO BAR in that bucket: its own 1m for the 1m, its own 5m for the
     5m, and the 15m / 30m / 60m made from that 5m as the store makes them (`bars_vendor_check._made`). A bar Massive
     holds is never touched here (the vendor check and the precision passes own it);
  3. MASSIVE IS PROVEN TO COVER THE BUCKET (review of #5449), one of two independent ways:
       a. BRACKET: Massive holds a bar starting within COVER (BARS_JUNK_REMOVE_COVER_MIN, 120) minutes BEFORE the
          bucket and one within COVER minutes AFTER its end, the same ET day, and the day is on Massive's basis (4);
       b. COMPLETE DAY: the day's tape (Massive `/v3/trades` over the whole ET date, every page OK and read) is the
          whole day's trading: its volume-eligible prints (`classify3`, decimal sizes) add up to the volume of
          Massive's DAILY bar (`/v2/aggs/.../range/1/day`, a separate product, read once per ticker; the daily counts
          every eligible print of the date, the overnight and after-20:00 ones too, so the tape is read over exactly
          that scope) within COMPLETE_TOL_SHARES / COMPLETE_TOL_SHARE. Measured 2026-12-19 on 12 thin and liquid
          days: equal to the share, every one. (Massive's INTRADAY bars do NOT add up to the daily: they leave odd
          lots out, AAPL 10-05 by 28%; so the tape, not the bars, is what is summed.) On a complete day the tape
          settles the bucket even inside hours of Massive's silence, and a `vol` row also needs a bucket in which no
          print sets a price.
     Neither proven (a gap of Massive's own with no complete day: an outage, where the fallback's bars may be the
     only real ones; a daily bar absent; a tape that does not add up): KEPT. A daily read that fails or is unclear
     leaves the ticker whole (retried);
  4. THE DAY IS NOT OFF MASSIVE'S BASIS: a day whose stored rows Massive also holds (any timeframe) DISAGREE with it
     (`bars_night_fill.agrees`: 9 in 10 closes within 0.5%) is kept whole; the series agreeing overall is not enough
     (a renamed or reused symbol's older slice can be another issuer's). A day sharing no bar is judged only by (3b);
  5. and one of:
       * `vol`        its volume is 0 or 1 (no exchange bar is: an odd lot sets no price);
       * `unprinted`  the day's tape has prints within COVER minutes on BOTH sides of the bucket (or the day is
                      complete), and NOT ONE print inside it sets a price (`trade_conditions.classify3`: odd lots,
                      condition 37, set neither the last nor the high / low);
       * `off_range`  as above, and one of its o / h / l / c lies outside every print of that day (any condition): a
                      price that never traded.
  PROVEN BY THE ROW ITSELF (2026-12-20, bars-api's first dry night: A, a liquid name, two eras of junk), removed with
  no tape and no coverage proof, (2) and (4) still holding:
       * `fill`     volume EXACTLY 0, o = h = l = c, at the previous stored row's close: the forward-fill signature
                    (Yahoo's extended hours, June-August 2026); a volume-1 row, or one whose price moved, goes the
                    tape's way;
       * `shifted`  a copy of Massive's bar at `shifted_key(ts)` (the ET wall time stored as UTC: the FMP fallback
                    before 87b7d8802d, 2026-05-22; +4 h on an EDT date, +5 h on an EST one): its o / h / l / c within
                    SHIFT_PX_TOL / SHIFT_PX_TOL_SHARE and its volume within SHIFT_V_TOL_SHARE, while the store ALSO
                    holds the rightly keyed bar (the real bar is never lost).
  On a complete day a volume 0 / 1 row goes even over a print Massive's bars leave out: the row carries no trade, and
  Massive's bars are the convention (A 60m 2026-08-25 18:00).
  The tape is read only for a row the volume test did not settle, or one the bracket does not prove.
  LEFT ALONE, counted: a row with no price; a key the
  spike repair wrote, or on a day it repaired before it recorded keys; a key an un-reverted split / basis repair wrote;
  a half day's 13:01-16:00; every row of a ticker with a split since the span began, a pending split check, a published
  correction in the span, stored rows older than the symbol's newest TICKER CHANGE (Massive `/vX/reference/tickers/
  {t}/events`: the day the symbol became this issuer's name, by a rename or a new listing; rows before it are another
  issuer's or another name's; a 404 is "none", any other failure leaves the ticker whole),
  stored bars on another basis overall.
  THE GATE (`thin` / `eth_junk`). A ticker some of whose 60m rows (or, with no 60m, 5m rows) in the span are under
  THIN (100) shares is judged by the whole rule above. A ticker with none (liquid) is judged ONLY IF it holds an
  extended-hours row of volume 0 / 1 in the span (`eth_junk`: PEP 15m 2026-09-08 05:00 [137.5, 137.5, 137.3012, 137.5]
  v 0 beside a real 139-share print; HLT 15m 2026-08-12 08:00 high 342.7 v 0 with the stock near 319), and then on
  the LIQUID PATH (2026-12-26): only rows wholly outside the regular session (`_outside_rth`) with volume 0 / 1 are
  candidates, only by the row itself (`fill`) or by the BRACKET (3a: a `vol` row); NO tape and NO daily bar is read
  (a liquid day's tape runs past TAPE_PAGE_CAP pages and would fail the whole ticker), so a row the bracket does not
  prove is kept (`uncovered`). A bar Massive holds, any regular-hours row, and any row with volume over 1 are never
  touched on this path. A liquid ticker with no such row is passed over (`not_thin`).
  A failed or unclear read changes NOTHING it would have judged: the ticker's events and Massive bars are read before
  anything of it is removed, and a row is judged only once its day's tape has been read whole.

THE WRITE. Compare-and-delete (`bars_sqlite.delete_rows_if_unchanged`: only a row still exactly as it was read),
BATCH (200) rows a transaction under the store's write lock, a PAUSE between, each row logged in `junk_remove_undo`
(bars.db) IN THE SAME TRANSACTION, with the series' rev and history_rev moved as a delete moves them (`deleted_from`:
the oldest key removed), the write held for the contract stamp (`_stamp_txn`) and tracked (`_track`): every process and
the edge see the series move, not only this one. This process's served caches are dropped as well
(`intraday_split_heal._invalidate_served_caches`); other processes' intraday copies live 5-10 s (`_CACHE_TTL`). The next
pack build reads the store, so it carries the clean series (a device's delta then REPLACES the symbol, `ffseed_delta`).
UNDO, on the tier that removed them: `python -m api.services.bars_junk_remove undo <night YYYYMMDD | ALL> [TICKER ...]`
puts every logged row back where its key is still free; a row whose key holds a bar written since is KEPT, reported
(`skipped`), and left in the log (a later undo tries it again).

WHEN. bars-api: the leader's settle loop, after the vendor check (only while the night fill and the vendor check are
not due), 20:00-04:00 ET (`bars_vendor_check._must_stop`), never while a settle runs, in SLICES of at most
BARS_JUNK_REMOVE_SLICE_S (300) seconds a loop, so the loop's other passes keep their schedule; the slices of a night add
up to at most BARS_JUNK_REMOVE_BUDGET_S (2,400). Worker: its nightly seed build, BEFORE the packs are built
(`ffseed._nightly`, after the precision heal), one slice of BARS_JUNK_REMOVE_WORKER_BUDGET_S (600). One code path, each
tier its own store. ORDER: the tickers members use first (`first_order`, frozen when the pass starts: the hot set the
leader records from member views, `bars_boot_warm.hot_tickers`, then the charted $300M+ universe, `cap_universe`; each
part MOST TRADED FIRST, 20-session dollar volume from the store's daily bars, `bars_sqlite.avg_dollar_volume_bulk`,
2026-12-26: the hot set is recorded newest-viewed first, which is not how many members watch a name, and the universe
was alphabetical, so DG / HLT / ORLY / TEAM sat at 1,218-3,311 of 3,763), then every other ticker in the store in
ticker order. RESUMABLE (DATA_DIR/bars_junk_remove.json: the place in that
first list and the cursor in ticker order, per mode and cutoff, and a ticker cut mid-way resumes at the first day it did
not finish); a pass that reached the end is done. A failed ticker is
asked again after the order is through, at most MAX_ATTEMPTS times. BOUNDED: BARS_JUNK_REMOVE_MAX_CALLS vendor pages a
night (6,000; paced by the settle's token bucket, `bars_live_store._settle_take`), BARS_JUNK_REMOVE_TICKER_CALLS a
ticker a night (400: past it the ticker resumes next night at the day it reached), BARS_JUNK_REMOVE_MAX_ROWS rows
(50,000), the deadline checked before EVERY vendor page; BREAKER failed tickers in a row stop it; after each ticker it
rests `bars_vendor_check.REST` times the processor time it took.

TWO SWITCHES, read per night: bars-api BARS_JUNK_REMOVE = "dry" (the default: the same reads; per series counts and
samples on `[junk-remove] (dry)`; writes nothing) | "1" | "0" (off: no vendor call). Worker BARS_JUNK_REMOVE_WORKER =
"0" (the default, until bars-api's dry nights have been read) | "dry" | "1".
"""
from __future__ import annotations

import json
import logging
import os
import time
from datetime import date, datetime, timezone
from typing import Callable, Dict, List, Optional, Tuple
from zoneinfo import ZoneInfo

_log = logging.getLogger(__name__)
_ET = ZoneInfo("America/New_York")
ENV = "BARS_JUNK_REMOVE"
WORKER_ENV = "BARS_JUNK_REMOVE_WORKER"
TFS = ("1", "5", "15", "30", "60")
FROM_FIVE = ("5", "15", "30", "60")
#: #4511's first deploy (Railway deployment list, createdAt): bars-api 2026-12-10T05:54:34Z, worker 12:58:40Z; + margin
CUTOFF_DEFAULT = {"bars-api": "2026-12-10T06:30:00Z", "worker": "2026-12-10T13:30:00Z"}
DAYS_DEFAULT = 240
THIN = 100                                    # shares: a ticker with no 60m (5m) row under it is not read
COVER_MIN_DEFAULT = 120
SHIFT_PX_TOL = 0.011                           # a shifted copy's prices vs Massive's bar: the fallback rounded to cents
SHIFT_PX_TOL_SHARE = 1e-4                      # ... or this share of the price, whichever is larger
SHIFT_V_TOL_SHARE = 0.10                       # ... and its volume within 10% (the two vendors count a bucket apart)
COMPLETE_TOL_SHARES = 1.0                      # the day's tape vs Massive's daily volume (measured: equal, 12 of 12)
COMPLETE_TOL_SHARE = 1e-4                      # ... or this share of the daily volume, whichever is larger
MAX_CALLS_DEFAULT = 6000
TICKER_CALLS_DEFAULT = 400
MAX_ROWS_DEFAULT = 50000
BUDGET_S_DEFAULT = 2400.0
SLICE_S_DEFAULT = 300.0
WORKER_BUDGET_S_DEFAULT = 600.0
BATCH = 200                                   # rows per delete transaction (the write lock is held for one)
PAUSE_S = 0.05
BREAKER = 10
MAX_ATTEMPTS = 3
FIRST_HOT = 1000                              # the recorded hot set's size (`bars_boot_warm.persist_hotset` keeps 1,000)
TAPE_PAGE_CAP = 20
LOG_ROWS = 5                                  # rows named per series in the log
LOG_SERIES = 200                              # series named per night
SKIPPED_SHOWN = 50
_EPS = 1e-4                                   # the store's grain (4 decimals)
WHY = ("vol", "unprinted", "off_range", "fill", "shifted")
_COUNTS = ("tickers", "not_thin", "liquid", "series", "rows", "removed", "raced", *WHY, "vendor_holds", "printed", "tape_empty",
           "uncovered", "tape_uncovered", "day_basis", "complete", "incomplete", "unpriced", "held", "split",
           "split_pending", "renamed",
           "correction", "basis", "no_answer", "partial", "failed", "calls")
STATE_FILE = "bars_junk_remove.json"
_UNDO_DDL = ("CREATE TABLE IF NOT EXISTS junk_remove_undo (night INTEGER NOT NULL, ticker TEXT NOT NULL, "
             "tf TEXT NOT NULL, ts INTEGER NOT NULL, o REAL, h REAL, l REAL, c REAL, v REAL, why TEXT, at REAL NOT NULL, "
             "undone REAL, PRIMARY KEY (night, ticker, tf, ts)) WITHOUT ROWID")
_state: dict = {"running": False, "ended": None}
_mono = time.monotonic                        # (a test moves the clock)


class _Spent(Exception):
    """Tonight's vendor calls or seconds are spent (`why`): what is not read whole is left (read again next night)."""

    def __init__(self, why: str):
        super().__init__(why)
        self.why = why


class _TickerSpent(Exception):
    """This ticker's calls for tonight are spent: it resumes next night at the day it reached."""


class Unclear(Exception):
    """A vendor answer that proves nothing (not OK, a page cap): what it would have judged is left whole."""


# ---- the switches ------------------------------------------------------------------------------------------------

def mode(tier: str = "bars-api") -> str:
    """"dry" | "on" | "off". bars-api: BARS_JUNK_REMOVE (default dry); worker: BARS_JUNK_REMOVE_WORKER (default off)."""
    if tier == "worker":
        v = os.environ.get(WORKER_ENV, "0").strip().lower()
    else:
        v = os.environ.get(ENV, "dry").strip().lower()
    if v in ("1", "on", "true", "yes"):
        return "on"
    return "off" if v in ("0", "off", "false", "no") else "dry"


def _num(name: str, default: float, lo: float) -> float:
    try:
        return max(lo, float(os.environ.get(name) or default))
    except ValueError:
        return default


def _instant(s: str) -> int:
    d = datetime.fromisoformat(s.strip().replace("Z", "+00:00"))
    return int((d if d.tzinfo else d.replace(tzinfo=timezone.utc)).timestamp())


def cutoff(tier: str = "bars-api") -> str:
    default = CUTOFF_DEFAULT["worker" if tier == "worker" else "bars-api"]
    v = os.environ.get(f"{ENV}_BEFORE", default).strip()
    try:
        _instant(v)
        return v
    except (ValueError, TypeError):
        return default


def cutoff_ts(tier: str = "bars-api") -> int:
    """The first key NOT judged (unix seconds): rows from here on were written with Massive the only vendor."""
    return _instant(cutoff(tier))


def days() -> int:
    return int(_num(f"{ENV}_DAYS", DAYS_DEFAULT, 1))


def cover_s() -> int:
    return int(_num(f"{ENV}_COVER_MIN", COVER_MIN_DEFAULT, 5)) * 60


def max_calls() -> int:
    return int(_num(f"{ENV}_MAX_CALLS", MAX_CALLS_DEFAULT, 1))


def ticker_calls() -> int:
    return int(_num(f"{ENV}_TICKER_CALLS", TICKER_CALLS_DEFAULT, 3))


def max_rows() -> int:
    return int(_num(f"{ENV}_MAX_ROWS", MAX_ROWS_DEFAULT, 1))


def budget_s(tier: str = "bars-api") -> float:
    if tier == "worker":
        return _num(f"{ENV}_WORKER_BUDGET_S", WORKER_BUDGET_S_DEFAULT, 1.0)
    return _num(f"{ENV}_BUDGET_S", BUDGET_S_DEFAULT, 1.0)


def slice_s(tier: str = "bars-api") -> float:
    """The most one call of `run` spends: bars-api a slice of its settle loop, the worker its whole night."""
    return budget_s(tier) if tier == "worker" else min(budget_s(tier), _num(f"{ENV}_SLICE_S", SLICE_S_DEFAULT, 1.0))


def _path(name: str) -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), name)


def _span(tier: str = "bars-api") -> Tuple[int, int]:
    hi = cutoff_ts(tier)
    return hi - days() * 86400, hi


def _day(t: int) -> int:
    """04:00 ET of the ET day of `t` (unix seconds): the key of a day here."""
    d = datetime.fromtimestamp(int(t), _ET).date()
    return int(datetime(d.year, d.month, d.day, 4, 0, tzinfo=_ET).timestamp())


def _day_window(t: int) -> Tuple[int, int]:
    """04:00-20:00 ET of the ET day of `t`, unix seconds (DST-safe: built from the ET date)."""
    d = datetime.fromtimestamp(int(t), _ET).date()
    return (int(datetime(d.year, d.month, d.day, 4, 0, tzinfo=_ET).timestamp()),
            int(datetime(d.year, d.month, d.day, 20, 0, tzinfo=_ET).timestamp()))


def _cal_day(t: int) -> Tuple[int, int]:
    """00:00-24:00 ET of the ET day of `t`: the scope of Massive's DAILY bar (its volume counts every volume-eligible
    print of the date, the overnight and after-20:00 ones included), so the tape is read over exactly that."""
    d = datetime.fromtimestamp(int(t), _ET).date()
    a = datetime(d.year, d.month, d.day, tzinfo=_ET)
    return int(a.timestamp()), int(datetime.fromordinal(d.toordinal() + 1).replace(tzinfo=_ET).timestamp())


# ---- the store (read as stored) ----------------------------------------------------------------------------------

def stored_rows(sym: str, tf: str, lo: int, hi: int) -> Dict[int, tuple]:
    """{ts: (o, h, l, c, v)} of the series' rows in [lo, hi), AS STORED (SQL of its own, never the read door)."""
    from api.services import bars_sqlite
    return {int(r[0]): tuple(r[1:6]) for r in bars_sqlite._conn().execute(
        "SELECT ts, o, h, l, c, v FROM ohlcv WHERE ticker=? AND tf=? AND ts>=? AND ts<? ORDER BY ts",
        (sym.upper(), str(tf), int(lo), int(hi))).fetchall()}


def thin(sym: str, lo: int, hi: int) -> bool:
    """Has the ticker a 60m row in [lo, hi) under THIN shares (with no 60m row there: a 5m one)? One bounded read."""
    from api.services import bars_sqlite
    c = bars_sqlite._conn()
    for tf in ("60", "5"):
        if c.execute("SELECT 1 FROM ohlcv WHERE ticker=? AND tf=? AND ts>=? AND ts<? AND v<? LIMIT 1",
                     (sym.upper(), tf, int(lo), int(hi), THIN)).fetchone():
            return True
        if c.execute("SELECT 1 FROM ohlcv WHERE ticker=? AND tf=? AND ts>=? AND ts<? LIMIT 1",
                     (sym.upper(), tf, int(lo), int(hi))).fetchone():
            return False
    return False


def _outside_rth(tf: str, t: int) -> bool:
    """Does the bucket [t, t + tf) lie wholly outside its ET day's regular session (09:30 to the day's close)? A day
    that is not a trading day: False (nothing is judged there). PURE but for the session calendar."""
    from api.services import session_calendar
    d = datetime.fromtimestamp(int(t), _ET)
    close = session_calendar.close_time(d.date())
    if close is None:
        return False
    a = d.hour * 60 + d.minute
    return a + int(tf) <= 9 * 60 + 30 or a >= close.hour * 60 + close.minute


def liquid_ok(tf: str, t: int, row: tuple) -> bool:
    """A candidate of the LIQUID PATH (module doc): volume 0 / 1, wholly outside the regular session. PURE."""
    return row[4] is not None and float(row[4]) <= 1 and _outside_rth(tf, t)


def eth_junk(sym: str, lo: int, hi: int, scan: int = 200) -> bool:
    """Does a ticker that is not thin hold an extended-hours row of volume 0 / 1 in [lo, hi) (`liquid_ok`)? Bounded
    primary-key reads (at most `scan` rows a timeframe)."""
    from api.services import bars_sqlite
    c = bars_sqlite._conn()
    for tf in TFS:
        for (t,) in c.execute("SELECT ts FROM ohlcv WHERE ticker=? AND tf=? AND ts>=? AND ts<? AND v<=1 LIMIT ?",
                              (sym.upper(), tf, int(lo), int(hi), int(scan))).fetchall():
            if _outside_rth(tf, int(t)):
                return True
    return False


# ---- the vendor --------------------------------------------------------------------------------------------------

def vendor_keys(sym: str, lows: Dict[str, int], hi: int, read: Callable, take: Callable) -> Dict[str, Dict[int, dict]]:
    """{tf: {start: bar}} Massive holds for each tf in `lows` ({tf: the first key judged}) over [low, hi): its own 1m,
    its own 5m and the 15m / 30m / 60m made from that 5m. Every read PROVEN (raises otherwise)."""
    from api.services import bars_vendor_check as vc
    out: Dict[str, Dict[int, dict]] = {}
    five_lo = min((lows[tf] for tf in FROM_FIVE if tf in lows), default=None)
    if five_lo is not None:
        five = {int(b["t"]): b for b in read(sym, five_lo, hi, minutes=5, take=take)}
        out["5"] = five
        if any(tf in lows for tf in ("15", "30", "60")):
            out.update(vc._made(five) if five else {"15": {}, "30": {}, "60": {}})
    if "1" in lows:
        out["1"] = {int(b["t"]): b for b in read(sym, lows["1"], hi, minutes=1, take=take)}
    return out


def _client_get(path: str) -> dict:
    from api.services.massive import _get_client
    return _get_client().get_rest_json(path, timeout=20.0)


def ticker_events(sym: str, take: Callable, get: Optional[Callable] = None) -> List[str]:
    """The ISO dates of Massive's `ticker_change` events of `sym` (`/vX/reference/tickers/{t}/events`); [] when Massive
    holds none (HTTP 404, the usual answer). Any other failure, or a body not OK, RAISES `Unclear`."""
    import urllib.parse

    from api.services.massive import to_polygon_symbol
    get = get or _client_get
    take()
    try:
        data = get(f"/vX/reference/tickers/{urllib.parse.quote(to_polygon_symbol(sym))}/events")
    except Exception as e:  # noqa: BLE001 - only a 404 says "none"
        if getattr(getattr(e, "response", None), "status_code", None) == 404:
            return []
        raise Unclear(f"{sym}: ticker events {type(e).__name__}") from e
    if not isinstance(data, dict) or data.get("status") != "OK":
        raise Unclear(f"{sym}: ticker events status {data.get('status') if isinstance(data, dict) else None!r}")
    return sorted(str(e.get("date")) for e in ((data.get("results") or {}).get("events") or [])
                  if isinstance(e, dict) and e.get("type") == "ticker_change" and e.get("date"))


def read_daily(sym: str, lo: int, hi: int, take: Callable, get: Optional[Callable] = None) -> Dict[int, float]:
    """{day key: volume} of Massive's DAILY bars of `sym` over [lo, hi) (unadjusted; one page), PROVEN: a body not OK, or
    one that pages, RAISES `Unclear` (the transport's error propagates). A day absent is a day it holds no bar of."""
    import urllib.parse

    from api.services.massive import to_polygon_symbol
    get = get or _client_get
    d0 = datetime.fromtimestamp(int(lo), _ET).date().isoformat()
    d1 = datetime.fromtimestamp(int(hi) - 1, _ET).date().isoformat()
    take()
    data = get(f"/v2/aggs/ticker/{urllib.parse.quote(to_polygon_symbol(sym))}/range/1/day/{d0}/{d1}"
               "?adjusted=false&sort=asc&limit=50000")
    if not isinstance(data, dict) or data.get("status") != "OK" or data.get("next_url"):
        raise Unclear(f"{sym}: daily bars status {data.get('status') if isinstance(data, dict) else None!r}")
    out: Dict[int, float] = {}
    for b in data.get("results") or []:
        try:
            out[_day(int(b["t"]) // 1000)] = float(b["v"])
        except (TypeError, ValueError, KeyError) as e:
            raise Unclear(f"{sym}: a daily bar that cannot be read") from e
    return out


def read_tape(sym: str, lo: int, hi: int, take: Callable, get: Optional[Callable] = None) -> List[tuple]:
    """Massive's trades of `sym` in [lo, hi) unix seconds as [(ts seconds, price, sets_price, size, counts_volume)],
    PROVEN complete: every
    page status OK and every page read (raises `Unclear` otherwise; the transport's error propagates)."""
    import urllib.parse

    from api.services.massive import to_polygon_symbol
    from api.services.trade_conditions import classify3
    get = get or _client_get
    q = urllib.parse.urlencode({"timestamp.gte": int(lo) * 1_000_000_000, "timestamp.lt": int(hi) * 1_000_000_000,
                                "order": "asc", "sort": "timestamp", "limit": 50000})
    url = f"/v3/trades/{urllib.parse.quote(to_polygon_symbol(sym))}?{q}"
    out: List[tuple] = []
    for _ in range(TAPE_PAGE_CAP):
        take()
        data = get(url)
        if not isinstance(data, dict) or data.get("status") != "OK":
            raise Unclear(f"{sym}: trades status {data.get('status') if isinstance(data, dict) else None!r}")
        out += tape_rows(data.get("results") or [], classify3)
        url = data.get("next_url")
        if not url:
            return out
    raise Unclear(f"{sym}: more than {TAPE_PAGE_CAP} trade pages")


def tape_rows(trades, classify3) -> List[tuple]:
    out = []
    for t in trades:
        try:
            ns = int(t.get("sip_timestamp") or t.get("participant_timestamp"))
            px = float(t["price"])
        except (TypeError, ValueError, KeyError):
            continue
        hl_ok, last_ok, vol_ok = classify3(t.get("conditions"), ts_ms=ns // 1_000_000)
        size = t.get("decimal_size") if t.get("decimal_size") is not None else t.get("size")
        try:
            size = float(size or 0)
        except (TypeError, ValueError):
            size = float("nan")                # cannot be summed: the day cannot be proven complete
        out.append((ns // 1_000_000_000, px, bool(hl_ok or last_ok), size, bool(vol_ok)))
    return out


# ---- the rule (pure) ---------------------------------------------------------------------------------------------

def judge(tf: str, t: int, row: tuple, tape: Optional[List[tuple]], priced: bool = True) -> Optional[str]:
    """Why a row Massive holds no bar of is removed ("vol" / "unprinted" / "off_range"), or None: kept. PURE.
    `tape`: the day's prints [(ts, price, sets_price, ...)] (None: not read; [] read and empty: unclear, kept). `priced`:
    the ticker's stored prices are PROVEN on Massive's basis (else no price is compared: `off_range` never fires)."""
    o, h, l, c, v = row
    if v is not None and float(v) <= 1:
        return "vol"
    if not tape:
        return None
    end = int(t) + int(tf) * 60
    if not any(x[2] for x in tape if int(t) <= x[0] < end):
        return "unprinted"
    lo, hi = min(x[1] for x in tape), max(x[1] for x in tape)
    if priced and any(float(x) < lo - _EPS or float(x) > hi + _EPS for x in (o, h, l, c)):
        return "off_range"
    return None


def covered(t: int, end: int, starts, cover: int) -> bool:
    """Is there a start in `starts` within `cover` seconds BEFORE `t` and one within `cover` seconds from `end` on, both
    on `t`'s ET day? (Massive's bars, or the tape's prints: either side empty = a gap of its own.) PURE."""
    d0, d1 = _day_window(t)
    before = any(max(d0, t - cover) <= s < t for s in starts)
    after = any(end <= s < min(d1, end + cover) for s in starts)
    return before and after


def complete(tape: Optional[List[tuple]], daily_v: Optional[float]) -> bool:
    """Is the day's tape the WHOLE day's trading? Its volume-eligible prints (`classify3`, decimal sizes) add up to
    Massive's DAILY bar's volume (a separate product), within COMPLETE_TOL_SHARES / COMPLETE_TOL_SHARE. The tape must be
    read over the daily's scope (`_cal_day`: the whole ET date). No daily bar, an empty tape: not proven. PURE."""
    if not tape or daily_v is None or not daily_v > 0:
        return False
    got = sum(x[3] for x in tape if x[4])
    return abs(got - float(daily_v)) <= max(COMPLETE_TOL_SHARES, COMPLETE_TOL_SHARE * float(daily_v))


def _shares(rows: Dict[int, tuple], vendor: Dict[int, dict]) -> bool:
    return any(t in vendor and r[3] is not None for t, r in rows.items())


def agree(rows: Dict[int, tuple], vendor: Dict[int, dict], agrees: Callable) -> bool:
    """Are the series' stored rows on Massive's price basis (`bars_night_fill.agrees`: 9 in 10 shared closes within
    0.5%)? A series sharing no priced bar with the answer has no vote (True)."""
    if not _shares(rows, vendor):
        return True
    return agrees({t: (t, *r) for t, r in rows.items()}, vendor)


def days_on_basis(stored: Dict[str, Dict[int, tuple]], vendor: Dict[str, Dict[int, dict]], agrees: Callable,
                  off: Optional[set] = None) -> set:
    """The ET days (`_day` keys) on which the stored rows Massive also holds (any tf) agree with it: at least one shared
    priced bar, and `agrees` over that day's shared bars. The days whose shared bars DISAGREE go into `off`. PURE."""
    by: Dict[int, list] = {}
    for tf, rows in stored.items():
        held = vendor.get(tf) or {}
        for t, r in rows.items():
            if t in held and r[3] is not None:
                by.setdefault(_day(t), []).append((t, r, held[t]))
    ok = set()
    for d, xs in by.items():
        if agrees({i: (0, *r) for i, (_t, r, _b) in enumerate(xs)}, {i: b for i, (_t, _r, b) in enumerate(xs)}):
            ok.add(d)
        elif off is not None:
            off.add(d)
    return ok


def candidates(stored: Dict[str, Dict[int, tuple]], vendor: Dict[str, Dict[int, dict]], skip: Dict[str, set],
               counts: dict) -> Dict[str, Dict[int, tuple]]:
    """{tf: {ts: row}} of the rows Massive holds no bar of that are not left alone (`skip`: {tf: keys}). PURE."""
    out: Dict[str, Dict[int, tuple]] = {}
    for tf, rows in stored.items():
        held, keep = vendor.get(tf) or {}, skip.get(tf) or set()
        for t, r in rows.items():
            if t in held:
                counts["vendor_holds"] += 1
            elif t in keep:
                counts["held"] += 1
            elif any(x is None for x in r[:4]):
                counts["unpriced"] += 1
            else:
                out.setdefault(tf, {})[t] = r
    return out


def shifted_key(t: int) -> int:
    """Where a bar keyed `t` belongs if its ET wall time was stored AS UTC (the FMP fallback before 87b7d8802d,
    2026-05-22: naive `strptime(...).timestamp()` on a UTC container): read `t`'s UTC wall time as ET. DST-correct by
    construction (+4 h on an EDT date, +5 h on an EST one). PURE."""
    wall = datetime.fromtimestamp(int(t), timezone.utc).replace(tzinfo=None)
    return int(wall.replace(tzinfo=_ET).timestamp())


def _near(a, b, tol: float, share: float) -> bool:
    return a is not None and b is not None and abs(float(a) - float(b)) <= max(tol, share * abs(float(b)))


def is_fill(row: tuple, prev: Optional[tuple]) -> bool:
    """The forward-fill signature: volume EXACTLY 0, o = h = l = c, and that price is the previous stored row's close.
    No exchange prints a bar of nothing; this row only repeats the last price. PURE."""
    o, h, l, c, v = row
    if v is None or float(v) != 0.0 or prev is None or prev[3] is None or any(x is None for x in (o, h, l, c)):
        return False
    return all(abs(float(x) - float(c)) <= _EPS for x in (o, h, l)) and abs(float(c) - float(prev[3])) <= _EPS


def is_shifted(row: tuple, bar: Optional[dict]) -> bool:
    """Does `row` copy Massive's `bar` (its o / h / l / c within SHIFT_PX_TOL / SHIFT_PX_TOL_SHARE, its volume within
    SHIFT_V_TOL_SHARE)? PURE."""
    if bar is None or row[4] is None or not float(bar.get("v") or 0) > 0:
        return False
    if not all(_near(x, bar[k], SHIFT_PX_TOL, SHIFT_PX_TOL_SHARE) for x, k in zip(row[:4], "ohlc")):
        return False
    return abs(float(row[4]) - float(bar["v"])) <= SHIFT_V_TOL_SHARE * float(bar["v"])


def fast_paths(stored: Dict[str, Dict[int, tuple]], vendor: Dict[str, Dict[int, dict]],
               cand: Dict[str, Dict[int, tuple]]) -> Dict[tuple, str]:
    """{(tf, ts): why} among `cand` proven junk WITHOUT a tape or a coverage proof. PURE.
      * `fill`     the forward-fill signature (`is_fill`) against the previous STORED row of the series;
      * `shifted`  a copy of Massive's bar at `shifted_key(ts)` (`is_shifted`), Massive holding no bar at `ts` (a
                   candidate), and the store ALSO holding the correctly keyed bar: the real bar is not lost."""
    out: Dict[tuple, str] = {}
    for tf, rows in cand.items():
        mine, held = stored.get(tf) or {}, vendor.get(tf) or {}
        keys = sorted(mine)
        pos = {t: i for i, t in enumerate(keys)}
        for t, r in rows.items():
            i = pos.get(t)
            prev = mine[keys[i - 1]] if i else None
            if is_fill(r, prev):
                out[(tf, t)] = "fill"
                continue
            k = shifted_key(t)
            if k != t and k in mine and is_shifted(r, held.get(k)):
                out[(tf, t)] = "shifted"
    return out


def bracketed(tf: str, t: int, d: int, starts: list, basis_days: set, cover: int) -> bool:
    """Proof 1 that Massive covers a bucket: its day is on Massive's basis and Massive holds bars within `cover` on both
    sides of it (`covered`). PURE."""
    return d in basis_days and covered(t, t + int(tf) * 60, starts, cover)


def decide(cand: Dict[str, Dict[int, tuple]], vendor: Dict[str, Dict[int, dict]], basis_days: set,
           tapes: Dict[int, Optional[List[tuple]]], priced: bool, cover: int, counts: dict,
           off_days: frozenset = frozenset(), daily: Optional[Dict[int, float]] = None,
           fast: Optional[Dict[tuple, str]] = None) -> Dict[str, List[tuple]]:
    """{tf: [(ts, row, why)]} to remove among `cand`, given the days' tapes ({day: prints}; a day not in it is not judged
    at all) and Massive's daily volumes (`daily`, {day: v}; None: not read). PURE: the whole rule after the reads.
    A row is judged only when Massive is PROVEN to cover it, one of two ways:
      1. BRACKET: its day is on Massive's basis and Massive holds bars within `cover` on both sides (a tape reason also
         needs prints on both sides, or a complete day);
      2. COMPLETE DAY: the day's tape is the whole day's trading (`complete`: its volume equals Massive's daily bar's),
         so the tape alone settles the bucket: removed only when no print in it sets a price (`unprinted`; a `vol` row
         too), or a price never traded that day (`off_range`). A day whose shared bars disagree with Massive is kept."""
    five = sorted((vendor.get("5") or {}))
    plan: Dict[str, List[tuple]] = {}
    for tf, rows in cand.items():
        starts = sorted(vendor.get("1") or {}) if tf == "1" and vendor.get("1") else five
        for t, r in sorted(rows.items()):
            d = _day(t)
            if d in off_days:
                counts["day_basis"] += 1
                continue
            if fast and (tf, t) in fast:       # proven by the row itself (`fast_paths`): no tape, no coverage proof
                why = fast[(tf, t)]
                counts[why] += 1
                plan.setdefault(tf, []).append((t, r, why))
                continue
            if d not in tapes:
                continue
            end = t + int(tf) * 60
            day = tapes[d]
            whole = daily is not None and complete(day, daily.get(d))
            if bracketed(tf, t, d, starts, basis_days, cover):
                why = judge(tf, t, r, day, priced)
                if (why in ("unprinted", "off_range") and not whole
                        and not covered(t, end, [x[0] for x in day], cover)):
                    counts["tape_uncovered"] += 1
                    continue
            elif whole:
                why = judge(tf, t, r, day, priced)    # (a volume 0 / 1 row over a print Massive's bars leave out goes
                if why is not None:                    # too: Massive's bars are the convention; the row holds no trade)
                    counts["complete"] += 1
            else:
                counts["incomplete" if day is not None else "uncovered"] += 1
                continue
            if why is None:
                counts["tape_empty" if day == [] else "printed"] += 1
                continue
            counts[why] += 1
            plan.setdefault(tf, []).append((t, r, why))
    return plan


# ---- one ticker --------------------------------------------------------------------------------------------------

def _skip_keys(sym: str, stored: Dict[str, Dict[int, tuple]], lo: int, hi: int) -> Dict[str, set]:
    """{tf: keys left alone}: the spike repair's (and its unrecorded days'), a split / basis repair's, a half day's
    13:01-16:00, and any key outside the extended session."""
    from api.services import bars_regrain, bars_sqlite, bars_vendor_check as vc, extended_session, spike_repair
    c = bars_sqlite._conn()
    gaps, unrec = vc._gaps(lo, hi), spike_repair.unrecorded_repair_days()
    out: Dict[str, set] = {}
    for tf, rows in stored.items():
        keep = set(bars_regrain._held_keys(c, sym, tf)) | set(spike_repair.repaired_keys(sym, tf, lo, hi))
        for t in rows:
            if (not extended_session.inside(t) or spike_repair._et_ymd(t) in unrec
                    or any(t < b and t + int(tf) * 60 > a for a, b in gaps)):
                keep.add(t)
        out[tf] = keep
    return out


def plan_ticker(sym: str, read: Callable, take: Callable, tape: Callable, pending: set, splits: set,
                tier: str = "bars-api", from_day: int = 0, events: Optional[Callable] = None,
                daily_reader: Optional[Callable] = None
                ) -> Tuple[dict, Dict[str, List[tuple]], Optional[int], Optional[str]]:
    """(counts, {tf: [(ts, row, why)]}, the first day NOT judged (None: all of them), why it stopped) of one ticker,
    its rows from `from_day` on. READ-ONLY. The events and Massive's bars are read before anything is judged (raises when
    one is not proven, or `_Spent` / `_TickerSpent`: nothing of the ticker is judged); then the days' tapes in order: a
    spent budget stops there, and only the days read whole are judged (the rest: next night)."""
    from api.services import bars_corrections, bars_fetch, bars_night_fill as fill, split_auto
    got = {k: 0 for k in _COUNTS}
    got["tickers"] = 1
    span_lo, hi = _span(tier)
    lo = max(span_lo, int(from_day))
    liquid = not thin(sym, lo, hi)
    if liquid and not eth_junk(sym, lo, hi):
        got["not_thin"] = 1
        return got, {}, None, None
    got["liquid"] = int(liquid)
    if split_auto._norm(sym) in pending:
        got["split_pending"] = 1
        return got, {}, None, None
    if sym in splits or bars_fetch.to_polygon_symbol(sym).upper() in splits:
        got["split"] = 1
        return got, {}, None, None
    stored = {tf: r for tf in TFS if (r := stored_rows(sym, tf, lo, hi))}
    if not stored:
        return got, {}, None, None
    first = datetime.fromtimestamp(min(min(r) for r in stored.values()), _ET).date().isoformat()
    idx = bars_corrections._index(sym) or {}
    if any(str(d)[:10] >= first for by_day in idx.values() for d in by_day):
        got["correction"] = 1
        return got, {}, None, None
    named = max((d[:10] for d in (events or ticker_events)(sym, take)), default="")
    if named > first:                          # rows stored before the symbol became this issuer's name: another's
        got["renamed"] = 1
        return got, {}, None, None
    lows = {tf: bars_fetch._derived_bucket_start("60", min(r)) if tf in ("15", "30", "60") else min(r)
            for tf, r in stored.items()}
    vendor = vendor_keys(sym, lows, hi, read, take)
    if not any(vendor.get(tf) for tf in stored):
        got["no_answer"] = 1                   # an empty answer proves no bucket empty: nothing is concluded
        return got, {}, None, None
    for tf, rows in stored.items():
        if not agree(rows, vendor.get(tf) or {}, fill.agrees):
            got["basis"] = 1
            return got, {}, None, None
    priced = any(_shares(rows, vendor.get(tf) or {}) for tf, rows in stored.items())
    cand = candidates(stored, vendor, _skip_keys(sym, stored, lo, hi), got)
    if liquid:                                 # the LIQUID PATH: extended-hours volume 0 / 1 rows only (module doc)
        cand = {tf: k for tf, rows in cand.items() if (k := {t: r for t, r in rows.items() if liquid_ok(tf, t, r)})}
    off: set = set()
    basis_days = days_on_basis(stored, vendor, fill.agrees, off)
    five, cover = sorted(vendor.get("5") or {}), cover_s()
    fast = fast_paths(stored, vendor, cand)
    cand_all, cand = cand, {tf: {t: r for t, r in rows.items() if (tf, t) not in fast} for tf, rows in cand.items()}
    days = sorted({_day(t) for rows in cand.values() for t in rows} - off)
    proven = {(tf, t) for tf, rows in cand.items() for t in rows
              if bracketed(tf, t, _day(t), sorted(vendor.get("1") or {}) if tf == "1" and vendor.get("1") else five,
                           basis_days, cover)}
    need = {_day(t) for tf, rows in cand.items() for t, r in rows.items()
            if (tf, t) not in proven or judge(tf, t, r, None) is None}
    daily = None
    if not liquid and any((tf, t) not in proven for tf, rows in cand.items() for t in rows if _day(t) not in off):
        daily = (daily_reader or read_daily)(sym, lo, hi, take)     # proof 2: Massive's daily bars (raises if unclear)
    tapes: Dict[int, Optional[List[tuple]]] = {}
    stop, why = None, None
    if liquid:                                 # no tape: the bracket judges a `vol` row alone; the rest are kept
        tapes, days = {d: None for d in days}, []
    for d in days:                             # in day order: a stop leaves this day and every later one whole
        try:
            tapes[d] = tape(sym, *_cal_day(d), take) if d in need else None
        except _Spent as e:
            stop, why = d, e.why
            break
        except _TickerSpent:
            stop, why = d, "ticker"
            break
    plan = decide(cand_all, vendor, basis_days, tapes, priced, cover, got, frozenset(off), daily, fast)
    got["series"] = len(plan)
    got["rows"] = sum(len(v) for v in plan.values())
    got["partial"] = 1 if stop is not None else 0
    return got, plan, stop, why


# ---- the write, and taking it back -------------------------------------------------------------------------------

def remove_series(sym: str, tf: str, night: int, rows: List[tuple]) -> Tuple[int, int]:
    """Delete `rows` ([(ts, row, why)]) where each is still exactly as read: BATCH a transaction, each row logged in
    `junk_remove_undo` inside it, the write stamped and tracked for every process. (removed, raced)."""
    from api.services import bars_sqlite as bs
    sym, tf = sym.upper(), str(tf)
    removed = raced = 0
    for i in range(0, len(rows), BATCH):
        part = rows[i:i + BATCH]
        snap = {int(t): (int(t), *r) for t, r, _w in part}
        why = {int(t): w for t, _r, w in part}

        def log(c, keys, snap=snap, why=why):
            c.execute(_UNDO_DDL)
            now = time.time()
            c.executemany("INSERT OR REPLACE INTO junk_remove_undo VALUES (?,?,?,?,?,?,?,?,?,?,?,NULL)",
                          [(int(night), sym, tf, k, *snap[k][1:6], why[k], now) for k in keys])
            bs._stamp_txn(c, [(sym, tf)])
        gone = bs.delete_rows_if_unchanged(sym, tf, snap, before_commit=log)
        if gone:
            bs._track(((sym, tf),))
        removed += len(gone)
        raced += len(part) - len(gone)
        time.sleep(PAUSE_S)
    return removed, raced


def undo(night: Optional[int] = None, syms: Tuple[str, ...] = ()) -> dict:
    """Put back every row a night removed (`night` None: every night), for `syms` (none: every ticker), each where its
    key is still free. A row whose key holds a bar written since is KEPT, reported in `skipped`, and stays in the log.
    {restored, kept, skipped: [[ticker, tf, ts], ...] (the first SKIPPED_SHOWN)}."""
    import sqlite3

    from api.services import bars_sqlite as bs
    from api.services import intraday_split_heal as ish
    want = {s.upper() for s in syms}
    q = ("SELECT night, ticker, tf, ts, o, h, l, c, v FROM junk_remove_undo WHERE undone IS NULL"
         + (" AND night=?" if night is not None else "") + " ORDER BY ticker, tf, ts")
    out: dict = {"restored": 0, "kept": 0, "skipped": []}
    try:
        logged = bs._conn().execute(q, (int(night),) if night is not None else ()).fetchall()
    except sqlite3.OperationalError:
        return out
    by: Dict[tuple, list] = {}
    for r in logged:
        if not want or r[1] in want:
            by.setdefault((r[1], r[2]), []).append(r)
    for (sym, tf), rs in sorted(by.items()):
        for i in range(0, len(rs), BATCH):
            part = rs[i:i + BATCH]
            with bs._WRITE_LOCK:
                c = bs._conn()
                if c.in_transaction:
                    c.commit()
                    bs._committed(c)
                c.execute("BEGIN IMMEDIATE")
                try:
                    back = [r for r in part if c.execute(
                        "INSERT OR IGNORE INTO ohlcv (ticker, tf, ts, o, h, l, c, v) VALUES (?,?,?,?,?,?,?,?)",
                        (sym, tf, int(r[3]), *r[4:9])).rowcount]
                    c.executemany("UPDATE junk_remove_undo SET undone=? WHERE night=? AND ticker=? AND tf=? AND ts=?",
                                  [(time.time(), int(r[0]), sym, tf, int(r[3])) for r in back])
                    if back:
                        bs.bump_series_revs(c, [(sym, tf)], history=True, changed_from=min(int(r[3]) for r in back))
                        bs._stamp_txn(c, [(sym, tf)])
                    c.commit()
                    bs._committed(c)
                except BaseException:
                    c.rollback()
                    bs._rolled_back(c)
                    raise
            if back:
                bs._track(((sym, tf),))
            out["restored"] += len(back)
            kept = [r for r in part if r not in back]
            out["kept"] += len(kept)
            out["skipped"] += [[sym, tf, int(r[3])] for r in kept][:max(0, SKIPPED_SHOWN - len(out["skipped"]))]
            time.sleep(PAUSE_S)
        ish._invalidate_served_caches(sym, [tf])
    _log.warning("[junk-remove] undo %s %s: restored %d, kept %d (a bar written there since), such as %s",
                 "ALL" if night is None else night, sorted(want) or "every ticker", out["restored"], out["kept"],
                 out["skipped"][:10])
    return out


# ---- the night ---------------------------------------------------------------------------------------------------

def _state_path(tier: str) -> str:
    return _path(STATE_FILE)


def _fresh_state(how: str, tier: str) -> dict:
    return {"mode": how, "cutoff": cutoff(tier), "cursor": "", "first": None, "first_i": 0, "failed": {}, "partial": {},
            "done": False, "nights": 0,
            "last_night": None, "night_s": 0.0, "night_calls": 0, "night_rows": 0, "night_over": None,
            "counts": {k: 0 for k in _COUNTS}}


def _load_state(tier: str = "bars-api") -> dict:
    try:
        with open(_state_path(tier), encoding="utf-8") as f:
            s = json.load(f)
        return s if isinstance(s, dict) else {}
    except (OSError, ValueError):
        return {}


def _save_state(s: dict, tier: str = "bars-api") -> None:
    p = _state_path(tier)
    tmp = f"{p}.tmp.{os.getpid()}"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(s, f, sort_keys=True)
    os.replace(tmp, p)


def _owed(night: int, tier: str = "bars-api") -> bool:
    """This mode's pass is not done, and `night` has budget left (seconds, calls, rows; not stopped for the night)."""
    st = _load_state(tier)
    if st.get("mode") != mode(tier) or st.get("cutoff") != cutoff(tier):
        return True
    if st.get("done") or st.get("night_over") == int(night):
        return False
    return st.get("last_night") != int(night) or float(st.get("night_s") or 0.0) < budget_s(tier)


def due(now: datetime) -> Optional[int]:
    """bars-api: the settled day to run for, or None (not off, the leader's settle done, quiet hours, the night fill
    and the vendor check not due, owed)."""
    from api.services import bars_live_store as bls, bars_night_fill as fill, bars_vendor_check as vc
    if mode() == "off":
        return None
    night = int(bls._settle.get("done_ymd") or 0)
    if not (night and bls.SETTLE_ENABLED and bls.enabled()) or bls._settle.get("running") or vc._must_stop(now):
        return None
    if fill.due(now) is not None or vc.due(now) is not None or not _owed(night):
        return None
    return night


def before_build(asof: date, now: Optional[datetime] = None, clock: Optional[Callable[[], datetime]] = None,
                 read: Optional[Callable] = None, tape: Optional[Callable] = None,
                 events: Optional[Callable] = None) -> Optional[dict]:
    """The worker: the night's share before its packs are built from the store (`ffseed._nightly`). Never raises."""
    try:
        if mode("worker") == "off":
            return None
        from api.services import bars_vendor_check as vc
        now = now or datetime.now(_ET)
        night = int(asof.strftime("%Y%m%d"))
        if vc._must_stop(now) or not _owed(night, "worker"):
            return None
        return run(night, tier="worker", clock=clock, read=read, tape=tape, events=events)
    except Exception as e:  # noqa: BLE001 - the packs are built whatever happened here
        _log.warning("[junk-remove] the worker's pass failed (the packs are built as the store is): %s", type(e).__name__)
        return None


def _dollar_volume() -> Dict[str, float]:
    """{TICKER: 20-session average dollar volume} from the store's daily bars (one bounded read); {} when unreadable."""
    try:
        from datetime import timedelta

        from api.services import bars_sqlite
        today = datetime.now(_ET).date()
        return bars_sqlite.avg_dollar_volume_bulk(20, int((today + timedelta(days=1)).strftime("%Y%m%d")),
                                                  int((today - timedelta(days=45)).strftime("%Y%m%d")))
    except Exception as e:  # noqa: BLE001 - an order only: never a reason for the pass not to run
        _log.info("[junk-remove] no dollar volume: %s", type(e).__name__)
        return {}


def first_order() -> List[str]:
    """The tickers members use: the hot set the leader records from member views (padded with the fixed liquid list),
    then the charted $300M+ universe; each part most traded first (`_dollar_volume`; ties, and no dollar volume at all:
    the hot set as recorded, the universe in ticker order). Never raises (empty: ticker order alone)."""
    hot: List[str] = []
    try:
        from api.services import bars_boot_warm
        hot = list(dict.fromkeys(str(s).upper() for s in bars_boot_warm.hot_tickers(FIRST_HOT)[0]))
    except Exception as e:  # noqa: BLE001
        _log.info("[junk-remove] no hot set: %s", type(e).__name__)
    rest: List[str] = []
    try:
        from api.services import cap_universe
        seen = set(hot)
        rest = sorted({s for s in (str(x).upper() for x in cap_universe.symbols()) if s not in seen})
    except Exception as e:  # noqa: BLE001
        _log.info("[junk-remove] no charted universe: %s", type(e).__name__)
    dv = _dollar_volume() if hot or rest else {}
    rank = {s: i for i, s in enumerate(hot + rest)}
    key = lambda s: (-float(dv.get(s) or 0.0), rank[s])      # noqa: E731
    return sorted(hot, key=key) + sorted(rest, key=key)


def _held(sym: str, symbols: Optional[List[str]]) -> bool:
    if symbols is not None:
        return sym in symbols
    from api.services import bars_sqlite
    return bars_sqlite._conn().execute("SELECT 1 FROM ohlcv WHERE ticker=? LIMIT 1", (sym,)).fetchone() is not None


def _next(st: dict, tried: set, symbols: Optional[List[str]]) -> Tuple[Optional[str], str]:
    """The next ticker: one cut mid-way (resumed at its day), then the next of `first_order` the store holds, then the
    next after the cursor not in that list (one primary-key seek each), then a failed one not tried tonight."""
    for sym in sorted(st["partial"]):
        if sym not in tried:
            return sym, "partial"
    if st.get("first") is None:
        st["first"], st["first_i"] = first_order(), 0
    first = st["first"]
    while int(st.get("first_i") or 0) < len(first):
        sym = first[int(st.get("first_i") or 0)]
        if sym not in tried and _held(sym, symbols):
            return sym, "first"
        st["first_i"] = int(st.get("first_i") or 0) + 1
    if not st.get("through"):
        skip = set(first)
        while True:
            if symbols is not None:
                nxt = next((s for s in sorted(symbols) if s > st["cursor"]), None)
            else:
                from api.services import bars_sqlite
                r = bars_sqlite._conn().execute("SELECT ticker FROM ohlcv WHERE ticker>? ORDER BY ticker LIMIT 1",
                                                (st["cursor"],)).fetchone()
                nxt = None if r is None else str(r[0])
            if nxt is None or nxt not in skip:
                break
            st["cursor"] = nxt                   # done in the first list: passed over
        if nxt is not None:
            return nxt, "order"
        st["through"] = True
    for sym, n in sorted(st["failed"].items()):
        if int(n) < MAX_ATTEMPTS and sym not in tried:
            return sym, "retry"
    return None, ""


def _say(sym: str, plan: Dict[str, List[tuple]], dry: bool, said: list) -> None:
    if said[0] >= LOG_SERIES:
        return
    tag = " (dry)" if dry else ""
    for tf, rows in sorted(plan.items(), key=lambda kv: int(kv[0])):
        said[0] += 1
        why = {w: sum(1 for *_x, y in rows if y == w) for w in WHY}
        sample = [f"{datetime.fromtimestamp(t, _ET).strftime('%Y-%m-%d %H:%M')} c {r[3]} v {r[4]} {w}"
                  for t, r, w in rows[:LOG_ROWS]]
        _log.warning("[junk-remove]%s %s %sm: %d rows %s, such as %s", tag, sym, tf, len(rows),
                     {k: n for k, n in why.items() if n}, "; ".join(sample))


_ENDED = {"night": "tonight's vendor calls are spent", "time": "out of time"}


def run(night: int, *, tier: str = "bars-api", clock: Optional[Callable[[], datetime]] = None,
        read: Optional[Callable] = None, tape: Optional[Callable] = None, splits: Optional[set] = None,
        symbols: Optional[List[str]] = None, events: Optional[Callable] = None) -> dict:
    """One slice of the night's share of the pass, from the saved cursor (module doc). `read(sym, lo, hi, minutes=,
    take=)`: `bars_night_fill.read_proven`; `tape(sym, lo, hi, take)`: `read_tape`; `events(sym, take)`:
    `ticker_events`; `splits`: the split list since the span began (`bars_night_fill.split_names`; unreadable: the
    slice does not start)."""
    from api.services import bars_api_roles, bars_live_store as bls, bars_regrain, bars_vendor_check as vc
    from api.services import intraday_split_heal as ish
    how = mode(tier)
    if how == "off":
        return {"refused": f"{WORKER_ENV if tier == 'worker' else ENV} is off"}
    bars_api_roles.leader_only("junk bar removal")
    clock = clock or (lambda: datetime.now(_ET))
    if read is None:
        from api.services import bars_night_fill
        read = bars_night_fill.read_proven
    tape = tape or read_tape
    st = _load_state(tier)
    if st.get("mode") != how or st.get("cutoff") != cutoff(tier):
        st = _fresh_state(how, tier)
    if st.get("last_night") != int(night):
        st.update(last_night=int(night), night_s=0.0, night_calls=0, night_rows=0, night_over=None)
        st["nights"] = int(st.get("nights") or 0) + 1
    st.setdefault("partial", {})
    total = {k: int((st.get("counts") or {}).get(k, 0)) for k in _COUNTS}
    tonight = {k: 0 for k in _COUNTS}
    t0, ended = _mono(), "done"
    deadline = t0 + max(0.0, min(slice_s(tier), budget_s(tier) - float(st.get("night_s") or 0.0)))
    cap, per, row_cap = max_calls(), ticker_calls(), max_rows()
    spent, mine, errors, tried, said = [int(st.get("night_calls") or 0)], [0], 0, set(), [0]

    def take() -> None:
        if spent[0] >= cap:
            raise _Spent("night")
        if _mono() >= deadline:
            raise _Spent("time")
        if mine[0] >= per:
            raise _TickerSpent()
        bls._settle_take()
        spent[0] += 1
        mine[0] += 1
    _state.update(running=True, ended=None)
    try:
        pending = bars_regrain._split_pending()
        if splits is None:
            from api.services import bars_night_fill
            splits = bars_night_fill.split_names(datetime.fromtimestamp(_span(tier)[0], _ET).date())
        if pending is None or splits is None:
            ended = "the split record or the split list is unreadable"
        else:
            while True:
                sym, src = _next(st, tried, symbols)
                if sym is None:
                    break
                if vc._must_stop(clock()) or (tier == "bars-api" and bls._settle.get("running")):
                    ended = "out of time"
                    break
                if _mono() >= deadline:
                    ended = "out of time"
                    break
                if spent[0] >= cap:
                    ended = _ENDED["night"]
                    break
                if int(st.get("night_rows") or 0) >= row_cap:
                    ended = "tonight's rows are spent"
                    break
                if errors >= BREAKER:
                    ended = "breaker"
                    break
                tried.add(sym)
                busy, before, mine[0] = time.thread_time(), spent[0], 0
                stop = cut = None
                try:
                    got, plan, stop, cut = plan_ticker(sym, read, take, tape, pending, splits, tier,
                                                       int(st["partial"].get(sym) or 0), events)
                    errors = 0
                    st["failed"].pop(sym, None)
                except _Spent as e:                  # before anything was judged: the ticker is left whole
                    tonight["calls"] += spent[0] - before
                    total["calls"] += spent[0] - before
                    ended = _ENDED[e.why]
                    break
                except Exception as e:  # noqa: BLE001 - not proven (or the ticker's own cap): nothing of it judged
                    from api.services.log_redaction import redact
                    _log.info("[junk-remove] %s: %s", sym, redact(f"{type(e).__name__}: {e}"))
                    got, plan = {"tickers": 1, "failed": 1}, {}
                    errors += 1
                    st["failed"][sym] = int(st["failed"].get(sym, 0)) + 1
                if plan:
                    _say(sym, plan, how != "on", said)
                if plan and how == "on":
                    for tf, rows in plan.items():
                        r, x = remove_series(sym, tf, night, rows)
                        got["removed"] = got.get("removed", 0) + r
                        got["raced"] = got.get("raced", 0) + x
                    ish._invalidate_served_caches(sym, sorted(plan))
                if stop is not None:
                    st["partial"][sym] = int(stop)       # resumes at the first day it did not finish
                else:
                    st["partial"].pop(sym, None)
                if src == "order":
                    st["cursor"] = sym
                elif src == "first":
                    st["first_i"] = int(st.get("first_i") or 0) + 1
                else:
                    got["tickers"] = 0
                got["calls"] = spent[0] - before
                for k, v in got.items():
                    tonight[k] = tonight.get(k, 0) + v
                    total[k] = total.get(k, 0) + v
                st["night_rows"] = int(st.get("night_rows") or 0) + int(got.get("removed" if how == "on" else "rows", 0))
                st.update(counts=total, night_calls=spent[0])
                _save_state(st, tier)
                time.sleep(vc.REST * (time.thread_time() - busy))
                if cut in _ENDED:
                    ended = _ENDED[cut]
                    break
        if ended == "done" and (st["partial"] or any(int(n) < MAX_ATTEMPTS for n in st["failed"].values())):
            ended = "unfinished tickers are asked again next night"
        if ended == "done":
            st["done"] = True
        if ended in (_ENDED["night"], "tonight's rows are spent", "breaker", "the split record or the split list is "
                     "unreadable", "unfinished tickers are asked again next night"):
            st["night_over"] = int(night)
        st["night_s"] = float(st.get("night_s") or 0.0) + (_mono() - t0)
        st.update(counts=total, night_calls=spent[0])
        _save_state(st, tier)
    finally:
        _state.update(running=False, ended=ended)
    res = {"mode": how, "tier": tier, "night": int(night), "ended": ended, "done": bool(st.get("done")),
           "cursor": st.get("cursor"), "partial": dict(st["partial"]), "retry": len(st.get("failed") or {}),
           "tonight": tonight, "total": total, "cutoff": cutoff(tier), "seconds": round(_mono() - t0, 1)}
    _log.warning("[junk-remove]%s %s", "" if how == "on" else " (dry)", json.dumps(res, sort_keys=True))
    return res


def status() -> dict:
    return {"mode": mode(), "worker_mode": mode("worker"), "cutoff": cutoff(), "worker_cutoff": cutoff("worker"),
            "days": days(), "cover_min": cover_s() // 60, "max_calls": max_calls(), "ticker_calls": ticker_calls(),
            "max_rows": max_rows(), "budget_s": budget_s(), "slice_s": slice_s(), "worker_budget_s": budget_s("worker"),
            **_state, "pass": _load_state()}


def _cli(argv: List[str]) -> int:
    if len(argv) >= 2 and argv[0] == "undo":
        night = None if argv[1].upper() == "ALL" else int(argv[1])
        print(json.dumps(undo(night, tuple(argv[2:]))))
        return 0
    print("usage: python -m api.services.bars_junk_remove undo <night YYYYMMDD | ALL> [TICKER ...]")
    return 2


if __name__ == "__main__":                       # pragma: no cover - the operator's undo, on the tier that removed them
    import sys
    raise SystemExit(_cli(sys.argv[1:]))
