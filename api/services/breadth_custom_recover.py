"""Self-repair for the custom-breadth stores when SQLite answers "file is not a database" (incident 2026-12-12).

What happened: web's `/data/breadth_custom.db` lost its header at a web deploy's container swap (2026-12-12 15:05Z,
the same signature as the worker's bars.db on 2026-11-08 and flow.db on 2026-11-12). Every open then failed at its
first statement, so custom breadth answered 500s, and the members' own metric definitions (the `metric` table) lived
in that file with no off-box copy.

What this module does, on open and once at boot (the precedent is `bars_restore.repair_at_boot`):

1. QUARANTINE. Fires on ONE fault only: SQLite's "file is not a database" (a locked, busy or merely malformed file
   holds real data and keeps its existing handling). The file and its -wal / -shm are MOVED (os.rename, same volume)
   into a NEW directory `<stem>.unreadable.<UTC stamp>/` beside it. ⛔ Never deleted, never overwritten, never
   capped: every quarantined set is kept, because it is the only evidence of what damaged it and the only source of
   the members' rows. ONE error line records the first 16 header bytes in hex and the three sizes (no row content).
   (The -shm is SQLite's own rebuildable index of the -wal: the open that proves the fault may rewrite it; the main
   file and the -wal are never written.) The sidecars move BEFORE the main file: until the main file has gone, a new open still fails at the header and
   creates nothing, so no fresh -wal can be swept into the quarantine.
2. RECOVER the members' `metric` rows from the quarantined set into the live metrics store, reading the quarantine
   and never writing it:
     a. the -wal holds a committed frame for page 1: copy the main file into a scratch file, lay every committed WAL
        frame over it (page 1 included), and let SQLite itself read `metric` from the copy;
     b. otherwise (or if (a) reads nothing) a page-level read of the same overlay: the `metric` b-tree from page 1's
        schema when that page parses, else a scan of every table leaf page for rows of the metric shape.
   The outcome (counts only) is written to `<quarantine dir>.recovery.json` beside the quarantine. A set with that
   file is never recovered twice; a set without it (a deploy killed the recovery) is picked up at the next boot.
   Nothing recoverable is said so in the log line and the JSON, and the quarantine stays for manual work.
3. The caller (breadth_custom) opens a FRESH store with its own schema and re-queues history.

`StoreUnavailable` is what every caller sees when a store cannot be used right now: the routes answer 503 through
`unavailable_response` (registered in api/main.py) instead of an ASGI traceback, with a rate-limited log line.

⛔⛔ NO CLOSE CHECKPOINTS (deploy safety). SQLite's LAST close of a WAL database checkpoints the -wal into the main
file and deletes the -wal. In a container being replaced, that last close is exactly the write that lands while the
volume is handed over. Every connection to these stores sets SQLITE_DBCONFIG_NO_CKPT_ON_CLOSE
(`no_checkpoint_on_close`): a close never writes the main file nor deletes the -wal. The main file is written only by
the writers' own autocheckpoints while the process runs and by the explicit TRUNCATE checkpoint at lifespan shutdown
(`breadth_custom.shutdown`), before the process exits. Rail: tests/test_breadth_custom_recover.py
(`test_a_close_never_writes_the_main_file`).

⛔ The quarantined files are read with plain file reads only AFTER they moved, under the repair lock, and no SQLite
connection in this process holds them (every connection to a header-less file fails before it opens a WAL).
"""
from __future__ import annotations

import datetime as _dt
import glob
import json
import logging
import os
import shutil
import sqlite3
import struct
import threading
import time
from typing import Callable, Optional

_log = logging.getLogger("uvicorn.error")

SIDECARS = ("-wal", "-shm")
QUARANTINE_TAG = ".unreadable."
REPORT_SUFFIX = ".recovery.json"
METRIC_COLUMNS = ("id", "owner", "name", "rule", "text", "created_at")
#: Damage, not contention: these messages make a store unavailable (503), never a traceback.
_DAMAGE = ("file is not a database", "database disk image is malformed", "disk i/o error")
#: The scratch copy for (a) is made only with this much room to spare beyond its own size.
_SPARE_BYTES = 64 * 1024 * 1024
_WAL_MAGIC = (0x377F0682, 0x377F0683)
_PAGE_SIZES = (4096, 1024, 2048, 8192, 16384, 32768, 65536, 512)


