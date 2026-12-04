"""UCT Agent program — machine-wide limit on concurrent FULL Agent test suites.

  python tools/agent_suite_lock.py run --who agent-md -- <command …>   # wait for a slot, run, release
  python tools/agent_suite_lock.py status

Why: several Claude sessions share one PC and one node_modules. Three concurrent gate runs once used
~11.8 GB and broke the shared install (CLAUDE.md). At most SLOTS full suites run at once; the rest wait.

Slots are files in C:\\UCT\\.agent-suite-locks (UCT_AGENT_SUITE_LOCK_DIR overrides), created atomically.
A slot whose process is gone, or older than STALE_S, is reclaimed. Stdlib only.

SHARDED + QUICK MODES (2026-11-28, owner: remove the single-run bottleneck without weakening coverage):

  python tools/agent_suite_lock.py shard-run --who <you> [--shards 3] [--slots auto|1|2] [--paths ...]
      FULL coverage. The same `vitest list $AGENT_VITEST_PATHS` file set, cut by CI's time-balanced partition
      (tools/agent_vitest_shards.py) into <= 3 concurrent vitest processes, then reconciled (every file exactly once,
      TOTALS = sum of the shards; any mismatch fails). Holds ordinary slot files, so older copies of this tool see it.
      `--slots auto` takes a second slot only if one is free at that moment and free RAM allows it (each slot = the
      forks one plain run uses), so an idle box finishes faster and a busy one is never oversubscribed.
      Counts as the full run before T2 / merge only when it prints `RECONCILE=OK COVERAGE=FULL RESULT=PASS`.
  python tools/agent_suite_lock.py quick --who <you> [--since origin/master]
      INNER LOOP ONLY: the Agent test files that depend on the files changed since <since>. Prints
      `MODE=related-only COVERAGE=PARTIAL`. NEVER a substitute for the full run required before T2 or merge.

  python tools/agent_suite_lock.py small --who <you> -- <1..5 test files, app-relative>
      A TARGETED run outside the full-suite slots: at most 2 box-wide at once (small-<i>.json tickets), at most 5 files
      (counted after vitest's substring matching), always `--maxWorkers=2 --no-cache` (nothing written under
      node_modules). Use it instead of a raw `npx vitest run <files>`. The cap is per UCT_AGENT_SUITE_LOCK_DIR:
      workers must NOT set that variable (it exists for this tool's own tests); a private lock dir is a private cap.

`run` is unchanged (same arguments, same one-slot behaviour). Every `run` / `shard-run` now appends a line to
<LOCK_DIR>/history.jsonl (who, mode, queued/started/ended, rc), so queue waits are measurable.
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

LOCK_DIR = Path(os.environ.get("UCT_AGENT_SUITE_LOCK_DIR") or r"C:\UCT\.agent-suite-locks")
SLOTS = int(os.environ.get("UCT_AGENT_SUITE_SLOTS") or 2)
STALE_S = 2 * 3600
WAIT_S = 15
POLL_S = 1
TIMEOUT_S = 90 * 60


def _alive(pid: int) -> bool:
    if pid <= 0:
        return False
    if os.name == "nt":
        import ctypes
        k = ctypes.windll.kernel32
        h = k.OpenProcess(0x1000, False, pid)  # PROCESS_QUERY_LIMITED_INFORMATION
        if not h:
            return False
        code = ctypes.c_ulong()
        k.GetExitCodeProcess(h, ctypes.byref(code))
        k.CloseHandle(h)
        return code.value == 259  # STILL_ACTIVE
    try:
        os.kill(pid, 0)
        return True
    except OSError:
        return False


def _read(p: Path) -> dict:
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def _reclaim() -> None:
    for p in LOCK_DIR.glob("slot-*.json"):
        d = _read(p)
        if not d or not _alive(int(d.get("pid", 0))) or time.time() - float(d.get("at", 0)) > STALE_S:
            try:
                p.unlink()
            except OSError:
                pass


def try_acquire(who: str, **extra) -> Path | None:
    """One free slot, or None right now (never waits)."""
    LOCK_DIR.mkdir(parents=True, exist_ok=True)
    _reclaim()
    for i in range(SLOTS):
        p = LOCK_DIR / f"slot-{i}.json"
        try:
            fd = os.open(p, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
        except FileExistsError:
            continue
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump({"who": who, "pid": os.getpid(), "at": time.time(), "cwd": os.getcwd(), **extra}, f)
        return p
    return None


def _tickets() -> list:
    """Live waiting tickets, oldest first (a ticket whose process is gone is removed)."""
    out = []
    for t in LOCK_DIR.glob("ticket-*.json"):
        d = _read(t)
        if not d or not _alive(int(d.get("pid", 0))) or time.time() - float(d.get("at", 0)) > STALE_S:
            try:
                t.unlink()
            except OSError:
                pass
            continue
        out.append(t)
    return sorted(out, key=lambda t: t.name)


def acquire(who: str, **extra) -> Path:
    """Wait for a slot, FIRST COME FIRST SERVED among copies of this tool that take tickets.

    WHY (2026-11-28): with plain 15 s polling, a worker that releases and re-runs grabs the slot it just freed before
    a waiter's next poll; measured that evening, a full run queued 20+ min while one holder re-acquired three times.
    A waiter writes ticket-<ns>-<pid>.json and may take a slot only while fewer live tickets are older than its own
    than there are free slots. Older copies of this tool write no ticket and can still jump the queue; they see the
    same slot files, so the slot ceiling itself never changes."""
    LOCK_DIR.mkdir(parents=True, exist_ok=True)
    t0 = time.time()
    ticket = LOCK_DIR / f"ticket-{time.time_ns():020d}-{os.getpid()}.json"
    ticket.write_text(json.dumps({"who": who, "pid": os.getpid(), "at": time.time()}), encoding="utf-8")
    said = 0.0
    try:
        while True:
            _reclaim()
            free = SLOTS - len(list(LOCK_DIR.glob("slot-*.json")))
            ahead = [t for t in _tickets() if t.name < ticket.name]
            if len(ahead) < free:
                p = try_acquire(who, **extra)
                if p is not None:
                    return p
            if time.time() - t0 > TIMEOUT_S:
                raise SystemExit("timed out waiting for an Agent suite slot")
            if time.time() - said >= WAIT_S:
                said = time.time()
                holders = ", ".join(_read(p).get("who", "?") for p in LOCK_DIR.glob("slot-*.json"))
                print(f"[suite-lock] all {SLOTS} slots busy ({holders}); {len(ahead)} ahead in queue; waiting",
                      flush=True)
            # the HEAD of the queue polls every POLL_S: older copies of this tool (no tickets) poll every 15 s and
            # would otherwise win every freed slot (measured 11-28: 0 ahead, still waiting 40+ min behind them)
            time.sleep(POLL_S if not ahead else WAIT_S)
    finally:
        try:
            ticket.unlink()
        except OSError:
            pass


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("run")
    r.add_argument("--who", required=True)
    r.add_argument("command", nargs=argparse.REMAINDER)
    sub.add_parser("status")
    sr = sub.add_parser("shard-run", help="FULL coverage: the Agent vitest set in <= 3 reconciled shards")
    sr.add_argument("--who", required=True)
    sr.add_argument("--shards", type=int, default=3)
    sr.add_argument("--slots", choices=["auto", "1", "2"], default="auto")
    sr.add_argument("--paths", nargs="+", default=None, help="vitest path filters (default: agent-ci.yml AGENT_VITEST_PATHS)")
    sr.add_argument("--compare", default=None,
                    help="workdir of an UNSHARDED run of the same tree (shard-run --shards 1): counts, tests and "
                         "pass/fail sets must match; a different tree hash is refused")
    sr.add_argument("--workdir", default=None)
    sr.add_argument("--tree", default=None, help="worktree to test (default: this tool's checkout)")
    q = sub.add_parser("quick", help="INNER LOOP ONLY: Agent tests related to changed files (not full coverage)")
    q.add_argument("--who", required=True)
    q.add_argument("--since", default="origin/master")
    q.add_argument("--paths", nargs="+", default=None)
    q.add_argument("--tree", default=None, help="worktree to test (default: this tool's checkout)")
    sm = sub.add_parser("small", help="targeted run of <= 5 test files, 2 forks, no cache; <= 2 box-wide")
    sm.add_argument("--who", required=True)
    sm.add_argument("--tree", default=None, help="worktree to test (default: this tool's checkout)")
    sm.add_argument("files", nargs=argparse.REMAINDER)
    a = ap.parse_args(argv)
    if a.cmd == "status":
        LOCK_DIR.mkdir(parents=True, exist_ok=True)
        _reclaim()
        held = [_read(p) for p in sorted(LOCK_DIR.glob("slot-*.json"))]
        smalls = small_held()
        print(f"small-run tickets: {len(smalls)}/2" + "".join(f" [{d.get('who')}]" for _, d in smalls))
        print(f"{len(held)}/{SLOTS} slots in use" + "".join(f"\n  {d.get('who')} pid={d.get('pid')} since {time.strftime('%H:%M:%S', time.localtime(d.get('at', 0)))}" + (f" mode={d['mode']}" if d.get("mode") else "") for d in held))
        return 0
    if a.cmd == "shard-run":
        return _shard_run(a)
    if a.cmd == "quick":
        return _quick(a)
    if a.cmd == "small":
        return _small(a)
    cmd = a.command[1:] if a.command[:1] == ["--"] else a.command
    if not cmd:
        ap.error("run needs a command after --")
    cmd = command_line(cmd)
    queued = time.time()
    slot = acquire(a.who)
    started, rc = time.time(), None
    try:
        rc = subprocess.call(cmd)
        return rc
    finally:
        try:
            slot.unlink()
        except OSError:
            pass
        _history(a.who, "run", queued, started, rc, slots=1)


_CMD_META = set('&|<>^()%!,;=')


def _cmd_quote(a: str) -> str:
    """One argument for a cmd.exe line that a .cmd's %* hands on to its program (MSVCRT parsing). An argument with a
    space or a cmd metacharacter is double-quoted; embedded quotes are backslash-escaped as list2cmdline does. cmd
    cannot hold a metacharacter safely next to an embedded quote, so that one combination is refused."""
    if '"' in a and _CMD_META & set(a):
        raise SystemExit(f"run: an argument with both a double quote and one of {''.join(sorted(_CMD_META))} cannot "
                         f"pass through a .cmd script safely: {a!r}")
    q = subprocess.list2cmdline([a])
    if q.startswith('"') or not (_CMD_META & set(a)) and a:
        return q
    return '"' + q + '"'


def command_line(cmd: list):
    r"""What subprocess runs for `run`'s command: the list itself, or on Windows for a .cmd/.bat ONE string for cmd.

    Windows: `npx`/`npm` are .cmd scripts CreateProcess cannot start by bare name, so they are resolved and run through
    cmd. Until 2026-11-28 this passed ["cmd", "/c", exe, *args]; subprocess quoted that into
    `cmd /c "C:\Program Files\nodejs\npx.cmd" ... -t "some name"`, and cmd's /c rule (first AND last quote of the line
    stripped when it holds more than two) cut it into 'C:\Program' is not recognized. Now the line is wrapped in ONE
    extra pair of quotes under /s, which strips exactly that pair, and each argument is quoted for cmd (_cmd_quote),
    so it reaches the script's program unchanged. /d skips AutoRun. cmd still expands %VAR% inside quotes."""
    exe = shutil.which(cmd[0]) or cmd[0]
    if os.name == "nt" and exe.lower().endswith((".cmd", ".bat")):
        return 'cmd /d /s /c "' + " ".join(_cmd_quote(x) for x in [exe, *cmd[1:]]) + '"'
    return [exe, *cmd[1:]]


