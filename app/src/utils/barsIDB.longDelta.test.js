// (2026-12-10) THE DAILY UPDATE OF A TICKER WHOSE DAILY WAS MENDED ON THE SERVER carries every bar from the first day that
// was missing (api/services/barspack.py `_delta_bars`), not the newest seven: a saved copy is only ever added to.
//   LD1 (red first) a chunked D copy with a hole several chunks back gets the missing days
//   LD2 an update whose first bar is OLDER than the copy's own first row: the copy ends up with both, in order
//   LD3 CONTROL: the ordinary update leaves the hole
// All prices are synthetic.
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { installFakeIndexedDB } from '../data/barStore/testing/fakeIndexedDB'

vi.mock('./marketSession', async (importOriginal) => ({ ...(await importOriginal()), classifyIntradayTail: () => 'current' }))

let IDB
beforeEach(async () => {
  vi.resetModules()
  installFakeIndexedDB()
  IDB = await import('./barsIDB')
})

const DAY = 86400000
function days(from, n) {
  const out = []
  for (let ms = Date.parse(`${from}T00:00:00Z`); out.length < n; ms += DAY) {
    if ([0, 6].includes(new Date(ms).getUTCDay())) continue
    const px = 100 + (out.length % 11) * 0.25
    out.push({ t: new Date(ms).toISOString().slice(0, 10), o: px, h: px + 1, l: px - 1, c: px, v: 1000 + out.length })
  }
  return out
}
const held = async () => (await IDB.idbGet('XLP', 'D')).bars

describe('a long daily update', () => {
  it('LD1 fills a hole several chunks back', async () => {
    const s = days('2016-01-04', 2600)
    const copy = [...s.slice(0, 400), ...s.slice(475)]              // 75 sessions missing, ~2,100 rows from the end
    await IDB.idbPutMonotonic('XLP', 'D', copy, { returnRows: false })
    expect((await held()).length).toBe(2525)
    const r = await IDB.idbApplyDelta([{ sym: 'XLP', tf: 'D', bars: s.slice(400) }])
    expect(r.updated).toBe(1)
    expect(await held()).toEqual(s)
  })

  it('LD2 starts before the copy does', async () => {
    const s = days('2025-01-02', 300)
    await IDB.idbPutMonotonic('XLP', 'D', s.slice(120), { returnRows: false })
    await IDB.idbApplyDelta([{ sym: 'XLP', tf: 'D', bars: s.slice(100) }])
    expect(await held()).toEqual(s.slice(100))
    const long = days('2016-01-04', 2600)                           // ...and a chunked one
    await IDB.idbPutMonotonic('LONG', 'D', long.slice(1200), { returnRows: false })
    await IDB.idbApplyDelta([{ sym: 'LONG', tf: 'D', bars: long.slice(1100) }])
    expect((await IDB.idbGet('LONG', 'D')).bars).toEqual(long.slice(1100))
  })

  it('LD3 CONTROL the ordinary update leaves the hole', async () => {
    const s = days('2016-01-04', 2600)
    await IDB.idbPutMonotonic('XLP', 'D', [...s.slice(0, 400), ...s.slice(475)], { returnRows: false })
    await IDB.idbApplyDelta([{ sym: 'XLP', tf: 'D', bars: s.slice(-7) }])
    expect((await held()).length).toBe(2525)
  })
})
