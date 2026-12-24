// app/src/lib/minuteFrames/snapshot.js — the browser's reader of the DAY SNAPSHOT ("UMS1").
//
// The format is defined (and written) by api/services/minute_snapshot.py; read its header before changing anything
// here. tests/fixtures/minute_frames/snap_* holds snapshots the Python writer made of whole day files, and
// snapshot.test.js must get from them, row for row and bit for bit, what codec.js gets from the day file itself.
//
// ⭐ WHAT IT IS FOR (2026-12-21). A page opened mid-session read today.bin (every frame of the day: 62 MB at 14:30 ET,
// 50 MB on the wire) before any device copy was current. The snapshot is the same day SYMBOL-MAJOR: the frame CHAIN
// (each frame's seq, link, epoch and flags: all the consumer's checks need), and every symbol's rows and newest daily
// row in `n` SHARDS by a hash of its name, each gzip on its own. head.json names every section's place (`snap`), so a
// device asks for the chain and the shards its charts need in one request (consumer.js), and the rest streams in behind.
//
// ⭐ EXACT. A row is the frame's record: the same scaled integers at the same scales, stored as deltas and by column.
// They are rebuilt here as integers (all below 2**53) and divided by 10**k exactly as codec.js does, so every value
// is the float the frame decodes to.
//
// ⭐ A SYMBOL'S ROWS COME OUT AS THE ROLLUP'S QUEUE HOLDS THEM (rollup.js "THE REPLAY IS LAZY"): flat
// [minute, kind, o, h, l, c, v, av] per row (av NaN: none), in the order the frames carried them, with a marker row
// ([GAP_ROW, gap index, 0...]) where each gap the chain shows fell among them (`markers`: the frame index it was marked
// before, half a step: see decodeShard). Rows of a frame the reader REFUSES (`skip`) are left out, as its frame is.

import { FrameError, NO_SEQ, RAW_SCALE, KNOWN_FLAGS, FLAG_AV, crc32, inflateIfGzip } from './codec.js'

export const SNAP_VERSION = 1
/** The most shards a head may name (the publisher writes 256). */
export const SNAP_SHARDS_MAX = 4096
/** The rollup's marker row (rollup.js GAP_ROW): a queued row's first number when it marks a gap. */
export const GAP_ROW = -1
export const SHARD_FLAG_DAILY_PREV = 0x01
const SNAP_NAME_RE = /^snap-\d{4}-\d{10,16}\.bin$/
const POW10 = [1, 10, 100, 1e3, 1e4, 1e5, 1e6, 1e7, 1e8]
const MAX_SCALED = 2 ** 50

const u32 = (b, p) => (b[p] | (b[p + 1] << 8) | (b[p + 2] << 16)) + b[p + 3] * 16777216
const magicAt = (b, p) => String.fromCharCode(b[p], b[p + 1], b[p + 2], b[p + 3])

/** A symbol's spelling for `shardOf`: upper case, letters and digits only (the feed's 'BRK.B', a device's 'BRK-B'). */
export function normSym(sym) { return String(sym).toUpperCase().replace(/[^A-Z0-9]/g, '') }

/** The shard holding `sym`: FNV-1a (32 bit) of `normSym(sym)`, modulo `n` (minute_snapshot.shard_of). */
export function shardOf(sym, n) {
  const s = normSym(sym)
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0
  return h % n
}

/**
 * head.json's `snap`, checked: { seq, name, hdr, chain, n, lens, offs (each shard's offset in the object), bytes }, or
 * null when it is not an entry this reader can use (another version, a shape it does not know): the day file then.
 */
