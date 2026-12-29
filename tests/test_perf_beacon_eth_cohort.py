"""The switches report's `eth` (2026-12-29): one number per report, "are the extended-hours copies switched ON for this
device" (the page's ethSwitchOn(), asked as the report is built). The report's own samples are summed under it as day
counters, so the share under 60 ms can be read for the devices in the share against those outside it.

  E1  1 and 0 are taken; anything else refuses the report whole; a report without it is stored as before
  E2  a report's samples go under `on` / `off` from its cells whose device store is ON and under `no-store` from the
      others; its `ds` rows go beside them per side; a rig's report adds to none
  E3  the digest: on / off / no-store, the rest `unknown`, summing to the day; the lines say it, with the "no room"
      words each side recorded
  E4  the cells, their buckets and the 60 ms share are what they are without it
  E5  (review of #6721) for the comparison of the two sides: how many REPORTS made up each side, and each side's samples
      of the extended session apart from its regular hours; the lines print both
"""
from __future__ import annotations

import re
import sqlite3
from datetime import datetime, timezone

import pytest

from api.services import chart_field_digest as fd
from api.services import perf_beacon as pb

_T = datetime(2026, 12, 9, 15, 30, tzinfo=timezone.utc).timestamp()       # Wednesday 12-09, 10:30 ET
_DAY = "2026-12-09"
_NB = len(pb.SWITCH_BUCKET_EDGES_MS) + 1
DS = {d: i for i, d in enumerate(pb.SWITCH_DS)}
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


#: a device-store page's cell (3 fast, 1 slow) and a cell of a page whose device store is off (2 fast): 6 samples
ON_CELL = [0, 1, 0, 2, 1, *_counts(3, 1)]
OFF_CELL = [0, 0, 0, 2, 1, *_counts(2)]


def _report(eth="absent", cells=None, ds=None, rig=False, client="browser"):
    sw = {"v": 1, "cells": cells if cells is not None else [ON_CELL, OFF_CELL], "counters": [0] * len(pb.SWITCH_COUNTERS)}
    if eth != "absent":
        sw["eth"] = eth
    if ds is not None:
        sw["ds"] = ds
    if rig:
        sw["rig"] = 1
    return {"page": "/charts", "client": client, "kind": "switches", "switches": sw}


def _names(path, prefix):
    conn = sqlite3.connect(path)
    try:
        rows = conn.execute("SELECT name, SUM(n) FROM perf_switch_counters GROUP BY name")
        return {n: v for n, v in rows if n.startswith(prefix)}
    finally:
        conn.close()


@pytest.mark.parametrize("eth", [2, -1, 0.5, "1", "on", True, False, None, [1], {"on": 1}])
def test_E1_anything_but_1_or_0_refuses_the_report_whole(store, eth):
    assert pb.record(_report(eth), ip="203.0.113.9", country_header="US", now=_T)["invalid"] == 1
    assert not store.exists() or sqlite3.connect(store).execute("SELECT COUNT(*) FROM perf_switch_days").fetchone()[0] == 0


def test_E1_a_report_without_it_is_stored_as_before(store):
    assert pb.record(_report(), ip="203.0.113.9", country_header="US", now=_T) == OK
    assert _names(store, "eth") == {}
    assert fd.build_day(_DAY)["by"]["eth"] == {"unknown": {"switches": 6, "under_60": 5, "over_60": 1, "under_60_pct": 83.3}}
    assert fd.build_day(_DAY)["eth_ds"] == {}


