"""A journal board loads every widget in one batch (`run.run_plans_batch(lane="board")`,
`POST /api/j2/widget-definitions/board`).

The rule that matters: a card in a board batch answers exactly what its own `run_plan` would.
"""
from __future__ import annotations

import json
import threading
from datetime import datetime, timezone

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

import api.routers.notebook_widget_definitions as wdr
from api.middleware.auth_middleware import get_current_user, get_current_user_with_plan
from api.services.journal_two import notebook_widgets as nw
from api.services.journal_two.widget_engine import plan as wplan
from api.services.journal_two.widget_engine import run
from api.services.journal_two.widget_engine import sources as wsources
from tests.test_widget_sources import (  # noqa: F401 -- `conn` is a fixture used by name
    UID, add_account, add_trade, conn, raw_plan,
)

NOW = datetime(2026, 10, 24, 15, 30, tzinfo=timezone.utc)
PAID = {"id": UID, "email": "paid@example.test", "role": "member", "plan": "pro"}
BASE = "/api/j2/widget-definitions"
#: Keys that say WHEN or HOW a payload was built, not what it answers.
_VOLATILE = ("asOf", "generatedAt", "cached", "ranAt")


@pytest.fixture(autouse=True)
def _fresh(monkeypatch):
    from api.limiter import limiter
    limiter.reset()
    monkeypatch.setattr(nw, "_POOL", nw.BoundedPool(nw.WIDGET_POOL_WORKERS, "nb-board-test",
                                                    reserve=nw.WIDGET_POOL_RESERVE))
    run._reset_state()
    monkeypatch.setenv("NOTEBOOK_WIDGETS_W8_ENABLED", "1")
    yield
    run._reset_state()
    limiter.reset()


@pytest.fixture
def book(conn):
    """Twelve trades (over the sample threshold), each a different power of two."""
    acct = add_account(conn, UID, "Swing")
    for i in range(12):
        add_trade(conn, UID, day=f"2026-10-{10 + i:02d}", pnl=float(2 ** i),
                  symbol=("NVDA", "AMD", "TSLA")[i % 3], side=("Long", "Short")[i % 2],
                  setup=("Flag", "VCP", None)[i % 3], account=acct if i % 4 == 0 else None,
                  mistakes=["chased"] if i % 5 == 0 else None)
    return acct


def _p(**kw):
    return raw_plan(range={"token": "last_30d"}, **kw)


def _strip(payload: dict) -> dict:
    return {k: v for k, v in payload.items() if k not in _VOLATILE}


def _board(cards, extras=None):
    return run.run_plans_batch(UID, cards, now=NOW, lane="board", extras=extras)["cards"]


def _cases(acct):
    by_setup = _p(split={"by": "setup"}, view={"type": "bar"})
    return [
        ("plain", _p(), {}),
        ("win", _p(measures=("win_rate", "trades")), {}),
        ("split", by_setup, {}),
        ("ranged", _p(), {"range": {"token": "last_7d"}}),
        ("acct", _p(), {"accountId": acct}),
        ("scoped", _p(), {"scope": {"sides": ["Short"], "symbol": "AMD"}}),
        ("tagged", by_setup, {"scope": {"mistakes": ["chased"]}}),
        ("own", _p(filters=[{"field": "setup", "op": "in", "values": ["Flag"], "overridable": True}]),
         {"filter": ["VCP"]}),
        ("days", raw_plan(source="trading_days", measures=("avg_day_pnl",),
                          range={"token": "last_30d"}), {"scope": {"sides": ["Short"]}}),
        ("open", raw_plan(source="open_positions", measures=("open_positions",)), {}),
        ("cmp", _p(compare={"mode": "previous"}, view={"type": "compare"}), {}),
        ("list", _p(view={"type": "list"}), {"scope": {"setups": ["Flag"]}}),
        # a source that always reads the member's own rows takes the batch's other branch
        ("opts", raw_plan(source="options_strategies", measures=("strategies",)),
         {"range": {"token": "last_7d"}}),
    ]


def test_every_card_answers_what_its_own_run_would(book):
    cases = _cases(book)
    assert len(cases) > run.MAX_EXAMPLES                        # past the example batch's limit
    out = _board([(k, p) for k, p, _s in cases], {k: {"settings": s} for k, _p2, s in cases})
    assert [c["key"] for c in out] == [k for k, _p2, _s in cases]
    for (key, plan, settings), card in zip(cases, out):
        assert "payload" in card, (key, card)
        run._reset_state()
        alone = run.run_plan(UID, plan, settings, lane="run", now=NOW)
        assert _strip(card["payload"]) == _strip(alone), key


