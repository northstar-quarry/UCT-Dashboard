"""What a screen found on each past session: how many stocks, which were new that day and which had gone
(`POST /api/screener/days`, a Screener board's "Matches by day").

⛔ COUNTED BY THE PAST-DAY SCAN ITSELF (`asof_scan.passing_on` over the history archive), so a day's count is the number
of rows the same list shows when it is put on that day. Nothing in this file decides whether a stock passes.

⛔ NEVER IN THE WEB PROCESS. A day is some 70 ms of Python over ten thousand rows, and a quarter of days is seconds that
every other member's request would wait behind. One child process counts, at low priority; the web process reads what has
been written down and says how many days are still to come.

⭐ A PAST DAY DOES NOT CHANGE, SO IT IS COUNTED ONCE. The answer is kept on disk per screen, with the stamp of the archive's
copy of that session and of the one before it: a republished session is counted again, a screen nobody opens costs nothing.

⛔ THE ARCHIVE WAS NOT ONE SIZE. A session rebuilt from history held about 3,550 stocks and a nightly one about 10,700
(read off production 2026-12-23), and the same screen found 129 on Dec 2 and 86 on Dec 18 for that reason alone. A session
that is not LIKE the one before it says so (`cut`): nothing is new or gone across that line, and the picture draws it.
"""
from __future__ import annotations

import hashlib
import json
import logging
import os
import pathlib
import subprocess
import sys
import threading
import time
from bisect import bisect_left
from collections import OrderedDict
from datetime import date, timedelta
from functools import lru_cache

log = logging.getLogger(__name__)

#: A day whose copy could not be read is a gap for this long, then asked again.
AGAIN_S = 600.0
#: Part of every key: a change to how a day is counted counts them all again.
VERSION = 7                 # 2 (12-29): foreign companies' money as `asof_money` corrects it; 3: every past size; 4, 5: a lost night's;
                            # 6 (12-30): a fund's size on a rebuilt day; 7 (01-01): a renamed company once (`asof_scan.stocks`)
#: How far back a member may look, in sessions: a month, a quarter, half a year, a year.
LOOKS = (21, 63, 126, 252)
#: Names kept for each day and side. The counts are always whole.
MAX_NAMES = 40
#: Two sessions can be compared when the smaller holds at least this share of the larger one's stocks.
LIKE = 0.8
#: Sessions counted in one go, so two members' screens take turns.
CHUNK = 6
#: A screen is counted while somebody is still asking for it. The page asks about once a second.
WANTED_S = 15.0
#: The child is stopped after this long with nothing to count.
IDLE_S = 600.0
#: One chunk may take this long (the first one fetches its sessions).
CHUNK_TIMEOUT_S = 90.0
#: After a failure the next question within this long hears about it; a later one tries again.
FAILED_S = 4.0
MAX_JOBS = 60
KEEP_IN_MEMORY = 64
KEEP_ON_DISK = 400
NICE = 10

_ROOT = pathlib.Path(__file__).resolve().parents[3]


# ── what is asked ─────────────────────────────────────────────────────────────

def asked(spec: dict) -> dict:
    """The part of a screen that decides which stocks are on it. Its order, columns and page do not."""
    return {k: spec[k] for k in ("filters", "logic", "rank") if (spec or {}).get(k)}


def key_of(ask: dict) -> str:
    return hashlib.sha256(json.dumps([VERSION, ask], sort_keys=True, default=str).encode()).hexdigest()[:32]


