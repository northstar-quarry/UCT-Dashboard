// (2026-12-23, review of #6230) A WRITE THAT KEEPS A RECORD'S OLD `savedAt` KEEPS THAT SAVE'S `serverStamped` TOO
// (barsMerge keepServerStamp). persist `_savedBeforeBuild` holds a server-stamped save to a 5-minute margin and any other
// to 60 minutes, so an old raw-clock savedAt must never be paired with a new write's flag (nor the reverse).
//   K1 keepServerStamp: the flag follows `from`; nothing else in the envelope moves; no meta stays no meta
//   M1 mem, the held tail wins (a shorter answer): the held savedAt AND the held flag stay (both directions)
//   M2 mem, the held set is newer (`curIsNewer`): the same
//   M3 CONTROL mem, the incoming tail wins: the incoming write's savedAt and flag
//   U  the unchanged-rows branches (mem `next === cur.bars`, barsIDB _putWhole `next === cur`) are unreachable: no
//      non-empty write merges back to the held array, so no rail can reach them (they call the same helper)
import { describe, it, expect, beforeEach } from 'vitest'
import { memPut, memPutMonotonic, memPeekEntry, memClear } from './barsMemCache'
import { keepServerStamp, mergeMonotonic } from './barsMerge'

const bars = (n, base = 1000, v = 10) => Array.from({ length: n }, (_, i) => ({ t: base + i * 60, o: 1, h: 2, l: 0, c: 1, v }))
const META = { v: 1, key: 'QPUX_15', cacheKey: 'k', historyRev: 7 }
const STAMPED = { ...META, serverStamped: true }

describe('keepServerStamp', () => {
  it('K1 the flag follows the kept record; the rest of the envelope is the new write\'s', () => {
    expect(keepServerStamp(META, STAMPED)).toEqual(STAMPED)
    expect(keepServerStamp(STAMPED, META)).toEqual(META)
    expect(keepServerStamp(STAMPED, null)).toEqual(META)
    expect(keepServerStamp({ ...META, historyRev: 8 }, STAMPED)).toEqual({ ...META, historyRev: 8, serverStamped: true })
    expect(keepServerStamp(null, STAMPED)).toBe(null)
    expect(keepServerStamp(STAMPED, STAMPED), 'nothing to change: the same object').toBe(STAMPED)
  })
})

describe('memPutMonotonic keeps the flag of the save whose savedAt it keeps', () => {
  beforeEach(() => memClear())
  const entry = () => memPeekEntry('QPUX', '15')
  it('M1 the held tail wins (a shorter answer): held savedAt, held flag, both directions', () => {
    memPut('QPUX', '15', bars(5), { savedAt: 1_000, meta: STAMPED })
    memPutMonotonic('QPUX', '15', bars(3, 1000, 11), { meta: META })
    expect([entry().savedAt, entry().bars.length, entry().bars[0].v], 'NON-VACUITY: merged, the held tail kept').toEqual([1_000, 5, 11])
    expect(entry().meta.serverStamped, 'held stamped: stays stamped').toBe(true)
    memClear()
    memPut('QPUX', '15', bars(5), { savedAt: 1_000, meta: META })
    memPutMonotonic('QPUX', '15', bars(3, 1000, 11), { meta: STAMPED })
    expect(entry().savedAt).toBe(1_000)
    expect(entry().meta.serverStamped, 'held raw clock: no flag from the new write').toBe(undefined)
  })
  it('M2 the held set is newer than the request (`curIsNewer`): held savedAt, held flag', () => {
    memPut('QPUX', '15', bars(5), { savedAt: 5_000, meta: META })
    memPutMonotonic('QPUX', '15', bars(5, 1000, 11), { startedAt: 1_000, meta: STAMPED })
    expect(entry().savedAt, 'NON-VACUITY: the held stamp kept').toBe(5_000)
    expect(entry().meta.serverStamped).toBe(undefined)
  })
  it('M3 CONTROL the incoming tail wins: the new write\'s savedAt and flag', () => {
    memPut('QPUX', '15', bars(3), { savedAt: 1_000, meta: META })
    memPutMonotonic('QPUX', '15', bars(5, 1000, 11), { savedAt: 9_000, meta: STAMPED })
    expect([entry().savedAt, entry().meta.serverStamped]).toEqual([9_000, true])
    memClear()
    memPut('QPUX', '15', bars(3), { savedAt: 1_000, meta: STAMPED })
    memPutMonotonic('QPUX', '15', bars(5, 1000, 11), { savedAt: 9_000, meta: META })
    expect([entry().savedAt, entry().meta.serverStamped]).toEqual([9_000, undefined])
  })
})

describe('the unchanged-rows branches', () => {
  it('U no non-empty write merges back to the held array (full, delta, curIsNewer, identical rows)', () => {
    const cur = bars(5)
    for (const [inc, o] of [[bars(5), {}], [bars(5), { delta: true }], [bars(5), { curIsNewer: true }], [cur.slice(), {}], [bars(2, 1000 + 3 * 60), { delta: true }]]) {
      expect(mergeMonotonic(cur, inc, o)).not.toBe(cur)
    }
  })
})
