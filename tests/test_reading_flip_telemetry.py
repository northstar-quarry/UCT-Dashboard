"""Design A (2026-12-05): a pressed "how I read your ask" chip is counted as `reading_flip`.

Mutant that must turn this red: omit "reading_flip" from CLIENT_FIREABLE_EVENTS (or from the
event set): the client door then answers 400 and nothing is logged.
"""
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.services import indicator_telemetry as telemetry
from tests.test_indicator_telemetry import db, _rows  # noqa: F401  (the shared temp-db fixture)


@pytest.fixture
def app(db):  # noqa: F811
    from api.middleware.auth_middleware import get_current_user
    from api.routers import indicator_telemetry as router_mod
    a = FastAPI()
    a.include_router(router_mod.router)
    a.dependency_overrides[get_current_user] = lambda: {"id": "u1", "role": "user"}
    return a


def test_reading_flip_is_client_fireable_and_logged(app, db):  # noqa: F811
    resp = TestClient(app).post("/api/indicator-telemetry/event", json={
        "event": "reading_flip", "import_id": "conv_12345678:gap_reference",
        "props": {"conversation_id": "conv_12345678", "reading": "gap_reference", "choice": "prior_high"},
    })
    assert resp.status_code == 200, resp.text
    rows = _rows(db, "u1", "reading_flip")
    assert len(rows) == 1
    assert rows[0]["reading"] == "gap_reference" and rows[0]["choice"] == "prior_high"


def test_reading_flip_never_carries_words():
    out = telemetry.sanitize_props("reading_flip", {"reading": "gap = open vs prior close", "choice": "prior_high"})
    assert "reading" not in out and out["choice"] == "prior_high"
