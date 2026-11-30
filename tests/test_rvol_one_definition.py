"""RVOL ONE DEFINITION (2026-11-30): regular-hours 5m volume over the usual regular-hours 5m volume by the
same minute, end to end.

    rvol = rth_cum(through) / (avg_rth_total_30 * share(m_through))

What these pin, each with the case that would go the other way:
  * at 16:00 the formula IS today's regular-hours total / the average regular-hours total (the nightly's
    level is the mean of the 78-bar sums, and the share at the close is 1);
  * nothing divides before the first bucket closes (pre-market, 09:30-09:35, the suppressed first minutes);
  * a name off the live feed (or with no nightly level) keeps the OLD formula and is FLAGGED approximate;
  * bars-api's route never takes the store write lock, reads on a read-only connection, answers on a
    FOLLOWER (the leader forwards it, and refuses a forwarded one), and runs ONE SQL per sweep;
  * the web side reads bars-api once per cache period, never per request.

Every fixture is a tmp database and in-memory bars; nothing reads C:\\data or the network.
"""
from __future__ import annotations

import ast
import inspect
import io
import json
import sqlite3
import urllib.error
from datetime import date, datetime

import pytest
from zoneinfo import ZoneInfo

from api.services import bars_api_roles, rth_volume, rth_volume_feed
from api.services.screener import live_tier, snapshot_db, volume_curve as vc

ET = ZoneInfo("America/New_York")
N = vc.BARS_PER_SESSION
DAY = date(2026, 11, 30)                     # a Monday, a full session
U_SHAPE = [30 if k < 6 else 25 if k > N - 7 else 10 for k in range(N)]


def _night():
    return int(datetime(2026, 12, 1, 3, 0, tzinfo=ET).timestamp())


NIGHT = _night()                             # 03:00 ET: the nightly window, where the level read may run


def _ts(d, hh, mm):
    return int(datetime(d.year, d.month, d.day, hh, mm, tzinfo=ET).timestamp())


def _bars_for(d, vols):
    t0 = _ts(d, 9, 30)
    return [(t0 + k * 300, 1, 1, 1, 1, v) for k, v in enumerate(vols)]


@pytest.fixture
def db(tmp_path, monkeypatch):
    monkeypatch.setenv("SCREENER_DB_PATH", str(tmp_path / "s.db"))
    vc._PAYLOAD_CACHE.clear()
    snapshot_db.init_db()
    return tmp_path


@pytest.fixture(autouse=True)
def _fresh_caches():
    rth_volume.reset_for_tests()
    rth_volume_feed.reset_for_tests()
    yield
    rth_volume.reset_for_tests()
    rth_volume_feed.reset_for_tests()


# --------------------------------------------------------------------------- #
# the formula, at the close and before the open
# --------------------------------------------------------------------------- #

def test_at_1600_the_formula_is_todays_rth_total_over_the_average_rth_total(db, monkeypatch):
    """The nightly stores the mean of each session's 78-bar sum; at 16:00 the share is 1, so RVOL is the
    two totals' ratio exactly, whatever the curve's shape."""
    monkeypatch.setattr(vc, "MIN_SAMPLES", 20)
    sessions = vc.full_sessions_before(DAY, vc.RTH_AVG_SESSIONS)
    assert len(sessions) == 30
    # each session a different size, so a mean over the wrong window (20, not 30) cannot pass
    scale = {d: 1 + i for i, d in enumerate(sessions)}

    def get_bars_since(ticker, tf, since):
        out = []
        for d in sessions:
            out.extend(_bars_for(d, [v * scale[d] for v in U_SHAPE]))
        return [b for b in out if b[0] > since]

    r = vc.build_nightly(DAY, tickers=["AAA"], get_bars_since=get_bars_since, get_rth_levels=lambda days: {})
    assert r["stored"] is True and r["rth_avgs"] == 1
    want_avg = sum(sum(U_SHAPE) * scale[d] for d in sessions) / 30
    avg = vc.ticker_rth_avgs()["AAA"]
    assert avg == pytest.approx(want_avg)
    # the curve itself is unchanged by the wider fetch: the last SESSIONS sessions only
    assert r["sessions"] == vc.SESSIONS and r["first_session"] == int(sessions[-vc.SESSIONS].strftime("%Y%m%d"))

    today_total = 2.5 * sum(U_SHAPE) * 7
    clock = vc.through_clock(_ts(DAY, 16, 0))
    assert clock == (390.0, 390)
    market, own = vc.shares_at_clock(clock, vc.latest_curve(), vc.ticker_knots())
    assert market == 1.0 and own.get("AAA") == 1.0
    assert vc.rvol_rth(today_total, avg, own["AAA"]) == round(today_total / want_avg, 2)
    # and the client payload carries the same level for the asked symbol
    assert vc.client_payload(tickers=["aaa"])["ticker_rth_avg"] == {"AAA": round(want_avg)}


