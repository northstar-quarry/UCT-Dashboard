"""The switches report's `scr` rows (2026-12-29): the SCREEN a switch was made on, from a fixed list, stored as day
counters beside the cells (as `ds` is), read back per day x client x screen with members apart from the rig, and named
in the daily digest with the rest of the day's switches as `unknown`.

  S1  the server's list is the page's own, index for index; `unknown` first
  S2  rows are stored and read per client and screen; the rig's apart
  S3  the cells, their buckets and the 60 ms share are what they are without the rows
  S4  a report with no `scr` (every page from before) stores nothing new and is the day's `unknown`
  S5  the digest: each named screen, the rest `unknown`, the rig in none; the log lines say it
  S6  a bad `scr` refuses the report whole
  S7  a screen can never outweigh the cells in ANY bucket, so `unknown` is never negative
"""
from __future__ import annotations

import json
import re
import sqlite3
from datetime import datetime, timezone
from pathlib import Path

import pytest

from api.services import chart_field_digest as fd
from api.services import perf_beacon as pb

_T = datetime(2026, 12, 9, 15, 30, tzinfo=timezone.utc).timestamp()       # Wednesday 12-09, 10:30 ET
_DAY = "2026-12-09"
_NB = len(pb.SWITCH_BUCKET_EDGES_MS) + 1
S = {name: i for i, name in enumerate(pb.SWITCH_SCREEN)}
OK = {"stored": 1, "dropped": 0, "invalid": 0}


@pytest.fixture
def store(tmp_path, monkeypatch):
    path = tmp_path / "perf.db"
    monkeypatch.setenv("PERF_BEACON_DB_PATH", str(path))
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    for k in (pb.KILL_SWITCH, fd.FLAG, fd.TARGET_FLAG, fd.MIN_FLAG):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setattr(pb, "_last_prune", 0.0)
    monkeypatch.setattr(pb, "_keys", {}, raising=False)
    return path


def _counts(fast=0, slow=0):
    c = [0] * _NB
    c[0], c[-1] = fast, slow          # under 16 ms / 500 ms and more
    return c


def _report(scr=None, cells=None, rig=False, client="browser"):
    """One cell of 3 fast switches and 1 slow one (4 samples), unless `cells` says otherwise."""
    sw = {"v": 1, "cells": cells if cells is not None else [[0, 1, 0, 2, 1, *_counts(3, 1)]],
          "counters": [0] * len(pb.SWITCH_COUNTERS)}
    if scr is not None:
        sw["scr"] = scr
    if rig:
        sw["rig"] = 1
    return {"page": "/charts", "client": client, "kind": "switches", "switches": sw}


def _scr(name, fast=0, slow=0):
    return [S[name], *_counts(fast, slow)]


def _names(path, prefix="scr"):
    conn = sqlite3.connect(path)
    try:
        return {n for (n,) in conn.execute("SELECT name FROM perf_switch_counters") if n.startswith(prefix)}
    finally:
        conn.close()


def test_S1_the_servers_screen_list_is_the_pages_own():
    src = (Path(__file__).resolve().parents[1] / "app" / "src" / "lib" / "switchSpeed.js").read_text(encoding="utf-8")
    m = re.search(r"^export const SWITCH_SCREEN = (.+?)\s*$", src, re.M)
    assert m, "SWITCH_SCREEN is not declared on one line in switchSpeed.js"
    assert tuple(json.loads(m.group(1).replace("'", '"'))) == pb.SWITCH_SCREEN
    assert pb.SWITCH_SCREEN[0] == "unknown", "index 0 is no page's to send: the reader's name for the unnamed rest"
    assert len(set(pb.SWITCH_SCREEN)) == len(pb.SWITCH_SCREEN) == 11
    # a name is lowercase letters and a dash: it can hold no ticker, path or id, and no ':' (the counter's separator)
    assert all(re.fullmatch(r"[a-z-]{5,9}", n) for n in pb.SWITCH_SCREEN)


