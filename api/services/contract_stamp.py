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

RETENTION. After each new full the publisher deletes the objects older than the previous full's window (M2). As a
backstop, the owner adds an R2 lifecycle rule on the DATA_SYNC bucket: expire `contract/v1/s/` objects after 2 days.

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
#: positional; a new field is APPENDED (a reader that knows fewer reads the ones it knows). The changed-from pair
#: (#3232): the replica answers only when its own pair equals the stamp's too, so a client keeping rows older than
#: `history_changed_from` keeps the same rows whichever region answered.
FIELDS = ("rev", "history_rev", "verified_through", "sealed_through", "adj_basis",
          "history_changed_from", "history_changed_since")
MAX_DIRTY = 100_000
FULL_EVERY = 300                 # a full at least every 300 sequences (~5 min at the 1 s flush)
FLUSH_S = 1.0

_lock = threading.Lock()
#: (TICKER, tf) -> the commit generation it was noted at; the key stays here until the publisher has READ it at a
#: strictly greater generation (bars_sqlite `commit_generation`), i.e. after the change it notes was visible.
_dirty: Dict[Tuple[str, str], int] = {}
#: [generation] of a pending FULL (every series), or [None]
_full = [None]


def enabled() -> bool:
    return os.environ.get("CONTRACT_STAMP_ENABLED", "0") == "1"


def note(keys, gen: int = 0) -> None:
    """`keys` ((ticker, tf) pairs) changed, visible from generation `gen` on. O(len(keys)), never raises; bounded (past
    MAX_DIRTY keys it becomes one pending full)."""
    try:
        if not enabled():
            return
        g = int(gen)
        with _lock:
            if _full[0] is not None:
                _full[0] = max(_full[0], g)
                return
            for t, tf in keys:
                k = (str(t).upper(), str(tf))
                prev = _dirty.get(k)
                _dirty[k] = g if prev is None else max(prev, g)
            if len(_dirty) > MAX_DIRTY:
                _full[0] = max([g] + list(_dirty.values()))
                _dirty.clear()
    except Exception:  # noqa: BLE001 - the stamp owes the writer nothing
        pass


def note_all(gen: int = 0) -> None:
    """Every series may have changed, visible from generation `gen` on: a full stays pending until read past it."""
    try:
        if not enabled():
            return
        with _lock:
            g = max([int(gen)] + list(_dirty.values()))
            _full[0] = g if _full[0] is None else max(_full[0], g)
            _dirty.clear()
    except Exception:  # noqa: BLE001
        pass


def _snapshot():
    with _lock:
        return dict(_dirty), _full[0]


def _resolve(snap: Dict[Tuple[str, str], int], full_gen, read_gen: int) -> None:
    """Drop what was READ at a generation strictly greater than its note (and not noted again since)."""
    with _lock:
        for k, n in snap.items():
            if n < read_gen and _dirty.get(k) == n:
                del _dirty[k]
        if full_gen is not None and _full[0] == full_gen and full_gen < read_gen:
            _full[0] = None


def entry(meta: dict) -> list:
    return [meta.get(k) for k in FIELDS]


def object_key(seq: int) -> str:
    return f"{PREFIX}s/{seq}.json.gz"


#: ⛔ A NOTE IS RESOLVED ONLY BY A READ AT A STRICTLY GREATER COMMIT GENERATION (review 2 of #3202). A writer notes
#: before its change is visible to this publisher's connection (inside a transaction that may wait minutes for the
#: write lock, a long merge chunk, a floor bumped mid-full). bars_sqlite releases transaction notes only at their
#: commit and bumps the generation after every commit and every in-memory change, and this publisher reads the
#: generation BEFORE it reads the store: a key (or a full) stays pending, and is re-read every tick, until a read at a
#: generation strictly greater than its note's. No time window: a transaction of any length is caught at its commit.
#: R2 down (review of #3202, M1): the loop backs off 1 s -> 60 s, doubling per failure, back to FLUSH_S on success.
BACKOFF_MAX_S = 60.0
#: The head is rewritten at least this often when nothing changed: its `at_ms` is the publisher's heartbeat, and a
#: reader refuses a head older than MAX_AGE_S (the stamp's freshness), so a dead publisher reads as UNKNOWN.
HEARTBEAT_S = 2.0
MAX_AGE_S = 5.0


