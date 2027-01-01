"""ONE SOURCE, stage 1 (api/services/ffseed_served.py): the main device packs carry the rows bars-api serves.

What is pinned here, one rule of the design's containment table a test (each proven able to fail):
  S  the switch: unset or 0 the build is the build as it was, byte for byte; dry changes no published byte; 1 publishes
     the server's rows; only the nightly path passes it
  T  a record is TAKEN only when every check holds; a short, stale, other-basis, unencodable, bar-lacking or
     whole-contradicting answer keeps the worker's record, byte for byte, and is counted; no pack loses a symbol
  D  the daily: the tail joined to the worker's deeper rows by the seam rule; read by its date, once; the version 1
     copy's counts
  R  the reads: the door's own first reads, this module's User-Agent, 5 a second (3 in the overlap window), back-off on
     401 / 429 / 5xx / network, never an answer web gave, never in market hours, a stale-marked answer read twice,
     the read budget
  C  the check before publish reads the FINAL bytes: every replaced record decodes to the rows that were judged, and a
     sample of them is compared with a second answer's rows AS THEY CAME; a difference with an unmoved history_rev
     refuses the pack, but for the as-of volume of a daily
  O  the one writer stands down for a pack published here, so one read in part is not taken; K  a known-wrong bar is
     never taken from the server
"""
import copy
import hashlib
import inspect
import json
import logging
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import pytest

from api.services import ffseed, ffseed_format as fmt, ffseed_served as sv
from tests.test_ffseed import _ALL, _eth_day, _fake_read, _trading_days

REPO = Path(__file__).resolve().parents[1]
_DAILY_FINAL = sv.daily_final                                     # (the real one: the autouse fixture stands in for it)
_RECORD_ROWS = sv._record_rows                                    # (the real one: a test that slows it wraps this)
ASOF = date(2026, 11, 18)
NIGHT = datetime(2026, 11, 19, 4, 0, tzinfo=timezone.utc)        # 23:00 ET: closed, outside the overlap window
DAYS = [d for d in _trading_days(date(2026, 11, 2), 13) if d <= ASOF]
DEPTH = 200                                                       # 5m bars a symbol in these packs (78 a session)


@pytest.fixture(autouse=True)
def _offline(monkeypatch, tmp_path):
    """No test here reaches a vendor, R2 or the door; the switch and its knobs start unset; the worker's volume (where
    a published pack leaves its sidecar) is this test's own folder."""
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    def _no_vendor(session_iso):
        raise RuntimeError("offline in tests")
    monkeypatch.setattr(ffseed, "_massive_split_rows", _no_vendor)
    monkeypatch.setattr(ffseed, "_fmp_cached_splits", lambda sym: [])
    from api.services import data_sync
    monkeypatch.setattr(data_sync, "get_bytes", lambda key: None)

    def _no_door(path):
        raise AssertionError(f"a test reached the real door: {path}")
    monkeypatch.setattr(sv, "_http_get", _no_door)
    # bars-api's daily of the session has been final since long before any read here (its own tests: F)
    monkeypatch.setattr(sv, "daily_final", lambda asof: (None, 0.0))
    monkeypatch.setattr(sv, "_begun_for", None)
    for k in ("FFSEED_SERVED", "FFSEED_SERVED_TFS", "FFSEED_SERVED_BUDGET_S", "FFSEED_SERVED_PACE", "FFSEED_SERVED_BASE",
              "FFSEED_SERVED_PREOPEN_S", "FFSEED_DEPTH_D", "ONE_WRITER_PUBLISH"):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setenv("FFSEED_DEPTH_5", str(DEPTH))


# ---- a stand-in door ------------------------------------------------------------------------------

def _ok(rows, rev=7, stale=False, edge="tier", **more):
    h = {"x-bars-edge": edge, "server-timing": 'bars;desc="%s";dur=5.1, ser;dur=0.2' % ("stale-swr" if stale else "sqlite")}
    if not edge:
        h.pop("x-bars-edge")
    return 200, h, json.dumps({"ticker": "X", "bars": rows, "history_rev": rev, **more}).encode()


class Door:
    """`/api/bars` as a table {(symbol, tf): rows}. Time moves only by `sleep` and by a read's `latency`. `script`: the
    answers of (symbol, tf) in order, before the table's; of a daily asked by its date, (symbol, "D", that date)'s."""

    def __init__(self, at: datetime = NIGHT, latency: float = 0.05):
        self.t, self.m, self.latency = at.timestamp(), 5000.0, latency
        self.rows, self.rev, self.script, self.calls = {}, {}, {}, []

    def now(self):
        return self.t

    def mono(self):
        return self.m

    def sleep(self, s):
        self.t += s
        self.m += s

    def fetch(self, path):
        sym = path.split("/api/bars/")[1].split("?")[0]
        tf = path.split("tf=")[1].split("&")[0]
        to = path.split("&to=")[1].split("&")[0] if "&to=" in path else None
        self.calls.append((round(self.m, 6), sym, tf, path))
        self.sleep(self.latency)
        todo = self.script.get((sym, tf) if to is None else (sym, tf, to))
        if todo:
            r = todo.pop(0)
            if isinstance(r, Exception):
                raise r
            return r
        rows = self.rows.get((sym, tf))
        if rows is not None and to is not None:
            rows = [b for b in rows if b["t"] <= to]
        if not rows:
            return 200, {"x-bars-edge": "tier"}, json.dumps({"ticker": sym, "bars": [], "no_data": True}).encode()
        return _ok(rows, self.rev.get((sym, tf), 7))

    def asked(self, sym=None, tf=None):
        return [c for c in self.calls if (sym is None or c[1] == sym) and (tf is None or c[2] == tf)]


def _factory(door, how="on", **kw):
    """`ffseed.build`'s `served`: a run on `door`, its reads made inside `wait` (no thread)."""
    runs = []

    def served(asof, build, by_tf):
        run = sv.Run(asof, build, by_tf, how=how, order=lambda a, syms: list(syms), splits=lambda s, rows: [],
                     fetch=door.fetch, now=door.now, mono=door.mono, sleep=door.sleep, threads=0, **kw)
        runs.append(run)
        run.start()
        return run
    served.runs = runs
    return served


def _five(mult=1.0, days=DAYS, vol=None, skip=(), step=5):
    """A 5m series (`step`: another timeframe's) as the store serves it (04:00-20:00 ET), prices scaled by `mult`."""
    out = []
    for d in days:
        for b in _eth_day(d, step):
            if b["t"] in skip:
                continue
            out.append({"t": b["t"], "o": round(b["o"] * mult, 4), "h": round(b["h"] * mult, 4),
                        "l": round(b["l"] * mult, 4), "c": round(b["c"] * mult, 4), "v": b["v"] if vol is None else vol})
    return out


def _rth(rows, n=DEPTH):
    return ffseed.select_window(rows, "5", n, int(ASOF.strftime("%Y%m%d")))


def _world(names=("AAA", "BBB", "CCC"), shared=False):
    """The worker's 5m rows of `names`, and a door that answers the same rows with another volume (so every record
    differs from the worker's and is taken unless a test says otherwise).
    `shared` (a many-symbol test): every symbol's series is ONE list of rows, the worker's and the door's. 60 symbols
    of their own rows are 150 MB of dicts a world, and the pytest process's high-water mark is what the pack children
    of tests/test_ffseed_parallel.py report as their own (ru_maxrss is carried across fork / exec): run after these
    tests in one process, that file's 512 MB bound read 775 MB (2026-12-28). A test that shares must not change a row
    in place; replacing a symbol's whole series is fine."""
    mine, theirs = _five(), _five(vol=4321)
    table = {(s, "5"): mine if shared else _five() for s in names}
    door = Door()
    for s in names:
        door.rows[(s, "5")] = theirs if shared else _five(vol=4321)
    return table, door


def _build(table, served=None, tfs=("5",), syms=None, **kw):
    syms = syms or sorted({s for s, _tf in table})
    return ffseed.build(tfs=list(tfs), symbols=syms, asof=ASOF, read=_fake_read(table), now=NIGHT, min_symbols=1,
                        complete=_ALL, served=served, **kw)


def _blob(data, sym):
    e = fmt.read_trailer(data)["symbols"][sym]
    return bytes(data[e[0]:e[0] + e[1]]), e[1:]


def _same_record(a, b, sym):
    return _blob(a, sym) == _blob(b, sym)


# ---- S: the switch -----------------------------------------------------------------------------------

@pytest.mark.parametrize("value, want", [(None, "off"), ("", "off"), ("0", "off"), ("true", "off"), ("on", "off"),
                                         ("2", "off"), ("DRY", "dry"), (" dry ", "dry"), ("1", "on")])
def test_S1_only_the_exact_values_arm_the_switch(monkeypatch, value, want):
    if value is not None:
        monkeypatch.setenv("FFSEED_SERVED", value)
    assert sv.mode() == want


@pytest.mark.parametrize("value", [None, "0"])
def test_S2_unset_or_0_the_build_is_what_it_was_byte_for_byte(monkeypatch, value):
    if value is not None:
        monkeypatch.setenv("FFSEED_SERVED", value)
    table, _door = _world()
    plain = _build(table)
    begun = []
    real = sv.begin
    monkeypatch.setattr(sv, "begin", lambda *a: begun.append(real(*a)) or begun[-1])
    switched = _build(table, served=sv.begin)                   # the nightly path's argument, the switch off
    assert begun == [None]                                      # no run, so no read (the door would have raised)
    assert switched["packs"] == plain["packs"] and switched["manifest"] == plain["manifest"]


def test_S3_only_the_nightly_path_passes_it(monkeypatch):
    """`ffseed.build` alone (the evening D of ffseed_dfirst, the CLI, a measurement) never takes the server's rows."""
    assert inspect.signature(ffseed.build).parameters["served"].default is None
    from api.services import data_sync
    seen = []
    monkeypatch.setattr(sv, "begin", lambda asof, build, by_tf: seen.append((asof, build, by_tf)))
    monkeypatch.setattr(data_sync, "credentials_ok", lambda: True)
    monkeypatch.setattr(data_sync, "put_bytes", lambda k, b, ct: True)
    monkeypatch.setattr(ffseed, "prune", lambda *a: [])
    table, _door = _world()
    table[("AAA", "D")] = [{"t": d.isoformat(), "o": 1.0, "h": 1.0, "l": 1.0, "c": 1.0, "v": 1} for d in DAYS]
    m = ffseed.build_and_publish(tfs=["5", "D"], symbols=["AAA", "BBB", "CCC"], asof=ASOF, read=_fake_read(table),
                                 min_symbols=1, complete=_ALL, now=NIGHT, wm_first=False)
    # asked once, with the build's id and each main pack's symbols
    assert seen == [(ASOF, m["build"], {"5": ["AAA", "BBB", "CCC"], "D": ["AAA", "BBB", "CCC"]})]


def test_S4_dry_changes_no_published_byte_and_says_what_it_would_do(monkeypatch, caplog):
    from api.services import data_sync
    table, door = _world()

    def publish(served):
        puts = []
        monkeypatch.setattr(data_sync, "credentials_ok", lambda: True)
        monkeypatch.setattr(data_sync, "put_bytes", lambda k, b, ct: puts.append((k, hashlib.sha256(b).hexdigest())) or True)
        monkeypatch.setattr(ffseed, "prune", lambda *a: [])
        monkeypatch.setattr(sv, "begin", served)
        ffseed.build_and_publish(tfs=["5"], symbols=["AAA", "BBB", "CCC"], asof=ASOF, read=_fake_read(table),
                                 min_symbols=1, complete=_ALL, now=NIGHT)
        return puts

    plain = publish(lambda *a: None)
    dry = _factory(door, "dry")
    with caplog.at_level(logging.WARNING):
        assert publish(dry) == plain                            # every uploaded object, the manifest included
    rep = dry.runs[0].report["5"]
    assert (rep["symbols"], rep["served"], rep["replaced"], rep["kept"]) == (3, 3, 3, {})
    assert rep["result"] == "dry: would publish" and rep["check"]["same"] == 3 and rep["check"]["differ"] == []
    line = next(r.getMessage() for r in caplog.records if "[ffseed-served] dry tf=5" in r.getMessage())
    assert '"replaced": 3' in line and '"share": 1.0' in line
    assert len(door.asked(tf="5")) == 6                         # every read was made: 3 symbols, and the check's 3
    assert rep["layers"] == {"sqlite": 3}                       # what the server said each answer came from, counted
    assert 0.0 <= rep["step_s"] < 60 and rep["waited_s"] >= 0   # what the step cost the build, beside its reads


def test_S5_on_the_pack_holds_the_servers_rows_and_the_manifest_names_that_pack():
    table, door = _world()
    door.rows[("BBB", "5")] = _five()                           # BBB: the server's rows ARE the worker's
    plain = _build(table)
    on = _factory(door, "on")
    built = _build(table, served=on)
    data, e = built["packs"]["5"], built["manifest"]["tfs"]["5"]
    assert e["sha256"] == hashlib.sha256(data).hexdigest() and e["bytes"] == len(data) and e["symbols"] == 3
    for sym in ("AAA", "CCC"):
        assert fmt.read_served(data, sym) == _rth(door.rows[(sym, "5")])      # bit for bit what the door sent
        assert fmt.read_served(data, sym) != fmt.read_served(plain["packs"]["5"], sym)
    assert _same_record(data, plain["packs"]["5"], "BBB")       # nothing to replace: its record is untouched
    rep = on.runs[0].report["5"]
    assert (rep["equal"], rep["replaced"], rep["result"]) == (1, 2, "published")
    assert rep["bars"] == {"changed": 2 * DEPTH, "added": 0}
    assert {k: v for k, v in built["manifest"].items() if k != "tfs"} == {k: v for k, v in plain["manifest"].items()
                                                                         if k != "tfs"}


def test_S6_the_tfs_knob_narrows_the_packs_and_ignores_a_name_it_does_not_know(monkeypatch):
    assert sv.tfs() == sv.SUPPORTED_TFS
    monkeypatch.setenv("FFSEED_SERVED_TFS", "d, W ,x")
    assert sv.tfs() == ("D",)
    monkeypatch.setenv("FFSEED_SERVED", "1")
    assert sv.begin(ASOF, "B", {"5": ["AAA"]}) is None          # no pack of this build is named: no run, no read
    monkeypatch.setenv("FFSEED_SERVED", "0")
    assert sv.begin(ASOF, "B", {"D": ["AAA"]}) is None


def test_S7_the_flag_ledger_names_the_switch_with_its_values():
    row = json.loads((REPO / "docs/feature_flags.json").read_text(encoding="utf-8"))["knobs"]["FFSEED_SERVED"]
    default, values = sv.SERVED_MODE_FLAGS["FFSEED_SERVED"]
    assert row["values"] == list(values) and default == "0" and row["status"] == "dark" and row["kind"] == "mode"


def test_S8_the_packs_a_build_can_take(monkeypatch):
    """SUPPORTED_TFS is the ceiling whatever a variable says: `begin` makes a run for those packs of the build alone."""
    assert sv.SUPPORTED_TFS == ("1", "5", "15", "30", "60", "D")
    monkeypatch.setattr(sv.Run, "start", lambda self: None)             # (no reader thread, no read)
    monkeypatch.setattr(sv, "_popular", lambda asof, syms: list(syms))
    monkeypatch.setenv("FFSEED_SERVED", "dry")
    monkeypatch.setenv("FFSEED_SERVED_TFS", "1,5,15,30,60,D,W,M")
    by_tf = {tf: ["AAA", "BBB"] for tf in ("1", "5", "15", "30", "60", "D")}
    run = sv.begin(ASOF, "B", by_tf)
    assert run.how == "dry" and run.dry and set(run.tfs) == set(sv.SUPPORTED_TFS) and run.reader.total == 12
    monkeypatch.setenv("FFSEED_SERVED_TFS", "D")                        # the daily pack alone, by variable
    run = sv.begin(ASOF, "B", by_tf)
    assert run.tfs == ("D",) and run.reader.total == 2
    monkeypatch.setenv("FFSEED_SERVED", "1")
    assert sv.begin(ASOF, "B", by_tf).dry is False


# ---- T: taken only when every check holds --------------------------------------------------------------

def _one(door_rows, worker_rows=None, how="on", **kw):
    """A 5m build where AAA is the symbol under test and BBB is always taken. Returns (plain pack, pack, report)."""
    table, door = _world(("AAA", "BBB"))
    if worker_rows is not None:
        table[("AAA", "5")] = worker_rows
    if door_rows is not None:
        door.rows[("AAA", "5")] = door_rows
    else:
        door.rows.pop(("AAA", "5"))
    plain = _build(table)["packs"]["5"]
    f = _factory(door, how, **kw)
    data = _build(table, served=f)["packs"]["5"]
    assert set(fmt.read_trailer(data)["symbols"]) == set(fmt.read_trailer(plain)["symbols"]) == {"AAA", "BBB"}
    assert fmt.read_served(data, "BBB") == _rth(door.rows[("BBB", "5")])     # the other symbol is the server's
    return plain, data, f.runs[0].report["5"]


def _kept(plain, data, rep, why):
    assert rep["kept"] == {why: 1} and rep["names"][why] == ["AAA"], rep
    assert _same_record(plain, data, "AAA")                     # the worker's own record, byte for byte
    assert rep["served"] == 1 and rep["result"] == "published"


def test_T1_a_short_answer_keeps_the_workers_record():
    """The server's rows start later than the worker's and neither holds the full depth."""
    short_days = DAYS[-2:]                                      # 156 regular bars; the worker's record holds 200
    _kept(*_one(_five(vol=4321, days=short_days)), "short")


def test_T2_a_stale_answer_keeps_the_workers_record():
    """The server's newest bar is not the worker's newest bar (its store has not landed the session)."""
    _kept(*_one(_five(vol=4321, days=DAYS[:-1])), "newest")


