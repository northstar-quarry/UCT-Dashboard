"""Carry the warm cache across a deploy on the /data volume.

THE PROBLEM
-----------
The shared `TTLCache` is in-memory, so every deploy resets it to empty. The pod
then needs ~3.5 minutes to warm (movers/themes/news/breadth/calendar at T+20s,
bars hot tier T+45s, darkpool T+60s, RS rankings T+120s and ~17s of compute),
and during that window every endpoint answers in ~8.5 s because the recomputes
those warmers exist to prevent land on real users instead. Measured on prod
2026-08-29; the owner has reported it as "slow to load" repeatedly since 07-26.

WHY NOT A READINESS GATE
------------------------
The obvious fix — hold traffic until warm — was tried on 2026-07-26 and took the
site down for ~3 minutes: Railway does NOT keep the old pod serving while the new
one healthchecks, so a 503-until-warm probe removes the only pod there is (see
`api/services/readiness.py`). The pod cannot be withheld. So make the warm
UNNECESSARY instead: persist what was already computed, and load it at boot.

WHAT MAKES THIS CORRECT RATHER THAN JUST FAST
---------------------------------------------
`TTLCache` stores an ABSOLUTE `expires_at`, not a duration. A restored entry is
re-inserted with its REMAINING ttl, so it expires at the same wall-clock instant
it would have on the pod that computed it. A deploy therefore does not extend any
value's life by even a second — the snapshot is a carry-over, never a refresh.
An entry whose deadline passed while the pod was down is simply dropped.

WHAT IS PERSISTED — derived, not enumerated
-------------------------------------------
Every live entry that is JSON round-trippable and under `MAX_VALUE_BYTES`. It is
deliberately NOT an allowlist of key names: the warmers call the real production
functions (`get_movers()`, `compute_rs_scores()`, …) which cache under keys this
module never sees, so a hand-typed roster would silently omit the expensive keys
it exists to carry — and would drift the first time a warmer changed
([[lesson_a_gate_list_drifts_like_any_other_artifact]]). Size is the honest
filter: it excludes the MB-scale `bars_*` payloads (which have their own disk
cache already) and includes the small, expensive aggregates.

KNOWN TRADE-OFF, STATED PLAINLY
-------------------------------
A deploy that changes a cached value's SHAPE will, for up to one TTL, serve the
old shape to new code. The blast radius is bounded by the TTL (15 s - 1 h) and by
the fact that these are read-mostly display aggregates. The alternative is a
guaranteed multi-minute cold window on every deploy. `CACHE_SNAPSHOT_ENABLED=0`
turns the whole thing off without a code change if that trade ever goes wrong.
"""
from __future__ import annotations

import json
import logging
import os
import tempfile
import time

log = logging.getLogger(__name__)


def _data_dir() -> str:
    return os.environ.get("DATA_DIR", "/data")


def snapshot_path() -> str:
    return os.environ.get("CACHE_SNAPSHOT_PATH") or os.path.join(
        _data_dir(), "cache_snapshot.json"
    )


def enabled() -> bool:
    return os.environ.get("CACHE_SNAPSHOT_ENABLED", "1") == "1"


# A single cached value larger than this is skipped. Bars payloads are MB-scale
# and already have `/data/bars_cache` behind them; carrying them here would bloat
# the file and slow the boot read for no gain.
MAX_VALUE_BYTES = 256 * 1024

# Whole-file ceiling. Reached mid-write, the remaining entries are skipped rather
# than the file being truncated — a partial snapshot is strictly better than none,
# and the cap keeps boot-time deserialization bounded.
MAX_TOTAL_BYTES = 24 * 1024 * 1024

# Below this many seconds of life left, carrying an entry is pointless: it would
# expire during the boot it was meant to accelerate.
MIN_REMAINING_SECONDS = 5.0

# ⭐ MEMBER-FACING BODIES FIRST (2026-11-30). Measured on a web pod 3 minutes after a deploy: the Breadth Monitor's
# 90-day window, its pre-serialised bodies, the deep series and the RS rankings all started COLD (12-30 s answers),
# because the 90-day rows are ~357 KB (over the per-value cap), the bodies are `(bytes, nrows)` (not JSON), the deep
# series is MB-scale, and the RS rankings live in their own cache this module never saw. Meanwhile ~3.3 MB of the
# budget went to `bars_*` payloads that have their own disk cache. Keys under these prefixes are saved FIRST, with
# their own per-value cap; bytes and tuples round-trip exactly (tagged); registered extra caches ride along.
PRIORITY_PREFIXES = ("breadth_", "rs_rankings")
PRIORITY_MAX_VALUE_BYTES = 6 * 1024 * 1024

#: Extra caches (name -> object with items_with_expiry() and set()) saved and restored beside the shared one.
_EXTRA: dict = {}
#: Restored entries for an extra cache that has not registered yet: applied when it does (import order is free).
_PENDING: dict = {}
_TAG = "__snap__"


