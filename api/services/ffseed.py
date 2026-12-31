"""First-frame seed builder: one compact pack per timeframe with every symbol's NEWEST N bars,
exactly as `/api/bars` serves them, published to R2 and served from the EDGE.

WHY. A chart opened at random (a typed ticker nobody has viewed) must draw in under 20 ms, and one
network round trip alone is longer than that. So everything a chart's FIRST FRAME needs must
already be on the member's device: this module builds those bytes; the browser keeps one file per
timeframe in OPFS and a Worker reads a symbol in ~0.3-2 ms. Format: `ffseed_format.py` and
docs/charts/first-frame-seed-format.md.

WHAT IS IN A PACK (defaults; `FFSEED_DEPTH_<TF>` overrides):

    tf   newest N bars   which bars
    1    1000            regular session (RTH) only, 09:30 <= ET start < close (13:00 on a half day)
    5    1000            RTH only
    15   1000            RTH only
    30   1000            RTH only
    60   1000            RTH only, the stored 'session' grid (09:30, 10:30 ... 15:30 half bar):
                         the chart's '60' key, NOT the clock-hour '60e' grid
    D    FULL (60000)    every daily bar of the WHOLE served series
    W    FULL (60000)    every weekly bar of the WHOLE served series, the week holding the as-of session included
    M    FULL (60000)    every monthly bar, likewise (W and M: `wm_full_window`, built by the nightly path only)

and only bars of sessions up to the build's AS-OF session (the last closed session), so a build
that runs during a session never freezes a forming bar.

BYTE-IDENTICAL TO /api/bars. Bars are read through the SAME two calls `/api/bars` answers a warm
request with (`bars_fetch._get_bars_inner` Layer 2): `bars_sqlite.get_bars(sym, tf, count)` then
`bars_fetch._fmt_sqlite_bars(rows, tf, sym)` (null/non-positive guard, intraday grid fold, daily
key guard, split self-heal / ticker-reuse cutoff / wick clamp). The read COUNT is the chart's own
first-paint ask (`barsBackfill.firstPaintBarsFor(tf, false)`, `FIRST_PAINT_BARS` for D) so the
sanitizer sees exactly the window the chart's first answer is built from; it grows (doubling) only
when that window holds fewer than N regular-session bars (60m: 1000 RTH bars need ~2,400 stored
rows), which is safe because every intraday transform is per bucket. The RTH filter is the
client's `keepRthBars` / `isRthBar` (barTime.js) on the server's own calendar
(`nyse_calendar`). The encoder refuses (never rounds) a value it cannot hold bit for bit.

A symbol whose newest selected bar is OLDER than the as-of session is left out (`stale`): its
server answer would differ from the seed (the request path heals it), and a first frame that then
jumps is worse than a 100 ms network paint.
The one exception (2026-12-05): a symbol the post-close pass PROVED quiet on the as-of session (the provider
answered a request from its last traded day with no bar of the as-of day, and no record shows a trade:
`ffseed_intraday.quiet_day`). Its server answer is the seed, so it is packed (`quiet`, see `build_tf`).

⛔ A DATE IS NOT A SESSION (2026-11-21). "The newest row is OF the as-of day" was the only check, and the
worker's store holds, for 5m / 15m / 30m / 60m, whatever the day's one prewarm fetch returned: rows that
stop mid-session, the last one a bucket caught while forming (build 20261121T0137Z: 6 of 3,541 symbols'
30m reached the last bucket). So for those timeframes (`GATED_TFS`):
  * a symbol is packed only when its as-of session is PROVEN complete (`complete`: by default
    `ffseed_intraday.known_complete`, the post-close pass's ledger); the rest are left out and counted
    (`incomplete`);
  * the pack itself is then MEASURED: the share of its symbols whose last bar is the session's last
    regular bucket (`last_rth_bucket_ts`, early closes included). Under `complete_floor(tf)` (default
    90%; a thin name with no print in the last bucket is complete and still counts against the share)
    the timeframe is REFUSED: not uploaded and not named in the manifest (`refused` says why). Devices
    keep the generation they hold for it (`engine.ingestAll` skips a timeframe the manifest does not
    name) and read it only while their split guard allows, else the network.
A refused 5m / 15m / 30m / 60m never stops D or 1m (nor each other): the symbol floor refuses them the
same way. D and 1m are not gated and a floor on them still refuses the whole build, as before.

WHERE IT RUNS. On the `worker` service (it holds the fullest bars.db and already builds the D/W/M
barspack after the close), as a daemon thread, DARK until `FFSEED_ENABLED=1`. It builds once per
closed session, after `FFSEED_BUILD_AFTER_MIN` (default 20:15 ET: the extended session has ended
and the 8 h mutable-window repairs of the regular-session bars have had hours to land). The build
itself makes zero provider calls; the two passes that run just before it do (`ffseed_onemin`: 1m for
the long tail; `ffseed_intraday`: the as-of session's 5m and 15m for every symbol, 30m / 60m derived).
Worker deploys are manual (docs/runbooks/worker-deploys.md).

CLI (a local build into a directory, no upload)::

    python -m api.services.ffseed --out <dir> [--tfs 5,D] [--symbols AAPL,MSFT] [--comp gzip|raw]
"""
from __future__ import annotations

import hashlib
import importlib
import json
import logging
import os
import re
import threading
import time
from datetime import date, datetime, timedelta, timezone
from typing import Callable, Dict, Iterable, List, Optional, Tuple

from api.services import ffseed_format as fmt
from api.services import ffseed_known_wrong
# the session calendar lives in its own small module, so bars-api can read it without importing this builder (its threads)
from api.services.rth_calendar import ET, RTH_CLOSE_MIN, RTH_OPEN_MIN, is_trading_day, rth_close_min

log = logging.getLogger(__name__)


def _int_env(name: str, default: int) -> int:
    try:
        return int(os.environ.get(name, "") or default)
    except (TypeError, ValueError):
        return default


PREFIX = "ffseed"                      # R2 key prefix
#: W AND M ARE THEIR OWN PACKS (2026-12-02, the local daily store: "D/W/M any stock any date" with no network). The
#: device derived W / M from its full-depth D copy (PR 3.3) and that was switched OFF on evidence: the server's W / M
#: history is the STORED weekly / monthly rows (the vendor's own aggregates), not its D resampled (200 symbols: W equal
#: on every bar for 18, M for 2). So the stored rows are seeded as served, and only the periods from the one holding
#: the as-of session onward are the daily's derivation, on the server (`_wm_overlay`) and so in the pack: a device
#: re-derives exactly those from its D copy once a later session has begun (app/src/data/deviceStore).
WM_TFS = ("W", "M")
SEED_TFS = tuple(tf for tf in fmt.TFS if tf not in WM_TFS)   # 1 5 15 30 60 D: what `build` builds by default


def _wm_form() -> str:
    """FFSEED_WM, read per build: "1" (the default) the exceptions packs, "full" every served row, "0" none."""
    return os.environ.get("FFSEED_WM", "1")


def wm_enabled() -> bool:
    """Does the nightly path build the W and M packs of every served row (`FFSEED_WM=full`, read per build)? Off since
    2026-12-10: no device read them (a worker's W / M rows are not bars-api's), and the exceptions packs replace them."""
    return _wm_form() == "full"


def wm_exceptions_enabled() -> bool:
    """The W / M EXCEPTIONS packs (ffseed_wm_exceptions, after the build is published; wm_served on bars-api): on unless
    FFSEED_WM is 0 or full."""
    return _wm_form() not in ("0", "full")


# ⭐ DUAL-PUBLISH (2026-12-19, format version 2: ffseed_format.T_BASE). A tab opened before the deploy runs the version 1
# reader until it reloads (members keep chart tabs open all day; the desktop app loads the live site), and that reader
# refuses a version 2 pack WHOLE: every symbol of D (and W / M) would wait on the network. So while it is on (the default)
# the builder publishes BOTH:
#   * version 1, byte for byte as before (series clipped at 1970 and named PARTIAL; deltas UFFSDLT2), at the SAME keys, named
#     where they always were (`tfs`, `ext`): the old reader sees nothing new;
#   * version 2 at `ffseed/<build>/v2/<tf>.ffs` (`v2/ext/D.ffs`, deltas `v2/<tf>.delta.ffs`, UFFSDLT3), named under the
#     manifest's `v2` field ({"tfs": {...}, "ext": {...}}), ONLY for a pack whose two versions differ (one with a `t_base`;
#     the W / M exceptions when their bytes differ). A new reader takes the `v2` entry, and on a 404 there that timeframe's
#     version 1 entry (never the network).
# The version 1 copy of a pack is the version 2 pack with each `t_base` symbol rebuilt as version 1 builds it and spliced in
# (`ffseed_parallel.PackPool.v1_of`): a few dozen series read again, not the pack.
# FFSEED_V1=0 RETIRES version 1 (see docs/charts/first-frame-seed-format.md section 8, "retiring version 1"): the old keys
# then hold version 2 and no `v2` field is written.
V2_DIR = "v2"


def dual_v1_enabled() -> bool:
    """Is the version 1 copy still published beside version 2 (FFSEED_V1, read per build; on unless "0")?"""
    return os.environ.get("FFSEED_V1", "1").strip() != "0"


_BUILD_SEG = re.compile(r"/(\d{8}T\d{4}Z)/")


def v2_entry(entry: dict) -> dict:
    """A manifest entry moved to its version 2 key and url (`.../<build>/v2/...`); no delta yet (`attach_delta`)."""
    out = {k: v for k, v in entry.items() if k != "delta"}
    for f in ("key", "url"):
        out[f], n = _BUILD_SEG.subn(rf"/\1/{V2_DIR}/", entry[f], count=1)
        if n != 1:
            raise SeedBuildError(f"no build in the {f} {entry[f]!r}")
    return out


def is_v2_entry(entry: dict) -> bool:
    return f"/{V2_DIR}/" in str(entry.get("key") or "")


def v2_view(m: Optional[dict]) -> Optional[dict]:
    """The manifest a version 2 reader reads: `m` with its `v2` entries laid over `tfs` / `ext` (a copy), or None."""
    if not m:
        return m
    v2 = m.get(V2_DIR) if isinstance(m.get(V2_DIR), dict) else {}
    out = dict(m)
    for side in ("tfs", "ext"):
        over = v2.get(side) if isinstance(v2.get(side), dict) else {}
        if over:
            out[side] = {**(m.get(side) or {}), **over}
    return out


def publish_tfs() -> Tuple[str, ...]:
    """The timeframes the nightly path builds and publishes: the six first-frame packs, then W and M."""
    return SEED_TFS + (WM_TFS if wm_enabled() else ())


#: ⭐ 1 / 5 / 15 / 30 at 1000 (2026-11-28, owner decision, zero-network switch PR 1.6). A device copy draws a view whole
#: only from COVER_ROWS (app/src/data/barStore/coverRows.js, 600) rows on: a 300-row copy never covered, so every
#: present-day intraday switch on a never-viewed ticker still waited for the network (60-90 ms). 1000 covers the default
#: view with its 200-bar lookback and leaves the depth join behind the left edge. Measured cost: section 7 of
#: docs/charts/first-frame-seed-format.md (+~67 MB of packs, one download per device; the nightly delta grows by
#: nothing: one session's bars a symbol either way). Pinned >= COVER_ROWS by tests/test_ffseed.py.
#: ⭐ D IS FULL DEPTH (2026-11-28, owner decision, zero-network switch PR 3.1: "no size or depth reduction"). The
#: device's D copy is the WHOLE served series (`daily_full_window`), so a D / W / M switch on a never-viewed ticker
#: needs no network at all: no deep history join (/api/bars-history), no 2,000-row tail. 60000 is the deep history
#: route's own ceiling (`/api/bars-history` `bars` le=60000); the deepest cap-universe series holds ~12,600 rows.
#: `FFSEED_DEPTH_D=350` (any value <= FIRST_PAINT_READ["D"]) restores the shallow first-paint window.
DEFAULT_DEPTH = {"1": 1000, "5": 1000, "15": 1000, "30": 1000, "60": 1000, "D": 60000, "W": 60000, "M": 60000}
#: The chart's first-paint ask per timeframe (app/src/utils/barsBackfill.js): intraday
#: `firstPaintBarsFor(tf, false)` = min(1199, max(600, ceil(target / (390/960)))), D = 600.
#: Pinned by tests/test_ffseed.py against the JS source.
FIRST_PAINT_READ = {"1": 960, "5": 1152, "15": 1152, "30": 1120, "60": 1138, "D": 600}
#: The W / M tail a chart's first answer is built from (barsBackfill.js FIRST_PAINT_BARS, as D): the window the serve
#: path's sanitizer and its daily overlay see. Kept apart from FIRST_PAINT_READ, which tests pin key for key.
WM_TAIL_READ = 600
READ_MAX = _int_env("FFSEED_READ_MAX", 20000)
MIN_SYMBOLS = _int_env("FFSEED_MIN_SYMBOLS", 1500)
#: ⭐ A FLOOR PER TIMEFRAME (2026-11-20). The worker's store holds 1-minute bars only for the symbols members
#: and the stream have touched (1,270 of the cap universe for the 2026-11-19 session), so one floor for every
#: timeframe refused the WHOLE first build at its first timeframe. A timeframe's floor is
#: `FFSEED_MIN_SYMBOLS_<tf>` when set, else its entry here, else MIN_SYMBOLS: a store that lost its daily or
#: hourly bars still never replaces a good build, and a symbol left out of a pack loads from the network.
MIN_SYMBOLS_BY_TF = {"1": 1000}


def floor_for(tf: str) -> int:
    """The symbol floor of one timeframe's pack (read at build time, so a variable change needs no deploy)."""
    tf = str(tf)
    return _int_env(f"FFSEED_MIN_SYMBOLS_{tf}", MIN_SYMBOLS_BY_TF.get(tf, MIN_SYMBOLS))


#: The timeframes packed only on proof that the as-of session is complete, and refused one at a time (see
#: the module doc): every intraday timeframe but 1m, which has its own pass and plan (`ffseed_onemin`).
GATED_TFS = tuple(tf for tf in SEED_TFS if tf not in ("1", "D"))   # (W / M are not SEED_TFS: never gated)


def absent_tfs() -> Tuple[str, ...]:
    """(2026-12-20) The timeframes the manifest's `absent` claim speaks for: the gated ones, and 1m. A symbol the fill pass
    proved has no 5m / 15m bars at the provider has no 1m either, and /api/bars answers its 1m no data with the same
    reason (sampled 12-20: 40 of 40 listed symbols, 20 `delisted`, 20 `no_provider_data`); a 1m visit to one waited on
    the network (EXAS, LOKV, CEPT in the 12-17 / 12-18 sweeps). A symbol a 1m pack holds is then never named, as one a
    gated pack holds. Off: FFSEED_ABSENT_1M=0 (the gated ones alone, as before)."""
    return GATED_TFS + (("1",) if os.environ.get("FFSEED_ABSENT_1M", "1").strip() != "0" else ())
#: Percent of a gated pack's symbols whose last bar must be the session's last regular bucket.
MIN_TAIL_PCT = _int_env("FFSEED_MIN_TAIL_PCT", 90)


def complete_floor(tf: str) -> float:
    """The completeness floor of one gated timeframe, a share in 0..1 (`FFSEED_MIN_TAIL_PCT_<tf>` in
    percent, else `FFSEED_MIN_TAIL_PCT`, default 90; read at build time)."""
    return max(0, min(100, _int_env(f"FFSEED_MIN_TAIL_PCT_{tf}", MIN_TAIL_PCT))) / 100.0


KEEP_BUILDS = _int_env("FFSEED_KEEP", 2)
BUILD_AFTER_MIN = _int_env("FFSEED_BUILD_AFTER_MIN", 20 * 60 + 15)
_SLEEP_SECONDS = _int_env("FFSEED_LOOP_SECONDS", 1800)
_BOOT_DELAY = _int_env("FFSEED_BOOT_DELAY", 300)
_MARKER_FILE = ".last_ffseed_session"
CONTENT_TYPE = "application/vnd.uct.ffseed"
EDGE_PATH = "/api/seed/v1"


class SeedBuildError(Exception):
    """A build is unfit to publish."""


class OldGridSeries(Exception):
    """A stored 60m series still on the old clock-hour grid (the serve path rebuilds it first)."""


def depth_for(tf: str) -> int:
    return _int_env(f"FFSEED_DEPTH_{tf}", DEFAULT_DEPTH[tf])


# --------------------------------------------------------------------------------------------
# session calendar (the server's own: api/services/rth_calendar.py)
# --------------------------------------------------------------------------------------------

def _et(ts: int) -> datetime:
    return datetime.fromtimestamp(int(ts), ET)


def is_rth_bar(ts: int) -> bool:
    """barTime.js `isRthBar`: 09:30 <= ET minute of the bar START < the day's regular close."""
    d = _et(ts)
    m = d.hour * 60 + d.minute
    return RTH_OPEN_MIN <= m < rth_close_min(int(d.strftime("%Y%m%d")))


def last_rth_bucket_ts(tf: str, asof: date) -> int:
    """Start (unix s) of the LAST regular-session bucket of `asof` on the stored grid of intraday `tf`:
    15:59 / 15:55 / 15:45 / 15:30 / 15:30 (the 60m half bar) on a full day, three hours earlier on an
    early close. The serve path's own reading (`bars_fetch.session_complete`: the bucket holding the
    last second before the regular close), so the two cannot disagree."""
    from api.services import bars_fetch
    _open_ts, close_ts = bars_fetch._session_window(asof, "rth")
    return int(bars_fetch._ext_bucket_start(str(tf), int(close_ts) - 1))


def last_closed_session(now: Optional[datetime] = None, after_min: int = RTH_CLOSE_MIN) -> date:
    """The newest trading day whose regular session closed at least `after_min` ET minutes into
    the day (default: at the close). Before that on a trading day: the previous trading day."""
    now = now or datetime.now(ET)
    d = now.date()
    if is_trading_day(d) and now.hour * 60 + now.minute >= max(after_min, rth_close_min(int(d.strftime("%Y%m%d")))):
        return d
    x = d - timedelta(days=1)
    for _ in range(30):
        if is_trading_day(x):
            return x
        x -= timedelta(days=1)
    return x


def next_session(asof: date) -> date:
    """The first trading day after `asof` (the device's `nextSessionISO`, same NYSE calendar)."""
    x = asof + timedelta(days=1)
    for _ in range(30):
        if is_trading_day(x):
            return x
        x += timedelta(days=1)
    return x


# --------------------------------------------------------------------------------------------
# the next session's splits (the device's split guard)
# --------------------------------------------------------------------------------------------
#
# A device holds the seed's bars, adjusted AS OF `asof`. On the next session the server's answer for a
# symbol that splits that day is on a new basis: every older bar is rescaled. The device store
# (app/src/data/deviceStore/engine.js `_basisHolds`) therefore uses its copy past `asof` only when the
# manifest's `splits` covers that next session and does not name the symbol, and fails CLOSED when the
# field is missing.
#
# WHERE THE BASIS COMES FROM. The store's bars are Massive aggregates fetched `adjusted=true`, which
# adjust for SPLITS ONLY (forward and reverse; never dividends or spin-offs), and the serve path heals a
# split factor the store missed from FMP's split list (`bars_sanitize._fetch_meta` -> `_meta_cached`).
# So a split is the only corporate action that rebases a served series, and the two lists that decide
# one are the ones read here:
#   1. Massive `/v3/reference/splits` for the execution dates that first price on the next session
#      (`_split_window`: the day after `asof` through that session, so a split the vendor dates on a weekend
#      or holiday is not missed) (`reference_corp_actions.fetch_confirmed_splits_strict`): one paginated read for the whole
#      market. Announced splits carry their future execution date, so it can answer at build time. It is
#      the PROOF source: only a complete answer (every page, no error) produces the field; any failure
#      OMITS it, so "no list" never reads as "no split".
#   2. The serve path's own FMP list, CACHE ONLY (the build never calls the vendor): adds a name when it
#      dates a split on the next session; it can never remove one, and its absence proves nothing.
#
# `symbols` is an OBJECT, symbol -> ratio (shares after per share before; null when the vendor gave no
# usable ratio), because that is what the device reads (`Object.keys(sp.symbols)` in `_splitsOf`): an
# array there would yield the keys "0", "1", ... and name nobody (fail OPEN). Symbols use the seed's own
# spelling (BRK-B), the device folds '.' to '-'.

#: Seconds one page of a split-list read may take inside the build. ⛔ The adapter's `timeout=None` DISABLES the HTTP
#: client's own default: a stalled socket then held the one seed-builder thread for ever (review of #3716), after the
#: packs were uploaded and before `latest.json` was written. Both of the build's split reads pass this.
SPLIT_READ_TIMEOUT_S = 20.0

#: Seconds one WHOLE split-list read may take, every page together. The per-page limit alone still allowed
#: 20 pages x 20 s on the one seed-builder thread (follow-up to the review of #3716): a vendor answering each page
#: just inside its limit held the build for minutes. Past this the read is a failure like any other: the next-session
#: list is omitted (devices keep their split guard closed) and W / M leave out the symbols with cold metadata.
SPLIT_READ_TOTAL_S = 60.0


class SplitReadTimeout(RuntimeError):
    """The split-list read did not finish inside `SPLIT_READ_TOTAL_S`."""


def _split_read(from_iso: str, to_iso: str, total: Optional[float] = None) -> List[dict]:
    """The vendor's confirmed splits in [from_iso, to_iso], every page under `SPLIT_READ_TIMEOUT_S` and the whole
    read under `SPLIT_READ_TOTAL_S` (wall clock). The read runs on a helper thread the build waits on for no longer
    than that; an answer arriving later is dropped (the helper is a daemon and ends at its own page limits: it
    writes nothing). The reader is resolved on the calling thread, so a test's stub is the one that runs."""
    from api.services import reference_corp_actions as rca
    fetch = rca.fetch_confirmed_splits_strict
    limit = SPLIT_READ_TOTAL_S if total is None else float(total)
    box: dict = {}

    def run() -> None:
        try:
            box["rows"] = fetch(from_iso, to_iso, timeout=SPLIT_READ_TIMEOUT_S)
        except BaseException as e:  # noqa: BLE001 - handed to the waiting thread, which raises it
            box["error"] = e

    t = threading.Thread(target=run, name="ffseed-split-read", daemon=True)
    t.start()
    t.join(limit)
    if t.is_alive():
        raise SplitReadTimeout(f"split list {from_iso}..{to_iso}: no complete answer in {limit:g} s")
    if "error" in box:
        raise box["error"]
    return box["rows"]


def _split_window(session_iso: str) -> Tuple[str, str]:
    """The execution dates whose split first prices on `session_iso`: (the trading day before it, it], i.e. from the
    calendar day after the previous session through the session itself. A row the vendor dates on a weekend or a
    holiday (an effective date that is not a trading day) still rebases the series from that session's first print,
    so an exact-date match would miss it (the device would keep a pre-split copy)."""
    d = date.fromisoformat(session_iso) - timedelta(days=1)
    for _ in range(30):
        if is_trading_day(d):
            break
        d -= timedelta(days=1)
    return (d + timedelta(days=1)).isoformat(), session_iso


def _massive_split_rows(session_iso: str) -> List[dict]:
    """Massive's confirmed splits whose execution date falls in `_split_window(session_iso)`."""
    return _split_read(*_split_window(session_iso))


def _fmp_cached_splits(sym: str) -> List[Tuple[str, float]]:
    from api.services import bars_sanitize
    with bars_sanitize.suppress_meta_warm():
        meta = bars_sanitize._meta_cached(sym)
    return list((meta or {}).get("splits") or [])


def next_session_splits(asof: date, symbols: Iterable[str], *,
                        massive_rows: Optional[Callable[[str], List[dict]]] = None,
                        fmp_cached: Optional[Callable[[str], List[Tuple[str, float]]]] = None,
                        ) -> Optional[dict]:
    """`{"session": <next trading day>, "symbols": {SYM: ratio}}` for every symbol of `symbols` with a
    split executing on the session after `asof`, or None when Massive could not answer completely (the
    manifest then carries no `splits` and devices keep their guard closed)."""
    session = next_session(asof).isoformat()
    massive_rows = massive_rows or _massive_split_rows
    fmp_cached = fmp_cached or _fmp_cached_splits
    try:
        rows = massive_rows(session)
    except Exception as e:  # noqa: BLE001 - any failure: no list, never an empty one
        log.warning("[ffseed] next-session splits unavailable for %s: %s", session, e)
        return None
    from api.services.massive import to_polygon_symbol
    from api.services.reference_corp_actions import split_ratio
    by_vendor: Dict[str, List[str]] = {}
    for sym in symbols:
        by_vendor.setdefault(to_polygon_symbol(sym), []).append(sym)
    named: Dict[str, Optional[float]] = {}
    lo, hi = _split_window(session)          # a weekend- or holiday-dated row prices on `session` too
    for r in rows:
        if not lo <= str(r.get("execution_date") or "")[:10] <= hi:
            continue
        for sym in by_vendor.get(str(r.get("ticker") or "").upper(), []):
            named[sym] = split_ratio(r.get("split_from"), r.get("split_to"))
    for group in by_vendor.values():
        for sym in group:
            if sym in named:
                continue
            try:
                hits = [ratio for d, ratio in fmp_cached(sym) if lo <= str(d)[:10] <= hi]
            except Exception:  # noqa: BLE001 - the supplement can only add names
                hits = []
            if hits:
                named[sym] = float(hits[0]) if hits[0] else None
    return {"session": session, "symbols": dict(sorted(named.items()))}


#: (2026-12-30) THE OPERATOR'S OWN NAMES FOR THAT LIST (worker; empty = nothing): `NAME:YYYY-MM-DD,NAME:YYYY-MM-DD`, the
#: day being the ticker's first session at its new price. WHY: a company announces a split days before the vendor lists it
#: (HCAI, 1 for 250 on 2027-01-04, 186 million shares a day, was not on the vendor's list three sessions ahead), and an
#: unlisted ticker's copy is painted at its old price all that day.
SPLITS_EXTRA_ENV = "FFSEED_SPLITS_EXTRA"


def with_extra_splits(sp: Optional[dict], symbols: Iterable[str]) -> Optional[dict]:
    """`sp` (the next session's list, as read) with the operator's names added whose day first prices on that session (the
    window of the vendor's rows, `_split_window`), without a ratio (null: the device and the deltas read the names). It ONLY
    adds: a listed name keeps its ratio, no list stays no list (devices then refuse every copy). A name none of `symbols`
    has, a past day and an entry that is not NAME:YYYY-MM-DD are passed over; one line a build says what became of each.
    Unset: `sp` itself."""
    raw = os.environ.get(SPLITS_EXTRA_ENV, "").strip()
    if not raw or not isinstance(sp, dict):
        return sp
    lo, hi = _split_window(sp["session"])
    packed = {str(s).upper().replace(".", "-"): s for s in symbols}
    said: Dict[str, List[str]] = {"named": [], "listed already": [], "for a later day": [], "ignored": []}
    more: Dict[str, None] = {}
    for item in filter(None, (x.strip() for x in raw.split(","))):
        name, _, day = (x.strip() for x in item.partition(":"))
        sym = packed.get(name.upper().replace(".", "-"))
        try:
            good = bool(name) and date.fromisoformat(day).isoformat() == day
        except ValueError:
            good = False
        if not good:
            said["ignored"].append(f"{item} (not NAME:YYYY-MM-DD)")
        elif day < lo:
            said["ignored"].append(f"{item} (past)")
        elif sym is None:
            said["ignored"].append(f"{item} (no such ticker in this build)")
        elif day > hi:
            said["for a later day"].append(item)
        elif sym in sp["symbols"] or sym in more:
            said["listed already"].append(sym)
        else:
            more[sym] = None
            said["named"].append(sym)
    log.warning("[ffseed] split list for %s, %s: %s", sp["session"], SPLITS_EXTRA_ENV,
                "; ".join(f"{k} {', '.join(v)}" for k, v in said.items() if v) or "empty")
    return {**sp, "symbols": dict(sorted({**sp["symbols"], **more}.items()))} if more else sp


#: (2026-12-30) THE SPLITS THIS STORE STILL LACKS (worker): "1" = their tickers join that list, "dry" = the log line alone,
#: anything else = off. WHY: the split check (`split_auto`) puts a ticker on today's prices whole or leaves it whole on the
#: old ones, "refused" or "waiting", for as many nights as that takes (ONCY 1 for 40: 459 days of 2004 to 2006 it cannot
#: place; MTXL 1 for 8, made with a change of name). The vendor's list names such a split for its first day alone: from
#: the second day on the device painted every day before it at a fortieth of its price, beside the right new ones.
SPLITS_UNMENDED_ENV = "FFSEED_SPLITS_UNMENDED"
#: a refused split this young is named even if no stored timeframe jumps by it: its own first day may not have been stored
#: when the check looked, and a series that ends before it shows no jump yet
UNMENDED_DAYS = 7
#: the most failed and refused tickers this may name in one night (seven on 2026-12-30). A record that names more is taken for a
#: broken one and adds none of them: copies that are right are never lost in bulk. A person who has read the names raises it.
#: ⛔ A split of the last UNMENDED_DAYS the check WAITS for (the vendor lists it, its prices are not there yet) does not count and
#: is always named: 25 and more in a day are listed on five days a year (50 on 2026-10-26), and on an evening its vendor is
#: late, that is the very list this is for
SPLITS_UNMENDED_MAX_ENV = "FFSEED_SPLITS_UNMENDED_MAX"
UNMENDED_MAX = 25


def with_unmended_splits(sp: Optional[dict], symbols: Iterable[str], asof: date) -> Optional[dict]:
    """`sp` with every ticker added whose split the check's own record has as waiting, failed or refused, without a ratio
    (as the operator's names): devices then refuse all its copies and the server answers. A refused one of UNMENDED_DAYS
    ago or more that no stored timeframe jumps by keeps them: it could only not be PROVEN (`split_auto.summary`). It ONLY
    adds, no list stays no list, and a record that cannot be used adds nobody; one with more than UNMENDED_MAX failed and
    refused tickers adds none of those, only the young splits it waits for. One line a build names them all."""
    how = os.environ.get(SPLITS_UNMENDED_ENV, "").strip().lower()
    if how not in ("1", "dry") or not isinstance(sp, dict):
        return sp
    head = f"[ffseed] split list for {sp['session']}, {SPLITS_UNMENDED_ENV}={how}"
    try:
        from api.services import split_auto
        from api.services.massive import to_polygon_symbol
        record = split_auto._load()
        # ⛔ not `tick`: that is a function here, and the reach check (tests/test_bars_api_closure.py) goes by the name
        said, seen = record.get("tickers") or {}, split_auto.summary(record)
        young = (asof - timedelta(days=UNMENDED_DAYS)).isoformat()
        late = {x for x in seen["waiting"] if said[x]["ex"] > young}
        waits = sorted({*seen["unrepaired"], *seen["waiting"],
                        *(x for x in seen["unproven"] if said[x]["ex"] > young)})
        kept = sorted(set(seen["unproven"]) - set(waits))
        packed: Dict[str, List[str]] = {}
        for sym in symbols:
            packed.setdefault(to_polygon_symbol(sym), []).append(sym)
        named = {x: f"{x} ({said[x]['ex']} {said[x]['state']}{'' if x.upper() in packed else ', not packed'})" for x in waits}
    except Exception as e:  # noqa: BLE001 - the build goes on with the list it has
        log.warning("%s: the split check's record cannot be used (%s): nobody is added", head, type(e).__name__)
        return sp
    most = _int_env(SPLITS_UNMENDED_MAX_ENV, UNMENDED_MAX)
    doubt = [x for x in waits if x not in late]
    if len(doubt) > most:
        log.warning("%s: ALERT the split check's record names %d failed or refused tickers, more than %d (%s): none of them is "
                    "added. The first: %s", head, len(doubt), most, SPLITS_UNMENDED_MAX_ENV,
                    ", ".join(named[x] for x in doubt[:12]))
        waits = sorted(late)
        if not waits:
            return sp
    more = {sym: None for x in waits for sym in packed.get(x.upper(), ())}
    log.warning("%s: %d %s for the server: %s%s%s", head, len(waits), "wait" if how == "1" else "would wait",
                ", ".join(named[x] for x in waits) or "none", f"; refused without a jump, copies kept: {', '.join(kept)}" if kept else "",
                "" if said else " (the record is empty)")
    return {**sp, "symbols": dict(sorted({**more, **sp["symbols"]}.items()))} if more and how == "1" else sp