def test_T3_an_answer_on_another_basis_keeps_the_workers_record_and_half_a_percent_is_the_line():
    _kept(*_one(_five(mult=1.006, vol=4321)), "basis")
    plain, data, rep = _one(_five(mult=1.004, vol=4321))        # inside the tolerance: taken
    assert rep["kept"] == {} and not _same_record(plain, data, "AAA")


def test_T4_an_unencodable_answer_keeps_the_workers_record():
    rows = _five(vol=4321)
    rows[-100] = dict(rows[-100], o=0.123456789012)             # no power-of-ten scale holds it bit for bit
    _kept(*_one(rows), "unencodable")
    rows = _five(vol=4321)
    rows[-100] = dict(rows[-100], h=round(rows[-100]["h"] + 0.00005, 5))   # exact, but past the store's grain (4 dp)
    _kept(*_one(rows), "unencodable")


def test_T5_an_answer_that_lacks_a_bar_the_worker_holds_keeps_the_workers_record():
    """No bar leaves a pack because of this module."""
    gone = _rth(_five())[-50]["t"]
    _kept(*_one(_five(vol=4321, skip={gone})), "lacks_bar")


def test_T6_an_answer_with_an_unapplied_split_keeps_the_workers_record():
    table, door = _world(("AAA", "BBB"))
    plain = _build(table)["packs"]["5"]
    f = _factory(door, "on")
    asked = []

    def served(asof, build, by_tf):
        run = f(asof, build, by_tf)
        run._splits = lambda sym, rows: asked.append(sym) or ([("2026-11-10", 4.0)] if sym == "AAA" else [])
        return run
    data = _build(table, served=served)["packs"]["5"]
    _kept(plain, data, f.runs[0].report["5"], "split")
    assert asked == ["AAA", "BBB"]
    own = sv.Run(ASOF, "B", {"5": []}, how="dry", threads=0, order=lambda a, s: list(s))
    assert own._splits is ffseed.unapplied_splits               # by default: the guard the worker's own rows pass


def test_T7_no_answer_keeps_the_workers_record_and_the_pack_loses_no_symbol():
    _kept(*_one(None), "no_rows")                               # the door answers `no_data`


def test_T8_a_record_named_whole_is_taken_only_where_the_claim_was_proven(monkeypatch):
    """A short record the worker's pass named whole (`rth_whole`, `series_from`): the server's rows may replace it only
    when they start on the same bar; the marks then stay."""
    days = DAYS[-2:]                                            # 156 regular bars: short of the depth
    table = {("AAA", "5"): _five(days=days), ("BBB", "5"): _five(days=days)}
    first = _rth(table[("AAA", "5")])[0]["t"]
    data, stats = ffseed.build_tf("5", ["AAA", "BBB"], ASOF, "B1", read=_fake_read(table), complete=_ALL,
                                  series_whole=lambda s, tf: True, series_from=lambda s, tf, n: first - 600)
    tr = fmt.read_trailer(data)
    assert tr["rth_whole"] == ["AAA", "BBB"] and tr["series_from"] == {"AAA": first - 600, "BBB": first - 600}
    door = Door()
    door.rows[("AAA", "5")] = _five(vol=4321)                   # deeper than the claim: 200 bars from days before
    door.rows[("BBB", "5")] = _five(vol=4321, days=days)        # the same span, other volumes
    run = _factory(door, "on")(ASOF, "B1", {"5": ["AAA", "BBB"]})
    new, st = run.apply("5", data, stats)
    rep = run.report["5"]
    assert rep["kept"] == {"whole_claim": 1} and rep["replaced"] == 1
    assert _same_record(data, new, "AAA")
    assert fmt.read_served(new, "BBB") == _rth(door.rows[("BBB", "5")])
    tr2 = fmt.read_trailer(new)
    assert tr2["rth_whole"] == tr["rth_whole"] and tr2["series_from"] == tr["series_from"]
    assert st["bars"] == stats["bars"] and st["short"] == stats["short"] == 2


def test_T9_a_deeper_answer_grows_an_unclaimed_short_record_and_the_counts_follow():
    days = DAYS[-2:]
    table = {("AAA", "5"): _five(days=days), ("BBB", "5"): _five()}
    door = Door()
    door.rows[("AAA", "5")] = _five(vol=4321)                   # the server holds the days before too
    door.rows[("BBB", "5")] = _five(vol=4321)
    plain = _build(table)
    f = _factory(door, "on")
    built = _build(table, served=f)
    data, e, e0 = built["packs"]["5"], built["manifest"]["tfs"]["5"], plain["manifest"]["tfs"]["5"]
    assert len(fmt.read_served(plain["packs"]["5"], "AAA")) == 156 and len(fmt.read_served(data, "AAA")) == DEPTH
    assert f.runs[0].report["5"]["bars"]["added"] == DEPTH - 156
    assert (e0["bars"], e0["short"]) == (156 + DEPTH, 1) and (e["bars"], e["short"]) == (2 * DEPTH, 0)
    assert e["bars"] == sum(x[2] for x in fmt.read_trailer(data)["symbols"].values())


def test_T12_no_record_ever_gets_shorter_whatever_the_judges_say(monkeypatch):
    """The last guard: were a judge to let a shorter record through, the worker's record still stays."""
    monkeypatch.setattr(sv, "judge_intraday", lambda *a, **k: None)
    gone = _rth(_five())[-50]["t"]
    plain, data, rep = _one(_five(vol=4321, skip={gone}, days=DAYS[-4:]), worker_rows=_five(days=DAYS[-2:]))
    assert rep["kept"] == {} and len(fmt.read_served(data, "AAA")) == DEPTH              # deeper: taken (more bars)
    plain, data, rep = _one(_five(vol=4321, skip={gone}, days=DAYS[-2:]), worker_rows=_five(days=DAYS[-2:]))
    _kept(plain, data, rep, "fewer_bars")                                                # one bar fewer: never


def test_T11_a_pack_of_another_depth_than_the_reads_is_not_taken():
    table, door = _world(("AAA", "BBB"))
    data, stats = ffseed.build_tf("5", ["AAA", "BBB"], ASOF, "B1", depth=150, read=_fake_read(table), complete=_ALL)
    run = _factory(door, "on")(ASOF, "B1", {"5": ["AAA", "BBB"]})          # its reads are cut to FFSEED_DEPTH_5 (200)
    new, st = run.apply("5", data, stats)
    assert new is data and st is stats and run.report["5"]["result"].startswith("not taken: the pack's depth 150")
    assert door.calls == []


def test_T10_the_judges_one_reason_each():
    w = _rth(_five())
    s = _rth(_five(vol=9))
    j = lambda served, claimed=False, splits=None, worker=w: sv.judge_intraday("X", "5", DEPTH, worker, served, claimed, splits)
    assert j(s) is None and j(list(w)) is None
    assert j([]) == "no_rows"
    assert j(s[:-1]) == "newest"
    assert j(s[1:]) == "short"                                  # starts later, and it does not hold the full depth
    assert j(s[:100] + s[101:]) == "lacks_bar"                  # the same span, one bar of the worker's missing
    assert j(s, claimed=True) is None
    older = [dict(s[0], t=s[0]["t"] - 300)] + s
    assert j(older) is None and j(older, claimed=True) == "whole_claim"
    assert j(s[:-1] + [dict(s[-1], c=s[-1]["c"] * 1.0051)]) == "basis"
    assert j(s[:-1] + [dict(s[-1], c=s[-1]["c"] * 1.0049)]) is None
    assert j(s, splits=lambda sym, rows: [("2026-11-10", 2.0)]) == "split"
    # both hold the full depth: the server's window may start later (it holds a bar the worker lacks)...
    w201, s201 = _rth(_five(), DEPTH + 1), _rth(_five(vol=9), DEPTH + 1)
    thin = w201[:100] + w201[101:]                              # the worker's 200 rows lack one interior bar
    assert len(thin) == len(s201[1:]) == DEPTH and j(s201[1:], worker=thin) is None
    # ...but never when it lacks one the worker holds inside that window
    assert j(s201[:150] + s201[151:], worker=w201[1:]) == "lacks_bar"


# ---- D: the daily ------------------------------------------------------------------------------------------

def _daily(n=900, end=ASOF, px=50.0, vol=1000, start_px=None):
    days = []
    d = end
    while len(days) < n:
        if ffseed.is_trading_day(d):
            days.append(d)
        d -= timedelta(days=1)
    out = []
    for i, x in enumerate(reversed(days)):
        p = round(px + i * 0.01, 4)
        out.append({"t": x.isoformat(), "o": p, "h": round(p + 0.5, 4), "l": round(p - 0.5, 4), "c": round(p + 0.25, 4),
                    "v": vol})
    return out


def _d_world(worker, tail, **kw):
    table = {("AAA", "D"): worker, ("BBB", "D"): _daily()}
    door = Door()
    if tail is not None:
        door.rows[("AAA", "D")] = tail
    door.rows[("BBB", "D")] = _daily(vol=2222)[-600:]
    plain = _build(table, tfs=("D",))
    f = _factory(door, "on", **kw)
    built = _build(table, served=f, tfs=("D",))
    return plain, built, f.runs[0].report["D"], door


def test_D1_the_daily_tail_is_joined_to_the_workers_deeper_rows():
    worker = _daily()
    tail = _daily(vol=2222)[-600:]
    plain, built, rep, door = _d_world(worker, tail)
    got = fmt.read_served(built["packs"]["D"], "AAA")
    assert got == worker[:300] + tail                            # the rows older than the tail's first day, then the tail
    assert rep["replaced"] == 2 and rep["bars"] == {"changed": 1200, "added": 0}
    assert door.asked("AAA", "D")[0][3] == "/api/bars/AAA?tf=D&bars=600&to=2026-11-18"
    tr, tr0 = fmt.read_trailer(built["packs"]["D"]), fmt.read_trailer(plain["packs"]["D"])
    assert tr["whole"] is True and tr["partial"] == tr0["partial"]
    assert built["manifest"]["tfs"]["D"]["whole"] == plain["manifest"]["tfs"]["D"]["whole"]


def test_D2_a_seam_that_refuses_or_is_missing_keeps_the_workers_record():
    worker = _daily()
    tail = _daily(vol=2222)[-600:]
    off = [dict(tail[0], c=round(tail[0]["c"] * 1.03, 4))] + tail[1:]           # the closes on the seam day 3% apart
    plain, built, rep, _ = _d_world(worker, off)
    assert rep["kept"] == {"seam": 1} and _same_record(plain["packs"]["D"], built["packs"]["D"], "AAA")
    holed = worker[:300] + worker[301:]                                         # the worker holds no row on that day
    plain, built, rep, _ = _d_world(holed, tail)
    assert rep["kept"] == {"seam": 1} and _same_record(plain["packs"]["D"], built["packs"]["D"], "AAA")
    ok = [dict(tail[0], c=round(tail[0]["c"] * 1.015, 4))] + tail[1:]           # inside the seam rule's 2%
    plain, built, rep, _ = _d_world(worker, ok)
    assert rep["kept"] == {} and fmt.read_served(built["packs"]["D"], "AAA") == worker[:300] + ok


def test_D3_the_daily_judge_one_reason_each():
    w = _daily(700)
    tail = [dict(b, v=5) for b in w[-600:]]
    assert sv.judge_daily(w, True, tail) == (None, w[:100] + tail)
    assert sv.judge_daily(w, True, [])[0] == "no_rows"
    assert sv.judge_daily(w, True, tail[:-1])[0] == "newest"
    assert sv.judge_daily(w, True, tail[:-1] + [dict(tail[-1], c=tail[-1]["c"] * 1.006)])[0] == "basis"
    assert sv.judge_daily(w, True, tail[:300] + tail[301:])[0] == "lacks_bar"
    young = w[-400:]                                             # the worker's whole record is younger than the tail
    assert sv.judge_daily(young, True, tail)[0] == "whole_claim"                # named whole: the server contradicts it
    assert sv.judge_daily(young, False, tail) == (None, tail)                   # named partial: the deeper tail is taken
    assert sv.judge_daily(young, True, tail[-400:]) == (None, tail[-400:])      # the same first day: no contradiction


def test_D4_a_shallow_daily_pack_is_not_taken(monkeypatch):
    monkeypatch.setenv("FFSEED_DEPTH_D", "350")
    plain, built, rep, door = _d_world(_daily(), _daily(vol=2222)[-600:])
    assert built["packs"] == plain["packs"] and rep["result"].startswith("not taken: a shallow daily pack")


def test_D5_the_version_1_copy_keeps_the_workers_rows_of_a_series_from_before_1970_and_both_counts_are_exact():
    """DUAL-PUBLISH: a `t_base` symbol is built again from the worker's store for the version 1 copy."""
    old = _daily(700, end=date(1971, 6, 30))                    # a series that starts before 1970...
    worker = old + _daily(900)
    tail = [dict(b, v=2222) for b in worker[-600:-1]]           # ...and a server tail that lacks nothing but differs,
    tail = tail[:200] + [dict(tail[200], t="2025-01-01")] + tail[200:] + [dict(worker[-1], v=2222)]
    tail = sorted({b["t"]: b for b in tail}.values(), key=lambda b: b["t"])     # ...and holds one day the worker lacks
    assert "2025-01-01" not in {b["t"] for b in worker}
    plain, built, rep, _ = _d_world(worker, tail)
    m, packs = built["manifest"], built["packs"]
    v2, v1 = packs["v2/D"], packs["D"]
    assert rep["t_base_replaced"] == 1 and fmt.read_trailer(v2)["t_base"] == {"AAA": fmt.T_BASE}
    got = fmt.read_served(v2, "AAA")
    assert got[-len(tail):] == tail and len(got) == len(worker) + 1 and got[0] == worker[0]
    # version 1: AAA exactly as the build without the switch publishes it; BBB the server's in both
    assert _same_record(v1, plain["packs"]["D"], "AAA")
    assert fmt.read_served(v1, "BBB") == fmt.read_served(v2, "BBB") != fmt.read_served(plain["packs"]["D"], "BBB")
    for entry, data in ((m["tfs"]["D"], v1), (m["v2"]["tfs"]["D"], v2)):
        tr = fmt.read_trailer(data)
        assert entry["bars"] == sum(e[2] for e in tr["symbols"].values()) and entry["symbols"] == 2
        assert entry["sha256"] == hashlib.sha256(data).hexdigest()
        assert entry["whole"] == {"partial": len(tr["partial"])}


def test_D6_a_partial_record_takes_a_deeper_tail_and_stays_partial():
    worker = _daily()[-400:]                                     # no deeper than a first-paint read, and unproven
    table = {("AAA", "D"): worker}
    data, stats = ffseed.build_tf("D", ["AAA"], ASOF, "B1", read=_fake_read(table), complete=_ALL,
                                  whole_proof=lambda s: False)
    assert fmt.read_trailer(data)["partial"] == ["AAA"] and stats["partial"] == 1
    door = Door()
    door.rows[("AAA", "D")] = _daily(vol=2222)[-600:]            # the server's tail reaches 200 sessions further back
    run = _factory(door, "on")(ASOF, "B1", {"D": ["AAA"]})
    new, st = run.apply("D", data, stats)
    assert fmt.read_served(new, "AAA") == door.rows[("AAA", "D")] and run.report["D"]["result"] == "published"
    assert fmt.read_trailer(new)["partial"] == ["AAA"] and st["partial"] == 1 and st["bars"] == 600
    assert run.report["D"]["bars"] == {"changed": 400, "added": 200}


def test_D7_the_daily_is_read_by_its_date_one_read_a_record():
    """(2026-12-29) Asked with no date at night, the door answers the stored daily marked stale and has the vendor asked
    behind it: never taken, read again 2 s and 32 s later. Asked by the as-of session's date it answers the same rows
    once, unmarked, and holds no later day."""
    tail = _daily(vol=2222)[-600:]
    table, door = {("AAA", "D"): _daily(), ("BBB", "D"): _daily()}, Door()
    later = dict(tail[-1], t=(ASOF + timedelta(days=1)).isoformat())
    for s in ("AAA", "BBB"):
        door.rows[(s, "D")] = tail + [later]                     # (the next day's row is stored already)
        door.script[(s, "D")] = [_ok(tail, stale=True)] * 3      # what a read with no date is answered
    f = _factory(door, "on")
    built = _build(table, served=f, tfs=("D",))
    run = f.runs[0]
    assert [c[3] for c in door.calls[:2]] == [f"/api/bars/{s}?tf=D&bars=600&to=2026-11-18" for s in ("AAA", "BBB")]
    assert run.reader.made == {"D": 4} and run.reader.n["reread"] == run.reader.n["stale"] == 0, "one read a record, one a check"
    assert run.report["D"]["result"] == "published" and run.report["D"]["layers"] == {"sqlite": 2}
    assert fmt.read_served(built["packs"]["D"], "AAA")[-600:] == tail


# ---- R: the reads --------------------------------------------------------------------------------------------

def _reader(door, jobs, **kw):
    return sv.Reader(jobs, lambda rows, tf: rows, fetch=door.fetch, now=door.now, mono=door.mono, sleep=door.sleep,
                     threads=0, **kw)


def _bars(n=3, t0=1_795_000_200):
    return [{"t": t0 + 300 * i, "o": 10.0, "h": 11.0, "l": 9.5, "c": 10.5, "v": 100 + i} for i in range(n)]


