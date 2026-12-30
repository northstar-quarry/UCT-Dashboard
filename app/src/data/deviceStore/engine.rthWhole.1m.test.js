// @vitest-environment node
// RTH_WHOLE ON A 1m PACK (2026-12-28; the worker's FFSEED_1M_WHOLE, api/services/ffseed_onemin_depth.py). The 1m pack
// named no symbol until that switch (engine.rthWhole.test.js asks at 5m). NO CLIENT CODE CHANGED for it: these cases
// pin that the device reads the key of a 1m pack as of any intraday pack, and that the copy it hands out says so.
//   E1 the codec names exactly the symbols a 1m trailer lists; no key: none
//   E2 a thin name whose last trade is not the closing minute, in a pack the manifest calls proven (as the 1m pack is:
//      `complete.proven`): the read is the whole copy and carries `rthWhole`; another symbol does not
//   E3 the same pack NOT proven: the copy that stops mid-session is not handed out complete, and then says nothing
//      (the name speaks only for a copy handed out whole: engine `_serve`)
import { describe, it, expect } from 'vitest'
import { createHash } from 'node:crypto'
import { createDeviceEngine } from './engine'
import { memoryIO } from './io'
import { parseTrailer, trailerLengthOf, PACK_TAIL_BYTES } from './codec'
import { seedPackOf, synthBars } from './testing/fixtures'

const sha = (b) => createHash('sha256').update(b).digest('hex')
const OPEN = Date.UTC(2026, 10, 18, 14, 30) / 1000         // 09:30 ET of the packs' as-of day (2026-11-18)
const AT_ASOF = () => Date.UTC(2026, 10, 18, 23, 0)
/** `n` minutes of that session from the open, every `every` minutes. */
const minutes = (n, seed, every = 1) => synthBars(n, { seed, step: 60 }).map((r, i) => ({ ...r, t: OPEN + i * every * 60 }))
const THIN = minutes(40, 1, 5)                             // last trade 12:45 ET: not the closing minute
const FULL = minutes(390, 2)                               // every minute to 15:59 ET

function indexOf(pack) {
  const tlen = trailerLengthOf(pack.subarray(pack.length - PACK_TAIL_BYTES), pack.length)
  const dataEnd = pack.length - PACK_TAIL_BYTES - tlen
  return parseTrailer(pack.subarray(dataEnd, dataEnd + tlen), dataEnd, { tf: '1' })
}
async function holding(pack, proven) {
  const eng = createDeviceEngine({ now: AT_ASOF, io: memoryIO(new Map()), fetchFn: async () => new Response(pack) })
  const entry = { tf: '1', url: 'https://x.test/1.ffs', bytes: pack.length, sha256: sha(pack), build: '20261119T0131Z' }
  const r = await eng.ingest(proven ? { ...entry, complete: { proven: true } } : entry)
  expect(r.status).toBe('ingested')
  return eng
}

describe('a 1m pack that names a symbol whole', () => {
  const rows = { THIN, FULL }
  it('E1 the codec names exactly the listed symbols; no key: none', () => {
    expect([...indexOf(seedPackOf(rows, { tf: '1', rthWhole: ['THIN'] })).rthWhole]).toEqual(['THIN'])
    expect(indexOf(seedPackOf(rows, { tf: '1' })).rthWhole.size).toBe(0)
  })

  it('E2 in a proven pack the named thin copy is handed out whole and says so; another symbol does not', async () => {
    const eng = await holding(seedPackOf(rows, { tf: '1', rthWhole: ['THIN'] }), true)
    const a = eng.read('THIN', '1')
    expect(a.t.length).toBe(THIN.length)
    expect(a.t[0]).toBe(THIN[0].t)
    expect(a.rthWhole).toBe(true)
    expect(eng.read('FULL', '1').rthWhole).toBeUndefined()
    const plain = await holding(seedPackOf(rows, { tf: '1' }), true)
    expect(plain.read('THIN', '1').rthWhole).toBeUndefined()
  })

  it('E3 not proven: the copy that stops mid-session is not handed out complete and carries no name', async () => {
    const eng = await holding(seedPackOf(rows, { tf: '1', rthWhole: ['THIN'] }), false)
    const a = eng.read('THIN', '1')
    expect(a === null || a.rthWhole === undefined).toBe(true)
    if (a) expect(a.t.length).toBeLessThan(THIN.length)
  })
})
