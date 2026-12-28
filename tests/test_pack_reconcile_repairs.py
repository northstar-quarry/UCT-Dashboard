"""bars-api's store repairs reach the worker's store (api/services/pack_reconcile_repairs.py, STORE REPAIRS).

The defect this pins: bars-api corrected its own store from the vendor (the half-tick repair, run 202612260235: 232,525
intraday rows, 75% of them 1m; the vendor check; and its D rows are 4-decimal where the worker's from before ~08-07 are
2-decimal), and nothing carried those corrections to the worker, whose store builds the device packs: a device painted
the pack's old value, then /api/bars repainted the corrected one (GNS 5m 1798041000: 0.3797 on the worker, 0.3798 on
bars-api; ARWR D 2026-06-30 high 84.06 against 84.055).

What is pinned:
  * the records are the work list, the VENDOR decides: a key goes only when a fresh vendor read still says what the
    repair wrote, and the worker takes it only where its own row is exactly the defect the repair fixed;
  * 1m and D reach the worker (the build-pair run never sent either);
  * never a bar the worker does not hold, never a held or spike-repaired key, never a sub-cent price the rule cannot
    claim, never where the worker's own read or write is as new as the vendor's answer;
  * dry writes nothing and counts per timeframe; a worker on 1 never applies an object built dry;
  * every write is undo-logged and `undo` puts back only what is still as written;
  * nothing is lost on the way: what the worker leaves pending, a repair repaired again, a failed vendor read and an
    object behind a failed index read are all sent again;
  * each run says what is left and how many nights that is at its budgets;
  * bounded (tickers, calls) and never in RTH, beside a settle, or before the night's pack reconcile.
Synthetic data: a real bars.db for each side, a real D pack, a fake vendor.
"""
from __future__ import annotations

import gzip
import json
import random
import sqlite3
import time
from datetime import date, datetime
from types import SimpleNamespace
from zoneinfo import ZoneInfo

import pytest

from api.services import bars_fetch, bars_regrain, daily_precision_heal, settle_share, spike_repair, spike_share
from api.services import bars_vendor_check as vcm
from api.services import ffseed_format as fmt
from api.services import intraday_precision_heal as ip
from api.services import pack_reconcile as pr
from api.services import pack_reconcile_repairs as rp

ET = ZoneInfo("America/New_York")
RUN = 202612260235
NOT_NOW = rp.not_now                                     # (the fixture says "now"; its own tests ask the real one)


def _ts(d, h, m) -> int:
    return int(datetime(*d, h, m, tzinfo=ET).timestamp())


T1 = _ts((2026, 12, 1), 10, 0)                           # a Tuesday's 10:00 ET
T5 = _ts((2026, 12, 1), 10, 5)


class Stores:
    def __init__(self, sq, tmp_path, monkeypatch):
        self.sq, self.tmp, self.mp = sq, tmp_path, monkeypatch

    def use(self, which):
        self.mp.setattr(self.sq, "_DB_PATH", str(self.tmp / f"{which}.db"))
        self.sq.bump_db_epoch()
        self.sq.init_db()
        return self.sq

    def put(self, sym, tf, rows):
        self.sq.put_bars(sym, tf, [dict(zip(("t", "o", "h", "l", "c", "v"), r)) for r in rows])

    def row(self, sym, tf, t):
        r = self.sq._conn().execute("SELECT o, h, l, c, v FROM ohlcv WHERE ticker=? AND tf=? AND ts=?",
                                    (sym, tf, t)).fetchone()
        return None if r is None else tuple(r)


@pytest.fixture
def st(tmp_path, monkeypatch):
    from api.services import bars_sqlite as sq
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    for k in ("PACK_RECONCILE", "BARS_DERIVE_FROM_BASE", rp.ENV, *(rp.ENV + k for k in (
            "_TICKERS", "_CALLS", "_ROWS", "_DEADLINE_S", "_D_TICKERS", "_APPLY_ROWS", "_NIGHT_ROWS", "_UNDO_MAX"))):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setattr(pr, "_arb_take", lambda: None)
    monkeypatch.setattr(pr, "settle_running", lambda: False)
    monkeypatch.setattr(bars_regrain, "_split_pending", lambda: set())
    monkeypatch.setattr(daily_precision_heal, "_ledgered", lambda s: frozenset())
    monkeypatch.setattr(spike_share, "due", lambda now=None: date(2026, 12, 24))
    monkeypatch.setattr(pr, "_in_session", lambda now=None: False)
    monkeypatch.setattr(rp, "SKEW_S", 0.0)               # one clock here (its own test below)
    monkeypatch.setattr(rp, "not_now", lambda now=None: None)
    monkeypatch.setattr(rp.shutil, "disk_usage", lambda p: SimpleNamespace(free=1024 ** 4))
    s = Stores(sq, tmp_path, monkeypatch)
    return s


@pytest.fixture
def r2():
    return {}


def _io(r2):
    return r2.get, (lambda k, b, ct: r2.__setitem__(k, b) or True)


def _vendor(world, calls=None):
    """`bars_night_fill.read_proven`'s shape over {(sym, minutes): [(t, o, h, l, c, v)]}."""
    def read(sym, lo, hi, minutes=5, take=None):
        if take is not None:
            take()
        if calls is not None:
            calls.append((sym, minutes))
        return [dict(zip(("t", "o", "h", "l", "c", "v"), r)) for r in world.get((sym, minutes), ()) if lo <= r[0] < hi]
    return read


def _half_tick(st, sym, tf, t, pre, post):
    """bars-api's half-tick repair wrote `post` over `pre` at (sym, tf, t): its undo log, and the stored row."""
    c = st.sq._conn()
    c.execute(ip._UNDO_DDL_T.format(table="half_tick_undo"))
    c.execute("INSERT INTO half_tick_undo VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL)",
              (RUN, sym, tf, t, *pre[:5], *post[:4], 1798270811.0))
    c.commit()
    st.put(sym, tf, [(t, *post[:4], pre[4])])


GNS_PRE = (0.3797, 0.3797, 0.3797, 0.3797, 165)
GNS_POST = (0.3798, 0.3798, 0.3798, 0.3798)


def _gns(st, worker_row=GNS_PRE, vendor_row=GNS_POST):
    """bars-api repaired GNS 5m T5 and 1m T1; the worker holds `worker_row` at both; the vendor answers `vendor_row`."""
    st.use("worker")
    if worker_row is not None:
        st.put("GNS", "5", [(T5, *worker_row)])
        st.put("GNS", "1", [(T1, *worker_row)])
    st.use("bars-api")
    _half_tick(st, "GNS", "5", T5, GNS_PRE, GNS_POST)
    _half_tick(st, "GNS", "1", T1, GNS_PRE, GNS_POST)
    return {("GNS", 5): [(T5, *vendor_row, 165)], ("GNS", 1): [(T1, *vendor_row, 165)]}


def _bars_api_run(st, r2, world, monkeypatch, mode="1", **kw):
    monkeypatch.setenv(rp.ENV, mode)
    st.use("bars-api")
    get, put = _io(r2)
    time.sleep(0.05)                                     # what was stored before is before the vendor's answer...
    try:
        return rp.run(get=get, put=put, read=_vendor(world), **kw)
    finally:
        time.sleep(0.05)                                 # ...and what a test stores next is after it


def _worker_apply(st, r2, monkeypatch, mode="1"):
    monkeypatch.setenv(rp.ENV, mode)
    st.use("worker")
    get, put = _io(r2)
    return rp.run_due(get=get, put=put)


def _object(r2):
    idx = json.loads(r2[rp.INDEX_KEY])
    return json.loads(gzip.decompress(r2[idx["objects"][-1]["key"]]))


# ── the rules ────────────────────────────────────────────────────────────────────────────────────────────────────────

def test_the_half_tick_rule_moves_only_a_price_one_tick_low_of_the_vendors_half_tick():
    assert rp.ht_fix(GNS_PRE, GNS_POST) == (GNS_POST, "fix"), "GNS: 0.3797 is the vendor's 0.37975 rounded low"
    assert rp.ht_fix(GNS_POST, GNS_POST) == (None, "same")
    assert rp.ht_fix((0.3796,) * 4, GNS_POST) == (None, "not_this"), "two ticks: another bar, never this defect"
    assert rp.ht_fix((0.3799,) * 4, GNS_POST) == (None, "not_this"), "above the vendor: never lowered"
    assert rp.ht_fix((0.0034, 0.0034, 0.0034, 0.0034), (0.0035,) * 4)[1] == "fix"


def test_the_daily_rule_moves_only_a_two_decimal_copy_of_the_vendors_price():
    arwr = (80.52, 84.06, 78.86, 81.51)
    vendor = (80.52, 84.055, 78.865, 81.51)
    assert rp.d2_fix(arwr, vendor) == (vendor, "fix"), "ARWR 2026-06-30: 84.06 / 78.86 are the vendor's at 2 decimals"
    assert rp.d2_fix(vendor, vendor) == (None, "same")
    assert rp.d2_fix((80.52, 84.10, 78.86, 81.51), vendor) == (None, "not_this"), "another value: left whole"
    assert rp.d2_fix((80.5, 84.06, 78.86, 81.51), vendor) == (None, "not_this"), "80.5 is no copy of 80.52"


def test_the_vendor_check_rule_is_its_own_mend_on_the_same_basis_only():
    held = (100.0, 101.0, 99.0, 100.5, 7_099)
    new, why = rp.vc_fix(held, (100.0, 101.0, 99.0, 100.5, 45_912))
    assert why == "fix" and new[4] == 45_912, "SPY / TSLA 10-21 04:00: the volume the stream missed"
    assert rp.vc_fix(held, (103.0, 104.0, 102.0, 103.5, 45_912)) == (None, "basis"), "3% away: another basis"
    assert rp.vc_fix(held, held) == (None, "same")


# ── the whole channel ────────────────────────────────────────────────────────────────────────────────────────────────

def test_off_by_default_nothing_is_read_published_or_written(st, r2, monkeypatch):
    world = _gns(st)
    calls = []
    st.use("bars-api")
    get, put = _io(r2)
    assert rp.run(get=get, put=put, read=_vendor(world, calls)) is None and not calls and not r2
    st.use("worker")
    assert rp.run_due(get=get, put=put) is None
    assert st.row("GNS", "5", T5)[:4] == GNS_PRE[:4]


def test_a_half_tick_repair_reaches_the_worker_1m_and_5m_and_is_undone(st, r2, monkeypatch):
    world = _gns(st)
    res = _bars_api_run(st, r2, world, monkeypatch)
    assert res["counts"]["half_tick"]["1"]["published"] == 1 and res["counts"]["half_tick"]["5"]["published"] == 1
    obj = _object(r2)
    assert obj["mode"] == "1" and obj["tickers"]["GNS"]["half_tick"]["5"][0][:5] == [T5, *GNS_POST]
    got = _worker_apply(st, r2, monkeypatch)
    assert got["written"] == 2 and got["settled"] == ["GNS"]
    assert st.row("GNS", "5", T5) == (*GNS_POST, 165), "the vendor's price; the worker's own volume"
    assert st.row("GNS", "1", T1) == (*GNS_POST, 165), "and the 1m: the build-pair run never sent one"
    assert rp.runs() == [obj["run"]]
    with pytest.raises(rp.UnknownRun):
        rp.undo("dry-20261227T000000Z")
    assert rp.undo(obj["run"]) == {"restored": 2, "kept": 0}
    assert st.row("GNS", "5", T5)[:4] == GNS_PRE[:4], "undo puts back the worker's own row"


def test_the_vendor_decides_a_key_it_no_longer_answers_as_repaired_never_goes(st, r2, monkeypatch):
    """bars-api's stored value is never copied: the vendor now says 0.3799, so nothing travels."""
    world = _gns(st, vendor_row=(0.3799,) * 4)
    res = _bars_api_run(st, r2, world, monkeypatch)
    assert res["counts"]["half_tick"]["5"] == {"vendor_moved": 1} and res["run"] is None
    assert rp.INDEX_KEY not in r2
    st.use("worker")
    assert st.row("GNS", "5", T5)[:4] == GNS_PRE[:4]


def test_the_worker_takes_only_its_own_defect_never_a_bar_it_lacks(st, r2, monkeypatch):
    world = _gns(st, worker_row=(0.3790, 0.3790, 0.3790, 0.3790, 165))
    st.use("worker")
    st.put("GNS", "5", [(T5, *GNS_POST, 170)])          # the 5m already the vendor's; the 1m another value
    st.sq._conn().execute("DELETE FROM ohlcv WHERE ticker='GNS' AND tf='1'")
    st.sq._conn().commit()
    _bars_api_run(st, r2, world, monkeypatch)
    got = _worker_apply(st, r2, monkeypatch)
    assert got["counts"]["half_tick"]["5"] == {"same": 1} and got["counts"]["half_tick"]["1"] == {"not_held": 1}
    assert got["written"] == 0 and st.row("GNS", "1", T1) is None, "never inserted"


