"""The published device packs meet bars-api's store (2026-12-11, api/services/pack_reconcile.py; PACK_RECONCILE 0 | dry | 1).

#4851's ABBA found closed bars days old whose volume the device pack holds short of /api/bars (DIA 60m 12-07 09:30 ET
+4,500, ORCL 60m 12-08 07:30 +450,000, ...): bars-api corrected them after the worker read their session. bars-api
compares the packs devices hold with its own store and publishes only the differences; the worker applies them with the
settle share's guard. A real bars.db for each side; the packs are real packs (ffseed_format.PackBuilder).
"""
from __future__ import annotations

import gzip
import hashlib
import json
import logging
from datetime import datetime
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


def _fives(d, seed=0):
    out, t, stop, i = [], _ts(d, 4, 0), _ts(d, 20, 0), 0
    while t < stop:
        p = 40.0 + ((i * 7 + seed) % 11) * 0.01
        out.append({"t": t, "o": p, "h": round(p + 0.05, 2), "l": round(p - 0.05, 2), "c": round(p + 0.01, 2),
                    "v": 1000 + i + seed})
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


@pytest.fixture
def sq(tmp_path, monkeypatch):
    from api.services import bars_sqlite as sq
    monkeypatch.setattr(sq, "_DB_PATH", str(tmp_path / "bars-api.db"))
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setenv("PACK_RECONCILE_PROBE", "")
    monkeypatch.delenv("PACK_RECONCILE_MAX_ROWS", raising=False)
    monkeypatch.delenv("PACK_RECONCILE_COUNT_TFS", raising=False)
    monkeypatch.setenv("PACK_RECONCILE_BREAKER_PCT", "50")   # the tiny world's 60m packs hold 42 bars (its own test: 5)
    sq.bump_db_epoch()
    sq.init_db()
    return sq


def _worker_db(sq, tmp_path, monkeypatch):
    monkeypatch.setattr(sq, "_DB_PATH", str(tmp_path / "worker.db"))
    sq.bump_db_epoch()
    sq.init_db()


def _row(sq, sym, tf, t):
    return next((r for r in sq.get_bars_since(sym, tf, t - 1) if int(r[0]) == t), None)


#: The worker's copy (the packs) and bars-api's: DIA lacks a 4,500 block at 12-07 09:30 and a 1,760,001 one at 12-04
#: 10:30; ORCL lacks 450,000 at 12-08 08:00 (pre-market); BAS is on another basis (+1%: never flagged); EQ agrees.
DIA_T, DIA_T2, ORCL_T = _ts(MON, 9, 30), _ts(FRI, 10, 30), _ts(TUE, 8, 0)
#: ONE differs by a single share at 12-07 10:00
ONE_T = _ts(MON, 10, 0)
#: bars-api's publish: Saturday 10:00 ET
PUBLISH = _ts((2026, 12, 12), 10, 0)


def _worlds():
    old = {"DIA": {d: _fives(d) for d in (FRI, MON)}, "ORCL": {TUE: _fives(TUE, 3)}, "BAS": {MON: _fives(MON, 5)},
           "EQ": {MON: _fives(MON, 7)}, "ONE": {MON: _fives(MON, 9)}}
    new = {s: {d: list(r) for d, r in days.items()} for s, days in old.items()}
    new["DIA"][MON] = _bump(new["DIA"][MON], DIA_T, 4_500)
    new["DIA"][FRI] = _bump(new["DIA"][FRI], DIA_T2, 1_760_001)
    new["ORCL"][TUE] = _bump(new["ORCL"][TUE], ORCL_T, 450_000)
    new["ONE"][MON] = _bump(new["ONE"][MON], ONE_T, 1)
    new["BAS"][MON] = [dict(b, o=round(b["o"] * 1.01, 4), h=round(b["h"] * 1.01, 4), l=round(b["l"] * 1.01, 4),
                            c=round(b["c"] * 1.01, 4), v=b["v"] + 9) for b in new["BAS"][MON]]
    return old, new


def _load(sq, world):
    for sym, days in world.items():
        _put(sq, sym, _series([b for d in sorted(days) for b in days[d]]))


