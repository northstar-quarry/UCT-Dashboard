"""An alert on a sloped line stands where the chart draws the line: counted in candles, not in hours (2026-12-29).

⚰️ The level was worked out in plain clock time, and a night, a weekend or a holiday has no candles: a five-minute line
through 100 at 2 PM and 104 at 3:55 PM is drawn at 104.17 the next morning at 9:30, and its alert stood at 140.

  C  the count itself: against rows spelled out candle by candle, and against tests/fixtures/alert_candles.json, whose
     prices the drawn line is held to as well (app/src/components/StockChart.alertCandles.test.jsx)
  K  the check: the switch off changes nothing (and says once a day what it would change); a changed rule never sets an
     alert off, in either direction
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
from api.services import price_alert_evaluator as ev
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
        return [t + i * step for t, n, step in case["days"] for i in range(n)]
    return [datetime.fromisoformat(d).replace(hour=16, tzinfo=timezone.utc).timestamp() for d in case["rows"]]


# ── the count ───────────────────────────────────────────────────────────────

@pytest.mark.parametrize("case", CASES, ids=[c["name"] for c in CASES])
def test_C1_the_level_is_the_price_of_the_drawn_line(case):
    rows = rows_of(case)
    level = cc.level(rows[case["from"]], case["p1"], rows[case["to"]], case["p2"], case["now"], case["mark"])
    assert level == pytest.approx(case["price"], abs=case.get("within", 1e-5))


def test_C2_CONTROL_the_old_rule_misses_every_intraday_line_that_has_seen_a_night():
    old = lambda c, r: wls._alert_level_now({"alert_type": "trendline", "target_price": 0, "anchor_t1": r[c["from"]], "anchor_p1": c["p1"],
                                             "anchor_t2": r[c["to"]], "anchor_p2": c["p2"]}, c["now"])
    seen = [c for c in CASES if "days" in c and not c["chart"].endswith(":all") and c["to"] <= c["made"] and c["now"] - rows_of(c)[c["to"]] > 12 * 3600]
    off = {c["name"]: abs(old(c, rows_of(c)) - c["price"]) for c in seen}
    assert len(off) >= 8 and min(off.values()) > 1, off


#: Wed 25 to Mon 30 November 2026: Thanksgiving, a half day, a weekend. Then the clock change of 8 March 2026.
HALF = {date(2026, 11, 27): "13:00"}
SPANS = {"5:rth": ("9:30", HALF, "16:00"), "60:rth": ("9:30", HALF, "16:00"), "30:rth": ("9:30", HALF, "16:00"), "1:rth": ("9:30", HALF, "16:00"),
         "45:rth": ("9:30", HALF, "16:00"), "240:rth": ("9:30", HALF, "16:00"),
         "5:ext": ("4:00", {}, "20:00"), "15:ext": ("4:00", {}, "20:00"), "60:ext": ("4:00", {}, "20:00"), "240:ext": ("4:00", {}, "20:00"), "45:ext": ("4:00", {}, "20:00")}
THANKS = [date(2026, 11, d) for d in (24, 25, 27, 30)] + [date(2026, 12, 1)]


def drawn_on(chart, days):
    first, half, last = SPANS[chart]
    hm = lambda s: tuple(int(x) for x in s.split(":"))
    out = []
    for d in days:
        t = datetime(d.year, d.month, d.day, *hm(first), tzinfo=ET)
        while t < datetime(d.year, d.month, d.day, *hm(half.get(d, last)), tzinfo=ET):
            out.append(t.timestamp())
            t += timedelta(minutes=int(chart.split(":")[0]))
    return out


def since(t0, t, chart, shares="100 100"):
    return cc.candles_since(t, cc.parse(f"{chart} {shares} {int(t0)} 0 1"))


@pytest.mark.parametrize("chart", list(SPANS))
@pytest.mark.parametrize("days", [THANKS, [date(2026, 3, d) for d in (5, 6, 9, 10)]], ids=["Thanksgiving", "the clocks go forward"])
def test_C3_candle_by_candle(chart, days):
    drawn = drawn_on(chart, days)
    assert [since(drawn[0], t, chart) for t in drawn] == list(range(len(drawn)))
    # ...and all the time in between belongs to the candle before it, nights, weekend and holiday included
    for i, (a, b) in enumerate(zip(drawn, drawn[1:])):
        for t in (a + 1, (a + b) / 2, b - 1):
            assert since(drawn[0], t, chart) == i
    assert since(drawn[-1], drawn[2], chart) == 0, "never fewer than none"


def test_C4_the_shares_of_the_session_and_of_the_rest():
    """5 minutes, extended: 66 candles before the open, 78 in the session, 48 after it; on the half day 42 and 84."""
    drawn = drawn_on("5:ext", THANKS)
    whole = lambda i, shares: since(drawn[0], drawn[i], "5:ext", shares)
    assert whole(191, "100 1") - whole(65, "100 1") == pytest.approx(78 + 0.01 * 48)
    assert whole(191, "1 100") - whole(65, "1 100") == pytest.approx(0.01 * 78 + 48)
    halfday = 2 * 192                                       # (the first candle of Friday 27)
    assert whole(halfday + 191, "50 25") - whole(halfday - 1, "50 25") == pytest.approx(0.5 * 42 + 0.25 * 150)


def test_C5_days_weeks_months_and_coins():
    noon = lambda *d: datetime(*d, 16, tzinfo=timezone.utc).timestamp()
    n = lambda chart, day, *now: since(noon(*day), at(*now), chart)
    assert n("D:rth", (2026, 11, 25), 2026, 11, 30, 9, 30) == 2          # (26 is Thanksgiving, 28 and 29 a weekend)
    assert n("D:rth", (2026, 11, 27), 2026, 11, 30, 9, 29) == 0
    assert n("W:rth", (2026, 11, 27), 2026, 11, 30, 9, 30) == 1
    assert n("W:rth", (2026, 11, 27), 2026, 11, 29, 12, 0) == 0
    # (two weeks: the candle of November 19 holds the weeks of the 16th and the 23rd, the next one those of the 30th and the 7th)
    assert [n("2W:rth", (2026, 11, 19), *now, 12, 0) for now in [(2026, 11, 20), (2026, 11, 27), (2026, 11, 30), (2026, 12, 7),
                                                                 (2026, 12, 11), (2026, 12, 14)]] == [0, 0, 1, 1, 1, 2]
    assert n("M:rth", (2026, 11, 1), 2026, 12, 1, 9, 30) == 1
    assert n("M:rth", (2026, 12, 1), 2027, 1, 1, 12, 0) == 0             # (New Year's Day has no candle)
    assert n("3M:rth", (2026, 10, 1), 2026, 12, 31, 12, 0) == 0 and n("3M:rth", (2026, 10, 1), 2027, 1, 4, 9, 30) == 1
    assert n("D:all", (2026, 11, 27), 2026, 11, 29, 12, 0) == 2
    assert n("D:all", (2026, 11, 27), 2026, 11, 29, 20, 0) == 3          # (days by UTC: Monday there)
    assert n("2D:all", (2026, 11, 27), 2026, 11, 29, 12, 0) == 1
    assert since(at(2026, 11, 28, 12, 0), at(2026, 11, 29, 12, 0), "15:all") == 96


@pytest.mark.parametrize("bad", [
    None, "", 5, {"a": 1}, "5:rth", "5:rth 100 100 1795012200 104", "5:rth 100 100 1795012200 104 1 1", "0:rth 100 100 1795012200 104 1",
    "961:rth 100 100 1795012200 104 1", "D:ext 100 100 1795012200 104 1", "0D:rth 100 100 1795012200 104 1", "5:night 100 100 1795012200 104 1",
    "5:rth 0 100 1795012200 104 1", "5:rth 101 100 1795012200 104 1", "5:rth 100 100 nan 104 1", "5:rth 100 100 1795012200 inf 1",
    "5:rth 100 100 1795012200 104 x", "5:rth 100 100 -5 104 1", "5:rth 100 100 1795012200 104 1\n"])
def test_C6_a_mark_that_is_none(bad):
    assert cc.parse(bad) is None
    assert cc.level(0, 100.0, 1000, 110.0, 500, bad) == pytest.approx(105.0)


# ── the check ───────────────────────────────────────────────────────────────

NIGHT = next(c for c in CASES if c["name"] == "over a night, a minute after the open")      # drawn at 104.17
OTHER = "60:ext 100 40 1795012200 90 0.5"
T1, T2 = rows_of(NIGHT)[NIGHT["from"]], rows_of(NIGHT)[NIGHT["to"]]
LINE = dict(alert_type="trendline", anchors=(int(T1), 100.0, int(T2), 104.0))
MARK = dict(candle_mark=NIGHT["mark"])


@pytest.fixture
def db(tmp_path, monkeypatch):
    path = tmp_path / "auth.db"
    monkeypatch.setenv("AUTH_DB_PATH", str(path))
    monkeypatch.setattr(auth_db, "_DB_PATH", str(path))
    monkeypatch.delenv("ALERT_CANDLE_COUNT_ENABLED", raising=False)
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
    return lambda on: monkeypatch.setenv("ALERT_CANDLE_COUNT_ENABLED", "1" if on else "0")


def row(aid):
    conn = auth_db.get_connection()
    try:
        return dict(conn.execute("SELECT * FROM watchlist_alerts WHERE id = ?", (aid,)).fetchone())
    finally:
        conn.close()


def but_the_count(r):
    return {k: v for k, v in r.items() if k != "candle_due"}


def check(price, sym="AAA"):
    return [a["id"] for a in wls.check_alerts_against_prices({sym: price})]


OLD = 100 + 4 * (NIGHT["now"] - T1) / (T2 - T1)      # the clock-time level that morning, about 140


def test_K1_off_nothing_changes(db):
    a = wls.create_alert("u1", "AAA", 104.0, "above", drawing_id="d", **LINE, **MARK)
    before = row(a["id"])
    assert check(110.0) == [] and but_the_count(row(a["id"])) == but_the_count(before)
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
    assert [(r["candle_mark"], r["level_rule"], r["wait_reset"]) for r in again] == [(NIGHT["mark"], 1, 1)]


def test_K8_the_second_checker_agrees(db, switch):
    aid = wls.create_alert("u1", "AAA", 104.0, "above", drawing_id="d", **LINE, **MARK)["id"]
    for on in (False, True):
        switch(on)
        r = row(aid)
        params = {"level_kind": "trendline", "target_price": r["target_price"],
                  **{k: r[k] for k in ("anchor_t1", "anchor_p1", "anchor_t2", "anchor_p2")},
                  **({"candle_mark": r["candle_mark"]} if cc.on() else {})}
        assert pl.level_at(params, NIGHT["now"]) == wls._alert_level_now(r, NIGHT["now"])


def test_K9_its_rows_name_the_chart_only_while_the_switch_is_on(db, switch):
    aid = wls.create_alert("u1", "AAA", 104.0, "above", drawing_id="d", **LINE, **MARK)["id"]
    conn = auth_db.get_connection()
    conn.execute("UPDATE users SET role = 'admin' WHERE id = 'u1'")
    conn.commit()
    conn.close()
    proj._rollout.ensure_s7_dark_seeded()
    mine = lambda: next(p for p in proj.project_admin_alerts() if p["legacy_id"] == aid)
    assert "candle_mark" not in mine()
    plain = proj._anchor_fingerprint(mine())
    switch(True)
    assert mine()["candle_mark"] == NIGHT["mark"]
    assert proj._anchor_fingerprint(mine()) != plain, "a check armed under the old rule is replaced"


def test_K10_while_it_is_off_one_line_a_day_says_what_would_change(db, switch, caplog, monkeypatch):
    aid = wls.create_alert("u1", "AAA", 104.0, "above", drawing_id="d", **LINE, **MARK)["id"]
    wls.create_alert("u2", "BBB", 104.0, "above", **LINE)
    monkeypatch.setattr(wls, "_counted_on", None)
    monkeypatch.setenv(ev.FLAG, "1")
    monkeypatch.setattr(ev, "_market_open_now", lambda: True)
    ev._reset_for_tests()
    before, now = row(aid), float(NIGHT["now"])

    def said(t):
        caplog.clear()
        with caplog.at_level(logging.INFO):
            r = ev.run_cycle(lambda syms: {s: {"price": 120.0} for s in syms}, t)
        assert (r["error"], r["triggered"]) == (None, 0)
        return [x.getMessage() for x in caplog.records if "[alert-candles]" in x.getMessage()]
    line, fires = said(now)
    assert "2 sloped alert(s), 1 say" in line and "1 are past" in line
    assert "%.2f%% (most)" % (100 * abs(NIGHT["price"] / OLD - 1)) in line
    assert "since 11-17 09:31 ET 0 of those went off; counted in candles 0 at the same time, 0 at another time" in fires
    assert not any(x in line + fires for x in ("AAA", "BBB", "u1", aid, "local.test")), "numbers only"
    assert but_the_count(row(aid)) == but_the_count(before)
    assert said(now + 60) == [], "once a day"
    assert len(said(now + 86400)) == 2
    switch(True)
    assert not [x for x in said(now + 2 * 86400) if "off:" in x]


def test_K11_a_count_that_fails_costs_no_check(db, monkeypatch):
    aid = wls.create_alert("u1", "AAA", 100.0, "above")["id"]
    monkeypatch.setenv(ev.FLAG, "1")
    monkeypatch.setattr(ev, "_market_open_now", lambda: True)
    monkeypatch.setattr(wls, "log_candle_count", lambda *a: 1 / 0)
    ev._reset_for_tests()
    assert ev.run_cycle(lambda syms: {"AAA": {"price": 101.0}}, float(NIGHT["now"]))["triggered"] == 1
    assert row(aid)["is_active"] == 0


def test_K12_what_the_count_would_have_done_is_noted_and_nothing_goes_off_by_it(db, monkeypatch):
    now, clock = float(NIGHT["now"]), [float(NIGHT["now"])]
    monkeypatch.setattr(wls.time, "time", lambda: clock[0])
    aid = wls.create_alert("u1", "AAA", 104.0, "above", drawing_id="d", **LINE, **MARK)["id"]
    plain = wls.create_alert("u2", "AAA", 104.0, "above", **LINE)["id"]
    due = lambda: row(aid)["candle_due"]
    assert due() is None
    assert check(120.0) == [] and due() == -1, "past it when first looked at: it would wait"
    assert check(104.1) == [] and due() == -1, "not back by the band yet"
    assert check(103.0) == [] and due() == 0
    clock[0] = now + 60
    assert check(104.3) == [] and due() == now + 60
    clock[0] = now + 120
    assert check(103.0) == [] and check(105.0) == [] and due() == now + 60, "the first time stands"
    assert row(plain)["candle_due"] is None and row(aid)["is_active"] == 1
    wls._note_candle_due([(1, aid, NIGHT["mark"])])
    assert due() == now + 60, "a second checker, a moment later"


def test_K12b_a_note_for_where_the_line_was_is_not_kept(db):
    aid = wls.create_alert("u1", "AAA", 104.0, "above", drawing_id="d", **LINE, **MARK)["id"]
    wls._note_candle_due([(1, aid, OTHER)])
    assert row(aid)["candle_due"] is None


def test_K13_a_below_alert_a_repeat_and_a_fire_by_both(db):
    below = wls.create_alert("u1", "AAA", 104.0, "below", drawing_id="d", **LINE, **MARK)["id"]
    assert check(OLD + 1) == [] and row(below)["candle_due"] == 0
    assert check(104.0) == [below] and row(below)["candle_due"] == NIGHT["now"], "past both levels: the same moment"
    every = wls.create_alert("u1", "BBB", 104.0, "above", drawing_id="e", repeat=True, **LINE, **MARK)["id"]
    assert check(OLD + 1, "BBB") == [every] and row(every)["candle_due"] == NIGHT["now"]
    again = next(r["id"] for r in wls.list_user_alerts("u1") if r["sym"] == "BBB")
    assert row(again)["candle_due"] is None
    assert check(OLD + 1, "BBB") == [] and row(again)["candle_due"] == -1, "it waits by both rules"


def test_K14_with_the_switch_on_nothing_is_noted(db, switch):
    switch(True)
    aid = wls.create_alert("u1", "AAA", 104.0, "above", drawing_id="d", **LINE, **MARK)["id"]
    assert check(103.0) == [] and row(aid)["candle_due"] is None


@pytest.mark.parametrize("broken", ["_candle_due", "_note_candle_due"])
def test_K15_a_note_that_fails_costs_no_check(db, monkeypatch, broken):
    aid = wls.create_alert("u1", "AAA", 104.0, "above", drawing_id="d", **LINE, **MARK)["id"]
    monkeypatch.setattr(wls, broken, lambda *a: 1 / 0)
    assert check(OLD + 1) == [aid]


H = 3600.0
@pytest.mark.parametrize("fired,due,want", [
    (-2 * H, -2 * H - 200, (1, 1, 0, 0)),              # the same time, a check or two apart
    (-2 * H, -2 * H - 400, (1, 0, 1, 0)),              # by candles earlier
    (-2 * H, -50 * H, (1, 0, 1, 0)),                   # by candles days earlier
    (None, -3 * H, (0, 0, 1, 0)),                      # by candles, and not gone off yet
    (-2 * H, None, (1, 0, 0, 1)),                      # went off, by candles not yet
    (None, None, (0, 0, 0, 0)), (-90 * H, -90 * H, (0, 0, 0, 0)), (None, -90 * H, (0, 0, 0, 0)),     # before the last day
])
def test_K16_the_fires_of_the_last_day(db, monkeypatch, caplog, fired, due, want):
    now = at(2026, 12, 16, 12, 0)
    aid = wls.create_alert("u1", "AAA", 104.0, "above", drawing_id="d", **LINE, **MARK)["id"]
    iso = datetime.fromtimestamp(now + fired, timezone.utc).isoformat() if fired else None
    conn = auth_db.get_connection()
    conn.execute("UPDATE watchlist_alerts SET is_active = ?, triggered_at = ?, candle_due = ? WHERE id = ?",
                 (int(fired is None), iso, int(now + due) if due else 0, aid))
    conn.commit()
    conn.close()
    monkeypatch.setattr(wls, "_counted_on", None)
    with caplog.at_level(logging.INFO):
        wls.log_candle_count({}, now)
    line = next(r.getMessage() for r in caplog.records if "since " in r.getMessage())
    went, same, early, late = want
    assert "since 12-15 12:00 ET %d of those went off" % went in line
    assert "%d at the same time, %d at another time (%d earlier, or have not gone off yet; %d not yet" % (same, early + late, early, late) in line


def test_K17_the_last_day_of_a_monday_begins_on_friday():
    monday = at(2026, 12, 14, 9, 31)
    assert wls._session_before(monday) == at(2026, 12, 11, 9, 31)
    assert wls._session_before(at(2026, 11, 27, 9, 31)) == at(2026, 11, 25, 9, 31), "over Thanksgiving"


# ── what a page may say ─────────────────────────────────────────────────────

@pytest.fixture
def client(db, monkeypatch):
    monkeypatch.setattr(router_mod.alert_checkability, "require", lambda *a, **k: None)      # (no price source here)
    app = FastAPI()
    app.include_router(router_mod.router)
    app.dependency_overrides[get_current_user] = lambda: {"id": "u1", "role": "admin"}
    return TestClient(app)


BODY = {"alert_type": "trendline", "target_price": 104.0, "anchor_t1": int(T1), "anchor_p1": 100.0, "anchor_t2": int(T2), "anchor_p2": 104.0}


def test_M1_an_alert_set_on_a_chart_names_it(client):
    r = client.post("/api/watchlist-alerts", json={"sym": "AAA", "direction": "above", "drawing_id": "d", **BODY, **MARK})
    assert r.status_code == 200, r.text
    assert r.json()["candle_mark"] == row(r.json()["id"])["candle_mark"] == NIGHT["mark"]


@pytest.mark.parametrize("sym,said,kept", [("AAA", "5:all", None), ("AAA", "0:rth", None), ("BTCUSD", "5:rth", None), ("BTCUSD", "5:all", True)])
def test_M2_a_chart_the_server_has_no_hours_for(client, sym, said, kept):
    said += NIGHT["mark"][len("5:rth"):]
    r = client.post("/api/watchlist-alerts", json={"sym": sym, "direction": "above", **BODY, "candle_mark": said})
    assert r.status_code == 200, r.text
    assert r.json()["candle_mark"] == (said if kept else None)


def test_M3_named_later_once_and_nothing_else_of_the_alert_moves(client):
    aid = wls.create_alert("u1", "AAA", 104.0, "above", drawing_id="d", **LINE)["id"]
    before = row(aid)
    say = lambda **kw: client.patch("/api/watchlist-alerts/bound/d/mark", json={**BODY, "target_price": 999.0, "anchor_p2": 999.0, **MARK, **kw})
    assert say().json() == {"ok": True, "updated": 1}
    assert row(aid) == {**before, "candle_mark": NIGHT["mark"]}
    say(candle_mark=OTHER)
    assert row(aid) == {**before, "candle_mark": NIGHT["mark"]}, "the first chart's word stands"


def test_M4_named_with_the_switch_on_it_does_not_go_off_by_that(client, switch):
    switch(True)
    aid = wls.create_alert("u1", "AAA", 104.0, "above", drawing_id="d", **LINE)["id"]
    assert check(120.0) == []
    client.patch("/api/watchlist-alerts/bound/d/mark", json=MARK)
    assert check(120.0) == [] and row(aid)["wait_reset"] == 1


def test_M5_a_moved_line_carries_its_chart_and_can_go_off_at_once(client, switch):
    switch(True)
    aid = wls.create_alert("u1", "AAA", 104.0, "above", drawing_id="d", **LINE)["id"]
    moved = "5:rth 100 100 %d 103 0.1" % T2
    client.patch("/api/watchlist-alerts/bound/d", json={**BODY, "anchor_p2": 103.0, "target_price": 103.0, "candle_mark": moved})
    assert (row(aid)["candle_mark"], row(aid)["level_rule"], row(aid)["anchor_p2"]) == (moved, 1, 103.0)
    client.patch("/api/watchlist-alerts/bound/d", json={**BODY, "anchor_p2": 103.0, "anchor_t2": int(T2) + 300, "target_price": 103.0, "candle_mark": moved})
    assert row(aid)["candle_mark"] == moved, "its ends moved and its mark did not: the mark stands"
    assert check(104.0) == [aid]


def test_M6_only_the_members_own_and_only_sloped_ones(client):
    theirs = wls.create_alert("u2", "AAA", 104.0, "above", drawing_id="d", **LINE)["id"]
    flat = wls.create_alert("u1", "AAA", 104.0, "above", alert_type="line", drawing_id="d")["id"]
    client.patch("/api/watchlist-alerts/bound/d/mark", json=MARK)
    assert row(theirs)["candle_mark"] is None and row(flat)["candle_mark"] is None


def test_M7_a_line_moved_by_code_that_does_not_know_the_mark_loses_it(client):
    """This server rolled back, a member moves the line, the server comes back."""
    aid = wls.create_alert("u1", "AAA", 104.0, "above", drawing_id="d", **LINE, **MARK)["id"]
    check(103.0)
    as_before = "UPDATE watchlist_alerts SET target_price = ?, anchor_t1 = ?, anchor_p1 = ?, anchor_t2 = ?, anchor_p2 = ? WHERE id = ?"

    def write(p2):
        conn = auth_db.get_connection()
        assert conn.execute(as_before, (p2, int(T1), 100.0, int(T2), p2, aid)).rowcount == 1
        conn.commit()
        conn.close()
        return row(aid)["candle_mark"], row(aid)["candle_due"]
    assert write(104.0) == (NIGHT["mark"], 0), "written again where it stood"
    assert write(99.0) == (None, None)
    client.patch("/api/watchlist-alerts/bound/d/mark", json={"candle_mark": OTHER})
    assert row(aid)["candle_mark"] == OTHER, "the next chart says it again"


def test_M8_the_columns_come_once_and_the_code_from_before_them_still_writes(db):
    auth_db.init_db()
    conn = auth_db.get_connection()
    conn.execute("INSERT INTO watchlist_alerts (id, user_id, sym, target_price, direction, is_active, created_at, alert_type) "
                 "VALUES ('old', 'u1', 'AAA', 104.0, 'above', 1, '2026-12-01T00:00:00+00:00', 'price')")
    conn.commit()
    conn.close()
    assert [row("old")[k] for k in ("candle_mark", "level_rule", "candle_due")] == [None, None, None]
    assert check(105.0) == ["old"]
