"""A shared screen's page is public, so it cannot read the list of filters (`/api/screener/meta` needs a plan). The screen
brings the registry's own words for its rules instead: `filters.wording`. Until 2026-12-28 the page had only the keys to go
by, and a visitor read "rsi14" and ",vcp,"."""
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.services.screener import filters, snapshot_db

SPEC = {"filters": [{"key": "base_structure", "op": "contains", "value": ",vcp,"},
                    {"key": "chg_pct_1d", "op": "gte_col", "other": "base_pivot_dist_pct"},
                    {"key": "price", "op": "lte", "max": 500},
                    {"key": "price", "op": "gte", "min": 10}],
        "sort": {"key": "rs_rank", "dir": "desc"}, "view": "overview"}
KEYS = ["base_structure", "chg_pct_1d", "base_pivot_dist_pct", "price", "rs_rank"]   # each once, in the order it is met


def test_a_screen_brings_the_words_for_its_own_rules_and_no_others():
    words = filters.wording(SPEC)
    assert [w["key"] for w in words] == KEYS
    for w in words:
        entry = filters.FILTERS[w["key"]]
        assert w == {"key": w["key"], **{k: entry[k] for k in ("label", "type", "unit", "presets")}}
    assert {p["value"]: p["label"] for p in words[0]["presets"] if "value" in p}[",vcp,"] == "Volatility Contraction"


def test_it_reads_no_table_and_nothing_of_whose_screen_it_is(monkeypatch):
    def never(*_a, **_k):
        raise AssertionError("the public page must not cause this read")
    for name in ("_distinct_options", "_distinct_list_options", "_my_lists_entry", "_my_scans_entry"):
        monkeypatch.setattr(filters, name, never)
    monkeypatch.setattr(snapshot_db, "connect", never)
    assert filters.wording(SPEC)


def test_a_filter_the_site_does_not_show_yet_is_left_out(monkeypatch):
    spec = {"filters": [{"key": "rs_setup", "op": "in", "values": ["x"]}, {"key": "price", "op": "gte", "min": 1}]}
    monkeypatch.setattr(filters, "rs_dark_keys", lambda: frozenset())
    assert [w["key"] for w in filters.wording(spec)] == ["rs_setup", "price"]
    monkeypatch.setattr(filters, "rs_dark_keys", lambda: frozenset({"rs_setup"}))
    assert [w["key"] for w in filters.wording(spec)] == ["price"]


@pytest.mark.parametrize("spec", [
    None, [], "x", {}, {"filters": None, "sort": None}, {"filters": "price", "sort": "price"}, {"filters": {"price": {}}}, {"filters": 7},
    {"filters": [None, 3, "price", {}, {"key": None}, {"key": ["price"]}, {"key": "no_such_filter"}], "sort": {"key": 7}},
])
def test_an_odd_spec_has_no_words_and_no_error(spec):
    assert filters.wording(spec) == []


def test_a_visitor_with_no_plan_gets_them_with_the_screen(monkeypatch):
    from api.routers import screener as router
    rec = {"id": 7, "name": "Bases", "spec": SPEC, "is_public": True, "share_token": "tok"}
    monkeypatch.setattr(router.scr_saved, "get_public", lambda t: dict(rec) if t == "tok" else None)
    app = FastAPI()
    app.include_router(router.router)
    with TestClient(app) as client:
        got = client.get("/api/screener/shared/tok")
        assert client.get("/api/screener/shared/other").status_code == 404
    assert got.status_code == 200
    assert {k: got.json()[k] for k in rec} == rec                       # the screen itself is untouched
    assert got.json()["words"] == filters.wording(SPEC)
