"""The EXT packs (zero-network E, api/services/ffseed.py `ext_universe`) and the read-only cost measurement
(api/services/ffseed_measure.py).

Devices keep downloading the cap-universe packs (`tfs`); with FFSEED_EXT=1 the build also writes, per timeframe, a
pack of the barspack symbols NO device pack holds (`ext`), which only the edge's per-symbol piece route reads.
"""
from __future__ import annotations

from datetime import date, datetime
from zoneinfo import ZoneInfo

import pytest

from api.services import ffseed
from api.services import ffseed_format as fmt


def _fake_read(table):
    def read(sym, tf, count):
        rows = table.get((sym, tf), [])
        return rows[-count:], len(rows[-count:])
    return read


def _days(asof, n=60):
    out, d = [], asof
    while len(out) < n:
        if ffseed.is_trading_day(d):
            out.append(d)
        d = date.fromordinal(d.toordinal() - 1)
    return sorted(out)


ASOF = date(2026, 11, 18)
NOW = datetime(2026, 11, 19, 1, 31, tzinfo=ZoneInfo("UTC"))


def _table(syms):
    days = _days(ASOF)
    return {(s, "D"): [{"t": d.isoformat(), "o": 10.0, "h": 11.0, "l": 9.5, "c": 10.5, "v": 7} for d in days] for s in syms}


def test_ext_is_OFF_by_default_and_the_manifest_is_unchanged(monkeypatch):
    monkeypatch.delenv("FFSEED_EXT", raising=False)
    assert ffseed.ext_universe(["AAA"]) == []
    built = ffseed.build(tfs=["D"], symbols=["AAA", "BBB"], asof=ASOF, read=_fake_read(_table(["AAA", "BBB"])),
                         now=NOW, min_symbols=1)
    assert "ext" not in built["manifest"] and "ext" not in built["manifest"]["universe"]
    assert list(built["packs"]) == ["D"]


def test_ext_universe_is_barspack_MINUS_the_device_packs(monkeypatch):
    monkeypatch.setenv("FFSEED_EXT", "1")
    import api.services.barspack as bp
    monkeypatch.setattr(bp, "_universe", lambda: ["AAA", "ccc", "BBB", "SMALL1", "SMALL2", ""])
    # the LISTING's half alone: the store's half is tests/test_ffseed_stored_norows.py's. Unpinned, this read the shared
    # test store, where another file's rows (test_bars_coverage.py's TCOVA) joined the answer.
    monkeypatch.setattr(ffseed, "stored_symbols", lambda keys=None: [])
    assert ffseed.ext_universe(["AAA", "BBB"]) == ["CCC", "SMALL1", "SMALL2"]
    monkeypatch.setattr(ffseed, "universe", lambda: ["AAA", "BBB"])
    assert ffseed.fill_universe() == ["AAA", "BBB", "CCC", "SMALL1", "SMALL2"]


def test_a_build_writes_an_EXT_pack_beside_each_fit_main_pack(monkeypatch):
    built = ffseed.build(tfs=["D"], symbols=["AAA", "BBB"], ext_symbols=["SMALL1", "SMALL2", "NONE"], asof=ASOF,
                         read=_fake_read(_table(["AAA", "BBB", "SMALL1", "SMALL2"])), now=NOW, min_symbols=1)
    m = built["manifest"]
    assert set(m["tfs"]) == {"D"} and set(m["ext"]) == {"D"}
    e = m["ext"]["D"]
    assert e["key"] == f"ffseed/{m['build']}/ext/D.ffs" and e["url"] == f"/api/seed/v1/{m['build']}/ext/D.ffs"
    assert e["symbols"] == 2 and e["skipped"]["no_bars"] == 1
    main_tr = fmt.read_trailer(built["packs"]["D"])
    ext_tr = fmt.read_trailer(built["packs"]["ext/D"])
    assert set(main_tr["symbols"]) == {"AAA", "BBB"}                 # devices download exactly what they did
    assert set(ext_tr["symbols"]) == {"SMALL1", "SMALL2"}
    assert ext_tr["build"] == m["build"] and ext_tr["tf"] == "D"
    assert m["universe"]["ext"] == 3


