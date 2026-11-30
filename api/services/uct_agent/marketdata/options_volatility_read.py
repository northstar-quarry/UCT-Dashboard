"""MD-1 kind `options.volatility` (owner: terminal-data, data wave 16) — one stock's volatility stats and surface, as held.

Three parts, each with its own state: the volatility stats (close-to-close realized volatility over 10, 20 and 30 sessions,
the 30-day constant-maturity implied volatility and the variance risk premium), the term structure (at-the-money IV by
expiration) and the skew (the 25- and 10-delta risk reversal and butterfly by expiration). The Agent half of the VOL and OVS
terminal functions, over the answers of `GET /api/options/vol/{sym}/realized`, `/interpolated-iv`, `/vrp`, `/term-structure`,
`/rr-bf` and `GET /api/research/options/{sym}/surface` (`api/services/options_analytics/vol.py`, `vol_skew.py`,
`api/services/vol_surface.py`), with the services' own field names.

⛔ ONLY WHAT THE SERVICES ALREADY HOLD, NEVER A BAR OR CHAIN READ (MD-1 §5). Every one of those routes builds on a miss: a
daily-bar read from the vendor, and a bounded fan-out of option-chain reads. A turn must not, so this adapter never calls
them. It reads through `options_analytics/vol_held.py`: the bars `vol.realized` last read (kept an hour), the surface
`vol_surface.get_surface` last built (kept the chain's own 60 s) and the skew table `vol_skew.rr_bf` last built (kept 60 s),
under each service's own keys and expiry, and works the stats out with the services' own pure functions
(`vol.hv`, `vol.interpolate_iv`) over those held answers only. provider_calls is always 0.

THE SWITCHES ARE THE ROUTES': `OPTIONS_VOL_ENDPOINTS_ENABLED` (the stats and the term structure), `OPTIONS_VOL_SURFACE_ENABLED`
with `OPTIONS_CHAIN_ENABLED` (OVS's surface, which also carries the term structure) and `OPTIONS_VOL_RR_BF_ENABLED` (the skew).
A part whose switches are off is `off`; all off is `unavailable`. Nothing held for any part is `unavailable`: never "no
volatility". A stat the held answers cannot give is null with its reason, never 0.

TIME (MD-1 §3): `as_of` is null with a note: the realized volatility runs through its last completed session (`through`), and
the term structure and the skew each carry when UCT built them from a chain (`built_at`), never the time of the read.
freshness `periodic`.

MODEL-ISOLATED (ADR-005; when in doubt, isolate): the vendor's option chain, IV and delta, and UCT's arithmetic over them. The
licensing register (docs/terminal-research/09-security-licensing-cost/licensing-register.md) row T-28 covers the chain, Greeks
and IV for display to members, restricted, and row T-14 is the vendor's numbers into a model, restricted.
⚰️ That was the class when this kind was written: T-14 is owner-authorized LA (2026-11-29); this kind stays isolated
until its own per-source PR under ADR-005's amendment.
Neither clears these
figures for a model provider. Shown to the member only; the capability is local-only.
"""
from __future__ import annotations

import os
from typing import Any, Optional

from api.services.uct_agent.marketdata import envelope as env
from api.services.uct_agent.marketdata.iv_history_read import _clean
from api.services.uct_agent.marketdata.short_interest import _day, _num, _read_at

KIND = "options.volatility"
SOURCE = "uct-options-volatility"
IV_DAYS = 30                                    # the VOL panel's own constant-maturity tenor
MAX_EXPIRATIONS = 12
STATS_SWITCH = "OPTIONS_VOL_ENDPOINTS_ENABLED"
SKEW_SWITCH = "OPTIONS_VOL_RR_BF_ENABLED"
SURFACE_SWITCHES = ("OPTIONS_CHAIN_ENABLED", "OPTIONS_VOL_SURFACE_ENABLED")
PARTS = ("stats", "term", "skew")
PART_WORDS = {"stats": "volatility stats", "term": "term structure", "skew": "skew table"}

NOTE_WHAT = ("{symbol}'s volatility as UCT holds it for the VOL and OVS panels: realized volatility computed from daily "
             "closes, and the vendor's implied volatility by expiration with UCT's arithmetic over it (the 30-day "
             "constant-maturity IV, the variance risk premium, the risk reversal and the butterfly). Not a forecast and "
             "not advice")