def test_R1_the_reads_are_the_doors_own_first_reads():
    assert sv.url_for("AAPL", "5") == "/api/bars/AAPL?tf=5&bars=1199&rth_rows=1000"
    assert sv.url_for("AAPL", "60") == "/api/bars/AAPL?tf=60&bars=1199&rth_rows=1000"
    assert sv.url_for("BRK.B", "D") == "/api/bars/BRK.B?tf=D&bars=600"
    # by its date: the daily alone (a pack's own read of it; what the chart asks has none)
    assert sv.url_for("BRK.B", "D", to="2026-11-18") == "/api/bars/BRK.B?tf=D&bars=600&to=2026-11-18"
    assert sv.url_for("AAPL", "5", to="2026-11-18") == sv.url_for("AAPL", "5")
    assert sv.url_for("AAPL", "5", 256, to="2026-11-18") == sv.url_for("AAPL", "5", 256)
    assert sv.url_for("AAPL", "5", eth=True, to="2026-11-18") == sv.url_for("AAPL", "5", eth=True)
    assert sv.url_for("A/B C", "D") == "/api/bars/A%2FB%20C?tf=D&bars=600"       # one path segment, whatever the name
    assert sv.DAILY_BARS == ffseed.FIRST_PAINT_READ["D"]
    from api.services import bars_rth_window
    assert sv.RTH_ROWS in bars_rth_window.RTH_ROWS_LADDER and sv.RTH_ROWS >= ffseed.DEFAULT_DEPTH["5"]


def test_R2_a_read_is_a_plain_get_with_this_modules_user_agent_and_no_login(monkeypatch):
    import requests
    monkeypatch.undo()                                          # (the autouse fixture replaced `_http_get`)
    seen = {}

    class Resp:
        status_code, headers, content = 200, {"X-Bars-Edge": "tier"}, b"{}"

    def get(self, url, **kw):
        seen.update(url=url, headers=dict(self.headers), kw=kw, cookies=len(self.cookies))
        return Resp()
    monkeypatch.setattr(requests.Session, "get", get)
    monkeypatch.setattr(sv, "_tls", type(sv._tls)())
    monkeypatch.delenv("FFSEED_SERVED_BASE", raising=False)
    assert sv._http_get("/api/bars/AAPL?tf=D&bars=600") == (200, {"x-bars-edge": "tier"}, b"{}")
    assert seen["url"] == "https://uctintelligence.com/api/bars/AAPL?tf=D&bars=600"
    assert seen["headers"]["User-Agent"] == sv.USER_AGENT and sv.USER_AGENT.startswith("uct-ffseed-served/")
    assert not any(k.lower() in ("cookie", "authorization") for k in seen["headers"]) and seen["cookies"] == 0
    assert seen["kw"]["allow_redirects"] is False and seen["kw"]["timeout"]


def test_R3_five_reads_a_second_three_in_the_overlap_window_and_the_knob_only_slows(monkeypatch):
    def gaps(at, n=12):
        door = Door(at, latency=0.0)
        jobs = [("5", f"S{i}") for i in range(n)]
        for _tf, s in jobs:
            door.rows[(s, "5")] = _bars()
        r = _reader(door, jobs)
        r.wait("5", 1e9)
        times = [c[0] for c in door.calls]
        return [round(b - a, 4) for a, b in zip(times, times[1:])]
    assert set(gaps(NIGHT)) == {0.2}                                            # 5 a second
    assert set(gaps(datetime(2026, 11, 19, 7, 0, tzinfo=timezone.utc))) == {0.3333}   # 3 a second
    assert set(gaps(datetime(2026, 11, 19, 6, 29, tzinfo=timezone.utc), n=4)) == {0.2}
    assert set(gaps(datetime(2026, 11, 19, 8, 30, tzinfo=timezone.utc), n=4)) == {0.2}
    monkeypatch.setenv("FFSEED_SERVED_PACE", "2")
    assert set(gaps(NIGHT)) == {0.5}
    monkeypatch.setenv("FFSEED_SERVED_PACE", "50")                              # never faster than the design's pace
    assert set(gaps(NIGHT)) == {0.2} and sv.pace_cap() == 5.0
    monkeypatch.setenv("FFSEED_SERVED_PACE", "0.01")
    assert set(gaps(NIGHT, n=4)) == {1.0}


@pytest.mark.parametrize("fail, pause", [
    ((401, {"x-bars-edge": "web-breaker"}, b'{"detail":"not signed in"}'), 5.0),   # the edge asked web: try again
    ((403, {"x-bars-edge": "web-hedge"}, b""), 5.0),
    ((429, {"x-bars-edge": "tier", "retry-after": "20"}, b""), 20.0),
    ((429, {"retry-after": "9999"}, b""), 120.0),                               # a Retry-After is honoured, to a cap
    ((503, {"x-bars-edge": "tier", "x-bars-shed": "edge-timeout"}, b'{"error":"transient"}'), 5.0),
    ((502, {}, b"<html>bad gateway</html>"), 5.0),
    (OSError("connection reset"), 5.0),
    ((200, {"x-bars-edge": "tier"}, b"<html>not json</html>"), 5.0),
])
def test_R4_a_failed_read_backs_off_and_is_read_again(fail, pause):
    door = Door(latency=0.0)
    door.rows[("AAA", "5")] = door.rows[("BBB", "5")] = _bars()
    door.script[("AAA", "5")] = [fail]
    r = _reader(door, [("5", "AAA"), ("5", "BBB")])
    r.wait("5", 1e9)
    a = r.answer("5", "AAA")
    assert a.ok and a.rows() == _bars() and r.n["backoff"] == 1
    first, second = door.asked("AAA")
    assert round(second[0] - first[0], 6) == pause                               # ...after the pause, never sooner
    assert [c[1] for c in door.calls] == ["AAA", "AAA", "BBB"]                   # and every other read waited too


def test_R5_a_read_that_keeps_failing_is_given_up_and_its_record_kept():
    door = Door(latency=0.0)
    door.rows[("AAA", "5")] = door.rows[("BBB", "5")] = _bars()
    door.script[("AAA", "5")] = [(503, {}, b"")] * 9
    r = _reader(door, [("5", "AAA"), ("5", "BBB")])
    r.wait("5", 1e9)
    assert not r.answer("5", "AAA").ok and r.answer("5", "AAA").why == "http"
    assert len(door.asked("AAA")) == sv.ATTEMPTS == 4
    times = [c[0] for c in door.asked("AAA")]
    assert [round(b - a, 6) for a, b in zip(times, times[1:])] == [5.0, 15.0, 45.0]
    assert r.answer("5", "BBB").ok


def test_R6_an_answer_bars_api_did_not_give_is_never_taken():
    """`X-Bars-Edge` other than `tier` is web's store: its rows and its history_rev are another store's."""
    for edge in ("web-hedge", "web-fallback", "web-breaker", ""):
        door = Door(latency=0.0)
        door.script[("AAA", "5")] = [_ok(_bars(), edge=edge)] * 4
        door.rows[("AAA", "5")] = _bars()
        r = _reader(door, [("5", "AAA")])
        r.wait("5", 1e9)
        a = r.answer("5", "AAA")
        assert not a.ok and a.why == "edge" and len(door.calls) == 4, edge
    door = Door(latency=0.0)
    door.script[("AAA", "5")] = [_ok(_bars(), edge="web-hedge")]                 # ...and once the tier answers: taken
    door.rows[("AAA", "5")] = _bars()
    r = _reader(door, [("5", "AAA")])
    r.wait("5", 1e9)
    assert r.answer("5", "AAA").ok


def test_R7_a_ticker_the_edge_never_asks_bars_api_for_is_skipped_without_a_back_off():
    door = Door(latency=0.0)
    door.script[("UCTT", "5")] = [(401, {}, b"")] * 9                            # no X-Bars-Edge stamp at all
    door.rows[("AAA", "5")] = _bars()
    r = _reader(door, [("5", "UCTT"), ("5", "AAA")])
    r.wait("5", 1e9)
    assert r.answer("5", "UCTT").why == "not_public" and len(door.asked("UCTT")) == 2
    assert r.n["backoff"] == 0 and r.n["bare_401"] == 2 and r.answer("5", "AAA").ok


def test_R8_a_symbol_the_server_is_still_fetching_is_kept_at_once():
    door = Door(latency=0.0)
    door.script[("AAA", "5")] = [(503, {"x-bars-edge": "tier", "retry-after": "4"}, b'{"bars":[],"warming":true}')]
    door.rows[("AAA", "5")] = door.rows[("BBB", "5")] = _bars()
    r = _reader(door, [("5", "AAA"), ("5", "BBB")])
    r.wait("5", 1e9)
    assert r.answer("5", "AAA").why == "warming" and len(door.asked("AAA")) == 1 and r.n["backoff"] == 0
    assert round(door.asked("BBB")[0][0] - door.asked("AAA")[0][0], 6) == 0.2    # no pause for anybody
    # a 200 that says it is not an answer (an error, a fetch still running) has no rows to take
    for more in ({"error": "transient"}, {"warming": True}, {"no_data": True}):
        door = Door(latency=0.0)
        door.script[("AAA", "5")] = [_ok(_bars(), **more)]
        r = _reader(door, [("5", "AAA")])
        r.wait("5", 1e9)
        assert r.answer("5", "AAA").why == "no_rows" and len(door.calls) == 1, more


def test_R9_a_burst_of_failing_reads_halves_the_pace_and_the_third_burst_ends_the_reads():
    door = Door(latency=0.0)
    jobs = [("5", f"S{i:02d}") for i in range(40)]
    for _tf, s in jobs:
        door.rows[(s, "5")] = _bars()
    for _tf, s in jobs[:6]:
        door.script[(s, "5")] = [(503, {}, b"")]                                 # six reads fail once each
    r = _reader(door, jobs)
    assert r.pace() == 5.0
    r.wait("5", 1e9)
    assert r.n["bursts"] == 1 and r.pace() == 2.5 and r.stopped is None
    assert all(r.answer("5", s).ok for _tf, s in jobs)
    sixth = door.asked("S05")
    assert round(sixth[1][0] - sixth[0][0], 6) == 120.0                           # the burst rests every read
    late = [c[0] for c in door.calls[-5:]]
    assert {round(b - a, 6) for a, b in zip(late, late[1:])} == {0.4}             # ...and the pace is halved after it
    # one symbol the server cannot answer is ONE failing read, however often it is tried
    door = Door(latency=0.0)
    door.script[("BAD1", "5")] = [(500, {}, b"")] * 9
    door.script[("BAD2", "5")] = [(500, {}, b"")] * 9
    r = _reader(door, [("5", "BAD1"), ("5", "BAD2")])
    r.wait("5", 1e9)
    assert r.n["backoff"] == 8 and r.n["bursts"] == 0 and r.pace() == 5.0
    # a door that stays down: the third burst ends the reads, and what was not read says why
    door = Door(latency=0.0)
    jobs = [("5", f"S{i:02d}") for i in range(60)]
    for _tf, s in jobs:
        door.script[(s, "5")] = [(503, {}, b"")] * 9
    r = _reader(door, jobs)
    r.wait("5", 1e9)
    assert r.stopped == "door_failing" and r.n["bursts"] == 3
    assert len({c[1] for c in door.calls}) == 18 and r.answer("5", "S59") is None
    assert r.left("5") > 0 and r.wait("5", 1e9) == 0.0                           # ...and nothing is read after it


def test_R10_a_slow_answer_rests_every_read():
    door = Door(latency=0.0)
    jobs = [("5", s) for s in ("A", "B", "C", "D", "E")]
    for _tf, s in jobs:
        door.rows[(s, "5")] = _bars()

    def slow(path):
        door.calls.append((round(door.m, 6), path.split("/api/bars/")[1].split("?")[0], "5", path))
        door.sleep(2.6 if path.split("/api/bars/")[1][0] in "AC" else 0.05)
        return _ok(_bars())
    r = sv.Reader(jobs, lambda rows, tf: rows, fetch=slow, now=door.now, mono=door.mono, sleep=door.sleep, threads=0)
    r.wait("5", 1e9)
    t = {c[1]: c[0] for c in door.calls}
    assert round(t["B"] - t["A"], 6) == 2.6 + 30.0                                # 30 s after a read over 2 s
    assert round(t["D"] - t["C"], 6) == 2.6 + 120.0                               # 120 s: the second inside 3 minutes
    assert round(t["E"] - t["D"], 6) == 0.2 and r.n["slow"] == 2


@pytest.mark.parametrize("value, layer, secs, rests", [
    (None, "sd-deadline", 2.6, True), (None, "sqlite", 2.6, True), (None, "fetch", 1.9, False),   # unset: every answer over 2 s
    ("5", "sd-deadline", 2.6, False), ("5", "sd-deadline", 5.1, True),
    ("5", "sqlite", 2.6, True), ("5", "mem", 2.6, True), ("5", "", 2.6, True),                    # its own, or none named
    ("60", "fetch", 9.9, False), ("60", "fetch", 10.1, True),                                     # 10 s at most
    ("1", "fetch", 1.9, False), ("1", "fetch", 2.6, True),                                        # ...and never under 2
    ("nonsense", "fetch", 2.6, True), ("nan", "fetch", 2.6, True), ("inf", "fetch", 2.6, True)])
def test_R10b_the_setting_says_when_an_answer_that_waited_for_the_vendor_rests_the_reads(monkeypatch, value, layer, secs, rests):
    monkeypatch.delenv("FFSEED_SERVED_VENDOR_SLOW_S", raising=False)
    if value is not None:
        monkeypatch.setenv("FFSEED_SERVED_VENDOR_SLOW_S", value)
    door = Door(latency=0.0)

    def fetch(path):
        door.calls.append(door.m)
        door.sleep(secs)
        status, headers, body = _ok(_bars())
        return status, {**headers, "server-timing": f'bars;desc="{layer}";dur=9' if layer else ""}, body
    r = sv.Reader([("5", "A"), ("5", "B")], lambda rows, tf: rows, fetch=fetch, now=door.now, mono=door.mono,
                  sleep=door.sleep, threads=0)
    r.wait("5", 1e9)
    assert door.calls[1] - door.calls[0] == pytest.approx(secs + (30.0 if rests else 0.0)) and r.n["slow"] == 2 * rests


@pytest.mark.parametrize("at, open_", [
    (datetime(2026, 11, 18, 14, 30, tzinfo=timezone.utc), True),      # Wednesday 14:30Z: the open
    (datetime(2026, 11, 18, 20, 59, tzinfo=timezone.utc), True),
    (datetime(2026, 11, 18, 21, 0, tzinfo=timezone.utc), False),
    (datetime(2026, 11, 18, 14, 29, tzinfo=timezone.utc), False),
    (datetime(2026, 11, 21, 16, 0, tzinfo=timezone.utc), False),      # a Saturday
    (datetime(2026, 11, 26, 16, 0, tzinfo=timezone.utc), True),       # Thanksgiving, a weekday: the programme's rule
    (datetime(2026, 7, 15, 13, 45, tzinfo=timezone.utc), True),       # summer: the session opens at 13:30Z
    (datetime(2026, 7, 15, 13, 29, tzinfo=timezone.utc), False),
    (datetime(2026, 7, 15, 20, 30, tzinfo=timezone.utc), True),
])
def test_R11_market_hours(at, open_):
    assert sv.in_market_hours(at) is open_


def test_R12_no_read_is_made_in_market_hours_and_every_record_keeps_the_workers():
    table, door = _world()
    door.t = datetime(2026, 11, 19, 15, 0, tzinfo=timezone.utc).timestamp()
    plain = _build(table)
    f = _factory(door, "on")
    built = _build(table, served=f)
    assert door.calls == [] and built["packs"] == plain["packs"] and built["manifest"] == plain["manifest"]
    assert f.runs[0].report["5"]["kept"] == {"market_hours": 3} and f.runs[0].reader.stopped == "market_hours"
    # ...and the reads end the moment the session opens
    door = Door(datetime(2026, 11, 19, 14, 29, 59, tzinfo=timezone.utc), latency=0.0)
    jobs = [("5", f"S{i}") for i in range(20)]
    for _tf, s in jobs:
        door.rows[(s, "5")] = _bars()
    r = _reader(door, jobs)
    r.wait("5", 1e9)
    assert r.stopped == "market_hours" and r.answer("5", "S19") is None
    assert [round(c[0] - 5000.0, 4) for c in door.calls] == [0.0, 0.2, 0.4, 0.6, 0.8]   # none at 14:30:00Z or after


def test_R13_a_stale_marked_answer_is_never_taken_it_is_read_again_until_one_is_not():
    """(review M1) Behind a stale-marked answer bars-api is refreshing the series and may rewrite its newest bars."""
    table, door = _world(("AAA", "BBB"))
    first, second = _five(vol=1111), _five(vol=2222)
    door.script[("AAA", "5")] = [_ok(first, stale=True), _ok(second)]
    door.rows[("AAA", "5")] = second
    f = _factory(door, "on")
    data = _build(table, served=f)["packs"]["5"]
    assert fmt.read_served(data, "AAA") == _rth(second) != _rth(first)
    a1, a2 = door.asked("AAA")[:2]
    assert a2[0] - a1[0] >= 2.0                                                  # 2 s later, never sooner
    assert len(door.asked("BBB")) == 2                                           # unmarked: one read, and the check's
    assert f.runs[0].reader.n["reread"] == 1 and f.runs[0].reader.n["stale"] == 0
    assert f.runs[0].report["5"]["layers"] == {"sqlite": 2, "stale-swr": 1}      # (counted when the pack was judged)
    # the second answer still marked: once more, 30 s later, and that one is used
    table, door = _world(("AAA", "BBB"))
    third = _five(vol=3333)
    door.script[("AAA", "5")] = [_ok(first, stale=True), _ok(second, stale=True), _ok(third)]
    door.rows[("AAA", "5")] = third
    f = _factory(door, "on")
    data = _build(table, served=f)["packs"]["5"]
    assert fmt.read_served(data, "AAA") == _rth(third)
    a1, a2, a3 = door.asked("AAA")[:3]
    assert a2[0] - a1[0] >= 2.0 and a3[0] - a2[0] >= 30.0 and f.runs[0].reader.n["reread"] == 2
    # the third still marked: the record keeps the worker's, counted, and the pack loses nothing
    table, door = _world(("AAA", "BBB"))
    door.script[("AAA", "5")] = [_ok(first, stale=True), _ok(second, stale=True), _ok(third, stale=True)]
    plain = _build(table)["packs"]["5"]
    f = _factory(door, "on")
    data = _build(table, served=f)["packs"]["5"]
    _kept(plain, data, f.runs[0].report["5"], "stale")
    assert len(door.asked("AAA")) == 3 and f.runs[0].reader.n["stale"] == 1
    # a re-read that failed is not replaced by the stale answer before it
    door = Door(latency=0.0)
    door.script[("AAA", "5")] = [_ok(_bars(), stale=True)] + [(503, {}, b"")] * 9
    r = _reader(door, [("5", "AAA")])
    r.wait("5", 1e9)
    assert r.answer("5", "AAA").why == "http"
    # ...and a stale-marked answer that arrives after the reads have stopped is not one either
    r = _reader(Door(latency=0.0), [("5", "AAA")])
    _status, headers, body = _ok(_bars(), stale=True)
    r.stop("closed")
    r._finish(("5", "AAA", 0, sv.FULL), r._parse(body, headers, "5"))
    assert r.answer("5", "AAA").why == "stale" and r._later == []


