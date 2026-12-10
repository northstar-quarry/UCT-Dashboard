"""Rails for the learning loop's phase 3: LEARNING ITEMS and the one-tap "Not what I meant"
(api/services/indicator_demand.py "LEARNING ITEMS" section; api/routers/indicator_demand.py learning-set and
not-what-i-meant doors; the /converse hook in api/routers/user_definitions.py).

  * one item per distinct failed ask (deduplicated by normalised words), counts / distinct members / first & last seen
  * no PII in an item or the export: no e-mail, phone, URL, @handle, member id or member key
  * one /converse turn that writes a demand row AND a trouble row is ONE sighting (record time and nightly)
  * the nightly rebuild is idempotent and fills items the record-time path missed
  * a fixed item seen failing again goes back to new; wontfix stays
  * the export is admin-only and in the shape tools/door_nightly.py drives (message, chart, expected)
  * "Not what I meant": a ``not_what_i_meant`` trouble row + its item, capped per member per day
"""
from __future__ import annotations

import contextlib
import sqlite3
from datetime import datetime, timedelta, timezone

import pytest

from api.services import indicator_demand as demand

MEMBER = {"id": 424242, "role": "user", "email": "trader.joe@example.com", "display_name": "Joe Trader"}
OTHER = {"id": 777, "role": "user"}
ADMIN = {**MEMBER, "role": "admin"}
CONV = "conv_abcdef123456"
REFUSED = {"ok": False, "gate": "concept:ungrounded", "reason": "x", "usage": {"calls": 1}}
BUILT = {"ok": True, "turn": "patch", "disposition": "change", "envelope": {"ops": [{"op": "create"}]},
         "usage": {"calls": 1}}
T0 = datetime(2026, 12, 1, 15, 0, tzinfo=timezone.utc)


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


class Clock:
    def __init__(self, monkeypatch, t=T0):
        self.t = t
        monkeypatch.setattr(demand, "_now", lambda: self.t)

    def tick(self, **kw):
        self.t = self.t + timedelta(**kw)


def _items(status="all"):
    return demand.learning_items(status, 500)


def _client(user):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from api.middleware.auth_middleware import get_current_user
    from api.routers import indicator_demand as r
    app = FastAPI()
    app.include_router(r.router)
    app.dependency_overrides[get_current_user] = lambda: user
    return TestClient(app)


# ── one item per distinct failed ask ────────────────────────────────────────

def test_a_failed_ask_becomes_one_item_and_rewordings_dedupe(monkeypatch):
    clock = Clock(monkeypatch)
    demand.record_turn(MEMBER, "Plot the 20 day volume spike", REFUSED, {"sym": "NVDA", "tf": "D"})
    clock.tick(days=2)
    demand.record_turn(OTHER, "plot the 50 day volume spikes", REFUSED, {"sym": "MSFT", "tf": "5m"})
    demand.record_turn(MEMBER, "plot the 30 day volume spike", REFUSED)
    (it,) = _items()
    assert it["count"] == 3 and it["distinct_members"] == 2
    assert (it["first_seen"], it["last_seen"]) == ("2026-12-01", "2026-12-03")
    assert it["ask"] == "plot the 30 day volume spike"            # the newest wording
    assert (it["chart_sym"], it["chart_tf"]) == ("MSFT", "5m")    # the newest chart known (the last turn had none)
    assert (it["status"], it["kind"], it["gate"]) == ("new", "refusal", "concept:ungrounded")


def test_an_operational_gate_or_a_good_turn_is_never_an_item():
    demand.record_turn(MEMBER, "rsi cross", {"ok": False, "gate": "cost:member-daily", "usage": {"calls": 0}})
    demand.record_turn(MEMBER, "rsi cross", BUILT)
    assert _items() == []
    assert demand.refresh_learning_items()["items"] == 0


def test_an_item_holds_no_pii_and_no_member_key():
    msg = ("email trader.joe@example.com or call (312) 555-0199 or @joe_trades about "
           "https://x.example/p?id=9 - rsi divergence")
    demand.record_turn(MEMBER, msg, REFUSED)
    demand.record_not_what_i_meant(MEMBER, msg, "Built: call 312.555.0199 for @joe_trades")
    demand.refresh_learning_items()
    keys = {demand.member_key(MEMBER["id"])}
    for it in _items():
        flat = " ".join(str(v) for v in it.values())
        for bad in ("trader.joe", "555-0199", "555.0199", "x.example", "@joe_trades", "id=9", "Joe Trader", *keys):
            assert bad not in flat, bad
        assert "member_key" not in it
    export = demand.learning_set("all", 50)
    flat = str(export)
    assert "member_key" not in flat and not any(k in flat for k in keys) and "trader.joe" not in flat


