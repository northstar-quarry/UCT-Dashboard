"""A short copy nobody calls whole is made from the server's own answer (api/services/ffseed_short_copies.py,
FFSEED_SHORT_COPIES).

What is pinned here (each proven able to fail):
  S  the switch: only the exact values arm it, by itself or behind the left-out names; dry adds nothing and says what
     `lake` would do
  N  which copies are asked: fewer than 600 rows and not named whole, never one only the worker's store knows; the most
     traded first; a cap of its own for every pack, one budget for all of them
  J  what is taken: what the page paints at once, by the left-out names' own rule; never where the pack's copy starts
     earlier, ends later or has one candle more in between, in the answer or in the lake's rows below it
  M  the mark lives one build: nothing is written down, the next build asks again and its answer alone counts
  C  every other record stays byte for byte; the counts are those of the pack that comes out; a fault changes nothing
  R  the seconds: the left-out names' budget first, both steps' reads are over inside the pre-open pass's room
  O  behind the left-out names in one build, main and wider list; the one writer keeps off these names too
"""
import json
import logging
import os
import threading

from types import SimpleNamespace
import pytest

from api.services import ffseed, ffseed_format as fmt, ffseed_left_out as lo, ffseed_served as sv, ffseed_short_copies as sc
from api.services.ffseed_lake_rows import LakeIndex
from tests.test_ffseed_lake_rows import Tree
from tests.test_ffseed_left_out import REPO, Server, _build, _days, _index, _offline, _pack_bytes, _rows  # noqa: F401
from tests.test_ffseed_served import ASOF, DAYS, NIGHT, _five, _ok, _same_record

ASOF_YMD = int(ASOF.strftime("%Y%m%d"))
KNOBS = ("FFSEED_SHORT_COPIES", "FFSEED_SHORT_COPIES_BUDGET_S", "FFSEED_SHORT_COPIES_MAX")
THREADS = sc.Run.THREADS                                         # (as the module has it; `_own_knobs` makes it 1)


@pytest.fixture(autouse=True)
def _own_knobs(monkeypatch):
    """(beside `_offline`) the switch and its knobs start unset, and one read is in flight: the tests' clock is one thread's."""
    for k in KNOBS:
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setattr(sc.Run, "THREADS", 1)


#: short and unnamed in the pack of these tests, three sessions each (234 regular rows)
SHORT = ("WHOL", "MANY", "CUTS", "OLDL", "NOLK", "MUTE", "BHND")


def _world():
    """(the worker's copies, the door, the lake). FULL has 13 sessions, NAMD three and its pack calls it whole, PACK four;
    the SHORT ones three. The server answers WHOL with the same three and nothing older exists; MANY with nine; CUTS with
    three, and holds older ones; OLDL with three, and the lake holds all 13; NOLK with three, the lake does not know it;
    MUTE with nothing; BHND without the last session; PACK with three of its four days."""
    mine = {**{s: _days(3) for s in SHORT}, "FULL": _five(), "NAMD": _days(3), "PACK": _days(4)}
    door = Server()
    door.rows = {(s, "5"): _days(3) for s in ("WHOL", "CUTS", "OLDL", "NOLK", "PACK", "NAMD")}
    door.rows.update({("MANY", "5"): _days(9), ("BHND", "5"): _days(3, end=DAYS[-2]), ("FULL", "5"): _five()})
    first = _days(3)[0]["t"]
    door.say = {("CUTS", "5"): {"held_from": first - 86400}}
    lake = Tree({"WHOL": _index(first=first), "CUTS": _index(first=first), "PACK": _index(first=first),
                 "BHND": _index(first=door.rows[("BHND", "5")][0]["t"]), "MANY": _index(first=0)})
    return mine, door, lake.put("OLDL", "5", _five())


def _counts(data, tf="5", depth=1000):
    """What `build_tf` counts of a pack, counted from its bytes."""
    tr = fmt.read_trailer(data)
    rows, last = [fmt.read_served(data, s) for s in tr["symbols"]], ffseed.last_rth_bucket_ts(tf, ASOF)
    return {"symbols": len(rows), "bars": sum(map(len, rows)), "short": sum(len(r) < depth for r in rows),
            "quiet": sum(ffseed.session_ymd_of(r[-1], tf) < ASOF_YMD for r in rows),
            "reach_last": sum(r[-1]["t"] == last for r in rows), "rth_whole": len(tr.get("rth_whole") or ())}


