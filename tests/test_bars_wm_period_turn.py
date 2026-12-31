"""THE TURN OF A MONTH (or a week): a W / M candle whose period has ENDED is never answered as complete while the stored daily
holds trading of that period the candle lacks (2026-12-29, BARS_WM_TURN; the first case is Monday 2027-01-04).

  T1 a thin name (a day without a trade = a hole in its daily) whose December nobody asked for since 12-24: from January's first
     trade on, the answer was that half December with January appended. Now the first answer waits for the provider, as a week's
     does. Seen with the switch off.
  T2 the same name with its whole December stored is answered at once, before and after that trade
  T3 a daily that holds every session of December mends the candle itself, at once and for good, also when its 26 newest rows no
     longer reach December's first session
  T4 the calendar: Thursday 12-31 before and after the close, Friday (a holiday), Saturday, Monday before the open; W and M; the
     closes equal, so that only volume or range is missing
  T5 no trade between 12-24 and 12-31, and a name that ended on 12-10: at once where the candle is right, a wait where it is not
  T6 a split in December: a candle on the old scale waits, whole daily or not; a candle ahead of a whole daily does not
  T7 one wait per name and period; an answer from before the period ended, and an empty one, do not count
  T8 a slow provider: the store's rows at the deadline, as for a week
  T9 when a period has ended: ISO week 53, the half day before Christmas, a month whose last day is a holiday
  T10 a half week or month BEHIND the stored newest one, whatever serves the newest: asked from that period on, once for all
     of them; not beyond the overlay's span, not where an undo put a candle back
  T11 the provider's rows from an older period on are joined to the rows held before it: another scale, the whole series again
  T12 ...and a later period keeps a day our daily holds and the provider lacks
All data synthetic.
"""
import json
import threading
import time
from datetime import date, timedelta

import pytest

from api.services import bars_fetch as bf, bars_live_store as bls, bars_sqlite as bs
from tests.test_bars_wm_from_live_daily import clock, store  # noqa: F401 -- fixtures

FIRST = date(2026, 8, 3)
HOLES = ("2026-12-15", "2026-12-29")                       # the thin name's days without a trade
THU, MON = "2026-12-31", "2027-01-04"
DEC, JAN, WEEK, NEXT_WEEK = "2026-12-01", "2027-01-01", "2027-01-01", "2027-01-08"
READS = {"Thursday after the close": (2026, 12, 31, 16, 5), "Friday": (2027, 1, 1, 10, 0), "Saturday": (2027, 1, 2, 12, 0),
         "Monday before the open": (2027, 1, 4, 8, 0)}


def _bar(i, d):
    """Session `i`: each one closes higher, reaches higher and trades more than the one before."""
    c = round(20 + 0.05 * i, 2)
    return {"t": d.isoformat(), "o": round(c - 0.02, 2), "h": round(c + 0.04, 2), "l": round(c - 0.06, 2), "c": c, "v": 1000 + 10 * i}


def _days(last, holes=HOLES, first=FIRST):
    out, d, i = [], first, 0
    while d <= date.fromisoformat(last):
        if bf._is_trading_day_ymd(d):
            i += 1
            if d.isoformat() not in holes:
                out.append(_bar(i, d))
        d += timedelta(days=1)
    return out


def _resample(tf, days):
    return [dict(p) for p in (bf._resample_weekly_iso(days) if tf == "W" else bf._resample_monthly_iso(days))]


def _key(b):
    return int(b["t"].replace("-", ""))


@pytest.fixture
def name(store, monkeypatch):  # noqa: F811
    """`name(tf, daily, stored through, provider's days)`: a name the live store does not cover; its daily, its W or M table made
    of the days through `stored` (or the rows given), and the provider's refresh. -> the list of the refresh's calls."""
    bf._wm_asked.clear()
    monkeypatch.setattr(bls, "covered", lambda t, k: False)
    for k in ("_DATE_DELTA_SLOT_WAIT_S", "_DATE_DELTA_INPROC_CEILING_S", "_DATE_DELTA_DEADLINE_SECONDS"):
        monkeypatch.setattr(bf, k, 30.0)                   # only a wrong path can fail a case, never a slow machine
    calls = []

    def seed(tf, daily, stored, vendor):
        for old in ("D", tf):                              # a case seeds the name twice: with the switch off, then on
            bs.delete_rows("AAA", old, [int(r[0]) for r in bs.get_bars("AAA", old, 1000)])
        bs.put_bars("AAA", "D", daily, date_tf=True)
        rows = stored if isinstance(stored, list) else _resample(tf, [b for b in daily if b["t"] <= stored])
        bs.put_bars("AAA", tf, rows, date_tf=True)
        monkeypatch.setattr(bf, "_delta_weekly" if tf == "W" else "_delta_monthly",
                            lambda s, last: calls.append(int(last)) or [b for b in _resample(tf, vendor) if _key(b) >= int(last)])
        for whole in ("_fetch_weekly", "_fetch_monthly"):
            monkeypatch.setattr(bf, whole, lambda *a, **k: [])
        return calls
    yield seed
    _settled()
    bf._wm_asked.clear()


