"""ROUND-2 #9 (Lane CTX): GET /api/me/ticker-context/{sym}, "Your context" on the stock page.

Pins: only the member's OWN lists (never another member's, never a prebuilt community list); the open position is
every open lot of the symbol as one; the last closed trades newest first, at most three; the UCT layer only for a
paid member; a part that fails is absent and NAMED in `failed`, never an error for the rest.
"""
from datetime import date

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.middleware.auth_middleware import get_current_user_with_plan
from api.services import auth_db
from api.services import member_ticker_context as ctx
import api.routers.member_ticker_context as router_mod


@pytest.fixture
def db(tmp_path, monkeypatch):
    db_path = tmp_path / "auth.db"
    monkeypatch.setenv("AUTH_DB_PATH", str(db_path))
    monkeypatch.setattr(auth_db, "_DB_PATH", str(db_path))
    auth_db.init_db()
    conn = auth_db.get_connection()
    for uid in ("u1", "u2", "admin"):
        conn.execute("INSERT INTO users (id, email, password_hash) VALUES (?,?,?)", (uid, f"{uid}@local.test", "x"))
    lists = [("w1", "u1", "Swing ideas", 0, 0), ("w2", "u1", "Flagged", 1, 0), ("w3", "u1", "Semis", 0, 0),
             ("w4", "u2", "Their list", 0, 0), ("w5", "admin", "Russell 2000", 0, 1)]
    for wid, uid, name, flagged, prebuilt in lists:
        conn.execute("INSERT INTO watchlists (id, user_id, name, is_flagged_list, is_prebuilt) VALUES (?,?,?,?,?)",
                     (wid, uid, name, flagged, prebuilt))
    for i, (wid, sym) in enumerate([("w1", "NVDA"), ("w2", "nvda"), ("w3", "AMD"), ("w4", "NVDA"), ("w5", "NVDA")]):
        conn.execute("INSERT INTO watchlist_items (id, watchlist_id, sym) VALUES (?,?,?)", (f"i{i}", wid, sym))
    conn.commit()
    conn.close()


@pytest.fixture
def journal(monkeypatch):
    from api.services.journal_two import positions, trades
    pos = {"u1": [
        {"symbol": "NVDA", "side": "Long", "shares": 10, "entryPrice": 100.0, "entryDate": "2026-12-01"},
        {"symbol": "NVDA", "side": "Long", "shares": 30, "entryPrice": 120.0, "entryDate": "2026-11-20T14:00:00"},
        {"symbol": "AMD", "side": "Long", "shares": 5, "entryPrice": 90.0, "entryDate": "2026-12-02"},
    ]}
    tr = {"u1": [
        {"symbol": "NVDA", "side": "Long", "shares": 10, "exitDate": "2026-10-01", "pnlDollar": 50, "pnlDollarNet": 48, "pnlPercent": 4.0, "result": "Win"},
        {"symbol": "NVDA", "side": "Long", "shares": 10, "exitDate": "2026-12-10", "pnlDollar": -20, "pnlDollarNet": None, "pnlPercent": -2.0, "result": "Loss"},
        {"symbol": "NVDA", "side": "Short", "shares": 5, "exitDate": "2026-11-01", "pnlDollar": 30, "pnlPercent": 3.0, "result": "Win"},
        {"symbol": "NVDA", "side": "Long", "shares": 5, "exitDate": "2026-09-01", "pnlDollar": 1, "pnlPercent": 0.1, "result": "Win"},
        {"symbol": "NVDA", "side": "Long", "shares": 5, "exitDate": None, "pnlDollar": None},
    ]}
    monkeypatch.setattr(positions, "list_open_positions", lambda uid, *a, **k: pos.get(uid, []))
    seen = {}

    def fake_trades(uid, *a, spec=None, **k):
        seen["spec"] = spec
        rows = [t for t in tr.get(uid, []) if t["symbol"] == spec.symbol]
        return rows, len(rows)
    monkeypatch.setattr(trades, "list_trades_for_user", fake_trades)
    return seen


@pytest.fixture
def uct(monkeypatch):
    monkeypatch.setattr(ctx, "on_uct20", lambda s: s == "NVDA")
    monkeypatch.setattr(ctx, "wire_today", lambda s: {"date": "2026-12-23", "mentions": 2} if s == "NVDA" else None)
    monkeypatch.setattr(ctx, "scanner_hits", lambda s: {"market_date": "2026-12-23", "setups": [{"key": "remount", "label": "Remount"}]})
    monkeypatch.setattr(ctx, "next_earnings", lambda s: {"date": "2027-02-25", "timing": "amc"})
    monkeypatch.setattr(ctx, "rs_rank", lambda s: 97)


def client_as(user):
    app = FastAPI()
    app.include_router(router_mod.router)
    app.dependency_overrides[get_current_user_with_plan] = lambda: dict(user)
    return TestClient(app)


PAID = {"id": "u1", "email": "u1@local.test", "plan": "pro", "role": "member"}
FREE = {"id": "u1", "email": "u1@local.test", "plan": "free", "role": "member"}