def _pack(mine, named=("NAMD",), tf="5", depth=1000):
    """The worker's own pack of `mine`, and the stats `build_tf` gives with it."""
    pb = fmt.PackBuilder(tf, asof=ASOF.isoformat(), build="B", depth=depth)
    for s, rows in mine.items():
        pb.add_served(s, ffseed.select_window([b for b in rows if b["t"] % (60 * int(tf)) == 0], tf, depth, ASOF_YMD))
    for s in named:
        if s in mine:
            pb.mark_rth_whole(s)
    data = pb.finish()
    stats = {**_counts(data, tf, depth), "depth": depth, "partial": 0, "last_bucket": ffseed.last_rth_bucket_ts(tf, ASOF)}
    ffseed.set_totals(stats, len(mine))
    return data, stats


def _run(door, lake=None, how="on", keys=("5",), store_only=(), **kw):
    tree = lake if isinstance(lake, Tree) else Tree(lake)
    kw.setdefault("order", lambda a, syms: list(syms))
    return sc.Run(ASOF, "B", keys, store_only, how=how, lake=LakeIndex(lambda: tree),
                  reads=lo.Reads(fetch=door.fetch, now=door.now, mono=door.mono, sleep=door.sleep), **kw)


def _marked(data):
    return sorted(fmt.read_trailer(data).get("rth_whole") or ())


# ---- S: the switch ---------------------------------------------------------------------------------------

@pytest.mark.parametrize("value, want", [(None, "off"), ("", "off"), ("0", "off"), ("true", "off"), ("on", "off"),
                                         ("2", "off"), ("DRY", "dry"), (" dry ", "dry"), ("1", "on"), ("lake", "lake")])
def test_S1_only_the_exact_values_arm_the_switch(monkeypatch, value, want):
    if value is not None:
        monkeypatch.setenv("FFSEED_SHORT_COPIES", value)
    assert sc.mode() == want


def test_S2_it_works_by_itself_and_behind_the_left_out_names(monkeypatch, caplog):
    keys = {"5": ["AAA"], "ext/60": [], "D": ["AAA"]}

    def begun(left_out, short):
        monkeypatch.setenv("FFSEED_LEFT_OUT", left_out)
        monkeypatch.setenv("FFSEED_SHORT_COPIES", short)
        return lo.begin(ASOF, "B", keys)
    assert begun("0", "0") is None
    assert type(begun("dry", "0")) is lo.Run
    alone = begun("0", "lake")
    assert type(alone) is sc.Run and (alone.how, alone.dry, alone.lake_rows) == ("lake", False, True)
    with caplog.at_level(logging.WARNING):
        both = begun("dry", "1")
    assert [(type(r), r.how, r.dry, r.lake_rows) for r in both.runs] == [(lo.Run, "dry", True, True), (sc.Run, "on", False, False)]
    assert both.runs[0]._reads is both.runs[1]._reads and both.runs[0]._lake is both.runs[1]._lake, "one door, one lake"
    lines = [r.getMessage() for r in caplog.records]
    assert lines[-2].startswith("[ffseed-left-out] dry build=B") and lines[-2].endswith("1500 names and 1500 s, packs 5,ext/60,D")
    assert lines[-1].startswith("[ffseed-short-copies] on build=B") and lines[-1].endswith("500 names and 1200 s, packs 5,ext/60")


def test_S3_dry_gives_back_the_pack_it_was_given_and_says_what_lake_would_do(caplog):
    mine, door, lake = _world()
    data, stats = _pack(mine)
    before = dict(stats)
    dry = _run(door, lake, "dry")
    with caplog.at_level(logging.WARNING):
        got = dry.fill("5", data, stats)
        dry.close()
    assert got[0] is data and got[1] is stats and got[2] == frozenset() and stats == before
    rep = dry.report["5"]
    assert rep["result"] == "dry: nothing is added"
    assert (rep["short"], rep["asked"], rep["taken"], rep["covers"], rep["whole"], rep["lake"]) == (8, 8, 3, 2, 1, 1)
    assert rep["refused"] == {"behind": 1, "cut": 1, "no_rows": 1, "not_in_lake": 1, "pack_older": 1}
    real = _run(_world()[1], lake, "lake")
    real.fill("5", data, stats)
    assert {k: v for k, v in real.report["5"].items() if k not in ("result", "secs")} == {
        k: v for k, v in rep.items() if k not in ("result", "secs")}, "dry says what `lake` does"
    lines = [r.getMessage() for r in caplog.records if r.getMessage().startswith("[ffseed-short-copies] dry build=B")]
    assert " pack=5: " in lines[0] and '"pack_older": ["PACK"]' in lines[0]
    last = json.loads(lines[-1].split(" done: ")[1])["packs"]["5"]
    assert last == {k: rep[k] for k in ("short", "asked", "taken", "covers", "whole", "lake", "refused", "result")}


