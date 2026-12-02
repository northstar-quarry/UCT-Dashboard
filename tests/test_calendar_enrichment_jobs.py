"""The calendar's enrichment re-warm runs in web's jobs process, and its payloads reach the leader (2026-12-01).

Measured 2026-12-01 on web's leader: ~23 of 25 thread-dump samples sat in the enrichment re-warm
(`calendar._build_enrichment_for_date` -> `_one` -> the providers' response cache), every 240 s, sharing a GIL with
every member request. It can run in the non-serving jobs process (jobs_split) only if:
  * what it computes reaches the leader's request path: every payload is persisted per date on the volume and a
    memory miss reads it there before building (the leader serves a payload it never built, with every provider
    set to raise);
  * what it needs reaches it without a vendor call: the jobs process reads the days of the week the LEADER built and
    persisted, and never builds a week itself;
  * the leader steps aside per cycle while the jobs process has it, and takes it back on a hand-back.
Unmoved, nothing is read from or written to the volume (byte-identical to before).
"""
from __future__ import annotations

import os
import subprocess
import sys
from datetime import date, timedelta

import pytest

from api.routers import calendar as cal
from api.services import calendar_enrichment_store as store
from api.services import calendar_enrichment_warm as warm
from api.services import jobs_split as js
from api.services.cache import cache

NAME = warm.JOB_NAME


def _forget_everything_in_memory():
    """What another process sees: nothing in this process's memory, only the volume."""
    for k in cache.keys_with_prefix("calendar_enrichment_"):
        cache.invalidate(k)
    for k in list(cache.keys_with_prefix("calendar_week_")) + ["calendar_weekly"]:
        cache.invalidate(k)
    for d in _current_week():
        cal._ENRICH_STALE.forget(d.isoformat())


def _current_week():
    return cal._week_dates()


@pytest.fixture
def volume(tmp_path, monkeypatch):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.delenv(js.ENV_ON, raising=False)
    monkeypatch.delenv(js.ENV_MOVED, raising=False)
    monkeypatch.setattr(js, "in_jobs_process", False)
    js._release_for_tests()
    _forget_everything_in_memory()
    yield tmp_path
    _forget_everything_in_memory()
    js._release_for_tests()


@pytest.fixture
def moved(volume, monkeypatch):
    monkeypatch.setenv(js.ENV_ON, "1")
    monkeypatch.setenv(js.ENV_MOVED, NAME)
    return volume


class _Boom(RuntimeError):
    pass


def _raise(*_a, **_k):
    raise _Boom("a provider was called")


def _every_provider_raises(monkeypatch):
    from api.services import earnings_enrichment, earnings_estimates, engine, implied_move
    monkeypatch.setattr(earnings_enrichment, "get_implied_move", _raise)
    monkeypatch.setattr(earnings_enrichment, "get_historical_earnings_moves", _raise)
    monkeypatch.setattr(earnings_estimates, "get_earnings_intel", _raise)
    monkeypatch.setattr(engine, "_fetch_quarterly_history", _raise)
    monkeypatch.setattr(implied_move, "get_expected_move", _raise)
    monkeypatch.setattr(cal, "_days_for_date", _raise)
    monkeypatch.setattr(cal, "_get_or_build_range_week", _raise)
    monkeypatch.setattr(cal, "_build_range_week", _raise)
    monkeypatch.setattr(cal, "_build_current_week", _raise)


PAYLOAD = {"AAA": {"expected_move": {"pct": 6.2, "dollar": 3.1}, "expected_move_outcome": None,
                   "beat_history": [], "hist_stats": None, "history_unresolved": False,
                   "next_report_fiscal": None}}


# ── the leader serves what the jobs process computed ────────────────────────────────────────────────────────────
def test_moved_the_leader_serves_a_disk_payload_it_never_built(moved, monkeypatch):
    """⭐ THE PROOF THE MOVE NEEDS: the leader's request path answers from the volume, no provider reached."""
    ds = _current_week()[-1].isoformat()
    assert store.put_enrichment(ds, PAYLOAD, 300)
    _every_provider_raises(monkeypatch)
    assert cal.get_enrichment_batch(dates=ds) == {ds: PAYLOAD}
    assert cal.get_enrichment(date_str=ds) == PAYLOAD
    assert cache.get(f"calendar_enrichment_{ds}") == PAYLOAD, "held in memory for what is left of its TTL"


