"""THE SITE'S OWN CREATED COLUMNS (owner 2026-12-26: "find its reciprocal that we already have for UCT or use our Breadth
creation engine to make it"): breadth series scripts ask for that no stored metric answers, made with the SAME engine a
member's custom Monitor column is made with (`breadth_custom`), and listed in the breadth library for everyone.

  * the RULE is the engine's own grammar, as its checker writes it: nothing is computed here;
  * the HISTORY is the breadth runner's backfill over the point-in-time daily files, like a member's column. A new
    finished session arrives twice: the live engine's last minute at the close (`record_closes`), then the runner's own
    number from the day file, which replaces it (`breadth_custom_backfill.house_once`);
  * a series is PUBLISHED only once its history is held (`ready`), so nobody is offered an empty chart.
"""
from __future__ import annotations

import threading
import time
from typing import Optional

from api.services import breadth_custom_store as store

_UP = {"cmp": [{"field": "price"}, ">", {"field": "prev_close"}]}
_DOWN = {"cmp": [{"field": "price"}, "<", {"field": "prev_close"}]}
_VOLUME = {"UVOL": _UP, "DVOL": _DOWN, "TVOL": None}
_AVERAGES = {f"A{n}": n for n in (5, 20, 50, 100, 150, 200)}
_EXCHANGES = {"NYSE": "nyse", "NASDAQ": "nasdaq", "US": "us"}
_INDEXES = {"SP500": "sp500", "NDX": "ndx", "DOW": "dow"}
#: the S&P 500's sectors, each among itself (a stock's sector is today's: the engine keeps no past ones)
SECTORS = {"MATR": "Basic Materials", "ENRG": "Energy", "FINL": "Financial Services", "INDU": "Industrials",
           "TECH": "Technology", "COMM": "Communication Services", "STPL": "Consumer Defensive", "REAL": "Real Estate",
           "UTIL": "Utilities", "HLTH": "Healthcare", "DISC": "Consumer Cyclical"}
#: (the same shares over NYSE, Nasdaq and every US stock are already stored: `NYSE:A50`, `US:A20` … in `breadth_symbols`)


def _volume_rule(universe: str, when: Optional[dict]) -> dict:
    out = {"measure": "sum", "of": {"field": "volume"}, "universe": universe}
    return {**out, "when": when} if when else out


#: registry id → the rule, exactly as the engine's own `validate` writes it
SERIES: dict = {
    **{f"{x}:{k}": _volume_rule(u, w) for x, u in _EXCHANGES.items() for k, w in _VOLUME.items()},
    **{f"{x}:{k}": {"measure": "pct", "universe": u,
                    "when": {"cmp": [{"field": "price"}, ">", {"field": f"sma_{n}"}]}}
       for x, u in _INDEXES.items() for k, n in _AVERAGES.items()},
    **{f"SP500:{c}:A20": {"measure": "pct", "universe": "sp500", "among": {"is": ["sector", [name]]},
                          "when": {"cmp": [{"field": "price"}, ">", {"field": "sma_20"}]}}
       for c, name in SECTORS.items()},
}

_lock = threading.Lock()
_rules: Optional[dict] = None
_ensured = False
_ready: dict = {"at": 0.0, "ids": frozenset()}
READY_TTL_S = 60


def rules() -> dict:
    """{rule_key: rule}. ⛔ Read as written, never through `breadth_custom.validate`: a chart read comes here, and the
    checker reaches a member's lists and scans (the bars service must not carry those). The rules below ARE what it
    writes: `test_every_rule_is_written_as_the_engine_writes_it`."""
    global _rules
    if _rules is None:
        _rules = {store.rule_key(r): r for r in SERIES.values()}
    return _rules


def key_of(series_id: str) -> Optional[str]:
    r = SERIES.get((series_id or "").strip().upper())
    return store.rule_key(r) if r else None


def ensure() -> None:
    """Queue each column's history, once per process (`request_history` queues a rule once ever)."""
    global _ensured
    if _ensured:
        return
    with _lock:
        if _ensured:
            return
        from api.services import breadth_custom_daily as bcd
        for r in rules().values():
            bcd.request_history(r)
        _ensured = True


def ensure_again() -> None:
    """A column that gave way to a member's is queued again at the next poll."""
    global _ensured
    _ensured = False


def held() -> list:
    """[{"key", "rule", "last"}] of the columns whose history is held, as this code builds one (`store.BASIS`): what is
    offered, and what the runner carries on from."""
    out = []
    with store.reading() as c:
        for k, r in rules().items() if c else ():
            last = _held_to(c, k)
            if last:
                out.append({"key": k, "rule": r, "last": last})
    return out


def _held_to(c, k: str) -> Optional[str]:
    """The last session of a history that is whole and built as this code builds one, else None."""
    st = store.status(c, k)
    return st.get("last") if st.get("state") == "done" and store.basis(c, k) >= store.BASIS else None


def ready() -> frozenset:
    """The series ids whose history is held (read at most once a minute; never raises)."""
    if time.time() - _ready["at"] > READY_TTL_S:
        try:
            keys = {h["key"] for h in held()}
            _ready["ids"] = frozenset(i for i in SERIES if key_of(i) in keys)
        except Exception:                        # noqa: BLE001 - an unreadable store publishes nothing new
            pass
        _ready["at"] = time.time()
    return _ready["ids"]


def daily(series_id: str) -> tuple:
    """(dates, values) of one column, oldest first; nothing while its history is not held. A runner older than the
    `sum` measure stored how many stocks rose under the up-volume rule: such rows are never read as the column."""
    k = key_of(series_id)
    with store.reading() as c:
        rows = store.series(c, k) if c and k and _held_to(c, k) else []
    return [d for d, _ in rows], [v for _, v in rows]


def reset_for_tests() -> None:
    global _ensured
    _ensured = False
    _ready.update(at=0.0, ids=frozenset())
