"""Lane Q (2026-12-20): the first ~60 s after every web swap answered 10-20 of the iOS app's 55 tab endpoints in over
2 s, mostly cache hits, while non-member boot warmers held the interpreter. These rails cover the four changes:
the request-waiting counter, the member hold on the warmers, pv-contract-count stopping when its timeout fires, and
bars-daily-holes running as background-lane work."""
import asyncio
import threading
import time

import pytest

from api.services import boot_pace as bp
from api.services import request_timing as rt


@pytest.fixture(autouse=True)
def _fresh(monkeypatch):
    bp._reset_for_tests()
    for env in (bp.ENV_HOLD, bp.ENV_HOLD_MIN, bp.ENV_HOLD_CAP):
        monkeypatch.delenv(env, raising=False)
    rt._waiting.update(n=0, last_done=0.0)
    yield
    bp._reset_for_tests()
    rt._waiting.update(n=0, last_done=0.0)


# ── the counter ───────────────────────────────────────────────────────────────

def _run_asgi(app, scope_type="http"):
    sent = []

    async def receive():
        return {"type": "http.request", "body": b"", "more_body": False}

    async def send(m):
        sent.append(m)
    asyncio.run(rt.RequestTimingMiddleware(app)({"type": scope_type, "path": "/x", "method": "GET"}, receive, send))
    return sent


def test_a_request_is_waiting_until_its_first_byte_and_not_while_it_streams():
    seen = {}

    async def app(scope, receive, send):
        seen["before"] = rt.requests_waiting()
        await send({"type": "http.response.start", "status": 200, "headers": []})
        seen["streaming"] = rt.requests_waiting()          # an SSE body would sit here for minutes
        await send({"type": "http.response.body", "body": b"x"})
    _run_asgi(app)
    assert seen == {"before": 1, "streaming": 0}
    assert rt.requests_waiting() == 0 and rt.seconds_since_last_answer() < 5


def test_a_request_that_raises_is_not_left_waiting():
    async def app(scope, receive, send):
        raise RuntimeError("boom")
    with pytest.raises(RuntimeError):
        _run_asgi(app)
    assert rt.requests_waiting() == 0


def test_nothing_answered_yet_reads_as_idle_forever():
    assert rt.seconds_since_last_answer() == float("inf")


# ── the hold ──────────────────────────────────────────────────────────────────

def test_switched_off_it_never_waits(monkeypatch):
    monkeypatch.setenv(bp.ENV_HOLD, "0")
    bp.activate(time.monotonic())
    rt._waiting["n"] = 3
    slept = []
    assert bp.hold_for_members("x", sleep=slept.append) == 0.0 and not slept


def test_off_by_default(monkeypatch):
    assert not bp.hold_enabled()


def test_inactive_outside_web_it_never_waits(monkeypatch):
    monkeypatch.setenv(bp.ENV_HOLD, "1")
    rt._waiting["n"] = 3
    assert bp.hold_for_members("x", sleep=lambda s: pytest.fail("held")) == 0.0


def _fake_clock(monkeypatch, start=0.0):
    clock = {"t": start}
    monkeypatch.setattr(bp.time, "monotonic", lambda: clock["t"])

    def sleep(s):
        clock["t"] += max(s, 0.25)
    return clock, sleep


def test_on_it_holds_until_min_served_and_no_member_waiting(monkeypatch):
    monkeypatch.setenv(bp.ENV_HOLD, "1")
    clock, sleep = _fake_clock(monkeypatch, 100.0)
    bp.activate(100.0)                                  # process start
    rt._waiting["n"] = 1                                 # a member is waiting

    def tick(s):
        sleep(s)
        if clock["t"] >= 180.0:                          # the member's burst ends at +80 s
            rt._waiting["n"] = 0
            if not rt._waiting["last_done"]:
                rt._waiting["last_done"] = clock["t"]
    monkeypatch.setattr(rt.time, "monotonic", lambda: clock["t"])
    held = bp.hold_for_members("x", sleep=tick)
    assert 81.0 <= held <= 84.0, held                    # past min 60 s, then idle 2 s after the burst
    assert bp.stats()["member_holds"] == 1 and bp.stats()["member_hold_caps"] == 0


def test_on_it_never_holds_past_the_cap(monkeypatch):
    monkeypatch.setenv(bp.ENV_HOLD, "1")
    clock, sleep = _fake_clock(monkeypatch, 0.0)
    bp.activate(0.0)
    rt._waiting["n"] = 5                                 # members never stop
    held = bp.hold_for_members("x", sleep=sleep)
    assert 179.0 <= held <= 180.5, held
    assert bp.stats()["member_hold_caps"] == 1


def test_on_and_already_idle_past_min_it_releases_at_once(monkeypatch):
    monkeypatch.setenv(bp.ENV_HOLD, "1")
    clock, sleep = _fake_clock(monkeypatch, 500.0)
    bp.activate(400.0)                                   # served 100 s
    monkeypatch.setattr(rt.time, "monotonic", lambda: clock["t"])
    rt._waiting.update(n=0, last_done=490.0)
    assert bp.hold_for_members("x", sleep=lambda s: pytest.fail("held")) == 0.0