export function snapMeta(head) {
  const s = head?.snap
  if (!s || s.v !== SNAP_VERSION || !Number.isInteger(s.seq) || s.seq < 0 || typeof s.name !== 'string' || !SNAP_NAME_RE.test(s.name)) return null
  if (!Number.isInteger(s.hdr) || !Number.isInteger(s.chain) || s.chain <= 0 || !Array.isArray(s.shards)) return null
  const n = s.shards.length
  if (n < 1 || n > SNAP_SHARDS_MAX || s.hdr !== 28 + 4 * n + 4) return null
  const offs = new Array(n)
  let at = s.hdr + s.chain
  for (let i = 0; i < n; i++) {
    const len = s.shards[i]
    if (!Number.isInteger(len) || len <= 0) return null
    offs[i] = at
    at += len
  }
  if (s.bytes !== at || Number(s.name.slice(5, 9)) !== s.seq) return null
  return { seq: s.seq, name: s.name, hdr: s.hdr, chain: s.chain, n, lens: s.shards.slice(), offs, bytes: at }
}

/** The object's header (its first `hdr` bytes): { day, seq, epoch, n, chain, lens }. Proves its CRC. */
export function snapHeader(u8) {
  const b = u8
  if (b.length < 36 || magicAt(b, 0) !== 'UMS1') throw new FrameError('not a snapshot')
  if (b[4] !== SNAP_VERSION) throw new FrameError(`unsupported snapshot version ${b[4]}`)
  const n = u32(b, 20)
  const hdr = 28 + 4 * n + 4
  if (n < 1 || n > SNAP_SHARDS_MAX || b.length < hdr) throw new FrameError('truncated snapshot header')
  if (crc32(b, 0, hdr - 4) !== u32(b, hdr - 4)) throw new FrameError('snapshot header crc mismatch')
  const lens = new Array(n)
  for (let i = 0; i < n; i++) lens[i] = u32(b, 28 + 4 * i)
  return { day: u32(b, 8), seq: u32(b, 12), epoch: u32(b, 16), n, chain: u32(b, 24), lens, hdr }
}

/** Does the object's header say what head.json's entry said (`meta`: snapMeta)? */
export function headerMatches(h, meta) {
  return h.seq === meta.seq && h.n === meta.n && h.chain === meta.chain && h.hdr === meta.hdr && h.lens.every((x, i) => x === meta.lens[i])
}

/** One gzip section, inflated (the platform's decoder: codec.inflateIfGzip). A section that is not gzip is refused. */
export async function inflateSection(u8) {
  if (!(u8 && u8.length > 18 && u8[0] === 0x1f && u8[1] === 0x8b)) throw new FrameError('section is not gzip')
  return inflateIfGzip(u8)
}

let _p = 0
/** An unsigned LEB128 at `p` (values up to 2**53: arithmetic, never `<<`); `_p` is left after it. */
function vint(b, p, end) {
  let n = 0, mul = 1, x
  do {
    if (p >= end) throw new FrameError('truncated varint')
    x = b[p++]
    n += (x & 0x7F) * mul
    mul *= 128
  } while (x & 0x80)
  _p = p
  return n
}
const unzz = (z) => (z % 2 === 0 ? z / 2 : -(z + 1) / 2)

/** The open's base at scale k: the previous close (scale pk, integer pc) when it is an integer there, else 0. */
function baseOf(pk, pc, k) {
  if (pk < 0) return 0
  if (pk === k) return pc
  if (k > pk) { const x = pc * POW10[k - pk]; return x >= -MAX_SCALED && x <= MAX_SCALED ? x : 0 }
  const p = POW10[pk - k]
  return pc % p === 0 ? pc / p : 0
}

/**
 * The CHAIN section (inflated): { day, seq, minute0, frames: [{ day, seq, prevSeq, epoch, minute, flags }] }, every frame
 * of the day through `seq` as its header said, in the day file's order.
 */