class StoreUnavailable(sqlite3.DatabaseError):
    """A custom-breadth store cannot be used right now (damaged, being repaired, or the process is shutting down).

    A subclass of sqlite3.DatabaseError, so every existing `except sqlite3.DatabaseError` / `except Exception` still
    catches it."""


# ── recognising the fault ───────────────────────────────────────────────────────────────────────

def is_not_a_database(exc: BaseException) -> bool:
    return isinstance(exc, sqlite3.DatabaseError) and "file is not a database" in str(exc).lower()


def is_damage(exc: BaseException) -> bool:
    return isinstance(exc, sqlite3.DatabaseError) and any(m in str(exc).lower() for m in _DAMAGE)


def no_checkpoint_on_close(conn: sqlite3.Connection) -> sqlite3.Connection:
    """Never checkpoint (or delete the -wal) when this connection closes. Set before the first statement."""
    opt = getattr(sqlite3, "SQLITE_DBCONFIG_NO_CKPT_ON_CLOSE", None)
    if opt is not None and hasattr(conn, "setconfig"):
        conn.setconfig(opt, True)
    return conn


def is_unreadable(path: str) -> bool:
    """True only when SQLite says this file is not a database (bars_restore's test, the same one fault)."""
    if not os.path.exists(path) or os.path.getsize(path) == 0:
        return False
    try:
        conn = no_checkpoint_on_close(sqlite3.connect(_ro_uri(path), uri=True, timeout=5))
        try:
            conn.execute("SELECT count(*) FROM sqlite_master").fetchone()
        finally:
            conn.close()
    except sqlite3.DatabaseError as e:
        return is_not_a_database(e)
    return False


def _ro_uri(path: str, immutable: bool = False) -> str:
    from pathlib import Path
    return Path(path).resolve().as_uri() + ("?mode=ro&immutable=1" if immutable else "?mode=ro")


class GuardedConnection(sqlite3.Connection):
    """A connection whose damage errors surface as StoreUnavailable (a 503 at the route, not a traceback)."""

    def execute(self, *a, **k):
        try:
            return super().execute(*a, **k)
        except StoreUnavailable:
            raise
        except sqlite3.DatabaseError as e:
            if is_damage(e):
                raise StoreUnavailable(str(e)) from e
            raise

    def executemany(self, *a, **k):
        try:
            return super().executemany(*a, **k)
        except StoreUnavailable:
            raise
        except sqlite3.DatabaseError as e:
            if is_damage(e):
                raise StoreUnavailable(str(e)) from e
            raise

    def commit(self):
        try:
            return super().commit()
        except sqlite3.DatabaseError as e:
            if is_damage(e):
                raise StoreUnavailable(str(e)) from e
            raise


# ── shutdown, and the rate-limited "unavailable" line ───────────────────────────────────────────

_state = {"closing": False}
_noted: dict = {}
NOTE_EVERY_S = 300.0


def set_closing(on: bool) -> None:
    _state["closing"] = bool(on)


def closing() -> bool:
    return _state["closing"]


def note_unavailable(where: str, err: object, now: Optional[float] = None) -> bool:
    """One warning per `where` per NOTE_EVERY_S. True when a line was written."""
    t = time.time() if now is None else now
    if t - _noted.get(where, -1e18) < NOTE_EVERY_S:
        return False
    _noted[where] = t
    _log.warning("[breadth-custom] store unavailable at %s: %s (this line repeats at most every %ds)",
                 where, str(err)[:200], int(NOTE_EVERY_S))
    return True


async def unavailable_response(request, exc):
    """The app's handler for StoreUnavailable: 503 with a short reason, never a traceback."""
    from fastapi.responses import JSONResponse
    note_unavailable(getattr(getattr(request, "url", None), "path", "?"), exc)
    return JSONResponse({"detail": "Custom breadth is unavailable for a moment. Try again shortly."},
                        status_code=503, headers={"Retry-After": "30"})


# ── quarantine ──────────────────────────────────────────────────────────────────────────────────

_repair_lock = threading.Lock()
_threads: list = []


def _stem(path: str) -> str:
    base = os.path.basename(path)
    return base[:-3] if base.endswith(".db") else base


