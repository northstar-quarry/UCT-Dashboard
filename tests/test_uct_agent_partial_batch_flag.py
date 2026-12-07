"""Compound planning (2026-12-07): UCT_AGENT_PARTIAL_BATCH (DEFAULT OFF) is reported by /api/agent/config as
`partial_batch: true` ONLY when on. While off, the key is absent, so the config body is master's. The browser turns
partial execution on only when the config said exactly true (app/src/agent/agentClient.js serverPartialBatch).
"""
from __future__ import annotations

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.routers import uct_agent as rx

ME = {"id": "u-me", "plan": "pro", "role": "admin"}


@pytest.fixture
def client():
    def build(user):
        from api.middleware.auth_middleware import get_current_user_with_plan
        app = FastAPI()
        app.include_router(rx.router)
        app.dependency_overrides[get_current_user_with_plan] = lambda: user
        return TestClient(app)
    return build


def test_partial_batch_off_by_default_and_the_key_is_absent(monkeypatch, client):
    monkeypatch.delenv(rx.PARTIAL_BATCH_ENV, raising=False)
    assert rx.partial_batch_enabled() is False
    assert "partial_batch" not in client(ME).get("/api/agent/config").json()


@pytest.mark.parametrize("value,on", [("1", True), ("true", True), (" ON ", True), ("yes", True),
                                      ("", False), ("0", False), ("false", False), ("off", False), ("2", False), ("enabled", False)])
def test_partial_batch_env_values(monkeypatch, client, value, on):
    monkeypatch.setenv(rx.PARTIAL_BATCH_ENV, value)
    assert rx.partial_batch_enabled() is on
    body = client(ME).get("/api/agent/config").json()
    if on:
        assert body["partial_batch"] is True
    else:
        assert "partial_batch" not in body