def test_the_cards_are_not_all_the_same_answer(book):
    """Control for the parity test: the settings really change what a card answers."""
    out = _board([("a", _p()), ("b", _p()), ("c", _p())],
                 {"b": {"settings": {"scope": {"sides": ["Short"]}}},
                  "c": {"settings": {"accountId": book}}})
    values = [c["payload"]["value"]["v1"] for c in out]
    assert len(set(values)) == 3 and values[0] == float(2 ** 12 - 1)
    assert out[1]["payload"]["scope"] == {"sides": ["Short"]} and "scope" not in out[0]["payload"]
    assert out[2]["payload"]["accountId"] == book


def test_one_scan_per_source_and_account_however_many_cards(book, monkeypatch):
    calls = []
    real = wsources.scan

    def counting(conn_, plan, *a, **kw):
        calls.append(plan["source"])
        return real(conn_, plan, *a, **kw)

    monkeypatch.setattr(wsources, "scan", counting)
    cards = [(f"k{i}", _p(measures=(m,))) for i, m in enumerate(
        ("net_pnl", "win_rate", "trades", "profit_factor", "expectancy", "avg_win", "avg_loss",
         "best_trade", "worst_trade", "fees"))]
    out = _board(cards, {"k3": {"settings": {"scope": {"sides": ["Long"]}}}})
    assert all("payload" in c for c in out)
    assert calls == ["closed_trades"]


def test_a_bad_card_answers_its_own_sentence_and_the_rest_still_run(book):
    out = _board([("ok", _p()), ("bad", {"v": 1, "source": "nope", "measures": []}),
                  ("badset", _p())], {"badset": {"settings": {"scope": "NVDA"}}})
    assert "payload" in out[0]
    assert out[1]["code"] == run.BATCH_CARD_CODE and out[1]["message"]
    assert out[2]["code"] == run.BATCH_CARD_CODE


def test_a_card_whose_settings_do_not_fit_its_plan_fails_alone(book):
    """A board's range reaches every widget. One that cannot take it (a comparison with the period
    before, asked for all time) answers its own sentence; it never takes the board down."""
    compare = _p(view={"type": "compare"}, compare={"mode": "previous"})
    extras = {k: {"settings": {"range": {"token": "all"}}} for k in ("cmp", "plain")}
    out = _board([("cmp", compare), ("plain", _p())], extras)
    assert out[0] == {"key": "cmp", "code": run.BATCH_CARD_CODE, "message": wplan.S_NO_EARLIER}
    assert out[1]["key"] == "plain" and "payload" in out[1]
    alone = _board([("cmp", compare)], extras)
    assert alone == [out[0]]


def test_the_board_holds_forty_cards_and_refuses_the_forty_first(book):
    cards = [(f"k{i}", _p()) for i in range(run.BOARD_MAX_CARDS)]
    assert len(_board(cards)) == 40
    with pytest.raises(wplan.PlanError) as e:
        _board(cards + [("one-more", _p())])
    assert e.value.sentence == run.S_TOO_MANY_BOARD_CARDS
    with pytest.raises(wplan.PlanError):                       # control: the example lane keeps its 8
        run.run_plans_batch(UID, cards[:9], now=NOW)


def test_a_board_waits_for_a_slot_instead_of_refusing(book, monkeypatch):
    monkeypatch.setattr(run, "BOARD_WAIT_S", 3.0)
    held = [run.admit(UID, "run"), run.admit(UID, "run")]       # the member's two slots
    for h in held:
        h.__enter__()
    threading.Timer(0.3, lambda: [h.__exit__(None, None, None) for h in held]).start()
    assert "payload" in _board([("a", _p())])[0]


def test_a_board_still_answers_busy_when_no_slot_frees(book, monkeypatch):
    monkeypatch.setattr(run, "BOARD_WAIT_S", 0.2)
    with run.admit(UID, "run"), run.admit(UID, "run"):
        with pytest.raises(run.EngineBusy):
            _board([("a", _p())])


def test_a_board_does_not_take_a_preview_slot(book):
    with run.admit("x", "preview"), run.admit("y", "example"):  # both preview slots held
        assert "payload" in _board([("a", _p())])[0]


# -- the route ------------------------------------------------------------------------------------

def _client():
    app = FastAPI()
    app.include_router(wdr.router)
    app.dependency_overrides[get_current_user] = lambda: dict(PAID)
    app.dependency_overrides[get_current_user_with_plan] = lambda: dict(PAID)
    return TestClient(app)


def _today() -> str:
    return nw._today_et(datetime.now(timezone.utc)).isoformat()


