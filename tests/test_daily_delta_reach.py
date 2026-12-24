"""A series whose newest stored bar is old is never given only its last few days (2026-12-10): the bars between would be
missing for good, behind a newest bar that says it is up to date. XLP's daily chart went from 05-04 to 08-21."""
from __future__ import annotations

import sqlite3
from datetime import datetime, timedelta

import pytest

from api.services import bars_fetch, bars_live_store as bls, data_sync, massive
from api.services.date_bar_keys import key_ok


def _day(back: int) -> datetime:
    return datetime.utcnow() - timedelta(days=back)


def _ymd(back: int) -> int:
    return int(_day(back).strftime("%Y%m%d"))


def _session(back: int) -> int:
    """A session `back` days ago or a little before."""
    while not key_ok("D", _day(back).strftime("%Y-%m-%d")):
        back += 1
    return back


@pytest.fixture
def store(tmp_path, monkeypatch):
    from api.services import bars_sqlite as sq
    monkeypatch.setattr(sq, "_DB_PATH", str(tmp_path / "bars.db"))
    sq.bump_db_epoch()
    sq.init_db()
    yield sq
    sq.bump_db_epoch()


@pytest.fixture
def vendor(monkeypatch, store):
    """Massive answers every weekday it is asked for. Yahoo is not consulted."""
    asked = []

    def _aggs(ticker, frm, to):
        asked.append((frm, to))
        out, d = [], datetime.fromisoformat(frm)
        while d <= datetime.fromisoformat(to):
            out.append({"t": int((d - datetime(1970, 1, 1)).total_seconds() * 1000), "o": 1.0, "h": 2.0, "l": 0.5,
                        "c": 1.5, "v": 100})
            d += timedelta(days=1)
        return out
    monkeypatch.setattr(massive, "get_agg_bars", _aggs)
    monkeypatch.setattr(bars_fetch, "_fetch_daily_yf", lambda t, timeout=20.0: pytest.fail("Yahoo was asked"))
    monkeypatch.setattr(bars_fetch, "_expected_latest_session_yyyymmdd", lambda now=None: 0)
    return asked


@pytest.mark.parametrize("back", [1, 9, 12, 40, 200])
def test_the_daily_reaches_back_to_the_newest_bar_held(vendor, back):
    back = _session(back)
    got = [int(b["t"].replace("-", "")) for b in bars_fetch._delta_daily("XLP", _ymd(back))]
    want = [_ymd(n) for n in range(back, -1, -1) if key_ok("D", _day(n).strftime("%Y-%m-%d"))]
    assert got == want and got[0] == _ymd(back)
    assert len(vendor) == 1                                      # still one read


def test_a_fresh_daily_asks_for_ten_days_as_before(vendor):
    bars_fetch._delta_daily("XLP", _ymd(1))
    assert vendor == [(_day(10).strftime("%Y-%m-%d"), _day(0).strftime("%Y-%m-%d"))]


@pytest.mark.parametrize("weeks", [0, 1, 3, 30])
def test_every_week_since_is_there_and_whole(vendor, weeks):
    friday = _day(0) + timedelta(days=(4 - _day(0).weekday()) % 7 - 7 * weeks)
    key = int(friday.strftime("%Y%m%d"))
    got = bars_fetch._delta_weekly("XLP", key)
    assert len(got) >= weeks                                     # (a weekend: this week's Friday has no bar yet)
    if weeks:
        assert int(got[0]["t"].replace("-", "")) == key
        monday = friday - timedelta(days=4)
        days = sum(key_ok("D", (monday + timedelta(days=n)).strftime("%Y-%m-%d")) for n in range(5))
        assert got[0]["v"] == 100 * days


