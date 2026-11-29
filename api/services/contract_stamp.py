"""The per-write CONTRACT STAMP: every series' served contract, published as it changes (2026-11-29; OFF unless
CONTRACT_STAMP_ENABLED=1).

WHY. Two later consumers need to know, at the edge, "what is this series' contract on the primary store RIGHT NOW":
  * a read-only bars-api replica in a second region answers a read ONLY when its own `series_meta` equals the stamp
    (otherwise it sheds and the primary answers): SECOND-REGION-PLAN.md;
  * zero-origin off-hours composition at the edge takes the bars from the seed piece and the live minute frames and the
    CONTRACT from the stamp, so a composed answer can equal the tier's field for field.
`series_rev` / `history_rev` are comparable only within one store (docs/architecture/bar-contract.md), and the client's
reducer acts on them, so a stamp must be EXACT or say "unknown". It never guesses.

WHAT. For each (ticker, tf) the store's OWN `bars_sqlite.series_meta` (the served values, floors and this process's
unflushed proofs included), as `[rev, history_rev, verified_through, sealed_through, adj_basis]`, published to R2:
    contract/v1/s/<seq>.json.gz   immutable: a DELTA (the series that changed since <seq - 1>) or a FULL (every series)
    contract/v1/head.json         {"v": 1, "seq", "full_seq", "at_ms"}: written AFTER the object it names
A reader folds the newest full at or below `head.full_seq`... `head.seq`; a missing object in that run (a seq gap) makes
the stamp UNKNOWN until the next full. Fulls are written every FULL_EVERY sequences and after any store-wide change
(a wholesale floor: `bump_store_floor`), so a reader that lost its place recovers within one full.

HOW A WRITE REACHES IT. `bars_sqlite` calls `note(keys)` from every function that changes what `series_meta` serves
(rev bumps, proofs, seals, flushes, adjustment stamps) and `note_all()` from a store-wide change;
`tests/test_contract_stamp.py` pins that census by reading the module. `note` is a set insert under a lock: it never
raises, never does I/O, and is BOUNDED (past MAX_DIRTY keys the next publish is simply a full). The publish itself runs
on its own thread (`start`), off every write path: a failed or slow publish keeps the dirty keys for the next try and
never touches the writer.
"""
from __future__ import annotations

import gzip
import json
import logging
import os
import threading
import time
from typing import Callable, Dict, Iterable, List, Optional, Tuple

log = logging.getLogger("contract_stamp")

PREFIX = "contract/v1/"
FIELDS = ("rev", "history_rev", "verified_through", "sealed_through", "adj_basis")
MAX_DIRTY = 100_000
FULL_EVERY = 300                 # a full at least every 300 sequences (~5 min at the 1 s flush)
FLUSH_S = 1.0

_lock = threading.Lock()
_dirty: set = set()
_all = [False]


def enabled() -> bool:
    return os.environ.get("CONTRACT_STAMP_ENABLED", "0") == "1"


def note(keys) -> None:
    """A writer changed what `series_meta` serves for `keys` ((ticker, tf) pairs). O(len(keys)), never raises."""
    try:
        if not enabled():
            return
        with _lock:
            if _all[0]:
                return
            for t, tf in keys:
                _dirty.add((str(t).upper(), str(tf)))
            if len(_dirty) > MAX_DIRTY:
                _dirty.clear()
                _all[0] = True
    except Exception:  # noqa: BLE001 - the stamp owes the writer nothing
        pass


def note_all() -> None:
    """A store-wide change (a floor): the next publish is a full."""
    try:
        if not enabled():
            return
        with _lock:
            _dirty.clear()
            _all[0] = True
    except Exception:  # noqa: BLE001
        pass


def _take() -> Tuple[set, bool]:
    with _lock:
        d, a = set(_dirty), _all[0]
        _dirty.clear()
        _all[0] = False
    return d, a


def _give_back(d: set, a: bool) -> None:
    with _lock:
        if a or _all[0]:
            _dirty.clear()
            _all[0] = True
            return
        _dirty.update(d)
        if len(_dirty) > MAX_DIRTY:
            _dirty.clear()
            _all[0] = True


def entry(meta: dict) -> list:
    return [meta.get(k) for k in FIELDS]


def object_key(seq: int) -> str:
    return f"{PREFIX}s/{seq}.json.gz"


