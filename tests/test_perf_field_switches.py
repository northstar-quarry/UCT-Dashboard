"""The 60 ms goal read from the field: GET /api/admin/perf/field-switches (api/services/perf_beacon.py
`field_switch_speed`) and the CLI that prints its saved answer (tools/field_switch_speed.py)."""
from __future__ import annotations

import json
import re
import sqlite3
from datetime import datetime, timezone
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.middleware import auth_middleware as authmw
from api.services import perf_beacon as pb
from tools import field_switch_speed as cli

# 2026-11-19 03:30 UTC is 22:30 on the 18th in New York: every report below lands on ET day 2026-11-18.
_T = datetime(2026, 11, 19, 3, 30, tzinfo=timezone.utc).timestamp()
DAY = "2026-11-18"

# bucket edges 16, 25, 33, 40, 50, 60, 100 ...: 2 in 33-40, 3 in 50-60, 1 in 60-100
_MIXED = [0, 0, 0, 2, 0, 3, 1, 0, 0, 0, 0]
_FAST = [4, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]


@pytest.fixture
def store(tmp_path, monkeypatch):
    path = tmp_path / "perf.db"
    monkeypatch.setenv("PERF_BEACON_DB_PATH", str(path))
    monkeypatch.delenv(pb.KILL_SWITCH, raising=False)
    monkeypatch.delenv(pb.RUM_DETAIL_FLAG, raising=False)
    monkeypatch.setattr(pb, "_last_prune", 0.0)
    monkeypatch.setattr(pb, "_keys", {}, raising=False)
    return path


@pytest.fixture
def client(store):
    from api.routers import perf_beacon as router_mod
    app = FastAPI()
    app.include_router(router_mod.router)
    return app, TestClient(app)


def _switches(cells, client="desktop", counters=None, **extra):
    return {"page": "/charts", "client": client, "kind": "switches",
            "switches": {"v": 1, "cells": cells, "counters": counters or [0] * len(pb.SWITCH_COUNTERS), **extra}}


def _icell(measure, itype, tf, counts):
    top = max(i for i, n in enumerate(counts) if n)
    mx = pb.RUM_BUCKET_EDGES_MS[top] if top < len(pb.RUM_BUCKET_EDGES_MS) else 900
    return [measure, itype, 2, 0b11, 1, 2, tf, *counts, mx]


def _interactions(env, cells):
    return {"page": "/charts", "client": "browser", "kind": "interactions",
            "interactions": {"v": 1, "env": env, "build": "AbC12_-9", "cells": cells,
                             "counters": [0] * len(pb.RUM_COUNTERS), "loaf": None}}


def _seed(now=_T):
    ok = {"stored": 1, "dropped": 0, "invalid": 0}
    # list-key x intraday-1m x in session, from two senders, two clients, two stores and two routes: ONE pooled row
    assert pb.record(_switches([[0, 1, 0, 1, 1, *_MIXED]], counters=[4, 0, 2, 0, 0, 0, 0]),
                     ip="10.0.0.1", country_header="US", now=now) == ok
    assert pb.record(_switches([[0, 0, 0, 5, 1, *_FAST]], client="browser"), ip="10.0.0.2", country_header="US", now=now) == ok
    # typed x intraday-1m x outside the session: its own row
    assert pb.record(_switches([[0, 1, 2, 1, 0, *_MIXED]]), ip="10.0.0.1", country_header="US", now=now) == ok
    content, flip_key, daily = pb.RUM_MEASURES.index("content"), pb.RUM_TYPES.index("flip-key"), pb.RUM_TF.index("daily-plus")
    member_big = [4, 3, 3, 4, 0b00011]          # memory >=8, cores <=8, dpr 2x, viewport <=1920
    member_small = [2, 3, 3, 4, 0b00001]        # memory 2, the rest the same
    rig = [4, 3, 3, 4, 0b10011]                 # cohort `rig`: an automated browser
    # the content samples count; the INPUT measure's (Event Timing) never do
    assert pb.record(_interactions(member_big, [_icell(content, flip_key, daily, [0, 0, 0, 1, 0, 2, 1, 0, 0, 0, 0]),
                                                _icell(0, flip_key, daily, [5] + [0] * 10)]),
                     ip="10.0.1.1", country_header="US", now=now) == ok
    assert pb.record(_interactions(member_small, [_icell(content, flip_key, daily, [1] + [0] * 10)]),
                     ip="10.0.1.2", country_header="US", now=now) == ok
    assert pb.record(_interactions(rig, [_icell(content, flip_key, daily, [0] * 10 + [6])]),
                     ip="10.0.1.3", country_header="US", now=now) == ok