def _publish_packs(world, r2, build="B1", eth_build="E1", one_min=None):
    """The packs devices hold: built from the WORKER's copy. Main / ext: regular hours; eth 60: the 15m resampled."""
    main = {"build": build, "asof": "2026-12-08", "tfs": {}, "ext": {}}
    eth = {"build": eth_build, "asof": "2026-12-08", "tfs": {}}
    series = {s: _series([b for d in sorted(days) for b in days[d]]) for s, days in world.items()}
    for tf in ("5", "15", "30", "60"):
        pb = fmt.PackBuilder(tf, asof="2026-12-08", build=build, depth=10_000)
        for s in sorted(series):
            pb.add_served(s, _rth(series[s][tf]))
        _blob(r2, main["tfs"], tf, f"ffseed/{build}/{tf}.ffs", pb.finish())
    pb = fmt.PackBuilder("60", asof="2026-12-08", build=eth_build, depth=10_000)
    for s in sorted(series):
        pb.add_served(s, bars_fetch._session_resample_hourly([dict(b) for b in series[s]["15"]], grid="eth"))
    _blob(r2, eth["tfs"], "60", f"ffseed/eth/{eth_build}/60.ffs", pb.finish())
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


def _published(sq, r2, monkeypatch, mode="dry", tweak=None, before=None, **kw):
    monkeypatch.setenv("PACK_RECONCILE", mode)
    old, new = _worlds()
    if tweak:
        tweak(old, new)
    _load(sq, new)                                       # bars-api's store
    if before:
        before(sq)
    _publish_packs(old, r2, **kw)                        # the worker's packs
    get, put = _io(r2)
    st = pr.run(get=get, put=put, now=float(PUBLISH))
    idx = json.loads(r2[pr.INDEX_KEY])
    return st, json.loads(gzip.decompress(r2[idx["key"]])), old, new


# ── bars-api ──────────────────────────────────────────────────────────────────────────────────────────────────────────

def test_off_by_default_nothing_is_read_or_published(sq, r2, monkeypatch):
    monkeypatch.delenv("PACK_RECONCILE", raising=False)
    asked = []
    assert pr.mode() == "0"
    assert pr.run(get=lambda k: asked.append(k), put=lambda *a: asked.append(a)) is None and asked == []


def test_a_one_share_difference_is_flagged_another_basis_never(sq, r2, monkeypatch):
    """DIA's +4,500 is 1.97% of its bar: under the settle's 2% `_material`. Any share counts here."""
    st, obj, _old, new = _published(sq, r2, monkeypatch)
    flags = json.loads((sq_path(monkeypatch) / pr._PUBLISH_FILE).read_text())["flags"]
    got = {(f["sym"], f["pack"], f["tf"], f["t"], f["dv"]) for f in flags if f["sym"] != "ONE"}
    one = {(f["pack"], f["tf"], f["t"], f["dv"]) for f in flags if f["sym"] == "ONE"}
    assert one == {("main", tf, bars_fetch._derived_bucket_start(tf, ONE_T) if tf != "5" else ONE_T, 1)
                   for tf in ("5", "15", "30", "60")} | {("eth", "60", ONE_T, 1)}, "ONE share is a difference"
    eth_dia, eth_orcl = (bars_fetch.bucket_60_et_unix_seconds(t, grid="eth") for t in (DIA_T, ORCL_T))
    assert got == {("DIA", "main", tf, bars_fetch._derived_bucket_start(tf, DIA_T) if tf != "5" else DIA_T, 4_500)
                   for tf in ("5", "15", "30", "60")} | {
                  ("DIA", "main", tf, bars_fetch._derived_bucket_start(tf, DIA_T2) if tf != "5" else DIA_T2, 1_760_001)
                  for tf in ("5", "15", "30", "60")} | {
                  ("DIA", "eth", "60", eth_dia, 4_500),
                  ("DIA", "eth", "60", bars_fetch.bucket_60_et_unix_seconds(DIA_T2, grid="eth"), 1_760_001),
                  ("ORCL", "eth", "60", eth_orcl, 450_000)}
    assert set(obj["tickers"]) == {"DIA", "ORCL", "ONE"}, "BAS (another basis) and EQ (equal) travel nowhere"
    basis = {p["tf"]: p["basis"] for p in st["packs"] if p["pack"] == "main"}
    assert all(n > 0 for n in basis.values()) and st["flagged"] == len(flags) == 16
    assert st["uploaded"] and st["bytes_gz"] < st["bytes_raw"] and st["capped"] == 0


