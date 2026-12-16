"""The targeted stored-bar spike repair (2026-11-26, `api/services/spike_repair.py`, the spike probe).

A vendor bar whose wick came from a print the live fold never counts (derivatively priced, out of sequence,
contingent) is flagged only when the wick beyond the body exceeds max(3 x the day's median range, 0.3% of price),
re-aggregated from its trades with the live fold's rule, and its high/low replaced only where that differs. A real move
(every eligible print supports the extreme) stays. A real bars.db in a temp dir; the vendor's trades are stubbed.
"""
from __future__ import annotations

from datetime import date, datetime
from zoneinfo import ZoneInfo

import pytest

from api.services import bars_fetch, spike_repair as sr
from api.services import bars_live_store as bls

_ET = ZoneInfo("America/New_York")
OLD = date(2024, 5, 20)                    # a Monday
NEW = date(2026, 11, 11)                   # a Wednesday


def _ts(d, h, mi, s=0) -> int:
    return int(datetime(d.year, d.month, d.day, h, mi, s, tzinfo=_ET).timestamp())


def _day(d, step, start=(9, 30), end=(16, 0), px=60.0):
    out, t, i = [], _ts(d, *start), 0
    while t < _ts(d, *end):
        p = px + (i % 5) * 0.02
        out.append({"t": t, "o": p, "h": p + 0.06, "l": p - 0.05, "c": p + 0.03, "v": 1000 + i})
        t += step * 60
        i += 1
    return out


def _trade(d, h, mi, s, price, cond=None, size=100):
    return {"sip_timestamp": _ts(d, h, mi, s) * 10**9, "price": price, "size": size, "conditions": cond}


@pytest.fixture
def env(tmp_path, monkeypatch):
    from api.services import bars_sqlite as sq, trade_conditions as tc
    monkeypatch.setattr(sq, "_DB_PATH", str(tmp_path / "bars.db"))
    sq.bump_db_epoch()
    sq.init_db()
    bls._reset_for_tests()
    monkeypatch.setattr(tc, "FILTER_ENABLED", True)
    monkeypatch.setattr(tc, "_hl_ineligible", set(tc._HL_INELIGIBLE_FALLBACK) | set(tc._HL_PINNED))
    trades = {"rows": [], "calls": [], "fail": False}

    def _pages(sym, lo, hi, take):
        take()
        trades["calls"].append((sym, lo, hi))
        if trades["fail"]:
            raise RuntimeError("provider 503")
        yield [t for t in trades["rows"] if lo * 10**9 <= t["sip_timestamp"] < hi * 10**9]
    yield sq, trades, _pages
    bls._reset_for_tests()
    sq.bump_db_epoch()


def _row(sq, sym, tf, t):
    return next((r for r in sq.get_bars_since(sym, tf, t - 1) if int(r[0]) == t), None)


def test_the_flag_needs_more_than_three_median_ranges_and_more_than_0_3_percent():
    d = OLD
    rows = [(r["t"], r["o"], r["h"], r["l"], r["c"], r["v"]) for r in _day(d, 15)]
    k = 15                                                    # 13:15 ET
    t, o, h, l, c, v = rows[k]
    rows[k] = (t, o, h, 57.65, c, v)                          # a $2.40 wick under the body
    rows[k + 1] = (rows[k + 1][0], rows[k + 1][1], rows[k + 1][2] + 0.10, rows[k + 1][3], rows[k + 1][4], rows[k + 1][5])
    flagged = sr.flag(rows)
    assert [int(r[0]) for r in flagged] == [t], "only the deep wick; a 10-cent wick (3 x median, under 0.3%) is not"


