"""Chart IQ v6 nightly pack (api/services/chart_iq/pack_v6.py), its route read, its pod jobs and the builder's pieces
(tools/chart_iq_nightly_v6.py).

Synthetic only: made-up payloads and a made-up bars.db in tmp_path, a fake S3. No C:/data, no network, no real chart.
"""
from __future__ import annotations

import gzip
import importlib.util
import io
import os
import sqlite3
import uuid

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.middleware.auth_middleware import get_current_user_with_plan
from api.routers import chart_iq as R
from api.services.chart_iq import pack_v6 as P
from api.services.chart_iq import state as S

MEMBER = {"id": "m1", "role": "member", "plan": "pro"}
ADMIN = {"id": "a1", "role": "admin", "plan": "pro"}


def fake6(ticker="ABC", asof="2026-11-30", version=None, read_line="packed"):
    from api.services.chart_iq.v6 import VERSION
    return {"engine": "v6", "version": version or VERSION, "ui_version": "ciq-ui-1", "ticker": ticker, "asof": asof,
            "window": [asof, asof], "bars": [{"t": asof, "o": 1, "h": 2, "l": 0.5, "c": 1.5, "v": 9}],
            "read_line": read_line, "trend_state": {"label": "Uptrend", "tone": "up"}, "cycle_now": None, "candle_now": None,
            "notes": [], "card": {}, "budget": {}, "series": {}, "validated": True, "built_s": 0.1,
            "areas": {"sr": [], "trend": [], "pattern": [], "candle": [], "cycle": [], "gap": []},
            "debug": {"errors": ["x"]}, "timing": {"total": 1}}


def make_pack(path, day="2026-11-30", tickers=("ABC",), version=None, history=()):
    c = sqlite3.connect(path)
    P.ensure_schema(c)
    for t in tickers:
        p = fake6(t, day, version)
        P.put_read(c, p, 0.0)
        S.write_rows(c, [S.row_from_payload(p)])
    for d in history:
        S.write_rows(c, [S.row_from_payload(fake6(t, d, version)) for t in tickers])
    from api.services.chart_iq.v6 import VERSION
    P.put_meta(c, {"day": day, "ok": len(tickers), "version": version or VERSION, "source": "pc"})
    c.commit()
    c.close()
    return path


@pytest.fixture(autouse=True)
def clean(monkeypatch):
    for k in ("CHART_IQ_ENABLED", "CHART_IQ_MEMBERS_ENABLED", "CHART_IQ_V6_PACK_ENABLED", "CHART_IQ_V6_PACK_DB",
              "CHART_IQ_PACK_ENABLED", "CHART_IQ_PACK_DB"):
        monkeypatch.delenv(k, raising=False)
    from api.services.cache import TTLCache
    monkeypatch.setattr(R, "_CACHE", TTLCache(max_size=50))
    monkeypatch.setattr(P, "_today", lambda: "2026-12-01")
    monkeypatch.setattr(P, "_market_day", lambda: None)


def on(monkeypatch):
    monkeypatch.setenv("CHART_IQ_ENABLED", "1")
    monkeypatch.setenv("CHART_IQ_V6_PACK_ENABLED", "1")


# ------------------------------------------------------------------------------------------------- store / get

def test_body_round_trips_without_debug_or_timing():
    p = fake6()
    got = P.decode_body(P.encode_body(p))
    assert "debug" not in got and "timing" not in got
    assert got == {k: v for k, v in p.items() if k not in ("debug", "timing")}


def test_get_serves_only_a_fresh_read_of_the_serving_version_while_armed(tmp_path, monkeypatch):
    monkeypatch.setenv("CHART_IQ_V6_PACK_DB", make_pack(str(tmp_path / "p.db"), tickers=("ABC",)))
    assert P.get("ABC") is None                                       # flag off: never served
    on(monkeypatch)
    assert P.get("abc")["read_line"] == "packed"
    assert P.get("XYZ") is None                                       # not in the pack
    assert P.get("ABC", today="2026-12-20") is None                   # older than STALE_DAYS
    assert P.get("ABC", version="v9.99") is None                      # another engine build: never its read
    monkeypatch.setenv("CHART_IQ_ENABLED", "0")
    assert P.get("ABC") is None                                       # Chart IQ itself off


