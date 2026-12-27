"""Every stored daily row of the last sessions settled to the vendor's grouped daily bar (api/services/bars_daily_settle.py).

The defect (read only, 2026-12-20, both production stores against the vendor's grouped daily of 12-02..12-18): bars-api
held 404-938 daily rows a session other than the vendor's (PHG 12-16 1,040,103 against 890,103), the worker 23-25 (4,282
on its newest session); the device D pack (the worker's) and /api/bars (bars-api's) then disagree and the chart repaints.
Pinned:
  * the window: the sessions strictly before today, newest first, a half day included;
  * what differs: volume only, a price, below the grain; left: another basis (the open is not the vendor's), a subpenny
    price, the ticker's newest stored row, a row a repair holds, a row of an earlier listing, a rebuilt daily;
  * the write: all or nothing per ticker, compare-and-set, logged; its week and month rewritten from the settled daily
    where they were the daily's resample, left where not; undo puts every row back;
  * a short or unread session judges nothing; dry writes nothing; off reads nothing; once a window; the loop runs it
    and the worker's build runs it before its packs.
A real bars.db in a temp dir, the vendor's answers handed in. Prices synthetic.
"""
from __future__ import annotations

import inspect
from datetime import date, datetime
from zoneinfo import ZoneInfo

import pytest

from api.services import bars_daily_holes as dh, bars_daily_settle as st, bars_fetch as bf
from api.services import bars_live_store as bls

ET = ZoneInfo("America/New_York")
TODAY = date(2026, 12, 10)                                          # a Thursday
CAL = dh.calendar(datetime(2026, 12, 10, 21, 0, tzinfo=ET), 60)    # the sessions before it, oldest first
VOL, PRICE = 20261203, 20261204                                     # the vendor's bar differs: volume / a price


def bar(d: int) -> tuple:
    p = 50.0 + (CAL.index(d) if d in CAL else len(CAL)) * 0.1
    return (round(p, 4), round(p + 1, 4), round(p - 1, 4), round(p + 0.5, 4), 1000)


def vendor_bar(d: int) -> tuple:
    o, h, l, c, v = bar(d)
    if d == VOL:
        return (o, h, l, c, 1500)
    if d == PRICE:
        return (o, h, l, round(c + 0.02, 4), 1200)
    return (o, h, l, c, v)


@pytest.fixture
def env(tmp_path, monkeypatch):
    from api.services import bars_sqlite as sq
    monkeypatch.setattr(sq, "_DB_PATH", str(tmp_path / "bars.db"))
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.delenv(st.ENV, raising=False)
    monkeypatch.delenv("BARS_DAILY_SETTLE_SESSIONS", raising=False)
    sq.bump_db_epoch()
    sq.init_db()
    bls._reset_for_tests()
    monkeypatch.setattr(bf, "_fmt_sqlite_bars", lambda rows, tf, ticker=None, _f=bf._fmt_sqlite_bars: _f(rows, tf, None))
    monkeypatch.setattr("api.services.intraday_split_heal._invalidate_served_caches", lambda s, tfs: None)
    days = CAL[-30:] + [20261210]                                   # today's row is the store's newest
    put(sq, "XLP", "D", {d: bar(d) for d in days})
    served = bf._fmt_sqlite_bars([(d, *bar(d)) for d in days], "D")
    sq.put_bars("XLP", "W", bf._resample_weekly_iso(served), date_tf=True)
    sq.put_bars("XLP", "M", bf._resample_monthly_iso(served), date_tf=True)
    v = {"reads": [], "extra": {}}

    def grouped(d):
        v["reads"].append(d)
        return {"XLP": vendor_bar(d), **{s: b(d) for s, b in v["extra"].items()},
                **{f"OTHER{i}": tuple(x * (2 + i) for x in bar(d)[:4]) + (1000,) for i in range(40)}}
    v["grouped"] = grouped
    yield sq, v
    bls._reset_for_tests()
    sq.bump_db_epoch()


def put(sq, sym, tf, rows: dict) -> None:
    sq.put_bars(sym, tf, [dict(zip("ohlcv", r), t=dh._iso(d)) for d, r in sorted(rows.items())], date_tf=True)


