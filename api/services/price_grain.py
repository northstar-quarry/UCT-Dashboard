"""The store's price grain, defined ONCE (2026-12-21): `bars_fetch.PRICE_DP` is this value (imported from here), and
`px` is `bars_fetch._px`. A module of its own so stream-ingest (minute_frame_publisher's DAILY child, through
snapshot_daily) applies the store's grain without importing bars_fetch or bars_live_store: a change to either of those
no longer redeploys stream-ingest (a redeploy is a Massive reconnect and a hole in the minute frames; railway.ingest.json).
"""
from __future__ import annotations

#: decimals every stored price keeps (bars_fetch's "ONE NAME, SEVEN SITES": they all read it through bars_fetch.PRICE_DP)
PRICE_DP = 4


def px(value) -> float:
    """One price, at the store's declared precision (bars_fetch._px)."""
    return round(float(value), PRICE_DP)
