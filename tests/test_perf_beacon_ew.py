"""The edge-window shadow week's beacon (`kind: "ew"`, api/services/perf_beacon.py; app/src/data/deviceStore/ewShadow.js).

Counts of comparing the edge's seed window with the painted /api/bars answer, per (timeframe, outcome), merged per ET
day under the switch reports' own quotas. Anything but the exact shape is invalid, never stored.
"""
from __future__ import annotations

import pytest

from api.services import perf_beacon as pb
from api.routers import perf_beacon as perf_router     # imported BEFORE any test patches auth (the conftest guard)


@pytest.fixture
def store(tmp_path, monkeypatch):
    monkeypatch.setenv("PERF_BEACON_DB_PATH", str(tmp_path / "perf.db"))
    monkeypatch.delenv(pb.KILL_SWITCH, raising=False)
    monkeypatch.setattr(pb, "_last_prune", 0.0)
    monkeypatch.setattr(pb, "_keys", {}, raising=False)
    return tmp_path


def _ew(counts, **over):
    r = {"page": "/charts", "client": "browser", "kind": "ew", "ew": {"v": 1, "counts": counts}}
    r.update(over)
    return r


NOW = 1795800000.0


def test_a_shadow_report_is_stored_and_summed_per_day(store):
    assert pb.record(_ew({"D:ok": 5, "5:mismatch": 1}), ip="1.2.3.4", country_header=None, now=NOW, authed=True)["stored"] == 1
    assert pb.record(_ew({"D:ok": 3, "D:absent": 2}), ip="5.6.7.8", country_header=None, now=NOW + 1, authed=True)["stored"] == 1
    [day] = pb.ew_summary(1, now=NOW + 2)
    assert day["counts"] == {"5:mismatch": 1, "D:absent": 2, "D:ok": 8}
    assert day["compared"] == 9 and day["differences"] == 1 and day["clean_pct"] == round(800 / 9, 2)


@pytest.mark.parametrize("bad", [
    _ew({"D:fine": 1}), _ew({"7:ok": 1}), _ew({"D:ok": 0}), _ew({"D:ok": 1.5}), _ew({"D:ok": True}),
    _ew({"D:ok": pb.MAX_EW_COUNT + 1}), _ew({}), _ew({"D:ok": 1}, client="robot"), _ew({"D:ok": 1}, page="not a page"),
    {**_ew({"D:ok": 1}), "extra": 1}, {"page": "/charts", "client": "browser", "kind": "ew", "ew": {"v": 2, "counts": {"D:ok": 1}}},
    _ew({f"{tf}:{o}": 200 for tf in pb.EW_TFS for o in pb.EW_OUTCOMES}),          # 9,600 > MAX_SWITCH_TOTAL
])
def test_anything_but_the_exact_shape_is_INVALID_and_not_stored(store, bad):
    assert pb.record(bad, ip="1.2.3.4", country_header=None, now=NOW)["invalid"] == 1
    assert pb.ew_summary(1, now=NOW) == []


def test_the_shadow_reports_share_the_switch_quota(store):
    stored = sum(pb.record(_ew({"D:ok": 1}), ip="9.9.9.9", country_header=None, now=NOW + i)["stored"]
                 for i in range(pb.SWITCH_RATE_LIMIT + 5))
    assert stored == pb.SWITCH_RATE_LIMIT


def test_the_shadow_names_never_leak_into_the_switch_counters(store):
    pb.record(_ew({"D:mismatch": 4}), ip="1.2.3.4", country_header=None, now=NOW, authed=True)
    pb.record(_ew({"D:mismatch": 4}), ip="1.2.3.5", country_header=None, now=NOW)
    for day in pb.switch_summary(1, now=NOW)["by_day"]:
        assert not any(str(k).startswith("ew:") for k in day)


def test_the_JS_lists_match():
    """ewShadow.js holds the same timeframes and outcomes (one fact, two files, read from both)."""
    import pathlib
    import re
    src = (pathlib.Path(__file__).resolve().parents[1] / "app" / "src" / "data" / "deviceStore" / "ewShadow.js").read_text(encoding="utf-8")
    tfs = re.search(r"export const SEED_TFS = Object.freeze\(\[([^\]]*)\]\)", src).group(1)
    outs = re.search(r"export const OUTCOMES = Object.freeze\(\[([^\]]*)\]\)", src).group(1)
    assert tuple(re.findall(r"'([^']+)'", tfs)) == pb.EW_TFS
    assert tuple(re.findall(r"'([^']+)'", outs)) == pb.EW_OUTCOMES


