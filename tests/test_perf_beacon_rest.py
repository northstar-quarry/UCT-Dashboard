"""The switches report's `rest` rows (2026-12-29): HOW THE CHART A PRESS SHOWED HAD BEEN WAITING, from a fixed list, stored
as day counters beside the cells (as `scr` is) and named in the daily digest with the rest of the day's switches as
`unknown`. The rows' checks are the screens' own (perf_beacon._validate_split), whose every rule
tests/test_perf_beacon_screen.py S6 and S7 cover.

  W1  the server's list is the page's own, index for index; `unknown` first
  W2  members' rows are stored and digested, a rig's nowhere; the cells and the 60 ms share are what they are without them
  W3  a report with none (every page from before) stores nothing new and is the day's `unknown`
  W4  the digest's lines say it, and a day digested before it prints no such line
  W5  a bad `rest` refuses the report whole, one that outweighs the cells in any bucket included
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
W = {name: i for i, name in enumerate(pb.SWITCH_REST)}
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


def _rest(name, fast=0, slow=0):
    return [W[name], *_counts(fast, slow)]


def _record(rest=None, rig=False, client="browser", ip="203.0.113.9"):
    """One report of 3 fast switches and 1 slow one."""
    sw = {"v": 1, "cells": [[0, 1, 0, 2, 1, *_counts(3, 1)]], "counters": [0] * len(pb.SWITCH_COUNTERS)}
    if rest is not None:
        sw["rest"] = rest
    if rig:
        sw["rig"] = 1
    return pb.record({"page": "/charts", "client": client, "kind": "switches", "switches": sw}, ip=ip, country_header="US", now=_T)


def _names(path):
    conn = sqlite3.connect(path)
    try:
        return {n: c for n, c in conn.execute("SELECT name, SUM(n) FROM perf_switch_counters GROUP BY name") if "rest" in n}
    finally:
        conn.close()


def test_W1_the_servers_list_is_the_pages_own():
    src = (Path(__file__).resolve().parents[1] / "app" / "src" / "lib" / "switchSpeed.js").read_text(encoding="utf-8")
    m = re.search(r"^export const SWITCH_REST = (.+?)\s*$", src, re.M)
    assert m, "SWITCH_REST is not declared on one line in switchSpeed.js"
    assert tuple(json.loads(m.group(1).replace("'", '"'))) == pb.SWITCH_REST == ("unknown", "none", "awake", "resting")


def test_W2_members_are_stored_and_digested_and_a_rig_nowhere(store):
    assert _record([_rest("none", 1), _rest("awake", 2), _rest("resting", 0, 1)]) == OK
    assert _record([_rest("resting", 3, 1)], rig=True, ip="203.0.113.10") == OK
    assert _names(store) == {"rest:none:b0": 1, "rest:awake:b0": 2, "rest:resting:b10": 1}
    dg = fd.build_day(_DAY)
    assert dg["by"]["rest"] == {
        "none": {"switches": 1, "under_60": 1, "over_60": 0, "under_60_pct": 100.0},
        "awake": {"switches": 2, "under_60": 2, "over_60": 0, "under_60_pct": 100.0},
        "resting": {"switches": 1, "under_60": 0, "over_60": 1, "under_60_pct": 0.0}}
    assert (dg["switches"], dg["under_60"]) == (4, 3), "the rows are the same samples, never more of them"


def test_W3_a_report_with_none_stores_nothing_new_and_is_the_days_unknown(store):
    assert _record() == OK
    assert _names(store) == {}
    assert _record([_rest("awake", 3, 1)], client="desktop", ip="203.0.113.10") == OK
    by = fd.build_day(_DAY)["by"]["rest"]
    assert {k: v["switches"] for k, v in by.items()} == {"unknown": 4, "awake": 4}


def test_W4_the_lines_say_it_and_a_day_digested_before_it_prints_none(store):
    assert _record([_rest("awake", 3), _rest("resting", 0, 1)]) == OK
    dg = fd.build_day(_DAY)
    said = "awake 100.0% of 3 (0 over) | resting 0.0% of 1 (1 over)"
    assert fd.lines(dg)[-1] == f"{_DAY} by waiting chart: {said}"
    assert fd.today_rest_line(dg, _T) == f"today so far {_DAY} 10:30 ET by waiting chart: {said}"
    assert "waiting" not in fd.today_line(dg, _T), "a line of its own: the other one is cut at MAX_LINE"
    before = {**dg, "by": {k: v for k, v in dg["by"].items() if k != "rest"}}
    assert fd.lines(before) == fd.lines(dg)[:-1]


@pytest.mark.parametrize("rest", [
    [[len(pb.SWITCH_REST), *_counts(1)]],                   # a state outside the list
    [_rest("awake", 1), _rest("awake", 1)],                 # the same state twice
    [["awake", *_counts(1)]],                               # a name, not an index
    [_rest("awake")],                                       # an empty row
    [_rest("awake", 3), _rest("resting", 1)],               # 4 fast where the cells hold 3
    "awake",
])
def test_W5_a_bad_rest_is_refused_whole(store, rest):
    assert _record(rest)["invalid"] == 1
    assert not store.exists() or sqlite3.connect(store).execute("SELECT COUNT(*) FROM perf_switch_days").fetchone()[0] == 0
