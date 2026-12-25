"""
Rich ticker search index (web-owned) — powers the /charts Symbol Search modal.

The old search matched ticker STRINGS against a bare 3,742-symbol list
(`cap_universe.json`) with no names/types, so "AAPL" returned only AAPL — never
the leveraged/inverse products whose NAME contains "AAPL" (AAPU = "Direxion Daily
AAPL Bull 2X"), because those aren't even in that list.

This builds a name-bearing index from Massive's /v3/reference/tickers feed (the
same feed `ticker_types` uses) — every US symbol with its name, asset type and
primary exchange, INCLUDING ETFs/ETNs and leveraged/inverse products — plus our
own extras ($IDX: themes, breadth pseudo-tickers, prebuilt ETFs). The search then
ranks across BOTH symbol and name, so "AAPL" surfaces AAPL first and then every
product that references it.

Design:
  • In-memory list of light dicts + a by-symbol map; substring scan over ~15K rows
    is sub-10ms, comfortably under the client's 150ms debounce.
  • Disk snapshot at <DATA_DIR>/ticker_search_index.json so restarts are instant.
  • Background build on startup (skipped if the snapshot is fresh) + a daily rebuild.
  • Best-effort everywhere — a build failure keeps the prior index (or the bare
    cap_universe fallback in the router); it never raises onto the request path.
"""
from api.services import bars_cpu_pin as _cpu_pin  # spawned threads leave the serving CPU (census)
import json
import logging
import os
import re
import threading
import time

logger = logging.getLogger(__name__)

# ── Dot/hyphen share-class identity (Seam 16) ───────────────────────────────
#
# Massive's own /v3/reference/tickers feed returns class-share tickers in DOT
# notation ('BRK.B'), but this codebase's canonical form is HYPHEN ('BRK-B')
# everywhere else (cap_universe.json, FMP, yfinance, Watchlists, Journal --
# massive.py::to_polygon_symbol()'s own docstring: "storage/cache keys ...
# keep the canonical hyphen form"). Without re-keying, cap_universe's
# 'BRK-B' and Massive's own 'BRK.B' union onto TWO DIFFERENT dict keys in
# `_collect_rows()` for one real instrument -- entity_master_seed.py's
# `_massive_reference_rows()` already hit and fixed this EXACT defect at
# Entity Master's own seeding time (Checkpoint 6: "confirmed on real data:
# 13 of cap_universe's 14 hyphenated symbols had a live Massive dot-form
# row and were double-entitied this way"). This index independently sources
# from the same `massive.list_reference_tickers()` feed and never received
# the same fix, so it still carries the duplicate: a rich, well-named row
# keyed 'BRK.B' (whose entity_id resolves to None -- Entity Master's alias
# table only has the hyphen spelling) sitting alongside a blank,
# cap_universe-sourced 'BRK-B' row that DOES resolve. `_canonical_massive_
# ticker` mirrors that already-validated re-keying verbatim so the two
# sources coalesce onto the one canonical key here too, exactly as they
# already do in Entity Master.
def _canonical_massive_ticker(raw: str) -> str:
    return raw.replace(".", "-") if "." in raw else raw


# The query-side half: a member typing the literal dot spelling ('BRK.B')
# must still find the now-single, canonically-hyphenated row. Narrowly
# scoped to the real share-class shape (a short alpha root, a literal dot,
# then 1-2 letters -- matching every real example in cap_universe.json:
# BRK-A/BRK-B, BF-A/BF-B, CRD-A/CRD-B, AKO-A/AKO-B, HEI-A, MOG-A, CWEN-A,
# UHAL-B, PBR-A, NWAX-U) so an unrelated query containing a period is never
# silently reinterpreted (Seam 16 authorization's explicit dot/hyphen safety
# requirement -- this is NOT a blanket "every dot == every hyphen" rule).
_SHARE_CLASS_DOT_RE = re.compile(r"^([A-Z]{1,5})\.([A-Z]{1,2})$")


def _share_class_alias(q: str) -> str | None:
    m = _SHARE_CLASS_DOT_RE.match(q)
    return f"{m.group(1)}-{m.group(2)}" if m else None

_DATA_DIR = os.environ.get("DATA_DIR", "/data")
_SNAP_PATH = os.environ.get(
    "TICKER_SEARCH_INDEX_PATH", os.path.join(_DATA_DIR, "ticker_search_index.json")
)
_REFRESH_TTL = int(os.environ.get("TICKER_SEARCH_INDEX_TTL", str(26 * 3600)))  # 26h

# Massive/Polygon primary_exchange MIC → friendly label for the row's right side.
_MIC_TO_EXCHANGE = {
    "XNAS": "NASDAQ", "XNGS": "NASDAQ", "XNCM": "NASDAQ", "XNMS": "NASDAQ",
    "XNYS": "NYSE", "ARCX": "NYSE Arca", "XASE": "NYSE American", "AMEX": "NYSE American",
    "BATS": "CBOE", "BATO": "CBOE", "XCBO": "CBOE", "C2OX": "CBOE",
    "IEXG": "IEX", "OTCM": "OTC", "PSGM": "OTC", "OTCB": "OTC", "OOTC": "OTC",
}

# asset_type buckets used by the category chips. THEME/BREADTH/DELISTED are added
# by the extras merge + the router; STOCK/ETF/INDEX come from Massive's classifier.
_TYPE_LABEL = {
    "STOCK": "stock", "ETF": "etf", "INDEX": "index",
    "THEME": "theme", "BREADTH": "breadth", "OTHER": "stock",
}

# ── State ────────────────────────────────────────────────────────────────────
_LOCK = threading.RLock()
_INDEX: list[dict] = []       # [{sym, name, name_lc, type, exch}]
_BY_SYM: dict[str, dict] = {}
_BUILT_AT: float = 0.0
_BUILDING = False
#: (2026-11-28) the snapshot layout: 2 = rows carry Massive's RAW type ("mt": CS, ADRC, PFD, WARRANT, ...). A snapshot of
#: an older layout is loaded for search at once but counts as stale, so the pod rebuilds it (and `common_stocks` is empty
#: until that build lands: never a guess from the normalised "stock" label, which also covers units, warrants, rights
#: and preferreds).
SNAPSHOT_V = 2
_SNAP_V = 0
#: Massive's raw types of an operating company's common share (the breadth universe's population,
#: breadth_server_universe.TYPES)
COMMON_TYPES = frozenset({"CS", "ADRC"})