def test_a_pack_behind_the_pods_own_latest_session_is_never_served(tmp_path, monkeypatch):
    monkeypatch.setenv("CHART_IQ_V6_PACK_DB", make_pack(str(tmp_path / "p.db"), tickers=("ABC",)))
    on(monkeypatch)
    asof = P._reader().execute("SELECT asof FROM reads WHERE ticker='ABC'").fetchone()[0]
    monkeypatch.setattr(P, "_market_day", lambda: asof)
    assert P.get("ABC")["read_line"] == "packed"                      # same session as the live read: served
    nxt = (__import__("datetime").date.fromisoformat(asof) + __import__("datetime").timedelta(days=1)).isoformat()
    monkeypatch.setattr(P, "_market_day", lambda: nxt)
    assert P.get("ABC") is None                                       # the bars moved on: live compute answers


def test_a_pack_built_by_another_version_is_ignored(tmp_path, monkeypatch):
    monkeypatch.setenv("CHART_IQ_V6_PACK_DB", make_pack(str(tmp_path / "p.db"), version="v6.0-old"))
    on(monkeypatch)
    assert P.get("ABC") is None


def test_the_v6_pack_lives_beside_the_v4_pack_never_in_it(tmp_path, monkeypatch):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    from api.services.chart_iq import pack
    assert os.path.basename(P._path()) == "chart_iq_pack_v6.db" and os.path.basename(pack._path()) == "chart_iq_pack.db"
    assert P.R2_PREFIX != pack.R2_PREFIX and P._current_marker() != pack._current_marker()


def test_status_and_state_are_read_from_the_installed_pack(tmp_path, monkeypatch):
    monkeypatch.setenv("CHART_IQ_V6_PACK_DB", make_pack(str(tmp_path / "p.db"), tickers=("ABC", "DEF"),
                                                       history=("2026-11-27",)))
    on(monkeypatch)
    st = P.status()
    assert st["rows"] == 2 and st["day"] == "2026-11-30" and st["state_sessions"] == 2
    assert S.sessions() == ["2026-11-30", "2026-11-27"] and S.latest("DEF")["asof"] == "2026-11-30"


# ------------------------------------------------------------------------------------------------- the route

def client(user, monkeypatch):
    app = FastAPI()
    app.include_router(R.router)
    app.dependency_overrides[get_current_user_with_plan] = lambda: user
    monkeypatch.setattr(R, "is_paid_user", lambda u: True)
    return TestClient(app)


def test_route_answers_a_latest_v6_read_from_the_pack_without_computing(tmp_path, monkeypatch):
    from api.services.chart_iq import pipeline
    monkeypatch.setenv("CHART_IQ_FEEDBACK_DB", str(tmp_path / "fb.db"))
    monkeypatch.setenv("CHART_IQ_V6_PACK_DB", make_pack(str(tmp_path / "p.db"), tickers=("ABC",)))
    on(monkeypatch)
    monkeypatch.setenv("CHART_IQ_MEMBERS_ENABLED", "1")

    def boom(*a, **k):
        raise AssertionError("the live pipeline ran for a packed ticker")
    monkeypatch.setattr(pipeline, "analyze_v6", boom)
    j = client(MEMBER, monkeypatch).get("/api/chart-iq/ABC").json()
    assert j["read_line"] == "packed" and "debug" not in j and j["bars"]
    adm = client(ADMIN, monkeypatch).get("/api/chart-iq/ABC").json()
    assert adm["timing"]["served"] in ("pack", "cache")

    monkeypatch.setattr(pipeline, "analyze_v6", lambda t, d=None, opts=None: fake6(t, read_line="live"))
    c = client(MEMBER, monkeypatch)
    assert c.get("/api/chart-iq/XYZ").json()["read_line"] == "live"                      # not packed: live
    assert c.get("/api/chart-iq/ABC?date=2026-11-30").json()["read_line"] == "live"      # a date asked: always live


