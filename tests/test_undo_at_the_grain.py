"""EVERY UNDO OF A BAR REPAIR PUTS BACK A WRITE WHOSE VALUES THE STORE ROUNDED (2026-12-15).

Since #5214 the write doors store every price at the grain (`bars_fetch.PRICE_DP`). The undos are compare-and-set: a row
is put back only while it still holds exactly what the repair wrote. A repair that logged its post-image as it handed it
to a door (unrounded) logged values the store never held, so its undo matched nothing and restored nothing
(`bars_split_repair._log_undo`, `junction_repair.rederive`; `bars_night_fill` / `bars_daily_holes` by the same shape).
The one definition of "as stored" is `bars_sqlite.stored_image` (the doors' own two steps). One test per writer with an
undo, each writing values that need rounding (6 decimals) and proving its undo restores the rows exactly. Writers that
UPDATE the row themselves (regrain, the `_swap` passes, the W/M back write, the junction base tiers) log the tuple they
bind; the split heal reads its post-image back; the reseal log (reseal_backfill, one_writer, pack_reconcile) keeps
pre-images only and restores unconditionally. settle_share.apply_day and daily_precision_heal keep no undo log
(the second writes no store row at all). Synthetic store; invented prices.
"""
from __future__ import annotations

import json
import time
from datetime import date, datetime
from zoneinfo import ZoneInfo

import pytest

from api.services import bars_fetch
from api.services import bars_sqlite as bs

ET = ZoneInfo("America/New_York")
DAY = date(2026, 9, 1)                                  # a Tuesday session


def _t(hh: int, mm: int, d: date = DAY) -> int:
    return int(datetime(d.year, d.month, d.day, hh, mm, tzinfo=ET).timestamp())


def _fine(t, base: float = 10.0, v: int = 1000) -> dict:
    """A bar whose every price has 6 decimals: the door stores each one rounded to 4."""
    return {"t": t, "o": base + 0.000041, "h": base + 0.050047, "l": base - 0.040033, "c": base + 0.010026, "v": v}


@pytest.fixture
def store(tmp_path, monkeypatch):
    import api.services.bars_api_roles as roles
    monkeypatch.setattr(bs, "_DB_PATH", str(tmp_path / "bars.db"))
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setattr(roles, "leader_only", lambda *a, **k: None)
    bs.bump_db_epoch()
    bs.init_db()
    yield tmp_path
    bs.bump_db_epoch()


def _held(sym: str, tf: str) -> dict:
    """{ts: (o, h, l, c, v)} AS STORED (raw SQL, never the read door)."""
    return {int(r[0]): tuple(r[1:6]) for r in bs._conn().execute(
        "SELECT ts, o, h, l, c, v FROM ohlcv WHERE ticker=? AND tf=? ORDER BY ts", (sym, tf)).fetchall()}


def _raw_put(sym: str, tf: str, rows: dict) -> None:
    """Rows stored EXACTLY as given, past the grain (a row from before #5214's door, or a raw UPDATE's)."""
    c = bs._conn()
    c.executemany("INSERT OR REPLACE INTO ohlcv(ticker, tf, ts, o, h, l, c, v) VALUES (?,?,?,?,?,?,?,?)",
                  [(sym, tf, int(t), *r) for t, r in rows.items()])
    c.commit()


def _five(b: dict) -> tuple:
    return (b["o"], b["h"], b["l"], b["c"], b["v"])


# ── the one definition ────────────────────────────────────────────────────────────────────────────────────────────

def test_stored_image_is_what_every_write_door_stores(store):
    bars = [_fine(_t(9, 30) + 300 * i, base=10.0 + i) for i in range(3)]
    assert all(bs.stored_image(b) != _five(b) for b in bars)          # CONTROL: every one of them needed rounding
    want = {b["t"]: bs.stored_image(b) for b in bars}
    bs.put_bars("IMA", "5", bars)
    bs.put_bars_many("5", {"IMB": bars})
    bs.replace_ticker_tf_rows("IMC", "5", bars)
    assert _held("IMA", "5") == want and _held("IMB", "5") == want and _held("IMC", "5") == want


# ── the post-image logged before a door's write (these were broken) ──────────────────────────────────────────────

def test_split_repair_undo_restores_a_rescale_the_store_rounded(store):
    from api.services import bars_split_repair as bsr
    keys = (20030902, 20030903, 20030904)
    bs.put_bars("SPR", "D", [{"t": k, "o": 20.0 + i, "h": 21.0 + i, "l": 19.0 + i, "c": 20.5 + i, "v": 1000}
                             for i, k in enumerate(keys)], date_tf=False)
    before = _held("SPR", "D")
    rows = [{"t": k, "o": r[0] / 3, "h": r[1] / 3, "l": r[2] / 3, "c": r[3] / 3, "v": r[4] * 3}
            for k, r in before.items()]                                # a 3:1 rescale: past the grain
    assert all(bs.stored_image(b) != _five(b) for b in rows)          # CONTROL
    s = bsr.repair_ticker("SPR", "D", apply=True, plan={"rows": rows, "scanned": 3, "boundaries": [["t", 3.0]]})
    assert s["written"] == 3 and _held("SPR", "D") == {b["t"]: bs.stored_image(b) for b in rows}
    u = bsr.undo_repair("SPR", "D", s["undo_at_ms"])
    assert (u["restored"], u["skipped"]) == (3, 0)
    assert _held("SPR", "D") == before


