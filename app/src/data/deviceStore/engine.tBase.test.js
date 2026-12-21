// @vitest-environment node
// FORMAT VERSION 2 ON THE DEVICE (2026-12-19; codec.tBaseOf). A D / W / M series from before 1970 (BA, CAT, IBM, KO, XOM ...)
// is packed WHOLE: its record holds `t - SEED_T_BASE` (body, first / last, column CRC, all of stored times) and the trailer's
// `t_base` names it; the pack says version 2. The reader adds the base back after the record is proven, so the copy is the
// symbol's whole served series, true times, and `whole` means whole. A trailer whose version and key disagree, or a malformed
// key, refuses the file; the SERVER's delta (__fixtures__/ffseed_delta.json case `Dold`, version 3) rebuilds a pack that
// names the same base, and a keep / merge across a base change is refused.
import { describe, it, expect } from 'vitest'
import { createHash } from 'node:crypto'
import { Buffer } from 'node:buffer'
import { gunzipSync, gzipSync } from 'fflate'
import FIX from './__fixtures__/ffseed_delta.json'
import { createDeviceEngine } from './engine'
import { memoryIO } from './io'
import { parseTrailer, decodeRecord, trailerLengthOf, PACK_TAIL_BYTES, SEED_T_BASE, DeviceFormatError } from './codec'
import { parseDelta, applyDelta } from './delta'
import { bucketColumns } from './resample'
import { seedPackOf } from './testing/fixtures'

const sha = (b) => createHash('sha256').update(b).digest('hex')
const bytesOf = (b64) => new Uint8Array(Buffer.from(b64, 'base64'))
const unix = (iso) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 1000
const label = (t) => new Date(t * 1000).toISOString().slice(0, 10)
const C = FIX.cases.Dold
const ORIGIN = 'https://x.test'

function trailerOf(pack) {
  const tlen = trailerLengthOf(pack.subarray(pack.length - PACK_TAIL_BYTES), pack.length)
  const dataEnd = pack.length - PACK_TAIL_BYTES - tlen
  return { tlen, dataEnd, tr: JSON.parse(new TextDecoder().decode(pack.subarray(dataEnd, dataEnd + tlen))) }
}
const indexOf = (pack, tf = 'D') => { const { tlen, dataEnd } = trailerOf(pack); return parseTrailer(pack.subarray(dataEnd, dataEnd + tlen), dataEnd, { tf }) }
function readOf(pack, sym, tf = 'D') {
  const index = indexOf(pack, tf)
  const i = index.row.get(sym)
  return decodeRecord(index, i, pack.slice(index.off[i], index.off[i] + index.len[i]))
}
function withTrailer(pack, fn) {
  const { dataEnd, tr } = trailerOf(pack)
  fn(tr)
  const t = new TextEncoder().encode(JSON.stringify(tr))
  const out = new Uint8Array(dataEnd + t.length + PACK_TAIL_BYTES)
  out.set(pack.subarray(0, dataEnd), 0)
  out.set(t, dataEnd)
  new DataView(out.buffer).setUint32(dataEnd + t.length, t.length, true)
  out.set(pack.subarray(pack.length - 8), dataEnd + t.length + 8)
  return out
}
/** `delta` (a gzip-trailer delta) with its trailer edited by `fn`, written under `magic` (default: its own). */
function withDeltaTrailer(delta, fn, magic = null) {
  const n = delta.length
  const tlen = new DataView(delta.buffer, delta.byteOffset + n - 16, 8).getUint32(0, true)
  const dataEnd = n - 16 - tlen
  const tr = JSON.parse(new TextDecoder().decode(gunzipSync(delta.subarray(dataEnd, dataEnd + tlen))))
  fn(tr)
  const t = gzipSync(new TextEncoder().encode(JSON.stringify(tr)), { mtime: 0 })
  const out = new Uint8Array(dataEnd + t.length + 16)
  out.set(delta.subarray(0, dataEnd), 0)
  out.set(t, dataEnd)
  new DataView(out.buffer).setUint32(dataEnd + t.length, t.length, true)
  out.set(magic ? new TextEncoder().encode(magic) : delta.subarray(n - 8), dataEnd + t.length + 8)
  return out
}

