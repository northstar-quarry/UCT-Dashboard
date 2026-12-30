"""The members' presses by processor cores and memory in the nightly `[field-digest]` lines
(api/services/chart_field_digest.py, "THE PRESSES BY DEVICE"). The digest itself: tests/test_chart_field_digest.py.

  P1  a day and the span up to it, by cores and by memory, for both measures, and by cores and press: every line, word
      for word; the automated browser is in none of them and on its own line, phones and tablets likewise (a
      narrow window of the desktop app is a computer's); a key typed into a text field is not in `input`; a scroll is
      no press
  P2  a press of exactly 60 ms is within 60 ms, one of 61 is not
  P3  the median is the bucket of the middle press, of an even number the lower one
  P4  the span is 14 calendar days: the 14th back counts, the 15th does not, today does not
  P5  the beat says it once per trading day that is over, by one process, on a weekend Friday's; off it says nothing;
      while the store's one-time rebuild runs it waits for the next beat
  P6  a read that fails or takes too long is printed, once, and costs the digest and the beat nothing
  P7  the read changes nothing in the store and goes through the table's key
  P8  whatever the numbers, no line is over MAX_LINE and no class is lost
  P9  the lines hold only names from perf_beacon's fixed lists, fixed words and numbers
"""
from __future__ import annotations

import re
import sqlite3
import threading
from datetime import datetime
from zoneinfo import ZoneInfo

import pytest

from api.services import chart_field_digest as fd
from api.services import perf_beacon as pb

ET = ZoneInfo("America/New_York")
CONTENT, INPUT = pb.RUM_MEASURES.index("content"), pb.RUM_MEASURES.index("input")
TYPE = {t: i for i, t in enumerate(pb.RUM_TYPES)}
CORES = {c: i for i, c in enumerate(pb.RUM_CORES)}
MEM = {m: i for i, m in enumerate(pb.RUM_MEM)}
FRI_NIGHT = datetime(2026, 12, 12, 0, 10, tzinfo=ET).timestamp()          # Friday 12-11 is over


def at(day, hour=12, minute=0):
    y, m, d = map(int, day.split("-"))
    return datetime(y, m, d, hour, minute, tzinfo=ET).timestamp()


@pytest.fixture
def store(tmp_path, monkeypatch):
    monkeypatch.setenv("PERF_BEACON_DB_PATH", str(tmp_path / "perf.db"))
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setenv(fd.FLAG, "1")
    for k in (fd.TARGET_FLAG, fd.MIN_FLAG, pb.KILL_SWITCH, "RAILWAY_DEPLOYMENT_ID"):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setattr(pb, "_last_prune", 0.0)
    monkeypatch.setattr(pb, "_keys", {})
    monkeypatch.setattr(pb, "_migrating", threading.Event())
    monkeypatch.setattr(fd, "_claimed", set())
    return tmp_path


_ips = iter(range(1, 60_000))


def member(day, cores, mem, *cells, rig=False, client="browser", vw="<=1920"):
    """One page's report on `day`: cells = (measure, press, {bucket: presses})."""
    out = []
    for measure, press, by in cells:
        counts = [by.get(i, 0) for i in range(len(pb.RUM_BUCKET_EDGES_MS) + 1)]
        top = max(by)
        longest = pb.RUM_BUCKET_EDGES_MS[top] if top < len(pb.RUM_BUCKET_EDGES_MS) else 700
        out.append([measure, TYPE[press], 1, 1, 0, 1, 1, *counts, longest])
    n = next(_ips)
    report = {"page": "/charts", "client": client, "kind": "interactions", "interactions": {
        "v": pb.RUM_VERSION, "env": [MEM[mem], CORES[cores], 1, pb.RUM_VW.index(vw), pb._RIG_BIT if rig else 0], "build": "AbC12_-9",
        "cells": out, "counters": [0] * len(pb.RUM_COUNTERS), "loaf": None}}
    assert pb.record(report, ip=f"198.51.{n // 250}.{n % 250 + 1}", country_header="US", now=at(day))["stored"] == 1


def said(capsys, holding=""):
    return [s[len(fd.PREFIX):] for s in capsys.readouterr().out.splitlines() if s.startswith(fd.PREFIX) and holding in s]


def presses(capsys):
    """The lines of this part alone."""
    return [s for s in said(capsys) if " by cores" in s or " by memory in GB" in s or "left out above" in s
            or "press lines" in s]


