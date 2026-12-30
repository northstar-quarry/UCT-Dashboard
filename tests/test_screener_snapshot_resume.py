"""A nightly a restart killed is finished before the open, built only through the last
completed session, and the watchdog reads the rows instead of trusting a receipt.

Measured on production 2026-11-11: web was redeployed 11 times between 02:52 and 08:50 ET,
the 03:00 nightly died about 2,000 rows in, and nothing re-ran it. 9,230 of 11,230 rows had
bars ending Nov 6 or Nov 9, and MINV3.1 existed on only the 2,000 fresh rows, so the
Anticipation screen silently ignored 82% of the market. The last complete build was Nov 6.
"""
import importlib
from datetime import date, datetime
from zoneinfo import ZoneInfo

import pytest

ET = ZoneInfo("America/New_York")


def _et(h, mi=0, d=11):
    return datetime(2026, 11, d, h, mi, tzinfo=ET)


# -- the plan: when, and how much -------------------------------------------------

@pytest.mark.parametrize("now,behind,in_flight,expect", [
    (_et(3, 9), 9000, False, (None, "outside the resume window")),     # the nightly's own slot
    (_et(9, 20), 9000, False, (None, "outside the resume window")),    # ten minutes before the open
    (_et(10, 0), 9000, False, (None, "outside the resume window")),    # the session: the live tier owns the lock
    (_et(5, 0), 9000, True, (None, "a build is already running")),
    (_et(5, 0), None, False, (None, "the rows behind could not be counted")),
    (_et(5, 0), 49, False, (None, "every row is current")),
    (_et(9, 19).replace(second=40), 9000, False, (None, "too close to the open to finish a run")),  # 40 rows of room
])
def test_the_plan_refuses_outside_its_window_and_says_why(now, behind, in_flight, expect):
    import api.main as main
    assert main._snapshot_resume_plan(now, behind, in_flight, 120) == expect


def test_a_run_is_sized_to_finish_before_the_window_closes():
    import api.main as main
    # 09:00 ET leaves 20 minutes: 20 x 120 = 2,400 rows, not the 9,230 behind.
    assert main._snapshot_resume_plan(_et(9, 0), 9230, False, 120) == (2400, None)
    # Early in the window the whole remainder fits.
    assert main._snapshot_resume_plan(_et(3, 10), 9230, False, 120) == (9230, None)


def test_a_run_has_a_place_for_every_symbol_the_builder_takes_first():
    import api.main as main
    # The builder takes a symbol that has no row before any row: each needs a place beside the rows behind.
    assert main._snapshot_resume_plan(_et(3, 10), 8019, False, 120, never_built=1) == (8020, None)
    assert main._snapshot_resume_plan(_et(9, 0), 9230, False, 120, never_built=1) == (2400, None)   # the window still rules
    # ... and they start no run of their own: the nightly tries them every night.
    assert main._snapshot_resume_plan(_et(5, 0), 0, False, 120, never_built=400) == (None, "every row is current")


def test_the_rate_is_read_per_call_and_a_bad_value_falls_back(monkeypatch):
    import api.main as main
    monkeypatch.delenv("SCREENER_SNAPSHOT_RESUME_ROWS_PER_MIN", raising=False)
    assert main._snapshot_resume_rate() == 120
    monkeypatch.setenv("SCREENER_SNAPSHOT_RESUME_ROWS_PER_MIN", "200")
    assert main._snapshot_resume_rate() == 200
    monkeypatch.setenv("SCREENER_SNAPSHOT_RESUME_ROWS_PER_MIN", "fast")
    assert main._snapshot_resume_rate() == 120


# -- the job ------------------------------------------------------------------------

def _freeze(monkeypatch, when):
    import api.main as main

    class _Clock(datetime):
        @classmethod
        def now(cls, tz=None):
            return when.astimezone(tz) if tz else when

    monkeypatch.setattr(main, "datetime", _Clock)


