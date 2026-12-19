"""The published device packs meet bars-api's store (2026-12-11, api/services/pack_reconcile.py; PACK_RECONCILE 0 | dry | 1).

#4851's ABBA found closed bars days old whose volume the device pack holds short of /api/bars (DIA 60m 12-07 09:30 ET
+4,500, ORCL 60m 12-08 07:30 +450,000, ...). bars-api compares the packs devices hold with its own store; NEITHER store
is the authority (review HIGH of #4874, #4709's shape): the vendor arbitrates each flagged bar, and the worker writes a
row only when both read instants are known and the row's is the newer. A real bars.db for each side; the packs are
real packs (ffseed_format.PackBuilder); the vendor is a fake answering from a world of its own.
"""
from __future__ import annotations

import gzip
import hashlib
import json
import logging
import os
from collections import Counter
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest

from api.services import bars_fetch
from api.services import ffseed_format as fmt
from api.services import pack_reconcile as pr
from api.services import settle_share

ET = ZoneInfo("America/New_York")
FRI, MON, TUE = (2026, 12, 4), (2026, 12, 7), (2026, 12, 8)


def _ts(d, h, m) -> int:
    return int(datetime(*d, h, m, tzinfo=ET).timestamp())


def _fives(d, seed=0, base=1000):
    out, t, stop, i = [], _ts(d, 4, 0), _ts(d, 20, 0), 0
    while t < stop:
        p = 40.0 + ((i * 7 + seed) % 11) * 0.01
        out.append({"t": t, "o": p, "h": round(p + 0.05, 2), "l": round(p - 0.05, 2), "c": round(p + 0.01, 2),
                    "v": base + i + seed})
        t += 300
        i += 1
    return out


def _bump(fives, t, dv):
    return [dict(b, v=b["v"] + dv) if b["t"] == t else b for b in fives]


def _series(fives):
    """{tf: rows} as the stores hold a day: 5m, the 15m derived from it, 30m / 60m from the 15m."""
    fifteen = bars_fetch._resample_derived("15", fives)
    return {"5": fives, "15": fifteen, "30": bars_fetch._resample_derived("30", fifteen),
            "60": bars_fetch._resample_derived("60", fifteen)}


def _put(sq, sym, series):
    for tf, rows in series.items():
        sq.put_bars(sym, tf, rows)


def _rth(rows):
    return [b for b in rows if 9 * 60 + 30 <= datetime.fromtimestamp(b["t"], ET).hour * 60
            + datetime.fromtimestamp(b["t"], ET).minute < 16 * 60]


#: The worker's copy (the packs) and bars-api's: DIA lacks a 4,500 block at 12-07 09:30 and a 1,760,001 one at 12-04
#: 10:30; ORCL lacks 450,000 at 12-08 08:00 (pre-market); MID lacks 1,500 of ~100,000 at 12-07 13:00 (1.5%: under the
#: settle's 2%, past the floor); ONE differs by a single share (noise: never flagged); BAS is on another basis (+1%:
#: never flagged); EQ agrees.
DIA_T, DIA_T2, ORCL_T, MID_T, ONE_T = _ts(MON, 9, 30), _ts(FRI, 10, 30), _ts(TUE, 8, 0), _ts(MON, 13, 0), _ts(MON, 10, 0)
#: bars-api's publish: Saturday 10:00 ET; the vendor arbitration's read: 09:00; the worker's last read (its seal): Fri 20:05
PUBLISH = _ts((2026, 12, 12), 10, 0)
VENDOR_AT = float(_ts((2026, 12, 12), 9, 0))
WORKER_SEAL = float(_ts((2026, 12, 11), 20, 5))


def _worlds():
    old = {"DIA": {d: _fives(d) for d in (FRI, MON)}, "ORCL": {TUE: _fives(TUE, 3)}, "BAS": {MON: _fives(MON, 5)},
           "EQ": {MON: _fives(MON, 7)}, "ONE": {MON: _fives(MON, 9)}, "MID": {MON: _fives(MON, 2, base=100_000)}}
    new = {s: {d: list(r) for d, r in days.items()} for s, days in old.items()}
    new["DIA"][MON] = _bump(new["DIA"][MON], DIA_T, 4_500)
    new["DIA"][FRI] = _bump(new["DIA"][FRI], DIA_T2, 1_760_001)
    new["ORCL"][TUE] = _bump(new["ORCL"][TUE], ORCL_T, 450_000)
    new["MID"][MON] = _bump(new["MID"][MON], MID_T, 1_500)
    new["ONE"][MON] = _bump(new["ONE"][MON], ONE_T, 1)
    new["BAS"][MON] = [dict(b, o=round(b["o"] * 1.01, 4), h=round(b["h"] * 1.01, 4), l=round(b["l"] * 1.01, 4),
                            c=round(b["c"] * 1.01, 4), v=b["v"] + 9) for b in new["BAS"][MON]]
    return old, new