def test_a_worker_row_not_exactly_the_defect_is_left_whole(st, r2, monkeypatch):
    world = _gns(st, worker_row=(0.3797, 0.3801, 0.3797, 0.3797, 165))   # its high is something else
    _bars_api_run(st, r2, world, monkeypatch)
    got = _worker_apply(st, r2, monkeypatch)
    assert got["counts"]["half_tick"]["5"] == {"not_this": 1} and st.row("GNS", "5", T5)[:4] == (0.3797, 0.3801,
                                                                                                    0.3797, 0.3797)


def test_a_sub_cent_row_is_never_touched(st, r2, monkeypatch):
    """bars_regrain's SUBPENNY: 0.0034 -> 0.0035 is the half-tick rule's shape, and still never written."""
    sub_pre, sub_post = (0.0034, 0.0034, 0.0034, 0.0034, 9_000), (0.0035, 0.0035, 0.0035, 0.0035)
    st.use("worker")
    st.put("SUB", "5", [(T5, *sub_pre)])
    st.use("bars-api")
    _half_tick(st, "SUB", "5", T5, sub_pre, sub_post)
    res = _bars_api_run(st, r2, {("SUB", 5): [(T5, *sub_post, 9_000)]}, monkeypatch)
    assert res["counts"]["half_tick"]["5"] == {"subpenny": 1} and res["run"] is None
    (st.tmp / rp.STATE_FILE).unlink()                   # (the ticker is settled: nothing to send) read it again
    with monkeypatch.context() as m2:                    # bars-api's guard gone: the worker's own still holds
        m2.setattr(rp, "_subpenny", lambda row: False)
        assert _bars_api_run(st, r2, {("SUB", 5): [(T5, *sub_post, 9_000)]}, monkeypatch)["tickers_published"] == 1
    got = _worker_apply(st, r2, monkeypatch)
    assert got["counts"]["half_tick"]["5"] == {"subpenny": 1} and st.row("SUB", "5", T5)[:4] == sub_pre[:4]


def test_a_held_or_spike_repaired_key_is_left(st, r2, monkeypatch):
    world = _gns(st)
    _bars_api_run(st, r2, world, monkeypatch)
    monkeypatch.setattr(spike_repair, "repaired_keys", lambda sym, tf, lo, hi: {T5} if tf == "5" else set())
    monkeypatch.setattr(bars_regrain, "_held_keys", lambda c, sym, tf: {T1} if tf == "1" else set())
    got = _worker_apply(st, r2, monkeypatch)
    assert got["counts"]["half_tick"]["5"] == {"held": 1} and got["counts"]["half_tick"]["1"] == {"held": 1}
    assert got["written"] == 0


def test_a_worker_read_newer_than_the_vendors_answer_keeps_its_row_and_is_sent_again(st, r2, monkeypatch):
    world = _gns(st)
    res = _bars_api_run(st, r2, world, monkeypatch)
    at = _object(r2)["tickers"]["GNS"]["half_tick"]["5"][0][-1]
    monkeypatch.setattr(settle_share, "last_read", lambda sym, tf, ymd, led=None: at + 60)
    got = _worker_apply(st, r2, monkeypatch)
    assert got["counts"]["half_tick"]["5"] == {"newer_read": 1} and got["pending"] == ["GNS"] and got["written"] == 0
    assert st.row("GNS", "5", T5)[:4] == GNS_PRE[:4]
    assert res["tickers_published"] == 1
    again = _bars_api_run(st, r2, world, monkeypatch)
    assert again["tickers_published"] == 1, "the worker reported it pending: bars-api reads and sends it again"
    monkeypatch.setattr(settle_share, "last_read", lambda sym, tf, ymd, led=None: None)
    assert _worker_apply(st, r2, monkeypatch)["settled"] == ["GNS"]
    assert _bars_api_run(st, r2, world, monkeypatch)["tickers_read"] == 0, "settled: never read again"


def test_a_worker_series_written_after_the_vendors_answer_is_newer(st, r2, monkeypatch):
    world = _gns(st)
    _bars_api_run(st, r2, world, monkeypatch)
    st.use("worker")
    st.put("GNS", "5", [(T5 + 300, 0.38, 0.38, 0.38, 0.38, 10)])     # a write after the read: the series' rev moves
    got = _worker_apply(st, r2, monkeypatch)
    assert got["counts"]["half_tick"]["5"] == {"newer_read": 1}
    assert got["counts"]["half_tick"]["1"] == {"would_write": 1}, "the 1m series was not written since"


def test_dry_counts_per_timeframe_and_writes_nothing_and_a_worker_on_1_never_applies_it(st, r2, monkeypatch):
    world = _gns(st)
    res = _bars_api_run(st, r2, world, monkeypatch, mode="dry")
    assert _object(r2)["mode"] == "dry" and res["counts"]["half_tick"]["1"] == {"published": 1}
    got = _worker_apply(st, r2, monkeypatch, mode="dry")
    assert got["write"] is False and got["counts"]["half_tick"] == {"1": {"would_write": 1}, "5": {"would_write": 1}}
    assert st.row("GNS", "5", T5)[:4] == GNS_PRE[:4] and rp.runs() == []
    assert _worker_apply(st, r2, monkeypatch, mode="1") == {"mode": "1", "applied": True}, "built dry: not applied"
    assert st.row("GNS", "5", T5)[:4] == GNS_PRE[:4]


def test_a_vendor_check_correction_of_a_1m_reaches_the_worker(st, r2, monkeypatch):
    t = _ts((2026, 12, 2), 4, 0)
    st.use("worker")
    st.put("SPY", "1", [(t, 600.0, 600.5, 599.5, 600.2, 7_099)])
    st.use("bars-api")
    c = st.sq._conn()
    for ddl in vcm._DDL:
        c.execute(ddl)
    c.execute("INSERT INTO vendor_check_log VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL)",
              (20261202, "SPY", "1", t, 600.0, 600.5, 599.5, 600.2, 7_099, 600.0, 600.5, 599.5, 600.2, 45_912))
    c.commit()
    st.put("SPY", "1", [(t, 600.0, 600.5, 599.5, 600.2, 45_912)])
    _bars_api_run(st, r2, {("SPY", 1): [(t, 600.0, 600.5, 599.5, 600.2, 45_912)]}, monkeypatch)
    got = _worker_apply(st, r2, monkeypatch)
    assert got["counts"]["vendor_check"]["1"] == {"would_write": 1}
    assert st.row("SPY", "1", t) == (600.0, 600.5, 599.5, 600.2, 45_912)


def _d_pack(r2, rows):
    pb = fmt.PackBuilder("D", asof="2026-12-24", build="B1", depth=60000)
    for sym, bars in sorted(rows.items()):
        pb.add_served(sym, bars)
    data = pb.finish()
    import hashlib
    r2["ffseed/B1/D.ffs"] = data
    r2[pr.MAIN_MANIFEST] = json.dumps({"build": "B1", "asof": "2026-12-24", "ext": {}, "tfs": {
        "D": {"key": "ffseed/B1/D.ffs", "sha256": hashlib.sha256(data).hexdigest(), "symbols": len(rows)}}}).encode()


def test_the_worker_s_two_decimal_dailies_become_the_vendors(st, r2, monkeypatch):
    arwr2 = (80.52, 84.06, 78.86, 81.51, 2_715_683)
    arwr4 = (80.52, 84.055, 78.865, 81.51, 2_715_683)
    st.use("worker")
    st.put("ARWR", "D", [(20260630, *arwr2), (20260701, 81.0, 82.0, 80.0, 81.5, 1_000)])
    st.use("bars-api")
    st.put("ARWR", "D", [(20260630, *arwr4), (20260701, 81.0, 82.0, 80.0, 81.5, 1_000)])
    _d_pack(r2, {"ARWR": [{"t": "2026-06-30", "o": 80.52, "h": 84.06, "l": 78.86, "c": 81.51, "v": 2_715_683},
                          {"t": "2026-07-01", "o": 81.0, "h": 82.0, "l": 80.0, "c": 81.5, "v": 1_000}]})
    asked = []
    vend = lambda sym, frm, to: asked.append(sym) or {20260630: arwr4, 20260701: (81.0, 82.0, 80.0, 81.5, 1_000)}  # noqa
    res = _bars_api_run(st, r2, {}, monkeypatch, vendor_daily=vend)
    assert asked == ["ARWR"] and res["counts"]["d_precision"]["D"] == {"candidates": 1, "published": 1}
    assert res["d"] == {"cursor": "ARWR", "done": True}
    got = _worker_apply(st, r2, monkeypatch)
    assert got["counts"]["d_precision"]["D"] == {"would_write": 1}
    assert st.row("ARWR", "D", 20260630) == arwr4, "the next D pack carries 84.055"
    assert rp.undo(got["run"])["restored"] == 1 and st.row("ARWR", "D", 20260630) == arwr2


def test_a_ledgered_date_is_left(st, r2, monkeypatch):
    arwr4 = (80.52, 84.055, 78.865, 81.51, 2_715_683)
    st.use("worker")
    st.put("ARWR", "D", [(20260630, 80.52, 84.06, 78.86, 81.51, 2_715_683)])
    st.use("bars-api")
    st.put("ARWR", "D", [(20260630, *arwr4)])
    _d_pack(r2, {"ARWR": [{"t": "2026-06-30", "o": 80.52, "h": 84.06, "l": 78.86, "c": 81.51, "v": 2_715_683}]})
    monkeypatch.setattr(daily_precision_heal, "_ledgered", lambda s: frozenset({"2026-06-30"}))
    res = _bars_api_run(st, r2, {}, monkeypatch, vendor_daily=lambda s, a, b: {20260630: arwr4})
    assert res["counts"]["d_precision"]["D"] == {"candidates": 1, "ledgered": 1} and res["run"] is None


def test_the_run_is_bounded_by_tickers_and_vendor_calls(st, r2, monkeypatch):
    world = _gns(st)
    for sym in ("AAA", "BBB"):
        _half_tick(st, sym, "5", T5, GNS_PRE, GNS_POST)
        world[(sym, 5)] = [(T5, *GNS_POST, 165)]
    monkeypatch.setenv(rp.ENV + "_TICKERS", "1")
    assert _bars_api_run(st, r2, world, monkeypatch)["tickers_read"] == 1
    monkeypatch.setenv(rp.ENV + "_TICKERS", "50")
    monkeypatch.setenv(rp.ENV + "_CALLS", "1")
    res = _bars_api_run(st, r2, world, monkeypatch)
    assert res["calls"] == 1 and res["ended"] == "calls"


def test_an_unreadable_split_record_starts_nothing(st, r2, monkeypatch):
    world = _gns(st)
    monkeypatch.setattr(bars_regrain, "_split_pending", lambda: None)
    assert _bars_api_run(st, r2, world, monkeypatch)["refused"] and rp.INDEX_KEY not in r2


def test_census_counts_the_backlog_per_timeframe_with_no_vendor_read(st, r2, monkeypatch):
    _gns(st)
    st.use("bars-api")
    got = rp.census()
    assert got["half_tick"] == {"1": 1, "5": 1} and got["tickers"] == 1
    c = st.sq._conn()                                    # a key written over since the repair is not its correction
    c.execute("UPDATE ohlcv SET c = 0.3800 WHERE ticker='GNS' AND tf='1'")
    c.commit()
    assert rp.census()["half_tick"] == {"5": 1}


# ── when ────────────────────────────────────────────────────────────────────────────────────────────────────────────

def test_bars_api_runs_only_in_quiet_hours_after_the_nights_pair_and_never_beside_a_settle(st, r2, monkeypatch):
    monkeypatch.setenv(rp.ENV, "dry")
    get, _put = _io(r2)
    night = datetime(2026, 12, 1, 23, 0, tzinfo=ET)
    monkeypatch.setattr(pr, "_settle_busy", lambda now: False)
    monkeypatch.setattr(pr, "pair_done", lambda get: True)
    assert rp.due(night, get)
    assert not rp.due(datetime(2026, 12, 1, 11, 0, tzinfo=ET), get), "RTH: never"
    monkeypatch.setattr(pr, "_settle_busy", lambda now: True)
    assert not rp.due(night, get), "the settle is due or running"
    monkeypatch.setattr(pr, "_settle_busy", lambda now: False)
    monkeypatch.setenv("PACK_RECONCILE", "1")
    monkeypatch.setattr(pr, "pair_done", lambda get: False)
    assert not rp.due(night, get), "the night's build pair is compared first"
    monkeypatch.setattr(pr, "pair_done", lambda get: True)
    pr._running.set()
    try:
        assert not rp.due(night, get), "never beside pack_reconcile's run"
    finally:
        pr._running.clear()


