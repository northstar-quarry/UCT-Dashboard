"""A derived bar that lacks one of its own 5m bars is rebuilt at night (2026-12-10). A real bars.db in a temp dir, no vendor.
Prices synthetic."""
from datetime import timedelta

import pytest

from api.services import bars_fetch, bars_live_store as bls, bars_night_fill as nf, derived_check as dc
from api.services import reseal_backfill as rb
from tests.test_bars_night_fill import AT, D0, D1, NIGHT, env, everything, five, seed, stored, ts  # noqa: F401 -- `env` is a fixture

LOST = ts(10, 20, D1)
W = (ts(4, 0, D1), ts(20, 0, D1))


@pytest.fixture
def sq(env, monkeypatch):
    s, _v = env
    monkeypatch.setenv("BARS_LIVE_DERIVE_CHECK", "1")
    monkeypatch.setenv("BARS_NIGHT_FILL", "0")
    dc._reset_for_tests()
    yield s
    dc._reset_for_tests()


def vols(day):
    """`five` with volumes no two of which, nor any run of them, look alike."""
    return [{**b, "v": 1000 + (i * 7919) % 5003 * 10} for i, b in enumerate(five(day))]


def short(sq, sym="XYZ", day=D1, lost=LOST):
    """The 5m series whole, the bars built from it without `lost`."""
    rows = vols(day)
    sq.put_bars(sym, "5", [b for b in rows if b["t"] != lost])
    part = [b for b in rows if b["t"] != lost]
    f15 = bars_fetch._resample_derived("15", part)
    sq.put_bars(sym, "15", f15)
    for tf in ("30", "60"):
        sq.put_bars(sym, tf, bars_fetch._resample_derived(tf, f15))
    sq.put_bars(sym, "5", rows)
    w15 = bars_fetch._resample_derived("15", rows)
    return {"15": w15, "30": bars_fetch._resample_derived("30", w15), "60": bars_fetch._resample_derived("60", w15)}


def same(sq, sym, want):
    return {tf: {t: r[4] for t, r in stored(sq, sym, tf).items()} == {b["t"]: b["v"] for b in rows} for tf, rows in want.items()}


def test_the_hour_that_lost_a_bar_is_rebuilt_on_every_timeframe(sq):
    want = short(sq)
    assert same(sq, "XYZ", want) == {"15": False, "30": False, "60": False}
    others = {tf: {t: r for t, r in stored(sq, "XYZ", tf).items() if not t <= LOST < t + int(tf) * 60} for tf in want}
    assert dc.check("XYZ", *W) == 3
    assert same(sq, "XYZ", want) == {"15": True, "30": True, "60": True}
    for tf, rows in others.items():
        assert {t: stored(sq, "XYZ", tf)[t] for t in rows} == rows, "every other bar is exactly as it was"
    assert dc.check("XYZ", *W) == 0


def test_the_browser_is_told(sq):
    short(sq)
    rev = sq.series_meta("XYZ", "60")["rev"]
    dc.check("XYZ", *W)
    assert sq.series_meta("XYZ", "60")["rev"] > rev


def test_it_can_be_put_back(sq):
    short(sq)
    was = {tf: stored(sq, "XYZ", tf) for tf in ("15", "30", "60")}
    dc.check("XYZ", *W)
    out = rb.restore_changes("XYZ")
    assert out["restored"] == {"15": 1, "30": 1, "60": 1}
    assert {tf: stored(sq, "XYZ", tf) for tf in was} == was


def test_prices_keep_the_stores_grain(sq):
    rows = [{**b, "h": b["h"] + 0.000049} for b in vols(D1)]
    f15 = bars_fetch._resample_derived("15", [b for b in rows if b["t"] != LOST])
    sq.put_bars("XYZ", "5", rows)
    sq.put_bars("XYZ", "15", f15)
    dc.check("XYZ", *W)
    r = stored(sq, "XYZ", "15")[ts(10, 15, D1)]
    assert all(round(x, 4) == x for x in r[:4])


