"""The ETF look-through for the Terminal's ETF panel (gap audit D5): which ETFs hold a stock, and an ETF's
weight by sector and by country.

    get_held_by(sym)  -> {status, sym, read_at, source, check, held_by: {state, http_status, rows, total, cut, dropped}}
                         rows [largest weight first, at most ROWS_CAP: {etf, name, weight, shares, value}]
    get_weights(sym)  -> {status, sym, read_at, source, check, sectors: {...}, countries: {...}}
                         each {state, http_status, rows [largest first: {name, weight}], dropped}
      status  'ok' | 'computing' | 'failed' | 'off'
      a leg's state  'ok' | 'none' | 'not_in_plan' | 'not_configured' | 'rate_limited' | 'failed'
                     (`held_reads.fmp_leg`): `not_in_plan` is the vendor refusing the endpoint (401, 402, 403,
                     404, or the adapter's 24-hour refused window), an answer about OUR PLAN, never "none hold it"

⚠️ NOT CONFIRMED ON OUR PLAN (2026-11-28). The repo has never called these three FMP paths and holds no recorded
answer from them, and FMP's docs and pricing pages refuse automated reading. So the whole read is DARK behind
`ETF_EXPOSURE_ENABLED` (default off: every entry answers `off` and asks nothing), and the panel's words for
`not_in_plan` are "not on our data plan". ONE live call settles it, made by the owner on the web pod with the
switch still off: `fmp_client.get_etf_asset_exposure("AAPL")` (a list of rows = in plan; an `FMPAuthError` or a
402/403 = not), and the same for `get_etf_sector_weightings("SPY")`.

THE SOURCE is Financial Modeling Prep through the one adapter (`fmp_client`): `get_etf_asset_exposure`
(`/stable/etf/asset-exposure`), `get_etf_sector_weightings` (`/stable/etf/sector-weightings`) and
`get_etf_country_weightings` (`/stable/etf/country-weightings`). Licence: the register's T-39 row (member
display of ETF holdings, FMP, class LA under the display and licensing agreement); the adapter stamps
`data_class="etf_holdings"`, the class the existing holdings read uses.

THE FIELDS READ, defensively (each row: anything else is dropped): the fund `symbol` (or `etfSymbol`), its
`name` / `etfName` if given, `weightPercentage` (a number or a string such as "5.3%"; a PERCENT of the fund),
`sharesNumber`, `marketValue`; for weights `sector` or `country` and `weightPercentage`. A row without a fund
symbol (or a name) or without a weight is skipped and counted (`dropped`); a weight is never drawn as 0.

IT NEVER ASKS THE VENDOR ON A MEMBER'S REQUEST: one answer per stock per view is held here
(`held_reads.KeyedHeld`), built by ONE background thread, refreshed after `TTL_S` (a day: fund holdings are
published monthly at most), after `RETRY_S` when a leg failed. One stock costs at most one read a day (held by)
or two (weights), whatever the number of members.
"""
from __future__ import annotations

import math
import os
import re
import time
from typing import Any, Optional

from api.services import held_build
from api.services.held_reads import KeyedHeld, fmp_leg

FLAG = "ETF_EXPOSURE_ENABLED"
SOURCE = "Financial Modeling Prep"
ROWS_CAP = 50                 # funds listed for one stock; the rest are counted (`total`, `cut`)
WEIGHTS_CAP = 40
TTL_S = 24 * 3600
RETRY_S = 300
MAX_KEYS = 64
_FAILED = ("failed", "rate_limited")
_SYM = re.compile(r"^[A-Z0-9][A-Z0-9.\-]{0,11}$")


def enabled() -> bool:
    return os.environ.get("ETF_EXPOSURE_ENABLED", "0").strip() == "1"


def weight_of(v: Any) -> Optional[float]:
    """A percent from a number or a string like "5.3%" / "5.3"; None for anything else (never 0 for missing)."""
    if isinstance(v, bool) or v is None:
        return None
    if isinstance(v, str):
        v = v.strip().rstrip("%").strip()
        if not v:
            return None
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return f if math.isfinite(f) else None


def _number(v: Any) -> Optional[float]:
    if isinstance(v, bool) or v is None:
        return None
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return f if math.isfinite(f) else None


def _text(v: Any) -> Optional[str]:
    s = str(v).strip() if v is not None else ""
    return s or None


