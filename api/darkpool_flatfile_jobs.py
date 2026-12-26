"""Where and when the all-symbols dark-pool pass runs: a process of its OWN, started by web's jobs process.

WHY (measured on production 2026-12-25). The daily scan (`darkpool_flatfile_ingest`: tens of millions of rows of pure
Python) ran as a thread of web's LEADER at 11:45 ET, in market hours, beside every member request. It read 10.4 million
rows in 12 minutes there, so a full day took over an hour; loop freezes roughly tripled while it ran; every deploy in
that hour ended it, a broken download ended it, and nothing tried again. 60 of the 120 sessions we held had only the
~320 watched names, and no alert said so.

HOW
  * A CHILD PROCESS (the pattern of `screener/scan_sweep_jobs.py`): its own interpreter, a lower CPU priority, its
    memory handed back at the end. It dies with the process that started it, and then its day is simply still owed.
  * WHAT IS OWED is read from the store, never from a clock slot: `darkpool_flatfile_days` has a line for each session
    whose file was read. `pick` gives the newest session without one, so a restart, a failure or a day the vendor was
    late costs a wait (`retry_wait`), not the day.
  * WHEN: a session's file is out during the following night (121 files looked at: all but three by 05:30 ET), so the
    newest sessions are read from READY_ET on, before the open. Older sessions without their pass are filled in
    at NIGHT_ET only: every write makes the leader's dark-pool windows rebuild on their next read.

WEB_JOBS_KEEP=darkpool_flatfile puts it back on the leader's hourly look (`leader_tick`), still as a child process.
"""
from __future__ import annotations

import datetime
import json
import logging
import os
import pathlib
import subprocess
import sys
import tempfile
import threading
import time
from typing import Callable, Optional

logger = logging.getLogger(__name__)

JOB_NAME = "darkpool_flatfile"

#: From this New York time on the day after a session, its file is looked for.
READY_ET = datetime.time(3, 0)
#: The newest sessions are read as soon as they are ready; anything older waits for these New York hours.
RECENT = 5
NIGHT_ET = (1, 4)
#: How many sessions back a missing pass is still made up. The store keeps 120 (`prune_old_data`).
HELD = 115
#: ⛔ Never earlier than this: the prints stored before it came from another source, with another message on each, so the
#: store's own duplicate check would not know the vendor file's copy of the same print and would keep both.
FIRST_DAY = datetime.date(2026, 7, 24)
#: A session stored before this record existed is taken as done when it holds this many tickers (the watched names alone
#: are ~140-340, a full pass 600 or more) AND fewer prints than the old code's write batch: a run that broke after a
#: batch left at least that many, and cannot be told from a whole one.
FULL_TICKERS = 500
OLD_BATCH = 5000

#: The first look after a start, so a deploy's own work goes first; then the time between looks.
BOOT_DELAY_S = 300.0
POLL_S = 600.0
#: The longest a run may take for each of its days before it is taken as stuck.
MAX_DAY_S = 2 * 3600
NICE = 10

_ROOT = pathlib.Path(__file__).resolve().parents[1]
#: One child at a time in this process, whoever asks.
_one = threading.Lock()


def _et():
    from api.darkpool_massive_ingest import ET
    return ET


def now_et() -> datetime.datetime:
    return datetime.datetime.now(_et())


def retry_wait(tries: int) -> float:
    """Seconds to leave a session alone after its run number `tries` did not finish it: half an hour more each time,
    at most half a day. It is never given up while the store holds it."""
    return min(1800.0 * max(1, tries), 12 * 3600.0)


def ready_sessions(now: datetime.datetime):
    """The sessions whose file should be out at `now` (New York), newest first: HELD of them, none before FIRST_DAY."""
    from api.services.session_calendar import is_trading_day
    d = now.date() - datetime.timedelta(days=1 if now.time() >= READY_ET else 2)
    n = 0
    while n < HELD and d >= FIRST_DAY:
        if is_trading_day(d):
            n += 1
            yield d
        d -= datetime.timedelta(days=1)


def pick(now: Optional[datetime.datetime] = None) -> Optional[datetime.date]:
    """The session to read now, or None. Newest first; one that failed waits its turn (`retry_wait`)."""
    from api import darkpool_db as db
    from api.darkpool_flatfile_ingest import _mdyyyy
    now = now or now_et()
    lines = db.flatfile_days()
    night = NIGHT_ET[0] <= now.hour < NIGHT_ET[1]
    for i, day in enumerate(ready_sessions(now)):
        line, old = lines.get(day.isoformat()), i >= RECENT
        if line is None:
            prints, tickers = db.day_size(_mdyyyy(day))
            if tickers >= FULL_TICKERS and prints < OLD_BATCH:
                db.note_flatfile_day(day.isoformat(), True, f"stored before this record: {tickers} tickers")
                continue
        elif line["ok"] or now.timestamp() < line["at"] + retry_wait(line["tries"]):
            continue
        if night or not old:
            return day
    return None


def late(now: datetime.datetime) -> list:
    """The RECENT sessions whose file has been out for a day and is still not in, newest first (data_watch says so once).
    Empty until the first line is written: before that nothing here has had its turn."""
    from api import darkpool_db as db
    lines = db.flatfile_days()
    if not lines:
        return []
    out = []
    for i, day in enumerate(ready_sessions(now - datetime.timedelta(days=1))):
        if i >= RECENT:
            break
        if not (lines.get(day.isoformat()) or {}).get("ok"):
            out.append(day)
    return out


