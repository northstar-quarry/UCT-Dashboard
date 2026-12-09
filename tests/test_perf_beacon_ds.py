"""The switches report's `ds` rows (2026-12-08): the device store's state per switch, stored as day counters beside the
cells and read back per day x client x timeframe class x ds, members apart from the rig."""
from __future__ import annotations

import json
import re
import sqlite3
from datetime import datetime, timezone
from pathlib import Path

import pytest

from api.services import perf_beacon as pb

_T = datetime(2026, 12, 9, 15, 30, tzinfo=timezone.utc).timestamp()
_NB = len(pb.SWITCH_BUCKET_EDGES_MS) + 1


@pytest.fixture
def store(tmp_path, monkeypatch):
    path = tmp_path / "perf.db"
    monkeypatch.setenv("PERF_BEACON_DB_PATH", str(path))
    monkeypatch.delenv(pb.KILL_SWITCH, raising=False)
    monkeypatch.setattr(pb, "_last_prune", 0.0)
    monkeypatch.setattr(pb, "_keys", {}, raising=False)
    return path


def _counts(fast=0, slow=0):
    c = [0] * _NB
    c[0], c[-1] = fast, slow          # under 16 ms / 500 ms and more
    return c


def _report(ds=None, cells=None, rig=False, client="browser"):
    sw = {"v": 1, "cells": cells if cells is not None else [[0, 1, 0, 2, 1, *_counts(3, 1)]],
          "counters": [0] * len(pb.SWITCH_COUNTERS)}
    if ds is not None:
        sw["ds"] = ds
    if rig:
        sw["rig"] = 1
    return {"page": "/charts", "client": client, "kind": "switches", "switches": sw}


def _ds(tf, name, fast=0, slow=0):
    return [tf, pb.SWITCH_DS.index(name), *_counts(fast, slow)]


def test_the_servers_ds_list_is_the_pages_own():
    src = (Path(__file__).resolve().parents[1] / "app" / "src" / "lib" / "switchSpeed.js").read_text(encoding="utf-8")
    m = re.search(r"^export const SWITCH_DS = (.+?)\s*$", src, re.M)
    assert m, "SWITCH_DS is not declared on one line in switchSpeed.js"
    assert tuple(json.loads(m.group(1).replace("'", '"'))) == pb.SWITCH_DS
    assert pb.SWITCH_DS[0] == "unknown"           # index 0 is what a page that cannot name it sends


def test_ds_rows_are_stored_and_read_per_client_tf_and_state_members_apart_from_the_rig(store):
    ok = {"stored": 1, "dropped": 0, "invalid": 0}
    assert pb.record(_report([_ds(0, "ready", 2), _ds(0, "off:media-width", 1, 1)]), ip="203.0.113.9",
                     country_header="US", now=_T) == ok
    assert pb.record(_report([_ds(0, "ready", 3, 1)], rig=True), ip="203.0.113.10", country_header="US", now=_T) == ok
    for read in (pb.switch_summary(1, now=_T), pb.field_switch_speed(1, now=_T)):
        members = {(r["client"], r["tf"], r["ds"]): r for r in read["ds"]}
        assert set(members) == {("browser", "intraday-1m", "ready"), ("browser", "intraday-1m", "off:media-width")}
        ready, width = members[("browser", "intraday-1m", "ready")], members[("browser", "intraday-1m", "off:media-width")]
        assert ready["n"] == _counts(2) and ready["switches"] == 2 and ready["under_60"] == 2 and ready["store"] is True
        assert width["switches"] == 2 and width["under_60"] == 1 and width["under_60_pct"] == 50.0 and width["store"] is False
        assert [(r["ds"], r["n"]) for r in read["ds_rig"]] == [("ready", _counts(3, 1))]
    # ...and the cells, their key and the rig's own counters are what they were
    conn = sqlite3.connect(store)
    try:
        assert conn.execute("SELECT COUNT(*) FROM perf_switch_days").fetchone()[0] == 1
        names = {n for (n,) in conn.execute("SELECT name FROM perf_switch_counters")}
    finally:
        conn.close()
    assert {n for n in names if n.startswith("ds")} == {
        "ds:intraday-1m:ready:b0", "ds:intraday-1m:off:media-width:b0", "ds:intraday-1m:off:media-width:b10",
        "dsrig:intraday-1m:ready:b0", "dsrig:intraday-1m:ready:b10"}


def test_a_report_without_ds_is_stored_as_before(store):
    assert pb.record(_report(), ip="203.0.113.9", country_header="US", now=_T)["stored"] == 1
    assert pb.switch_summary(1, now=_T)["ds"] == [] and pb.field_switch_speed(1, now=_T)["ds_rig"] == []


@pytest.mark.parametrize("ds", [
    [_ds(0, "ready", 5)],                                   # more samples than the cells of that timeframe class hold
    [_ds(1, "ready", 1)],                                   # a class the cells do not hold at all
    [[0, len(pb.SWITCH_DS), *_counts(1)]],                  # a state outside the list
    [[3, 0, *_counts(1)]],                                  # a timeframe class outside the list
    [_ds(0, "ready", 1), _ds(0, "ready", 1)],               # the same row twice
    [_ds(0, "ready")],                                      # an empty row
    [[0, 17, *_counts(1)[:-1]]],                            # a short row
    [[0, "ready", *_counts(1)]],                            # a name, not an index
    {"ready": 1},                                           # not a list
])
def test_a_bad_ds_is_refused_whole(store, ds):
    assert pb.record(_report(ds), ip="203.0.113.9", country_header="US", now=_T)["invalid"] == 1
    assert not store.exists() or sqlite3.connect(store).execute("SELECT COUNT(*) FROM perf_switch_days").fetchone()[0] == 0
