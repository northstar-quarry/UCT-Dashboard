"""A name the build leaves out is taken from the server's own answer (api/services/ffseed_left_out.py, FFSEED_LEFT_OUT).

What is pinned here (each proven able to fail):
  S  the switch: unset or 0 the build is the build as it was; dry changes no published byte and says what 1 would add;
     1 adds the names; only the nightly path passes it
  N  which names are asked: those the pack lacks, never one only the worker's store knows, never one the server called
     delisted; the most traded first; the cap and the budget
  J  what is taken: a record the page paints at once (600 regular rows, or whole by the page's own rule for "nothing
     older"), and nothing else: one reason each
  L  FFSEED_LEFT_OUT=lake: the history lake's older rows below a shorter answer, one series; never across a gap or
     another price scale, never read for `1` (how the lake's rows are drawn: tests/test_ffseed_lake_rows.py)
  K  a rebuild of the same session takes over what the build before settled, and nothing that could have changed since
  R  the reads: the page's own first read; an unsettled answer asked again; the vendor's pace; market hours; the stop;
     several reads in flight; a rule with several reads; a daily record must say whether it is partial
  C  the record is the answer: the second cut, the final bytes, every record the pack held unchanged
  O  the manifest names the names, the one writer never publishes the worker's own rows of them, `absent` never
     claims one
"""
import contextlib
import inspect
import itertools
import json
import logging
import os
import re
import threading
from datetime import date, datetime, timezone
from pathlib import Path
from types import SimpleNamespace

import pytest

from api.services import ffseed, ffseed_format as fmt, ffseed_lake_rows, ffseed_left_out as lo, ffseed_served as sv
from tests.test_ffseed import _fake_read
from tests.test_ffseed_lake_rows import Tree
from tests.test_ffseed_served import ASOF, DAYS, Door, NIGHT, _five, _ok, _same_record

REPO = Path(__file__).resolve().parents[1]
ASOF_YMD = int(ASOF.strftime("%Y%m%d"))


@pytest.fixture(autouse=True)
def _offline(monkeypatch, tmp_path):
    """No test here reaches a vendor, R2, the lake, the door or a real data folder; the switch and its knobs start unset."""
    def _no_vendor(session_iso):
        raise RuntimeError("offline in tests")
    monkeypatch.setattr(ffseed, "_massive_split_rows", _no_vendor)
    monkeypatch.setattr(ffseed, "_fmp_cached_splits", lambda sym: [])
    from api.services import data_sync
    monkeypatch.setattr(data_sync, "get_bytes", lambda key: None)

    def _no_door(path):
        raise AssertionError(f"a test reached the real door: {path}")
    monkeypatch.setattr(sv, "_http_get", _no_door)
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    for k in ("FFSEED_LEFT_OUT", "FFSEED_LEFT_OUT_BUDGET_S", "FFSEED_LEFT_OUT_MAX", "FFSEED_LEFT_OUT_PACKS", "FFSEED_SERVED",
              "FFSEED_SHORT_COPIES",
              "FFSEED_SERVED_PACE", "FFSEED_DEPTH_5", "FFSEED_DEPTH_15", "FFSEED_DEPTH_D"):
        monkeypatch.delenv(k, raising=False)


# ---- a stand-in server and lake -------------------------------------------------------------------------

class Server(Door):
    """`/api/bars` as a table, with what an intraday answer states of itself: `held_from` (its first row, unless `say`
    tells another) and `tail_status`."""

    def __init__(self, **kw):
        super().__init__(**kw)
        self.say = {}

    def fetch(self, path):
        status, headers, body = super().fetch(path)
        _at, sym, tf, _path = self.calls[-1]
        if status == 200:
            j = json.loads(body)
            if j.get("bars"):
                j.setdefault("held_from", j["bars"][0]["t"])
                j.setdefault("tail_status", "verified")
                j.update(self.say.get((sym, tf), {}))
                body = json.dumps(j).encode()
        return status, headers, body


def _index(tf="5", first=0, last=None, **more):
    return {"v": 1, "series": {tf: {"2026Q4": {"first": first, "last": last or first + 86400, "bars": 5, **more}}}}


def _days(n, end=ASOF, **kw):
    """The 5m rows, 04:00 to 20:00, of the `n` sessions up to `end`."""
    return _five(days=[d for d in DAYS if d <= end][-n:], **kw)


def _rows(rows, n=1000):
    return ffseed.select_window(rows, "5", n, ASOF_YMD)


_n = itertools.count()


def _factory(door, lake=None, how="on", **kw):
    """`ffseed.build`'s `left_out`: a run on `door` and `lake` (a `Tree`, or {name: its index}). What it settles goes to a
    folder of its own unless `side` names one."""
    runs = []
    kw.setdefault("order", lambda a, syms: list(syms))
    kw.setdefault("side", os.path.join(os.environ["DATA_DIR"], f"side{next(_n)}"))
    tree = lake if isinstance(lake, Tree) else Tree(lake)

    def left_out(asof, build, by_key, store_only=()):
        run = lo.Run(asof, build, by_key, store_only, how=how,
                     reads=lo.Reads(fetch=door.fetch, now=door.now, mono=door.mono, sleep=door.sleep),
                     lake=lo.LakeIndex(lambda: tree), **kw)
        run.tree = tree
        runs.append(run)
        return run
    left_out.runs = runs
    return left_out


#: the names the worker leaves out in these tests, whatever its store holds of them
OUT = ("DEEP", "MANY", "THIN", "CUTS", "OLDL", "NOLK", "MUTE")


def _world():
    """AAA and BBB: the worker packs them. OUT: it does not. The server answers DEEP with more than a pack's depth, MANY
    with 702 regular rows (nine sessions, the lake holds older ones), THIN with 234 and nothing older anywhere; CUTS,
    OLDL and NOLK with 234 too, which would wait: the server holds older rows, the lake does (all 13 sessions), the lake
    has no index."""
    table = {("AAA", "5"): _five(), ("BBB", "5"): _five()}
    door = Server()
    door.rows = {("DEEP", "5"): _days(13), ("MANY", "5"): _days(9), ("THIN", "5"): _days(3), ("CUTS", "5"): _days(3),
                 ("OLDL", "5"): _days(3), ("NOLK", "5"): _days(3)}
    first = _days(3)[0]["t"]
    door.say = {("CUTS", "5"): {"held_from": first - 86400}}
    lake = Tree({"DEEP": _index(first=0), "MANY": _index(first=0), "THIN": _index(first=first), "CUTS": _index(first=first)})
    return table, door, lake.put("OLDL", "5", _five())


def _build(table, left_out=None, syms=("AAA", "BBB") + OUT, tfs=("5",), **kw):
    kw.setdefault("complete", lambda s, tf: s not in OUT)
    return ffseed.build(tfs=list(tfs), symbols=sorted(syms), asof=ASOF, read=_fake_read(table), now=NIGHT, min_symbols=1,
                        left_out=left_out, **kw)


# ---- S: the switch ---------------------------------------------------------------------------------------

@pytest.mark.parametrize("value, want", [(None, "off"), ("", "off"), ("0", "off"), ("true", "off"), ("on", "off"),
                                         ("2", "off"), ("DRY", "dry"), (" dry ", "dry"), ("1", "on"), ("lake", "lake")])
def test_S1_only_the_exact_values_arm_the_switch(monkeypatch, value, want):
    if value is not None:
        monkeypatch.setenv("FFSEED_LEFT_OUT", value)
    assert lo.mode() == want
    assert (lo.begin(ASOF, "B", {"5": ["AAA"]}) is None) is (want == "off")


@pytest.mark.parametrize("value", [None, "0"])
def test_S2_unset_or_0_the_build_is_what_it_was(monkeypatch, value):
    if value is not None:
        monkeypatch.setenv("FFSEED_LEFT_OUT", value)
    table, _door, _lake = _world()
    plain, switched = _build(table), _build(table, lo.begin)    # (the nightly path's argument; the door would raise)
    assert switched["packs"] == plain["packs"] and switched["manifest"] == plain["manifest"]
    assert "left_out" not in plain["manifest"]["tfs"]["5"]


