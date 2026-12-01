"""The names a member's indicator columns show, and the column request refused by name (live check 2026-11-30).

CLAIMED, each against the label a member read in production:
  * a long name is never cut mid-word ("ATR Extensio", "Oops Reversa", "Follow-Throu"): the full name, or a cut at a
    word boundary with an ellipsis; the legend chip's 12-character `shortName` is not the column's name;
  * an output is named by its plot's own label ("Uncharted: out2" ... "out24" read the raw key because the label was
    looked up under `title`), and by its key only when the definition gives nothing;
  * two saved indicators with one name are told apart (by when each was saved, then their order);
  * the catalog groups a many-output indicator's outputs (`indicator`, `output`) and the cells carry the SAME label;
  * `POST /columns` with an unknown or missing field is a 422 naming the field, never a 200 of empty cells; an
    unreadable key is refused by name in the answer, never dropped.
Mutation-proved: ci/mutants/labels-columns-ask.json.
"""
from __future__ import annotations

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.middleware.auth_middleware import get_current_user_with_plan
from api.services import indicator_columns as ic
from api.services import user_definitions as svc

USER = "u-g11-labels"
CLOSE = {"type": "series", "name": "close"}


def _row(def_id, name, plots, *, short=None, created_at=1_764_000_000):
    meta = {"name": name}
    if short:
        meta["shortName"] = short
    return {"def_id": def_id, "created_at": created_at, "definition": {"meta": meta, "plots": plots}}


def _p(key, label=None, **kw):
    out = {"key": key, "style": "line", **kw}
    if label is not None:
        out["label"] = label
    return out


# ─── the word-boundary rule ──────────────────────────────────────────────────

def test_a_name_that_fits_is_whole_and_a_long_one_is_cut_at_a_word_never_mid_word():
    assert ic.shorten("ATR Extension", 40) == "ATR Extension"
    assert ic.shorten("Follow-Through Day Confirmation", 40) == "Follow-Through Day Confirmation"
    long = "Uncharted Territory Market Structure Suite Version Two"
    got = ic.shorten(long, 40)
    assert got == "Uncharted Territory Market Structure…" and len(got) <= 40
    assert got[:-1] in long and long[len(got) - 1] == " "                       # cut at a space, never inside a word
    # a first word longer than the limit is kept whole (an ellipsis only when more follows)
    assert ic.shorten("Supercalifragilistic", 8) == "Supercalifragilistic"
    assert ic.shorten("Supercalifragilistic Pullback", 8) == "Supercalifragilistic…"
    # a word that ends exactly at the room left is kept
    assert ic.shorten("abcd efgh ijkl", 10) == "abcd efgh…"


def test_the_column_name_is_the_indicators_name_never_the_legend_chips_abbreviation():
    row = _row("u_000000000001", "Oops Reversal", [_p("value")], short="Oops Reversa")
    assert ic.labels_for(row)["value"]["label"] == "Oops Reversal"
    assert ic.indicator_name(_row("u_000000000002", "", [_p("value")], short="FTD")) == "FTD"


# ─── the output's own label ──────────────────────────────────────────────────

def test_an_output_is_named_by_its_plots_label_and_by_its_key_only_when_there_is_none():
    row = _row("u_000000000003", "ATR Extension", [_p("value", "ATR"), _p("ext", "Extension %"), _p("out3"),
                                                    _p("lv", "Levels", style="hlines")])
    got = ic.labels_for(row)
    assert got["value"]["label"] == "ATR Extension: ATR"
    assert got["ext"]["label"] == "ATR Extension: Extension %"
    assert got["out3"]["label"] == "ATR Extension: out3"                      # nothing given: the key
    assert "lv" not in got                                                    # a level-lines guide is no column
    assert got["ext"]["indicator"] == "ATR Extension" and got["ext"]["output"] == "Extension %"
    # a `title` stands in when a plot has no `label`
    assert ic.output_labels({"plots": [_p("a", title="Fast"), _p("b", "Slow")]}) == {"a": "Fast", "b": "Slow"}


def test_a_one_output_indicator_with_a_levels_guide_is_named_alone():
    row = _row("u_000000000004", "Distribution", [_p("ddCount", "Distribution days"),
                                                   _p("levels", "Levels", style="hlines")])
    assert ic.labels_for(row)["ddCount"] == {"label": "Distribution", "short": "Distribution",
                                             "indicator": "Distribution", "output": None}


def test_two_outputs_with_one_label_are_told_apart_by_their_keys():
    got = ic.output_labels({"plots": [_p("a", "MA"), _p("b", "ma"), _p("c", "Signal")]})
    assert got == {"a": "MA (a)", "b": "ma (b)", "c": "Signal"}


# ─── two indicators, one name ────────────────────────────────────────────────

def test_two_indicators_with_one_name_say_when_each_was_saved():
    day = 86_400
    rows = [_row("u_00000000000a", "Oops Reversal", [_p("value")], created_at=1_764_000_000),
            _row("u_00000000000b", "Oops Reversal", [_p("value")], created_at=1_764_000_000 + 3 * day),
            _row("u_00000000000c", "Tight Pullback", [_p("value")])]
    names = ic.display_names(rows)
    assert names["u_00000000000c"] == "Tight Pullback"
    a, b = names["u_00000000000a"], names["u_00000000000b"]
    assert a != b and a.startswith("Oops Reversal (saved ") and b.startswith("Oops Reversal (saved ")


