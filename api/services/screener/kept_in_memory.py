"""The two tables every list is read from stay in the server's memory (2027-01-02).

⚰️ WHY (production, 2027-01-02). A list reads two tables, 38 MB in some 10,000 small pieces: a quarter of a second while they are in
memory. The boot thread puts them there once (`snapshot_db.read_into_memory`). That night web had started on a machine with an empty
file cache, its other tasks sent more than 20 GB of files through the cache in ten minutes, and a piece that was not in memory took
1 ms, 10 ms on average: the first member to open the Screener after two starts waited 14.0 and 23.1 s.

⭐ SO THEY ARE READ AGAIN EVERY MINUTE. What is used again and again is what the system keeps, and what it drops all the same is back
before the next member asks. The file cache is the container's and not a process's, so this runs in web's jobs process
(`jobs_main.KEEPERS`), beside no member request, and serves them all. One statement a table: about 0.2 s, and sqlite3 lets
Python's lock go for the whole of it. WEB_JOBS_KEEP=screener_in_memory switches it off.

⛔ THROUGH SQLITE, NEVER BY OPENING THE FILE: closing any other handle on it drops this process's SQLite locks (`mem_observe`).
"""
from __future__ import annotations

import time

#: Between two reads. That night the cache turned over in about five minutes.
EVERY_S = 60.0
#: A read that takes longer than this had to go to the disk: the log says so, at most this often.
FROM_DISK_S = 3.0
SAY_EVERY_S = 600.0

_said: float | None = None


def read_again() -> float:
    """One read of both tables: how long it took, in seconds."""
    global _said
    from api.services.screener import snapshot_db
    began = time.monotonic()
    read = snapshot_db.read_into_memory()
    now = time.monotonic()
    took = now - began
    if took > FROM_DISK_S and (_said is None or now - _said > SAY_EVERY_S):
        _said = now
        print(f"[screener-memory] some of the tables had left memory: read again in {took:.1f} s ({read})", flush=True)
    return took


def loop(sleep=time.sleep, rounds: int | None = None) -> None:
    """Wait first: the boot thread reads them at the start."""
    while rounds is None or rounds > 0:
        sleep(EVERY_S)
        try:
            read_again()
        except Exception as e:  # noqa: BLE001 - one failed read never ends the loop
            print(f"[screener-memory] not read: {type(e).__name__}: {e}", flush=True)
        if rounds is not None:
            rounds -= 1


_started = False


def start() -> None:
    """The loop, once per process (`jobs_main.KEEPERS`)."""
    global _started
    if _started:
        return
    _started = True
    from api.services import bars_cpu_pin
    bars_cpu_pin.background_thread(loop, "screener-memory").start()