def test_a_wick_from_a_pinned_print_is_repaired_and_nothing_else_moves(env):
    sq, trades, pages = env
    day = _day(OLD, 15)
    spike = next(b for b in day if b["t"] == _ts(OLD, 13, 30))
    spike["l"] = 57.65                                        # the vendor counted the late-reported prints
    sq.put_bars("RDDT", "15", day)
    sq.put_bars("RDDT", "15", [{"t": _ts(date(2024, 6, 3), 10, 0), "o": 1, "h": 1, "l": 1, "c": 1, "v": 1}])
    before = sq.series_meta("RDDT", "15")["history_rev"]
    untouched = {int(r[0]): tuple(r) for r in sq.get_bars_since("RDDT", "15", 0) if int(r[0]) != spike["t"]}
    trades["rows"] = [_trade(OLD, 13, 31, 0, spike["o"]), _trade(OLD, 13, 40, 0, spike["l"] + 2.55),
                      _trade(OLD, 13, 43, 44, 57.65, [32], 457), _trade(OLD, 13, 43, 45, 57.95, [32, 37], 2)]
    got = sr.repair_day("RDDT", OLD, lambda: None, trade_pages=pages, rederive=bls._settle_rederive)
    assert got == {"flagged": 1, "replaced": 1}
    r = _row(sq, "RDDT", "15", spike["t"])
    assert round(r[3], 4) == round(min(spike["o"], spike["c"], spike["l"] + 2.55), 4), "the wick from [32] is gone"
    px = bars_fetch._px   # (#5214) the store keeps every price at its grain
    assert (r[1], r[4], r[5]) == (px(spike["o"]), px(spike["c"]), spike["v"]), "open, close and volume stay the vendor's"
    assert {int(x[0]): tuple(x) for x in sq.get_bars_since("RDDT", "15", 0) if int(x[0]) != spike["t"]} == untouched
    assert sq.series_meta("RDDT", "15")["history_rev"] != before, "a past day's change is held history: one bump"
    assert sr.repair_day("RDDT", OLD, lambda: None, trade_pages=pages)["replaced"] == 0, "idempotent"
    # (2026-11-29) the repaired key is RECORDED, so a vendor reconcile exempts exactly it
    assert sr.repaired_keys("RDDT", "15", spike["t"], spike["t"] + 1) == {spike["t"]}
    assert sr.repaired_keys("RDDT", "15", 0, 10 ** 10) == {spike["t"]}


def test_a_real_move_every_eligible_print_supports_stays(env):
    sq, trades, pages = env
    day = _day(OLD, 15)
    spike = next(b for b in day if b["t"] == _ts(OLD, 13, 30))
    spike["l"] = 57.65
    sq.put_bars("RDDT", "15", day)
    trades["rows"] = [_trade(OLD, 13, 31, 0, spike["o"]), _trade(OLD, 13, 43, 44, 57.65, None, 5000)]
    got = sr.repair_day("RDDT", OLD, lambda: None, trade_pages=pages)
    assert got == {"flagged": 1, "replaced": 0}, "only the flagged low is judged; the high stays the vendor's"
    assert round(_row(sq, "RDDT", "15", spike["t"])[3], 4) == 57.65, "no statistical filter: a real low stays"


def test_a_day_with_5m_repairs_the_base_and_re_derives_15m(env):
    sq, trades, pages = env
    five = _day(NEW, 5, start=(9, 30), end=(16, 0), px=700.0)
    spike = next(b for b in five if b["t"] == _ts(NEW, 15, 0))
    spike["h"] = 774.18
    sq.put_bars("SPY", "5", five)
    fifteen = bars_fetch._resample_derived("15", five)
    sq.put_bars("SPY", "15", fifteen)
    trades["rows"] = [_trade(NEW, 15, 1, 0, spike["o"]), _trade(NEW, 15, 2, 0, spike["c"] + 0.02),
                      _trade(NEW, 15, 3, 0, 774.18, [32], 103), _trade(NEW, 15, 4, 0, 771.29, [53, 52, 41], 125783)]
    got = sr.repair_day("SPY", NEW, lambda: None, trade_pages=pages, rederive=bls._settle_rederive)
    assert got["replaced"] == 1 and trades["calls"] == [("SPY", _ts(NEW, 15, 0), _ts(NEW, 15, 5))]
    assert round(_row(sq, "SPY", "5", spike["t"])[2], 4) < 771
    assert max(round(r[2], 4) for r in sq.get_bars_since("SPY", "15", _ts(NEW, 14, 59)) if r[0] < _ts(NEW, 15, 15)) < 771


def test_a_failed_read_writes_nothing_for_that_ticker(env):
    sq, trades, pages = env
    day = _day(OLD, 15)
    day[15]["l"] = 57.65
    sq.put_bars("RDDT", "15", day)
    trades["fail"] = True
    with pytest.raises(RuntimeError):
        sr.repair_day("RDDT", OLD, lambda: None, trade_pages=pages)
    assert round(_row(sq, "RDDT", "15", day[15]["t"])[3], 4) == 57.65


