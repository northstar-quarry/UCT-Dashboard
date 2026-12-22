// Test-only: writes a DAY SNAPSHOT (UMS1) of a list of raw minute frames, so a rail can hand the consumer the snapshot
// of a day of its own making. Never imported by product code (it uses node's zlib).
//
// ⛔ NOT A SECOND AUTHORITY ON THE FORMAT. api/services/minute_snapshot.py defines and writes it; the browser's only
// reader is ../snapshot.js. This is that writer's `add_frame` / `parts` / `assemble`, byte for byte: snapWriter.test.js
// holds it to the Python writer's fixtures (every section, inflated, is the same bytes).

import zlib from 'node:zlib'
import { crc32, NO_SEQ, RAW_SCALE, FLAG_AV, FLAG_DAILY, FLAG_DAILY_STALE, FLAG_DAILY_PREV, KIND_ONTIME } from '../codec'
import { shardOf } from '../snapshot'

const MAX_SCALED = 2 ** 50
const P10 = [1, 10, 100, 1e3, 1e4, 1e5, 1e6, 1e7, 1e8]
const u32 = (b, p) => (b[p] | (b[p + 1] << 8) | (b[p + 2] << 16)) + b[p + 3] * 16777216
const putU32 = (out, n) => { out.push(n & 255, (n >>> 8) & 255, (n >>> 16) & 255, Math.floor(n / 16777216) & 255) }
const putVarint = (out, n) => { let v = n; while (v >= 128) { out.push((v % 128) | 0x80); v = Math.floor(v / 128) } out.push(v) }
const zz = (n) => (n >= 0 ? n * 2 : -n * 2 - 1)
const unzz = (z) => (z % 2 === 0 ? z / 2 : -(z + 1) / 2)
const ascii = (s) => Array.from(s, (c) => c.charCodeAt(0))
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0)

function baseOf(pk, pc, k) {
  if (pk < 0) return 0
  if (pk === k) return pc
  if (k > pk) { const x = pc * P10[k - pk]; return x >= -MAX_SCALED && x <= MAX_SCALED ? x : 0 }
  const p = P10[pk - k]
  return pc % p === 0 ? pc / p : 0
}

/**
 * @param {Uint8Array[]} frames   the day's RAW frames, in order (one day)
 * @param {object} [o]
 * @param {number} [o.n]          shards (the publisher's 256)
 * @param {number} [o.epoch]      the writer's epoch (default: the last frame's)
 * @returns {{ bytes: Uint8Array, meta: object, raw: { chain: Uint8Array, shards: Uint8Array[] } }}
 *          `meta`: head.json's `snap` entry ({ v, seq, name, hdr, chain, shards, bytes })
 */
