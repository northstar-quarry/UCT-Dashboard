"""Universe Bars Pack — a once-daily, static D/W/M cache pack for the whole
universe, so a chart's FIRST view is an instant zero-network cache hit for every
user (including brand-new ones).

WHAT IT IS
    Every ET day after the market closes, this repackages the Daily/Weekly/
    Monthly bars the worker ALREADY holds in bars.db into a compact, sharded,
    gzipped artifact and uploads it to R2 (`barspack/latest.json` manifest +
    `barspack/<date>/<NNN>.json.gz` shards). Browsers download it once in the
    background and bulk-import it into IndexedDB (see app barsIDB.idbImportPack),
    so opening any D/W/M chart paints instantly with no network round-trip.

WHY IT'S CHEAP (verified against the existing infra)
    * ZERO provider calls. The bars are read straight out of the local bars.db
      via bars_sqlite.get_bars + bars_fetch._fmt_sqlite_bars — the SAME read +
      serve-time-sanitize path a user request takes, so the pack is byte-
      identical to what /api/bars serves, and building it costs no Massive/
      yfinance calls (exactly like data_sync's delta export).
    * R2 egress is free and the served URL is immutable+versioned, so Cloudflare
      caches it at the edge → ~one origin pull per POP per day, flat at any user
      count.

WHERE IT RUNS
    On the WORKER pod (which has the fullest, most-uniform D/W/M coverage) as a
    daemon thread, gated by BARSPACK_ENABLED=1 (default OFF). The web pod only
    serves the finished artifact (that route is a later phase).

SAFETY
    * Dark by default; nothing changes until BARSPACK_ENABLED=1.
    * A floor check refuses to publish an empty/truncated pack (never overwrites
      a good latest.json with a bad one — mirrors data_sync._assert_shippable_db).
    * The pack is strictly additive on the client: any miss falls through to the
      existing warm-server fetch + skeleton. No regression is possible.
"""
import gzip
import hashlib
import json
import os
import threading
import time
import zlib
from datetime import datetime, timedelta

from api.services.vendor_symbols import marked as _vendor_marked

try:
    import zoneinfo
    _ET = zoneinfo.ZoneInfo("America/New_York")
except Exception:  # pragma: no cover
    _ET = None

import logging
import math

log = logging.getLogger(__name__)

# ── Config (env-overridable) ─────────────────────────────────────────────────
_PREFIX = "barspack"                 # R2 key prefix
#: The tickers the manifest names for a browser's presence probe (app barsPackClient PRESENCE_SAMPLE).
PRESENCE_SAMPLE = 64
PACK_FORMAT = 1                      # bump if the shard encoding changes
_MARKER_FILE = ".last_barspack_day"  # legacy once-per-ET-day marker (kept for status)
# Session marker = YYYYMMDD of the latest daily session the last PUBLISHED pack
# carried. Drives the rebuild trigger: rebuild whenever a newer CLOSED session
# exists than what we published (i.e. right after each 4pm close, and as a
# self-heal if the pack ever fell behind). Distinct file so the transition off the
# legacy day-marker is clean (a fresh worker has no session marker → builds once).
_SESSION_MARKER_FILE = ".last_barspack_session"
_TFS = ("D", "W", "M")


def _int_env(name: str, default: int) -> int:
    try:
        return int(os.environ.get(name, "") or default)
    except (TypeError, ValueError):
        return default


# ~300 bars per timeframe: comfortably covers the 200-bar default zoom + scroll
# margin. W/M are cheap even at long history (few rows), so 300 W ≈ 6y, 300 M ≈
# 25y. Deeper scroll-back beyond this falls to the existing on-demand fetch.
PACK_DEPTH = _int_env("BARSPACK_DEPTH", 300)
# Shard count scales with the universe so each shard stays ~edge-cache-sized
# (~325 tickers × 3 TFs ≈ a few hundred KB gzipped) — the unit the client streams
# with bounded concurrency and the CDN caches per file. The universe grew from the
# ~3.7k liquid cap-list to the full ~13k active stock+ETF feed (2026-09-03), so 12
# shards (~1,100 tickers each) would have made every shard a ~10MB fetch; 40 keeps
# the per-shard size where it was. The manifest lists every shard, so the client is
# fully data-driven — changing this needs no client change (a version bump re-shards
# and re-ingests). `_shard_of` is crc32 % N, so N is stable within a build only.
NUM_SHARDS = _int_env("BARSPACK_SHARDS", 40)
# Refuse to publish a pack smaller than these floors — a truncated/empty build
# must never overwrite a good latest.json (the delta-exporter's shippable gate).
MIN_TICKERS = _int_env("BARSPACK_MIN_TICKERS", 1500)
MIN_BARS = _int_env("BARSPACK_MIN_BARS", 300_000)
# FRESHNESS floor: refuse to publish a pack whose newest DAILY bar is more than
# this many calendar days behind the last expected trading session. The builder
# reads bars.db raw (no per-ticker freshness top-up), trusting the worker's
# universe warm — but if that warm stalls, the build silently packages week-old
# data that every browser then ingests and my daily-staleness gate rejects on
# sight (→ refetch → black screen). This turns that silent failure LOUD: a stale
# build raises BarsPackError, leaving the last good latest.json in place instead
# of overwriting it with staler data. 4 days tolerates a normal Fri→Mon weekend
# gap (build runs ~00:07 ET) while catching a genuine multi-session freeze.
MAX_STALE_DAYS = _int_env("BARSPACK_MAX_STALE_DAYS", 4)
_GZIP_LEVEL = _int_env("BARSPACK_GZIP_LEVEL", 6)
_KEEP_VERSIONS = _int_env("BARSPACK_KEEP", 2)
# Daily-delta tail: the last N bars of each series, shipped as one small file so a
# returning browser catches up (new daily bar + re-aggregated current W/M bar)
# and re-stamps every entry's savedAt (→ never ages out → instant forever) for
# ~1MB instead of re-downloading the full ~40MB pack. 7 covers a user up to ~a
# week behind via mergeDelta; further-behind users re-pull the full pack.
_DELTA_TAIL = _int_env("BARSPACK_DELTA_TAIL", 7)
# (2026-12-10) The phone list's sparklines, for a browser the packs do not reach (app/src/lib/lightPacks.js): each
# ticker's last SPARK_BARS closes as one character each, all of them in one file (~0.4 MB).
SPARK_BARS = 30
_SPARK_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
_SLEEP_SECONDS = _int_env("BARSPACK_LOOP_SECONDS", 1800)  # 30 min poll
_BOOT_DELAY = _int_env("BARSPACK_BOOT_DELAY", 120)


