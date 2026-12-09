"""Admin read: the stream's health as the no-trade watermark's switch-on gate needs it (2026-12-08, #4354).

Two numbers decide whether `INGEST_NO_TRADE_WATERMARK` may be turned on, and both sit behind service tokens a browser
cannot present:
  * bars-api `GET /internal/live-status` (`bars_live_store.status()`): `late_rows`, the rows written more than
    LIVE_LATE_S after their bucket closed (rows the quiet-name proof had already vouched for), and `late_rows_past_s`,
    how far past that margin they were, per tf;
  * stream-ingest `GET /status` (PUSH_SECRET bearer): `am_first_lag_ms`, how long after each minute's end its first AM
    bar arrived (minute_frame_publisher), the vendor epoch and the socket's up-state.

This route asks both SERVER-SIDE with the tokens web already holds (PUSH_SECRET for both; BARS_ORIGIN_URL for bars-api;
STREAM_INGEST_URL for ingest, the feed client's own default when unset) and returns only those aggregates. Each side
has its own TIMEOUT_S and its own error: one failing never fails the other. Admin only. ⛔ Never returns a token, a URL
or an upstream body.
"""

from __future__ import annotations

import asyncio
import os
import time
from typing import Any, Optional
from urllib.parse import urlsplit, urlunsplit

from fastapi import APIRouter, Depends

from api.middleware.auth_middleware import require_admin

router = APIRouter(prefix="/api/admin", tags=["admin-stream-health"])

#: Per side; the two run concurrently, so the route answers within about this.
TIMEOUT_S = 2.5


def _ingest_status_url() -> Optional[str]:
    """The ingest `/status` URL on the feed's own host and port (the feed URL web's feed client uses)."""
    from api.services import feed_client
    raw = (os.environ.get("STREAM_INGEST_URL") or feed_client.DEFAULT_URL).strip()
    try:
        u = urlsplit(raw)
    except ValueError:
        return None
    scheme = {"ws": "http", "wss": "https", "http": "http", "https": "https"}.get(u.scheme)
    if not scheme or not u.netloc:
        return None
    return urlunsplit((scheme, u.netloc, "/status", "", ""))


def _bars_status_url() -> Optional[str]:
    origin = (os.environ.get("BARS_ORIGIN_URL") or "").strip().rstrip("/")
    return f"{origin}/internal/live-status" if origin else None


def _client():
    """One short-lived client per side (an admin read: nothing to pool). Tests hand in a transport here."""
    import httpx
    return httpx.AsyncClient(timeout=httpx.Timeout(TIMEOUT_S, connect=min(1.0, TIMEOUT_S)), follow_redirects=False)


def _headers() -> dict:
    from api.bars_auth import bars_service_headers     # `Authorization: Bearer <PUSH_SECRET>`, {} when unset
    return bars_service_headers()


async def _fetch(url: Optional[str], missing: str) -> tuple[Optional[dict], Optional[str], Optional[float]]:
    """(json, None, ms) or (None, a short reason, ms). The reason never carries the URL, a token or the body."""
    if url is None:
        return None, f"not configured: {missing}", None
    headers = _headers()
    if not headers:
        return None, "not configured: PUSH_SECRET", None
    import httpx
    t0 = time.perf_counter()
    try:
        async with _client() as c:
            r = await asyncio.wait_for(c.get(url, headers=headers), timeout=TIMEOUT_S)
        ms = round((time.perf_counter() - t0) * 1000.0, 1)
        if r.status_code != 200:
            return None, f"http {r.status_code}", ms
        body = r.json()
        if not isinstance(body, dict):
            return None, "not a json object", ms
        return body, None, ms
    except (asyncio.TimeoutError, httpx.TimeoutException):
        return None, "timeout", round((time.perf_counter() - t0) * 1000.0, 1)
    except Exception as e:  # noqa: BLE001 - one side's failure is that side's answer
        return None, type(e).__name__, round((time.perf_counter() - t0) * 1000.0, 1)


def _get(d: Any, *path: str) -> Any:
    for p in path:
        if not isinstance(d, dict):
            return None
        d = d.get(p)
    return d


def _bars_view(st: dict) -> dict:
    return {
        "enabled": st.get("enabled"),
        "stream_alive": st.get("stream_alive"),
        "epoch_ms": st.get("epoch_ms"),
        "last_push_age_s": st.get("last_push_age_s"),
        "live_late_s": st.get("live_late_s"),
        "late_rows": st.get("late_rows"),
        "late_rows_past_s": st.get("late_rows_past_s"),      # None from a bars-api older than this PR
        "proof_refused_tickers": st.get("proof_refused_tickers"),
        "proof_unnamed_batches": st.get("proof_unnamed_batches"),
        "m1_alive": _get(st, "m1", "m1_alive"),
    }


def _ingest_view(st: dict) -> dict:
    uni = _get(st, "runtime", "upstream", "universe")
    return {
        "feed_epoch": st.get("epoch"),
        "uptime_s": st.get("uptime_s"),
        "vendor_socket": st.get("vendor_socket"),
        "upstream_connected": _get(st, "runtime", "upstream", "connected"),
        "clients": len(st["clients"]) if isinstance(st.get("clients"), dict) else None,
        "vendor_epoch_ms": _get(uni, "epoch_ms"),
        "watermark_ms": _get(uni, "watermark_ms"),
        "am_first_lag_ms": _get(uni, "minute_frames", "am_first_lag_ms"),   # None while the publisher is off
        # the AM bars' lag past their minute's end (bar_stream): this minute's max, the last minute's, the worst seen
        "am_lag_ms": _get(st, "runtime", "upstream", "am_lag_ms"),
        # #4354: AMs that came for a minute the watermark had already stated (each voids its key's stamp); None before
        "wm_late": _get(st, "runtime", "no_trade_watermark", "wm_late"),
        "no_trade_watermark": _get(st, "runtime", "no_trade_watermark"),   # #4354 onward; None before
    }


@router.get("/stream-health")
async def stream_health(_admin: dict = Depends(require_admin)) -> dict:
    (bars, bars_err, bars_ms), (ing, ing_err, ing_ms) = await asyncio.gather(
        _fetch(_bars_status_url(), "BARS_ORIGIN_URL"),
        _fetch(_ingest_status_url(), "STREAM_INGEST_URL"),
    )
    return {
        "at": int(time.time()),
        "timeout_s": TIMEOUT_S,
        "bars_api": {"ok": bars is not None, "error": bars_err, "ms": bars_ms,
                     **(_bars_view(bars) if bars is not None else {})},
        "stream_ingest": {"ok": ing is not None, "error": ing_err, "ms": ing_ms,
                          **(_ingest_view(ing) if ing is not None else {})},
        "configured": {"PUSH_SECRET": bool((os.environ.get("PUSH_SECRET") or "").strip()),
                       "BARS_ORIGIN_URL": bool((os.environ.get("BARS_ORIGIN_URL") or "").strip()),
                       "STREAM_INGEST_URL": bool((os.environ.get("STREAM_INGEST_URL") or "").strip())},
    }