def _friendly_exchange(mic: str) -> str:
    if not mic:
        return ""
    return _MIC_TO_EXCHANGE.get(mic.upper().strip(), mic.upper().strip())


def _priority(row: dict) -> int:
    """Tie-breaker within a match rank: prefer real equities/ETFs, then shorter
    symbols (usually the primary listing), then alphabetical."""
    t = row.get("type")
    tp = 0 if t in ("stock", "etf") else (1 if t == "index" else 2)
    return tp * 100 + len(row.get("sym", ""))


# ── Liquidity tie-break (terminal live audit L6, 2026-10-05) ────────────────────
# Measured on production: "NV" answered NVA NVC NVD NVG NVO NVR and NVDA came 16th;
# "TS", "AA", "MS", "AM" lost TSLA, AAPL, MSFT, AMZN the same way, because inside
# one match rank the only tie-break was type, then symbol LENGTH, then A-Z. Every
# search box in the app (palette, chart symbol search, terminal) read that order.
#
# ⭐ The signal is one we already hold: 20-session average dollar volume from the
# local bars.db (`bars_sqlite.avg_dollar_volume_bulk`, the same metric the prewarmer
# ranks by). It is computed OFF the request path, when the index (re)builds, and kept
# in memory. Until it exists — or if bars.db is unreadable — ranking is exactly the
# old one, so this can never be the reason a search fails.
#
# ⛔ It only reorders rows INSIDE a match rank: an exact symbol still beats a busier
# prefix match, and a symbol match still beats a name match.
_LIQ: dict[str, float] = {}
_LIQ_AT = 0.0


def _liquidity_enabled() -> bool:
    return os.environ.get("TICKER_SEARCH_RANK_BY_DOLLAR_VOLUME", "1") == "1"


def refresh_liquidity() -> int:
    """Recompute the dollar-volume map from bars.db. Returns how many symbols it covers;
    0 (and the previous map kept) on any failure."""
    global _LIQ, _LIQ_AT
    if not _liquidity_enabled():
        return 0
    from datetime import datetime as _dt, timedelta as _td
    from zoneinfo import ZoneInfo as _ZI
    now = _dt.now(_ZI("America/New_York"))
    try:
        from api.services import bars_sqlite as _bsq
        before = int((now + _td(days=1)).strftime("%Y%m%d"))
        floor = int((now - _td(days=90)).strftime("%Y%m%d"))
        dv = _bsq.avg_dollar_volume_bulk(20, before, floor) or {}
    except Exception as e:  # noqa: BLE001 -- a ranking aid never breaks search
        logger.warning("[ticker_search_index] liquidity refresh failed: %s", e)
        dv = {}
    # Live check 2026-10-05: bars.db holds the app's own universe, so the large foreign
    # listings a member types (NVO, TSM, NVS) had no dollar volume and sorted behind NVA /
    # TSI. The whole-market grouped daily bars fill ONLY the symbols bars.db lacks, from the
    # last few settled sessions (settled days are cached to disk by massive, so this is one
    # read per new session). bars.db stays the authority wherever it has a number.
    try:
        extra = _grouped_dollar_volume(now.date()) if _grouped_enabled() else {}
    except Exception as e:  # noqa: BLE001
        logger.warning("[ticker_search_index] grouped dollar volume failed: %s", e)
        extra = {}
    for k, v in extra.items():
        dv.setdefault(k, v)
    if dv:
        with _LOCK:
            _LIQ = {str(k).upper(): float(v) for k, v in dv.items()}
            _LIQ_AT = time.time()
        _persist_liquidity(_LIQ, _LIQ_AT)
    logger.info("[ticker_search_index] liquidity map: %d symbols", len(dv))
    return len(dv)


#: How long to wait before asking bars.db again. On the web pod bars.db arrives from
#: the R2 snapshot pull AFTER this thread starts (USE_REMOTE_BARS=1), so the first read
#: at boot finds nothing; an empty answer is retried soon, a good one refreshed rarely.
_LIQ_RETRY_EMPTY_S = 300
_LIQ_REFRESH_S = 6 * 3600


# ⭐ THE FOLLOWERS SEARCH TOO (2026-12-01, measured on production): /api/ticker-search ran only on web's GIL-bound
# leader, p50 1,000 ms / p95 10,000 ms there (14:00-17:40Z settled minutes) for a ~15K-row scan that takes under 10 ms
# alone. A follower answers it from the same index: the leader's disk snapshot (written on every build) and this ranking
# map, which the leader now also keeps on the volume. `follower_sync` re-reads either file when it changes, at most every
# FOLLOWER_SYNC_S. Only the leader computes or writes them.
LIQ_FILE = "ticker_search_liquidity.json"
FOLLOWER_SYNC_S = 5.0
_FOLLOWER_SEEN: dict = {}


def _liq_path():
    base = os.environ.get("DATA_DIR")
    if not base:
        if os.environ.get("PYTEST_CURRENT_TEST"):
            return None              # this PC has a real C:/data: a test names its own DATA_DIR
        base = "/data"
    return os.path.join(base, LIQ_FILE)


def _persist_liquidity(liq: dict, at: float) -> None:
    p = _liq_path()
    if not p:
        return
    try:
        tmp = f"{p}.{os.getpid()}.tmp"
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump({"at": at, "liq": liq}, fh, separators=(",", ":"))
        os.replace(tmp, p)
    except Exception as e:  # noqa: BLE001 - a ranking aid never breaks search
        logger.warning("[ticker_search_index] liquidity snapshot write failed: %s", e)


def _mtime(p) -> float:
    try:
        return os.path.getmtime(p) if p else 0.0
    except OSError:
        return 0.0