def test_switches_pool_to_trigger_tf_and_session_per_day_with_the_goal_share(store):
    _seed()
    f = pb.field_switch_speed(days=1, now=_T + 60)
    cells = {(c["day"], c["trigger"], c["tf"], c["rth"]): c for c in f["cells"]}
    assert set(cells) == {(DAY, "list-key", "intraday-1m", True), (DAY, "typed", "intraday-1m", False)}
    walk = cells[(DAY, "list-key", "intraday-1m", True)]
    assert walk["n"] == [4, 0, 0, 2, 0, 3, 1, 0, 0, 0, 0]
    # 10 switches: 9 under 60 ms (the 60-100 one is not), 6 under 40 ms
    assert (walk["switches"], walk["under_60"], walk["under_60_pct"], walk["under_40"], walk["under_40_pct"]) == (10, 9, 90.0, 6, 60.0)
    assert (walk["reports"], walk["senders_at_least"], walk["senders_at_most"]) == (2, 1, 2)
    typed = cells[(DAY, "typed", "intraday-1m", False)]
    assert (typed["switches"], typed["under_60_pct"], typed["under_40_pct"]) == (6, 83.3, 33.3)
    (day,) = f["by_day"]
    assert (day["day"], day["switches"], day["under_60"], day["under_40"]) == (DAY, 16, 14, 8)
    assert day["by_client"]["browser"]["under_60_pct"] == 100.0 and day["by_client"]["desktop"]["switches"] == 12
    assert day["counters"] == {"superseded": 4, "abandoned": 0, "unpressed": 2, "untracked": 0, "unclocked": 0,
                               "overflow": 0, "released": 0}
    assert f["goal_ms"] == 60 and set(f["legend"]["not_carried"]) == {"connection", "region_detail"}


def test_device_classes_are_members_only_and_content_samples_only(store):
    _seed()
    env = pb.field_switch_speed(days=1, now=_T + 60)["env"]
    rows = {(r["dim"], r["class"]): r for r in env["rows"]}
    assert {r["type"] for r in env["rows"]} == {"flip-key"} and {r["tf"] for r in env["rows"]} == {"daily-plus"}
    big, small = rows[("memory", ">=8")], rows[("memory", "2")]
    # 4 content samples (<=60 ms: the 33-40 one and the two at 50-60; edges are IN their bucket here), never the 5 input ones
    assert (big["samples"], big["le_60"], big["le_60_pct"], big["le_40_pct"], big["reports"]) == (4, 3, 75.0, 25.0, 1)
    assert (small["samples"], small["le_60_pct"]) == (1, 100.0)
    assert rows[("cores", "<=8")]["samples"] == 5 and rows[("viewport", "<=1920")]["reports"] == 2
    assert all(r["samples"] < 6 for r in env["rows"])                       # the rig's 6 slow samples are in no row
    assert [(d["day"], d["samples"], d["le_60_pct"]) for d in env["members_by_day"]] == [(DAY, 5, 80.0)]
    assert [(d["day"], d["samples"], d["le_60_pct"]) for d in env["rig_by_day"]] == [(DAY, 6, 0.0)]


def test_only_the_asked_days_are_read(store):
    _seed(now=_T - 3 * 86400)
    _seed(now=_T)
    f = pb.field_switch_speed(days=2, now=_T)
    assert {c["day"] for c in f["cells"]} == {DAY} and [d["day"] for d in f["by_day"]] == [DAY]
    assert {r["day"] for r in f["env"]["rows"]} == {DAY}
    assert len({d["day"] for d in pb.field_switch_speed(days=5, now=_T)["by_day"]}) == 2


def test_the_route_needs_an_admin_and_bounds_its_days(client, store):
    app, c = client
    assert c.get("/api/admin/perf/field-switches").status_code in (401, 403)
    app.dependency_overrides[authmw.require_admin] = lambda: {"id": "admin", "role": "admin"}
    c.post("/api/perf/beacon", json=_switches([[0, 1, 0, 1, 1, *_MIXED]]))
    body = c.get("/api/admin/perf/field-switches?days=1").json()
    assert body["days"] == 1 and body["cells"][0]["under_60_pct"] == 83.3
    assert c.get("/api/admin/perf/field-switches?days=0").status_code == 422
    assert c.get(f"/api/admin/perf/field-switches?days={pb.SWITCH_RETENTION_DAYS + 1}").status_code == 422