describe('codec: a pack the SERVER built with a pre-1970 series (fixture case Dold)', () => {
  const next = bytesOf(C.new)

  it('decodes to the TRUE times, 1962 on, every row in order; the record itself is of stored times', () => {
    const idx = indexOf(next)
    expect([...idx.tBase]).toEqual([['CLIP', SEED_T_BASE], ['OLD', SEED_T_BASE]])
    expect(idx.whole).toBe(true)
    const old = readOf(next, 'OLD')
    expect(Array.from(old.t.subarray(0, 3), label)).toEqual(['1962-01-02', '1965-06-01', '1969-12-31'])
    expect(label(old.t[old.t.length - 1])).toBe('2026-11-20')
    expect(Array.from(old.o.subarray(0, 3))).toEqual([30, 30.25, 30.5])        // the generator's prices, row for row
    for (let k = 1; k < old.t.length; k++) expect(old.t[k]).toBeGreaterThan(old.t[k - 1])
    expect(idx.first[idx.row.get('OLD')]).toBe(unix('1962-01-02') - SEED_T_BASE)   // stored: >= 0
    expect(label(readOf(next, 'CLIP').t[0])).toBe('1966-03-01')
  })

  it('a version-1 pack is read as before (no base anywhere)', () => {
    const idx = indexOf(bytesOf(FIX.cases.Dwhole.new))
    expect(idx.tBase.size).toBe(0)
    expect(idx.rowBase).toBeNull()
  })

  it('a version and a key that disagree, or a malformed key, refuse the file', () => {
    const bad = [
      (tr) => { delete tr.t_base },                                    // v2 without its key: an older writer? never read
      (tr) => { tr.v = 1 },                                            // the key in a v1 trailer
      (tr) => { tr.v = 3 },
      (tr) => { tr.t_base = {} },
      (tr) => { tr.t_base = ['OLD'] },
      (tr) => { tr.t_base = { OLD: SEED_T_BASE + 86400 } },            // only THE base
      (tr) => { tr.t_base = { OLD: 0 } },
      (tr) => { tr.t_base = { OLD: String(SEED_T_BASE) } },
      (tr) => { tr.t_base = { OLD: SEED_T_BASE, GONE: SEED_T_BASE } },  // a name the file does not hold
    ]
    for (const fn of bad) expect(() => indexOf(withTrailer(next, fn)), String(fn)).toThrow(DeviceFormatError)
    const intraday = seedPackOf({ X: [{ t: 1_794_000_000, o: 1, h: 1, l: 1, c: 1, v: 1 }] }, { tf: '5' })
    expect(() => indexOf(withTrailer(intraday, (tr) => { tr.v = 2; tr.t_base = { X: SEED_T_BASE } }), '5')).toThrow(DeviceFormatError)
  })

  it('the test encoder writes what the server writes (version 2, the base, the same true times)', () => {
    const rows = [{ t: '1962-01-02', o: 1, h: 2, l: 0.5, c: 1.5, v: 10 }, { t: '1970-01-02', o: 1, h: 2, l: 0.5, c: 1.5, v: 11 }]
    const pack = seedPackOf({ OLD: rows, NEW: rows.slice(1) })
    const { tr } = trailerOf(pack)
    expect(tr.v).toBe(2)
    expect(tr.t_base).toEqual({ OLD: SEED_T_BASE })
    expect(Array.from(readOf(pack, 'OLD').t)).toEqual(rows.map((r) => unix(r.t)))
    expect(Array.from(readOf(pack, 'NEW').t)).toEqual([unix('1970-01-02')])
  })
})

describe('engine: the copy is the whole series, before 1970 too', () => {
  it('a read carries `whole` and the 1962 first row', async () => {
    const next = bytesOf(C.new)
    const eng = createDeviceEngine({ now: () => Date.UTC(2026, 10, 20, 23, 0), io: memoryIO(new Map()), fetchFn: async () => new Response(next) })
    const r = await eng.ingest({ tf: 'D', url: ORIGIN + C.entry.url, bytes: next.length, sha256: sha(next), build: FIX.build })
    expect(r).toMatchObject({ status: 'ingested' })
    const old = eng.read('OLD', 'D')
    expect(old.whole).toBe(true)
    expect(old.t[0]).toBe(unix('1962-01-02'))
  })

  it('its weeks and months straddle 1970 on the calendar (resample.bucketColumns)', () => {
    const t = ['1969-12-29', '1969-12-31', '1970-01-02', '1970-01-05'].map(unix)
    const cols = { t: Float64Array.from(t), o: Float64Array.of(1, 2, 3, 4), h: Float64Array.of(1, 2, 3, 4), l: Float64Array.of(1, 2, 3, 4), c: Float64Array.of(1, 2, 3, 4), v: Float64Array.of(1, 1, 1, 1) }
    expect(Array.from(bucketColumns(cols, 'W').t, label)).toEqual(['1970-01-02', '1970-01-09'])
    expect(Array.from(bucketColumns(cols, 'M').t, label)).toEqual(['1969-12-01', '1970-01-01'])
  })
})

