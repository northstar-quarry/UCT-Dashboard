"""ONE SOURCE, slice A (api/services/ffseed_served.py): the ext list's regular packs take the server's rows too.

What is pinned here (each proven able to fail):
  E1-E4   which packs a build takes (FFSEED_SERVED_PACKS): by default the main packs alone; an ext pack named goes
          through the same step, by the same rules and the same check; one not named is the worker's and says so
  E5      nothing is carried between builds
  E6      the direct door: bars-api's own address, the service bearer sent there and nowhere else
  E7-E8   too many vendor fetches halve the pace; a deadline ends the reads
  E9-E11  the dry pass that publishes nothing: when it is due, that it uploads nothing, the builder loop's turn
  E12     the version 1 copy of an ext daily pack keeps exact counts
  E6b     (review M6a) a refused bearer on the direct door is a failed try, never "not public"
  E13-E14 (review M6b) the pass ends before the builder loop's next step is due, and is not begun while one waits
  E13b    a weekday without a session: the pass waits for the end of the market hours instead of being cut by them
  E17     (review P2 of #6773) an ext pack read in part stays the worker's whole while the one writer writes
"""
import hashlib
import json
import logging
import time
from datetime import date, datetime, timezone

import pytest

from api.services import ffseed, ffseed_format as fmt, ffseed_served as sv
from tests.test_ffseed import _ALL, _fake_read
from tests.test_ffseed_served import (ASOF, DAYS, DEPTH, LATER, NIGHT, Door, _bars, _build, _daily, _five,  # noqa: F401
                                      _offline, _ok, _published, _reader, _rth, _same_record)

MAIN, EXT = ("AAA", "BBB"), ("XXX", "YYY", "ZZZ")
_PASS_ROOM = sv.pass_room                                         # (the `due` fixture stands in for it)


@pytest.fixture(autouse=True)
def _knobs(monkeypatch):
    for k in ("FFSEED_SERVED_PACKS", "FFSEED_SERVED_DOOR", "FFSEED_SERVED_PASS", "FFSEED_SERVED_PASS_MAX_S",
              "RAILWAY_SERVICE_BARS_API_URL", "PUSH_SECRET", "ONE_WRITER_PUBLISH"):
        monkeypatch.delenv(k, raising=False)


def _world():
    table = {(s, "5"): _five() for s in MAIN + EXT}
    door = Door()
    for s in MAIN + ("XXX",):
        door.rows[(s, "5")] = _five(vol=4321)                    # other volumes: taken
    door.rows[("YYY", "5")] = _five(vol=4321, days=DAYS[-2:])    # a short answer: kept
    return table, door                                           # ZZZ: no answer at all


def _served(door, how="on", **more):
    """`ffseed.build`'s `served` as the nightly path's (`_begin`: the packs FFSEED_SERVED_PACKS names), on `door`."""
    runs = []

    def served(asof, build, by_pack):
        run = sv._begin(asof, build, by_pack, how, order=lambda a, syms: list(syms), splits=lambda s, rows: [],
                        fetch=door.fetch, now=door.now, mono=door.mono, sleep=door.sleep, threads=0, **more)
        if run is not None:
            runs.append(run)
        return run
    served.runs = runs
    return served


def _ext_build(table, served=None, **kw):
    return _build(table, served=served, syms=list(MAIN), ext_symbols=list(EXT), **kw)


# ---- which packs ---------------------------------------------------------------------------------------------

def test_E1_the_packs_knob(monkeypatch):
    assert sv.tf_of("5") == "5" and sv.tf_of("ext/60") == "60" and sv.is_ext("ext/D") and not sv.is_ext("D")
    assert sv.packs() == ("main",) and sv.wanted("5") and not sv.wanted("ext/5") and not sv.ext_named()
    monkeypatch.setenv("FFSEED_SERVED_PACKS", " Main , EXT ")
    assert sv.packs() == ("main", "ext") and sv.wanted("5") and sv.wanted("ext/5") and sv.ext_named()
    monkeypatch.setenv("FFSEED_SERVED_PACKS", "ext/30, EXT/d ,ext/W,foo,ext/")
    assert sv.packs() == ("ext/30", "ext/D") and sv.ext_named()
    assert sv.wanted("ext/30") and sv.wanted("ext/D") and not sv.wanted("ext/5") and not sv.wanted("5")
    monkeypatch.setenv("FFSEED_SERVED_PACKS", "main,ext")
    monkeypatch.setenv("FFSEED_SERVED_TFS", "D")                 # the timeframes knob narrows both families
    assert sv.wanted("D") and sv.wanted("ext/D") and not sv.wanted("5") and not sv.wanted("ext/5")
    assert not sv.wanted("W") and not sv.wanted("ext/W") and not sv.wanted("eth/5")


def test_E2_by_default_only_the_main_packs_are_taken():
    table, door = _world()
    plain = _ext_build(table)
    f = _served(door)
    built = _ext_build(table, served=f)
    assert built["packs"]["ext/5"] == plain["packs"]["ext/5"] and built["manifest"]["ext"] == plain["manifest"]["ext"]
    assert built["packs"]["5"] != plain["packs"]["5"]                      # stage 1, as before
    assert {c[1] for c in door.calls} == set(MAIN) and list(f.runs[0].report) == ["5"]