def _job(monkeypatch, when, behind_seq, settled=date(2026, 11, 10), result=None, table=None, never=0, listed=None):
    import api.main as main
    from api.services.screener import snapshot_builder, snapshot_db
    calls = []
    behind = list(behind_seq)
    _freeze(monkeypatch, when)
    monkeypatch.delenv("SCREENER_SNAPSHOT_RESUME_ENABLED", raising=False)
    # `table` = (rows on the session, all rows); None = the table cannot be read.
    monkeypatch.setattr(snapshot_db, "count_rows_on_session", lambda ymd: table)
    monkeypatch.setattr(snapshot_db, "count_rows_built_before",
                        lambda cutoff: behind.pop(0) if len(behind) > 1 else behind[0])
    monkeypatch.setattr(snapshot_builder, "build_in_flight", lambda: False)
    monkeypatch.setattr(snapshot_builder, "never_built_count", lambda: never)
    monkeypatch.setattr(snapshot_builder, "settled_session", lambda now=None: settled)
    monkeypatch.setattr(snapshot_builder, "run_build",
                        lambda max_tickers=None, through_ymd=None:
                        calls.append((max_tickers, through_ymd)) or
                        (result or {"built": max_tickers, "skipped": 0, "errors": 0}))
    from api.services.screener import distribution, screener_universe, volume_curve
    post = []
    if listed is not None:
        monkeypatch.setattr(screener_universe, "renew", lambda: post.append("list") or listed())
    monkeypatch.setattr(distribution, "distributions", lambda fresh=False: post.append("dist" if fresh else "last night's dist"))
    monkeypatch.setattr(volume_curve, "nightly_job", lambda: post.append("curve") or {})
    monkeypatch.setattr(main, "_record_screen_membership", lambda source: post.append(f"membership:{source}"))
    monkeypatch.setattr(main, "_archive_screener_history", lambda source: post.append(f"archive:{source}"))
    main._run_snapshot_resume()
    return calls, post


def test_the_job_finishes_a_killed_nightly_through_the_last_completed_session(monkeypatch):
    calls, post = _job(monkeypatch, _et(5, 0), [9230, 0])
    assert calls == [(9230, 20261110)]
    # caught up: the nightly's after-steps run once -- INCLUDING membership and the history
    # archive, which a killed nightly never reached (12-02: the archive had never written a session)
    assert post == ["dist", "curve", "membership:resume", "archive:resume"]


def test_the_job_brings_what_was_listed_since(monkeypatch):
    """The nightly died before it had this night's list: the job renews it first, and then makes room for the new names."""
    from api.services.screener import snapshot_builder

    def listed():
        monkeypatch.setattr(snapshot_builder, "never_built_count", lambda: 805)
        return {"renewed": True}
    calls, post = _job(monkeypatch, _et(5, 0), [9230, 0], never=1, listed=listed)
    assert calls == [(10035, 20261110)] and post[0] == "list"
    # tonight's list is there already
    calls, post = _job(monkeypatch, _et(5, 0), [9230, 0], never=1, listed=lambda: {"renewed": False})
    assert calls == [(9231, 20261110)] and post[0] == "list"
    # nothing to do: the vendor is not asked
    assert _job(monkeypatch, _et(5, 0), [3], listed=lambda: {"renewed": True}) == ([], [])


def test_a_partial_run_does_not_run_the_after_steps(monkeypatch):
    calls, post = _job(monkeypatch, _et(9, 0), [9230, 6830])
    assert calls == [(2400, 20261110)]
    assert post == []


def test_a_refused_run_does_not_archive(monkeypatch):
    # The builder refused (another build holds the lock): the rows are not this run's, so
    # neither membership nor the archive may read them as a complete build.
    calls, post = _job(monkeypatch, _et(5, 0), [9230, 0], result={"skipped_reason": "in flight"})
    assert calls == [(9230, 20261110)]
    assert post == []


def test_a_catch_up_on_old_prices_runs_the_cheap_steps_but_not_membership_or_the_archive(monkeypatch):
    # Every row touched, but the settled bars could not be fetched: the rows hold the previous
    # session's prices. Archiving them would overwrite that session's file as "nightly".
    calls, post = _job(monkeypatch, _et(5, 0), [9230, 0],
                       result={"built": 9230, "skipped": 0, "errors": 0, "targets": 9230,
                               "settled_bars": {"session": 20261110, "error": "timeout"}})
    assert calls == [(9230, 20261110)]
    assert post == ["dist", "curve"]


