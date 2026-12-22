"""(2026-12-22) A few symbols' STORED intraday bars and the time each one's feed is PROVEN through: what bars-api answers
web's alert evaluator (`GET /internal/stored-bars`, `alert_other_symbols`).

⛔⛔ THE STORE ONLY. Nothing here asks the vendor or queues anything that would, whatever symbol is named: not
`bars_live_store.covered` (an uncovered symbol joins its repair queue, which fetches), not `bars_fetch.get_bars` (fetches a
stale tail). Only `proven_through_s`, `covers` and SQLite reads.

* The proof is read BEFORE the rows, so the rows are never older than what is claimed of them.
* 15m / 30m / 60m are built here from the stored 5m (`bars_fetch._resample_derived`, the rule the stored ones are derived
  by), because a stored one is only brought up to the live 5m when a member reads it. They carry the 5m's proof.
"""
from __future__ import annotations

import time
from typing import Any, Dict, List, Sequence

TFS = ("1", "5", "15", "30", "60")
MAX_SYMBOLS = 12
#: the most rows one symbol is answered with, the newest kept
MAX_ROWS = 5000
#: how far back a read may start, whatever is asked
MAX_DAYS = 90


def _rows(sym: str, tf: str, since: int) -> List[tuple]:
    from api.services import bars_fetch, bars_sqlite
    if tf in ("1", "5"):
        return bars_sqlite.get_bars_since(sym, tf, since - 1)
    # the first bucket the live 5m covers whole; anything older is the stored series
    floor = bars_fetch._live_window_floor()
    first = bars_fetch._derived_bucket_start(tf, max(since, floor))
    if first < floor:
        first = bars_fetch._derived_bucket_start(tf, floor + int(tf) * 60)
    base = [{"t": int(t), "o": o, "h": h, "l": lo, "c": c, "v": v}
            for t, o, h, lo, c, v in bars_sqlite.get_bars_since(sym, "5", first - 1) if None not in (o, h, lo, c)]
    built = bars_fetch._resample_derived("15", base)
    if tf != "15":
        built = bars_fetch._resample_derived(tf, built)
    older = [r for r in bars_sqlite.get_bars_since(sym, tf, since - 1) if r[0] < first] if since < first else []
    return older + [(b["t"], b["o"], b["h"], b["l"], b["c"], b["v"]) for b in built]


def read(tf: str, symbols: Sequence[str], since: int) -> Dict[str, Any]:
    """``{"tf", "since", "symbols": {SYM: {"covered", "through", "bars": [[t, o, h, l, c, v], ...]}}}``: each symbol's stored
    bars from ``since`` on, the time (unix s) its feed is proven through (None: not proven), and whether this tier keeps it."""
    from api.services import bars_live_store
    since = max(int(since), int(time.time()) - MAX_DAYS * 86400)
    out: Dict[str, Any] = {}
    for sym in symbols:
        covered = bars_live_store.covers(sym)
        through = bars_live_store.proven_through_s(sym, "1" if tf == "1" else "5") if covered else None
        out[sym] = {"covered": covered, "through": through,
                    "bars": [list(r) for r in _rows(sym, tf, since)[-MAX_ROWS:]] if covered else []}
    return {"tf": tf, "since": since, "symbols": out}
