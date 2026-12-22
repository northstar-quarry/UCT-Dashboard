"""Universe minute frames: the DAY SNAPSHOT ("UMS1"), the day so far in a form a device reads IN PART.

WHY (2026-12-21). A page opened mid-session read `today.bin` before any of its device copies was current: every
frame of the day as published, 62 MB at 14:30 ET (50 MB gzipped on the wire, 2-2.5 s on a fast line, far longer on
a slow one), and until it was down every chart asked the server. Measured on production's 12-21 day file (54.3 MB
raw, 635 frames, 1.48 M minute rows of 16,092 symbols): 51% of it is the DAILY sections (1.81 M rows, each frame
re-sending the day rows that changed, of which a device keeps the newest per symbol: 165 KB), 14% the symbol tables
(one per frame), and the minute rows themselves 19 MB. And a member's chart needs ONE symbol's rows, not 16,092.

So the publisher also writes the day SYMBOL-MAJOR: every symbol's minute rows in the order the frames carried them,
its newest daily row, and the frame CHAIN (each frame's seq, link, epoch and flags: what a device needs to find the
same gaps, the same incomplete minutes and the same daily trust as a device that read every frame). The symbols are
split into `N_SHARDS` SHARDS by a hash of the name, each compressed on its own, so a device asks the edge for the
chain and the few shards its charts need (`?parts=`, a few hundred KB) and is current for those symbols in two round
trips; the whole object (7-9 MB for that day: columns of small deltas compress where interleaved varints do not)
streams in behind them, a shard at a time.

EXACT, BY THE FRAME'S OWN RULE. A row here is the frame's record: the same scaled integers at the same scales
(minute_frames `_record`), only stored as deltas (the open against the symbol's previous close, the accumulated
volume against its previous value plus this minute's) and by column. The decoder rebuilds the integers and divides
by 10**k exactly as the frame decoder does, so every value is the frame's float, bit for bit
(`decode_snapshot` equals `decode_today` row for row: tests/test_minute_snapshot.py, and on production's day file).

THE OBJECT  `live1m/<date>/snap-<SSSS>-<id>.bin`, written ONCE (a new name each time; nothing is ever rewritten)
    0   4s  magic b"UMS1"
    4   u8  version (1)
    5   u8  reserved, u16 reserved
    8   u32 day (YYYYMMDD)
    12  u32 seq        the newest frame inside (the snapshot is the day through that frame, no further)
    16  u32 epoch      the publisher epoch that wrote it
    20  u32 n_shards
    24  u32 chain_len  bytes of the CHAIN section (gzip)
    28  n_shards x u32 the bytes of each shard (gzip)
    ..  u32 CRC-32 of every byte before it
    then the CHAIN section, then the shards, in order. head.json names it (`snap`: {v, seq, name, hdr, chain,
    shards, bytes}), so a device knows every offset before it asks.

CHAIN (gunzipped)
    4s b"UMSC", u8 version, 3 reserved, u32 day, u32 seq, u32 minute0 (the unix minute of seq 0: every frame's
    minute is minute0 + seq), varint n_frames, then per frame, in the day file's order:
        varint  seq - (the previous entry's seq + 1)      (the first: seq)
        u8      the frame's flags byte, as published
        u8      link: bit0-1 0 = prev_seq is the previous entry's seq, 1 = NO_SEQ, 2 = a varint prev_seq follows;
                      bit2   = a u32 epoch follows (the first entry, and every epoch change)
    u32 CRC-32 of every byte before it

SHARD k (gunzipped): the symbols whose `shard_of(name)` is k
    4s b"UMSH", u8 version, u8 flags (bit0: every daily row carries the prevDay close), u16 k, u32 day, u32 seq,
    u32 n_frames (the chain's)
    varint n_symbols, the symbol table (front-coded as a frame's: `u8 shared, u8 len, bytes`, strictly increasing)
    n_symbols x varint n_rows
    varint n_daily, then n_daily x (varint symbol gap, a frame's DAILY record): the publisher's newest daily row
    8 columns, each `varint byte length` + bytes, every symbol's rows in table order:
        pre   varint (frame index - the symbol's previous row's frame index) * 4 + code   (its first row: from 0)
              code 0: an ON-TIME row of the frame's own minute; 1 LATE / 2 REPLACE: a zz varint follows, the frame's
              minute minus the row's; 3: `u8 kind` and that zz varint follow (an on-time row of another minute)
        sc    u8 scales, as a frame's record (price scale k | volume scale kv << 4)
        o     k <= 8: zz (O - base), base = the symbol's previous close at this row's scale when that is an integer
              within +-2**50 (else 0; the first row: 0);  k == 15: the four float64 o, h, l, c
        dc    k <= 8: zz (C - O)
        dh    k <= 8: zz (H - max(O, C))
        dl    k <= 8: zz (min(O, C) - L)
        v     kv <= 8: varint V;  kv == 15: float64 v
        av    only for a row of a frame with FLAG_AV.  kv <= 8: 0 = absent, else zz (AV - pred) + 1, pred = the
              symbol's previous AV + this row's V when that row had the same volume scale (else 0);
              kv == 15: float64 av (NaN = absent)
    u32 CRC-32 of every byte before it

`app/src/lib/minuteFrames/snapshot.js` is the decoder twin, pinned by tests/fixtures/minute_frames/snap_*.
"""
from __future__ import annotations

