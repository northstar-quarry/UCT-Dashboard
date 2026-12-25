"""The helper process of `own_run`: the nightly sweep's own evaluator over the stocks it is handed, writing nothing.

    python -m api.services.screener.own_run_child <pid of the process that asks>

It dies with the process that started it, and it is the only place of the two that may touch `scan_evaluator`.
"""
from __future__ import annotations

import json
import logging
import os
import sys

log = logging.getLogger(__name__)
NICE = 10
#: stocks looked at to find the newest day held, and the share of them that must have it
LOOKED_AT, HELD_BY = 80, 0.9


def newest_day(stocks: list) -> int:
    """The newest finished market day that nearly every stock has a price for. The clock alone is not enough: for a few hours after
    a close the day is over and its prices are not all in."""
    from api.services import local_bars
    from .own_run import finished_day
    last, seen, n = finished_day(), {}, 0
    for sym in stocks[::max(1, len(stocks) // LOOKED_AT)]:
        days = {int(b["t"]) for b in local_bars.read_bars(sym, "D", 8) if int(b["t"]) <= last}
        n += bool(days)
        for d in days:
            seen[d] = seen.get(d, 0) + 1
    held = [d for d, k in seen.items() if k >= HELD_BY * n]
    if not held:
        raise RuntimeError("no day has prices for the stocks")
    return max(held)


def answer(q: dict) -> dict:
    from . import scan_evaluator, snapshot_builder
    if q["ask"] == "day":
        stocks = sorted({str(s).strip().upper() for s in snapshot_builder._load_universe() if str(s).strip()})
        return {"day": newest_day(stocks), "stocks": stocks}
    got = scan_evaluator.evaluate_one(q["doc"], universe=q["stocks"], as_of=q["day"], mode="on-demand")
    return {**{k: got[k] for k in ("evaluated", "answered", "dropped", "not_computable", "freshness")},
            "hits": {r["symbol"]: r["value"] for r in got["hit_rows"]}, "missed": got["dropped_symbols"][:10]}


def main(parent_pid: int) -> int:
    from api.jobs_main import _pdeathsig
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
    logging.basicConfig(level=logging.WARNING, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    from api.services.log_redaction import install as _install_log_redaction
    _install_log_redaction()
    for line in sys.stdin:
        try:
            got = answer(json.loads(line))
        except Exception as e:                                         # noqa: BLE001 - said to the asker, logged here
            log.exception("[own-rules] a piece failed")
            got = {"error": type(e).__name__}
        out.write(json.dumps(got) + "\n")
        out.flush()
    return 0


if __name__ == "__main__":
    sys.exit(main(int(sys.argv[1])))