def quarantined_sets(path: str) -> list:
    """Every quarantine directory ever made for this store, oldest first."""
    parent = os.path.dirname(os.path.abspath(path))
    pat = os.path.join(glob.escape(parent), glob.escape(_stem(path)) + QUARANTINE_TAG + "*")
    return sorted(p for p in glob.glob(pat) if os.path.isdir(p))


def _size(p: str) -> Optional[int]:
    try:
        return os.path.getsize(p)
    except OSError:
        return None


def _cross_process_lock(path: str):
    """An exclusive lock on a small sibling lock file (never on the database itself), where the OS offers one."""
    try:
        import fcntl
    except ImportError:                          # Windows dev boxes: the in-process lock is the guard
        return None
    lock_path = os.path.join(os.path.dirname(os.path.abspath(path)), "." + _stem(path) + ".repair.lock")
    fh = open(lock_path, "a+")
    fcntl.flock(fh.fileno(), fcntl.LOCK_EX)
    return fh


def quarantine(path: str) -> Optional[str]:
    """Move an unreadable store and its sidecars into a new `<stem>.unreadable.<UTC>/`. Returns the directory, or
    None when the file is not (or no longer) unreadable. Never deletes, never overwrites."""
    if not os.path.exists(path):
        return None
    with _repair_lock:
        held = _cross_process_lock(path)
        try:
            if not os.path.exists(path) or not is_unreadable(path):
                return None
            parent = os.path.dirname(os.path.abspath(path))
            stamp = _dt.datetime.now(_dt.timezone.utc).strftime("%Y%m%dT%H%M%SZ")
            qdir = None
            for i in range(1000):
                cand = os.path.join(parent, f"{_stem(path)}{QUARANTINE_TAG}{stamp}" + (f"-{i}" if i else ""))
                try:
                    os.mkdir(cand)               # a NEW directory: an earlier set is never written into
                    qdir = cand
                    break
                except FileExistsError:
                    continue
            if qdir is None:
                raise OSError("no free quarantine directory name")
            base = os.path.basename(path)
            sizes = {"db": _size(path), "wal": _size(path + "-wal"), "shm": _size(path + "-shm")}
            for suffix in SIDECARS:              # sidecars FIRST (see the module docstring)
                if os.path.exists(path + suffix):
                    os.rename(path + suffix, os.path.join(qdir, base + suffix))
            os.rename(path, os.path.join(qdir, base))
            try:
                with open(os.path.join(qdir, base), "rb") as fh:
                    head = fh.read(16)
            except OSError:
                head = b""
            _log.error("[breadth-custom-repair] %s is not a database: header16=%s size=%s wal=%s shm=%s; "
                       "moved (not deleted) to %s", base, head.hex(), sizes["db"], sizes["wal"], sizes["shm"],
                       qdir)
            return qdir
        finally:
            if held is not None:
                held.close()


# ── reading a quarantined set ───────────────────────────────────────────────────────────────────

def _cksum(buf: bytes, s0: int, s1: int, big: bool) -> tuple:
    n = len(buf) // 4
    w = struct.unpack((">" if big else "<") + f"{n}I", buf[:n * 4])
    for i in range(0, n - 1, 2):
        s0 = (s0 + w[i] + s1) & 0xFFFFFFFF
        s1 = (s1 + w[i + 1] + s0) & 0xFFFFFFFF
    return s0, s1


class Wal:
    """The committed frames of a write-ahead log: {page number: offset of its newest committed image}."""

    def __init__(self, path: str, page_size: int, pages: dict, db_pages: int, frames: int):
        self.path, self.page_size, self.pages, self.db_pages, self.frames = path, page_size, pages, db_pages, frames