def test_R14_what_is_not_read_inside_the_budget_keeps_the_workers_record():
    names = [f"S{i:02d}" for i in range(12)]
    table, door = _world(names)
    door.latency = 1.0                                                           # a slow night: one read a second
    plain = _build(table)["packs"]["5"]
    f = _factory(door, "on", budget=5.0)
    data = _build(table, served=f)["packs"]["5"]
    rep = f.runs[0].report["5"]
    assert 5.0 <= rep["waited_s"] <= 6.0 and rep["kept"] == {"unread": rep["unread"]} and 6 <= rep["unread"] <= 8
    read = [s for s in names if not _same_record(plain, data, s)]
    assert read == names[:len(read)] and len(read) == 12 - rep["unread"]         # in order; the rest untouched
    assert set(fmt.read_trailer(data)["symbols"]) == set(names)
    # a spent budget is not waited again by the next pack
    run = f.runs[0]
    t0 = door.mono()
    assert run.reader.wait("5", run._budget_left) == 0.0 and door.mono() == t0 and run._budget_left == 0.0


def test_R15_the_packs_are_read_where_the_most_bars_differ_first_whatever_order_the_build_takes_them_in():
    assert sorted(sv.READ_ORDER) == sorted(sv.SUPPORTED_TFS) and sv.READ_ORDER[:3] == ("60", "D", "30")
    door = Door(latency=0.0)
    by_tf = {tf: [f"B{tf}", f"A{tf}"] for tf in ("1", "5", "15", "30", "60", "D")}       # the build's order
    run = sv.Run(ASOF, "B", by_tf, how="dry", order=lambda a, s: sorted(s),
                 fetch=door.fetch, now=door.now, mono=door.mono, sleep=door.sleep, threads=0)
    # (the daily first: FFSEED_SERVED_ORDER's default, `sv.ORDER`; then the intraday packs where the most bars differ)
    assert run.reader.eta("D") == 2 / 5 and run.reader.eta("60") == 4 / 5       # (one GET a record, the daily's too)
    assert run.reader.eta("1") == 12 / 5 and run.reader.eta("W") == 0.0
    run.reader.wait("1", 1e9)
    assert [(c[2], c[1]) for c in door.calls] == [(tf, s) for tf in ("D", "60", "30", "15", "5", "1")
                                                  for s in (f"A{tf}", f"B{tf}")]
    assert run.reader.eta("1") == 0.0


def test_R17_the_budget_is_kept_for_the_pack_whose_reads_can_still_land():
    """The build takes the 5m pack first; its reads are queued behind the daily's and cannot land inside the budget, so
    the build does not wait there at all, and the wait is spent at the daily pack."""
    names = [f"S{i:02d}" for i in range(10)]
    table, door = _world(names)
    for s in names:
        table[(s, "D")] = _daily()
        door.rows[(s, "D")] = _daily(vol=2222)[-600:]
    door.latency = 1.0
    plain = _build(table, tfs=("5", "D"))
    f = _factory(door, "on", budget=3.0)
    built = _build(table, served=f, tfs=("5", "D"))
    five, daily = f.runs[0].report["5"], f.runs[0].report["D"]
    assert five["waited_s"] == 0.0 and five["kept"] == {"unread": 10} and five["not_waited"].startswith("its reads need about 4 s")
    assert built["packs"]["5"] == plain["packs"]["5"]
    assert 3.0 <= daily["waited_s"] <= 4.0 and "not_waited" not in daily and daily["replaced"] == 3
    assert daily["kept"] == {"unread": 7}


def test_R16_the_reader_thread_serves_the_same_answers():
    """The real mode: threads read in the background, `wait` only waits."""
    door = Door(latency=0.0)
    jobs = [("5", f"S{i}") for i in range(8)]
    for _tf, s in jobs:
        door.rows[(s, "5")] = _bars()
    import threading
    lock = threading.Lock()

    def fetch(path):
        with lock:
            return door.fetch(path)
    r = sv.Reader(jobs, lambda rows, tf: rows, fetch=fetch, now=door.now, threads=3)
    r._free_at = r._pause_until = 0.0
    r.start()
    waited = r.wait("5", 10.0)
    assert r.left("5") == 0 and waited < 10.0 and all(r.answer("5", s).ok for _tf, s in jobs)
    assert sorted(c[1] for c in door.calls) == sorted(s for _tf, s in jobs)
    r.stop()
    # ...and never longer than the budget: 20 reads at 5 a second need 4 s, the build waits 0.3 s
    door = Door(latency=0.0)
    jobs = [("5", f"S{i}") for i in range(20)]
    r = sv.Reader(jobs, lambda rows, tf: rows, fetch=fetch, now=door.now, threads=2)
    r.start()
    waited = r.wait("5", 0.3)
    assert 0.25 <= waited < 2.0 and r.left("5") > 0
    r.stop()


# ---- C: the check before publish ---------------------------------------------------------------------------

def test_C1_a_second_read_that_differs_with_an_unmoved_history_rev_refuses_the_pack(caplog):
    table, door = _world()
    plain = _build(table)
    changed = _five(vol=9999)
    door.script[("BBB", "5")] = [_ok(door.rows[("BBB", "5")], rev=7), _ok(changed, rev=7)]
    f = _factory(door, "on")
    with caplog.at_level(logging.WARNING):
        built = _build(table, served=f)
    assert built["packs"] == plain["packs"] and built["manifest"] == plain["manifest"]   # the worker's own pack
    rep = f.runs[0].report["5"]
    assert rep["check"]["differ"] == ["BBB"] and rep["result"].startswith("REFUSED: 1 of 3 sampled records differ")
    errors = [r for r in caplog.records if r.levelno == logging.ERROR and "[ffseed-served]" in r.getMessage()]
    assert len(errors) == 1 and "REFUSED" in errors[0].getMessage() and "BBB" in errors[0].getMessage()


def test_C2_a_series_the_server_rewrote_between_the_reads_is_counted_not_refused():
    table, door = _world()
    door.script[("BBB", "5")] = [_ok(door.rows[("BBB", "5")], rev=7), _ok(_five(vol=9999), rev=8)]
    f = _factory(door, "on")
    data = _build(table, served=f)["packs"]["5"]
    rep = f.runs[0].report["5"]
    assert rep["check"] == {"sample": 3, "of": 3, "same": 2, "moved": 1, "unread": 0, "differ": [],
                            "secs": rep["check"]["secs"]}
    assert rep["result"] == "published" and fmt.read_served(data, "BBB") == _rth(door.rows[("BBB", "5")])
    # a moved history_rev with the SAME rows is the same record
    table, door = _world()
    door.script[("BBB", "5")] = [_ok(door.rows[("BBB", "5")], rev=7), _ok(door.rows[("BBB", "5")], rev=8)]
    f = _factory(door, "on")
    _build(table, served=f)
    assert f.runs[0].report["5"]["check"]["same"] == 3
    # an answer that states no history_rev cannot prove a rewrite: a difference refuses
    table, door = _world()
    door.script[("BBB", "5")] = [_ok(door.rows[("BBB", "5")], rev=None), _ok(_five(vol=9999), rev=8)]
    f = _factory(door, "on")
    _build(table, served=f)
    assert f.runs[0].report["5"]["result"].startswith("REFUSED")


def test_C3_every_replaced_record_is_decoded_from_the_final_bytes(monkeypatch):
    """A pack that is not what was judged (a fault between the judge and the bytes) is caught for EVERY replaced record,
    with no read: here 1 of 60, which a sample of 40 would have missed one time in three."""
    names = [f"S{i:02d}" for i in range(60)]
    table, door = _world(names, shared=True)
    plain = _build(table)
    real = fmt.splice

    def faulty(pack, donor, symbols):
        other = fmt.PackBuilder("5", asof=ASOF.isoformat(), build=fmt.read_trailer(pack)["build"], depth=DEPTH)
        other.add_served("S41", _rth(_five(vol=31337)))          # S41's record is not the rows the door answered
        return real(real(pack, donor, symbols), other.finish(), ["S41"])
    monkeypatch.setattr(sv.fmt, "splice", faulty)
    monkeypatch.setattr(sv, "CHECK_SAMPLE", 0)                   # no second read at all: part a alone must see it
    f = _factory(door, "on")
    built = _build(table, served=f)
    rep = f.runs[0].report["5"]
    assert rep["result"] == "REFUSED: S41: the record in the final bytes does not decode to the rows that were judged"
    assert rep["check"] == {} and rep["decoded"] == 0 and len(door.calls) == 60
    assert built["packs"] == plain["packs"] and built["manifest"] == plain["manifest"]
    # CONTROL: the honest splice decodes, all 60
    monkeypatch.setattr(sv.fmt, "splice", real)
    f = _factory(door, "on")
    assert _build(table, served=f)["packs"] != plain["packs"] and f.runs[0].report["5"]["decoded"] == 60


def test_C4_the_sample_is_299_replaced_records_seeded_by_the_build_and_the_pack(monkeypatch):
    # the size: the smallest sample that meets a fault in 1% of the replaced records 95 times in 100
    assert sv.CHECK_SAMPLE == 299 and 0.99 ** 299 <= 0.05 < 0.99 ** 298
    monkeypatch.setattr(sv, "CHECK_SAMPLE", 40)
    names = [f"S{i:02d}" for i in range(60)]
    table, door = _world(names, shared=True)
    f = _factory(door, "dry")
    _build(table, served=f)

    def again(d):
        firsts = set()
        out = []
        for c in d.calls:
            if c[1] in firsts:
                out.append(c[1])
            firsts.add(c[1])
        return out
    sample = again(door)
    assert len(sample) == len(set(sample)) == 40 and f.runs[0].report["5"]["check"]["same"] == 40
    assert f.runs[0].report["5"]["check"]["of"] == 60
    table2, door2 = _world(names, shared=True)
    _build(table2, served=_factory(door2, "dry"))
    assert again(door2) == sample                                                # the same build: the same symbols
    run = sv.Run(ASOF, "ANOTHER", {"5": names}, how="dry", fetch=door.fetch, now=door.now, mono=door.mono,
                 sleep=door.sleep, threads=0, order=lambda a, s: list(s), splits=lambda s, r: [])
    data, stats = _build(table)["packs"]["5"], {"bars": 0, "short": 0}
    n0 = len(door.calls)
    run.apply("5", data, stats)
    other = again(door)[len(sample):]
    assert len(door.calls) - n0 == 100 and set(other[-40:]) != set(sample)       # another build: another sample
    # every replaced record when there are fewer than the sample
    monkeypatch.setattr(sv, "CHECK_SAMPLE", 299)
    table3, door3 = _world(names, shared=True)
    f = _factory(door3, "dry")
    _build(table3, served=f)
    assert f.runs[0].report["5"]["check"]["sample"] == 60 and sorted(again(door3)) == names


def test_C4b_the_sample_is_drawn_from_the_replaced_records_alone():
    """A record equal to the server's is the worker's own bytes: reading it again finds nothing. 9 of 12 are equal
    here; the three replaced ones are the whole sample."""
    names = [f"S{i:02d}" for i in range(12)]
    table, door = _world(names)
    for s in names[:9]:
        door.rows[(s, "5")] = _five()
    f = _factory(door, "on")
    _build(table, served=f)
    rep = f.runs[0].report["5"]
    assert (rep["equal"], rep["replaced"], rep["check"]["sample"], rep["check"]["of"], rep["check"]["same"]) == (9, 3, 3, 3, 3)
    assert [len(door.asked(s)) for s in names] == [1] * 9 + [2] * 3


def test_C5_a_check_that_could_not_be_made_or_reads_that_went_stale_refuse_the_pack(monkeypatch):
    monkeypatch.setattr(sv, "CHECK_MAX_S", 1e9)                                  # (its own test below)
    names = [f"S{i:02d}" for i in range(8)]
    table, door = _world(names)
    plain = _build(table)["packs"]["5"]
    for s in names[:3]:                                                          # 3 of 8 cannot be read again (> 25%)
        door.script[(s, "5")] = [_ok(door.rows[(s, "5")])] + [(503, {}, b"")] * 9
    f = _factory(door, "on")
    assert _build(table, served=f)["packs"]["5"] == plain
    assert f.runs[0].report["5"]["result"].startswith("REFUSED: the check could not be made: 3 of 8")
    table, door = _world(names)
    for s in names[:2]:                                                          # 2 of 8: the check stands
        door.script[(s, "5")] = [_ok(door.rows[(s, "5")])] + [(503, {}, b"")] * 9
    f = _factory(door, "on")
    assert _build(table, served=f)["packs"]["5"] != plain and f.runs[0].report["5"]["check"]["unread"] == 2
    table, door = _world(names)
    for s in names[:5]:                                                          # 5 of 8 rewritten meanwhile (> half)
        door.script[(s, "5")] = [_ok(door.rows[(s, "5")], rev=7), _ok(_five(vol=9999), rev=8)]
    f = _factory(door, "on")
    assert _build(table, served=f)["packs"]["5"] == plain
    assert "rewritten on the server between the two reads" in f.runs[0].report["5"]["result"]


def test_C5b_the_check_has_a_time_limit_and_what_it_did_not_reach_counts_as_unread(monkeypatch):
    names = [f"S{i:02d}" for i in range(8)]
    table, door = _world(names)
    plain = _build(table)["packs"]["5"]
    monkeypatch.setattr(sv, "CHECK_MAX_S", 0.5)                                  # 5 reads a second: 3 fit, 5 do not
    f = _factory(door, "on")
    assert _build(table, served=f)["packs"]["5"] == plain
    rep = f.runs[0].report["5"]
    assert rep["check"]["same"] + rep["check"]["unread"] == 8 and rep["check"]["unread"] >= 4
    assert rep["result"].startswith("REFUSED: the check could not be made")


def _daily_world(names):
    tail = _daily(vol=2222)[-600:]
    door = Door()
    for s in names:
        door.rows[(s, "D")] = tail
    return {(s, "D"): _daily() for s in names}, door, tail


def test_C13_the_dailys_check_asks_its_first_records_as_the_chart_does_and_the_others_by_their_date(monkeypatch):
    """The records are read by their date, so a part of the check asks what a member's chart asks: an answer with no date
    that says something else refuses the pack. Only a part: each such read may cost bars-api a vendor call."""
    assert sv.CHECK_LIVE == 30
    monkeypatch.setattr(sv, "CHECK_LIVE", 3)
    names = [f"S{i}" for i in range(8)]
    table, door, tail = _daily_world(names)
    f = _factory(door, "on")
    _build(table, served=f, tfs=("D",))
    assert ["&to=" in c[3] for c in door.calls] == [True] * 8 + [False] * 3 + [True] * 5
    assert f.runs[0].report["D"]["check"]["same"] == 8 and f.runs[0].report["D"]["result"] == "published"
    # the chart is served another close than the dated answers say: seen by the three alone, and the pack is refused
    table, door, tail = _daily_world(names)
    plain = _build(table, tfs=("D",))["packs"]["D"]
    for s in names:
        door.script[(s, "D")] = [_ok(tail[:-1] + [dict(tail[-1], c=round(tail[-1]["c"] + 0.01, 4))])]
    f = _factory(door, "on")
    assert _build(table, served=f, tfs=("D",))["packs"]["D"] == plain
    assert f.runs[0].report["D"]["result"].startswith("REFUSED: 3 of 8 sampled records differ")
    # a stale-marked answer to one of them that differs is read once more, with no date again
    table, door, tail = _daily_world(["AAA"])
    old = [dict(b, v=1) for b in tail]
    door.script[("AAA", "D")] = [_ok(old, stale=True), _ok(tail)]
    f = _factory(door, "on")
    _build(table, served=f, tfs=("D",))
    assert ["&to=" in c[3] for c in door.calls] == [True, False, False] and f.runs[0].report["D"]["result"] == "published"
    # an intraday pack's check asks what it read, as ever
    table, door = _world()
    _build(table, served=_factory(door, "on"))
    assert len({c[3] for c in door.calls}) == 3 and len(door.calls) == 6


@pytest.mark.parametrize("live", [30, 0])
@pytest.mark.parametrize("change, moved", [
    ({"v": 2230}, True), ({"v": 2214}, True),                    # the as-of volume, by under half a percent
    ({"v": 2236}, False), ({"v": 2208}, False), ({"v": 0}, False),
    ({"c": 0.01}, False), ({"v": 2230, "h": 0.01}, False)])      # a price, alone or beside it
