"""ONE rate-limit budget across every web process in the container (web capacity, PR 4/4).

⭐ WHY. RATE_LIMIT_POLICY (`api/rate_limit_policy.py`, ENFORCED in production) counts each family in the shared
slowapi Limiter's IN-MEMORY storage. With `WEB_WORKERS` > 1 a follower answers the allowlisted reads itself
(`web_follower_proxy.FOLLOWER_ROUTES`), so each process would keep its own counter and a member would get N times
the budget. ⛔ Never: the `route-policy:*` scopes move here, a table every process in the container maps. The other
Limiter scopes (the Notebook, share and gallery doors) are spent only on routes the leader serves, so they stay where
they are.

⭐ HOW. A fixed-size table in a file under /dev/shm (RAM, gone with the container), mmap'd by every process:

  * header: magic, version, slot count, and a random 16-byte salt made when the table is created. A file whose
    header does not match is re-initialised (under the lock). ⛔ The salt is what the policy hashes client IPs with
    when there are several processes (`policy_salt`): a per-process salt would give one IP a different key, so a
    separate budget, in every process.
  * slot (32 bytes): the key's FULL 128-bit blake2b hash (16 bytes), the count (u32), 4 spare bytes, the window's
    absolute expiry (f64, wall clock, so every process agrees). ⛔ Two keys whose hashes land on the same slot NEVER
    share a budget: a slot belongs to the key whose full hash it stores, and the next key PROBES on (linear, up to
    `MAX_PROBE` slots). A lookup stops only at a never-used slot, so an expired slot inside a chain is reused without
    breaking the chain behind it.
  * the lock: a `threading.Lock` (threads of one process share the file description, which flock does not order)
    plus an exclusive flock on the table file. ⛔ A process that dies holding it releases it: the kernel drops the
    flock with the process. A slot is written count + expiry FIRST and the hash LAST, so a writer killed mid-insert
    leaves a slot whose hash is still zero, i.e. never used.
  * FULL (no reusable slot within `MAX_PROBE`) or any error: FAIL OPEN, the policy's own rule (a limiter that errors
    must never take the site down). `full_count()` says how often, for the admin status read.

Semantics are `limits.storage.MemoryStorage`'s fixed window: a key's window starts at its first hit and lasts
`expiry` seconds; a hit after it starts a new window at 1.
"""
from __future__ import annotations

import hashlib
import mmap
import os
import struct
import threading
import time

from limits.storage import Storage

MAGIC = b"UCTRL001"
HEADER = struct.Struct("<8sII16s")       # magic, version, slots, the IP-hash salt every process shares
SLOT = struct.Struct("<16sIId")          # hash, count, spare, expiry
VERSION = 2
SLOTS = int(os.environ.get("WEB_RATE_STORE_SLOTS", "65536") or 65536)
MAX_PROBE = 64
EMPTY = b"\x00" * 16


SHM_DIR = "/dev/shm"
NO_SHM_REASON = ("no /dev/shm for the shared route-policy table (a table on the volume would keep its IP salt "
                 "across deploys and link ip labels between them)")


def default_path() -> str | None:
    """Where the table lives: `WEB_RATE_STORE_PATH` if set (tests; an operator's own tmpfs), else /dev/shm, else
    NONE. ⛔ Never the DATA_DIR volume (review of #3353): the table carries the IP-hash salt, and on the volume it
    would survive every deploy, so ip labels would link across them. With no RAM-backed place, several processes
    are refused instead (`web_roles.workers()` answers 1 and says why)."""
    explicit = os.environ.get("WEB_RATE_STORE_PATH", "").strip()
    if explicit:
        return explicit
    if os.path.isdir(SHM_DIR):
        return SHM_DIR + "/uct-web-route-policy.tbl"
    return None


def available() -> bool:
    return default_path() is not None


def _hash(key: str) -> bytes:
    h = hashlib.blake2b(key.encode("utf-8"), digest_size=16).digest()
    return h if h != EMPTY else b"\x01" + h[1:]        # the all-zero hash means "never used"


class _FileLock:
    def __init__(self, fd: int):
        self.fd = fd

    def __enter__(self):
        if os.name == "nt":                               # dev boxes / CI on Windows
            import msvcrt
            while True:
                try:
                    os.lseek(self.fd, 0, os.SEEK_SET)
                    msvcrt.locking(self.fd, msvcrt.LK_NBLCK, 1)
                    return self
                except OSError:
                    time.sleep(0.0005)
        import fcntl
        fcntl.flock(self.fd, fcntl.LOCK_EX)
        return self

    def __exit__(self, *exc):
        if os.name == "nt":
            import msvcrt
            os.lseek(self.fd, 0, os.SEEK_SET)
            msvcrt.locking(self.fd, msvcrt.LK_UNLCK, 1)
        else:
            import fcntl
            fcntl.flock(self.fd, fcntl.LOCK_UN)
        return False


