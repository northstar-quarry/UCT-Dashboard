"""G10 -- the served TradingView capture verdict (`api/services/tv_capture_verdict.py`).

Hand-built ledgers, one per state, plus the route's gate. The freshness rule and MATCH are the ledger
module's own; these rails hold the per-script fold.
"""
from __future__ import annotations

import json
import os
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from api.services import tv_capture_verdict as tv  # noqa: E402

SHA = "a" * 64
OTHER = "b" * 64


def _row(cid, verdict, engine, *, sha=SHA, lane="production", at="2026-11-20T00:00:00Z", door=None, receipt=1):
    v = {"verdict": verdict, "reason": f"{verdict} reason"}
    if door:
        v["door"] = door
    other = "runtime-on" if lane == "production" else "production"
    return {"schema": "uct.evidence-ledger/v2", "filedBy": "regrade", "gradedAtUTC": at, "captureId": cid,
            "receipt": receipt, "captureSha256": "c" * 64, "sourceSha256": sha, "scriptKey": cid,
            "symbol": "NYSE:RDDT", "timeframe": "1D", "verdicts": {lane: v, other: None},
            "scriptEngineVersion": engine, "graderVersion": "g"}


def _ledger(tmp_path, rows):
    p = tmp_path / "ledger.jsonl"
    p.write_text("".join(json.dumps(r) + "\n" for r in rows), encoding="utf-8")
    return p


def test_match_needs_a_fresh_capture_at_todays_engine(tmp_path):
    p = _ledger(tmp_path, [_row("x-rddt-1d-2026-11-20", "MATCH", 98)])
    out = tv.verdict_for([SHA], "production", path=p, engine=98)
    assert out["state"] == "match"
    assert out["captures"][0]["id"] == "x-rddt-1d-2026-11-20"


def test_a_match_at_an_older_engine_is_stale_never_match(tmp_path):
    p = _ledger(tmp_path, [_row("x-rddt-1d-2026-11-20", "MATCH", 54)])
    out = tv.verdict_for([SHA], "production", path=p, engine=98)
    assert out["state"] == "stale"
    assert out["captures"][0]["engine"] == 54


def test_a_fresh_diverge_beats_a_fresh_match(tmp_path):
    p = _ledger(tmp_path, [_row("x-rddt-1d-2026-11-20", "MATCH", 98),
                           _row("x-spy-1d-2026-11-20", "DIVERGE", 98, receipt=2)])
    out = tv.verdict_for([SHA], "production", path=p, engine=98)
    assert out["state"] == "diverge"
    assert [c["id"] for c in out["captures"]] == ["x-spy-1d-2026-11-20"]


def test_substituted_and_inconclusive_are_unproven(tmp_path):
    p = _ledger(tmp_path, [_row("x-rddt-1d-2026-11-20", "MATCH_SUBSTITUTED", 98),
                           _row("x-spy-1d-2026-11-20", "INCONCLUSIVE", 98, receipt=2)])
    assert tv.verdict_for([SHA], "production", path=p, engine=98)["state"] == "unproven"


def test_the_newest_row_per_capture_wins(tmp_path):
    p = _ledger(tmp_path, [_row("x-rddt-1d-2026-11-20", "MATCH", 98, at="2026-11-20T00:00:00Z"),
                           _row("x-rddt-1d-2026-11-20", "DIVERGE", 98, at="2026-11-21T00:00:00Z")])
    assert tv.verdict_for([SHA], "production", path=p, engine=98)["state"] == "diverge"


def test_another_script_and_another_lane_and_another_door_never_vouch(tmp_path):
    p = _ledger(tmp_path, [_row("x-rddt-1d-2026-11-20", "MATCH", 98, sha=OTHER),
                           _row("y-rddt-1d-2026-11-20", "MATCH", 98, lane="runtime-on", receipt=2),
                           _row("z-rddt-1d-2026-11-20", "MATCH", 98, door="runtime", receipt=3)])
    assert tv.verdict_for([SHA], "production", path=p, engine=98)["state"] == "none"
    assert tv.verdict_for([SHA], "runtime-on", path=p, engine=98)["state"] == "match"


def test_unreadable_ledger_is_none_never_match(tmp_path):
    out = tv.verdict_for([SHA], "production", path=tmp_path / "absent.jsonl", engine=98)
    assert out["state"] == "none" and out["ledgerReadable"] is False


def test_bad_lane_refused():
    with pytest.raises(ValueError):
        tv.verdict_for([SHA], "nope")


def test_the_committed_ledger_answers():
    # the real ledger loads; whatever it says, it says one of the five states
    out = tv.verdict_for([SHA], "production")
    assert out["state"] in {"match", "diverge", "stale", "unproven", "none"}
    assert out["ledgerReadable"] is True


def test_route_is_gated_and_validates():
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from api.middleware.auth_middleware import get_current_user
    from api.routers import pine_tv_verdict

    app = FastAPI()
    app.include_router(pine_tv_verdict.router)
    assert TestClient(app).get(f"/api/pine/tv-verdict?sha={SHA}").status_code in (401, 403)
    app.dependency_overrides[get_current_user] = lambda: {"id": "u"}
    c = TestClient(app)
    assert c.get("/api/pine/tv-verdict?sha=xyz").status_code == 400
    assert c.get(f"/api/pine/tv-verdict?sha={SHA}&lane=bad").status_code == 400
    r = c.get(f"/api/pine/tv-verdict?sha={SHA}&lane=runtime-on")
    assert r.status_code == 200 and r.json()["sha"] == SHA