def test_a_step_runs_on_the_leader_only_and_holds_pack_reconciles_own_run_flag(st, r2, monkeypatch):
    from api.services import bars_api_roles
    get, put = _io(r2)
    seen = []
    monkeypatch.setattr(rp, "due", lambda now, get: True)
    monkeypatch.setattr(rp, "run", lambda **k: seen.append((pr._running.is_set(), rp._running.is_set(), k["window"]())))
    night, noon = datetime(2026, 12, 1, 23, 0, tzinfo=ET), datetime(2026, 12, 1, 12, 0, tzinfo=ET)
    go = lambda clock: rp.step(night, get=get, put=put, background=False, clock=lambda: clock)  # noqa: E731
    monkeypatch.setattr(bars_api_roles, "is_follower", lambda: False)
    assert go(night) is False and not seen, "off"
    monkeypatch.setenv(rp.ENV, "dry")
    assert go(night) is True and go(noon) is True
    assert seen == [(True, True, True), (True, True, False)], "both flags held; the window closes under a run at noon"
    assert not pr._running.is_set() and not rp._running.is_set()
    monkeypatch.setattr(bars_api_roles, "is_follower", lambda: True)
    assert go(night) is False and len(seen) == 2


def test_the_reconcile_loop_steps_the_repairs_after_its_own_step(monkeypatch):
    order, naps = [], []

    def nap(_s):
        naps.append(1)
        if len(naps) > 1:
            raise SystemExit
    monkeypatch.setattr(pr.time, "sleep", nap)
    monkeypatch.setattr(pr, "step", lambda *a, **k: order.append("pair"))
    monkeypatch.setattr(rp, "step", lambda *a, **k: order.append("repairs"))
    with pytest.raises(SystemExit):
        pr._loop()
    assert order == ["pair", "repairs"]


def test_the_worker_applies_in_the_window_and_never_in_the_session(st, r2, monkeypatch):
    world = _gns(st)
    _bars_api_run(st, r2, world, monkeypatch)
    monkeypatch.setattr(pr, "_in_session", lambda now=None: True)
    assert _worker_apply(st, r2, monkeypatch) is None
    monkeypatch.setattr(pr, "_in_session", lambda now=None: False)
    monkeypatch.setattr(spike_share, "due", lambda now=None: None)
    assert _worker_apply(st, r2, monkeypatch) is None
    st.use("worker")
    assert st.row("GNS", "5", T5)[:4] == GNS_PRE[:4]


def test_the_repairs_apply_runs_first_in_the_share_steps(monkeypatch):
    from api.services import ffseed, one_writer, ffseed_basis_reread
    order = []
    monkeypatch.setattr(rp, "run_due", lambda *a, **k: order.append("repairs"))
    monkeypatch.setattr(pr, "run_due", lambda *a, **k: order.append("reconcile"))
    monkeypatch.setattr(settle_share, "run_due", lambda *a, **k: order.append("settle"))
    monkeypatch.setattr(one_writer, "reread_due", lambda *a, **k: None)
    monkeypatch.setattr(ffseed_basis_reread, "run_due", lambda *a, **k: None)
    monkeypatch.setattr(spike_share, "run_due", lambda *a, **k: order.append("spike"))
    ffseed.share_steps()
    assert order == ["repairs", "reconcile", "settle", "spike"]


def test_pair_done_names_the_published_pair_in_this_mode(st, r2, monkeypatch):
    get, _put = _io(r2)
    monkeypatch.setenv("PACK_RECONCILE", "1")
    monkeypatch.setenv("PACK_RECONCILE_ADOPT", "dry")
    assert not pr.pair_done(get), "no manifest"
    r2[pr.MAIN_MANIFEST] = json.dumps({"build": "B1", "tfs": {}}).encode()
    r2[pr.ETH_MANIFEST] = json.dumps({"build": "E1", "tfs": {}}).encode()
    assert not pr.pair_done(get)
    pr._write_json(pr._DONE_FILE, {"marker": "1|B1|E1", "ok": True})
    assert pr.pair_done(get)
    pr._write_json(pr._DONE_FILE, {"marker": "1|B1|E1", "failed": True, "failures": 1})
    assert not pr.pair_done(get), "a failed run still owes a retry"


# ── the candle is the vendor's, exactly ──────────────────────────────────────────────────────────────────────────────

def _low(v):
    """The price one tick under `v`, when the half tick between them rounds low (the stored defect); else None."""
    s = round(v - 0.0001, 4)
    return s if ip.half_tick_low(s, v) else None


HALF = [v for v in (round(0.30 + k * 0.0001, 4) for k in range(400)) if _low(v)]


def test_a_rule_answers_the_vendors_four_prices_exactly_or_leaves_the_row_whole():
    """4,000 random bars per rule: whatever is written IS the vendor's bar at 4 decimals, never a mix of two bars."""
    rnd = random.Random(20261227)
    wrote = {"ht": 0, "d2": 0, "vc": 0}
    for _ in range(4000):
        l, o, c, h = sorted(rnd.sample(HALF, 4))
        v = (o, h, l, c)
        have = tuple(rnd.choice((x, _low(x), _low(x), x if rnd.random() < 0.95 else round(x + rnd.choice((-3, 2)) * 0.0001, 4)))
                     for x in v)
        new, why = rp.ht_fix(have, v)
        assert new is None or new == v, (have, v, new)
        assert (why == "not_this") == any(a not in (x, _low(x)) for a, x in zip(have, v)), (have, v, why)
        wrote["ht"] += new is not None
        l, o, c, h = sorted(round(rnd.uniform(20, 21), 4) for _ in range(4))
        v = (o, h, l, c)
        have = tuple(rnd.choice((x, round(x, 2), round(x, 2), x if rnd.random() < 0.95 else round(x + rnd.choice((-0.02, 0.02)), 4)))
                     for x in v)
        new, why = rp.d2_fix(have, v)
        assert new is None or new == v, (have, v, new)
        assert (why == "not_this") == any(abs(a - x) > 0.0050001 for a, x in zip(have, v)), (have, v, why)
        wrote["d2"] += new is not None
        jig = lambda x: round(x + rnd.choice((0, 0, 0.01, -0.01)), 4)  # noqa: E731
        ho, hc = jig(o), jig(c)
        held = (ho, max(ho, hc, jig(h)), min(ho, hc, jig(l)), hc, rnd.randrange(1, 9_999))
        new, _why = rp.vc_fix(held, (*v, 5_000))
        if new is not None:
            wrote["vc"] += 1
            assert (new[0], new[3], new[4]) == (o, c, 5_000), "the vendor's open, close and volume"
            assert new[1] == (h if h <= held[1] else max(held[1], o, c)), "its high, unless its wick is longer than ours"
            assert new[2] == (l if l >= held[2] else min(held[2], o, c)), "and its low"
    assert min(wrote.values()) > 500, wrote


def test_after_the_bridge_the_worker_bars_api_and_the_vendor_hold_one_bar_at_every_timeframe(st, r2, monkeypatch):
    """1m, 5m and the 15m / 30m / 60m made of the vendor's own 5m: the row the next pack is built from is the row
    /api/bars serves and the vendor answers, all four prices, at every key."""
    def bars(t0, step, n, k0):
        out = []
        for i in range(n):
            l, o, c, h = HALF[k0 + i], HALF[k0 + i + 3], HALF[k0 + i + 5], HALF[k0 + i + 9]
            out.append((t0 + i * step, o, h, l, c, 100 + i))
        return out
    five, ones = bars(T1, 300, 24, 0), bars(T1, 60, 30, 40)
    as_dict = lambda rows: [dict(zip(("t", "o", "h", "l", "c", "v"), r)) for r in rows]  # noqa: E731
    as_row = lambda b: (int(b["t"]), b["o"], b["h"], b["l"], b["c"], b["v"])  # noqa: E731
    fifteen = bars_fetch._resample_derived("15", as_dict(five))
    want = {"1": ones, "5": five, "15": [as_row(b) for b in fifteen],
            "30": [as_row(b) for b in bars_fetch._resample_derived("30", fifteen)],
            "60": [as_row(b) for b in bars_fetch._resample_derived("60", fifteen)]}
    pre = {tf: [(r[0], *(_low(x) for x in r[1:5]), r[5]) for r in rows] for tf, rows in want.items()}
    st.use("worker")
    for tf, rows in pre.items():
        st.put("CIRC", tf, rows)
    st.use("bars-api")
    for tf, rows in want.items():
        for old, new in zip(pre[tf], rows):
            _half_tick(st, "CIRC", tf, new[0], old[1:], new[1:5])
    _bars_api_run(st, r2, {("CIRC", 5): five, ("CIRC", 1): ones, ("CIRC", 15): want["15"]}, monkeypatch)
    got = _worker_apply(st, r2, monkeypatch)
    n = sum(len(r) for r in want.values())
    assert n == 30 + 24 + 8 + 4 + len(want["60"]) and got["written"] == n and got["raced"] == 0
    for tf, rows in want.items():
        st.use("worker")
        mine = [st.row("CIRC", tf, r[0])[:4] for r in rows]
        st.use("bars-api")
        assert mine == [st.row("CIRC", tf, r[0])[:4] for r in rows] == [r[1:5] for r in rows], tf


def _vendor_check(st, sym, tf, t, pre, post, night=20261202):
    c = st.sq._conn()
    for ddl in vcm._DDL:
        c.execute(ddl)
    c.execute("INSERT INTO vendor_check_log VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL)", (night, sym, tf, t, *pre, *post))
    c.commit()
    st.put(sym, tf, [(t, *post)])


def test_two_repairs_of_one_series_are_both_applied_and_dry_said_so(st, r2, monkeypatch):
    """Every kind is judged before any is written: the half tick's write must not make the vendor check's key of the
    same series read as newer. And a dry says exactly what `1` then writes."""
    world = _gns(st)
    t = T5 + 300
    st.use("worker")
    st.put("GNS", "5", [(T5, *GNS_PRE), (t, 0.38, 0.38, 0.38, 0.38, 100)])
    st.use("bars-api")
    _vendor_check(st, "GNS", "5", t, (0.38, 0.38, 0.38, 0.38, 100), (0.38, 0.38, 0.38, 0.38, 9_000))
    world[("GNS", 5)].append((t, 0.38, 0.38, 0.38, 0.38, 9_000))
    _bars_api_run(st, r2, world, monkeypatch, mode="dry")
    dry = _worker_apply(st, r2, monkeypatch, mode="dry")
    assert dry["planned"] == 3 and dry["written"] == 0
    _bars_api_run(st, r2, world, monkeypatch)
    got = _worker_apply(st, r2, monkeypatch)
    assert got["counts"] == dry["counts"] and got["written"] == 3 and got["settled"] == ["GNS"]
    assert st.row("GNS", "5", t)[4] == 9_000 and st.row("GNS", "5", T5)[:4] == GNS_POST


def test_a_vendor_check_key_the_vendor_has_moved_since_never_goes(st, r2, monkeypatch):
    t = _ts((2026, 12, 2), 4, 0)
    st.use("bars-api")
    _vendor_check(st, "SPY", "1", t, (600.0, 600.5, 599.5, 600.2, 7_099), (600.0, 600.5, 599.5, 600.2, 45_912))
    res = _bars_api_run(st, r2, {("SPY", 1): [(t, 600.0, 600.5, 599.5, 600.3, 52_000)]}, monkeypatch)
    assert res["counts"]["vendor_check"]["1"] == {"vendor_moved": 1} and res["run"] is None


# ── nothing is lost, and nothing newer is overwritten ────────────────────────────────────────────────────────────────

def test_a_series_written_since_the_vendors_answer_is_left_even_when_our_ledger_read_is_older(st, r2, monkeypatch):
    """The ledger names the night's own pass; a later write (the pre-open re-read, a share) is in `rev` alone."""
    world = _gns(st)
    _bars_api_run(st, r2, world, monkeypatch)
    at = _object(r2)["tickers"]["GNS"]["half_tick"]["5"][0][-1]
    monkeypatch.setattr(settle_share, "last_read", lambda sym, tf, ymd, led=None: at - 3600)
    st.use("worker")
    st.put("GNS", "5", [(T5 + 300, 0.38, 0.38, 0.38, 0.38, 10)])
    got = _worker_apply(st, r2, monkeypatch)
    assert got["counts"]["half_tick"]["5"] == {"newer_read": 1} and got["pending"] == ["GNS"]
    assert st.row("GNS", "5", T5)[:4] == GNS_PRE[:4]