@pytest.mark.parametrize("change", [
    lambda b: {**b, "v": b["v"] + 900_000},                       # the bar holds more than its own 5m bars
    lambda b: {**b, "v": b["v"] - 777},                           # less, but by no 5m bar's volume
    lambda b: {**b, "h": b["h"] + 0.5},                           # it reached higher than they did
    lambda b: {**b, "l": b["l"] - 0.5},
    lambda b: {**b, "c": b["c"] - 0.05},                          # the same volume at another close
])
def test_any_other_difference_is_left(sq, change):
    rows = vols(D1)
    seed(sq, "XYZ", rows)
    t = ts(9, 30, D1)
    for tf in ("15", "30", "60"):
        o, h, l, c, v = stored(sq, "XYZ", tf)[t]
        sq.put_bars("XYZ", tf, [change({"t": t, "o": o, "h": h, "l": l, "c": c, "v": v})])
    was = everything(sq)
    assert dc.check("XYZ", *W) == 0 and everything(sq) == was


@pytest.mark.parametrize("dh,dl", [(5, 0), (0, 5)])
def test_a_lost_bar_in_one_that_reached_further_is_left(sq, dh, dl):
    short(sq)
    t = ts(9, 30, D1)
    o, h, l, c, v = stored(sq, "XYZ", "60")[t]
    sq.put_bars("XYZ", "60", [{"t": t, "o": o, "h": h + dh, "l": l - dl, "c": c, "v": v}])
    assert dc.check("XYZ", *W) == 2
    assert stored(sq, "XYZ", "60")[t] == (o, h + dh, l - dl, c, v)


def test_a_loss_the_settle_would_call_nothing_is_left(sq):
    """Under 2% of the hour, as the settle measures; the same 5m bar is far more of its own 15m."""
    short(sq, lost=ts(13, 5, D1))
    was = stored(sq, "XYZ", "60")
    assert dc.check("XYZ", *W) >= 1 and stored(sq, "XYZ", "60") == was


def test_a_bar_whose_5m_bars_are_all_missing_from_it_is_not_this(sq):
    rows = vols(D1)
    seed(sq, "XYZ", rows)
    t = ts(9, 30, D1)
    o, h, l, c, v = stored(sq, "XYZ", "15")[t]
    sq.put_bars("XYZ", "15", [{"t": t, "o": o, "h": h, "l": l, "c": c, "v": 0}])
    dc.check("XYZ", *W)
    assert stored(sq, "XYZ", "15")[t][4] == 0


def test_a_series_not_held_is_not_started_and_a_bar_not_held_not_added(sq):
    rows = vols(D1)
    sq.put_bars("XYZ", "5", rows)
    f15 = bars_fetch._resample_derived("15", rows)
    sq.put_bars("XYZ", "15", f15[3:])
    was = everything(sq)
    assert dc.check("XYZ", *W) == 0 and everything(sq) == was
    assert dc.check("NONE", *W) == 0


def test_two_neighbouring_bars_lost(sq):
    rows = vols(D1)
    two = {LOST, LOST + 300}
    f15 = bars_fetch._resample_derived("15", [b for b in rows if b["t"] not in two])
    sq.put_bars("XYZ", "5", rows)
    sq.put_bars("XYZ", "15", f15)
    assert dc.check("XYZ", *W) == 1


# ---- the night ----------------------------------------------------------------------------------------------------

def test_due_once_the_settle_is_done_and_once(sq, monkeypatch):
    assert dc.due(AT) == [NIGHT, 0, "on"]
    dc.run(dc.due(AT), clock=lambda: AT)
    assert dc.due(AT) is None
    monkeypatch.setattr(bls, "_settle_due", lambda now: False)
    monkeypatch.setitem(bls._settle, "done_ymd", NIGHT + 1)
    assert dc.due(AT) == [NIGHT + 1, 0, "on"]


def test_it_waits_for_the_fill_and_follows_it(sq, monkeypatch):
    assert dc.due(AT) is not None
    monkeypatch.setattr(nf, "due", lambda now: NIGHT)
    assert dc.due(AT) is None
    monkeypatch.setattr(nf, "due", lambda now: None)
    dc.run(dc.due(AT), clock=lambda: AT)
    assert dc.due(AT) is None
    monkeypatch.setattr(nf, "_load", lambda night, how: {"inserted": 12})
    assert dc.due(AT) == [NIGHT, 12, "on"], "bars filled since: the ones built from them are looked at again"


def test_never_in_the_day_and_never_beside_the_settle(sq, monkeypatch):
    for h in (4, 9, 12, 16, 20):
        assert dc.due(AT.replace(hour=h, minute=0)) is None, h
    assert dc.due(AT + timedelta(hours=5)) == [NIGHT, 0, "on"], "03:00"
    monkeypatch.setitem(bls._settle, "done_ymd", 0)
    assert dc.due(AT) is None
    monkeypatch.setitem(bls._settle, "done_ymd", NIGHT)
    monkeypatch.setitem(bls._settle, "running", True)
    assert dc.due(AT) is None
    monkeypatch.setitem(bls._settle, "running", False)
    monkeypatch.setenv("BARS_LIVE_DERIVE_CHECK", "0")
    assert dc.due(AT) is None