import gzip
import math
import struct
import zlib
from typing import Optional

from api.services import minute_frames as mf

MAGIC = b"UMS1"
CHAIN_MAGIC = b"UMSC"
SHARD_MAGIC = b"UMSH"
VERSION = 1
#: The shards of a snapshot. A device asks for the ones its charts need, so a shard is small (20-60 KB gzipped at
#: 14:30 ET), and head.json lists every shard's length (~1.5 KB).
N_SHARDS = 256
SHARD_FLAG_DAILY_PREV = 0x01

_HDR = struct.Struct("<4sBBHIIIII")           # magic, version, 0, 0, day, seq, epoch, n_shards, chain_len (28 bytes)
_CHAIN_HDR = struct.Struct("<4sB3xIII")       # magic, version, day, seq, minute0 (20 bytes)
_SHARD_HDR = struct.Struct("<4sBBHIII")       # magic, version, flags, k, day, seq, n_frames (20 bytes)
_P10 = tuple(10 ** k for k in range(mf.MAX_SCALE + 1))
_COLS = 8                                     # pre, sc, o, dc, dh, dl, v, av
PRE, SC, O, DC, DH, DL, V, AV = range(_COLS)


class SnapshotError(ValueError):
    """The bytes are not a whole, valid snapshot (or the frames given cannot make one)."""


def norm(sym: str) -> str:
    """A symbol's spelling for `shard_of`: upper case, letters and digits only, so the feed's 'BRK.B' and a
    device's 'BRK-B' name one shard."""
    return "".join(ch for ch in sym.upper() if ("A" <= ch <= "Z") or ("0" <= ch <= "9"))


def shard_of(sym: str, n: int = N_SHARDS) -> int:
    """The shard holding `sym`: FNV-1a (32 bit) of `norm(sym)`, modulo `n`."""
    h = 0x811C9DC5
    for ch in norm(sym).encode("ascii"):
        h = ((h ^ ch) * 0x01000193) & 0xFFFFFFFF
    return h % n


def snap_name(seq: int, ident: int) -> str:
    return f"snap-{seq:04d}-{ident}.bin"


def _zz(n: int) -> int:
    return (n << 1) if n >= 0 else ((-n << 1) - 1)


def _unzz(z: int) -> int:
    return (z >> 1) if not (z & 1) else -((z + 1) >> 1)


def _base(pk: int, pc: int, k: int) -> int:
    """The open's base at scale k: the previous close (scale pk, integer pc) when it is an integer there."""
    if pk < 0:
        return 0
    if pk == k:
        return pc
    if k > pk:
        b = pc * _P10[k - pk]
        return b if -mf.MAX_SCALED <= b <= mf.MAX_SCALED else 0
    q, r = divmod(pc, _P10[pk - k])
    return q if r == 0 else 0


