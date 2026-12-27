"""The CoinGecko adapter: the ONE module that reaches CoinGecko's API.

The owner bought CoinGecko's Basic API plan on 2026-12-03 (commercial licence; register T-110,
licensing row ("coingecko", "crypto")). Paid plans must show the credit "Data provided by
CoinGecko" wherever the value is shown (`ATTRIBUTION`, linked to `ATTRIBUTION_URL`), so every
answer from here carries `source = "CoinGecko"` and a reader decides from that field.

Shape follows `fmp_client.py`: typed errors from `provider_errors.make_vendor_errors`, a
`ProviderResult` with provenance and the licensing class stamped, and the credential read ONLY
here (`is_configured()` is how a caller asks about it). The key travels in the
`x-cg-pro-api-key` header, never in a URL, and no message or log line ever carries it.

Budget (Basic: 100k credits a month, 300 calls a minute, 1 credit per REST call, 0.1 credit per
price update on the WebSocket stream; overage is OFF on the account, so going over means an
outage, never a charge). ⭐ THE NUMBERS ARE ONE TABLE KEYED BY PLAN (`PLAN_BUDGETS`), picked by
`COINGECKO_PLAN` (`basic` when unset or unknown; `analyst` = the 500k plan). Switching plans is
that one variable (read at process start: set it, and the redeploy it causes applies it). The
figures below are Basic's. Two spenders share the plan, each with its own HARD daily ceiling:

  REST (`DAILY_CALL_CAP` = 1,500 calls a UTC day): one `/simple/price` call prices every coin in
      `COIN_IDS` at once and is held `QUOTE_TTL_S` (60 s): at most 1,440 calls a day, plus the
      four `/coins/markets` pages `crypto_live` reads about once a day to name pairs' coins, and
      the two pages `crypto_markets` reads about once a day for the top list (500 coins, so 150
      of them have an FMP pair; retried at most every 3 hours after a miss).
      `quote(asset)` answers from the live stream instead whenever it holds a fresh price.
  STREAM (`STREAM_DAILY_CREDIT_CAP` = 1,700 credits = 17,000 updates a UTC day): the live chart
      prices (`api/services/crypto_live.py`). Worst case one coin streamed all day at CoinGecko's
      fastest (~10 s) is 8,640 updates = 864 credits; the cap stops the stream for the rest of
      the UTC day (charts fall back to FMP's bars, about 2 minutes behind).

  COINS (`COIN_DAILY_CALL_CAP` = 2,400 calls, 2026-12-27): the prices and candles of the coins FMP does not carry
      (`api/services/crypto_gecko.py`). It spends what the other two leave: ⛔ the three TOGETHER stay under
      `DAY_CREDITS` (REST + STREAM), and `KEPT_FOR_OTHERS` of it is never the coins'.

  Worst month: 31 x (1,500 + 1,700) = 99,200 credits, under the 100,000 plan. The counts are
  kept on disk (`<DATA_DIR>/coingecko_budget.json`) so a deploy or restart does not reset them.

Unset `COINGECKO_API_KEY` = this module makes no call at all and `quote()` answers None, so
every caller keeps its previous behaviour.
"""
from __future__ import annotations

import json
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
#: 60 s since the live stream joined the plan (2026-12-04): it halves the strip's worst case.
QUOTE_TTL_S = 60
#: After a failed call, how long before the next try (a 429 waits longer).
FAIL_BACKOFF_S = 30
RATE_LIMITED_BACKOFF_S = 120
#: ⭐ THE BUDGET, ONE ROW PER PLAN. Each row: the plan's monthly credits, and the two HARD daily
#: ceilings this app spends inside it (REST calls, stream credits). 31 x (REST + stream) must fit
#: the month (`budget()` reports it; tests/test_crypto_quality.py pins every row). The owner buys a
#: plan; `COINGECKO_PLAN` names it here (`basic` when unset or unknown: the smaller one, never more).
PLAN_BUDGETS = {
    # Basic (bought 2026-12-03): 31 x (1,500 + 1,700) = 99,200 <= 100,000
    "basic": {"monthly_credits": 100_000, "rest_calls_per_day": 1_500, "stream_credits_per_day": 1_700, "coin_calls_per_day": 2_400},
    # Analyst (500k a month): 31 x (2,000 + 14,000) = 496,000 <= 500,000. The REST side barely moves
    # (the strip is held 60 s); the rest goes to the live stream (140,000 updates a day).
    "analyst": {"monthly_credits": 500_000, "rest_calls_per_day": 2_000, "stream_credits_per_day": 14_000, "coin_calls_per_day": 10_000},
}
PLAN_ENV = "COINGECKO_PLAN"
DEFAULT_PLAN = "basic"