def read_wal(path: str) -> Optional[Wal]:
    """Parse a -wal the way SQLite recovers it: frames count only while salts and checksums hold, and only up to
    the last commit frame. None when there is no usable log."""
    try:
        fh = open(path, "rb")
    except OSError:
        return None
    with fh:
        hdr = fh.read(32)
        if len(hdr) < 32:
            return None
        magic, _ver, psz, _seq, salt1, salt2, c1, c2 = struct.unpack(">8I", hdr)
        if magic not in _WAL_MAGIC:
            return None
        big = bool(magic & 1)
        psz = 65536 if psz == 1 else psz
        if psz < 512 or psz > 65536 or psz & (psz - 1):
            return None
        s0, s1 = _cksum(hdr[:24], 0, 0, big)
        if (s0, s1) != (c1, c2):
            return None
        pages: dict = {}
        pending: dict = {}
        db_pages, frames, off = 0, 0, 32
        while True:
            fhdr = fh.read(24)
            page = fh.read(psz)
            if len(fhdr) < 24 or len(page) < psz:
                break
            pg, commit, fs1, fs2, fc1, fc2 = struct.unpack(">6I", fhdr)
            if (fs1, fs2) != (salt1, salt2) or pg == 0:
                break
            s0, s1 = _cksum(fhdr[:8], s0, s1, big)
            s0, s1 = _cksum(page, s0, s1, big)
            if (s0, s1) != (fc1, fc2):
                break
            pending[pg] = off + 24
            if commit:
                pages.update(pending)
                pending = {}
                db_pages = commit
                frames += 1
            off += 24 + psz
    if not pages:
        return Wal(path, psz, {}, 0, 0)
    return Wal(path, psz, pages, db_pages, frames)


class Pages:
    """Pages of the quarantined main file, each replaced by its newest committed WAL image when there is one."""

    def __init__(self, main_path: str, wal: Optional[Wal], page_size: int):
        self.page_size = page_size
        self.wal = wal if wal and wal.page_size == page_size else None
        self._main = open(main_path, "rb")
        self._wal = open(self.wal.path, "rb") if self.wal and self.wal.pages else None
        main_pages = (_size(main_path) or 0) // page_size
        self.count = max(main_pages, self.wal.db_pages if self.wal else 0)

    def close(self) -> None:
        self._main.close()
        if self._wal:
            self._wal.close()

    def from_wal(self, n: int) -> bool:
        return bool(self.wal and n in self.wal.pages)

    def get(self, n: int) -> Optional[bytes]:
        if n < 1 or n > self.count:
            return None
        if self.from_wal(n):
            self._wal.seek(self.wal.pages[n])
            b = self._wal.read(self.page_size)
        else:
            self._main.seek((n - 1) * self.page_size)
            b = self._main.read(self.page_size)
        return b if len(b) == self.page_size else None


def _varint(b: bytes, i: int) -> tuple:
    v = 0
    for k in range(8):
        c = b[i + k]
        v = (v << 7) | (c & 0x7F)
        if not c & 0x80:
            return v, i + k + 1
    return (v << 8) | b[i + 8], i + 9


def _types(payload: bytes) -> list:
    hlen, i = _varint(payload, 0)
    if hlen > len(payload):
        raise ValueError("record header past the local payload")
    out = []
    while i < hlen:
        t, i = _varint(payload, i)
        out.append(t)
    return out


def _decode(payload: bytes) -> list:
    hlen, _ = _varint(payload, 0)
    j, vals = hlen, []
    for t in _types(payload):
        if t == 0:
            vals.append(None)
        elif 1 <= t <= 6:
            n = (1, 2, 3, 4, 6, 8)[t - 1]
            vals.append(int.from_bytes(payload[j:j + n], "big", signed=True))
            j += n
        elif t == 7:
            vals.append(struct.unpack(">d", payload[j:j + 8])[0])
            j += 8
        elif t in (8, 9):
            vals.append(t - 8)
        elif t >= 12:
            n = (t - 12) // 2
            raw = payload[j:j + n]
            vals.append(raw.decode("utf-8") if t & 1 else bytes(raw))
            j += n
        else:
            raise ValueError("reserved serial type")
        if j > len(payload):
            raise ValueError("record runs past its payload")
    return vals


def _usable(pages: Pages) -> int:
    p1 = pages.get(1)
    if p1 and p1[:16] == b"SQLite format 3\x00":
        return pages.page_size - p1[20]
    return pages.page_size