class _Sym:
    __slots__ = ("n", "fi", "pk", "pc", "akv", "aav", "cols")

    def __init__(self):
        self.n = 0
        self.fi = 0
        self.pk = -1          # the previous row's price scale (-1: none, or it was raw)
        self.pc = 0           # ...and its close, as that scale's integer
        self.akv = -1         # the volume scale of the previous row that carried an av
        self.aav = 0          # ...and that av
        self.cols = [bytearray() for _ in range(_COLS)]


class SnapWriter:
    """The day so far, symbol-major, built one published frame at a time (`add_frame`: the frame's RAW bytes, so a
    live frame, a day read back at a restart and a repaired day all go through the one path) and written out at a
    roll (`parts` on the thread that adds frames, `assemble` anywhere: it only compresses)."""

    def __init__(self, *, day: int, epoch: int, n_shards: int = N_SHARDS):
        self.day = day
        self.epoch = epoch
        self.n_shards = n_shards
        self.minute0 = mf.minute_of_seq(day, 0)
        self.frames: list = []          # the chain: (seq, prev_seq, epoch, flags)
        self.syms: dict = {}            # sym -> _Sym
        self.rows = 0
        self.seq = mf.NO_SEQ

    # ── one frame ────────────────────────────────────────────────────────────────

    def add_frame(self, raw: bytes) -> None:
        """One frame as published (RAW bytes). Raises SnapshotError when it is not this day's next frame."""
        buf = raw
        if len(buf) < 32 or buf[:4] != mf.MAGIC or buf[4] != mf.VERSION:
            raise SnapshotError("not a minute frame")
        _m, _v, flags, _r, day, seq, prev_seq, epoch, minute = mf._HDR.unpack_from(buf, 0)
        if day != self.day or minute != self.minute0 + seq:
            raise SnapshotError(f"frame {seq} is not of day {self.day}")
        if self.frames and seq <= self.frames[-1][0]:
            raise SnapshotError(f"frame {seq} does not follow {self.frames[-1][0]}")
        if flags & ~(mf.FLAG_AV | mf.FLAG_INCOMPLETE | mf.FLAG_DAILY | mf.FLAG_DAILY_STALE | mf.FLAG_DAILY_PREV):
            raise SnapshotError(f"frame {seq} carries a flag this writer does not know")
        fi = len(self.frames)
        with_av = bool(flags & mf.FLAG_AV)
        pos = 28
        # the symbol table
        n_sym = 0
        shift = 0
        while True:
            b = buf[pos]
            pos += 1
            n_sym |= (b & 0x7F) << shift
            if b < 0x80:
                break
            shift += 7
        names = []
        prev = b""
        for _ in range(n_sym):
            shared, ln = buf[pos], buf[pos + 1]
            pos += 2
            prev = prev[:shared] + buf[pos:pos + ln]
            pos += ln
            names.append(prev.decode("ascii"))
        syms = self.syms
        states = [None] * n_sym          # this frame's symbols' states, looked up once each
        get_varint = mf._get_varint
        n_blocks, pos = get_varint(buf, pos)
        rows = 0
        for _ in range(n_blocks):
            bmin, pos = get_varint(buf, pos)
            kind = buf[pos]
            pos += 1
            n, pos = get_varint(buf, pos)
            if kind == mf.KIND_ONTIME and bmin == minute:
                code, tail = 0, b""
            else:
                extra = bytearray()
                if kind == mf.KIND_ONTIME:
                    code = 3
                    extra.append(kind)
                else:
                    code = kind
                mf._put_zz(extra, minute - bmin)
                tail = bytes(extra)
            idx = -1
            for _r2 in range(n):
                # (the record, read as minute_frames._read_records does, kept as integers)
                gap, pos = get_varint(buf, pos)
                idx += gap + 1
                st = states[idx]
                if st is None:
                    name = names[idx]
                    st = syms.get(name)
                    if st is None:
                        st = syms[name] = _Sym()
                    states[idx] = st
                cols = st.cols
                pre = ((fi - st.fi) << 2) | code
                c0 = cols[PRE]
                while pre >= 0x80:
                    c0.append((pre & 0x7F) | 0x80)
                    pre >>= 7
                c0.append(pre)
                if tail:
                    c0 += tail
                st.fi = fi
                st.n += 1
                sc = buf[pos]
                pos += 1
                cols[SC].append(sc)
                k, kv = sc & 0x0F, sc >> 4
                if k == mf.RAW_SCALE:
                    cols[O] += buf[pos:pos + 32]
                    pos += 32
                    st.pk = -1
                else:
                    z, pos = get_varint(buf, pos)
                    o_int = (z >> 1) if not (z & 1) else -((z + 1) >> 1)
                    p0 = pos
                    z, pos = get_varint(buf, pos)
                    dc = (z >> 1) if not (z & 1) else -((z + 1) >> 1)
                    p1 = pos
                    _z, pos = get_varint(buf, pos)
                    p2 = pos
                    _z, pos = get_varint(buf, pos)
                    pk = st.pk
                    d = o_int - (st.pc if pk == k else _base(pk, st.pc, k))
                    d = (d << 1) if d >= 0 else ((-d << 1) - 1)
                    co = cols[O]
                    while d >= 0x80:
                        co.append((d & 0x7F) | 0x80)
                        d >>= 7
                    co.append(d)
                    cols[DC] += buf[p0:p1]          # (the frame's own zz bytes: the same integers)
                    cols[DH] += buf[p1:p2]
                    cols[DL] += buf[p2:pos]
                    st.pk = k
                    st.pc = o_int + dc
                if kv == mf.RAW_SCALE:
                    cols[V] += buf[pos:pos + 8]
                    pos += 8
                    if with_av:
                        cols[AV] += buf[pos:pos + 8]
                        pos += 8
                else:
                    p0 = pos
                    v_int, pos = get_varint(buf, pos)
                    cols[V] += buf[p0:pos]
                    if with_av:
                        a, pos = get_varint(buf, pos)
                        ca = cols[AV]
                        if a == 0:
                            ca.append(0)
                        else:
                            av = a - 1
                            d = av - ((st.aav + v_int) if st.akv == kv else 0)
                            d = ((d << 1) if d >= 0 else ((-d << 1) - 1)) + 1
                            while d >= 0x80:
                                ca.append((d & 0x7F) | 0x80)
                                d >>= 7
                            ca.append(d)
                            st.akv = kv
                            st.aav = av
            rows += n
        self.frames.append((seq, prev_seq, epoch, flags))
        self.seq = seq
        self.rows += rows

    # ── the object ───────────────────────────────────────────────────────────────

    def _chain(self) -> bytes:
        out = bytearray(_CHAIN_HDR.pack(CHAIN_MAGIC, VERSION, self.day, self.seq & 0xFFFFFFFF, self.minute0))
        mf._put_varint(out, len(self.frames))
        last_seq, last_epoch = -1, None
        for seq, prev_seq, epoch, flags in self.frames:
            mf._put_varint(out, seq - (last_seq + 1))
            out.append(flags)
            link = 0 if (last_seq >= 0 and prev_seq == last_seq) else 1 if prev_seq == mf.NO_SEQ else 2
            new_epoch = epoch != last_epoch
            out.append(link | (4 if new_epoch else 0))
            if link == 2:
                mf._put_varint(out, prev_seq)
            if new_epoch:
                out += struct.pack("<I", epoch)
            last_seq, last_epoch = seq, epoch
        out += struct.pack("<I", zlib.crc32(out) & 0xFFFFFFFF)
        return bytes(out)

    def parts(self, daily: Optional[dict] = None) -> dict:
        """The snapshot as it stands, NOT yet compressed: {"day", "seq", "epoch", "chain": bytes, "shards": [bytes]}.
        `daily` = {sym: (o, h, l, c, v[, prev_close])}, the publisher's newest daily rows as of the newest frame.
        Reads this writer (run it on the thread that adds frames); the result is its own copy."""
        if not self.frames:
            raise SnapshotError("no frame yet")
        daily = daily or {}
        n = self.n_shards
        by_shard = [[] for _ in range(n)]
        for name in set(self.syms) | set(daily):
            by_shard[shard_of(name, n)].append(name)
        shards = []
        for k in range(n):
            names = sorted(by_shard[k], key=lambda s: s.encode("ascii"))
            index = {s: i for i, s in enumerate(names)}
            mine = [s for s in names if s in daily]
            daily_prev = bool(mine) and all(len(tuple(daily[s])) > 5 for s in mine)
            out = bytearray(_SHARD_HDR.pack(SHARD_MAGIC, VERSION, SHARD_FLAG_DAILY_PREV if daily_prev else 0, k,
                                            self.day, self.seq & 0xFFFFFFFF, len(self.frames)))
            mf._symbol_table(out, names)
            states = [self.syms.get(s) for s in names]
            for st in states:
                mf._put_varint(out, st.n if st is not None else 0)
            mf._put_varint(out, len(mine))
            prev = -1
            for s in mine:
                i = index[s]
                mf._put_varint(out, i - prev - 1)
                prev = i
                mf._record(out, tuple(daily[s])[:6] if daily_prev else tuple(daily[s])[:5], daily_prev)
            for c in range(_COLS):
                col = b"".join(st.cols[c] for st in states if st is not None)
                mf._put_varint(out, len(col))
                out += col
            out += struct.pack("<I", zlib.crc32(out) & 0xFFFFFFFF)
            shards.append(bytes(out))
        return {"day": self.day, "seq": self.seq, "epoch": self.epoch, "chain": self._chain(), "shards": shards,
                "frames": len(self.frames), "rows": self.rows, "symbols": len(self.syms)}


