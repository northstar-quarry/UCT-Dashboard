"""SUB-FLOOR ADOPT (api/services/pack_reconcile.py; PACK_RECONCILE_ADOPT = 0 | dry (default) | 1).

The defect this pins: a device paints its pack and repaints when /api/bars answers any other value (the client compares
rows exactly), but every mechanism between the two stores acted only past the noise floor. A bar whose prices are the
same at the store's grain and whose volume differs by under max(100 shares, 0.1%) was never flagged, arbitrated or
installed: the 2026-12-22 production parity (160 main tickers) found 9,206 of the 14,440 differing 60m rows and 6,868
of the 7,829 differing 30m rows in that class, as deep as the packs reach. With PACK_RECONCILE=1 and
PACK_RECONCILE_ADOPT=1 bars-api writes the pack's bar over such a row, so what it serves is what the device holds.

What is pinned:
  * on 1 / 1 the sub-floor row becomes the pack's EXACTLY, on 5m / 15m / 30m / 60m, and nothing else is adopted: not a
    flagged bar, not another basis, not the extended 60m, not 1m, not D, not a key a split / basis repair holds, and a
    regular-session key from ONE pack only (main wins over an extended-hours pack);
  * dry (the default), PACK_RECONCILE=dry and 0 write nothing;
  * a wick and a pack bar the write door would change are never adopted;
  * the undo log is adopt's OWN (the shared `reseal_changes` the arbitration and the installs need is never touched),
    bounded (undo-full stops the writes) and pruned; the days are marked for the one writer's yield gate, so a
    re-deriver cannot put its resample back and the second night adopts nothing; the cap is held;
  * `undo_adopt` restores every night and a killed attempt, ONLY adopt's own changes (a row written since is kept),
    lowers no seal, and refuses inside the session; the run marker carries the switch.
Synthetic data: a real bars.db for bars-api, real packs, a fake vendor (tests/test_pack_reconcile.py's harness).
"""
from __future__ import annotations

import hashlib
import json
import logging
from datetime import datetime

from api.services import ffseed_format as fmt
from api.services import pack_reconcile as pr
from tests.test_pack_reconcile import (DIA_T, ET, MID_T, MON, ONE_T, PUBLISH, _fives, _io, _key, _load,  # noqa: F401
                                       _publish_packs, _published, _row, _series, _worlds, r2, sq)

TFS = ("5", "15", "30", "60")
SAT = datetime(2026, 12, 12, 10, 0, tzinfo=ET)


def _pack_row(r2, tf, sym, t, manifest=None):
    """The bar a published pack of `tf` holds for (sym, t), as a stored row (ts, o, h, l, c, v)."""
    man = json.loads(r2[manifest or pr.MAIN_MANIFEST])
    data = r2[man["tfs"][tf]["key"]]
    b = next(b for b in fmt.read_served(data, sym, fmt.read_trailer(data)) if int(b["t"]) == t)
    return (t, b["o"], b["h"], b["l"], b["c"], b["v"])


def _row_of(world, sym, tf, k):
    """The row (ts, o, h, l, c, v) a store loaded from `world` holds."""
    b = next(b for b in _series([b for d in sorted(world[sym]) for b in world[sym][d]])[tf] if int(b["t"]) == k)
    return (k, b["o"], b["h"], b["l"], b["c"], b["v"])


def _adopt_log(sq):
    try:
        return sq._conn().execute("SELECT sym, tf, ts FROM pack_adopt_undo ORDER BY sym, tf, ts").fetchall()
    except Exception:  # noqa: BLE001 - no undo table: nothing was ever adopted
        return []


def _logged(sq):
    return {(s, tf, int(t)) for s, tf, t in _adopt_log(sq)}


def _keys(sym, t):
    return {(sym, tf, _key(tf, t)) for tf in TFS}


def _shared_log(sq):
    try:
        return sq._conn().execute("SELECT COUNT(*) FROM reseal_changes").fetchone()[0]
    except Exception:  # noqa: BLE001
        return 0


