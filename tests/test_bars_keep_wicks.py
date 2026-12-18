"""A later vendor read never lengthens a finished bar's wick (2026-12-10: the 12-07 11:25 ET print on SPY, META, CRWD).
A real bars.db; the clock is pinned."""
from datetime import datetime
from zoneinfo import ZoneInfo

import pytest

from api.services import bars_fetch, bars_sqlite as bs, spike_repair

ET = ZoneInfo("America/New_York")
D0, D1 = (2026, 12, 7), (2026, 12, 8)
NOW = datetime(*D1, 8, 30, tzinfo=ET)


def ts(h, m, d=D0):
    return int(datetime(*d, h, m, tzinfo=ET).timestamp())


T = ts(11, 15)
SPY = {"t": T, "o": 721.47, "h": 721.99, "l": 720.31, "c": 720.3299, "v": 861969}
BAD = {**SPY, "h": 724.02, "v": 862872}


class _Clock(datetime):
    at = NOW

    @classmethod
    def now(cls, tz=None):
        return cls.at.astimezone(tz) if tz else cls.at.replace(tzinfo=None)


@pytest.fixture
def sq(tmp_path, monkeypatch):
    monkeypatch.setattr(bs, "_DB_PATH", str(tmp_path / "bars.db"))
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.delenv("BARS_KEEP_WICKS", raising=False)
    monkeypatch.setattr(_Clock, "at", NOW)
    monkeypatch.setattr(bs, "datetime", _Clock)
    bs.bump_db_epoch()
    bs.init_db()
    bs.put_bars("SPY", "15", [SPY, {**SPY, "t": ts(15, 45)}])          # (the newest bar is another)
    yield bs
    bs.bump_db_epoch()


def bar(t=T, tf="15", sym="SPY"):
    return next((dict(zip("ohlcv", r[1:6])) for r in bs.get_bars_since(sym, tf, t - 1) if int(r[0]) == t), None)


def read(sym, tf, rows, **kw):
    """What a vendor read stores, as every fetch does."""
    with bs.provider_check(NOW.timestamp()):
        return bs.put_bars(sym, tf, rows, **kw)


def put(**px):
    return read("SPY", "15", [{**SPY, **px}])


def only(b):
    return {k: b[k] for k in "ohlcv"}


# ---- an earlier day ----------------------------------------------------------------------------------------------

@pytest.mark.parametrize("px", [dict(h=724.02, v=862872), dict(l=644.385), dict(h=724.02, l=700.0), dict(h=724.02, v=9 * 10 ** 6),
                                dict(h=721.9901)])
def test_a_longer_wick_on_the_same_open_and_close_is_not_written(sq, px):
    assert put(**px) == 1
    assert bar() == only(SPY)


@pytest.mark.parametrize("px", [dict(h=721.5), dict(l=720.32), dict(v=5), dict(h=724.02, c=720.34), dict(h=724.02, o=721.48),
                                dict(h=721.5, c=720.5, v=1)])
def test_any_other_correction_is(sq, px):
    put(**px)
    assert bar() == only({**SPY, **px})


def test_a_difference_under_four_decimals_is_no_longer_wick(sq):
    put(h=721.99004, v=7)
    assert bar()["v"] == 7


def test_one_longer_on_one_side_and_shorter_on_the_other_stays(sq):
    put(h=721.5, l=700.0)
    assert bar() == only(SPY)


def test_the_rest_of_the_write_lands(sq):
    more = [{**SPY, "t": T + 900, "h": 722.5}, {**SPY, "t": T + 1800}]
    bs.put_bars("SPY", "15", [{**SPY, "t": T + 900}])
    rev = bs.series_meta("SPY", "15")["rev"]
    assert read("SPY", "15", [BAD, *more]) == 3
    assert bar() == only(SPY) and bar(T + 900) == only(SPY) and bar(T + 1800) == only(SPY)
    assert bs.series_meta("SPY", "15")["rev"] != rev