def test_mid_session_the_share_is_read_at_the_end_of_the_last_closed_bucket(db):
    curve = [m / 390 for m in range(391)]
    clock = vc.through_clock(_ts(DAY, 12, 0))
    assert clock == (150.0, 390)
    market, _ = vc.shares_at_clock(clock, curve, {})
    assert market == pytest.approx(150 / 390)
    # an ordinary day: today's cum by 12:00 is the usual share of the usual total -> 1.0
    assert vc.rvol_rth(1_000_000 * 150 / 390, 1_000_000, market) == 1.0


@pytest.mark.parametrize("hh,mm", [(4, 0), (9, 0), (9, 30), (9, 34), (9, 40)])
def test_no_division_before_the_first_buckets_and_the_suppressed_minutes(hh, mm):
    now = _ts(DAY, hh, mm)
    bounds = rth_volume.session_bounds(DAY)
    thr = rth_volume.through_ts(now, now * 1000, bounds)
    curve = [m / 390 for m in range(391)]
    market, own = vc.shares_at_clock(vc.through_clock(thr), curve, {"X": [k / N for k in range(N + 1)]})
    assert market is None and own == {}
    assert vc.rvol_rth(123, 1000, market) is None
    if (hh, mm) < (9, 35):
        assert thr is None                     # no closed bucket: bars-api sums nothing


def test_through_is_the_latest_closed_and_PROVEN_bucket():
    bounds = rth_volume.session_bounds(DAY)
    now = _ts(DAY, 10, 7) + 30
    # the stream has delivered through 10:06 -> the 10:05 bucket is open, so through = 10:05
    assert rth_volume.through_ts(now, (_ts(DAY, 10, 6)) * 1000, bounds) == _ts(DAY, 10, 5)
    # the stream lags: newest delivered minute 10:03 -> only through 10:00 is proven
    assert rth_volume.through_ts(now, (_ts(DAY, 10, 3)) * 1000, bounds) == _ts(DAY, 10, 0)
    # after the close: capped at 16:00
    assert rth_volume.through_ts(_ts(DAY, 17, 0), _ts(DAY, 16, 59) * 1000, bounds) == _ts(DAY, 16, 0)
    # no watermark, or not a session day: nothing
    assert rth_volume.through_ts(now, None, bounds) is None
    assert rth_volume.session_bounds(date(2026, 11, 29)) is None          # a Sunday


# --------------------------------------------------------------------------- #
# the screener live tier: exact vs the flagged fallback
# --------------------------------------------------------------------------- #

def _ctx():
    return {"through_ts": _ts(DAY, 12, 0), "vol": {"AAA": 500_000, "ZERO": 0, "NOLVL": 9},
            "market": 0.4, "own": {"AAA": 0.5}, "avg": {"AAA": 1_000_000, "ZERO": 50_000}}


def test_a_covered_name_with_a_level_divides_rth_by_rth_and_the_rest_fall_back():
    rth = _ctx()
    assert live_tier.rth_args(rth, "aaa") == (500_000, 1_000_000, 0.5)          # its own share
    assert live_tier.rth_args(rth, "ZERO") == (0, 50_000, 0.4)                  # the market share; zero is an answer
    assert live_tier.rth_args(rth, "NOLVL") is None                              # no nightly level -> approximate
    assert live_tier.rth_args(rth, "OFFFEED") is None                            # not on the live feed -> approximate
    assert live_tier.rth_args(None, "AAA") is None
    assert vc.rvol_rth(*live_tier.rth_args(rth, "ZERO")) == 0.0