def test_E3_an_ext_pack_takes_the_servers_rows_by_the_same_rules(monkeypatch):
    monkeypatch.setenv("FFSEED_SERVED_PACKS", "main,ext")
    table, door = _world()
    plain = _ext_build(table)
    f = _served(door)
    built = _ext_build(table, served=f)
    data, e = built["packs"]["ext/5"], built["manifest"]["ext"]["5"]
    assert fmt.read_served(data, "XXX") == _rth(door.rows[("XXX", "5")])              # the server's rows, bit for bit
    assert _same_record(data, plain["packs"]["ext/5"], "YYY") and _same_record(data, plain["packs"]["ext/5"], "ZZZ")
    assert set(fmt.read_trailer(data)["symbols"]) == set(EXT)                         # no symbol lost
    assert e["sha256"] == hashlib.sha256(data).hexdigest() and e["bytes"] == len(data) and e["key"].endswith("/ext/5.ffs")
    rep = f.runs[0].report["ext/5"]
    assert (rep["replaced"], rep["kept"], rep["result"]) == (1, {"no_rows": 1, "short": 1}, "published")
    assert rep["check"]["sample"] == 1 and rep["check"]["same"] == 1 and len(door.asked("XXX")) == 2   # the same check
    assert f.runs[0].report["5"]["replaced"] == 2                                     # and the main pack with it
    firsts = list(dict.fromkeys(c[1] for c in door.calls))
    assert firsts[:2] == list(MAIN) and set(firsts[2:]) == set(EXT)                   # the main packs are read first
    assert f.runs[0].reader.eta("ext/5") == 0.0 and f.runs[0].read_tfs == ("5", "ext/5")


def test_E4_an_ext_pack_the_list_does_not_name_is_the_workers_own_and_says_so(monkeypatch, caplog):
    monkeypatch.setenv("FFSEED_SERVED_PACKS", "main,ext/60")                          # the ext list is on, 5m is not in it
    table, door = _world()
    plain = _ext_build(table)
    f = _served(door)
    with caplog.at_level(logging.WARNING):
        built = _ext_build(table, served=f)
    assert built["packs"]["ext/5"] == plain["packs"]["ext/5"] and not any(c[1] in EXT for c in door.calls)
    assert f.runs[0].report["ext/5"] == {"symbols": 3, "result": "not read in this build: the worker's own rows"}
    said = [r.getMessage() for r in caplog.records if "tf=ext/5" in r.getMessage()]
    assert len(said) == 1 and "not read in this build" in said[0] and "3 symbols" in said[0]
    done = next(r.getMessage() for r in caplog.records if " done: " in r.getMessage())
    assert ('"ext/5": {"got": {"back_to_worker": 0, "confirmed": 0, "server": 0}, "kept": null, '
            '"result": "not read in this build: the worker\'s own rows"') in done


def test_E5_nothing_is_carried_from_one_build_to_the_next(monkeypatch):
    """A record taken in one build is in no later pack unless that build read it again (a main pack's record: read
    in full, or confirmed by its short read: the keep, E16; an ext pack's: read in full)."""
    table, door = _world()
    plain = _ext_build(table)
    monkeypatch.setenv("FFSEED_SERVED_PACKS", "main,ext")
    first = _ext_build(table, served=_served(door))
    assert first["packs"]["ext/5"] != plain["packs"]["ext/5"]
    door.rows.clear()                                                                  # the next build reads nothing
    later = _ext_build(table, served=_served(door))
    assert later["packs"] == plain["packs"] and later["manifest"] == plain["manifest"]


# ---- the door ------------------------------------------------------------------------------------------------

def test_E6_the_direct_door_is_bars_apis_own_address_and_the_bearer_goes_nowhere_else(monkeypatch, caplog):
    import requests
    assert sv.door() == ("https://uctintelligence.com", False)
    monkeypatch.setenv("FFSEED_SERVED_DOOR", "direct")
    with caplog.at_level(logging.WARNING):
        assert sv.door() == ("https://uctintelligence.com", False)                    # no address named: the public door
    assert any("RAILWAY_SERVICE_BARS_API_URL is not set" in r.getMessage() for r in caplog.records)
    monkeypatch.setenv("RAILWAY_SERVICE_BARS_API_URL", "bars-api-x.up.railway.app")
    assert sv.door() == ("https://bars-api-x.up.railway.app", True)
    monkeypatch.undo()                                                                 # (the autouse fixtures' stand-ins)
    seen = []

    class Resp:
        status_code, headers, content = 200, {}, b"{}"

    def get(self, url, **kw):
        seen.append((url, {**dict(self.headers), **(kw.get("headers") or {})}))
        return Resp()
    monkeypatch.setattr(requests.Session, "get", get)
    monkeypatch.setattr(sv, "_tls", type(sv._tls)())
    monkeypatch.setenv("PUSH_SECRET", "s3cr3t-for-the-tier")
    monkeypatch.delenv("FFSEED_SERVED_DOOR", raising=False)
    monkeypatch.delenv("FFSEED_SERVED_BASE", raising=False)
    sv._http_get("/api/bars/AAPL?tf=D&bars=600")                                       # the public door: no credential
    monkeypatch.setenv("FFSEED_SERVED_DOOR", "direct")
    monkeypatch.setenv("RAILWAY_SERVICE_BARS_API_URL", "bars-api-x.up.railway.app")
    sv._http_get("/api/bars/AAPL?tf=D&bars=600")
    (edge_url, edge_h), (tier_url, tier_h) = seen
    assert edge_url.startswith("https://uctintelligence.com/") and "s3cr3t" not in json.dumps(edge_h)
    assert tier_url == "https://bars-api-x.up.railway.app/api/bars/AAPL?tf=D&bars=600" and "s3cr3t-for-the-tier" in json.dumps(tier_h)
    assert edge_h["User-Agent"] == tier_h["User-Agent"] == sv.USER_AGENT
    # its answers carry no edge stamp: taken only when the door IS bars-api
    for direct, ok in ((True, True), (False, False)):
        door = Door(latency=0.0)
        door.script[("AAA", "5")] = [_ok(_bars(), edge="")] * 4
        r = _reader(door, [("5", "AAA")], direct=direct)
        r.wait("5", 1e9)
        assert r.answer("5", "AAA").ok is ok


