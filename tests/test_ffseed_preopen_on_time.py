"""THE PRE-OPEN RE-READ STARTS AT ITS HOUR (2026-12-29; api/services/ffseed.py `_night_room`, `_wait_s`;
ffseed_preopen.starts_in).

The defect this pins (the worker's log, the five weekday mornings of 12-18 to 12-29): the pre-open re-read, which carries
the closing cross and every other late print into the packs devices hold through the session, may begin at 01:30 ET
(06:30Z) and began 8 to 51 minutes later on every one of them, behind the night's post-market 1m pass (`tick`: up to 45
minutes a turn, across that hour or begun after it). Its reads stop at a fixed time before the open, so on 12-18 and 12-22
it reached 1,700 and 1,354 symbols, less than half of the ~3,640 main ones.

The night is the real loop (`ffseed._loop`: its `tick`, its wait, the 1m pass's own rules and `backfill`, the pre-open
re-read's own rules) over a fake clock; only the vendor, the builds and the store are stand-ins. ON MASTER'S CODE THE SAME
MODEL GIVES THE LOG'S OWN START, within 5 seconds, on every morning (`SEEN`); WITH FFSEED_PREOPEN_FIRST=0 it does so
here too, less the universe's read (24 to 130 s), which the 1m pass's 45 minutes now include.
"""
from __future__ import annotations

import time
from datetime import date, datetime, timedelta, timezone

import pytest

from api.services import data_sync, ffseed, ffseed_eth, ffseed_preopen as pre, one_writer
from api.services import ffseed_served  # noqa: F401 -- before any clock is replaced: it keeps the `time.time` it finds (`_wall`)
from api.services import ffseed_intraday as intraday
from api.services import ffseed_onemin as onemin
from api.services import ffseed_served  # noqa: F401 -- before any test moves the clock: it takes its own at import

ET = ffseed.ET


def utc(d: date, hms: str) -> float:
    h, m, s = (int(x) for x in hms.split(":"))
    return datetime(d.year, d.month, d.day, h, m, s, tzinfo=timezone.utc).timestamp()


def hms(t: float) -> str:
    return datetime.fromtimestamp(t, timezone.utc).strftime("%H:%M:%S")


class Stop(Exception):
    pass