def test_S2_rows_are_stored_and_read_per_client_and_screen_members_apart_from_the_rig(store):
    assert pb.record(_report([_scr("screener", 1, 1), _scr("charts", 2)]), ip="203.0.113.9", country_header="US", now=_T) == OK
    assert pb.record(_report([_scr("popup", 3, 1)], rig=True), ip="203.0.113.10", country_header="US", now=_T) == OK
    for read in (pb.switch_summary(1, now=_T), pb.field_switch_speed(1, now=_T)):
        members = {(r["client"], r["screen"]): r for r in read["screens"]}
        assert set(members) == {("browser", "charts"), ("browser", "screener")}
        charts, screener = members[("browser", "charts")], members[("browser", "screener")]
        assert charts["n"] == _counts(2) and charts["switches"] == 2 and charts["under_60"] == 2 and charts["day"] == _DAY
        assert screener["switches"] == 2 and screener["under_60"] == 1 and screener["under_60_pct"] == 50.0
        assert [(r["screen"], r["n"]) for r in read["screens_rig"]] == [("popup", _counts(3, 1))]
        assert "screens" in read["legend"]
    assert _names(store) == {"scr:charts:b0", "scr:screener:b0", "scr:screener:b10", "scrrig:popup:b0", "scrrig:popup:b10"}


def test_S3_the_cells_their_buckets_and_the_60_ms_share_are_what_they_are_without_the_rows(store):
    # the same report twice, once with its screens (a new page) and once without (a page from before), as two clients
    assert pb.record(_report(client="browser"), ip="203.0.113.9", country_header="US", now=_T) == OK
    assert pb.record(_report([_scr("screener", 3, 1)], client="desktop"), ip="203.0.113.10", country_header="US", now=_T) == OK
    conn = sqlite3.connect(store)
    try:
        rows = {r[0]: r[1:] for r in conn.execute(
            f"SELECT client, tf, dev_store, trig, route, rth, {', '.join(pb._SWITCH_B)}, reports, reports_all_under, senders"
            " FROM perf_switch_days")}
    finally:
        conn.close()
    assert rows["browser"] == rows["desktop"] == (0, 1, 0, 2, 1, *_counts(3, 1), 1, 0, 1)
    by_client = pb.field_switch_speed(1, now=_T)["by_day"][0]["by_client"]
    assert by_client["browser"] == by_client["desktop"] and by_client["desktop"]["under_60_pct"] == 75.0
    assert pb.SWITCH_BUCKET_EDGES_MS == (16, 25, 33, 40, 50, 60, 100, 150, 250, 500) and pb.GOAL_MS == 60


def test_S4_a_report_with_no_scr_stores_nothing_new_and_is_the_days_unknown(store):
    assert pb.record(_report(), ip="203.0.113.9", country_header="US", now=_T) == OK
    assert _names(store) == set()
    assert pb.switch_summary(1, now=_T)["screens"] == [] and pb.field_switch_speed(1, now=_T)["screens_rig"] == []
    assert fd.build_day(_DAY)["by"]["screen"] == {
        "unknown": {"switches": 4, "under_60": 3, "over_60": 1, "under_60_pct": 75.0}}