def test_a_row_written_between_the_judging_and_the_write_keeps_its_value_and_is_sent_again(st, r2, monkeypatch):
    world = _gns(st)
    _bars_api_run(st, r2, world, monkeypatch)
    real = rp.write_series

    def raced(sym, tf, run_id, kind, plan, seen):
        if tf == "5":
            c = st.sq._conn()
            c.execute("UPDATE ohlcv SET c=0.39, h=0.39 WHERE ticker='GNS' AND tf='5'")
            c.commit()
        return real(sym, tf, run_id, kind, plan, seen)
    monkeypatch.setattr(rp, "write_series", raced)
    got = _worker_apply(st, r2, monkeypatch)
    assert (got["written"], got["raced"], got["pending"], got["settled"]) == (1, 1, ["GNS"], [])
    assert st.row("GNS", "5", T5)[:4] == (0.3797, 0.39, 0.3797, 0.39), "compare-and-set: the other writer's row stands"
    n = st.sq._conn().execute(f"SELECT COUNT(*) FROM {rp.UNDO_TABLE} WHERE tf='5'").fetchone()[0]
    assert n == 0, "and nothing is logged for a row never written"


def test_a_key_repaired_again_is_sent_again(st, r2, monkeypatch):
    """The same key, a new value: the records' fingerprint names the values, not the keys alone."""
    t = _ts((2026, 12, 2), 4, 0)
    one, two, three = (600.0, 600.5, 599.5, 600.2, 7_099), (600.0, 600.5, 599.5, 600.2, 45_912), (600.0, 600.5, 599.5, 600.2, 60_000)
    st.use("worker")
    st.put("SPY", "1", [(t, *one)])
    st.use("bars-api")
    _vendor_check(st, "SPY", "1", t, one, two)
    _bars_api_run(st, r2, {("SPY", 1): [(t, *two)]}, monkeypatch)
    assert _worker_apply(st, r2, monkeypatch)["written"] == 1
    st.use("bars-api")
    _vendor_check(st, "SPY", "1", t, two, three, night=20261203)
    assert _bars_api_run(st, r2, {("SPY", 1): [(t, *three)]}, monkeypatch)["tickers_published"] == 1
    assert _worker_apply(st, r2, monkeypatch)["written"] == 1 and st.row("SPY", "1", t) == three


def test_a_failed_read_of_the_index_never_drops_an_object_the_worker_has_not_applied(st, r2, monkeypatch):
    world = _gns(st)
    monkeypatch.setenv(rp.ENV + "_TICKERS", "1")
    _half_tick(st, "AAA", "5", T5, GNS_PRE, GNS_POST)
    world[("AAA", 5)] = [(T5, *GNS_POST, 165)]
    monkeypatch.setenv(rp.ENV, "1")
    _get, put = _io(r2)
    blind = lambda k: None if k == rp.INDEX_KEY else r2.get(k)  # noqa: E731  (data_sync.get_bytes: an error is None)
    for _ in range(2):
        assert rp.run(get=blind, put=put, read=_vendor(world))["tickers_published"] == 1
    assert len(json.loads(r2[rp.INDEX_KEY])["objects"]) == 2


ARWR2, ARWR4 = (80.52, 84.06, 78.86, 81.51, 2_715_683), (80.52, 84.055, 78.865, 81.51, 2_715_683)


def _dailies(st, r2, syms):
    """`syms`' 2026-06-30 bar: 2-decimal on the worker (and in the D pack it built), 4-decimal on bars-api."""
    for which, row in (("worker", ARWR2), ("bars-api", ARWR4)):
        st.use(which)
        for s in syms:
            st.put(s, "D", [(20260630, *row)])
    _d_pack(r2, {s: [dict(zip(("t", "o", "h", "l", "c", "v"), ("2026-06-30", *ARWR2)))] for s in syms})


def test_a_daily_the_worker_left_pending_is_sent_again_though_the_cursor_has_passed_it(st, r2, monkeypatch):
    """A D series is written every night, so its read is often the older one: the cursor must not leave it behind."""
    _dailies(st, r2, ["ARWR"])
    vend = lambda s, a, b: {20260630: ARWR4}  # noqa: E731
    assert _bars_api_run(st, r2, {}, monkeypatch, vendor_daily=vend)["d"]["done"] is True
    st.use("worker")
    st.put("ARWR", "D", [(20261224, 81.0, 82.0, 80.0, 81.5, 1_000)])      # the night's own daily: `rev` moves
    got = _worker_apply(st, r2, monkeypatch)
    assert got["counts"]["d_precision"]["D"] == {"newer_read": 1} and got["pending"] == ["ARWR"]
    again = _bars_api_run(st, r2, {}, monkeypatch, vendor_daily=vend)
    assert again["tickers_published"] == 1 and again["backlog"]["daily"]["again"] == 0
    assert _worker_apply(st, r2, monkeypatch)["written"] == 1 and st.row("ARWR", "D", 20260630) == ARWR4
    assert _bars_api_run(st, r2, {}, monkeypatch, vendor_daily=vend)["tickers_published"] == 0, "settled: never again"


def test_a_worker_whose_corrections_ledger_is_not_loaded_leaves_the_daily_pending(st, r2, monkeypatch):
    _dailies(st, r2, ["ARWR"])
    _bars_api_run(st, r2, {}, monkeypatch, vendor_daily=lambda s, a, b: {20260630: ARWR4})
    monkeypatch.setattr(daily_precision_heal, "_ledgered", lambda s: None)
    got = _worker_apply(st, r2, monkeypatch)
    assert got["counts"]["d_precision"]["D"] == {"ledger_unread": 1} and got["pending"] == ["ARWR"]
    assert st.row("ARWR", "D", 20260630) == ARWR2


def test_a_daily_the_vendor_does_not_answer_as_the_packs_two_decimals_never_goes(st, r2, monkeypatch):
    """bars-api's own 4-decimal value only names the candidate: the vendor's fresh bar decides."""
    _dailies(st, r2, ["ARWR"])
    res = _bars_api_run(st, r2, {}, monkeypatch, vendor_daily=lambda s, a, b: {20260630: (40.26, 42.0275, 39.4325, 40.755, 9)})
    assert res["counts"]["d_precision"]["D"] == {"candidates": 1, "vendor_moved": 1} and res["run"] is None


def test_one_unread_daily_pack_never_moves_the_cursor_past_the_other(st, r2, monkeypatch):
    """main and ext are one cursor: with one of them unreadable tonight, its symbols would be passed for good."""
    _dailies(st, r2, ["ARWR"])
    main = json.loads(r2[pr.MAIN_MANIFEST])
    main["ext"] = {"D": dict(main["tfs"]["D"], key="ffseed/B1/ext-D.ffs")}
    r2[pr.MAIN_MANIFEST] = json.dumps(main).encode()
    vend = lambda s, a, b: {20260630: ARWR4}  # noqa: E731
    res = _bars_api_run(st, r2, {}, monkeypatch, vendor_daily=vend)
    assert res["ended"] == "pack_unread" and res["d"] == {"cursor": "", "done": False} and res["run"] is None
    r2["ffseed/B1/ext-D.ffs"] = r2["ffseed/B1/D.ffs"]
    assert _bars_api_run(st, r2, {}, monkeypatch, vendor_daily=vend)["d"] == {"cursor": "ARWR", "done": True}


def test_bars_api_owes_a_daily_while_its_corrections_ledger_is_not_loaded(st, r2, monkeypatch):
    _dailies(st, r2, ["ARWR"])
    vend = lambda s, a, b: {20260630: ARWR4}  # noqa: E731
    with monkeypatch.context() as m2:
        m2.setattr(daily_precision_heal, "_ledgered", lambda s: None)
        res = _bars_api_run(st, r2, {}, monkeypatch, vendor_daily=vend)
    assert res["run"] is None and res["calls"] == 0 and res["backlog"]["daily"]["again"] == 1
    assert _bars_api_run(st, r2, {}, monkeypatch, vendor_daily=vend)["tickers_published"] == 1


def test_a_ticker_whose_split_is_pending_is_left_and_named_apart(st, r2, monkeypatch):
    world = _gns(st)
    _dailies(st, r2, ["ARWR"])
    monkeypatch.setattr(bars_regrain, "_split_pending", lambda: {"GNS", "ARWR"})
    res = _bars_api_run(st, r2, world, monkeypatch, vendor_daily=lambda s, a, b: {20260630: ARWR4})
    assert res["run"] is None and res["calls"] == 0
    assert res["backlog"]["keys"] == {"total": 2, "decided": 0, "in_flight": 0, "split_pending": 2, "failing": 0, "left": 0}
    assert res["backlog"]["nights_left"] == 0 and res["counts"]["d_precision"]["D"]["split_pending"] == 1


def test_a_date_the_workers_own_corrections_ledger_names_is_left(st, r2, monkeypatch):
    _dailies(st, r2, ["ARWR"])
    _bars_api_run(st, r2, {}, monkeypatch, vendor_daily=lambda s, a, b: {20260630: ARWR4})
    monkeypatch.setattr(daily_precision_heal, "_ledgered", lambda s: frozenset({"2026-06-30"}))
    got = _worker_apply(st, r2, monkeypatch)
    assert got["counts"]["d_precision"]["D"] == {"ledgered": 1} and got["settled"] == ["ARWR"]
    assert st.row("ARWR", "D", 20260630) == ARWR2


def test_the_nights_own_ledger_read_is_asked_from_one_read_of_the_file(st, r2, monkeypatch):
    """A read that found the row right writes nothing, so only the ledger knows it. The file names every symbol: it is
    read once an object, not once a session of every series."""
    world = _gns(st)
    _bars_api_run(st, r2, world, monkeypatch)
    at = _object(r2)["tickers"]["GNS"]["half_tick"]["5"][0][-1]
    from api.services import ffseed_intraday
    with open(ffseed_intraday._ledger_path(), "w", encoding="ascii") as f:
        json.dump({"asof": "2026-12-24", "tfs": {"5": {"GNS": [1, "2026-12-01", at + 60]}}}, f)
    assert settle_share.last_read("GNS", "5", 20261201) == at + 60 == settle_share.last_read(
        "GNS", "5", 20261201, settle_share.read_ledger())
    reads, real = [], settle_share.read_ledger
    monkeypatch.setattr(settle_share, "read_ledger", lambda: reads.append(1) or real())
    got = _worker_apply(st, r2, monkeypatch)
    assert got["counts"]["half_tick"] == {"1": {"would_write": 1}, "5": {"newer_read": 1}} and reads == [1]


def test_a_failed_daily_read_is_owed_and_the_cursor_goes_on_until_the_vendor_stops_answering(st, r2, monkeypatch):
    syms = [f"S{i:02d}" for i in range(9)]
    _dailies(st, r2, syms)
    bad = {"S03"}

    def vend(s, a, b):
        if s in bad:
            raise OSError("page")
        return {20260630: ARWR4}
    res = _bars_api_run(st, r2, {}, monkeypatch, vendor_daily=vend)
    assert res["ended"] == "done" and res["tickers_published"] == 8 and res["backlog"]["daily"]["again"] == 1
    for _ in range(rp.GIVE_UP - 1):
        assert _bars_api_run(st, r2, {}, monkeypatch, vendor_daily=vend)["counts"]["d_precision"]["D"]["failed_tickers"] == 1
    res = _bars_api_run(st, r2, {}, monkeypatch, vendor_daily=vend)
    assert res["calls"] == 0 and res["backlog"]["daily"]["again"] == 1, "asked GIVE_UP times: it waits, still owed"
    monkeypatch.setattr(rp, "NIGHT_S", 0.0)
    assert _bars_api_run(st, r2, {}, monkeypatch, vendor_daily=vend)["calls"] == 1, "and is asked again another night"
    (st.tmp / rp.STATE_FILE).unlink()
    bad.update(syms)
    res = _bars_api_run(st, r2, {}, monkeypatch, vendor_daily=vend)
    assert res["ended"] == "failed" and res["calls"] == rp.FAILS_IN_A_ROW and res["d"]["done"] is False


def test_the_worker_applies_every_waiting_object_its_rows_budget_holds_whole(st, r2, monkeypatch):
    world = _gns(st)
    for sym in ("AAA", "BBB"):
        st.use("worker")
        st.put(sym, "5", [(T5, *GNS_PRE)])
        st.use("bars-api")
        _half_tick(st, sym, "5", T5, GNS_PRE, GNS_POST)
        world[(sym, 5)] = [(T5, *GNS_POST, 165)]
    monkeypatch.setenv(rp.ENV + "_TICKERS", "1")
    for _ in range(3):
        _bars_api_run(st, r2, world, monkeypatch)        # AAA (1 row), BBB (1), GNS (2)
    monkeypatch.setenv(rp.ENV + "_APPLY_ROWS", "3")
    got = _worker_apply(st, r2, monkeypatch)
    assert got["settled"] == ["BBB"] and got["objects_left"] == 1 and got["cut"] is False, "GNS's two rows do not fit"
    assert got["total"]["rows_written"] == 2 and got["total"]["not_ready"] == ["1 objects wait"], "over both objects"
    got = _worker_apply(st, r2, monkeypatch)
    assert got["settled"] == ["GNS"] and got["written"] == 2 and got["objects_left"] == 0
    assert _worker_apply(st, r2, monkeypatch) == {"mode": "1", "applied": True}


