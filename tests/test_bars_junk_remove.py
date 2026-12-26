"""The fallback vendor's odd-lot bars removed (2026-12-19): BARS_JUNK_REMOVE (bars-api) / BARS_JUNK_REMOVE_WORKER.
A row is removed ONLY where Massive (proven complete) holds no bar in its bucket, it is keyed before the tier's cutoff,
Massive holds bars on both sides of it that day, the day's stored bars agree with Massive, and its volume is 0 / 1, or
the day's tape (with prints on both sides) shows no price-setting print in its bucket, or a price that never traded that
day. A failed or unclear read changes nothing; a renamed ticker is skipped; dry writes nothing; every removal is
undo-logged and `undo` puts it back; deletes go in bounded batches; the deadline and the per-ticker cap stop it between
days and it resumes there; the leader only. A real bars.db, a stubbed vendor. Every scene runs on an EDT day and an EST
day. Prices synthetic (the shape of the 12-19 finding: LLDR 60m 10-05 12:30 c 40.45 v 1 from odd lots; BRAZ 5m 09-16
09:45 c 32.3851, never traded)."""
import inspect
import os
from datetime import date, datetime
from zoneinfo import ZoneInfo

import pytest

from api.services import bars_api_roles, bars_live_store as bls, bars_night_fill as nf, bars_sqlite as bs
from api.services import bars_junk_remove as jr, bars_vendor_check as vc, ffseed
from api.services.vendor_minutes import RepairUnproven
from tests.test_bars_night_fill import AT, NIGHT, env, everything  # noqa: F401 -- fixture

ET = ZoneInfo("America/New_York")
EDT, EST = (2026, 10, 5), (2026, 11, 16)       # a Monday on each side of the clock change, both before the cutoff
POST = (2026, 12, 11)                          # after #4511's deploys: never judged


def ts(h, m, day, s=0):
    return int(datetime(*day, h, m, s, tzinfo=ET).timestamp())


class Scene:
    """THN on `day`: Massive holds 09:30, 09:35, 11:00, 11:05, 13:00 (stored too); four 5m rows it does not (VOL, ODD,
    OFF, KEPT), one after the cutoff; a 15m and a 60m junk row beside the 15m / 60m Massive's 5m make."""

    def __init__(self, day):
        self.day = day
        self.held = {ts(9, 30, day): (40.0, 40.2, 39.9, 40.1, 500), ts(9, 35, day): (40.1, 40.6, 40.0, 40.5, 300),
                     ts(11, 0, day): (40.2, 40.3, 40.2, 40.3, 200), ts(11, 5, day): (40.3, 40.3, 40.2, 40.2, 200),
                     ts(13, 0, day): (40.2, 40.2, 40.1, 40.1, 200)}
        self.vol = (ts(10, 30, day), (40.59, 40.59, 40.59, 40.59, 0))
        self.odd = (ts(10, 35, day), (40.2, 40.2, 40.2, 40.2, 4))
        self.off = (ts(10, 40, day), (41.5, 41.5, 41.5, 41.5, 100))
        self.kept = (ts(10, 45, day), (40.1, 40.1, 40.1, 40.1, 150))
        self.late = (ts(10, 30, POST), (40.0, 40.0, 40.0, 40.0, 0))
        self.h15_held = (ts(9, 30, day), (40.0, 40.6, 39.9, 40.5, 800))
        self.h15_junk = (ts(10, 15, day), (40.3, 40.3, 40.3, 40.3, 0))
        self.h60_held = (ts(9, 30, day), (40.0, 40.6, 39.9, 40.5, 800))
        self.h60_junk = (ts(11, 30, day), (40.45, 40.45, 40.45, 40.45, 1))
        self.tape = [p(ts(9, 30, day, 1), 39.9), p(ts(9, 36, day), 40.6), p(ts(10, 36, day), 40.2, False),
                     p(ts(10, 41, day), 40.3), p(ts(10, 46, day), 40.1), p(ts(11, 1, day), 40.3)]
        self.junk_5 = [self.vol, self.odd, self.off]


def p(t, px, sets=True, size=100.0, counts=True):
    """A print as `read_tape` gives it: (ts, price, sets_price, size, counts_volume)."""
    return (t, px, sets, size, counts)


def raw(sym, tf, rows):
    c = bs._conn()
    with bs._WRITE_LOCK:
        c.executemany("INSERT OR REPLACE INTO ohlcv(ticker,tf,ts,o,h,l,c,v) VALUES(?,?,?,?,?,?,?,?)",
                      [(sym, tf, t, *r) for t, r in rows.items()])
        lo = min(rows)
        bs.bump_series_revs(c, [(sym, tf)], history={(sym, tf): lo}, changed_from={(sym, tf): lo})
        c.commit()
        bs._committed(c)


def held(sym, tf):
    return {int(r[0]): tuple(r[1:6]) for r in bs._conn().execute(
        "SELECT ts, o, h, l, c, v FROM ohlcv WHERE ticker=? AND tf=? ORDER BY ts", (sym, tf))}


def vbar(t, r):
    return {"t": t, "o": r[0], "h": r[1], "l": r[2], "c": r[3], "v": r[4]}


@pytest.fixture(params=[EDT, EST], ids=["edt", "est"])
def junk(env, monkeypatch, request):
    S = Scene(request.param)
    for k, val in (("BARS_NIGHT_FILL", "0"), ("BARS_SPLIT_AUTO", "0"), ("BARS_VENDOR_CHECK", "0"),
                   ("BARS_OWN_WICKS", "0"), ("BARS_REGRAIN", "0"), (jr.ENV, "1"), (jr.WORKER_ENV, "1")):
        monkeypatch.setenv(k, val)
    monkeypatch.setattr(vc, "REST", 0.0)
    monkeypatch.setattr(jr, "PAUSE_S", 0.0)
    monkeypatch.setattr(jr, "first_order", lambda: [])        # ticker order here; the usage order has its own test
    v = {"5": {}, "1": {}, "calls": [], "fail": set(), "tape": {}, "tapes": [], "events": {}, "daily": {},
         "dailies": [], "S": S}

    def read(sym, lo, hi, minutes=5, take=None):
        if take is not None:
            take()
        v["calls"].append((sym, minutes))
        if sym in v["fail"]:
            raise RepairUnproven(f"{sym}: status 'ERROR'")
        return [dict(b) for b in v[str(minutes)].get(sym, []) if lo <= b["t"] < hi]

    def tape(sym, lo, hi, take):
        take()
        v["tapes"].append((sym, lo))
        got = v["tape"].get(sym)
        if isinstance(got, Exception):
            raise got
        return [x for x in (got or []) if lo <= x[0] < hi]

    def events(sym, take):
        take()
        got = v["events"].get(sym, [])
        if isinstance(got, Exception):
            raise got
        return got
    def daily(sym, lo, hi, take):
        take()
        v["dailies"].append(sym)
        got = v["daily"].get(sym, {})
        if isinstance(got, Exception):
            raise got
        return got
    monkeypatch.setattr(jr, "read_daily", daily)
    monkeypatch.setattr(nf, "read_proven", read)
    monkeypatch.setattr(jr, "read_tape", tape)
    monkeypatch.setattr(jr, "ticker_events", events)
    raw("THN", "5", {**S.held, **dict([*S.junk_5, S.kept, S.late])})
    raw("THN", "15", dict([S.h15_held, S.h15_junk]))
    raw("THN", "60", dict([S.h60_held, S.h60_junk]))
    v["5"]["THN"] = [vbar(t, r) for t, r in S.held.items()]
    v["tape"]["THN"] = S.tape
    return v