def _history(who: str, mode: str, queued: float, started: float, rc, **extra) -> None:
    """Append one line to <LOCK_DIR>/history.jsonl; never fails the run."""
    try:
        with open(LOCK_DIR / "history.jsonl", "a", encoding="utf-8") as f:
            f.write(json.dumps({"who": who, "mode": mode, "queued": round(queued, 1), "started": round(started, 1),
                                "ended": round(time.time(), 1), "wait_s": round(started - queued, 1), "rc": rc,
                                "cwd": os.getcwd(), **extra}) + "\n")
    except OSError:
        pass


def _release(slots) -> None:
    for p in slots:
        try:
            p.unlink()
        except OSError:
            pass


def _shard_run(a) -> int:
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import agent_suite_shards as sh
    if a.tree:
        sh.set_target(a.tree)
    queued = time.time()
    want_mem = lambda forks: forks * sh.PER_FORK_GB + sh.RESERVE_GB  # noqa: E731
    slots = [acquire(a.who, mode="shard-run")]
    # memory guard (admission): one slot's worth of forks must fit above the reserve, or wait for it
    while sh.free_gb() < want_mem(sh.RUN_FORKS):
        if time.time() - queued > TIMEOUT_S:
            _release(slots)
            raise SystemExit("timed out waiting for free memory")
        print(f"[suite-lock] holding a slot; free RAM {sh.free_gb():.1f} GB < {want_mem(sh.RUN_FORKS):.1f} GB needed; "
              f"waiting {WAIT_S}s", flush=True)
        time.sleep(WAIT_S)
    # the second slot is opportunistic: only when nobody is queued for one (a live ticket) and RAM allows
    waiting = _tickets()
    if a.slots in ("auto", "2") and waiting:
        print(f"[suite-lock] {len(waiting)} waiter(s) queued: not taking a second slot", flush=True)
    if a.slots in ("auto", "2") and not waiting and sh.free_gb() >= want_mem(2 * sh.RUN_FORKS):
        extra = try_acquire(a.who, mode="shard-run")
        if extra is None and a.slots == "2":
            print("[suite-lock] --slots 2: second slot busy; running on one", flush=True)
        if extra is not None:
            slots.append(extra)
    started, rc, summary = time.time(), None, {}
    print(f"[suite-lock] shard-run holds {len(slots)}/{SLOTS} slots (queued {started - queued:.0f}s); "
          f"forks={len(slots) * sh.RUN_FORKS} free RAM {sh.free_gb():.1f} GB", flush=True)
    try:
        rc, summary = sh.shard_run(a.who, a.shards, len(slots) * sh.RUN_FORKS, paths=a.paths, workdir=a.workdir,
                                   compare=a.compare, compared_uses=_compared_uses())
        return rc
    finally:
        _release(slots)
        _history(a.who, "shard-run", queued, started, rc, slots=len(slots), shards=a.shards,
                 full=summary.get("full"), compare_ok=summary.get("compare_ok"), totals=summary.get("totals"),
                 workdir=summary.get("workdir"), peak_commit_gb=summary.get("peak_commit_gb"),
                 tree=summary.get("tree"), t2=summary.get("t2"))


