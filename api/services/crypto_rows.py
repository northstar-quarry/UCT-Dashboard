"""crypto_rows.py: a coin's row of a list, as `/api/live-prices` and `/api/crypto/rows` answer it (`routers/live_prices.py`
until 2026-12-26). Its own small module because bars-api writes the same rows while web restarts (`crypto_standin.py`), and
importing the price router there brought most of the site's code into that server (`tools/bars_api_closure.py`)."""
from __future__ import annotations

import math
import re

#: Reads as a currency pair by its shape alone (`app/src/lib/cryptoPairs.js` isPairShaped): no listed ticker is five
#: letters ending in USD.
_PAIR_SHAPED = re.compile(r"[A-Z0-9]{2,20}USD\Z")


def pair_shaped(sym) -> bool:
    return bool(_PAIR_SHAPED.match(str(sym or "").upper()))


def round_the_clock(sym) -> bool:
    """Does `sym` trade day and night: a coin, or a ratio whose every leg is one (BTCUSD/ETHUSD)?"""
    if pair_shaped(sym):
        return True
    from api.services import ratio_symbol
    ratio = ratio_symbol.parse(sym)
    return bool(ratio) and all(pair_shaped(x) for x in ratio.legs)


def price_text(v: float) -> str:
    """A coin's price in words (`app/src/lib/priceDecimals.js`, the same rule): `49,037.70`, `2.1436`, `0.000003612`."""
    a = abs(float(v))
    if a >= 10 or a == 0:
        digits = 2
    elif a >= 1:
        digits = 4
    else:
        digits = min(12, 3 - math.floor(math.log10(a)))
    return f"{v:,.{digits}f}"


def px(v):
    """A pair's price for a list row, with the decimals the lists write it in (`app/src/lib/priceDecimals.js`): cents from
    10 up, four decimals from 1 to 10 (rounded to cents, XRP at 2.1436 read "2.1400"), six significant digits below one."""
    if v is None:
        return None
    v = float(v)
    if abs(v) < 1:
        return float(f"{v:.6g}")
    return round(v, 2 if abs(v) >= 10 else 4)


def pair_row(q: dict) -> dict | None:
    """One `/api/live-prices` row from a pair's quote, or None while it has no price. The stock row's fields, read the
    way a market that never closes reads them: one session (`regular`), no extended-hours price."""
    try:
        price = float(q.get("price") or 0)
    except (TypeError, ValueError):
        return None
    if price <= 0:
        return None
    as_of = q.get("as_of")
    fetched = q.get("fetched_at")
    hi, lo = q.get("day_high"), q.get("day_low")
    pct = q.get("change_pct")
    return {
        **({"old": True} if q.get("old") else {}),       # not traded for an hour or more: `observed_at` says when it did
        "price": px(price),
        "change_pct": round(float(pct), 4) if pct is not None else None,
        "change": px(q.get("change")),
        "volume": int(q["volume"]) if q.get("volume") is not None else None,
        "day_open": px(q.get("open")),
        "day_high": px(max(float(hi), price)) if hi is not None else None,
        "day_low": px(min(float(lo), price)) if lo is not None else None,
        "prev_close": px(q.get("prev_close")),
        "day_close": px(price),
        "ext_price": None, "ext_session": None,
        "market_session": "regular", "ext_fresh": False, "ext_volume": None,
        "rth_close": None, "rth_volume": None,
        "observed_at": int(as_of) if as_of else None,
        "observed_ms": int(float(as_of) * 1000) if as_of else None,
        "last_trade_ms": None,
        "fetched_at_ms": int(float(fetched) * 1000) if fetched else None,
        "asset_class": "crypto",
        "source": q.get("source"),
    }


def pair_rows(pairs: list) -> dict:
    """{pair: row} for the pairs that have a price now. Never raises, never waits on a vendor."""
    out: dict = {}
    if not pairs:
        return out
    try:
        from api import crypto_bars
    except Exception:
        return out
    for tk in pairs:
        try:
            row = pair_row(crypto_bars.list_quote(tk))
        except Exception:
            row = None
        if row is not None:
            out[tk] = row
    return out
