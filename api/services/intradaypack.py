"""Intraday Bars Pack — pre-seed PRIOR CLOSED intraday sessions (5m/60m) for the
whole universe so intraday scroll-back is instant, the same way the D/W/M pack
makes daily instant. Phase 4 of the instant-origin plan.

WHY A SEPARATE MODULE (not a barspack param)
    Intraday has a DIFFERENT freshness model than daily: a prior, closed intraday
    session is IMMUTABLE (packable + edge-cacheable); only TODAY's session is live
    (it rides the WS feed + warm store). The daily pack's freshness guard,
    single-depth, and daily-newest-bar logic don't apply. This module reuses
    barspack's PURE, tf-agnostic helpers (_universe / _shard_of / _sanitized_bars /
    _columnar / the session calendar) but keeps its own build/publish/trigger so the
    working daily pack is never entangled or put at risk.

CLOSED-ONLY BY CONSTRUCTION
    build() DROPS the current still-open session's partial bars (keeps only bars at/before
    _last_complete_session_ymd), so no partial in-session bar can leak into the pack — and
    it can therefore build + serve DURING market hours (today's session rides the client's
    live feed / since-fetch on top), not only after 16:30.

SHAPE
    Identical to the daily pack (so the client reuses idbImportPack / decodeShard):
    manifest `intradaypack/latest.json` + `intradaypack/<date>/<NNN>.json.gz` shards +
    a delta. Bars are the exact serve-shaped rows (`{t,o,h,l,c,v}`, intraday `t` =
    unix seconds), read straight from bars.db → zero provider calls.

DARK by default: INTRADAYPACK_ENABLED=1 to build. Strictly additive on the client
    (any miss falls through to the existing warm-server fetch), so no regression.

⛔⛔ A CLOSED SESSION IS NOT A FINISHED ONE (2026-12-22, `_gate`, `_should_build_now`). The worker's prewarm asks for
    a symbol's intraday series ONCE per session (`bars_prewarm._boot_can_skip`: "a symbol warmed at 09:35 stays
    skippable all day"), so its newest stored rows are the buckets AS THEY STOOD at that one visit: measured on the
    pack published 2026-12-22 04:12Z (version 2026-12-21), UBER's 60m 12-21 09:30 bucket held 1,734,257 shares and the
    series ended there (the hour at ~09:47 ET), JPM's 12:30 bucket 257,563 of 534,948, MRK's 09:30 417,174 of
    793,480. Nothing rewrites those rows until the seed's night pass (`ffseed_intraday.complete_session`, after the
    extended close) asks the vendor for the whole session again: UBER's 60m was rewritten at 03:39Z. Before this, the
    pack called the session complete at 16:30 ET (`_last_complete_session_ymd`) and packed those rows as closed bars
    at 16:55 ET; the rebuilds after the pass kept the same `version` (today's date), and a device that holds a version
    never reads it again (barsPackClient: `localV === version`) while the edge keeps its shards `immutable`, so the
    frozen bars stayed on devices and repainted when /api/bars answered.
    NOW: (1) a series' NEWEST stored session is packed only when the night pass PROVED that series for the target
    session (`ffseed_intraday_proof.known_complete`: proven, and not written since) or the store already holds a LATER
    session of it (the tail heal re-reads the whole session of the stored tail: `bars_fetch._delta_intraday`);
    otherwise its rows stop at the session before (counted `unproven`; the client asks the network for it, as it does
    for today). (2) A new session is built once its night pass has published (`ffseed._read_marker`), or, when no
    pass comes, once the next morning is reached (`FALLBACK_HOUR_ET`): never at 16:30 ET on the session's own rows.
    (3) `version` is the SESSION's date, so one session's pack never shares a version with another's.
"""
import gzip
import hashlib
import json
import os
import threading
import time
import logging
from datetime import datetime, date as _date