def _vendor(world, at=VENDOR_AT, native=None):
    """The vendor's answer for (sym, day): that world's 5m rows of the day and its native 15m (by default the 5m's sum;
    `native` {(sym, ymd): 15m rows} overrides), read at `at`."""
    def day(sym, ymd):
        d = (ymd // 10000, ymd // 100 % 100, ymd % 100)
        rows = (world.get(sym) or {}).get(d)
        if rows is None:
            raise RuntimeError("no such day")
        fifteen = (native or {}).get((sym, ymd)) or bars_fetch._resample_derived("15", [dict(b) for b in rows])
        return [dict(b) for b in rows], [dict(b) for b in fifteen], float(at)
    return day


@pytest.fixture
def sq(tmp_path, monkeypatch):
    from api.services import bars_sqlite as sq
    monkeypatch.setattr(sq, "_DB_PATH", str(tmp_path / "bars-api.db"))
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setenv("PACK_RECONCILE_PROBE", "")
    for k in ("PACK_RECONCILE_MAX_ROWS", "PACK_RECONCILE_COUNT_TFS", "PACK_RECONCILE_ARBITRATE_N",
              "PACK_RECONCILE_ARBITRATE_CALLS", "PACK_RECONCILE_ABSENT"):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setenv("PACK_RECONCILE_BREAKER_PCT", "50")   # the tiny world's 60m packs hold ~50 bars (its own tests)
    monkeypatch.setattr(pr, "_vendor_day", _vendor(_worlds()[1]))   # by default the vendor agrees with bars-api
    sq.bump_db_epoch()
    sq.init_db()
    return sq


def _worker_db(sq, tmp_path, monkeypatch):
    monkeypatch.setattr(sq, "_DB_PATH", str(tmp_path / "worker.db"))
    sq.bump_db_epoch()
    sq.init_db()


def _row(sq, sym, tf, t):
    return next((r for r in sq.get_bars_since(sym, tf, t - 1) if int(r[0]) == t), None)


def _load(sq, world):
    for sym, days in world.items():
        _put(sq, sym, _series([b for d in sorted(days) for b in days[d]]))


def _publish_packs(world, r2, build="B1", eth_build="E1", one_min=None, eth_ext=()):
    """The packs devices hold: built from the WORKER's copy. Main / ext: regular hours; eth 60: the 15m resampled.
    `eth_ext`: the symbols the extended-hours EXT pack holds instead (the y slots: ffseed_eth THE EXT PACKS)."""
    main = {"build": build, "asof": "2026-12-08", "tfs": {}, "ext": {}}
    eth = {"build": eth_build, "asof": "2026-12-08", "tfs": {}}
    series = {s: _series([b for d in sorted(days) for b in days[d]]) for s, days in world.items()}
    for tf in ("5", "15", "30", "60"):
        pb = fmt.PackBuilder(tf, asof="2026-12-08", build=build, depth=10_000)
        for s in sorted(series):
            pb.add_served(s, _rth(series[s][tf]))
        _blob(r2, main["tfs"], tf, f"ffseed/{build}/{tf}.ffs", pb.finish())
    for where, syms, key in (("tfs", sorted(set(series) - set(eth_ext)), f"ffseed/eth/{eth_build}/60.ffs"),
                             ("ext", sorted(eth_ext), f"ffseed/eth/{eth_build}/ext/60.ffs")):
        if not syms:
            continue
        pb = fmt.PackBuilder("60", asof="2026-12-08", build=eth_build, depth=10_000)
        for s in syms:
            pb.add_served(s, bars_fetch._session_resample_hourly([dict(b) for b in series[s]["15"]], grid="eth"))
        _blob(r2, eth.setdefault(where, {}), "60", key, pb.finish())
    if one_min:
        pb = fmt.PackBuilder("1", asof="2026-12-08", build=build, depth=10_000)
        for s, rows in sorted(one_min.items()):
            pb.add_served(s, rows)
        _blob(r2, main["tfs"], "1", f"ffseed/{build}/1.ffs", pb.finish())
    r2[pr.MAIN_MANIFEST] = json.dumps(main).encode()
    r2[pr.ETH_MANIFEST] = json.dumps(eth).encode()


def _blob(r2, entries, tf, key, data):
    r2[key] = data
    entries[tf] = {"key": key, "sha256": hashlib.sha256(data).hexdigest()}


@pytest.fixture
def r2():
    return {}


def _io(r2):
    return r2.get, (lambda k, b, ct: r2.__setitem__(k, b) or True)


def _published(sq, r2, monkeypatch, mode="dry", tweak=None, before=None, vendor=None, **kw):
    """bars-api's store (the `new` world), the worker's packs (`old`), the vendor (`new` unless `vendor` names "old"
    or a world), and one run: (stats, the object, old, new)."""
    monkeypatch.setenv("PACK_RECONCILE", mode)
    old, new = _worlds()
    if tweak:
        tweak(old, new)
    world = old if vendor == "old" else new if vendor is None else vendor
    monkeypatch.setattr(pr, "_vendor_day", _vendor(world))
    _load(sq, new)                                       # bars-api's store
    if before:
        before(sq)
    _publish_packs(old, r2, **kw)                        # the worker's packs
    get, put = _io(r2)
    st = pr.run(get=get, put=put, now=float(PUBLISH))
    idx = json.loads(r2[pr.INDEX_KEY])
    return st, json.loads(gzip.decompress(r2[idx["key"]])), old, new


def _file():
    return json.loads((Path(os.environ["DATA_DIR"]) / pr._PUBLISH_FILE).read_text())


def _record(at, *keys):
    """bars-api's settle record (settle_share): it read these (ticker, 5m key) from the vendor at `at`."""
    def before(sq):
        c = sq._conn()
        c.execute(settle_share._DDL)
        c.executemany("INSERT INTO settle_replaced (ymd, ticker, tf, ts, at) VALUES (?, ?, '5', ?, ?)",
                      [(settle_share._et_ymd(t), s, t, at) for s, t in keys])
        c.commit()
    return before


def _key(tf, t):
    return bars_fetch._derived_bucket_start(tf, t) if tf != "5" else t


# ── bars-api: the comparison ──────────────────────────────────────────────────────────────────────────────────────────

def test_off_by_default_nothing_is_read_or_published(sq, r2, monkeypatch):
    monkeypatch.delenv("PACK_RECONCILE", raising=False)
    asked = []
    assert pr.mode() == "0"
    assert pr.run(get=lambda k: asked.append(k), put=lambda *a: asked.append(a)) is None and asked == []


def test_a_difference_past_the_floor_is_flagged_noise_and_another_basis_never(sq, r2, monkeypatch):
    """MID's +1,500 is 1.5% of its bar (DIA's real +4,500 was 1.97%): under the settle's 2%, past the floor
    (max(100 shares, 0.1%)). ONE's single share is noise; BAS is another basis."""
    st, obj, _old, _new = _published(sq, r2, monkeypatch)
    flags = _file()["flags"]
    got = {(f["sym"], f["pack"], f["tf"], f["t"], f["dv"]) for f in flags}
    want = set()
    for sym, t, dv in (("DIA", DIA_T, 4_500), ("DIA", DIA_T2, 1_760_001), ("MID", MID_T, 1_500)):
        want |= {(sym, "main", tf, _key(tf, t), dv) for tf in ("5", "15", "30", "60")}
        want.add((sym, "eth", "60", bars_fetch.bucket_60_et_unix_seconds(t, grid="eth"), dv))
    want.add(("ORCL", "eth", "60", bars_fetch.bucket_60_et_unix_seconds(ORCL_T, grid="eth"), 450_000))
    assert got == want
    assert set(obj["tickers"]) == {"DIA", "ORCL", "MID"}, "ONE (noise), BAS (another basis), EQ (equal): nowhere"
    assert all(p["basis"] > 0 for p in st["packs"] if p["pack"] == "main")
    assert st["dv_hist"]["main:5"]["le1"] >= 1, "ONE's share, in the histogram only"
    assert st["flagged"] == len(flags) == 16 and st["flagged_up"] == 16
    assert st["uploaded"] and st["bytes_gz"] < st["bytes_raw"] and st["capped"] == 0


def test_the_extended_hours_ext_packs_are_compared_as_the_extended_hours_packs_are(sq, r2, monkeypatch):
    """⭐ (2026-12-13) The y slots (the extended-hours manifest's `ext`: every ticker of the ext universe) were never
    compared: ORCL's 450,000 pre-market block, held in such a pack, never reached the worker, and the chart repainted."""
    st, obj, _old, _new = _published(sq, r2, monkeypatch, eth_ext=("ORCL",))
    hour = bars_fetch.bucket_60_et_unix_seconds(ORCL_T, grid="eth")
    got = {(f["sym"], f["pack"], f["tf"], f["t"], f["dv"]) for f in _file()["flags"] if f["sym"] == "ORCL"}
    assert got == {("ORCL", pr.ETH_EXT, "60", hour, 450_000)}, "flagged once, in the pack that holds it"
    assert any(p["pack"] == pr.ETH_EXT and p["tf"] == "60" and p["symbols"] == 1 for p in st["packs"])
    orcl = obj["tickers"]["ORCL"]["rows"]
    assert [r[0] for r in orcl["15"]] == list(range(hour, hour + 3600, 900)), "the extended hour's own 15m, as for eth"


def test_the_object_carries_the_vendor_s_rows_of_the_span_and_the_buckets_holding_them(sq, r2, monkeypatch):
    _st, obj, _old, new = _published(sq, r2, monkeypatch)
    orcl = obj["tickers"]["ORCL"]["rows"]
    hour = bars_fetch.bucket_60_et_unix_seconds(ORCL_T, grid="eth")
    assert [r[0] for r in orcl["5"]] == list(range(hour, hour + 3600, 300)), "every 5m of the extended hour"
    assert [r[0] for r in orcl["15"]] == list(range(hour, hour + 3600, 900))
    assert [r[0] for r in orcl["30"]] == [hour, hour + 1800]
    assert [r[0] for r in orcl["60"]] == sorted({bars_fetch._derived_bucket_start("60", t)
                                                 for t in range(hour, hour + 3600, 900)})
    assert next(r[5] for r in orcl["5"] if r[0] == ORCL_T) == next(b["v"] for b in new["ORCL"][TUE] if b["t"] == ORCL_T)
    assert all(next(r[5] for r in orcl[tf] if r[0] == _key(tf, ORCL_T)) >= 450_000 for tf in ("15", "30"))
    assert obj["write_at"] == PUBLISH and obj["mode"] == "dry"
    assert all(len(r) == 7 and r[6] == VENDOR_AT for rs in orcl.values() for r in rs), "the vendor read's instant"


def test_the_cap_keeps_the_largest_changes_first(sq, r2, monkeypatch):
    """DIA 12-04 10:30 (+1,760,001: its extended hour and its 10:30-11:30 bar) takes 29 keys; ORCL's hour (19), DIA
    12-07 09:30 and MID (4 at least) no longer fit under 30."""
    monkeypatch.setenv("PACK_RECONCILE_MAX_ROWS", "30")
    st, obj, _old, _new = _published(sq, r2, monkeypatch)
    assert st["keys"] == 29 and st["capped"] == 11
    dia = obj["tickers"]["DIA"]["rows"]["5"]
    assert any(r[0] == DIA_T2 for r in dia), "1,760,001 is in"
    assert not any(r[0] == DIA_T for r in dia) and set(obj["tickers"]) == {"DIA"}, "the smaller changes left out"
    assert pr.MAX_ROWS_DEFAULT == 250_000


def test_the_one_minute_pack_is_counted_never_published(sq, r2, monkeypatch):
    monkeypatch.setenv("PACK_RECONCILE", "dry")
    old, new = _worlds()
    _load(sq, new)
    ones = [{"t": DIA_T + 60 * i, "o": 40, "h": 40.1, "l": 39.9, "c": 40, "v": 800} for i in range(4)]
    sq.put_bars("DIA", "1", [dict(ones[0], v=1_900)] + ones[1:])          # one of four differs: under the breaker
    _publish_packs(old, r2, one_min={"DIA": ones})
    get, put = _io(r2)
    st = pr.run(get=get, put=put)
    obj = json.loads(gzip.decompress(r2[json.loads(r2[pr.INDEX_KEY])["key"]]))
    assert st["counted"] == {"main:1": 1} and "1" not in obj["tickers"]["DIA"]["rows"]
    assert st["flagged"] == 16, "the 1m flag is counted, never one of the published flags"


def test_every_probe_is_logged_flagged_equal_or_in_no_pack(sq, r2, monkeypatch, caplog):
    monkeypatch.setenv("PACK_RECONCILE_PROBE", "DIA@60@2026-12-07T09:30,EQ@30@2026-12-07T10:00,"
                                               "ORCL@60@2026-12-08T07:30,NOPE@60@2026-12-07T09:30,BAD")
    with caplog.at_level(logging.WARNING, logger="api.services.pack_reconcile"):
        _st, obj, _old, _new = _published(sq, r2, monkeypatch)
    facts = _file()["probes"]
    dia = [p for p in facts if p["sym"] == "DIA"]
    assert {(p["pack"], p["verdict"]) for p in dia} == {("main", "flag")}, "09:30 is no extended (clock) hour"
    assert all(p["stored"][4] - p["packed"][4] == 4_500 for p in dia)
    assert [p["verdict"] for p in facts if p["sym"] == "EQ"] == ["equal"]
    msgs = [r.getMessage() for r in caplog.records]
    assert any("probe DIA 60m 12-07 09:30 (main pack)" in m and "flag (volume +4500)" in m for m in msgs)
    assert any("probe EQ 30m 12-07 10:00 (main pack)" in m and "-> equal" in m for m in msgs)
    assert any("probe NOPE 60m 12-07 09:30: in no pack" in m for m in msgs)
    assert ["DIA", "60", DIA_T] in obj["watch"] and ["NOPE", "60", DIA_T] in obj["watch"]


def test_the_default_probes_are_the_coordinators_bars():
    got = {(s, tf, datetime.fromtimestamp(t, ET).strftime("%m-%d %H:%M")) for s, tf, t in pr.probes(pr.DEFAULT_PROBES)}
    assert got == {("DIA", "60", "12-07 09:30"), ("UNH", "60", "12-04 10:30"), ("AMD", "60", "12-04 06:30"),
                   ("AAPL", "60", "12-02 10:30"), ("ORCL", "60", "12-08 07:30"), ("ORCL", "30", "12-08 08:00"),
                   ("ORCL", "15", "12-08 09:45"), ("KO", "60", "12-01 13:30"), ("SPY", "60", "12-04 13:30")}
    # (the ABBA's UTC stamps: C:/uct-runs/settle-share-check-bars.txt)
    assert {t for s, _tf, t in pr.probes(pr.DEFAULT_PROBES) if s != "KO" and s != "SPY"} == {
        1796653800, 1796398200, 1796383800, 1796225400, 1796733000, 1796734800, 1796741100}


def test_the_manifest_keys_are_the_builders(sq):
    from api.services import ffseed, ffseed_eth
    assert pr.MAIN_MANIFEST == f"{ffseed.PREFIX}/latest.json" and pr.ETH_MANIFEST == ffseed_eth.MANIFEST_KEY


def test_a_pack_whose_bytes_are_not_the_manifests_is_not_compared(sq, r2, monkeypatch):
    monkeypatch.setenv("PACK_RECONCILE", "dry")
    old, new = _worlds()
    _load(sq, new)
    _publish_packs(old, r2)
    r2["ffseed/B1/60.ffs"] = r2["ffseed/B1/60.ffs"][:-1] + b"\0"
    get, put = _io(r2)
    st = pr.run(get=get, put=put)
    assert {"pack": "main", "tf": "60", "error": "unreadable"} in st["packs"]


def test_step_runs_once_per_pair_of_builds_and_mode_in_quiet_hours_on_the_leader(sq, r2, monkeypatch):
    from api.services import bars_api_roles
    old, new = _worlds()
    _load(sq, new)
    _publish_packs(old, r2)
    get, put = _io(r2)
    sat, fri_noon, fri_late = (datetime(2026, 12, 12, 10, 0, tzinfo=ET), datetime(2026, 12, 11, 12, 0, tzinfo=ET),
                               datetime(2026, 12, 11, 21, 45, tzinfo=ET))
    go = dict(get=get, put=put, background=False, clock=lambda: sat)
    monkeypatch.setattr(bars_api_roles, "is_follower", lambda: False)
    monkeypatch.delenv("PACK_RECONCILE", raising=False)
    assert pr.step(sat, **go) is None, "off"
    monkeypatch.setenv("PACK_RECONCILE", "dry")
    assert pr.step(fri_noon, **go) is None, "a trading day's session: never"
    monkeypatch.setattr(bars_api_roles, "is_follower", lambda: True)
    assert pr.step(sat, **go) is None, "the leader only"
    monkeypatch.setattr(bars_api_roles, "is_follower", lambda: False)
    assert pr.step(sat, **go) == "dry|B1|E1"
    assert pr.INDEX_KEY in r2
    assert pr.step(sat, **go) is None, "the same builds: once"
    monkeypatch.setenv("PACK_RECONCILE", "1")
    assert pr.step(fri_late, **go) == "1|B1|E1", "a new mode: again (after 21:30)"
    _publish_packs(old, r2, build="B2")
    assert pr.step(sat, **go) == "1|B2|E1", "a new build: again"


# ── the vendor decides (review HIGH of #4874) ─────────────────────────────────────────────────────────────────────────

INF_T = _ts(MON, 14, 0)


def _inflated(old, new):
    """#4709's shape: bars-api's stream-built INF 12-07 14:00 holds a print of 1,000 shares the vendor later withdrew
    (2% of the 5m bar: under the settle's tolerance, nothing recorded it); the worker's night pass read the vendor's
    final bar. bars-api holds MORE volume, and is the wrong one."""
    old["INF"] = {MON: _fives(MON, 13, base=50_000)}
    new["INF"] = {MON: _bump(_fives(MON, 13, base=50_000), INF_T, 1_000)}


def test_4709_the_vendor_agrees_with_the_worker_nothing_goes_and_bars_api_is_corrected(sq, r2, monkeypatch, tmp_path):
    vendor = dict(_worlds()[1])                                      # the late blocks: bars-api is right there
    vendor["INF"] = {MON: _fives(MON, 13, base=50_000)}             # INF: the vendor's final is the worker's
    st, obj, old, new = _published(sq, r2, monkeypatch, tweak=_inflated, vendor=vendor)
    a = st["arbitration"]
    assert "INF" not in obj["tickers"], "the inflated bar is NOT sent: the vendor agrees with the worker"
    assert a["vendor_worker"] == 5 and a["bars_api_wrong"] == 5 and a["bars_api_corrected"] == 0, "dry: counted"
    assert _row(sq, "INF", "5", INF_T)[5] == next(b["v"] for b in new["INF"][MON] if b["t"] == INF_T), "dry: untouched"
    # on `1`, bars-api's own store becomes the vendor's (so /api/bars stops serving the withdrawn print)
    monkeypatch.setenv("PACK_RECONCILE", "1")
    get, put = _io(r2)
    st = pr.run(get=get, put=put, now=float(PUBLISH))
    assert st["arbitration"]["bars_api_corrected"] >= 4
    for tf in ("5", "15", "30", "60"):
        want = next(b["v"] for b in _series(old["INF"][MON])[tf] if b["t"] == _key(tf, INF_T))
        assert _row(sq, "INF", tf, _key(tf, INF_T))[5] == want, tf
    # and the worker, whatever arrives without an instant, keeps its own row (its seal is its read)
    _worker_db(sq, tmp_path, monkeypatch)
    _load(sq, old)
    for tf in ("5", "15", "30", "60"):
        _seal(sq, "INF", tf, WORKER_SEAL)
    r = next(b for b in new["INF"][MON] if b["t"] == INF_T)
    stale = {"v": 1, "kind": pr.KIND, "mode": "1", "write_at": float(PUBLISH), "tickers": {"INF": {"rows": {
        "5": [[INF_T, r["o"], r["h"], r["l"], r["c"], r["v"], None]]}}}}
    held = _row(sq, "INF", "5", INF_T)
    got = settle_share.apply_day(stale, write=True)
    assert got["newer_read"] == 1 and got["changes"] == [] and _row(sq, "INF", "5", INF_T) == held


def test_the_vendor_agrees_with_bars_api_its_rows_go_with_the_vendor_s_instant(sq, r2, monkeypatch, tmp_path):
    st, obj, old, new = _published(sq, r2, monkeypatch)
    a = st["arbitration"]
    assert a["vendor_published"] == 16 and a["vendor_bars_api"] == 16 and a["vendor_worker"] == 0
    assert a["bars_api_wrong"] == 0 and a["calls"] == 4, "one vendor read a (symbol, session)"
    dia5 = {r[0]: r for r in obj["tickers"]["DIA"]["rows"]["5"]}
    assert dia5[DIA_T][5] == next(b["v"] for b in new["DIA"][MON] if b["t"] == DIA_T) and dia5[DIA_T][6] == VENDOR_AT
    _worker_db(sq, tmp_path, monkeypatch)
    _load(sq, old)
    for tf in ("5", "15", "30", "60"):
        _seal(sq, "DIA", tf, WORKER_SEAL)
    got = settle_share.apply_day(obj, write=True)
    assert _row(sq, "DIA", "5", DIA_T)[5] == dia5[DIA_T][5] and got["sealed"] == 0
    ch = next(c for c in got["changes"] if c["sym"] == "DIA" and c["tf"] == "5" and c["t"] == DIA_T)
    assert ch["row_at"] == VENDOR_AT and ch["ours"] == WORKER_SEAL


def test_both_instants_known_and_bars_api_s_newer_its_recorded_row_is_written(sq, r2, monkeypatch, tmp_path):
    """No arbitration (N = 0): a row goes only with bars-api's RECORDED read (its settle's record), and the worker
    writes it only when that read is newer than its own (its seal); newer on the worker's side: kept."""
    monkeypatch.setenv("PACK_RECONCILE_ARBITRATE_N", "0")
    read_at = WORKER_SEAL + 3600
    st, obj, old, new = _published(sq, r2, monkeypatch, before=_record(read_at, ("DIA", DIA_T)))
    assert st["arbitration"]["calls"] == 0 and st["unarbitrated"] == 16 and st["unrecorded"] > 0
    dia = obj["tickers"]["DIA"]["rows"]
    assert {tf: [r[0] for r in rs] for tf, rs in dia.items()} == {tf: [_key(tf, DIA_T)] for tf in ("5", "15", "30", "60")}
    assert all(r[6] == read_at for rs in dia.values() for r in rs) and set(obj["tickers"]) == {"DIA"}
    _worker_db(sq, tmp_path, monkeypatch)
    _load(sq, old)
    for tf in ("5", "15", "30", "60"):
        _seal(sq, "DIA", tf, WORKER_SEAL)
    got = settle_share.apply_day(obj, write=False)
    assert {(c["tf"], c["t"]) for c in got["changes"]} == {(tf, _key(tf, DIA_T)) for tf in ("5", "15", "30", "60")}
    for tf in ("5", "15", "30", "60"):
        _seal(sq, "DIA", tf, read_at + 60)                # the worker read the series again, after bars-api did
    got = settle_share.apply_day(obj, write=True)
    assert got["changes"] == [] and got["newer_read"] == 4 and _row(sq, "DIA", "5", DIA_T)[5] < 4_500


def test_noise_under_the_floor_never_trips_the_breaker(sq, r2, monkeypatch):
    def noise(old, new):
        old["NOISE"] = {MON: _fives(MON, 17)}
        new["NOISE"] = {MON: [dict(b, v=b["v"] + 1) for b in _fives(MON, 17)]}
    monkeypatch.setenv("PACK_RECONCILE_BREAKER_PCT", "7")
    st, _obj, _old, _new = _published(sq, r2, monkeypatch, tweak=noise)
    hist = st["dv_hist"]
    assert st["breakers"] == [] and hist["main:60"]["le100"] >= 7 and hist["main:5"]["le1"] >= 78, "noise, not a change"


def test_the_breaker_is_an_alarm_its_flags_still_go(sq, r2, monkeypatch, caplog):
    monkeypatch.setenv("PACK_RECONCILE_BREAKER_PCT", "5")
    with caplog.at_level(logging.WARNING, logger="api.services.pack_reconcile"):
        st, obj, _old, _new = _published(sq, r2, monkeypatch)
    assert st["breakers"] == ["main:60"], "3 of 49 bars (6%); every other pack under 5%"
    assert any(f["pack"] == "main" and f["tf"] == "60" for f in _file()["flags"]), "its flags still go"
    assert DIA_T in [r[0] for r in obj["tickers"]["DIA"]["rows"]["60"]]
    assert any(r.levelno == logging.ERROR and "BREAKER main 60m" in r.getMessage() for r in caplog.records)
    assert pr.BREAKER_PCT_DEFAULT == 5.0


def test_the_vendor_budget_cuts_arbitration_and_an_unrecorded_bar_never_goes(sq, r2, monkeypatch):
    monkeypatch.setenv("PACK_RECONCILE_ARBITRATE_CALLS", "1")
    st, obj, _old, _new = _published(sq, r2, monkeypatch)
    a = st["arbitration"]
    assert a["calls"] == 1 and a["cut"] == "calls" and st["unarbitrated"] == 11
    assert set(obj["tickers"]) == {"DIA"} and [r[0] for r in obj["tickers"]["DIA"]["rows"]["5"]] != [], \
        "DIA 12-04 (the largest) arbitrated; the rest, unrecorded, not sent"
    assert DIA_T not in [r[0] for r in obj["tickers"]["DIA"]["rows"]["5"]]


# ── the worker ────────────────────────────────────────────────────────────────────────────────────────────────────────

def _worker(sq, r2, monkeypatch, tmp_path, mode="dry"):
    """bars-api's object, then the worker's own store: the old copy (the packs were built from it), every series sealed
    by its last read (Friday night)."""
    st, obj, old, new = _published(sq, r2, monkeypatch, mode=mode)
    _worker_db(sq, tmp_path, monkeypatch)
    _load(sq, old)
    for sym in old:
        for tf in ("5", "15", "30", "60"):
            _seal(sq, sym, tf, WORKER_SEAL)
    return obj, old, new


def _seal(sq, sym, tf, checked_at):
    """A provider read of the worker's after both sessions: sealed through 12-08's end, at `checked_at`."""
    sq.record_sealed(sym, tf, float(_ts(TUE, 20, 0)), float(_ts(FRI, 4, 0) - 1), float(checked_at))
    sq.flush_meta()
    assert sq.series_meta(sym, tf)["sealed_checked_at"] == float(checked_at), "the seal is in place (not vacuous)"


def test_the_worker_takes_the_vendor_s_rows_read_after_its_own_seal(sq, r2, monkeypatch, tmp_path):
    obj, _old, new = _worker(sq, r2, monkeypatch, tmp_path)
    st = settle_share.apply_day(obj, write=True)
    assert st["sealed"] == 0 and st["rows"] > 0 and st["unproven"] == 0
    for t in (DIA_T, DIA_T2):
        want = next(b["v"] for d in (FRI, MON) for b in new["DIA"][d] if b["t"] == t)
        assert _row(sq, "DIA", "5", t)[5] == want
        for tf in ("15", "30", "60"):
            got = _row(sq, "DIA", tf, _key(tf, t))[5]
            assert got == next(r[5] for r in obj["tickers"]["DIA"]["rows"][tf] if r[0] == _key(tf, t)), (tf, t)


def test_a_seal_newer_than_the_vendor_read_keeps_the_worker_s_rows(sq, r2, monkeypatch, tmp_path):
    """The worker read the series again AFTER the vendor arbitration's read: its seal is its read, and the newer."""
    obj, old, _new = _worker(sq, r2, monkeypatch, tmp_path)
    for tf in ("5", "15", "30", "60"):
        _seal(sq, "DIA", tf, VENDOR_AT + 3600)
    dry = settle_share.apply_day(obj, write=False)
    assert [c for c in dry["changes"] if c["sym"] == "DIA"] == [] and dry["newer_read"] == 8
    before = _row(sq, "DIA", "5", DIA_T)
    wet = settle_share.apply_day(obj, write=True)
    assert wet["newer_read"] == 8 and _row(sq, "DIA", "5", DIA_T) == before
    # put_bars' own rule beside it: a write checked before the seal is dropped (`sealed_drops` names it)
    assert sq.put_bars("DIA", "5", [dict(b, v=b["v"] + 1) for b in old["DIA"][MON] if b["t"] == DIA_T],
                       checked_at=VENDOR_AT) == 0
    assert sq.sealed_drops("DIA", "5", [DIA_T], VENDOR_AT) == [DIA_T]
    assert sq.sealed_drops("DIA", "5", [DIA_T], VENDOR_AT + 7200) == []


def test_a_worker_series_with_no_known_read_is_unproven(sq, r2, monkeypatch, tmp_path):
    _st, obj, old, _new = _published(sq, r2, monkeypatch)
    _worker_db(sq, tmp_path, monkeypatch)
    _load(sq, old)                                       # never sealed, no ledger: nothing says when it was read
    got = settle_share.apply_day(obj, write=True)
    assert got["changes"] == [] and got["unproven"] == 16 and _row(sq, "DIA", "5", DIA_T)[5] < 4_500


def test_each_series_moves_once_however_many_sessions_changed(sq, r2, monkeypatch, tmp_path):
    obj, _old, _new = _worker(sq, r2, monkeypatch, tmp_path)
    hist = {tf: sq.series_meta("DIA", tf)["history_rev"] for tf in ("5", "15", "30", "60")}
    writes, real = [], sq.put_bars
    monkeypatch.setattr(sq, "put_bars", lambda sym, tf, bars, **kw: writes.append(
        (sym, tf, sorted({settle_share._et_ymd(b["t"]) for b in bars}))) or real(sym, tf, bars, **kw))
    settle_share.apply_day(obj, write=True)
    dia = [w for w in writes if w[0] == "DIA"]
    assert sorted(w[1] for w in dia) == ["15", "30", "5", "60"], "one write (one history bump) a series"
    assert all(w[2] == [20261204, 20261207] for w in dia), "12-04 and 12-07 in that ONE write"
    assert all(sq.series_meta("DIA", tf)["history_rev"] > hist[tf] for tf in hist), "held copies re-read"


def test_the_extended_hour_lands_in_the_worker_s_15m_30m_and_60m(sq, r2, monkeypatch, tmp_path):
    obj, _old, _new = _worker(sq, r2, monkeypatch, tmp_path)
    st = settle_share.apply_day(obj, write=True)
    got = {(c["tf"], c["t"]) for c in st["changes"] if c["sym"] == "ORCL"}
    assert got == {("5", ORCL_T)} | {(tf, _key(tf, ORCL_T)) for tf in ("15", "30", "60")}
    assert all(c["dv"] == 450_000 for c in st["changes"] if c["sym"] == "ORCL")


def test_run_due_off_dry_then_one_once_per_digest_in_the_window(sq, r2, monkeypatch, tmp_path, caplog):
    from api.services import spike_share
    monkeypatch.setenv("PACK_RECONCILE_PROBE", "DIA@60@2026-12-07T09:30,ORCL@60@2026-12-08T08:00,"
                                               "ORCL@60@2026-12-08T07:30")
    obj, _old, new = _worker(sq, r2, monkeypatch, tmp_path, mode="1")
    monkeypatch.setattr(spike_share, "due", lambda now=None: datetime(2026, 12, 8).date())
    put = _io(r2)[1]
    asked = []
    get = lambda k: asked.append(k) or r2.get(k)                                       # noqa: E731
    monkeypatch.setenv("PACK_RECONCILE", "0")
    assert pr.run_due(get=get, put=put) is None and asked == [], "off: nothing is read"
    monkeypatch.setenv("PACK_RECONCILE", "dry")
    with caplog.at_level(logging.WARNING, logger="api.services.pack_reconcile"):
        st = pr.run_due(get=get, put=put)
    assert st["write"] is False and st["bars"] > 0 and _row(sq, "DIA", "5", DIA_T)[5] < 4_500
    verdicts = {(w["sym"], w["tf"], w["t"]): w["verdict"] for w in st["watched"]}
    assert verdicts[("DIA", "60", DIA_T)] == "would_write"
    assert verdicts[("ORCL", "60", _ts(TUE, 7, 30))] == "absent", "in no pack: nothing published for it"
    assert verdicts[("ORCL", "15", _ts(TUE, 8, 0))] == "would_write", "the extended hour's own 15m"
    assert verdicts[("ORCL", "60", _ts(TUE, 8, 0))] == "would_write"
    assert any("worker probe DIA 60m 12-07 09:30: would_write" in r.getMessage() for r in caplog.records)
    assert json.loads((tmp_path / "pack_reconcile_worker_dry.json").read_text())["stats"]["bars"] == st["bars"]
    assert pr.run_due(get=get, put=put) == {"mode": "dry", "applied": True}, "the same object: once a mode"
    monkeypatch.setenv("PACK_RECONCILE", "1")
    st = pr.run_due(get=get, put=put)
    assert st["write"] is True and _row(sq, "DIA", "5", DIA_T)[5] == next(
        b["v"] for b in new["DIA"][MON] if b["t"] == DIA_T)
    monkeypatch.setattr(spike_share, "due", lambda now=None: None)
    asked.clear()
    monkeypatch.setenv("PACK_RECONCILE", "dry")
    assert pr.run_due(get=get, put=put) is None and asked == [], "outside the window: nothing"


def test_the_pass_order_is_reconcile_settle_spike(monkeypatch):
    from api.services import ffseed, spike_share
    order = []
    monkeypatch.setattr(pr, "run_due", lambda *a, **k: order.append("reconcile"))
    monkeypatch.setattr(settle_share, "run_due", lambda *a, **k: order.append("settle"))
    monkeypatch.setattr(spike_share, "run_due", lambda *a, **k: order.append("spike"))
    ffseed.share_steps()
    assert order == ["reconcile", "settle", "spike"]


# ── review of #4874 (M2, L1-L4) ───────────────────────────────────────────────────────────────────────────────────────

def test_m2_nothing_more_is_looked_at_once_the_cap_is_reached_or_the_deadline_passed(sq, r2, monkeypatch):
    _published(sq, r2, monkeypatch)
    flags = _file()["flags"]
    calls, real = [], pr.span_keys
    monkeypatch.setattr(pr, "span_keys", lambda c, f: calls.append(f) or real(c, f))
    obj, cs = pr.build_object(flags, write_at=1.0, cap=0)
    assert calls == [] and cs["capped"] == len(flags) == 16 and obj["tickers"] == {}
    obj, cs = pr.build_object(flags, write_at=1.0, cap=10 ** 6, stop=lambda: "deadline")
    assert calls == [] and cs["cut"] == "deadline" and cs["capped"] == 16
    obj, cs = pr.build_object(flags, write_at=1.0, cap=10 ** 6)
    assert len(calls) == 16 and cs["capped"] == 0 and cs["cut"] is None


def test_m2_the_publish_file_keeps_the_largest_flags_and_the_counts(sq, r2, monkeypatch):
    monkeypatch.setattr(pr, "PUBLISH_FILE_FLAGS", 2)
    _published(sq, r2, monkeypatch)
    got = _file()
    assert [f["dv"] for f in got["flags"]] == [1_760_001, 1_760_001] and got["flags_total"] == 16
    assert pr.PUBLISH_FILE_FLAGS == 2 and got["stats"]["flagged"] == 16


def test_l1_a_short_extended_hour_and_a_bucket_missing_base_rows_never_travel(sq, r2, monkeypatch):
    """Unarbitrated (N = 0): bars-api's own rows go, only with a recorded read; a 30m / 60m bucket only with all its
    15m. The extended hour bars-api holds three quarters of is never flagged."""
    monkeypatch.setenv("PACK_RECONCILE_ARBITRATE_N", "0")
    rec = _record(WORKER_SEAL + 3600, ("DIA", DIA_T))

    def before(sq):
        rec(sq)
        c = sq._conn()
        c.execute("DELETE FROM ohlcv WHERE ticker='ORCL' AND tf='15' AND ts=?", (ORCL_T + 900,))
        c.execute("DELETE FROM ohlcv WHERE ticker='DIA' AND tf='15' AND ts=?", (_ts(MON, 10, 15),))
        c.commit()
    st, obj, _old, _new = _published(sq, r2, monkeypatch, before=before)
    eth = next(p for p in st["packs"] if p["pack"] == "eth" and p["tf"] == "60")
    assert eth["eth_partial"] == 2, "ORCL 08:00 and DIA 12-07 10:00: three quarters of four"
    assert "ORCL" not in obj["tickers"]
    dia = obj["tickers"]["DIA"]["rows"]
    assert DIA_T not in [r[0] for r in dia.get("60", [])], "its 10:15 15m is missing at bars-api: the 60m is not sent"
    assert DIA_T in [r[0] for r in dia["5"]] and DIA_T in [r[0] for r in dia["30"]]


def test_l2_a_worker_on_1_applies_only_an_object_built_on_1(sq, r2, monkeypatch, tmp_path):
    from api.services import spike_share
    obj, _old, _new = _worker(sq, r2, monkeypatch, tmp_path)          # bars-api ran on dry
    monkeypatch.setattr(spike_share, "due", lambda now=None: datetime(2026, 12, 8).date())
    get, put = _io(r2)
    monkeypatch.setenv("PACK_RECONCILE", "1")
    held = _row(sq, "DIA", "5", DIA_T)
    assert obj["mode"] == "dry" and json.loads(r2[pr.INDEX_KEY])["mode"] == "dry"
    assert pr.run_due(get=get, put=put) == {"mode": "1", "built_dry": True}
    assert _row(sq, "DIA", "5", DIA_T) == held and not (tmp_path / pr._APPLIED_FILE).exists()


def test_l3_the_worker_sends_back_what_it_refused(sq, r2, monkeypatch, tmp_path):
    from api.services import spike_share
    obj, _old, _new = _worker(sq, r2, monkeypatch, tmp_path)
    sq._conn().execute("DELETE FROM ohlcv WHERE ticker='DIA' AND tf='5' AND ts=?", (DIA_T,))
    sq._conn().commit()
    monkeypatch.setattr(spike_share, "due", lambda now=None: datetime(2026, 12, 8).date())
    get, put = _io(r2)
    st = pr.run_due(get=get, put=put)
    assert st["refused"] >= 1 and st["refused_published"] is True
    assert ("DIA", "5", DIA_T) in pr.load_refused(get)


def test_l3_bars_api_sends_a_bar_the_worker_refused_after_the_others(sq, r2, monkeypatch):
    _published(sq, r2, monkeypatch, before=_record(WORKER_SEAL + 3600, ("DIA", DIA_T), ("DIA", DIA_T2)))
    flags = [f for f in _file()["flags"] if f["pack"] == "main" and f["tf"] == "5" and f["sym"] == "DIA"]
    assert sorted(f["t"] for f in flags) == sorted([DIA_T, DIA_T2])
    obj, cs = pr.build_object(flags, write_at=1.0, cap=4)
    assert [r[0] for r in obj["tickers"]["DIA"]["rows"]["5"]] == [DIA_T2], "the largest first"
    obj, cs = pr.build_object(flags, write_at=1.0, cap=4, refused={("DIA", "5", DIA_T2)})
    assert [r[0] for r in obj["tickers"]["DIA"]["rows"]["5"]] == [DIA_T] and cs["refused_last"] == 1


def test_l4_the_log_reports_its_cost_and_a_window_closing_mid_run(sq, r2, monkeypatch):
    st, _obj, _old, _new = _published(sq, r2, monkeypatch)
    assert st["cpu_s"] >= 0 and "rss_peak_kb" in st and st["window_checks"] == 0 and st["stopped"] is None
    get, put = _io(r2)
    st = pr.run(get=get, put=put, window=lambda: False)
    assert st["stopped"] == "window" and st["window_checks"] >= 1 and st["flagged"] == 0 and st["cut"] is True


# ── review of 3f75807d16: bars-api's own correction ───────────────────────────────────────────────────────────────────

def test_h1_a_spike_repaired_key_keeps_bars_api_s_high_and_low_over_the_vendor_s_raw_wick(sq, r2, monkeypatch):
    from api.services import spike_repair
    vendor = dict(_worlds()[1])
    final = _fives(MON, 13, base=50_000)
    vendor["INF"] = {MON: [dict(b, h=round(b["h"] + 0.5, 2)) if b["t"] == INF_T else b for b in final]}   # raw wick
    st, _obj, old, new = _published(sq, r2, monkeypatch, tweak=_inflated, vendor=vendor, mode="1",
                                    before=lambda sq: spike_repair.record_keys("INF", "5", [INF_T], 1.0))
    assert st["arbitration"]["bars_api_corrected"] >= 1
    got = _row(sq, "INF", "5", INF_T)
    mine = next(b for b in new["INF"][MON] if b["t"] == INF_T)
    assert got[5] == next(b["v"] for b in final if b["t"] == INF_T), "the vendor's volume"
    assert round(got[2], 4) == round(mine["h"], 4), "bars-api's repaired high, not the vendor's raw wick"


def test_h2_a_vendor_read_on_another_basis_does_nothing(sq, r2, monkeypatch):
    vendor = dict(_worlds()[1])
    vendor["DIA"] = dict(vendor["DIA"])
    vendor["DIA"][MON] = [dict(b, o=round(b["o"] * 1.02, 4), h=round(b["h"] * 1.02, 4), l=round(b["l"] * 1.02, 4),
                               c=round(b["c"] * 1.02, 4)) for b in vendor["DIA"][MON]]           # split in between
    st, obj, _old, new = _published(sq, r2, monkeypatch, vendor=vendor, mode="1")
    a = st["arbitration"]
    assert a["vendor_basis"] == 5 and a["bars_api_wrong"] == 0 and a["bars_api_corrected"] == 0
    assert DIA_T not in [r[0] for r in obj["tickers"]["DIA"]["rows"]["5"]] and DIA_T2 in [
        r[0] for r in obj["tickers"]["DIA"]["rows"]["5"]], "12-07 (another basis): nothing; 12-04: arbitrated"
    assert _row(sq, "DIA", "5", DIA_T)[1] == next(b["o"] for b in new["DIA"][MON] if b["t"] == DIA_T)


def test_m1_the_vendor_s_native_15m_decides_and_goes_not_the_5m_sum(sq, r2, monkeypatch):
    """The worker holds the vendor's NATIVE 15m (300 shares over the 5m sum at 10:00); bars-api derives its 15m from
    its 5m. The native bar agrees with the worker: nothing goes, and bars-api is not 'wrong' in its own form. A worker
    15m stale against both: the NATIVE row goes."""
    fives = _fives(MON, 21, base=20_000)
    _put(sq, "NAT", _series(fives))
    k = _ts(MON, 10, 0)
    summed = {b["t"]: b for b in bars_fetch._resample_derived("15", fives)}
    native = [dict(b, v=b["v"] + 300) if t == k else dict(b) for t, b in sorted(summed.items())]
    day = _vendor({"NAT": {MON: fives}}, native={("NAT", 20261207): native})
    s = summed[k]

    def flag(packed_v):
        return {"sym": "NAT", "pack": "main", "tf": "15", "t": k, "packed": [s["o"], s["h"], s["l"], s["c"], packed_v],
                "stored": [s["o"], s["h"], s["l"], s["c"], s["v"]], "dv": s["v"] - packed_v, "sign": "down"}
    rows, done, a = pr.arbitrate([flag(s["v"] + 300)], cap=10 ** 6, vendor_day=day)
    assert a["vendor_worker"] == 1 and a["bars_api_wrong"] == 0 and rows == {} and len(done) == 1
    rows, done, a = pr.arbitrate([flag(s["v"] - 500)], cap=10 ** 6, vendor_day=day)
    assert a["vendor_published"] == 1 and next(r for r in rows["NAT"]["15"].values() if r[0] == k)[5] == s["v"] + 300


def test_partial_a_truncated_vendor_day_is_rejected_whole(sq, r2, monkeypatch):
    vendor = dict(_worlds()[1])
    vendor["DIA"] = dict(vendor["DIA"])
    vendor["DIA"][MON] = vendor["DIA"][MON][:100]                     # the answer stopped at 12:20
    st, obj, _old, new = _published(sq, r2, monkeypatch, vendor=vendor, mode="1")
    a = st["arbitration"]
    assert a["vendor_partial"] == 1 and a["bars_api_corrected"] == 0
    assert DIA_T not in [r[0] for r in obj["tickers"]["DIA"]["rows"]["5"]], "nothing of 12-07 goes on it"
    assert _row(sq, "DIA", "5", _ts(MON, 15, 0)) is not None, "bars-api's rows past the cut are untouched"


def test_budget_the_arbiter_has_its_own_half_share_and_waits_out_the_settle(sq, r2, monkeypatch):
    from api.services import bars_live_store as bls
    monkeypatch.setattr(bls, "_settle_rate_per_min", lambda: 100.0)
    assert pr._arb_rate() == 50.0
    monkeypatch.setenv("PACK_RECONCILE_ARB_SHARE", "0.25")
    assert pr._arb_rate() == 25.0
    monkeypatch.setattr(pr, "settle_running", lambda: True)
    st, obj, _old, _new = _published(sq, r2, monkeypatch)
    assert st["arbitration"]["calls"] == 0 and st["arbitration"]["cut"] == "settle" and obj["tickers"] == {}


# ── review of cb0dbb1203 (L1, L2) ─────────────────────────────────────────────────────────────────────────────────────

def test_l1_a_native_15m_short_of_the_vendor_s_own_5m_rejects_the_day(sq, r2, monkeypatch):
    vendor = _worlds()[1]
    cut = [b for b in bars_fetch._resample_derived("15", [dict(b) for b in vendor["DIA"][MON]])
           if b["t"] != _ts(MON, 9, 30)]                             # the native 15m lacks the 09:30 bucket
    monkeypatch.setenv("PACK_RECONCILE", "dry")
    old, new = _worlds()
    _load(sq, new)
    _publish_packs(old, r2)
    monkeypatch.setattr(pr, "_vendor_day", _vendor(vendor, native={("DIA", 20261207): cut}))
    get, put = _io(r2)
    st = pr.run(get=get, put=put, now=float(PUBLISH))
    a = st["arbitration"]
    assert a["vendor_partial"] == 1 and a["vendor_15m_short"] == 1 and a["vendor_short"] == 0
    obj = json.loads(gzip.decompress(r2[json.loads(r2[pr.INDEX_KEY])["key"]]))
    assert DIA_T not in [r[0] for r in obj["tickers"]["DIA"]["rows"]["5"]]


def test_the_partial_split_names_a_5m_short_day(sq, r2, monkeypatch):
    vendor = dict(_worlds()[1])
    vendor["DIA"] = dict(vendor["DIA"])
    vendor["DIA"][MON] = [b for b in vendor["DIA"][MON] if b["t"] != _ts(MON, 15, 0)]   # bars-api holds one more
    st, _obj, _old, _new = _published(sq, r2, monkeypatch, vendor=vendor)
    a = st["arbitration"]
    assert a["vendor_partial"] == 1 and a["vendor_short"] == 1 and a["vendor_15m_short"] == 0


def test_l2_a_settle_holding_its_gate_counts_as_running(monkeypatch):
    from api.services import bars_live_store as bls
    monkeypatch.setitem(bls._settle, "running", False)
    assert pr.settle_running() is False
    assert bls._settle_gate.acquire(blocking=False)
    try:
        assert pr.settle_running() is True
    finally:
        bls._settle_gate.release()


# ── RESUME: bars-api redeploys under a run (2026-12-12) ───────────────────────────────────────────────────────────────

class _Killed(BaseException):
    """The redeploy: the thread dies where it stands (`run` and `step` catch Exception only, so nothing below them
    finishes: no publish, no done file)."""


def _resumable(sq, r2, monkeypatch):
    """bars-api's store (`new`), the worker's packs (`old`) as build B1, the leader on `1`, Saturday: (old, new, step's
    io, the hour)."""
    from api.services import bars_api_roles
    monkeypatch.setenv("PACK_RECONCILE", "1")
    monkeypatch.setattr(bars_api_roles, "is_follower", lambda: False)
    old, new = _worlds()
    _load(sq, new)
    _publish_packs(old, r2)
    get, put = _io(r2)
    sat = datetime(2026, 12, 12, 10, 0, tzinfo=ET)
    return old, new, dict(get=get, put=put, background=False, clock=lambda: sat), sat


def _vendor_log(world, calls, at, kill=()):
    """`_vendor(world, at)` that records each (sym, ymd) it answers and dies (`_Killed`) on the first read of a symbol
    or (symbol, day) in `kill`."""
    day = _vendor(world, at=at)

    def read(sym, ymd):
        if sym in kill or (sym, ymd) in kill:
            raise _Killed()
        calls.append((sym, ymd))
        return day(sym, ymd)
    return read


def _index_object(r2):
    return json.loads(gzip.decompress(r2[json.loads(r2[pr.INDEX_KEY])["key"]]))


def _progress_files():
    return [n for n in (pr._COMPARED_FILE, pr._PROGRESS_FILE) if (Path(os.environ["DATA_DIR"]) / n).exists()]


def test_resume_a_killed_run_reads_no_symbol_twice_and_publishes_what_every_attempt_decided(sq, r2, monkeypatch):
    """The order is DIA (two sessions), ORCL, MID. The first attempt is killed at ORCL's read, after DIA: nothing is
    published and no done file is written. The rerun of the same marker compares nothing, never reads DIA again, and
    its object carries DIA's rows from the FIRST attempt's read beside ORCL's and MID's from its own."""
    old, new, go, sat = _resumable(sq, r2, monkeypatch)
    first, second = [], []
    monkeypatch.setattr(pr, "_vendor_day", _vendor_log(new, first, VENDOR_AT, kill={"ORCL"}))
    with pytest.raises(_Killed):
        pr.step(sat, **go)
    assert first == [("DIA", 20261204), ("DIA", 20261207)]
    assert pr.INDEX_KEY not in r2 and pr._read_json(pr._DONE_FILE) == {}, "killed before its publish"
    assert sorted(_progress_files()) == sorted([pr._COMPARED_FILE, pr._PROGRESS_FILE])

    later = VENDOR_AT + 3600.0

    def compare_again(*_a, **_k):
        raise AssertionError("the comparison ran again")
    monkeypatch.setattr(pr, "compare_pack", compare_again)
    monkeypatch.setattr(pr, "_vendor_day", _vendor_log(new, second, later))
    assert pr.step(sat, **go) == "1|B1|E1"
    assert second == [("ORCL", 20261208), ("MID", 20261207)], "DIA is never read again"
    obj = _index_object(r2)
    assert set(obj["tickers"]) == {"DIA", "ORCL", "MID"}
    dia5 = {r[0]: r for r in obj["tickers"]["DIA"]["rows"]["5"]}
    orcl5 = {r[0]: r for r in obj["tickers"]["ORCL"]["rows"]["5"]}
    assert dia5[DIA_T][6] == VENDOR_AT and dia5[DIA_T2][6] == VENDOR_AT, "DIA: the first attempt's read"
    assert dia5[DIA_T][5] == next(b["v"] for b in new["DIA"][MON] if b["t"] == DIA_T)
    assert orcl5[ORCL_T][6] == later, "ORCL: the rerun's read"
    st = pr._read_json(pr._PUBLISH_FILE)["stats"]
    a = st["arbitration"]
    assert a["calls"] == 4 and a["symbols"] == 3 and a["resumed"] == 1, "one budget across both attempts"
    assert a["vendor_published"] == 16 and st["unarbitrated"] == 0, "the same as one uninterrupted run"
    assert st["resumed"] == {"compare": True, "symbols": 1} and st["uploaded"]
    assert pr._read_json(pr._DONE_FILE)["marker"] == "1|B1|E1"
    assert _progress_files() == [], "done: nothing left to resume"


def test_resume_a_symbol_cut_mid_way_is_read_again_whole(sq, r2, monkeypatch):
    """Killed between DIA's two sessions: DIA was never arbitrated whole, so the rerun reads both of its sessions."""
    old, new, go, sat = _resumable(sq, r2, monkeypatch)
    first, second = [], []
    monkeypatch.setattr(pr, "_vendor_day", _vendor_log(new, first, VENDOR_AT, kill={("DIA", 20261207)}))
    with pytest.raises(_Killed):
        pr.step(sat, **go)
    assert first == [("DIA", 20261204)]
    monkeypatch.setattr(pr, "_vendor_day", _vendor_log(new, second, VENDOR_AT))
    assert pr.step(sat, **go) == "1|B1|E1"
    assert second == [("DIA", 20261204), ("DIA", 20261207), ("ORCL", 20261208), ("MID", 20261207)]
    a = pr._read_json(pr._PUBLISH_FILE)["stats"]["arbitration"]
    assert a["calls"] == 4 and a["resumed"] == 0 and a["vendor_published"] == 16


def test_resume_another_marker_starts_fresh(sq, r2, monkeypatch):
    """A new build pair (or mode) is a new marker: the earlier attempt's comparison and arbitration are dropped, and
    every symbol is compared and read again."""
    old, new, go, sat = _resumable(sq, r2, monkeypatch)
    first, second = [], []
    monkeypatch.setattr(pr, "_vendor_day", _vendor_log(new, first, VENDOR_AT, kill={"ORCL"}))
    with pytest.raises(_Killed):
        pr.step(sat, **go)
    assert pr._read_json(pr._PROGRESS_FILE)["marker"] == "1|B1|E1"
    _publish_packs(old, r2, build="B2")
    monkeypatch.setattr(pr, "_vendor_day", _vendor_log(new, second, VENDOR_AT))
    assert pr.step(sat, **go) == "1|B2|E1"
    assert second == [("DIA", 20261204), ("DIA", 20261207), ("ORCL", 20261208), ("MID", 20261207)]
    st = pr._read_json(pr._PUBLISH_FILE)["stats"]
    assert st["resumed"] == {"compare": False, "symbols": 0} and st["arbitration"]["calls"] == 4
    assert _index_object(r2)["build"] == "B2" and _progress_files() == []


# ── (2026-12-12) bars.db replaced mid-run; a failed run is tried again ─────────────────────────────────────────────────

def test_a_snapshot_swap_mid_arbitration_does_not_kill_the_run(sq, r2, monkeypatch):
    """Production 10:13Z: a snapshot merge replaced bars.db (`bump_db_epoch`), the run's thread asked `_conn()` again
    (a `put_bars`) and the connection the run held was closed under it: "run failed: ProgrammingError". Here the
    vendor's second read swaps the store the same way, on the run's own thread; the run still publishes every symbol."""
    old, new, go, sat = _resumable(sq, r2, monkeypatch)
    calls = []
    day = _vendor_log(new, calls, VENDOR_AT)

    def swap_then_read(sym, ymd):
        if len(calls) == 1:
            sq.bump_db_epoch()
            sq._conn()                    # this thread's next ask closes the connection it held before the swap
        return day(sym, ymd)
    monkeypatch.setattr(pr, "_vendor_day", swap_then_read)
    assert pr.step(sat, **go) == "1|B1|E1"
    assert calls == [("DIA", 20261204), ("DIA", 20261207), ("ORCL", 20261208), ("MID", 20261207)]
    done = pr._read_json(pr._DONE_FILE)
    assert done["ok"] and not done.get("failed"), done
    assert set(_index_object(r2)["tickers"]) == {"DIA", "ORCL", "MID"}


def test_a_failed_run_is_tried_again_at_most_retries_times(sq, r2, monkeypatch):
    """A run that FAILED (None: `run failed: ...`) is not a finished pair of builds: `step` runs it again, from its saved
    progress, up to RETRIES times; a run that finishes is never run again."""
    old, new, go, sat = _resumable(sq, r2, monkeypatch)
    ran = []

    def failing(**_k):
        ran.append(1)
        return None
    monkeypatch.setattr(pr, "run", failing)
    for _ in range(pr.RETRIES + 2):
        pr.step(sat, **go)
    assert len(ran) == pr.RETRIES, "tried again, but not forever"
    done = pr._read_json(pr._DONE_FILE)
    assert done["failed"] and done["failures"] == pr.RETRIES and not done["ok"]

    pr._drop(pr._DONE_FILE)
    ran.clear()
    monkeypatch.setattr(pr, "run", lambda **_k: (ran.append(1), None)[1] if len(ran) == 0 else
                        (ran.append(1), {"uploaded": True, "stopped": None})[1])
    assert pr.step(sat, **go) == "1|B1|E1"
    assert pr.step(sat, **go) == "1|B1|E1", "the failed run is tried again"
    assert pr.step(sat, **go) is None, "it finished: once"
    assert len(ran) == 2 and pr._read_json(pr._DONE_FILE)["ok"]


# ── 2026-12-13: high and low (PACK_RECONCILE_HL), and bars the pack lacks (PACK_RECONCILE_MISSING) ────────────────────

def _packs_of(series, r2, build="B9", eth_build="E9"):
    """The packs devices hold, built from `series` ({sym: {tf: rows}}, the worker's copy) as `_publish_packs` does."""
    main = {"build": build, "asof": "2026-12-08", "tfs": {}, "ext": {}}
    eth = {"build": eth_build, "asof": "2026-12-08", "tfs": {}}
    for tf in ("5", "15", "30", "60"):
        pb = fmt.PackBuilder(tf, asof="2026-12-08", build=build, depth=10_000)
        for s in sorted(series):
            pb.add_served(s, _rth(series[s][tf]))
        _blob(r2, main["tfs"], tf, f"ffseed/{build}/{tf}.ffs", pb.finish())
    pb = fmt.PackBuilder("60", asof="2026-12-08", build=eth_build, depth=10_000)
    for s in sorted(series):
        pb.add_served(s, bars_fetch._session_resample_hourly([dict(b) for b in series[s]["15"]], grid="eth"))
    _blob(r2, eth["tfs"], "60", f"ffseed/eth/{eth_build}/60.ffs", pb.finish())
    r2[pr.MAIN_MANIFEST] = json.dumps(main).encode()
    r2[pr.ETH_MANIFEST] = json.dumps(eth).encode()


def _run_on(sq, r2, monkeypatch, store, packs, day, mode="dry"):
    """bars-api holds `store`, the packs are built from `packs`, the vendor answers `day`: one run, (stats, object)."""
    monkeypatch.setenv("PACK_RECONCILE", mode)
    monkeypatch.setattr(pr, "_vendor_day", day)
    for sym, series in store.items():
        _put(sq, sym, series)
    _packs_of(packs, r2)
    get, put = _io(r2)
    st = pr.run(get=get, put=put, now=float(PUBLISH))
    idx = json.loads(r2[pr.INDEX_KEY])
    return st, json.loads(gzip.decompress(r2[idx["key"]]))


#: AZO 2026-12-10 19:00 ET, in the tiny world: the 15m at 19:00 holds a high its own 5m never had (the 16:00 close,
#: 3162.05, over 5m highs of 3154.99), in the worker's copy (the packs) and in the vendor's NATIVE 15m. bars-api's 15m
#: is made of its 5m.
AZO_T = _ts(MON, 19, 0)


def _azo():
    fives = _fives(MON, 23, base=5_000)
    clean = _series(fives)
    f15 = [dict(b, h=round(b["h"] + 7.06, 2)) if b["t"] == AZO_T else dict(b) for b in clean["15"]]
    wick = {"5": fives, "15": f15, "30": bars_fetch._resample_derived("30", f15),
            "60": bars_fetch._resample_derived("60", f15)}
    return fives, clean, wick


def test_hl_a_wick_the_pack_holds_over_its_own_5m_is_flagged_only_with_the_switch(sq, r2, monkeypatch):
    """Volume and close equal everywhere: before 2026-12-13 nothing compared a high, so the AZO bar was never flagged."""
    fives, clean, wick = _azo()
    day = _vendor({"AZO": {MON: fives}}, native={("AZO", 20261207): wick["15"]})
    monkeypatch.delenv("PACK_RECONCILE_HL", raising=False)
    st, _obj = _run_on(sq, r2, monkeypatch, {"AZO": clean}, {"AZO": wick}, day)
    assert st["flagged"] == 0 and st["flagged_hl"] == 0, "off (the default): high and low are not compared"
    monkeypatch.setenv("PACK_RECONCILE_HL", "1")
    st, _obj = _run_on(sq, r2, monkeypatch, {"AZO": clean}, {"AZO": wick}, day)
    flags = _file()["flags"]
    hour = bars_fetch.bucket_60_et_unix_seconds(AZO_T, grid="eth")
    assert [(f["pack"], f["tf"], f["t"], f.get("hl")) for f in flags] == [("eth", "60", hour, True)]
    assert flags[0]["dv"] == 0 and flags[0]["packed"][1] > flags[0]["stored"][1]


def test_hl_the_vendor_s_15m_made_of_its_5m_decides_never_its_native_15m(sq, r2, monkeypatch, tmp_path):
    """The vendor's NATIVE 15m carries the same wick as the worker: judged by it, the worker would be 'right' and nothing
    would go. Judged by the vendor's own 5m, bars-api's clean bar goes and the worker's 15m / 30m / 60m lose the wick."""
    monkeypatch.setenv("PACK_RECONCILE_HL", "1")
    fives, clean, wick = _azo()
    day = _vendor({"AZO": {MON: fives}}, native={("AZO", 20261207): wick["15"]})
    st, obj = _run_on(sq, r2, monkeypatch, {"AZO": clean}, {"AZO": wick}, day)
    a = st["arbitration"]
    assert a["vendor_worker"] == 0 and a["vendor_published"] == 1 and a["vendor_bars_api"] == 1
    sent = {r[0]: r for r in obj["tickers"]["AZO"]["rows"]["15"]}
    assert round(sent[AZO_T][2], 4) == round(next(b["h"] for b in clean["15"] if b["t"] == AZO_T), 4)
    _worker_db(sq, tmp_path, monkeypatch)
    _put(sq, "AZO", wick)
    for tf in ("5", "15", "30", "60"):
        _seal(sq, "AZO", tf, WORKER_SEAL)
    got = settle_share.apply_day(obj, write=True)
    assert {c["tf"] for c in got["changes"]} >= {"15", "30", "60"} and got["sealed"] == 0
    for tf in ("15", "30", "60"):
        k = _key(tf, AZO_T)
        assert round(_row(sq, "AZO", tf, k)[2], 4) == round(next(b["h"] for b in clean[tf] if b["t"] == k), 4), tf


def test_hl_a_bars_api_wick_is_corrected_in_bars_api_s_own_store_on_1(sq, r2, monkeypatch):
    """AZO as found: bars-api's own 15m holds the wick (/api/bars served it), the worker's copy is clean."""
    monkeypatch.setenv("PACK_RECONCILE_HL", "1")
    fives, clean, wick = _azo()
    day = _vendor({"AZO": {MON: fives}}, native={("AZO", 20261207): wick["15"]})
    st, _obj = _run_on(sq, r2, monkeypatch, {"AZO": wick}, {"AZO": clean}, day, mode="1")
    assert st["arbitration"]["vendor_worker"] == 1 and st["arbitration"]["bars_api_wrong"] == 1
    assert round(_row(sq, "AZO", "15", AZO_T)[2], 4) == round(next(b["h"] for b in clean["15"] if b["t"] == AZO_T), 4)


#: GAP: the worker's copy lacks the 12-07 11:00 5m bar; bars-api and the vendor hold it.
GAP_T = _ts(MON, 11, 0)


def _gap():
    fives = _fives(MON, 29, base=8_000)
    short = [b for b in fives if b["t"] != GAP_T]
    return fives, _series(fives), _series(short)


def test_missing_a_bar_the_pack_lacks_is_flagged_only_with_the_switch(sq, r2, monkeypatch):
    fives, full, short = _gap()
    day = _vendor({"GAP": {MON: fives}})
    monkeypatch.delenv("PACK_RECONCILE_MISSING", raising=False)
    st, _obj = _run_on(sq, r2, monkeypatch, {"GAP": full}, {"GAP": short}, day)
    assert not any(f.get("kind") == "missing" for f in _file()["flags"]) and st["flagged_missing"] == 0
    monkeypatch.setenv("PACK_RECONCILE_MISSING", "1")
    st, _obj = _run_on(sq, r2, monkeypatch, {"GAP": full}, {"GAP": short}, day)
    miss = [(f["pack"], f["tf"], f["t"]) for f in _file()["flags"] if f.get("kind") == "missing"]
    assert miss == [("main", "5", GAP_T)] and st["flagged_missing"] == 1 and st["missing_breakers"] == []
    p5 = next(p for p in st["packs"] if p["pack"] == "main" and p["tf"] == "5")
    assert p5["missing"] == 1, "only the lacking key: the pre- / post-market rows are no main pack's"


def test_missing_the_worker_takes_an_arbitrated_missing_bar(sq, r2, monkeypatch, tmp_path):
    monkeypatch.setenv("PACK_RECONCILE_MISSING", "1")
    fives, full, short = _gap()
    st, obj = _run_on(sq, r2, monkeypatch, {"GAP": full}, {"GAP": short}, _vendor({"GAP": {MON: fives}}))
    assert st["arbitration"]["vendor_missing"] == 1
    r5 = {r[0]: r for r in obj["tickers"]["GAP"]["rows"]["5"]}
    assert len(r5[GAP_T]) == 8 and r5[GAP_T][7] == pr.MISSING_MARK, "the row the pack lacked is marked"
    _worker_db(sq, tmp_path, monkeypatch)
    _put(sq, "GAP", short)
    for tf in ("5", "15", "30", "60"):
        _seal(sq, "GAP", tf, WORKER_SEAL)
    assert _row(sq, "GAP", "5", GAP_T) is None
    got = settle_share.apply_day(obj, write=True)
    assert got["inserted"] == 1 and got["skipped"] == 0
    want = next(b for b in fives if b["t"] == GAP_T)
    assert [round(x, 4) for x in _row(sq, "GAP", "5", GAP_T)[1:5]] == [round(want[k], 4) for k in "ohlc"]
    assert _row(sq, "GAP", "5", GAP_T)[5] == want["v"]
    assert _row(sq, "GAP", "15", GAP_T)[5] == next(b["v"] for b in full["15"] if b["t"] == GAP_T)


def test_missing_an_unmarked_row_is_still_never_a_bar_the_worker_does_not_hold(sq, r2, monkeypatch, tmp_path):
    """The same object with the mark taken off: as before, `not_held`."""
    monkeypatch.setenv("PACK_RECONCILE_MISSING", "1")
    fives, full, short = _gap()
    _st, obj = _run_on(sq, r2, monkeypatch, {"GAP": full}, {"GAP": short}, _vendor({"GAP": {MON: fives}}))
    for rs in obj["tickers"]["GAP"]["rows"].values():
        for r in rs:
            del r[7:]
    _worker_db(sq, tmp_path, monkeypatch)
    _put(sq, "GAP", short)
    for tf in ("5", "15", "30", "60"):
        _seal(sq, "GAP", tf, WORKER_SEAL)
    got = settle_share.apply_day(obj, write=True)
    assert got["inserted"] == 0 and got["skipped"] == 1 and _row(sq, "GAP", "5", GAP_T) is None


def test_missing_the_insert_keeps_its_guards(sq, monkeypatch, tmp_path):
    """Another basis than its neighbour: refused (`basis`). A seal of ours covering it, newer than the vendor's read:
    `newer_read`. The vendor's read the newer: inserted."""
    fives, _full, _short = _gap()
    short = [b for b in fives if b["t"] != GAP_T]
    _put(sq, "GAP", {"5": short})
    b = next(x for x in fives if x["t"] == GAP_T)

    def obj(o, at):
        return {"v": 1, "kind": pr.KIND, "mode": "1", "write_at": float(PUBLISH), "tickers": {"GAP": {"rows": {
            "5": [[GAP_T, o, max(o, b["h"]), min(o, b["l"]), b["c"] if o == b["o"] else o, b["v"], at, pr.MISSING_MARK]]}}}}
    assert settle_share.apply_day(obj(b["o"] * 2, VENDOR_AT), write=True)["basis"] == 1
    _seal(sq, "GAP", "5", VENDOR_AT + 60)
    got = settle_share.apply_day(obj(b["o"], VENDOR_AT), write=True)
    assert got["newer_read"] == 1 and got["inserted"] == 0 and _row(sq, "GAP", "5", GAP_T) is None
    got = settle_share.apply_day(obj(b["o"], VENDOR_AT + 3600), write=True)
    assert got["inserted"] == 1 and _row(sq, "GAP", "5", GAP_T) is not None


def test_missing_never_goes_on_bars_api_s_own_record(sq, r2, monkeypatch):
    monkeypatch.setenv("PACK_RECONCILE_MISSING", "1")
    monkeypatch.setenv("PACK_RECONCILE_ARBITRATE_N", "0")
    fives, full, short = _gap()

    def recorded(sq):
        _record(WORKER_SEAL + 3600, ("GAP", GAP_T))(sq)
    recorded(sq)
    st, obj = _run_on(sq, r2, monkeypatch, {"GAP": full}, {"GAP": short}, _vendor({"GAP": {MON: fives}}))
    assert st["missing_unarbitrated"] == 1
    assert all(len(r) == 7 for e in obj["tickers"].values() for rs in e["rows"].values() for r in rs)


def test_missing_a_pack_lacking_too_many_bars_flags_none_of_them(sq, r2, monkeypatch, caplog):
    """The worker's copy holds every other 5m bar: a pack lacking that many is another grid, not a lost bar."""
    monkeypatch.setenv("PACK_RECONCILE_MISSING", "1")
    fives, full, _short = _gap()
    half = _series([b for i, b in enumerate(fives) if i % 2 == 0])
    with caplog.at_level(logging.ERROR, logger="api.services.pack_reconcile"):
        st, _obj = _run_on(sq, r2, monkeypatch, {"GAP": full}, {"GAP": half}, _vendor({"GAP": {MON: fives}}))
    assert st["flagged_missing"] == 0 and "main:5" in st["missing_breakers"]
    assert any("MISSING BREAKER main 5m" in r.getMessage() for r in caplog.records)


# ── ONE PRICE RULE: THE STORE'S GRAIN (2026-12-17) ────────────────────────────────────────────────────────────────────
#: The 2026-12-16 16:31Z market-hours sweep (wider list): 25 device-painted charts redrawn because the pack and bars-api
#: held a bar ONE grain tick apart (PROP 60m 0.2607 -> 0.2606, SBIO 59.2646 -> 59.2645; 38 of the 106 prices opens).
#: The floor was "the close beyond one tick" (0.01 from $1) and the open was never compared: none of them was flagged.
SUB_T, CENT_T = _ts(MON, 11, 5), _ts(MON, 14, 35)


def _sub(fives):
    """The same session as a sub-dollar name (every price / 100: 0.40xx, at the grain)."""
    return [dict(b, **{k: round(b[k] / 100, 4) for k in ("o", "h", "l", "c")}) for b in fives]


def _one_tick(old, new):
    """SUB ($0.40): bars-api's OPEN of SUB_T one grain tick above the worker's, nothing else; CENT ($40): its CLOSE of
    CENT_T one grain tick below the worker's (inside the old cent), nothing else. Neither moves a 15m / 30m / 60m."""
    old["SUB"] = {MON: _sub(_fives(MON, 21))}
    new["SUB"] = {MON: [dict(b, o=round(b["o"] + 0.0001, 4)) if b["t"] == SUB_T else b for b in _sub(_fives(MON, 21))]}
    old["CENT"] = {MON: _fives(MON, 25)}
    new["CENT"] = {MON: [dict(b, c=round(b["c"] - 0.0001, 4)) if b["t"] == CENT_T else b for b in _fives(MON, 25)]}


def test_grain_a_price_one_grain_tick_apart_is_flagged_arbitrated_and_reaches_the_worker(sq, r2, monkeypatch, tmp_path):
    st, obj, old, new = _published(sq, r2, monkeypatch, tweak=_one_tick)
    mine = {(f["sym"], f["pack"], f["tf"], f["t"]) for f in _file()["flags"] if f["sym"] in ("SUB", "CENT")}
    assert mine == {("SUB", "main", "5", SUB_T), ("CENT", "main", "5", CENT_T)}, "one tick at the grain IS a difference"
    sub5 = {r[0]: r for r in obj["tickers"]["SUB"]["rows"]["5"]}
    cent5 = {r[0]: r for r in obj["tickers"]["CENT"]["rows"]["5"]}
    want_o = next(b["o"] for b in new["SUB"][MON] if b["t"] == SUB_T)
    want_c = next(b["c"] for b in new["CENT"][MON] if b["t"] == CENT_T)
    assert sub5[SUB_T][1] == want_o and cent5[CENT_T][4] == want_c, "the vendor (bars-api's prices) is published"
    assert st["arbitration"]["vendor_worker"] == 0, "the vendor's open / close is not the worker's at the grain"
    _worker_db(sq, tmp_path, monkeypatch)
    _load(sq, old)
    for sym in ("SUB", "CENT"):
        for tf in ("5", "15", "30", "60"):
            _seal(sq, sym, tf, WORKER_SEAL)
    settle_share.apply_day(obj, write=True)
    assert _row(sq, "SUB", "5", SUB_T)[1] == want_o and _row(sq, "CENT", "5", CENT_T)[4] == want_c, "the packs follow"


def test_grain_float_noise_is_no_difference_and_the_grain_is_bars_fetch_px(monkeypatch):
    """One price at the grain is never a flag: a stored 5th decimal beside its own rounding (0.13515 / 0.1351), a raw
    0.270001 beside 0.27. A vendor's raw half tick is the price `bars_fetch._px` makes of it, and only that one."""
    def bar(o, c, h=None, lo=None, v=1000):
        return {"o": o, "h": max(o, c) if h is None else h, "l": min(o, c) if lo is None else lo, "c": c, "v": v}
    assert pr._verdict(bar(0.1351, 0.1351), (0, 0.13515, 0.13515, 0.13515, 0.13515, 1000), hl=True) is None
    assert pr._verdict(bar(0.27, 0.27), (0, 0.270001, 0.270001, 0.270001, 0.270001, 1000), hl=True) is None
    assert pr._verdict(bar(0.2607, 0.25), (0, 0.2606, 0.2607, 0.25, 0.25, 1000)) == "flag", "the open alone"
    assert pr._verdict(bar(59.31, 59.2646), (0, 59.31, 59.31, 59.2645, 59.2645, 1000)) == "flag", "inside the cent"
    assert pr._verdict(bar(1.0, 1.0, h=1.0002), (0, 1.0, 1.0001, 1.0, 1.0, 1000)) is None, "high: off by default"
    assert pr._verdict(bar(1.0, 1.0, h=1.0002), (0, 1.0, 1.0001, 1.0, 1.0, 1000), hl=True) == "flag"
    raw = bar(0.26065, 0.26065)
    assert bars_fetch._px(0.26065) == 0.2606
    assert not pr._bar_differs(raw, bar(0.2606, 0.2606), False) and pr._bar_differs(raw, bar(0.2607, 0.2607), False)
    seen = []
    monkeypatch.setattr(pr, "_PX", [lambda x: seen.append(x) or bars_fetch._px(x)])
    pr._same_px(0.1, 0.2)
    assert seen == [0.1, 0.2], "the one rounding is the store's own (bound once, never restated here)"


# ── BARS BARS-API LACKS (2026-12-16, PACK_RECONCILE_ABSENT) ───────────────────────────────────────────────────────────
#: The 2026-12-16 16:31Z sweep (wider list): thin names / warrants drew 60m bars /api/bars does not serve (PALOW 57,
#: VRXAW 55, PEVC 42, ...). In the tiny world: HOLE's worker copy (the packs) holds 12-07 10:30-12:30 ET; bars-api holds
#: none of it (no 5m, so no 15m / 30m / 60m either). Main pack: 24 5m, 8 15m, 4 30m, 2 60m absent; the extended pack:
#: the 11:00 hour (its 10:00 and 12:00 hours are bars-api's short hours, `eth_partial`).
HOLE_LO, HOLE_HI = _ts(MON, 10, 30), _ts(MON, 12, 30)
HOLE_KEYS = {"5": 24, "15": 8, "30": 4, "60": 2}


def _hole(d=MON, lo=HOLE_LO, hi=HOLE_HI):
    """(the vendor's 5m with a raw 5th decimal (its grain is the worker's 2-decimal price), the worker's 5m, the 5m
    bars-api holds)."""
    fives = _fives(d, 31, base=6_000)
    raw = [dict(b, **{k: b[k] + 0.00004 for k in "ohlc"}) for b in fives]
    return raw, fives, [b for b in fives if not lo <= b["t"] < hi]


def _in_hole(rows, lo=HOLE_LO, hi=HOLE_HI):
    return [b for b in rows if lo <= b["t"] < hi]


def _absent_run(sq, r2, monkeypatch, vendor_fives, mode="1", absent="1", store=None, packs=None):
    monkeypatch.setenv("PACK_RECONCILE_ABSENT", absent)
    monkeypatch.setenv("PACK_RECONCILE_BREAKER_PCT", "100")
    raw, fives, holed = _hole()
    store = {"HOLE": _series(holed)} if store is None else store        # {}: bars-api's store as the last run left it
    return _run_on(sq, r2, monkeypatch, store, packs or {"HOLE": _series(fives)},
                   _vendor({"HOLE": {MON: vendor_fives}}), mode=mode)


def test_absent_a_bar_bars_api_lacks_is_only_counted_without_the_switch(sq, r2, monkeypatch):
    raw, _fives5, _holed = _hole()
    st, obj = _absent_run(sq, r2, monkeypatch, raw, absent="0")
    assert st["flagged_absent"] == 0 and obj["tickers"] == {}
    assert next(p for p in st["packs"] if p["pack"] == "main" and p["tf"] == "60")["absent"] == 2, "counted, as before"


def test_absent_the_vendor_has_it_bars_api_gains_it_field_by_field_at_the_grain(sq, r2, monkeypatch, caplog):
    raw, fives, _holed = _hole()
    with caplog.at_level(logging.WARNING, logger="api.services.pack_reconcile"):
        st, obj = _absent_run(sq, r2, monkeypatch, raw)
    flags = [(f["pack"], f["tf"]) for f in _file()["flags"] if f.get("kind") == "absent"]
    assert sorted(flags) == sorted([("main", tf) for tf, n in HOLE_KEYS.items() for _ in range(n)] + [("eth", "60")])
    a = st["arbitration"]
    assert a["absent_vendor_has"] == 39 and a["absent_vendor_lacks"] == 0 and st["drops"] == 0
    assert a["absent_to_worker"] == 0 and obj["tickers"] == {}, "the worker's bar IS the vendor's at the grain"
    assert a["absent_inserted"] == sum(HOLE_KEYS.values())
    want = _series([dict(b, **{k: bars_fetch._px(b[k]) for k in "ohlc"}) for b in raw])
    for tf in ("5", "15", "30", "60"):
        exp = _in_hole(want[tf])
        assert len(exp) == HOLE_KEYS[tf]
        for b in exp:
            got = _row(sq, "HOLE", tf, b["t"])
            assert got is not None, (tf, b["t"])
            assert list(got[1:5]) == [bars_fetch._px(b[k]) for k in "ohlc"] and got[5] == b["v"], (tf, b["t"])
    assert any("[pack-reconcile] absent 1: flagged 39" in r.getMessage() for r in caplog.records)
    assert any("vendor has" in r.getMessage() and "HOLE" in r.getMessage() for r in caplog.records)
    from api.services import reseal_backfill as rb
    logged = sq._conn().execute("SELECT tf, COUNT(*) FROM reseal_changes WHERE sym='HOLE' GROUP BY tf").fetchall()
    assert dict(logged) == HOLE_KEYS, "every inserted row is undo-logged (an insert: a restore deletes it)"
    assert rb.restore_changes("HOLE")["restored"] == HOLE_KEYS and _row(sq, "HOLE", "60", HOLE_LO) is None
    st2, _obj = _absent_run(sq, r2, monkeypatch, raw, store={})
    assert st2["flagged_absent"] == 39, "restored: bars-api lacks them again"


def test_absent_once_inserted_both_stores_agree(sq, r2, monkeypatch):
    raw, _fives5, _holed = _hole()
    _absent_run(sq, r2, monkeypatch, raw)
    st, obj = _absent_run(sq, r2, monkeypatch, raw, store={})
    assert st["flagged_absent"] == 0 and st["flagged"] == 0 and obj["tickers"] == {}


def _worker_holding(sq, tmp_path, monkeypatch, fives, seal=WORKER_SEAL):
    _worker_db(sq, tmp_path, monkeypatch)
    _put(sq, "HOLE", _series(fives))
    for tf in ("5", "15", "30", "60"):
        _seal(sq, "HOLE", tf, seal)


def test_absent_the_vendor_lacks_it_the_worker_drops_it_undo_logged_and_restorable(sq, r2, monkeypatch, tmp_path):
    raw, fives, holed = _hole()
    st, obj = _absent_run(sq, r2, monkeypatch, holed)
    a = st["arbitration"]
    assert a["absent_vendor_lacks"] == 39 and a["absent_vendor_has"] == 0 and a["absent_inserted"] == 0
    drop = obj["tickers"]["HOLE"]["drop"]
    assert {tf: len(rs) for tf, rs in drop.items()} == HOLE_KEYS and "rows" not in obj["tickers"]["HOLE"]
    assert all(r[1] == VENDOR_AT for rs in drop.values() for r in rs), "each carries the vendor read's instant"
    assert {r[0] for r in drop["60"]} == {_ts(MON, 10, 30), _ts(MON, 11, 30)}
    assert a["absent_drop_keys"] >= st["drops"] == sum(HOLE_KEYS.values())
    _worker_holding(sq, tmp_path, monkeypatch, fives)
    before = {tf: {b["t"]: _row(sq, "HOLE", tf, b["t"]) for b in _in_hole(_series(fives)[tf])} for tf in HOLE_KEYS}
    assert all(r is not None for by in before.values() for r in by.values())
    got = pr.apply_drops(obj, write=True)
    assert got["dropped"] == got["listed"] == sum(HOLE_KEYS.values()) and got["newer_read"] == 0
    assert all(_row(sq, "HOLE", tf, t) is None for tf, by in before.items() for t in by), "the next pack lacks them"
    assert _row(sq, "HOLE", "5", HOLE_HI) is not None and _row(sq, "HOLE", "60", _ts(MON, 12, 30)) is not None
    logged = sq._conn().execute("SELECT tf, ts, o, h, l, c, v, reason FROM reseal_changes WHERE sym='HOLE'").fetchall()
    assert len(logged) == sum(HOLE_KEYS.values()) and {r[7] for r in logged} == {pr.ABSENT_REASON}
    assert all(tuple(r[2:7]) == tuple(before[r[0]][r[1]][1:6]) for r in logged), "the row as it was, before the drop"
    from api.services import reseal_backfill as rb
    assert rb.restore_changes("HOLE")["restored"] == HOLE_KEYS
    assert all(_row(sq, "HOLE", tf, t) == r for tf, by in before.items() for t, r in by.items()), "restored exactly"


def test_absent_dry_writes_nothing_on_either_side(sq, r2, monkeypatch, tmp_path):
    raw, fives, holed = _hole()
    st, obj = _absent_run(sq, r2, monkeypatch, raw, absent="dry")
    a = st["arbitration"]
    assert a["absent_vendor_has"] == 39 and a["absent_inserted"] == 0 and obj["tickers"] == {}
    assert all(_row(sq, "HOLE", tf, b["t"]) is None for tf in HOLE_KEYS for b in _in_hole(_series(fives)[tf]))
    st, obj = _absent_run(sq, r2, monkeypatch, holed, absent="dry", store={})
    assert st["arbitration"]["absent_vendor_lacks"] == 39 and st["arbitration"]["absent_drop_keys"] > 0
    assert st["drops"] == 0 and obj["tickers"] == {}, "dry: counted, never published"
    # the worker on dry (its own switch) given an object that carries drops: listed, nothing dropped
    st1, obj1 = _absent_run(sq, r2, monkeypatch, holed, store={})
    assert st1["drops"] == sum(HOLE_KEYS.values())
    _worker_holding(sq, tmp_path, monkeypatch, fives)
    monkeypatch.setenv("PACK_RECONCILE_ABSENT", "dry")
    for write in (False, True):
        got = pr.apply_drops(obj1, write=write)
        assert got["listed"] == sum(HOLE_KEYS.values()) and got["dropped"] == 0
        assert got["off"] == (sum(HOLE_KEYS.values()) if write else 0)
    assert all(_row(sq, "HOLE", tf, b["t"]) is not None for tf in HOLE_KEYS for b in _in_hole(_series(fives)[tf]))
    assert sq._conn().execute("SELECT name FROM sqlite_master WHERE name='reseal_changes'").fetchone() is None or \
        sq._conn().execute("SELECT COUNT(*) FROM reseal_changes").fetchone()[0] == 0


def test_absent_unarbitrated_is_kept(sq, r2, monkeypatch, tmp_path):
    raw, fives, holed = _hole()
    monkeypatch.setenv("PACK_RECONCILE_ARBITRATE_N", "0")
    st, obj = _absent_run(sq, r2, monkeypatch, holed)
    assert st["absent_unarbitrated"] == 39 and st["arbitration"]["calls"] == 0
    assert st["drops"] == 0 and obj["tickers"] == {}, "no answer: nothing dropped, nothing inserted"
    monkeypatch.delenv("PACK_RECONCILE_ARBITRATE_N")
    monkeypatch.setattr(pr, "_vendor_day", lambda sym, ymd: (_ for _ in ()).throw(RuntimeError("vendor down")))
    st = pr.run(get=_io(r2)[0], put=_io(r2)[1], now=float(PUBLISH))
    assert st["arbitration"]["failed"] == 1 and st["absent_unarbitrated"] == 39 and st["drops"] == 0
    # an answer that ends before the bars (cut short?) decides nothing either
    cut = [b for b in holed if b["t"] < HOLE_LO]
    monkeypatch.setattr(pr, "_vendor_day", _vendor({"HOLE": {MON: cut}}))
    monkeypatch.setattr(pr, "_session_count", lambda c, sym, ymd: 0)
    st = pr.run(get=_io(r2)[0], put=_io(r2)[1], now=float(PUBLISH))
    assert st["arbitration"]["absent_vendor_tail"] == 39 and st["drops"] == 0


def test_absent_the_worker_keeps_a_row_its_own_newer_read_holds(sq, r2, monkeypatch, tmp_path):
    raw, fives, holed = _hole()
    _st, obj = _absent_run(sq, r2, monkeypatch, holed)
    _worker_holding(sq, tmp_path, monkeypatch, fives, seal=VENDOR_AT + 60)
    got = pr.apply_drops(obj, write=True)
    assert got["dropped"] == 0 and got["newer_read"] == sum(HOLE_KEYS.values())
    assert _row(sq, "HOLE", "60", HOLE_LO) is not None


def test_absent_the_vendor_budget_is_respected(sq, r2, monkeypatch):
    """Two sessions with holes, one vendor read allowed: the first session is decided, the second kept."""
    raw_f, fives_f, holed_f = _hole(FRI, _ts(FRI, 10, 30), _ts(FRI, 12, 30))
    raw, fives, holed = _hole()
    monkeypatch.setenv("PACK_RECONCILE_ARBITRATE_CALLS", "1")
    monkeypatch.setenv("PACK_RECONCILE_ABSENT", "1")
    monkeypatch.setenv("PACK_RECONCILE_BREAKER_PCT", "100")
    st, obj = _run_on(sq, r2, monkeypatch, {"HOLE": _series(holed_f + holed)}, {"HOLE": _series(fives_f + fives)},
                      _vendor({"HOLE": {FRI: holed_f, MON: holed}}), mode="1")
    a = st["arbitration"]
    assert a["calls"] == 1 and a["cut"] == "calls" and a["absent_vendor_lacks"] == 39
    assert st["absent_unarbitrated"] == 39
    keys = {r[0] for rs in obj["tickers"]["HOLE"]["drop"].values() for r in rs}
    assert keys and all(settle_share._et_ymd(k) == 20261204 for k in keys), "only the session the budget read"


def test_absent_run_due_drops_on_the_worker_s_own_switch(sq, r2, monkeypatch, tmp_path, caplog):
    from api.services import spike_share
    raw, fives, holed = _hole()
    _st, _obj = _absent_run(sq, r2, monkeypatch, holed)
    _worker_holding(sq, tmp_path, monkeypatch, fives)
    monkeypatch.setattr(spike_share, "due", lambda now=None: datetime(2026, 12, 8).date())
    get, put = _io(r2)
    monkeypatch.setenv("PACK_RECONCILE_ABSENT", "0")
    st = pr.run_due(get=get, put=put)
    assert st["absent"]["off"] == sum(HOLE_KEYS.values()) and st["absent"]["dropped"] == 0
    assert _row(sq, "HOLE", "60", HOLE_LO) is not None, "the worker's switch off: nothing dropped"
    pr._write_json(pr._APPLIED_FILE, {})
    monkeypatch.setenv("PACK_RECONCILE_ABSENT", "1")
    with caplog.at_level(logging.WARNING, logger="api.services.pack_reconcile"):
        st = pr.run_due(get=get, put=put)
    assert st["absent"]["dropped"] == sum(HOLE_KEYS.values()) and _row(sq, "HOLE", "60", HOLE_LO) is None
    assert any("worker 1 drop HOLE tf=" in r.getMessage() for r in caplog.records)
    assert json.loads((tmp_path / "pack_reconcile_worker_1.json").read_text())["drops_total"] == 38


# ── OWN LOOP (2026-12-17): the step is never behind the settle loop's passes ────────────────────────────────────────
# The night of 2026-12-16/17 bars-api's settle loop sat in the settle, the spike backfill and the night fill until 04:00
# ET, each cut by a deploy, so `step` (called after all of them) was never reached: no run, no line. It has a loop of
# its own now, waits for the night's settle itself, and every start and every finished comparison says so.

def test_own_loop_bars_api_starts_it_and_the_settle_loop_no_longer_steps_it():
    import inspect
    from api.services import bars_live_store as bls
    assert "_reconcile.start_loop()" in inspect.getsource(bls.start)
    assert "_reconcile.step()" not in inspect.getsource(bls._settle_loop), "behind the settle loop's passes again"


def test_own_loop_runs_on_a_thread_of_its_own_once_a_process(monkeypatch):
    import threading
    monkeypatch.setattr(pr, "_loop_started", threading.Event())
    ran, names = threading.Event(), []

    def fake_loop():
        names.append(threading.current_thread().name)
        ran.set()
    monkeypatch.setattr(pr, "_loop", fake_loop)
    assert pr.start_loop() is True
    assert ran.wait(10), "the loop never ran"
    assert names == ["pack-reconcile-loop"]
    assert pr.start_loop() is False, "once a process"


def test_own_loop_steps_every_LOOP_S(monkeypatch):
    class _Enough(BaseException):
        pass
    calls = []

    def fake_step():
        calls.append(1)
        if len(calls) == 3:
            raise _Enough
    monkeypatch.setattr(pr, "LOOP_S", 0)
    monkeypatch.setattr(pr, "step", fake_step)
    with pytest.raises(_Enough):
        pr._loop()
    assert len(calls) == 3


def test_own_loop_step_waits_for_the_nights_settle_then_says_it_started(sq, r2, monkeypatch, caplog):
    from api.services import bars_api_roles
    from api.services import bars_live_store as bls
    old, new = _worlds()
    _load(sq, new)
    _publish_packs(old, r2)
    get, put = _io(r2)
    fri_late = datetime(2026, 12, 11, 22, 0, tzinfo=ET)           # the quiet window of a trading day
    go = dict(get=get, put=put, background=False, clock=lambda: fri_late)
    monkeypatch.setattr(bars_api_roles, "is_follower", lambda: False)
    monkeypatch.setenv("PACK_RECONCILE", "dry")
    monkeypatch.setattr(pr, "settle_running", lambda: False)
    monkeypatch.setattr(bls, "_settle_due", lambda now: True)
    assert pr.step(fri_late, **go) is None, "the night's settle is due: wait for it"
    monkeypatch.setattr(bls, "_settle_due", lambda now: False)
    monkeypatch.setattr(pr, "settle_running", lambda: True)
    assert pr.step(fri_late, **go) is None, "the settle is running: wait for it"
    assert pr.INDEX_KEY not in r2
    monkeypatch.setattr(pr, "settle_running", lambda: False)
    with caplog.at_level(logging.WARNING, logger="api.services.pack_reconcile"):
        assert pr.step(fri_late, **go) == "dry|B1|E1"
    assert pr.INDEX_KEY in r2
    msgs = [r.getMessage() for r in caplog.records]
    started = [m for m in msgs if m.startswith("[pack-reconcile] started dry|B1|E1 ")]
    compared = [m for m in msgs if m.startswith("[pack-reconcile] compared dry|B1|E1: ")]
    published = [i for i, m in enumerate(msgs) if m.startswith("[pack-reconcile] published ")]
    assert len(started) == 1 and "saved comparison none" in started[0]
    assert len(compared) == 1 and "compared now" in compared[0]
    assert msgs.index(started[0]) < msgs.index(compared[0]) < published[0], "said BEFORE the arbitration and publish"


# ── NO CRASH LOOP (2026-12-18): a resume can never take bars-api's leader down ─────────────────────────────────────────
# 08:07-08:27Z: a 3,091,160-flag comparison was saved as a 549 MB resume file; every leader the loop started the run on
# (one a minute, each promoted leader) died ~6 s later parsing it. A resume file past the cap is dropped unread, a
# comparison that large is not saved, a marker whose process keeps dying is refused, and the loop outlives a bad tick.

def test_no_crash_loop_a_resume_file_past_the_cap_is_dropped_unread(sq, monkeypatch, tmp_path):
    big = {"marker": "1|B1|E1", "acc": {"flags": [], "probes": [], "counted": {}, "pad": "x" * 4000}, "packs": []}
    (tmp_path / pr._COMPARED_FILE).write_text(json.dumps(big), encoding="ascii")
    (tmp_path / pr._PROGRESS_FILE).write_text(json.dumps({"marker": "1|B1|E1", "pad": "y" * 4000}), encoding="ascii")
    monkeypatch.setenv("PACK_RECONCILE_RESUME_MAX_MB", "1")
    compared, _arb = pr._load_progress("1|B1|E1")
    assert compared is not None, "under the cap: resumed"
    read = []
    real = pr._read_json
    monkeypatch.setattr(pr, "_read_json",                     # a file still there when read is a parse
                        lambda name: (read.append(name) if os.path.exists(pr._data(name)) else None) or real(name))
    monkeypatch.setenv("PACK_RECONCILE_RESUME_MAX_MB", "0.001")            # ~1 KB: both files are past it
    assert pr._load_progress("1|B1|E1") == (None, None)
    assert pr._COMPARED_FILE not in read and pr._PROGRESS_FILE not in read, "never parsed"
    assert not (tmp_path / pr._COMPARED_FILE).exists() and not (tmp_path / pr._PROGRESS_FILE).exists()


def test_no_crash_loop_a_comparison_past_RESUME_MAX_FLAGS_is_not_saved(sq, r2, monkeypatch, tmp_path):
    monkeypatch.setenv("PACK_RECONCILE", "dry")
    old, new = _worlds()
    _load(sq, new)
    _publish_packs(old, r2)
    get, put = _io(r2)
    assert pr.run(get=get, put=put, marker="dry|B1|E1")["flagged"] > 0
    assert (tmp_path / pr._COMPARED_FILE).exists(), "a small comparison is kept for a resume"
    monkeypatch.setattr(pr, "RESUME_MAX_FLAGS", 0)
    assert pr.run(get=get, put=put, marker="dry|B1|E2")["flagged"] > 0
    assert not (tmp_path / pr._COMPARED_FILE).exists(), "too large to parse again: not saved"


def test_no_crash_loop_a_marker_whose_process_keeps_dying_is_refused(sq, monkeypatch, tmp_path, caplog):
    with caplog.at_level(logging.ERROR, logger="api.services.pack_reconcile"):
        got = [pr._crash_looped("1|B1|E1") for _ in range(pr.FAST_DEATHS_MAX + 2)]
    assert got == [False] * pr.FAST_DEATHS_MAX + [True, True], "each start found the last one never returned"
    assert sum("NOT started again" in r.getMessage() for r in caplog.records) == 1
    assert pr._crash_looped("1|B2|E1") is False, "the next pair of builds: tried again"
    old = json.loads((tmp_path / pr._STARTS_FILE).read_text())
    (tmp_path / pr._STARTS_FILE).write_text(json.dumps(dict(old, at=old["at"] - pr.FAST_DEATH_S - 1, fast=2)))
    assert pr._crash_looped("1|B2|E1") is False, "a start long after the last (a deploy) is no crash"
    assert json.loads((tmp_path / pr._STARTS_FILE).read_text())["fast"] == 0


def test_no_crash_loop_a_run_that_returns_clears_its_start(sq, r2, monkeypatch, tmp_path):
    from api.services import bars_api_roles
    old, new = _worlds()
    _load(sq, new)
    _publish_packs(old, r2)
    get, put = _io(r2)
    sat = datetime(2026, 12, 12, 10, 0, tzinfo=ET)
    monkeypatch.setattr(bars_api_roles, "is_follower", lambda: False)
    monkeypatch.setenv("PACK_RECONCILE", "dry")
    for build in ("B1", "B2", "B3", "B4", "B5"):                  # more runs than FAST_DEATHS_MAX, each one returns
        _publish_packs(old, r2, build=build)
        assert pr.step(sat, get=get, put=put, background=False, clock=lambda: sat) == f"dry|{build}|E1"
        assert not (tmp_path / pr._STARTS_FILE).exists(), "the process lived through the run"


def test_no_crash_loop_the_loop_outlives_a_tick_that_raises(monkeypatch):
    class _Enough(BaseException):
        pass
    calls = []

    def bad_step():
        calls.append(1)
        if len(calls) == 1:
            raise RuntimeError("a tick that raises")
        raise _Enough
    monkeypatch.setattr(pr, "LOOP_S", 0)
    monkeypatch.setattr(pr, "step", bad_step)
    with pytest.raises(_Enough):
        pr._loop()
    assert len(calls) == 2


# ── FLAG CAP (2026-12-18): a comparison never holds more flags than PACK_RECONCILE_MAX_FLAGS ────────────────────────────

def test_flag_cap_no_flag_past_it_is_held_and_it_stops_with_an_error(sq, r2, monkeypatch, tmp_path, caplog):
    monkeypatch.setenv("PACK_RECONCILE", "dry")
    old, new = _worlds()
    _load(sq, new)
    _publish_packs(old, r2)
    get, put = _io(r2)
    with caplog.at_level(logging.WARNING, logger="api.services.pack_reconcile"):
        full = pr.run(get=get, put=put)
    assert full["flagged"] > 1 and not any(p.get("cut") for p in full["packs"])
    assert not (tmp_path / pr._ROTATE_FILE).exists()
    line = next(r.getMessage() for r in caplog.records if r.getMessage().startswith("[pack-reconcile] flags of "))
    assert f": {full['flagged']} | by kind " in line and "| by pack " in line and "sessions" in line
    caplog.clear()
    monkeypatch.setenv("PACK_RECONCILE_MAX_FLAGS", "1")
    with caplog.at_level(logging.WARNING, logger="api.services.pack_reconcile"):
        st = pr.run(get=get, put=put)
    assert st["flagged"] == 1 and st["stopped"] == "flags", "one flag held, never more"
    cut = [p for p in st["packs"] if p.get("cut") == "flags"]
    assert cut and json.loads((tmp_path / pr._ROTATE_FILE).read_text())["start"] == f"{cut[0]['pack']}:{cut[0]['tf']}"
    assert any(r.levelno == logging.ERROR and "FLAG CAP" in r.getMessage() for r in caplog.records)


def test_flag_cap_the_next_run_starts_where_the_last_one_stopped(sq, r2, monkeypatch, tmp_path):
    monkeypatch.setenv("PACK_RECONCILE", "dry")
    old, new = _worlds()
    _load(sq, new)
    _publish_packs(old, r2)
    get, put = _io(r2)
    keys = [f"{p['pack']}:{p['tf']}" for p in pr.run(get=get, put=put)["packs"]]
    assert len(keys) > 2
    (tmp_path / pr._ROTATE_FILE).write_text(json.dumps({"start": keys[2]}), encoding="ascii")
    again = [f"{p['pack']}:{p['tf']}" for p in pr.run(get=get, put=put)["packs"]]
    assert again == keys[2:] + keys[:2]
    assert not (tmp_path / pr._ROTATE_FILE).exists(), "nothing cut: the next run starts from the top"


def test_flag_cap_a_pack_keeps_no_missing_or_absent_bar_past_its_room(sq, r2, monkeypatch):
    monkeypatch.setenv("PACK_RECONCILE", "dry")
    monkeypatch.setenv("PACK_RECONCILE_MISSING", "1")
    old, new = _worlds()
    old["DIA"][MON] = [b for b in old["DIA"][MON] if b["t"] not in (DIA_T + 300, DIA_T + 600)]
    _load(sq, new)
    _publish_packs(old, r2)
    get, put = _io(r2)
    main, eth = pr._manifests(get)
    entry = next(e for label, tf, e in pr.pack_entries(main, eth) if label == "main" and tf == "5")
    data = pr._pack_bytes(get, entry)
    free = {"flags": [], "probes": [], "counted": {}}
    st0 = pr.compare_pack(data, "main", "5", free)
    assert st0.get("missing", 0) >= 1, "the pack lacks bars bars-api stores"
    for room in (0, 1):
        out = {"flags": [], "probes": [], "counted": {}}
        st = pr.compare_pack(data, "main", "5", out, room=room)
        assert len(out["flags"]) <= room and st["capped"] > 0 and st["cut"] == "flags"


def _eq_heavy(sq, r2, monkeypatch):
    """The tiny world, bars-api's EQ twelve RTH bars 5,000 shares over the packs' (every pack flags more than one bar,
    eth-ext 60 holds ORCL only): (get, put, the pack keys in run order, the flags each holds uncapped)."""
    monkeypatch.setenv("PACK_RECONCILE", "dry")
    old, new = _worlds()
    for i in range(12):
        new["EQ"][MON] = _bump(new["EQ"][MON], _ts(MON, 10, 0) + i * 900, 5_000)
    _load(sq, new)
    _publish_packs(old, r2, eth_ext=("ORCL",))
    get, put = _io(r2)
    full = pr.run(get=get, put=put)
    return get, put, [f"{p['pack']}:{p['tf']}" for p in full["packs"]], Counter(
        f"{f['pack']}:{f['tf']}" for f in _file()["flags"])


def test_flag_cap_a_fair_share_the_last_pack_is_compared_when_the_first_would_fill_the_cap(sq, r2, monkeypatch,
                                                                                           caplog):
    """(2026-12-19, A FAIR SHARE) run 1|20261219T0241Z: the first packs filled the cap and eth-ext 30 / 60 / 1 were
    never compared. With a cap the first pack alone would fill, each pack holds its share and the LAST pack is still
    compared (its flags held); the run holds no more than the cap; a pack that filled its share says so (ERROR)."""
    get, put, keys, held = _eq_heavy(sq, r2, monkeypatch)
    cap = len(keys)                                      # one flag a pack
    assert held[keys[0]] > cap and held[keys[-1]] >= 1, (held, keys)   # the first pack alone would fill the cap
    monkeypatch.setenv("PACK_RECONCILE_MAX_FLAGS", str(cap))
    with caplog.at_level(logging.WARNING, logger="api.services.pack_reconcile"):
        st = pr.run(get=get, put=put)
    last = st["packs"][-1]
    assert f"{last['pack']}:{last['tf']}" == keys[-1] and last.get("compared") is not False and last["share"] >= 1
    held = Counter(f"{f['pack']}:{f['tf']}" for f in _file()["flags"])
    assert held[keys[-1]] >= 1, held
    assert st["flagged"] <= cap and held[keys[0]] < cap, held
    assert st["packs"][0]["cut"] == "flags" and st["packs"][0]["share"] < cap
    assert any(r.levelno == logging.ERROR and "FLAG CAP" in r.getMessage() and f"{keys[0]} held its share" in
               r.getMessage() for r in caplog.records)


def test_flag_cap_an_unreadable_packs_share_rolls_forward(sq, r2, monkeypatch):
    """(A FAIR SHARE) a pack that cannot be read holds nothing: its share goes to the packs after it, so the run still
    holds the whole cap (every pack here has more flags than its share)."""
    get, put, keys, held = _eq_heavy(sq, r2, monkeypatch)
    cap = len(keys)
    assert all(held[k] >= 2 for k in keys[:-1]) and keys[1] == "main:15", (held, keys)
    del r2[json.loads(r2[pr.MAIN_MANIFEST])["tfs"]["15"]["key"]]
    monkeypatch.setenv("PACK_RECONCILE_MAX_FLAGS", str(cap))
    st = pr.run(get=get, put=put)
    assert st["packs"][1].get("error") == "unreadable"
    assert [p.get("share") for p in st["packs"]] == [1, None, 2, 1, 1, 1], st["packs"]
    assert st["flagged"] == cap
