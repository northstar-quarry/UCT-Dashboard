"""`/api/oi-snapshot/lookup-asof`: the endpoint the receipt's OI hero reads.

⚰️ WHY IT EXISTS (2026-12-12). The receipt shipped reading web's own
`/data/oi_snapshots.db` and rendered an EMPTY hero on every alert: that copy is
a fossil (793k rows, snap_date 2026-05-31..2026-07-15) because the P5 cutover
gated the 5:30 ET cron behind MASSIVE_WS_ENABLED, which is set on flow-worker
and not on web. The live file is the worker's, this router is already mounted
there by `flow_router_mount._MOUNTS`, and web already proxies /api/oi-snapshot
-- the only missing piece was an AS-OF read.
"""
import importlib

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

oi_snapshots = importlib.import_module("api.oi_snapshots")
oi_router = importlib.import_module("api.oi_snapshot_router")

SYM, CP, STRIKE, EXP = "WULF", "C", 10.0, "1/15/2027"
SESSION = "2026-12-11"


@pytest.fixture()
def client(monkeypatch):
    app = FastAPI()
    app.include_router(oi_router.router)
    return TestClient(app)


def _asof(client, **over):
    q = {"sym": SYM, "cp": CP, "strike": STRIKE, "exp": EXP,
         "on_or_before": SESSION}
    q.update(over)
    return client.get("/api/oi-snapshot/lookup-asof", params=q)


def test_it_ANSWERS_WITH_AN_OLDER_CAPTURE_where_lookup_says_not_found(client, monkeypatch):
    """⛔ THE WHOLE DIFFERENCE FROM `/lookup`, AND THE REASON THE HERO WAS BLANK.

    The 5:30 ET job only covers contracts with flow in the past 30 days, so a
    contract that was quiet until this session has NO row for it. `/lookup`
    matches an EXACT date and answers found:false, which reads as "no open
    interest" when the truth is "nobody captured it that morning".
    """
    monkeypatch.setattr(oi_snapshots, "get_snapshot",
                        lambda ck, d: None, raising=False)
    monkeypatch.setattr(oi_snapshots, "get_snapshot_asof",
                        lambda ck, d: (10381, "massive", "2026-12-09"),
                        raising=False)
    j = _asof(client).json()
    assert j["found"] is True
    assert j["oi"] == 10381
    assert j["snap_date"] == "2026-12-09"
    assert j["stale"] is True, "an older capture must announce that it is older"


def test_a_SAME_DAY_capture_is_NOT_flagged_stale(client, monkeypatch):
    monkeypatch.setattr(oi_snapshots, "get_snapshot_asof",
                        lambda ck, d: (10381, "massive", SESSION), raising=False)
    j = _asof(client).json()
    assert j["found"] is True and j["stale"] is False


def test_NOTHING_AT_ALL_is_found_false_and_NOT_a_zero(client, monkeypatch):
    """⛔ "no snapshot" and "open interest is zero" are OPPOSITE facts: a zero
    under live volume is the strongest opening-position tell on the page."""
    monkeypatch.setattr(oi_snapshots, "get_snapshot_asof",
                        lambda ck, d: None, raising=False)
    j = _asof(client).json()
    assert j["found"] is False
    assert "oi" not in j, "a miss must not carry a number at all"


def test_the_KEY_IS_BUILT_THE_WAY_THE_ROWS_WERE_WRITTEN(client, monkeypatch):
    """⛔ UNPADDED M/D/YYYY, measured off the live pod: `WULF|C|19.5|8/14/2026`.

    A padded `01/15/2027` or an ISO `2027-01-15` silently matches nothing -- the
    same shape of trap as `occ_symbol`, which builds a non-existent contract
    from an ISO date without raising.
    """
    seen = {}
    monkeypatch.setattr(oi_snapshots, "get_snapshot_asof",
                        lambda ck, d: seen.update(key=ck, day=d) or None,
                        raising=False)
    _asof(client)
    assert seen["key"] == "WULF|C|10.0|1/15/2027"
    assert seen["day"] == SESSION
