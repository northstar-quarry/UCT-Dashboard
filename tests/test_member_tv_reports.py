"""H7 (2026-11-29) -- COMPARE WITH TRADINGVIEW YOURSELF.

  * ONE rule (equal to the precision TradingView displayed), the same cases file as the browser's rail;
  * only a DISAGREEMENT is filed, re-judged by the server (a client saying "disagree" about an agreement files
    nothing);
  * what is filed is a member-reported capture request, never a verdict: the ledger's state for the script is
    unchanged by any number of reports, and the count rides beside it;
  * the reporter's rows leave with their account.
"""
from __future__ import annotations

import json
import sqlite3
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.middleware.auth_middleware import get_current_user
from api.routers import pine_tv_verdict as router_mod
from api.services import member_tv_reports as mtr
from api.services import tv_capture_verdict as tcv
from api.services import user_definitions as ud
from api.services import user_definitions_erasure as ude

REPO = Path(__file__).resolve().parents[1]
CASES = json.loads((REPO / "app/src/components/chart/builder/inspect/tvCompareCases.json").read_text(encoding="utf-8"))
SHA = "a" * 64
LF = "b" * 64


@pytest.fixture()
def store(tmp_path, monkeypatch):
    monkeypatch.setattr(ud, "_DB_PATH", str(tmp_path / "defs.db"))
    ud._init_db()
    return mtr


def report(uid="u-a", tv="123.45", uct=123.456, **kw):
    args = dict(shas=[SHA, LF], lane="runtime-on", symbol="spy", tf="D", bar_time="2026-11-20", name="rsi",
                uct_value=uct, tv_value=tv)
    args.update(kw)
    return mtr.file_report(uid, **args)


@pytest.mark.parametrize("case", CASES["cases"], ids=lambda c: f"{c['uct']}~{c['tv']!r}")
def test_the_rule_is_the_cases_files(case):
    got = mtr.compare(case["uct"], case["tv"])
    assert got["state"] == case["state"], got
    if "decimals" in case:
        assert got["decimals"] == case["decimals"]


def test_a_disagreement_is_filed_once_marked_member_reported(store):
    out = report()
    assert out["filed"] is True and out["origin"] == "member-reported"
    assert out["compare"]["state"] == "disagree" and out["compare"]["uct"] == "123.46"
    again = report()
    assert again["filed"] is False                                 # the same report is one row
    assert store.member_reported([SHA], "runtime-on") == {"origin": "member-reported", "disagree": 1, "members": 1}
    assert store.member_reported([LF], "runtime-on")["disagree"] == 1      # either form of the script's hash
    assert store.member_reported([SHA], "production")["disagree"] == 0     # another lane is another script path


def test_an_agreement_is_refused_whatever_the_client_says(store):
    with pytest.raises(mtr.ReportRefused) as e:
        report(tv="123.46")
    assert e.value.status == 409
    with pytest.raises(mtr.ReportRefused) as e:
        report(tv="about 123")
    assert e.value.status == 400
    assert store.member_reported([SHA], "runtime-on")["disagree"] == 0


@pytest.mark.parametrize("bad", [dict(shas=["nothex"]), dict(lane="ledger"), dict(symbol="SPY; DROP"),
                                 dict(bar_time="yesterday"), dict(name="1bad name")])
def test_what_it_cannot_read_is_refused_and_nothing_filed(store, bad):
    with pytest.raises(mtr.ReportRefused):
        report(**bad)
    assert store.member_reported([SHA], "runtime-on")["disagree"] == 0


def test_the_table_cannot_hold_a_verdict(store):
    report()
    c = ud._connect()
    try:
        with pytest.raises(sqlite3.IntegrityError):
            c.execute("UPDATE member_tv_reports SET origin = 'MATCH'")
    finally:
        c.close()


def _ledger(tmp_path, verdict):
    from tools.vendor_harness import evidence_ledger as el
    row = {"schema": el.SCHEMA, "filedBy": "promote", "gradedAtUTC": "2026-11-20T00:00:00Z", "captureId": "cap-1",
           "receipt": "r1", "captureSha256": "c" * 64, "sourceSha256": SHA, "symbol": "AMEX:SPY", "timeframe": "1D",
           "scriptEngineVersion": el.engine_version(),
           "verdicts": {"production": None, "runtime-on": {"verdict": verdict}}}
    p = tmp_path / "ledger.jsonl"
    p.write_text(json.dumps(row) + "\n", encoding="utf-8")
    return p


@pytest.mark.parametrize("verdict,state", [("MATCH", "match"), ("DIVERGE", "diverge")])
def test_reports_never_change_the_ledgers_verdict(store, tmp_path, verdict, state):
    p = _ledger(tmp_path, verdict)
    before = tcv.verdict_for([SHA], "runtime-on", path=p)
    for uid in ("u-a", "u-b", "u-c"):
        report(uid)
    after = tcv.verdict_for([SHA], "runtime-on", path=p)
    assert before["state"] == state and after == before
    none_before = tcv.verdict_for(["d" * 64], "runtime-on", path=p)
    report("u-a", shas=["d" * 64])
    assert tcv.verdict_for(["d" * 64], "runtime-on", path=p) == none_before and none_before["state"] == "none"


@pytest.fixture()
def http(store):
    who = {"user": {"id": "u-a", "role": "user", "plan": "premium"}}
    app = FastAPI()
    app.include_router(router_mod.router)
    app.dependency_overrides[get_current_user] = lambda: dict(who["user"])
    return TestClient(app), who


def test_the_routes_file_a_report_and_the_verdict_carries_the_count_beside_its_state(http):
    client, who = http
    body = {"shas": [SHA, LF], "lane": "runtime-on", "symbol": "SPY", "tf": "D", "barTime": "2026-11-20",
            "name": "rsi", "uctValue": 123.456, "tvValue": "123.45"}
    r = client.post("/api/pine/tv-report", json=body)
    assert r.status_code == 200 and r.json()["filed"] is True
    assert client.post("/api/pine/tv-report", json={**body, "tvValue": "123.46"}).status_code == 409
    v = client.get(f"/api/pine/tv-verdict?sha={SHA}&lane=runtime-on").json()
    assert v["memberReported"] == {"origin": "member-reported", "disagree": 1, "members": 1}
    assert v["state"] in ("none", "match", "diverge", "stale", "unproven")
    assert client.get("/api/pine/tv-reports").status_code == 403          # admin only
    who["user"] = {"id": "u-admin", "role": "admin", "plan": "premium"}
    listed = client.get("/api/pine/tv-reports").json()
    (req,) = listed["requests"]
    assert req["status"] == "MEMBER_REPORTED" and req["origin"] == "member-reported" and req["members"] == 1
    assert "u-a" not in json.dumps(listed)                                 # no member id


def test_the_reporters_rows_leave_with_their_account(store):
    report("u-a")
    report("u-b")
    with ud._WRITE_LOCK, ud._connect() as c:
        rep = ude.purge_user_rows("u-a", c)
    assert rep["ok"] is True and rep["rows_deleted"]["member_tv_reports"] == 1
    assert store.member_reported([SHA], "runtime-on") == {"origin": "member-reported", "disagree": 1, "members": 1}
