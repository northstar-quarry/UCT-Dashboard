// The Breadth Pack import decision (2026-10-11): a corrected history inside the window —
// same length, same last bar — differs only in the pack's per-series content hash, and must
// replace the cached copy; an unchanged one is kept.
import { describe, it, expect } from 'vitest'
import { _keepLocalOverPack, _CACHE_LOGIC_VERSION as V } from './barsIDB'

const bars = (c = 5) => [{ t: '2026-10-07', c: 4 }, { t: '2026-10-08', c }]
const cur = (extra = {}) => ({ v: V, bars: bars(), lastT: '2026-10-08', sha: 'aaa', ...extra })

describe('_keepLocalOverPack', () => {
  it('keeps an unchanged cached series', () => {
    expect(_keepLocalOverPack(cur(), { bars: bars(), sha: 'aaa' }, true)).toBe(true)
  })
  it('replaces when the pack content hash differs (a corrected interior bar)', () => {
    expect(_keepLocalOverPack(cur(), { bars: bars(), sha: 'bbb' }, true)).toBe(false)
  })
  it('replaces a cached series that predates the hash', () => {
    expect(_keepLocalOverPack(cur({ sha: undefined }), { bars: bars(), sha: 'bbb' }, true)).toBe(false)
  })
  it('ignores the hash outside the Breadth Pack (replaceIfNewer off)', () => {
    expect(_keepLocalOverPack(cur(), { bars: bars(), sha: 'bbb' }, false)).toBe(true)
  })
  it('still replaces a newer tail', () => {
    const e = { bars: [...bars(), { t: '2026-10-09', c: 6 }], sha: 'aaa' }
    expect(_keepLocalOverPack(cur(), e, true)).toBe(false)
  })
  // The whole D/W/M pack (replaceIfNewer off), over a copy the device already holds. Its bars: 2026-10-01 .. 2026-10-20.
  describe('a D/W/M copy under the whole pack', () => {
    const day = (n) => `2026-${n > 0 ? '10' : '09'}-${String(n > 0 ? n : 30 + n).padStart(2, '0')}`
    const run = (from, to, without = []) => Array.from({ length: to - from + 1 }, (_, i) => from + i).filter((n) => !without.includes(n)).map((n) => ({ t: day(n), c: 5 }))
    const pack = { bars: run(1, 20) }
    const keep = (rows) => _keepLocalOverPack({ v: V, bars: rows, lastT: rows[rows.length - 1].t }, pack)
    it('one that ends before the nightly update starts (the 7th newest bar of the pack) is replaced, however deep', () => {
      expect(keep(run(-20, 13))).toBe(false)
    })
    it('one the update still joins is kept, for the update brings the days it lacks at its end', () => {
      expect(keep(run(-20, 14))).toBe(true)
      expect(keep(run(-20, 19))).toBe(true)
    })
    it('one with a day missing inside the dates of the pack is replaced, however deep', () => {
      expect(keep(run(-25, 20, [9]))).toBe(false)
      expect(keep(run(-25, 17, [9, 10, 11]))).toBe(false)
      // (newer bars of its own never stand in for the missing one)
      expect(keep([...run(-25, 20, [9]), { t: day(21), c: 5 }, { t: day(22), c: 5 }])).toBe(false)
    })
    it('a deeper copy, nothing missing inside the dates of the pack, is kept (a gap before them says nothing)', () => {
      expect(keep(run(-25, 20))).toBe(true)
      expect(keep(run(-25, 22))).toBe(true)
      expect(keep(run(-25, 20, [-3, -4, -5]))).toBe(true)
    })
    it('a record with no rows of its own is not whole, and says so without throwing', () => {
      expect(_keepLocalOverPack({ v: V, depth: 400, lastT: day(20) }, pack)).toBe(false)
    })
    it('neither rule is for the Breadth Pack, nor for an intraday copy', () => {
      const rows = run(-25, 20, [9])
      expect(_keepLocalOverPack({ v: V, bars: rows, lastT: day(20), sha: 'a' }, { ...pack, sha: 'a' }, true)).toBe(true)
      const at = (n) => ({ t: n * 300, c: 5 })
      const local = Array.from({ length: 40 }, (_, i) => at(i)).filter((b) => b.t !== 9000)
      expect(_keepLocalOverPack({ v: V, bars: local, lastT: local.at(-1).t }, { bars: Array.from({ length: 20 }, (_, i) => at(60 + i)) })).toBe(true)
    })
  })

  it('writes when nothing is cached', () => {
    expect(_keepLocalOverPack(undefined, { bars: bars(), sha: 'aaa' }, true)).toBe(false)
  })
})
