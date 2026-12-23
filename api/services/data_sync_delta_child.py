"""Build one bars delta in a process of its own (started by `data_sync._delta_tarball_in_child`, on the worker).

WHY (measured on the worker 2026-12-23). The export makes about 100,000 small index reads, and each one takes the
interpreter lock again. Beside the prewarm's busy threads every take waited: one delta took 8,849 s instead of about
600 s, and after a restart one had written 27 MB in 25 minutes. The same reads from a separate process, at the same
moment on the same disk: 250 tickers in 5.0 s, about 270 s for all 13,566.

    python -m api.services.data_sync_delta_child <out.tar.gz> <now|-> <rev_floor_ms> <parent pid>

The one thing the export reads from the worker's memory is the store's wholesale-change floor, which may not be
flushed yet: it is passed in. Everything else is read from bars.db (WAL: committed rows, as the in-process export saw).
"""
from __future__ import annotations

import os
import sys

EXIT_OK = 0
#: Nothing in the window: the caller ships nothing, as before.
EXIT_EMPTY = 3
#: The built delta failed the integrity gate: refused, never retried in process.
EXIT_REFUSED = 4


def main(argv: list) -> int:
    out, now, floor, parent = argv[0], argv[1], float(argv[2]), int(argv[3])
    from api.jobs_main import _pdeathsig
    if _pdeathsig() and os.getppid() != parent:        # the worker died before the signal was armed
        return 1
    from api.services import bars_sqlite, data_sync
    bars_sqlite._mem_floors[bars_sqlite.REV_FLOOR_KEY] = max(
        float(bars_sqlite._mem_floors.get(bars_sqlite.REV_FLOOR_KEY, 0.0)), floor)
    try:
        data = data_sync._make_delta_tarball(now=None if now == "-" else int(now))
    except data_sync.SnapshotIntegrityError as e:
        print(f"[data_sync] delta refused in its own process: {e}", file=sys.stderr, flush=True)
        return EXIT_REFUSED
    if not data:
        return EXIT_EMPTY
    with open(out, "wb") as fh:
        fh.write(data)
    return EXIT_OK


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
