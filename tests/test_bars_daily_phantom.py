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
    monkeypatch.delenv("BARS_DAILY_PHANTOM_GAPS", raising=False)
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


# ---- 2026-12-24: the half day's flat rows (D1), a rebuilt ticker's later sessions (D2), lone flat W / M rows (F) -------

HALF = 20261127                                                      # the day after Thanksgiving


@pytest.fixture
def on(monkeypatch):
    """The 12-24 classes acted on (BARS_DAILY_PHANTOM_GAPS=1)."""
    monkeypatch.setenv("BARS_DAILY_PHANTOM_GAPS", "1")


def _flat(sq, d, p=9.0, sym="XLP"):
    sq.put_bars(sym, "D", [{"t": dh._iso(d), "o": p, "h": p, "l": p, "c": p, "v": 0}], date_tf=True)


def test_the_window_holds_the_half_day_only_when_asked():
    w = ph.window(TODAY, 10, half=True)
    assert HALF in w and len(w) == 11 and w == sorted(w, reverse=True) and set(ph.window(TODAY, 10)) == set(w) - {HALF}
    assert ph.is_half(HALF) and not ph.is_half(20261204)


@pytest.mark.parametrize("how", ["flat", "on"])
def test_a_flat_half_day_row_the_vendor_lacks_is_removed(env, on, how):              # EURKU / TAVIU / VNMEU 11-27
    sq, v = env
    _flat(sq, HALF)
    v["lacks"], v["per"] = {HALF}, [d for d in v["per"] if d != HALF]
    rec = go(v, how=how)
    assert rec["tickers"] == {"XLP": ["2026-11-27"]} and rec["count"]["removed"] == 1
    assert HALF not in rows(sq, "D") and 20261126 not in rows(sq, "D") and 20261128 not in rows(sq, "D")
    ph.undo()
    assert rows(sq, "D")[HALF] == (9.0, 9.0, 9.0, 9.0, 0)


@pytest.mark.parametrize("case", ["priced", "vendor_has"])
def test_a_half_day_that_traded_stays(env, on, case):
    sq, v = env
    v["lacks"] = {HALF}                                               # the grouped answer lacks it either way
    if case == "vendor_has":
        _flat(sq, HALF)                                               # flat, but the per-ticker daily has the session
    else:
        v["per"] = [d for d in v["per"] if d != HALF]                 # priced: GONE by the reference, still kept
    before = rows(sq, "D")
    rec = go(v, how="on")
    assert rec["count"]["removed"] == 0 and rows(sq, "D") == before
    assert (rec["count"]["rows"], rec["count"]["half_rows"]) == (0, 1 if case == "vendor_has" else 0)
    assert (rec["count"]["vendor_has"], rec["count"]["gaps_vendor_has"]) == (0, 1 if case == "vendor_has" else 0)


def test_a_rebuilt_tickers_sessions_after_the_rebuilds_end_are_judged(env, on):    # DSGR 12-01..04, TECH 12-02
    sq, v = env
    rec = go(v, busy=lambda s: 20261203 if s == "XLP" else False)
    n = rec["count"]
    assert rec["tickers"] == {"XLP": ["2026-12-04"]} and (n["rebuilt"], n["kept_rebuilt"], n["removed"]) == (1, 1, 1)
    assert 20261203 in rows(sq, "D") and 20261204 not in rows(sq, "D")
    rec = go(v, busy=lambda s: 20261204)                              # every candidate inside the rebuild: not read
    assert rec["count"]["read"] == 0 and 20261203 in rows(sq, "D")


def test_the_rebuilds_end_is_read_from_its_manifest(monkeypatch):
    from api.services import bars_rebuild
    monkeypatch.setattr(bars_rebuild, "active", lambda s: s == "DSGR")
    monkeypatch.setitem(bars_rebuild._state, "end", "2026-11-17")
    assert ph.rebuilt_through("DSGR") == 20261117 and ph.rebuilt_through("XLP") is False
    monkeypatch.setitem(bars_rebuild._state, "end", None)
    assert ph.rebuilt_through("DSGR") is True
    assert "busy=rebuilt_through" in inspect.getsource(ph.tick)        # the day's pass asks it, not `active`