def _settled(timeout=10.0):
    """No refresh behind an answer still runs."""
    end = time.monotonic() + timeout
    while time.monotonic() < end and any(k.startswith(("bars_AAA_", "wmderive_AAA")) for k in list(bf._inflight)):
        time.sleep(0.01)


def _ask(tf, bars=5):
    """(the answer's candles by date, how it was served)"""
    bf.cache.delete_prefix("bars_AAA_")
    got = {b["t"]: tuple(b[k] for k in "ohlcv") for b in json.loads(bf._get_bars_inner("AAA", tf, bars).body)["bars"]}
    how = bf.get_serve_layer()
    _settled()
    return got, how


def _kept(tf, bars=5):
    """For how many seconds from now on the last answer stays in memory."""
    return bf.cache.entry(f"bars_AAA_{tf}_{bars}")[1] - time.time()


def _candles(tf, days):
    return {b["t"]: tuple(b[k] for k in "ohlcv") for b in _resample(tf, days)}


# ---- T1, T2 -------------------------------------------------------------------------------------------------------

@pytest.mark.parametrize("through", ["2026-12-08", "2026-12-24", "2026-12-30"])
@pytest.mark.parametrize("at", [(2027, 1, 4, 9, 45), (2027, 1, 4, 15, 0), (2027, 1, 5, 8, 0), (2027, 1, 11, 11, 0)])
def test_T1_a_half_december_is_not_answered_as_december_once_january_has_traded(name, clock, monkeypatch, through, at):  # noqa: F811
    clock(*at)
    days = _days(MON if at[2] < 6 else "2027-01-11")
    calls = name("M", days, through, days)
    monkeypatch.setenv("BARS_WM_TURN", "0")
    got, how = _ask("M")
    assert got[DEC] == _candles("M", [b for b in days if b["t"] <= through])[DEC] and how == "stale-swr", "what it was"
    assert got[JAN] == _candles("M", days)[JAN]
    name("M", days, through, days)                         # (the refresh behind that answer mended the store: as it was)
    calls.clear()
    monkeypatch.delenv("BARS_WM_TURN")
    got, how = _ask("M")
    assert how == "fetch" and calls == [20261201], (how, calls)
    want = _candles("M", days)
    assert (got[DEC], got[JAN]) == (want[DEC], want[JAN])


@pytest.mark.parametrize("at,last", [((2027, 1, 4, 9, 45), MON), ((2027, 1, 4, 9, 45), THU), ((2027, 1, 4, 8, 0), THU),
                                     ((2027, 1, 2, 12, 0), THU), ((2026, 12, 31, 16, 5), THU)])
def test_T2_a_whole_december_is_answered_at_once(name, clock, at, last):  # noqa: F811
    clock(*at)
    days = _days(last)
    name("M", days, THU, days)
    got, how = _ask("M")
    assert how == "stale-swr", how
    assert got == {k: v for k, v in _candles("M", days).items() if k in got} and DEC in got and (JAN in got) == (last == MON)


# ---- T3 -----------------------------------------------------------------------------------------------------------