def test_S4_the_flag_ledger_names_the_switch_with_its_values():
    row = json.loads((REPO / "docs/feature_flags.json").read_text(encoding="utf-8"))["knobs"]["FFSEED_SHORT_COPIES"]
    default, values = sc.SHORT_COPIES_MODE_FLAGS["FFSEED_SHORT_COPIES"]
    assert row["values"] == list(values) and default == "0" and row["status"] == "dark" and row["kind"] == "mode"


# ---- N: which copies ---------------------------------------------------------------------------------------

def test_N1_the_short_copies_nobody_calls_whole_and_no_other():
    mine, door, lake = _world()
    run = _run(door, lake, order=lambda asof, syms: sorted(syms, reverse=True), store_only=("NOLK",))
    run.fill("5", *_pack(mine))
    asked = list(dict.fromkeys(c[1] for c in door.calls))
    assert asked == sorted({*SHORT, "PACK"} - {"NOLK"}, reverse=True), "not FULL, not NAMD, not one no listing has"
    assert run.report["5"]["short"] == 7
    assert sc.Run(ASOF, "B", ["5"], how="on", reads=SimpleNamespace(), lake=object())._order is sv._popular   # the most traded first


def test_N2_the_line_is_600_rows():
    whole = _rows(_days(9))                                      # 702 of them
    door = Server()
    run = _run(door)
    run.fill("5", *_pack({"SIX": whole[-600:], "FIVE": whole[-599:]}))
    assert {c[1] for c in door.calls} == {"FIVE"} and lo.COVER_ROWS == 600


def test_N3_every_pack_has_its_own_cap_and_all_of_them_one_budget(monkeypatch):
    mine = {f"N{i}": _days(3) for i in range(4)}

    def calls(**env):
        for k in KNOBS:
            monkeypatch.delenv(k, raising=False)
        for k, v in env.items():
            monkeypatch.setenv(k, v)
        door = Server(latency=1.0)
        run = _run(door, keys=("1", "5", "ext/5", "15"))
        for key in ("5", "ext/5", "15"):
            run.fill(key, *_pack(mine, tf=lo.served.tf_of(key)))
        return [run.report[k]["asked"] for k in ("5", "ext/5", "15")], len(door.calls)
    assert calls() == ([4, 4, 4], 12)
    assert calls(FFSEED_SHORT_COPIES_MAX="3") == ([3, 3, 3], 9), "the first pack takes nothing from the next"
    assert calls(FFSEED_SHORT_COPIES_BUDGET_S="5.5")[0] == [4, 2, 0], "a second a read here"


def test_N4_no_daily_pack_and_none_the_left_out_knob_leaves_out(monkeypatch):
    run = _run(Server(), keys=("D", "5", "ext/5"))
    assert [k for k in ("D", "W", "1", "5", "15", "30", "60", "ext/5") if run.rule(k)] == ["1", "5", "15", "30", "60", "ext/5"]
    monkeypatch.setenv("FFSEED_LEFT_OUT_PACKS", "ext")
    run = _run(Server(), keys=("5", "ext/5"))
    data, stats = _pack({"WHOL": _days(3)})
    assert run.rule("5") is None and run.fill("5", data, stats) == (data, stats, frozenset()) and "5" not in run.report


# ---- J: what is taken --------------------------------------------------------------------------------------

def test_J1_what_the_page_would_paint_at_once_and_nothing_else():
    mine, door, lake = _world()
    data, stats = _pack(mine)
    run = _run(door, lake)
    new, _st, names = run.fill("5", data, stats)
    assert names == {"WHOL", "MANY"} and _marked(new) == ["NAMD", "WHOL"]        # MANY paints by its rows: older ones exist
    assert fmt.read_served(new, "MANY") == _rows(_days(9)) and fmt.read_served(new, "WHOL") == _rows(_days(3))
    assert run.report["5"]["refused"] == {"behind": 1, "cut": 1, "lake_older": 1, "no_rows": 1, "not_in_lake": 1, "pack_older": 1}
    assert lake.pieces() == []                                   # `1`: the server's rows alone