def follower_sync(force: bool = False) -> None:
    """A follower's index: the leader's snapshot and ranking map from the volume, re-read when they change. Never
    raises; nothing is computed, fetched or written here."""
    global _LIQ, _LIQ_AT
    try:
        now = time.monotonic()
        if not force and now - _FOLLOWER_SEEN.get("checked", -1e9) < FOLLOWER_SYNC_S:
            return
        _FOLLOWER_SEEN["checked"] = now
        m = _mtime(_SNAP_PATH)
        if m and m != _FOLLOWER_SEEN.get("snap"):
            if _load_snapshot():
                _FOLLOWER_SEEN["snap"] = m
        lp = _liq_path()
        lm = _mtime(lp)
        if lm and lm != _FOLLOWER_SEEN.get("liq"):
            with open(lp, encoding="utf-8") as fh:
                doc = json.load(fh)
            liq = doc.get("liq") if isinstance(doc, dict) else None
            if isinstance(liq, dict):
                with _LOCK:
                    _LIQ = {str(k).upper(): float(v) for k, v in liq.items()}
                    _LIQ_AT = float(doc.get("at") or 0.0)
                _FOLLOWER_SEEN["liq"] = lm
    except Exception as e:  # noqa: BLE001
        logger.debug("[ticker_search_index] follower sync failed: %s", e)



# Lane Q 2026-12-20: the web lifespan sets this to boot_pace's member hold (off unless BOOT_HOLD_WARMERS), so
# this module never imports boot_pace and bars-api, which runs it too, keeps it unset.
_before_start = None

def _liquidity_loop(sleep=time.sleep) -> None:
    if _before_start is not None:
        try:
            _before_start()
        except Exception:  # noqa: BLE001
            pass
    while True:
        try:
            n = refresh_liquidity()
        except Exception:  # noqa: BLE001 -- refresh_liquidity already never raises
            n = 0
        sleep(_LIQ_REFRESH_S if n else _LIQ_RETRY_EMPTY_S)


_GROUPED_SESSIONS = 5


def _grouped_enabled() -> bool:
    return os.environ.get("TICKER_SEARCH_GROUPED_DOLLAR_VOLUME", "1") == "1"


def _grouped_dollar_volume(today, sessions: int = _GROUPED_SESSIONS, fetch=None) -> dict:
    """{TICKER: average close*volume} over the last `sessions` settled sessions before
    `today`, from the whole-market grouped daily bars. Non-trading days answer {} and are
    skipped; at most sessions*2+4 calendar days are asked."""
    from datetime import timedelta as _td
    if fetch is None:
        from api.services import massive
        fetch = massive.get_grouped_daily_ohlcv
    sums: dict[str, float] = {}
    counts: dict[str, int] = {}
    got, d = 0, today
    for _ in range(sessions * 2 + 4):
        d = d - _td(days=1)
        if d.weekday() >= 5:
            continue
        rows = fetch(d.isoformat()) or {}
        if not rows:
            continue
        got += 1
        for sym, r in rows.items():
            c, v = (r or {}).get("c"), (r or {}).get("v")
            if c and v and c > 0 and v > 0:
                k = str(sym).upper()
                sums[k] = sums.get(k, 0.0) + float(c) * float(v)
                counts[k] = counts.get(k, 0) + 1
        if got >= sessions:
            break
    return {k: sums[k] / counts[k] for k in sums}


# ── Symbols search must not offer (L9 audit, 2026-12-19) ─────────────────────────
# Measured on production (build 20261219T1041Z): 389 searchable symbols had no current daily bar. Read against Massive's
# whole reference and 20 sessions of its grouped daily, they are TWO different things:
#
#   377 are LIVE securities the app serves no bars for: preferred series, structured products and rights, which the
#   vendor spells with a lowercase marker (`ABRpD`, `FpC`, `AIIAr`). Since 2026-11-18 every whole-market reader skips
#   such a ticker (api/services/vendor_symbols.py: it has no app key), and a per-ticker ask of the upper-cased spelling
#   (`ABRPD`) answers nothing, so the chart is a two-bar stub from 11-17 or empty. Upper-casing also COLLIDES: `BCpC`
#   (Brunswick's preferred C) overwrote Balchem's `BCPC` row here and `TpC` overwrote Tutor Perini's `TPC`, so both
#   companies carried a preferred's name and type and were missing from the common-share list. Rule 1 keeps every
#   vendor-marked listing out of the index (switch TICKER_SEARCH_SKIP_VENDOR_MARKED, on; 0 = the old rows).
#
#   The rest, and 70+ more L9 did not file as dead (EQR, KVUE, QRVO, WBD, AVB, ...), are DELISTED: rule 2
#   (`dead_symbols`). A symbol is dead when tonight's whole reference (`fresh_reference`) lists it as delisted, lists it
#   active in NO market and as no index name, AND the whole-market grouped daily shows no print of it in the last
#   DEAD_PRINT_SESSIONS settled sessions. Either signal alone is not enough: the reference can lag a delisting by days,
#   and a thin listing can go sessions without a print. A dead symbol STAYS in the index (`contains`, the bars carry
#   check and direct entry are unchanged) and an exact-symbol search still answers it; it is only not suggested (prefix,
#   contains and name matches, and the browser's keystroke lists). Switch TICKER_SEARCH_HIDE_DEAD: unset = DRY (decided
#   and logged, nothing hidden), 1 = hidden, 0 = not decided at all (no reference read).
def _skip_vendor_marked() -> bool:
    return os.environ.get("TICKER_SEARCH_SKIP_VENDOR_MARKED", "1").strip() != "0"


DEAD_ENV = "TICKER_SEARCH_HIDE_DEAD"
DEAD_PRINT_SESSIONS = 10


def dead_mode() -> str:
    """'hide' (TICKER_SEARCH_HIDE_DEAD=1), 'off' (=0) or 'dry' (unset or anything else: decided and logged only)."""
    v = os.environ.get("TICKER_SEARCH_HIDE_DEAD", "").strip().lower()
    return "hide" if v in ("1", "hide") else ("off" if v in ("0", "off") else "dry")


def dead_print_sessions() -> int:
    try:
        n = int(os.environ.get("TICKER_SEARCH_DEAD_SESSIONS", str(DEAD_PRINT_SESSIONS)))
    except ValueError:
        return DEAD_PRINT_SESSIONS
    return max(3, n)