def test_the_backfill_goes_newest_first_and_remembers_its_days(env, monkeypatch):
    sq, trades, pages = env
    monkeypatch.setattr(sr, "repair_day", lambda sym, d, take, **k: {"flagged": 1, "replaced": 0})
    monkeypatch.setattr(bls, "enabled", lambda: True)
    with bls._lock:
        bls._covered5.add("SPY")
    today = date(2026, 11, 12)
    assert sr.pending_days(today, days=3) == [date(2026, 11, 11), date(2026, 11, 10), date(2026, 11, 9)]
    bls.spike_backfill_step(datetime(2026, 11, 12, 21, 0, tzinfo=_ET))
    assert sr.pending_days(today, days=3) == [date(2026, 11, 10), date(2026, 11, 9)]
    bls._reset_for_tests()                                      # a restart: bars.db keeps the ledger
    assert sr.pending_days(today, days=3) == [date(2026, 11, 10), date(2026, 11, 9)]


def test_the_settle_runs_the_repair_for_today(env, monkeypatch):
    sq, trades, pages = env
    seen = []
    monkeypatch.setattr(bls, "enabled", lambda: True)
    monkeypatch.setattr(bls, "SETTLE_ENABLED", True)
    monkeypatch.setattr(bls, "_fetch", lambda *a: [])
    monkeypatch.setattr(sr, "repair_day", lambda sym, d, take, **k: seen.append((sym, d)) or {"flagged": 2, "replaced": 1})
    with bls._lock:
        bls._covered5.add("SPY")
    counts = bls.settle_pass(datetime(2026, 11, 11, 20, 31, tzinfo=_ET))
    assert seen == [("SPY", NEW)] and counts["spike"]["flagged"] == 2 and counts["spike"]["replaced"] == 1


def test_on_a_quiet_day_the_0_3_percent_floor_keeps_a_small_wick_unflagged():
    d = OLD
    rows = []
    for i, r in enumerate(_day(d, 15)):
        p = r["o"]
        rows.append((r["t"], p, p + 0.01, p - 0.005, p + 0.005, r["v"]))        # a 1.5-cent median range
    t, o, h, l, c, v = rows[10]
    rows[10] = (t, o, c + 0.10, l, c, v)                     # 10 cents above the body: > 3 x median, < 0.3% of $60
    t2, o2, h2, l2, c2, v2 = rows[20]
    rows[20] = (t2, o2, c2 + 0.25, l2, c2, v2)               # 25 cents: beyond both
    assert [int(r[0]) for r in sr.flag(rows)] == [t2]


def test_a_spike_flagged_on_1m_and_5m_reads_the_5m_bucket_once_and_repairs_both(env):
    """#2825 review (2): one spike flags its 1m bar and its 5m bar; the 5m bucket's trades are read once and both
    rows are repaired from that one read (per-minute extremes, page by page)."""
    sq, trades, pages = env
    one = _day(NEW, 1, start=(14, 30), end=(15, 30), px=700.0)
    five = _day(NEW, 5, start=(9, 30), end=(16, 0), px=700.0)
    s1 = next(b for b in one if b["t"] == _ts(NEW, 15, 3))
    s5 = next(b for b in five if b["t"] == _ts(NEW, 15, 0))
    s1["h"] = s5["h"] = 774.18
    sq.put_bars("SPY", "1", one)
    sq.put_bars("SPY", "5", five)
    trades["rows"] = [_trade(NEW, 15, 0, 5, s5["o"]), _trade(NEW, 15, 1, 0, s5["c"] + 0.02),
                      _trade(NEW, 15, 3, 2, s1["o"]), _trade(NEW, 15, 3, 9, s1["c"] + 0.01),
                      _trade(NEW, 15, 3, 30, 774.18, [32], 103), _trade(NEW, 15, 4, 0, 771.29, [53, 52, 41], 125783)]
    got = sr.repair_day("SPY", NEW, lambda: None, trade_pages=pages)
    assert got == {"flagged": 2, "replaced": 2}
    assert trades["calls"] == [("SPY", _ts(NEW, 15, 0), _ts(NEW, 15, 5))], "one read of the 5m bucket"
    assert round(_row(sq, "SPY", "1", s1["t"])[2], 4) == round(max(s1["o"], s1["c"], s1["c"] + 0.01), 4)
    assert round(_row(sq, "SPY", "5", s5["t"])[2], 4) == round(max(s5["o"], s5["c"], s5["c"] + 0.02, s1["c"] + 0.01), 4)


