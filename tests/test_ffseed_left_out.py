"""A name the build leaves out is taken from the server's own answer (api/services/ffseed_left_out.py, FFSEED_LEFT_OUT).

What is pinned here (each proven able to fail):
  S  the switch: unset or 0 the build is the build as it was; dry changes no published byte and says what 1 would add;
     1 adds the names; only the nightly path passes it
  N  which names are asked: those the pack lacks, never one only the worker's store knows, never one the server called
     delisted; the most traded first; the cap and the budget
  J  what is taken: a record the page paints at once (600 regular rows, or whole by the page's own rule for "nothing
     older"), and nothing else: one reason each
  R  the reads: the page's own first read; an unsettled answer asked again; the vendor's pace; market hours; the stop;
     several reads in flight; a rule with several reads; a daily record must say whether it is partial
  C  the record is the answer: the second cut, the final bytes, every record the pack held unchanged
  O  the manifest names the names, the one writer never publishes the worker's own rows of them, `absent` never
     claims one
"""
import contextlib
import inspect
import json
import logging
import re
import threading
from datetime import date, datetime, timezone
from pathlib import Path

import pytest

from api.services import ffseed, ffseed_format as fmt, ffseed_left_out as lo, ffseed_served as sv
from tests.test_ffseed import _fake_read
from tests.test_ffseed_served import ASOF, DAYS, Door, NIGHT, _five, _ok, _same_record

REPO = Path(__file__).resolve().parents[1]
ASOF_YMD = int(ASOF.strftime("%Y%m%d"))


