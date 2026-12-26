"""(2026-12-12) An alert UCT cannot check is refused at create, in a sentence; one it can check really is checked.

No network: the vendor is `_vendor` below, which answers for stocks only, exactly what the stocks snapshot does."""
import threading
import time
from datetime import datetime, timedelta, timezone

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from api.routers import indicator_alerts, live_prices as lp, notebook_chart_alerts, watchlist_alerts
from api.services import alert_bars_freshness, alert_checkability as ac, auth_db, bars_fetch, bars_sqlite, breadth_symbols
from api.services import indicator_alert_evaluator as iev, indicator_alert_service as ias
from api.services import price_alert_evaluator as ev, session_calendar, voice_watchlist_tools, watchlist_alert_service as wls

INDEXES = ["SPX", "VIX", "NDX", "RUT", "DJX"]
OTHERS = ["ECON:CPI", "FRED:CPIAUCSL", "$IDX:SEMIS"]


@pytest.fixture
def db(tmp_path, monkeypatch):
    path = str(tmp_path / "auth.db")
    monkeypatch.setattr(auth_db, "_DB_PATH", path)
    monkeypatch.setattr(ias, "_DB_PATH", path)
    monkeypatch.setattr(bars_sqlite, "_DB_PATH", str(tmp_path / "bars.db"))
    bars_sqlite.bump_db_epoch()                 # (its connections are kept per thread: never an earlier test's file)
    auth_db.init_db()
    ias.init_schema()
    bars_sqlite.init_db()
    conn = auth_db.get_connection()
    for u in ("u1", "u2"):
        conn.execute("INSERT INTO users (id, email, password_hash) VALUES (?,?,?)", (u, f"{u}@local.test", "x"))
    conn.commit()
    conn.close()
    lp.cache.clear() if hasattr(lp.cache, "clear") else None
    monkeypatch.setattr(ev, "_market_open_now", lambda: True)
    monkeypatch.setenv("PRICE_ALERT_EVALUATOR_ENABLED", "1")
    ev._reset_for_tests()
    return path


@pytest.fixture
def vendor(monkeypatch):
    """`vendor.rows` is what the stocks snapshot lists; `down` / `held` are its failures."""
    class V:
        rows = {"SPY": 700.0, "AAPL": 250.0}
        down = False
        held: list = []
        asked: list = []
    v = V()
    v.rows, v.held, v.asked = dict(V.rows), [], []

    def snaps(_client, tickers, _session):
        v.asked.append(list(tickers))
        lp._FETCH_STATUS.last = {"answered": not v.down, "held_back": [t for t in tickers if t in v.held]}
        return {} if v.down else {t: {"price": v.rows[t], "prev_close": v.rows[t]} for t in tickers
                                  if t in v.rows and t not in v.held}
    monkeypatch.setattr(lp, "_fetch_snapshots", snaps)
    monkeypatch.setattr(lp, "_get_client", lambda: object())
    monkeypatch.setattr(lp.cache, "get", lambda *_a, **_k: None)
    return v


@pytest.fixture
def client(db):
    app = FastAPI()
    app.include_router(watchlist_alerts.router)
    app.include_router(indicator_alerts.router)
    app.dependency_overrides[watchlist_alerts.get_current_user] = lambda: {"id": "u1"}
    return TestClient(app)


def _price(c, sym, level=1.0, direction="above"):
    return c.post("/api/watchlist-alerts", json={"sym": sym, "target_price": level, "direction": direction})


def _ind(c, sym, tf="D"):
    return c.post("/api/indicator-alerts", json={"sym": sym, "indicator": "close", "condition": "above",
                                                 "threshold": 1.0, "tf": tf})


# ── refused at create ───────────────────────────────────────────────────────

