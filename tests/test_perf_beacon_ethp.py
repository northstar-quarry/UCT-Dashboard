"""The switches report's `ethp` rows (2026-12-29): of the samples whose charts show extended hours, what those charts were
drawn from: no extended-hours copy (`none`), the device's copy with a server answer on it by then (`joined`), the copy
alone (`copy`). It says whether the copies answer members' presses at all and how fast where they do, beside the same
charts on the devices without the copies.

  P1  the server's list is the page's own, index for index
  P2  rows are filed under the report's side, by what they were drawn from and by session; a rig's report and a report
      that does not say its side add to none
  P3  the digest and its line: each side by session, in the page's words; a day with no row, or digested before them,
      has no such line and the others stay where they are
  P4  the cells, their buckets, the 60 ms share and the sides are what they are without the rows
  P5  a bad `ethp` refuses the report whole
  P6  the rows can never outweigh the cells of THEIR SESSION in any bucket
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
FROM = {name: i for i, name in enumerate(pb.SWITCH_ETHP)}
EXT, RTH = 0, 1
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


#: a device-store page: 10 switches in the extended session (8 fast, 2 slow) and 5 in regular hours (4 fast, 1 slow)
CELLS = [[1, 1, 0, 2, EXT, *_counts(8, 2)], [1, 1, 0, 2, RTH, *_counts(4, 1)]]


def _row(frm, session, fast=0, slow=0):
    return [FROM[frm], session, *_counts(fast, slow)]


def _report(ethp="absent", eth=1, cells=None, rig=False, client="browser"):
    sw = {"v": 1, "cells": cells if cells is not None else CELLS, "counters": [0] * len(pb.SWITCH_COUNTERS)}
    if eth is not None:
        sw["eth"] = eth
    if ethp != "absent":
        sw["ethp"] = ethp
    if rig:
        sw["rig"] = 1
    return {"page": "/charts", "client": client, "kind": "switches", "switches": sw}


_ip = iter(range(1, 250))


def _send(report):
    return pb.record(report, ip=f"203.0.113.{next(_ip)}", country_header="US", now=_T)


def _names(path, prefix="ethp"):
    conn = sqlite3.connect(path)
    try:
        return {n: v for n, v in conn.execute("SELECT name, SUM(n) FROM perf_switch_counters GROUP BY name") if n.startswith(prefix)}
    finally:
        conn.close()


def test_P1_the_list_is_the_pages_own_index_for_index():
    src = (Path(__file__).resolve().parents[1] / "app" / "src" / "lib" / "switchSpeed.js").read_text(encoding="utf-8")
    m = re.search(r"^export const SWITCH_ETHP = (.+?)\s*$", src, re.M)
    assert m, "SWITCH_ETHP is not declared on one line in switchSpeed.js"
    assert tuple(json.loads(m.group(1).replace("'", '"'))) == pb.SWITCH_ETHP == ("none", "joined", "copy")
    # the session index is a cell's own: 1 inside the regular session
    assert pb.SWITCH_ETHP_SESSION == ("ext", "rth") and pb._SWITCH_KEY[-1] == "rth"
    assert len(set(pb.SWITCH_ETHP_KEYS)) == 2 * 2 * 3


def test_P2_rows_are_filed_under_the_reports_side_by_source_and_session(store):
    assert _send(_report([_row("copy", EXT, 3, 1), _row("joined", EXT, 2), _row("none", EXT, 1), _row("copy", RTH, 2, 1)])) == OK
    assert _send(_report([_row("copy", EXT, 1)])) == OK                                     # the same side again: summed
    assert _send(_report([_row("none", EXT, 5, 2)], eth=0)) == OK
    assert _names(store) == {
        "ethp:on:copy:ext:b0": 4, "ethp:on:copy:ext:b10": 1, "ethp:on:joined:ext:b0": 2, "ethp:on:none:ext:b0": 1,
        "ethp:on:copy:rth:b0": 2, "ethp:on:copy:rth:b10": 1, "ethp:off:none:ext:b0": 5, "ethp:off:none:ext:b10": 2}
    before = _names(store)
    assert _send(_report([_row("copy", EXT, 3)], rig=True)) == OK                           # a rig's
    assert _send(_report([_row("copy", EXT, 3)], eth=None)) == OK                           # no side said
    assert _names(store) == before


def test_P3_the_digest_and_its_line(store):
    assert _send(_report([_row("copy", EXT, 3, 1), _row("joined", EXT, 2), _row("none", EXT, 1, 1), _row("copy", RTH, 2)])) == OK
    assert _send(_report([_row("none", EXT, 5, 2), _row("none", RTH, 1)], eth=0)) == OK
    dg = fd.build_day(_DAY)
    assert dg["eth_from"] == {
        "on": {"ext": {"none": {"switches": 2, "under_60": 1, "over_60": 1, "under_60_pct": 50.0},
                       "joined": {"switches": 2, "under_60": 2, "over_60": 0, "under_60_pct": 100.0},
                       "copy": {"switches": 4, "under_60": 3, "over_60": 1, "under_60_pct": 75.0}},
               "rth": {"copy": {"switches": 2, "under_60": 2, "over_60": 0, "under_60_pct": 100.0}}},
        "off": {"ext": {"none": {"switches": 7, "under_60": 5, "over_60": 2, "under_60_pct": 71.4}},
                "rth": {"none": {"switches": 1, "under_60": 1, "over_60": 0, "under_60_pct": 100.0}}}}
    said = fd.lines(dg)
    assert said[6].startswith("2026-12-09 by eth copies: ") and said[7].startswith("2026-12-09 by eth copies and session: ")
    assert said[8] == ("2026-12-09 extended charts drawn from: on extended: copy 75.0% of 4 (1 over), joined 100.0% of 2 (0 over),"
                       " none 50.0% of 2 (1 over) | on rth: copy 100.0% of 2 (0 over)"
                       " | off extended: none 71.4% of 7 (2 over) | off rth: none 100.0% of 1 (0 over)")
    # fixed names, words and numbers only (tests/test_chart_field_digest.py D13 reads a day with no such row)
    words = set("extended charts drawn from on off rth of over".split())
    for token in re.split(r"[\s|;,=()%+]+", said[8]):
        bare = token.rstrip(":")
        assert not bare or bare in pb.SWITCH_ETHP or bare in words or re.fullmatch(r"[\d.:-]+", bare), f"not a fixed name: {token!r}"
    # a day digested before the rows, and one on which no extended chart was pressed: no line, and the rest as it was
    for quiet in ({k: v for k, v in dg.items() if k != "eth_from"}, {**dg, "eth_from": {}}):
        assert fd.lines(quiet) == said[:8] + said[9:]
    # a name outside the lists is not read
    stray = {"ethp:on:copy:ext:b0": 3, "ethp:on:device:ext:b0": 9, "ethp:no-store:copy:ext:b0": 9, "ethp:on:copy:pre:b0": 9, "ethp:on:copy:ext:b99": 9}
    assert pb.named_counts(stray, pb.SWITCH_ETHP_PREFIX, pb.SWITCH_ETHP_KEYS) == {"on:copy:ext": [3, *[0] * (_NB - 1)]}


def test_P3_a_day_with_no_row_has_no_line(store):
    assert _send(_report()) == OK
    dg = fd.build_day(_DAY)
    assert dg["eth_from"] == {} and _names(store) == {}
    assert not any("drawn from" in s for s in fd.lines(dg)) and any(" by eth copies and session: " in s for s in fd.lines(dg))


def test_P4_everything_else_is_what_it_is_without_the_rows(store):
    assert _send(_report(client="browser")) == OK
    assert _send(_report([_row("copy", EXT, 8, 2), _row("copy", RTH, 4, 1)], client="desktop")) == OK
    conn = sqlite3.connect(store)
    try:
        cols = ", ".join(pb._SWITCH_B)
        rows, names = {}, {}
        for r in conn.execute(f"SELECT client, tf, dev_store, trig, route, rth, {cols}, reports, reports_all_under, senders"
                              " FROM perf_switch_days ORDER BY client, rth"):
            rows.setdefault(r[0], []).append(r[1:])
        for client, name, n in conn.execute("SELECT client, name, n FROM perf_switch_counters WHERE name NOT LIKE 'ethp:%'"):
            names.setdefault(client, {})[name] = n
    finally:
        conn.close()
    assert rows["browser"] == rows["desktop"] and len(rows["browser"]) == 2
    assert {k: v for k, v in names["browser"].items() if not k.startswith("region:")} == \
        {k: v for k, v in names["desktop"].items() if not k.startswith("region:")}
    by_client = pb.field_switch_speed(1, now=_T)["by_day"][0]["by_client"]
    assert by_client["browser"] == by_client["desktop"]
    dg = fd.build_day(_DAY)
    assert dg["by"]["eth"]["on"]["switches"] == 30 and dg["eth_session"]["on"]["extended"]["switches"] == 20


GOOD = _row("copy", EXT, 1)


@pytest.mark.parametrize("bad", [
    "copy", {"copy": 1}, 1, None,
    [GOOD, "copy"], [GOOD[:-1]], [[*GOOD, 0]],
    [[3, *GOOD[1:]]], [[-1, *GOOD[1:]]], [["copy", *GOOD[1:]]], [[True, *GOOD[1:]]],
    [[GOOD[0], 2, *GOOD[2:]]],
    [[*GOOD[:2], *_counts()]], [[*GOOD[:2], 0.5, *GOOD[3:]]], [[*GOOD[:2], -1, *GOOD[3:]]],
    [GOOD, GOOD],
    [_row(f, s, 1) for f in FROM for s in (EXT, RTH)] + [GOOD],
])
def test_P5_a_bad_ethp_refuses_the_report_whole(store, bad):
    got = _send(_report(bad))
    if bad is None:                       # a key that says nothing is an absent one, as `ds` and `scr` read it
        assert got == OK and _names(store) == {}
        return
    assert got["invalid"] == 1
    assert not store.exists() or sqlite3.connect(store).execute("SELECT COUNT(*) FROM perf_switch_days").fetchone()[0] == 0


def test_P6_never_more_than_the_cells_of_their_session_in_any_bucket(store):
    fits = [_row("copy", EXT, 5, 1), _row("none", EXT, 3, 1), _row("joined", RTH, 4, 1)]      # exactly the cells
    assert _send(_report(fits)) == OK
    for over in ([_row("copy", EXT, 5), _row("none", EXT, 4)],          # 9 fast of 8, over two rows
                 [_row("copy", EXT, 0, 3)],                             # 3 slow of 2: fewer in all, too many in the bucket
                 [_row("copy", RTH, 5)]):                               # 5 fast of 4 in regular hours, though the day holds 12
        assert _send(_report(over))["invalid"] == 1, over