def test_saved_the_same_minute_they_are_told_apart_by_order_and_same_day_by_the_minute():
    rows = [_row("u_00000000000a", "Oops", [_p("value")], created_at=1_764_000_000),
            _row("u_00000000000b", "oops", [_p("value")], created_at=1_764_000_000)]
    assert ic.display_names(rows) == {"u_00000000000a": "Oops (1)", "u_00000000000b": "oops (2)"}
    rows[1]["created_at"] = 1_764_000_000 + 600
    names = ic.display_names(rows)
    assert names["u_00000000000a"] != names["u_00000000000b"]
    assert all(":" in n for n in names.values())                             # the minute, as HH:MM


# ─── the catalog and the cells, through the store ────────────────────────────

@pytest.fixture
def store(tmp_path, monkeypatch):
    monkeypatch.setattr(svc, "_DB_PATH", str(tmp_path / "user_definitions.db"))
    svc._init_db()
    monkeypatch.setenv(ic.FLAG, "1")


def _sma(n):
    return {"type": "call", "name": "sma", "args": [CLOSE, {"type": "num", "value": n}]}


def _two_output(name, short=None):
    trees = {"a": _sma(3), "b": _sma(2)}
    meta = {"name": name, **({"shortName": short} if short else {})}
    return {"schemaVersion": 1, "version": 1, "meta": meta, "placement": {"target": "overlay"}, "inputs": [],
            "plots": [{"key": "a", "style": "line", "role": "primary", "label": "Fast line"},
                      {"key": "b", "style": "line", "label": "Slow line"}],
            "compute": {"kind": "ast", "ast": _sma(3), "trees": trees, "scanPlot": "a",
                        "source": "sma(close, 3)", "sources": {"a": "sma(close, 3)", "b": "sma(close, 2)"},
                        "treesHash": svc.trees_hash(trees)}}


def test_the_catalog_and_the_cells_carry_one_label_grouped_and_told_apart(store):
    one = svc.save(USER, svc.new_def_id(), _two_output("Oops Reversal", "Oops Reversa"))
    two = svc.save(USER, svc.new_def_id(), _two_output("Oops Reversal", "Oops Reversa"))
    cat = [c for c in ic.catalog_for(USER) if c["group"] == "Your indicators"]
    assert len(cat) == 4
    labels = {c["key"]: c["label"] for c in cat}
    assert len(set(labels.values())) == 4                                    # two indicators, one name: told apart
    assert all("Reversa:" not in v and "Reversa " not in v for v in labels.values())
    first = [c for c in cat if c["def_id"] == one["def_id"]]
    assert {c["output"] for c in first} == {"Fast line", "Slow line"}
    assert len({c["indicator"] for c in first}) == 1 and first[0]["indicator"].startswith("Oops Reversal (")
    keys = [f"ind:{two['def_id']}.b"]
    out = ic.columns_for(USER, keys, ["AAPL"], reader=lambda *_a: [])
    assert out[keys[0]]["label"] == labels[keys[0]]                          # the cells say what the picker said
    assert out[keys[0]]["short"].endswith("…") and len(out[keys[0]]["short"]) <= ic.SHORT_MAX


def test_an_unreadable_key_is_refused_by_name_never_dropped(store):
    out = ic.columns_for(USER, ["price"], ["AAPL"], reader=lambda *_a: [])
    assert out["price"]["refused"]["reason"] == ic.R_NOT_FOUND
    assert "'price' is not an indicator column key" in out["price"]["refused"]["why"]


def _client():
    from api.routers import user_definitions as router_mod
    app = FastAPI()
    app.include_router(router_mod.router)
    app.dependency_overrides[get_current_user_with_plan] = lambda: {"id": USER, "role": "user", "plan": "premium"}
    return TestClient(app)


@pytest.mark.parametrize("body, field, kind", [
    ({"keys": ["ind:h:rsi"], "symbols": ["AAPL"]}, "symbols", "extra_forbidden"),
    ({"keys": ["ind:h:rsi"], "symbols": ["AAPL"]}, "syms", "missing"),
    ({"syms": ["AAPL"]}, "keys", "missing"),
    ({"keys": ["ind:h:rsi"], "syms": []}, "syms", "too_short"),
])
def test_a_malformed_column_request_is_a_422_naming_the_field_never_empty_cells(store, body, field, kind):
    got = _client().post("/api/user-definitions/columns", json=body)
    assert got.status_code == 422, got.text
    assert any(e["loc"][-1] == field and e["type"] == kind for e in got.json()["detail"]), got.json()


def test_CONTROL_a_well_formed_request_is_answered(store, monkeypatch):
    monkeypatch.setattr(ic, "_read_bars", lambda *_a: [])
    got = _client().post("/api/user-definitions/columns", json={"keys": ["ind:h:close"], "syms": ["ZZZZ"]})
    assert got.status_code == 200
    assert got.json()["columns"]["ind:h:close"]["cells"]["ZZZZ"]["state"] == ic.STATE_REFUSED
