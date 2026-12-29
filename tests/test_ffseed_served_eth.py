"""ONE SOURCE, the extended-hours packs of the main symbols (the `e` packs): api/services/ffseed_served.py `eth_step`,
called by `ffseed_eth.publish` before its uploads.

What is pinned here (each proven able to fail):
  G1  FFSEED_SERVED_PACKS names them (`eth`, `eth/<tf>`); unset, none is taken
  G2  the read is the chart's own first page: 960 rows at 1 / 5 / 15 / 30, 600 hours at 60, `session=eth`
  G3  a taken record is that page, NOT cut at the junk floor; a record that stays the worker's keeps the worker's floor
  G4  `judge_eth`: the worker's record is the reference; only a page that is not full and begins later is short
  G5  off: nothing runs; dry: every line, no byte changed
  G6  the check before publish reads the same request again; a bar of the answer the record lacks refuses the pack
  G7  the keep: a rebuild confirms the kept records with the short extended read; the 60m window is nine hours
  G8  a main build queues the reads, its close parks them, the extended publish takes them over; nobody: they end
  G9  `ffseed_eth.publish`: the uploaded bytes and the manifest entry are the pack with the server's rows; the delta
      clock does not count the step; the room is what the quiet gap leaves; a failure publishes the worker's packs
  G10 the one writer stands down for a served `e` pack (a 60m pack takes its 15m object's symbols with it)
  G11 the pre-open pass holds the step's seconds before its extended publish
  G16b a main rebuild that loses a main pack with no extended publish after it still leaves the `e` symbols out
"""
import hashlib
import json
from datetime import date, timedelta
from pathlib import Path

import pytest

from api.routers import bars as route          # noqa: F401 - imported before any test patches what it imports
from api.services import ffseed, ffseed_eth as eth, ffseed_format as fmt, ffseed_served as sv, one_writer as ow
from tests.test_ffseed_eth import ASOF, NOW, YES, _fake_read, _main, _rows, r2          # noqa: F401 - `r2`: a fixture
from tests.test_ffseed_served import Door, _ok, _same_record

REPO = Path(__file__).resolve().parents[1]
FLOOR = date(2026, 11, 16)                      # the worker's records hold the sessions 11-16, 11-17, 11-18
SYMS = ("AAA", "BBB", "CCC")
STORED = {"1": 2, "5": 8, "15": 45, "30": 22}   # sessions of each stored series, on the worker and on the server
PER_DAY = {"1": 960, "5": 192, "15": 64, "30": 32, "60": 16}


@pytest.fixture(autouse=True)
def _offline(monkeypatch, tmp_path):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    from api.services import data_sync
    monkeypatch.setattr(data_sync, "get_bytes", lambda key: None)

    def _no_door(path):
        raise AssertionError(f"a test reached the real door: {path}")
    monkeypatch.setattr(sv, "_http_get", _no_door)
    for k in ("FFSEED_SERVED", "FFSEED_SERVED_TFS", "FFSEED_SERVED_PACKS", "FFSEED_SERVED_BUDGET_S", "FFSEED_SERVED_PACE",
              "FFSEED_SERVED_PREOPEN_S", "FFSEED_ETH_DEPTH", "FFSEED_ETH_ENABLED", "FFSEED_ETH_EXT", "FFSEED_SERVED_DOOR",
              "FFSEED_ETH_REBUILD"):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setenv("FFSEED_ETH_FLOOR", FLOOR.isoformat())
    monkeypatch.setenv("FFSEED_ETH_SYMBOLS", "0")
    monkeypatch.setattr(sv, "_wall", lambda: NOW.timestamp())
    monkeypatch.setattr(eth, "_wall", lambda: NOW.timestamp())
    yield
    sv.confirm_end()                            # (no test leaves reads parked for the next one)


class Timer:
    """`threading.Timer`, never started: what the park would run, and when."""
    made = []

    def __init__(self, interval, fn, args=()):
        self.interval, self.fn, self.args, self.daemon, self.started, self.cancelled = interval, fn, args, False, False, False
        Timer.made.append(self)

    def start(self):
        self.started = True

    def cancel(self):
        self.cancelled = True


class EthDoor(Door):
    """`/api/bars` for an extended-hours chart: {(symbol, tf): every row the server holds}; an answer is the newest
    `bars` of them. Any request that is not the chart's (`session=eth`, no `rth_rows`) fails the test."""

    def fetch(self, path):
        assert "session=eth" in path and "rth_rows" not in path, path
        sym = path.split("/api/bars/")[1].split("?")[0]
        tf = path.split("tf=")[1].split("&")[0]
        bars = int(path.split("bars=")[1].split("&")[0])
        self.calls.append((round(self.m, 6), sym, tf, path))
        self.sleep(self.latency)
        todo = self.script.get((sym, tf))
        if todo:
            return todo.pop(0)
        rows = self.rows.get((sym, tf))
        if rows is None:
            return 200, {"x-bars-edge": "tier"}, json.dumps({"ticker": sym, "bars": [], "no_data": True}).encode()
        return _ok(rows[-bars:], self.rev.get((sym, tf), 7), history_epoch=1)


def _dicts(rows, dv=0):
    return [{"t": r[0], "o": r[1], "h": r[2], "l": r[3], "c": r[4], "v": r[5] + dv} for r in rows]


def _table(syms=SYMS):
    """The worker's store: every series of `syms`, both sessions."""
    return {(s, tf): _rows(int(tf), n) for s in syms for tf, n in STORED.items()}


def _server(table, dv=1):
    """What the server holds of the same series: every volume `dv` higher (so every record differs), and its own
    extended hours, built from its 15m as the route builds them."""
    out = {key: _dicts(rows, dv) for key, rows in table.items()}
    for (s, tf) in list(out):
        if tf == "15":
            out[(s, "60")] = eth.eth_hours(out[(s, "15")], False)
    return out


def _door(table, **kw):
    door = EthDoor(**kw)
    door.rows = _server(table)
    return door


def _built(table, syms=SYMS, **kw):
    """The extended build of the worker's rows, as `ffseed_eth.publish` hands it to the step."""
    return eth.build(ASOF, read=_fake_read(table), symbols=list(syms), complete=YES, series_from=lambda *a: None,
                     floor=lambda tf: 1, **{"now": NOW, **kw})


@pytest.fixture
def on(monkeypatch):
    """The switch on for every `e` pack, and every run made on the door a test names (its reads inside `wait`)."""
    monkeypatch.setenv("FFSEED_SERVED", "1")
    monkeypatch.setenv("FFSEED_SERVED_PACKS", "main,eth")
    monkeypatch.setattr(sv.threading, "Timer", Timer)
    Timer.made = []
    real, made = sv.Run, []

    def use(door):
        def run(*a, **k):
            r = real(*a, **{**k, "order": lambda _a, syms: list(syms), "splits": lambda s, rows: [], "fetch": door.fetch,
                            "now": door.now, "mono": door.mono, "sleep": door.sleep, "threads": 0})
            made.append(r)
            return r
        monkeypatch.setattr(sv, "Run", run)
        return made
    return use


def _page(door, sym, tf):
    return door.rows[(sym, tf)][-sv.ETH_PAGE[tf]:]


def _ymd(row, tf):
    return ffseed.session_ymd_of(row, tf)


# ---- G1 / G2: which packs, which read --------------------------------------------------------------

def test_G1_the_list_names_the_e_packs_and_unset_takes_none(monkeypatch):
    assert sv.packs() == ("main",) and sv.eth_keys() == () and not sv.wanted("eth/5")
    monkeypatch.setenv("FFSEED_SERVED_PACKS", "main, ETH")
    assert sv.packs() == ("main", "eth") and sv.wanted("eth/5") and sv.wanted("5") and not sv.wanted("ext/5")
    assert sv.eth_keys() == ("eth/60", "eth/30", "eth/15", "eth/5", "eth/1"), "the order they are read in"
    monkeypatch.setenv("FFSEED_SERVED_PACKS", "eth/15,eth/D,eth/7")
    assert sv.packs() == ("eth/15",) and sv.eth_keys() == ("eth/15",) and not sv.wanted("15"), "no daily, no unknown"
    monkeypatch.setenv("FFSEED_SERVED_PACKS", "eth")
    monkeypatch.setenv("FFSEED_SERVED_TFS", "5,60")
    assert sv.eth_keys() == ("eth/60", "eth/5"), "FFSEED_SERVED_TFS narrows them too"
    assert sv.is_eth("eth/5") and not sv.is_eth("5") and not sv.is_eth("ext/5") and sv.tf_of("eth/60") == "60"


def test_G2_the_read_is_the_charts_own_first_page():
    assert sv.url_for("AAA", "5", eth=True) == "/api/bars/AAA?tf=5&bars=960&session=eth"
    assert sv.url_for("AAA", "60", eth=True) == "/api/bars/AAA?tf=60&bars=600&session=eth"
    assert sv.url_for("BRK.B", "1", 1150, eth=True) == "/api/bars/BRK.B?tf=1&bars=1150&session=eth", "the confirmation"
    assert sv.url_for("AAA", "5") == "/api/bars/AAA?tf=5&bars=1199&rth_rows=1000", "a main pack's read is as it was"
    assert sv.ETH_PAGE == {"1": 960, "5": 960, "15": 960, "30": 960, "60": 600}
    # the client's own numbers (the request an extended-hours chart makes first): 960 below 60m, its 600 at 60m
    js = (REPO / "app" / "src" / "utils" / "barsBackfill.js").read_text(encoding="utf-8")
    assert "export const EXT_FIRST_PAGE = 960" in js and "export const FIRST_PAINT_BARS = 600" in js
    assert "showExtended ? (String(tf) === '60' ? target : Math.max(target, EXT_FIRST_PAGE))" in js
    assert "'60': 462" in js, "the 60m target is under FIRST_PAINT_BARS, so its page is 600"
    assert set(sv.ETH_READ_ORDER) == set(eth.ETH_TFS) == set(sv.ETH_PAGE)


