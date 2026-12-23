"""POST /api/screener/scan/batch -- a Screener board's screens in one request.

A board draws several Results widgets, each with a screen of its own. Every spec runs through
exactly the path `/scan` uses: same `require_paid` gate, same user id source (the dependency,
never the body), same answer. One bad screen says so in its own slot.
"""
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.middleware.auth_middleware import get_current_user, get_current_user_with_plan
from api.routers import screener as screener_mod
from api.services.screener import query as scr_query
from api.services.screener import snapshot_db as db

PAID = {"id": "u1", "role": "member", "plan": "pro"}
FREE = {"id": "f1", "role": "member", "plan": "free"}
URL = "/api/screener/scan/batch"


def _client(user):
    app = FastAPI()
    app.include_router(screener_mod.router)
    # Override what the gate DEPENDS ON, never the gate itself.
    app.dependency_overrides[get_current_user] = lambda: dict(user)
    app.dependency_overrides[get_current_user_with_plan] = lambda: dict(user)
    return TestClient(app)


@pytest.fixture(autouse=True)
def snap(tmp_path, monkeypatch):
    monkeypatch.setenv("SCREENER_DB_PATH", str(tmp_path / "s.db"))
    db.init_db()
    db.upsert_rows([
        {"ticker": "AAA", "price": 100.0, "rsi14": 20.0, "security_type": "Stock", "snapshot_date": "2026-08-24"},
        {"ticker": "BBB", "price": 50.0, "rsi14": 80.0, "security_type": "ADR", "snapshot_date": "2026-08-24"},
        {"ticker": "QQQ", "price": 400.0, "rsi14": 60.0, "security_type": "ETF", "snapshot_date": "2026-08-24"},
        {"ticker": "GAP", "price": 10.0, "rsi14": None, "security_type": "Stock", "snapshot_date": "2026-08-23"},
    ])


SPECS = [
    {"filters": []},
    {"filters": [{"key": "price", "op": "gte", "min": 60}], "sort": {"key": "price", "dir": "asc"}},
    {"filters": [{"key": "security_type", "op": "in", "values": ["Stock", "ADR"]}], "columns": ["price", "rsi14"]},
    {"filters": [], "rank": {"criteria": [{"key": "rsi14"}], "top_n": 1}},
    {"filters": [], "page": 2, "page_size": 3, "sort": {"key": "price", "dir": "desc"}},
]
BAD = {"filters": [{"key": "not_a_filter", "op": "gte", "min": 1}]}


def test_the_batch_answers_exactly_what_each_scan_answers():
    """Sharing one connection and one overlay must change no answer."""
    c = _client(PAID)
    batch = c.post(URL, json={"specs": SPECS})
    assert batch.status_code == 200, batch.text
    single = [c.post("/api/screener/scan", json=s).json() for s in SPECS]
    assert batch.json()["scans"] == single
    # non-vacuity: the screens genuinely disagree with each other
    assert [[r["ticker"] for r in s["rows"]] for s in single][1] == ["AAA", "QQQ"]
    assert len({str([r["ticker"] for r in s["rows"]]) for s in single}) == len(SPECS)


def test_one_connection_and_one_overlay_decision_for_the_whole_board(monkeypatch):
    opened, decided = [], []
    real_connect, real_overlay = db.connect, scr_query._overlay
    monkeypatch.setattr(db, "connect", lambda *a, **k: opened.append(1) or real_connect(*a, **k))
    monkeypatch.setattr(scr_query, "_overlay", lambda c, user=None: decided.append(1) or real_overlay(c, user))
    out = scr_query.run_scan_batch(SPECS, user_id="u1")
    assert not [r for r in out if isinstance(r, Exception)], out
    assert opened == [1] and decided == [1]


def test_a_scan_on_its_own_still_opens_and_closes_its_own_connection(monkeypatch):
    opened = []
    real_connect = db.connect
    monkeypatch.setattr(db, "connect", lambda *a, **k: opened.append(1) or real_connect(*a, **k))
    assert scr_query.run_scan({}, user_id="u1")["total"] == 4
    assert opened == [1]


def test_one_bad_screen_says_so_and_empties_nobody_else():
    out = _client(PAID).post(URL, json={"specs": [SPECS[0], BAD, SPECS[1]]}).json()["scans"]
    assert out[0]["total"] == 4 and out[2]["total"] == 2
    # the same sentence `/scan` refuses it with
    assert out[1] == {"error": _client(PAID).post("/api/screener/scan", json=BAD).json()["detail"]}


def test_an_unexpected_failure_is_generic_to_the_member_and_logged_with_its_slot(monkeypatch, caplog):
    real = scr_query.run_scan

    def crash(spec, **kw):
        if spec.get("view") == "crash":
            raise RuntimeError("secret internal path /data/screener.db")
        return real(spec, **kw)
    monkeypatch.setattr(scr_query, "run_scan", crash)
    with caplog.at_level("ERROR"):
        r = _client(PAID).post(URL, json={"specs": [{"filters": []}, {"filters": [], "view": "crash"}]})
    out = r.json()["scans"]
    assert out[0]["total"] == 4 and out[1] == {"error": "scan failed"}
    assert "secret" not in r.text
    assert [x for x in caplog.records if "scan batch slot 1 failed" in x.getMessage()]


def test_an_unopenable_database_fails_every_slot_and_is_logged_once(monkeypatch, caplog):
    def refuse(*a, **k):
        raise RuntimeError("secret internal path")
    monkeypatch.setattr(db, "connect", refuse)
    with caplog.at_level("ERROR"):
        r = _client(PAID).post(URL, json={"specs": [{"filters": []}] * 3})
    assert r.json()["scans"] == [{"error": "scan failed"}] * 3
    assert len([x for x in caplog.records if "scan batch" in x.getMessage()]) == 1


def test_the_user_id_comes_from_the_dependency_not_the_body(monkeypatch):
    seen = []
    monkeypatch.setattr(scr_query, "run_scan_batch",
                        lambda specs, user_id=None, user=None: seen.append(user_id) or [ValueError("x") for _ in specs])
    _client(PAID).post(URL, json={"specs": [{"filters": []}], "user_id": "someone-else"})
    assert seen == ["u1"]


def test_a_page_longer_than_a_board_may_ask_for_is_refused_not_shortened():
    top = scr_query.SCAN_BATCH_ROWS
    out = _client(PAID).post(URL, json={"specs": [{"filters": [], "page_size": top + 1}, {"filters": [], "page_size": top}]}).json()["scans"]
    assert str(top) in out[0]["error"] and out[1]["total"] == 4


def test_the_page_never_asks_for_more_than_the_server_takes():
    import pathlib
    import re
    text = (pathlib.Path(__file__).parents[1] / "app/src/pages/screener/workspace/scanBatch.js").read_text(encoding="utf-8")
    assert int(re.search(r"export const BATCH_MAX = (\d+)", text).group(1)) == scr_query.SCAN_BATCH_MAX


def test_the_number_of_screens_is_bounded():
    c, most = _client(PAID), scr_query.SCAN_BATCH_MAX
    assert c.post(URL, json={"specs": [{"filters": []}] * most}).status_code == 200
    assert c.post(URL, json={"specs": [{"filters": []}] * (most + 1)}).status_code == 422
    assert c.post(URL, json={"specs": []}).status_code == 422


def test_a_free_member_is_refused_before_any_scan_runs(monkeypatch):
    calls = []
    monkeypatch.setattr(scr_query, "run_scan_batch", lambda *a, **k: calls.append(1) or [])
    assert _client(FREE).post(URL, json={"specs": [{"filters": []}]}).status_code == 402
    assert calls == []
