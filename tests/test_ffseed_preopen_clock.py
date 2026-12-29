"""THE PUBLISHES' CLOCK of the pre-open pass (2026-12-29; api/services/ffseed_preopen.py `publish_s`, `note_publish`,
`wm_s`, `reserve_s`): what its reads leave free before the open is what each publish took the last time and 15%.

The defect this pins (the worker's log): the pass held 30 minutes for its main build, a constant measured on 12-12. The
build took 24.6 min on 12-18, 25.9 on 12-22, 28.6 on 12-23, 32.2 on 12-24 and 34.3 on 12-29, and on the last two mornings
the extended packs were not published again ("too near the open"): they went through the session without the night's late
prints, beside main packs that have them. On 12-23 they were published, with their ext packs, and the W / M of the main
build, which come last, were out at 09:02:10Z, after the open.

What is pinned:
  * K1 a publish's reserve: the last measured one and 15%, never under nor over its bounds; its constant while none is
    measured or the record cannot be read; the reads stop before the main build, its W / M and the extended packs;
  * K2 the log's five mornings, and the next ones at the same growth: the main build, the extended packs and the W / M are
    out before the open on every one of them (on the constants they are not on three of the five);
  * K3 what a main build WAITS for (the served rows' step, a weekend's W / M exceptions) is no part of its length;
  * K4 every extended publish measures its own part and, where it BUILT them, the ext packs' part;
  * K5 the pass's line says what it held and what each publish took, and so does the one that refuses a publish;
  * K6 the ext packs are built again only where there is room for them beside everything else, and never cost the extended
    packs their own publish; those never cost the main build its W / M;
  * K7 the builder loop's own rebuild of the extended packs (`ffseed_eth.run_due`, due after a pass that had no time for
    them) is begun only with time for it (review of #6784);
  * K8 the way back is a switch, FFSEED_PREOPEN_CLOCK=0: the reads stop where they did before.
"""
from __future__ import annotations

import json
import time
from datetime import date, datetime

import pytest

from api.services import ffseed, ffseed_eth, ffseed_preopen as pre
from api.services import ffseed_intraday as intraday
from tests.test_ffseed_intraday import FRI, SAT, _private_and_offline, et, store  # noqa: F401 -- fixtures
from tests.test_ffseed_preopen import ext_world, world  # noqa: F401 -- fixtures

MIN = 60.0