def test_a_catch_up_with_most_rows_on_an_older_session_does_not_archive(monkeypatch):
    calls, post = _job(monkeypatch, _et(5, 0), [9230, 0],
                       result={"built": 9230, "skipped": 0, "errors": 0, "targets": 9230,
                               "settled_bars": {"session": 20261110, "current_rows": 1500}})
    assert post == ["dist", "curve"]


def test_CONTROL_a_catch_up_on_current_prices_archives(monkeypatch):
    calls, post = _job(monkeypatch, _et(5, 0), [9230, 0],
                       result={"built": 9230, "skipped": 0, "errors": 0, "targets": 9230,
                               "settled_bars": {"session": 20261110, "current_rows": 9200}})
    assert post == ["dist", "curve", "membership:resume", "archive:resume"]


# 12-08: deploys killed the 03:00 build twice; the last resume pass built 7,018 rows of which
# 6,638 were current (94.6%) -- the ~380 always-stale names all land in the last pass -- while
# the TABLE had 10,765 of 11,219 current (96%). The pass's share skipped a good archive.
_DEC8_PASS = {"built": 7018, "skipped": 1, "errors": 1, "targets": 7019,
              "settled_bars": {"session": 20261207, "current_rows": 6638}}


def test_a_catch_up_is_judged_on_the_whole_tables_freshness_not_the_last_pass(monkeypatch):
    calls, post = _job(monkeypatch, _et(5, 0), [7019, 1], settled=date(2026, 12, 7),
                       result=_DEC8_PASS, table=(10765, 11219))
    assert calls == [(7019, 20261207)]
    assert post == ["dist", "curve", "membership:resume", "archive:resume"]


def test_CONTROL_the_last_pass_alone_would_have_skipped_the_archive(monkeypatch):
    # Without a readable table the pass's own numbers stand -- the 12-08 behaviour.
    calls, post = _job(monkeypatch, _et(5, 0), [7019, 1], settled=date(2026, 12, 7),
                       result=_DEC8_PASS, table=None)
    assert post == ["dist", "curve"]


def test_a_table_on_old_prices_still_does_not_archive(monkeypatch):
    calls, post = _job(monkeypatch, _et(5, 0), [7019, 1], settled=date(2026, 12, 7),
                       result={**_DEC8_PASS, "settled_bars": {"session": 20261207, "current_rows": 7000}},
                       table=(5000, 11219))
    assert post == ["dist", "curve"]


def test_the_table_never_overrides_a_failed_settled_fetch(monkeypatch):
    calls, post = _job(monkeypatch, _et(5, 0), [7019, 1], settled=date(2026, 12, 7),
                       result={**_DEC8_PASS, "settled_bars": {"session": 20261207, "error": "timeout"}},
                       table=(11000, 11219))
    assert post == ["dist", "curve"]


def test_rows_on_a_session_are_counted_over_the_whole_table(tmp_path, monkeypatch):
    bars = [{"t": 20260100 + i, "o": 10.0, "h": 10.5, "l": 9.5, "c": 10.0, "v": 1000}
            for i in range(60)]
    b, db = _builder(tmp_path, monkeypatch, ["AAA", "BBB", "CCC"], bars)
    b.run_build()
    with db.connect() as conn:
        conn.execute("UPDATE screener_rows SET bars_asof = '20260150' WHERE ticker = 'CCC'")
        conn.commit()
    assert db.count_rows_on_session(20260159) == (2, 3)
    assert db.count_rows_on_session(20260150) == (1, 3)


def test_the_archive_runs_in_its_own_process_and_honours_its_switch(monkeypatch):
    import subprocess
    import api.main as main
    ran = []

    class _Done:
        returncode = 0
        stdout = '{"archived": 11000, "session": 20261201}'
    monkeypatch.setattr(subprocess, "run", lambda cmd, **kw: ran.append(cmd) or _Done())
    monkeypatch.delenv("SCREENER_HISTORY_ARCHIVE_ENABLED", raising=False)
    main._archive_screener_history("resume")
    assert len(ran) == 1
    assert ran[0][-3:] == ["-m", "api.services.screener.asof_archive", "--tonight"]
    monkeypatch.setenv("SCREENER_HISTORY_ARCHIVE_ENABLED", "0")
    main._archive_screener_history("resume")
    assert len(ran) == 1


