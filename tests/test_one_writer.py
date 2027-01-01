"""One writer for closed bars, slice 1 (2026-12-12, api/services/one_writer.py; docs/charts/one-writer.md).

The worker publishes the RAW rows its published packs were built from (ONE_WRITER_PUBLISH); bars-api measures its own
store against them (ONE_WRITER_INSTALL=dry): the count that must reach 0 once bars-api installs them (slice 2). A real
bars.db for each side (`_DB_PATH` switched, as tests/test_pack_reconcile.py does), real packs (ffseed_format.PackBuilder),
R2 a dict.
"""
from __future__ import annotations

import gzip
import hashlib
import json
import os
import time
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest

from api.services import bars_fetch
from api.services import ffseed_format as fmt
from api.services import one_writer as ow

ET = ZoneInfo("America/New_York")
MON, TUE = (2026, 12, 7), (2026, 12, 8)
ASOF = "2026-12-08"
SAT_NIGHT = datetime(2026, 12, 12, 22, 0, tzinfo=ET)


def _ts(d, h, m) -> int:
    return int(datetime(*d, h, m, tzinfo=ET).timestamp())


def _fives(d, seed=0, base=1000):
    """A whole extended day of 5m bars (04:00-20:00 ET)."""
    out, t, stop, i = [], _ts(d, 4, 0), _ts(d, 20, 0), 0
    while t < stop:
        p = 40.0 + ((i * 7 + seed) % 11) * 0.01
        out.append({"t": t, "o": p, "h": round(p + 0.05, 2), "l": round(p - 0.05, 2), "c": round(p + 0.01, 2),
                    "v": base + i + seed})
        t += 300
        i += 1
    return out


def _series(fives):
    fifteen = bars_fetch._resample_derived("15", fives)
    return {"5": fives, "15": fifteen, "30": bars_fetch._resample_derived("30", fifteen),
            "60": bars_fetch._resample_derived("60", fifteen)}


def _rth(rows):
    def mins(b):
        d = datetime.fromtimestamp(b["t"], ET)
        return d.hour * 60 + d.minute
    return [b for b in rows if 9 * 60 + 30 <= mins(b) < 16 * 60]


#: AAA / BBB are in every main pack, EXT only in the ext 5m pack, OUT is stored and in no pack
WORLD = {s: _series(_fives(MON, i) + _fives(TUE, i + 1)) for i, s in enumerate(("AAA", "BBB", "EXT", "OUT"))}
MAIN, EXT = ("AAA", "BBB"), ("EXT",)
DAILY = {s: [{"t": d, "o": 40.0 + i, "h": 41.0 + i, "l": 39.0 + i, "c": 40.5 + i, "v": 1_000_000 + i}
             for d in ("2026-12-07", "2026-12-08")] for i, s in enumerate(MAIN)}


def _use(sq, path):
    sq._DB_PATH = str(path)
    sq.bump_db_epoch()
    sq.init_db()


@pytest.fixture
def sq(tmp_path, monkeypatch):
    from api.services import bars_api_roles
    from api.services import bars_sqlite as sq
    monkeypatch.setattr(sq, "_DB_PATH", str(tmp_path / "worker.db"))
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    for k in ("ONE_WRITER_PUBLISH", "ONE_WRITER_INSTALL", "ONE_WRITER_TFS", "ONE_WRITER_SESSIONS", "ONE_WRITER_YIELD",
              "ONE_WRITER_INSTALL_MAX_PCT", "ONE_WRITER_REREAD", "ONE_WRITER_REREAD_DAYS", "ONE_WRITER_CARRY_DAYS",
              "ONE_WRITER_REREAD_RATE", "ONE_WRITER_REREAD_MAX_S"):
        monkeypatch.delenv(k, raising=False)
    ow._yielded_buf.clear()
    monkeypatch.setattr(bars_api_roles, "is_follower", lambda: False)
    _use(sq, tmp_path / "worker.db")
    yield sq
    sq.bump_db_epoch()


def _load(sq, world, skip=()):
    for sym, series in world.items():
        for tf, rows in series.items():
            sq.put_bars(sym, tf, [b for b in rows if (sym, tf, b["t"]) not in skip])


@pytest.fixture
def r2():
    return {}


def _io(r2, order=None, refuse=()):
    def put(k, b, ct):
        if any(k.endswith(x) for x in refuse):
            return False
        if order is not None:
            order.append(k)
        r2[k] = b
        return True
    return r2.get, put


def _load_daily(sq, daily=None):
    for sym, rows in (daily or DAILY).items():
        sq.put_bars(sym, "D", rows, date_tf=True)


def _packs(r2, build="B1", daily=False, world=None):
    """The packs devices hold (regular hours, built from `world`, default WORLD), and `ffseed/latest.json` naming them."""
    world = world or WORLD
    m = {"kind": fmt.KIND, "build": build, "asof": ASOF, "tfs": {}, "ext": {}}
    if daily:
        pb = fmt.PackBuilder("D", asof=ASOF, build=build, depth=10_000)
        for s in MAIN:
            pb.add_served(s, [dict(b) for b in DAILY[s]])
        data = pb.finish()
        r2[f"ffseed/{build}/D.ffs"] = data
        m["tfs"]["D"] = {"key": f"ffseed/{build}/D.ffs", "sha256": hashlib.sha256(data).hexdigest()}
    for tf in ("5", "15", "30", "60"):
        for where, syms in (("tfs", MAIN), ("ext", EXT)):
            if where == "ext" and tf != "5":
                continue
            pb = fmt.PackBuilder(tf, asof=ASOF, build=build, depth=10_000)
            for s in syms:
                pb.add_served(s, _rth(world[s][tf]))
            data = pb.finish()
            key = f"ffseed/{build}/{'ext-' if where == 'ext' else ''}{tf}.ffs"
            r2[key] = data
            m[where][tf] = {"key": key, "sha256": hashlib.sha256(data).hexdigest()}
    r2[ow.MAIN_MANIFEST] = json.dumps(m).encode()
    return m


def _object(r2, idx, tf):
    e = idx["tfs"][tf]
    blob = r2[e["key"]]
    assert hashlib.sha256(blob).hexdigest() == e["sha256"]
    return {s: rows for s, rows in (json.loads(x) for x in gzip.decompress(blob).splitlines() if x.strip())}


def _publish(sq, r2, **kw):
    get, put = _io(r2, **{k: v for k, v in kw.items() if k in ("order", "refuse")})
    return ow.publish_due(get=get, put=put, pack_bytes=ow._r2_pack(get), now=float(_ts((2026, 12, 8), 21, 0)))


def _all_rows(sq):
    return sq._conn().execute("SELECT ticker, tf, ts, o, h, l, c, v FROM ohlcv ORDER BY 1, 2, 3").fetchall()


# ── off ────────────────────────────────────────────────────────────────────────────────────────────────────────────

def test_both_sides_are_off_by_default_and_read_nothing(sq, r2):
    asked = []

    def get(k):
        asked.append(k)
        return r2.get(k)
    _packs(r2)
    assert ow.publish_mode() == "0" and ow.install_mode() == "0"
    assert ow.publish_due(get=get, put=lambda *a: asked.append(a) or True, pack_bytes=ow._r2_pack(get)) is None
    assert ow.install_step(SAT_NIGHT, get=get, background=False) is None
    assert asked == [], "off must not even read the manifest"


# ── the worker publishes ───────────────────────────────────────────────────────────────────────────────────────────

def test_the_worker_publishes_the_packed_rows_of_the_asof_session_index_last(sq, r2, monkeypatch):
    monkeypatch.setenv("ONE_WRITER_PUBLISH", "1")
    _load(sq, WORLD)
    _packs(r2)
    order = []
    idx = _publish(sq, r2, order=order)
    assert idx and order[-1] == ow.INDEX_KEY, "the index goes up LAST"
    assert json.loads(r2[ow.INDEX_KEY]) == idx
    assert sorted(idx["tfs"]) == ["15", "30", "5", "60"]
    lo, hi = _ts(TUE, 9, 30), _ts(TUE, 16, 0)
    assert idx["windows"] == [[lo, hi]]
    for tf in ("5", "15", "30", "60"):
        obj = _object(r2, idx, tf)
        want = set(MAIN) | (set(EXT) if tf == "5" else set())
        assert set(obj) == want, f"tf {tf}: exactly the symbols its packs hold (OUT is stored and in no pack)"
        for s, rows in obj.items():
            stored = [list(r) for r in sq._conn().execute(
                "SELECT ts, o, h, l, c, v FROM ohlcv WHERE ticker=? AND tf=? AND ts>=? AND ts<? ORDER BY ts",
                (s, tf, lo, hi)).fetchall()]
            assert rows == stored, f"{s} {tf}: the worker's rows AS STORED, value for value"
            assert rows and all(lo <= r[0] < hi for r in rows), "regular hours of the as-of session only"
        assert idx["tfs"][tf]["rows"] == sum(len(r) for r in obj.values())
    # once a build
    n = len(order)
    assert _publish(sq, r2, order=order) == {"published": True, "build": "B1"} and len(order) == n


def test_more_sessions_reach_back_from_the_asof_session(sq, r2, monkeypatch):
    monkeypatch.setenv("ONE_WRITER_PUBLISH", "1")
    monkeypatch.setenv("ONE_WRITER_SESSIONS", "2")
    monkeypatch.setenv("ONE_WRITER_TFS", "15")
    _load(sq, WORLD)
    _packs(r2)
    idx = _publish(sq, r2)
    assert idx["windows"] == [[_ts(MON, 9, 30), _ts(MON, 16, 0)], [_ts(TUE, 9, 30), _ts(TUE, 16, 0)]]
    assert list(idx["tfs"]) == ["15"]
    rows = _object(r2, idx, "15")["AAA"]
    assert rows[0][0] == _ts(MON, 9, 30) and rows[-1][0] == _ts(TUE, 15, 45)
    assert not any(_ts(MON, 16, 0) <= r[0] < _ts(TUE, 9, 30) for r in rows), "never the extended hours between"


