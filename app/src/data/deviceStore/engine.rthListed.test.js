// @vitest-environment node
// RTH_LISTED ON THE DEVICE (2026-12-30, the chart-speed sprint). An intraday pack names a series whole when it is every
// regular-session bar the SERVER can serve of the symbol (engine.rthWhole.test.js). That is no word on the history lake: of
// the 7,226 names in the packs of 2026-12-30 the lake holds older bars for 1,124 of 2,583 at 5m. The engine now also says
// `rthListed` when the symbol's whole DAILY series, in the D pack this device holds, begins on that first bar's own day: the
// symbol was listed that day, so nothing older exists anywhere (barStore/persist heldFromListing reads it).
//   EL1 (red first) named, and the daily series begins on the first bar's day: said; with today's minutes joined, still said
//   EL2 the daily series begins a day or a year earlier, or later: not said, and `rthWhole` stands
//   EL3 no D pack held, one that is not whole, or one that marks the symbol partial: not said
//   EL4 the ext packs (a thin ticker's home) and the other spelling of a class share: said
//   EL5 not named by the intraday pack: not said, whatever the daily series
//   EL6 the page's reader hands it on (source.js), and only beside the name itself
//   EL7 (2027-01-01) `listedOn`: that first day itself, said of every intraday copy, named or not, with today's minutes joined too;
//       null where the D pack is missing, not whole, or has not the symbol; a daily copy does not say
//   EL8 ...and the page's reader hands on the three answers: the day, null, and nothing said
import { describe, it, expect } from 'vitest'
import { createHash } from 'node:crypto'
import { createDeviceEngine } from './engine'
import { createDeviceSource } from './source'
import { memoryIO } from './io'
import { seedPackOf, synthBars } from './testing/fixtures'

const sha = (b) => createHash('sha256').update(b).digest('hex')
/** The regular session of the packs' as-of day (2026-11-18, EST): 09:30 to 15:55 ET, 78 5m rows. */
const OPEN = Date.UTC(2026, 10, 18, 14, 30) / 1000
const M5 = synthBars(78, { seed: 3 }).map((r, i) => ({ ...r, t: OPEN + i * 300 }))
const dayOf = (iso) => Date.parse(`${iso}T00:00:00Z`) / 1000
/** a daily series that begins on `iso` and ends on the as-of day */
const daily = (iso) => [...new Set([dayOf(iso), dayOf('2026-11-18')])].map((t) => ({ t, o: 5, h: 6, l: 4, c: 5, v: 100 }))

/** An engine holding `packs`: { slot: bytes } ('5', 'x5', 'D', 'xD'). */
async function holding(packs) {
  const eng = createDeviceEngine({ now: () => Date.UTC(2026, 10, 18, 23, 0), io: memoryIO(new Map()), fetchFn: async (u) => new Response(packs[u]) })
  for (const [tf, pack] of Object.entries(packs)) {
    const r = await eng.ingest({ tf, url: tf, bytes: pack.length, sha256: sha(pack), build: '20261119T0131Z' })
    expect([tf, r.status]).toEqual([tf, 'ingested'])
  }
  return eng
}
const five = (syms, named = syms) => seedPackOf(Object.fromEntries(syms.map((s) => [s, M5])), { tf: '5', rthWhole: named.length ? named : null })
const dpack = (bySym, whole = {}) => seedPackOf(bySym, { tf: 'D', whole })

