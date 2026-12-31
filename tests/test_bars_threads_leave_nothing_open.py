"""A THREAD THAT ENDS LEAVES NO FILE OPEN (2026-12-30; `bars_api_roles._ThreadFd`, `bars_sqlite._ClosesWithThread`).

bars-api's request pool drops a thread that idled for 10 s, and the own tail's look ends when nothing waits. Each left its
descriptor on the swap barrier's file open for the life of the process (a bare number in the thread's storage), and its store
connection to the collector: a connection and its statement cache hold each other, and `gc_watch` sets aside every two minutes
what is alive, where dead cycles are not looked for while a session trades."""
import gc
import os
import threading

import pytest

from api.services import bars_api_roles as roles, bars_sqlite as sq


def _open(part: str) -> int:
    n = 0
    for fd in os.listdir("/proc/self/fd"):
        try:
            n += part in os.readlink("/proc/self/fd/" + fd)
        except OSError:                               # closed meanwhile
            pass
    return n


@pytest.mark.skipif(not os.path.isdir("/proc/self/fd"), reason="counts the open files of a Linux process")
def test_readers_that_end_leave_nothing_open(tmp_path, monkeypatch):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setenv("BARS_API_ENABLED", "1")
    monkeypatch.setenv("BARS_API_WORKERS", "2")
    monkeypatch.setattr(sq, "_DB_PATH", str(tmp_path / "bars.db"))
    sq.bump_db_epoch()
    sq.init_db()
    monkeypatch.setattr(roles, "_role", "follower")

    def forty():
        """Forty threads read at once and end; the files open behind them: the barrier's, the store's."""
        read, end = threading.Barrier(41), threading.Event()

        def one():
            with roles.follower_read_scope():
                sq.get_bars_since("SPY", "15", 0)
            read.wait(30)
            end.wait(30)
        ts = [threading.Thread(target=one) for _ in range(40)]
        for t in ts:
            t.start()
        read.wait(30)
        assert _open(str(tmp_path / ".bars-store-swap.lock")) >= 40 and _open(str(tmp_path / "bars.db")) >= 40
        gc.collect()
        gc.freeze()                                    # as `gc_watch` does every two minutes
        end.set()
        for t in ts:
            t.join(30)
        return _open(str(tmp_path / ".bars-store-swap.lock")), _open(str(tmp_path / "bars.db"))
    try:
        first, second = forty(), forty()
        assert second[0] <= 2, (first, second)
        # (while another connection of this process is open SQLite keeps the descriptors of closed ones, and uses them again)
        assert second[1] <= first[1] + 2, (first, second)
    finally:
        gc.unfreeze()
        monkeypatch.setattr(roles, "_role", "solo")
        sq.bump_db_epoch()


def test_an_answer_goes_out_when_the_look_cannot_start(monkeypatch):
    for name, value in (("OWN_TAIL_CHECK", True), ("_own_thread", None), ("_own_looks", []), ("_own_tally", {})):
        monkeypatch.setattr(roles, name, value)
    start = threading.Thread.start

    def no(self):
        if self.name == "bars-api-own-tail":
            raise RuntimeError("can't start new thread")
        return start(self)
    monkeypatch.setattr(threading.Thread, "start", no)
    roles.note_handed_over("a test")                   # (raised before: the finished answer was lost)
    assert roles._own_thread is None and roles._own_tally == {"to the leader: a test": 1}