def test_no_ext_pack_beside_a_REFUSED_main_pack_and_none_when_empty():
    # the main D pack under its floor raises (as before); an ext with no packable symbol writes nothing
    with pytest.raises(ffseed.SeedBuildError):
        ffseed.build(tfs=["D"], symbols=["AAA"], ext_symbols=["SMALL1"], asof=ASOF,
                     read=_fake_read(_table(["AAA", "SMALL1"])), now=NOW, min_symbols=2)
    built = ffseed.build(tfs=["D"], symbols=["AAA"], ext_symbols=["NONE"], asof=ASOF,
                         read=_fake_read(_table(["AAA"])), now=NOW, min_symbols=1)
    assert "ext" not in built["manifest"] and "ext/D" not in built["packs"]


def test_publish_uploads_the_ext_pack_under_its_own_key_BEFORE_the_manifest(monkeypatch):
    from api.services import data_sync
    puts = []
    monkeypatch.setattr(data_sync, "credentials_ok", lambda: True)
    monkeypatch.setattr(data_sync, "put_bytes", lambda k, b, ct: puts.append(k) or True)
    monkeypatch.setattr(ffseed, "prune", lambda *a: [])
    built = ffseed.build(tfs=["D"], symbols=["AAA"], ext_symbols=["SMALL1"], asof=ASOF,
                         read=_fake_read(_table(["AAA", "SMALL1"])), now=NOW, min_symbols=1)
    m = ffseed.publish(built)
    assert puts == [m["tfs"]["D"]["key"], m["ext"]["D"]["key"], "ffseed/latest.json"]


def test_build_and_publish_uploads_the_ext_pack_too(monkeypatch):
    from api.services import data_sync
    puts = []
    monkeypatch.setattr(data_sync, "credentials_ok", lambda: True)
    monkeypatch.setattr(data_sync, "put_bytes", lambda k, b, ct: puts.append(k) or True)
    monkeypatch.setattr(data_sync, "get_bytes", lambda k: None)
    monkeypatch.setattr(ffseed, "prune", lambda *a: [])
    monkeypatch.setattr(ffseed, "_cache_pack", lambda *a: None)
    monkeypatch.setattr(ffseed, "_prune_cache", lambda *a: None)
    monkeypatch.setattr(ffseed, "_write_delta_base", lambda *a: None)
    m = ffseed.build_and_publish(tfs=["D"], symbols=["AAA"], ext_symbols=["SMALL1"], asof=ASOF,
                                 read=_fake_read(_table(["AAA", "SMALL1"])), min_symbols=1,
                                 splits=lambda a, s: None)
    assert m["ext"]["D"]["key"] in puts and puts[-1] == "ffseed/latest.json"
    assert puts.index(m["ext"]["D"]["key"]) < puts.index("ffseed/latest.json")