def session_ymd_of(bar: dict, tf: str) -> int:
    t = bar.get("t")
    if tf in fmt.DATE_TFS:
        return int(str(t)[:10].replace("-", ""))
    return int(_et(int(t)).strftime("%Y%m%d"))


def period_start_ymd(bar: dict, tf: str) -> int:
    """The first calendar day of the period a D / W / M bar stands for: the day itself, the Monday of a weekly bar
    (its `t` is the week's Friday), the first of the month (a monthly bar's own `t`)."""
    ymd = session_ymd_of(bar, tf)
    if tf != "W":
        return ymd
    d = date(ymd // 10000, ymd // 100 % 100, ymd % 100) - timedelta(days=4)
    return int(d.strftime("%Y%m%d"))


def wm_key_of(tf: str, ymd: int) -> int:
    """The `t` (YYYYMMDD) of the W / M bar holding the day `ymd`: the Friday of its ISO week, the first of its month
    (the server's own keys: bars_fetch `_wm_key_of`, pinned equal by tests/test_ffseed_wm.py)."""
    d = date(int(ymd) // 10000, int(ymd) // 100 % 100, int(ymd) % 100)
    if tf == "W":
        y, w, _ = d.isocalendar()
        return int(date.fromisocalendar(y, w, 5).strftime("%Y%m%d"))
    return int(d.strftime("%Y%m") + "01")


def reaches_asof(bar: dict, tf: str, asof_ymd: int) -> bool:
    """Is `bar` the newest one a pack as of `asof_ymd` may end with? D and intraday: a bar of that session. W / M: the
    bar of the period HOLDING that session."""
    if tf in WM_TFS:
        return session_ymd_of(bar, tf) == wm_key_of(tf, asof_ymd)
    return session_ymd_of(bar, tf) >= asof_ymd


# --------------------------------------------------------------------------------------------
# selection
# --------------------------------------------------------------------------------------------

def unapplied_splits(sym: str, bars: List[dict]) -> list:
    """The declared splits an INTRADAY window shows unapplied (`[(boundary session, ratio)]`; [] when none), asked of
    THE one detector (`bars_sanitize.intraday_unadjusted_splits`) with the splits the serve path heals a daily for
    (`bars_sanitize._serve_splits` over the cached metadata: no vendor call, its warm suppressed). Never raises: a
    window that cannot be judged is packed as before.

    ⛔ WHY (2026-12-13, SITM 60m): the device paints its pack, and its split guard (`next_session_splits`) closes only
    for a split on the NEXT session: it trusts that every older split is already in the pack's bars. The packs are read
    from the worker's store, whose intraday rows are adjusted as of the fetch that wrote them (`intraday_split_heal`
    writes only what is allowlisted), so a split a few sessions old can sit inside a window as a cliff: SITM's 3:1
    (December 2026) was packed at ~445 before it and ~148 after, while `/api/bars` answered ~148 throughout, and the
    device's chart redrew 25 candles 83 ms after its first paint (rig v3 20261213T0748Z). Such a symbol is left out of
    that timeframe (`basis`): the server answers it, and a missing copy is better than a wrong one."""
    try:
        from api.services import bars_sanitize
        with bars_sanitize.suppress_meta_warm():
            S = str(sym).upper()
            splits = bars_sanitize._serve_splits(S, bars_sanitize._meta_cached(S))
            return bars_sanitize.intraday_unadjusted_splits(bars, splits) if splits else []
    except Exception as e:  # noqa: BLE001 - one symbol's metadata never sinks the build
        log.info("[ffseed] %s: the split check could not run (%s)", sym, type(e).__name__)
        return []


def select_window(served: List[dict], tf: str, n: int, asof_ymd: int) -> List[dict]:
    """The newest `n` bars of a served series that the seed holds: sessions <= as-of, and for
    intraday the regular-session view (a bar whose `t` is not a number is never intraday)."""
    out = []
    for b in served:
        t = b.get("t")
        if tf in fmt.DATE_TFS:
            # (W / M: a period that BEGAN by the as-of day; its `t`, the week's Friday, may lie after it)
            if not isinstance(t, str) or period_start_ymd(b, tf) > asof_ymd:
                continue
        else:
            if isinstance(t, bool) or not isinstance(t, (int, float)):
                continue
            if session_ymd_of(b, tf) > asof_ymd or not is_rth_bar(int(t)):
                continue
        out.append(b)
    return out[-n:] if n > 0 else []


#: `store_read`'s row count for a copy CUT at a gap (see there): more than any ask, so it never reads as every stored row.
CUT = 1 << 62


def store_read(sym: str, tf: str, count: int) -> Tuple[List[dict], int]:
    """(served bars, stored rows read: fewer than `count` ONLY when they are every stored row) through the `/api/bars`
    warm path. ⛔ (2026-12-10) An intraday series is cut at the first gap of over 7 days that nothing proves empty
    (`bars_fetch.read_newest`): the rows behind the gap are stored, and the served chart holds them as soon as the
    server has asked the provider about the gap. Counted after the cut, such a copy read as every stored row and was
    named the whole series (`rth_whole`), so a device drew the short copy at once and the chart then filled in. It
    counts `CUT` rows instead: no claim is made of it, and no deeper read is tried (the same run ends every one).
    Zero provider calls:
    `suppress_meta_warm` keeps a cold-metadata daily sanitize on the metadata-free path (the same
    path the serve takes for that request) instead of scheduling a vendor fetch, exactly as the
    barspack builder does."""
    from api.services import bars_fetch, bars_sanitize, bars_sqlite
    rows, stored = bars_fetch.read_newest(sym, tf, count, with_raw=True)   # the serve path's read (no island spliced in)
    if not rows:
        return [], 0
    read = CUT if len(rows) < stored else len(rows)
    if tf == "60" and any(bars_sqlite.is_old_grid_60m_ts(r[0]) for r in rows):
        # `/api/bars` never serves the pre-2026-11-10 clock-hour layout: it REBUILDS the series from
        # 15m/30m first (a store write). The seed never writes: it leaves the symbol out.
        raise OldGridSeries(sym)
    with bars_sanitize.suppress_meta_warm():
        return bars_fetch._fmt_sqlite_bars(rows, tf, sym), read


def seed_window(sym: str, tf: str, n: int, asof_ymd: int,
                read: Callable[[str, str, int], Tuple[List[dict], int]] = store_read,
                read_max: int = READ_MAX) -> List[dict]:
    """The seed's bars for (sym, tf): read the chart's first-paint window and grow it until it
    holds `n` selectable bars or the store has no more rows."""
    return seed_window_all(sym, tf, n, asof_ymd, read=read, read_max=read_max)[0]


def seed_window_all(sym: str, tf: str, n: int, asof_ymd: int,
                    read: Callable[[str, str, int], Tuple[List[dict], int]] = store_read,
                    read_max: int = READ_MAX) -> Tuple[List[dict], bool]:
    """(`seed_window`'s bars, were they selected from EVERY stored row?). True only when the last read came back
    shorter than it asked for: the store holds nothing older. A read that stopped at `read_max`, or at a gap (`CUT`),
    proves nothing."""
    count = FIRST_PAINT_READ[tf]
    while True:
        served, raw = read(sym, tf, count)
        sel = select_window(served, tf, n, asof_ymd)
        if len(sel) >= n or raw < count or raw == CUT or count >= read_max:
            return sel, raw < count
        count = min(read_max, count * 2)


# --------------------------------------------------------------------------------------------
# the full-depth daily window (PR 3.1)
# --------------------------------------------------------------------------------------------
#
# WHAT A DAILY CHART HOLDS once its history has joined: the tail (/api/bars, the newest rows through the serve
# formatter) and, OLDER than the tail's first bar, the sealed history (/api/bars-history: the worker's whole stored
# series through the SAME formatter, `bars_fetch._fmt_sqlite_bars`), spliced by the client's seam rule
# (utils/historyPrepend.prependOlder): refused WHOLE when the two closes at the tail's first bar differ by more than
# 2% (utils/barsMerge._closeMismatch), and the split then off for that key, which asks the full depth from
# /api/bars (the same formatter over the whole series again). This builds exactly that, on the worker's store:
#   tail   = the chart's first-paint read (FIRST_PAINT_READ["D"] rows), as the shallow seed always read it;
#   deep   = one read of the whole series (`n` rows, the history route's ceiling);
#   joined = deep's bars older than the tail's first + the tail, or deep alone where the seam refuses.
# A symbol whose store read returned fewer than `n` rows holds nothing older: its window is WHOLE (the pack's
# `whole`, ffseed_format); one that filled `n` is `partial` and the device still joins its history.

SEAM_MISMATCH = 0.02          # utils/barsMerge._closeMismatch: > 2% at the shared bar refuses the join


def _seam_refuses(deep_bar: Optional[dict], tail_bar: dict) -> bool:
    if not deep_bar:
        return False
    try:
        a, b = float(tail_bar["c"]), float(deep_bar["c"])
    except (KeyError, TypeError, ValueError):
        return False
    return b != 0 and abs(a - b) / abs(b) > SEAM_MISMATCH


def join_daily(deep: List[dict], tail: List[dict]) -> List[dict]:
    """The chart's daily series from its sealed history and its tail (see the block above)."""
    if not tail:
        return list(deep)
    if not deep:
        return list(tail)
    first = tail[0].get("t")
    seam = next((b for b in deep if b.get("t") == first), None)
    if _seam_refuses(seam, tail[0]):
        return list(deep)
    return [b for b in deep if isinstance(b.get("t"), str) and b["t"] < first] + list(tail)


def daily_full_window(sym: str, n: int, asof_ymd: int,
                      read: Callable[[str, str, int], Tuple[List[dict], int]] = store_read) -> Tuple[List[dict], bool]:
    """(the full-depth daily window of `sym`, whole?). `whole`: the store holds fewer than `n` rows, so nothing older
    exists (the window starts at the series' first served bar)."""
    count = FIRST_PAINT_READ["D"]
    tail, raw_tail = read(sym, "D", count)
    if raw_tail < count:
        deep, raw = tail, raw_tail                 # one read already holds every stored row
    else:
        deep, raw = read(sym, "D", n)
    sel = select_window(join_daily(deep, tail), "D", n, asof_ymd)
    return sel, raw < n


#: The oldest date a pack holds (ffseed_format.T_BASE).
PACK_FLOOR_ISO = fmt.iso_of_day_seconds(fmt.T_BASE)


#: (2026-12-19, DUAL-PUBLISH) the floor of a VERSION 1 pack: what this builder clipped at until format version 2, and still
#: does for the v1 copy it keeps publishing at the old keys (`dual_v1_enabled`, build_tf `v1=True`).
V1_FLOOR_ISO = "1970-01-01"


def clip_before_floor(bars: List[dict], tf: str, floor_iso: str = PACK_FLOOR_ISO) -> Tuple[List[dict], bool]:
    """(`bars` without the rows dated before the format's floor (1800-01-01, ffseed_format.T_BASE), were any dropped?).
    A dropped row makes the symbol PARTIAL (the caller clears `whole`): its device copy joins its older history.
    (2026-12-05 .. 12-19 this clipped at 1970-01-01, when the format held no time before it: BA, CAT, DIS, IBM, JNJ, PG ...
    were packed from 1970 on as partial, so their device D stopped at 1970 and they had no device W / M at all. Since
    format version 2 (a per-symbol `t_base`) a series from before 1970 is packed WHOLE.) Only D / W / M can reach that
    far back; anything else is returned as it came. `floor_iso` V1_FLOOR_ISO: the version 1 copy (DUAL-PUBLISH), clipped
    exactly as before 2026-12-19."""
    if tf not in fmt.DATE_TFS or not bars:
        return bars, False
    floor_t = fmt._day_seconds(floor_iso)

    def old(b: dict) -> bool:
        t = b.get("t")
        if isinstance(t, str):
            return t[:10] < floor_iso
        return isinstance(t, (int, float)) and not isinstance(t, bool) and t < floor_t

    if not old(bars[0]):
        return bars, False
    kept = [b for b in bars if not old(b)]
    return kept, True


# ⭐ (2026-12-21) WHOLE NEEDS A PROOF WHERE THE STORE IS NO DEEPER THAN ONE FIRST-PAINT READ. `daily_full_window` calls a
# copy whole when the store "holds nothing older" (fewer rows than it was asked for). That is a statement about THIS
# worker's store, and a store that holds only what one first-paint fetch brought (FIRST_PAINT_READ["D"] rows or fewer)
# has never been asked for its history: build 20261219T1041Z named LXP (599 rows from 2024-06; the series starts 1993),
# NATH, PCRX, QRVO, LBRDK, CCO, NWE, BLFS, HTO (599 of 5,124) ... WHOLE: at least 16 of the main D pack's tickers
# (read 2026-12-21 against /api/bars-history), 13 of them series that had ended. A device then draws the short copy as
# the whole series and asks no deep join (barStore `wholeFrom`). Two days later this worker's store held their whole
# history (LXP 8,312 rows), so the next build carries it: by the store's luck, not by a rule.
# So such a copy is whole only when the stored daily is KNOWN to reach the series' start, by the history route's own
# rule (routers/bars `_history_known_complete`: the deep graft landed, the deep warm persisted that the series starts
# there, or the first bar is the listing). Otherwise it is packed PARTIAL (the device joins its history from the
# server), and the build ASKS FOR ITS HISTORY once its packs are built (`ask_history`: the history route's own deep
# warm, `bars_fetch.kick_history_deep_warm`: bounded, deduped, never waited on, worker only; it persists the proof
# when the provider's answer proves the start), so a later build names it whole or holds the deeper series. Nothing
# else would: the route's own ask is behind BARS_HISTORY_PARTIAL_UNTIL_DEEP_ENABLED and the proof backfill behind
# HISTORY_PROOF_BACKFILL_ENABLED, both unset in production (read 2026-12-21). A copy deeper than one first-paint read
# keeps the rule above (a deeper read has landed: 320 main dailies sit at the vendor's floor, unproven and as deep as
# the server serves them). Counted (`unproven`), each named on a line. The pack's own reads make no provider call.
# FFSEED_D_WHOLE_PROOF=0 turns it off (read per build).
def d_whole_proof_enabled() -> bool:
    return os.environ.get("FFSEED_D_WHOLE_PROOF", "1").strip() != "0"


def series_start_proven(sym: str) -> bool:
    """Is the stored daily of `sym` KNOWN to reach the series' start (the history route's own rule)? Any doubt: no."""
    try:
        from api.routers import bars as _r
        return bool(_r._history_known_complete(str(sym).upper(), "D"))
    except Exception:  # noqa: BLE001 - a proof that cannot be read is no proof
        return False


# ⭐ (2026-12-24, FFSEED_START_FROM_SERVED; DARK until armed after review and an A/B) THE START PROVED FROM THE SERVED
# WINDOW. Build 20261224T0754Z packed 36 main dailies PARTIAL for good (and so had no device W / M: 96.91% M coverage,
# under the 97% floor): REUSED TICKERS and spin-offs (SNDK 3,658 rows stored from 2003-09-10 against 468 served from the
# 2025-02-13 listing; Q 3,336 against 292; VSNT 2,539 against 258). The store holds the earlier holder's rows from the
# vendor's floor, the serve formatter trims them at the listing, and `series_start_proven` asks about the STORE's first
# row (routers/bars `_history_known_complete`: `_floor_pinned`), which no deep warm can ever move.
# Armed, a copy the store proof refused is WHOLE when the SERVED window's first bar (what the device holds) is the
# series' start by EVERY known source (`served_start_proven`): the lake's current-company start
# (api/data/bars_series_start.json, `bars_series_start.start_of`) and the cached listing date (`bars_sanitize`, read
# only, no metadata warm), each within START_SLACK_DAYS of that bar. No source known, or any source elsewhere (a SPAC's
# units date, an earlier entity's listing: NBIS 2011 against 2024): PARTIAL, as before. ⛔ STRICT ON PURPOSE: a WHOLE
# copy is one the device never asks older history for. Counted (`served_start`), named on a line.
START_FROM_SERVED_ENV = "FFSEED_START_FROM_SERVED"
START_SLACK_DAYS = 7


def start_from_served_enabled() -> bool:
    return os.environ.get(START_FROM_SERVED_ENV, "0").strip() == "1"


def _bar_day(t) -> Optional[date]:
    if isinstance(t, bool):
        return None
    if isinstance(t, str) and len(t) >= 10:
        return date.fromisoformat(t[:10])
    if isinstance(t, (int, float)):
        return date.fromisoformat(fmt.iso_of_day_seconds(int(t)))
    return None


def known_series_starts(sym: str) -> List[Tuple[str, date]]:
    """[(source, the day the symbol's series starts)] from every source that knows: "lake" (the current company's first
    day, `bars_series_start`) and "ipo" (the cached listing date; never a metadata fetch). [] when none knows, and for
    a symbol the lake stitches a predecessor into."""
    tu = str(sym or "").strip().upper()
    out: List[Tuple[str, date]] = []
    from api.services import bars_series_start as _start
    if tu in _start._stitched():
        # ⛔ (review of #6386, M1) the lake stitches the SAME company's earlier bars in front of this symbol's current
        # start (RBC from 2005 before its 2022 start; CALY, META, PTC ...): the server never states its first row as the
        # series' start (bars_series_start WHAT THE SERVER STATES), so neither does this. Nothing known: PARTIAL.
        return []
    hit = _start.start_of(tu)
    if hit:
        out.append(("lake", date.fromisoformat(str(hit[0])[:10])))
    from api.services import bars_sanitize as _bsan
    with _bsan.suppress_meta_warm():
        meta = _bsan._meta_cached(tu)
    ipo = str((meta or {}).get("ipo") or "")[:10] if isinstance(meta, dict) else ""
    if len(ipo) == 10 and ipo[4] == "-" and ipo[7] == "-":
        out.append(("ipo", date.fromisoformat(ipo)))
    return out


def served_start_proven(sym: str, first_t) -> bool:
    """Is `first_t` (the served window's first bar) the start of `sym`'s series by EVERY source that knows it, at least
    one knowing (see THE START PROVED FROM THE SERVED WINDOW)? Any doubt: no."""
    try:
        first = _bar_day(first_t)
        starts = known_series_starts(sym)
        if first is None or not starts:
            return False
        return all(abs((first - day).days) <= START_SLACK_DAYS for _src, day in starts)
    except Exception:  # noqa: BLE001 - a proof that cannot be read is no proof
        return False


# ⭐ (2026-12-30, FFSEED_DAILY_START; off until armed) THE START HELD AGAINST BARS-API'S OWN ANSWER. Both proofs above ask
# this worker's store and what is known of the listing. What a device can ever be given is the daily bars-api serves and
# the history THIS store answers (/api/bars-history); so a copy that starts on the first day of bars-api's answer, or
# before it, has nothing older to ask for, whatever a listing date says (a SPAC's common, a reused ticker). And a copy
# that starts later lacks days members are served, however many rows it has: 368 of the 12,816 whole copies of build
# 20261229T0754Z (QQQ from 2006 against 1999, KO from 1976 against 1962). `ffseed_daily_start` (the worker, before the
# packs) reads bars-api's answer for the names in question, adds the days this store lacks, and leaves its findings in
# DAILY_START_FILE; the D build only reads that file.
DAILY_START_ENV = "FFSEED_DAILY_START"
DAILY_START_FILE = "ffseed_daily_start.json"
#: findings older than this many days are none
DAILY_START_DAYS = 10


def daily_start_mode() -> str:
    """"off" (the default) | "dry" | "on" | "undo". Only the exact values arm it."""
    return {"1": "on", "dry": "dry", "undo": "undo"}.get(os.environ.get(DAILY_START_ENV, "0").strip().lower(), "off")


def daily_starts(asof: date) -> Optional[Callable[[str, object], Optional[bool]]]:
    """What the pass found, as `said(symbol, its copy's first bar's t)`: True, the daily bars-api answers starts no earlier
    (the copy is the whole series); False, it starts earlier, or the name must wait for a deeper history (never whole);
    None, nothing found (the other rules decide). None instead of a function where it is not armed or left nothing."""
    if daily_start_mode() != "on":
        return None
    try:
        with open(os.path.join(os.environ.get("DATA_DIR", "/data"), DAILY_START_FILE), encoding="utf-8") as f:
            rec = json.load(f)
        if not 0 <= (asof - date.fromisoformat(rec["asof"])).days <= DAILY_START_DAYS:
            return None
        names = {str(s): (date.fromisoformat(r["first"]), bool(r["whole"])) for s, r in rec["names"].items()
                 if r["whole"] is not None}
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        return None

    def said(sym: str, first_t) -> Optional[bool]:
        r, day = names.get(str(sym).upper()), _bar_day(first_t)
        return None if r is None or day is None else r[1] and day <= r[0]
    return said


# ⭐ (2026-12-24) EVERY ASK IS A WARM THAT STARTED, AND THE REST WAIT THEIR TURN. `kick_history_deep_warm` returned True
# whatever happened to the job, and the deep-fill pool holds 2 slots taken with no wait: the build's loop of 70 asks
# started ~2 and dropped the rest silently, while the log said "asked for 70" (the whole store held 3 history proofs).
# Now an ask counts only when its warm STARTED (`bars_fetch.history_warm_kick`), and a name refused for want of a slot
# is queued: ONE background drain asks them one at a time, the next only once its own warm has finished (so it never
# holds more than one of the pool's slots: a member's history ask keeps the other), until the queue is empty or
# FFSEED_ASK_HISTORY_DRAIN_S has passed since it began. A name still refused then is asked again by the next build that
# packs it partial. Worker only; never raises.
# ⛔ (review of #6386, H1) DARK: FFSEED_ASK_HISTORY_DRAIN_S defaults to 0 (no drain, the immediate asks only), because
# armed it is up to ~700 deep vendor reads a night (the ext pack's unproven names too). And armed it NEVER RUNS
# MID-BUILD: `ask_history` only queues; the drain is started by the builder loop's turn (`drain_due`, after the turn's
# build, publish, W / M and share steps), only once the published manifest carries its W / M (or they are off), and it
# pauses while a build runs (`building()`).
# ⛔ A NAME NO WARM CAN PROVE IS NEVER ASKED (`warm_can_prove`, immediate asks too): a daily whose stored first row is
# on the vendor's floor (`_floor_pinned`: the history route refuses it whatever a warm finds; the reused tickers of
# THE START PROVED FROM THE SERVED WINDOW), and a SPAC's common: its first row more than a week but no more than
# LISTING_LAG_DAYS after the cached listing (the units' date: M2b refuses it for good, the vendor has no common before
# it) AND the store holds a units or warrants sibling that listed with it (`_spac_sibling_listed`). Counted on the line
# (`skipped`).
# ⛔ (review of #6386, R2-1) THE LAG ALONE IS NOT A SPAC: a store whose daily starts weeks after an ordinary listing
# (rows from the daily ingest, not a first-paint read reaching back) falls in the same band, and a deep warm fills it
# and proves it. So the skip needs the sibling too; no sibling, no metadata, no rows: ASK.
LISTING_LAG_DAYS = 183
#: the units' and warrants' symbols a SPAC lists beside its common (dotted: NYSE; bare: Nasdaq)
SPAC_SIBLING_SUFFIXES = (".U", "U", ".WS", "WS")
ASK_DRAIN_POLL_S = 2.0
ASK_QUEUE_MAX = 5000
_ask_lock = threading.Lock()
_ask_q: Dict[str, None] = {}                 # ordered, deduped: the names waiting for a slot
_ask_state = {"thread": None, "started": 0, "dropped": 0}


# ⛔ (review of #6386, R2-2) THE DRAIN WAITS FOR EVERY VENDOR PASS, NOT ONLY THE BUILD. `building()` covers the build,
# its passes and its W / M; the 1m pass, the 1m and the extended packs' post-market catch-ups (`tick`) and the 1m depth
# top-up (`_rest`, armed 12-23) ran outside it, so an armed drain warmed through them. Each now runs inside
# `_vendor_pass()`, and the drain reads ONE signal, `drain_paused()`: a new pass needs only the same `with`.
_pass_lock = threading.Lock()
_passes = {"n": 0}


class _VendorPass:
    def __enter__(self):
        with _pass_lock:
            _passes["n"] += 1
        return self

    def __exit__(self, *exc):
        with _pass_lock:
            _passes["n"] -= 1
        return False


def _vendor_pass() -> _VendorPass:
    """`with _vendor_pass():` around a vendor pass the history-ask drain must not overlap (see THE DRAIN WAITS)."""
    return _VendorPass()


def drain_paused() -> bool:
    """Must the history-ask drain wait: a build (`building()`) or another vendor pass (`_vendor_pass`) is running?"""
    with _pass_lock:
        n = _passes["n"]
    return building() or n > 0


def ask_drain_seconds() -> int:
    # literal name, so the knob ledger's AST scan sees it read (tests/test_flag_ledger_knobs.py); `_int_env` hides it
    try:
        return max(0, int(os.environ.get("FFSEED_ASK_HISTORY_DRAIN_S", "") or 0))
    except (TypeError, ValueError):
        return 0


def _ymd_day(v) -> date:
    s = str(int(v))
    return date(int(s[:4]), int(s[4:6]), int(s[6:8]))


def _spac_sibling_listed(tu: str, ipo: date, first: date) -> bool:
    """Does the store hold a units / warrants sibling of `tu` (SPAC_SIBLING_SUFFIXES) whose first daily is within
    START_SLACK_DAYS of `tu`'s cached listing (the units list on it) or of `tu`'s own first row (the warrants list with
    the common)? ⛔ A bare `XU` / `XWS` can be an unrelated company (BBU, ATTU): one that did not list WITH `tu` is no
    evidence."""
    from api.services import bars_sqlite as _bs
    for suf in SPAC_SIBLING_SUFFIXES:
        f = _bs.get_first_ts(tu + suf, "D")
        if f is None:
            continue
        day = _ymd_day(f)
        if abs((day - ipo).days) <= START_SLACK_DAYS or abs((day - first).days) <= START_SLACK_DAYS:
            return True
    return False


def warm_can_prove(sym: str) -> bool:
    """Can a deep warm ever prove the start of `sym`'s stored daily (see A NAME NO WARM CAN PROVE)? Any doubt: yes
    (asking costs one warm; never asking costs the proof for good)."""
    try:
        tu = str(sym or "").strip().upper()
        from api.services import deep_history_warm as _dhw
        if _dhw._floor_pinned(tu, "D"):
            return False
        from api.services import bars_sanitize as _bsan, bars_sqlite as _bs
        with _bsan.suppress_meta_warm():
            meta = _bsan._meta_cached(tu)
        ipo = str((meta or {}).get("ipo") or "")[:10] if isinstance(meta, dict) else ""
        first = _bs.get_first_ts(tu, "D")
        if len(ipo) != 10 or first is None:
            return True
        first_d, ipo_d = _ymd_day(first), date.fromisoformat(ipo)
        if not START_SLACK_DAYS < (first_d - ipo_d).days <= LISTING_LAG_DAYS:
            return True
        return not _spac_sibling_listed(tu, ipo_d, first_d)     # the lag alone: ask (R2-1)
    except Exception:  # noqa: BLE001
        return True


def _kick(sym: str) -> str:
    from api.services import bars_fetch
    return bars_fetch.history_warm_kick(sym, "D")


def ask_history(tf: str, stats: Optional[dict]) -> int:
    """The deep warm asked for each daily `stats` (a D pack's) packed PARTIAL for want of a proven start
    (`unproven_names`): how many warms STARTED. A name refused for want of a slot is queued for the drain (see EVERY ASK
    IS A WARM THAT STARTED). The worker only (the store's leader); never raises."""
    names = (stats or {}).get("unproven_names") or ()
    if tf != "D" or not names or os.environ.get("WORKER_ENABLED") != "1":
        return 0
    asked = skipped = 0
    busy: List[str] = []
    for s in names:
        su = str(s).upper()
        if not warm_can_prove(su):
            skipped += 1
            continue
        try:
            why = _kick(su)
        except Exception:  # noqa: BLE001 - a warm never costs a build
            why = "bad"
        if why == "started":
            asked += 1
        elif why == "busy":
            busy.append(su)
    queued = _queue_asks(busy)
    log.warning("[ffseed] tf=D: %d copies packed PARTIAL for want of a proven start, %d no warm can prove (not asked), "
                "the deep warm started %d, %d wait for a slot (%d queued for the drain): %s", len(names), skipped, asked,
                len(busy), queued,
                ",".join(sorted(str(s).upper() for s in names)))
    return asked


def _queue_asks(names: List[str]) -> int:
    """Queue `names` for the drain (started later by `drain_due`, never here): how many were queued (0 with it off)."""
    if not names or ask_drain_seconds() <= 0:
        return 0
    n = 0
    with _ask_lock:
        for s in names:
            if s not in _ask_q and len(_ask_q) < ASK_QUEUE_MAX:
                _ask_q[s] = None
                n += 1
    return n


def _wm_out(m: Optional[dict]) -> bool:
    """Does the published manifest `m` carry its W / M (or are the W / M exceptions off)?"""
    if not wm_exceptions_enabled():
        return m is not None
    return m is not None and bool(((m.get("tfs") or {}).get("W") or {}).get("exceptions"))


def _start_drain():
    t = threading.Thread(target=_drain_asks, daemon=True, name="ffseed-ask-history")
    t.start()
    return t


def drain_due(*, manifest: Optional[Callable[[], Optional[dict]]] = None) -> bool:
    """The builder loop's turn, once its steps are done: start the drain when it is armed, holds names, is not running,
    no build or vendor pass is running (`drain_paused`), and the published build carries its W / M. Returns whether it
    started. Never raises."""
    try:
        if ask_drain_seconds() <= 0 or drain_paused():
            return False
        with _ask_lock:
            t = _ask_state["thread"]
            if not _ask_q or (t is not None and t.is_alive()):
                return False
        if not _wm_out((manifest or _read_published_manifest)()):
            return False
        with _ask_lock:
            _ask_state["thread"] = _start_drain()
        return True
    except Exception:  # noqa: BLE001
        log.exception("[ffseed] the history-ask drain could not start (the next turn tries again)")
        return False


def _drain_asks(*, sleep: Optional[Callable[[float], None]] = None, clock: Optional[Callable[[], float]] = None,
                running: Optional[Callable[[str], bool]] = None) -> int:
    """Ask the queued names one at a time (see EVERY ASK IS A WARM THAT STARTED): how many warms started. Never raises."""
    sleep = sleep or time.sleep
    clock = clock or time.monotonic
    if running is None:
        from api.services import bars_fetch

        def running(s):
            return bars_fetch.history_warm_running(s, "D")
    end = clock() + ask_drain_seconds()
    started = 0
    mine: Optional[str] = None
    try:
        while clock() < end:
            if drain_paused():
                sleep(ASK_DRAIN_POLL_S)            # never mid-build or mid-pass: their reads come first (R2-2)
                continue
            if mine is not None and running(mine):
                sleep(ASK_DRAIN_POLL_S)            # one slot at most: the next once this one has finished
                continue
            mine = None
            with _ask_lock:
                if not _ask_q:
                    _ask_state["thread"] = None    # (review L3) ended under the lock: a later queue starts a new drain
                    _ask_state["started"] += started
                    log.warning("[ffseed] history asks drained: %d warms started, the queue is empty", started)
                    return started
                s = next(iter(_ask_q))
            try:
                why = _kick(s)
            except Exception:  # noqa: BLE001
                why = "bad"
            if why == "busy":
                sleep(ASK_DRAIN_POLL_S)            # no slot free: the same name, a little later
                continue
            with _ask_lock:
                _ask_q.pop(s, None)
            if why == "started":
                started += 1
                mine = s
        with _ask_lock:
            left = len(_ask_q)
            _ask_state["started"] += started
            _ask_state["dropped"] += left
            _ask_q.clear()                         # the next build that packs them partial asks again
            _ask_state["thread"] = None
        log.warning("[ffseed] history asks drained: %d warms started, %d still without a slot when the drain ended",
                    started, left)
    except Exception:  # noqa: BLE001 - a warm never costs the worker
        log.exception("[ffseed] the history-ask drain failed")
        with _ask_lock:
            _ask_state["thread"] = None
    return started


def daily_is_full(n: int) -> bool:
    """Is a D depth of `n` the full-depth mode (deeper than the chart's first-paint read)?"""
    return int(n) > FIRST_PAINT_READ["D"]


# --------------------------------------------------------------------------------------------
# the weekly / monthly window (2026-12-02)
# --------------------------------------------------------------------------------------------
#
# WHAT A W / M CHART HOLDS once its history has joined: the tail (`/api/bars?tf=W|M`: the stored W / M rows with the
# periods from the one holding the stored tail onward REBUILT from the stored daily, plus the last few completed periods
# where the daily holds every session: bars_fetch `_wm_overlay`) and, older than the tail's first bar, the sealed
# history (`/api/bars-history`: the stored rows through the same formatter), spliced by the same seam rule as D
# (`join_daily`). This builds exactly that on the worker's store, with two differences from a request:
#   * the worker runs no live daily poll, so "is the stored daily current?" is answered HERE: the stored daily's newest
#     row must be the as-of session's (the D pack's own `stale` rule), and the overlay is asked with `daily_current`;
#   * READ ONLY (`write=False`): the build never writes the store.
# A SYMBOL WHOSE TAIL IS NOT THE DAILY'S DERIVATION IS LEFT OUT (`underived`): the overlay refused (the stored W / M
# row holds trading the daily lacks, another price basis, a hole in the daily) or the daily is behind. Its served
# answer is then the stored row under revalidation, which no device can reproduce; it reads the network as before.
# So for every symbol IN the pack, the periods from the one holding the as-of session onward are a pure function of
# the daily rows: what a device re-derives from its D copy when a later session has begun.


#: How far back a split can sit and still change what the overlay decides: its back window (8 weeks / 3 months,
#: bars_fetch `_WM_BACK_PERIODS`) plus the period in progress, with room.
WM_SPLIT_SPAN_DAYS = 130


def _massive_split_range(from_iso: str, to_iso: str) -> List[dict]:
    return _split_read(from_iso, to_iso)


def meta_is_cold(meta: Optional[dict]) -> bool:
    """Is this cached corporate-action metadata NOT a provider's answer? None (never fetched), or the sentinel
    `bars_sanitize` caches for an hour after a FAILED fetch (`{"ipo": None, "splits": []}`): a real answer
    (`_fetch_meta`) always carries `spinoffs`. The request path reads that sentinel as "no split declared"; the build
    must not (review of #3716), and anything it cannot tell from an answer is cold (fail closed)."""
    return not isinstance(meta, dict) or "spinoffs" not in meta


def wm_recent_splits(asof: date, rows: Optional[Callable[[str, str], List[dict]]] = None) -> Optional[frozenset]:
    """The vendor tickers with a split executing in the overlay's span (`WM_SPLIT_SPAN_DAYS` before `asof` through the
    week after it), or None when the vendor could not answer completely. ONE reference read per build (`build` reads
    it before any pack is built or uploaded, shared by W and M), each page under `SPLIT_READ_TIMEOUT_S` and the whole read under `SPLIT_READ_TOTAL_S`.
    WHY (review of #3716): the overlay refuses a period whose daily and stored W / M row sit on different price bases,
    and for a split-sized step it can tell only from the DECLARED splits (bars_fetch `_wm_same_basis`: the cached
    corporate-action metadata). The build runs with that metadata's warm suppressed, so on the worker a cold symbol
    read as "no split declared": the web pod (warm) refused where the worker overlaid, and the pack carried a basis
    step. So a symbol whose metadata is cold is derived only when THIS list answered and does not name it."""
    lo = (asof - timedelta(days=WM_SPLIT_SPAN_DAYS)).isoformat()
    hi = (asof + timedelta(days=7)).isoformat()
    try:
        got = (rows or _massive_split_range)(lo, hi)
    except Exception as e:  # noqa: BLE001 - any failure: no list (cold symbols are then left out), never an empty one
        log.warning("[ffseed] W/M: the split list for %s..%s is unavailable (%s): symbols with cold metadata are left "
                    "out of the W / M packs", lo, hi, e)
        return None
    return frozenset(str(r.get("ticker") or "").upper() for r in got if r.get("ticker"))


#: WHY THE OVERLAY REFUSED (2026-12-06: `overlay` alone left 2,044 symbols out of one M pack and could not say which
#: rule did it). Each is counted beside `overlay` as `overlay-<reason>`: a SUBDIVISION of `overlay`, never more symbols
#: (a reader that sums `underived_why` must skip the keys that begin `overlay-`). The reasons are the overlay's
#: own (bars_fetch `_wm_overlay` / `_wm_derived_periods` tell them through `_wm_note`), in the order it tests them:
#:   no-source     no stored daily tail (not reachable from the build, which proved it first: counted if it ever is)
#:   daily-empty   the stored daily holds no row from the start of the stored W / M tail's period
#:   daily-hole    the stored daily from that start is not exactly the NYSE sessions, and no cached listing proof
#:   no-period     the daily derives no period at or after the stored tail's
#:   tail-period   the newest derived period is not the as-of session's
#:   ahead-range   the stored row of the period in progress has a higher high or a lower low than the daily derives
#:   ahead-volume  that row has more volume than the daily derives, its range inside the daily's, and another open, high,
#:                 low or close (the same four prices are packed: `keep_volume`)
#:   basis         the first derived period opens a split-sized step away from its stored row
#:   error         the overlay raised
#:   unknown       it answered None and told no reason (a path this list does not know: a rail fails first)
OVERLAY_REASONS = ("no-source", "daily-empty", "daily-hole", "no-period", "tail-period", "ahead-range", "ahead-volume",
                   "basis", "error", "unknown")


def _why(counter: Optional[dict], reason: str) -> None:
    if counter is not None:
        counter[reason] = counter.get(reason, 0) + 1


def _tail_before_span(newest: dict, tf: str, asof_ymd: int) -> bool:
    """Does the newest stored W / M row's period start before the split list's span (`WM_SPLIT_SPAN_DAYS`)? The
    overlay re-derives from that row onward, so a split between it and the span's start is one the list never saw."""
    try:
        t = newest.get("t") if isinstance(newest, dict) else newest[0]
        start = period_start_ymd({"t": t}, tf)
    except Exception:  # noqa: BLE001 - a row whose period cannot be read is not a row inside the span
        return True
    a = int(asof_ymd)
    lo = date(a // 10000, a // 100 % 100, a % 100) - timedelta(days=WM_SPLIT_SPAN_DAYS)
    return start < int(lo.strftime("%Y%m%d"))


def wm_store_read(sym: str, tf: str, count: int, asof_ymd: int, recent: Optional[frozenset] = None,
                  why: Optional[dict] = None) -> Tuple[List[dict], int, bool]:
    """(served bars, raw stored rows read, derived?) of the newest `count` W / M rows as `/api/bars` answers them with
    the stored daily current through `asof_ymd`. `derived` False: the tail is not the daily's derivation (see above);
    the bars are then the stored rows as they are, and `why` (a counter) is told the reason: `daily-behind` (the stored
    daily's newest row is not the as-of session's), `basis-unknown` (cold metadata and the split list did not clear
    the symbol: `wm_recent_splits`), `stale-tail` (cold metadata and the newest stored W / M row is older than the
    split list's span, so a split the list cannot see may sit between it and today), `overlay` (the serve path's
    overlay refused; and beside it `overlay-<reason>`, which of its rules: `OVERLAY_REASONS`). `recent`: that split
    list."""
    from api.services import bars_fetch, bars_sanitize, bars_sqlite
    from api.services.massive import to_polygon_symbol
    rows = bars_fetch.read_newest(sym, tf, count)
    if not rows:
        return [], 0, False
    raw = len(rows)
    S = str(sym).upper()
    d_last = bars_sqlite.get_last_ts(S, "D")
    derived = False
    with bars_sanitize.suppress_meta_warm():           # (the overlay too: no metadata warm, no listing proof)
        if not (d_last and int(d_last) == int(asof_ymd)):
            _why(why, "daily-behind")
        elif (cold := meta_is_cold(bars_sanitize._meta_cached(S))) and (
                recent is None or to_polygon_symbol(S).upper() in recent):
            _why(why, "basis-unknown")
        elif cold and _tail_before_span(rows[-1], tf, asof_ymd):
            _why(why, "stale-tail")
        else:
            said: List[str] = []
            # ⛔ (2026-12-10) `keep_volume`: the M pack of 2026-12-10 was REFUSED (1,133 symbols, floor 1,500): 2,385 symbols
            # left out as `overlay-ahead-volume`, a stored month with more volume than its stored days. The worker re-buys
            # the month until 20:00 ET and the day once (~17:00), so one after-hours share was enough. The same prices
            # with only more volume are the same sessions: packed, with the stored (later, larger) volume.
            ov = bars_fetch._wm_overlay(S, tf, rows, count, d_last, daily_current=True, write=False, note=said.append,
                                        keep_volume=True)
            if ov is not None:
                rows, derived = ov[0], True
            else:
                _why(why, "overlay")
                _why(why, "overlay-" + (said[-1] if said and said[-1] in OVERLAY_REASONS else "unknown"))
        return bars_fetch._fmt_sqlite_bars(rows, tf, sym), raw, derived


def wm_full_window(sym: str, tf: str, n: int, asof_ymd: int,
                   read: Callable[[str, str, int], Tuple[List[dict], int]] = store_read,
                   wm_read: Callable[..., Tuple[List[dict], int, bool]] = wm_store_read,
                   recent: Optional[frozenset] = None, why: Optional[dict] = None,
                   ) -> Tuple[List[dict], bool, bool]:
    """(the whole W / M window of `sym`, whole?, derived?). Not `derived`: no bars, the symbol is left out (`why`, a
    counter, is told the reason: `wm_store_read`'s, or `seam`)."""
    tail, raw_tail, derived = wm_read(sym, tf, WM_TAIL_READ, asof_ymd, recent=recent, why=why)
    if not derived or not tail:
        return [], False, False
    if raw_tail < WM_TAIL_READ:
        deep, raw = tail, raw_tail                 # one read already holds every stored row
    else:
        deep, raw = read(sym, tf, n)
        # ⛔ (review of #3716) A REFUSED SEAM IS NOT DERIVED. `join_daily` then answers the deep rows ALONE, and those
        # never went through the overlay (the served path re-asks the overlay at full depth instead): a stale partial
        # stored week would be packed as if it were the daily's. Rare (over 600 stored periods and a close mismatch
        # at the tail's first bar): the symbol is left out.
        seam = next((b for b in deep if b.get("t") == tail[0].get("t")), None)
        if _seam_refuses(seam, tail[0]):
            _why(why, "seam")
            return [], False, False
    sel = select_window(join_daily(deep, tail), tf, n, asof_ymd)
    # ONE AUTHORITY (api/services/wm_source.py, BARS_WM_SOURCE): `d` packs a completed period as THIS store's daily
    # resamples it where the daily wins; `stored` (the default) packs the window as read
    from api.services import wm_source
    sel = wm_source.pack_window(sym, tf, sel, asof_ymd, why=why)
    return sel, raw < n, True


# --------------------------------------------------------------------------------------------
# build
# --------------------------------------------------------------------------------------------

def universe() -> List[str]:
    """The seed universe: api/data/cap_universe.json (3,639 at writing). `FFSEED_UNIVERSE=barspack`
    widens it to the barspack universe (~13k: the active reference feed + cap list + themes)."""
    if os.environ.get("FFSEED_UNIVERSE", "cap") == "barspack":
        from api.services.barspack import _universe
        return list(_universe())
    path = os.path.join(os.path.dirname(os.path.dirname(__file__)), "data", "cap_universe.json")
    with open(path, encoding="utf-8") as f:
        return sorted({str(t).upper() for t in json.load(f) if t})


# --------------------------------------------------------------------------------------------
# the EXT packs (zero-network E, 2026-11-29): every symbol at the edge, devices unchanged
# --------------------------------------------------------------------------------------------
# Devices download the packs `latest.json` names under `tfs`: the cap universe (~3.6k). A symbol outside it (a typed
# small cap) had no window anywhere but the tier. With FFSEED_EXT=1 the build also writes, per timeframe, an EXT pack
# holding the barspack universe's symbols that are NOT in the device packs, at `ffseed/<build>/ext/<tf>.ffs`, named
# in the manifest under `ext` (the device engine reads only `tfs`: it never downloads one). The edge's per-symbol
# piece route (edge/bars-edge-router/seed_piece.js) reads the main pack first, then the ext pack. The fill passes
# (ffseed_onemin, ffseed_intraday) cover the ext symbols too (`fill_universe`), so their intraday windows are proven
# complete exactly like the cap universe's. OFF by default: the provider calls and build time it adds are measured
# first (`python -m api.services.ffseed_measure`).
EXT_DIR = "ext"


def ext_enabled() -> bool:
    return os.environ.get("FFSEED_EXT", "0") == "1"


def ext_universe(main: Optional[Iterable[str]] = None) -> List[str]:
    """The barspack universe, plus every symbol the store holds rows for (`stored_symbols`), minus the device packs'
    symbols (sorted). Empty unless FFSEED_EXT=1."""
    listing, stored = ext_universe_parts(main)
    return sorted(set(listing) | set(stored))


#: (2026-12-09) A store key the ext universe takes as it is: a plain ticker spelling. A key of another shape (an index
#: `I:SPX`, `^VIX`, a `$` or `/` key) is written by its own routed path, and the fill passes must never ask the stock
#: provider for it and write that answer under its key.
_STORED_KEY = re.compile(r"[A-Z0-9][A-Z0-9.\-]{0,15}")


def stored_enabled() -> bool:
    return os.environ.get("FFSEED_STORED", "1").strip() != "0"


def stored_symbols(keys: Optional[Callable[[], Iterable[str]]] = None) -> List[str]:
    """(2026-12-09) EVERY SYMBOL THE SERVER HOLDS ROWS FOR, whatever its type (sorted; [] when off or unreadable): each
    ticker of the store's `ohlcv` (`bars_sqlite.iter_tickers`: one index seek per ticker) with a plain spelling.
    WHY: the universe was the reference feed's ACTIVE stocks listing plus the cap list and the themes. A ticker the
    server serves rows for that the listing does not name (an OTC name, a delisted one the store still holds, a listing
    the snapshot predates) was in NO pack, so every switch to it went to the network (54 slow typed records on
    2026-12-09; an edge answer is 65-107 ms at p50, never under 60). In the ext universe it is packed by the same gates as
    every ext symbol: the fill passes prove it, and a pack holds it only where it is proven."""
    if not stored_enabled():
        return []
    try:
        if keys is None:
            from api.services import bars_sqlite
            got = bars_sqlite.iter_tickers(bars_sqlite._conn())
        else:
            got = keys()
        return sorted({k for k in got if isinstance(k, str) and _STORED_KEY.fullmatch(k)})
    except Exception:  # noqa: BLE001 - the store unreadable: the listing alone, as before
        log.exception("[ffseed] the store's tickers could not be read (the ext universe is the listing alone)")
        return []


#: the store timeframes whose newest row says how recently a store-only symbol traded (`admit_stored`)
_RECENT_TFS = ("5", "15", "D")


def _row_day(tf: str, ts) -> Optional[date]:
    """The ET day of a stored row's `ts` (a daily's is YYYYMMDD, an intraday's epoch seconds), None if unreadable."""
    try:
        t = int(ts)
        if tf in fmt.DATE_TFS:
            return date(t // 10000, t // 100 % 100, t % 100)
        return datetime.fromtimestamp(t, ET).date()
    except (TypeError, ValueError, OverflowError, OSError):
        return None


def admit_stored(syms: Iterable[str], asof: date, *, last_ts: Optional[Callable[[str, str], Optional[int]]] = None,
                 spell: Optional[Callable[[str], str]] = None) -> Tuple[List[str], Dict[str, int]]:
    """(review of #4426) The store-only symbols worth a place in the ext universe (sorted), and the counts left out.
    The store holds every ticker ever cold-fetched; each one admitted costs the fill passes 2 provider asks a night.
      - SPELLING: only the canonical one (`ticker_search_index.reference_symbol`: the hyphen form). A `BRK.B` key
        beside `BRK-B` is the same security: never a second symbol (`spelling`).
      - RECENT: a row within the fill pass's own reach of `asof` (`ffseed_intraday.reach_days`, calendar days) at 5m,
        15m or the daily. That is the gate's own horizon: the pass joins no tail older than it, so an older symbol is
        never proven, and a pack holds no symbol the pass did not prove complete or quiet (`stale`).
    Any doubt about a symbol: left out (`unreadable`)."""
    if last_ts is None:
        from api.services import bars_sqlite
        last_ts = bars_sqlite.get_last_ts
    if spell is None:
        from api.services.ticker_search_index import reference_symbol as spell
    from api.services import ffseed_intraday
    oldest = asof - timedelta(days=ffseed_intraday.reach_days())
    out: List[str] = []
    skipped = {"spelling": 0, "stale": 0, "unreadable": 0}
    for s in sorted(set(syms)):
        try:
            if spell(s) != s:
                skipped["spelling"] += 1
                continue
            days = [d for d in (_row_day(tf, last_ts(s, tf)) for tf in _RECENT_TFS) if d is not None]
        except Exception:  # noqa: BLE001 - any doubt: left out
            skipped["unreadable"] += 1
            continue
        if days and max(days) >= oldest:
            out.append(s)
        else:
            skipped["stale"] += 1
    return out, skipped


def ext_universe_parts(main: Optional[Iterable[str]] = None,
                       asof: Optional[date] = None) -> Tuple[List[str], List[str]]:
    """(the listing's ext symbols, the ext symbols ONLY the store names), both sorted and minus the device packs'
    symbols. Both empty unless FFSEED_EXT=1. The second part is `admit_stored`'s (its counts logged); its pack cost
    is logged on its own (`build_tf` `tally`)."""
    if not ext_enabled():
        return [], []
    from api.services.barspack import _universe
    have = {str(s).upper() for s in (main if main is not None else universe())}
    listing = {str(s).upper() for s in _universe() if s} - have
    extra = set(stored_symbols()) - listing - have
    if not extra:
        return sorted(listing), []
    try:
        admitted, skipped = admit_stored(extra, asof or last_closed_session())
    except Exception:  # noqa: BLE001 - the listing alone, as before
        log.exception("[ffseed] the store-only symbols could not be read (the ext universe is the listing alone)")
        return sorted(listing), []
    log.info("[ffseed] store-only symbols: %d admitted, left out %s", len(admitted), skipped)
    return sorted(listing), admitted


def fill_universe() -> List[str]:
    """Every symbol the pre-build fill passes bring to completeness: the device universe, plus the ext symbols."""
    main = universe()
    return sorted(set(main) | set(ext_universe(main)))


def main_first(symbols: Iterable[str], main: Optional[Iterable[str]] = None) -> List[str]:
    """`symbols` in the order the fill passes work through them: the DEVICE universe first (sorted), then every
    other symbol (sorted). WHY (2026-12-05, FFSEED_EXT=1 went on): both passes ran one alphabetical list under a
    deadline (`ffseed_onemin.deadline_s`, `ffseed_intraday.deadline_s`). With ~9.8k ext symbols merged into the
    ~3.6k device symbols, a pass cut short left the END OF THE ALPHABET unproven, device symbols included: those
    are left out of the gated device packs (or the timeframe is refused). In this order a pass cut short can only
    leave EXT symbols for the next one; the device packs are proven exactly as they were before the ext symbols
    joined. The universe unreadable: the plain sorted list (the order before this)."""
    syms = sorted({str(s).upper() for s in symbols if s})
    try:
        first = {str(s).upper() for s in (main if main is not None else universe())}
    except Exception:  # noqa: BLE001 - an order only: never a reason for a pass not to run
        return syms
    return [s for s in syms if s in first] + [s for s in syms if s not in first]


def ext_entry(tf: str, build: str, data: bytes, stats: dict) -> dict:
    """The manifest's `ext` record of one timeframe's ext pack (same fields as `tfs`, its own key and url)."""
    e = manifest_entry(tf, build, data, stats)
    e["key"] = f"{PREFIX}/{build}/{EXT_DIR}/{tf}.ffs"
    e["url"] = f"{EDGE_PATH}/{build}/{EXT_DIR}/{tf}.ffs"
    return e


def build_id(now: Optional[datetime] = None) -> str:
    now = now or datetime.now(timezone.utc)
    return now.astimezone(timezone.utc).strftime("%Y%m%dT%H%MZ")


def _proven_complete(asof: date) -> Callable[[str, str], bool]:
    """The default proof a gated timeframe packs by: the post-close pass's ledger."""
    from api.services import ffseed_intraday
    return ffseed_intraday.known_complete(asof)


def set_totals(stats: dict, symbols: int) -> None:
    """The stats that follow from the per-symbol counts, for a pack of `symbols` symbols."""
    stats["symbols"] = symbols
    traded = symbols - stats["quiet"]
    stats["tail_share"] = (stats["reach_last"] / traded) if traded > 0 else 0.0


#: (2026-12-29) A PRICE PAST THE STORE'S GRAIN IS PACKED AT THE GRAIN (ffseed_format `at_grain`: which ones, and why no candle
#: moves). Before, one such row kept the ticker out of the timeframe (`off_grain`: GE, DHR, IP, KMB had no daily copy).
#: Read per build, on the worker and on bars-api (wm_served). "0": refused as before.
ROUND_TO_GRAIN_ENV = "FFSEED_ROUND_TO_GRAIN"


def round_to_grain() -> bool:
    return os.environ.get(ROUND_TO_GRAIN_ENV, "1").strip() != "0"


def compared_from(tf: str, bars: List[dict]):
    """The `t` of the oldest of `bars` the server's first answer reaches (its newest 600 rows on D / W / M), or None: every
    bar is compared (an intraday pack is no deeper than that answer)."""
    n = {"D": FIRST_PAINT_READ["D"], "W": WM_TAIL_READ, "M": WM_TAIL_READ}.get(tf)
    return bars[-n]["t"] if n and len(bars) > n else None


def _note_grained(grained: Optional[Dict[str, list]], key: str, stats: Optional[dict]) -> None:
    """Add the series `stats` packed at the grain ([(symbol, its bars that changed, the largest change)]) under pack `key`."""
    got = (stats or {}).get("grained_names")
    if grained is not None and got:
        grained[key] = list(got)


def _say_grained(bid: str, grained: Dict[str, list]) -> None:
    """The build's one line on it: per pack, the symbols (the first 40) and their bars; the largest change of all."""
    if not grained:
        return
    log.warning("[ffseed] build=%s: %d series hold prices past the store's grain and are packed at the grain (%s), largest "
                "change %.7f: %s", bid, sum(len(v) for v in grained.values()), ROUND_TO_GRAIN_ENV,
                max(most for v in grained.values() for _s, _n, most in v),
                "; ".join(f"{key}: " + ", ".join(f"{s} {n}" for s, n, _m in sorted(v)[:40])
                          + (f" and {len(v) - 40} more" if len(v) > 40 else "") for key, v in sorted(grained.items())))


def _counted(symbols: Iterable[str], stats: dict, out: dict):
    """Yield `symbols`; `out[symbol]` = what it added to the counts of `stats`: {("stale", None): 1} or, for a nested
    counter, {("underived_why", reason): 1}. `move_counts` takes one back or adds it (ffseed_parallel's splice)."""
    def now() -> dict:
        got = {}
        for k, v in stats.items():
            if isinstance(v, dict):
                got.update({(k, sub): x for sub, x in v.items()})
            elif type(v) is int:
                got[(k, None)] = v
        return got
    before = now()
    for sym in symbols:
        yield sym
        after = now()
        out[sym] = {k: v - before.get(k, 0) for k, v in after.items() if v != before.get(k, 0)}
        before = after


def move_counts(stats: dict, counts: Optional[dict], sign: int) -> None:
    """Add (`sign` 1) or take back (-1) one symbol's `_counted` counts."""
    for (k, sub), v in (counts or {}).items():
        box, at = (stats, k) if sub is None else (stats.setdefault(k, {}), sub)
        box[at] = box.get(at, 0) + sign * v
        if box[at] == 0 and (sub is not None or k in ("clipped", "shortened")):   # counters that exist only once something counts
            del box[at]


NO_TRADE = "api.services.ffseed_no_trade"


def _no_trade():
    """`ffseed_no_trade`, loaded by its name: only the worker builds packs, so neither the module nor its list is
    bars-api's to watch (tools/bars_api_closure.DYNAMIC), and a new list restarts no bars-api."""
    return importlib.import_module(NO_TRADE)


def build_tf(tf: str, symbols: Iterable[str], asof: date, build: str, *, comp: str = "gzip",
             depth: Optional[int] = None, read=store_read,
             complete: Optional[Callable[[str, str], bool]] = None, wm_read=wm_store_read,
             wm_recent: Optional[Callable[[date], Optional[frozenset]]] = None,
             quiet: Optional[Callable[[str], Optional[date]]] = None,
             complete_1m: Optional[Callable[[str], bool]] = None,
             quiet_1m: Optional[Callable[[str, int], bool]] = None,
             packed: Optional[set] = None,
             series_whole: Optional[Callable[[str, str], bool]] = None,
             thin: Optional[Callable[[str], bool]] = None,
             tally: Optional[frozenset] = None,
             series_from: Optional[Callable[[str, str, int], Optional[int]]] = None,
             per_symbol: Optional[dict] = None, v1: bool = False,
             whole_proof: Optional[Callable[[str], bool]] = None,
             start_proof: Optional[Callable[[str, object], bool]] = None) -> Tuple[bytes, dict]:
    """One timeframe's pack bytes and its stats. A symbol that fails is counted, never fatal. `per_symbol` (a dict,
    when given) is told what each symbol added to the stats (`_counted`). `v1` (DUAL-PUBLISH, `v1_of`): the format
    version 1 pack, every series clipped at 1970 (V1_FLOOR_ISO) and named partial, exactly as before 2026-12-19.

    `tally` (2026-12-09): a set of symbols whose share of the pack is counted on its own, `stats["tally"]` = {symbols,
    bars, bytes (their compressed records), read_s}: the cost of the store-only ext symbols (`ext_universe_parts`).
    Counting only: no symbol is packed or left out by it.

    A gated timeframe (`GATED_TFS`) packs a symbol only when `complete(symbol, tf)` says its as-of
    session is proven complete (default: the post-close pass's ledger, so a store nobody completed packs
    NOTHING); the others are counted `incomplete`. Every intraday timeframe also counts `reach_last`: the
    packed symbols whose last bar is the session's last regular bucket (`tail_share` of the pack).

    A QUIET symbol (`quiet(symbol)` = the day of its last trade, an earlier one than `asof`: the post-close pass
    proved the as-of session had no trade, `ffseed_intraday.quiet_day`; the default when the default proof is
    used) is packed although its newest bar is older than the as-of session, where every other such symbol is
    `stale`: a gated timeframe's when its rows end on or before that day, the daily's when its newest bar IS that
    day (a daily that is merely behind stays out). Counted (`quiet`), and left out of `tail_share`: the share
    measures answers cut short, and a quiet symbol has no bucket of the session to reach. 1m, W and M: never.

    A THIN DAY (2026-12-07, `thin(symbol)`, default `ffseed_intraday.thin_day` with the default proof): a gated
    timeframe's symbol the pass PROVED complete, whose rows end before the as-of session and whose stored daily
    shows under the thin-day limit that day (odd-lot prints, or its only bars outside regular hours), is packed
    the same way (counted `quiet` and `thin`). The proof is the gate's; this only stops calling it `stale`.

    1m WITH `complete_1m` (the build passes `ffseed_onemin.known_complete`): a symbol whose last bar is not the
    session's last regular minute is packed only when `complete_1m(symbol)` says the 1m pass read its session whole
    (the others: `incomplete`), so every symbol of the pack is whole and `stats["proven"]` is True.

    (2026-12-20) A QUIET SESSION'S 1m (`quiet_1m(symbol, its last row's start)`, the build passes
    `ffseed_onemin.known_quiet`): a 1m symbol whose rows end before the as-of session is packed when the 1m pass proved
    that session had no trade for it and its rows whole through their last day (ffseed_onemin, A QUIET SESSION'S 1m),
    counted `quiet`, where it was `stale`. Only beside `complete_1m` (the pack stays `proven`).

    (2026-12-21) THE FULL-DEPTH DAILY: a copy no deeper than one first-paint read is WHOLE only when
    `whole_proof(symbol)` says the stored daily reaches the series' start (see WHOLE NEEDS A PROOF above; default
    `series_start_proven`, with the default read and gate, unless FFSEED_D_WHOLE_PROOF=0); else PARTIAL, counted
    `unproven`.

    (2026-12-24) `start_proof(symbol, the served window's first bar's t)`: a second chance for a copy `whole_proof`
    refused (see THE START PROVED FROM THE SERVED WINDOW; default `served_start_proven` beside a proof, only with
    FFSEED_START_FROM_SERVED=1). Counted `served_start`."""
    n = depth if depth is not None else depth_for(tf)
    asof_ymd = int(asof.strftime("%Y%m%d"))
    wm = tf in WM_TFS
    full = wm or (tf == "D" and daily_is_full(n))
    grain = round_to_grain()
    pb = fmt.PackBuilder(tf, asof=asof.isoformat(), build=build, depth=n, comp=comp, whole=full, to_grain=grain)
    stats = {"no_bars": 0, "stale": 0, "old_grid": 0, "inexact": 0, "error": 0, "short": 0, "bars": 0,
             "incomplete": 0, "reach_last": 0}
    if grain:
        stats["grained"] = 0
        stats["grained_names"] = []                 # [(symbol, bars that changed, the largest change)] (`_say_grained`)
    if full:
        stats["partial"] = 0
    if (whole_proof is None and tf == "D" and full and complete is None and read is store_read
            and d_whole_proof_enabled()):
        whole_proof = series_start_proven
    if start_proof is None and whole_proof is not None and tf == "D" and full and start_from_served_enabled():
        start_proof = served_start_proven
    if whole_proof is not None and tf == "D" and full:
        stats["served_start"] = 0
        stats["served_start_names"] = []
        stats["unproven"] = 0
        stats["unproven_names"] = []                # WHO, for the deep warm the build asks for (`ask_history`)
    starts = daily_starts(asof) if tf == "D" and full and complete is None and read is store_read else None
    if starts is not None:
        stats["served_same_names"] = []              # whole because bars-api's daily starts no earlier (daily_starts)
        stats["starts_late_names"] = []              # not whole because it does
    recent = None
    if wm:
        stats["underived"] = 0
        stats["underived_why"] = {}
        recent = (wm_recent or wm_recent_splits)(asof)       # one reference read per W / M pack (None: unavailable)
        stats["split_list"] = recent is not None
    if quiet is None and complete is None and (tf in GATED_TFS or tf == "D"):
        from api.services import ffseed_intraday
        quiet = ffseed_intraday.quiet_day(asof)
        if tf == "D":
            # (2026-12-19, FFSEED_DAILY_QUIET, dry by default) the vendor's own daily proves the no-trade sessions the
            # 15m cannot: a daily that ends after the 15m (ffseed_daily_quiet)
            from api.services import ffseed_daily_quiet
            quiet = ffseed_daily_quiet.extend(quiet, asof)
    stats["quiet"] = 0
    if thin is None and complete is None and tf in GATED_TFS:
        from api.services import ffseed_intraday
        thin = ffseed_intraday.thin_day(asof)
    if tf in GATED_TFS:
        stats["thin"] = 0
    # RTH_WHOLE (2026-12-07): a gated timeframe's symbol packed SHORT of the depth from every stored row, whose series
    # the fill pass proved has nothing older for the server to serve (`ffseed_intraday.whole_series`), is named in the
    # trailer: a device paints that copy at once however few rows it holds. The default proof goes with the default
    # gate (a caller that passes its own `complete` passes its own `series_whole`, or names nothing).
    if series_whole is None and complete is None and tf in GATED_TFS and _int_env("FFSEED_RTH_WHOLE", 1):
        from api.services import ffseed_intraday
        series_whole = ffseed_intraday.whole_series(asof)
    untraded = None
    if tf in GATED_TFS:
        stats["rth_whole"] = 0
        stats["known_wrong"] = 0
        # (2026-12-30, FFSEED_NO_TRADE, off by default) the candles nobody traded and bars-api does not draw, by a fixed
        # list: left out of the read, so the record fills its depth with older rows (ffseed_no_trade)
        untraded = _no_trade().begin(tf, stats)
    if tf not in fmt.DATE_TFS:
        stats["basis"] = 0
        stats["basis_names"] = []                   # (2026-12-15) WHO, for the worker's re-read (ffseed_basis_reread)
    # ⭐ SERIES_FROM (2026-12-09): every intraday timeframe (1m included) names, for a symbol packed SHORT of the depth from
    # every stored row (nothing older stored, none clipped), the server's own `series_from` for the stored series it was
    # read from (bars_fetch.series_from: THE authority the /api/bars full answer states it through, never a second
    # computation; the pack is the regular-session grid, whose stored series is `tf` itself, bar_contract.source_series).
    # A device then holds the whole series while its rows reach back to it (client reducer `wholeFrom`). D / W / M: none
    # (the daily answer makes no such claim; the full-depth daily pack already says `whole`). The default goes with the
    # default gate, as `series_whole` does.
    if series_from is None and complete is None and tf not in fmt.DATE_TFS and _int_env("FFSEED_SERIES_FROM", 1):
        from api.services import bars_fetch
        series_from = bars_fetch.series_from
    if tf not in fmt.DATE_TFS:
        stats["series_from"] = 0
    # RTH_WHOLE AT 1m (2026-12-28, FFSEED_1M_WHOLE = 0 | dry | 1; ffseed_onemin_depth, THE 1m LISTING PROOF). 1m is not
    # gated, so the 1m pack named no copy whole. Armed (1), a 1m copy packed SHORT of the depth from every stored row,
    # uncut and unclipped, is named when its symbol's LISTING proof stands for the store as it is now (`whole_names`).
    # dry counts the names it would write (`rth_whole_dry`) and writes none. Off (the default): nothing is read, the
    # stats hold no new key and the pack is byte for byte what it was. The default proof goes with the default read
    # and gate, as `series_whole` does.
    whole_1m, whole_1m_on = None, False
    if tf == "1" and series_whole is None and complete is None and read is store_read:
        from api.services import ffseed_onemin_depth
        _how_1m = ffseed_onemin_depth.whole_mode()
        if _how_1m != "off":
            whole_1m, whole_1m_on = ffseed_onemin_depth.whole_names(asof), _how_1m == "on"
            stats["rth_whole" if whole_1m_on else "rth_whole_dry"] = 0
    gate = (complete if complete is not None else _proven_complete(asof)) if tf in GATED_TFS else None
    last_bucket = last_rth_bucket_ts(tf, asof) if tf not in fmt.DATE_TFS else None
    # (2026-12-09) WHERE THE TIME GOES, per step (`stats["secs"]`, logged with the pack): the store reads with the serve
    # formatter (`read`), the pack encoder (`encode`), the trailer and compression (`finish`). The build took 1h45m to
    # 3h42m for the same work on four nights (12-06..12-09), published 00:53 ET on 12-09: these say which step grew.
    t_read = t_enc = 0.0
    # in `stats` from the start, so `_counted` sees each symbol's share and a symbol ffseed_parallel splices is recounted
    tal = {"symbols": 0, "bars": 0, "bytes": 0, "read_s": 0.0} if tally is not None else None
    if tal is not None:
        stats["tally"] = tal
    for sym in (symbols if per_symbol is None else _counted(symbols, stats, per_symbol)):
        if gate is not None:
            try:
                proven = bool(gate(sym, tf))
            except Exception:  # noqa: BLE001 - a proof that cannot be read is no proof
                proven = False
            if not proven:
                stats["incomplete"] += 1
                continue
        whole = False
        every_row = False
        _r0 = time.perf_counter()
        try:
            if wm:
                bars, whole, derived = wm_full_window(sym, tf, n, asof_ymd, read=read, wm_read=wm_read,
                                                      recent=recent, why=stats["underived_why"])
                if not derived:
                    stats["underived"] += 1
                    continue
            elif full:
                bars, whole = daily_full_window(sym, n, asof_ymd, read=read)
                said = starts(sym, bars[0].get("t")) if starts is not None and whole and bars else None
                if said is False:
                    whole = False
                    stats["starts_late_names"].append(str(sym).upper())
                    if whole_proof is not None:              # (its older days are asked for: `ask_history`)
                        stats["unproven"] += 1
                        stats["unproven_names"].append(str(sym).upper())
                if whole and whole_proof is not None and 0 < len(bars) <= FIRST_PAINT_READ["D"]:
                    try:
                        proven = bool(whole_proof(sym))
                    except Exception:  # noqa: BLE001 - a proof that cannot be read is no proof
                        proven = False
                    if not proven and start_proof is not None:
                        try:
                            proven = bool(start_proof(sym, bars[0].get("t")))
                        except Exception:  # noqa: BLE001 - a proof that cannot be read is no proof
                            proven = False
                        if proven:
                            stats["served_start"] += 1
                            stats["served_start_names"].append(str(sym).upper())
                            log.warning("[ffseed] %s tf=D: %d bars, the store is not known to reach the series' start, "
                                        "the served first bar %s is it (FFSEED_START_FROM_SERVED): packed WHOLE",
                                        sym, len(bars), bars[0].get("t"))
                    if not proven and said:
                        proven = True
                        stats["served_same_names"].append(str(sym).upper())
                    if not proven:
                        whole = False
                        stats["unproven"] += 1
                        stats["unproven_names"].append(str(sym).upper())
                        log.warning("[ffseed] %s tf=D: %d bars, no deeper than a first-paint read, and the store is not "
                                    "known to reach the series' start: packed PARTIAL (the device joins its history)",
                                    sym, len(bars))
            else:
                bars, every_row = seed_window_all(sym, tf, n, asof_ymd,
                                                  read=read if untraded is None else untraded.read(read))
        except OldGridSeries:
            stats["old_grid"] += 1
            continue
        except Exception:  # noqa: BLE001 - one bad series never sinks the build
            log.exception("[ffseed] read failed %s tf=%s", sym, tf)
            stats["error"] += 1
            continue
        finally:
            t_read += time.perf_counter() - _r0
            if tal is not None and sym in tally:
                tal["read_s"] += time.perf_counter() - _r0
        # rows before 1800 are not on the device (see clip_before_floor): the symbol is packed from then on, as PARTIAL
        bars, clipped = clip_before_floor(bars, tf, V1_FLOOR_ISO if v1 else PACK_FLOOR_ISO)
        if clipped:
            whole = False
            stats["clipped"] = stats.get("clipped", 0) + 1
        if not bars:
            stats["no_bars"] += 1
            continue
        if gate is not None:
            bars = ffseed_known_wrong.checked(sym, tf, bars)
            if bars is None:                        # (2026-12-10) the store's rows are known wrong: the server answers
                stats["known_wrong"] += 1
                continue
        if tf not in fmt.DATE_TFS and unapplied_splits(sym, bars):
            stats["basis"] += 1                     # (2026-12-13) a split the rows are not all on: the server answers
            stats["basis_names"].append(str(sym).upper())
            continue
        is_quiet = False
        if not reaches_asof(bars[-1], tf, asof_ymd):
            q = None
            if quiet is not None and (gate is not None or tf == "D"):
                try:
                    q = quiet(sym)
                except Exception:  # noqa: BLE001 - unknown is not quiet
                    q = None
            last_ymd = session_ymd_of(bars[-1], tf)
            q_ymd = int(q.strftime("%Y%m%d")) if q is not None else None
            is_quiet = q_ymd is not None and q_ymd < asof_ymd and (last_ymd == q_ymd if tf == "D" else last_ymd <= q_ymd)
            if not is_quiet and tf == "1" and quiet_1m is not None and complete_1m is not None:
                try:
                    is_quiet = bool(quiet_1m(sym, int(bars[-1]["t"])))
                except Exception:  # noqa: BLE001 - unknown is not quiet
                    is_quiet = False
            if not is_quiet and gate is not None and thin is not None:
                try:
                    is_quiet = bool(thin(sym))       # proven complete by the gate above (A THIN DAY)
                except Exception:  # noqa: BLE001 - unknown is not thin
                    is_quiet = False
                if is_quiet:
                    stats["thin"] += 1
            if not is_quiet:
                stats["stale"] += 1
                continue
        if (tf == "1" and complete_1m is not None and last_bucket is not None and int(bars[-1]["t"]) != last_bucket
                and not is_quiet):
            try:
                ok_1m = bool(complete_1m(sym))
            except Exception:  # noqa: BLE001 - a proof that cannot be read is no proof
                ok_1m = False
            if not ok_1m:
                stats["incomplete"] += 1
                continue
        _e0 = time.perf_counter()
        try:
            try:
                facts = pb.add_served(sym, bars, compared_from(tf, bars))
            except fmt.InexactError:
                # (2026-12-10) HUGE OLD PRICES (NUWE, TOPS, UVXY ...: reverse splits): the daily is packed from the first
                # bar the rest of it can be held exactly with, and named PARTIAL, as a symbol that filled the depth is:
                # its older history joins from the server. Never fewer bars than the chart's first paint reads (a
                # shorter copy would draw and then fill in), and never in a shallow pack, which cannot say partial.
                kept = fmt.newest_exact(bars, tf, FIRST_PAINT_READ["D"]) if full and tf == "D" else []
                if not kept:
                    raise
                log.info("[ffseed] %s tf=D: the %d oldest of %d bars are not exact beside the rest: left out (partial)",
                         sym, len(bars) - len(kept), len(bars))
                bars, whole = kept, False
                stats["shortened"] = stats.get("shortened", 0) + 1
                facts = pb.add_served(sym, bars, compared_from(tf, bars))
        except fmt.OffGrainError as exc:
            # (2026-12-13) a price past the store's grain that may not be rounded (2026-12-29: ffseed_format `at_grain`):
            # never in a pack, the server answers it
            log.warning("[ffseed] %s tf=%s left out: %s", sym, tf, exc)
            stats["off_grain"] = stats.get("off_grain", 0) + 1
            continue
        except fmt.SeedError as exc:
            log.warning("[ffseed] %s tf=%s not encodable: %s", sym, tf, exc)
            stats["inexact"] += 1
            continue
        finally:
            t_enc += time.perf_counter() - _e0
        if sym in pb.grained:
            stats["grained"] += 1
            stats["grained_names"].append((str(sym).upper(), *pb.grained[sym]))
        stats["bars"] += facts["bars"]
        if untraded is not None:
            untraded.packed(sym, bars)
        if tal is not None and sym in tally:
            tal["symbols"] += 1
            tal["bars"] += facts["bars"]
            tal["bytes"] += pb.record_bytes(sym)
        if packed is not None:
            packed.add(str(sym).upper())             # (2026-12-06) `build`: the `absent` list never names one of these
        if full and not whole:
            pb.mark_partial(sym)
            stats["partial"] += 1
        if facts["bars"] < n and not full:
            stats["short"] += 1
            if series_whole is not None and tf in GATED_TFS and every_row and not clipped:
                try:
                    named = bool(series_whole(sym, tf))
                except Exception:  # noqa: BLE001 - a proof that cannot be read is no proof
                    named = False
                if named:
                    pb.mark_rth_whole(sym)
                    stats["rth_whole"] += 1
            if whole_1m is not None and every_row and not clipped:
                try:
                    named = bool(whole_1m(sym))
                except Exception:  # noqa: BLE001 - a proof that cannot be read is no proof
                    named = False
                if named and whole_1m_on:
                    pb.mark_rth_whole(sym)
                    stats["rth_whole"] += 1
                elif named:
                    stats["rth_whole_dry"] += 1          # dry: counted, never written
            if series_from is not None and tf not in fmt.DATE_TFS and every_row and not clipped:
                try:
                    first = series_from(sym, tf, n)
                except Exception:  # noqa: BLE001 - a proof that cannot be read is no proof
                    first = None
                if first is not None:
                    pb.mark_series_from(sym, int(first))
                    stats["series_from"] += 1
        if is_quiet:
            stats["quiet"] += 1
        if last_bucket is not None and int(bars[-1]["t"]) == last_bucket:
            stats["reach_last"] += 1
    if tf == "1" and complete_1m is not None:
        stats["proven"] = True
    for key, how in (("served_same_names", "WHOLE, the daily bars-api answers starts no earlier"),
                     ("starts_late_names", "PARTIAL, it starts earlier or its history is still to come")):
        if stats.get(key):
            log.warning("[ffseed] tf=D: %d copies packed %s (FFSEED_DAILY_START): %s", len(stats[key]), how,
                        ",".join(sorted(stats[key])))
    stats["depth"] = n
    stats["last_bucket"] = last_bucket
    set_totals(stats, len(pb))
    if whole_1m is not None:                         # (one line a 1m pack built; the parent's audit sample logs its own few)
        log.info("[ffseed-1m-whole] build %s tf=1: %d symbols, %d short, %s", build, stats["symbols"], stats["short"],
                 f"{stats['rth_whole']} named whole" if whole_1m_on
                 else f"{stats['rth_whole_dry']} would be named whole (dry: none written)")
    _f0 = time.perf_counter()
    data = pb.finish()
    stats["secs"] = {"read": round(t_read, 1), "encode": round(t_enc, 1), "finish": round(time.perf_counter() - _f0, 1)}
    if tal is not None:
        tal["read_s"] = round(tal["read_s"], 1)
    return data, stats


def completeness_of(tf: str, stats: dict) -> Optional[dict]:
    """The manifest's record of how complete an intraday pack is (None for D): `reach_last` of `symbols`
    end at `last_bucket` (`share`); `floor` is the share a gated timeframe needs to be published (None
    for 1m: measured, never refused); `proven` says every packed symbol passed the completeness proof."""
    if stats.get("last_bucket") is None:
        return None
    return {"last_bucket": stats["last_bucket"], "reach_last": stats["reach_last"],
            "share": round(stats["tail_share"], 4),
            "floor": complete_floor(tf) if tf in GATED_TFS else None,
            "proven": tf in GATED_TFS or bool(stats.get("proven"))}


def unfit(tf: str, stats: dict, floor: int) -> Optional[str]:
    """Why this timeframe's pack must not be published, or None: under its symbol floor, or (gated
    timeframes) under its completeness floor."""
    if tf in WM_TFS and not stats["symbols"]:
        return "no symbol's tail is the daily's derivation"     # (whatever the floor: an empty W / M pack is none)
    if stats["symbols"] < floor:
        return f"{stats['symbols']} symbols, floor {floor}"
    if tf in GATED_TFS and stats["tail_share"] < complete_floor(tf):
        return (f"{stats['reach_last']} of {stats['symbols']} symbols reach the session's last bucket "
                f"({stats['tail_share']:.1%}), floor {complete_floor(tf):.0%}")
    return None


def manifest_entry(tf: str, build: str, data: bytes, stats: dict) -> dict:
    key = f"{PREFIX}/{build}/{tf}.ffs"
    entry = {
        "key": key, "url": f"{EDGE_PATH}/{build}/{tf}.ffs", "bytes": len(data),
        "sha256": hashlib.sha256(data).hexdigest(), "symbols": stats["symbols"],
        "bars": stats["bars"], "depth": stats["depth"], "tunit": fmt.T_UNIT[tf],
        "skipped": {k: stats.get(k, 0) for k in ("no_bars", "stale", "old_grid", "inexact", "error", "incomplete")},
        "short": stats["short"],
    }
    if stats.get("known_wrong"):
        entry["skipped"]["known_wrong"] = stats["known_wrong"]
    untraded = _no_trade().entry(stats)
    if untraded is not None:
        entry["no_trade"] = untraded                           # (FFSEED_NO_TRADE) the listed candles left out of it
    if stats.get("basis"):
        entry["skipped"]["basis"] = stats["basis"]
    if stats.get("off_grain"):
        entry["skipped"]["off_grain"] = stats["off_grain"]
    if stats.get("quiet"):
        # symbols packed with no bar of the as-of session: proven quiet that day (build_tf), complete through it
        entry["quiet"] = stats["quiet"]
    if stats.get("served"):
        # (2026-12-28, FFSEED_SERVED=1) this pack's records that are the rows bars-api serves (`records`), those of them
        # that differed from the worker's (`replaced`), of how many (`of`). Set by `ffseed_served.Run.apply` alone; the
        # one writer reads it (`one_writer.stood_down`): none of the worker's rows is published for such a pack
        entry["served"] = dict(stats["served"])
    if stats.get("left_out"):
        # (2026-12-29, FFSEED_LEFT_OUT=1) the names this build left out whose records are the server's answers: `taken`,
        # `whole` of them (nothing older exists), `lake` of them with the history lake's rows below the server's, and
        # `names`. Set by `ffseed_left_out.Run.fill` alone; the one writer reads the names (`one_writer.packed_symbols`):
        # this worker's own rows of them are the ones the build refused
        entry["left_out"] = dict(stats["left_out"])
    if "partial" in stats:
        # the full-depth daily pack: every symbol's whole series but `partial` of them (devices read the trailer)
        entry["whole"] = {"partial": stats["partial"]}
    if "underived" in stats:
        # a W / M pack: every packed symbol's periods from the one holding `asof` onward are the daily's derivation
        # (`wm_full_window`); `underived` symbols were left out. A device serves W / M from a pack only on this field.
        entry["tail"] = "daily"
        entry["skipped"]["underived"] = stats["underived"]
        entry["underived_why"] = dict(stats.get("underived_why") or {})
        entry["split_list"] = bool(stats.get("split_list"))
    done = completeness_of(tf, stats)
    if done is not None:
        entry["complete"] = done
    return entry


def absent_delisted_enabled() -> bool:
    return os.environ.get("FFSEED_ABSENT_DELISTED", "1").strip() != "0"


def served_delisted_enabled() -> bool:
    return os.environ.get("FFSEED_UNPACK_DELISTED", "1").strip() != "0"


#: The intraday timeframes whose stored rows an intraday pack carries (the trading-again check of `_served_delisted`).
_INTRADAY_STORED_TFS = ("1", "5", "15", "30", "60")


def _stored_intraday_trade_after_record(sym: str) -> bool:
    """(review of #4345) Does THIS store hold an intraday bar WITH A TRADE (v > 0) of `sym` on an ET day after its
    delisted record's last day (`delisted_registry.resolve`: `last_date`, else `delisted_date`)? Those are the rows the
    pack itself would carry: a symbol trading again (a reused ticker) whose daily this store does not ingest still shows
    it here. True on ANY doubt (no record, a date that does not parse, a store that cannot be read): the symbol then
    stays packed, as before. One indexed seek per timeframe."""
    try:
        from api.services import bars_sqlite
        from api.services import delisted_registry as _dr
        rec = _dr.resolve(sym)
        last = str((rec or {}).get("last_date") or (rec or {}).get("delisted_date") or "")
        d = date.fromisoformat(last[:10])
        nxt = d + timedelta(days=1)
        after = int(datetime(nxt.year, nxt.month, nxt.day, tzinfo=ET).timestamp())
        c = bars_sqlite._conn()
        return any(c.execute("SELECT 1 FROM ohlcv WHERE ticker=? AND tf=? AND ts>=? AND v>0 LIMIT 1",
                             (sym.upper(), tf, after)).fetchone() is not None for tf in _INTRADAY_STORED_TFS)
    except Exception:  # noqa: BLE001 - any doubt: it trades (stays packed)
        return True


def _served_delisted(served: Optional[Callable[[List[str]], Optional[Iterable[str]]]],
                     universe: List[str],
                     trades_after: Optional[Callable[[str], bool]] = None) -> set:
    """(2026-12-09) The symbols of this build's universe that the SERVER answers "delisted" at every intraday
    timeframe (`routers/bars.delisted_intraday_among`: the registry resolves it and every door hands it to the delisted
    branch, the trading-again check included). No intraday pack of the build holds one of them: a device must never
    draw bars where the server answers "delisted" (a quiet or thin proof, or a registry record for a reused symbol,
    would otherwise put its stored rows in a pack). The device then says what the server says: the symbol is named
    under `absent.reasons.delisted` (`_absent_reasons`, `dead`). Empty on any error, or with
    `FFSEED_UNPACK_DELISTED=0` (the packs are then built as before).
    ⛔ (review of #4345) THE SERVER'S RULE READS ITS OWN STORE. Its trading-again check reads the daily bars of the store
    that serves (web), this build reads the worker's: a reused ticker trading again (AGII, MAPS, NLST, SBDS) whose daily
    the worker does not hold would be unpacked here and named delisted while the server serves it live. So a symbol is
    left out only when the server's rule says delisted (that daily check, on this store) AND this store holds no
    intraday trade after the record's last day (`trades_after`, default `_stored_intraday_trade_after_record`); any
    doubt keeps it packed."""
    if not served_delisted_enabled():
        return set()
    try:
        if served is None:
            from api.routers import bars as _bars_router
            served = _bars_router.delisted_intraday_among
        got = served(sorted({str(s).upper() for s in universe if s}))
        trades_after = trades_after or _stored_intraday_trade_after_record
        out = set()
        for s in {str(s).upper() for s in (got or ()) if s}:
            try:
                if not trades_after(s):
                    out.add(s)
            except Exception:  # noqa: BLE001 - any doubt: stays packed
                continue
        return out
    except Exception:  # noqa: BLE001
        log.exception("[ffseed] the served-delisted read failed (the intraday packs are built without it)")
        return set()


def absent_npd_enabled() -> bool:
    return os.environ.get("FFSEED_ABSENT_NPD", "1").strip() != "0"


def _fresh_reference() -> Optional[dict]:
    """The reference listings read whole and now (`ticker_search_index.fresh_reference`), or None."""
    from api.services import ticker_search_index as _tsi
    return _tsi.fresh_reference()


def _default_npd(asof: date, ref: dict) -> Callable[[set], Optional[List[str]]]:
    """The no_provider_data list as the server decides it: the index names of tonight's whole reference
    (`ref["indices"]`) through `routers/bars.no_provider_data_intraday_symbols`, its sample chosen by the as-of session
    (a new one each night)."""
    def npd(taken: set) -> Optional[List[str]]:
        from api.routers import bars as _bars_router
        return _bars_router.no_provider_data_intraday_symbols([s for s, _r in ref["indices"]], taken, seed=asof.isoformat())
    return npd


def _absent_reasons(delisted: Optional[Callable[[set], Optional[List[str]]]], symbols: List[str],
                    ext_syms: List[str], packed: set,
                    no_provider_data: Optional[Callable[[set], Optional[List[str]]]] = None,
                    asof: Optional[date] = None, plain: Iterable[str] = (),
                    reference: Optional[Callable[[], Optional[dict]]] = None,
                    served_dead: frozenset = frozenset()) -> Optional[dict]:
    """(2026-12-08) `{"reasons": {reason: [...]}, "allSession": {reason: [...]}}` (each key only when it has something
    to say), or None. `reasons`: the `absent` list's symbols the server answers with a no-data reason of its own, by
    that reason, so a device says what the server says:
      - `delisted_registry.NO_DATA_REASON`: the dead entities every intraday ask answers `reason: "delisted"` for
        (routers/bars.delisted_intraday_symbols);
      - `bars_fetch.NO_PROVIDER_DATA_REASON`: the index names every intraday ask answers `reason: "no_provider_data"`
        for, the night's proof holding (routers/bars.no_provider_data_intraday_symbols).
    `allSession`: the symbols of those a device may hold through the END of the next session (the client's structural
    bound, sessions.absentClaimUntil); every other one ends at its open, as the plain list does. Both rest on TONIGHT'S
    WHOLE reference (`reference`, default `ticker_search_index.fresh_reference`: every listing read whole and now):
      - a delisted name only when no active listing of any market names it AND this store holds no trade after its
        record's last date (`bars_fetch.delisted_never_traded_after`; the serving pods keep their own stores, refreshed
        from this one by snapshot and written by their own cold fetches, so the reference is the second witness);
      - an index name only when the reference names it as an index and in NO other listing, active or delisted
        (stocks, OTC, crypto, fx); the whole no_provider_data list is that, or nothing.
    Kept apart from `symbols`: a client that does not read this field never claims one of them at all.
    ⛔ FAIL CLOSED: only when the build knows the ACTIVE universe (its ext universe); never a symbol of that universe or
    one a pack of this build holds, never a symbol of the plain list or of another reason (one claim per symbol); no
    whole reference tonight: no index list and no all-session claim; any error of a reason: nothing of it.
    THE SWITCH (`FFSEED_ABSENT_NPD=0`) WITHDRAWS: the list is published EMPTY (`no_provider_data: []`), so every device
    replaces the list it holds at its next manifest read and drops the claims.
    ⭐ (2026-12-09) EXCEPT `served_dead`: the universe symbols the server itself answers "delisted" (`_served_delisted`,
    the server's own rule, its trading-again check included), which no intraday pack of the build holds: they leave the
    active set, so the device says what the server says and they are named under `delisted` too."""
    from api.services.bars_fetch import NO_PROVIDER_DATA_REASON
    active = ({str(s).upper() for s in list(symbols) + list(ext_syms) if s} | packed) - set(served_dead)
    reasons: dict = {}
    whole: dict = {}
    ref_box: list = []

    def ref() -> Optional[dict]:
        if not ref_box:
            try:
                ref_box.append((reference or _fresh_reference)())
            except Exception:  # noqa: BLE001
                log.exception("[ffseed] the reference could not be read whole (no all-session claim tonight)")
                ref_box.append(None)
            if ref_box[0] is None:
                log.warning("[ffseed] no whole reference tonight: no index list, no all-session claim")
        return ref_box[0]

    if absent_delisted_enabled() and (delisted is not None or ext_syms):
        try:
            from api.services.delisted_registry import NO_DATA_REASON
            if delisted is None:
                from api.routers import bars as _bars_router
                delisted = _bars_router.delisted_intraday_symbols
            got = delisted(active)
            dead = sorted({str(s).upper() for s in got if s} - active) if got is not None else []
            if dead:
                reasons[NO_DATA_REASON] = dead
                r = ref()
                if r is not None:
                    from api.services import bars_fetch as _bf
                    from api.services.ticker_search_index import reference_symbol
                    held = [s for s in dead if reference_symbol(s) not in r["active"] and s not in r["active"]
                            and _bf.delisted_never_traded_after(s) is True]
                    if held:
                        whole[NO_DATA_REASON] = held
        except Exception:  # noqa: BLE001
            log.exception("[ffseed] the delisted list could not be read (the absent list is published without it)")
            reasons.pop("delisted", None)
            whole.pop("delisted", None)
    if not absent_npd_enabled():
        reasons[NO_PROVIDER_DATA_REASON] = []      # withdrawn: an explicit empty list replaces any list a device holds
    elif no_provider_data is not None or (ext_syms and asof is not None):
        try:
            r = ref()
            if r is not None:
                taken = (active | r["active"] | r["inactive"] | {str(s).upper() for s in plain if s}
                         | {s for v in reasons.values() for s in v})
                npd = no_provider_data or _default_npd(asof, r)
                got = npd(set(taken))
                none = sorted({str(s).upper() for s in got if s} - taken) if got is not None else []
                if none:
                    reasons[NO_PROVIDER_DATA_REASON] = none
                    whole[NO_PROVIDER_DATA_REASON] = none
        except Exception:  # noqa: BLE001
            log.exception("[ffseed] the no_provider_data list could not be read (the absent list is published without it)")
            reasons.pop(NO_PROVIDER_DATA_REASON, None)
            whole.pop(NO_PROVIDER_DATA_REASON, None)
    out = {}
    if reasons:
        out["reasons"] = reasons
    if whole:
        out["allSession"] = whole
    return out or None


def build(*, tfs: Iterable[str] = SEED_TFS, symbols: Optional[List[str]] = None,
          asof: Optional[date] = None, comp: str = "gzip", read=store_read,
          now: Optional[datetime] = None, min_symbols: Optional[int] = None,
          on_pack: Optional[Callable[[str, bytes, dict], None]] = None,
          splits: Optional[Callable[[date, List[str]], Optional[dict]]] = None,
          complete: Optional[Callable[[str, str], bool]] = None,
          ext_symbols: Optional[List[str]] = None,
          on_ext: Optional[Callable[[str, bytes, dict], None]] = None,
          absent: Optional[Callable[[date, List[str]], Optional[List[str]]]] = None,
          delisted: Optional[Callable[[set], Optional[List[str]]]] = None,
          served_delisted: Optional[Callable[[List[str]], Optional[Iterable[str]]]] = None,
          trades_after: Optional[Callable[[str], bool]] = None,
          no_provider_data: Optional[Callable[[set], Optional[List[str]]]] = None,
          reference: Optional[Callable[[], Optional[dict]]] = None,
          workers: Optional[int] = None,
          no_rows: Optional[Callable[[date, Optional[dict], set], Optional[List[str]]]] = None,
          served: Optional[Callable[[date, str, Dict[str, List[str]]], Optional[object]]] = None,
          left_out: Optional[Callable[[date, str, Dict[str, List[str]], Iterable[str]], Optional[object]]] = None) -> dict:
    """Build every timeframe. Returns {"manifest": {...}, "packs": {tf: bytes}} (or, with
    `on_pack`, hands each pack over as it is finished and keeps no bytes).

    `served` (2026-12-28, ONE SOURCE: `ffseed_served.begin`, passed by the nightly path alone): `served(asof, build,
    {pack key: its symbols})` (a main pack's key is its timeframe, an ext pack's `ext/<tf>`) -> None (FFSEED_SERVED
    off: the default, nothing changes) or the run whose `apply` gives each fit pack it was asked for the rows the
    server serves, where every check holds (see `_build_loop`). Which packs: FFSEED_SERVED_PACKS (default `main`).

    `left_out` (2026-12-29, `ffseed_left_out.begin`, passed by the nightly path alone): `left_out(asof, build, {pack key:
    the names it is built for}, the names only this store knows)` -> None (FFSEED_LEFT_OUT off: the default, nothing
    changes) or the run whose `fill` adds to each fit pack the names it lacks that the server answers whole or deep enough
    to paint (see `_build_loop`).

    A pack that is `unfit` (under its symbol floor; a gated timeframe also under its completeness
    floor) is never published. For D and 1m that raises SeedBuildError, so a broken store never
    replaces a good build. A gated timeframe (5m / 15m / 30m / 60m) is refused ALONE: it is not handed
    to `on_pack`, the manifest does not name it under `tfs` and says why under `refused`, and the other
    timeframes build on. Raises when nothing at all is fit to publish.

    `workers` > 1 builds the packs in that many clean child processes (`ffseed_parallel`); None sizes the pool on the nightly
    path only (`ffseed_parallel.nightly_packs`) and builds serially everywhere else. Either way the packs are consumed
    here in the order below, so the manifest, the refusals and every hand-over are the serial build's."""
    symbols = list(symbols) if symbols is not None else universe()
    stored_only: Optional[frozenset] = None
    if ext_symbols is not None:
        ext_syms = list(ext_symbols)
    else:
        listing, stored = ext_universe_parts(symbols, asof or last_closed_session(now.astimezone(ET) if now else None))
        ext_syms = sorted(set(listing) | set(stored))
        stored_only = frozenset(stored)
        if ext_syms:
            log.info("[ffseed] ext universe: %d symbols (%d the listing names, %d more only the store holds rows for)",
                     len(ext_syms), len(listing), len(stored))
    asof = asof or last_closed_session(now.astimezone(ET) if now else None)
    bid = build_id(now)
    manifest = {
        "v": fmt.FORMAT_VERSION, "kind": fmt.KIND, "build": bid, "asof": asof.isoformat(),
        "built_at": int((now or datetime.now(timezone.utc)).timestamp()), "comp": comp,
        "basis": fmt.BASIS, "grid": fmt.GRID, "universe": {"count": len(symbols)}, "tfs": {},
    }
    packs: Dict[str, bytes] = {}
    # The next session's splits (see next_session_splits): read before any pack, so a build whose list
    # failed still publishes, only without the field. (2026-12-30) The wider packs' tickers are asked for too: a device
    # judges EVERY pack by this one list, and it was empty on a day five of their tickers split.
    every = [*symbols, *ext_syms]
    sp = with_extra_splits((splits or next_session_splits)(asof, every), every)
    sp = with_unmended_splits(sp, every, asof)
    if sp is not None:
        manifest["splits"] = sp
    # the 1m proof (ffseed_onemin THE PROOF): with the default proofs only, as `quiet` in build_tf
    one_min = one_min_quiet = None
    if complete is None:
        from api.services import ffseed_onemin
        one_min = ffseed_onemin.known_complete(asof)
        one_min_quiet = ffseed_onemin.known_quiet(asof)    # (2026-12-20) A QUIET SESSION'S 1m
    refused: Dict[str, dict] = {}
    packed: set = set()                 # every symbol a 5m / 15m / 30m / 60m pack of this build holds (see `absent`)
    basis: Dict[str, set] = {}          # (2026-12-15) symbol -> the intraday timeframes it was left out of as `basis`
    grained: Dict[str, list] = {}       # (2026-12-29) pack -> its series packed at the store's grain (`_say_grained`)
    # SERVED DELISTED (2026-12-09, `_served_delisted`): never in an intraday pack (1m / 5m / 15m / 30m / 60m)
    dead = _served_delisted(served_delisted, list(symbols) + list(ext_syms), trades_after)
    if dead:
        log.info("[ffseed] %d universe symbol(s) the server answers delisted: in no intraday pack (%s)", len(dead),
                 ", ".join(sorted(dead)[:20]))

    def live(syms: List[str], tf: str) -> List[str]:
        return [s for s in syms if str(s).upper() not in dead] if dead and tf in GATED_TFS + ("1",) else syms
    # ⛔ (review of #3716) THE W / M SPLIT LIST IS READ ONCE, HERE, BEFORE ANY PACK IS BUILT OR UPLOADED, and shared by W
    # and M: a read that fails or times out (None) costs the W / M packs their cold symbols, never the build.
    tfs = tuple(tfs)
    wm_list: Optional[frozenset] = None
    if any(tf in WM_TFS for tf in tfs):
        try:
            wm_list = wm_recent_splits(asof)
        except Exception:  # noqa: BLE001
            log.exception("[ffseed] W/M: the split list read failed")
            wm_list = None

    def refuse_wm(tf: str, why: str, stats: Optional[dict] = None) -> None:
        st = stats or {}
        manifest["tfs"].pop(tf, None)
        packs.pop(tf, None)
        manifest.setdefault("refused_wm", {})[tf] = {
            "reason": why, "symbols": st.get("symbols", 0), "underived": st.get("underived", 0),
            "underived_why": dict(st.get("underived_why") or {})}
        log.warning("[ffseed] tf=%s REFUSED, not published (%s; left out as underived: %s)", tf, why,
                    st.get("underived_why") or {})

    # THE PACKS (2026-12-09, `ffseed_parallel`): every pack this build may make, main and ext per timeframe, with the
    # very arguments the serial loop passed (its closures as picklable stand-ins: `Const`, `OneMin`). An ext pack is built ahead of knowing whether its main pack is fit: it is
    # used (and its symbols join the `absent` claim) only where the serial build would have built it.
    from api.services import ffseed_parallel as par
    specs: Dict[str, tuple] = {}
    for tf in tfs:
        if tf in WM_TFS:
            specs[tf] = ((tf, symbols, asof, bid), {"comp": comp, "read": read, "complete": complete,
                                                    "wm_recent": par.Const(wm_list)}, False)
            continue
        kw_tf = {"comp": comp, "read": read, "complete": complete,
                 "complete_1m": par.OneMin(asof, one_min) if tf == "1" and one_min is not None else None,
                 "quiet_1m": par.OneMinQuiet(asof, one_min_quiet) if tf == "1" and one_min_quiet is not None else None}
        claim = tf in absent_tfs()             # the `absent` claim covers these timeframes and no other
        specs[tf] = ((tf, live(symbols, tf), asof, bid), kw_tf, claim)
        if ext_syms:
            specs[f"{EXT_DIR}/{tf}"] = ((tf, live(ext_syms, tf), asof, bid),
                                        dict(kw_tf, **({"tally": stored_only} if stored_only else {})), claim)
    # the audit always rebuilds every symbol a split list of this build names (ffseed_parallel.audit_sample)
    named = set((sp or {}).get("symbols") or {}) | set(wm_list or ())
    pool = par.PackPool(specs, workers if workers is not None else par.workers_for(len(specs)), audit_must=named)
    run = None
    if served is not None:
        try:
            # (FFSEED_SERVED) its reads begin with the build and run beside it; they need only the symbols
            run = served(asof, bid, {key: list(spec[0][1]) for key, spec in specs.items()
                                     if key.split("/")[-1] not in WM_TFS})
        except Exception:  # noqa: BLE001 - never a reason for a build not to run: every pack is the worker's own
            log.exception("[ffseed] the served rows could not begin (the packs are built as before)")
            run = None
    rest = None
    if left_out is not None:
        try:
            rest = left_out(asof, bid, {key: list(spec[0][1]) for key, spec in specs.items()}, stored_only or ())
        except Exception:  # noqa: BLE001 - never a reason for a build not to run: the names stay out, as before
            log.exception("[ffseed] the left-out names could not be asked for (the packs are built as before)")
            rest = None
    try:
        _build_loop(tfs, pool, manifest, packs, refused, packed, symbols, ext_syms, bid, min_symbols, on_pack,
                    on_ext, refuse_wm, basis, run, rest, grained)
    finally:
        pool.finish()
        if run is not None:
            run.close()
        if rest is not None:
            rest.close()
    _say_grained(bid, grained)
    _no_trade().say(bid, manifest)
    _build_tail(manifest, refused, packed, symbols, ext_syms, asof, absent, delisted, no_provider_data, reference,
                dead, no_rows)
    # `basis`: never in the manifest (devices need no names); the worker's re-read takes it (`build_and_publish`)
    return {"manifest": manifest, "packs": packs, "basis": {s: sorted(t, key=int) for s, t in sorted(basis.items())}}


def _note_basis(basis: Optional[Dict[str, set]], tf: str, stats: Optional[dict]) -> None:
    """Add the symbols `stats` left out of `tf` as `basis` (build_tf) to `basis` ({symbol: {tf}})."""
    if basis is None:
        return
    for s in (stats or {}).get("basis_names") or ():
        basis.setdefault(str(s).upper(), set()).add(str(tf))


def _build_loop(tfs, pool, manifest, packs, refused, packed, symbols, ext_syms, bid, min_symbols, on_pack, on_ext,
                refuse_wm, basis: Optional[Dict[str, set]] = None, served=None, left_out=None,
                grained: Optional[Dict[str, list]] = None) -> None:
    """`build`'s pack loop, in the serial build's order (see `build`). `basis` (when given) collects the symbols each
    intraday pack left out as `basis` (`_note_basis`), main and ext, whether or not the pack was fit to publish.
    `served` (an `ffseed_served.Run`, or None): each main pack that is fit to publish, and each ext pack beside it,
    passes its `apply` before it is named, uploaded or diffed (the run takes only the packs FFSEED_SERVED_PACKS names:
    every other comes back as it went in); the W / M packs never do. `left_out` (an `ffseed_left_out.Run`, or None): after
    that, the listed names the pack lacks are added from the server's own answers (`fill`); at a timeframe of the
    `absent` claim they count as packed, so the claim never names one. `grained` (when given) collects each pack's series
    packed at the store's grain (`_note_grained`)."""
    for tf in tfs:
        t0 = time.time()
        if tf in WM_TFS:
            # ⛔ (review of #3716) NOTHING ABOUT W / M MAY STOP THE BUILD: not an unfit pack, and not an EXCEPTION either
            # (a read, the encoder, memory, the upload in `on_pack`). An exception out of here left `latest.json`
            # unwritten and no marker, so every tick re-ran the passes and re-uploaded every pack until W succeeded.
            wst: Optional[dict] = None
            try:
                data, wst, _ = pool.get(tf)
                _note_grained(grained, tf, wst)
                floor = floor_for(tf) if min_symbols is None else min_symbols
                why = unfit(tf, wst, floor)
                if why is not None:
                    refuse_wm(tf, why, wst)
                    continue
                entry = manifest_entry(tf, bid, data, wst)
                v2e, data, entry = _dual(pool, tf, data, wst, entry, bid)
                if on_pack:
                    on_pack(tf, data, entry)
                    if v2e:
                        on_pack(tf, v2e[0], v2e[1])
                else:
                    packs[tf] = data
                    if v2e:
                        packs[f"{V2_DIR}/{tf}"] = v2e[0]
                manifest["tfs"][tf] = entry            # named only once it is built AND handed over
                _name_v2(manifest, "tfs", tf, v2e)
                log.info("[ffseed] tf=%s %d symbols %d bars %d bytes in %.1fs %s (left out as underived: %d %s)", tf,
                         wst["symbols"], wst["bars"], len(data), time.time() - t0, wst.get("secs"), wst["underived"],
                         wst["underived_why"])
            except Exception as e:  # noqa: BLE001
                log.exception("[ffseed] tf=%s failed (the other timeframes are published without it)", tf)
                refuse_wm(tf, f"error: {type(e).__name__}: {e}"[:300], wst)
            continue
        data, stats, add = pool.get(tf)
        if add:
            packed |= add
        _note_basis(basis, tf, stats)
        _note_grained(grained, tf, stats)
        ask_history(tf, stats)
        floor = floor_for(tf) if min_symbols is None else min_symbols
        done = completeness_of(tf, stats)
        if done is not None:
            log.info("[ffseed] tf=%s completeness: %d of %d symbols reach the last bucket (%.1f%%, floor %s); "
                     "%d left out as incomplete", tf, stats["reach_last"], stats["symbols"],
                     100.0 * stats["tail_share"],
                     "none" if done["floor"] is None else f"{done['floor']:.0%}", stats["incomplete"])
        why = unfit(tf, stats, floor)
        if why is not None:
            if tf not in GATED_TFS:
                # What left the symbols out, so a stale store reads differently from an empty or an
                # unreadable one (2026-11-24: "tf D: 0 symbols, floor 1500" four times, every daily stale).
                raise SeedBuildError(
                    f"tf {tf}: {why}: refusing to publish (left out of {len(symbols)}: {stats['stale']} stale, "
                    f"{stats['no_bars']} with no bars, {stats['error']} read errors, "
                    f"{stats['inexact']} not encodable)")
            refused[tf] = {"reason": why, "symbols": stats["symbols"], "symbol_floor": floor,
                           "incomplete": stats["incomplete"], "complete": done}
            log.warning("[ffseed] tf=%s REFUSED, not published (%s): the other timeframes build on and "
                        "devices keep the build they hold for it", tf, why)
            continue
        if served is not None:
            # (2026-12-28, FFSEED_SERVED) the same pack with each symbol's record as the server serves it, where every
            # check of ffseed_served holds; else, and in dry, these very objects. Never raises.
            data, stats = served.apply(tf, data, stats)
        if left_out is not None:
            data, stats, more = left_out.fill(tf, data, stats, served)       # (FFSEED_LEFT_OUT) never raises
            if tf in absent_tfs():
                packed |= more
        entry = manifest_entry(tf, bid, data, stats)
        v2e, data, entry = _dual(pool, tf, data, stats, entry, bid, served=served)
        manifest["tfs"][tf] = entry
        log.info("[ffseed] tf=%s %d symbols %d bars %d bytes in %.1fs %s", tf, stats["symbols"],
                 stats["bars"], len(data), time.time() - t0, stats.get("secs"))
        t1 = time.time()
        if on_pack:
            on_pack(tf, data, entry)
            if v2e:
                on_pack(tf, v2e[0], v2e[1])
        else:
            packs[tf] = data
            if v2e:
                packs[f"{V2_DIR}/{tf}"] = v2e[0]
        _name_v2(manifest, "tfs", tf, v2e)
        if on_pack:
            log.info("[ffseed] tf=%s handed over (upload, delta) in %.1fs", tf, time.time() - t1)
        # the ext pack: only beside a main pack that was fit to publish, the same gates per symbol (a gated
        # timeframe packs only proven-complete symbols), no symbol floor (an empty ext pack is simply not written)
        if ext_syms:
            t2 = time.time()
            xdata, xstats, xadd = pool.get(f"{EXT_DIR}/{tf}")
            if xadd:
                packed |= xadd
            _note_basis(basis, tf, xstats)
            _note_grained(grained, f"{EXT_DIR}/{tf}", xstats)
            ask_history(tf, xstats)
            if xstats["symbols"] > 0:
                if served is not None:
                    # (slice A) the ext pack through the same step, when FFSEED_SERVED_PACKS names it. Never raises.
                    xdata, xstats = served.apply(f"{EXT_DIR}/{tf}", xdata, xstats)
                if left_out is not None:
                    xdata, xstats, more = left_out.fill(f"{EXT_DIR}/{tf}", xdata, xstats, served)
                    if tf in absent_tfs():
                        packed |= more
                xe = ext_entry(tf, bid, xdata, xstats)
                xv2, xdata, xe = _dual(pool, f"{EXT_DIR}/{tf}", xdata, xstats, xe, bid, ext=True, served=served)
                manifest.setdefault("ext", {})[tf] = xe
                log.info("[ffseed] tf=%s ext %d symbols %d bars %d bytes in %.1fs %s%s", tf, xstats["symbols"],
                         xstats["bars"], len(xdata), time.time() - t2, xstats.get("secs"),
                         f" (store-only: {xstats['tally']})" if xstats.get("tally") else "")
                if on_ext:
                    on_ext(tf, xdata, xe)
                    if xv2:
                        on_ext(tf, xv2[0], xv2[1])
                else:
                    packs[f"{EXT_DIR}/{tf}"] = xdata
                    if xv2:
                        packs[f"{V2_DIR}/{EXT_DIR}/{tf}"] = xv2[0]
                _name_v2(manifest, "ext", tf, xv2)


def _dual(pool, key: str, data: bytes, stats: dict, entry: dict, bid: str, ext: bool = False, served=None):
    """DUAL-PUBLISH (see V2_DIR): `(v2, data, entry)` for the pack `key` built as `data` (version 2). With FFSEED_V1 on and
    a `t_base` in it: v2 = (data, its entry at the v2 key) and `data` / `entry` the version 1 copy (`PackPool.v1_of`), else
    v2 None and `data` / `entry` as they came. `served` (FFSEED_SERVED, a main pack): `v1_of` builds each `t_base` symbol
    again from this worker's store, so it starts from the counts those symbols had before the served rows
    (`ffseed_served.Run.before_v1`)."""
    tf = key.split("/")[-1]
    if tf not in fmt.DATE_TFS or not dual_v1_enabled():
        return None, data, entry
    got = pool.v1_of(key, data, stats if served is None else served.before_v1(key, data, stats))
    if got is None:
        return None, data, entry
    d1, s1 = got
    e1 = (ext_entry if ext else manifest_entry)(tf, bid, d1, s1)
    log.info("[ffseed] tf=%s%s version 1 copy: %d bytes (version 2: %d), %d series clipped at 1970", tf,
             " ext" if ext else "", len(d1), len(data), len(fmt.read_trailer(data).get("t_base") or {}))
    return (data, v2_entry(entry)), d1, e1


def _name_v2(manifest: dict, side: str, tf: str, v2e) -> None:
    if v2e:
        manifest.setdefault(V2_DIR, {}).setdefault(side, {})[tf] = v2e[1]


def _once(fn: Callable[[], Optional[dict]]) -> Callable[[], Optional[dict]]:
    """`fn` called at most once; its answer (or its exception) every time after."""
    box: list = []

    def call() -> Optional[dict]:
        if not box:
            try:
                box.append((True, fn()))
            except Exception as e:  # noqa: BLE001 - raised again to every caller, as the first one saw it
                box.append((False, e))
        ok, v = box[0]
        if not ok:
            raise v
        return v
    return call


#: (asof, reference, taken) of the last build's no-rows claim: what `_prove_no_rows_after_publish` asks about
_NOROWS_NEXT: list = []


def _prove_no_rows_after_publish() -> None:
    """(review of #4426) The no-rows list's provider asks, AFTER the manifest is published (`build_and_publish`): they
    feed the next night's claim and never delay this one. Never raises."""
    if not _NOROWS_NEXT:
        return
    asof, ref, taken = _NOROWS_NEXT.pop()
    try:
        from api.services import ffseed_norows
        ffseed_norows.prove(asof, ref, taken)
    except Exception:  # noqa: BLE001 - the next night claims from the ledger as it stands
        log.exception("[ffseed] the no-rows proofs failed (the next build claims from the ledger as it stands)")


def _no_rows_claim(absent: dict, symbols: List[str], ext_syms: List[str], packed: set, asof: date,
                   ref: Callable[[], Optional[dict]],
                   no_rows: Optional[Callable[[date, Optional[dict], set], Optional[List[str]]]] = None) -> None:
    """(2026-12-09) THE KNOWN NO-ROWS LIST (`ffseed_norows`): delisted names the server answers with no rows, each one
    proved by the server's own verdict, added to `absent.reasons.no_provider_data` (the reason that answer carries). Never
    a symbol of this build's universe or packs, of the plain list or of another reason (one claim per symbol), and never
    under `allSession`: a named symbol's claim ends at the next session's open, as the plain list's does. Withdrawn with
    the index list (`FFSEED_ABSENT_NPD=0` publishes that reason empty). Any error: nothing of it.
    ⛔ (review of #4426) NO PROVIDER IS ASKED HERE, before the publish: `ffseed_norows.claim` reads the saved ledger and
    checks each symbol again now (nothing stored, the live stock path, a delisted-only listing). The asks run AFTER the
    manifest is published (`_prove_no_rows_after_publish`, from `build_and_publish`) and feed the next night."""
    from api.services.bars_fetch import NO_PROVIDER_DATA_REASON as npd
    if not absent_npd_enabled():
        return
    try:
        reasons = absent.get("reasons") or {}
        taken = ({str(s).upper() for s in list(symbols) + list(ext_syms) if s} | set(packed)
                 | {str(s).upper() for s in absent.get("symbols") or ()}
                 | {s for r, v in reasons.items() if r != npd for s in v})
        try:
            r = ref()
        except Exception:  # noqa: BLE001
            r = None
        if no_rows is None:
            from api.services import ffseed_norows
            no_rows = ffseed_norows.claim
            _NOROWS_NEXT[:] = [(asof, r, frozenset(taken))]      # tonight's proofs, after the publish
        got = no_rows(asof, r, set(taken))
        mine = sorted({str(s).upper() for s in (got or ()) if s} - taken)
        if mine:
            absent.setdefault("reasons", {})[npd] = sorted(set(reasons.get(npd) or ()) | set(mine))
    except Exception:  # noqa: BLE001
        log.exception("[ffseed] the no-rows list could not be read (the absent list is published without it)")


def _build_tail(manifest, refused, packed, symbols, ext_syms, asof, absent, delisted, no_provider_data, reference,
                dead, no_rows=None) -> None:
    """`build` after its packs: the `absent` list, the universe counts, the refusals."""
    # ABSENT (2026-12-06): the symbols of this build's universe PROVEN to have no intraday bars
    # (`ffseed_intraday.proved_absent`), so a device can say "no data" for one at once instead of waiting on the
    # network. After every pack: a symbol a main or ext pack of this build holds AT ONE OF THE CLAIM'S TIMEFRAMES
    # (5m / 15m / 30m / 60m, and 1m since 2026-12-20: `absent_tfs`) is never named. One held only by the D, W or M pack
    # stays: most symbols with no intraday bars do have daily bars, and the claim says nothing about those timeframes. The field is OMITTED, never
    # empty in its place, when the proof cannot be read or the feature is off.
    try:
        if absent is None:
            from api.services import ffseed_intraday
            absent = ffseed_intraday.proved_absent
        gone = absent(asof, sorted(set(symbols) | set(ext_syms)))
        if gone is not None:
            manifest["absent"] = {"asof": asof.isoformat(), "tfs": list(absent_tfs()),
                                  "symbols": sorted({str(s).upper() for s in gone if s} - packed)}
    except Exception:  # noqa: BLE001 - no proof, no claim: the build is published without the field
        log.exception("[ffseed] the absent list could not be read (published without it)")
        manifest.pop("absent", None)
    if "absent" in manifest:
        ref_once = _once(reference or _fresh_reference)       # ONE whole reference read for every claim below
        by_reason = _absent_reasons(delisted, symbols, ext_syms, packed, no_provider_data, asof,
                                    manifest["absent"]["symbols"], ref_once,
                                    served_dead=frozenset(dead))
        if by_reason:
            manifest["absent"].update(by_reason)
        if ext_syms or no_rows is not None:
            _no_rows_claim(manifest["absent"], symbols, ext_syms, packed, asof, ref_once, no_rows)
    if ext_syms:
        manifest["universe"]["ext"] = len(ext_syms)
    # (2026-12-10) the tickers a device may build W / M for from the daily it holds (wm_from_daily `device_symbols`): DARK, no
    # field at all unless BARS_WM_FROM_D=1
    try:
        from api.services import wm_from_daily
        if wm_from_daily.enabled():
            names = wm_from_daily.named()
            if names:
                manifest["wm_from_d"] = {"symbols": names}
    except Exception:  # noqa: BLE001 - no list: devices ask the server, as now
        log.exception("[ffseed] the W / M from daily list could not be read (published without it)")
        manifest.pop("wm_from_d", None)
    if refused:
        manifest["refused"] = refused
    if not manifest["tfs"]:
        raise SeedBuildError("no timeframe is fit to publish: "
                             + "; ".join(f"tf {tf}: {r['reason']}" for tf, r in refused.items()))


# --------------------------------------------------------------------------------------------
# publish (R2, DATA_SYNC_* bucket) + the nightly loop
# --------------------------------------------------------------------------------------------

def _upload_pack(entry: dict, data: bytes) -> None:
    from api.services import data_sync
    if not data_sync.put_bytes(entry["key"], data, CONTENT_TYPE):
        raise SeedBuildError(f"upload failed: {entry['key']}")


#: one writer of `latest.json` at a time: a build's publish, and `restate_wm` between builds
_MANIFEST_LOCK = threading.Lock()


def restate_wm(names: list) -> bool:
    """(2026-12-10) The published manifest's `wm_from_d` list set to `names` (none: the field removed), everything else as it
    is. A device reads the manifest again within 25 minutes, so a ticker goes live, or is taken back, between builds.
    Returns whether it was uploaded; nothing is written when it already says so, or could not be read."""
    from api.services import data_sync
    with _MANIFEST_LOCK:
        m = _read_published_manifest()
        want = {"symbols": list(names)} if names else None
        if m is None or m.get("wm_from_d") == want:
            return False
        m.pop("wm_from_d", None)
        if want:
            m["wm_from_d"] = want
        body = json.dumps(m, sort_keys=True, separators=(",", ":")).encode("ascii")
        return bool(data_sync.put_bytes(f"{PREFIX}/latest.json", body, "application/json"))


def _publish_manifest(m: dict, keep: Iterable[str] = ()) -> dict:
    """Upload the manifest, then prune old builds (never one named in `keep`)."""
    from api.services import data_sync
    body = json.dumps(m, sort_keys=True, separators=(",", ":")).encode("ascii")
    with _MANIFEST_LOCK:
        put = data_sync.put_bytes(f"{PREFIX}/latest.json", body, "application/json")
    if not put:
        raise SeedBuildError("manifest upload failed")
    try:
        prune(KEEP_BUILDS, m["build"], tuple(keep))
    except Exception:  # noqa: BLE001
        log.exception("[ffseed] prune failed (non-fatal)")
    return m


def publish(built: dict) -> dict:
    """Upload every pack of an in-memory build, then `ffseed/latest.json` LAST (a reader never
    sees a manifest that names a pack not yet uploaded), then prune old builds."""
    from api.services import data_sync
    if not data_sync.credentials_ok():
        raise SeedBuildError("R2 not configured")
    m = built["manifest"]
    for tf, data in built["packs"].items():
        names = m
        if tf.startswith(V2_DIR + "/"):               # DUAL-PUBLISH: the version 2 copy (V2_DIR)
            names, tf = m[V2_DIR], tf.split("/", 1)[1]
        if tf.startswith(EXT_DIR + "/"):
            _upload_pack(names["ext"][tf.split("/", 1)[1]], data)
        else:
            _upload_pack(names["tfs"][tf], data)
    return _publish_manifest(m)


# --------------------------------------------------------------------------------------------
# the daily delta (ffseed_delta): what a device holding the previous build needs
# --------------------------------------------------------------------------------------------

_CACHE_DIR = "ffseed_cache"        # <DATA_DIR>/ffseed_cache/<build>/<tf>.ffs: the newest build's packs


def _cache_path(build_id: str, tf: str) -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), _CACHE_DIR, build_id, f"{tf}.ffs")


def _manifest_or_none(m) -> Optional[dict]:
    """`m` when it reads as a seed manifest (kind, build, a `tfs` object), else None: a malformed one is
    never a delta base and never stops a build."""
    ok = isinstance(m, dict) and m.get("kind") == fmt.KIND and m.get("build") and isinstance(m.get("tfs"), dict)
    return m if ok else None


def _read_published_manifest() -> Optional[dict]:
    """The manifest devices hold now (the base of tonight's delta), or None."""
    from api.services import data_sync
    try:
        raw = data_sync.get_bytes(f"{PREFIX}/latest.json")
        return _manifest_or_none(json.loads(raw) if raw else None)
    except Exception:  # noqa: BLE001
        return None


def _base_pack(base_entry: dict, base_build: str, tf: str) -> Optional[bytes]:
    """The base build's pack: this worker's local copy, else R2; only bytes whose sha256 is the base
    manifest's are ever used."""
    from api.services import data_sync
    want = base_entry.get("sha256")
    # (DUAL-PUBLISH) the version 2 copy is kept as `v2-<tf>`: whichever the entry names, its sha256 says
    for name in (tf, f"{V2_DIR}-{tf}"):
        try:
            with open(_cache_path(base_build, name), "rb") as f:
                data = f.read()
            if hashlib.sha256(data).hexdigest() == want:
                return data
        except OSError:
            pass
    data = data_sync.get_bytes(base_entry["key"])
    if data is not None and hashlib.sha256(data).hexdigest() == want:
        return data
    return None


def _cache_pack(build_id: str, tf: str, data: bytes) -> None:
    try:
        path = _cache_path(build_id, tf)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        tmp = path + ".tmp"
        with open(tmp, "wb") as f:
            f.write(data)
        os.replace(tmp, path)
    except OSError:
        log.warning("[ffseed] could not keep a local copy of %s/%s", build_id, tf)


def _prune_cache(keep_build: str) -> None:
    import shutil
    root = os.path.join(os.environ.get("DATA_DIR", "/data"), _CACHE_DIR)
    try:
        for name in os.listdir(root):
            if name != keep_build:
                shutil.rmtree(os.path.join(root, name), ignore_errors=True)
    except OSError:
        pass


# A REBUILD OF A SESSION ALREADY PUBLISHED (a gated retry, a force) must not move the delta base. Devices hold
# the PREVIOUS session's build overnight (B0); the session's first build B1 diffs against it. A rebuild B2 that
# diffed against what is published NOW (B1) would hand every device on B0 a delta for another base, which the
# device refuses ('other-base', engine.js `_deltaRefusal`) and then downloads every full pack (~80 MB instead
# of ~16 MB); and FFSEED_KEEP=2 would prune B0 at B2's publish, so a second rebuild B3 could not diff against it
# either. So the session's first build records the manifest it diffed against (<DATA_DIR>/.ffseed_delta_base.json,
# keyed on the as-of day); a rebuild of that session diffs each timeframe against that manifest (against the
# published one for a timeframe the recorded one does not hold, or whose pack is gone or gives no proven
# delta; a malformed record reads as none) and keeps that build on R2. The manifest
# format does not change: `delta.base` names that build, as a device holding it expects. A device that took B1
# in the meantime is the one that downloads the full pack.

_DELTA_BASE_FILE = ".ffseed_delta_base.json"

# ⭐ (2026-12-28, review M2 of #6670) A REBUILD FORCED LONG AFTER THE SESSION'S BUILD DIFFS AGAINST THE BUILD DEVICES HOLD.
# The rule above is right while devices still hold B0: the night's retries, the pre-open pass. A rebuild FORCED half a
# day or more after the session's build went out (FFSEED_FORCE_ASOF on a closed day: the FFSEED_SERVED switch-on, its
# undo) finds every device that has been open since ON that build (B1), and a delta from B0 makes each of them
# download every main pack whole (about 270 MB). So a FORCED rebuild of a session whose published build is older than
# FORCED_FROM_PUBLISHED_S diffs each timeframe against the PUBLISHED build first (the recorded base second, as the
# fallback), and names the published entry as the one step of its `chain` when that entry has a delta of its own: a
# device still on the build before takes that delta, then this one (engine.js `_chainStep`: the evening D's mechanism,
# one hop), a device on neither the full pack, as before. Both builds stay on R2 (`keep`). Nothing else changes: a
# rebuild that is not forced, or forced sooner, diffs as above.
FORCED_FROM_PUBLISHED_S = 12 * 3600.0
#: is the build this thread is making a FORCED rebuild (`nightly(forced=True)`: FFSEED_FORCE_ASOF)? Set around the
#: night's work rather than handed down as an argument: `build_and_publish` keeps the one call every night makes.
_forced_build = threading.local()


def build_age_s(build, now: Optional[datetime] = None) -> Optional[float]:
    """Seconds since the build `build` began (its id is its UTC minute: `build_id`); None when it is not such an id."""
    try:
        began = datetime.strptime(str(build), "%Y%m%dT%H%MZ").replace(tzinfo=timezone.utc)
    except ValueError:
        return None
    now = now or datetime.now(timezone.utc)
    if now.tzinfo is None:
        now = now.replace(tzinfo=timezone.utc)
    return (now - began).total_seconds()


def chain_published(tf: str, entry: dict, published: Optional[dict]) -> Optional[dict]:
    """(FORCED_FROM_PUBLISHED_S) `entry` (its delta attached) of a forced rebuild: when that delta is from the build
    `published` names for `tf` and that build's own entry has a delta, add it as the one step of `entry["chain"]`.
    Returns the step, or None (no chain: a device on the build before takes the full pack). Never raises."""
    try:
        prior = ((published or {}).get("tfs") or {}).get(tf)
        d = entry.get("delta")
        if entry.get("chain") or not isinstance(prior, dict) or not isinstance(d, dict):
            return None
        base = entry_build(published, tf)
        if d.get("base") != base or not isinstance(prior.get("delta"), dict):
            return None
        step = dict({k: v for k, v in prior.items() if k not in ("chain", "splits", "day_ok")}, build=base)
        entry["chain"] = [step]
        return step
    except Exception:  # noqa: BLE001 - a chain is optional
        log.exception("[ffseed] no chain to the published build for %s", tf)
        return None


def _delta_base_path() -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), _DELTA_BASE_FILE)


