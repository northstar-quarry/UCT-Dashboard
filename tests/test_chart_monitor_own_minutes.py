"""The chart monitor holds every finished candle against its own minutes (2026-12-31).

After a release TSLA's 12:20 ET 5m candle kept two of its five minutes for the rest of the session. The monitor's only check
that compares candles (``stream_vs_rest``) listens to four names and looks at the last 15 minutes: TSLA is none of the four,
and for the three it did see, the alarm called itself resolved when the candle had got old enough, while it was still wrong.

  M1  candles that are the sum of their minutes pass, in every timeframe and session, each finished one counted
  M2  a candle that ends where its second minute ended fails, by its own time; no other one does
  M3  so does one whose first minutes are missing
  M4  a wick or volume that one series leaves out is no failure
  M5  a candle that ended less than five minutes ago is not judged
  M6  nor one of which the 1m answer does not hold every minute
  M7  several wrong ones: the first one's time and how many more
  M8  a thin name warns and never pages
  M9  nothing to compare: not observed at all
  M10 a half day, a weekend between two days
  M11 one round: the alert names ticker and candle, and no request more is made than before
  M12 it stays open while the candle is wrong, hours after ``stream_vs_rest`` has forgotten it, and resolves when it is right
  M13 a 5m tail asked a second time in the round does not drop the failing ticker
  M14 the 1m answer fails: no verdict, and nothing else changes
  M15 no bars stay behind in the round's results, nor those of a 1m series asked a second time

Made-up prices. No network."""
from __future__ import annotations

from datetime import date
from urllib.parse import parse_qs, urlparse

import pytest

from api.services.chart_monitor import alerting, runner
from api.services.chart_monitor import checks as C

WED = date(2026, 11, 11)
SERIES = (("5", "eth"), ("15", "eth"), ("30", "eth"), ("60", "rth"), ("60", "eth"))


def at(d, hh, mm, ss=0):
    return C.et_epoch(d, hh * 60 + mm) + ss


def minutes_of(days, until):
    """Every minute of these days that ended by `until`. Each has its own open and close."""
    out = []
    for d in days:
        for s, e in C.day_buckets(d, "1"):
            if e <= until:
                i = len(out)
                out.append({"t": s, "o": 100 + i * 0.1, "h": 101 + i * 0.1, "l": 99 + i * 0.1, "c": 100.05 + i * 0.1, "v": 10})
    return out


def candle(mins, t):
    return {"t": t, "o": mins[0]["o"], "h": max(m["h"] for m in mins), "l": min(m["l"] for m in mins), "c": mins[-1]["c"],
            "v": sum(m["v"] for m in mins)}


def candles_of(minutes, days, tf, session="eth"):
    out = []
    for d in days:
        for s, e in C.day_buckets(d, tf, session):
            mins = [m for m in minutes if s <= m["t"] < e]
            if mins:
                out.append(candle(mins, s))
    return out


def halve(bars, minutes, t, keep):
    """The candle at `t` with only the minutes `keep(k)` of it."""
    mins = [m for k, m in enumerate(x for x in minutes if t <= x["t"] < t + 300) if keep(k)]
    return [candle(mins, t) if b["t"] == t else b for b in bars]


@pytest.mark.parametrize("tf,session", SERIES)
def test_M1_whole_candles_pass_and_each_finished_one_is_counted(tf, session):
    now = at(WED, 14, 3)
    m = minutes_of([WED], now)
    v = C.check_own_minutes(now, tf, candles_of(m, [WED], tf, session), m, session=session)
    want = sum(1 for s, e in C.day_buckets(WED, tf, session) if e <= now - C.OWN_MINUTES_SETTLE_S)
    assert tuple(v) == (C.PASS, f"compared={want}") and want >= 9


def test_M2_a_candle_with_two_of_its_five_minutes_fails_by_its_time():
    now = at(WED, 14, 3)
    m = minutes_of([WED], now)
    bars = halve(candles_of(m, [WED], "5"), m, at(WED, 12, 20), lambda k: k < 2)
    assert tuple(C.check_own_minutes(now, "5", bars, m)) == (C.FAIL, "11-11 12:20")


def test_M3_a_candle_without_its_first_minutes_fails_too():
    now = at(WED, 14, 3)
    m = minutes_of([WED], now)
    bars = halve(candles_of(m, [WED], "5"), m, at(WED, 12, 20), lambda k: k >= 2)
    assert tuple(C.check_own_minutes(now, "5", bars, m)) == (C.FAIL, "11-11 12:20")