def test_E6b_a_refused_bearer_on_the_direct_door_is_a_failed_try_never_not_public():
    """(review M6a) No edge stamps an answer of bars-api's own address, so a 401 there read as "the edge keeps this
    ticker from bars-api": two GETs and a 5 s pause a record, never a back-off, never the breaker: the pass crawled."""
    door = Door(latency=0.0)
    door.script[("AAA", "5")] = [(401, {}, b'{"detail":"origin gate"}')] * 9
    r = _reader(door, [("5", "AAA")], direct=True)
    r.wait("5", 1e9)
    assert r.answer("5", "AAA").why == "http" and len(door.calls) == sv.ATTEMPTS
    assert r.n["direct_refused"] == sv.ATTEMPTS and r.n["backoff"] == sv.ATTEMPTS and r.n["bare_401"] == 0
    gaps = [round(b[0] - a[0], 3) for a, b in zip(door.calls, door.calls[1:])]
    assert gaps == [5.0, 15.0, 45.0], "the back-off of any failed try"
    # every symbol refused: the breaker ends the reads (the third burst), as for any failing door
    door = Door(latency=0.0)
    jobs = [("5", f"S{i:02d}") for i in range(40)]
    for _tf, s_ in jobs:
        door.script[(s_, "5")] = [(403, {}, b"")] * 9
    r = _reader(door, jobs, direct=True)
    r.wait("5", 1e9)
    assert r.stopped == "door_failing" and r.n["bursts"] == sv.BREAKER_TRIPS and r.n["bare_401"] == 0
    # CONTROL: the public door, the same answer: the edge never asked bars-api for this ticker (stage 1's rule)
    door = Door(latency=0.0)
    door.script[("AAA", "5")] = [(401, {}, b"")] * 9
    r = _reader(door, [("5", "AAA")])
    r.wait("5", 1e9)
    assert r.answer("5", "AAA").why == "not_public" and len(door.calls) == 2 and r.n["direct_refused"] == 0


# ---- load ----------------------------------------------------------------------------------------------------

@pytest.mark.parametrize("fetches, slowed", [(11, 1), (10, 0)])
def test_E7_too_many_vendor_fetches_halve_the_pace(fetches, slowed):
    door = Door(latency=0.0)
    jobs = [("5", f"S{i:03d}") for i in range(sv.FETCH_WINDOW)]

    def fetch(path):
        i = int(path.split("/api/bars/S")[1].split("?")[0])
        door.calls.append((door.m, i))
        layer = "sd-partial" if i < fetches else "sqlite"
        return 200, {"x-bars-edge": "tier", "server-timing": f'bars;desc="{layer}";dur=3.0'}, json.dumps({"bars": _bars()}).encode()
    r = sv.Reader(jobs, lambda rows, tf: rows, fetch=fetch, now=door.now, mono=door.mono, sleep=door.sleep, threads=0)
    r.wait("5", 1e9)
    assert r.n["fetches"] == fetches and r.n["fetch_slowed"] == slowed and r.pace() == (2.5 if slowed else 5.0)
    assert "stale-swr" not in sv.FETCH_LAYERS and "sqlite" not in sv.FETCH_LAYERS and "fetch" in sv.FETCH_LAYERS
    for i in range(sv.FETCH_WINDOW):                              # a second window of fetches: half the pace, no less
        r._parse(json.dumps({"bars": _bars()}).encode(), {"server-timing": 'bars;desc="fetch"'}, "5")
    assert r.n["fetch_slowed"] == 1 and r.pace() == 2.5


def test_E8_a_deadline_ends_the_reads():
    door = Door(latency=0.0)
    jobs = [("5", f"S{i}") for i in range(30)]
    for _tf, s in jobs:
        door.rows[(s, "5")] = _bars()
    r = _reader(door, jobs, deadline=door.now() + 1.0)
    r.wait("5", 1e9)
    assert r.stopped == "deadline" and len(door.calls) == 5 and r.answer("5", "S29") is None      # 5 a second, 1 s


# ---- the dry pass that publishes nothing ---------------------------------------------------------------------

SAT = datetime(2026, 11, 21, 12, 0, tzinfo=ffseed.ET)             # a Saturday: the newest closed session is Fri 11-20