def _read_delta_base(asof: date) -> Optional[dict]:
    """The manifest the first build of `asof` diffed against, as that build recorded it, or None."""
    try:
        with open(_delta_base_path(), encoding="ascii") as f:
            st = json.load(f)
        if st.get("asof") == asof.isoformat():
            return _manifest_or_none(st.get("manifest"))
    except Exception:  # noqa: BLE001 - no record: the rebuild diffs against the published build
        pass
    return None


def _write_delta_base(asof: date, m: dict) -> None:
    try:
        tmp = _delta_base_path() + ".tmp"
        with open(tmp, "w", encoding="ascii") as f:
            json.dump({"asof": asof.isoformat(), "manifest": m}, f, sort_keys=True, separators=(",", ":"))
        os.replace(tmp, _delta_base_path())
    except Exception:  # noqa: BLE001
        log.warning("[ffseed] could not record the delta base of as-of %s (a rebuild of it would diff against "
                    "the session's own build)", asof)


def entry_build(m: dict, tf: str, side: str = "tfs") -> str:
    """The build of `m`'s pack of `tf`: the entry's own `build` where it names one (an evening D publish,
    ffseed_dfirst), else the manifest's. The device engine reads it the same way (engine.js `_entryAt`)."""
    e = (m.get(side) or {}).get(tf)
    own = e.get("build") if isinstance(e, dict) else None
    return own if isinstance(own, str) and own else m["build"]


