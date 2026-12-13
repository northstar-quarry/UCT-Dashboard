"""The admin scoreboard (plan item 7): the publisher, its allowlist, the committed file and the admin-only route."""
from __future__ import annotations

import json
import os
import sys

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.middleware.auth_middleware import get_current_user
from api.routers import admin_scoreboard as router_mod
from api.services import scoreboard_schema as schema

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "tools"))
import scoreboard_publish as pub  # noqa: E402


# ─── the allowlist ───────────────────────────────────────────────────────────────────────────────────────────────

def _doc(**over):
    d = {"schema": schema.SCHEMA, "published_at": "2026-12-12T22:00:00Z", "eval": [], "live_check": [], "census": [],
         "alerts": {}}
    d.update(over)
    return d


def test_the_committed_board_is_on_the_allowlist_and_carries_no_free_text():
    with open(router_mod.SCOREBOARD_PATH, encoding="utf-8") as f:
        doc = json.load(f)
    schema.sanitize(doc)

    def strings(x):
        if isinstance(x, dict):
            for k, v in x.items():
                yield k
                yield from strings(v)
        elif isinstance(x, list):
            for v in x:
                yield from strings(v)
        elif isinstance(x, str):
            yield x
    assert all(len(s) <= 40 and " " not in s for s in strings(doc)), "a free-text string is on the board"


@pytest.mark.parametrize("bad", [
    _doc(eval=[{"arm": "N100-x", "ask": "Alert when the gap is over 4%"}]),          # an idea's text
    _doc(eval=[{"arm": "an arm name with words in it"}]),                              # free text in an allowed field
    _doc(census=[{"name": "c", "keys": ["ecosystem:x"]}]),                             # script keys
    _doc(alerts={"by": {"builtin/5": {"options": 1, "evidence": "x"}}}),
    _doc(live_check=[{"commit": "not-a-sha"}]),
    _doc(schema="other/1"),
])
def test_anything_off_the_allowlist_is_refused(bad):
    with pytest.raises(schema.Refused):
        schema.sanitize(bad)


def test_CONTROL_a_well_formed_board_passes():
    schema.sanitize(_doc(eval=[{"arm": "N100-BASE", "commit": "f54c44b847f4", "headline": 66.0, "ideas": 100}],
                         alerts={"options": 2, "by": {"script+settings/D": {"options": 2, "missed": 0}}}))


# ─── the publisher ───────────────────────────────────────────────────────────────────────────────────────────────

class FakeEval:
    """The eval's three functions, as `canary.py` exposes them."""
    def __init__(self, graded):
        self.graded = graded

    def unit_values(self, arm):
        return self.graded.get(arm) or {}

    def point(self, units, m):
        return {"success": 63.0, "pass": 58.0, "dims_mean": 60.04}[m]

    def turn_stats(self, arm):
        return {"adj_p50_s": 11.24, "adj_p90_s": 28.2, "p50_s": 12.36, "p90_s": 30.73, "turns": 150}


def _arm(root, name, sha, t1):
    d = root / "arms" / name
    d.mkdir(parents=True)
    (d / "arm.json").write_text(json.dumps({"arm": name, "sha": sha, "t0": t1, "t1": t1,
                                            "only": ["alerts-D003"], "env": {}}), encoding="utf-8")


def test_eval_rows_keep_the_newest_graded_arm_per_commit_and_no_idea_ids(tmp_path):
    _arm(tmp_path, "N100-old", "aaaaaaaaaaaa", "2026-12-12T10:00:00")
    _arm(tmp_path, "N100-new", "aaaaaaaaaaaa", "2026-12-12T12:00:00")
    _arm(tmp_path, "N100-other", "bbbbbbbbbbbb", "2026-12-12T11:00:00")
    _arm(tmp_path, "N100-ungraded", "cccccccccccc", "2026-12-12T13:00:00")
    _arm(tmp_path, "R300-not-n100", "dddddddddddd", "2026-12-12T14:00:00")
    units = {"alerts-D003": {1: [{"grade": "PASS"}]}}
    fake = FakeEval({"N100-old": units, "N100-new": units, "N100-other": units, "R300-not-n100": units})
    doc = pub.build(canary_dir=str(tmp_path), scorer=fake, now="2026-12-12T22:00:00Z")
    assert [r["arm"] for r in doc["eval"]] == ["N100-new", "N100-other"]
    r = doc["eval"][0]
    assert (r["headline"], r["strict"], r["mean"], r["p50_s"], r["p90_s"], r["ideas"]) == (63.0, 58.0, 60.0, 11.2, 28.2, 1)
    assert "alerts-D003" not in json.dumps(doc)