def _noise(sym="NOISE", seed=17, day=MON):
    def tweak(old, new):
        old[sym] = {day: _fives(day, seed)}
        new[sym] = {day: [dict(b, v=b["v"] + 1) for b in _fives(day, seed)]}
    return tweak


def test_one_one_makes_the_sub_floor_row_the_pack_s_and_nothing_else(sq, r2, monkeypatch):
    monkeypatch.setenv("PACK_RECONCILE_ADOPT", "1")
    st, _obj, _old, _new = _published(sq, r2, monkeypatch, mode="1")
    for tf in TFS:
        k = _key(tf, ONE_T)
        assert tuple(_row(sq, "ONE", tf, k)) == _pack_row(r2, tf, "ONE", k), f"{tf}: bars-api serves the pack's bar"
    assert _logged(sq) == _keys("ONE", ONE_T), "ONE's single share only: never DIA / MID (flags), BAS (basis), EQ"
    assert st["adopt"]["rows"] == st["adopt"]["written"] == 4 and st["adopt"]["stopped"] is None
    assert all(p["adopt"]["rows"] == 1 for p in st["packs"] if p["pack"] == "main" and p["tf"] in TFS)
    assert not any("adopt" in p for p in st["packs"] if pr.is_eth(p["pack"]) and p["tf"] == "60"), \
        "the extended 60m is bars-api's resample of its 15m: never adopted"
    assert _row(sq, "DIA", "5", DIA_T)[5] != _pack_row(r2, "5", "DIA", DIA_T)[5], "a flag is the vendor's to decide"
    assert _row(sq, "MID", "5", MID_T)[5] != _pack_row(r2, "5", "MID", MID_T)[5]
    assert _shared_log(sq) == 0, "the shared undo log (the arbitration's, the installs') is never written by adopt"
    marks = sq._conn().execute("SELECT ticker, tf, ymd, build FROM one_writer_authority").fetchall()
    assert {(t, tf, y) for t, tf, y, _b in marks} == {("ONE", tf, 20261207) for tf in TFS}
    assert all(b.startswith(pr.ADOPT_BUILD) for *_x, b in marks)


def test_dry_and_a_dry_reconcile_and_off_write_nothing(sq, r2, monkeypatch):
    monkeypatch.delenv("PACK_RECONCILE_ADOPT", raising=False)
    assert pr.adopt_mode() == "dry"
    st, _obj, _old, new = _published(sq, r2, monkeypatch, mode="1")
    assert st["adopt"]["rows"] == 4 and st["adopt"]["written"] == 0 and "stopped" not in st["adopt"]
    assert _adopt_log(sq) == []
    assert _row(sq, "ONE", "5", ONE_T)[5] == next(b["v"] for b in new["ONE"][MON] if b["t"] == ONE_T)


def test_a_dry_reconcile_never_adopts(sq, r2, monkeypatch):
    monkeypatch.setenv("PACK_RECONCILE_ADOPT", "1")
    st, _obj, _old, _new = _published(sq, r2, monkeypatch, mode="dry")
    assert st["adopt"]["rows"] == 4 and st["adopt"]["written"] == 0 and _adopt_log(sq) == []


def test_off_counts_nothing(sq, r2, monkeypatch):
    monkeypatch.setenv("PACK_RECONCILE_ADOPT", "0")
    st, _obj, _old, _new = _published(sq, r2, monkeypatch, mode="1")
    assert st["adopt"]["rows"] == 0 and not any("adopt" in p for p in st["packs"]) and _adopt_log(sq) == []


