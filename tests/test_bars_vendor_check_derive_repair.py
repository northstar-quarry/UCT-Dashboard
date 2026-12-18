"""The vendor check after BARS_DERIVE_FROM_BASE (2026-12-18): it runs again (an unpriced stored row failed every ticker),
it judges the rows the derive rule wrote the way they were graded, a targeted pass reads the tickers the rule touched
first, and the derive backfill's degraded rows are put back (`bars_derive_regrade`).

A real bars.db in a temp dir, a stubbed vendor (the `sq` fixture of test_bars_vendor_check). The prices of the derive
cases are the real ones the 2026-12-18 grading read (SNDL, SLGL, FESM, MRK, AAPL); ABLG's is modelled on its stray print
(its numbers were not kept); the bars around them are synthetic."""
import json
import logging
import os
from datetime import datetime
from zoneinfo import ZoneInfo

import pytest

from api.services import bars_derive_regrade as rg, bars_fetch, bars_sqlite, bars_vendor_check as vc
from tests.test_bars_night_fill import AT, D0, D1, NIGHT, env, everything, ts  # noqa: F401 -- fixture
from tests.test_bars_vendor_check import DAY, END, put, run, sq, stored  # noqa: F401 -- fixture

ET = ZoneInfo("America/New_York")


def at(day, h, m):
    return int(datetime(*day, h, m, tzinfo=ET).timestamp())


def session(day, p, step, v, start=(9, 30), n=78):
    """`n` synthetic 5m bars from `start` (open = close, one `step` of wick each side)."""
    out = []
    for i in range(n):
        q = round(p + (i % 7) * step, 4)
        out.append({"t": at(day, *start) + i * 300, "o": q, "h": round(q + step, 4), "l": round(q - step, 4), "c": q,
                    "v": v + 10 * i})
    return out


def edit(rows, changes):
    """`rows` with the bars at the given starts replaced (a dict) or added; a start mapped to None is dropped."""
    by = {b["t"]: dict(b) for b in rows}
    for t, bar in changes.items():
        if bar is None:
            by.pop(t, None)
        else:
            by[t] = {"t": t, **dict(zip("ohlcv", bar))}
    return [by[t] for t in sorted(by)]


def store(s, sym, five):
    """The store as the derive rule left it: its 5m, the 15m made from them, the 30m / 60m made from that 15m."""
    s.put_bars(sym, "5", five)
    f15 = bars_fetch._resample_derived("15", five)
    s.put_bars(sym, "15", f15)
    for tf in ("30", "60"):
        s.put_bars(sym, tf, bars_fetch._resample_derived(tf, f15))


def answer(v, sym, five, native=None):
    v["by"][sym] = {5: [dict(b) for b in five],
                    15: [dict(b) for b in (native if native is not None else bars_fetch._resample_derived("15", five))]}


def massive(five):
    """{tf: {start: (o, h, l, c, v)}} of Massive's bars and those made from its 5m."""
    made = {"5": {b["t"]: b for b in five}, **vc._made({b["t"]: b for b in five})}
    return {tf: {t: vc._new(b) for t, b in rows.items()} for tf, rows in made.items()}


def keys(found):
    return {tf: [r[0] for r in rows] for tf, rows in found.items()}


# ---- every ticker failed --------------------------------------------------------------------------------------------

def raw(sym, tf, t, o, h, l, c, v):
    """A row as an older writer left it: SQL of our own (the write door refuses an unpriced bar)."""
    con = bars_sqlite._conn()
    con.execute("INSERT OR REPLACE INTO ohlcv(ticker, tf, ts, o, h, l, c, v) VALUES (?,?,?,?,?,?,?,?)",
                (sym, tf, t, o, h, l, c, v))
    con.commit()


def test_an_unpriced_row_massive_lacks_is_an_odd_lot_not_a_failure(sq, caplog):
    """The night of 2026-12-17: '<' not supported between instances of 'NoneType' and 'int', ten tickers in a row."""
    s, _v = sq
    put(sq, "XYZ", DAY)
    raw("XYZ", "5", ts(17, 0), None, None, None, None, 0)
    with caplog.at_level("WARNING"):
        out = run()
    assert out["skipped"] == {} and out["ended"] == "done"
    assert out["odd"] == {"tickers": 1, "bars": 1, "recent": 1}
    said = [r.getMessage() for r in caplog.records if "such as" in r.getMessage()]
    assert said == ["[vendor-check] odd lots, left as they are: XYZ {'5': 1}, such as 5m 2026-12-10 17:00 ET: "
                    "o - h - l - c - v 0"]