@pytest.fixture
def due(monkeypatch, tmp_path):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setenv("FFSEED_SERVED_PASS", "2026-11-20#a")
    monkeypatch.setattr(ffseed, "_read_marker", lambda: 20261120)
    monkeypatch.setattr(ffseed, "should_build", lambda now=None: False)
    monkeypatch.setattr(sv, "_pass_said", "")
    # (review M6b) the builder loop's next step is far away unless a test says otherwise (E13, E14)
    monkeypatch.setattr(sv, "pass_room", lambda asof, now=None: (40 * 3600.0, "the next session's 04:00 ET"))
    return tmp_path


def test_E9_when_a_dry_pass_is_due(monkeypatch, due):
    assert sv.pass_due(SAT) == date(2026, 11, 20)
    for value in ("", "soon", "2026-11-19", "2026-11-23"):                             # unset, unreadable, not the newest session
        monkeypatch.setenv("FFSEED_SERVED_PASS", value)
        assert sv.pass_due(SAT) is None, value
    monkeypatch.setenv("FFSEED_SERVED_PASS", "2026-11-20#a")
    assert sv.pass_due(datetime(2026, 11, 23, 10, 0, tzinfo=ffseed.ET)) is None         # Monday 15:00Z: market hours
    monkeypatch.setattr(ffseed, "_read_marker", lambda: 20261119)                       # its build is not out yet
    assert sv.pass_due(SAT) is None
    monkeypatch.setattr(ffseed, "_read_marker", lambda: 20261120)
    monkeypatch.setattr(ffseed, "should_build", lambda now=None: True)                  # a build is due: that first
    assert sv.pass_due(SAT) is None
    monkeypatch.setattr(ffseed, "should_build", lambda now=None: False)
    assert sv._spend_pass("2026-11-20#a") and sv.pass_due(SAT) is None                  # run before: once a value
    monkeypatch.setenv("FFSEED_SERVED_PASS", "2026-11-20#b")
    assert sv.pass_due(SAT) == date(2026, 11, 20)                                       # another suffix: once more


@pytest.mark.parametrize("switch", [None, "0", "1"])
def test_E10_the_dry_pass_judges_every_named_pack_and_publishes_nothing(monkeypatch, due, caplog, switch):
    from api.services import data_sync
    if switch is not None:
        monkeypatch.setenv("FFSEED_SERVED", switch)
    monkeypatch.setenv("FFSEED_SERVED_PACKS", "main,ext")
    table, door = _world()
    uploads, order = [], []
    monkeypatch.setattr(data_sync, "put_bytes", lambda *a, **k: uploads.append(a[0]) or True)
    monkeypatch.setattr(data_sync, "credentials_ok", lambda: True)
    real_build, real_run = ffseed.build, sv.Run

    def build(**kw):
        order.append((kw.get("ext_symbols", "all"), sv._pass_spent(), ffseed.building(), len(door.calls)))
        assert kw["asof"] == date(2026, 11, 20)                   # the session the pass was asked for
        return real_build(**{"tfs": ["5"], "symbols": list(MAIN), "ext_symbols": list(EXT), "read": _fake_read(table),
                             "now": NIGHT, "min_symbols": 1, "complete": _ALL, **kw, "asof": ASOF})    # (this table ends on ASOF)
    monkeypatch.setattr(ffseed, "build", build)
    monkeypatch.setattr(sv, "Run", lambda *a, **k: real_run(*a, **{
        **k, "order": lambda _a, syms: list(syms), "splits": lambda s, rows: [], "fetch": door.fetch, "now": door.now,
        "mono": door.mono, "sleep": door.sleep, "threads": 0, "deadline": None}))
    with caplog.at_level(logging.WARNING):
        out = sv.run_pass(date(2026, 11, 20))
    # two stages, each its own build: the main packs with no ext symbol, then the ext packs (2026-12-29: the main packs'
    # verdicts are in before the first ext read). Recorded as run BEFORE the work; the builder is busy throughout
    assert [o[:3] for o in order] == [([], "2026-11-20#a", True), ("all", "2026-11-20#a", True)]
    n = order[1][3]
    assert {c[1] for c in door.calls[:n]} == set(MAIN) and {c[1] for c in door.calls[n:]} == set(EXT)
    assert uploads == [] and not ffseed.building()                # nothing uploaded, named or pruned
    assert out["5"]["result"] == "dry: would publish" and out["5"]["replaced"] == 2
    assert out["ext/5"]["result"] == "dry: would publish" and out["ext/5"]["kept"] == {"no_rows": 1, "short": 1}
    lines = [r.getMessage() for r in caplog.records]
    assert any("dry pass of as-of 2026-11-20 begins" in x and "nothing is published" in x for x in lines)
    assert any("[ffseed-served] dry tf=ext/5" in x for x in lines) and not any("[ffseed-served] on " in x for x in lines)
    assert sv.pass_due(SAT) is None                               # and never twice for one value


def test_E10b_a_pass_that_cannot_be_recorded_or_cannot_build_never_raises(monkeypatch, due, tmp_path):
    called = []
    monkeypatch.setattr(ffseed, "build", lambda **kw: called.append(1))
    blocked = tmp_path / "a-file"
    blocked.write_text("x")
    monkeypatch.setenv("DATA_DIR", str(blocked))                  # the record cannot be written: no pass (never a loop)
    assert sv.run_pass(date(2026, 11, 20)) is None and called == []
    monkeypatch.setenv("DATA_DIR", str(tmp_path))

    def boom(**kw):
        raise ffseed.SeedBuildError("tf D: 0 symbols")
    monkeypatch.setattr(ffseed, "build", boom)
    assert sv.run_pass(date(2026, 11, 20)) is None and not ffseed.building()


