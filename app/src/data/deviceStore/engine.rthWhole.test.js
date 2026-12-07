// @vitest-environment node
// RTH_WHOLE ON THE DEVICE (2026-12-07; codec.rthWholeOf). An intraday pack's trailer may name the symbols whose window
// is EVERY regular-session bar the server can serve of them (a thin or young series). The engine's read carries
// `rthWhole` on such a copy, so a regular-hours view paints it at once however short (barStore/prefetch `_viewRows`).
// A malformed key, or a name the file does not hold, refuses the file; a pack without the key names nothing; the
// SERVER's delta (__fixtures__/ffseed_delta.json case `5rth`) rebuilds a pack that names what the full pack names.
import { describe, it, expect } from 'vitest'
import { createHash } from 'node:crypto'
import { Buffer } from 'node:buffer'
import FIX from './__fixtures__/ffseed_delta.json'
import { createDeviceEngine } from './engine'
import { memoryIO } from './io'
import { parseTrailer, trailerLengthOf, PACK_TAIL_BYTES, DeviceFormatError } from './codec'
import { parseDelta } from './delta'
import { seedPackOf, synthBars } from './testing/fixtures'

const sha = (b) => createHash('sha256').update(b).digest('hex')
/** The regular session of the packs' as-of day (seedPackOf's default 2026-11-18, EST): 09:30 to 15:55 ET, 78 5m rows. */
const OPEN = Date.UTC(2026, 10, 18, 14, 30) / 1000
const session = (seed) => synthBars(78, { seed }).map((r, i) => ({ ...r, t: OPEN + i * 300 }))
const AT_ASOF = () => Date.UTC(2026, 10, 18, 23, 0)

function trailerOf(pack) {
  const tlen = trailerLengthOf(pack.subarray(pack.length - PACK_TAIL_BYTES), pack.length)
  const dataEnd = pack.length - PACK_TAIL_BYTES - tlen
  return { tlen, dataEnd, tr: JSON.parse(new TextDecoder().decode(pack.subarray(dataEnd, dataEnd + tlen))) }
}
const indexOf = (pack, tf = '5') => { const { tlen, dataEnd } = trailerOf(pack); return parseTrailer(pack.subarray(dataEnd, dataEnd + tlen), dataEnd, { tf }) }
/** `pack` with its trailer's `rth_whole` replaced by `value`. */
function withKey(pack, value) {
  const { dataEnd, tr } = trailerOf(pack)
  tr.rth_whole = value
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

describe('codec: the rth_whole trailer key', () => {
  const rows = { THIN: session(1), FULL: session(2) }
  it('names exactly the listed symbols; no key: none', () => {
    expect([...indexOf(seedPackOf(rows, { tf: '5', rthWhole: ['THIN'] })).rthWhole]).toEqual(['THIN'])
    expect(indexOf(seedPackOf(rows, { tf: '5' })).rthWhole.size).toBe(0)
  })
  it('a malformed key or a name the file does not hold refuses the file, and the engine never swaps such a pack in', async () => {
    const good = seedPackOf(rows, { tf: '5', rthWhole: ['THIN'] })
    for (const bad of [[], 'THIN', [7], ['GONE'], null]) {
      expect(() => indexOf(withKey(good, bad)), JSON.stringify(bad)).toThrow(DeviceFormatError)
    }
    const { eng, r } = await holding(withKey(good, ['GONE'])).catch((e) => ({ r: { error: e } }))
    expect(r.error).toBeTruthy()
    if (eng) expect(eng.read('THIN', '5')).toBeNull()
  })
})

describe('engine: a read of a named copy says so', () => {
  it('the named symbol carries `rthWhole`; another symbol and a plain pack do not', async () => {
    const rows = { THIN: session(1), FULL: session(2) }
    const { eng } = await holding(seedPackOf(rows, { tf: '5', rthWhole: ['THIN'] }))
    const a = eng.read('THIN', '5')
    expect(a.rthWhole).toBe(true)
    expect(a.t[0]).toBe(rows.THIN[0].t)
    expect(eng.read('FULL', '5').rthWhole).toBeUndefined()
    const { eng: plain } = await holding(seedPackOf(rows, { tf: '5' }))
    expect(plain.read('THIN', '5').rthWhole).toBeUndefined()
  })
})

describe('the server\'s delta (fixture case 5rth)', () => {
  const C = FIX.cases['5rth']
  const bytesOf = (b64) => new Uint8Array(Buffer.from(b64, 'base64'))
  const ORIGIN = 'https://x.test'
  const base = bytesOf(C.base), next = bytesOf(C.new), delta = bytesOf(C.delta)

  it('the delta names what the new pack names', () => {
    expect([...parseDelta(delta, { tf: '5' }).rthWhole]).toEqual(['THIN'])
    expect([...indexOf(next).rthWhole]).toEqual(['THIN'])
  })

  it('a held pack takes the delta and the rebuilt pack names the same symbols', async () => {
    const files = { [ORIGIN + C.base_entry.url]: base, [ORIGIN + C.entry.url]: next, [ORIGIN + C.entry.delta.url]: delta }
    const calls = []
    const fetchFn = async (url) => { calls.push(String(url)); return files[String(url)] ? new Response(files[String(url)]) : new Response('no', { status: 404 }) }
    const eng = createDeviceEngine({ now: () => Date.UTC(2026, 10, 20, 23, 0), io: memoryIO(new Map()), fetchFn })
    await eng.ingest({ tf: '5', build: FIX.base_build, url: ORIGIN + C.base_entry.url, bytes: base.length, sha256: sha(base) })
    calls.length = 0
    const r = await eng.ingest({ tf: '5', build: FIX.build, ...C.entry, url: ORIGIN + C.entry.url, delta: { ...C.entry.delta, url: ORIGIN + C.entry.delta.url } })
    expect(r).toMatchObject({ status: 'ingested', via: 'delta' })
    expect(calls).toEqual([ORIGIN + C.entry.delta.url])
    expect(eng.read('THIN', '5').rthWhole).toBe(true)
    expect(eng.read('FULL', '5').rthWhole).toBeUndefined()
  })
})