def shape_held_by(raw: Any, sym: str) -> dict:
    """The vendor's rows -> {rows, total, cut, dropped}; the stock itself is never listed as its own holder."""
    rows, dropped, seen = [], 0, set()
    for r in raw if isinstance(raw, list) else []:
        if not isinstance(r, dict):
            dropped += 1
            continue
        etf = (_text(r.get("symbol")) or _text(r.get("etfSymbol")) or "").upper()
        weight = weight_of(r.get("weightPercentage"))
        if not etf or not _SYM.match(etf) or weight is None:
            dropped += 1
            continue
        if etf == sym or etf in seen:
            continue
        seen.add(etf)
        rows.append({"etf": etf, "name": _text(r.get("name")) or _text(r.get("etfName")), "weight": weight,
                     "shares": _number(r.get("sharesNumber")), "value": _number(r.get("marketValue"))})
    rows.sort(key=lambda x: (-x["weight"], x["etf"]))
    return {"rows": rows[:ROWS_CAP], "total": len(rows), "cut": len(rows) > ROWS_CAP, "dropped": dropped}


def shape_weights(raw: Any, field: str) -> dict:
    """The vendor's rows -> {rows [{name, weight}], dropped}, largest first."""
    rows, dropped, seen = [], 0, set()
    for r in raw if isinstance(raw, list) else []:
        name = _text(r.get(field)) if isinstance(r, dict) else None
        weight = weight_of(r.get("weightPercentage")) if isinstance(r, dict) else None
        if not name or weight is None:
            dropped += 1
            continue
        if name in seen:
            continue
        seen.add(name)
        rows.append({"name": name, "weight": weight})
    rows.sort(key=lambda x: (-x["weight"], x["name"]))
    return {"rows": rows[:WEIGHTS_CAP], "cut": len(rows) > WEIGHTS_CAP, "dropped": dropped}


def _leg(fn, sym: str, shape) -> dict:
    state, value, status = fmp_leg(fn, sym)
    shaped = shape(value) if state == "ok" else shape(None)
    if state == "ok" and not shaped["rows"]:
        state = "none"            # it answered, and not one row could be read
    return {"state": state, "http_status": status, **shaped}


def _build_for(key):
    view, sym = key

    def build(_previous: Optional[dict] = None) -> tuple[dict, str]:
        from api.services import fmp_client as fc
        if view == "held_by":
            leg = _leg(fc.get_etf_asset_exposure, sym, lambda raw: shape_held_by(raw, sym))
            if leg["state"] in _FAILED:
                raise held_build.Stop("failed", "source", hold=RETRY_S, note=f"fmp etf exposure {sym} {leg['state']}")
            answer = {"status": "ok", "sym": sym, "read_at": held_build.now_iso(), "source": SOURCE, "held_by": leg}
            return answer, f"fmp etf exposure {sym} {leg['state']}:{len(leg['rows'])}"
        sectors = _leg(fc.get_etf_sector_weightings, sym, lambda raw: shape_weights(raw, "sector"))
        countries = _leg(fc.get_etf_country_weightings, sym, lambda raw: shape_weights(raw, "country"))
        if sectors["state"] in _FAILED and countries["state"] in _FAILED:
            raise held_build.Stop("failed", "source", hold=RETRY_S, note=f"fmp etf weights {sym} failed")
        answer = {"status": "ok", "sym": sym, "read_at": held_build.now_iso(), "source": SOURCE,
                  "sectors": sectors, "countries": countries}
        return answer, (f"fmp etf weights {sym} sectors={sectors['state']}:{len(sectors['rows'])} "
                        f"countries={countries['state']}:{len(countries['rows'])}")

    return build


def refresh_due(answer: dict, checked: float, now: Optional[float] = None) -> bool:
    """Pure: due after a day, or after five minutes when a leg failed or was rate-limited."""
    legs = [(answer or {}).get(k) or {} for k in ("held_by", "sectors", "countries")]
    ttl = RETRY_S if any(leg.get("state") in _FAILED for leg in legs) else TTL_S
    return ((time.time() if now is None else now) - float(checked or 0)) >= ttl


def _valid(held: dict) -> bool:
    return held.get("status") == "ok" and (isinstance(held.get("held_by"), dict) or isinstance(held.get("sectors"), dict))


_held = KeyedHeld("etf-exposure", _build_for, refresh_due, max_keys=MAX_KEYS, valid=_valid)


def _get(view: str, sym: str, wait_s: Optional[float]) -> dict:
    if not enabled():
        return {"status": "off", "sym": sym, "source": SOURCE}
    got = _held.get((view, sym), wait_s=wait_s)
    if got.get("status") != "ok":
        return {**got, "sym": sym, "source": SOURCE}
    return got


def get_held_by(sym: str, *, wait_s: Optional[float] = None) -> dict:
    """The ETFs that hold `sym` (an already-checked ticker). Never builds on the caller's thread."""
    return _get("held_by", sym, wait_s)


def get_weights(sym: str, *, wait_s: Optional[float] = None) -> dict:
    """An ETF's weight by sector and by country. Never builds on the caller's thread."""
    return _get("weights", sym, wait_s)


def reset_for_tests() -> None:
    _held.reset()
