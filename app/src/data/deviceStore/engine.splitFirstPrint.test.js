// @vitest-environment node
// (2026-12-09) THE SPLIT GUARD PAST THE NEXT SESSION (engine.js, the split guard's doc): a copy as of A, with the
// manifest's list for N (the session after A), ended at ET midnight after N; the next build is published around that
// midnight, so from 00:00 ET every device read answered 'split' until the page took the new build. Now, ONLY when the
// manifest's `following` list covers N2 (the session after N) and names the symbol in neither list, the copy is used
// until N2's first print, 04:00 ET (weekends and holidays between N and N2 included). Without `following`, the rule
// stands exactly as before. A symbol named for N2 is refused from midnight after N (the vendor may rebase overnight).
import { describe, it, expect } from 'vitest'
import { createHash } from 'node:crypto'
import { createDeviceEngine, FIRST_PRINT_MINUTE } from './engine'
import { memoryIO } from './io'
import { seedPackOf } from './testing/fixtures'
import { nextSessionISO } from './sessions'

const sha = (b) => createHash('sha256').update(b).digest('hex')
const SYM = 'ZZA'
const OTHER = 'ZZB'

/** 40 weekday D bars ending on `asof` (the seed's own rows; holidays do not matter to the guard). */
function dailyRows(asof) {
  const days = []
  for (let d = new Date(`${asof}T00:00:00Z`); days.length < 40; d.setUTCDate(d.getUTCDate() - 1)) {
    const wd = d.getUTCDay()
    if (wd !== 0 && wd !== 6) days.unshift(d.getTime() / 1000)
  }
  return days.map((t, i) => ({ t, o: 90 + i * 0.25, h: 91 + i * 0.25, l: 89 + i * 0.25, c: 90.5 + i * 0.25, v: 5e6 + i }))
}

/** An engine holding a D pack as of `asof` for SYM and OTHER, the manifest's `splits` set, and a clock to move. */
async function held(asof, splits, disk = new Map()) {
  const pack = seedPackOf({ [SYM]: dailyRows(asof), [OTHER]: dailyRows(asof) }, { tf: 'D', asof, build: 'b1' })
  const clock = { ms: 0 }
  const eng = createDeviceEngine({ io: memoryIO(disk), fetchFn: async () => new Response(pack), now: () => clock.ms })
  await eng.ingest({ tf: 'D', url: 'D', bytes: pack.length, sha256: sha(pack), build: 'b1' })
  if (splits !== undefined) await eng.setSplits({ splits })
  return { eng, clock, disk }
}

/** The guard's verdict for `sym` at UTC instant `utc`, read every way the engine exposes it. */
function at({ eng, clock }, utc, sym = SYM) {
  clock.ms = utc
  const why = eng.why(sym, 'D')
  return { holds: why !== 'split', read: eng.read(sym, 'D') != null, serves: eng.serves(), expired: eng.expired('D') }
}
const HOLDS = { holds: true, read: true, serves: true, expired: false }
const REFUSED_ALL = { holds: false, read: false, serves: false, expired: true }

// 2026-11-17 (Tue) as of; N = 11-18 (Wed); N2 = 11-19 (Thu). EST: ET = UTC-5.
const A = '2026-11-17', N = '2026-11-18', N2 = '2026-11-19'
const LIST = { session: N, symbols: {} }
const WITH_FOLLOWING = { ...LIST, following: { session: N2, symbols: {} } }
const ET = (y, mo, d, h, mi) => Date.UTC(y, mo - 1, d, h + 5, mi)          // EST wall clock -> UTC ms
const EDT = (y, mo, d, h, mi) => Date.UTC(y, mo - 1, d, h + 4, mi)         // EDT wall clock -> UTC ms