NOTE_AS_OF = ("`as_of` is null: each part carries its own time (the realized volatility runs through {through}; the term "
              "structure was built from a chain at {term_at}; the skew at {skew_at}, UCT's own time), never the time of the "
              "read")
NOTE_OFF = "the {part} is switched off on this server ({switch}), so it is not read"
NOTE_PART_NOT_HELD = ("the {part} for {symbol} is not held on this server (it is kept for {keep} after the {panel} panel "
                      "works it out), and this read never reads bars or an option chain")
NOTE_BASIS = "term structure: {basis}"
NOTE_CUT = "term structure: {total} expirations are held and the nearest {shown} are returned: the list is cut from the FAR end"
NOTE_MISSING = "term structure: {n} sampled expirations could not be read when it was built, and are left out"
NOTE_IV_REASON = "30-day IV: {reason}"
NOTE_ALL_OFF = ("options volatility is switched off on this server (none of OPTIONS_VOL_ENDPOINTS_ENABLED, "
                "OPTIONS_VOL_SURFACE_ENABLED or OPTIONS_VOL_RR_BF_ENABLED is on), so nothing is read. That is not the same "
                "as no volatility")
NOTE_NOT_HELD = ("{symbol}'s volatility is not held on this server, and this read never reads bars or an option chain. That "
                 "is not the same as no volatility. Open VOL or OVS for {symbol} in UCT, then ask again within a minute")
NOTE_FAILED = "the options volatility read failed; nothing is stated. That is not the same as no volatility"

_KEEP = {"stats": "an hour", "term": "a minute", "skew": "a minute"}
_PANEL = {"stats": "VOL", "term": "VOL or OVS", "skew": "OVS"}


def _on(name: str) -> bool:
    from api.services.options_analytics import flags
    return flags.is_on(name)


def _surface_on() -> bool:
    return all(os.environ.get(n, "").strip() == "1" for n in SURFACE_SWITCHES)   # options_chain.is_surface_enabled


def switches() -> dict:
    """Which part each route's switch lets this read: {part: bool}."""
    stats = _on(STATS_SWITCH)
    return {"stats": stats, "term": stats or _surface_on(), "skew": _on(SKEW_SWITCH)}


def validate(params: dict) -> Optional[str]:
    """Pure parameter check, run by the gateway BEFORE admission, so a malformed request spends no read."""
    if not isinstance(params, dict):
        return "the request must be an object"
    if _clean(params.get("symbol")) is None:
        return "`symbol` must be one US stock or fund ticker"
    return None


def held_answer(sym: str) -> dict:
    """READ ONLY: `{realized, term, skew}` from the services' own caches (`vol_held`), each None when not held."""
    from api.services.options_analytics import vol_held
    return {"realized": vol_held.held_realized(sym), "term": vol_held.held_term(sym), "skew": vol_held.held_skew(sym)}


def _point(p: Any) -> Optional[dict]:
    if not isinstance(p, dict) or _day(p.get("expiration")) is None:
        return None
    dte = p.get("dte")
    return {"expiration": _day(p["expiration"]), "dte": dte if isinstance(dte, int) and not isinstance(dte, bool) else None,
            "atm_iv": _num(p.get("atm_iv")), "atm_strike": _num(p.get("atm_strike")),
            "reason": p.get("reason") if isinstance(p.get("reason"), str) else None}


def _tenor(r: Any) -> Optional[dict]:
    if not isinstance(r, dict) or _day(r.get("expiration")) is None:
        return None
    out = {"expiration": _day(r["expiration"]), "dte": r.get("dte") if isinstance(r.get("dte"), int) else None,
           "atm_iv": _num(r.get("atm_iv"))}
    for tag in ("25d", "10d"):
        for f in ("call_iv", "put_iv", "rr", "bf"):
            out[f"{f}_{tag}"] = _num(r.get(f"{f}_{tag}"))
        out[f"reason_{tag}"] = r.get(f"reason_{tag}") if isinstance(r.get(f"reason_{tag}"), str) else None
    return out