def recent_prints(today, sessions: int, fetch=None):
    """The app symbols (`reference_symbol` keys) with a print in the whole-market grouped daily of the last `sessions`
    sessions before `today`, or None when fewer than `sessions` sessions could be read in sessions*2+6 weekdays-or-not
    (a failed read answers {} like a holiday: too few answers means no decision, never "nothing printed")."""
    from datetime import timedelta as _td
    if fetch is None:
        from api.services import massive
        fetch = massive.get_grouped_daily_ohlcv
    out: set = set()
    got, d = 0, today
    for _ in range(sessions * 2 + 6):
        d = d - _td(days=1)
        if d.weekday() >= 5:
            continue
        rows = fetch(d.isoformat()) or {}
        if not rows:
            continue
        got += 1
        out.update(reference_symbol(k) for k in rows)
        if got >= sessions:
            return out
    return None


def dead_symbols(candidates, reference, printed) -> set:
    """Rule 2: the candidates `reference` (a `fresh_reference` answer) lists as delisted, active in no market and as no
    index name, that have no print in `printed` (a `recent_prints` answer). An unread reference or print set (None)
    decides nothing: an empty set."""
    if not reference or printed is None:
        return set()
    active, inactive = reference.get("active") or set(), reference.get("inactive") or set()
    index_names = {s for s, _r in (reference.get("indices") or [])}
    return {s for s in candidates
            if s in inactive and s not in active and s not in index_names and s not in printed}


_DEAD: frozenset = frozenset()
_SNAP_RULES = False


def _decide_dead(candidates, today=None, reference=None, printed=None) -> frozenset:
    """Rule 2 at build time: the dead set and ONE log line naming the count, the mode and a sample. Never raises: any
    failure is an empty set (nothing hidden)."""
    mode = dead_mode()
    if mode == "off":
        return frozenset()
    try:
        if today is None:
            from datetime import datetime as _dt
            from zoneinfo import ZoneInfo as _ZI
            today = _dt.now(_ZI("America/New_York")).date()
        n = dead_print_sessions()
        ref = reference if reference is not None else fresh_reference()
        prt = printed if printed is not None else (recent_prints(today, n) if ref else None)
        if not ref or prt is None:
            logger.warning("[ticker_search_index] dead symbols: not decided (%s unread); nothing hidden",
                           "reference" if not ref else "grouped daily")
            return frozenset()
        dead = frozenset(dead_symbols(candidates, ref, prt))
    except Exception as e:  # noqa: BLE001 -- a search aid never breaks the build
        logger.warning("[ticker_search_index] dead symbols: not decided (%s); nothing hidden", e)
        return frozenset()
    logger.info("[ticker_search_index] dead symbols: %d of %d (delisted, active nowhere, no print in %d sessions) %s; "
                "e.g. %s", len(dead), len(candidates), n,
                "HIDDEN from suggestions" if mode == "hide" else f"DRY: still offered ({DEAD_ENV}=1 hides)",
                ",".join(sorted(dead)[:12]))
    return dead


def hidden() -> frozenset:
    """The symbols search does not suggest right now: the build's dead set when TICKER_SEARCH_HIDE_DEAD=1, else none."""
    return _DEAD if dead_mode() == "hide" else frozenset()


def _sort_key(rank: int, row: dict, liq: dict) -> tuple:
    t = row.get("type")
    tp = 0 if t in ("stock", "etf") else (1 if t == "index" else 2)
    sym = row.get("sym", "")
    return (rank, tp, -float(liq.get(sym, 0.0)), len(sym), sym)


# ── Build ────────────────────────────────────────────────────────────────────
def reference_symbol(raw) -> str:
    """A reference row's ticker as this index keys it: upper case, the market prefix (`I:` index, `X:` crypto, `C:` fx)
    dropped, a dot spelling re-keyed to the hyphen (`_canonical_massive_ticker`). '' for none."""
    sym = str(raw or "").strip().upper()
    if len(sym) > 2 and sym[1] == ":" and sym[0] in "IXC":
        sym = sym[2:]
    return _canonical_massive_ticker(sym)


def reference_index_rows(rows=None):
    """(2026-12-08) The INDEX rows of the search universe: `(symbol, reference row)` for every active row of Massive's
    market='indices' reference (`rows`: a listing the caller already holds), keyed as this index keys it
    (`reference_symbol`). ONE source: `_collect_rows` makes the index rows a member can type from it, and the device
    seed's no_provider_data list takes its candidates from it (`fresh_reference`)."""
    if rows is None:
        from api.services import massive
        rows = massive.list_reference_tickers(active=True, market="indices")
    for r in rows:
        sym = reference_symbol(r.get("ticker"))
        if sym:
            yield sym, r


#: (2026-12-08) The listings an index name must be ABSENT from to be an index name only: every other active market a
#: member's symbol can live in, and the inactive (delisted) stock and OTC listings (a name that was a security).
_OTHER_LISTINGS = (("stocks", True), ("otc", True), ("crypto", True), ("fx", True), ("stocks", False), ("otc", False))


def fresh_reference(fetch=None):
    """(2026-12-08) The reference data the device seed's STRUCTURAL claims rest on, read whole and NOW (never a cached or
    partial listing): `{"indices": [(symbol, row)], "active": set, "inactive": set}` (symbols as `reference_symbol`
    keys them), or None when any listing cannot be read whole (`massive.list_reference_tickers_complete`), or the index,
    stock or OTC listing is empty. None: no index list tonight, and no all-session claim of any kind."""
    if fetch is None:
        from api.services import massive
        fetch = massive.list_reference_tickers_complete
    idx = fetch("indices", True)
    if not idx:
        return None
    sets = {"active": set(), "inactive": set()}
    for market, active in _OTHER_LISTINGS:
        rows = fetch(market, active)
        if rows is None or (not rows and market in ("stocks", "otc") and active):
            return None
        for r in rows:
            sym = reference_symbol(r.get("ticker"))
            if sym:
                sets["active" if active else "inactive"].add(sym)
    return {"indices": list(reference_index_rows(idx)), **sets}