describe("the server's delta (fixture case Dold, version 3)", () => {
  const base = bytesOf(C.base), next = bytesOf(C.new), delta = bytesOf(C.delta)

  it('names the new pack\'s base; a base change is a replace', () => {
    expect(C.ops).toEqual({ CLIP: 'replace', OLD: 'merge' })
    expect(String.fromCharCode(...delta.subarray(delta.length - 8))).toBe('UFFSDLT3')
    expect([...parseDelta(delta, { tf: 'D' }).tBase]).toEqual([...indexOf(next).tBase])
    expect([...indexOf(base).tBase]).toEqual([['OLD', SEED_T_BASE]])          // last night CLIP had none (1970 on)
  })

  it('a held pack takes it and the rebuilt pack names the same base and reads the same true times', async () => {
    const files = { [ORIGIN + C.base_entry.url]: base, [ORIGIN + C.entry.url]: next, [ORIGIN + C.entry.delta.url]: delta }
    const calls = []
    const fetchFn = async (url) => { calls.push(String(url)); return files[String(url)] ? new Response(files[String(url)]) : new Response('no', { status: 404 }) }
    const eng = createDeviceEngine({ now: () => Date.UTC(2026, 10, 20, 23, 0), io: memoryIO(new Map()), fetchFn })
    await eng.ingest({ tf: 'D', build: FIX.base_build, url: ORIGIN + C.base_entry.url, bytes: base.length, sha256: sha(base) })
    expect(label(readOf(base, 'CLIP').t[0])).toBe('1970-01-02')                 // last night's: from 1970 on
    calls.length = 0
    const r = await eng.ingest({ tf: 'D', build: FIX.build, ...C.entry, url: ORIGIN + C.entry.url, delta: { ...C.entry.delta, url: ORIGIN + C.entry.delta.url } })
    expect(r).toMatchObject({ status: 'ingested', via: 'delta' })
    expect(calls).toEqual([ORIGIN + C.entry.delta.url])
    for (const sym of ['OLD', 'CLIP']) {
      expect(Array.from(eng.read(sym, 'D').t), sym).toEqual(Array.from(readOf(next, sym).t))
    }
    expect(eng.read('CLIP', 'D').whole).toBe(true)
  })

  it('a version and a key that disagree refuse the delta; a keep or merge across a base change is refused', () => {
    expect(() => parseDelta(withDeltaTrailer(delta, (tr) => { delete tr.t_base }), { tf: 'D' })).toThrow(DeviceFormatError)
    expect(() => parseDelta(withDeltaTrailer(delta, (tr) => { tr.v = 2 }, 'UFFSDLT2'), { tf: 'D' })).toThrow(DeviceFormatError)
    expect(() => parseDelta(withDeltaTrailer(delta, (tr) => { tr.t_base.CLIP = 0 }), { tf: 'D' })).toThrow(DeviceFormatError)
    // CLIP's replace forged into a keep of last night's (1970-on) record
    const forged = withDeltaTrailer(delta, (tr) => { tr.symbols.CLIP[0] = 0; tr.symbols.CLIP[1] = 0; tr.symbols.CLIP[2] = 0; tr.symbols.CLIP[3] = 0 })
    const bi = indexOf(base)
    const read = (i) => base.slice(bi.off[i], bi.off[i] + bi.len[i])
    expect(() => [...applyDelta({ index: bi, read }, parseDelta(forged, { tf: 'D' }), forged)]).toThrow(/time base/)
    // the real one applies
    expect([...applyDelta({ index: bi, read }, parseDelta(delta, { tf: 'D' }), delta)].map((x) => x.sym)).toEqual(['CLIP', 'OLD'])
  })
})