def test_one_minute_and_daily_are_never_adopted(sq, r2, monkeypatch):
    """A 1m pack whose bars are a share off bars-api's, and a D pack the same: compared (1m counted), never written."""
    monkeypatch.setenv("PACK_RECONCILE_ADOPT", "1")
    one = [{"t": ONE_T + 60 * i, "o": 40.0, "h": 40.05, "l": 39.95, "c": 40.01, "v": 500 + i} for i in range(5)]
    st, _obj, _old, _new = _published(sq, r2, monkeypatch, mode="1", one_min={"ONE": one},
                                      before=lambda s: s.put_bars("ONE", "1", [dict(b, v=b["v"] + 1) for b in one]))
    assert any(p["tf"] == "1" and p["symbols"] == 1 for p in st["packs"]), "the 1m pack was compared"
    assert not any(tf == "1" for _s, tf, _t in _adopt_log(sq)) and _row(sq, "ONE", "1", ONE_T)[5] == 501
    assert not any("adopt" in p for p in st["packs"] if p["tf"] == "1")
    day = {"t": "2026-12-07", "o": 40.0, "h": 41.0, "l": 39.0, "c": 40.5, "v": 1000}
    sq.put_bars("ONE", "D", [dict(day, v=1001)], date_tf=True)
    pb = fmt.PackBuilder("D", asof="2026-12-08", build="B1", depth=10_000)
    pb.add_served("ONE", [day])
    called = []
    got = pr.compare_pack(pb.finish(), "main", "D", {"flags": [], "probes": [], "counted": {}},
                          adopt=lambda *a: called.append(a) or 0)
    assert got["symbols"] == 1 and called == [] and "adopt" not in got


def test_a_wick_is_never_adopted(sq, r2, monkeypatch):
    """WICK: bars-api's high a cent above the pack's and one more share. With PACK_RECONCILE_HL off the verdict is
    None (under the floor), but the high is the arbitration's and the spike repair's: never made the pack's."""
    monkeypatch.setenv("PACK_RECONCILE_ADOPT", "1")
    monkeypatch.delenv("PACK_RECONCILE_HL", raising=False)
    t = ONE_T + 3600

    def wick(old, new):
        old["WICK"] = {MON: _fives(MON, 4)}
        new["WICK"] = {MON: [dict(b, h=round(b["h"] + 0.01, 2), v=b["v"] + 1) if b["t"] == t else b
                             for b in _fives(MON, 4)]}
    st, _obj, _old, _new = _published(sq, r2, monkeypatch, mode="1", tweak=wick)
    assert ("WICK", "5", t) not in _logged(sq)
    assert round(_row(sq, "WICK", "5", t)[2] - _pack_row(r2, "5", "WICK", t)[2], 4) == 0.01, "bars-api's wick stands"
    assert st["adopt"]["hl"] >= 1, "counted"


def test_a_key_a_split_repair_holds_is_never_adopted(sq, r2, monkeypatch):
    """ONE's 5m key is held by an un-reverted junction repair (bars_regrain._held_keys): left, counted `held`."""
    monkeypatch.setenv("PACK_RECONCILE_ADOPT", "1")

    def held(s):
        c = s._conn()
        c.execute("CREATE TABLE IF NOT EXISTS junction_repair_undo (ticker TEXT, tf TEXT, ts INTEGER, reverted INTEGER)")
        c.execute("INSERT INTO junction_repair_undo VALUES ('ONE', '5', ?, NULL)", (ONE_T,))
        c.commit()
    st, _obj, _old, _new = _published(sq, r2, monkeypatch, mode="1", before=held)
    assert _logged(sq) == _keys("ONE", ONE_T) - {("ONE", "5", ONE_T)}
    assert st["adopt"]["held"] == 1 and st["adopt"]["written"] == 3