def run(v, night=NIGHT, tier="bars-api", **kw):
    return jr.run(night, tier=tier, clock=lambda: AT, splits=kw.pop("splits", set()), **kw)


# ── 1. what it removes, and what it leaves ──────────────────────────────────────────────────────────────────────────

def test_it_removes_only_the_bars_massive_never_printed_before_the_cutoff(junk):
    S = junk["S"]
    out = run(junk)
    five = held("THN", "5")
    assert set(five) == {*S.held, S.kept[0], S.late[0]}, "removed: VOL, ODD, OFF; kept: Massive's, the printed, the late"
    assert {t: five[t] for t in S.held} == S.held, "a bar Massive holds is never touched"
    assert held("THN", "15") == dict([S.h15_held]), "the 15m junk goes, the 15m Massive's 5m make stays"
    assert held("THN", "60") == dict([S.h60_held]), "the junk hour goes, the hour Massive's 5m make stays"
    t = out["tonight"]
    assert (t["vol"], t["unprinted"], t["off_range"], t["printed"], t["removed"]) == (3, 1, 1, 1, 5)
    assert junk["tapes"] == [("THN", ts(0, 0, S.day))], "the tape is read once, over the date a row needed it"
    assert junk["dailies"] == [], "every row bracketed: no daily read"


def test_a_bucket_inside_a_gap_of_massives_own_is_never_judged(junk):
    """An outage: Massive holds nothing within COVER after the bucket; the fallback's bar may be the real one there."""
    S = junk["S"]
    junk["5"]["THN"] = [vbar(t, r) for t, r in S.held.items() if t < ts(11, 0, S.day)]       # nothing from 11:00 on
    before = everything(bs)
    out = run(junk)
    assert everything(bs) == before, "every junk row here lies inside Massive's own gap: none is judged"
    assert out["tonight"]["incomplete"] >= 6 and out["tonight"]["removed"] == 0, "and no daily bar proves the day"
    assert junk["dailies"] == ["THN"]


def test_a_tape_with_no_prints_after_the_bucket_settles_nothing(junk):
    S = junk["S"]
    junk["tape"]["THN"] = [x for x in S.tape if x[0] < ts(10, 36, S.day)] + [p(ts(10, 41, S.day), 40.3)]
    out = run(junk)
    five = held("THN", "5")
    assert S.off[0] in five and S.kept[0] in five, "a tape reason needs prints on both sides within COVER"
    assert S.odd[0] not in five and S.vol[0] not in five
    assert out["tonight"]["tape_uncovered"] == 2


def test_a_day_whose_shared_bars_disagree_with_massive_is_left_whole(junk):
    """The series agrees overall (9 in 10), but this day's shared bars are another issuer's (a reused symbol)."""
    S = junk["S"]
    bs.delete_rows("THN", "15", list(held("THN", "15")))
    bs.delete_rows("THN", "60", list(held("THN", "60")))
    other = (2026, 9, 28) if S.day == EDT else (2026, 11, 9)
    hole = ts(12, 0, other)
    good = {ts(9, 30, other) + i * 300: (50.0, 50.1, 49.9, 50.0, 500) for i in range(60)}
    good.pop(hole)
    raw("THN", "5", {**good, hole: (50.0, 50.0, 50.0, 50.0, 0)})
    junk["5"]["THN"] = ([dict(vbar(t, r), c=round(r[3] * 1.1, 4)) for t, r in S.held.items()]   # today: 10% off
                        + [vbar(t, r) for t, r in good.items()])
    out = run(junk)
    assert S.vol[0] in held("THN", "5") and out["tonight"]["day_basis"] >= 3
    assert hole not in held("THN", "5"), "the agreeing day is judged"


def test_a_ticker_renamed_after_its_first_stored_row_is_never_judged(junk):
    junk["events"]["THN"] = ["2019-03-01", "2026-12-01"]
    before = everything(bs)
    out = run(junk)
    assert everything(bs) == before and out["tonight"]["renamed"] == 1 and junk["calls"] == []


def test_a_rename_or_listing_before_its_first_stored_row_does_not_stop_it(junk):
    junk["events"]["THN"] = ["2019-03-01"]
    assert run(junk)["tonight"]["removed"] == 5
    jr.undo(None)
    os.remove(jr._path(jr.STATE_FILE))                                  # a new pass
    junk["events"]["THN"] = ["2026-09-01"]                              # a new listing in the span, before its rows
    assert run(junk, night=NIGHT + 1)["tonight"]["removed"] == 5


def test_the_undo_puts_back_exactly_what_was_removed(junk):
    before = everything(bs)
    rev = bs.series_meta("THN", "5")["history_rev"]
    run(junk)
    assert everything(bs) != before and bs.series_meta("THN", "5")["history_rev"] > rev
    got = jr.undo(NIGHT)
    assert (got["restored"], got["kept"], got["skipped"]) == (5, 0, []) and everything(bs) == before
    assert jr.undo(NIGHT)["restored"] == 0, "once"


def test_the_undo_keeps_a_bar_written_there_since_and_says_so(junk):
    S = junk["S"]
    run(junk)
    raw("THN", "5", {S.vol[0]: (40.6, 40.7, 40.5, 40.6, 900)})
    got = jr.undo(None, ("THN",))
    assert (got["restored"], got["kept"], got["skipped"]) == (4, 1, [["THN", "5", S.vol[0]]])
    assert held("THN", "5")[S.vol[0]] == (40.6, 40.7, 40.5, 40.6, 900)
    left = bs._conn().execute("SELECT ts FROM junk_remove_undo WHERE undone IS NULL").fetchall()
    assert left == [(S.vol[0],)], "only the restored rows are marked undone"


