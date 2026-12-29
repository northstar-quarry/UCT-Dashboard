"""An alert on a sloped line stands where the chart draws the line: counted in candles, not in hours (2026-12-29).

⚰️ The level was worked out in plain clock time, and a night, a weekend or a holiday has no candles: a five-minute line
through 100 at 2 PM and 104 at 3:55 PM is drawn at 104.17 the next morning at 9:30, and its alert stood at 140.

  C  the count itself: against rows spelled out candle by candle, and against tests/fixtures/alert_candles.json, whose
     prices the drawn line is held to as well (app/src/components/StockChart.alertCandles.test.jsx)
  K  the check: the switch off changes nothing; a changed rule never sets an alert off, in either direction
  M  what a page may say of a line's chart, and that it never moves the alert
"""
import json
import logging
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

import api.routers.watchlist_alerts as router_mod
from api.middleware.auth_middleware import get_current_user
from api.services import auth_db, candle_count as cc
from api.services import watchlist_alert_service as wls
from api.services.alert_taxonomy import price_level as pl
from api.services.alert_taxonomy import price_level_projection as proj

ET = ZoneInfo("America/New_York")
CASES = json.loads((Path(__file__).parent / "fixtures" / "alert_candles.json").read_text(encoding="utf-8"))["cases"]


def at(*ymdhm):
    return datetime(*ymdhm, tzinfo=ET).timestamp()


def rows_of(case):
    """The case's candles, as the server gets their times: a day is 16:00 UTC (``toUtcSec`` in drawingAlertAnchors.js)."""
    if "days" in case:
        return [t + i * case["step"] for t, n in case["days"] for i in range(n)]
    return [datetime.fromisoformat(d).replace(hour=16, tzinfo=timezone.utc).timestamp() for d in case["rows"]]


# ── the count ───────────────────────────────────────────────────────────────

@pytest.mark.parametrize("case", CASES, ids=[c["name"] for c in CASES])
@pytest.mark.parametrize("told", [True, False], ids=["the page said how many candles lie between", "counted here"])
def test_C1_the_level_is_the_price_of_the_drawn_line(case, told):
    rows = rows_of(case)
    level = cc.level(rows[case["from"]], case["p1"], rows[case["to"]], case["p2"], case["now"], case["clock"],
                     case["to"] - case["from"] if told else None)
    assert level == pytest.approx(case["price"], abs=1e-5)


def test_C2_CONTROL_the_old_rule_misses_them():
    off = [abs(wls._alert_level_now({"alert_type": "trendline", "target_price": 0, "anchor_t1": r[c["from"]], "anchor_p1": c["p1"],
                                     "anchor_t2": r[c["to"]], "anchor_p2": c["p2"]}, c["now"]) - c["price"])
           for c in CASES for r in [rows_of(c)]]
    assert min(off) > 0.2, off


#: Wed 25 to Mon 30 November 2026: Thanksgiving, a half day, a weekend. Then the clock change of 8 March 2026.
SPANS = {"5:rth": (5, "9:30", {date(2026, 11, 27): "13:00"}, "16:00"), "60:rth": (60, "9:30", {date(2026, 11, 27): "13:00"}, "16:00"),
         "30:rth": (30, "9:30", {date(2026, 11, 27): "13:00"}, "16:00"), "1:rth": (1, "9:30", {date(2026, 11, 27): "13:00"}, "16:00"),
         "15:ext": (15, "4:00", {}, "20:00"), "60:ext": (60, "4:00", {}, "20:00")}


@pytest.mark.parametrize("clock", list(SPANS))
@pytest.mark.parametrize("days", [[date(2026, 11, d) for d in (24, 25, 27, 30)] + [date(2026, 12, 1)],
                                  [date(2026, 3, d) for d in (5, 6, 9, 10)]], ids=["Thanksgiving", "the clocks go forward"])
def test_C3_candle_by_candle(clock, days):
    step, first, half, last = SPANS[clock]
    hm = lambda s: tuple(int(x) for x in s.split(":"))
    drawn = []
    for d in days:
        t = datetime(d.year, d.month, d.day, *hm(first), tzinfo=ET)
        while t < datetime(d.year, d.month, d.day, *hm(half.get(d, last)), tzinfo=ET):
            drawn.append(t.timestamp())
            t += timedelta(minutes=step)
    zero = cc.candle_at(drawn[0], clock)
    assert [cc.candle_at(t, clock) - zero for t in drawn] == list(range(len(drawn)))
    # ...and all the time in between belongs to the candle before it, nights, weekend and holiday included
    for i, (a, b) in enumerate(zip(drawn, drawn[1:])):
        for t in (a + 1, (a + b) / 2, b - 1):
            assert cc.candle_at(t, clock) - zero == i