class Night:
    """One night of the worker. `left`: how many symbols the night's 1m pass still has to ask, at `read_s` seconds each,
    after `universe_s` seconds for the universe. The pre-open re-read reads to its own stop (or `reads_s`), then its
    publishes take `main_s`, `eth_s` and `wm_s`. The share steps take `share_s` a turn."""

    def __init__(self, monkeypatch, asof: date, t: float, *, left: int, read_s: float, universe_s: float = 30.0,
                 share_s: float = 120.0, main_s: float = 1500.0, eth_s: float = 660.0, wm_s: float = 1300.0,
                 reads_s: float = None, until: float = None):
        self.t, self.asof, self.iso = float(t), asof, asof.isoformat()
        self.until = float(intraday.gap_end(asof)) if until is None else float(until)
        self.syms = [f"S{i}" for i in range(left)]
        self.read_s, self.universe_s, self.share_s = read_s, universe_s, share_s
        self.starts, self.passes, self.turns, self.sleeps, self.eth_asked = [], [], [], [], []
        self.fail_reads, self.fail_publish = False, 0
        self.mp = monkeypatch
        mp = monkeypatch
        mp.setattr(time, "time", lambda: self.t)
        mp.setattr(ffseed.time, "sleep", self.sleep)
        mp.setattr(ffseed, "_BOOT_DELAY", 0)
        mp.setattr(ffseed, "_go_on", False, raising=False)
        # the loop's other steps
        mp.setattr(ffseed, "_loop_once", self.turn)
        mp.setattr(ffseed_eth, "run_due", lambda *a, **k: self.eth_asked.append(self.t))
        mp.setattr(one_writer, "publish_eth_due", lambda *a, **k: None)
        mp.setattr(ffseed, "share_steps", self.share)
        mp.setattr(ffseed, "drain_due", lambda *a, **k: None)
        mp.setattr(data_sync, "credentials_ok", lambda: True)
        mp.setattr(ffseed, "withdraw_npd_if_off", lambda: None)
        mp.setattr(ffseed, "forced_rebuild_due", lambda now: None)
        mp.setattr(ffseed, "should_build", lambda now: False)
        mp.setattr(intraday, "eth_catchup_due", lambda *a, **k: None)
        # the night's build is out, and its regular-session 1m pass is done
        mp.setattr(ffseed, "_read_marker", lambda: asof.strftime("%Y%m%d"))
        mp.setattr(ffseed, "_read_published_manifest", lambda: {"asof": self.iso, "build": "B0"})
        onemin._write_pass_marker(self.iso)
        # the 1m pass: its own rules over a stand-in store and vendor
        real = onemin.backfill
        mp.setattr(onemin, "backfill", lambda a, **kw: self.passed(kw, real(a, clock=lambda: self.t, **kw)))
        mp.setattr(ffseed, "fill_universe", self.universe)
        mp.setattr(ffseed, "main_first", lambda syms: list(syms))
        mp.setattr(ffseed_eth, "pack_symbols", lambda a: [])
        mp.setattr(onemin, "snapshot_quiet", lambda a: None)
        mp.setattr(onemin, "_stored_last_ts", lambda sym: onemin.last_rth_minute_ts(asof))
        mp.setattr(onemin, "_day_tail", lambda sym, tf, d: onemin.last_rth_minute_ts(asof))
        mp.setattr(onemin, "known_complete", lambda a, after=None, **k: self.whole().__contains__)
        mp.setattr(onemin, "protected_symbols", lambda: None)
        mp.setattr(onemin, "_store_rev", lambda sym: 1)
        mp.setattr(onemin, "_fetch", self.fetch)
        # the pre-open re-read: its own rules, its work a stand-in
        mp.setattr(pre, "_runs", {})
        mp.setattr(pre, "reread", self.reread)
        mp.setattr(pre, "_publish_main", self.publish_main)
        mp.setattr(ffseed_eth, "publish", self.took(eth_s, {"build": "E1"}))
        mp.setattr(pre, "wm_now", self.took(wm_s, True))
        mp.setattr(pre, "MAIN_PUBLISH_S", 30 * 60)      # what it held for its publishes on those mornings: its reads end at
        mp.setattr(pre, "ETH_PUBLISH_S", 8 * 60)        # 07:54:15Z here, whatever it holds one day
        self.main_s, self.reads_s = main_s, reads_s

    # the clock
    def sleep(self, s):
        self.sleeps.append(float(s))
        self.t += float(s)
        if self.t >= self.until:
            raise Stop

    def now(self):
        return datetime.fromtimestamp(self.t, ET)

    def took(self, s, answer):
        def step(*a, **k):
            self.t += s
            return answer
        return step

    # the steps
    def turn(self):
        self.turns.append(self.t)
        ffseed.tick(self.now())

    def share(self):
        self.t += self.share_s

    def universe(self):
        self.t += self.universe_s
        return list(self.syms)

    def fetch(self, sym, frm, to):
        self.t += self.read_s
        if self.fail_reads:
            raise RuntimeError("the vendor")
        return []                                  # no trade after the close: the symbol is whole

    def passed(self, kw, st):
        self.passes.append((self.t, kw.get("deadline"), st))
        return st

    def whole(self):
        return set((onemin.load_eth_ledger()["sessions"].get(self.iso) or {}).get("done") or ())

    def reread(self, asof, symbols=None, **k):
        self.starts.append(self.t)
        stop = intraday.gap_end(asof) - pre.reserve_s()
        self.t = max(self.t, stop if self.reads_s is None else self.t + self.reads_s)
        return {"changed": {"main": True, "eth": True, "ext": True}}

    def publish_main(self, asof, reserve=0.0):
        self.t += self.main_s
        if self.fail_publish:
            self.fail_publish -= 1
            raise RuntimeError("the bucket")
        return {"build": "M1"}

    def run(self, *, wait: bool = True, go_on: bool = False):
        """From a wait of the loop (`wait`; `go_on`: the one after the night's build, or after a 1m pass its deadline cut)
        or from a boot, to `until`."""
        with pytest.raises(Stop):
            if wait:
                self.mp.setattr(ffseed, "_go_on", go_on, raising=False)
                ffseed._rest(ffseed._SLEEP_SECONDS)
            ffseed._loop()
        return self