def test_C14_the_as_of_volume_of_a_daily_may_move_between_the_two_reads_and_nothing_else(monkeypatch, live, change, moved):
    """Measured 2026-12-29: 5 of 100 daily series moved between two reads four hours apart, each in its as-of volume
    alone, by 1 to 156 shares, with no revision to say so. One such record in the sample refused the whole daily."""
    monkeypatch.setattr(sv, "CHECK_LIVE", live)
    table, door, tail = _daily_world(["AAA", "BBB"])
    plain = _build(table, tfs=("D",))["packs"]["D"]
    last = dict(tail[-1], **{k: v if k == "v" else round(tail[-1][k] + v, 4) for k, v in change.items()})
    if live:
        door.script[("AAA", "D")] = [_ok(tail[:-1] + [last])]
    else:
        door.script[("AAA", "D", ASOF.isoformat())] = [_ok(tail), _ok(tail[:-1] + [last])]
    f = _factory(door, "on")
    data = _build(table, served=f, tfs=("D",))["packs"]["D"]
    rep = f.runs[0].report["D"]
    if moved:
        assert (rep["check"]["same"], rep["check"]["moved"], rep["check"]["asof_volume"]) == (1, 1, 1)
        assert rep["result"] == "published" and fmt.read_served(data, "AAA")[-600:] == tail, "the record is the first answer"
    else:
        assert rep["result"].startswith("REFUSED: 1 of 2 sampled records differ") and data == plain
        assert "asof_volume" not in rep["check"]


def test_C14b_an_older_volume_or_an_intraday_one_still_refuses():
    table, door, tail = _daily_world(["AAA", "BBB"])
    door.script[("AAA", "D")] = [_ok(tail[:-2] + [dict(tail[-2], v=2223), tail[-1]])]          # the day before, by one share
    f = _factory(door, "on")
    _build(table, served=f, tfs=("D",))
    assert f.runs[0].report["D"]["result"].startswith("REFUSED: 1 of 2 sampled records differ")
    table, door = _world()
    rows = door.rows[("AAA", "5")]
    newest = _rth(rows)[-1]["t"]
    door.script[("AAA", "5")] = [_ok(rows), _ok([dict(b, v=b["v"] + 1) if b["t"] == newest else b for b in rows])]
    f = _factory(door, "on")
    _build(table, served=f)
    assert f.runs[0].report["5"]["result"].startswith("REFUSED: 1 of 3 sampled records differ")
    # ...nor where the answer holds no extended bar, so that the volume is all the record and the answer differ in
    table, door = _world()
    rows = door.rows[("AAA", "5")] = _rth(rows)
    moved = [*rows[:-1], dict(rows[-1], v=rows[-1]["v"] + 1)]
    door.script[("AAA", "5")] = [_ok(rows), _ok(moved)]
    f = _factory(door, "on")
    _build(table, served=f)
    assert f.runs[0].report["5"]["result"].startswith("REFUSED: 1 of 3 sampled records differ")
    # the rule itself: the record against rows that name other days, or none
    assert sv.asof_volume_moved(tail, [*tail[:-1], dict(tail[-1], v=2223)])
    for raw in ([], tail, tail[:-1], [None, "x"], [*tail[:-1], dict(tail[-1], v="many")], [*tail[:-1], dict(tail[-1], v=None)]):
        assert not sv.asof_volume_moved(tail, raw)
    assert not sv.asof_volume_moved([], tail)


def test_C6_only_the_taken_records_may_change():
    table, door = _world()
    plain = _build(table)["packs"]["5"]
    new = _build(table, served=_factory(door, "on"))["packs"]["5"]
    assert sv.shape_fault(plain, new, ["AAA", "BBB", "CCC"]) is None
    assert sv.shape_fault(plain, new, ["AAA", "BBB"]) == "CCC: a record not taken changed"
    pb = fmt.PackBuilder("5", asof=ASOF.isoformat(), build=fmt.read_trailer(plain)["build"], depth=DEPTH)
    pb.add_served("AAA", _rth(_five(vol=5)))
    assert sv.shape_fault(plain, pb.finish(), ["AAA"]) == "the symbols changed"
    pb.add_served("BBB", _rth(_five()))
    pb.add_served("CCC", _rth(_five()))
    pb.mark_rth_whole("BBB")
    assert sv.shape_fault(plain, pb.finish(), ["AAA"]) == "the rth_whole marks changed"
    pb = fmt.PackBuilder("5", asof=ASOF.isoformat(), build=fmt.read_trailer(plain)["build"], depth=DEPTH)
    for s in ("AAA", "BBB", "CCC"):
        pb.add_served(s, _rth(_five())[:-1] if s == "AAA" else _rth(_five()))
    assert "the newest bar" in sv.shape_fault(plain, pb.finish(), ["AAA"])


def test_C7_the_step_never_costs_a_build_its_pack(monkeypatch, caplog):
    table, door = _world()
    plain = _build(table)

    def boom(*a, **k):
        raise RuntimeError("a fault in the step")
    monkeypatch.setattr(sv, "shape_fault", boom)
    f = _factory(door, "on")
    with caplog.at_level(logging.ERROR):
        built = _build(table, served=f)
    assert built["packs"] == plain["packs"] and built["manifest"] == plain["manifest"]
    assert f.runs[0].report["5"] == {"result": "error: RuntimeError"}
    assert any("the step FAILED" in r.getMessage() for r in caplog.records)
    # ...nor does a run that cannot begin
    def cannot(asof, build, by_tf):
        raise RuntimeError("no run")
    assert _build(table, served=cannot)["packs"] == plain["packs"]


# ---- O: the one writer stands down for a pack published here (review H1 of #6670) --------------------------------

def test_O1_the_manifest_says_which_packs_carry_the_servers_rows_and_the_one_writer_reads_it_there():
    from api.services import one_writer
    table, door = _world()
    door.rows[("BBB", "5")] = _five()                           # BBB: the server's rows ARE the worker's
    e = _build(table, served=_factory(door, "on"))["manifest"]["tfs"]["5"]
    assert e["served"] == {"records": 3, "replaced": 2, "of": 3} and one_writer.stood_down(e)
    # dry, a refused pack, a pack whose every record equals the server's, and no step at all: the worker's own pack
    plain = _build(table)["manifest"]["tfs"]["5"]
    assert "served" not in plain and not one_writer.stood_down(plain)
    assert _build(table, served=_factory(door, "dry"))["manifest"]["tfs"]["5"] == plain
    same = Door()
    for s in ("AAA", "BBB", "CCC"):
        same.rows[(s, "5")] = _five()
    assert _build(table, served=_factory(same, "on"))["manifest"]["tfs"]["5"] == plain
    refused = Door()
    for s in ("AAA", "BBB", "CCC"):
        refused.rows[(s, "5")] = _five(vol=4321)
    refused.script[("BBB", "5")] = [_ok(refused.rows[("BBB", "5")], rev=7), _ok(_five(vol=9999), rev=7)]
    f = _factory(refused, "on")
    assert _build(table, served=f)["manifest"]["tfs"]["5"] == plain and f.runs[0].report["5"]["result"].startswith("REFUSED")


def test_O2_the_version_1_copy_of_a_served_daily_pack_says_so_too():
    """DUAL-PUBLISH: the entry devices and the one writer read at the main key is the version 1 copy."""
    from api.services import one_writer
    worker = _daily(700, end=date(1971, 6, 30)) + _daily(900)   # a series from before 1970: the pack names a `t_base`
    plain, built, rep, _ = _d_world(worker, [dict(b, v=2222) for b in worker[-600:]])
    m = built["manifest"]
    assert rep["t_base_replaced"] == 1 and "v2/D" in built["packs"]
    for e in (m["tfs"]["D"], m["v2"]["tfs"]["D"]):
        assert e["served"] == {"records": 2, "replaced": 2, "of": 2} and one_writer.stood_down(e)
    assert "served" not in plain["manifest"]["tfs"]["D"] and "served" not in plain["manifest"]["v2"]["tfs"]["D"]


def _part_read(names, unread, tf="5"):
    """A world of `names` whose first `unread` symbols the server is still fetching: they stay unread, with no pause."""
    if tf == "5":
        table, door = _world(names, shared=True)
    else:
        table, door, _tail = _daily_world(names)
    warming = (503, {"x-bars-edge": "tier", "retry-after": "4"}, b'{"bars":[],"warming":true}')
    for s in names[:unread]:
        door.script[(s, tf)] = door.script[(s, tf, ASOF.isoformat())] = [warming]
    return table, door


def test_O3_a_pack_with_over_a_tenth_of_its_records_unread_stays_the_workers_whole(monkeypatch, caplog):
    """(review P2 of #6773) One replaced record marks a pack as served, and the one writer then stands down for EVERY symbol
    of it: nothing aligns bars-api to the records that stayed the worker's. So a pack read in part is not taken."""
    from api.services import one_writer as ow
    monkeypatch.setenv("ONE_WRITER_PUBLISH", "1")
    names = [f"S{i:02d}" for i in range(20)]
    table, door = _part_read(names, 3)                           # 3 of 20 unread
    plain = _build(table)
    f = _factory(door, "on")
    with caplog.at_level(logging.WARNING):
        built = _build(table, served=f)
    rep = f.runs[0].report["5"]
    assert rep["result"].startswith("not taken: 3 of 20 records are not read at this pack's turn, over 10% of it")
    assert rep["unread"] == 3 and "replaced" not in rep and built["packs"] == plain["packs"]
    assert built["manifest"] == plain["manifest"] and not ow.stood_down(built["manifest"]["tfs"]["5"]), "no mark"
    stood = set()
    assert ow.packed_symbols(built["manifest"], "5", lambda *_a: built["packs"]["5"], stood) == names and not stood
    assert len(door.calls) == 20, "nothing was taken, so nothing is read again"
    assert any("tf=5" in r.getMessage() and "not taken: 3 of 20" in r.getMessage() for r in caplog.records)
    # a tenth of it unread is taken, the two records the worker's, and marked
    table, door = _part_read(names, 2)
    f = _factory(door, "on")
    built = _build(table, served=f)
    rep = f.runs[0].report["5"]
    assert rep["result"] == "published" and rep["replaced"] == 18 and rep["kept"] == {"warming": 2}
    assert ow.stood_down(built["manifest"]["tfs"]["5"])
    # dry says the same
    table, door = _part_read(names, 3)
    f = _factory(door, "dry")
    _build(table, served=f)
    assert f.runs[0].report["5"]["result"].startswith("not taken: 3 of 20")


def test_O3b_where_no_one_writer_writes_each_record_that_is_in_is_taken(monkeypatch):
    from api.services import one_writer as ow
    assert set(ow.WRITE_TFS) == {"5", "15", "30", "60"}, "never the 1m, never the daily"
    names = [f"S{i:02d}" for i in range(20)]
    table, door = _part_read(names, 12)                          # its switch off: nothing stands down
    f = _factory(door, "on")
    _build(table, served=f)
    assert f.runs[0].report["5"]["result"] == "published" and f.runs[0].report["5"]["replaced"] == 8
    monkeypatch.setenv("ONE_WRITER_PUBLISH", "1")                # the daily: the one writer writes none
    table, door = _part_read(names, 12, tf="D")
    f = _factory(door, "on")
    _build(table, served=f, tfs=("D",))
    assert f.runs[0].report["D"]["result"] == "published" and f.runs[0].report["D"]["replaced"] == 8


# ---- K: a known-wrong bar is never taken from the server (review H3 of #6670) -------------------------------------

def _listed(tmp_path, monkeypatch, **keys):
    from api.services import ffseed_known_wrong as kw
    p = tmp_path / f"known-wrong-{len(list(tmp_path.iterdir()))}.json"
    p.write_text(json.dumps({"fix": {}, "out": {}, **keys}))
    monkeypatch.setattr(kw, "PATH", str(p))
    monkeypatch.delenv("FFSEED_KNOWN_WRONG", raising=False)
    return kw


def test_K1_an_answer_that_holds_a_bar_the_known_wrong_list_names_keeps_the_workers_record(tmp_path, monkeypatch):
    """The list's own entries (`fix` / `served` / `drop` / `out`), compared first: the server's row in its WRONG form."""
    good = _rth(_five())
    t = good[-40]["t"]
    was = next(b for b in good if b["t"] == t)
    wrong = [was["o"], round(was["h"] + 3.0, 4), was["l"], was["c"]]
    right = [was["o"], was["h"], was["l"], was["c"], was["v"]]
    server = [dict(b, h=wrong[1], v=4321) if b["t"] == t else dict(b, v=4321) for b in _five()]
    for key, entry in (("served", [[t, wrong, right]]), ("fix", [[t, wrong, right]]), ("drop", [[t, wrong]]),
                       ("out", [[t, wrong]])):
        _listed(tmp_path, monkeypatch, **{key: {"5": {"AAA": entry}}})
        _kept(*_one(server), "known_wrong")
    # CONTROL: the same list, the server's row NOT in the listed wrong form: taken (the list compares first)
    _listed(tmp_path, monkeypatch, served={"5": {"AAA": [[t, wrong, right]]}})
    plain, data, rep = _one(_five(vol=4321))
    assert rep["kept"] == {} and rep["replaced"] == 2 and fmt.read_served(data, "AAA") == _rth(_five(vol=4321))
    # ...and another timeframe's entry, or another ticker's, says nothing about this record
    _listed(tmp_path, monkeypatch, served={"15": {"AAA": [[t, wrong, right]]}, "5": {"ZZZ": [[t, wrong, right]]}})
    assert _one(server)[2]["kept"] == {}


def test_K2_an_answer_that_holds_a_listed_bad_print_keeps_the_workers_record(tmp_path, monkeypatch):
    good = _rth(_five())
    bar = good[-40]
    minute = bar["t"] + 240                                     # the fifth minute of that 5m bar
    spike = round(bar["h"] + 3.5, 4)
    server = [dict(b, h=spike, v=4321) if b["t"] == bar["t"] else dict(b, v=4321) for b in _five()]
    _listed(tmp_path, monkeypatch, bad_print={"AAA": [[minute, spike, None]]})
    plain, data, rep = _one(server)
    _kept(plain, data, rep, "known_wrong")
    assert rep["bad_prints"] == {"worker": [], "after": []}     # the probe of the pack: no listed print in it
    # CONTROL: the server's bar without the print is taken; so is a print in a bar that does not contain the minute
    assert _one(_five(vol=4321))[2]["kept"] == {}
    _listed(tmp_path, monkeypatch, bad_print={"AAA": [[bar["t"] + 300, spike, None]]})
    assert _one(server)[2]["kept"] == {}
    # the worker's own record holds the print and the server's does not: the server's is taken, and the probe says so
    _listed(tmp_path, monkeypatch, bad_print={"AAA": [[minute, spike, None]]})
    mine = [dict(b, h=spike) if b["t"] == bar["t"] else b for b in _five()]
    plain, data, rep = _one(_five(vol=4321), worker_rows=mine)
    assert rep["kept"] == {} and rep["bad_prints"] == {"worker": ["AAA"], "after": []}
    assert next(b for b in fmt.read_served(data, "AAA") if b["t"] == bar["t"])["h"] != spike
    # ...and when both hold it the worker's record stays, as before this step, and the probe names it
    plain, data, rep = _one(server, worker_rows=mine)
    _kept(plain, data, rep, "known_wrong")
    assert rep["bad_prints"] == {"worker": ["AAA"], "after": ["AAA"]}


def test_K3_a_bad_print_is_found_in_the_bar_of_any_timeframe_that_contains_its_minute(tmp_path, monkeypatch):
    kw = _listed(tmp_path, monkeypatch, bad_print={"SPY": [[1796660940, 724.02, None]], "META": [[1796660940, None, 644.385]]})
    minute = 1796660940                                         # 2026-12-07 11:29 ET
    assert datetime.fromtimestamp(minute, timezone.utc).strftime("%Y-%m-%d %H:%M") == "2026-12-07 16:29"

    def bar(t, h=721.15, l=720.31):
        return {"t": t, "o": 720.6, "h": h, "l": l, "c": 720.33, "v": 10}
    for tf, start in (("1", minute), ("5", minute - 240), ("15", minute - 840), ("30", minute - 1740),
                      ("60", minute - 3540)):
        assert kw.bad_print("SPY", tf, [bar(start - 86400, h=724.02), bar(start, h=724.02)]) == [minute, 724.02, None], tf
        assert kw.bad_print("SPY", tf, [bar(start)]) is None, "the bar without the print"
        assert kw.bad_print("SPY", tf, [bar(start - sv_step(tf), h=724.02)]) is None, "the bar before: not that minute"
        assert sv.known_wrong("SPY", tf, [bar(start, h=724.02)]) and not sv.known_wrong("SPY", tf, [bar(start)])
    assert kw.bad_print("SPY", "D", [bar("2026-12-04", h=724.02), bar("2026-12-07", h=724.02)]) == [minute, 724.02, None]
    assert kw.bad_print("SPY", "D", [bar("2026-12-04", h=724.02), bar("2026-12-07")]) is None
    assert kw.bad_print("META", "15", [bar(minute - 840, l=644.385)]) == [minute, None, 644.385]
    assert kw.bad_print("META", "15", [bar(minute - 840, h=644.385)]) is None, "a low is compared with the low"
    assert kw.bad_print("AAPL", "15", [bar(minute - 840, h=724.02)]) is None and kw.bad_print("SPY", "15", []) is None
    assert kw.bad_print_symbols() == {"SPY", "META"}
    # an entry that cannot be read is no entry (and never an exception)
    kw = _listed(tmp_path, monkeypatch, bad_print={"SPY": [["x"]]})
    assert kw.bad_print("SPY", "15", [bar(minute - 840, h=724.02)]) is None


def sv_step(tf):
    return {"1": 60, "5": 300, "15": 900, "30": 1800, "60": 3600}[tf]


def test_K4_the_shipped_list_names_the_22_bad_prints_and_the_packs_own_correction_does_not_read_them():
    from api.services import ffseed_known_wrong as kw
    got = json.loads(Path(kw.PATH).read_text(encoding="ascii"))["bad_print"]
    assert len(got) == 22 and got["SPY"] == [[1796660940, 724.02, None]] and got["META"] == [[1796660940, None, 644.385]]
    for sym, rows in got.items():
        for minute, high, low in rows:
            assert minute % 60 == 0 and (high is not None or low is not None), sym
            assert ffseed.is_rth_bar(minute - minute % 300), sym
    # `checked` (what `ffseed.build_tf` applies to the worker's rows) is blind to the key: a build without this step
    # is what it was
    rows = [{"t": 1796660940 - 840, "o": 720.6, "h": 724.02, "l": 720.31, "c": 720.33, "v": 10}]
    assert kw.checked("SPY", "15", rows) == rows and kw.bad_print("SPY", "15", rows) == [1796660940, 724.02, None]