def test_a_paid_member_gets_their_own_context_and_the_uct_layer(db, journal, uct):
    r = client_as(PAID).get("/api/me/ticker-context/nvda")
    assert r.status_code == 200 and "no-store" in r.headers["cache-control"]
    body = r.json()
    assert body["sym"] == "NVDA" and body["failed"] == []
    # own lists only, Flagged first; never another member's, never the admin's prebuilt Russell 2000
    assert [l["name"] for l in body["lists"]] == ["Flagged", "Swing ideas"]
    assert body["lists"][0]["flagged"] is True
    # every open lot as one: 40 shares at the share-weighted 115, from the first entry day
    assert body["position"] == {"side": "Long", "shares": 40, "avg_cost": 115.0, "opened": "2026-11-20", "lots": 2}
    # closed trades only, newest exit first, at most three; the net P&L when there is one
    assert [t["exit_date"] for t in body["trades"]] == ["2026-12-10", "2026-11-01", "2026-10-01"]
    assert [t["pnl"] for t in body["trades"]] == [-20, 30, 48]
    assert journal["spec"].symbol == "NVDA" and journal["spec"].symbol_exact is True
    assert body["uct"] == {"uct20": True, "wire": {"date": "2026-12-23", "mentions": 2},
                           "scanner": {"market_date": "2026-12-23", "setups": [{"key": "remount", "label": "Remount"}]},
                           "earnings": {"date": "2027-02-25", "timing": "amc"}, "rs": 97}


def test_a_free_member_gets_their_own_data_and_NO_uct_layer(db, journal, uct):
    body = client_as(FREE).get("/api/me/ticker-context/NVDA").json()
    assert body["uct"] is None
    assert [l["name"] for l in body["lists"]] == ["Flagged", "Swing ideas"]


def test_another_member_sees_only_theirs(db, journal, uct):
    body = client_as({**PAID, "id": "u2"}).get("/api/me/ticker-context/NVDA").json()
    assert [l["name"] for l in body["lists"]] == ["Their list"]
    assert body["position"] is None and body["trades"] == []


def test_a_failed_part_is_absent_and_named_never_an_error(db, journal, uct, monkeypatch):
    def boom(*a, **k):
        raise RuntimeError("disk")
    monkeypatch.setattr(ctx, "rs_rank", boom)
    monkeypatch.setattr(ctx, "member_position", boom)
    body = client_as(PAID).get("/api/me/ticker-context/NVDA").json()
    assert body["failed"] == ["position", "rs"]
    assert body["position"] is None and body["uct"]["rs"] is None
    assert body["lists"] and body["trades"] and body["uct"]["uct20"] is True


def test_not_a_ticker_is_refused(db):
    assert client_as(PAID).get("/api/me/ticker-context/%3Cscript%3E").status_code == 400


def test_the_uct_readers_over_their_real_sources(monkeypatch):
    from api.services import engine, ticker_history
    monkeypatch.setattr(engine, "get_leadership", lambda: [{"sym": "NVDA"}, {"ticker": "amd"}])
    assert ctx.on_uct20("AMD") and not ctx.on_uct20("TSLA")
    monkeypatch.setattr(engine, "get_candidates", lambda: {"market_date": "2026-12-23", "candidates": {
        "pullback_ma": [{"ticker": "NVDA"}], "gapper_news": [{"sym": "nvda"}], "remount": [{"ticker": "AMD"}]}})
    assert [h["label"] for h in ctx.scanner_hits("NVDA")["setups"]] == ["Pullback to MA", "Gapper on news"]
    assert ctx.scanner_hits("TSLA") is None
    monkeypatch.setattr(ticker_history, "_archived_wire_doc", lambda ymd: ("NVDA led the tape. NVDA again.", (), "") if ymd == "2026-12-23" else None)
    assert ctx.wire_today("NVDA", today=date(2026, 12, 23))["mentions"] == 2
    assert ctx.wire_today("AMD", today=date(2026, 12, 23)) is None
    assert ctx.wire_today("NVDA", today=date(2026, 12, 22)) is None


def test_earnings_reads_caches_only_and_never_a_past_date(monkeypatch):
    from api.services.cache import cache
    from api.services import earnings_calendar_estimates as est
    monkeypatch.setattr(cache, "get", lambda k: {"date": "2027-02-25", "timing": "amc"} if k == "calendar_next_report_NVDA" else None)
    monkeypatch.setattr(est, "next_report", lambda sym, today=None: {"date": "2027-03-01"} if sym == "AMD" else None)
    assert ctx.next_earnings("NVDA", today=date(2026, 12, 23)) == {"date": "2027-02-25", "timing": "amc"}
    assert ctx.next_earnings("AMD", today=date(2026, 12, 23)) == {"date": "2027-03-01", "timing": None}
    assert ctx.next_earnings("NVDA", today=date(2027, 3, 1)) is None


def test_the_admin_who_seeded_the_prebuilt_lists_never_sees_them_as_their_own(db, journal, uct):
    # the prebuilt community lists (Russell 2000, ...) are rows OWNED by the admin account that seeded them
    body = client_as({**PAID, "id": "admin", "role": "admin"}).get("/api/me/ticker-context/NVDA").json()
    assert body["lists"] == []
