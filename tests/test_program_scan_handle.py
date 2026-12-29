"""⭐⭐ (2026-12-29) A PROGRAM'S SCAN RESULTS ARE FOUND WHERE THEY ARE FILED.

The nightly sweep files a JavaScript indicator's hits under ``scan_script.handle`` (``script-scan:sha256:…``, a hash of its
stored document). ⚰️ The browser asked with three other keys: the My Scans panel with ``compute.fn`` (``script:<id>``),
"Use as filter" and the overnight bell with the row's ``ast_hash`` (``script:sha256:…``). Nothing is filed under any of
them, so a program's nightly results said "not run" every night, its filter matched no stock and its bell never rang.

The browser cannot derive the handle, so the list says it: a scannable program's row carries ``scan_handle``, the same
string the sweep files under. And the handle now covers the saved indicators the program copies (``compute.uses``):
two programs with one text and different copies no longer share a night's hits."""
from __future__ import annotations

import hashlib
import json

import pytest

from api.routers import user_definitions as router_mod
from api.services import alert_rev_migration as rev
from api.services import indicator_alert_service as ias
from api.services import user_definitions as svc
from api.services.screener import scan_evaluator, scan_script

pytest.importorskip("quickjs")

USER = "u-scan-handle"
MEMBER = {"id": USER, "role": "member", "plan": "pro"}
HIT = "indicator({ name: 'Above', outputs: { hit: {} }, compute(bar) { return { hit: bar.close > bar.open } } })"
TWO = "indicator({ name: 'Two', outputs: { a: {}, b: {} }, compute(bar) { return { a: bar.close, b: bar.open } } })"
USES = ("indicator({ name: 'Uses', uses: ['Base'], outputs: { hit: {} }, "
        "compute(bar) { return { hit: bar.use('Base') > 0 } } })")


def program(def_id: str, source: str = HIT, plots=("hit",), **compute) -> dict:
    return {"schemaVersion": 1, "id": def_id, "version": 1,
            "compute": {"kind": "script", "fn": f"script:{def_id}", "rev": 2, "source": source, "data": [], **compute},
            "meta": {"name": "A program"}, "placement": {"target": "pane"}, "inputs": [],
            "plots": [{"key": k, "label": k, "style": "line"} for k in plots]}


def formula(def_id: str) -> dict:
    tree = {"type": "op", "name": ">", "args": [{"type": "series", "name": "close"}, {"type": "series", "name": "open"}]}
    return {"schemaVersion": 1, "id": def_id, "version": 1, "meta": {"name": "A formula", "shortName": "F", "repaint": "non-repainting"},
            "compute": {"kind": "ast", "ast": tree}, "placement": {"target": "price"},
            "plots": [{"key": "value", "style": "line", "role": "primary"}], "inputs": []}


def copy(alias: str, tree_hash: str) -> dict:
    return {"alias": alias, "def_id": "u_5ca0000000b1", "version": 1, "output": "value", "name": "Base", "tree_hash": tree_hash,
            "tree": {"type": "series", "name": "close"}, "semantics": 2}


@pytest.fixture
def store(tmp_path, monkeypatch):
    monkeypatch.setattr(svc, "_DB_PATH", str(tmp_path / "user_definitions.db"))
    svc._init_db()
    alert_db = tmp_path / "auth.db"
    monkeypatch.setenv("AUTH_DB_PATH", str(alert_db))
    monkeypatch.setattr(ias, "_DB_PATH", str(alert_db))
    ias.init_schema()
    rev.init_schema()
    router_mod._reset_list_caches()
    yield tmp_path
    router_mod._reset_list_caches()


def rows():
    listed = router_mod.list_definitions(user=dict(MEMBER), graph=True, engine=None)
    listed = listed if isinstance(listed, list) else listed.get("definitions") or listed.get("rows") or listed.get("items")
    return {r["def_id"]: r for r in listed}


# ── the handle ─────────────────────────────────────────────────────────────────────────────────────────────────────────

