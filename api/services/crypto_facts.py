"""crypto_facts.py: what the chart header, a watchlist's columns and the company card say about a COIN beyond its price
(2026-12-26, owner: "everything that you can do in regular stock charts i want to be able to do in crypto charts").

Every number is read from the coin's own daily candles, the ones its chart draws (`crypto_bars.held_candles`), and from the
coin list the board already keeps (`crypto_markets`). Nothing here asks a vendor, waits, or raises: a number that is not
known is None and the page shows its dash.

A coin's day is a UTC day and its year 365 of them, so "30 days" is 30 days where a stock's is 30 sessions.
⭐ ITS VOLUME IS IN DOLLARS ALREADY (measured on FMP, 2026-12-26: Bitcoin 26.2 billion on 12-25), so the average
dollar volume is their mean, the average volume is each day's over its close, and nothing here multiplies a volume by a price."""
from __future__ import annotations

import datetime as _dt
from typing import Dict, List, Optional

YEAR = 365
#: Enough for the year, the prior year's last close and the 200-day average.
HELD = 800
_BACK = {"1d": 1, "1w": 7, "1m": 30, "3m": 90, "5d": 5, "30d": 30, "60d": 60, "90d": 90}
_REFS = ("5d", "30d", "60d", "90d")
DAY_S = 86400
USUAL_DAYS, USUAL_LEAST = 30, 10


def _pair(sym) -> Optional[str]:
    from api import crypto_bars
    return crypto_bars.normalize(sym) if crypto_bars.is_pair(sym) else None


def split(symbols) -> tuple[list, list]:
    """(the coins, everything else), each in the order given."""
    coins, rest = [], []
    for s in symbols or []:
        try:
            coin = _pair(s) is not None
        except Exception:                         # noqa: BLE001 - not known to be a coin: the caller's own path
            coin = False
        (coins if coin else rest).append(s)
    return coins, rest


def _daily(pair: str) -> List[dict]:
    from api import crypto_bars
    return [b for b in crypto_bars.held_candles(pair, "D", HELD) if b["c"] > 0]


def _today() -> int:
    return int(_dt.datetime.now(_dt.timezone.utc).strftime("%Y%m%d"))


def _change(price: float, ref: Optional[float]) -> Optional[float]:
    return round((price / ref - 1.0) * 100.0, 2) if ref else None