def test_E11_the_builder_loop_runs_a_due_pass_only_when_no_build_is_due(monkeypatch):
    from api.services import data_sync, ffseed_intraday, ffseed_onemin
    ran = []
    monkeypatch.setattr(data_sync, "credentials_ok", lambda: True)
    monkeypatch.setattr(ffseed, "withdraw_npd_if_off", lambda: None)
    monkeypatch.setattr(ffseed, "forced_rebuild_due", lambda now=None: None)
    monkeypatch.setattr(ffseed, "gated_retry_due", lambda now=None: None)
    monkeypatch.setattr(ffseed, "nightly", lambda asof, **kw: ran.append(("nightly", asof)) or {"tfs": {}})
    monkeypatch.setattr(ffseed_onemin, "pass_due", lambda now: ran.append(("1m-due",)) and None)
    monkeypatch.setattr(ffseed_onemin, "catchup_due", lambda now: None)
    monkeypatch.setattr(ffseed_intraday, "eth_catchup_due", lambda now: None)
    monkeypatch.setattr(sv, "pass_due", lambda now=None: date(2026, 11, 20))
    monkeypatch.setattr(sv, "run_pass", lambda asof: ran.append(("pass", asof)))
    monkeypatch.setattr(ffseed, "should_build", lambda now=None: True)
    ffseed.tick(SAT)
    assert [r[0] for r in ran] == ["nightly"]                     # a build that is due comes first
    ran.clear()
    monkeypatch.setattr(ffseed, "should_build", lambda now=None: False)
    assert ffseed.tick(SAT) is None and ran == [("pass", date(2026, 11, 20))]          # the pass is the whole turn
    ran.clear()
    monkeypatch.setattr(sv, "pass_due", lambda now=None: None)
    ffseed.tick(SAT)
    assert ran == [("1m-due",)]                                   # no pass: the loop's turn as before

    def broken(now=None):
        raise RuntimeError("the pass's own fault")
    monkeypatch.setattr(sv, "pass_due", broken)
    ran.clear()
    ffseed.tick(SAT)
    assert ran == [("1m-due",)]                                   # and its fault never costs the loop its turn


def test_E12_the_version_1_copy_of_an_ext_daily_keeps_exact_counts(monkeypatch):
    monkeypatch.setenv("FFSEED_SERVED_PACKS", "main,ext")
    worker = _daily(700, end=date(1971, 6, 30)) + _daily(900)     # an ext symbol whose series starts before 1970
    tail = sorted({b["t"]: b for b in [dict(b, v=2222) for b in worker[-600:]]
                   + [dict(worker[-300], t="2025-01-01", v=7)]}.values(), key=lambda b: b["t"])
    table = {("AAA", "D"): _daily(), ("XXX", "D"): worker}
    door = Door()
    door.rows[("AAA", "D")] = _daily(vol=2222)[-600:]
    door.rows[("XXX", "D")] = tail
    f = _served(door)
    built = ffseed.build(tfs=["D"], symbols=["AAA"], ext_symbols=["XXX"], asof=ASOF, read=_fake_read(table), now=NIGHT,
                         min_symbols=1, complete=_ALL, served=f)
    m, packs = built["manifest"], built["packs"]
    assert f.runs[0].report["ext/D"]["t_base_replaced"] == 1 and f.runs[0].report["ext/D"]["bars"]["added"] == 1
    for entry, data in ((m["ext"]["D"], packs["ext/D"]), (m["v2"]["ext"]["D"], packs["v2/ext/D"])):
        tr = fmt.read_trailer(data)
        assert entry["bars"] == sum(e[2] for e in tr["symbols"].values()) and entry["sha256"] == hashlib.sha256(data).hexdigest()
    assert len(fmt.read_served(packs["v2/ext/D"], "XXX")) == len(worker) + 1


# ---- the pass ends before the builder loop's next step is due (review M6b of #6676) -----------------------------------

@pytest.fixture
def loop(monkeypatch, due):
    """The builder loop's other steps, none of them due: Saturday noon ET, the pre-open pass of Friday done."""
    from api.services import ffseed_eth, ffseed_intraday, ffseed_preopen
    monkeypatch.setattr(sv, "pass_room", _PASS_ROOM)
    monkeypatch.setattr(ffseed, "read_held", lambda: None)
    monkeypatch.setattr(ffseed, "_read_published_manifest", lambda: {"asof": "2026-11-20", "build": "B1", "tfs": {}})
    monkeypatch.setattr(ffseed_preopen, "enabled", lambda: True)
    monkeypatch.setattr(ffseed_preopen, "due", lambda now=None: None)
    monkeypatch.setattr(ffseed_preopen, "load_state", lambda: {"asof": "2026-11-20", "done": True})
    monkeypatch.setattr(ffseed_eth, "enabled", lambda: True)
    monkeypatch.setattr(ffseed_eth, "_held", lambda: {"asof": "2026-11-20", "build": "E1", "main_build": "B1", "tfs": {"1": {}}})
    monkeypatch.setattr(ffseed_eth, "rebuild_due", lambda asof, main, held, **kw: None)
    monkeypatch.setattr(ffseed_intraday, "cannot_run", lambda asof, ts: None)
    return monkeypatch