def test_a_removal_is_seen_by_every_process_not_only_this_one(junk):
    rev = bs.series_meta("THN", "60")["rev"]
    bs.start_write_tracking()
    try:
        run(junk)
    finally:
        moved = bs.stop_write_tracking()
    assert ("THN", "60") in moved and ("THN", "5") in moved
    assert bs.series_meta("THN", "60")["rev"] > rev


def test_dry_reads_and_counts_and_writes_nothing(junk, monkeypatch):
    monkeypatch.setenv(jr.ENV, "dry")
    before = everything(bs)
    out = run(junk)
    assert everything(bs) == before and junk["calls"]
    assert out["tonight"]["rows"] == 5 and out["tonight"]["removed"] == 0
    assert jr.undo(None)["restored"] == 0, "nothing logged"


# ── 1b. the complete day: Massive's daily volume proves the tape is the whole day ─────────────────────────────────

def quiet(junk, daily_v=None, late=True):
    """QUI on the scene's day: Massive holds 09:30 and 15:00 only (stored too); two junk rows in the 3-hour quiet
    between, outside any bracket: 12:00 volume 0, 12:30 an odd lot's price. The tape: 100 at 09:30, the odd lot at
    12:31, 100 at 15:00, and (late) 50 at 20:30 ET, outside 04:00-20:00 but inside the daily bar's date."""
    S = junk["S"]
    d = S.day
    held = {ts(9, 30, d): (20.0, 20.1, 19.9, 20.0, 100), ts(15, 0, d): (20.1, 20.1, 20.0, 20.0, 100)}
    zero, odd = (ts(12, 0, d), (20.05, 20.05, 20.05, 20.05, 0)), (ts(12, 30, d), (20.2, 20.2, 20.2, 20.2, 3))
    raw("QUI", "5", {**held, **dict([zero, odd])})
    junk["5"]["QUI"] = [vbar(t, r) for t, r in held.items()]
    tape = [p(ts(9, 30, d, 5), 20.0), p(ts(12, 31, d), 20.2, False, 3.0), p(ts(15, 0, d, 5), 20.0)]
    if late:
        tape.append(p(ts(20, 30, d), 20.0, True, 50.0))
    junk["tape"]["QUI"] = tape
    junk["daily"]["QUI"] = {jr._day(ts(12, 0, d)): 253.0 if daily_v is None else daily_v}
    return zero, odd


def test_a_complete_day_removes_junk_inside_hours_of_massives_silence(junk):
    zero, odd = quiet(junk)
    out = run(junk, symbols=["QUI"])
    assert zero[0] not in held("QUI", "5") and odd[0] not in held("QUI", "5")
    t = out["tonight"]
    assert (t["complete"], t["vol"], t["unprinted"], t["removed"]) == (2, 1, 1, 2)
    assert len(held("QUI", "5")) == 2, "Massive's own bars stay"


def test_a_day_whose_tape_does_not_add_up_to_the_daily_keeps_the_row(junk):
    zero, odd = quiet(junk, daily_v=400.0)
    before = everything(bs)
    out = run(junk, symbols=["QUI"])
    assert everything(bs) == before and out["tonight"]["incomplete"] == 2


def test_a_day_with_no_daily_bar_keeps_the_row(junk):
    """N22: no daily bar means nothing proves the day whole, so a row in Massive's silence is never deleted. The rows
    are asserted FIRST and one by one: the guard is what keeps a real bar, so its kill must be this assertion."""
    zero, odd = quiet(junk)
    junk["daily"]["QUI"] = {}
    before = everything(bs)
    out = run(junk, symbols=["QUI"])
    assert junk["dailies"] == ["QUI"], "the daily was asked (and held no bar of the day)"
    five = held("QUI", "5")
    assert zero[0] in five, "the zero-volume row stays: no daily bar proves the day"
    assert odd[0] in five, "the odd-lot row stays: no daily bar proves the day"
    assert everything(bs) == before
    assert out["tonight"]["incomplete"] == 2 and out["tonight"]["removed"] == 0


def test_a_daily_read_that_fails_keeps_the_row_and_the_ticker_is_asked_again(junk):
    quiet(junk)
    junk["daily"]["QUI"] = jr.Unclear("QUI: daily bars status 'ERROR'")
    before = everything(bs)
    out = run(junk, symbols=["QUI"])
    assert everything(bs) == before and out["tonight"]["failed"] == 1


def test_the_tape_is_read_over_the_daily_bars_whole_date(junk):
    """The daily counts the 20:30 print: a tape of 04:00-20:00 would come up 50 short and prove nothing."""
    zero, _odd = quiet(junk)
    run(junk, symbols=["QUI"])
    assert zero[0] not in held("QUI", "5")
    lo = [x for x in junk["tapes"] if x[0] == "QUI"][0][1]
    assert lo == int(datetime(*junk["S"].day, tzinfo=ET).timestamp()), "from 00:00 ET"


def test_a_zero_volume_row_over_a_real_print_massives_bars_leave_out_is_removed_the_a_2026_08_25_1800_shape(junk):
    """A 60m 2026-08-25 18:00: a volume-0 row whose price MOVED (o 155.50, c 155.99) over a real 261,899-share print
    Massive's bars leave out. The row carries no trade; Massive's bars are the convention: it goes."""
    d = junk["S"].day
    quiet(junk, daily_v=553.0)
    moved = (ts(13, 0, d), (20.0, 20.08, 20.0, 20.08, 0))
    raw("QUI", "5", dict([moved]))
    junk["tape"]["QUI"].append(p(ts(13, 1, d), 20.07, True, 300.0))
    out = run(junk, symbols=["QUI"])
    assert moved[0] not in held("QUI", "5"), "a volume-0 row is no trade bar, whatever prints its bucket holds"
    assert out["tonight"]["vol"] == 2 and out["tonight"]["fill"] == 0, "the tape path, not the fill path: it moved"


def test_complete_sums_the_volume_eligible_prints_against_the_daily():
    tape = [p(1, 1.0, True, 100.0), p(2, 1.0, False, 0.952), p(3, 1.0, False, 400.0, False)]
    assert jr.complete(tape, 100.952) and jr.complete(tape, 101.9)
    assert not jr.complete(tape, 102.0) and not jr.complete(tape, 500.952), "an ineligible print does not count"
    assert not jr.complete([], 0.0) and not jr.complete(tape, None) and not jr.complete(None, 100.952)
    big = [p(1, 1.0, True, 1_000_000.0)]
    assert jr.complete(big, 1_000_090.0) and not jr.complete(big, 1_000_200.0)