def test_the_absent_list_is_scoped_to_the_builds_universe_ext_symbols_included(monkeypatch, tmp_path):
    """(2026-12-06) `absent` names a symbol only inside the universe THIS build packs from: an ext symbol when the
    build has ext symbols, never one outside both, and never one an ext pack holds at one of the claim's timeframes
    (one the ext DAILY pack alone holds stays listed)."""
    from api.services import ffseed_intraday
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.delenv("FFSEED_ABSENT", raising=False)
    monkeypatch.setenv("FFSEED_INTRADAY_DEPTH_DAYS_5", "20")
    monkeypatch.setenv("FFSEED_INTRADAY_DEPTH_DAYS_15", "40")
    monkeypatch.setattr(ffseed_intraday, "_stored_last_ts", lambda sym, tf: None)
    monkeypatch.setattr(ffseed_intraday, "serve_reach_days", lambda tf: 1)   # a reach inside the windows above
    whole = ["2026-10-01", ASOF.isoformat()]
    names = ("AAA", "SMALL1", "SMALL2", "XGONE", "MGONE", "ELSEWHERE")
    ffseed_intraday.save_absent({tf: {s: whole for s in names} for tf in ("5", "15")})
    et = ZoneInfo("America/New_York")
    five = [{"t": int(datetime(ASOF.year, ASOF.month, ASOF.day, m // 60, m % 60, tzinfo=et).timestamp()),
             "o": 10.0, "h": 10.5, "l": 9.5, "c": 10.25, "v": 7} for m in range(4 * 60, 20 * 60, 5)]
    table = _table(["AAA", "SMALL1", "SMALL2"])
    table[("AAA", "5")] = table[("SMALL1", "5")] = five
    kw = dict(tfs=["5", "D"], symbols=["AAA", "MGONE"], asof=ASOF, read=_fake_read(table), now=NOW, min_symbols=1,
              complete=lambda sym, tf: True)
    with_ext = ffseed.build(ext_symbols=["SMALL1", "SMALL2", "XGONE"], **kw)["manifest"]
    assert set(with_ext["ext"]) == {"5", "D"}
    assert with_ext["ext"]["5"]["symbols"] == 1 and with_ext["ext"]["D"]["symbols"] == 2
    # SMALL1 is in the ext 5m pack and AAA in the main one; SMALL2 is in the ext daily pack alone, and stays
    assert with_ext["absent"]["symbols"] == ["MGONE", "SMALL2", "XGONE"]
    without = ffseed.build(ext_symbols=[], **kw)["manifest"]
    assert without["absent"]["symbols"] == ["MGONE"]                 # no ext universe: its symbols are not this build's


def test_the_fill_passes_cover_the_ext_symbols(monkeypatch):
    """ffseed_onemin and ffseed_intraday default to `fill_universe` (device + ext), so an ext symbol's intraday
    window is proven complete exactly like a cap symbol's before it can be packed."""
    import inspect
    from api.services import ffseed_intraday, ffseed_onemin
    assert "ffseed.fill_universe()" in inspect.getsource(ffseed_onemin.backfill)
    assert "ffseed.fill_universe()" in inspect.getsource(ffseed_intraday.complete_session)
    assert "ffseed.universe()" not in inspect.getsource(ffseed_onemin.backfill)


def test_the_device_engine_reads_ext_packs_MAIN_FIRST():
    """(2026-12-05, owner ruling: every published symbol on the device) the engine downloads the ext packs too, and
    only AFTER every main file: `SLOTS` is the main files then the ext slots, and an ext entry is read from the
    manifest only for an ext slot whose timeframe the manifest also names in `tfs`. (Before: the engine never read
    `ext`; an ext symbol came from the edge one piece at a time, a network round trip on every first visit.)"""
    import pathlib
    import re
    root = pathlib.Path(__file__).resolve().parents[1] / "app" / "src" / "data" / "deviceStore"
    code = lambda p: chr(10).join(line for line in p.read_text(encoding="utf-8").splitlines() if not line.lstrip().startswith(("//", "*", "/*")))
    tfs, eng = code(root / "tfs.js"), code(root / "engine.js")
    assert "export const SLOTS = Object.freeze([...FILE_TFS, ...EXT_SLOTS])" in tfs
    assert "manifest?.ext?.[tfOfSlot(" in eng and "manifest?.tfs?.[" in eng
    # every read of the manifest's ext is keyed by an ext slot's timeframe, never a bare name. (2026-12-13) The one
    # exception is the EXTENDED-HOURS manifest's ext (#5184, ingestEth): keyed by an ETH timeframe, beside its y slot.
    by_slot = len(re.findall(r"manifest\?\.ext\?\.\[tfOfSlot\(", eng))
    by_eth = len(re.findall(r"const slot = ethExtSlot\(tf\)\s*\n\s*const e = manifest\?\.ext\?\.\[tf\]", eng))
    assert by_slot >= 2 and by_eth == 1
    assert len(re.findall(r"manifest\?\.ext\b", eng)) == by_slot + by_eth


# ── the measurement: read-only by construction ────────────────────────────────────────────────────────────────

def test_the_measurement_never_writes_fetches_or_uploads(monkeypatch):
    from api.services import ffseed_intraday, ffseed_measure, ffseed_onemin, data_sync

    def boom(*a, **k):
        raise AssertionError("the measurement must not write, fetch or upload")
    for mod, names in ((ffseed_onemin, ("_fetch", "_store", "save_ledger", "backfill")),
                       (ffseed_intraday, ("_fetch", "_store", "_derive", "save_ledger", "complete_session")),
                       (data_sync, ("put_bytes",)), (ffseed, ("publish", "build_and_publish", "_upload_pack"))):
        for n in names:
            monkeypatch.setattr(mod, n, boom)
    asof = ASOF
    need_1m = ffseed_onemin.last_rth_minute_ts(asof)
    stored_1m = {"E1": need_1m, "E2": None, "E3": need_1m - 86400}
    last_bucket = {tf: ffseed.last_rth_bucket_ts(tf, asof) for tf in ("5", "15")}
    stored_i = {("E1", "5"): last_bucket["5"], ("E2", "5"): None, ("E3", "5"): last_bucket["5"] - 600,
                ("E1", "15"): last_bucket["15"], ("E2", "15"): last_bucket["15"], ("E3", "15"): None}
    built = []

    def fake_build(tf, syms, a, bid, complete=None):
        built.append((tf, list(syms)))
        return b"x" * (100 * len(syms)), {"symbols": len(syms)}
    out = ffseed_measure.run(asof, main=["M1", "M2"], ext=["E1", "E2", "E3", "E4"], tfs=["D"], sample=10,
                             onemin_last_ts=lambda s: stored_1m.get(s),
                             intraday_last_ts=lambda s, tf: stored_i.get((s, tf)),
                             has_daily=lambda s: s != "E4", build_tf=fake_build)
    assert out["universe"] == {"main": 2, "ext": 4, "ext_in_store": 3}
    assert out["provider_calls"]["1"] == 2                         # E2 (nothing stored), E3 (a day short)
    assert out["provider_calls"]["5"] == 2 and out["provider_calls"]["15"] == 1
    assert out["provider_calls_total"] == 5
    assert out["packs"]["D"]["ext"]["est_bytes"] == 300 and out["packs"]["D"]["main"]["est_bytes"] == 200
    assert built == [("D", ["M1", "M2"]), ("D", ["E1", "E2", "E3"])]


def test_the_measurement_samples_and_scales():
    from api.services import ffseed_measure
    out = ffseed_measure.run(ASOF, main=[f"M{i}" for i in range(50)], ext=[f"E{i}" for i in range(1000)], tfs=["D"],
                             sample=100, onemin_last_ts=lambda s: None, intraday_last_ts=lambda s, tf: None,
                             has_daily=lambda s: True,
                             build_tf=lambda tf, syms, a, b, complete=None: (b"y" * (10 * len(syms)), {"symbols": len(syms)}))
    ext = out["packs"]["D"]["ext"]
    assert ext["sample"] == 100 and ext["est_symbols"] == 1000 and ext["est_bytes"] == 10_000


# ── review of #3183: main() reads the universe SNAPSHOT only, and refuses without one ─────────────────────────

def _no_live_feed(monkeypatch):
    import api.services.barspack as bp

    def boom(*a, **k):
        raise AssertionError("the measurement must never ask the live reference feed or write the snapshot")
    for n in ("_universe", "_reference_universe_syms", "_save_universe_snapshot"):
        monkeypatch.setattr(bp, n, boom)
    return bp


def test_main_reads_the_snapshot_of_ANY_age_and_never_the_live_feed(monkeypatch, tmp_path):
    import json as _json
    import os
    from api.services import ffseed_measure
    bp = _no_live_feed(monkeypatch)
    snap = tmp_path / "snap.json"
    snap.write_text(_json.dumps(["AAA", "BBB"] + [f"X{i}" for i in range(bp.MIN_TICKERS)]), encoding="utf-8")
    os.utime(snap, (1, 1))                                     # 1970: ancient, still read
    monkeypatch.setattr(bp, "_universe_snapshot_path", lambda: str(snap))
    monkeypatch.setattr(ffseed, "universe", lambda: ["AAA", "BBB"])
    seen = {}
    monkeypatch.setattr(ffseed_measure, "run", lambda asof, **kw: seen.update(kw) or {"ok": 1})
    assert ffseed_measure.main(["--asof", "2026-11-18", "--tfs", "D"]) == 0
    assert seen["main"] == ["AAA", "BBB"] and "AAA" not in seen["ext"] and len(seen["ext"]) == bp.MIN_TICKERS


def test_main_REFUSES_without_a_snapshot_and_builds_none(monkeypatch, tmp_path, capsys):
    from api.services import ffseed_measure
    bp = _no_live_feed(monkeypatch)
    monkeypatch.setattr(bp, "_universe_snapshot_path", lambda: str(tmp_path / "absent.json"))
    monkeypatch.setattr(ffseed, "universe", lambda: ["AAA"])

    def no_run(*a, **k):
        raise AssertionError("ran without a universe")
    monkeypatch.setattr(ffseed_measure, "run", no_run)
    assert ffseed_measure.main(["--asof", "2026-11-18"]) == 2
    assert "no barspack universe snapshot" in capsys.readouterr().out
    assert not (tmp_path / "absent.json").exists()


def test_main_first_orders_the_device_universe_before_the_ext_symbols(monkeypatch):
    """A fill pass cut short by its deadline must leave only EXT symbols unproven: the device universe goes first,
    each half sorted. (One alphabetical list left the end of the alphabet, device symbols included, unreached.)"""
    assert ffseed.main_first(["zzz", "SMALL1", "AAA", "MID", "", "aaa"], main=["ZZZ", "AAA"]) == ["AAA", "ZZZ", "MID", "SMALL1"]
    monkeypatch.setattr(ffseed, "universe", lambda: ["ZZZ"])
    assert ffseed.main_first(["AAA", "ZZZ"]) == ["ZZZ", "AAA"]

    def boom():
        raise RuntimeError("unreadable")
    monkeypatch.setattr(ffseed, "universe", boom)
    assert ffseed.main_first(["B", "A"]) == ["A", "B"]          # an order only: never a reason not to run


def test_a_pass_cut_short_reaches_every_device_symbol_before_any_ext_symbol(monkeypatch):
    """Both passes, their default list, a deadline that allows two symbols: the two it reaches are the device ones,
    although an ext symbol sorts before them."""
    from api.services import ffseed_intraday, ffseed_onemin
    monkeypatch.setattr(ffseed, "universe", lambda: ["YYY", "ZZZ"])
    monkeypatch.setattr(ffseed, "fill_universe", lambda: ["AAA", "BBB", "YYY", "ZZZ"])
    asked = []
    ticks = iter(range(1000))
    # 1m: one worker, a clock that passes the deadline after two symbols
    stats = ffseed_onemin.backfill(ASOF, fetch=lambda s, a, b: asked.append(s) or [], store=lambda *a: 0,
                                   last_ts=lambda s: None, n_workers=1, deadline=2.5, clock=lambda: float(next(ticks)))
    assert asked == ["YYY", "ZZZ"] and stats["not_reached"] == 2
    src = __import__("inspect").getsource(ffseed_intraday.complete_session)
    code = chr(10).join(line.split("#", 1)[0] for line in src.splitlines())
    assert "ffseed.main_first(ffseed.fill_universe())" in code


def test_a_series_older_than_1970_is_packed_whole(monkeypatch):
    """BA, IBM, GE...: their stored daily history starts before 1970. Until format version 2 they were packed from 1970 on
    as partial (no device D before 1970, no device W / M at all). Now the whole series is packed (a `t_base`), and only a
    row older than the format's floor (1800) is clipped, naming the symbol partial."""
    row = lambda t: {"t": t, "o": 10.0, "h": 11.0, "l": 9.5, "c": 10.5, "v": 7}
    assert ffseed.clip_before_floor([row("1799-12-31"), row("1800-01-01")], "D") == ([row("1800-01-01")], True)
    assert ffseed.clip_before_floor([row("1962-01-02"), row("1970-01-02")], "W") == ([row("1962-01-02"), row("1970-01-02")], False)
    assert ffseed.clip_before_floor([row(fmt.T_BASE - 86400), row(300)], "D") == ([row(300)], True)
    assert ffseed.clip_before_floor([row(fmt.T_BASE - 300), row(300)], "5") == ([row(fmt.T_BASE - 300), row(300)], False)
    assert ffseed.clip_before_floor([], "D") == ([], False)
    monkeypatch.setenv("FFSEED_DEPTH_D", "12500")
    days = [d.isoformat() for d in _days(ASOF)]
    table = {("OLD", "D"): [row("1962-01-02"), row("1969-12-31")] + [row(d) for d in days],
             ("NEW", "D"): [row(d) for d in days],
             ("ANCIENT", "D"): [row("1799-06-03"), row("1962-01-02")] + [row(d) for d in days]}
    built = ffseed.build(tfs=["D"], symbols=["OLD", "NEW", "ANCIENT"], asof=ASOF, read=_fake_read(table), now=NOW,
                         min_symbols=1)
    pack = built["packs"]["v2/D"]                               # (the version 1 copy beside it: test_ffseed_dual_publish.py)
    tr = fmt.read_trailer(pack)
    assert set(tr["symbols"]) == {"OLD", "NEW", "ANCIENT"} and tr["v"] == 2
    assert tr["t_base"] == {"OLD": fmt.T_BASE, "ANCIENT": fmt.T_BASE}
    served = fmt.read_served(pack, "OLD", tr)
    assert [b["t"] for b in served[:2]] == ["1962-01-02", "1969-12-31"] and len(served) == len(days) + 2
    assert served == fmt.read_served(pack, "OLD", tr)          # (a pure read)
    assert {"OLD", "NEW"} <= fmt.whole_symbols(tr)              # WHOLE: no history join, and W / M build from it
    assert "ANCIENT" not in fmt.whole_symbols(tr)               # a row before the floor: partial, as before
    assert fmt.read_served(pack, "ANCIENT", tr)[0]["t"] == "1962-01-02"