def _collect_rows() -> list[dict]:
    """Pull the reference universe from Massive + merge our own extras. Returns a
    deduped list of {sym, name, type, exch, entity_id, ...}. Best-effort; partial
    data is fine.

    Entity Master compatibility integration (Checkpoint 6, entity-master-spec.md
    §2.2): ADDITIVE ONLY. Every row keeps exactly the same {sym, name, type, exch}
    shape it always had, plus new fields appended — never removed, renamed, or
    reordered. `search()`'s ranking algorithm (below) is untouched. A caller that
    ignores the new fields behaves exactly as before this change."""
    from api.services import massive
    from api import ticker_types

    out: dict[str, dict] = {}

    def _put(sym, name, asset_type, exch, *, overwrite_ok=True, ref: dict | None = None):
        # Seam 16: re-key any dot-containing ticker (Massive's own class-
        # share spelling) to this codebase's canonical hyphen form BEFORE it
        # becomes a dict key -- a no-op for every already-hyphenated or
        # plain ticker (cap_universe's own rows never contain a literal
        # "."), so this affects only the two Massive-sourced call sites in
        # practice. See `_canonical_massive_ticker`'s own docstring for why.
        sym = _canonical_massive_ticker((sym or "").strip().upper())
        if not sym:
            return
        prev = out.get(sym)
        if prev is not None and not overwrite_ok:
            # keep the better-typed / named existing row
            if prev.get("name") and not name:
                return
        ref = ref or {}
        out[sym] = {
            "sym": sym,
            "name": (name or "").strip(),
            "type": _TYPE_LABEL.get(asset_type, "stock"),
            "exch": exch or (prev or {}).get("exch", ""),
            # Massive's raw type code (None for a row no reference answer typed: the cap_universe fallback)
            "mt": (str(ref.get("type") or "").strip().upper() or None) if ref else (prev or {}).get("mt"),
            # Retained (spec §2.2), not yet exposed through search()'s public
            # row shape below — available for a future consumer (S4, an
            # entity-detail endpoint) without a second Massive fetch.
            "composite_figi": ref.get("composite_figi") or (prev or {}).get("composite_figi"),
            "share_class_figi": ref.get("share_class_figi") or (prev or {}).get("share_class_figi"),
            "cik": ref.get("cik") or (prev or {}).get("cik"),
            "list_date": ref.get("list_date") or (prev or {}).get("list_date"),
            "delisted_utc": ref.get("delisted_utc") or (prev or {}).get("delisted_utc"),
        }

    # 1) Stocks + ETFs (market='stocks': CS/ETF/ETN/ADRC/…)
    try:
        from api.services.vendor_symbols import marked as _marked
        skip_marked, n_marked = _skip_vendor_marked(), 0
        for r in massive.list_reference_tickers(active=True, market="stocks"):
            raw = (r.get("ticker") or "").strip()
            if _marked(raw):
                # rule 1 (see `dead_symbols`' block): a lowercase-marked listing has no app key and no bars here, and
                # its upper case can name another company (`BCpC` is not Balchem's `BCPC`)
                n_marked += 1
                if skip_marked:
                    continue
            sym = raw.upper()
            if not sym or sym.startswith("I:"):
                continue
            at = ticker_types.normalize_type((r.get("type") or ""), "stocks")
            _put(sym, r.get("name"), at, _friendly_exchange(r.get("primary_exchange")), ref=r)
        logger.info("[ticker_search_index] vendor-marked listings %s: %d (preferred series, rights: no app key, no bars)",
                    "skipped" if skip_marked else "KEPT (TICKER_SEARCH_SKIP_VENDOR_MARKED=0)", n_marked)
    except Exception as e:
        logger.warning("[ticker_search_index] stocks fetch failed: %s", e)

    # 2) Indices (market='indices' — the query itself is the classifier)
    try:
        for sym, r in reference_index_rows():
            _put(sym, r.get("name"), "INDEX", "Index", ref=r)
    except Exception as e:
        logger.warning("[ticker_search_index] indices fetch failed: %s", e)

    # 3) cap_universe equities missing a reference row (keeps prefix search whole for
    #    any symbol we chart but Massive's active feed didn't return). Breadth
    #    pseudo-tickers + delisted names are merged by the ROUTER (proven paths).
    try:
        from api.services import cap_universe
        for sym in cap_universe.symbols():
            if sym not in out:
                _put(sym, "", "STOCK", "")
    except Exception as e:
        logger.warning("[ticker_search_index] cap_universe merge failed: %s", e)

    # 4) entity_id per row (Checkpoint 6) — resolved from Entity Master, NOT a
    # new Massive call. Best-effort: entity_master.api.resolve() never raises
    # by its own contract, but this is wrapped anyway to match this file's
    # existing "a build failure keeps the prior index" discipline — Entity
    # Master being unseeded, unavailable, or mid-migration must never blank
    # the search index. `as_of=None` = "now", the cache-backed O(1) path
    # (spec §8.3), so this costs one cache load + N dict lookups, not N
    # SQLite queries.
    try:
        from api.services.entity_master import api as _em_api
        for row in out.values():
            try:
                r = _em_api.resolve(row["sym"])
                row["entity_id"] = r.entity.entity_id if r.status == "resolved" else None
            except Exception:
                row["entity_id"] = None
    except Exception as e:
        logger.warning("[ticker_search_index] entity_id resolution unavailable: %s", e)
        for row in out.values():
            row.setdefault("entity_id", None)

    return list(out.values())