def rows(sq, tf, sym="XLP") -> dict:
    return {int(r[0]): tuple(r[1:]) for r in sq._conn().execute(
        "SELECT ts, o, h, l, c, v FROM ohlcv WHERE ticker=? AND tf=? ORDER BY ts", (sym, tf)).fetchall()}


def go(v, how="on", **kw):
    return st.run(TODAY, how, grouped=v["grouped"], pending=lambda: set(), **kw)


def resampled(sq, tf, sym="XLP") -> dict:
    served = bf._fmt_sqlite_bars([(d, *r) for d, r in sorted(rows(sq, "D", sym).items())], "D")
    f = bf._resample_weekly_iso if tf == "W" else bf._resample_monthly_iso
    return {int(p["t"].replace("-", "")): p for p in f(served)}


def test_the_window_is_the_sessions_before_today_half_days_included():
    w = st.window(TODAY, 10)
    assert w[0] == 20261209 and w == sorted(w, reverse=True) and len(w) == 10
    assert 20261210 not in w                                         # today's: not complete
    assert 20261127 in w and 20261126 not in w                       # the half day; Thanksgiving


@pytest.mark.parametrize("old, new, want", [
    ((10.0, 11.0, 9.0, 10.5, 1000), (10.0, 11.0, 9.0, 10.5, 1000), None),
    ((10.0, 11.0, 9.0, 10.5, 1000), (10.0, 11.0, 9.0, 10.5, 1500), "vol"),
    ((10.0, 11.0, 9.0, 10.5, 1000), (10.0, 11.0, 9.0, 10.52, 1000), "price"),
    ((10.000041, 11.0, 9.0, 10.5, 1000), (10.0, 11.0, 9.0, 10.5, 1000), "grain"),
    ((10.0, 11.0, 9.0, 10.5, 1000), (50.0, 55.0, 45.0, 52.5, 200), "basis"),        # a 1:5 reverse split not taken
    ((10.0, 11.0, 9.0, 10.5, 1000), (10.06, 11.0, 9.0, 10.5, 1000), "basis"),       # another source's open
    ((0.005, 0.006, 0.004, 0.005, 1000), (0.005, 0.006, 0.004, 0.005, 900), "subpenny"),
    ((10.0, 11.0, 9.0, 10.5, 1000), (10.0, 11.0, 0.0, 10.5, 1000), "zero"),
])
def test_what_differs_and_what_is_left(old, new, want):
    assert st.kind(old, new) == want


def test_differing_rows_are_settled_with_their_week_and_month_and_undo_puts_them_back(env):
    sq, v = env
    d0, w0, m0 = rows(sq, "D"), rows(sq, "W"), rows(sq, "M")
    rec = go(v)
    n = rec["count"]
    assert (n["settled"], n["vol"], n["price"], n["raced"], n["sessions"]) == (2, 1, 1, 0, 10)
    assert rec["tickers"] == {"XLP": ["2026-12-03", "2026-12-04"]}
    d1 = rows(sq, "D")
    assert d1[VOL] == vendor_bar(VOL) and d1[PRICE] == vendor_bar(PRICE)
    assert {d: r for d, r in d1.items() if d not in (VOL, PRICE)} == {d: r for d, r in d0.items() if d not in (VOL, PRICE)}
    for tf in ("W", "M"):
        k = bf._wm_key_of(tf, PRICE)
        assert not bf._wm_differs((k, *rows(sq, tf)[k]), resampled(sq, tf)[k])
        assert rows(sq, tf)[k] != (w0 if tf == "W" else m0)[k]
    assert n["wm_settled"] == 2
    again = go(v)                                                  # settled: nothing differs any more
    assert again["count"]["rows"] == 0 and rows(sq, "D") == d1
    out = st.undo(int(TODAY.strftime("%Y%m%d")))
    assert out == {"restored": 4, "kept": 0}
    assert (rows(sq, "D"), rows(sq, "W"), rows(sq, "M")) == (d0, w0, m0)