def register_extra(name: str, cache) -> None:
    """Carry `cache` through the snapshot under `name` (e.g. rs_ranking's own TTLCache). Entries restored before the
    registration are applied now, each with what is left of its life."""
    _EXTRA[name] = cache
    now = time.time()
    for key, (value, expires_at) in list(_PENDING.pop(name, {}).items()):
        remaining = float(expires_at) - now
        if remaining > 0:
            try:
                cache.set(key, value, ttl=remaining)
            except Exception:
                continue


def _enc(v):
    if isinstance(v, (bytes, bytearray)):
        import base64
        return {_TAG: "b64", "v": base64.b64encode(bytes(v)).decode("ascii")}
    if isinstance(v, tuple):
        return {_TAG: "tuple", "v": [_enc(x) for x in v]}
    if isinstance(v, list):
        return [_enc(x) for x in v]
    if isinstance(v, dict):
        return {k: _enc(x) for k, x in v.items()}
    return v


def _dec(v):
    if isinstance(v, dict):
        tag = v.get(_TAG)
        if tag == "b64" and len(v) == 2:
            import base64
            return base64.b64decode(v["v"])
        if tag == "tuple" and len(v) == 2:
            return tuple(_dec(x) for x in v["v"])
        return {k: _dec(x) for k, x in v.items()}
    if isinstance(v, list):
        return [_dec(x) for x in v]
    return v


def _is_priority(key: str) -> bool:
    return key.startswith(PRIORITY_PREFIXES) or key.startswith("@")


#: ⭐ (review of #3476, F1) one encode per CHANGED entry. The save runs on web's leader every 3 minutes; a full
#: dumps -> loads -> dumps over up to 24 MB (plus a pure-Python walk) held the interpreter lock for a second or more.
#: An entry's blob is re-encoded only when its value object or its deadline changed since the last save; the file is
#: assembled by joining the per-entry blobs, never parsed back and dumped again.
_BLOBS: dict = {}           # key -> (value object, expires_at, blob str)

#: (review of #3476, hardening) a cached value under one of these prefixes is only as current as the store it was
#: built from. The snapshot is stamped with each store's file state at save; a restore whose store has moved since
#: (a write between the last save and the crash) drops every key under that prefix instead of serving pre-write data.
STORE_STAMPS = {"breadth_": ("api.services.breadth_monitor:_db_path", "api.services.breadth_daily_ohlc:_db_path")}
#: Never restored: rebuilt by the first read after the boot (a restored generation could vouch for a pre-write body).
NEVER_RESTORE = frozenset({"breadth_history_generation"})


def _store_stamp(prefix: str):
    """The file state of the stores behind `prefix`: (path, size, mtime_ns) of each db and its -wal. None = unknown."""
    import importlib
    out = []
    try:
        for ref in STORE_STAMPS.get(prefix, ()):
            mod, fn = ref.split(":", 1)
            path = getattr(importlib.import_module(mod), fn)()
            for f in (path, path + "-wal"):
                try:
                    st = os.stat(f)
                    out.append([f, st.st_size, st.st_mtime_ns])
                except FileNotFoundError:
                    out.append([f, None, None])
    except Exception:  # noqa: BLE001 - an unknown stamp never matches: the restore drops the prefix
        return None
    return out


def _blob_for(key, value, expires_at):
    """The entry's JSON text (cached across saves while the value object and deadline are unchanged), and whether it
    was encoded now. Plain JSON first; the tagged encoding only for a value plain JSON cannot carry (bytes)."""
    hit = _BLOBS.get(key)
    if hit is not None and hit[0] is value and hit[1] == expires_at:
        return hit[2], False
    try:
        blob = json.dumps(value, separators=(",", ":"))
    except (TypeError, ValueError):
        blob = json.dumps(_enc(value), separators=(",", ":"))
    _BLOBS[key] = (value, expires_at, blob)
    return blob, True


