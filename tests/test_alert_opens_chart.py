"""X1 / owner decision D3 (2026-12-20): a price-alert notification lands on the CHART.

Every door a fired price alert reaches the member through (the bell row, the phone push, web push,
the email's link) opens ``/charts?sym=SYM&alert=<id>``: the chart on that symbol, the alert's line
highlighted and the alert editable there. Before, all of them opened ``/research/SYM``.

Also here: the edit door the chart's alert card uses (``PATCH /api/watchlist-alerts/{id}``), and
its two refusals (a triggered alert is a record; a bound line's level belongs to its drawing).
"""
from __future__ import annotations

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.middleware.auth_middleware import get_current_user
from api.services import alerts as alerts_svc
from api.services import auth_db, view_urls
from api.services import watchlist_alert_service as wls
from api.services.cache import cache
import api.routers.watchlist_alerts as router_mod


@pytest.fixture(autouse=True)
def clean_alert_store(monkeypatch):
    monkeypatch.setenv("DISCORD_ALERT_WEBHOOK", "")

    def _purge():
        cache.invalidate("alerts")
        cache.delete_prefix("alerts:")
    _purge()
    yield
    _purge()


@pytest.fixture
def pushes(monkeypatch):
    sent = []
    monkeypatch.setattr(wls, "_push_channel",
                        lambda uid, title, msg, url, tag=None, category=None, actions=None: sent.append((uid, url, category)))
    return sent


PRICE_ALERT = {"id": "a1b2c3d4e5f6", "user_id": "u2", "sym": "akam", "direction": "above", "target_price": 95.0}


# ── the URL itself ───────────────────────────────────────────────────────────

def test_chart_url_spells_the_contract():
    assert view_urls.chart_url("nvda", alert_id="a1b2c3d4e5f6") == "/charts?sym=NVDA&alert=a1b2c3d4e5f6"
    assert view_urls.chart_url("BRK.B", tf="D") == "/charts?sym=BRK.B&tf=D"
    assert view_urls.chart_url("NVDA", tf="60", alert_id="x") == "/charts?sym=NVDA&tf=60&alert=x"


@pytest.mark.parametrize("sym", ["", None, "MARKET", "a b", "../x", "A/../B", "N" * 30])
def test_chart_url_refuses_anything_but_a_ticker(sym):
    assert view_urls.chart_url(sym) is None


def test_chart_url_drops_an_unknown_timeframe_and_a_hostile_id():
    assert view_urls.chart_url("NVDA", tf="7h") == "/charts?sym=NVDA"
    assert view_urls.chart_url("NVDA", alert_id="1&sym=EVIL") == "/charts?sym=NVDA"


def test_absolute_is_same_origin_only():
    assert view_urls.absolute("/charts?sym=A") == "https://uctintelligence.com/charts?sym=A"
    for bad in ("//evil.com/x", "https://evil.com", "", None, "/a\\b"):
        assert view_urls.absolute(bad) is None


# ── every door of a fired price alert opens the chart on that alert ────────────

def test_the_bell_row_opens_the_chart_on_the_alert(monkeypatch, pushes):
    monkeypatch.setattr(wls, "_get_user_email", lambda uid: None)
    wls._deliver_alert(dict(PRICE_ALERT, sym="AKAM"), 96.25)
    data = alerts_svc.get_alerts(user_id="u2")[0]["data"]
    assert data["research_url"] == "/charts?sym=AKAM&alert=a1b2c3d4e5f6"
    # the fields the bell already showed are unchanged
    assert (data["symbol"], data["target_price"], data["current_price"], data["direction"]) == \
        ("AKAM", 95.0, 96.25, "above")


def test_the_push_opens_the_chart_on_the_alert(monkeypatch, pushes):
    monkeypatch.setattr(wls, "_get_user_email", lambda uid: None)
    wls._deliver_alert(dict(PRICE_ALERT, sym="AKAM"), 96.25)
    assert pushes == [("u2", "/charts?sym=AKAM&alert=a1b2c3d4e5f6", "price_alerts")]


