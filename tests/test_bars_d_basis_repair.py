"""Stored dailies on another basis than the vendor's (bars_d_basis_repair, 2026-12-19). A real bars.db.

Shapes from production (read 2026-12-19): XLF's worker daily / 1.23 for years, POST's daily x 0.65 before the BellRing
spin-off on both stores, and BAM, where the VENDOR is the wrong one (the symbol was reassigned) and nothing is written."""
import inspect
from datetime import date, datetime, timedelta

import pytest

from api.services import bars_d_basis_repair as db, bars_fetch as bf, bars_regrain as rg, bars_sqlite as bs
from api.services import bars_corrections, bars_rebuild, bars_vendor_check as vc, ffseed
from tests.test_history_rev_corrections import store  # noqa: F401 -- fixture

DAYS = [int(d.strftime("%Y%m%d")) for d in (date(2025, 5, 1) + timedelta(n) for n in range(40))
        if d.weekday() < 5 and d != date(2025, 5, 26)]
VEND = (10.0, 11.0, 9.0, 10.5)
WRONG = DAYS[2:12]                 # ten sessions at k


def put(sym, rows):
    c = bs._conn()
    with bs._WRITE_LOCK:
        c.executemany("INSERT OR REPLACE INTO ohlcv(ticker,tf,ts,o,h,l,c,v) VALUES(?,?,?,?,?,?,?,?)",
                      [(sym, "D", t, *r) for t, r in rows])
        bs.bump_series_revs(c, [(sym, "D")], history={(sym, "D"): rows[0][0]}, changed_from={(sym, "D"): rows[0][0]})
        c.commit()


def held(sym):
    return {int(r[0]): tuple(r[1:6]) for r in bs._conn().execute(
        "SELECT ts, o, h, l, c, v FROM ohlcv WHERE ticker=? AND tf='D' ORDER BY ts", (sym,))}


def seed(sym, k=1 / 1.23, wrong=WRONG):
    put(sym, [(t, (*(x * k for x in VEND), int(1000 / k)) if t in wrong else (*VEND, 1000)) for t in DAYS])


def vendor(calls=None, answer=None):
    def v(sym, lo, hi):
        if calls is not None:
            calls.append(sym)
        return answer if answer is not None else {t: VEND for t in DAYS if lo <= t <= hi}
    return v


@pytest.fixture
def dbs(store, monkeypatch):
    monkeypatch.setenv("DATA_DIR", str(store))
    monkeypatch.setattr(vc, "REST", 0.0)
    monkeypatch.setattr(vc, "_must_stop", lambda now: False)
    monkeypatch.setattr(rg, "_split_pending", lambda: set())
    monkeypatch.setattr(bars_rebuild, "active", lambda t: False)
    monkeypatch.setattr(bars_corrections, "entries_for", lambda *a: {})
    monkeypatch.setitem(db.REVIEWED, "XLF", "test")
    monkeypatch.delitem(db.REVIEWED, "BAMX", raising=False)
    return store


def run(symbols=("XLF",), v=None, take=None):
    kw = {"take": take} if take else {}
    return db.run(20261219, tier="worker", symbols=list(symbols) if symbols is not None else None,
                  vendor=v or vendor(), clock=lambda: datetime(2026, 12, 19, 22, 0), today=date(2025, 6, 30), **kw)


def test_a_reviewed_run_at_one_ratio_is_moved_onto_the_vendors_basis(dbs, monkeypatch):
    monkeypatch.setenv("BARS_D_BASIS_REPAIR", "1")
    seed("XLF")
    before = bs.series_meta("XLF", "D")["history_rev"]
    out = run()
    assert all(held("XLF")[t] == (*VEND, 1000) for t in DAYS)
    assert out["tonight"]["written"] == len(WRONG)
    assert bs.series_meta("XLF", "D")["history_rev"] != before
    assert bs._conn().execute("SELECT COUNT(*) FROM d_basis_undo WHERE ticker='XLF'").fetchone()[0] == len(WRONG)


def test_an_unreviewed_ticker_is_only_named(dbs, monkeypatch):
    """BAM: the rule finds it, but the vendor is the wrong one there. Nothing is written without review."""
    monkeypatch.setenv("BARS_D_BASIS_REPAIR", "1")
    seed("BAMX", k=1.5)
    before = held("BAMX")
    out = run(["BAMX"])
    assert held("BAMX") == before
    assert out["tonight"]["unreviewed"] == len(WRONG) and out["named"] == {"BAMX:unreviewed": len(WRONG)}


def test_a_short_run_is_a_print_not_a_basis(dbs):
    seed("XLF", wrong=DAYS[3:5])
    rows, counts = db.plan_symbol("XLF", vendor())
    assert rows == [] and counts["lone"] == 2


def test_four_prices_not_at_one_ratio_are_left(dbs):
    put("XLF", [(t, (5.0, 9.9, 4.5, 5.25, 1000) if t in WRONG else (*VEND, 1000)) for t in DAYS])
    assert db.one_ratio((5.0, 5.5, 4.5, 5.25), VEND) == pytest.approx(0.5)           # (control)
    assert db.plan_symbol("XLF", vendor())[0] == []


def test_a_ratio_inside_the_band_is_left(dbs):
    seed("XLF", k=1.008)
    assert db.plan_symbol("XLF", vendor())[0] == []