@pytest.fixture(autouse=True)
def _night_env(monkeypatch, tmp_path):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    for name in ("FFSEED_PREOPEN_FIRST", "FFSEED_PREOPEN_REREAD", "FFSEED_PREOPEN_MAIN", "FFSEED_PREOPEN_AT_MIN",
                 "FFSEED_PREOPEN_EXT", "FFSEED_1M_ETH",
                 "FFSEED_1M_BACKFILL", "FFSEED_1M_DEADLINE_S", "FFSEED_INTRADAY_BACKFILL", "FFSEED_SERVED", "FFSEED_SERVED_PASS"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("FFSEED_ETH_ENABLED", "1")          # as on the worker: the extended packs and their ext list are on
    monkeypatch.setenv("FFSEED_ETH_EXT", "1")
    monkeypatch.setenv("FFSEED_1M_ETH_PER_MIN", "0")       # the reads take `read_s`: no pacing on top
    monkeypatch.setenv("FFSEED_1M_WORKERS", "1")
    monkeypatch.setenv("FFSEED_1M_ETH_CATCHUP", "0")


def hour_of(asof: date) -> float:
    return float(pre.start_ts(asof))


# ---- the five mornings, from the worker's log ------------------------------------------------------------------------
# (as-of, the instant its last wait before the re-read began, boot?, symbols the 1m pass still had to ask, seconds a read,
#  seconds of the universe's read, what was left unread when the packs were out: the log's `not_reached`)
MORNINGS = {
    "12-18": (date(2026, 12, 17), "06:31:41", True, 5093, 2700 / 4764, 130, 329),
    "12-22": (date(2026, 12, 21), "06:05:39", False, 10893, 2700 / 6663, 28, 4230),
    "12-23": (date(2026, 12, 22), "05:22:55", False, 8600, 2700 / 6455, 41, 2145),
    "12-24": (date(2026, 12, 23), "05:34:04", False, 4938, 2009 / 4938, 24, 0),
    "12-29": (date(2026, 12, 28), "05:49:35", False, 4702, 1924.6 / 4702, 27, 0),
}
#: when the re-read began, by the log (the 1m pass's last line): what this model gives on the code before the fix
SEEN = {"12-18": "07:18:56", "12-22": "07:21:08", "12-23": "06:38:38", "12-24": "06:37:58", "12-29": "06:52:08"}


def morning(monkeypatch, day: str) -> Night:
    asof, since, boot, left, read_s, universe_s, _unread = MORNINGS[day]
    n = Night(monkeypatch, asof, utc(asof + timedelta(days=1), since), left=left, read_s=read_s, universe_s=universe_s)
    return n.run(wait=not boot, go_on=True)


@pytest.mark.parametrize("day", sorted(MORNINGS))
def test_on_each_of_the_five_mornings_the_re_read_begins_within_a_minute_of_its_hour(monkeypatch, day):
    n = morning(monkeypatch, day)
    asof, since, boot = MORNINGS[day][:3]
    may = max(hour_of(asof), utc(asof + timedelta(days=1), since) if boot else 0.0)      # (12-18: a deploy booted it 06:31Z)
    assert len(n.starts) == 1, "one re-read a session"
    assert 0 <= n.starts[0] - may <= 60, f"begun {hms(n.starts[0])}Z, the log's own start was {SEEN[day]}Z"


@pytest.mark.parametrize("day", sorted(MORNINGS))
def test_switched_off_each_morning_begins_when_the_log_says_it_began(monkeypatch, day):
    """FFSEED_PREOPEN_FIRST=0 is the way back without a deploy of the code: the loop's turns as they were on the five
    mornings. (The 1m pass's 45 minutes count from its call now, so a pass they cut ends its universe's read sooner.)"""
    monkeypatch.setenv("FFSEED_PREOPEN_FIRST", "0")
    n = morning(monkeypatch, day)
    asof, universe_s = MORNINGS[day][0], MORNINGS[day][5]
    off = n.starts[0] - utc(asof + timedelta(days=1), SEEN[day])
    assert len(n.starts) == 1 and -universe_s - 10 <= off <= 5, f"begun {hms(n.starts[0])}Z, the log's own start {SEEN[day]}Z"
    assert all(d is None for _t, d, _st in n.passes), "no pass is given a bound of the re-read's"
    assert set(n.sleeps) <= {0.0, 1800.0}, "every wait is the loop's own"


@pytest.mark.parametrize("day", sorted(MORNINGS))
def test_what_the_1m_pass_leaves_unread_on_the_mornings_it_gave_way(monkeypatch, day):
    """What the hour takes from the 1m pass, the 30-minute waits it no longer makes give back: three of the five mornings
    end with every symbol's post-market read, as many as before or more, all of it before the hour. The two whose night's
    work was done late leave the least traded to the next day's pass (which asks every symbol anyway, for the new day):
    12-22 (done 06:05Z) two in three of those it still had to ask, 12-18 (a deploy booted the worker after the hour) all.
    None goes on after the re-read: each time it ended with less than 45 minutes before the open."""
    n = morning(monkeypatch, day)
    unread, before = len(n.syms) - len(n.whole()), MORNINGS[day][-1]
    if day in ("12-23", "12-24", "12-29"):
        assert unread == 0 and onemin.read_pass_marker() == onemin.eth_marker(n.asof), f"{unread} unread ({before} before)"
    else:
        assert unread / len(n.syms) == pytest.approx({"12-18": 1.0, "12-22": 0.676}[day], abs=0.002), unread
    ends = [t for t, _d, _st in n.passes]
    assert all(t <= hour_of(n.asof) + 30 for t in ends), "no 1m pass ran into the re-read's hour, and none began after it"
    assert all(t <= n.starts[0] for t in n.eth_asked), "nor is a build of the extended packs asked for after the re-read"


def test_a_night_done_before_midnight_runs_the_1m_pass_at_once_and_waits_for_the_hour(monkeypatch):
    """12-29 from the turn that published its packs (04:31:56Z): the post-market pass begins a second later, goes on when
    its own 45 minutes cut it, and is whole before the hour; the loop then waits to the hour, not past it."""
    asof = date(2026, 12, 28)
    n = Night(monkeypatch, asof, utc(date(2026, 12, 29), "04:31:56"), left=9403, read_s=2700 / 5938, universe_s=27)
    n.run(go_on=True)
    assert hms(n.turns[0]) == "04:31:57" and n.passes[0][2]["not_reached"] > 0, "begun at once, cut by its own deadline"
    assert n.turns[1] - n.passes[0][0] <= n.share_s + 2, "it goes on without the 30-minute wait"
    assert onemin.read_pass_marker() == onemin.eth_marker(asof) and n.passes[1][0] < hour_of(asof)
    assert 0 <= n.starts[0] - hour_of(asof) <= 5


# ---- the rules, one by one -------------------------------------------------------------------------------------------

THU, FRI = date(2026, 12, 17), date(2026, 12, 18)          # (12-17: its next session is Friday; 12-18: a weekend follows)


def test_the_switch_is_read_at_every_turn(monkeypatch):
    seen = []
    n = Night(monkeypatch, THU, utc(FRI, "06:00:00"), left=5000, read_s=0.41)
    monkeypatch.setattr(onemin, "run_pass", lambda *a, **k: seen.append(k) or {"eth": True, "not_reached": 9})
    monkeypatch.setenv("FFSEED_PREOPEN_FIRST", "0")
    ffseed.tick(n.now())
    assert "deadline" not in seen[0] and ffseed._wait_s(1800) == 1800.0
    monkeypatch.setenv("FFSEED_PREOPEN_FIRST", "1")
    assert ffseed._wait_s(1800) == 1800.0, "nothing of the turn before is left over"
    ffseed.tick(n.now())
    assert seen[1]["deadline"] == 1800.0 and ffseed._wait_s(1800) == ffseed.TURN_NOW_S


def test_an_hour_that_came_while_the_turn_was_working_is_not_waited_for_again(monkeypatch):
    """The night's build and its share steps end at 06:50Z (a long build): the re-read begins then, not 30 minutes later."""
    n = Night(monkeypatch, THU, utc(FRI, "06:50:00"), left=0, read_s=0.4)
    onemin._write_pass_marker(onemin.eth_marker(THU))
    n.run()
    assert hms(n.starts[0])[:5] == "06:50"


def test_over_a_weekend_the_1m_pass_goes_on_after_the_re_read(monkeypatch):
    """The re-read of a Friday takes its whole universe (hours): the 1m pass it cut goes on as soon as it is done."""
    n = Night(monkeypatch, FRI, utc(date(2026, 12, 19), "06:10:00"), left=9000, read_s=0.41, reads_s=5 * 3600,
              until=utc(date(2026, 12, 19), "18:00:00"))
    n.run(go_on=True)
    first, second = n.passes[0], n.passes[1]
    assert first[2]["not_reached"] > 0 and first[0] <= n.starts[0] <= first[0] + 60
    assert second[0] > n.starts[0] + 5 * 3600 and onemin.read_pass_marker() == onemin.eth_marker(FRI)
    assert n.turns[2] - n.turns[1] <= 5 * 3600 + n.main_s + 660 + 1300 + n.share_s + 60, "no 30-minute wait before it"


def test_a_1m_pass_is_not_begun_right_before_the_hour_nor_run_into_the_next_session(monkeypatch):
    left = {"n": 0}
    n = Night(monkeypatch, THU, utc(FRI, "06:26:00"), left=5000, read_s=0.41)
    monkeypatch.setattr(onemin, "run_pass", lambda *a, **k: left.update(n=left["n"] + 1) or {})
    ffseed.tick(n.now())
    assert left["n"] == 0, "4 minutes before the hour: its universe alone may take 2"
    n.t = hour_of(THU) + 5
    ffseed.tick(n.now())
    assert left["n"] == 0, "the re-read is due: the turn is its"
    with monkeypatch.context() as mp:
        mp.setenv("FFSEED_PREOPEN_AT_MIN", "300")
        n.t = utc(FRI, "08:00:00")
        assert ffseed._night_room(THU, n.now()) == 3600.0, "an hour set after the open (05:00 ET) moves no bound past it"
    pre.save_state({"asof": n.iso, "done": True, "tries": 1})
    n.t = intraday.gap_end(THU) - 240
    ffseed.tick(n.now())
    assert left["n"] == 0, "4 minutes before the next session's 04:00 ET"
    seen = []
    monkeypatch.setattr(onemin, "run_pass", lambda *a, **k: seen.append(k) or {})
    monkeypatch.setenv("FFSEED_1M_DEADLINE_S", "5400")
    n.t = intraday.gap_end(THU) - 3000
    ffseed.tick(n.now())
    assert [k["deadline"] for k in seen] == [3000.0], "the re-read is done: up to the next session's 04:00 ET, no further"


def test_after_the_re_read_the_1m_pass_needs_45_minutes_before_the_open(monkeypatch):
    """(review A of #6784) After the pass the same turn asks for a rebuild of the extended packs, and nothing checks the
    time left for that one: 29 minutes on 12-29. With the re-read still ahead the pass's 5 minutes stand (above)."""
    seen = []
    n = Night(monkeypatch, THU, utc(FRI, "08:00:00"), left=400, read_s=0.41)
    pre.save_state({"asof": n.iso, "done": True, "tries": 1})
    monkeypatch.setattr(onemin, "run_pass", lambda *a, **k: seen.append(k) or {})
    for left_min, begun in ((46, True), (44, False)):
        seen.clear()
        n.t = intraday.gap_end(THU) - left_min * 60
        monkeypatch.setattr(ffseed, "_go_on", True)
        assert ffseed._wait_s(1800) == (ffseed.TURN_NOW_S if begun else 1800.0), left_min
        ffseed.tick(n.now())
        assert bool(seen) is begun, left_min


def test_a_few_symbols_left_at_the_re_reads_end_are_left_to_the_evening(monkeypatch):
    """The morning the reviewer described: the re-read and its publishes end at 08:53Z with 400 symbols of the 1m pass
    left, three minutes' work. Read then, the same turn would ask for the extended packs' rebuild at 08:57Z."""
    n = Night(monkeypatch, THU, utc(FRI, "06:28:00"), left=400, read_s=0.41)
    n.run(go_on=True)
    assert [hms(t)[:5] for t in n.turns] == ["06:30"] and n.passes == []
    assert n.eth_asked == [n.turns[0]] and n.sleeps[-1] == 1800.0


def test_a_pass_that_gave_way_is_next_and_costs_no_turn_in_between(monkeypatch):
    """From 06:26Z, too late to begin it: ONE wait, to the hour, not a turn a second until it; the re-read; then the pass
    that gave way, without the 30 minutes. And none is begun, nor waited for a second at a time, when the re-read ends
    less than 5 minutes before the next session."""
    n = Night(monkeypatch, THU, utc(FRI, "06:26:00"), left=6000, read_s=0.41, reads_s=1800)
    n.run(go_on=True)
    assert hms(n.turns[0]) == "06:30:01" and n.starts == [n.turns[0]]
    assert n.turns[1] == n.starts[0] + 1800 + n.main_s + 660 + 1300 + n.share_s + 1, "an hour before the open"
    assert abs(n.passes[0][0] - n.passes[0][2]["secs"] - n.turns[1]) < 1, "the second turn is the 1m pass's"
    assert len(n.turns) == 2 and onemin.read_pass_marker() == onemin.eth_marker(THU)


def test_a_re_read_that_ends_right_before_the_open_is_followed_by_the_usual_wait(monkeypatch):
    n = Night(monkeypatch, THU, utc(FRI, "06:29:00"), left=5000, read_s=0.41, reads_s=5150)      # done 08:55:31Z
    n.run(go_on=True)
    assert len(n.turns) == 1 and n.passes == [] and n.sleeps[-1] == 1800.0


def test_the_regular_sessions_1m_pass_and_a_night_without_the_re_read_keep_their_own_bounds(monkeypatch):
    seen = []
    n = Night(monkeypatch, THU, utc(FRI, "21:25:00"), left=10, read_s=0.4)      # Friday 16:25 ET: Friday's own pass
    monkeypatch.setattr(onemin, "run_pass", lambda asof, **k: seen.append((asof, k)) or {})
    ffseed.tick(n.now())
    assert seen and seen[0][0] == FRI and "deadline" not in seen[0][1], "nothing owns an hour of the evening"
    monkeypatch.setenv("FFSEED_PREOPEN_REREAD", "0")
    n.t = utc(FRI, "06:00:00")
    ffseed.tick(n.now())
    assert seen[1][0] == THU and "deadline" not in seen[1][1], "the re-read off: its own 45 minutes"
    assert ffseed._wait_s(1800) == 1800.0
    monkeypatch.delenv("FFSEED_PREOPEN_REREAD")
    ffseed.tick(n.now())
    assert seen[2][1]["deadline"] == 1800.0, "on: to its hour"
    n.t = utc(FRI, "05:00:00")
    ffseed.tick(n.now())
    assert "deadline" not in seen[3][1], "an hour and a half away: its own 45 minutes"
    n.t = utc(FRI, "06:00:00")
    assert ffseed._wait_s(1800) == 1800.0, "06:00Z: the hour is 30 minutes away, no sooner turn is needed"
    n.t = utc(FRI, "06:20:00")
    assert ffseed._wait_s(1800) == 601.0


def test_a_regular_session_a_missed_night_still_owes_is_read_in_the_morning_as_before(monkeypatch):
    """The worker was down all night: at 05:00 ET on Friday, Thursday's regular minutes are still to be read. No hour
    bounds that pass (the night is over): it never gives way to an open that has been."""
    seen = []
    n = Night(monkeypatch, THU, utc(FRI, "10:00:00"), left=10, read_s=0.4)
    onemin._write_pass_marker("2026-12-16")
    monkeypatch.setattr(onemin, "run_pass", lambda asof, **k: seen.append((asof, k)) or {})
    ffseed.tick(n.now())
    assert [asof for asof, _k in seen] == [THU] and "deadline" not in seen[0][1]


def test_a_night_whose_build_is_not_out_waits_for_nothing(monkeypatch):
    n = Night(monkeypatch, THU, utc(FRI, "06:20:00"), left=10, read_s=0.4)
    monkeypatch.setattr(ffseed, "_read_marker", lambda: "20261216")
    assert pre.starts_in(n.now()) is None and ffseed._wait_s(1800) == 1800.0
    n.t = hour_of(THU) + 60
    monkeypatch.setattr(ffseed, "_read_published_manifest", lambda: {"asof": "2026-12-16"})
    assert pre.starts_in(n.now()) is None and ffseed._wait_s(1800) == 1800.0


def test_a_failing_vendor_is_not_asked_again_without_the_usual_wait(monkeypatch):
    """Only a pass its DEADLINE cut goes on at once. One whose reads failed keeps the loop's 30 minutes."""
    n = Night(monkeypatch, THU, utc(FRI, "03:00:00"), left=40, read_s=1.0, share_s=5)
    n.fail_reads = True
    n.run(go_on=True)
    before = [t for t in n.turns if t < hour_of(THU) - 1800]
    assert len(before) >= 4
    assert all(b - a >= 1800 for a, b in zip(before, before[1:])), "a wait of 30 minutes between two turns that failed"


def test_the_re_reads_second_turn_keeps_the_usual_wait(monkeypatch):
    """A bucket that has just failed is not asked again at once: its second turn comes with the loop's next one."""
    n = Night(monkeypatch, THU, utc(FRI, "06:20:00"), left=0, read_s=0.4, reads_s=600, main_s=60)
    onemin._write_pass_marker(onemin.eth_marker(THU))
    n.fail_publish = 1
    n.run()
    assert len(n.starts) == 1 and pre.load_state()["tries"] == 2 and pre.load_state()["done"], "retried, not read again"
    assert n.turns[1] - n.turns[0] >= 1800


def test_a_refused_timeframes_retry_keeps_its_wait(monkeypatch):
    n = Night(monkeypatch, THU, utc(FRI, "03:00:00"), left=5000, read_s=0.41)
    monkeypatch.setattr(ffseed, "gated_retry_due", lambda now=None: THU)
    monkeypatch.setattr(ffseed, "_go_on", True)
    assert ffseed._wait_s(1800) == 1800.0
    monkeypatch.setattr(ffseed, "gated_retry_due", lambda now=None: None)
    monkeypatch.setattr(ffseed, "_go_on", True)
    assert ffseed._wait_s(1800) == ffseed.TURN_NOW_S
    assert ffseed._wait_s(1800) == 1800.0, "once: the next turn says again whether it goes on"
    assert n.starts == []


def test_the_turn_that_published_the_nights_build_hands_over_to_the_1m_pass(monkeypatch):
    n = Night(monkeypatch, THU, utc(FRI, "03:00:00"), left=10, read_s=0.4)
    monkeypatch.setattr(ffseed, "should_build", lambda now: True)
    monkeypatch.setattr(ffseed, "nightly", lambda asof, **k: {"build": "B0"})
    ffseed.tick(n.now())
    assert ffseed._wait_s(1800) == ffseed.TURN_NOW_S

    def refused(asof, **k):
        raise ffseed.SeedBuildError("nothing to publish")
    monkeypatch.setattr(ffseed, "nightly", refused)
    with pytest.raises(ffseed.SeedBuildError):
        ffseed.tick(n.now())
    assert ffseed._wait_s(1800) == 1800.0, "a build that failed is tried again after the usual wait"


def test_an_hour_that_cannot_be_read_never_stops_the_loop(monkeypatch):
    n = Night(monkeypatch, THU, utc(FRI, "06:20:00"), left=10, read_s=0.4)

    def boom(*a, **k):
        raise RuntimeError("the state file")
    monkeypatch.setattr(pre, "starts_in", boom)
    assert ffseed._wait_s(1800) == 1800.0
    assert ffseed._night_room(THU, n.now()) == intraday.gap_end(THU) - n.t, "the 04:00 ET bound alone"


def test_the_1m_passs_bound_counts_from_the_call_the_universes_read_included(monkeypatch):
    """12-18: the universe's read took 130 s, and the 45 minutes began after it."""
    n = Night(monkeypatch, THU, utc(FRI, "05:00:00"), left=2000, read_s=1.0, universe_s=130)
    t0 = n.t
    st = onemin.backfill(THU, eth=True, deadline=600.0)
    assert st["fetched"] == 471 and n.t == t0 + 601, "130 s of universe, then reads to 600 s from the call (one in flight)"
    assert st["secs"] == 601.0


def test_the_log_says_how_late_it_began(monkeypatch, caplog):
    n = Night(monkeypatch, THU, hour_of(THU) + 90, left=0, read_s=0.4)
    with caplog.at_level("INFO"):
        pre.run_due(n.now())
    assert "[ffseed-preopen] 2026-12-17: begun 1.5 min after its hour" in caplog.text
