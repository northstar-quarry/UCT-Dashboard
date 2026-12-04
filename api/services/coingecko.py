"""The CoinGecko adapter: the ONE module that reaches CoinGecko's API.

The owner bought CoinGecko's Basic API plan on 2026-12-03 (commercial licence; register T-110,
licensing row ("coingecko", "crypto")). Paid plans must show the credit "Data provided by
CoinGecko" wherever the value is shown (`ATTRIBUTION`, linked to `ATTRIBUTION_URL`), so every
answer from here carries `source = "CoinGecko"` and a reader decides from that field.

Shape follows `fmp_client.py`: typed errors from `provider_errors.make_vendor_errors`, a
`ProviderResult` with provenance and the licensing class stamped, and the credential read ONLY
here (`is_configured()` is how a caller asks about it). The key travels in the
`x-cg-pro-api-key` header, never in a URL, and no message or log line ever carries it.

Budget (Basic: 100k credits a month, 300 calls a minute, 1 credit per call). One
`/simple/price` call prices every coin in `COIN_IDS` at once, the answer is held `QUOTE_TTL_S`
per process, only one request is ever in flight, a failure backs off before the next try, and
`DAILY_CALL_CAP` is a hard ceiling per process per UTC day. Worst case at the TTL: 2,880 calls a
day, about 86k a month, under the plan with room; the cap holds even if the TTL is ever lowered.

Unset `COINGECKO_API_KEY` = this module makes no call at all and `quote()` answers None, so
every caller keeps its previous behaviour.
"""
from __future__ import annotations

import logging
import os
import threading
import time
from typing import Any, Optional

import requests

from api.services import provider_errors as _pe
from api.services import provider_licensing_class as _plc

_logger = logging.getLogger(__name__)

VENDOR = "coingecko"
DATA_CLASS = "crypto"
#: The name a member is shown for where the price comes from.
SOURCE = "CoinGecko"
#: The credit the paid plan requires beside the value, and where it links.
ATTRIBUTION = "Data provided by CoinGecko"
ATTRIBUTION_URL = "https://www.coingecko.com"

_BASE_URL = "https://pro-api.coingecko.com/api/v3"
_KEY_ENV = "COINGECKO_API_KEY"
_KEY_HEADER = "x-cg-pro-api-key"

#: Our asset ids -> CoinGecko coin ids. All are priced by ONE call (1 credit).
COIN_IDS = {"btc": "bitcoin", "eth": "ethereum", "sol": "solana"}

TIMEOUT_S = 4
#: How long one answer is reused in this process (CoinGecko refreshes its price about every 10 s).
QUOTE_TTL_S = 30
#: After a failed call, how long before the next try (a 429 waits longer).
FAIL_BACKOFF_S = 30
RATE_LIMITED_BACKOFF_S = 120
#: Hard ceiling of calls per process per UTC day (Basic plan: 100k credits a month).
DAILY_CALL_CAP = 3000

_ERR = _pe.make_vendor_errors(VENDOR, class_prefix="CoinGecko")
CoinGeckoNotConfigured = _ERR.NotConfigured
CoinGeckoAuthError = _ERR.AuthError
CoinGeckoRateLimited = _ERR.RateLimited
CoinGeckoTransient = _ERR.Transient
CoinGeckoNotFound = _ERR.NotFound

_session = requests.Session()

_state_lock = threading.Lock()      # guards _state
_fetch_lock = threading.Lock()      # one request in flight per process
_state: dict = {"quotes": None, "fetched_at": None, "retry_after": 0.0, "day": None, "calls": 0}


def is_configured() -> bool:
    """Whether the CoinGecko credential is present. No module outside this one reads the key."""
    return bool((os.environ.get(_KEY_ENV) or "").strip())


def _now() -> float:
    return time.time()


# ── transport ──────────────────────────────────────────────────────────────────────────────

def _get_raw(path: str, params: dict, timeout: Optional[float] = None) -> Any:
    """One GET. The parsed JSON on a 200; a typed error for every other outcome. The key is
    sent as a header and never appears in an error message."""
    key = (os.environ.get(_KEY_ENV) or "").strip()
    if not key:
        raise _ERR.not_configured(f"{_KEY_ENV} not set")
    try:
        resp = _session.get(f"{_BASE_URL}{path}", params=params, headers={_KEY_HEADER: key},
                            timeout=timeout or TIMEOUT_S)
    except requests.exceptions.Timeout:
        raise _ERR.transient(f"CoinGecko {path} timed out") from None
    except requests.exceptions.RequestException as exc:
        raise _ERR.transient(f"CoinGecko {path} network error ({type(exc).__name__})") from None
    if resp.status_code == 429:
        raise _ERR.rate_limited(f"CoinGecko {path} rate-limited", status=429)
    if resp.status_code in (401, 403):
        raise _ERR.auth_error(f"CoinGecko {path} rejected ({resp.status_code})", status=resp.status_code)
    if resp.status_code >= 500:
        raise _ERR.transient(f"CoinGecko {path} server error ({resp.status_code})", status=resp.status_code)
    if resp.status_code != 200:
        raise _ERR.transient(f"CoinGecko {path} unexpected status {resp.status_code}", status=resp.status_code)
    try:
        return resp.json()
    except ValueError:
        raise _ERR.transient(f"CoinGecko {path} returned non-JSON body") from None