def test_wait_quiet_alone_never_holds_so_member_facing_warmers_start_on_time(monkeypatch):
    """hot-tier, research-panels, rs-rankings, rs-history-catchup and market-indicators fill what members open
    first: they keep pacing but are never held. The hold is named at each non-member warmer instead."""
    calls = []
    monkeypatch.setattr(bp, "hold_for_members", lambda name="", **k: calls.append(name) or 0.0)
    bp.activate(time.monotonic())
    bp.wait_quiet("hot-tier", 0.01)
    assert calls == []


@pytest.mark.parametrize("path, name", [
    ("api/main.py", "scanner-warmer"),
    ("api/main.py", "breadth-series"),
    ("api/services/scan_period.py", "period-presets"),
    ("api/main.py", "bars-reconciliation"),
    ("api/services/scan_volume.py", "volscan-ref"),
    ("api/main.py", "ticker-search-liquidity"),
    ("api/main.py", "breadth-bars-warm"),

])
def test_each_non_member_warmer_takes_the_hold(path, name):
    import pathlib
    src = (pathlib.Path(__file__).resolve().parents[1] / path).read_text(encoding="utf-8")
    assert f'hold_for_members("{name}")' in src


@pytest.mark.parametrize("mod", ["bars_reconciliation", "breadth_symbols", "ticker_search_index"])
def test_a_warmer_bars_api_also_runs_waits_on_its_hook_and_never_imports_boot_pace(mod):
    """bars-api runs these modules too, and its watch list is pinned to what it runs: the hold reaches them as a
    hook the web lifespan fills, so bars-api keeps it unset and never loads boot_pace."""
    import importlib, inspect
    m = importlib.import_module(f"api.services.{mod}")
    assert m._before_start is None or callable(m._before_start)
    src = inspect.getsource(m)
    assert "import boot_pace" not in src and "boot_pace as" not in src
    assert src.count("_before_start()") == 1


def test_the_web_lifespan_fills_each_hook_with_the_hold():
    import pathlib
    src = (pathlib.Path(__file__).resolve().parents[1] / "api/main.py").read_text(encoding="utf-8")
    for mod, name in (("_brec", "bars-reconciliation"), ("_bsy", "breadth-bars-warm"), ("_tsx", "ticker-search-liquidity")):
        assert f'{mod}._before_start = lambda: _boot_pace.hold_for_members("{name}")' in src


# ── pv-contract-count ─────────────────────────────────────────────────────────

def test_the_active_set_count_stops_reading_when_its_timeout_fires(monkeypatch):
    import api.main as main
    from api.services import bars_sqlite
    monkeypatch.setattr(bars_sqlite, "nth_recent_trading_date", lambda *a, **k: 20261201)
    reads = {"n": 0}

    def slow_last(sym, tf):
        reads["n"] += 1
        time.sleep(0.02)
        return 20261218
    monkeypatch.setattr(bars_sqlite, "get_last_ts", slow_last)
    out = main._bounded_active_set_count(0.1)
    assert out == "unresolved(timeout)"
    time.sleep(0.15)
    n = reads["n"]
    time.sleep(0.3)
    assert reads["n"] <= n + 1, "the reading thread kept going after the timeout"


def test_a_cancelled_resolve_fails_open_and_says_so(monkeypatch):
    import api.main as main
    from api.services import bars_sqlite
    monkeypatch.setattr(bars_sqlite, "nth_recent_trading_date", lambda *a, **k: 20261201)
    monkeypatch.setattr(bars_sqlite, "get_last_ts", lambda s, tf: pytest.fail("read after cancel"))
    ev = threading.Event()
    ev.set()
    diag = {}
    out = main._resolve_active_set_for_patterns(diagnostics=diag, cancel=ev)
    assert out and diag["hygiene_skipped"] == "cancelled"


# ── bars-daily-holes in the background lane ───────────────────────────────────

def test_daily_holes_takes_a_lane_turn_per_ticker(monkeypatch):
    from contextlib import contextmanager
    from api.services import bars_daily_holes as h, bg_lane
    turns = []

    @contextmanager
    def turn(name):
        turns.append(name)
        yield
    monkeypatch.setattr(bg_lane, "turn", turn)
    monkeypatch.setattr(h, "_held", lambda sym, lo: [])
    monkeypatch.setattr("api.services.date_bar_keys.calendar_applies", lambda s: True)
    h.find([20261201, 20261202], {}, lambda s: False, pause=0, of=["AAA", "BBB"])
    assert turns == ["bars-daily-holes", "bars-daily-holes"]
    turns.clear()
    monkeypatch.setenv("BARS_DAILY_HOLES_BG_LANE", "0")
    h.find([20261201, 20261202], {}, lambda s: False, pause=0, of=["AAA", "BBB"])
    assert turns == []


def test_daily_holes_ticks_run_inside_the_lane():
    import inspect
    from api.services import bars_daily_holes as h
    import re
    src = inspect.getsource(h.start)
    for job in ("bars_daily_phantom", "bars_daily_settle"):         # one call each, and that one directly in the lane
        assert src.count(f"{job}.tick(now)") == 1
        assert re.search(rf"^( +)with _lane\(\):\s*\n\1    {job}\.tick\(now\)", src, re.M), job