def attach_delta(tf: str, data: bytes, entry: dict, base_m: Optional[dict], asof_iso: str,
                 upload: Callable[[str, bytes], bool]) -> Optional[dict]:
    """Build, PROVE (ffseed_delta.verify_delta) and upload the delta base -> this build for one
    timeframe, and record it as `entry["delta"]`. Any failure: no delta, logged; never raises."""
    from api.services import ffseed_delta
    try:
        if not base_m or tf not in (base_m.get("tfs") or {}):
            return None
        # (2026-12-23, ffseed_dfirst) an entry may name its OWN build: the D of an evening publish sits in a manifest of
        # the build before (`dfirst`). The delta's base is the build of the pack devices hold for THIS timeframe.
        base_build = entry_build(base_m, tf)
        base = _base_pack(base_m["tfs"][tf], base_build, tf)
        if base is None:
            log.warning("[ffseed] no verified base pack %s/%s: no delta", base_build, tf)
            return None
        sp = base_m.get("splits") or {}
        rebase = list((sp.get("symbols") or {}).keys()) if sp.get("session") == asof_iso else []
        delta, st = ffseed_delta.build_delta(base, data, splits_symbols=rebase)
        key = entry["key"][: -len(".ffs")] + ".delta.ffs"
        if not upload(key, delta):
            log.warning("[ffseed] delta upload failed: %s", key)
            return None
        entry["delta"] = {
            "base": base_build, "base_asof": base_m.get("asof"), "key": key,
            "url": entry["url"][: -len(".ffs")] + ".delta.ffs", "bytes": len(delta),
            "sha256": hashlib.sha256(delta).hexdigest(), "symbols": st["symbols"],
            "ops": {k: st[k] for k in ffseed_delta.OPS},
        }
        return entry["delta"]
    except Exception as e:  # noqa: BLE001 - a delta is optional; the full pack is always published
        log.warning("[ffseed] no delta for %s: %s", tf, e)
        return None