def sq_path(monkeypatch):
    import os
    from pathlib import Path
    return Path(os.environ["DATA_DIR"])


def test_the_object_carries_the_stored_rows_of_the_span_and_the_buckets_holding_them(sq, r2, monkeypatch):
    _st, obj, _old, new = _published(sq, r2, monkeypatch)
    orcl = obj["tickers"]["ORCL"]["rows"]
    hour = bars_fetch.bucket_60_et_unix_seconds(ORCL_T, grid="eth")
    assert [r[0] for r in orcl["5"]] == list(range(hour, hour + 3600, 300)), "every 5m of the extended hour"
    assert [r[0] for r in orcl["15"]] == list(range(hour, hour + 3600, 900))
    assert [r[0] for r in orcl["30"]] == [hour, hour + 1800]
    assert [r[0] for r in orcl["60"]] == sorted({bars_fetch._derived_bucket_start("60", t)
                                                 for t in range(hour, hour + 3600, 900)})
    v = {tf: next(r[5] for r in orcl[tf] if r[0] == bars_fetch._derived_bucket_start(tf, ORCL_T)) for tf in ("15", "30")}
    assert next(r[5] for r in orcl["5"] if r[0] == ORCL_T) == next(b["v"] for b in new["ORCL"][TUE] if b["t"] == ORCL_T)
    assert all(x >= 450_000 for x in v.values()), "bars-api's stored rows, the block in"
    assert obj["write_at"] == PUBLISH and obj["mode"] == "dry", "the publish instant (the seal), the run's mode"
    assert all(len(r) == 7 and r[6] is None for rs in orcl.values() for r in rs), "no settle record: no read instant"


def test_the_cap_keeps_the_largest_changes_first(sq, r2, monkeypatch):
    """DIA 12-04 10:30 (+1,760,001: its extended hour and its 10:30-11:30 bar) takes 29 keys; ORCL's hour (19) and
    DIA 12-07 09:30 (4 at least) no longer fit under 30."""
    monkeypatch.setenv("PACK_RECONCILE_MAX_ROWS", "30")
    st, obj, _old, _new = _published(sq, r2, monkeypatch)
    assert st["keys"] == 29 and st["capped"] == 11
    dia = obj["tickers"]["DIA"]["rows"]["5"]
    assert any(r[0] == DIA_T2 for r in dia), "1,760,001 is in"
    assert not any(r[0] == DIA_T for r in dia) and "ORCL" not in obj["tickers"], "the smaller changes left out"
    assert pr.MAX_ROWS_DEFAULT == 250_000


def test_the_one_minute_pack_is_counted_never_published(sq, r2, monkeypatch):
    monkeypatch.setenv("PACK_RECONCILE", "dry")
    old, new = _worlds()
    _load(sq, new)
    ones = [{"t": DIA_T + 60 * i, "o": 40, "h": 40.1, "l": 39.9, "c": 40, "v": 800} for i in range(4)]
    sq.put_bars("DIA", "1", [dict(ones[0], v=900)] + ones[1:])            # one of four differs: under the breaker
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
    facts = json.loads((sq_path(monkeypatch) / pr._PUBLISH_FILE).read_text())["probes"]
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
    monkeypatch.setattr(bars_api_roles, "is_follower", lambda: False)
    monkeypatch.delenv("PACK_RECONCILE", raising=False)
    assert pr.step(sat, get=get, put=put, background=False, clock=lambda: sat) is None, "off"
    monkeypatch.setenv("PACK_RECONCILE", "dry")
    assert pr.step(fri_noon, get=get, put=put, background=False, clock=lambda: sat) is None, "a trading day's session: never"
    monkeypatch.setattr(bars_api_roles, "is_follower", lambda: True)
    assert pr.step(sat, get=get, put=put, background=False, clock=lambda: sat) is None, "the leader only"
    monkeypatch.setattr(bars_api_roles, "is_follower", lambda: False)
    assert pr.step(sat, get=get, put=put, background=False, clock=lambda: sat) == "dry|B1|E1"
    assert pr.INDEX_KEY in r2
    assert pr.step(sat, get=get, put=put, background=False, clock=lambda: sat) is None, "the same builds: once"
    monkeypatch.setenv("PACK_RECONCILE", "1")
    assert pr.step(fri_late, get=get, put=put, background=False, clock=lambda: sat) == "1|B1|E1", "a new mode: again (after 21:30)"
    _publish_packs(old, r2, build="B2")
    assert pr.step(sat, get=get, put=put, background=False, clock=lambda: sat) == "1|B2|E1", "a new build: again"