def test_the_two_services_clocks_are_never_trusted_to_the_second(st, r2, monkeypatch):
    """The vendor's instant is bars-api's clock, `rev` the worker's: a worker write 30 s "before" the answer may be
    after it."""
    monkeypatch.setattr(rp, "SKEW_S", 60.0)
    world = _gns(st)
    _bars_api_run(st, r2, world, monkeypatch)
    rows = _object(r2)["tickers"]["GNS"]["half_tick"]["5"]
    st.use("worker")
    assert rp.plan_series("GNS", "5", "half_tick", rows)[1] == {"newer_read": 1}
    later = [r[:-1] + [r[-1] + 61] for r in rows]
    assert rp.plan_series("GNS", "5", "half_tick", later)[1] == {"would_write": 1}


# ── the backlog, in nights ───────────────────────────────────────────────────────────────────────────────────────────

def test_runs_and_nights_left_at_the_budgets():
    cap = {"tickers": 200, "calls": 1000, "rows": 250_000, "d_tickers": 1500}
    assert rp.runs_left(cap, tickers=0, keys=0) == 0
    assert rp.runs_left(cap, tickers=696, keys=356_883) == 4, "12-27: 696 tickers at 200 a run"
    assert rp.runs_left(cap, tickers=696, keys=356_883, pace=100) == 7, "a run its calls ended read 100"
    assert rp.runs_left(cap, tickers=10, keys=600_000) == 3, "the rows cap binds"
    assert rp.runs_left(cap, tickers=0, keys=0, d_symbols=11_000, d_tickers=9_000) == 9, "one read per candidate"
    assert rp.runs_left(cap, tickers=0, keys=0, d_symbols=11_000, d_tickers=100) == 8
    assert [rp.nights(r, 3, 10) for r in (0, 1, 3, 4, 13, 14)] == [0, 1, 1, 2, 2, 3]
    late = datetime(2026, 12, 2, 3, 0, tzinfo=ET)
    assert rp._runs_fit(late, 300.0) == 5, "03:00 to 03:55 ET, ten minutes a run"
    assert rp._runs_fit(datetime(2026, 12, 2, 3, 57, tzinfo=ET), 300.0) == 0
    assert rp._runs_fit(datetime(2026, 12, 25, 12, 0, tzinfo=ET), 300.0) > 100, "a closed day is quiet all day"


@pytest.mark.parametrize("mode", ["dry", "1"])
def test_every_run_says_what_is_left_and_how_many_nights_it_needs(st, r2, monkeypatch, mode, caplog):
    world = _gns(st)
    for sym in ("AAA", "BBB", "CCC"):
        _half_tick(st, sym, "5", T5, GNS_PRE, GNS_POST)
        world[(sym, 5)] = [(T5, *GNS_POST, 165)]
    _dailies(st, r2, ["ARWR", "D1", "D2"])
    monkeypatch.setenv(rp.ENV + "_TICKERS", "2")
    late = lambda: datetime(2026, 12, 2, 3, 50, tzinfo=ET)  # noqa: E731
    vend = lambda s, a, b: {20260630: ARWR4}  # noqa: E731
    got = _bars_api_run(st, r2, world, monkeypatch, mode=mode, vendor_daily=vend, clock=late)["backlog"]
    assert got["keys"] == {"total": 5, "decided": 0, "in_flight": 2, "split_pending": 0, "failing": 0, "left": 3}
    assert got["keys_published"] == 2 and got["not_ready"] == [
        "3 keys not sent yet", "2 keys sent, the worker has not reported them", "3 daily symbols not compared or owed again"]
    assert got["tickers_left"] == 2
    assert got["daily"] == {"symbols": 3, "symbols_left": 3, "again": 0, "bars_found": 0, "bars_left_estimate": None}
    assert (got["runs_left"], got["runs_fit_tonight"], got["runs_a_night"], got["nights_left"]) == (2, 0, 1, 3)
    assert f"repairs backlog {mode} " in caplog.text
    monkeypatch.setenv(rp.ENV + "_D_TICKERS", "2")
    got = _bars_api_run(st, r2, world, monkeypatch, mode=mode, vendor_daily=vend, clock=late)["backlog"]
    assert got["keys"]["left"] == 0 and got["keys_published"] == 3 + 2
    assert got["daily"] == {"symbols": 3, "symbols_left": 1, "again": 0, "bars_found": 2, "bars_left_estimate": 1}
    assert (got["runs_left"], got["runs_a_night"], got["nights_left"]) == (1, 2, 2)
    got = _bars_api_run(st, r2, world, monkeypatch, mode=mode, vendor_daily=vend, clock=late)["backlog"]
    assert (got["runs_left"], got["nights_left"], got["daily"]["symbols_left"]) == (0, 0, 0)
    saved = json.loads((st.tmp / rp.PUBLISH_FILE).read_text())
    assert saved["backlog"] == got


def test_census_daily_counts_the_dailies_in_the_quiet_window_only(st, r2, monkeypatch):
    _dailies(st, r2, ["ARWR", "D1"])
    st.use("bars-api")
    get, _put = _io(r2)
    assert "refused" in rp.census(daily=True, get=get, now=datetime(2026, 12, 1, 11, 0, tzinfo=ET))
    got = rp.census(daily=True, get=get, now=datetime(2026, 12, 1, 23, 0, tzinfo=ET))
    assert got["d_precision"] == {"symbols": 2, "tickers": 2, "bars": 2} and got["runs_at_these_budgets"] == 1


# ── undo ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

def test_undo_puts_back_every_kind_keeps_what_was_written_since_and_runs_once(st, r2, monkeypatch):
    """The off switch's second half: prices, volume and dailies back to the worker's own rows, byte for byte; a row any
    writer has changed since is kept; every series put back moves its history (devices re-read it); a second undo is a
    no-op; and it is refused inside the session."""
    world = _gns(st)
    t = _ts((2026, 12, 2), 4, 0)
    st.use("worker")
    st.put("SPY", "1", [(t, 600.0, 600.5, 599.5, 600.2, 7_099)])
    st.use("bars-api")
    _vendor_check(st, "SPY", "1", t, (600.0, 600.5, 599.5, 600.2, 7_099), (600.0, 600.5, 599.5, 600.2, 45_912))
    world[("SPY", 1)] = [(t, 600.0, 600.5, 599.5, 600.2, 45_912)]
    _dailies(st, r2, ["ARWR"])
    keys = [("GNS", "5", T5), ("GNS", "1", T1), ("SPY", "1", t), ("ARWR", "D", 20260630)]
    st.use("worker")
    before = {k: st.row(*k) for k in keys}
    _bars_api_run(st, r2, world, monkeypatch, vendor_daily=lambda s, a, b: {20260630: ARWR4})
    got = _worker_apply(st, r2, monkeypatch)
    after = {k: st.row(*k) for k in keys}
    assert got["written"] == 4 and all(after[k] != before[k] for k in keys)
    c = st.sq._conn()
    c.execute("UPDATE ohlcv SET v=v+1 WHERE ticker='GNS' AND tf='1'")       # another writer, since
    c.commit()
    hist = {k: st.sq.series_meta(k[0], k[1])["history_rev"] for k in keys}
    monkeypatch.setattr(pr, "_in_session", lambda now=None: True)
    assert "refused" in rp.undo(got["run"]) and st.row("GNS", "5", T5) == after[keys[0]]
    monkeypatch.setattr(pr, "_in_session", lambda now=None: False)
    assert rp.undo(got["run"]) == {"restored": 3, "kept": 1}
    for k in keys:
        if k == ("GNS", "1", T1):
            assert st.row(*k) == (*GNS_POST, 166), "written since: kept"
        else:
            assert st.row(*k) == before[k]
            assert st.sq.series_meta(k[0], k[1])["history_rev"] > hist[k]
    assert rp.undo(got["run"]) == {"restored": 0, "kept": 1} and st.row(*keys[0]) == before[keys[0]]


def test_undo_all_walks_two_runs_of_one_row_back_to_the_first(st, r2, monkeypatch, capsys):
    t = _ts((2026, 12, 2), 4, 0)
    one, two, three = ((600.0, 600.5, 599.5, 600.2, v) for v in (7_099, 45_912, 60_000))
    st.use("worker")
    st.put("SPY", "1", [(t, *one)])
    for night, pre, post in ((20261202, one, two), (20261203, two, three)):
        st.use("bars-api")
        _vendor_check(st, "SPY", "1", t, pre, post, night=night)
        _bars_api_run(st, r2, {("SPY", 1): [(t, *post)]}, monkeypatch)
        assert _worker_apply(st, r2, monkeypatch)["written"] == 1
    assert st.row("SPY", "1", t) == three and len(rp.runs()) == 2
    assert rp.main(["undo", "ALL"]) == 0 and st.row("SPY", "1", t) == one
    said = json.loads(capsys.readouterr().out.strip().splitlines()[-1])
    assert [r["restored"] for r in said.values()] == [1, 1]
    assert rp.main(["undo", "nope"]) == 2
    st.sq._conn().execute(f"DROP TABLE {rp.UNDO_TABLE}")
    assert rp.main(["undo", "ALL"]) == 2, "nothing logged is said, never a quiet success"


def test_undo_puts_a_failed_series_back_whole_or_not_at_all(st, r2, monkeypatch):
    """A write that dies before its commit leaves neither the row nor its log line."""
    world = _gns(st)
    _bars_api_run(st, r2, world, monkeypatch)
    real = st.sq.bump_series_revs

    def boom(c, keys, **kw):
        raise RuntimeError("disk")
    st.use("worker")
    monkeypatch.setattr(st.sq, "bump_series_revs", boom)
    assert _worker_apply(st, r2, monkeypatch) is None, "logged; the object is not marked applied"
    assert st.row("GNS", "5", T5)[:4] == GNS_PRE[:4] and st.row("GNS", "1", T1)[:4] == GNS_PRE[:4]
    assert rp.runs() == []
    monkeypatch.setattr(st.sq, "bump_series_revs", real)
    assert _worker_apply(st, r2, monkeypatch)["written"] == 2, "the next turn applies it"


# ── WHEN A WRITE MAY LAND: never where a pack could lose the ticker (review of #6647, M1) ─────────────────────────────

def test_a_write_voids_the_builders_proof_of_its_series(st, r2, monkeypatch):
    """WHY `not_now`: the builder packs a 5m / 1m series only while the night's proof names its CURRENT revision, and
    every bridge write (and its undo) moves it. (If this ever stops being true, the window can go.)"""
    from api.services import ffseed_intraday_proof as proof, ffseed_onemin as onemin
    world, asof = _gns(st), date(2026, 12, 1)
    st.use("worker")
    led = proof._empty(asof)
    led["tfs"]["5"]["GNS"] = [st.sq.series_meta("GNS", "5")["rev"], "2026-12-01", 1.0]
    one = {"symbols": {"GNS": [st.sq.series_meta("GNS", "1")["rev"], 1.0]}}
    whole = lambda: (proof.known_complete(asof, ledger=led)("GNS", "5"),                                     # noqa: E731
                     onemin.known_complete(asof, ledger=one, day_tail=lambda s, tf, d: T1 if tf == "1" else None)("GNS"))
    assert whole() == (True, True)
    _bars_api_run(st, r2, world, monkeypatch)
    got = _worker_apply(st, r2, monkeypatch)
    assert got["written"] == 2 and whole() == (False, False), "left out of a build made of these proofs"


def _night(st, monkeypatch, asof="2026-12-01", *, preopen=None):
    """The builder's own files on the worker: `asof`'s packs are out; its pre-open pass as `preopen` says."""
    from api.services import ffseed, ffseed_eth
    (st.tmp / ffseed._MARKER_FILE).write_text(asof.replace("-", ""))
    (st.tmp / rp.PREOPEN_FILE).write_text(json.dumps({"asof": asof, "done": preopen} if preopen is not None else {}))
    monkeypatch.setattr(ffseed_eth, "owed", lambda d: None)
    monkeypatch.setattr(rp, "not_now", NOT_NOW)


def _et(*a):
    return datetime(*a, tzinfo=ET)