def test_an_unpriced_row_where_massive_has_a_bar_becomes_massives_and_undo_puts_it_back(sq):
    s, v = sq
    put(sq, "XYZ", DAY)
    want = stored(s, "XYZ", "5")
    for b in DAY[10:30]:                                  # 20 of 156 shared bars: none of them votes on the basis
        raw("XYZ", "5", b["t"], None, None, None, None, b["v"])
    assert keys(vc.check("XYZ", END, [0])) == {"5": [b["t"] for b in DAY[10:30]]}
    run()
    assert stored(s, "XYZ", "5") == want
    vc.undo(["XYZ"])
    con = bars_sqlite._conn()
    assert all(con.execute("SELECT o, h, l, c FROM ohlcv WHERE ticker='XYZ' AND tf='5' AND ts=?", (b["t"],)).fetchone()
               == (None,) * 4 for b in DAY[10:30])


def test_a_failure_names_its_type_and_line(sq, monkeypatch, caplog):
    put(sq, "XYZ", DAY)

    def broken(five, fifteen=None):
        return None < 1
    monkeypatch.setattr(vc, "_made", broken)
    with caplog.at_level("INFO"):
        assert run()["skipped"] == {"failed": 1}
    said = [r.getMessage() for r in caplog.records if r.getMessage().startswith("[vendor-check] XYZ:")]
    assert len(said) == 1
    assert said[0].startswith("[vendor-check] XYZ: TypeError: '<' not supported between instances of 'NoneType' and "
                              "'int' (at test_bars_vendor_check_derive_repair.py:"), said[0]


# ---- the rows the derive rule wrote, judged as they were graded -------------------------------------------------------

D16, D17 = (2026, 12, 16), (2026, 12, 17)
E16 = at(D16, 20, 0)


def sndl():
    """15m 12-16 14:45: the rule summed bars-api's own 5m (698,201 shares, a 1.30 low) where Massive's 5m and its 15m
    hold 245,794 shares and a 1.31 low."""
    t = at(D16, 14, 45)
    theirs = edit(session(D16, 1.32, 0.001, 20000), {
        t: (1.315, 1.335, 1.31, 1.33, 100000), t + 300: (1.33, 1.335, 1.32, 1.33, 80000),
        t + 600: (1.33, 1.334, 1.32, 1.3343, 65794)})
    ours = edit(theirs, {t + 300: (1.33, 1.335, 1.30, 1.33, 532407)})
    return t, ours, theirs


def fesm():
    """5m 12-16 11:20: an off-exchange print of 878,722 shares Massive's bars leave out, in the 15m, 30m and 60m."""
    t = at(D16, 11, 20)
    theirs = edit(session(D16, 42.1, 0.01, 4000), {
        at(D16, 11, 15): (42.15, 42.18, 42.12, 42.17, 14000), t: (42.17, 42.209, 42.16, 42.18, 14971),
        at(D16, 11, 25): (42.18, 42.19, 42.15, 42.16, 15018)})
    ours = edit(theirs, {t: (42.17, 42.209, 42.16, 42.18, 14971 + 878722)})
    return t, ours, theirs


def test_sndl_bars_apis_own_5m_volume_is_put_right_and_every_bar_made_from_it(sq):
    s, v = sq
    t, ours, theirs = sndl()
    store(s, "SNDL", ours)
    answer(v, "SNDL", theirs)
    assert stored(s, "SNDL", "15")[t] == (1.315, 1.335, 1.30, 1.3343, 698201)          # as the rule wrote it
    found = vc.check("SNDL", E16, [0])
    assert keys(found) == {"5": [t + 300], "15": [t], "30": [at(D16, 14, 30)], "60": [at(D16, 14, 30)]}
    vc.write("SNDL", NIGHT, found)
    want = massive(theirs)
    assert stored(s, "SNDL", "15")[t] == (1.315, 1.335, 1.31, 1.3343, 245794)          # Massive's, as graded
    for tf, rows in found.items():
        for k, _old, _new in rows:
            assert stored(s, "SNDL", tf)[k] == want[tf][k], (tf, k)
    assert vc.check("SNDL", E16, [0]) == {}