# ── the worker ────────────────────────────────────────────────────────────────────────────────────────────────────────

def _worker(sq, r2, monkeypatch, tmp_path, mode="dry"):
    """bars-api's object, then the worker's own store: the old copy (the packs were built from it)."""
    st, obj, old, new = _published(sq, r2, monkeypatch, mode=mode)
    _worker_db(sq, tmp_path, monkeypatch)
    _load(sq, old)
    return obj, old, new


def _seal(sq, sym, tf, checked_at):
    """A provider read of the worker's after both sessions: sealed through 12-08's end, at `checked_at`."""
    sq.record_sealed(sym, tf, float(_ts(TUE, 20, 0)), float(_ts(FRI, 4, 0) - 1), float(checked_at))
    sq.flush_meta()
    assert sq.series_meta(sym, tf)["sealed_checked_at"] == float(checked_at), "the seal is in place (not vacuous)"


def test_the_worker_takes_bars_api_s_rows_over_a_newer_seal_of_its_own(sq, r2, monkeypatch, tmp_path):
    """⛔ THE SEAL. The worker's own reads seal its series; a row written at an instant OLDER than that seal is dropped
    by put_bars. The object's instant is bars-api's publish (after the worker's last read), so the rows land."""
    obj, _old, new = _worker(sq, r2, monkeypatch, tmp_path)
    for tf in ("5", "15", "30", "60"):
        _seal(sq, "DIA", tf, _ts((2026, 12, 11), 20, 5))  # Friday night's read: before the publish
    st = settle_share.apply_day(obj, write=True)
    assert st["sealed"] == 0 and st["rows"] > 0
    for t, dv in ((DIA_T, 4_500), (DIA_T2, 1_760_001)):
        want = next(b["v"] for d in (FRI, MON) for b in new["DIA"][d] if b["t"] == t)
        assert _row(sq, "DIA", "5", t)[5] == want
        for tf in ("15", "30", "60"):
            got = _row(sq, "DIA", tf, bars_fetch._derived_bucket_start(tf, t))[5]
            assert got == next(r[5] for r in obj["tickers"]["DIA"]["rows"][tf]
                               if r[0] == bars_fetch._derived_bucket_start(tf, t)), (tf, t)


def test_written_at_an_older_instant_the_seal_drops_every_row_and_the_dry_pass_says_so(sq, r2, monkeypatch, tmp_path):
    """The same object at an instant OLDER than the worker's seal (what a past settle's instant would be): `put_bars`
    drops every row, and the dry pass, which never writes, counts them `sealed` instead of listing them."""
    obj, old, _new = _worker(sq, r2, monkeypatch, tmp_path)
    for tf in ("5", "15", "30", "60"):
        _seal(sq, "DIA", tf, obj["write_at"] + 3600)     # a read of the worker's after the publish instant
    dry = settle_share.apply_day(obj, write=False)
    dia = [c for c in dry["changes"] if c["sym"] == "DIA"]
    assert dia == [] and dry["sealed"] == 8, "4 timeframes x 2 sessions would be dropped: counted, never listed"
    before = _row(sq, "DIA", "5", DIA_T)
    wet = settle_share.apply_day(obj, write=True)
    assert wet["sealed"] == 8 and _row(sq, "DIA", "5", DIA_T) == before
    # the count is put_bars' own rule: the same rows written directly are dropped too
    assert sq.put_bars("DIA", "5", [dict(b, v=b["v"] + 1) for b in old["DIA"][MON] if b["t"] == DIA_T],
                       checked_at=obj["write_at"]) == 0
    assert sq.sealed_drops("DIA", "5", [DIA_T], obj["write_at"]) == [DIA_T]
    assert sq.sealed_drops("DIA", "5", [DIA_T], obj["write_at"] + 7200) == []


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
    obj, _old, new = _worker(sq, r2, monkeypatch, tmp_path)
    st = settle_share.apply_day(obj, write=True)
    got = {(c["tf"], c["t"]) for c in st["changes"] if c["sym"] == "ORCL"}
    assert got == {("5", ORCL_T)} | {(tf, bars_fetch._derived_bucket_start(tf, ORCL_T)) for tf in ("15", "30", "60")}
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


