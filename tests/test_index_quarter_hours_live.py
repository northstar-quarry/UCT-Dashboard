"""An index's 15 and 30 minute copies made of its 5 minute one (`index_bars._sum_up`), under a chart that follows the index's live price.

The world is the one of `tests/test_index_live.py`: one index path with a price for every second, Yahoo 40 s late, RUT and VIX a quarter of
an hour, FMP's quote every two seconds. Yahoo answers for the 5 minute copy alone. Every price is made up.

  Q6  from the first seconds of a session to its last minute the chart on such a copy is the one of `judge`: what Yahoo finished is Yahoo's,
      the rest the index's own path, no candle missing, none ahead of its time, the newest price on it. And nobody asks for a 15 or 30
      minute candle
  Q7  ⛔ the day's first price came too late for a whole candle: nothing is made of a copy without that candle, and the chart asks Yahoo
"""
import pytest

from api import index_bars
from tests.test_index_live import LATE, NAMES, STEP, TUE, WED, answer_of, at, candle, closes, feed, judge, v  # noqa: F401  (v: the world)

READS = [("09:30", 5), ("09:30", 45), ("09:31", 25), ("09:34", 50), ("09:35", 20), ("09:44", 55), ("09:45", 50), ("09:59", 59), ("10:00", 30),
         ("10:04", 40), ("11:14", 40), ("12:30", 1), ("13:47", 13), ("15:14", 58), ("15:29", 59), ("15:45", 20), ("15:58", 20)]


def vix(step, now, days):
    """^VIX as Yahoo sends it: from 3:15 to 16:15 without a gap. (That world's own begins at 3:00 and rests from 9:25 to 9:30.)"""
    out, known = [], int(now) - LATE["^VIX"]
    for d in days:
        last = closes(d) + 900
        for t in range(at(d, "03:15"), min(last, known + 1), step):
            o, h, l, c = candle("^VIX", t, min(t + step, last, known + 1))
            out.append({"t": t, "o": o, "h": h, "l": l, "c": c, "v": 1000})
    return out


def the_day_before(v, name):
    v.now = float(at(TUE, "17:00"))
    for tf in ("5", "15", "30"):
        index_bars._refresh(name, tf)


@pytest.mark.parametrize("name", NAMES)
def test_Q6_a_chart_on_a_copy_made_of_the_five_minutes(v, monkeypatch, name):
    sym, real, asked = index_bars.INDEX_MAP[name][0], index_bars._fetch_yf, []

    def fetch(s, interval, *a):
        if interval != "5m" and v.now > at(WED, "00:00"):
            asked.append((v.now, interval))
            return []
        return vix(STEP[interval], v.now, v.days) if s == "^VIX" else real(s, interval, *a)

    monkeypatch.setattr(index_bars, "_fetch_yf", fetch)
    the_day_before(v, name)
    reads, fed, looks = [at(WED, *r) for r in READS], at(WED, "09:29"), 0
    for read, following in zip(reads, [*reads[1:], at(WED, "16:00")]):
        for after in (0, 9, 35, 95):
            if read + after >= following:
                break
            v.now = float(read + after)
            feed(v, sym, max(fed, v.now - 3700), v.now)
            fed = v.now + 1
            if not after:
                index_bars._refresh(name, "5")
                assert index_bars._sum_up(name) == 2, (name, v.now - at(WED, "09:30"), index_bars._not_summed)
            for tf in ("15", "30"):
                judge(v, name, tf, answer_of(name, tf))
                looks += 1
    assert looks == 122 and asked == []


@pytest.mark.parametrize("name", ["SPX", "NDX", "DJX"])
def test_Q7_the_days_first_price_came_too_late(v, name):
    the_day_before(v, name)
    v.now = float(at(WED, "09:30", 30))
    index_bars._refresh(name, "5")                                        # (Yahoo had nothing of the day yet)
    v.now = float(at(WED, "09:31", 20))
    feed(v, index_bars.INDEX_MAP[name][0], at(WED, "09:31"), v.now)
    assert index_bars._sum_up(name) == 0
    for tf in ("15", "30"):
        assert index_bars.fetch_index_bars(name, tf, 5000)["bars"][-1]["t"] == at(WED, "09:30"), "the chart asked Yahoo"