def build_and_publish(**kw) -> dict:
    """The nightly path: each pack is uploaded as soon as its turn comes and then dropped (built in parallel here,
    `ffseed_parallel`, a finished pack waits in memory for its turn: ~0.6 GB at most); next to it, when it can be
    PROVEN, the delta from the build devices hold (see the block above for a rebuild of a published session); the
    manifest goes up last."""
    from api.services import data_sync
    if not data_sync.credentials_ok():
        raise SeedBuildError("R2 not configured")
    published = _read_published_manifest()
    kw.setdefault("tfs", publish_tfs())                # the nightly path: W and M beside the six first-frame packs
    from api.services import ffseed_served
    # (FFSEED_SERVED, off by default: `begin` then answers None) `served_room_s` (review H2 of #6670, the pre-open pass):
    # the seconds that step may ADD to this build; it is that step's own deadline and nothing else reads it
    room = kw.pop("served_room_s", None)
    if room is None:
        kw.setdefault("served", ffseed_served.begin)
    else:
        kw.setdefault("served", lambda a, b, by_tf: ffseed_served.begin(a, b, by_tf, room_s=float(room)))
    # (2026-12-29, ffseed_preopen THE PUBLISHES' CLOCK) `waits`: a caller that measures this build is told the seconds it
    # spent on what is not the build: the served rows' step, the left-out names' reads and the W / M exceptions its
    # manifest waited for
    waits = kw.pop("waits", None)
    begin, runs = kw["served"], []
    if waits is not None and begin is not None:
        kw["served"] = lambda a, b, by_tf: runs.append(begin(a, b, by_tf)) or runs[-1]
    asof = kw.pop("asof", None) or last_closed_session()
    rebuild = published is not None and published.get("asof") == asof.isoformat()
    first_base = _read_delta_base(asof) if rebuild else None
    # (review M2 of #6670) a FORCED rebuild of a build devices have held for half a day: FORCED_FROM_PUBLISHED_S
    age = build_age_s(published.get("build"), kw.get("now")) if rebuild else None
    forced = bool(kw.pop("forced", False)) or bool(getattr(_forced_build, "on", False))
    from_published = forced and age is not None and age >= FORCED_FROM_PUBLISHED_S
    if from_published:
        log.warning("[ffseed] forced rebuild of as-of %s: the published build %s is %.1f h old, so devices hold it: "
                    "deltas are from it, chained to its own delta for a device still on the build before",
                    asof, published.get("build"), age / 3600.0)
    if not rebuild:
        if published is not None:
            _write_delta_base(asof, published)        # this session's first build: what devices hold now
    elif first_base is None:
        log.warning("[ffseed] rebuilding as-of %s: no record of the build its first build diffed against; deltas "
                    "are from %s (the same session's build)", asof, published.get("build"))

    def bases_for(tf: str) -> List[dict]:
        """The manifests to diff `tf` against, in order: the recorded base, then the published build (when
        the recorded one lacks `tf`, or its pack cannot be read or proven: never no delta for that alone)."""
        out: List[dict] = []
        for m in ((published, first_base) if from_published else (first_base, published)):
            if m and tf in m["tfs"] and all(m["build"] != o["build"] for o in out):
                out.append(m)
        return out

    # A rebuild re-reads the next session's splits; when that read fails, the published list of the SAME
    # session stands (it answered completely for that session) rather than a manifest without the field.
    held = published.get("splits") if rebuild else None
    read_splits = kw.pop("splits", None) or next_session_splits

    def splits(a: date, syms: List[str]) -> Optional[dict]:
        sp = read_splits(a, syms)
        if (sp is None and isinstance(held, dict) and held.get("session") == next_session(a).isoformat()
                and isinstance(held.get("symbols"), dict)):
            log.warning("[ffseed] as-of %s: the split list could not be read again; keeping the one %s published "
                        "for %s", a, published.get("build"), held["session"])
            return held
        return sp

    # (2026-12-09) The `absent` list is NOT carried over like the split list: a rebuild whose proof ledger cannot be read
    # publishes no list. The one the session published may rest on a rule since withdrawn (until 2026-12-09 a 15m
    # entry over 400 days, while the serve path reads 60m back 3,200: SJW), and an absent claim must be proved by
    # THIS build or not made (2026-12-06 to 12-08 it kept the published list).
    read_absent = kw.pop("absent", None)

    def absent(a: date, syms: List[str]) -> Optional[List[str]]:
        from api.services import ffseed_intraday
        return (read_absent or ffseed_intraday.proved_absent)(a, syms)

    def on_pack(tf, data, entry):
        _upload_pack(entry, data)
        v2 = is_v2_entry(entry)
        # DUAL-PUBLISH: a version 2 pack diffs against the version 2 copy of each base (its `v2` entry), or that base's
        # own entry where it has none (the first dual build: what devices hold is version 1; codec / delta refuse a keep
        # or merge across a time base change, so a device holding the other version falls back to the full pack)
        cands = [v2_view(b) for b in bases_for(tf)] if v2 else bases_for(tf)
        for i, base_m in enumerate(cands):
            if attach_delta(tf, data, entry, base_m, asof.isoformat(),
                            lambda key, blob: data_sync.put_bytes(key, blob, CONTENT_TYPE)) is not None:
                break
            if i + 1 < len(cands):
                log.warning("[ffseed] tf=%s: no delta from %s; trying %s", tf, base_m["build"], cands[i + 1]["build"])
        # (2026-12-23) THE EVENING D's CHAIN (ffseed_dfirst): devices that took the evening D hold its build and take this
        # delta from it; a device still on the build before takes the evening entry's own delta first (engine.js `_chainStep`).
        # A same-session REBUILD chains onto the manifest its deltas are from (the recorded one: the evening manifest),
        # never the session's own earlier build (review of #6190 F1)
        from api.services import ffseed_dfirst
        chain_base = first_base or published
        ffseed_dfirst.chain_onto(tf, entry, v2_view(chain_base) if v2 else chain_base, asof.isoformat())
        if from_published:
            chain_published(tf, entry, v2_view(published) if v2 else published)
        _cache_pack(entry["key"].split("/")[1], f"{V2_DIR}-{tf}" if v2 else tf, data)

    def on_ext(tf, data, entry):
        _upload_pack(entry, data)
        if tf == "D" and wm_exceptions_enabled():               # for the W / M exceptions below
            _cache_pack(entry["key"].split("/")[1], f"{V2_DIR}-ext-D" if is_v2_entry(entry) else "ext-D", data)

    from api.services import ffseed_left_out
    # (FFSEED_LEFT_OUT, off by default: `begin` then answers None) `left_out_room_s` (the pre-open pass): the most seconds
    # the night leaves that step's reads
    names_room = kw.pop("left_out_room_s", None)
    kw.setdefault("left_out", ffseed_left_out.begin if names_room is None else
                  lambda *a: ffseed_left_out.begin(*a, room_s=float(names_room)))
    names, names_runs = kw["left_out"], []
    if waits is not None and names is not None:
        kw["left_out"] = lambda *a: names_runs.append(names(*a)) or names_runs[-1]
    wm_first = kw.pop("wm_first", None)
    wm_reserve_s = float(kw.pop("wm_reserve_s", 0.0) or 0.0)
    built = build(on_pack=on_pack, on_ext=on_ext, asof=asof, splits=splits, absent=absent, **kw)
    if waits is not None:
        waits["served_s"] = sum(run.spent_s for run in runs if run is not None)
        read = [run.reads_s for run in names_runs if run is not None]
        if read:
            waits["left_out_s"] = sum(read)
    # every pack of the build is up: a restart from here on publishes THIS manifest, it builds nothing again
    # (`resume_pending`, from `_nightly`)
    _write_pending(asof, built)
    # ⭐ (2026-12-22) D AND ITS W / M IN ONE MANIFEST (ffseed_wm_exceptions.before_publish: a device that took a new D from
    # a manifest naming no W / M sent every weekly / monthly chart to the server until it read the manifest again). The
    # packs are up; the manifest waits for the W / M exceptions of this build, devices keeping the build before
    # meanwhile, ONLY where `wm_first_budget` gives the time (FFSEED_WM_FIRST on, the room before the next session beside
    # `wm_reserve_s`, what the caller still owes) and for no longer than that budget. Otherwise, and on any failure, the
    # manifest goes out without them and `wm_step` adds them, as before. The line says which path ran.
    # `wm_first=False`: never.
    # ⛔ THE BUILD DEVICES HOLD IS NEVER PRUNED BY THIS PUBLISH (2026-12-22): a build that died before its manifest left
    # a folder newer than it, and FFSEED_KEEP counts folders, so the next publish would delete the live build (and the
    # delta base of the session's later rebuilds with it)
    # (2026-12-23) ...nor an evening D a base names (ffseed_dfirst.held_builds): this build's D delta and chain are from it
    from api.services import ffseed_dfirst
    keep = [b["build"] for b in (first_base, published) if b]
    keep += sorted(set().union(*(ffseed_dfirst.held_builds(b) for b in (first_base, published) if b)) - set(keep))
    d_ready = time.time()              # (2026-12-25) the new D is ready: D_STALE_MAX_S counts from here
    named = False                      # (does the first manifest name this build's W / M?)
    if wm_first is not False and wm_exceptions_enabled() and "D" in built["manifest"]["tfs"]:
        budget, why = wm_first_budget(asof, wm_reserve_s)
        # ⛔ (2026-12-25, round 4) THE 70 MINUTES RUN UNTIL MEMBERS HAVE THE NEW D: what the caller still spends before
        # its next manifest (`wm_reserve_s`: the pre-open's eth publish) comes out of the wait
        left = D_STALE_MAX_S - float(wm_reserve_s or 0) - (time.time() - d_ready)
        if budget > left:
            budget = max(0.0, left)
            why = why or (f"the {D_STALE_MAX_S:.0f} s a new D may wait for members, less {float(wm_reserve_s or 0):.0f} s "
                          f"still owed, leave {left:.0f} s")
        # (2026-12-25, round 4) a rebuild that would be HELD is recorded BEFORE the wait, with `d_ready_at`: a restart in
        # the wait then finds the hold, and its first turn resumes or releases it (otherwise the rebuild was lost, devices
        # keeping the old D until a later build). Same thread as the step (`tick` -> the pre-open), so nothing else can
        # take it meanwhile. Cleared below unless the build is held after all.
        prewritten = budget > 0 and hold_due(rebuild, published)
        if prewritten:
            _write_held(asof, built, published, keep, d_ready)
        if budget > 0:
            from api.services import ffseed_wm_exceptions
            began = time.time()
            named = ffseed_wm_exceptions.before_publish(built["manifest"], *_wm_dailies(built["manifest"]),
                                                        deadline=time.monotonic() + budget)
            if waits is not None:
                waits["wm_s"] = time.time() - began
        if not named:
            why = why or "they could not be built in time or at all: see [ffseed-wm]"
        # ⭐ (2026-12-25) A REBUILD NEVER TAKES W / M AWAY (`hold_due`): devices keep the published build of this
        # session, D and W / M together, until this build's own W / M are ready (`wm_step` -> `_held_step`)
        # ...and a hold that could not end before that (what is left of the 70 minutes is under what is still owed) is
        # not taken: published as it is, as master does
        spent = d_ready + D_STALE_MAX_S - time.time() <= float(wm_reserve_s or 0)
        if not named and hold_due(rebuild, published) and spent:
            why = f"{why}; not held: the {D_STALE_MAX_S:.0f} s a new D may wait for members are spent"
        elif not named and hold_due(rebuild, published):
            log.warning("[ffseed] %s W / M path: HELD (%s). The manifest devices hold, %s of the same session, names "
                        "its W / M: this build is published by wm_step once its own W / M are built, never without "
                        "them", built["manifest"]["build"], why, published["build"])
            _write_held(asof, built, published, keep, d_ready)
            _clear_pending()
            # (the manifest devices hold, marked: a caller can tell that this build was HELD, not published)
            return {**published, "held_build": built["manifest"]["build"]}
        if prewritten:
            _clear_held()              # (not held after all: named, or the 70 minutes are spent)
        log.warning("[ffseed] %s W / M path: %s", built["manifest"]["build"],
                    "FIRST (named in the build's first manifest)" if named else f"AFTER the manifest, by wm_step ({why})")
    m = _publish_manifest(built["manifest"], keep)
    _clear_pending()
    _prune_cache(m["build"])
    _prove_no_rows_after_publish()
    # (2026-12-15) the symbols left out as `basis`, for the worker's vendor re-read (FFSEED_BASIS_REREAD; never raises)
    from api.services import ffseed_basis_reread
    ffseed_basis_reread.note_build(m["build"], asof, built.get("basis"))
    if named:
        # (2026-12-25) its W / M journal, once the manifest naming them is out. ⛔ NEVER on a manifest WITHOUT them
        # (round 4): `after_publish` resumes from it, and removes it once it has named them
        from api.services import ffseed_wm_exceptions
        ffseed_wm_exceptions.journals_drop(only_build=m["build"])
    return m


