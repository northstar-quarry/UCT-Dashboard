"""THE DAY SNAPSHOT IN A CHILD PROCESS (2026-12-31, MINUTE_FRAMES_SNAP_CHILD; minute_frame_publisher.SnapChild).

The snapshot worker is a thread; its work is pure Python, so for all of it the reader's loop waited for the GIL and every
live price of those seconds was late (up to 2 s by the afternoon). The child does the same work and writes the same object.

  C1 the child's object is the thread's, byte for byte, under the same name; and a whole day with a restart, a repair and a
     broken connection writes the same objects and the same heads with the child as without it
  C2 nothing of the work is left in this process
  C3 a child that dies (between two frames, before the write, in the middle of its put) costs the snapshot of that moment:
     every head names one that is whole in the bucket, the next minute goes on, and the snapshot after it holds the whole day
  C4 the same for a child that hangs: one that never answers, and one that stopped reading while the worker writes to it
  C5 three lost in one day: the rest of the day is made here, as before; the next day gets a child again
  C6 the day changes during the child's put: written, never named, deleted
  C7 a frame it cannot follow turns the snapshot off for the day, as in the thread; a put that fails costs that snapshot
  C8 the child ends with its parent, whatever ended it
  C9 the switch; what goes over the pipe
"""
from __future__ import annotations

import json
import os
import signal
import subprocess
import sys
import threading
import time
from pathlib import Path

import pytest

from api.services import minute_frame_publisher as mfp
from api.services import minute_frames as mf
from api.services import minute_snapshot as ms
from tests import minute_frames_fixture as fx
from tests import minute_snapshot_fixture as sfx
from tests import test_minute_frames_repair as rep

REPO = Path(__file__).resolve().parents[1]
#: the bucket of the child's puts (it cannot see this process's memory): a folder, and how the next put behaves
BUCKET = "SNAP_CHILD_TEST_BUCKET"