#: A section's gzip header, FIXED: no mtime, no name, and "unknown" as the system that wrote it (zlib's own gzip
#: header names the platform, so the same section was different bytes on Windows and on Linux).
_GZIP_HEAD = b"\x1f\x8b\x08\x00\x00\x00\x00\x00\x00\xff"


def gzip_section(raw: bytes, level: int = 6) -> bytes:
    """One section as a gzip member with the fixed header. `level` 0 writes STORED blocks by hand, so the bytes
    depend on nothing but `raw` (the fixtures the browser is pinned to)."""
    if level == 0:
        out = bytearray(_GZIP_HEAD)
        pos = 0
        while True:
            chunk = raw[pos:pos + 0xFFFF]
            pos += len(chunk)
            final = pos >= len(raw)
            out.append(1 if final else 0)
            out += struct.pack("<HH", len(chunk), len(chunk) ^ 0xFFFF)
            out += chunk
            if final:
                break
        body = bytes(out[len(_GZIP_HEAD):])
    else:
        z = zlib.compressobj(level, zlib.DEFLATED, -15)
        body = z.compress(raw) + z.flush()
    return _GZIP_HEAD + body + struct.pack("<II", zlib.crc32(raw) & 0xFFFFFFFF, len(raw) & 0xFFFFFFFF)


