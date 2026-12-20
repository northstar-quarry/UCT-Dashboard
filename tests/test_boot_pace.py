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
    from api.services import boot_probe
    bp._reset_for_tests()
    boot_probe.LAG_SAMPLES.clear()
    for env in (bp.ENV_ENABLED, bp.ENV_WINDOW, bp.ENV_YIELD, bp.ENV_QUIET_LAG, bp.ENV_QUIET_MAX):
        monkeypatch.delenv(env, raising=False)
    monkeypatch.setenv(bp.ENV_HOLD, "0")   # the member hold has its own rails (tests/test_boot_member_hold.py)
    yield
    bp._reset_for_tests()
    boot_probe.LAG_SAMPLES.clear()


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
    bp.activate(time.monotonic() - (bp.DEFAULT_WINDOW_S + 5))    # past the default window
    assert bp.in_window() is False


def test_the_default_window_covers_the_seven_minutes_the_probe_watches():
    from api.services import boot_probe
    assert bp.DEFAULT_WINDOW_S == boot_probe.BOOT_WINDOW_S == 420.0


def _guard(monkeypatch, loaders):
    from api.services.discord_render import cold_start_guard as csg
    monkeypatch.setattr(csg, "_loaders", dict(loaders))
    monkeypatch.setattr(csg, "_futures", {})
    return csg


def test_f1_in_the_window_the_preload_submits_one_name_at_a_time(monkeypatch):
    live, peak, lock, done = [0], [0], threading.Lock(), []

    def loader(n):
        def _l():
            with lock:
                live[0] += 1
                peak[0] = max(peak[0], live[0])
            time.sleep(0.15)                                 # longer than the yield: only the wait keeps them apart
            with lock:
                live[0] -= 1
            done.append(n)
        return _l

    csg = _guard(monkeypatch, {f"import:m{i}": loader(i) for i in range(4)})
    bp.activate()
    assert csg.start_boot_preload() == 4
    for _ in range(300):
        if len(done) == 4:
            break
        time.sleep(0.02)
    for t in [t for t in threading.enumerate() if t.name == "cold-preload-pacer"]:
        t.join(5)                                            # the pacer's last yield finishes inside this test
    assert len(done) == 4 and peak[0] == 1                   # never two boot loads at once


def test_f1_f2_a_request_load_runs_unpaced_while_a_paced_item_holds_the_slot(monkeypatch):
    csg = _guard(monkeypatch, {"import:wanted": lambda: "ready"})
    bp.activate()
    with bp.pace("a long boot warmer"):                      # the slot is held
        fut = csg._ensure_submitted("import:wanted")         # a request's own load
        assert fut.result(timeout=2) == "ready"              # completes now, not after the warmer


def test_outside_the_window_the_preload_submits_everything_at_once(monkeypatch):
    csg = _guard(monkeypatch, {"import:a": lambda: 1, "import:b": lambda: 2})
    assert csg.start_boot_preload() == 2
    assert set(csg._futures) == {"import:a", "import:b"}


def test_f3_a_waiter_never_waits_past_the_bound(monkeypatch):
    monkeypatch.setenv(bp.ENV_WAIT, "0.2")
    bp.activate()
    ran = []
    holder_in, release = threading.Event(), threading.Event()

    def hold():
        with bp.pace("hung warmer"):
            holder_in.set()
            release.wait(5)

    t = threading.Thread(target=hold)
    t.start()
    holder_in.wait(2)
    t0 = time.monotonic()
    with bp.pace("next warmer"):
        ran.append(time.monotonic() - t0)
    release.set()
    t.join(5)
    assert ran and ran[0] < 1.0 and bp.stats()["wait_timeouts"] == 1


def test_f3_a_waiter_passes_through_once_the_window_closed(monkeypatch):
    monkeypatch.setenv(bp.ENV_WINDOW, "60")
    bp.activate()
    holder_in, release = threading.Event(), threading.Event()

    def hold():
        with bp.pace("warmer"):
            holder_in.set()
            release.wait(5)

    t = threading.Thread(target=hold)
    t.start()
    holder_in.wait(2)
    out = []

    def waiter():
        with bp.pace("late"):
            out.append("ran")

    w = threading.Thread(target=waiter)
    w.start()
    time.sleep(0.1)
    bp.activate(time.monotonic() - 61)                       # the window closes while it waits
    release.set()
    w.join(5)
    t.join(5)
    assert out == ["ran"] and bp.stats()["window_closed_while_waiting"] == 1
    assert not bp._slot.locked()


