"""Stored daily bars of sessions the vendor has no bar of, removed (api/services/bars_daily_phantom.py).

The defect (read only, 2026-12-19/20): 89 of the 97 quiet-day D gaps end on a session the vendor's grouped AND per-ticker
daily lack (58 on 2026-12-09: Yahoo's flat no-trade rows of the tail fill). Pinned:
  * found: a stored D row whose session's PROVEN grouped answer lacks the ticker; a short or unread session judges
    nothing; an index / Yahoo-only symbol is never a candidate;
  * confirmed: removed only where the per-ticker daily is NON-EMPTY and lacks the session too (an empty answer: an
    error, or a name the vendor writes otherwise, is never touched);
  * the write: all or nothing per ticker, compare-and-set, logged; its week and month rewritten from the daily without
    it (removed when emptied), a W / M row that is not the daily's resample left alone; undo puts every row back;
  * dry writes nothing; off reads nothing; the loop calls it.
A real bars.db in a temp dir, a stubbed vendor. Prices synthetic.
"""
from __future__ import annotations

import inspect
from datetime import date, datetime
from zoneinfo import ZoneInfo

import pytest

from api.services import bars_daily_holes as dh, bars_daily_phantom as ph, bars_fetch as bf
from api.services import bars_live_store as bls

ET = ZoneInfo("America/New_York")
TODAY = date(2026, 12, 10)                                         # a Thursday
CAL = dh.calendar(datetime(2026, 12, 10, 21, 0, tzinfo=ET), 40)   # the sessions before it
PHANTOM = [20261203, 20261204]                                     # a Wednesday and Thursday


def bar(d: int, k: float = 1.0) -> tuple:
    p = 50.0 + CAL.index(d) * 0.1
    return (round(p, 4), round(p + 1, 4), round(p - 1, 4), round(p + 0.5, 4), 1000)


@pytest.fixture
def env(tmp_path, monkeypatch):
    from api.services import bars_sqlite as sq
    monkeypatch.setattr(sq, "_DB_PATH", str(tmp_path / "bars.db"))
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.delenv(ph.ENV, raising=False)
    sq.bump_db_epoch()
    sq.init_db()
    bls._reset_for_tests()
    monkeypatch.setattr(ph, "SESSIONS", 30)
    monkeypatch.setattr(bf, "_fmt_sqlite_bars", lambda rows, tf, ticker=None, _f=bf._fmt_sqlite_bars: _f(rows, tf, None))
    monkeypatch.setattr("api.services.intraday_split_heal._invalidate_served_caches", lambda s, tfs: None)
    days = [d for d in CAL if d <= PHANTOM[-1]]
    sq.put_bars("XLP", "D", [dict(zip("ohlcv", bar(d)), t=dh._iso(d)) for d in days], date_tf=True)
    served = bf._fmt_sqlite_bars([(d, *bar(d)) for d in days], "D")
    sq.put_bars("XLP", "W", bf._resample_weekly_iso(served), date_tf=True)
    sq.put_bars("XLP", "M", bf._resample_monthly_iso(served), date_tf=True)
    v = {"lacks": set(PHANTOM), "per": [d for d in days if d not in PHANTOM], "reads": [], "grouped": [],
         "ident": {"state": "inactive", "delisted": 20261203, "heirs": []}}

    def grouped(d):
        v["grouped"].append(d)
        return {**({"XLP": bar(d)} if d not in v["lacks"] else {}),
                **{f"OTHER{i}": tuple(x * (2 + i) for x in bar(d)[:4]) + (1000,) for i in range(40)}}

    def vendor(sym, lo, hi):
        v["reads"].append(sym)
        return list(v["per"])
    v["grouped_fn"], v["vendor_fn"] = grouped, vendor
    yield sq, v
    bls._reset_for_tests()
    sq.bump_db_epoch()


def rows(sq, tf, sym="XLP") -> dict:
    return {int(r[0]): tuple(r[1:]) for r in sq._conn().execute(
        "SELECT ts, o, h, l, c, v FROM ohlcv WHERE ticker=? AND tf=? ORDER BY ts", (sym, tf)).fetchall()}