def assemble(parts: dict, *, level: int = 6) -> tuple:
    """`SnapWriter.parts()` -> (the object's bytes, head.json's `snap` entry without its `name`). Only compresses
    and joins: safe on any thread."""
    chain = gzip_section(parts["chain"], level)
    shards = [gzip_section(s, level) for s in parts["shards"]]
    hdr = bytearray(_HDR.pack(MAGIC, VERSION, 0, 0, parts["day"], parts["seq"] & 0xFFFFFFFF,
                              parts["epoch"] & 0xFFFFFFFF, len(shards), len(chain)))
    for s in shards:
        hdr += struct.pack("<I", len(s))
    hdr += struct.pack("<I", zlib.crc32(hdr) & 0xFFFFFFFF)
    body = bytes(hdr) + chain + b"".join(shards)
    meta = {"v": VERSION, "seq": parts["seq"], "hdr": len(hdr), "chain": len(chain),
            "shards": [len(s) for s in shards], "bytes": len(body)}
    return body, meta


# ── decode (the tests' reference; the browser's is app/src/lib/minuteFrames/snapshot.js) ─────────────

def _crc_ok(buf: bytes) -> None:
    if len(buf) < 4 or zlib.crc32(buf[:-4]) & 0xFFFFFFFF != struct.unpack_from("<I", buf, len(buf) - 4)[0]:
        raise SnapshotError("crc mismatch")


