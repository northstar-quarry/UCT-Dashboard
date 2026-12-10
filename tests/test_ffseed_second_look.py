"""The second look (2026-12-10): the pack pass reads the session before again in the same request, and changes only what
is wrong in it. The real store and the real pass; a stubbed vendor."""
import logging
from datetime import date, timedelta

import pytest

from api.services import bars_corrections, bars_fetch, bars_sqlite as bs, ffseed, ffseed_intraday as intraday
from api.services import ffseed_second_look as sl, spike_repair
from tests.test_ffseed_intraday import (  # noqa: F401 -- the fixture is autouse
    AFTER, FRI, HALF, THU, WED, FakeStore, _private_and_offline, bar, day_bars, et, forming, provider)

T = et(THU, 11, 30)                            # the bar that is wrong
MON = date(2026, 11, 30)                       # the session after the early close


@pytest.fixture
def real(monkeypatch, tmp_path):
    monkeypatch.setattr(bs, "_DB_PATH", str(tmp_path / "bars.db"))
    bs.bump_db_epoch()
    bs.init_db()
    monkeypatch.setenv("FFSEED_SECOND_LOOK", "1")
    monkeypatch.setattr(sl, "_splits", lambda first: set())
    yield {}
    bs.bump_db_epoch()


def massive(d0=WED, d1=FRI):
    """The vendor's bars of the sessions [d0, d1]."""
    out = {}
    for tf in ("5", "15"):
        d, out[tf] = d0, []
        while d <= d1:
            if ffseed.is_trading_day(d):
                out[tf] += day_bars(d, int(tf), last=17 * 60 if d == HALF else 20 * 60)
            d += timedelta(days=1)
    return out


def seed(sym, d0=WED, d1=FRI):
    """The store as the evening finds it: whole sessions, the last one caught at 10:16."""
    for tf, rows in massive(d0, d1).items():
        lo, _hi = intraday.day_bounds(d1)
        bs.put_bars(sym, tf, [b for b in rows if b["t"] < lo] + forming(d1, 10, 16)[tf])
    again(sym)


def again(sym):
    """30m and 60m, made from the stored 15m."""
    for tf in ("30", "60"):
        bs.put_bars(sym, tf, bars_fetch._derive_from_stored_base(sym, tf, 0))


def rows(sym, tf, d=None):
    lo, hi = intraday.day_bounds(d) if d else (0, 1 << 40)
    return {int(r[0]): tuple(r[1:6]) for r in bs.get_bars_since(sym, tf, 0) if lo <= r[0] < hi}


def spoil(sym, tf, t=T, **px):
    o, h, l, c, v = rows(sym, tf)[t]
    bs.put_bars(sym, tf, [{"t": t, "o": o, "h": h, "l": l, "c": c, "v": v, **px}])


def everything():
    return bs._conn().execute("SELECT ticker, tf, ts, o, h, l, c, v FROM ohlcv ORDER BY 1, 2, 3").fetchall()


def run(vendor=None, syms=("AMD",), asof=FRI, calls=None, **more):
    vendor = vendor if vendor is not None else massive()

    def fetch(sym, tf, frm, to):
        if calls is not None:
            calls.append((sym, tf, frm, to))
        lo, hi = intraday.day_bounds(frm)[0], intraday.day_bounds(to)[1]
        return [dict(b) for b in vendor[tf] if lo <= b["t"] < hi]
    return intraday.complete_session(asof, syms, fetch=fetch, daily_ymd=lambda s: None, day_shares=lambda s, d: None,
                                     n_workers=1, now=more.pop("now", AFTER), **more)


def cancelled(sym="AMD"):
    """A block of 200,015 shares in the 11:30 bar, at every timeframe, that the vendor has taken back since."""
    seed(sym)
    for tf in ("5", "15"):
        spoil(sym, tf, v=1000 + 200_015)
    again(sym)
    return everything()


def proven(sym="AMD", asof=FRI):
    return [tf for tf in ("5", "15", "30", "60") if intraday.known_complete(asof)(sym, tf)]


def look(stats):
    return {k: v for k, v in stats["second_look"].items() if k != "secs"}


# ---- what it changes ---------------------------------------------------------------------------------------------