def test_the_newest_session_is_never_judged(dbs):
    seed("XLF", wrong=DAYS[-4:])
    rows, _ = db.plan_symbol("XLF", vendor())
    assert [t for t, _o, _n in rows] == DAYS[-4:-1]


def test_a_corrected_session_inside_a_run_leaves_the_ticker(dbs, monkeypatch):
    seed("XLF")
    d = str(WRONG[4])
    monkeypatch.setattr(bars_corrections, "entries_for", lambda *a: {f"{d[:4]}-{d[4:6]}-{d[6:]}": [1]})
    rows, counts = db.plan_symbol("XLF", vendor())
    assert rows == [] and counts["corrected"] == len(WRONG)


def test_a_rebuilt_ticker_is_left(dbs, monkeypatch):
    seed("XLF")
    monkeypatch.setattr(bars_rebuild, "active", lambda t: True)
    calls = []
    assert db.plan_symbol("XLF", vendor(calls)) == ([], {"rebuilt": 1}) and calls == []


def test_no_vendor_answer_leaves_the_ticker(dbs):
    seed("XLF")
    rows, counts = db.plan_symbol("XLF", lambda *a: None)
    assert rows == [] and counts["vendor-unread"] == 1


def test_a_row_that_moved_since_the_plan_is_not_written(dbs):
    seed("XLF")
    rows, _ = db.plan_symbol("XLF", vendor())
    put("XLF", [(WRONG[0], (1.0, 1.0, 1.0, 1.0, 1))])
    w, r, _m = db.apply_symbol("XLF", rows)
    assert (w, r) == (len(WRONG) - 1, 1) and held("XLF")[WRONG[0]] == (1.0, 1.0, 1.0, 1.0, 1)


def test_dry_writes_nothing(dbs, monkeypatch):
    monkeypatch.delenv("BARS_D_BASIS_REPAIR", raising=False)
    assert db.mode() == "dry"
    seed("XLF")
    before = held("XLF")
    out = run()
    assert held("XLF") == before and out["tonight"]["rows"] == len(WRONG) and out["named"] == {"XLF": len(WRONG)}


def test_undo_puts_back_the_rows_and_a_holders_post_image(dbs, monkeypatch):
    monkeypatch.setenv("BARS_D_BASIS_REPAIR", "1")
    seed("XLF")
    before = held("XLF")
    t = WRONG[0]
    c = bs._conn()
    with bs._WRITE_LOCK:
        c.execute(bf._WM_UNDO_DDL)
        c.execute("INSERT INTO wm_rewrite_undo VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL)",
                  ("XLF", "D", 1, t, 1.0, 2.0, 0.5, 1.5, 7, *before[t]))
        c.commit()
    assert run()["tonight"]["held_moved"] == 1
    post = c.execute("SELECT o2, h2, l2, c2, v2 FROM wm_rewrite_undo WHERE ticker='XLF'").fetchone()
    assert tuple(post) == (*VEND, 1000)
    monkeypatch.setenv("BARS_D_BASIS_REPAIR", "undo")
    run()
    assert held("XLF") == before
    assert tuple(c.execute("SELECT o2, h2, l2, c2, v2 FROM wm_rewrite_undo WHERE ticker='XLF'").fetchone()) == before[t]


def test_a_ticker_whose_split_is_unfinished_is_left(dbs, monkeypatch):
    monkeypatch.setenv("BARS_D_BASIS_REPAIR", "1")
    monkeypatch.setattr(rg, "_split_pending", lambda: {"XLF"})
    seed("XLF")
    before = held("XLF")
    assert run()["tonight"]["split_pending"] == 1 and held("XLF") == before


def test_only_a_ticker_off_at_a_sample_session_is_read_from_the_vendor(dbs, monkeypatch):
    monkeypatch.setenv("BARS_D_BASIS_REPAIR", "1")
    seed("XLF")
    put("POST", [(t, (*VEND, 1000)) for t in DAYS])
    sample = {"__day__": WRONG[3], "XLF": 10.5, "POST": 10.5}
    calls = []
    out = run(symbols=None, v=vendor(calls), take=lambda d: sample)
    assert calls == ["XLF"] and out["tonight"]["written"] == len(WRONG)


def test_the_sample_days_are_the_quarters():
    q = ["1998-01-01", "1998-04-01", "1998-07-01", "1998-10-01"]
    assert db.sample_days(date(1999, 1, 20)) == q + ["1999-01-01"]
    assert db.sample_days(date(1999, 1, 5)) == q                   # a session of the last week may still settle


def test_mode_values(monkeypatch):
    for v, want in (("0", "off"), ("1", "on"), ("dry", "dry"), ("undo", "undo"), ("junk", "dry")):
        monkeypatch.setenv("BARS_D_BASIS_REPAIR", v)
        assert db.mode() == want


def test_the_worker_runs_it_before_its_packs():
    src = inspect.getsource(ffseed._nightly)
    assert src.index("bars_d_basis_repair.before_build(asof)") < src.index("import ffseed_intraday as intraday")


def test_bars_api_runs_it_in_the_leaders_settle_loop():
    from api.services import bars_live_store as bls
    src = inspect.getsource(bls)
    assert "_dbasis.due(datetime.now(_ET))" in src and "_dbasis.run(_ymd_due)" in src


def test_a_follower_never_runs_it(dbs, monkeypatch):
    from api.services import bars_api_roles
    monkeypatch.setattr(bars_api_roles, "_role", "follower")
    with pytest.raises(bars_api_roles.LeaderOnly):
        run()