class SharedWindowStorage(Storage):
    """A `limits` storage over the shared table (see the module docstring)."""

    STORAGE_SCHEME = ["uct-shared-window"]

    def __init__(self, path: str | None = None, slots: int | None = None, clock=time.time):
        super().__init__()
        self.path = path or default_path()
        if not self.path:
            raise OSError(NO_SHM_REASON)
        self.slots = int(slots or SLOTS)
        self.clock = clock
        self._tlock = threading.Lock()
        self._full = 0
        self.size = HEADER.size + self.slots * SLOT.size
        self.fd = os.open(self.path, os.O_RDWR | os.O_CREAT, 0o600)
        with self._tlock, _FileLock(self.fd):
            if os.fstat(self.fd).st_size < self.size:
                os.ftruncate(self.fd, self.size)
            self.mm = mmap.mmap(self.fd, self.size)
            magic, version, slots, salt = HEADER.unpack_from(self.mm, 0)
            if (magic, version, slots) != (MAGIC, VERSION, self.slots) or salt == b"\x00" * 16:
                import secrets
                self.mm[:self.size] = b"\x00" * self.size
                salt = secrets.token_bytes(16)
                HEADER.pack_into(self.mm, 0, MAGIC, VERSION, self.slots, salt)
            self.salt = salt

    @property
    def base_exceptions(self):
        return (OSError, ValueError, struct.error)

    # ── the table ──
    def _off(self, i: int) -> int:
        return HEADER.size + (i % self.slots) * SLOT.size

    def _find(self, h: bytes, now: float):
        """(offset of the key's slot or None, offset of the first reusable slot or None)."""
        start = int.from_bytes(h[:8], "little") % self.slots
        reusable = None
        for step in range(min(MAX_PROBE, self.slots)):
            off = self._off(start + step)
            sh, count, _spare, exp = SLOT.unpack_from(self.mm, off)
            if sh == h:
                return off, reusable
            if sh == EMPTY:
                return None, (reusable if reusable is not None else off)
            if reusable is None and exp <= now:
                reusable = off
        return None, reusable

    def incr(self, key: str, expiry: int, amount: int = 1) -> int:
        h = _hash(key)
        with self._tlock, _FileLock(self.fd):
            now = self.clock()
            off, free = self._find(h, now)
            if off is not None:
                _, count, _spare, exp = SLOT.unpack_from(self.mm, off)
                if exp <= now:                             # the window ended: a new one starts at this hit
                    count, exp = 0, now + expiry
                count = min(count + amount, 0xFFFFFFFF)
                SLOT.pack_into(self.mm, off, h, count, 0, exp)
                return count
            if free is None:
                self._full += 1
                if self._full == 1 or self._full % 1000 == 0:
                    import logging
                    logging.getLogger("uvicorn.error").warning(
                        "[rate-limit-policy] shared table FULL (%d slots, probe %d): %d hit(s) let through "
                        "uncounted (fail open); raise WEB_RATE_STORE_SLOTS", self.slots, MAX_PROBE, self._full)
                return 0                                   # FAIL OPEN: 0 is always within the limit
            # count + expiry first, the hash last: a writer killed in between leaves a never-used slot
            struct.pack_into("<IId", self.mm, free + 16, amount, 0, now + expiry)
            self.mm[free:free + 16] = h
            return amount

    def _read(self, key: str):
        h = _hash(key)
        with self._tlock, _FileLock(self.fd):
            now = self.clock()
            off, _ = self._find(h, now)
            if off is None:
                return None, now
            _, count, _spare, exp = SLOT.unpack_from(self.mm, off)
            return ((count, exp) if exp > now else None), now

    def get(self, key: str) -> int:
        hit, _ = self._read(key)
        return hit[0] if hit else 0

    def get_expiry(self, key: str) -> float:
        hit, now = self._read(key)
        return hit[1] if hit else now

    def check(self) -> bool:
        return True

    def reset(self) -> int | None:
        with self._tlock, _FileLock(self.fd):
            self.mm[HEADER.size:self.size] = b"\x00" * (self.size - HEADER.size)
        return None

    def clear(self, key: str) -> None:
        h = _hash(key)
        with self._tlock, _FileLock(self.fd):
            off, _ = self._find(h, self.clock())
            if off is not None:                            # expire it in place: the probe chain stays intact
                SLOT.pack_into(self.mm, off, h, 0, 0, 0.0)

    def full_count(self) -> int:
        return self._full


_box: dict = {}


def policy_salt():
    """The IP-hash salt every web process shares (None in the single process: the policy keeps its own)."""
    from api.services import web_roles
    if not web_roles.multiprocess():
        return None
    return policy_limiter().storage.salt


def policy_limiter():
    """The FixedWindowRateLimiter the route policy spends: over this shared table with several web processes
    (`web_roles.multiprocess()`), else the shared slowapi Limiter's own, exactly as before. Built once per process."""
    from api.services import web_roles
    if not web_roles.multiprocess():
        from api.limiter import limiter
        return limiter.limiter
    lim = _box.get("lim")
    if lim is None:
        from limits.strategies import FixedWindowRateLimiter
        lim = _box["lim"] = FixedWindowRateLimiter(SharedWindowStorage())
    return lim
