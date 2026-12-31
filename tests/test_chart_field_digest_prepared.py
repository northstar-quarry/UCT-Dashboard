"""What became of the chart prepared on the hidden layer, in the `[field-digest]` lines (api/services/chart_field_digest.py,
"THE PREPARED CHART"). The digest itself: tests/test_chart_field_digest.py.

  W1  a day, all presses together and by kind of press: the line word for word; the clients are summed; an automated
      browser is not in it, and neither is a press that is no switch (a scroll, a menu)
  W2  the reasons past the twelfth are summed, and no line is over MAX_LINE whatever the numbers
  W3  once per deploy the seven days up to the newest trading day that is over (a day without a session only if it recorded
      something), once per later day that day alone, by one process; off it says nothing; the store's rebuild is waited for
  W4  a read that fails is printed and costs the digest, the beat and the hour's other lines nothing
  W5  today so far comes with the hourly lines, after them
  W6  a stored name outside perf_beacon's lists is not said, and the read changes nothing
"""
from __future__ import annotations

import sqlite3
import threading
from datetime import datetime
from zoneinfo import ZoneInfo

import pytest

from api.services import chart_field_digest as fd
from api.services import perf_beacon as pb

ET = ZoneInfo("America/New_York")
TYPE = {t: i for i, t in enumerate(pb.RUM_TYPES)}
WHY = {w: i for i, w in enumerate(pb.RUM_BUFFER)}
SAT_NIGHT = datetime(2026, 12, 12, 0, 10, tzinfo=ET).timestamp()          # Friday 12-11 is over
HEAD = "prepared chart shown, per chart"


def at(day, hour=12, minute=0):
    y, m, d = map(int, day.split("-"))
    return datetime(y, m, d, hour, minute, tzinfo=ET).timestamp()


@pytest.fixture
def store(tmp_path, monkeypatch):
    monkeypatch.setenv("PERF_BEACON_DB_PATH", str(tmp_path / "perf.db"))
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setenv(fd.FLAG, "1")
    monkeypatch.setenv("RAILWAY_DEPLOYMENT_ID", "deploy-1")
    for k in (fd.TARGET_FLAG, fd.MIN_FLAG, pb.KILL_SWITCH):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setattr(pb, "_last_prune", 0.0)
    monkeypatch.setattr(pb, "_keys", {})
    monkeypatch.setattr(pb, "_migrating", threading.Event())
    monkeypatch.setattr(fd, "_claimed", set())
    return tmp_path


_ips = iter(range(1, 60_000))


def page(day, *rows, rig=False, client="browser"):
    """One page's report on `day`: rows = (kind of press, outcome, charts)."""
    n = next(_ips)
    report = {"page": "/charts", "client": client, "kind": "interactions", "interactions": {
        "v": pb.RUM_VERSION, "env": [0, 0, 1, 1, pb._RIG_BIT if rig else 0], "build": "AbC12_-9", "cells": [],
        "counters": [0] * len(pb.RUM_COUNTERS), "loaf": None, "buf": [[TYPE[t], WHY[w], c] for t, w, c in rows]}}
    assert pb.record(report, ip=f"198.51.{n // 250}.{n % 250 + 1}", country_header="US", now=at(day))["stored"] == 1


def said(capsys, holding=HEAD):
    return [s[len(fd.PREFIX):] for s in capsys.readouterr().out.splitlines() if s.startswith(fd.PREFIX) and holding in s]


def another_process(monkeypatch):
    monkeypatch.setattr(fd, "_claimed", set())


def _friday():
    page("2026-12-11", ("typed", "flip", 60), ("typed", "stale", 10), ("typed", "shadow-other-row", 25), ("flip-key", "flip", 40),
         ("scroll", "flip", 900))
    page("2026-12-11", ("typed", "stale", 5), ("tf", "no-shadow", 3), client="desktop")
    page("2026-12-11", ("typed", "stale", 700), ("flip-key", "flip", 700), rig=True)


FRIDAY = (f"2026-12-11 {HEAD}: all 69.9% of 143 (not: shadow-other-row 25, stale 15, no-shadow 3)"
          " | flip-key 100.0% of 40 | typed 60.0% of 100 (not: shadow-other-row 25, stale 15) | tf 0.0% of 3 (not: no-shadow 3)")


def test_W1_the_days_line_word_for_word(store, capsys):
    _friday()
    fd.step(SAT_NIGHT)
    assert said(capsys)[-1] == FRIDAY


