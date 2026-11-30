"""Boot pacing (2026-11-30: ~3 minutes after a deploy the leader's boot warmers ran together and every request waited
for the interpreter lock: /api/breadth 16.9 s on a restored 1.3 KB entry, /api/maintenance failed). Inside the boot
window the paced warmers run one at a time with a yield between items; outside it, and switched off, nothing changes."""
import inspect
import threading
import time

import pytest

from api.services import boot_pace as bp


@pytest.fixture(autouse=True)
def _fresh(monkeypatch):
    bp._reset_for_tests()
    monkeypatch.delenv(bp.ENV_ENABLED, raising=False)
    monkeypatch.delenv(bp.ENV_WINDOW, raising=False)
    monkeypatch.delenv(bp.ENV_YIELD, raising=False)
    yield
    bp._reset_for_tests()


def _concurrency(n_threads=4, work_s=0.03):
    live, peak, lock = [0], [0], threading.Lock()

    def item():
        with bp.pace("t"):
            with lock:
                live[0] += 1
                peak[0] = max(peak[0], live[0])
            time.sleep(work_s)
            with lock:
                live[0] -= 1

    ts = [threading.Thread(target=item) for _ in range(n_threads)]
    for t in ts:
        t.start()
    for t in ts:
        t.join(5)
    return peak[0]


def test_inactive_it_is_a_pass_through():
    assert bp.in_window() is False
    assert _concurrency() > 1


def test_in_the_boot_window_one_item_runs_at_a_time_and_yields(monkeypatch):
    naps = []
    real_sleep = time.sleep
    monkeypatch.setattr(bp.time, "sleep", lambda s: naps.append(s) if s == bp.DEFAULT_YIELD_S else real_sleep(s))
    bp.activate()
    assert bp.in_window() is True
    assert _concurrency() == 1
    assert naps.count(bp.DEFAULT_YIELD_S) == 4
    assert bp.stats()["paced"] == 4


def test_after_the_window_it_is_a_pass_through_again(monkeypatch):
    monkeypatch.setenv(bp.ENV_WINDOW, "60")
    bp.activate(time.monotonic() - 61)
    assert bp.in_window() is False
    assert _concurrency() > 1


def test_switched_off_it_is_a_pass_through(monkeypatch):
    monkeypatch.setenv(bp.ENV_ENABLED, "0")
    bp.activate()
    assert bp.in_window() is False and _concurrency() > 1


def test_a_bad_knob_falls_back_to_the_default(monkeypatch):
    monkeypatch.setenv(bp.ENV_WINDOW, "junk")
    bp.activate(time.monotonic() - (bp.DEFAULT_WINDOW_S - 5))
    assert bp.in_window() is True
    monkeypatch.setenv(bp.ENV_WINDOW, "999999")                 # out of range: the default, never an extreme
    bp.activate(time.monotonic() - 300)                          # past the default 180 s window
    assert bp.in_window() is False


def test_the_cold_start_preload_is_paced_and_a_request_load_is_not(monkeypatch):
    from api.services.discord_render import cold_start_guard as csg
    seen = []
    monkeypatch.setattr(bp, "paced", lambda name, fn: seen.append(name) or fn)
    monkeypatch.setattr(csg, "_loaders", {"import:a": lambda: 1, "import:b": lambda: 2})
    monkeypatch.setattr(csg, "_futures", {})
    csg._ensure_submitted("import:a")                          # a request's own load
    assert seen == []
    csg.start_boot_preload()                                   # the boot preload
    assert seen == ["cold-preload import:b"]                   # (a was already submitted, unpaced)


def test_every_boot_warmer_is_paced_and_the_lifespan_activates_it():
    import api.main as m
    src = inspect.getsource(m)
    for label in ('"hot-tier"', '"rs-rankings"', '"industry-map"', '"darkpool"', 'f"scanner {name}"',
                  '"priority-audit"', 'f"dashboard-warm {label}"'):
        assert f"boot_pace.pace({label})" in src, label
    assert "_boot_pace.activate(_BOOT_T0)" in src
