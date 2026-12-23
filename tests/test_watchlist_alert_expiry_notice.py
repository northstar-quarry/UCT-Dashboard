"""Lane R1 #2 (2026-12-22): when a price alert expires before it went off, the member is told QUIETLY.

One bell row per expired alert, "Alert expired: NVDA above 189.00": in-app only (their bell and its durable copy), no
push, no email, and it carries `data.quiet` so the bell neither chimes nor toasts it (components/AlertBell.jsx). It
opens the alert's own card on its chart, where Renew sets it again. Its buttons (`app_alert_actions.for_bell_row`)
are View chart + Dismiss, the same on phones and the desktop app.

⛔ EXACTLY ONCE: /api/live-prices and price_alert_evaluator both run `expire_due`, so each row is switched off by its
own compare-and-set and only the sweep that flipped it writes the notice.
"""
from datetime import datetime, timedelta, timezone

import pytest

from api.services import auth_db, app_alert_actions
from api.services import watchlist_alert_service as wls


@pytest.fixture
def notices(tmp_path, monkeypatch):
    db_path = tmp_path / "auth.db"
    monkeypatch.setenv("AUTH_DB_PATH", str(db_path))
    monkeypatch.setattr(auth_db, "_DB_PATH", str(db_path))
    auth_db.init_db()
    conn = auth_db.get_connection()
    conn.execute("INSERT INTO users (id, email, password_hash) VALUES (?,?,?)", ("u1", "u1@local.test", "x"))
    conn.commit()
    conn.close()
    rows = []

    def fake_add_alert(alert_type, title, message, severity=None, data=None, user_id=None, channels=None):
        row = {"id": f"{alert_type}_{len(rows)}", "type": alert_type, "title": title, "message": message,
               "severity": severity, "data": data or {}, "user_id": user_id, "read": False}
        rows.append(row)
        return row

    monkeypatch.setattr(wls, "add_alert", fake_add_alert)
    # ⛔ no push and no email from an expiry: either one being called is a failure, not a no-op
    monkeypatch.setattr(wls, "_push_channel", lambda *a, **k: pytest.fail("an expiry must not push"))
    monkeypatch.setattr(wls, "send_email", lambda *a, **k: pytest.fail("an expiry must not email"))
    monkeypatch.setattr(wls, "_s7_route_enabled", lambda: False)
    return rows


def _iso(**delta):
    return (datetime.now(timezone.utc) + timedelta(**delta)).isoformat()


def test_an_expired_alert_leaves_one_quiet_bell_row_that_opens_its_card(notices):
    a = wls.create_alert("u1", "nvda", 189.0, "above", expires_at=_iso(seconds=-1))
    assert wls.expire_due() == 1
    assert len(notices) == 1
    n = notices[0]
    assert n["type"] == wls.EXPIRED_TYPE == "price_alert_expired"
    assert n["title"] == "Alert expired: NVDA above 189.00"
    assert n["severity"] == "info"
    assert n["user_id"] == "u1"
    assert n["data"] == {"symbol": "NVDA", "research_url": f"/charts?sym=NVDA&alert={a['id']}",
                         "alert_id": a["id"], "quiet": True}
    row = next(r for r in wls.list_user_alerts("u1", active_only=False) if r["id"] == a["id"])
    assert row["is_active"] == 0 and row["triggered_at"] is None   # off, and it never went off


def test_a_move_alert_says_the_move(notices):
    wls.create_alert("u1", "TSLA", 2.5, "below", alert_type="pct_move", expires_at=_iso(seconds=-1))
    wls.expire_due()
    assert [n["title"] for n in notices] == ["Alert expired: TSLA down 2.5% on the day"]
    # a move alert's notice opens its own card too: the card reads every kind
    assert notices[0]["data"]["research_url"].startswith("/charts?sym=TSLA&alert=")


def test_exactly_once_however_many_sweeps_run(notices):
    wls.create_alert("u1", "NVDA", 189.0, "above", expires_at=_iso(seconds=-1))
    assert wls.expire_due() == 1
    assert wls.expire_due() == 0
    # the price check runs the sweep first: still one notice, and no fire
    assert wls.check_alerts_against_prices({"NVDA": 250.0}) == []
    assert len(notices) == 1


def test_CONTROL_an_alert_still_inside_its_expiry_says_nothing(notices):
    wls.create_alert("u1", "NVDA", 189.0, "above", expires_at=_iso(days=1))
    wls.create_alert("u1", "AMD", 150.0, "below")            # never expires
    assert wls.expire_due() == 0
    assert notices == []


def test_a_sweep_that_lost_the_row_to_another_checker_says_nothing(notices, monkeypatch):
    """The compare-and-set is the guard: a row another checker switched off between this sweep's read and its write
    gets no second notice."""
    a = wls.create_alert("u1", "NVDA", 189.0, "above", expires_at=_iso(seconds=-1))
    real_conn = auth_db.get_connection

    class Racing:
        def __init__(self):
            self._c = real_conn()

        def execute(self, sql, params=()):
            if sql.startswith("UPDATE watchlist_alerts SET is_active = 0 WHERE id = ?"):
                other = real_conn()           # the other checker gets there first
                other.execute("UPDATE watchlist_alerts SET is_active = 0 WHERE id = ?", (a["id"],))
                other.commit()
                other.close()
            return self._c.execute(sql, params)

        def __getattr__(self, name):
            return getattr(self._c, name)

    monkeypatch.setattr(wls, "get_connection", Racing)
    assert wls.expire_due() == 0
    assert notices == []


def test_a_failed_notice_never_stops_the_sweep(notices, monkeypatch):
    wls.create_alert("u1", "NVDA", 189.0, "above", expires_at=_iso(seconds=-2))
    wls.create_alert("u1", "AMD", 150.0, "below", expires_at=_iso(seconds=-1))
    calls = []

    def flaky(alert):
        calls.append(alert["sym"])
        if alert["sym"] == "NVDA":
            raise RuntimeError("bell down")

    monkeypatch.setattr(wls, "expiry_notice", flaky)
    assert wls.expire_due() == 2
    assert sorted(calls) == ["AMD", "NVDA"]
    assert wls.list_user_alerts("u1") == []


def test_the_notice_buttons_are_view_chart_and_dismiss_on_every_app(notices):
    a = wls.create_alert("u1", "NVDA", 189.0, "above", expires_at=_iso(seconds=-1))
    wls.expire_due()
    acts = app_alert_actions.for_bell_row(notices[0])
    assert acts == {"category": app_alert_actions.CATEGORY_ALERT, "chart": f"/charts?sym=NVDA&alert={a['id']}",
                    "alert": notices[0]["id"]}
    assert "snooze" not in acts          # the server cannot snooze an expired alert
    # the push half's rule is the same function: describe() with the same inputs gives the same buttons
    assert app_alert_actions.describe(source=notices[0]["type"], alert=notices[0], sym="NVDA",
                                      data=notices[0]["data"], chart=notices[0]["data"]["research_url"]) == acts
