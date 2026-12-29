"""The screener nightly rebuilds EVERY row, records what it did, and says so when it falls short.

Measured on production 2026-10-15: 11,230 rows across three build dates (3,999 on the median).
`run_build` defaulted to a 4,000-row cap from when the universe was ~3,700 names, so each
nightly rebuilt the stalest third and RS rank / volume vs avg / ratings were up to three nights
old. These tests pin the three halves of the fix: the default covers every target, each run
leaves a receipt an HTTP reader can see, and a short run raises an alert instead of a log line.
"""
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo
import importlib

import pytest


def _builder(tmp_path, monkeypatch, universe):
    monkeypatch.setenv("SCREENER_DB_PATH", str(tmp_path / "s.db"))
    monkeypatch.delenv("SCREENER_SNAPSHOT_MAX_PER_RUN", raising=False)
    import api.services.screener.snapshot_db as db
    importlib.reload(db)
    import api.services.screener.snapshot_builder as b
    importlib.reload(b)
    bars = [{"t": 20260100 + i, "o": 10.0, "h": 10.5, "l": 9.5, "c": 10.0, "v": 1000}
            for i in range(60)]
    monkeypatch.setattr(b, "_load_universe", lambda: list(universe))
    monkeypatch.setattr(b, "_read_daily_bars", lambda t: bars)
    monkeypatch.setattr(b, "_read_ratings", lambda t, failures=None: {})
    monkeypatch.setattr(b, "_read_fundamentals", lambda t, price=None, failures=None: {"company": "X"})
    monkeypatch.setattr(b, "_read_rs_map", lambda: {})
    monkeypatch.setattr(b, "_read_bulk_fundamentals", lambda targets, failures=None: {})
    from api.services.screener import context_joins as cj
    for name in ("read_breadth_flags", "read_uct20", "read_index_flags", "read_etf_flags"):
        monkeypatch.setattr(cj, name, lambda targets, failures=None: {})
    return b, db


def test_the_default_cap_is_every_target_and_the_env_is_an_emergency_limit(monkeypatch):
    from api.services.screener import snapshot_builder as b
    monkeypatch.delenv("SCREENER_SNAPSHOT_MAX_PER_RUN", raising=False)
    assert b._per_run_cap() is None
    monkeypatch.setenv("SCREENER_SNAPSHOT_MAX_PER_RUN", "4000")
    assert b._per_run_cap() == 4000
    assert b._per_run_cap(800) == 800          # a caller's own cap (admin refresh) still wins


def test_a_nightly_rebuilds_every_row_and_records_a_complete_receipt(tmp_path, monkeypatch):
    b, db = _builder(tmp_path, monkeypatch, ["AAA", "BBB", "CCC"])
    stats = b.run_build()
    assert stats["targets"] == 3 and stats["built"] == 3
    last = db.last_build_run()
    assert last["targets"] == 3 and last["built"] == 3 and last["complete"] is True
    assert last["finished_at"] >= last["started_at"]
    assert db.status()["last_build"]["built"] == 3


def test_control_the_env_cap_still_limits_a_run(tmp_path, monkeypatch):
    b, db = _builder(tmp_path, monkeypatch, ["AAA", "BBB", "CCC"])
    monkeypatch.setenv("SCREENER_SNAPSHOT_MAX_PER_RUN", "2")
    stats = b.run_build()
    assert stats["targets"] == 2 and stats["built"] == 2


def test_a_receipt_short_of_its_targets_reads_incomplete(tmp_path, monkeypatch):
    _, db = _builder(tmp_path, monkeypatch, ["AAA"])
    db.record_build_run({"started_at": 1.0, "finished_at": 2.0, "targets": 10, "built": 4,
                         "skipped": 1, "errors": 0, "empty_columns": []})
    assert db.last_build_run()["complete"] is False
    assert db.last_build_run()["targets"] == 10


def test_receipts_are_trimmed_to_the_newest_few(tmp_path, monkeypatch):
    _, db = _builder(tmp_path, monkeypatch, ["AAA"])
    for i in range(db.BUILD_RUNS_KEEP + 5):
        db.record_build_run({"targets": 1, "built": 1, "skipped": 0, "errors": 0, "started_at": i})
    with db.connect() as conn:
        n = conn.execute("SELECT COUNT(*) n FROM screener_build_runs").fetchone()["n"]
    assert n == db.BUILD_RUNS_KEEP