def test_E2_samples_go_under_their_side_by_the_cells_device_store_and_ds_rows_beside_them(store):
    ds_on = [[0, DS["held:no-room"], *_counts(1, 1)], [0, DS["ready"], *_counts(2)]]
    ds_off = [[0, DS["no-quota"], *_counts(0, 1)]]
    assert pb.record(_report(1, ds=ds_on), ip="203.0.113.9", country_header="US", now=_T) == OK
    assert pb.record(_report(0, ds=ds_off, client="desktop"), ip="203.0.113.10", country_header="US", now=_T) == OK
    assert pb.record(_report(1, ds=ds_on, rig=True), ip="203.0.113.11", country_header="US", now=_T) == OK
    assert _names(store, "eth:") == {
        "eth:on:b0": 3, "eth:on:b10": 1, "eth:off:b0": 3, "eth:off:b10": 1, "eth:no-store:b0": 4,
        "eth:on:reports": 1, "eth:off:reports": 1, "eth:no-store:reports": 2}
    assert _names(store, "ethx:") == {}, "every sample here is of regular hours"
    assert _names(store, "ethds:") == {
        "ethds:on:held:no-room:all": 2, "ethds:on:held:no-room:over60": 1, "ethds:on:ready:all": 2,
        "ethds:off:no-quota:all": 1, "ethds:off:no-quota:over60": 1}
    stray = {"eth:on:b0": 3, "eth:purple:b0": 9, "eth:on:b99": 9, "scr:charts:b0": 9}
    assert pb.named_counts(stray, "eth:", pb.SWITCH_ETH) == {"on": [3, *[0] * (_NB - 1)]}, "a name or bucket outside the lists"
    stray = {"ethds:on:ready:all": 2, "ethds:maybe:ready:all": 9, "ethds:on:nope:all": 9, "ethds:on:ready:some": 9}
    assert pb.eth_ds_counts(stray) == {"on": {"ready": {"switches": 2, "over_60": 0}}}


def test_E3_the_digest_names_each_side_and_the_rest_unknown_and_the_lines_say_it(store):
    ds_on = [[0, DS["held:no-room"], *_counts(1, 1)], [0, DS["ready"], *_counts(2)]]
    ds_off = [[0, DS["no-quota"], *_counts(0, 1)]]
    assert pb.record(_report(1, ds=ds_on), ip="203.0.113.9", country_header="US", now=_T) == OK
    assert pb.record(_report(0, ds=ds_off, client="desktop"), ip="203.0.113.10", country_header="US", now=_T) == OK
    assert pb.record(_report(client="ios"), ip="203.0.113.11", country_header="US", now=_T) == OK            # a page from before
    assert pb.record(_report(1, rig=True), ip="203.0.113.12", country_header="US", now=_T) == OK
    dg = fd.build_day(_DAY)
    eth = dg["by"]["eth"]
    assert dg["switches"] == 18 and sum(s["switches"] for s in eth.values()) == 18
    assert eth["on"] == {"switches": 4, "under_60": 3, "over_60": 1, "under_60_pct": 75.0}
    assert eth["off"] == eth["on"]
    assert eth["no-store"] == {"switches": 4, "under_60": 4, "over_60": 0, "under_60_pct": 100.0}
    assert eth["unknown"] == {"switches": 6, "under_60": 5, "over_60": 1, "under_60_pct": 83.3}
    assert dg["eth_ds"] == {
        "on": {"held:no-room": {"switches": 2, "over_60": 1}, "ready": {"switches": 2, "over_60": 0}},
        "off": {"no-quota": {"switches": 1, "over_60": 1}}}
    said = fd.lines(dg)
    shares = ("unknown 83.3% of 6 (1 over) | no-store 100.0% of 4 (0 over) in 2 reports"
              " | off 75.0% of 4 (1 over) in 1 report | on 75.0% of 4 (1 over) in 1 report")
    sessions = "on rth 75.0% of 4 (1 over) | off rth 75.0% of 4 (1 over)"
    assert said[6] == f"2026-12-09 by eth copies: {shares}; no room: on held:no-room 2 (1 over) | off no-quota 1 (1 over)"
    assert said[7] == f"2026-12-09 by eth copies and session: {sessions}"
    assert f"; by eth copies: {shares}; by eth copies and session: {sessions}; by screen: " in fd.today_line(dg, _T)
    # neither side recorded a "no room" word: the line ends at the shares; a day digested before the bit has no such lines
    quiet = {**dg, "eth_ds": {"on": {"ready": {"switches": 2, "over_60": 0}}}}
    assert fd.lines(quiet)[6].endswith("| on 75.0% of 4 (1 over) in 1 report")
    before = {**dg, "by": {k: v for k, v in dg["by"].items() if k != "eth"}}
    assert not any(" by eth copies" in s for s in fd.lines(before)) and len(fd.lines(before)) == len(said) - 2