# ── review of #4874 ───────────────────────────────────────────────────────────────────────────────────────────────────

def _ledger(tmp_path, asof, entries):
    """The worker's own record of its newest read of a session (`ffseed_intraday`'s ledger: [rev, first day, instant])."""
    (tmp_path / "ffseed_intraday_complete.json").write_text(json.dumps({"v": 1, "asof": asof, "tfs": entries}))


def _record(at, *keys):
    """bars-api's settle record (settle_share): it read these (ticker, 5m key) from the vendor at `at`."""
    def before(sq):
        c = sq._conn()
        c.execute(settle_share._DDL)
        c.executemany("INSERT INTO settle_replaced (ymd, ticker, tf, ts, at) VALUES (?, ?, '5', ?, ?)",
                      [(settle_share._et_ymd(t), s, t, at) for s, t in keys])
        c.commit()
    return before


def test_m1_a_worker_read_newer_than_bars_api_s_own_read_keeps_the_worker_s_row(sq, r2, monkeypatch, tmp_path):
    """bars-api's row of DIA 12-07 09:30 was READ at `read_at` (its settle's record); the worker read that session again
    after it (its ledger). Higher volume or not, the newer read wins: the worker keeps its own."""
    read_at = float(_ts(MON, 20, 40))
    _st, obj, old, _new = _published(sq, r2, monkeypatch, before=_record(read_at, ("DIA", DIA_T)))
    rows5 = {r[0]: r for r in obj["tickers"]["DIA"]["rows"]["5"]}
    assert rows5[DIA_T][6] == read_at and rows5[DIA_T2][6] is None, "each row carries bars-api's own read instant"
    assert next(r for r in obj["tickers"]["DIA"]["rows"]["60"] if r[0] == DIA_T)[6] == read_at, "a bucket: its rows'"
    _worker_db(sq, tmp_path, monkeypatch)
    _load(sq, old)
    _ledger(tmp_path, "2026-12-07", {"5": {"DIA": [1, "2026-12-07", read_at + 60]}})
    dry = settle_share.apply_day(obj, write=False)
    ch = {(c["tf"], c["t"]): c for c in dry["changes"] if c["sym"] == "DIA"}
    assert ("5", DIA_T) not in ch and dry["newer_read"] >= 1
    assert ch[("15", DIA_T)]["row_at"] == read_at and ch[("15", DIA_T)]["worker_read"] is None
    assert "worker_seal" in ch[("15", DIA_T)] and ch[("5", DIA_T2)]["row_at"] is None
    held = _row(sq, "DIA", "5", DIA_T)
    settle_share.apply_day(obj, write=True)
    assert _row(sq, "DIA", "5", DIA_T) == held, "the worker's newer read stays"


LOW_T = _ts(MON, 11, 0)


def _low(old, new):
    """LOW: the WORKER holds 500 shares more at 12-07 11:00 than bars-api (bars-api's row may be the stale one)."""
    old["LOW"] = {MON: _bump(_fives(MON, 11), LOW_T, 500)}
    new["LOW"] = {MON: _fives(MON, 11)}


