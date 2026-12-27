"""What a scan reads off the LEADER's memory, kept where every web process can read it (2026-12-24).

WHY. The web service runs several processes and one of them, the leader, does all the background work. Every Screener
request went to it, so an evening of vendor reads and garbage collection there held up a member's first list: 45 first
opens at 20:08 ET took 2.1 s in the middle and 15.6 s at worst, the other processes idle. A scan is a read of files on
the volume, except for two facts the leader alone holds:

  * the live sweep's last receipt and the columns it measured itself recomputing (`live_tier`), which say what on the
    page is live and as of when;
  * the buyout set (`query._deal_excludes`), which the leader already saves to the volume after each build.

So the leader writes the first here after each cycle, and a follower that finds the second old leaves a note here, which
the leader reads on its next tick (`query.refresh_what_was_asked_for`). A follower never builds, sweeps or refreshes.

The files live in RAM beside the coins' (`crypto_mirror`), so a new container starts with none and a follower that finds
none hands the request to the leader. With one process nothing is written or read. Never raises.
"""
from __future__ import annotations

import json
import logging
import os

_log = logging.getLogger("uvicorn.error")
_KEPT: dict = {}        # path -> (identity of the file, what it said): one parse per write, not one per scan
_SAID: set = set()      # names whose write has failed once (one line, not one every half minute)


def _role() -> str:
    from api.services import web_roles
    return web_roles.role()


def on_follower() -> bool:
    return _role() == "follower"


def _root() -> str:
    if os.path.isdir("/dev/shm"):
        return "/dev/shm/uct-screener"
    return os.path.join(os.environ.get("DATA_DIR", "/data"), "screener_shared")


def put(name: str, said: dict) -> None:
    """The leader's fact, whole or not at all. Nothing with one process, or on a follower."""
    if _role() != "leader":
        return
    try:
        os.makedirs(_root(), exist_ok=True)
        path = os.path.join(_root(), name + ".json")
        with open(path + ".tmp", "w", encoding="utf-8") as fh:
            json.dump(said, fh)
        os.replace(path + ".tmp", path)
    except Exception as e:                                  # noqa: BLE001 - followers then hand scans to the leader
        if name not in _SAID:
            _SAID.add(name)
            _log.warning("[screener-shared] %s not written: %s: %s", name, type(e).__name__, e)


def get(name: str):
    """What the leader last said under this name, or None (nothing yet, or not readable)."""
    path = os.path.join(_root(), name + ".json")
    try:
        st = os.stat(path)
        identity = (st.st_mtime_ns, st.st_size, st.st_ino)
        kept = _KEPT.get(path)
        if kept is None or kept[0] != identity:
            with open(path, encoding="utf-8") as fh:
                kept = _KEPT[path] = (identity, json.load(fh))
        return kept[1]
    except (OSError, ValueError):
        return None


def ask(name: str) -> None:
    """A follower's note to the leader: this one is due. One note however many scans leave it."""
    if not on_follower():
        return
    try:
        path = os.path.join(_root(), "want-" + name)
        if not os.path.exists(path):
            os.makedirs(_root(), exist_ok=True)
            with open(path, "w", encoding="utf-8"):
                pass
    except OSError:
        pass


def asked(name: str) -> bool:
    """The leader's side: was this asked for since the last look? Looking takes the note down."""
    if _role() != "leader":
        return False
    try:
        os.remove(os.path.join(_root(), "want-" + name))
        return True
    except OSError:
        return False