def test_scrub_strips_handles_and_bracketed_phones_but_keeps_rule_numbers():
    s = demand.scrub("ping @bob_1 at (555) 123-4567, rsi 14 above 70 on the 20 ema, user@mail.com")
    assert "@bob_1" not in s and "123-4567" not in s and "mail.com" not in s
    assert "rsi 14 above 70 on the 20 ema" in s


# ── one turn, one sighting ──────────────────────────────────────────────────

def test_the_converse_door_counts_a_refused_turn_once(monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from api.routers import user_definitions as ud
    from api.services import definition_conversation
    monkeypatch.setattr(definition_conversation, "converse", lambda *a, **k: dict(REFUSED))
    monkeypatch.setattr(ud, "_charge_propose", lambda *a, **k: None)
    app = FastAPI()
    app.include_router(ud.router)
    app.dependency_overrides[ud.require_paid] = lambda: ADMIN
    app.dependency_overrides[ud.require_admin_dark_rollout] = lambda: ADMIN
    body = {"message": "squeeze dots when bands are inside the channel", "view": {}, "chart": {"sym": "NVDA", "tf": "D"},
            "conversationId": CONV}
    assert TestClient(app).post("/api/user-definitions/converse", json=body).status_code == 200
    (it,) = _items()
    assert it["count"] == 1 and it["distinct_members"] == 1
    assert (it["chart_sym"], it["chart_tf"]) == ("NVDA", "D")
    demand.refresh_learning_items()                 # the nightly rebuild agrees: still one sighting
    (it,) = _items()
    assert it["count"] == 1


def test_a_followup_ask_is_flagged_and_a_complaint_names_the_ask_before_it():
    demand.record_trouble_turn(MEMBER, "draw a box around each inside bar", BUILT, conversation_id=CONV)
    demand.record_trouble_turn(MEMBER, "no, that's wrong", BUILT, conversation_id=CONV)
    (it,) = _items()
    assert it["ask"] == "draw a box around each inside bar"
    assert it["kind"] == "negative_followup" and it["followup"] == 1
    demand.record_trouble_turn(MEMBER, "now color the bars that close above", REFUSED, conversation_id=CONV)
    first_turn = [i for i in _items() if i["ask"].startswith("now color")]
    assert first_turn and first_turn[0]["followup"] == 1     # a third turn of its conversation


# ── the nightly rebuild ─────────────────────────────────────────────────────

def _insert_demand(day, member, request, gate="concept:ungrounded", kind="refusal", at=None):
    with contextlib.closing(demand.connect()) as c:
        c.execute("INSERT INTO demand_rows (at, day, member_key, request, outcome_kind, gate, lane) VALUES (?,?,?,?,?,?,?)",
                  (at or f"{day}T12:00:00+00:00", day, member, request, kind, gate, "formula"))
        c.commit()


def _insert_trouble(day, member, request, kind, gate=None, at=None, since=None):
    with contextlib.closing(demand.connect()) as c:
        c.execute("INSERT INTO trouble_events (at, day, member_key, kind, gate, lane, request, turns_since_build)"
                  " VALUES (?,?,?,?,?,?,?,?)",
                  (at or f"{day}T12:00:00+00:00", day, member, kind, gate, "formula", request, since))
        c.commit()


def test_the_nightly_rebuild_fills_missed_items_once_and_is_idempotent(monkeypatch):
    Clock(monkeypatch)
    _insert_demand("2026-11-28", "m1", "weekly vwap bands")
    # the same turn's trouble row, written across a second boundary: still ONE sighting
    _insert_trouble("2026-11-28", "m1", "weekly vwap bands", "refusal", gate="concept:ungrounded",
                    at="2026-11-28T12:00:01+00:00")
    _insert_demand("2026-11-30", "m2", "Weekly VWAP band")
    _insert_trouble("2026-11-30", "m3", "show dark pool prints", "slow_turn")                         # not an ask's failure
    _insert_trouble("2026-11-30", "m3", "transport", "transport", gate="model:transport")
    t1 = demand.refresh_learning_items()
    t2 = demand.refresh_learning_items()
    (it,) = _items()
    assert (it["count"], it["distinct_members"]) == (2, 2)
    assert (it["first_seen"], it["last_seen"]) == ("2026-11-28", "2026-11-30")
    assert t1["created"] == 1 and t2["created"] == 0
    assert _items()[0]["count"] == 2


def test_a_fixed_item_failing_again_reopens_and_wontfix_stays(monkeypatch):
    clock = Clock(monkeypatch)
    demand.record_turn(MEMBER, "heikin ashi wicks", REFUSED)
    demand.record_turn(MEMBER, "tick index divergence", REFUSED)
    a, b = sorted(_items(), key=lambda i: i["ask"])
    assert demand.set_learning_status(a["id"], "fixed") and demand.set_learning_status(b["id"], "wontfix")
    assert demand.refresh_learning_items()["reopened"] == 0          # the old rows never reopen it
    assert {i["status"] for i in _items()} == {"fixed", "wontfix"}
    clock.tick(days=1)
    demand.record_turn(OTHER, "heikin ashi wicks", REFUSED)
    demand.record_turn(OTHER, "tick index divergence", REFUSED)
    by = {i["ask"]: i["status"] for i in _items()}
    assert by == {"heikin ashi wicks": "new", "tick index divergence": "wontfix"}
    assert demand.set_learning_status(a["id"], "maybe") is False and demand.set_learning_status(99999, "new") is False


def test_old_items_are_pruned_with_the_demand_rows(monkeypatch):
    clock = Clock(monkeypatch)
    demand.record_turn(MEMBER, "ancient ask", REFUSED)
    clock.tick(days=demand.retention_days() + 2)
    demand.record_turn(MEMBER, "fresh ask", REFUSED)
    demand.prune()
    assert [i["ask"] for i in _items()] == ["fresh ask"]


def test_an_existing_store_gains_the_new_trouble_columns(tmp_path, monkeypatch):
    path = tmp_path / "old.db"
    c = sqlite3.connect(path)
    c.execute("CREATE TABLE trouble_events (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, day TEXT NOT NULL,"
              " member_key TEXT NOT NULL, conversation_key TEXT, kind TEXT NOT NULL, gate TEXT, reason_codes TEXT,"
              " lane TEXT, request TEXT, latency_ms INTEGER, calls INTEGER, output_tokens INTEGER,"
              " turns_since_build INTEGER, build TEXT, prompt_sha TEXT)")
    c.commit()
    c.close()
    monkeypatch.setenv("INDICATOR_DEMAND_DB_PATH", str(path))
    demand._reset_for_tests()
    assert demand.record_not_what_i_meant(MEMBER, "rsi of volume", "Built RSI(14) of volume", chart={"sym": "SPY", "tf": "D"})
    (row,) = demand.trouble_rows(3650)
    assert (row["chart_sym"], row["built"]) == ("SPY", "Built RSI(14) of volume")


# ── the export ──────────────────────────────────────────────────────────────

def test_the_export_is_admin_only():
    assert _client(MEMBER).get("/api/admin/indicator-demand/learning-set").status_code == 403
    assert _client(MEMBER).post("/api/admin/indicator-demand/learning-set/1/status", json={"status": "fixed"}).status_code == 403
    assert _client(ADMIN).get("/api/admin/indicator-demand/learning-set?status=bogus").status_code == 400


def test_the_export_is_in_the_shape_the_rig_drives():
    demand.record_turn(MEMBER, "plot the order book imbalance", {"ok": False, "gate": "data:none", "usage": {"calls": 0}},
                       {"sym": "SPY", "tf": "5m"})
    demand.record_turn(MEMBER, "macd of rsi with arrows", {"ok": False, "gate": "envelope:reference", "usage": {"calls": 2}})
    demand.record_not_what_i_meant(MEMBER, "box the opening range", "Built a box over the first bar", followup=True)
    r = _client(ADMIN).get("/api/admin/indicator-demand/learning-set?status=new&limit=10")
    assert r.status_code == 200
    doc = r.json()
    by = {i["message"]: i for i in doc["items"]}
    assert doc["count"] == 3 and set(by) == {"plot the order book imbalance", "macd of rsi with arrows",
                                             "box the opening range"}
    honest, failed, wrong = by["plot the order book imbalance"], by["macd of rsi with arrows"], by["box the opening range"]
    assert honest["expected"] == "refuse" and honest["chart"] == {"sym": "SPY", "tf": "5m"} and not honest["judgeable"]
    assert failed["expected"] == "build" and failed["judgeable"] and failed["chart"] == demand.DEFAULT_CHART
    assert wrong["expected"] == "build" and not wrong["judgeable"] and wrong["followup"] is True
    assert wrong["built"] == "Built a box over the first bar" and wrong["kind"] == "not_what_i_meant"
    for it in doc["items"]:
        assert it["id"] == f"learn:{it['learning_id']}" and it["source"] == "learning"
    # an admin marks one fixed: it leaves the `new` export
    assert _client(ADMIN).post(f"/api/admin/indicator-demand/learning-set/{failed['learning_id']}/status",
                               json={"status": "fixed"}).status_code == 200
    assert {i["message"] for i in _client(ADMIN).get("/api/admin/indicator-demand/learning-set").json()["items"]} \
        == {"plot the order book imbalance", "box the opening range"}
    assert _client(ADMIN).post("/api/admin/indicator-demand/learning-set/99999/status",
                               json={"status": "fixed"}).status_code == 404


def test_the_nightly_job_rebuilds_the_learning_items():
    _insert_demand(datetime.now(timezone.utc).date().isoformat(), "m1", "weekly vwap bands")
    r = _client(MEMBER).post("/api/internal/indicator-demand/run?job=replay",
                             headers={"Authorization": "Bearer test-secret"})
    assert r.status_code == 200 and r.json()["learning"]["created"] == 1
    assert [i["ask"] for i in _items()] == ["weekly vwap bands"]


# ── "Not what I meant" ──────────────────────────────────────────────────────

def test_not_what_i_meant_is_a_trouble_kind():
    assert "not_what_i_meant" in demand.TROUBLE_KINDS and "not_what_i_meant" in demand.LEARNING_TROUBLE_KINDS


def test_a_member_presses_not_what_i_meant():
    r = _client(MEMBER).post("/api/indicator-demand/not-what-i-meant", json={
        "request": "arrows when price reclaims the 21 ema, mail me at trader.joe@example.com",
        "built": "Built an arrow on each close above the 21-bar EMA.", "lane": "formula",
        "chart": {"sym": "NVDA", "tf": "D"}, "followup": False})
    assert r.status_code == 200 and r.json() == {"ok": True, "logged": True}
    (row,) = demand.trouble_rows(3650, kind="not_what_i_meant")
    assert row["member_key"] == demand.member_key(MEMBER["id"]) and "trader.joe" not in row["request"]
    assert row["built"] == "Built an arrow on each close above the 21-bar EMA."
    assert (row["chart_sym"], row["chart_tf"], row["lane"]) == ("NVDA", "D", "formula")
    (it,) = _items()
    assert it["kind"] == "not_what_i_meant" and it["followup"] == 0 and it["count"] == 1
    # the trouble door's admin read accepts the new kind
    assert _client(ADMIN).get("/api/admin/indicator-demand/trouble?kind=not_what_i_meant&days=30").json()["count"] == 1


def test_not_what_i_meant_is_capped_per_member_day_and_needs_words():
    for _ in range(demand.REPORTS_PER_MEMBER_DAY):
        assert demand.record_not_what_i_meant(MEMBER, "again", "x")
    assert demand.record_not_what_i_meant(MEMBER, "again", "x") is False
    assert demand.record_not_what_i_meant(OTHER, "   ", "x") is False
    assert _client(MEMBER).post("/api/indicator-demand/not-what-i-meant", json={"request": ""}).status_code == 422


def test_not_what_i_meant_honours_the_kill_switch(monkeypatch):
    monkeypatch.setenv("INDICATOR_TROUBLE_CAPTURE_ON", "0")
    assert demand.record_not_what_i_meant(MEMBER, "box it", "x") is False
    assert demand.trouble_rows(3650) == [] and _items() == []


def test_learning_writers_never_raise(monkeypatch):
    monkeypatch.setattr(demand, "connect", lambda: (_ for _ in ()).throw(sqlite3.OperationalError("disk")))
    assert demand.note_learning("x", kind="refusal") is None
    assert demand.record_not_what_i_meant(MEMBER, "x", "y") is False
