"""flow_print_conditions.py — per-print OPRA condition codes for ONE contract.

WHY THIS EXISTS
---------------
⛔ **`flow.db` HAS NO CONDITION-CODE COLUMN.** The codes live only on the live WS
message and on Massive REST. So the alert drill-down cannot say "this print at
11:15:02 was a spread leg" from the database: it has to re-read the tape, the
same way `backfill_rest.py` re-reads it to heal a side at exact-ns.

What the database DOES carry is `massive_processor`'s CLUSTER tag in `Type`
(`ML/`, size-weighted by `ML_MIN_SIZE_FRAC`). That is the floor this module
improves on, never replaces:

  * **Always available, from flow.db:** "this aggregate is multi-leg".
  * **This module, when the vendor answers:** "which prints, and how much of the
    premium".

⭐ SO EVERY FAILURE PATH RETURNS None AND THE CALLER FALLS BACK TO THE CLUSTER
TAG. A missing key, a vendor 500, a timeout, a contract with no prints: the
receipt still renders and still warns, it just warns coarsely. A drill-down that
500s because a third party is slow would be a worse product than one that says
"multi-leg" without a breakdown.

⛔ THE CANCEL SET HERE IS THE WHOLE 201-207, DELIBERATELY. `updates_volume ==
false` is the vendor's own definition of a cancel and it is exactly those seven.
Three files in this repo hardcode a narrower set (`build_gap_fill_csv.py` omits
206; `build_patches.py` and `flow_heal_enrich.py` omit 202, 204 and 206), which
is a live defect and the §7 open item. New code does not inherit it. ⚠️ 208
(OPNL, "Opening Trade and Late") has `updates_volume: true`: it is a valid late
report and must NOT be dropped.

⚠️ 209 (AUTO) IS ON NEARLY EVERY TRADE AND IS NOT A SWEEP CODE. It is
informational. 219 (ISOI) is the sweep marker. 248 (EXHT) is an extended-hours
trade, NOT multi-leg: the multi-leg block is 232-247 complete.

⚠️ The cache is a CACHE, not a correctness guard, so a second web process
doubling it is harmless (contrast the per-process locks CLAUDE.md lists).
"""
from __future__ import annotations

import json
import logging
import os
import threading
import time
import urllib.parse
import urllib.request
from datetime import datetime, timedelta
from typing import Optional
from zoneinfo import ZoneInfo

logger = logging.getLogger(__name__)

_ET = ZoneInfo("America/New_York")

BASE = os.environ.get("MASSIVE_REST_BASE", "https://api.massive.com").rstrip("/")
API_KEY = os.environ.get("MASSIVE_API_KEY", "")
UA = {"User-Agent": "UCT-Massive/1.0 (+https://uctintelligence.com)"}

#: ⛔ The vendor's own cancel definition: `update_rules.consolidated.updates_volume
#: == false` is exactly 201-207. Pulled live from
#: `/v3/reference/conditions?asset_class=options` on 2026-11-30 (33 codes).
CANCEL = frozenset(range(201, 208))

#: 232-247, complete. 248 is EXHT and is NOT one of these.
MULTI_LEG = frozenset(range(232, 248))

#: 227-231 (SLAN/SLAI/SLCN/SLCI/SLFT).
SINGLE_LEG = frozenset(range(227, 232))

ISO = 219          # ISOI, the real sweep marker
AUTO = 209         # informational, on nearly every print, NEVER a sweep tell
EXHT = 248         # extended-hours trade

#: A closed session is immutable, so its answer can be held a long time. Today's
#: is still growing, so it cannot.
TTL_CLOSED_S = 12 * 3600
TTL_TODAY_S = 60

_CACHE: dict[tuple[str, str], tuple[float, Optional[list]]] = {}
_CACHE_LOCK = threading.Lock()
_CACHE_MAX = 512


