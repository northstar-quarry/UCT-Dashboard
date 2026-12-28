"""COV-02 / COV-03 -- the option screener and the market-wide option rankings.

  GET /api/options-screener/screen           -- screen the OPTION: contracts of the
                                                latest logged session that pass the
                                                filters (or a preset)
  GET /api/options-screener/unusual-volume   -- today's option volume / own average
                                                (?min_volume= ?symbols= ?sort= ?order= take a part of it)
  GET /api/options-screener/iv-percentile    -- today's ATM IV in its own history (?symbols=)
  GET /api/options-screener/iv-rank          -- the highest and lowest IV rank across the
                                                log (OSCR RICH / OSCR CHEAP), built once an
                                                evening, only ever read here
  GET /api/options-screener/oi-change/{sym}  -- one stock's open interest per contract
                                                against the logged session before
                                                (the Terminal's OIC panel)
  GET /api/options-screener/oi-change        -- the biggest open-interest changes across the
                                                whole log, by stock or by contract (bare OIC;
                                                `oi_market.py`, held, built in the background)

All of them read OUR options log's prebuilt per-session files
(`api/services/research/options_screener.py`); nothing scans the universe per request.
The first three read what is kept of them on the volume (`options_log_kept.py`), on any web process.
`iv-rank` reads only the list the evening job holds (`api/services/research/iv_rank_leaders.py`):
before the first evening it answers `not_built` with the time of the next build.
`oi-change` reads the two newest screen files (`api/services/options_analytics/oi_change.py`):
it never fetches a file on the request, it answers `computing` while one background build
mirrors them.

⛔ DARK behind `OPTIONS_SCREENER_ENABLED` (read per request, unset = OFF). Unset, every
route answers the FastAPI 404 body before any identity is read (`_armed` first).
⛔ PAID, with its own 402 sentence.
⛔ Plain `def`: SQLite, gzip and R2 reads block; FastAPI runs a `def` handler in its
threadpool (`tests/test_async_routes_do_not_block.py`).
⛔ Read-only: no route here places, stages or simulates a trade.

Rails: `tests/test_options_screener.py`.
"""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Request

from api.middleware.auth_middleware import get_current_user_with_plan, is_paid_user
from api.services.options_analytics import oi_change as oic
from api.services.options_analytics import oi_market as oim
from api.services.research import iv_rank_leaders as ivr
from api.services.research import options_screener as svc

router = APIRouter(prefix="/api/options-screener", tags=["options-screener"])


def _armed() -> None:
    if not svc.is_enabled():
        raise HTTPException(status_code=404, detail="Not Found")


def require_paid(user: dict = Depends(get_current_user_with_plan)) -> dict:
    """Paid gate for the option screener."""
    if not is_paid_user(user):
        raise HTTPException(status_code=402, detail="The option screener requires a paid plan")
    return user


def _read(fn, *a, **kw) -> dict:
    """A log that cannot be read is a 503 in words -- never an empty screen presented
    as "nothing matched". What is not kept for a web follower to read, the leader answers."""
    try:
        return fn(*a, **kw)
    except svc.NotHere:
        from api.services import web_follower_proxy
        return web_follower_proxy.hand_off_response()
    except svc.BadQuery as e:
        raise HTTPException(status_code=422, detail=str(e)) from e
    except Exception as e:  # noqa: BLE001 -- surfaced by name, never as an empty answer
        raise HTTPException(status_code=503,
                            detail=f"The options log is unavailable: {type(e).__name__}") from e


@router.get("/screen", dependencies=[Depends(_armed)])
def options_screen(request: Request, _user: dict = Depends(require_paid)):
    return _read(svc.screen, dict(request.query_params))


@router.get("/unusual-volume", dependencies=[Depends(_armed)])
def options_unusual_volume(request: Request, _user: dict = Depends(require_paid)):
    return _read(svc.volume_list, dict(request.query_params))


@router.get("/iv-percentile", dependencies=[Depends(_armed)])
def options_iv_percentile(request: Request, _user: dict = Depends(require_paid)):
    return _read(svc.iv_list, dict(request.query_params))


@router.get("/iv-rank", dependencies=[Depends(_armed)])
def options_iv_rank(min_open_interest: int = 0, _user: dict = Depends(require_paid)):
    """The highest and lowest IV rank across the options log (OSCR RICH / OSCR CHEAP), or among the stocks with at
    least `min_open_interest` contracts open (`ivr.OI_FLOORS`). Only the list the evening build holds: the log is
    never read on the request."""
    if min_open_interest and min_open_interest not in ivr.OI_FLOORS:
        raise HTTPException(status_code=422, detail=f"min_open_interest must be one of {', '.join(map(str, (0, *ivr.OI_FLOORS)))}")
    return ivr.get_leaders(min_open_interest=min_open_interest)


@router.get("/oi-change", dependencies=[Depends(_armed)])
def options_oi_change_market(view: str = "stocks", side: str = "any", _user: dict = Depends(require_paid)):
    """The biggest open-interest changes across the whole options log (the Terminal's bare `OIC`), by stock
    or by contract. Answers at once from the lists this server holds: `computing` (200) while the one
    background build scans the two screen files; a log that could not be read is a 503 in words."""
    try:
        out = oim.market_change(view, side)
    except oic.BadQuery as e:
        raise HTTPException(status_code=422, detail=str(e)) from e
    if out.get("status") == "unavailable":
        raise HTTPException(status_code=503,
                            detail=f"The options log is unavailable: {out.get('error')}")
    return out


@router.get("/oi-change/{sym}", dependencies=[Depends(_armed)])
def options_oi_change(sym: str, side: str = "any", _user: dict = Depends(require_paid)):
    """One stock's open interest, contract by contract, against the logged session before.
    `computing` (200) while the two screen files are being mirrored in the background; a log
    that could not be read is a 503 in words, never an empty list."""
    try:
        out = oic.oi_change(sym, side)
    except oic.BadQuery as e:
        raise HTTPException(status_code=422, detail=str(e)) from e
    if out.get("status") == "unavailable":
        raise HTTPException(status_code=503,
                            detail=f"The options log is unavailable: {out.get('error')}")
    from api.services import held_bytes
    return held_bytes.response(out)                # a repeat: the bytes kept for it (speed pass 3), the same bytes