def test_the_email_links_to_the_chart_on_the_alert(monkeypatch, pushes):
    sent = []
    monkeypatch.setattr(wls, "_get_user_email", lambda uid: "m@local.test")
    monkeypatch.setattr(wls, "send_email", lambda to, subj, html: sent.append(html) or True)
    wls._deliver_alert(dict(PRICE_ALERT, sym="AKAM"), 96.25)
    assert len(sent) == 1
    assert 'href="https://uctintelligence.com/charts?sym=AKAM&amp;alert=a1b2c3d4e5f6"' in sent[0]
    assert "Open on the chart" in sent[0]


def test_a_level_passed_earlier_opens_the_chart_on_that_alert(monkeypatch, pushes):
    monkeypatch.setattr(wls, "_get_user_email", lambda uid: None)
    alert = dict(PRICE_ALERT, sym="AKAM")
    wls._deliver_earlier("u2", [(alert, 97.0, 95.0)], 0.0, via_s7=False)
    data = alerts_svc.get_alerts(user_id="u2")[0]["data"]
    assert data["research_url"] == "/charts?sym=AKAM&alert=a1b2c3d4e5f6"
    assert pushes[0][1] == "/charts?sym=AKAM&alert=a1b2c3d4e5f6"


def test_an_indicator_alert_opens_its_chart_at_its_timeframe(monkeypatch, pushes):
    monkeypatch.setattr("api.services.indicator_alert_service.claim_delivery", lambda alert_id: True)
    monkeypatch.setattr(wls, "_get_user_email", lambda uid: None)
    wls.deliver_alert_payload(user_id="u1", sym="TSLA", title="RSI above 70", message="m",
                              source="indicator_alert", extra_data={"alert_id": 7, "tf": "15"})
    assert alerts_svc.get_alerts(user_id="u1")[0]["data"]["research_url"] == "/charts?sym=TSLA&tf=15"
    assert pushes[0][1] == "/charts?sym=TSLA&tf=15"


def test_other_sources_keep_the_research_page(monkeypatch, pushes):
    """Calendar, catalyst, news and document alerts are about the COMPANY, not a level: unchanged."""
    monkeypatch.setattr(wls, "_get_user_email", lambda uid: None)
    wls.deliver_alert_payload(user_id="u1", sym="AAPL", title="Earnings today", message="m",
                              source="calendar_alert")
    assert alerts_svc.get_alerts(user_id="u1")[0]["data"]["research_url"] == "/research/AAPL"


# ── the edit door (the chart's alert card) ──────────────────────────────────────

@pytest.fixture
def tmp_db(tmp_path, monkeypatch):
    db_path = tmp_path / "auth.db"
    monkeypatch.setenv("AUTH_DB_PATH", str(db_path))
    monkeypatch.setattr(auth_db, "_DB_PATH", str(db_path))
    auth_db.init_db()
    conn = auth_db.get_connection()
    for uid in ("u1", "u2"):
        conn.execute("INSERT INTO users (id, email, password_hash) VALUES (?,?,?)", (uid, f"{uid}@local.test", "x"))
    conn.commit()
    conn.close()
    return db_path


def _client(user_id="u1"):
    app = FastAPI()
    app.include_router(router_mod.router)
    app.dependency_overrides[get_current_user] = lambda: {"id": user_id, "role": "member"}
    return TestClient(app)


def test_an_armed_alert_is_edited_in_place(tmp_db):
    a = wls.create_alert("u1", "NVDA", 140.0, "above")
    r = _client().patch(f"/api/watchlist-alerts/{a['id']}", json={"target_price": 138.5, "direction": "below"})
    assert r.status_code == 200, r.text
    assert (r.json()["id"], r.json()["target_price"], r.json()["direction"]) == (a["id"], 138.5, "below")
    row = {x["id"]: x for x in wls.list_user_alerts("u1")}[a["id"]]
    assert (row["target_price"], row["direction"], row["is_active"]) == (138.5, "below", 1)