def test_route_computes_live_when_the_pack_flag_is_off_or_the_version_moved(tmp_path, monkeypatch):
    from api.services.chart_iq import pipeline
    monkeypatch.setenv("CHART_IQ_FEEDBACK_DB", str(tmp_path / "fb.db"))
    monkeypatch.setenv("CHART_IQ_V6_PACK_DB", make_pack(str(tmp_path / "p.db"), tickers=("ABC",), version="v6.0-old"))
    monkeypatch.setenv("CHART_IQ_ENABLED", "1"); monkeypatch.setenv("CHART_IQ_MEMBERS_ENABLED", "1")
    monkeypatch.setattr(pipeline, "analyze_v6", lambda t, d=None, opts=None: fake6(t, read_line="live"))
    assert client(MEMBER, monkeypatch).get("/api/chart-iq/ABC").json()["read_line"] == "live"   # flag off
    monkeypatch.setenv("CHART_IQ_V6_PACK_ENABLED", "1")
    monkeypatch.setattr(R, "_CACHE", __import__("api.services.cache", fromlist=["TTLCache"]).TTLCache(max_size=50))
    assert client(MEMBER, monkeypatch).get("/api/chart-iq/ABC").json()["read_line"] == "live"   # old build's pack


def test_pack_status_carries_the_v6_block_only_when_armed(tmp_path, monkeypatch):
    monkeypatch.setenv("CHART_IQ_PACK_DB", str(tmp_path / "v4.db"))
    monkeypatch.setenv("CHART_IQ_ROW_CACHE_DB", str(tmp_path / "rows.db"))
    monkeypatch.setenv("CHART_IQ_ENABLED", "1")
    assert client(ADMIN, monkeypatch).get("/api/chart-iq/pack/status").json()["v6"] == {"enabled": False}
    monkeypatch.setenv("CHART_IQ_V6_PACK_DB", make_pack(str(tmp_path / "p.db")))
    monkeypatch.setenv("CHART_IQ_V6_PACK_ENABLED", "1")
    monkeypatch.setattr(P, "behind_report", lambda: {"pack_day": "2026-11-30", "market_day": "2026-11-30"})
    assert client(ADMIN, monkeypatch).get("/api/chart-iq/pack/status").json()["v6"]["pack_day"] == "2026-11-30"


# ------------------------------------------------------------------------------------------- pod jobs / alerts

def test_pod_jobs_register_only_with_the_flag_and_never_build(monkeypatch):
    """The v6 pack adds NO scheduled job of its own (tests/test_web_jobs_census.py): it rides the v4 pack's sync job id."""
    from api import main as M
    jobs = {}
    sched = type("S", (), {"add_job": lambda self, fn, **kw: jobs.__setitem__(kw["id"], fn)})()
    monkeypatch.delenv("CHART_IQ_PACK_ENABLED", raising=False)
    monkeypatch.delenv("CHART_IQ_V6_PACK_ENABLED", raising=False)
    assert M.register_chart_iq_pack_jobs(sched) is False and jobs == {}
    monkeypatch.setenv("CHART_IQ_V6_PACK_ENABLED", "1")
    assert M.register_chart_iq_pack_jobs(sched) is True
    assert sorted(jobs) == ["chart_iq_pack_sync"]                       # no v4 alert, never a build
    calls = []
    monkeypatch.setattr(P, "sync_from_r2", lambda: calls.append("v6 sync"))
    monkeypatch.setattr(P, "maybe_alert", lambda: calls.append("v6 check"))
    from api.services.chart_iq import pack as V4
    monkeypatch.setattr(V4, "sync_from_r2", lambda: calls.append("v4 sync"))
    jobs["chart_iq_pack_sync"]()
    assert calls == ["v6 sync", "v6 check"]                            # the v4 pack stays off with its own flag


def test_the_behind_check_runs_once_per_window_after_the_build(monkeypatch):
    import datetime as dt
    on(monkeypatch)
    monkeypatch.setattr(P, "_ALERTED", set())
    sent = []
    monkeypatch.setattr(P, "behind_report", lambda: {"pack_day": "2026-12-07", "market_day": "2026-12-08"})
    tue = dt.datetime(2026, 12, 8)                                    # a Tuesday
    assert P.due_window(tue.replace(hour=0, minute=50)) is None        # the build is still running: never page
    assert P.due_window(tue.replace(hour=7, minute=40)) is None        # nor during the catch-up
    assert P.maybe_alert(tue.replace(hour=2, minute=5), post=sent.append) and len(sent) == 1
    assert P.maybe_alert(tue.replace(hour=2, minute=20), post=sent.append) is None and len(sent) == 1   # once per window
    assert P.maybe_alert(tue.replace(hour=8, minute=20), post=sent.append) and len(sent) == 2
    assert P.due_window(dt.datetime(2026, 12, 12, 8, 20)) is None      # Saturday morning: no session to catch up
    assert P.due_window(dt.datetime(2026, 12, 7, 2, 5)) is None        # Monday 02:00: no Friday-night build to check