def test_derive_row_uses_the_rth_formula_when_given_and_the_old_one_otherwise(monkeypatch):
    seen = []
    monkeypatch.setattr(vc, "rvol_rth", lambda *a: seen.append(("rth", a)) or 1.11)
    monkeypatch.setattr(vc, "rvol", lambda *a: seen.append(("old", a)) or 0.77)
    monkeypatch.setattr(live_tier, "sanity_reason", lambda *a: None)
    anchor = {c: None for c in live_tier.LIVE_COLUMNS}
    anchor.update(price=10.0, avg_volume_30d=2_000_000)
    quote = {"last_price": 10.5, "prev_close": 10.0, "today_vol": 900_000}
    got = live_tier.derive_row(anchor, quote, 20261130, 0.0, volume_share=0.3, rth=(500_000, 1_000_000, 0.5))
    assert got["rvol_live"] == 1.11 and seen == [("rth", (500_000, 1_000_000, 0.5))]
    seen.clear()
    got = live_tier.derive_row(anchor, quote, 20261130, 0.0, volume_share=0.3, rth=None)
    assert got["rvol_live"] == 0.77 and seen == [("old", (900_000, 2_000_000, 0.3))]
    seen.clear()
    got = live_tier.derive_row(anchor, quote, 20261130, 0.0, volume_share=None, rth=None)
    assert got["rvol_live"] is None and seen == []                     # pre-09:45: never divide


def test_the_sweep_counts_exact_and_approximate_rows():
    src = inspect.getsource(live_tier._sweep_locked)
    assert 'receipt["rows_rvol_exact" if exact is not None else "rows_rvol_approx"] += 1' in src
    blank = live_tier._blank_receipt()
    assert {"rvol_rth_through", "rows_rvol_exact", "rows_rvol_approx"} <= set(blank)


# --------------------------------------------------------------------------- #
# /api/live-prices fields
# --------------------------------------------------------------------------- #

def test_live_prices_fields_flag_the_fallback():
    snap = {"through_ts": _ts(DAY, 12, 0), "vol": {"AAA": 5}}
    assert rth_volume_feed.fields("aaa", snap) == {"rth_vol": 5, "rth_through": _ts(DAY, 12, 0),
                                                   "rvol_approx": False}
    assert rth_volume_feed.fields("BBB", snap)["rvol_approx"] is True          # not on the live feed
    assert rth_volume_feed.fields("AAA", None)["rvol_approx"] is True          # no answer at all
    pre = rth_volume_feed.fields("AAA", {"through_ts": None, "vol": {}})
    assert pre == {"rth_vol": None, "rth_through": None, "rvol_approx": False}  # before the first bucket


def test_the_web_reads_bars_api_once_per_cache_period_never_per_request(monkeypatch):
    calls = []
    now = _ts(DAY, 12, 0) + 10
    monkeypatch.setattr(rth_volume_feed, "fetch",
                        lambda: calls.append(1) or {"through_ts": _ts(DAY, 12, 0), "as_of": now, "vol": {"A": 1}})
    for i in range(50):                         # a sweep and 49 requests inside one period
        rth_volume_feed.snapshot(wait=True, now_s=now + i * 0.5)
    assert len(calls) == 1
    assert rth_volume_feed.snapshot(wait=True, now_s=now + 31)["vol"] == {"A": 1}
    assert len(calls) == 2
    # a request never blocks: it serves what is held and starts ONE background refresh
    assert rth_volume_feed.snapshot(wait=False, now_s=now + 40)["vol"] == {"A": 1}


def test_concurrent_callers_in_one_period_share_ONE_read(monkeypatch):
    """The sweep and a burst of requests arriving together: the first fetches, the rest wait for it."""
    import threading
    import time as _t
    calls = []
    now = _ts(DAY, 12, 0) + 10

    def slow():
        calls.append(1)
        _t.sleep(0.3)
        return {"through_ts": _ts(DAY, 12, 0), "as_of": now, "vol": {"A": 1}}
    monkeypatch.setattr(rth_volume_feed, "fetch", slow)
    # the race the inner guard exists for, made deterministic: two callers that BOTH saw "due" before either
    # fetched (the outer check in `snapshot` is not under the fetch lock) still make ONE read
    rth_volume_feed._refresh(now)
    rth_volume_feed._refresh(now + 1)
    assert len(calls) == 1
    rth_volume_feed.reset_for_tests()
    calls.clear()
    go = threading.Barrier(12)

    def caller():
        go.wait()
        rth_volume_feed.snapshot(wait=True, now_s=now)
    ts = [threading.Thread(target=caller) for _ in range(12)]
    for t in ts:
        t.start()
    for t in ts:
        t.join(5)
    assert len(calls) == 1