def test_S3_only_the_nightly_path_passes_it(monkeypatch):
    """`ffseed.build` alone (the evening D of ffseed_dfirst, the dry pass of one source, the CLI) never asks for them."""
    from api.services import data_sync
    assert inspect.signature(ffseed.build).parameters["left_out"].default is None
    seen = []
    monkeypatch.setattr(lo, "begin", lambda *a: seen.append(a))
    monkeypatch.setattr(data_sync, "credentials_ok", lambda: True)
    monkeypatch.setattr(data_sync, "put_bytes", lambda k, b, ct: True)
    monkeypatch.setattr(ffseed, "prune", lambda *a: [])
    table, _door, _lake = _world()
    m = ffseed.build_and_publish(tfs=["5"], symbols=["AAA", "BBB", "THIN"], asof=ASOF, read=_fake_read(table),
                                 min_symbols=1, complete=lambda s, tf: s not in OUT, now=NIGHT, wm_first=False)
    # asked once, with the build's id, the names of each pack, and the names only the store knows
    assert seen == [(ASOF, m["build"], {"5": ["AAA", "BBB", "THIN"]}, ())]


def test_S3b_the_pre_open_rebuild_hands_its_reads_a_room_of_their_own(monkeypatch):
    """(review R1 of #6858) What the night has left beside every publish the turn still owes, the W / M of this build and
    what is held for the served rows' step; that step gets the rest."""
    import types
    from api.services import ffseed_intraday, ffseed_preopen as pre
    seen, end = [], 1_000_000.0
    monkeypatch.setattr(ffseed, "build_and_publish", lambda **kw: seen.append(kw) or {"build": "B", "tfs": {}})
    monkeypatch.setattr(ffseed, "note_refused", lambda *a, **k: None)
    monkeypatch.setattr(ffseed_intraday, "gap_end", lambda asof: end)

    def room(left, **switches):
        for k in ("FFSEED_LEFT_OUT", "FFSEED_SERVED"):
            monkeypatch.setenv(k, switches.get(k, "0"))
        now = end - pre.OPEN_MARGIN_S - pre.publish_s("main") - pre.wm_s() - 480 - left
        monkeypatch.setattr(pre, "time", types.SimpleNamespace(time=lambda: now))
        pre._publish_main(ASOF, 480)
        assert (seen[-1].pop("asof"), seen[-1].pop("wm_reserve_s"), seen[-1].pop("waits")) == (ASOF, 480, {})
        return seen[-1]
    monkeypatch.setenv("FFSEED_WM", "1")
    assert pre.wm_s() > 0
    both = dict(FFSEED_LEFT_OUT="dry", FFSEED_SERVED="1")
    assert room(700) == {} and room(700, FFSEED_SERVED="1") == {"served_room_s": 700.0}, "off: what every pass did"
    assert room(700, FFSEED_LEFT_OUT="lake") == {"left_out_room_s": 700.0}
    assert room(5000, FFSEED_LEFT_OUT="1") == {"left_out_room_s": 1500}, "never more than its own budget"
    assert pre.served_s() == 0
    assert room(700, **both) == {"left_out_room_s": 100.0, "served_room_s": 600.0}
    assert room(5000, **both) == {"left_out_room_s": 1500, "served_room_s": 3500.0}
    assert room(500, **both) == {"left_out_room_s": 0.0, "served_room_s": 500.0}
    assert room(-60, **both) == {"left_out_room_s": 0.0, "served_room_s": 0.0}


def test_S3c_that_room_is_the_budget_where_it_is_the_smaller_less_the_last_read(monkeypatch):
    from api.services import data_sync
    monkeypatch.setenv("FFSEED_LEFT_OUT", "lake")
    monkeypatch.setenv("FFSEED_LEFT_OUT_BUDGET_S", "900")
    got = [lo.begin(ASOF, "B", {}, (), **kw) for kw in ({}, {"room_s": 240}, {"room_s": 5000}, {"room_s": -3})]
    assert [(r.budget, r._secs) for r in got] == [(900.0, 900.0), (220.0, 220.0), (900.0, 900.0), (0.0, 0.0)]
    seen = []
    monkeypatch.setattr(lo, "begin", lambda *a, **kw: seen.append(kw))
    monkeypatch.setattr(data_sync, "credentials_ok", lambda: True)
    monkeypatch.setattr(data_sync, "put_bytes", lambda k, b, ct: True)
    monkeypatch.setattr(ffseed, "prune", lambda *a: [])
    table, _door, _lake = _world()
    kw = dict(tfs=["5"], symbols=["AAA", "BBB", "THIN"], asof=ASOF, read=_fake_read(table), min_symbols=1,
              complete=lambda s, tf: s not in OUT, now=NIGHT, wm_first=False)
    ffseed.build_and_publish(left_out_room_s=240, **kw)
    ffseed.build_and_publish(**kw)
    assert seen == [{"room_s": 240.0}, {}]


def test_S4_dry_changes_no_published_byte_and_says_what_lake_would_add(caplog):
    table, door, lake = _world()
    plain, dry = _build(table), _factory(door, lake, "dry")
    with caplog.at_level(logging.WARNING):
        built = _build(table, dry)
    assert built["packs"] == plain["packs"] and built["manifest"] == plain["manifest"]
    rep = dry.runs[0].report["5"]
    assert (rep["left_out"], rep["asked"], rep["taken"], rep["covers"], rep["whole"]) == (7, 7, 4, 3, 1)
    assert (rep["lake"], rep["lake_bars"]) == (1, 766)         # OLDL: what `1` would leave out (`lake_older`)
    assert rep["refused"] == {"cut": 1, "no_rows": 1, "not_in_lake": 1}
    assert rep["result"] == "dry: nothing is added"
    lines = [r.getMessage() for r in caplog.records if r.getMessage().startswith("[ffseed-left-out] dry")]
    line = next(x for x in lines if " pack=5: " in x)
    assert '"taken": 4' in line and '"not_in_lake": ["NOLK"]' in line
    assert " done: " in lines[-1] and '"names_left": 1493' in lines[-1]


def test_S5_on_the_pack_holds_the_answers_rows_and_the_counts_follow():
    table, door, lake = _world()
    plain, built = _build(table), _build(table, _factory(door, lake, "on"))
    data, e, was = built["packs"]["5"], built["manifest"]["tfs"]["5"], plain["manifest"]["tfs"]["5"]
    tr = fmt.read_trailer(data)
    assert sorted(tr["symbols"]) == ["AAA", "BBB", "DEEP", "MANY", "THIN"]
    for sym in ("DEEP", "MANY", "THIN"):
        assert fmt.read_served(data, sym) == _rows(door.rows[(sym, "5")])      # bit for bit what the door sent
    assert [len(fmt.read_served(data, s)) for s in ("DEEP", "MANY", "THIN")] == [1000, 702, 234]
    assert tr["rth_whole"] == ["THIN"]                          # alone: MANY paints by its 600 rows, but older ones exist
    for sym in ("AAA", "BBB"):
        assert _same_record(data, plain["packs"]["5"], sym)
    assert e["left_out"] == {"taken": 3, "whole": 1, "lake": 0, "names": ["DEEP", "MANY", "THIN"]}
    assert lake.pieces() == []                                  # `1`: the server's rows alone, no piece is read
    assert (e["symbols"], e["bars"], e["short"]) == (5, was["bars"] + 1936, was["short"] + 2)
    assert e["skipped"] == was["skipped"] and was["skipped"]["incomplete"] == 7      # what the build itself refused
    assert e["complete"]["reach_last"] == 5 and e["complete"]["share"] == 1.0
    assert e["bytes"] == len(data) and e["sha256"] != was["sha256"]


def test_S5b_lake_adds_the_names_whose_older_rows_the_lake_holds_and_the_rest_is_as_in_1():
    table, door, lake = _world()
    on, built = _build(table, _factory(door, lake, "on")), _build(table, _factory(door, lake, "lake"))
    data, e, one = built["packs"]["5"], built["manifest"]["tfs"]["5"], on["manifest"]["tfs"]["5"]
    assert e["left_out"] == {"taken": 4, "whole": 1, "lake": 1, "names": ["DEEP", "MANY", "OLDL", "THIN"]}
    assert fmt.read_served(data, "OLDL") == _rows(_five())      # one series, as deep as the pack
    assert fmt.read_trailer(data)["rth_whole"] == ["THIN"]
    for sym in ("AAA", "BBB", "DEEP", "MANY", "THIN"):
        assert _same_record(data, on["packs"]["5"], sym)
    assert (e["symbols"], e["bars"], e["short"]) == (6, one["bars"] + 1000, one["short"])
    assert e["complete"]["reach_last"] == 6 and e["complete"]["share"] == 1.0