def read_volatility(params: dict, ctx: dict) -> dict:  # noqa: ARG001 — no per-user state
    why = validate(params)
    if why:
        return env.unavailable(KIND, params, SOURCE, why)
    sym = _clean(params["symbol"])
    try:
        on = switches()
        if not any(on.values()):
            return env.unavailable(KIND, params, SOURCE, NOTE_ALL_OFF)
        got = held_answer(sym)
    except Exception:  # noqa: BLE001
        return env.unavailable(KIND, params, SOURCE, NOTE_FAILED)
    held = {"stats": on["stats"] and (got["realized"] is not None or got["term"] is not None),
            "term": on["term"] and got["term"] is not None, "skew": on["skew"] and got["skew"] is not None}
    if not any(held.values()):
        return env.unavailable(KIND, params, SOURCE, NOTE_NOT_HELD.format(symbol=sym))
    try:
        from api.services.options_analytics import vol
        notes, parts = [], {}
        switch_of = {"stats": STATS_SWITCH, "term": f"{STATS_SWITCH} or {' with '.join(SURFACE_SWITCHES)}", "skew": SKEW_SWITCH}
        term_at = skew_at = through = None
        for part in PARTS:
            if not on[part]:
                parts[part] = {"state": "off"}
                notes.append(NOTE_OFF.format(part=PART_WORDS[part], switch=f"{switch_of[part]} is not on"))
            elif not held[part]:
                parts[part] = {"state": "not_held"}
                notes.append(NOTE_PART_NOT_HELD.format(part=PART_WORDS[part], symbol=sym, keep=_KEEP[part], panel=_PANEL[part]))
        term = got["term"]
        if held["term"] or (held["stats"] and term is not None):
            term_at = _read_at(term.get("as_of"))
        if held["term"]:
            pts = sorted((x for x in (_point(p) for p in term.get("points") or []) if x), key=lambda x: x["expiration"])
            shown = pts[:MAX_EXPIRATIONS]
            missing = [m for m in term.get("missing") or [] if isinstance(m, dict)]
            parts["term"] = {"state": "held", "built_at": term_at, "spot": _num(term.get("spot")), "points": shown,
                             "count": len(shown), "total": len(pts), "cut": len(pts) > len(shown), "missing": len(missing),
                             "expirations_listed": term.get("expirations_listed") if isinstance(term.get("expirations_listed"), int) else None}
            if isinstance(term.get("basis"), str):
                notes.append(NOTE_BASIS.format(basis=term["basis"]))
            if parts["term"]["cut"]:
                notes.append(NOTE_CUT.format(total=len(pts), shown=len(shown)))
            if missing:
                notes.append(NOTE_MISSING.format(n=len(missing)))
        if held["stats"]:
            rv = got["realized"]
            hv = {k: _num((rv or {}).get("hv", {}).get(k)) for k in ("hv10", "hv20", "hv30")}
            through = _day((rv or {}).get("through"))
            iv = vol.interpolate_iv(term.get("points") or [], IV_DAYS) if term is not None else {"iv": None, "reason": None}
            iv30, hv30 = _num(iv.get("iv")), hv["hv30"]
            stats = {"state": "held", "realized": {"state": "held" if rv is not None else "not_held", **hv, "through": through,
                                                   "sessions": rv.get("sessions") if rv else None},
                     "iv30": iv30, "iv30_state": "held" if term is not None else "not_held", "iv30_built_at": term_at,
                     "vrp_points": round(iv30 - hv30, 4) if iv30 is not None and hv30 is not None else None}
            if term is not None and iv30 is None and isinstance(iv.get("reason"), str):
                notes.append(NOTE_IV_REASON.format(reason=iv["reason"]))
            parts["stats"] = stats
        if held["skew"]:
            sk = got["skew"]
            skew_at = _read_at(sk.get("served_at"))
            rows = sorted((x for x in (_tenor(r) for r in sk.get("tenors") or []) if x), key=lambda x: x["expiration"])
            parts["skew"] = {"state": "held", "built_at": skew_at, "spot": _num(sk.get("spot")), "tenors": rows[:MAX_EXPIRATIONS],
                             "count": min(len(rows), MAX_EXPIRATIONS), "total": len(rows), "cut": len(rows) > MAX_EXPIRATIONS}
        notes = [NOTE_WHAT.format(symbol=sym),
                 NOTE_AS_OF.format(through=through or "a session it does not give", term_at=term_at or "a time it does not give",
                                   skew_at=skew_at or "a time it does not give"), *notes]
        status = "ok" if all(p["state"] in ("held", "off") for p in parts.values()) else "partial"
        data = {"symbol": sym, "iv_days": IV_DAYS, **{p: parts[p] for p in PARTS}}
    except Exception:  # noqa: BLE001
        return env.unavailable(KIND, params, SOURCE, NOTE_FAILED)
    return env.make_envelope(KIND, params, status=status, freshness="periodic", as_of=None, source=SOURCE, data=data,
                             notes=notes, provider_calls=0)
