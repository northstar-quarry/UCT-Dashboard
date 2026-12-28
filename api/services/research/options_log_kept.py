"""The options log's lists, ready on the volume before a member asks for them (2026-12-28).

WHY. The Screener's Options lists are read from the log's newest screen file (45 MB, 147 MB opened) and from about 240
small day files, and every restart of web forgot them: the first member to open the lists waited while the main process
fetched the file, opened it and ranked months of days in Python, beside everything else a restart makes it do. Measured
2026-12-28 15:04Z, seven minutes after a restart: 43 s and 32 s for the two lists a board opens with and 51 s for one
stock's IV percentile, against under 2 s once it was all in place. web restarts many times a day.

WHAT. One keeper (`look`, every LOOK_S) in web's jobs process (`jobs_split`; the leader has it when no jobs process does)
leaves on the volume, in `<DATA_DIR>/options_log_kept/`:
  * the newest SESSIONS screen files, opened (the lists read the newest, a stock's open interest change the newest two),
    each with a count of what its contracts lack (`options_screener.lacking`);
  * the rankings that read every logged day (`options_screener.RANKINGS`, and the Sizzle ranking while it is on);
  * `kept.json`, written last and replaced whole: the one place that says what is there.
Nothing new in the log = one listing, nothing fetched, nothing written. Each look also reads the newest file through, so
that it is in the machine's memory when a list is asked (`_at_hand`).

A request in any web process reads that and nothing else (`Kept`): no listing, no download, no ranking. So a follower
answers the lists too (`web_follower_proxy.FOLLOWER_ROUTES`).

⛔ A FILE IS NEVER TAKEN FROM UNDER A READER. What the last `kept.json` named stays until the one after it, and a file is
never written twice under one name (a screen file is named for its ETag, a ranking for the whole log's).
⛔ A RANKING OF OTHER CODE IS NEVER SERVED (`code`): after a deploy that changed how one is made, the keeper makes it
again. A deploy that did not keeps it.
⛔ NOTHING KEPT CHANGES NOTHING: on a first start the leader reads the log as it always did (`options_screener.own_store`)
and a follower hands the request to the leader (`options_screener.NotHere`).
"""
from __future__ import annotations

import datetime as _dt
import functools
import gzip
import hashlib
import json
import os
import re
import sqlite3
import threading
import time
from contextlib import closing
from typing import Optional

from api.services.research import iv_history
from api.services.research import options_screener as osc

JOB = "options_log_kept"
SESSIONS = 2
LOOK_S = 600.0
FIRST_LOOK_S = 15.0
SAID = "kept.json"
#: A screen file is opened a megabyte at a time with a breath between: the volume is the bars store's too.
CHUNK, BREATH_S = 1 << 20, 0.03
#: Printed, as the other moved tasks do: the jobs process sets up no log, and an INFO line there is dropped.
_say = functools.partial(print, "[options-kept]", flush=True)


def _dir() -> Optional[str]:
    """OPTIONS_LOG_KEPT_DIR, else <DATA_DIR>/options_log_kept. None (nothing is kept) under pytest unless a test names a
    directory, so no suite reads or writes the shared volume."""
    named = os.environ.get("OPTIONS_LOG_KEPT_DIR")
    if named:
        return named
    if os.environ.get("PYTEST_CURRENT_TEST"):
        return None
    return os.path.join(os.environ.get("DATA_DIR", "/data"), JOB)


@functools.lru_cache(maxsize=1)
def code() -> str:
    """The rankings' own source as one mark, the same in every process of a build."""
    from api.services.options_analytics import sizzle
    h = hashlib.sha256()
    for mod in (osc, iv_history, sizzle):
        with open(mod.__file__, "rb") as fh:
            h.update(fh.read())
    return h.hexdigest()[:16]


# ── what a request reads ──────────────────────────────────────────────────────────────────────────────────────────────

class Kept:
    """What the keeper left, as the lists' store."""

    def __init__(self, root: str, said: dict):
        self.root, self.said = root, said
        self._ranked: dict = {}                              # name -> the ranking: one parse a process per `kept.json`

    def screen_sessions(self) -> list:
        return sorted(self.said["screens"])

    def screen_db(self, session: str) -> Optional[str]:
        one = self.said["screens"].get(session)
        return os.path.join(self.root, one["file"]) if one else None

    def lacking(self, session: str) -> Optional[dict]:
        """What this session's contracts lack, or None: counted by other code."""
        return self.said["screens"][session]["lacking"] if self.said["code"] == code() else None

    def ranking(self, name: str) -> Optional[dict]:
        """The ranking of this name, or None: not made, or made by other code."""
        if self.said["code"] != code():
            return None
        if name not in self._ranked:
            file = self.said["rankings"].get(name)
            self._ranked[name] = _read(os.path.join(self.root, file)) if file else None
        return self._ranked[name]


def _read(path: str) -> Optional[dict]:
    try:
        with open(path, encoding="utf-8") as fh:
            return json.load(fh)
    except (OSError, ValueError):
        return None


def _files(said: dict) -> set:
    return {s["file"] for s in said["screens"].values()} | set(said["rankings"].values())


def _whole(root: str, said) -> bool:
    """`kept.json` can be read and every file it names is there, the screen files at their full length."""
    try:
        return (all(os.path.getsize(os.path.join(root, s["file"])) == s["bytes"] for s in said["screens"].values())
                and all(os.path.exists(os.path.join(root, f)) for f in _files(said)))
    except (AttributeError, KeyError, TypeError, OSError):
        return False


_lock = threading.Lock()
_held: dict = {"id": None, "store": None}