def test_S6_a_name_silent_on_the_as_of_day_counts_as_quiet_and_does_not_lower_the_share():
    table, door, lake = _world()
    door.rows[("THIN", "5")] = quiet = _days(3, end=DAYS[-3])
    lake.indexes["THIN"] = _index(first=quiet[0]["t"])
    on = _factory(door, lake)
    built = _build(table, on)
    e = built["manifest"]["tfs"]["5"]
    assert fmt.read_served(built["packs"]["5"], "THIN") == _rows(quiet)
    assert e["quiet"] == 1 and on.runs[0].report["5"]["silent"] == 1
    assert e["complete"]["reach_last"] == 4 and e["complete"]["share"] == 1.0


def test_S7_the_packs_knob_names_packs_and_families(monkeypatch):
    keys = ("1", "5", "ext/1", "ext/5", "D")
    for value, want in ((None, keys), (" 1, ext/5 ", ("1", "ext/5")), ("ext", ("ext/1", "ext/5")), ("main", ("1", "5", "D"))):
        if value is not None:
            monkeypatch.setenv("FFSEED_LEFT_OUT_PACKS", value)
        assert tuple(k for k in keys if lo.wanted(k)) == want, value
    run = lo.Run(ASOF, "B", {}, how="on", reads=SimpleNamespace(), lake=object())        # (`main` still: and W has no rule here)
    assert [k for k in ("1", "ext/1", "W") if run.rule(k) is not None] == ["1"]


def test_S8_the_flag_ledger_names_the_switch_with_its_values():
    row = json.loads((REPO / "docs/feature_flags.json").read_text(encoding="utf-8"))["knobs"]["FFSEED_LEFT_OUT"]
    default, values = lo.LEFT_OUT_MODE_FLAGS["FFSEED_LEFT_OUT"]
    assert row["values"] == list(values) and default == "0" and row["status"] == "dark" and row["kind"] == "mode"


# ---- N: which names ----------------------------------------------------------------------------------------

def _pack(rows, tf="5", depth=1000, whole=False):
    """A finished pack of `rows` ({name: its rows, 5m ones cut to the grid of `tf`}) and the stats `build_tf` gives."""
    pb = fmt.PackBuilder(tf, asof=ASOF.isoformat(), build="B", depth=depth, whole=whole)
    n = 0
    for sym, bars in rows.items():
        bars = bars if tf == "D" else [b for b in bars if b["t"] % (60 * int(tf)) == 0]
        n += pb.add_served(sym, ffseed.select_window(bars, tf, depth, ASOF_YMD))["bars"]
    stats = {"bars": n, "short": 0, "quiet": 0, "reach_last": len(rows), "depth": depth, "rth_whole": 0, "partial": 0,
             "last_bucket": None if tf == "D" else ffseed.last_rth_bucket_ts(tf, ASOF)}
    ffseed.set_totals(stats, len(rows))
    return pb.finish(), stats


def test_N1_the_names_a_pack_lacks_and_no_other_in_the_order_given():
    table, door, lake = _world()
    _build(table, _factory(door, lake, order=lambda asof, syms: sorted(syms, reverse=True)))
    assert [c[1] for c in door.calls] == sorted(OUT, reverse=True)              # AAA and BBB are in the pack
    run = lo.Run(ASOF, "B", {}, how="on", reads=SimpleNamespace(), lake=object())
    assert run._order is sv._popular                                            # ...by default the most traded first


def test_N2_a_name_only_the_store_knows_is_never_asked_and_counted():
    door = Server()
    door.rows = {("THIN", "5"): _days(3)}
    run = _factory(door)(ASOF, "B", {"5": ["AAA", "THIN", "ZOLD"]}, ("ZOLD", "AAA"))
    run.fill("5", *_pack({"AAA": _five()}))
    assert [c[1] for c in door.calls] == ["THIN"]
    assert (run.report["5"]["left_out"], run.report["5"]["store_only"]) == (2, 1)


def test_N3_a_name_the_server_calls_delisted_is_asked_once_a_build():
    door = Server()
    gone = json.dumps({"ticker": "GONE", "bars": [], "no_data": True, "reason": "delisted"}).encode()
    door.script = {("GONE", tf): [(200, {"x-bars-edge": "tier"}, gone)] for tf in ("5", "15")}
    run = _factory(door)(ASOF, "B", {"5": ["GONE", "MUTE"], "15": ["GONE", "MUTE"]})
    for tf in ("5", "15"):
        run.fill(tf, *_pack({"AAA": _five()}, tf))
    assert run.report["5"]["refused"] == {"delisted": 1, "no_rows": 1}
    assert [c[1:3] for c in door.calls] == [("GONE", "5"), ("MUTE", "5"), ("MUTE", "15")]


def test_N4_the_cap_and_the_budget_hold_over_the_packs_of_a_build(monkeypatch):
    names = [f"N{i}" for i in range(4)]

    def run():
        door = Server(latency=1.0)
        r = _factory(door)(ASOF, "B", {"5": names, "15": names})
        for tf in ("5", "15"):
            r.fill(tf, *_pack({"AAA": _five()}, tf))
        return len(door.calls), r.report["5"], r.report["15"]
    monkeypatch.setenv("FFSEED_LEFT_OUT_MAX", "3")
    calls, five, fifteen = run()
    assert calls == 3 and five["refused"] == {"no_rows": 3, "not_reached": 1}
    assert fifteen["asked"] == 0 and fifteen["refused"] == {"not_reached": 4}
    monkeypatch.delenv("FFSEED_LEFT_OUT_MAX")
    monkeypatch.setenv("FFSEED_LEFT_OUT_BUDGET_S", "5.5")       # seconds of reading, one a read here
    calls, five, fifteen = run()
    assert calls == 6 and five["asked"] == 4 and fifteen["refused"] == {"no_rows": 2, "not_reached": 2}


# ---- J: what is taken --------------------------------------------------------------------------------------

def _ctx(lake=None, tf="5", depth=1000, **kw):
    tree = lake if isinstance(lake, Tree) else Tree(lake)
    return lo.Ctx(ASOF, tf, depth, lake=lo.LakeIndex(lambda: tree), **kw)


def _judge(rows, lake=None, depth=1000, **say):
    payload = {"bars": rows, "held_from": rows[0]["t"], "tail_status": "verified", **say}
    return lo.intraday(_ctx({"X": lake} if lake else None, depth=depth), "X", [payload])


def test_J1_the_line_is_600_regular_rows_and_it_is_the_pages_own_number():
    src = (REPO / "app/src/data/barStore/coverRows.js").read_text(encoding="utf-8")
    assert lo.COVER_ROWS == int(re.search(r"export const COVER_ROWS = (\d+)", src).group(1))
    regular = _rows(_days(9))
    assert _judge(regular[-600:], _index(first=0)) == lo.Take(regular[-600:], {"rth_whole": False})
    assert _judge(regular[-599:], _index(first=0)) == "lake_older"


def test_J2_a_shorter_record_is_whole_only_by_both_halves_of_the_pages_rule():
    rows = _days(2)
    first = rows[0]["t"]
    got = _judge(rows, _index(first=first))
    assert got.marks == {"rth_whole": True} and got.rows == _rows(rows) and len(got.rows) == 156
    for why, say, lake in (("cut", {"held_from": first - 300}, _index(first=first)),
                           ("held_unknown", {"held_from": None}, _index(first=first)),
                           ("lake_older", {}, _index(first=first - 60)),
                           ("not_in_lake", {}, None),                                   # no index
                           ("not_in_lake", {}, _index("15", first=first))):              # an index without this series
        assert _judge(rows, lake, **say) == why
    # the page: `from <= held`: a server that says it holds no row before the answer's first cut nothing
    assert _judge(rows, _index(first=first), held_from=first + 300).marks == {"rth_whole": True}


def test_J3_a_record_as_deep_as_the_pack_is_never_called_whole():
    rows = _days(9)                                             # 702 regular rows, nothing older anywhere
    whole = _index(first=rows[0]["t"])
    assert _judge(rows, whole).marks == {"rth_whole": True}
    assert _judge(rows, whole, depth=702).marks == {"rth_whole": False}      # as many as the pack holds: cut or not?
    got = _judge(rows, whole, depth=650)
    assert got.marks == {"rth_whole": False} and got.rows == _rows(rows, 650)