def _lone_week(sq, key=20261120, p=15.27):
    """The D rows of the week of `key` gone (removed on an earlier night), its W row flat."""
    start = bf._wm_period_start("W", key)
    sq._conn().execute("DELETE FROM ohlcv WHERE ticker='XLP' AND tf='D' AND ts BETWEEN ? AND ?", (start, key))
    sq._conn().execute("UPDATE ohlcv SET o=?, h=?, l=?, c=?, v=0 WHERE ticker='XLP' AND tf='W' AND ts=?", (p, p, p, p, key))
    sq._conn().commit()


def test_a_flat_week_with_no_daily_left_is_removed_and_undo_restores_it(env, on):    # PSNL W 12-11, LXP W 11-06
    sq, v = env
    v["lacks"] = set()
    _lone_week(sq)
    sq._conn().execute("UPDATE ohlcv SET o=9, h=9, l=9, c=9, v=0 WHERE ticker='XLP' AND tf='W' AND ts=20261113")
    sq._conn().commit()                                               # flat, but its week still has D rows
    w_before, m_before = rows(sq, "W"), rows(sq, "M")
    rec = go(v, how="dry")
    assert rec["wm_orphans"] == {"XLP": ["W 2026-11-20"]} and rows(sq, "W") == w_before
    rec = go(v, how="flat")
    assert rec["wm_orphans"] == {"XLP": ["W 2026-11-20"]} and rec["count"]["wm_orphans"] == 1
    assert 20261120 not in rows(sq, "W") and rows(sq, "W")[20261113] == (9, 9, 9, 9, 0) and rows(sq, "M") == m_before
    assert ph.undo()["restored"] == 1 and rows(sq, "W") == w_before


def test_a_lone_flat_row_is_kept_when_its_period_starts_after_the_window_or_the_ticker_has_no_daily(env, on):
    sq, v = env
    v["lacks"] = set()
    sq._conn().execute("DELETE FROM ohlcv WHERE ticker='XLP' AND tf='D' AND ts>=20261130")
    sq._conn().execute("UPDATE ohlcv SET o=9, h=9, l=9, c=9, v=0 WHERE ticker='XLP' AND tf IN ('W', 'M') AND ts>=20261201")
    sq._conn().commit()                                               # (11-30 is in the week of 12-04)
    sq.put_bars("XLP", "W", [{"t": dh._iso(20261211), "o": 9.0, "h": 9.0, "l": 9.0, "c": 9.0, "v": 0}], date_tf=True)
    sq.put_bars("NOD", "W", [{"t": dh._iso(20261120), "o": 5.0, "h": 5.0, "l": 5.0, "c": 5.0, "v": 0}], date_tf=True)
    _lone_week(sq, 20261023)                                          # starts 10-19, before the window's first session
    _lone_week(sq, 20261113)
    sq._conn().execute("UPDATE ohlcv SET v=1000 WHERE ticker='XLP' AND tf='W' AND ts=20261113")    # priced: it traded
    _lone_week(sq, 20261106)
    sq._conn().execute("UPDATE ohlcv SET c=c+1 WHERE ticker='XLP' AND tf='W' AND ts=20261106")     # no volume, two prices
    sq._conn().commit()
    held = rows(sq, "W")
    rec = go(v, how="flat")
    assert ph.window(TODAY, half=True)[-1] == 20261022
    # December has no D row (PSNL M 12-01); the week of 12-11 starts after the window's 12-04; NOD has no D at all
    assert rec["wm_orphans"] == {"XLP": ["M 2026-12-01", "W 2026-12-04"]}
    assert bf._wm_key_of("M", 20261201) not in rows(sq, "M") and rows(sq, "W", "NOD")
    assert all(rows(sq, "W")[k] == held[k] for k in (20261023, 20261106, 20261113, 20261211))


def test_a_rebuilt_tickers_lone_row_inside_the_rebuild_is_kept(env, on):
    sq, v = env
    v["lacks"] = set()
    _lone_week(sq)
    assert go(v, how="flat", busy=lambda s: 20261130)["wm_orphans"] == {}
    assert go(v, how="flat", busy=lambda s: True)["wm_orphans"] == {}
    assert go(v, how="flat", busy=lambda s: 20261113)["wm_orphans"] == {"XLP": ["W 2026-11-20"]}