def test_W2_the_rest_of_the_reasons_and_the_cap(store):
    reasons = [w for w in pb.RUM_BUFFER if w != "flip"]
    got = {"typed": {w: 100 - i for i, w in enumerate(reasons)}}
    line = fd.prepared_lines(got, "2026-12-11")[-1].split(" | ")[-1]
    named = line.split("(not: ")[1].rstrip(")").split(", ")
    assert named[:12] == [f"{w} {100 - i}" for i, w in enumerate(reasons[:12])]
    assert named[12:] == [f"{len(reasons) - 12} more reasons {sum(100 - i for i in range(12, len(reasons)))}"]
    most = {k: {w: 10 ** 9 + i for i, w in enumerate(pb.RUM_BUFFER)} for k in fd.PRESSES}
    lines = fd.prepared_lines(most, "today so far 2026-12-30 16:04 ET")
    assert max(len(fd.PREFIX) + len(s) for s in lines) <= fd.MAX_LINE
    assert [k for k in ("all", *fd.PRESSES) if sum(f" {k} " in s for s in lines) != 1] == [], "a kind is lost, or said twice"


def test_W3_when_it_is_said(store, monkeypatch, capsys):
    _friday()
    page("2026-12-06", ("typed", "flip", 1))                                  # a Sunday press
    page("2026-12-04", ("typed", "flip", 1))                                  # the eighth day back
    pb._migrating.set()
    fd.step(SAT_NIGHT)
    assert said(capsys) == [], "the store is being rebuilt"
    pb._migrating.clear()
    fd.step(SAT_NIGHT)
    assert [s.split()[0] for s in said(capsys)] == ["2026-12-06", "2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11"]
    fd.step(SAT_NIGHT + 600)
    another_process(monkeypatch)
    fd.step(SAT_NIGHT + 700)
    assert said(capsys) == [], "said once, by one process"
    page("2026-12-14", ("tf", "flip", 2))
    fd.step(at("2026-12-15", 0, 10))
    assert said(capsys) == [f"2026-12-14 {HEAD}: all 100.0% of 2 | tf 100.0% of 2"], "a new day: that day alone"
    monkeypatch.setenv("RAILWAY_DEPLOYMENT_ID", "deploy-2")
    fd.step(at("2026-12-15", 0, 20))
    assert [s.split()[0] for s in said(capsys)] == ["2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11", "2026-12-14"], "a new deploy"
    monkeypatch.setenv(fd.FLAG, "0")
    monkeypatch.setenv("RAILWAY_DEPLOYMENT_ID", "deploy-3")
    fd.step(at("2026-12-16", 0, 20))
    assert said(capsys) == []


def test_W4_a_failing_read_costs_nothing(store, monkeypatch, capsys):
    _friday()

    def broken(*_):
        raise sqlite3.OperationalError("database is locked")
    monkeypatch.setattr(fd, "prepared_rows", broken)
    assert fd.step(SAT_NIGHT)[-1] == "2026-12-11"
    out = capsys.readouterr().out
    assert "[field-digest] prepared chart lines failed (non-fatal): OperationalError" in out
    assert "step failed" not in out and "press lines failed" not in out
    fd.step(at("2026-12-14", 11, 5))
    out = capsys.readouterr().out
    assert "today so far 2026-12-14 11:05 ET: " in out and "today so far 2026-12-14 11:05 ET by waiting chart: " in out


def test_W5_today_so_far(store, capsys):
    page("2026-12-14", ("typed", "flip", 3), ("typed", "stale", 1))
    fd.step(at("2026-12-14", 11, 5))
    hour = said(capsys, "today so far")
    assert hour[-1] == f"today so far 2026-12-14 11:05 ET {HEAD}: all 75.0% of 4 (not: stale 1) | typed 75.0% of 4 (not: stale 1)"
    assert "by waiting chart" in hour[1], "after the others"
    fd.step(at("2026-12-14", 11, 45))
    assert said(capsys, "today so far") == [], "once an hour"


def test_W6_only_names_of_the_lists_and_a_read_only(store, capsys):
    _friday()
    conn = pb._connect()
    with conn:
        conn.executemany("INSERT INTO perf_switch_counters (day, client, name, n) VALUES ('2026-12-11', 'browser', ?, 9)",
                         [("buf:typed:NVDA",), ("buf:NVDA:stale",), ("buf:typed",), ("hold:typed:x:all",)])
    before = conn.execute("SELECT * FROM perf_switch_counters ORDER BY 1, 2, 3").fetchall()
    assert fd.prepared_lines(fd.prepared_rows("2026-12-11", "2026-12-11")["2026-12-11"], "2026-12-11") == [FRIDAY]
    assert conn.execute("SELECT * FROM perf_switch_counters ORDER BY 1, 2, 3").fetchall() == before
    conn.close()
    assert fd.prepared_rows("2026-12-12", "2026-12-13") == {}
    assert fd.prepared_lines({}, "2026-12-12") == [f"2026-12-12 {HEAD}: none recorded"]