def test_a_failed_read_serves_nothing_stale_from_another_day(monkeypatch):
    monkeypatch.setattr(rth_volume_feed, "fetch",
                        lambda: {"through_ts": _ts(DAY, 15, 55), "as_of": _ts(DAY, 15, 55), "vol": {"A": 1}})
    assert rth_volume_feed.snapshot(wait=True, now_s=_ts(DAY, 15, 55)) is not None

    def boom():
        raise RuntimeError("down")
    monkeypatch.setattr(rth_volume_feed, "fetch", boom)
    nxt = _ts(date(2026, 12, 1), 9, 50)
    assert rth_volume_feed.snapshot(wait=True, now_s=nxt) is None             # yesterday's numbers: never


# --------------------------------------------------------------------------- #
# bars-api: the route
# --------------------------------------------------------------------------- #

def _store(path):
    c = sqlite3.connect(path)
    c.execute("CREATE TABLE ohlcv (ticker TEXT, tf TEXT, ts INTEGER, o REAL, h REAL, l REAL, c REAL, v REAL,"
              " PRIMARY KEY (ticker, tf, ts)) WITHOUT ROWID")
    rows = []
    for k in range(N):
        t = _ts(DAY, 9, 30) + k * 300
        rows += [("AAA", "5", t, 1, 1, 1, 1, 100), ("BBB", "5", t, 1, 1, 1, 1, 7), ("NOTCOV", "5", t, 1, 1, 1, 1, 9)]
    rows += [("AAA", "5", _ts(DAY, 9, 25), 1, 1, 1, 1, 10_000),          # pre-market: not regular hours
             ("AAA", "D", 20261130, 1, 1, 1, 1, 99_999_999)]               # the daily bar: never read
    c.executemany("INSERT INTO ohlcv VALUES (?,?,?,?,?,?,?,?)", rows)
    c.commit()
    c.close()


def test_one_sql_sums_only_regular_hours_closed_buckets_of_covered_names(tmp_path):
    p = str(tmp_path / "bars.db")
    _store(p)
    cov = lambda: (frozenset({"AAA", "BBB", "QUIET"}), _ts(DAY, 12, 3) * 1000)  # noqa: E731
    con = lambda: rth_volume._ro_connect(p)  # noqa: E731
    now = _ts(DAY, 12, 4)
    body = rth_volume.cached(now, coverage=cov, connect=con)
    assert body["through_ts"] == _ts(DAY, 12, 0)
    assert body["vol"] == {"AAA": 100 * 30, "BBB": 7 * 30, "QUIET": 0}        # 09:30..11:55, 30 buckets
    for i in range(20):                                                         # the rest of the sweep
        rth_volume.cached(now + i, coverage=cov, connect=con)
    assert rth_volume.STATS["sql"] == 1
    rth_volume.cached(now + 31, coverage=cov, connect=con)
    assert rth_volume.STATS["sql"] == 2


def test_the_route_reads_on_a_read_only_connection(tmp_path):
    p = str(tmp_path / "bars.db")
    _store(p)
    c = rth_volume._ro_connect(p)
    with pytest.raises(sqlite3.OperationalError):
        c.execute("DELETE FROM ohlcv")
    c.close()


def test_the_route_never_takes_the_write_lock(tmp_path, monkeypatch):
    """Behaviourally (the store's write lock refuses every acquire) and by source (no name of it, nor of the
    writer's thread connection, anywhere on the path)."""
    from api.services import bars_sqlite

    class Refuse:
        def __enter__(self):
            raise AssertionError("the store write lock was taken")
        acquire = __enter__
    monkeypatch.setattr(bars_sqlite, "_WRITE_LOCK", Refuse())
    monkeypatch.setattr(bars_sqlite, "_DB_PATH", str(tmp_path / "bars.db"))
    _store(str(tmp_path / "bars.db"))
    body = rth_volume.compute(_ts(DAY, 12, 4), coverage=lambda: (frozenset({"AAA"}), _ts(DAY, 12, 3) * 1000))
    assert body["vol"] == {"AAA": 3000}

    from api import bars_api_main
    route_src = inspect.getsource(bars_api_main._build_app)
    i = route_src.index('"/internal/rth-volume"')
    route = route_src[i:route_src.index("# The one-off reseal backfill", i)]
    for src in (inspect.getsource(rth_volume), route):
        assert "_WRITE_LOCK" not in src.replace("``bars_sqlite._WRITE_LOCK``", "")
        assert "_conn()" not in src


