"""An index's 15 and 30 minute copies made of its 5 minute one (`index_bars._sum_up`), under a chart that follows the index's live price.

The world is the one of `tests/test_index_live.py`: one index path with a price for every second, Yahoo 40 s late, RUT and VIX a quarter of
an hour, FMP's quote every two seconds. Yahoo answers for the 5 minute copy alone. Every price is made up.

  Q6  from the first seconds of a session to its last minute the chart on such a copy is the one of `judge`: what Yahoo finished is Yahoo's,
      the rest the index's own path, no candle missing, none ahead of its time, the newest price on it. And nobody asks for a 15 or 30
      minute candle
  Q7  ⛔ the day's first price came too late for a whole candle: nothing is made of a copy without that candle, and the chart asks Yahoo
  Q8  ⛔ the processes of bars-api, answering one chart in turns, show the same candles: the volume of the running one never goes back, and
      its open changes once, when Yahoo's candle comes
  Q9  because a follower keeps the copy it has read for as long as the leader stores no other, and no longer, on every timeframe
"""
import os

import pytest

from api import index_bars
from api.services import bars_api_roles as roles
from api.services.cache import cache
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


class Process:
    """One process of bars-api, with a memory of its own. The disk and the live prices are everybody's."""

    def __init__(self, monkeypatch, role, *keys):
        self.monkeypatch, self.role, self.memory = monkeypatch, role, dict.fromkeys(keys)

    def __enter__(self):
        for key, entry in self.memory.items():
            cache.invalidate(key)
            if entry:
                cache.set(key, entry, ttl=86400)
        self.monkeypatch.setattr(roles, "_role", self.role)

    def __exit__(self, *_):
        for key in self.memory:
            self.memory[key] = cache.get(key)
            cache.invalidate(key)
        self.monkeypatch.setattr(roles, "_role", "solo")


@pytest.mark.parametrize("phase", [30, 150, 240])
@pytest.mark.parametrize("tf", ["15", "30"])
def test_Q8_every_process_shows_the_same_candles(v, monkeypatch, tf, phase):
    """Nobody has SPX's 5 minute chart open: its copy is read at the warm loop's own pace, here `phase` seconds into a candle of `tf` and 305
    seconds before that. When the candle began, the chart on `tf` had its own copy read again, and that one lacks the new candle (Yahoo is
    40 s late). One leader and two followers answer the chart, every two seconds another one."""
    begin, real = at(WED, "11:30"), index_bars._fetch_yf

    def fetch(sym, interval, *a):
        """(One share a second, as far as Yahoo has come: that world's own volume says nothing of it.)"""
        until = int(v.now) - LATE.get(sym, 40) + 1
        return [{**b, "v": min(b["t"] + STEP[interval], until) - b["t"]} for b in real(sym, interval, *a)]

    monkeypatch.setattr(index_bars, "_fetch_yf", fetch)
    team = [Process(monkeypatch, role, *(f"idxbars_SPX_{x}" for x in ("5", "15", "30"))) for role in ("leader", "follower", "follower")]

    def read(*tfs):
        """The leader asks Yahoo, and makes 15 and 30 of a new 5 (`warm_indices`, `_kick_bg_refresh`). How many it made."""
        made = 0
        with team[0]:
            for x in tfs:
                index_bars._refresh("SPX", x)
                made += index_bars._sum_up("SPX") if x == "5" else 0
        return made

    v.now = float(at(TUE, "17:00"))
    read("5", "15", "30")
    v.now = float(begin + phase - 305)
    feed(v, "^GSPC", begin - 1500, v.now)
    assert read("5") == 2, index_bars._not_summed
    fed, seen = v.now + 1, []
    for s in range(-20, 330, 2):
        v.now = float(begin + s)
        feed(v, "^GSPC", fed, v.now)
        fed = v.now + 1
        wanted = list(dict.fromkeys(x for _, x in v.later))               # (what the answers before this one asked the leader for)
        v.later.clear()
        read(*wanted)
        if s == phase:
            assert read("5") == 2, index_bars._not_summed
        who = s // 2 % 3
        with team[who]:
            bars = index_bars.fetch_index_bars("SPX", tf, 5000)["bars"]
        if bars[-1]["t"] == begin:
            seen.append((s, who, bars[-2], bars[-1]))

    assert len(seen) > 150 and {who for _, who, _, _ in seen} == {0, 1, 2}, "NON-VACUITY: all three answered with the new candle"
    assert (seen[-1][3]["v"] > 0) is (phase > 100), "NON-VACUITY: Yahoo's own candle came, or did not yet"
    turns = list(zip(seen, seen[1:]))
    assert [(s, who) for was, (s, who, _, b) in turns if b["v"] < was[3]["v"]] == [], "the running candle's volume went back"
    assert len([s for was, (s, _, _, b) in turns if b["o"] != was[3]["o"]]) <= 1, "its open changed more than once"
    assert len([s for was, (s, _, b, _) in turns if b != was[2]]) <= 1, "the candle before it, finished, changed more than once"


@pytest.mark.parametrize("door", ["a chart's", "the day's candle"])
@pytest.mark.parametrize("tf", ["1", "5", "15", "30", "60", "D", "W", "M"])
def test_Q9_a_copy_is_kept_until_the_leader_stores_another(v, monkeypatch, tf, door):
    v.now = float(at(WED, "11:31", 20))
    newest = {"1": at(WED, "11:31"), "D": index_bars._utc_midnight(TUE), "W": index_bars._utc_midnight(TUE) - 86400,
              "M": index_bars._utc_midnight(TUE.replace(day=1))}.get(tf, at(WED, "11:30"))
    first, other, third = ([{"t": newest - 86400 * 7 * n, "o": 1.0, "h": 2.0, "l": 0.5, "c": 1.5, "v": volume} for n in (1, 0)] for volume in (7, 8, 9))
    reads, meanwhile, real = [], [], index_bars._read_copy
    follower, leader = (Process(monkeypatch, role, f"idxbars_SPX_{tf}") for role in ("follower", "leader"))

    def read(path):
        reads.append(path)
        entry = real(path)
        while meanwhile:
            stored(meanwhile.pop())
        return entry

    def stored(series):
        index_bars._save_disk("SPX", tf, series, proxy=False, saved_at=v.now)

    def rows():
        return index_bars._cached_series("SPX", tf)[0] if door == "a chart's" else index_bars._peek_entry("SPX", tf, v.now)["series"]

    monkeypatch.setattr(index_bars, "_read_copy", read)
    stored(first)
    for process in (follower, leader):
        with process:
            assert (rows(), rows(), rows()) == (first,) * 3
    assert len(reads) == 2, "once for each of the two"
    stored(other)
    with leader:
        assert rows() == first and len(reads) == 2, "the leader's memory is its own"
    with follower:
        assert (rows(), rows(), rows()) == (other,) * 3 and len(reads) == 3, "the new one is read, and once"
        stored(first)
        meanwhile.append(third)
        assert (rows(), rows(), rows()) == (first, third, third) and len(reads) == 5, "one stored while another is read"
        os.remove(index_bars._disk_path("SPX", tf))
        assert rows() == third and len(reads) == 5, "no copy on disk is no other copy"