# ---- C (review H4 of #6670): the sample is compared with the answer's rows AS THEY CAME ---------------------------

def test_C8_a_fault_in_this_modules_own_cut_is_seen_by_the_second_read(monkeypatch):
    """Both reads used to pass through `_clean` -> `select_window` -> the pack encoding, so a fault there was on both
    sides of the comparison. The second read is now compared raw."""
    table, door = _world()
    plain = _build(table)
    real = sv._clean
    t_bad = _rth(_five())[-30]["t"]

    def faulty(rows, tf):
        return [dict(b, h=round(b["h"] + 0.01, 4)) if b["t"] == t_bad else b for b in real(rows, tf)]
    monkeypatch.setattr(sv, "_clean", faulty)
    f = _factory(door, "on")
    built = _build(table, served=f)
    rep = f.runs[0].report["5"]
    assert sorted(rep["check"]["differ"]) == ["AAA", "BBB", "CCC"] and rep["decoded"] == 3, "the bytes ARE what was judged"
    assert rep["result"].startswith("REFUSED: 3 of 3 sampled records differ") and f"the bar {t_bad} differs" in rep["result"]
    assert built["packs"] == plain["packs"]


def test_C9_a_bar_of_the_answer_that_the_cut_dropped_is_seen_by_the_second_read(monkeypatch):
    """The server holds a regular-session bar the worker lacks; a cut that loses it leaves a record no judge refuses
    (the worker never held that bar). The raw comparison names it."""
    gone = _rth(_five())[-30]["t"]
    table, door = _world(("AAA", "BBB"))
    two = DAYS[-2:]                                              # (156 regular bars: the depth, 200, cuts neither side)
    table[("AAA", "5")] = _five(days=two, skip={gone})
    door.rows[("AAA", "5")] = _five(vol=4321, days=two)
    plain = _build(table)
    real = sv.Run._select

    def lossy(self, rows, tf):
        return [b for b in real(self, rows, tf) if b["t"] != gone]
    monkeypatch.setattr(sv.Run, "_select", lossy)
    f = _factory(door, "on")
    built = _build(table, served=f)
    rep = f.runs[0].report["5"]
    assert rep["result"].startswith("REFUSED") and f"the answer's bar {gone} is not in the record" in rep["result"]
    assert built["packs"] == plain["packs"]
    # CONTROL: the honest cut takes the bar, and the record gains it
    monkeypatch.setattr(sv.Run, "_select", real)
    f = _factory(door, "on")
    data = _build(table, served=f)["packs"]["5"]
    assert f.runs[0].report["5"]["result"] == "published" and gone in {b["t"] for b in fmt.read_served(data, "AAA")}
    assert f.runs[0].report["5"]["bars"]["added"] == 1


def test_C10_raw_fault_one_reason_each():
    rows = _rth(_five(vol=7))
    raw = _five(vol=7)                                           # the door's rows: extended hours and all
    assert sv.raw_fault("5", rows, raw) is None
    assert sv.raw_fault("5", rows, [dict(b, t=float(b["t"])) for b in raw]) is None, "a whole number sent as a float"
    assert sv.raw_fault("5", rows, []) == "the answer holds no bar"
    assert sv.raw_fault("5", rows, ["x", {"t": "2026-11-18"}]) == "the answer holds no bar"
    t = rows[10]["t"]
    assert sv.raw_fault("5", rows, [b for b in raw if b["t"] != t]) == f"the record's bar {t} is not in the answer"
    for k in "ohlcv":
        assert sv.raw_fault("5", rows, [dict(b, **{k: b[k] + 1}) if b["t"] == t else b for b in raw]) == f"the bar {t} differs"
    assert sv.raw_fault("5", [b for b in rows if b["t"] != t], raw) == f"the answer's bar {t} is not in the record"
    # an extended-hours bar of the answer inside the span is not the record's to hold, nor a bar outside the span
    pre = next(b["t"] for b in raw if rows[0]["t"] < b["t"] < rows[-1]["t"] and not ffseed.is_rth_bar(b["t"]))
    assert pre not in {b["t"] for b in rows} and sv.raw_fault("5", rows[5:-5], raw) is None
    # the daily: the bars from the answer's first day on; the older ones are the worker's
    worker, tail = _daily(), _daily(vol=2222)[-600:]
    joined = worker[:300] + tail
    assert sv.raw_fault("D", joined, tail) is None
    assert sv.raw_fault("D", worker, tail) == f"the bar {tail[0]['t']} differs"
    assert sv.raw_fault("D", joined[:-1], tail) is None, "(a later day of the answer is outside the record's span)"
    assert sv.raw_fault("D", joined[:400] + joined[401:], tail) == f"the answer's bar {joined[400]['t']} is not in the record"
    assert sv.raw_fault("D", worker[:200], tail) == "no bar of the record is in the answer's span"


def test_C11_the_checks_reads_go_ahead_of_the_queued_ones():
    """299 reads beside four reader threads at one shared pace would take five minutes: while the check reads, a queued
    read waits its turn out."""
    door = Door(latency=0.0)
    door.rows[("AAA", "5")] = _bars()
    r = _reader(door, [("5", "AAA")])
    naps = []

    def nap(s):
        naps.append(s)
        if len(naps) >= 3:
            raise StopIteration                                  # (it would wait for ever: the test ends the wait)
        door.sleep(s)
    def bounded(s):
        naps.append(s)
        assert len(naps) < 50, "this read waits behind the front it should be past"
        door.sleep(s)
    with r.front():
        r._sleep = nap
        with pytest.raises(StopIteration):
            r._slot()                                            # a queued read: not while the front is held
        assert naps == [sv.FRONT_POLL_S] * 3 and door.calls == []
        r._sleep = bounded
        a = r.read_now("5", "AAA")                               # the caller's own read goes
        assert a.ok and a.raw == _bars() and len(door.calls) == 1
    assert r._front == 0
    r._slot()                                                    # released: a queued read has its turn again


def test_C12_a_stale_marked_second_answer_that_differs_is_read_once_more(monkeypatch):
    table, door = _world()
    rows = door.rows[("BBB", "5")]
    old = [dict(b, v=1) for b in rows]
    # the check's read of BBB: the stored rows, a refresh behind them (stale-marked, not yet what was judged), then
    # the refreshed ones
    door.script[("BBB", "5")] = [_ok(rows), _ok(old, stale=True), _ok(rows)]
    f = _factory(door, "on")
    _build(table, served=f)
    rep = f.runs[0].report["5"]
    assert rep["result"] == "published" and rep["check"]["same"] == 3 and rep["check"]["stale"] == 1
    a = door.asked("BBB")
    assert len(a) == 3 and a[2][0] - a[1][0] >= sv.STALE_REREAD_S
    # a stale-marked answer that says the same is not read again; one that still differs refuses
    table, door = _world()
    door.script[("BBB", "5")] = [_ok(rows), _ok(rows, stale=True)]
    f = _factory(door, "on")
    _build(table, served=f)
    assert len(door.asked("BBB")) == 2 and "stale" not in f.runs[0].report["5"]["check"]
    table, door = _world()
    door.script[("BBB", "5")] = [_ok(rows), _ok(old, stale=True), _ok(old, stale=True)]
    f = _factory(door, "on")
    _build(table, served=f)
    assert f.runs[0].report["5"]["result"].startswith("REFUSED: 1 of 3 sampled records differ")


# ---- M (review M5 of #6670): what the pack reconcile no longer sees is counted --------------------------------------

def test_M5_the_replaced_bars_that_differ_from_the_workers_row_are_counted_by_session(caplog):
    """A record taken here equals bars-api's store, so the pack reconcile never flags its bars again. The line says how
    many replaced bars are not the worker's row: on the as-of session (the night's settle still reads it) and older
    (only bars-api's own vendor check still can)."""
    table, door = _world()
    door.rows[("BBB", "5")] = _five()                           # equal: nothing of it is counted
    last = [b["t"] for b in _rth(_five())][-78:]                # the as-of session's 78 bars
    door.rows[("CCC", "5")] = [dict(b, v=4321) if b["t"] in last[:5] or b["t"] == last[0] - 86400 else b for b in _five()]
    f = _factory(door, "on")
    with caplog.at_level(logging.WARNING):
        _build(table, served=f)
    rep = f.runs[0].report["5"]
    assert rep["replaced"] == 2 and rep["bars"] == {"changed": DEPTH + 6, "added": 0}
    assert rep["differs_from_worker"] == {"asof_session": 78 + 5, "older": (DEPTH - 78) + 1}
    done = [r.getMessage() for r in caplog.records if "[ffseed-served] on build=" in r.getMessage() and " done: " in r.getMessage()]
    assert done and json.loads(done[-1].split(" done: ", 1)[1])["differs_from_worker_older"] == (DEPTH - 78) + 1


# ---- H: THE KEEP (review H2 of #6670): a rebuild of a published session keeps what it can prove unchanged ---------

LATER = NIGHT + timedelta(hours=5)                                # 09:00Z: closed, outside the overlap window


@pytest.fixture
def cache(tmp_path, monkeypatch):
    """The worker's volume: the build cache folder, where a published pack and its sidecar live."""
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    return tmp_path


def _published(monkeypatch, built):
    """`built` (made here) as THE BUILD DEVICES HOLD: its main packs in the worker's cache folder (`ffseed._cache_pack`,
    as `build_and_publish` leaves them) and its manifest the published one."""
    m = built["manifest"]
    for tf, data in built["packs"].items():
        if "/" not in tf:
            ffseed._cache_pack(m["build"], tf, data)
    monkeypatch.setattr(ffseed, "_read_published_manifest", lambda: m)
    return m


def _keeping(door, how="on", **kw):
    """`ffseed.build`'s `served` as `sv.begin` makes it (the keep of the published build loaded), on `door`."""
    runs = []

    def served(asof, build, by_tf):
        keep, cost = sv.load_keep(asof, by_tf)
        run = sv.Run(asof, build, by_tf, how=how, keep=keep, cost=cost, order=lambda a, syms: list(syms),
                     splits=lambda s, rows: [], fetch=door.fetch, now=door.now, mono=door.mono, sleep=door.sleep,
                     threads=0, **kw)
        runs.append(run)
        run.start()
        return run
    served.runs = runs
    return served


def _rebuild(table, served=None, tfs=("5",), syms=None):
    syms = syms or sorted({s for s, _tf in table})
    return ffseed.build(tfs=list(tfs), symbols=syms, asof=ASOF, read=_fake_read(table), now=LATER, min_symbols=1,
                        complete=_ALL, served=served)


def _night(monkeypatch, names=("AAA", "BBB", "CCC")):
    """A night's `on` build, published. Returns (the worker's table, the door's rows, the build)."""
    table, door = _world(names)
    built = _build(table, served=_factory(door, "on"))
    _published(monkeypatch, built)
    return table, dict(door.rows), built


def _door(rows, at=LATER, **more):
    door = Door(at=at, **more)
    door.rows = dict(rows)
    return door


def _confirm_only(door, sym=None):
    return [c for c in door.asked(sym) if f"bars={sv.CONFIRM_BARS['5']}" in c[3] and "rth_rows" not in c[3]]


def test_H1_a_published_pack_leaves_its_sidecar_and_a_dry_one_none(cache):
    table, door = _world()
    door.rows[("BBB", "5")] = _five()                           # equal: the server's rows too
    door.rev[("AAA", "5")] = 41
    built = _build(table, served=_factory(door, "on"))
    path = Path(sv.side_path(built["manifest"]["build"], "5"))
    assert path.parent == cache / "ffseed_cache" / built["manifest"]["build"] and path.name == "5.served.json"
    side = json.loads(path.read_text())
    assert (side["v"], side["build"], side["asof"], side["tf"]) == (1, built["manifest"]["build"], ASOF.isoformat(), "5")
    assert side["records"] == {"AAA": [41, None], "BBB": [7, None], "CCC": [7, None]} and side["step_s"] >= 0
    # dry publishes nothing of the server's: nothing to keep from
    table, door = _world()
    dry = ffseed.build(tfs=["5"], symbols=["AAA", "BBB", "CCC"], asof=ASOF, read=_fake_read(table), now=LATER,
                       min_symbols=1, complete=_ALL, served=_factory(door, "dry"))
    assert not Path(sv.side_path(dry["manifest"]["build"], "5")).exists()


def test_H2_a_rebuild_keeps_the_records_its_confirmations_prove_unchanged(cache, monkeypatch):
    """The pre-open pass's case: the WORKER's rows changed since the night (a late print it read again), the server's
    did not. Each record is confirmed by ONE short read and is the night's record again, byte for byte."""
    table, rows, first = _night(monkeypatch)
    table[("AAA", "5")] = _five(vol=555)                        # the worker re-read AAA: other volumes
    door = _door(rows)
    f = _keeping(door)
    second = _rebuild(table, f)
    assert second["manifest"]["build"] != first["manifest"]["build"]
    for sym in ("AAA", "BBB", "CCC"):
        assert fmt.read_served(second["packs"]["5"], sym) == _rth(rows[(sym, "5")])
        assert _same_record(second["packs"]["5"], first["packs"]["5"], sym), "the night's record, byte for byte"
    assert len(door.calls) == 3 and len(_confirm_only(door)) == 3, "one short read a record: no full read, no check read"
    rep = f.runs[0].report["5"]
    assert rep["keep"] == {"from": first["manifest"]["build"], "listed": 3, "carried": 3, "moved": 0, "moved_why": {},
                           "reread": 0, "unconfirmed": 0, "back_to_worker": 0}
    assert (rep["replaced"], rep["result"], rep["check"]["sample"], rep["decoded"]) == (3, "published", 0, 3)
    assert second["manifest"]["tfs"]["5"]["served"] == {"records": 3, "replaced": 3, "of": 3}
    # the rebuilt pack leaves its own sidecar, with the same revisions: the next rebuild keeps from it
    side = json.loads(Path(sv.side_path(second["manifest"]["build"], "5")).read_text())
    assert side["records"] == {"AAA": [7, None], "BBB": [7, None], "CCC": [7, None]}
    # CONTROL: without the keep the same rebuild reads every record in full, and checks its sample
    monkeypatch.setattr(ffseed, "_read_published_manifest", lambda: None)
    door = _door(rows)
    f = _keeping(door)
    _rebuild(table, f)
    assert len(door.calls) == 6 and _confirm_only(door) == [] and "keep" not in f.runs[0].report["5"]


@pytest.mark.parametrize("case, why", [("rev", "rev"), ("epoch", "rev"), ("tail", "tail"), ("gained", "tail"),
                                       ("reach", "reach"), ("no_rev", "rev")])
def test_H3_a_record_that_moved_is_read_in_full_at_once(cache, monkeypatch, case, why):
    table, rows, first = _night(monkeypatch)
    old = rows[("AAA", "5")]
    last = _rth(old)[-1]["t"]
    new = [dict(b, v=999) if b["t"] == last else b for b in old]             # the newest regular bar, another volume
    door = _door(rows)
    if case == "rev":                                           # held history was rewritten: the revision moved
        door.rev[("AAA", "5")] = 8
        door.rows[("AAA", "5")] = new
    elif case == "epoch":
        door.script[("AAA", "5")] = [_ok(old, rev=7, history_epoch=3)]
    elif case == "no_rev":
        door.script[("AAA", "5")] = [_ok(old, rev=None)]
    elif case == "tail":                                        # a row no revision covers changed: the same rev
        door.rows[("AAA", "5")] = new
    elif case == "gained":                                      # ...or the store gained one the record lacks
        table[("AAA", "5")] = _five(skip={last - 300})
        rows[("AAA", "5")] = [b for b in old if b["t"] != last - 300]
        first = _build(table, served=_factory(_door(rows, at=NIGHT), "on"))
        _published(monkeypatch, first)
        door = _door({**rows, ("AAA", "5"): old})
        new = old
    else:                                                       # the answer does not reach back 8 hours
        door.script[("AAA", "5")] = [_ok([b for b in old if b["t"] > last - 3600])]
    f = _keeping(door)
    second = _rebuild(table, f)
    rep = f.runs[0].report["5"]
    assert rep["keep"]["moved_why"] == {why: 1} and rep["keep"]["moved"] == 1 and rep["keep"]["reread"] == 1
    assert rep["keep"]["carried"] == 2 and rep["keep"]["unconfirmed"] == 0
    a = door.asked("AAA")
    assert len(_confirm_only(door, "AAA")) == 1 and "rth_rows=1000" in a[1][3], "the short read, then the full one"
    want = new if case in ("rev", "tail", "gained") else old
    assert fmt.read_served(second["packs"]["5"], "AAA") == _rth(want), "the rows the server serves NOW"
    # the record read in full is checked as any taken record; the kept ones are not read again
    assert rep["check"]["sample"] == 1 and rep["check"]["same"] == 1 and len(a) == 3
    assert len(door.asked("BBB")) == len(door.asked("CCC")) == 1


def test_H3b_a_kept_bar_the_server_no_longer_serves_is_not_kept_nor_lost(cache, monkeypatch):
    """The confirmation sees the bar gone (`tail`); the full read then lacks a bar the worker holds, so the judge keeps
    the worker's record (`lacks_bar`): no bar ever leaves a pack here, keep or no keep."""
    table, rows, first = _night(monkeypatch)
    old = rows[("AAA", "5")]
    last = _rth(old)[-1]["t"]
    door = _door(rows)
    door.rows[("AAA", "5")] = [b for b in old if b["t"] != last - 300]
    plain = _rebuild(table)["packs"]["5"]
    f = _keeping(door)
    second = _rebuild(table, f)
    rep = f.runs[0].report["5"]
    assert rep["keep"]["moved_why"] == {"tail": 1} and rep["keep"]["reread"] == 1 and rep["keep"]["carried"] == 2
    assert rep["kept"] == {"lacks_bar": 1} and _same_record(second["packs"]["5"], plain, "AAA")