def test_the_settles_same_day_repair_marks_today_done_so_the_backfill_never_re_reads_it(env, monkeypatch):
    """#2825 review (3): the settle's repair of today counts as that day's backfill."""
    sq, trades, pages = env
    monkeypatch.setattr(bls, "enabled", lambda: True)
    monkeypatch.setattr(bls, "SETTLE_ENABLED", True)
    monkeypatch.setattr(bls, "_fetch", lambda *a: [])
    monkeypatch.setattr(sr, "repair_day", lambda sym, d, take, **k: {"flagged": 0, "replaced": 0})
    with bls._lock:
        bls._covered5.add("SPY")
    bls.settle_pass(datetime(2026, 11, 11, 20, 31, tzinfo=_ET))
    assert NEW not in sr.pending_days(date(2026, 11, 12), days=3)
    assert sr.pending_days(date(2026, 11, 12), days=3) == [date(2026, 11, 10), date(2026, 11, 9)]


def test_a_settle_whose_repair_mostly_failed_leaves_today_pending(env, monkeypatch):
    sq, trades, pages = env
    monkeypatch.setattr(bls, "enabled", lambda: True)
    monkeypatch.setattr(bls, "SETTLE_ENABLED", True)
    monkeypatch.setattr(bls, "_fetch", lambda *a: [])

    def _boom(sym, d, take, **k):
        raise RuntimeError("provider 503")
    monkeypatch.setattr(sr, "repair_day", _boom)
    with bls._lock:
        for i in range(8):
            bls._covered5.add(f"T{i}")
    bls.settle_pass(datetime(2026, 11, 11, 20, 31, tzinfo=_ET))
    assert NEW in sr.pending_days(date(2026, 11, 12), days=3)



# ---- a settle cut by a restart (2026-12-10) -----------------------------------------------------------------------------

@pytest.fixture
def night(env, monkeypatch):
    """Ten names covered, the vendor answering nothing, `seen` = what the repair was asked."""
    from api.services import halfday_gap
    sq, trades, pages = env
    seen: list = []
    for k, v in (("enabled", lambda: True), ("SETTLE_ENABLED", True), ("_fetch", lambda *a: []), ("_settle_take", lambda: None)):
        monkeypatch.setattr(bls, k, v)
    monkeypatch.setattr(sr, "repair_day", lambda sym, d, take, **k: seen.append((sym, d)) or {"flagged": 0, "replaced": 0})
    monkeypatch.setattr(halfday_gap, "pending_days", lambda *a: [])
    with bls._lock:
        bls._covered5.update(f"T{i}" for i in range(10))
    return seen


NAMES = [f"T{i}" for i in range(10)]
AFTER = datetime(2026, 11, 12, 1, 0, tzinfo=_ET)                 # past midnight, the night of NEW


def test_a_resumed_settle_repairs_every_name_not_only_the_ones_to_go(night):
    for s in NAMES[:8]:
        bls._progress_add(20261111, s, "5")
    counts = bls.settle_pass(datetime(2026, 11, 11, 20, 31, tzinfo=_ET))
    assert counts["tickers"] == 2 and [s for s, _d in night] == NAMES and counts["spike"]["tickers"] == 10
    assert NEW not in sr.pending_days(date(2026, 11, 12), covered=10)


def test_one_with_nothing_left_to_settle_too(night):
    for s in NAMES:
        bls._progress_add(20261111, s, "5")
    bls.settle_pass(datetime(2026, 11, 11, 20, 31, tzinfo=_ET))
    assert [s for s, _d in night] == NAMES