def test_a_pack_that_cannot_be_read_whole_publishes_no_rows_for_its_timeframe(sq, r2, monkeypatch):
    monkeypatch.setenv("ONE_WRITER_PUBLISH", "1")
    _load(sq, WORLD)
    m = _packs(r2)
    r2[m["tfs"]["15"]["key"]] += b"x"                     # not the manifest's sha256
    idx = _publish(sq, r2)
    assert "15" not in idx["tfs"] and idx["skipped"] == {"15": "no readable pack"}
    assert sorted(idx["tfs"]) == ["30", "5", "60"]


def test_a_refused_upload_publishes_no_index_and_is_tried_again(sq, r2, monkeypatch):
    monkeypatch.setenv("ONE_WRITER_PUBLISH", "1")
    _load(sq, WORLD)
    _packs(r2)
    assert _publish(sq, r2, refuse=("/30.ndjson.gz",)) is None
    assert ow.INDEX_KEY not in r2, "an index never names an object that is not up"
    idx = _publish(sq, r2)
    assert idx and sorted(idx["tfs"]) == ["15", "30", "5", "60"], "not marked: the next tick publishes"


def test_the_seed_loop_publishes_right_after_the_build(sq, monkeypatch):
    from api.services import ffseed
    order = []
    monkeypatch.setattr(ffseed, "tick", lambda: order.append("build"))
    monkeypatch.setattr(ffseed, "wm_step", lambda: order.append("wm"))
    monkeypatch.setattr(ow, "publish_due", lambda: order.append("one-writer"))
    ffseed._loop_once()
    assert order == ["build", "wm", "one-writer"]


# ── bars-api measures ──────────────────────────────────────────────────────────────────────────────────────────────

def _setup(sq, r2, tmp_path, monkeypatch, *, skip_worker=(), skip_bars_api=(), tweak=None, daily=None):
    """The worker's store and packs, its publish, then bars-api's store (the active one on return)."""
    monkeypatch.setenv("ONE_WRITER_PUBLISH", "1")
    _load(sq, WORLD, skip=skip_worker)
    if daily is not None:
        _load_daily(sq)
    _packs(r2, daily=daily is not None)
    idx = _publish(sq, r2)
    assert idx
    _use(sq, tmp_path / "bars-api.db")
    _load(sq, WORLD, skip=skip_bars_api)
    if daily is not None:
        _load_daily(sq, daily)
    if tweak:
        tweak(sq)
    return idx


def _measured(sq, r2, tmp_path, monkeypatch, *, mode="dry", **kw):
    _setup(sq, r2, tmp_path, monkeypatch, **kw)
    monkeypatch.setenv("ONE_WRITER_INSTALL", mode)
    before = _all_rows(sq)
    assert ow.install_step(SAT_NIGHT, get=r2.get, background=False) == "B1"
    assert _all_rows(sq) == before, "dry writes NOTHING into bars-api's store"
    return json.loads((Path(os.environ["DATA_DIR"]) / ow._INSTALL_DRY_FILE).read_text())


def test_equal_stores_measure_zero_the_proof_of_one_writer(sq, r2, tmp_path, monkeypatch):
    got = _measured(sq, r2, tmp_path, monkeypatch)
    tot = got["stats"]["total"]
    assert tot["rows"] > 0 and tot["same"] == tot["rows"]
    assert tot["differs"] + tot["missing"] + tot["extra"] == 0 and got["diffs"] == []


def test_bars_api_counts_every_way_its_store_is_not_the_workers(sq, r2, tmp_path, monkeypatch):
    big, one, gone, extra = _ts(TUE, 10, 30), _ts(TUE, 11, 0), _ts(TUE, 12, 0), _ts(TUE, 14, 0)

    def tweak(s):
        s.put_bars("AAA", "5", [dict(b, v=b["v"] + 4500) for b in WORLD["AAA"]["5"] if b["t"] == big])
        s.put_bars("BBB", "5", [dict(b, v=b["v"] + 1) for b in WORLD["BBB"]["5"] if b["t"] == one])
    got = _measured(sq, r2, tmp_path, monkeypatch, tweak=tweak,
                    skip_bars_api={("BBB", "15", gone)},          # bars-api lacks a bar the worker holds
                    skip_worker={("AAA", "30", extra)})           # bars-api holds a bar the worker does not
    st = got["stats"]["tfs"]
    assert (st["5"]["differs"], st["5"]["flagged"]) == (2, 1), "+4,500 is past the reconcile's floor, +1 share is not"
    assert st["15"]["missing"] == 1 and st["30"]["extra"] == 1
    assert st["60"]["differs"] + st["60"]["missing"] + st["60"]["extra"] == 0
    x30 = next(b for b in WORLD["AAA"]["30"] if b["t"] == extra)
    g15 = next(b for b in WORLD["BBB"]["15"] if b["t"] == gone)
    assert [(d["sym"], d["tf"], d["t"], d["dv"], d["flagged"]) for d in got["diffs"]] == [
        ("AAA", "30", extra, x30["v"], True),          # largest |volume change| first: an extra row counts its volume
        ("AAA", "5", big, 4500, True),
        ("BBB", "15", gone, g15["v"], True),           # so does a missing one
        ("BBB", "5", one, 1, False)] and x30["v"] > 4500 > g15["v"]
    assert got["diffs_total"] == 4
    # once a build
    assert ow.install_step(SAT_NIGHT, get=r2.get, background=False) is None


def test_an_open_or_close_moved_a_cent_is_flagged_by_the_reconciles_one_rule(sq, r2, tmp_path, monkeypatch):
    """(2026-12-17) compare_tf asks pack_reconcile._differs with (open, close, volume) of each side: a cent on the open
    alone, volume and close the same, is a difference worth a write. Before, the call named (close, volume) only and
    every measuring pass with a differing row died in a TypeError (bars-api's `[one-writer] install run failed`)."""
    at, cl = _ts(TUE, 10, 30), _ts(TUE, 11, 0)

    def tweak(s):
        s.put_bars("AAA", "5", [dict(b, o=round(b["o"] + 0.01, 2)) for b in WORLD["AAA"]["5"] if b["t"] == at])
        s.put_bars("BBB", "5", [dict(b, c=round(b["c"] + 0.01, 2)) for b in WORLD["BBB"]["5"] if b["t"] == cl])
    got = _measured(sq, r2, tmp_path, monkeypatch, tweak=tweak)
    st = got["stats"]["tfs"]["5"]
    assert (st["differs"], st["flagged"]) == (2, 2)
    assert sorted((d["sym"], d["t"], d["flagged"]) for d in got["diffs"]) == [("AAA", at, True), ("BBB", cl, True)]


def test_an_unreadable_object_marks_nothing_and_is_measured_next_pass(sq, r2, tmp_path, monkeypatch):
    monkeypatch.setenv("ONE_WRITER_PUBLISH", "1")
    _load(sq, WORLD)
    _packs(r2)
    idx = _publish(sq, r2)
    _use(sq, tmp_path / "bars-api.db")
    _load(sq, WORLD)
    monkeypatch.setenv("ONE_WRITER_INSTALL", "dry")
    key = idx["tfs"]["15"]["key"]
    good, r2[key] = r2[key], r2[key][:-3]
    out = ow.run_install(ow.load_index(r2.get), get=r2.get)
    assert out["unreadable"] == ["15"] and "total" not in out
    r2[key] = good
    assert ow.install_step(SAT_NIGHT, get=r2.get, background=False) == "B1", "not marked done: measured again"


def test_bars_api_never_measures_inside_the_session_nor_on_a_follower(sq, r2, monkeypatch):
    from api.services import bars_api_roles
    monkeypatch.setenv("ONE_WRITER_INSTALL", "dry")
    asked = []

    def get(k):
        asked.append(k)
        return None
    assert ow.install_step(datetime(2026, 12, 8, 10, 0, tzinfo=ET), get=get, background=False) is None
    monkeypatch.setattr(bars_api_roles, "is_follower", lambda: True)
    assert ow.install_step(SAT_NIGHT, get=get, background=False) is None
    assert asked == []


# ── bars-api installs (slice 2) ────────────────────────────────────────────────────────────────────────────────────

BIG, ONE, GONE, EXTRA = _ts(TUE, 10, 30), _ts(TUE, 11, 0), _ts(TUE, 12, 0), _ts(TUE, 14, 0)


def _differ(s):
    """bars-api's own rows: AAA's 5m 10:30 +4,500, BBB's 5m 11:00 +1 share."""
    s.put_bars("AAA", "5", [dict(b, v=b["v"] + 4500) for b in WORLD["AAA"]["5"] if b["t"] == BIG])
    s.put_bars("BBB", "5", [dict(b, v=b["v"] + 1) for b in WORLD["BBB"]["5"] if b["t"] == ONE])


DIFFER = dict(tweak=_differ, skip_bars_api={("BBB", "15", GONE)}, skip_worker={("AAA", "30", EXTRA)})


def _row(sq, sym, tf, t):
    r = sq._conn().execute("SELECT ts, o, h, l, c, v FROM ohlcv WHERE ticker=? AND tf=? AND ts=?", (sym, tf, t)).fetchone()
    return None if r is None else list(r)


def _worker_row(sym, tf, t):
    b = next(b for b in WORLD[sym][tf] if b["t"] == t)
    return [b["t"], b["o"], b["h"], b["l"], b["c"], b["v"]]