def _endpoint():
    from api import bars_api_main
    app = bars_api_main._build_app()
    return next(r.endpoint for r in app.routes if getattr(r, "path", None) == "/internal/rth-volume")


def _req(headers=None):
    from starlette.requests import Request
    h = [(k.lower().encode(), v.encode()) for k, v in (headers or {}).items()]
    return Request({"type": "http", "method": "GET", "path": "/internal/rth-volume", "headers": h,
                    "query_string": b""})


def test_the_leader_forwards_to_a_follower_and_refuses_a_forwarded_one(monkeypatch):
    ep = _endpoint()
    monkeypatch.setattr(bars_api_roles, "_role", "leader")
    monkeypatch.setattr(bars_api_roles, "leader_token", lambda: "tok")
    monkeypatch.setattr(rth_volume, "cached", lambda: pytest.fail("the LEADER computed it"))
    sent = []
    monkeypatch.setattr(bars_api_roles, "forward_to_follower",
                        lambda m, p, a: sent.append((m, p, a)) or (200, b'{"vol": {}, "role": "follower"}'))
    out = ep(_req({"authorization": "Bearer x"}), _svc={})
    assert out.status_code == 200 and sent == [("GET", "/internal/rth-volume", "Bearer x")]
    # the kernel handed the forwarded request back to the leader: refuse, so the forwarder retries
    out = ep(_req({bars_api_roles.FOLLOWER_HOP_HEADER: "tok"}), _svc={})
    assert out.status_code == bars_api_roles.FOLLOWER_MISS_STATUS
    # a caller without the leader's token cannot make the leader refuse: it is forwarded like any other
    out = ep(_req({bars_api_roles.FOLLOWER_HOP_HEADER: "guess"}), _svc={})
    assert out.status_code == 200 and len(sent) == 2


def test_a_follower_answers_it(monkeypatch):
    ep = _endpoint()
    monkeypatch.setattr(bars_api_roles, "_role", "follower")
    monkeypatch.setattr(bars_api_roles, "follower_read_scope", lambda own_fd=False: _Null())
    monkeypatch.setattr(bars_api_roles, "forward_to_follower", lambda *a, **k: pytest.fail("a follower forwarded"))
    monkeypatch.setattr(rth_volume, "cached", lambda: {"through_ts": 1, "as_of": 2, "vol": {"A": 3}})
    assert ep(_req({bars_api_roles.FOLLOWER_HOP_HEADER: "tok"}), _svc={})["vol"] == {"A": 3}


class _Null:
    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


def test_forward_to_follower_retries_until_a_follower_answers(monkeypatch):
    monkeypatch.setattr(bars_api_roles, "leader_token", lambda: "tok")
    answers = [421, 421, 200]
    seen = []

    class Resp(io.BytesIO):
        status = 200

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

    def opener(req, timeout):
        seen.append(req.get_header(bars_api_roles.FOLLOWER_HOP_HEADER.capitalize()) or
                    dict(req.header_items()).get("X-bars-follower-hop"))
        code = answers.pop(0)
        if code != 200:
            raise urllib.error.HTTPError(req.full_url, code, "leader", {}, io.BytesIO(b"{}"))
        return Resp(json.dumps({"role": "follower"}).encode())

    code, body = bars_api_roles.forward_to_follower("GET", "/internal/rth-volume", "Bearer x", port=1,
                                                    attempts=5, opener=opener)
    assert code == 200 and json.loads(body)["role"] == "follower"
    assert seen == ["tok", "tok", "tok"]
    # every attempt lands on the leader: 503, never the leader's own answer
    answers[:] = [421] * 4
    code, _ = bars_api_roles.forward_to_follower("GET", "/x", "", port=1, attempts=4, opener=opener)
    assert code == 503


def test_the_web_never_sums_minutes_itself():
    """The screener tier and /api/live-prices read bars-api's answer; neither touches the bars store."""
    for mod in (live_tier, rth_volume_feed):
        tree = ast.parse(inspect.getsource(mod))
        names = {n.attr for n in ast.walk(tree) if isinstance(n, ast.Attribute)}
        assert not names & {"get_bars_since", "get_bars", "_conn"}, mod.__name__


