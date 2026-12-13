"""The pre-open re-read (api/services/ffseed_preopen.py): the extended-hours packs devices hold through the next session
carry the as-of session's LATE prints, the closing cross above all.

The defect this pins (measured Sat 2026-12-12 on the packs as-of Fri 2026-12-11): 158 of 219 charts an extended-hours
sweep found painting a bar that later changed were ONE bar, Friday's 16:00 ET (5 / 15 / 30 / 60m, and 1m). Every local
copy lacked the closing cross that `/api/bars` held (CL 1m: 12,091 shares against 257,593; BBY 5m: 3,820 against
15,818): the server's store took it ~22:13 ET, about two hours AFTER the night's pass had read the vendor (~20:16 ET).
The worker read the as-of session once (`ffseed_intraday.complete_session`: a proven series is `current`, never asked
again) and the late-report re-read (`ffseed_eth.reread_symbols`) reads it again only the NEXT night, so the packs held
the early bar all of the next session (over a weekend, until Monday night).

What is pinned:
  * the builder loop, in the as-of session's quiet gap and before the next session's 04:00 ET open, asks the vendor for
    the as-of session's 5m / 15m and (where the 5m changed and the 1m now falls short of it) 1m ONCE more, writes what
    changed through the pass's own write, keeps every proof, and republishes the extended packs with a delta from the
    build devices hold: the 16:00 bar of every timeframe carries the cross;
  * once a session: nothing more that night, nor over a weekend or a holiday;
  * a night with no late print costs the reads and writes nothing, and publishes nothing;
  * off with FFSEED_PREOPEN_REREAD=0, dark with the extended packs; never before its hour nor too near the open.
Synthetic data; the real bars.db (a private file), a stand-in bucket, no vendor.
"""
from __future__ import annotations

import json
import time
from datetime import date, datetime, timedelta, timezone

import pytest

from api.services import bars_sqlite as bs, data_sync, ffseed, ffseed_eth as eth
from api.services import ffseed_format as fmt
from api.services import ffseed_intraday as intraday
from api.services import ffseed_onemin as onemin
from tests.test_ffseed_intraday import FRI, SAT, SUN, MON, day_bars, et, _private_and_offline, store  # noqa: F401

SYM = "BBY"
CROSS = 12_000                       # the closing cross, in the vendor's 16:00 bars only once it is reported
EVENING = float(et(FRI, 20, 30))     # the night's pass and the extended packs' publish
EVENING_BUILT = float(et(FRI, 21, 5))


def _vendor(late: dict, calls: list):
    """The vendor's aggregates of whole ET days; `late["on"]`: the closing cross has reached its 16:00 bars."""
    def bars(step, frm, to):
        out, d = [], frm
        while d <= to:
            if ffseed.is_trading_day(d):
                out += day_bars(d, step)
            d += timedelta(days=1)
        if late["on"]:
            for b in out:
                if b["t"] == et(FRI, 16, 0):
                    b["v"] += CROSS
        return out

    def fetch(sym, tf, frm, to):
        calls.append((sym, tf, frm, to))
        return bars(int(tf), frm, to)

    def fetch1(sym, frm, to):
        calls.append((sym, "1", frm, to))
        return bars(1, frm, to)
    return fetch, fetch1


def _read(sym, tf, count):
    """The extended packs' read, over the real store (the serve formatter's fields)."""
    rows = [{"t": int(r[0]), "o": r[1], "h": r[2], "l": r[3], "c": r[4], "v": r[5]} for r in bs.get_bars(sym, tf, count)]
    return rows, len(rows)