from api.services.barspack import (
    _ET, _int_env, _universe, _shard_of, _sanitized_bars, _columnar,
    _last_complete_session_ymd, BarsPackError,
)

log = logging.getLogger(__name__)

# ── Config (env-overridable) ─────────────────────────────────────────────────
_PREFIX = "intradaypack"
#: The tickers the manifest names for a browser's presence probe (app barsPackClient PRESENCE_SAMPLE).
PRESENCE_SAMPLE = 64
PACK_FORMAT = 1
# TFs packed. 5m + 60m to start (60m is already prewarmed full-universe; 5m is the
# long-tail gap). Comma list, e.g. "5,15,60".
_TFS = tuple(t.strip() for t in os.environ.get("INTRADAYPACK_TFS", "5,60").split(",") if t.strip())
# Per-TF depth (bars). 5m: ~240 ≈ 3 RTH sessions of scroll-back; 60m: ~180 ≈ 5 weeks.
_DEPTHS = {
    "1": _int_env("INTRADAYPACK_DEPTH_1", 390),
    "5": _int_env("INTRADAYPACK_DEPTH_5", 240),
    "15": _int_env("INTRADAYPACK_DEPTH_15", 200),
    "30": _int_env("INTRADAYPACK_DEPTH_30", 180),
    "60": _int_env("INTRADAYPACK_DEPTH_60", 180),
}
NUM_SHARDS = _int_env("INTRADAYPACK_SHARDS", 16)   # slightly more than daily (5m is heavy)
_GZIP_LEVEL = _int_env("INTRADAYPACK_GZIP_LEVEL", 6)
_DELTA_TAIL = _int_env("INTRADAYPACK_DELTA_TAIL", 80)   # ~1 RTH 5m session
_KEEP_VERSIONS = _int_env("INTRADAYPACK_KEEP", 2)
MIN_TICKERS = _int_env("INTRADAYPACK_MIN_TICKERS", 1000)
MIN_BARS = _int_env("INTRADAYPACK_MIN_BARS", 200_000)
_SLEEP_SECONDS = _int_env("INTRADAYPACK_LOOP_SECONDS", 1800)
_BOOT_DELAY = _int_env("INTRADAYPACK_BOOT_DELAY", 180)
_COMPREHENSIVE_RATIO = float(os.environ.get("INTRADAYPACK_COMPREHENSIVE_RATIO", "0.85"))
_COVERAGE_IMPROVE_MIN = float(os.environ.get("INTRADAYPACK_COVERAGE_IMPROVE_MIN", "0.03"))
_SESSION_MARKER_FILE = ".last_intradaypack_session"
# Over-fetch beyond the target depth so that, after DROPPING the current still-open
# session's partial bars (build-during-RTH), we still have ~depth CLOSED bars. Roughly
# one full session (RTH+ext) per tf.
_SESSION_PAD = {"1": 500, "5": 130, "15": 45, "30": 24, "60": 16}
#: (2026-12-22) with no night pass published for the target session, a build waits until this hour (ET) of a later
#: calendar day: the pass runs in the session's quiet gap (it ends at the next session's 04:00 ET extended open), so by
#: then none is coming. Such a build still packs only proven newest sessions (`_gate`).
FALLBACK_HOUR_ET = _int_env("INTRADAYPACK_FALLBACK_HOUR_ET", 6)


def _depth(tf: str) -> int:
    return _DEPTHS.get(tf, 240)


