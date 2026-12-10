"""Some of the extended-hours packs' symbols, read in a clean child process (api/services/ffseed_eth.py `_children`).

    python -m api.services.ffseed_eth_child <workdir> <number>

Started as a nightly pack's child is (ffseed_pack_child: fresh, calm, the parent's read-only state first). It reads the
symbols of `task-<number>.pkl` and writes `out-<number>.pkl`, atomically. Any failure: no out file. It never writes the
store.
"""
from __future__ import annotations

import logging
import os
import pickle
import sys

from api.services.ffseed_pack_child import _calm, load_state


def main(argv) -> int:
    _calm()
    from api.services.log_redaction import configure_process_logging
    configure_process_logging()
    workdir, i = argv[1], argv[2]
    load_state(workdir)
    with open(os.path.join(workdir, f"task-{i}.pkl"), "rb") as fh:
        asof, symbols, n, limit = pickle.load(fh)
    from api.services import ffseed_eth
    got = ffseed_eth.read_part(asof, symbols, n, limit)
    out = os.path.join(workdir, f"out-{i}.pkl")
    with open(out + ".part", "wb") as fh:
        pickle.dump(got, fh, protocol=pickle.HIGHEST_PROTOCOL)
    os.replace(out + ".part", out)
    return 0


if __name__ == "__main__":
    try:
        rc = main(sys.argv)
    except BaseException:  # noqa: BLE001
        logging.getLogger("api.services.ffseed").exception("[ffseed-eth] child failed")
        rc = 1
    sys.stdout.flush()
    sys.stderr.flush()
    os._exit(rc)        # never wait on a background thread a module started
