// @vitest-environment node
// SERIES_FROM ON THE DEVICE (2026-12-09, FIX 2; codec.seriesFromOf). An intraday pack's trailer may state, per symbol, the
// server's own `series_from` (bars_fetch.series_from, the same statement as an /api/bars full answer's). The engine's read
// carries it as `seriesFrom`, and the source's hit hands it on (source.js `seriesFrom`) for the bar store's one rule
// (reducer `wholeFrom`). A malformed map, or a name the file does not hold, refuses the file; a pack without the key
// names nothing (every older pack); the SERVER's delta (__fixtures__/ffseed_delta.json case `5rth`) rebuilds a pack that
// states what the full pack states.
import { describe, it, expect } from 'vitest'
import { createHash } from 'node:crypto'
import { Buffer } from 'node:buffer'
import FIX from './__fixtures__/ffseed_delta.json'
import { createDeviceEngine } from './engine'
import { memoryIO } from './io'
import { parseTrailer, trailerLengthOf, PACK_TAIL_BYTES, DeviceFormatError } from './codec'
import { parseDelta } from './delta'
import { createDeviceSource } from './source'
import { seedPackOf, synthBars } from './testing/fixtures'

const sha = (b) => createHash('sha256').update(b).digest('hex')
const OPEN = Date.UTC(2026, 10, 18, 14, 30) / 1000
const session = (seed) => synthBars(78, { seed }).map((r, i) => ({ ...r, t: OPEN + i * 300 }))
const AT_ASOF = () => Date.UTC(2026, 10, 18, 23, 0)

function trailerOf(pack) {
  const tlen = trailerLengthOf(pack.subarray(pack.length - PACK_TAIL_BYTES), pack.length)
  const dataEnd = pack.length - PACK_TAIL_BYTES - tlen
  return { tlen, dataEnd, tr: JSON.parse(new TextDecoder().decode(pack.subarray(dataEnd, dataEnd + tlen))) }
}
const indexOf = (pack, tf = '5') => { const { tlen, dataEnd } = trailerOf(pack); return parseTrailer(pack.subarray(dataEnd, dataEnd + tlen), dataEnd, { tf }) }
function withKey(pack, value) {
  const { dataEnd, tr } = trailerOf(pack)
  tr.series_from = value
  const t = new TextEncoder().encode(JSON.stringify(tr))
  const out = new Uint8Array(dataEnd + t.length + PACK_TAIL_BYTES)
  out.set(pack.subarray(0, dataEnd), 0)
  out.set(t, dataEnd)
  new DataView(out.buffer).setUint32(dataEnd + t.length, t.length, true)
  out.set(pack.subarray(pack.length - 8), dataEnd + t.length + 8)
  return out
}
async function holding(pack) {
  const eng = createDeviceEngine({ now: AT_ASOF, io: memoryIO(new Map()), fetchFn: async () => new Response(pack) })
  const r = await eng.ingest({ tf: '5', url: 'https://x.test/5.ffs', bytes: pack.length, sha256: sha(pack), build: '20261119T0131Z' })
  return { eng, r }
}

describe('codec: the series_from trailer key', () => {
  const rows = { THIN: session(1), FULL: session(2) }
  it('states exactly the listed symbols; no key: none', () => {
    expect([...indexOf(seedPackOf(rows, { tf: '5', seriesFrom: { THIN: OPEN } })).seriesFrom]).toEqual([['THIN', OPEN]])
    expect(indexOf(seedPackOf(rows, { tf: '5' })).seriesFrom.size).toBe(0)
  })
  it('a malformed map or a name the file does not hold refuses the file', async () => {
    const good = seedPackOf(rows, { tf: '5', seriesFrom: { THIN: OPEN } })
    for (const bad of [{}, ['THIN'], { GONE: OPEN }, { THIN: -1 }, { THIN: '1' }, { THIN: 1.5 }, null]) {
      expect(() => indexOf(withKey(good, bad)), JSON.stringify(bad)).toThrow(DeviceFormatError)
    }
    const { eng, r } = await holding(withKey(good, { GONE: OPEN })).catch((e) => ({ r: { error: e } }))
    expect(r.error).toBeTruthy()
    if (eng) expect(eng.read('THIN', '5')).toBeNull()
  })
})

describe('engine and source: a read of a stated copy carries it', () => {
  it('the stated symbol carries `seriesFrom`, and the source hit hands it on; another symbol and a plain pack do not', async () => {
    const rows = { THIN: session(1), FULL: session(2) }
    const { eng } = await holding(seedPackOf(rows, { tf: '5', seriesFrom: { THIN: OPEN - 3600 } }))
    expect(eng.read('THIN', '5').seriesFrom).toBe(OPEN - 3600)
    expect(eng.read('FULL', '5').seriesFrom).toBeUndefined()
    const src = createDeviceSource({ load: async () => ({ peekBars: (s, t) => eng.read(s, t), getBars: async (s, t) => eng.read(s, t) }), current: () => null })
    expect((await src.read('THIN', '5'))?.seriesFrom).toBe(OPEN - 3600)
    expect((await src.read('FULL', '5'))?.seriesFrom).toBeNull()
    const { eng: plain } = await holding(seedPackOf(rows, { tf: '5' }))
    expect(plain.read('THIN', '5').seriesFrom).toBeUndefined()
  })
})

describe("the server's delta (fixture case 5rth)", () => {
  const C = FIX.cases['5rth']
  const bytesOf = (b64) => new Uint8Array(Buffer.from(b64, 'base64'))
  const ORIGIN = 'https://x.test'
  const base = bytesOf(C.base), next = bytesOf(C.new), delta = bytesOf(C.delta)
  const want = [...indexOf(next).seriesFrom]

  it('the delta states what the new pack states', () => {
    expect(want.map(([k]) => k)).toEqual(['THIN'])
    expect([...parseDelta(delta, { tf: '5' }).seriesFrom]).toEqual(want)
  })

  it('a held pack takes the delta and the rebuilt pack states the same', async () => {
    const files = { [ORIGIN + C.base_entry.url]: base, [ORIGIN + C.entry.url]: next, [ORIGIN + C.entry.delta.url]: delta }
    const fetchFn = async (url) => (files[String(url)] ? new Response(files[String(url)]) : new Response('no', { status: 404 }))
    const eng = createDeviceEngine({ now: () => Date.UTC(2026, 10, 20, 23, 0), io: memoryIO(new Map()), fetchFn })
    await eng.ingest({ tf: '5', build: FIX.base_build, url: ORIGIN + C.base_entry.url, bytes: base.length, sha256: sha(base) })
    const r = await eng.ingest({ tf: '5', build: FIX.build, ...C.entry, url: ORIGIN + C.entry.url, delta: { ...C.entry.delta, url: ORIGIN + C.entry.delta.url } })
    expect(r).toMatchObject({ status: 'ingested', via: 'delta' })
    expect(eng.read('THIN', '5').seriesFrom).toBe(want[0][1])
    expect(eng.read('FULL', '5').seriesFrom).toBeUndefined()
  })
})