def _session_date(session_ymd: int) -> _date:
    s = int(session_ymd)
    return _date(s // 10000, s // 100 % 100, s % 100)


def _session_proof(session_ymd: int):
    """`(symbol, timeframe) -> bool`: the seed's night pass proved this series complete for the session and it has not
    been written since (`ffseed_intraday_proof.known_complete`, the proof the seed packs by; 1m: `ffseed_onemin`'s).
    Anything it cannot read answers False."""
    d = _session_date(session_ymd)
    try:
        from api.services.ffseed_intraday_proof import PROOF_TFS, known_complete
        intraday = known_complete(d)
    except Exception:  # noqa: BLE001 - no proof readable: nothing is proven
        return lambda sym, tf: False
    one = []

    def proven(sym: str, tf: str) -> bool:
        try:
            if str(tf) in PROOF_TFS:
                return bool(intraday(sym, tf))
            if str(tf) == "1":
                if not one:
                    from api.services import ffseed_onemin
                    one.append(ffseed_onemin.known_complete(d))
                return bool(one[0](sym))
        except Exception:  # noqa: BLE001 - unknown is not proven
            return False
        return False

    return proven


def _gate(bars: list, newest_stored: int, sym: str, tf: str, proven) -> tuple:
    """(rows to pack, rows held back) of one series' rows `bars` (ascending, every one at or before the target session).
    Its newest session is kept only when the store holds a LATER session of the series (`newest_stored`: that session
    was read again whole, `bars_fetch._delta_intraday`) or `proven(sym, tf)`; otherwise the rows of that session are
    held back, the rest kept. A series with nothing newer than that is the one visit the prewarm made of it."""
    if not bars:
        return bars, 0
    top = _bar_session_ymd(bars[-1])
    if int(newest_stored) > top or proven(sym, tf):
        return bars, 0
    kept = [b for b in bars if _bar_session_ymd(b) < top]
    return kept, len(bars) - len(kept)


def _bar_session_ymd(bar: dict) -> int:
    """ET date (YYYYMMDD int) of an intraday bar. `t` is unix seconds (intraday) —
    convert to the ET calendar day so 'newest session' is comparable to
    _last_complete_session_ymd(). 0 on anything unparseable."""
    try:
        t = bar.get("t")
        if isinstance(t, str):   # a D/W/M bar slipped in — use its ISO date
            return int(t[:10].replace("-", ""))
        if _ET:
            return int(datetime.fromtimestamp(int(t), _ET).strftime("%Y%m%d"))
        return int(datetime.utcfromtimestamp(int(t)).strftime("%Y%m%d"))
    except Exception:
        return 0


# ── Session marker (last published intraday session + coverage) ──────────────
def _marker_path() -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), _SESSION_MARKER_FILE)


def _read_marker():
    try:
        raw = open(_marker_path()).read().strip()
        if not raw:
            return (0, 0.0)
        if ":" in raw:
            s, r = raw.split(":", 1)
            return (int(s), float(r))
        return (int(raw), 0.0)
    except Exception:
        return (0, 0.0)


def _write_marker(session_ymd: int, coverage: float = 0.0) -> None:
    try:
        with open(_marker_path(), "w") as f:
            f.write(f"{int(session_ymd)}:{float(coverage):.3f}")
    except Exception:
        pass