def _quick(a) -> int:
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import agent_suite_shards as sh
    if a.tree:
        sh.set_target(a.tree)
    return sh.quick(a.who, a.since, paths=a.paths, acquire_slot=lambda: acquire(a.who, mode="quick"),
                    acquire_small=lambda: acquire_small(a.who), release=lambda p: _release([p]))


def _compared_uses() -> int:
    """Earlier full SHARDED shard-runs that passed --compare (AUDIT: the first 3 T2 uses each carry one).

    Only runs with shards > 1 count: the rule validates sharding, and a `--shards 1` run compared against another
    `--shards 1` run proves nothing about it (AUDIT-1). A line without a shards count is never counted."""
    n = 0
    try:
        for line in (LOCK_DIR / "history.jsonl").read_text(encoding="utf-8").splitlines():
            try:
                d = json.loads(line)
            except ValueError:
                continue
            if not isinstance(d, dict):
                continue
            shards = d.get("shards")
            sharded = isinstance(shards, int) and not isinstance(shards, bool) and shards > 1
            n += bool(d.get("mode") == "shard-run" and sharded and d.get("full") and d.get("compare_ok")
                      and d.get("rc") == 0)
    except OSError:
        pass
    return n


SMALL_WAIT_S = 3


class SmallTicket:
    """A held small-run ticket: an OS byte-range lock on <LOCK_DIR>/small-<i>.lock, held open for the run.

    AUDIT T2 item 2 (2026-11-28): a ticket is NEVER reclaimed by a waiter. The operating system drops the lock when
    the holding process exits (crash included), so there is no stale-ticket cleanup to race (two waiters deleting
    one dead file and then a fresh one) and no age limit that could take a live run's ticket. small-<i>.json beside
    it is information for `status` only; nothing decides on it."""

    def __init__(self, i: int, fh, info: Path):
        self.i, self.fh, self.info = i, fh, info
        self.name = f"small-{i}.lock"

    def unlink(self) -> None:  # the _release() interface
        try:
            self.info.unlink()
        except OSError:
            pass
        try:
            _unlock(self.fh)
        finally:
            self.fh.close()