def go(v, how="on", **kw):
    return ph.run(TODAY, how, grouped=v["grouped_fn"], vendor=v["vendor_fn"], ident=lambda s: v["ident"], **kw)


def test_the_window_is_full_settled_sessions_newest_first():
    w = ph.window(TODAY, 10)
    assert w[0] == 20261204 and w == sorted(w, reverse=True) and len(w) == 10
    assert 20261127 not in w and 20261126 not in w                   # the half day; Thanksgiving


def test_rows_the_grouped_daily_lacks_and_the_per_ticker_daily_lacks_are_removed_with_their_week_and_month(env):
    sq, v = env
    d_before, w_before, m_before = rows(sq, "D"), rows(sq, "W"), rows(sq, "M")
    rec = go(v)
    n = rec["count"]
    assert (n["rows"], n["removed"], n["unconfirmed"], n["raced"]) == (2, 2, 0, 0)
    assert rec["tickers"] == {"XLP": ["2026-12-03", "2026-12-04"]}
    d_after = rows(sq, "D")
    assert set(d_before) - set(d_after) == set(PHANTOM)
    # the week of 12-04 is the resample of the daily without the two days; the month too
    served = bf._fmt_sqlite_bars([(d, *r) for d, r in sorted(d_after.items())], "D")
    want_w = {int(p["t"].replace("-", "")): p for p in bf._resample_weekly_iso(served)}
    wk = bf._wm_key_of("W", 20261204)
    assert not bf._wm_differs((wk, *rows(sq, "W")[wk]), want_w[wk])
    mk = bf._wm_key_of("M", 20261204)
    want_m = {int(p["t"].replace("-", "")): p for p in bf._resample_monthly_iso(served)}
    assert not bf._wm_differs((mk, *rows(sq, "M")[mk]), want_m[mk])
    assert rows(sq, "W")[wk] != w_before[wk]
    # undo puts every row back exactly
    out = ph.undo(int(TODAY.strftime("%Y%m%d")))
    assert out["kept"] == 0 and out["restored"] >= 3
    assert (rows(sq, "D"), rows(sq, "W"), rows(sq, "M")) == (d_before, w_before, m_before)


def test_a_period_emptied_by_the_removal_is_removed(env):
    sq, v = env
    v["lacks"] = {20261201, 20261202, 20261203, 20261204}             # every session of December so far
    v["per"] = [d for d in v["per"] if d < 20261201]
    go(v)
    assert bf._wm_key_of("M", 20261201) not in rows(sq, "M")
    assert bf._wm_key_of("W", 20261204) in rows(sq, "W")               # (11-30, a Monday, is still in that week)
    ph.undo()
    assert bf._wm_key_of("M", 20261201) in rows(sq, "M") and 20261204 in rows(sq, "D")


def test_dry_writes_nothing_and_off_reads_nothing(env, monkeypatch):
    sq, v = env
    before = rows(sq, "D")
    rec = go(v, how="dry")
    assert rec["count"]["to_remove"] == 2 and rec["count"]["removed"] == 0 and rows(sq, "D") == before
    monkeypatch.setenv(ph.ENV, "0")
    monkeypatch.setattr(dh, "quiet", lambda now: True)
    assert ph.tick(datetime(2026, 12, 10, 18, 0, tzinfo=ET)) is None


def test_an_empty_per_ticker_answer_leaves_the_ticker_whole(env):
    sq, v = env
    v["per"] = []
    before = rows(sq, "D")
    rec = go(v)
    assert rec["count"]["unconfirmed"] == 1 and rows(sq, "D") == before


def test_a_session_the_per_ticker_daily_has_is_kept(env):
    sq, v = env
    v["per"] = v["per"] + [20261204]
    rec = go(v)
    assert rec["tickers"] == {"XLP": ["2026-12-03"]} and rec["count"]["vendor_has"] == 1
    assert 20261204 in rows(sq, "D") and 20261203 not in rows(sq, "D")