def store() -> Optional[Kept]:
    """The lists' store over what is kept, or None when nothing is. Read again only when `kept.json` was replaced."""
    root = _dir()
    if root is None:
        return None
    path = os.path.join(root, SAID)
    try:
        st = os.stat(path)
    except OSError:
        return None
    identity = (path, st.st_mtime_ns, st.st_size, st.st_ino)
    with _lock:
        if _held["id"] != identity:
            said = _read(path)
            _held.update(id=identity, store=Kept(root, said) if _whole(root, said) else None)
        return _held["store"]


# ── the keeper ────────────────────────────────────────────────────────────────────────────────────────────────────────

def _rankings() -> dict:
    from api.services.options_analytics import flags, sizzle
    out = dict(osc.RANKINGS)
    if flags.is_on("OPTIONS_SIZZLE_ENABLED"):
        out[sizzle.NAME] = lambda store=None: sizzle.compute(store=store)
    return out


def _mark(listed: dict, names) -> str:
    """Changes when a file of the log lands or is replaced, when the next day's log is due (a missing day is named from
    then on), and with the rankings' code."""
    today = iv_history._now_et(None).date()
    due = iv_history.expected_sessions((today - _dt.timedelta(days=14)).isoformat())[-1:]
    return hashlib.sha256(json.dumps([sorted(listed.items()), sorted(names), due, code()]).encode()).hexdigest()[:16]


def _at_hand(root: str, said: dict) -> int:
    """Read the newest screen file through. A list reads all of it, and after a restart nothing of it is in memory: the
    volume takes 2 to 4 s to hand the 147 MB over, memory 0.03 s (measured 2026-12-28). Returns how much was read."""
    if not said["screens"]:
        return 0
    with open(os.path.join(root, said["screens"][max(said["screens"])]["file"]), "rb", buffering=0) as fh:
        return sum(iter(lambda: len(fh.read(CHUNK)), 0))


def _write(path: str, said: dict) -> None:
    with open(path + ".part", "w", encoding="utf-8") as fh:
        json.dump(said, fh)
    os.replace(path + ".part", path)


def _bring(own, root: str, session: str, key: str, etag: str, was: dict) -> dict:
    """One session's screen file, opened under a name of its own, and what its contracts lack."""
    file = f"{session}-{hashlib.sha256(etag.encode()).hexdigest()[:12]}.sqlite"
    path = os.path.join(root, file)
    old = was["screens"].get(session) or {}
    if old.get("file") == file and was["code"] == code():
        return old
    if old.get("file") != file:
        client, bucket = own._client()
        client.download_file(bucket, key, path + ".gz.part")
        with gzip.open(path + ".gz.part", "rb") as src, open(path + ".part", "wb") as dst:
            while chunk := src.read(CHUNK):
                dst.write(chunk)
                time.sleep(BREATH_S)
        os.replace(path + ".part", path)
    with closing(sqlite3.connect(f"file:{path}?mode=ro", uri=True)) as con:
        return {"file": file, "bytes": os.path.getsize(path), "lacking": osc.lacking(con)}


def look() -> str:
    """One look at the log, in the one process that has the task. Whatever is new is brought in beside what is there, and
    `kept.json` says so last. Returns what it did."""
    root = _dir()
    if root is None or not osc.is_enabled():
        return "off"
    os.makedirs(root, exist_ok=True)
    was = _read(os.path.join(root, SAID))
    if not _whole(root, was):
        was = {"mark": None, "code": None, "screens": {}, "rankings": {}}
    _at_hand(root, was)                                      # first: a bucket out of reach takes nothing from the lists
    own, rankings = osc.own_store(), _rankings()
    listed = own.listing()
    mark = _mark(listed, rankings)
    if was["mark"] == mark:
        return "unchanged"
    screens = {s: _bring(own, root, s, *where, was)
               for s, where in sorted(osc.screen_files(listed).items())[-SESSIONS:]}
    own.mirror(listed)
    ranked, failed = {}, []
    for name, make in rankings.items():
        try:
            file = f"{re.sub('[^a-z0-9]+', '-', name)}-{mark}.json"
            _write(os.path.join(root, file), make(store=own))
            ranked[name] = file
        except Exception as e:  # noqa: BLE001 - one ranking's failure holds up neither the lists nor the others
            failed.append(name)
            _say(f"{name} was not ranked: {type(e).__name__}: {e}")
            if was["code"] == code() and name in was["rankings"]:
                ranked[name] = was["rankings"][name]
    now = {"mark": None if failed else mark, "code": code(), "screens": screens, "rankings": ranked}
    _write(os.path.join(root, SAID), now)
    for name in set(os.listdir(root)) - _files(now) - _files(was) - {SAID}:
        try:
            os.remove(os.path.join(root, name))
        except OSError:
            pass
    did = f"{', '.join(screens) or 'no session'} and {len(ranked)} rankings kept"
    return f"{did}, to be tried again" if failed else did


_started = False


def start() -> None:
    """The keeper's loop, once per process: in web's jobs process, or on the leader when it has the task."""
    global _started
    if _started:
        return
    _started = True
    from api.services import bars_cpu_pin

    def _loop():
        time.sleep(FIRST_LOOK_S)
        while True:
            began = time.monotonic()
            try:
                did = look()
                if did not in ("off", "unchanged"):
                    _say(f"{did} in {time.monotonic() - began:.1f} s")
            except Exception as e:  # noqa: BLE001 - what is kept stays served; the next look tries again
                _say(f"the look failed: {type(e).__name__}: {e}")
            time.sleep(LOOK_S)
    bars_cpu_pin.background_thread(_loop, "options-log-kept").start()