def _seed():
    # Friday: a small laptop (4 cores, 4 GB) and a big desktop; Monday: the laptop again
    member("2026-12-11", "<=4", "4", (CONTENT, "flip-key", {3: 6, 6: 3}), (CONTENT, "typed", {8: 1}),
           (INPUT, "flip-key", {2: 9}), (INPUT, "typed", {10: 500}), (INPUT, "scroll", {10: 40}))
    member("2026-12-11", ">16", ">=8", (CONTENT, "flip-click", {0: 200}), (INPUT, "flip-click", {0: 150, 1: 50}))
    member("2026-12-07", "<=4", "4", (CONTENT, "tf", {5: 2}), (INPUT, "tf", {4: 2}))
    member("2026-12-07", "unknown", "unknown", (CONTENT, "flip-key", {10: 1}), client="desktop", vw="<=640")
    # a phone's browser and a tablet with the app, each with a small laptop's cores and memory
    member("2026-12-11", "<=4", "4", (CONTENT, "flip-click", {9: 5}), vw="<=1024")
    member("2026-12-11", "<=4", "unknown", (INPUT, "flip-click", {1: 4}), client="ios", vw="<=1440")
    # the rig, on both days: slow, and in none of the numbers
    member("2026-12-11", "<=4", "4", (CONTENT, "flip-key", {10: 70}), (INPUT, "flip-key", {10: 60}), rig=True)
    member("2026-12-07", "<=4", "4", (CONTENT, "tf", {10: 7}), (INPUT, "typed", {10: 3}), rig=True, vw="<=640")


C, I = "within 60 ms from press to chart drawn (content)", "within 60 ms from press to next paint (input, without typed)"
SPAN = "2026-11-28 to 2026-12-11"
LAPTOP, LAPTOP_IN = "60.0% of 10 (4 over, median 33-40 ms)", "100.0% of 9 (0 over, median 25-33 ms)"
TOWER, TOWER_IN = "100.0% of 200 (0 over, median to 16 ms)", "100.0% of 200 (0 over, median to 16 ms)"
LINES = [
    f"2026-12-11 by cores, {C}: <=2 none | <=4 {LAPTOP} | <=8 none | <=16 none | >16 {TOWER} | unknown none",
    f"2026-12-11 by cores, {I}: <=2 none | <=4 {LAPTOP_IN} | <=8 none | <=16 none | >16 {TOWER_IN} | unknown none",
    f"2026-12-11 by memory in GB, {C}: <=1 none | 2 none | 4 {LAPTOP} | >=8 {TOWER} | unknown none",
    f"2026-12-11 by memory in GB, {I}: <=1 none | 2 none | 4 {LAPTOP_IN} | >=8 {TOWER_IN} | unknown none",
    "2026-12-11 phones, tablets and browser windows up to 1024 px, left out above, within 60 ms:"
    " content 0.0% of 5 (5 over, median 250-500 ms) | input 100.0% of 4 (0 over, median 16-25 ms)",
    "2026-12-11 automated browsers, left out above: 70 presses (content), 60 (input)",
    f"{SPAN} by cores, {C}: <=2 none | <=4 66.7% of 12 on 2 days (4 over, median 33-40 ms) | <=8 none | <=16 none"
    " | >16 100.0% of 200 on 1 day (0 over, median to 16 ms) | unknown 0.0% of 1 on 1 day (1 over, median over 500 ms)",
    f"{SPAN} by cores, {I}: <=2 none | <=4 100.0% of 11 on 2 days (0 over, median 25-33 ms) | <=8 none | <=16 none"
    " | >16 100.0% of 200 on 1 day (0 over, median to 16 ms) | unknown none",
    f"{SPAN} by memory in GB, {C}: <=1 none | 2 none | 4 66.7% of 12 on 2 days (4 over, median 33-40 ms)"
    " | >=8 100.0% of 200 on 1 day (0 over, median to 16 ms) | unknown 0.0% of 1 on 1 day (1 over, median over 500 ms)",
    f"{SPAN} by memory in GB, {I}: <=1 none | 2 none | 4 100.0% of 11 on 2 days (0 over, median 25-33 ms)"
    " | >=8 100.0% of 200 on 1 day (0 over, median to 16 ms) | unknown none",
    f"{SPAN} by cores and press, {C}: <=2 none | <=4 flip-key 66.7% of 9 (3 over, median 33-40 ms), typed 0.0% of 1"
    " (1 over, median 150-250 ms), tf 100.0% of 2 (0 over, median 50-60 ms) | <=8 none | <=16 none"
    " | >16 flip-click 100.0% of 200 (0 over, median to 16 ms) | unknown flip-key 0.0% of 1 (1 over, median over 500 ms)",
    f"{SPAN} phones, tablets and browser windows up to 1024 px, left out above, within 60 ms:"
    " content 0.0% of 5 on 1 day (5 over, median 250-500 ms) | input 100.0% of 4 on 1 day (0 over, median 16-25 ms)",
    f"{SPAN} automated browsers, left out above: 77 presses (content), 60 (input);"
    " the table holds 16 of at most 200000 rows",
]