def test_C4_days_weeks_months_and_coins():
    n = lambda clock, *a: cc.candle_at(at(*a), clock)
    assert n("D:rth", 2026, 11, 30, 9, 30) - n("D:rth", 2026, 11, 25, 12, 0) == 2      # (26 is Thanksgiving, 28 and 29 a weekend)
    assert n("D:rth", 2026, 11, 30, 9, 29) == n("D:rth", 2026, 11, 27, 12, 0)
    assert n("W:rth", 2026, 11, 30, 9, 30) - n("W:rth", 2026, 11, 27, 12, 0) == 1
    assert n("W:rth", 2026, 11, 29, 12, 0) == n("W:rth", 2026, 11, 27, 12, 0)
    assert n("M:rth", 2026, 12, 1, 9, 30) - n("M:rth", 2026, 11, 30, 12, 0) == 1
    assert n("M:rth", 2027, 1, 1, 12, 0) == n("M:rth", 2026, 12, 31, 12, 0)             # (New Year's Day has no candle)
    assert cc.candle_at(at(2026, 11, 29, 12, 0), "D:all") - cc.candle_at(at(2026, 11, 27, 12, 0), "D:all") == 2
    assert cc.candle_at(at(2026, 11, 29, 12, 0), "15:all") - cc.candle_at(at(2026, 11, 28, 12, 0), "15:all") == 96


def test_C5_a_clock_or_a_count_that_is_none():
    for bad in (None, "", "5", "5:", ":rth", "7:rth", "5:night", 5, "D:rth:x", {"a": 1}):
        assert cc.clock_of(bad) is None
        assert cc.level(0, 100.0, 1000, 110.0, 500, bad) == pytest.approx(105.0)
    for bad in (None, 0, True, float("nan"), float("inf"), "7", cc.MAX_BARS + 1):
        assert cc.bars_of(bad) is None
    # both ends on one candle: no slope in candles, so clock time
    t = at(2026, 11, 17, 10, 0)
    assert cc.level(t, 100.0, t + 60, 101.0, t + 120, "5:rth") == pytest.approx(102.0)


# ── the check ───────────────────────────────────────────────────────────────

NIGHT = next(c for c in CASES if c["name"] == "over a night, a minute after the open")      # drawn at 104.17
T1, T2 = rows_of(NIGHT)[NIGHT["from"]], rows_of(NIGHT)[NIGHT["to"]]
LINE = dict(alert_type="trendline", anchors=(int(T1), 100.0, int(T2), 104.0))
MARK = dict(candle_clock="5:rth", anchor_bars=23)


@pytest.fixture
def db(tmp_path, monkeypatch):
    path = tmp_path / "auth.db"
    monkeypatch.setenv("AUTH_DB_PATH", str(path))
    monkeypatch.setattr(auth_db, "_DB_PATH", str(path))
    monkeypatch.delenv("ALERT_CANDLE_COUNT", raising=False)
    auth_db.init_db()
    conn = auth_db.get_connection()
    for uid in ("u1", "u2"):
        conn.execute("INSERT INTO users (id, email, password_hash) VALUES (?,?,?)", (uid, f"{uid}@local.test", "x"))
    conn.commit()
    conn.close()
    monkeypatch.setattr(wls.time, "time", lambda: float(NIGHT["now"]))
    monkeypatch.setattr(wls, "_deliver_alert", lambda alert, price, **kw: {"claimed": True, "channels": {}, "channels_ok": 1,
                                                                          "channels_failed": 0, "errors": {}})
    return path


@pytest.fixture
def switch(monkeypatch):
    return lambda on: monkeypatch.setenv("ALERT_CANDLE_COUNT", "1" if on else "0")


def row(aid):
    conn = auth_db.get_connection()
    try:
        return dict(conn.execute("SELECT * FROM watchlist_alerts WHERE id = ?", (aid,)).fetchone())
    finally:
        conn.close()


def check(price, sym="AAA"):
    return [a["id"] for a in wls.check_alerts_against_prices({sym: price})]


OLD = 100 + 4 * (NIGHT["now"] - T1) / (T2 - T1)      # the clock-time level that morning, about 140