def prune(keep: int, current: str, protect: Iterable[str] = ()) -> List[str]:
    """Delete every build but `current`, the newest `keep` and the ones in `protect`."""
    from api.services import data_sync
    cl, bkt = data_sync._client(), data_sync._bucket()
    if not cl or not bkt:
        return []
    builds = {current}
    for page in cl.get_paginator("list_objects_v2").paginate(Bucket=bkt, Prefix=f"{PREFIX}/"):
        for o in page.get("Contents", []):
            parts = o["Key"].split("/")
            if len(parts) == 3 and len(parts[1]) == 14 and parts[1].endswith("Z"):
                builds.add(parts[1])
    protect = set(protect) | set(filter(None, [held_build()]))   # (2026-12-25) a held build waits for its W / M
    gone = [b for b in sorted(builds, reverse=True)[max(1, keep):] if b != current and b not in protect]
    for b in gone:
        for page in cl.get_paginator("list_objects_v2").paginate(Bucket=bkt, Prefix=f"{PREFIX}/{b}/"):
            for o in page.get("Contents", []):
                try:
                    cl.delete_object(Bucket=bkt, Key=o["Key"])
                except Exception:  # noqa: BLE001
                    pass
    return gone


def _marker_path() -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), _MARKER_FILE)


def _read_marker() -> int:
    try:
        with open(_marker_path(), encoding="ascii") as f:
            return int(f.read().strip() or 0)
    except Exception:  # noqa: BLE001
        return 0


def _write_marker(ymd: int) -> None:
    try:
        tmp = _marker_path() + ".tmp"
        with open(tmp, "w", encoding="ascii") as f:
            f.write(str(int(ymd)))
        os.replace(tmp, _marker_path())
    except Exception:  # noqa: BLE001
        pass


def should_build(now: Optional[datetime] = None, published: Optional[int] = None) -> bool:
    """True once per closed session, after BUILD_AFTER_MIN ET on that session's day (or any time
    after that day). Never for a session already published."""
    now = now or datetime.now(ET)
    target = int(last_closed_session(now, after_min=BUILD_AFTER_MIN).strftime("%Y%m%d"))
    return target > (published if published is not None else _read_marker())


#: A forced rebuild of the newest closed session (whose marker already exists), done once:
#: `FFSEED_FORCE_ASOF=YYYY-MM-DD` on the worker. Recorded here so the variable can stay set.
_FORCED_FILE = ".last_ffseed_forced"


def _forced_path() -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), _FORCED_FILE)


def _read_forced() -> str:
    try:
        with open(_forced_path(), encoding="ascii") as f:
            return f.read().strip()
    except Exception:  # noqa: BLE001
        return ""


def _write_forced(asof_iso: str) -> None:
    try:
        tmp = _forced_path() + ".tmp"
        with open(tmp, "w", encoding="ascii") as f:
            f.write(asof_iso)
        os.replace(tmp, _forced_path())
    except Exception:  # noqa: BLE001
        pass


def force_token(raw: str, want: date) -> str:
    """What the forced marker records for `FFSEED_FORCE_ASOF=raw`: the session's date, or the whole value when it
    carries a `#suffix` (a second force of the same session)."""
    raw = (raw or "").strip()
    return raw if "#" in raw else want.isoformat()


def forced_rebuild_due(now: Optional[datetime] = None) -> Optional[date]:
    """The session `FFSEED_FORCE_ASOF` asks to rebuild, when that is due: it must BE the newest closed
    session (an older build published after a newer one would roll every device back), must not have
    been force-built already, and runs only in that session's QUIET GAP (`ffseed_intraday.cannot_run`):
    outside it the intraday pass cannot run, so a force would publish every gated timeframe refused and be
    spent. Before the gap it waits; after it (a later session has begun) it is refused. Neither is spent
    (`.last_ffseed_forced` is not written). Anything else is ignored. Each case is logged."""
    raw = os.environ.get("FFSEED_FORCE_ASOF", "").strip()
    if not raw:
        return None
    try:
        # `YYYY-MM-DD#again`: the same session forced ONCE MORE (2026-12-05). The marker records the whole value, so a
        # new suffix is a force not yet spent; without it a second force of a session needed the marker file removed
        # on the volume by hand.
        want = date.fromisoformat(raw.split("#", 1)[0].strip())
    except ValueError:
        log.warning("[ffseed] FFSEED_FORCE_ASOF=%r is not YYYY-MM-DD: ignored", raw)
        return None
    now = now or datetime.now(ET)
    target = last_closed_session(now, after_min=BUILD_AFTER_MIN)
    if want != target:
        log.warning("[ffseed] FFSEED_FORCE_ASOF=%s is not the newest closed session (%s): ignored", raw, target)
        return None
    if _read_forced() == force_token(raw, want):
        global _force_spent_said
        if _force_spent_said != raw:                 # once per process: the variable may stay set
            _force_spent_said = raw
            log.warning("[ffseed] FFSEED_FORCE_ASOF=%s was already force-built (recorded in %s): ignored. "
                        "Timeframes refused in that build are retried on their own (gated retry); to force "
                        "the whole build again remove that file", raw, _forced_path())
        return None
    from api.services import ffseed_intraday as intraday
    why = intraday.cannot_run(want, now.timestamp())
    if why is not None:
        global _force_gap_said
        if _force_gap_said != f"{raw}|{why}":         # once per process and reason
            _force_gap_said = f"{raw}|{why}"
            gap = (_et(intraday.settled_at(want)).strftime("%a %m-%d %H:%M"),
                   _et(intraday.gap_end(want)).strftime("%a %m-%d %H:%M"))
            if now.timestamp() < intraday.settled_at(want):
                log.warning("[ffseed] FFSEED_FORCE_ASOF=%s waits (%s): a forced rebuild runs only in its session's "
                            "quiet gap, %s to %s ET; it runs on the first tick after it opens, not spent",
                            raw, why, *gap)
            else:
                log.warning("[ffseed] FFSEED_FORCE_ASOF=%s REFUSED, not spent, nothing built: %s. A forced rebuild "
                            "runs only in its session's quiet gap (%s to %s ET, now closed); that session's own "
                            "build supersedes it. Unset FFSEED_FORCE_ASOF", raw, why, *gap)
        return None
    return want


_force_spent_said = ""
_force_gap_said = ""


# --------------------------------------------------------------------------------------------
# the gated retry: a refused 5m / 15m / 30m / 60m is not final for the night
# --------------------------------------------------------------------------------------------
#
# A build publishes D and 1m even when gated timeframes were refused (the intraday pass could not run:
# the session was not settled, a later session had begun, the provider failed, the worker restarted).
# The session's marker is then written, and before 2026-11-22 that made the refusal final: nothing
# built that session again, and a FORCED rebuild that refused could not be forced a second time.
#
# Now a publish with `refused` leaves <DATA_DIR>/.ffseed_gated_retry = {asof, tries, tfs}. On a later
# tick (every FFSEED_LOOP_SECONDS), while that session is STILL the newest closed one, the intraday
# pass may run (`ffseed_intraday.cannot_run`: the session's quiet gap) and fewer than
# FFSEED_GATED_RETRIES (default 2) retries were spent: the pass runs again (it asks only for what is
# not proven), and ONLY IF it proved something new for a REFUSED timeframe (its own series, or the 15m
# a refused 30m / 60m derives from) and ended before the gap closed, the whole session is built and
# published again (a new build id; deltas from the build devices held before that session, see
# `build_and_publish`). Otherwise it does not republish. Every step is logged. The retry never runs
# during a later trading day's session: once that day's 04:00 ET has passed the refused timeframes of
# the older session stay refused, and that day's own build (after its close) supersedes them.
#
# The bound: a retry is counted BEFORE its work, in the file and in this process (`_retry_runs`): the
# process count holds when the file cannot be written, and a count in the file that is not a whole
# number we wrote counts as spent, never as zero. A forced rebuild resets both (fresh retries for it).

_RETRY_FILE = ".ffseed_gated_retry"
#: Retries started by THIS process, per as-of session (ISO): the bound when the state file cannot be written.
_retry_runs: Dict[str, int] = {}
#: The pass's clock for "did it end inside the quiet gap" (a test replaces it).
_mono = time.monotonic


def gated_retries() -> int:
    return max(0, _int_env("FFSEED_GATED_RETRIES", 2))


def _retry_path() -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), _RETRY_FILE)


def _tries_of(v) -> Optional[int]:
    """A retry count as this module writes it (a whole number >= 0), else None: unknown, which counts as spent."""
    return v if isinstance(v, int) and not isinstance(v, bool) and v >= 0 else None


def _read_retry() -> dict:
    """{"asof": iso, "tries": n, "tfs": [...]} or {} (none pending, or unreadable). `tries` is None when the
    file names a session but no count this module could have written: that is SPENT, never zero."""
    try:
        with open(_retry_path(), encoding="ascii") as f:
            st = json.load(f)
        date.fromisoformat(st["asof"])
        return {"asof": st["asof"], "tries": _tries_of(st.get("tries")), "tfs": list(st.get("tfs") or [])}
    except Exception:  # noqa: BLE001
        return {}


def _write_retry(st: Optional[dict]) -> bool:
    """Write (or, with nothing, remove) the retry state; False when that failed (logged)."""
    try:
        if not st:
            if os.path.exists(_retry_path()):
                os.remove(_retry_path())
            return True
        tmp = _retry_path() + ".tmp"
        with open(tmp, "w", encoding="ascii") as f:
            json.dump(st, f, sort_keys=True)
        os.replace(tmp, _retry_path())
        return True
    except Exception:  # noqa: BLE001
        log.warning("[ffseed] could not record the gated retry state in %s", _retry_path())
        return False


def _spent(st: dict) -> Optional[int]:
    """Retries spent on the session `st` names: the file's count or this process's, whichever is higher.
    None = unknown (spent)."""
    if not st or st.get("tries") is None:
        return None
    return max(int(st["tries"]), _retry_runs.get(st["asof"], 0))


def _retries_left(st: dict) -> int:
    n = _spent(st)
    return 0 if n is None else max(0, gated_retries() - n)


def note_refused(asof: date, m: dict, *, reset: bool = False) -> None:
    """Record (or clear) the pending gated retry after a publish for `asof`. The tries already spent on
    that session are kept (a rebuild never resets its own bound), except after a FORCED rebuild
    (`reset`): an operator's force gets fresh retries."""
    refused = sorted((m.get("refused") or {}))
    cur = _read_retry()
    if not refused:
        if cur:
            _write_retry(None)
        return
    iso = asof.isoformat()
    if reset:
        _retry_runs.pop(iso, None)
        tries: Optional[int] = 0
    elif cur.get("asof") == iso:
        tries = _spent(cur)
    else:
        tries = _retry_runs.get(iso, 0)
    _write_retry({"asof": iso, "tries": tries, "tfs": refused})
    left = 0 if tries is None else max(0, gated_retries() - tries)
    log.warning("[ffseed] as-of %s: %s refused; %d retr%s left, tried on a later tick while %s is the newest "
                "closed session and the next session has not opened", asof, ",".join(refused), left,
                "y" if left == 1 else "ies", asof)


def gated_retry_due(now: Optional[datetime] = None) -> Optional[date]:
    """The session whose refused gated timeframes should be retried now, or None (see the block above)."""
    from api.services import ffseed_intraday as intraday
    st = _read_retry()
    if not st or _retries_left(st) <= 0 or not intraday.enabled():
        return None
    now = now or datetime.now(ET)
    asof = date.fromisoformat(st["asof"])
    # the quiet gap is the whole condition: once a later session has begun (and so before any later
    # session can be the newest closed one) the pass may not run, and that session's build owns it
    if intraday.cannot_run(asof, now.timestamp()) is not None:
        return None
    # (2026-12-25) a hold of this session's rebuild is building its W / M: a retry would replace it and begin them again
    # from zero. It waits; the held build's publish records ITS refusals (`_publish_held` -> `note_refused`)
    if held_live(asof, now.timestamp()):
        return None
    return asof