def plan_name() -> str:
    """The plan named by `COINGECKO_PLAN` (any case), or `basic` when unset or not in the table."""
    raw = (os.environ.get("COINGECKO_PLAN") or "").strip().lower()
    return raw if raw in PLAN_BUDGETS else DEFAULT_PLAN


#: The plan this process budgets for (read once at start; a variable change redeploys the service).
PLAN = plan_name()
#: Hard ceiling of REST calls per UTC day (see the module doc).
DAILY_CALL_CAP = PLAN_BUDGETS[PLAN]["rest_calls_per_day"]
#: The live price stream (WebSocket, channel C1 `CGSimplePrice`): its cost and its daily ceiling.
STREAM_CREDIT_PER_UPDATE = 0.1
STREAM_DAILY_CREDIT_CAP = PLAN_BUDGETS[PLAN]["stream_credits_per_day"]
#: The coins FMP does not carry (`crypto_gecko`), and what the three spenders may use together in one UTC day.
COIN_DAILY_CALL_CAP = PLAN_BUDGETS[PLAN]["coin_calls_per_day"]
DAY_CREDITS = DAILY_CALL_CAP + STREAM_DAILY_CREDIT_CAP
KEPT_FOR_OTHERS = 300
#: The plan's monthly credits; `budget()` proves the two daily ceilings fit inside it.
PLAN_MONTHLY_CREDITS = PLAN_BUDGETS[PLAN]["monthly_credits"]
STREAM_URL = "wss://stream.coingecko.com/v1"
STREAM_CHANNEL = "CGSimplePrice"
STREAM_OPEN_TIMEOUT_S = 10

_ERR = _pe.make_vendor_errors(VENDOR, class_prefix="CoinGecko")
CoinGeckoNotConfigured = _ERR.NotConfigured
CoinGeckoAuthError = _ERR.AuthError
CoinGeckoRateLimited = _ERR.RateLimited
CoinGeckoTransient = _ERR.Transient
CoinGeckoNotFound = _ERR.NotFound

_session = requests.Session()

_state_lock = threading.Lock()      # guards _state
_fetch_lock = threading.Lock()      # one request in flight per process
_state: dict = {"quotes": None, "fetched_at": None, "retry_after": 0.0, "day": None, "calls": 0,
                "stream_updates": 0, "coin_calls": 0, "ledger_loaded": False, "ledger_dirty": 0}

#: The websockets library logs the opening handshake (headers included) at DEBUG. The stream is
#: opened with THIS logger, which never emits, so no log level anywhere can print the key header.
_quiet_ws_logger = logging.getLogger("api.services.coingecko.stream_quiet")
_quiet_ws_logger.propagate = False
_quiet_ws_logger.setLevel(logging.CRITICAL + 1)
_quiet_ws_logger.addHandler(logging.NullHandler())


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


