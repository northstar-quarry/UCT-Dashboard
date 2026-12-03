"""A slow store write names its phase (2026-12-01).

On the fresh bars-api pod (17:41:45-17:42:09Z) `bars_live_store.save_checkpoint` held the store write lock 24,086 ms
for ONE row (DDL + INSERT OR REPLACE + commit), and a live push 25,695 ms, while the boot pre-read had already paused
39 s of its 45 s for the writer (#3603: `774 writer waits 39.0 s`). So the pre-read was not what held the writers.
Whether such a hold is SQLite waiting for its own lock (BEGIN / the first write) or the volume's fsync (commit) decides
the fix; these lines say which.
"""
import logging

from api.services import bars_sqlite


def test_slow_phases_are_named_with_their_times(caplog):
    clock = iter([0.0, 0.010, 0.020, 2.520, 2.530, 4.030])
    ph = bars_sqlite.WritePhases("put_bars_many tf=5 rows=3", clock=lambda: next(clock))
    for name in ("begin", "hist", "insert", "bump", "commit"):
        ph.mark(name)
    with caplog.at_level(logging.WARNING):
        ph.done()
    line = next(r.getMessage() for r in caplog.records if "[bars-write-phases]" in r.getMessage())
    assert "put_bars_many tf=5 rows=3" in line
    assert "total=4030ms" in line
    assert "insert=2500ms" in line and "commit=1500ms" in line and "begin=10ms" in line


def test_a_fast_write_logs_nothing(caplog):
    t = iter([0.0, 0.001, 0.002])
    ph = bars_sqlite.WritePhases("x", clock=lambda: next(t))
    ph.mark("begin")
    ph.mark("commit")
    with caplog.at_level(logging.WARNING):
        ph.done()
    assert not [r for r in caplog.records if "[bars-write-phases]" in r.getMessage()]


def test_the_two_writers_that_held_the_lock_for_24_s_are_timed():
    import inspect
    from api.services import bars_live_store
    assert "WritePhases(" in inspect.getsource(bars_sqlite.put_bars_many)
    src = inspect.getsource(bars_live_store.save_checkpoint)
    assert "WritePhases(" in src and '.mark("commit")' in src