def test_a_write_that_changes_nothing_moves_no_revision(sq):
    m = bs.series_meta("SPY", "15")
    assert put(h=724.02) == 1
    after = bs.series_meta("SPY", "15")
    assert (after["rev"], after["history_rev"]) == (m["rev"], m["history_rev"]) and not bs._conn().in_transaction


@pytest.mark.parametrize("kw", [{}, {"checked_at": NOW.timestamp()}])
def test_a_repair_is_not_held_to_it(sq, kw):
    """The settle (its own check: however late it runs, tests/test_bars_live_settle.py) and the reseal reconcile; a
    correction that names no check."""
    assert bs.put_bars("SPY", "15", [BAD], **kw) == 1 and bar() == only(BAD)


def test_a_read_on_another_thread_or_after_it_is_not_taken_for_one(sq):
    put(h=724.02)
    assert bar() == only(SPY)
    bs.put_bars("SPY", "15", [BAD])
    assert bar() == only(BAD)


@pytest.mark.parametrize("tf", ["1", "5", "15", "30", "60"])
def test_every_intraday_timeframe(sq, tf):
    t = ts(10, 30)
    bs.put_bars("QQQ", tf, [{**SPY, "t": t}, {**SPY, "t": ts(15, 30)}])
    read("QQQ", tf, [{**BAD, "t": t}])
    assert bar(t, tf, "QQQ") == only(SPY)


def test_dailies_are_not_judged(sq):
    for h in (721.99, 724.02):
        read("SPY", "D", [{**SPY, "t": "2026-12-07", "h": h}], date_tf=True)
    assert bs.get_bars("SPY", "D", 5)[0][2] == 724.02


def test_add_only_writes_are_as_they_were(sq):
    assert read("SPY", "15", [BAD, {**BAD, "t": T + 900}], on_conflict="ignore") == 2
    assert bar() == only(SPY) and bar(T + 900) == only(BAD)


def test_the_series_newest_bar_may_have_been_caught_forming(sq):
    t = ts(15, 45)
    read("SPY", "15", [{**BAD, "t": t}])
    assert bar(t) == only(BAD)


def test_today_is_todays(sq):
    for t in (ts(4, 0, D1), ts(8, 0, D1)):
        bs.put_bars("SPY", "15", [{**SPY, "t": t}])
    read("SPY", "15", [{**BAD, "t": ts(4, 0, D1)}])
    assert bar(ts(4, 0, D1)) == only(BAD)


def test_at_midnight_yesterday_is_an_earlier_day(sq, monkeypatch):
    monkeypatch.setattr(_Clock, "at", datetime(*D0, 23, 59, tzinfo=ET))
    put(h=723.0)
    assert bar()["h"] == 723.0, "the same evening: the settle's word"
    monkeypatch.setattr(_Clock, "at", datetime(*D1, 0, 1, tzinfo=ET))
    put(h=724.02)
    assert bar()["h"] == 723.0


def test_the_identical_bars_of_a_re_read_cost_no_rounding(sq, monkeypatch):
    calls = []
    monkeypatch.setattr(bs, "round", lambda *a: calls.append(a) or round(*a), raising=False)
    row = ("SPY", "15", T, 721.47, 721.99, 720.31, 720.3299, 9)
    assert bs._without_late_wicks(bs._conn(), "SPY", "15", [row]) == [row] and calls == []
    assert bs._without_late_wicks(bs._conn(), "SPY", "15", [row[:4] + (724.02,) + row[5:]]) == [] and len(calls) == 8


def test_how_many_were_kept_is_in_the_status(sq, monkeypatch):
    from api.services import bars_live_store as bls
    monkeypatch.setattr(bs, "_kept_wicks", {"rows": 0, "writes": 0})
    read("SPY", "15", [BAD, {**BAD, "t": ts(15, 45)}])
    put(h=725.0)
    assert bls.status()["kept_wicks"] == {"rows": 2, "writes": 2, "recorded": 2}     # (2026-12-18) and recorded


