"""TABLE's "Test it" (`api/services/table_test.py`): the study by hand-checked numbers, the queue, the routes and the worker's
child. Every stock, day and price here is invented."""
from __future__ import annotations

import datetime
import json
import sqlite3
import sys

import numpy as np
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.middleware.auth_middleware import get_current_user, get_current_user_with_plan
from api.routers import table_test as route
from api.services import table_test as tt


def sessions(n, start=datetime.date(2030, 1, 7)):
    """`n` weekdays from a Monday, as YYYYMMDD ints."""
    out, d = [], start
    while len(out) < n:
        if d.weekday() < 5:
            out.append(d.year * 10000 + d.month * 100 + d.day)
        d += datetime.timedelta(days=1)
    return out


def run(days, fits, closes, pool=None, **k):
    """`fits`: {session: [stocks]}; `closes`: {stock: [close per day]}."""
    pool = pool or sorted(closes)
    return tt.study([d for d in tt.weekly(days) if d in fits], lambda s: (fits[s], pool) if fits[s] is not None else None, days,
                    lambda names: np.array([closes[n] for n in names], dtype=np.float32), **k)


def test_a_week_is_its_last_session():
    days = sessions(12)
    assert tt.weekly(days) == [days[4], days[9], days[11]]


def test_a_stock_counts_only_when_it_joins_and_enters_at_the_next_close():
    days = sessions(100)
    w = tt.weekly(days)
    # GO doubles one session after the first Friday it fits; an entry at that Friday's close would book the jump
    go = [10.0] * (days.index(w[1]) + 1) + [20.0] * 5 + [22.0] * 200
    fits = {s: [] for s in w} | {w[1]: ["GO"], w[2]: ["GO"], w[3]: ["GO"], w[5]: ["GO"]}
    got = run(days, fits, {"GO": go[:100], "FLAT": [5.0] * 100})
    assert (got["signals"], got["stocks"]) == (2, 1)                      # weeks 1 and 5; still in it is not joining
    first = got["recent"][-1]
    assert first["day"] == tt._iso(w[1]) and first["h"][0] == 10.0        # 20 -> 22, not 10 -> 22
    assert got["now"] == 0


def test_the_first_week_and_a_week_after_a_hole_join_nobody():
    days = sessions(60)
    w = tt.weekly(days)
    fits = {s: ["GO"] for s in w}
    fits[w[3]] = None
    got = run(days, fits, {"GO": [10.0] * 60})
    assert got["signals"] == 0 and got["weeks"] == len(w) - 1


def test_a_horizon_not_finished_is_open_and_a_stock_that_stopped_keeps_its_last_close():
    days = sessions(100)
    w = tt.weekly(days)
    gone = [10.0] * (days.index(w[1]) + 2) + [8.0] + [float("nan")] * 200
    fits = {s: [] for s in w} | {w[1]: ["GONE"], w[-2]: ["LATE"]}
    got = run(days, fits, {"GONE": gone[:100], "LATE": [10.0] * 100})
    late, dead = got["recent"]
    assert late["symbol"] == "LATE" and late["h"][1:] == [None, None]
    assert dead["h"] == [-20.0, -20.0, -20.0]


def many(n_weeks=40, per=2):
    """Each week a new pair joins and gains 4% in the week after; everything else is flat."""
    days = sessions(5 * (n_weeks + 14))
    w = tt.weekly(days)
    closes, fits = {"BASE1": [10.0] * len(days), "BASE2": [10.0] * len(days)}, {s: [] for s in w}
    for k in range(1, n_weeks + 1):
        i = days.index(w[k])
        for j in range(per):
            name = f"S{k}X{j}"
            closes[name] = [10.0] * (i + 2) + [10.4] * (len(days) - i - 2)
            fits[w[k]].append(name)
    return days, fits, closes


def test_rates_are_against_the_same_day_and_withheld_below_the_floor():
    days, fits, closes = many()
    got = run(days, fits, closes, phase_of=lambda d: "uptrend" if d >= "2030-03-01" else "correction")
    week = got["all"][0]
    assert (week["n"], week["few"], week["up"], week["avg"], week["median"]) == (80, False, 100.0, 4.0, 4.0)
    pool = len(closes)
    assert week["base"] == pytest.approx(2 * 4.0 / pool, abs=0.01)
    assert week["edge"] == pytest.approx(4.0 - 2 * 4.0 / pool, abs=0.01) and week["beat"] == 100.0
    assert sum(y["signals"] for y in got["years"]) == sum(p["signals"] for p in got["phases"]) == 80
    correction = next(p for p in got["phases"] if p["phase"] == "correction")
    assert correction["h"][0] == {"n": correction["signals"], "few": True}
    assert len(got["recent"]) == tt.RECENT


def test_one_huge_winner_cannot_make_the_average():
    days, fits, closes = many()
    i = days.index(tt.weekly(days)[1])
    closes["S1X0"] = [10.0] * (i + 2) + [1000.0] * (len(days) - i - 2)
    week = run(days, fits, closes)["all"][0]
    assert week["avg"] == pytest.approx((79 * 4 + 50) / 80, abs=0.01)
    assert week["median"] == 4.0