@pytest.mark.parametrize("months", [0, 1, 4])
def test_every_month_since_is_there_and_whole(vendor, months):
    d = _day(0)
    n = d.year * 12 + d.month - 1 - months
    key = n // 12 * 10000 + (n % 12 + 1) * 100 + 1
    got = bars_fetch._delta_monthly("XLP", key)
    if months:
        assert int(got[0]["t"].replace("-", "")) == key and len(got) >= months
        first = datetime(key // 10000, key // 100 % 100, 1)
        days = sum(key_ok("D", (first + timedelta(days=x)).strftime("%Y-%m-%d")) for x in range(31)
                   if (first + timedelta(days=x)).month == first.month)
        assert got[0]["v"] == 100 * days


@pytest.fixture(params=range(7))
def weekday(request, monkeypatch):
    """Today, for each day of a week: what a delta asks for must not hang on the day the tests run."""
    today = datetime(2026, 12, 7) + timedelta(days=request.param)

    class _Clock(datetime):
        @classmethod
        def utcnow(cls):
            return today
    monkeypatch.setattr(bars_fetch, "datetime", _Clock)
    return today


@pytest.mark.parametrize("back", range(8, 16))
def test_it_asks_from_the_newest_bar_held_itself(vendor, weekday, back):
    held = weekday - timedelta(days=back)
    bars_fetch._delta_daily("XLP", int(held.strftime("%Y%m%d")))
    assert vendor[0][0] <= held.strftime("%Y-%m-%d")


@pytest.mark.parametrize("weeks", range(5))
def test_it_asks_from_the_monday_of_the_newest_week_held(vendor, weekday, weeks):
    friday = weekday + timedelta(days=(4 - weekday.weekday()) % 7 - 7 * weeks)
    bars_fetch._delta_weekly("XLP", int(friday.strftime("%Y%m%d")))
    assert vendor[0][0] <= (friday - timedelta(days=4)).strftime("%Y-%m-%d")


def test_a_fresh_weekly_asks_for_fourteen_days_as_before(vendor, weekday):
    friday = weekday + timedelta(days=(4 - weekday.weekday()) % 7 - 7)
    bars_fetch._delta_weekly("XLP", int(friday.strftime("%Y%m%d")))
    assert vendor[0][0] == (weekday - timedelta(days=14)).strftime("%Y-%m-%d")


@pytest.mark.parametrize("last", [None, "", "nonsense", 0])
def test_a_key_that_cannot_be_read_asks_the_usual_days(last):
    assert bars_fetch._delta_days(last, 10) == 10


# ── Yahoo: only after Massive's newest bar ──────────────────────────────────────────────────────────────────────

def _bar(back: int, c: float = 1.5, v: int = 100, flat: bool = False) -> dict:
    o, h, l = (c, c, c) if flat else (1.0, 2.0, 0.5)
    return {"t": _day(back).strftime("%Y-%m-%d"), "o": o, "h": h, "l": l, "c": c, "v": v}


def _sessions(oldest: int, newest: int = 0) -> list:
    """How many days ago each session was, oldest first."""
    return [n for n in range(oldest, newest - 1, -1) if key_ok("D", _day(n).strftime("%Y-%m-%d"))]


@pytest.fixture
def thin(monkeypatch, store):
    """Massive: a name that trades every third session, behind by the last five. Yahoo: a bar for every session, the
    day before's price and no volume where it did not trade."""
    m, y = {}, {}
    all_ = _sessions(400)
    for i, n in enumerate(reversed(all_)):                        # 0: the newest session
        traded = i < 2 or (i >= 5 and i % 3 == 2)
        y[n] = _bar(n, flat=not traded, v=100 if traded else 0)
        if traded and i >= 5:
            m[n] = y[n]
    got = {"m": m, "y": [y[n] for n in all_], "asked": []}

    def _aggs(ticker, frm, to):
        return [{"t": int((datetime.fromisoformat(b["t"]) - datetime(1970, 1, 1)).total_seconds() * 1000),
                 **{k: b[k] for k in "ohlcv"}} for b in got["m"].values() if frm <= b["t"] <= to]
    monkeypatch.setattr(massive, "get_agg_bars", _aggs)
    monkeypatch.setattr(bars_fetch, "_fetch_daily_yf", lambda t, timeout=20.0: got["asked"].append(t) or got["y"])
    monkeypatch.setattr(bars_fetch, "_expected_latest_session_yyyymmdd", lambda now=None: 99999999)
    # the Yahoo fill as it stands without the grouped proof (BARS_YF_TAIL_PROOF off / dry; the proof: test_daily_tail_proof.py)
    monkeypatch.setenv("BARS_YF_TAIL_PROOF", "0")
    got["want"] = lambda back: [b["t"] for n, b in sorted(m.items(), reverse=True) if n <= back] + [
        y[n]["t"] for n in all_[-2:]]
    return got


@pytest.mark.parametrize("ohlc, v, none", [
    ((2.0, 2.0, 2.0, 2.0), 0, True), ((2.0, 2.0, 2.0, 2.0), None, True),
    ((2.0, 2.0, 2.0, 2.0), 100, False),                          # it traded, at one price
    ((2.0, 2.1, 2.0, 2.0), 0, False),                            # it moved: a volume Yahoo has not got yet
])
def test_a_day_without_trades(ohlc, v, none):
    assert bars_fetch._no_trade({**dict(zip("ohlc", ohlc)), "v": v}) is none


@pytest.mark.parametrize("back", [8, 60, 300])
def test_yahoo_adds_no_day_inside_massives_answer_and_none_without_trades(thin, back):
    last = min(n for n in thin["m"] if n >= back)
    got = bars_fetch._delta_daily("THIN", _ymd(last))
    assert [b["t"] for b in got] == thin["want"](last) and thin["asked"]
    assert all(b["v"] for b in got)


def test_nor_in_a_whole_read(thin):
    got = bars_fetch._fetch_daily("THIN", 200)
    assert [b["t"] for b in got] == thin["want"](200 * 1.5 + 30)


@pytest.mark.parametrize("delta, key", [("_delta_daily", 40), ("_delta_weekly", 40), ("_delta_monthly", 120)])
def test_when_massive_says_nothing_and_our_newest_bar_is_old_nothing_is_written(thin, delta, key):
    thin["m"].clear()                                            # an error reads the same
    assert getattr(bars_fetch, delta)("THIN", _ymd(key)) == [] and thin["asked"] == []


def test_a_recent_one_yahoo_still_carries(thin):
    thin["m"].clear()
    last = _session(4)
    got = [b["t"] for b in bars_fetch._delta_daily("THIN", _ymd(last))]
    assert got and got[0] >= _day(last).strftime("%Y-%m-%d") and got[-1] == thin["y"][-1]["t"]


# ── another price basis ─────────────────────────────────────────────────────────────────────────────────────────

def _hold(sq, *bars, tf="D"):
    sq.put_bars("XLP", tf, list(bars), date_tf=True)


@pytest.mark.parametrize("close, whole", [(1.5, False), (1.529, False), (1.54, True), (1.46, True), (15.0, True)])
def test_a_series_on_another_basis_is_read_again_whole(vendor, store, monkeypatch, close, whole):
    monkeypatch.setattr(bars_fetch, "_fetch_daily_yf", lambda t, timeout=20.0: [])
    newest, before = _sessions(60)[0], _sessions(90, 61)[-1]
    _hold(store, dict(_bar(before, c=close), h=max(2.0, close)), _bar(newest))
    got = bars_fetch._delta_daily("XLP", _ymd(newest))
    assert (int(got[0]["t"].replace("-", "")) < _ymd(5000)) is whole
    assert got[-1]["t"] == _day(_sessions(10)[-1]).strftime("%Y-%m-%d")


def test_the_newest_bar_itself_is_no_evidence(vendor, store):
    """It may be a day kept as it stood in mid-session, and the delta replaces it."""
    newest, before = _sessions(60)[0], _sessions(90, 61)[-1]
    _hold(store, _bar(before), _bar(newest, c=1.9))
    assert bars_fetch._delta_daily("XLP", _ymd(newest))[0]["t"] == _day(newest).strftime("%Y-%m-%d")


def test_a_day_massive_does_not_hold_is_no_evidence(vendor, store):
    newest, b1, b2 = _sessions(60)[0], *_sessions(90, 61)[-2:]
    saturday = next(n for n in range(64, 80) if _day(n).weekday() == 5)
    store._conn().execute("INSERT INTO ohlcv(ticker,tf,ts,o,h,l,c,v) VALUES('XLP','D',?,9,9,9,9,1)", (_ymd(saturday),))
    _hold(store, _bar(_sessions(120, 81)[-1]), _bar(newest))
    assert len(bars_fetch._delta_daily("XLP", _ymd(newest))) == len(_sessions(60))


def test_within_the_usual_days_it_is_not_judged(vendor, store):
    _hold(store, dict(_bar(_session(6), c=15.0), h=15.0), _bar(_session(2)))
    assert len(bars_fetch._delta_daily("XLP", _ymd(_session(2)))) == len(_sessions(_session(2)))


def test_a_whole_read_that_is_only_yahoos_writes_nothing(thin, store):
    newest, before = (n for n in sorted(thin["m"]) if n > 40).__next__(), None
    before = sorted(n for n in thin["m"] if n > newest)[0]
    _hold(store, dict(_bar(before, c=15.0), h=15.0), _bar(newest))
    real, calls = massive.get_agg_bars, []

    def _once(*a):
        calls.append(a)
        return real(*a) if len(calls) == 1 else []
    massive.get_agg_bars = _once
    try:
        assert bars_fetch._delta_daily("XLP", _ymd(newest)) == [] and len(calls) == 2
    finally:
        massive.get_agg_bars = real


@pytest.mark.parametrize("plain", [0, 1])
def test_nor_one_whose_newest_bar_alone_is_a_plain_row(thin, store, monkeypatch, plain):
    """What Yahoo's whole answer looks like where Massive gave none: every row add-only, its newest perhaps not."""
    newest = min(n for n in thin["m"] if n > 40)
    before = min(n for n in thin["m"] if n > newest)
    _hold(store, dict(_bar(before, c=15.0), h=15.0), _bar(newest))
    rows = [store.AddOnlyBar(b) for b in thin["y"]]
    if plain:
        rows[-1] = dict(rows[-1])
    monkeypatch.setattr(bars_fetch, "_fetch_daily", lambda t, n, deep=False: rows)
    assert bars_fetch._delta_daily("XLP", _ymd(newest)) == []


@pytest.mark.parametrize("tf, delta", [("W", "_delta_weekly"), ("M", "_delta_monthly")])
@pytest.mark.parametrize("close, whole", [(1.5, False), (15.0, True)])
def test_weeks_and_months_too(vendor, store, monkeypatch, tf, delta, close, whole):
    monkeypatch.setattr(bars_fetch, "_fetch_daily_yf", lambda t, timeout=20.0: [])
    resample = bars_fetch._resample_weekly_iso if tf == "W" else bars_fetch._resample_monthly_iso
    keys = [p["t"] for p in resample([_bar(n) for n in _sessions(400)])]
    newest, before = (keys[-9], keys[-10]) if tf == "W" else (keys[-5], keys[-6])
    _hold(store, {"t": before, "o": 1.0, "h": 15.0, "l": 0.5, "c": close, "v": 1}, {"t": newest, "o": 1.0, "h": 2.0, "l": 0.5,
                                                                                  "c": 1.5, "v": 1}, tf=tf)
    got = getattr(bars_fetch, delta)("XLP", int(newest.replace("-", "")))
    assert (got[0]["t"] < _day(5000).strftime("%Y-%m-%d")) is whole
    assert whole or got[0]["t"] == newest
    assert all(b["t"] in keys for b in got if b["t"] >= keys[0]), "weeks stay weeks, months months"


# ── the live poll ───────────────────────────────────────────────────────────────────────────────────────────────

NOW = datetime(2026, 12, 10, 10, 0, tzinfo=bls._ET)               # a Thursday


def _row(sym, c=10.0, v=100, ymd=20261210):
    return (sym, ymd, c, c, c, c, v)


@pytest.fixture
def reach(store, monkeypatch):
    monkeypatch.setattr(bls, "_reach", {"running": False, "day": None, "found": 0, "asked": 0})
    monkeypatch.setattr(bls, "REACH_PAUSE_S", 0)
    monkeypatch.setattr(bls, "_in_daily_window", lambda now: True)
    asked = []
    monkeypatch.setattr(bars_fetch, "_bounded_date_delta", lambda s, tf, ts: asked.append(
        (s, tf, ts, bars_fetch._is_background_caller())))
    yield asked
    bars_fetch.set_background_caller(False)


def test_the_names_whose_daily_skips_the_previous_session_the_most_traded_first(store):
    for s, days in (("OK", [20261208, 20261209]), ("OLD", [20260504]), ("BIG", [20261208]), ("TODAY", [20261209, 20261210]),
                    ("HOLED", [20261204, 20261210]), ("OTHERDAY", [20260504])):
        store.put_bars(s, "D", [{"t": f"{d // 10000}-{d // 100 % 100:02d}-{d % 100:02d}", "o": 1, "h": 1, "l": 1, "c": 1, "v": 1}
                                for d in days], date_tf=True)
    rows = [_row("OK"), _row("OLD"), _row("BIG", v=10 ** 6), _row("TODAY"), _row("HOLED", c=20.0), _row("NEW"),
            _row("OTHERDAY", ymd=20261209)]
    assert bls._behind(rows, NOW) == [("BIG", 20261208), ("HOLED", 20261204), ("OLD", 20260504)]


@pytest.mark.parametrize("hour, minute, day, told", [(9, 59, None, False), (10, 0, None, True), (15, 0, None, True),
                                                     (15, 0, 20261210, False), (15, 0, 20261209, True)])
def test_they_are_told_once_a_day_well_after_the_open(store, monkeypatch, hour, minute, day, told):
    class _Clock(datetime):
        @classmethod
        def now(cls, tz=None):
            return NOW.replace(hour=hour, minute=minute)
    monkeypatch.setattr(bls, "datetime", _Clock)
    monkeypatch.setattr(bls, "_behind", lambda rows, now: [("XLP", 20260504)])
    import queue
    q, said = queue.Queue(), {"day": day}
    bls._report_behind(q, {"XLP": _row("XLP")}, said)
    bls._report_behind(q, {"XLP": _row("XLP")}, said)
    assert q.qsize() == int(told) and (not told or q.get() == ("behind", 20261210, [("XLP", 20260504)]))


def test_nothing_is_told_before_a_poll_has_rows(store, monkeypatch):
    class _Clock(datetime):
        @classmethod
        def now(cls, tz=None):
            return NOW.replace(hour=15)
    monkeypatch.setattr(bls, "datetime", _Clock)
    told = {}
    bls._report_behind(None, {}, told)
    assert told == {}, "...and the day is not used up by it"


def test_each_gets_the_long_delta_from_the_bar_before_todays_and_no_chart_waits_for_it(reach, monkeypatch):
    monkeypatch.setattr(bls, "REACH_MAX", 2)
    names = [("BIG", 20261208), ("HOLED", 20261204), ("OLD", 20260504)]
    bls._reach["running"] = True
    bls._reach_back(names, 20261210)
    assert reach == [("BIG", "D", 20261208, True), ("HOLED", "D", 20261204, True)]      # (the warm share of the slots)
    assert bls._reach["asked"] == 2 and bls._reach["running"] is False


def test_one_that_fails_does_not_end_it(reach, monkeypatch):
    monkeypatch.setattr(bars_fetch, "_bounded_date_delta", lambda s, tf, ts: reach.append(s) or (1 / 0 if s == "A" else None))
    bls._reach_back([("A", 1), ("B", 1)], 20261210)
    assert reach == ["A", "B"]


def test_it_ends_with_the_days_window(reach, monkeypatch):
    monkeypatch.setattr(bls, "_in_daily_window", lambda now: not reach)
    bls._reach_back([("A", 1), ("B", 1)], 20261210)
    assert [x[0] for x in reach] == ["A"]


def test_the_childs_report_starts_it_once_a_day(reach, monkeypatch):
    started = []
    monkeypatch.setattr(bls.threading, "Thread", lambda target, args, **k: type("T", (), {
        "start": lambda self: started.append(args)})())
    for _ in range(2):
        bls.apply_daily_report(("behind", 20261210, [("XLP", 20260504)]))
        bls._reach["running"] = False
    assert started == [([("XLP", 20260504)], 20261210)]
    bls.apply_daily_report(("behind", 20261211, [("XLP", 20260504)]))
    assert len(started) == 2


def test_the_child_reports_after_its_poll(store, monkeypatch):
    class _Stop(BaseException):
        pass

    class _Q:
        def put(self, x):
            pass
    seen = []
    monkeypatch.setattr(bls, "enabled", lambda: True)
    monkeypatch.setattr(bls, "_in_daily_window", lambda now: True)
    monkeypatch.setattr(bls, "_daily_poll_once", lambda last: last.update(A=1) or (1, {"A"}))
    monkeypatch.setattr(bls, "_report_behind", lambda q, last, told: seen.append(dict(last)))
    monkeypatch.setattr(bls.time, "sleep", lambda s: (_ for _ in ()).throw(_Stop()))
    with pytest.raises(_Stop):
        bls._daily_child(_Q(), 30)
    assert seen == [{"A": 1}]


# ── the worker's deltas ─────────────────────────────────────────────────────────────────────────────────────────

@pytest.fixture
def merge(monkeypatch):
    monkeypatch.setattr(data_sync, "_bump_merged_rev", lambda *a, **k: None)
    conn = sqlite3.connect(":memory:")
    conn.execute("ATTACH ':memory:' AS snap")
    for db in ("main", "snap"):
        conn.execute(f"CREATE TABLE {db}.ohlcv (ticker TEXT, tf TEXT, ts INTEGER, o REAL, h REAL, l REAL, c REAL, v INTEGER, "
                     "PRIMARY KEY (ticker, tf, ts))")
    data_sync._ensure_spike_keys(conn)                         # the merge's temp objects, as `_merge_ohlcv_from` makes them

    def _go(tf, held, sent):
        for db, keys in (("main", held), ("snap", sent)):
            conn.executemany(f"INSERT INTO {db}.ohlcv VALUES ('XLP', ?, ?, 1, 2, 0.5, 1.5, 100)", [(tf, k) for k in keys])
        data_sync._merge_pair(conn, "XLP", tf)
        return [r[0] for r in conn.execute("SELECT ts FROM main.ohlcv ORDER BY ts")]
    yield _go
    conn.close()


@pytest.mark.parametrize("tf, held, sent, want", [
    ("D", [20260504], [20260821, 20260824], [20260504]),                                        # a hole between: neither
    ("W", [20260501], [20260821, 20260828], [20260501]),
    ("M", [20260501], [20260801, 20260901], [20260501]),
    ("D", [20261124], [20261127, 20261130], [20261124]),                                        # (11-26 is a holiday)
    ("D", [20261125], [20261127, 20261130], [20261125, 20261127, 20261130]),                    # the very next session
    ("W", [20261030], [20261106, 20261113], [20261030, 20261106, 20261113]),
    ("M", [20261001], [20261101], [20261001, 20261101]),
    ("M", [20251201], [20260101], [20251201, 20260101]),
    ("D", [5], [1700000000], [5, 1700000000]),                                                  # (keys that are no dates)
    ("D", [20260820], [20260820, 20260821, 20260824], [20260820, 20260821, 20260824]),          # it reaches what is held
    ("D", [20260820], [20260504, 20260821], [20260820, 20260821]),                              # (nothing inside is added)
    ("D", [], [20260821, 20260824], [20260821, 20260824]),                                      # nothing held yet
])
def test_a_delta_that_does_not_reach_what_is_held_is_not_added(merge, tf, held, sent, want):
    assert merge(tf, held, sent) == want