def _proved_for_refused(stats: dict, refused: Iterable[str]) -> int:
    """Series the pass proved that can change a REFUSED timeframe's pack: the refused timeframes' own, and
    the 15m's when a refused timeframe derives from it (none named: every timeframe counts)."""
    from api.services import ffseed_intraday as intraday
    _provider, derived, base = intraday.tf_roles()
    want = set(refused or ()) or set(GATED_TFS)
    if want & set(derived):
        want.add(base)
    tfs = stats.get("tfs") or {}
    return sum(int((tfs.get(tf) or {}).get("done", 0)) for tf in sorted(want))


def retry_gated(asof: date, now: Optional[datetime] = None) -> Optional[dict]:
    """One bounded retry of `asof`'s refused gated timeframes: the intraday pass again, and a whole
    rebuild only when it proved something new for a refused timeframe and ended inside the session's
    quiet gap. Returns the published manifest, or None."""
    from api.services import ffseed_intraday as intraday
    iso = asof.isoformat()
    st = _read_retry()
    spent = _spent(st) if st.get("asof") == iso else _retry_runs.get(iso, 0)
    limit = gated_retries()
    if spent is None or spent >= limit:
        log.warning("[ffseed] gated retry for %s: none left (%s of %d spent)", asof, spent, limit)
        return None
    n, refused = spent + 1, list(st.get("tfs") or [])
    # counted BEFORE the work, in this process and in the file: a crash or a refusal inside it, or a state
    # file that cannot be written, can never make the retry unbounded
    _retry_runs[iso] = n
    if not _write_retry({"asof": iso, "tries": n, "tfs": refused}):
        log.warning("[ffseed] gated retry %d of %d for %s could not be recorded on disk: this process counts it "
                    "(a restart would not)", n, limit, asof)
    log.warning("[ffseed] gated retry %d of %d for as-of %s (refused: %s): running the intraday pass again",
                n, limit, asof, ",".join(refused))
    started, t0 = (now or datetime.now(ET)).timestamp(), _mono()
    try:
        stats = intraday.run_pass(asof)
    except Exception:  # noqa: BLE001
        log.exception("[ffseed] gated retry %d of %d: the intraday pass failed", n, limit)
        return None
    if stats.get("skipped"):
        log.warning("[ffseed] gated retry %d of %d: the pass did not run (%s)", n, limit, stats["skipped"])
        return None
    ended = started + (_mono() - t0)
    if ended >= intraday.gap_end(asof):
        # the next session's fetches are writing the store (and voiding proofs): a build now could be thinner
        # than what devices hold
        log.warning("[ffseed] gated retry %d of %d for %s: the pass ended after the quiet gap closed (%s ET): not "
                    "rebuilding (the refusal stands: %s)", n, limit, asof,
                    _et(intraday.gap_end(asof)).strftime("%a %m-%d %H:%M"), ",".join(refused))
        return None
    new = _proved_for_refused(stats, refused)
    if not new:
        log.warning("[ffseed] gated retry %d of %d for %s proved nothing new for %s: not rebuilding (the refusal "
                    "stands)", n, limit, asof, ",".join(refused) or "the refused timeframes")
        return None
    from api.services import ffseed_parallel
    with ffseed_parallel.nightly_packs():
        m = build_and_publish(asof=asof)
    note_refused(asof, m)              # (a HELD rebuild: `m` is the build devices keep; the held one records its own)
    log.warning("[ffseed] gated retry %d of %d for %s proved %d more series: published %s with %s%s", n, limit,
                asof, new, m["build"], ",".join(m["tfs"]),
                f"; STILL refused: {sorted(m['refused'])}" if m.get("refused") else "; nothing refused")
    return m


# (2026-12-09) A NIGHTLY BUILD IS RUNNING: the history pre-warm (api/services/history_prewarm.py) waits while this is
# set. Both run in the worker process: the pre-warm's sweep serves ~3,600 x 3 full-depth D / W / M answers through the
# same Python serve formatter the build reads with (12-09: ~9,800 of them during the 02:11-05:53Z build, the slowest of
# four nights). The edge's history is only warmed later, never lost.
_building = threading.Event()


def building() -> bool:
    """Is a nightly seed build (its passes, packs or publish) running in this process?"""
    return _building.is_set()


def nightly(asof: date, *, forced: bool = False, now: Optional[datetime] = None) -> dict:
    from api.services import bars_fetch
    _building.set()
    _forced_build.on = bool(forced)    # (FORCED_FROM_PUBLISHED_S) read by `build_and_publish`, on this thread alone
    try:
        # (2026-12-18) ONE derive mode for the whole build (`bars_fetch.derive_mode_pinned`): a peer stamp going stale
        # mid-build never splits it between two `tf_roles`
        with bars_fetch.derive_mode_pinned():
            return _nightly(asof, forced=forced, **({"now": now} if now is not None else {}))
    finally:
        _forced_build.on = False
        _building.clear()


#: (2026-12-29) THE NIGHT PASSES A BUILD LOOKS AT ONCE (`_nightly`: each module's `before_build`): (its switch as the line
#: names it, the module, its mode, is it still owed for the night?). A name the code does not have is passed over.
_NIGHT_PASSES = (
    ("BARS_REGRAIN", "bars_regrain", lambda m: m.mode(), lambda m, n: m._owed(n)),
    ("BARS_D_BASIS_SERVED", "bars_d_basis_served", lambda m: m.mode(), None),
    ("BARS_D_BASIS_REPAIR", "bars_d_basis_repair", lambda m: m.mode(), lambda m, n: m._owed(n)),
    ("BARS_WM_BASIS_REPAIR", "wm_basis_repair", lambda m: m.mode("basis"), lambda m, n: m._owed("basis", n)),
    ("BARS_REGRAIN_HELD", "wm_basis_repair", lambda m: m.mode("held"), lambda m, n: m._owed("held", n)),
    ("BARS_PRECISION_HEAL_INTRADAY", "intraday_precision_heal", lambda m: m.mode(), lambda m, n: m._owed(n)),
    ("BARS_JUNK_REMOVE_WORKER", "bars_junk_remove", lambda m: m.mode("worker"), lambda m, n: m._owed(n, "worker")
     and m._load_state("worker").get("last_night") != n),     # (owed again after a slice: that night it did run)
    # (a label, not the bare name: code that names this switch exactly is a reader of it, and only two may be, test_bars_derive_peer)
    ("BARS_DERIVE_FROM_BASE backfill", "bars_derive_backfill", lambda m: m.mode(), lambda m, n: m._owed(n)),
)


def _passes_not_run(asof: date, now: Optional[datetime] = None) -> List[str]:
    """(2026-12-29) `SWITCH=mode` of every ARMED night pass (dry or on) that is still owed after the one look `_nightly` gave
    it, and one line naming them, the hour and the hours they may run in. WHY: they run only while `bars_vendor_check.
    _must_stop` is false, which on a trading day begins BARS_LIVE_SETTLE_AFTER_MIN (30) minutes after the 20:00 ET close,
    and the build looks from 20:15 ET (BUILD_AFTER_MIN): from 12-22 to 12-29 every one of them was turned away on each
    normal night and nothing said so. Reads only; never raises."""
    import importlib
    night, out = int(asof.strftime("%Y%m%d")), []
    try:
        from api.services import bars_fetch, bars_live_store, bars_vendor_check
        et = (now or datetime.now(ET)).astimezone(ET)
        shut = bool(bars_vendor_check._must_stop(et))
        for switch, name, mode, owed in _NIGHT_PASSES:
            try:
                m = importlib.import_module(f"api.services.{name}")
                how = mode(m)
                if how != "off" and (owed(m, night) if owed is not None else shut):
                    out.append(f"{switch}={how}")
            except Exception:  # noqa: BLE001 - a pass that cannot be asked is not named
                continue
        if out:
            opens = 20 * 60
            if bars_fetch._is_trading_day_ymd(et):
                opens = max(opens, bars_fetch._ext_close_minutes(int(et.strftime("%Y%m%d")))
                            + bars_live_store.SETTLE_AFTER_CLOSE_MIN)
            log.warning("[ffseed] as-of %s: %d armed night pass(es) did NOT run before this build, looked at once at %s ET "
                        "(%s): %s", asof, len(out), et.strftime("%H:%M"),
                        f"outside their hours, {opens // 60:02d}:{opens % 60:02d} to 04:00 ET, or beside a split run or the "
                        "night fill" if shut else "inside their hours: refused or failed, see their own lines", ", ".join(out))
    except Exception:  # noqa: BLE001 - a line, never a reason for a build not to run
        log.exception("[ffseed] the night passes that did not run could not be listed")
    return out


def _nightly(asof: date, *, forced: bool = False, now: Optional[datetime] = None) -> dict:
    """One session's build: the long-tail 1m pass, the intraday completion pass (5m / 15m fetched,
    30m / 60m derived: `ffseed_intraday`), the build and publish, the marker, then the 1m retention.
    Neither pass nor the retention can stop a publish: what the intraday pass did not prove complete is
    left out of its timeframe by the build, and a timeframe left too thin is refused alone. A refused
    gated timeframe is then retried on later ticks (`note_refused`, `gated_retry_due`); a `forced`
    rebuild's refusals get fresh retries."""
    resumed = resume_pending(asof)     # (a restart between the packs and the manifest: published, never built again)
    if resumed is not None:
        return _night_done(asof, resumed, forced)
    from api.services import split_auto
    split_auto.finish_first()          # the evening's packs are built from rows on today's scale
    looked = datetime.now(ET)          # (the hour the passes below find: `_passes_not_run` judges by it, not by its own)
    from api.services import bars_regrain
    bars_regrain.before_build(asof)    # (BARS_REGRAIN, off) and at the store's grain: the packs carry what it re-grains
    from api.services import bars_d_basis_served
    bars_d_basis_served.before_build(asof)    # (BARS_D_BASIS_SERVED, dry) the reviewed old-scale dailies: bars-api's rows
    from api.services import bars_d_basis_repair
    bars_d_basis_repair.before_build(asof)    # (BARS_D_BASIS_REPAIR, dry) the reviewed dailies on the vendor's basis
    from api.services import wm_basis_repair
    wm_basis_repair.before_build(asof)    # (BARS_WM_BASIS_REPAIR / BARS_REGRAIN_HELD, dry) old W / M on the vendor's basis
    from api.services import bars_daily_settle
    bars_daily_settle.before_build(asof)    # (BARS_DAILY_SETTLE, dry) the sessions before today at the vendor's daily bar
    from api.services import intraday_precision_heal
    intraday_precision_heal.before_build(asof)    # (BARS_PRECISION_HEAL_INTRADAY, off) the 2-decimal rows at the vendor's 4
    from api.services import bars_junk_remove
    bars_junk_remove.before_build(asof)    # (BARS_JUNK_REMOVE_WORKER, off) the fallback vendor's bars Massive never printed
    from api.services import bars_derive_backfill
    bars_derive_backfill.before_build(asof)    # (BARS_DERIVE_FROM_BASE, off) each derived bar its stored base's
    _passes_not_run(asof, now=looked)  # an armed pass the clock turned away is said, by name and hour
    # (2026-12-23, FFSEED_D_FIRST, off by default) THE SESSION'S DAILY FIRST: once bars-api's own daily of the session is
    # final, the D pack is built and published BEFORE the hours of intraday passes below, so every device's daily copy is
    # fresh from ~20:30 ET instead of from this build's publish. Never raises; on any doubt it publishes nothing.
    if not forced:
        from api.services import ffseed_dfirst
        ffseed_dfirst.run(asof)
    from api.services import ffseed_intraday as intraday
    from api.services import ffseed_onemin as onemin
    if onemin.backfill_enabled():
        try:
            # the build's own pass: never past FFSEED_1M_BUILD_BY_MIN on the as-of evening (ffseed_onemin.run_pass)
            onemin.run_pass(asof, now=now, build=True)
        except Exception:  # noqa: BLE001
            log.exception("[ffseed] 1m backfill failed (building with what the store has)")
    if intraday.enabled():
        try:
            st = intraday.run_pass(asof) or {}
            if st.get("skipped"):
                log.warning("[ffseed] as-of %s: the intraday pass did not run (%s). 5m/15m/30m/60m pack only "
                            "what an earlier pass proved; D and 1m are published as usual", asof, st["skipped"])
        except Exception:  # noqa: BLE001
            log.exception("[ffseed] intraday completion pass failed (unproven symbols are left out)")
    else:
        log.warning("[ffseed] FFSEED_INTRADAY_BACKFILL=0: nothing proves 5m/15m/30m/60m complete, "
                    "those timeframes will be refused")
    from api.services import ffseed_daily_start
    ffseed_daily_start.before_build(asof)    # (FFSEED_DAILY_START, off) the days before a daily's start that members are served
    from api.services import ffseed_daily_catchup
    ffseed_daily_catchup.before_build(asof)    # (FFSEED_DAILY_CATCHUP) dailies the D pack would call stale: asked once
    from api.services import ffseed_daily_quiet
    ffseed_daily_quiet.before_build(asof)    # (FFSEED_DAILY_QUIET, dry) the vendor's daily proves the D pack's quiet names
    # ⛔ LAST, RIGHT BEFORE THE PACKS ARE READ (2026-12-22): the as-of session's daily rows at the vendor's own daily bar,
    # so the D pack's newest row (and the week / month a device builds from it) is the row the server serves. Every pass
    # above takes minutes; a read made before them would be that much older than bars-api's.
    from api.services import ffseed_daily_final
    ffseed_daily_final.before_build(asof)    # (FFSEED_DAILY_FINAL) one vendor read, proven or nothing written
    from api.services import ffseed_parallel, ffseed_dfirst
    ffseed_dfirst.after_its_minute()    # (never the evening D's build id: its keys are immutable at the edge)
    with ffseed_parallel.nightly_packs():
        m = build_and_publish(asof=asof)
    return _night_done(asof, m, forced)


def _night_done(asof: date, m: dict, forced: bool) -> dict:
    """A night's last steps once its manifest `m` is out: the marker, the lines, the refusals' retries, the 1m retention."""
    from api.services import ffseed_onemin as onemin
    _write_marker(max(_read_marker(), int(asof.strftime("%Y%m%d"))))
    if m.get("held_build"):
        log.warning("[ffseed] as-of %s: build %s is HELD until its W / M are built (devices keep %s)", asof,
                    m["held_build"], m["build"])
    log.info("[ffseed] published %s as-of %s: %s", m["build"], m["asof"],
             {tf: (e.get("symbols"), e.get("bytes")) for tf, e in m["tfs"].items()})
    if m.get("refused"):
        log.warning("[ffseed] %s as-of %s REFUSED timeframes (not published): %s", m["build"], m["asof"],
                    {tf: r["reason"] for tf, r in m["refused"].items()})
    # (2026-12-25) a HELD build (`m["held_build"]`): `m` is the build devices keep, so this records ITS refusals; the held
    # build's publish records its own (`_publish_held`), and a retry waits for the hold meanwhile (`held_live`)
    note_refused(asof, m, reset=forced)
    try:
        onemin.retention(asof)
    except Exception:  # noqa: BLE001
        log.exception("[ffseed] 1m retention failed (non-fatal)")
    return m


def withdraw_npd_if_off() -> Optional[dict]:
    """(2026-12-08) THE SWITCH WITHDRAWS WHAT DEVICES HOLD. With `FFSEED_ABSENT_NPD=0`, a published manifest that still
    names no_provider_data symbols (built before the switch) is republished at once (every tick, the packs untouched)
    with that list EMPTY and no all-session entry for it: each device replaces the list it holds at its next manifest
    read (workerCore.MANIFEST_RECHECK_MIN_MS, 25 min) and drops the claims. Returns the manifest republished, or None
    (switch on, nothing to withdraw, or no manifest)."""
    if absent_npd_enabled():
        return None
    from api.services.bars_fetch import NO_PROVIDER_DATA_REASON as R
    m = _read_published_manifest()
    a = (m or {}).get("absent")
    if not isinstance(a, dict):
        return None
    held = (a.get("reasons") or {}).get(R) if isinstance(a.get("reasons"), dict) else None
    long = (a.get("allSession") or {}).get(R) if isinstance(a.get("allSession"), dict) else None
    if not held and not long:
        return None
    a.setdefault("reasons", {})[R] = []
    if isinstance(a.get("allSession"), dict):
        a["allSession"].pop(R, None)
        if not a["allSession"]:
            a.pop("allSession")
    log.warning("[ffseed] FFSEED_ABSENT_NPD=0: withdrawing %d no_provider_data claim(s) from build %s",
                len(held or []), m.get("build"))
    from api.services import data_sync
    body = json.dumps(m, sort_keys=True, separators=(",", ":")).encode("ascii")   # as _publish_manifest, no prune
    if not data_sync.put_bytes(f"{PREFIX}/latest.json", body, "application/json"):
        raise SeedBuildError("manifest upload failed (withdrawal)")
    return m


def tick(now: Optional[datetime] = None) -> Optional[dict]:
    """One pass of the builder loop: a forced rebuild when one is due, else the nightly build when due,
    else a bounded retry of the newest session's refused gated timeframes. Returns the published
    manifest, or None when nothing was built."""
    global _go_on
    from api.services import data_sync
    now = now or datetime.now(ET)
    if not data_sync.credentials_ok():
        return None
    try:
        withdraw_npd_if_off()
    except Exception:  # noqa: BLE001
        log.exception("[ffseed] the no_provider_data withdrawal failed (retried next tick)")
    forced = forced_rebuild_due(now)
    if forced is not None:
        m = nightly(forced, forced=True, now=now)
        _write_forced(force_token(os.environ.get("FFSEED_FORCE_ASOF", ""), forced))
        if m.get("refused"):
            from api.services import ffseed_intraday as intraday
            left = _retries_left(_read_retry())
            if not intraday.enabled():
                then = "they will NOT be retried (FFSEED_INTRADAY_BACKFILL=0: no pass can prove them)"
            elif not left:
                then = ("they will NOT be retried (FFSEED_GATED_RETRIES=0)" if not gated_retries() else
                        "they will NOT be retried (no gated retry left for that date)")
            else:
                then = (f"the gated retry tries them again, {left} gated retr{'y' if left == 1 else 'ies'} on later "
                        f"ticks while the quiet gap is open (until "
                        f"{_et(intraday.gap_end(forced)).strftime('%a %m-%d %H:%M')} ET), not the force")
            log.warning("[ffseed] the forced rebuild of %s REFUSED %s. FFSEED_FORCE_ASOF is spent for that "
                        "date (%s); %s", forced, sorted(m["refused"]), _forced_path(), then)
        return m
    if should_build(now):
        m = nightly(last_closed_session(now, after_min=BUILD_AFTER_MIN), now=now)
        _go_on = True                  # (`_wait_s`) the packs are out: the post-market 1m pass is next, without a wait
        return m
    retry = gated_retry_due(now)
    if retry is not None:
        return retry_gated(retry, now)
    # (2026-12-28, FFSEED_SERVED_PASS, unset by default) ONE DRY PASS of the served rows over the published session's
    # packs, on a closed day: a local build that uploads nothing (ffseed_served.run_pass). Only when no build is due.
    try:
        from api.services import ffseed_served
        dry = ffseed_served.pass_due(now)
        if dry is not None:
            ffseed_served.run_pass(dry)
            return None
    except Exception:  # noqa: BLE001 - a pass never costs the loop its turn
        log.exception("[ffseed] the served rows' dry pass failed")
    # Not build time yet: the session's long-tail 1m pass runs as soon as the session has closed (or on
    # the first tick after a boot past that point), so the build itself finds the store current.
    from api.services import ffseed_onemin as onemin
    due = onemin.pass_due(now)
    if due is not None:
        room = _night_room(due, now)   # (2026-12-29) the night's pass gives way to the pre-open re-read at its hour
        if room is not None and room < NIGHT_PASS_MIN_S:
            log.info("[ffseed] the night's 1m pass of %s gives way to the pre-open re-read or the open (its room: %d s)",
                     due, room)
            _go_on = True              # (`_wait_s`) next as soon as there is room for it again
            return None
        kw = {"deadline": room} if room is not None and room < onemin.deadline_s() else {}
        try:
            with _vendor_pass():
                st = onemin.run_pass(due, now=now, **kw)
            _go_on = bool(st and st.get("eth") and st.get("not_reached"))     # (`_wait_s`) cut: it goes on, no wait
        except Exception:  # noqa: BLE001
            log.exception("[ffseed] 1m pass failed (the build's own pass retries it)")
        return None
    # (2026-12-11) the post-market the 1m pass stored before it read past the regular close: once, after the night's work
    catchup = onemin.catchup_due(now)
    if catchup is not None:
        try:
            with _vendor_pass():
                onemin.eth_catchup(catchup)
        except Exception:  # noqa: BLE001
            log.exception("[ffseed] 1m post-market catch-up failed (the next tick resumes it)")
        return None
    # (2026-12-11) the extended packs' 5m / 15m (30m / 60m) post-market over the packs' own window: once, after the
    # session's extended packs are out (ffseed_intraday THE EXTENDED PACKS' POST-MARKET CATCH-UP)
    from api.services import ffseed_intraday as intraday
    eth_catchup = intraday.eth_catchup_due(now)
    if eth_catchup is not None:
        try:
            with _vendor_pass():
                intraday.eth_catchup(eth_catchup)
        except Exception:  # noqa: BLE001
            log.exception("[ffseed] extended packs' post-market catch-up failed (the next tick resumes it)")
        return None
    # (2026-12-24) the 1m depth top-up (ffseed_onemin_depth) is NOT a step of a turn: it runs in the loop's WAIT (`_rest`)
    return None


# ---- the W / M exceptions before the manifest: the switch, the room, the budget (2026-12-22) -----------------------------
WM_FIRST_ENV = "FFSEED_WM_FIRST"                 # default on; 0: every build is published first, W / M after (wm_step)
WM_BUDGET_ENV = "FFSEED_WM_FIRST_BUDGET_S"       # the longest a manifest waits for them (default: `wm_first_budget`)
#: what the step needs when it has never been measured here (1,869 s on build 20261222T0422Z)
WM_DEFAULT_S = 35 * 60
#: left before the next session's 04:00 ET open after the step and everything still owed
WM_MARGIN_S = 12 * 60
#: ⛔ (2026-12-25, coordinator's ruling) THE LONGEST MEMBERS KEEP AN OLD D AFTER A NEW D IS READY: the whole time, the
#: first-manifest wait (`wm_first_budget`) and a hold (`hold_until`, from the record's `d_ready_at`) together, and what
#: the caller still spends before its next manifest (`wm_reserve_s`: the pre-open's eth publish) included
D_STALE_MAX_S = 70 * 60
_WM_SECS_FILE = ".ffseed_wm_secs.json"


def wm_first_enabled() -> bool:
    return os.environ.get(WM_FIRST_ENV, "1").strip() != "0"


#: (2026-12-25) the measured steps kept (`runs`), and how many of the newest QUIET ones `wm_need_s` takes the median of
WM_RUNS_KEPT = 8
WM_RUNS_MEDIAN = 5


def _wm_contended(start: float, end: float) -> bool:
    """Did a W / M step from `start` to `end` (unix s) share the worker with the bars pre-warm? Inside its active data
    window (weekdays 04:00-20:00 ET, holidays included: `data_sync.in_active_data_window`) or during its boot pass.
    Never raises (a check that cannot be made: not contended, as before)."""
    try:
        from api.services import data_sync
        if any(data_sync.in_active_data_window(datetime.fromtimestamp(t, ET)) for t in (float(start), float(end))):
            return True
        from api.services import bars_prewarm
        return bars_prewarm._PREWARM_STATE.get("phase") == "boot"
    except Exception:  # noqa: BLE001
        return False


def _wm_runs(rec: dict) -> List[dict]:
    """The runs of the timing record: its `runs`, or (a record written before 2026-12-25) its one measure, judged by
    its own clock (`_wm_contended` of its start and end)."""
    runs = rec.get("runs")
    if isinstance(runs, list):
        return [r for r in runs if isinstance(r, dict) and isinstance(r.get("secs"), (int, float))]
    if isinstance(rec.get("secs"), (int, float)):
        at, secs = float(rec.get("at") or 0), float(rec["secs"])
        return [{"secs": secs, "build": rec.get("build"), "at": at, "contended": _wm_contended(at - secs, at)}]
    return []


def note_wm_secs(secs: float, build: Optional[str] = None, *, at: Optional[float] = None,
                 contended: Optional[bool] = None) -> None:
    """The W / M exceptions step took `secs` (ffseed_wm_exceptions._packs, either path): kept for `wm_need_s`, with
    whether it ran beside the bars pre-warm (`_wm_contended`). Never raises."""
    try:
        path = os.path.join(os.environ.get("DATA_DIR", "/data"), _WM_SECS_FILE)
        at = time.time() if at is None else float(at)
        secs = round(float(secs), 1)
        if contended is None:
            contended = _wm_contended(at - secs, at)
        try:
            with open(path, encoding="ascii") as f:
                runs = _wm_runs(json.load(f))
        except Exception:  # noqa: BLE001 - no record yet
            runs = []
        runs = (runs + [{"secs": secs, "build": build, "at": at, "contended": bool(contended)}])[-WM_RUNS_KEPT:]
        with open(path + ".tmp", "w", encoding="ascii") as f:
            json.dump({"secs": secs, "build": build, "at": at, "runs": runs}, f)
        os.replace(path + ".tmp", path)
    except Exception:  # noqa: BLE001
        pass


def wm_need_s() -> float:
    """What the W / M exceptions step needs now: the MEDIAN of the newest WM_RUNS_MEDIAN QUIET measured steps plus a
    quarter and two minutes (it has grown from ~9 minutes on 12-15 to 31 on 12-22: a constant would be wrong within a
    week), within 10 to 90 minutes; none measured on this worker: WM_DEFAULT_S.
    ⛔ (2026-12-25) A STEP THAT SHARED THE WORKER WITH THE BARS PRE-WARM IS NOT A MEASURE (`_wm_contended`). The holiday
    step beside 20261225T1302Z took 5,593 s while the pre-warm's boot pass and its refresh loop ran (the night's quiet
    step: 1,179 s). Taken as the need it set the first-manifest cap at 3 h (2 x the 90-minute bound), so the next
    night's build could have kept its D and intraday manifest back up to 3 h waiting for its W / M. And the median,
    not the last measure: one slow night moves nothing."""
    try:
        with open(os.path.join(os.environ.get("DATA_DIR", "/data"), _WM_SECS_FILE), encoding="ascii") as f:
            quiet = [float(r["secs"]) for r in _wm_runs(json.load(f)) if not r.get("contended")][-WM_RUNS_MEDIAN:]
    except Exception:  # noqa: BLE001
        quiet = []
    if not quiet:
        return float(WM_DEFAULT_S)
    q = sorted(quiet)
    secs = q[len(q) // 2] if len(q) % 2 else (q[len(q) // 2 - 1] + q[len(q) // 2]) / 2
    return min(90 * 60.0, max(10 * 60.0, secs * 1.25 + 120.0))


def wm_first_budget(asof: date, reserve_s: float = 0.0, now: Optional[float] = None) -> Tuple[float, str]:
    """(the seconds a build's manifest may wait for its W / M exceptions, "") or (0, why it does not wait). It waits only
    with FFSEED_WM_FIRST on and where `wm_need_s()` fits before the next session's open (`ffseed_intraday.gap_end`)
    beside `reserve_s` (what the caller still has to publish) and WM_MARGIN_S: the night's build has hours, a late
    gated retry, a forced rebuild or the pre-open build may have none. The budget is FFSEED_WM_FIRST_BUDGET_S (default
    twice the need, 45 minutes at least), never past that room, and never past D_STALE_MAX_S (whatever the variable says:
    the wait is time members keep the old D, and a hold after it counts from the same instant)."""
    if not wm_first_enabled():
        return 0.0, f"{WM_FIRST_ENV}=0"
    from api.services import ffseed_intraday
    need = wm_need_s()
    room = float(ffseed_intraday.gap_end(asof)) - (time.time() if now is None else float(now)) - float(reserve_s) - WM_MARGIN_S
    if room < need:
        return 0.0, f"no room before the next session: {room:.0f} s left, {need:.0f} s needed"
    try:
        cap = float(os.environ.get(WM_BUDGET_ENV, "") or 0) or max(2 * need, 45 * 60.0)
    except ValueError:
        cap = max(2 * need, 45 * 60.0)
    if os.environ.get(WM_BUDGET_ENV, "").strip() and cap > D_STALE_MAX_S:
        log.warning("[ffseed] %s=%s is above D_STALE_MAX_S (%.0f s, the longest members keep an old D): the first "
                    "manifest waits %.0f s at most", WM_BUDGET_ENV, os.environ.get(WM_BUDGET_ENV), D_STALE_MAX_S,
                    min(room, D_STALE_MAX_S))
    return min(cap, room, D_STALE_MAX_S), ""


# ---- a build whose packs are up and whose manifest is not: published at the restart, never built again -------------------
_PENDING_FILE = ".ffseed_pending.json"
PENDING_MAX_S = 6 * 3600


def _pending_path() -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), _PENDING_FILE)


def _write_pending(asof: date, built: dict) -> None:
    """Never raises (without the record a restart builds again, as before)."""
    try:
        st = {"asof": asof.isoformat(), "at": time.time(), "manifest": built["manifest"],
              "basis": {sym: sorted(tfs) for sym, tfs in (built.get("basis") or {}).items()}}
        with open(_pending_path() + ".tmp", "w", encoding="ascii") as f:
            json.dump(st, f, sort_keys=True, separators=(",", ":"))
        os.replace(_pending_path() + ".tmp", _pending_path())
    except Exception:  # noqa: BLE001
        log.warning("[ffseed] could not record the built manifest of as-of %s (a restart before its publish builds again)",
                    asof)


def _clear_pending() -> None:
    try:
        os.remove(_pending_path())
    except OSError:
        pass


def resume_pending(asof: date) -> Optional[dict]:
    """(2026-12-22) THE BUILD A RESTART INTERRUPTED BETWEEN ITS LAST PACK AND ITS MANIFEST (the W / M exceptions now sit
    there, half an hour): its manifest, published now, or None. Every pack it names was uploaded before the record was
    written (`build_and_publish`), so nothing is read, built or uploaded again; its W / M follow by `wm_step`. Only for
    `asof`, a record younger than PENDING_MAX_S, and while what devices hold is an EARLIER session (a rebuild of a
    published session is never resumed). A record whose build IS the published one (the restart came after the
    manifest, before the marker) is that manifest: the night's last steps run, nothing is built again."""
    try:
        with open(_pending_path(), encoding="ascii") as f:
            st = json.load(f)
        m = _manifest_or_none(st.get("manifest"))
        iso = asof.isoformat()
        if (m is None or st.get("asof") != iso or m.get("asof") != iso
                or not 0 <= time.time() - float(st.get("at") or 0) <= PENDING_MAX_S):
            return None
    except Exception:  # noqa: BLE001 - no record
        return None
    published = _read_published_manifest()
    if published is not None and published.get("build") == m["build"]:
        _clear_pending()
        log.warning("[ffseed] build %s as-of %s was published before the restart: nothing is built again", m["build"], iso)
        return published
    if published is not None and str(published.get("asof") or "") >= iso:
        _clear_pending()
        return None
    log.warning("[ffseed] RESUMING build %s as-of %s: its packs were built and uploaded before a restart; its manifest "
                "is published now (W / M path: AFTER the manifest, by wm_step)", m["build"], iso)
    m = _publish_manifest(m, [published["build"]] if published else [])
    _clear_pending()
    # (the steps `build_and_publish` takes after its manifest: the no-rows proofs' provider asks, the local pack cache,
    # the `basis` record)
    _prove_no_rows_after_publish()
    _prune_cache(m["build"])
    from api.services import ffseed_basis_reread
    ffseed_basis_reread.note_build(m["build"], asof, st.get("basis") or None)
    return m