def test_the_half_days_rebuild_is_every_names_too(night, monkeypatch):
    from api.services import halfday_gap
    asked: list = []
    monkeypatch.setattr(bls, "HALFDAY_GAP_ENABLED", True)
    monkeypatch.setattr(halfday_gap, "gap_window", lambda d: (1, 2))
    monkeypatch.setattr(halfday_gap, "done_days", lambda: set())
    monkeypatch.setattr(halfday_gap, "run_day", lambda d, names, *a, **k: asked.extend(names) or {})
    for s in NAMES[:8]:
        bls._progress_add(20261111, s, "5")
    bls.settle_pass(datetime(2026, 11, 11, 20, 31, tzinfo=_ET))
    assert asked == NAMES


@pytest.mark.parametrize("marked, again", [(7, True), (8, False), (10, False)])
def test_a_day_marked_over_too_few_of_the_names_is_run_again_once(night, marked, again):
    """What 12-10 was left as."""
    for d in (NEW, date(2026, 11, 10), date(2026, 11, 9)):
        sr.mark_done(d, {"tickers": 10})
    sr.mark_done(NEW, {"tickers": marked})
    bls.spike_backfill_step(AFTER)
    assert (night[:10] == [(s, NEW) for s in NAMES]) is again
    assert NEW not in sr.pending_days(AFTER.date(), covered=10), "and is whole then"


@pytest.mark.parametrize("day, whole", [(date(2026, 11, 9), False), (date(2026, 11, 6), True)])
def test_only_of_the_last_three_sessions(day, whole):
    """An older one was marked when fewer names were covered: it is not all done again."""
    monkey = {20261111: 10, 20261110: 10, 20261109: 10, 20261106: 10, int(day.strftime("%Y%m%d")): 2}
    real, sr._marks = sr._marks, lambda: monkey
    try:
        assert (day not in sr.pending_days(AFTER.date(), days=4, covered=10)) is whole
    finally:
        sr._marks = real


def test_before_the_names_are_covered_again_nothing_is_concluded(night):
    with bls._lock:
        bls._covered5.clear()
        bls._covered5.add("T0")
    for d in sr.pending_days(AFTER.date()):
        sr.mark_done(d, {"tickers": 10})
    assert bls.spike_backfill_step(AFTER) is None and night == []


def test_with_no_name_covered_yet_no_day_is_marked(night):
    with bls._lock:
        bls._covered5.clear()
    assert bls.spike_backfill_step(AFTER) is None and NEW in sr.pending_days(AFTER.date())


def test_it_ends_where_it_may_no_longer_run_and_the_day_stays_pending(night, monkeypatch):
    clock = iter([datetime(2026, 11, 12, 3, 59, tzinfo=_ET)] * 3 + [datetime(2026, 11, 12, 4, 0, tzinfo=_ET)] * 9)
    got = bls.spike_backfill_step(AFTER, clock=lambda: next(clock))
    assert got["stopped_after"] == 3 and [s for s, _d in night] == NAMES[:3]
    assert NEW in sr.pending_days(AFTER.date(), covered=10)


def test_the_loop_gives_it_the_clock():
    import inspect
    assert "spike_backfill_step(now, clock=lambda: datetime.now(_ET))" in inspect.getsource(bls._settle_loop)


def test_F1_the_keys_are_recorded_BEFORE_the_write(env, monkeypatch):
    """A crash between the two never leaves a repaired bar unrecorded: the record raising writes nothing; the write
    raising leaves the key recorded over the vendor's own row (harmless)."""
    sq, trades, pages = env
    day = _day(OLD, 15)
    spike = next(b for b in day if b["t"] == _ts(OLD, 13, 30))
    spike["l"] = 57.65
    sq.put_bars("RDDT", "15", day)
    trades["rows"] = [_trade(OLD, 13, 31, 0, spike["o"]), _trade(OLD, 13, 40, 0, spike["l"] + 2.55),
                      _trade(OLD, 13, 43, 44, 57.65, [32], 457), _trade(OLD, 13, 43, 45, 57.95, [32, 37], 2)]
    vendor_row = _row(sq, "RDDT", "15", spike["t"])
    real = sr.record_keys

    def rec_boom(*a, **k):
        raise RuntimeError("crash in the record")
    monkeypatch.setattr(sr, "record_keys", rec_boom)
    with pytest.raises(RuntimeError):
        sr.repair_day("RDDT", OLD, lambda: None, trade_pages=pages)
    assert _row(sq, "RDDT", "15", spike["t"]) == vendor_row and sr.repaired_keys("RDDT", "15", 0, 10 ** 10) == set()
    monkeypatch.setattr(sr, "record_keys", real)
    real_put = sq.put_bars

    def put_boom(*a, **k):
        raise RuntimeError("crash in the write")
    monkeypatch.setattr(sq, "put_bars", put_boom)
    with pytest.raises(RuntimeError):
        sr.repair_day("RDDT", OLD, lambda: None, trade_pages=pages)
    monkeypatch.setattr(sq, "put_bars", real_put)
    assert sr.repaired_keys("RDDT", "15", 0, 10 ** 10) == {spike["t"]}
    assert _row(sq, "RDDT", "15", spike["t"]) == vendor_row