def test_fesm_an_off_exchange_print_leaves_the_5m_and_every_bar_over_it(sq):
    s, v = sq
    t, ours, theirs = fesm()
    store(s, "FESM", ours)
    answer(v, "FESM", theirs)
    found = vc.check("FESM", E16, [0])
    assert keys(found) == {"5": [t], "15": [at(D16, 11, 15)], "30": [at(D16, 11, 0)], "60": [at(D16, 10, 30)]}
    vc.write("FESM", NIGHT, found)
    assert stored(s, "FESM", "5")[t][4] == 14971
    assert stored(s, "FESM", "15")[at(D16, 11, 15)] == (42.15, 42.209, 42.12, 42.16, 43989)


S14, S15 = (2026, 9, 14), (2026, 9, 15)


def slgl():
    """A thin name: Massive's 09-14 09:30 15m is one print, 65.69 x 362; bars-api's 5m held a stray bar (09:40, 285
    shares from 64.36 to 66.865) Massive has none of, and the rule summed it into the 15m / 30m / 60m."""
    theirs = edit(session(S14, 65.7, 0.01, 300, start=(10, 30), n=60), {
        at(S14, 9, 30): (65.69, 65.69, 65.69, 65.69, 362), at(S14, 9, 50): (65.69, 66.24, 65.69, 66.0, 678)})
    theirs += session(S15, 64.8, 0.01, 300, start=(9, 30), n=78)
    ours = edit(theirs, {at(S14, 9, 40): (65.69, 66.865, 64.36, 66.0, 285)})
    return theirs, ours


def test_slgl_a_stray_print_in_a_thin_bucket_leaves_the_bars_made_from_it(sq):
    s, v = sq
    theirs, ours = slgl()
    store(s, "SLGL", ours)
    answer(v, "SLGL", theirs)
    t = at(S14, 9, 30)
    assert stored(s, "SLGL", "15")[t] == (65.69, 66.865, 64.36, 66.0, 647)
    found = vc.check("SLGL", E16, [0])
    assert keys(found) == {"15": [t], "30": [t], "60": [t]}, "the 5m Massive lacks is never removed: the bars over it"
    vc.write("SLGL", NIGHT, found)
    assert stored(s, "SLGL", "15")[t] == (65.69, 65.69, 65.69, 65.69, 362)
    assert stored(s, "SLGL", "30")[t] == (65.69, 66.24, 65.69, 66.0, 1040)
    assert at(S14, 9, 40) in stored(s, "SLGL", "5"), "no bar is removed"


J22 = (2026, 6, 22)


def test_ablg_a_stray_print_at_the_open(sq):
    s, v = sq
    theirs = session(J22, 2.1, 0.005, 3000)
    t = at(J22, 9, 30)
    ours = edit(theirs, {t: (theirs[0]["o"], theirs[0]["h"], 1.52, theirs[0]["c"], theirs[0]["v"] + 400)})
    store(s, "ABLG", ours)
    answer(v, "ABLG", theirs)
    found = vc.check("ABLG", E16, [0])
    assert keys(found) == {"5": [t], "15": [t], "30": [t], "60": [t]}
    vc.write("ABLG", NIGHT, found)
    want = massive(theirs)
    assert {tf: stored(s, "ABLG", tf)[t] for tf in vc.TFS} == {tf: want[tf][t] for tf in vc.TFS}


N27 = (2026, 11, 27)                                       # a half day: the regular session ends at 13:00 ET


def test_mrk_a_half_days_13_00_bucket_is_left(sq):
    """30m 13:00: the rule summed the rebuilt afternoon (1,399,115 shares) where Massive's 13:00 bar is the closing
    auction's 27,223. Massive's bars hold no trade of 13:01-16:00 there: not the judge of it."""
    s, v = sq
    theirs = session(N27, 101.6, 0.01, 20000, n=42)                       # 09:30 .. 12:55
    theirs.append({"t": at(N27, 13, 0), "o": 101.64, "h": 102.17, "l": 101.58, "c": 101.8, "v": 27223})
    ours = theirs + [{"t": at(N27, 13, 5) + 300 * i, "o": 101.7, "h": 101.8, "l": 101.64, "c": 101.8, "v": 274378}
                     for i in range(34)]                                  # the rebuilt afternoon, to 15:55
    ours = edit(ours, {at(N27, 12, 45): (101.6, 101.7, 101.5, 101.6, 999999)})
    store(s, "MRK", ours)
    answer(v, "MRK", theirs)
    assert stored(s, "MRK", "30")[at(N27, 13, 0)][4] > 1_000_000
    found = vc.check("MRK", E16, [0])
    assert at(N27, 13, 0) not in [r[0] for r in found.get("30", [])]
    assert keys(found)["15"] == [at(N27, 12, 45)], "the regular 12:45 is judged as any bar"


