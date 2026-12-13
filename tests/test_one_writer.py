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
    for k in ("ONE_WRITER_PUBLISH", "ONE_WRITER_INSTALL", "ONE_WRITER_TFS", "ONE_WRITER_SESSIONS"):
        monkeypatch.delenv(k, raising=False)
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


def _packs(r2, build="B1"):
    """The packs devices hold (regular hours), and `ffseed/latest.json` naming them."""
    m = {"kind": fmt.KIND, "build": build, "asof": ASOF, "tfs": {}, "ext": {}}
    for tf in ("5", "15", "30", "60"):
        for where, syms in (("tfs", MAIN), ("ext", EXT)):
            if where == "ext" and tf != "5":
                continue
            pb = fmt.PackBuilder(tf, asof=ASOF, build=build, depth=10_000)
            for s in syms:
                pb.add_served(s, _rth(WORLD[s][tf]))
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

def _measured(sq, r2, tmp_path, monkeypatch, *, skip_worker=(), skip_bars_api=(), tweak=None, mode="dry"):
    monkeypatch.setenv("ONE_WRITER_PUBLISH", "1")
    _load(sq, WORLD, skip=skip_worker)
    _packs(r2)
    idx = _publish(sq, r2)
    assert idx
    _use(sq, tmp_path / "bars-api.db")
    _load(sq, WORLD, skip=skip_bars_api)
    if tweak:
        tweak(sq)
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


def test_install_1_is_only_a_measurement_in_this_slice(sq, r2, tmp_path, monkeypatch):
    monkeypatch.setenv("ONE_WRITER_INSTALL", "1")
    assert ow.install_mode() == "dry"
    big = _ts(TUE, 10, 30)
    got = _measured(sq, r2, tmp_path, monkeypatch, mode="1", tweak=lambda s: s.put_bars(
        "AAA", "5", [dict(b, v=b["v"] + 4500) for b in WORLD["AAA"]["5"] if b["t"] == big]))
    assert got["stats"]["mode"] == "dry" and got["stats"]["total"]["flagged"] == 1