def test_J4_an_answer_that_is_not_settled_is_asked_again():
    from api.services import bars_fetch
    rows = _days(2)
    lake = _index(first=rows[0]["t"])
    assert _judge(rows, lake, filling=True) == lo.Later("filling")
    for status in ("unverified", None, "soon"):
        assert _judge(rows, lake, tail_status=status) == lo.Later("unverified")
    for status in lo.TAIL_PROVEN:
        assert isinstance(_judge(rows, lake, tail_status=status), lo.Take)
    assert set(lo.TAIL_PROVEN) == set(bars_fetch.TAIL_STATUSES_PROVEN)


def test_J5_rows_after_the_as_of_day_and_outside_the_session_are_not_in_the_record():
    rows = _days(2)
    got = _judge(rows + _five(days=[date(2026, 11, 19)]), _index(first=rows[0]["t"]))
    assert got.rows == _rows(rows) and len(got.rows) == 156 and got.marks == {"rth_whole": True}
    # a name with no regular row by the as-of day: nothing to draw
    early = [b for b in rows if not ffseed.is_rth_bar(b["t"])]
    assert _judge(early, _index(first=early[0]["t"])) == "no_regular_rows"


def test_J6_an_unapplied_split_and_a_known_wrong_bar_keep_the_name_out(monkeypatch):
    rows = _days(2)
    lake = _index(first=rows[0]["t"])
    asked = []
    monkeypatch.setattr(ffseed, "unapplied_splits", lambda sym, bars: asked.append((sym, bars)) or [("2026-11-18", 2.0)])
    assert _judge(rows, lake) == "basis" and asked == [("X", _rows(rows))]
    monkeypatch.setattr(ffseed, "unapplied_splits", lambda sym, bars: [])
    monkeypatch.setattr(sv, "known_wrong", lambda sym, tf, bars: (sym, tf, bars) == ("X", "5", _rows(rows)))
    assert _judge(rows, lake) == "known_wrong"


def test_J7_a_record_that_is_not_what_the_answer_says_keeps_the_name_out(monkeypatch):
    rows = _days(2)
    lake = _index(first=rows[0]["t"])
    real = ffseed.select_window
    for spoil in (lambda sel: [dict(sel[0], c=sel[0]["c"] + 0.01)] + sel[1:],            # a value of its own
                  lambda sel: sel[:40] + sel[41:]):                                      # a bar of the answer missing
        with monkeypatch.context() as m:
            m.setattr(ffseed, "select_window", lambda *a, spoil=spoil: spoil(real(*a)))
            assert _judge(rows, lake) == "record_fault"
    assert isinstance(_judge(rows, lake), lo.Take)


def test_J8_the_lakes_pieces_are_read_as_the_page_reads_them():
    """`historyLake/source.js` periodsFor: an entry counts only its own window (`from` inclusive, `until` exclusive)."""
    reused = {"first": 20, "last": 480, "from": 410}
    index = {"series": {"5": {"b": {"first": 500, "last": 900}, "a": {"first": 100, "last": 400, "until": 300},
                              "gone": {"first": 10, "last": 90, "from": 95}, "reused": reused,
                              "bad": {"first": None, "last": 5}, "odd": 7}}}
    assert [x[:3] for x in lo.periods(index, "5")] == [(100, 299, "a"), (410, 480, "reused"), (500, 900, "b")]
    assert lo.periods(index, "15") == [] and lo.periods(None, "5") == [] and lo.periods({"series": None}, "5") == []
    # an earlier company's rows under the same letters are not this ticker's: nothing older than its own first day
    answer = {"bars": [{"t": 410}, {"t": 500}], "held_from": 410}
    assert lo.nothing_older(answer, {"series": {"5": {"reused": reused}}}, "5")
    assert not lo.nothing_older(answer, index, "5")


def test_J9_the_lakes_index_is_read_once_a_name_and_a_failing_lake_is_left_alone(caplog, monkeypatch):
    tree = Tree({"X": _index(), "BAD": RuntimeError("down"), "TEXT": "no"})
    lake = lo.LakeIndex(lambda: tree)
    got = lake.index("x")
    assert got["series"] == _index()["series"] and lake.index("X") is got and tree.asked == ["X"]
    assert lake.index("NONE") is None and lake.index("NONE") is None and tree.asked == ["X", "NONE"]      # none: kept too
    assert lake.index("BAD") is None and lake.index("BAD") is None and tree.asked[2:] == ["BAD", "BAD"]   # a failure: not
    assert lake.index("TEXT") is None and lake.failed == 2      # not an index at all: that name's fault, not an outage
    with caplog.at_level(logging.WARNING):
        assert lake.index("BAD") is None                        # the third failure in a row: no more asks in this build
    assert lake.index("NEW") is None and "NEW" not in tree.asked and lake.index("X") is got and lake.failed == 3
    assert sum("history lake cannot be read" in r.getMessage() for r in caplog.records) == 1

    def no_credentials():
        raise KeyError("DATA_SYNC_ENDPOINT_URL")
    assert lo.LakeIndex(no_credentials).index("X") is None
    # the newest names alone are kept
    monkeypatch.setattr(ffseed_lake_rows, "INDEX_MEMO", 2)
    tree = Tree({s: _index() for s in "ABC"})
    lake = lo.LakeIndex(lambda: tree)
    assert [lake.index(s)["symbol"] for s in "ABCBCA"] == list("ABCBCA") and "".join(tree.asked) == "ABCA"


# ---- L: the lake's rows below the answer's --------------------------------------------------------------------

def _below(rows, lake_rows, depth=1000, lake=True, **say):
    """The rule's word on an answer of `rows` where the lake holds `lake_rows` of the name, as FFSEED_LEFT_OUT=lake
    (`lake` False: as `1`), and the pieces it read."""
    tree = Tree().put("X", "5", lake_rows)
    payload = {"bars": rows, "held_from": rows[0]["t"], "tail_status": "verified", **say}
    return lo.intraday(_ctx(tree, depth=depth, lake_rows=lake), "X", [payload]), tree.pieces()


def test_L1_a_short_answer_and_the_lakes_older_rows_are_one_series():
    answer = _days(2)
    got, pieces = _below(answer, _days(4))
    assert got == lo.Take(_rows(_days(4)), {"rth_whole": True}, 156) and pieces == ["5/2026Q4"]      # all there is
    got, _ = _below(answer, _five())                            # more than a pack holds: its newest rows, never `whole`
    assert got == lo.Take(_rows(_five()), {"rth_whole": False}, 844) and len(got.rows) == 1000
    # an answer that begins inside a session: the lake's part of that day is taken too
    got, _ = _below(answer[100:], _days(4))
    assert got.rows == _rows(_days(4)) and got.lake == 312 - len(_rows(answer[100:]))
    # what the lake holds of the answer's own days is never taken: the record there is the answer
    mine = [dict(b, v=b["v"] + 7) for b in answer]
    got, _ = _below(mine, _days(4))
    assert got.rows == _rows(_days(4))[:156] + _rows(mine)


def test_L2_the_joined_record_is_whole_only_where_the_server_holds_nothing_older_either():
    answer, first = _days(2), _days(4)[0]["t"]
    assert _below(answer, _days(4), held_from=first)[0].marks == {"rth_whole": True}
    # the server holds older rows than the lake, or does not say: under 600 the copy would wait, over it it paints
    assert _below(answer, _days(4), held_from=first - 300)[0] == "cut"
    assert _below(answer, _days(4), held_from=None)[0] == "held_unknown"
    for held in (_days(9)[0]["t"] - 300, None):
        assert _below(answer, _days(9), held_from=held)[0] == lo.Take(_rows(_days(9)), {"rth_whole": False}, 546)
    # a pack of 702 holds them all; one of 701 cuts the oldest row off, and is never called whole
    assert _below(answer, _days(9), depth=702)[0].marks == {"rth_whole": True}
    assert _below(answer, _days(9), depth=701)[0] == lo.Take(_rows(_days(9), 701), {"rth_whole": False}, 545)