def test_a_row_the_rule_fixed_is_left(sq):
    """AAPL 30m 12-17 17:00: the rule wrote 82,843 shares and a 329.59 high over 76,373 and 329.3438; Massive holds
    82,850 and 329.59. Seven shares are no difference (the settle's measure)."""
    s, v = sq
    t = at(D17, 17, 0)
    theirs = edit(session(D17, 328.5, 0.05, 9000, start=(16, 0), n=48), {
        t: (328.41, 328.9, 328.36, 328.8, 20000), t + 300: (328.8, 329.59, 328.7, 329.1, 15000),
        t + 600: (329.1, 329.3, 329.0, 329.2, 12000), t + 900: (329.2, 329.4, 329.1, 329.3, 12000),
        t + 1200: (329.3, 329.5, 329.2, 329.4, 12000), t + 1500: (329.4, 329.59, 329.3, 329.59, 11850)})
    ours = edit(theirs, {t + 1500: (329.4, 329.59, 329.3, 329.59, 11843)})
    store(s, "AAPL", ours)
    answer(v, "AAPL", theirs)
    assert stored(s, "AAPL", "30")[t] == (328.41, 329.59, 328.36, 329.59, 82843)
    was = everything(s)
    assert vc.check("AAPL", at(D17, 20, 0), [0]) == {}
    run()
    assert everything(s) == was


# ---- the live stream's bars the settle never replaced; the high / low rule kept ---------------------------------------

O21 = (2026, 10, 21)
E21 = at(O21, 20, 0)


def premarket_and_session(day, p, step, v):
    return session(day, p, step, v, start=(4, 0), n=66) + session(day, p, step, v * 20)


@pytest.mark.parametrize("sym, p", [("SPY", 671.2), ("TSLA", 442.6)])
def test_the_streams_thin_04_00_bar_takes_massives_volume(sq, sym, p):
    """2026-10-21 04:00 5m: bars-api's bar (the live stream's) holds 7,099 shares, Massive's 45,912; and its high a
    print short of Massive's, which stays ours."""
    s, v = sq
    t = at(O21, 4, 0)
    hi, hi2, lo, c = round(p + 0.3, 4), round(p + 0.4, 4), round(p - 0.1, 4), round(p + 0.2, 4)
    theirs = edit(premarket_and_session(O21, p, 0.05, 3000), {t: (p, hi2, lo, c, 45912)})
    ours = edit(theirs, {t: (p, hi, lo, c, 7099)})
    store(s, sym, ours)
    answer(v, sym, theirs)
    found = vc.check(sym, E21, [0])
    assert found["5"] == [(t, (t, p, hi, lo, c, 7099), (p, hi, lo, c, 45912))]
    vc.write(sym, NIGHT, found)
    assert stored(s, sym, "5")[t] == (p, hi, lo, c, 45912)
    assert stored(s, sym, "15")[t][1] == max(hi, *(b["h"] for b in ours if t < b["t"] < t + 900))


D14 = (2026, 12, 14)


@pytest.mark.parametrize("close, high", [(708.5, 708.71), (708.0, 708.71), (709.4, 709.4)])
def test_a_pinned_late_print_never_makes_our_wick(sq, close, high):
    """SPY 12-14 11:10 5m: Massive's high 710.125 is a condition-32 print (sold out of sequence), which bars-api keeps out
    of high / low (`trade_conditions._HL_PINNED`) and counts in the volume. Ours stays 708.71, whatever Massive's close;
    only a close of Massive's above it lifts the high, as far as that close."""
    s, v = sq
    t = at(D14, 11, 10)
    theirs = edit(session(D14, 708.0, 0.05, 60000), {t: (708.2, 710.125, 707.9, close, 260000)})
    ours = edit(theirs, {t: (708.2, 708.71, 707.9, 708.5, 251000)})
    store(s, "SPY", ours)
    answer(v, "SPY", theirs)
    found = vc.check("SPY", at(D14, 20, 0), [0])
    assert found["5"][0][2] == (708.2, high, 707.9, close, 260000)
    vc.write("SPY", NIGHT, found)
    assert max(r[1] for r in stored(s, "SPY", "5").values()) < 710.125
    assert all(r[1] < 710.125 for tf in ("15", "30", "60") for r in stored(s, "SPY", tf).values())


