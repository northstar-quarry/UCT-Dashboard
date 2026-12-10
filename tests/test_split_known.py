"""A chart's first answer already knows its ticker's splits (2026-12-10): the vendor's list and FMP's saved answers are on
the pod's disk, not in one process' memory; and a weekly or monthly chart is never rescaled against its own daily.
Invented prices."""
from __future__ import annotations

from datetime import date, timedelta

import pytest

from api.services import bars_fetch
from api.services import bars_sanitize as san
from api.services import bars_sqlite as bs
from api.services import reference_corp_actions as rca
from api.services import split_known as sk
from tests.test_intraday_split_heal_basis import store  # noqa: F401 -- fixture

SPLIT = date(2026, 11, 2)                      # 1-for-6


def weekdays(n, end=date(2026, 11, 20)):
    out, d = [], end
    while len(out) < n:
        if d.weekday() < 5:
            out.append(d)
        d -= timedelta(days=1)
    return out[::-1]


def truth(n=90):
    return [{"t": d.isoformat(), "o": 60.0 + i % 4, "h": 66.0, "l": 58.0, "c": 60.0 + i % 5, "v": 6000 + i}
            for i, d in enumerate(weekdays(n))]


def raw(bars, split=SPLIT, f=1 / 6):
    return [{**b, **{k: round(b[k] * f, 4) for k in "ohlc"}} if b["t"] < split.isoformat() else dict(b) for b in bars]


@pytest.fixture
def pod(store, monkeypatch):
    monkeypatch.setenv("DATA_DIR", str(store))
    monkeypatch.delenv("BARS_SPLIT_KNOWN", raising=False)
    monkeypatch.setattr(san, "_today_et", lambda: date(2026, 11, 20))
    warmed: list = []
    monkeypatch.setattr(san, "_warm_meta", warmed.append)
    rows = [{"ticker": "SMU", "execution_date": SPLIT.isoformat(), "split_from": 6, "split_to": 1}]
    calls: list = []

    def listed(lo, hi, timeout=None):
        calls.append((lo, hi))
        if rows and isinstance(rows[0], Exception):
            raise rows[0]
        return [r for r in rows if lo <= r["execution_date"] <= hi]
    monkeypatch.setattr(rca, "fetch_confirmed_splits_strict", listed)

    def restart():
        sk._memo.clear()
        sk._local.__dict__.clear()
        san._META_CACHE.clear()
        san._BUILT_CACHE.clear()
    restart()
    yield rows, calls, warmed, restart
    restart()


def closes(bars):
    return [b["c"] for b in bars]


def right(got, want):
    return len(got) == len(want) and all(abs(a / b - 1) < 1e-3 for a, b in zip(closes(got), closes(want)))


def test_the_first_answer_after_a_restart_is_on_todays_scale(pod):
    rows, calls, _w, restart = pod
    want = truth()
    assert not right(san.sanitize_daily_bars("SMU", raw(want), "D"), want), "nothing known yet: as stored"
    restart()
    sk.refresh(date(2026, 11, 20))
    n = len(calls)
    assert right(san.sanitize_daily_bars("SMU", raw(want), "D"), want)
    restart()
    assert right(san.sanitize_daily_bars("SMU", raw(want), "D"), want)
    assert len(calls) == n, "a chart never asks the vendor"


def test_a_split_newer_than_the_weeks_old_fmp_answer_is_known(pod):
    san._META_CACHE.set(san._META_KEY.format("SMU"), {"ipo": None, "splits": [("2026-09-22", 0.25)], "spinoffs": []}, ttl=3600)
    sk.refresh(date(2026, 11, 20))
    assert right(san.sanitize_daily_bars("SMU", raw(truth()), "D"), truth())


def test_one_split_both_vendors_list_is_applied_once(pod):
    sk.refresh(date(2026, 11, 20))
    assert sk.splits("SMU", [("2026-11-06", 0.1667)]) == [("2026-11-06", 0.1667)]
    assert len(sk.splits("SMU", [("2026-05-06", 1 / 6)])) == 2 and len(sk.splits("SMU", [(SPLIT.isoformat(), 0.5)])) == 2
    san._META_CACHE.set(san._META_KEY.format("SMU"), {"ipo": None, "splits": [("2026-11-04", 1 / 6)], "spinoffs": []}, ttl=3600)
    assert right(san.sanitize_daily_bars("SMU", raw(truth()), "D"), truth())


def test_the_vendors_class_share_spelling(pod):
    rows, *_ = pod
    rows[0]["ticker"] = "BRK.B"
    sk.refresh(date(2026, 11, 20))
    assert sk.splits("BRK-B") == sk.splits("BRK.B") == [(SPLIT.isoformat(), pytest.approx(1 / 6))]