def test_the_cli_prints_the_saved_answer(store, tmp_path, capsys):
    _seed()
    saved = tmp_path / "field-switches.json"
    saved.write_text(json.dumps(pb.field_switch_speed(days=1, now=_T + 60)), encoding="utf-8")
    assert cli.main([str(saved)]) == 0
    out = capsys.readouterr().out
    walk = next(line for line in out.splitlines() if line.startswith(DAY) and "list-key" in line)
    assert walk.split() == [DAY, "list-key", "intraday-1m", "yes", "10", "90.0%", "60.0%", "1", "2", "1-2"]
    big = next(line for line in out.splitlines() if line.split()[:3] == [DAY, "memory", ">=8"])
    assert big.split()[3:6] == ["4", "75.0%", "25.0%"]
    assert "Automated-browser switches (excluded above)" in out and out.isascii()
    assert cli.main([str(saved), "--day", "2026-01-01"]) == 0
    assert "list-key" not in capsys.readouterr().out
    assert cli.main([str(saved), "--by-type"]) == 0
    assert any(line.split()[:5] == [DAY, "flip-key", "daily-plus", "memory", ">=8"] for line in capsys.readouterr().out.splitlines())


def test_the_cli_refuses_a_file_that_is_not_the_answer(tmp_path):
    other = tmp_path / "perf.json"
    other.write_text(json.dumps({"loads": 3}), encoding="utf-8")
    with pytest.raises(SystemExit, match="field-switches"):
        cli.main([str(other)])


# ── (2026-12-08) automated browsers kept apart; members by coarse region ─────────────────────────────────────────────

def test_a_rig_report_is_kept_apart_and_never_reaches_a_members_number(store):
    _seed()
    before = pb.field_switch_speed(days=1, now=_T + 60)
    rig = _switches([[0, 1, 0, 1, 1, *([0] * 10 + [7])]], counters=[3, 0, 0, 0, 0, 0, 0], rig=1)
    assert pb.record(rig, ip="10.0.9.9", country_header="US", now=_T) == {"stored": 1, "dropped": 0, "invalid": 0}
    after = pb.field_switch_speed(days=1, now=_T + 60)
    # every member number is what it was: cells, day totals, counters, senders, regions
    for k in ("cells", "by_day", "by_region"):
        assert after[k] == before[k], k
    (rd,) = after["rig_by_day"]
    assert (rd["day"], rd["switches"], rd["under_60"], rd["reports"], rd["counters"]["superseded"]) == (DAY, 7, 0, 1, 3)
    assert rd["n"] == [0] * 10 + [7]
    assert sum(c["switches"] for c in pb.switch_summary(1, now=_T + 60)["cells"]) == 16      # the admin read too


def test_an_older_page_with_no_mark_is_a_member_and_a_bad_mark_refuses_the_report(store):
    assert pb.record(_switches([[0, 1, 0, 1, 1, *_FAST]], rig=0), ip="10.0.0.5", country_header="US", now=_T)["stored"] == 1
    assert pb.field_switch_speed(days=1, now=_T)["by_day"][0]["switches"] == 4
    for bad in (2, "1", True, 1.0, None):
        assert pb.record(_switches([[0, 1, 0, 1, 1, *_FAST]], rig=bad), ip="10.0.0.6", country_header="US", now=_T)["invalid"] == 1


@pytest.mark.parametrize("header,region", [("US", "NA"), ("ca", "NA"), ("DE", "EU"), ("GB", "EU"), ("JP", "APAC"),
                                           ("AU", "APAC"), ("IN", "APAC"), ("BR", "OTHER"), ("ZA", "OTHER"),
                                           ("XX", "UNKNOWN"), ("T1", "UNKNOWN"), (None, "UNKNOWN"), ("", "UNKNOWN"),
                                           ("USA", "UNKNOWN")])
def test_the_country_header_maps_to_one_coarse_region(header, region):
    assert pb.region_of(header) == region


_NINE_OF_TEN = [0, 0, 0, 0, 0, 9, 1, 0, 0, 0, 0]      # 10 switches: 9 under 60 ms (50-60), 1 at 60-100


def _region_day(now=_T):
    """NA: 5 senders (one of them twice) x 10 switches; EU: 4 senders x 20 (too few senders); APAC: 5 senders x 5 (too
    few switches); one report with no country header."""
    ok = {"stored": 1, "dropped": 0, "invalid": 0}
    sends = [("US", "10.0.2.0", _NINE_OF_TEN)] + [("US" if i % 2 else "CA", f"10.0.2.{i}", _NINE_OF_TEN) for i in range(5)]
    sends += [("DE", f"10.0.3.{i}", [20] + [0] * 10) for i in range(4)]
    sends += [("JP", f"10.0.4.{i}", [5] + [0] * 10) for i in range(5)]
    sends += [(None, "10.0.5.1", _FAST)]
    for country, ip, cell in sends:
        assert pb.record(_switches([[0, 1, 0, 1, 1, *cell]]), ip=ip, country_header=country, now=now) == ok


