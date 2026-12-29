"""The pre-open re-read (api/services/ffseed_preopen.py): the packs devices hold through the next session carry the
as-of session's LATE prints: the closing cross (the extended packs, the daily bar) and prints reported late inside
regular hours (the main packs).

The defects this pins:
  * (Sat 2026-12-12, packs as-of Fri 12-11) 158 of 219 charts an extended-hours sweep found painting a bar that later
    changed were ONE bar, Friday's 16:00 ET: the closing cross `/api/bars` held (CL 1m: 12,091 shares against 257,593;
    BBY 5m: 3,820 against 15,818) reached the server's store ~22:13 ET, two hours AFTER the night's read (~20:16 ET);
  * (build 20261212T2131Z) the same inside regular hours, in the MAIN packs: MU 60m 12-11 14:00 (2,913,758 ->
    2,863,758), HYG 15m 14:45 (1,286,378 -> 926,378), NVDA 60m 09:00, TSM 60m 11:00, DELL 15m 15:30.
The worker read the as-of session once (`ffseed_intraday.complete_session`: a proven series is `current`) and the
late-report re-read (`ffseed_eth.reread_symbols`) reads it again only the NEXT night.

What is pinned:
  * the builder loop, in the as-of session's quiet gap and before the next session's 04:00 ET open, asks the vendor for
    the as-of session's 5m / 15m, the 1m where the 5m changed and the 1m now falls short of it, and the daily bar where
    the whole-market daily read shows it changed; writes what changed through the existing writes, keeps every proof,
    and publishes again the MAIN build (a regular-hours row or a daily bar changed) and the EXTENDED packs (any row of
    theirs changed), each with its deltas;
  * once a session: nothing more that night, nor over a weekend or a holiday;
  * a night with no late print costs the reads and writes and publishes nothing; a post-market change alone does not
    rebuild the main packs;
  * the most traded first, and a clean stop when the reads' window closes;
  * off with FFSEED_PREOPEN_REREAD=0 (the main part alone: FFSEED_PREOPEN_MAIN=0); never before its hour nor too near
    the open; a failed publish is tried again without reading the vendor again;
  * (2026-12-13, bars-api's one-writer extended-hours dry measurement, as-of 12-11: every one of the 20 largest of 171
    differing worker rows was the 12-11 16:00 ET bar of an EXT-universe symbol, ANT 5m 11,138,145 against bars-api's
    11,500,256, ONL +287,327, BDTX, FHTX, CVGI, QQQM 15m...) the ext universe's symbols (the y packs) are read again
    too, after the main and extended ones, and their ext packs are BUILT again (not carried) when a row of theirs
    changed; a regular-hours ext row that changed publishes the main build again (its x packs).
Synthetic data; the real bars.db (a private file), a stand-in bucket, no vendor.
"""
from __future__ import annotations

import json
import time
from datetime import datetime, timedelta, timezone

import pytest

from api.services import bars_sqlite as bs, data_sync, ffseed, ffseed_eth as eth, massive
from api.services import ffseed_format as fmt
from api.services import ffseed_intraday as intraday
from api.services import ffseed_onemin as onemin
from api.services import ffseed_served  # noqa: F401 -- before any test moves the clock: it takes its own at import
from tests.test_ffseed_intraday import FRI, SAT, SUN, MON, day_bars, et, _private_and_offline, store  # noqa: F401

SYM = "BBY"
XSYM = "ONL"                         # an ext-universe symbol (the y packs): in neither the main nor the extended universe
CROSS = 12_000                       # the closing cross, in the vendor's 16:00 bars only once it is reported
BLOCK = 50_000                       # a block reported late, in the vendor's 14:00 bars (regular hours)
DAY_V = 200_000                      # the daily bar's volume as the night read it
EVENING = float(et(FRI, 20, 30))     # the night's pass and the extended packs' publish
EVENING_BUILT = float(et(FRI, 21, 5))
GROUPED = ("ALL", "grouped", FRI, FRI)