def test_L3_never_across_a_gap_or_another_price_scale():
    answer = _days(2)
    assert _below(answer, _days(4)[:-len(answer)])[0] == "lake_gap"                   # the lake ends before the answer
    assert _below(answer, _five(days=DAYS[-4:], skip=(answer[0]["t"],)))[0] == "lake_gap"        # its first bar alone
    assert _below(answer, _five(2.0, days=DAYS[-4:]))[0] == "lake_basis"              # a split only one of them shows
    later = _five(days=DAYS[-4:-2]) + _five(1.03, days=DAYS[-2:])
    assert _below(answer, later)[0] == "lake_basis"


def test_L4_1_never_reads_a_piece_and_a_lake_that_cannot_be_read_is_a_reason_of_its_own():
    answer = _days(2)
    assert _below(answer, _days(4), lake=False) == ("lake_older", [])
    tree = Tree().put("X", "5", _days(4))
    tree.blobs.clear()
    payload = {"bars": answer, "held_from": answer[0]["t"], "tail_status": "verified"}
    assert lo.intraday(_ctx(tree, lake_rows=True), "X", [payload]) == "lake_unread"
    # nothing older in the lake: no piece is asked, and the reason stays the answer's own
    got = _below(answer, answer, held_from=answer[0]["t"] - 300)
    assert got == ("cut", [])


def test_L5_the_whole_record_is_asked_for_a_split_and_a_known_wrong_bar(monkeypatch):
    joined = _rows(_days(4))
    monkeypatch.setattr(ffseed, "unapplied_splits", lambda sym, bars: [1] if bars == joined else [])
    assert _below(_days(2), _days(4))[0] == "basis"
    monkeypatch.setattr(ffseed, "unapplied_splits", lambda sym, bars: [])
    monkeypatch.setattr(sv, "known_wrong", lambda sym, tf, bars: bars == joined)
    assert _below(_days(2), _days(4))[0] == "known_wrong"


# ---- K: a rebuild of the same session -------------------------------------------------------------------------

def _night():
    """QUIET last traded two sessions before ASOF, THIN on it; MUTE has no rows, UNSET no settled answer; the lake holds
    older rows of OLDQ (silent on ASOF too)."""
    door = Server()
    door.rows = {("QUIET", "5"): _days(3, end=DAYS[-3]), ("THIN", "5"): _days(3), ("UNSET", "5"): _days(2),
                 ("OLDQ", "5"): _days(2, end=DAYS[-2])}
    door.say = {("UNSET", "5"): {"tail_status": "unverified"}}
    lake = Tree({"QUIET": _index(first=door.rows[("QUIET", "5")][0]["t"]), "THIN": _index(first=_days(3)[0]["t"])})
    return door, lake.put("OLDQ", "5", _days(4, end=DAYS[-2]))


NIGHTS = ("MUTE", "OLDQ", "QUIET", "THIN", "UNSET")


def _rebuild(door, lake, side, how="lake", later=0.0, asof=ASOF, depth=1000, names=NIGHTS):
    """One build's step on the 5m pack, `later` seconds after the door's time: (its pack, its line, the names it asked)."""
    door.sleep(later)
    done = len(door.calls)
    run = _factory(door, lake, how, side=str(side))(asof, "B", {"5": list(names)})
    data, _st, _names = run.fill("5", *_pack({"AAA": _five()}, depth=depth))
    return data, run.report["5"], list(dict.fromkeys(c[1] for c in door.calls[done:]))


def test_K1_a_rebuild_asks_only_the_names_that_traded_and_the_unsettled_ones(tmp_path):
    door, lake = _night()
    first, rep, asked = _rebuild(door, lake, tmp_path / "s")
    assert asked == list(NIGHTS) and (rep["asked"], rep["kept"], rep["taken"]) == (5, 0, 3)
    pieces = len(lake.pieces())
    again, rep, asked = _rebuild(door, lake, tmp_path / "s", later=5 * 3600)
    assert asked == ["THIN", "UNSET"] and (rep["asked"], rep["kept"], rep["taken"]) == (2, 3, 3)
    assert (rep["silent"], rep["lake"], rep["lake_bars"], rep["whole"]) == (2, 1, 156, 3) and pieces == len(lake.pieces())
    assert rep["refused"] == {"no_rows": 1, "unverified": 1}
    assert fmt.read_trailer(again)["rth_whole"] == ["OLDQ", "QUIET", "THIN"]
    for sym in ("OLDQ", "QUIET", "THIN"):
        assert _same_record(again, first, sym)
    # the default place is the worker's own data folder
    assert lo.side_dir() == os.path.join(os.environ["DATA_DIR"], "ffseed_left_out")
    assert lo.Run(ASOF, "B", {}, how="dry")._side_path("ext/5") == os.path.join(lo.side_dir(), "ext-5")


def test_K2_only_the_same_question_and_only_for_a_night(tmp_path):
    """Another session, another depth, `1` after `lake`, a file from the future or older than KEEP_S, a damaged one: all
    are asked, as if nothing had been written down."""
    def second(spoil=None, later=3600.0, **kw):
        side = tmp_path / f"s{next(_n)}"
        door, lake = _night()
        _rebuild(door, lake, side)
        if spoil:
            spoil(side)
        return _rebuild(door, lake, side, later=later, **kw)[1]["kept"]
    assert second() == second(later=lo.KEEP_S - 200) == 3
    assert second(later=lo.KEEP_S + 1) == second(later=-7200.0) == 0
    assert second(asof=DAYS[-2]) == second(depth=900) == second(how="on") == 0
    assert second(how="dry") == 3                               # (dry asks what `lake` asks)

    def swapped(side):                                          # a good pack, but not the one written down
        (side / "5.ffs").write_bytes(_pack({"QUIET": _five(3.0, days=DAYS[:3])})[0])

    def other(side):
        j = json.loads((side / "5.json").read_text())
        (side / "5.json").write_text(json.dumps(dict(j, key="15")))
    for spoil in (swapped, lambda side: (side / "5.ffs").unlink(), lambda side: (side / "5.json").write_text("{"),
                  lambda side: (side / "5.json").unlink(), other,
                  lambda side: (side / "5.json").write_text(json.dumps({"v": 1}))):
        assert second(spoil) == 0


def test_K3_the_age_is_the_first_reads_and_not_renewed_by_taking_over(tmp_path):
    door, lake = _night()
    side = tmp_path / "s"
    _rebuild(door, lake, side)
    assert _rebuild(door, lake, side, later=5 * 3600)[1]["kept"] == 3
    assert _rebuild(door, lake, side, later=5 * 3600)[1]["kept"] == 0          # ten hours after they were read
    assert _rebuild(door, lake, side, later=5 * 3600)[1]["kept"] == 3          # (they were read again then)


def test_K4_a_split_or_a_known_wrong_bar_since_then_is_asked_about_again(tmp_path, monkeypatch):
    door, lake = _night()
    _rebuild(door, lake, tmp_path / "s")
    monkeypatch.setattr(ffseed, "unapplied_splits", lambda sym, bars: [1] if sym == "QUIET" else [])
    monkeypatch.setattr(sv, "known_wrong", lambda sym, tf, bars: sym == "OLDQ")
    _data, rep, asked = _rebuild(door, lake, tmp_path / "s", later=3600)
    assert asked == ["OLDQ", "QUIET", "THIN", "UNSET"] and rep["kept"] == 1
    assert rep["refused"] == {"basis": 1, "known_wrong": 1, "no_rows": 1, "unverified": 1}


def test_K6_a_rebuild_that_gets_no_answer_for_a_name_keeps_the_nights_record(tmp_path, monkeypatch):
    """THIN traded in the session, so it is read again. No room to read, a failing door, an answer that is not settled:
    the pack holds the night's record of it still, and the line says why it was not read."""
    for spoil, why in ((lambda door: monkeypatch.setenv("FFSEED_LEFT_OUT_BUDGET_S", "0"), "not_reached"),
                       (lambda door: door.script.update({("THIN", "5"): [(500, {}, b"")] * 9}), "http"),
                       (lambda door: door.say.update({("THIN", "5"): {"tail_status": "unverified"}}), "unverified"),
                       (lambda door: door.say.update({("THIN", "5"): {"filling": True}}), "filling")):
        side = tmp_path / why
        door, lake = _night()
        first, _rep, _asked = _rebuild(door, lake, side)
        spoil(door)
        again, rep, _asked = _rebuild(door, lake, side, later=5 * 3600)
        assert rep["carried"] == {why: 1} and (rep["kept"], rep["taken"], rep["whole"]) == (3, 3, 3), why
        assert _same_record(again, first, "THIN") and "THIN" in fmt.read_trailer(again)["rth_whole"], why
        assert "THIN" not in sum(rep["examples"].values(), []), why
        monkeypatch.delenv("FFSEED_LEFT_OUT_BUDGET_S", raising=False)