def _install(sq, r2, monkeypatch, *, expect="B1"):
    monkeypatch.setenv("ONE_WRITER_INSTALL", "1")
    get, put = _io(r2)
    assert ow.install_step(SAT_NIGHT, get=get, put=put, background=False) == expect
    path = Path(os.environ["DATA_DIR"]) / ow._INSTALL_FILE["1"]
    return json.loads(path.read_text()) if path.exists() else None


def test_install_1_makes_bars_apis_rows_the_workers_and_never_deletes_one(sq, r2, tmp_path, monkeypatch):
    _setup(sq, r2, tmp_path, monkeypatch, **DIFFER)
    extra_row = _row(sq, "AAA", "30", EXTRA)
    got = _install(sq, r2, monkeypatch)["stats"]
    assert got["total"]["differs"] == 2 and got["total"]["missing"] == 1 and got["total"]["extra"] == 1, "before"
    assert got["installed_total"]["written"] == 3 and got["refused"] == {} and got["stopped"] is None
    assert got["after"]["differs"] + got["after"]["missing"] == 0, "the proof, measured right after the writes"
    assert got["after"]["extra"] == 1
    for sym, tf, t in (("AAA", "5", BIG), ("BBB", "5", ONE), ("BBB", "15", GONE)):
        assert _row(sq, sym, tf, t) == _worker_row(sym, tf, t), f"{sym} {tf}: the worker's row"
    assert _row(sq, "AAA", "30", EXTRA) == extra_row, "a row the worker lacks is NEVER deleted"
    prop = json.loads(gzip.decompress(r2[ow.PROPOSALS_KEY.format(build="B1")]))
    assert prop["extra"] == [["AAA", "30", EXTRA, extra_row]] and got["proposals_published"] is True
    logged = sq._conn().execute("SELECT sym, tf, ts, reason FROM reseal_changes ORDER BY 1, 2, 3").fetchall()
    assert logged == [("AAA", "5", BIG, "one-writer"), ("BBB", "15", GONE, "insert"), ("BBB", "5", ONE, "one-writer")], \
        "the undo log first, every key (a key bars-api lacked as an insert)"
    installs = json.loads((Path(os.environ["DATA_DIR"]) / ow._INSTALLS_FILE).read_text())["installs"]
    assert [(i["build"], i["symbols"]) for i in installs] == [("B1", ["AAA", "BBB"])]
    # once a build; the measurement next night reads zero
    assert ow.install_step(SAT_NIGHT, get=r2.get, background=False) is None
    monkeypatch.setenv("ONE_WRITER_INSTALL", "dry")
    assert ow.install_step(SAT_NIGHT, get=r2.get, background=False) == "B1"
    tot = json.loads((Path(os.environ["DATA_DIR"]) / ow._INSTALL_DRY_FILE).read_text())["stats"]["total"]
    assert tot["differs"] + tot["missing"] == 0 and tot["extra"] == 1


def test_undo_puts_bars_apis_rows_back(sq, r2, tmp_path, monkeypatch):
    _setup(sq, r2, tmp_path, monkeypatch, **DIFFER)
    before = _all_rows(sq)
    _install(sq, r2, monkeypatch)
    assert _all_rows(sq) != before
    res = ow.undo()
    assert res["build"] == "B1" and sorted(res["restored"]) == ["AAA", "BBB"] and res["refused"] == {}
    assert _all_rows(sq) == before, "every row as it was, the inserted one deleted"


def test_the_breaker_refuses_a_timeframe_too_far_from_the_workers(sq, r2, tmp_path, monkeypatch):
    _setup(sq, r2, tmp_path, monkeypatch, **DIFFER)
    monkeypatch.setenv("ONE_WRITER_INSTALL_MAX_PCT", "0.5")    # 5m: 2 of 234 rows differ (0.85%); 15m: 1 of 52 (1.9%)
    before5, before15 = _row(sq, "AAA", "5", BIG), _row(sq, "BBB", "15", GONE)
    got = _install(sq, r2, monkeypatch)["stats"]
    assert sorted(got["refused"]) == ["15", "5"]
    assert before15 is None
    assert _row(sq, "AAA", "5", BIG) == before5 and _row(sq, "BBB", "15", GONE) is None
    assert got["installed_total"].get("written", 0) == 0


def test_install_waits_for_the_build_devices_hold_the_settle_and_the_reconcile(sq, r2, tmp_path, monkeypatch):
    from api.services import pack_reconcile as pr
    _setup(sq, r2, tmp_path, monkeypatch, **DIFFER)
    monkeypatch.setenv("ONE_WRITER_INSTALL", "1")
    before = _all_rows(sq)
    held = json.loads(r2[ow.MAIN_MANIFEST])
    r2[ow.MAIN_MANIFEST] = json.dumps(dict(held, build="B2")).encode()       # devices hold a newer build
    assert ow.install_step(SAT_NIGHT, get=r2.get, background=False) is None
    r2[ow.MAIN_MANIFEST] = json.dumps(held).encode()
    monkeypatch.setattr(pr, "settle_running", lambda: True)
    assert ow.install_step(SAT_NIGHT, get=r2.get, background=False) is None
    monkeypatch.setattr(pr, "settle_running", lambda: False)
    pr._running.set()
    try:
        assert ow.install_step(SAT_NIGHT, get=r2.get, background=False) is None
    finally:
        pr._running.clear()
    assert _all_rows(sq) == before
    assert ow.install_step(SAT_NIGHT, get=r2.get, background=False) == "B1" and _all_rows(sq) != before


def test_a_wick_bars_apis_spike_repair_removed_stays_removed(sq, r2, tmp_path, monkeypatch):
    from api.services import spike_repair
    b = next(b for b in WORLD["AAA"]["5"] if b["t"] == BIG)

    def repaired(s):
        s.put_bars("AAA", "5", [dict(b, h=max(b["o"], b["c"]))])               # bars-api cut the wick
        spike_repair.record_keys("AAA", "5", [BIG], float(_ts(TUE, 20, 30)))
    _setup(sq, r2, tmp_path, monkeypatch, tweak=repaired)
    mine = _row(sq, "AAA", "5", BIG)
    got = _install(sq, r2, monkeypatch)["stats"]
    assert got["tfs"]["5"]["repaired"] == 1 and got["tfs"]["5"]["differs"] == 0
    assert _row(sq, "AAA", "5", BIG) == mine


def test_daily_is_measured_never_written(sq, r2, tmp_path, monkeypatch):
    monkeypatch.setenv("ONE_WRITER_TFS", "5,D")
    theirs = {s: [dict(b, v=b["v"] + 50_000) if b["t"] == "2026-12-08" else b for b in rows] for s, rows in DAILY.items()}
    idx = _setup(sq, r2, tmp_path, monkeypatch, daily=theirs)
    assert idx["tfs"]["D"]["windows"] == [[20261208, 20261209]]
    assert sorted(_object(r2, idx, "D")) == ["AAA", "BBB"]
    assert _object(r2, idx, "D")["AAA"][0][0] == 20261208
    before = _all_rows(sq)
    got = _install(sq, r2, monkeypatch)["stats"]
    assert got["tfs"]["D"]["differs"] == 2 and got["tfs"]["D"]["flagged"] == 2
    assert "D" not in got["installed"] and _all_rows(sq) == before


def test_another_split_basis_is_counted_and_never_written(sq, r2, tmp_path, monkeypatch):
    lo, hi = _ts(TUE, 9, 30), _ts(TUE, 16, 0)

    def doubled(s):                                 # bars-api's BBB 5m on another basis (a split one side applied)
        s.put_bars("BBB", "5", [dict(b, o=b["o"] * 2, h=b["h"] * 2, l=b["l"] * 2, c=b["c"] * 2)
                                for b in WORLD["BBB"]["5"] if lo <= b["t"] < hi and b["t"] != GONE])
    _setup(sq, r2, tmp_path, monkeypatch, tweak=doubled, skip_bars_api={("BBB", "5", GONE)})
    before = _row(sq, "BBB", "5", ONE)
    got = _install(sq, r2, monkeypatch)["stats"]
    st = got["installed"]["5"]
    assert got["tfs"]["5"]["basis"] == 77 and got["tfs"]["5"]["missing"] == 1 and got["tfs"]["5"]["differs"] == 0
    assert st["basis_symbols"] == 1 and st["written"] == 0
    assert got["marked"]["5"] == 2, "AAA and EXT are the authority's now; BBB (another basis) is not"
    assert _row(sq, "BBB", "5", GONE) is None and _row(sq, "BBB", "5", ONE) == before, "one series, one basis"


# ── the yield gate (slice 3) ───────────────────────────────────────────────────────────────────────────────────────

def _rewrite(sq, sym, tf, t, dv=0, **ch):
    """A bars-api writer (the settle, a heal) rewriting one bar of (sym, tf)."""
    b = next(b for b in WORLD[sym][tf] if b["t"] == t)
    return sq.put_bars(sym, tf, [dict(b, v=b["v"] + dv, **ch)])


def _markers(sq):
    return sq._conn().execute("SELECT ticker, tf, ymd, build FROM one_writer_authority ORDER BY 1, 2").fetchall()


def test_an_install_marks_the_days_it_holds_and_the_gate_is_off_by_default(sq, r2, tmp_path, monkeypatch):
    _setup(sq, r2, tmp_path, monkeypatch)
    got = _install(sq, r2, monkeypatch)["stats"]
    assert got["marked"] == {"15": 2, "30": 2, "5": 3, "60": 2}
    assert ("AAA", "5", 20261208, "B1") in _markers(sq) and len(_markers(sq)) == 9
    assert _rewrite(sq, "AAA", "5", BIG, dv=999) == 1
    assert _row(sq, "AAA", "5", BIG)[5] == _worker_row("AAA", "5", BIG)[5] + 999, "off: every writer writes, as today"