def test_a_night_rebuilds_every_ticker_of_the_last_two_sessions(sq):
    a, b = short(sq, "AAA"), short(sq, "BBB", D0, ts(13, 10, D0))
    sq.put_bars("BBB", "5", vols(D1))
    out = dc.run([NIGHT, 0], clock=lambda: AT)
    assert out["tickers"] == 2 and out["rewritten"] == 6 and out["ended"] == "done"
    assert all(same(sq, "AAA", a).values()) and all(same(sq, "BBB", b).values())


def test_one_tickers_fault_is_not_the_nights(sq, monkeypatch):
    short(sq, "AAA"), short(sq, "BBB")
    real = dc.check
    monkeypatch.setattr(dc, "check", lambda s, lo, hi: 1 / 0 if s == "AAA" else real(s, lo, hi))
    assert dc.run([NIGHT, 0], clock=lambda: AT)["rewritten"] == 3


def test_the_morning_cuts_it_and_it_starts_again(sq):
    short(sq, "AAA"), short(sq, "BBB")
    out = dc.run([NIGHT, 0], clock=lambda: AT.replace(hour=12))
    assert out["ended"] == "out of time" and out["rewritten"] == 0
    assert dc.due(AT) == [NIGHT, 0, "on"]


@pytest.mark.parametrize("value", [None, "", "dry", "DRY", "maybe"])
def test_dry_is_the_default_it_says_each_bar_and_writes_nothing(sq, monkeypatch, caplog, value):
    want = short(sq)
    was = {tf: stored(sq, "XYZ", tf) for tf in want}
    all_rows = everything(sq)
    monkeypatch.delenv("BARS_LIVE_DERIVE_CHECK") if value is None else monkeypatch.setenv("BARS_LIVE_DERIVE_CHECK", value)
    assert dc.due(AT) == [NIGHT, 0, "dry"]
    with caplog.at_level("INFO"):
        out = dc.run(dc.due(AT), clock=lambda: AT)
    assert out["rewritten"] == 3 and out["mode"] == "dry" and everything(sq) == all_rows
    tables = {r[0] for r in sq._conn().execute("SELECT name FROM sqlite_master WHERE type='table'")}
    assert "reseal_changes" not in tables
    t = ts(9, 30, D1)
    o, h, l, c, v = was["60"][t]
    whole = next(b for b in want["60"] if b["t"] == t)
    said = [r.getMessage() for r in caplog.records if "derived-check" in r.getMessage()]
    assert len(said) == 4
    assert (f"[derived-check] (dry) XYZ 60m 2026-12-10 09:30 ET: o {o:.8g} h {h:.8g} l {l:.8g} c {c:.8g} v {v} -> "
            f"o {whole['o']:.8g} h {whole['h']:.8g} l {whole['l']:.8g} c {whole['c']:.8g} v {whole['v']}") in said
    assert said[-1] == "[derived-check] (dry) 20261210 done: 1 tickers, 3 bars would be rebuilt"
    assert dc.due(AT) is None
    monkeypatch.setenv("BARS_LIVE_DERIVE_CHECK", "1")
    dc.run(dc.due(AT), clock=lambda: AT)
    assert same(sq, "XYZ", want) == {"15": True, "30": True, "60": True}, "turned on the same night, it does it"


def test_the_settle_loop_runs_it(sq, monkeypatch):
    ran: list = []

    class Stop(BaseException):
        pass
    naps = iter([None])

    def nap(_s):
        try:
            next(naps)
        except StopIteration:
            raise Stop from None
    monkeypatch.setattr(bls.time, "sleep", nap)
    monkeypatch.setattr(bls, "_settle_due", lambda now: False)
    monkeypatch.setattr(bls, "resume_cut_pass", lambda now: None)
    monkeypatch.setattr(bls, "_halfday_backfill_due", lambda now: False)
    monkeypatch.setattr(nf, "due", lambda now: None)
    monkeypatch.setattr(dc, "due", lambda now: [NIGHT, 0])
    monkeypatch.setattr(dc, "run", ran.append)
    with pytest.raises(Stop):
        bls._settle_loop()
    assert ran == [[NIGHT, 0]]
