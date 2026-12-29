"""The switches report's `dsx` (2026-12-29, review of #6721): the device-store states added after SWITCH_DS_BASE ride
under their own key.

A `ds` row of a state outside a server's list refuses the WHOLE report, and the page has forgotten those counts by
then. So in the minutes of a deploy, and after a rollback of web, every report that held a new state was lost. A server
ignores a key it does not know: a page sends the rows of the later states as `dsx`, an older server drops those rows
and keeps the report, and this one reads them beside `ds`.

  X1  the base list is frozen: its 20 names, in order, are what a server from before 2026-12-29 knows
  X2  `dsx` rows are counted exactly as `ds` rows are (the same day counters), and the two together never hold more
      samples than the report's cells
  X3  a `dsx` state THIS server does not know either (a page newer than it) is filed as `unknown`; the same index in
      `ds` refuses the report, as ever
  X4  a malformed `dsx` refuses the report whole; a report without one is stored as before
  X5  the page's half: app/src/lib/perfBeacon.js holds the same number, and sends a later state under `dsx` only
"""
from __future__ import annotations

import os
import re
import sqlite3
from datetime import datetime, timezone

import pytest

from api.services import perf_beacon as pb

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
_T = datetime(2026, 12, 9, 15, 30, tzinfo=timezone.utc).timestamp()
_NB = len(pb.SWITCH_BUCKET_EDGES_MS) + 1
DS = {d: i for i, d in enumerate(pb.SWITCH_DS)}
OK = {"stored": 1, "dropped": 0, "invalid": 0}

#: what a server from before 2026-12-29 knows, in its order (api/services/perf_beacon.py at 2026-12-28)
BASE = ("unknown", "off:killed", "off:stored-0", "off:stored-other", "off:rollout", "off:metered", "off:no-media",
        "off:media-pointer", "off:media-hover", "off:media-width", "off:media", "no-worker", "no-opfs", "no-quota",
        "starting", "seeding", "gap", "ready", "unserved", "held:no-room")


@pytest.fixture
def store(tmp_path, monkeypatch):
    path = tmp_path / "perf.db"
    monkeypatch.setenv("PERF_BEACON_DB_PATH", str(path))
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.delenv(pb.KILL_SWITCH, raising=False)
    monkeypatch.setattr(pb, "_last_prune", 0.0)
    monkeypatch.setattr(pb, "_keys", {}, raising=False)
    return path


def _counts(fast=0, slow=0):
    c = [0] * _NB
    c[0], c[-1] = fast, slow
    return c


def _report(ds=None, dsx="absent", cells=None):
    sw = {"v": 1, "cells": cells if cells is not None else [[0, 1, 0, 2, 1, *_counts(4, 2)]],
          "counters": [0] * len(pb.SWITCH_COUNTERS)}
    if ds is not None:
        sw["ds"] = ds
    if dsx != "absent":
        sw["dsx"] = dsx
    return {"page": "/charts", "client": "browser", "kind": "switches", "switches": sw}


def _names(path, prefix="ds:"):
    if not path.exists():
        return {}
    conn = sqlite3.connect(path)
    try:
        rows = conn.execute("SELECT name, SUM(n) FROM perf_switch_counters GROUP BY name")
        return {n: v for n, v in rows if n.startswith(prefix)}
    finally:
        conn.close()


def test_X1_the_base_list_is_frozen():
    assert pb.SWITCH_DS_BASE == 20 == len(BASE)
    assert pb.SWITCH_DS[:pb.SWITCH_DS_BASE] == BASE, "a name moved or changed among the states an older server knows"
    assert pb.SWITCH_DS[pb.SWITCH_DS_BASE:] == ("held:expired",)