def _try_lock(fh) -> bool:
    fh.seek(0)
    try:
        if os.name == "nt":
            import msvcrt
            msvcrt.locking(fh.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(fh.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        return True
    except OSError:
        return False


def _unlock(fh) -> None:
    fh.seek(0)
    try:
        if os.name == "nt":
            import msvcrt
            msvcrt.locking(fh.fileno(), msvcrt.LK_UNLCK, 1)
        else:
            import fcntl
            fcntl.flock(fh.fileno(), fcntl.LOCK_UN)
    except OSError:
        pass


def try_acquire_small(who: str):
    """A free small-run ticket now, or None. The cap (agent_suite_shards.SMALL_SLOTS) is per LOCK_DIR."""
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import agent_suite_shards as sh
    LOCK_DIR.mkdir(parents=True, exist_ok=True)
    for i in range(sh.SMALL_SLOTS):
        fh = open(LOCK_DIR / f"small-{i}.lock", "a+b")
        if not _try_lock(fh):
            fh.close()
            continue
        info = LOCK_DIR / f"small-{i}.json"
        info.write_text(json.dumps({"who": who, "pid": os.getpid(), "at": time.time(), "cwd": os.getcwd(),
                                    "mode": "small"}), encoding="utf-8")
        return SmallTicket(i, fh, info)
    return None


def small_held() -> list:
    """[(i, info)] for tickets whose lock is held right now (probed with a non-blocking lock, released at once)."""
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import agent_suite_shards as sh
    out = []
    for i in range(sh.SMALL_SLOTS):
        p = LOCK_DIR / f"small-{i}.lock"
        if not p.exists():
            continue
        with open(p, "a+b") as fh:
            if _try_lock(fh):
                _unlock(fh)
                continue
        out.append((i, _read(LOCK_DIR / f"small-{i}.json")))
    return out


def acquire_small(who: str) -> SmallTicket:
    """Wait for one of the box-wide small-run tickets. Separate from the full-suite slots, so a targeted run never
    holds a slot that a full run needs."""
    t0 = time.time()
    while True:
        t = try_acquire_small(who)
        if t is not None:
            return t
        if time.time() - t0 > TIMEOUT_S:
            raise SystemExit("timed out waiting for a small-run ticket")
        holders = ", ".join(d.get("who", "?") for _, d in small_held())
        print(f"[suite-lock] both small-run tickets busy ({holders}); waiting {SMALL_WAIT_S}s", flush=True)
        time.sleep(SMALL_WAIT_S)


def _small(a) -> int:
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import agent_suite_shards as sh
    if a.tree:
        sh.set_target(a.tree)
    files = a.files[1:] if a.files[:1] == ["--"] else a.files
    queued = time.time()
    ticket = acquire_small(a.who)
    started, rc, sel = time.time(), None, []
    try:
        rc, sel = sh.small(a.who, files)
        return rc
    finally:
        _release([ticket])
        _history(a.who, "small", queued, started, rc, files=len(sel))


if __name__ == "__main__":
    sys.exit(main())