def test_a_cancelled_block(real):
    cancelled()
    was = {tf: rows("AMD", tf, THU) for tf in ("5", "15", "30", "60")}
    calls = []
    stats = run(calls=calls)
    for tf, n in (("5", 1000), ("15", 1000), ("30", 2000), ("60", 4000)):
        start = bars_fetch._derived_bucket_start(tf, T)
        now = rows("AMD", tf, THU)
        assert was[tf][start][4] == n + 200_015 and now[start][4] == n, tf
        assert {t: r for t, r in now.items() if t != start} == {t: r for t, r in was[tf].items() if t != start}
    assert proven() == ["5", "15", "30", "60"], "and the session being packed is proven as before"
    assert sorted(calls) == [("AMD", "15", THU, FRI), ("AMD", "5", THU, FRI)] and stats["requests"] == 2
    assert look(stats) == {"mode": "on", "day": "2026-11-19", "judged": 1, "tickers": 1, "bars": 2, "lacks": 0, "derived": 2, "skipped": {}}


def test_off_is_as_it_was_and_costs_the_same_requests(real, monkeypatch, caplog):
    monkeypatch.setenv("FFSEED_SECOND_LOOK", "0")
    cancelled()
    calls = []
    stats = run(calls=calls)
    assert sorted(calls) == [("AMD", "15", FRI, FRI), ("AMD", "5", FRI, FRI)] and stats["requests"] == 2
    assert rows("AMD", "5", THU)[T][4] == 201_015 and look(stats)["mode"] == "off" and len(proven()) == 4
    assert not [r for r in caplog.records if "second-look" in r.getMessage()], "and says nothing"


@pytest.mark.parametrize("value", [None, "", "dry", "what"])
def test_dry_is_the_default_it_names_the_bars_and_writes_what_off_writes(real, monkeypatch, caplog, value):
    was = cancelled()
    monkeypatch.setenv("FFSEED_SECOND_LOOK", "0")
    run()
    off = everything()
    bs._conn().execute("DELETE FROM ohlcv")
    bs._conn().commit()
    assert cancelled() == was
    intraday.save_ledger(intraday._empty(FRI))
    monkeypatch.delenv("FFSEED_SECOND_LOOK") if value is None else monkeypatch.setenv("FFSEED_SECOND_LOOK", value)
    with caplog.at_level(logging.WARNING):
        stats = run()
    assert everything() == off and len(proven()) == 4
    assert look(stats) == {"mode": "dry", "day": "2026-11-19", "judged": 1, "tickers": 1, "bars": 2, "lacks": 0, "derived": 0, "skipped": {}}
    said = [r.getMessage() for r in caplog.records if "second-look" in r.getMessage()]
    o, h, l, c, v = rows("AMD", "5")[T]
    assert said[0] == (f"[ffseed-second-look] (dry) AMD 5m 2026-11-19 11:30 ET: {(o, h, l, c, 201015)} -> {(o, h, l, c, 1000)}")


def test_the_log_is_bounded(real, monkeypatch, caplog):
    monkeypatch.setattr(sl, "LOG_BARS", 4)
    seed("AMD")
    for i in range(9):
        for tf in ("5", "15"):
            spoil("AMD", tf, T + i * 900, v=9)
    with caplog.at_level(logging.WARNING):
        stats = run()
    assert len([r for r in caplog.records if "] AMD " in r.getMessage()]) == 4 and stats["second_look"]["bars"] == 18


# ---- what it never does ------------------------------------------------------------------------------------------

def untouched(vendor=None, skipped=None, **kw):
    was = {tf: rows("AMD", tf, THU) for tf in ("5", "15", "30", "60")}
    stats = run(vendor, **kw)
    assert {tf: rows("AMD", tf, THU) for tf in was} == was
    assert stats["second_look"]["bars"] == 0 and stats["second_look"]["derived"] == 0
    if skipped is not None:
        assert stats["second_look"]["skipped"] == skipped
    assert len(proven()) == 4
    return stats


def test_a_bad_print_is_not_copied_in(real):
    """NVDA 2026-12-07 11:25 ET: the vendor's wick came later, on the same open and close, with or without volume."""
    seed("AMD")
    v = massive()
    for tf in v:
        v[tf] = [{**b, "h": b["h"] + 3, "v": b["v"] + 90_000} if b["t"] == T else b for b in v[tf]]
    untouched(v, {})


