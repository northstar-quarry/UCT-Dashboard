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
  O  in the build: the wider list's packs alone; the one writer keeps off the listed copies
"""
import json
import logging
import os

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
                                         ("lake", "off"), ("DRY", "dry"), (" dry ", "dry"), ("1", "on")])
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