def bucket_put(key: str, body: bytes, ctype: str) -> bool:
    """The child's put, as the bucket does it: an object is there whole or not at all."""
    root = Path(os.environ[BUCKET])
    how = (root / "how").read_text() if (root / "how").exists() else "ok"
    path = root / key
    path.parent.mkdir(parents=True, exist_ok=True)
    half = path.with_suffix(".half")
    half.write_bytes(body[:len(body) // 2])
    if how == "die":
        (root / "how").unlink()
        os._exit(9)
    if how == "hang":
        (root / "how").unlink()
        time.sleep(600)
    if how == "slow":
        (root / "inside").write_text("")
        time.sleep(1.5)
    if how == "refuse":
        return False
    if how == "raise":
        raise OSError("the bucket is away")
    half.write_bytes(body)
    half.rename(path)
    return ctype == "application/octet-stream"


@pytest.fixture
def bucket(tmp_path, monkeypatch):
    monkeypatch.setenv(BUCKET, str(tmp_path))
    return tmp_path


@pytest.fixture
def child(bucket):
    c = mfp.SnapChild(bucket_put)
    yield c
    c.end()


def _written(bucket) -> dict:
    return {p.relative_to(bucket).as_posix(): p.read_bytes() for p in sorted(bucket.rglob("*.bin"))}


def _pid(child) -> int:
    return child._proc.pid


def _gone(pid: int, timeout: float = 15.0) -> bool:
    """No process of that number runs any more (a finished one nobody asked about counts as gone)."""
    end = time.time() + timeout
    while time.time() < end:
        try:
            state = Path(f"/proc/{pid}/status").read_text().split("State:")[1].split()[0]
        except (OSError, IndexError):
            return True
        if state == "Z":
            return True
        time.sleep(0.02)
    return False


linux = pytest.mark.skipif(sys.platform != "linux", reason="signals and /proc, as in production")


# ── C1: the same object ──────────────────────────────────────────

@pytest.mark.parametrize("name", ["rich", "regular", "halfday", "daily"])
def test_c1_the_child_writes_the_threads_object_byte_for_byte(name, bucket, child):
    raw = mf.maybe_gunzip((fx.FIXTURE_DIR / f"day_{name}.today.bin").read_bytes())
    day, frames, daily = mf.decode_today(raw)["day"], sfx.day_frames(raw), sfx.daily_as_sent(raw)
    here = ms.SnapWriter(day=day, epoch=7)
    there = mfp._ChildWriter(child, day=day, epoch=7)
    for n, part in enumerate((frames[:-1], frames[-1:])):         # a rebuild and its snapshot, then one more frame
        for f in part:
            here.add_frame(f)
            there.add_frame(f)
        body, meta = ms.assemble(here.parts(daily))
        got = there.write(daily, "live1m/", 1234567890123 + n)
        assert got["ok"] is True and got["meta"] == meta
        assert got["name"] == ms.snap_name(here.seq, 1234567890123 + n) and got["key"] == mfp.snap_key(day, got["name"], "live1m/")
        assert _written(bucket)[got["key"]] == body
    assert len(_written(bucket)) == 2 and child.losses == 0


def test_c1_more_daily_rows_than_one_piece_holds_and_a_day_without_any(bucket, child):
    raw = mf.maybe_gunzip((fx.FIXTURE_DIR / "day_regular.today.bin").read_bytes())
    day, frames = mf.decode_today(raw)["day"], sfx.day_frames(raw)
    here, there = ms.SnapWriter(day=day, epoch=7), mfp._ChildWriter(child, day=day, epoch=7)
    many = {f"S{i:04d}": (10.0 + i, 11.0 + i, 9.0 + i, 10.5 + i, 100.0 + i, 10.25) for i in range(2 * mfp.SNAP_CHILD_DAILY + 7)}
    fewer = dict(list(many.items())[5:])                          # (a feed that went quiet: `daily_sent` starts over)
    for f in frames:
        here.add_frame(f)
        there.add_frame(f)
    for n, daily in enumerate((many, fewer, {})):
        got = there.write(daily, "live1m/", n)
        assert _written(bucket)[got["key"]] == ms.assemble(here.parts(daily))[0]


def _whole_day(snap_child):
    """A morning with everything that touches the writer: a restart's rebuild, a repair (its frames change), a frame of
    each minute; `snap_child` or None. -> (every head in order, r2, publisher)"""
    heads = []

    class Spy(rep.R2):
        def put(self, key, body, ctype):
            if key.endswith("head.json"):
                heads.append(json.loads(body))
            return super().put(key, body, ctype)
    keep, rep.R2 = rep.R2, Spy
    try:
        r2, clock, b, _vendor = rep._restart_day(snapshot=True, snap_child=snap_child)
    finally:
        rep.R2 = keep
    for k in range(10, 16):
        b.on_am("AAPL", rep._am(rep.M0 + k - 1, 30.0 + k))
        rep._run_to(b, clock, (rep.M0 + k) * 60 + 5)
    b.encode_pending()
    b.flush_uploads()
    return heads, r2, b


def test_c1_a_whole_day_has_the_same_heads_and_the_same_objects_with_the_child_as_without(bucket, child):
    heads, r2, pub = _whole_day(None)
    heads_c, r2_c, pub_c = _whole_day(child)
    assert pub.stats["repaired"] == pub_c.stats["repaired"] == 1 and pub_c.stats["snapshots"] == pub.stats["snapshots"] >= 5
    assert heads_c == heads and any(h["snap"] for h in heads) and any(h["snap"] is None for h in heads)
    snaps = {k: v for k, v in r2.objects.items() if "/snap-" in k}
    assert _written(bucket) == snaps and len(snaps) >= 5
    # ...and everything else came from this process, as before
    assert {k: v for k, v in r2_c.objects.items()} == {k: v for k, v in r2.objects.items() if "/snap-" not in k}
    assert child.losses == 0 and "snap_child_lost" not in pub_c.stats and "snap_off" not in pub_c.stats


# ── C2: nothing of it here ────────────────────────────────────────

def _drive(pub, clock, k, m0=rep.M0):
    clock["ms"] = (m0 + k + 1) * 60000
    pub.on_am("AAPL", rep._am(m0 + k, 10.0 + k))
    rep._run_to(pub, clock, (m0 + k + 1) * 60 + 5)


def test_c2_no_part_of_the_work_is_done_in_this_process(bucket, child, monkeypatch):
    def not_here(*_a, **_k):
        raise AssertionError("done in the price server's process")
    monkeypatch.setattr(ms.SnapWriter, "add_frame", not_here)
    monkeypatch.setattr(ms.SnapWriter, "parts", not_here)
    monkeypatch.setattr(ms, "assemble", not_here)
    r2, clock = rep.R2(), {"ms": 0}
    pub = rep._pub(r2, clock, 42, snapshot=True, snap_child=child)
    for k in range(3):
        _drive(pub, clock, k)
    pub.encode_pending()
    pub.flush_uploads()
    assert rep._head(r2)["snap"]["seq"] == rep.S0 + 2 and "snap_off" not in pub.stats
    assert len(_written(bucket)) == 3 and not [k for k in r2.log if "snap-" in k]      # its put is the child's too
    for k in ("snap_add_ms", "snap_join_ms", "snap_gzip_ms", "snap_put_ms"):
        assert isinstance(pub.stats[k], float), k
    if sys.platform == "linux":                       # ...and it steps back when the machine is busy
        assert os.getpriority(os.PRIO_PROCESS, _pid(child)) == min(19, os.getpriority(os.PRIO_PROCESS, 0) + mfp.SNAP_CHILD_NICE)


# ── C3, C4: a child that dies, a child that hangs ─────────────────────

def _heads_are_whole(bucket, r2, day=rep.DAY):
    """What the head names is in the bucket, whole, and the day through its seq."""
    snap = json.loads(r2.objects[f"live1m/{day}/head.json"])["snap"]
    if snap is None:
        return None
    body = _written(bucket).get(f"live1m/{day}/{snap['name']}")
    body = body if body is not None else r2.objects.get(f"live1m/{day}/{snap['name']}")
    assert body is not None and len(body) == snap["bytes"], "a head names a snapshot that is not in the bucket"
    d = ms.decode_snapshot(body)
    assert d["seq"] == snap["seq"]
    return d


@pytest.mark.parametrize("when", ["between two minutes", "in the middle of its put"])
def test_c3_a_child_that_dies_costs_one_snapshot_and_no_day(when, bucket, child):
    r2, clock = rep.R2(), {"ms": 0}
    pub = rep._pub(r2, clock, 42, snapshot=True, snap_child=child)
    for k in range(3):
        _drive(pub, clock, k)
        _heads_are_whole(bucket, r2)
    named = rep._head(r2)["snap"]["seq"]
    first = _pid(child)
    if when == "between two minutes":
        os.kill(first, signal.SIGKILL) if sys.platform != "win32" else child._proc.kill()
        child._proc.join(10)
    else:
        (bucket / "how").write_text("die")
    _drive(pub, clock, 3)                                         # its frame and head are out all the same...
    assert rep._head(r2)["seq"] == rep.S0 + 3 and pub.stats["snap_child_lost"] == 1 and "snap_off" not in pub.stats
    assert rep._head(r2)["snap"]["seq"] >= named and _heads_are_whole(bucket, r2)     # ...and name the one before
    assert "exit code" in "".join(m for m in _last_warning) and _last_warning
    for k in (4, 5):
        _drive(pub, clock, k)
        _heads_are_whole(bucket, r2)
    pub.encode_pending()
    pub.flush_uploads()
    d = _heads_are_whole(bucket, r2)
    assert [f["seq"] for f in d["frames"]] == [rep.S0 + k for k in range(6)]          # the whole day, not what came since
    assert [r[1] for r in d["symbols"]["AAPL"]["rows"]] == [rep.M0 + k for k in range(6)]
    assert _pid(child) != first and _gone(first) and child.losses == 1
    assert not [p for p in bucket.rglob("*.half") if p.with_suffix(".bin").name in (rep._head(r2)["snap"]["name"],)]


_last_warning: list = []


@pytest.fixture(autouse=True)
def _warnings(monkeypatch):
    _last_warning.clear()
    real = mfp._log.warning
    monkeypatch.setattr(mfp._log, "warning", lambda m, *a: (_last_warning.append(m % a if a else m), real(m, *a))[1])


def test_c4_a_child_that_never_answers_is_ended_and_replaced(bucket, child):
    r2, clock = rep.R2(), {"ms": 0}
    pub = rep._pub(r2, clock, 42, snapshot=True, snap_child=child)
    for k in range(2):
        _drive(pub, clock, k)
    first, child.limit_s = _pid(child), 1.0
    (bucket / "how").write_text("hang")
    t0 = time.monotonic()
    _drive(pub, clock, 2)
    assert 0.9 < time.monotonic() - t0 < 30 and pub.stats["snap_child_lost"] == 1 and "no answer in 1s" in _last_warning[-1]
    assert _gone(first) and _heads_are_whole(bucket, r2)["seq"] == rep.S0 + 1
    child.limit_s = mfp.SNAP_CHILD_LIMIT_S
    for k in (3, 4):
        _drive(pub, clock, k)
    pub.encode_pending()
    pub.flush_uploads()
    assert [f["seq"] for f in _heads_are_whole(bucket, r2)["frames"]] == [rep.S0 + k for k in range(5)]


@linux
def test_c4_a_child_that_stopped_reading_is_ended_from_outside(bucket, child):
    """`send` has no time limit: a frame bigger than the pipe holds the worker in it for ever. The next minute's frame ends it."""
    child.say("day", rep.DAYI, 1)
    child.ask("write", "live1m/", 1)                              # (it runs: an empty day is refused, which is an answer)
    first = _pid(child)
    os.kill(first, signal.SIGSTOP)
    said = []

    def worker():
        try:
            child.say("frame", b"x" * 8_000_000)
        except mfp.SnapChildLost as e:
            said.append(str(e))
    t = threading.Thread(target=worker, daemon=True)
    t.start()
    t.join(0.5)
    assert t.is_alive() and child._since is not None
    child.end_if_stuck()                                          # within the limit: left alone
    t.join(0.3)
    assert t.is_alive() and child._proc.is_alive()
    child.limit_s = -4.9                                          # (the limit and its five seconds are over)
    child.end_if_stuck()
    t.join(15)
    assert not t.is_alive() and said and said[0].startswith("frame: ") and child.losses == 1 and _gone(first)
    child.end_if_stuck()                                          # nothing is being said: nothing to end
    child.limit_s = 60
    child.say("day", rep.DAYI, 1)                                 # and the next word has a new one
    assert "wrong" in child.ask("write", "live1m/", 1) and _pid(child) != first


def test_c4_the_encode_thread_asks_for_a_stuck_child_with_every_frame(bucket, child, monkeypatch):
    asked = []
    monkeypatch.setattr(child, "end_if_stuck", lambda: asked.append(1))
    r2, clock = rep.R2(), {"ms": 0}
    jobs = []
    pub = rep._pub(r2, clock, 42, snapshot=True, snap_child=child, snap_spawn=jobs.append)
    for k in range(3):
        _drive(pub, clock, k)
    assert len(asked) == 3 and len(jobs) == 1                     # though the worker has not come back since the first


def test_c3_frames_that_came_while_the_day_was_copied_are_not_added_twice(bucket, child):
    r2, clock = rep.R2(), {"ms": 0}
    jobs = []
    pub = rep._pub(r2, clock, 42, snapshot=True, snap_child=child, snap_spawn=jobs.append)
    for k in range(2):
        _drive(pub, clock, k)
    jobs.pop(0)()
    pub._snap_again(pub._snap_gen, "for this test")               # lost: its day will be taken from today's stream...
    for k in (2, 3):
        _drive(pub, clock, k)                                     # ...which by then holds these two as well
    assert [j[0] for j in pub._snap_q] == ["again", "frame", "frame"]
    while jobs:
        jobs.pop(0)()
    _drive(pub, clock, 4)
    while jobs:
        jobs.pop(0)()
    pub.encode_pending()
    pub.flush_uploads()
    assert "snap_off" not in pub.stats and pub._snap_ready
    assert [f["seq"] for f in _heads_are_whole(bucket, r2)["frames"]] == [rep.S0 + k for k in range(5)]


def test_c3_a_snapshot_written_but_not_named_yet_is_named_after_a_loss(bucket, child):
    r2, clock = rep.R2(), {"ms": 0}
    pub = rep._pub(r2, clock, 42, snapshot=True, snap_child=child)
    _drive(pub, clock, 0)
    assert pub._snap_done is not None and rep._head(r2)["snap"] is None
    pub._snap_again(pub._snap_gen, "for this test")
    pub.encode_pending()
    pub.flush_uploads()
    assert _heads_are_whole(bucket, r2)["seq"] == rep.S0


# ── C5: three in one day ─────────────────────────────────────────

def test_c5_after_three_losses_the_day_is_finished_here_and_the_next_one_has_a_child_again(bucket, child):
    r2, clock = rep.R2(), {"ms": 0}
    pub = rep._pub(r2, clock, 42, snapshot=True, snap_child=child)
    m1 = fx._unix(rep.DAY, 19, 54) // 60                          # (the day's last six minutes: the next one begins after them)
    for k in range(6):
        if k in (1, 2, 3):
            child._proc.kill()
            child._proc.join(10)
        _drive(pub, clock, k, m1)
        _heads_are_whole(bucket, r2)
    pub.encode_pending()
    pub.flush_uploads()
    assert pub.stats["snap_child_lost"] == mfp.SNAP_CHILD_LOSSES == 3 and pub._snap_here and child._proc is None
    assert isinstance(pub._snap, ms.SnapWriter) and "in this process for the rest of the day" in _last_warning[-1]
    snap = rep._head(r2)["snap"]
    assert snap["seq"] == 959 and f"live1m/{rep.DAY}/{snap['name']}" in r2.objects               # its put is this process's
    assert [f["seq"] for f in _heads_are_whole(bucket, r2)["frames"]] == list(range(954, 960))
    day2 = "2026-11-19"
    m2 = fx._unix(day2, 4, 0) // 60
    for k in range(2):
        _drive(pub, clock, k, m2)
    pub.encode_pending()
    pub.flush_uploads()
    assert child._proc is not None and child.losses == 0 and not pub._snap_here
    d2 = _heads_are_whole(bucket, r2, day2)
    assert d2["day"] == 20261119 and [f["seq"] for f in d2["frames"]] == [0, 1]
    assert [r[1] for r in d2["symbols"]["AAPL"]["rows"]] == [m2, m2 + 1]                       # no row of yesterday


def test_c5_a_child_that_cannot_be_started_costs_no_snapshot_for_long(bucket, monkeypatch):
    child = mfp.SnapChild(lambda key, body, ctype: True)          # (a put that cannot be pickled: every start fails)
    r2, clock = rep.R2(), {"ms": 0}
    pub = rep._pub(r2, clock, 42, snapshot=True, snap_child=child)
    for k in range(2):
        _drive(pub, clock, k)
    pub.encode_pending()
    pub.flush_uploads()
    assert pub.stats["snap_child_lost"] == 3 and pub._snap_here and _heads_are_whole(bucket, r2)["seq"] == rep.S0 + 1


# ── C6, C7: the day changes; a fault of the frames, a fault of the bucket ────

def test_c6_the_day_changes_during_the_childs_put(bucket, child):
    r2, clock = rep.R2(), {"ms": 0}
    pub = rep._pub(r2, clock, 42, snapshot=True, snap_child=child, snap_spawn=mfp._thread_spawn)

    def idle():
        end = time.time() + 60
        while time.time() < end:
            with pub._snap_lock:
                if not pub._snap_working and not pub._snap_q:
                    return True
            time.sleep(0.01)
        return False
    _drive(pub, clock, 0)
    assert idle()
    (bucket / "how").write_text("slow")
    _drive(pub, clock, 1)
    end = time.time() + 30
    while not (bucket / "inside").exists() and time.time() < end:
        time.sleep(0.01)
    frames = [mf.maybe_gunzip(r2.objects[f"live1m/{rep.DAY}/{hhmm}.bin"]) for hhmm in ("0950", "0951")]
    pub._snap_reset(frames)                                       # a repair changed the day while it was being written
    assert idle()
    stale = [k for k in _written(bucket) if f"snap-{rep.S0 + 1:04d}-" in k]
    assert len(stale) == 1 and pub.deletes == stale and pub._snap_done is None and pub.snap_meta is None
    (bucket / "how").unlink()
    _drive(pub, clock, 2)
    assert idle()
    pub.encode_pending()
    pub.flush_uploads()
    assert [f["seq"] for f in _heads_are_whole(bucket, r2)["frames"]] == [rep.S0 + k for k in range(3)]


@pytest.mark.parametrize("which", ["every one", "one in the middle"])
def test_c7_a_frame_the_child_cannot_follow_turns_it_off_for_the_day(which, bucket, child, monkeypatch):
    """One in the middle: the child could go on with the frames after it, and its file would have a hole nobody knows of."""
    real, seen = mfp._ChildWriter.add_frame, []

    def cut(self, raw):
        seen.append(1)
        return real(self, raw[:40] if which == "every one" or len(seen) == 2 else raw)
    monkeypatch.setattr(mfp._ChildWriter, "add_frame", cut)
    r2, clock = rep.R2(), {"ms": 0}
    pub = rep._pub(r2, clock, 42, snapshot=True, snap_child=child)
    for k in range(3):
        _drive(pub, clock, k)
    head = rep._head(r2)
    assert pub.stats["snap_off"].startswith("frame: ") and head["seq"] == rep.S0 + 2 and head["snap"] is None
    assert [int(k.split("snap-")[1][:4]) - rep.S0 for k in _written(bucket)] == ([] if which == "every one" else [0])
    assert child.losses == 0 and "snap_child_lost" not in pub.stats


@pytest.mark.parametrize("how", ["refuse", "raise"])
def test_c7_a_put_that_fails_costs_that_snapshot_alone(how, bucket, child):
    r2, clock = rep.R2(), {"ms": 0}
    pub = rep._pub(r2, clock, 42, snapshot=True, snap_child=child)
    for k in range(5):
        if k == 2:
            (bucket / "how").write_text(how)
        if k == 3:
            (bucket / "how").unlink()
        _drive(pub, clock, k)
        _heads_are_whole(bucket, r2)
    assert pub.stats["snap_put_errors"] == 1 and "snap_off" not in pub.stats and child.losses == 0
    assert any("the bucket is away" in w for w in _last_warning) == (how == "raise")
    pub.encode_pending()
    pub.flush_uploads()
    assert _heads_are_whole(bucket, r2)["seq"] == rep.S0 + 4
    assert [int(k.split("snap-")[1][:4]) - rep.S0 for k in _written(bucket)] == [0, 1, 3, 4]


# ── C8: never without its parent ─────────────────────────────────────

@linux
@pytest.mark.parametrize("end", ["it stops", "it is killed"])
def test_c8_the_child_ends_with_its_parent(end, bucket):
    src = ("import os, sys, time\n"
           "from api.services import minute_frame_publisher as mfp\n"
           "from tests.test_minute_snapshot_child import bucket_put\n"
           "if __name__ == '__main__':\n"
           "    c = mfp.SnapChild(bucket_put); c.say('day', 20261118, 1); c.ask('write', 'live1m/', 1)\n"
           "    print(c._proc.pid, flush=True)\n"
           + ("    sys.exit(0)\n" if end == "it stops" else "    time.sleep(60)\n"))
    script = bucket / "parent.py"
    script.write_text(src)
    p = subprocess.Popen([sys.executable, str(script)], cwd=str(REPO), env={**os.environ, "PYTHONPATH": str(REPO)},
                         stdout=subprocess.PIPE, text=True)
    pid = int(p.stdout.readline())
    if end == "it is killed":
        assert not _gone(pid, 0.3)
        p.kill()
    p.wait(30)
    assert _gone(pid)


# ── C9: the switch, and the wiring ────────────────────────────────────

@pytest.mark.parametrize("value,on", [(None, True), ("1", True), ("0", False), ("off", False)])
def test_c9_the_switch(value, on, monkeypatch):
    monkeypatch.setenv("MINUTE_FRAMES_WITH_DAILY", "0")
    monkeypatch.setenv("MINUTE_FRAMES_REPAIR", "0")
    monkeypatch.delenv("MINUTE_FRAMES_SNAPSHOT", raising=False)
    monkeypatch.delenv("MINUTE_FRAMES_SNAP_CHILD", raising=False)
    if value is not None:
        monkeypatch.setenv("MINUTE_FRAMES_SNAP_CHILD", value)
    mfp._reset_for_tests()
    try:
        pub = mfp.publisher()
        assert (pub.snap_child is not None) is on
        if on:                                                    # the bucket's own put, by name; and nothing runs yet
            assert pub.snap_child._put is mfp._default_put and pub.snap_child._proc is None
            monkeypatch.setenv("MINUTE_FRAMES_SNAPSHOT", "0")     # no snapshot: no process for it either
            mfp._reset_for_tests()
            assert mfp.publisher().snap_child is None
    finally:
        mfp._reset_for_tests()


def test_c9_a_new_day_says_nothing_to_the_child_on_the_loop(bucket, child):
    """`start_day` runs on the reader's loop: it may only queue; the child hears of a day with the worker's first frame."""
    r2, clock = rep.R2(), {"ms": 0}
    jobs = []
    pub = rep._pub(r2, clock, 42, snapshot=True, snap_child=child, snap_spawn=jobs.append)
    _drive(pub, clock, 0)
    assert child._proc is None and len(jobs) == 1
    jobs.pop(0)()
    assert child._proc is not None