def test_E4_the_cells_and_the_60_ms_share_are_what_they_are_without_it(store):
    assert pb.record(_report(client="browser"), ip="203.0.113.9", country_header="US", now=_T) == OK
    assert pb.record(_report(1, client="desktop"), ip="203.0.113.10", country_header="US", now=_T) == OK
    conn = sqlite3.connect(store)
    try:
        rows = {}
        cols = ", ".join(pb._SWITCH_B)
        for r in conn.execute(f"SELECT client, dev_store, {cols}, reports FROM perf_switch_days ORDER BY client, dev_store"):
            rows.setdefault(r[0], []).append(r[1:])
    finally:
        conn.close()
    assert rows["browser"] == rows["desktop"] == [(0, *_counts(2), 1), (1, *_counts(3, 1), 1)]
    by_client = pb.field_switch_speed(1, now=_T)["by_day"][0]["by_client"]
    assert by_client["browser"] == by_client["desktop"]


#: a device-store page's cell of the EXTENDED session (1 fast, 2 slow)
EXT_CELL = [0, 1, 0, 2, 0, *_counts(1, 2)]


def test_E5_reports_per_side_and_each_side_by_session(store):
    for ip, eth, cells in (("203.0.113.9", 1, [ON_CELL, EXT_CELL]), ("203.0.113.10", 1, [EXT_CELL]),
                           ("203.0.113.11", 0, [ON_CELL]), ("203.0.113.12", 0, [OFF_CELL])):
        assert pb.record(_report(eth, cells=cells), ip=ip, country_header="US", now=_T) == OK
    assert pb.record(_report(1, cells=[EXT_CELL], rig=True), ip="203.0.113.13", country_header="US", now=_T) == OK
    assert {k: v for k, v in _names(store, "eth:").items() if k.endswith(":reports")} == {
        "eth:on:reports": 2, "eth:off:reports": 1, "eth:no-store:reports": 1}, "a rig's report is on no side"
    assert _names(store, "ethx:") == {"ethx:on:b0": 2, "ethx:on:b10": 4}
    dg = fd.build_day(_DAY)
    assert dg["eth_reports"] == {"on": 2, "off": 1, "no-store": 1}
    on = dg["eth_session"]["on"]
    assert on["rth"] == {"switches": 4, "under_60": 3, "over_60": 1, "under_60_pct": 75.0}
    assert on["extended"] == {"switches": 6, "under_60": 2, "over_60": 4, "under_60_pct": 33.3}
    assert on["rth"]["switches"] + on["extended"]["switches"] == dg["by"]["eth"]["on"]["switches"] == 10
    assert dg["eth_session"]["off"]["extended"]["switches"] == 0
    said = fd.lines(dg)
    assert said[6] == ("2026-12-09 by eth copies: on 50.0% of 10 (5 over) in 2 reports | off 75.0% of 4 (1 over) in 1 report"
                       " | no-store 100.0% of 2 (0 over) in 1 report")
    assert said[7] == ("2026-12-09 by eth copies and session: on rth 75.0% of 4 (1 over) | on extended 33.3% of 6 (4 over)"
                       " | off rth 75.0% of 4 (1 over)")
    assert pb.eth_report_counts({"eth:on:reports": 3, "eth:purple:reports": 9, "scr:on:reports": 9}) == {"on": 3}
    # the two lines hold fixed names and numbers only (tests/test_chart_field_digest.py D13 reads a day with no side)
    words = set("by eth copies and session in report reports of over rth extended".split())
    for token in re.split(r"[\s|;,=()%+]+", " ".join(said[6:8])):
        bare = token.rstrip(":")
        assert not bare or bare in pb.SWITCH_ETH or bare in words or re.fullmatch(r"[\d.:-]+", bare), f"not a fixed name: {token!r}"