def decode_header(body: bytes) -> dict:
    """The object's header: {day, seq, epoch, hdr, chain: (offset, length), shards: [(offset, length)]}."""
    if len(body) < _HDR.size + 4 or body[:4] != MAGIC or body[4] != VERSION:
        raise SnapshotError("not a snapshot")
    _m, _v, _a, _b, day, seq, epoch, n, chain_len = _HDR.unpack_from(body, 0)
    hdr = _HDR.size + 4 * n + 4
    if len(body) < hdr:
        raise SnapshotError("truncated")
    _crc_ok(body[:hdr])
    lens = struct.unpack_from(f"<{n}I", body, _HDR.size)
    off = hdr + chain_len
    shards = []
    for ln in lens:
        shards.append((off, ln))
        off += ln
    return {"day": day, "seq": seq, "epoch": epoch, "hdr": hdr, "chain": (hdr, chain_len), "shards": shards,
            "bytes": off}


def decode_chain(gz: bytes) -> dict:
    """The CHAIN section -> {day, seq, minute0, frames: [{seq, prev_seq, epoch, flags, minute}]}."""
    buf = gzip.decompress(gz)
    if len(buf) < _CHAIN_HDR.size + 4 or buf[:4] != CHAIN_MAGIC or buf[4] != VERSION:
        raise SnapshotError("not a chain")
    _crc_ok(buf)
    _m, _v, day, seq, minute0 = _CHAIN_HDR.unpack_from(buf, 0)
    n, pos = mf._get_varint(buf, _CHAIN_HDR.size)
    frames = []
    last_seq, epoch = -1, None
    for _ in range(n):
        d, pos = mf._get_varint(buf, pos)
        s = last_seq + 1 + d
        flags, link = buf[pos], buf[pos + 1]
        pos += 2
        kind = link & 3
        if kind == 0:
            prev_seq = last_seq
        elif kind == 1:
            prev_seq = mf.NO_SEQ
        elif kind == 2:
            prev_seq, pos = mf._get_varint(buf, pos)
        else:
            raise SnapshotError("bad link")
        if link & 4:
            (epoch,) = struct.unpack_from("<I", buf, pos)
            pos += 4
        if epoch is None or (kind == 0 and last_seq < 0):
            raise SnapshotError("bad chain entry")
        frames.append({"seq": s, "prev_seq": prev_seq, "epoch": epoch, "flags": flags, "minute": minute0 + s})
        last_seq = s
    if pos != len(buf) - 4 or (frames and frames[-1]["seq"] != seq):
        raise SnapshotError("bad chain")
    return {"day": day, "seq": seq, "minute0": minute0, "frames": frames}