class Publisher:
    """One publishing state (the process's; tests make their own). `put(key, bytes, ctype) -> bool`;
    `meta(ticker, tf) -> dict` (bars_sqlite.series_meta); `all_keys() -> iterable of (ticker, tf)`."""

    def __init__(self, put: Callable[[str, bytes, str], bool], meta: Callable[[str, str], dict],
                 all_keys: Callable[[], Iterable[Tuple[str, str]]], now: Callable[[], float] = time.time,
                 start_seq: int = 0):
        self.put, self.meta, self.all_keys, self.now = put, meta, all_keys, now
        self.seq = int(start_seq)
        self.full_seq = 0

    def publish_once(self) -> Optional[dict]:
        """Publish what changed since the last call (or a full). Returns the head written, or None (nothing to do,
        or a failed put: the changes are kept for the next call)."""
        d, a = _take()
        seq = self.seq + 1
        full = a or self.full_seq == 0 or (seq - self.full_seq) >= FULL_EVERY
        if not full and not d:
            return None
        try:
            keys = sorted({(str(t).upper(), str(tf)) for t, tf in self.all_keys()}) if full else sorted(d)
            series = {f"{t}:{tf}": entry(self.meta(t, tf)) for t, tf in keys}
            at_ms = int(self.now() * 1000)
            obj = {"v": 1, "seq": seq, "prev_seq": self.seq, "kind": "full" if full else "delta",
                   "at_ms": at_ms, "series": series}
            if not self.put(object_key(seq), gzip.compress(json.dumps(obj, separators=(",", ":")).encode()),
                            "application/json"):
                raise RuntimeError("object put failed")
            head = {"v": 1, "seq": seq, "full_seq": seq if full else self.full_seq, "at_ms": at_ms}
            if not self.put(PREFIX + "head.json", json.dumps(head).encode(), "application/json"):
                raise RuntimeError("head put failed")
        except Exception as e:  # noqa: BLE001 - kept for the next try; the writers never see it
            log.warning("[contract-stamp] publish %d failed (%s): retrying next tick", seq, type(e).__name__)
            _give_back(d, a or full)
            return None
        self.seq = seq
        if full:
            self.full_seq = seq
        return head


def fold(head: Optional[dict], get: Callable[[int], Optional[dict]]) -> Optional[Dict[str, list]]:
    """The reference reader: the stamp as of `head`, or None (UNKNOWN) when any object from `head.full_seq` to
    `head.seq` is missing or out of order. `get(seq)` -> the parsed object or None."""
    if not head or head.get("v") != 1:
        return None
    seq, fseq = head.get("seq"), head.get("full_seq")
    if not isinstance(seq, int) or not isinstance(fseq, int) or fseq < 1 or fseq > seq:
        return None
    base = get(fseq)
    if not base or base.get("kind") != "full" or base.get("seq") != fseq:
        return None
    state = dict(base["series"])
    for s in range(fseq + 1, seq + 1):
        o = get(s)
        if not o or o.get("seq") != s or o.get("prev_seq") != s - 1:
            return None
        if o.get("kind") == "full":
            state = dict(o["series"])
        else:
            state.update(o["series"])
    return state


# -- the process's publisher (bars-api leader) ---------------------------------------------------------------------

_thread: Optional[threading.Thread] = None


def _store_keys() -> List[Tuple[str, str]]:
    from api.services import bars_sqlite as bs
    c = bs._conn()
    return [(str(t), str(tf)) for t, tf in c.execute("SELECT ticker, tf FROM series_meta").fetchall()]


def start() -> bool:
    """Start the publishing thread (bars-api, the leader only). Off unless CONTRACT_STAMP_ENABLED=1."""
    global _thread
    if not enabled() or _thread is not None:
        return False
    from api.services import bars_sqlite as bs
    from api.services import data_sync
    pub = Publisher(put=lambda k, b, ct: bool(data_sync.put_bytes(k, b, ct)), meta=bs.series_meta,
                    all_keys=_store_keys, start_seq=int(time.time()))   # a restart starts past every earlier seq

    def loop():
        while True:
            try:
                pub.publish_once()
            except Exception:  # noqa: BLE001 - never dies
                log.exception("[contract-stamp] publish loop")
            time.sleep(FLUSH_S)
    note_all()                                       # the first object of a life is a full
    _thread = threading.Thread(target=loop, name="contract-stamp", daemon=True)
    _thread.start()
    log.info("[contract-stamp] publishing every %.1fs", FLUSH_S)
    return True


def reset_for_tests() -> None:
    with _lock:
        _dirty.clear()
        _all[0] = False
