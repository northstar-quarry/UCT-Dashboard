"""(2026-12-09) The nightly seed build's own account of where its time goes, and the history pre-warm yielding to it.

The 12-08 build (20261209T0211Z) was published at 00:53 ET: the intraday pass ended 21:11 ET and the packs took 3h42m,
for the same work that took 1h45m two nights before. `build_tf` now returns `stats["secs"]` = {read, encode, finish}
(logged with each pack, and the hand-over and the ext pack timed beside it), and the history pre-warm, which served
~9,800 full-depth D / W / M answers through the same worker Python during that build, waits while one runs
(`ffseed.building`), within one bound per sweep.
"""
from datetime import date

import pytest

from api.services import ffseed, history_prewarm
from api.services import ffseed_format as fmt


def _all(sym, tf):
    return True


def _days(start: date, n: int):
    from datetime import timedelta
    out, d = [], start
    while len(out) < n:
        if ffseed.is_trading_day(d):
            out.append(d)
        d += timedelta(days=1)
    return out


def test_build_tf_reports_read_encode_and_finish_seconds(monkeypatch):
    asof = date(2026, 11, 18)
    days = [d for d in _days(date(2026, 1, 2), 240) if d <= asof]
    rows = [{"t": d.isoformat(), "o": 10.0, "h": 11.0, "l": 9.5, "c": 10.5, "v": 7} for d in days]
    clock = {"t": 100.0}
    monkeypatch.setattr(ffseed.time, "perf_counter", lambda: clock["t"])
    reads = []

    def read(sym, tf, count):
        reads.append(sym)
        clock["t"] += 2.0                               # every store read: 2 s
        got = rows[-count:] if sym != "NONE" else []
        return got, len(got)

    real_add = fmt.PackBuilder.add_served
    adds = []

    def add_served(self, sym, bars, compared_from=None):
        adds.append(sym)
        clock["t"] += 0.5                               # every symbol encoded: 0.5 s
        return real_add(self, sym, bars, compared_from)

    real_finish = fmt.PackBuilder.finish

    def finish(self):
        clock["t"] += 3.0                               # the trailer and compression: 3 s
        return real_finish(self)

    monkeypatch.setattr(fmt.PackBuilder, "add_served", add_served)
    monkeypatch.setattr(fmt.PackBuilder, "finish", finish)
    data, st = ffseed.build_tf("D", ["AAA", "BBB", "NONE"], asof, "B1", depth=200, read=read, complete=_all)
    assert st["symbols"] == 2 and st["no_bars"] == 1
    assert st["secs"] == {"read": 2.0 * len(reads), "encode": 0.5 * len(adds), "finish": 3.0}
    assert len(adds) == 2 and len(reads) >= 3
    assert fmt.read_trailer(data)["build"] == "B1"   # the pack itself is what it was


def test_a_failed_read_is_still_counted_as_read_time(monkeypatch):
    clock = {"t": 0.0}
    monkeypatch.setattr(ffseed.time, "perf_counter", lambda: clock["t"])

    def read(sym, tf, count):
        clock["t"] += 1.5
        raise RuntimeError("store unreadable")

    _data, st = ffseed.build_tf("D", ["AAA"], date(2026, 11, 18), "B1", depth=200, read=read, complete=_all)
    assert st["error"] == 1
    assert st["secs"]["read"] == 1.5


def test_nightly_says_a_build_is_running_and_always_clears_it(monkeypatch):
    seen = []
    monkeypatch.setattr(ffseed, "_nightly", lambda asof, forced=False: seen.append(ffseed.building()) or {"build": "X"})
    assert ffseed.building() is False
    assert ffseed.nightly(date(2026, 11, 18)) == {"build": "X"}
    assert seen == [True] and ffseed.building() is False

    def boom(asof, forced=False):
        seen.append(ffseed.building())
        raise RuntimeError("build failed")
    monkeypatch.setattr(ffseed, "_nightly", boom)
    with pytest.raises(RuntimeError):
        ffseed.nightly(date(2026, 11, 18))
    assert seen == [True, True] and ffseed.building() is False