def command(dates: list, dry_run: bool) -> list:
    return [sys.executable, "-m", "api.darkpool_flatfile_jobs", str(os.getpid()), "dry" if dry_run else "write", *dates]


def run_in_child(dates: list, *, dry_run: bool = False, on_line: Optional[Callable] = None,
                 timeout: Optional[float] = None) -> int:
    """Read these sessions (M/D/YYYY) in one process of their own and wait for it. `on_line("phase", text)` and
    `on_line("result", summary)` as it goes. Returns its exit code."""
    # the jobs process keeps its temporary files apart from the leader's (jobs_main._private_tmp); so does its child
    env = dict(os.environ, TMPDIR=tempfile.gettempdir())
    with _one:
        t0 = time.monotonic()
        proc = subprocess.Popen(command(dates, dry_run), cwd=str(_ROOT), env=env, stdin=subprocess.DEVNULL,
                                stdout=subprocess.PIPE, text=True, encoding="utf-8", errors="replace")
        print(f"[darkpool-ff] {', '.join(dates)}: started in process {proc.pid}", flush=True)
        stuck = threading.Timer(timeout or MAX_DAY_S * len(dates), proc.kill)
        stuck.daemon = True
        stuck.start()
        try:
            for line in proc.stdout:
                kind, value = _heard(line)
                if kind is None:
                    print(line.rstrip("\n"), flush=True)
                elif on_line:
                    on_line(kind, value)
            code = proc.wait()
        finally:
            stuck.cancel()
            proc.stdout.close()
        print(f"[darkpool-ff] {', '.join(dates)}: exit {code} after {time.monotonic() - t0:.0f} s", flush=True)
        return code


def _heard(line: str) -> tuple:
    """("phase" | "result", value) of a line the child wrote for its parent; (None, None) for anything else."""
    if line.startswith('{"'):
        try:
            said = json.loads(line)
        except ValueError:
            return None, None
        for kind in ("phase", "result"):
            if kind in said:
                return kind, said[kind]
    return None, None


def attempt(day: datetime.date) -> bool:
    """One session, in a child. True when its file is in. A child that died without a word is noted here, so the same
    session is not started again at once."""
    from api import darkpool_db as db
    from api.darkpool_flatfile_ingest import _mdyyyy
    said: list = []
    code = run_in_child([_mdyyyy(day)], on_line=lambda kind, value: said.append(value) if kind == "result" else None)
    if not said:
        db.note_flatfile_day(day.isoformat(), False, f"the process ended early (exit {code})")
    return bool(said) and bool(said[-1].get("ok")) and said[-1].get("status") != "no_file"


def round_once(now: Optional[datetime.datetime] = None) -> bool:
    """One look, and one session if one is owed. True when it went in, so the next look need not wait."""
    try:
        day = pick(now)
        return day is not None and attempt(day)
    except Exception as e:  # noqa: BLE001 - one bad look never ends the loop
        print(f"[darkpool-ff] this look failed: {type(e).__name__}: {e}", flush=True)
        return False


def loop(*, sleep=time.sleep, once=round_once, looks: Optional[int] = None) -> None:
    sleep(BOOT_DELAY_S)
    while looks is None or looks > 0:
        if not once():
            sleep(POLL_S)
        if looks is not None:
            looks -= 1


def _enabled() -> bool:
    return os.environ.get("DARKPOOL_FLATFILE_ENABLED", "0") == "1"


def start_in_jobs() -> bool:
    """The jobs process's starter (jobs_split.MOVABLE). Nothing while DARKPOOL_FLATFILE_ENABLED is off."""
    if not _enabled():
        print("[darkpool-ff] DARKPOOL_FLATFILE_ENABLED is off, not started", flush=True)
        return False
    threading.Thread(target=loop, name="web-jobs-darkpool-ff", daemon=True).start()
    return True


def leader_tick() -> None:
    """The leader's hourly look: only when the jobs process does not have the task (asked at RUN time)."""
    from api.services import jobs_split
    if not _enabled() or not jobs_split.leader_runs(JOB_NAME):
        return
    while round_once():
        pass


def run_child(parent_pid: int, dates: list, dry_run: bool) -> int:
    """The child's program: these sessions, then exit. It dies with the process that started it (a deploy stops both)."""
    from api.jobs_main import _pdeathsig
    if _pdeathsig() and os.getppid() != parent_pid:      # the parent died before the signal was armed
        return 3
    if hasattr(os, "nice"):
        try:
            os.nice(NICE)
        except OSError:
            pass
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    # credentials never reach a log line: the filter goes on the handler basicConfig just made
    from api.services.log_redaction import install as _install_log_redaction
    _install_log_redaction()
    from api import darkpool_flatfile_ingest as ff

    def say(kind, value):
        print(json.dumps({kind: value}), flush=True)
    for i, day in enumerate(dates, 1):
        at = f"day {i}/{len(dates)} ({day})"
        say("phase", f"{at} starting")
        say("result", ff.run_flatfile_ingest(day, dry_run=dry_run, on_phase=lambda p, at=at: say("phase", f"{at}: {p}")))
    return 0


if __name__ == "__main__":
    sys.exit(run_child(int(sys.argv[1]), sys.argv[3:], sys.argv[2] == "dry"))
