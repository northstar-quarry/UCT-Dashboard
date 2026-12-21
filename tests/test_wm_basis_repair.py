"""Old W / M rows on the app's basis, and repair-held rows at the grain (wm_basis_repair, 2026-12-19). A real bars.db.

The shapes are production's (read 2026-12-19): LGND / CASS / BAM worker W rows at ONE ratio to their own daily (a factor
the daily does not carry), POST / XLF dailies that are not the vendor's (never written), ALLY's W 37.560326 held by a
wm_rewrite (its undo must still find what it wrote)."""
import inspect
import json
from datetime import date, datetime, timedelta

import pytest

from api.services import bars_fetch as bf, bars_regrain as rg, bars_sqlite as bs, bars_vendor_check as vc
from api.services import ffseed, wm_basis_repair as wb
from tests.test_history_rev_corrections import store  # noqa: F401 -- fixture

HOLIDAYS = {date(2025, 4, 18), date(2025, 5, 26)}
DAYS = [d for d in (date(2025, 4, 1) + timedelta(n) for n in range(64)) if d.weekday() < 5 and d not in HOLIDAYS]
DAY = (10.0, 11.0, 9.0, 10.5, 100)
WK = 20250509                      # a complete week: 05-05..05-09
WK2 = 20250516
APR = 20250401                     # a complete month


def ymd(d):
    return int(d.strftime("%Y%m%d"))


def put(sym, tf, rows):
    c = bs._conn()
    with bs._WRITE_LOCK:
        c.executemany("INSERT OR REPLACE INTO ohlcv(ticker,tf,ts,o,h,l,c,v) VALUES(?,?,?,?,?,?,?,?)",
                      [(sym, tf, t, *r) for t, r in rows])
        bs.bump_series_revs(c, [(sym, tf)], history={(sym, tf): rows[0][0]}, changed_from={(sym, tf): rows[0][0]})
        c.commit()


def held(sym, tf):
    return {int(r[0]): tuple(r[1:6]) for r in bs._conn().execute(
        "SELECT ts, o, h, l, c, v FROM ohlcv WHERE ticker=? AND tf=? ORDER BY ts", (sym, tf))}


def seed(sym, k=0.5, days=DAYS, tf="W"):
    """A daily on the vendor's basis; its W / M rows its own resample, but the one(s) at WK (or APR) at ratio k."""
    put(sym, "D", [(ymd(d), DAY) for d in days])
    rs = wb.resample({ymd(d): DAY for d in days}, tf)
    bad = {WK, WK2} if tf == "W" else {APR}
    put(sym, tf, [(key, (r[0] * k, r[1] * k, r[2] * k, r[3] * k, int(r[4] / k)) if key in bad else r)
                  for key, r in sorted(rs.items())])
    return rs


def vendor_of(rows=None, calls=None):
    """A vendor that answers the daily's own resample (its adjusted aggregates), or `rows`."""
    def v(sym, tf, lo, hi):
        if calls is not None:
            calls.append((sym, tf, lo, hi))
        if rows is not None:
            return rows
        return {k: r[:4] for k, r in wb.resample(held(sym, "D"), tf).items()}
    return v


@pytest.fixture
def wbs(store, monkeypatch):
    monkeypatch.setenv("DATA_DIR", str(store))
    monkeypatch.setattr(vc, "REST", 0.0)
    monkeypatch.setattr(vc, "_must_stop", lambda now: False)
    monkeypatch.setattr(rg, "_split_pending", lambda: set())
    return store


def run(job="basis", vendor=None, symbols=None):
    return wb.run(20261219, job=job, tier="worker", symbols=symbols, vendor=vendor or vendor_of(),
                  clock=lambda: datetime(2026, 12, 19, 22, 0))


# ---- the basis ------------------------------------------------------------------------------------------------------

def test_a_w_row_at_one_ratio_to_its_vendor_proven_daily_is_taken_back(wbs, monkeypatch):
    monkeypatch.setenv("BARS_WM_BASIS_REPAIR", "1")
    rs = seed("LGND", k=1 / 1.6)
    before = bs.series_meta("LGND", "W")["history_rev"]
    out = run()
    assert held("LGND", "W")[WK] == (10.0, 11.0, 9.0, 10.5, 500) == rs[WK]
    assert held("LGND", "W")[WK2] == rs[WK2]
    assert out["tonight"]["written"] == 2
    assert bs.series_meta("LGND", "W")["history_rev"] != before
    log = bs._conn().execute("SELECT kind, o, o2 FROM wm_basis_undo WHERE ticker='LGND' AND ts=?", (WK,)).fetchone()
    assert log == ("basis", pytest.approx(10.0 / 1.6), 10.0)