def test_K7_never_against_an_answer_and_never_a_record_that_would_not_be_taken_now(tmp_path, monkeypatch):
    def second(spoil, later=3600.0):
        door, lake = _night()
        side = tmp_path / f"s{next(_n)}"
        _rebuild(door, lake, side)
        spoil(door, lake)
        _data, rep, _asked = _rebuild(door, lake, side, later=later)
        return rep.get("carried"), rep["refused"]
    no_room = lambda door, lake: monkeypatch.setenv("FFSEED_LEFT_OUT_BUDGET_S", "0")
    # the answer refuses the name: the server holds older rows than it answered; it has none at all
    assert second(lambda door, lake: door.say.update({("THIN", "5"): {"held_from": 5}})) == (
        None, {"cut": 1, "no_rows": 1, "unverified": 1})
    assert second(lambda door, lake: door.rows.pop(("THIN", "5"))) == (None, {"no_rows": 2, "unverified": 1})
    # no room, and the record is a night old, or shows a split or a listed bar since
    monkeypatch.setenv("FFSEED_LEFT_OUT_BUDGET_S", "600")
    assert second(no_room, later=lo.KEEP_S + 1)[0] is None
    def since(what, now):                                       # (known only once the first build is over)
        monkeypatch.delenv("FFSEED_LEFT_OUT_BUDGET_S")
        return second(lambda door, lake: (no_room(door, lake), monkeypatch.setattr(*what, now)))[0]
    monkeypatch.delenv("FFSEED_LEFT_OUT_BUDGET_S")
    assert second(no_room)[0] == {"not_reached": 1}
    assert since((ffseed, "unapplied_splits"), lambda sym, bars: [1] if sym == "THIN" else []) is None
    monkeypatch.setattr(ffseed, "unapplied_splits", lambda sym, bars: [])
    assert since((sv, "known_wrong"), lambda sym, tf, bars: sym == "THIN") is None


def test_K8_carrying_a_record_does_not_make_it_younger(tmp_path, monkeypatch):
    door, lake = _night()                                       # (THIN alone: nothing else is kept that has an age)
    side = tmp_path / "s"
    _rebuild(door, lake, side, names=("THIN",))
    monkeypatch.setitem(door.say, ("THIN", "5"), {"tail_status": "unverified"})
    at = json.loads((side / "5.json").read_text())["at"]
    rep = _rebuild(door, lake, side, later=5 * 3600, names=("THIN",))[1]
    assert rep["carried"] == {"unverified": 1} and rep["kept"] == 0
    assert json.loads((side / "5.json").read_text())["at"] == at
    data, rep, _asked = _rebuild(door, lake, side, later=5 * 3600, names=("THIN",))         # ten hours after it was read
    assert "carried" not in rep and sorted(fmt.read_trailer(data)["symbols"]) == ["AAA"]


def test_K9_a_lake_that_could_not_be_read_is_asked_again_by_the_rebuild(tmp_path):
    door, lake = _night()
    good = lake.indexes["QUIET"]
    lake.indexes["QUIET"] = OSError("an outage")
    _data, rep, _asked = _rebuild(door, lake, tmp_path / "s")
    assert rep["examples"]["lake_unread"] == ["QUIET"]
    lake.indexes["QUIET"] = good
    data, rep, asked = _rebuild(door, lake, tmp_path / "s", later=3600)
    assert "QUIET" in asked and "QUIET" in fmt.read_trailer(data)["symbols"]


def test_K5_dry_leaves_it_too_and_a_folder_that_cannot_be_written_costs_nothing(tmp_path, caplog):
    door, lake = _night()
    data, rep, _asked = _rebuild(door, lake, tmp_path / "s", how="dry")
    assert sorted(fmt.read_trailer(data)["symbols"]) == ["AAA"] and rep["taken"] == 3
    assert _rebuild(door, lake, tmp_path / "s", later=60)[1]["kept"] == 3
    (tmp_path / "file").write_text("not a folder")
    with caplog.at_level(logging.WARNING):
        data, rep, _asked = _rebuild(door, lake, tmp_path / "file")
    assert sorted(fmt.read_trailer(data)["symbols"]) == ["AAA", "OLDQ", "QUIET", "THIN"] and rep["result"] == "added"
    assert any("was not written down" in r.getMessage() for r in caplog.records)


# ---- R: the reads ------------------------------------------------------------------------------------------

ECHO = lo.Rule(lambda ctx, sym: [sv.url_for(sym, "5")], lambda ctx, sym, payloads: lo.Take(payloads[0]["bars"], {}))


def _reads(door, **kw):
    return lo.Reads(fetch=door.fetch, now=door.now, mono=door.mono, sleep=door.sleep, **kw)


def _bars(n=3):
    return [{"t": 1_795_000_200 + 300 * i, "o": 1.0, "h": 1.0, "l": 1.0, "c": 1.0, "v": 1} for i in range(n)]


def test_R1_the_read_is_the_pages_own_first_read():
    table, door, lake = _world()
    _build(table, _factory(door, lake))
    assert door.asked("THIN")[0][3] == "/api/bars/THIN?tf=5&bars=1199&rth_rows=1000"
    assert {c[3] for c in door.calls} == {sv.url_for(s, "5") for s in OUT}


def test_R2_an_unsettled_answer_is_asked_again_twice_and_then_given_up():
    door = Server()
    good, stale = _ok(_bars()), _ok(_bars(), stale=True)
    warming = (503, {}, json.dumps({"warming": True}).encode())
    door.script = {("ONCE", "5"): [stale, good], ("WARM", "5"): [warming, warming, good], ("NEVER", "5"): [stale] * 3,
                   ("COLD", "5"): [warming] * 3}
    got = lo.read_judge("5", ["ONCE", "WARM", "NEVER", "COLD"], _ctx(), ECHO, budget_s=600, reads=_reads(door))
    assert got["ONCE"] == got["WARM"] == lo.Take(_bars(), {}) and (got["NEVER"], got["COLD"]) == ("stale", "warming")
    at = [c[0] for c in door.asked("NEVER")]
    assert len(at) == 3 and at[1] - at[0] >= lo.AGAIN_S[0] and at[2] - at[1] >= lo.AGAIN_S[1]
    assert (got.n["asked"], got.n["again"], got.n["gets"]) == (4, 7, 11)
    # a rule's own `Later` is the same: the server has not verified the end of the rows yet
    door.rows[("LATE", "5")] = _days(2)
    door.say[("LATE", "5")] = {"tail_status": "unverified"}
    got = lo.read_judge("5", ["LATE"], _ctx(), lo.INTRADAY, budget_s=600, reads=_reads(door))
    assert got == {"LATE": "unverified"} and len(door.asked("LATE")) == 3
    # a caller with 50,000 names comes back to them itself: no second read, no wait
    door.script = {("NEVER", "5"): [stale] * 3, ("COLD", "5"): [warming] * 3}
    done, began = len(door.calls), door.mono()
    got = lo.read_judge("5", ["NEVER", "COLD", "LATE"], _ctx(), lo.INTRADAY, budget_s=600, reads=_reads(door), again=())
    assert got == {"NEVER": "stale", "COLD": "warming", "LATE": "unverified"} and len(door.calls) == done + 3
    assert got.n["again"] == 0 and door.mono() - began < min(lo.AGAIN_S)


def test_R2b_an_answer_marked_stale_is_taken_when_the_vendor_had_nothing_newer_after_the_session():
    closed = lo.session_end(ASOF)
    want = _rows(_days(3))
    stale = _ok(_days(3), stale=True)

    def ask(closed_=closed, **say):
        door = Server()
        door.script, door.say = {("THIN", "5"): [stale] * 3}, {("THIN", "5"): say}
        reads = _reads(door)
        reads.closed = closed_
        ctx = _ctx({"THIN": _index(first=want[0]["t"])})
        return lo.read_judge("5", ["THIN"], ctx, lo.INTRADAY, budget_s=600, reads=reads)["THIN"], len(door.calls)
    # a name that seldom trades is marked at every read; the vendor's own word after the close ends it, at the first read
    assert ask(verified_through=closed) == ask(verified_through=closed + 9000.5) == (lo.Take(want, {"rth_whole": True}), 1)
    assert ask(verified_through=closed, tail_status="current") == (lo.Take(want, {"rth_whole": True}), 1)
    # asked before the session was over, not said at all, not a number, an end nobody verified, no session known: stale
    for say in ({"verified_through": closed - 1}, {}, {"verified_through": None}, {"verified_through": "1e12"},
                {"verified_through": True}, {"verified_through": closed, "tail_status": "unverified"}):
        assert ask(**say) == ("stale", 3), say
    assert ask(None, verified_through=closed) == ("stale", 3)