@pytest.fixture
def world(store, monkeypatch):
    """Friday as the worker held it at 21:05 ET: the session read whole and proven BEFORE the cross reached the vendor,
    the 1m likewise, the extended packs of it published. The wall clock is the test's."""
    clock = {"t": EVENING}
    monkeypatch.setattr(time, "time", lambda: clock["t"])
    for name in ("FFSEED_PREOPEN_REREAD", "FFSEED_PREOPEN_AT_MIN", "FFSEED_ETH_SYMBOLS"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("FFSEED_ETH_ENABLED", "1")
    monkeypatch.setenv("FFSEED_ETH_REREAD", "0")
    monkeypatch.setenv("FFSEED_1M_ETH_PER_MIN", "0")         # no pacing sleeps in a test
    monkeypatch.setenv("FFSEED_ETH_DEPTH", "600")
    late, calls = {"on": False}, []
    fetch, fetch1 = _vendor(late, calls)
    monkeypatch.setattr(intraday, "_fetch", fetch)
    monkeypatch.setattr(onemin, "_fetch", fetch1)
    monkeypatch.setattr(eth, "universe", lambda asof: [SYM])
    monkeypatch.setattr(eth, "_tries", {})
    from api.services import ffseed_preopen
    monkeypatch.setattr(ffseed_preopen, "_runs", {})          # (this process's count of turns: per test)
    r2 = {}

    def put(key, data, kind=None):
        r2[key] = data
        return True
    monkeypatch.setattr(data_sync, "get_bytes", lambda key: r2.get(key))
    monkeypatch.setattr(data_sync, "put_bytes", put)
    monkeypatch.setattr(data_sync, "_client", lambda: None)
    real_build = eth.build
    monkeypatch.setattr(eth, "build", lambda asof, **kw: real_build(
        asof, read=_read, series_from=lambda *a: None,
        now=datetime.fromtimestamp(clock["t"], timezone.utc), **kw))
    r2["ffseed/latest.json"] = json.dumps({"v": 1, "kind": "ffseed", "build": "20261121T0120Z", "asof": FRI.isoformat(),
                                           "tfs": {}}).encode()
    # the night: the pass proves Friday, the 1m pass held its minutes, the extended packs go out
    st = intraday.complete_session(FRI, [SYM], n_workers=1, reread=())
    assert all(st["tfs"][tf]["done"] == 1 for tf in ffseed.GATED_TFS)
    bs.put_bars(SYM, "1", fetch1(SYM, FRI, FRI))
    clock["t"] = EVENING_BUILT
    held = eth.publish(FRI, json.loads(r2["ffseed/latest.json"]))
    calls.clear()
    return {"clock": clock, "late": late, "calls": calls, "r2": r2, "held": held}


def _loop_at(monkeypatch, w, when: float) -> None:
    """One turn of the builder loop at `when` (its build, extended packs and shares steps stubbed out)."""
    class Stop(Exception):
        pass

    def sleep(s):
        if s == ffseed._SLEEP_SECONDS:
            raise Stop
    w["clock"]["t"] = when
    monkeypatch.setattr(ffseed.time, "sleep", sleep)
    monkeypatch.setattr(ffseed, "_loop_once", lambda: None)
    monkeypatch.setattr(ffseed, "share_steps", lambda: None)
    monkeypatch.setattr(eth, "run_due", lambda *a, **k: None)
    with pytest.raises(Stop):
        ffseed._loop()


def _bar(w, tf, t):
    m = json.loads(w["r2"][eth.MANIFEST_KEY])
    rows = fmt.read_served(w["r2"][m["tfs"][tf]["key"]], SYM) or []
    return m, next((b for b in rows if int(b["t"]) == t), None)


def test_the_packs_devices_hold_before_the_open_carry_a_closing_cross_reported_after_the_nights_read(world, monkeypatch):
    w = world
    _m, b = _bar(w, "5", et(FRI, 16, 0))
    assert b["v"] == 1000, "the night's packs hold the bar as the vendor answered at ~20:30 ET"
    w["late"]["on"] = True                                  # ~22:13 ET: the cross reaches the vendor's aggregates
    _loop_at(monkeypatch, w, float(et(SAT, 2, 5)))
    m, b5 = _bar(w, "5", et(FRI, 16, 0))
    assert m["build"] != w["held"]["build"] and m["asof"] == FRI.isoformat(), \
        "the extended packs were published again before the next session"
    assert b5["v"] == 1000 + CROSS
    assert _bar(w, "15", et(FRI, 16, 0))[1]["v"] == 1000 + CROSS
    assert _bar(w, "30", et(FRI, 16, 0))[1]["v"] == 2000 + CROSS, "the derived 30m follows its 15m"
    assert _bar(w, "60", et(FRI, 16, 0))[1]["v"] == 4000 + CROSS, "the extended hour is the resample of the 15m"
    assert _bar(w, "1", et(FRI, 16, 0))[1]["v"] == 1000 + CROSS, "the 1m was read again: it fell short of the new 5m"
    assert all(e["delta"]["base"] == w["held"]["build"] for e in m["tfs"].values()), "devices take a delta"
    assert sorted(w["calls"]) == [(SYM, "1", FRI, FRI), (SYM, "15", FRI, FRI), (SYM, "5", FRI, FRI)], \
        "one read a provider timeframe, the as-of session alone"
    proven = intraday.known_complete(FRI)
    assert all(proven(SYM, tf) for tf in ffseed.GATED_TFS), "the session's proofs still hold"


def test_once_a_session_never_again_that_weekend(world, monkeypatch):
    w = world
    w["late"]["on"] = True
    _loop_at(monkeypatch, w, float(et(SAT, 2, 5)))
    n, build = len(w["calls"]), json.loads(w["r2"][eth.MANIFEST_KEY])["build"]
    assert n == 3
    for when in (et(SAT, 2, 40), et(SUN, 2, 5), et(SUN, 23, 0), et(MON, 2, 5), et(MON, 3, 20)):
        _loop_at(monkeypatch, w, float(when))
    assert len(w["calls"]) == n and json.loads(w["r2"][eth.MANIFEST_KEY])["build"] == build, \
        "no vendor read and no publish after the session's one re-read (Memorial Day 2026)"


def test_a_night_without_a_late_print_reads_writes_nothing_and_publishes_nothing(world, monkeypatch):
    w = world
    revs = {tf: bs.series_meta(SYM, tf).get("rev") for tf in ("1",) + ffseed.GATED_TFS}
    _loop_at(monkeypatch, w, float(et(SAT, 2, 5)))
    assert sorted(w["calls"]) == [(SYM, "15", FRI, FRI), (SYM, "5", FRI, FRI)], "no 1m read: the 5m did not change"
    assert {tf: bs.series_meta(SYM, tf).get("rev") for tf in revs} == revs, "nothing written"
    assert json.loads(w["r2"][eth.MANIFEST_KEY])["build"] == w["held"]["build"], "nothing published"
    proven = intraday.known_complete(FRI)
    assert all(proven(SYM, tf) for tf in ffseed.GATED_TFS)


@pytest.mark.parametrize("when, why", [
    (et(SAT, 1, 55), "before its hour (02:00 ET)"),
    (et(MON, 3, 45), "too near the next session's 04:00 ET open"),
    (et(MON, 4, 1), "the next session has begun"),
])
def test_never_before_its_hour_nor_near_or_past_the_open(world, monkeypatch, when, why):
    w = world
    w["late"]["on"] = True
    _loop_at(monkeypatch, w, float(when))
    assert w["calls"] == [], why


def test_off_by_its_switch_and_dark_with_the_extended_packs(world, monkeypatch):
    w = world
    w["late"]["on"] = True
    monkeypatch.setenv("FFSEED_PREOPEN_REREAD", "0")
    _loop_at(monkeypatch, w, float(et(SAT, 2, 5)))
    monkeypatch.delenv("FFSEED_PREOPEN_REREAD")
    monkeypatch.setenv("FFSEED_ETH_ENABLED", "0")
    _loop_at(monkeypatch, w, float(et(SAT, 2, 35)))
    assert w["calls"] == []


def test_the_hour_is_a_variable(world, monkeypatch):
    w = world
    w["late"]["on"] = True
    monkeypatch.setenv("FFSEED_PREOPEN_AT_MIN", str(60))      # 01:00 ET
    _loop_at(monkeypatch, w, float(et(SAT, 1, 5)))
    assert len(w["calls"]) == 3


def test_a_failed_publish_is_retried_without_reading_the_vendor_again(world, monkeypatch):
    w = world
    w["late"]["on"] = True
    real = eth.publish
    tries = []

    def flaky(asof, main):
        tries.append(1)
        if len(tries) == 1:
            raise ffseed.SeedBuildError("upload failed")
        return real(asof, main)
    monkeypatch.setattr(eth, "publish", flaky)
    _loop_at(monkeypatch, w, float(et(SAT, 2, 5)))
    assert json.loads(w["r2"][eth.MANIFEST_KEY])["build"] == w["held"]["build"]
    n = len(w["calls"])
    _loop_at(monkeypatch, w, float(et(SAT, 2, 40)))
    assert len(w["calls"]) == n, "the rows are in the store already: only the publish is tried again"
    assert _bar(w, "5", et(FRI, 16, 0))[1]["v"] == 1000 + CROSS
    _loop_at(monkeypatch, w, float(et(SAT, 3, 15)))
    assert len(tries) == 2, "bounded"


def test_the_pass_asks_a_proven_series_again_only_when_told_to():
    """`complete_session(reask=...)`: a series proven for the session is asked again (and only then)."""
    from tests.test_ffseed_intraday import FakeStore, provider
    st, calls = FakeStore(), []
    kw = st.kw(provider(calls))
    intraday.complete_session(FRI, ["AAA", "BBB"], reread=(), **kw)
    calls.clear()
    stats = intraday.complete_session(FRI, ["AAA", "BBB"], reread=(), reask={"AAA"}, **kw)
    assert sorted(calls) == [("AAA", "15", FRI, FRI), ("AAA", "5", FRI, FRI)]
    assert stats["tfs"]["5"]["reask"] == stats["tfs"]["15"]["reask"] == 1
    assert stats["tfs"]["5"]["current"] == 1 and stats["tfs"]["30"]["done"] == 1
    proven = intraday.known_complete(FRI, rev=st.rev)
    assert all(proven(s, tf) for s in ("AAA", "BBB") for tf in ffseed.GATED_TFS)