def test_off(sq, monkeypatch):
    monkeypatch.setenv("BARS_KEEP_WICKS", "0")
    put(h=724.02)
    assert bar()["h"] == 724.02


def test_what_cannot_be_read_leaves_the_write_as_it_is(sq, monkeypatch):
    monkeypatch.setattr(spike_repair, "repaired_keys", lambda *a: 1 / 0)
    assert put(h=724.02) == 1 and bar()["h"] == 724.02


def test_a_stored_bar_without_a_price_is_replaced(sq):
    c = bs._conn()
    c.execute("UPDATE ohlcv SET h=NULL WHERE ticker='SPY' AND ts=?", (T,))
    c.commit()
    put(h=724.02)
    assert bar()["h"] == 724.02


# ---- a bar the spike repair changed ------------------------------------------------------------------------------

@pytest.mark.parametrize("src, tf, t, kept", [
    ("5", "5", ts(11, 25), True), ("5", "15", T, True), ("5", "30", ts(11, 0), True), ("5", "60", ts(10, 30), True),
    ("15", "5", ts(11, 25), False), ("5", "15", ts(11, 30), False), ("5", "15", ts(11, 0), False)])
def test_a_repaired_bar_and_every_longer_one_over_it(sq, monkeypatch, src, tf, t, kept):
    """The same evening, on another open and close: nothing lengthens it."""
    monkeypatch.setattr(_Clock, "at", datetime(*D0, 22, 0, tzinfo=ET))
    b = {**SPY, "t": t}
    bs.put_bars("QQQ", tf, [b, {**SPY, "t": ts(15, 30)}])
    spike_repair.record_keys("QQQ", src, [ts(11, 25) if src == "5" else T], 1.0)
    read("QQQ", tf, [{**b, "h": 730.0, "c": 720.4}])
    assert bar(t, tf, "QQQ") == (only(b) if kept else only({**b, "h": 730.0, "c": 720.4}))


@pytest.mark.parametrize("ro, rc, kept", [
    (1.0, 1.0, True), (1.004, 1.004, True), (0.996, 0.996, True),         # within 0.5%: the same price
    (1.006, 1.006, False), (0.994, 0.994, False), (10.0, 10.0, False), (0.1, 0.1, False),   # one ratio: a re-basing
    (1.0, 1.01, True), (1.0, 0.99, True), (1.0, 1.5, True),             # (review) the close alone moved: no re-basing
    (1.02, 1.04, True)])                                                 # two ratios: no re-basing either
def test_a_repaired_bar_is_the_reads_only_on_a_real_change_of_scale(sq, ro, rc, kept):
    """A reverse split: the re-read moves every bar of the series by ONE ratio, and a repaired one left behind would be
    a spike. (review of #4653) A close the vendor corrected alone, its aggregate still holding the bad print, is no
    change of scale: the wick stays repaired."""
    b = {"t": T, "o": 199.5, "h": 200.5, "l": 199.0, "c": 200.0, "v": 10}
    bs.put_bars("QQQ", "15", [b, {**b, "t": ts(15, 45)}])
    spike_repair.record_keys("QQQ", "15", [T], 1.0)
    o, c = round(b["o"] * ro, 4), round(b["c"] * rc, 4)
    new = {**b, "o": o, "h": max(o, c) + 300, "l": min(o, c) - 5, "c": c}
    read("QQQ", "15", [new])
    assert bar(T, "15", "QQQ") == only(b if kept else new)


def test_a_reverse_split_moves_the_repaired_bar_with_its_neighbours(sq):
    b = {"t": T, "o": 1.0, "h": 1.01, "l": 0.99, "c": 1.0, "v": 1000}
    old = [{**b, "t": T + 900 * i} for i in range(4)]
    bs.put_bars("QQQ", "15", old)
    spike_repair.record_keys("QQQ", "15", [T + 900], 1.0)
    new = [{**x, **{k: x[k] * 10 for k in "ohlc"}, "v": 100} for x in old]
    read("QQQ", "15", new)
    assert [bar(x["t"], "15", "QQQ") for x in new] == [only(x) for x in new]