def test_the_route_runs_a_board_and_isolates_a_card_it_cannot_resolve(conn):
    for i in range(6):
        add_trade(conn, UID, day=_today(), pnl=float(2 ** i), side=("Long", "Short")[i % 2])
    body = {"cards": [
        {"key": "all", "def": _p()},
        {"key": "short", "def": _p(), "settings": {"scope": {"sides": ["Short"]}}},
        {"key": "gone", "defId": "no-such-widget"},
    ]}
    r = _client().post(f"{BASE}/board", json=body)
    assert r.status_code == 200, r.text
    cards = r.json()["cards"]
    assert [c["key"] for c in cards] == ["all", "short", "gone"]
    assert cards[0]["payload"]["value"]["v1"] == 63
    assert cards[1]["payload"]["value"]["v1"] == 42
    assert cards[2]["code"] and cards[2]["message"] and "payload" not in cards[2]
    assert r.headers["cache-control"] == "no-store"


def test_a_boards_own_widget_is_not_called_a_saved_copy(conn):
    """A board sends its widget's plan: that IS the definition. Only a card that named a widget the
    server could not find, and fell back to the plan beside it, is running from a saved copy."""
    add_trade(conn, UID, day=_today(), pnl=5.0)
    r = _client().post(f"{BASE}/board", json={"cards": [
        {"key": "own", "def": _p()},
        {"key": "named", "defId": "no-such-widget", "def": _p()},
    ]})
    assert r.status_code == 200, r.text
    own, named = (c["payload"] for c in r.json()["cards"])
    assert wdr.S_FROZEN not in json.dumps(own)
    assert wdr.S_FROZEN in json.dumps(named)


def test_a_live_board_drill_is_not_called_a_saved_copy(conn):
    add_trade(conn, UID, day=_today(), pnl=5.0)
    c = _client()
    note = c.post(f"{BASE}/drill", json={"def": _p(), "cell": {}})
    live = c.post(f"{BASE}/drill", json={"def": _p(), "cell": {}, "live": True})
    named = c.post(f"{BASE}/drill", json={"def": _p(), "defId": "no-such-widget", "cell": {}, "live": True})
    assert note.status_code == live.status_code == named.status_code == 200, (note.text, live.text)
    assert note.json()["notice"] == wdr.S_FROZEN
    assert "notice" not in live.json()
    assert named.json()["notice"] == wdr.S_FROZEN
    assert live.json()["rows"] == note.json()["rows"] and live.json()["rows"]


@pytest.mark.parametrize("body", [
    {}, {"cards": "x"}, {"cards": [{"def": {}}]}, {"cards": [{"key": ""}]},
    {"cards": [{"key": "a", "def": {}}, {"key": "a", "def": {}}]},
    {"cards": [{"key": f"k{i}", "def": {}} for i in range(41)]},
])
def test_the_route_refuses_a_malformed_board(conn, body):
    assert _client().post(f"{BASE}/board", json=body).status_code == 400


def test_a_board_may_be_bigger_than_one_widgets_request_and_no_bigger_than_its_own_limit(conn):
    """A board names many widgets: its body is read up to BOARD_MAX_BODY, past the MAX_BODY every other route in
    the router keeps (the router has one body reader; the board hands it its own limit)."""
    pad = "x" * (wdr.MAX_BODY + 1024)
    ok = _client().post(f"{BASE}/board", json={"cards": [{"key": "a", "def": _p()}], "pad": pad})
    assert ok.status_code == 200, ok.text
    over = _client().post(f"{BASE}/board", json={"cards": [{"key": "a", "def": _p()}], "pad": "x" * (wdr.BOARD_MAX_BODY + 1)})
    assert over.status_code == 413
    # CONTROL: the same padding is refused by a route that keeps the smaller limit
    assert _client().post(f"{BASE}/ask", json={"q": "win rate", "pad": pad}).status_code == 413


def test_the_route_is_dark_without_the_wave_flag(conn, monkeypatch):
    monkeypatch.delenv("NOTEBOOK_WIDGETS_W8_ENABLED")
    assert _client().post(f"{BASE}/board", json={"cards": []}).status_code == 404


def test_the_route_refuses_a_free_member(conn):
    app = FastAPI()
    app.include_router(wdr.router)
    free = {**PAID, "plan": "free"}
    app.dependency_overrides[get_current_user] = lambda: dict(free)
    app.dependency_overrides[get_current_user_with_plan] = lambda: dict(free)
    assert TestClient(app).post(f"{BASE}/board", json={"cards": []}).status_code in (402, 403)