def test_P1_the_day_and_the_span_by_cores_memory_and_press(store, capsys):
    _seed()
    fd.step(now=FRI_NIGHT)
    assert presses(capsys) == LINES


def test_P2_sixty_itself_is_within_sixty(store):
    edge = pb.RUM_BUCKET_EDGES_MS.index(60)                   # interactionSpeed.js rumBucketOf: a sample AT an edge is in this one
    row = lambda i: ("2026-12-11", CONTENT, TYPE["tf"], 1, 1, 0, *[1 if b == i else 0 for b in range(fd._NRB)])
    assert fd._press_part([row(edge)], False) == "100.0% of 1 (0 over, median 50-60 ms)"
    assert fd._press_part([row(edge + 1)], False) == "0.0% of 1 (1 over, median 60-100 ms)"


@pytest.mark.parametrize("by, want", [({0: 1, 1: 1}, "to 16"), ({0: 1, 1: 2}, "16-25"), ({3: 2, 7: 2}, "33-40"), ({3: 2, 7: 3}, "100-150"),
                                      ({10: 1}, "over 500")])
def test_P3_the_median_is_the_bucket_of_the_middle_press(by, want):
    row = ("2026-12-11", CONTENT, TYPE["tf"], 1, 1, 0, *[by.get(b, 0) for b in range(fd._NRB)])
    assert fd._press_part([row], False).endswith(f"median {want} ms)")


def test_P4_the_span_is_fourteen_days(store, capsys):
    for day, n in (("2026-11-27", 1000), ("2026-11-28", 1), ("2026-12-11", 10), ("2026-12-12", 100)):
        member(day, "<=8", ">=8", (CONTENT, "flip-key", {0: n}))
    fd.step(now=at("2026-12-12", 23, 0))
    got = presses(capsys)
    assert " | <=8 100.0% of 10 (0 over" in got[0]
    assert [s for s in got if s.startswith(f"{SPAN} by cores, {C}: ") and "<=8 100.0% of 11 on 2 days (0 over" in s]


def test_P5_once_per_trading_day_that_is_over(store, monkeypatch, capsys):
    _seed()
    monkeypatch.setenv(fd.FLAG, "0")
    fd.step(now=FRI_NIGHT)
    assert presses(capsys) == [], "off: nothing"
    monkeypatch.setenv(fd.FLAG, "1")
    fd.step(now=at("2026-12-11", 23, 50))
    assert not [s for s in presses(capsys) if s.startswith("2026-12-11 ")], "the day is not over: Thursday's"
    pb._migrating.set()
    fd.step(now=FRI_NIGHT)
    assert presses(capsys) == []
    pb._migrating.clear()
    fd.step(now=FRI_NIGHT + 600)
    assert presses(capsys) == LINES, "said by the next beat"
    fd.step(now=FRI_NIGHT + 1200)
    monkeypatch.setattr(fd, "_claimed", set())                # another web process, and the whole weekend
    for t in (FRI_NIGHT + 1800, at("2026-12-13"), at("2026-12-14", 23, 0)):
        fd.step(now=t)
    assert presses(capsys) == []
    fd.step(now=at("2026-12-15", 0, 5))
    got = presses(capsys)
    assert got[0] == "2026-12-14 presses by cores and memory: none recorded" and got[1].startswith("2026-12-01 to 2026-12-14 by cores, ")
    assert [p.name for p in store.glob("*.presses.*")] == ["chart_field_digest.json.presses.2026-12-14.said"]