@pytest.mark.parametrize("how", ["dry", "on"])
def test_a_flat_week_this_pass_empties_is_found_in_every_mode(env, on, how):
    sq, v = env
    week = [20261130, 20261201, 20261202, 20261203, 20261204]
    for d in week:
        _flat(sq, d)
    sq._conn().execute("UPDATE ohlcv SET o=9.5, h=9.5, l=9.5, c=9.5, v=0 WHERE ticker='XLP' AND tf='W' AND ts=20261204")
    sq._conn().commit()                                               # not the daily's resample: the D pass leaves it
    v["lacks"], v["per"] = set(week), [d for d in v["per"] if d not in week]
    rec = go(v, how=how)
    assert rec["count"]["wm_left"] >= 1 and rec["wm_orphans"] == {"XLP": ["W 2026-12-04"]}
    assert (20261204 in rows(sq, "W")) == (how == "dry")


def test_a_week_starting_inside_the_window_is_judged_though_it_ends_after_it(env):
    sq, v = env
    sq._conn().execute("DELETE FROM ohlcv WHERE ticker='XLP' AND tf='D' AND ts BETWEEN 20261130 AND 20261202")
    sq._conn().execute("UPDATE ohlcv SET o=9, h=9, l=9, c=9, v=0 WHERE ticker='XLP' AND tf IN ('W', 'M') AND ts>=20261201")
    sq._conn().commit()
    assert ph.orphans(20261022, 20261202) == {}                       # 12-03 / 12-04 traded, after the newest session
    sq._conn().execute("DELETE FROM ohlcv WHERE ticker='XLP' AND tf='D' AND ts>=20261130")
    sq._conn().commit()
    got = ph.orphans(20261022, 20261202)
    assert {tf: [k for k, _r, _p in v] for tf, v in got["XLP"].items()} == {"M": [20261201], "W": [20261204]}
    assert ph.orphans(20261022, 20261127) == {}                       # both start after the newest session
    assert ph.orphans(20261022, 20261202, go=lambda: False) == {}       # out of quiet time: nothing judged


def test_the_lone_sweep_is_handed_the_days_quiet_condition(env):
    sq, v = env
    seen, quiet = {}, (lambda: True)
    ph.run(TODAY, "dry", grouped=v["grouped_fn"], vendor=v["vendor_fn"], go=quiet,
           lone=lambda lo, hi, **k: seen.update(k) or {})
    assert seen["go"] is quiet and seen["rebuilt"] is not None


# ---- BARS_DAILY_PHANTOM_GAPS: the 12-24 classes wait for one read night -----------------------------------------------

def _all_three(sq, v):
    """A half day's flat phantom, a rebuilt ticker's session after the rebuild's end, a lone flat week."""
    _flat(sq, HALF)
    _flat(sq, 20261204)                                               # DSGR-like: flat, after the rebuild's end
    _lone_week(sq, 20261120)
    v["lacks"], v["per"] = {HALF, 20261204}, [d for d in v["per"] if d not in (HALF, 20261204)]
    return dict(busy=lambda s: 20261110 if s == "XLP" else False)     # the rebuild ends before all three


def test_the_gaps_switch_reads_off_dry_and_on(monkeypatch):
    for val, want in (("0", "off"), ("off", "off"), ("1", "on"), (" ON ", "on"), ("dry", "dry"), ("", "dry"), ("x", "dry")):
        monkeypatch.setenv("BARS_DAILY_PHANTOM_GAPS", val)
        assert ph.gaps_mode() == want
    monkeypatch.delenv("BARS_DAILY_PHANTOM_GAPS")
    assert ph.gaps_mode() == "dry"


def test_gaps_off_is_the_pass_as_before_it(env, monkeypatch):
    sq, v = env
    kw = _all_three(sq, v)
    monkeypatch.setenv("BARS_DAILY_PHANTOM_GAPS", "0")
    before = (rows(sq, "D"), rows(sq, "W"), rows(sq, "M"))
    lone = []
    rec = go(v, how="flat", lone=lambda *a, **k: lone.append(a) or {}, **kw)
    n = rec["count"]
    assert HALF not in v["grouped"] and v["grouped"] == ph.window(TODAY)        # no half day read
    assert v["reads"] == [] and n["rebuilt"] == 1 and n["kept_rebuilt"] == 0    # the rebuilt ticker skipped whole
    assert lone == [] and rec["wm_orphans"] == {} and rec["gap_rows"] == {}
    assert (n["gaps_half"], n["gaps_rebuilt"], n["wm_orphans"], n["removed"]) == (0, 0, 0, 0)
    assert (rows(sq, "D"), rows(sq, "W"), rows(sq, "M")) == before


