"""ONE DERIVE MODE PER BUILD (2026-12-18; bars_fetch.derive_mode_pinned, ffseed.nightly / ffseed._loop).

With the peer clamp (`bars_fetch.derive_mode`: the lower of this service's switch and bars-api's fresh stamp) the
worker's mode can change while a build runs: bars-api's stamp goes stale during a long restart and "on" drops to "dry".
`ffseed_intraday.tf_roles` is read several times in one build (the pass, the proof count, the build), so one build
would mix a native 15m with a 15m derived from the 5m. The builder now reads the mode ONCE at the start of each build
and every reader in it sees that mode; the next build reads it afresh.
"""
import contextlib
import time
from datetime import date

import pytest

from api.services import bars_fetch
from api.services import ffseed
from api.services import ffseed_intraday as intraday

ENV = bars_fetch.DERIVE_ENV
ASOF = date(2026, 12, 17)


def stamp(mode):
    """bars-api's stamp as the worker's step would read it now."""
    now = time.time()
    bars_fetch._derive_peer_take(mode, now, now)


@pytest.fixture
def worker(monkeypatch):
    """The worker with BARS_DERIVE_FROM_BASE=1 and a fresh "on" stamp from bars-api; nothing pinned."""
    monkeypatch.setenv(ENV, "1")
    for k, v in (("mode", None), ("at", 0.0), ("until", 0.0), ("peer_not_on", 0)):
        monkeypatch.setitem(bars_fetch._DERIVE_PEER, k, v)
    monkeypatch.setitem(bars_fetch._DERIVE_PIN, "mode", None)
    monkeypatch.setitem(bars_fetch._DERIVE_PIN, "depth", 0)
    stamp("on")
    on = intraday.tf_roles()
    stamp("dry")
    dry = intraday.tf_roles()
    assert on != dry and on[2] == bars_fetch._LIVE_BASE_TF          # the two modes give different roles
    stamp("on")
    return {"on": on, "dry": dry}


def stub_build(monkeypatch, seen: list):
    """`ffseed.nightly` with every step stubbed: the pass reads the roles, bars-api's stamp goes "dry" in the middle
    of it, the pass and the build read them again; `seen` gets every read (and the hook's view of the mode)."""
    from api.services import bars_derive_backfill, bars_regrain, ffseed_onemin, ffseed_parallel, split_auto

    def run_pass(asof):
        seen.append(("pass", intraday.tf_roles()))
        stamp("dry")                                                    # bars-api's stamp flips mid-build
        seen.append(("pass-after-flip", intraday.tf_roles()))
        seen.append(("hook", bars_fetch.derive_mode()))
        return {}

    def build_and_publish(asof):
        seen.append(("build", intraday.tf_roles()))
        return {"build": "B", "asof": asof.isoformat(), "tfs": {}}
    monkeypatch.setattr(split_auto, "finish_first", lambda: None)
    monkeypatch.setattr(bars_regrain, "before_build", lambda asof: None)
    monkeypatch.setattr(bars_derive_backfill, "before_build", lambda asof: None)
    monkeypatch.setattr(ffseed_onemin, "backfill_enabled", lambda: False)
    monkeypatch.setattr(ffseed_onemin, "retention", lambda asof: None)
    monkeypatch.setattr(intraday, "enabled", lambda: True)
    monkeypatch.setattr(intraday, "run_pass", run_pass)
    monkeypatch.setattr(ffseed_parallel, "nightly_packs", contextlib.nullcontext)
    monkeypatch.setattr(ffseed, "build_and_publish", build_and_publish)
    monkeypatch.setattr(ffseed, "_read_marker", lambda: 0)
    monkeypatch.setattr(ffseed, "_write_marker", lambda v: None)
    monkeypatch.setattr(ffseed, "note_refused", lambda *a, **k: None)


def test_a_stamp_flip_mid_build_never_changes_that_builds_roles(worker, monkeypatch):
    seen: list = []
    stub_build(monkeypatch, seen)
    ffseed.nightly(ASOF)
    assert seen == [("pass", worker["on"]), ("pass-after-flip", worker["on"]), ("hook", "on"),
                    ("build", worker["on"])]


def test_control_the_next_build_reads_the_new_mode(worker, monkeypatch):
    seen: list = []
    stub_build(monkeypatch, seen)
    ffseed.nightly(ASOF)                                                # flips the stamp to "dry" inside
    assert bars_fetch.derive_mode() == "dry" and intraday.tf_roles() == worker["dry"]   # unpinned after it
    seen.clear()
    ffseed.nightly(ASOF)
    assert [r for _k, r in seen if _k != "hook"] == [worker["dry"]] * 3
    assert ("hook", "dry") in seen


def test_each_unit_of_the_builder_loop_is_pinned_and_the_next_unit_reads_afresh(worker, monkeypatch):
    from api.services import ffseed_eth, ffseed_preopen, one_writer
    seen: list = []

    class Stop(Exception):
        pass

    def loop_once():
        seen.append(("main", intraday.tf_roles()))
        stamp("dry")
        seen.append(("main-after-flip", intraday.tf_roles()))

    def eth_run_due():
        seen.append(("eth", intraday.tf_roles()))
        stamp("on")
        seen.append(("eth-after-flip", intraday.tf_roles()))

    def sleep(s):
        if s == ffseed._SLEEP_SECONDS:
            raise Stop
    monkeypatch.setattr(ffseed.time, "sleep", sleep)
    monkeypatch.setattr(ffseed, "_loop_once", loop_once)
    monkeypatch.setattr(ffseed_eth, "run_due", eth_run_due)
    monkeypatch.setattr(ffseed_preopen, "run_due", lambda: seen.append(("preopen", intraday.tf_roles())))
    monkeypatch.setattr(one_writer, "publish_eth_due", lambda: None)
    monkeypatch.setattr(ffseed, "share_steps", lambda: seen.append(("share", bars_fetch.derive_mode())))
    with pytest.raises(Stop):
        ffseed._loop()
    on, dry = worker["on"], worker["dry"]
    assert seen == [("main", on), ("main-after-flip", on),            # the main build: "on" throughout
                    ("eth", dry), ("eth-after-flip", dry),            # the next unit read "dry", and kept it
                    ("preopen", on), ("share", "on")]                 # then "on" again, read afresh
    assert bars_fetch._DERIVE_PIN == {"mode": None, "depth": 0}


def test_the_pin_is_reentrant_process_wide_and_released(worker):
    import threading
    with bars_fetch.derive_mode_pinned() as outer:
        assert outer == "on"
        stamp("dry")
        with bars_fetch.derive_mode_pinned() as inner:
            assert inner == "on"                                        # an inner build keeps the outer's mode
        assert bars_fetch.derive_mode() == "on"
        other: list = []
        t = threading.Thread(target=lambda: other.append(bars_fetch.derive_mode()))
        t.start()
        t.join()
        assert other == ["on"]                                          # the build's pools see it too
        assert bars_fetch.derive_peer_state()["pinned"] is True
    assert bars_fetch.derive_mode() == "dry" and bars_fetch._DERIVE_PIN == {"mode": None, "depth": 0}


def test_a_build_that_raises_still_releases_the_pin(worker, monkeypatch):
    monkeypatch.setattr(ffseed, "_nightly", lambda *a, **k: (_ for _ in ()).throw(RuntimeError("boom")))
    with pytest.raises(RuntimeError):
        ffseed.nightly(ASOF)
    stamp("dry")
    assert bars_fetch.derive_mode() == "dry" and bars_fetch._DERIVE_PIN == {"mode": None, "depth": 0}
