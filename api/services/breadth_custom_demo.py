"""⛔ DEV ONLY (BREADTH_CUSTOM_DEMO=1): a synthetic session of per-stock minutes for the localhost demo, so custom
breadth metrics can be built and drawn with the REAL engine (breadth_custom) when no live snapshot exists.

Never on production: `ensure_session` is a no-op unless the flag is set, and the routes only call it then.
"""
from __future__ import annotations

import os
from datetime import datetime, timedelta, timezone
from typing import Optional

import numpy as np

from api.services import breadth_custom as bc

N_STOCKS = 2400
EST = timezone(timedelta(hours=-5))          # December: the demo session is in standard time


def enabled() -> bool:
    return os.environ.get("BREADTH_CUSTOM_DEMO") == "1"


def _today_et() -> str:
    return datetime.now(EST).date().isoformat()


def ensure_session(session_date: Optional[str] = None) -> Optional[str]:
    """Seed today's (ET) synthetic session once; returns its date. No-op unless the dev flag is set."""
    if not enabled():
        return None
    day = session_date or _today_et()
    try:
        with bc._conn() as c:
            have = c.execute("SELECT COUNT(*) FROM frame WHERE session_date=?", (day,)).fetchone()[0]
    except Exception:                         # noqa: BLE001
        have = 0
    if have:
        return day
    seed(day)
    return day


def seed(day: str, n: int = N_STOCKS, minutes: int = 390, rng_seed: int = 20261204) -> None:
    rng = np.random.default_rng(rng_seed)
    tickers = [f"D{i:04d}" for i in range(n)]
    prev = np.exp(rng.normal(np.log(60), 0.8, n))                       # yesterday's closes
    hist = prev[:, None] * np.exp(np.cumsum(rng.normal(0, 0.018, (n, 260)), axis=1)[:, ::-1] * -1)
    hist[:, -1] = prev
    levels = {
        "tickers": tickers, "prev_close": prev,
        "ema20_prev": hist[:, -20:].mean(axis=1),
        "max52": hist[:, -251:].max(axis=1), "max52_ok": np.ones(n, bool),
        "min52": hist[:, -251:].min(axis=1), "min52_ok": np.ones(n, bool),
        "max20": hist[:, -19:].max(axis=1), "max20_ok": np.ones(n, bool),
        "min20": hist[:, -19:].min(axis=1), "min20_ok": np.ones(n, bool),
        "vol_avg20": np.exp(rng.normal(np.log(800_000), 0.9, n)),
        "sma_prev_sum": {w: hist[:, -(w - 1):].sum(axis=1) if w > 1 else np.zeros(n) for w in bc.SMA_WINDOWS},
        "sma_ok": {w: np.ones(n, bool) for w in bc.SMA_WINDOWS},
        "back": {b: hist[:, -b] for b in bc.BACK_BARS},
    }
    # the market: a weak open, a midday low, a rally into the close; each stock rides it with its own noise
    t = np.linspace(0, 1, minutes)
    market = 0.004 * np.sin(np.pi * t * 1.6 - 0.4) - 0.003 + 0.006 * t
    beta = rng.normal(1.0, 0.35, n)
    gap = rng.normal(0.0, 0.008, n)
    noise = np.cumsum(rng.normal(0, 0.0012, (n, minutes)), axis=1)
    px = prev[:, None] * np.exp(gap[:, None] + beta[:, None] * market[None, :] + noise)
    day_open = px[:, 0]
    hi = np.maximum.accumulate(px, axis=1)
    lo = np.minimum.accumulate(px, axis=1)
    vol = levels["vol_avg20"][:, None] * np.linspace(0.05, 1.0, minutes)[None, :] * rng.uniform(0.6, 1.6, n)[:, None]
    open_dt = datetime.fromisoformat(day).replace(hour=9, minute=30, tzinfo=EST)
    bc._last_frame_at.pop(day, None)
    for m in range(minutes):
        frame = {"tickers": tickers, "price": px[:, m], "day_open": day_open, "day_high": hi[:, m],
                 "day_low": lo[:, m], "volume": vol[:, m]}
        ts = int((open_dt + timedelta(minutes=m + 1)).timestamp())
        bc._last_frame_at.pop(day, None)
        bc.record_frame(day, frame, levels, now=ts)