def test_behind_alert_names_an_old_session_or_a_moved_version(monkeypatch):
    rep = {"pack_day": "2026-11-27", "market_day": "2026-11-30", "rows": 4500, "source": "pc", "version": "v6.11",
           "serving_version": "v6.11"}
    assert "2026-11-27" in P.alert_text(rep) and "2026-11-30" in P.alert_text(rep)
    rep["pack_day"] = "2026-11-30"
    assert P.alert_text(rep) is None
    rep["serving_version"] = "v6.12"
    assert "v6.11" in P.alert_text(rep) and "v6.12" in P.alert_text(rep)
    rep.update(pack_day=None, serving_version="v6.11")
    assert "none" in P.alert_text(rep)
    sent = []
    monkeypatch.setattr(P, "behind_report", lambda: dict(rep))
    assert P.alert_if_behind(post=sent.append) is None and sent == []          # flag off: never pages
    on(monkeypatch)
    text = P.alert_if_behind(post=sent.append)
    assert sent == [text]

    def boom(msg):
        raise OSError("down")
    assert P.alert_if_behind(post=boom)                                         # a failed post never raises


# ------------------------------------------------------------------------------------------------- R2 install

class FakeS3:
    def __init__(self):
        self.objs = {}

    def put(self, ts, blob, prefix=P.R2_PREFIX):
        self.objs[prefix + "latest.txt"] = str(ts).encode()
        self.objs[prefix + "%d.db.gz" % ts] = blob

    def get_object(self, Bucket, Key):
        return {"Body": io.BytesIO(self.objs[Key])}

    def put_object(self, Bucket, Key, Body):
        self.objs[Key] = Body
        self.order = getattr(self, "order", []) + [Key]

    def list_objects_v2(self, Bucket, Prefix):
        return {"Contents": [{"Key": k} for k in self.objs if k.startswith(Prefix)]}

    def delete_object(self, Bucket, Key):
        self.objs.pop(Key, None)


def blob(tmp_path, day, n=5, corrupt=False):
    f = make_pack(str(tmp_path / ("src-%s.db" % uuid.uuid4().hex[:8])), day=day, tickers=["T%d" % k for k in range(n)])
    raw = open(f, "rb").read()
    return gzip.compress(raw[:200] if corrupt else raw)


def test_sync_installs_a_pc_built_pack_and_refuses_bad_ones(tmp_path, monkeypatch):
    d = tmp_path / "data"
    d.mkdir()
    monkeypatch.setenv("DATA_DIR", str(d))
    monkeypatch.setenv("DATA_SYNC_BUCKET", "b")
    monkeypatch.setattr(P, "MIN_ROWS", 3)
    s3 = FakeS3()
    s3.put(100, blob(tmp_path, "2026-11-30"))
    assert P.sync_from_r2(s3=s3) == {"skipped": "disabled"}
    on(monkeypatch)
    rep = P.sync_from_r2(s3=s3)
    assert rep.get("installed") == 100 and rep["rows"] == 5 and P._path().endswith("chart_iq_pack_v6-100.db")
    assert P.get("T1")["ticker"] == "T1" and S.latest("T2")["asof"] == "2026-11-30"
    assert P.sync_from_r2(s3=s3) == {"skipped": "current", "ts": 100}
    s3.put(101, blob(tmp_path, "2026-11-27"))
    assert "older" in P.sync_from_r2(s3=s3).get("error", "")
    s3.put(102, blob(tmp_path, "2026-12-01", corrupt=True))
    assert "error" in P.sync_from_r2(s3=s3)
    s3.put(103, blob(tmp_path, "2026-12-01", n=2))
    assert "too small" in P.sync_from_r2(s3=s3).get("error", "")
    assert P._path().endswith("chart_iq_pack_v6-100.db")                       # every refusal kept the good pack
    s3.put(104, blob(tmp_path, "2026-12-01"))
    assert P.sync_from_r2(s3=s3).get("installed") == 104 and P._path().endswith("chart_iq_pack_v6-104.db")
    assert not any(f.startswith("." + P.FILE_STEM) for f in os.listdir(d))
    s3.put(105, blob(tmp_path, "2026-12-02"), prefix="chart_iq/")             # a v4 upload never reaches the v6 pack
    assert P.sync_from_r2(s3=s3) == {"skipped": "current", "ts": 104}