def test_M4_a_wick_or_late_volume_is_no_failure():
    now = at(WED, 14, 3)
    m = minutes_of([WED], now)
    bars = [{**b, "h": b["h"] + 3, "l": b["l"] - 3, "v": b["v"] // 5} for b in candles_of(m, [WED], "5")]
    assert C.check_own_minutes(now, "5", bars, m).status == C.PASS


def test_M5_a_candle_is_judged_five_minutes_after_its_end():
    t = at(WED, 12, 20)
    for now, want in ((t + 300 + 299, C.PASS), (t + 300 + 300, C.FAIL)):
        m = minutes_of([WED], now)
        bars = halve(candles_of(m, [WED], "5"), m, t, lambda k: k < 2)
        assert C.check_own_minutes(now, "5", bars, m).status == want


def test_M6_only_a_candle_whose_every_minute_the_answer_holds():
    now = at(WED, 14, 3)
    full = minutes_of([WED], now)
    bars = candles_of(full, [WED], "5")
    t = at(WED, 12, 20)
    from_inside = [m for m in full if m["t"] >= t + 120]           # the 1m answer begins at 12:22 ...
    assert C.check_own_minutes(now, "5", bars, from_inside).status == C.PASS
    until_inside = [m for m in full if m["t"] < t + 120]           # ... or ends at 12:21 (its tail is late)
    assert C.check_own_minutes(now, "5", bars, until_inside).status == C.PASS
    from_start = [m for m in full if m["t"] >= t]                  # from its first minute on it is judged
    bad = halve(bars, full, t, lambda k: k < 2)
    assert tuple(C.check_own_minutes(now, "5", bad, from_start)) == (C.FAIL, "11-11 12:20")


def test_M7_several_wrong_candles_are_counted_from_the_first():
    now = at(WED, 14, 3)
    m = minutes_of([WED], now)
    bars = candles_of(m, [WED], "5")
    for hh, mm in ((12, 35), (12, 20), (13, 0)):
        bars = halve(bars, m, at(WED, hh, mm), lambda k: k < 2)
    assert tuple(C.check_own_minutes(now, "5", bars, m)) == (C.FAIL, "11-11 12:20 and 2 more")


def test_M8_a_thin_name_warns():
    now = at(WED, 14, 3)
    m = minutes_of([WED], now)
    bars = halve(candles_of(m, [WED], "5"), m, at(WED, 12, 20), lambda k: k < 2)
    assert C.check_own_minutes(now, "5", bars, m, thin=True).status == C.WARN


def test_M9_nothing_to_compare_is_not_observed():
    now = at(WED, 14, 3)
    m = minutes_of([WED], now)
    bars = candles_of(m, [WED], "5")
    for b, mm in ((bars, []), (bars, None), ([], m), (bars[:1], m[1:])):
        assert C.check_own_minutes(now, "5", b, mm).status == C.SKIP


@pytest.mark.parametrize("days,now", [((date(2026, 11, 27),), at(date(2026, 11, 27), 16, 30)),      # 1 PM close
                                      ((date(2026, 11, 13), date(2026, 11, 16)), at(date(2026, 11, 16), 11, 2))])
def test_M10_a_half_day_and_a_weekend_between(days, now):
    m = minutes_of(days, now)
    for tf, session in SERIES:
        bars = candles_of(m, days, tf, session)
        assert C.check_own_minutes(now, tf, bars, m, session=session).status == C.PASS, (tf, session)
    t = at(days[-1], 10, 20)
    assert tuple(C.check_own_minutes(now, "5", halve(candles_of(m, days, "5"), m, t, lambda k: k < 2), m)) == (
        C.FAIL, f"{days[-1]:%m-%d} 10:20")


# ───────────────────────────── the round

class Edge:
    """Serves each ticker's candles as the sum of its minutes, at the clock's time. `half`: tickers whose 12:20 candle holds
    only two of them. `late`: {tf: seconds after its newest candle's end for which that tail is unverified}."""
    requests = 0

    def __init__(self, clock, half=(), no_minutes=(), late=None):
        self.clock, self.half, self.no_minutes, self.late, self.paths = clock, set(half), set(no_minutes), late or {}, []

    def get_json(self, path, max_retries=2, deadline=None):
        self.requests += 1
        self.paths.append(path)
        u = urlparse(path)
        sym, q = u.path.rsplit("/", 1)[-1], {k: v[0] for k, v in parse_qs(u.query).items()}
        tf, sess, now = q["tf"], q.get("session", "eth"), int(self.clock.t)
        out = {"status": 200, "ms": 80, "headers": {}, "retries": 0, "error": None, "clean": True}
        if tf == "1" and sym in self.no_minutes:
            return {**out, "status": 502, "body": None, "error": "bad gateway", "clean": False}
        if tf == "D":
            return {**out, "body": {"bars": [{"t": WED.isoformat(), "o": 1, "h": 2, "l": 0.5, "c": 1.5, "v": 10}]}}
        m = minutes_of([C.prev_trading_day(WED), WED], now)
        bars = m if tf == "1" else candles_of(m, [C.prev_trading_day(WED), WED], tf, sess)
        if tf == "5" and sym in self.half:
            bars = halve(bars, m, at(WED, 12, 20), lambda k: k < 2)
        body = {"bars": bars, "tail_status": "current", "newest_bar_is_forming": False}
        if now % C.STEP_S[tf] < self.late.get(tf, 0):
            body["tail_status"], out["headers"] = "unverified", {"retry-after": "3"}
        return {**out, "body": body}


class Clock:
    def __init__(self, t):
        self.t = t

    def now(self):
        return self.t

    def sleep(self, s):
        self.t += s


def round_(edge, clock, **kw):
    cfg = runner.Config(liquid=("SPY", "TSLA"), thin=(), stream=False, heartbeat_url="http://test/heartbeat", **kw)
    return runner.run_cycle(edge, cfg, C.LabelWindow(), now_fn=clock.now, sleep=clock.sleep)


def test_M11_the_alert_names_ticker_and_candle_and_no_request_is_added():
    clock = Clock(at(WED, 12, 33))
    edge = Edge(clock, half={"TSLA"})
    cyc = round_(edge, clock)
    assert cyc.observations["own_minutes|5"] == (True, "1/2 tickers: TSLA (11-11 12:20)")
    for lab in ("15", "30", "60rth", "60eth"):
        assert cyc.observations[f"own_minutes|{lab}"] == (False, "0/2")
    assert "own_minutes|1" not in cyc.observations and "own_minutes|D" not in cyc.observations
    assert len(edge.paths) == 2 * len(runner.SERIES)
    ev = alerting.step({}, {"own_minutes|5": cyc.observations["own_minutes|5"]}, cyc.at, n_fail=1)[1]
    assert "`own_minutes|5` 1/2 tickers: TSLA (11-11 12:20)" in alerting.format_events(ev, cyc.at)


def test_M12_it_stays_open_until_the_candle_is_right():
    clock = Clock(at(WED, 12, 33))
    edge, st, seen = Edge(clock, half={"TSLA"}), {}, []
    for k in range(30):                                            # two and a half hours, a round every five minutes
        clock.t = at(WED, 12, 33) + 300 * k
        if k == 24:
            edge.half = set()                                      # put right at 14:33
        cyc = round_(edge, clock)
        st, ev = alerting.step(st, {"own_minutes|5": cyc.observations["own_minutes|5"]}, cyc.at, n_fail=2, n_clear=2)
        seen += [(k, e.kind) for e in ev]
    assert seen == [(1, "open"), (25, "resolve")]


def test_M13_a_tail_asked_again_keeps_the_verdict(monkeypatch):
    clock = Clock(at(WED, 12, 35, 2))
    monkeypatch.setattr(runner.time, "monotonic", clock.now)
    edge = Edge(clock, half={"TSLA"}, late={"5": 40})
    cyc = round_(edge, clock)
    assert sum("TSLA?tf=5&" in p for p in edge.paths) >= 3, "NON-VACUITY: asked, asked once more, and again at the end"
    assert cyc.observations["tail_status|5"][0] is False
    assert cyc.observations["own_minutes|5"] == (True, "1/2 tickers: TSLA (11-11 12:20)")


def test_M14_without_minutes_there_is_no_verdict():
    clock = Clock(at(WED, 12, 33))
    cyc = round_(Edge(clock, half={"TSLA"}, no_minutes={"SPY", "TSLA"}), clock)
    assert not any(k.startswith("own_minutes") for k in cyc.observations)
    assert cyc.observations["http|1"][0] and not cyc.observations["freshness|5"][0]
    one = round_(Edge(clock, half={"TSLA"}, no_minutes={"TSLA"}), clock)     # never another ticker's minutes
    assert one.observations["own_minutes|5"] == (False, "0/1")


@pytest.mark.parametrize("late,asked", [({}, 2), ({"1": 40}, 6)])      # (each 1m series once; or twice and again at the end)
def test_M15_no_bars_stay_behind(monkeypatch, late, asked):
    got = []
    fold = runner.fold_pair_results
    monkeypatch.setattr(runner, "fold_pair_results", lambda results: got.extend(results) or fold(results))
    clock = Clock(at(WED, 12, 33, 2))
    monkeypatch.setattr(runner.time, "monotonic", clock.now)
    edge = Edge(clock, late=late)
    round_(edge, clock)
    assert sum("tf=1&" in p for p in edge.paths) == asked, "NON-VACUITY: the case this row is for"
    assert len(got) == 2 * len(runner.SERIES) and not any("bars" in r for r in got)
