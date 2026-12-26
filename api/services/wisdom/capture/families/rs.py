"""D12 family: RS rankings — an in-memory cache, wiped by every deploy.

``rs_ranking.cached_rank_map()``, else the copy the warmer writes to disk when that
copy was computed after the session's close and before the next open (it holds the
same closes). ⛔ Never ``compute_rs_scores``: that is the ~17 s, 3.7k-fetch rebuild
the background warmer owns, the herd class behind a past outage. With neither, the
cache is cold (the first minutes after a deploy), recorded as a gap — never as "no
rankings". ⚰️ Until 2026-12-24 a deploy minutes before the 18:47 ET chain lost that
session for good (2026-12-01, 2026-12-24): nothing asks twice.
"""
from __future__ import annotations

import datetime as dt

from api.services.wisdom.capture.families._base import result, safe_reader, session_of, to_date, unavailable

FAMILY = "rs"
SOURCE = "api.services.rs_ranking.cached_rank_map"


@safe_reader(FAMILY, SOURCE)
def read(*, as_of=None, now_et, state=None, **_) -> dict:
    from api.services import rs_ranking

    session = to_date(as_of) or session_of(now_et)
    ranks = rs_ranking.cached_rank_map()
    saved_at = None
    if not ranks:
        ranks, saved_at = _saved(session, now_et)
    if not ranks:
        return unavailable(FAMILY, as_of=session, source=SOURCE, gap="cache_cold",
                           reason="cached_rank_map() is empty: the RS cache is cold (a deploy within the last "
                                  "few minutes, or the warmer has not completed) and no copy on disk was "
                                  "computed after this session's close; nothing computed here")
    gaps = {"as_of_basis": "the ranking carries no as-of date; it reflects bars ending when the 50-minute "
                           "warmer last ran, keyed here on the session of the capture"}
    if saved_at is not None:
        gaps["from_saved_copy"] = f"the memory cache was cold; this is the ranking computed at {saved_at.isoformat(timespec='minutes')}"
    return result(FAMILY, as_of=session, source=SOURCE, rows=len(ranks), payload=dict(sorted(ranks.items())),
                  gaps=gaps)


def _saved(session: dt.date, now_et: dt.datetime) -> tuple:
    """``(map, computed_at in ET)`` from the copy on disk, if it describes ``session`` after its close."""
    from api.services import rs_ranking
    from api.services.session_calendar import close_time

    close = close_time(session)
    if close is None:
        return {}, None
    ranks, at = rs_ranking.saved_rank_map(close.timestamp(), now_et.timestamp())
    at_et = dt.datetime.fromtimestamp(at, close.tzinfo) if at is not None else None
    return (ranks, at_et) if at_et is not None and session_of(at_et) == session else ({}, None)