@pytest.fixture(autouse=True)
def _offline(monkeypatch):
    """No test here reaches a vendor, R2, the lake or the door; the switch and its knobs start unset."""
    def _no_vendor(session_iso):
        raise RuntimeError("offline in tests")
    monkeypatch.setattr(ffseed, "_massive_split_rows", _no_vendor)
    monkeypatch.setattr(ffseed, "_fmp_cached_splits", lambda sym: [])
    from api.services import data_sync
    monkeypatch.setattr(data_sync, "get_bytes", lambda key: None)

    def _no_door(path):
        raise AssertionError(f"a test reached the real door: {path}")
    monkeypatch.setattr(sv, "_http_get", _no_door)
    for k in ("FFSEED_LEFT_OUT", "FFSEED_LEFT_OUT_BUDGET_S", "FFSEED_LEFT_OUT_MAX", "FFSEED_LEFT_OUT_PACKS", "FFSEED_SERVED",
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


class Tree:
    """The lake's published tree: {ticker: its index}; an exception in place of one is raised."""

    def __init__(self, table):
        self.table, self.asked = table, []

    def index(self, sym):
        self.asked.append(sym)
        got = self.table.get(sym)
        if isinstance(got, Exception):
            raise got
        return got


def _index(tf="5", first=0, last=None, **more):
    return {"v": 1, "series": {tf: {"2026Q4": {"first": first, "last": last or first + 86400, "bars": 5, **more}}}}


def _days(n, end=ASOF, **kw):
    """The 5m rows, 04:00 to 20:00, of the `n` sessions up to `end`."""
    return _five(days=[d for d in DAYS if d <= end][-n:], **kw)


def _rows(rows, n=1000):
    return ffseed.select_window(rows, "5", n, ASOF_YMD)


def _factory(door, lake=None, how="on", **kw):
    """`ffseed.build`'s `left_out`: a run on `door` and `lake`."""
    runs = []
    kw.setdefault("order", lambda a, syms: list(syms))

    def left_out(asof, build, by_key, store_only=()):
        tree = Tree(lake or {})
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
    OLDL and NOLK with 234 too, which would wait: the server holds older rows, the lake does, the lake has no index."""
    table = {("AAA", "5"): _five(), ("BBB", "5"): _five()}
    door = Server()
    door.rows = {("DEEP", "5"): _days(13), ("MANY", "5"): _days(9), ("THIN", "5"): _days(3), ("CUTS", "5"): _days(3),
                 ("OLDL", "5"): _days(3), ("NOLK", "5"): _days(3)}
    first = _days(3)[0]["t"]
    door.say = {("CUTS", "5"): {"held_from": first - 86400}}
    lake = {"DEEP": _index(first=0), "MANY": _index(first=0), "THIN": _index(first=first), "CUTS": _index(first=first),
            "OLDL": _index(first=first - 300)}
    return table, door, lake


def _build(table, left_out=None, syms=("AAA", "BBB") + OUT, tfs=("5",), **kw):
    kw.setdefault("complete", lambda s, tf: s not in OUT)
    return ffseed.build(tfs=list(tfs), symbols=sorted(syms), asof=ASOF, read=_fake_read(table), now=NIGHT, min_symbols=1,
                        left_out=left_out, **kw)


# ---- S: the switch ---------------------------------------------------------------------------------------

@pytest.mark.parametrize("value, want", [(None, "off"), ("", "off"), ("0", "off"), ("true", "off"), ("on", "off"),
                                         ("2", "off"), ("DRY", "dry"), (" dry ", "dry"), ("1", "on")])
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


def test_S4_dry_changes_no_published_byte_and_says_what_1_would_add(caplog):
    table, door, lake = _world()
    plain, dry = _build(table), _factory(door, lake, "dry")
    with caplog.at_level(logging.WARNING):
        built = _build(table, dry)
    assert built["packs"] == plain["packs"] and built["manifest"] == plain["manifest"]
    rep = dry.runs[0].report["5"]
    assert (rep["left_out"], rep["asked"], rep["taken"], rep["covers"], rep["whole"]) == (7, 7, 3, 2, 1)
    assert rep["refused"] == {"cut": 1, "lake_older": 1, "no_rows": 1, "not_in_lake": 1}
    assert rep["result"] == "dry: nothing is added"
    lines = [r.getMessage() for r in caplog.records if r.getMessage().startswith("[ffseed-left-out] dry")]
    line = next(x for x in lines if " pack=5: " in x)
    assert '"taken": 3' in line and '"not_in_lake": ["NOLK"]' in line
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
    assert e["left_out"] == {"taken": 3, "whole": 1, "names": ["DEEP", "MANY", "THIN"]}
    assert (e["symbols"], e["bars"], e["short"]) == (5, was["bars"] + 1936, was["short"] + 2)
    assert e["skipped"] == was["skipped"] and was["skipped"]["incomplete"] == 7      # what the build itself refused
    assert e["complete"]["reach_last"] == 5 and e["complete"]["share"] == 1.0
    assert e["bytes"] == len(data) and e["sha256"] != was["sha256"]


def test_S6_a_name_silent_on_the_as_of_day_counts_as_quiet_and_does_not_lower_the_share():
    table, door, lake = _world()
    door.rows[("THIN", "5")] = quiet = _days(3, end=DAYS[-3])
    lake["THIN"] = _index(first=quiet[0]["t"])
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
    run = lo.Run(ASOF, "B", {}, how="on", reads=object(), lake=object())        # (`main` still: and W has no rule here)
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
    run = lo.Run(ASOF, "B", {}, how="on", reads=object(), lake=object())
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

def _ctx(lake=None, tf="5", depth=1000):
    return lo.Ctx(ASOF, tf, depth, lake=lo.LakeIndex(lambda: Tree(lake or {})))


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
    assert lake.index("x") == _index() and lake.index("X") == _index() and tree.asked == ["X"]
    assert lake.index("NONE") is None and lake.index("NONE") is None and tree.asked == ["X", "NONE"]      # none: kept too
    assert lake.index("BAD") is None and lake.index("BAD") is None and tree.asked[2:] == ["BAD", "BAD"]   # a failure: not
    with caplog.at_level(logging.WARNING):
        assert lake.index("TEXT") is None                       # the third failure in a row: no more asks in this build
    assert lake.index("NEW") is None and "NEW" not in tree.asked and lake.index("X") == _index() and lake.failed == 3
    assert sum("history lake cannot be read" in r.getMessage() for r in caplog.records) == 1

    def no_credentials():
        raise KeyError("DATA_SYNC_ENDPOINT_URL")
    assert lo.LakeIndex(no_credentials).index("X") is None
    # the newest names alone are kept
    monkeypatch.setattr(lo, "INDEX_MEMO", 2)
    tree = Tree({s: _index() for s in "ABC"})
    lake = lo.LakeIndex(lambda: tree)
    assert [lake.index(s) for s in "ABCBCA"] == [_index()] * 6 and "".join(tree.asked) == "ABCA"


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
    assert m["ext"]["5"]["left_out"] == {"taken": 1, "whole": 1, "names": ["THIN"]} and "left_out" not in m["tfs"]["5"]
    assert on.runs[0].report["ext/5"]["refused"] == {"cut": 1} and on.runs[0].report["5"]["left_out"] == 0
    assert one_writer.packed_symbols(m, "5", _pack_bytes(built), set()) == ["AAA", "BBB", "EEE"]


def test_O3_the_absent_claim_never_names_a_name_a_pack_took():
    table, door, lake = _world()

    def absent(left_out):
        return _build(table, left_out, syms=("AAA", "BBB", "GONE") + OUT,
                      absent=lambda asof, syms: ["THIN", "CUTS", "GONE"])["manifest"]["absent"]["symbols"]
    assert absent(None) == absent(_factory(door, lake, "dry")) == ["CUTS", "GONE", "THIN"]
    assert absent(_factory(door, lake)) == ["CUTS", "GONE"]


def test_O4_the_queued_reads_of_one_source_wait_while_these_are_made():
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
    assert seen == [("held", 0), ("free", 2)]