def test_unmoved_the_leader_never_reads_the_volume(volume, monkeypatch):
    """Control: the same file, the task not moved: the leader builds as before (and here reaches a provider)."""
    ds = _current_week()[-1].isoformat()
    os.environ[js.ENV_ON] = "1"
    os.environ[js.ENV_MOVED] = NAME
    try:
        assert store.put_enrichment(ds, PAYLOAD, 300)
    finally:
        del os.environ[js.ENV_ON], os.environ[js.ENV_MOVED]
    _every_provider_raises(monkeypatch)
    with pytest.raises(_Boom):
        cal.get_enrichment_batch(dates=ds)


def test_an_expired_disk_payload_is_never_fresh(moved, monkeypatch):
    ds = _current_week()[-1].isoformat()
    store.put_enrichment(ds, PAYLOAD, 300)
    real = store.time.time
    monkeypatch.setattr(store.time, "time", lambda: real() + 301)
    assert store.get_enrichment(ds) is None
    assert cal._enrichment_cached(ds) is None
    got = store.get_enrichment(ds, stale_s=60)
    assert got is not None and got[1] < 0, "inside the stale bound it is returned, marked expired"


def test_moved_the_leader_serves_a_stale_disk_payload_and_never_builds_behind_it(moved, monkeypatch):
    """Between the payload's expiry and the jobs process's next refresh, the leader serves the persisted payload
    (within the serve-stale bound) and builds nothing: a build here, even in the background, is the GIL work the
    move exists to take off the leader."""
    ds = _current_week()[-1].isoformat()
    store.put_enrichment(ds, PAYLOAD, 300)
    real = store.time.time
    monkeypatch.setattr(store.time, "time", lambda: real() + 301)
    _every_provider_raises(monkeypatch)
    kicked = []
    monkeypatch.setattr(cal._ENRICH_STALE, "_kick", lambda *a, **k: kicked.append(a))
    assert cal.get_enrichment_batch(dates=ds) == {ds: PAYLOAD}
    assert kicked == []
    monkeypatch.setattr(store.time, "time", lambda: real() + 300 + cal._ENRICH_STALE_MAX_AGE + 1)
    with pytest.raises(_Boom):                                  # past the bound: the cold fallback builds here
        cal.get_enrichment_batch(dates=ds)


def test_after_a_hand_back_the_leader_builds_again(moved, monkeypatch):
    """Handed back, the leader is the producer: an expired payload is rebuilt here (the ordinary serve path)."""
    ds = _current_week()[-1].isoformat()
    store.put_enrichment(ds, PAYLOAD, 300)
    real = store.time.time
    monkeypatch.setattr(store.time, "time", lambda: real() + 301)
    js._touch(js.handback_path(), "test\n")
    _every_provider_raises(monkeypatch)
    with pytest.raises(_Boom):
        cal.get_enrichment_batch(dates=ds)


def test_a_torn_or_foreign_file_is_a_miss_never_a_raise(moved):
    ds = _current_week()[-1].isoformat()
    store.put_enrichment(ds, PAYLOAD, 300)
    path = os.path.join(str(moved), "calendar_enrichment", f"{ds}.json")
    with open(path, "w", encoding="utf-8") as fh:
        fh.write('{"date": "1999-01-01", "expires": 9e18, "payload": {"X": {}}}')
    assert store.get_enrichment(ds) is None
    with open(path, "w", encoding="utf-8") as fh:
        fh.write('{"date": ')
    assert store.get_enrichment(ds) is None
    assert store.get_week_days("not-a-day") is None


def test_the_volume_copy_is_bounded(moved, monkeypatch):
    monkeypatch.setattr(store, "MAX_DATES", 3)
    base = date(2026, 11, 1)
    for i in range(6):
        store.put_enrichment((base + timedelta(days=i)).isoformat(), PAYLOAD, 300)
    names = sorted(os.listdir(os.path.join(str(moved), "calendar_enrichment")))
    names = [n for n in names if n.endswith(".json")]
    assert len(names) == 3 and names[-1] == (base + timedelta(days=5)).isoformat() + ".json"
    assert not [n for n in os.listdir(os.path.join(str(moved), "calendar_enrichment")) if n.endswith(".tmp")]