def test_E13_the_room_of_a_pass_is_the_time_to_the_builder_loops_next_step(loop):
    from api.services import ffseed_eth, ffseed_intraday, ffseed_preopen
    fri = date(2026, 11, 20)
    mon_4am = datetime(2026, 11, 23, 4, 0, tzinfo=ffseed.ET)
    room, what = sv.pass_room(fri, SAT)
    assert room == (mon_4am - SAT).total_seconds() == ffseed_intraday.gap_end(fri) - SAT.timestamp()
    assert what == "the next session's 04:00 ET" and sv.pass_due(SAT) == fri
    # the pre-open pass of the session has not run: the pass must end before it starts (Saturday 01:30 ET)
    loop.setattr(ffseed_preopen, "load_state", lambda: {})
    night = datetime(2026, 11, 20, 20, 20, tzinfo=ffseed.ET)               # Friday 20:20 ET (were the build out so soon)
    room, what = sv.pass_room(fri, night)
    assert room == 5 * 3600 + 600 and what == "the pre-open pass's start" and sv.pass_due(night) == fri
    for h, m, left in ((23, 0, 150), (0, 45, 45)):                         # the night's real hours: too near
        late = datetime(2026, 11, 20 + (h == 0), h, m, tzinfo=ffseed.ET)
        assert sv.pass_room(fri, late)[0] == left * 60 and sv.pass_due(late) is None
    # ...and says so ONCE, however many turns ask (the reason names the step, never a number of seconds)
    said = []
    loop.setattr(sv.log, "warning", lambda msg, *a: said.append(msg % a))
    loop.setattr(sv, "_pass_said", "")
    for minute in (45, 46, 50, 59):
        assert sv.pass_due(datetime(2026, 11, 21, 0, minute, tzinfo=ffseed.ET)) is None
    assert said == ["[ffseed-served] FFSEED_SERVED_PASS=2026-11-20#a: no pass now (the builder loop's next step is too "
                    "near: the pre-open pass's start)"]
    loop.setattr(ffseed_preopen, "load_state", lambda: {"asof": "2026-11-20", "done": False, "tries": ffseed_preopen.MAX_TRIES})
    assert sv.pass_room(fri, night)[1] == "the next session's 04:00 ET", "out of turns: it will not run"
    # another step of the loop is due or waiting NOW: no pass
    for patch, why in (
            ((ffseed, "read_held", lambda: {"manifest": {}}), "a held rebuild waits for its W / M"),
            ((ffseed_preopen, "due", lambda now=None: fri), "the pre-open pass is due"),
            ((ffseed_eth, "_held", lambda: None), "the extended-hours packs of the published session are not out yet"),
            ((ffseed_eth, "_held", lambda: {"asof": "2026-11-19"}), "the extended-hours packs of the published session are not out yet"),
            ((ffseed_eth, "rebuild_due", lambda asof, main, held, **kw: ("main", ["5"])), "the extended-hours packs are to be built again"),
            ((ffseed, "read_held", lambda: 1 / 0), "the builder loop's next step could not be read")):
        with loop.context() as m:
            m.setattr(*patch)
            assert sv.pass_room(fri, SAT) == (0.0, why) and sv.pass_due(SAT) is None, why
    assert sv.pass_due(SAT) == fri
    # the extended-hours packs out of tries, or switched off, wait for nothing
    with loop.context() as m:
        m.setattr(ffseed_eth, "_held", lambda: None)
        m.setitem(ffseed_eth._tries, "2026-11-20", ffseed_eth.MAX_TRIES)
        assert sv.pass_room(fri, SAT)[0] > 0
        m.setitem(ffseed_eth._tries, "2026-11-20", 0)
        m.setattr(ffseed_eth, "enabled", lambda: False)
        assert sv.pass_room(fri, SAT)[0] > 0
    # the next market hours bound it too (a session whose 04:00 ET is further away than Monday 14:30Z: none here, so
    # the bound is asked directly)
    loop.setattr(ffseed_intraday, "gap_end", lambda asof: SAT.timestamp() + 30 * 86400)
    room, what = sv.pass_room(fri, SAT)
    assert what == "the next market hours" and room == (datetime(2026, 11, 23, 14, 30, tzinfo=timezone.utc) - SAT).total_seconds()