@pytest.mark.parametrize("last,at", [(MON, (2027, 1, 4, 11, 0)), ("2027-01-08", (2027, 1, 8, 11, 0)), ("2027-01-20", (2027, 1, 20, 11, 0))])
def test_T3_a_whole_daily_mends_the_candle_itself(name, clock, monkeypatch, last, at):  # noqa: F811
    clock(*at)
    days = _days(last, holes=())
    monkeypatch.setenv("BARS_WM_TURN", "0")
    name("M", days, "2026-12-24", days[:0])                # (a provider that answers nothing: whatever is right is the daily's)
    got, how = _ask("M")
    assert (got[DEC] == _candles("M", days)[DEC]) == (last == MON), "the 26 newest daily rows hold a whole December on 01-04 only"
    monkeypatch.delenv("BARS_WM_TURN")
    got, how = _ask("M")
    assert how == "stale-swr" and (got[DEC], got[JAN]) == (_candles("M", days)[DEC], _candles("M", days)[JAN]), how
    held = {r[0]: tuple(r[1:]) for r in bs.get_bars("AAA", "M", 6)}
    assert held[20261201] == _candles("M", days)[DEC], "written behind the answer: the next reader needs no mending"
    undo = bs._conn().execute("SELECT ts FROM wm_rewrite_undo WHERE ticker='AAA' AND tf='M'").fetchall()
    assert [r[0] for r in undo] == [20261201], "its old candle is kept (wm_undo)"


def test_T3_the_period_in_progress_is_not_taken_for_an_ended_one(name, clock):  # noqa: F811
    """The daily's tail is in the stored tail's own period: nothing behind it but the periods before."""
    clock(2027, 1, 20, 11, 0)
    days = _days("2027-01-20", holes=())
    name("M", days, "2027-01-15", days)
    rows = bs.get_bars("AAA", "M", 6)
    assert bf._wm_completed_only("AAA", "M", rows, 20270120, write=False) is None


# ---- T4 -----------------------------------------------------------------------------------------------------------

def _flat_end(days, since, up=0.0, down=0.0):
    """`days` whose sessions after `since` closed where that one did, inside its range (or `up` above, `down` below it)."""
    ref = next(b for b in days if b["t"] == since)
    return [b if b["t"] <= since else {**b, "o": ref["c"], "h": round(ref["h"] + up, 2), "l": round(ref["l"] - down, 2),
                                       "c": ref["c"], "v": 700} for b in days]


@pytest.mark.parametrize("tf,label,through", [("M", DEC, "2026-12-24"), ("W", WEEK, "2026-12-28")])
@pytest.mark.parametrize("read", list(READS))
def test_T4_equal_closes_only_the_volume_is_missing(name, clock, monkeypatch, read, tf, label, through):  # noqa: F811
    clock(*READS[read])
    days = _flat_end(_days(THU), through)
    calls = name(tf, days, through, days)
    monkeypatch.setenv("BARS_WM_TURN", "0")
    got, how = _ask(tf)
    assert how == "stale-swr" and got[label] != _candles(tf, days)[label], "what it was: the days since are missing"
    name(tf, days, through, days)
    calls.clear()
    monkeypatch.delenv("BARS_WM_TURN")
    got, how = _ask(tf)
    assert how == "fetch" and len(calls) == 1 and got[label] == _candles(tf, days)[label], (how, calls)


@pytest.mark.parametrize("through,up,down,how", [("2026-12-24", 1.5, 0.0, "fetch"), ("2026-12-24", 0.0, 1.5, "fetch"),
                                                 ("2026-12-24", 0.0, 0.0, "stale-swr"), (THU, 1.5, 1.5, "stale-swr")])
def test_T4_a_session_our_daily_lacks_hides_the_missing_volume(name, clock, through, up, down, how):  # noqa: F811
    """12-15 traded a million shares and our daily has no row of it: December's candle holds more volume than all the days we
    have. Without its last week it still lacks that week's high, or its low; whole (or where nothing shows it) it is answered."""
    clock(2027, 1, 2, 12, 0)
    vendor = [{**b, "v": 10**6} if b["t"] == "2026-12-15" else b
              for b in _flat_end(_days(THU, holes=("2026-12-29",)), "2026-12-24", up, down)]
    days = [b for b in vendor if b["t"] != "2026-12-15"]
    name("M", days, _resample("M", [b for b in vendor if b["t"] <= through]), vendor)
    got, served = _ask("M")
    assert served == how
    if up or down:
        assert got[DEC] == _candles("M", vendor)[DEC]


@pytest.mark.parametrize("through,last,at,how", [(THU, THU, (2027, 1, 2, 12, 0), "stale-swr"), (THU, MON, (2027, 1, 4, 11, 0), "stale-swr"),
                                                 ("2026-12-24", MON, (2027, 1, 4, 11, 0), "fetch")])