describe('engine: a named copy of a symbol listed on its first bar\'s day says so', () => {
  it('EL1 (red first) the daily series begins that day: said, also with today\'s minutes joined', async () => {
    const eng = await holding({ 5: five(['NEWCO']), D: dpack({ NEWCO: daily('2026-11-18') }) })
    expect(eng.read('NEWCO', '5')).toMatchObject({ rthWhole: true, rthListed: true })
    const t = Float64Array.from([OPEN + 86400])
    eng.attachLive({ read: () => ({ cols: { t, o: t, h: t, l: t, c: t, v: t }, through: OPEN + 86400 + 300, prevClose: null }) })
    const today = eng.read('NEWCO', '5')
    expect(today.t.length, 'today was not joined').toBe(79)
    expect(today).toMatchObject({ rthWhole: true, rthListed: true })
  })

  it('EL2 a daily series that begins on another day: not said; the name stands', async () => {
    const eng = await holding({ 5: five(['DAYB', 'OLD', 'LATE']), D: dpack({ DAYB: daily('2026-11-17'), OLD: daily('2025-03-18'), LATE: [{ ...daily('2026-11-18')[0], t: dayOf('2026-11-19') }] }) })
    for (const s of ['DAYB', 'OLD', 'LATE']) {
      const a = eng.read(s, '5')
      expect([s, a.rthWhole, a.rthListed]).toEqual([s, true, undefined])
    }
  })

  it('EL3 no daily series that is known to be whole: not said', async () => {
    const day = { NEWCO: daily('2026-11-18') }
    for (const packs of [{}, { D: seedPackOf(day, { tf: 'D' }) }, { D: dpack(day, { partial: ['NEWCO'] }) }, { D: dpack({ OTHER: day.NEWCO }) }]) {
      const eng = await holding({ 5: five(['NEWCO']), ...packs })
      expect(eng.read('NEWCO', '5').rthWhole).toBe(true)
      expect(eng.read('NEWCO', '5').rthListed).toBeUndefined()
    }
  })

  it('EL4 the ext packs, and a name spelled the other way in the D pack: said', async () => {
    const eng = await holding({ 5: five(['OTHER']), x5: five(['THIN', 'AB-U']), D: dpack({ OTHER: daily('2026-11-18') }), xD: dpack({ THIN: daily('2026-11-18'), 'AB.U': daily('2026-11-18') }) })
    expect(eng.read('THIN', '5')).toMatchObject({ ext: true, rthListed: true })
    expect(eng.read('AB-U', '5')).toMatchObject({ ext: true, rthListed: true })
    // the main D pack speaks first: a symbol it holds is not looked up in the ext one
    const both = await holding({ 5: five(['OTHER']), x5: five(['THIN']), D: dpack({ THIN: daily('2026-11-17') }), xD: dpack({ THIN: daily('2026-11-18') }) })
    expect(both.read('THIN', '5').rthListed).toBeUndefined()
  })

  it('EL5 a copy the intraday pack does not name: not said', async () => {
    const eng = await holding({ 5: five(['NEWCO', 'FULL'], ['NEWCO']), D: dpack({ NEWCO: daily('2026-11-18'), FULL: daily('2026-11-18') }) })
    expect(eng.read('FULL', '5').rthWhole).toBeUndefined()
    expect(eng.read('FULL', '5').rthListed).toBeUndefined()
  })

  it('EL6 the page\'s reader hands it on, beside the first bar it speaks for', async () => {
    const eng = await holding({ 5: five(['NEWCO', 'OLD', 'FULL'], ['NEWCO', 'OLD']), D: dpack({ NEWCO: daily('2026-11-18'), OLD: daily('2025-03-18'), FULL: daily('2026-11-18') }) })
    const src = createDeviceSource({ load: async () => null, current: () => ({ peekBars: (s, tf) => eng.read(s, tf) }) })
    const of = (s) => { const g = src.peek(s, '5'); return [g.rthWholeFrom, g.rthListed] }
    expect(of('NEWCO')).toEqual([OPEN, true])
    expect(of('OLD')).toEqual([OPEN, false])
    expect(of('FULL')).toEqual([null, false])
  })

  it('EL7 (red first) the day the daily series begins, with every intraday copy, named or not', async () => {
    const D = dpack({ NEWCO: daily('2026-11-18'), FULL: daily('2026-11-18'), OLD: daily('2025-03-18') })
    const eng = await holding({ 5: five(['NEWCO', 'FULL', 'OLD', 'NONE'], ['NEWCO']), D })
    expect(['NEWCO', 'FULL', 'OLD', 'NONE'].map((s) => eng.read(s, '5').listedOn)).toEqual(['2026-11-18', '2026-11-18', '2025-03-18', null])
    const t = Float64Array.from([OPEN + 86400])
    eng.attachLive({ read: () => ({ cols: { t, o: t, h: t, l: t, c: t, v: t }, through: OPEN + 86400 + 300, prevClose: null }) })
    const today = eng.read('FULL', '5')
    expect([today.t.length, today.listedOn], 'with today\'s minutes joined').toEqual([79, '2026-11-18'])
    for (const packs of [{}, { D: seedPackOf({ FULL: daily('2026-11-18') }, { tf: 'D' }) }, { D: dpack({ FULL: daily('2026-11-18') }, { partial: ['FULL'] }) }]) {
      const none = await holding({ 5: five(['FULL'], []), ...packs })
      expect(none.read('FULL', '5').listedOn).toBe(null)
    }
    expect('listedOn' in eng.read('FULL', 'D')).toBe(false)
  })

  it('EL8 the page\'s reader hands on the day, null, and nothing said', async () => {
    const eng = await holding({ 5: five(['FULL', 'NONE'], []), D: dpack({ FULL: daily('2026-11-18') }) })
    const src = createDeviceSource({ load: async () => null, current: () => ({ peekBars: (s, tf) => eng.read(s, tf) }) })
    expect([src.peek('FULL', '5').listedOn, src.peek('NONE', '5').listedOn, src.peek('FULL', 'D').listedOn]).toEqual(['2026-11-18', null, undefined])
  })
})