def build_index() -> int:
    """(Re)build the in-memory index + write the disk snapshot. Returns row count.
    Serialized — concurrent callers coalesce onto the first build."""
    global _INDEX, _BY_SYM, _BUILT_AT, _BUILDING, _SNAP_V, _DEAD
    with _LOCK:
        if _BUILDING:
            return len(_INDEX)
        _BUILDING = True
    try:
        rows = _collect_rows()
        if not rows:
            logger.warning("[ticker_search_index] build produced 0 rows — keeping prior")
            return len(_INDEX)
        for r in rows:
            r["name_lc"] = r["name"].lower()
        rows.sort(key=lambda r: r["sym"])
        by_sym = {r["sym"]: r for r in rows}
        dead = _decide_dead(set(by_sym))      # rule 2, decided off the lock (it reads the vendor)
        with _LOCK:
            _INDEX = rows
            _BY_SYM = by_sym
            _BUILT_AT = time.time()
            _SNAP_V = SNAPSHOT_V
            _DEAD = dead
        try:
            tmp = _SNAP_PATH + ".tmp"
            with open(tmp, "w", encoding="utf-8") as fh:
                json.dump({"built_at": _BUILT_AT, "v": SNAPSHOT_V, "dead": sorted(dead),
                           "rows": [{"s": r["sym"], "n": r["name"], "t": r["type"],
                                     "e": r["exch"], "eid": r.get("entity_id"), "mt": r.get("mt")} for r in rows]},
                          fh, separators=(",", ":"))
            os.replace(tmp, _SNAP_PATH)
        except Exception as e:
            logger.warning("[ticker_search_index] snapshot write failed: %s", e)
        logger.info("[ticker_search_index] built %d rows", len(rows))
        return len(rows)
    finally:
        with _LOCK:
            _BUILDING = False


def _load_snapshot() -> bool:
    global _INDEX, _BY_SYM, _BUILT_AT, _SNAP_V, _DEAD, _SNAP_RULES
    try:
        with open(_SNAP_PATH, "r", encoding="utf-8") as fh:
            data = json.load(fh)
        # `.get("eid")` — a snapshot written before Checkpoint 6 has no "eid"
        # key at all; every existing snapshot on disk keeps loading exactly
        # as before, just with entity_id=None until the next rebuild.
        rows = [{"sym": r["s"], "name": r["n"], "name_lc": (r["n"] or "").lower(),
                 "type": r["t"], "exch": r["e"], "entity_id": r.get("eid"), "mt": r.get("mt")}
                for r in (data.get("rows") or [])]
        if not rows:
            return False
        with _LOCK:
            _INDEX = rows
            _BY_SYM = {r["sym"]: r for r in rows}
            _BUILT_AT = float(data.get("built_at") or 0.0)
            _SNAP_V = int(data.get("v") or 1)
            # a follower takes the leader's decision; a snapshot written before the rules hides nothing and is stale
            _DEAD = frozenset(data.get("dead") or ())
            _SNAP_RULES = "dead" in data
        logger.info("[ticker_search_index] loaded %d rows from snapshot", len(rows))
        return True
    except FileNotFoundError:
        return False
    except Exception as e:
        logger.warning("[ticker_search_index] snapshot load failed: %s", e)
        return False


def start_background_build() -> None:
    """Load the disk snapshot instantly, then (re)build in a daemon thread if it's
    missing or stale. Also arms a daily refresh loop. Call once at web startup."""
    # (2026-12-19) a snapshot from before the search rules (no "dead" key) is rebuilt at once: it still holds the
    # vendor-marked rows (rule 1). Its rows serve meanwhile and `_SNAP_V` keeps the keystroke lists ready.
    fresh = (_load_snapshot() and (time.time() - _BUILT_AT) < _REFRESH_TTL and _SNAP_V >= SNAPSHOT_V
             and _SNAP_RULES)

    def _loop():
        if not fresh:
            try:
                build_index()
            except Exception:
                logger.exception("[ticker_search_index] initial build failed")
        while True:
            time.sleep(_REFRESH_TTL)
            try:
                build_index()
            except Exception:
                logger.exception("[ticker_search_index] periodic rebuild failed")

    threading.Thread(target=_cpu_pin.bg(_loop), name="ticker-search-index", daemon=True).start()
    # L6 fix: the dollar-volume ranking keeps its OWN loop, so a boot-time read of a
    # not-yet-downloaded bars.db is retried in minutes instead of a day later.
    threading.Thread(target=_cpu_pin.bg(_liquidity_loop), name="ticker-search-liquidity", daemon=True).start()


def ready() -> bool:
    return bool(_INDEX)


_COMMON_CACHE: dict = {"key": None, "body": None, "ready": False}


def common_stocks_encoded() -> tuple[bytes, bool]:
    """(the JSON bytes of `common_stocks()`, ready?) built ONCE per index build (review of #3079, M1): a hit serves the
    cached bytes, never a copy of the index, two filters, a sort and a JSON encode of thousands of symbols."""
    with _LOCK:
        key = (_BUILT_AT, _SNAP_V, len(_INDEX), hidden())
        if _COMMON_CACHE["key"] == key and _COMMON_CACHE["body"] is not None:
            return _COMMON_CACHE["body"], _COMMON_CACHE["ready"]
    body = common_stocks()
    enc = json.dumps(body, separators=(",", ":")).encode("utf-8")
    with _LOCK:
        _COMMON_CACHE.update({"key": key, "body": enc, "ready": bool(body["ready"])})
    return enc, bool(body["ready"])


_ETF_CACHE: dict = {"key": None, "body": None, "ready": False}


def etfs_encoded() -> tuple[bytes, bool]:
    """(2026-11-29) (the JSON bytes of `etfs()`, ready?), built once per index build like `common_stocks_encoded`."""
    with _LOCK:
        key = (_BUILT_AT, _SNAP_V, len(_INDEX), hidden())
        if _ETF_CACHE["key"] == key and _ETF_CACHE["body"] is not None:
            return _ETF_CACHE["body"], _ETF_CACHE["ready"]
    body = etfs()
    enc = json.dumps(body, separators=(",", ":")).encode("utf-8")
    with _LOCK:
        _ETF_CACHE.update({"key": key, "body": enc, "ready": bool(body["ready"])})
    return enc, bool(body["ready"])