class BarsPackError(Exception):
    """Raised when a build is unfit to publish (below the size floor)."""


def _now_et() -> datetime:
    return datetime.now(_ET) if _ET else datetime.utcnow()


def _et_today() -> str:
    return _now_et().date().isoformat()


def _theme_holding_syms() -> set:
    """Theme-tracker holding symbols from themes_taxonomy.json (repo root).

    Folded into the pack universe so theme stocks OUTSIDE the $300M cap list —
    e.g. small-cap cannabis names like GRWG that the Theme Tracker surfaces — are
    covered too. Best-effort: returns empty on any error (→ pack is just the cap
    universe). Only ~58 of these are net-new beyond cap_universe."""
    try:
        from api.services import a8_taxonomy  # TERM-075: the one locator of the taxonomy file
        with open(a8_taxonomy.themes_taxonomy_path(), encoding="utf-8") as f:
            tax = json.load(f)
        out: set = set()
        for th in tax.get("themes", []) or []:
            for h in th.get("holdings", []) or []:
                s = h.get("sym") if isinstance(h, dict) else h
                if s:
                    out.add(str(s).upper())
        return out
    except Exception:
        return set()


# The "hot" set — the tickers a brand-new user is most likely to open FIRST
# (major indices/ETFs + megacaps + high-traffic momentum + sector/crypto ETFs).
# Built into its own tiny shard (barspack/<date>/hot.json.gz) so a first-visit
# browser ingests just THESE — one small edge-cached file — eagerly, before the
# idle-deferred full pack. Iterated DIRECTLY (not filtered through _universe), so
# index ETFs like SPY/QQQ are guaranteed present even if the $300M cap list omits
# ETFs. Mirrors the client's HOT_TICKERS (barsPackClient.js) + SymbolSearch
# POPULAR; a name with no bars in the worker db is dropped on build (empty
# sanitize → skipped), so this only ever ADDS coverage.
_HOT_UNIVERSE: list[str] = [
    "SPY", "QQQ", "IWM", "DIA", "VOO", "VTI",
    "AAPL", "MSFT", "NVDA", "AMZN", "GOOGL", "GOOG", "META", "TSLA", "AVGO",
    "AMD", "SMCI", "PLTR", "ARM", "COIN", "MSTR", "HOOD", "ANET", "NFLX", "CRM",
    "ORCL", "UBER", "MU", "MRVL", "SNOW", "CRWD", "NET", "DDOG", "SHOP", "PANW",
    "ADBE", "INTC", "QCOM", "TXN", "CSCO", "IBM", "NOW", "AMAT", "LRCX", "ASML",
    "LLY", "COST", "JPM", "V", "MA", "UNH", "XOM", "WMT", "HD", "BAC", "PG",
    "JNJ", "ABBV", "KO", "PEP", "DIS", "NKE", "BA", "GE", "CAT", "CVX",
    "XLF", "XLE", "XLK", "XLV", "XLI", "XLY", "XLP", "XLU", "XLB", "XLRE", "XLC",
    "SOXX", "SMH", "GLD", "SLV", "TLT", "HYG", "ARKK", "IBIT", "GBTC", "USO",
    "BITO", "TQQQ", "SQQQ", "SPXL", "UVXY", "VXX",
]


# The resolved pack universe is snapshotted to DATA_DIR for this many days so the
# ticker SET — and therefore the pack's `seed` (md5 of the included tickers) — stays
# stable across daily builds. Without it, day-to-day churn in the LIVE reference feed
# (new listings, delistings, provider flutter) would change the seed on most builds,
# and since the delta path can only UPDATE existing tickers (never ADD), every seed
# change forces every browser to re-download the WHOLE pack instead of a tiny delta.
# The weekly refresh still folds in genuinely-new listings (one full re-ingest each).
# (2026-12-09) v2: written only from a reference read that skips the vendor's lowercase-marked tickers (preferreds,
# rights: `WRBpF`, `OTAIr`; api/services/vendor_symbols.py). The v1 file holds them UPPER-CASED (`WRBPF`), a key the
# app does not serve, so it is never read as fresh; it is only the feed-down fallback when no v2 file exists yet.
_UNIVERSE_SNAPSHOT_FILE = ".barspack_universe.v2.json"
_UNIVERSE_SNAPSHOT_FILE_V1 = ".barspack_universe.json"
_UNIVERSE_SNAPSHOT_TTL_DAYS = _int_env("BARSPACK_UNIVERSE_TTL_DAYS", 7)
#: (2026-12-09) A fresh reference list under this share of the last snapshot is refused (`_universe`). The marked names
#: the v2 rule drops are ~390 of ~13k (3%).
UNIVERSE_SHRINK_FLOOR = 0.9