def test_junction_rederive_undo_restores_a_15m_derived_from_a_5m_held_past_the_grain(store):
    from api.services import junction_repair as jr
    t0 = _t(10, 0)
    _raw_put("JRD", "5", {t0 + 300 * i: _five(_fine(t0 + 300 * i, base=12.0 + 0.01 * i)) for i in range(3)})
    bs.put_bars("JRD", "15", [{"t": t0, "o": 12.0, "h": 12.1, "l": 11.9, "c": 12.03, "v": 999}])
    before = _held("JRD", "15")
    assert jr.rederive("JRD", [DAY.isoformat()], at_ms=1_000)["written"] == 1
    after = _held("JRD", "15")[t0]
    assert after != before[t0] and after[0] == bars_fetch._px(12.000041)  # written at the grain
    u = jr.undo("JRD", "15", 1_000)
    assert (u["restored"], u["skipped"]) == (1, 0)
    assert _held("JRD", "15") == before


def test_night_fill_undo_removes_a_fill_the_store_rounded(store):
    from api.services import bars_night_fill as nf
    bars = [_fine(_t(16, 0) + 300 * i, base=14.0) for i in range(2)]
    nf._write("NFL", 20260901, {"5": bars}, time.time())
    assert _held("NFL", "5") == {b["t"]: bs.stored_image(b) for b in bars}
    assert nf.undo(20260901) == {"removed": 2, "kept": 0}
    assert _held("NFL", "5") == {}


def test_daily_holes_undo_removes_a_day_the_store_rounded(store):
    from api.services import bars_daily_holes as dh
    bars = [dict(_fine(0, base=16.0), t="2026-09-01"), dict(_fine(0, base=16.5), t="2026-09-02")]
    dh._add("DHL", 1_000, "D", bars)
    assert set(_held("DHL", "D")) == {20260901, 20260902}
    out = dh.undo(["DHL"])
    assert (out["removed"], out["kept"]) == (2, 0)
    assert _held("DHL", "D") == {}


# ── writers that log what they bind, read it back, or restore a pre-image: proven at the grain too ──────────────────

def test_split_heal_undo_restores_a_rescale_the_store_rounded(store):
    t0 = _t(9, 30)
    bs.put_bars("SHL", "5", [{"t": t0 + 300 * i, "o": 14.88, "h": 14.9, "l": 14.81, "c": 14.87, "v": 700}
                             for i in range(4)])
    before = _held("SHL", "5")
    res = bs.apply_split_basis("SHL", {"5": {"rev": bs.series_meta("SHL", "5")["rev"], "adj_events": None,
                                             "rescale": [(t0 + 600, 1 / 7)]}})
    assert _held("SHL", "5") != before
    u = bs.undo_split_basis("SHL", "5", res["by_tf"]["5"]["at_ms"])
    assert (u["restored"], u["skipped"]) == (2, 0)
    assert _held("SHL", "5") == before


def test_regrain_undo_restores_the_row_held_past_the_grain(store):
    from api.services import bars_regrain as rg
    t0 = _t(10, 0)
    old = _five(_fine(t0, base=18.0))
    _raw_put("RGN", "5", {t0: old})
    new = bs.stored_image(dict(zip("ohlcv", old)))
    assert new != old                                                  # CONTROL
    assert rg.apply_series("RGN", "5", [(t0, old, new)]) == (1, 0)
    assert _held("RGN", "5")[t0] == new
    assert rg.undo() == 1
    assert _held("RGN", "5")[t0] == old


def _resampled15(sym: str, keys) -> list:
    f5 = _held(sym, "5")
    return bars_fetch._resample_derived("15", [{"t": t, **dict(zip("ohlcv", f5[t]))} for t in sorted(keys)])


def test_15m_from_5m_undo_restores_the_native_15m_after_a_rebuild_from_rounded_5m(store, monkeypatch):
    """BARS_15M_FROM_5M is ON in production (since 2026-12-15 06:04Z): its undo, over 5m the door rounded."""
    from api.services import bars_15m_from_5m as m
    from api.services import bars_night_fill as fill
    from api.services import bars_vendor_check as vc
    monkeypatch.setenv("BARS_15M_FROM_5M", "1")
    t0 = _t(19, 0)                                                     # an extended hour
    bs.put_bars("FFM", "5", [_fine(t0 + 300 * i, base=30.0 + 0.01 * i) for i in range(3)])
    native = _resampled15("FFM", [t0, t0 + 300, t0 + 600])[0]
    bs.put_bars("FFM", "15", [dict(native, h=native["h"] * 1.01)])    # a late print its 5m never had
    before = _held("FFM", "15")
    monkeypatch.setattr(fill, "windows", lambda night: [(t0 - 3600, t0 + 3600)])
    monkeypatch.setattr(fill, "tickers", lambda lo: ["FFM"])
    monkeypatch.setattr(vc, "_must_stop", lambda now: False)
    monkeypatch.setattr(vc, "REST", 0.0)
    assert m.run(20260901)["written"] == 1
    assert _held("FFM", "15")[t0] == bs.stored_image(native)
    assert m.undo() == 1
    assert _held("FFM", "15") == before


