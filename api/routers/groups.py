"""Multi-Chart Groups endpoints.

GET /api/groups                     -> theme list for the picker (rotation-sorted)
GET /api/groups/{group_id}/top      -> ranked, chartable top-N of a theme
GET /api/groups/peers?sym=&n=       -> a ticker's peers (taxonomy, similarity)
GET /api/groups/taxonomy            -> UCT's sectors (theme taxonomy) and industry groups, for the scan library
GET /api/groups/taxonomy/members    -> one sector's or industry's chartable members, largest first


🔴 ALL THREE WERE ANONYMOUS (auth/paywall sweep, 2026-08-09) — `GET /api/groups`
alone returned **15,265 bytes**. This is the firm's theme taxonomy plus its
rotation ranking and its peer-similarity model: what we think the groups ARE and
which names lead them. Their only consumers are `/charts` widgets, which
`AuthGuard` serves to paid/admin only, so gating costs no member anything.
"""
from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import JSONResponse

from api.middleware.auth_middleware import get_current_user_with_plan, is_paid_user
from api.services import groups as svc

router = APIRouter()


def require_paid(user: dict = Depends(get_current_user_with_plan)) -> dict:
    """Paid gate for the theme-group + peers surface.

    ⛔ Defined HERE, not imported from a sibling. Every router that gates on
    `require_paid` defines its own with its OWN 402 sentence, so "which surface
    locked me out" is answerable from the message alone. The rail is
    `tests/test_user_definitions_auth.py::test_require_paid_is_defined_PER_ROUTER…`,
    which walks `api/routers/` by AST and fails on a shared import.
    """
    if not is_paid_user(user):
        raise HTTPException(status_code=402, detail="Group and peer data requires a paid plan")
    return user


@router.get("/api/groups")
def list_groups(_user: dict = Depends(require_paid)):
    try:
        return {"groups": svc.list_groups()}
    except Exception as e:
        return JSONResponse(status_code=503, content={"error": f"groups unavailable: {e}"})


@router.get("/api/groups/{group_id}/top")
def group_top(group_id: str, n: int = Query(9, ge=1, le=64), by: str = Query("today"),
              _user: dict = Depends(require_paid)):
    try:
        return svc.top_n(group_id, n, by=by)
    except Exception as e:
        return JSONResponse(status_code=503, content={"error": f"groups unavailable: {e}"})


# The Multi Chart scan library (owner 2026-12-23: "use our already list of industries, sectors and themes in UCT").
#   sectors     UCT's own sectors (the theme taxonomy, theme_db), each holding its themes; a sector scans every chartable
#               holding of its themes, each theme's ETF included
#   industries  the industry groups Peer fill, the NH/NL scanner and the breadth drill already use (industry_map), only
#               chartable names (cap universe), the same cohort `_industry_cohort_ranked` builds
# Members come largest first (the screener snapshot's market cap); names it has no cap for follow, alphabetically.
_FUND_INDUSTRY = "exchange traded fund"
_caps_cache = {"at": 0.0, "caps": {}}


def _market_caps() -> dict:
    import time
    if time.time() - _caps_cache["at"] > 600:
        try:
            from api.services.breadth_server_universe import market_caps
            _caps_cache["caps"] = market_caps()
        except Exception:                                   # noqa: BLE001 -- no snapshot: alphabetical order
            _caps_cache["caps"] = {}
        _caps_cache["at"] = time.time()
    return _caps_cache["caps"]


def _by_cap(syms: list) -> list:
    caps = _market_caps()
    return sorted(dict.fromkeys(syms), key=lambda t: (-(caps.get(t.upper()) or 0.0), t))


@router.get("/api/groups/taxonomy")
def group_taxonomy(_user: dict = Depends(require_paid)):
    from api.services import industry_map
    data = svc._get_all_themes() or {}
    themes = data.get("themes") or []
    per_sector: dict = {}
    for t in themes:
        per_sector[t.get("sector_id")] = per_sector.get(t.get("sector_id"), 0) + 1
    sectors = [{"id": x["id"], "name": x["name"], "themes": per_sector.get(x["id"], 0)}
               for x in sorted(data.get("sectors") or [], key=lambda x: x.get("display_order") or 99)]
    cap = svc.cap_universe_set()
    inds: dict = {}
    for r in industry_map.peek_taxonomy():
        if r["industry"].strip().lower() == _FUND_INDUSTRY:
            continue
        inds.setdefault(r["industry"], r["sector"])
    counts: dict = {}
    for ind in inds:
        counts[ind] = sum(1 for t in industry_map.peek_members(ind) if svc.normalize_sym(t) in cap)
    industries = [{"name": k, "sector": v, "count": counts[k]} for k, v in sorted(inds.items()) if counts[k] > 0]
    return {"sectors": sectors, "industries": industries}


@router.get("/api/groups/taxonomy/members")
def group_taxonomy_members(kind: str = Query(..., pattern="^(sector|industry)$"),
                           name: str = Query(..., min_length=1, max_length=80),
                           n: int = Query(150, ge=1, le=300),
                           _user: dict = Depends(require_paid)):
    from api.services import industry_map
    cap = svc.cap_universe_set()
    etfs: list = []
    if kind == "sector":
        syms = []
        for t in (svc._get_all_themes() or {}).get("themes") or []:
            if t.get("sector_id") != name:
                continue
            if t.get("etf_ticker"):
                etfs.append(svc.normalize_sym(t["etf_ticker"]))
            syms += [svc.normalize_sym(h.get("sym", "")) for h in (t.get("holdings") or [])]
    else:
        syms = [svc.normalize_sym(x) for x in industry_map.peek_members(name)]
    syms = [x for x in dict.fromkeys(syms) if x and x in cap and x not in etfs]
    ranked = _by_cap(syms)
    return {"kind": kind, "name": name, "etfs": list(dict.fromkeys(etfs)), "total": len(ranked), "syms": ranked[:n]}


@router.get("/api/groups/peers")
def group_peers(sym: str = Query(..., max_length=12), n: int = Query(8, ge=1, le=16),
                prefer: str = Query("", max_length=16),
                _user: dict = Depends(require_paid)):
    # prefer=licensed (the Terminal's PEER): the held Massive related-companies list
    # first, today's peer engine as the fallback. Anything else: today's engine only.
    try:
        if prefer == "licensed":
            return svc.resolve_peers(sym, n, prefer_licensed=True)
        return svc.resolve_peers(sym, n)
    except Exception as e:
        return JSONResponse(status_code=503, content={"error": f"groups unavailable: {e}"})