def test_a_short_or_unread_session_judges_nothing(env):
    sq, v = env
    real = v["grouped_fn"]

    def grouped(d):
        if d == 20261204:
            raise RuntimeError("503")
        if d == 20261203:
            return {"XLP": bar(d)} if False else {f"OTHER{i}": bar(d) for i in range(10)}    # a quarter of a market
        return real(d)
    rec = ph.run(TODAY, "on", grouped=grouped, vendor=v["vendor_fn"], ident=lambda s: v["ident"])
    assert rec["count"]["unread"] == 1 and rec["count"]["short"] == 1 and rec["count"]["rows"] == 0
    assert set(PHANTOM) <= set(rows(sq, "D"))


def test_a_row_changed_since_it_was_read_rolls_the_ticker_back(env, monkeypatch):
    sq, v = env
    real = ph.remove

    def racing(sym, night, rs, plan):
        sq.put_bars("XLP", "D", [dict(zip("ohlcv", (9.0, 9.5, 8.5, 9.2, 77)), t=dh._iso(20261204))], date_tf=True)
        return real(sym, night, rs, plan)
    w_before = rows(sq, "W")
    rec = go(v, write=racing)
    assert rec["count"]["raced"] == 1 and rec["count"]["removed"] == 0
    assert 20261203 in rows(sq, "D") and rows(sq, "W") == w_before            # nothing of the ticker written


def test_a_week_that_is_not_the_dailys_resample_is_left_alone(env):
    sq, v = env
    wk = bf._wm_key_of("W", 20261204)
    sq._conn().execute("UPDATE ohlcv SET h=h+5 WHERE ticker='XLP' AND tf='W' AND ts=?", (wk,))
    sq._conn().commit()
    held = rows(sq, "W")[wk]
    rec = go(v)
    assert rec["count"]["wm_left"] >= 1 and rows(sq, "W")[wk] == held and 20261204 not in rows(sq, "D")


def test_an_index_and_a_rebuilt_daily_are_never_touched(env):
    sq, v = env
    sq.put_bars("VIX", "D", [dict(zip("ohlcv", bar(20261204)), t=dh._iso(20261204))], date_tf=True)
    rec = go(v, busy=lambda s: s == "XLP")
    assert "VIX" not in rec["tickers"] and rec["count"]["rebuilt"] == 1 and set(PHANTOM) <= set(rows(sq, "D"))


def test_the_daily_hole_loop_runs_it():
    src = inspect.getsource(dh.start)
    assert src.index("bars_late_volume.tick(now)") < src.index("bars_daily_phantom.tick(now)")


def test_the_day_runs_once_and_a_ticker_the_vendor_answers_nothing_for_is_not_asked_again(env, monkeypatch):
    sq, v = env
    monkeypatch.setenv(ph.ENV, "dry")
    monkeypatch.setattr(dh, "quiet", lambda now: True)
    monkeypatch.setattr(dh, "shared_session", lambda d, today: v["grouped_fn"](d))
    monkeypatch.setattr(dh, "_server", {"name": "worker", "building": None})
    monkeypatch.setattr("api.services.bars_rebuild.active", lambda s: False)
    monkeypatch.setattr(ph, "vendor_days", lambda sym, lo, hi: v["reads"].append(sym) or [])
    evening = datetime(2026, 12, 10, 18, 0, tzinfo=ET)
    rec = ph.tick(evening)
    assert rec["count"]["unconfirmed"] == 1 and rec["empty_since"] == {"XLP": "2026-12-10"} and v["reads"] == ["XLP"]
    assert ph.tick(evening) is None                                     # once a day
    rec = ph.tick(datetime(2026, 12, 11, 18, 0, tzinfo=ET))
    assert v["reads"] == ["XLP"] and rec["count"]["skipped"] == 1     # not asked again
    assert ph._load()["empty_since"] == {"XLP": "2026-12-10"}


# ---- a live name's rows are kept (review of the 32 replay symbols, 2026-12-20) --------------------------------------

@pytest.mark.parametrize("ident, kept", [
    ({"state": "active", "delisted": None, "heirs": []}, "kept_live"),           # AES-like: live, the vendor lacks a day
    ({"state": "unknown", "delisted": None, "heirs": []}, "kept_live"),
    (None, "kept_pending"),                                                        # the reference read failed
])
def test_a_live_tickers_priced_rows_are_kept(env, ident, kept):
    sq, v = env
    v["ident"] = ident
    before = rows(sq, "D")
    rec = ph.run(TODAY, "on", grouped=v["grouped_fn"], vendor=v["vendor_fn"],
                 ident=lambda s: (_ for _ in ()).throw(RuntimeError("503")) if ident is None else ident)
    assert rec["count"][kept] == 2 and rec["count"]["removed"] == 0 and rows(sq, "D") == before