# ---- G3: a taken record is the page, a kept one the worker's ---------------------------------------------

def test_G3_a_taken_record_is_the_first_page_not_cut_at_the_floor_and_a_kept_one_keeps_the_workers(on):
    table = _table()
    door = _door(table)
    door.rows[("BBB", "5")] = door.rows[("BBB", "5")][:-1]              # its newest bar is not the worker's: kept
    m, packs = _built(table)
    worker = dict(packs)
    was = json.loads(json.dumps(m))
    assert m["junk_floor"] == FLOOR.isoformat()
    floor = int(FLOOR.strftime("%Y%m%d"))
    for tf in eth.ETH_TFS:                                                # the worker's records: nothing below the floor
        first = _ymd(fmt.read_served(worker[tf], "AAA")[0], tf)
        assert first >= floor and (first == floor or tf == "1")
    made = on(door)
    out = sv.eth_step(ASOF, m, packs)
    assert len(made) == 1 and set(out) == {f"eth/{tf}" for tf in eth.ETH_TFS}
    for tf in eth.ETH_TFS:
        got = fmt.read_served(packs[tf], "AAA")
        assert got == _page(door, "AAA", tf), f"e{tf}: the record is the answer of the chart's own request"
        if tf != "1":                                                     # (960 minutes are the as-of day alone)
            assert _ymd(got[0], tf) < floor, f"e{tf}: rows of sessions before the junk floor are in it, as the server sends"
        e, rep = m["tfs"][tf], out[f"eth/{tf}"]
        assert e["sha256"] == hashlib.sha256(packs[tf]).hexdigest() and e["bytes"] == len(packs[tf])
        assert e["bars"] == sum(len(fmt.read_served(packs[tf], s)) for s in SYMS) and e["short"] == 3
        assert rep["result"] == "published" and rep["page"] == sv.ETH_PAGE[tf]
        assert rep["bytes"] == {"worker": len(worker[tf]), "after": len(packs[tf])} and len(packs[tf]) != len(worker[tf])
        assert rep["decoded"] == rep["replaced"] and rep["check"]["sample"] == rep["replaced"] == rep["check"]["same"]
        assert {k: v for k, v in e.items() if k not in ("sha256", "bytes", "bars", "short", "served")} == \
               {k: v for k, v in was["tfs"][tf].items() if k not in ("sha256", "bytes", "bars", "short")}
    # the page's depth: 960 rows where the server holds them (1m: fewer than the worker's 1,000), all it holds at 30m
    assert [len(fmt.read_served(packs[tf], "AAA")) for tf in ("1", "5", "15", "30", "60")] == [960, 960, 960, 704, 600]
    assert len(fmt.read_served(worker["1"], "AAA")) == 1000 and len(fmt.read_served(worker["30"], "AAA")) == 96
    # BBB's 5m stays the worker's record, byte for byte: cut at the floor, and the line says so
    assert _same_record(packs["5"], worker["5"], "BBB") and _ymd(fmt.read_served(packs["5"], "BBB")[0], "5") == floor
    rep = out["eth/5"]
    assert rep["kept"] == {"newest": 1} and rep["replaced"] == 2 and m["tfs"]["5"]["served"] == {"records": 2, "replaced": 2, "of": 3}
    assert rep["kept_from_worker"] == {"records": 1, "no_row_older_than": FLOOR.isoformat()}
    assert rep["below_floor"] == {"records": 2, "bars": 2 * 2 * PER_DAY["5"]}, "two sessions of 5m below the floor, each"
    assert out["eth/15"]["kept_from_worker"]["records"] == 0 and out["eth/15"]["below_floor"]["records"] == 3
    # one GET a record, the chart's own, then the check's second read of each replaced record: the same request
    first = [c[3] for c in door.calls if c[1] == "AAA" and c[2] == "60"]
    assert first == ["/api/bars/AAA?tf=60&bars=600&session=eth"] * 2
    assert len(door.calls) == 15 + sum(out[f"eth/{tf}"]["replaced"] for tf in eth.ETH_TFS)


def test_G3b_a_pack_shallower_than_the_page_takes_nothing(on, monkeypatch):
    monkeypatch.setenv("FFSEED_ETH_DEPTH", "600")
    table = _table(("AAA",))
    m, packs = _built(table, ("AAA",))
    worker = dict(packs)
    on(_door(table))
    out = sv.eth_step(ASOF, m, packs)
    assert out["eth/5"]["result"] == "not taken: the pack's depth 600 is under the chart's first page (960 rows)"
    assert packs["5"] is worker["5"] and "served" not in m["tfs"]["5"]
    assert out["eth/60"]["result"] == "published", "600 hours fit a pack of depth 600"


# ---- G4: the judge ------------------------------------------------------------------------------------

def _bars(ts, c=10.0, v=5):
    return [{"t": t, "o": c, "h": c, "l": c, "c": c, "v": v} for t in ts]


FLOORED = _bars(range(50, 100))          # the worker's record, cut at the floor: 50 rows
DEEP = _bars(range(-900, 100))           # ...and one the floor did not cut: 1,000 rows


@pytest.mark.parametrize("worker, served, claimed, splits, want", [
    (FLOORED, [], False, None, "no_rows"),
    (FLOORED, _bars(range(50, 99)), False, None, "newest"),
    (FLOORED, _bars(range(60, 100)), False, None, "short"),         # 40 rows of a page of 100, beginning after the worker's
    (DEEP, _bars(range(0, 100)), False, None, None),                # a FULL page that begins after the worker's 1,000: taken
    (DEEP, _bars(range(1, 100)), False, None, "short"),             # ...one row short of the page: the server holds less
    (FLOORED, _bars(range(30, 100)), False, None, None),            # not full, but it begins before the worker's record
    (FLOORED, _bars(range(50, 100)), False, None, None),            # not full, begins where the worker's does
    (FLOORED, _bars([t for t in range(30, 100) if t != 70]), False, None, "lacks_bar"),
    (FLOORED, _bars(range(30, 100)), True, None, "whole_claim"),
    (FLOORED, _bars(range(50, 100)), True, None, None),
    (FLOORED, _bars(range(50, 100), c=10.2), False, None, "basis"),
    (FLOORED, _bars(range(50, 100)), False, lambda s, rows: [1], "split"),
    (FLOORED, _bars(range(50, 100)), False, lambda s, rows: [], None),
])
def test_G4_the_judge_of_an_e_record(worker, served, claimed, splits, want):
    assert sv.judge_eth("AAA", "5", 100, worker, served, claimed, splits) == want


def test_G4b_a_page_that_is_not_full_and_begins_later_keeps_the_workers_record(on):
    table = _table(("AAA",))
    door = _door(table)
    door.rows[("AAA", "5")] = door.rows[("AAA", "5")][-2 * PER_DAY["5"]:]      # the server holds two sessions, the worker three
    m, packs = _built(table, ("AAA",))
    worker = dict(packs)
    on(door)
    out = sv.eth_step(ASOF, m, packs)
    assert out["eth/5"]["kept"] == {"short": 1} and packs["5"] is worker["5"] and "served" not in m["tfs"]["5"]
    assert out["eth/15"]["replaced"] == 1


# ---- G5: off and dry ----------------------------------------------------------------------------------

@pytest.mark.parametrize("switch, named", [(None, "eth"), ("0", "eth"), ("1", None), ("1", "main"), ("1", "ext")])
def test_G5_off_or_not_named_nothing_runs(monkeypatch, switch, named):
    if switch is not None:
        monkeypatch.setenv("FFSEED_SERVED", switch)
    if named is not None:
        monkeypatch.setenv("FFSEED_SERVED_PACKS", named)
    monkeypatch.setattr(sv, "Run", lambda *a, **k: pytest.fail("a run was made"))
    table = _table(("AAA",))
    m, packs = _built(table, ("AAA",))
    was, worker = json.dumps(m, sort_keys=True), dict(packs)
    assert sv.eth_step(ASOF, m, packs) is None
    assert json.dumps(m, sort_keys=True) == was and all(packs[tf] is worker[tf] for tf in worker)
    assert eth._served_step(ASOF, m, packs, "build") >= 0.0 and all(packs[tf] is worker[tf] for tf in worker)


def test_G5b_dry_writes_every_line_and_changes_no_byte(on, monkeypatch, tmp_path):
    monkeypatch.setenv("FFSEED_SERVED", "dry")
    table = _table()
    m, packs = _built(table)
    was, worker = json.dumps(m, sort_keys=True), dict(packs)
    on(_door(table))
    out = sv.eth_step(ASOF, m, packs)
    assert json.dumps(m, sort_keys=True) == was and all(packs[tf] is worker[tf] for tf in worker)
    for tf in eth.ETH_TFS:
        rep = out[f"eth/{tf}"]
        assert rep["result"] == "dry: would publish" and rep["replaced"] == 3 and rep["check"]["same"] == 3
        assert rep["bytes"]["worker"] == len(worker[tf]) != rep["bytes"]["after"], "the size it would have is said"
    assert not (tmp_path / sv._ETH_CACHE_DIR).exists(), "dry keeps no copy and no sidecar"


# ---- G6: the check before publish -------------------------------------------------------------------

def test_G6_a_bar_of_the_answer_the_record_lacks_is_a_fault_of_an_e_record_of_either_session():
    rows = _dicts(_rows(5, 2))
    rec = rows[-300:]
    assert sv.raw_fault("5", rec, rows[-300:], True) is None
    pre = rows[-301]                                                     # one bar older than the record's first
    assert sv.raw_fault("5", rec, [pre] + rec, True) == f"the answer's bar {pre['t']} is not in the record"
    assert sv.raw_fault("5", rec, [pre] + rec) is None, "a main pack's record: the answer's older bars are not its own"
    inside = next(b for b in rec[1:-1] if not sv._regular(b["t"]))       # a post-market bar inside the span
    gap = [b for b in rec if b is not inside]
    assert sv.raw_fault("5", gap, rec, True) == f"the answer's bar {inside['t']} is not in the record"
    assert sv.raw_fault("5", gap, rec) is None, "outside the regular session, a main pack's record never holds it"
    newer = dict(rec[-1], t=rec[-1]["t"] + 300)
    assert sv.raw_fault("5", rec, rec + [newer], True) is None, "a bar after the record's newest is not the record's"


