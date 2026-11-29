"""READ ONLY: one stock's volatility reads (VOL, OVS) as the vol services already hold them (gap audit A1, data wave 16).

The VOL panel's routes (`GET /api/options/vol/{sym}/realized`, `/interpolated-iv`, `/vrp`) and the OVS panel's surface
(`GET /api/research/options/{sym}/surface`) and skew table (`/api/options/vol/{sym}/rr-bf`) all build on a miss: a daily-bar
read from the vendor (`vol._completed_closes`), and a bounded fan-out of option-chain reads (`vol_surface.get_surface`,
`vol_skew.rr_bf` through `vol_surface.fetch_chains`). A reader that must never cause that work (the UCT Agent's
`options.volatility` data kind) reads through the functions below instead: the entries each service's own cache holds
right now, under the service's own keys and its own expiry (`TTLCache.get`), or nothing. They never fetch, never fill a
cache, never wait on a build and change no state.

⚠️ COUPLING, stated: the cache objects (`vol._BARS`, `vol_surface._CACHE`, `vol_skew._CACHE`) and their keys
(`volbars::<SYM>`, `volsurf::<SYM>::` for the surface with no expiration picked, `rrbf::<SYM>`) are private to the services.
A rail fills each through the service's own function over invented vendor answers and reads it back here, so a rename fails
by name.

It lives beside the services and not inside them, so the services' own calls are unchanged.
"""
from __future__ import annotations

import datetime as _dt
from typing import Optional


def held_bars(sym: str) -> Optional[list]:
    """READ ONLY: the daily bars `vol.realized` last read for `sym` (kept `vol.BARS_TTL_S`), or None. Never reads bars."""
    from api.services.options_analytics import vol
    got = vol._BARS.get(f"volbars::{sym}")
    return list(got) if isinstance(got, list) and got else None


def held_realized(sym: str, today: Optional[str] = None) -> Optional[dict]:
    """READ ONLY: `vol.realized(sym)`'s own answer, worked out by its own pure helpers (`_bar_date`, `hv`) over the HELD
    bars only, or None when no bars are held. Today's (unfinished) session is left out exactly as the route leaves it out."""
    from api.services.options_analytics import vol
    bars = held_bars(sym)
    if bars is None:
        return None
    today = today or _dt.datetime.now(vol._ET).date().isoformat()
    rows = [(d, float(b["c"])) for b in bars if isinstance(b, dict) and (d := vol._bar_date(b)) and d != today and b.get("c")]
    closes = [c for _, c in rows]
    hv = {f"hv{n}": (round(v, 4) if (v := vol.hv(closes, n)) is not None else None) for n in vol.HV_WINDOWS}
    return {"symbol": sym, "label": "computed", "method": vol.HV_METHOD, "available": True, "hv": hv,
            "sessions": len(closes), "through": rows[-1][0] if rows else None}


def held_surface(sym: str) -> Optional[dict]:
    """READ ONLY: the implied-vol surface `vol_surface.get_surface(sym)` last built with no expiration picked (the one
    VOL's term structure and OVS's first view read; kept the chain's own 60 s), or None. Never reads a chain."""
    from api.services import vol_surface
    got = vol_surface._CACHE.get(f"volsurf::{sym}::")
    return dict(got) if isinstance(got, dict) and not got.get("error") else None


def held_term(sym: str) -> Optional[dict]:
    """READ ONLY: `vol.term_structure(sym)`'s own answer over the HELD surface only, or None."""
    s = held_surface(sym)
    if s is None:
        return None
    pts = [p for p in (s.get("term") or {}).get("points") or [] if isinstance(p, dict)]
    return {"symbol": sym, "label": "vendor", "iv_source_text": s.get("iv_source_text"), "as_of": s.get("served_at"),
            "basis": s.get("basis"), "spot": s.get("spot"),
            "points": [{"expiration": p.get("expiration"), "dte": p.get("dte"), "atm_iv": p.get("atm_iv"),
                        "atm_strike": p.get("atm_strike"), "t": p.get("t"), "reason": p.get("reason")} for p in pts],
            "missing": s.get("missing") or [], "expirations_listed": s.get("expirations_listed"),
            "expirations_sampled": s.get("expirations_sampled")}


def held_skew(sym: str) -> Optional[dict]:
    """READ ONLY: the RR / BF tenor table `vol_skew.rr_bf(sym)` last built (kept 60 s), or None. Never reads a chain."""
    from api.services.options_analytics import vol_skew
    got = vol_skew._CACHE.get(f"rrbf::{sym}")
    return dict(got) if isinstance(got, dict) else None