def test_the_volume_is_taken_back_by_the_same_factor(wbs):
    seed("BAMX", k=1 / 1.5)
    plan, _ = wb.plan_basis("BAMX", vendor_of())
    assert dict((k, n) for k, _o, n in plan["W"])[WK] == (10.0, 11.0, 9.0, 10.5, 500)


def test_a_month_on_another_basis_is_taken_back(wbs):
    rs = seed("ACMR", k=3.0, tf="M")
    plan, _ = wb.plan_basis("ACMR", vendor_of())
    assert [(k, n) for k, _o, n in plan["M"]] == [(APR, rs[APR])]


def test_a_daily_that_is_not_the_vendors_is_never_spread(wbs):
    """POST / XLF: the vendor's period sits elsewhere than the store's daily: the daily is the wrong one, not the row."""
    seed("POST", k=1 / 1.53)
    other = {k: tuple(x * 1.53 for x in r[:4]) for k, r in wb.resample(held("POST", "D"), "W").items()}
    plan, counts = wb.plan_basis("POST", vendor_of(other))
    assert plan == {} and counts["daily-off"] == 2


def test_a_period_the_vendor_has_no_row_of_is_left(wbs):
    seed("CRVO")
    plan, counts = wb.plan_basis("CRVO", vendor_of({}))
    assert plan == {} and counts["no-vendor"] == 2


def test_no_vendor_answer_leaves_the_ticker(wbs):
    seed("ITUB")
    plan, counts = wb.plan_basis("ITUB", lambda *a: None)
    assert plan == {} and counts["vendor-unread"] == 2


def test_a_reused_symbols_earlier_listing_is_never_proved_or_written(wbs):
    """BBBY: Bed Bath & Beyond's rows (to 2023) under the ticker Beyond Inc took in 2025, its stored W at 1/1.1 to that
    earlier company's daily, the vendor's rows under the name agreeing with it. Only the CURRENT listing is read."""
    old = [d for d in DAYS if d < date(2025, 5, 12)]            # the earlier listing: weeks to WK2's Monday
    new = [d for d in (date(2025, 11, 3) + timedelta(n) for n in range(40)) if d.weekday() < 5
           and d not in (date(2025, 11, 27), date(2025, 12, 25))]
    put("BBBX", "D", [(ymd(d), (0.4, 0.44, 0.36, 0.42, 100)) for d in old] + [(ymd(d), DAY) for d in new])
    rs = wb.resample(held("BBBX", "D"), "W")
    bad = {WK, ymd(date(2025, 11, 14))}
    put("BBBX", "W", [(key, (*(x / 1.1 for x in r[:4]), int(r[4] * 1.1)) if key in bad else r)
                      for key, r in sorted(rs.items())])
    plan, counts = wb.plan_basis("BBBX", vendor_of())
    assert [k for k, _o, _n in plan["W"]] == [ymd(date(2025, 11, 14))]        # (control) the current listing's row
    assert counts["earlier-listing"] >= 1 and WK not in [k for k, _o, _n in plan["W"]]


def test_a_bad_print_is_not_a_basis(wbs):
    """Four prices NOT at one ratio (three at 0.5, the high at 0.9): a wrong row of another kind, never rescaled here."""
    seed("WICK", k=1.0)
    put("WICK", "W", [(WK, (5.0, 9.9, 4.5, 5.25, 1000))])
    assert wb.one_ratio((5.0, 9.9, 4.5, 5.25), (10.0, 11.0, 9.0, 10.5)) is None
    assert wb.one_ratio((5.0, 5.5, 4.5, 5.25), (10.0, 11.0, 9.0, 10.5)) == pytest.approx(0.5)     # (control)
    assert wb.plan_basis("WICK", vendor_of())[0] == {}