class Publisher:
    """One publishing state (the process's; tests make their own).
    `put(key, bytes, ctype) -> bool`; `delete(key) -> bool` (best effort, the R2 prune);
    `meta_many(keys or None) -> {(ticker, tf): series_meta dict}` (bars_sqlite.series_meta_many: ONE bulk read);
    `gen() -> int` (bars_sqlite.commit_generation), read BEFORE the store."""

    def __init__(self, put: Callable[[str, bytes, str], bool], meta_many: Callable, delete: Callable = None,
                 gen: Callable[[], int] = None, now: Callable[[], float] = time.time, start_seq: int = 0):
        if gen is None:
            from api.services import bars_sqlite as _bs
            gen = _bs.commit_generation
        self.put, self.meta_many, self.delete, self.gen, self.now = put, meta_many, delete, gen, now
        self.seq = int(start_seq)
        self.full_seq = 0
        self.prev_full_seq = 0
        self.published: Dict[str, list] = {}       # what readers hold, per series
        self.head_at = 0.0
        self.failures = 0

    def delay_s(self) -> float:
        """The loop's next sleep: FLUSH_S, or the back-off after failures."""
        return FLUSH_S if not self.failures else min(BACKOFF_MAX_S, FLUSH_S * (2 ** self.failures))

    def publish_once(self) -> Optional[dict]:
        """Read every pending key (or the whole store for a pending or periodic full) at the current commit generation
        and publish what differs from what readers hold. Returns the head written, or None (nothing changed, or a
        failed put: everything stays pending)."""
        t = self.now()
        read_gen = int(self.gen())                 # BEFORE the read: every note below it is visible to the read
        snap, full_gen = _snapshot()
        seq = self.seq + 1
        full = full_gen is not None or self.full_seq == 0 or (seq - self.full_seq) >= FULL_EVERY
        try:
            if full:
                metas = self.meta_many(None)
                series = {f"{tk}:{tf}": entry(m) for (tk, tf), m in metas.items()}
            else:
                metas = self.meta_many(sorted(snap)) if snap else {}
                series = {}
                for (tk, tf), m in metas.items():
                    name, e = f"{tk}:{tf}", entry(m)
                    if self.published.get(name) != e:
                        series[name] = e
            if not full and not series:
                if t - self.head_at >= HEARTBEAT_S and self.seq:
                    self._put_head(self.seq, self.full_seq, t)       # the heartbeat: same seq, a fresh at_ms
                self.failures = 0
                _resolve(snap, None, read_gen)
                return None
            obj = {"v": 1, "seq": seq, "prev_seq": self.seq, "kind": "full" if full else "delta",
                   "at_ms": int(t * 1000), "series": series}
            if not self.put(object_key(seq), gzip.compress(json.dumps(obj, separators=(",", ":")).encode()),
                            "application/json"):
                raise RuntimeError("object put failed")
            head = self._put_head(seq, seq if full else self.full_seq, t)
        except Exception as e:  # noqa: BLE001 - everything stays pending; the writers never see it
            self.failures += 1
            log.warning("[contract-stamp] publish %d failed (%s): retrying in %.0fs", seq, type(e).__name__,
                        self.delay_s())
            return None
        self.failures = 0
        self.seq = seq
        if full:
            self.published = dict(series)
            self._prune(self.prev_full_seq, self.full_seq)
            self.prev_full_seq, self.full_seq = self.full_seq, seq
        else:
            self.published.update(series)
        _resolve(snap, full_gen if full else None, read_gen)
        return head

    def _put_head(self, seq: int, full_seq: int, t: float) -> dict:
        head = {"v": 1, "seq": seq, "full_seq": full_seq, "at_ms": int(t * 1000)}
        if not self.put(PREFIX + "head.json", json.dumps(head).encode(), "application/json"):
            raise RuntimeError("head put failed")
        self.head_at = t
        return head

    def _prune(self, lo: int, hi: int) -> None:
        """(review of #3202, M2) After a NEW full: delete the objects of the window before the previous full, [lo, hi).
        A reader folds from the newest full, so the previous full's window stays (a reader in the middle of it) and
        everything older goes. Best effort: a failed delete is left to the bucket's lifecycle rule."""
        if not self.delete or not lo or hi <= lo:
            return
        for s_ in range(lo, hi):
            try:
                self.delete(object_key(s_))
            except Exception:  # noqa: BLE001
                pass