def etfs() -> dict:
    """(2026-11-29, the chart search's local list) every symbol the index classifies as an ETF, with its exchange label:
    {"ready", "built_at", "count", "rows": [[sym, exch], ...]}, sorted. The browser's symbol search completes ETF text
    (GLD, SLV) from it at the keystroke, as it does stocks from the cap universe and the common shares. Not ready while
    the index holds no rows."""
    with _LOCK:
        rows = list(_INDEX)
        v, at = _SNAP_V, _BUILT_AT
    # (review of #3159) the common shares' gate: an index from an older snapshot layout, or one with no ETF rows, answers
    # NOT ready (never cached): a ready-but-empty list sent public for an hour would keep every browser's ETF text cold
    if v < SNAPSHOT_V or not rows:
        return {"ready": False, "built_at": at or None, "count": 0, "rows": []}
    hide = hidden()
    out = sorted([r["sym"], r.get("exch") or ""] for r in rows
                 if r.get("type") == "etf" and r.get("sym") and r["sym"] not in hide)
    return {"ready": bool(out), "built_at": at or None, "count": len(out), "rows": out}


def common_stocks() -> dict:
    """(2026-11-28, the speed rig's ticker pool) every symbol Massive types as an operating company's common share
    (raw CS / ADRC: COMMON_TYPES), with its exchange label: {"ready", "built_at", "count", "rows": [[sym, exch], ...],
    "other": [symbols Massive typed as anything else]}. Served through `common_stocks_encoded` (cached per build).
    ⛔ Not ready (no rows) until the index was built in this layout (SNAPSHOT_V): a row typed only "stock" by the old
    snapshot may be a unit, a warrant, a right or a preferred, and is never answered as a common share."""
    with _LOCK:
        rows = list(_INDEX)
        v, at = _SNAP_V, _BUILT_AT
    if v < SNAPSHOT_V or not rows:
        return {"ready": False, "built_at": at or None, "count": 0, "rows": [], "other": []}
    out, other = [], []
    hide = hidden()
    for r in rows:
        if r["sym"] in hide:
            continue
        mt = r.get("mt") or ""
        if mt in COMMON_TYPES:
            out.append([r["sym"], r.get("exch") or ""])
        elif mt:
            # POSITIVELY typed as something else (a fund, a unit, a preferred, ...): a reader may drop those from its
            # own list, never a symbol the index merely lacks a type for
            other.append(r["sym"])
    out.sort()
    other.sort()
    return {"ready": True, "built_at": at, "count": len(out), "rows": out, "other": other}


def contains(sym: str) -> bool:
    """Is this exact symbol in the built index? The bars serve path uses this to
    tell a real-but-cold symbol (keep its retryable "warming" 503 so the cold fetch
    warms it) apart from a genuinely-uncarried one (200 no_data). Returns False when
    the index isn't ready yet — the caller keeps its own cap_universe fallback, so
    nothing regresses during the brief startup window before the snapshot loads."""
    if not sym:
        return False
    with _LOCK:
        return sym.strip().upper() in _BY_SYM


def instrument_type(sym: str) -> str | None:
    """The built index's own classification of `sym` ("stock", "etf", "index", ...)
    or None when the symbol is not in it or the index is not loaded yet. An in-memory
    lookup, so a route can tell a fund apart from a company WITHOUT a vendor call.
    ⚠️ None is "unknown", never "stock": callers must treat it as such."""
    if not sym:
        return None
    with _LOCK:
        row = _BY_SYM.get(sym.strip().upper())
    return (row or {}).get("type") or None


#: The ONE wording key a stock-only research route answers a fund with (earnings-intel,
#: people, ratings, ...): `{"not_applicable": "fund", "reason": "<SYM> is a fund; ..."}`.
NOT_APPLICABLE_FUND = "fund"


def is_fund(sym: str) -> bool:
    """True ONLY when the built index types `sym` as an ETF. Unknown -- the index not
    built yet on a cold boot, or the symbol not in it -- is False: a route then behaves
    exactly as it does for a company. Never claims "fund" on a guess."""
    return instrument_type(sym) == "etf"


def fund_not_applicable(sym: str, why: str) -> dict | None:
    """`{"not_applicable": "fund", "reason": "<SYM> is a fund; <why>"}` for a fund, else None."""
    if not is_fund(sym):
        return None
    s = (sym or "").strip().upper()
    return {"not_applicable": NOT_APPLICABLE_FUND, "reason": f"{s} is a fund; {why}"}


def status() -> dict:
    return {"rows": len(_INDEX), "built_at": _BUILT_AT, "building": _BUILDING,
            "snapshot": _SNAP_PATH, "liquidity_symbols": len(_LIQ), "liquidity_at": _LIQ_AT,
            "dead": len(_DEAD), "dead_mode": dead_mode(), "hidden": len(hidden())}


# ── Search ───────────────────────────────────────────────────────────────────
# ── Search ranking (lane SR, 2026-12-23) ─────────────────────────────────────
# Measured on production before this change (`/api/ticker-search`, limit 8):
#   "BRKB" -> BRKU, BRKL (no BRK-B)        "BRK B" -> nothing      "^SPX" -> SPXUSD only
#   "nvida", "amzon", "micrsoft" -> nothing (no typo tolerance)
#   "appl" -> MAPPLNCT first, AAPL second (a symbol CONTAINING the text beat a company name STARTING with it)
# Ranks, best first (a float, so a new tier slots in without renumbering):
#   0 exact symbol · 0.5 the same symbol without its share-class separator (BRKB = BRK-B)
#   1 symbol prefix · 2 a company-name word starts with the text, or every typed word starts a name word
#   3 symbol contains · 4 name contains · 5 one or two typos away (only when nothing ranked 0-2 matched)
# ⛔ An exact symbol still beats everything ("F" is Ford, "FORD" is Forward Industries), and liquidity still only
# breaks ties INSIDE a rank (`_sort_key`).
_SHARE_CLASS_SEP_RE = re.compile(r"^([A-Z]{1,5})[./ ]([A-Z]{1,2})$")
_PREFIX_SIGIL_RE = re.compile(r"^[\^$]+(?=[A-Za-z0-9])")
_WORD_SPLIT_RE = re.compile(r"[^a-z0-9]+")
#: types a typo can resolve to: an index name or a theme is never a likely misspelling target
_FUZZY_TYPES = frozenset({"stock", "etf", "index"})
_FUZZY_MIN_LEN = 4
_FUZZY_KEYS: dict = {"idx": None, "keys": None}