def decode_shard(gz: bytes, chain: dict) -> dict:
    """One shard -> {"k", "symbols": {sym: {"rows": [(frame index, minute, kind, o, h, l, c, v, av)], "daily":
    (o, h, l, c, v[, prev_close]) | None}}}. `av` None when absent or when the frame carried none."""
    buf = gzip.decompress(gz)
    if len(buf) < _SHARD_HDR.size + 4 or buf[:4] != SHARD_MAGIC or buf[4] != VERSION:
        raise SnapshotError("not a shard")
    _crc_ok(buf)
    _m, _v, flags, k, day, seq, n_frames = _SHARD_HDR.unpack_from(buf, 0)
    frames = chain["frames"]
    if day != chain["day"] or seq != chain["seq"] or n_frames != len(frames):
        raise SnapshotError("the shard is not this chain's")
    end = len(buf) - 4
    pos = _SHARD_HDR.size
    n_sym, pos = mf._get_varint(buf, pos)
    names, prev = [], b""
    for _ in range(n_sym):
        shared, ln = buf[pos], buf[pos + 1]
        pos += 2
        prev = prev[:shared] + buf[pos:pos + ln]
        pos += ln
        names.append(prev.decode("ascii"))
    counts = []
    for _ in range(n_sym):
        c, pos = mf._get_varint(buf, pos)
        counts.append(c)
    n_daily, pos = mf._get_varint(buf, pos)
    daily, pos = mf._read_records(buf, pos, n_daily, names, bool(flags & SHARD_FLAG_DAILY_PREV))
    cols = []
    for _ in range(_COLS):
        ln, pos = mf._get_varint(buf, pos)
        cols.append([pos, pos + ln])
        pos += ln
    if pos != end:
        raise SnapshotError("trailing bytes")

    def varint(c):
        v, cols[c][0] = mf._get_varint(buf, cols[c][0])
        return v

    def take(c, n):
        p = cols[c][0]
        cols[c][0] = p + n
        return p

    out = {}
    for name, count in zip(names, counts):
        rows = []
        fi, pk, pc, akv, aav = 0, -1, 0, -1, 0
        for _ in range(count):
            pre = varint(PRE)
            fi += pre >> 2
            code = pre & 3
            if fi >= len(frames):
                raise SnapshotError("row names a frame outside the chain")
            fr = frames[fi]
            kind, minute = mf.KIND_ONTIME, fr["minute"]
            if code:
                if code == 3:
                    kind = buf[take(PRE, 1)]
                else:
                    kind = code
                minute = fr["minute"] - _unzz(varint(PRE))
            sc = buf[take(SC, 1)]
            kk, kv = sc & 0x0F, sc >> 4
            if kk == mf.RAW_SCALE:
                o, h, l, c = struct.unpack_from("<dddd", buf, take(O, 32))
                pk = -1
            else:
                o_int = _base(pk, pc, kk) + _unzz(varint(O))
                c_int = o_int + _unzz(varint(DC))
                h_int = max(o_int, c_int) + _unzz(varint(DH))
                l_int = min(o_int, c_int) - _unzz(varint(DL))
                p = mf._POW10[kk]
                o, h, l, c = o_int / p, h_int / p, l_int / p, c_int / p
                pk, pc = kk, c_int
            av = None
            with_av = bool(fr["flags"] & mf.FLAG_AV)
            if kv == mf.RAW_SCALE:
                (v,) = struct.unpack_from("<d", buf, take(V, 8))
                if with_av:
                    (av,) = struct.unpack_from("<d", buf, take(AV, 8))
                    av = None if math.isnan(av) else av
            else:
                v_int = varint(V)
                v = v_int / mf._POW10[kv]
                if with_av:
                    a = varint(AV)
                    if a:
                        a_int = ((aav + v_int) if akv == kv else 0) + _unzz(a - 1)
                        av = a_int / mf._POW10[kv]
                        akv, aav = kv, a_int
            rows.append((fi, minute, kind, o, h, l, c, v, av))
        out[name] = {"rows": rows, "daily": daily.get(name)}
    if any(c[0] != c[1] for c in cols):
        raise SnapshotError("a column was not read to its end")
    return {"k": k, "symbols": out}


def decode_snapshot(body: bytes) -> dict:
    """The whole object -> {"day", "seq", "epoch", "frames": [chain entries], "symbols": {sym: {"rows", "daily"}}}."""
    h = decode_header(body)
    off, ln = h["chain"]
    chain = decode_chain(body[off:off + ln])
    if chain["day"] != h["day"] or chain["seq"] != h["seq"]:
        raise SnapshotError("the chain is not this object's")
    symbols = {}
    for k, (off, ln) in enumerate(h["shards"]):
        sh = decode_shard(body[off:off + ln], chain)
        if sh["k"] != k:
            raise SnapshotError("a shard is out of place")
        for name, v in sh["symbols"].items():
            if shard_of(name, len(h["shards"])) != k:
                raise SnapshotError(f"{name} is in the wrong shard")
            symbols[name] = v
    return {"day": h["day"], "seq": h["seq"], "epoch": h["epoch"], "frames": chain["frames"], "symbols": symbols}