def test_nothing_is_written_until_no_build_of_the_published_session_can_come(st, monkeypatch):
    from api.services import ffseed, ffseed_eth, ffseed_preopen
    assert rp.PREOPEN_FILE == ffseed_preopen._STATE_FILE
    monkeypatch.setattr(rp, "not_now", NOT_NOW)
    assert "no session" in rp.not_now(_et(2026, 12, 1, 23, 30))
    _night(st, monkeypatch)
    assert "pre-open republish of 2026-12-01" in rp.not_now(_et(2026, 12, 1, 23, 30)), "the packs are out, not republished"
    _night(st, monkeypatch, preopen=False)
    assert "pre-open republish" in rp.not_now(_et(2026, 12, 2, 2, 30)), "the pass is at work, or failed"
    assert rp.not_now(_et(2026, 12, 2, 4, 0)) is None, "its quiet gap is over: nothing rebuilds it any more"
    (st.tmp / rp.PREOPEN_FILE).write_text(json.dumps({"asof": "2026-11-30", "done": True}))
    assert "pre-open republish of 2026-12-01" in rp.not_now(_et(2026, 12, 2, 1, 0)), "the night before's pass says nothing"
    _night(st, monkeypatch, preopen=True)
    night = _et(2026, 12, 2, 3, 0)
    assert rp.not_now(night) is None
    monkeypatch.setattr(ffseed, "read_held", lambda: {"asof": "2026-12-01", "manifest": {}})
    assert "W / M" in rp.not_now(night)
    monkeypatch.setattr(ffseed, "read_held", lambda: None)
    assert ffseed._write_retry({"asof": "2026-12-01", "tries": 0, "tfs": ["5"]})
    assert "gated retry" in rp.not_now(night)
    ffseed._write_retry(None)
    monkeypatch.setattr(ffseed_eth, "owed", lambda d: "the extended packs")
    assert "extended packs of 2026-12-01" in rp.not_now(night)
    monkeypatch.setattr(ffseed_eth, "owed", lambda d: None)
    assert rp.not_now(_et(2026, 12, 2, 16, 19)) is None
    assert "2026-12-02 have begun" in rp.not_now(_et(2026, 12, 2, 16, 20)), "the next session's 1m pass proves its own"


def test_the_new_years_window_is_open_from_the_republish_to_monday_afternoon(st, monkeypatch):
    _night(st, monkeypatch, "2026-12-31", preopen=False)
    assert rp.not_now(_et(2027, 1, 1, 9, 0)) is not None
    _night(st, monkeypatch, "2026-12-31", preopen=True)
    assert [rp.not_now(_et(2027, 1, d, h, 0)) for d, h in ((1, 9), (2, 12), (3, 23), (4, 8), (4, 16))] == [None] * 5
    assert rp.not_now(_et(2027, 1, 4, 16, 20)) is not None


def test_the_worker_waits_and_says_why_and_an_undo_waits_too_unless_told(st, r2, monkeypatch, caplog):
    world = _gns(st)
    _bars_api_run(st, r2, world, monkeypatch)
    _night(st, monkeypatch)
    get, put = _io(r2)
    early, late = _et(2026, 12, 1, 23, 30), _et(2026, 12, 2, 5, 0)
    st.use("worker")
    assert rp.run_due(early, get=get, put=put) is None and st.row("GNS", "5", T5)[:4] == GNS_PRE[:4]
    assert "waits, the pre-open republish of 2026-12-01 is not done" in caplog.text
    got = rp.run_due(late, get=get, put=put)
    assert got["written"] == 2
    assert "pre-open" in rp.undo(got["run"], now=early)["refused"] and st.row("GNS", "5", T5)[:4] == GNS_POST
    assert rp.undo(got["run"], now=early, anytime=True) == {"restored": 2, "kept": 0}


def test_what_the_extended_builder_still_owes_a_session(monkeypatch):
    from api.services import ffseed, ffseed_eth as eth
    asof, held = date(2026, 12, 1), {}
    monkeypatch.setattr(eth, "enabled", lambda: True)
    monkeypatch.setattr(eth, "ext_enabled", lambda: True)
    monkeypatch.setattr(eth, "rebuild_enabled", lambda: True)
    monkeypatch.setattr(eth, "_held", lambda: held or None)
    monkeypatch.setattr(ffseed, "_read_published_manifest", lambda: {"build": "B2"})
    monkeypatch.setattr(eth, "_rebuilt", set())
    monkeypatch.setattr(eth, "_tries", {})
    monkeypatch.setattr(eth, "_ext_tries", {})
    assert eth.owed(asof) == "the extended packs", "not out yet"
    held.update(asof="2026-12-01", build="E1", main_build="B1", tfs={"1": {}, "5": {}}, ext={"5": {}})
    assert eth.owed(asof) == "the extended packs", "the pre-open pass published a new main build after them"
    held["main_build"] = "B2"
    assert eth.owed(asof) is None
    held["ext"] = {}
    assert eth.owed(asof) == "the extended packs of the ext universe"
    held.update(asof="2026-12-02")
    assert eth.owed(asof) is None
    monkeypatch.setattr(eth, "enabled", lambda: False)
    assert eth.owed(asof) is None


# ── one rule for a derived bar (M2) ──────────────────────────────────────────────────────────────────────────────────

def _day_of_5m(close=None):
    """2026-12-01's regular session at 5m, with the 15m / 30m / 60m made of it. `close`: the 10:05 bar's own close."""
    t0, rows = _ts((2026, 12, 1), 9, 30), []
    for i in range(78):
        t = t0 + 300 * i
        px, moved = 100 + i * 0.01, close is not None and t == T5
        rows.append({"t": t, "o": round(px, 2), "h": round(px + 0.05, 2), "l": round(px - 0.05, 2),
                     "c": close if moved else round(px, 2), "v": 90_000 + (40_000 if moved else 0)})
    fifteen = bars_fetch._resample_derived("15", rows)
    return {"5": rows, "15": fifteen, "30": bars_fetch._resample_derived("30", fifteen),
            "60": bars_fetch._resample_derived("60", fifteen)}


@pytest.mark.parametrize("rule", ["off", "dry", "on"])
def test_with_the_derive_rule_on_the_longer_bars_follow_a_corrected_5m_and_its_undo(st, r2, monkeypatch, rule):
    old, new = _day_of_5m(), _day_of_5m(close=100.10)
    tup = lambda b: tuple(float(b[k]) for k in "ohlc") + (int(b["v"]),)  # noqa: E731
    st.use("worker")
    for tf, rows in old.items():
        st.sq.put_bars("NVDA", tf, rows)
    before = {(tf, b["t"]): st.row("NVDA", tf, b["t"]) for tf, rows in old.items() for b in rows}
    st.use("bars-api")
    pre, post = (next(tup(b) for b in d["5"] if b["t"] == T5) for d in (old, new))
    _vendor_check(st, "NVDA", "5", T5, pre, post)
    _bars_api_run(st, r2, {("NVDA", 5): [(b["t"], *tup(b)) for b in new["5"]]}, monkeypatch)
    monkeypatch.setattr(bars_fetch, "derive_mode", lambda: rule)
    got = _worker_apply(st, r2, monkeypatch)
    assert got["written"] == 1 and st.row("NVDA", "5", T5) == post
    want = new if rule == "on" else dict(old, **{"5": new["5"]})
    for tf, rows in want.items():
        for b in rows:
            assert st.row("NVDA", tf, b["t"]) == tup(b), (rule, tf, b["t"])
    assert got["rederived"] == (3 if rule == "on" else 0)
    assert got["raced"] == 0 and rp.undo(got["run"]) == {"restored": 4 if rule == "on" else 1, "kept": 0}
    assert {k: st.row("NVDA", *k) for k in before} == before, "the longer bars go back with it, their volume too"


def test_with_the_derive_rule_on_a_repaired_longer_bar_is_the_rules_to_make(st, r2, monkeypatch):
    """Never two writers of one bar: the 15m the object names is made of the worker's own 5m, and is undone once."""
    t0, step = _ts((2026, 12, 1), 9, 30), 300
    low = [dict(zip(("t", "o", "h", "l", "c", "v"), (t0 + i * step, *GNS_PRE[:4], 200_000))) for i in range(78)]
    good = [dict(b, o=0.3798, h=0.3798, l=0.3798, c=0.3798) for b in low]
    st.use("worker")
    st.sq.put_bars("GNS", "5", low)
    st.sq.put_bars("GNS", "15", bars_fetch._resample_derived("15", low))
    st.use("bars-api")
    for tf, rows in (("5", good[6:9]), ("15", bars_fetch._resample_derived("15", good)[2:3])):
        for b in rows:
            _half_tick(st, "GNS", tf, b["t"], (*GNS_PRE[:4], b["v"]), GNS_POST)
    monkeypatch.setattr(bars_fetch, "derive_mode", lambda: "on")
    _bars_api_run(st, r2, {("GNS", 5): [tuple(b[k] for k in "tohlcv") for b in good]}, monkeypatch)
    got = _worker_apply(st, r2, monkeypatch)
    assert got["counts"]["half_tick"] == {"5": {"would_write": 3}, "15": {"by_rule": 1}}
    assert (got["written"], got["rederived"], got["settled"]) == (3, 1, ["GNS"])
    assert st.row("GNS", "15", T1)[:4] == GNS_POST and rp.undo(got["run"]) == {"restored": 4, "kept": 0}
    assert st.row("GNS", "15", T1)[:4] == GNS_PRE[:4]
    monkeypatch.setattr(bars_fetch, "derive_mode", lambda: "off")
    st.sq.put_bars("GNS", "5", good[6:9])                # the 5m right already, the 15m over it still low
    monkeypatch.setattr(bars_fetch, "derive_mode", lambda: "on")
    (st.tmp / rp.STATE_FILE).unlink()
    _bars_api_run(st, r2, {("GNS", 5): [tuple(b[k] for k in "tohlcv") for b in good]}, monkeypatch)
    got = _worker_apply(st, r2, monkeypatch)
    assert (got["written"], got["rederived"]) == (0, 1) and st.row("GNS", "15", T1)[:4] == GNS_POST


def test_a_longer_bar_goes_only_where_the_vendors_native_15m_agrees(st, r2, monkeypatch):
    """The worker's 15m is the vendor's NATIVE one (30m / 60m made of it) while BARS_DERIVE_FROM_BASE is off, bars-api's
    repaired one is made of the vendor's 5m: one tick apart, the worker's can be the right one."""
    from api.services import ffseed_intraday
    assert ffseed_intraday.tf_roles() == (("5", "15"), ("30", "60"), "15"), "the fact this rests on"
    t = T1
    low, high = GNS_PRE[:4], GNS_POST
    for which in ("worker", "bars-api"):
        st.use(which)
        for tf in ("15", "30"):
            st.put("GNS", tf, [(t, *GNS_PRE)])
    for tf in ("15", "30"):
        _half_tick(st, "GNS", tf, t, GNS_PRE, GNS_POST)
    world = {("GNS", 5): [(t, *high, 165)], ("GNS", 15): [(t, *low, 160)]}
    res = _bars_api_run(st, r2, world, monkeypatch)
    assert res["counts"]["half_tick"] == {"15": {"native_differs": 1}, "30": {"native_differs": 1}} and res["run"] is None
    (st.tmp / rp.STATE_FILE).unlink()
    asked = []
    with monkeypatch.context() as m2:                    # the rule on: the worker's 15m is made of its 5m too
        m2.setattr(bars_fetch, "derive_mode", lambda: "on")
        m2.setenv(rp.ENV, "1")
        get, put = _io(r2)
        res = rp.run(get=get, put=put, read=_vendor(world, asked))
    assert res["counts"]["half_tick"] == {"15": {"published": 1}, "30": {"published": 1}} and asked == [("GNS", 5)]
    (st.tmp / rp.STATE_FILE).unlink()
    world[("GNS", 15)] = [(t, *high, 160)]
    assert _bars_api_run(st, r2, world, monkeypatch)["counts"]["half_tick"]["15"] == {"published": 1}


# ── each mode its own progress, failures asked again (M3) ─────────────────────────────────────────────────────────────

QUIET = datetime(2026, 12, 1, 23, 0, tzinfo=ET)


def _due(st, r2, monkeypatch, mode="1"):
    monkeypatch.setattr(pr, "_settle_busy", lambda now: False)
    monkeypatch.setattr(pr, "pair_done", lambda get: True)
    monkeypatch.setattr(rp, "GAP_S", 0.0)
    monkeypatch.setenv(rp.ENV, mode)
    st.use("bars-api")
    return rp.due(QUIET, r2.get)


def test_a_finished_dry_pass_never_holds_back_the_first_run_of_1(st, r2, monkeypatch):
    world = _gns(st)
    _bars_api_run(st, r2, world, monkeypatch, mode="dry")
    assert _worker_apply(st, r2, monkeypatch, mode="dry")["settled"] == ["GNS"]
    assert _bars_api_run(st, r2, world, monkeypatch, mode="dry")["run"] is None
    assert _due(st, r2, monkeypatch, "dry") is False, "dry has nothing left"
    assert _due(st, r2, monkeypatch, "1") is True
    assert _bars_api_run(st, r2, world, monkeypatch, mode="1")["tickers_published"] == 1
    (st.tmp / rp.STATE_FILE).write_text(json.dumps({"last": {"at": time.time(), "ended": "done", "d_done": True}}))
    assert _due(st, r2, monkeypatch, "1") is True, "nor does the one record #6647 kept for both"