@pytest.mark.parametrize("sym", INDEXES + OTHERS + ["US:A50"])
def test_a_price_alert_nothing_can_price_is_refused_and_nothing_is_stored(client, vendor, sym):
    r = _price(client, sym)
    assert r.status_code == 400 and "can't be checked" in r.json()["detail"] and sym in r.json()["detail"]
    assert client.get("/api/watchlist-alerts").json() == []
    assert vendor.asked == [], "a symbol of a known family is settled without a price request"


@pytest.mark.parametrize("sym,alt", [("SPX", "SPY"), ("NDX", "QQQ"), ("RUT", "IWM"), ("VIX", "VIXY"), ("CBOE:VIX", "VIXY"),
                                     ("DJX", "DIA")])
def test_the_refusal_names_what_to_use_instead(client, vendor, sym, alt):
    assert f"set it on {alt} instead" in _price(client, sym).json()["detail"]


@pytest.mark.parametrize("tf", ["D", "5"])
@pytest.mark.parametrize("sym", ["SPX", "VIX", "NDX", "RUT", "UCTA50", "US:A50", "BTCUSD"] + OTHERS)
def test_an_indicator_alert_with_no_bars_ever_is_refused(client, vendor, sym, tf):
    r = _ind(client, sym, tf)
    assert r.status_code == 400 and "keeps no bars for alerts" in r.json()["detail"]
    assert client.get("/api/indicator-alerts").json() == {"alerts": []}


def test_a_name_the_price_service_does_not_list_is_refused(client, vendor):
    for r in (_price(client, "NOTREAL"), _ind(client, "NOTREAL")):
        assert r.status_code == 400 and "no live price for NOTREAL" in r.json()["detail"]


def test_stocks_are_still_accepted_on_both_doors(client, vendor):
    assert _price(client, "aapl").status_code == 200 and _ind(client, "AAPL").status_code == 200


def test_the_alerts_own_shape_is_refused_first(client, vendor):
    r = client.post("/api/indicator-alerts", json={"sym": "SPX", "indicator": "nope", "condition": "above",
                                                   "threshold": 1.0, "tf": "D"})
    assert "is not an indicator" in r.json()["detail"]


def test_the_notebook_door_and_the_voice_tool_refuse_too(db, vendor, monkeypatch):
    monkeypatch.setattr(notebook_chart_alerts, "_note_body", lambda *_a: "{}")
    monkeypatch.setattr(notebook_chart_alerts.chart_plan, "find_chart_block", lambda *_a: {"params": {"symbol": "SPX"}})
    body = {"noteId": "n", "embedId": "e", "drawingId": "d", "direction": "above", "target_price": 5000.0}
    with pytest.raises(HTTPException) as e:
        notebook_chart_alerts.arm_alert(body=body, user={"id": "u1"})
    assert e.value.status_code == 400 and "SPY" in e.value.detail
    out = voice_watchlist_tools.set_price_alert(symbol="SPX", target_price=5000, direction="above", user_id="u1")
    assert out["ok"] is False and "SPY" in out["narration"]
    assert wls.list_user_alerts("u1") == []


# ── an outage is never "your symbol is wrong" ───────────────────────────────

def _outage(v, how, monkeypatch):
    if how == "down":
        v.down = True
    elif how == "held":
        v.held = ["AAPL"]
    elif how == "control missing":
        v.rows = {}
    elif how == "no client":
        monkeypatch.setattr(lp, "_get_client", lambda: None)
    elif how == "raises":
        monkeypatch.setattr(lp, "_fetch_snapshots", lambda *_a: (_ for _ in ()).throw(OSError("x")))


@pytest.mark.parametrize("how", ["down", "held", "control missing", "no client", "raises"])
def test_a_price_service_failure_says_try_again(client, vendor, monkeypatch, how):
    _outage(vendor, how, monkeypatch)
    for r in (_price(client, "AAPL"), _ind(client, "AAPL")):
        assert r.status_code == 503 and "Try again" in r.json()["detail"] and "can't be checked" not in r.json()["detail"]
    assert wls.list_user_alerts("u1") == []