def test_K1_off_nothing_changes(db):
    a = wls.create_alert("u1", "AAA", 104.0, "above", drawing_id="d", **LINE, **MARK)
    before = row(a["id"])
    assert check(110.0) == [] and row(a["id"]) == before
    assert "level_now" not in wls.list_user_alerts("u1")[0]
    assert check(OLD + 0.01) == [a["id"]]


def test_K2_on_it_goes_off_at_the_drawn_line(db, switch):
    switch(True)
    a = wls.create_alert("u1", "AAA", 104.0, "above", drawing_id="d", **LINE, **MARK)
    assert wls.list_user_alerts("u1")[0]["level_now"] == pytest.approx(NIGHT["price"], abs=1e-5)
    assert check(104.1) == []
    assert check(104.2) == [a["id"]]


def test_K3_an_alert_that_names_no_chart_keeps_the_old_rule(db, switch):
    switch(True)
    a = wls.create_alert("u1", "AAA", 104.0, "above", **LINE)
    assert "level_now" not in wls.list_user_alerts("u1")[0]
    assert check(OLD - 0.01) == []
    assert check(OLD + 0.01) == [a["id"]]


def test_K4_switched_on_with_the_price_past_the_drawn_line_it_waits_and_then_works(db, switch, caplog):
    a = wls.create_alert("u1", "AAA", 104.0, "above", drawing_id="d", **LINE, **MARK)
    quiet = wls.create_alert("u2", "AAA", 104.0, "above", **LINE)                     # (no chart named: no part of it)
    switch(True)
    with caplog.at_level(logging.INFO):
        assert check(120.0) == [], "past the drawn line only because the rule changed"
    said = [r.getMessage() for r in caplog.records if "[alert-candles]" in r.getMessage()]
    assert len(said) == 1 and "changed for 1 alert(s)" in said[0] and "1 would have gone off" in said[0]
    assert not any(x in said[0] for x in ("AAA", "u1", a["id"], "local.test")), "numbers only"
    assert row(a["id"])["level_rule"] == 1 and row(a["id"])["is_active"] == 1
    caplog.clear()
    with caplog.at_level(logging.INFO):
        assert check(121.0) == [], "still past it"
        assert not [r for r in caplog.records if "[alert-candles]" in r.getMessage()], "said once"
    assert check(103.0) == [], "back on the other side: set again"
    assert check(104.2) == [a["id"]]
    assert row(quiet["id"])["level_rule"] in (None, 0)


def test_K5_a_below_alert_and_switching_off_again(db, switch):
    switch(True)
    a = wls.create_alert("u1", "AAA", 104.0, "below", drawing_id="d", **LINE, **MARK)
    assert check(120.0) == []
    switch(False)                                         # (the old rule puts the level at 140: 120 is below it at once)
    assert check(120.0) == [] and row(a["id"])["level_rule"] == 0
    assert check(119.0) == []
    assert check(OLD + 1) == []
    assert check(120.0) == [a["id"]]


def test_K6_past_its_level_under_both_rules_it_goes_off_at_once(db, switch):
    a = wls.create_alert("u1", "AAA", 104.0, "above", drawing_id="d", **LINE, **MARK)
    switch(True)
    assert check(OLD + 5) == [a["id"]]


def test_K7_an_every_time_alert_keeps_its_chart_when_it_is_set_again(db, switch):
    switch(True)
    a = wls.create_alert("u1", "AAA", 104.0, "above", drawing_id="d", repeat=True, **LINE, **MARK)
    assert check(104.2) == [a["id"]]
    again = [r for r in wls.list_user_alerts("u1") if r["id"] != a["id"]]
    assert [(r["candle_clock"], r["anchor_bars"], r["level_rule"], r["wait_reset"]) for r in again] == [("5:rth", 23, 1, 1)]


def test_K8_the_second_checker_agrees(db, switch):
    aid = wls.create_alert("u1", "AAA", 104.0, "above", drawing_id="d", **LINE, **MARK)["id"]
    for on in (False, True):
        switch(on)
        r = row(aid)
        params = {"level_kind": "trendline", "target_price": r["target_price"],
                  **{k: r[k] for k in ("anchor_t1", "anchor_p1", "anchor_t2", "anchor_p2")},
                  **({"candle_clock": r["candle_clock"], "anchor_bars": r["anchor_bars"]} if cc.on() else {})}
        assert pl.level_at(params, NIGHT["now"]) == wls._alert_level_now(r, NIGHT["now"])


