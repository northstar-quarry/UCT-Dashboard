"""WHO GETS THE SECONDS OF THE PRE-OPEN PASS (2026-12-30; api/services/ffseed_preopen.py `_publish_main`, ffseed_left_out
`begin`), with the publishes' clock (#6796), the server's records confirmed from 00:30 ET on (#6813) and the left-out names
(#6858) all on, and behind these the short copies (ffseed_short_copies), whose reads share the names' room.

The seconds before the next open (04:00 ET), and who takes them:
    the margin | the W / M of the new main build | the extended publish and its served rows' step | the main build |
    the served rows' step of the main build | the left-out names' reads | the vendor's re-read
`reserve_s` holds everything but the last two. The left-out names get, up to their own budget, what the re-read left over;
the served rows' step gets the rest of it beside its own reserve.

What is pinned:
  * R1 every part takes all it is given and the turn is over before the open, on a weekday and on a weekend, however early
    the re-read ended; the publishes are out before the margin and what the W / M still need;
  * R2 with both of these off the served rows' step has the seconds of #6813 and the build is told nothing else;
  * R3 the left-out names' reads end inside their room whatever the door does: slow, refusing, asking for a long pause;
  * R4 what they took is no part of the main build's measured length, so the next pass does not hold it.
"""
from __future__ import annotations

from datetime import date

import pytest

from api.services import (ffseed, ffseed_eth, ffseed_left_out as lo, ffseed_preopen as pre, ffseed_served as sv,
                          ffseed_short_copies as sc)
from api.services import ffseed_format as fmt, ffseed_intraday as intraday
from api.services.ffseed_lake_rows import LakeIndex
from tests.test_ffseed_intraday import FRI, _private_and_offline, store  # noqa: F401 -- fixtures
from tests.test_ffseed_left_out import OUT, Server, _build, _world
from tests.test_ffseed_preopen_clock import MIN, clock  # noqa: F401 -- a fixture

WED = date(2026, 12, 30)
LEFT_OUT = ("0", "dry", "lake", "1")
SHORT = ("0", "lake")


def _asks(left_out, short):
    """The most seconds the two steps ask for."""
    return (left_out != "0") * lo.BUDGET_S + (short != "0") * sc.BUDGET_S


@pytest.fixture
def all_on(clock, monkeypatch):  # noqa: F811
    """The worker as it will stand: every switch of the three changes on."""
    for name in ("FFSEED_SERVED_PREOPEN_S", "FFSEED_LEFT_OUT_BUDGET_S", "FFSEED_LEFT_OUT_MAX", "FFSEED_LEFT_OUT_PACKS",
                 "FFSEED_SERVED_ORDER", "FFSEED_SHORT_COPIES_BUDGET_S", "FFSEED_SHORT_COPIES_MAX"):
        monkeypatch.delenv(name, raising=False)
    for name, value in {"FFSEED_SERVED": "1", "FFSEED_SERVED_PACKS": "main,eth,ext/D", "FFSEED_WM": "1",
                        "FFSEED_SERVED_TFS": "1,5,15,30,60,D", "FFSEED_LEFT_OUT": "lake", "FFSEED_PREOPEN_CLOCK": "1",
                        "FFSEED_SHORT_COPIES": "lake"}.items():
        monkeypatch.setenv(name, value)
    monkeypatch.setattr(sv, "confirm_begin", lambda asof: None)
    monkeypatch.setattr(sv, "confirm_end", lambda: None)
    assert (pre.served_s(), pre.eth_own_s() - pre.publish_s("eth")) == (sv.PREOPEN_S, sv.PREOPEN_S) and pre.wm_s() > 0
    return clock


def _night(monkeypatch, t, asof, main_s, early_s, *, wm_took=1452.0):
    """The pass of `asof`, its re-read over `early_s` before the moment it had to stop: the real `_run` and
    `_publish_main`; each publish and each step in it takes the whole of what it is given. {part: when it was out}, the
    seconds the build was handed, and the turn's own record."""
    monkeypatch.setattr(pre, "_runs", {})
    pre.save_state({})
    pre.note_publish("main", main_s / (1 + pre.PUBLISH_OVER), "B")
    pre.note_publish("eth", 600.0, "E")
    ffseed.note_wm_secs(wm_took, "M", contended=False)
    out, rooms = {}, []

    def build_and_publish(asof, wm_reserve_s, waits, **more):
        rooms.append(dict(more, now=t["t"], owed=wm_reserve_s, held=pre.publish_s("main")))
        t["t"] += pre.publish_s("main") + sum(more.values())
        waits["served_s"] = more.get("served_room_s", 0.0)
        if "left_out_room_s" in more:
            waits["left_out_s"] = more["left_out_room_s"]
        out["main"] = t["t"]
        return {"build": "M", "tfs": {}}

    def publish(a, main, ext="build", **kw):
        t["t"] += pre.eth_own_s() + (pre.publish_s("ext") if ext == "build" else 0)
        out["eth"] = t["t"]
        return {"build": "E"}

    def wm_now():
        t["t"] += ffseed.wm_need_s()
        out["wm"] = t["t"]
        return True

    def reread(a, symbols=None):
        t["t"] = intraday.gap_end(a) - pre.reserve_s() - early_s
        return {"changed": {"main": True, "eth": True, "ext": False}}
    monkeypatch.setattr(ffseed, "build_and_publish", build_and_publish)
    monkeypatch.setattr(ffseed, "note_refused", lambda *a, **k: None)
    monkeypatch.setattr(ffseed, "_read_published_manifest", lambda: {"build": "N", "asof": asof.isoformat()})
    monkeypatch.setattr(ffseed_eth, "publish", publish)
    monkeypatch.setattr(pre, "reread", reread)
    monkeypatch.setattr(pre, "wm_now", wm_now)
    t["t"] = float(pre.start_ts(asof))
    said = pre.run(asof)
    return out, rooms[0], said