def test_T4_a_wider_candle_than_a_daily_with_a_hole(name, clock, through, last, at, how):  # noqa: F811
    """The missing session was December's high, its low and most of its volume: the candle knows more than the daily, and is
    answered at once. Unless it closes where an earlier day did."""
    clock(*at)
    vendor = [{**b, "h": round(b["h"] + 2, 2), "l": round(b["l"] - 2, 2), "v": 10**6} if b["t"] == "2026-12-15" else b
              for b in _days(last, holes=("2026-12-29",))]
    name("M", [b for b in vendor if b["t"] != "2026-12-15"], _resample("M", [b for b in vendor if b["t"] <= through]), vendor)
    got, served = _ask("M")
    assert served == how and got[DEC] == _candles("M", vendor)[DEC]


@pytest.mark.parametrize("tf,through", [("M", "2026-12-24"), ("W", "2026-12-28")])
def test_T4_before_the_last_close_nothing_changes(name, clock, monkeypatch, tf, through):  # noqa: F811
    clock(2026, 12, 31, 15, 59)
    days = _flat_end(_days(THU), through)
    for v in ("0", "1"):
        monkeypatch.setenv("BARS_WM_TURN", v)
        name(tf, days, through, [])
        assert _ask(tf)[1] == "stale-swr", v


def test_T4_a_week_still_waits_on_monday(name, clock):  # noqa: F811
    clock(2027, 1, 4, 9, 45)
    days = _days(MON)
    name("W", days, "2026-12-28", days)
    got, how = _ask("W")
    want = _candles("W", days)
    assert how == "fetch" and (got[WEEK], got[NEXT_WEEK]) == (want[WEEK], want[NEXT_WEEK])


# ---- T5 -----------------------------------------------------------------------------------------------------------

@pytest.mark.parametrize("ends,short", [("2026-12-24", "2026-12-14"), ("2026-12-10", "2026-12-08")])
@pytest.mark.parametrize("read", [*list(READS)[1:], "Monday"])
def test_T5_no_trade_since_or_never_again(name, clock, monkeypatch, read, ends, short):  # noqa: F811
    clock(*READS.get(read, (2027, 1, 4, 11, 0)))
    days = _days(ends, holes=("2026-12-09", "2026-12-15"))
    calls = name("M", days, ends, days)
    got, how = _ask("M")
    assert how == "stale-swr" and got[DEC] == _candles("M", days)[DEC], "all of its December: at once"
    name("M", _flat_end(days, short), short, _flat_end(days, short))
    bf._wm_asked.clear()
    calls.clear()
    got, how = _ask("M")
    assert how == "fetch" and got[DEC] == _candles("M", _flat_end(days, short))[DEC], (how, calls)
    assert _ask("M")[1] == "stale-swr", "the provider had nothing newer: no second wait"


# ---- T6 -----------------------------------------------------------------------------------------------------------

def _scaled(days, k):
    return [{**b, **{f: round(b[f] * k, 4) for f in "ohlc"}, "v": int(b["v"] / k)} for b in days]


@pytest.mark.parametrize("ratio", [0.5, 10.0])
@pytest.mark.parametrize("holes", [(), HOLES])
@pytest.mark.parametrize("at", [(2027, 1, 2, 12, 0), (2027, 1, 4, 11, 0)])
def test_T6_a_split_in_december_waits_for_the_provider(name, clock, at, holes, ratio):  # noqa: F811
    """The daily was put on the new scale, December's candle was not: neither may stand in for the other."""
    clock(*at)
    old = _days(THU if at[2] == 2 else MON, holes=holes)
    days = _scaled(old, ratio)
    name("M", days, _resample("M", [b for b in old if b["t"] <= "2026-12-14"]), days)
    got, how = _ask("M")
    assert how == "fetch" and got[DEC] == _candles("M", days)[DEC]


def test_T6_a_candle_ahead_of_a_whole_daily_does_not_wait(name, clock):  # noqa: F811
    """More volume and another close than a daily that holds every session: the candle is the fresher one (a liquid name's
    December read once more after the close), and its answer is the store's, at once."""
    clock(2027, 1, 2, 12, 0)
    days = _days(THU, holes=())
    own = _resample("M", days)
    own[-1] = {**own[-1], "c": round(own[-1]["c"] - 0.01, 2), "v": own[-1]["v"] + 40}
    name("M", days, own, days)
    got, how = _ask("M")
    assert how == "stale-swr" and got[DEC] == tuple(own[-1][k] for k in "ohlcv")


