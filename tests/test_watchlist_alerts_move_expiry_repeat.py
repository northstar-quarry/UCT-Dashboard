"""Audit #10 (2026-12-22): phone alerts get a % move type, an expiry, and "every time".

⛔ A % MOVE ROW'S target_price IS A PERCENT. Every older reader takes that column as a price (the chart's alert
lines, voice, the Terminal, the S7 dark projection), so these tests pin that none of them ever meets one, besides
what the new type does.
⛔ "EVERY TIME" NEVER RE-ARMS A ROW. The fired row stays the record of that crossing; a NEW row is armed for the
next one, and it waits for the price to come back across the level first.
"""
from datetime import datetime, timedelta, timezone

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.middleware.auth_middleware import get_current_user
from api.services import auth_db, app_alert_actions
from api.services import watchlist_alert_service as wls
import api.routers.watchlist_alerts as router_mod


@pytest.fixture
def db(tmp_path, monkeypatch):
    db_path = tmp_path / "auth.db"
    monkeypatch.setenv("AUTH_DB_PATH", str(db_path))
    monkeypatch.setattr(auth_db, "_DB_PATH", str(db_path))
    auth_db.init_db()
    conn = auth_db.get_connection()
    for uid in ("u1", "u2"):
        conn.execute("INSERT INTO users (id, email, password_hash) VALUES (?,?,?)", (uid, f"{uid}@local.test", "x"))
    conn.commit()
    conn.close()
    sent = []
    monkeypatch.setattr(wls, "_deliver_alert", lambda alert, price, **k: sent.append((alert, price)) or
                        wls._delivery_report(True, {}, {}))
    monkeypatch.setattr(wls, "_s7_route_enabled", lambda: False)
    return sent


@pytest.fixture
def client(db, monkeypatch):
    monkeypatch.setattr(router_mod.alert_checkability, "require", lambda *a, **k: None)
    monkeypatch.setattr(router_mod.alert_checkability, "with_notes", lambda rows, kind: rows)
    app = FastAPI()
    app.include_router(router_mod.router)
    app.dependency_overrides[get_current_user] = lambda: {"id": "u1", "role": "member"}
    return TestClient(app)


def _row(alert_id):
    return next(a for a in wls.list_user_alerts("u1", active_only=False, include_moves=True) if a["id"] == alert_id)


def _iso(**delta):
    return (datetime.now(timezone.utc) + timedelta(**delta)).isoformat()


# ── % move ────────────────────────────────────────────────────────────────────────────────

def test_a_move_alert_fires_off_the_session_before_close(db):
    a = wls.create_alert("u1", "NVDA", 5.0, "above", alert_type="pct_move")
    assert wls.check_alerts_against_prices({"NVDA": 104.9}, prev_closes={"NVDA": 100.0}) == []
    fired = wls.check_alerts_against_prices({"NVDA": 105.0}, prev_closes={"NVDA": 100.0})
    assert [f["id"] for f in fired] == [a["id"]]
    assert len(db) == 1


def test_a_drop_alert_fires_on_the_way_down(db):
    a = wls.create_alert("u1", "TSLA", 3.0, "below", alert_type="pct_move")
    assert wls.check_alerts_against_prices({"TSLA": 97.5}, prev_closes={"TSLA": 100.0}) == []
    assert [f["id"] for f in wls.check_alerts_against_prices({"TSLA": 96.9}, prev_closes={"TSLA": 100.0})] == [a["id"]]


def test_without_the_close_a_move_alert_is_not_checked_and_never_read_as_a_5_dollar_level(db):
    wls.create_alert("u1", "NVDA", 5.0, "below", alert_type="pct_move")
    # $4.00 is below "5" read as a price: it must NOT fire with no prior close to measure from
    assert wls.check_alerts_against_prices({"NVDA": 4.0}) == []
    assert wls.check_alerts_against_prices({"NVDA": 4.0}, prev_closes={"NVDA": None}) == []
    assert len(wls.list_user_alerts("u1", include_moves=True)) == 1


