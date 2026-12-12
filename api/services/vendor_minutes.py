"""THE VENDOR'S 1m RANGE READ, PROVEN (moved here from minute_frame_publisher 2026-12-11, unchanged).

Pure: no import of the stream or the store. The minute-frame repair (`minute_frame_publisher`, which re-exports
every name) and the night fill (`bars_night_fill`) read the vendor's 1m through it. A caller here never pulls
`bar_stream` into its import closure (flow-worker reaches the night fill through bars_live_store:
tests/test_alert_taxonomy_price_level_projection.py).
"""
from __future__ import annotations


class RepairUnproven(Exception):
    """A vendor answer that does not PROVE what it says (minute_frame_publisher's header): the repair publishes nothing."""


def server_minute_row(bar: dict) -> tuple:
    """One vendor 1m aggregate as bars-api stores and serves it (`bars_fetch._fetch_intraday_range`: prices at the
    store's 4 dp, volume a whole number, a missing or null volume 0), as a frame row (o, h, l, c, v). The tests pin
    it equal to that read on the same answers; bars_fetch itself is not imported here (stream-ingest never loads the
    web stack: tests/test_stream_ingest_skeleton.py)."""
    v = bar.get("v")
    return (round(float(bar["o"]), 4), round(float(bar["h"]), 4), round(float(bar["l"]), 4),
            round(float(bar["c"]), 4), float(int(0 if v is None else v)))


def minute_aggs_path(vendor_sym: str, from_ms: int, to_ms: int) -> tuple:
    """The 1m range read bars-api makes (`bars_fetch._fetch_intraday_range`), as (path, params)."""
    return (f"/v2/aggs/ticker/{vendor_sym}/range/1/minute/{int(from_ms)}/{int(to_ms)}",
            {"adjusted": "true", "sort": "asc", "limit": 50000})


def vendor_minute_bars(get, get_next, vendor_sym: str, from_ms: int, to_ms: int, max_pages: int = 60) -> list:
    """Every 1m aggregate the vendor holds for `vendor_sym` in [from_ms, to_ms], PROVEN complete: every page status
    OK, every page read; an empty answer only by the server's own strict rule (bars_fetch `clean_empty`: one page,
    status OK, a result count of zero, no results). Anything else RAISES RepairUnproven (or the transport's error)."""
    path, params = minute_aggs_path(vendor_sym, from_ms, to_ms)
    data = get(path, params)
    out: list = []
    for page in range(max_pages):
        if not isinstance(data, dict) or data.get("status") != "OK":
            raise RepairUnproven(f"{vendor_sym}: status {data.get('status') if isinstance(data, dict) else None!r}")
        rows = data.get("results")
        if rows is None:
            rows = []
        if not isinstance(rows, list):
            raise RepairUnproven(f"{vendor_sym}: results is not a list")
        nxt = data.get("next_url")
        if page == 0 and not rows and not nxt:
            if data.get("resultsCount") != 0:
                raise RepairUnproven(f"{vendor_sym}: an empty answer without a zero count")
            return []
        out.extend(rows)
        if not nxt:
            if not out:
                # pages that all came back empty: bars_fetch does not call that clean either (only page 0 can be)
                raise RepairUnproven(f"{vendor_sym}: {page + 1} empty pages")
            return out
        data = get_next(nxt)
    raise RepairUnproven(f"{vendor_sym}: more than {max_pages} pages")