def _observed_at(raw: Any) -> Optional[float]:
    """The newest `last_updated_at` in the answer (CoinGecko's own time), None when absent."""
    if not isinstance(raw, dict):
        return None
    ts = [row.get("last_updated_at") for row in raw.values() if isinstance(row, dict)]
    ts = [float(t) for t in ts if isinstance(t, (int, float)) and not isinstance(t, bool)]
    return max(ts) if ts else None


def get_simple_price(coin_ids, *, timeout: Optional[float] = None) -> _pe.ProviderResult:
    """`/simple/price` in US dollars with the 24 h change and CoinGecko's own update time."""
    ids = ",".join(coin_ids)
    raw = _get_raw("/simple/price", {"ids": ids, "vs_currencies": "usd", "include_24hr_change": "true",
                                     "include_last_updated_at": "true"}, timeout=timeout)
    if not isinstance(raw, dict) or not any(isinstance(raw.get(c), dict) for c in coin_ids):
        raise _ERR.not_found("CoinGecko /simple/price: no data for this request")
    observed = _observed_at(raw)
    return _pe.ProviderResult(
        value=raw,
        provenance=_pe.ProvenanceRecord(vendor=VENDOR, source_activity="coingecko.get_simple_price",
                                        source_observed_at=observed),
        licensing_class=_plc.licensing_class_for(VENDOR, DATA_CLASS),
        freshness=_pe.freshness_from_observed_age(observed, normal="real_time"),
    )


# ── the held quote ─────────────────────────────────────────────────────────────────────────

def _num(v) -> Optional[float]:
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        return None
    f = float(v)
    return f if f == f and f not in (float("inf"), float("-inf")) else None


def _parse(raw: dict, fetched_at: float) -> dict:
    out = {}
    for asset, coin in COIN_IDS.items():
        row = raw.get(coin) if isinstance(raw, dict) else None
        price = _num(row.get("usd")) if isinstance(row, dict) else None
        if price is None or price <= 0:
            continue
        out[asset] = {"asset": asset, "coin_id": coin, "price": price,
                      "change_pct": _num(row.get("usd_24h_change")),
                      "as_of": _num(row.get("last_updated_at")),
                      "fetched_at": fetched_at, "source": SOURCE}
    return out


def _held_if_fresh(now: float) -> Optional[dict]:
    with _state_lock:
        q, at = _state["quotes"], _state["fetched_at"]
        if q is not None and at is not None and now - at <= QUOTE_TTL_S:
            return q
    return None


def quotes() -> tuple[Optional[dict], bool]:
    """(every coin's quote keyed by asset id, or None; whether THIS call spent a request).

    Held answers are reused for `QUOTE_TTL_S`; only one request runs at a time (a caller that
    arrives while one runs waits for it, bounded by the timeout, and reads its answer); after a
    failure nothing is asked until the back-off passes. Never raises."""
    if not is_configured():
        return None, False
    now = _now()
    held = _held_if_fresh(now)
    if held is not None:
        return held, False
    if not _fetch_lock.acquire(timeout=TIMEOUT_S + 1):
        return None, False
    try:
        now = _now()
        held = _held_if_fresh(now)
        if held is not None:
            return held, False
        day = time.strftime("%Y-%m-%d", time.gmtime(now))
        with _state_lock:
            if now < _state["retry_after"]:
                return None, False
            if _state["day"] != day:
                _state["day"], _state["calls"] = day, 0
            if _state["calls"] >= DAILY_CALL_CAP:
                return None, False
            _state["calls"] += 1
        try:
            res = get_simple_price(list(COIN_IDS.values()))
            parsed = _parse(res.value, now)
            if not parsed:
                raise _ERR.not_found("CoinGecko /simple/price: no usable price")
        except _pe.ProviderError as e:
            wait = RATE_LIMITED_BACKOFF_S if isinstance(e, _pe.ProviderRateLimited) else FAIL_BACKOFF_S
            with _state_lock:
                _state["retry_after"] = now + wait
            _logger.warning("[coingecko] price read failed: %s (status %s)", type(e).__name__, e.status)
            return None, True
        except Exception as e:  # noqa: BLE001 - a quote read never breaks a caller
            with _state_lock:
                _state["retry_after"] = now + FAIL_BACKOFF_S
            _logger.warning("[coingecko] price read failed: %s", type(e).__name__)
            return None, True
        with _state_lock:
            _state["quotes"], _state["fetched_at"], _state["retry_after"] = parsed, now, 0.0
        return parsed, True
    finally:
        _fetch_lock.release()


def quote(asset: str) -> Optional[dict]:
    """One coin's held quote (`btc`, `eth`, `sol`), or None (no key, a failure, no price)."""
    q, _called = quotes()
    return (q or {}).get(str(asset or "").strip().lower())


def budget() -> dict:
    """Calls spent today in this process against the cap (no key value, ever)."""
    with _state_lock:
        return {"day": _state["day"], "calls": _state["calls"], "daily_cap": DAILY_CALL_CAP,
                "ttl_s": QUOTE_TTL_S, "configured": is_configured()}


def _reset_for_tests() -> None:
    with _state_lock:
        _state.update({"quotes": None, "fetched_at": None, "retry_after": 0.0, "day": None, "calls": 0})
