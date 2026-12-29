"""THE PUBLISHES' CLOCK of the pre-open pass (2026-12-29; api/services/ffseed_preopen.py `publish_s`, `note_publish`,
`stop_ts`): what its reads leave free before the open is what each publish took the last time and 15%.

The defect this pins (the worker's log): the pass held 30 minutes for its main build, a constant measured on 12-12. The
build took 24.6 min on 12-18, 25.9 on 12-22, 28.6 on 12-23, 32.2 on 12-24 and 34.3 on 12-29, and on the last two mornings
the extended packs were not published again ("too near the open"): they went through the session without the night's
late prints, beside main packs that have them.

What is pinned:
  * K1 a publish's reserve: the last measured one and 15%, never under nor over its bounds; its constant while none is
    measured or the record cannot be read;
  * K2 the log's five mornings, and the next ones at the same growth: both publishes go out on every one of them (on the
    constant they do not on 12-24 and 12-29);
  * K3 what a main build WAITS for (the served rows' step, a weekend's W / M exceptions) is no part of its length;
  * K4 every extended publish measures its own part and, where it BUILT them, the ext packs' part;
  * K5 the pass's line says what it held and what each publish took, and so does the one that refuses a publish;
  * K6 a pass begun so late that only the main build fits still makes it: the extended packs give way, not the pass.
"""
from __future__ import annotations

import json
import time
from datetime import date, datetime

import pytest

from api.services import ffseed, ffseed_eth, ffseed_preopen as pre, ffseed_served
from api.services import ffseed_intraday as intraday
from api.services import ffseed_onemin as onemin
from tests.test_ffseed_intraday import FRI, SAT, _private_and_offline, et, store  # noqa: F401 -- fixtures
from tests.test_ffseed_preopen import _loop_at, ext_world, world  # noqa: F401 -- fixtures

MIN = 60.0