def _universe_snapshot_path() -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), _UNIVERSE_SNAPSHOT_FILE)


def _load_universe_snapshot(max_age_days: int, path: str | None = None) -> list[str] | None:
    """The persisted universe list if it exists and is younger than max_age_days
    (and still clears the size floor), else None. Best-effort. `path`: another snapshot file (the v1 fallback)."""
    path = path or _universe_snapshot_path()
    try:
        if (time.time() - os.path.getmtime(path)) / 86400.0 > max_age_days:
            return None
        with open(path, encoding="utf-8") as f:
            syms = [str(t).upper() for t in json.load(f) if t]
        return syms if len(syms) >= MIN_TICKERS else None
    except Exception:
        return None


def _save_universe_snapshot(syms: list[str]) -> None:
    """Atomically persist the resolved universe list (tmp → rename). Best-effort."""
    path = _universe_snapshot_path()
    try:
        tmp = f"{path}.tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(sorted(syms), f)
        os.replace(tmp, path)
    except Exception:
        pass


#: The reference markets the universe reads (`_reference_universe_syms`): ETFs are listed under `stocks`.
REFERENCE_MARKETS = ("stocks",)


def _reference_universe_syms() -> set:
    """Every ACTIVE US stock + ETF from the provider reference feed (~13k) — the
    real "obscure movers" set that goes far beyond the $300M cap list. This is what
    makes EVERY name a user could realistically chart (small-cap movers, niche
    ETFs) an instant zero-network first paint, not just the liquid universe.

    Best-effort: returns empty on any error, so `_universe` degrades to the cap
    list + theme holdings rather than shrinking the pack (the size floor still
    guards against publishing a gutted pack). A reference ticker with no bars in
    the worker's db is dropped later (empty sanitize → skipped), so this only ever
    ADDS coverage.
    ⛔ (2026-12-09) WHOLE OR NOTHING: `massive.list_reference_tickers_complete` (never cached, None on any failed
    page). The best-effort `list_reference_tickers` keeps a list CUT at a failed page and caches it for 24 h, and a
    cut list saved as the snapshot would drop thousands of names for the snapshot's whole TTL.
    ⛔ (2026-12-09) ONLY A MARKET THE VENDOR LISTS (`REFERENCE_MARKETS`). The reference endpoint's `market` is one of
    stocks / crypto / fx / otc / indices; an ETF is `type: ETF` under `stocks`. This read asked `market=etf` too, which
    the vendor does not list. `list_reference_tickers_complete` answers None for an HTTP error or a body without
    `status: OK` (and [] only for an OK answer with no results), so IF the vendor refuses that market, the whole-or-
    nothing read would empty the listing every night and the snapshot would never refresh. Not verified against
    production: the market is simply not asked."""
    out: set = set()
    try:
        from api.services import massive
        for mkt in REFERENCE_MARKETS:
            refs = massive.list_reference_tickers_complete(mkt, active=True)
            if refs is None:
                return set()
            for d in refs:
                t = d.get("ticker")
                # (2026-12-09) a lowercase-marked vendor ticker (a preferred `WRBpF`, a right `OTAIr`) is a security the
                # app does not serve (vendor_symbols.py): upper-cased, `WRBPF` entered the universe, the nightly pass
                # asked the vendor for `WRBPF`, found nothing, and the device seed named it ABSENT while the serving
                # pods still answer the 5m rows their minute stream wrote under that key before 2026-11-18.
                if t and not _vendor_marked(t):
                    out.add(str(t).upper())
    except Exception:
        return set()
    return out


def _universe() -> list[str]:
    """Pack universe = the FULL active US stock + ETF reference feed (~13k) UNION
    the $300M+ cap list UNION the Theme Tracker's holdings. The cap list + themes
    are a FLOOR the reference feed can never drop (a feed hiccup still ships the
    liquid + index + theme names). Tickers with no bars in the worker's db are
    dropped later (empty sanitize → skipped), so this only ever ADDS coverage,
    never empties.

    The reference-feed component is SNAPSHOTTED (see `_UNIVERSE_SNAPSHOT_TTL_DAYS`)
    so the ticker set stays stable between refreshes and the pack's seed doesn't
    churn daily. The floor is unioned on every read, so a cap_universe.json or theme
    edit still takes effect immediately without waiting for a snapshot refresh."""
    # Floor: cap list + theme holdings — static, always available, guards the floor.
    floor: set = set()
    path = os.path.join(os.path.dirname(os.path.dirname(__file__)), "data", "cap_universe.json")
    try:
        with open(path) as f:
            floor = {str(t).upper() for t in json.load(f) if t}
    except Exception:
        floor = set()
    floor |= _theme_holding_syms()

    # A fresh snapshot keeps the seed stable within the TTL window.
    snap = _load_universe_snapshot(_UNIVERSE_SNAPSHOT_TTL_DAYS)
    if snap is not None:
        return sorted(set(snap) | floor)

    # The last snapshot of any age: the v2 file, else (no v2 file yet: deploy night) the v1 one, marked names and all
    stale = _load_universe_snapshot(10 ** 6)  # any age
    if stale is None:
        stale = _load_universe_snapshot(10 ** 6, os.path.join(os.environ.get("DATA_DIR", "/data"), _UNIVERSE_SNAPSHOT_FILE_V1))

    # Snapshot missing/stale → resolve the live active reference feed + persist it.
    ref = _reference_universe_syms()
    if ref:
        resolved = sorted(floor | ref)
        # ⛔ (2026-12-09) A LIST MUCH SMALLER THAN THE LAST ONE IS REFUSED: kept, it would be the snapshot for its whole
        # TTL and every name it lost would leave the packs for a week. The last snapshot is kept (not rewritten), so the
        # next build asks the feed again.
        if stale is not None and len(resolved) < UNIVERSE_SHRINK_FLOOR * len(set(stale) | floor):
            log.warning("[barspack] the reference feed answered %d symbols, under %.0f%% of the last snapshot's %d: "
                        "refused, the last snapshot kept", len(resolved), UNIVERSE_SHRINK_FLOOR * 100,
                        len(set(stale) | floor))
            return sorted(set(stale) | floor)
        _save_universe_snapshot(resolved)
        return resolved

    # Feed unavailable AND no fresh snapshot: prefer a STALE snapshot over the
    # floor-only list — a transient feed outage must not shrink the pack 13k→3.8k
    # (which then regrows, costing every browser TWO full re-ingests). Only when
    # there is no snapshot at all do we ship the floor.
    if stale is not None:
        return sorted(set(stale) | floor)
    return sorted(floor)