def _leaf_cells(pages: Pages, n: int, page: bytes, usable: int):
    """(local payload, full size, offset just past the local part) for each cell of a table LEAF page."""
    h = 100 if n == 1 else 0
    ncells = int.from_bytes(page[h + 3:h + 5], "big")
    for k in range(ncells):
        try:
            off = int.from_bytes(page[h + 8 + 2 * k:h + 10 + 2 * k], "big")
            if off < h + 8 or off >= len(page):
                continue
            p, i = _varint(page, off)
            _rowid, i = _varint(page, i)
            x = usable - 35
            if p <= x:
                yield page[i:i + p], p, None
                continue
            m = ((usable - 12) * 32 // 255) - 23
            kk = m + ((p - m) % (usable - 4))
            local = kk if kk <= x else m
            yield page[i:i + local], p, int.from_bytes(page[i + local:i + local + 4], "big")
        except (IndexError, ValueError):
            continue


def _full_payload(pages: Pages, local: bytes, size: int, first_overflow: Optional[int], usable: int):
    if first_overflow is None:
        return local if len(local) == size else None
    data, nxt, seen = bytearray(local), first_overflow, set()
    while len(data) < size and nxt and nxt not in seen:
        seen.add(nxt)
        ov = pages.get(nxt)
        if ov is None:
            return None
        nxt = int.from_bytes(ov[:4], "big")
        data += ov[4:usable]
    return bytes(data[:size]) if len(data) >= size else None


def _btree_rows(pages: Pages, root: int, usable: int):
    """Every record of the table b-tree at `root` (depth-first, each page once)."""
    stack, seen = [root], set()
    while stack:
        n = stack.pop()
        if n in seen or len(seen) > pages.count:
            continue
        seen.add(n)
        page = pages.get(n)
        if page is None:
            continue
        h = 100 if n == 1 else 0
        kind = page[h]
        if kind == 0x05:                         # interior table page
            ncells = int.from_bytes(page[h + 3:h + 5], "big")
            stack.append(int.from_bytes(page[h + 8:h + 12], "big"))
            for k in range(ncells):
                off = int.from_bytes(page[h + 12 + 2 * k:h + 14 + 2 * k], "big")
                if 0 < off < len(page) - 4:
                    stack.append(int.from_bytes(page[off:off + 4], "big"))
        elif kind == 0x0D:
            for local, size, ov in _leaf_cells(pages, n, page, usable):
                full = _full_payload(pages, local, size, ov, usable)
                if full is None:
                    continue
                try:
                    yield _decode(full)
                except (IndexError, ValueError, UnicodeDecodeError):
                    continue


def metric_row(vals) -> Optional[tuple]:
    """A decoded record as a `metric` row, or None when it is not one (the shape and a JSON rule are required)."""
    if not isinstance(vals, (list, tuple)) or len(vals) != 6:
        return None
    mid, owner, name, rule, text, at = vals
    if not all(isinstance(v, str) for v in (mid, owner, name, rule)) or not mid or not owner:
        return None
    if text is not None and not isinstance(text, str):
        return None
    if isinstance(at, bool) or not isinstance(at, (int, float)):
        return None
    try:
        r = json.loads(rule)
    except ValueError:
        return None
    if not isinstance(r, dict) or "measure" not in r:
        return None
    return (mid, owner, name, rule, text, float(at))


def _shape_ok(types: list) -> bool:
    def text(t):
        return t >= 13 and t & 1
    return (len(types) == 6 and all(text(t) for t in types[:4]) and (types[4] == 0 or text(types[4]))
            and (1 <= types[5] <= 9))


def _metric_root(pages: Pages, usable: int) -> Optional[int]:
    p1 = pages.get(1)
    if not p1 or p1[100] not in (0x05, 0x0D):
        return None
    for vals in _btree_rows(pages, 1, usable):
        if len(vals) == 5 and vals[0] == "table" and vals[1] == "metric" and isinstance(vals[3], int):
            return vals[3]
    return None


def _scan_rows(pages: Pages, usable: int) -> list:
    out = []
    for n in range(1, pages.count + 1):
        page = pages.get(n)
        if page is None or page[100 if n == 1 else 0] != 0x0D:
            continue
        for local, size, ov in _leaf_cells(pages, n, page, usable):
            try:
                if not _shape_ok(_types(local)):
                    continue
            except (IndexError, ValueError):
                continue
            full = _full_payload(pages, local, size, ov, usable)
            try:
                row = metric_row(_decode(full)) if full is not None else None
            except (IndexError, ValueError, UnicodeDecodeError):
                row = None
            if row:
                out.append((row, pages.from_wal(n)))
    return out


def _via_sqlite(main: str, wal: Wal, scratch: str) -> list:
    """(a) The WAL holds page 1: lay every committed frame over a COPY of the main file and let SQLite read it."""
    ps = wal.page_size
    need = max(_size(main) or 0, wal.db_pages * ps)
    if shutil.disk_usage(os.path.dirname(scratch)).free < need + _SPARE_BYTES:
        raise OSError("not enough free space for a scratch copy")
    shutil.copyfile(main, scratch)
    try:
        with open(scratch, "r+b") as w, open(wal.path, "rb") as src:
            for pg, off in sorted(wal.pages.items()):
                src.seek(off)
                w.seek((pg - 1) * ps)
                w.write(src.read(ps))
            if wal.db_pages:
                w.truncate(wal.db_pages * ps)
            w.seek(18)
            w.write(b"\x01\x01")                 # rollback-journal mode: the copy has no WAL of its own
        conn = sqlite3.connect(_ro_uri(scratch, immutable=True), uri=True)
        try:
            got = conn.execute("SELECT id, owner, name, rule, text, created_at FROM metric").fetchall()
        finally:
            conn.close()
        return [r for r in (metric_row(list(g)) for g in got) if r]
    finally:
        try:
            os.remove(scratch)                   # our own scratch copy; the quarantined set is never touched
        except OSError:
            pass


def recover_metric_rows(qdir: str, base: str) -> tuple:
    """([metric rows], report) from a quarantined set. Reads the set; never writes it."""
    main = os.path.join(qdir, base)
    wal = read_wal(main + "-wal")
    report: dict = {"attempts": [], "wal": None, "method": None}
    if wal is not None:
        report["wal"] = {"page_size": wal.page_size, "commits": wal.frames, "pages": len(wal.pages),
                         "has_page1": 1 in wal.pages}
    rows: list = []
    if wal is not None and 1 in wal.pages and os.path.exists(main):
        scratch = os.path.join(os.path.dirname(qdir), "." + os.path.basename(qdir) + ".scratch.db")
        try:
            rows = _via_sqlite(main, wal, scratch)
            report["attempts"].append({"method": "wal-page1-sqlite", "rows": len(rows)})
            if rows:
                report["method"] = "wal-page1-sqlite"
        except (OSError, sqlite3.Error) as e:
            report["attempts"].append({"method": "wal-page1-sqlite", "error": f"{type(e).__name__}: {e}"[:200]})
    if not rows and os.path.exists(main):
        sizes = [wal.page_size] if wal is not None and wal.pages else []
        try:
            with open(main, "rb") as fh:
                h = fh.read(100)
            hp = int.from_bytes(h[16:18], "big") if len(h) >= 18 else 0
            hp = 65536 if hp == 1 else hp
            if hp in _PAGE_SIZES and hp not in sizes:
                sizes.append(hp)
        except OSError:
            pass
        sizes += [s for s in _PAGE_SIZES if s not in sizes]
        for ps in sizes:
            try:
                pages = Pages(main, wal, ps)
            except OSError as e:
                report["attempts"].append({"method": "pages", "error": f"{type(e).__name__}: {e}"[:200]})
                break
            try:
                usable = _usable(pages)
                root = _metric_root(pages, usable)
                if root:
                    got = [r for r in (metric_row(v) for v in _btree_rows(pages, root, usable)) if r]
                    report["attempts"].append({"method": "btree", "page_size": ps, "rows": len(got)})
                    if got:
                        rows, report["method"] = got, "btree"
                        break
                found = _scan_rows(pages, usable)
                report["attempts"].append({"method": "scan", "page_size": ps, "rows": len(found)})
                if found:
                    # a freed page can hold an older copy of a row: the WAL's (newer) copy wins, then the first seen
                    best: dict = {}
                    conflicts = 0
                    for row, newer in found:
                        have = best.get(row[0])
                        if have is None:
                            best[row[0]] = (row, newer)
                        elif have[0] != row:
                            conflicts += 1
                            if newer and not have[1]:
                                best[row[0]] = (row, newer)
                    rows, report["method"] = [r for r, _ in best.values()], "scan"
                    report["scan_conflicting_copies"] = conflicts
                    report["scan_caveat"] = ("a page scan reads freed pages too: a metric a member had deleted "
                                             "can come back, and they can delete it again")
                    break
            finally:
                pages.close()
    uniq: dict = {}
    for r in rows:
        uniq.setdefault(r[0], r)
    rows = list(uniq.values())
    report["metric_rows"] = len(rows)
    report["members"] = len({r[1] for r in rows})
    report["recoverable"] = bool(rows)
    return rows, report


# ── the repair: quarantine, then recover in the background ──────────────────────────────────────

def _write_report(qdir: str, report: dict) -> None:
    path = qdir + REPORT_SUFFIX
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(report, fh, indent=1, sort_keys=True)
    os.replace(tmp, path)


def recover(qdir: str, base: str, apply: Callable[[list, dict], dict]) -> Optional[dict]:
    """Recover one quarantined set (once: a set with its report is done). `apply(rows, report)` inserts the rows
    and re-queues history; its counts join the report. A failure leaves no report, so the next boot retries."""
    if os.path.exists(qdir + REPORT_SUFFIX):
        return None
    try:
        sizes = {s or "db": _size(os.path.join(qdir, base + s)) for s in ("",) + SIDECARS}
        try:
            with open(os.path.join(qdir, base), "rb") as fh:
                head = fh.read(16)
        except OSError:
            head = b""
        rows, report = recover_metric_rows(qdir, base)
        report.update({"store": base, "quarantine": os.path.basename(qdir), "header16": head.hex(),
                       "sizes": sizes, "at": _dt.datetime.now(_dt.timezone.utc).isoformat(timespec="seconds")})
        report.update(apply(rows, report) or {})
        if not report["recoverable"]:
            report["note"] = ("nothing recoverable automatically: the quarantined files are kept unchanged "
                              "for manual work")
        _write_report(qdir, report)
    except Exception as e:                       # noqa: BLE001 - a failed recovery never breaks the store
        _log.error("[breadth-custom-repair] recovery from %s failed: %s: %s (quarantine kept; the next boot "
                   "retries)", qdir, type(e).__name__, str(e)[:200])
        return None
    if report["recoverable"]:
        _log.warning("[breadth-custom-repair] recovered %d metric rows (%d members) via %s from %s; inserted %s, "
                     "already present %s; history re-queued for %s rules; report %s",
                     report["metric_rows"], report["members"], report["method"], os.path.basename(qdir),
                     report.get("inserted"), report.get("already_present"), report.get("history_requeued"),
                     qdir + REPORT_SUFFIX)
    else:
        _log.error("[breadth-custom-repair] NOTHING recoverable from %s (attempts: %s); quarantine kept for manual "
                   "work; history re-queued for %s rules; report %s", os.path.basename(qdir),
                   ",".join(f"{a.get('method')}={a.get('rows', a.get('error'))}" for a in report["attempts"]) or "none",
                   report.get("history_requeued"), qdir + REPORT_SUFFIX)
    return report


def _start(qdir: str, base: str, apply: Callable, wait: bool) -> None:
    if wait:
        recover(qdir, base, apply)
        return
    t = threading.Thread(target=recover, args=(qdir, base, apply), daemon=True, name="breadth-custom-recover")
    _threads.append(t)
    t.start()


def repair(path: str, apply: Callable[[list, dict], dict], wait: bool = False) -> Optional[str]:
    """Quarantine `path` if SQLite says it is not a database, then recover from it. The quarantine directory, or
    None when there was nothing to do."""
    qdir = quarantine(path)
    if qdir:
        _start(qdir, os.path.basename(path), apply, wait)
    return qdir


def repair_at_boot(path: str, apply: Callable[[list, dict], dict], wait: bool = False) -> dict:
    """Once at boot: repair an unreadable store, and finish any earlier set whose recovery a deploy cut short."""
    out = {"quarantined": None, "resumed": []}
    out["quarantined"] = repair(path, apply, wait=wait)
    for qdir in quarantined_sets(path):
        if qdir != out["quarantined"] and not os.path.exists(qdir + REPORT_SUFFIX):
            out["resumed"].append(qdir)
            _start(qdir, os.path.basename(path), apply, wait)
    return out


def wait_recoveries(timeout: float = 30.0) -> None:
    """Tests and shutdown: let the background recoveries finish."""
    for t in list(_threads):
        t.join(timeout)
    _threads[:] = [t for t in _threads if t.is_alive()]