# -- a night whose build was complete and whose last steps a restart took ------------

def _missed(monkeypatch, when=_et(23, 0), behind=0, table=(20261110, 10831, 11220), nights=(), in_flight=False, r2=True):
    """A server that has just started. Answers a tick: the after-steps it ran."""
    import api.main as main
    from api.services.screener import asof_archive, snapshot_builder, snapshot_db
    _freeze(monkeypatch, when)
    monkeypatch.delenv("SCREENER_SNAPSHOT_RESUME_ENABLED", raising=False)
    monkeypatch.setattr(main, "_NIGHTS_LOOKED_FOR", {})
    monkeypatch.setattr(snapshot_db, "count_rows_built_before", lambda cutoff: behind)
    monkeypatch.setattr(snapshot_db, "session_of_the_table", lambda: table)
    monkeypatch.setattr(snapshot_builder, "build_in_flight", lambda: in_flight)
    monkeypatch.setattr(snapshot_builder, "never_built_count", lambda: 0)
    monkeypatch.setattr(snapshot_builder, "run_build", lambda **kw: pytest.fail("built"))
    monkeypatch.setattr(asof_archive, "_r2_configured", lambda: r2)
    reads = []

    def index(source, strict=False, **kw):
        assert source == "nightly" and strict
        reads.append(source)
        if isinstance(nights, Exception):
            raise nights
        return {str(n): {} for n in nights}
    monkeypatch.setattr(asof_archive, "read_index", index)
    post = []
    monkeypatch.setattr(main, "_record_screen_membership", lambda source: post.append(f"membership:{source}"))
    monkeypatch.setattr(main, "_archive_screener_history", lambda source: post.append(f"archive:{source}"))

    def tick():
        post.clear()
        main._run_snapshot_resume()
        return list(post)
    return tick, reads


def test_a_night_that_is_not_in_the_archive_is_kept_after_the_restart(monkeypatch):
    """12-29: the build done at 08:41:44 UTC, the server replaced within the minute, and 12-28 was in no archive."""
    for when, behind in ((_et(4, 0), 0), (_et(23, 0), 11220), (_et(2, 0), 11220)):       # before 03:00 every row counts as behind
        tick, _reads = _missed(monkeypatch, when=when, behind=behind, nights=(20261107,))
        assert tick() == ["membership:missed night", "archive:missed night"], when


def test_a_night_in_the_archive_is_asked_for_once(monkeypatch):
    tick, reads = _missed(monkeypatch, nights=(20261107, 20261110))
    assert [tick(), tick(), tick()] == [[], [], []] and len(reads) == 1


def test_a_night_that_cannot_be_kept_is_given_up_after_three_tries(monkeypatch):
    tick, _reads = _missed(monkeypatch, nights=())
    assert [len(tick()) for _ in range(5)] == [2, 2, 2, 0, 0]


def test_CONTROL_a_table_that_is_not_a_complete_night_is_not_kept(monkeypatch):
    for table in ((20261110, 10000, 11220), None):                                       # 89% on one session: a build cut off
        tick, reads = _missed(monkeypatch, table=table)
        assert tick() == [] and reads == []
    tick, _reads = _missed(monkeypatch, in_flight=True)
    assert tick() == []
    tick, _reads = _missed(monkeypatch, r2=False)                                        # a local server has no archive
    assert tick() == []


def test_an_archive_that_cannot_be_read_is_asked_again(monkeypatch):
    from api.services.screener.asof_archive import StoreUnavailable
    tick, reads = _missed(monkeypatch, nights=StoreUnavailable("down"))
    assert tick() == [] and tick() == [] and len(reads) == 2


def test_the_session_of_the_table_is_the_one_most_rows_end_on(tmp_path, monkeypatch):
    bars = [{"t": 20260100 + i, "o": 10.0, "h": 10.5, "l": 9.5, "c": 10.0, "v": 1000} for i in range(60)]
    b, db = _builder(tmp_path, monkeypatch, ["AAA", "BBB", "CCC", "DDD"], bars)
    db.init_db()
    assert db.session_of_the_table() is None
    b.run_build()
    with db.connect() as conn:
        conn.execute("UPDATE screener_rows SET bars_asof = '20260150' WHERE ticker = 'CCC'")
        conn.execute("UPDATE screener_rows SET bars_asof = NULL WHERE ticker = 'DDD'")
        conn.commit()
    assert db.session_of_the_table() == (20260159, 2, 4)