def test_K9_its_rows_name_the_chart_only_while_the_switch_is_on(db, switch):
    aid = wls.create_alert("u1", "AAA", 104.0, "above", drawing_id="d", **LINE, **MARK)["id"]
    conn = auth_db.get_connection()
    conn.execute("UPDATE users SET role = 'admin' WHERE id = 'u1'")
    conn.commit()
    conn.close()
    proj._rollout.ensure_s7_dark_seeded()
    mine = lambda: next(p for p in proj.project_admin_alerts() if p["legacy_id"] == aid)
    assert "candle_clock" not in mine()
    plain = proj._anchor_fingerprint(mine())
    switch(True)
    assert (mine()["candle_clock"], mine()["anchor_bars"]) == ("5:rth", 23)
    assert proj._anchor_fingerprint(mine()) != plain, "a check armed under the old rule is replaced"


# ── what a page may say ─────────────────────────────────────────────────────

@pytest.fixture
def client(db):
    app = FastAPI()
    app.include_router(router_mod.router)
    app.dependency_overrides[get_current_user] = lambda: {"id": "u1", "role": "admin"}
    return TestClient(app)


BODY = {"alert_type": "trendline", "target_price": 104.0, "anchor_t1": int(T1), "anchor_p1": 100.0, "anchor_t2": int(T2), "anchor_p2": 104.0}


def test_M1_an_alert_set_on_a_chart_names_it(client):
    r = client.post("/api/watchlist-alerts", json={"sym": "AAA", "direction": "above", "drawing_id": "d", **BODY, **MARK})
    assert r.status_code == 200, r.text
    assert (r.json()["candle_clock"], r.json()["anchor_bars"]) == ("5:rth", 23)
    assert row(r.json()["id"])["candle_clock"] == "5:rth"


@pytest.mark.parametrize("sym,said,kept", [("AAA", "5:all", None), ("AAA", "9:rth", None), ("BTCUSD", "5:rth", None), ("BTCUSD", "5:all", "5:all")])
def test_M2_a_chart_the_server_has_no_hours_for(client, sym, said, kept):
    r = client.post("/api/watchlist-alerts", json={"sym": sym, "direction": "above", **BODY, "candle_clock": said, "anchor_bars": 23})
    assert r.status_code == 200, r.text
    assert r.json()["candle_clock"] == kept


def test_M3_named_later_once_and_nothing_else_of_the_alert_moves(client):
    aid = wls.create_alert("u1", "AAA", 104.0, "above", drawing_id="d", **LINE)["id"]
    before = row(aid)
    say = lambda **kw: client.patch("/api/watchlist-alerts/bound/d", json={**BODY, "target_price": 999.0, "anchor_p2": 999.0, **MARK, "mark_only": True, **kw})
    assert say().status_code == 200
    assert row(aid) == {**before, "candle_clock": "5:rth", "anchor_bars": 23}
    say(candle_clock="60:ext", anchor_bars=2)
    assert row(aid) == {**before, "candle_clock": "5:rth", "anchor_bars": 23}, "the first chart's word stands"


def test_M4_named_with_the_switch_on_it_does_not_go_off_by_that(client, switch):
    switch(True)
    aid = wls.create_alert("u1", "AAA", 104.0, "above", drawing_id="d", **LINE)["id"]
    assert check(120.0) == []
    client.patch("/api/watchlist-alerts/bound/d", json={**BODY, **MARK, "mark_only": True})
    assert check(120.0) == [] and row(aid)["wait_reset"] == 1


def test_M5_a_moved_line_carries_its_chart_and_can_go_off_at_once(client, switch):
    switch(True)
    aid = wls.create_alert("u1", "AAA", 104.0, "above", drawing_id="d", **LINE)["id"]
    client.patch("/api/watchlist-alerts/bound/d", json={**BODY, "anchor_p2": 103.0, "target_price": 103.0, **MARK})
    assert (row(aid)["candle_clock"], row(aid)["level_rule"], row(aid)["anchor_p2"]) == ("5:rth", 1, 103.0)
    assert check(104.0) == [aid]


def test_M6_only_the_members_own_and_only_sloped_ones(client):
    theirs = wls.create_alert("u2", "AAA", 104.0, "above", drawing_id="d", **LINE)["id"]
    flat = wls.create_alert("u1", "AAA", 104.0, "above", alert_type="line", drawing_id="d")["id"]
    client.patch("/api/watchlist-alerts/bound/d", json={**BODY, **MARK, "mark_only": True})
    assert row(theirs)["candle_clock"] is None and row(flat)["candle_clock"] is None