def save(cache, path: str | None = None) -> dict:
    """Write live, serializable cache entries to the volume. Never raises."""
    path = path or snapshot_path()
    stats = {"considered": 0, "written": 0, "skipped_big": 0,
             "skipped_unserializable": 0, "skipped_expiring": 0, "bytes": 0, "encoded": 0}
    try:
        entries = list(cache.items_with_expiry())
    except Exception:
        log.exception("[cache-snapshot] could not read cache")
        return stats
    for name, extra in list(_EXTRA.items()):
        try:
            entries += [(f"@{name}/{k}", v, e) for k, v, e in extra.items_with_expiry()]
        except Exception:
            log.exception("[cache-snapshot] could not read extra cache %s", name)
    # Member-facing bodies first, so the whole-file budget is spent on them before anything else.
    entries.sort(key=lambda kve: 0 if _is_priority(kve[0]) else 1)

    now = time.time()
    parts: list[str] = []
    total = 0
    seen = set()
    for key, value, expires_at in entries:
        stats["considered"] += 1
        if expires_at - now < MIN_REMAINING_SECONDS:
            stats["skipped_expiring"] += 1
            continue
        try:
            blob, encoded = _blob_for(key, value, expires_at)
        except (TypeError, ValueError, RecursionError):
            stats["skipped_unserializable"] += 1
            continue
        seen.add(key)
        stats["encoded"] += int(encoded)
        if blob in ("null", "{}", "[]"):
            stats["skipped_unserializable"] += 1
            continue
        size = len(blob)
        if size > (PRIORITY_MAX_VALUE_BYTES if _is_priority(key) else MAX_VALUE_BYTES):
            stats["skipped_big"] += 1
            continue
        if total + size > MAX_TOTAL_BYTES:
            stats.setdefault("skipped_budget", 0)
            stats["skipped_budget"] += 1
            continue
        parts.append(f"{json.dumps(key)}:[{blob},{float(expires_at)!r}]")
        total += size
        stats["written"] += 1
    for gone in [k for k in _BLOBS if k not in seen]:
        _BLOBS.pop(gone, None)      # never hold a dropped entry's value alive

    stamps = {prefix: _store_stamp(prefix) for prefix in STORE_STAMPS}
    try:
        # ⛔ encode -> tmp -> os.replace. `open(path, "w")` truncates BEFORE the write can fail, so a crash mid-dump
        # would leave a zero-byte snapshot and the next boot would come up cold with no way to tell why.
        head = json.dumps({"version": 1, "saved_at": now, "stamps": stamps}, separators=(",", ":"))
        data = (head[:-1] + ',"entries":{' + ",".join(parts) + "}}").encode("utf-8")
        d = os.path.dirname(path)
        if d:
            os.makedirs(d, exist_ok=True)
        fd, tmp = tempfile.mkstemp(dir=d or None, prefix=".cache_snapshot.", suffix=".tmp")
        try:
            with os.fdopen(fd, "wb") as f:
                f.write(data)
            os.replace(tmp, path)
        except BaseException:
            try:
                os.unlink(tmp)
            except OSError:
                pass
            raise
        stats["bytes"] = len(data)
    except Exception:
        log.exception("[cache-snapshot] save failed")
        return stats

    log.info("[cache-snapshot] saved %d/%d entries (%.1f KB, %d re-encoded)",
             stats["written"], stats["considered"], stats["bytes"] / 1024, stats["encoded"])
    return stats


def restore(cache, path: str | None = None, priority: bool = True) -> dict:
    """Load a snapshot into the cache, preserving each entry's absolute expiry.

    `priority=False` (a web FOLLOWER, review of #3476 F2): skip the member-facing bodies and the extra caches. A
    follower never serves them, and decoding up to 24 MB of them cost ~100 MB transient per process at boot.

    Never raises: a missing, truncated, or unreadable snapshot must degrade to
    exactly today's behaviour (a cold pod), never to a failed boot.
    """
    path = path or snapshot_path()
    stats = {"found": 0, "restored": 0, "expired": 0, "age_seconds": None}
    try:
        with open(path, "rb") as f:
            payload = json.loads(f.read().decode("utf-8"))
    except FileNotFoundError:
        return stats
    except Exception:
        log.exception("[cache-snapshot] unreadable snapshot — booting cold")
        return stats

    if not isinstance(payload, dict) or payload.get("version") != 1:
        log.warning("[cache-snapshot] unknown snapshot version — booting cold")
        return stats

    entries = payload.get("entries")
    if not isinstance(entries, dict):
        return stats

    now = time.time()
    saved_at = payload.get("saved_at")
    if isinstance(saved_at, (int, float)):
        stats["age_seconds"] = int(now - saved_at)

    saved_stamps = payload.get("stamps") or {}
    stale_prefixes = tuple(p for p in STORE_STAMPS
                           if saved_stamps.get(p) is None or saved_stamps.get(p) != _store_stamp(p))
    for key, pair in entries.items():
        stats["found"] += 1
        if key in NEVER_RESTORE:
            continue
        if not priority and _is_priority(key):
            stats.setdefault("skipped_priority", 0)
            stats["skipped_priority"] += 1
            continue
        if stale_prefixes and key.startswith(stale_prefixes):
            # The store moved since this was saved: a pre-write value must not come back as current.
            stats.setdefault("dropped_stale_store", 0)
            stats["dropped_stale_store"] += 1
            continue
        try:
            value, expires_at = pair
            remaining = float(expires_at) - now
        except (TypeError, ValueError):
            continue
        # The whole correctness claim: re-insert with what is LEFT, so the value
        # dies when it always would have. Never with the original full ttl.
        if remaining <= 0:
            stats["expired"] += 1
            continue
        try:
            value = _dec(value)
            if key.startswith("@"):
                name, _, inner = key[1:].partition("/")
                extra = _EXTRA.get(name)
                if extra is None:
                    _PENDING.setdefault(name, {})[inner] = (value, float(expires_at))
                else:
                    extra.set(inner, value, ttl=remaining)
            else:
                cache.set(key, value, ttl=remaining)
            stats["restored"] += 1
        except Exception:
            continue

    log.info("[cache-snapshot] restored %d/%d entries (snapshot age %ss)",
             stats["restored"], stats["found"], stats["age_seconds"])
    return stats