def test_a_renamed_tickers_rows_are_kept_and_its_successor_named(env):
    sq, v = env
    real = v["grouped_fn"]
    v["grouped_fn"] = lambda d: {**real(d), **({"XLPN": bar(d)} if d in PHANTOM else {})}
    v["ident"] = {"state": "inactive", "delisted": 20261203, "heirs": ["XLPN"]}
    rec = go(v)
    assert rec["count"]["kept_renamed"] == 2 and rec["renamed"] == {"XLP": "XLPN"} and set(PHANTOM) <= set(rows(sq, "D"))


def test_a_flat_no_trade_row_goes_whatever_the_reference_says(env):
    sq, v = env
    sq.put_bars("XLP", "D", [{"t": dh._iso(20261204), "o": 9.0, "h": 9.0, "l": 9.0, "c": 9.0, "v": 0}], date_tf=True)
    v["ident"] = {"state": "active", "delisted": None, "heirs": []}
    rec = go(v)
    assert rec["tickers"] == {"XLP": ["2026-12-04"]} and rec["count"]["kept_live"] == 1
    assert 20261204 not in rows(sq, "D") and 20261203 in rows(sq, "D")


# ---- 2026-12-21: one differing row no longer marks a renamed ticker gone; the flat-only mode -------------------------

def test_mode_reads_flat_on_dry_and_off(monkeypatch):
    for v, want in (("flat", "flat"), (" FLAT ", "flat"), ("1", "on"), ("on", "on"), ("0", "off"), ("", "dry"),
                    ("dry", "dry")):
        monkeypatch.setenv(ph.ENV, v)
        assert ph.mode() == want
    monkeypatch.delenv(ph.ENV)
    assert ph.mode() == "dry"


def test_an_heir_equal_on_one_of_two_rows_keeps_both(env):                        # MGPI-like
    sq, v = env
    real = v["grouped_fn"]
    v["grouped_fn"] = lambda d: {**real(d), **({"XLPN": bar(d)} if d == PHANTOM[-1] else {})}
    v["ident"] = {"state": "inactive", "delisted": 20261203, "heirs": ["XLPN"]}
    before = rows(sq, "D")
    rec = go(v)
    assert rec["count"]["kept_renamed"] == 2 and rec["renamed"] == {"XLP": "XLPN"} and rows(sq, "D") == before


def test_heirs_equal_on_no_row_keep_them(env):
    sq, v = env
    v["ident"] = {"state": "inactive", "delisted": 20261203, "heirs": ["XLPN"]}
    before = rows(sq, "D")
    rec = go(v)
    assert rec["count"]["kept_live"] == 2 and rec["count"]["removed"] == 0 and rows(sq, "D") == before


def test_a_delisted_tickers_repeated_rows_go_in_on_mode(env):                     # AES-like: no heir, nothing equal
    sq, v = env
    rec = go(v)
    assert rec["count"]["removed"] == 2 and not set(PHANTOM) & set(rows(sq, "D"))


def test_flat_mode_never_removes_a_priced_row(env):
    sq, v = env
    sq.put_bars("XLP", "D", [{"t": dh._iso(20261204), "o": 9.0, "h": 9.0, "l": 9.0, "c": 9.0, "v": 0}], date_tf=True)
    asked = []
    rec = ph.run(TODAY, "flat", grouped=v["grouped_fn"], vendor=v["vendor_fn"],
                 ident=lambda s: asked.append(s) or v["ident"])                    # GONE: on-mode would remove 12-03
    assert rec["mode"] == "flat" and rec["tickers"] == {"XLP": ["2026-12-04"]}
    assert rec["count"]["removed"] == 1 and rec["count"]["kept_priced"] == 1 and asked == []
    assert 20261204 not in rows(sq, "D") and 20261203 in rows(sq, "D")