def test_a_failed_ticker_is_asked_again_then_waits_and_no_nights_are_promised(st, r2, monkeypatch):
    _gns(st)
    monkeypatch.setenv(rp.ENV, "1")
    st.use("bars-api")
    get, put = _io(r2)

    def down(sym, lo, hi, minutes=5, take=None):
        raise OSError("vendor 429")
    for n in range(rp.GIVE_UP):
        res = rp.run(get=get, put=put, read=down)
        assert res["failed"] == 1 and res["backlog"]["nights_left"] is None, "no answer, no pace: no number"
        assert _due(st, r2, monkeypatch) is (n < rp.GIVE_UP - 1)
    assert res["backlog"]["keys"]["failing"] == 2 and res["backlog"]["keys"]["left"] == 0
    assert "2 keys whose vendor read keeps failing" in res["backlog"]["not_ready"]
    monkeypatch.setattr(rp, "NIGHT_S", 0.0)
    assert _due(st, r2, monkeypatch) is True, "asked again another night"


def test_a_vendor_that_is_down_ends_the_run(st, r2, monkeypatch):
    st.use("bars-api")
    for i in range(9):
        _half_tick(st, f"S{i}", "5", T5, GNS_PRE, GNS_POST)
    monkeypatch.setenv(rp.ENV, "1")
    get, put = _io(r2)
    asked = []

    def down(sym, lo, hi, minutes=5, take=None):
        asked.append(sym)
        raise OSError("vendor 503")
    assert rp.run(get=get, put=put, read=down)["ended"] == "failed" and len(asked) == rp.FAILS_IN_A_ROW


def test_a_run_that_breaks_waits_its_gap_before_the_next(st, r2, monkeypatch):
    _gns(st)
    monkeypatch.setenv(rp.ENV, "1")
    get, put = _io(r2)
    with monkeypatch.context() as m2:
        m2.setattr(rp, "records", lambda c=None: (_ for _ in ()).throw(sqlite3.OperationalError("database is locked")))
        assert rp.run(get=get, put=put, read=_vendor({})) is None
    gap = rp.GAP_S
    assert _due(st, r2, monkeypatch) is True
    monkeypatch.setattr(rp, "GAP_S", gap)
    assert rp.due(QUIET, get) is False


# ── a real first-night cap (M4) ──────────────────────────────────────────────────────────────────────────────────────

def _three(st):
    """AAA, BBB (one row each) and GNS (two), all repaired on bars-api; the worker holds the old rows."""
    world = _gns(st)
    for sym in ("AAA", "BBB"):
        st.use("worker")
        st.put(sym, "5", [(T5, *GNS_PRE)])
        st.use("bars-api")
        _half_tick(st, sym, "5", T5, GNS_PRE, GNS_POST)
        world[(sym, 5)] = [(T5, *GNS_POST, 165)]
    return world


def test_the_nights_rows_cap_holds_over_all_of_a_nights_runs(st, r2, monkeypatch):
    world = _three(st)
    monkeypatch.setenv(rp.ENV + "_NIGHT_ROWS", "3")
    monkeypatch.setenv(rp.ENV + "_TICKERS", "1")
    assert _bars_api_run(st, r2, world, monkeypatch)["rows"] == 1 and _due(st, r2, monkeypatch) is True
    assert _bars_api_run(st, r2, world, monkeypatch)["rows"] == 1
    res = _bars_api_run(st, r2, world, monkeypatch)
    assert (res["ended"], res["rows"], res["backlog"]["night_rows_left"]) == ("night_rows", 0, 1), "GNS's two do not fit"
    assert res["backlog"]["nights_left"] == 2 and _due(st, r2, monkeypatch) is False, "no more runs tonight"
    monkeypatch.setattr(rp, "CAP_WINDOW_S", 0.0)
    assert _due(st, r2, monkeypatch) is True, "another night"
    assert _bars_api_run(st, r2, world, monkeypatch)["rows"] == 2
    monkeypatch.setattr(rp, "CAP_WINDOW_S", 20 * 3600.0)
    monkeypatch.setenv(rp.ENV + "_NIGHT_ROWS", "0")
    assert _due(st, r2, monkeypatch) is False


def test_the_nights_cap_holds_the_dailies_and_a_ticker_larger_than_a_night_never_loops(st, r2, monkeypatch):
    _dailies(st, r2, ["D1", "D2", "D3"])
    monkeypatch.setenv(rp.ENV + "_NIGHT_ROWS", "2")
    vend = lambda s, a, b: {20260630: ARWR4}  # noqa: E731
    res = _bars_api_run(st, r2, {}, monkeypatch, vendor_daily=vend)
    assert (res["ended"], res["rows"], res["d"]) == ("night_rows", 2, {"cursor": "D2", "done": False})
    assert _due(st, r2, monkeypatch) is False
    (st.tmp / rp.STATE_FILE).unlink()
    monkeypatch.setenv(rp.ENV + "_NIGHT_ROWS", "1")
    monkeypatch.setenv(rp.ENV + "_D_TICKERS", "0")
    res = _bars_api_run(st, r2, _gns(st), monkeypatch)
    assert res["counts"]["over_night_cap"] == 1 and res["rows"] == 0 and _due(st, r2, monkeypatch) is False


def test_zero_pauses_a_part_and_never_loops(st, r2, monkeypatch):
    world = _gns(st)
    _dailies(st, r2, ["ARWR"])
    read = []
    monkeypatch.setattr(rp, "d_candidates", lambda *a, **k: read.append(1) or {})
    monkeypatch.setenv(rp.ENV + "_D_TICKERS", "0")
    res = _bars_api_run(st, r2, world, monkeypatch)
    assert res["tickers_published"] == 1 and not read and res["backlog"]["paused"] == ["dailies"]
    assert res["backlog"]["runs_left"] == 0 and _worker_apply(st, r2, monkeypatch)["settled"] == ["GNS"]
    _bars_api_run(st, r2, world, monkeypatch)
    assert _due(st, r2, monkeypatch) is False, "paused is not 'still to do'"
    monkeypatch.delenv(rp.ENV + "_D_TICKERS")
    assert _due(st, r2, monkeypatch) is True, "and lifting the pause starts them, the same night"
    (st.tmp / rp.STATE_FILE).unlink()
    monkeypatch.setenv(rp.ENV + "_TICKERS", "0")
    res = _bars_api_run(st, r2, world, monkeypatch)
    assert res["calls"] == 0 and res["backlog"]["paused"] == ["record_tickers"] and read, "the dailies alone"


# ── every check inside the transaction that writes (M5) ───────────────────────────────────────────────────────────────

def _before_the_write(monkeypatch, what):
    real = rp.write_series

    def other_first(sym, tf, *a):
        if tf == "5":
            what()
        return real(sym, tf, *a)
    monkeypatch.setattr(rp, "write_series", other_first)


def test_a_series_written_after_the_judging_is_left_whole_even_where_our_row_did_not_move(st, r2, monkeypatch):
    world = _gns(st)
    _bars_api_run(st, r2, world, monkeypatch)
    _before_the_write(monkeypatch, lambda: st.put("GNS", "5", [(T5 + 300, 0.38, 0.38, 0.38, 0.38, 10)]))
    got = _worker_apply(st, r2, monkeypatch)
    assert (got["written"], got["raced"], got["pending"]) == (1, 1, ["GNS"]) and st.row("GNS", "5", T5)[:4] == GNS_PRE[:4]


def test_a_read_that_found_our_row_right_after_the_judging_stops_the_write(st, r2, monkeypatch):
    """A seal moves no revision: the vendor was asked again and our row stands."""
    world = _gns(st)
    _bars_api_run(st, r2, world, monkeypatch)
    real = st.sq.series_meta
    _before_the_write(monkeypatch, lambda: (
        monkeypatch.setattr(st.sq, "series_meta", lambda s, tf, **k: dict(real(s, tf, **k), sealed_checked_at=time.time())),
        monkeypatch.setattr(st.sq, "sealed_drops", lambda s, tf, keys, at: list(keys))))
    got = _worker_apply(st, r2, monkeypatch)
    assert (got["written"], got["raced"]) == (1, 1) and st.row("GNS", "5", T5)[:4] == GNS_PRE[:4]


def test_a_volume_written_since_is_never_put_back(st, r2, monkeypatch):
    world = _gns(st)
    _bars_api_run(st, r2, world, monkeypatch)

    def volume():                                        # (a writer that moves no revision: the row's own compare-and-set)
        st.sq._conn().execute("UPDATE ohlcv SET v=999 WHERE ticker='GNS' AND tf='5'")
        st.sq._conn().commit()
    _before_the_write(monkeypatch, volume)
    assert _worker_apply(st, r2, monkeypatch)["raced"] == 1 and st.row("GNS", "5", T5) == GNS_PRE[:4] + (999,)


def test_our_own_batches_and_kinds_are_not_another_writer(st, r2, monkeypatch):
    monkeypatch.setattr(rp, "BATCH", 1)
    world = _gns(st)
    more = [(T5 + 300 * k, *GNS_PRE) for k in (1, 2)]
    t = T5 + 900
    st.use("worker")
    st.put("GNS", "5", more + [(t, 0.38, 0.38, 0.38, 0.38, 100)])
    st.use("bars-api")
    for r in more:
        _half_tick(st, "GNS", "5", r[0], GNS_PRE, GNS_POST)
        world[("GNS", 5)].append((r[0], *GNS_POST, 165))
    _vendor_check(st, "GNS", "5", t, (0.38, 0.38, 0.38, 0.38, 100), (0.38, 0.38, 0.38, 0.38, 9_000))
    world[("GNS", 5)].append((t, 0.38, 0.38, 0.38, 0.38, 9_000))
    _bars_api_run(st, r2, world, monkeypatch)
    got = _worker_apply(st, r2, monkeypatch)
    assert (got["written"], got["raced"], got["settled"]) == (5, 0, ["GNS"])


# ── room for the undo log, and no quiet zero (M6) ─────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("short", ["log", "disk"])
def test_nothing_is_written_without_room_for_its_undo(st, r2, monkeypatch, short):
    world = _gns(st)
    _bars_api_run(st, r2, world, monkeypatch, mode="dry")
    _bars_api_run(st, r2, world, monkeypatch)
    if short == "log":
        monkeypatch.setenv(rp.ENV + "_UNDO_MAX", "1")
    else:
        monkeypatch.setattr(rp.shutil, "disk_usage", lambda p: SimpleNamespace(free=rp.FREE_MIN_BYTES + 1000))
    dry = _worker_apply(st, r2, monkeypatch, mode="dry")
    assert any(("undo log" if short == "log" else "GB free") in w for w in dry["total"]["not_ready"]), "dry says so first"
    got = _worker_apply(st, r2, monkeypatch)
    assert ("undo log" if short == "log" else "GB free") in got["refused"] and got["written"] == 0
    assert st.row("GNS", "5", T5)[:4] == GNS_PRE[:4] and rp.runs() == []
    monkeypatch.delenv(rp.ENV + "_UNDO_MAX", raising=False)
    monkeypatch.setattr(rp.shutil, "disk_usage", lambda p: SimpleNamespace(free=1024 ** 4))
    assert _worker_apply(st, r2, monkeypatch)["written"] == 2, "the object waited"


def test_a_failed_read_of_the_log_is_a_failure_never_a_quiet_zero(st, r2, monkeypatch, capsys):
    world = _gns(st)
    _bars_api_run(st, r2, world, monkeypatch)
    got = _worker_apply(st, r2, monkeypatch)

    class Locked:
        def __init__(self, c):
            self.c = c

        def execute(self, sql, *a):
            if sql.startswith("SELECT ticker"):
                raise sqlite3.OperationalError("database is locked")
            return self.c.execute(sql, *a)

        def __getattr__(self, k):
            return getattr(self.c, k)
    real = st.sq._conn
    with monkeypatch.context() as m2:
        m2.setattr(st.sq, "_conn", lambda: Locked(real()))
        with pytest.raises(sqlite3.OperationalError):
            rp.undo(got["run"])
        assert rp.main(["undo", "ALL"]) == 1 and "FAILED" in capsys.readouterr().err
    assert rp.undo(got["run"])["restored"] == 2
    st.use("bars-api")
    with pytest.raises(sqlite3.OperationalError):
        rp._q(st.sq._conn(), "SELECT nope FROM ohlcv")
    assert rp._q(st.sq._conn(), "SELECT 1 FROM never_made") == []


# ── the rules no test could fail (review of #6647, its mutants) ───────────────────────────────────────────────────────