# ── the jobs process: reads the leader's week, never builds one ────────────────────────────────────────────────
def _stub_providers(monkeypatch, calls):
    from api.services import earnings_enrichment, earnings_estimates, engine
    monkeypatch.delenv("IMPLIED_ENRICHMENT_CUTOVER", raising=False)

    def move(sym, earnings_date=None, timing=None):
        calls.append(("move", sym))
        return {"pct": 5.0, "dollar": 1.0}

    def intel(sym):
        calls.append(("intel", sym))
        return {"beat_history": [{"q": "Q3"}], "next_report_fiscal": None, "history_answered": True}

    monkeypatch.setattr(earnings_enrichment, "get_implied_move", move)
    monkeypatch.setattr(earnings_enrichment, "get_historical_earnings_moves", lambda s, q: None)
    monkeypatch.setattr(earnings_estimates, "get_earnings_intel", intel)
    monkeypatch.setattr(engine, "_fetch_quarterly_history", lambda s: [])


def _no_week_builds(monkeypatch, built):
    def _rec(name):
        def f(*a, **k):
            built.append(name)
            raise _Boom(f"{name} built a week in the jobs process")
        return f
    monkeypatch.setattr(cal, "_get_or_build_range_week", _rec("_get_or_build_range_week"))
    monkeypatch.setattr(cal, "_build_range_week", _rec("_build_range_week"))
    monkeypatch.setattr(cal, "_build_current_week", _rec("_build_current_week"))
    monkeypatch.setattr(cal, "_build_live", _rec("_build_live"))


def test_the_jobs_cycle_reads_the_leader_s_week_from_disk_and_makes_no_week_vendor_call(moved, monkeypatch):
    """⭐ End to end: the leader persists its week; the jobs process enriches it without building any week; the
    leader then serves that enrichment with every provider raising."""
    week = _current_week()
    ds = week[-1].isoformat()
    day = {"bmo": [{"sym": "AAA"}], "amc": [{"sym": "BBB"}], "tbd": []}
    cal._persist_week(week[0], {"days": {ds: day}})              # what the leader's week build writes
    assert store.get_week_days(week[0].isoformat()) == {ds: day}

    monkeypatch.setattr(js, "in_jobs_process", True)
    calls, built = [], []
    _stub_providers(monkeypatch, calls)
    _no_week_builds(monkeypatch, built)
    assert warm.run_cycle() is True
    assert built == [], built
    assert ("intel", "AAA") in calls and ("intel", "BBB") in calls
    got = store.get_enrichment(ds)
    assert got is not None and set(got[0]) == {"AAA", "BBB"}

    # the leader: another process, nothing in memory, every provider raising
    monkeypatch.setattr(js, "in_jobs_process", False)
    _forget_everything_in_memory()
    _every_provider_raises(monkeypatch)
    out = cal.get_enrichment_batch(dates=ds)
    assert set(out[ds]) == {"AAA", "BBB"}


def test_in_the_jobs_process_a_missing_or_stale_week_is_none_never_a_build(moved, monkeypatch):
    week = _current_week()
    monkeypatch.setattr(js, "in_jobs_process", True)
    built = []
    _no_week_builds(monkeypatch, built)
    ds = week[-1].isoformat()
    assert cal._days_for_date(ds) is None                       # nothing persisted
    cal._persist_week(week[0], {"days": {ds: {"bmo": [{"sym": "AAA"}]}}})
    real = store.time.time
    monkeypatch.setattr(store.time, "time", lambda: real() + store.WEEK_MAX_AGE_S + 1)
    assert cal._days_for_date(ds) is None                       # too old
    nxt = (week[0] + timedelta(weeks=1)).isoformat()
    assert cal._days_for_date(nxt) is None                      # a range week: never built here
    assert built == []


def test_unmoved_the_leader_writes_nothing_to_the_volume(volume, monkeypatch):
    week = _current_week()
    cal._persist_week(week[0], {"days": {week[0].isoformat(): {"bmo": [{"sym": "AAA"}]}}})
    assert not os.path.exists(os.path.join(str(volume), "calendar_enrichment"))