def _vendor(late: dict, calls: list):
    """The vendor's aggregates of whole ET days. `late`: "on" the closing cross has reached its 16:00 bars (and the
    daily, unless "d" is False); "block" the late block has reached its 14:00 bars and the daily."""
    def bars(step, frm, to):
        out, d = [], frm
        while d <= to:
            if ffseed.is_trading_day(d):
                out += day_bars(d, step)
            d += timedelta(days=1)
        for b in out:
            if late["on"] and b["t"] == et(FRI, 16, 0):
                b["v"] += CROSS
            if late["block"] and b["t"] == et(FRI, 14, 0):
                b["v"] += BLOCK
        return out

    def day_v():
        return DAY_V + (CROSS if late["on"] and late["d"] else 0) + (BLOCK if late["block"] else 0)

    def fetch(sym, tf, frm, to):
        calls.append((sym, tf, frm, to))
        return bars(int(tf), frm, to)

    def fetch1(sym, frm, to):
        calls.append((sym, "1", frm, to))
        return bars(1, frm, to)

    def grouped(day_iso, adjusted=False):
        calls.append(GROUPED)
        return {SYM: {"o": 100.0, "h": 101.0, "l": 99.0, "c": 100.5, "v": float(day_v())}}

    def daily(sym, frm_iso, to_iso):
        calls.append((sym, "D", FRI, FRI))
        ms = int(datetime(FRI.year, FRI.month, FRI.day, tzinfo=ffseed.ET).timestamp()) * 1000
        return [{"t": ms, "o": 100.0, "h": 101.0, "l": 99.0, "c": 100.5, "v": day_v()}]
    return fetch, fetch1, grouped, daily


def _read(sym, tf, count):
    """The extended packs' read, over the real store (the serve formatter's fields)."""
    rows = [{"t": int(r[0]), "o": r[1], "h": r[2], "l": r[3], "c": r[4], "v": r[5]} for r in bs.get_bars(sym, tf, count)]
    return rows, len(rows)