def test_the_answer_is_plain_json():
    days, fits, closes = many()
    json.dumps(run(days, fits, closes), allow_nan=False)


# ── the rules ─────────────────────────────────────────────────────────────────────────────────────────────────────────

RULE = {"key": "rs_rank", "op": "gte", "min": 80}


def test_the_universe_becomes_its_two_rules_and_typed_stocks_are_kept_apart():
    from api.services.screener import filters as F
    past, only = tt.past_rules({"filters": [{"key": "universe", "op": "eq", "value": "uct"}, {"key": "tickers", "op": "in", "values": ["zzb", "ZZA"]}, RULE]})
    assert [f["key"] for f in past["filters"]] == ["price", "dollar_vol_30d", "rs_rank"] and only == ["ZZA", "ZZB"]
    assert all(f["key"] in F.FILTERS for f in past["filters"])


def test_a_key_is_the_rules_alone():
    a = tt.rules_of({"filters": [RULE], "columns": ["ticker"], "sort": {"key": "price"}, "terminal_table": True})
    b = tt.rules_of({"filters": {"rs_rank": {"op": "gte", "min": 80}}})
    assert tt.key_of(a) == tt.key_of(tt.rules_of({"filters": [RULE]})) and len(tt.key_of(a)) == 32
    assert b["filters"] == [{"op": "gte", "min": 80, "key": "rs_rank"}] and tt.key_of(b) == tt.key_of(a)


class Archive:
    tickers, columns = ["ZZA"], {"price", "dollar_vol_30d", "rs_rank"}


@pytest.fixture
def store(tmp_path, monkeypatch):
    from api.services.screener import asof_archive, asof_scan
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setattr(asof_archive, "available_sessions", lambda force=False: [20060106])
    monkeypatch.setattr(asof_archive, "load", lambda s: Archive())
    monkeypatch.setattr(asof_scan, "statics_for", lambda spec: {})
    monkeypatch.setattr(tt, "_phases", lambda: None)
    return tmp_path


def test_a_rule_with_no_history_is_named_and_a_table_with_no_rule_is_refused(store):
    with pytest.raises(tt.TestRefused, match="no history is held for one of your lists"):
        tt.ask("u", {"filters": [{"key": "list", "op": "eq", "value": 3}]})
    for spec in ({}, {"filters": [{"key": "universe", "op": "eq", "value": "all"}]}):
        with pytest.raises(tt.TestRefused, match="at least one rule"):
            tt.ask("u", spec)


# ── the queue ─────────────────────────────────────────────────────────────────────────────────────────────────────────

def spec(n):
    return {"filters": [{**RULE, "min": n}]}


def test_a_test_goes_from_asked_to_answered_once(store):
    a = tt.ask("u1", spec(80), now=1000.0)
    assert a["state"] == "queued" and tt.ask("u2", spec(80), now=1001.0)["key"] == a["key"]
    job = tt.take(now=1002.0)
    assert job["key"] == a["key"] and job["rules"]["filters"] == spec(80)["filters"] and tt.take(now=1003.0) is None
    assert tt.note(a["key"], done=0.4, now=1004.0) and tt.get(a["key"])["done"] == 0.4
    assert tt.note(a["key"], answer={"signals": 3}, now=1005.0)
    got = tt.ask("u2", spec(80), now=2000.0)
    assert (got["state"], got["answer"], got["built_at"]) == ("done", {"signals": 3}, 1005.0)
    assert tt.note(a["key"], reason="late", now=2001.0) is False
    # a week later it is asked again, and the old answer stays readable meanwhile
    again = tt.ask("u2", spec(80), now=1005.0 + tt.FRESH_S + 1)
    assert again["state"] == "queued" and again["answer"] == {"signals": 3}


def test_a_job_the_worker_dropped_is_handed_out_again_then_given_up(store):
    key = tt.ask("u", spec(80), now=0.0)["key"]
    now = 1.0
    for _ in range(tt.TRIES):
        assert tt.take(now=now)["key"] == key
        assert tt.take(now=now + 1) is None
        now += tt.STALE_S + 2
    assert tt.take(now=now) is None
    assert tt.get(key)["state"] == "failed" and "Try it again" in tt.get(key)["reason"]
    assert tt.ask("u", spec(80), now=now + 1)["state"] == "queued"


def test_a_member_may_wait_for_three_at_once(store):
    for n in range(tt.WAITING_MAX):
        tt.ask("u", spec(n))
    with pytest.raises(tt.TestRefused, match="still running"):
        tt.ask("u", spec(50))
    assert tt.ask("someone else", spec(50))["state"] == "queued"
    assert tt.ask("u", spec(0))["state"] == "queued"                      # one already asked for is still answered


# ── the routes ────────────────────────────────────────────────────────────────────────────────────────────────────────

def client(plan=None):
    app = FastAPI()
    app.include_router(route.router)
    if plan:
        for dep in (get_current_user, get_current_user_with_plan):
            app.dependency_overrides[dep] = lambda: {"id": "u", "role": "member", "plan": plan}
    return TestClient(app)