def open_price_stream(timeout: Optional[float] = None):
    """One WebSocket connection to CoinGecko's price stream (a `websockets` sync connection), the
    key in the `x-cg-pro-api-key` header (never the URL's query string, which the docs also allow).
    Typed errors only; no message carries the key or the library's own exception text."""
    key = (os.environ.get(_KEY_ENV) or "").strip()
    if not key:
        raise _ERR.not_configured(f"{_KEY_ENV} not set")
    try:
        from websockets.sync.client import connect
    except Exception:                             # noqa: BLE001 - the library is in requirements.txt
        raise _ERR.transient("CoinGecko stream: websockets library unavailable") from None
    try:
        return connect(STREAM_URL, additional_headers={_KEY_HEADER: key},
                       open_timeout=timeout or STREAM_OPEN_TIMEOUT_S, close_timeout=2,
                       max_size=2 ** 20, logger=_quiet_ws_logger)
    except Exception as exc:                      # noqa: BLE001 - mapped to a typed error below
        status = getattr(getattr(exc, "response", None), "status_code", None)
        if status == 429:
            raise _ERR.rate_limited("CoinGecko stream rate-limited", status=429) from None
        if status in (401, 403):
            raise _ERR.auth_error(f"CoinGecko stream rejected ({status})", status=status) from None
        raise _ERR.transient(f"CoinGecko stream connect failed ({type(exc).__name__})",
                             status=status) from None


def stream_subscribe_message() -> str:
    """The ActionCable subscribe frame for the C1 channel (docs.coingecko.com/websocket/cgsimpleprice)."""
    return json.dumps({"command": "subscribe", "identifier": json.dumps({"channel": STREAM_CHANNEL})})


def stream_tokens_message(coin_ids, action: str) -> str:
    """`set_tokens` (start streaming these coins, in US dollars) or `unset_tokens` (stop them)."""
    data = {"coin_id": sorted(coin_ids), "action": action}
    if action == "set_tokens":
        data["vs_currencies"] = ["usd"]
    return json.dumps({"command": "message", "identifier": json.dumps({"channel": STREAM_CHANNEL}),
                       "data": json.dumps(data)})


def get_coins_markets(page: int, per_page: int = 250, *, timeout: Optional[float] = None) -> list:
    """One page of `/coins/markets` in US dollars, biggest market value first: `[{id, symbol,
    name, ...}]`. One REST call against `DAILY_CALL_CAP` (raises `CoinGeckoRateLimited` when the
    day's calls are spent: the cap is the plan's, not a vendor 429, but a caller treats it the same)."""
    if not _charge_rest_call(_now()):
        raise _ERR.rate_limited("CoinGecko daily call cap reached")
    raw = _get_raw("/coins/markets", {"vs_currency": "usd", "order": "market_cap_desc",
                                      "per_page": str(int(per_page)), "page": str(int(page))},
                   timeout=timeout)
    if not isinstance(raw, list):
        raise _ERR.transient("CoinGecko /coins/markets: no list")
    return raw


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


# ── the credit ledger (REST calls + stream updates, per UTC day, kept on disk) ──────────────

def _ledger_path() -> Optional[str]:
    """Where the day's counts are kept, or None (no data volume here, or a test run)."""
    if os.environ.get("PYTEST_CURRENT_TEST"):
        return None
    root = os.environ.get("DATA_DIR", "/data")
    return os.path.join(root, "coingecko_budget.json") if os.path.isdir(root) else None


def _ledger_roll(now: float) -> None:
    """Load the counts once, and start a new UTC day's. Caller holds `_state_lock`."""
    if not _state["ledger_loaded"]:
        _state["ledger_loaded"] = True
        path = _ledger_path()
        if path:
            try:
                with open(path, "r", encoding="utf-8") as fh:
                    saved = json.load(fh)
                if isinstance(saved, dict) and isinstance(saved.get("day"), str):
                    _state["day"] = saved["day"]
                    _state["calls"] = max(_state["calls"], int(saved.get("calls") or 0))
                    _state["stream_updates"] = max(_state["stream_updates"], int(saved.get("stream_updates") or 0))
                    _state["coin_calls"] = max(_state["coin_calls"], int(saved.get("coin_calls") or 0))
            except FileNotFoundError:
                pass
            except Exception as e:                # noqa: BLE001 - an unreadable ledger starts at zero
                _logger.warning("[coingecko] budget ledger unreadable: %s", type(e).__name__)
    day = time.strftime("%Y-%m-%d", time.gmtime(now))
    if _state["day"] != day:
        _state["day"], _state["calls"], _state["stream_updates"], _state["coin_calls"] = day, 0, 0, 0
        _state["ledger_dirty"] = 1