# ---- T7, T8 -------------------------------------------------------------------------------------------------------

def _provider_short_of_ten_shares(days):
    return [{**b, "v": b["v"] - 10} if b["t"] == "2026-12-30" else b for b in days]


def test_T7_one_wait_per_name_and_period(name, clock):  # noqa: F811
    """The provider's December has ten shares less than the daily's: short by the daily for ever, asked for once."""
    clock(2027, 1, 2, 12, 0)
    days = _days(THU)
    vendor = _provider_short_of_ten_shares(days)
    name("M", days, "2026-12-24", vendor)
    bf._wm_note_asked("AAB", "M", 20261201, True)          # another name's December, and this one's November
    bf._wm_asked.set("AAA_M_20261101", 1, ttl=60)
    first, how = _ask("M")
    assert how == "fetch" and first[DEC] == _candles("M", vendor)[DEC] != _candles("M", days)[DEC]
    assert _ask("M") == (first, "stale-swr")
    bf._wm_asked.clear()
    assert _ask("M")[1] == "fetch", "the note is what kept it from waiting"


def test_T7_an_answer_from_before_the_period_ended_does_not_count(name, clock):  # noqa: F811
    clock(2026, 12, 31, 11, 0)
    days = _days(THU)
    vendor = _provider_short_of_ten_shares(days)
    name("M", days, "2026-12-24", vendor)
    assert _ask("M")[1] == "fetch", "in December, behind the daily's close"
    clock(2026, 12, 31, 16, 5)
    assert _ask("M")[1] == "fetch", "the period has ended since"
    assert _ask("M")[1] == "stale-swr"


@pytest.mark.parametrize("answer", ["empty", "error"])
def test_T7_a_silent_provider_is_waited_for_once_in_ten_minutes(name, clock, monkeypatch, answer):  # noqa: F811
    """An outage, or a name the provider does not know: the store answers as before, and the half candle is not kept."""
    clock(2027, 1, 2, 12, 0)
    days = _flat_end(_days(THU), "2026-12-24")
    name("M", days, "2026-12-24", days)
    back = bf._delta_monthly

    def fault(*a):
        raise OSError("the provider is away")
    monkeypatch.setattr(bf, "_delta_monthly", fault if answer == "error" else lambda *a: [])
    got, how = _ask("M")
    assert how == "fetch" and got[DEC] == _candles("M", [b for b in days if b["t"] <= "2026-12-24"])[DEC]
    assert 0 < _kept("M") <= 15
    assert _ask("M") == (got, "stale-swr"), "nobody waits twice"
    [(_, _, until)] = bf._wm_asked.items_with_expiry()
    assert 500 < until - time.time() <= 600
    bf._wm_asked.clear()                                   # ten minutes later; the provider is back
    monkeypatch.setattr(bf, "_delta_monthly", back)
    got, how = _ask("M")
    assert how == "fetch" and got[DEC] == _candles("M", days)[DEC] and 800 < _kept("M") <= 900
    [(_, _, until)] = bf._wm_asked.items_with_expiry()
    assert 21000 < until - time.time() <= 21600, "six hours"


def test_T8_a_slow_provider_answers_the_store_at_the_deadline(name, clock, monkeypatch):  # noqa: F811
    clock(2027, 1, 4, 11, 0)
    days = _days(MON)
    name("M", days, "2026-12-24", days)
    gate = threading.Event()
    monkeypatch.setattr(bf, "_delta_monthly", lambda *a: gate.wait(30) and [])
    monkeypatch.setattr(bf, "_DATE_DELTA_INPROC_CEILING_S", 0.3)
    try:
        t0 = time.monotonic()
        got, how = _ask("M")
        assert time.monotonic() - t0 < 20 and how == "delta-deadline" and JAN in got, how
    finally:
        gate.set()
    end = time.monotonic() + 10
    while bf._wm_asked.get("AAA_M_20261201") is None and time.monotonic() < end:
        time.sleep(0.01)
    assert bf._wm_asked.get("AAA_M_20261201") == 0, "its silence is noted when it ends"


# ---- T9 -----------------------------------------------------------------------------------------------------------