@pytest.mark.parametrize("short", SHORT)
@pytest.mark.parametrize("left_out", LEFT_OUT)
@pytest.mark.parametrize("early_s", [0.0, 1.0, 90.0, 700.0, 1500.0, 2400.0, 4000.0])
def test_R1_every_part_takes_all_it_is_given_and_the_turn_is_over_before_the_open(all_on, monkeypatch, early_s, left_out, short):
    monkeypatch.setenv("FFSEED_LEFT_OUT", left_out)
    monkeypatch.setenv("FFSEED_SHORT_COPIES", short)
    for main_min in (24.6, 34.3, 43.9):                                   # (the log's shortest, its last, the growth's)
        out, given, said = _night(monkeypatch, all_on, WED, main_min * MIN, early_s)
        end = intraday.gap_end(WED)
        assert list(out) == ["main", "eth", "wm"], said
        assert out["wm"] <= end and said["left_s"] >= 0, said
        assert out["eth"] <= end - pre.OPEN_MARGIN_S - pre.wm_s(), "the packs keep the margin and what the W / M need"
        assert given["served_room_s"] >= pre.served_s(), "the served rows' step never loses its own reserve"
        want = min(_asks(left_out, short), early_s)
        assert given.get("left_out_room_s", 0.0) == pytest.approx(want), "what the re-read left over, up to their budget"
        assert given["served_room_s"] == pytest.approx(pre.served_s() + early_s - want), "and that step the rest"


@pytest.mark.parametrize("short", SHORT)
@pytest.mark.parametrize("left_out", LEFT_OUT)
def test_R1b_a_weekend_and_a_pass_that_begins_too_late_for_all_of_it(all_on, monkeypatch, left_out, short):
    monkeypatch.setenv("FFSEED_LEFT_OUT", left_out)
    monkeypatch.setenv("FFSEED_SHORT_COPIES", short)
    out, given, said = _night(monkeypatch, all_on, FRI, 34.3 * MIN, 40 * 3600.0)
    assert list(out) == ["main", "eth", "wm"] and out["wm"] <= intraday.gap_end(FRI), said
    assert given.get("left_out_room_s", 0.0) == _asks(left_out, short)
    # the re-read overran by 20 minutes: nobody's reads get a second, and nothing that goes out passes the margin
    out, given, said = _night(monkeypatch, all_on, WED, 34.3 * MIN, -1200.0)
    assert given["served_room_s"] == given.get("left_out_room_s", 0.0) == 0.0
    assert max(out[k] for k in ("main", "eth") if k in out) <= intraday.gap_end(WED) - pre.OPEN_MARGIN_S, said


@pytest.mark.parametrize("clock_on", ["1", "0"])
@pytest.mark.parametrize("early_s", [-1200.0, 0.0, 1.0, 700.0, 90000.0])
def test_R2_with_the_switch_off_the_served_rows_step_has_the_seconds_of_6813(all_on, monkeypatch, early_s, clock_on):
    monkeypatch.setenv("FFSEED_LEFT_OUT", "0")
    monkeypatch.setenv("FFSEED_SHORT_COPIES", "0")
    monkeypatch.setenv("FFSEED_PREOPEN_CLOCK", clock_on)
    _out, given, _said = _night(monkeypatch, all_on, WED, 34.3 * MIN, early_s)
    now, owed, held = (given.pop(k) for k in ("now", "owed", "held"))
    assert set(given) == {"served_room_s"}, "the build is told nothing else"
    assert given["served_room_s"] == max(0.0, intraday.gap_end(WED) - now - pre.OPEN_MARGIN_S - owed - held - pre.wm_s())
    assert held == (round(34.3 * MIN) if clock_on == "1" else 30 * 60) and owed == pre.eth_own_s()


class Wedged(Server):
    """A door that costs each read `secs` and then answers `status` (with `retry` as its Retry-After), or as the table."""

    def __init__(self, secs=0.0, status=None, retry=None):
        super().__init__(latency=0.0)
        self.secs, self.status, self.retry = secs, status, retry

    def fetch(self, path):
        got = super().fetch(path)
        self.sleep(self.secs)
        if self.status is None:
            return got
        return self.status, {"x-bars-edge": "tier", **({"retry-after": str(self.retry)} if self.retry else {})}, b"{}"