# --------------------------------------------------------------------------- #
# the LEVEL for every covered name, not just the nightly's liquid TOP_N
# --------------------------------------------------------------------------- #

def _level_store(path, plan):
    """``plan[ticker] = (n_complete, n_gappy)``: the newest sessions carry all 78 bars (volume 50 each), then
    ``n_gappy`` sessions that miss one bucket (a hole: never counted)."""
    c = sqlite3.connect(path)
    c.execute("CREATE TABLE ohlcv (ticker TEXT, tf TEXT, ts INTEGER, o REAL, h REAL, l REAL, c REAL, v REAL,"
              " PRIMARY KEY (ticker, tf, ts)) WITHOUT ROWID")
    sessions = vc.full_sessions_before(DAY, 30)
    rows = []
    for t, (full, gappy) in plan.items():
        for i, d in enumerate(reversed(sessions)):
            if i >= full + gappy:
                break
            for k in range(N):
                if i >= full and k == 40:
                    continue
                rows.append((t, "5", _ts(d, 9, 30) + k * 300, 1, 1, 1, 1, 50 * (1 + i % 3)))
    c.executemany("INSERT INTO ohlcv VALUES (?,?,?,?,?,?,?,?)", rows)
    c.commit()
    c.close()
    return sessions


def test_bars_api_answers_a_level_for_every_covered_name_in_one_sql(tmp_path):
    p = str(tmp_path / "bars.db")
    sessions = _level_store(p, {"MIDC": (30, 0), "GAPPY": (10, 20), "SHORT": (14, 0)})
    out = rth_volume.levels(sessions, tickers={"MIDC", "GAPPY", "SHORT", "NONE"}, now_s=NIGHT,
                            connect=lambda: rth_volume._ro_connect(p))
    assert rth_volume.STATS["sql"] == 1
    assert out["sessions"] == 30 and out["tickers"] == 4
    want = sum(50 * (1 + i % 3) * N for i in range(30)) / 30
    assert out["levels"]["MIDC"] == [30, round(want, 1)]
    # a thin name's missing bucket is zero volume (the numerator's convention), so its quiet sessions still
    # count: GAPPY has 30. SHORT has 14 < 15 sessions; NONE has no bars at all.
    assert set(out["levels"]) == {"MIDC", "GAPPY"}
    gappy = sum(50 * (1 + i % 3) * (N if i < 10 else N - 1) for i in range(30)) / 30
    assert out["levels"]["GAPPY"] == [30, round(gappy, 1)]
    # the SAME definition as the nightly's own per-name level, for both shapes
    for t, w in (("MIDC", want), ("GAPPY", gappy)):
        bars = [(r, 1, 1, 1, 1, v) for r, v in sqlite3.connect(p).execute(
            "SELECT ts, v FROM ohlcv WHERE ticker=? ORDER BY ts", (t,))]
        assert vc.rth_avg_from_totals(vc.rth_totals_from_bars(bars, sessions)) == (30, pytest.approx(w))


def test_the_levels_sql_seeks_the_key_and_never_scans_the_table(tmp_path):
    p = str(tmp_path / "bars.db")
    sessions = _level_store(p, {"MIDC": (30, 0)})
    c = rth_volume._ro_connect(p)
    bounds = [rth_volume.session_bounds(d) for d in sessions]
    sql = rth_volume.LEVELS_SQL.format(vals=",".join("(?, ?)" for _ in bounds))
    plan = " | ".join(r[-1] for r in c.execute("EXPLAIN QUERY PLAN " + sql,
                                                [x for b in bounds for x in b] + [json.dumps(["MIDC"])]))
    c.close()
    assert "SEARCH b USING PRIMARY KEY" in plan, plan
    assert "SCAN b" not in plan, plan