def test_J2_lake_puts_the_older_rows_below_and_a_copy_that_then_starts_early_enough_is_taken():
    mine, door, lake = _world()
    lake.put("PACK", "5", _five())
    run = _run(door, lake, "lake")
    new, _st, names = run.fill("5", *_pack(mine))
    assert names == {"WHOL", "MANY", "OLDL", "PACK"} and run.report["5"]["lake"] == 2
    for s in ("OLDL", "PACK"):
        assert fmt.read_served(new, s) == _rows(_five())
    assert _marked(new) == ["NAMD", "WHOL"]


@pytest.mark.parametrize("cut_first, cut_last, hole, want", [
    (0, 0, None, "taken"), (1, 0, None, "pack_older"), (0, 1, None, "behind"), (-78, 0, None, "taken"),
    (0, 0, 100, "lacks_bar"), (0, 0, 1, "lacks_bar"), (0, 0, 232, "lacks_bar"), (1, 0, 100, "pack_older"),
    (-78, 0, 77, "taken"), (-78, 0, 100, "lacks_bar")])           # (a candle the copy never had, and one it has)
def test_J3_never_a_record_that_lacks_a_single_bar_of_the_packs_at_the_start_the_end_or_in_between(cut_first, cut_last, hole, want):
    rows = _rows(_days(3))
    mine = rows if cut_first >= 0 else rows[-cut_first:]
    said = [b for i, b in enumerate(rows) if max(0, cut_first) <= i < len(rows) - cut_last and i != hole]
    door = Server()
    door.rows = {("X", "5"): said}
    run = _run(door, {"X": _index(first=said[0]["t"])})
    data, stats = _pack({"X": mine, "FULL": _five()})
    new, _st, names = run.fill("5", data, stats)
    if want == "taken":
        assert names == {"X"} and _marked(new) == ["X"] and fmt.read_served(new, "X") == said
    else:
        assert run.report["5"]["refused"] == {want: 1} and new is data


@pytest.mark.parametrize("hole, want", [(None, "taken"), (-1, "taken"), (0, "lacks_bar"), (1, "lacks_bar"), (155, "lacks_bar")])
def test_J4_nor_one_the_lake_lacks_below_a_cut_answer(hole, want):
    """The answer is cut to its last three sessions and the lake has the older ones; the copy holds five. `hole`: the one of
    the copy's 156 candles below the answer that the lake does not have (-1: the last one before the copy begins;
    0: its first one, a hole too, because the lake goes further back)."""
    copy, five = _rows(_days(5)), _rows(_five())
    gone = None if hole is None else copy[hole]["t"] if hole >= 0 else five[len(five) - len(copy) - 1]["t"]
    door = Server()
    door.rows = {("X", "5"): _days(3)}
    door.say = {("X", "5"): {"held_from": five[0]["t"]}}
    lake = Tree({}).put("X", "5", [b for b in _five() if b["t"] != gone])
    run = _run(door, lake, "lake")
    data, stats = _pack({"X": copy, "FULL": _five()})
    new, _st, names = run.fill("5", data, stats)
    if want == "taken":
        assert names == {"X"} and fmt.read_served(new, "X") == _rows([b for b in _five() if b["t"] != gone])
    else:
        assert run.report["5"]["refused"] == {want: 1} and new is data


# ---- M: the mark lives one build ---------------------------------------------------------------------------

def test_M1_the_next_build_asks_again_and_its_answer_alone_counts(tmp_path):
    mine, door, lake = _world()
    data, stats = _pack(mine)
    side = str(tmp_path / "side")
    assert "WHOL" in _marked(_run(door, lake, side=side).fill("5", data, stats)[0])
    assert not os.path.exists(side), "nothing is written down that a later build could take over"
    # the same session an hour later: a gap was filled on the server, it holds older rows now and says so
    door.sleep(3600)
    door.say[("WHOL", "5")] = {"held_from": _days(3)[0]["t"] - 86400}
    n = len(door.calls)
    again = _run(door, lake, side=side)
    new = again.fill("5", data, stats)[0]
    assert "WHOL" in {c[1] for c in door.calls[n:]} and "WHOL" not in _marked(new) and _same_record(new, data, "WHOL")
    # ...and with the older rows in its answer the copy has them
    door.rows[("WHOL", "5")], door.say[("WHOL", "5")] = _days(5), {}
    lake.indexes["WHOL"] = _index(first=_days(5)[0]["t"])
    new = _run(door, lake, side=side).fill("5", data, stats)[0]
    assert fmt.read_served(new, "WHOL") == _rows(_days(5)) and "WHOL" in _marked(new)


