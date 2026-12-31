"""A wrong candle of a wider copy takes the server's prices (api/services/ffseed_server_candles.py, FFSEED_SERVER_CANDLES).

What is pinned here (each proven able to fail):
  S  the switch: only the exact values arm it, by itself or behind the other two steps; dry changes nothing and says what
     `1` would do
  L  the list: all or nothing, and why it was not used is said; the one in the repo holds what it says
  J  what changes: a candle both hold takes the server's five values. No candle comes or goes, the marks stay; never a listed
     time, never a day after the list's last one, never where the two are on two price scales
  N  which copies: the listed ones of a wider pack in the list's order, not one a step before took, not one only the
     worker's store knows
  C  every other record stays byte for byte and every count stands; a fault changes nothing; no record waits in memory
  R  the seconds: a budget of its own, each pack its share, inside the pre-open pass's room behind the other two
  O  in the build: the wider list's packs alone; the one writer keeps off the listed copies in the list's days
  K  the kept candles (FFSEED_SERVER_CANDLES=keep): the builds after one with `1` hold them again without a read and without
     a second of the build's reading time; only where the candle has the prices it had; no file, or one that is not what it
     says, puts nothing in and the line says why; the file is written whole or not at all
"""
import gzip
import json
import logging
import os
import sqlite3

import numpy as np
import pytest

from api.services import (ffseed, ffseed_format as fmt, ffseed_left_out as lo, ffseed_server_candles as cd,
                          ffseed_served as sv, ffseed_short_copies as sc)
from api.services.ffseed_lake_rows import LakeIndex
from tests.test_ffseed_lake_rows import Tree
from tests.test_ffseed_left_out import REPO, Server, _build, _days, _index, _offline, _pack_bytes, _rows  # noqa: F401
from tests.test_ffseed_served import ASOF, DAYS, NIGHT, _five, _same_record
from tests.test_ffseed_short_copies import _counts, _pack

KNOBS = ("FFSEED_SERVER_CANDLES", "FFSEED_SERVER_CANDLES_BUDGET_S", "FFSEED_SHORT_COPIES")
KEY = "ext/5"


def _b36(n):
    out = ""
    while n:
        n, r = divmod(n, 36)
        out = "0123456789abcdefghijklmnopqrstuvwxyz"[r] + out
    return out