# ── review of #3179, F3: only a MEMBER's report counts toward the gate ────────────────────────────────────────

def test_F3_an_UNAUTHENTICATED_report_is_kept_apart_and_never_moves_clean_pct(store):
    pb.record(_ew({"D:ok": 10}), ip="1.1.1.1", country_header=None, now=NOW, authed=True)
    pb.record(_ew({"D:ok": 500}), ip="2.2.2.2", country_header=None, now=NOW)          # a forged flood of "clean"
    pb.record(_ew({"D:mismatch": 1}), ip="1.1.1.1", country_header=None, now=NOW + 1, authed=True)
    [day] = pb.ew_summary(1, now=NOW + 2)
    assert day["counts"] == {"D:ok": 10, "D:mismatch": 1}
    assert day["unauthenticated"] == {"D:ok": 500}
    assert day["compared"] == 11 and day["differences"] == 1 and day["clean_pct"] == round(1000 / 11, 2)


def test_F3_only_anonymous_reports_means_NO_clean_pct(store):
    pb.record(_ew({"D:ok": 50}), ip="2.2.2.2", country_header=None, now=NOW)
    [day] = pb.ew_summary(1, now=NOW)
    assert day["counts"] == {} and day["compared"] == 0 and day["clean_pct"] is None


@pytest.fixture(autouse=True)
def _fresh_member_cache(monkeypatch):
    from api import rate_limit_policy as rlp
    monkeypatch.setattr(rlp, "_member_cache", {})


def _app():
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    app = FastAPI()
    app.include_router(perf_router.router)
    return TestClient(app), perf_router


def test_F3_the_router_marks_a_report_with_a_valid_member_session_as_authenticated(store, monkeypatch):
    import api.services.auth_service as auth
    monkeypatch.setattr(auth, "validate_session", lambda tok: {"id": "u1"} if tok == "good" else None)
    client, _ = _app()
    client.post("/api/perf/beacon", json=_ew({"D:ok": 3}), cookies={"uct_session": "good"})
    client.post("/api/perf/beacon", json=_ew({"D:ok": 7}), cookies={"uct_session": "forged"})
    client.post("/api/perf/beacon", json=_ew({"D:ok": 9}))
    [day] = pb.ew_summary(1)
    assert day["counts"] == {"D:ok": 3} and day["unauthenticated"] == {"D:ok": 16}


def test_F3_the_session_is_read_ONLY_for_the_ew_kind(store, monkeypatch):
    import api.services.auth_service as auth
    asked = []
    monkeypatch.setattr(auth, "validate_session", lambda tok: asked.append(tok) or None)
    client, _ = _app()
    client.post("/api/perf/beacon", json={"page": "/charts", "client": "browser", "ttfb": 1}, cookies={"uct_session": "s"})
    assert asked == []
    client.post("/api/perf/beacon", json=_ew({"D:ok": 1}), cookies={"uct_session": "s"})
    assert asked == ["s"]


def test_F3_a_malformed_ew_report_never_costs_a_session_read(store, monkeypatch):
    import api.services.auth_service as auth
    asked = []
    monkeypatch.setattr(auth, "validate_session", lambda tok: asked.append(tok) or None)
    client, _ = _app()
    client.post("/api/perf/beacon", json=_ew({"D:nonsense": 1}), cookies={"uct_session": "s"})
    client.post("/api/perf/beacon", json={**_ew({"D:ok": 1}), "extra": 1}, cookies={"uct_session": "s"})
    assert asked == []


def test_F3_one_token_is_read_at_most_once_a_minute(store, monkeypatch):
    import api.services.auth_service as auth
    asked = []
    monkeypatch.setattr(auth, "validate_session", lambda tok: asked.append(tok) or None)
    client, _ = _app()
    for _ in range(5):
        client.post("/api/perf/beacon", json=_ew({"D:ok": 1}), cookies={"uct_session": "garbage"})
    assert asked == ["garbage"]
