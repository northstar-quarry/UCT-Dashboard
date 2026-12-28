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
import time
from datetime import date, datetime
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
    for k in ("PACK_RECONCILE", rp.ENV, rp.ENV + "_TICKERS", rp.ENV + "_CALLS"):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setattr(pr, "_arb_take", lambda: None)
    monkeypatch.setattr(pr, "settle_running", lambda: False)
    monkeypatch.setattr(bars_regrain, "_split_pending", lambda: set())
    monkeypatch.setattr(daily_precision_heal, "_ledgered", lambda s: frozenset())
    monkeypatch.setattr(spike_share, "due", lambda now=None: date(2026, 12, 24))
    monkeypatch.setattr(pr, "_in_session", lambda now=None: False)
    monkeypatch.setattr(rp, "SKEW_S", 0.0)               # one clock here (its own test below)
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
    _bars_api_run(st, r2, {("CIRC", 5): five, ("CIRC", 1): ones}, monkeypatch)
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

    def raced(sym, tf, run_id, kind, plan):
        if tf == "5":
            c = st.sq._conn()
            c.execute("UPDATE ohlcv SET c=0.39, h=0.39 WHERE ticker='GNS' AND tf='5'")
            c.commit()
        return real(sym, tf, run_id, kind, plan)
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
    assert res["backlog"]["keys"] == {"total": 2, "settled": 0, "in_flight": 0, "split_pending": 2, "left": 0}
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
        res = _bars_api_run(st, r2, {}, monkeypatch, vendor_daily=vend)
    assert res["counts"]["d_precision"]["D"]["gave_up"] == 1 and res["backlog"]["daily"]["again"] == 0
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
    assert got["total"]["half_tick"]["5"] == {"would_write": 2}, "the total is over both objects"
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
    assert got["keys"] == {"total": 5, "settled": 0, "in_flight": 2, "split_pending": 0, "left": 3} and got["keys_published"] == 2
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