def enabled() -> bool:
    """A key is the only requirement. There is no feature flag: the caller's
    flag already gates whether the receipt is reachable at all, and a second
    switch here would only create a state where the page loads and silently
    refuses to explain itself."""
    return bool(API_KEY)


def occ_symbol(symbol: str, cp: str, strike, exp_mdy: str) -> str:
    """`NVDA C 950 6/18/2027` to `O:NVDA270618C00950000`.

    Same construction as `backfill_rest._occ`, kept here rather than imported so
    a member-facing read does not pull in the backfill module's sqlite and
    threadpool imports.
    """
    m, d, y = [int(x) for x in str(exp_mdy).replace("-", "/").split("/")]
    c = "C" if str(cp).upper().startswith("C") else "P"
    k = int(round(float(strike) * 1000))
    return f"O:{str(symbol).upper().strip()}{y % 100:02d}{m:02d}{d:02d}{c}{k:08d}"


def _et_day_bounds_ns(date_iso: str) -> tuple[int, int]:
    """The whole ET calendar day in epoch ns.

    ⭐ The WHOLE day, not 09:30-16:00: condition 248 (EXHT) exists, so a session
    window would silently drop the extended-hours prints this module is partly
    here to identify.
    """
    day = datetime.strptime(date_iso, "%Y-%m-%d").date()
    start = datetime(day.year, day.month, day.day, 0, 0, 0, tzinfo=_ET)
    end = start + timedelta(days=1)
    return int(start.timestamp() * 1e9), int(end.timestamp() * 1e9) - 1


def _http_json(url: str) -> Optional[dict]:
    try:
        req = urllib.request.Request(url, headers=UA)
        with urllib.request.urlopen(req, timeout=12.0) as r:
            if r.status != 200:
                return None
            return json.loads(r.read().decode("utf-8"))
    except Exception:  # noqa: BLE001 - a vendor problem is a None, never a 500 here
        return None


def _fetch_raw(occ: str, start_ns: int, end_ns: int) -> Optional[list]:
    """Every print for the contract over the window, ascending, paginated.

    ⚠️ `apiKey=` QUERY PARAM, not a Bearer header: that is this vendor's auth on
    the REST surface and what every other caller in this repo uses. stdlib
    urllib, because `httpx` is absent from the flow-worker container and this
    module must stay importable there.
    """
    if not API_KEY:
        return None
    out: list = []
    url = (f"{BASE}/v3/trades/{urllib.parse.quote(occ)}"
           f"?timestamp.gte={start_ns}&timestamp.lte={end_ns}"
           f"&limit=50000&sort=timestamp&order=asc&apiKey={API_KEY}")
    for _ in range(20):  # page guard, same as backfill_rest
        d = _http_json(url)
        if d is None:
            # A failed page mid-walk would make a PARTIAL day look complete, and
            # a partial day understates the multi-leg share. Nothing is better.
            return None
        out.extend(d.get("results") or [])
        nxt = d.get("next_url")
        if not nxt:
            break
        url = nxt + ("" if "apiKey=" in nxt else f"&apiKey={API_KEY}")
    return out


def _as_conditions(raw) -> tuple[int, ...]:
    """⛔ THE WHOLE ARRAY, NEVER `conds[0]`. Keeping only the first code is the
    exact bug that silently hid cancel, ISO and multi-leg codes in the live path
    until `RawTrade.conditions` became a tuple."""
    if raw is None:
        return ()
    if isinstance(raw, (int, float)):
        return (int(raw),)
    try:
        return tuple(int(c) for c in raw)
    except (TypeError, ValueError):
        return ()


def classify(conditions) -> dict:
    """One print's condition array, read."""
    cs = set(_as_conditions(conditions))
    return {
        "conditions": sorted(cs),
        "is_cancel": bool(cs & CANCEL),
        "is_multi_leg": bool(cs & MULTI_LEG),
        "is_single_leg": bool(cs & SINGLE_LEG),
        "is_iso": ISO in cs,
        "is_extended_hours": EXHT in cs,
    }