def test_E13b_on_a_weekday_without_a_session_the_pass_waits_for_the_end_of_the_market_hours(loop):
    """New Year's Day, Friday 2027-01-01, the dry pass before the switch-on. The pre-open pass of 12-31 reads every
    symbol on a closed day and ends between 12:40 and 13:35Z (the worker's logs of 12-19 and 12-25). Every served read
    stops at 14:30Z, session or not: a pass begun then (one hour of room was enough until 2026-12-29) is cut after an
    hour with its value spent, and the packs it was for are never judged. It waits for 21:00Z, by itself."""
    from api.services import ffseed_eth, ffseed_preopen
    thu = date(2026, 12, 31)
    loop.setenv("FFSEED_SERVED_PASS", "2026-12-31")
    loop.setattr(ffseed, "_read_marker", lambda: 20261231)
    loop.setattr(ffseed, "_read_published_manifest", lambda: {"asof": "2026-12-31", "build": "B1", "tfs": {}})
    loop.setattr(ffseed_eth, "_held", lambda: {"asof": "2026-12-31", "build": "E1", "main_build": "B1", "tfs": {"1": {}}})
    assert not ffseed.is_trading_day(date(2027, 1, 1)) and ffseed.next_session(thu) == date(2027, 1, 4)

    def at(day, h, m):
        return datetime(2027, 1, day, h, m, tzinfo=timezone.utc).astimezone(ffseed.ET)
    # Thursday night, every pack out: the pre-open pass begins in two hours
    loop.setattr(ffseed_preopen, "load_state", lambda: {})
    assert sv.pass_room(thu, at(1, 4, 30)) == (2 * 3600.0, "the pre-open pass's start") and sv.pass_due(at(1, 4, 30)) is None
    # Friday, that pass out: the market hours of a weekday are next, and then now
    loop.setattr(ffseed_preopen, "load_state", lambda: {"asof": "2026-12-31", "done": True})
    for h, m, left in ((12, 40, 110), (13, 25, 65)):                       # (more than an hour: enough, before)
        assert sv.pass_room(thu, at(1, h, m)) == (left * 60.0, "the next market hours") and sv.pass_due(at(1, h, m)) is None
    assert sv.pass_due(at(1, 14, 30)) is None and sv.pass_due(at(1, 20, 59)) is None
    # 21:00Z: due with the same value, unspent, and nothing cuts it
    room, what = sv.pass_room(thu, at(1, 21, 0))
    assert sv.pass_due(at(1, 21, 0)) == thu and what == "the next session's 04:00 ET"
    assert room == 60 * 3600.0 > sv.PASS_MAX_S + sv.PASS_MARGIN_S
    # the keep's rehearsal of Sunday (another value, `#keep`) has its room too
    loop.setenv("FFSEED_SERVED_PASS", "2026-12-31#keep")
    assert sv.pass_due(at(3, 5, 35)) == thu and sv.pass_room(thu, at(3, 5, 35))[0] > sv.PASS_MAX_S + sv.PASS_MARGIN_S


def test_E14_a_pass_reads_no_longer_than_its_room_and_is_not_spent_when_it_is_not_begun(monkeypatch, due, caplog):
    seen = []
    monkeypatch.setattr(ffseed, "build", lambda **kw: seen.append(kw["served"](date(2026, 11, 20), "B", {"5": ["AAA"]})))
    monkeypatch.setattr(sv, "_begin", lambda a, build, by_pack, how, **kw: seen.append((how, kw)) or None)
    t0 = time.time()
    monkeypatch.setattr(sv, "pass_room", lambda asof, now=None: (6 * 3600.0, "the pre-open pass's start"))
    with caplog.at_level(logging.WARNING):
        sv.run_pass(date(2026, 11, 20))
    how, kw = seen[0]
    assert how == "dry" and 6 * 3600 - sv.PASS_MARGIN_S == 19800 and 19790 < kw["budget"] <= 19800
    assert t0 + 19800 <= kw["deadline"] <= time.time() + 19800, "the reads end half an hour before that step"
    assert any("reads for at most 19800 s: the pre-open pass's start is 21600 s away" in r.getMessage() for r in caplog.records)
    assert sv._pass_spent() == "2026-11-20#a"
    # too little room: not begun, and the value is NOT spent (the same value runs on a later turn)
    monkeypatch.setenv("FFSEED_SERVED_PASS", "2026-11-20#b")
    monkeypatch.setattr(sv, "pass_room", lambda asof, now=None: (sv.PASS_MIN_S - 1.0, "the pre-open pass's start"))
    n = len(seen)
    assert sv.run_pass(date(2026, 11, 20)) is None and len(seen) == n and sv._pass_spent() == "2026-11-20#a"
    assert sv.PASS_MIN_S == 5 * 3600 and sv.PASS_MARGIN_S == 1800


# ---- the review fixes of stage 1 hold for an ext pack (its key is `ext/<tf>`, its timeframe `<tf>`) -------------------

def test_E15_an_ext_pack_passes_the_known_wrong_list_and_the_manifest_says_it_was_served(monkeypatch, tmp_path):
    from api.services import ffseed_known_wrong as kw, one_writer
    monkeypatch.setenv("FFSEED_SERVED_PACKS", "main,ext")
    table, door = _world()
    bar = _rth(_five())[-40]
    spike = round(bar["h"] + 3.5, 4)
    door.rows[("XXX", "5")] = [dict(b, h=spike, v=4321) if b["t"] == bar["t"] else dict(b, v=4321) for b in _five()]
    p = tmp_path / "known-wrong.json"
    p.write_text(json.dumps({"fix": {}, "out": {}, "bad_print": {"XXX": [[bar["t"] + 60, spike, None]]}}))
    monkeypatch.setattr(kw, "PATH", str(p))
    plain = _ext_build(table)
    f = _served(door)
    built = _ext_build(table, served=f)
    rep = f.runs[0].report["ext/5"]
    assert rep["kept"] == {"known_wrong": 1, "no_rows": 1, "short": 1} and rep["names"]["known_wrong"] == ["XXX"]
    assert built["packs"]["ext/5"] == plain["packs"]["ext/5"] and "served" not in built["manifest"]["ext"]["5"]
    # the list aside, the ext pack is served, and the one writer stands down for it as for a main pack
    monkeypatch.setattr(kw, "PATH", str(tmp_path / "none.json"))
    built = _ext_build(table, served=_served(door))
    e = built["manifest"]["ext"]["5"]
    assert e["served"] == {"records": 1, "replaced": 1, "of": 3} and one_writer.stood_down(e)
    assert one_writer.stood_down(built["manifest"]["tfs"]["5"])


