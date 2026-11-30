"""H4: indicators on indicators, pinned to a version (`api/services/definition_uses.py`).

CLAIMED, each by a hand-built fixture with a known answer (real store, real server lane via G11's columns):
  * a new indicator built on a saved one's output computes that output (its inputs at their defaults), wrapped;
  * an edit to the source does NOT move the downstream indicator's values; its row says the source changed and
    offers the update;
  * the update is applied only when asked, saves a new version, and then computes the new maths;
  * a source version with the same maths is "same-maths" (no update offered); a deleted source is named, and the
    pinned copy goes on computing;
  * a script source is refused by name; a copy the member edited away refuses the update and changes nothing;
  * the HTTP doors (compose, the served `uses`, update).
Mutation-proved: ci/mutants/g11-h4-h9.json.
"""
from __future__ import annotations

import copy

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.middleware.auth_middleware import get_current_user_with_plan
from api.services import definition_uses as du
from api.services import indicator_columns as ic
from api.services import user_definitions as svc
from tests.test_indicator_columns import DAYS, NIGHT, Store, _bars

USER = "u-h4"
CLOSE = {"type": "series", "name": "close"}
#: close * k, with the input k (default 2)
TIMES_K = {"type": "op", "name": "*", "args": [CLOSE, {"type": "series", "name": "k"}]}


def _source(k_default=2, name="Doubled", tree=None) -> dict:
    return {"schemaVersion": 1, "version": 1, "meta": {"name": name, "shortName": name[:6]},
            "compute": {"kind": "ast", "ast": copy.deepcopy(tree or TIMES_K)}, "placement": {"target": "pane"},
            "plots": [{"key": "value", "style": "line", "role": "primary"}],
            "inputs": [{"key": "k", "type": "float", "default": k_default}]}


@pytest.fixture
def store(tmp_path, monkeypatch):
    from api.services import alert_rev_migration as rev
    from api.services import indicator_alert_service as ias
    monkeypatch.setattr(svc, "_DB_PATH", str(tmp_path / "user_definitions.db"))
    svc._init_db()
    alert_db = tmp_path / "auth.db"          # a maths change migrates alert bindings (`tests/test_door_stamps.py`)
    monkeypatch.setenv("AUTH_DB_PATH", str(alert_db))
    monkeypatch.setattr(ias, "_DB_PATH", str(alert_db))
    ias.init_schema()
    rev.init_schema()
    monkeypatch.setenv(ic.FLAG, "1")


def _save(doc, def_id=None) -> dict:
    def_id = def_id or svc.new_def_id()
    svc.save(USER, def_id, dict(doc, id=def_id))
    return svc.get(USER, def_id)


def _value(def_id: str) -> float:
    key = f"ind:{def_id}.value"
    cell = ic.columns_for(USER, [key], ["AAPL"], now=NIGHT, reader=Store({"AAPL": _bars(DAYS[:100])}))
    return cell[key]["cells"]["AAPL"]["value"]


def test_built_on_an_output_it_computes_that_output_at_its_defaults_wrapped(store):
    a = _save(_source())
    b = du.compose(USER, a["def_id"], "value", "sma", 3)
    # 2 * close, closes 197..199 last three: SMA(3) = 2 * 198
    assert _value(b["def_id"]) == pytest.approx(396.0)
    [pin] = b["definition"]["meta"]["uses"]
    assert pin["def_id"] == a["def_id"] and pin["version"] == a["version"] and pin["output"] == "value"
    assert b["definition"]["compute"]["ast"]["args"][0] == {"type": "op", "name": "*", "args": [
        CLOSE, {"type": "num", "value": 2.0}]}
    plain = du.compose(USER, a["def_id"], "value", "none")
    assert _value(plain["def_id"]) == pytest.approx(398.0)


def test_an_edit_to_the_source_does_not_move_the_downstream_values_and_offers_the_update(store):
    a = _save(_source())
    b = du.compose(USER, a["def_id"], "value", "sma", 3)
    _save(_source(k_default=3), a["def_id"])                       # the source's maths moved: 3 * close
    assert _value(a["def_id"]) == pytest.approx(597.0)
    assert _value(b["def_id"]) == pytest.approx(396.0)              # pinned: still 2 * close
    [st] = du.status_for(USER, svc.get(USER, b["def_id"]))
    assert st["state"] == du.STATE_CHANGED and st["offer_update"] is True
    assert (st["pinned"], st["latest"]) == (1, 2)
    assert "still computes version 1" in st["sentence"] and "update to use version 2" in st["sentence"]