def test_the_newest_stored_row_is_never_settled(env):
    sq, v = env
    sq._conn().execute("DELETE FROM ohlcv WHERE ticker='XLP' AND tf='D' AND ts>?", (PRICE,))
    sq._conn().commit()
    before = rows(sq, "D")[PRICE]
    rec = go(v)
    assert rec["count"]["newest"] == 1 and rec["count"]["settled"] == 1 and rows(sq, "D")[PRICE] == before


def test_a_row_on_another_basis_is_left(env):
    sq, v = env
    v["extra"]["RSPL"] = lambda d: tuple(x * 5 for x in bar(d)[:4]) + (200,)      # a reverse split the store lacks
    put(sq, "RSPL", "D", {d: bar(d) for d in CAL[-12:] + [20261210]})
    before = rows(sq, "D", "RSPL")
    rec = go(v)
    assert rec["count"]["basis"] == 10 and "RSPL" not in rec["tickers"] and rows(sq, "D", "RSPL") == before


def test_a_row_a_repair_holds_is_left(env):
    sq, v = env
    from api.services import bars_d_basis_repair as dbr
    c = sq._conn()
    c.execute(dbr._UNDO_DDL)
    c.execute("INSERT INTO d_basis_undo (ticker, tf, at_ms, ts) VALUES ('XLP', 'D', 1, ?)", (PRICE,))
    c.commit()
    before = rows(sq, "D")[PRICE]
    rec = go(v)
    assert rec["count"]["held"] == 1 and rec["count"]["settled"] == 1 and rows(sq, "D")[PRICE] == before


def test_a_row_of_an_earlier_listing_is_left(env, monkeypatch):
    sq, v = env
    monkeypatch.setenv("BARS_DAILY_SETTLE_SESSIONS", "40")
    old = [d for d in st.window(TODAY, 40) if d <= 20261016]                     # the window's oldest sessions
    new = [d for d in CAL if d >= 20261201] + [20261210]                         # 46 days later, at 5x the price
    assert len(old) >= 2
    put(sq, "RECY", "D", {**{d: (10.0, 10.5, 9.5, 10.0, 100) for d in old}, **{d: bar(d) for d in new}})
    v["extra"]["RECY"] = lambda d: (10.0, 10.5, 9.5, 10.0, 300) if d < 20261101 else vendor_bar(d)
    rec = go(v)
    assert rec["count"]["listing"] == len(old)
    assert all(r[4] == 100 for d, r in rows(sq, "D", "RECY").items() if d in old)
    assert rows(sq, "D", "RECY")[VOL] == vendor_bar(VOL)                # its current listing is settled


def test_a_week_that_is_not_the_dailys_resample_is_left_alone(env):
    sq, v = env
    wk = bf._wm_key_of("W", PRICE)
    sq._conn().execute("UPDATE ohlcv SET h=h+5 WHERE ticker='XLP' AND tf='W' AND ts=?", (wk,))
    sq._conn().commit()
    held = rows(sq, "W")[wk]
    rec = go(v)
    assert rec["count"]["wm_left"] >= 1 and rows(sq, "W")[wk] == held and rows(sq, "D")[PRICE] == vendor_bar(PRICE)


def test_a_row_changed_since_it_was_read_rolls_the_ticker_back(env):
    sq, v = env
    real = st.settle

    def racing(sym, at_ms, night, rs, plan):
        put(sq, "XLP", "D", {PRICE: (9.0, 9.5, 8.5, 9.2, 77)})
        return real(sym, at_ms, night, rs, plan)
    w0 = rows(sq, "W")
    rec = go(v, write=racing)
    assert rec["count"]["raced"] == 1 and rec["count"]["settled"] == 0
    assert rows(sq, "D")[VOL] == bar(VOL) and rows(sq, "W") == w0            # nothing of the ticker written


def test_a_short_or_unread_session_judges_nothing(env):
    sq, v = env
    real = v["grouped"]

    def grouped(d):
        if d == VOL:
            raise RuntimeError("503")
        if d == PRICE:
            return {"XLP": vendor_bar(d), **{f"OTHER{i}": bar(d) for i in range(5)}}    # a fraction of a market
        return real(d)
    before = rows(sq, "D")
    rec = st.run(TODAY, "on", grouped=grouped, pending=lambda: set())
    assert rec["count"]["unread"] == 1 and rec["count"]["short"] == 1 and rec["count"]["rows"] == 0
    assert rows(sq, "D") == before


