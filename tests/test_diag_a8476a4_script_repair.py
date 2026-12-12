"""Diag a8476a4 (2026-12-07), script:shape: a compile/shape repair uses the schema repair's room rule (1.0x the longest
call, 5 s to spare), never the 1.5x stacked-call rule. Mutant: `another_call_fits` back in `script_conversation`'s shape
repair makes `test_a_shape_repair_runs_when_only_the_1x_rule_fits` red (one call, `script:shape`)."""
from __future__ import annotations

from api.services import script_conversation as sc
from tests.test_p2_truth_server import conv, empty_view, model  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name
from tests.test_script_conversation import GOOD, TABLE_REQUEST, WRONG_VERSION, ACCEPTS, CHART, lane, writes  # noqa: F401


def _ask(conv):
    return conv.converse(TABLE_REQUEST, user_id="u1", view=empty_view(0), chart=CHART, admin=True, accepts=ACCEPTS)


def test_a_shape_repair_runs_when_only_the_1x_rule_fits(conv, clean_env, model, lane, monkeypatch):
    monkeypatch.setattr(conv, "another_call_fits", lambda *_, **__: False)
    monkeypatch.setattr(conv, "schema_repair_fits", lambda *_, **__: True)
    client = model([writes(WRONG_VERSION), writes()])
    r = _ask(conv)
    assert len(client.calls) == 2 and r["ok"] is True and r["script"]["pine"] == GOOD


def test_CONTROL_no_shape_repair_past_the_ceiling(conv, clean_env, model, lane, monkeypatch):
    monkeypatch.setattr(conv, "another_call_fits", lambda *_, **__: True)
    monkeypatch.setattr(conv, "schema_repair_fits", lambda *_, **__: False)
    client = model([writes(WRONG_VERSION), writes()])
    r = _ask(conv)
    assert len(client.calls) == 1 and r["ok"] is False and r["gate"] == sc.SHAPE_GATE