def test_m1_a_lower_volume_needs_both_reads_to_prove_bars_api_the_newer(sq, r2, monkeypatch, tmp_path):
    st, obj, old, _new = _published(sq, r2, monkeypatch, tweak=_low)
    assert st["flagged_down"] == 5 and st["flagged_up"] == 16 and st["flagged_price"] == 0, "dry splits by sign"
    _worker_db(sq, tmp_path, monkeypatch)
    _load(sq, old)
    held = _row(sq, "LOW", "5", LOW_T)
    got = settle_share.apply_day(obj, write=True)
    assert got["unproven"] == 4 and _row(sq, "LOW", "5", LOW_T) == held, "no instant: a lower volume is never written"
    assert got["up"] > 0 and got["down"] == 0
    # bars-api's read is recorded AFTER the worker's own read of that session: now it is the newer read
    for rows in obj["tickers"]["LOW"]["rows"].values():
        for r in rows:
            r[6] = float(PUBLISH - 3600)
    _ledger(tmp_path, "2026-12-07", {tf: {"LOW": [1, "2026-12-07", float(PUBLISH - 7200)]} for tf in ("5", "15", "30", "60")})
    got = settle_share.apply_day(obj, write=True)
    assert got["down"] == 4 and _row(sq, "LOW", "5", LOW_T)[5] == held[5] - 500


def test_m2_the_breaker_publishes_nothing_of_a_pack_flagged_over_its_share(sq, r2, monkeypatch, caplog):
    monkeypatch.setenv("PACK_RECONCILE_BREAKER_PCT", "5")
    with caplog.at_level(logging.WARNING, logger="api.services.pack_reconcile"):
        st, _obj, _old, _new = _published(sq, r2, monkeypatch)
    assert st["breakers"] == ["main:60"], "3 of 42 bars (7%); every other pack under 5%"
    flags = json.loads((sq_path(monkeypatch) / pr._PUBLISH_FILE).read_text())["flags"]
    assert not any(f["pack"] == "main" and f["tf"] == "60" for f in flags)
    assert any(f["pack"] == "main" and f["tf"] == "5" for f in flags)
    assert any(r.levelno == logging.ERROR and "BREAKER main 60m" in r.getMessage() for r in caplog.records)
    assert pr.BREAKER_PCT_DEFAULT == 5.0


def test_m2_nothing_more_is_looked_at_once_the_cap_is_reached_or_the_deadline_passed(sq, r2, monkeypatch):
    _published(sq, r2, monkeypatch)
    flags = json.loads((sq_path(monkeypatch) / pr._PUBLISH_FILE).read_text())["flags"]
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
    got = json.loads((sq_path(monkeypatch) / pr._PUBLISH_FILE).read_text())
    assert [f["dv"] for f in got["flags"]] == [1_760_001, 1_760_001] and got["flags_total"] == 16
    assert pr.PUBLISH_FILE_FLAGS == 2 and got["stats"]["flagged"] == 16


def test_l1_a_short_extended_hour_and_a_bucket_missing_base_rows_never_travel(sq, r2, monkeypatch):
    def before(sq):
        c = sq._conn()
        c.execute("DELETE FROM ohlcv WHERE ticker='ORCL' AND tf='15' AND ts=?", (ORCL_T + 900,))
        c.execute("DELETE FROM ohlcv WHERE ticker='DIA' AND tf='15' AND ts=?", (_ts(MON, 10, 15),))
        c.commit()
    st, obj, _old, _new = _published(sq, r2, monkeypatch, before=before)
    eth = next(p for p in st["packs"] if p["pack"] == "eth" and p["tf"] == "60")
    assert eth["eth_partial"] == 2, "ORCL 08:00 and DIA 12-07 10:00: three quarters of four"
    assert "ORCL" not in obj["tickers"]
    dia = obj["tickers"]["DIA"]["rows"]
    assert DIA_T not in [r[0] for r in dia["60"]], "its 10:15 15m is missing at bars-api: the 60m is not sent"
    assert DIA_T2 in [r[0] for r in dia["60"]] and DIA_T in [r[0] for r in dia["5"]]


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
    _published(sq, r2, monkeypatch)
    flags = [f for f in json.loads((sq_path(monkeypatch) / pr._PUBLISH_FILE).read_text())["flags"]
             if f["pack"] == "main" and f["tf"] == "5" and f["sym"] == "DIA"]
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