def test_the_member_routes_are_paid_and_the_internal_ones_take_the_secret(store, monkeypatch):
    monkeypatch.setenv("PUSH_SECRET", "placeholder")
    inner = "/api/research/table-test/internal/"
    for c, code in ((client(), 401), (client("free"), 402)):
        assert c.post("/api/research/table-test", json={"spec": spec(80)}).status_code == code
        assert c.get("/api/research/table-test/" + "a" * 32).status_code == code
    paid = client("pro")
    for path in ("take", "note"):                                         # a member's session is not the worker's credential
        assert paid.post(inner + path, json={}).status_code == 401
        assert paid.post(inner + path, json={}, headers={"Authorization": "Bearer wrong"}).status_code == 401
    key = paid.post("/api/research/table-test", json={"spec": spec(80)}).json()["key"]
    auth = {"Authorization": "Bearer placeholder"}
    assert paid.post(inner + "take", json={"wait": 0}, headers=auth).json()["job"]["key"] == key
    assert paid.post(inner + "take", json={"wait": 0}, headers=auth).json() == {"job": None}
    assert paid.post(inner + "note", json={"key": key, "answer": {"signals": 1}}, headers=auth).json() == {"ok": True}
    assert paid.get("/api/research/table-test/" + key).json()["answer"] == {"signals": 1}
    assert paid.get("/api/research/table-test/nope").status_code == 404
    assert paid.post(inner + "note", json={"key": "nope"}, headers=auth).status_code == 400
    r = paid.post("/api/research/table-test", json={"spec": {}})
    assert r.status_code == 422 and "at least one rule" in r.json()["detail"]


# ── the worker's child ────────────────────────────────────────────────────────────────────────────────────────────────

def test_the_child_reads_the_archive_and_the_bars_and_writes_the_answer(tmp_path, monkeypatch, capsys):
    from api.services import bars_sqlite, table_test_worker as w
    from api.services.screener import asof_archive, asof_scan
    days, fits, closes = many(n_weeks=36)
    closes["TWIN"] = [2.0 ** i for i in range(len(days))]                # a company's old ticker: not one of "every stock" that day
    db = tmp_path / "bars.db"
    with sqlite3.connect(db) as c:
        c.execute("CREATE TABLE ohlcv (ticker TEXT, tf TEXT, ts INTEGER, c REAL, PRIMARY KEY (ticker, tf, ts))")
        c.executemany("INSERT INTO ohlcv VALUES (?,?,?,?)", [(t, "D", d, x) for t, xs in {**closes, "SPY": [1.0] * len(days)}.items() for d, x in zip(days, xs)])
    monkeypatch.setattr(bars_sqlite, "_DB_PATH", str(db))
    monkeypatch.setattr(asof_archive, "available_sessions", lambda force=False: days)
    monkeypatch.setattr(asof_archive, "load", lambda s: type("S", (), {"tickers": sorted(closes)})())
    monkeypatch.setattr(asof_scan, "passing_on", lambda rules, s, statics, avail: list(fits[s]))
    monkeypatch.setattr(asof_scan, "stocks", lambda sess: [t for t in sess.tickers if t != "TWIN"])
    job = {"key": "a" * 32, "rules": {"filters": [RULE]}, "only": None, "statics": {},
           "phases": {"episodes": [], "first": "2030-01-01", "last": "2031-12-31"}}
    src, out = tmp_path / "job.json", tmp_path / "answer.json"
    src.write_text(json.dumps(job), encoding="utf-8")
    assert w.child(str(src), str(out)) == 0
    got = json.loads(out.read_text(encoding="utf-8"))
    assert got["signals"] == 72 and got["all"][0]["avg"] == 4.0 and got["all"][0]["base"] < 0.2
    assert capsys.readouterr().out.startswith("P 0.0")
    src.write_text(json.dumps({**job, "only": ["S1X0"]}), encoding="utf-8")
    assert w.child(str(src), str(out)) == 0 and json.loads(out.read_text(encoding="utf-8"))["signals"] == 1


def test_the_worker_posts_the_answer_or_that_it_could_not_be_finished(monkeypatch):
    from api.services import table_test_worker as w
    sent = []

    def call(path, body, timeout=60):
        if path == "/take":
            return {"job": {"key": "a" * 32, "rules": {"filters": []}}}
        sent.append(body)
        return {"ok": True}
    monkeypatch.setattr(w, "_call", call)
    real = w.subprocess.Popen
    good = "import sys,json;print('P 0.5',flush=True);json.dump({'signals':7},open(sys.argv[2],'w'))"
    for code, want in ((good, {"answer": {"signals": 7}}), ("import sys;sys.exit(3)", {"reason": "This test could not be finished. Try it again."})):
        monkeypatch.setattr(w.subprocess, "Popen", lambda a, _c=code, **k: real([sys.executable, "-c", _c, *a[3:]], **k))
        sent.clear()
        assert w.run_once() is True
        assert sent[-1] == {"key": "a" * 32, **want}
    assert w._site() == "http://web.railway.internal:8080"
