"""When an agency's own number has stopped arriving, the same number as the St. Louis Fed (FRED) holds it, beside it.

WHY (2026-12-24): the Fed raised its range on 2026-12-10 and the board read the old rate for two weeks, because the
economic service refused the agency's new values; jobless claims stood still for a month because the Labor Department's
pages stopped answering our server. FRED had both.

WHAT IT IS NOT. The registry stays the agencies' own product (`econ/licensing.py` rule 1): nothing here is written to a
registry series, to its chart or to a formula. FRED is read by series id through its own provider
(`fred_series.read_doc`, the owner ruling of 2026-11-30), from what is already published. A stand-in is a separate block
that says whose copy it is, and it is given only while the agency's own series is behind AND FRED's is newer.
"""
from __future__ import annotations

import logging
from datetime import date
from typing import Any, Optional

log = logging.getLogger(__name__)

#: registry symbol -> the FRED series that is the SAME number in the SAME unit (each id is in `econ.fred.SERIES` or `BACKUPS`)
STANDINS = {
    "USEFFR": "DFF",                      # effective federal funds rate, percent
    "USFEDFUNDSU": "DFEDTARU",            # target range, upper limit, percent
    "USFEDFUNDSL": "DFEDTARL",            # target range, lower limit, percent
    "USEMPIRE": "GACDISA066MSFRBNY",      # Empire State survey, general business conditions, SA
    "USICSA": "ICSA",                     # initial claims, SA, number
    "USICSA4W": "IC4WSA",                 # its 4-week average, number
}
SOURCE = "Federal Reserve Bank of St. Louis (FRED)"
_DAILY = frozenset({"USEFFR", "USFEDFUNDSU", "USFEDFUNDSL"})   # FRED repeats Friday's rate over the weekend


def points_of(rows: Any, daily: bool = False) -> list:
    """`[[t, v, ps, pe, pit], ...]` (the `latest` columns): each period's newest vintage, oldest period first. Pure."""
    best: dict = {}
    for r in rows if isinstance(rows, list) else []:
        if not isinstance(r, (list, tuple)) or len(r) < 5 or isinstance(r[3], bool) or not isinstance(r[3], (int, float)):
            continue
        ps, pe, t, v, pit = str(r[0]), str(r[1]), r[2], r[3], r[4]
        try:
            if daily and date.fromisoformat(ps).weekday() > 4:
                continue
        except ValueError:
            continue
        if ps not in best or t >= best[ps][0]:
            best[ps] = [t, v, ps, pe, pit]
    return [best[k] for k in sorted(best)]


def standin(symbol: str, points: list, currentness: Optional[dict], n: int) -> Optional[dict]:
    """`{id, source, notice, points}` for a registry series that is behind, or None. Never raises, never a request to FRED."""
    sid = STANDINS.get(symbol)
    if not sid or not isinstance(currentness, dict) or currentness.get("state") == "CURRENT":
        return None
    if str(currentness.get("latest_period") or "") >= str(currentness.get("expected_period") or ""):
        return None                       # not behind: a revision was refused, say, and the newest period is held
    try:
        from api.services import fred_series
        if fred_series.licence_refusal(sid):
            return None
        doc = fred_series.read_doc(sid)
        pts = points_of((doc or {}).get("rows"), symbol in _DAILY)
        if not pts or (points and pts[-1][2] <= str(points[-1][2])):
            return None                   # FRED has nothing newer
        return {"id": sid, "source": SOURCE, "notice": (doc.get("meta") or {}).get("notice"), "points": pts[-n:]}
    except Exception:  # noqa: BLE001 -- the agency's own last value still answers
        log.exception("econ_standin: %s not read", sid)
        return None


def with_standins(body: dict, n: int) -> bool:
    """Put each late row's stand-in beside its points, in the `/api/econ/latest` answer. True when any row got one. It is done
    at the member route and not inside `econ.serving`, which the chart price service (bars-api) also runs."""
    any_ = False
    for row in body.get("series") or []:
        got = standin(row.get("symbol"), row.get("points") or [], row.get("currentness"), n) if isinstance(row, dict) else None
        if got:
            row["standin"] = got
            any_ = True
    return any_