def test_R2c_a_build_measures_it_at_the_end_of_its_own_session_and_never_in_a_daily_pack():
    # 20:00 in New York, in winter and in summer
    assert lo.session_end(date(2026, 12, 29)) == 1798592400 and lo.session_end(date(2026, 7, 1)) == 1782950400
    table, door, lake = _world()
    end = lo.session_end(ASOF)
    for sym, at in (("THIN", end), ("MANY", end - 1)):
        door.script[(sym, "5")] = [_ok(door.rows[(sym, "5")], stale=True)] * 3
        door.say[(sym, "5")] = {"verified_through": at}
    f = _factory(door, lake)
    held = fmt.read_trailer(_build(table, f)["packs"]["5"])["symbols"]
    assert "THIN" in held and "MANY" not in held
    assert f.runs[0].report["5"]["examples"]["stale"] == ["MANY"]
    said = {"verified_through": end + 1, "tail_status": "verified"}
    assert lo.heard_out("ext/5", said, end) and lo.heard_out("1", said, end)
    assert not lo.heard_out("D", said, end) and not lo.heard_out("ext/D", said, end) and not lo.heard_out("5", None, end)


def test_R3_reads_that_made_the_server_ask_the_vendor_are_two_a_second_the_others_go_at_the_doors_pace():
    names = [f"N{i}" for i in range(9)]

    def run(layer):
        door = Server(latency=0.05)
        body = json.dumps({"bars": _bars(), "history_rev": 1}).encode()
        door.script = {(s, "5"): [(200, {"x-bars-edge": "tier", "server-timing": f'bars;desc="{layer}";dur=60'}, body)]
                       for s in names}
        got = lo.read_judge("5", names, _ctx(), ECHO, budget_s=600, reads=_reads(door))
        at = [c[0] for c in door.calls]
        assert len(at) == 9 and all(isinstance(g, lo.Take) for g in got.values())
        return got.n["fetches"], min(b - a for a, b in zip(at, at[1:]))
    for layer, fetches, gap in (("sqlite", 0, 1 / sv.PACE), ("mem", 0, 1 / sv.PACE), ("fetch", 9, 1 / lo.VENDOR_PACE),
                                ("delta", 9, 1 / lo.VENDOR_PACE)):
        assert run(layer) == (fetches, pytest.approx(gap, abs=0.001)), layer


def test_R3b_a_caller_may_halve_the_pace_for_good():
    door = Server(latency=0.01)
    names = [f"N{i}" for i in range(6)]
    door.rows = {(s, "5"): _bars() for s in names}
    reads = _reads(door)

    def gap():
        done = len(door.calls)
        lo.read_judge("5", names, _ctx(), ECHO, budget_s=600, reads=reads)
        at = [c[0] for c in door.calls[done:]]
        return min(b - a for a, b in zip(at, at[1:]))
    assert gap() == pytest.approx(1 / sv.PACE, abs=0.001)
    reads.half()
    assert gap() == pytest.approx(2 / sv.PACE, abs=0.001)


def test_R4_no_read_in_market_hours_and_the_names_say_so():
    door = Server(at=datetime(2026, 11, 18, 16, 0, tzinfo=timezone.utc))
    door.rows = {("THIN", "5"): _days(3)}
    run = _factory(door)(ASOF, "B", {"5": ["THIN", "MANY"], "15": ["THIN"]})
    for tf in ("5", "15"):
        data, stats = _pack({"AAA": _five()}, tf)
        assert run.fill(tf, data, stats) == (data, stats, frozenset())
    assert door.calls == [] and run.report["5"]["refused"] == {"market_hours": 2}
    assert run.report["15"]["refused"] == {"market_hours": 1}


def test_R5_the_stop_is_asked_before_every_read_and_what_was_taken_is_already_handed_over():
    door = Server()
    names = [f"N{i}" for i in range(6)]
    door.rows = {(s, "5"): _bars() for s in names}
    kept = {}
    got = lo.read_judge("5", names, _ctx(), ECHO, budget_s=600, reads=_reads(door), on_take=kept.__setitem__,
                        stop=lambda: len(kept) >= 2)
    assert list(kept) == names[:2] and all(isinstance(t, lo.Take) for t in kept.values())
    assert got == {**{s: True for s in names[:2]}, **{s: "stopped" for s in names[2:]}} and len(door.calls) == 2

    def full(sym, take):
        raise OSError("the disk is full")
    assert lo.read_judge("5", ["N0"], _ctx(), ECHO, budget_s=600, reads=_reads(door), on_take=full) == {"N0": "not_stored"}


def test_R6_several_reads_in_flight_each_answer_goes_to_its_own_name():
    lock, live, most = threading.Lock(), [0], [0]
    gate = threading.Barrier(3, timeout=10)

    def fetch(path):
        with lock:
            live[0] += 1
            most[0] = max(most[0], live[0])
        with contextlib.suppress(threading.BrokenBarrierError):
            gate.wait()                                         # three reads are in flight at once, or this times out
        with lock:
            live[0] -= 1
        return _ok([dict(_bars(1)[0], v=int(path.split("/N")[1].split("?")[0]))])
    reads = lo.Reads(fetch=fetch, now=NIGHT.timestamp, vendor_pace=1000)
    reads._reader.pace = lambda: 1000.0
    names = [f"N{i}" for i in range(1, 7)]
    got = lo.read_judge("5", names, _ctx(), ECHO, budget_s=60, threads=3, reads=reads)
    assert most[0] == 3 and {s: got[s].rows[0]["v"] for s in names} == {s: int(s[1:]) for s in names}
    assert got.n["asked"] == got.n["gets"] == 6


def test_R7_a_rule_with_several_reads_gets_their_answers_in_order_and_one_failing_is_the_reason():
    door = Server()
    door.rows = {("X", "D"): _bars(1), ("X", "5"): _bars(2)}
    seen = []
    two = lo.Rule(lambda ctx, sym: [f"/api/bars/{sym}?tf=D&bars=600", f"/api/bars/{sym}?tf=5&bars=9"],
                  lambda ctx, sym, payloads: seen.append([len(p["bars"]) for p in payloads]) or "judged")
    assert lo.read_judge("5", ["X", "Y"], _ctx(), two, budget_s=60, reads=_reads(door)) == {"X": "judged", "Y": "no_rows"}
    assert seen == [[1, 2]] and [c[1:3] for c in door.calls] == [("X", "D"), ("X", "5"), ("Y", "D")]


def test_R8_a_rule_that_raises_costs_that_name_alone():
    door = Server()
    door.rows = {("A", "5"): _bars(), ("B", "5"): _bars()}

    def judge(ctx, sym, payloads):
        if sym == "A":
            raise ValueError("a bug in the rule")
        return "seen"
    assert lo.read_judge("5", ["A", "B"], _ctx(), lo.Rule(ECHO.paths, judge), budget_s=60, reads=_reads(door)) == {
        "A": "error", "B": "seen"}


@pytest.mark.parametrize("marks", [{}, {"partial": None}, {"partial": True}, {"partial": False}])
def test_R9_a_daily_record_must_say_whether_it_is_partial(marks):
    """A daily pack is `whole` by its trailer: a record without a mark claims the whole series."""
    door = Server()
    daily = [{"t": d.isoformat(), "o": 1.0, "h": 1.0, "l": 1.0, "c": 1.0, "v": 1} for d in DAYS]
    door.rows = {("X", "D"): daily}
    rule = lo.Rule(lambda ctx, sym: [sv.url_for(sym, "D")], lambda ctx, sym, payloads: lo.Take(payloads[0]["bars"], marks))
    run = _factory(door, rule_of={"D": rule})(ASOF, "B", {"D": ["X"]})
    data, stats = _pack({"AAA": daily}, "D", whole=True)
    new, st, names = run.fill("D", data, stats)
    partial = marks.get("partial")
    if partial is None:
        assert (new, st, names) == (data, stats, frozenset()) and run.report["D"]["refused"] == {"no_partial_mark": 1}
        return
    tr = fmt.read_trailer(new)
    assert names == {"X"} and tr["whole"] is True and tr["partial"] == (["X"] if partial else [])
    assert st["partial"] == int(partial) and st["left_out"]["whole"] == int(not partial) and st["symbols"] == 2
    # a daily pack that is not `whole` (a shallow one) is left alone: its records claim nothing
    data, stats = _pack({"AAA": daily}, "D")
    assert run.fill("D", data, stats) == (data, stats, frozenset()) and run.report["D"]["result"].startswith("not taken")