def test_an_outage_does_not_stop_a_stock_this_server_holds_bars_for(client, vendor):
    day = datetime.now(timezone.utc).date() - timedelta(days=1)
    while not session_calendar.is_trading_day(day):       # (weekends AND holidays: the store refuses a Christmas bar)
        day -= timedelta(days=1)
    day = day.isoformat()
    bars_sqlite.put_bars("AAPL", "D", [{"t": day, "o": 1, "h": 1, "l": 1, "c": 1, "v": 1}], date_tf=True)
    vendor.down = True
    assert _price(client, "AAPL").status_code == 200 and _ind(client, "AAPL").status_code == 200


def test_old_bars_are_no_evidence(client, vendor):
    bars_sqlite.put_bars("GONE", "D", [{"t": "2020-01-02", "o": 1, "h": 1, "l": 1, "c": 1, "v": 1}], date_tf=True)
    assert _price(client, "GONE").status_code == 400


# ── why an index is refused: what the armed refresh really asks for (Yahoo's reply is a stub) ──

@pytest.fixture
def yahoo(monkeypatch):
    """Yahoo as it is: the indexes live under caret names. Massive answers with no bars, as it does for an index."""
    import pandas as pd
    from api.services import massive
    asked = []

    def history(sym, *_a, **_k):
        asked.append(sym)
        idx = pd.bdate_range(end=pd.Timestamp.now(tz="America/New_York").normalize(), periods=60)
        cols = {"Open": 20.0, "High": 21.0, "Low": 19.0, "Close": 20.5, "Volume": 0}
        return pd.DataFrame(cols, index=idx) if sym.startswith("^") else pd.DataFrame()
    monkeypatch.setattr("api.services.yfinance_pool.fetch_history", history)
    monkeypatch.setattr(massive, "get_agg_bars", lambda *_a, **_k: [])
    monkeypatch.setattr(bars_fetch, "_get_client", lambda: type("C", (), {"_api_key": "x"})())
    monkeypatch.setattr(bars_fetch, "_paginate_massive_aggs", lambda *_a, **_k: [])
    alert_bars_freshness.reset_state()
    return asked


@pytest.mark.parametrize("sym", ["VIX", "SPX", "NDX", "RUT"])
@pytest.mark.parametrize("tf", ["D", "5", "60"])
def test_the_armed_refresh_brings_no_index_bars(client, vendor, yahoo, sym, tf):
    """If this goes red because bars DO arrive, the refusal for that symbol has had its day: accept it."""
    got = alert_bars_freshness.refresh_one(sym, tf, force=True, attempts=1)
    assert got["status"] == "empty" and "^" + sym not in yahoo
    assert iev._fetch_bars_for_alert(sym, tf, 50) == [] and _ind(client, sym, tf).status_code == 400


def test_a_caret_index_gets_daily_bars_and_only_those_alerts(client, vendor, yahoo):
    assert alert_bars_freshness.refresh_one("^GSPC", "D", force=True, attempts=1)["status"] == "refreshed"
    assert iev._fetch_bars_for_alert("^GSPC", "D", 50)[-1]["c"] == 20.5
    assert alert_bars_freshness.refresh_one("^GSPC", "5", force=True, attempts=1)["status"] == "empty"
    assert (_ind(client, "^GSPC", "D").status_code, _ind(client, "^GSPC", "5").status_code) == (200, 400)
    assert "SPY" in _price(client, "^GSPC").json()["detail"]


# ── UCT's own breadth is checked with nobody's page open ────────────────────

def _breadth(monkeypatch, *, live, hist, in_session=True, today="2026-12-11"):
    from api.services import breadth_live, breadth_monitor
    metric = breadth_symbols._METRIC_OF["UCTA50"]
    monkeypatch.setattr(breadth_monitor, "get_history", lambda *_a, **_k: [{"date": d, metric: v} for d, v in hist])
    monkeypatch.setattr(breadth_symbols, "_live_map", lambda: {} if live is None else {metric: live})
    monkeypatch.setattr(breadth_symbols, "_et_today", lambda: today)
    monkeypatch.setattr(breadth_live, "_session_started", lambda *_a: in_session)