def test_G6b_a_second_answer_that_differs_with_the_same_revision_refuses_the_pack(on):
    table = _table(("AAA",))
    door = _door(table)
    page = _page(door, "AAA", "5")
    other = [dict(b, v=b["v"] + 7) if i == 400 else b for i, b in enumerate(page)]
    door.script[("AAA", "5")] = [_ok(page, 7, history_epoch=1), _ok(other, 7, history_epoch=1)]
    m, packs = _built(table, ("AAA",))
    worker = dict(packs)
    on(door)
    out = sv.eth_step(ASOF, m, packs)
    assert out["eth/5"]["result"].startswith("REFUSED: 1 of 1 sampled records differ from a second read")
    assert packs["5"] is worker["5"] and "served" not in m["tfs"]["5"] and m["tfs"]["5"]["sha256"] == hashlib.sha256(worker["5"]).hexdigest()
    assert out["eth/15"]["result"] == "published", "the other packs are judged on their own"


def test_G6c_a_second_answer_with_a_bar_the_record_lacks_refuses_the_pack_whatever_its_session(on):
    table = _table(("AAA",))
    door = _door(table)
    page = _page(door, "AAA", "15")
    old = next(b for b in page[:64] if not sv._regular(b["t"]))          # a pre-market quarter of the page's oldest session
    first = [b for b in page if b is not old]
    door.script[("AAA", "15")] = [_ok(first, 7, history_epoch=1), _ok(page, 7, history_epoch=1)]
    m, packs = _built(table, ("AAA",))
    worker = dict(packs)
    on(door)
    out = sv.eth_step(ASOF, m, packs)
    assert out["eth/15"]["result"].startswith("REFUSED: 1 of 1 sampled records differ") and packs["15"] is worker["15"]
    assert f"the answer's bar {old['t']} is not in the record" in out["eth/15"]["result"]


# ---- G7: the keep -----------------------------------------------------------------------------------

def _night(on, monkeypatch, syms=SYMS):
    """A night's extended build, published with the server's rows: (the worker's table, the door's rows, its manifest,
    its packs)."""
    table = _table(syms)
    door = _door(table)
    m, packs = _built(table, syms)
    on(door)
    sv.eth_step(ASOF, m, packs)
    monkeypatch.setattr(eth, "_held", lambda: m)
    return table, dict(door.rows), m, packs


def test_G7_a_published_e_pack_leaves_a_copy_and_a_sidecar_and_a_rebuild_keeps_what_has_not_moved(on, monkeypatch, tmp_path):
    table, rows, m, first = _night(on, monkeypatch)
    root = tmp_path / sv._ETH_CACHE_DIR / m["build"]
    assert sorted(p.name for p in root.iterdir()) == sorted([f"{tf}.ffs" for tf in eth.ETH_TFS] + [f"{tf}.served.json" for tf in eth.ETH_TFS])
    assert (root / "60.ffs").read_bytes() == first["60"] and sv.pack_path(m["build"], "eth/60") == str(root / "60.ffs")
    side = json.loads((root / "60.served.json").read_text())
    assert side["tf"] == "eth/60" and side["build"] == m["build"] and side["records"] == {s: [7, 1] for s in SYMS}
    keep, cost = sv.load_keep(ASOF, ["eth/5", "eth/60", "5"])
    assert set(keep) == {"eth/5", "eth/60"} and keep["eth/60"].data == first["60"] and set(cost) == {"eth/5", "eth/60"}
    assert sv.load_keep(ASOF - timedelta(days=1), ["eth/5"]) == ({}, {}), "another session's build keeps nothing"
    # the rebuild: BBB's 5m moved on the server (another revision), everything else is as it was
    door = EthDoor(at=NOW + timedelta(hours=5))
    door.rows = dict(rows)
    door.rows[("BBB", "5")] = [dict(b, v=b["v"] + 3) for b in rows[("BBB", "5")]]
    door.rev[("BBB", "5")] = 8
    m2, packs = _built(table, now=NOW + timedelta(hours=5))
    made = on(door)
    out = sv.eth_step(ASOF, m2, packs)
    for tf in eth.ETH_TFS:
        want = {"from": m["build"], "listed": 3, "carried": 3, "moved": 0, "moved_why": {}, "reread": 0, "unconfirmed": 0,
                "back_to_worker": 0}
        if tf == "5":
            want.update(carried=2, moved=1, moved_why={"rev": 1}, reread=1)
        assert out[f"eth/{tf}"]["keep"] == want and out[f"eth/{tf}"]["result"] == "published"
        short = f"/api/bars/AAA?tf={tf}&bars={sv.CONFIRM_BARS[tf]}&session=eth"
        assert [c[3] for c in door.calls if c[1] == "AAA" and c[2] == tf] == [short], "one short read confirms a kept record"
        assert _same_record(packs[tf], first[tf], "AAA"), "a kept record is the held pack's, byte for byte"
    assert fmt.read_served(packs["5"], "BBB") == _page(door, "BBB", "5")
    assert out["eth/5"]["check"]["sample"] == 1, "only the record read in full in this build is sampled"
    assert made[-1].keep["eth/60"].build == m["build"]


def test_G7d_a_post_market_bar_the_server_gained_since_is_seen_and_the_record_read_again(on, monkeypatch):
    table = _table()
    late = table[("CCC", "30")][-3]                                      # 18:30 ET of the as-of session
    night = dict(table)
    night[("CCC", "30")] = [r for r in table[("CCC", "30")] if r is not late]
    door = _door(night)
    m, packs = _built(night)
    on(door)
    sv.eth_step(ASOF, m, packs)
    monkeypatch.setattr(eth, "_held", lambda: m)
    assert late[0] not in [b["t"] for b in fmt.read_served(packs["30"], "CCC")] and not sv._regular(late[0])
    # before the open the bar is there, on the worker and on the server; no revision moved (it is inside the window)
    door = _door(table, at=NOW + timedelta(hours=5))
    m2, again = _built(table, now=NOW + timedelta(hours=5))
    on(door)
    out = sv.eth_step(ASOF, m2, again)
    keep = out["eth/30"]["keep"]
    assert keep["moved_why"] == {"tail": 1} and keep["carried"] == 2 and keep["reread"] == 1
    assert fmt.read_served(again["30"], "CCC") == _page(door, "CCC", "30") and out["eth/30"]["kept"] == {}


def test_G7e_an_hour_eight_hours_back_that_moved_with_no_new_revision_is_seen(on, monkeypatch):
    table, rows, m, first = _night(on, monkeypatch)
    door = EthDoor(at=NOW + timedelta(hours=5))
    door.rows = dict(rows)
    hours = rows[("CCC", "60")]
    mark = hours[-1]["t"] - 8 * 3600                                     # the hour a quarter no revision covers may lie in
    door.rows[("CCC", "60")] = [dict(b, v=b["v"] + 4) if b["t"] == mark else b for b in hours]
    m2, packs = _built(table, now=NOW + timedelta(hours=5))
    on(door)
    out = sv.eth_step(ASOF, m2, packs)
    assert out["eth/60"]["keep"]["moved_why"] == {"tail": 1} and out["eth/60"]["keep"]["carried"] == 2
    assert fmt.read_served(packs["60"], "CCC") == _page(door, "CCC", "60")


def test_G7b_the_confirmation_of_an_e_record_any_bar_and_nine_hours_at_60m():
    assert sv.keep_window_s("eth/60") == 9 * 3600 and sv.keep_window_s("eth/15") == sv.keep_window_s("60") == 8 * 3600
    hours = eth.eth_hours(_dicts(_rows(15, 3)), False)
    last = hours[-1]["t"]
    ok = sv.Answer(True, rev=7, epoch=1, raw=hours[-32:])
    assert sv.unchanged("eth/60", hours, ok, [7, 1], True, 9 * 3600) is None
    assert sv.unchanged("eth/60", hours, sv.Answer(True, rev=8, epoch=1, raw=hours[-32:]), [7, 1], True, 9 * 3600) == "rev"
    # the hour that begins eight hours before the newest: a quarter of it may be one no revision covers
    eighth = next(b for b in hours if b["t"] == last - 8 * 3600)
    moved = [dict(b, v=b["v"] + 1) if b is eighth else b for b in hours[-32:]]
    a = sv.Answer(True, rev=7, epoch=1, raw=moved)
    assert sv.unchanged("eth/60", hours, a, [7, 1], True, 9 * 3600) == "tail"
    assert sv.unchanged("eth/60", hours, a, [7, 1], True, 8 * 3600) is None, "eight hours would not have seen it"
    # a bar of the answer the record lacks, outside the regular session
    fives = _dicts(_rows(5, 2))
    drop = next(b for b in fives[-60:] if not sv._regular(b["t"]))
    kept = [b for b in fives if b is not drop]
    a = sv.Answer(True, rev=7, epoch=1, raw=fives[-256:])
    assert sv.unchanged("eth/5", kept, a, [7, 1], True) == "tail"
    assert sv.unchanged("5", kept, a, [7, 1]) is None, "a main pack's record holds no such bar"


def test_G7c_the_copies_of_the_build_before_stay_and_older_ones_go(tmp_path):
    for b in ("20261119T0100Z", "20261119T0500Z", "20261119T0900Z"):
        sv._keep_copy(b, "eth/5", b.encode())
    root = tmp_path / sv._ETH_CACHE_DIR
    assert sorted(p.name for p in root.iterdir()) == ["20261119T0500Z", "20261119T0900Z"]
    assert (root / "20261119T0900Z" / "5.ffs").read_bytes() == b"20261119T0900Z"


