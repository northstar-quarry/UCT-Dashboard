"""The tail judgements an intraday answer carries, and which of them PROVE the tail through its frontier (2026-12-09).

`bars_fetch.TAIL_STATUSES` / `TAIL_STATUSES_PROVEN` are the one definition; the client reads those lines (app
marketSession `tailStatusProven`, rail marketSession.tailStatus.test.js). The case that made it one definition: a thin
name ONE bucket short of Friday's close, proved through the close, is answered `current`, never `verified` (the
one-bucket tolerance with its proof), and the client counted only `verified` as a weekend proof: UPDATING all weekend.
"""
from __future__ import annotations

from datetime import datetime
from zoneinfo import ZoneInfo

import pytest

from api.services import bars_fetch

_ET = ZoneInfo("America/New_York")


def et(y, m, d, hh, mm) -> int:
    return int(datetime(y, m, d, hh, mm, tzinfo=_ET).timestamp())


SAT = et(2026, 12, 5, 12, 0)
CLOSE = et(2026, 12, 4, 16, 0)


def status(tail, vt, session="rth"):
    return bars_fetch.intraday_tail_status("THIN", "5", tail, now=SAT, session=session, verified_through=vt)


def test_the_definition_is_closed_and_the_proven_set_excludes_only_the_unproven_one():
    assert set(bars_fetch.TAIL_STATUSES) == set(bars_fetch.TAIL_STATUSES_PROVEN) | {bars_fetch.TAIL_STATUS_UNPROVEN}
    assert bars_fetch.TAIL_STATUS_UNPROVEN not in bars_fetch.TAIL_STATUSES_PROVEN


@pytest.mark.parametrize("tail, vt, want", [
    (et(2026, 12, 4, 15, 55), None, "current"),          # at the frontier: no proof needed
    (et(2026, 12, 4, 15, 50), CLOSE, "current"),         # ONE bucket short, proved through the close
    (et(2026, 12, 4, 14, 0), CLOSE, "verified"),         # further behind, proved
    (et(2026, 12, 4, 14, 0), None, "unverified"),        # further behind, nobody proved it
])
def test_every_judgement_is_one_of_the_definition_and_proven_exactly_when_the_proof_reaches_the_close(tail, vt, want):
    got = status(tail, vt)["tail_status"]
    assert got == want
    assert got in bars_fetch.TAIL_STATUSES
    assert (got in bars_fetch.TAIL_STATUSES_PROVEN) == (got != "unverified")
