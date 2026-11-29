"""READ ONLY: one company's point-in-time fundamentals (FUND, gap audit A2, data wave 16) as this server already holds them.

The FUND panel's route (`GET /api/fundamentals/pit/series/{symbol}`) answers `serving.series_response`, which resolves the
version members are served (`serving.selection` / `current_source`: the ops-written control object, the V5 pointer and its
manifest), the company's CIK (the ticker index) and its artifact, each through `serving._cached`: a hit within the cache's
own expiry is used, and a MISS DOWNLOADS the object from storage (R2 in production). A reader that must never cause that
work (the UCT Agent's `fundamentals.history` data kind) reads through `held_series()` instead: every step only from an
entry `serving._cache` holds right now, under the service's own keys and its own expiry (`TTL`, and `CONTROL_TTL` for the
control objects), or nothing. It never downloads, never opens the worker's database, never fills the cache and changes no
state. The one input that is not a cache entry is the service's own emergency override (`FUNDAMENTALS_PIT_SERVE`), read the
way `selection()` reads it.

⚠️ THE HONEST CONSEQUENCE: the control object is kept only `CONTROL_TTL` seconds (30 by default), so unless the override is
set, which version is served is known only for that long after a member's FUND read, and the answer is `not_held` otherwise.
That is the service's own expiry, not this reader's choice; nothing here extends it.

⚠️ COUPLING, stated: `serving._cache`, `serving._lock`, the cache keys (`ctl:`, `index:`, `cik:`, `art:`, `v5m:`, `v5o:`) and
the storage keys (`publish.index_key`, `v5_publish.SERVING_KEY` / `CURRENT_KEY`). A rail fills the cache through the
service's own `series_response` over invented local artifacts and reads it back here, so a rename fails by name.

It lives beside the service and not inside it, so the service's own calls are unchanged.
"""
from __future__ import annotations

import os
import time
from typing import Optional

_MISS = object()


def _peek(key: str, ttl: float):
    """The value `serving._cache` holds for `key` within `ttl` seconds, else `_MISS`. Never loads."""
    from . import serving as SV
    now = time.time()
    with SV._lock:
        hit = SV._cache.get(key)
    if hit and now - hit[0] < ttl:
        return hit[1]
    return _MISS


def held_source() -> tuple[Optional[dict], str]:
    """READ ONLY: `({kind, version, version_id, manifest, fallback_reason}, "held")`, the source `current_source()` would
    resolve, from held entries only; or `(None, "not_held")` when any step it needs is not held."""
    from . import serving as SV
    from . import v5_publish as VP
    from .derive import DERIVATION_VERSION
    v4 = {"kind": "v4", "version": DERIVATION_VERSION, "version_id": None, "manifest": None, "fallback_reason": None}
    env = os.environ.get("FUNDAMENTALS_PIT_SERVE", "").strip().lower()
    db = SV._mode() == "db"
    if env in ("v4", "v5"):
        sel = {"serve": env, "pin": None}
    elif db:
        sel = {"serve": "v4", "pin": None}                       # selection() reads no control object in db mode
    else:
        ctl = _peek(f"ctl:{VP.SERVING_KEY}", SV.CONTROL_TTL)
        if ctl is _MISS:
            return None, "not_held"
        sel = ({"serve": ctl["serve"], "pin": ctl.get("v5_pin")} if isinstance(ctl, dict) and ctl.get("serve") in ("v4", "v5")
               else {"serve": "v4", "pin": None})
    if sel["serve"] != "v5":
        return v4, "held"
    if db:
        return {"kind": "v5", "version": 5, "version_id": sel["pin"] or "db", "manifest": None, "fallback_reason": None}, "held"
    vid = sel["pin"]
    if vid is None:
        cur = _peek(f"ctl:{VP.CURRENT_KEY}", SV.CONTROL_TTL)
        if cur is _MISS:
            return None, "not_held"
        vid = (cur or {}).get("version") if isinstance(cur, dict) else None
    if not vid:
        return {**v4, "fallback_reason": "no V5 version published"}, "held"
    man = _peek(f"v5m:{vid}", SV.TTL)
    if man is _MISS:
        return None, "not_held"
    if not isinstance(man, dict) or man.get("version") != vid:
        return {**v4, "fallback_reason": f"V5 manifest {vid} missing"}, "held"
    return {"kind": "v5", "version": 5, "version_id": vid, "manifest": man, "fallback_reason": None}, "held"


def held_artifact(symbol: str) -> tuple[Optional[dict], Optional[dict], str]:
    """READ ONLY: `(artifact, source, how)`. `how` is `held` (the artifact the route would read), `no_data` (the held index
    or manifest has no such ticker, or the held artifact is absent: the route's own 404) or `not_held`."""
    from . import serving as SV
    src, how = held_source()
    if src is None:
        return None, None, how
    sym = (symbol or "").upper().strip()
    db = SV._mode() == "db"
    if src["kind"] == "v4" or db:
        if db:
            cik = _peek(f"cik:{sym}", SV.TTL)
        else:
            idx = _peek(f"index:{src['version']}", SV.TTL)
            cik = _MISS if idx is _MISS else ((idx or {}).get("tickers") or {}).get(sym) if isinstance(idx, dict) else None
        if cik is _MISS:
            return None, src, "not_held"
        if cik is None:
            return None, src, "no_data"
        art = _peek(f"art:{cik}:{src['version']}", SV.TTL)
    else:
        cik = (src["manifest"].get("tickers") or {}).get(sym)
        sha = None if cik is None else (src["manifest"].get("companies") or {}).get(str(cik))
        if sha is None:
            return None, src, "no_data"
        art = _peek(f"v5o:{sha}", SV.TTL)
    if art is _MISS:
        return None, src, "not_held"
    if not isinstance(art, dict):
        return None, src, "no_data"
    return art, src, "held"


def held_series(symbol: str, series_ids: list) -> tuple[Optional[dict], str]:
    """READ ONLY: `(answer, how)`: the route's own body (`series_response`'s 200 fields: symbol, derivation_version,
    version, cik, name, split_status, withheld_split_sensitive, built_at, metrics, missing) over the HELD artifact only.
    `how` is `held`, `no_data` (the route's 404) or `not_held`. Beta is never read here."""
    art, src, how = held_artifact(symbol)
    if how != "held":
        return None, how
    sym = (symbol or "").upper().strip()
    out: dict = {"symbol": sym, "derivation_version": src["version"], "metrics": {}, "missing": [],
                 "cik": art.get("cik"), "name": art.get("name"), "split_status": art.get("split_status"),
                 "withheld_split_sensitive": art.get("withheld_split_sensitive", False), "built_at": art.get("built_at"),
                 "source_tag": src["kind"] if src["kind"] == "v4" else f"v5:{src['version_id']}",
                 "fallback_reason": src["fallback_reason"]}
    if src["kind"] == "v5":
        out["version"] = src["version_id"]
    for s in series_ids:
        pts = (art.get("metrics") or {}).get(s)
        if pts:
            out["metrics"][s] = pts
        else:
            out["missing"].append(s)
    return out, "held"