@pytest.mark.parametrize("how", ["flat", "on", "dry"])
def test_gaps_dry_writes_nothing_of_them_but_counts_them(env, how):
    sq, v = env                                       # the default
    kw = _all_three(sq, v)
    before = (rows(sq, "D"), rows(sq, "W"), rows(sq, "M"))
    rec = go(v, how=how, **kw)
    n = rec["count"]
    assert rec["gaps"] == "dry" and (n["gaps_half"], n["gaps_rebuilt"], n["wm_orphans"]) == (1, 1, 1)
    assert rec["gap_rows"] == {"XLP": ["2026-11-27", "2026-12-04"]} and rec["wm_orphans"] == {"XLP": ["W 2026-11-20"]}
    assert (n["removed"], n["to_remove"]) == (0, 0) and rec["tickers"] == {}
    assert (rows(sq, "D"), rows(sq, "W"), rows(sq, "M")) == before


def test_gaps_on_acts_on_them(env, on):
    sq, v = env
    kw = _all_three(sq, v)
    rec = go(v, how="flat", **kw)
    n = rec["count"]
    assert rec["gaps"] == "on" and (n["gaps_half"], n["gaps_rebuilt"], n["wm_orphans"], n["removed"]) == (1, 1, 1, 2)
    assert HALF not in rows(sq, "D") and 20261204 not in rows(sq, "D") and 20261120 not in rows(sq, "W")
    assert 20261203 in rows(sq, "D") and 20261110 in rows(sq, "D")


def test_gaps_dry_lists_the_week_a_held_half_day_row_would_empty(env):
    sq, v = env
    _flat(sq, HALF)
    sq._conn().execute("DELETE FROM ohlcv WHERE ticker='XLP' AND tf='D' AND ts BETWEEN 20261123 AND 20261125")
    sq._conn().execute("UPDATE ohlcv SET o=9.5, h=9.5, l=9.5, c=9.5, v=0 WHERE ticker='XLP' AND tf='W' AND ts=20261127")
    sq._conn().commit()                                               # its only D row is the half day's flat one
    v["lacks"], v["per"] = {HALF}, [d for d in v["per"] if d != HALF]
    before = rows(sq, "W")
    rec = go(v, how="flat")
    assert rec["gap_rows"] == {"XLP": ["2026-11-27"]} and rec["wm_orphans"] == {"XLP": ["W 2026-11-27"]}
    assert rows(sq, "W") == before and HALF in rows(sq, "D")


# ---- 2026-12-24 review of #6399: mode 1 is the pass before it while GAPS is dry or off ----------------------------------

_TIMEY = ("rev", "history_rev", "history_changed_since", "sealed_checked_at", "covered_at", "verified_checked_at",
          "proof_floor")


def _state(sq) -> dict:
    """Every row of the store this pass can touch, its undo log (less its clock), and series_meta with each clock-valued
    column reduced to its VALUE (the two runs read different clocks; history_changed_from and the rest stay exact)."""
    c = sq._conn()
    cols = [r[1] for r in c.execute("PRAGMA table_info(series_meta)")]
    meta = {}
    for r in c.execute("SELECT * FROM series_meta ORDER BY ticker, tf").fetchall():
        meta[(r[0], r[1])] = {k: v for k, v in zip(cols, r) if k not in _TIMEY}
        meta[(r[0], r[1])].update({k: v for k, v in zip(cols, r) if k in _TIMEY})
    try:
        undo = c.execute("SELECT night, ticker, tf, ts, o, h, l, c, v, po, ph, pl, pc, pv, undone FROM daily_phantom_undo "
                         "ORDER BY ticker, tf, ts").fetchall()
    except Exception:  # noqa: BLE001 - no table: nothing was written
        undo = []
    return {"ohlcv": c.execute("SELECT ticker, tf, ts, o, h, l, c, v FROM ohlcv ORDER BY ticker, tf, ts").fetchall(),
            "undo": undo, "meta": meta}


def _moved(before: dict, after: dict) -> dict:
    """{(ticker, tf): {column: moved?} for the clock columns, every other column as it reads}."""
    out = {}
    for k, row in after["meta"].items():
        was = before["meta"].get(k, {})
        out[k] = {c: (row[c] != was.get(c)) if c in _TIMEY else row[c] for c in row}
    return out