def test_a_covered_mid_cap_outside_the_top_300_gets_the_EXACT_formula(db, monkeypatch):
    """The nightly's own loop reads only the liquid TOP_N ("AAA" here); MIDC is covered live but not in it. Its
    level comes from bars-api, so the live tier divides it exactly and the client payload carries the level."""
    monkeypatch.setattr(vc, "MIN_SAMPLES", 20)
    sessions = vc.full_sessions_before(DAY, vc.RTH_AVG_SESSIONS)
    asked = []

    def get_bars_since(ticker, tf, since):
        assert ticker == "AAA", "the nightly read a name outside its liquid set"
        out = []
        for d in sessions:
            out.extend(_bars_for(d, U_SHAPE))
        return [b for b in out if b[0] > since]
    r = vc.build_nightly(DAY, tickers=["AAA"], get_bars_since=get_bars_since,
                         get_rth_levels=lambda days: asked.append(list(days)) or {"MIDC": (30, 80_000.0),
                                                                                    "THIN": (9, 10.0)})
    assert asked == [sessions]                          # ONE read, for the 30 full sessions
    assert r["stored"] and r["rth_avgs_from_bars_api"] == 1 and r["rth_avgs"] == 2
    lv = vc.ticker_rth_avgs()
    assert lv["MIDC"] == 80_000.0 and "THIN" not in lv and lv["AAA"] == pytest.approx(sum(U_SHAPE))
    rth = {"through_ts": _ts(DAY, 12, 0), "vol": {"MIDC": 24_000}, "market": 0.4, "own": {}, "avg": lv}
    assert live_tier.rth_args(rth, "MIDC") == (24_000, 80_000.0, 0.4)          # exact, not the fallback
    assert vc.rvol_rth(*live_tier.rth_args(rth, "MIDC")) == 0.75
    assert vc.client_payload(tickers=["MIDC"])["ticker_rth_avg"] == {"MIDC": 80_000}


def test_a_bars_api_outage_keeps_the_liquid_names_exact(db, monkeypatch):
    monkeypatch.setattr(vc, "MIN_SAMPLES", 20)
    sessions = vc.full_sessions_before(DAY, vc.RTH_AVG_SESSIONS)

    def get_bars_since(ticker, tf, since):
        return [b for d in sessions for b in _bars_for(d, U_SHAPE) if b[0] > since]

    def down(days):
        raise RuntimeError("bars-api down")
    r = vc.build_nightly(DAY, tickers=["AAA"], get_bars_since=get_bars_since, get_rth_levels=down)
    assert r["stored"] and r["rth_avgs_from_bars_api"] == 0 and set(vc.ticker_rth_avgs()) == {"AAA"}
    # a night that DID read bars-api, then a resume build that finished in session (bars-api refuses: {}):
    # the previous build's levels are carried forward, never dropped to the liquid names only
    vc.build_nightly(DAY, tickers=["AAA"], get_bars_since=get_bars_since,
                     get_rth_levels=lambda days: {"MIDC": (30, 80_000.0)})
    r = vc.build_nightly(DAY, tickers=["AAA"], get_bars_since=get_bars_since, get_rth_levels=lambda days: {})
    assert r["rth_levels_carried"] == 1
    assert vc.ticker_rth_avgs()["MIDC"] == 80_000.0 and "AAA" in vc.ticker_rth_avgs()


def test_the_levels_route_runs_on_a_follower_too(monkeypatch):
    from api import bars_api_main
    app = bars_api_main._build_app()
    ep = next(r.endpoint for r in app.routes if getattr(r, "path", None) == "/internal/rth-avg")
    monkeypatch.setattr(bars_api_roles, "_role", "leader")
    monkeypatch.setattr(bars_api_roles, "leader_token", lambda: "tok")
    monkeypatch.setattr(rth_volume, "levels_cached", lambda days: pytest.fail("the LEADER computed it"))
    sent = []
    monkeypatch.setattr(bars_api_roles, "forward_to_follower",
                        lambda m, p, a, timeout_s=None: sent.append((p, timeout_s)) or (200, b'{"levels": {}}'))
    assert ep(_req(), days="20261125,20261124", part=3, parts=8, _svc={}).status_code == 200
    assert sent == [("/internal/rth-avg?days=20261125,20261124&part=3&parts=8", 120.0)]   # not the 10 s default
    monkeypatch.setattr(bars_api_roles, "_role", "follower")
    monkeypatch.setattr(bars_api_roles, "follower_read_scope", lambda own_fd=False: _Null())
    monkeypatch.setattr(rth_volume, "levels_cached",
                        lambda days, part, parts: {"levels": {"X": [20, 1.0]}, "n": len(days), "p": (part, parts)})
    got = ep(_req(), days="20261125,20261124", part=1, parts=4, _svc={})
    assert got["n"] == 2 and got["p"] == (1, 4)