export function decodeChain(u8) {
  const b = u8
  if (b.length < 24 || magicAt(b, 0) !== 'UMSC') throw new FrameError('not a snapshot chain')
  if (b[4] !== SNAP_VERSION) throw new FrameError(`unsupported chain version ${b[4]}`)
  const end = b.length - 4
  if (crc32(b, 0, end) !== u32(b, end)) throw new FrameError('chain crc mismatch')
  const day = u32(b, 8), seq = u32(b, 12), minute0 = u32(b, 16)
  let pos = 20
  const n = vint(b, pos, end); pos = _p
  const frames = new Array(n)
  let last = -1, epoch = null
  for (let i = 0; i < n; i++) {
    const s = last + 1 + vint(b, pos, end); pos = _p
    if (pos + 2 > end) throw new FrameError('truncated chain')
    const flags = b[pos], link = b[pos + 1]
    pos += 2
    const kind = link & 3
    let prevSeq
    if (kind === 0) { if (last < 0) throw new FrameError('bad chain link'); prevSeq = last }
    else if (kind === 1) prevSeq = NO_SEQ
    else if (kind === 2) { prevSeq = vint(b, pos, end); pos = _p }
    else throw new FrameError('bad chain link')
    if (link & 4) { if (pos + 4 > end) throw new FrameError('truncated chain'); epoch = u32(b, pos); pos += 4 }
    if (epoch === null) throw new FrameError('chain entry without an epoch')
    frames[i] = { day, seq: s, prevSeq, epoch, minute: minute0 + s, flags }
    last = s
  }
  if (pos !== end || (n && frames[n - 1].seq !== seq)) throw new FrameError('bad chain')
  return { day, seq, minute0, frames }
}

/**
 * One SHARD (inflated) of the snapshot `chain` is of.
 * @param {Uint8Array} u8
 * @param {object} chain                  decodeChain's answer
 * @param {object} [o]
 * @param {number} [o.k]                  the shard asked for (checked against the shard's own)
 * @param {Array<[number, number]>} [o.markers]  [[at, gap index]] by `at`: a gap marked while the chain was walked,
 *        `at` = the index of the frame it was marked before, less a half (a gap marked AFTER frame i's rows: i + 0.5).
 *        Each becomes a marker row in every symbol's rows, before its first row of a later frame
 * @param {Uint8Array} [o.skip]           per frame index: 1 = its rows are left out (a frame this reader refuses)
 * @param {(sym:string) => boolean} [o.accept]  a symbol it refuses gets no rows (its daily row is still given)
 * @returns {{ k:number, symbols: Array<{ sym:string, rows:number[]|null, n:number, daily:object|null }> }}
 *        rows: flat [minute, kind, o, h, l, c, v, av] and marker rows (null: no row); n: its rows (markers not counted)
 */