def test_the_after_steps_never_raise(monkeypatch):
    import subprocess
    import api.main as main
    from api.services.screener import membership

    def boom(*a, **kw):
        raise RuntimeError("r2 down")
    monkeypatch.setattr(subprocess, "run", boom)
    monkeypatch.setattr(membership, "job_enabled", lambda: True)
    monkeypatch.setattr(membership, "record_all", boom)
    monkeypatch.delenv("SCREENER_HISTORY_ARCHIVE_ENABLED", raising=False)
    main._archive_screener_history("nightly")
    main._record_screen_membership("nightly")


def test_CONTROL_the_job_never_builds_in_the_session(monkeypatch):
    calls, _ = _job(monkeypatch, _et(10, 30), [9230])
    assert calls == []


def test_the_job_refuses_without_a_settled_session(monkeypatch):
    # No limit means a pre-market build could store today's forming bar as settled.
    calls, _ = _job(monkeypatch, _et(5, 0), [9230], settled=None)
    assert calls == []


def test_the_job_is_off_with_its_switch(monkeypatch):
    import api.main as main
    from api.services.screener import snapshot_builder
    _freeze(monkeypatch, _et(5, 0))
    monkeypatch.setenv("SCREENER_SNAPSHOT_RESUME_ENABLED", "0")
    seen = []
    monkeypatch.setattr(snapshot_builder, "run_build", lambda **kw: seen.append(kw))
    main._run_snapshot_resume()
    assert seen == []


def test_the_job_is_registered_every_five_minutes_one_at_a_time(monkeypatch):
    import api.main as main
    monkeypatch.setenv("SCREENER_SNAPSHOT_ENABLED", "1")
    monkeypatch.setattr(main, "start_screener_snapshot_warm", lambda: None)
    jobs = {}

    class _FakeScheduler:
        def add_job(self, func, **kw):
            jobs[kw.get("id")] = (func, kw)

    assert main.register_screener_jobs(_FakeScheduler()) is True
    func, kw = jobs["screener_snapshot_resume"]
    assert func is main._run_snapshot_resume
    assert kw["max_instances"] == 1 and kw["coalesce"] is True
    assert kw["trigger"].interval.total_seconds() == 300


# -- the build: through a session, never past it ---------------------------------------

def test_bars_through_drops_only_later_bars():
    from api.services.screener.snapshot_builder import bars_through
    bars = [{"t": 20261106}, {"t": 20261109}, {"t": 20261110}, {"t": 20261111}]
    assert [b["t"] for b in bars_through(bars, 20261110)] == [20261106, 20261109, 20261110]
    assert bars_through(bars, None) is bars


def _builder(tmp_path, monkeypatch, universe, bars):
    monkeypatch.setenv("SCREENER_DB_PATH", str(tmp_path / "s.db"))
    monkeypatch.delenv("SCREENER_SNAPSHOT_MAX_PER_RUN", raising=False)
    import api.services.screener.snapshot_db as db
    importlib.reload(db)
    import api.services.screener.snapshot_builder as b
    importlib.reload(b)
    monkeypatch.setattr(b, "_load_universe", lambda: list(universe))
    monkeypatch.setattr(b, "_read_daily_bars", lambda t: list(bars))
    monkeypatch.setattr(b, "_read_ratings", lambda t, failures=None: {})
    monkeypatch.setattr(b, "_read_fundamentals", lambda t, price=None, failures=None: {"company": "X"})
    monkeypatch.setattr(b, "_read_rs_map", lambda: {})
    monkeypatch.setattr(b, "_read_bulk_fundamentals", lambda targets, failures=None: {})
    monkeypatch.setattr(b, "_read_settled_bars", lambda d: {"error": "offline in tests"})
    from api.services.screener import context_joins as cj
    for name in ("read_breadth_flags", "read_uct20", "read_index_flags", "read_etf_flags"):
        monkeypatch.setattr(cj, name, lambda targets, failures=None: {})
    return b, db