def test_live_rows_count_passes_and_times(tmp_path):
    (tmp_path / "20261212-1.json").write_text(json.dumps({
        "at": "2026-12-12T16:45:14", "commit": "998311762ce5db02", "complete": True, "usd": 1.797,
        "rows": [{"id": "LC01", "pass": True, "seconds": "23.0", "response": "a reply"},
                 {"id": "LC02", "pass": "False", "seconds": 40},
                 {"id": "LC03", "pass": "True", "seconds": 10}]}), encoding="utf-8")
    doc = pub.build(live_dir=str(tmp_path), now="2026-12-12T22:00:00Z")
    assert doc["live_check"] == [{"commit": "998311762ce5", "at": "2026-12-12T16:45:14", "complete": True,
                                  "passed": 2, "asks": 3, "p50_s": 23.0, "max_s": 40.0, "usd": 1.8}]
    assert "a reply" not in json.dumps(doc) and "LC01" not in json.dumps(doc)


def _census(root, rows):
    d = root / "shard-1" / "prod"
    d.mkdir(parents=True)
    (d / "census.jsonl").write_text("\n".join(json.dumps(r) for r in rows) + "\n", encoding="utf-8")


def test_census_coverage_is_served_over_honestly_servable_with_examples_out(tmp_path):
    _census(tmp_path, [
        {"key": "ecosystem:a", "clean": True},
        {"key": "ecosystem:b", "clean": False, "stuck": "pine:state"},
        {"key": "ecosystem:c", "clean": False, "steps": [{"refusals": [{"guard": "request:data-unservable"}]}]},
        {"key": "example:d", "clean": True},
    ])
    doc = pub.build(census=(("census13", str(tmp_path), "998311762c"),), now="2026-12-12T22:00:00Z")
    assert doc["census"] == [{"name": "census13", "commit": "998311762c", "scripts": 3, "servable": 2, "served": 1,
                              "coverage": 50.0}]
    assert "ecosystem:" not in json.dumps(doc)


def test_alert_parity_is_the_harness_summary_with_totals(tmp_path):
    p = tmp_path / "parity.json"
    p.write_text(json.dumps({"summary": {
        "builtin/5": {"options": 293, "options_equal": 293, "chart_fires": 41320, "missed": 0, "extra": 0},
        "formula/D": {"options": 23, "options_equal": 22, "chart_fires": 2387, "missed": 1, "extra": 2}},
        "markers_not_offered_as_signals": ["script/D: x is not offered"]}), encoding="utf-8")
    doc = pub.build(alerts_path=str(p), alerts_commit="20d962b5b1", now="2026-12-12T22:00:00Z")
    a = doc["alerts"]
    assert (a["options"], a["options_equal"], a["missed"], a["extra"], a["unoffered"]) == (316, 315, 1, 2, 1)
    assert a["by"]["formula/D"]["options_equal"] == 22 and a["commit"] == "20d962b5b1"
    assert "not offered" not in json.dumps(doc)


# ─── the route ───────────────────────────────────────────────────────────────────────────────────────────────────

@pytest.fixture
def app():
    a = FastAPI()
    a.include_router(router_mod.router)
    return a


def _as(app, role):
    app.dependency_overrides[get_current_user] = lambda: {"id": "u1", "role": role}
    return TestClient(app)


def test_only_an_admin_reads_the_board(app):
    assert _as(app, "user").get("/api/admin/scoreboard").status_code == 403
    r = _as(app, "admin").get("/api/admin/scoreboard")
    assert r.status_code == 200 and r.json()["published"] is True and r.json()["schema"] == schema.SCHEMA


def test_a_missing_file_reads_as_unpublished_and_a_tampered_one_is_refused(app, tmp_path, monkeypatch):
    monkeypatch.setattr(router_mod, "SCOREBOARD_PATH", str(tmp_path / "none.json"))
    assert _as(app, "admin").get("/api/admin/scoreboard").json() == {"published": False}
    bad = tmp_path / "bad.json"
    bad.write_text(json.dumps(_doc(eval=[{"arm": "N100-x", "ask": "an idea"}])), encoding="utf-8")
    monkeypatch.setattr(router_mod, "SCOREBOARD_PATH", str(bad))
    r = _as(app, "admin").get("/api/admin/scoreboard")
    assert r.status_code == 500 and "an idea" not in r.text
