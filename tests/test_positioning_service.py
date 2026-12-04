"""Positioning tab — percentile / COT-index / extremes math and the two endpoints.

Synthetic data only: every reader is monkeypatched, and the router is mounted on a
bare FastAPI app with a signed-in identity (tests/authclients.authorize).
"""
import datetime as dt

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.services import positioning_service as svc
from tests.authclients import FREE_MEMBER, PAID_MEMBER, authorize


def _weekly(values, start="2020-01-07"):
    d0 = dt.date.fromisoformat(start)
    return [{"t": (d0 + dt.timedelta(weeks=i)).isoformat(), "v": float(v)} for i, v in enumerate(values)]


@pytest.fixture(autouse=True)
def _fresh_cache():
    svc.clear_cache()
    yield
    svc.clear_cache()


# ── math ─────────────────────────────────────────────────────────────────────

def test_percentile_rank_matches_the_cot_tab_definition():
    assert svc.percentile_rank([1, 2, 3, 4, 5], 5) == 100.0
    assert svc.percentile_rank([1, 2, 3, 4, 5], 1) == 0.0
    assert svc.percentile_rank([1, 2, 3, 4, 5], 3) == 50.0
    assert svc.percentile_rank([2, 2, 2], 2) == 50.0          # flat set ranks 50
    assert svc.percentile_rank([1, 2], 10) == 100.0            # outside the set
    assert svc.percentile_rank([1], 1) is None
    assert svc.percentile_rank([1, 2], None) is None


def test_cot_index_is_min_max_position():
    assert svc.cot_index([0, 10, 5]) == 50.0
    assert svc.cot_index([0, 10, 10]) == 100.0
    assert svc.cot_index([3, 3, 3]) == 50.0
    assert svc.cot_index([7]) is None


def test_trailing_window_is_three_years_back_from_the_last_point():
    pts = _weekly(range(300))                                   # ~5.75 years
    win = svc.trailing_window(pts, 3)
    assert win[-1] == pts[-1]
    last = dt.date.fromisoformat(pts[-1]["t"])
    first = dt.date.fromisoformat(win[0]["t"])
    assert (last - first).days <= 3 * 366
    assert len(win) in (156, 157)


def test_gauge_direction_flips_the_position_not_the_percentile():
    pts = _weekly(list(range(100)))                             # latest is the max
    up = svc.gauge_of(pts, +1)
    down = svc.gauge_of(pts, -1)
    assert up["percentile"] == down["percentile"] == 100.0
    assert up["position"] == 100.0 and up["lean"] == "extreme greed"
    assert down["position"] == 0.0 and down["lean"] == "extreme fear"
    assert up["date"] == pts[-1]["t"]
    assert svc.gauge_of([], +1) is None


def test_ratio_series_joins_on_exact_date():
    num = [{"t": "2026-01-02", "v": 20.0}, {"t": "2026-01-05", "v": 30.0}, {"t": "2026-01-06", "v": 9.0}]
    den = [{"t": "2026-01-02", "v": 25.0}, {"t": "2026-01-05", "v": 20.0}, {"t": "2026-01-06", "v": 0.0}]
    assert svc.ratio_series(num, den) == [{"t": "2026-01-02", "v": 0.8}, {"t": "2026-01-05", "v": 1.5}]


def _cot_rows(field_values, start="2024-01-02"):
    d0 = dt.date.fromisoformat(start)
    n = len(next(iter(field_values.values())))
    rows = []
    for i in range(n):
        r = {"date": (d0 + dt.timedelta(weeks=i)).isoformat()}
        for f in ("large_spec_net", "commercial_net", "small_spec_net"):
            r[f] = field_values.get(f, [0] * n)[i]
        rows.append(r)
    return rows


def test_cot_extremes_lists_any_group_at_an_extreme_sorted_by_extremeness():
    n = 20
    mid = [((i * 7) % 11) - 5 for i in range(n)]               # wobbles, ends mid-range
    mid[-1] = 0
    rows = {
        # large specs at a 3y high (index 100)
        "AA": _cot_rows({"large_spec_net": list(range(n)), "commercial_net": mid, "small_spec_net": mid}),
        # commercials at index ~5 (low extreme, less extreme than AA)
        "BB": _cot_rows({"commercial_net": [0] + [100] * (n - 2) + [5], "large_spec_net": mid,
                         "small_spec_net": mid}),
        # nothing extreme
        "CC": _cot_rows({"large_spec_net": mid, "commercial_net": mid, "small_spec_net": mid}),
        # extreme but stale (ends a year earlier)
        "DD": _cot_rows({"large_spec_net": list(range(n))}, start="2023-01-03"),
    }
    out = svc.cot_extremes(rows, {"AA": "Alpha"})
    assert [m["symbol"] for m in out] == ["AA", "BB"]
    assert out[0]["name"] == "Alpha" and out[0]["side"] == "long" and out[0]["top"] == "large_specs"
    assert out[1]["side"] == "short" and out[1]["top"] == "commercials"
    assert out[0]["extremeness"] >= out[1]["extremeness"]
    assert {g["key"] for g in out[0]["groups"]} == {"commercials", "large_specs", "small_specs"}


