"""What a rebuilt row asks for a second time is answered from the first (`asof_remember`): every value of every row stays what
the builder says without it.

R1  whole rows of eight kinds of stock, on days in a row over a month's end: the same in every value, with and without;
R2  the weeks and months of any stretch of a stock's days; the averages, however they are asked for;
R3  other bars than the stock's own go to the builder's function, and an answer that is changed does not change the next;
R4  it is worked out once: the swings' spread once for a bar, the benchmark's range once for a day;
R5  a process that builds past days alone has it; the site, and the nightly build in it, has not.
"""
import datetime
import importlib
import math
import random

import pytest

from api.services import bars_fetch, relative_strength
from api.services.date_bar_keys import is_session_date
from api.services.pattern_engine.primitives import zigzag
from api.services.screener import asof_remember as R
from api.services.screener import asof_scan, candles, rs_columns, snapshot_builder, technicals

LAST = 20260210


def trading_days(n: int, last: int = LAST) -> list:
    day, out = datetime.date(last // 10000, last // 100 % 100, last % 100), []
    while len(out) < n:
        if is_session_date(day):
            out.append(int(day.strftime("%Y%m%d")))
        day -= datetime.timedelta(days=1)
    return out[::-1]


DAYS = trading_days(1400)
SESSIONS = DAYS[-12:]                                                        # 2026-01-26 to 02-10


def walk(seed: int, days=DAYS, start: float = 40.0) -> list:
    rng, close, out = random.Random(seed), start, []
    for d in days:
        opened = close * (1 + rng.gauss(0, 0.006))
        close = max(0.5, opened * (1 + rng.gauss(0.0004, 0.021)))
        high, low = max(opened, close) * (1 + abs(rng.gauss(0, 0.007))), min(opened, close) * (1 - abs(rng.gauss(0, 0.007)))
        out.append({"t": d, "o": round(opened, 2), "h": round(high, 2) + 0.01, "l": round(low, 2) - 0.01, "c": round(close, 2), "v": float(rng.randint(10_000, 900_000))})
    return out


def halted(seed: int) -> list:
    """No trade for a day, for a week, for a month."""
    gone = {*DAYS[-9:-8], *DAYS[-60:-50], *DAYS[-300:-275], DAYS[-700]}
    return [b for b in walk(seed) if b["t"] not in gone]


def broken(seed: int) -> list:
    """Bars that cannot be used, and whole numbers."""
    bars = walk(seed)
    bars[-4] = {**bars[-4], "c": None}
    bars[-90] = {**bars[-90], "h": float("nan")}
    bars[-200] = {**bars[-200], "v": None}
    for i in range(-150, -120):
        bars[i] = {**bars[i], "o": 40, "h": 44, "l": 38, "c": 41}
    return bars


def off_day(seed: int) -> list:
    """A bar on a Saturday belongs to no week."""
    bars = walk(seed)
    i = next(i for i in range(len(bars) - 30, 0, -1) if datetime.datetime.strptime(str(bars[i]["t"]), "%Y%m%d").weekday() == 4 and bars[i]["t"] % 100 < 28)
    return [*bars[:i + 1], {**bars[i], "t": bars[i]["t"] + 1}, *bars[i + 1:]]


def torn(seed: int) -> list:
    """Two prices for one stock, there and back."""
    return [{**b, **{k: b[k] * 2 for k in "ohlc"}} if b["t"] in (DAYS[-40], DAYS[-30], DAYS[-29]) else b for b in walk(seed)]


STOCKS = {"FULL": walk(1), "SECOND": walk(2, start=7.0), "YOUNG": walk(3, DAYS[-70:]), "HALTED": halted(4), "BROKEN": broken(5), "OFFDAY": off_day(6),
          "TORN": torn(7), "FLAT": [{"t": d, "o": 5.0, "h": 5.0, "l": 5.0, "c": 5.0, "v": 0.0} for d in DAYS]}
SERIES = {**STOCKS, "SPY": walk(100, start=300.0), "RSP": walk(101, start=120.0), "IWM": walk(102, start=150.0)}


@pytest.fixture
def served(monkeypatch):
    monkeypatch.setattr(asof_scan, "served_daily", lambda t: [dict(b) for b in SERIES.get(t, ())])
    for flag in ("rs_screens_enabled", "rs_v2_enabled", "rs_v3_enabled"):    # as in the rebuild (`asof_supervisor.CHILD_FLAG_DEFAULTS`)
        monkeypatch.setattr(snapshot_builder, flag, lambda: True)
    asof_scan._BLOCK.clear()
    yield
    asof_scan._BLOCK.clear()


@pytest.fixture
def remembering(monkeypatch):
    for path, names in R.ANSWERED.items():
        for name in names:
            monkeypatch.setattr(importlib.import_module(path), name, getattr(importlib.import_module(path), name))      # put back when the test ends
    R.install()
    asof_scan._BLOCK.clear()
    yield R
    for kept in (R._own, R._bench, R._ranges, R._dates):
        kept.clear()
    R._now[0] = None


def rows(held=None, more=None):
    return asof_scan._w_ticker_block(list(STOCKS), SESSIONS, {t: {"security_type": "Stock"} for t in STOCKS}, held, more)


def told(rows_: dict) -> dict:
    """Every value as text, so that 1 is not 1.0 and no NaN is lost."""
    return {(s, t, c): repr(v) for s, by_t in rows_.items() for t, r in by_t.items() for c, v in r.items()}


# ── R1 ─────────────────────────────────────────────────────────────────

def test_r1_whole_rows_are_the_same_in_every_value(served, request, monkeypatch):
    held = {s: {"SECOND": None} for s in SESSIONS}                           # a stored row that stays: what it lacks is worked out
    lacked, lacks = {}, {}
    before = told(rows(held, lacked))
    request.getfixturevalue("remembering")
    after = told(rows(held, lacks))
    assert after == before and told(lacks) == told(lacked) and len(told(lacked)) > 100
    # what was compared is what a rebuilt row is made of
    full = {c for s, t, c in before if t == "FULL"}
    assert len(full) > 130 and {"rrg_quadrant", "vars_state", "mansfield", "candle_weekly", "candle_monthly", "base_shape", "pct_vs_40wk", "rs_line_above_ma"} <= full
    assert {t for _s, t, _c in before} == set(STOCKS) - {"SECOND"}
    # what is handed out more than once is still what the builder would say: nobody wrote into it
    for bench, answers in R._bench.values():
        for question, got in answers.items():
            if question == "trim":
                assert got[1] == R._own["_trim_to"](bench, got[0])
            else:
                assert got == R._own["_span"](bench, [{"t": bench[-R.WINDOW]["t"]}, {"t": question[1]}])
    assert len(R._ranges) == len(SESSIONS) and all(known == {n: R._own["_atr_by_time"](out, n) for n in known} and known for out, known in R._ranges.values())


def test_r1_it_is_what_answers(served, remembering):
    """The rows above would be the same as well if nothing were remembered."""
    asked, bars = {name: 0 for name in R._own}, {name: 0 for name in R._own}

    def heard(name, fn):
        def ask(*a, **k):
            asked[name] += 1
            bars[name] += len(a[0])
            return fn(*a, **k)
        return ask
    for name, fn in list(R._own.items()):
        R._own[name] = heard(name, fn)
    asof_scan._w_ticker_block(["FULL"], SESSIONS, {}, None)
    first = dict(asked)
    bars.update(dict.fromkeys(bars, 0))
    # R4: the spread once for each of the 400 bars of the first day and one more a day, those near the front of the window apart
    assert first["_trailing_sigma"] <= 400 + 60 * len(SESSIONS)
    asof_scan._w_ticker_block(["SECOND"], SESSIONS, {}, None)
    second = {n: asked[n] - first[n] for n in asked}
    assert first["_span"] == len(SESSIONS) and second["_span"] == 0          # the benchmark's was asked for the first stock
    assert second["_atr_by_time"] == len(SESSIONS) == first["_atr_by_time"] - len(SESSIONS)
    assert second["_trim_to"] <= first["_trim_to"] - 2 * len(SESSIONS)
    assert second["_seam_ratios"] == 1 and second["usable_bars"] == 2          # of the stock, and of its whole chart (`_tops`): not once a day
    # the weeks and months of the whole, and of the days at the two ends of each day's stretch
    assert 0 < bars["_weekly"] < 2000 and 0 < bars["_resample_weekly_iso"] < 3500 and 0 < bars["_resample_monthly_iso"] < 2000, bars      # not 1,300 a day


# ── R2 ─────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("name", ["FULL", "HALTED", "BROKEN", "OFFDAY"])
def test_r2_the_weeks_and_months_of_any_days(name, remembering):
    bars = R._own["usable_bars"](SERIES[name])
    remembering.stock(bars)
    end = len(bars)
    for i in (end - 90, end - 89, end - 88, end - 87, end - 86, end - 85, end - 300):
        for j in (*range(end - 12, end + 1), i + 1, i + 2, i + 5, i + 23):
            want = R._own["_weekly"](bars[i:j])
            assert rs_columns._weekly(bars[i:j]) == want and want, (i, j)
            text = [{**b, "t": candles._iso_date(b["t"])} for b in bars[i:j]]
            assert bars_fetch._resample_weekly_iso(text) == R._own["_resample_weekly_iso"](text), (i, j)
            assert bars_fetch._resample_monthly_iso(text) == R._own["_resample_monthly_iso"](text), (i, j)
    sound = [b.sound for b in R._now[0].buckets.values()]
    assert sound and all(sound) is (name != "OFFDAY")
    # a call that says more than the candles do is the site's own, whatever it says
    text, asked = [{**b, "t": candles._iso_date(b["t"])} for b in bars[end - 90:]], []
    R._own["_resample_weekly_iso"] = lambda *a: asked.append(a) or "the site's"
    assert bars_fetch._resample_weekly_iso(text, "BTC-USD") == bars_fetch._resample_weekly_iso(text, None, False) == "the site's"
    assert asked == [(text, "BTC-USD", True), (text, None, False)]


def test_r2_a_mean_a_day_later(remembering):
    rng = random.Random(11)
    closes = [rng.uniform(10, 90) for _ in range(500)]
    remembering.stock([])
    own = R._own["compute_sma"]
    for n in (10, 50, 200):
        for end in range(300, 330):                                          # the window moves on, as a full history's does
            assert relative_strength.compute_sma(closes[end - 300:end], n) == own(closes[end - 300:end], n)
        for end in range(5, 80):                                             # it grows, as a young company's does
            assert relative_strength.compute_sma(closes[:end], n) == own(closes[:end], n)
        assert relative_strength.compute_sma(closes[7:307], n) == own(closes[7:307], n)       # another series in between
    relative_strength.compute_sma(closes[:300], 50)                          # the last but one is the same, and one before it is not
    changed = closes[1:301]
    changed[100] += 0.5
    assert relative_strength.compute_sma(changed, 50) == own(changed, 50) != own(closes[1:301], 50)
    for period, series in ((0, closes), (1, closes[:9]), (9, closes[:9]), (10, closes[:9]), (5, [])):
        assert relative_strength.compute_sma(series, period) == own(series, period)
    # and whatever is asked, it was worked out for the newest value alone where the rest was known
    calls = []
    R._own["compute_sma"] = lambda c, p: calls.append(len(c)) or own(c, p)
    remembering.stock([])
    for end in range(300, 305):
        relative_strength.compute_sma(closes[end - 300:end], 50)
    assert calls == [300, 50, 50, 50, 50]


def test_r2_the_candles_averages(remembering):
    bars = [b for b in STOCKS["FULL"]]
    remembering.stock(bars)
    closes = [b["c"] for b in bars[-400:]]
    for k in (400, 399, 398, 397, 400, 12, 1, 0):
        assert candles._ema(closes[:k], 10) == R._own["_ema"](closes[:k], 10)
    assert candles._ema(closes[1:], 10) == R._own["_ema"](closes[1:], 10) and candles._ema(closes, 20) == R._own["_ema"](closes, 20)
    assert candles._ema(closes, 10) == R._own["_ema"](closes, 10)
    assert candles._ema([*closes, 9.0], 20) == R._own["_ema"]([*closes, 9.0], 20)
    for part in (bars[-400:], bars[:16], bars[:15], bars[:14], bars[:3], bars[:2], bars[:1], []):
        assert candles._atr(part) == R._own["_atr"](part) and candles._atr(part, 5) == R._own["_atr"](part, 5)


@pytest.mark.parametrize("name", ["FULL", "YOUNG", "FLAT", "TORN"])
def test_r2_the_swings_and_the_contradictions(name, remembering):
    bars = SERIES[name]
    remembering.stock(bars)
    end = len(bars)
    for j in (*range(end - 8, end + 1), end - 40, end - 39, end - 30, end - 28):              # the last ones end beside a jump of TORN's
        part = bars[max(0, j - 400):j]
        for i in range(0, len(part), 7):
            assert zigzag._trailing_sigma(part, i, 60, zigzag._log_returns(part)) == R._own["_trailing_sigma"](part, i, 60, None), (j, i)
        assert zigzag._trailing_sigma(part, len(part) - 1, 20) == R._own["_trailing_sigma"](part, len(part) - 1, 20)
        for first in (0, 1, max(0, len(part) - 45), max(0, len(part) - 35), len(part) - 1):
            assert technicals._seam_ratios(part[first:]) == R._own["_seam_ratios"](part[first:]), (j, first)
    assert technicals.series_contradicts_itself(bars[-400:])[0] is (name == "TORN")


# ── R3 ─────────────────────────────────────────────────────────────────

def test_r3_other_bars_go_to_the_builder(remembering):
    bars = SERIES["FULL"]
    remembering.stock(bars)
    part = bars[-300:]
    # the first and the last are the stock's, one between them is not
    other = [*part[:200], {**part[200], "c": None}, *part[201:]]
    assert technicals.usable_bars(other) == [*part[:200], *part[201:]] and technicals.usable_bars(part) == part
    raised = [*part[:200], {**part[200], "c": 1e6, "h": 1e6}, *part[201:]]
    for ask, own in ((rs_columns._weekly, R._own["_weekly"]), (technicals._seam_ratios, R._own["_seam_ratios"]),
                     (lambda b: zigzag._trailing_sigma(b, 230, 60), lambda b: R._own["_trailing_sigma"](b, 230, 60))):
        assert ask(part) == own(part) and ask(raised) == own(raised) != own(part)
    text = [{**b, "t": candles._iso_date(b["t"])} for b in part]
    raised = [*text[:200], {**text[200], "c": 1e6, "h": 1e6}, *text[201:]]
    assert bars_fetch._resample_monthly_iso(text) != bars_fetch._resample_monthly_iso(raised) == R._own["_resample_monthly_iso"](raised)
    assert technicals.usable_bars(None) == technicals.usable_bars([]) == [] == technicals.usable_bars([{"t": 1}])
    # the next stock's answers are its own
    remembering.stock(SERIES["SECOND"])
    assert rs_columns._weekly(SERIES["SECOND"][-300:]) == R._own["_weekly"](SERIES["SECOND"][-300:]) and rs_columns._weekly(part) == R._own["_weekly"](part)


def test_r3_a_changed_answer_changes_no_other(remembering):
    bars = SERIES["FULL"]
    remembering.stock(bars)
    part = bars[-300:]
    want = R._own["_weekly"](part)
    for _ in range(2):
        got = rs_columns._weekly(part)
        assert got == want
        got[10]["c"] = 0.0
        got.pop()
    closes = [b["c"] for b in part]
    for _ in range(2):
        got = relative_strength.compute_sma(closes, 50)
        assert got == R._own["compute_sma"](closes, 50)
        got[:] = [0.0] * len(got)
        got = relative_strength.compute_sma(closes[1:] + [7.0], 50)
        assert got == R._own["compute_sma"](closes[1:] + [7.0], 50)
        got[:] = [0.0] * len(got)
        assert relative_strength.compute_sma(closes[2:] + [7.0, 8.0], 50) == R._own["compute_sma"](closes[2:] + [7.0, 8.0], 50)
        got = candles._ema(closes, 10)
        got[:] = []
        assert candles._ema(closes[:-1], 10) == R._own["_ema"](closes[:-1], 10)
        technicals.usable_bars(part).clear()
    assert technicals.usable_bars(part) == part and len(part) == 300


def test_r3_the_benchmark_of_a_stock_that_did_not_trade_every_day(remembering):
    spy = SERIES["SPY"]
    win, holes = SERIES["FULL"][-R.WINDOW:], halted(9)[-R.WINDOW:]
    later = [b for b in SERIES["FULL"] if b["t"] != DAYS[-100]][-R.WINDOW:]    # as many bars, one of them a day older
    for stock in (win, holes, later, win, SERIES["YOUNG"], SERIES["FULL"][-R.WINDOW - 3:-3]):
        times = {b["t"] for b in stock}
        assert rs_columns._span(list(spy), stock) == R._own["_span"](spy, stock)
        assert rs_columns._trim_to(list(spy), times) == R._own["_trim_to"](spy, times)
        got = rs_columns._trim_to(list(spy), times)
        got.clear()
        assert relative_strength.vars_columns(stock, rs_columns._span(list(spy), stock)) == relative_strength.vars_columns(stock, R._own["_span"](spy, stock))
        assert relative_strength._atr_by_time(rs_columns._span(spy, stock), 14) == R._own["_atr_by_time"](R._own["_span"](spy, stock), 14)
        assert relative_strength._atr_by_time(rs_columns._span(spy, stock), 5) == R._own["_atr_by_time"](R._own["_span"](spy, stock), 5)
    assert rs_columns._trim_to(spy, None) is spy and rs_columns._span([], win) == [] and rs_columns._trim_to([], {1}) == []
    # as many days since the same one, but a Saturday for one of them; and a benchmark with the same ends and another bar between them
    days = {b["t"] for b in win}
    odd = (days - {DAYS[-100]}) | {next(d for d in range(DAYS[-101], DAYS[-60]) if d not in days)}
    assert len(odd) == len(days) == R.WINDOW and rs_columns._trim_to(spy, odd) == R._own["_trim_to"](spy, odd) != rs_columns._trim_to(spy, days)
    other = [*spy[:-100], {**spy[-100], "c": 1.0}, *spy[-99:]]
    assert rs_columns._span(other, win) == R._own["_span"](other, win) != rs_columns._span(spy, win)
    # another block reads the benchmark anew: a corrected close counts from then on
    put_right = [dict(b) for b in spy]
    put_right[-5]["c"] = 1.0
    remembering.another_block()
    assert not R._bench and not R._ranges
    assert relative_strength._atr_by_time(rs_columns._span(put_right, win), 14) == R._own["_atr_by_time"](R._own["_span"](put_right, win), 14)


# ── R5 ─────────────────────────────────────────────────────────────────

def test_r5_the_sites_own_process_never_has_it(served, monkeypatch):
    import multiprocessing
    monkeypatch.setattr(snapshot_builder, "_asof_flags_cached", False, raising=False)
    monkeypatch.setattr(asof_scan, "_remember_dates", lambda: None)
    put_in = []
    monkeypatch.setattr(R, "install", lambda: put_in.append(1))
    asof_scan._w_ticker_block(["YOUNG"], SESSIONS[-1:], {})
    assert not put_in and not R._own and technicals.usable_bars.__module__.endswith("technicals") and R._now == [None]
    monkeypatch.setattr(multiprocessing.current_process(), "_name", "SpawnProcess-1")
    asof_scan._w_ticker_block(["YOUNG"], SESSIONS[-1:], {})
    asof_scan._w_ticker_block(["YOUNG"], SESSIONS[-1:], {})
    assert put_in == [1]


def test_r5_it_is_put_in_once(remembering):
    own = dict(R._own)
    R.install()
    assert R._own == own and set(own) == {n for names in R.ANSWERED.values() for n in names}
    assert all(fn is not getattr(R, name) for name, fn in own.items())
    assert math.isfinite(technicals.usable_bars([{"o": 1, "h": 1, "l": 1, "c": 1}])[0]["c"])


def test_r5_a_block_and_a_stock_begin_anew(served, remembering, monkeypatch):
    said = []
    monkeypatch.setattr(R, "another_block", lambda: said.append("block"))
    real = R.stock
    monkeypatch.setattr(R, "stock", lambda bars: said.append(len(bars)) or real(bars))
    asof_scan._w_ticker_block(["YOUNG", "SECOND"], SESSIONS[-2:], {})
    asof_scan._w_ticker_block(["YOUNG"], SESSIONS[-2:], {})
    asof_scan._w_ticker_block(["YOUNG"], SESSIONS[-1:], {})
    assert said == ["block", 70, 1400, 70, "block", 70]