def test_an_index_a_rebuilt_daily_and_a_pending_split_are_never_touched(env):
    sq, v = env
    v["extra"]["VIX"] = lambda d: (20.0, 21.0, 19.0, 20.5, 5)
    put(sq, "VIX", "D", {d: (20.0, 21.0, 19.0, 20.5, 0) for d in CAL[-12:] + [20261210]})
    before = rows(sq, "D")
    rec = go(v, busy=lambda s: s == "XLP")
    assert "VIX" not in rec["tickers"] and rec["count"]["rebuilt"] == 2 and rows(sq, "D") == before
    rec = st.run(TODAY, "on", grouped=v["grouped"], pending=lambda: {"XLP"})
    assert rec["count"]["split_pending"] == 2 and rows(sq, "D") == before
    rec = st.run(TODAY, "on", grouped=v["grouped"], pending=lambda: None)          # the split record unreadable
    assert rec["count"]["ended"] == "split record unreadable" and rows(sq, "D") == before


def test_dry_writes_nothing_names_the_largest_and_off_reads_nothing(env, monkeypatch):
    sq, v = env
    before = rows(sq, "D")
    rec = go(v, how="dry")
    assert rec["count"]["to_settle"] == 2 and rec["count"]["settled"] == 0 and rows(sq, "D") == before
    line = st.line(rec, "bars-api", "am")
    assert line.startswith("[daily-settle] dry bars-api 2026-12-10 am: 10 sessions judged")
    assert "2 to settle of 1 tickers (1 volume only, 0 grain, 1 price)" in line and "XLP 2026-12-03 v 1,000->1,500" in line
    monkeypatch.setenv(st.ENV, "0")
    monkeypatch.setattr(dh, "quiet", lambda now: True)
    assert st.tick(datetime(2026, 12, 10, 18, 0, tzinfo=ET)) is None and st.before_build(TODAY) is None


def test_once_a_window_and_the_switch_reads_its_values(env, monkeypatch):
    sq, v = env
    monkeypatch.setenv(st.ENV, "dry")
    monkeypatch.setattr(dh, "quiet", lambda now: True)
    monkeypatch.setattr(dh, "shared_session", lambda d, today: v["grouped"](d))
    monkeypatch.setattr(st, "_split_pending", lambda: set())
    monkeypatch.setattr("api.services.bars_rebuild.active", lambda s: False)
    morning, evening = datetime(2026, 12, 10, 6, 0, tzinfo=ET), datetime(2026, 12, 10, 18, 0, tzinfo=ET)
    assert st.tick(morning)["count"]["to_settle"] == 2
    assert st.tick(morning) is None                                 # once a window
    assert st.tick(evening)["key"] == "2026-12-10 pm"
    assert st.before_build(TODAY, now=datetime(2026, 12, 10, 20, 20, tzinfo=ET)) is None    # the evening's is done
    monkeypatch.setenv(st.ENV, "1")
    assert st.tick(evening)["count"]["settled"] == 2                # a new mode is a new pass
    monkeypatch.setenv(st.ENV, "undo")
    assert st.tick(evening)["undo"]["restored"] == 4 and st.tick(evening) is None
    for raw, want in (("dry", "dry"), ("1", "on"), ("undo", "undo"), ("0", "off"), ("", "dry")):
        monkeypatch.setenv(st.ENV, raw)
        assert st.mode() == want


def test_the_build_runs_its_evening_pass_when_the_loop_did_not(env, monkeypatch):
    sq, v = env
    monkeypatch.setenv(st.ENV, "1")
    monkeypatch.setattr(dh, "shared_session", lambda d, today: v["grouped"](d))
    monkeypatch.setattr(st, "_split_pending", lambda: set())
    monkeypatch.setattr("api.services.bars_rebuild.active", lambda s: False)
    rec = st.before_build(TODAY, now=datetime(2026, 12, 10, 20, 20, tzinfo=ET))
    assert rec["count"]["settled"] == 2 and rows(sq, "D")[VOL] == vendor_bar(VOL)