def test_fmps_answer_outlives_the_process(pod, monkeypatch):
    _rows, _c, warmed, restart = pod
    meta = {"ipo": "2025-01-02", "splits": [(SPLIT.isoformat(), 1 / 6)], "spinoffs": [("2020-01-02", 1.128)]}
    sk.save_answer("SMU", meta)
    restart()
    assert san._meta_cached("SMU") == meta and warmed == []
    later = sk.time.time() + san._META_TTL + 60
    restart()
    monkeypatch.setattr(sk.time, "time", lambda: later)
    assert san._meta_cached("SMU") == meta and warmed == ["SMU"], "past its week it still serves, and is asked again"
    assert san._meta_cached("NEW") is None and warmed == ["SMU", "NEW"]


def test_a_successful_warm_saves_it_and_a_refused_one_does_not(store, monkeypatch):
    monkeypatch.setenv("DATA_DIR", str(store))
    sk._memo.clear(), sk._local.__dict__.clear(), san._META_CACHE.clear()

    class Now:
        def submit(self, fn):
            fn()
    monkeypatch.setattr(san, "_warm_pool", Now())
    monkeypatch.setattr(san, "_warm_gate_open", lambda: True)
    monkeypatch.setattr(san, "_fetch_meta", lambda t: {"ipo": None, "splits": [("2026-11-02", 0.5)], "spinoffs": []})
    san._warm_meta("AAA")

    def refused(_t):
        raise san.MetaUnavailable("429")
    monkeypatch.setattr(san, "_fetch_meta", refused)
    san._warm_meta("BBB")
    sk._memo.clear()
    assert sk.known("AAA")["meta"]["splits"] == [("2026-11-02", 0.5)] and sk.known("BBB")["meta"] is None
    san._META_CACHE.clear()
    san._warm_paused_until = san._warm_fail_streak = 0


def test_a_list_that_could_not_be_read_leaves_the_last_one(pod):
    rows, _c, _w, restart = pod
    sk.refresh(date(2026, 11, 20))
    rows.insert(0, RuntimeError("503"))
    with pytest.raises(RuntimeError):
        sk.refresh(date(2026, 11, 20))
    restart()
    assert sk.splits("SMU")


def test_a_split_the_vendor_took_back_is_forgotten(pod):
    rows, _c, _w, restart = pod
    sk.refresh(date(2026, 11, 20))
    rows.clear()
    sk.refresh(date(2026, 11, 20))
    restart()
    assert sk.splits("SMU") == []


def test_a_spin_off_is_not_a_split(pod):
    rows, _c, _w, _r = pod
    rows.append({"ticker": "DHR", "execution_date": "2026-10-02", "split_from": 1000, "split_to": 1128})
    rows.append({"ticker": "ZERO", "execution_date": "2026-10-02", "split_from": 0, "split_to": 1})
    sk.refresh(date(2026, 11, 20))
    assert sk.splits("DHR") == [] and sk.splits("ZERO") == []


def test_an_unreadable_file_and_the_off_switch_are_as_before(pod, monkeypatch, store):
    _rows, _c, _w, restart = pod
    (store / "split_known.db").write_bytes(b"not a database" * 100)
    assert sk.splits("SMU", [("2020-01-02", 2.0)]) == [("2020-01-02", 2.0)]
    monkeypatch.setenv("DATA_DIR", str(store / "new"))
    (store / "new").mkdir()
    restart()
    sk.refresh(date(2026, 11, 20))
    monkeypatch.setenv("BARS_SPLIT_KNOWN", "0")
    assert sk.splits("SMU") == []


def test_the_adjustments_own_kill_switch_still_holds(pod, monkeypatch):
    sk.refresh(date(2026, 11, 20))
    monkeypatch.setenv("BARS_SPLIT_REPAIR_ENABLED", "0")
    bars = raw(truth())
    assert closes(san.sanitize_daily_bars("SMU", [dict(b) for b in bars], "D")) == closes(bars)


# ---- the weekly and the monthly ------------------------------------------------------------------------------------

def put(days, periods, tf):
    bs.put_bars("RUBI", "D", days, date_tf=True)
    bs.put_bars("RUBI", tf, periods, date_tf=True)
    san._BUILT_CACHE.clear()


def resampled(days, tf):
    return bars_fetch._resample_weekly_iso(days, "RUBI") if tf == "W" else bars_fetch._resample_monthly_iso(days, "RUBI")