def normalize_query(q: str) -> str:
    """The search text as the ranking reads it: trimmed, a leading `$` (cashtag) or `^` (Yahoo index prefix) dropped,
    and a share class written with a slash or a space (`BRK/B`, `BRK B`) spelled with the dot the alias rule reads."""
    q = _PREFIX_SIGIL_RE.sub("", (q or "").strip())
    m = _SHARE_CLASS_SEP_RE.match(q.upper())
    if m:
        return f"{m.group(1)}.{m.group(2)}"
    return q


def _osa_distance(a: str, b: str, cap: int) -> int:
    """Optimal-string-alignment distance (insert, delete, substitute, swap two neighbours), or cap+1 once it is
    certain to exceed `cap`. Strings here are short (a symbol, one name word)."""
    la, lb = len(a), len(b)
    if abs(la - lb) > cap:
        return cap + 1
    prev2 = None
    prev = list(range(lb + 1))
    for i in range(1, la + 1):
        cur = [i] + [0] * lb
        best = cur[0]
        ca = a[i - 1]
        for j in range(1, lb + 1):
            cost = 0 if ca == b[j - 1] else 1
            v = min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost)
            if prev2 is not None and i > 1 and j > 1 and ca == b[j - 2] and a[i - 2] == b[j - 1]:
                v = min(v, prev2[j - 2] + 1)
            cur[j] = v
            if v < best:
                best = v
        if best > cap:
            return cap + 1
        prev2, prev = prev, cur
    return prev[lb]


def _fuzzy_keys(idx: list) -> list:
    """Per row: (row, lower-case symbol, the first two words of its name). Built once per index (the index list is
    replaced, never mutated, on a rebuild)."""
    with _LOCK:
        if _FUZZY_KEYS["idx"] is idx:
            return _FUZZY_KEYS["keys"]
    keys = []
    for r in idx:
        if r.get("type") not in _FUZZY_TYPES:
            continue
        words = [w for w in _WORD_SPLIT_RE.split(r.get("name_lc") or "") if len(w) >= _FUZZY_MIN_LEN - 1][:2]
        keys.append((r, r["sym"].lower(), words))
    with _LOCK:
        _FUZZY_KEYS.update({"idx": idx, "keys": keys})
    return keys


def _fuzzy_rank(ql: str, keys: list, types, hide, liq) -> list:
    """Rows one typo away (two for a text of 7+ letters) from the typed text, by symbol or a leading name word. The
    first letter must match: it is almost never the mistyped one, and it keeps this to a twenty-sixth of the index."""
    if len(ql) < _FUZZY_MIN_LEN or not ql.isalnum():
        return []
    cap = 1 if len(ql) < 7 else 2
    c0 = ql[0]
    out = []
    for r, sl, words in keys:
        if types and r["type"] not in types:
            continue
        best = cap + 1
        if sl[:1] == c0 and len(sl) >= _FUZZY_MIN_LEN - 1:
            best = _osa_distance(ql, sl, cap)
        for w in words:
            if best == 0 or w[:1] != c0:
                continue
            d = _osa_distance(ql, w, cap)
            if d < best:
                best = d
        if best <= cap and r["sym"] not in hide:
            out.append(((5 + best / 10.0,) + _sort_key(5, r, liq)[1:], r))
    return out


def search(q: str, limit: int = 25, types: set | None = None) -> list[dict]:
    """Rank rows across BOTH symbol and name; the buckets are listed above `normalize_query`.
    `types` (a set of 'stock'/'etf'/'index'/…) filters chips.
    Returns light row dicts {ticker, name, type, exchange, entity_id}. `entity_id`
    is `None` until Entity Master has an entity for this symbol (Checkpoint 6) —
    additive, safe for any caller that doesn't read it."""
    q = normalize_query(q)
    if not q:
        return []
    ql = q.lower()
    qu = q.upper()
    # Seam 16: a member who types the literal dot spelling ('BRK.B') must
    # still find the now-single, canonically-hyphenated row (see
    # `_share_class_alias`'s own docstring for the narrow scoping rule).
    # `None` when the query doesn't match the share-class shape at all --
    # every branch below guards on that before using it.
    qa = _share_class_alias(qu)
    # "BRKB": the share-class symbol typed with no separator (only a short, all-letter text can be one)
    compact = qu if (3 <= len(qu) <= 7 and qu.isalpha()) else None
    qtok = [t for t in _WORD_SPLIT_RE.split(ql) if t]
    multi = len(qtok) > 1
    with _LOCK:
        idx = _INDEX
        liq = _LIQ
    hide = hidden()
    scored: list[tuple[tuple, dict]] = []
    strong = 0
    for r in idx:
        if types and r["type"] not in types:
            continue
        sym = r["sym"]
        rank = None
        if sym == qu or (qa and sym == qa):
            rank = 0
        elif compact and "-" in sym and sym.replace("-", "") == compact:
            rank = 0.5
        elif sym.startswith(qu) or (qa and sym.startswith(qa)):
            rank = 1
        else:
            nlc = r["name_lc"]
            if nlc and (nlc.startswith(ql) or (" " + ql) in nlc):
                rank = 2
            elif nlc and multi and all(any(w.startswith(t) for w in _WORD_SPLIT_RE.split(nlc)) for t in qtok):
                rank = 2
            elif qu in sym or (qa and qa in sym):
                rank = 3
            elif nlc and ql in nlc:
                rank = 4
        if rank is not None and rank and sym in hide:
            continue    # a dead symbol is not suggested; typed exactly (rank 0) it still answers (direct entry)
        if rank is not None:
            if rank <= 2:
                strong += 1
            scored.append((_sort_key(rank, r, liq), r))
    if not strong:
        seen = {id(r) for _k, r in scored}
        scored.extend(x for x in _fuzzy_rank(ql, _fuzzy_keys(idx), types, hide, liq) if id(x[1]) not in seen)
    scored.sort(key=lambda t: t[0])
    out = []
    for _key, r in scored[:limit]:
        out.append({"ticker": r["sym"], "name": r["name"] or None,
                    "type": r["type"], "exchange": r["exch"] or None,
                    "entity_id": r.get("entity_id")})
    return out