def test_a_breadth_alert_fires_from_the_scheduled_check_alone(client, vendor, monkeypatch):
    _breadth(monkeypatch, live=45.0, hist=[("2026-12-10", 40.0), ("2026-12-09", 39.0)])
    assert _price(client, "UCTA50", 50.0).status_code == 200
    assert ev.run_cycle(ev.default_fetch_prices, time.time())["triggered"] == 0
    _breadth(monkeypatch, live=51.0, hist=[("2026-12-10", 40.0), ("2026-12-09", 39.0)])
    assert ev.run_cycle(ev.default_fetch_prices, time.time())["triggered"] == 1
    assert vendor.asked == [], "no vendor is asked for UCT's own series"


def test_yesterdays_breadth_value_never_fires_todays_alert(client, vendor, monkeypatch):
    _breadth(monkeypatch, live=None, hist=[("2026-12-10", 55.0), ("2026-12-09", 39.0)])
    wls.create_alert("u1", "UCTA50", 50.0, "above")
    assert ev.run_cycle(ev.default_fetch_prices, time.time())["triggered"] == 0
    _breadth(monkeypatch, live=None, hist=[("2026-12-11", 55.0), ("2026-12-10", 39.0)])      # today's own row
    assert ev.run_cycle(ev.default_fetch_prices, time.time())["triggered"] == 1


def test_the_page_check_skips_yesterdays_breadth_value_too(db, vendor, monkeypatch):
    checked = []
    monkeypatch.setattr(wls, "run_alert_check", lambda rows: checked.append(sorted(rows)))
    monkeypatch.setattr(lp.cache, "set", lambda *_a, **_k: None)
    _breadth(monkeypatch, live=None, hist=[("2026-12-10", 55.0), ("2026-12-09", 39.0)])
    got = lp.get_live_prices(tickers="UCTA50,AAPL", user={"id": "u1"}, response=None)
    assert got["UCTA50"]["price"] == 55.0 and checked == [["AAPL"]]


def test_a_negative_breadth_value_is_a_value_and_a_zero_stock_price_is_not(db, vendor):
    wls.create_alert("u1", "UCTMC", -20.0, "below")
    wls.create_alert("u1", "AAPL", 5.0, "below")
    rows = {"UCTMC": {"price": -25.0, "change": -10.0, "breadth": True}, "AAPL": {"price": 0.0}}
    assert ev.run_cycle(lambda _s: rows, time.time())["triggered"] == 1


def test_a_breadth_failure_never_costs_the_stocks_their_check(db, vendor, monkeypatch):
    monkeypatch.setattr(breadth_symbols, "latest_quotes", lambda *_a: (_ for _ in ()).throw(OSError("x")))
    assert set(ev.default_fetch_prices(["UCTA50", "AAPL"])) == {"AAPL"}


# ── switching the scheduled check on ────────────────────────────────────────

@pytest.fixture
def told(monkeypatch):
    sent = []
    monkeypatch.setattr(wls, "add_alert", lambda kind, title, msg, **k: sent.append(("bell", k["user_id"], title, msg)))
    monkeypatch.setattr(wls, "send_email", lambda to, subj, html: sent.append(("email", to, subj, html)) or True)
    monkeypatch.setattr(wls, "_push_channel", lambda user, title, msg, *_a, **_k: sent.append(("push", user, title, msg)))
    return sent


def _aged(user, sym, level, direction="above", days=20):
    a = wls.create_alert(user, sym, level, direction)
    conn = auth_db.get_connection()
    conn.execute("UPDATE watchlist_alerts SET created_at = ? WHERE id = ?",
                 ((datetime.now(timezone.utc) - timedelta(days=days)).isoformat(), a["id"]))
    conn.commit()
    conn.close()
    return a