def test_an_immaterial_difference_is_left(real):
    seed("AMD")
    v = massive()
    for tf in v:
        v[tf] = [{**b, "v": b["v"] + 90} if b["t"] == T else b for b in v[tf]]
    untouched(v, {})


@pytest.mark.parametrize("missing", ["theirs", "ours", "neither"])
def test_the_overnight_session_is_not_that_days(real, missing):
    """Since 2026-12-07 the calendar day holds 00:00-04:00 and 21:00-24:00 ET too: other trading days' overnight bars,
    which we store in part. They are neither judged, nor counted, nor a reason to call the answer short."""
    cancelled()
    night = [et(THU, 1, 30), et(THU, 3, 45), et(THU, 21, 0), et(THU, 23, 45)]
    v = massive()
    for tf in ("5", "15"):
        if missing != "ours":
            bs.put_bars("AMD", tf, [bar(t, 500.0, 70_000) for t in night])
        if missing != "theirs":
            v[tf] = sorted(v[tf] + [bar(t, 100.0, 10) for t in night], key=lambda b: b["t"])
    was = rows("AMD", "5", THU)
    stats = run(v)
    assert look(stats) == {"mode": "on", "day": "2026-11-19", "judged": 1, "tickers": 1, "bars": 2, "lacks": 0, "derived": 2,
                           "skipped": {}}
    now = rows("AMD", "5", THU)
    assert now[T][4] == 1000 and {t: r for t, r in now.items() if t != T} == {t: r for t, r in was.items() if t != T}
    assert len(proven()) == 4


def test_the_first_and_the_last_bar_of_that_day_are_judged(real):
    seed("AMD")
    for tf, last in (("5", et(THU, 19, 55)), ("15", et(THU, 19, 45))):
        for t in (et(THU, 4, 0), last):
            spoil("AMD", tf, t, v=9)
    again("AMD")
    assert run()["second_look"]["bars"] == 4
    assert all(r[4] == 1000 for tf in ("5", "15") for r in rows("AMD", tf, THU).values())


@pytest.mark.parametrize("how", ["empty", "cut short", "a hole", "one bar"])
def test_an_answer_shorter_than_ours_changes_nothing(real, how):
    cancelled()
    lo, hi = intraday.day_bounds(THU)
    v = massive()
    for tf in v:
        v[tf] = [b for b in v[tf] if not lo <= b["t"] < hi or {
            "empty": False, "cut short": b["t"] < et(THU, 15, 0), "a hole": b["t"] != et(THU, 12, 0),
            "one bar": b["t"] == T}[how]]
    untouched(v, {"shorter": 2})


def test_an_answer_that_ends_before_ours_changes_nothing_however_many_bars_it_holds(real):
    cancelled()
    for tf in ("5", "15"):
        bs.delete_rows("AMD", tf, [et(THU, 4, 0), et(THU, 4, 15)])
    v = {tf: [b for b in got if b["t"] != et(THU, 19, 45) + (600 if tf == "5" else 0)] for tf, got in massive().items()}
    again("AMD")
    untouched(v, {"shorter": 2})


def test_our_bar_the_answer_lacks_is_counted_and_kept_and_its_bar_is_not_added(real):
    """A cancelled print that was a bar's only trade."""
    cancelled()
    v = massive()
    for tf in v:
        v[tf] = [b for b in v[tf] if b["t"] != et(THU, 12, 0)]
        bs.delete_rows("AMD", tf, [et(THU, 13, 0)])
    stats = run(v)
    for tf in ("5", "15"):
        now = rows("AMD", tf, THU)
        assert et(THU, 12, 0) in now and et(THU, 13, 0) not in now and now[T][4] == 1000
    assert stats["second_look"]["lacks"] == 2 and stats["second_look"]["bars"] == 2


def test_a_split(real, monkeypatch):
    cancelled()
    monkeypatch.setattr(sl, "_splits", lambda first: {"AMD"})
    untouched(None, {"split": 2})