def test_the_repair_itself_is_written(sq, monkeypatch):
    monkeypatch.setattr(_Clock, "at", datetime(*D0, 22, 0, tzinfo=ET))
    bs.put_bars("QQQ", "5", [{**BAD, "t": ts(11, 25)}, {**SPY, "t": ts(15, 55)}])
    spike_repair.record_keys("QQQ", "5", [ts(11, 25)], 1.0)
    read("QQQ", "5", [{**SPY, "t": ts(11, 25)}])
    assert bar(ts(11, 25), "5", "QQQ") == only(SPY)


# ---- the heal that did it ----------------------------------------------------------------------------------------

def session(d, step=15, px=100.0):
    return [{"t": t, "o": px, "h": px + 1, "l": px - 1, "c": px + 0.5, "v": 1000}
            for t in range(ts(4, 0, d), ts(20, 0, d), step * 60)]


@pytest.mark.parametrize("tail_only", [True, False])
@pytest.mark.parametrize("tf", ["30", "60"])
def test_a_30m_or_60m_heal_leaves_the_finished_15m_alone(sq, monkeypatch, tf, tail_only):
    """It wrote the vendor's whole 15m window over the stored one: a day of it, or up to 14."""
    monkeypatch.setenv("BARS_KEEP_WICKS", "0")                     # (its own rule, not the write's)
    days = [(2026, 12, 4), D0]
    base = [b for d in days for b in session(d)]
    hole = ts(12, 0, days[0])
    bs.put_bars("QQQ", "15", [b for b in base if b["t"] != hole])
    bs.put_bars("QQQ", tf, bars_fetch._resample_derived(tf, base))
    late = ts(19, 45)
    vendor = [{**b, "h": b["h"] + 7, "v": b["v"] + 50} for b in base] + session(D1)[:18]
    monkeypatch.setattr(bars_fetch._time, "time", lambda: NOW.timestamp())

    class _Utc(datetime):
        @classmethod
        def utcnow(cls):
            return NOW.astimezone(ZoneInfo("UTC")).replace(tzinfo=None)
    monkeypatch.setattr(bars_fetch, "datetime", _Utc)
    monkeypatch.setattr(bars_fetch, "_get_client", lambda: type("C", (), {"_api_key": "k"})())
    monkeypatch.setattr(bars_fetch, "_is_intraday_stale", lambda rows: False)
    monkeypatch.setattr(bars_fetch, "_paginate_massive_aggs",
                        lambda client, url: [{**b, "t": b["t"] * 1000} for b in vendor])
    bars_fetch._delta_intraday("QQQ", tf, bs.get_last_ts("QQQ", tf), tail_only=tail_only)
    got = {int(r[0]): r for r in bs.get_bars_since("QQQ", "15", 0)}
    floor = bs.history_floor("15", late)
    for b in base:
        if b["t"] != hole and b["t"] <= floor:
            assert got[b["t"]][2] == b["h"] and got[b["t"]][5] == b["v"], "finished: as it was"
        else:
            assert got[b["t"]][2] == b["h"] + 7, "the hole is filled, the last 8 hours are the vendor's"
    assert all(b["t"] in got for b in session(D1)[:18]), "and today is read"


def test_the_first_15m_of_a_series_is_stored_whole(sq, monkeypatch):
    base = session(D0)
    bs.put_bars("QQQ", "60", bars_fetch._resample_derived("60", base))
    monkeypatch.setattr(bars_fetch, "_get_client", lambda: type("C", (), {"_api_key": "k"})())
    monkeypatch.setattr(bars_fetch, "_is_intraday_stale", lambda rows: False)
    monkeypatch.setattr(bars_fetch, "_paginate_massive_aggs", lambda client, url: [{**b, "t": b["t"] * 1000} for b in base])
    bars_fetch._delta_intraday("QQQ", "60", bs.get_last_ts("QQQ", "60"))
    assert len(bs.get_bars_since("QQQ", "15", 0)) == len(base)
