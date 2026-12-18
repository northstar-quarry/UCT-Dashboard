"""Serve the Earnings Pack (`api/services/earnings_pack.py`) to browsers.

  GET /api/earningspack/manifest          which version and shards exist ({"available": false}
                                          until the worker has published one). Short cache.
  GET /api/earningspack/changed           companies whose numbers moved since the pack was built.
  GET /api/earningspack/coverage          ADMIN: tonight's coverage report and its history.
  GET /api/earningspack/tonight           ADMIN: the report-night board (newswire, vendor, table, late).
  POST /api/earningspack/rebuild/{t}      ADMIN: rebuild one company now (the scorecard's automatic fix).
  GET /api/earningspack/sources/{t}       ADMIN: what each check holds for one company, and how old it is.
  GET /api/earningspack/{version}/{idx}   one gzipped shard. IMMUTABLE: the version is a hash of
                                          what is in it, so a browser never asks twice.

⛔ Gated like the bars packs although one company's record is not: this is every company's at once.
"""
import json
import threading
import time

from fastapi import APIRouter, Depends
from fastapi.responses import Response

from api.bars_auth import require_bars_access
from api.middleware.auth_middleware import require_admin
from api.services import data_sync, earnings_coverage, earnings_filed, earnings_flash, earnings_live, earnings_pack

router = APIRouter(prefix="/api/earningspack", tags=["earningspack"])

_MANIFEST_HEADERS = {"Cache-Control": "private, max-age=120", "Vary": "Accept-Encoding"}
_SHARD_HEADERS = {"Cache-Control": "private, max-age=31536000, immutable",
                  "Vary": "Accept-Encoding", "Content-Encoding": "gzip"}
_NO_CACHE = {"Cache-Control": "no-store, max-age=0"}

# The live pack is a few MB: held here so a morning of sign-ins is one storage read, not one each.
_lock = threading.Lock()
_manifest = {"at": 0.0, "body": None}
_shards: dict = {}


def _reset() -> None:
    """Test seam."""
    with _lock:
        _manifest.update(at=0.0, body=None)
        _shards.clear()


@router.get("/manifest")
def manifest(_access: dict = Depends(require_bars_access)):
    with _lock:
        body = _manifest["body"] if time.monotonic() - _manifest["at"] < 120 else None
    if body is None:
        body = data_sync.get_bytes(f"{earnings_pack.PREFIX}/latest.json")
        if not body:
            return Response(content='{"available":false}', media_type="application/json",
                            headers=_NO_CACHE)
        with _lock:
            _manifest.update(at=time.monotonic(), body=body)
    return Response(content=body, media_type="application/json", headers=_MANIFEST_HEADERS)


@router.get("/coverage")
def coverage(_admin: dict = Depends(require_admin)):
    """Every company complete, noted or missing with its reason; the totals day by day."""
    return Response(json.dumps(earnings_coverage.current()), media_type="application/json", headers=_NO_CACHE)


@router.get("/tonight")
def tonight(day: str | None = None, _admin: dict = Depends(require_admin)):
    """Every company that reported on `day` (ET, default today): when each source had it, and the late."""
    from datetime import date, datetime
    try:
        day = date.fromisoformat(day).isoformat() if day else datetime.now(earnings_live._ET).date().isoformat()
    except ValueError:
        return Response(json.dumps({"error": "day is YYYY-MM-DD"}), status_code=400, media_type="application/json")
    return Response(json.dumps(earnings_live.board(day)), media_type="application/json", headers=_NO_CACHE)


@router.get("/release-times")
def release_times(_admin: dict = Depends(require_admin)):
    """ADMIN: how the vendor's press-release times compare with the SEC filing times for the companies
    read both ways, and whether they are trusted yet for companies with no filing time (earnings_time)."""
    from api.services import earnings_time
    return Response(json.dumps(earnings_time.checks()), media_type="application/json", headers=_NO_CACHE)


@router.post("/rebuild/{ticker}")
def rebuild(ticker: str, _admin: dict = Depends(require_admin)):
    """ADMIN: rebuild one company's record now, from every source, and keep it if it is whole (the
    held record stays when the build fails). The scorecard's automatic fix: a figure that disagrees
    with the filing is rebuilt once and checked again."""
    from api.services import earnings_intel as ei
    sym = (ticker or "").upper().strip()
    if not sym or len(sym) > 12 or not all(c.isalnum() or c in ".-" for c in sym):
        return Response(json.dumps({"error": "bad ticker"}), status_code=400, media_type="application/json")
    fresh = ei.refresh_earnings(sym)
    body = {"ticker": sym, "rebuilt": fresh is not None,
            "retrieved_at": ((fresh or {}).get("meta") or {}).get("retrieved_at")}
    return Response(json.dumps(body), media_type="application/json", headers=_NO_CACHE)