@pytest.fixture
def clock(monkeypatch, tmp_path):
    """A private state folder and a clock the test moves; the pass's switches as on the worker."""
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    for name in ("FFSEED_PREOPEN_REREAD", "FFSEED_PREOPEN_MAIN", "FFSEED_PREOPEN_AT_MIN", "FFSEED_PREOPEN_EXT", "FFSEED_SERVED",
                 "FFSEED_ETH_EXT_DEADLINE_S"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("FFSEED_ETH_ENABLED", "1")
    monkeypatch.setenv("FFSEED_ETH_EXT", "1")
    monkeypatch.setattr(pre, "_runs", {})
    t = {"t": 0.0}
    monkeypatch.setattr(time, "time", lambda: t["t"])
    return t


def test_K1_a_reserve_is_the_last_measured_publish_and_15_percent_inside_its_bounds(clock):
    ext = ffseed_eth.ext_room_s()
    assert [pre.publish_s(p) for p in ("main", "eth", "ext")] == [45 * 60, 14 * 60, ext], "nothing measured yet"
    pre.note_publish("main", 34.3 * MIN, "B1")
    assert pre.publish_s("main") == round(34.3 * MIN * 1.15) and pre.publish_s("eth") == 14 * 60, "each publish its own"
    pre.note_publish("eth", 688, "E1")
    pre.note_publish("ext", 1138, "E1")
    assert (pre.publish_s("eth"), pre.publish_s("ext")) == (round(688 * 1.15), round(1138 * 1.15))
    assert pre.load_secs()["main"]["build"] == "B1", "the others' measures stay"
    assert pre.reserve_s() == pre.OPEN_MARGIN_S + pre.publish_s("main") + pre.publish_s("eth") + pre.publish_s("ext")
    for part, least, most in (("main", 30 * 60, 50 * 60), ("eth", 8 * 60, 25 * 60), ("ext", 10 * 60, 25 * 60)):
        pre.note_publish(part, 60)
        assert pre.publish_s(part) == least, "one quick build never makes the next pass late"
        pre.note_publish(part, 3 * 3600)
        assert pre.publish_s(part) == most, "one slow build never takes the reads' whole window"


@pytest.mark.parametrize("record", ["", "{", "[]", "{\"main\": 5}", "{\"main\": {\"secs\": null}}", "{\"main\": {\"build\": \"B\"}}"])
def test_K1b_a_record_that_cannot_be_read_is_none(clock, record):
    with open(pre._secs_path(), "w", encoding="ascii") as f:
        f.write(record)
    assert pre.publish_s("main") == pre.MAIN_PUBLISH_S
    pre.note_publish("main", 2000)
    assert pre.publish_s("main") == 2300, "and the next measure replaces it"


def _morning(monkeypatch, t, asof, main_s, *, eth_s=330.0, ext_s=600.0, waits=()):
    """The pass of `asof`, from the moment its reads stop: the real `_run` and `_publish_main`, the builds stand-ins that
    take the log's time."""
    def build_and_publish(**kw):
        t["t"] += main_s
        for name, secs in waits:
            t["t"] += secs
            kw["waits"][name] = secs
        return {"build": f"M{asof:%m%d}", "tfs": {}}

    def publish(a, main, ext="build", **kw):
        t["t"] += eth_s + ext_s
        pre.note_publish("eth", eth_s, "E")
        pre.note_publish("ext", ext_s, "E")
        return {"build": f"E{asof:%m%d}"}

    def reread(a, symbols=None):
        t["t"] = pre.stop_ts(a, t["t"])
        return {"changed": {"main": True, "eth": True, "ext": True}}
    monkeypatch.setattr(ffseed, "build_and_publish", build_and_publish)
    monkeypatch.setattr(ffseed, "note_refused", lambda *a, **k: None)
    monkeypatch.setattr(ffseed, "_read_published_manifest", lambda: {"build": "N", "asof": asof.isoformat()})
    monkeypatch.setattr(ffseed_eth, "publish", publish)
    monkeypatch.setattr(pre, "reread", reread)
    monkeypatch.setattr(pre, "wm_now", lambda: True)
    t["t"] = float(pre.start_ts(asof))
    return pre.run(asof)


#: (as-of, minutes its pre-open main build took: from 07:54:15Z, when the reads stopped, to its publish, by the log), then the
#: same growth (2.4 min a day) to the first trading morning of January
LOG = [(date(2026, 12, 17), 24.6), (date(2026, 12, 21), 25.9), (date(2026, 12, 22), 28.6), (date(2026, 12, 23), 32.2),
       (date(2026, 12, 28), 34.3)]
NEXT = [(date(2026, 12, 29), 36.7), (date(2026, 12, 30), 39.1), (date(2026, 12, 31), 41.5), (date(2027, 1, 4), 43.9)]


def test_K2_both_publishes_go_out_on_every_morning_of_the_log_and_the_next_ones(clock, monkeypatch):
    for asof, minutes in LOG + NEXT:
        out = _morning(monkeypatch, clock, asof, minutes * MIN)
        assert sorted(out.get("published") or {}) == ["eth", "main"], f"{asof}: {out}"
        assert intraday.gap_end(asof) - clock["t"] >= pre.OPEN_MARGIN_S, f"{asof}: clear of the open"
        assert out["clock"]["main"]["held_s"] >= minutes * MIN, f"{asof}: the reserve was the build's length or more"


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
    pre.note_publish("main", 1476.0)                                 # 12-18's
    pre.note_publish("eth", 330.0)
    pre.note_publish("ext", 600.0)
    with caplog.at_level("INFO"):
        out = _morning(monkeypatch, clock, FRI, 1600.0)
    held = pre.OPEN_MARGIN_S + 1800 + 480 + 690
    assert out["clock"] == {"main": {"held_s": 1800, "left_s": held, "took_s": 1600, "own_s": 1600.0},
                            "eth": {"held_s": 480 + 690, "left_s": held - 1600, "took_s": 930}}
    assert "'clock': {'main': {'held_s': 1800" in caplog.text
    caplog.clear()
    pre._runs.clear()
    with caplog.at_level("INFO"):                                    # a build half as long again as the last one
        out = _morning(monkeypatch, clock, date(2026, 11, 23), 2700.0)
    assert out["clock"]["eth"] == {"held_s": 1170, "left_s": pre.OPEN_MARGIN_S + 1840 + 1170 - 2700}
    assert "too near the open to publish the eth packs again" in caplog.text
    assert "1030 s left, 1170 held for it and 720 clear" in caplog.text


def test_K6_a_pass_begun_late_gives_up_the_extended_packs_not_itself(clock, monkeypatch):
    asof = date(2026, 12, 17)
    end = intraday.gap_end(asof)
    monkeypatch.setattr(ffseed, "_read_published_manifest", lambda: {"build": "N", "asof": asof.isoformat()})
    at = lambda left_min: datetime.fromtimestamp(end - left_min * MIN, ffseed.ET)       # noqa: E731
    full, main = pre.reserve_s() / MIN, pre.reserve_s(eth=False) / MIN
    assert (round(full, 2), main) == (86.75, 57.0)
    assert pre.stop_ts(asof, end - 97 * MIN) == end - full * MIN, "ten minutes of reads or more: every publish's part held"
    assert pre.stop_ts(asof, end - 96 * MIN) == end - 57 * MIN, "less: the main build's alone"
    assert pre.due(at(96)) == asof and pre.due(at(67.5)) == asof and pre.due(at(66.5)) is None
    monkeypatch.setenv("FFSEED_PREOPEN_MAIN", "0")
    assert pre.due(at(96)) == asof and pre.due(at(39)) is None, "the extended packs' part alone: nothing to give up for"