# --------------------------------------------------------------------------------------------- the builder

def _builder():
    here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    spec = importlib.util.spec_from_file_location("chart_iq_nightly_v6", os.path.join(here, "tools", "chart_iq_nightly_v6.py"))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def test_builder_universe_is_the_cap_universe_plus_every_name_that_traded(tmp_path):
    import json
    B = _builder()
    repo = tmp_path / "repo"
    (repo / "api" / "data").mkdir(parents=True)
    (repo / "api" / "data" / "cap_universe.json").write_text(json.dumps(["AAA", "BBB", "aaa"]))
    db = tmp_path / "bars.db"
    c = sqlite3.connect(db)
    c.execute("CREATE TABLE ohlcv (ticker TEXT, tf TEXT, ts INTEGER, o REAL, h REAL, l REAL, c REAL, v REAL)")
    for t, ts in (("SPY", 20261130), ("SPY", 20261127), ("CCC", 20261130), ("^VIX", 20261130), ("OLD", 20261127),
                  ("AAA", 20261130)):
        c.execute("INSERT INTO ohlcv VALUES (?, 'D', ?, 1, 1, 1, 1, 1)", (t, ts))
    c.commit()
    c.close()
    uni, day = B.universe(str(repo), str(db))
    assert day == "2026-11-30"
    assert uni == ["AAA", "BBB", "CCC", "SPY"]           # cap order first, then traded names; no index feed, no stale name


def test_builder_upload_moves_the_pointer_last_and_keeps_five(monkeypatch):
    B = _builder()
    monkeypatch.setenv("DATA_SYNC_BUCKET", "b")
    s3 = FakeS3()
    for k in range(7):
        s3.objs["%s%d.db.gz" % (P.R2_PREFIX, k)] = b"x"
    key = B.upload(b"pack", "2026-11-30", s3)
    assert s3.order[-1] == P.R2_PREFIX + "latest.txt" and s3.order[0] == key
    assert s3.objs[P.R2_PREFIX + "latest_day.txt"] == b"2026-11-30"
    assert len([k for k in s3.objs if k.endswith(".db.gz")]) == B.KEEP and key in s3.objs


def test_builder_seeds_a_missing_master_from_the_published_history(tmp_path, monkeypatch):
    B = _builder()
    monkeypatch.setenv("DATA_SYNC_BUCKET", "b")
    s3 = FakeS3()
    s3.put(7, gzip.compress(open(make_pack(str(tmp_path / "pub.db"), tickers=("ABC", "DEF"),
                                           history=("2026-11-27",)), "rb").read()))
    master = str(tmp_path / "state_master.db")
    assert B.seed_master_from_r2(master, s3) == 4
    assert S.sessions(db=master) == ["2026-11-30", "2026-11-27"]
    assert B.seed_master_from_r2(str(tmp_path / "m2.db"), FakeS3()) == 0       # nothing published yet: nothing seeded


def test_builder_refuses_to_upload_a_partial_universe(tmp_path, monkeypatch):
    B = _builder()
    monkeypatch.setattr(B, "setup_env", lambda data_dir, repo: None)        # never touch this process's environment
    monkeypatch.setattr(B, "universe", lambda repo, db: (["AAA", "BBB"], "2026-11-30"))
    monkeypatch.setattr(B.sys, "argv", ["x", "--upload", "--limit", "1", "--work-dir", str(tmp_path)])
    assert B.build(str(tmp_path), B.DEFAULT_REPO, str(tmp_path)) == 2