def _stay(*ts):
    """The times `ts` as the list writes them."""
    return " ".join(_b36(b // 60 - a // 60) for a, b in zip((0, *ts), ts))


def _put(tfs, until=ASOF, **more):
    """Write the list {tf: {ticker: the times that stay}} where the module looks for it."""
    tfs = {tf: {s: _stay(*sorted(ts)) for s, ts in names.items()} for tf, names in tfs.items()}
    body = {"v": 1, "made": "2026-11-19", "until": until.isoformat(), "tfs": tfs,
            "count": {tf: [len(x), sum(len(t.split()) for t in x.values())] for tf, x in tfs.items()}, **more}
    with open(cd.PATH, "w", encoding="ascii") as f:
        json.dump(body, f)
    cd._load.cache_clear()


@pytest.fixture(autouse=True)
def _own_knobs(monkeypatch, tmp_path):
    """(beside `_offline`) the switch and its knob start unset, the list is this test's own, and one read is in flight: the
    tests' clock is one thread's."""
    for k in KNOBS:
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setattr(cd, "PATH", str(tmp_path / "list.json"))
    monkeypatch.setattr(cd.Run, "THREADS", 1)
    monkeypatch.setattr(sc.Run, "THREADS", 1)
    cd._load.cache_clear()
    yield
    cd._load.cache_clear()


def _off(rows, at, by=1.01, dv=5):
    """`rows` with wrong prices, and `dv` shares more, in the candles numbered `at`."""
    return [dict(b, **{k: round(b[k] * by, 4) for k in "ohlc"}, v=b["v"] + dv) if i in at else b for i, b in enumerate(rows)]


def _run(door, how="on", keys=(KEY,), store_only=(), lake=None, **kw):
    return cd.Run(ASOF, "B", keys, store_only, how=how, lake=LakeIndex(lambda: lake or Tree({})),
                  reads=lo.Reads(fetch=door.fetch, now=door.now, mono=door.mono, sleep=door.sleep), **kw)


def _one(mine, theirs, stay=(), until=ASOF, say=None, named=(), how="on"):
    """(the pack before, after, the run) for one copy X of `mine`, listed, whose series the server answers `theirs`."""
    _put({"5": {"X": stay}}, until)
    door = Server()
    door.rows = {("X", "5"): theirs}
    door.say = {("X", "5"): say or {}}
    data, stats = _pack({"X": mine, "FULL": _five()}, named)
    run = _run(door, how)
    new, _st, _names = run.fill(KEY, data, stats)
    return data, new, run


# ---- S: the switch ---------------------------------------------------------------------------------------

@pytest.mark.parametrize("value, want", [(None, "off"), ("", "off"), ("0", "off"), ("true", "off"), ("on", "off"), ("2", "off"),
                                         ("lake", "off"), ("DRY", "dry"), (" dry ", "dry"), ("1", "on"), ("Keep", "keep"), ("kept", "off")])
def test_S1_only_the_exact_values_arm_the_switch(monkeypatch, value, want):
    if value is not None:
        monkeypatch.setenv("FFSEED_SERVER_CANDLES", value)
    assert cd.mode() == want


def test_S2_it_works_by_itself_and_last_behind_the_other_two(monkeypatch, caplog):
    _put({"5": {"X": ()}, "60": {"X": (), "Y": ()}})
    keys = {"5": ["AAA"], "60": [], "ext/5": [], "ext/15": [], "ext/60": [], "D": []}

    def begun(left_out, short, candles):
        for k, v in zip(("FFSEED_LEFT_OUT", "FFSEED_SHORT_COPIES", "FFSEED_SERVER_CANDLES"), (left_out, short, candles)):
            monkeypatch.setenv(k, v)
        return lo.begin(ASOF, "B", keys)
    assert begun("0", "0", "0") is None
    with caplog.at_level(logging.WARNING):
        alone = begun("0", "0", "1")
    assert type(alone) is cd.Run and (alone.how, alone.dry) == ("on", False)
    assert caplog.records[-1].getMessage() == (
        "[ffseed-server-candles] on build=B as-of 2026-11-18: at most 3 names and 2400 s, packs ext/5,ext/60")
    runs = begun("lake", "dry", "dry").runs
    assert [(type(r), r.dry) for r in runs] == [(lo.Run, False), (sc.Run, True), (cd.Run, True)]
    assert len({id(r._reads) for r in runs}) == len({id(r._lake) for r in runs}) == 1, "one door, one lake"
    assert [type(r) for r in begun("0", "1", "1").runs] == [sc.Run, cd.Run]
    assert [type(r) for r in begun("1", "0", "1").runs] == [lo.Run, cd.Run]


def test_S3_dry_gives_back_the_pack_it_was_given_and_says_what_1_does(caplog):
    good = _rows(_days(4))
    with caplog.at_level(logging.WARNING):
        data, new, dry = _one(_off(good, {5, 90}), good, how="dry")
        dry.close()
    assert new is data
    rep = dry.report[KEY]
    assert (rep["result"], rep["listed"], rep["asked"], rep["taken"], rep["candles"], rep["refused"]) == (
        "dry: nothing is changed", 1, 1, 1, 2, {})
    real = _one(_off(good, {5, 90}), good)[2].report[KEY]
    assert real.pop("keeps")["candles"] == 2 and "keeps" not in rep
    assert real["result"] == "changed" and {**real, "result": 0} == {**rep, "result": 0}, "dry says what `1` does"
    lines = [r.getMessage() for r in caplog.records if r.getMessage().startswith("[ffseed-server-candles] dry build=B")]
    assert " pack=ext/5: " in lines[0]
    assert json.loads(lines[-1].split(" done: ")[1])["packs"][KEY] == {k: rep[k] for k in cd.Run.LAST}


def test_S4_the_flag_ledger_names_the_switch_and_its_budget():
    rows = json.loads((REPO / "docs/feature_flags.json").read_text(encoding="utf-8"))["knobs"]
    default, values = cd.SERVER_CANDLES_MODE_FLAGS["FFSEED_SERVER_CANDLES"]
    row = rows["FFSEED_SERVER_CANDLES"]
    assert row["values"] == list(values) and default == "0" and row["status"] == "dark" and row["kind"] == "mode"
    assert f"FFSEED_SERVER_CANDLES_BUDGET_S ({int(cd.BUDGET_S)})" in row["note"]


# ---- L: the list -----------------------------------------------------------------------------------------

T0 = int(NIGHT.timestamp()) - 8 * 86400 + 8 * 3600              # (2026-11-11 12:00 UTC)
BAD = [("no file", None), ("not JSON", "{"), ("another version", {"v": 2}), ("no such timeframe", {"tfs": {"D": {"X": ""}}, "count": {"D": [1, 0]}}),
       ("a count that is not its own", {"count": {"5": [2, 1]}}), ("a time more than it says", {"count": {"5": [1, 0]}}),
       ("times that do not rise", {"tfs": {"5": {"X": _stay(T0) + " 0"}}, "count": {"5": [1, 2]}}),
       ("a time behind the last day", {"until": "2026-11-10"}), ("no ticker", {"tfs": {"5": {"x y": _stay(T0)}}}),
       ("no last day", {"until": None}), ("no text", {"tfs": {"5": {"X": 7}}})]


@pytest.mark.parametrize("what, body", BAD, ids=[b[0] for b in BAD])
def test_L1_a_list_that_is_not_what_it_says_takes_nothing_and_the_line_says_why(what, body, caplog):
    _put({"5": {"X": (T0,)}})
    if isinstance(body, dict):
        with open(cd.PATH, encoding="ascii") as f:
            body = json.dumps({**json.load(f), **body})
    os.remove(cd.PATH)
    if body is not None:
        with open(cd.PATH, "w", encoding="ascii") as f:
            f.write(body)
    door = Server()
    good = _rows(_days(4))
    door.rows = {("X", "5"): good}
    data, stats = _pack({"X": _off(good, {5})})
    with caplog.at_level(logging.WARNING):
        run = _run(door)
    assert "NOTHING is taken, the list was not used" in caplog.text
    assert run.fill(KEY, data, stats) == (data, stats, frozenset()) and door.calls == [] and run.report == {}


def test_L2_the_same_list_as_it_should_be_is_used():
    """(so that every case above fails for its own reason)"""
    good = _rows(_days(4))
    data, new, _r = _one(_off(good, {5}), good, stay=(T0,))
    assert fmt.read_served(new, "X") == good != fmt.read_served(data, "X")


def test_L3_the_list_in_the_repo_holds_what_it_says():
    got = cd._load(str(REPO / "api/data/ffseed_server_candles.json"))
    assert set(got["tfs"]) <= set(cd.TFS) and got["copies"] == sum(len(x) for x in got["tfs"].values())


# ---- J: what changes -------------------------------------------------------------------------------------

def test_J1_a_candle_both_hold_takes_the_servers_five_values_and_no_candle_comes_or_goes():
    """The server starts a day later than the copy, lacks a candle, has one more than the copy, and holds the day after: the
    copy keeps its own candles, and each one the server holds too is the server's."""
    good = _rows(_days(4))
    mine = _off(good, {3, 100, 150, 311})
    del mine[200]                                                # (a candle the copy never had)
    theirs = [b for i, b in enumerate(good) if i >= 78 and i != 150]
    data, new, run = _one(mine, theirs, named=("X",))
    got = fmt.read_served(new, "X")
    want = [b for i, b in enumerate(good) if i != 200]
    want[3], want[150] = mine[3], mine[150]                      # (before the answer begins; the candle it lacks)
    assert got == want and got != mine
    assert run.report[KEY]["candles"] == 2 and run.report[KEY]["result"] == "changed"
    assert fmt.read_trailer(new)["rth_whole"] == ["X"], "the mark is the copy's own"
    assert _same_record(new, data, "FULL")


@pytest.mark.parametrize("only", ["o", "h", "l", "c", "v"])
def test_J2_one_value_alone_is_a_difference(only):
    good = _rows(_days(4))
    mine = list(good)
    mine[40] = dict(good[40], **{only: good[40]["v"] + 1 if only == "v" else round(good[40][only] + 0.0001, 4)})
    _data, new, run = _one(mine, good)
    assert fmt.read_served(new, "X") == good and run.report[KEY]["candles"] == 1


def test_J3_a_listed_time_and_every_day_after_the_lists_last_one_stay_the_copys():
    good = _rows(_days(4))
    at = {10, 20, 233, 234, 300}                                 # (234: the first candle of the as-of session)
    mine = _off(good, at)
    _data, new, run = _one(mine, good, stay=(good[20]["t"],), until=DAYS[-2])
    got = fmt.read_served(new, "X")
    assert [i for i in range(len(good)) if got[i] != good[i]] == [20, 234, 300]
    assert [got[i] for i in (20, 234, 300)] == [mine[i] for i in (20, 234, 300)] and run.report[KEY]["candles"] == 2


@pytest.mark.parametrize("theirs, say, want", [
    ("same", {}, "same"), ("apart", {}, "no_common_candle"), ("none", {}, "no_rows"), ("half at 4 times", {}, "scale"),
    ("good", {"filling": True}, "filling"), ("good", {"tail_status": "unverified"}, None), ("good", {"tail_status": None}, None)])
def test_J4_why_a_copy_stays_as_it_is(theirs, say, want):
    good = _rows(_days(4))
    mine = _off(good, {5, 6, 100})
    answer = {"same": mine, "apart": _rows(_five(days=DAYS[:2])), "none": [], "good": good,
              "half at 4 times": _off(good, range(150), by=4.0, dv=0)}[theirs]
    data, new, run = _one(mine, answer, say=say)
    if want is None:                                             # (who verified the newest bar is no matter here)
        assert fmt.read_served(new, "X") == good
    else:
        assert new is data and run.report[KEY]["refused"] == {want: 1} and run.report[KEY]["result"] == "nothing to change"


def test_J5_a_known_split_that_does_not_show_and_a_known_wrong_bar_are_asked_of_the_result(monkeypatch):
    good = _rows(_days(4))
    mine, asked = _off(good, {5, 6, 100}), []
    monkeypatch.setattr(ffseed, "unapplied_splits", lambda sym, bars: asked.append((sym, bars)) or [("2026-11-18", 2.0)])
    data, new, run = _one(mine, good)
    assert new is data and run.report[KEY]["refused"] == {"basis": 1} and asked == [("X", good)]
    monkeypatch.setattr(ffseed, "unapplied_splits", lambda sym, bars: [])
    monkeypatch.setattr(sv, "known_wrong", lambda sym, tf, bars: (sym, tf, bars) == ("X", "5", good))
    data, new, run = _one(mine, good)
    assert new is data and run.report[KEY]["refused"] == {"known_wrong": 1}


def _pairs(n, wrong=(), by=1.03):
    rows = [{"t": i, "o": 1.0, "h": 1.0, "l": 1.0, "c": 10.0 + i % 3, "v": 1} for i in range(n)]
    return [(a, dict(a, c=a["c"] * by) if i in wrong else a) for i, a in enumerate(rows)]


@pytest.mark.parametrize("n, wrong, by, want", [
    (100, (), 1, False), (100, range(100), 1.0049, False), (100, range(100), 1.0051, True), (100, range(100), 0.25, True),
    (100, range(0, 24, 2), 1.03, False),                         # (12 wrong candles of 25 in a row: they are wrong, not on a scale)
    (100, range(0, 26, 2), 1.03, True), (100, range(75, 100), 2.0, True), (110, range(97, 110), 2.0, True),
    (110, range(98, 110), 2.0, False),                           # (the last look is at the last 25, whatever is left over)
    (10, range(4), 1.03, False), (10, range(5), 1.03, True), (1, (0,), 1.03, True), (25, range(13), 1.03, True)])
def test_J6_two_price_scales_anywhere_along_the_copy(n, wrong, by, want):
    assert cd.off_scale(_pairs(n, set(wrong), by)) is want


# ---- N: which copies -------------------------------------------------------------------------------------

def test_N1_the_listed_copies_of_a_wider_pack_that_no_step_before_took_in_the_lists_order():
    good = _rows(_days(4))
    bad = _off(good, {7})
    _put({"5": {s: () for s in ("Z", "TOOK", "ONLY", "AWAY", "X")}, "15": {"FREE": ()}})
    door = Server()
    door.rows = {(s, "5"): good for s in ("X", "TOOK", "ONLY", "AWAY", "FREE", "Z")}
    data, stats = _pack({s: bad for s in ("X", "TOOK", "ONLY", "FREE", "Z")})
    stats["left_out"] = {"taken": 1, "whole": 0, "lake": 0, "names": ["TOOK"]}
    run = _run(door, keys=("5", KEY), store_only=("only",))
    assert run.fill("5", data, stats) == (data, stats, frozenset()) and door.calls == [] and "5" not in run.report, "a main pack"
    new, _st, names = run.fill(KEY, data, stats)
    assert [c[1] for c in door.calls] == ["Z", "X"] and names == {"X", "Z"} and run.report[KEY]["listed"] == 2
    assert all(_same_record(new, data, s) for s in ("TOOK", "ONLY", "FREE"))
    assert cd.names(KEY) == {"X", "TOOK", "ONLY", "AWAY", "Z"} and cd.names("5") == cd.names("ext/60") == frozenset()


def test_N2_a_pack_that_is_not_the_keys_own_and_one_the_packs_knob_leaves_out(monkeypatch):
    _put({"5": {"X": ()}, "15": {"X": ()}})
    door = Server()
    data, stats = _pack({"X": _days(4)})
    run = _run(door, keys=("ext/15", KEY))
    assert run.fill("ext/15", data, stats) == (data, stats, frozenset()) and run.report["ext/15"]["result"].startswith("not taken")
    monkeypatch.setenv("FFSEED_LEFT_OUT_PACKS", "main")
    run = _run(door)
    assert run.fill(KEY, data, stats) == (data, stats, frozenset()) and door.calls == [] and run.report == {}


# ---- C: the bytes and the counts -------------------------------------------------------------------------

def test_C1_every_other_record_and_every_count_stand():
    good, short = _rows(_days(5)), _rows(_days(3, end=DAYS[-2]))  # (SHRT: silent in the last session)
    _put({"5": {"X": (), "SHRT": (), "SAME": ()}})
    door = Server()
    door.rows = {("X", "5"): good, ("SHRT", "5"): short, ("SAME", "5"): good}
    mine = {"X": _off(good, {0, 200}), "SHRT": _off(short, {1, 2, 233}), "SAME": good, "FULL": _five(), "NAMD": _days(3)}
    data, stats = _pack(mine, named=("NAMD", "SHRT"))
    was = dict(stats, left_out={"taken": 1, "whole": 1, "lake": 0, "names": ["ZZZ"]})      # what the step before it left
    new, st, names = _run(door).fill(KEY, data, was)
    assert names == {"X", "SHRT"} and (fmt.read_served(new, "X"), fmt.read_served(new, "SHRT")) == (good, short)
    assert all(_same_record(new, data, s) for s in ("SAME", "FULL", "NAMD"))
    assert _counts(new) == _counts(data) and {k: v for k, v in st.items() if k != "left_out"} == stats
    assert st["left_out"] == {"taken": 1, "whole": 1, "lake": 0, "names": ["ZZZ"],
                              "server_candles": {"list": "2026-11-19", "copies": 2, "candles": 5}}
    assert "server_candles" not in was["left_out"], "the stats it was given are not touched"
    new, st, _names = _run(door).fill(KEY, data, stats)
    assert st["left_out"]["names"] == [] and st["left_out"]["server_candles"]["copies"] == 2 and "left_out" not in stats


@pytest.mark.parametrize("fault", ["a record changed", "a candle went", "an exception"])
def test_C2_a_fault_or_an_exception_publishes_the_pack_it_was_given(monkeypatch, caplog, fault):
    good = _rows(_days(4))
    if fault == "a record changed":
        monkeypatch.setattr(lo, "added_fault", lambda *a: "X: a record the pack held changed")
    elif fault == "a candle went":
        real = cd.mended
        monkeypatch.setattr(cd, "mended", lambda *a: (lambda rows, both: (rows[:-1], both))(*real(*a)))
    else:
        monkeypatch.setattr(lo, "read_judge", lambda *a, **kw: 1 / 0)
    with caplog.at_level(logging.WARNING):
        data, new, run = _one(_off(good, {5}), good)
    assert new is data
    assert run.report[KEY]["result"] == {"a record changed": "NOT changed: X: a record the pack held changed",
                                         "a candle went": "NOT changed: X: a candle came or went",
                                         "an exception": "error: ZeroDivisionError"}[fault]


def test_C3_no_record_waits_in_memory_as_rows(monkeypatch):
    seen, real = [], lo.read_judge
    monkeypatch.setattr(lo, "read_judge", lambda *a, **kw: seen.append(real(*a, **kw)) or seen[-1])
    good = _rows(_days(4))
    _one(_off(good, {5}), good)
    assert [dict(r) for r in seen] == [{"X": True}]


# ---- R: the seconds --------------------------------------------------------------------------------------

def test_R1_a_budget_of_its_own_and_the_copies_it_does_not_reach_stay(monkeypatch):
    names = [f"N{i}" for i in range(4)]
    good = _rows(_days(3))
    _put({"5": {s: () for s in names}})
    monkeypatch.setenv("FFSEED_SERVER_CANDLES_BUDGET_S", "2.5")
    door = Server(latency=1.0)
    door.rows = {(s, "5"): good for s in names}
    data, stats = _pack({s: _off(good, {5}) for s in names})
    run = _run(door)
    new, _st, got = run.fill(KEY, data, stats)
    assert got == {"N0", "N1", "N2"} and run.report[KEY]["refused"] == {"not_reached": 1} and _same_record(new, data, "N3")
    assert run._secs == 0 and run.reads_s == run.report[KEY]["secs"] >= 3


def test_R2_each_pack_has_its_share_of_the_seconds_and_what_the_one_before_it_left(monkeypatch):
    """(so the hourly pack, the last and the longest, is not what a short night leaves out)"""
    good = _rows(_days(3))
    quarter = [b for b in good if b["t"] % 900 == 0]
    names = [f"N{i:02d}" for i in range(12)]
    _put({"5": {s: () for s in names[:4]}, "15": {s: () for s in names[:8]}})
    monkeypatch.setenv("FFSEED_SERVER_CANDLES_BUDGET_S", "5.4")
    door = Server(latency=1.0)
    door.rows = {**{(s, "5"): good for s in names}, **{(s, "15"): quarter for s in names}}
    five, stats = _pack({s: _off(good, {5}) for s in names[1:]})                       # (N00 is not in this pack)
    fifteen, stats15 = _pack({s: _off(quarter, {5}) for s in names}, tf="15")
    run = _run(door, keys=(KEY, "ext/15"))
    assert run.fill(KEY, five, stats)[2] == {"N01", "N02"}                             # (a third is 1.8 s; a read takes 1)
    assert run.fill("ext/15", fifteen, stats15)[2] == {"N00", "N01", "N02", "N03"}     # (the 3.4 s that are left)
    assert run.report[KEY]["refused"] == {"not_reached": 1} and run.report["ext/15"]["refused"] == {"not_reached": 4}
    one = _run(door, keys=("ext/15",))
    assert len(one.fill("ext/15", fifteen, stats15)[2]) == 6                           # (alone: all 5.4 s)


@pytest.mark.parametrize("room, want", [(None, (1500, 1200, 2400)), (9000, (1500, 1200, 2400)), (3000, (1500, 1200, 240)),
                                        (1000, (940, 0, 0)), (30, (0, 0, 0))])
def test_R3_it_comes_last_and_all_three_end_inside_the_room(monkeypatch, room, want):
    _put({"5": {"X": ()}})
    for k in ("FFSEED_LEFT_OUT", "FFSEED_SHORT_COPIES", "FFSEED_SERVER_CANDLES"):
        monkeypatch.setenv(k, "dry")
    runs = lo.begin(ASOF, "B", {KEY: []}, **({} if room is None else {"room_s": room})).runs
    assert tuple(r.budget for r in runs) == tuple(r._secs for r in runs) == want and lo.armed_s() == 5100
    monkeypatch.setenv("FFSEED_SERVER_CANDLES", "0")
    assert lo.armed_s() == 2700


# ---- O: in the build -------------------------------------------------------------------------------------

def test_O1_the_wider_pack_alone_in_one_build_and_the_one_writer_keeps_off_the_listed_copies(monkeypatch):
    from api.services import one_writer
    good = _rows(_days(9))
    table = {(s, "5"): _off(good, {50}) for s in ("AAA", "X", "Y", "Z")}
    door, lake = Server(), Tree({s: _index(first=0) for s in ("X", "Y", "Z")})
    door.rows = {(s, "5"): good for s in ("AAA", "X", "Y", "Z")}
    _put({"5": {"AAA": (), "X": (), "Z": ()}})
    real = lo.Reads
    monkeypatch.setattr(lo, "Reads", lambda **kw: real(fetch=door.fetch, now=door.now, mono=door.mono, sleep=door.sleep, **kw))
    monkeypatch.setattr(lo, "LakeIndex", lambda: LakeIndex(lambda: lake))
    kw = dict(syms=("AAA",), ext_symbols=["X", "Y", "Z"], complete=lambda s, tf: True)
    plain = _build(table, **kw)
    assert _build(table, lo.begin, **kw)["packs"] == plain["packs"] and door.calls == [], "off"
    monkeypatch.setenv("FFSEED_SERVER_CANDLES", "1")
    built = _build(table, lo.begin, **kw)
    assert built["packs"]["5"] == plain["packs"]["5"] and sorted(c[1] for c in door.calls) == ["X", "Z"]
    ext = built["packs"][KEY]
    assert fmt.read_served(ext, "X") == fmt.read_served(ext, "Z") == good and _same_record(ext, plain["packs"][KEY], "Y")
    m = built["manifest"]
    assert "left_out" not in m["tfs"]["5"]
    assert m["ext"]["5"]["left_out"] == {"taken": 0, "whole": 0, "lake": 0, "names": [],
                                         "server_candles": {"list": "2026-11-19", "copies": 2, "candles": 2}}
    stood = set()
    assert one_writer.packed_symbols(m, "5", _pack_bytes(built), stood) == ["AAA", "Y"] and stood == {"X", "Z"}
    assert one_writer.packed_symbols(plain["manifest"], "5", _pack_bytes(plain), set()) == ["AAA", "X", "Y", "Z"]


@pytest.mark.parametrize("sessions", [1, 3])
def test_O2_after_the_lists_last_day_the_one_writer_hands_over_the_rows_a_listed_copy_holds(monkeypatch, sessions):
    """Both together, two builds in a row (`1`, `keep`), the list ending the day before the newest session: every row the one
    writer sends of a listed copy is the row of its record in the pack, and none is from the list's days."""
    from api.services import one_writer
    good = _rows(_days(9))
    old = {50, len(good) - 100}                                         # (78 candles a session: both lie before the newest)
    mine = _off(good, old | {len(good) - 10})
    table = {(s, "5"): mine for s in ("AAA", "X", "Y")}
    door = Server()
    door.rows = {("X", "5"): good}
    _put({"5": {"X": ()}}, until=DAYS[-2])
    real = lo.Reads
    monkeypatch.setattr(lo, "Reads", lambda **kw: real(fetch=door.fetch, now=door.now, mono=door.mono, sleep=door.sleep, **kw))
    monkeypatch.setattr(lo, "LakeIndex", lambda: LakeIndex(lambda: Tree({})))
    monkeypatch.setenv("ONE_WRITER_TFS", "5")
    monkeypatch.setenv("ONE_WRITER_SESSIONS", str(sessions))
    store = sqlite3.connect(":memory:")
    store.execute("CREATE TABLE ohlcv (ticker, tf, ts, o, h, l, c, v)")
    store.executemany("INSERT INTO ohlcv VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                      [(s, tf, *(b[k] for k in "tohlcv")) for (s, tf), rows in table.items() for b in rows])
    for how in ("1", "keep"):
        monkeypatch.setenv("FFSEED_SERVER_CANDLES", how)
        built = _build(table, lo.begin, syms=("AAA",), ext_symbols=["X", "Y"], complete=lambda s, tf: True)
        pack, sent = fmt.read_served(built["packs"][KEY], "X"), {}
        assert pack == [good[i] if i in old else b for i, b in enumerate(mine)]
        idx = one_writer.publish(built["manifest"], put=lambda k, b, ct: sent.update({k: b}) is None,
                                 pack_bytes=_pack_bytes(built), conn=store)
        lines = {x[0]: x for x in map(json.loads, gzip.decompress(sent[idx["tfs"]["5"]["key"]]).splitlines())}
        assert [dict(zip("tohlcv", r)) for r in lines["X"][1]] == pack[-78:]
        assert lines["X"][2:] == ([idx["windows"][-1:]] if sessions == 3 else []) and idx["tfs"]["5"]["listed"] == 1
        assert [len(lines[s][1]) for s in ("AAA", "Y")] == [78 * sessions] * 2


# ---- K: the kept candles ---------------------------------------------------------------------------------

def _by_1(mine, theirs, stay=()):
    """(a pack with the copy X, that pack after a build with `1`): what the build changed is kept."""
    data, new, run = _one(mine, theirs, stay)
    assert run.report[KEY]["result"] == "changed" and os.path.exists(cd.kept_path("5"))
    return data, new, run


def _by_keep(data, stats=None, **kw):
    """The next build, with `keep`, from the pack `data`: (its pack, its stats, what its report says)."""
    door = Server()
    run = _run(door, "keep", **kw)
    new, st, _names = run.fill(KEY, data, stats or {})
    assert door.calls == [] and run.reads_s == 0, "it asks nobody"
    return new, st, run.report[KEY]


def test_K1_the_builds_after_it_hold_the_same_records_without_a_read(caplog):
    good = _rows(_days(5))
    data, new, run = _by_1(_off(good, {0, 200, 233}), good)
    kept = run.report[KEY]["keeps"]
    assert kept == {"copies": 1, "candles": 3, "bytes": os.path.getsize(cd.kept_path("5"))}
    assert os.listdir(os.path.dirname(cd.kept_path("5"))) == ["5.npz"], "nothing half written stays behind"
    for _night in range(2):
        again, st, rep = _by_keep(data, {"left_out": {"taken": 1, "whole": 1, "lake": 0, "names": ["ZZZ"]}})
        assert again == new
        assert st["left_out"] == {"taken": 1, "whole": 1, "lake": 0, "names": ["ZZZ"],
                                  "server_candles": {"list": "2026-11-19", "copies": 1, "candles": 3}}
        assert {k: rep[k] for k in ("listed", "asked", "kept", "taken", "candles", "moved", "from", "refused", "result")} == {
            "listed": 1, "asked": 0, "kept": 1, "taken": 1, "candles": 3, "moved": 0, "from": "B", "refused": {}, "result": "changed"}
    with caplog.at_level(logging.WARNING):
        run = _run(Server(), "keep")
        run.fill(KEY, data, {})
        run.close()
    last = json.loads(caplog.messages[-1].split(" done: ")[1])["packs"][KEY]
    assert last == {"listed": 1, "kept": 1, "taken": 1, "candles": 3, "moved": 0, "refused": {}, "result": "changed"}


def _spoiled(how):
    """The kept file of 5m as `how` says; it was a good one."""
    path = cd.kept_path("5")
    if how == "none":
        return os.remove(path)
    if how in ("cut short", "no file of this kind"):
        with open(path, "rb") as f:
            data = f.read()
        with open(path, "wb") as f:
            f.write(data[:len(data) // 2] if how == "cut short" else b"{}")
        return None
    with np.load(path) as z:
        parts = {k: z[k] for k in z.files}
    head = json.loads(bytes(parts["head"]).decode("ascii"))
    if how == "another version":
        head["v"] = 2
    elif how == "another timeframe":
        head["tf"] = "15"
    elif how == "a ticker too many":
        head["names"].append("Y")
    elif how == "rows without a ticker":
        parts["at"][-1] -= 1
    elif how == "a price that is no number":
        parts["new"][0, 1] = np.nan
    elif how == "a time less":
        parts["t"] = parts["t"][:-1]
        parts["at"][-1] -= 1
    parts["head"] = np.frombuffer(json.dumps(head).encode("ascii"), np.uint8)
    with open(path, "wb") as f:
        np.savez_compressed(f, **parts)


@pytest.mark.parametrize("how", ["none", "cut short", "no file of this kind", "another version", "another timeframe",
                                 "a ticker too many", "rows without a ticker", "a price that is no number", "a time less"])
def test_K2_no_file_or_one_that_is_not_what_it_says_puts_nothing_in_and_the_line_says_why(how, caplog):
    good = _rows(_days(5))
    data, _new, _run1 = _by_1(_off(good, {0, 200, 233}), good)
    _spoiled(how)
    stats = {"symbols": 2}
    with caplog.at_level(logging.WARNING):
        again, st, rep = _by_keep(data, stats)
    assert again is data and st is stats and rep["taken"] == 0
    says = "nothing is kept yet: no build with 1 has changed this pack" if how == "none" else (
        "nothing is put in, the kept file was not used (")
    assert rep["result"].startswith(says) and any(says in m for m in caplog.messages)


@pytest.mark.parametrize("since, laid, moved", [("a split", (), 3), ("one candle made again", (0, 233), 1),
                                                ("other volumes", (0, 200, 233), 0), ("right by now, but for the volume", (0, 200, 233), 0)])
def test_K3_only_a_candle_that_still_has_the_prices_it_had(since, laid, moved):
    good = _rows(_days(5))
    mine = _off(good, {0, 200, 233})
    data, new, _run1 = _by_1(mine, good)
    if since == "a split":                                              # (the day base mended, or a split: another scale)
        now = [dict(b, **{k: round(b[k] / 4, 4) for k in "ohlc"}, v=b["v"] * 4) for b in mine]
    elif since == "one candle made again":
        now = [dict(b, h=round(b["h"] + 0.01, 4)) if i == 200 else b for i, b in enumerate(mine)]
    elif since == "other volumes":
        now = [dict(b, v=b["v"] + 7) if i in (0, 200, 233) else b for i, b in enumerate(mine)]
    else:
        now = _off(good, {0, 200, 233}, by=1)
    data, _stats = _pack({"X": now, "FULL": _five()})
    again, _st, rep = _by_keep(data)
    assert rep["moved"] == moved and rep["candles"] == len(laid)
    assert fmt.read_served(again, "X") == [good[i] if i in laid else b for i, b in enumerate(now)]
    assert (again is data) == (not laid) and _same_record(again, data, "FULL")


@pytest.mark.parametrize("change, laid", [("not named", ()), ("a time stays", (0, 233)), ("an earlier last day", (0,))])
def test_K4_the_list_as_it_is_now_is_the_rule(change, laid):
    good = _rows(_days(5))
    mine = _off(good, {0, 200, 233})
    data, _new, _run1 = _by_1(mine, good)
    _put({"5": {"Y": ()} if change == "not named" else {"X": (good[200]["t"],) if change == "a time stays" else ()}},
         DAYS[-4] if change == "an earlier last day" else ASOF)
    again, _st, _rep = _by_keep(data)
    assert fmt.read_served(again, "X") == [good[i] if i in laid else b for i, b in enumerate(mine)]


def test_K5_what_the_next_build_with_1_does_to_the_file():
    good = _rows(_days(5))
    names = ("AGAIN", "GONE", "RIGHT", "UNREAD")
    _put({"5": {s: () for s in names}})
    data, stats = _pack({s: _off(good, {5, 6}) for s in names})
    door = Server()
    door.rows = {(s, "5"): good for s in names}
    assert _run(door).fill(KEY, data, stats)[2] == set(names)
    other = _off(good, {5}, by=1.02)                                    # (the server's own candle was mended meanwhile)
    door.rows = {("AGAIN", "5"): other, ("RIGHT", "5"): _off(good, {5, 6}), ("GONE", "5"): good}
    _put({"5": {s: () for s in names if s != "GONE"}})
    run = _run(door)
    assert run.fill(KEY, data, stats)[2] == {"AGAIN"} and run.report[KEY]["keeps"]["copies"] == 2
    kept, _build = cd.read_kept("5")
    assert sorted(kept) == ["AGAIN", "UNREAD"], "the word on RIGHT is that the two are the same; GONE is not listed"
    again, _st, _rep = _by_keep(data)
    assert fmt.read_served(again, "AGAIN") == other and fmt.read_served(again, "UNREAD") == good
    assert _same_record(again, data, "GONE") and _same_record(again, data, "RIGHT")


def test_K6_it_needs_no_second_and_takes_none_from_the_other_steps(monkeypatch):
    good = _rows(_days(5))
    data, new, _run1 = _by_1(_off(good, {0, 200}), good)
    monkeypatch.setenv("FFSEED_LEFT_OUT", "dry")
    room = {}
    for how in ("0", "keep"):
        monkeypatch.setenv("FFSEED_SERVER_CANDLES", how)
        got = lo.begin(ASOF, "B2", {KEY: []}, room_s=1000)
        room[how] = (got.runs[0] if how == "keep" else got).budget, lo.armed_s()
    assert room["keep"] == room["0"] and got.runs[1].budget == 0
    monkeypatch.setenv("FFSEED_LEFT_OUT", "0")
    assert lo.armed_s() == 0
    run = lo.begin(ASOF, "B2", {KEY: []}, room_s=0.0)                   # (the pre-open pass with nothing left)
    assert run.fill(KEY, data, {})[0] == new


@pytest.mark.parametrize("what", ["the disk is full", "no memory", "dry", "a fault"])
def test_K7_the_file_is_written_whole_or_not_at_all_and_never_costs_the_pack(monkeypatch, what):
    good = _rows(_days(5))
    data, _new, _run1 = _by_1(_off(good, {0, 200}), good)
    with open(cd.kept_path("5"), "rb") as f:
        was = f.read()

    failed = {"the disk is full": "OSError", "no memory": "MemoryError"}.get(what)

    def full(*_a, **_kw):
        raise MemoryError if what == "no memory" else OSError("no space")
    if what == "the disk is full":
        monkeypatch.setattr(os, "replace", full)
    elif what == "no memory":
        monkeypatch.setattr(np, "savez_compressed", full)
    elif what == "a fault":
        monkeypatch.setattr(lo, "added_fault", lambda *a: "X: a record the pack held changed")
    other = _off(good, {7}, by=1.02)
    _data, new, run = _one(_off(good, {0, 200}), other, how="dry" if what == "dry" else "on")
    assert (fmt.read_served(new, "X") == other) == bool(failed)
    assert run.report[KEY].get("keeps") == ({"failed": failed} if failed else None)
    with open(cd.kept_path("5"), "rb") as f:
        assert f.read() == was


def test_K8_a_split_that_does_not_show_a_known_wrong_bar_and_a_copy_that_fails(monkeypatch):
    good = _rows(_days(5))
    names = ("BAD", "SPLIT", "WRONG", "X")
    _put({"5": {s: () for s in names}})
    data, stats = _pack({s: _off(good, {5}) for s in names})
    door = Server()
    door.rows = {(s, "5"): good for s in names}
    assert _run(door).fill(KEY, data, stats)[2] == set(names)
    monkeypatch.setattr(ffseed, "unapplied_splits", lambda sym, bars: [("2026-11-18", 2.0)] if sym == "SPLIT" else [])
    monkeypatch.setattr(sv, "known_wrong", lambda sym, tf, bars: (sym, tf, bars) == ("WRONG", "5", good))
    real = sv._record_rows
    monkeypatch.setattr(sv, "_record_rows", lambda d, tr, sym: 1 / 0 if sym == "BAD" and d is data else real(d, tr, sym))
    again, _st, rep = _by_keep(data)
    assert rep["refused"] == {"basis": 1, "error": 1, "known_wrong": 1} and rep["taken"] == 1
    assert fmt.read_served(again, "X") == good and all(_same_record(again, data, s) for s in names[:3])


def test_K9_a_copy_a_step_before_took_is_not_touched():
    good = _rows(_days(5))
    data, _new, _run1 = _by_1(_off(good, {0, 200}), good)
    again, _st, rep = _by_keep(data, {"left_out": {"taken": 1, "whole": 1, "lake": 0, "names": ["X"]}})
    assert again is data and rep["listed"] == 0


def test_K10_in_the_build_and_the_one_writer_keeps_off_the_listed_copies(monkeypatch):
    from api.services import one_writer
    good = _rows(_days(9))
    table = {(s, "5"): _off(good, {50}) for s in ("AAA", "X", "Y", "Z")}
    door = Server()
    door.rows = {(s, "5"): good for s in ("AAA", "X", "Y", "Z")}
    _put({"5": {"AAA": (), "X": (), "Z": ()}})
    real = lo.Reads
    monkeypatch.setattr(lo, "Reads", lambda **kw: real(fetch=door.fetch, now=door.now, mono=door.mono, sleep=door.sleep, **kw))
    monkeypatch.setattr(lo, "LakeIndex", lambda: LakeIndex(lambda: Tree({})))
    kw = dict(syms=("AAA",), ext_symbols=["X", "Y", "Z"], complete=lambda s, tf: True)
    monkeypatch.setenv("FFSEED_SERVER_CANDLES", "1")
    first = _build(table, lo.begin, **kw)
    asked = len(door.calls)
    monkeypatch.setenv("FFSEED_SERVER_CANDLES", "keep")
    second = _build(table, lo.begin, **kw)
    assert len(door.calls) == asked == 2 and second["packs"] == first["packs"]
    m = second["manifest"]
    assert m["ext"]["5"]["left_out"]["server_candles"] == {"list": "2026-11-19", "copies": 2, "candles": 2}
    stood = set()
    assert one_writer.packed_symbols(m, "5", _pack_bytes(second), stood) == ["AAA", "Y"] and stood == {"X", "Z"}


def test_K11_a_candle_in_which_only_the_volume_was_another_is_kept_too():
    good = _rows(_days(5))
    data, new, run = _by_1(_off(good, {0, 200}, by=1), good)
    assert run.report[KEY]["keeps"]["candles"] == 2
    again, _st, rep = _by_keep(data)
    assert again == new and fmt.read_served(again, "X") == good and (rep["taken"], rep["candles"]) == (1, 2)


def test_K12_a_copy_the_next_build_with_1_does_not_reach_keeps_what_it_had(monkeypatch):
    good = _rows(_days(5))
    names = [f"N{i}" for i in range(4)]
    _put({"5": {s: () for s in names}})
    data, stats = _pack({s: _off(good, {5}) for s in names})
    door = Server(latency=1.0)
    door.rows = {(s, "5"): good for s in names}
    assert _run(door).fill(KEY, data, stats)[2] == set(names)
    other = _off(good, {5}, by=1.02)                                    # (the server's own candle was mended meanwhile)
    door.rows = {(s, "5"): other for s in names}
    monkeypatch.setenv("FFSEED_SERVER_CANDLES_BUDGET_S", "2.5")
    run = _run(door)
    assert run.fill(KEY, data, stats)[2] == {"N0", "N1", "N2"}
    assert run.report[KEY]["refused"] == {"not_reached": 1} and run.report[KEY]["keeps"]["copies"] == 4
    again, _st, _rep = _by_keep(data)
    assert [fmt.read_served(again, s) for s in names] == [other, other, other, good]
