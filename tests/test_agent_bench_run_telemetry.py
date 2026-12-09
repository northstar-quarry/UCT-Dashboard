"""Runner batch 8e, round 2 (AUDIT-2 hold, 12-07): END-TO-END pins through cmd_run (stub mode), not only unit pins.

- E6/E9: a server turn whose usage says repaired=server with a repair_cause lands in results.json measured.server_turns
  for ITS item (codes only). Removing the wrap_run_turn call, or forcing server_turns to [], fails here.
- The run manifest's data_store carries clock_frozen_at, copied from the store's own manifest.
The heavy parts are replaced in-process: the panel (vitest) is a fake that drives the server's wrapped run_turn once,
the HTTP server is not started, the model guard and the network are untouched; nothing reaches a model, key or ledger
row (stub mode never reserves)."""
import json
import os
import types

import pytest

from tools import agent_bench as ab
from tools import agent_bench_data as abd

ITEM = {"id": "tele-1", "family": "fam.tele", "turns": [{"say": "x", "expect": "act"}]}
CODES = {"repaired": "server", "plan_faults": ["unknown_ref"], "asked_for": ["unplanned"]}


def _catalog():
    if not os.path.isfile(ab.DEFAULT_CATALOG):
        pytest.skip("the pinned catalog file is not on this machine")
    return ab.load_catalog(ab.DEFAULT_CATALOG, ab.DEFAULT_CATALOG_SHA)


@pytest.fixture
def harness(tmp_path, monkeypatch):
    """Returns run(extra_args) -> (manifest, results) for one stub cmd_run of a one-item public set."""
    catalog = _catalog()
    monkeypatch.setattr(os, "environ", dict(os.environ))
    from api.services.uct_agent import turn
    import api.services.engine as engine
    # register every module attribute cmd_run mutates, so the test leaves the process as it found it
    for mod, name in ((turn, "run_turn"), (turn, "_default_caller"), (turn, "_research"), (turn, "_record_cost"),
                      (engine, "_get_anthropic_client")):
        if hasattr(mod, name):
            monkeypatch.setattr(mod, name, getattr(mod, name))

    def fake_run_turn(*_a, **_k):                 # the server's turn, as the router calls it
        return {"usage": {"repaired": "server", "repair_cause": ["unknown_ref", "Free text, never kept"], "input_tokens": 1},
                "envelope": {"disposition": "answer", "ops": [], "unplanned": True, "reply": "words never kept"}}
    monkeypatch.setattr(turn, "run_turn", fake_run_turn)
    monkeypatch.setattr(ab, "product_paths", lambda a: (ab.REPO, __file__))
    monkeypatch.setattr(ab, "load_catalog", lambda *_a: catalog)
    monkeypatch.setattr(ab, "load_set", lambda *_a: ({"visibility": "public", "items": [ITEM]}, "0" * 64))
    monkeypatch.setattr(ab, "arm_model_guard", lambda t, e: ["(test) not armed"])
    monkeypatch.setattr(ab, "model_guard_control", lambda t, e, m: {"(test)": "not run"})
    seen = {}
    real_build_app = ab.build_app

    def build_app(model, by_id, users, nonce):
        seen["model"] = model
        return real_build_app(model, by_id, users, nonce)
    monkeypatch.setattr(ab, "build_app", build_app)
    monkeypatch.setattr(ab, "serve", lambda app: (types.SimpleNamespace(should_exit=False), 0))
    real_run = ab.subprocess.run

    def fake_subprocess_run(args, *a, **k):      # only the panel run is faked; git calls are real
        if isinstance(args, (list, tuple)) and "vitest" in args:
            seen["model"].item = ITEM["id"]
            turn.run_turn(message="x", context={}, history=[])     # the router's call, through cmd_run's wrapper
            return types.SimpleNamespace(returncode=0)
        return real_run(args, *a, **k)
    monkeypatch.setattr(ab.subprocess, "run", fake_subprocess_run)

    def run(extra):
        out = tmp_path / f"out{len(extra)}"
        got = {}
        monkeypatch.setattr(ab, "cmd_run", lambda a: got.setdefault("a", a) and 0)
        ab.main(["run", "--set", "unused.json", "--set-sha256", "0" * 64, "--mode", "stub", "--out", str(out), *extra])
        a = got["a"]
        monkeypatch.setattr(ab, "cmd_run", REAL_CMD_RUN)
        assert ab.cmd_run(a) == 0
        return (json.load(open(out / "manifest.json", encoding="utf-8")), json.load(open(out / "results.json", encoding="utf-8")))
    return run


REAL_CMD_RUN = ab.cmd_run


def test_e6_e9_a_server_repair_lands_in_its_items_measured_server_turns(harness):
    manifest, results = harness([])
    row = [r for r in results if r["id"] == ITEM["id"]]
    assert len(row) == 1
    assert row[0]["measured"]["server_turns"] == [CODES]
    assert "Free text" not in json.dumps(results) and "words never kept" not in json.dumps(results)   # codes only
    assert manifest["server_flags_set"] == {k: ("unset" if k in ab.SERVER_SELECTORS else "off")
                                            for k in ab.SERVER_FLAG_ALLOW + ab.SERVER_FLAG_POP_ONLY}   # batch 8g / 8n


def test_the_run_manifest_data_store_carries_clock_frozen_at(harness, tmp_path, monkeypatch):
    store = {"content_sha256": "c" * 64, "seed": 20261205, "through": abd.DEFAULT_THROUGH, "format": "f",
             "clock_frozen_at": abd.DEFAULT_THROUGH, "build_network_attempts": 0, "network_attempts": []}
    # the real apply_env refuses once api.* store modules are imported (as they are in a test process); this stand-in
    # sets only what the server reads for the study switch (the store itself is never opened here)
    monkeypatch.setattr(abd, "apply_env", lambda out: os.environ.__setitem__("UCT_AGENT_STUDY", "1"))
    monkeypatch.setattr(abd, "build", lambda out, **k: dict(store))
    monkeypatch.setattr(abd, "install", lambda m, **k: (lambda: None))
    monkeypatch.setattr(abd, "net_guard_control", lambda: {"control": "(test)"})
    manifest, _results = harness(["--data-store", str(tmp_path / "store"), "--data-stale-ok"])
    assert manifest["data_store"]["clock_frozen_at"] == abd.DEFAULT_THROUGH
    assert manifest["data_store"]["through"] == abd.DEFAULT_THROUGH


def test_d3_the_frozen_classes_carry_the_clock_marker_the_freeze_recognises():
    fz = abd._frozen_datetime_module("2026-12-04")
    assert fz.date.__bench_clock__ == "2026-12-04" and fz.datetime.__bench_clock__ == "2026-12-04"
    assert abd._clock_kind(fz.date) == "date" and abd._clock_kind(fz.datetime) == "datetime" and abd._clock_kind(fz) == "module"