@lru_cache(maxsize=16)
def _sessions_upto(last: int, n: int) -> tuple:
    """The `n` market sessions up to and with `last`, ascending, from the exchange calendar: a session the archive does
    not hold is a gap in the picture, never a day that did not happen."""
    from api.services import pine_financial as pf
    d, out = date(last // 10000, last // 100 % 100, last % 100), [last]
    while len(out) < n:
        d -= timedelta(days=1)
        if pf._session_close_utc(d) is not None:
            out.append(d.year * 10000 + d.month * 100 + d.day)
    return tuple(reversed(out))


def _before(avail: list, session: int):
    i = bisect_left(avail, session)
    return avail[i - 1] if i > 0 else None


def answer(spec: dict, look: int) -> dict:
    """{days: [{d, n, of, new, gone, news, gones, since, cut}], left, live?, refused?, failed?}, oldest day first.

    `n` is None on a day the archive lacks or cannot answer, and with `wait` on one still to be counted. `left` is how many
    of those there are: the caller asks again while it is above zero, and asking is what keeps the counting going. `live`:
    the day today's list still shows (no newer session has begun), which cannot be opened as a past day."""
    from . import asof_archive, asof_scan
    if look not in LOOKS:
        raise ValueError(f"Choose one of {', '.join(str(n) for n in LOOKS)} days.")
    avail = asof_archive.available_sessions()
    newest = next((s for s in (asof_archive.load(a) for a in reversed(avail[-3:])) if s is not None), None)
    if newest is None:
        raise ValueError("Past days are still being prepared. Try again soon.")
    ask = asked(spec)
    refused = asof_scan.refusals(ask, asof_scan.history_columns(newest))
    if refused:
        return {"days": [], "left": 0, "refused": refused}
    key, have = key_of(ask), set(avail)
    kept, days, todo = _records(key), [], []
    for s in _sessions_upto(avail[-1], look):
        day = {"d": asof_scan.ymd_text(s), "n": None}
        days.append(day)
        if s not in have:
            continue
        rec = kept.get(str(s))
        if rec is None or rec.get("at") != _stamp(avail, s) or time.time() > rec.get("again", float("inf")):
            day["wait"] = True
            todo.append(s)
        else:
            day.update({k: v for k, v in rec.items() if k not in ("at", "again")})
    out = {"days": days, "left": len(todo)}
    if avail[-1] >= _latest_session(avail[-1]):
        out["live"] = asof_scan.ymd_text(avail[-1])
    if todo and not _want(key, ask, todo[::-1]):
        out["failed"] = True
    return out


def _latest_session(newest: int) -> int:
    """The newest session with prices. When that cannot be read, the archive's own newest day is still today's list."""
    from . import asof_scan
    try:
        return asof_scan.latest_session()
    except Exception as e:
        log.warning("[match_days] the newest session could not be read: %s", e)
        return newest


def _stamp(avail: list, session: int) -> list:
    """Which copies a day was counted from: its own and the one it is compared with."""
    from . import asof_archive
    before = _before(avail, session)
    return [asof_archive.published_at(session), before, asof_archive.published_at(before) if before else None]


# ── what has been counted ─────────────────────────────────────────────────────

_KEPT: "OrderedDict[str, dict]" = OrderedDict()
_LOCK = threading.Condition()
_WRITES = [0]


def _dir() -> str:
    from . import asof_archive
    d = os.path.join(os.path.dirname(os.path.abspath(asof_archive.cache_dir())), "screener_days")
    os.makedirs(d, exist_ok=True)
    return d


def _records(key: str) -> dict:
    """{session text: record} of one screen: this process's copy, else the disk's."""
    with _LOCK:
        if key in _KEPT:
            _KEPT.move_to_end(key)
            return dict(_KEPT[key])
    try:
        with open(os.path.join(_dir(), f"{key}.json"), encoding="utf-8") as f:
            rec = json.load(f)
        rec = rec if isinstance(rec, dict) else {}
    except (OSError, ValueError):
        rec = {}
    with _LOCK:
        rec = _KEPT.setdefault(key, rec)
        while len(_KEPT) > KEEP_IN_MEMORY:
            _KEPT.popitem(last=False)
        return dict(rec)


def _keep(key: str, new: dict) -> None:
    records = {**_records(key), **new}
    with _LOCK:
        _KEPT[key] = records
    path = os.path.join(_dir(), f"{key}.json")
    tmp = f"{path}.{os.getpid()}.{threading.get_ident()}.part"
    try:
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(records, f, separators=(",", ":"))
        os.replace(tmp, path)
    except OSError:                     # a full disk costs a recount after a restart, never the answer
        log.warning("[match-days] %s could not be written", key, exc_info=True)
    _WRITES[0] += 1
    if _WRITES[0] % 50 == 1:
        _prune()


def _prune() -> None:
    """The screens opened longest ago go first."""
    try:
        files = sorted((e for e in os.scandir(_dir()) if e.is_file()), key=lambda e: e.stat().st_mtime, reverse=True)
        for e in files[KEEP_ON_DISK:]:
            os.unlink(e.path)
    except OSError:
        log.warning("[match-days] prune failed", exc_info=True)


# ── the counting (one thread here, one child process) ─────────────────────────

_JOBS: "OrderedDict[str, dict]" = OrderedDict()     # in turn order: the one at the front is next
_FAILED: dict = {}
_THREAD: list = [None]


def _start() -> threading.Thread:
    thread = threading.Thread(target=_run, name="match-days", daemon=True)
    thread.start()
    return thread


def _want(key: str, ask: dict, todo: list) -> bool:
    """Count these sessions (newest first) while somebody asks. False just after counting this screen failed."""
    now = time.monotonic()
    with _LOCK:
        if now - _FAILED.get(key, -1e9) < FAILED_S:
            return False
        _FAILED.pop(key, None)
        job = _JOBS.setdefault(key, {"ask": ask})
        job.update(todo=todo, asked=now)
        while len(_JOBS) > MAX_JOBS:
            _JOBS.pop(min(_JOBS, key=lambda k: _JOBS[k]["asked"]))
        if _THREAD[0] is None:
            _THREAD[0] = _start()
        _LOCK.notify_all()
    return True


def _next():
    """(key, ask, sessions) of the next chunk, or None once there has been nothing to do for `IDLE_S`."""
    with _LOCK:
        idle_from = time.monotonic()
        while True:
            now = time.monotonic()
            for k in [k for k, j in _JOBS.items() if not j["todo"] or now - j["asked"] > WANTED_S]:
                del _JOBS[k]
            if _JOBS:
                key = next(iter(_JOBS))
                _JOBS.move_to_end(key)
                return key, _JOBS[key]["ask"], _JOBS[key]["todo"][:CHUNK]
            if now - idle_from >= IDLE_S:
                _THREAD[0] = None
                return None
            _LOCK.wait(IDLE_S)


def _run(child=None) -> None:
    from . import asof_archive
    child = child or Child()
    try:
        while (job := _next()) is not None:
            key, ask, sessions = job
            try:
                avail = asof_archive.available_sessions()
                stamps = {s: _stamp(avail, s) for s in sessions}
                got = child.count(ask, sessions)
                _keep(key, {str(s): {**got[str(s)], "at": stamps[s]} for s in sessions})
                with _LOCK:
                    if key in _JOBS:
                        done = set(sessions)
                        _JOBS[key]["todo"] = [s for s in _JOBS[key]["todo"] if s not in done]
            except Exception:                                          # noqa: BLE001 - one screen's failure is its own
                log.exception("[match-days] a screen could not be counted")
                with _LOCK:
                    _JOBS.pop(key, None)
                    _FAILED[key] = time.monotonic()
                    for k in [k for k, at in _FAILED.items() if time.monotonic() - at > FAILED_S]:
                        del _FAILED[k]
    finally:
        child.stop()
        with _LOCK:
            if _THREAD[0] is threading.current_thread():
                _THREAD[0] = None


class Child:
    """The process that counts: one JSON question a line in, one JSON answer a line out. Started when first needed."""

    def __init__(self):
        self.proc, self.told = None, None

    def count(self, ask: dict, sessions: list) -> dict:
        from . import asof_archive
        if self.proc is None or self.proc.poll() is not None:
            self.proc = subprocess.Popen(
                [sys.executable, "-m", "api.services.screener.match_days", str(os.getpid())], cwd=str(_ROOT),
                stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, encoding="utf-8")
            self.told = None
        # What the archive holds is read here and handed on, so a day is counted from the copies it is stamped with.
        seen, question = asof_archive.view(), {"ask": ask, "sessions": sessions}
        if seen["at"] != self.told:
            question["archive"] = seen
        late = threading.Timer(CHUNK_TIMEOUT_S, self.proc.kill)
        late.start()
        try:
            self.proc.stdin.write(json.dumps(question) + "\n")
            self.proc.stdin.flush()
            line = self.proc.stdout.readline()
        finally:
            late.cancel()
        if not line:
            self.stop()
            raise RuntimeError("the counting process ended without an answer")
        self.told = seen["at"]
        got = json.loads(line)
        if "error" in got:
            raise RuntimeError(got["error"])
        return got["days"]

    def stop(self) -> None:
        proc, self.proc = self.proc, None
        if proc is None:
            return
        proc.kill()
        proc.wait()
        for pipe in (proc.stdin, proc.stdout):
            try:
                pipe.close()
            except OSError:
                pass


# ── in the child ──────────────────────────────────────────────────────────────

_STATICS: "OrderedDict[tuple, tuple]" = OrderedDict()
_SETS: "OrderedDict[tuple, tuple]" = OrderedDict()
STATICS_S = 600.0


def _statics(ask: dict) -> dict:
    from . import asof_scan
    cols = tuple(sorted(asof_scan.static_columns(ask)))
    hit = _STATICS.get(cols)
    if hit is None or time.monotonic() - hit[0] > STATICS_S:
        hit = _STATICS[cols] = (time.monotonic(), asof_scan.statics_for(ask))
        while len(_STATICS) > 8:
            _STATICS.popitem(last=False)
    return hit[1]


def _found(ask: dict, session, avail: list):
    """(the stocks on the list that session or None when it cannot say, how many stocks the archive holds of it, whether
    the archive's newest copy was read)."""
    from . import asof_archive, asof_scan
    if session is None:
        return None, 0, True
    published = asof_archive.published_at(session)
    k = (key_of(ask), session, published)
    if k in _SETS:
        return _SETS[k]
    held = asof_archive.load(session)
    if held is None:
        return None, 0, False
    got = asof_scan.passing_on(ask, session, _statics(ask), avail, asof_scan._closes), len(asof_scan.stocks(held, asof_scan._closes)), held.copy_of >= published
    if got[2]:
        _SETS[k] = got
        while len(_SETS) > 4 * CHUNK:
            _SETS.popitem(last=False)
    return got


def count(ask: dict, sessions: list) -> dict:
    """{session text: {n, of, new, gone, news, gones, since} or {n, of, cut} or {n: None}}. `cut`: how many stocks the
    session before held, when the two cannot be compared. `again`: a copy could not be read, so this stands until then."""
    from . import asof_archive, asof_scan
    avail, out = asof_archive.available_sessions(), {}
    for s in sessions:
        before = _before(avail, s)
        (names, of, sure), (old, was_of, was_sure) = _found(ask, s, avail), _found(ask, before, avail)
        rec = out[str(s)] = {"n": None} if names is None else {"n": len(names), "of": of}
        if not (sure and was_sure):
            rec["again"] = time.time() + AGAIN_S
        if names is None or old is None:
            continue
        if min(of, was_of) < LIKE * max(of, was_of):
            rec["cut"] = was_of
            continue
        had, has = set(old), set(names)
        news, gones = [t for t in names if t not in had], [t for t in old if t not in has]
        rec.update(new=len(news), gone=len(gones), news=news[:MAX_NAMES], gones=gones[:MAX_NAMES],
                   since=asof_scan.ymd_text(before))
    return out


def child_main(parent_pid: int) -> int:
    """Answer questions until the asking side goes away. It dies with the process that started it."""
    from api.jobs_main import _pdeathsig
    from . import asof_archive
    if _pdeathsig() and os.getppid() != parent_pid:      # the parent died before the signal was armed
        return 3
    if hasattr(os, "nice"):
        try:
            os.nice(NICE)
        except OSError:
            pass
    # Whatever prints goes to the log: only an answer may reach the pipe the web process reads.
    out = os.fdopen(os.dup(1), "w", encoding="utf-8")
    os.dup2(2, 1)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    from api.services.log_redaction import install as _install_log_redaction
    _install_log_redaction()
    for line in sys.stdin:
        q = json.loads(line)
        try:
            if q.get("archive"):
                asof_archive.follow(q["archive"])
            got = {"days": count(q["ask"], q["sessions"])}
        except Exception as e:                                         # noqa: BLE001 - said to the asker, logged here
            log.exception("[match-days] counting failed")
            got = {"error": type(e).__name__}
        out.write(json.dumps(got) + "\n")
        out.flush()
    return 0


if __name__ == "__main__":
    sys.exit(child_main(int(sys.argv[1])))