def test_the_gate_keeps_the_authoritys_row_and_proposes_the_rewrite(sq, r2, tmp_path, monkeypatch):
    _setup(sq, r2, tmp_path, monkeypatch)
    _install(sq, r2, monkeypatch)
    monkeypatch.setenv("ONE_WRITER_YIELD", "1")
    mine = _row(sq, "AAA", "5", BIG)
    assert _rewrite(sq, "AAA", "5", BIG, dv=999) == 0 and _row(sq, "AAA", "5", BIG) == mine
    # the live store's door too; another ticker in the same write (never installed) is written
    out_b = next(b for b in WORLD["OUT"]["5"] if b["t"] == BIG)
    aaa_b = next(b for b in WORLD["AAA"]["5"] if b["t"] == BIG)
    assert sq.put_bars_many("5", {"AAA": [dict(aaa_b, v=aaa_b["v"] + 7)], "OUT": [dict(out_b, v=out_b["v"] + 7)]}) == 1
    assert _row(sq, "AAA", "5", BIG) == mine and _row(sq, "OUT", "5", BIG)[5] == out_b["v"] + 7
    got = ow.take_yielded()
    assert [(g[0], g[1], g[2], g[3][5]) for g in got] == [("AAA", "5", BIG, aaa_b["v"] + 7)], "the newest per key"
    assert got[0][5].startswith("test_one_writer.py:"), got[0][5]
    assert ow.take_yielded() == []
    # the install's own rows pass (`authority_bypass`)
    held = {BIG: mine}
    assert ow._write("AAA", "5", held, [[BIG, mine[1], mine[2], mine[3], mine[4], mine[5] + 3]], time.time()) == 1
    assert _row(sq, "AAA", "5", BIG)[5] == mine[5] + 3


def test_the_gate_never_stops_today_an_unmarked_day_extended_hours_a_rescale_or_a_wick_repair(sq, r2, tmp_path,
                                                                                             monkeypatch):
    _setup(sq, r2, tmp_path, monkeypatch)
    _install(sq, r2, monkeypatch)
    monkeypatch.setenv("ONE_WRITER_YIELD", "1")
    mon, pre = _ts(MON, 10, 30), _ts(TUE, 8, 0)
    assert _rewrite(sq, "AAA", "5", mon, dv=5) == 1, "a day no install marked"
    assert _rewrite(sq, "AAA", "5", pre, dv=5) == 1, "extended hours are not the packs' rows"
    b = next(b for b in WORLD["AAA"]["5"] if b["t"] == BIG)
    assert _rewrite(sq, "AAA", "5", BIG, o=b["o"] * 2, h=b["h"] * 2, l=b["l"] * 2, c=b["c"] * 2) == 1,         "a split repair's rescale applies"
    w = next(b for b in WORLD["AAA"]["5"] if b["t"] == ONE)
    assert _rewrite(sq, "AAA", "5", ONE, h=max(w["o"], w["c"])) == 1, "a spike repair's narrower wick applies"
    monkeypatch.setattr(ow, "_et_midnight", lambda now=None: _ts(TUE, 0, 0))     # TUE is today: its forming session
    t = _ts(TUE, 13, 0)
    assert _rewrite(sq, "AAA", "5", t, dv=5) == 1, "today's bars are the stream's"
    assert ow.take_yielded() == []


def test_undo_clears_the_markers_it_set(sq, r2, tmp_path, monkeypatch):
    _setup(sq, r2, tmp_path, monkeypatch, **DIFFER)
    _install(sq, r2, monkeypatch)
    monkeypatch.setenv("ONE_WRITER_YIELD", "1")
    res = ow.undo()
    assert res["markers_cleared"] == 9 and _markers(sq) == []
    assert _rewrite(sq, "AAA", "5", BIG, dv=5) == 1


def test_a_store_without_markers_gates_nothing(sq, r2, tmp_path, monkeypatch):
    """A snapshot swapped in (or a fresh store) holds no `one_writer_authority`: the gate fails open."""
    _setup(sq, r2, tmp_path, monkeypatch)
    _install(sq, r2, monkeypatch)
    monkeypatch.setenv("ONE_WRITER_YIELD", "1")
    c = sq._conn()
    c.execute("DROP TABLE one_writer_authority")
    c.commit()
    assert _rewrite(sq, "AAA", "5", BIG, dv=5) == 1


# ── slice 4: older days carried, the proposals re-read ─────────────────────────────────────────────────────────────

MON_T = _ts(MON, 10, 30)


def _bumped(world, sym, tf, t, dv):
    w = {s: {k: [dict(b) for b in rows] for k, rows in ser.items()} for s, ser in world.items()}
    w[sym][tf] = [dict(b, v=b["v"] + dv) if b["t"] == t else b for b in w[sym][tf]]
    return w


def _lines_of(r2, idx, tf):
    blob = r2[idx["tfs"][tf]["key"]]
    return {x[0]: x for x in (json.loads(l) for l in gzip.decompress(blob).splitlines() if l.strip())}


def test_the_next_object_carries_an_older_bar_the_build_changed(sq, r2, tmp_path, monkeypatch):
    monkeypatch.setenv("ONE_WRITER_PUBLISH", "1")
    _load(sq, WORLD)
    _packs(r2, build="B1")
    assert _publish(sq, r2)["build"] == "B1"
    # the worker rewrote Monday's AAA 5m 10:30 after B1 (a re-read, a share); B2's packs hold it
    w2 = _bumped(WORLD, "AAA", "5", MON_T, 777)
    sq.put_bars("AAA", "5", [b for b in w2["AAA"]["5"] if b["t"] == MON_T])
    _packs(r2, build="B2", world=w2)
    idx = _publish(sq, r2)
    assert idx["build"] == "B2" and idx["version"] == 2
    lines = _lines_of(r2, idx, "5")
    mon = [_ts(MON, 9, 30), _ts(MON, 16, 0)]
    assert lines["AAA"][2] == [mon, idx["windows"][0]], "Monday's window beside the as-of session's"
    assert any(r[0] == MON_T and r[5] == w2["AAA"]["5"][[b["t"] for b in w2["AAA"]["5"]].index(MON_T)]["v"]
               for r in lines["AAA"][1])
    assert len(lines["BBB"]) == 2 and len(lines["EXT"]) == 2, "nothing changed for them: the index's windows"
    assert idx["tfs"]["5"]["carried"] == 1 and idx["tfs"]["15"]["carried"] == 0
    # bars-api (as before the rewrite) measures that Monday bar, and an install marks Monday for AAA 5m
    _use(sq, tmp_path / "bars-api.db")
    _load(sq, WORLD)
    got = _install(sq, r2, monkeypatch, expect="B2")["stats"]
    assert got["tfs"]["5"]["differs"] == 1 and got["after"]["differs"] == 0
    assert _row(sq, "AAA", "5", MON_T)[5] == WORLD["AAA"]["5"][[b["t"] for b in WORLD["AAA"]["5"]].index(MON_T)]["v"] + 777
    assert ("AAA", "5", 20261207, "B2") in _markers(sq) and ("BBB", "5", 20261207, "B2") not in _markers(sq)


def _proposals(r2, build, extra=(), yielded=()):
    r2[ow.INDEX_KEY] = json.dumps({"kind": ow.KIND, "version": 2, "build": build, "tfs": {}, "windows": []}).encode()
    r2[ow.PROPOSALS_KEY.format(build=build)] = gzip.compress(json.dumps(
        {"build": build, "at": 1.0, "extra": list(extra), "yielded": list(yielded)}).encode())