def test_the_loop_and_the_worker_build_run_it():
    src = inspect.getsource(dh.start)
    assert src.index("bars_daily_phantom.tick(now)") < src.index("bars_daily_settle.tick(now)")
    from api.services import ffseed
    src = inspect.getsource(ffseed._nightly)
    assert src.index("bars_daily_settle.before_build(asof)") < src.index("build_and_publish(asof=asof)")


# ── (2026-12-26) the deep pass: a row older than the window is judged once a week ──────────────────────────────────────
OLD = CAL[-40]                                                       # 40 sessions back: never in the 10-session window


def _old_ticker(sq, v):
    put(sq, "OLDT", "D", {d: bar(d) for d in CAL[-50:] + [20261210]})
    v["extra"]["OLDT"] = lambda d: bar(d)[:4] + (1777,) if d == OLD else bar(d)


def _loop(monkeypatch, v, how="1", deep="60"):
    monkeypatch.setenv(st.ENV, how)
    monkeypatch.setenv("BARS_DAILY_SETTLE_DEEP_SESSIONS", deep)
    monkeypatch.setattr(dh, "quiet", lambda now: True)
    monkeypatch.setattr(dh, "shared_session", lambda d, today: v["grouped"](d))
    monkeypatch.setattr(st, "_split_pending", lambda: set())
    monkeypatch.setattr("api.services.bars_rebuild.active", lambda s: False)


def test_the_window_alone_never_reaches_a_row_older_than_it(env):
    sq, v = env
    _old_ticker(sq, v)
    rec = go(v)
    assert "OLDT" not in rec["tickers"] and rows(sq, "D", "OLDT")[OLD][4] == 1000


def test_the_morning_deep_pass_settles_a_row_older_than_the_window_then_waits_a_week(env, monkeypatch):
    sq, v = env
    _old_ticker(sq, v)
    _loop(monkeypatch, v)
    rec = st.tick(datetime(2026, 12, 10, 6, 0, tzinfo=ET))
    assert rec["deep"] == st.MAX_SESSIONS and rec["count"]["sessions"] == st.MAX_SESSIONS
    assert rows(sq, "D", "OLDT")[OLD][4] == 1777, "the deep pass did not settle the row 40 sessions back"
    assert rec["deep_on"] == "2026-12-10"
    ev = st.tick(datetime(2026, 12, 10, 18, 0, tzinfo=ET))           # the evening: the window, deep_on carried
    assert "deep" not in ev and ev["count"]["sessions"] == 10 and ev["deep_on"] == "2026-12-10"
    v["extra"]["OLDT"] = lambda d: bar(d)[:4] + (1888,) if d == OLD else bar(d)
    nxt = st.tick(datetime(2026, 12, 11, 6, 0, tzinfo=ET))           # the next morning: not due
    assert "deep" not in nxt and rows(sq, "D", "OLDT")[OLD][4] == 1777
    week = st.tick(datetime(2026, 12, 17, 6, 0, tzinfo=ET))          # seven days on: due again
    assert week["deep"] == st.MAX_SESSIONS and rows(sq, "D", "OLDT")[OLD][4] == 1888


def test_a_deep_pass_cut_short_is_taken_again_and_the_knob_turns_it_off(env, monkeypatch):
    sq, v = env
    _old_ticker(sq, v)
    _loop(monkeypatch, v)
    monkeypatch.setattr(dh, "quiet", lambda now: now.hour < 12 if now.tzinfo else True)
    calls = {"n": 0}
    real = v["grouped"]

    def flaky(d):
        calls["n"] += 1
        if calls["n"] > 5:
            dh.quiet = lambda now: False                              # the window closed during the pass
        return real(d)
    monkeypatch.setattr(dh, "shared_session", lambda d, today: flaky(d))
    cut = st.tick(datetime(2026, 12, 10, 6, 0, tzinfo=ET))
    assert cut["deep"] and cut["count"]["ended"] == "out of time" and "deep_on" not in cut
    monkeypatch.setattr(dh, "quiet", lambda now: True)
    monkeypatch.setattr(dh, "shared_session", lambda d, today: real(d))
    again = st.tick(datetime(2026, 12, 11, 6, 0, tzinfo=ET))
    assert again["deep"] and again["deep_on"] == "2026-12-11"
    monkeypatch.setenv("BARS_DAILY_SETTLE_DEEP_SESSIONS", "0")
    assert st.deep_sessions() == 0 and not st.deep_due(date(2027, 1, 30), {})
    monkeypatch.delenv("BARS_DAILY_SETTLE_DEEP_SESSIONS")
    assert st.deep_sessions() == 0, "the deep pass is armed by setting its knob, never by a merge"
    monkeypatch.setenv("BARS_DAILY_SETTLE_DEEP_SESSIONS", "500")
    assert st.deep_sessions() == st.MAX_SESSIONS