def test_S5_the_digest_names_each_screen_and_the_rest_unknown_and_the_lines_say_it(store):
    assert pb.record(_report([_scr("screener", 1, 1), _scr("charts", 2)]), ip="203.0.113.9", country_header="US", now=_T) == OK
    assert pb.record(_report(client="desktop"), ip="203.0.113.10", country_header="US", now=_T) == OK   # a page from before
    assert pb.record(_report([_scr("popup", 3, 1)], rig=True), ip="203.0.113.11", country_header="US", now=_T) == OK
    dg = fd.build_day(_DAY)
    assert dg["switches"] == 8, "the rig's four are in no member number"
    screens = dg["by"]["screen"]
    assert set(screens) == {"charts", "screener", "unknown"}, "the rig's popup is no member's screen"
    assert screens["charts"] == {"switches": 2, "under_60": 2, "over_60": 0, "under_60_pct": 100.0}
    assert screens["screener"] == {"switches": 2, "under_60": 1, "over_60": 1, "under_60_pct": 50.0}
    assert screens["unknown"] == {"switches": 4, "under_60": 3, "over_60": 1, "under_60_pct": 75.0}
    assert sum(s["switches"] for s in screens.values()) == dg["switches"]
    said = fd.lines(dg)
    assert said[5] == ("2026-12-09 by screen: unknown 75.0% of 4 (1 over) | charts 100.0% of 2 (0 over)"
                       " | screener 50.0% of 2 (1 over)")
    assert fd.today_line(dg, _T).endswith("; by screen: unknown 75.0% of 4 (1 over) | charts 100.0% of 2 (0 over)"
                                          " | screener 50.0% of 2 (1 over)")
    # a day digested BEFORE the screens were counted holds no such split, and prints no such line
    before = {**dg, "by": {k: v for k, v in dg["by"].items() if k != "screen"}}
    assert len(fd.lines(before)) == len(said) - 1 and not any(" by screen: " in s for s in fd.lines(before))
    # a page may not need `unknown`, but one that sends it joins the rest instead of hiding it
    assert pb.record(_report([_scr("unknown", 1)], client="ios"), ip="203.0.113.12", country_header="US", now=_T) == OK
    assert fd.build_day(_DAY)["by"]["screen"]["unknown"]["switches"] == 8


@pytest.mark.parametrize("scr", [
    [[len(pb.SWITCH_SCREEN), *_counts(1)]],                 # a screen outside the list
    [_scr("charts", 1), _scr("charts", 1)],                 # the same screen twice
    [_scr("charts")],                                       # an empty row
    [[S["charts"], *_counts(1)[:-1]]],                      # a short row
    [[S["charts"], *_counts(1), 0]],                        # a long row
    [["charts", *_counts(1)]],                              # a name, not an index
    [["/charts/NVDA", *_counts(1)]],                        # a path
    [[S["charts"], 0.5, *_counts()[1:]]],                   # a fraction
    [[S["charts"], -1, *_counts()[1:]]],                    # a negative count
    [_scr("charts", 1)] * (len(pb.SWITCH_SCREEN) + 1),      # more rows than there are screens
    {"charts": 1},                                          # not a list
    "charts",
])
def test_S6_a_bad_scr_is_refused_whole(store, scr):
    assert pb.record(_report(scr), ip="203.0.113.9", country_header="US", now=_T)["invalid"] == 1
    assert not store.exists() or sqlite3.connect(store).execute("SELECT COUNT(*) FROM perf_switch_days").fetchone()[0] == 0


@pytest.mark.parametrize("scr", [
    [_scr("charts", 4)],                                    # 4 fast where the cells hold 3
    [_scr("charts", 0, 2)],                                 # 2 slow where the cells hold 1: the total (2 of 4) would fit
    [_scr("charts", 3), _scr("screener", 1, 1)],            # two screens that together pass the first bucket
])
def test_S7_a_screen_never_outweighs_the_cells_in_any_bucket(store, scr):
    assert pb.record(_report(scr), ip="203.0.113.9", country_header="US", now=_T)["invalid"] == 1
    assert not store.exists() or sqlite3.connect(store).execute("SELECT COUNT(*) FROM perf_switch_days").fetchone()[0] == 0
    # ...and what the bound buys: the unnamed rest is never negative, bucket by bucket
    assert pb.record(_report([_scr("charts", 3), _scr("screener", 0, 1)]), ip="203.0.113.9", country_header="US", now=_T) == OK
    assert "unknown" not in fd.build_day(_DAY)["by"]["screen"]
