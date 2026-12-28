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
  * bounded (tickers, calls) and never in RTH, beside a settle, or before the night's pack reconcile.
Synthetic data: a real bars.db for each side, a real D pack, a fake vendor.
"""
from __future__ import annotations

import gzip
import json
from datetime import date, datetime
from zoneinfo import ZoneInfo

import pytest

from api.services import bars_regrain, daily_precision_heal, settle_share, spike_repair, spike_share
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
    return rp.run(get=get, put=put, read=_vendor(world), **kw)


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
    monkeypatch.setattr(settle_share, "last_read", lambda sym, tf, ymd: at + 60)
    got = _worker_apply(st, r2, monkeypatch)
    assert got["counts"]["half_tick"]["5"] == {"newer_read": 1} and got["pending"] == ["GNS"] and got["written"] == 0
    assert st.row("GNS", "5", T5)[:4] == GNS_PRE[:4]
    assert res["tickers_published"] == 1
    again = _bars_api_run(st, r2, world, monkeypatch)
    assert again["tickers_published"] == 1, "the worker reported it pending: bars-api reads and sends it again"
    monkeypatch.setattr(settle_share, "last_read", lambda sym, tf, ymd: None)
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
        "D": {"key": "ffseed/B1/D.ffs", "sha256": hashlib.sha256(data).hexdigest()}}}).encode()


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