@pytest.fixture
def clock(monkeypatch, tmp_path):
    """A private state folder and a clock the test moves; the pass's switches as on the worker."""
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    for name in ("FFSEED_PREOPEN_REREAD", "FFSEED_PREOPEN_MAIN", "FFSEED_PREOPEN_AT_MIN", "FFSEED_PREOPEN_EXT", "FFSEED_SERVED",
                 "FFSEED_ETH_EXT_DEADLINE_S", "FFSEED_WM", "FFSEED_PREOPEN_CLOCK"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("FFSEED_ETH_ENABLED", "1")
    monkeypatch.setenv("FFSEED_ETH_EXT", "1")
    monkeypatch.setattr(pre, "_runs", {})
    t = {"t": 0.0}
    monkeypatch.setattr(time, "time", lambda: t["t"])
    return t


def test_K1_a_reserve_is_the_last_measured_publish_and_15_percent_inside_its_bounds(clock, monkeypatch):
    assert [pre.publish_s(p) for p in ("main", "eth", "ext")] == [45 * 60, 14 * 60, ffseed_eth.ext_room_s()], "none measured"
    pre.note_publish("main", 34.3 * MIN, "B1")
    assert pre.publish_s("main") == round(34.3 * MIN * 1.15) and pre.publish_s("eth") == 14 * 60, "each publish its own"
    pre.note_publish("eth", 688, "E1")
    pre.note_publish("ext", 1138, "E1")
    assert (pre.publish_s("eth"), pre.publish_s("ext")) == (791, 1309)
    assert pre.load_secs()["main"]["build"] == "B1", "the others' measures stay"
    for part, least, most in (("main", 30 * 60, 50 * 60), ("eth", 8 * 60, 25 * 60), ("ext", 10 * 60, 25 * 60)):
        pre.note_publish(part, 60)
        assert pre.publish_s(part) == least, "one quick build never makes the next pass late"
        pre.note_publish(part, 3 * 3600)
        assert pre.publish_s(part) == most, "one slow build never takes the reads' whole window"


def test_K1a_the_reads_stop_before_the_main_build_its_W_M_and_the_extended_packs(clock, monkeypatch):
    pre.note_publish("main", 2058.0)
    pre.note_publish("eth", 688)
    monkeypatch.setattr(ffseed, "wm_need_s", lambda: 1749.0)             # (12-29's)
    assert pre.wm_s() == 1749 - 720, "the W / M are the last work: they may use the margin"
    assert pre.reserve_s() == 720 + 2367 + 1029 + 791 == 4907, "not the ext packs' ~20 minutes: a main symbol's reads come first"
    monkeypatch.setenv("FFSEED_WM", "0")
    assert pre.wm_s() == 0 and pre.reserve_s() == 4907 - 1029, "no W / M to follow"
    monkeypatch.delenv("FFSEED_WM")
    monkeypatch.setenv("FFSEED_PREOPEN_MAIN", "0")
    assert pre.wm_s() == 0 and pre.reserve_s() == 720 + 791, "no main build: nothing of its own to hold"
    monkeypatch.setattr(ffseed, "wm_need_s", lambda: 600.0)
    monkeypatch.delenv("FFSEED_PREOPEN_MAIN")
    assert pre.wm_s() == 1500 - 720, "one quick W / M (631 s on 12-18) never leaves the next ones (1,388 s) the margin alone"


def test_K1c_with_every_publish_at_its_ceiling_the_pass_still_begins_and_reads(clock, monkeypatch):
    """What is held is measured, and measures grow: the bounds together must never take the pass itself away."""
    for part in ("main", "eth", "ext"):
        pre.note_publish(part, 3 * 3600)
    monkeypatch.setattr(ffseed, "wm_need_s", lambda: 90 * 60.0)          # (the most that function answers)
    assert pre.wm_s() == 45 * 60 - 720
    monkeypatch.setenv("FFSEED_SERVED", "1")                             # (the served rows' step holds ten minutes more)
    asof = date(2026, 12, 28)
    assert pre.reserve_s() == 720 + 50 * 60 + 600 + 45 * 60 - 720 + 25 * 60 == 7800
    monkeypatch.setattr(ffseed, "_read_published_manifest", lambda: {"build": "N", "asof": asof.isoformat()})
    clock["t"] = float(pre.start_ts(asof))
    assert pre.due() == asof and intraday.gap_end(asof) - clock["t"] - pre.reserve_s() == 20 * 60, "twenty minutes of reads"
    clock["t"] += 10 * 60
    assert pre.due() == asof, "ten minutes late too"


@pytest.mark.parametrize("record", ["", "{", "[]", "{\"main\": 5}", "{\"main\": {\"secs\": null}}", "{\"main\": {\"build\": \"B\"}}"])
def test_K1b_a_record_that_cannot_be_read_is_none(clock, record):
    with open(pre._secs_path(), "w", encoding="ascii") as f:
        f.write(record)
    assert pre.publish_s("main") == pre.MAIN_PUBLISH_S
    pre.note_publish("main", 2000)
    assert pre.publish_s("main") == 2300, "and the next measure replaces it"


def _morning(monkeypatch, t, asof, main_s, *, eth_s=330.0, ext_s=600.0, wm_took=1452.0, waits=(), begins=None,
             changed=("main", "eth", "ext"), answer=None):
    """The pass of `asof`, from the moment its reads stop (or `begins`): the real `_run` and `_publish_main`; the builds are
    stand-ins that take the log's time. `out`, with `order`: what went out, and when."""
    order = []

    def build_and_publish(**kw):
        t["t"] += main_s
        for name, secs in waits:
            t["t"] += secs
            kw["waits"][name] = secs
        order.append(("main", t["t"]))
        return answer or {"build": f"M{asof:%m%d}", "tfs": {}}

    def publish(a, main, ext="build", **kw):
        t["t"] += eth_s
        pre.note_publish("eth", eth_s, "E")
        if ext == "build":
            t["t"] += ext_s
            pre.note_publish("ext", ext_s, "E")
        order.append((f"eth, ext {ext}", t["t"]))
        return {"build": f"E{asof:%m%d}"}

    def wm_now():
        t["t"] += wm_took
        ffseed.note_wm_secs(wm_took, "M", contended=False)
        order.append(("wm", t["t"]))
        return True

    def reread(a, symbols=None):
        t["t"] = intraday.gap_end(a) - pre.reserve_s() if begins is None else begins
        return {"changed": {part: part in changed for part in ("main", "eth", "ext")}}
    monkeypatch.setattr(ffseed, "build_and_publish", build_and_publish)
    monkeypatch.setattr(ffseed, "note_refused", lambda *a, **k: None)
    monkeypatch.setattr(ffseed, "_read_published_manifest", lambda: {"build": "N", "asof": asof.isoformat()})
    monkeypatch.setattr(ffseed_eth, "publish", publish)
    monkeypatch.setattr(pre, "reread", reread)
    monkeypatch.setattr(pre, "wm_now", wm_now)
    t["t"] = float(pre.start_ts(asof))
    return {**pre.run(asof), "order": order}


#: (as-of, minutes its pre-open main build took: from 07:54:15Z, when the reads stopped, to its manifest; seconds of its
#: W / M), by the log, then the same growth (2.4 min a day) to the first trading morning of January
LOG = [(date(2026, 12, 17), 24.6, 631), (date(2026, 12, 21), 25.9, 1388), (date(2026, 12, 22), 28.6, 1452),
       (date(2026, 12, 23), 32.2, 1124), (date(2026, 12, 28), 34.3, 1309)]
NEXT = [(date(2026, 12, 29), 36.7, 1452), (date(2026, 12, 30), 39.1, 1452), (date(2027, 1, 4), 41.5, 1452),
        (date(2027, 1, 5), 43.9, 1452)]


@pytest.mark.parametrize("eth_s", [330.0, 688.0])               # (the pre-open's of 12-22, and the night's of 12-29)
def test_K2_everything_is_out_before_the_open_on_every_morning_of_the_log_and_the_next_ones(clock, monkeypatch, eth_s):
    for asof, minutes, wm_took in LOG + NEXT:
        out = _morning(monkeypatch, clock, asof, minutes * MIN, eth_s=eth_s, wm_took=wm_took)
        assert [name for name, _t in out["order"]] == ["main", "eth, ext carry", "wm"], f"{asof}: {out}"
        assert out["order"][-1][1] <= intraday.gap_end(asof) and out["left_s"] >= 0, f"{asof}: {out}"
        assert out["clock"]["main"]["held_s"] >= minutes * MIN, f"{asof}: what was held is the build's length or more"


def test_K3_what_a_main_build_waits_for_is_no_part_of_its_length(clock, monkeypatch):
    out = _morning(monkeypatch, clock, FRI, 1900.0, waits=(("served_s", 500.0), ("wm_s", 1300.0)))
    assert pre.load_secs()["main"]["secs"] == 1900.0
    assert (out["clock"]["main"]["took_s"], out["clock"]["main"]["own_s"]) == (3700, 1900.0)


def test_K3b_the_main_build_says_what_it_waited_for(clock, monkeypatch):
    """The real `build_and_publish`: the served rows' step (its run's `spent_s`) and the W / M exceptions its manifest waits
    for. A caller that does not ask is told nothing, and its build is the same call."""
    from api.services import data_sync, ffseed_wm_exceptions as wx

    class Run:
        spent_s = 410.0
    seen = []

    def build(**kw):
        seen.append(kw["served"](FRI, "B", {}))
        return {"manifest": {"build": "B", "asof": FRI.isoformat(), "tfs": {"D": {}}}, "packs": {}}

    def before_publish(*a, **k):
        clock["t"] += 1300.0
        return False
    monkeypatch.setattr(data_sync, "credentials_ok", lambda: True)
    monkeypatch.setattr(ffseed, "_read_published_manifest", lambda: None)
    monkeypatch.setattr(ffseed, "build", build)
    monkeypatch.setattr(ffseed, "_wm_dailies", lambda m: ())
    monkeypatch.setattr(ffseed, "wm_first_budget", lambda *a, **k: (3000.0, ""))
    monkeypatch.setattr(wx, "before_publish", before_publish)
    monkeypatch.setattr(ffseed, "_publish_manifest", lambda m, keep: m)
    monkeypatch.setattr(ffseed, "_prune_cache", lambda b: None)
    monkeypatch.setattr(ffseed, "_prove_no_rows_after_publish", lambda: None)
    clock["t"] = float(et(SAT, 9, 0))
    waits: dict = {}
    ffseed.build_and_publish(asof=FRI, waits=waits, served=lambda a, b, by_tf: Run())
    assert waits == {"served_s": 410.0, "wm_s": 1300.0}
    waits.clear()
    ffseed.build_and_publish(asof=FRI, waits=waits, served=lambda a, b, by_tf: None)       # (FFSEED_SERVED off)
    assert waits["served_s"] == 0
    ffseed.build_and_publish(asof=FRI, served=lambda a, b, by_tf: Run())
    assert [type(r) for r in seen] == [Run, type(None), Run]


def test_K4_every_extended_publish_measures_its_own_part_and_the_ext_packs_it_built(ext_world, monkeypatch):
    """`ffseed_eth.publish` itself: the night's (`ext_world` published twice) and the pass's; the served rows' step taken
    out; a carried ext section measures none; a publish that fails measures none."""
    w = ext_world
    assert set(pre.load_secs()) == {"eth", "ext"} and pre.load_secs()["eth"]["build"] == w["held"]["build"]
    tick = {"t": 1000.0}
    monkeypatch.setattr(ffseed_eth.time, "monotonic", lambda: tick["t"])
    real = ffseed_eth.build

    def build(asof, **kw):
        tick["t"] += 700.0 if kw.get("section") else 300.0
        return real(asof, **kw)

    def served(*a, **k):
        tick["t"] += 450.0
        return 450.0
    monkeypatch.setattr(ffseed_eth, "build", build)
    monkeypatch.setattr(ffseed_eth, "_served_step", served)
    main = json.loads(w["r2"]["ffseed/latest.json"])
    w["clock"]["t"] += 60
    m = ffseed_eth.publish(FRI, main)
    got = pre.load_secs()
    assert (got["eth"]["secs"], got["ext"]["secs"], got["ext"]["build"]) == (300.0, 700.0, m["build"])
    w["clock"]["t"] += 60
    c = ffseed_eth.publish(FRI, main, ext="carry")
    got = pre.load_secs()
    assert got["eth"]["build"] == c["build"] != m["build"] and got["ext"]["build"] == m["build"], "carried: not a measure"
    monkeypatch.setattr(ffseed_eth, "_put", lambda key, data, kind: False)
    w["clock"]["t"] += 60
    with pytest.raises(ffseed.SeedBuildError):
        ffseed_eth.publish(FRI, main)
    assert pre.load_secs() == got


def test_K5_the_pass_says_what_it_held_and_what_each_publish_took(clock, monkeypatch, caplog):
    asof = date(2026, 12, 17)
    pre.note_publish("main", 1476.0)                                 # 12-18's: under the floor with its 15%
    pre.note_publish("eth", 330.0)
    monkeypatch.setattr(ffseed, "wm_need_s", lambda: 1749.0)
    with caplog.at_level("INFO"):
        out = _morning(monkeypatch, clock, asof, 1600.0, wm_took=1309.0)
    assert out["clock"] == {"main": {"held_s": 1800, "left_s": 1800 + 1029 + 480, "took_s": 1600, "own_s": 1600.0},
                            "eth": {"held_s": 480, "left_s": 200 + 480, "took_s": 330}}
    assert out["left_s"] == 720 + 1029 + 480 + 200 - 330 - 1309
    assert "'clock': {'main': {'held_s': 1800" in caplog.text and f"'left_s': {out['left_s']}" in caplog.text
    caplog.clear()
    with caplog.at_level("INFO"):                                    # a build half as long again as the last one
        out = _morning(monkeypatch, clock, date(2026, 12, 21), 2500.0)
    assert [name for name, _t in out["order"]] == ["main", "wm"] and out["clock"]["eth"] == {"held_s": 480, "left_s": -180}
    assert "too near the open to publish the eth packs again" in caplog.text and "-180 s left for them, 480 needed" in caplog.text


def test_K6_the_ext_packs_are_built_where_there_is_room_and_never_cost_the_others(clock, monkeypatch):
    names = lambda out: [name for name, _t in out["order"]]          # noqa: E731
    weekday = date(2026, 12, 17)
    out = _morning(monkeypatch, clock, weekday, 1800.0)
    assert names(out) == ["main", "eth, ext carry", "wm"], "a weekday: the reads ran to their stop"
    out = _morning(monkeypatch, clock, FRI, 1800.0, begins=float(et(SAT, 8, 0)))
    assert names(out) == ["main", "eth, ext build", "wm"], "a weekend: hours of room"
    # a weekday whose reads ended early, with just the room for the ext packs, and a second less
    d = date(2026, 12, 21)
    just = intraday.gap_end(d) - pre.reserve_s() - pre.publish_s("ext")
    out = _morning(monkeypatch, clock, d, 1800.0, begins=just)
    assert names(out) == ["main", "eth, ext build", "wm"]
    d = date(2026, 12, 22)
    out = _morning(monkeypatch, clock, d, 1800.0, begins=intraday.gap_end(d) - pre.reserve_s() - pre.publish_s("ext") + 1)
    assert names(out) == ["main", "eth, ext carry", "wm"]
    # there was room for them when the main build began, and none when it ended: the extended packs go out without them
    d = date(2026, 12, 23)
    out = _morning(monkeypatch, clock, d, pre.publish_s("main") + 60.0, begins=intraday.gap_end(d) - pre.reserve_s()
                   - pre.publish_s("ext"))
    assert names(out) == ["main", "eth, ext carry", "wm"] and out["clock"]["eth"]["held_s"] == pre.publish_s("eth")
    # a main build whose first manifest names its W / M owes them no more; one that is HELD for them does, though the
    # manifest it answers with (the build devices keep) names that build's
    named = {"tfs": {"W": {"exceptions": True}}}
    for d, answer, want in ((date(2026, 12, 29), {"build": "M", **named}, ["main", "eth, ext carry", "wm"]),
                            (date(2026, 12, 30), {"build": "N", "held_build": "M", **named}, ["main", "wm"])):
        took = float(pre.publish_s("main"))                          # it ends with the extended packs' part left, no more
        out = _morning(monkeypatch, clock, d, took, begins=intraday.gap_end(d) - pre.OPEN_MARGIN_S - pre.publish_s("eth") - took,
                       answer=answer, changed=("main", "eth"))
        assert names(out) == want, out
    # only ext rows changed: with room their packs go out again, without it nothing does
    d = date(2026, 12, 28)
    out = _morning(monkeypatch, clock, d, 0.0, begins=intraday.gap_end(d) - 4 * 3600.0, changed=("ext",))
    assert names(out) == ["eth, ext build"]
    d = date(2027, 1, 4)
    out = _morning(monkeypatch, clock, d, 0.0, begins=intraday.gap_end(d) - 1500.0, changed=("ext",))
    assert names(out) == [] and "clock" not in out


def test_K7_the_loops_rebuild_of_the_extended_packs_is_begun_only_with_time_for_it(clock, monkeypatch, caplog):
    asof, calls = date(2026, 12, 28), []
    held = {"asof": asof.isoformat(), "build": "E0", "main_build": "M0", "tfs": {"1": {}, "5": {}}, "ext": {"5": {}}}
    monkeypatch.setattr(ffseed, "_read_published_manifest", lambda: {"asof": asof.isoformat(), "build": "M1"})
    monkeypatch.setattr(ffseed_eth, "_held", lambda: held)
    monkeypatch.setattr(ffseed_eth, "_rebuilt", set())
    monkeypatch.setattr(ffseed_eth, "_tries", {})
    monkeypatch.setattr(ffseed_eth, "publish", lambda a, m, need=(), ext="build": calls.append((list(need), ext)) or {"build": "E1"})
    pre.note_publish("eth", 688)
    pre.note_publish("ext", 1054)

    def ask(left):
        calls.clear()
        return ffseed_eth.run_due(datetime.fromtimestamp(intraday.gap_end(asof) - left, ffseed.ET))
    takes = pre.OPEN_MARGIN_S + pre.publish_s("eth")
    with caplog.at_level("INFO"):
        assert ask(takes - 1) is None and calls == [], "08:56Z after a pass that came too late for them: they stay the night's"
    assert "is not built again (main): 790 s left for it before the open, 791 needed (held E0 stays)" in caplog.text
    assert ask(takes) and calls == [(["1", "5"], "carry")], "it was not counted as built: due again while there is time"
    assert ask(4 * 3600) is None and calls == [], "once a main build"
    ffseed_eth._rebuilt.clear()
    assert ask(takes + pre.publish_s("ext") - 1) and calls == [(["1", "5"], "carry")]
    ffseed_eth._rebuilt.clear()
    assert ask(takes + pre.publish_s("ext")) and calls == [(["1", "5"], "build")], "in the night: with the ext packs"
    held = {"asof": "2026-12-24", "build": "E9", "tfs": {"5": {}}}
    assert ask(600) and calls == [([], "build")], "a session's first packs: devices have none of it"


def test_K8_the_way_back_is_a_switch_the_reads_stop_where_they_did_and_the_log_comes_back(clock, monkeypatch):
    """FFSEED_PREOPEN_CLOCK=0 and a restart of the worker, no change of code: whatever was measured, the constants of before.
    On them this file's stand-ins give the log's own morning of 12-23: the reads stop at 07:54:15Z, the W / M come out after
    the open (the log: 09:02:10Z)."""
    asof = date(2026, 12, 22)
    monkeypatch.setenv("FFSEED_PREOPEN_CLOCK", "0")
    for part, secs in (("main", 2400.0), ("eth", 900.0), ("ext", 1400.0)):
        pre.note_publish(part, secs)
    assert [pre.publish_s(p) for p in ("main", "eth", "ext")] == [1800, 480, ffseed_eth.ext_room_s()] and pre.wm_s() == 0
    assert pre.reserve_s() == 720 + 1800 + 480 + 945
    stop = datetime.fromtimestamp(intraday.gap_end(asof) - pre.reserve_s(), ffseed.ET)
    assert (stop.hour, stop.minute, stop.second) == (2, 54, 15)
    out = _morning(monkeypatch, clock, asof, 28.6 * MIN)
    assert [name for name, _t in out["order"]] == ["main", "eth, ext build", "wm"]
    assert -240 < out["left_s"] < -60, "the log: 130 s after the open"
    monkeypatch.setenv("FFSEED_PREOPEN_EXT", "0")
    assert pre.reserve_s() == 720 + 1800 + 480, "the ext packs' room only while they are read"
    monkeypatch.setenv("FFSEED_ETH_ENABLED", "0")
    assert pre.reserve_s() == 720 + 1800