def _year_base(bars: List[dict]) -> Optional[float]:
    """The last close before this year; None when no candle is held from before it."""
    year = bars[-1]["t"] // 10000
    return next((b["c"] for b in reversed(bars) if b["t"] // 10000 < year), None)


def _avg_volume(bars: List[dict], days: int) -> Optional[float]:
    """The mean volume of the last `days` FINISHED days, or None with fewer held."""
    today = _today()
    vols = [b["v"] for b in bars if b["t"] < today][-days:]
    return sum(vols) / days if len(vols) == days and sum(vols) > 0 else None


def _avg_coins(bars: List[dict], days: int) -> Optional[float]:
    """The same in coins, each day's dollars over that day's close (owner 2026-12-30: the average volume and the average
    dollar volume read as one number)."""
    return _avg_volume([{"t": b["t"], "v": b["v"] / b["c"] if b["c"] and b["c"] > 0 else 0.0} for b in bars], days)


def usual_volume_by_hour(pair: str) -> Optional[list]:
    """What this coin has usually traded by each hour of its UTC day: 25 running totals (00:00 .. 24:00), the mean of the last
    `USUAL_DAYS` finished days, or None with fewer than `USUAL_LEAST` whole days held.

    ⭐ ADDED UP FROM THE HOURLY CANDLES, never from the daily volume: today's volume is counted the hourly way (they agree within
    2%), and FMP's finished daily rows are counted another way (2026-12-16..25: Bitcoin's hours add to 1.2-1.4 times its daily
    row, Chainlink's to 0.55). Today over the daily average would call Bitcoin busy and Chainlink quiet every day."""
    from api import crypto_bars
    today = int(_dt.datetime.now(_dt.timezone.utc).timestamp()) // DAY_S * DAY_S
    days: Dict[int, list] = {}
    for b in crypto_bars.held_candles(pair, "60", 24 * (USUAL_DAYS + 2)):
        day, hour = b["t"] // DAY_S * DAY_S, b["t"] % DAY_S // 3600
        if day < today:
            days.setdefault(day, [None] * 24)[hour] = b["v"]
    whole = [days[d] for d in sorted(days) if None not in days[d] and sum(days[d]) > 0][-USUAL_DAYS:]
    if len(whole) < USUAL_LEAST:
        return None
    out, total = [0.0], 0.0
    for hour in range(24):
        total += sum(d[hour] for d in whole) / len(whole)
        out.append(round(total, 2))
    return out


def returns(sym) -> dict:
    """`watchlist_performance`'s row for a coin: the change over each period and the close it is measured from. A period the
    held candles do not reach is None, never "since the first one"."""
    bars = _daily(sym)
    refs = {k: (bars[-1 - n]["c"] if len(bars) > n else None) for k, n in _BACK.items()}
    refs["ytd"] = _year_base(bars) if bars else None
    out = {k: (_change(bars[-1]["c"], v) if bars else None) for k, v in refs.items()}
    out["refs"] = {k: refs[k] for k in _REFS}
    return out


def market_cap(sym) -> Optional[float]:
    """The coins in circulation (CoinGecko's cap over CoinGecko's price, read once a day) at the price on the chart now."""
    from api import crypto_bars
    from api.services import crypto_markets
    row = crypto_markets.held_row(sym)
    cap, at = (row or {}).get("market_cap"), (row or {}).get("price")
    if not cap or not at or at <= 0:
        return None
    price = crypto_bars.alert_quote(sym, ask=False).get("price") or at
    return float(cap) / float(at) * float(price)


def snapshot(pair: str, name: str) -> dict:
    """`/api/research/snapshot`'s answer for a coin: the route's empty shape, with what a coin does have."""
    from api.services.fundamentals import _fmt_billions
    try:
        cap = market_cap(pair)
    except Exception:                             # noqa: BLE001 - the card still opens
        cap = None
    return {"sym": pair, "name": name, "sector": None, "industry": None, "composite": None, "components": {}, "checkup": [],
            "method": None, "metrics": {"market_cap": _fmt_billions(cap)} if cap else {}}


def meta(sym) -> dict:
    """`/api/research/snapshot-batch`'s row for a coin."""
    from api import crypto_bars
    pair = _pair(sym)
    s = crypto_bars.stock_facts("snapshot", pair)
    bars = _daily(pair)
    return {"name": s["name"], "market_cap": s["metrics"].get("market_cap"), "next_earnings": None, "composite": None,
            "sector": None, "industry": None, "avg_vol_20d": _avg_volume(bars, 20), "avg_vol_30d": _avg_volume(bars, 30),
            "ipo_date": None, "usual_volume_by_hour": usual_volume_by_hour(pair)}


def column_facts(sym) -> dict:
    """`/api/watchlists/column-facts`'s fields a coin has, by the Screener's own arithmetic where a day is a day."""
    from api.services.screener import setup_score, technicals
    bars = _daily(sym)
    if not bars:
        return {}
    t = technicals.compute_technicals([{**b, "t": str(b["t"])} for b in bars])
    price = bars[-1]["c"]
    row = {k: t.get(k) for k in ("price", "pct_vs_ema20", "pct_vs_sma50", "pct_vs_sma200", "ma_stack", "adr_pct", "rsi14")}
    row["vol_updown_ratio"] = setup_score.compute(bars).get("vol_updown_ratio")
    row["chg_pct_ytd"] = _change(price, _year_base(bars))
    for key, days in (("chg_pct_3m", 91), ("chg_pct_6m", 182), ("chg_pct_1y", YEAR)):
        row[key] = _change(price, bars[-1 - days]["c"] if len(bars) > days else None)
    year = bars[-YEAR:]
    if len(year) == YEAR:
        row["dist_52w_high_pct"] = _change(price, max(b["h"] for b in year))
        row["dist_52w_low_pct"] = _change(price, min(b["l"] for b in year if b["l"] > 0))
    row["avg_volume_30d"], row["dollar_vol_30d"] = _avg_coins(bars, 30), _avg_volume(bars, 30)
    return row


def facts_for(symbols, fields) -> Dict[str, dict]:
    """{coin: {field: value}} for the coins among `symbols` that have candles. Never raises."""
    out: Dict[str, dict] = {}
    for s in split(symbols)[0]:
        try:
            row = column_facts(s)
        except Exception:                         # noqa: BLE001 - a coin with no numbers is a row of dashes
            row = {}
        if row:
            out[s] = {f: row.get(f) for f in fields}
    return out


def company(sym) -> Optional[dict]:
    """The Company panel's facts for a coin (`/api/fundamentals`, `/api/fundamentals-full`), or None for anything else (the
    caller's own path, unchanged). A coin has no earnings, float or filings: its card says what it does have."""
    pair = _pair(sym)
    if pair is None:
        return None
    from api import crypto_bars
    from api.services import crypto_markets
    row = crypto_markets.held_row(pair) or {}
    snap = crypto_bars.stock_facts("snapshot", pair)
    bars = _daily(pair)
    facts, r = column_facts(pair), returns(pair)
    year = bars[-YEAR:] if len(bars) >= YEAR else []
    high, low = (max(b["h"] for b in year), min(b["l"] for b in year)) if year else (None, None)
    cap, at = row.get("market_cap"), row.get("price")
    return {"symbol": pair, "asset_class": "crypto", "status": "ready", "name": snap["name"], "rank": row.get("rank"),
            "market_cap": snap["metrics"].get("market_cap"), "supply": cap / at if cap and at else None,
            "price": bars[-1]["c"] if bars else None, "fifty_two_week_high": high, "fifty_two_week_low": low,
            "week52_high": high, "week52_low": low, "avg_dollar_vol": facts.get("dollar_vol_30d"),
            "changes": {"1w": r["1w"], "1m": r["1m"], "3m": r["3m"], "ytd": r["ytd"], "1y": facts.get("chg_pct_1y")},
            "rsi14": facts.get("rsi14"), "adr_pct": facts.get("adr_pct"), "pct_vs_sma50": facts.get("pct_vs_sma50"),
            "pct_vs_sma200": facts.get("pct_vs_sma200")}


def peers(sym, n: int) -> Optional[dict]:
    """The coins beside this one: the biggest others, biggest first. None for anything that is not a coin."""
    pair = _pair(sym)
    if pair is None:
        return None
    from api.services import crypto_markets
    crypto_markets.held_row(pair)                  # the list, from this disk when memory holds none
    return {"seed": pair, "group_id": "crypto", "group_name": "Crypto", "source": "crypto",
            "peers": [{"sym": p} for p in crypto_markets.top_pairs(n + 1) if p != pair][:n]}