def _christmas_eve(no_trades=202, fetched=12105, frames=None):
    """The receipt of the build of 2026-12-25 03:35 ET."""
    if frames is None:
        frames = {"2026-12-21": 12516, "2026-12-22": 12250, "2026-12-23": 12263}
    return {"targets": 11220, "built": 11219, "skipped": 1, "errors": 0, "settled_bars": {
        "session": "2026-12-24", "fetched": fetched, "current_rows": 10634,
        "catchup": {"too_far": 379, "absent": 4, "no_trades": no_trades, "frames": frames}}}


@pytest.mark.parametrize("stats,why", [
    ({"targets": 100, "built": 95, "skipped": 5, "errors": 0}, None),
    ({"targets": 100, "built": 40, "skipped": 0, "errors": 0}, "stopped after 40 of 100"),
    ({"targets": 100, "built": 90, "skipped": 0, "errors": 10}, "10 of 100 rows errored"),
    ({"skipped_reason": "a build is already in flight"}, "refused"),
    ({"crashed": "RuntimeError: boom"}, "crashed"),
    # 2026-10-16: a COMPLETE build on OLD prices -- 1,534 of 11,091 current.
    ({"targets": 100, "built": 100, "skipped": 0, "errors": 0,
      "settled_bars": {"session": "2026-10-15", "current_rows": 14}},
     "only 14 of 100 rows end on the last session"),
    ({"targets": 100, "built": 100, "skipped": 0, "errors": 0,
      "settled_bars": {"session": "2026-10-15", "current_rows": 96}}, None),
    ({"targets": 100, "built": 100, "skipped": 0, "errors": 0,
      "settled_bars": {"session": "2026-10-15", "error": "429"}}, "could not be fetched"),
    # 2026-12-25, for the half day before Christmas: 202 names had not traded, so nothing newer than their row exists.
    (_christmas_eve(), None),
    (_christmas_eve(no_trades=0), "only 10,634 of 11,219 rows end on the last session"),
    # A cut-off frame of the session lacks names that did trade: it proves nothing about them.
    (_christmas_eve(fetched=11_000), "only 10,634 of 11,219"),
    (_christmas_eve(frames={}), "only 10,634 of 11,219"),
    (_christmas_eve(frames={"2026-12-23": "429"}), "only 10,634 of 11,219"),
    # No count (an older receipt): silent, never a guess.
    ({"targets": 100, "built": 100, "skipped": 0, "errors": 0,
      "settled_bars": {"session": "2026-10-15"}}, None),
])
def test_the_shortfall_is_named(stats, why):
    import api.main as main
    out = main._nightly_shortfall(stats)
    if why is None:
        assert out is None
    else:
        assert why in out


def _nightly_job(monkeypatch):
    import api.main as main
    monkeypatch.setenv("SCREENER_SNAPSHOT_ENABLED", "1")
    monkeypatch.setattr(main, "start_screener_snapshot_warm", lambda: None)
    jobs = {}

    class _FakeScheduler:
        def add_job(self, func, **kw):
            jobs[kw.get("id")] = func

    assert main.register_screener_jobs(_FakeScheduler()) is True
    return jobs["screener_snapshot_nightly"]


def _run_nightly(monkeypatch, stats):
    """Run the REAL registered nightly job (api.main._alert_if_nightly_short is what it calls
    after the build) against a stubbed build result, and return the alerts it raised."""
    import api.main as main
    from api.services import chart_health_alerts
    from api.services.screener import distribution, snapshot_builder
    assert callable(main._alert_if_nightly_short)
    seen = []
    monkeypatch.setattr(chart_health_alerts, "emit", lambda key, sev, msg, meta=None: seen.append((key, sev, msg)) or True)
    monkeypatch.setattr(snapshot_builder, "run_build", lambda *a, **k: stats)
    monkeypatch.setattr(distribution, "distributions", lambda fresh=False: None)
    _nightly_job(monkeypatch)()
    return seen


def test_the_nightly_job_alerts_on_a_run_that_stops_short(monkeypatch):
    seen = _run_nightly(monkeypatch, {"targets": 50, "built": 10, "skipped": 0, "errors": 0, "populated": {}})
    assert len(seen) == 1
    key, sev, msg = seen[0]
    assert key.startswith("screener_nightly_short:") and sev == "warning"
    assert "10 of 50" in msg


