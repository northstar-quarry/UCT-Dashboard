"""Today's daily row per ticker from the vendor's whole-market snapshot `day` (moved here from bars_live_store
2026-12-21, unchanged; bars_live_store re-exports it, so bars-api's daily writer and the minute frames' DAILY section
read the ONE parser). Pure: no import of the store, the fetch layer or the stream. stream-ingest's DAILY child
(minute_frame_publisher.snapshot_daily_rows) runs it, and this module is what its watch list names instead of
bars_live_store (128 commits in the month to 12-21, each a stream-ingest redeploy and a hole in every device's minute
frames: railway.ingest.json, tests/test_stream_ingest_skeleton.py).
"""
from __future__ import annotations

from typing import Iterable

from api.services.price_grain import px as _px
from api.services.vendor_symbols import app_symbol


def daily_rows_from_snapshot(tickers: Iterable[dict], today_ymd: int) -> list[tuple]:
    """Today's daily bar per ticker from the provider's whole-market snapshot `day`.
    A ticker with no regular-session print yet (zeros) gets no row: its newest stored
    daily bar (yesterday) is then the truth, exactly as the provider's daily series."""
    out = []
    for t in tickers:
        # ⛔ `BCpC` (Brunswick's preferred C) is not `BCPC` (Balchem): a lowercase-marked vendor
        # ticker has no app key. Upper-cased, the preferred's day bar replaced Balchem's on every
        # poll (2026-11-16/17: 20.55 against 171.48; api/services/vendor_symbols.py).
        sym = app_symbol(t.get("ticker"))
        day = t.get("day") or {}
        try:
            o, h, l, c, v = (float(day.get(k) or 0) for k in ("o", "h", "l", "c", "v"))
        except (TypeError, ValueError):
            continue
        o, h, l, c = _px(o), _px(h), _px(l), _px(c)   # the store's grain, so `_seed_last_from_store` compares like with like
        if not sym or min(o, h, l, c) <= 0:
            continue
        out.append((sym, today_ymd, o, h, l, c, int(v)))
    return out