def test_P6_a_read_that_fails_or_takes_too_long_costs_nothing(store, monkeypatch, capsys):
    _seed()
    real = fd.press_rows

    def table_gone(first, last):
        raise RuntimeError("no such luck")
    monkeypatch.setattr(fd, "press_rows", table_gone)
    week = ["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11"]
    assert fd.step(now=FRI_NIGHT) == week and sorted(fd.stored()) == week, "the digest is stored and returned as ever"
    assert presses(capsys) == ["press lines failed (non-fatal): RuntimeError"]
    assert fd.step(now=FRI_NIGHT + 600) == [] and presses(capsys) == [], "once"
    # a table of the size it may have, and no time at all to read it
    monkeypatch.setattr(fd, "press_rows", real)
    conn = pb._connect()
    cols = [r[1] for r in conn.execute("PRAGMA table_info(perf_interaction_days)")]
    base = dict(zip(cols, conn.execute("SELECT * FROM perf_interaction_days LIMIT 1").fetchone()))
    with conn:
        conn.executemany(f"INSERT INTO perf_interaction_days VALUES ({', '.join('?' * len(cols))})",
                         [tuple({**base, "wmask": 1000 + i, "day": "2026-12-14"}[c] for c in cols) for i in range(5000)])
    conn.close()
    monkeypatch.setattr(fd, "PRESS_READ_MAX_S", 0.0)
    assert fd.step(now=at("2026-12-15", 0, 5)) == ["2026-12-14"]
    assert presses(capsys) == ["press lines failed (non-fatal): OperationalError (interrupted)"]


def test_P7_the_read_changes_nothing_and_uses_the_key(store, monkeypatch):
    _seed()
    dump = lambda: sqlite3.connect(store / "perf.db").execute("SELECT * FROM perf_interaction_days ORDER BY 1, 2, 3, 4, 5").fetchall()
    before = dump()
    assert before and len(fd.press_rows("2026-12-07", "2026-12-11")[0]) == 15
    assert dump() == before
    conn = pb._connect()
    plan = " ".join(r[3] for r in conn.execute("EXPLAIN QUERY PLAN " + fd._PRESS_SQL, ("2026-12-07", "2026-12-11")))
    conn.close()
    assert re.search(r"SEARCH perf_interaction_days USING INDEX \S+ \(day>\? AND day<\?\)", plan), plan
    # ...and could not write if it tried
    monkeypatch.setattr(fd, "_PRESS_SQL", "DELETE FROM perf_interaction_days WHERE day >= ? AND day <= ?")
    with pytest.raises(sqlite3.OperationalError, match="readonly|read-only"):
        fd.press_rows("2026-12-07", "2026-12-11")
    assert dump() == before


def test_P8_no_line_is_over_the_cap_and_no_class_is_lost():
    many = [999_999] * fd._NRB
    rows = [("2026-12-11", m, t, c, g, apart, *many) for m in (CONTENT, INPUT) for t in fd._PRESS_TYPES
            for c in CORES.values() for g in MEM.values() for apart in (0, fd._RIG, fd._SMALL)]
    got = fd.press_lines(rows, len(rows), "2026-11-28", "2026-12-11")
    assert max(len(fd.PREFIX + s) for s in got) <= fd.MAX_LINE
    by_press = [s for s in got if s.startswith(f"{SPAN} by cores and press, ")]
    assert len(by_press) == 2, "more than one line holds: two, each with its head"
    parts = [p for s in by_press for p in s.split("(content): ", 1)[1].split(" | ")]
    assert [p.split(" ", 1)[0] for p in parts] == ["<=2", "<=4", "<=8", "<=16", ">16", "unknown"]
    assert all([w for w in fd.PRESSES if f"{w} " in p] == list(fd.PRESSES) and p.endswith("ms)") for p in parts)


def test_P9_the_lines_hold_only_fixed_names_and_numbers(store, capsys):
    _seed()
    names = {*pb.RUM_CORES, *pb.RUM_MEM, *pb.RUM_TYPES, *pb.RUM_MEASURES}
    words = set("by cores and press memory in GB within ms from to chart drawn next paint without none of on day days over median"
                " automated browsers left out above presses recorded the table holds at most rows phones tablets browser windows up px".split())
    fd.step(now=FRI_NIGHT)
    text = presses(capsys) + fd.press_lines([], 0, "2026-11-28", "2026-12-11")
    for token in re.split(r"[\s|;,()%]+", " ".join(text)):
        bare = token.rstrip(":")
        assert not bare or bare in names or bare in words or re.fullmatch(r"[\d.-]+", bare), f"not a fixed name: {token!r}"