def test_the_handle_the_list_can_say_is_the_one_the_sweep_files_under():
    doc = program("u_5ca0000000a1")
    said = scan_script.results_handle(doc)
    assert said == scan_script.script_scan_spec(doc)["def_hash"] == scan_evaluator._result_handle(doc)
    assert said.startswith(scan_script.HANDLE_PREFIX)
    # and it is neither of the two keys the browser used to ask with
    assert said != doc["compute"]["fn"]
    from api.services import script_definitions
    assert said != script_definitions.handle(doc)


def test_CONTROL_no_handle_for_a_formula_or_a_program_with_two_outputs():
    assert scan_script.results_handle(formula("u_5ca0000000a2")) is None
    assert scan_script.results_handle(program("u_5ca0000000a3", TWO, plots=("a", "b"))) is None
    assert scan_script.results_handle(None) is None


def test_a_program_that_uses_no_saved_indicator_is_filed_where_it_always_was():
    doc = program("u_5ca0000000a4")
    body = {"lane": scan_script.HANDLE_LANE, "source": HIT, "plot": "hit", "inputs": [], "timeframes": []}
    before = scan_script.HANDLE_PREFIX + hashlib.sha256(
        json.dumps(body, sort_keys=True, separators=(",", ":"), ensure_ascii=False, default=str).encode("utf-8")).hexdigest()
    assert scan_script.handle(doc, "hit") == before


def test_two_programs_with_one_text_and_different_copies_are_filed_apart():
    one = program("u_5ca0000000a5", USES, uses=[copy("Base", "sha256:" + "a" * 64)])
    other = program("u_5ca0000000a5", USES, uses=[copy("Base", "sha256:" + "b" * 64)])
    none = program("u_5ca0000000a5", USES)
    assert len({scan_script.handle(one, "hit"), scan_script.handle(other, "hit"), scan_script.handle(none, "hit")}) == 3
    # the same copy is the same handle
    assert scan_script.handle(one, "hit") == scan_script.handle(program("u_5ca0000000a5", USES, uses=[copy("Base", "sha256:" + "a" * 64)]), "hit")


# ── the list says it ───────────────────────────────────────────────────────────────────────────────────────────────────

def test_a_scannable_programs_row_says_where_its_results_are_filed(store):
    svc.save(USER, "u_5ca0000000a6", program("u_5ca0000000a6"))
    row = rows()["u_5ca0000000a6"]
    assert row["scannable"] is True
    assert row["scan_handle"] == scan_evaluator._result_handle(row["definition"])
    assert row["scan_handle"] == scan_evaluator._result_handle(svc.get(USER, "u_5ca0000000a6")["definition"])
    assert row["scan_handle"] != row["ast_hash"] and row["scan_handle"] != row["definition"]["compute"]["fn"]


#: one output, and a read only a chart below a day holds: a scan refuses it, though it has a handle a careless stamp could say
HOURLY = ("indicator({ name: 'Hourly', timeframes: ['60'], outputs: { hit: {} }, "
          "compute(bar) { return { hit: bar.close > bar.tf('60').close } } })")


def test_CONTROL_a_formulas_row_and_an_unscannable_programs_row_say_none(store):
    svc.save(USER, "u_5ca0000000a7", formula("u_5ca0000000a7"))
    svc.save(USER, "u_5ca0000000a8", program("u_5ca0000000a8", TWO, plots=("a", "b")))
    svc.save(USER, "u_5ca0000000aa", program("u_5ca0000000aa", HOURLY, timeframes=["60"]))
    listed = rows()
    assert listed["u_5ca0000000a7"]["scannable"] is True and "scan_handle" not in listed["u_5ca0000000a7"]
    assert listed["u_5ca0000000a8"]["scannable"] is False and "scan_handle" not in listed["u_5ca0000000a8"]
    # refused for its read, not for its shape: it has a handle, and the row still says none
    assert scan_script.results_handle(listed["u_5ca0000000aa"]["definition"]) is not None
    assert listed["u_5ca0000000aa"]["scannable"] is False and "scan_handle" not in listed["u_5ca0000000aa"]


def test_the_row_says_it_again_from_the_cached_verdict(store):
    svc.save(USER, "u_5ca0000000a9", program("u_5ca0000000a9"))
    first = rows()["u_5ca0000000a9"]["scan_handle"]
    assert rows()["u_5ca0000000a9"]["scan_handle"] == first