@pytest.mark.parametrize("trouble", ["the door fails", "no time"])
def test_M2_a_copy_that_cannot_be_asked_is_the_workers_without_the_mark(tmp_path, monkeypatch, trouble):
    mine, door, lake = _world()
    data, stats = _pack(mine)
    side = str(tmp_path / "side")
    _run(door, lake, side=side).fill("5", data, stats)
    if trouble == "no time":
        monkeypatch.setenv("FFSEED_SHORT_COPIES_BUDGET_S", "0")
    else:
        door.fetch = lambda path: (503, {"x-bars-edge": "tier"}, b"{}")
    run = _run(door, lake, side=side)
    assert run.fill("5", data, stats) == (data, stats, frozenset()) and run.report["5"]["taken"] == 0


# ---- C: the bytes and the counts ---------------------------------------------------------------------------

@pytest.mark.parametrize("how", ["on", "lake"])
def test_C1_every_other_record_stays_and_the_counts_are_the_packs_own(how):
    mine, door, lake = _world()
    mine["GAPS"] = _days(3, end=DAYS[-3])                        # silent for two sessions; the server has the last one
    door.rows[("GAPS", "5")] = _days(5)
    lake.indexes["GAPS"] = _index(first=_days(5)[0]["t"])
    door.rows[("LATE", "5")] = mine["LATE"] = _days(3, end=DAYS[-2])      # silent in the last session, on the server too
    lake.indexes["LATE"] = _index(first=_days(3, end=DAYS[-2])[0]["t"])
    data, stats = _pack(mine)
    was = dict(stats, left_out={"taken": 1, "whole": 1, "lake": 0, "names": ["ZZZ"]})      # what the step before it left
    new, st, names = _run(door, lake, how).fill("5", data, was)
    want = {"WHOL", "MANY", "GAPS", "LATE"} | ({"OLDL"} if how == "lake" else set())
    assert names == want and set(fmt.read_trailer(new)["symbols"]) == set(mine)
    for s in set(mine) - want:
        assert _same_record(new, data, s)
    assert {k: st[k] for k in _counts(new)} == _counts(new)
    assert st["left_out"] == {"taken": 1 + len(want), "whole": 4, "lake": int(how == "lake"), "names": sorted(want | {"ZZZ"})}
    assert was["left_out"]["taken"] == 1 and {k: was[k] for k in stats} == stats, "the stats it was given are not touched"


def test_C2_a_fault_or_an_exception_publishes_the_pack_it_was_given(monkeypatch, caplog):
    mine, door, lake = _world()
    data, stats = _pack(mine)
    monkeypatch.setattr(lo, "added_fault", lambda *a: "WHOL: a record the pack held changed")
    run = _run(door, lake)
    assert run.fill("5", data, stats) == (data, stats, frozenset()) and run.report["5"]["result"].startswith("NOT added: WHOL")
    run = _run(door, lake, rule_of={"5": lo.Rule(lo._first_read, sc.judge, lambda *a: 1 / 0)})
    with caplog.at_level(logging.ERROR):
        assert run.fill("5", data, stats) == (data, stats, frozenset())
    assert any(r.getMessage().startswith("[ffseed-short-copies] pack=5: the step FAILED") for r in caplog.records)


# ---- R: the seconds ----------------------------------------------------------------------------------------

@pytest.mark.parametrize("room, both, alone", [(None, (1500, 1200), 1200), (5000, (1500, 1200), 1200), (2000, (1500, 460), 1200),
                                               (1000, (960, 0), 980), (20, (0, 0), 0), (-5, (0, 0), 0)])