def test_H4_a_row_older_than_the_window_is_the_revisions_to_vouch_for(cache, monkeypatch):
    """The store's rule: a write to a row at or below `tail - 8 h` moves `history_rev`. So a kept record is compared
    row by row only above `newest bar - 8 h`; below it the unchanged revision is the proof."""
    assert sv.KEEP_WINDOW_S == 8 * 3600
    from api.services import bars_sqlite
    assert sv.KEEP_WINDOW_S >= bars_sqlite.CLIENT_MUTABLE_WINDOW_S >= bars_sqlite.MUTABLE_WINDOW_S
    table, rows, first = _night(monkeypatch)
    old = rows[("AAA", "5")]
    day_before = _rth(old)[-79]["t"]                             # the session before: older than the window
    door = _door(rows)
    door.rows[("AAA", "5")] = [dict(b, v=999) if b["t"] == day_before else b for b in old]
    f = _keeping(door)
    _rebuild(table, f)
    assert f.runs[0].report["5"]["keep"]["carried"] == 3 and f.runs[0].report["5"]["keep"]["moved"] == 0


def test_H5_a_record_not_confirmed_by_its_packs_turn_keeps_the_workers(cache, monkeypatch):
    table, rows, first = _night(monkeypatch)
    table[("AAA", "5")] = _five(vol=555)
    plain = _rebuild(table)["packs"]["5"]
    door = _door(rows, latency=1.0)
    f = _keeping(door, budget=1.5)                               # time for the first two confirmations only
    data = _rebuild(table, f)["packs"]["5"]
    rep = f.runs[0].report["5"]
    assert rep["keep"]["carried"] == 2 and rep["keep"]["unconfirmed"] == 1 and rep["kept"] == {"unread": 1}
    assert _same_record(data, first["packs"]["5"], "AAA") and _same_record(data, first["packs"]["5"], "BBB")
    assert _same_record(data, plain, "CCC"), "the worker's own record, as before the keep"
    # a confirmation whose read failed is no confirmation
    door = _door(rows)
    door.script[("BBB", "5")] = [(503, {}, b"")] * 9
    f = _keeping(door)
    data = _rebuild(table, f)["packs"]["5"]
    assert f.runs[0].report["5"]["keep"]["unconfirmed"] == 1 and f.runs[0].report["5"]["kept"] == {"http": 1}
    assert _same_record(data, plain, "BBB")


@pytest.mark.parametrize("broken", ["no_sidecar", "other_build", "other_pack", "other_session", "not_served", "garbage"])
def test_H6_without_the_published_packs_own_sidecar_and_bytes_nothing_is_kept(cache, monkeypatch, broken, caplog):
    table, rows, first = _night(monkeypatch)
    m = first["manifest"]
    side = Path(sv.side_path(m["build"], "5"))
    pack = Path(ffseed._cache_path(m["build"], "5"))
    if broken == "no_sidecar":
        side.unlink()
    elif broken == "other_build":
        side.write_text(json.dumps(dict(json.loads(side.read_text()), build="20200101T0000Z")))
    elif broken == "other_pack":                                 # the worker's copy is not the pack devices hold
        pack.write_bytes(_build(table)["packs"]["5"])
    elif broken == "other_session":
        monkeypatch.setattr(ffseed, "_read_published_manifest", lambda: dict(m, asof="2026-11-17"))
    elif broken == "not_served":
        monkeypatch.setattr(ffseed, "_read_published_manifest",
                            lambda: dict(m, tfs={"5": {k: v for k, v in m["tfs"]["5"].items() if k != "served"}}))
    else:
        side.write_text("{not json")
    door = _door(rows)
    f = _keeping(door)
    with caplog.at_level(logging.WARNING):
        second = _rebuild(table, f)
    assert f.runs[0].keep == {} and "keep" not in f.runs[0].report["5"]
    assert _confirm_only(door) == [] and len(door.calls) == 6, "every record read in full and checked, as before"
    assert fmt.read_served(second["packs"]["5"], "AAA") == _rth(rows[("AAA", "5")])
    said = any("no keep for tf=5" in r.getMessage() for r in caplog.records)
    assert said is (broken in ("no_sidecar", "other_build", "other_pack", "garbage")), "a keep that fails says so"


def test_H7_the_daily_is_never_kept(cache, monkeypatch):
    """No revision covers the served daily rows: the daily is read in full in every build."""
    table = {("AAA", "D"): _daily(), ("BBB", "D"): _daily()}
    door = Door()
    for s in ("AAA", "BBB"):
        door.rows[(s, "D")] = _daily(vol=2222)[-600:]
    first = _build(table, served=_factory(door, "on"), tfs=("D",))
    m = _published(monkeypatch, first)
    side = json.loads(Path(sv.side_path(m["build"], "D")).read_text())
    assert side["records"] == {} and "step_s" in side
    keep, cost = sv.load_keep(ASOF, ["D"])
    assert keep == {} and cost == {"D": side["step_s"]}, "its cost is kept, its records never"
    # ...whatever a sidecar lists: one that names daily records (another version's, a damaged one) keeps none either
    Path(sv.side_path(m["build"], "D")).write_text(json.dumps(dict(side, records={"AAA": [7, None], "BBB": [7, None]})))
    assert sv.load_keep(ASOF, ["D"]) == ({}, {"D": side["step_s"]})
    door2 = _door(door.rows)
    f = _keeping(door2)
    _rebuild(table, f, tfs=("D",))
    assert all("bars=600" in c[3] for c in door2.calls) and "keep" not in f.runs[0].report["D"]


def test_H8_unchanged_one_reason_each():
    kept = _rth(_five(vol=7))
    raw = _five(vol=7)
    last = kept[-1]["t"]

    def ans(rows, rev=7, epoch=None):
        return sv.Answer(True, rev=rev, epoch=epoch, tf="5", raw=rows)
    assert sv.unchanged("5", kept, ans(raw), [7, None]) is None
    assert sv.unchanged("5", kept, ans(raw, epoch=2), [7, 2]) is None
    assert sv.unchanged("5", kept, ans(raw, rev=8), [7, None]) == "rev"
    assert sv.unchanged("5", kept, ans(raw, epoch=3), [7, 2]) == "rev"
    assert sv.unchanged("5", kept, ans(raw, rev=None), [None, None]) == "rev", "no revision stated proves nothing"
    assert sv.unchanged("5", kept, ans([b for b in raw if b["t"] > last - sv.KEEP_WINDOW_S]), [7, None]) == "reach"
    assert sv.unchanged("5", kept, ans([b for b in raw if b["t"] >= last - sv.KEEP_WINDOW_S]), [7, None]) is None
    assert sv.unchanged("5", kept, ans([]), [7, None]) == "reach" and sv.unchanged("5", [], ans(raw), [7, None]) == "tail"
    for k in "ohlcv":
        assert sv.unchanged("5", kept, ans([dict(b, **{k: b[k] + 1}) if b["t"] == last else b for b in raw]), [7, None]) == "tail"
    assert sv.unchanged("5", kept, ans([b for b in raw if b["t"] != last]), [7, None]) == "tail"
    assert sv.unchanged("5", [b for b in kept if b["t"] != last - 300], ans(raw), [7, None]) == "tail"
    # outside the window nothing is compared (the revision's to vouch for), nor an extended-hours bar inside it
    old = kept[10]["t"]
    assert sv.unchanged("5", kept, ans([dict(b, v=1) if b["t"] == old else b for b in raw]), [7, None]) is None
    pre = [b["t"] for b in raw if last - sv.KEEP_WINDOW_S < b["t"] < last and not ffseed.is_rth_bar(b["t"])]
    assert pre and sv.unchanged("5", kept, ans([dict(b, v=1) if b["t"] in pre else b for b in raw]), [7, None]) is None
    # the confirmation's read: the newest rows as stored, far enough back at every timeframe
    assert sv.url_for("A B", "5", 256) == "/api/bars/A%20B?tf=5&bars=256" and sv.CONFIRM_BARS["5"] == 256
    per_hour = {"1": 60, "5": 12, "15": 4, "30": 2, "60": 1}
    assert all(sv.CONFIRM_BARS[tf] >= per_hour[tf] * 17.5 for tf in per_hour), "8 h, the post-market, the pre-market"
    assert "D" not in sv.CONFIRM_BARS


def test_H9_a_deadline_passed_in_the_step_spends_no_more_than_its_room(cache, monkeypatch):
    names = ("AAA", "BBB", "CCC")
    table, door = _world(names)
    plain = _build(table)["packs"]["5"]
    # a pack whose own step does not fit what is left stays the worker's, whole, and no read is waited for
    check = 3 / sv.PACE * sv.STEP_MARGIN                         # (review K1) the check of its three records: 0.9 s
    f = _factory(door, "on", room=10.0)
    assert _build(table, served=f)["packs"]["5"] == plain and door.calls == []
    assert f.runs[0].report["5"] == {"result": "not taken: 10 s of the caller's room are left and this pack's step "
                                               "needs about 46 s"}
    # with room for the step and its check, the wait is what is left beyond them: here 1 s, one read of three
    table, door = _world(names)
    door.latency = 1.0
    f = _factory(door, "on", room=sv.STEP_S_OTHER + check + 1.0)
    _build(table, served=f)
    rep = f.runs[0].report["5"]
    assert rep["waited_s"] <= 2.0 and rep["kept"] == {"unread": 2} and f.runs[0]._spent >= rep["waited_s"]
    # the night's own measure of the step (the sidecar's `step_s`) replaces the default
    table, door = _world(names)
    f = _factory(door, "on", room=10.0, cost={"5": 2.0})
    assert f(ASOF, "B", {"5": list(names)})._cost("5") == 2.0 * sv.STEP_MARGIN + 5.0 + check == 8.9
    assert _build(table, served=_factory(door, "on", room=10.0, cost={"5": 2.0}))["packs"]["5"] != plain
    # no room passed: the budget alone, as before
    assert _factory(door, "on")(ASOF, "B", {"5": list(names)})._room is None


def test_H9b_a_step_that_runs_past_its_room_mid_pack_leaves_the_pack_the_workers(cache, monkeypatch):
    names = [f"S{i:03d}" for i in range(130)]
    table, door = _world(names, shared=True)
    door.latency = 0.0
    plain = _build(table)["packs"]["5"]
    real = sv._record_rows

    def slow(data, tr, sym):                                     # the step's own work: a second a record
        door.sleep(1.0)
        return real(data, tr, sym)
    monkeypatch.setattr(sv, "_record_rows", slow)
    f = _factory(door, "on", room=100.0, cost={"5": 0.0})
    built = _build(table, served=f)
    assert built["packs"]["5"] == plain
    assert f.runs[0].report["5"]["result"].startswith("not taken: its step ran past the ")
    assert 100.0 < f.runs[0]._spent < 170.0, "it stops at its next look (every 128 records), not at the end of the pack"
    # ...and every later pack of the build is then left whole
    assert f.runs[0].apply("5", plain, {"bars": 0, "short": 0})[0] is plain


def test_H9c_the_check_too_ends_inside_the_room(monkeypatch):
    """The step's own work used most of the room: the sample's second read no longer fits, and (with nothing kept) a
    check that could not be made refuses the pack, as it always did."""
    table, door = _world(("AAA", "BBB"))
    door.latency = 1.0
    plain = _build(table)["packs"]["5"]
    real = sv._record_rows

    def slow(data, tr, sym):                                     # the step's own work: ten seconds a record
        door.sleep(10.0)
        return real(data, tr, sym)
    monkeypatch.setattr(sv, "_record_rows", slow)
    f = _factory(door, "on", room=sv.STEP_S_OTHER + 2.5)
    assert _build(table, served=f)["packs"]["5"] == plain
    rep = f.runs[0].report["5"]
    assert rep["result"].startswith("REFUSED: the check could not be made: 1 of 2") and rep["check"]["unread"] == 1


def _two_packs(monkeypatch, room, n=20):
    """A rebuild with a room that takes the 5m pack and then the daily (review K1 of #6716): `n` symbols, every daily
    read landed before the build hands a pack over, each pack's own work as long as the room holds back for it (the 5m
    41.5 s, the daily its whole 180 s). Returns the run."""
    names = [f"S{i:02d}" for i in range(n)]
    table, door = _world(names, shared=True)
    day, served_day = _daily(), _daily(vol=2222)[-600:]
    for s in names:
        table[(s, "D")] = day
        door.rows[(s, "D")] = served_day
    real, calls = _RECORD_ROWS, {"5": 0, "D": 0}
    work = {"5": 41.5 / n, "D": sv.STEP_S["D"] / n}

    def slow(data, tr, sym):                                     # the judge's own read of each record, and no other
        calls[tr["tf"]] += 1
        if calls[tr["tf"]] <= n:
            door.sleep(work[tr["tf"]])
        return real(data, tr, sym)
    monkeypatch.setattr(sv, "_record_rows", slow)
    f = _factory(door, "on", room=room)

    def served(asof, build, by_tf):
        run = f(asof, build, by_tf)
        run.reader.wait("D", 1e9)                                # the daily's reads all landed, before any pack's turn
        assert run.reader.left("D") == 0 and run.reader.left("5") == n
        return run
    _build(table, served=served, tfs=("5", "D"))
    return f.runs[0]


def test_K1_the_room_holds_back_a_later_packs_check_too_so_the_daily_is_not_refused_for_an_earlier_packs_wait(monkeypatch):
    """Review K1 of #6716. The room held back each later pack's STEP alone: the 5m pack waited its allowed 5 seconds,
    did its own work, and left the daily exactly its 180 s; the daily's own work used them, its 20-read check had half
    a second, and a daily whose every read had landed was REFUSED. With the check held back too, the 5m pack may not
    wait here (its records stay the worker's, and its line says so) and the daily is published with the server's rows."""
    check = 20 / sv.PACE * sv.STEP_MARGIN                        # 6 s a pack of 20 records
    run = _two_packs(monkeypatch, room=sv.STEP_S_OTHER + sv.STEP_S["D"] + 5.0)
    five, daily = run.report["5"], run.report["D"]
    assert daily["result"] == "published" and daily["replaced"] == 20 and daily["check"]["same"] == 20, daily["result"]
    assert five["kept"] == {"unread": 20} and "not_waited" in five and five["result"] == "published (no record differs)"
    assert run._cost("D") == sv.STEP_S["D"] + check and run._cost("5") == sv.STEP_S_OTHER + check
    # with room for both packs' checks beyond their steps, the 5m pack waits again, and both carry the server's rows
    run = _two_packs(monkeypatch, room=sv.STEP_S_OTHER + sv.STEP_S["D"] + 2 * check + 8.0)
    five, daily = run.report["5"], run.report["D"]
    assert five["result"] == daily["result"] == "published" and five["replaced"] == daily["replaced"] == 20
    assert "not_waited" not in five and 3.5 < five["waited_s"] < 5.0


def test_K1b_what_is_held_back_for_a_packs_check(cache, monkeypatch):
    table, rows, first = _night(monkeypatch)                     # AAA, BBB, CCC: published with the server's rows
    f = _keeping(_door(rows), room=1000.0)
    run = f(ASOF, "B2", {"5": ["AAA", "BBB", "CCC", "NEW", "NEWER"], "D": [f"S{i:03d}" for i in range(400)]})
    assert run.reader.pace() == sv.PACE and set(run.keep) == {"5"}
    # a kept pack: the records the keep does not list (they are read in full, so they may be sampled)...
    assert run._check_s("5") == 2 / sv.PACE * sv.STEP_MARGIN
    # ...and the ones whose confirmation found them moved, as far as the confirmations have got
    assert run.reader.moved_n("5") == 0
    run.reader.moved["5"] = {"rev": 1, "tail": 2}
    assert run.reader.moved_n("5") == 3 and run._check_s("5") == 5 / sv.PACE * sv.STEP_MARGIN
    # a pack with no keep (the daily, always): a full sample, and never more than the sample
    assert run._check_s("D") == sv.CHECK_SAMPLE / sv.PACE * sv.STEP_MARGIN
    assert run._check_s("60") == 0.0, "a pack this build does not take"
    assert run._cost("D") == sv.STEP_S["D"] + run._check_s("D")
    run.close()
    # between 06:30Z and 08:30Z the same sample takes longer: the pace of the moment, not a constant
    slow = _keeping(_door(rows, at=datetime(2026, 11, 19, 7, 0, tzinfo=timezone.utc)), room=1000.0)(
        ASOF, "B3", {"D": [f"S{i:03d}" for i in range(400)]})
    assert slow.reader.pace() == sv.PACE_OVERLAP and slow._check_s("D") == sv.CHECK_SAMPLE / sv.PACE_OVERLAP * sv.STEP_MARGIN
    slow.close()
    # the build that takes early reads over counts its own packs' symbols
    run = _keeping(_door(rows))(ASOF, "B4", {"5": ["AAA"]})
    assert run._check_s("D") == 0.0
    run.adopt("B5", {"D": ["AAA", "BBB"]}, 100.0)
    assert run._check_s("D") == 2 / sv.PACE * sv.STEP_MARGIN
    run.close()


