"""Rails for the learning loop's phase 1 capture: trouble events (api/services/indicator_demand.py, the
"TROUBLE EVENTS" section; the hooks in api/routers/user_definitions.py and api/routers/indicator_telemetry.py; the
admin read in api/routers/indicator_demand.py).

Mutants these rails were seen to turn red on (2026-12-07): the slow-turn threshold dropped, the scrub skipped, the
undo window widened, the admin guard removed from the read door.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest

from api.services import indicator_demand as demand

MEMBER = {"id": 424242, "role": "user", "email": "trader.joe@example.com", "display_name": "Joe Trader"}
CONV = "conv_abcdef123456"

BUILT = {"ok": True, "turn": "patch", "disposition": "change", "envelope": {"ops": [{"op": "create"}]},
         "usage": {"calls": 1, "output_tokens": 812}}
ANSWER = {"ok": True, "turn": "noop", "disposition": "answer", "envelope": {"ops": []}, "usage": {"calls": 1}}


@pytest.fixture(autouse=True)
def _fresh(tmp_path, monkeypatch):
    monkeypatch.setenv("INDICATOR_DEMAND_DB_PATH", str(tmp_path / "demand.db"))
    monkeypatch.setenv("PUSH_SECRET", "test-secret")
    monkeypatch.setenv("RAILWAY_GIT_COMMIT_SHA", "abc123def4567890")
    monkeypatch.delenv("INDICATOR_TROUBLE_CAPTURE_ON", raising=False)
    monkeypatch.setattr(demand, "_prompt_sha", lambda: "feedfacecafe0001")
    demand._reset_for_tests()
    demand._CONVERSATION_STATE.clear()
    yield
    demand._reset_for_tests()
    demand._CONVERSATION_STATE.clear()


def _kinds():
    return sorted(r["kind"] for r in demand.trouble_rows(3650))


# ── each kind ───────────────────────────────────────────────────────────────

@pytest.mark.parametrize("result,kind", [
    ({"ok": False, "gate": "concept:ungrounded", "refused_attempts": [{"attempt": 1, "gate": "envelope:reference"}],
      "usage": {"calls": 0}}, "refusal"),
    ({"ok": True, "disposition": "unsupported", "turn": "noop", "usage": {"calls": 1}}, "refusal"),
    ({"ok": False, "gate": "model:transport", "usage": {"calls": 1}}, "transport"),
    ({"ok": False, "gate": "internal:timeout", "usage": {"calls": 1}}, "transport"),
    ({"ok": True, "turn": "patch", "disposition": "change", "envelope": {"ops": []}, "usage": {"calls": 1}},
     "empty_build"),
    ({"ok": True, "turn": "script", "disposition": "answer", "script": {"pine": ""}, "usage": {"calls": 1}},
     "empty_build"),
])
def test_a_turn_writes_its_kind(result, kind):
    assert demand.record_trouble_turn(MEMBER, "draw the thing", result, latency_ms=1200, conversation_id=CONV) == [kind]
    (row,) = demand.trouble_rows(3650)
    assert row["kind"] == kind and row["request"] == "draw the thing" and row["build"] == "abc123def456"
    assert row["prompt_sha"] == "feedfacecafe0001" and row["latency_ms"] == 1200


def test_a_good_turn_writes_nothing():
    assert demand.record_trouble_turn(MEMBER, "plot the 20 day sma", BUILT, latency_ms=4000, conversation_id=CONV) == []
    assert _kinds() == []


def test_an_operational_gate_is_not_a_refusal():
    assert demand.record_trouble_turn(MEMBER, "x", {"ok": False, "gate": "rate:busy"}, latency_ms=10) == []


def test_slow_turn_over_45s_only():
    assert demand.record_trouble_turn(MEMBER, "a", BUILT, latency_ms=45_000) == []
    assert demand.record_trouble_turn(MEMBER, "b", BUILT, latency_ms=45_001) == ["slow_turn"]


def test_gates_reasons_tokens_and_lane_are_stored():
    r = {"ok": False, "gate": "envelope:reference", "usage": {"calls": 2, "output_tokens": 900},
         "refused_attempts": [{"attempt": 1, "gate": "envelope:reference"}, {"attempt": 2, "gate": "lint:never-true"},
                              {"attempt": 3, "gate": "NOT A GATE <script>"}]}
    demand.record_trouble_turn(MEMBER, "rsi of obv", r, latency_ms=30_000, conversation_id=CONV)
    (row,) = demand.trouble_rows(3650)
    assert (row["gate"], row["reason_codes"], row["output_tokens"], row["calls"], row["lane"]) == (
        "envelope:reference", "envelope:reference,lint:never-true", 900, 2, "formula")


@pytest.mark.parametrize("result,lane", [
    ({"ok": False, "gate": "script:walled", "usage": {"calls": 1}}, "pine"),
    ({"ok": True, "turn": "js", "disposition": "answer", "script": {"source": ""}, "usage": {"calls": 1}}, "js"),
    ({"ok": False, "gate": "unsupported:other-symbol", "preflight": True, "usage": {"calls": 0}}, "door"),
])
def test_lanes(result, lane):
    assert demand.trouble_lane(result) == lane


@pytest.mark.parametrize("message,neg", [
    ("that's wrong", True), ("no, I wanted the 50 day", True), ("not what I asked for", True),
    ("this is wrong, use closes", True), ("wrong indicator", True),
    ("now add a 50 day sma", False), ("notify me on a cross", False), ("nodes of volume", False),
])
def test_negative_followups(message, neg):
    assert demand.is_negative(message) is neg


def test_browser_refusal_on_the_next_turn():
    out = demand.record_trouble_turn(MEMBER, "try again", BUILT, conversation_id=CONV,
                                     browser_refusal={"errors": ["x"]})
    assert "browser_refused" in out


def test_reedit_within_two_turns_of_a_build_only():
    demand.record_trouble_turn(MEMBER, "plot the 20 sma", BUILT, conversation_id=CONV)        # turn 1 builds
    assert demand.record_trouble_turn(MEMBER, "actually make it 50", BUILT, conversation_id=CONV) == [
        "reedit_after_build"]                                                                   # turn 2: 1 since
    demand.record_trouble_turn(MEMBER, "what is it", ANSWER, conversation_id=CONV)              # turn 3
    demand.record_trouble_turn(MEMBER, "and now", ANSWER, conversation_id=CONV)                 # turn 4
    demand.record_trouble_turn(MEMBER, "explain", ANSWER, conversation_id=CONV)                 # turn 5
    assert demand.record_trouble_turn(MEMBER, "actually make it red", BUILT, conversation_id=CONV) == []


def test_undo_signal_within_window_joins_the_last_ask():
    demand.record_trouble_turn(MEMBER, "plot the 20 sma for $NVDA", BUILT, conversation_id=CONV)
    assert demand.record_trouble_signal(MEMBER, CONV, "undone") == "undo_after_build"
    (row,) = demand.trouble_rows(3650)
    assert row["request"] == "plot the 20 sma for $NVDA" and row["turns_since_build"] == 0


def test_undo_signal_long_after_a_build_is_not_trouble():
    demand.record_trouble_turn(MEMBER, "plot the 20 sma", BUILT, conversation_id=CONV)
    for _ in range(3):
        demand.record_trouble_turn(MEMBER, "explain it", ANSWER, conversation_id=CONV)
    assert demand.record_trouble_signal(MEMBER, CONV, "undone") is None


def test_undo_with_no_build_is_not_trouble():
    assert demand.record_trouble_signal(MEMBER, CONV, "undone") is None


def test_reading_flip_signal():
    demand.record_trouble_turn(MEMBER, "show RS line", ANSWER, conversation_id=CONV)
    assert demand.record_trouble_signal(MEMBER, CONV, "reading_flip") == "reading_flip"
    assert demand.record_trouble_signal(MEMBER, CONV, "made_up") is None


# ── privacy, retention, kill switch, never raises ───────────────────────────

def test_rows_hold_no_pii():
    msg = "email trader.joe@example.com or call 312-555-0199 about https://x.example/p, user 424242"
    demand.record_trouble_turn(MEMBER, msg, {"ok": False, "gate": "concept:ungrounded"}, conversation_id=CONV)
    (row,) = demand.trouble_rows(3650)
    flat = " ".join(str(v) for v in row.values())
    assert "trader.joe" not in flat and "555-0199" not in flat and "x.example" not in flat
    assert "Joe Trader" not in flat and CONV not in flat
    assert row["member_key"] != str(MEMBER["id"]) and row["conversation_key"] != CONV
    assert set(row) == {"id", "at", "day", "member_key", "conversation_key", "kind", "gate", "reason_codes", "lane",
                        "request", "latency_ms", "calls", "output_tokens", "turns_since_build", "build", "prompt_sha",
                        # ⭐ P3: the chart the ask was made on and the (scrubbed) summary of what was built
                        "chart_sym", "chart_tf", "built"}


def test_the_salted_hash_dedupes_per_member():
    other = {**MEMBER, "id": 7}
    for u in (MEMBER, MEMBER, other):
        demand.record_trouble_turn(u, "x", {"ok": False, "gate": "concept:ungrounded"})
    assert len({r["member_key"] for r in demand.trouble_rows(3650)}) == 2


def test_retention_is_90_days(monkeypatch):
    now = datetime(2026, 12, 7, 12, tzinfo=timezone.utc)
    for age in (0, 89, 91):
        monkeypatch.setattr(demand, "_now", lambda a=age: now - timedelta(days=a))
        demand.record_trouble_turn(MEMBER, f"age {age}", {"ok": False, "gate": "concept:ungrounded"})
    assert demand.trouble_retention_days() == 90
    demand.prune(now=now)
    assert sorted(r["request"] for r in demand.trouble_rows(3650, now=now)) == ["age 0", "age 89"]


def test_kill_switch_stops_writes(monkeypatch):
    monkeypatch.setenv("INDICATOR_TROUBLE_CAPTURE_ON", "0")
    assert demand.record_trouble_turn(MEMBER, "x", {"ok": False, "gate": "concept:ungrounded"}) == []
    assert demand.record_trouble_signal(MEMBER, CONV, "reading_flip") is None


def test_the_writer_never_raises(monkeypatch):
    monkeypatch.setattr(demand, "connect", lambda: (_ for _ in ()).throw(RuntimeError("disk gone")))
    assert demand.record_trouble_turn(MEMBER, "x", {"ok": False, "gate": "concept:ungrounded"}) == []
    assert demand.record_trouble_turn(MEMBER, None, None) == []


# ── the cluster stub ────────────────────────────────────────────────────────

def test_cluster_groups_by_kind_gate_lane_ranked_by_members():
    a, b, c = MEMBER, {**MEMBER, "id": 2}, {**MEMBER, "id": 3}
    for u in (a, b, c):
        demand.record_trouble_turn(u, f"ask {u['id']}", {"ok": False, "gate": "concept:ungrounded",
                                                          "usage": {"calls": 1}})
    for _ in range(4):
        demand.record_trouble_turn(a, "slow one", BUILT, latency_ms=60_000)
    cl = demand.cluster_trouble(demand.trouble_rows(3650))
    assert [(g["rank"], g["kind"], g["gate"], g["members"], g["rows"]) for g in cl] == [
        (1, "refusal", "concept:ungrounded", 3, 3), (2, "slow_turn", "-", 1, 4)]
    assert len(cl[0]["examples"]) == 3 and cl[1]["p50_ms"] == 60_000


# ── the doors ───────────────────────────────────────────────────────────────

def _client(user):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from api.middleware.auth_middleware import get_current_user
    from api.routers import indicator_demand as r
    app = FastAPI()
    app.include_router(r.router)
    app.dependency_overrides[get_current_user] = lambda: user
    return TestClient(app)


def test_trouble_read_is_admin_only():
    demand.record_trouble_turn(MEMBER, "x", {"ok": False, "gate": "concept:ungrounded"})
    assert _client(MEMBER).get("/api/admin/indicator-demand/trouble").status_code == 403
    r = _client({**MEMBER, "role": "admin"}).get("/api/admin/indicator-demand/trouble")
    assert r.status_code == 200 and r.json()["count"] == 1 and r.json()["retention_days"] == 90
    r = _client({**MEMBER, "role": "admin"}).get("/api/admin/indicator-demand/trouble?clustered=1")
    assert r.json()["clusters"][0]["kind"] == "refusal"
    assert _client({**MEMBER, "role": "admin"}).get("/api/admin/indicator-demand/trouble?kind=nope").status_code == 400


def test_the_converse_door_writes_trouble(monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from api.routers import user_definitions as ud
    from api.services import definition_conversation
    monkeypatch.setattr(definition_conversation, "converse",
                        lambda *a, **k: {"ok": False, "gate": "model:transport", "usage": {"calls": 1}})
    monkeypatch.setattr(ud, "_charge_propose", lambda *a, **k: None)
    app = FastAPI()
    app.include_router(ud.router)
    app.dependency_overrides[ud.require_paid] = lambda: {**MEMBER, "role": "admin"}
    app.dependency_overrides[ud.require_admin_dark_rollout] = lambda: {**MEMBER, "role": "admin"}
    body = {"message": "that's wrong, plot it again", "view": {}, "conversationId": CONV,
            "chart": {"sym": "NVDA", "tf": "D"}}
    assert TestClient(app).post("/api/user-definitions/converse", json=body).status_code == 200
    assert _kinds() == ["negative_followup", "transport"]


def test_the_telemetry_door_forwards_undo_and_flip(monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from api.middleware.auth_middleware import get_current_user
    from api.routers import indicator_telemetry as it
    monkeypatch.setattr(it.telemetry, "log_event", lambda *a, **k: True)
    seen = []
    monkeypatch.setattr(demand, "record_trouble_signal", lambda u, c, s: seen.append((c, s)))
    app = FastAPI()
    app.include_router(it.router)
    app.dependency_overrides[get_current_user] = lambda: MEMBER
    c = TestClient(app)
    c.post("/api/indicator-telemetry/event", json={"event": "studio_action", "import_id": f"{CONV}:undone",
                                                   "props": {"conversation_id": CONV, "action": "undone"}})
    c.post("/api/indicator-telemetry/event", json={"event": "studio_action", "import_id": f"{CONV}:saved",
                                                   "props": {"conversation_id": CONV, "action": "saved"}})
    assert seen == [(CONV, "undone")]