def test_a_triggered_alert_is_a_record_and_is_never_edited(tmp_db):
    a = wls.create_alert("u1", "NVDA", 140.0, "above")
    assert wls._trigger_alert(a["id"]) is not None
    r = _client().patch(f"/api/watchlist-alerts/{a['id']}", json={"target_price": 150.0, "direction": "above"})
    assert r.status_code == 409
    assert r.json()["detail"] == wls.EDIT_REFUSED_OFF
    row = {x["id"]: x for x in wls.list_user_alerts("u1", active_only=False)}[a["id"]]
    assert row["target_price"] == 140.0


def test_an_alert_that_fires_between_the_read_and_the_write_is_not_rewritten(tmp_db, monkeypatch):
    """The compare-and-set on its own: the read sees an ARMED alert, the evaluator fires it before the UPDATE."""
    a = wls.create_alert("u1", "NVDA", 140.0, "above")
    real = wls.get_connection

    class _FiresAfterRead:
        def __init__(self):
            self._c = real()
            self._reads = 0

        def execute(self, sql, params=()):
            cur = self._c.execute(sql, params)
            if sql.lstrip().upper().startswith("SELECT") and self._reads == 0:
                self._reads += 1
                row = cur.fetchone()
                self._c.execute("UPDATE watchlist_alerts SET is_active = 0, triggered_at = 'now' WHERE id = ?", (a["id"],))
                self._c.commit()
                return type("C", (), {"fetchone": staticmethod(lambda: row)})()
            return cur

        def __getattr__(self, name):
            return getattr(self._c, name)

    monkeypatch.setattr(wls, "get_connection", _FiresAfterRead)
    assert wls.edit_alert("u1", a["id"], target_price=150.0, direction="above") == wls.EDIT_REFUSED_OFF
    monkeypatch.setattr(wls, "get_connection", real)
    row = {x["id"]: x for x in wls.list_user_alerts("u1", active_only=False)}[a["id"]]
    assert (row["target_price"], row["is_active"]) == (140.0, 0)


def test_a_bound_line_alert_is_moved_by_its_line_not_typed(tmp_db):
    a = wls.create_alert("u1", "NVDA", 140.0, "above", alert_type="line", drawing_id="d1")
    r = _client().patch(f"/api/watchlist-alerts/{a['id']}", json={"target_price": 150.0, "direction": "above"})
    assert r.status_code == 409
    assert r.json()["detail"] == wls.EDIT_REFUSED_BOUND


def test_another_members_alert_is_not_found(tmp_db):
    a = wls.create_alert("u2", "NVDA", 140.0, "above")
    r = _client("u1").patch(f"/api/watchlist-alerts/{a['id']}", json={"target_price": 150.0, "direction": "above"})
    assert r.status_code == 404
    assert {x["id"]: x for x in wls.list_user_alerts("u2")}[a["id"]]["target_price"] == 140.0


@pytest.mark.parametrize("body", [{"target_price": 0, "direction": "above"},
                                  {"target_price": -3, "direction": "above"},
                                  {"target_price": 10, "direction": "sideways"}])
def test_a_nonsense_edit_is_refused(tmp_db, body):
    a = wls.create_alert("u1", "NVDA", 140.0, "above")
    assert _client().patch(f"/api/watchlist-alerts/{a['id']}", json=body).status_code == 400


def test_the_bound_routes_still_win_over_the_edit_route(tmp_db):
    """`PATCH /bound/{drawing_id}` is declared first: the literal "bound" never reaches the edit."""
    wls.create_alert("u1", "NVDA", 140.0, "above", alert_type="line", drawing_id="d9")
    r = _client().patch("/api/watchlist-alerts/bound/d9", json={"target_price": 141.0, "alert_type": "line"})
    assert r.status_code == 200 and r.json() == {"ok": True, "updated": 1}
