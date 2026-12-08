"""(owner 2026-12-07) "That took about 3 to 5 minutes. That's way too long." The builder queues a history early, while
the member is still choosing; the member then changed a choice and kept another rule, and the runner finished the
early one first. A kept column now always goes first, the runner gets one history per ask, and an early history nobody
kept stops the moment a kept column waits."""
import pytest

from api.services import breadth_custom as bc
from api.services import breadth_custom_daily as bcd


@pytest.fixture(autouse=True)
def _iso(tmp_path, monkeypatch):
    monkeypatch.setenv("BREADTH_CUSTOM_DB", str(tmp_path / "c.db"))
    bc.reset()
    yield
    bc.reset()


def _rule(measure):
    return bc.validate({"measure": measure, "when": {"cmp": [{"field": "rsi_14"}, "<", {"num": 30}]}})


EARLY, KEPT = _rule("count"), _rule("pct")


def test_a_kept_column_goes_before_an_early_history_queued_first():
    bcd.request_history(EARLY)                       # the builder, while choosing
    bc.save_metric("m1", "RSI<30", KEPT)
    bcd.request_history(KEPT)                        # the member's column
    assert [k for k, _ in bcd.queued()] == [bc.rule_key(KEPT), bc.rule_key(EARLY)]


def test_early_histories_go_newest_first(monkeypatch):
    t = [1000.0]
    monkeypatch.setattr("time.time", lambda: t[0])
    bcd.request_history(EARLY)
    t[0] += 5
    bcd.request_history(KEPT)                        # not kept yet: the newer choice is the one on screen
    assert [k for k, _ in bcd.queued()] == [bc.rule_key(KEPT), bc.rule_key(EARLY)]


def test_an_early_history_gives_way_to_a_waiting_kept_column_and_a_kept_one_never_does():
    ek, kk = bc.rule_key(EARLY), bc.rule_key(KEPT)
    bcd.request_history(EARLY)
    bcd.set_status(ek, EARLY, "running")
    bcd.put(ek, [("2026-12-04", 1.0)], "history")
    assert not bcd.yield_to_kept(ek)                 # nothing waiting: it carries on
    bc.save_metric("m1", "RSI<30", KEPT)
    bcd.request_history(KEPT)
    assert bcd.yield_to_kept(ek)
    assert bcd.status(ek) == {"state": None} and bcd.series(ek) == []
    assert [k for k, _ in bcd.queued()] == [kk]
    # a kept column running never gives way
    bcd.set_status(kk, KEPT, "running")
    bcd.request_history(EARLY)
    assert not bcd.yield_to_kept(kk)


def test_the_routes_hand_out_one_history_and_stop_a_superseded_one(monkeypatch):
    from fastapi.testclient import TestClient
    from api.main import app
    monkeypatch.setenv("PUSH_SECRET", "s3cret")
    h = {"Authorization": "Bearer s3cret"}
    ek = bc.rule_key(EARLY)
    bcd.request_history(EARLY)
    bcd.request_history(bc.validate(
        {"measure": "count", "when": {"cmp": [{"field": "rsi_14"}, ">", {"num": 70}]}}))
    c = TestClient(app)
    q = c.get("/api/breadth-monitor/custom/internal/queue", headers=h).json()
    assert len(q["rules"]) == 1
    assert c.post("/api/breadth-monitor/custom/internal/history", headers=h,
                  json={"key": ek, "state": "running"}).status_code == 200
    bc.save_metric("m1", "RSI<30", KEPT)
    bcd.request_history(KEPT)
    r = c.post("/api/breadth-monitor/custom/internal/history", headers=h,
               json={"key": ek, "state": "running", "rows": [["2026-12-04", 1.0]]})
    assert r.status_code == 409
    # the runner's error path then reports "failed" for it: an unknown key now, refused, and nothing comes back
    assert c.post("/api/breadth-monitor/custom/internal/history", headers=h,
                  json={"key": ek, "state": "failed"}).status_code == 404
    assert c.get("/api/breadth-monitor/custom/internal/queue", headers=h).json()["rules"][0]["key"] == \
        bc.rule_key(KEPT)