def test_a_dotted_split(real, monkeypatch):
    seed("BRK-B")
    spoil("BRK-B", "5", v=9)
    monkeypatch.setattr(sl, "_splits", lambda first: {"BRK.B"})
    assert run(syms=("BRK-B",))["second_look"]["skipped"] == {"split": 2} and rows("BRK-B", "5")[T][4] == 9


def test_a_correction(real, monkeypatch):
    cancelled()
    monkeypatch.setattr(bars_corrections, "_index", lambda sym: {"D": {"2026-11-19": {}}})
    untouched(None, {"correction": 2})


def test_an_old_correction_is_not_in_the_way(real, monkeypatch):
    cancelled()
    monkeypatch.setattr(bars_corrections, "_index", lambda sym: {"D": {"2026-11-18": {}}})
    assert run()["second_look"]["bars"] == 2


def test_another_price_basis(real):
    cancelled()
    lo, hi = intraday.day_bounds(THU)
    v = {tf: [{**b, **{k: b[k] * 2 for k in "ohlc"}} if lo <= b["t"] < hi else b for b in got] for tf, got in massive().items()}
    untouched(v, {"another price basis": 2})


def test_a_bar_the_spike_repair_changed(real):
    cancelled()
    spike_repair.record_keys("AMD", "5", [T], 1.0)
    untouched(None, {})


def test_no_split_list_no_look(real, monkeypatch):
    cancelled()
    monkeypatch.setattr(sl, "_splits", lambda first: None)
    calls = []
    untouched(None, {"no split list": 1}, calls=calls)
    assert {c[2] for c in calls} == {FRI}


def test_a_half_day_is_not_looked_at(real):
    """The afternoon of an early close is rebuilt from trades the vendor's bars do not hold."""
    seed("AMD", WED, MON)
    assert intraday.onemin.prev_session(MON) == HALF
    spoil("AMD", "5", et(HALF, 11, 30), v=9)
    calls = []
    stats = run(massive(WED, MON), asof=MON, calls=calls, now=float(et(MON, 20, 30)))
    assert {c[2] for c in calls} == {MON} and rows("AMD", "5")[et(HALF, 11, 30)][4] == 9
    assert look(stats)["skipped"] == {"half day": 1} and len(proven(asof=MON)) == 4


def test_a_failure_of_its_own_leaves_the_session_proven(real, monkeypatch):
    was = cancelled()
    monkeypatch.setattr(sl.SecondLook, "_judge", lambda self, *a: 1 / 0)
    stats = run()
    assert len(proven()) == 4 and stats["second_look"]["skipped"] == {"failed": 2}
    assert [r for r in everything() if r[2] < et(FRI, 0, 0)] == [r for r in was if r[2] < et(FRI, 0, 0)]


@pytest.mark.parametrize("what", ["_splits", "mode", "calendar"])
def test_a_look_that_cannot_start_never_costs_the_pass(real, monkeypatch, caplog, what):
    was = cancelled()
    broken = lambda *a: 1 / 0                                                                       # noqa: E731
    if what == "calendar":
        monkeypatch.setattr("api.services.session_calendar.is_half_day", broken)
    else:
        monkeypatch.setattr(sl, what, broken)
    calls = []
    with caplog.at_level(logging.WARNING):
        stats = run(calls=calls)
    assert {c[2] for c in calls} == {FRI} and len(proven()) == 4
    assert stats["second_look"]["mode"] == "off" and stats["second_look"]["skipped"] == {"failed": 1}
    assert [r for r in everything() if r[2] < et(FRI, 0, 0)] == [r for r in was if r[2] < et(FRI, 0, 0)]
    assert "[ffseed-second-look] off: ZeroDivisionError" in [r.getMessage() for r in caplog.records]


def test_how_many_tickers_were_judged_is_said(real, monkeypatch, caplog):
    monkeypatch.setenv("FFSEED_SECOND_LOOK", "dry")
    cancelled("AMD")
    seed("NVDA")
    seed("HALT")
    monkeypatch.setattr(sl, "_splits", lambda first: {"HALT"})
    with caplog.at_level(logging.WARNING):
        stats = run(syms=("AMD", "NVDA", "HALT"))
    assert (stats["second_look"]["judged"], stats["second_look"]["tickers"]) == (2, 1)
    assert ("[ffseed-second-look] dry 2026-11-19: 2 tickers judged, 1 with a wrong bar (2 bars); not judged: {'split': 2}"
            in [r.getMessage() for r in caplog.records])