export function writeSnapshot(frames, { n = 256, epoch = null, level = 6 } = {}) {
  if (!frames.length) throw new Error('no frame')
  const syms = new Map()        // sym -> { n, fi, pk, pc, akv, aav, cols: [8 arrays] }
  const chain = []
  let daily = new Map()         // sym -> { bytes, prev }: the newest daily record this epoch's frames carried
  let dEpoch = null
  let day = null, minute0 = null
  frames.forEach((b, fi) => {
    const flags = b[5], seq = u32(b, 12), prevSeq = u32(b, 16), ep = u32(b, 20), minute = u32(b, 24)
    if (day === null) { day = u32(b, 8); minute0 = minute - seq }
    if (u32(b, 8) !== day || minute !== minute0 + seq) throw new Error(`frame ${seq} is not of the day`)
    chain.push({ seq, prevSeq, epoch: ep, flags })
    const withAv = (flags & FLAG_AV) !== 0
    let pos = 28
    const varint = () => { let v = 0, mul = 1, x; do { x = b[pos++]; v += (x & 0x7F) * mul; mul *= 128 } while (x & 0x80); return v }
    const nSym = varint()
    const names = []
    let prev = ''
    for (let i = 0; i < nSym; i++) {
      const shared = b[pos], len = b[pos + 1]
      pos += 2
      let s = prev.slice(0, shared)
      for (let j = 0; j < len; j++) s += String.fromCharCode(b[pos + j])
      pos += len
      names.push(s)
      prev = s
    }
    const nBlocks = varint()
    for (let bi = 0; bi < nBlocks; bi++) {
      const bmin = varint()
      const kind = b[pos++]
      const count = varint()
      let idx = -1
      for (let r = 0; r < count; r++) {
        idx += varint() + 1
        const name = names[idx]
        let st = syms.get(name)
        if (!st) { st = { n: 0, fi: 0, pk: -1, pc: 0, akv: -1, aav: 0, cols: [[], [], [], [], [], [], [], []] }; syms.set(name, st) }
        const c = st.cols
        const code = kind === KIND_ONTIME && bmin === minute ? 0 : kind === KIND_ONTIME ? 3 : kind
        putVarint(c[0], (fi - st.fi) * 4 + code)
        if (code) { if (code === 3) c[0].push(kind); putVarint(c[0], zz(minute - bmin)) }
        st.fi = fi
        st.n++
        const sc = b[pos++]
        c[1].push(sc)
        const k = sc & 0x0F, kv = sc >> 4
        if (k === RAW_SCALE) { for (let j = 0; j < 32; j++) c[2].push(b[pos + j]); pos += 32; st.pk = -1 } else {
          const O = unzz(varint())
          const dc = unzz(varint())
          const dh = varint(), dl = varint()                      // (their zz values, carried as they are)
          putVarint(c[2], zz(O - baseOf(st.pk, st.pc, k)))
          putVarint(c[3], zz(dc)); putVarint(c[4], dh); putVarint(c[5], dl)
          st.pk = k
          st.pc = O + dc
        }
        if (kv === RAW_SCALE) {
          for (let j = 0; j < 8; j++) c[6].push(b[pos + j])
          pos += 8
          if (withAv) { for (let j = 0; j < 8; j++) c[7].push(b[pos + j]); pos += 8 }
        } else {
          const V = varint()
          putVarint(c[6], V)
          if (withAv) {
            const a = varint()
            if (a === 0) c[7].push(0)
            else {
              const av = a - 1
              putVarint(c[7], zz(av - (st.akv === kv ? st.aav + V : 0)) + 1)
              st.akv = kv
              st.aav = av
            }
          }
        }
      }
    }
    // the daily rows as the publisher's epoch has sent them (tests/minute_snapshot_fixture.daily_as_sent)
    if (ep !== dEpoch) { dEpoch = ep; daily = new Map() }
    if (flags & FLAG_DAILY_STALE) daily = new Map()
    if (flags & FLAG_DAILY) {
      const withPrev = (flags & FLAG_DAILY_PREV) !== 0
      const count = varint()
      let idx = -1
      for (let r = 0; r < count; r++) {
        idx += varint() + 1
        const a = pos
        const sc = b[pos++]
        const k = sc & 0x0F, kv = sc >> 4
        if (k === RAW_SCALE) pos += 32; else { varint(); varint(); varint(); varint() }
        if (kv === RAW_SCALE) pos += withPrev ? 16 : 8; else { varint(); if (withPrev) varint() }
        daily.set(names[idx], { bytes: b.subarray(a, pos), prev: withPrev })
      }
    }
    if (pos !== b.length - 4) throw new Error(`frame ${seq}: not read to its end`)
  })
  const seq = chain[chain.length - 1].seq
  const withCrc = (out) => { const u = new Uint8Array(out.length + 4); u.set(out); const c = crc32(u, 0, out.length); u[out.length] = c & 255; u[out.length + 1] = (c >>> 8) & 255; u[out.length + 2] = (c >>> 16) & 255; u[out.length + 3] = (c >>> 24) & 255; return u }
  // the chain
  const ch = [...ascii('UMSC'), 1, 0, 0, 0]
  putU32(ch, day); putU32(ch, seq); putU32(ch, minute0)
  putVarint(ch, chain.length)
  let lastSeq = -1, lastEpoch = null
  for (const f of chain) {
    putVarint(ch, f.seq - (lastSeq + 1))
    ch.push(f.flags)
    const link = lastSeq >= 0 && f.prevSeq === lastSeq ? 0 : f.prevSeq === NO_SEQ ? 1 : 2
    const fresh = f.epoch !== lastEpoch
    ch.push(link | (fresh ? 4 : 0))
    if (link === 2) putVarint(ch, f.prevSeq)
    if (fresh) putU32(ch, f.epoch)
    lastSeq = f.seq
    lastEpoch = f.epoch
  }
  const rawChain = withCrc(ch)
  // the shards
  const by = Array.from({ length: n }, () => [])
  for (const name of new Set([...syms.keys(), ...daily.keys()])) by[shardOf(name, n)].push(name)
  const rawShards = by.map((names, k) => {
    names.sort(cmp)
    const mine = names.filter((s) => daily.has(s))
    const withPrev = mine.length > 0 && mine.every((s) => daily.get(s).prev)
    const out = [...ascii('UMSH'), 1, withPrev ? 1 : 0, k & 255, k >> 8]
    putU32(out, day); putU32(out, seq); putU32(out, chain.length)
    putVarint(out, names.length)
    let prev = ''
    for (const s of names) {
      let shared = 0
      while (shared < prev.length && shared < s.length && shared < 255 && prev[shared] === s[shared]) shared++
      out.push(shared, s.length - shared, ...ascii(s.slice(shared)))
      prev = s
    }
    for (const s of names) putVarint(out, syms.get(s)?.n ?? 0)
    putVarint(out, mine.length)
    let last = -1
    for (const s of mine) {
      const i = names.indexOf(s)
      putVarint(out, i - last - 1)
      last = i
      const d = daily.get(s)
      if (d.prev !== withPrev) throw new Error('snapWriter: a shard mixing daily rows with and without the prev close')
      for (const x of d.bytes) out.push(x)
    }
    for (let c = 0; c < 8; c++) {
      let len = 0
      for (const s of names) len += syms.get(s)?.cols[c].length ?? 0
      putVarint(out, len)
      for (const s of names) { const col = syms.get(s)?.cols[c]; if (col) for (let i = 0; i < col.length; i++) out.push(col[i]) }
    }
    return withCrc(out)
  })
  const gz = (u) => new Uint8Array(zlib.gzipSync(u, { level }))
  const chainGz = gz(rawChain)
  const shardsGz = rawShards.map(gz)
  const hdr = [...ascii('UMS1'), 1, 0, 0, 0]
  putU32(hdr, day); putU32(hdr, seq); putU32(hdr, epoch ?? chain[chain.length - 1].epoch); putU32(hdr, n); putU32(hdr, chainGz.length)
  for (const s of shardsGz) putU32(hdr, s.length)
  const header = withCrc(hdr)
  const total = header.length + chainGz.length + shardsGz.reduce((a, s) => a + s.length, 0)
  const bytes = new Uint8Array(total)
  let at = 0
  for (const part of [header, chainGz, ...shardsGz]) { bytes.set(part, at); at += part.length }
  const meta = { v: 1, seq, name: `snap-${String(seq).padStart(4, '0')}-1795000000000.bin`, hdr: header.length, chain: chainGz.length,
    shards: shardsGz.map((s) => s.length), bytes: total }
  return { bytes, meta, raw: { chain: rawChain, shards: rawShards }, day }
}

/** A fetch answer for a snapshot URL (`.../snap-....bin` or with `?parts=o:n,...`), as the edge gives it; null when the
 *  URL names another object. `stream`: the whole object in chunks of that many bytes. */
export function snapResponse(url, meta, bytes, { stream = 0 } = {}) {
  const [path, query] = String(url).split('?')
  if (path.split('/').pop() !== meta.name) return null
  if (query) {
    const m = /^parts=(.+)$/.exec(query)
    if (!m) return new Response('{}', { status: 400 })
    const ranges = m[1].split(',').map((p) => p.split(':').map(Number))
    const out = new Uint8Array(ranges.reduce((a, r) => a + r[1], 0))
    let at = 0
    for (const [o, len] of ranges) { if (o + len > bytes.length) return new Response('{}', { status: 416 }); out.set(bytes.subarray(o, o + len), at); at += len }
    return new Response(out)
  }
  if (!stream) return new Response(bytes.slice())
  let pos = 0
  return new Response(new ReadableStream({
    pull(c) {
      if (pos >= bytes.length) { c.close(); return }
      c.enqueue(bytes.slice(pos, Math.min(bytes.length, pos + stream)))
      pos += stream
    },
  }))
}