@pytest.mark.parametrize("tf,key,open_at,ended_at", [
    ("M", 20261201, (2026, 12, 31, 15, 59), (2026, 12, 31, 16, 0)),
    ("W", 20270101, (2026, 12, 31, 15, 59), (2026, 12, 31, 16, 0)),                 # ISO week 53: its Friday is the holiday
    ("W", 20261225, (2026, 12, 24, 12, 0), (2026, 12, 24, 16, 0)),                  # a half day, the last session before Christmas
    ("W", 20270108, (2027, 1, 8, 15, 0), (2027, 1, 9, 9, 0)),
    ("M", 20270101, (2027, 1, 28, 20, 0), (2027, 1, 30, 9, 0)),                     # (01-29 is January's last session)
    ("M", 20270501, (2027, 5, 28, 12, 0), (2027, 5, 31, 12, 0)),                    # Memorial Day is the month's last day
])
def test_T9_when_a_period_has_ended(clock, tf, key, open_at, ended_at):  # noqa: F811
    clock(*open_at)
    assert not bf._wm_has_ended(tf, key)
    clock(*ended_at)
    assert bf._wm_has_ended(tf, key)


# ---- T10 ----------------------------------------------------------------------------------------------------------

XMAS = "2026-12-25"                                        # the week of 12-21, by its Friday (a holiday)
EVE = (2026, 12, 29, 21, 0)                                # after the live poll's window: the stored daily may stand in


def _behind(tf, days, through, label, tail=None):
    """`tf`'s table with the period `label` as it stood after `through`, everything else whole."""
    rows = _resample(tf, days)
    half = _resample(tf, [b for b in days if b["t"] <= through])[-1]
    assert half["t"] == label
    return [half if b["t"] == label else b for b in rows]


@pytest.mark.parametrize("now,live", [("a hole in the running week too", False), ("the running week is whole", False),
                                      ("the live store covers it", True)])
def test_T10_a_half_week_behind_the_running_one(name, clock, monkeypatch, now, live):  # noqa: F811
    """12-23 had no trade; the week of 12-21 was stored after its first day and is no longer the newest candle."""
    clock(*((2026, 12, 29, 11, 0) if live else EVE))
    days = _days("2026-12-29", holes=("2026-12-23", *(("2026-12-28",) if "too" in now else ())))
    stored = _behind("W", days, "2026-12-21", XMAS)
    want, full = _candles("W", days), bls.covered_cache_ttl("W", 900) if live else 900
    calls = name("W", days, stored, days)
    monkeypatch.setattr(bls, "covered", lambda t, k: live and k == "D")
    monkeypatch.setenv("BARS_WM_TURN", "0")
    got, how = _ask("W")
    assert got[XMAS] == tuple(stored[-2][k] for k in "ohlcv") != want[XMAS], "what it was"
    assert how == ("stale-swr" if "too" in now else "sqlite")
    assert _ask("W")[0][XMAS] != want[XMAS], "and it stayed: the refresh asks from the newest candle on"
    calls.clear()
    monkeypatch.delenv("BARS_WM_TURN")
    got, how = _ask("W")
    assert how == "fetch" and calls == [20261225] and (got[XMAS], got[WEEK]) == (want[XMAS], want[WEEK])
    assert full / 2 < _kept("W") <= full and (full < 60) == live
    assert _ask("W")[1] == ("stale-swr" if "too" in now else "sqlite"), "once"


@pytest.mark.parametrize("at", [(2027, 1, 5, 11, 0), (2027, 1, 5, 21, 0), (2027, 1, 9, 12, 0)])
def test_T10_december_stays_half_behind_a_stored_january(name, clock, at):  # noqa: F811
    """The night of 01-04 brought January's row (the snapshot merge adds what is missing): December is not the newest any more."""
    clock(*at)
    days = _days("2027-01-05" if at[2] == 5 else "2027-01-08")
    calls = name("M", days, _behind("M", days, "2026-12-24", DEC), days)
    got, how = _ask("M")
    want = _candles("M", days)
    assert how == "fetch" and calls == [20261201] and (got[DEC], got[JAN]) == (want[DEC], want[JAN])