def test_X2_dsx_rows_are_counted_as_ds_rows_and_bounded_with_them(store):
    ds = [[0, DS["ready"], *_counts(3, 1)]]
    dsx = [[0, DS["held:expired"], *_counts(1, 1)]]
    assert pb.record(_report(ds, dsx), ip="203.0.113.9", country_header="US", now=_T) == OK
    assert _names(store) == {"ds:intraday-1m:ready:b0": 3, "ds:intraday-1m:ready:b10": 1,
                             "ds:intraday-1m:held:expired:b0": 1, "ds:intraday-1m:held:expired:b10": 1}
    # the two together are the same samples as the cells, split another way: one more is refused
    over = [[0, DS["held:expired"], *_counts(2, 1)]]
    assert pb.record(_report(ds, over), ip="203.0.113.10", country_header="US", now=_T)["invalid"] == 1
    # ...and a state is said once, in whichever of the two
    twice = [[0, DS["held:expired"], *_counts(1)], [0, DS["held:expired"], *_counts(0, 1)]]
    assert pb.record(_report(None, twice), ip="203.0.113.11", country_header="US", now=_T)["invalid"] == 1
    # `dsx` alone: a page whose every sample was of a later state
    assert pb.record(_report(None, dsx), ip="203.0.113.12", country_header="US", now=_T) == OK
    assert _names(store)["ds:intraday-1m:held:expired:b0"] == 2


def test_X3_a_state_this_server_does_not_know_is_unknown_in_dsx_and_a_refusal_in_ds(store):
    later = len(pb.SWITCH_DS) + 3                     # a state a newer page knows and this server does not
    assert pb.record(_report([[0, DS["ready"], *_counts(2)]], [[0, later, *_counts(1, 1)], [0, later + 1, *_counts(1)]]),
                     ip="203.0.113.9", country_header="US", now=_T) == OK
    assert _names(store) == {"ds:intraday-1m:ready:b0": 2, "ds:intraday-1m:unknown:b0": 2, "ds:intraday-1m:unknown:b10": 1}
    # ...merged with an `unknown` the page itself said
    assert pb.record(_report([[0, DS["unknown"], *_counts(1)]], [[0, later, *_counts(1)]]),
                     ip="203.0.113.10", country_header="US", now=_T) == OK
    assert _names(store)["ds:intraday-1m:unknown:b0"] == 4
    # in `ds` the same index refuses the report whole, as it always has
    before = dict(_names(store))
    assert pb.record(_report([[0, later, *_counts(1)]]), ip="203.0.113.11", country_header="US", now=_T)["invalid"] == 1
    assert _names(store) == before


@pytest.mark.parametrize("dsx", ["NVDA", {"0": 1}, [[0, 20]], [[0, 20, *([1] * (_NB + 1))]], [[0, 256, *([1] + [0] * (_NB - 1))]],
                                 [[0, -1, *([1] + [0] * (_NB - 1))]], [[9, 20, *([1] + [0] * (_NB - 1))]],
                                 [[0, 20, *([0] * _NB)]], [[0, 20.5, *([1] + [0] * (_NB - 1))]],
                                 [[0, 20 + i, *([1] + [0] * (_NB - 1))] for i in range(65)]])
def test_X4_a_malformed_dsx_refuses_the_report_whole(store, dsx):
    assert pb.record(_report(None, dsx), ip="203.0.113.9", country_header="US", now=_T)["invalid"] == 1
    assert _names(store, "") == {}


def test_X4_a_report_without_it_is_stored_as_before(store):
    assert pb.record(_report([[0, DS["ready"], *_counts(4, 2)]]), ip="203.0.113.9", country_header="US", now=_T) == OK
    assert pb.record(_report(), ip="203.0.113.10", country_header="US", now=_T) == OK
    assert _names(store) == {"ds:intraday-1m:ready:b0": 4, "ds:intraday-1m:ready:b10": 2}


def test_X5_the_page_holds_the_same_number():
    js = open(os.path.join(REPO, "app", "src", "lib", "perfBeacon.js"), encoding="utf-8").read()
    m = re.search(r"^const SWITCH_DS_BASE = (\d+)\b", js, re.M)
    assert m and int(m.group(1)) == pb.SWITCH_DS_BASE, "perfBeacon.js and perf_beacon.py disagree on the base list's length"