def fold(head: Optional[dict], get: Callable[[int], Optional[dict]], *, now: Optional[float] = None,
         max_age_s: Optional[float] = MAX_AGE_S) -> Optional[Dict[str, list]]:
    """The reference reader: the stamp as of `head`, or None (UNKNOWN) when the head is older than `max_age_s` (a
    publisher that stopped), or any object from `head.full_seq` to `head.seq` is missing or out of order."""
    if not head or head.get("v") != 1:
        return None
    if max_age_s is not None:
        at = head.get("at_ms")
        t = time.time() if now is None else now
        if not isinstance(at, (int, float)) or t * 1000 - at > max_age_s * 1000:
            return None
    seq, fseq = head.get("seq"), head.get("full_seq")
    if not isinstance(seq, int) or not isinstance(fseq, int) or fseq < 1 or fseq > seq:
        return None
    base = get(fseq)
    if not base or base.get("kind") != "full" or base.get("seq") != fseq:
        return None
    state = dict(base["series"])
    for s_ in range(fseq + 1, seq + 1):
        o = get(s_)
        if not o or o.get("seq") != s_ or o.get("prev_seq") != s_ - 1:
            return None
        if o.get("kind") == "full":
            state = dict(o["series"])
        else:
            state.update(o["series"])
    return state


# -- the process's publisher (bars-api leader) ---------------------------------------------------------------------

_thread: Optional[threading.Thread] = None


def _delete(key: str) -> bool:
    from api.services import data_sync
    cl, bkt = data_sync._client(), data_sync._bucket()
    if not cl or not bkt:
        return False
    cl.delete_object(Bucket=bkt, Key=key)
    return True


def start() -> bool:
    """Start the publishing thread (bars-api, the leader only). Off unless CONTRACT_STAMP_ENABLED=1."""
    global _thread
    if not enabled() or _thread is not None:
        return False
    from api.services import bars_sqlite as bs
    from api.services import data_sync
    pub = Publisher(put=lambda k, b, ct: bool(data_sync.put_bytes(k, b, ct)), meta_many=bs.series_meta_many,
                    delete=_delete, gen=bs.commit_generation, start_seq=int(time.time()))   # a restart starts past every earlier seq

    def loop():
        while True:
            try:
                pub.publish_once()
            except Exception:  # noqa: BLE001 - never dies
                log.exception("[contract-stamp] publish loop")
            time.sleep(pub.delay_s())
    note_all(bs.commit_generation())                 # the first object of a life is a full
    from api.services import bars_cpu_pin as _cpu_pin   # spawned threads leave the serving CPU (census)
    _thread = threading.Thread(target=_cpu_pin.bg(loop), name="contract-stamp", daemon=True)
    _thread.start()
    log.info("[contract-stamp] publishing every %.1fs", FLUSH_S)
    return True


def reset_for_tests() -> None:
    with _lock:
        _dirty.clear()
        _full[0] = None