def test_H10_when_the_sample_cannot_be_read_the_records_read_in_full_go_back_and_the_kept_stay(cache, monkeypatch):
    table, rows, first = _night(monkeypatch)
    door = _door(rows)
    door.rev[("AAA", "5")] = 8                                   # AAA moved: read in full
    door.rows[("AAA", "5")] = _five(vol=999)
    plain = _rebuild(table)["packs"]["5"]
    monkeypatch.setattr(sv, "CHECK_MAX_S", -1.0)                 # no time for one check read
    f = _keeping(door)
    second = _rebuild(table, f)
    rep = f.runs[0].report["5"]
    assert rep["result"] == "published" and rep["kept"] == {"unchecked": 1} and rep["names"]["unchecked"] == ["AAA"]
    assert rep["check"]["dropped"] == 1 and rep["replaced"] == 2 and rep["decoded"] == 2
    assert _same_record(second["packs"]["5"], plain, "AAA"), "the worker's own record"
    for sym in ("BBB", "CCC"):
        assert _same_record(second["packs"]["5"], first["packs"]["5"], sym)
    assert second["manifest"]["tfs"]["5"]["served"] == {"records": 2, "replaced": 2, "of": 3}
    assert "AAA" not in json.loads(Path(sv.side_path(second["manifest"]["build"], "5")).read_text())["records"]
    # a DIFFERENCE with an unmoved revision still refuses the whole pack, kept records and all
    monkeypatch.setattr(sv, "CHECK_MAX_S", 300.0)
    door = _door(rows)
    door.rev[("AAA", "5")] = 8
    door.script[("AAA", "5")] = [_ok(rows[("AAA", "5")], rev=8), _ok(_five(vol=999), rev=8), _ok(_five(vol=1), rev=8)]
    f = _keeping(door)
    assert _rebuild(table, f)["packs"]["5"] == plain and f.runs[0].report["5"]["result"].startswith("REFUSED")


def test_H11_the_pre_open_pass_begins_the_confirmations_and_its_build_takes_them_over(cache, monkeypatch):
    table, rows, first = _night(monkeypatch)
    door = _door(rows)
    real_run = sv.Run
    monkeypatch.setattr(sv, "Run", lambda *a, **k: real_run(*a, **{
        **k, "order": lambda _a, syms: list(syms), "splits": lambda s, r: [], "fetch": door.fetch, "now": door.now,
        "mono": door.mono, "sleep": door.sleep, "threads": 0}))
    assert sv.confirm_begin(ASOF) is None and sv._early is None, "off: nothing begins"
    monkeypatch.setenv("FFSEED_SERVED", "1")
    monkeypatch.setenv("FFSEED_SERVED_TFS", "5")
    early = sv.confirm_begin(ASOF)
    assert early is sv._early and early.build == "(before its build)" and set(early.keep) == {"5"}
    early.reader.wait("5", 1e9)                                  # the pass's own reads take their time meanwhile
    assert len(_confirm_only(door)) == 3
    run = sv.begin(ASOF, "B2", {"5": ["AAA", "BBB", "CCC", "NEW"]}, room_s=600.0)
    assert run is early and sv._early is None and run.build == "B2" and run._room == 600.0
    assert run.reader.knows("5", "NEW") and run.reader.total == 4, "a symbol new to this build is queued, in full"
    table[("NEW", "5")] = _five()
    data, _st = run.apply("5", _rebuild(table)["packs"]["5"], {"bars": 0, "short": 0, "symbols": 4})
    rep = run.report["5"]
    assert rep["keep"]["carried"] == 3 and rep["kept"] == {"no_rows": 1} and rep["result"] == "published"
    assert len(door.calls) == 4, "no confirmation was made twice"
    run.close()
    # reads no build took over stop when the pass ends; another session's, or the switch off, are not taken over
    early = sv.confirm_begin(ASOF)
    sv.confirm_end()
    assert sv._early is None and early.reader.stopped == "closed"
    early = sv.confirm_begin(ASOF)
    other = sv.begin(ASOF - timedelta(days=1), "B3", {"5": ["AAA"]})
    assert other is not early and early.reader.stopped == "closed" and other.keep == {}
    other.close()
    early = sv.confirm_begin(ASOF)
    monkeypatch.setenv("FFSEED_SERVED", "0")
    assert sv.begin(ASOF, "B4", {"5": ["AAA"]}) is None and early.reader.stopped == "closed" and sv._early is None
    # nothing to keep: nothing begins before the build
    monkeypatch.setenv("FFSEED_SERVED", "1")
    monkeypatch.setattr(ffseed, "_read_published_manifest", lambda: None)
    assert sv.confirm_begin(ASOF) is None


def test_H11b_a_symbol_the_nights_pack_did_not_hold_is_read_with_its_own_pack_not_behind_every_other(cache, monkeypatch, caplog):
    """The build that takes the pass's reads over names the UNIVERSE's symbols, and a few of them are in no record of the
    night's pack (23 of the 5m's 3,639 in the build of 2026-12-25). Queued behind every other read, they held the 5m's
    hand-over for all the room the build was given: `eta` counted them first (8 seconds) and 28,000 reads were ahead of
    them. The queue stays in the order the packs were first asked in; a pack not asked before goes behind them all."""
    table, rows, first = _night(monkeypatch)
    names = ["AAA", "BBB", "CCC"]
    door = _door(rows)
    for s in names:
        door.rows[(s, "D")] = _daily(vol=2222)[-600:]
    real_run = sv.Run
    monkeypatch.setattr(sv, "Run", lambda *a, **k: real_run(*a, **{
        **k, "order": lambda _a, syms: list(syms), "splits": lambda s, r: [], "fetch": door.fetch, "now": door.now,
        "mono": door.mono, "sleep": door.sleep, "threads": 0}))
    monkeypatch.setenv("FFSEED_SERVED", "1")
    monkeypatch.setenv("FFSEED_SERVED_TFS", "5,15,D")
    early = sv.confirm_begin(ASOF)
    assert early.reader.keys() == ["5", "D"]                     # (the 15m of the night was not served: nothing to confirm)
    early.reader.wait("5", 1e9)                                  # the 5m's confirmations are in, the daily's reads are not made
    run = sv.begin(ASOF, "B2", {"5": [*names, "NEW"], "15": list(names), "D": ["NEW", *names]}, room_s=600.0)
    assert run is early
    assert [job[:2] for job in run.reader._jobs] == [("5", "NEW"), ("D", "AAA"), ("D", "BBB"), ("D", "CCC"), ("D", "NEW"),
                                                     ("15", "AAA"), ("15", "BBB"), ("15", "CCC")]
    assert run.reader.keys() == ["5", "D", "15"] and run.reader.eta("5") == 1 / run.reader.pace()
    table[("NEW", "5")] = _five()
    pack, made = _rebuild(table)["packs"]["5"], len(door.calls)
    run.apply("5", pack, {"bars": 0, "short": 0, "symbols": 4})
    rep = run.report["5"]
    assert [c[1:3] for c in door.calls[made:]] == [("NEW", "5")], "the 5m's hand-over waits for its own read alone"
    assert rep["keep"]["carried"] == 3 and rep["kept"] == {"no_rows": 1} and rep["result"] == "published" and rep["waited_s"] < 0.5
    assert (run.reader.left("5"), run.reader.left("D"), run.reader.left("15")) == (0, 4, 3)
    caplog.clear()                                               # (the night's build wrote such a line too)
    with caplog.at_level(logging.WARNING):
        run.end()
    line = next(r.getMessage() for r in caplog.records if " reads: " in r.getMessage())
    assert json.loads(line.split(" reads: ", 1)[1])["order"] == ["5", "D", "15"], "the order the queue was read in"
    # the packs of ONE list of reads stay as listed, whatever order names them in, and a dropped pack asked again has its place back
    r = sv.Reader([("5", "AAA"), ("D", "AAA"), ("eth/5", "AAA")], lambda rows, tf: rows, fetch=door.fetch, now=door.now,
                  mono=door.mono, sleep=door.sleep, threads=0)
    r.drop(["D"])
    assert r.add([("D", "AAA"), ("30", "AAA"), ("5", "BBB")]) == 3
    assert [job[:2] for job in r._jobs] == [("5", "AAA"), ("5", "BBB"), ("D", "AAA"), ("eth/5", "AAA"), ("30", "AAA")]


def test_H12_the_pre_open_pass_holds_time_for_the_step_and_hands_it_a_deadline(cache, monkeypatch):
    from api.services import ffseed_eth, ffseed_intraday, ffseed_preopen as pre
    monkeypatch.setattr(ffseed_eth, "enabled", lambda: True)
    monkeypatch.setattr(pre, "ext_enabled", lambda: False)
    monkeypatch.delenv("FFSEED_PREOPEN_MAIN", raising=False)
    base = pre.OPEN_MARGIN_S + pre.MAIN_PUBLISH_S + pre.wm_s() + pre.ETH_PUBLISH_S
    assert pre.served_s() == 0 and pre.reserve_s() == base, "the switch off: the pass is what it was"
    for value in ("1", "dry"):
        monkeypatch.setenv("FFSEED_SERVED", value)
        assert pre.served_s() == sv.PREOPEN_S == 600 and pre.reserve_s() == base + 600
    monkeypatch.setenv("FFSEED_SERVED_PREOPEN_S", "240")
    assert pre.reserve_s() == base + 240
    monkeypatch.setenv("FFSEED_PREOPEN_MAIN", "0")
    assert pre.served_s() == 0, "no main publish: nothing to hold"
    monkeypatch.delenv("FFSEED_PREOPEN_MAIN")
    # the main publish hands the step what is left beyond its own reserve, the margin and what the turn still owes
    seen = []
    monkeypatch.setattr(ffseed, "build_and_publish", lambda **kw: seen.append(kw) or {"build": "B", "tfs": {}})
    monkeypatch.setattr(ffseed, "note_refused", lambda *a, **k: None)
    monkeypatch.setattr(ffseed_intraday, "gap_end", lambda asof: 1_000_000.0)
    import types
    clock = [1_000_000.0 - pre.OPEN_MARGIN_S - pre.MAIN_PUBLISH_S - pre.wm_s() - 480 - 240]
    monkeypatch.setattr(pre, "time", types.SimpleNamespace(time=lambda: clock[0]))
    monkeypatch.setattr(pre, "note_publish", lambda *a: None)     # (a measured build would be the next call's reserve)
    pre._publish_main(ASOF, 480)
    assert seen[-1] == {"asof": ASOF, "wm_reserve_s": 480, "served_room_s": 240.0, "waits": {}}
    clock[0] = 1_000_000.0 - 60                                  # late: no room at all, never a negative one
    pre._publish_main(ASOF, 480)
    assert seen[-1]["served_room_s"] == 0.0
    monkeypatch.setenv("FFSEED_SERVED", "0")
    pre._publish_main(ASOF, 480)
    assert seen[-1] == {"asof": ASOF, "wm_reserve_s": 480, "waits": {}}, "off: the call every pass made"


def test_H13_the_publish_path_hands_the_room_to_the_step_and_to_nothing_else(monkeypatch):
    from api.services import data_sync
    got = []
    monkeypatch.setattr(sv, "begin", lambda asof, build, by_tf, room_s=None: got.append(room_s))
    monkeypatch.setattr(data_sync, "credentials_ok", lambda: True)
    monkeypatch.setattr(data_sync, "put_bytes", lambda k, b, ct: True)
    monkeypatch.setattr(ffseed, "prune", lambda *a: [])
    table, _door_ = _world()
    kw = dict(tfs=["5"], symbols=["AAA", "BBB", "CCC"], asof=ASOF, read=_fake_read(table), min_symbols=1,
              complete=_ALL, now=NIGHT, wm_first=False)
    ffseed.build_and_publish(served_room_s=240, **kw)
    ffseed.build_and_publish(**kw)
    assert got == [240.0, None]


def test_H14_the_pass_begins_the_confirmations_before_its_reads_and_ends_them_whatever_happens(monkeypatch):
    from api.services import ffseed_preopen as pre
    order = []
    monkeypatch.setattr(sv, "confirm_begin", lambda asof: order.append(("begin", asof)))
    monkeypatch.setattr(sv, "confirm_end", lambda: order.append(("end",)))
    monkeypatch.setattr(pre, "_run", lambda asof, symbols=None: order.append(("pass", asof)) or {"asof": asof.isoformat()})
    assert pre.run(ASOF) == {"asof": ASOF.isoformat()} and order == [("begin", ASOF), ("pass", ASOF), ("end",)]
    order.clear()

    def boom(asof, symbols=None):
        raise RuntimeError("the pass failed")
    monkeypatch.setattr(pre, "_run", boom)
    with pytest.raises(RuntimeError):
        pre.run(ASOF)
    assert order == [("begin", ASOF), ("end",)]
    order.clear()
    monkeypatch.setenv("FFSEED_PREOPEN_MAIN", "0")              # no main publish can follow: nothing to begin
    monkeypatch.setattr(pre, "_run", lambda asof, symbols=None: {})
    pre.run(ASOF)
    assert order == [("end",)]


# ---- F (review M3 of #6670): the daily is taken only once bars-api's daily of the session is final ------------------

def test_F1_a_daily_that_bars_api_has_not_made_final_keeps_the_workers(monkeypatch):
    """On a trading night the server's daily holds the 20:00 volume until its final pass has run. Taken before that,
    the newest daily candle repaints the next morning."""
    table = {("AAA", "D"): _daily(), ("BBB", "D"): _daily()}
    door = Door(latency=1.0)
    for sym in ("AAA", "BBB"):
        door.rows[(sym, "D")] = _daily(vol=2222)[-600:]
    plain = _build(table, tfs=("D",))["packs"]["D"]
    monkeypatch.setattr(sv, "daily_final", lambda asof: ("bars-api has published no final mark", 0.0))
    f = _factory(door, "on")
    assert _build(table, served=f, tfs=("D",))["packs"]["D"] == plain
    rep = f.runs[0].report["D"]
    assert rep["kept"] == {"not_final": 2} and rep["not_final"] == "bars-api has published no final mark"
    # an answer read BEFORE the final pass ran holds the row that pass then replaced: kept; one read after it: taken
    door = Door(latency=1.0)
    for sym in ("AAA", "BBB"):
        door.rows[(sym, "D")] = _daily(vol=2222)[-600:]
    monkeypatch.setattr(sv, "daily_final", lambda asof: (None, NIGHT.timestamp() + 1.5))
    f = _factory(door, "on")
    data = _build(table, served=f, tfs=("D",))["packs"]["D"]
    rep = f.runs[0].report["D"]
    assert rep["kept"] == {"not_final": 1} and rep["names"]["not_final"] == ["AAA"] and rep["replaced"] == 1
    assert _same_record(data, plain, "AAA") and "not_final" not in rep
    assert fmt.read_served(data, "BBB")[-600:] == door.rows[("BBB", "D")]
    # the intraday packs never ask
    monkeypatch.setattr(sv, "daily_final", lambda asof: 1 / 0)
    table, door = _world()
    assert _build(table, served=_factory(door, "on"))["packs"]["5"] != _build(table)["packs"]["5"]


def test_F2_the_mark_is_bars_apis_own_judged_as_the_evening_d_judges_it(monkeypatch):
    from api.services import bars_live_store, data_sync, ffseed_dfirst
    monkeypatch.setattr(sv, "daily_final", _DAILY_FINAL)         # (the autouse fixture stands in for it)
    at = ffseed_dfirst._ts_et(ASOF, ffseed_dfirst.POLL_END_MIN) + 600.0
    mark = bars_live_store.final_mark(int(ASOF.strftime("%Y%m%d")), at, 5, 3, 12000)
    asked = []
    monkeypatch.setattr(data_sync, "get_bytes", lambda key: asked.append(key) or mark)
    assert sv.daily_final(ASOF) == (None, at) and asked == [bars_live_store.FINAL_MARK_KEY]
    why, when = sv.daily_final(ASOF - timedelta(days=1))
    assert why == f"bars-api's final mark is of {ASOF.isoformat()!r}, not {(ASOF - timedelta(days=1)).isoformat()}" and when == 0.0
    early = bars_live_store.final_mark(int(ASOF.strftime("%Y%m%d")), at - 3600.0, 5, 3, 12000)
    monkeypatch.setattr(data_sync, "get_bytes", lambda key: early)
    assert sv.daily_final(ASOF)[0] == "bars-api's final mark was written before its daily poll window closed"
    monkeypatch.setattr(data_sync, "get_bytes", lambda key: None)
    assert sv.daily_final(ASOF) == ("bars-api has published no final mark", 0.0)

    def boom(key):
        raise OSError("R2 is away")
    monkeypatch.setattr(data_sync, "get_bytes", boom)
    assert sv.daily_final(ASOF) == ("bars-api's final mark could not be read (OSError)", 0.0), "unreadable: not final"


# ---- B (review M7 of #6670): the budget counts the check and the step's own work, not the waits alone -------------

def test_B1_the_check_of_one_pack_comes_out_of_the_budget_the_next_pack_waits_with(caplog):
    names = ("AAA", "BBB", "CCC")
    table = {(sym, tf): rows for sym in names for tf, rows in (("15", _five(step=15)), ("5", _five()))}
    door = Door(latency=1.0)
    for sym in names:
        door.rows[(sym, "15")], door.rows[(sym, "5")] = _five(vol=4321, step=15), _five(vol=4321)
    f = _factory(door, "on", budget=8.0)
    with caplog.at_level(logging.WARNING):
        _build(table, served=f, tfs=("15", "5"))                 # the build takes the 15m pack first, then the 5m
    run = f.runs[0]
    first, second = run.report["15"], run.report["5"]
    # 15m: 3 s of reads, then 3 s of its check: 6 of the 8 are spent before the 5m pack's turn
    assert first["waited_s"] == 3.0 and first["check"]["same"] == 3 and first["replaced"] == 3
    assert second["waited_s"] == 2.0 and second["kept"] == {"unread": 1} and second["replaced"] == 2
    assert run._budget_left == 0.0 and run._waited == 5.0
    assert run.spent_s == 10.0, "what the step took of the build's thread: the 5m's own check, past the budget, too"
    done = json.loads(next(r.getMessage() for r in caplog.records if " done: " in r.getMessage()).split(" done: ", 1)[1])
    assert done["waited_s"] == 5.0 and done["spent_s"] == 8.0 and done["budget_s"] == 8.0
