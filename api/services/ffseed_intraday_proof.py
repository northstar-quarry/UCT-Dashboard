"""The reader of the intraday fill pass's proof ledger (ffseed_intraday: THE PROOF), on its own (2026-12-20).

ffseed_intraday writes <DATA_DIR>/ffseed_intraday_complete.json and re-exports everything here; this module only
READS it. It is separate because bars_prewarm reads the proof at boot (`_proven_quiet`), and ffseed_intraday's thread
pools must stay out of bars-api's import graph (tests/test_bars_spawns_leave_serving_cpu.py). Imports nothing that
starts a thread: the standard library, and bars_sqlite only inside `_store_rev`.
"""
from __future__ import annotations

import json
import os
from datetime import date
from typing import Callable, Optional

_LEDGER_FILE = "ffseed_intraday_complete.json"
#: the timeframes the ledger proves: ffseed.GATED_TFS (pinned equal by tests/test_ffseed_intraday_proof.py; not imported,
#: so this module stays free of ffseed's import graph)
PROOF_TFS = ("5", "15", "30", "60")


def _ledger_path() -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), _LEDGER_FILE)


def _empty(asof: date) -> dict:
    return {"v": 1, "asof": asof.isoformat(), "tfs": {tf: {} for tf in PROOF_TFS}}


def load_ledger(asof: date) -> dict:
    """The ledger for `asof`; one for another session, a missing or an unreadable one is EMPTY (nothing
    is known complete)."""
    try:
        with open(_ledger_path(), encoding="ascii") as f:
            led = json.load(f)
        if (isinstance(led, dict) and led.get("v") == 1 and led.get("asof") == asof.isoformat()
                and isinstance(led.get("tfs"), dict)):
            out = _empty(asof)
            for tf in out["tfs"]:
                e = led["tfs"].get(tf)
                if isinstance(e, dict):
                    out["tfs"][tf] = e
            return out
    except Exception:  # noqa: BLE001
        pass
    return _empty(asof)


def _store_rev(sym: str, tf: str) -> int:
    """The store's revision of a series (`bars_sqlite.series_meta`): it changes on every write and when
    the store is replaced wholesale. 0 = no write recorded (or an unreadable store)."""
    from api.services import bars_sqlite
    return int(bars_sqlite.series_meta(sym, tf).get("rev") or 0)


def _holds(entry, sym: str, tf: str, rev: Callable[[str, str], int]) -> bool:
    """A ledger entry is `[revision after the pass's write, first day written, check instant of the rows
    written]` (the instant since 2026-11-22; older entries have two items); it proves the series complete
    while the store's revision is still that one (read only when there is an entry)."""
    return isinstance(entry, list) and len(entry) in (2, 3) and int(entry[0]) == int(rev(sym, tf))


def known_complete(asof: date, *, rev: Callable[[str, str], int] = None,
                   ledger: Optional[dict] = None) -> Callable[[str, str], bool]:
    """`(symbol, timeframe) -> bool`: the pass proved this series complete for `asof` and it has not been
    written since (see ffseed_intraday's module doc). Anything it cannot read answers False."""
    led = ledger if ledger is not None else load_ledger(asof)
    rev = rev or _store_rev

    def complete(sym: str, tf: str) -> bool:
        try:
            s, t = str(sym).upper(), str(tf)
            return _holds(led["tfs"].get(t, {}).get(s), s, t, rev)
        except Exception:  # noqa: BLE001 - unknown is not complete
            return False

    return complete
