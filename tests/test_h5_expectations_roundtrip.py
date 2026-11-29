"""H5 expected-signal tests: the member's marks ride the definition document (`meta.expectations`).

ASKED: save a formula whose document carries marks, read it back, edit it, read it back.
CLAIMED: the store accepts the field and hands it back exactly as sent, on a create and on an edit;
a document without marks comes back with no such key.
"""
from __future__ import annotations

import copy

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.middleware.auth_middleware import get_current_user_with_plan
from api.routers import user_definitions as router_mod
from api.services import alert_rev_migration as rev
from api.services import indicator_alert_service as ias
from api.services import user_definitions as svc

USER = "u1"

#: close > 12
ABOVE_12 = {"type": "op", "name": ">", "args": [{"type": "series", "name": "close"}, {"type": "num", "value": 12}]}
#: close > 13.5
ABOVE_13 = {"type": "op", "name": ">", "args": [{"type": "series", "name": "close"}, {"type": "num", "value": 13.5}]}

MARKS = [
    {"t": "2026-01-08", "symbol": "SPY", "tf": "D", "output": "value", "expect": True},
    {"t": 1767884400, "symbol": "SPY", "tf": "60", "output": "value", "expect": False},
]


def doc(tree, *, marks=None, def_id=None) -> dict:
    d = {
        "schemaVersion": 1, "version": 1,
        "meta": {"name": "Above", "shortName": "Above"},
        "compute": {"kind": "ast", "ast": tree},
        "placement": {"target": "lower"},
        "plots": [{"key": "value", "style": "line", "role": "primary"}],
        "inputs": [],
    }
    if marks is not None:
        d["meta"]["expectations"] = copy.deepcopy(marks)
    if def_id:
        d["id"] = def_id
    return d


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(svc, "_DB_PATH", str(tmp_path / "user_definitions.db"))
    svc._init_db()
    alert_db = tmp_path / "auth.db"
    monkeypatch.setenv("AUTH_DB_PATH", str(alert_db))
    monkeypatch.setattr(ias, "_DB_PATH", str(alert_db))
    ias.init_schema()
    rev.init_schema()
    app = FastAPI()
    app.include_router(router_mod.router)
    app.dependency_overrides[get_current_user_with_plan] = \
        lambda: {"id": USER, "role": "user", "plan": "premium"}
    return TestClient(app)


def _listed(client, def_id):
    rows = client.get("/api/user-definitions").json()["definitions"]
    return next(r for r in rows if r["def_id"] == def_id)


def test_marks_round_trip_on_create_and_on_edit(client):
    r = client.post("/api/user-definitions", json={"definition": doc(ABOVE_12, marks=MARKS)})
    assert r.status_code == 200, r.text
    def_id = r.json()["def_id"]
    assert svc.get(USER, def_id)["definition"]["meta"]["expectations"] == MARKS
    assert _listed(client, def_id)["definition"]["meta"]["expectations"] == MARKS

    # an edit (new maths) keeps the marks exactly as sent
    edited = doc(ABOVE_13, marks=MARKS, def_id=def_id)
    edited["version"] = 2
    r2 = client.put(f"/api/user-definitions/{def_id}", json={"definition": edited, "base_version": 1})
    assert r2.status_code == 200, r2.text
    assert _listed(client, def_id)["definition"]["meta"]["expectations"] == MARKS


def test_a_definition_without_marks_has_no_expectations_key(client):
    r = client.post("/api/user-definitions", json={"definition": doc(ABOVE_12)})
    assert r.status_code == 200, r.text
    stored = svc.get(USER, r.json()["def_id"])["definition"]
    assert "expectations" not in stored["meta"]