def _row(db, ticker):
    with db.connect() as conn:
        return dict(conn.execute("SELECT * FROM screener_rows WHERE ticker=?", (ticker,)).fetchone())


def test_a_build_through_a_session_ignores_todays_forming_bar(tmp_path, monkeypatch):
    # 60 sessions, the last one a FORMING bar at a price no completed session printed.
    bars = [{"t": 20260100 + i, "o": 10.0 + i, "h": 10.5 + i, "l": 9.5 + i, "c": 10.0 + i,
             "v": 1000 + i} for i in range(59)]
    bars.append({"t": 20260159, "o": 70.0, "h": 99.0, "l": 69.0, "c": 99.0, "v": 5})
    b, db = _builder(tmp_path, monkeypatch, ["AAA"], bars)
    b.run_build(through_ymd=20260158)
    row = _row(db, "AAA")
    assert int(row["bars_asof"]) == 20260158
    assert row["price"] == pytest.approx(68.0)                       # bar 58's close, not 99
    assert row["live_base_close_1w"] == pytest.approx(64.0)          # closes[-5] of the settled series
    assert row["live_base_min_volume_3d"] == pytest.approx(1056)     # sessions 56-58, not the 5-share bar


def test_CONTROL_without_the_limit_the_forming_bar_is_built(tmp_path, monkeypatch):
    bars = [{"t": 20260100 + i, "o": 10.0 + i, "h": 10.5 + i, "l": 9.5 + i, "c": 10.0 + i,
             "v": 1000 + i} for i in range(59)]
    bars.append({"t": 20260159, "o": 70.0, "h": 99.0, "l": 69.0, "c": 99.0, "v": 5})
    b, db = _builder(tmp_path, monkeypatch, ["AAA"], bars)
    b.run_build()
    assert int(_row(db, "AAA")["bars_asof"]) == 20260159


def test_rows_behind_are_counted_from_the_rows(tmp_path, monkeypatch):
    bars = [{"t": 20260100 + i, "o": 10.0, "h": 10.5, "l": 9.5, "c": 10.0, "v": 1000}
            for i in range(60)]
    b, db = _builder(tmp_path, monkeypatch, ["AAA", "BBB", "CCC"], bars)
    b.run_build()
    with db.connect() as conn:
        conn.execute("UPDATE screener_rows SET built_at = 100 WHERE ticker IN ('AAA','BBB')")
        conn.commit()
    assert db.count_rows_built_before(1000) == 2
    assert db.count_rows_built_before(50) == 0


def test_no_stock_is_left_behind_when_a_symbol_that_never_builds_goes_first(tmp_path, monkeypatch):
    """12-28: 8,019 rows were behind and the job asked for 8,019 names. VIX, an index with no daily bars, has never had
    a row, so it went first and the last stock in line (DIVO) kept the night before; with one row behind, the job then
    called the table current. It happened after every interrupted build."""
    import api.main as main
    bars = [{"t": 20260100 + i, "o": 10.0, "h": 10.5, "l": 9.5, "c": 10.0, "v": 1000} for i in range(60)]
    names = ["AAA", "BBB", "CCC", "ZZZ"]
    b, db = _builder(tmp_path, monkeypatch, [*names, "VIX"], bars)
    monkeypatch.setattr(b, "_read_daily_bars", lambda t: [] if t == "VIX" else list(bars))
    monkeypatch.setattr(b, "settled_session", lambda now=None: date(2026, 11, 10))
    first = b.run_build()
    assert first["skipped"] == 1 and first["skipped_tickers"] == ["VIX"]      # said by name, not only counted
    assert b.never_built_count() == 1
    with db.connect() as conn:                                               # the night before: every row is behind
        conn.executemany("UPDATE screener_rows SET built_at = ? WHERE ticker = ?", [(100 + i, t) for i, t in enumerate(names)])
        conn.commit()
    _freeze(monkeypatch, _et(5, 0))
    monkeypatch.setattr(main, "SNAPSHOT_RESUME_MIN_ROWS", 1)
    monkeypatch.setattr(main, "_record_screen_membership", lambda source: None)
    monkeypatch.setattr(main, "_archive_screener_history", lambda source: None)
    from api.services.screener import volume_curve
    monkeypatch.setattr(volume_curve, "nightly_job", lambda: {})
    main._run_snapshot_resume()
    assert db.count_rows_built_before(main._snapshot_cutoff(_et(5, 0))) == 0