def _done(caplog):
    """The newest `done` line: what each build says members got."""
    lines = [r.getMessage() for r in caplog.records if "[ffseed-served]" in r.getMessage() and " done: " in r.getMessage()]
    return json.loads(lines[-1].split(" done: ", 1)[1])


def test_G13_each_builds_last_line_says_what_members_got_of_every_pack(on, monkeypatch, caplog):
    import logging
    table, rows, m, first = _night(on, monkeypatch)
    with caplog.at_level(logging.WARNING):
        door = EthDoor(at=NOW + timedelta(hours=5))
        door.rows = dict(rows)
        door.rows[("BBB", "5")] = [dict(b, v=b["v"] + 3) for b in rows[("BBB", "5")]]     # moved: read again, taken
        door.rev[("BBB", "5")] = 8
        door.rows[("CCC", "5")] = rows[("CCC", "5")][:-1]                                 # its newest bar gone: the worker's
        moved = [dict(b, v=b["v"] + 3) for b in rows[("BBB", "60")]]
        other = [dict(b, v=b["v"] + 9) if i == 300 else b for i, b in enumerate(moved[-600:])]
        door.script[("BBB", "60")] = [_ok(moved[-32:], 8, history_epoch=1), _ok(moved[-600:], 8, history_epoch=1),
                                      _ok(other, 8, history_epoch=1)]                 # read again, and its check differs
        m2, packs = _built(table, now=NOW + timedelta(hours=5))
        on(door)
        out = sv.eth_step(ASOF, m2, packs)
        line = _done(caplog)
        got = {key: p["got"] for key, p in line["packs"].items()}
    assert line["all_read"] is True and line["stopped"] is None, "every pack was waited for, no record is unread"
    assert out["eth/5"]["keep"]["back_to_worker"] == 1 and out["eth/5"]["kept"] == {"newest": 1}
    assert got["eth/5"] == {"server": 2, "confirmed": 1, "back_to_worker": 1}
    assert got["eth/15"] == got["eth/30"] == got["eth/1"] == {"server": 3, "confirmed": 3, "back_to_worker": 0}
    assert out["eth/60"]["result"].startswith("REFUSED") and got["eth/60"] == {"server": 0, "confirmed": 0, "back_to_worker": 3}
    # no room at all before the open: every pack is the worker's whole, and the line says how many records went back
    caplog.clear()
    with caplog.at_level(logging.WARNING):
        door = EthDoor(at=NOW + timedelta(hours=6))
        door.rows = dict(rows)
        m3, again = _built(table, now=NOW + timedelta(hours=6))
        worker = dict(again)
        on(door)
        out = sv.eth_step(ASOF, m3, again, room_s=0.0)
        line = _done(caplog)
        got = {key: p["got"] for key, p in line["packs"].items()}
    assert line["all_read"] is False
    assert all(again[tf] is worker[tf] for tf in worker) and out["eth/60"]["result"].startswith("not taken: 0 s of the caller's room")
    assert set(got) == {f"eth/{tf}" for tf in eth.ETH_TFS}
    assert all(g == {"server": 0, "confirmed": 0, "back_to_worker": 3} for g in got.values())


def test_G14_a_build_whose_budget_did_not_cover_its_reads_says_so_in_its_last_line(on, monkeypatch, caplog):
    import logging
    table = _table()
    for budget, want in (("0", False), ("1200", True)):
        monkeypatch.setenv("FFSEED_SERVED_BUDGET_S", budget)
        m, packs = _built(table)
        on(_door(table))
        caplog.clear()
        with caplog.at_level(logging.WARNING):
            out = sv.eth_step(ASOF, m, packs)
        assert _done(caplog)["all_read"] is want
        assert (out["eth/60"]["kept"] == {"unread": 3}) is not want and ("not_waited" in out["eth/60"]) is not want


# ---- G8: the reads begin with the main build and outlive it -----------------------------------------------

def _main_begins(monkeypatch, on, table, door):
    monkeypatch.setenv("FFSEED_ETH_ENABLED", "1")
    monkeypatch.setattr(ffseed, "universe", lambda: list(SYMS))
    made = on(door)
    run = sv.begin(ASOF, "MAIN", {"5": list(SYMS)})
    return run, made


def test_G8_a_main_build_queues_the_reads_its_close_parks_them_and_the_extended_publish_takes_them_over(on, monkeypatch):
    table = _table()
    door = _door(table)
    real_fetch = door.fetch                                                 # (the main pack's own reads: no rows here)
    door.fetch = lambda path: real_fetch(path) if "session=eth" in path else (
        200, {"x-bars-edge": "tier"}, json.dumps({"bars": [], "no_data": True}).encode())
    run, made = _main_begins(monkeypatch, on, table, door)
    assert run.tfs == ("5",) and run.read_tfs == ("5", "eth/60", "eth/30", "eth/15", "eth/5", "eth/1"), "a trading night"
    assert run.reader.total == 3 + 15 and run._eth_owed and run._todo == ["5"]
    run.reader.wait("eth/5", 1e9)                                           # (the main pack's reads, then four `e` packs')
    assert run.reader.answer("5", "AAA") is not None and run.reader.answer("eth/5", "AAA").ok
    run._budget_left, run.report["5"] = 0.0, {"result": "the main build's own line"}      # the main build spent its budget
    run.close()                                                             # the main build is over
    assert sv._early is run and run.reader.stopped is None, "parked: the reads go on"
    assert run.reader.answer("5", "AAA") is None, "the main pack's answers are dropped"
    assert run.reader.answer("eth/5", "AAA").ok, "the `e` packs' answers are what the park is for"
    t = Timer.made[-1]
    assert t.started and t.daemon and t.interval == sv.PARK_S and t.args == (run,)
    m, packs = _built(table)
    out = sv.eth_step(ASOF, m, packs, room_s=5000.0)
    assert len(made) == 1 and sv._early is None, "taken over: no second run, no read begun again"
    assert run.build == m["build"] and run.reader.stopped == "closed" and t.cancelled and not run._eth_owed
    assert all(out[f"eth/{tf}"]["result"] == "published" and out[f"eth/{tf}"]["replaced"] == 3 for tf in eth.ETH_TFS)
    assert run.budget == sv.budget_s() and "5" not in run.report, "a budget of its own, the main build's lines are not its"
    asked = [c[3] for c in door.calls if "bars=960" in c[3] or "bars=600" in c[3]]
    assert len(asked) == 15 + 15 and len(set(asked)) == 15, "each record read once in full, then once by the check"
    t.fn(*t.args)                                                           # the park's timer, late: nothing to end
    assert sv._early is None


def test_G8b_parked_reads_nobody_takes_end_and_a_build_with_no_extended_publish_after_it_queues_none(on, monkeypatch):
    table = _table()
    run, made = _main_begins(monkeypatch, on, table, _door(table))
    run.close()
    t = Timer.made[-1]
    t.fn(*t.args)
    assert sv._early is None and run.reader.stopped == "closed", "PARK_S later, taken by no publish: they end"
    # the timer of reads a publish has taken over ends nothing
    run, _ = _main_begins(monkeypatch, on, table, _door(table))
    run.close()
    t = Timer.made[-1]
    with sv._early_lock:
        sv._early = None
    t.fn(*t.args)
    assert run.reader.stopped is None
    run.end()
    # the next build of another session ends the parked reads of this one
    run, _ = _main_begins(monkeypatch, on, table, _door(table))
    run.close()
    other = sv.begin(ASOF - timedelta(days=1), "OTHER", {"5": list(SYMS)})
    assert run.reader.stopped == "closed" and other is not run
    other.end()
    # ...and so does the extended publish of another session: it begins its own
    run, made = _main_begins(monkeypatch, on, table, _door(table))
    run.close()
    m, packs = _built(table)
    n = len(made)
    out = sv.eth_step(ASOF - timedelta(days=1), m, packs)
    assert run.reader.stopped == "closed" and len(made) == n + 1 and made[-1].asof == ASOF - timedelta(days=1)
    assert out["eth/5"]["kept"] == {"newest": 3}, "rows cut after ITS session do not reach the worker's newest bar"
    # a pass that publishes nothing queues none
    r = sv._begin(ASOF, "PASS", {"5": list(SYMS)}, "dry", budget=10.0)
    assert r.reader.total == 3 and not r._eth_owed
    r.end()
    # no reads are queued: the extended packs off, the quiet gap over, the list not naming them
    for name, value in (("FFSEED_ETH_ENABLED", "0"), ("FFSEED_SERVED_PACKS", "main")):
        monkeypatch.setenv(name, value)
        r = sv.begin(ASOF, "MAIN", {"5": list(SYMS)})
        assert r.reader.total == 3 and not r._eth_owed
        r.close()
        assert sv._early is None and r.reader.stopped == "closed"
        monkeypatch.setenv("FFSEED_ETH_ENABLED", "1")
        monkeypatch.setenv("FFSEED_SERVED_PACKS", "main,eth")
    from api.services import ffseed_intraday
    monkeypatch.setattr(sv, "_wall", lambda: float(ffseed_intraday.gap_end(ASOF)))
    r = sv.begin(ASOF, "MAIN", {"5": list(SYMS)})
    assert r.reader.total == 3 and not r._eth_owed
    r.close()
    # with only the `e` packs named, a main build still queues them, and takes no pack of its own
    monkeypatch.setattr(sv, "_wall", lambda: NOW.timestamp())
    monkeypatch.setenv("FFSEED_SERVED_PACKS", "eth")
    r = sv.begin(ASOF, "MAIN", {"5": list(SYMS)})
    assert r.tfs == () and r.reader.total == 15 and r._eth_owed
    r.end()
    assert r.reader.stopped == "closed" and sv._early is None