def _ledger_save(force: bool = False) -> None:
    """Write the counts (every 25 changes, and on demand). Caller holds `_state_lock`."""
    if not _state["ledger_dirty"] or (not force and _state["ledger_dirty"] < 25):
        return
    _state["ledger_dirty"] = 0
    path = _ledger_path()
    if not path:
        return
    try:
        tmp = path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump({"day": _state["day"], "calls": _state["calls"],
                       "stream_updates": _state["stream_updates"], "coin_calls": _state["coin_calls"]}, fh)
        os.replace(tmp, path)
    except Exception as e:                        # noqa: BLE001 - memory still holds the counts
        _logger.warning("[coingecko] budget ledger save failed: %s", type(e).__name__)


def _spent() -> float:
    """Credits the three spenders used today. Caller holds `_state_lock` and rolled the ledger."""
    return _state["calls"] + _state["coin_calls"] + _state["stream_updates"] * STREAM_CREDIT_PER_UPDATE


def _charge_rest_call(now: float) -> bool:
    """Spend one REST call from today's `DAILY_CALL_CAP`; False (nothing spent) when it is used up."""
    with _state_lock:
        _ledger_roll(now)
        if _state["calls"] >= DAILY_CALL_CAP or _spent() >= DAY_CREDITS:
            return False
        _state["calls"] += 1
        _state["ledger_dirty"] += 25          # a REST call is rare: write it at once
        _ledger_save()
        return True


def _coin_calls_left() -> int:
    return max(0, int(min(COIN_DAILY_CALL_CAP - _state["coin_calls"], DAY_CREDITS - KEPT_FOR_OTHERS - _spent())))


def coin_calls_left(now: Optional[float] = None) -> int:
    """Calls the coins FMP does not carry may still make today."""
    with _state_lock:
        _ledger_roll(_now() if now is None else now)
        return _coin_calls_left()


def _coin_call(path: str, params: dict, timeout: float = 10) -> Any:
    """One call for those coins, counted first. Typed errors only."""
    if not is_configured():
        raise _ERR.not_configured(f"{_KEY_ENV} not set")
    with _state_lock:
        _ledger_roll(_now())
        if _coin_calls_left() <= 0:
            raise _ERR.rate_limited("CoinGecko daily coin call cap reached")
        _state["coin_calls"] += 1
        _state["ledger_dirty"] += 25
        _ledger_save()
    return _get_raw(path, params, timeout=timeout)


def get_coin_prices(ids) -> dict:
    """{coin id: {usd, last_updated_at}} for every id, in one call."""
    raw = _coin_call("/simple/price", {"ids": ",".join(ids), "vs_currencies": "usd", "include_last_updated_at": "true",
                                       "precision": "full"}, TIMEOUT_S * 2)
    if not isinstance(raw, dict):
        raise _ERR.transient("CoinGecko /simple/price: no answer")
    return raw


def get_category(category: str) -> list:
    """The 250 biggest coins of one of CoinGecko's categories."""
    raw = _coin_call("/coins/markets", {"vs_currency": "usd", "order": "market_cap_desc", "per_page": "250", "page": "1",
                                        "category": category})
    if not isinstance(raw, list) or not raw:
        raise _ERR.transient("CoinGecko category: no list")
    return raw


def get_ohlc(coin_id: str, days: int, interval: Optional[str] = None) -> list:
    """Candles [[CLOSE time in ms, o, h, l, c]]: `daily` up to 180 days and `hourly` up to 90 on Basic; without an interval
    one day is in half hours."""
    raw = _coin_call(f"/coins/{coin_id}/ohlc", {"vs_currency": "usd", "days": str(int(days)), "precision": "full",
                                                **({"interval": interval} if interval else {})})
    if not isinstance(raw, list):
        raise _ERR.transient("CoinGecko ohlc: no list")
    return raw


def get_day_prices(coin_id: str) -> list:
    """The last day's prices, one about every five minutes: [[time in ms, price]]."""
    raw = _coin_call(f"/coins/{coin_id}/market_chart", {"vs_currency": "usd", "days": "1", "precision": "full"})
    if not isinstance(raw, dict) or not isinstance(raw.get("prices"), list):
        raise _ERR.transient("CoinGecko market_chart: no prices")
    return raw["prices"]