@pytest.mark.parametrize("tf", ["W", "M"])
def test_a_drop_of_the_splits_size_is_not_an_unapplied_split(pod, tf):
    """RUBI: 3:2 listed, the stored bars already right, and the stock fell a third around it."""
    rows, *_ = pod
    split = SPLIT if tf == "W" else date(2026, 9, 15)
    fell = (date(2026, 10, 26), date(2026, 10, 30)) if tf == "W" else (date(2026, 9, 8), date(2026, 9, 28))
    rows[:] = [{"ticker": "RUBI", "execution_date": split.isoformat(), "split_from": 2, "split_to": 3}]
    sk.refresh(date(2026, 11, 20))
    days = [{**b, **{k: 90.0 if b["t"] < fell[0].isoformat() else 75.0 if b["t"] < fell[1].isoformat() else 60.0
                     for k in "ohlc"}} for b in truth()]
    periods = resampled(days, tf)
    listed = [(split.isoformat(), 1.5)]
    assert san.unadjusted_splits(periods, listed), "the step the old rule mistook for the split"
    assert not san.unadjusted_splits(days, listed), "the daily shows none"
    put(days, periods, tf)
    assert closes(san.sanitize_daily_bars("RUBI", [dict(b) for b in periods], tf)) == closes(periods)


@pytest.mark.parametrize("tf", ["W", "M"])
def test_periods_really_on_the_old_scale_are_still_corrected(pod, tf):
    rows, *_ = pod
    rows[0]["ticker"] = "RUBI"
    sk.refresh(date(2026, 11, 20))
    days = truth()
    good = resampled(days, tf)
    assert len(good) > 4
    put(days, raw(good, f=1 / 6), tf)
    got = san.sanitize_daily_bars("RUBI", raw(good), tf)
    assert right(got[:-1], good[:-1])
    assert got[-1]["c"] == raw(good)[-1]["c"], "the one still forming is the live path's"


@pytest.mark.parametrize("tf", ["W", "M"])
def test_and_when_the_stored_daily_is_on_the_old_scale_too(pod, tf):
    rows, *_ = pod
    rows[0]["ticker"] = "RUBI"
    sk.refresh(date(2026, 11, 20))
    days = truth()
    good = resampled(days, tf)
    put(raw(days), raw(good), tf)
    assert right(san.sanitize_daily_bars("RUBI", raw(good), tf)[:-1], good[:-1])


def test_a_period_older_than_the_daily_takes_the_scale_of_the_next(pod):
    rows, *_ = pod
    rows[0]["ticker"] = "RUBI"
    sk.refresh(date(2026, 11, 20))
    days = truth()
    good = resampled(days, "W")
    put(days[30:], raw(good), "W")
    assert right(san.sanitize_daily_bars("RUBI", raw(good), "W")[:-1], good[:-1])


def test_a_period_after_the_split_is_never_moved_nor_the_one_still_forming(pod):
    rows, *_ = pod
    rows[0]["ticker"] = "RUBI"
    sk.refresh(date(2026, 11, 20))
    days = truth()
    weeks = resampled(days, "W")
    odd = [{**b, **{k: b[k] / 6 for k in "ohlc"}} if b["t"] in ("2026-11-13", weeks[-1]["t"]) else b for b in weeks]
    put(days, odd, "W")
    assert closes(san.sanitize_daily_bars("RUBI", [dict(b) for b in odd], "W")) == closes(odd)


def test_a_split_not_yet_executed_moves_nothing(pod):
    rows, *_ = pod
    rows[:] = [{"ticker": "RUBI", "execution_date": "2026-11-25", "split_from": 6, "split_to": 1}]
    sk.refresh(date(2026, 11, 20))
    days = truth()
    weeks = resampled(days, "W")
    odd = [{**b, **{k: b[k] / 6 for k in "ohlc"}} if b["t"] == "2026-11-06" else b for b in weeks]
    put(days, odd, "W")
    assert closes(san._periods_on_dailys_scale("RUBI", odd, "W", sk.splits("RUBI"))) == closes(odd)


def test_a_ticker_with_no_recent_split_never_reads_its_daily_for_this(pod, monkeypatch):
    asked: list = []
    monkeypatch.setattr(san, "_periods_on_dailys_scale", lambda *a: asked.append(a))
    rows, *_ = pod
    rows += [{"ticker": "QUIET", "execution_date": d, "split_from": 1, "split_to": 2} for d in ("2026-01-05", "2026-11-25")]
    good = resampled(truth(), "W")
    sk.refresh(date(2026, 11, 20))
    san.sanitize_daily_bars("QUIET", good, "W")
    assert asked == []