def test_G8c_the_pre_open_pass_begins_the_confirmations_of_the_e_packs_too(on, monkeypatch):
    table, rows, m, first = _night(on, monkeypatch)
    monkeypatch.setenv("FFSEED_ETH_ENABLED", "1")
    door = EthDoor(at=NOW + timedelta(hours=5))
    door.rows = dict(rows)
    made = on(door)
    early = sv.confirm_begin(ASOF)                                           # (the list: main,eth; no main pack is kept)
    assert set(early.tfs) == {f"eth/{tf}" for tf in eth.ETH_TFS}, "no daily is read for the `e` packs' symbols"
    sv.confirm_end()
    monkeypatch.setenv("FFSEED_SERVED_PACKS", "eth")                         # (the pass's main build takes no pack here)
    early = sv.confirm_begin(ASOF)
    assert early is sv._early is made[-1] and set(early.keep) == {f"eth/{tf}" for tf in eth.ETH_TFS}
    assert "D" not in early.tfs and early._eth_owed and early.reader.total == 15
    main = sv.begin(ASOF, "MAIN2", {"5": list(SYMS)})                        # the pass's main build takes it over...
    assert main is early and main.tfs == () and main._eth_owed
    main.close()                                                            # ...and its close parks the `e` reads
    assert sv._early is early and early.reader.stopped is None and set(early.keep) == {f"eth/{tf}" for tf in eth.ETH_TFS}
    m2, packs = _built(table, now=NOW + timedelta(hours=5))
    out = sv.eth_step(ASOF, m2, packs)
    assert all(out[f"eth/{tf}"]["keep"]["carried"] == 3 for tf in eth.ETH_TFS) and len(door.calls) == 15
    assert all("bars=960" not in c[3] and "bars=600" not in c[3] for c in door.calls), "every read was a confirmation"
    early = sv.confirm_begin(ASOF)
    sv.confirm_end()
    assert sv._early is None and early.reader.stopped == "closed", "the pass over, no publish: they end"


# ---- G9: the extended publish ----------------------------------------------------------------------------

def _pub_world(monkeypatch, on, r2):
    store, puts = r2
    monkeypatch.setenv("FFSEED_ETH_ENABLED", "1")
    from tests.test_ffseed_eth import _store
    table = _store()
    door = _door(table)
    made = on(door)
    _main(store)
    main = json.loads(store["ffseed/latest.json"])               # (THE PAIRING: its main packs carry the server's rows)
    main["tfs"] = {tf: {"served": {"records": 1, "replaced": 1, "of": 1}} for tf in ("5", "15", "30")}
    store["ffseed/latest.json"] = json.dumps(main).encode()
    return store, puts, door, made


def test_G9_the_publish_uploads_the_pack_with_the_servers_rows_and_names_it_so(on, monkeypatch, r2):
    store, puts, door, made = _pub_world(monkeypatch, on, r2)
    m = eth.publish(ASOF, json.loads(store["ffseed/latest.json"]))
    assert len(made) == 1 and puts[-1] == "ffseed/eth/latest.json"
    named = json.loads(store["ffseed/eth/latest.json"])
    for tf in ("5", "15", "60"):
        e, data = named["tfs"][tf], store[m["tfs"][tf]["key"]]
        assert e["sha256"] == hashlib.sha256(data).hexdigest() and e["bytes"] == len(data)
        assert e["served"] == {"records": 1, "replaced": 1, "of": 1}
        assert fmt.read_served(data, "AAA") == _page(door, "AAA", tf)
    from api.services import ffseed_intraday
    assert made[0]._room == ffseed_intraday.gap_end(ASOF) - NOW.timestamp() - eth.SERVED_AFTER_S


def test_G9b_the_room_is_what_the_quiet_gap_leaves_and_the_delta_clock_does_not_count_the_step(on, monkeypatch, r2):
    from api.services import ffseed_intraday
    seen = {}
    monkeypatch.setenv("FFSEED_SERVED", "1")
    monkeypatch.setenv("FFSEED_SERVED_PACKS", "eth")
    monkeypatch.setattr(sv, "eth_step", lambda asof, m, packs, room_s=None, main=None: seen.update(room=room_s, asof=asof))
    gap = ffseed_intraday.gap_end(ASOF) - NOW.timestamp()
    eth._served_step(ASOF, {}, {}, "carry")
    assert seen == {"room": gap - eth.SERVED_AFTER_S, "asof": ASOF} and eth.SERVED_AFTER_S == 18 * 60
    monkeypatch.setenv("FFSEED_ETH_ENABLED", "1")
    monkeypatch.setenv("FFSEED_ETH_EXT", "1")
    eth._served_step(ASOF, {}, {}, "build")
    assert seen["room"] == gap - eth.SERVED_AFTER_S - eth.ext_room_s(), "the ext packs built after it keep their room"
    eth._served_step(ASOF, {}, {}, "carry")
    assert seen["room"] == gap - eth.SERVED_AFTER_S
    monkeypatch.setattr(eth, "_wall", lambda: float(ffseed_intraday.gap_end(ASOF)))
    eth._served_step(ASOF, {}, {}, "carry")
    assert seen["room"] == 0.0, "never a negative room"

    class Clock:
        t = 100.0

        @classmethod
        def monotonic(cls):
            cls.t += 30.0
            return cls.t
    monkeypatch.setattr(eth, "time", Clock)
    assert eth._served_step(ASOF, {}, {}, "carry") == 30.0, "the seconds the step took"


def test_G9c_the_delta_window_begins_after_the_step_however_long_it_took(monkeypatch, r2):
    from types import SimpleNamespace
    store, puts = r2
    monkeypatch.setenv("FFSEED_ETH_ENABLED", "1")
    _main(store)
    eth.publish(ASOF, json.loads(store["ffseed/latest.json"]))               # the build devices hold: the delta base
    clock = {"t": 1000.0}
    monkeypatch.setattr(eth, "time", SimpleNamespace(monotonic=lambda: clock["t"]))
    asked = []
    monkeypatch.setattr(ffseed, "attach_delta", lambda tf, *a, **k: asked.append(tf))
    monkeypatch.setattr(eth, "_served_step", lambda asof, m, packs, ext, main=None: clock.__setitem__("t", clock["t"] + 5000.0))
    m = eth.publish(ASOF, json.loads(store["ffseed/latest.json"]))
    assert asked == list(m["tfs"]) and len(asked) == 5, "every pack is offered its delta: the step's 5,000 s are not the window's"


def test_G9d_a_step_that_fails_publishes_the_workers_packs(on, monkeypatch, r2):
    store, puts, door, made = _pub_world(monkeypatch, on, r2)

    def boom(*a, **k):
        raise RuntimeError("the step broke")
    monkeypatch.setattr(sv, "eth_step", boom)
    m = eth.publish(ASOF, json.loads(store["ffseed/latest.json"]))
    assert puts[-1] == "ffseed/eth/latest.json" and all("served" not in e for e in m["tfs"].values())
    assert len(m["tfs"]) == 5 and made == []


def test_G9f_the_publish_hands_the_main_manifest_to_the_pairing(on, monkeypatch, r2):
    store, puts, door, made = _pub_world(monkeypatch, on, r2)
    main = json.loads(store["ffseed/latest.json"])
    main["tfs"] = {}                                             # no main pack of this build carries the server's rows
    m = eth.publish(ASOF, main)
    assert [tf for tf, e in m["tfs"].items() if "served" in e] == ["1"], "only the 1m, which the one writer never writes"
    assert {c[2] for c in door.calls} == {"1"}


def test_G9e_one_pack_that_fails_inside_the_step_costs_only_itself(on, monkeypatch):
    table = _table(("AAA",))
    m, packs = _built(table, ("AAA",))
    worker = dict(packs)
    on(_door(table))
    real = sv.judge_eth

    def judge(sym, tf, *a, **k):
        if tf == "15":
            raise KeyError("this pack's judge broke")
        return real(sym, tf, *a, **k)
    monkeypatch.setattr(sv, "judge_eth", judge)
    out = sv.eth_step(ASOF, m, packs)
    assert out["eth/15"]["kept"] == {"error": 1} and packs["15"] is worker["15"] and "served" not in m["tfs"]["15"]
    assert out["eth/5"]["result"] == "published" and packs["5"] is not worker["5"]


# ---- G10: the one writer stands down -----------------------------------------------------------------------

def _tiny(tf, syms):
    pb = fmt.PackBuilder(tf, asof=ASOF.isoformat(), build="B", depth=1000)
    for s in syms:
        pb.add_served(s, _dicts(_rows(int(tf), 1))[:8])
    return pb.finish()


def _eth_manifest():
    files = {"e5": _tiny("5", ["AAA", "BBB"]), "y5": _tiny("5", ["YYY"]), "e15": _tiny("15", ["AAA", "CCC"]),
             "y15": _tiny("15", ["YYY", "ZZZ"]), "e30": _tiny("30", ["AAA"]), "e60": _tiny("60", ["AAA"])}
    e = {"build": "B", "asof": ASOF.isoformat(),
         "tfs": {"5": {"key": "e5", "served": {"records": 2, "replaced": 2, "of": 2}}, "15": {"key": "e15"},
                 "30": {"key": "e30", "served": {"records": 1, "replaced": 0, "of": 1}},
                 "60": {"key": "e60", "served": {"records": 1, "replaced": 1, "of": 1}}},
         "ext": {"5": {"key": "y5"}, "15": {"key": "y15"}}}
    return e, (lambda entry, build, name: files[entry["key"]])