def test_a_universe_that_cannot_be_read_asks_for_the_rows_behind_alone(tmp_path, monkeypatch):
    b, _ = _builder(tmp_path, monkeypatch, ["AAA"], [])
    monkeypatch.setattr(b, "_load_universe", lambda: 1 / 0)
    assert b.never_built_count() == 0


# -- the watchdog reads the rows -------------------------------------------------------

def _watchdog(monkeypatch, behind, emptied=()):
    import api.main as main
    from api.services import chart_health_alerts
    from api.services.screener import snapshot_builder, snapshot_db
    seen = []
    monkeypatch.setattr(chart_health_alerts, "emit",
                        lambda key, sev, msg, meta=None: seen.append((key, sev, msg)) or True)
    today_3 = datetime.now(ET).replace(hour=3, minute=0, second=0, microsecond=0)
    monkeypatch.setattr(snapshot_db, "last_build_run",
                        lambda: {"id": 9, "started_at": today_3.timestamp()})
    monkeypatch.setattr(snapshot_db, "count_rows_built_before", lambda cutoff: behind)
    monkeypatch.setattr(snapshot_builder, "build_in_flight", lambda: False)
    monkeypatch.setattr(snapshot_db, "newly_empty_columns", lambda: list(emptied))
    main._check_nightly_finished()
    return seen


def test_the_watchdog_alerts_when_a_receipt_is_todays_but_the_rows_are_not(monkeypatch):
    seen = _watchdog(monkeypatch, 9230)
    assert len(seen) == 1 and "9230 rows were last rebuilt before 03:00 ET" in seen[0][2]


def test_CONTROL_the_watchdog_is_quiet_when_only_a_handful_are_behind(monkeypatch):
    assert _watchdog(monkeypatch, 1) == []


# -- a column that comes out empty after being filled -----------------------------------

def _runs(db, *runs):
    for built, empty in runs:
        db.record_build_run({"started_at": 1, "finished_at": 2, "targets": built, "built": built, "skipped": 0,
                             "errors": 0, "empty_columns": empty})


def test_a_column_filled_three_builds_running_and_now_empty_is_named(tmp_path, monkeypatch):
    from api.services.screener import snapshot_db as db
    monkeypatch.setenv("SCREENER_DB_PATH", str(tmp_path / "screener.db"))
    _runs(db, (11000, ["always"]), (11000, ["always"]), (11000, ["always"]))
    assert db.newly_empty_columns() == []                       # nothing to compare with yet
    _runs(db, (11000, ["always", "insider_buys_30d"]))
    assert db.newly_empty_columns() == ["insider_buys_30d"]     # never the one that is always empty
    _runs(db, (11000, ["always", "insider_buys_30d"]))
    assert db.newly_empty_columns() == []                       # said once, not every night it stays empty


def test_a_capped_run_neither_speaks_nor_hides_the_night(tmp_path, monkeypatch):
    from api.services.screener import snapshot_db as db
    monkeypatch.setenv("SCREENER_DB_PATH", str(tmp_path / "screener.db"))
    _runs(db, (11000, []), (11000, []), (300, ["pe_fwd"]), (11000, []), (11000, ["pe_fwd"]))
    assert db.newly_empty_columns() == ["pe_fwd"]               # the 300-stock run in between is not a night
    _runs(db, (300, ["roe", "beta"]))
    assert db.newly_empty_columns() == []                       # and as the newest run it says nothing


def test_the_watchdog_warns_about_emptied_columns_without_paging(monkeypatch):
    seen = _watchdog(monkeypatch, 0, emptied=["eps_rev_up_30d", "insider_buys_30d"])
    assert len(seen) == 1 and seen[0][1] == "warning"
    assert "eps_rev_up_30d, insider_buys_30d" in seen[0][2]


def test_CONTROL_the_watchdog_says_nothing_when_no_column_emptied(monkeypatch):
    assert _watchdog(monkeypatch, 0) == []
