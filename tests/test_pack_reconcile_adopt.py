"""SUB-FLOOR ADOPT (api/services/pack_reconcile.py; PACK_RECONCILE_ADOPT = 0 | dry (default) | 1).

The defect this pins: a device paints its pack and repaints when /api/bars answers any other value (the client compares
rows exactly), but every mechanism between the two stores acted only past the noise floor. A bar whose prices are the
same at the store's grain and whose volume differs by under max(100 shares, 0.1%) was never flagged, arbitrated or
installed: the 2026-12-22 production parity (160 main tickers) found 9,206 of the 14,440 differing 60m rows and 6,868
of the 7,829 differing 30m rows in that class, as deep as the packs reach. With PACK_RECONCILE=1 and
PACK_RECONCILE_ADOPT=1 bars-api writes the pack's bar over such a row (the one writer's door: undo log first), so what it
serves is what the device holds.

What is pinned:
  * on 1 / 1 the sub-floor row becomes the pack's EXACTLY, on 5m / 15m / 30m / 60m, undo-logged under ADOPT_REASON, and
    nothing else is adopted: not a flagged bar, not another basis, not the extended 60m (bars-api resamples it from its
    15m: an adopted row would be a clock-hour 60m key on the session grid);
  * dry (the default) and PACK_RECONCILE=dry count and write nothing;
  * a wick (high / low not the same price at the grain) and a pack bar the write door would change are never adopted;
  * a second run finds nothing to adopt; the cap is held; `undo_adopt` puts the rows back.
Synthetic data: a real bars.db for bars-api, real packs, a fake vendor (tests/test_pack_reconcile.py's harness).
"""
from __future__ import annotations

import json

import pytest

from api.services import ffseed_format as fmt
from api.services import pack_reconcile as pr
from tests.test_pack_reconcile import (DIA_T, MID_T, MON, ONE_T, PUBLISH, _fives, _io, _key, _load, _publish_packs,  # noqa: F401
                                       _published, _row, _worlds, r2, sq)

TFS = ("5", "15", "30", "60")


def _pack_row(r2, tf, sym, t):
    """The bar the published main pack of `tf` holds for (sym, t), as a stored row (ts, o, h, l, c, v)."""
    man = json.loads(r2[pr.MAIN_MANIFEST])
    data = r2[man["tfs"][tf]["key"]]
    b = next(b for b in fmt.read_served(data, sym, fmt.read_trailer(data)) if int(b["t"]) == t)
    return (t, b["o"], b["h"], b["l"], b["c"], b["v"])


def _adopt_log(sq):
    try:
        return sq._conn().execute("SELECT sym, tf, ts FROM reseal_changes WHERE reason=? ORDER BY sym, tf, ts",
                                  (pr.ADOPT_REASON,)).fetchall()
    except Exception:  # noqa: BLE001 - no undo log table: nothing was ever logged
        return []


def _keys(sym, t):
    return {(sym, tf, _key(tf, t)) for tf in TFS}


def test_one_one_makes_the_sub_floor_row_the_pack_s_and_nothing_else(sq, r2, monkeypatch):
    monkeypatch.setenv("PACK_RECONCILE_ADOPT", "1")
    st, _obj, _old, _new = _published(sq, r2, monkeypatch, mode="1")
    for tf in TFS:
        k = _key(tf, ONE_T)
        assert tuple(_row(sq, "ONE", tf, k)) == _pack_row(r2, tf, "ONE", k), f"{tf}: bars-api serves the pack's bar"
    logged = {(s, tf, int(t)) for s, tf, t in _adopt_log(sq)}
    assert logged == _keys("ONE", ONE_T), "ONE's single share only: never DIA / MID (flags), BAS (basis), EQ (equal)"
    assert st["adopt"]["rows"] == st["adopt"]["written"] == 4 and st["adopt"]["stopped"] is None
    assert all(p["adopt"]["rows"] == 1 for p in st["packs"] if p["pack"] == "main" and p["tf"] in TFS)
    assert not any("adopt" in p for p in st["packs"] if pr.is_eth(p["pack"]) and p["tf"] == "60"), \
        "the extended 60m is bars-api's resample of its 15m: never adopted"
    assert _row(sq, "DIA", "5", DIA_T)[5] != _pack_row(r2, "5", "DIA", DIA_T)[5], "a flag is the vendor's to decide"
    assert _row(sq, "MID", "5", MID_T)[5] != _pack_row(r2, "5", "MID", MID_T)[5]


def test_dry_and_a_dry_reconcile_count_and_write_nothing(sq, r2, monkeypatch):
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
    assert ("WICK", "5", t) not in {(s, tf, int(k)) for s, tf, k in _adopt_log(sq)}
    assert round(_row(sq, "WICK", "5", t)[2] - _pack_row(r2, "5", "WICK", t)[2], 4) == 0.01, "bars-api's wick stands"
    assert st["adopt"]["hl"] >= 1, "counted"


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


def test_a_second_run_finds_nothing_and_the_cap_holds(sq, r2, monkeypatch):
    """NOISE: one more share on every 5m of its day (78 regular-hours 5m, 26 15m, 13 30m, 7 60m sub-floor rows) beside
    ONE's 4: a cap of 10 writes exactly 10, inside a series too; the next run the rest; the one after, nothing."""
    monkeypatch.setenv("PACK_RECONCILE_ADOPT", "1")
    monkeypatch.setenv("PACK_RECONCILE_ADOPT_MAX", "10")

    def noise(old, new):
        old["NOISE"] = {MON: _fives(MON, 17)}
        new["NOISE"] = {MON: [dict(b, v=b["v"] + 1) for b in _fives(MON, 17)]}
    st, _obj, _old, _new = _published(sq, r2, monkeypatch, mode="1", tweak=noise)
    assert st["adopt"]["rows"] == 128 and st["adopt"]["written"] == 10 and st["adopt"]["capped"] == 118
    assert len(_adopt_log(sq)) == 10
    monkeypatch.setenv("PACK_RECONCILE_ADOPT_MAX", "600000")
    get, put = _io(r2)
    again = pr.run(get=get, put=put, now=float(PUBLISH + 60))
    assert again["adopt"]["rows"] == again["adopt"]["written"] == 118, "the capped rows, on the next run"
    third = pr.run(get=get, put=put, now=float(PUBLISH + 120))
    assert third["adopt"]["rows"] == 0, "every sub-floor row is the pack's now"


def test_undo_adopt_puts_the_rows_back(sq, r2, monkeypatch):
    monkeypatch.setenv("PACK_RECONCILE_ADOPT", "1")
    _st, _obj, _old, new = _published(sq, r2, monkeypatch, mode="1")
    want = next(b["v"] for b in new["ONE"][MON] if b["t"] == ONE_T)
    assert _row(sq, "ONE", "5", ONE_T)[5] == want - 1
    got = pr.undo_adopt()
    assert got["refused"] == {} and "ONE" in got["restored"], got
    assert _row(sq, "ONE", "5", ONE_T)[5] == want
    assert pr.undo_adopt() == {"error": "no adoption recorded"}