def test_R1_the_left_out_names_come_first_and_both_end_inside_the_room(monkeypatch, room, both, alone):
    kw = {} if room is None else {"room_s": room}
    monkeypatch.setenv("FFSEED_SHORT_COPIES", "lake")
    run = lo.begin(ASOF, "B", {"5": []}, **kw)
    assert (run.budget, run._secs) == (alone, alone) and lo.armed_s() == 1200
    monkeypatch.setenv("FFSEED_LEFT_OUT", "lake")
    runs = lo.begin(ASOF, "B", {"5": []}, **kw).runs
    assert tuple(r.budget for r in runs) == tuple(r._secs for r in runs) == both and lo.armed_s() == 2700
    monkeypatch.setenv("FFSEED_SHORT_COPIES", "0")
    assert lo.armed_s() == 1500
    monkeypatch.setenv("FFSEED_LEFT_OUT", "0")
    assert lo.armed_s() is None


@pytest.mark.parametrize("room", [0, 20, 45, 95, 115, 400])
@pytest.mark.parametrize("door", [dict(secs=20.0), dict(secs=7.0), dict(status=503), dict(secs=1.0, status=429, retry=120)],
                         ids=["slow", "slower", "refuses", "asks for two minutes"])
def test_R2_the_reads_of_both_steps_end_inside_the_room_whatever_the_door_does(monkeypatch, door, room):
    from tests.test_ffseed_preopen_rooms import Wedged
    mine, good, lake = _world()
    d = Wedged(**door)
    d.rows, d.say = good.rows, good.say
    real = lo.Reads
    monkeypatch.setattr(lo, "Reads", lambda **kw: real(fetch=d.fetch, now=d.now, mono=d.mono, sleep=d.sleep, **kw))
    monkeypatch.setattr(lo, "LakeIndex", lambda: LakeIndex(lambda: lake))
    monkeypatch.setenv("FFSEED_LEFT_OUT", "lake")
    monkeypatch.setenv("FFSEED_LEFT_OUT_BUDGET_S", "50")         # (no whole number of these reads: each step has its last one)
    monkeypatch.setenv("FFSEED_SHORT_COPIES", "lake")
    steps = lo.begin(ASOF, "B", {"5": [*mine, "AWAY", "GONE", "NONE"]}, room_s=room)
    t0 = d.mono()
    steps.fill("5", *_pack(mine))
    assert d.mono() - t0 <= room, [r.report for r in steps.runs]
    assert steps.reads_s == pytest.approx(d.mono() - t0, abs=0.2) and bool(d.calls) == (room > 2 * lo.LAST_READ_S)
    if room == 400 and not door.get("status"):
        read = {c[1] for c in d.calls}                          # (a slow door is asked ever more rarely: not every name)
        assert read & {"AWAY", "GONE", "NONE"} and read & {*SHORT, "PACK"}, "both steps had their turn"


def test_R3_four_reads_are_in_flight_and_each_answer_goes_to_its_own_copy(monkeypatch):
    monkeypatch.setattr(sc.Run, "THREADS", THREADS)
    gate, met, alone = threading.Barrier(4), [], []

    def fetch(path):
        n = int(path.split("/N")[1].split("?")[0])
        try:
            gate.wait(timeout=10)                                # four at once
        except threading.BrokenBarrierError:
            alone.append(n)
        met.append(n)
        rows = _days(3)
        status, headers, body = _ok(rows)
        return status, headers, json.dumps({**json.loads(body), "held_from": rows[0]["t"] - n % 2, "tail_status": "verified"}).encode()
    reads = lo.Reads(fetch=fetch, now=NIGHT.timestamp, vendor_pace=1000)
    reads._reader.pace = lambda: 1000.0
    names = [f"N{i}" for i in range(8)]
    lake = LakeIndex(lambda: Tree({s: _index(first=_days(3)[0]["t"]) for s in names}))
    run = sc.Run(ASOF, "B", ["5"], how="on", reads=reads, lake=lake, order=lambda a, s: list(s))
    new, _st, got = run.fill("5", *_pack({s: _days(3) for s in names}))
    assert THREADS == 4 and alone == [] and sorted(met) == list(range(8))
    assert got == {"N0", "N2", "N4", "N6"} and _marked(new) == sorted(got) and run.report["5"]["refused"] == {"cut": 4}


# ---- O: in the build ---------------------------------------------------------------------------------------

def _all_on(monkeypatch, door, lake):
    real = lo.Reads
    monkeypatch.setattr(lo, "Reads", lambda **kw: real(fetch=door.fetch, now=door.now, mono=door.mono, sleep=door.sleep, **kw))
    monkeypatch.setattr(lo, "LakeIndex", lambda: LakeIndex(lambda: lake))
    monkeypatch.setenv("FFSEED_LEFT_OUT", "1")
    monkeypatch.setenv("FFSEED_SHORT_COPIES", "1")