def test_levels_passed_while_nobody_watched_are_one_notice_per_member(db, told):
    _aged("u1", "AAPL", 100.0), _aged("u1", "SPY", 600.0), _aged("u1", "MSFT", 500.0, "below"), _aged("u2", "AAPL", 90.0)
    _aged("u1", "NVDA", 200.0)                                   # this one crosses TODAY
    rows = {"AAPL": {"price": 250.0, "prev_close": 249.0}, "SPY": {"price": 700.0, "prev_close": 699.0},
            "MSFT": {"price": 400.0, "prev_close": 401.0}, "NVDA": {"price": 201.0, "prev_close": 199.0}}
    assert ev.run_cycle(lambda _s: rows, time.time())["triggered"] == 5
    bells = [t for t in told if t[0] == "bell"]
    assert sorted((b[1], b[2]) for b in bells) == [
        ("u1", "3 price alerts passed their levels earlier"), ("u1", "Alert: NVDA $201.00"),
        ("u2", "Alert: AAPL passed your level earlier")]
    three = next(b[3] for b in bells if b[2].startswith("3 price"))
    for words in ("AAPL was already above your $100.00 level at the last close (now $250.00)", "now $700.00", "now $400.00",
                  "MSFT was already below your $500.00 level"):
        assert words in three
    assert "crossed" not in three
    assert [len([t for t in told if t[0] == k]) for k in ("bell", "email", "push")] == [3, 3, 3]
    told.clear()
    assert ev.run_cycle(lambda _s: rows, time.time())["triggered"] == 0 and told == []


def test_a_later_notice_names_only_alerts_not_told_before(db, told, monkeypatch):
    """More armed symbols than one check takes: the next check's notice is about the others, each alert told once."""
    monkeypatch.setattr(ev, "MAX_SYMBOLS_PER_CYCLE", 2)
    names = ["AAPL", "AMD", "MSFT", "NVDA", "SPY"]
    for s in names:
        _aged("u1", s, 100.0)
    for _ in range(6):
        ev.run_cycle(lambda syms: {s: {"price": 250.0, "prev_close": 249.0} for s in syms}, time.time())
    bells = [t[3] for t in told if t[0] == "bell"]
    assert len(bells) == 3 and sorted(s for s in names for b in bells if f"{s} was" in b) == names


def test_an_alert_set_today_past_its_own_level_is_told_as_one_fire(db, told):
    wls.create_alert("u1", "AAPL", 100.0, "above")
    ev.run_cycle(lambda _s: {"AAPL": {"price": 250.0, "prev_close": 249.0}}, time.time())
    assert [t[2] for t in told if t[0] == "bell"] == ["Alert: AAPL $250.00"]


def test_no_known_prior_close_is_never_called_earlier(db, told):
    _aged("u1", "AAPL", 100.0)
    ev.run_cycle(lambda _s: {"AAPL": {"price": 250.0, "prev_close": 0}}, time.time())
    assert [t[2] for t in told if t[0] == "bell"] == ["Alert: AAPL $250.00"]


@pytest.mark.parametrize("earlier", [True, False])
def test_the_page_check_and_the_scheduled_check_together_tell_a_member_once(db, told, monkeypatch, earlier):
    """Both read the alert as armed before either turns it off: one bell, one email, one push."""
    _aged("u1", "AAPL", 100.0)
    rows = {"AAPL": {"price": 250.0, "prev_close": 249.0 if earlier else 99.0}}
    both, real = threading.Barrier(2, timeout=10), wls._trigger_alert

    def trigger(alert_id):
        both.wait()
        return real(alert_id)
    monkeypatch.setattr(wls, "_trigger_alert", trigger)
    threads = [threading.Thread(target=wls._check_prices, args=(rows,)),
               threading.Thread(target=ev.run_cycle, args=(lambda _s: rows, time.time()))]
    [t.start() for t in threads]
    [t.join(20) for t in threads]
    assert sorted(t[0] for t in told) == ["bell", "email", "push"]