def test_F3_a_key_carries_its_ET_day_and_legacy_days_are_a_snapshot(env):
    """A 19:30 ET key is its own ET day (not the next UTC day); the legacy days are the days done BEFORE the keys table
    was made, and a later record never turns a legacy day into a recorded one or the other way round."""
    sq, trades, pages = env
    sr.mark_done(OLD, {"tickers": 1, "flagged": 1, "replaced": 1})        # repaired before the record existed
    assert int(OLD.strftime("%Y%m%d")) in sr.unrecorded_repair_days()
    late = _ts(NEW, 19, 30)
    sr.record_keys("SPY", "5", [late], 1.0)
    ymd = sq._conn().execute("SELECT ymd FROM spike_repaired_keys WHERE ts=?", (late,)).fetchone()[0]
    assert ymd == int(NEW.strftime("%Y%m%d"))
    assert sr.unrecorded_repair_days() == {int(OLD.strftime("%Y%m%d"))}   # the snapshot, NEW not added
    sr.mark_done(NEW, {"tickers": 1, "flagged": 1, "replaced": 1})        # repaired WITH keys: never legacy
    assert sr.unrecorded_repair_days() == {int(OLD.strftime("%Y%m%d"))}

# ---- the overnight session (2026-12-07 on) -----------------------------------------------------------------------

def _overnight(d, step=5, px=60.0):
    """Quiet bars of `d`'s calendar day outside 04:00-20:00 ET."""
    out = []
    for lo, hi in (((0, 0), (4, 0)), ((21, 0), (23, 55))):
        t = _ts(d, *lo)
        while t < _ts(d, *hi):
            out.append({"t": t, "o": px, "h": px + 0.005, "l": px - 0.005, "c": px, "v": 10})
            t += step * 60
    return out


@pytest.mark.parametrize("tf,step", [("5", 5), ("15", 15)])
def test_quiet_overnight_bars_flag_no_more_daytime_wicks(env, tf, step):
    """An ordinary $0.28 wick: over 0.3% of the price, under three times the day's range, and over three times a range
    the overnight bars have shrunk."""
    sq, trades, pages = env
    day = _day(NEW, step)
    spike = day[10]
    spike["h"] = max(spike["o"], spike["c"]) + 0.28
    night = _overnight(NEW, step)
    sq.put_bars("SPY", tf, day + night)
    assert sr.flag([(b["t"], b["o"], b["h"], b["l"], b["c"], b["v"]) for b in day + night]), "the day as it was counted"
    assert sr.repair_day("SPY", NEW, lambda: None, trade_pages=pages) == {"flagged": 0, "replaced": 0}
    assert trades["calls"] == []


def test_an_overnight_bar_is_not_judged(env):
    sq, trades, pages = env
    night = _overnight(NEW)
    night[5]["h"] = night[-5]["h"] = 66.0
    sq.put_bars("SPY", "5", _day(NEW, 5) + night)
    trades["rows"] = [_trade(NEW, 0, 26, 0, 60.0), _trade(NEW, 23, 31, 0, 60.0)]
    assert sr.repair_day("SPY", NEW, lambda: None, trade_pages=pages) == {"flagged": 0, "replaced": 0}
    assert trades["calls"] == [] and _row(sq, "SPY", "5", night[5]["t"])[2] == 66.0