def test_derive_backfill_undo_restores_the_native_15m_after_a_rebuild_from_rounded_5m(store, monkeypatch):
    from api.services import bars_derive_backfill as dbf
    monkeypatch.setenv("BARS_DERIVE_RTH_THIN_VOL", "0")      # ~1,000 shares a 5m: the undo's case, not the thin guard's
    t0 = _t(10, 0)
    bs.put_bars("DBF", "5", [_fine(t0 - 900 + 300 * i, base=40.0 + 0.01 * i) for i in range(9)])
    rows15 = _resampled15("DBF", [t0 - 900 + 300 * i for i in range(9)])
    assert [b["t"] for b in rows15] == [t0 - 900, t0, t0 + 900]
    rows15[1] = dict(rows15[1], h=rows15[1]["h"] * 1.01)               # a late print its 5m never had
    bs.put_bars("DBF", "15", rows15)
    before = _held("DBF", "15")
    found, counts = dbf.plan("DBF", t0 - 3600, t0 + 3600)
    assert [r[0] for r in found.get("15", [])] == [t0], counts
    assert dbf._write("DBF", found) == (1, 0)
    assert _held("DBF", "15") != before
    assert dbf.undo() == 1
    assert _held("DBF", "15") == before


def test_reseal_derived_restore_puts_back_a_15m_derived_from_a_5m_held_past_the_grain(store):
    from api.services import reseal_backfill as rb
    t0 = _t(11, 0)
    _raw_put("RSB", "5", {t0 + 300 * i: _five(_fine(t0 + 300 * i, base=22.0 + 0.01 * i)) for i in range(3)})
    bs.put_bars("RSB", "15", [{"t": t0, "o": 22.0, "h": 22.1, "l": 21.9, "c": 22.03, "v": 999}])
    before = _held("RSB", "15")
    lo, hi = _t(4, 0), _t(20, 0)
    assert rb._apply_derived("RSB", lo, hi, [], time.time())[0] == 1
    assert _held("RSB", "15") != before
    out = rb.restore_changes("RSB", since=0.0)
    assert out["restored"] == {"15": 1} and not out["refused"]
    assert _held("RSB", "15") == before


def test_one_writer_install_undo_restores_a_row_the_store_rounded(store):
    from api.services import one_writer as ow
    t0 = _t(11, 30)
    bs.put_bars("OWR", "5", [_fine(t0, base=20.0)])
    before = _held("OWR", "5")
    at = time.time()
    worker = [t0, 20.123456, 20.223456, 20.023456, 20.153456, 1500]  # the worker's row, past the grain
    assert ow._write("OWR", "5", {t0: (t0, *before[t0])}, [worker], at) == 1
    assert _held("OWR", "5")[t0] == bs.stored_image(ow._bar(worker))
    (store / ow._INSTALLS_FILE).write_text(json.dumps({"installs": [{"build": "b1", "at": at, "symbols": ["OWR"]}]}),
                                           encoding="ascii")
    res = ow.undo("b1")
    assert res["restored"] == {"OWR": {"5": 1}} and not res["refused"]
    assert _held("OWR", "5") == before


def test_pack_reconcile_correction_restores_through_the_reseal_log(store):
    from api.services import pack_reconcile as pr
    from api.services import reseal_backfill as rb
    t0 = _t(12, 0)
    bs.put_bars("PRC", "5", [_fine(t0, base=30.0)])
    before = _held("PRC", "5")
    vend = {"t": t0, "o": 30.123456, "h": 30.323456, "l": 29.923456, "c": 30.203456, "v": 2500}
    assert pr._correct_bars_api(bs._conn(), "PRC", {"5": {t0}}, {"5": {t0: vend}}, time.time()) == 1
    assert _held("PRC", "5")[t0] == bs.stored_image(vend)
    out = rb.restore_changes("PRC", since=0.0)
    assert out["restored"] == {"5": 1} and not out["refused"]
    assert _held("PRC", "5") == before


def test_wm_back_write_undo_restores_a_completed_week(store):
    k = 20260904
    old = (50.0, 52.0, 49.0, 51.0, 10_000)
    _raw_put("WMB", "W", {k: old})
    post = _fine(0, base=50.5, v=12_000)
    n = bars_fetch._wm_write("WMB", "W", [dict(post, t="2026-09-04")], [(k, *old)], at_ms=1_000)
    assert n == 1 and _held("WMB", "W")[k] != old
    u = bars_fetch.wm_undo("WMB", "W", 1_000)
    assert (u["restored"], u["skipped"]) == (1, 0)
    assert _held("WMB", "W")[k] == old