def test_the_adoptable_rule():
    row = (1, 10.0, 10.5, 9.5, 10.2, 1000)
    bar = {"o": 10.0, "h": 10.5, "l": 9.5, "c": 10.2, "v": 1000}
    assert pr._adoptable(bar, row) is None, "the same row: nothing to do"
    assert pr._adoptable(dict(bar, v=1001), row) == "adopt"
    assert pr._adoptable(bar, (1, 10.0, 10.5, 9.5, 10.20000001, 1000)) == "adopt", \
        "the same price at the grain, not the same float: the stored digits become the pack's"
    assert pr._adoptable(dict(bar, h=10.51, v=1001), row) == "hl"
    assert pr._adoptable(dict(bar, l=9.49), row) == "hl"
    assert pr._adoptable(dict(bar, v=1000.5), row) == "off_grain", "the door keeps whole shares: another value"
    assert pr._adoptable(dict(bar, o=10.00001, v=1001), row) == "off_grain", "the door keeps 4 decimals"


def test_a_regular_session_key_is_adopted_from_the_main_pack_only(sq, r2, monkeypatch):
    """An extended-hours 5m pack holding the whole day (its regular hours too), built when the worker held ONE's 10:00
    bar two shares off the main pack's, and the main 5m pack both hold that key: adopted from main only; the extended
    pack's copy is `main_owned`, never written (else main and eth would write it in turn every night), never counted
    twice. A pre-market key only the extended pack holds is adopted from it."""
    monkeypatch.setenv("PACK_RECONCILE_ADOPT", "1")
    pre_t = int(datetime(2026, 12, 7, 8, 0, tzinfo=ET).timestamp())

    def tweak(old, new):
        new["ONE"][MON] = [dict(b, v=b["v"] + 1) if b["t"] == pre_t else b for b in new["ONE"][MON]]

    real = _publish_packs

    def with_eth5(world, r2_, **kw):
        real(world, r2_, **kw)
        eth = json.loads(r2_[pr.ETH_MANIFEST])
        pb = fmt.PackBuilder("5", asof="2026-12-08", build="E1", depth=10_000)
        later = [dict(b, v=b["v"] + 2) if b["t"] == ONE_T else b for d in sorted(world["ONE"]) for b in world["ONE"][d]]
        pb.add_served("ONE", _series(later)["5"])
        data = pb.finish()
        r2_["ffseed/eth/E1/5.ffs"] = data
        eth["tfs"]["5"] = {"key": "ffseed/eth/E1/5.ffs", "sha256": hashlib.sha256(data).hexdigest()}
        r2_[pr.ETH_MANIFEST] = json.dumps(eth).encode()
    monkeypatch.setattr("tests.test_pack_reconcile._publish_packs", with_eth5)
    st, _obj, _old, _new = _published(sq, r2, monkeypatch, mode="1", tweak=tweak)
    eth5 = next(p for p in st["packs"] if p["pack"] == "eth" and p["tf"] == "5")
    assert eth5["adopt"]["main_owned"] == 1 and eth5["adopt"]["rows"] == 1, "10:00 is main's; 08:00 is the eth pack's"
    fives = [int(k) for s, tf, k in _adopt_log(sq) if s == "ONE" and tf == "5"]
    assert sorted(fives) == sorted([ONE_T, pre_t]), "each key once"
    assert tuple(_row(sq, "ONE", "5", pre_t)) == _pack_row(r2, "5", "ONE", pre_t, manifest=pr.ETH_MANIFEST)


def test_the_cap_holds_and_the_second_night_converges(sq, r2, monkeypatch):
    """NOISE: one more share on every 5m of its day (78 regular-hours 5m, 26 15m, 13 30m, 7 60m sub-floor rows) beside
    ONE's 4: a cap of 10 writes exactly 10, inside a series too; the next night the rest; the one after, nothing."""
    monkeypatch.setenv("PACK_RECONCILE_ADOPT", "1")
    monkeypatch.setenv("PACK_RECONCILE_ADOPT_MAX", "10")
    st, _obj, _old, _new = _published(sq, r2, monkeypatch, mode="1", tweak=_noise())
    assert st["adopt"]["rows"] == 128 and st["adopt"]["written"] == 10 and st["adopt"]["capped"] == 118
    assert len(_adopt_log(sq)) == 10
    monkeypatch.setenv("PACK_RECONCILE_ADOPT_MAX", "600000")
    get, put = _io(r2)
    again = pr.run(get=get, put=put, now=float(PUBLISH + 60))
    assert again["adopt"]["rows"] == again["adopt"]["written"] == 118, "the capped rows, on the next run"
    third = pr.run(get=get, put=put, now=float(PUBLISH + 120))
    assert third["adopt"]["rows"] == 0, "every sub-floor row is the pack's now"