def test_a_day_whose_only_5m_is_overnight_is_repaired_from_its_15m(env):
    sq, trades, pages = env
    day = _day(NEW, 15)
    day[10]["h"] = 66.0
    sq.put_bars("SPY", "5", _overnight(NEW))
    sq.put_bars("SPY", "15", day)
    # (a bar's trades reach its own body: #4744's `overlaps_body`) the trade at the bar's open
    trades["rows"] = [_trade(NEW, 12, 1, 0, day[10]["o"])]
    assert sr.repair_day("SPY", NEW, lambda: None, trade_pages=pages) == {"flagged": 1, "replaced": 1}
    assert trades["calls"] == [("SPY", _ts(NEW, 12, 0), _ts(NEW, 12, 15))]


@pytest.mark.parametrize("t", [(4, 0), (9, 15), (16, 5), (19, 55)])
def test_the_whole_extended_session_is_still_judged(env, t):
    sq, trades, pages = env
    day = _day(NEW, 5, start=(4, 0), end=(20, 0))
    spike = next(b for b in day if b["t"] == _ts(NEW, *t))
    spike["h"] = 66.0
    sq.put_bars("SPY", "5", day + _overnight(NEW))
    trades["rows"] = [_trade(NEW, t[0], t[1] + 1, 0, spike["o"])]          # (at the bar's open: its body, #4744)
    assert sr.repair_day("SPY", NEW, lambda: None, trade_pages=pages) == {"flagged": 1, "replaced": 1}
    assert _row(sq, "SPY", "5", spike["t"])[2] < 61


def test_a_name_that_trades_round_the_clock_is_judged_at_every_hour(env):
    sq, trades, pages = env
    night = _overnight(NEW)
    night[5]["h"] = 66.0
    sq.put_bars("BTC-USD", "5", night)
    trades["rows"] = [_trade(NEW, 0, 26, 0, 60.0)]
    assert sr.repair_day("BTC-USD", NEW, lambda: None, trade_pages=pages) == {"flagged": 1, "replaced": 1}


# ---- review of #4744: a past day's repairs stop by day; trades on another scale; a resume point ----------------------

@pytest.mark.parametrize("ratio", [2.0, 0.1])
def test_trades_on_another_scale_never_rewrite_a_bar(env, ratio):
    """A split since the day rescaled the stored rows; the vendor's raw trades are on the old scale. 2:1 forward: the
    trades sit ~2x above the body (a huge false high); 1:10 reverse: ~0.1x below it (a real wick cut to the body)."""
    sq, trades, pages = env
    day = _day(OLD, 15)
    spike = next(b for b in day if b["t"] == _ts(OLD, 13, 30))
    spike["h"] = spike["c"] + 4.0                             # a flagged high
    sq.put_bars("SPLT", "15", day)
    p = spike["o"] * ratio
    trades["rows"] = [_trade(OLD, 13, 31, 0, p), _trade(OLD, 13, 40, 0, p + 0.3 * ratio), _trade(OLD, 13, 44, 0, p - 0.1)]
    got = sr.repair_day("SPLT", OLD, lambda: None, trade_pages=pages)
    assert got == {"flagged": 1, "replaced": 0, "off_scale": 1}
    assert round(_row(sq, "SPLT", "15", spike["t"])[2], 4) == round(spike["h"], 4), "left as stored"
    assert sr.overlaps_body((spike["o"] + 0.5, spike["o"] - 0.2), spike["o"], spike["c"])


def _halfday_and_wall(monkeypatch, wall):
    from api.services import halfday_gap as hg
    rebuilt: list = []
    monkeypatch.setattr(bls, "HALFDAY_GAP_ENABLED", True)
    monkeypatch.setattr(hg, "gap_window", lambda d: (1, 2))
    monkeypatch.setattr(hg, "done_days", lambda: set())
    monkeypatch.setattr(hg, "rebuild", lambda sym, d, take, **k: rebuilt.append(sym) or {"written": {}})
    monkeypatch.setattr(hg, "mark_done", lambda *a: rebuilt.append("MARKED"))
    monkeypatch.setattr(bls, "_wall_et", lambda: wall)
    return rebuilt


@pytest.mark.parametrize("wall, runs", [(datetime(2026, 11, 12, 8, 30, tzinfo=_ET), False),
                                        (datetime(2026, 11, 12, 3, 59, tzinfo=_ET), True),
                                        (datetime(2026, 11, 12, 19, 59, tzinfo=_ET), False),
                                        (datetime(2026, 11, 12, 20, 0, tzinfo=_ET), True)])