def test_the_evening_pass_and_the_builds_pass_are_never_deep(env, monkeypatch):
    """The evening pass runs before the night's packs (and the build's own pass is bounded by BUDGET_S): the window only."""
    sq, v = env
    _old_ticker(sq, v)
    _loop(monkeypatch, v)
    ev = st.tick(datetime(2026, 12, 10, 18, 0, tzinfo=ET))
    assert "deep" not in ev and ev["count"]["sessions"] == 10 and rows(sq, "D", "OLDT")[OLD][4] == 1000
    monkeypatch.setenv("DATA_DIR", str(sq._DB_PATH).rsplit("bars.db", 1)[0] + "b")
    import os
    os.makedirs(os.environ["DATA_DIR"], exist_ok=True)
    rec = st.before_build(TODAY, now=datetime(2026, 12, 10, 20, 20, tzinfo=ET))
    assert "deep" not in rec and rec["count"]["sessions"] == 10


def test_a_merge_alone_never_starts_the_deep_pass(env, monkeypatch):
    """BARS_DAILY_SETTLE is "1" on both tiers: with the knob unset the morning pass stays the window."""
    sq, v = env
    _old_ticker(sq, v)
    _loop(monkeypatch, v, deep="")
    rec = st.tick(datetime(2026, 12, 10, 6, 0, tzinfo=ET))
    assert "deep" not in rec and rec["count"]["sessions"] == 10 and rows(sq, "D", "OLDT")[OLD][4] == 1000


def test_a_capped_deep_pass_is_unfinished_and_runs_again_the_next_morning(env, monkeypatch):
    sq, v = env
    _old_ticker(sq, v)
    _loop(monkeypatch, v)
    monkeypatch.setenv("BARS_DAILY_SETTLE_ROWS", "1")
    cap = st.tick(datetime(2026, 12, 10, 6, 0, tzinfo=ET))
    assert cap["deep"] and cap["count"]["ended"] == "cap" and "deep_on" not in cap
    monkeypatch.delenv("BARS_DAILY_SETTLE_ROWS")
    again = st.tick(datetime(2026, 12, 11, 6, 0, tzinfo=ET))
    assert again["deep"] and again["count"]["ended"] == "done" and again["deep_on"] == "2026-12-11"
    assert rows(sq, "D", "OLDT")[OLD][4] == 1777


def test_a_dry_deep_pass_reports_and_never_spends_the_live_passs_week(env, monkeypatch):
    sq, v = env
    _old_ticker(sq, v)
    _loop(monkeypatch, v, how="dry")
    dry = st.tick(datetime(2026, 12, 10, 6, 0, tzinfo=ET))
    assert dry["deep"] and dry["count"]["ended"] == "done" and "OLDT" in dry["tickers"] and "deep_on" not in dry
    assert rows(sq, "D", "OLDT")[OLD][4] == 1000
    assert st.tick(datetime(2026, 12, 11, 6, 0, tzinfo=ET))["deep"]                 # dry again the next morning
    monkeypatch.setenv(st.ENV, "1")
    live = st.tick(datetime(2026, 12, 12, 6, 0, tzinfo=ET))                           # armed: the live deep pass at once
    assert live["deep"] and live["deep_on"] == "2026-12-12" and rows(sq, "D", "OLDT")[OLD][4] == 1777