def test_the_update_is_applied_only_when_asked_and_then_computes_the_new_maths(store):
    a = _save(_source())
    b = du.compose(USER, a["def_id"], "value", "sma", 3)
    _save(_source(k_default=3), a["def_id"])
    assert svc.get(USER, b["def_id"])["version"] == b["version"]   # nothing moved by itself
    b2 = du.update(USER, b["def_id"])
    assert b2["version"] == b["version"] + 1
    assert _value(b["def_id"]) == pytest.approx(594.0)              # SMA(3) of 3 * close
    [st] = du.status_for(USER, b2)
    assert st["state"] == du.STATE_CURRENT and st["offer_update"] is False
    with pytest.raises(du.UseRefused, match="nothing to update"):
        du.update(USER, b["def_id"])


def test_a_source_version_with_the_same_maths_offers_nothing(store):
    a = _save(_source())
    b = du.compose(USER, a["def_id"], "value", "none")
    _save(_source(name="Doubled renamed"), a["def_id"])
    [st] = du.status_for(USER, svc.get(USER, b["def_id"]))
    assert st["state"] == du.STATE_SAME_MATHS and st["offer_update"] is False


def test_a_deleted_source_is_named_and_the_copy_goes_on_computing(store):
    a = _save(_source())
    b = du.compose(USER, a["def_id"], "value", "none")
    svc.soft_delete(USER, a["def_id"])
    [st] = du.status_for(USER, svc.get(USER, b["def_id"]))
    assert st["state"] == du.STATE_SOURCE_DELETED and "pinned copy of version 1" in st["sentence"]
    assert _value(b["def_id"]) == pytest.approx(398.0)


def test_a_script_source_is_refused_by_name(store):
    row = {"def_id": "u_0123456789ab", "version": 1, "definition": {
        "meta": {"name": "Scripted"}, "compute": {"kind": "script", "source": "plot(close)"},
        "plots": [{"key": "value", "style": "line"}], "inputs": []}}
    with pytest.raises(du.UseRefused, match="Scripted is a script indicator"):
        du.source_tree(row, "value")
    with pytest.raises(du.UseRefused, match="has no output 'nope'"):
        du.source_tree(dict(row, definition=_source()), "nope")


def test_a_copy_edited_away_refuses_the_update_and_changes_nothing(store):
    a = _save(_source())
    b = du.compose(USER, a["def_id"], "value", "sma", 3)
    edited = copy.deepcopy(b["definition"])
    edited["compute"]["ast"] = {"type": "call", "name": "sma", "args": [CLOSE, {"type": "num", "value": 3}]}
    _save(edited, b["def_id"])
    _save(_source(k_default=3), a["def_id"])
    before = svc.get(USER, b["def_id"])["version"]
    with pytest.raises(du.UseRefused, match="no longer in this formula"):
        du.update(USER, b["def_id"])
    assert svc.get(USER, b["def_id"])["version"] == before


def test_the_wrap_is_bounded():
    with pytest.raises(du.UseRefused, match="whole number from 1"):
        du.wrap(TIMES_K, "ema", 0)
    with pytest.raises(du.UseRefused, match="unknown wrap"):
        du.wrap(TIMES_K, "wma", 3)


def test_the_http_doors(store):
    from api.routers import user_definitions as router_mod
    a = _save(_source())
    app = FastAPI()
    app.include_router(router_mod.router)
    app.dependency_overrides[get_current_user_with_plan] = lambda: {"id": USER, "role": "user", "plan": "premium"}
    client = TestClient(app)
    r = client.post("/api/user-definitions/compose", json={"source": f"{a['def_id']}.value", "wrap": "ema",
                                                           "length": 5})
    assert r.status_code == 200, r.text
    b_id = r.json()["def_id"]
    bad = client.post("/api/user-definitions/compose", json={"source": f"{a['def_id']}.nope"})
    assert bad.status_code == 400 and "has no output" in bad.json()["detail"]
    _save(_source(k_default=3), a["def_id"])
    listed = next(x for x in client.get("/api/user-definitions").json()["definitions"] if x["def_id"] == b_id)
    assert listed["uses"][0]["state"] == du.STATE_CHANGED
    assert client.get(f"/api/user-definitions/{b_id}").json()["uses"][0]["offer_update"] is True
    up = client.post(f"/api/user-definitions/{b_id}/uses/update", json={})
    assert up.status_code == 200, up.text
    assert up.json()["uses"][0]["state"] == du.STATE_CURRENT
    again = client.post(f"/api/user-definitions/{b_id}/uses/update", json={})
    assert again.status_code == 400 and "nothing to update" in again.json()["detail"]