def test_G10_the_extended_objects_leave_out_the_symbols_of_an_e_pack_that_carries_the_servers_rows():
    e, pack_bytes = _eth_manifest()
    stood = set()
    assert ow.eth_packed_symbols(e, "5", pack_bytes, stood) == ["YYY"] and stood == {"AAA", "BBB"}
    stood = set()
    assert ow.eth_packed_symbols(e, "15", pack_bytes, stood) == ["YYY", "ZZZ"] and stood == {"AAA", "CCC"}, \
        "the 60m pack stands down: its hours are the 15m's quarters"
    stood = set()
    assert ow.eth_packed_symbols(e, "30", pack_bytes, stood) == ["AAA"] and stood == set(), "equal records only: not stood down"
    assert ow.eth_packed_symbols(e, "5", pack_bytes) == ["AAA", "BBB", "YYY"], "asked without the set: as before"
    del e["tfs"]["60"]["served"]
    assert ow.eth_packed_symbols(e, "15", pack_bytes, set()) == ["AAA", "CCC", "YYY", "ZZZ"]


def test_G10b_the_extended_index_counts_them(monkeypatch):
    e, pack_bytes = _eth_manifest()
    took = {}

    def obj(conn, syms, tf, windows, path, **kw):
        took[tf] = list(syms)
        with open(path, "wb") as f:
            f.write(b"x")
        return {"symbols": len(syms), "rows": 0}
    monkeypatch.setattr(ow, "build_tf_object", obj)
    monkeypatch.setattr(ow, "eth_tfs", lambda: ("5", "15", "30"))
    idx = ow.publish_eth(e, put=lambda *a: True, pack_bytes=pack_bytes, now=1.0)
    assert took == {"5": ["YYY"], "15": ["YYY", "ZZZ"], "30": ["AAA"]}
    assert idx["tfs"]["5"]["stood_down"] == 2 and idx["tfs"]["15"]["stood_down"] == 2 and "stood_down" not in idx["tfs"]["30"]
    assert idx["tfs"]["5"]["packed"] == 1


def _mainm(served=(), asof=ASOF, replaced=2):
    """A published main manifest whose packs of `served` carry the server's rows."""
    return {"build": "20261119T0100Z", "asof": asof.isoformat(),
            "tfs": {tf: ({"served": {"records": 3, "replaced": replaced, "of": 3}} if tf in served else {})
                    for tf in ("1", "5", "15", "30", "60", "D")}}


def test_G16_the_main_objects_leave_out_an_e_packs_symbols_only_beside_a_main_pack_that_stands_down(monkeypatch):
    """Review E1 of #6732, as THE PAIRING left it (N1 of the review of #6744). By the name alone, a named `e` pack
    emptied the main object of its series even on a night whose budget took neither pack: that series was then
    aligned by nothing. Now the `e` pack is taken only beside a main pack that carries the server's rows, and the
    main object leaves the symbols out only then (where the main pack's own stand-down has left them out already)."""
    monkeypatch.setenv("FFSEED_ETH_ENABLED", "1")
    monkeypatch.delenv("ONE_WRITER_TFS", raising=False)
    monkeypatch.setattr(ffseed, "universe", lambda: ["AAA", "BBB"])
    files = {"m5": _tiny("5", ["AAA", "BBB"]), "x5": _tiny("5", ["YYY"]), "m15": _tiny("15", ["AAA", "BBB"]),
             "m30": _tiny("30", ["AAA", "BBB"]), "m60": _tiny("60", ["AAA", "BBB"])}
    took = {}

    def obj(conn, syms, tf, windows, path, **kw):
        took[tf] = list(syms)
        with open(path, "wb") as f:
            f.write(b"x")
        return {"symbols": len(syms), "rows": 0}
    monkeypatch.setattr(ow, "build_tf_object", obj)
    monkeypatch.setattr(ow, "older_days", lambda *a, **k: {})

    def publish(switch, named, served=()):
        for name, value in (("FFSEED_SERVED", switch), ("FFSEED_SERVED_PACKS", named)):
            if value is None:
                monkeypatch.delenv(name, raising=False)
            else:
                monkeypatch.setenv(name, value)
        m = {"build": "B", "asof": ASOF.isoformat(), "ext": {"5": {"key": "x5"}},
             "tfs": {tf: dict({"key": f"m{tf}"}, **({"served": {"records": 2, "replaced": 2, "of": 2}} if tf in served else {}))
                     for tf in ("5", "15", "30", "60")}}
        took.clear()
        stood = {}
        ow.publish(m, put=lambda *a: True, pack_bytes=lambda entry, build, name: files[entry["key"]], now=1.0,
                   carry={}, stood_out=stood)
        return m, stood
    full = {"5": ["AAA", "BBB", "YYY"], "15": ["AAA", "BBB"], "30": ["AAA", "BBB"], "60": ["AAA", "BBB"]}
    # no main pack carries the server's rows: every symbol in every object, WHATEVER is named (the `e` packs will not
    # be taken: `unpaired`), so bars-api stays aligned to the packs devices hold
    for switch, named in ((None, "main,eth"), ("0", "main,eth"), ("dry", "main,eth"), ("1", "main"), ("1", None),
                          ("1", "main,eth"), ("1", "eth/5,eth/60")):
        m, stood = publish(switch, named)
        assert took == full and stood == {}, (switch, named)
        for tf in full:
            assert ow.eth_served_out(ASOF, tf, m) == frozenset(), (switch, named, tf)
    # the main 5m pack carries the server's rows: its symbols are in no line (the ext list's symbol stays), and with
    # `eth/5` named the rule says the same of the `e` pack's symbols
    m, stood = publish("1", "main,eth", served=("5",))
    assert took == dict(full, **{"5": ["YYY"]}) and stood == {"5": {"AAA", "BBB"}}
    assert ow.eth_served_out(ASOF, "5", m) == {"AAA", "BBB"} and ow.eth_served_out(ASOF, "15", m) == frozenset()
    assert ow.eth_served_out(ASOF, "5") == {"AAA", "BBB"}, "asked without a build: by the name, as it was"
    # the `e` 60m is the 15m's: named beside a main 15m pack that stands down
    m, _ = publish("1", "main,eth/60", served=("15",))
    assert ow.eth_served_out(ASOF, "15", m) == {"AAA", "BBB"} and ow.eth_served_out(ASOF, "60", m) == frozenset()
    m, _ = publish("dry", "main,eth", served=("5",))
    assert ow.eth_served_out(ASOF, "5", m) == frozenset(), "dry publishes the worker's packs: nothing is left out for an `e` pack"
    # their symbols cannot be read: nothing is left out for them, and the publish goes on
    monkeypatch.setattr(eth, "pack_symbols", lambda asof: 1 / 0)
    m, stood = publish("1", "main,eth", served=("5",))
    assert ow.eth_served_out(ASOF, "5", m) == frozenset() and stood == {"5": {"AAA", "BBB"}}