def _coverage_ratio(sample: int = 150) -> float:
    """Fraction of a broad universe sample whose newest STORED 5m bar is at/after the
    last complete session. Cheap (get_last_ts only). Gates same-session rebuilds so
    the pack keeps improving as the long tail's 5m warms. 1.0 on error (don't spin)."""
    try:
        from api.services import bars_sqlite
        uni = _universe()
        target = _last_complete_session_ymd()
        if not uni or target is None:
            return 1.0
        probe_tf = "5" if "5" in _TFS else _TFS[0]
        step = max(1, len(uni) // sample)
        samp = uni[::step][:sample]
        if not samp:
            return 1.0
        fresh = 0
        for s in samp:
            try:
                ts = bars_sqlite.get_last_ts(s, probe_tf)   # intraday last_ts = unix seconds
                if ts and _ET and int(datetime.fromtimestamp(int(ts), _ET).strftime("%Y%m%d")) >= target:
                    fresh += 1
            except Exception:
                pass
        return fresh / len(samp)
    except Exception:
        return 1.0


# ── Build ────────────────────────────────────────────────────────────────────
def build(num_shards: int = NUM_SHARDS, tickers: list[str] | None = None,
          date: str | None = None, proven=None) -> dict:
    """Build the intraday pack IN MEMORY (no network). Returns
    {"manifest": {...}, "shards": {key: gz_bytes}}. Raises BarsPackError below floor.
    `proven`: `(symbol, timeframe) -> bool` for the target session (default: the night pass's proof, `_session_proof`);
    a series' newest session is packed only through it or a later stored session (`_gate`)."""
    tickers = tickers or _universe()

    # The last CLOSED session (weekday < 16:00 ET → yesterday; else today). We pack only
    # bars at/before it, so the pack NEVER carries today's still-forming partial bars and
    # can therefore build + serve DURING market hours (today's session rides the client's
    # live feed / since-fetch on top). Post-close, this == today so nothing is dropped.
    last_complete = _last_complete_session_ymd()
    if last_complete is None:
        raise BarsPackError("intraday pack: no complete session available — refusing to build")
    # (2026-12-22) ONE VERSION PER SESSION: the session's own date, never the build day's (a pack built after midnight
    # ET named the next day's version, the one that day's own session would publish under: same URLs, other bars)
    date = date or _session_date(last_complete).isoformat()
    if proven is None:
        proven = _session_proof(last_complete)
    unproven = {tf: 0 for tf in _TFS}
    unproven_series = {tf: 0 for tf in _TFS}

    by_shard: dict[int, list[str]] = {}
    for t in tickers:
        by_shard.setdefault(_shard_of(t, num_shards), []).append(t)

    shards: dict[str, bytes] = {}
    manifest_shards: list[dict] = []
    delta_tickers: dict[str, dict] = {}
    included: set = set()
    presence: set = set()   # (2026-12-12) tickers carrying a 5m series: the browser's presence sample
    total_tickers = 0
    total_bars = 0
    newest_session = 0

    for idx in range(num_shards):
        syms = by_shard.get(idx, [])
        payload: dict[str, dict] = {}
        shard_bars = 0
        for sym in syms:
            entry: dict[str, dict] = {}
            dentry: dict[str, dict] = {}
            for tf in _TFS:
                # Over-fetch, DROP the current still-open session's partial bars, then trim
                # back to the target depth so the pack ends at the last CLOSED bar.
                raw = _sanitized_bars(sym, tf, _depth(tf) + _SESSION_PAD.get(tf, 130))
                bars = [b for b in raw if _bar_session_ymd(b) <= last_complete] if raw else []
                # ⛔ the newest session of a series only when it is FINAL (`_gate`): proven, or read again whole since
                bars, held = _gate(bars, _bar_session_ymd(raw[-1]) if raw else 0, sym, tf, proven)
                if held:
                    unproven[tf] += held
                    unproven_series[tf] += 1
                bars = bars[-_depth(tf):]
                if bars:
                    entry[tf] = _columnar(bars)
                    dentry[tf] = _columnar(bars[-_DELTA_TAIL:])
                    shard_bars += len(bars)
                    newest_session = max(newest_session, _bar_session_ymd(bars[-1]))
            if entry:
                payload[sym] = entry
                if "5" in entry:
                    presence.add(sym)
            if dentry:
                delta_tickers[sym] = dentry
        if not payload:
            continue
        raw = json.dumps({"format": PACK_FORMAT, "tickers": payload}, separators=(",", ":")).encode("utf-8")
        gz = gzip.compress(raw, compresslevel=_GZIP_LEVEL)
        key = f"{_PREFIX}/{date}/{idx:03d}.json.gz"
        shards[key] = gz
        manifest_shards.append({"idx": idx, "name": key, "bytes": len(gz),
                                "tickers": len(payload), "bars": shard_bars})
        included.update(payload.keys())
        total_tickers += len(payload)
        total_bars += shard_bars

    if total_tickers < MIN_TICKERS or total_bars < MIN_BARS:
        raise BarsPackError(
            f"intraday pack below floor: {total_tickers} tickers / {total_bars} bars "
            f"(need >= {MIN_TICKERS} / {MIN_BARS}) — refusing to publish")

    delta_raw = json.dumps({"format": PACK_FORMAT, "tail": _DELTA_TAIL, "tickers": delta_tickers},
                           separators=(",", ":")).encode("utf-8")
    delta_gz = gzip.compress(delta_raw, compresslevel=_GZIP_LEVEL)
    delta_key = f"{_PREFIX}/{date}/delta.json.gz"
    shards[delta_key] = delta_gz

    seed = hashlib.md5(",".join(sorted(included)).encode()).hexdigest()[:12]
    manifest = {
        "version": date,
        "seed": seed,
        "built_at": int(time.time()) if _ET else 0,
        "format": PACK_FORMAT,
        "kind": "intraday",
        "tfs": list(_TFS),
        "depth": {tf: _depth(tf) for tf in _TFS},
        "num_shards": num_shards,
        "ticker_count": total_tickers,
        # (2026-12-12) the tickers a browser's presence probe asks for by name: PRESENCE_SAMPLE built 5m series, sorted
        "sample": sorted(presence)[:PRESENCE_SAMPLE],
        "bar_count": total_bars,
        "newest_session": newest_session,   # YYYYMMDD of the newest intraday session packed
        # (2026-12-22) the session this pack was built for (the marker's), and the rows held back because the series'
        # newest session was not proven final (`_gate`): {tf: rows}, {tf: series}
        "session": last_complete,
        "unproven": {"rows": unproven, "series": unproven_series},
        "shards": manifest_shards,
        "delta": {"name": delta_key, "bytes": len(delta_gz), "tail": _DELTA_TAIL,
                  "tickers": len(delta_tickers)},
    }
    return {"manifest": manifest, "shards": shards}


def publish(built: dict) -> dict:
    """Upload shards + latest.json to R2 (intradaypack/ prefix), latest.json LAST."""
    from api.services import data_sync
    if not data_sync.credentials_ok():
        raise BarsPackError("R2 not configured — cannot publish intraday pack")
    manifest, shards = built["manifest"], built["shards"]
    for key, gz in shards.items():
        if not data_sync.put_bytes(key, gz, "application/gzip"):
            raise BarsPackError(f"intraday shard upload failed: {key}")
    body = json.dumps(manifest, separators=(",", ":")).encode("utf-8")
    if not data_sync.put_bytes(f"{_PREFIX}/latest.json", body, "application/json"):
        raise BarsPackError("intraday manifest upload failed")
    try:
        _prune(_KEEP_VERSIONS, manifest["version"])
    except Exception:
        log.exception("[intradaypack] prune failed (non-fatal)")
    return manifest


def _prune(keep: int, current: str) -> None:
    """Delete all but the newest `keep` dated shard folders under intradaypack/.
    Best-effort; `current` is always retained. Mirrors barspack._prune (S3 client)."""
    import re
    from api.services import data_sync
    cl = data_sync._client()
    bkt = data_sync._bucket()
    if not cl or not bkt:
        return
    dates: set = set()
    resp = cl.list_objects_v2(Bucket=bkt, Prefix=f"{_PREFIX}/")
    for o in resp.get("Contents", []):
        parts = o["Key"].split("/")
        if len(parts) >= 3 and re.match(r"^\d{4}-\d{2}-\d{2}$", parts[1]):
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
        log.info("[intradaypack] pruned old versions: %s", ", ".join(to_delete))


def build_and_upload(tickers: list[str] | None = None) -> dict:
    return publish(build(tickers=tickers))


# ── Trigger + loop ───────────────────────────────────────────────────────────
def _pass_published(session_ymd: int) -> bool:
    """The seed's nightly build for the session has published (`ffseed._read_marker`): its intraday completion pass,
    which runs before the packs, is over, and its proof ledger is the session's."""
    try:
        from api.services import ffseed
        return int(ffseed._read_marker() or 0) >= int(session_ymd)
    except Exception:  # noqa: BLE001 - unreadable: not published
        return False


def _fallback_due(session_ymd: int, now: datetime) -> bool:
    """No pass published: build anyway from FALLBACK_HOUR_ET (ET) of the calendar day after the session, or any time on
    a later day (the pass's quiet gap is over by then)."""
    try:
        nxt = int(_date.fromordinal(_session_date(session_ymd).toordinal() + 1).strftime("%Y%m%d"))
        day = int(now.strftime("%Y%m%d"))
        return day > nxt or (day == nxt and now.hour >= FALLBACK_HOUR_ET)
    except Exception:  # noqa: BLE001 - unknown: wait for the pass
        return False


def _should_build_now(now: datetime | None = None) -> bool:
    """Rebuild post-close whenever a newer CLOSED session exists than the last
    published intraday pack, and keep rebuilding same-session while 5m coverage
    improves (long tail warming) until comprehensive. Never mid-session."""
    if now is None:
        if not _ET:
            return False
        now = datetime.now(_ET)
    # NB: no _safe_to_build (post-close) gate — build() drops today's partial bars, so the
    # pack is CLOSED-only whenever it builds. This lets the pack bootstrap + advance DURING
    # market hours (first-enable, or the daily session roll), not only after 16:30.
    sess = _last_complete_session_ymd(now)
    if sess is None:
        return False
    m_sess, m_ratio = _read_marker()
    if sess > m_sess:
        # ⛔ (2026-12-22) NOT ON THE SESSION'S OWN ROWS: they are the prewarm's one visit until the seed's night pass
        # has read the session again whole. Built once that pass has published, or (no pass coming) the next morning.
        return _pass_published(sess) or _fallback_due(sess, now)
    if sess == m_sess and m_ratio < _COMPREHENSIVE_RATIO:
        return _coverage_ratio() >= m_ratio + _COVERAGE_IMPROVE_MIN
    return False


def _loop() -> None:
    time.sleep(_BOOT_DELAY)
    while True:
        try:
            from api.services import data_sync
            if data_sync.credentials_ok() and _should_build_now():
                m = build_and_upload()
                cov = _coverage_ratio()
                # the session the pack was BUILT FOR, not its newest packed one: a pack whose newest sessions were held
                # back (`_gate`) is still that session's pack, never rebuilt every loop under the same version
                _write_marker(m.get("session") or m.get("newest_session") or 0, cov)
                log.info("[intradaypack] published %s (session %s, coverage %.0f%%): "
                         "%d tickers, %d bars, %d shards; newest session held back (unproven) %s",
                         m["version"], m.get("newest_session"), cov * 100, m["ticker_count"], m["bar_count"],
                         len(m["shards"]), (m.get("unproven") or {}).get("series"))
        except BarsPackError as e:
            log.warning("[intradaypack] not published: %s", e)
        except Exception:
            log.exception("[intradaypack] build failed (non-fatal)")
        time.sleep(_SLEEP_SECONDS)


def status() -> dict:
    m_sess, m_ratio = _read_marker()
    return {
        "enabled": os.environ.get("INTRADAYPACK_ENABLED", "0") == "1",
        "tfs": list(_TFS),
        "published_session": m_sess,
        "published_coverage": round(m_ratio, 3),
        "target_session": _last_complete_session_ymd(),
        "should_build_now": _should_build_now(),
    }


def start_intradaypack_builder() -> None:
    """Start the intraday pack builder on the worker. No-op unless INTRADAYPACK_ENABLED=1."""
    if os.environ.get("INTRADAYPACK_ENABLED", "0") != "1":
        return
    threading.Thread(target=_loop, daemon=True, name="intradaypack-builder").start()
    log.info("[intradaypack] builder started (tfs=%s, shards=%d)", ",".join(_TFS), NUM_SHARDS)
