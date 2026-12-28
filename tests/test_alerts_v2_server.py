"""Alerts v2 (2026-12-28): an alert's note and template on the server, pause, and a member's own sounds.

⛔ A PAUSED ALERT IS KEPT AND NEVER CHECKED: it does not go off while paused, and resuming makes it ask its question
again. A triggered alert (a record) is never paused.
⛔ A NOTE AND A TEMPLATE RIDE WITH THE ALERT: on the row, into the next row of an "every time" alert, and into the
notification. Neither changes how the alert is checked.
⛔ A MEMBER'S SOUNDS ARE THEIRS ALONE: every read, rename and delete is scoped to the member; a sound id alone opens
nothing.
"""
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.middleware.auth_middleware import get_current_user
from api.services import auth_db, alert_sound_store
from api.services import watchlist_alert_service as wls
import api.routers.watchlist_alerts as router_mod
import api.routers.alert_sounds as sounds_router

_REAL_DELIVER = wls._deliver_alert          # the fixture swaps it out; the notification test needs the real one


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


def _client(user_id="u1"):
    app = FastAPI()
    app.include_router(router_mod.router)
    app.include_router(sounds_router.router)
    app.dependency_overrides[get_current_user] = lambda: {"id": user_id, "role": "member"}
    return TestClient(app)


@pytest.fixture
def client(db, monkeypatch):
    monkeypatch.setattr(router_mod.alert_checkability, "require", lambda *a, **k: None)
    monkeypatch.setattr(router_mod.alert_checkability, "with_notes", lambda rows, kind: rows)
    return _client()


def _row(alert_id, user="u1"):
    return next(a for a in wls.list_user_alerts(user, active_only=False, include_moves=True) if a["id"] == alert_id)


# ── note + template ──────────────────────────────────────────────────────────────────────

def test_a_note_and_template_are_kept_edited_and_cleared(client):
    r = client.post("/api/watchlist-alerts", json={"sym": "NVDA", "target_price": 140, "direction": "above",
                                                   "note": "  breakout   level\nfrom the base ", "template_id": "t-urgent"})
    assert r.status_code == 200, r.text
    a = r.json()
    assert _row(a["id"])["note"] == "breakout level from the base"           # one line
    assert _row(a["id"])["template_id"] == "t-urgent"
    # an edit that leaves them out leaves them alone
    assert client.patch(f"/api/watchlist-alerts/{a['id']}", json={"target_price": 141, "direction": "above"}).status_code == 200
    assert _row(a["id"])["note"] == "breakout level from the base"
    # and one that sends them changes or clears them
    assert client.patch(f"/api/watchlist-alerts/{a['id']}", json={"target_price": 141, "direction": "above",
                                                                  "note": "", "template_id": "default"}).status_code == 200
    assert _row(a["id"])["note"] is None and _row(a["id"])["template_id"] == "default"


def test_a_note_is_one_short_line_and_a_template_id_is_a_key(client):
    long = client.post("/api/watchlist-alerts", json={"sym": "NVDA", "target_price": 1, "direction": "above",
                                                      "note": "x" * 201})
    assert long.status_code == 400
    bad = client.post("/api/watchlist-alerts", json={"sym": "NVDA", "target_price": 1, "direction": "above",
                                                     "template_id": "<script>"})
    assert bad.status_code == 400


def test_every_time_keeps_the_note_and_template_on_the_next_row_and_the_notification_carries_the_note(db):
    a = wls.create_alert("u1", "NVDA", 140.0, "above", repeat=True, note="from the base", template_id="t1")
    fired = wls.check_alerts_against_prices({"NVDA": 141.0})
    assert [f["id"] for f in fired] == [a["id"]]
    nxt = [r for r in wls.list_user_alerts("u1") if r["id"] != a["id"]]
    assert len(nxt) == 1 and nxt[0]["note"] == "from the base" and nxt[0]["template_id"] == "t1"
    assert db[0][0]["note"] == "from the base"


def test_the_notification_text_and_data_carry_the_note(monkeypatch, db):
    seen = {}
    monkeypatch.setattr(wls, "add_alert", lambda *args, **kw: seen.update(args=args, kw=kw) or {"id": "b1"})
    a = wls.create_alert("u1", "NVDA", 140.0, "above", note="from the base", template_id="t1")
    try:
        _REAL_DELIVER(dict(_row(a["id"]), user_id="u1"), 141.0, channels_allowed=frozenset({"bell"}))
    except Exception:  # noqa: BLE001 - the other channels are not under test
        pass
    assert "from the base" in seen["args"][2]
    assert seen["kw"]["data"]["note"] == "from the base" and seen["kw"]["data"]["template_id"] == "t1"