def test_members_switches_are_counted_per_region_with_reports_and_senders(store):
    _region_day()
    regions = {r["region"]: r for r in pb.field_switch_speed(days=1, now=_T)["by_region"]}
    assert list(regions) == ["NA", "EU", "APAC", "UNKNOWN"]                       # in REGIONS order
    assert regions["NA"] == {"day": DAY, "region": "NA", "switches": 60, "under_60": 54, "over_60": 6,
                             "under_60_pct": 90.0, "reports": 6, "senders": 5}   # one sender sent twice: 6 reports, 5 senders


def test_a_small_regions_day_shows_nothing_countable(store):
    # (review of #4331) 90 days of per-region days would let an admin read one APAC member's activity day by day
    _region_day()
    regions = {r["region"]: r for r in pb.field_switch_speed(days=1, now=_T)["by_region"]}
    assert regions["EU"] == {"day": DAY, "region": "EU", "suppressed": "<5 senders"}       # 80 switches, 4 senders
    assert regions["APAC"] == {"day": DAY, "region": "APAC", "suppressed": "<50 switches"}  # 5 senders, 25 switches
    assert regions["UNKNOWN"] == {"day": DAY, "region": "UNKNOWN", "suppressed": "<5 senders"}
    assert (pb.REGION_MIN_SENDERS, pb.REGION_MIN_SWITCHES) == (5, 50)


def test_region_senders_are_counted_once_a_day_and_their_rows_end_with_the_day(store):
    _region_day()
    assert len(_rows(store, "perf_region_senders")) == 5 + 4 + 5 + 1                # one row per sender per region
    pb.field_switch_speed(days=2, now=_T + 86400)                                 # the next ET day: housekeeping runs
    assert _rows(store, "perf_region_senders") == []
    na = {r["region"]: r for r in pb.field_switch_speed(days=2, now=_T + 86400)["by_region"]}["NA"]
    assert (na["day"], na["senders"]) == (DAY, 5)                                  # the count stays


def test_members_switches_never_store_the_country(store):
    _region_day()
    conn = sqlite3.connect(store)
    try:
        dump = "\n".join(str(r) for t in ("perf_switch_days", "perf_switch_counters", "perf_switch_senders",
                                          "perf_switch_sends", "perf_region_senders")
                         for r in conn.execute(f"SELECT * FROM {t}"))
    finally:
        conn.close()
    for country in ("US", "CA", "DE", "JP"):
        assert f"'{country}'" not in dump and f":{country}:" not in dump


def test_the_cli_prints_regions_and_the_automated_browsers_apart(store, tmp_path, capsys):
    _region_day()
    pb.record(_switches([[0, 1, 0, 1, 1, *([0] * 10 + [7])]], rig=1), ip="10.0.9.9", country_header="US", now=_T)
    saved = tmp_path / "field-switches.json"
    saved.write_text(json.dumps(pb.field_switch_speed(days=1, now=_T + 60)), encoding="utf-8")
    assert cli.main([str(saved)]) == 0
    lines = [line.split() for line in capsys.readouterr().out.splitlines()]
    assert [DAY, "NA", "60", "90.0%", "6", "6", "5"] in lines
    assert [DAY, "EU", "<5", "senders"] in lines and [DAY, "APAC", "<50", "switches"] in lines
    rig_at = lines.index("Automated-browser switches (excluded above)".split())
    assert lines[rig_at + 3] == [DAY, "7", "0.0%", "1"]


def _rows(path, table):
    conn = sqlite3.connect(path)
    try:
        conn.row_factory = sqlite3.Row
        return [dict(r) for r in conn.execute(f"SELECT * FROM {table}")]
    finally:
        conn.close()


def test_the_admin_perf_legend_says_rig_switches_are_excluded_from_this_deploy_on(store):
    legend = pb.switch_summary(1, now=_T)["legend"]
    assert "uct.rum.rig" in legend["rig"] and "2026-12-08" in legend["rig"] and "before" in legend["rig"]


def test_the_speed_rig_marks_its_browser_with_the_pages_own_key():
    root = Path(__file__).resolve().parents[1]
    key = re.search(r"export const RUM_RIG_KEY = '([^']+)'", (root / "app/src/lib/interactionSpeed.js").read_text(encoding="utf-8")).group(1)
    launch = (root / "scripts/proofs/speed-rig/launch.mjs").read_text(encoding="utf-8")
    assert key == "uct.rum.rig" and f"localStorage.setItem('{key}', '1')" in launch