export function decodeShard(u8, chain, { k = null, markers = null, skip = null, accept = null } = {}) {
  const b = u8
  if (b.length < 24 || magicAt(b, 0) !== 'UMSH') throw new FrameError('not a snapshot shard')
  if (b[4] !== SNAP_VERSION) throw new FrameError(`unsupported shard version ${b[4]}`)
  const end = b.length - 4
  if (crc32(b, 0, end) !== u32(b, end)) throw new FrameError('shard crc mismatch')
  const flags = b[5], own = b[6] | (b[7] << 8)
  const frames = chain.frames
  if (u32(b, 8) !== chain.day || u32(b, 12) !== chain.seq || u32(b, 16) !== frames.length) throw new FrameError('the shard is not this chain\'s')
  if (k != null && own !== k) throw new FrameError('not the shard asked for')
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength)
  let pos = 20
  const nSym = vint(b, pos, end); pos = _p
  const names = new Array(nSym)
  let prev = ''
  for (let i = 0; i < nSym; i++) {
    if (pos + 2 > end) throw new FrameError('truncated symbol table')
    const shared = b[pos], len = b[pos + 1]
    pos += 2
    if (pos + len > end) throw new FrameError('truncated symbol table')
    let s = prev.slice(0, shared)
    for (let j = 0; j < len; j++) s += String.fromCharCode(b[pos + j])
    pos += len
    names[i] = s
    prev = s
  }
  const counts = new Array(nSym)
  for (let i = 0; i < nSym; i++) { counts[i] = vint(b, pos, end); pos = _p }
  // the daily rows: a frame's DAILY records (codec.js `records`), the 6th value the prevDay close
  const withPrev = (flags & SHARD_FLAG_DAILY_PREV) !== 0
  const daily = new Array(nSym).fill(null)
  const nDaily = vint(b, pos, end); pos = _p
  let idx = -1
  for (let r = 0; r < nDaily; r++) {
    idx += vint(b, pos, end) + 1; pos = _p
    if (idx >= nSym || pos >= end) throw new FrameError('bad daily record')
    const sc = b[pos++]
    const pk = sc & 0x0F, kv = sc >> 4
    const d = { o: 0, h: 0, l: 0, c: 0, v: 0 }
    if (pk === RAW_SCALE) {
      if (pos + 32 > end) throw new FrameError('truncated daily record')
      d.o = dv.getFloat64(pos, true); d.h = dv.getFloat64(pos + 8, true); d.l = dv.getFloat64(pos + 16, true); d.c = dv.getFloat64(pos + 24, true)
      pos += 32
    } else {
      if (pk > 8) throw new FrameError('bad price scale')
      const o = unzz(vint(b, pos, end)); pos = _p
      const c = o + unzz(vint(b, pos, end)); pos = _p
      const dh = unzz(vint(b, pos, end)); pos = _p
      const dl = unzz(vint(b, pos, end)); pos = _p
      const p = POW10[pk]
      d.o = o / p; d.c = c / p; d.h = (Math.max(o, c) + dh) / p; d.l = (Math.min(o, c) - dl) / p
    }
    if (kv === RAW_SCALE) {
      if (pos + (withPrev ? 16 : 8) > end) throw new FrameError('truncated daily record')
      d.v = dv.getFloat64(pos, true); pos += 8
      if (withPrev) { const x = dv.getFloat64(pos, true); pos += 8; d.pc = Number.isNaN(x) ? null : x }
    } else {
      if (kv > 8) throw new FrameError('bad volume scale')
      d.v = vint(b, pos, end) / POW10[kv]; pos = _p
      if (withPrev) { const a = vint(b, pos, end); pos = _p; d.pc = a === 0 ? null : (a - 1) / POW10[kv] }
    }
    daily[idx] = d
  }
  // the 8 columns
  const at = new Array(8), stop = new Array(8)
  for (let c = 0; c < 8; c++) {
    const len = vint(b, pos, end); pos = _p
    if (pos + len > end) throw new FrameError('truncated column')
    at[c] = pos
    stop[c] = pos + len
    pos += len
  }
  if (pos !== end) throw new FrameError('trailing bytes')
  let pPre = at[0], pSc = at[1], pO = at[2], pDc = at[3], pDh = at[4], pDl = at[5], pV = at[6], pAv = at[7]
  const ePre = stop[0], eSc = stop[1], eO = stop[2], eDc = stop[3], eDh = stop[4], eDl = stop[5], eV = stop[6], eAv = stop[7]
  const nFrames = frames.length
  const nMark = markers ? markers.length : 0
  const symbols = new Array(nSym)
  for (let i = 0; i < nSym; i++) {
    const sym = names[i]
    const count = counts[i]
    const keep = count > 0 && (!accept || accept(sym))
    const rows = keep ? [] : null
    let kept = 0
    let fi = 0, pk = -1, pc = 0, akv = -1, aav = 0, mi = 0
    for (let r = 0; r < count; r++) {
      const pre = vint(b, pPre, ePre); pPre = _p
      fi += Math.floor(pre / 4)
      const code = pre % 4
      if (fi >= nFrames) throw new FrameError('row names a frame outside the chain')
      const fr = frames[fi]
      let kind = 0, minute = fr.minute
      if (code) {
        if (code === 3) { if (pPre >= ePre) throw new FrameError('truncated row'); kind = b[pPre++] } else kind = code
        minute = fr.minute - unzz(vint(b, pPre, ePre)); pPre = _p
      }
      if (pSc >= eSc) throw new FrameError('truncated row')
      const sc = b[pSc++]
      const kk = sc & 0x0F, kv = sc >> 4
      let o, h, l, c
      if (kk === RAW_SCALE) {
        if (pO + 32 > eO) throw new FrameError('truncated row')
        o = dv.getFloat64(pO, true); h = dv.getFloat64(pO + 8, true); l = dv.getFloat64(pO + 16, true); c = dv.getFloat64(pO + 24, true)
        pO += 32
        pk = -1
      } else {
        if (kk > 8) throw new FrameError('bad price scale')
        const O = (pk === kk ? pc : baseOf(pk, pc, kk)) + unzz(vint(b, pO, eO)); pO = _p
        const C = O + unzz(vint(b, pDc, eDc)); pDc = _p
        const H = Math.max(O, C) + unzz(vint(b, pDh, eDh)); pDh = _p
        const L = Math.min(O, C) - unzz(vint(b, pDl, eDl)); pDl = _p
        const p = POW10[kk]
        o = O / p; h = H / p; l = L / p; c = C / p
        pk = kk; pc = C
      }
      const withAv = (fr.flags & FLAG_AV) !== 0
      let v, av = NaN
      if (kv === RAW_SCALE) {
        if (pV + 8 > eV) throw new FrameError('truncated row')
        v = dv.getFloat64(pV, true); pV += 8
        if (withAv) { if (pAv + 8 > eAv) throw new FrameError('truncated row'); av = dv.getFloat64(pAv, true); pAv += 8 }
      } else {
        if (kv > 8) throw new FrameError('bad volume scale')
        const V = vint(b, pV, eV); pV = _p
        v = V / POW10[kv]
        if (withAv) {
          const a = vint(b, pAv, eAv); pAv = _p
          if (a !== 0) {
            const A = (akv === kv ? aav + V : 0) + unzz(a - 1)
            av = A / POW10[kv]
            akv = kv; aav = A
          }
        }
      }
      if (!keep || (skip && skip[fi])) continue
      // the gaps marked before this row's frame, where they fell (see the header)
      while (mi < nMark && markers[mi][0] < fi) { rows.push(GAP_ROW, markers[mi][1], 0, 0, 0, 0, 0, 0); mi++ }
      rows.push(minute, kind, o, h, l, c, v, av)
      kept++
    }
    if (keep && kept) { while (mi < nMark) { rows.push(GAP_ROW, markers[mi][1], 0, 0, 0, 0, 0, 0); mi++ } }
    symbols[i] = { sym, rows: keep && kept ? rows : null, n: kept, daily: daily[i] }
  }
  if (pPre !== ePre || pSc !== eSc || pO !== eO || pDc !== eDc || pDh !== eDh || pDl !== eDl || pV !== eV || pAv !== eAv) {
    throw new FrameError('a column was not read to its end')
  }
  return { k: own, symbols }
}

/** A chain entry as the frame the consumer checks (consumer.js applyChecked): its header and no rows. A frame whose
 *  flags this reader does not know is the frame codec.js REFUSES (`refused`), exactly as in the day file. */
export function chainFrame(e) {
  const head = { day: e.day, seq: e.seq, prevSeq: e.prevSeq, epoch: e.epoch, minute: e.minute, flags: e.flags }
  if (e.flags & ~KNOWN_FLAGS) return { refused: true, error: `unknown flags 0x${e.flags.toString(16)}`, ...head }
  return {
    ...head, withAv: (e.flags & FLAG_AV) !== 0, complete: (e.flags & 0x02) === 0, dailyStale: (e.flags & 0x08) !== 0,
    hasDaily: (e.flags & 0x04) !== 0, symbols: [], blocks: [], n: 0, daily: null, fromSnap: true,
  }
}