# ---- THE KEEP (review H2 of #6670) is the main packs' alone, and a dry pass rehearses it ------------------------------

def test_E16_a_rebuild_keeps_the_main_packs_records_and_reads_an_ext_packs_in_full(monkeypatch):
    """The worker keeps a copy of each main pack (the delta's base), none of an ext pack: there is nothing to keep an
    ext record from."""
    monkeypatch.setenv("FFSEED_SERVED_PACKS", "main,ext")
    table, door = _world()
    first = _ext_build(table, served=_served(door))
    _published(monkeypatch, first)
    assert first["manifest"]["ext"]["5"]["served"] and first["manifest"]["tfs"]["5"]["served"]
    door2 = Door(at=LATER)
    door2.rows = dict(door.rows)
    f = _served(door2)
    again = ffseed.build(tfs=["5"], symbols=list(MAIN), ext_symbols=list(EXT), asof=ASOF, read=_fake_read(table),
                         now=LATER, min_symbols=1, complete=_ALL, served=f)
    short = f"bars={sv.CONFIRM_BARS['5']}"
    for sym in MAIN:                                             # a main record: ONE short read, the night's record again
        (call,) = door2.asked(sym)
        assert short in call[3] and "rth_rows" not in call[3]
        assert _same_record(again["packs"]["5"], first["packs"]["5"], sym)
    assert all("rth_rows=1000" in c[3] for c in door2.asked("XXX")) and len(door2.asked("XXX")) == 2   # read, and checked
    main, ext = f.runs[0].report["5"], f.runs[0].report["ext/5"]
    assert main["keep"]["carried"] == 2 and main["keep"]["from"] == first["manifest"]["build"]
    assert "keep" not in ext and ext["replaced"] == 1 and ext["check"]["sample"] == 1
    assert sv.load_keep(ASOF, ["5", "ext/5"])[0].keys() == {"5"}
    # A DRY PASS OF THE PUBLISHED SESSION REHEARSES IT: the same confirmations and judges, nothing published, and no
    # sidecar of its own
    door3 = Door(at=LATER)
    door3.rows = dict(door.rows)
    dry = _served(door3, "dry")
    later = ffseed.build(tfs=["5"], symbols=list(MAIN), ext_symbols=list(EXT), asof=ASOF, read=_fake_read(table),
                         now=LATER + (LATER - NIGHT), min_symbols=1, complete=_ALL, served=dry)
    rep = dry.runs[0].report["5"]
    assert rep["keep"]["carried"] == 2 and rep["result"] == "dry: would publish"
    assert "served" not in later["manifest"]["tfs"]["5"] and "served" not in later["manifest"]["ext"]["5"]
    from pathlib import Path
    assert not Path(sv.side_path(later["manifest"]["build"], "5")).exists()
    # an ext pack leaves no sidecar: there is no copy of it to keep from
    assert Path(sv.side_path(first["manifest"]["build"], "5")).exists()
    assert not Path(sv.side_path(first["manifest"]["build"], "ext/5")).exists()
    # NOT BY ACCIDENT OF THERE BEING NO FILE: with the published MAIN pack's bytes and a sidecar planted under
    # the ext pack's key, an ext pack is still kept from nothing (its key is not a main pack's entry)
    m = first["manifest"]
    ffseed._cache_pack(m["build"], "ext/5", first["packs"]["5"])
    assert sv.write_side(m["build"], ASOF.isoformat(), "ext/5", {MAIN[0]: [7, None]}, 1.0, 1.0)
    assert sv.load_keep(ASOF, ["5", "ext/5"])[0].keys() == {"5"}


def test_E17_an_ext_pack_with_over_a_tenth_of_its_records_unread_stays_the_workers_whole(monkeypatch):
    """The one writer aligns bars-api to the rows of the wider list's packs too, and stands down for ALL of a pack's
    symbols at its first served record (tests/test_ffseed_served.py O3)."""
    from api.services import one_writer as ow
    monkeypatch.setenv("FFSEED_SERVED_PACKS", "main,ext")
    table, _door = _world()
    plain = _ext_build(table)

    def build(publishes):
        monkeypatch.setenv("ONE_WRITER_PUBLISH", publishes)
        door = Door()
        for s in MAIN + EXT:
            door.rows[(s, "5")] = _five(vol=4321)
        door.script[("ZZZ", "5")] = [(503, {"x-bars-edge": "tier", "retry-after": "4"}, b'{"bars":[],"warming":true}')]
        f = _served(door)
        return _ext_build(table, served=f), f.runs[0].report
    built, report = build("1")
    assert report["ext/5"]["result"].startswith("not taken: 1 of 3 records are not read at this pack's turn")
    assert report["ext/5"]["unread"] == 1 and built["packs"]["ext/5"] == plain["packs"]["ext/5"]
    assert built["manifest"]["ext"] == plain["manifest"]["ext"] and not ow.stood_down(built["manifest"]["ext"]["5"])
    assert report["5"]["replaced"] == 2 and ow.stood_down(built["manifest"]["tfs"]["5"]), "the main pack, read whole, is taken"
    built, report = build("0")                                    # its switch off: each record that is in is taken
    assert report["ext/5"]["replaced"] == 2 and report["ext/5"]["kept"] == {"warming": 1}