def test_a_ratio_inside_the_basis_band_is_left(wbs):
    seed("NEAR", k=1.008)
    assert wb.plan_basis("NEAR", vendor_of())[0] == {}


def test_a_period_the_daily_misses_a_session_of_is_left(wbs):
    seed("HOLE", days=[d for d in DAYS if d != date(2025, 5, 7)])
    plan, counts = wb.plan_basis("HOLE", vendor_of())
    assert [k for k, _o, _n in plan.get("W", [])] == [WK2] and counts["incomplete"] == 1


def test_the_period_in_progress_is_never_a_candidate(wbs):
    days = [d for d in DAYS if d <= date(2025, 5, 14)]           # the daily ends inside WK2's week
    seed("TAIL", days=days)
    plan, _ = wb.plan_basis("TAIL", vendor_of())
    assert [k for k, _o, _n in plan["W"]] == [WK]


def test_a_proven_daily_needs_no_vendor(wbs, monkeypatch):
    monkeypatch.setitem(wb.PROVEN_DAILY, "BAMP", "test")
    rs = seed("BAMP", k=1 / 1.5)
    calls = []
    plan, _ = wb.plan_basis("BAMP", vendor_of({}, calls))
    assert calls == [] and dict((k, n) for k, _o, n in plan["W"])[WK] == rs[WK]


def test_a_row_that_moved_since_the_plan_is_not_written(wbs):
    seed("RACE")
    plan, _ = wb.plan_basis("RACE", vendor_of())
    put("RACE", "W", [(WK, (1.0, 1.0, 1.0, 1.0, 1))])
    w, r, _m = wb.apply_series("RACE", "W", plan["W"], "basis")
    assert (w, r) == (1, 1) and held("RACE", "W")[WK] == (1.0, 1.0, 1.0, 1.0, 1)


def test_dry_writes_nothing_and_names_what_it_would(wbs, monkeypatch):
    monkeypatch.delenv("BARS_WM_BASIS_REPAIR", raising=False)
    assert wb.mode() == "dry"
    seed("DRY")
    before = held("DRY", "W")
    out = run()
    assert held("DRY", "W") == before and out["tonight"]["rows"] == 2 and out["named"] == {"DRY:W": 2}


def test_a_ticker_whose_split_is_unfinished_is_left(wbs, monkeypatch):
    monkeypatch.setenv("BARS_WM_BASIS_REPAIR", "1")
    monkeypatch.setattr(rg, "_split_pending", lambda: {"SPLT"})
    seed("SPLT")
    before = held("SPLT", "W")
    assert run()["tonight"]["split_pending"] == 1 and held("SPLT", "W") == before


def test_undo_puts_every_row_back(wbs, monkeypatch):
    monkeypatch.setenv("BARS_WM_BASIS_REPAIR", "1")
    seed("UND")
    before = held("UND", "W")
    run()
    assert held("UND", "W") != before
    monkeypatch.setenv("BARS_WM_BASIS_REPAIR", "undo")
    assert run()["tonight"]["written"] == 2 and held("UND", "W") == before


def test_a_row_another_repair_holds_carries_its_post_image(wbs):
    """BAM's worker W rows may be a wm_rewrite's: after this write its undo must still find its row."""
    rs = seed("HOLD")
    c = bs._conn()
    with bs._WRITE_LOCK:
        c.execute(bf._WM_UNDO_DDL)
        c.execute("INSERT INTO wm_rewrite_undo VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL)",
                  ("HOLD", "W", 1, WK, 1.0, 2.0, 0.5, 1.5, 7, *held("HOLD", "W")[WK]))
        c.commit()
    plan, _ = wb.plan_basis("HOLD", vendor_of())
    assert wb.apply_series("HOLD", "W", plan["W"], "basis")[2] == 1
    post = c.execute("SELECT o2, h2, l2, c2, v2 FROM wm_rewrite_undo WHERE ticker='HOLD'").fetchone()
    assert tuple(post) == rs[WK]
    assert bf.wm_undo("HOLD", "W")["restored"] == 1 and held("HOLD", "W")[WK] == (1.0, 2.0, 0.5, 1.5, 7)


def test_mode_values():
    for v, want in (("0", "off"), ("1", "on"), ("dry", "dry"), ("undo", "undo"), ("junk", "dry")):
        import os
        os.environ["BARS_WM_BASIS_REPAIR"] = v
        try:
            assert wb.mode() == want
        finally:
            del os.environ["BARS_WM_BASIS_REPAIR"]