@pytest.mark.parametrize("gaps", ["dry", "0"])
def test_mode_1_with_gaps_dry_writes_what_the_pass_before_it_wrote(env, tmp_path, monkeypatch, gaps):
    """The differential: tests/fixtures/bars_daily_phantom_before_6399.py (origin/master before #6399) and this module
    on two copies of one store holding a half day's flat phantom (XLP and a ticker that has nothing else, UNIT), the
    usual priced phantoms (XLP 12-03 / 12-04, gone), a rebuilt ticker's flat row after the rebuild's end (RBT) and a lone
    flat week (XLP W 11-20): the same rows written, the same undo log, the same history numbers moved."""
    import importlib.util
    import sqlite3
    from pathlib import Path
    sq, v = env
    monkeypatch.setenv("BARS_DAILY_PHANTOM_GAPS", gaps)
    _flat(sq, HALF)
    _flat(sq, HALF, sym="UNIT")
    sq.put_bars("UNIT", "D", [dict(zip("ohlcv", bar(d)), t=dh._iso(d)) for d in CAL if d < HALF], date_tf=True)
    sq.put_bars("RBT", "D", [dict(zip("ohlcv", bar(d)), t=dh._iso(d)) for d in CAL if d <= 20261203], date_tf=True)
    _flat(sq, 20261204, sym="RBT")
    _lone_week(sq, 20261113)
    v["lacks"] = {HALF, *PHANTOM}
    v["per"] = [d for d in v["per"] if d != HALF]
    real = v["grouped_fn"]
    v["grouped_fn"] = lambda d: {**real(d), **({"UNIT": bar(d), "RBT": bar(d)} if d not in v["lacks"] else {})}
    sq._conn().commit()
    copy = str(tmp_path / "before.db")
    with sqlite3.connect(copy) as dst:
        sq._conn().backup(dst)
    before_state = _state(sq)
    spec = importlib.util.spec_from_file_location(
        "bars_daily_phantom_before", Path(__file__).parent / "fixtures" / "bars_daily_phantom_before_6399.py")
    old = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(old)
    old.SESSIONS = ph.SESSIONS                                         # the fixture's window, as the env sets it
    kw = dict(grouped=v["grouped_fn"], vendor=v["vendor_fn"], ident=lambda s: v["ident"])
    new_rec = ph.run(TODAY, "on", busy=lambda s: 20261203 if s == "RBT" else False, **kw)
    new_state = _state(sq)
    monkeypatch.setattr(sq, "_DB_PATH", copy)
    sq.bump_db_epoch()
    old_rec = old.run(TODAY, "on", busy=lambda s: s == "RBT", **kw)
    old_state = _state(sq)
    assert old_rec["tickers"] == {"XLP": ["2026-12-03", "2026-12-04"]}             # the scenario is not empty
    assert new_state["ohlcv"] == old_state["ohlcv"] and new_state["undo"] == old_state["undo"]
    assert _moved(before_state, new_state) == _moved(before_state, old_state)
    assert {k: new_rec[k] for k in ("tickers", "empty", "renamed")} == {k: old_rec[k] for k in ("tickers", "empty", "renamed")}
    assert {k: new_rec["count"][k] for k in old_rec["count"]} == old_rec["count"]
    if gaps == "dry":                                     # ...and the new classes were judged all the same
        assert new_rec["gap_rows"] == {"RBT": ["2026-12-04"], "UNIT": ["2026-11-27"], "XLP": ["2026-11-27"]}
        assert new_rec["wm_orphans"] == {"XLP": ["W 2026-11-13"]}


def test_a_half_days_answer_never_moves_which_sessions_are_short():
    sizes = {20261201: 60, 20261202: 86, 20261203: 96, 20261204: 100, HALF: 10}
    row = (0, 9.0, 9.0, 9.0, 9.0, 0)
    out, n, _same = ph.find(sorted(sizes), grouped=lambda d: {f"O{i}": (1, 1, 1, 1, 1) for i in range(sizes[d])},
                            stored=lambda d: {"XLP": (d, *row[1:])}, ask=lambda s: True, halves=[HALF])
    # the full sessions' median is 96: 60 and 86 are short (with the half day's 10 in it, 86 would be judged)
    assert 20261202 not in out.get("XLP", {}) and (n["short"], n["sessions"]) == (2, 2) and n["half_short"] == 1


def _meta(sq, tf, sym="XLP"):
    return sq.series_meta(sym, tf)