def _shard_of(sym: str, num_shards: int) -> int:
    """Stable shard index for a ticker (crc32 mod N) — deterministic across
    builds so a ticker always lands in the same shard."""
    return zlib.crc32(sym.encode()) % max(1, num_shards)


def _ymd_int(iso: str | None) -> int:
    """'2026-08-11' → 20260811; 0 on anything unparseable."""
    try:
        return int(str(iso)[:10].replace("-", ""))
    except (TypeError, ValueError):
        return 0


def _stale_days(newest_daily_ymd: int, for_date: str | None = None) -> int:
    """Calendar days the pack's newest daily bar is behind the last expected
    trading session. A huge number when the pack has no daily bars at all (0) so
    the freshness floor refuses it. Reuses the serve path's session calendar so
    the builder and the chart agree on 'what session should be present'.

    `for_date` (the ET day being built, 'YYYY-MM-DD') anchors the reference: the
    build runs ~00:07 ET, before the open, so the last expected session is the
    PRIOR trading day. Anchoring on the build date (not wall-clock now) keeps the
    check correct across the midnight boundary and deterministic in tests."""
    if not newest_daily_ymd:
        return 10_000
    try:
        from api.services.bars_fetch import _expected_latest_session_yyyymmdd
        from datetime import date, datetime
        ref = None
        if for_date and _ET:
            y, m, d = (int(x) for x in str(for_date)[:10].split("-"))
            ref = datetime(y, m, d, 0, 30, tzinfo=_ET)
        exp = _expected_latest_session_yyyymmdd(ref)
        e = date(exp // 10000, (exp // 100) % 100, exp % 100)
        n = date(newest_daily_ymd // 10000, (newest_daily_ymd // 100) % 100, newest_daily_ymd % 100)
        return max(0, (e - n).days)
    except Exception:
        return 0  # never let a freshness-calc error block a build


def _sanitized_bars(sym: str, tf: str, depth: int) -> list[dict]:
    """Up to `depth` most-recent serve-shaped, SANITIZED bars for (sym, tf),
    read-only from bars.db. Returns [] on any miss/error. ZERO provider calls —
    this is the exact read + sanitize path _get_bars_inner serves from, minus any
    fetch/freshness top-up (the worker's db is already warmed universe-wide)."""
    from api.services import bars_sqlite, bars_fetch, bars_sanitize
    try:
        rows = bars_sqlite.get_bars(sym, tf, depth)
    except Exception:
        return []
    if not rows:
        return []
    try:
        # ticker passed → sanitize (split self-heal, ticker-reuse cutoff, wick
        # clamp) applied, byte-identical to what users see. suppress_meta_warm →
        # cold-metadata tickers use the metadata-free sanitize path instead of
        # scheduling a provider fetch, so the whole build costs ZERO FMP calls
        # (the metadata cache still warms on the normal serve/prewarm path).
        with bars_sanitize.suppress_meta_warm():
            return bars_fetch._fmt_sqlite_bars(rows, tf, sym)
    except Exception:
        return []


def _columnar(bars: list[dict]) -> dict:
    """Row bars [{t,o,h,l,c,v}] → columnar arrays. Strips the repeated JSON keys
    (~6x fewer bytes pre-gzip). The client reconstructs rows on ingest. `t` stays
    the server value verbatim (ISO 'YYYY-MM-DD' for D/W/M) — no transform, so no
    divergence risk."""
    return {
        "t": [b["t"] for b in bars],
        "o": [b["o"] for b in bars],
        "h": [b["h"] for b in bars],
        "l": [b["l"] for b in bars],
        "c": [b["c"] for b in bars],
        "v": [b["v"] for b in bars],
    }


def _build_hot_payload(depth: int) -> tuple[dict, int]:
    """Build the hot-set payload {sym: {tf: columnar}} for _HOT_UNIVERSE, reading
    the SAME sanitized bars the main shards use. Returns (payload, bar_count).
    Best-effort per ticker; a name with no bars is simply omitted."""
    payload: dict[str, dict] = {}
    bars_total = 0
    for sym in _HOT_UNIVERSE:
        entry: dict[str, dict] = {}
        for tf in _TFS:
            bars = _sanitized_bars(sym, tf, depth)
            if bars:
                entry[tf] = _columnar(bars)
                bars_total += len(bars)
        if entry:
            payload[sym] = entry
    return payload, bars_total


def _filled() -> dict:
    """{ticker: the first day its daily was lately given that it lacked} (`bars_daily_holes.recent_fills`): a browser's
    saved copy gets those bars with the daily update. Not a ticker with a split since: its new bars would land beside a
    copy's old ones; none at all where the vendor's split list cannot be read."""
    from datetime import date as _date
    from api.services import bars_daily_holes, bars_night_fill
    from api.services.massive import to_polygon_symbol
    fills = bars_daily_holes.recent_fills()
    if not fills:
        return {}
    split = bars_night_fill.split_names(_date.fromisoformat(min(fills.values())))
    return {} if split is None else {s: d for s, d in fills.items() if s not in split and to_polygon_symbol(s).upper() not in split}


def _delta_bars(bars: list, tf: str, since: "str | None") -> list:
    """What the daily update carries of one series: its last _DELTA_TAIL bars, or, where the daily was given sessions it
    lacked (`bars_daily_holes.recent_fills`), every bar from the first of them on: a saved copy is only ever added to."""
    n = 0
    if since:
        first = int(since.replace("-", ""))
        first = first // 100 * 100 + 1 if tf == "M" else first          # (a month's key is its 1st)
        n = sum(1 for b in bars if _ymd_int(b.get("t")) >= first)
    return bars[-max(n, _DELTA_TAIL):]


def _spark_code(bars: list[dict]) -> str | None:
    """A daily series' sparkline: '+' or '-' (its last close at or above its first, or below), then one character per
    close, its place between the lowest and the highest in 64 steps. None when there are fewer than 5 closes (the
    browser draws none then, components/mobile/RowSpark.jsx)."""
    closes = [float(b["c"]) for b in bars[-SPARK_BARS:] if isinstance(b.get("c"), (int, float)) and math.isfinite(b["c"])]
    if len(closes) < 5:
        return None
    lo, span = min(closes), max(closes) - min(closes)
    at = [round((c - lo) / span * 63) if span else 0 for c in closes]
    return ("+" if closes[-1] >= closes[0] else "-") + "".join(_SPARK_CHARS[i] for i in at)


def build(depth: int = PACK_DEPTH, num_shards: int = NUM_SHARDS,
          tickers: list[str] | None = None, date: str | None = None, filled: "dict | None" = None) -> dict:
    """Build the whole pack IN MEMORY (no network). Returns
    {"manifest": {...}, "shards": {key: gz_bytes}}. `filled`: `_filled()`.

    Raises BarsPackError if the result is below the size floor (so a bad build
    never gets published). Peak memory ~ one raw shard + all gzipped shards
    (~tens of MB) since each shard is serialized+gzipped then its raw payload is
    freed before the next.
    """
    date = date or _et_today()
    tickers = tickers or _universe()

    # Group tickers by shard so each shard is built + gzipped independently.
    by_shard: dict[int, list[str]] = {}
    for t in tickers:
        by_shard.setdefault(_shard_of(t, num_shards), []).append(t)

    shards: dict[str, bytes] = {}
    manifest_shards: list[dict] = []
    delta_tickers: dict[str, dict] = {}   # last _DELTA_TAIL bars/series, all tickers
    sparks: dict[str, str] = {}           # every ticker's sparkline (_spark_code)
    included: set = set()                 # exact ticker SET in the pack → seed
    presence: set = set()                 # (2026-12-12) tickers carrying a D series: the browser's presence sample
    total_tickers = 0
    total_bars = 0
    newest_daily_ymd = 0                  # max daily bar date seen (freshness floor)

    for idx in range(num_shards):
        syms = by_shard.get(idx, [])
        payload_tickers: dict[str, dict] = {}
        shard_bars = 0
        for sym in syms:
            entry: dict[str, dict] = {}
            dentry: dict[str, dict] = {}
            for tf in _TFS:
                bars = _sanitized_bars(sym, tf, depth)
                if bars:
                    entry[tf] = _columnar(bars)
                    dentry[tf] = _columnar(_delta_bars(bars, tf, (filled or {}).get(sym)))
                    shard_bars += len(bars)
                    if tf == "D":
                        newest_daily_ymd = max(newest_daily_ymd, _ymd_int(bars[-1].get("t")))
                        try:
                            code = _spark_code(bars)
                        except Exception:  # a sparkline never costs the pack a ticker
                            code = None
                        if code:
                            sparks[sym] = code
            if entry:
                payload_tickers[sym] = entry
                if "D" in entry:
                    presence.add(sym)
            if dentry:
                delta_tickers[sym] = dentry
        if not payload_tickers:
            continue
        raw = json.dumps({"format": PACK_FORMAT, "tickers": payload_tickers},
                         separators=(",", ":")).encode("utf-8")
        gz = gzip.compress(raw, compresslevel=_GZIP_LEVEL)
        key = f"{_PREFIX}/{date}/{idx:03d}.json.gz"
        shards[key] = gz
        manifest_shards.append({
            "idx": idx,           # client builds GET /api/barspack/{version}/{idx}
            "name": key,          # raw R2 key (debug)
            "bytes": len(gz),
            "tickers": len(payload_tickers),
            "bars": shard_bars,
        })
        included.update(payload_tickers.keys())
        total_tickers += len(payload_tickers)
        total_bars += shard_bars

    if total_tickers < MIN_TICKERS or total_bars < MIN_BARS:
        raise BarsPackError(
            f"pack below floor: {total_tickers} tickers / {total_bars} bars "
            f"(need >= {MIN_TICKERS} / {MIN_BARS}) — refusing to publish"
        )

    # FRESHNESS floor — refuse a stale pack (see MAX_STALE_DAYS). A pack whose
    # newest daily bar is a week old ships week-old charts to every browser and
    # my daily-staleness gate rejects them on sight. Better to keep the last good
    # pack live and alert than to overwrite it with staler data.
    stale_days = _stale_days(newest_daily_ymd, date)
    if stale_days > MAX_STALE_DAYS:
        raise BarsPackError(
            f"pack too stale: newest daily bar {newest_daily_ymd or 'none'} is "
            f"~{stale_days}d behind the expected session (max {MAX_STALE_DAYS}d) — "
            f"worker bars.db daily warm has likely stalled; refusing to publish"
        )

    # One small delta file (not sharded — it's ~1MB). Same sanitized data, just
    # the tail of each series; a returning browser merges it (mergeDelta) and
    # re-stamps savedAt instead of re-pulling the full pack.
    delta_raw = json.dumps({"format": PACK_FORMAT, "tail": _DELTA_TAIL, "tickers": delta_tickers},
                           separators=(",", ":")).encode("utf-8")
    delta_gz = gzip.compress(delta_raw, compresslevel=_GZIP_LEVEL)
    delta_key = f"{_PREFIX}/{date}/delta.json.gz"
    shards[delta_key] = delta_gz

    # Hot shard — the ~100 most-opened names in ONE tiny gzipped file, so a
    # first-visit browser ingests just these eagerly (before the idle full pack).
    # Best-effort + additive: an empty hot payload (cold db) simply omits the
    # manifest 'hot' field and the client falls back to its origin-fetch warm.
    hot_meta = None
    try:
        hot_payload, hot_bars = _build_hot_payload(depth)
        if hot_payload:
            hot_raw = json.dumps({"format": PACK_FORMAT, "tickers": hot_payload},
                                 separators=(",", ":")).encode("utf-8")
            hot_gz = gzip.compress(hot_raw, compresslevel=_GZIP_LEVEL)
            hot_key = f"{_PREFIX}/{date}/hot.json.gz"
            shards[hot_key] = hot_gz
            hot_meta = {"name": hot_key, "bytes": len(hot_gz),
                        "tickers": len(hot_payload), "bars": hot_bars}
    except Exception:
        log.exception("[barspack] hot-shard build failed (non-fatal)")
        hot_meta = None

    # The sparklines: one file, best-effort. NOT one of `shards`: a shard that will not upload stops the publish, and a
    # sparkline never may (`publish` uploads it on its own and names it in the manifest only once it is there).
    spark = None
    try:
        if sparks:
            ymd = f"{newest_daily_ymd:08d}"
            spark_gz = gzip.compress(json.dumps(
                {"format": PACK_FORMAT, "asof": f"{ymd[:4]}-{ymd[4:6]}-{ymd[6:]}", "tickers": sparks},
                separators=(",", ":")).encode("utf-8"), compresslevel=_GZIP_LEVEL)
            spark_key = f"{_PREFIX}/{date}/spark.json.gz"
            spark = {"body": spark_gz,
                     "meta": {"name": spark_key, "bytes": len(spark_gz), "tickers": len(sparks)}}
    except Exception:
        log.exception("[barspack] sparkline file failed (non-fatal)")

    # Seed = a stable fingerprint of the exact ticker SET. When it changes (the
    # universe gained/lost names), the client forces a FULL re-ingest instead of
    # a delta — because the delta only maintains entries a browser already has and
    # would never seed a newly-added ticker (e.g. GRWG on the day it's added).
    seed = hashlib.md5(",".join(sorted(included)).encode()).hexdigest()[:12]

    manifest = {
        "version": date,
        "seed": seed,
        "built_at": int(time.time()) if _ET else 0,
        "format": PACK_FORMAT,
        "depth": {tf: depth for tf in _TFS},
        "num_shards": num_shards,
        "ticker_count": total_tickers,
        "bar_count": total_bars,
        "newest_session": newest_daily_ymd,   # YYYYMMDD of the pack's latest daily bar
        "shards": manifest_shards,
        # (2026-12-12) the tickers a browser's presence probe asks for by name (app barsPackClient._presenceSample):
        # PRESENCE_SAMPLE of the ones this pack built a D series for, sorted, so every browser asks the same keys
        "sample": sorted(presence)[:PRESENCE_SAMPLE],
        "delta": {"name": delta_key, "bytes": len(delta_gz),
                  "tail": _DELTA_TAIL, "tickers": len(delta_tickers)},
    }
    if hot_meta:
        manifest["hot"] = hot_meta
    return {"manifest": manifest, "shards": shards, "spark": spark}


def publish(built: dict) -> dict:
    """Upload a built pack's shards + latest.json to R2, then prune old versions.
    latest.json is written LAST so a reader never sees a manifest pointing at
    shards that aren't uploaded yet. Returns the manifest. Raises if R2 is
    unconfigured or a shard upload fails (so we don't publish a partial pack)."""
    from api.services import data_sync
    if not data_sync.credentials_ok():
        raise BarsPackError("R2 not configured — cannot publish pack")

    manifest = built["manifest"]
    shards = built["shards"]

    # Shards first; latest.json only after every shard is up.
    for key, gz in shards.items():
        if not data_sync.put_bytes(key, gz, "application/gzip"):
            raise BarsPackError(f"shard upload failed: {key}")

    spark = built.get("spark")
    if spark:
        try:
            if data_sync.put_bytes(spark["meta"]["name"], spark["body"], "application/gzip"):
                manifest["spark"] = spark["meta"]
        except Exception:
            log.exception("[barspack] sparkline upload failed (non-fatal)")

    body = json.dumps(manifest, separators=(",", ":")).encode("utf-8")
    if not data_sync.put_bytes(f"{_PREFIX}/latest.json", body, "application/json"):
        raise BarsPackError("manifest upload failed")

    try:
        _prune(_KEEP_VERSIONS, manifest["version"])
    except Exception:
        log.exception("[barspack] prune failed (non-fatal)")
    return manifest


def build_and_upload(depth: int = PACK_DEPTH, num_shards: int = NUM_SHARDS,
                     tickers: list[str] | None = None) -> dict:
    return publish(build(depth=depth, num_shards=num_shards, tickers=tickers, filled=_filled()))


def _is_date_folder(name: str) -> bool:
    try:
        datetime.strptime(name, "%Y-%m-%d")
        return True
    except (TypeError, ValueError):
        return False


def _prune(keep: int, current: str) -> None:
    """Delete all but the newest `keep` dated pack folders under barspack/.
    Best-effort; the `current` version is always retained."""
    from api.services import data_sync
    cl = data_sync._client()
    bkt = data_sync._bucket()
    if not cl or not bkt:
        return
    dates: set = set()
    resp = cl.list_objects_v2(Bucket=bkt, Prefix=f"{_PREFIX}/")
    for o in resp.get("Contents", []):
        parts = o["Key"].split("/")
        if len(parts) >= 3 and _is_date_folder(parts[1]):
            dates.add(parts[1])
    dates.add(current)
    to_delete = sorted(dates, reverse=True)[max(1, keep):]
    for d in to_delete:
        if d == current:
            continue
        sub = cl.list_objects_v2(Bucket=bkt, Prefix=f"{_PREFIX}/{d}/")
        for o in sub.get("Contents", []):
            try:
                cl.delete_object(Bucket=bkt, Key=o["Key"])
            except Exception:
                pass
    if to_delete:
        log.info("[barspack] pruned old versions: %s", ", ".join(to_delete))


# ── Once-per-ET-day marker (mirrors data_sync's base-day marker idiom) ────────
def _marker_path() -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), _MARKER_FILE)