# ── pause ────────────────────────────────────────────────────────────────────────────────

def test_a_paused_alert_is_kept_and_never_checked_and_resuming_asks_again(client, db):
    a = client.post("/api/watchlist-alerts", json={"sym": "NVDA", "target_price": 140, "direction": "above"}).json()
    r = client.post(f"/api/watchlist-alerts/{a['id']}/pause", json={"paused": True})
    assert r.status_code == 200 and r.json()["paused"] == 1
    assert wls.check_alerts_against_prices({"NVDA": 150.0}) == []
    assert _row(a["id"])["is_active"] == 1                                  # kept, still waiting
    assert client.post(f"/api/watchlist-alerts/{a['id']}/pause", json={"paused": False}).json()["paused"] == 0
    assert [f["id"] for f in wls.check_alerts_against_prices({"NVDA": 150.0})] == [a["id"]]


def test_a_triggered_alert_is_never_paused_and_another_members_alert_is_not_found(client, db):
    a = wls.create_alert("u1", "NVDA", 140.0, "above")
    wls.check_alerts_against_prices({"NVDA": 150.0})
    assert client.post(f"/api/watchlist-alerts/{a['id']}/pause", json={"paused": True}).status_code == 409
    theirs = wls.create_alert("u2", "AAPL", 100.0, "above")
    assert client.post(f"/api/watchlist-alerts/{theirs['id']}/pause", json={"paused": True}).status_code == 404
    assert _row(theirs["id"], "u2")["paused"] == 0


def test_the_s7_projection_skips_a_paused_alert():
    import inspect
    from api.services.alert_taxonomy import price_level_projection
    assert "COALESCE(wa.paused, 0) = 0" in inspect.getsource(price_level_projection.project_admin_alerts)


# ── a member's own sounds ────────────────────────────────────────────────────────────────

def test_a_sound_is_kept_played_renamed_and_deleted_and_only_by_its_member(db):
    me, them = _client("u1"), _client("u2")
    r = me.post("/api/alert-sounds?name=Hey%20you&kind=recorded&id=mine:abc123", content=b"RIFF....WAVEdata",
                headers={"Content-Type": "audio/webm;codecs=opus"})
    assert r.status_code == 200, r.text
    sid = r.json()["id"]
    assert sid == "mine:abc123"                                               # a moved sound keeps its id
    assert [s["name"] for s in me.get("/api/alert-sounds").json()] == ["Hey you"]
    got = me.get(f"/api/alert-sounds/{sid}/audio")
    assert got.status_code == 200 and got.content == b"RIFF....WAVEdata" and got.headers["content-type"] == "audio/webm"
    assert "private" in got.headers["cache-control"]
    # another member: nothing, by any door
    assert them.get("/api/alert-sounds").json() == []
    assert them.get(f"/api/alert-sounds/{sid}/audio").status_code == 404
    assert them.patch(f"/api/alert-sounds/{sid}", json={"name": "mine now"}).status_code == 404
    assert them.delete(f"/api/alert-sounds/{sid}").status_code == 404
    # moving the same sound twice keeps one copy
    again = me.post("/api/alert-sounds?id=mine:abc123", content=b"x", headers={"Content-Type": "audio/webm"})
    assert again.json()["id"] == sid and len(me.get("/api/alert-sounds").json()) == 1
    assert me.patch(f"/api/alert-sounds/{sid}", json={"name": "Hey"}).json()["name"] == "Hey"
    assert me.delete(f"/api/alert-sounds/{sid}").status_code == 200
    assert me.get("/api/alert-sounds").json() == []


def test_a_sound_that_is_not_audio_or_too_big_is_refused(db):
    me = _client("u1")
    assert me.post("/api/alert-sounds", content=b"<html>", headers={"Content-Type": "text/html"}).status_code == 400
    big = b"0" * (alert_sound_store.MAX_BYTES + 1)
    assert me.post("/api/alert-sounds", content=big, headers={"Content-Type": "audio/webm"}).status_code == 400
    assert me.post("/api/alert-sounds", content=b"", headers={"Content-Type": "audio/webm"}).status_code == 400


def test_sounds_live_in_their_own_database_file_never_auth_db(db):
    assert alert_sound_store._db_path().endswith("alert_sounds.db")
    assert alert_sound_store._db_path() != auth_db._DB_PATH