@pytest.fixture
def world(store, monkeypatch):
    """Friday as the worker held it at 21:05 ET: the session read whole and proven BEFORE the late prints reached the
    vendor, the 1m and the daily likewise, the main and the extended packs of it published. The wall clock is the
    test's. The main build is recorded (`main`), not run."""
    clock = {"t": EVENING}
    monkeypatch.setattr(time, "time", lambda: clock["t"])
    monkeypatch.setattr(eth, "_wall", lambda: clock["t"])        # (`ffseed_eth.delta_room` reads the same clock)
    # FRI is older than the extended packs' default junk floor (ffseed_eth THE JUNK FLOOR, 2026-12-11): built with none,
    # as before it (the floor's own rails: tests/test_ffseed_eth.py)
    monkeypatch.setenv("FFSEED_ETH_FLOOR", "0")
    for name in ("FFSEED_PREOPEN_REREAD", "FFSEED_PREOPEN_MAIN", "FFSEED_PREOPEN_AT_MIN", "FFSEED_ETH_SYMBOLS",
                 "FFSEED_ETH_EXT", "FFSEED_PREOPEN_EXT"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("FFSEED_ETH_ENABLED", "1")
    monkeypatch.setenv("FFSEED_ETH_REREAD", "0")
    monkeypatch.setenv("FFSEED_1M_ETH_PER_MIN", "0")         # no pacing sleeps in a test
    monkeypatch.setenv("FFSEED_ETH_DEPTH", "600")
    # the as-of session's reads alone: the daily bars BEHIND it are pinned in tests/test_ffseed_preopen_daily_back.py
    monkeypatch.setenv("FFSEED_PREOPEN_D_BACK", "0")
    late, calls = {"on": False, "block": False, "d": True}, []
    fetch, fetch1, grouped, daily = _vendor(late, calls)
    monkeypatch.setattr(intraday, "_fetch", fetch)
    monkeypatch.setattr(onemin, "_fetch", fetch1)
    monkeypatch.setattr(massive, "get_grouped_daily_ohlcv", grouped)
    monkeypatch.setattr(massive, "get_agg_bars", daily)
    monkeypatch.setattr(ffseed, "universe", lambda: [SYM])
    monkeypatch.setattr(eth, "universe", lambda asof: [SYM])
    monkeypatch.setattr(eth, "_tries", {})
    from api.services import ffseed_preopen
    monkeypatch.setattr(ffseed_preopen, "_runs", {})          # (this process's count of turns: per test)
    main = []
    monkeypatch.setattr(ffseed, "build_and_publish", lambda **kw: main.append(kw.get("asof")) or {
        "build": f"MAIN{len(main)}", "asof": FRI.isoformat(), "tfs": {}})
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
    # the night: the pass proves Friday, the 1m pass held its minutes, the daily bar is stored, the packs go out
    st = intraday.complete_session(FRI, [SYM], n_workers=1, reread=())
    assert all(st["tfs"][tf]["done"] == 1 for tf in ffseed.GATED_TFS)
    bs.put_bars(SYM, "1", fetch1(SYM, FRI, FRI))
    bs.put_bars(SYM, "D", [{"t": FRI.isoformat(), "o": 100.0, "h": 101.0, "l": 99.0, "c": 100.5, "v": DAY_V}],
                date_tf=True)
    clock["t"] = EVENING_BUILT
    held = eth.publish(FRI, json.loads(r2["ffseed/latest.json"]))
    calls.clear()
    return {"clock": clock, "late": late, "calls": calls, "r2": r2, "held": held, "main": main}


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


def _stored(tf, t):
    rows = bs.get_bars_before(SYM, tf, 1, t)
    return rows[-1] if rows and int(rows[-1][0]) == t else None


def _eth_build(w):
    return json.loads(w["r2"][eth.MANIFEST_KEY])["build"]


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
    assert _stored("D", 20261120)[5] == DAY_V + CROSS, "the daily bar carries the cross"
    assert w["main"] == [FRI], "the daily bar changed: the main build is published again"
    assert sorted(w["calls"]) == [GROUPED, (SYM, "1", FRI, FRI), (SYM, "15", FRI, FRI), (SYM, "5", FRI, FRI),
                                  (SYM, "D", FRI, FRI)], "one read a timeframe, the as-of session alone"
    proven = intraday.known_complete(FRI)
    assert all(proven(SYM, tf) for tf in ffseed.GATED_TFS), "the session's proofs still hold"


def test_a_late_print_inside_regular_hours_reaches_the_main_packs_before_the_open(world, monkeypatch):
    """MU 60m 12-11 14:00, HYG 15m 14:45 (build 20261212T2131Z): main-pack bars of the as-of session."""
    w = world
    monkeypatch.setenv("FFSEED_ETH_ENABLED", "0")           # the main packs alone
    t = et(FRI, 14, 0)
    data, _st = ffseed.build_tf("5", [SYM], FRI, "B0")
    assert next(b for b in fmt.read_served(data, SYM) if b["t"] == t)["v"] == 1000
    w["late"]["block"] = True                               # reported after the night's read
    _loop_at(monkeypatch, w, float(et(SAT, 2, 5)))
    assert w["main"] == [FRI], "the main build was published again before the next session"
    assert _eth_build(w) == w["held"]["build"], "the extended packs are off: not touched"
    for tf in ("1", "5", "15"):
        assert _stored(tf, t)[5] == 1000 + BLOCK, tf
    for tf in ("30", "60"):
        held = {int(r[0]): r for r in bs.get_bars_before(SYM, tf, 64, et(FRI, 19, 59))}
        k = max(k for k in held if k <= t)
        assert held[k][5] >= BLOCK, f"the derived {tf}m holding 14:00 carries the block"
    assert _stored("D", 20261120)[5] == DAY_V + BLOCK
    for tf in ffseed.GATED_TFS:
        data, st = ffseed.build_tf(tf, [SYM], FRI, "B1")
        assert st["symbols"] == 1, f"{tf}: still proven complete"
    data, _st = ffseed.build_tf("5", [SYM], FRI, "B1")
    assert next(b for b in fmt.read_served(data, SYM) if b["t"] == t)["v"] == 1000 + BLOCK, \
        "the main 5m pack built now holds the block"


def test_a_post_market_change_alone_republishes_the_extended_packs_not_the_main_ones(world, monkeypatch):
    w = world
    w["late"]["on"], w["late"]["d"] = True, False
    _loop_at(monkeypatch, w, float(et(SAT, 2, 5)))
    assert _eth_build(w) != w["held"]["build"]
    assert w["main"] == [], "no regular-hours row and no daily bar changed"
    assert (SYM, "D", FRI, FRI) not in w["calls"], "the whole-market daily showed no change: no daily read"


def _wm_calls(monkeypatch, w):
    """`ffseed.wm_step` recorded: (its `now`, the main builds published, the extended build devices hold) at each call."""
    calls = []

    def step(now=None):
        calls.append((now, list(w["main"]), _eth_build(w)))
        return True
    monkeypatch.setattr(ffseed, "wm_step", step)
    return calls


def test_the_w_and_m_of_the_republished_main_build_go_out_in_the_same_turn(world, monkeypatch):
    """(the ticker sweep of 2026-12-15) this pass's main publish is a NEW build whose manifest names D and no W / M; a
    device answers W / M only beside a D copy of its pack's own build (resample.composeServed `wm-other-build`), so a
    device that read that manifest kept the build before's W / M and sent every W / M chart to the server (20261215T0754Z:
    D held from 08:48Z, its W / M from 16:36Z). The builder's own `wm_step` waited for the loop's next turn."""
    w = world
    calls = _wm_calls(monkeypatch, w)
    w["late"]["on"] = True
    _loop_at(monkeypatch, w, float(et(SAT, 2, 5)))          # (the loop sleeps at the end of THIS turn: _loop_at)
    assert w["main"] == [FRI]
    assert len(calls) == 1, "the W / M exceptions of the new build, in the turn that published it"
    now, main, held = calls[0]
    assert main == [FRI], "after the main publish"
    assert held != w["held"]["build"], "after the extended packs' publish too (their reserve is theirs)"
    assert now is not None and now.tzinfo is not None and abs(now.timestamp() - w["clock"]["t"]) < 1,         "asked at the turn's own clock (the builder's regular-session gate reads it)"


def test_no_main_publish_no_w_and_m_step(world, monkeypatch):
    w = world
    calls = _wm_calls(monkeypatch, w)
    w["late"]["on"], w["late"]["d"] = True, False           # a post-market change alone: the extended packs only
    _loop_at(monkeypatch, w, float(et(SAT, 2, 5)))
    assert w["main"] == [] and _eth_build(w) != w["held"]["build"]
    assert calls == [], "the main build devices hold is unchanged: its W / M stand"


def test_a_failing_w_and_m_step_never_fails_the_pass(world, monkeypatch):
    w = world
    w["late"]["on"] = True

    def boom(now=None):
        raise RuntimeError("bucket down")
    monkeypatch.setattr(ffseed, "wm_step", boom)
    _loop_at(monkeypatch, w, float(et(SAT, 2, 5)))
    from api.services import ffseed_preopen
    st = ffseed_preopen.load_state()
    assert st["done"] is True and st["published"]["main"], "the pass is done; the builder's next turn tries the W / M"


def test_once_a_session_never_again_that_weekend(world, monkeypatch):
    w = world
    w["late"]["on"] = True
    _loop_at(monkeypatch, w, float(et(SAT, 2, 5)))
    n, build = len(w["calls"]), _eth_build(w)
    assert n == 5
    for when in (et(SAT, 2, 40), et(SUN, 2, 5), et(SUN, 23, 0), et(MON, 1, 35), et(MON, 2, 50)):
        _loop_at(monkeypatch, w, float(when))
    assert len(w["calls"]) == n and _eth_build(w) == build and len(w["main"]) == 1, \
        "no vendor read and no publish after the session's one re-read (Memorial Day 2026)"


def test_a_night_without_a_late_print_reads_writes_nothing_and_publishes_nothing(world, monkeypatch):
    w = world
    revs = {tf: bs.series_meta(SYM, tf).get("rev") for tf in ("1", "D") + ffseed.GATED_TFS}
    _loop_at(monkeypatch, w, float(et(SAT, 2, 5)))
    assert sorted(w["calls"]) == [GROUPED, (SYM, "15", FRI, FRI), (SYM, "5", FRI, FRI)], \
        "no 1m read (the 5m did not change), no daily read (the whole-market daily agrees)"
    assert {tf: bs.series_meta(SYM, tf).get("rev") for tf in revs} == revs, "nothing written"
    assert _eth_build(w) == w["held"]["build"] and w["main"] == [], "nothing published"
    proven = intraday.known_complete(FRI)
    assert all(proven(SYM, tf) for tf in ffseed.GATED_TFS)


@pytest.mark.parametrize("when, why", [
    (et(SAT, 1, 25), "before its hour (01:30 ET)"),
    (et(MON, 3, 5), "too near the next session's 04:00 ET open for the reads and both publishes"),
    (et(MON, 4, 1), "the next session has begun"),
])
def test_never_before_its_hour_nor_near_or_past_the_open(world, monkeypatch, when, why):
    w = world
    w["late"]["on"] = True
    _loop_at(monkeypatch, w, float(when))
    assert w["calls"] == [], why


def test_off_by_its_switches(world, monkeypatch):
    w = world
    w["late"]["on"] = True
    monkeypatch.setenv("FFSEED_PREOPEN_REREAD", "0")
    _loop_at(monkeypatch, w, float(et(SAT, 2, 5)))
    monkeypatch.delenv("FFSEED_PREOPEN_REREAD")
    monkeypatch.setenv("FFSEED_ETH_ENABLED", "0")
    monkeypatch.setenv("FFSEED_PREOPEN_MAIN", "0")
    _loop_at(monkeypatch, w, float(et(SAT, 2, 35)))
    assert w["calls"] == []
    monkeypatch.setenv("FFSEED_ETH_ENABLED", "1")           # the extended packs' part alone
    _loop_at(monkeypatch, w, float(et(SAT, 3, 5)))
    assert sorted(w["calls"]) == [(SYM, "1", FRI, FRI), (SYM, "15", FRI, FRI), (SYM, "5", FRI, FRI)]
    assert w["main"] == [] and _eth_build(w) != w["held"]["build"]


def test_the_hour_is_a_variable(world, monkeypatch):
    w = world
    w["late"]["on"] = True
    monkeypatch.setenv("FFSEED_PREOPEN_AT_MIN", str(60))      # 01:00 ET
    _loop_at(monkeypatch, w, float(et(SAT, 1, 5)))
    assert len(w["calls"]) == 5


def test_a_failed_publish_is_retried_without_reading_the_vendor_again(world, monkeypatch):
    w = world
    w["late"]["on"] = True
    real = eth.publish
    tries = []

    def flaky(asof, main, **kw):
        tries.append(1)
        if len(tries) == 1:
            raise ffseed.SeedBuildError("upload failed")
        return real(asof, main, **kw)
    monkeypatch.setattr(eth, "publish", flaky)
    _loop_at(monkeypatch, w, float(et(SAT, 2, 5)))
    assert _eth_build(w) == w["held"]["build"] and w["main"] == [FRI]
    n = len(w["calls"])
    _loop_at(monkeypatch, w, float(et(SAT, 2, 40)))
    assert len(w["calls"]) == n, "the rows are in the store already: only the publish is tried again"
    assert w["main"] == [FRI], "the main build that went out is not built again"
    assert _bar(w, "5", et(FRI, 16, 0))[1]["v"] == 1000 + CROSS
    _loop_at(monkeypatch, w, float(et(SAT, 3, 0)))
    assert len(tries) == 2, "bounded"


def test_the_most_traded_first_and_a_clean_stop_when_the_window_closes(monkeypatch):
    from api.services import ffseed_preopen as pre
    monkeypatch.setattr(bs, "avg_dollar_volume_bulk", lambda *a: {"AAA": 1.0, "BBB": 3.0, "CCC": 2.0})
    assert pre.popular(FRI, ["aaa", "CCC", "BBB", "ZZZ"]) == ["BBB", "CCC", "AAA", "ZZZ"]
    monkeypatch.setenv("FFSEED_ETH_ENABLED", "1")
    monkeypatch.setattr(pre, "CHUNK", 1)
    stop_at = intraday.gap_end(FRI) - pre.reserve_s()
    clock = {"t": float(stop_at - 150)}
    monkeypatch.setattr(time, "time", lambda: clock["t"])
    monkeypatch.setattr(eth, "_wall", lambda: clock["t"])        # (`ffseed_eth.delta_room` reads the same clock)
    parts = []

    def session(asof, part, **kw):
        parts.append(list(part))
        assert kw["deadline"] <= stop_at - clock["t"] + 1e-6, "never past the reads' window"
        clock["t"] += 100
        return {"requests": 2, "tfs": {}}
    monkeypatch.setattr(intraday, "complete_session", session)
    st = pre.reread(FRI, ["BBB", "CCC", "AAA"], main=[], eth=["AAA", "BBB", "CCC"])
    assert parts == [["BBB"], ["CCC"]], "the most traded first; no chunk begun after the window closed"
    assert (st["covered"], st["not_reached"], st["of"]) == (2, 1, 3)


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


# ── THE EXT PACKS' SYMBOLS TOO (2026-12-13) ──────────────────────────────────────────────────────────────────────────

@pytest.fixture
def ext_world(world, monkeypatch):
    """`world` with the ext packs on (FFSEED_ETH_EXT=1) and one ext-only symbol, XSYM, read whole and proven the same
    night BEFORE the cross reached the vendor, and the extended packs published again WITH their ext packs."""
    w = world
    monkeypatch.setenv("FFSEED_ETH_EXT", "1")
    monkeypatch.setattr(eth, "ext_universe", lambda asof: [XSYM])
    monkeypatch.setattr(eth, "_ext_tries", {})
    monkeypatch.setattr(eth, "_wall", lambda: w["clock"]["t"])
    w["clock"]["t"] = EVENING
    st = intraday.complete_session(FRI, [XSYM], n_workers=1, reread=())
    assert all(st["tfs"][tf]["done"] == 1 for tf in ffseed.GATED_TFS)
    bs.put_bars(XSYM, "1", onemin._fetch(XSYM, FRI, FRI))
    w["clock"]["t"] = EVENING_BUILT
    w["held"] = eth.publish(FRI, json.loads(w["r2"]["ffseed/latest.json"]))
    assert set(w["held"]["ext"]) >= {"1", "5", "15"}, "the night's packs carry the ext packs"
    w["calls"].clear()
    return w


def _xbar(w, tf, t):
    """The bar at `t` of XSYM in the ext pack of `tf` devices hold now (None: not held)."""
    e = json.loads(w["r2"][eth.MANIFEST_KEY])["ext"][tf]
    return next((b for b in fmt.read_served(w["r2"][e["key"]], XSYM) or [] if int(b["t"]) == t), None)


def _xstored(tf, t):
    rows = bs.get_bars_before(XSYM, tf, 1, t)
    return rows[-1] if rows and int(rows[-1][0]) == t else None


def test_an_ext_symbols_closing_cross_reaches_the_store_and_its_ext_packs_before_the_open(ext_world, monkeypatch):
    """ANT / ONL / BDTX 12-11 16:00 ET (bars-api's extended-hours dry measurement, 12-13): an ext-universe symbol's first
    post-close bar held the night's read all weekend, while bars-api's held the closing cross."""
    w = ext_world
    t = et(FRI, 16, 0)
    assert _xbar(w, "5", t)["v"] == 1000, "the night's ext pack holds the bar as the vendor answered at ~20:30 ET"
    w["late"]["on"] = True                                  # ~22:13 ET: the cross reaches the vendor's aggregates
    _loop_at(monkeypatch, w, float(et(SAT, 2, 5)))
    for tf in ("1", "5", "15"):
        assert _xstored(tf, t)[5] == 1000 + CROSS, f"{tf}: the worker's store holds the cross (the one-writer rows)"
    assert {(XSYM, "5", FRI, FRI), (XSYM, "15", FRI, FRI), (XSYM, "1", FRI, FRI)} <= set(w["calls"]), \
        "one read a timeframe, the as-of session alone"
    assert (XSYM, "D", FRI, FRI) not in w["calls"], "no daily read of an ext symbol (no whole-market answer names it)"
    m = json.loads(w["r2"][eth.MANIFEST_KEY])
    assert m["build"] != w["held"]["build"]
    assert all(e["build"] == m["build"] for e in m["ext"].values()), "the ext packs were BUILT again, not carried"
    assert _xbar(w, "5", t)["v"] == 1000 + CROSS
    assert _xbar(w, "15", t)["v"] == 1000 + CROSS
    assert _xbar(w, "30", t)["v"] == 2000 + CROSS, "the derived 30m follows its 15m"
    assert _xbar(w, "1", t)["v"] == 1000 + CROSS, "the 1m was read again: it fell short of the new 5m"
    assert all(e.get("delta", {}).get("base") == w["held"]["build"] for e in m["ext"].values()), "devices take a delta"
    proven = intraday.known_complete(FRI)
    assert all(proven(XSYM, tf) for tf in ffseed.GATED_TFS), "the session's proofs still hold"


def test_a_late_print_in_an_ext_symbols_regular_hours_publishes_the_main_build_again(ext_world, monkeypatch):
    """The main build's x packs hold the ext symbols' regular session (15:55 and earlier): a late block there is a main
    change though no main-pack symbol moved."""
    w = ext_world
    monkeypatch.setattr(ffseed, "universe", lambda: [])     # no main-pack symbol: only XSYM can call for the main build
    w["late"]["block"] = True
    _loop_at(monkeypatch, w, float(et(SAT, 2, 5)))
    assert _xstored("5", et(FRI, 14, 0))[5] == 1000 + BLOCK
    assert w["main"] == [FRI], "the main build (its x packs) was published again before the next session"


def test_without_an_ext_change_the_ext_packs_are_carried(ext_world, monkeypatch):
    w = ext_world
    w["late"]["on"] = True
    monkeypatch.setattr(eth, "ext_universe", lambda asof: [])  # (as with FFSEED_PREOPEN_EXT=0: no ext symbol is read)
    _loop_at(monkeypatch, w, float(et(SAT, 2, 5)))
    m = json.loads(w["r2"][eth.MANIFEST_KEY])
    assert m["build"] != w["held"]["build"], "BBY's cross: the extended packs went out again"
    assert {tf: e["build"] for tf, e in m["ext"].items()} == {tf: w["held"]["build"] for tf in w["held"]["ext"]}, \
        "nothing of theirs moved: the held ext packs are carried"
    assert not any(c[0] == XSYM for c in w["calls"])


def test_the_ext_symbols_come_after_the_main_and_extended_ones(monkeypatch):
    from api.services import ffseed_preopen as pre
    monkeypatch.setattr(bs, "avg_dollar_volume_bulk", lambda *a: {"AAA": 1.0, "BBB": 3.0, "XXX": 99.0, "YYY": 5.0})
    assert pre.ordered(FRI, ["aaa", "BBB"], ["yyy", "XXX", "AAA", "ZZZ"]) == ["BBB", "AAA", "XXX", "YYY", "ZZZ"], \
        "a short window cuts ext symbols, never a main one, however traded"
    monkeypatch.setenv("FFSEED_ETH_ENABLED", "1")
    monkeypatch.setenv("FFSEED_ETH_EXT", "1")
    monkeypatch.delenv("FFSEED_PREOPEN_EXT", raising=False)
    from api.services import ffseed_eth
    on = pre.reserve_s()
    assert on == pre.OPEN_MARGIN_S + pre.MAIN_PUBLISH_S + pre.ETH_PUBLISH_S + ffseed_eth.ext_room_s(), \
        "the reads stop early enough for the ext packs' build"
    monkeypatch.setenv("FFSEED_PREOPEN_EXT", "0")
    assert pre.reserve_s() == on - ffseed_eth.ext_room_s() and pre._ext_symbols(FRI) == []