@pytest.mark.parametrize("sym, n", [("NVDA", 7), ("AAPL", 3)])
def test_the_streams_bars_of_a_settled_day_that_differ(sq, sym, n):
    """12-09: NVDA's 7 5m bars and AAPL's 3 that the settle left and Massive's differ from."""
    s, v = sq
    put(sq, sym, DAY)
    keys5 = [b["t"] for b in DAY[20:20 + 3 * n:3]]
    for k in keys5:
        o, h, l, c, vol = stored(s, sym, "5")[k]
        s.put_bars(sym, "5", [{"t": k, "o": o, "h": h, "l": l, "c": round(c - 0.02, 4), "v": vol - 400}])
    found = vc.check(sym, END, [0])
    assert [r[0] for r in found["5"]] == keys5
    run()
    assert vc.check(sym, END, [0]) == {}


def test_the_1m_of_the_last_30_days_are_judged_against_massives_1m(sq, monkeypatch):
    s, v = sq
    t = at(O21, 4, 0)
    five = premarket_and_session(O21, 671.2, 0.05, 3000)
    ones = [{"t": t + 60 * i, "o": 671.2, "h": 671.3, "l": 671.1, "c": 671.2, "v": 900 + i} for i in range(30)]
    store(s, "SPY", five)
    answer(v, "SPY", five)
    v["by"]["SPY"][1] = [dict(b) for b in ones]
    s.put_bars("SPY", "1", edit(ones, {t: (671.2, 671.3, 671.1, 671.2, 120)}))
    assert keys(vc.check("SPY", E21, [0])) == {"1": [t]}
    v["reads"].clear()
    assert vc.check("SPY", E21 + 31 * 86400, [0]) == {} and ("SPY", 1) not in v["reads"], "past 30 days: not read"
    monkeypatch.setenv("BARS_VENDOR_CHECK_1M_DAYS", "0")
    v["reads"].clear()
    assert vc.check("SPY", E21, [0]) == {} and ("SPY", 1) not in v["reads"], "0: no 1m"
    monkeypatch.delenv("BARS_VENDOR_CHECK_1M_DAYS")
    v["by"]["SPY"][1] = []
    assert vc.check("SPY", E21, [0]) == {}, "no 1m answer: the 1m are not judged, the rest are"
    v["by"]["SPY"][1] = [dict(b) for b in ones]
    vc.write("SPY", NIGHT, vc.check("SPY", E21, [0]))
    assert stored(s, "SPY", "1")[t][4] == 900


# ---- the targeted pass ---------------------------------------------------------------------------------------------

F13 = (2026, 2, 13)                                        # 300 days before the night: past SPAN_DAYS, inside 400
WINDOW = "2026-12-10T23:00Z..2026-12-11T06:00Z"


def deep(sq, sym):
    """`sym` stored over D0 / D1 and 02-13, with one wrong 5m on 02-13 at 10:00."""
    s, v = sq
    rows = session(F13, 78.0, 0.1, 1000) + DAY
    store(s, sym, edit(rows, {at(F13, 10, 0): (78.0, 78.1, 77.9, 78.0, 99999)}))
    answer(v, sym, rows)


def meta(sym, rev_ms, hist_ms=1, since_ms=None):
    con = bars_sqlite._conn()
    con.execute("UPDATE series_meta SET rev=?, history_rev=?, history_changed_since=? WHERE ticker=?",
                (rev_ms, hist_ms, since_ms, sym))
    con.commit()


def ms(iso):
    return vc._instant(iso) * 1000


def test_the_window_names_the_tickers_the_rule_wrote(sq, monkeypatch):
    for sym in ("REV", "HIST", "SINCE", "AFTER", "QUIET"):
        put(sq, sym, DAY)
    meta("REV", ms("2026-12-11T01:00Z"))
    meta("HIST", ms("2026-12-12T01:00Z"), ms("2026-12-11T05:59Z"))
    meta("SINCE", ms("2026-12-12T01:00Z"), ms("2026-12-12T01:00Z"), ms("2026-12-10T23:00Z"))
    meta("AFTER", ms("2026-12-12T01:00Z"), ms("2026-12-12T01:00Z"), ms("2026-12-11T06:01Z"))
    meta("QUIET", ms("2026-12-10T22:59Z"))
    assert vc._window_tickers(*vc.target_window(WINDOW)) == ["HIST", "REV", "SINCE"]


