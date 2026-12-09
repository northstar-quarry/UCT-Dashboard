"""Chart IQ per-mark, per-build feedback (ROADMAP item 9a): POST /api/chart-iq/{sym}/feedback keeps the `mark_ids` the panel
posts (ChartIqPanel sends the marks on screen) and the engine VERSION serving at vote time, and the export carries both.
Before this, FeedbackIn had no `mark_ids` field and pydantic dropped it silently.

Synthetic members and ids only.
"""
import json
import sqlite3

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.middleware.auth_middleware import get_current_user_with_plan
from api.routers import chart_iq as R
from api.services.chart_iq import feedback as F

ADMIN = {"id": "a1", "role": "admin", "plan": "pro"}
MEMBER = {"id": "m1", "role": "member", "plan": "pro"}


def client(user, monkeypatch):
    app = FastAPI()
    app.include_router(R.router)
    app.dependency_overrides[get_current_user_with_plan] = lambda: user
    monkeypatch.setattr(R, "is_paid_user", lambda u: True)
    return TestClient(app)


@pytest.fixture(autouse=True)
def env(tmp_path, monkeypatch):
    monkeypatch.setenv("CHART_IQ_ENABLED", "1")
    monkeypatch.setenv("CHART_IQ_MEMBERS_ENABLED", "1")
    monkeypatch.setenv("CHART_IQ_FEEDBACK_DB", str(tmp_path / "fb.db"))
    return tmp_path / "fb.db"


def export(monkeypatch):
    r = client(ADMIN, monkeypatch).get("/api/chart-iq/feedback/export")
    assert r.status_code == 200
    return r.json()["rows"]


def test_mark_ids_and_the_engine_version_are_kept(monkeypatch):
    from api.services.chart_iq.v6 import VERSION
    ids = ["sr:338.30", "gap:2026-11-05", "trend:2026-09-28:support"]
    r = client(MEMBER, monkeypatch).post("/api/chart-iq/ABC/feedback",
                                         json={"asof": "2026-10-30", "vote": "noise", "note": "wrong level",
                                               "version": "v6.client", "mark_ids": ids})
    assert r.status_code == 200 and r.json()["mark_ids"] == ids
    row = export(monkeypatch)[0]
    assert row["mark_ids"] == ids
    assert row["engine_version"] == VERSION            # the server's build, not what the client claims
    assert row["version"] == "v6.client"               # what the client says it judged, unchanged


def test_an_old_client_without_mark_ids_still_saves(monkeypatch):
    r = client(MEMBER, monkeypatch).post("/api/chart-iq/ABC/feedback", json={"asof": "2026-10-30", "vote": "useful"})
    assert r.status_code == 200
    row = export(monkeypatch)[0]
    assert row["mark_ids"] == [] and row["engine_version"]


def test_a_revote_replaces_the_marks(monkeypatch):
    c = client(MEMBER, monkeypatch)
    c.post("/api/chart-iq/ABC/feedback", json={"asof": "2026-10-30", "vote": "noise", "mark_ids": ["sr:1.00", "sr:2.00"]})
    c.post("/api/chart-iq/ABC/feedback", json={"asof": "2026-10-30", "vote": "partly", "mark_ids": ["gap:2026-10-01"]})
    rows = export(monkeypatch)
    assert len(rows) == 1 and rows[0]["vote"] == "partly" and rows[0]["mark_ids"] == ["gap:2026-10-01"]
    # the read's my_feedback keeps its shape
    assert F.mine("m1", "ABC", "2026-10-30") == {"vote": "partly", "note": ""}


def test_mark_ids_are_cleaned_and_capped():
    assert F.clean_mark_ids(None) == [] and F.clean_mark_ids("sr:1") == [] and F.clean_mark_ids({"a": 1}) == []
    assert F.clean_mark_ids([" sr:1.00 ", "sr:1.00", "", 5, None, "gap:x"]) == ["sr:1.00", "gap:x"]
    assert F.clean_mark_ids(["x" * 500]) == ["x" * F.MARK_ID_LEN]
    many = ["sr:%d" % k for k in range(F.MARK_IDS_MAX + 50)]
    assert F.clean_mark_ids(many) == many[:F.MARK_IDS_MAX]


def test_a_non_list_mark_ids_is_refused_by_the_route(monkeypatch):
    r = client(MEMBER, monkeypatch).post("/api/chart-iq/ABC/feedback",
                                         json={"asof": "2026-10-30", "vote": "noise", "mark_ids": "sr:1.00"})
    assert r.status_code == 422


def test_a_file_from_before_the_new_columns_is_upgraded_in_place(env, monkeypatch):
    c = sqlite3.connect(str(env))
    c.executescript("""
        CREATE TABLE chart_iq_feedback (user_id TEXT NOT NULL, ticker TEXT NOT NULL, asof TEXT NOT NULL, vote TEXT NOT NULL,
            note TEXT NOT NULL DEFAULT '', version TEXT NOT NULL DEFAULT '', is_admin INTEGER NOT NULL DEFAULT 0,
            created REAL NOT NULL, updated REAL NOT NULL, PRIMARY KEY (user_id, ticker, asof));
        INSERT INTO chart_iq_feedback VALUES ('m9', 'OLD', '2026-10-01', 'useful', '', 'v6.0', 0, 1.0, 1.0);
    """)
    c.commit()
    c.close()
    rows = F.export()
    assert rows[0]["ticker"] == "OLD" and rows[0]["mark_ids"] == [] and rows[0]["engine_version"] == ""
    F.save("m1", "NEW", "2026-10-30", "noise", mark_ids=["sr:3.00"], engine_version="v6.x")
    new = [r for r in F.export() if r["ticker"] == "NEW"][0]
    assert new["mark_ids"] == ["sr:3.00"] and new["engine_version"] == "v6.x"
    with sqlite3.connect(str(env)) as c2:
        stored = c2.execute("SELECT mark_ids FROM chart_iq_feedback WHERE ticker='NEW'").fetchone()[0]
    assert json.loads(stored) == ["sr:3.00"]