# ---- (2026-12-25) a rebuild whose W / M are not ready is HELD: never published without them --------------------------------
# WHY (2026-12-25, a market holiday). The pre-open re-read (ffseed_preopen) rebuilt the published session as build
# 20261225T1302Z. Its W / M step ran out of its first-manifest budget (3,187 s; 3,119 tickers of the version 1 pass), so
# the manifest went out naming the new D and NO W / M; `after_publish` began them again from zero and a worker redeploy
# killed it. From ~14:45Z every device that read the manifest drew every weekly / monthly chart from the server.
# What devices held before, build 20261225T0346Z, was the SAME session with its D and W / M together.
# NAMING THAT BUILD'S W / M BESIDE THE NEW D IS NO ANSWER: a device composes W / M only beside a D copy of the pack's own
# build (app resample.js composeExceptions, `wm-other-build`), and rightly: the exceptions were proven against THAT build's
# D bytes, and a rebuild's D differs exactly where a late print moved a daily bar, which is where the device's own
# resample would then draw a week or month the server does not serve. So the new manifest WAITS: a rebuild of the
# published session whose W / M are not ready (past the budget, no room, bars-api's rows missing, a failure) is not
# published; its manifest is recorded (`_HELD_FILE`) and `wm_step`, on this turn (the pre-open re-read's `wm_now`) or the
# next, builds its W / M (resumed from the outcomes journal, ffseed_wm_exceptions `_Journal`) and publishes it with them.
# Devices meanwhile keep the build they hold: the same session, D and W / M of one build, only without the late prints
# the rebuild carries.
# ⛔ THE HOLD NEVER REACHES THE NEXT SESSION (owner's ruling, 2026-12-25: zero stale charts beats speed). A held build's D
# carries the late prints and corrections devices lack; W / M answered by the server are slower, never wrong. So at
# `hold_until` the held manifest is PUBLISHED AS IT IS, D without W / M (master's path: `wm_step`'s own step then adds
# them, in the same turn when it is outside the regular session, else after it), and the line says so. The W / M build
# of a held step stops at that instant too (its deadline). `hold_until` is the soonest of:
#   * `release_at`: the next session's extended open (`ffseed_intraday.gap_end`), never later than 09:25 ET that day;
#   * the hold's start + max(2 x `wm_need_s`, HOLD_MIN_S) (round 2 of the review): a holiday or a weekend never keeps
#     the old D for hours;
#   * ⛔ `d_ready_at` + D_STALE_MAX_S (70 min; round 3, the coordinator's ruling): members never keep an old D more than
#     70 minutes after the new D is ready, the first-manifest wait included (that wait is capped by the same constant);
#   * where a gated retry of the session is pending, `gap_end` - HOLD_RETRY_ROOM_S: the retry keeps its window.
# A hold whose session is no longer the newest closed one is released too (its D is still the fresher one). It is
# DROPPED (devices keep what they hold) only when another build is already out. A NEW session's build is never held
# (what devices hold is the session before): it goes out as before and wm_step adds its W / M.
# THE SWITCH: FFSEED_WM_HOLD=0. No rebuild is held, a hold in place is RELEASED (published as it is) at the next turn,
# and the prune no longer protects it: master's behaviour, whole.
_HELD_FILE = ".ffseed_held.json"
#: the least a hold may last (its W / M at a normal night's pace take ~20-30 min)
HOLD_MIN_S = 45 * 60
#: before `gap_end`, the room a pending gated retry keeps: two loop turns (the retry starts at a turn and must END in the
#: quiet gap to rebuild, `retry_gated`)
HOLD_RETRY_ROOM_S = 2 * _SLEEP_SECONDS
WM_HOLD_ENV = "FFSEED_WM_HOLD"
#: the latest ET minute of the next session's day a hold may last to (09:25: five minutes before the regular open)
HOLD_RELEASE_MIN = 9 * 60 + 25


def wm_hold_enabled() -> bool:
    return os.environ.get(WM_HOLD_ENV, "1").strip() != "0"


def hold_due(rebuild: bool, published: Optional[dict]) -> bool:
    """Is a build whose W / M are not ready HELD rather than published (see above)? Only a rebuild of the published
    session, and only where the manifest devices hold names its W / M."""
    return bool(rebuild and wm_hold_enabled() and wm_first_enabled() and published is not None and _wm_out(published))


def release_at(asof: date) -> float:
    """The instant a hold of `asof`'s rebuild ends (see above, THE HOLD NEVER REACHES THE NEXT SESSION): the next
    session's extended open, and never later than HOLD_RELEASE_MIN ET of that session's day."""
    from api.services import ffseed_intraday
    nxt = next_session(asof)
    cap = datetime(nxt.year, nxt.month, nxt.day, HOLD_RELEASE_MIN // 60, HOLD_RELEASE_MIN % 60, tzinfo=ET).timestamp()
    return min(float(ffseed_intraday.gap_end(asof)), cap)


def hold_until(st: dict) -> float:
    """The instant the hold `st` ends whatever its W / M (see above, THE HOLD NEVER REACHES THE NEXT SESSION)."""
    asof = date.fromisoformat(str(st["asof"]))
    at = float(st.get("at") or 0)
    d_ready = float(st.get("d_ready_at") or at)
    until = min(release_at(asof), at + max(2 * wm_need_s(), HOLD_MIN_S), d_ready + D_STALE_MAX_S)
    retry = _read_retry()
    if retry.get("asof") == st["asof"] and _retries_left(retry) > 0:
        from api.services import ffseed_intraday
        until = min(until, float(ffseed_intraday.gap_end(asof)) - HOLD_RETRY_ROOM_S)
    return until


def _held_path() -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), _HELD_FILE)


def _write_held(asof: date, built: dict, published: dict, keep: Iterable[str], d_ready: Optional[float] = None) -> None:
    """Never raises (without the record the held build is simply never published: devices keep what they hold).
    `d_ready`: when its D was ready (before the first-manifest wait; default now)."""
    try:
        now = time.time()
        st = {"asof": asof.isoformat(), "at": now, "d_ready_at": now if d_ready is None else float(d_ready),
              "manifest": built["manifest"], "base": published["build"],
              "keep": list(keep), "basis": {sym: sorted(tfs) for sym, tfs in (built.get("basis") or {}).items()}}
        with open(_held_path() + ".tmp", "w", encoding="ascii") as f:
            json.dump(st, f, sort_keys=True, separators=(",", ":"))
        os.replace(_held_path() + ".tmp", _held_path())
    except Exception:  # noqa: BLE001
        log.exception("[ffseed] could not record the held build %s (devices keep %s)", built["manifest"].get("build"),
                      published.get("build"))


def read_held() -> Optional[dict]:
    try:
        with open(_held_path(), encoding="ascii") as f:
            st = json.load(f)
        return st if isinstance(st, dict) and isinstance(st.get("manifest"), dict) else None
    except Exception:  # noqa: BLE001 - no record
        return None


def held_build() -> Optional[str]:
    """The build a hold keeps back (protected from the prune), or None; none at all with the switch off."""
    st = read_held() if wm_hold_enabled() else None
    return (str(st["manifest"].get("build") or "") or None) if st else None


def held_live(asof: date, now_ts: Optional[float] = None) -> bool:
    """Is a hold of `asof`'s rebuild in place (its W / M being built)? A gated retry waits for it rather than replace it."""
    st = read_held()
    now_ts = time.time() if now_ts is None else now_ts
    return bool(st and wm_hold_enabled() and st.get("asof") == asof.isoformat() and now_ts < hold_until(st))


def _clear_held() -> None:
    try:
        os.remove(_held_path())
    except OSError:
        pass


def _held_stale(st: dict) -> str:
    """Why the hold `st` is DROPPED (devices keep what they hold), or "": only another build already out."""
    pub = _read_published_manifest()
    if pub is None or pub.get("build") != st.get("base"):
        return f"another build is out ({(pub or {}).get('build')})"
    return ""


def _held_ends(st: dict, now: datetime) -> str:
    """Why the hold `st` ends NOW, its W / M built or not (it is then published as it is), or ""."""
    m, iso = st["manifest"], str(st.get("asof") or "")
    if not wm_hold_enabled():
        return f"{WM_HOLD_ENV}=0: the hold is released"
    if m.get("asof") != iso or last_closed_session(now, after_min=BUILD_AFTER_MIN).isoformat() != iso:
        return "its session is no longer the newest closed one; its D is still the fresher one"
    until = hold_until(st)
    if now.timestamp() >= until:
        nxt = until >= release_at(date.fromisoformat(iso))
        return ("the next session opens: a hold never keeps the old D into it" if nxt else
                f"held as long as it may ({until - float(st.get('at') or 0):.0f} s): a hold never keeps the old D for "
                "hours, nor a gated retry from its window")
    return ""


def _publish_held(st: dict, m: dict, how: str, named: bool = False) -> bool:
    """Publish the held manifest `m`: checked against the build devices hold and uploaded under `_MANIFEST_LOCK` (as
    `after_publish`), carrying the published manifest's `wm_from_d` restated meanwhile (`restate_wm`); then the steps
    `build_and_publish` takes after a manifest. Whether it is out: False (the hold dropped) when another build is out,
    False (the hold kept: the next turn tries again) when the upload fails."""
    from api.services import data_sync
    with _MANIFEST_LOCK:
        now_pub = _read_published_manifest()
        if (now_pub or {}).get("build") != st.get("base"):
            log.warning("[ffseed] the held build %s is dropped: %s was published meanwhile", m["build"],
                        (now_pub or {}).get("build"))
            _clear_held()
            return False
        if "wm_from_d" in now_pub:
            m["wm_from_d"] = now_pub["wm_from_d"]
        else:
            m.pop("wm_from_d", None)
        body = json.dumps(m, sort_keys=True, separators=(",", ":")).encode("ascii")
        if not data_sync.put_bytes(f"{PREFIX}/latest.json", body, "application/json"):
            log.warning("[ffseed] the held build %s: manifest upload failed (still held; the next turn tries again)",
                        m["build"])
            return False
    _clear_held()
    iso = str(st.get("asof") or "")
    log.warning("[ffseed] the held build %s as-of %s is published %s (devices held %s until now)", m["build"], iso, how,
                st["base"])
    try:
        prune(KEEP_BUILDS, m["build"], tuple(st.get("keep") or [st["base"]]))
    except Exception:  # noqa: BLE001
        log.exception("[ffseed] prune failed (non-fatal)")
    asof = date.fromisoformat(iso)
    _prune_cache(m["build"])
    _prove_no_rows_after_publish()
    note_refused(asof, m)              # (its refusals, not the held-back build's: a gated retry follows THIS build)
    from api.services import ffseed_wm_exceptions
    if named:                          # (only once the manifest naming its W / M is out: never on a release as it is,
        ffseed_wm_exceptions.journals_drop(only_build=m["build"])    # whose W / M `after_publish` resumes from it)
    try:
        from api.services import ffseed_basis_reread
        ffseed_basis_reread.note_build(m["build"], asof, st.get("basis") or None)
    except Exception:  # noqa: BLE001
        log.exception("[ffseed] the held build's basis record failed (non-fatal)")
    return True


def _held_release(now: datetime) -> Optional[bool]:
    """A hold that must END now, whatever its W / M: the switch off, or `release_at` reached. Published as it is (D
    without W / M: master's path) and True; None when there is no hold or it may go on. Runs before `wm_step`'s regular-
    session gate, so a worker restarted in the session releases it at its first turn."""
    st = read_held()
    if st is None:
        return None
    why = _held_stale(st)
    if why:
        log.warning("[ffseed] the held build %s as-of %s is dropped (%s): devices keep that", st["manifest"].get("build"),
                    st.get("asof"), why)
        _clear_held()
        return None
    why = _held_ends(st, now)
    if not why:
        return None
    return _publish_held(st, st["manifest"], f"WITHOUT its W / M ({why}); wm_step's own step adds them, in this turn "
                         "when it is outside the regular session")


def _held_step(now: datetime) -> Optional[bool]:
    """The held build's turn (`wm_step`, outside the regular session): None when there is none (or it was dropped: the
    step goes on as before), else whether it is now published (False: tried again next turn). Its W / M build stops at
    `hold_until`; a turn that cannot finish before it (the next turn would be past it) releases the hold now."""
    st = read_held()
    if st is None or _held_stale(st) or _held_ends(st, now):
        return None                    # (`_held_release` has dropped or released it, or will at the next turn)
    m = st["manifest"]
    end = hold_until(st)
    from api.services import ffseed_wm_exceptions
    t0 = time.monotonic()
    _building.set()
    try:
        done = ffseed_wm_exceptions.for_held(m, *_wm_dailies(m), deadline=time.monotonic() + (end - now.timestamp()))
    finally:
        _building.clear()
    if done:
        return _publish_held(st, m, f"WITH its W / M ({time.monotonic() - t0:.0f} s after its turn began)", named=True)
    if now.timestamp() + (time.monotonic() - t0) + _SLEEP_SECONDS >= end:    # the next turn comes too late
        return _publish_held(st, st["manifest"], "WITHOUT its W / M: they are not built and the hold ends before the "
                             "next turn; wm_step's own step adds them, in this turn when it is outside the regular session")
    return False


def _wm_dailies(m: dict) -> tuple:
    """(dailies, dailies_v2) for ffseed_wm_exceptions: the D packs of build `m`, main then ext, one at a time (this
    worker's local copy, else R2: `_base_pack`), and (DUAL-PUBLISH) the version 2 D packs, where `m` names any."""
    def dailies(mm: dict = m):
        for entry, name in ((mm["tfs"]["D"], "D"), ((mm.get("ext") or {}).get("D"), "ext-D")):
            data = _base_pack(entry, m["build"], name) if entry else None
            if data is not None:
                yield data
    return dailies, lambda: dailies(v2_view(m))


def wm_step(now: Optional[datetime] = None) -> bool:
    """(2026-12-10) THE W / M EXCEPTIONS (ffseed_wm_exceptions), when the published build of the last session has none yet:
    a tick's LAST work, so every build's publish, marker and force token are down first and a restart in here repeats
    nothing but this. Tried again each tick (bars-api's rows may come later; a gated retry is a new build), never in the
    regular session. Returns whether the manifest now names them."""
    now = now or datetime.now(ET)
    if not wm_exceptions_enabled():
        return False
    released = _held_release(now)      # (2026-12-25) a hold never reaches the next session: BEFORE the session's gate
    if is_trading_day(now.date()) and RTH_OPEN_MIN <= now.hour * 60 + now.minute < BUILD_AFTER_MIN:
        return False
    held = None if released else _held_step(now)   # (a released build's W / M: the step below, as on master)             # (2026-12-25) a held rebuild first: its W / M, then its manifest
    if held is not None:
        return held
    m = _read_published_manifest()
    if (m is None or m.get("asof") != last_closed_session(now, after_min=BUILD_AFTER_MIN).isoformat()
            or "D" not in m["tfs"] or (m["tfs"].get("W") or {}).get("exceptions")):
        return False

    from api.services import ffseed_wm_exceptions
    _building.set()                    # (the history pre-warm waits for this too)
    try:
        # DUAL-PUBLISH: the version 2 D packs (the manifest's `v2` entries, where it names any) beside the version 1 ones
        return "W" in ffseed_wm_exceptions.after_publish(m, *_wm_dailies(m))["tfs"]
    finally:
        _building.clear()


def _pinned(step: Callable[[], object]) -> None:
    """(2026-12-18) One unit of the builder loop under ONE derive mode, read at its start (`bars_fetch.derive_mode_pinned`):
    a peer stamp going stale while it runs never splits it; the next unit reads the mode afresh."""
    from api.services import bars_fetch
    with bars_fetch.derive_mode_pinned():
        step()


def _loop() -> None:
    time.sleep(_BOOT_DELAY)
    from api.services import ffseed_eth_older
    ffseed_eth_older.start_dry()           # (2026-12-30, FFSEED_ETH_OLDER=dry; off by default) its comparison, once a process
    while True:
        _pinned(_loop_once)
        from api.services import ffseed_day_ok
        ffseed_day_ok.run_due()            # (2026-12-29, FFSEED_DAY_OK; dark) the quiet dailies the server has nothing newer than
        from api.services import ffseed_eth
        _pinned(ffseed_eth.run_due)        # (2026-12-10) the extended-hours packs, off by default: only after the main build is out
        from api.services import ffseed_preopen
        _pinned(ffseed_preopen.run_due)    # (2026-12-12) the as-of session's late prints (the closing cross), read again before the open
        ffseed_day_ok.run_due()            # ...and on the daily packs of that pass's rebuild, from the answers it holds
        # (2026-12-13) the rows the extended-hours packs were built from, for bars-api (one_writer THE EXTENDED-HOURS
        # PACKS; ONE_WRITER_PUBLISH): right after they are out, BEFORE `share_steps` writes anything. Never raises.
        from api.services import one_writer
        one_writer.publish_eth_due()
        _pinned(share_steps)
        drain_due()                        # (2026-12-24, FFSEED_ASK_HISTORY_DRAIN_S; dark) the build's queued history asks
        ffseed_eth_older.run_due()         # (2026-12-30, FFSEED_ETH_OLDER) the server's pages for the extended packs: last
        _rest(_SLEEP_SECONDS)


def _wall() -> float:
    return time.time()


# ---- THE PRE-OPEN RE-READ STARTS AT ITS HOUR (2026-12-29) ----------------------------------------------------------------
# WHY (the worker's log, five weekday mornings). The pre-open re-read (ffseed_preopen: the closing cross and every other
# late print, into the packs devices hold through the session) may begin at 01:30 ET (06:30Z). It began at 07:19Z (12-18),
# 07:21Z (12-22), 06:38Z (12-23), 06:38Z (12-24) and 06:52Z (12-29): each time behind the night's post-market 1m pass, a
# step of `tick` that reads up to 45 minutes a turn and ran across that hour, twice even begun after it. Its reads stop at a
# fixed time before the open (`ffseed_preopen.reserve_s`), so a late start is paid in symbols: 1,700 of 13,509 on 12-18 and
# 1,354 of 13,561 on 12-22, less than half of the ~3,640 main symbols: the others' packs kept the session as the vendor
# told it at ~20:16 ET, all day. The 1m pass writes post-market minutes. No main pack holds them. The extended packs' own
# symbols (~3,600 on the worker) it reads first; the 1m pack of the wider list holds ~4,600 more, which it does not read
# first: they lose nothing by its giving way, since those packs are built before it and a rebuild holds no less. So:
#   * the night's 1m pass stops at the re-read's hour (`_night_room`, its deadline) and is not begun shortly before it;
#   * the loop's wait ends at that hour (`_wait_s`), instead of up to 30 minutes after it;
#   * and so that the 1m pass still reads its symbols, it no longer waits 30 minutes for its turns: it begins when the
#     night's build is done and goes on when its own deadline cut it, before the re-read's hour, and after the re-read
#     while there is time for it before the next session's 04:00 ET (MORNING_PASS_MIN_S: over a weekend, hardly ever on a
#     weekday). What is left then is read from 16:20 ET, as before (`ffseed_onemin.plan`).
# On unless FFSEED_PREOPEN_FIRST=0 (`preopen_first`): the loop's turns as they were, with the worker's restart alone.

#: a night's 1m pass is not begun with less room than this (its snapshot, the universe and its plan take 1 to 3 minutes)
NIGHT_PASS_MIN_S = 5 * 60
#: ...and with no re-read ahead of it, not with less than this before the next session's 04:00 ET (review A of #6784).
#: What follows the pass in its turn is a rebuild of the extended packs, whenever the re-read had no time to publish them
#: (`ffseed_eth.run_due`), and that one has no check of the time left: of 12-29's length (29 min), begun at 08:56Z, it
#: would end at 09:25Z, over rows the next session is writing
MORNING_PASS_MIN_S = 45 * 60
#: a wait that is no wait: the next turn, a second later
TURN_NOW_S = 1.0
#: does the night's 1m pass go on without a wait? Set by the turn that published the night's build, by the one whose 1m
#: pass its deadline cut and by the one it gave way in; never by a pass that failed. The wait that reads it clears it
_go_on = False


def preopen_first() -> bool:
    """THE PRE-OPEN RE-READ STARTS AT ITS HOUR, unless FFSEED_PREOPEN_FIRST=0 (read at every turn): then the night's 1m
    pass neither gives way nor goes on at once, and every wait is the loop's own, as before 2026-12-29."""
    return os.environ.get("FFSEED_PREOPEN_FIRST", "1").strip() != "0"


def _night_room(asof: date, now: datetime) -> Optional[float]:
    """The seconds the night's post-market 1m pass of `asof` may take from `now`: until the pre-open re-read's hour (0 when
    that re-read is due) and never past the next session's 04:00 ET; with no re-read ahead, 0 when less than
    MORNING_PASS_MIN_S is left until then. None for any other 1m pass (the regular session's, from 16:20 ET) and with the
    switch off (`preopen_first`): no bound but its own. Never raises (unknown: the 04:00 bound alone)."""
    from api.services import ffseed_onemin as onemin
    if not preopen_first() or not onemin.eth_phase(asof, now):
        return None
    room = float(onemin.session_start_ts(next_session(asof))) - now.timestamp()
    try:
        from api.services import ffseed_preopen
        ahead = ffseed_preopen.starts_in(now)
        if ahead is None:
            return room if room >= MORNING_PASS_MIN_S else 0.0
        return min(room, ahead)
    except Exception:  # noqa: BLE001
        log.exception("[ffseed] the pre-open re-read's hour could not be read (the 1m pass runs as before)")
        return room


def _wait_s(seconds: float) -> float:
    """The loop's wait after this turn: `seconds`, or less (THE PRE-OPEN RE-READ STARTS AT ITS HOUR, above): none while
    the night's 1m pass goes on (`_go_on`) and has room; else to the pre-open re-read's hour when that comes first, and
    none when it came while this turn was working. The switch off (`preopen_first`): `seconds`. Never raises."""
    global _go_on
    go_on, _go_on = _go_on, False
    if not preopen_first():
        return float(seconds)
    try:
        from api.services import ffseed_onemin as onemin, ffseed_preopen
        now = datetime.fromtimestamp(_wall(), ET)
        if go_on and gated_retry_due(now) is None:     # (a refused timeframe's retry is next instead: it keeps its wait)
            asof = onemin.pass_due(now)
            room = None if asof is None else _night_room(asof, now)
            if room is not None and room >= NIGHT_PASS_MIN_S:
                return min(float(seconds), TURN_NOW_S)
        ahead = ffseed_preopen.starts_in(now, first=True)
        return float(seconds) if ahead is None else min(float(seconds), ahead + TURN_NOW_S)
    except Exception:  # noqa: BLE001
        log.exception("[ffseed] the loop's wait could not be judged (the usual one)")
        return float(seconds)


def _rest(seconds: float, *, sleep: Optional[Callable[[float], None]] = None) -> None:
    """The loop's wait between turns, and (2026-12-24) THE 1m DEPTH TOP-UP'S SLOT (`ffseed_onemin_depth.rest_turn`).

    WHY (measured on the worker, as-of 2026-12-23, FFSEED_1M_DEPTH=1 since 12-23 ~21:17Z): the sweep asked ZERO symbols
    all night. It was the last step of `tick`, run only on a turn where no earlier step was due, and only once the
    session's post-market 1m pass was complete, never while the pre-open re-read was due and never past that pass's start
    (01:30 ET) or 04:00 ET. A turn does ONE step and the loop then waits `_SLEEP_SECONDS` (30 min), so the night's turns
    were: the build (from 20:15, published 22:38 ET, then its W / M and extended packs), the post-market pass after the
    packs (FFSEED_1M_DEADLINE_S 45 min a turn; 12-11: 23:31-01:19 ET over two turns), then the first turn past 01:30 is
    the pre-open re-read's (its reads to 02:54, its main build 20261224T0754Z, the extended packs, its W / M at 03:45
    ET), and the turn after that falls past 04:00. No turn ever had the sweep's conditions. Its first turn came at
    ~04:00 ET only because a deploy restarted the worker at 03:45, and its window was then already closed.

    THE SLOT: the wait itself. Once a turn's work is done the sweep may use what is left of the wait (its own bounds
    still hold: due, the pre-open start, 04:00 ET, PER_NIGHT, FFSEED_1M_DEPTH_SLICE_S), leaving `MARGIN_S` of it clear,
    and the loop then sleeps only the REST of the wait: the next turn starts when it would have with no sweep at all,
    so no build, publish, pre-open re-read or W / M step can start later because of it. Nothing due: one plain sleep
    of `seconds`, as before. Never raises.

    (2026-12-29) The wait is `_wait_s(seconds)`: shorter where the pre-open re-read's hour or the night's 1m pass comes
    first."""
    sleep = sleep or time.sleep
    seconds = _wait_s(seconds)
    end = _wall() + float(seconds)
    ran = None
    try:
        from api.services import ffseed_onemin_depth as depth_1m
        with _vendor_pass():
            ran = depth_1m.rest_turn(float(seconds), now=datetime.fromtimestamp(_wall(), ET))
    except Exception:  # noqa: BLE001
        ran = True
        log.exception("[ffseed] 1m depth top-up failed (the next wait resumes it)")
    if ran is None:
        sleep(seconds)
        return
    left = end - _wall()
    if left > 0:
        sleep(left)


def share_steps() -> None:
    """(2026-12-11) bars-api's rows, once both packs are out (each never raises). ⛔ THE SETTLE'S FIRST, THE SPIKE
    REPAIR'S LAST (review of #4806): a settled row is the vendor's bar, wick and all, written with its own check instant
    (no late-wick rule), so in one pass it must never land AFTER the spike repair's high / low (settle_share also keeps
    the worker's high / low on a repaired key). (2026-12-11) THE PACK RECONCILE FIRST: bars-api's stored rows where
    the packs differ (PACK_RECONCILE); the settle's and the spike repair's own rows land after it."""
    from api.services import one_writer, pack_reconcile, pack_reconcile_repairs, settle_share, spike_share
    # (2026-12-27) bars-api's STORE REPAIRS, judged by a fresh vendor read (PACK_RECONCILE_REPAIRS; off). FIRST: its
    # instant rule reads the series' last write, which the reconcile's own apply below would move
    pack_reconcile_repairs.run_due()
    pack_reconcile.run_due()    # bars-api's rows where the published packs differ from its store (PACK_RECONCILE)
    settle_share.run_due()      # bars-api's settled rows (SETTLE_SHARE)
    one_writer.reread_due()     # (2026-12-12) the vendor re-read of bars-api's proposals (ONE_WRITER_REREAD; off)
    from api.services import ffseed_basis_reread
    ffseed_basis_reread.run_due()   # (2026-12-15) the build's `basis` symbols re-read from the vendor (FFSEED_BASIS_REREAD; off)
    spike_share.run_due()       # bars-api's spike repairs (SPIKE_SHARE)


def _loop_once() -> None:
    """One pass: the builds (`tick`), then the W / M exceptions."""
    try:
        tick()
    except SeedBuildError as e:
        log.warning("[ffseed] not published: %s", e)
    except Exception:  # noqa: BLE001
        log.exception("[ffseed] build failed (non-fatal)")
    try:
        wm_step()
    except Exception:  # noqa: BLE001
        log.exception("[ffseed] W / M exceptions failed (non-fatal)")
    # (2026-12-12) the rows the published packs were built from, for bars-api (ONE_WRITER_PUBLISH, off by default):
    # right after the build, BEFORE `share_steps` writes anything into this store (docs/charts/one-writer.md). Never raises.
    from api.services import one_writer
    one_writer.publish_due()


def start_ffseed_builder() -> bool:
    """Start the nightly builder thread on the worker. No-op unless FFSEED_ENABLED=1."""
    if os.environ.get("FFSEED_ENABLED", "0") != "1":
        return False
    try:
        # (2026-12-18) this service's BARS_DERIVE_FROM_BASE stamped for bars-api, and bars-api's read: the mode in force
        # is the lower of the two (`bars_fetch.derive_mode`, so `ffseed_intraday.tf_roles`). Its own thread: the seed
        # loop sleeps 30 min between turns and a build holds it longer.
        from api.services import bars_fetch
        bars_fetch.derive_peer_start("worker")
    except Exception as e:  # noqa: BLE001
        log.warning("[ffseed] derive peer start failed: %s", e)
    threading.Thread(target=_loop, daemon=True, name="ffseed-builder").start()
    from api.services import ffseed_served
    ffseed_served.clock_start()        # (ONE SOURCE, dark) the confirmations of the night's packs begin at their own hour
    log.info("[ffseed] builder started (tfs=%s)", ",".join(publish_tfs()))
    return True


def status() -> dict:
    return {"enabled": os.environ.get("FFSEED_ENABLED", "0") == "1",
            "published_session": _read_marker(), "should_build_now": should_build(),
            "forced_session": _read_forced() or None,
            "gated_retry": _read_retry() or None,
            "depth": {tf: depth_for(tf) for tf in publish_tfs()}}


def _main(argv=None) -> int:
    import argparse
    ap = argparse.ArgumentParser(description="Build first-frame seed packs into a directory.")
    ap.add_argument("--out", required=True)
    ap.add_argument("--tfs", default=",".join(SEED_TFS))
    ap.add_argument("--symbols", default=None)
    ap.add_argument("--asof", default=None, help="YYYY-MM-DD (default: last closed session)")
    ap.add_argument("--comp", choices=fmt.COMPRESSIONS, default="gzip")
    ap.add_argument("--min-symbols", type=int, default=0)
    a = ap.parse_args(argv)
    os.makedirs(a.out, exist_ok=True)

    def save(tf, data, _entry):
        with open(os.path.join(a.out, f"{tf}.ffs"), "wb") as f:
            f.write(data)

    built = build(tfs=[t for t in a.tfs.split(",") if t],
                  symbols=a.symbols.split(",") if a.symbols else None,
                  asof=date.fromisoformat(a.asof) if a.asof else None,
                  comp=a.comp, min_symbols=a.min_symbols, on_pack=save)
    with open(os.path.join(a.out, "manifest.json"), "w", encoding="ascii") as f:
        json.dump(built["manifest"], f, indent=1, sort_keys=True)
    print(json.dumps({tf: {k: e[k] for k in ("symbols", "bars", "bytes")}
                      for tf, e in built["manifest"]["tfs"].items()}, indent=1))
    for tf, r in (built["manifest"].get("refused") or {}).items():
        # 5m / 15m / 30m / 60m pack only what the post-close pass proved complete on THIS store
        print(f"tf {tf} refused: {r['reason']}")
    return 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(_main())
