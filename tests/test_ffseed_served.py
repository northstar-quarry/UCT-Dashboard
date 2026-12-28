"""ONE SOURCE, stage 1 (api/services/ffseed_served.py): the main device packs carry the rows bars-api serves.

What is pinned here, one rule of the design's containment table a test (each proven able to fail):
  S  the switch: unset or 0 the build is the build as it was, byte for byte; dry changes no published byte; 1 publishes
     the server's rows; only the nightly path passes it
  T  a record is TAKEN only when every check holds; a short, stale, other-basis, unencodable, bar-lacking or
     whole-contradicting answer keeps the worker's record, byte for byte, and is counted; no pack loses a symbol
  D  the daily: the tail joined to the worker's deeper rows by the seam rule; the version 1 copy's counts
  R  the reads: the door's own first reads, this module's User-Agent, 5 a second (3 in the overlap window), back-off on
     401 / 429 / 5xx / network, never an answer web gave, never in market hours, a stale-marked answer read twice,
     the read budget
  C  the check before publish reads the FINAL bytes: every replaced record decodes to the rows that were judged, and a
     sample of them is compared with a second answer's rows AS THEY CAME; a difference with an unmoved history_rev
     refuses the pack
  O  the one writer stands down for a pack published here; K  a known-wrong bar is never taken from the server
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
ASOF = date(2026, 11, 18)
NIGHT = datetime(2026, 11, 19, 4, 0, tzinfo=timezone.utc)        # 23:00 ET: closed, outside the overlap window
DAYS = [d for d in _trading_days(date(2026, 11, 2), 13) if d <= ASOF]
DEPTH = 200                                                       # 5m bars a symbol in these packs (78 a session)


@pytest.fixture(autouse=True)
def _offline(monkeypatch):
    """No test here reaches a vendor, R2 or the door; the switch and its knobs start unset."""
    def _no_vendor(session_iso):
        raise RuntimeError("offline in tests")
    monkeypatch.setattr(ffseed, "_massive_split_rows", _no_vendor)
    monkeypatch.setattr(ffseed, "_fmp_cached_splits", lambda sym: [])
    from api.services import data_sync
    monkeypatch.setattr(data_sync, "get_bytes", lambda key: None)

    def _no_door(path):
        raise AssertionError(f"a test reached the real door: {path}")
    monkeypatch.setattr(sv, "_http_get", _no_door)
    for k in ("FFSEED_SERVED", "FFSEED_SERVED_TFS", "FFSEED_SERVED_BUDGET_S", "FFSEED_SERVED_PACE", "FFSEED_SERVED_BASE",
              "FFSEED_DEPTH_D"):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setenv("FFSEED_DEPTH_5", str(DEPTH))


# ---- a stand-in door ------------------------------------------------------------------------------

def _ok(rows, rev=7, stale=False, edge="tier", **more):
    h = {"x-bars-edge": edge, "server-timing": 'bars;desc="%s";dur=5.1, ser;dur=0.2' % ("stale-swr" if stale else "sqlite")}
    if not edge:
        h.pop("x-bars-edge")
    return 200, h, json.dumps({"ticker": "X", "bars": rows, "history_rev": rev, **more}).encode()


class Door:
    """`/api/bars` as a table {(symbol, tf): rows}. Time moves only by `sleep` and by a read's `latency`."""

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
        self.calls.append((round(self.m, 6), sym, tf, path))
        self.sleep(self.latency)
        todo = self.script.get((sym, tf))
        if todo:
            r = todo.pop(0)
            if isinstance(r, Exception):
                raise r
            return r
        rows = self.rows.get((sym, tf))
        if rows is None:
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


def _five(mult=1.0, days=DAYS, vol=None, skip=()):
    """A 5m series as the store serves it (04:00-20:00 ET), prices scaled by `mult`."""
    out = []
    for d in days:
        for b in _eth_day(d, 5):
            if b["t"] in skip:
                continue
            out.append({"t": b["t"], "o": round(b["o"] * mult, 4), "h": round(b["h"] * mult, 4),
                        "l": round(b["l"] * mult, 4), "c": round(b["c"] * mult, 4), "v": b["v"] if vol is None else vol})
    return out


def _rth(rows, n=DEPTH):
    return ffseed.select_window(rows, "5", n, int(ASOF.strftime("%Y%m%d")))


def _world(names=("AAA", "BBB", "CCC")):
    """The worker's 5m rows of `names`, and a door that answers the same rows with another volume (so every record
    differs from the worker's and is taken unless a test says otherwise)."""
    table = {(s, "5"): _five() for s in names}
    door = Door()
    for s in names:
        door.rows[(s, "5")] = _five(vol=4321)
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
    assert door.asked("AAA", "D")[0][3] == "/api/bars/AAA?tf=D&bars=600"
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
    r._finish(("5", "AAA", 0), r._parse(body, headers, "5"))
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
    assert run.reader.eta("60") == 2 / 5 and run.reader.eta("D") == (2 + 2 * 2) / 5      # a daily read is two GETs
    assert run.reader.eta("1") == (5 * 2 + 2 * 2) / 5 and run.reader.eta("W") == 0.0
    run.reader.wait("1", 1e9)
    assert [(c[2], c[1]) for c in door.calls] == [(tf, s) for tf in ("60", "D", "30", "15", "5", "1")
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
    f = _factory(door, "on", budget=5.0)
    built = _build(table, served=f, tfs=("5", "D"))
    five, daily = f.runs[0].report["5"], f.runs[0].report["D"]
    assert five["waited_s"] == 0.0 and five["kept"] == {"unread": 10} and five["not_waited"].startswith("its reads need about 6 s")
    assert built["packs"]["5"] == plain["packs"]["5"]
    assert 5.0 <= daily["waited_s"] <= 6.0 and "not_waited" not in daily and daily["replaced"] == 5
    assert daily["kept"] == {"unread": 5}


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
    table, door = _world(names)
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
    table, door = _world(names)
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
    table2, door2 = _world(names)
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
    table3, door3 = _world(names)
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