def stream_updates_cap() -> int:
    """Price updates the stream may receive in one UTC day (`STREAM_DAILY_CREDIT_CAP` / cost)."""
    return int(round(STREAM_DAILY_CREDIT_CAP / STREAM_CREDIT_PER_UPDATE))


def stream_allowance(now: Optional[float] = None) -> int:
    """Stream updates left today (0 = the stream must stay closed until the next UTC day)."""
    with _state_lock:
        _ledger_roll(_now() if now is None else now)
        left = min(stream_updates_cap() - _state["stream_updates"], round((DAY_CREDITS - _spent()) / STREAM_CREDIT_PER_UPDATE))
        return max(0, int(left))


def charge_stream_update(n: int = 1, now: Optional[float] = None) -> bool:
    """Count `n` received stream updates (each 0.1 credit). False once today's cap is reached:
    the caller closes the stream. (An update already received is counted even past the cap:
    the ledger records what CoinGecko billed.)"""
    with _state_lock:
        _ledger_roll(_now() if now is None else now)
        _state["stream_updates"] += int(n)
        _state["ledger_dirty"] += int(n)
        _ledger_save()
        return _state["stream_updates"] < stream_updates_cap() and _spent() < DAY_CREDITS


def flush_ledger() -> None:
    with _state_lock:
        _ledger_save(force=True)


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
        with _state_lock:
            if now < _state["retry_after"]:
                return None, False
        if not _charge_rest_call(now):
            return None, False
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


def _streamed_quote(asset: str, now: float) -> Optional[dict]:
    """The live stream's price for this coin when it is fresh (no REST call is spent), else None."""
    coin = COIN_IDS.get(asset)
    if not coin:
        return None
    try:
        from api.services import crypto_live
        row = crypto_live.latest_coin(coin, max_age_s=QUOTE_TTL_S)
    except Exception:                             # noqa: BLE001 - the REST path stays
        return None
    if not row:
        return None
    return {"asset": asset, "coin_id": coin, "price": row["price"], "change_pct": row.get("change_pct"),
            "as_of": row.get("as_of"), "fetched_at": row.get("received_at"), "source": SOURCE}


def quote(asset: str) -> Optional[dict]:
    """One coin's quote (`btc`, `eth`, `sol`), or None (no key, a failure, no price): the live
    stream's when it holds a fresh one (a chart is streaming that coin), else the held REST answer."""
    a = str(asset or "").strip().lower()
    if is_configured():
        streamed = _streamed_quote(a, _now())
        if streamed is not None:
            return streamed
    q, _called = quotes()
    return (q or {}).get(a)


def budget() -> dict:
    """Calls spent today in this process against the cap (no key value, ever)."""
    with _state_lock:
        return {"plan": PLAN, "day": _state["day"], "calls": _state["calls"], "daily_cap": DAILY_CALL_CAP,
                "ttl_s": QUOTE_TTL_S, "configured": is_configured(),
                "stream_updates": _state["stream_updates"], "stream_updates_cap": stream_updates_cap(),
                "stream_daily_credit_cap": STREAM_DAILY_CREDIT_CAP,
                "stream_credits": round(_state["stream_updates"] * STREAM_CREDIT_PER_UPDATE, 1),
                "coin_calls": _state["coin_calls"], "coin_calls_cap": COIN_DAILY_CALL_CAP, "day_credits_used": round(_spent(), 1),
                "worst_month_credits": 31 * (DAILY_CALL_CAP + STREAM_DAILY_CREDIT_CAP),
                "plan_monthly_credits": PLAN_MONTHLY_CREDITS}


def _reset_for_tests() -> None:
    with _state_lock:
        _state.update({"quotes": None, "fetched_at": None, "retry_after": 0.0, "day": None, "calls": 0,
                       "stream_updates": 0, "coin_calls": 0, "ledger_loaded": False, "ledger_dirty": 0})