def _read_marker() -> str | None:
    try:
        with open(_marker_path()) as f:
            return f.read().strip() or None
    except Exception:
        return None


def _write_marker(day: str) -> None:
    try:
        with open(_marker_path(), "w") as f:
            f.write(day)
    except Exception:
        pass


def _session_marker_path() -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), _SESSION_MARKER_FILE)


def _read_session_marker() -> int:
    """YYYYMMDD of the last published pack's newest daily session, or 0 if never
    published (a fresh worker → 0 → first complete session builds immediately)."""
    try:
        raw = open(_session_marker_path()).read().strip()
        if not raw:
            return (0, 0.0)
        if ":" in raw:
            s, r = raw.split(":", 1)
            return (int(s), float(r))
        # Legacy int-only marker (pre-coverage) → unknown coverage. Treat as 0.0 so a
        # same-session rebuild fires once the long tail has warmed past it.
        return (int(raw), 0.0)
    except Exception:
        return (0, 0.0)


def _write_session_marker(session_ymd: int, coverage: float = 0.0) -> None:
    try:
        with open(_session_marker_path(), "w") as f:
            f.write(f"{int(session_ymd)}:{float(coverage):.3f}")
    except Exception:
        pass


# Same-session rebuild control (2026-08-18): the pack should keep rebuilding as the
# prewarmer's long tail catches up — not stop at the first partial build. Rebuild
# while coverage < COMPREHENSIVE and it has measurably IMPROVED; stop once
# comprehensive so we don't spin the ~17s/40MB build forever.
_COMPREHENSIVE_RATIO = float(os.environ.get("BARSPACK_COMPREHENSIVE_RATIO", "0.9"))
_COVERAGE_IMPROVE_MIN = float(os.environ.get("BARSPACK_COVERAGE_IMPROVE_MIN", "0.03"))