@router.get("/sources/{ticker}")
def sources(ticker: str, finnhub: bool = False, week: str | None = None,
            _admin: dict = Depends(require_admin)):
    """ADMIN: each check's held figures for one company ({kind: {"value", "age_s"}}, null where none):
    the filings, the releases, the calendar's consensus. A nightly check reads why a record shows what
    it shows here (ARGX's missing estimate, 2026-12-13, could not be told from the record alone)."""
    import importlib
    from api.services import fundamentals_snapshot_store as snap_store
    sym = (ticker or "").upper().strip()
    if not sym or len(sym) > 12 or not all(c.isalnum() or c in ".-" for c in sym):
        return Response(json.dumps({"error": "bad ticker"}), status_code=400, media_type="application/json")
    out = {}
    kinds = list(earnings_pack._SOURCES) + [("earnings_calendar_estimates", "_KIND"), ("earnings_foreign", "_SEEN"),
                                            ("earnings_time", "_KIND")]
    for mod, attr in kinds:
        try:
            held = snap_store.get(getattr(importlib.import_module(f"api.services.{mod}"), attr), sym)
        except Exception:  # noqa: BLE001 -- one source never hides the others
            held = None
        out[f"{mod}.{attr}"] = {"value": held[0], "age_s": round(held[1])} if held else None
    body = {"ticker": sym, "sources": out}
    if finnhub:
        body["finnhub"] = _finnhub_view(sym, week)
    return Response(json.dumps(body, default=str), media_type="application/json", headers=_NO_CACHE)


def _finnhub_view(sym: str, week: str | None) -> dict:
    """What Finnhub's earnings calendar says of one company now (its own ask, four months ahead), and,
    for `week` (its first day), how many rows the whole week's answer carries and whether the company
    is among them: whether the nightly read can see it (ARGX, 2026-12-14: no row kept two nights)."""
    from datetime import date, timedelta
    from api.services import earnings_calendar_estimates as ece
    from api.services.finnhub_client import fh_get
    today = date.today()
    out: dict = {}
    try:
        got = fh_get("/calendar/earnings", {"from": today.isoformat(),
                                            "to": (today + timedelta(days=120)).isoformat(), "symbol": sym}, timeout=15)
        out["own"] = (got or {}).get("earningsCalendar") if isinstance(got, dict) else got
    except Exception as e:  # noqa: BLE001 -- a view, never an error page
        out["own_error"] = str(e)[:200]
    if week:
        try:
            start = date.fromisoformat(week)
            rows = ece._ask(ece._fetch, start, start + timedelta(days=6)) or []
            out["week"] = {"rows": len(rows), "full_at": ece.FULL,
                           "has": [r for r in rows if str(r.get("symbol") or "").upper().replace(".", "-") == sym],
                           "first": min((str(r.get("date")) for r in rows), default=None),
                           "last": max((str(r.get("date")) for r in rows), default=None)}
        except Exception as e:  # noqa: BLE001
            out["week_error"] = str(e)[:200]
    return out


@router.get("/changed")
def changed(since: float = 0, _access: dict = Depends(require_bars_access)):
    """{symbol: when its record was rebuilt} for every company that has reported since `since`.
    And {symbol: preliminary quarter} for each whose result only the newswire has so far, and
    {symbol: {at, url}} for each whose earnings release the SEC has accepted (last 36 hours).
    Asked several times a minute; from memory, and almost always empty."""
    return Response(content=json.dumps({"changed": earnings_live.changed(since), "flash": earnings_flash.current(),
                                        "filed": earnings_filed.waiting(earnings_live.changed_at)}),
                    media_type="application/json", headers=_NO_CACHE)


@router.get("/{version}/{idx}")
def shard(version: str, idx: str, _access: dict = Depends(require_bars_access)):
    """Validated so it can only ever name a shard of a pack, never an arbitrary object."""
    if not idx.isdigit() or int(idx) >= earnings_pack.NUM_SHARDS \
            or not (version.isascii() and version.isalnum()) or len(version) > 40:
        return Response(status_code=404, headers=_NO_CACHE)
    key = f"{earnings_pack.PREFIX}/{version}/{int(idx):03d}.json.gz"
    with _lock:
        body = _shards.get(key)
    if body is None:
        body = data_sync.get_bytes(key)
        if not body:
            return Response(status_code=404, headers=_NO_CACHE)
        with _lock:
            if len(_shards) >= 2 * earnings_pack.NUM_SHARDS:
                _shards.clear()
            _shards[key] = body
    return Response(content=body, media_type="application/json", headers=_SHARD_HEADERS)