def test_every_boot_warmer_is_paced_except_the_charts_gate_and_rs_and_the_lifespan_activates_it():
    import api.main as m
    src = inspect.getsource(m)
    for label in ('"industry-map"', '"darkpool"', 'f"scanner {name}"', '"priority-audit"', 'f"dashboard-warm {label}"'):
        assert f"boot_pace.pace({label})" in src, label
    for label in ('"hot-tier"', '"rs-rankings"'):
        assert f"boot_pace.pace({label})" not in src, label
    assert "_boot_pace.activate(_BOOT_T0)" in src


def test_f1_the_preload_waits_its_turn_behind_another_boot_warmer(monkeypatch):
    submitted = []
    csg = _guard(monkeypatch, {"import:x": lambda: submitted.append("x")})
    bp.activate()
    holder_in, release = threading.Event(), threading.Event()

    def other_warmer():
        with bp.pace("dashboard-warm movers"):
            holder_in.set()
            release.wait(5)

    t = threading.Thread(target=other_warmer)
    t.start()
    holder_in.wait(2)
    csg.start_boot_preload()
    time.sleep(0.3)
    assert submitted == [] and "import:x" not in csg._futures   # not submitted while the other warmer runs
    release.set()
    t.join(5)
    for p in [p for p in threading.enumerate() if p.name == "cold-preload-pacer"]:
        p.join(5)
    assert submitted == ["x"]


# ── the quiet gate (2026-12-08): a heavy boot warm starts only into a quiet event loop ──────────────────────────
# Measured on production after every web restart: the leader's worst loop lag per minute 1.0, 0.3, 2.4, 0.7, 7.4 s
# for the first five minutes, while the heavy warms started on fixed timers (five of them at +300 s).

def _lags(lag_s, span_s=3.0, every=0.25, newest_age=0.0):
    """Fill boot_probe.LAG_SAMPLES as the sampler would: `span_s` of history ending `newest_age` ago."""
    from api.services import boot_probe
    now = time.monotonic() - newest_age
    n = int(span_s / every) + 1
    for i in range(n):
        boot_probe.LAG_SAMPLES.append((now - (n - 1 - i) * every, lag_s))


def test_wait_quiet_passes_at_once_into_a_quiet_loop():
    bp.activate()
    _lags(0.005)
    t0 = time.monotonic()
    bp.wait_quiet("t", max_s=5)
    assert time.monotonic() - t0 < 0.5
    assert bp.stats()["quiet_starts"] == 1 and bp.stats()["quiet_timeouts"] == 0


def test_wait_quiet_holds_while_the_loop_lags_and_never_past_its_cap():
    bp.activate()
    _lags(0.4)                                                   # every sample 400 ms late
    t0 = time.monotonic()
    bp.wait_quiet("t", max_s=0.6)
    waited = time.monotonic() - t0
    assert 0.5 <= waited < 2.0, waited
    assert bp.stats()["quiet_timeouts"] == 1


def test_a_stale_sampler_means_the_loop_is_held_right_now():
    """The sampler cannot wake while the loop is stalled: old quiet samples are not a quiet loop."""
    bp.activate()
    _lags(0.0, newest_age=bp.QUIET_STALE_S + 1.0)
    bp.wait_quiet("t", max_s=0.4)
    assert bp.stats()["quiet_timeouts"] == 1


def test_one_spike_inside_the_quiet_run_holds_the_start():
    from api.services import boot_probe
    bp.activate()
    _lags(0.0)
    boot_probe.LAG_SAMPLES.append((time.monotonic(), 0.25))      # the newest wake was 250 ms late
    bp.wait_quiet("t", max_s=0.4)
    assert bp.stats()["quiet_timeouts"] == 1


