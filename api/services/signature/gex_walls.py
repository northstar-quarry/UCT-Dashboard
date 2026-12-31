"""UCT Signature: GEX Walls (gxw-v1).

The underlying gex_service call is a LIVE option-chain walk (Massive; up to ~25s,
cached 60s per window). It must only ever be reached through the
router's ServeStale slot — never called per chart render directly.
"""
from __future__ import annotations

import math
import time

from api.services.signature import rules


def shape_walls(gex: dict) -> dict:
    if not gex or gex.get("error"):
        return {"levels": [], "error": (gex or {}).get("error", "no data"),
                "version": rules.VERSIONS["gxw"]}
    spot = float(gex.get("spot") or 0)
    # gex_service's own spot gate is `if spot <= 0`, and `nan <= 0` is False --
    # so a NaN/inf underlyingPrice reaches us. Emitting it would be worse than
    # emitting no walls: FastAPI serializes with allow_nan=False and a browser
    # r.json() throws on a bare NaN, killing the whole overlay. Fold it into the
    # existing spot<=0 empty-levels path instead.
    if not math.isfinite(spot):
        spot = 0.0
    levels = []
    candidates = [
        ("callWall", (gex.get("callWall") or {}).get("strike")),
        ("putWall", (gex.get("putWall") or {}).get("strike")),
        ("zeroGamma", gex.get("zeroGamma")),
    ]
    for kind, price in candidates:
        if price is None or spot <= 0:
            continue
        price = float(price)
        # Explicit, though the band compare below already rejects non-finite
        # (every NaN comparison is False, and inf distance exceeds the band):
        # a level's price is a wire value, so its finiteness is stated here
        # rather than left resting on a comparison side effect.
        if not math.isfinite(price):
            continue
        if abs(price - spot) / spot <= rules.GXW_MAX_DIST_PCT:
            levels.append({"kind": kind, "price": price})
    return {"levels": levels, "spot": spot, "regime": gex.get("regime", ""),
            "version": rules.VERSIONS["gxw"]}


#: the most strikes one reading carries (a program draws one bar or row each)
STRIKES_MAX = 40


def shape_strikes(gex: dict) -> list:
    """(2026-12-30) ``[[strike, call OI, put OI, call GEX, put GEX], ...]`` by strike, of the same chain and band the walls are read
    from: the ``STRIKES_MAX`` with the most open interest. [] where the walls themselves have no answer."""
    out = []
    try:
        spot = float((gex or {}).get("spot") or 0)
        if gex.get("error") or not math.isfinite(spot) or spot <= 0:
            return []
        for s in gex.get("strikes") or []:
            row = [float(s.get(k) or 0) for k in ("strike", "callOI", "putOI", "callGex", "putGex")]
            if all(math.isfinite(v) for v in row) and abs(row[0] - spot) / spot <= rules.GXW_MAX_DIST_PCT and row[1] + row[2] > 0:
                out.append(row)
    except (AttributeError, TypeError, ValueError):
        return []
    return sorted(sorted(out, key=lambda r: -(r[1] + r[2]))[:STRIKES_MAX])


async def fetch_gex_walls(sym: str) -> dict:
    from api.gex_service import get_gex_data  # local import for testability

    gex = await get_gex_data(sym, rules.GXW_DTE)
    shaped = shape_walls(gex)
    shaped["strikes"] = shape_strikes(gex)
    shaped["sym"] = sym.upper()
    shaped["asOf"] = time.time()
    return shaped