def test_older_readers_never_see_a_move_alert(db, client):
    wls.create_alert("u1", "NVDA", 5.0, "above", alert_type="pct_move")
    wls.create_alert("u1", "NVDA", 140.0, "above")
    assert [a["alert_type"] for a in wls.list_user_alerts("u1")] == ["price"]
    assert [a["alert_type"] for a in client.get("/api/watchlist-alerts").json()] == ["price"]
    got = client.get("/api/watchlist-alerts?include_moves=true").json()
    assert sorted(a["alert_type"] for a in got) == ["pct_move", "price"]


def test_the_s7_projection_names_the_price_kinds_only(db, monkeypatch):
    from api.services.alert_taxonomy import price_level_projection as plp
    monkeypatch.setattr(plp._rollout, "cohort_user_ids", lambda *_: {"u1"})
    wls.create_alert("u1", "NVDA", 5.0, "above", alert_type="pct_move")
    p = wls.create_alert("u1", "NVDA", 140.0, "above")
    assert [r["legacy_id"] for r in plp.project_admin_alerts()] == [p["id"]]


def test_the_message_says_the_move_not_a_price(monkeypatch):
    seen = {}
    monkeypatch.setattr(wls, "add_alert", lambda kind, title, msg, **k: seen.update(msg=msg, data=k["data"]) or {"id": "b1"})
    monkeypatch.setattr(wls, "_get_user_email", lambda uid: None)
    monkeypatch.setattr(wls, "_push_channel", lambda *a, **k: None)
    alert = {"id": "a1", "user_id": "u1", "sym": "NVDA", "target_price": 5.0, "direction": "above",
             "alert_type": "pct_move", "repeat": 0}
    wls._deliver_alert(alert, 105.2)
    assert seen["msg"] == "NVDA is up 5% on the day (now $105.20)"
    assert seen["data"]["move_pct"] == 5.0
    # it opens the chart on the symbol, never on an alert line it does not have
    assert "alert=" not in seen["data"]["research_url"]
    # and the bell row still gets View chart + Dismiss on phones and desktop
    buttons = app_alert_actions.for_bell_row({"id": "b1", "type": "price_alert", "data": {**seen["data"]}})
    assert buttons and buttons["category"] == app_alert_actions.CATEGORY_ALERT and buttons["chart"].startswith("/charts")
    assert "snooze" not in buttons


def test_the_router_refuses_a_move_alert_that_cannot_mean_anything(client):
    for body in ({"target_price": 0, "direction": "above"}, {"target_price": 100, "direction": "below"},
                 {"target_price": 150, "direction": "above"}):
        r = client.post("/api/watchlist-alerts", json={"sym": "NVDA", "alert_type": "pct_move", **body})
        assert r.status_code == 400, body
    ok = client.post("/api/watchlist-alerts", json={"sym": "NVDA", "alert_type": "pct_move",
                                                    "target_price": 4, "direction": "below"})
    assert ok.status_code == 200 and ok.json()["alert_type"] == "pct_move"


# ── expiry ────────────────────────────────────────────────────────────────────────────────

def test_an_expired_alert_never_fires_and_is_switched_off_unfired(db):
    a = wls.create_alert("u1", "NVDA", 100.0, "above", expires_at=_iso(seconds=-1))
    assert wls.list_user_alerts("u1") == []                 # not armed, even before the sweep
    assert wls.check_alerts_against_prices({"NVDA": 150.0}) == []
    row = _row(a["id"])
    assert row["is_active"] == 0 and row["triggered_at"] is None
    assert db == []


def test_CONTROL_an_alert_before_its_expiry_fires(db):
    a = wls.create_alert("u1", "NVDA", 100.0, "above", expires_at=_iso(days=1))
    assert [f["id"] for f in wls.check_alerts_against_prices({"NVDA": 150.0})] == [a["id"]]


def test_the_router_takes_a_date_as_the_end_of_that_day_and_refuses_the_past(client):
    day = (datetime.now(timezone.utc) + timedelta(days=3)).date().isoformat()
    r = client.post("/api/watchlist-alerts", json={"sym": "NVDA", "target_price": 100, "direction": "above",
                                                   "expires_at": day})
    # the end of that MARKET day: 11:59:59 PM New York time, stored in UTC (tests/test_alert_expiry_et_day.py)
    assert r.status_code == 200 and r.json()["expires_at"] == wls.utc_iso(day)
    end = datetime.fromisoformat(r.json()["expires_at"]).astimezone(wls._ET)
    assert end.date().isoformat() == day and (end.hour, end.minute, end.second) == (23, 59, 59)
    past = client.post("/api/watchlist-alerts", json={"sym": "NVDA", "target_price": 100, "direction": "above",
                                                      "expires_at": "2020-01-01"})
    assert past.status_code == 400