def test_a_resumed_past_day_repairs_nothing_from_04_00_to_20_00_and_stays_pending(night, monkeypatch, wall, runs):
    """(review of #4744) a past day cut by a restart and resumed at 08:30 repaired every name with no time check."""
    rebuilt = _halfday_and_wall(monkeypatch, wall)
    counts = bls._settle_pass(datetime(2026, 11, 11, 23, 59, tzinfo=_ET), repair_stop=bls.past_day_repair_stop)
    if runs:
        assert [s for s, _d in night] == NAMES and rebuilt == NAMES + ["MARKED"]
        assert NEW not in sr.pending_days(date(2026, 11, 12), covered=10)
    else:
        assert night == [] and rebuilt == []
        assert counts["spike"]["stopped_after"] == 0 and counts["halfday"]["stopped_after"] == 0
        assert NEW in sr.pending_days(date(2026, 11, 12), covered=10), "left for the backfill"


def test_the_run_route_gives_a_past_day_the_stop_and_today_none(night, monkeypatch):
    import time as _t
    got: list = []

    def gated(at, repair_stop=None):
        got.append((at.date(), repair_stop))
        bls._settle_gate.release()
        return {}
    monkeypatch.setattr(bls, "_settle_pass_gated", gated)
    now = datetime(2026, 11, 12, 22, 0, tzinfo=_ET)
    for day in ("2026-11-11", "2026-11-12"):
        assert bls.settle_run_day(day, now=now)[0] == 202
        for _ in range(200):
            if len(got) == (1 if day == "2026-11-11" else 2):
                break
            _t.sleep(0.01)
    assert got == [(date(2026, 11, 11), bls.past_day_repair_stop), (date(2026, 11, 12), None)]


def test_the_half_day_backfill_stops_where_it_may_no_longer_run(night, monkeypatch):
    from api.services import halfday_gap as hg
    rebuilt = _halfday_and_wall(monkeypatch, datetime(2026, 11, 12, 1, 0, tzinfo=_ET))
    monkeypatch.setattr(hg, "pending_days", lambda *a: [NEW])
    clock = iter([datetime(2026, 11, 12, 3, 59, tzinfo=_ET)] * 2 + [datetime(2026, 11, 12, 4, 0, tzinfo=_ET)] * 9)
    got = bls.halfday_backfill_step(AFTER, clock=lambda: next(clock))
    assert got["stopped_after"] == 2 and rebuilt == NAMES[:2]
    import inspect
    assert "halfday_backfill_step(now, clock=lambda: datetime.now(_ET))" in inspect.getsource(bls._settle_loop)


def test_a_cut_backfill_resumes_where_it_stopped_not_from_A(night):
    clock = iter([datetime(2026, 11, 12, 3, 59, tzinfo=_ET)] * 4 + [datetime(2026, 11, 12, 4, 0, tzinfo=_ET)] * 9)
    bls.spike_backfill_step(AFTER, clock=lambda: next(clock))
    assert [s for s, _d in night] == NAMES[:4]
    night.clear()
    got = bls.spike_backfill_step(AFTER)                      # the next night: the rest only
    assert [s for s, _d in night] == NAMES[4:] and got["resumed_skipped"] == 4
    assert NEW not in sr.pending_days(AFTER.date(), covered=10) and sr.progress(NEW) == set(), "marked, point cleared"


def test_a_doji_under_five_cents_is_not_off_scale_from_rounding_alone():
    """(review of #4754) stored to 4 decimals: 0.00996 is stored 0.0100."""
    assert sr.overlaps_body((0.00996, 0.00996), 0.0100, 0.0100)
    assert sr.overlaps_body((0.01004, 0.01004), 0.0100, 0.0100)
    assert not sr.overlaps_body((0.0200, 0.0199), 0.0100, 0.0100)                       # a 2-for-1, however small


def test_marking_a_day_clears_resume_points_older_than_the_backfill_reaches(env):
    from datetime import timedelta as _td
    far, near = NEW - _td(days=sr.HISTORY_DAYS * 2 + 15), date(2026, 11, 10)
    sr._progress_add(far, ["A"])
    sr._progress_add(near, ["B"])
    sr.run_day(NEW, [], lambda: None)
    assert sr.progress(far) == set() and sr.progress(near) == {"B"}