def test_the_prewarm_waits_while_a_build_runs_and_goes_on_when_it_ends(monkeypatch):
    clock = {"t": 0.0}
    sleeps = []

    def sleep(s):
        sleeps.append(s)
        clock["t"] += s
        if clock["t"] >= 90:
            ffseed._building.clear()                    # the build ends during the third wait
    ffseed._building.set()
    try:
        waited = history_prewarm._wait_for_seed_build(sleep=sleep, clock=lambda: clock["t"], max_wait=3600)
    finally:
        ffseed._building.clear()
    assert waited == 90 and sleeps == [30.0, 30.0, 30.0]
    # no build: not one wait
    assert history_prewarm._wait_for_seed_build(sleep=sleeps.append, clock=lambda: 0.0, max_wait=3600) == 0.0
    assert sleeps == [30.0, 30.0, 30.0]


def test_the_prewarm_never_waits_past_its_bound(monkeypatch):
    clock = {"t": 0.0}

    def sleep(s):
        clock["t"] += s
    ffseed._building.set()
    try:
        assert history_prewarm._wait_for_seed_build(sleep=sleep, clock=lambda: clock["t"], max_wait=100) == 120
        # the sweep's bound spent: no wait at all for the next symbol
        assert history_prewarm._wait_for_seed_build(sleep=sleep, clock=lambda: clock["t"], max_wait=0) == 0.0
    finally:
        ffseed._building.clear()


def test_the_sweep_asks_before_each_request(monkeypatch):
    calls = []
    monkeypatch.setattr(history_prewarm, "_universe", lambda: ["AAA", "BBB"])
    monkeypatch.setattr(history_prewarm, "_market_last_sealed", lambda cli, tf: "2026-11-18")
    monkeypatch.setattr(history_prewarm, "_wait_for_seed_build", lambda **kw: calls.append(kw) or 0.0)
    monkeypatch.setattr(history_prewarm, "_PACE", 0.0)
    monkeypatch.setattr(history_prewarm, "_svc_headers", lambda: {"X-Chart-Edge-Token": "t"})

    class _R:
        status_code = 200
        headers = {}

    class _Cli:
        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

        def get(self, url, headers=None):
            calls.append(url)
            return _R()
    monkeypatch.setattr(history_prewarm, "_client", lambda: _Cli())
    st = history_prewarm.prewarm_pass()
    assert st["requests"] == 6
    # every request is preceded by the wait, with what is left of the sweep's one bound
    waits = [i for i, c in enumerate(calls) if isinstance(c, dict)]
    assert waits == [0, 2, 4, 6, 8, 10]
    assert all(0 < c["max_wait"] <= history_prewarm._SEED_WAIT_MAX for c in calls if isinstance(c, dict))


def _sweep(monkeypatch, waits, boundaries):
    """Run one sweep over AAA, BBB with the given wait results (seconds) and boundary answers; returns the D URLs."""
    calls = []
    monkeypatch.setattr(history_prewarm, "_universe", lambda: ["AAA", "BBB"])
    monkeypatch.setattr(history_prewarm, "_TFS", ("D",))
    reads = iter(boundaries)
    monkeypatch.setattr(history_prewarm, "_market_last_sealed", lambda cli, tf: next(reads))
    w = iter(waits)
    monkeypatch.setattr(history_prewarm, "_wait_for_seed_build", lambda **kw: next(w))
    monkeypatch.setattr(history_prewarm, "_PACE", 0.0)
    monkeypatch.setattr(history_prewarm, "_svc_headers", lambda: {"X-Chart-Edge-Token": "t"})

    class _R:
        status_code = 200
        headers = {}

    class _Cli:
        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

        def get(self, url, headers=None):
            calls.append(url)
            return _R()
    monkeypatch.setattr(history_prewarm, "_client", lambda: _Cli())
    history_prewarm.prewarm_pass()
    return [u.split("&d=")[1].split("&")[0] for u in calls]


def test_a_sweep_that_waited_out_a_build_past_midnight_warms_the_new_day(monkeypatch):
    """(review of #4377) The sweep read d=11-17 before midnight, waited for the build, and the boundary moved: every
    URL after the wait carries the new day."""
    assert _sweep(monkeypatch, [3600.0, 0.0], ["2026-11-17", "2026-11-18"]) == ["2026-11-18", "2026-11-18"]


def test_without_a_wait_the_boundary_is_read_once(monkeypatch):
    # the control: no wait, no re-read (a second read would raise StopIteration from the one-answer iterator)
    assert _sweep(monkeypatch, [0.0, 0.0], ["2026-11-17"]) == ["2026-11-17", "2026-11-17"]
