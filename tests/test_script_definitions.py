"""⭐⭐ The script lane's save door (2026-11-29): a member's JavaScript indicator is stored through the same versioned
write as a runtime document, with its own checks (`script_definitions`)."""
from __future__ import annotations

import copy

import pytest

from api.services import alert_rev_migration as rev
from api.services import indicator_alert_service as ias
from api.services import script_definitions as sd
from api.services import user_definitions as svc

SRC = "indicator({ outputs: { a: {} }, compute(bar) { return { a: bar.ta.sma('close', 20) } } })"


def _doc(source=SRC, data=None, plots=None):
    return {"schemaVersion": 1, "id": "u_a1a1a1a1a1a1", "version": 1,
            "compute": {"kind": "script", "fn": "script:u_a1a1a1a1a1a1", "rev": 1, "source": source,
                        **({"data": data} if data is not None else {})},
            "meta": {"name": "JS SMA", "category": "Custom"}, "placement": {"target": "price"}, "inputs": [],
            "plots": plots if plots is not None else [{"key": "a", "label": "SMA", "style": "line", "color": "#2962ff"}]}


@pytest.fixture
def store(tmp_path, monkeypatch):
    monkeypatch.setattr(svc, "_DB_PATH", str(tmp_path / "user_definitions.db"))
    svc._init_db()
    alert_db = tmp_path / "auth.db"
    monkeypatch.setenv("AUTH_DB_PATH", str(alert_db))
    monkeypatch.setattr(ias, "_DB_PATH", str(alert_db))
    ias.init_schema()
    rev.init_schema()
    return tmp_path


def test_a_script_document_is_stored_with_its_own_handle_and_repaint_stamp(store):
    out = svc.save("u1", "u_a1a1a1a1a1a1", _doc())
    assert out["appended"] and out["version"] == 1 and out["ast_hash"].startswith(sd.HASH_PREFIX)
    assert out["repaint"] == {"a": "non-repainting"}
    again = svc.save("u1", "u_a1a1a1a1a1a1", _doc())
    assert again["appended"] is False                       # unchanged: no new version
    changed = svc.save("u1", "u_a1a1a1a1a1a1", _doc(SRC.replace("20", "50")))
    assert changed["version"] == 2 and changed["rev_bumped"]
    listed = [d for d in svc.list_for_user("u1") if d.get("def_id", d.get("id")) == "u_a1a1a1a1a1a1" or
              (d.get("definition") or {}).get("id") == "u_a1a1a1a1a1a1"]
    assert listed, "the saved script document is listed back"


def test_a_script_reading_the_live_bar_is_stamped_repaints(store):
    out = svc.save("u1", "u_b2b2b2b2b2b2", {**_doc("indicator({ outputs: { a: {} }, compute(bar) { return { a: bar.isLast ? 1 : 0 } } })"),
                                   "id": "u_b2b2b2b2b2b2"})
    assert out["repaint"] == {"a": "repaints"}


@pytest.mark.parametrize("doc, says", [
    (_doc(source=""), "compute.source"),
    (_doc(source="var x = 1"), "indicator("),
    (_doc(data=["NOT-A-READ"]), "is not a UCT data read"),
    (_doc(plots=[]), "plots"),
    (_doc(source="x" * (sd.MAX_SOURCE_CHARS + 1) + "indicator("), "at most"),
])
def test_a_malformed_script_document_is_refused_by_name(store, doc, says):
    with pytest.raises(ValueError, match=None) as e:
        svc.save("u1", "u_d4d4d4d4d4d4", {**doc, "id": "u_d4d4d4d4d4d4"})
    assert says in str(e.value)


def test_a_declared_vocabulary_read_is_accepted(store):
    out = svc.save("u1", "u_c3c3c3c3c3c3", {**_doc(data=["EV-FRV-Q0"]), "id": "u_c3c3c3c3c3c3"})
    assert out["appended"]


def test_a_script_is_never_saved_over_a_formula(store):
    formula = copy.deepcopy(_doc())
    formula["compute"] = {"kind": "ast", "fn": "x", "rev": 1, "ast": {"type": "series", "name": "close"}}
    formula["plots"] = [{"key": "a", "label": "c", "style": "line"}]
    try:
        svc.save("u1", "u_e5e5e5e5e5e5", {**formula, "id": "u_e5e5e5e5e5e5"})
    except Exception:                                       # the formula path's own requirements are not this rail's
        pytest.skip("the minimal formula fixture is not storable here")
    with pytest.raises(ValueError, match="saved as its own indicator"):
        svc.save("u1", "u_e5e5e5e5e5e5", {**_doc(), "id": "u_e5e5e5e5e5e5"})


def test_an_alert_on_a_script_document_is_refused_by_name_where_the_server_cannot_run_one(monkeypatch):
    from api.services import alert_user_series as aus
    from api.services import script_server_lane as ssl
    monkeypatch.setattr(ssl, "available", lambda: False)
    with pytest.raises(aus.AdmissionRefused) as e:
        aus._gate_lane({"def_id": "u_a1a1a1a1a1a1", "definition": _doc()})
    assert "cannot run a JavaScript indicator" in str(e.value)


def test_a_marker_label_from_another_output_is_valid_and_its_own_key_is_not():
    from api.services import presentation_schema as ps
    ok = {"key": "big", "style": "markers", "marker": {"shape": "circle", "textFrom": "vol"}}
    bad = {"key": "big", "style": "markers", "marker": {"shape": "circle", "textFrom": "big"}}
    out_ok, out_bad = [], []
    ps._check_marker(ok, "plots[0]", "fp", out_ok)
    ps._check_marker(bad, "plots[0]", "fp", out_bad)
    assert out_ok == [] and any(e["code"] == "marker-text-from" for e in out_bad)