def test_G16b_a_main_rebuild_that_loses_a_main_pack_with_no_extended_publish_after_it_still_leaves_the_symbols_out(monkeypatch):
    """Review T1 of #6748, in the order the events come. The night's pair is served at 15m: the main 15m pack, and
    beside it the `e` 15m and the `e` 60m (its hours are the 15m's quarters). The pre-open pass republishes the main
    packs and its 15m goes back to the worker's rows (the confirmations did not land in time); the pass's extended
    publish is `too-late`, and the builder loop's next turn, where the one writer publishes that main build's rows, is
    past 04:00 ET. The night's `e` packs stay, made of bars-api's rows: the 15m object must not carry the worker's
    regular-session rows of their symbols, or bars-api installs them UNDER those packs."""
    from api.services import ffseed_intraday
    for name, value in (("FFSEED_ETH_ENABLED", "1"), ("FFSEED_SERVED", "1"), ("FFSEED_SERVED_PACKS", "main,eth")):
        monkeypatch.setenv(name, value)
    monkeypatch.delenv("ONE_WRITER_TFS", raising=False)
    monkeypatch.setattr(ffseed, "universe", lambda: ["AAA", "BBB"])
    monkeypatch.setattr(eth, "_rebuilt", set())
    files = {f"m{tf}": _tiny(tf, ["AAA", "BBB"]) for tf in ("5", "15", "30", "60")}
    took = {}

    def obj(conn, syms, tf, windows, path, **kw):
        took[tf] = list(syms)
        with open(path, "wb") as f:
            f.write(b"x")
        return {"symbols": len(syms), "rows": 0}
    monkeypatch.setattr(ow, "build_tf_object", obj)
    monkeypatch.setattr(ow, "older_days", lambda *a, **k: {})

    def mark(replaced=2):
        return {"served": {"records": 2, "replaced": replaced, "of": 2}}

    def main(build, served=()):
        return {"build": build, "asof": ASOF.isoformat(),
                "tfs": {tf: dict({"key": f"m{tf}"}, **(mark() if tf in served else {})) for tf in ("5", "15", "30", "60")}}

    def held(follows, served=("15", "60"), asof=ASOF, replaced=2):
        return {"build": "E1", "asof": asof.isoformat(), "main_build": follows,
                "tfs": {tf: mark(replaced) if tf in served else {} for tf in ("1", "5", "15", "30", "60")}}

    def publish(m):
        took.clear()
        stood = {}
        ow.publish(m, put=lambda *a: True, pack_bytes=lambda entry, build, name: files[entry["key"]], now=1.0, carry={},
                   stood_out=stood)
        return dict(took), stood
    full = {tf: ["AAA", "BBB"] for tf in ("5", "15", "30", "60")}
    gap = float(ffseed_intraday.gap_end(ASOF))
    # 1. the night: the main 15m stands down by itself, and the extended build that follows it is the held one
    night, state = main("N1", served=("15",)), {"held": held("N1")}
    monkeypatch.setattr(eth, "_held", lambda: state["held"])
    assert publish(night) == (dict(full, **{"15": []}), {"15": {"AAA", "BBB"}})
    # 2. the pre-open republish: its 15m carries the worker's rows. While the session's quiet gap is open and the
    #    extended rebuild after this build is still due, that rebuild follows: THE PAIRING makes its `e` packs the
    #    worker's, and the 15m rows are published, as for any pair that is the worker's on both sides
    morning = main("N2")
    assert eth.rebuild_due(ASOF, morning, state["held"]) == ("main", ["1", "15", "30", "5", "60"])
    assert not ow.eth_held_served(ASOF, "15", morning) and publish(morning) == (full, {})
    # 3. ...but the pass's extended publish was too late and this turn is past 04:00 ET: nothing follows. The symbols
    #    of the night's `e` packs are left out of the 15m object, and of no other (the 5m and 30m `e` packs are the
    #    worker's rows; the stored 60m is no `e` pack's source)
    monkeypatch.setattr(eth, "_wall", lambda: gap + 60.0)
    assert ffseed_intraday.cannot_run(ASOF, gap + 60.0) and ow.eth_held_served(ASOF, "15", morning)
    assert publish(morning) == (dict(full, **{"15": []}), {"15": {"AAA", "BBB"}})
    assert ow.eth_served_out(ASOF, "15", morning) == {"AAA", "BBB"} and ow.eth_served_out(ASOF, "60", morning) == frozenset()
    monkeypatch.setattr(eth, "_wall", lambda: gap)                        # the open itself: over
    assert publish(morning)[0]["15"] == []
    # 4. the same shape inside the gap: the rebuild after this build was tried and the night's packs are still held
    monkeypatch.setattr(eth, "_wall", lambda: NOW.timestamp())
    eth._rebuilt.add(f"{ASOF.isoformat()}/main/N2")
    assert eth.rebuild_due(ASOF, morning, state["held"]) is None and publish(morning)[0]["15"] == []
    monkeypatch.setenv("FFSEED_ETH_REBUILD", "0")                         # ...or no rebuild is made at all
    eth._rebuilt.clear()
    assert publish(morning)[0]["15"] == []
    monkeypatch.delenv("FFSEED_ETH_REBUILD")
    eth._rebuilt.add(f"{ASOF.isoformat()}/main/N2")
    # which series: the mark of the held pack read from it (the 60m alone still means the 15m; the 5m is the 5m's)
    for served, out in ((("60",), "15"), (("15",), "15"), (("5",), "5"), (("30",), "30"), (("1",), None), ((), None)):
        state["held"] = held("N1", served)
        assert publish(morning)[0] == dict(full, **({out: []} if out else {})), served
    state["held"] = held("N1", ("15",), replaced=0)                      # records equal to the worker's alone: no stand-down
    assert publish(morning)[0] == full
    # not left out: the held extended build is another session's; the extended build that followed N2 is held (the
    # pairing made it the worker's); the switch is not on (the undo's own rebuild feeds bars-api again, as before)
    state["held"] = held("N1", asof=ASOF - timedelta(days=1))
    assert publish(morning)[0] == full
    state["held"] = held("N2", served=())
    assert publish(morning)[0] == full
    state["held"] = held("N1")
    for switch in ("dry", "0"):
        monkeypatch.setenv("FFSEED_SERVED", switch)
        assert publish(morning)[0] == full, switch
    monkeypatch.setenv("FFSEED_SERVED", "1")
    assert publish(morning)[0]["15"] == []
    monkeypatch.setenv("FFSEED_SERVED_PACKS", "main")                     # what is named NOW changes nothing: the held mark is the fact
    assert publish(morning)[0]["15"] == []
    # a held manifest that cannot be read: nothing is left out, and the publish goes on
    monkeypatch.setattr(eth, "_held", lambda: 1 / 0)
    assert publish(morning) == (full, {})
    monkeypatch.setattr(eth, "_held", lambda: None)
    assert publish(morning) == (full, {})
    # the extended packs switched off since the night: their symbols cannot be named, and nothing is left out (the rule
    # of #6744 answered the same)
    monkeypatch.setattr(eth, "_held", lambda: state["held"])
    assert publish(morning)[0]["15"] == []
    monkeypatch.setenv("FFSEED_ETH_ENABLED", "0")
    assert publish(morning) == (full, {})
    eth._rebuilt.clear()
    assert eth.rebuild_due(ASOF, morning, state["held"]) is not None and ow.eth_held_served(ASOF, "15", morning), \
        "with the packs off no rebuild is made, whatever is due"


def test_G17_an_e_pack_is_taken_only_beside_a_main_pack_of_its_series_that_carries_the_servers_rows(on, monkeypatch, caplog):
    """THE PAIRING (N1 of the review of #6744): an `e` pack named without its main pack inside the budget is refused,
    with a line saying why, and none of its reads is begun."""
    import logging
    table = _table()

    def step(main, **kw):
        m, packs = _built(table)
        door = _door(table)
        on(door)
        caplog.clear()
        with caplog.at_level(logging.WARNING):
            out = sv.eth_step(ASOF, m, packs, main=main, **kw)
        return out, m, packs, door

    def taken(out, result="published"):
        return sorted(k for k, r in out.items() if r["result"] == result)
    assert sv.ETH_PAIR == {"5": "5", "15": "15", "30": "30", "60": "15"}
    # no main pack carries the server's rows (the budget reached none): only the 1m, which the one writer never writes
    out, m, packs, door = step(_mainm())
    assert taken(out) == ["eth/1"] and {c[2] for c in door.calls} == {"1"}, "no read of a refused pack is begun"
    for tf in ("5", "15", "30", "60"):
        r, src = out[f"eth/{tf}"], "15" if tf == "60" else tf
        assert r["result"].startswith(f"not taken: the main {src}m pack of build 20261119T0100Z does not carry the server's rows")
        assert r["paired"] is False and r["served"] == 0 and "served" not in m["tfs"][tf]
    assert sum(1 for rec in caplog.records if "not taken: the main" in rec.getMessage()) == 5, "a line a pack, and the last one"
    line = _done(caplog)
    assert line["all_read"] is True, "what was read was read whole: a refused pack had nothing to read"
    assert line["packs"]["eth/5"]["got"] == {"server": 0, "confirmed": 0, "back_to_worker": 0}
    # the main 15m does: the `e` 15m and the `e` 60m (its hours are the 15m's quarters) are taken; 5m and 30m are not
    assert taken(step(_mainm(("15",)))[0]) == ["eth/1", "eth/15", "eth/60"]
    assert taken(step(_mainm(("5", "30", "60")))[0]) == ["eth/1", "eth/30", "eth/5"], "the stored 60m pairs with no `e` pack"
    assert taken(step(_mainm(("5", "15", "30")))[0]) == sorted(f"eth/{tf}" for tf in eth.ETH_TFS)
    # records equal to the worker's alone are no stand-down; another session's main build pairs with nothing
    assert taken(step(_mainm(("5", "15", "30"), replaced=0))[0]) == ["eth/1"]
    assert taken(step(_mainm(("5", "15", "30"), asof=ASOF - timedelta(days=1)))[0]) == ["eth/1"]
    # every pack refused: no run is made at all
    monkeypatch.setenv("FFSEED_SERVED_PACKS", "eth/5,eth/30")
    out, m, packs, door = step(_mainm())
    assert sorted(out) == ["eth/30", "eth/5"] and door.calls == [] and all(r["paired"] is False for r in out.values())
    monkeypatch.setenv("FFSEED_SERVED_PACKS", "main,eth")
    # a caller that hands no main manifest asks no pairing
    assert len(taken(step(None)[0])) == 5
    # DRY writes no mark: a dry step with no main build of its own behind it refuses nothing (its lines are the rehearsal)
    monkeypatch.setenv("FFSEED_SERVED", "dry")
    assert len(taken(step(_mainm())[0], "dry: would publish")) == 5


def test_G17b_in_dry_the_main_build_of_the_same_run_says_what_it_would_have_published(on, monkeypatch):
    monkeypatch.setenv("FFSEED_SERVED", "dry")
    table = _table()
    door = _door(table)
    real_fetch = door.fetch                                                 # (the main pack's own reads: no rows here)
    door.fetch = lambda path: real_fetch(path) if "session=eth" in path else (
        200, {"x-bars-edge": "tier"}, json.dumps({"bars": [], "no_data": True}).encode())
    run, made = _main_begins(monkeypatch, on, table, door)                  # a dry main build that queues the `e` reads
    run.report.update({"5": {"replaced": 3, "result": "dry: would publish"},
                       "15": {"replaced": 0, "result": "dry: would publish (no record differs)"},
                       "30": {"replaced": 3, "result": "REFUSED: 1 of 3 sampled records differ from a second read"},
                       "60": {"result": "not taken: 0 s of the caller's room are left and this pack's step needs about 46 s"}})
    assert run.main_would is None
    run.close()
    assert run.main_would == frozenset({"5"}) and sv._early is run
    m, packs = _built(table)
    out = sv.eth_step(ASOF, m, packs, main=_mainm())
    assert sorted(k for k, r in out.items() if r["result"] == "dry: would publish") == ["eth/1", "eth/5"]
    assert all("would not carry the server's rows" in out[f"eth/{tf}"]["result"] for tf in ("15", "30", "60"))
    assert len(made) == 1 and run.reader.stopped == "closed"


def test_G17c_with_the_switch_on_the_published_manifest_decides_not_the_run(on, monkeypatch):
    table = _table()
    door = _door(table)
    real_fetch = door.fetch
    door.fetch = lambda path: real_fetch(path) if "session=eth" in path else (
        200, {"x-bars-edge": "tier"}, json.dumps({"bars": [], "no_data": True}).encode())
    run, made = _main_begins(monkeypatch, on, table, door)
    run.report.update({"5": {"replaced": 3, "result": "published"}})        # what this run believes it published...
    run.close()
    assert run.main_would == frozenset({"5"})
    m, packs = _built(table)
    out = sv.eth_step(ASOF, m, packs, main=_mainm(("15",)))                  # ...and what the published manifest says
    assert sorted(k for k, r in out.items() if r["result"] == "published") == ["eth/1", "eth/15", "eth/60"]
    assert out["eth/5"]["result"].startswith("not taken: the main 5m pack of build 20261119T0100Z does not carry")