def test_O1_behind_the_left_out_names_in_one_build_main_and_wider_list(monkeypatch):
    from api.services import one_writer
    mine, door, lake = _world()
    door.rows[("AWAY", "5")] = _days(9)                          # (left out: this worker's rows of it are not complete)
    lake.indexes["AWAY"] = _index(first=0)
    table = {(s, "5"): rows for s, rows in mine.items()}
    kw = dict(syms=("FULL", "WHOL", "CUTS", "AWAY"), ext_symbols=["MANY", "PACK"], complete=lambda s, tf: s != "AWAY")
    plain = _build(table, **kw)
    monkeypatch.setenv("FFSEED_SHORT_COPIES", "0")
    assert _build(table, lo.begin, **kw)["packs"] == plain["packs"], "both off"
    _all_on(monkeypatch, door, lake)
    runs = []
    built = _build(table, lambda *a: runs.append(lo.begin(*a)) or runs[-1], **kw)
    main, ext = built["packs"]["5"], built["packs"]["ext/5"]
    assert [c[1] for c in door.calls] == ["AWAY", "CUTS", "WHOL", "MANY", "PACK"], "the left-out name first, pack by pack"
    assert _marked(main) == ["WHOL"] and _marked(ext) == [] and fmt.read_served(ext, "MANY") == _rows(_days(9))
    m = built["manifest"]
    assert m["tfs"]["5"]["left_out"] == {"taken": 2, "whole": 1, "lake": 0, "names": ["AWAY", "WHOL"]}
    assert m["ext"]["5"]["left_out"] == {"taken": 1, "whole": 0, "lake": 0, "names": ["MANY"]}
    assert (m["tfs"]["5"]["symbols"], m["ext"]["5"]["symbols"]) == (4, 2)
    stood = set()
    assert one_writer.packed_symbols(m, "5", _pack_bytes(built), stood) == ["CUTS", "FULL", "PACK"]
    assert stood == {"AWAY", "MANY", "WHOL"}
    for s, pack in (("FULL", "5"), ("CUTS", "5"), ("PACK", "ext/5")):
        assert _same_record(built["packs"][pack], plain["packs"][pack], s)


def test_O3_what_the_build_counts_as_packed_are_the_names_of_both_steps(monkeypatch):
    """(at a timeframe of the `absent` claim: a left-out name that was added must not be claimed absent)"""
    mine, door, lake = _world()
    door.rows[("AWAY", "5")] = _days(9)
    lake.indexes["AWAY"] = _index(first=0)
    _all_on(monkeypatch, door, lake)
    steps = lo.begin(ASOF, "B", {"5": [*mine, "AWAY"]})
    assert steps.fill("5", *_pack(mine))[2] == {"AWAY", "MANY", "WHOL"}


def test_O2_the_pre_open_rebuild_hands_both_steps_one_room(monkeypatch):
    import types
    from api.services import ffseed_intraday, ffseed_preopen as pre
    seen, end = [], 1_000_000.0
    monkeypatch.setattr(ffseed, "build_and_publish", lambda **kw: seen.append(kw) or {"build": "B", "tfs": {}})
    monkeypatch.setattr(ffseed, "note_refused", lambda *a, **k: None)
    monkeypatch.setattr(ffseed_intraday, "gap_end", lambda asof: end)
    monkeypatch.setenv("FFSEED_SERVED", "1")

    def room(left, left_out, short):
        monkeypatch.setenv("FFSEED_LEFT_OUT", left_out)
        monkeypatch.setenv("FFSEED_SHORT_COPIES", short)
        now = end - pre.OPEN_MARGIN_S - pre.publish_s("main") - pre.wm_s() - left
        monkeypatch.setattr(pre, "time", types.SimpleNamespace(time=lambda: now))
        pre._publish_main(ASOF, 0)
        return seen[-1].get("left_out_room_s"), seen[-1]["served_room_s"]
    held = pre.served_s()
    assert held > 0 and room(held + 5000, "0", "0") == (None, held + 5000)
    assert room(held + 5000, "0", "dry") == (1200, held + 3800)
    assert room(held + 5000, "lake", "lake") == (2700, held + 2300)
    assert room(held + 700, "lake", "lake") == (700, held)
    assert room(held - 100, "0", "lake") == (0, held - 100), "the served rows' own reserve is not touched"