def test_a_lone_removal_and_its_undo_move_history(env, on):
    import time as _t
    sq, v = env
    v["lacks"] = set()
    _lone_week(sq)
    w0, d0 = _meta(sq, "W"), _meta(sq, "D")
    _t.sleep(0.01)
    rec = go(v, how="flat")
    assert rec["wm_orphans"] == {"XLP": ["W 2026-11-20"]}
    w1, d1 = _meta(sq, "W"), _meta(sq, "D")
    assert w1["rev"] > w0["rev"] and w1["history_rev"] > w0["history_rev"]           # the W series' own write
    assert d1["history_rev"] > d0["history_rev"]                                     # D / W / M told (`_after_write`)
    _t.sleep(0.01)
    assert ph.undo()["restored"] == 1
    w2, d2 = _meta(sq, "W"), _meta(sq, "D")
    assert w2["rev"] > w1["rev"] and w2["history_rev"] > w1["history_rev"] and d2["history_rev"] > d1["history_rev"]


def test_the_lone_sweep_waits_for_a_finished_day(env, on, monkeypatch):
    sq, v = env
    seen = []
    monkeypatch.setattr(ph, "MAX_READS", 0)                                          # the day ends on the cap
    rec = go(v, how="flat", lone=lambda *a, **k: seen.append(a) or {})
    assert rec["count"]["ended"] == "cap" and seen == []


def test_a_lone_row_of_two_prices_is_kept(env):
    sq, v = env
    _lone_week(sq, 20261120)
    sq._conn().execute("UPDATE ohlcv SET o=10, h=10, l=9, c=9, v=0 WHERE ticker='XLP' AND tf='W' AND ts=20261120")
    sq._conn().commit()                                                              # o = h, l = c, no volume
    assert ph.orphans(20261022, 20261204) == {}


def test_gap_only_tickers_come_last_and_never_spend_the_pass_befores_reads(env, monkeypatch):
    sq, v = env                                       # dry
    _flat(sq, HALF, sym="AAA")                        # a half-day-only ticker, alphabetically first
    sq.put_bars("AAA", "D", [dict(zip("ohlcv", bar(d)), t=dh._iso(d)) for d in CAL if d < HALF], date_tf=True)
    v["lacks"] = {HALF, *PHANTOM}
    real = v["grouped_fn"]
    v["grouped_fn"] = lambda d: {**real(d), **({"AAA": bar(d)} if d not in v["lacks"] else {})}
    monkeypatch.setattr(ph, "MAX_READS", 1)
    rec = go(v, how="dry")
    n = rec["count"]
    assert v["reads"] == ["XLP"] and (n["read"], n["gaps_read"], n["ended"], n["gaps_ended"]) == (1, 0, "done", "cap")
    assert rec["tickers"] == {"XLP": ["2026-12-03", "2026-12-04"]}
    monkeypatch.setattr(ph, "MAX_READS", 5)
    v["per"] = []                                     # every answer empty: a gap-only one is not remembered
    rec = go(v, how="dry")
    assert rec["empty"] == ["XLP"] and rec["count"]["gaps_unconfirmed"] == 1 and v["reads"][-2:] == ["XLP", "AAA"]
    monkeypatch.setattr(ph, "MAX_READS", 2000)
    v["per"] = [d for d in CAL if d not in v["lacks"]]
    rec = go(v, how="dry", go=lambda: "XLP" not in v["reads"][-1:])     # time runs out once XLP is read
    assert (rec["count"]["ended"], rec["count"]["gaps_ended"]) == ("done", "out of time")


def test_a_lone_removal_and_its_undo_move_the_series_rev_in_their_own_transaction(env, on, monkeypatch):
    """The ONE WRITER RULE (bars_sqlite): every row writer bumps the series' rev in the SAME transaction as the rows.
    `_after_write`'s later bump of D / W / M is a second, separate transaction, so it is switched off here."""
    import time as _t
    sq, v = env
    v["lacks"] = set()
    _lone_week(sq)
    monkeypatch.setattr(ph, "_after_write", lambda sym, oldest: None)
    w0 = _meta(sq, "W")
    _t.sleep(0.01)
    assert go(v, how="flat")["wm_orphans"] == {"XLP": ["W 2026-11-20"]}
    w1 = _meta(sq, "W")
    assert w1["rev"] > w0["rev"] and w1["history_rev"] > w0["history_rev"]
    _t.sleep(0.01)
    assert ph.undo()["restored"] == 1
    w2 = _meta(sq, "W")
    assert w2["rev"] > w1["rev"] and w2["history_rev"] > w1["history_rev"]