def test_a_session_already_proven_is_not_asked_again(real):
    cancelled()
    run()
    spoil("AMD", "60", bars_fetch._derived_bucket_start("60", T), v=9)
    calls = []
    run(calls=calls)
    assert calls == []


def test_its_days_are_the_passs_own(real):
    from api.services import ffseed_onemin as onemin
    for d in (date(2026, 11, 20), date(2026, 11, 23), date(2026, 11, 30), date(2026, 11, 27), date(2026, 9, 8), date(2026, 11, 2)):
        look_ = sl.SecondLook(d)
        assert look_.day == onemin.prev_session(d) and (look_.lo, look_.hi) == (et(look_.day, 4, 0), et(look_.day, 20, 0))


# ---- the pass is otherwise as it was ------------------------------------------------------------------------------

@pytest.mark.parametrize("value", ["dry", "1"])
def test_every_kind_of_ticker_ends_as_it_did_without_it(real, monkeypatch, value):
    def one(mode):
        monkeypatch.setenv("FFSEED_SECOND_LOOK", mode)
        intraday.save_ledger(intraday._empty(FRI))
        st, calls = FakeStore(), []
        for tf, held in forming(FRI, 10, 16).items():
            for s in ("CUR", "BAD", "GONE", "QUIET", "SOFT", "CUT"):
                st.put(s, tf, held)
        for tf, held in forming(THU, 10, 16).items():
            st.put("YDAY", tf, held)
            st.put("YQUIET", tf, held)
        got = intraday.complete_session(
            FRI, ["CUR", "YDAY", "BAD", "EMPTY", "NEW", "GONE", "QUIET", "YQUIET", "SOFT", "CUT"],
            **st.kw(provider(calls, fail={"BAD"}, empty={"EMPTY", "GONE"}, quiet={"QUIET", "YQUIET"}, soft={"SOFT"},
                             cut={("CUT", "5"): 12 * 60})))
        led = {tf: {s: e[1] for s, e in by.items()} for tf, by in intraday.load_ledger(FRI)["tfs"].items()}
        return got["tfs"], got["requests"], got["empty_why"], st.rows, led, len(calls), intraday.load_absent()
    assert one(value) == one("0")


def test_a_ticker_whose_tail_is_that_session_is_read_as_it_always_was(real):
    seed("AMD", WED, THU)
    calls = []
    stats = run(calls=calls)
    assert {c[2] for c in calls} == {THU} and look(stats)["bars"] == 0 and len(proven()) == 4


def test_only_the_hours_over_a_changed_bar_are_made_again_and_none_is_added(real):
    cancelled()
    late = et(THU, 14, 30)
    for tf in ("5", "15"):
        spoil("AMD", tf, late, v=9)
    again("AMD")
    bs.delete_rows("AMD", "60", [bars_fetch._derived_bucket_start("60", late)])
    spoil("AMD", "60", et(THU, 12, 30), v=7)                      # between the two, and not over either
    stats = run()
    assert bars_fetch._derived_bucket_start("60", late) not in rows("AMD", "60")
    assert rows("AMD", "60")[et(THU, 12, 30)][4] == 7 and rows("AMD", "60")[et(THU, 11, 30)][4] == 4000
    assert stats["second_look"]["derived"] == 3 and stats["second_look"]["skipped"] == {} and len(proven()) == 4


def test_the_pass_gets_the_rows_it_would_have_had(real):
    both = massive(THU, FRI)["15"]
    look_ = sl.SecondLook(FRI)
    assert look_.start(FRI) == THU and look_.start(WED) == WED
    assert look_.part("AMD", "15", both, FRI) == massive(FRI, FRI)["15"]
    none = look_.part("AMD", "15", massive(THU, THU)["15"], FRI)
    assert none == [] and isinstance(none, intraday.CleanEmpty), "the vendor answered, and had nothing of that day"
    empty = []
    assert look_.part("AMD", "15", empty, FRI) is empty and look_.part("AMD", "15", both, THU) is both
