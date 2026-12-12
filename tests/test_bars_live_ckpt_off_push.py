"""(2026-12-11) The coverage checkpoint never runs inside a push (api/services/bars_live_store.py `_checkpoint_after_push`).

On production 2026-12-11 the checkpoint ran at the end of a push request: one commit held the store's write lock 11.3 s
(NFG) and the forwarder waited on that push's answer; another push behind a stall answered 503 after 15 s (EQNR).
  C1 a push returns while the checkpoint's commit is stuck (the saver thread holds it, not the push)
  C2 ...and the saver does save after the push (nothing stops checkpointing)
  C3 the saver never takes the body while a push is being applied (between pushes, as the inline save was)
  C4 the saver waits CKPT_EVERY_S since the last save and saves only in the minute's quiet part
  C5 CONTROL a crash between a push and the next save loses nothing: the acknowledged push's rows are stored, and the
     restored proof is behind it, never ahead
  C6 CONTROL without the saver (a process that never called start(), the tests) a push saves inline, as before
"""
import sqlite3
import threading
import time

import pytest

from api.services import bars_live_store as bls, bars_sqlite

NB = int(time.time()) // 300 * 300 - 3000
EPOCH = 7


@pytest.fixture
def live(monkeypatch, tmp_path):
    monkeypatch.setenv("BARS_LIVE_COVERAGE_ENABLED", "1")
    monkeypatch.delenv("BARS_LIVE_1M_ENABLED", raising=False)
    written = []

    def put(tf, by):
        written.extend((tf, s, r["t"]) for s, rows in by.items() for r in rows)
        return sum(len(v) for v in by.values())
    monkeypatch.setattr(bars_sqlite, "put_bars_many", put)
    db = sqlite3.connect(str(tmp_path / "bars.db"), check_same_thread=False)
    monkeypatch.setattr(bars_sqlite, "_conn", lambda: db)
    bls._reset_for_tests()
    bls.written = written
    yield bls
    bls._reset_for_tests()
    del bls.written


def _push(seq, wm_s, rows=()):
    return bls.ingest({"epoch_ms": EPOCH, "first_full_bucket_ms": NB * 1000, "seq": seq, "acked": seq - 1,
                       "resend_as_is": True, "watermark_ms": wm_s * 1000 if wm_s else None,
                       "rows": [list(r) for r in rows]})


def test_C1_C2_a_push_returns_while_the_checkpoint_commit_is_stuck_and_the_saver_still_saves(live, monkeypatch):
    monkeypatch.setattr(live, "CKPT_EVERY_S", 0.0)
    monkeypatch.setattr(live, "CKPT_MINUTE_FROM_S", 0.0)
    monkeypatch.setattr(live, "CKPT_MINUTE_TO_S", 60.0)
    entered, release = threading.Event(), threading.Event()

    def stuck_save(force=False):
        entered.set()
        release.wait(10)          # the 11.3 s commit of 2026-12-11, held until the test lets it go
        return True
    monkeypatch.setattr(live, "save_checkpoint", stuck_save)
    live._start_ckpt_saver()
    try:
        done = threading.Event()
        th = threading.Thread(target=lambda: (_push(1, NB + 60, [("AAA", NB, 1, 1, 1, 1, 1)]), done.set()))
        th.start()
        assert done.wait(2.0), "C1: the push waited on the checkpoint"
        assert entered.wait(3.0), "C2: the saver never saved after the push"
    finally:
        release.set()


def test_C3_the_saver_never_takes_the_body_while_a_push_is_being_applied(live):
    wall = 1_800_000_020.0                                   # 20 s past a minute: inside the quiet part
    assert live._ckpt_due_in(now_mono=1000.0, now_wall=wall) == 0
    live._applying.add((EPOCH, 3))
    try:
        assert live._ckpt_due_in(now_mono=1000.0, now_wall=wall) >= live.CKPT_BUSY_RETRY_S
    finally:
        live._applying.discard((EPOCH, 3))


def test_C4_every_ckpt_s_and_only_in_the_minutes_quiet_part(live):
    m = 1_800_000_000.0 - (1_800_000_000 % 60)              # a minute's start
    assert live._ckpt_due_in(now_mono=1000.0, now_wall=m + 2) == pytest.approx(live.CKPT_MINUTE_FROM_S - 2)
    assert live._ckpt_due_in(now_mono=1000.0, now_wall=m + 55) == pytest.approx(60 - 55 + live.CKPT_MINUTE_FROM_S)
    assert live._ckpt_due_in(now_mono=1000.0, now_wall=m + 20) == 0
    live._ckpt["last_mono"] = 995.0                           # saved 5 s ago
    assert live._ckpt_due_in(now_mono=1000.0, now_wall=m + 20) == pytest.approx(live.CKPT_EVERY_S - 5)


