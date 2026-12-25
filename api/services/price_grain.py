"""The store's price grain, defined ONCE (2026-12-21): `bars_fetch.PRICE_DP` is this value (imported from here), and
`px` is `bars_fetch._px`. A module of its own so stream-ingest (minute_frame_publisher's DAILY child, through
snapshot_daily) applies the store's grain without importing bars_fetch or bars_live_store: a change to either of those
no longer redeploys stream-ingest (a redeploy is a Massive reconnect and a hole in the minute frames; railway.ingest.json).
"""
from __future__ import annotations

import os
from decimal import ROUND_HALF_UP, Decimal

#: decimals every stored price keeps (bars_fetch's "ONE NAME, SEVEN SITES": they all read it through bars_fetch.PRICE_DP)
PRICE_DP = 4


def px(value) -> float:
    """One price, at the store's declared precision (bars_fetch._px)."""
    return round(float(value), PRICE_DP)


# ── THE STREAM'S HALF TICKS, AT THE VENDOR'S OWN GRAIN (2026-12-24). ONE SWITCH: BARS_STREAM_PRICE_HALF_UP ──────────────
# WHY. The vendor's minute stream (`AM.*`) carries a sub-dollar price at up to 6 decimals, very often a HALF TICK: R2's
# minute frames hold them exactly (live1m/2026-12-18: CIRC 12:30 0.26335, SITC 11:05 0.74035, BAK 10:46 0.55695, PTIV
# 10:32 0.32635, NPWR 09:45 0.68055, FGL 15:27 0.69505). The vendor's own historical aggregates (REST 1m / 5m / 15m:
# what the worker stores and the device packs carry) hold the same bars at 4 decimals rounded HALF UP on the decimal
# value (0.2634, 0.7404, 0.557, 0.3264, 0.6806, 0.6951: FGL's 0.69505 -> 0.6951 is half up, not half even; over 87 half
# ticks of three frames the vendor's 1m held half up on all 84 not split-adjusted since, Python's round was one tick low
# on 41 of them and half even on 42). bars-api
# stores the stream's minute through `px` (Python's round of the BINARY double, ties to even), which puts every half
# tick whose double lies just under the half ONE TICK LOW (0.26335 is 0.263349999... -> 0.2633), and its 5m / 15m / 30m
# / 60m inherit it: the device paints the pack's (the vendor's) 0.2634, /api/bars answers 0.2633, and the switch counts
# a changed candle (CLEAN1222 class C: CIRC, ENLV, SITC, FGL, ICG, NPWR, PTIV, BAK, CYN).
# THE RULE, on: every AM bar's o / h / l / c is rounded to PRICE_DP decimals HALF UP on its decimal value (`px_half_up`)
# where the stream enters (`bars_live_ingest.universe_am_handler`, on stream-ingest), BEFORE both consumers: the push
# to bars-api (1m / 5m rows) and the minute frames (the devices' live rows: `serverPrice` of a 4-decimal price is that
# price). The lake's R5 (`tools/history_lake/intraday_truth.price4`, app `truthPrice`) is the same rule. A price already
# at 4 decimals is unchanged; a price off a half tick rounds as `px` does.
# THE SWITCH, read when the socket's handler is built (each connect): BARS_STREAM_PRICE_HALF_UP = "0" (default: off, the
# stream's prices as received, as before) | "1". Set on stream-ingest (where the universe feed runs).
HALF_UP_ENV = "BARS_STREAM_PRICE_HALF_UP"
_QUANT = Decimal(1).scaleb(-PRICE_DP)
#: Further than this from the nearest PRICE_DP price, a value is no tie: Python's round and half up agree.
_FAR = 0.4 * 10 ** -PRICE_DP


def stream_half_up() -> bool:
    """BARS_STREAM_PRICE_HALF_UP is on (default off)."""
    return os.environ.get("BARS_STREAM_PRICE_HALF_UP", "0").strip().lower() in ("1", "on", "true")


def px_half_up(value) -> float:
    """One price at PRICE_DP decimals, HALF UP on its shortest decimal form (the vendor's aggregates' rule): 0.26335 ->
    0.2634 where `px` gives 0.2633. NaN and +-inf come back as they are."""
    f = float(value)
    if f != f or f in (float("inf"), float("-inf")):
        return f
    r = round(f, PRICE_DP)
    if abs(f - r) < _FAR:
        return r
    return float(Decimal(repr(f)).quantize(_QUANT, rounding=ROUND_HALF_UP))


_AM_PRICES = ("o", "h", "l", "c")


def vendor_bar(bar: dict) -> dict:
    """A copy of one AM bar with its o / h / l / c at the vendor's grain (`px_half_up`); every other key, and a price
    that is not a number, as it is. The event itself is never changed (other listeners see it as received)."""
    out = dict(bar)
    for k in _AM_PRICES:
        x = out.get(k)
        if x is None or isinstance(x, bool):
            continue
        try:
            out[k] = px_half_up(x)
        except (TypeError, ValueError):
            pass
    return out