# ── every time ────────────────────────────────────────────────────────────────────────────

def test_every_time_arms_a_NEW_row_that_waits_for_the_price_to_come_back(db):
    a = wls.create_alert("u1", "NVDA", 100.0, "above", repeat=True)
    fired = wls.check_alerts_against_prices({"NVDA": 101.0})
    assert [f["id"] for f in fired] == [a["id"]]
    assert _row(a["id"])["is_active"] == 0 and _row(a["id"])["triggered_at"]      # the record stays a record
    nxt = wls.list_user_alerts("u1")
    assert len(nxt) == 1 and nxt[0]["id"] != a["id"] and nxt[0]["repeat"] == 1 and nxt[0]["wait_reset"] == 1
    # still above, and a wobble inside the band: nothing
    assert wls.check_alerts_against_prices({"NVDA": 102.0}) == []
    assert wls.check_alerts_against_prices({"NVDA": 99.9}) == []
    assert _row(nxt[0]["id"])["wait_reset"] == 1
    # back below by the band: armed again, without firing
    assert wls.check_alerts_against_prices({"NVDA": 99.5}) == []
    assert _row(nxt[0]["id"])["wait_reset"] == 0
    # the next crossing fires once more
    assert [f["id"] for f in wls.check_alerts_against_prices({"NVDA": 100.5})] == [nxt[0]["id"]]
    assert len(db) == 2


def test_CONTROL_once_leaves_nothing_armed(db):
    wls.create_alert("u1", "NVDA", 100.0, "above")
    wls.check_alerts_against_prices({"NVDA": 101.0})
    assert wls.list_user_alerts("u1") == []


def test_every_time_keeps_the_expiry_and_the_kind(db):
    exp = _iso(days=2)
    wls.create_alert("u1", "NVDA", 5.0, "above", alert_type="pct_move", repeat=True,
                     expires_at=wls.utc_iso(exp))
    wls.check_alerts_against_prices({"NVDA": 106.0}, prev_closes={"NVDA": 100.0})
    nxt = wls.list_user_alerts("u1", include_moves=True)
    assert len(nxt) == 1 and nxt[0]["alert_type"] == "pct_move" and nxt[0]["expires_at"] == wls.utc_iso(exp)


# ── editing in the sheet ──────────────────────────────────────────────────────────────────

def test_the_sheet_edits_the_expiry_and_once_or_every_time(client):
    a = client.post("/api/watchlist-alerts", json={"sym": "NVDA", "target_price": 100, "direction": "above"}).json()
    day = (datetime.now(timezone.utc) + timedelta(days=5)).date().isoformat()
    r = client.patch(f"/api/watchlist-alerts/{a['id']}", json={"target_price": 110, "direction": "above",
                                                              "expires_at": day, "repeat": True})
    assert r.status_code == 200
    assert r.json()["target_price"] == 110 and r.json()["repeat"] == 1 and r.json()["expires_at"] == wls.utc_iso(day)
    # leaving expires_at out keeps it; sending null clears it
    r = client.patch(f"/api/watchlist-alerts/{a['id']}", json={"target_price": 111, "direction": "above"})
    assert r.json()["expires_at"] == wls.utc_iso(day) and r.json()["repeat"] == 1
    r = client.patch(f"/api/watchlist-alerts/{a['id']}", json={"target_price": 111, "direction": "above",
                                                              "expires_at": None, "repeat": False})
    assert r.json()["expires_at"] is None and r.json()["repeat"] == 0


def test_editing_a_move_alert_checks_the_percent(client):
    a = client.post("/api/watchlist-alerts", json={"sym": "NVDA", "alert_type": "pct_move", "target_price": 5,
                                                   "direction": "below"}).json()
    assert client.patch(f"/api/watchlist-alerts/{a['id']}", json={"target_price": 100, "direction": "below"}).status_code == 400
    r = client.patch(f"/api/watchlist-alerts/{a['id']}", json={"target_price": 7.5, "direction": "below"})
    assert r.status_code == 200 and r.json()["target_price"] == 7.5