# ---- G11: the pre-open pass ---------------------------------------------------------------------------------

def test_G11_the_pre_open_pass_holds_the_steps_seconds_before_its_extended_publish(monkeypatch):
    from api.services import ffseed_preopen as pre
    monkeypatch.setenv("FFSEED_ETH_ENABLED", "1")
    assert sv.preopen_reserve_s(eth=True) == 0 and pre.eth_own_s() == pre.ETH_PUBLISH_S
    monkeypatch.setenv("FFSEED_SERVED", "1")
    assert sv.preopen_reserve_s(eth=True) == 0 and sv.preopen_reserve_s() == 600, "on, but no `e` pack is named"
    base = pre.reserve_s()
    monkeypatch.setenv("FFSEED_SERVED_PACKS", "main,eth/5")
    assert sv.preopen_reserve_s(eth=True) == 600 and pre.eth_own_s() == pre.ETH_PUBLISH_S + 600
    assert pre.eth_publish_s() == pre.eth_own_s() and pre.reserve_s() == base + 600
    monkeypatch.setenv("FFSEED_SERVED_PREOPEN_S", "240")
    assert pre.eth_own_s() == pre.ETH_PUBLISH_S + 240
    monkeypatch.setenv("FFSEED_SERVED", "dry")
    assert pre.eth_own_s() == pre.ETH_PUBLISH_S + 240, "dry holds it too: the lines are the same"
    src = (REPO / "api" / "services" / "ffseed_preopen.py").read_text(encoding="utf-8")
    assert src.count("eth_publish_s() if ext_built else eth_own_s()") == 2, "both the reserve and the too-late test"


@pytest.mark.parametrize("switch, named, changed, room, want", [
    ("1", "main,eth", {"main": 3}, 7200, ["main", "eth"]),          # a main republish: the `e` packs follow it, this turn
    ("dry", "main,eth/5", {"main": 3}, 7200, ["main", "eth"]),      # dry too: the same lines
    ("0", "main,eth", {"main": 3}, 7200, ["main"]),                 # off: as before, only when a row of theirs changed
    (None, "main,eth", {"main": 3}, 7200, ["main"]),                # unset: as before
    ("1", "main", {"main": 3}, 7200, ["main"]),                     # no `e` pack named: as before
    ("1", None, {"main": 3}, 7200, ["main"]),                       # the list unset (main alone): as before
    ("1", "main,eth", {"eth": 2}, 7200, ["eth"]),                   # nothing of the main packs changed: as before
    ("0", "main,eth", {"main": 3, "eth": 2}, 7200, ["main", "eth"]),    # both changed, the switch off: as before
    ("1", "main,eth", {"main": 3}, 60, []),                         # too near the open for the main packs: no `e` either
    ("1", "main,eth", {"main": 3}, 3000, ["main"]),                 # the main publish left the `e` packs no room: too late
])
def test_G15_the_e_packs_follow_the_pre_open_main_republish_in_the_same_turn(monkeypatch, switch, named, changed, room, want):
    """THE MAIN PACKS FIRST, AND NEVER AT THEIR COST: the main publish is decided and made exactly as before (its own
    need, `MAIN_PUBLISH_S`, against the quiet gap), then the `e` packs when there is still room for them; when there is
    not, they are marked too late, as any extended publish of the pass is, and the main packs are out already."""
    from api.services import ffseed_intraday, ffseed_preopen as pre
    monkeypatch.setenv("FFSEED_ETH_ENABLED", "1")
    if switch is not None:
        monkeypatch.setenv("FFSEED_SERVED", switch)
    if named is not None:
        monkeypatch.setenv("FFSEED_SERVED_PACKS", named)
    state = {"asof": ASOF.isoformat(), "read": True, "changed": dict(changed), "published": {}, "done": False, "tries": 0}
    clock = {"t": 1000.0}
    monkeypatch.setattr(pre, "load_state", lambda: state)
    monkeypatch.setattr(pre, "save_state", lambda st: True)
    monkeypatch.setattr(pre, "_runs", {})
    monkeypatch.setattr(pre, "wm_now", lambda: False)
    monkeypatch.setattr(pre.time, "time", lambda: clock["t"])
    monkeypatch.setattr(ffseed_intraday, "gap_end", lambda asof: 1000.0 + room)
    monkeypatch.setattr(ffseed, "_read_published_manifest", lambda: {"build": "MAIN"})
    order, owed = [], []

    def publish_main(asof, wm_reserve_s=0.0):
        order.append("main")
        owed.append(wm_reserve_s)
        clock["t"] += 1500.0                                       # the main build and its uploads take 25 minutes
        return {"build": "M2"}
    monkeypatch.setattr(pre, "_publish_main", publish_main)
    monkeypatch.setattr(eth, "publish", lambda asof, main, **kw: (order.append("eth"), {"build": "E2"})[-1])
    main_fits = room >= pre.MAIN_PUBLISH_S + pre.OPEN_MARGIN_S
    follows = switch in ("1", "dry") and named is not None and "eth" in named and bool(changed.get("main"))
    pre._run(ASOF)
    assert order == want
    assert pre.served_eth_follows(changed) is follows
    if changed.get("main"):
        # the main packs' own decision reads nothing of the `e` packs: their need against the gap, as before
        assert (order[:1] == ["main"]) is main_fits and state["published"]["main"] == ("M2" if main_fits else "too-late")
        if main_fits:
            assert owed == [pre.eth_own_s() if follows or changed.get("eth") else 0], "the main build is told what the turn still owes"
    if follows and main_fits:
        late = room - 1500.0 < pre.eth_own_s() + pre.OPEN_MARGIN_S
        assert state["published"].get("eth") == ("too-late" if late else "E2") and ("eth" in order) is not late
    if follows and not main_fits:
        assert "eth" not in state["published"], "no main republish this turn: nothing for the `e` packs to follow"


def test_G12_the_order_is_the_nights_the_main_packs_before_the_e_packs_unless_the_night_is_closed(monkeypatch):
    from api.services import ffseed_intraday
    by = {"ext/5": [], "eth/1": [], "5": [], "eth/5": [], "60": [], "eth/60": [], "D": [], "ext/D": [], "30": []}
    gap = float(ffseed_intraday.gap_end(ASOF))
    assert sv.ORDER == ("D", "eth", "main", "ext") and sv.ORDER_TRADING == ("D", "main", "eth", "ext")
    assert sv.CLOSED_NIGHT_S == 12 * 3600 and sv.ETH_READ_ORDER == ("60", "30", "15", "5", "1")
    # a trading night (this file's clock: seven and a half hours before the next extended open): the main packs first
    assert not sv.closed_night(ASOF) and sv.order(ASOF) == sv.ORDER_TRADING == sv.order()
    assert sv.read_order(by, ASOF) == ("D", "60", "30", "5", "eth/60", "eth/5", "eth/1", "ext/D", "ext/5") == sv.read_order(by)
    door = Door()
    run = sv.Run(ASOF, "B", {"5": ["AAA"], "D": ["AAA"]}, how="dry", later={"eth/5": ["AAA"]}, threads=0, fetch=door.fetch,
                 now=door.now, mono=door.mono, sleep=door.sleep, order=lambda a, syms: list(syms))
    assert run.read_tfs == ("D", "5", "eth/5")
    run.end()
    # a closed night (twelve hours or more to the next extended open: a weekend, a holiday): the `e` packs first
    monkeypatch.setattr(sv, "_wall", lambda: gap - 12 * 3600)
    assert sv.closed_night(ASOF) and sv.order(ASOF) == sv.ORDER and sv.order() == sv.ORDER_TRADING, "no night named: not closed"
    assert sv.read_order(by, ASOF) == ("D", "eth/60", "eth/5", "eth/1", "60", "30", "5", "ext/D", "ext/5")
    run = sv.Run(ASOF, "B", {"5": ["AAA"], "D": ["AAA"]}, how="dry", later={"eth/5": ["AAA"]}, threads=0, fetch=door.fetch,
                 now=door.now, mono=door.mono, sleep=door.sleep, order=lambda a, syms: list(syms))
    assert run.read_tfs == ("D", "eth/5", "5"), "a run reads in the order of ITS night"
    run.end()
    monkeypatch.setattr(sv, "_wall", lambda: gap - 12 * 3600 + 1)
    assert not sv.closed_night(ASOF) and sv.order(ASOF) == sv.ORDER_TRADING
    # the variable, when set, is the order of every night
    monkeypatch.setenv("FFSEED_SERVED_ORDER", "D, ETH, main")
    assert sv.order(ASOF) == ("D", "eth", "main", "ext") == sv.order()
    monkeypatch.setenv("FFSEED_SERVED_ORDER", "ext")
    assert sv.order(ASOF) == ("ext", "D", "main", "eth"), "what the variable does not name follows in the night's own order"
    monkeypatch.setenv("FFSEED_SERVED_ORDER", "main")
    monkeypatch.setattr(sv, "_wall", lambda: gap - 12 * 3600)
    assert sv.order(ASOF) == ("main", "D", "eth", "ext") and sv.read_order(by, ASOF)[:4] == ("60", "D", "30", "5")
    monkeypatch.setenv("FFSEED_SERVED_ORDER", "eth/5,d,60,bogus,eth/7,ext/d")
    assert sv.order(ASOF) == ("eth/5", "D", "60", "ext/D", "eth", "main", "ext")
    assert sv.read_order(by, ASOF) == ("eth/5", "D", "60", "ext/D", "eth/60", "eth/1", "30", "5", "ext/5")
    # a night that cannot be told is not closed
    monkeypatch.delenv("FFSEED_SERVED_ORDER")
    monkeypatch.setattr(ffseed_intraday, "gap_end", lambda asof: 1 / 0)
    assert not sv.closed_night(ASOF) and sv.order(ASOF) == sv.ORDER_TRADING
    assert sv.Run._depth_of("eth/5") == 960 and sv.Run._depth_of("eth/60") == 600
