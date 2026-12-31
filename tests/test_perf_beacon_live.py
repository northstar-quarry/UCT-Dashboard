"""The switches report's `live` rows (2026-12-30): per press of a chart whose price is moving, the time to the picture AND its
current candle, the same presses' pictures alone, and how many had no candle to wait for or were left before it came. (A
member: "every time i switch to new chart on intraday timeframe there is a little lag in loading the current price".)

  L1  the server's list is the page's own, index for index
  L2  rows are filed by kind of press, what and session; a rig's report adds to none
  L3  the digest and its lines: regular and extended hours each, shares under 60 and 250 ms, the middle and nine in ten; a day
      with no row, or digested before them, has no such line and the others stay where they are
  L4  the line fits its room whatever the numbers, and holds fixed names, words and numbers only
  L5  the cells, their buckets and the 60 ms share are what they are without the rows
  L6  a bad `live` refuses the report whole
  L7  the rows can never outweigh the intraday cells of THEIR PRESS AND SESSION in any bucket, every candle has its picture,
      and none came before it
  L8  the hourly line of today says it too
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

_T = datetime(2026, 12, 30, 15, 30, tzinfo=timezone.utc).timestamp()      # Wednesday 12-30, 10:30 ET
_DAY = "2026-12-30"
_NB = len(pb.SWITCH_BUCKET_EDGES_MS) + 1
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


def _counts(**at):
    """`_counts(b0=3, b10=1)`: samples by bucket."""
    c = [0] * _NB
    for b, n in at.items():
        c[int(b[1:])] = n
    return c


def _cell(trig, session, tf="intraday-other", **at):
    return [pb.SWITCH_TF.index(tf), 1, pb.SWITCH_TRIGGER.index(trig), 2, session, *_counts(**at)]


def _row(trig, what, session, **at):
    return [pb.SWITCH_TRIGGER.index(trig), session, pb.SWITCH_LIVE.index(what), *_counts(**at)]


#: 10 typed and 4 arrow presses in regular hours, 5 typed in the extended session, and one on a daily chart
CELLS = [_cell("typed", RTH, b0=8, b10=2), _cell("list-key", RTH, "intraday-1m", b0=4), _cell("typed", EXT, b1=5),
         _cell("typed", RTH, "daily-plus", b2=1)]
#: 7 typed pictures at once, whose candles came 4 with them, 1 in 60 to 100 ms, 1 in 150 to 250 ms, 1 in 250 to 500 ms
LIVE = [_row("typed", "picture", RTH, b0=7), _row("typed", "candle", RTH, b0=4, b6=1, b8=1, b9=1), _row("typed", "quiet", RTH, b10=1),
        _row("typed", "left", RTH, b0=1), _row("list-key", "picture", RTH, b0=4), _row("list-key", "candle", RTH, b0=4),
        _row("typed", "picture", EXT, b1=2), _row("typed", "candle", EXT, b10=2), _row("typed", "quiet", EXT, b1=3)]


def _report(live="absent", cells=None, rig=False, client="browser"):
    sw = {"v": 1, "cells": cells if cells is not None else CELLS, "counters": [0] * len(pb.SWITCH_COUNTERS)}
    if live != "absent":
        sw["live"] = live
    if rig:
        sw["rig"] = 1
    return {"page": "/charts", "client": client, "kind": "switches", "switches": sw}


_ip = iter(range(1, 250))


def _send(report):
    return pb.record(report, ip=f"203.0.113.{next(_ip)}", country_header="US", now=_T)


def _names(path):
    conn = sqlite3.connect(path)
    try:
        return {n: v for n, v in conn.execute("SELECT name, SUM(n) FROM perf_switch_counters GROUP BY name") if n.startswith("live")}
    finally:
        conn.close()


def _live_said(dg):
    return [s for s in fd.lines(dg) if "current candle" in s]


def test_L1_the_list_is_the_pages_own_index_for_index():
    src = (Path(__file__).resolve().parents[1] / "app" / "src" / "lib" / "switchSpeed.js").read_text(encoding="utf-8")
    m = re.search(r"^export const SWITCH_LIVE = (.+?)\s*$", src, re.M)
    assert m, "SWITCH_LIVE is not declared on one line in switchSpeed.js"
    assert tuple(json.loads(m.group(1).replace("'", '"'))) == pb.SWITCH_LIVE == ("picture", "candle", "quiet", "left")
    beacon = (Path(__file__).resolve().parents[1] / "app" / "src" / "lib" / "perfBeacon.js").read_text(encoding="utf-8")
    m = re.search(r"\bSWITCH_MAX_LIVE_ROWS = (\d+)", beacon)
    assert m and int(m.group(1)) == len(set(pb.SWITCH_LIVE_KEYS)) == 6 * 2 * 4


def test_L2_rows_are_filed_by_press_what_and_session(store):
    assert _send(_report(LIVE)) == OK
    assert _send(_report([_row("typed", "left", RTH, b0=2)])) == OK                         # another report: summed
    want = {
        "live:typed:picture:rth:b0": 7, "live:typed:candle:rth:b0": 4, "live:typed:candle:rth:b6": 1, "live:typed:candle:rth:b8": 1, "live:typed:candle:rth:b9": 1,
        "live:typed:quiet:rth:b10": 1, "live:typed:left:rth:b0": 3, "live:list-key:picture:rth:b0": 4, "live:list-key:candle:rth:b0": 4,
        "live:typed:picture:ext:b1": 2, "live:typed:candle:ext:b10": 2, "live:typed:quiet:ext:b1": 3}
    assert _names(store) == want
    assert _send(_report(LIVE, rig=True)) == OK and _send(_report()) == OK
    assert _names(store) == want


def test_L3_the_digest_and_its_lines(store):
    assert _send(_report(LIVE)) == OK
    dg = fd.build_day(_DAY)
    assert set(dg["live"]) == {"rth", "ext"} and set(dg["live"]["rth"]) == {"all", "typed", "list-key"}
    assert dg["live"]["rth"]["typed"] == {
        "candle": {"presses": 7, "under_60_pct": 57.1, "under_250_pct": 85.7, "middle_under_ms": 16, "nine_in_ten_under_ms": 500},
        "picture": {"presses": 7, "under_60_pct": 100.0, "under_250_pct": 100.0, "middle_under_ms": 16, "nine_in_ten_under_ms": 16},
        "quiet": 1, "left": 1, "floor_60_pct": 50.0}
    assert _live_said(dg) == [
        "2026-12-30 press to picture AND current candle, regular hours: 72.7% under 60 ms, 90.9% under 250 ms, middle under 16 ms,"
        " 9 in 10 under 250 ms (11); those pictures alone: 100.0% under 60 ms, 100.0% under 250 ms, middle under 16 ms, 9 in 10 under"
        " 16 ms (11); nothing traded 1, left before it 1 (if late: 66.7%); by press: typed 57.1% under 60 ms, 85.7% under 250 ms, middle under 16 ms,"
        " 9 in 10 under 500 ms (7) | list-key 100.0% under 60 ms, 100.0% under 250 ms, middle under 16 ms, 9 in 10 under 16 ms (4)",
        "2026-12-30 press to picture AND current candle, extended hours: 0.0% under 60 ms, 0.0% under 250 ms, middle 500 ms or more,"
        " 9 in 10 500 ms or more (2); those pictures alone: 100.0% under 60 ms, 100.0% under 250 ms, middle under 25 ms, 9 in 10 under"
        " 25 ms (2); nothing traded 3, left before it 0; by press: typed 0.0% under 60 ms, 0.0% under 250 ms, middle 500 ms or more,"
        " 9 in 10 500 ms or more (2)"]
    # a day digested before the rows, and one on which no moving chart was pressed: no line, and the rest as it was
    rest = [s for s in fd.lines(dg) if "current candle" not in s]
    for without in ({k: v for k, v in dg.items() if k != "live"}, {**dg, "live": {}}):
        assert fd.lines(without) == rest
    # a name outside the lists is not read
    stray = {"live:typed:candle:rth:b0": 3, "live:typed:gone:rth:b0": 9, "live:swipe:candle:rth:b0": 9, "live:typed:candle:pre:b0": 9, "live:typed:candle:rth:b99": 9}
    assert pb.named_counts(stray, pb.SWITCH_LIVE_PREFIX, pb.SWITCH_LIVE_KEYS) == {"typed:candle:rth": [3, *[0] * (_NB - 1)]}


def test_L3_shares_the_middle_and_nine_in_ten():
    of = lambda **at: tuple(fd._live_time(_counts(**at)).values())      # noqa: E731
    assert of() == (0, None, None, None, None)
    assert of(b0=9, b9=1) == (10, 90.0, 90.0, 16, 16)                    # nine of ten are nine in ten
    assert of(b0=8, b9=2) == (10, 80.0, 80.0, 16, 500)
    assert of(b5=1, b6=1) == (2, 50.0, 100.0, 60, 100)                   # 50 to 60 ms is within 60, 60 to 100 is not
    assert of(b8=1, b9=1) == (2, 0.0, 50.0, 250, 500)                    # 150 to 250 ms is within 250
    assert of(b10=3) == (3, 0.0, 0.0, None, None)


def test_L3_those_left_before_their_candle_came_may_all_have_been_late():
    of = lambda candle, left: fd._live_floor(_counts(**candle), _counts(**left))      # noqa: E731
    assert of({"b0": 9, "b9": 1}, {}) == 90.0                            # none left: the share itself
    assert of({"b0": 9, "b9": 1}, {"b0": 10}) == 45.0                    # however fast their pictures were
    assert of({"b5": 1, "b6": 1}, {"b10": 2}) == 25.0                    # 50 to 60 ms is within 60, 60 to 100 is not
    assert of({}, {"b1": 1}) == 0.0 and of({}, {}) is None
    day = {"live:typed:candle:rth:b0": 3, "live:typed:picture:rth:b0": 3, "live:typed:quiet:rth:b0": 8, "live:typed:left:rth:b0": 1}
    assert fd._live_of(day)["rth"]["all"]["floor_60_pct"] == 75.0        # (those with none to wait for are no part of it)


def test_L3_presses_that_all_had_none_to_wait_for_or_were_left(store):
    assert _send(_report([_row("typed", "quiet", EXT, b1=3), _row("typed", "left", EXT, b1=1)])) == OK
    said = _live_said(fd.build_day(_DAY))
    assert said == ["2026-12-30 press to picture AND current candle, extended hours: none; those pictures alone: none; nothing traded 3,"
                    " left before it 1; by press: none"]


def test_L3_a_day_with_no_row_has_no_line(store):
    assert _send(_report()) == OK
    dg = fd.build_day(_DAY)
    assert dg["live"] == {} and _live_said(dg) == [] and _names(store) == {}


def test_L4_the_line_fits_its_room_and_holds_fixed_names_only():
    t = {"presses": 999_999, "under_60_pct": 88.8, "under_250_pct": 99.9, "middle_under_ms": None, "nine_in_ten_under_ms": None}
    one = {"candle": t, "picture": t, "quiet": 999_999, "left": 999_999, "floor_60_pct": 88.8}
    full = {"day": _DAY, "live": {ses: {k: one for k in ("all", *pb.SWITCH_TRIGGER)} for ses in ("rth", "ext")}}
    said = fd.live_lines(full, _DAY)
    assert len(said) == 2 and all(len(fd.PREFIX + s) <= fd.MAX_LINE for s in said)
    for k in ("typed", "click", "list-key", "tf", "range", "other"):
        assert re.search(rf"\b{k} 88\.8% under 60 ms", said[0]), f"{k} cut off"
    words = set("press to picture and current candle regular extended hours under ms middle in or more those pictures alone nothing traded left before it if late by none".split())
    for token in re.split(r"[\s|;,=()%+]+", said[0]):
        bare = token.rstrip(":").lower()
        assert not bare or bare in pb.SWITCH_TRIGGER or bare in words or re.fullmatch(r"[\d.:-]+", bare), f"not a fixed name: {token!r}"


def test_L5_everything_else_is_what_it_is_without_the_rows(store):
    assert _send(_report(client="browser")) == OK
    assert _send(_report(LIVE, client="desktop")) == OK
    conn = sqlite3.connect(store)
    try:
        cols = ", ".join(pb._SWITCH_B)
        rows, names = {}, {}
        for r in conn.execute(f"SELECT client, tf, dev_store, trig, route, rth, {cols}, reports, reports_all_under, senders"
                              " FROM perf_switch_days ORDER BY client, tf, trig, rth"):
            rows.setdefault(r[0], []).append(r[1:])
        for client, name, n in conn.execute("SELECT client, name, n FROM perf_switch_counters WHERE name NOT LIKE 'live:%' AND name NOT LIKE 'region:%'"):
            names.setdefault(client, {})[name] = n
    finally:
        conn.close()
    assert rows["browser"] == rows["desktop"] and len(rows["browser"]) == 4
    assert names.get("browser") == names.get("desktop")
    by_client = pb.field_switch_speed(1, now=_T)["by_day"][0]["by_client"]
    assert by_client["browser"] == by_client["desktop"]


GOOD = _row("typed", "left", RTH, b0=1)


@pytest.mark.parametrize("bad", [
    "candle", {"candle": 1}, 1, None,
    [GOOD, "candle"], [GOOD[:-1]], [[*GOOD, 0]],
    [[len(pb.SWITCH_TRIGGER), *GOOD[1:]]], [[-1, *GOOD[1:]]], [["typed", *GOOD[1:]]], [[True, *GOOD[1:]]],
    [[GOOD[0], 2, *GOOD[2:]]], [[*GOOD[:2], len(pb.SWITCH_LIVE), *GOOD[3:]]], [[*GOOD[:2], "left", *GOOD[3:]]],
    [[*GOOD[:3], *_counts()]], [[*GOOD[:3], 0.5, *GOOD[4:]]], [[*GOOD[:3], -1, *GOOD[4:]]],
    [GOOD, GOOD],
])
def test_L6_a_bad_live_refuses_the_report_whole(store, bad):
    got = _send(_report(bad))
    if bad is None:                       # a key that says nothing is an absent one, as `ds` and `scr` read it
        assert got == OK and _names(store) == {}
        return
    assert got["invalid"] == 1
    assert not store.exists() or sqlite3.connect(store).execute("SELECT COUNT(*) FROM perf_switch_days").fetchone()[0] == 0


def test_L7_never_more_than_the_cells_and_every_candle_after_its_picture(store):
    pair = lambda trig, ses, pic, can: [_row(trig, "picture", ses, **pic), _row(trig, "candle", ses, **can)]      # noqa: E731
    fits = [*pair("typed", RTH, {"b0": 8, "b10": 1}, {"b0": 3, "b4": 4, "b10": 2}), _row("typed", "quiet", RTH, b10=1)]     # exactly the cells
    assert _send(_report(fits)) == OK
    for why, over in {
            "9 fast of 8, over two rows": [_row("typed", "quiet", RTH, b0=5), _row("typed", "left", RTH, b0=4)],
            "3 slow of 2: fewer in all, too many in the bucket": [_row("typed", "left", RTH, b10=3)],
            "5 arrow presses of 4, though 10 were typed": [_row("list-key", "left", RTH, b0=5)],
            "typed in the extended session, more than there": [_row("typed", "left", EXT, b1=6)],
            "typed in the extended session, at once, as only regular hours had it": [_row("typed", "left", EXT, b0=1)],
            "a daily chart's press has no such candle": [_row("typed", "left", RTH, b2=1)],
            "a candle without its picture": [_row("typed", "candle", RTH, b0=1)],
            "a picture without its candle": [_row("typed", "picture", RTH, b0=1)],
            "one more candle than pictures": pair("typed", RTH, {"b0": 2}, {"b0": 2, "b9": 1}),
            "a candle before its picture": pair("typed", RTH, {"b10": 1}, {"b0": 1}),
            "the slower of two before its picture": pair("typed", RTH, {"b0": 1, "b10": 1}, {"b0": 1, "b5": 1}),
            "one of two before its picture": pair("typed", RTH, {"b0": 1, "b10": 1}, {"b0": 2})}.items():
        assert _send(_report(over))["invalid"] == 1, why


def test_L8_the_hourly_line_of_today(store, monkeypatch, capsys):
    monkeypatch.setenv(fd.FLAG, "1")
    monkeypatch.setattr(fd, "_claimed", set())
    monkeypatch.setattr(fd, "_session_hour", lambda now: f"{_DAY}T10")
    assert _send(_report(LIVE)) == OK
    capsys.readouterr()
    fd._say_more({}, [], _T)
    said = [s for s in capsys.readouterr().out.splitlines() if "current candle" in s]
    assert [s.split(": ")[0] for s in said] == [
        f"[field-digest] today so far {_DAY} 10:30 ET press to picture AND current candle, {name} hours" for name in ("regular", "extended")]