def test_cot_markets_lists_every_current_market_with_last_reports_index():
    n = 21
    rows = {
        # large specs climb to a new high this week: index 100 now; one week earlier the
        # same 20-week window (ending a week back) also ended at its high.
        "AA": _cot_rows({"large_spec_net": list(range(n)), "commercial_net": [0] * (n - 1) + [10]}),
        "CC": _cot_rows({"large_spec_net": [5] * n}),
        "DD": _cot_rows({"large_spec_net": list(range(n))}, start="2023-01-03"),   # stale
    }
    out = svc.cot_markets(rows, {"AA": "Alpha"}, weeks=20)
    assert [m["symbol"] for m in out] == ["AA", "CC"]
    aa = {g["key"]: g for g in out[0]["groups"]}
    assert aa["large_specs"]["index"] == 100.0 and aa["large_specs"]["prev"] == 100.0
    assert aa["commercials"]["index"] == 100.0 and aa["commercials"]["prev"] == 50.0
    assert out[0]["name"] == "Alpha" and out[1]["name"] == "CC"


# ── overview + endpoints ─────────────────────────────────────────────────────

def _fake_series(monkeypatch, empty=()):
    data = {k: ([] if k in empty else _weekly([(i * 3) % 17 for i in range(200)]))
            for k in svc.SERIES}
    monkeypatch.setattr(svc, "SERIES", {k: (lbl, (lambda k=k: data[k]), f)
                                        for k, (lbl, _r, f) in svc.SERIES.items()})
    rows = {"ES": _cot_rows({"large_spec_net": list(range(160))}, start="2023-06-06"),
            "NQ": _cot_rows({"large_spec_net": list(range(160, 0, -1))}, start="2023-06-06")}
    monkeypatch.setattr(svc, "_cot_rows_by_symbol", lambda weeks=156: rows)
    return data


def test_overview_reports_gauges_and_missing(monkeypatch):
    _fake_series(monkeypatch, empty=("naaim",))
    o = svc.overview()
    keys = [g["key"] for g in o["gauges"]]
    assert "naaim" not in keys and {"key": "naaim", "label": "NAAIM exposure"} in o["missing"]
    assert keys[:3] == ["aaii_spread", "es_large_specs", "nq_large_specs"]
    es = next(g for g in o["gauges"] if g["key"] == "es_large_specs")
    nq = next(g for g in o["gauges"] if g["key"] == "nq_large_specs")
    assert es["position"] == 100.0 and nq["position"] == 0.0
    assert {m["symbol"] for m in o["cot_extremes"]} == {"ES", "NQ"}
    assert [m["symbol"] for m in o["cot_markets"]] == ["ES", "NQ"]
    for g in o["gauges"]:
        assert 0 <= g["position"] <= 100 and g["date"]


@pytest.fixture
def client(monkeypatch):
    _fake_series(monkeypatch)
    from api.routers import positioning
    app = FastAPI()
    app.include_router(positioning.router)
    authorize(app, PAID_MEMBER)
    return app, TestClient(app)


def test_overview_endpoint(client):
    _app, c = client
    r = c.get("/api/positioning/overview")
    assert r.status_code == 200
    body = r.json()
    assert body["window_years"] == 3 and body["gauges"] and "cot_extremes" in body


def test_series_endpoint_ranges_and_validation(client):
    _app, c = client
    full = c.get("/api/positioning/series?keys=aaii_spread,vix_term&range=max").json()
    one = c.get("/api/positioning/series?keys=aaii_spread&range=1y").json()
    assert set(full["series"]) == {"aaii_spread", "vix_term"}
    assert len(one["series"]["aaii_spread"]["points"]) < len(full["series"]["aaii_spread"]["points"])
    assert one["series"]["aaii_spread"]["last"] == full["series"]["aaii_spread"]["last"]
    assert c.get("/api/positioning/series?keys=nope").status_code == 400
    assert c.get("/api/positioning/series?keys=").status_code == 400
    assert c.get("/api/positioning/series?keys=vix&range=2y").status_code == 400


def test_free_member_is_refused(client):
    app, c = client
    authorize(app, FREE_MEMBER)
    assert c.get("/api/positioning/overview").status_code == 402