def test_read_daily_keys_each_day_and_refuses_a_body_not_ok_or_paged():
    t = int(datetime(*EDT, tzinfo=ET).timestamp()) * 1000
    ok = {"status": "OK", "results": [{"t": t, "v": 759.952}]}
    assert jr.read_daily("THN", 0, 86400 * 30, lambda: None, get=_Client([ok])) == {jr._day(t // 1000): 759.952}
    for bad in ({"status": "ERROR"}, dict(ok, next_url="/n"), {"status": "OK", "results": [{"t": t}]}):
        with pytest.raises(jr.Unclear):
            jr.read_daily("THN", 0, 86400 * 30, lambda: None, get=_Client([bad]))


# ── 2. nothing is concluded from a read that proves nothing ─────────────────────────────────────────────────────────

def test_a_failed_vendor_read_changes_nothing(junk):
    junk["fail"].add("THN")
    before = everything(bs)
    out = run(junk)
    assert everything(bs) == before and out["tonight"]["failed"] == 1 and out["ended"].startswith("unfinished")


def test_a_failed_events_read_changes_nothing(junk):
    junk["events"]["THN"] = jr.Unclear("THN: ticker events HTTPError")
    before = everything(bs)
    out = run(junk)
    assert everything(bs) == before and out["tonight"]["failed"] == 1


def test_a_failed_tape_read_leaves_the_whole_ticker_even_its_zero_volume_bars(junk):
    junk["tape"]["THN"] = jr.Unclear("THN: trades status 'ERROR'")
    before = everything(bs)
    out = run(junk)
    assert everything(bs) == before and out["tonight"]["failed"] == 1


def test_an_empty_vendor_answer_proves_no_bucket_empty(junk):
    junk["5"]["THN"] = []
    before = everything(bs)
    out = run(junk)
    assert everything(bs) == before and out["tonight"]["no_answer"] == 1 and junk["tapes"] == []


def test_an_empty_tape_day_is_unclear_and_keeps_every_row_it_would_judge(junk):
    S = junk["S"]
    junk["tape"]["THN"] = []
    out = run(junk)
    assert set(held("THN", "5")) == {*S.held, S.odd[0], S.off[0], S.kept[0], S.late[0]}, "only volume 0 / 1 went"
    assert out["tonight"]["tape_empty"] == 3


class _Client:
    def __init__(self, pages, last=None):
        self.pages, self.last, self.asked = list(pages), last, []

    def __call__(self, path):
        self.asked.append(path)
        p = self.pages.pop(0) if self.pages else self.last
        if isinstance(p, Exception):
            raise p
        return p


def test_read_tape_refuses_a_page_not_ok_and_a_tape_past_its_page_cap():
    t = ts(10, 0, EDT) * 10**9
    ok = {"status": "OK", "results": [{"sip_timestamp": t, "price": 1.0, "conditions": [37]}]}
    assert jr.read_tape("THN", 0, 1, lambda: None, get=_Client([ok]))[0][2] is False
    with pytest.raises(jr.Unclear):
        jr.read_tape("THN", 0, 1, lambda: None, get=_Client([dict(ok, next_url="/n"), {"status": "ERROR"}]))
    c = _Client([], last=dict(ok, next_url="/n"))
    with pytest.raises(jr.Unclear):
        jr.read_tape("THN", 0, 1, lambda: None, get=c)
    assert len(c.asked) == jr.TAPE_PAGE_CAP


def test_ticker_events_reads_a_404_as_none_and_any_other_failure_as_unclear():
    import requests

    def http(code):
        r = requests.Response()
        r.status_code = code
        return requests.HTTPError(response=r)
    assert jr.ticker_events("THN", lambda: None, get=_Client([http(404)])) == []
    with pytest.raises(jr.Unclear):
        jr.ticker_events("THN", lambda: None, get=_Client([http(500)]))
    with pytest.raises(jr.Unclear):
        jr.ticker_events("THN", lambda: None, get=_Client([{"status": "ERROR"}]))
    got = jr.ticker_events("THN", lambda: None, get=_Client([{"status": "OK", "results": {"events": [
        {"type": "ticker_change", "date": "2026-11-01", "ticker_change": {"ticker": "THN"}}, {"type": "x", "date": "1"}]}}]))
    assert got == ["2026-11-01"]


def test_the_tape_classifies_an_odd_lot_as_setting_no_price():
    from api.services.trade_conditions import classify3
    got = jr.tape_rows([{"sip_timestamp": ts(10, 36, EDT) * 10**9, "price": 40.2, "conditions": [37]},
                        {"sip_timestamp": ts(10, 41, EDT) * 10**9, "price": 40.3, "size": 0, "decimal_size": 0.25},
                        {"sip_timestamp": ts(10, 42, EDT) * 10**9, "price": 40.3, "conditions": [14, 41]}], classify3)
    assert [x[2] for x in got] == [False, True, True]
    assert [x[3] for x in got] == [0.0, 0.25, 0.0], "a fractional print counts by its decimal size"


def test_a_split_ticker_and_a_ticker_that_is_not_thin_are_never_read(junk):
    S = junk["S"]
    raw("BIG", "60", {ts(9, 30, S.day): (100.0, 101.0, 99.0, 100.5, 50000)})
    raw("BIG", "5", {ts(9, 30, S.day): (100.0, 100.5, 99.5, 100.2, 9000), S.vol[0]: (100.1, 100.1, 100.1, 100.1, 0)})
    junk["5"]["BIG"] = [vbar(ts(9, 30, S.day), (100.0, 100.5, 99.5, 100.2, 9000))]
    assert jr.thin("BIG", *jr._span()) is False and jr.thin("THN", *jr._span()) is True
    out = run(junk, splits={"THN"})
    assert out["tonight"]["split"] == 1 and out["tonight"]["not_thin"] == 1 and junk["calls"] == []
    assert S.vol[0] in held("BIG", "5") and S.vol[0] in held("THN", "5")


# ── 3. bounded, resumable, leader-only ──────────────────────────────────────────────────────────────────────────────

def two_days(junk):
    """THN gets a second day (the Scene a week on) whose rows need its own tape."""
    S = junk["S"]
    S2 = Scene((S.day[0], S.day[1], S.day[2] + 7))
    raw("THN", "5", {**S2.held, **dict([*S2.junk_5, S2.kept])})
    junk["5"]["THN"] += [vbar(t, r) for t, r in S2.held.items()]
    junk["tape"]["THN"] = S.tape + S2.tape
    return S2


def test_the_tickers_own_cap_stops_between_days_and_it_resumes_there_next_night(junk, monkeypatch):
    S = junk["S"]
    S2 = two_days(junk)
    monkeypatch.setenv(f"{jr.ENV}_TICKER_CALLS", "3")                  # events + the 5m + one tape
    out = run(junk)
    assert S.vol[0] not in held("THN", "5") and S2.vol[0] in held("THN", "5"), "day 1 judged, day 2 whole"
    assert out["partial"] == {"THN": ts(4, 0, S2.day)} and out["tonight"]["partial"] == 1
    out = run(junk, night=NIGHT + 1)
    assert S2.vol[0] not in held("THN", "5") and S2.off[0] not in held("THN", "5") and out["partial"] == {}


def test_time_running_out_mid_ticker_stops_between_days(junk, monkeypatch):
    S = junk["S"]
    S2 = two_days(junk)
    now = [0.0]
    monkeypatch.setattr(jr, "_mono", lambda: now[0])
    real = jr.read_tape

    def slow(sym, lo, hi, take):
        got = real(sym, lo, hi, take)
        now[0] += 10_000.0                                              # the first tape eats the slice
        return got
    monkeypatch.setattr(jr, "read_tape", slow)
    out = run(junk)
    assert out["ended"] == "out of time" and out["partial"] == {"THN": ts(4, 0, S2.day)}
    assert S.vol[0] not in held("THN", "5") and S2.vol[0] in held("THN", "5")


def test_a_bars_api_slice_is_bounded_and_the_night_goes_on_in_the_next_loop(junk, monkeypatch):
    monkeypatch.setenv(f"{jr.ENV}_SLICE_S", "60")
    now = [0.0]
    monkeypatch.setattr(jr, "_mono", lambda: now[0])
    real = jr.read_tape

    def slow(sym, lo, hi, take):
        now[0] += 61.0
        return real(sym, lo, hi, take)
    monkeypatch.setattr(jr, "read_tape", slow)
    two_days(junk)
    assert run(junk)["ended"] == "out of time"
    assert jr.due(AT) == NIGHT, "the night's budget is not spent: the next loop runs the next slice"


def test_deletes_go_in_bounded_batches(junk, monkeypatch):
    monkeypatch.setattr(jr, "BATCH", 1)
    sizes = []
    real = bs.delete_rows_if_unchanged

    def spy(sym, tf, snap, before_commit=None):
        sizes.append(len(snap))
        return real(sym, tf, snap, before_commit=before_commit)
    monkeypatch.setattr(bs, "delete_rows_if_unchanged", spy)
    run(junk)
    assert sizes == [1, 1, 1, 1, 1]


def test_the_nights_vendor_calls_are_capped_and_the_pass_resumes(junk, monkeypatch):
    S = junk["S"]
    raw("ZZZ", "5", {**S.held, S.vol[0]: S.vol[1]})
    junk["5"]["ZZZ"] = [vbar(t, r) for t, r in S.held.items()]
    monkeypatch.setenv(f"{jr.ENV}_MAX_CALLS", "3")
    out = run(junk)
    assert out["ended"] == "tonight's vendor calls are spent" and S.vol[0] in held("ZZZ", "5")
    assert jr.due(AT) is None, "spent for the night"
    out = run(junk, night=NIGHT + 1)
    assert S.vol[0] not in held("ZZZ", "5") and out["done"]


def test_a_follower_never_runs_it(junk, monkeypatch):
    monkeypatch.setattr(bars_api_roles, "_role", "follower")
    before = everything(bs)
    with pytest.raises(bars_api_roles.LeaderOnly):
        run(junk)
    assert junk["calls"] == [] and everything(bs) == before


def test_off_makes_no_vendor_call(junk, monkeypatch):
    monkeypatch.setenv(jr.ENV, "0")
    monkeypatch.setenv(jr.WORKER_ENV, "0")
    assert jr.due(AT) is None
    assert jr.before_build(date(2026, 12, 10), now=AT, clock=lambda: AT) is None
    assert run(junk) == {"refused": f"{jr.ENV} is off"} and junk["calls"] == []


def test_the_worker_is_off_until_its_own_switch_is_set(junk, monkeypatch):
    monkeypatch.delenv(jr.WORKER_ENV)
    assert jr.mode("worker") == "off" and jr.mode() == "on"
    assert jr.before_build(date(2026, 12, 10), now=AT, clock=lambda: AT) is None and junk["calls"] == []


def test_each_tier_has_its_own_cutoff_after_its_own_deploy():
    assert jr.cutoff_ts("bars-api") < jr.cutoff_ts("worker")
    assert jr.cutoff_ts("bars-api") > int(datetime(2026, 12, 10, 5, 54, tzinfo=ZoneInfo("UTC")).timestamp())
    assert jr.cutoff_ts("worker") > int(datetime(2026, 12, 10, 12, 58, tzinfo=ZoneInfo("UTC")).timestamp())


def test_it_waits_for_the_vendor_check_and_stops_when_done(junk, monkeypatch):
    assert jr.due(AT) == NIGHT
    monkeypatch.setattr(vc, "due", lambda now: NIGHT)
    assert jr.due(AT) is None
    monkeypatch.setattr(vc, "due", lambda now: None)
    run(junk)
    assert jr.due(AT) is None, "done"


# ── 4. where it runs: both stores, one code path ────────────────────────────────────────────────────────────────────

def test_bars_api_runs_it_after_the_vendor_check():
    src = inspect.getsource(bls._settle_loop)
    assert src.index("_vcheck.run(") < src.index("_junk.due(") < src.index("_junk.run(")


def test_the_worker_runs_it_before_its_packs_are_built(junk, monkeypatch):
    src = inspect.getsource(ffseed._nightly)
    assert (src.index("intraday_precision_heal.before_build(asof)") < src.index("bars_junk_remove.before_build(asof)")
            < src.index("build_and_publish("))
    monkeypatch.setattr(nf, "split_names", lambda first: set())
    out = jr.before_build(date(2026, 12, 10), now=AT, clock=lambda: AT)
    assert out["tier"] == "worker" and out["tonight"]["removed"] == 5
    assert jr.before_build(date(2026, 12, 10), now=AT, clock=lambda: AT) is None, "once done"


# ── 5. proven by the row itself: the forward fill and the shifted copy (no tape, no coverage proof) ──────────────

def fills(junk, sym="FIL"):
    """`sym` on the scene's day: Massive holds 09:30 and 15:00 (stored too). Stored after 09:30: two forward fills
    (volume 0, flat at the previous close), then four look-alikes that are NOT fills."""
    d = junk["S"].day
    held = {ts(9, 30, d): (30.0, 30.2, 29.9, 30.1, 50), ts(15, 0, d): (30.2, 30.2, 30.1, 30.1, 400)}
    rows = {"fill1": (ts(12, 0, d), (30.1, 30.1, 30.1, 30.1, 0)), "fill2": (ts(12, 5, d), (30.1, 30.1, 30.1, 30.1, 0)),
            "v1": (ts(12, 10, d), (30.1, 30.1, 30.1, 30.1, 1)), "moved": (ts(12, 15, d), (30.1, 30.3, 30.1, 30.3, 0)),
            "other_px": (ts(12, 20, d), (30.5, 30.5, 30.5, 30.5, 0)), "v_real": (ts(12, 25, d), (30.5, 30.5, 30.5, 30.5, 200))}
    raw(sym, "5", {**held, **dict(rows.values())})
    junk["5"][sym] = [vbar(t, r) for t, r in held.items()]
    junk["tape"][sym] = []
    return rows


def test_a_forward_fill_goes_with_no_tape_and_no_proof_of_coverage(junk):
    rows = fills(junk)
    out = run(junk, symbols=["FIL"])
    five = held("FIL", "5")
    assert rows["fill1"][0] not in five and rows["fill2"][0] not in five, "volume 0, flat at the previous close"
    for k in ("v1", "moved", "other_px", "v_real"):
        assert rows[k][0] in five, f"{k}: not the fill signature, so the tape path (no daily bar here: kept)"
    assert out["tonight"]["fill"] == 2


def test_a_ticker_whose_junk_is_all_fills_reads_no_tape_and_no_daily(junk):
    rows = fills(junk, "FL2")
    bs.delete_rows("FL2", "5", [rows[k][0] for k in ("v1", "moved", "other_px", "v_real")])
    out = run(junk, symbols=["FL2"])
    assert out["tonight"]["fill"] == 2 and out["tonight"]["removed"] == 2
    assert [x for x in junk["tapes"] if x[0] == "FL2"] == [] and junk["dailies"] == []


@pytest.mark.parametrize("day,hours", [((2026, 10, 30), 4), ((2026, 11, 2), 5)], ids=["fri-before-dst-end-edt",
                                                                                    "mon-after-dst-end-est"])
def test_shifted_key_reads_the_utc_wall_time_as_et_on_both_sides_of_the_clock_change(day, hours):
    real = ts(9, 30, day)
    copy = int(datetime(*day, 9, 30, tzinfo=ZoneInfo("UTC")).timestamp())
    assert jr.shifted_key(copy) == real and real - copy == hours * 3600


def shifted(junk, day, sym="SHF"):
    """`sym` on `day`: Massive's 5m bars 09:30-09:40 (stored too, keyed right), and the FMP fallback's copies of them
    keyed with the ET wall time read as UTC (05:30 EDT / 04:30 EST): its prices rounded to cents, its volume ~3% apart."""
    real = {ts(9, 30, day) + i * 300: (20.0525 + i / 10, 20.1 + i / 10, 19.98 + i / 10, 20.0525 + i / 10, 50 + 4000 * i)
            for i in range(3)}
    copies = {int(datetime.fromtimestamp(t, ET).replace(tzinfo=ZoneInfo("UTC")).timestamp()):
              (round(r[0], 2), round(r[1], 2), round(r[2], 2), round(r[3], 2), round(r[4] * 1.03)) for t, r in real.items()}
    raw(sym, "5", {**real, **copies})
    junk["5"][sym] = [vbar(t, r) for t, r in real.items()]
    junk["tape"][sym] = []
    return real, copies


@pytest.mark.parametrize("day", [(2026, 10, 30), (2026, 11, 2)], ids=["fri-before-dst-end-edt",
                                                                     "mon-after-dst-end-est"])
def test_a_shifted_copy_goes_when_its_rightly_keyed_bar_is_stored_and_massive_holds_it(junk, day):
    real, copies = shifted(junk, day)
    out = run(junk, symbols=["SHF"])
    five = held("SHF", "5")
    assert not set(copies) & set(five), "every copy goes"
    assert set(real) <= set(five) and all(five[t] == r for t, r in real.items()), "the real bars stay, untouched"
    assert out["tonight"]["shifted"] == 3
    assert [x for x in junk["tapes"] if x[0] == "SHF"] == [] and junk["dailies"] == [], "no tape, no daily"


def test_a_shifted_copy_whose_rightly_keyed_bar_is_not_stored_is_kept(junk):
    day = (2026, 10, 30)
    real, copies = shifted(junk, day)
    first = min(real)
    bs.delete_rows("SHF", "5", [first])
    run(junk, symbols=["SHF"])
    five = held("SHF", "5")
    assert min(copies) in five, "the copy is the only trace of that bar here: the tape path decides (none: kept)"
    assert not (set(copies) - {min(copies)}) & set(five)


def test_a_row_that_only_resembles_massives_bar_at_another_hour_is_kept(junk):
    """An EST date's copy is +5 h: a row matching Massive's bar +4 h on that date is not the bug's shape."""
    day = (2026, 11, 2)
    real = {ts(9, 30, day): (20.05, 20.1, 19.98, 20.05, 4000), ts(9, 35, day): (20.05, 20.05, 20.0, 20.0, 50)}
    near = {ts(5, 30, day): (20.05, 20.1, 19.98, 20.05, 4000)}           # +4 h, not +5 h
    raw("SH4", "5", {**real, **near})
    junk["5"]["SH4"] = [vbar(t, r) for t, r in real.items()]
    junk["tape"]["SH4"] = []
    out = run(junk, symbols=["SH4"])
    assert out["tonight"]["not_thin"] == 0, "judged"
    assert ts(5, 30, day) in held("SH4", "5") and out["tonight"]["shifted"] == 0


def test_is_shifted_holds_the_copy_to_massives_bar_within_its_tolerances():
    bar = {"o": 116.015, "h": 116.16, "l": 115.88, "c": 116.1, "v": 9522}
    assert jr.is_shifted((116.01, 116.15, 115.88, 116.1, 9992), bar), "A 2026-05-05 06:45 vs Massive 10:45"
    assert not jr.is_shifted((116.01, 116.15, 115.88, 116.13, 9992), bar), "a close 3 cents off"
    assert not jr.is_shifted((116.01, 116.15, 115.88, 116.1, 12000), bar), "volume 26% off"
    assert not jr.is_shifted((116.01, 116.15, 115.88, 116.1, 9992), dict(bar, v=0)), "Massive's bar of nothing"


def test_is_fill_needs_volume_exactly_zero_a_flat_bar_and_the_previous_close():
    prev = (1.0, 1.2, 0.9, 1.1, 500)
    assert jr.is_fill((1.1, 1.1, 1.1, 1.1, 0), prev)
    assert not jr.is_fill((1.1, 1.1, 1.1, 1.1, 1), prev) and not jr.is_fill((1.1, 1.1, 1.1, 1.1, 0.5), prev)
    assert not jr.is_fill((1.1, 1.2, 1.1, 1.1, 0), prev) and not jr.is_fill((1.2, 1.2, 1.2, 1.2, 0), prev)
    assert not jr.is_fill((1.1, 1.1, 1.1, 1.1, 0), None) and not jr.is_fill((1.1, 1.1, 1.1, 1.1, None), prev)


# ── 6. order: the tickers members use first ───────────────────────────────────────────────────────────────────────────

def test_the_pass_takes_the_tickers_members_use_first_then_the_rest_in_ticker_order_each_once(junk, monkeypatch):
    S = junk["S"]
    for sym in ("AAA", "MMM", "ZZZ"):
        raw(sym, "5", {**S.held, S.vol[0]: S.vol[1]})
        junk["5"][sym] = [vbar(t, r) for t, r in S.held.items()]
    monkeypatch.setattr(jr, "first_order", lambda: ["ZZZ", "NOPE", "MMM"])   # NOPE: not in the store, passed over
    seen = []
    real = jr.plan_ticker
    monkeypatch.setattr(jr, "plan_ticker", lambda sym, *a, **k: (seen.append(sym), real(sym, *a, **k))[1])
    out = run(junk)
    mine = [s for s in seen if s in ("AAA", "MMM", "ZZZ", "NOPE")]
    assert mine == ["ZZZ", "MMM", "AAA"], "hot first, in their order; the rest after; none twice"
    assert out["done"] and all(S.vol[0] not in held(s, "5") for s in ("AAA", "MMM", "ZZZ"))


def test_a_slice_cut_in_the_first_list_resumes_there_next_slice(junk, monkeypatch):
    S = junk["S"]
    for sym in ("AAA", "MMM", "ZZZ"):
        raw(sym, "5", {**S.held, S.vol[0]: S.vol[1]})
        junk["5"][sym] = [vbar(t, r) for t, r in S.held.items()]
    monkeypatch.setattr(jr, "first_order", lambda: ["ZZZ", "MMM"])
    seen = []
    real = jr.plan_ticker

    def spy(sym, *a, **k):
        seen.append(sym)
        if sym == "MMM" and seen.count("MMM") == 1:
            raise jr._Spent("time")
        return real(sym, *a, **k)
    monkeypatch.setattr(jr, "plan_ticker", spy)
    assert run(junk)["ended"] == "out of time"
    run(junk)
    mine = [s for s in seen if s in ("AAA", "MMM", "ZZZ")]
    assert mine == ["ZZZ", "MMM", "MMM", "AAA"], "MMM again (cut before it was judged), ZZZ not again"


def test_first_order_is_the_recorded_hot_set_then_the_charted_universe_and_survives_neither(monkeypatch):
    from api.services import bars_boot_warm, cap_universe
    monkeypatch.setattr(bars_boot_warm, "hot_tickers", lambda n: (["NVDA", "spy", "NVDA"], "hotset"))
    monkeypatch.setattr(cap_universe, "symbols", lambda: frozenset({"AAPL", "NVDA", "ABNB"}))
    monkeypatch.setattr(jr, "_dollar_volume", lambda: {})      # no dollar volume: as recorded, then ticker order
    assert jr.first_order() == ["NVDA", "SPY", "AAPL", "ABNB"]

    def boom(*a):
        raise OSError("gone")
    monkeypatch.setattr(bars_boot_warm, "hot_tickers", boom)
    monkeypatch.setattr(cap_universe, "symbols", boom)
    assert jr.first_order() == []


def test_first_order_takes_each_part_most_traded_first_the_hot_set_still_ahead_of_the_universe(monkeypatch):
    """2026-12-26: the hot set is recorded newest-viewed first and the universe was alphabetical, so DG / HLT / ORLY /
    TEAM sat at 1,218-3,311 of 3,763. Each part now goes most traded first; the hot set stays ahead of the rest."""
    from api.services import bars_boot_warm, cap_universe
    monkeypatch.setattr(bars_boot_warm, "hot_tickers", lambda n: (["SLGL", "PEP", "FDXF", "NVDA"], "hotset"))
    monkeypatch.setattr(cap_universe, "symbols", lambda: frozenset({"AAP", "DG", "HLT", "ORLY", "NVDA", "ZZZQ"}))
    dv = {"NVDA": 3e10, "PEP": 9e8, "SLGL": 2e5, "HLT": 6e8, "DG": 4e8, "ORLY": 5e8, "AAP": 1e8}
    monkeypatch.setattr(jr, "_dollar_volume", lambda: dv)
    assert jr.first_order() == ["NVDA", "PEP", "SLGL", "FDXF", "HLT", "ORLY", "DG", "AAP", "ZZZQ"], \
        "the hot set most traded first (no dollar volume: last, as recorded), then the universe the same way"


def test_dollar_volume_reads_the_stores_daily_bars(env):
    today = datetime.now(ET).date()
    from datetime import timedelta
    d = [(today - timedelta(days=k)).strftime("%Y%m%d") for k in (1, 2)]
    raw("PEP", "D", {int(d[0]): (137.0, 138.0, 136.0, 137.5, 1000), int(d[1]): (137.0, 138.0, 136.0, 136.5, 3000)})
    got = jr._dollar_volume()
    assert got["PEP"] == pytest.approx((137.5 * 1000 + 136.5 * 3000) / 2)


# ── 7. the LIQUID PATH: a liquid name with volume-0 extended-hours rows (PEP / HLT, 2026-12-26) ─────────────────────

def liquid(junk, sym="PEP"):
    """PEP-shaped, on the Scene's day: every 60m row 139 shares or more (not thin), Massive's 5m holding a few
    pre-market prints (04:30, 05:15, 06:00), the regular session, and 18:00. Stored 15m (keys -> (row, why)):
      05:00 the 2026-09-08 junk [137.5, 137.5, 137.3012, 137.5] v 0, bracketed by 04:30 / 05:15: REMOVED;
      05:30 [137.51, 137.55, 137.34, 137.55] v 0, bracketed by 05:15 / 06:00: REMOVED;
      06:00 stored v 0 but MASSIVE HOLDS the bucket (300 shares): KEPT (a bar the vendor holds);
      10:00 regular hours, v 0, Massive holds nothing there: KEPT (the liquid path never touches regular hours);
      07:00 v 50 at a price no print made, Massive holds nothing: KEPT (volume over 1 needs the tape: not read here);
      19:30 v 0, nothing of Massive's after it that day: KEPT (not bracketed, and no tape is read);
      08:00 a SHIFTED copy of the 12:00 regular bar (stored, Massive holds it) at its UTC wall time: KEPT (volume over 1).
    """
    day = junk["S"].day
    edt = datetime(*day, 12, tzinfo=ET).utcoffset().total_seconds() == -4 * 3600
    real = {ts(4, 30, day): (137.40, 137.45, 137.40, 137.45, 200), ts(5, 15, day): (137.49, 137.49, 137.49, 137.49, 139),
            ts(6, 0, day): (137.60, 137.60, 137.55, 137.55, 300), ts(9, 30, day): (137.0, 138.0, 136.8, 137.9, 90000),
            ts(9, 35, day): (137.9, 138.1, 137.7, 138.0, 60000), ts(9, 45, day): (138.0, 138.2, 137.9, 138.1, 50000),
            ts(10, 15, day): (138.1, 138.3, 138.0, 138.2, 40000), ts(12, 0, day): (138.5, 138.6, 138.4, 138.5, 30000),
            ts(18, 0, day): (138.3, 138.3, 138.3, 138.3, 120)}
    junk["5"][sym] = [vbar(t, r) for t, r in real.items()]
    shifted_at = ts(8, 0, day) if edt else ts(7, 0, day)
    rows = {"pep_0500": (ts(5, 0, day), (137.5, 137.5, 137.3012, 137.5, 0)),
            "pep_0530": (ts(5, 30, day), (137.51, 137.55, 137.34, 137.55, 0)),
            "held_0600": (ts(6, 0, day), (137.60, 137.60, 137.55, 137.55, 0)),
            "rth_1000": (ts(10, 0, day), (138.0, 138.0, 138.0, 138.0, 0)),
            "v50_0700": (ts(7, 0, day) if edt else ts(8, 0, day), (139.9, 139.9, 139.9, 139.9, 50)),
            "late_1930": (ts(19, 30, day), (138.4, 138.4, 138.4, 138.4, 0)),
            "shifted": (shifted_at, (138.5, 138.6, 138.4, 138.5, 30000))}
    assert jr.shifted_key(shifted_at) == ts(12, 0, day)
    raw(sym, "15", {ts(4, 30, day): real[ts(4, 30, day)], ts(5, 15, day): real[ts(5, 15, day)],
                    ts(9, 30, day): (137.0, 138.2, 136.8, 138.1, 200000), ts(12, 0, day): real[ts(12, 0, day)],
                    ts(18, 0, day): real[ts(18, 0, day)], **dict(rows.values())})
    raw(sym, "60", {ts(5, 0, day): (137.49, 137.49, 137.49, 137.49, 139), ts(9, 30, day): (137.0, 138.3, 136.8, 138.2, 240000)})
    return rows


def test_a_liquid_name_with_volume_zero_extended_hours_rows_is_judged_the_pep_shape(junk):
    rows = liquid(junk)
    assert jr.thin("PEP", *jr._span()) is False and jr.eth_junk("PEP", *jr._span()) is True
    out = run(junk, symbols=["PEP"])
    now = held("PEP", "15")
    assert rows["pep_0500"][0] not in now and rows["pep_0530"][0] not in now, "bracketed volume-0 pre-market rows"
    for k in ("held_0600", "rth_1000", "v50_0700", "late_1930", "shifted"):
        assert now.get(rows[k][0]) == rows[k][1], f"{k}: kept as stored"
    assert out["tonight"]["liquid"] == 1 and out["tonight"]["not_thin"] == 0 and out["tonight"]["removed"] == 2
    assert [x for x in junk["tapes"] if x[0] == "PEP"] == [] and junk["dailies"] == [], "no tape, no daily"


def test_the_hlt_shape_a_volume_zero_bar_with_a_high_never_traded_goes_on_the_liquid_path(junk):
    day = junk["S"].day
    real = {ts(7, 30, day): (318.9, 319.0, 318.8, 318.9, 150), ts(8, 30, day): (318.7, 318.9, 318.6, 318.8, 220),
            ts(9, 30, day): (319.0, 320.0, 318.5, 319.5, 80000)}
    junk["5"]["HLT"] = [vbar(t, r) for t, r in real.items()]
    bad = (ts(8, 0, day), (318.9, 342.7, 318.8, 318.8, 0))
    raw("HLT", "15", {**real, bad[0]: bad[1]})
    raw("HLT", "60", {ts(9, 30, day): (319.0, 320.5, 318.5, 320.0, 300000)})
    run(junk, symbols=["HLT"])
    now = held("HLT", "15")
    assert bad[0] not in now and all(now[t] == r for t, r in real.items())


def test_a_liquid_name_with_only_regular_hours_volume_zero_rows_is_still_passed_over(junk):
    S = junk["S"]
    raw("BIG", "60", {ts(9, 30, S.day): (100.0, 101.0, 99.0, 100.5, 50000)})
    raw("BIG", "15", {ts(10, 0, S.day): (100.1, 100.1, 100.1, 100.1, 0)})
    assert jr.eth_junk("BIG", *jr._span()) is False
    out = run(junk, symbols=["BIG"])
    assert out["tonight"]["not_thin"] == 1 and junk["calls"] == []


@pytest.mark.parametrize("hm,tf,out", [((4, 0), "15", True), ((9, 15), "15", True), ((9, 15), "30", False),
                                       ((9, 0), "60", False), ((15, 45), "15", False), ((16, 0), "15", True),
                                       ((19, 45), "15", True)])
def test_outside_rth_is_the_whole_bucket_outside_the_regular_session(junk, hm, tf, out):
    assert jr._outside_rth(tf, ts(*hm, junk["S"].day)) is out


def test_a_thin_names_rows_still_go_the_whole_rules_way_with_its_tape(junk):
    """The liquid path is for names that are not thin only: THN's rows over volume 1 still go the tape's way."""
    S = junk["S"]
    run(junk, symbols=["THN"])
    five = held("THN", "5")
    assert S.off[0] not in five and S.odd[0] not in five and S.kept[0] in five
    assert any(x[0] == "THN" for x in junk["tapes"])
