// ⭐ (2026-12-09, the 250-switch sweep: "Cannot read properties of undefined (reading 't')" in _findRecentBarByT) A PACK
// IMPORT NEVER STOPS AT ONE STORED SERIES. The import compares the pack's newest bar with the newest rows stored here.
// Of a CHUNKED record it read "the last two chunks"; a chunk is a window of TIME, so a thinly traded ticker's last two
// can hold a row each, and the search walked into empty slots and threw inside the IndexedDB callback. A throw there
// aborts the transaction: the batch is rolled back, the pack is left unseeded, and it is fetched again on every load.
//   PC1 (red first) a thin ticker's chunked record: the import lands, the local copy is kept, the batch's other ticker lands
//   PC2 (red first) ...and its newest 8 rows are ALL compared: a wrong-scale copy of that ticker is replaced
//   PC3 a listed chunk is missing: no reader serves that record, so the pack replaces it (it was kept, unreadable)
//   PC4 CONTROL: a whole, dense chunked record deeper than the pack is kept; on another price scale it is replaced
// All prices are synthetic.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { installFakeIndexedDB } from '../data/barStore/testing/fakeIndexedDB'

vi.mock('./marketSession', async (importOriginal) => ({ ...(await importOriginal()), classifyIntradayTail: () => 'current' }))

let fake
let IDB
beforeEach(async () => {
  vi.resetModules()
  fake = installFakeIndexedDB()
  IDB = await import('./barsIDB')
})
afterEach(() => { vi.restoreAllMocks() })

const MIN = 60
const row = (t, c = 10) => ({ t, o: c, h: c + 0.1, l: c - 0.1, c, v: 100 })
const SPAN = 512 * MIN                                        // one 1-minute chunk window
const T0 = Math.floor(1_780_000_000 / SPAN) * SPAN
/** A 1-minute series: `dense` rows a minute apart, then one row in each of the next `thin` chunk windows. */
function thinTail(dense, thin, c = 10) {
  const out = []
  for (let i = 0; i < dense; i++) out.push(row(T0 + i * MIN, c))
  const from = Math.ceil((T0 + dense * MIN) / SPAN) * SPAN
  for (let i = 0; i < thin; i++) out.push(row(from + i * SPAN + 90 * MIN, c))
  return out
}
const stored = (key) => fake._rows().get(key)
const chunkKeys = (key) => [...fake._rows().keys()].filter((k) => String(k).startsWith(`${key}#`)).sort()
const put = async (sym, rows) => {
  await IDB.idbPutMonotonic(sym, '1', rows, { returnRows: false })
  expect(Array.isArray(stored(`${sym}_1`).chunks), 'the record is chunked').toBe(true)
}

describe('a bars pack imported over a chunked record', () => {
  it('PC1 a thinly traded ticker never stops the import', async () => {
    const local = thinTail(600, 2)                             // (its last two chunk windows hold a row each)
    await put('THIN', local)
    expect(stored('THIN_1').chunks.slice(-2).map((c) => c.n)).toEqual([1, 1])
    // the pack's newest bar is one this browser does not hold: the search walks every row it is given
    const pack = [...local.slice(-5, -1), row(local[local.length - 1].t + MIN)]
    const res = await IDB.idbImportPack([
      { sym: 'THIN', tf: '1', bars: pack },
      { sym: 'NEXT', tf: '1', bars: [row(T0), row(T0 + MIN)] },
    ])
    expect(res, 'the import ran to its end').toEqual({ written: 1, skipped: 1, aborted: false })
    expect((await IDB.idbGet('THIN', '1')).bars.length, 'the deeper local copy is kept').toBe(local.length)
    expect(stored('NEXT_1')?.bars?.length, 'the ticker beside it landed').toBe(2)
  })

  it('PC2 its newest rows are compared past the last two chunks: a wrong-scale copy is replaced', async () => {
    const local = thinTail(600, 4, 80)                         // (four windows of one row)
    await put('THIN', local)
    // the pack ends on the local copy's FOURTH newest row, at an eighth of its price (a split healed on the server)
    const at = local[local.length - 4].t
    const res = await IDB.idbImportPack([{ sym: 'THIN', tf: '1', bars: [row(at - MIN), row(at)] }])
    expect(res).toEqual({ written: 1, skipped: 0, aborted: false })
    expect(stored('THIN_1').bars.map((b) => b.c)).toEqual([10, 10])
    expect(chunkKeys('THIN_1'), 'the old chunks went with it').toEqual([])
  })

  it('PC3 a missing chunk: the pack replaces the record no reader can serve', async () => {
    const local = thinTail(1200, 0)
    await put('GONE', local)
    fake._rows().delete(chunkKeys('GONE_1').at(-1))
    expect(await IDB.idbGet('GONE', '1'), 'unreadable before').toBeNull()
    const pack = local.slice(-3)
    expect(await IDB.idbImportPack([{ sym: 'GONE', tf: '1', bars: pack }])).toEqual({ written: 1, skipped: 0, aborted: false })
    expect((await IDB.idbGet('GONE', '1')).bars).toEqual(pack)
  })

  it('PC4 CONTROL: a whole dense record is kept, and replaced on another scale', async () => {
    const local = thinTail(1200, 0)
    await put('DENSE', local)
    const same = { sym: 'DENSE', tf: '1', bars: local.slice(-3) }
    expect(await IDB.idbImportPack([same])).toEqual({ written: 0, skipped: 1, aborted: false })
    const healed = { sym: 'DENSE', tf: '1', bars: local.slice(-3).map((b) => row(b.t, 1.25)) }
    expect(await IDB.idbImportPack([healed])).toEqual({ written: 1, skipped: 0, aborted: false })
    // ...and one no deeper than the pack is replaced
    await put('SHORT', local)
    expect(await IDB.idbImportPack([{ sym: 'SHORT', tf: '1', bars: [row(T0 - MIN), ...local] }])).toEqual({ written: 1, skipped: 0, aborted: false })
  })
})