def test_the_nightly_job_alerts_on_a_complete_build_on_old_prices(monkeypatch):
    seen = _run_nightly(monkeypatch, {
        "targets": 50, "built": 50, "skipped": 0, "errors": 0, "populated": {},
        "settled_bars": {"session": "2026-10-15", "current_rows": 7}})
    assert len(seen) == 1 and "only 7 of 50" in seen[0][2]


def test_CONTROL_a_nightly_that_reaches_every_row_alerts_nobody(monkeypatch):
    assert _run_nightly(monkeypatch, {"targets": 50, "built": 48, "skipped": 2, "errors": 0, "populated": {}}) == []


def test_a_crashing_nightly_still_alerts(monkeypatch):
    from api.services import chart_health_alerts
    from api.services.screener import snapshot_builder
    seen = []
    monkeypatch.setattr(chart_health_alerts, "emit", lambda key, sev, msg, meta=None: seen.append(msg) or True)

    def boom(*a, **k):
        raise RuntimeError("disk full")
    monkeypatch.setattr(snapshot_builder, "run_build", boom)
    _nightly_job(monkeypatch)()
    assert seen and "crashed" in seen[0] and "disk full" in seen[0]


# -- the watchdog: a nightly KILLED partway writes no receipt -------------------

def _et(y, mo, d, h, mi=0):
    return datetime(y, mo, d, h, mi, tzinfo=ZoneInfo("America/New_York"))


@pytest.mark.parametrize("started,why", [
    (None, "no build has recorded a receipt"),
    ("yesterday", "the newest finished build started Thu Oct 15 03:00 ET"),
    ("killed_window", "the newest finished build started Fri Oct 16 02:59 ET"),
    ("today", None),
])
def test_the_watchdog_names_a_nightly_that_never_finished(started, why):
    import api.main as main
    now = _et(2026, 10, 16, 6)
    ts = {None: None, "yesterday": _et(2026, 10, 15, 3).timestamp(),
          "killed_window": _et(2026, 10, 16, 2, 59).timestamp(),
          "today": _et(2026, 10, 16, 3).timestamp()}[started]
    last = None if ts is None else {"id": 7, "started_at": ts}
    assert main._nightly_missing(last, now) == why


seen_trigger: list = []


def _run_watchdog(monkeypatch, last, in_flight=False, behind=0, at=(6, 0)):
    import api.main as main
    from api.services import chart_health_alerts
    from api.services.screener import snapshot_builder, snapshot_db
    seen = []
    monkeypatch.setenv("SCREENER_SNAPSHOT_ENABLED", "1")
    monkeypatch.setattr(main, "start_screener_snapshot_warm", lambda: None)
    monkeypatch.setattr(chart_health_alerts, "emit", lambda key, sev, msg, meta=None: seen.append((key, sev, msg)) or True)
    monkeypatch.setattr(snapshot_db, "last_build_run", lambda: last)
    monkeypatch.setattr(snapshot_builder, "build_in_flight", lambda: in_flight)
    monkeypatch.setattr(snapshot_db, "count_rows_built_before", lambda cutoff: behind)
    jobs = {}

    class _FakeScheduler:
        def add_job(self, func, **kw):
            jobs[kw.get("id")] = (func, kw)

    assert main.register_screener_jobs(_FakeScheduler()) is True
    func, kw = jobs["screener_nightly_watchdog"]
    assert kw.get("misfire_grace_time", 0) >= 3600 and kw.get("coalesce") is True
    func(datetime.now(ZoneInfo("America/New_York")).replace(hour=at[0], minute=at[1]))
    seen_trigger.append(kw["trigger"])
    return seen


def test_the_registered_watchdog_alerts_when_no_build_finished_today(monkeypatch):
    seen = _run_watchdog(monkeypatch, {"id": 1, "started_at": 1.0}, in_flight=True)
    assert len(seen) == 1
    key, sev, msg = seen[0]
    assert key.startswith("screener_nightly_missing:") and sev == "warning"
    assert "has not finished" in msg and "still running" in msg


def test_the_last_call_before_the_open_pages(monkeypatch):
    """Only a critical reaches Discord (`_should_page_discord`), so the 06:00 warning alone told nobody."""
    seen = _run_watchdog(monkeypatch, {"id": 1, "started_at": 1.0}, at=(9, 25))
    assert len(seen) == 1
    key, sev, msg = seen[0]
    assert key.startswith("screener_nightly_missing:") and sev == "critical" and "by 09:25 ET" in msg