def test_with_the_yield_gate_a_re_deriver_cannot_put_its_resample_back(sq, r2, monkeypatch):
    """bars-api re-derives ONE's 60m from its own 15m (one share more) after the adoption: with ONE_WRITER_YIELD=1 the
    marked day keeps the adopted row, and the second night adopts nothing (no nightly wave)."""
    monkeypatch.setenv("PACK_RECONCILE_ADOPT", "1")
    _published(sq, r2, monkeypatch, mode="1")
    k = _key("60", ONE_T)
    adopted = tuple(_row(sq, "ONE", "60", k))
    monkeypatch.setenv("ONE_WRITER_YIELD", "1")
    sq.put_bars("ONE", "60", [{"t": k, "o": adopted[1], "h": adopted[2], "l": adopted[3], "c": adopted[4],
                               "v": adopted[5] + 1}])
    assert tuple(_row(sq, "ONE", "60", k)) == adopted, "the re-derived row yields to the adopted one"
    get, put = _io(r2)
    assert pr.run(get=get, put=put, now=float(PUBLISH + 60))["adopt"]["rows"] == 0


def test_a_full_undo_log_stops_the_writes(sq, r2, monkeypatch, caplog):
    monkeypatch.setenv("PACK_RECONCILE_ADOPT", "1")
    monkeypatch.setenv("PACK_RECONCILE_ADOPT_UNDO_MAX", "6")
    with caplog.at_level(logging.ERROR, logger="api.services.pack_reconcile"):
        st, _obj, _old, _new = _published(sq, r2, monkeypatch, mode="1", tweak=_noise())
    assert st["adopt"]["stopped"] == "undo-full" and st["adopt"]["written"] == 6 and len(_adopt_log(sq)) == 6
    assert st["adopt"]["undo_full"] > 0 and st["adopt"]["failed"] == 0
    assert any("adopt stopped" in r.getMessage() for r in caplog.records)


def test_old_undo_rows_are_dropped_at_the_run_s_start(sq, r2, monkeypatch):
    monkeypatch.setenv("PACK_RECONCILE_ADOPT", "1")
    _published(sq, r2, monkeypatch, mode="1")
    assert len(_adopt_log(sq)) == 4
    assert pr._adopt_undo_prepare(float(PUBLISH) + pr.ADOPT_UNDO_KEEP_DAYS * 86400.0 - 60) == 4
    assert pr._adopt_undo_prepare(float(PUBLISH) + pr.ADOPT_UNDO_KEEP_DAYS * 86400.0 + 60) == 0


