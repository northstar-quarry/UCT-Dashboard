"""(owner 2026-12-09, custom columns "build it all", step 3) a stock's own multi-day history for custom columns: more
lookbacks, up / down days in a row, days since its 52-week closing high, 50-day average volume.

ONE implementation for both readers, so a column's live value and its history are the same arithmetic:
  live     `breadth_live.build_levels` keeps the LAST column of each series (the state as of yesterday's close)
  history  `breadth_custom_daily.block` shifts each series by one session (day t reads the state as of t − 1)

Every function takes closes / volumes as stocks × sessions (NaN where a stock did not trade) and returns the state
AFTER each session, the same shape. Pure numpy / pandas, no imports from the breadth modules."""
from __future__ import annotations

import numpy as np

#: lookbacks added for custom columns (the live read's own 5 / 21 / 65 stay where they were)
MORE_BACK = (2, 3, 10, 42, 126, 252)
HIGH_WINDOW = 252
VOL_WINDOW = 50


def streaks(c: np.ndarray) -> tuple:
    """(up, down): closes in a row above / below the close before, through each session. A missing session ends
    both (the stock did not trade: nothing in a row survives it)."""
    n, t = c.shape
    up = np.zeros((n, t))
    down = np.zeros((n, t))
    run_u = np.zeros(n)
    run_d = np.zeros(n)
    with np.errstate(invalid="ignore"):
        for j in range(1, t):
            a, b = c[:, j - 1], c[:, j]
            ok = ~np.isnan(a) & ~np.isnan(b)
            run_u = np.where(ok & (b > a), run_u + 1, 0.0)
            run_d = np.where(ok & (b < a), run_d + 1, 0.0)
            up[:, j], down[:, j] = run_u, run_d
    nan = np.isnan(c)
    up[nan] = np.nan
    down[nan] = np.nan
    up[:, 0] = np.where(nan[:, 0], np.nan, 0.0)
    down[:, 0] = np.where(nan[:, 0], np.nan, 0.0)
    return up, down


def _rolling_max(c: np.ndarray, window: int) -> np.ndarray:
    """The max of each trailing `window` (shorter at the start), NaN-skipping; NaN where the window has no value.
    By doubling (the max of two overlapping power-of-two windows): ~8 vector passes. pandas' rolling and scipy's
    filter over thousands of stock rows both took most of a second (measured 2026-12-09)."""
    x = np.where(np.isnan(c), -np.inf, c)

    def shift(a, k):
        out = np.full_like(a, -np.inf)
        if k < a.shape[1]:
            out[:, k:] = a[:, :-k] if k else a
        return out
    span, m = 1, x
    while span * 2 <= window:
        m = np.maximum(m, shift(m, span))
        span *= 2
    if span < window:                                # the rest: the span-window ending `window - span` sessions back
        m = np.maximum(m, shift(m, window - span))
    return np.where(np.isinf(m), np.nan, m)


def since_high(c: np.ndarray, window: int = HIGH_WINDOW) -> np.ndarray:
    """Sessions since the stock last closed at a `window`-session closing high (0 = it did, that session). NaN until
    it has one in the history given."""
    import pandas as pd
    rmax = _rolling_max(c, window)
    t = np.arange(c.shape[1], dtype=np.float64)
    with np.errstate(invalid="ignore"):
        at_high = ~np.isnan(c) & (c >= rmax)
    last = np.where(at_high, t[None, :], np.nan)
    last = pd.DataFrame(last.T).ffill().to_numpy().T
    out = t[None, :] - last
    out[np.isnan(c)] = np.nan
    return out


def vol_avg(v: np.ndarray, window: int = VOL_WINDOW) -> np.ndarray:
    """The average volume of the `window` sessions through each session (NaN-skipping, at least half present)."""
    import pandas as pd
    return pd.DataFrame(v.T).rolling(window, min_periods=max(1, window // 2)).mean().to_numpy().T


def _trailing(flags: np.ndarray) -> np.ndarray:
    """How many True values end each row (a row of all True counts them all)."""
    rev = flags[:, ::-1]
    first_false = np.argmin(rev, axis=1)
    return np.where(rev.all(axis=1), flags.shape[1], first_false).astype(np.float64)


def live_state(closes: np.ndarray, volumes: np.ndarray) -> dict:
    """The state as of the last completed session, per stock: what `build_levels` keeps. The LAST column of the
    series above, worked out for that column only (build_levels also runs in history sweeps: it must stay cheap);
    tests/test_breadth_custom_stock_history.py holds the two equal."""
    n, t = closes.shape
    nan = np.full(n, np.nan)
    out = {"back_more": {b: (closes[:, -b].copy() if b <= t else nan.copy()) for b in MORE_BACK}}
    if not t:
        out["up_streak"] = out["down_streak"] = out["since_max52"] = out["vol_avg50"] = nan.copy()
        return out
    last = closes[:, -1]
    dead = np.isnan(last)
    if t > 1:
        a, b = closes[:, :-1], closes[:, 1:]
        with np.errstate(invalid="ignore"):
            ok = ~np.isnan(a) & ~np.isnan(b)
            up, down = _trailing(ok & (b > a)), _trailing(ok & (b < a))
    else:
        up = down = np.zeros(n)
    out["up_streak"], out["down_streak"] = np.where(dead, np.nan, up), np.where(dead, np.nan, down)
    rmax = _rolling_max(closes, HIGH_WINDOW)
    with np.errstate(invalid="ignore"):
        at_high = ~np.isnan(closes) & (closes >= rmax)
    rev = at_high[:, ::-1]
    since = np.where(rev.any(axis=1), np.argmax(rev, axis=1).astype(np.float64), np.nan)
    out["since_max52"] = np.where(dead, np.nan, since)
    w = volumes[:, -VOL_WINDOW:]
    seen = np.count_nonzero(~np.isnan(w), axis=1)
    with np.errstate(invalid="ignore", divide="ignore"):
        out["vol_avg50"] = np.where(seen >= max(1, VOL_WINDOW // 2), np.nansum(w, axis=1) / np.maximum(seen, 1),
                                    np.nan)
    return out