def test_C5_control_a_crash_before_the_next_save_loses_nothing(live, monkeypatch):
    monkeypatch.setattr(live, "save_checkpoint", live.save_checkpoint)
    _push(1, NB + 60, [("AAA", NB, 1, 1, 1, 1, 1)])         # saved inline (no saver): watermark NB+60
    live._covered5.add("AAA")
    live._ckpt["last_mono"] = None
    assert live.save_checkpoint(force=True) is True

    class _Alive:
        def is_alive(self):
            return True
    live._ckpt_worker["thread"] = _Alive()                   # the saver will save "later": the process dies first
    _push(2, NB + 120, [("AAA", NB, 1, 2, 1, 2, 2)])
    assert ("5", "AAA", NB) in live.written and live.written.count(("5", "AAA", NB)) == 2   # acknowledged = stored
    db = bars_sqlite._conn()
    live._reset_for_tests()
    assert bars_sqlite._conn() is db
    assert live.load_checkpoint() >= 1
    out = _push(3, None)                                      # the same socket, after the restart (a capped push)
    assert not out.get("resync")
    assert live._covered5 == {"AAA"}                          # covered again at once
    # the restored proof is the older save's: behind the acknowledged push 2, never ahead of what is stored
    assert live._state["watermark_ms"] == (NB + 60) * 1000
    _push(4, NB + 180)
    assert live._state["watermark_ms"] == (NB + 180) * 1000


def test_C6_control_without_the_saver_a_push_saves_inline(live, monkeypatch):
    calls = []
    monkeypatch.setattr(live, "save_checkpoint", lambda force=False: calls.append(force) or True)
    _push(1, NB + 60)
    assert calls == [False]


# ── (review of #4948) a saved body never predates a coverage removal it could outlive ──────────────────────────────────
#   C7 a push uncovers while a save waits for the store's write lock: the committed body does not re-cover the ticker
#   C8 a removal makes the next save due at once (no CKPT_EVERY_S, no quiet window)
#   C9 saves run one at a time (the saver, the inline one, the repair passes' forced ones)

def test_C7_an_uncover_while_a_save_waits_for_the_write_lock_is_not_overwritten(live, monkeypatch):
    import json
    monkeypatch.setenv("BARS_LIVE_1M_ENABLED", "1")
    _push(1, NB + 60)
    live._covered1.add("XXX")
    took = threading.Event()
    real_body = live._checkpoint_body_locked

    def body():
        b = real_body()
        took.set()
        return b
    monkeypatch.setattr(live, "_checkpoint_body_locked", body)
    lock = bars_sqlite._WRITE_LOCK
    assert lock.acquire(timeout=5)
    th = threading.Thread(target=lambda: live.save_checkpoint(force=True))
    try:
        th.start()
        assert took.wait(3), "the save never took its body"
        with live._lock:
            live._uncover1_locked()                         # a push lost its minutes meanwhile (feed_lost)
    finally:
        lock.release()
    th.join(5)
    row = bars_sqlite._conn().execute("SELECT body FROM live_cov_ckpt WHERE id = 1").fetchone()
    assert row is not None
    assert "XXX" not in (json.loads(row[0]).get("covered1") or []), "the older body was committed"


def test_C8_a_removal_makes_the_next_save_due_at_once(live, monkeypatch):
    _push(1, NB + 60)
    live._ckpt["last_mono"] = None
    assert live.save_checkpoint(force=True) is True
    saves = live._ckpt["saves"]
    m = 1_800_000_000.0 - (1_800_000_000 % 60)
    now = live._ckpt["last_mono"]
    assert live._ckpt_due_in(now_mono=now + 1, now_wall=m + 20) > 0       # (non-vacuity: throttled)
    assert live.save_checkpoint() is False
    with live._lock:
        live._uncover1_locked()
    assert live._ckpt_due_in(now_mono=now + 1, now_wall=m + 2) == 0       # inside the throttle AND the busy minute
    assert live.save_checkpoint() is True and live._ckpt["saves"] == saves + 1


def test_C9_saves_run_one_at_a_time(live, monkeypatch):
    """The first save holds its body and waits on the store's write lock (the 11 s commit): a second save must not take
    a body of its own meanwhile (two bodies racing to commit = the older one may land last)."""
    _push(1, NB + 60)
    entered = []
    real_body = live._checkpoint_body_locked

    def body():
        entered.append(threading.current_thread().name)
        return real_body()
    monkeypatch.setattr(live, "_checkpoint_body_locked", body)
    lock = bars_sqlite._WRITE_LOCK
    assert lock.acquire(timeout=5)
    a = threading.Thread(target=lambda: live.save_checkpoint(force=True), name="first")
    b = threading.Thread(target=lambda: live.save_checkpoint(force=True), name="second")
    try:
        a.start()
        deadline = time.monotonic() + 3
        while not entered and time.monotonic() < deadline:
            time.sleep(0.01)
        assert entered == ["first"], "(non-vacuity) the first save never took its body"
        b.start()
        b.join(0.5)
        assert entered == ["first"], "a second save took a body while the first waited to commit"
    finally:
        lock.release()
        a.join(5)
        b.join(5)
    assert entered == ["first", "second"]


def test_C10_a_removal_before_this_processs_first_save_is_due_at_once(live):
    """(re-review of #4948) Until this process saves, the PREVIOUS process's checkpoint is on disk and may over-cover:
    a removal before the first save must not wait for the minute's quiet part."""
    m = 1_800_000_000.0 - (1_800_000_000 % 60)
    assert live._cov["saved_gen"] is None
    assert live._ckpt_due_in(now_mono=1000.0, now_wall=m + 2) > 0       # (non-vacuity: nothing removed, the busy minute)
    with live._lock:
        live._uncover1_locked()
    assert live._ckpt_due_in(now_mono=1000.0, now_wall=m + 2) == 0