def test_the_target_goes_first_over_400_days_once_per_mode(sq, monkeypatch, tmp_path, caplog):
    s, v = sq
    for sym in ("AAA", "WIN", "LOGD"):
        deep(sq, sym)
    for sym in ("AAA", "WIN", "LOGD"):
        meta(sym, 1)
    meta("WIN", ms("2026-12-11T02:00Z"))
    (tmp_path / "bars_derive_backfill_log.jsonl").write_text(
        json.dumps(["LOGD", "30", ts(10, 0), [1, 1, 1, 1, 1], [1, 1, 1, 1, 1]]) + "\n", encoding="utf-8")
    monkeypatch.setenv("BARS_VENDOR_CHECK", "dry")
    assert run()["wrong_bars"] == 0, "no target: 02-13 is past SPAN_DAYS"
    monkeypatch.setenv("BARS_VENDOR_CHECK_TARGET", WINDOW)
    v["reads"].clear()
    with caplog.at_level("WARNING"):
        vc.run(NIGHT + 1, clock=lambda: AT, splits=lambda f: set())
    assert list(dict.fromkeys(r[0] for r in v["reads"]))[:2] == ["LOGD", "WIN"], "the target before the rest"
    said = [r.getMessage() for r in caplog.records if " target " in r.getMessage()]
    assert said == [f"[vendor-check] (dry) target {WINDOW}: 2 tickers (1 from the window's series, 1 from the derive "
                    "backfill's log, 0 from the rule's own log), 2 left, over 400 days",
                    f"[vendor-check] (dry) target {WINDOW}: 2 of 2 tickers done, 0 left"]
    named = [r.getMessage() for r in caplog.records if "02-13 10:00" in r.getMessage()]
    assert {m.split()[2] for m in named} == {"LOGD", "WIN"}, "only the target reads 02-13"
    assert vc.status()["target"] == {"id": WINDOW, "tickers": 2, "done": {"dry": 2}}
    v["reads"].clear()
    vc.run(NIGHT + 2, clock=lambda: AT, splits=lambda f: set())
    assert vc._target_left(vc._target(vc._open(NIGHT + 2))) == set(), "done in dry: not again in dry"
    monkeypatch.setenv("BARS_VENDOR_CHECK", "1")
    st = vc._open(NIGHT + 3)
    assert vc._target_left(vc._target(st)) == {"LOGD", "WIN"}, "turned on: the target again, once"
    vc.run(NIGHT + 3, clock=lambda: AT, splits=lambda f: set())
    assert stored(s, "WIN", "5")[at(F13, 10, 0)][4] != 99999 and stored(s, "AAA", "5")[at(F13, 10, 0)][4] == 99999


def test_the_target_names_the_tickers_of_the_rules_own_log(sq, monkeypatch, tmp_path):
    """(2026-12-18) The hook's writes are logged now (`bars_fetch.DERIVE_HOOK_LOG`): their tickers are named, not only
    guessed from the revs' window (which stays, for the writes made before the log)."""
    for sym in ("XYZ", "WIN"):
        put(sq, sym, DAY)
    meta("XYZ", 1)
    meta("WIN", ms("2026-12-11T02:00Z"))
    (tmp_path / "bars_derive_hook_log.jsonl").write_text(
        json.dumps(["HOOKD", "15", ts(10, 0), None, [1, 1, 1, 1, 1]]) + "\n", encoding="utf-8")
    monkeypatch.setenv("BARS_VENDOR_CHECK_TARGET", WINDOW)
    t = vc._target(vc._open(NIGHT))
    assert t["tickers"] == ["HOOKD", "WIN"] and (t["window"], t["log"], t["hook"]) == (1, 0, 1)


@pytest.mark.parametrize("spec", ["yesterday", "2026-12-11T06:00Z..2026-12-10T23:00Z"])
def test_a_target_that_cannot_be_read_is_said_and_nothing_is_targeted(sq, monkeypatch, caplog, spec):
    put(sq, "XYZ", DAY)
    monkeypatch.setenv("BARS_VENDOR_CHECK_TARGET", spec)
    with caplog.at_level("WARNING"):
        assert vc._target(vc._open(NIGHT)) is None
    assert any("BARS_VENDOR_CHECK_TARGET is not" in r.getMessage() for r in caplog.records)