def test_undo_restores_every_night_and_a_killed_attempt_and_only_adopt_s_changes(sq, r2, monkeypatch):
    """Night 1 is killed after its first pack (ONE's 5m adopted); night 2 adopts ONE's 15m / 30m / 60m and NOISE's
    drift. Then something else writes ONE's 15m key. The undo puts back every adopted key still as adopt left it,
    keeps the 15m key (`moved`), never touches DIA, lowers no seal; inside the session it refuses."""
    monkeypatch.setenv("PACK_RECONCILE_ADOPT", "1")
    monkeypatch.setenv("PACK_RECONCILE", "1")
    real = pr.compare_pack
    seen = []

    def killed(data, label, tf, out, **kw):
        if seen:
            raise RuntimeError("redeploy")
        seen.append(tf)
        return real(data, label, tf, out, **kw)
    monkeypatch.setattr(pr, "compare_pack", killed)
    old, new = _worlds()
    old["NOISE"] = {MON: _fives(MON, 17)}
    new["NOISE"] = {MON: _fives(MON, 17)}                   # night 1: NOISE agrees
    _load(sq, new)
    _publish_packs(old, r2)
    get, put = _io(r2)
    assert pr.run(get=get, put=put, now=float(PUBLISH), marker="1+adopt|B1|E1") is None, "killed mid-comparison"
    first = _logged(sq)
    assert first == {("ONE", "5", ONE_T)}, "the first pack's write, and nothing after the kill"
    nights = json.loads(open(pr._data(pr._ADOPTED_FILE)).read())["nights"]
    assert nights == [{"marker": "1+adopt|B1|E1", "at": float(PUBLISH)}], "noted at its first write"
    monkeypatch.setattr(pr, "compare_pack", real)
    sq.put_bars("NOISE", "5", [dict(b, v=b["v"] + 1) for b in _rth(_fives(MON, 17))])     # night 2: NOISE drifts
    pr.run(get=get, put=put, now=float(PUBLISH + 86400), marker="1+adopt|B2|E1")
    logged = _logged(sq)
    assert {s for s, _tf, _t in logged} == {"ONE", "NOISE"} and len(logged) == 4 + 78
    k15 = _key("15", ONE_T)
    r15 = _row(sq, "ONE", "15", k15)
    sq.put_bars("ONE", "15", [{"t": k15, "o": r15[1], "h": r15[2], "l": r15[3], "c": r15[4], "v": r15[5] + 7}])
    dia = tuple(_row(sq, "DIA", "5", DIA_T))
    seals = []
    monkeypatch.setattr(sq, "revert_seal", lambda *a, **k: seals.append(a))
    assert "refused" in pr.undo_adopt(now=datetime(2026, 12, 14, 11, 0, tzinfo=ET)), "inside the session"
    got = pr.undo_adopt(now=SAT)
    assert got["moved"] == 1 and got["restored"] == len(logged) - 1, got
    for tf in ("5", "30", "60"):
        k = _key(tf, ONE_T)
        assert tuple(_row(sq, "ONE", tf, k)) == _row_of(new, "ONE", tf, k), tf
    assert _row(sq, "NOISE", "5", ONE_T)[5] == _row_of(new, "NOISE", "5", ONE_T)[5] + 1, "night 2's pre-image"
    assert _row(sq, "ONE", "15", k15)[5] == r15[5] + 7, "written since adopt: kept"
    assert tuple(_row(sq, "DIA", "5", DIA_T)) == dia and seals == []
    assert _logged(sq) == {("ONE", "15", k15)}, "the kept key's undo stays; the restored ones are gone"
    assert pr.undo_adopt(now=SAT)["moved"] == 1


def _rth(rows):
    return [b for b in rows if 9 * 60 + 30 <= datetime.fromtimestamp(b["t"], ET).hour * 60
            + datetime.fromtimestamp(b["t"], ET).minute < 16 * 60]


def test_the_marker_carries_the_switch(sq, r2, monkeypatch):
    from api.services import bars_api_roles
    old, new = _worlds()
    _load(sq, new)
    _publish_packs(old, r2)
    get, put = _io(r2)
    go = dict(get=get, put=put, background=False, clock=lambda: SAT)
    monkeypatch.setattr(bars_api_roles, "is_follower", lambda: False)
    monkeypatch.setenv("PACK_RECONCILE", "1")
    monkeypatch.setenv("PACK_RECONCILE_ADOPT", "dry")
    assert pr.step(SAT, **go) == "1|B1|E1"
    assert pr.step(SAT, **go) is None
    monkeypatch.setenv("PACK_RECONCILE_ADOPT", "1")
    assert pr.step(SAT, **go) == "1+adopt|B1|E1", "turned on after the pair was compared: compared again"
    assert _logged(sq) == _keys("ONE", ONE_T)