def test_the_watchdog_fires_at_0600_and_again_after_the_resume_window_closes(monkeypatch):
    import api.main as main
    assert main.SNAPSHOT_RESUME_END_ET < main.NIGHTLY_LAST_CALL_ET < (9, 30)
    _run_watchdog(monkeypatch, {"id": 1, "started_at": 1.0})
    et, fires = ZoneInfo("America/New_York"), []
    now = datetime(2026, 12, 23, 3, 0, tzinfo=et)                     # a Wednesday
    for _ in range(3):
        now = seen_trigger[-1].get_next_fire_time(None, now)
        fires.append((now.day, now.hour, now.minute))
        now += timedelta(minutes=1)
    assert fires == [(23, 6, 0), (23, 9, 25), (24, 6, 0)]


def test_CONTROL_the_watchdog_is_quiet_after_a_build_that_started_today(monkeypatch):
    # Today's 03:00 ET exactly, so the answer does not depend on the hour the suite runs.
    today_3 = datetime.now(ZoneInfo("America/New_York")).replace(hour=3, minute=0, second=0, microsecond=0)
    for at in ((6, 0), (9, 25)):
        assert _run_watchdog(monkeypatch, {"id": 2, "started_at": today_3.timestamp()}, at=at) == []


def test_the_receipt_keeps_the_rs_step_timing(tmp_path, monkeypatch):
    # UCT RS Phase 2a, unit U3: the cost of arming RS_V2_ENABLED is on the receipt.
    _, db = _builder(tmp_path, monkeypatch, ["AAA"])
    timing = {"enabled": True, "rows": 3600, "ms": 612000.0, "ms_per_row": 170.0}
    db.record_build_run({"targets": 1, "built": 1, "skipped": 0, "errors": 0, "bars_rs": timing})
    assert db.last_build_run()["bars_rs"] == timing
    # a dark pod's receipt says the step was off, with zero rows
    dark = {"enabled": False, "rows": 0, "ms": 0.0, "ms_per_row": None}
    db.record_build_run({"targets": 1, "built": 1, "skipped": 0, "errors": 0, "bars_rs": dark})
    assert db.last_build_run()["bars_rs"] == dark
    # control: a build that reported nothing stores nothing
    db.record_build_run({"targets": 1, "built": 1, "skipped": 0, "errors": 0})
    assert db.last_build_run()["bars_rs"] is None


def test_a_receipts_table_from_before_the_rs_column_gains_it_and_keeps_its_rows(tmp_path, monkeypatch):
    _, db = _builder(tmp_path, monkeypatch, ["AAA"])
    with db.connect() as conn:
        conn.execute("DROP TABLE IF EXISTS screener_build_runs")
        conn.execute("CREATE TABLE screener_build_runs (id INTEGER PRIMARY KEY AUTOINCREMENT, "
                     "started_at REAL, finished_at REAL, targets INTEGER, built INTEGER, "
                     "skipped INTEGER, errors INTEGER, empty_columns TEXT, settled_bars TEXT)")
        conn.execute("INSERT INTO screener_build_runs (targets, built, skipped, errors) VALUES (5, 5, 0, 0)")
        conn.commit()
    assert db.last_build_run()["bars_rs"] is None and db.last_build_run()["targets"] == 5
    db.record_build_run({"targets": 2, "built": 2, "skipped": 0, "errors": 0, "bars_rs": {"rows": 2, "ms": 4.0}})
    assert db.last_build_run()["bars_rs"] == {"rows": 2, "ms": 4.0}
    with db.connect() as conn:
        assert conn.execute("SELECT COUNT(*) n FROM screener_build_runs").fetchone()["n"] == 2


def test_the_nightly_job_takes_tonights_list_first(monkeypatch):
    """Anthropic, the most traded stock of 2026-12-28, had no row: nothing had renewed the list since the autumn."""
    from api.services.screener import screener_universe, snapshot_builder
    order = []
    stats = {"targets": 50, "built": 50, "skipped": 0, "errors": 0, "populated": {}}
    monkeypatch.setattr(screener_universe, "renew", lambda: order.append("list") or {"renewed": True, "final": 50, "new": 1})
    assert _run_nightly(monkeypatch, stats) == []
    monkeypatch.setattr(snapshot_builder, "run_build", lambda *a, **k: order.append("build") or stats)
    order.clear()
    _nightly_job(monkeypatch)()
    assert order == ["list", "build"]