def test_undo_by_the_switch(sq, monkeypatch):
    s, _v = sq
    put(sq, "XYZ", DAY)
    r = stored(s, "XYZ", "5")[ts(10, 0)]
    s.put_bars("XYZ", "5", [{"t": ts(10, 0), **dict(zip("ohlcv", r)), "v": 5}])
    run()
    assert stored(s, "XYZ", "5")[ts(10, 0)][4] == r[4]
    monkeypatch.setenv("BARS_VENDOR_CHECK", "undo")
    assert vc.due(AT) is not None
    out = vc.run(NIGHT, clock=lambda: AT, splits=lambda f: set())
    assert out["undo"]["restored"] == 1 and stored(s, "XYZ", "5")[ts(10, 0)][4] == 5 and vc.due(AT) is None


# ---- the derive regrade ----------------------------------------------------------------------------------------------

def logged(tmp_path, rows):
    with open(tmp_path / "bars_derive_backfill_log.jsonl", "a", encoding="utf-8") as f:
        for r in rows:
            f.write(json.dumps(r) + "\n")


@pytest.fixture
def regrade_case(sq, tmp_path, monkeypatch):
    """XYZ's 15m as the backfill left five of its rows, and the log of what it wrote."""
    s, v = sq
    put(sq, "XYZ", DAY)
    right = {k: stored(s, "XYZ", "15")[k] for k in (ts(10, 0), ts(10, 15), ts(10, 30), ts(10, 45), ts(11, 0))}
    o, _h, l, c, vol = right[ts(10, 0)]
    widened = (o, round(_h + 0.9, 4), l, c, vol)                   # a stray print in the base
    o1, _h1, l1, c1, vol1 = right[ts(11, 0)]
    narrowed = (o1, max(o1, c1), l1, c1, vol1)                       # (Massive's longer high: a pinned print, ours kept)
    wrong = tuple(x + 0.5 for x in right[ts(10, 30)][:4]) + (right[ts(10, 30)][4],)
    other = tuple(x + 0.7 for x in right[ts(10, 30)][:4]) + (right[ts(10, 30)][4],)
    rows = [
        ["XYZ", "15", ts(10, 0), right[ts(10, 0)], widened],          # degraded: a stray high, same open and close
        ["XYZ", "15", ts(10, 15), wrong, right[ts(10, 15)]],          # fixed
        ["XYZ", "15", ts(10, 30), wrong, other],                      # both wrong
        ["XYZ", "15", ts(10, 45), right[ts(10, 45)], other],          # degraded, but written since
        ["XYZ", "15", ts(11, 0), right[ts(11, 0)], narrowed],         # a shorter high on the same open and close: kept
    ]
    for _sym, tf, t, _old, new in rows:
        s.put_bars("XYZ", tf, [{"t": t, **dict(zip("ohlcv", new))}])
    s.put_bars("XYZ", "15", [{"t": ts(10, 45), **dict(zip("ohlcv", right[ts(10, 45)]))}])   # written since
    logged(tmp_path, [[r[0], r[1], r[2], list(r[3]), list(r[4])] for r in rows])
    monkeypatch.setenv("BARS_VENDOR_CHECK", "dry")
    return s, right, widened


def test_the_regrade_is_off_by_default(regrade_case, monkeypatch):
    s, _right, _n = regrade_case
    monkeypatch.delenv("BARS_DERIVE_REGRADE", raising=False)
    was = everything(s)
    run()
    assert everything(s) == was and rg._load() == {}


def test_the_regrade_puts_back_only_what_the_backfill_made_worse(regrade_case, monkeypatch, caplog):
    s, right, widened = regrade_case
    assert keys(vc.check("XYZ", END, [0])) == {"15": [ts(10, 0), ts(10, 30)]}, \
        "the check judges the same rows: the regrade puts back the row as it was where only the backfill made it wrong"
    monkeypatch.setenv("BARS_DERIVE_REGRADE", "dry")
    was = everything(s)
    with caplog.at_level("WARNING"):
        run()
    assert everything(s) == was
    st = rg._load()
    assert {k: v for k, v in st["counts"].items() if v} == {
        "tickers": 1, "rows": 5, "degraded": 2, "kept_right": 2, "both_wrong": 1, "moved": 1}
    assert st["done"] and st["per_tf"]["15"] == {"degraded": 2, "both_wrong": 1, "kept_right": 2}
    line = [r.getMessage() for r in caplog.records if r.getMessage().startswith("[derive-regrade] (dry)")]
    assert len(line) == 1 and json.loads(line[0].split(" ", 2)[2])["degraded"][0]["et"] == "2026-12-10 10:00"
    monkeypatch.setenv("BARS_DERIVE_REGRADE", "1")
    run_on = vc.run(NIGHT + 1, clock=lambda: AT, splits=lambda f: set())
    assert run_on["ended"] == "done"
    assert stored(s, "XYZ", "15")[ts(10, 0)] == right[ts(10, 0)], "the degraded row is put back"
    assert rg._load()["counts"]["put_back"] == 1
    assert bars_sqlite._conn().execute("SELECT ticker, tf, ts, undone FROM derive_regrade_log").fetchall() == [
        ("XYZ", "15", ts(10, 0), None)]
    monkeypatch.setenv("BARS_DERIVE_REGRADE", "undo")
    vc.run(NIGHT + 2, clock=lambda: AT, splits=lambda f: set())
    assert stored(s, "XYZ", "15")[ts(10, 0)] == widened, "undo: as the backfill left it"