def _vendor(world, scale=None):
    """A vendor answering from `world`: (5m, NATIVE 15m) of the ET day; `scale` {sym: k}: on another basis."""
    calls = []

    def read(sym, ymd):
        calls.append((sym, ymd))
        lo, hi = _ts((ymd // 10000, ymd // 100 % 100, ymd % 100), 4, 0), _ts((ymd // 10000, ymd // 100 % 100, ymd % 100), 20, 0)
        k = (scale or {}).get(sym, 1.0)
        f = lambda rows: [dict(b, o=b["o"] * k, h=b["h"] * k, l=b["l"] * k, c=b["c"] * k)
                          for b in rows if lo <= b["t"] < hi]
        return f(world[sym]["5"]), f(world[sym]["15"]), 1_900_000_000.0
    read.calls = calls
    return read


SAT = datetime(2026, 12, 12, 22, 0, tzinfo=ET)


def _due(monkeypatch):
    from api.services import spike_share
    monkeypatch.setattr(spike_share, "due", lambda now=None: SAT.date())


def test_reread_is_off_by_default_and_reads_nothing(sq, r2, monkeypatch):
    _due(monkeypatch)
    _proposals(r2, "B1", yielded=[["AAA", "5", MON_T, [MON_T, 1, 1, 1, 1, 1], 1.0, "x"]])
    read = _vendor(WORLD)
    assert ow.reread_mode() == "0" and ow.reread_due(SAT, get=r2.get, read=read, sleep=lambda s: None) is None
    assert read.calls == []


def test_reread_writes_the_vendors_day_on_the_same_basis_and_carries_it(sq, r2, monkeypatch):
    _due(monkeypatch)
    monkeypatch.setenv("ONE_WRITER_REREAD", "1")
    _load(sq, WORLD)                                     # the worker's store
    vendor_world = _bumped(WORLD, "AAA", "5", MON_T, 500)
    vendor_world["AAA"] = _series(vendor_world["AAA"]["5"])              # its native 15m agrees with its 5m
    _proposals(r2, "B1", yielded=[["AAA", "5", MON_T, [MON_T, 1, 1, 1, 1, 1], 1.0, "settle"]],
               extra=[["BBB", "15", _ts(TUE, 12, 0), [0, 1, 1, 1, 1, 1]]])
    read = _vendor(vendor_world, scale={"BBB": 2.0})                     # BBB's answer: another basis
    naps = []
    st = ow.reread_due(SAT, get=r2.get, read=read, sleep=naps.append)
    assert sorted(read.calls) == [("AAA", 20261207), ("BBB", 20261208)] and st["calls"] == 4 and len(naps) == 2
    assert _row(sq, "AAA", "5", MON_T)[5] == _worker_row("AAA", "5", MON_T)[5] + 500, "the vendor's bar"
    q = next(b for b in vendor_world["AAA"]["15"] if b["t"] == MON_T)
    assert _row(sq, "AAA", "15", MON_T)[5] == q["v"]
    h = next(b for b in vendor_world["AAA"]["60"] if b["t"] == MON_T)
    assert _row(sq, "AAA", "60", MON_T)[5] == h["v"], "30m / 60m re-derived from the stored 15m"
    assert st["wrote_days"] == 1 and st["basis_days"] == 1
    assert _row(sq, "BBB", "5", ONE) == _worker_row("BBB", "5", ONE), "another basis: never written"
    carry = json.loads((Path(os.environ["DATA_DIR"]) / ow._CARRY_FILE).read_text())
    assert carry == {"AAA": {"15": [20261207], "30": [20261207], "5": [20261207], "60": [20261207]}}
    assert ow.reread_due(SAT, get=r2.get, read=read, sleep=naps.append) is None and len(read.calls) == 2, "once a build"
    # the next object carries Monday for AAA (5m), and the carry file is spent
    monkeypatch.setenv("ONE_WRITER_PUBLISH", "1")
    _packs(r2, build="B2")
    idx = _publish(sq, r2)
    assert _lines_of(r2, idx, "5")["AAA"][2][0] == [_ts(MON, 9, 30), _ts(MON, 16, 0)]
    assert json.loads((Path(os.environ["DATA_DIR"]) / ow._CARRY_FILE).read_text()) == {}


def test_reread_budget_trading_days_and_the_memorial_day_rule(sq, r2, monkeypatch):
    _due(monkeypatch)
    monkeypatch.setenv("ONE_WRITER_REREAD", "1")
    monkeypatch.setenv("ONE_WRITER_REREAD_DAYS", "1")
    _load(sq, WORLD)
    memorial = _ts((2026, 5, 25), 10, 0)                 # Memorial Day: no session, never read
    _proposals(r2, "B1", yielded=[["AAA", "5", MON_T, [0] * 6, 1.0, "s"], ["AAA", "5", MON_T + 300, [0] * 6, 1.0, "s"],
                                  ["BBB", "5", ONE, [0] * 6, 1.0, "s"], ["CCC", "5", memorial, [0] * 6, 1.0, "s"]])
    empty = lambda sym, ymd: ([], [], 1.0)
    calls = []
    st = ow.reread_due(SAT, get=r2.get, read=lambda s, y: calls.append((s, y)) or empty(s, y), sleep=lambda s: None)
    assert calls == [("AAA", 20261207)], "the largest group first, the budget of 1 day"
    assert st["over_budget"] == 1 and st["empty"] == 1 and st["days"] == 2
    _proposals(r2, "B2", yielded=[["AAA", "5", MON_T, [0] * 6, 1.0, "s"]])
    calls.clear()
    st = ow.reread_due(SAT, get=r2.get, read=lambda s, y: calls.append((s, y)) or empty(s, y), sleep=lambda s: None)
    assert calls == [] and st["cooldown"] == 1, "an empty answer is not asked again within the cooldown"


def test_reread_dry_lists_and_reads_nothing(sq, r2, monkeypatch):
    _due(monkeypatch)
    monkeypatch.setenv("ONE_WRITER_REREAD", "dry")
    _proposals(r2, "B1", yielded=[["AAA", "5", MON_T, [0] * 6, 1.0, "s"]])
    read = _vendor(WORLD)
    st = ow.reread_due(SAT, get=r2.get, read=read, sleep=lambda s: None)
    assert read.calls == [] and st["days"] == 1
    got = json.loads((Path(os.environ["DATA_DIR"]) / "one_writer_reread_dry.json").read_text())
    assert got["listed"] == [["AAA", 20261207, 1]]


# ── the extended-hours packs (2026-12-13) ──────────────────────────────────────────────────────────────────────────
#: the 12-13 sweep's ~21 staged extended switches: bars-api's pre- / post-market rows stayed its own, so a device painted
#: the e / y pack's bar and repainted the server's. AAA / BBB in the `e` packs, EXT in their EXT pack (the `y` slots).

PRE, POST = _ts(TUE, 8, 0), _ts(TUE, 17, 0)


def _eth_packs(r2, build="E1"):
    """The extended-hours packs devices hold (both sessions), and `ffseed/eth/latest.json` naming them."""
    m = {"kind": fmt.KIND, "session": "eth", "build": build, "asof": ASOF, "tfs": {}, "ext": {}}
    for tf in ("5", "15", "30", "60"):
        for where, syms in (("tfs", MAIN), ("ext", EXT)):
            pb = fmt.PackBuilder(tf, asof=ASOF, build=build, depth=10_000)
            for s in syms:
                pb.add_served(s, bars_fetch._session_resample_hourly([dict(b) for b in WORLD[s]["15"]], grid="eth")
                              if tf == "60" else [dict(b) for b in WORLD[s][tf]])
            data = pb.finish()
            key = f"ffseed/eth/{build}/{'ext/' if where == 'ext' else ''}{tf}.ffs"
            r2[key] = data
            m[where][tf] = {"key": key, "sha256": hashlib.sha256(data).hexdigest(),
                            **({"build": build} if where == "ext" else {})}
    r2[ow.ETH_MANIFEST] = json.dumps(m).encode()
    return m


def _eth_publish(r2, **kw):
    get, put = _io(r2, **kw)
    return ow.publish_eth_due(get=get, put=put, now=float(_ts((2026, 12, 8), 23, 0)))


def test_the_worker_publishes_the_extended_rows_of_the_e_and_y_packs_index_last(sq, r2, monkeypatch):
    monkeypatch.setenv("ONE_WRITER_PUBLISH", "1")
    _load(sq, WORLD)
    _packs(r2)
    _eth_packs(r2)
    order = []
    idx = _eth_publish(r2, order=order)
    assert idx and order[-1] == ow.ETH_INDEX_KEY and idx["session"] == "eth" and idx["build"] == "E1"
    assert sorted(idx["tfs"]) == ["15", "30", "5"], "the stored series the packs are read from (the 60m is the 15m's)"
    pre, post = [_ts(TUE, 4, 0), _ts(TUE, 9, 30)], [_ts(TUE, 16, 0), _ts(TUE, 20, 0)]
    assert idx["windows"] == [pre, post], "the EXTENDED part of the as-of session: the regular hours are the main objects'"
    for tf in ("5", "15", "30"):
        obj = _object(r2, idx, tf)
        assert set(obj) == set(MAIN) | set(EXT), f"tf {tf}: the e and the y packs' symbols (OUT is in neither)"
        for s, rows in obj.items():
            stored = [list(r) for w in (pre, post) for r in sq._conn().execute(
                "SELECT ts, o, h, l, c, v FROM ohlcv WHERE ticker=? AND tf=? AND ts>=? AND ts<? ORDER BY ts",
                (s, tf, *w)).fetchall()]
            assert rows == stored and any(r[0] == PRE for r in rows) and any(r[0] == POST for r in rows), (s, tf)
            assert not any(_ts(TUE, 9, 30) <= r[0] < _ts(TUE, 16, 0) for r in rows), "no regular-hours row"
    # once an extended build; the main publish is its own
    n = len(order)
    assert _eth_publish(r2, order=order) == {"published": True, "build": "E1"} and len(order) == n
    assert ow.INDEX_KEY not in r2


def test_the_extended_publish_is_off_with_its_flags(sq, r2, monkeypatch):
    _packs(r2)
    _eth_packs(r2)
    asked = []
    assert ow.publish_eth_due(get=lambda k: asked.append(k), put=lambda *a: asked.append(a)) is None and asked == []
    monkeypatch.setenv("ONE_WRITER_PUBLISH", "1")
    monkeypatch.setenv("ONE_WRITER_ETH", "0")
    assert ow.publish_eth_due(get=lambda k: asked.append(k), put=lambda *a: asked.append(a)) is None and asked == []


def _eth_setup(sq, r2, tmp_path, monkeypatch, tweak=None):
    """The worker's store, main and extended packs, both publishes, then bars-api's store (the active one on return):
    AAA's 5m 08:00 holds +450,000 at bars-api (a late block), EXT's 15m 17:00 is missing there."""
    monkeypatch.setenv("ONE_WRITER_PUBLISH", "1")
    _load(sq, WORLD)
    _packs(r2)
    _eth_packs(r2)
    assert _publish(sq, r2) and _eth_publish(r2)
    _use(sq, tmp_path / "bars-api.db")
    _load(sq, WORLD, skip={("EXT", "15", POST)})
    sq.put_bars("AAA", "5", [dict(b, v=b["v"] + 450_000) for b in WORLD["AAA"]["5"] if b["t"] == PRE])
    if tweak:
        tweak(sq)


def test_bars_api_installs_the_extended_rows_after_the_main_ones_and_marks_none(sq, r2, tmp_path, monkeypatch):
    _eth_setup(sq, r2, tmp_path, monkeypatch)
    assert _row(sq, "AAA", "5", PRE) != _worker_row("AAA", "5", PRE) and _row(sq, "EXT", "15", POST) is None
    monkeypatch.setenv("ONE_WRITER_INSTALL", "1")
    get, put = _io(r2)
    assert ow.install_step(SAT_NIGHT, get=get, put=put, background=False) == "B1", "the main index first"
    assert _row(sq, "AAA", "5", PRE) != _worker_row("AAA", "5", PRE), "the main objects hold regular hours only"
    markers = _markers(sq)
    assert ow.install_step(SAT_NIGHT, get=get, put=put, background=False) == "eth:E1"
    got = json.loads((Path(os.environ["DATA_DIR"]) / ow._ETH_INSTALL_FILE["1"]).read_text())["stats"]
    assert got["session"] == "eth" and got["refused"] == {} and got["stopped"] is None
    assert got["tfs"]["5"]["differs"] == 1 and got["tfs"]["15"]["missing"] == 1, "before"
    assert got["after"]["differs"] + got["after"]["missing"] == 0, "the proof"
    assert _row(sq, "AAA", "5", PRE) == _worker_row("AAA", "5", PRE), "the e pack's row"
    assert _row(sq, "EXT", "15", POST) == _worker_row("EXT", "15", POST), "the y pack's row"
    assert _markers(sq) == markers and set(got["marked"].values()) == {0}, "no yield-gate marker"
    assert got["proposals"] == 0 and got["yielded"] == 0
    assert ow.PROPOSALS_KEY.format(build="E1") not in r2
    installs = json.loads((Path(os.environ["DATA_DIR"]) / ow._INSTALLS_FILE).read_text())["installs"]
    assert installs[-1]["build"] == "E1" and installs[-1]["symbols"] == ["AAA", "EXT"]
    assert ow.install_step(SAT_NIGHT, get=get, put=put, background=False) is None, "once a build and mode"
    res = ow.undo("E1")
    assert sorted(res["restored"]) == ["AAA", "EXT"] and _row(sq, "EXT", "15", POST) is None, "undo puts it back"


def test_the_extended_install_waits_for_the_extended_build_devices_hold_and_has_its_breaker(sq, r2, tmp_path,
                                                                                           monkeypatch):
    _eth_setup(sq, r2, tmp_path, monkeypatch)
    monkeypatch.setenv("ONE_WRITER_INSTALL", "1")
    get, put = _io(r2)
    assert ow.install_step(SAT_NIGHT, get=get, put=put, background=False) == "B1"
    held = json.loads(r2[ow.ETH_MANIFEST])
    r2[ow.ETH_MANIFEST] = json.dumps(dict(held, build="E2")).encode()
    assert ow.install_step(SAT_NIGHT, get=get, put=put, background=False) is None, "not the extended build devices hold"
    r2[ow.ETH_MANIFEST] = json.dumps(held).encode()
    monkeypatch.setenv("ONE_WRITER_INSTALL_MAX_PCT", "0.5")       # 15m: 1 of 3 x 38 extended rows missing (0.88%)
    before = _row(sq, "AAA", "5", PRE)
    assert ow.install_step(SAT_NIGHT, get=get, put=put, background=False) == "eth:E1"
    got = json.loads((Path(os.environ["DATA_DIR"]) / ow._ETH_INSTALL_FILE["1"]).read_text())["stats"]
    assert "15" in got["refused"] and _row(sq, "EXT", "15", POST) is None, "refused whole"
    assert "5" not in got["refused"] and _row(sq, "AAA", "5", PRE) != before, "5m: 1 of 3 x 114 rows (0.29%)"


def test_eth_dry_installs_main_and_only_measures_the_extended_rows_then_1_installs_them(sq, r2, tmp_path, monkeypatch,
                                                                                      caplog):
    """ONE_WRITER_ETH=dry (dry first: an undo needs a shell on the pod). With ONE_WRITER_INSTALL=1 the main index is
    installed as ever; the extended one is MEASURED only, and its done mark never stops a later "1"."""
    import logging
    monkeypatch.setenv("ONE_WRITER_ETH", "dry")
    _eth_setup(sq, r2, tmp_path, monkeypatch)                     # the worker publishes on "dry" too
    assert json.loads(r2[ow.ETH_INDEX_KEY])["build"] == "E1"
    big_before = _row(sq, "AAA", "5", BIG)
    monkeypatch.setenv("ONE_WRITER_INSTALL", "1")
    get, put = _io(r2)
    assert ow.install_step(SAT_NIGHT, get=get, put=put, background=False) == "B1"
    assert (Path(os.environ["DATA_DIR"]) / ow._INSTALL_FILE["1"]).exists() and _row(sq, "AAA", "5", BIG) == big_before
    pre_before, before = _row(sq, "AAA", "5", PRE), _all_rows(sq)
    caplog.set_level(logging.WARNING, logger="api.services.one_writer")
    assert ow.install_step(SAT_NIGHT, get=get, put=put, background=False) == "eth:E1"
    assert _all_rows(sq) == before and _row(sq, "AAA", "5", PRE) == pre_before, "dry writes NOTHING"
    assert not (Path(os.environ["DATA_DIR"]) / ow._ETH_INSTALL_FILE["1"]).exists()
    got = json.loads((Path(os.environ["DATA_DIR"]) / "one_writer_install_eth_dry.json").read_text())
    st = got["stats"]
    assert st["mode"] == "dry" and st["session"] == "eth" and "installed" not in st and "refused" not in st
    assert st["tfs"]["5"]["differs"] == 1 and st["tfs"]["15"]["missing"] == 1 and st["total"]["rows"] > 0
    assert [(d["sym"], d["tf"], d["t"]) for d in got["diffs"]][:2] == [("AAA", "5", PRE), ("EXT", "15", POST)]
    assert any(r.getMessage().startswith("[one-writer] install dry eth {") for r in caplog.records)
    done = json.loads((Path(os.environ["DATA_DIR"]) / ow._INSTALL_DONE_FILE).read_text())
    assert done == {"1": "B1", "eth:dry": "E1"}, "no eth:1 mark"
    assert ow.install_step(SAT_NIGHT, get=get, put=put, background=False) is None, "measured once a build"
    monkeypatch.setenv("ONE_WRITER_ETH", "1")                     # the dry was read: on
    assert ow.install_step(SAT_NIGHT, get=get, put=put, background=False) == "eth:E1"
    assert _row(sq, "AAA", "5", PRE) == _worker_row("AAA", "5", PRE) and _row(sq, "EXT", "15", POST) is not None


def test_eth_mode_values():
    import os as _os
    for raw, want in (("0", "0"), ("dry", "dry"), (" DRY ", "dry"), ("1", "1"), ("", "1"), ("x", "1")):
        _os.environ["ONE_WRITER_ETH"] = raw
        try:
            assert ow.eth_mode() == want, raw
            assert ow.eth_enabled() is (want != "0")
            assert ow.eth_install_mode("1") == ("dry" if want == "dry" else "1")
        finally:
            _os.environ.pop("ONE_WRITER_ETH", None)


def test_the_builder_loop_publishes_the_extended_rows_before_the_share_steps(monkeypatch):
    from api.services import ffseed, ffseed_eth, ffseed_preopen
    order = []

    class Stop(Exception):
        pass

    def sleep(s):
        if order:
            raise Stop
    monkeypatch.setattr(ffseed.time, "sleep", sleep)
    monkeypatch.setattr(ffseed, "_loop_once", lambda: order.append("build"))
    monkeypatch.setattr(ffseed_eth, "run_due", lambda: order.append("eth"))
    monkeypatch.setattr(ffseed_preopen, "run_due", lambda: order.append("preopen"))
    monkeypatch.setattr(ow, "publish_eth_due", lambda: order.append("one-writer-eth"))
    monkeypatch.setattr(ffseed, "share_steps", lambda: order.append("share"))
    with pytest.raises(Stop):
        ffseed._loop()
    assert order == ["build", "eth", "preopen", "one-writer-eth", "share"]


# ---- (2026-12-18) the install's 5m never fire the derive hook ---------------------------------------------------------

def _derive_spy(monkeypatch):
    """BARS_DERIVE_FROM_BASE=1 with the hook inline; every call of the hook's two entries recorded (none runs)."""
    monkeypatch.setenv("BARS_DERIVE_FROM_BASE", "1")
    monkeypatch.setenv("BARS_DERIVE_HOOK_INLINE", "1")
    calls = []
    monkeypatch.setattr(bars_fetch, "_derive_enqueue", lambda by: calls.append(("enqueue", dict(by))) or 0)
    monkeypatch.setattr(bars_fetch, "_rederive", lambda sym, how, **kw: calls.append(("rederive", sym, how)) or None)
    return calls


def test_the_installs_5m_never_fire_the_derive_hook(sq, monkeypatch):
    _load(sq, {"AAA": WORLD["AAA"]})                       # the switch off: stored exactly as given
    t = _ts(TUE, 10, 30)
    q = bars_fetch._derived_bucket_start("15", t)
    mine, fifteen = _row(sq, "AAA", "5", t), _row(sq, "AAA", "15", q)
    calls = _derive_spy(monkeypatch)
    assert ow._write("AAA", "5", {t: mine}, [[t, mine[1], mine[2], mine[3], mine[4], mine[5] + 3]], time.time()) == 1
    assert _row(sq, "AAA", "5", t)[5] == mine[5] + 3, "the install's row is written"
    assert calls == [], "the authority's 5m never rebuild the buckets above them"
    assert _row(sq, "AAA", "15", q) == fifteen
    assert getattr(bars_fetch._derive_ctx, "busy", 0) == 0, "the deferral ends with the write"


def test_a_plain_5m_write_does_fire_the_derive_hook(sq, monkeypatch):
    """The control: the same spy sees an ordinary put_bars of the same row (the rail above can fail)."""
    _load(sq, {"AAA": WORLD["AAA"]})
    t = _ts(TUE, 10, 30)
    mine = _row(sq, "AAA", "5", t)
    calls = _derive_spy(monkeypatch)
    sq.put_bars("AAA", "5", [{"t": t, "o": mine[1], "h": mine[2], "l": mine[3], "c": mine[4], "v": mine[5] + 3}])
    assert calls == [("rederive", "AAA", "on")]


# ── ONE SOURCE (2026-12-28): a pack that carries bars-api's rows stands down ───────────────────────────────────────
# With FFSEED_SERVED=1 a main pack's records are the rows /api/bars serves and its manifest entry says so (`served`,
# ffseed.manifest_entry). The worker's rows are then not the rows that pack was built from: published, bars-api would
# install them over its own, for the as-of session and for every day the two packs differ on (review H1 of #6670).

def _serve(r2, m, *tfs, replaced=1):
    """Mark the main packs of `tfs` as `ffseed_served` does when it publishes one with `replaced` records replaced."""
    for tf in tfs:
        m["tfs"][tf]["served"] = {"records": 2, "replaced": replaced, "of": 2}
    r2[ow.MAIN_MANIFEST] = json.dumps(m).encode()
    return m


def test_a_pack_that_carries_bars_apis_rows_publishes_none_of_the_workers_rows(sq, r2, tmp_path, monkeypatch):
    monkeypatch.setenv("ONE_WRITER_PUBLISH", "1")
    _load(sq, WORLD)
    _serve(r2, _packs(r2), "5", "60")
    idx = _publish(sq, r2)
    assert set(_object(r2, idx, "5")) == {"EXT"}, "the main 5m pack stands down; the ext pack is the worker's still"
    assert _object(r2, idx, "60") == {}
    assert set(_object(r2, idx, "15")) == set(MAIN) and set(_object(r2, idx, "30")) == set(MAIN), "as before"
    assert idx["tfs"]["5"]["stood_down"] == 2 and idx["tfs"]["60"]["stood_down"] == 2
    assert "stood_down" not in idx["tfs"]["15"] and idx["tfs"]["5"]["packed"] == 1
    # bars-api differs from the worker on AAA's 5m (a stood-down pack) and on BBB's 15m: an install writes only the 15m
    _use(sq, tmp_path / "bars-api.db")
    _load(sq, WORLD)
    _differ(sq)
    sq.put_bars("BBB", "15", [dict(b, v=b["v"] + 9) for b in WORLD["BBB"]["15"] if b["t"] == GONE])
    mine = _row(sq, "AAA", "5", BIG)
    got = _install(sq, r2, monkeypatch)["stats"]
    assert _row(sq, "AAA", "5", BIG) == mine != _worker_row("AAA", "5", BIG), "bars-api's own row stands"
    assert _row(sq, "BBB", "15", GONE) == _worker_row("BBB", "15", GONE), "a pack of the worker's rows: installed"
    assert got["installed_total"]["written"] == 1 and got["refused"] == {}


def test_a_pack_with_no_replaced_record_does_not_stand_down(sq, r2, monkeypatch):
    """`replaced` 0: every record is still the worker's own bytes (the server's rows were equal): nothing stands down."""
    monkeypatch.setenv("ONE_WRITER_PUBLISH", "1")
    _load(sq, WORLD)
    _serve(r2, _packs(r2), "5", replaced=0)
    idx = _publish(sq, r2)
    assert set(_object(r2, idx, "5")) == set(MAIN) | set(EXT) and "stood_down" not in idx["tfs"]["5"]
    assert ow.stood_down({"served": {"replaced": 3}}) and ow.stood_down({"served": True})
    assert not ow.stood_down({}) and not ow.stood_down({"served": {"replaced": 0}}) and not ow.stood_down(None)


@pytest.mark.parametrize("served_build", ["B1", "B2"])
def test_no_day_is_carried_from_a_difference_with_a_pack_that_carries_bars_apis_rows(sq, r2, monkeypatch, served_build):
    """B1 -> B2 differ on Monday's AAA 5m 10:30. When either of the two 5m packs carries bars-api's rows (B2: the
    switch-on; B1: the build before the undo build B2) that difference is the two stores', and Monday is carried for
    no symbol; the same difference between two packs of the worker's rows is carried (the test above this section)."""
    monkeypatch.setenv("ONE_WRITER_PUBLISH", "1")
    _load(sq, WORLD)
    m1 = _packs(r2, build="B1")
    if served_build == "B1":
        _serve(r2, m1, "5")
    assert _publish(sq, r2)["build"] == "B1"
    rec = json.loads((Path(os.environ["DATA_DIR"]) / ow._PUBLISHED_FILE).read_text())
    assert rec["tfs"]["5"].get("served") is (True if served_build == "B1" else None), "the record remembers it"
    w2 = _bumped(WORLD, "AAA", "5", MON_T, 777)
    m2 = _packs(r2, build="B2", world=w2)
    if served_build == "B2":
        _serve(r2, m2, "5")
    idx = _publish(sq, r2)
    assert idx["build"] == "B2" and idx["tfs"]["5"]["carried"] == 0
    lines = _lines_of(r2, idx, "5")
    assert all(len(x) == 2 for x in lines.values()), "no line carries an older day"
    assert ("AAA" in lines) is (served_build == "B1"), "B2 served: AAA is in no line at all; B2 the worker's: its session"


@pytest.mark.parametrize("how, where, sym", [("the names of left_out", "tfs", "AAA"), ("the names of left_out", "ext", "EXT"),
                                             ("the list of ffseed_server_candles", "ext", "EXT")])
def test_no_day_is_carried_for_a_name_whose_record_in_the_build_before_was_bars_apis(sq, r2, tmp_path, monkeypatch, how, where, sym):
    """B1's record of one name held bars-api's rows (a left-out name, a short copy, a listed copy with the server's candles),
    B2's is the worker's own again: what differs on Monday is the two stores', and carried it would write this worker's
    older rows over bars-api's right ones. The other names' Monday is carried as ever."""
    from api.services import ffseed_server_candles as cd
    monkeypatch.setenv("ONE_WRITER_PUBLISH", "1")
    _load(sq, WORLD)
    box = {"taken": 1, "whole": 0, "lake": 0, "names": [sym]}
    if how.startswith("the list"):
        path = tmp_path / "list.json"
        path.write_text(json.dumps({"v": 1, "made": ASOF, "until": ASOF, "count": {"5": [1, 0]}, "tfs": {"5": {sym: ""}}}))
        monkeypatch.setattr(cd, "PATH", str(path))
        box.update(names=[], server_candles={"list": ASOF, "copies": 1, "candles": 1})
    m1 = _packs(r2, build="B1")
    m1[where]["5"]["left_out"] = box
    r2[ow.MAIN_MANIFEST] = json.dumps(m1).encode()
    idx = _publish(sq, r2)
    assert idx["build"] == "B1" and set(_object(r2, idx, "5")) == {"AAA", "BBB", "EXT"} - {sym}
    assert idx["tfs"]["5"]["stood_down"] == 1
    rec = json.loads((Path(os.environ["DATA_DIR"]) / ow._PUBLISHED_FILE).read_text())
    assert rec[where]["5"]["server"] == [sym] and "server" not in rec["tfs"]["15"], "the record remembers it"
    w2 = WORLD
    for s in ("AAA", "BBB", "EXT"):
        w2 = _bumped(w2, s, "5", MON_T, 777)
        sq.put_bars(s, "5", [b for b in w2[s]["5"] if b["t"] == MON_T])
    _packs(r2, build="B2", world=w2)
    idx = _publish(sq, r2)
    lines = _lines_of(r2, idx, "5")
    assert idx["build"] == "B2" and {s for s, x in lines.items() if len(x) == 3} == {"AAA", "BBB", "EXT"} - {sym}
    assert sym in lines, "its newest session is the worker's again, as before"
    # ...and the build after that compares two packs of the worker's rows
    w3 = _bumped(w2, sym, "5", MON_T, 1)
    sq.put_bars(sym, "5", [b for b in w3[sym]["5"] if b["t"] == MON_T])
    _packs(r2, build="B3", world=w3)
    assert {s for s, x in _lines_of(r2, _publish(sq, r2), "5").items() if len(x) == 3} == {sym}


def test_a_carried_day_owed_for_a_stood_down_symbol_stays_owed(sq, r2, monkeypatch):
    monkeypatch.setenv("ONE_WRITER_PUBLISH", "1")
    _load(sq, WORLD)
    carry = Path(os.environ["DATA_DIR"]) / ow._CARRY_FILE
    carry.write_text(json.dumps({"AAA": {"5": [20261207], "15": [20261207]}}))
    _serve(r2, _packs(r2), "5")
    idx = _publish(sq, r2)
    assert _lines_of(r2, idx, "15")["AAA"][2][0] == [_ts(MON, 9, 30), _ts(MON, 16, 0)], "the 15m pack is the worker's"
    assert json.loads(carry.read_text()) == {"AAA": {"5": [20261207]}}, "the 5m day was carried by no object"


# ── (2026-12-31) a listed copy holds bars-api's candles up to the list's last day, and this worker's rows after it ─────
# `ffseed_server_candles`: up to that day nothing of the ticker goes over; from then on it is like any other ticker.
SUNDAY, MONDAY = "2026-12-06", "2026-12-07"                      # (a list that ends before both sessions, or with the first)
MON_W, TUE_W = ([_ts(d, 9, 30), _ts(d, 16, 0)] for d in (MON, TUE))


def _listed(r2, tmp_path, monkeypatch, m, until, names=()):
    """The wider 5m pack of `m` as a build with a list makes it that names EXT and ends with the day `until` (None: a build
    without the step). `names`: what the steps before it took whole."""
    from api.services import ffseed_server_candles as cd
    if until:
        path = tmp_path / f"until-{until}.json"
        path.write_text(json.dumps({"v": 1, "made": ASOF, "until": until, "count": {"5": [1, 0]}, "tfs": {"5": {"EXT": ""}}}))
        monkeypatch.setattr(cd, "PATH", str(path))
        m["ext"]["5"]["left_out"] = {"taken": 0, "whole": 0, "lake": 0, "names": list(names),
                                     "server_candles": {"list": ASOF, "copies": 1, "candles": 1}}
    elif names:
        m["ext"]["5"]["left_out"] = {"taken": 1, "whole": 1, "lake": 0, "names": list(names)}
    r2[ow.MAIN_MANIFEST] = json.dumps(m).encode()


def _record():
    return Path(os.environ["DATA_DIR"]) / ow._PUBLISHED_FILE


@pytest.mark.parametrize("sessions, until, days, own", [
    ("1", SUNDAY, {8}, None), ("2", SUNDAY, {7, 8}, None), ("1", MONDAY, {8}, None), ("2", MONDAY, {8}, [TUE_W]),
    ("1", ASOF, None, None), ("2", ASOF, None, None)])
def test_a_listed_tickers_line_has_the_sessions_after_the_lists_last_day(sq, r2, tmp_path, monkeypatch, sessions, until,
                                                                         days, own):
    """...and no other: where the object's sessions reach back into the list's days, its line has windows of its own."""
    monkeypatch.setenv("ONE_WRITER_PUBLISH", "1")
    monkeypatch.setenv("ONE_WRITER_SESSIONS", sessions)
    _load(sq, WORLD)
    _listed(r2, tmp_path, monkeypatch, _packs(r2), until)
    idx = _publish(sq, r2)
    lines, e = _lines_of(r2, idx, "5"), idx["tfs"]["5"]
    assert set(lines) == {"AAA", "BBB"} | ({"EXT"} if days else set()) and all(len(lines[s]) == 2 for s in MAIN)
    assert (e["packed"], e.get("stood_down"), e.get("listed"), e["carried"]) == ((3, None, 1, 0) if days else (2, 1, None, 0))
    if days:
        assert {datetime.fromtimestamp(r[0], ET).day for r in lines["EXT"][1]} == days
        assert lines["EXT"][2:] == ([own] if own else [])
        assert [r for r in lines["EXT"][1] if r[0] == BIG] == [_worker_row("EXT", "5", BIG)]
    rec = json.loads(_record().read_text())["ext"]["5"]
    assert rec["server"] == ["EXT"] and rec["listed"]["whole"] == [] and "listed" not in idx["tfs"]["15"]


@pytest.mark.parametrize("why", ["a step before took it whole", "its e pack has bars-api's rows", "its pack stands down"])
def test_a_listed_ticker_that_stands_out_for_another_reason_has_no_line_at_all(sq, r2, tmp_path, monkeypatch, why):
    monkeypatch.setenv("ONE_WRITER_PUBLISH", "1")
    _load(sq, WORLD)
    carry = Path(os.environ["DATA_DIR"]) / ow._CARRY_FILE
    carry.write_text(json.dumps({"EXT": {"5": [20261207]}}))
    m = _packs(r2)
    if why.startswith("its pack"):
        m["ext"]["5"]["served"] = {"records": 1, "replaced": 1, "of": 1}
    _listed(r2, tmp_path, monkeypatch, m, SUNDAY, names=["EXT"] if why.startswith("a step") else ())
    if why.startswith("its e"):
        monkeypatch.setattr(ow, "eth_served_out", lambda asof, tf, m_: {"EXT"})
    idx = _publish(sq, r2)
    assert set(_lines_of(r2, idx, "5")) == {"AAA", "BBB"}
    assert idx["tfs"]["5"]["stood_down"] == 1 and "listed" not in idx["tfs"]["5"]
    assert json.loads(carry.read_text()) == {"EXT": {"5": [20261207]}}, "what is owed for it stays owed"


#: how the build before made EXT's record: (the day its list ends, what a step before took whole)
BEFORE = {"no list": (None, ()), "a list to Sunday": (SUNDAY, ()), "a list to Monday": (MONDAY, ()), "whole": (None, ["EXT"]),
          "whole and listed": (SUNDAY, ["EXT"]), "a record from before": (SUNDAY, ())}


@pytest.mark.parametrize("first", list(BEFORE))
@pytest.mark.parametrize("second", [None, SUNDAY, MONDAY])
def test_an_older_day_the_build_changed_goes_over_when_it_is_after_the_lists_last_day(sq, r2, tmp_path, monkeypatch, first,
                                                                                      second):
    """The worker mends a candle of Monday after the build B1; B2's pack has it. For a listed ticker it goes over as for any
    other, unless Monday is one of the list's days in B1 or in B2, or B1's record was bars-api's altogether: there the two
    stores differ, and carried the worker's candle would undo bars-api's."""
    monkeypatch.setenv("ONE_WRITER_PUBLISH", "1")
    _load(sq, WORLD)
    _listed(r2, tmp_path, monkeypatch, _packs(r2), *BEFORE[first])
    assert _publish(sq, r2)["build"] == "B1"
    if first == "a record from before":                              # (`server` without `listed`: every day of it stays back)
        rec = json.loads(_record().read_text())
        assert rec["ext"]["5"].pop("listed") == {"since": _ts(MON, 0, 0), "whole": []}
        _record().write_text(json.dumps(rec))
    w2 = WORLD
    for s in ("AAA", "EXT"):
        w2 = _bumped(w2, s, "5", MON_T, 777)
        sq.put_bars(s, "5", [b for b in w2[s]["5"] if b["t"] == MON_T])
    _listed(r2, tmp_path, monkeypatch, _packs(r2, build="B2", world=w2), second)
    lines = _lines_of(r2, _publish(sq, r2), "5")
    assert lines["AAA"][2] == [MON_W, TUE_W] and len(lines["BBB"]) == 2
    goes = first in ("no list", "a list to Sunday") and second in (None, SUNDAY)
    assert lines["EXT"][2:] == ([[MON_W, TUE_W]] if goes else [])
    assert [r[5] for r in lines["EXT"][1] if r[0] == MON_T] == ([_worker_row("EXT", "5", MON_T)[5] + 777] if goes else [])


@pytest.mark.parametrize("until, left", [(SUNDAY, [20261204]), (MONDAY, [20261204, 20261207])])
def test_of_the_days_owed_for_a_listed_ticker_the_lists_own_stay_owed(sq, r2, tmp_path, monkeypatch, until, left):
    monkeypatch.setenv("ONE_WRITER_PUBLISH", "1")
    _load(sq, WORLD)
    carry = Path(os.environ["DATA_DIR"]) / ow._CARRY_FILE
    carry.write_text(json.dumps({s: {"5": [20261204, 20261207]} for s in ("AAA", "EXT")}))
    _listed(r2, tmp_path, monkeypatch, _packs(r2), until)
    lines = _lines_of(r2, _publish(sq, r2), "5")
    friday = [_ts((2026, 12, 4), 9, 30), _ts((2026, 12, 4), 16, 0)]
    assert lines["AAA"][2] == [friday, MON_W, TUE_W]
    assert lines["EXT"][2:] == ([[MON_W, TUE_W]] if until == SUNDAY else [])
    assert json.loads(carry.read_text()) == {"EXT": {"5": left}}


def test_one_session_too_many_leaves_bars_apis_candles_in_the_lists_days_alone(sq, r2, tmp_path, monkeypatch):
    """bars-api differs from the worker on Monday (one of the list's days: bars-api is right) and on Tuesday, for the listed
    ticker and for another: of the listed one only Tuesday becomes the worker's, and only Tuesday is marked as its."""
    monkeypatch.setenv("ONE_WRITER_PUBLISH", "1")
    monkeypatch.setenv("ONE_WRITER_SESSIONS", "2")
    _load(sq, WORLD)
    _listed(r2, tmp_path, monkeypatch, _packs(r2), MONDAY)
    assert _publish(sq, r2)["windows"] == [MON_W, TUE_W]
    _use(sq, tmp_path / "bars-api.db")
    _load(sq, WORLD, skip={("EXT", "5", MON_T + 300)})
    for s in ("AAA", "EXT"):
        sq.put_bars(s, "5", [dict(b, v=b["v"] + 9) for b in WORLD[s]["5"] if b["t"] in (MON_T, BIG)])
    mine = _row(sq, "EXT", "5", MON_T)
    got = _install(sq, r2, monkeypatch)["stats"]
    assert _row(sq, "EXT", "5", MON_T) == mine != _worker_row("EXT", "5", MON_T) and _row(sq, "EXT", "5", MON_T + 300) is None
    assert all(_row(sq, s, "5", t) == _worker_row(s, "5", t) for s, t in (("EXT", BIG), ("AAA", BIG), ("AAA", MON_T)))
    assert got["installed_total"]["written"] == 3 and got["after"]["differs"] + got["after"]["missing"] == 0
    assert [(s, d) for s, tf, d, _b in _markers(sq) if tf == "5" and s != "BBB"] == [("AAA", 20261207), ("AAA", 20261208),
                                                                                   ("EXT", 20261208)]