# ---- C: the record is the answer -----------------------------------------------------------------------------

def test_C1_the_final_bytes_are_the_pack_and_the_added_records_or_there_is_a_fault():
    table = {"AAA": _five(), "BBB": _five()}
    old, _stats = _pack(table)
    judged, marks = {"THIN": sv._digest(_rows(_days(3)), "5")}, {"THIN": {"rth_whole": True}}

    def make(rows, whole=(), asof=ASOF, **more):
        pb = fmt.PackBuilder("5", asof=asof.isoformat(), build="B", depth=1000)
        for sym, bars in {**rows, **more}.items():
            pb.add_served(sym, _rows(bars))
        for s in whole:
            pb.mark_rth_whole(s)
        return pb.finish()
    thin = _days(3)
    assert lo.added_fault(old, make(table, ["THIN"], THIN=thin), judged, marks) is None
    for bad, word in ((make(table), "the names"),                                          # the record is not there
                      (make({"AAA": _five()}, ["THIN"], THIN=thin), "the names"),          # one the pack held is gone
                      (make(table, ["THIN"], THIN=thin, MORE=_days(1)), "the names"),      # one nobody judged
                      (make(dict(table, BBB=_five(vol=5)), ["THIN"], THIN=thin), "BBB: a record the pack held"),
                      (make(table, ["THIN"], date(2026, 11, 17), THIN=thin), "the header's asof"),
                      (make(table, THIN=thin), "the rth_whole marks"),                     # its mark is lost
                      (make(table, ["THIN", "AAA"], THIN=thin), "the rth_whole marks"),    # a mark nobody gave
                      (make(table, ["THIN"], THIN=_days(2)), "THIN: the record in the final bytes")):
        assert lo.added_fault(old, bad, judged, marks).startswith(word), word
    assert lo.added_fault(old, old, {"AAA": judged["THIN"]}, {}).startswith("the names")   # a name the pack already held


def test_C2_a_fault_or_an_exception_publishes_the_workers_own_pack(monkeypatch, caplog):
    table, door, lake = _world()
    plain = _build(table)

    def same(left_out):
        built = _build(table, left_out)
        return built["packs"] == plain["packs"] and built["manifest"] == plain["manifest"]
    on = _factory(door, lake)
    with monkeypatch.context() as m:
        m.setattr(lo, "added_fault", lambda *a: "a made-up fault")
        assert same(on) and on.runs[0].report["5"]["result"] == "NOT added: a made-up fault"
    broken = _factory(door, lake, order=lambda a, s: 1 / 0)
    with caplog.at_level(logging.ERROR):
        assert same(broken) and broken.runs[0].report["5"] == {"result": "error: ZeroDivisionError"}
    assert any("the step FAILED" in r.getMessage() for r in caplog.records)

    def no_run(*a):
        raise RuntimeError("no run")
    assert same(no_run) and not same(_factory(door, lake))


def test_C3_rows_a_pack_cannot_hold_exactly_leave_that_name_out_alone():
    table, door, lake = _world()
    door.rows[("DEEP", "5")] = [dict(b, o=0.123456) for b in _days(13)]                 # past the store's 4 decimals
    door.rows[("MANY", "5")] = [dict(b, o=0.1234567890123) for b in _days(9)]           # not exact at any scale
    on = _factory(door, lake)
    built = _build(table, on)
    refused = on.runs[0].report["5"]["refused"]
    assert (refused["off_grain"], refused["unencodable"]) == (1, 1)
    assert sorted(fmt.read_trailer(built["packs"]["5"])["symbols"]) == ["AAA", "BBB", "THIN"]
    # a daily that starts before 1970 is left to the server: its version 1 copy would be the worker's rows
    old = [{"t": t, "o": 1.0, "h": 1.0, "l": 1.0, "c": 1.0, "v": 1} for t in ("1969-12-31", "2026-11-18")]
    pb = fmt.PackBuilder("D", asof=ASOF.isoformat(), build="B", depth=9, whole=True)
    assert lo._put(pb, "OLD", lo.Take(old, {"partial": False})) == "before_1970" and len(pb) == 0
    assert lo._put(pb, "NEW", lo.Take(old[1:], {"partial": False})) is None and len(pb) == 1


# ---- O: who reads it afterwards --------------------------------------------------------------------------------

def _pack_bytes(built):
    """`one_writer.packed_symbols`'s reader of a build's packs: (entry, build, `5` or `ext-5`)."""
    return lambda entry, build, name: built["packs"][name.replace("ext-", "ext/")]


def test_O1_the_one_writer_never_publishes_the_workers_rows_of_such_a_name():
    from api.services import one_writer
    table, door, lake = _world()
    built = _build(table, _factory(door, lake))
    m, read = built["manifest"], _pack_bytes(built)
    stood = set()
    assert one_writer.packed_symbols(m, "5", read, stood) == ["AAA", "BBB"] and stood == {"DEEP", "MANY", "THIN"}
    assert one_writer.packed_symbols(m, "5", read) == ["AAA", "BBB"]            # ...whether the caller asks for them or not
    dry = _build(table, _factory(door, lake, "dry"))
    assert one_writer.packed_symbols(dry["manifest"], "5", _pack_bytes(dry), stood) == ["AAA", "BBB"]


def test_O2_the_wider_lists_pack_goes_the_same_way():
    from api.services import one_writer
    table, door, lake = _world()
    table[("EEE", "5")] = _five()
    on = _factory(door, lake)
    built = _build(table, on, syms=("AAA", "BBB"), ext_symbols=["EEE", "THIN", "CUTS"])
    m, packs = built["manifest"], built["packs"]
    assert sorted(fmt.read_trailer(packs["ext/5"])["symbols"]) == ["EEE", "THIN"]
    assert m["ext"]["5"]["left_out"] == {"taken": 1, "whole": 1, "lake": 0, "names": ["THIN"]} and "left_out" not in m["tfs"]["5"]
    assert on.runs[0].report["ext/5"]["refused"] == {"cut": 1} and on.runs[0].report["5"]["left_out"] == 0
    assert one_writer.packed_symbols(m, "5", _pack_bytes(built), set()) == ["AAA", "BBB", "EEE"]


def test_O3_the_absent_claim_never_names_a_name_a_pack_took():
    table, door, lake = _world()
    table[("EEE", "5")] = _five()

    def absent(left_out, **kw):
        return _build(table, left_out, absent=lambda asof, syms: ["THIN", "CUTS", "GONE"], **kw)["manifest"]["absent"]["symbols"]
    for where in ({"syms": ("AAA", "BBB", "GONE") + OUT},
                  {"syms": ("AAA", "BBB"), "ext_symbols": ["EEE", "GONE", "THIN", "CUTS"]}):               # the wider list
        assert absent(None, **where) == absent(_factory(door, lake, "dry"), **where) == ["CUTS", "GONE", "THIN"]
        assert absent(_factory(door, lake), **where) == ["CUTS", "GONE"]


def test_O4_the_queued_reads_of_one_source_wait_for_each_of_these_and_go_on_between_two():
    door = Server()
    door.rows = {("THIN", "5"): _days(3)}
    seen = []

    class Reader:
        @contextlib.contextmanager
        def front(self):
            seen.append(("held", len(door.calls)))
            yield self
            seen.append(("free", len(door.calls)))

    class OneSource:
        reader = Reader()
    run = _factory(door)(ASOF, "B", {"5": ["THIN", "MUTE"]})
    run.fill("5", *_pack({"AAA": _five()}), OneSource())
    assert seen == [("held", 0), ("free", 1), ("held", 1), ("free", 2)]