def test_the_leader_persists_every_week_it_builds(moved, monkeypatch):
    """The two week writers both persist (the current week and a range week)."""
    import inspect
    assert "_persist_week(week_dates[0], result)" in inspect.getsource(cal._build_current_week)
    assert inspect.getsource(cal._get_or_build_range_week).count("_persist_week(monday, payload)") == 2
    monday = _current_week()[0] + timedelta(weeks=1)
    monkeypatch.setattr(cal, "_build_range_week",
                        lambda m: {"days": {m.isoformat(): {"bmo": [{"sym": "ZZZ"}]}}, "source": "range"})
    cache.invalidate(f"calendar_week_{monday.isoformat()}")
    cal._get_or_build_range_week(monday)
    assert store.get_week_days(monday.isoformat()) == {monday.isoformat(): {"bmo": [{"sym": "ZZZ"}]}}


# ── who runs it ───────────────────────────────────────────────────────────────────────────────────────────────
def test_the_leader_steps_aside_per_cycle_and_takes_it_back_on_a_hand_back(moved, monkeypatch):
    ran = []
    monkeypatch.setattr(warm, "run_cycle", lambda: ran.append(1) or True)
    assert warm.leader_cycle() is False and ran == []
    js._touch(js.handback_path(), "test\n")
    assert warm.leader_cycle() is True and ran == [1]


def test_unmoved_the_leader_runs_every_cycle(volume, monkeypatch):
    ran = []
    monkeypatch.setattr(warm, "run_cycle", lambda: ran.append(1) or True)
    assert warm.leader_cycle() is True and ran == [1]


def test_two_cycles_never_run_at_once(volume):
    assert warm._cycle_lock.acquire(blocking=False)
    try:
        assert warm.run_cycle() is False
    finally:
        warm._cycle_lock.release()


def test_moved_the_leader_keeps_the_neighbour_weeks_built(moved, monkeypatch):
    touched = []
    monkeypatch.setattr(cal, "_get_or_build_range_week", lambda m: touched.append(m))
    assert cal.rewarm_neighbour_weeks() == 4
    cur = cal._current_week_monday(cal._today_et())
    assert touched == [cur + timedelta(weeks=o) for o in warm.NEIGHBOUR_OFFSETS]


def test_unmoved_or_in_the_jobs_process_no_neighbour_week_is_touched(volume, monkeypatch):
    touched = []
    monkeypatch.setattr(cal, "_get_or_build_range_week", lambda m: touched.append(m))
    assert cal.rewarm_neighbour_weeks() == 0
    os.environ[js.ENV_ON] = "1"
    os.environ[js.ENV_MOVED] = NAME
    try:
        monkeypatch.setattr(js, "in_jobs_process", True)
        assert cal.rewarm_neighbour_weeks() == 0
    finally:
        del os.environ[js.ENV_ON], os.environ[js.ENV_MOVED]
    assert touched == []


def test_it_is_movable_and_wired():
    assert js.MOVABLE[NAME][0] == "api.services.calendar_enrichment_warm:start_in_jobs"
    import inspect
    import api.main as main
    src = inspect.getsource(main)
    assert "_js.on_handback(_js_cew.JOB_NAME, _js_cew.start_after_handback)" in src
    assert "calendar_enrichment_warm.start_on_leader(delay_seconds)" in \
        inspect.getsource(main._start_calendar_enrichment_warm_background)


def test_the_jobs_cycle_s_import_closure_is_clean():
    """The cycle imports the calendar router lazily; its closure must not reach the app or a vendor socket."""
    code = ("import sys; sys.path.insert(0, %r); import api.jobs_main; " % os.getcwd()
            + "import api.services.calendar_enrichment_warm, api.routers.calendar, api.services.earnings_enrichment, "
              "api.services.earnings_estimates, api.services.implied_move, api.services.engine; "
              "bad = [m for m in ('api.main', 'api.massive_stream', 'api.services.bar_stream', "
              "'api.services.realtime_stream', 'api.services.ingest_runtime', 'api.services.live_chain_stream') "
              "if m in sys.modules]; print(bad)")
    out = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=180)
    assert out.stdout.strip().splitlines()[-1] == "[]", (out.stdout, out.stderr)
