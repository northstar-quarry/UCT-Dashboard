"""KIND LABELS (UCT_AGENT_KIND_LABELS, OFF by default; DESIGN-KIND-LABELS-1207.md).

Off: every prompt the server builds and /api/agent/config are byte-identical to before (the existing prompt-hash pins hold that
for the default path; here: unset == "0" == "on"/"true"/"yes" for this flag, which reads ONLY "1").
On: each catalog line's target names the join key (`targets`, which the browser stamps on every context ref with the target
kinds whose adapters accept it), one TARGETS rule line follows the actions, and the config says kind_labels: true.
No paid call.
"""
from __future__ import annotations

import importlib

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.services.uct_agent import turn
from tests.test_uct_agent import CAPS

rx = importlib.import_module("api.routers.uct_agent")
NOKIND = {"name": "app.ping", "domain": "app", "target": "", "risk": "local", "reversible": True, "summary": "x", "hints": None,
          "args": {"type": "object", "properties": {}, "required": [], "additionalProperties": False}}
ALL = turn.validate_manifest(CAPS + [NOKIND])


def prompts():
    return (turn.system_prompt(ALL), "".join(turn.system_parts(ALL)), "".join(turn.nl1_system_texts(ALL, [], None)))


def test_the_flag_reads_only_exactly_1(monkeypatch):
    monkeypatch.delenv(turn.KIND_LABELS_ENV, raising=False)
    assert turn.kind_labels_enabled() is False
    for v in ("0", "true", "on", "yes", ""):
        monkeypatch.setenv(turn.KIND_LABELS_ENV, v)
        assert turn.kind_labels_enabled() is False
    monkeypatch.setenv(turn.KIND_LABELS_ENV, "1")
    assert turn.kind_labels_enabled() is True


def test_off_every_prompt_is_unchanged_and_names_no_targets_key(monkeypatch):
    monkeypatch.delenv(turn.KIND_LABELS_ENV, raising=False)
    off = prompts()
    for v in ("0", "true"):
        monkeypatch.setenv(turn.KIND_LABELS_ENV, v)
        assert prompts() == off
    assert all("TARGETS:" not in p and "a ref whose targets list" not in p for p in off)


def test_on_each_line_names_its_own_target_kind_and_one_rule_line(monkeypatch):
    monkeypatch.setenv(turn.KIND_LABELS_ENV, "1")
    for p in prompts():
        for c in ALL:
            if c["target"]:
                assert f"- {c['name']}(" in p and f"[target: {c['target']}, a ref whose targets list {c['target']}" in p, c["name"]
        assert "[target: , a ref" not in p                          # an action with no target kind gets no label
        assert p.count(turn._KIND_LABELS_RULE) == 1


def _config(monkeypatch):
    monkeypatch.setattr(rx, "is_paid_user", lambda u: True)
    from api.middleware.auth_middleware import get_current_user_with_plan
    app = FastAPI()
    app.include_router(rx.router)
    app.dependency_overrides[get_current_user_with_plan] = lambda: {"id": "5d1f0a9e-7b2c-4e11-9a3d-0c7e2f4b1a01", "plan": "pro", "role": "admin"}
    r = TestClient(app, raise_server_exceptions=False).get("/api/agent/config")
    assert r.status_code == 200, r.text
    return r.json()


def test_config_key_is_absent_while_off_and_true_while_on(monkeypatch):
    monkeypatch.delenv(turn.KIND_LABELS_ENV, raising=False)
    assert "kind_labels" not in _config(monkeypatch)
    monkeypatch.setenv(turn.KIND_LABELS_ENV, "0")
    assert "kind_labels" not in _config(monkeypatch)
    monkeypatch.setenv(turn.KIND_LABELS_ENV, "1")
    assert _config(monkeypatch)["kind_labels"] is True