describe('the split guard past the next session (FIRST_PRINT_MINUTE)', () => {
  it('the bound is 04:00 ET, the first extended-hours minute', () => {
    expect(FIRST_PRINT_MINUTE).toBe(240)
    expect(nextSessionISO(N)).toBe(N2)
  })

  it('MIDNIGHT: without `following` the copy ends at 00:00 ET after N exactly as before; with it, it holds', async () => {
    const before = await held(A, LIST)
    expect(at(before, ET(2026, 11, 18, 23, 59))).toEqual(HOLDS)             // N itself: the rule as it was
    expect(at(before, ET(2026, 11, 19, 0, 0))).toEqual(REFUSED_ALL)         // no proof for N2: the rule stands
    const after = await held(A, WITH_FOLLOWING)
    expect(at(after, ET(2026, 11, 19, 0, 0))).toEqual(HOLDS)
  })

  it('EXTENDED: holds at 03:59 ET of N2, refused at 04:00 ET (every read, serves, expired agree)', async () => {
    const h = await held(A, WITH_FOLLOWING)
    expect(at(h, ET(2026, 11, 19, 3, 59))).toEqual(HOLDS)
    expect(at(h, ET(2026, 11, 19, 4, 0))).toEqual(REFUSED_ALL)
  })

  it('REGULAR HOURS: 09:29 and 09:30 ET are both refused (the bound is the first extended-hours print, not the open)', async () => {
    const h = await held(A, WITH_FOLLOWING)
    expect(at(h, ET(2026, 11, 19, 9, 29))).toEqual(REFUSED_ALL)
    expect(at(h, ET(2026, 11, 19, 9, 30))).toEqual(REFUSED_ALL)
  })

  it('A SPLIT ANNOUNCED FOR N2: that symbol is refused from midnight after N and at its open; the others hold to 04:00', async () => {
    const h = await held(A, { ...LIST, following: { session: N2, symbols: { [SYM]: 4 } } })
    expect(at(h, ET(2026, 11, 18, 23, 59)).holds).toBe(true)                // N: the list for N does not name it
    for (const utc of [ET(2026, 11, 19, 0, 0), ET(2026, 11, 19, 3, 59), ET(2026, 11, 19, 4, 0), ET(2026, 11, 19, 9, 30)]) {
      expect(at(h, utc).holds).toBe(false)
      expect(at(h, utc).read).toBe(false)
    }
    expect(at(h, ET(2026, 11, 19, 3, 59), OTHER)).toEqual(HOLDS)
    expect(at(h, ET(2026, 11, 19, 4, 0), OTHER)).toEqual(REFUSED_ALL)
  })

  it('a symbol named for N stays refused past N, whatever `following` says', async () => {
    const h = await held(A, { session: N, symbols: { [SYM]: 2 }, following: { session: N2, symbols: {} } })
    expect(at(h, ET(2026, 11, 18, 12, 0)).holds).toBe(false)
    expect(at(h, ET(2026, 11, 19, 1, 0)).holds).toBe(false)
    expect(at(h, ET(2026, 11, 19, 1, 0), OTHER)).toEqual(HOLDS)
  })

  it('a `following` list for any session but the one after N, or malformed, proves nothing (the rule stands)', async () => {
    for (const following of [{ session: '2026-11-20', symbols: {} }, { session: N, symbols: {} }, { session: N2 }, { session: 'x', symbols: {} }, null]) {
      const h = await held(A, { ...LIST, following })
      expect(at(h, ET(2026, 11, 18, 23, 59))).toEqual(HOLDS)
      expect(at(h, ET(2026, 11, 19, 0, 0))).toEqual(REFUSED_ALL)
    }
  })

  it('WEEKEND: as of Thursday, N Friday, N2 Monday: Saturday and Sunday hold, Monday 03:59 holds, 04:00 is refused', async () => {
    const sp = { session: '2026-11-20', symbols: {}, following: { session: '2026-11-23', symbols: {} } }
    const h = await held('2026-11-19', sp)
    expect(at(h, ET(2026, 11, 21, 12, 0))).toEqual(HOLDS)
    expect(at(h, ET(2026, 11, 22, 23, 59))).toEqual(HOLDS)
    expect(at(h, ET(2026, 11, 23, 3, 59))).toEqual(HOLDS)
    expect(at(h, ET(2026, 11, 23, 4, 0))).toEqual(REFUSED_ALL)
    const old = await held('2026-11-19', { session: '2026-11-20', symbols: {} })
    expect(at(old, ET(2026, 11, 21, 12, 0))).toEqual(REFUSED_ALL)           // without it: Saturday refused, as before
  })

  it('HOLIDAYS: Thanksgiving (N2 = the Friday half day) and Christmas (N2 = the Monday after)', async () => {
    expect(nextSessionISO('2026-11-25')).toBe('2026-11-27')
    const tg = await held('2026-11-24', { session: '2026-11-25', symbols: {}, following: { session: '2026-11-27', symbols: {} } })
    expect(at(tg, ET(2026, 11, 26, 12, 0))).toEqual(HOLDS)
    expect(at(tg, ET(2026, 11, 27, 3, 59))).toEqual(HOLDS)
    expect(at(tg, ET(2026, 11, 27, 4, 0))).toEqual(REFUSED_ALL)
    expect(nextSessionISO('2026-12-24')).toBe('2026-12-28')
    const xm = await held('2026-12-23', { session: '2026-12-24', symbols: {}, following: { session: '2026-12-28', symbols: {} } })
    expect(at(xm, ET(2026, 12, 25, 12, 0))).toEqual(HOLDS)
    expect(at(xm, ET(2026, 12, 27, 23, 0))).toEqual(HOLDS)
    expect(at(xm, ET(2026, 12, 28, 3, 59))).toEqual(HOLDS)
    expect(at(xm, ET(2026, 12, 28, 4, 0))).toEqual(REFUSED_ALL)
  })

  it('DAYLIGHT TIME: the bound is 04:00 EDT in summer (08:00 UTC), not a fixed UTC hour', async () => {
    const h = await held('2026-06-09', { session: '2026-06-10', symbols: {}, following: { session: '2026-06-11', symbols: {} } })
    expect(at(h, EDT(2026, 6, 11, 3, 59))).toEqual(HOLDS)
    expect(at(h, EDT(2026, 6, 11, 4, 0))).toEqual(REFUSED_ALL)
  })

  it('a reload keeps `following` (SPLITS_FILE): the guard reads the same after the engine reopens', async () => {
    const h = await held(A, { ...LIST, following: { session: N2, symbols: { [OTHER]: 3 } } })
    h.eng.close()                                                            // (releases the pack's handle, as a page unload does)
    const pack = seedPackOf({ [SYM]: dailyRows(A), [OTHER]: dailyRows(A) }, { tf: 'D', asof: A, build: 'b1' })
    const clock = { ms: ET(2026, 11, 19, 2, 0) }
    const again = createDeviceEngine({ io: memoryIO(h.disk), fetchFn: async () => new Response(pack), now: () => clock.ms })
    await again.open()
    expect(at({ eng: again, clock }, ET(2026, 11, 19, 2, 0))).toEqual(HOLDS)
    expect(at({ eng: again, clock }, ET(2026, 11, 19, 2, 0), OTHER).holds).toBe(false)
    expect(at({ eng: again, clock }, ET(2026, 11, 19, 4, 0))).toEqual(REFUSED_ALL)
  })
})