# ---- the held re-grain ----------------------------------------------------------------------------------------------

def hold(sym, tf, ts, pre, post):
    c = bs._conn()
    with bs._WRITE_LOCK:
        c.execute(bf._WM_UNDO_DDL)
        c.execute("INSERT INTO wm_rewrite_undo VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL)", (sym, tf, 5, ts, *pre, *post))
        c.commit()


ALLY = (37.1, 37.560326, 36.9, 37.4, 1000)
ALLY_PRE = (37.0, 37.5, 36.8, 37.3, 900)


def test_a_held_row_past_the_grain_is_re_grained_and_its_holder_still_undoes(wbs, monkeypatch):
    monkeypatch.setenv("BARS_REGRAIN_HELD", "1")
    put("ALLY", "W", [(20261211, ALLY)])
    hold("ALLY", "W", 20261211, ALLY_PRE, ALLY)
    assert rg.plan_series("ALLY", "W")[1]["repair_held"] == 1          # what bars_regrain leaves
    out = run("held", symbols=["ALLY"])
    assert held("ALLY", "W")[20261211] == (37.1, 37.5603, 36.9, 37.4, 1000)
    assert out["tonight"]["held_moved"] == 1
    assert bf.wm_undo("ALLY", "W")["restored"] == 1 and held("ALLY", "W")[20261211] == ALLY_PRE


def test_an_unheld_row_past_the_grain_is_left_to_bars_regrain(wbs):
    put("FFR", "W", [(20261211, ALLY)])
    assert wb.plan_held("FFR")[0] == {}


def test_a_held_subpenny_row_keeps_its_digits(wbs):
    row = (0.00035, 0.0004, 0.0003, 0.00035, 10)
    put("AAGC", "W", [(20261211, row)])
    hold("AAGC", "W", 20261211, row, row)
    plan, counts = wb.plan_held("AAGC")
    assert plan == {} and counts["subpenny"] == 1


def test_undo_of_a_held_re_grain_puts_back_the_row_and_the_holders_post_image(wbs, monkeypatch):
    monkeypatch.setenv("BARS_REGRAIN_HELD", "1")
    put("ALLY", "W", [(20261211, ALLY)])
    hold("ALLY", "W", 20261211, ALLY_PRE, ALLY)
    run("held", symbols=["ALLY"])
    monkeypatch.setenv("BARS_REGRAIN_HELD", "undo")
    run("held", symbols=["ALLY"])
    assert held("ALLY", "W")[20261211] == ALLY
    post = bs._conn().execute("SELECT o2, h2, l2, c2, v2 FROM wm_rewrite_undo WHERE ticker='ALLY'").fetchone()
    assert tuple(post) == ALLY


def test_dry_held_writes_nothing(wbs, monkeypatch):
    monkeypatch.delenv("BARS_REGRAIN_HELD", raising=False)
    put("ALLY", "W", [(20261211, ALLY)])
    hold("ALLY", "W", 20261211, ALLY_PRE, ALLY)
    out = run("held", symbols=["ALLY"])
    assert held("ALLY", "W")[20261211] == ALLY and out["tonight"]["rows"] == 1 and out["tonight"]["held_moved"] == 1


# ---- where it runs --------------------------------------------------------------------------------------------------

def test_the_worker_runs_both_jobs_before_its_packs():
    src = inspect.getsource(ffseed._nightly)
    assert src.index("wm_basis_repair.before_build(asof)") < src.index("import ffseed_intraday as intraday")


def test_bars_api_runs_both_jobs_in_the_leaders_settle_loop():
    from api.services import bars_live_store as bls
    src = inspect.getsource(bls)
    assert "_wmb.due(datetime.now(_ET), _wmb_job)" in src and "_wmb.run(_ymd_due, job=_wmb_job)" in src
    assert wb.JOBS == ("basis", "held")


def test_a_follower_never_runs_it(wbs, monkeypatch):
    from api.services import bars_api_roles
    monkeypatch.setattr(bars_api_roles, "_role", "follower")
    with pytest.raises(bars_api_roles.LeaderOnly):
        run()
