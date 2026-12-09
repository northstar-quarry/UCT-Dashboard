"""(owner 2026-12-08) "when a custom column is built, that cell is clickable to view all the stocks that meet the
criteria that day": a session still in the minute store is counted by the website at once; an older one is asked of
the runner (it holds the price history) and the answer kept. Synthetic values only."""
import numpy as np
import pytest

from api.services import breadth_custom as bc
from api.services import breadth_custom_daily as bcd
from tests.test_breadth_custom import AT_HIGH, _frame, _levels
from tests.test_breadth_custom_daily import _market


@pytest.fixture(autouse=True)
def _iso(tmp_path, monkeypatch):
    monkeypatch.setenv("BREADTH_CUSTOM_DB", str(tmp_path / "c.db"))
    monkeypatch.setenv("SCREENER_DB_PATH", str(tmp_path / "none.db"))
    monkeypatch.setattr(bc, "_start_epoch", lambda d, m=5: 0)
    bc.reset()
    yield
    bc.reset()


def test_a_blocks_last_day_list_is_its_count():
    o, h, lo, c, v = _market()
    rule = bc.validate({"measure": "count", "when": {"cmp": [{"field": "price"}, ">", {"field": "sma_50"}]}})
    fr, lv = bcd.block(o, h, lo, c, v, c.shape[1] - 1, {"uct": ~np.isnan(c)})
    names = [f"S{i}" for i in range(c.shape[0])]
    got = bcd.day_items(rule, fr, lv, names)
    assert got["total"] == bcd.values(rule, fr, lv)[-1] > 0
    assert len(got["items"]) == got["total"]
    med = bc.validate({"measure": "median", "of": {"field": "rsi_14"}})
    assert not bcd.listable(med) and bcd.day_items(med, fr, lv, names)["items"] == []


def test_a_stored_session_is_counted_at_once():
    lv = _levels()
    bc.record_frame("2026-12-08", _frame([101.0, 100.0, 101.0, 90.0], [101.0] * 4), lv, now=1_000)
    rule = bc.validate(AT_HIGH)
    got = bc.drill_items(rule, "2026-12-08")
    assert got["total"] == bc.now(rule)["count"] == len(got["items"])
    assert "2026-12-08" in bc.stored_sessions()


def test_an_older_day_is_asked_once_answered_once_and_kept():
    rule = bc.validate(AT_HIGH)
    k = bc.rule_key(rule)
    assert bcd.drill_get(k, "2025-03-03") is None
    bcd.drill_request(rule, "2025-03-03")
    bcd.drill_request(rule, "2025-03-03")                          # a second click asks nothing new
    q = bcd.drill_queue()
    assert [(kk, d) for kk, d, _ in q] == [(k, "2025-03-03")]
    bcd.drill_mark([(k, "2025-03-03")], "sent")
    assert bcd.drill_queue() == []                                  # sent: not handed out twice
    assert bcd.drill_put(k, "2025-03-03", {"items": [{"t": "AAA"}], "total": 1})
    assert bcd.drill_get(k, "2025-03-03") == {"items": [{"t": "AAA"}], "total": 1}
    assert not bcd.drill_put(k, "2025-03-04", {"items": [], "total": 0})   # nothing asked for that day


def test_the_routes_round_trip_through_the_runner(monkeypatch):
    from fastapi.testclient import TestClient
    from api.main import app
    from api.routers import breadth_monitor as bm
    monkeypatch.setenv("PUSH_SECRET", "s3cret")
    h = {"Authorization": "Bearer s3cret"}
    user = {"id": "m1"}
    app.dependency_overrides[bm.require_paid] = lambda: user
    monkeypatch.setattr(bm, "DRILL_WAIT_S", 0.3)
    try:
        m = bc.save_metric("m1", "At high", bc.validate(AT_HIGH))
        c = TestClient(app)
        url = f"/api/breadth-monitor/custom/{m['id']}/drill/2025-03-03"
        assert c.get(url).status_code == 503                           # the runner has not answered yet
        q = c.get("/api/breadth-monitor/custom/internal/drill-queue", headers=h).json()
        assert [(r["key"], r["date"]) for r in q["requests"]] == [(bc.rule_key(m["rule"]), "2025-03-03")]
        assert c.post("/api/breadth-monitor/custom/internal/drill", headers=h, json={
            "key": q["requests"][0]["key"], "date": "2025-03-03",
            "items": [{"t": "AAA", "c": 10.0, "pct": 1.5, "v": 100}], "total": 1}).status_code == 200
        got = c.get(url).json()
        assert got["items"] == [{"t": "AAA", "c": 10.0, "pct": 1.5, "v": 100}] and got["total"] == 1
        assert c.get(f"/api/breadth-monitor/custom/{m['id']}/drill/bad").status_code == 404
        assert c.get("/api/breadth-monitor/custom/internal/drill-queue").status_code == 401
    finally:
        app.dependency_overrides.clear()


def test_only_a_rule_that_reads_categories_gets_them():
    """(owner 2026-12-08, "the faster the better") the ~70 KB of categories travel only when a rule reads them."""
    assert not bc.uses_categories(bc.validate(AT_HIGH))
    assert bc.uses_categories({"measure": "count", "when": {"is": ["sector", ["Technology"]]}})
    assert bc.uses_categories({"measure": "count", "by": "sector", "when": {"cmp": [{"field": "price"}, ">", {"num": 1}]}})


def test_a_click_also_asks_for_the_days_either_side_and_its_own_day_first():
    from api.routers import breadth_monitor as bm
    rule = bc.validate(AT_HIGH)
    k = bc.rule_key(rule)
    days = [f"2025-03-{d:02d}" for d in (3, 4, 5, 6, 7, 10, 11, 12)]
    bcd.put(k, [(d, 1.0) for d in days], "history")
    bm._drill_neighbours(rule, k, "2025-03-07")
    bcd.drill_request(rule, "2025-03-07")
    q = [d for _, d, _ in bcd.drill_queue(limit=20)]
    assert q[0] == "2025-03-07"                                     # the clicked day is served first
    assert set(q) == {"2025-03-04", "2025-03-05", "2025-03-06", "2025-03-07", "2025-03-10", "2025-03-11", "2025-03-12"}