def contract_prints(symbol: str, cp: str, strike, exp_mdy: str,
                    date_iso: str) -> Optional[list[dict]]:
    """Every non-cancelled print for one contract on one ET day, classified.

    Returns None whenever the tape cannot be read, so the caller falls back to
    flow.db's cluster `ML/` tag. Cancelled prints are dropped here, so a caller
    can sum what it gets without re-deriving the cancel set (which is how the
    three divergent copies of it happened).
    """
    try:
        occ = occ_symbol(symbol, cp, strike, exp_mdy)
    except (ValueError, TypeError, AttributeError):
        return None

    key = (occ, date_iso)
    today = datetime.now(_ET).date().isoformat()
    ttl = TTL_TODAY_S if date_iso >= today else TTL_CLOSED_S

    with _CACHE_LOCK:
        hit = _CACHE.get(key)
        if hit and (time.time() - hit[0]) < ttl:
            return hit[1]

    try:
        start_ns, end_ns = _et_day_bounds_ns(date_iso)
    except ValueError:
        return None

    raw = _fetch_raw(occ, start_ns, end_ns)
    if raw is None:
        return None

    prints: list[dict] = []
    for t in raw:
        tags = classify(t.get("conditions"))
        if tags["is_cancel"]:
            continue  # not real volume, never real premium
        size = int(t.get("size") or 0)
        price = float(t.get("price") or 0.0)
        prints.append({
            "ts_ns": int(t.get("sip_timestamp") or 0),
            "price": price,
            "size": size,
            "premium": size * price * 100.0,
            "exchange": t.get("exchange"),
            **tags,
        })

    with _CACHE_LOCK:
        if len(_CACHE) >= _CACHE_MAX:
            _CACHE.clear()  # a cache, not a ledger: dropping it costs one refetch
        _CACHE[key] = (time.time(), prints)
    return prints


def summarize(prints: Optional[list[dict]]) -> Optional[dict]:
    """The numbers the drill-down band needs, or None.

    ⭐ PREMIUM, not just size, because premium is the starker number and the one
    the alert itself quotes. Measured on the vendor's own unusual-activity feed
    for 2026-11-27: multi-leg was 20.0% of prints, 71.1% of size and **89.6% of
    premium**. A band that reports only a print count understates it fourfold.
    """
    if prints is None:
        return None
    n = len(prints)
    if n == 0:
        return {"prints": 0, "ml_prints": 0, "ml_size_pct": 0.0,
                "ml_premium_pct": 0.0, "ml_premium": 0.0, "premium": 0.0,
                "size": 0, "ml_size": 0, "iso_prints": 0}

    ml = [p for p in prints if p["is_multi_leg"]]
    size = sum(p["size"] for p in prints)
    prem = sum(p["premium"] for p in prints)
    ml_size = sum(p["size"] for p in ml)
    ml_prem = sum(p["premium"] for p in ml)
    return {
        "prints": n,
        "size": size,
        "premium": prem,
        "ml_prints": len(ml),
        "ml_size": ml_size,
        "ml_premium": ml_prem,
        "ml_size_pct": (ml_size / size * 100.0) if size else 0.0,
        "ml_premium_pct": (ml_prem / prem * 100.0) if prem else 0.0,
        "iso_prints": sum(1 for p in prints if p["is_iso"]),
    }


def cluster_is_multi_leg(flow_type: Optional[str]) -> bool:
    """The FALLBACK, straight off flow.db's `Type`.

    `massive_processor` writes `ML/` for a cluster whose multi-leg prints carry
    at least `ML_MIN_SIZE_FRAC` of its size. This is always available and needs
    no vendor call, so it is what the band renders when `contract_prints()`
    returns None.
    """
    return str(flow_type or "").upper().startswith("ML/")