def test_T10_one_wait_for_all_of_them(name, clock):  # noqa: F811
    """Two half weeks, and a provider with ten shares less than the daily in each: asked once, from the older one on."""
    clock(*EVE)
    days = _days("2026-12-29", holes=("2026-12-09", "2026-12-23"))
    vendor = [{**b, "v": b["v"] - 10} if b["t"] in ("2026-12-08", "2026-12-22") else b for b in days]
    rows = _behind("W", days, "2026-12-21", XMAS)
    half = _resample("W", [b for b in days if b["t"] <= "2026-12-07"])[-1]
    calls = name("W", days, [half if b["t"] == half["t"] else b for b in rows], vendor)
    got, how = _ask("W")
    assert (how, calls) == ("fetch", [20261211])
    assert all(got[k] == _candles("W", vendor)[k] != _candles("W", days)[k] for k in ("2026-12-11", XMAS))
    assert _ask("W") == (got, "sqlite") and calls == [20261211]


def test_T10_only_in_the_overlays_span(name, clock):  # noqa: F811
    """Nine weeks back is the owner's of older periods (api/services/wm_source.py), and no reason to wait."""
    clock(*EVE)
    days = _days("2026-12-29", holes=("2026-10-28", "2026-11-04"))
    calls = name("W", days, _behind("W", days, "2026-10-26", "2026-10-30"), days)
    assert _ask("W", 12)[1] == "sqlite" and calls == []
    name("W", days, _behind("W", days, "2026-11-02", "2026-11-06"), days)
    assert _ask("W", 12)[1] == "fetch" and calls == [20261106], "eight weeks back"


def test_T10_a_candle_an_undo_put_back_is_left(name, clock):  # noqa: F811
    clock(*EVE)
    days = _days("2026-12-29", holes=("2026-12-23",))
    calls = name("W", days, _behind("W", days, "2026-12-21", XMAS), days)
    c = bs._conn()
    c.execute(bf._WM_UNDO_DDL)
    c.execute("INSERT INTO wm_rewrite_undo (ticker, tf, at_ms, ts, reverted) VALUES ('AAA', 'W', 1, 20261225, 1)")
    c.commit()
    assert _ask("W")[1] == "sqlite" and calls == []
    c.execute("DELETE FROM wm_rewrite_undo")
    c.commit()
    assert _ask("W")[1] == "fetch"


# ---- T11 ----------------------------------------------------------------------------------------------------------

DELTA = {"W": bf._delta_weekly, "M": bf._delta_monthly}    # (the `store` fixture puts a refusal in their place)


@pytest.mark.parametrize("scale", [1.0, 0.5])
@pytest.mark.parametrize("tf,first", [("W", "2026-11-06"), ("M", "2026-09-01")])
def test_T11_an_older_period_is_joined_to_the_rows_before_it(store, clock, monkeypatch, tf, first, scale):  # noqa: F811
    """The oldest period a read asks from. `scale` 0.5: a split no heal saw, the rows held are on the old scale."""
    clock(*EVE)
    held = _days("2026-12-29", holes=(), first=date(2026, 5, 1))
    vendor, full = _scaled(held, scale), []
    bs.put_bars("AAA", tf, _resample(tf, held), date_tf=True)
    monkeypatch.setattr(bf, "_recent_daily_iso", lambda s, days, far=False: [
        b for b in vendor if b["t"] >= (date(2026, 12, 30) - timedelta(days=days)).isoformat()])
    monkeypatch.setattr(bf, "_fetch_weekly" if tf == "W" else "_fetch_monthly", lambda *a, **k: full.append(1) or _resample(tf, vendor))
    rows = DELTA[tf]("AAA", int(first.replace("-", "")))
    want = _resample(tf, vendor)
    assert rows == ([b for b in want if b["t"] >= first] if scale == 1.0 else want) and len(full) == (scale != 1.0)


# ---- T12 ----------------------------------------------------------------------------------------------------------

def test_T12_a_later_week_keeps_the_day_only_our_daily_holds(name, clock):  # noqa: F811
    """12-09 had no trade and that week is half; the week after is whole, and the provider has no row of 12-16 for it."""
    clock(*EVE)
    days = _days("2026-12-29", holes=("2026-12-09",))
    want, vendor = _candles("W", days), [b for b in days if b["t"] != "2026-12-16"]
    calls = name("W", days, _behind("W", days, "2026-12-07", "2026-12-11"), vendor)
    got, how = _ask("W")
    assert how == "fetch" and calls == [20261211] and _candles("W", vendor)["2026-12-18"] != want["2026-12-18"]
    assert (got["2026-12-11"], got["2026-12-18"]) == (want["2026-12-11"], want["2026-12-18"])