def test_the_notice_keeps_the_s7_receipts_and_the_members_routing_rule(db, told, monkeypatch):
    from api.services.alert_taxonomy import watchlist_price_alerts as wpa
    opened, closed = [], []
    monkeypatch.setattr(wls, "_s7_route_enabled", lambda: True)
    monkeypatch.setattr(wpa, "open_fire", lambda a, *_x: (opened.append(a["sym"]), None if a["sym"] == "SPY" else len(opened))[1])
    monkeypatch.setattr(wpa, "close_fire", lambda i, rep: closed.append((i, rep.get("suspended", False))))

    class Rule:
        suspended = False

        def channels_allowed(self):
            return frozenset()
    monkeypatch.setattr(wls, "_routing_rule_for", lambda _u: Rule())
    rows = {s: {"price": 250.0, "prev_close": 249.0} for s in ("AAPL", "SPY")}
    _aged("u1", "AAPL", 100.0), _aged("u1", "SPY", 100.0)
    ev.run_cycle(lambda _s: rows, time.time())
    assert [t[0] for t in told] == ["bell"] and "SPY" not in told[0][3], "email and push off; a fire S7 already owns is not told"
    assert len(opened) == 2 and len(closed) == 1 and closed[0][1] is False
    told.clear()
    Rule.suspended = True
    _aged("u1", "AAPL", 100.0)
    ev.run_cycle(lambda _s: rows, time.time())
    assert told == [] and closed[-1][1] is True


# ── alerts that already exist ───────────────────────────────────────────────

def test_an_existing_alert_that_can_never_fire_says_so_and_is_not_touched(client, vendor):
    made = {s: wls.create_alert("u1", s, 1.0, "above")["id"] for s in ("SPX", "AAPL", "UCTA50", "SPX")}
    vendor.down = True
    rows = client.get("/api/watchlist-alerts").json()
    notes = {r["sym"]: r["check_note"] for r in rows}
    assert "no live price" in notes["SPX"] and notes["AAPL"] is None and notes["UCTA50"] is None
    assert len(rows) == 4 and all(r["is_active"] == 1 for r in rows) and made
    assert vendor.asked == [], "a list of alerts asks no price service"


def test_the_silent_sweep_stops_saying_yet(db):
    def detail(sym):
        return ias.diagnose({"sym": sym, "tf": "D", "indicator": "close", "condition": "above", "threshold": 1.0}, [])
    assert detail("SPX")[0] is True and "keeps no bars for alerts" in detail("SPX")[1] and "yet" not in detail("SPX")[1]
    assert "yet" in detail("AAPL")[1] and "VIXY" in detail("VIX")[1]


# ── no door beside this one ─────────────────────────────────────────────────

def test_every_caller_that_creates_an_alert_asks_first():
    """By AST over `api/`: a new create door that does not ask is red here."""
    import ast
    from pathlib import Path
    root = Path(watchlist_alerts.__file__).resolve().parents[1]
    makers = {("watchlist_alert_service", "create_alert"), ("ias", "create"), ("indicator_alert_service", "create")}
    found = {}
    for p in root.rglob("*.py"):
        if "test" in p.name:
            continue
        text = p.read_text(encoding="utf-8", errors="replace")
        if "create" not in text or not any(m in text for m, _ in makers):
            continue
        for fn in (n for n in ast.walk(ast.parse(text)) if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef))):
            calls = [n.func for n in ast.walk(fn) if isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute)]
            names = {(getattr(c.value, "id", None), c.attr) for c in calls}
            if names & makers:
                found[f"{p.name}:{fn.name}"] = any(m == "alert_checkability" for m, _ in names)
    assert found == {"watchlist_alerts.py:create_alert": True, "indicator_alerts.py:create_alert": True,
                     "voice_watchlist_tools.py:set_price_alert": True}