def test_the_parts_partition_the_universe_and_a_failed_part_keeps_the_rest(tmp_path, monkeypatch):
    p = str(tmp_path / "bars.db")
    names = {f"N{i:02d}": (30, 0) for i in range(13)}
    sessions = _level_store(p, names)
    seen = []
    for part in range(4):
        lv = rth_volume.levels(sessions, tickers=set(names), part=part, parts=4, now_s=NIGHT,
                               connect=lambda: rth_volume._ro_connect(p))["levels"]
        seen.append(set(lv))
    assert set().union(*seen) == set(names) and sum(len(x) for x in seen) == len(names)   # disjoint, complete
    # the web side: one request per part; a failed part costs only its own names
    import httpx

    class R:
        def __init__(self, code, body):
            self.status_code, self._b = code, body

        def json(self):
            return self._b
    calls = []

    def fake_get(url, params=None, headers=None, timeout=None):
        calls.append(params["part"])
        if params["part"] == 1:
            return R(503, {})
        return R(200, {"levels": {f"P{params['part']}": [20, 5.0]}})
    monkeypatch.setenv("BARS_ORIGIN_URL", "http://bars.invalid")
    monkeypatch.setattr(httpx, "get", fake_get)
    monkeypatch.setattr(rth_volume_feed, "LEVELS_PARTS", 3)
    assert rth_volume_feed.fetch_levels(sessions) == {"P0": (20, 5.0), "P2": (20, 5.0)}
    assert calls == [0, 1, 2]


# --------------------------------------------------------------------------- #
# ⛔ the level read never runs in session (bars-api's volume is IOPS-capped; it is a ~99 s cold read)
# --------------------------------------------------------------------------- #

@pytest.mark.parametrize("when,refused", [
    (_ts(DAY, 3, 0), False),          # the nightly window
    (_ts(DAY, 8, 59), False),
    (_ts(DAY, 9, 0), True),           # 30 minutes before the open
    (_ts(DAY, 12, 0), True),
    (_ts(DAY, 16, 29), True),         # 30 minutes after the close
    (_ts(DAY, 16, 30), False),
    (_ts(date(2026, 11, 29), 12, 0), False),   # a Sunday: no session to protect
    (_ts(date(2026, 11, 27), 13, 15), True),   # the half-day: closes 13:00, refused to 13:30
    (_ts(date(2026, 11, 27), 13, 30), False),
])
def test_the_level_read_is_refused_in_the_session_window(when, refused, tmp_path):
    assert (rth_volume.levels_refused(when) == "in_session") is refused
    p = str(tmp_path / "bars.db")
    sessions = _level_store(p, {"MIDC": (30, 0)})
    opened = []
    if refused:
        with pytest.raises(rth_volume.LevelsInSession):
            rth_volume.levels(sessions, tickers={"MIDC"}, now_s=when,
                              connect=lambda: opened.append(1) or rth_volume._ro_connect(p))
        assert opened == [] and rth_volume.STATS["sql"] == 0          # refused BEFORE any connection or SQL
    else:
        assert "MIDC" in rth_volume.levels(sessions, tickers={"MIDC"}, now_s=when,
                                           connect=lambda: rth_volume._ro_connect(p))["levels"]


def test_the_route_answers_409_in_session_and_the_nightly_stops_asking(monkeypatch):
    from api import bars_api_main
    app = bars_api_main._build_app()
    ep = next(r.endpoint for r in app.routes if getattr(r, "path", None) == "/internal/rth-avg")
    monkeypatch.setattr(bars_api_roles, "_role", "follower")
    monkeypatch.setattr(bars_api_roles, "follower_read_scope", lambda own_fd=False: _Null())
    monkeypatch.setattr(rth_volume, "levels_refused", lambda now_s=None: "in_session")
    monkeypatch.setattr(rth_volume, "_ro_connect", lambda p: pytest.fail("a connection was opened in session"))
    out = ep(_req(), days="20261125", part=0, parts=1, _svc={})
    assert out.status_code == 409
    import httpx
    calls = []

    class R:
        status_code = 409

        def json(self):
            return {}
    monkeypatch.setenv("BARS_ORIGIN_URL", "http://bars.invalid")
    monkeypatch.setattr(httpx, "get", lambda *a, **k: calls.append(k["params"]["part"]) or R())
    assert rth_volume_feed.fetch_levels([DAY]) == {} and calls == [0]          # one refused ask, not eight
