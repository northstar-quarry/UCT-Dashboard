"""MD-1 kind `crypto.quote` (W1-C C-03, builder-c): a cryptocurrency's own price (Bitcoin, Ether, Solana).

The source is CoinGecko (`api/services/coingecko.py`, bought by the owner 2026-12-03, register T-110), read through
its OWN licensing pair for this use, `("coingecko", "ai_processing")` (T-111): this kind's values can reach a model,
and member display (T-110) is not AI use. That row is `U` until the owner answers, so `asset_quotes` still declines
honestly ("I don't have a licensed source for cryptocurrency prices") and `_coingecko` is never called. Moving T-111
to LA is the one-line switch; the fetch below then serves with `source = "coingecko"` and CoinGecko's own time.

FMP's crypto row (T-109) and Yahoo's (T-72, `X`) are NOT agent sources: FMP's is member display only (an agent
source may not name a display-only row, tests/test_provider_licensing_restate.py) and Yahoo has no licence. A fund's
share price (BTC, ETHA…) is NEVER presented as the coin's price (MD-1 §4.7.3 fund rule).
"""
from __future__ import annotations

import datetime as _dt

from api.services import coingecko
from api.services.uct_agent.marketdata import asset_classes, asset_quotes

KIND = asset_classes.CRYPTO_KIND

validate = asset_quotes.validate_for(KIND)

#: Older than this (by CoinGecko's own `last_updated_at`) the value is served as `delayed` with its age.
LIVE_WITHIN_S = 120


def _iso(epoch) -> str | None:
    if not isinstance(epoch, (int, float)) or isinstance(epoch, bool):
        return None
    return _dt.datetime.fromtimestamp(float(epoch), _dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _coingecko(asset: str) -> dict:
    """One asset from CoinGecko's held answer (one request per `QUOTE_TTL_S` for every coin)."""
    if not coingecko.is_configured():
        raise RuntimeError("CoinGecko is not configured")
    q, called = coingecko.quotes()
    row = (q or {}).get(asset)
    if not row:
        raise RuntimeError(f"CoinGecko gave no price for {asset}")
    as_of = row.get("as_of")
    age = max(0.0, coingecko._now() - as_of) if isinstance(as_of, (int, float)) else None
    live = age is not None and age <= LIVE_WITHIN_S
    return {"value": row["price"], "change_pct": row.get("change_pct"), "as_of": _iso(as_of),
            "freshness": "live" if live else "delayed", "delay_s": None if live else (round(age) if age is not None else None),
            "unit": "USD", "provider_calls": 1 if called else 0}


def _no_feed(asset: str) -> dict:  # noqa: ARG001 — never reached while every row is out of force
    raise RuntimeError("no crypto feed is wired")


SOURCES = [("coingecko", "ai_processing", _coingecko), ("massive", "crypto", _no_feed), ("yahoo", "crypto", _no_feed)]


def read_crypto_quote(params: dict, ctx: dict) -> dict:  # noqa: ARG001 — no per-user state
    return asset_quotes.read_asset(KIND, params, SOURCES)