@pytest.mark.parametrize("room", [0, 5, 20, 21, 90, 400])
@pytest.mark.parametrize("door", [dict(secs=20.0), dict(secs=7.0), dict(status=503), dict(secs=20.0, status=503),
                                  dict(secs=1.0, status=429, retry=120), dict(secs=3.0, status=500)],
                         ids=["slow", "slower", "refuses", "slow and refuses", "asks for two minutes", "errors"])
def test_R3_the_names_reads_end_inside_their_room_whatever_the_door_does(monkeypatch, tmp_path, door, room):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setenv("FFSEED_LEFT_OUT", "lake")
    monkeypatch.setattr(ffseed, "_massive_split_rows", lambda iso: [])
    monkeypatch.setattr(ffseed, "_fmp_cached_splits", lambda sym: [])
    table, good, lake = _world()
    d = Wedged(**door)
    d.rows, d.say = good.rows, good.say
    real = lo.Reads
    monkeypatch.setattr(lo, "Reads", lambda **kw: real(fetch=d.fetch, now=d.now, mono=d.mono, sleep=d.sleep, **kw))
    monkeypatch.setattr(lo, "LakeIndex", lambda: LakeIndex(lambda: lake))
    runs = []
    t0 = d.mono()
    built = _build(table, lambda *a: runs.append(lo.begin(*a, room_s=room)) or runs[-1])
    assert d.mono() - t0 <= room, (d.mono() - t0, runs[0].report)
    assert runs[0].reads_s == pytest.approx(d.mono() - t0, abs=0.1), "what the build is told they took"
    assert bool(d.calls) == (room > lo.LAST_READ_S), "no read is begun that could pass the room"
    assert {"AAA", "BBB"} <= set(fmt.read_trailer(built["packs"]["5"])["symbols"]), "the pack is built all the same"
    rep = runs[0].report["5"]
    assert rep["left_out"] == len(OUT), rep
    assert rep["asked"] <= len({c[1] for c in d.calls}) + 1, "one name more at most: the one whose turn came too late"
    # the end is that call's own: the same reads answer another caller afterwards
    if runs[0]._reads.stopped is None:
        d.secs, d.status = 0.0, None
        d.sleep(200)
        assert runs[0]._reads.read("5", "DEEP", "/api/bars/DEEP?tf=5&bars=1199")[0]["bars"]


def test_R4_what_the_reads_took_is_no_part_of_the_main_builds_length(all_on, monkeypatch):
    """The real `build_and_publish` tells its caller, and `_publish_main` takes it off."""
    from api.services import data_sync

    class Run:
        spent_s, reads_s = 410.0, 95.0
    seen = []

    def build(**kw):
        seen.append((kw["served"](FRI, "B", {}), kw["left_out"] and kw["left_out"](FRI, "B", {}, ())))
        all_on["t"] += 1900.0 + 410.0 + (95.0 if seen[-1][1] is not None else 0.0)
        return {"manifest": {"build": "B", "asof": FRI.isoformat(), "tfs": {"5": {}}}, "packs": {}}
    monkeypatch.setattr(data_sync, "credentials_ok", lambda: True)
    monkeypatch.setattr(ffseed, "_read_published_manifest", lambda: None)
    monkeypatch.setattr(ffseed, "build", build)
    monkeypatch.setattr(ffseed, "_publish_manifest", lambda m, keep: m)
    monkeypatch.setattr(ffseed, "_prune_cache", lambda b: None)
    monkeypatch.setattr(ffseed, "_prove_no_rows_after_publish", lambda: None)
    monkeypatch.setattr(ffseed, "note_refused", lambda *a, **k: None)
    monkeypatch.setattr(sv, "begin", lambda *a, **k: Run())
    all_on["t"] = float(intraday.gap_end(FRI) - 9 * 3600)
    given = []
    monkeypatch.setattr(lo, "begin", lambda *a, **k: given.append(k) or Run())
    pre._publish_main(FRI, 480)
    assert given == [{"room_s": lo.BUDGET_S + sc.BUDGET_S}] and pre.load_secs()["main"]["secs"] == 1900.0
    monkeypatch.setattr(lo, "begin", lambda *a, **k: None)                                        # (the switch off)
    pre._publish_main(FRI, 480)
    assert pre.load_secs()["main"]["secs"] == 1900.0 and seen[-1][1] is None
    # a caller that does not ask is told nothing; one whose step did not run is told of the other two alone
    waits: dict = {}
    ffseed.build_and_publish(asof=FRI, waits=waits)
    assert set(waits) == {"served_s"}
    ffseed.build_and_publish(asof=FRI, waits=waits, left_out=lambda *a: Run())
    assert waits["left_out_s"] == 95.0
    waits.clear()
    ffseed.build_and_publish(asof=FRI, waits=waits, left_out=None)
    assert set(waits) == {"served_s"}