def test_a_run_stops_for_the_window_the_settle_and_the_deadline(st, r2, monkeypatch):
    world = _three(st)
    _dailies(st, r2, ["D1", "D2"])
    for why, kw in (("window", {"window": lambda: False}), ("settle", {}), ("deadline", {})):
        with monkeypatch.context() as m2:
            if why == "settle":
                m2.setattr(pr, "settle_running", lambda: True)
            if why == "deadline":
                m2.setenv(rp.ENV + "_DEADLINE_S", "0")
                m2.setattr(bars_regrain, "_split_pending", lambda: time.sleep(0.05) or set())
            res = _bars_api_run(st, r2, world, monkeypatch, **kw)
            assert (res["ended"], res["calls"], res["run"]) == (why, 0, None), why
    left = [True, True, False]                           # it closes under a run: the ticker being read is the last
    res = _bars_api_run(st, r2, world, monkeypatch, window=lambda: left.pop(0))
    assert (res["ended"], res["tickers_published"]) == ("window", 2)
    monkeypatch.setenv(rp.ENV + "_TICKERS", "0")
    res = _bars_api_run(st, r2, world, monkeypatch, window=lambda: False)
    assert res["ended"] == "window" and res["calls"] == 0, "the dailies too"


def test_a_daily_written_at_four_decimals_is_never_a_candidate_nor_written(st, r2, monkeypatch):
    new2, new4 = (80.52, 84.06, 78.86, 81.51, 9), (80.52, 84.055, 78.865, 81.51, 9)
    for which, row in (("worker", new2), ("bars-api", new4)):
        st.use(which)
        st.put("ARWR", "D", [(20260820, *row)])
    _d_pack(r2, {"ARWR": [dict(zip(("t", "o", "h", "l", "c", "v"), ("2026-08-20", *new2)))]})
    asked = []
    res = _bars_api_run(st, r2, {}, monkeypatch, vendor_daily=lambda s, a, b: asked.append(s) or {20260820: new4})
    assert res["counts"]["d_precision"]["D"] == {"candidates": 0} and not asked
    st.use("worker")
    got = rp.plan_series("ARWR", "D", "d_precision", [[20260820, *new4[:4], time.time()]])
    assert got[0] == [] and got[1] == {"recent": 1}, "whatever was sent"


def test_a_vendor_answer_days_old_is_never_written(st, r2, monkeypatch):
    world = _gns(st)
    _bars_api_run(st, r2, world, monkeypatch)
    monkeypatch.setattr(rp, "MAX_AGE_S", 0.01)
    got = _worker_apply(st, r2, monkeypatch)
    assert got["counts"]["half_tick"]["5"] == {"too_old": 1} and got["pending"] == ["GNS"] and got["written"] == 0


@pytest.mark.parametrize("tf", ["5", "D"])
def test_a_seal_newer_than_the_vendors_answer_keeps_our_row(st, r2, monkeypatch, tf):
    key, kind, row, old = (T5, "half_tick", GNS_POST, GNS_PRE) if tf == "5" else (20260630, "d_precision", ARWR4[:4], ARWR2)
    st.use("worker")
    st.put("XYZ", tf, [(key, *old)])
    time.sleep(0.05)
    at, real = time.time(), st.sq.series_meta
    assert rp.plan_series("XYZ", tf, kind, [[key, *row, at]])[1] == {"would_write": 1}
    monkeypatch.setattr(st.sq, "series_meta", lambda s, t, **k: dict(real(s, t, **k), sealed_checked_at=at + 5))
    monkeypatch.setattr(st.sq, "sealed_drops", lambda s, t, keys, a: list(keys))
    assert rp.plan_series("XYZ", tf, kind, [[key, *row, at]])[1] == {"newer_read": 1}
    if tf == "5":
        monkeypatch.setattr(st.sq, "sealed_drops", lambda s, t, keys, a: [])
        assert rp.plan_series("XYZ", tf, kind, [[key, *row, at]])[1] == {"would_write": 1}, "a seal that covers other keys"


def test_a_15m_bar_holding_a_spike_repaired_5m_is_held(st, monkeypatch):
    st.use("worker")
    st.put("GNS", "15", [(T1, *GNS_PRE)])
    monkeypatch.setattr(spike_repair, "repaired_keys", lambda s, tf, lo, hi: {T5} if tf == "5" else set())
    time.sleep(0.05)
    assert rp.plan_series("GNS", "15", "half_tick", [[T1, *GNS_POST, time.time()]])[1] == {"held": 1}


def test_a_ticker_cut_by_the_rows_budget_is_pending_and_its_rows_are_not_promised(st, r2, monkeypatch):
    world = _gns(st)
    _bars_api_run(st, r2, world, monkeypatch)
    st.use("worker")
    got = rp.apply(_object(r2), write=True, max_rows=1)
    assert (got["cut"], got["written"], got["pending"], got["settled"]) == (True, 1, ["GNS"], [])
    assert got["counts"]["half_tick"] == {"1": {"would_write": 1}, "5": {"cut": 1}}


def test_a_ticker_never_reported_is_sent_again_after_a_day(st, r2, monkeypatch):
    world = _gns(st)
    _dailies(st, r2, ["ARWR"])
    vend = lambda s, a, b: {20260630: ARWR4}  # noqa: E731
    assert _bars_api_run(st, r2, world, monkeypatch, vendor_daily=vend)["tickers_published"] == 2
    assert _bars_api_run(st, r2, world, monkeypatch, vendor_daily=vend)["tickers_published"] == 0, "both in flight"
    monkeypatch.setattr(rp, "IN_FLIGHT_S", 0.0)
    assert _bars_api_run(st, r2, world, monkeypatch, vendor_daily=vend)["tickers_published"] == 2


def test_a_sub_cent_row_is_left_on_either_side_and_in_the_dailies(st, r2, monkeypatch):
    st.use("worker")
    st.put("SUB", "5", [(T5, 0.0100, 0.0101, 0.0099, 0.0100, 1)])
    time.sleep(0.05)
    row = [T5, 0.0100, 0.0101, 0.0100, 0.0100, 5_000, time.time()]
    assert rp.plan_series("SUB", "5", "vendor_check", [row])[1] == {"subpenny": 1}, "ours alone is under a cent"
    st.use("bars-api")
    st.put("SUB", "D", [(20260630, 0.0098, 0.0098, 0.0098, 0.0098, 1)])
    _d_pack(r2, {"SUB": [dict(zip(("t", "o", "h", "l", "c", "v"), ("2026-06-30", 0.01, 0.01, 0.01, 0.01, 1)))]})
    res = _bars_api_run(st, r2, {}, monkeypatch, vendor_daily=lambda s, a, b: {20260630: (0.0098,) * 4 + (1,)})
    assert res["counts"]["d_precision"]["D"] == {"candidates": 1, "subpenny": 1} and res["run"] is None


def test_an_undone_repair_is_no_record_and_an_impossible_bar_is_no_fix(st):
    _gns(st)
    st.use("bars-api")
    c = st.sq._conn()
    c.execute("UPDATE half_tick_undo SET undone=1.0 WHERE tf='5'")
    c.commit()
    assert set(rp.records()["GNS"]["half_tick"]) == {"1"}, "its row may still read as it was written"
    v = (HALF[9], HALF[3], HALF[3], HALF[3])             # a high under the open
    assert rp.ht_fix(tuple(_low(x) for x in v), v) == (None, "inconsistent")


# ── the channel ──────────────────────────────────────────────────────────────────────────────────────────────────────

def test_bars_api_waits_for_a_worker_that_is_behind_and_dry_objects_never_push_one_out(st, r2, monkeypatch):
    world = _three(st)
    _bars_api_run(st, r2, world, monkeypatch, mode="dry")
    monkeypatch.setenv(rp.ENV + "_TICKERS", "1")
    monkeypatch.setattr(rp, "WAITING_MAX", 2)
    assert [_bars_api_run(st, r2, world, monkeypatch).get("tickers_published") for _ in range(2)] == [1, 1]
    assert {o["mode"] for o in json.loads(r2[rp.INDEX_KEY])["objects"]} == {"1"}
    res = _bars_api_run(st, r2, world, monkeypatch)
    assert res == {"mode": "1", "ended": "worker_behind", "waiting": 2}
    assert _worker_apply(st, r2, monkeypatch)["objects_left"] == 0
    assert _bars_api_run(st, r2, world, monkeypatch)["tickers_published"] == 1


def test_an_object_that_fails_waits_behind_the_others(st, r2, monkeypatch):
    world = _three(st)
    monkeypatch.setenv(rp.ENV + "_TICKERS", "1")
    for _ in range(2):
        _bars_api_run(st, r2, world, monkeypatch)
    real = rp.apply
    monkeypatch.setattr(rp, "apply", lambda obj, **k: real(obj, **k) if "AAA" not in obj["tickers"] else 1 / 0)
    got = _worker_apply(st, r2, monkeypatch)
    assert got["settled"] == ["BBB"] and got["objects_left"] == 1
    monkeypatch.setattr(rp, "apply", real)
    assert _worker_apply(st, r2, monkeypatch)["settled"] == ["AAA"]


def test_a_key_in_two_chunks_is_judged_by_the_one_that_begins_with_it(st, r2, monkeypatch):
    """Two spans overlap by a day: a bar in it read by the first alone may be cut short at that span's end."""
    monkeypatch.setattr(rp, "CHUNK_DAYS", 1)
    a, a2, b = T5, T5 + 72_000, T5 + 86_400              # b opens the second span, and the first one's read reaches it
    short = (0.3790,) * 4

    def read(sym, lo, hi, minutes=5, take=None):
        rows = ((a, GNS_POST), (a2, GNS_POST), (b, GNS_POST if lo == b else short))
        return [dict(zip(("t", "o", "h", "l", "c", "v"), (t, *px, 165))) for t, px in rows if lo <= t < hi]
    counts = {}
    rp.decide_intraday("GNS", {"half_tick": {"5": dict.fromkeys((a, a2, b), GNS_POST)}}, read, lambda: None, counts)
    assert counts == {"half_tick": {"5": {"published": 3}}}


def test_a_step_that_breaks_before_it_starts_never_clears_pack_reconciles_flag(st, r2, monkeypatch):
    monkeypatch.setenv(rp.ENV, "1")
    monkeypatch.setattr(rp, "due", lambda now, get: 1 / 0)
    from api.services import bars_api_roles
    monkeypatch.setattr(bars_api_roles, "is_follower", lambda: False)
    pr._running.set()
    try:
        assert rp.step(QUIET, get=r2.get, put=None or (lambda *a: True)) is False and pr._running.is_set()
    finally:
        pr._running.clear()


def test_the_dry_totals_count_each_ticker_once_and_say_when_it_is_ready(st, r2, monkeypatch, caplog):
    """What the owner reads: the rows `1` would write, each ticker once however often it was sent, and `not_ready`."""
    world = _three(st)
    _bars_api_run(st, r2, world, monkeypatch, mode="dry")
    monkeypatch.setattr(settle_share, "last_read", lambda sym, tf, ymd, led=None: time.time() if sym == "GNS" else None)
    got = _worker_apply(st, r2, monkeypatch, mode="dry")
    assert got["total"]["rows_1_would_write"] == 2, "AAA and BBB: GNS is judged again"
    assert got["total"]["not_ready"] == ["1 tickers are to be sent again"]
    monkeypatch.setattr(settle_share, "last_read", lambda sym, tf, ymd, led=None: None)
    res = _bars_api_run(st, r2, world, monkeypatch, mode="dry")
    assert res["tickers_published"] == 1
    got = _worker_apply(st, r2, monkeypatch, mode="dry")
    assert got["total"] == {"rows_1_would_write": 4, "by": {"half_tick 1": 1, "half_tick 5": 3}, "left_as_is": {},
                            "not_ready": []}
    res = _bars_api_run(st, r2, world, monkeypatch, mode="dry")
    assert res["backlog"]["not_ready"] == [] and res["backlog"]["keys"]["decided"] == 4
    assert "repairs total dry" in caplog.text
    written = _bars_api_run(st, r2, world, monkeypatch) and _worker_apply(st, r2, monkeypatch)
    assert written["total"]["rows_written"] == 4, "and `1` writes what dry said"


def test_the_numbers_name_what_does_not_look_like_the_repair(st, r2, monkeypatch):
    world = _gns(st, worker_row=(0.35, 0.35, 0.35, 0.35, 165))
    got = _bars_api_run(st, r2, world, monkeypatch, mode="dry") and _worker_apply(st, r2, monkeypatch, mode="dry")
    assert got["total"]["left_as_is"] == {"not_this": 2}
    assert got["total"]["not_ready"] == [f"half_tick {tf}: 1 of 1 rows are neither the vendor's nor the known defect"
                                         for tf in ("1", "5")]
    (st.tmp / rp.STATE_FILE).unlink()
    world[("GNS", 5)] = [(T5, 0.41, 0.41, 0.41, 0.41, 165)]
    res = _bars_api_run(st, r2, world, monkeypatch, mode="dry")
    assert "half_tick 5: 1 of 1 keys the vendor no longer answers as repaired" in res["backlog"]["not_ready"]
