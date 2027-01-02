"""The two tables every list is read from stay in the server's memory (2027-01-02).

⚰️ WHY (production, 2027-01-02). A list reads two tables, 38 MB in some 10,000 small pieces, many of them side by side: a quarter of a
second while they are in memory. The boot thread puts them there once (`snapshot_db.read_into_memory`). But that memory is shared with
every file the server's tasks read, more than 20 GB in ten minutes that night, and 38 MB that were read only once were gone after seven
to eight minutes (measured there, on another file). A single piece from the disk took 1 ms in the median and 10 to 33 ms on average:
the first list after two starts took 14.0 and 23.1 s.

⭐ SO THEY ARE READ AGAIN EVERY MINUTE. Measured beside the other: 38 MB that were read every minute never left. The
file cache is the container's and not a process's, so this runs in web's jobs process (`jobs_main.KEEPERS`), beside no member
request, and serves them all. One statement a table: about 0.2 s, and sqlite3 lets Python's lock go for the whole of it.
WEB_JOBS_KEEP=screener_in_memory switches it off.

⛔ THROUGH SQLITE, NEVER BY OPENING THE FILE: closing any other handle on it drops this process's SQLite locks (`mem_observe`).
"""
from __future__ import annotations

import time

#: Between two reads: a seventh of the time the server kept what nobody used again.
EVERY_S = 60.0
#: The log says it when the disk had to bring at least this much of a read, at most this often.
FROM_DISK_MB = 1.0
SAY_EVERY_S = 600.0

_said: float | None = None


def read_again() -> float | None:
    """One read of both tables: how many megabytes of it the disk had to bring (None where the system does not count them)."""
    global _said
    from api.services.screener import contention_trace_temp, snapshot_db
    before, began = contention_trace_temp.disk_bytes(), time.monotonic()
    read = snapshot_db.read_into_memory()
    after, now = contention_trace_temp.disk_bytes(), time.monotonic()
    if before is None or after is None:
        return None
    mb = (after - before) / 1e6
    if mb >= FROM_DISK_MB and (_said is None or now - _said > SAY_EVERY_S):
        _said = now
        print(f"[screener-memory] {mb:.1f} MB of the tables came from the disk, in {now - began:.1f} s ({read})", flush=True)
    return mb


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