def test_the_regrade_resumes_where_the_clock_stopped_it(regrade_case, monkeypatch, tmp_path):
    s, right, _n = regrade_case
    logged(tmp_path, [["ZZZ", "15", ts(10, 0), list(right[ts(10, 0)]), list(right[ts(10, 0)])]])
    monkeypatch.setenv("BARS_DERIVE_REGRADE", "1")
    calls = iter([AT, datetime(2026, 12, 11, 5, 0, tzinfo=ET)] + [AT] * 50)
    rg.run(NIGHT, clock=lambda: next(calls))
    st = rg._load()
    assert not st["done"] and st["counts"]["tickers"] == 1 and st["offset"] > 0
    rg.run(NIGHT + 1, clock=lambda: AT)
    st = rg._load()
    assert st["done"] and st["counts"]["tickers"] == 2 and st["counts"]["put_back"] == 1


def test_the_regrade_reads_the_rules_own_log_and_is_never_done_with_it(regrade_case, monkeypatch, tmp_path):
    """(2026-12-18) The same rows written by the hook (`bars_fetch.DERIVE_HOOK_LOG`) are judged the same way, from
    their own offset, after the backfill's log is done; a line appended later is read on a later night."""
    s, _right, _n = regrade_case
    os.replace(tmp_path / "bars_derive_backfill_log.jsonl", tmp_path / "bars_derive_hook_log.jsonl")
    monkeypatch.setenv("BARS_DERIVE_REGRADE", "dry")
    was = everything(s)
    rg.run(NIGHT, clock=lambda: AT)
    st = rg._load()
    assert everything(s) == was
    assert {k: v for k, v in st["counts"].items() if v} == {
        "tickers": 1, "rows": 5, "degraded": 2, "kept_right": 2, "both_wrong": 1, "moved": 1}
    assert st["done"] and st["offset"] == 0 and st["hook_offset"] > 0
    assert rg.run(NIGHT + 1, clock=lambda: AT) == {"mode": "dry", "done": True}, "nothing appended: nothing to read"
    with open(tmp_path / "bars_derive_hook_log.jsonl", "a", encoding="utf-8") as f:
        f.write(json.dumps(["ZZZ", "15", ts(10, 0), None, [1, 1, 1, 1, 1]]) + "\n")
    rg.run(NIGHT + 2, clock=lambda: AT)
    st = rg._load()
    assert st["counts"]["tickers"] == 2 and st["counts"]["insert"] == 1


def test_the_log_is_read_a_ticker_at_a_time(tmp_path):
    p = tmp_path / "log.jsonl"
    p.write_text("".join(json.dumps(r) + "\n" for r in (
        ["AAA", "15", 1, [1] * 5, [2] * 5], ["AAA", "30", 2, None, [2] * 5], ["BBB", "60", 3, [1] * 5, [1] * 5])) +
        "not json\n", encoding="utf-8")
    got = list(rg.groups(str(p)))
    assert [(g[0], [r[:2] for r in g[1]]) for g in got] == [("AAA", [("15", 1), ("30", 2)]), ("BBB", [("60", 3)])]
    assert [g[0] for g in rg.groups(str(p), got[0][2])] == ["BBB"]


def test_a_line_still_being_appended_is_left_for_a_later_read(tmp_path):
    """The hook appends to its log while the regrade reads it: a last line with no newline yet is not consumed."""
    p = tmp_path / "log.jsonl"
    whole = json.dumps(["AAA", "15", 1, [1] * 5, [2] * 5]) + "\n"
    p.write_bytes((whole + json.dumps(["AAA", "15", 2, [1] * 5, [2] * 5])[:20]).encode("utf-8"))
    got = list(rg.groups(str(p)))
    assert [(g[0], [r[:2] for r in g[1]], g[2]) for g in got] == [("AAA", [("15", 1)], len(whole))]