def test_heavy_starts_go_one_at_a_time_quiet_run_apart(monkeypatch):
    """The +300 s cluster: timers that fire together start QUIET_RUN_S apart, not at once."""
    from api.services import boot_probe
    monkeypatch.setattr(bp, "QUIET_RUN_S", 0.4)
    bp.activate()
    _lags(0.0, span_s=1.0)
    stop = threading.Event()

    def sampler():                                               # a quiet loop, still sampling
        while not stop.is_set():
            boot_probe.LAG_SAMPLES.append((time.monotonic(), 0.0))
            time.sleep(0.05)

    feed = threading.Thread(target=sampler, daemon=True)
    feed.start()
    starts, lock = [], threading.Lock()

    def heavy():
        bp.wait_quiet("t", max_s=10)
        with lock:
            starts.append(time.monotonic())

    ts = [threading.Thread(target=heavy) for _ in range(3)]
    for t in ts:
        t.start()
    for t in ts:
        t.join(10)
    stop.set()
    feed.join(2)
    starts.sort()
    assert len(starts) == 3 and bp.stats()["quiet_timeouts"] == 0
    gaps = [b - a for a, b in zip(starts, starts[1:])]
    assert all(g >= 0.4 - 0.02 for g in gaps), gaps


def test_wait_quiet_is_a_pass_through_outside_the_window_switched_off_without_a_sampler_or_on_a_loop(monkeypatch):
    _lags(0.5)                                                   # a noisy loop throughout
    t0 = time.monotonic()
    bp.wait_quiet("inactive", max_s=3)                           # never activated (every process but web's leader)
    bp.activate(time.monotonic() - (bp.DEFAULT_WINDOW_S + 1))
    bp.wait_quiet("after the window", max_s=3)
    bp.activate(time.monotonic())                                # back inside the window (activate() keeps t0)
    assert bp.in_window()
    monkeypatch.setenv(bp.ENV_ENABLED, "0")
    bp.wait_quiet("switched off", max_s=3)
    monkeypatch.delenv(bp.ENV_ENABLED)

    async def on_the_loop():
        bp.wait_quiet("on an event loop", max_s=3)               # would hold every request: never
    import asyncio
    asyncio.run(on_the_loop())
    assert bp.in_window()                                        # the loop case ran in the window, not past it
    assert time.monotonic() - t0 < 1.0 and bp.stats()["quiet_starts"] == 0
    from api.services import boot_probe
    boot_probe.LAG_SAMPLES.clear()                               # no sampler in this process: nothing to judge by
    bp.wait_quiet("no sampler", max_s=3)
    assert time.monotonic() - t0 < 1.5 and bp.stats()["quiet_timeouts"] == 0


def test_after_quiet_waits_then_calls_through():
    bp.activate()
    _lags(0.4)
    got = bp.after_quiet("t", lambda a, b=0: a + b, max_s=0.3)(1, b=2)
    assert got == 3 and bp.stats()["quiet_timeouts"] == 1


def test_every_heavy_boot_warm_starts_through_the_quiet_gate():
    """Wiring rail (main.py's source): each heavy boot start goes through the gate, and the duplicate unpaced
    dashboard warm is gone with its unique steps in the paced chain."""
    import api.main as m
    src = inspect.getsource(m)
    for label in ('"hot-tier", 30', '"breadth-series", 15', '"research-panels"', '"rs-rankings"',
                  '"market-indicators"', '"rs-history-catchup"'):
        assert f"wait_quiet({label})" in src, label
    for call in ('_quiet("theme-index", _theme_index_prewarm)', '_quiet("deal-gate", _scr_query.warm_deal_gate)',
                 '_quiet("crypto-preload", _crypto_preload.start)',
                 '_quiet("bars-audit", _start_bars_continuous_audit)',
                 '_quiet("scan-sweep-catchup", _run_scan_sweep_catchup)'):
        assert src.count(call) == 1, call
    assert "def _warm_dashboard_caches" not in src and '"dashboard-cache-warm"' not in src
    chain = src[src.index('with readiness.gate("dashboard"):'):][:2500]
    for label in ("snapshot", "leadership", "wire-breadth", "earnings", "movers", "news", "themes"):
        assert f'_warm("{label}", ' in chain, label