def _daily_coverage_ratio(sample: int = 150) -> float:
    """Fraction of a broad, evenly-spread universe sample whose STORED daily bar is
    at/after the last complete session. Cheap (get_last_ts only — no build), so it
    can gate whether an expensive same-session rebuild is worth doing. On any error
    returns 1.0 (treat as comprehensive → do NOT spin rebuilds)."""
    try:
        from api.services import bars_sqlite
        uni = _universe()
        target = _last_complete_session_ymd()
        if not uni or target is None:
            return 1.0
        step = max(1, len(uni) // sample)
        samp = uni[::step][:sample]
        if not samp:
            return 1.0
        fresh = 0
        for s in samp:
            try:
                ts = bars_sqlite.get_last_ts(s, "D")
                if ts and int(ts) >= target:
                    fresh += 1
            except Exception:
                pass
        return fresh / len(samp)
    except Exception:
        return 1.0


def _is_trading_day(d: datetime) -> bool:
    if d.weekday() >= 5:
        return False
    try:
        from api.services.bars_fetch import _is_nyse_holiday
        return not _is_nyse_holiday(int(d.strftime("%Y%m%d")))
    except Exception:
        return True  # holiday calendar unavailable → treat weekdays as trading


def _prior_trading_session_ymd(d: datetime) -> int:
    """YYYYMMDD of the most recent trading day STRICTLY BEFORE d's date."""
    x = d - timedelta(days=1)
    for _ in range(14):
        if _is_trading_day(x):
            return int(x.strftime("%Y%m%d"))
        x -= timedelta(days=1)
    return int(x.strftime("%Y%m%d"))


# 16:30 ET — past the 4pm close plus provider finalization. Only after this do we
# treat today's daily bar as COMPLETE and safe to bake into the pack; building
# before it would freeze a partial mid-session bar into every browser's cache.
_SESSION_COMPLETE_MIN = _int_env("BARSPACK_SESSION_COMPLETE_MIN", 16 * 60 + 30)


def _last_complete_session_ymd(now: datetime | None = None) -> int | None:
    """YYYYMMDD of the most recent COMPLETE daily session — today once it has closed
    (a trading day at/after 16:30 ET), else the prior trading session (weekend,
    holiday, or a weekday still before the close). Returns None ONLY when there is
    no tz (local/test without _ET) so scheduling never runs off a bare UTC clock.

    Pure + injectable so the build cadence is unit-testable without wall-clock."""
    if now is None:
        if not _ET:
            return None
        now = datetime.now(_ET)
    if _is_trading_day(now) and (now.hour * 60 + now.minute) >= _SESSION_COMPLETE_MIN:
        return int(now.strftime("%Y%m%d"))   # today's session has closed
    return _prior_trading_session_ymd(now)   # mid-session / weekend / holiday → prior


def status() -> dict:
    """Diagnostics for the worker health surface."""
    m_sess, m_ratio = _read_session_marker()
    return {
        "enabled": os.environ.get("BARSPACK_ENABLED", "0") == "1",
        "last_built_day": _read_marker(),
        "published_session": m_sess,
        "published_coverage": round(m_ratio, 3),
        "target_session": _last_complete_session_ymd(),
        "should_build_now": _should_build_now(),
        "depth": PACK_DEPTH,
        "num_shards": NUM_SHARDS,
    }


def _safe_to_build(now: datetime) -> bool:
    """True only when today's daily bar can't be mid-session partial: a trading day
    AT/AFTER the close (>= _SESSION_COMPLETE_MIN), or any non-trading day (the last
    session already closed). Building mid-session would freeze a partial today bar
    into every browser's cache — this is the hard guard against that."""
    if not _is_trading_day(now):
        return True
    return (now.hour * 60 + now.minute) >= _SESSION_COMPLETE_MIN


def _should_build_now(now: datetime | None = None) -> bool:
    """Rebuild whenever a newer CLOSED session exists than the last published pack
    carried — i.e. right after each 4pm close (so evening/overnight/pre-market
    scanning is instant, not just intraday), and as a self-heal if the pack ever
    fell behind. Never builds mid-session (partial-bar guard). The session marker
    (last published newest-daily-YYYYMMDD) replaces the old once-per-ET-day marker,
    so a stale or failed publish naturally retries until it lands fresh."""
    if now is None:
        if not _ET:
            return False
        now = datetime.now(_ET)
    if not _safe_to_build(now):
        return False
    sess = _last_complete_session_ymd(now)
    if sess is None:
        return False
    m_sess, m_ratio = _read_session_marker()
    if sess > m_sess:
        return True   # a newer CLOSED session exists → always rebuild
    if sess == m_sess and m_ratio < _COMPREHENSIVE_RATIO:
        # Same session, not yet comprehensive → rebuild ONLY if the long tail has
        # measurably caught up since we last published (so we don't spin a 40MB
        # build every poll for a marginal gain, and we stop once comprehensive).
        return _daily_coverage_ratio() >= m_ratio + _COVERAGE_IMPROVE_MIN
    return False


def _loop() -> None:
    time.sleep(_BOOT_DELAY)
    while True:
        try:
            from api.services import data_sync
            if not data_sync.credentials_ok():
                pass  # R2 not configured on this pod — nothing to do
            elif _should_build_now():
                today = _et_today()
                m = build_and_upload()
                _write_marker(today)
                # Mark the session we PUBLISHED + its daily coverage. Coverage gates
                # SAME-SESSION rebuilds: if the prewarmer's long tail catches up after
                # a partial build, the next poll rebuilds to fuller coverage instead
                # of waiting for tomorrow. A newer session always rebuilds regardless.
                cov = _daily_coverage_ratio()
                _write_session_marker(m.get("newest_session") or 0, cov)
                log.info(
                    "[barspack] published %s (session %s, coverage %.0f%%): "
                    "%d tickers, %d bars, %d shards",
                    today, m.get("newest_session"), cov * 100, m["ticker_count"],
                    m["bar_count"], len(m["shards"]),
                )
        except BarsPackError as e:
            log.warning("[barspack] not published: %s", e)
        except Exception:
            log.exception("[barspack] build failed (non-fatal)")
        time.sleep(_SLEEP_SECONDS)


def start_barspack_builder() -> None:
    """Start the daily pack builder on the worker. No-op unless BARSPACK_ENABLED=1."""
    if os.environ.get("BARSPACK_ENABLED", "0") != "1":
        return
    threading.Thread(target=_loop, daemon=True, name="barspack-builder").start()
    log.info("[barspack] builder thread started (depth=%d, shards=%d)", PACK_DEPTH, NUM_SHARDS)
