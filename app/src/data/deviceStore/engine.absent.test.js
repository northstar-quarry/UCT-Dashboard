// @vitest-environment node
// THE ABSENT LIST IN THE ENGINE (2026-12-06). Synthetic symbols only. The seed manifest may name the symbols the nightly
// build PROVED have no intraday bars (`absent: {asof, tfs, symbols}`); the engine keeps the list beside the splits list
// and vouches for it only under every one of its guards (absentFor). Any doubt: no list, and the chart asks as before.
//   EA1 beside a main pack of the list's own session: the listed symbols no held pack names, with an expiry
//   EA2 kept on disk: a reload answers the same; a manifest WITHOUT the field clears it, on disk too
//   EA3 refused when the list's as-of is not the held main pack's (older, newer), and with no main pack of the timeframe
//   EA4 refused for a timeframe the list does not cover (1m, D, W, M), whatever is held
//   EA5 held until the session after the as-of day OPENS (a weekend included), refused from its first minute on: the
//       proof is through the as-of day, and a listed symbol may trade that session (2026-12-08: six did)
//   EA6 a symbol the main pack or the ext pack holds is never listed, in either spelling
//   EA7 a malformed field is no list at all
//   EA8 the page is told ({type: 'absent'}) when the list changes, and only then
import { describe, it, expect, vi } from 'vitest'
import { createHash } from 'node:crypto'
import * as E from './engine'
import { memoryIO } from './io'
import { seedPackOf, synthBars } from './testing/fixtures'

const { createDeviceEngine } = E
const sha = (b) => createHash('sha256').update(b).digest('hex')
const ASOF = '2026-11-18'                                  // a Wednesday
const BUILD = '20261119T0131Z'
/** 18:00 ET on the as-of day. */
const T0 = Date.UTC(2026, 10, 18, 23, 0)
const STEP = { '1': 60, '5': 300, '15': 900, D: 86400 }
const rowsThrough = (tf, day, n, seed) => {
  const [y, m, d] = day.split('-').map(Number)
  const last = tf === 'D' ? Date.UTC(y, m - 1, d) / 1000 : Date.UTC(y, m - 1, d, 21, 0) / 1000 - STEP[tf]
  return synthBars(n, { step: STEP[tf], seed, t0: last - (n - 1) * STEP[tf] })
}
const LIST = (over = {}) => ({ asof: ASOF, tfs: ['5', '15', '30', '60'], symbols: ['AAA', 'BRK-B', 'GONE', 'NOBARS', 'SMALL'], ...over })

/** A site: main packs (AAA and BRK.B) for `tfs`, ext packs (SMALL) for `extTfs`, all of `asof`; the manifest names them. */
function siteOf({ tfs = ['5'], extTfs = ['5'], asof = ASOF, build = BUILD, absent = LIST() } = {}) {
  const files = {}
  const manifest = { v: 1, kind: 'ffseed', build, tfs: {}, ...(absent === null ? {} : { absent }) }   // null: a manifest without the field
  for (const tf of tfs) {
    const pack = seedPackOf({ AAA: rowsThrough(tf, asof, 300, 3), 'BRK.B': rowsThrough(tf, asof, 300, 4) }, { tf, build, asof })
    files[`${build}/${tf}.ffs`] = pack
    manifest.tfs[tf] = { url: `${build}/${tf}.ffs`, bytes: pack.length, sha256: sha(pack) }
  }
  for (const tf of extTfs) {
    const pack = seedPackOf({ SMALL: rowsThrough(tf, asof, 300, 7) }, { tf, build, asof })
    files[`${build}/ext/${tf}.ffs`] = pack
    manifest.ext = { ...(manifest.ext || {}), [tf]: { url: `${build}/ext/${tf}.ffs`, bytes: pack.length, sha256: sha(pack) } }
  }
  const fetchFn = vi.fn(async (url) => (files[String(url)] ? new Response(files[String(url)]) : new Response('nope', { status: 404 })))
  return { manifest, fetchFn }
}
async function engineOf(site, { disk = new Map(), clock = { t: T0 }, onEvent = null } = {}) {
  const eng = createDeviceEngine({ now: () => clock.t, io: memoryIO(disk), fetchFn: site.fetchFn, onEvent })
  const res = await eng.ingestAll(site.manifest)
  return { eng, res, disk, clock }
}

describe('the absent list in the device engine', () => {
  it('EA0 the file name, pinned', () => {
    expect(E.ABSENT_FILE).toBe('absent.json')
  })

  it('EA1 beside a main pack of its own session: the listed symbols no held pack names, with an expiry', async () => {
    const { eng, res } = await engineOf(siteOf())
    expect(res.map((r) => r.status), 'NON-VACUITY: the main and the ext pack were ingested').toEqual(['ingested', 'ingested'])
    const a = eng.absentFor('5')
    expect(a.asof).toBe(ASOF)
    expect(a.symbols).toEqual(['GONE', 'NOBARS'])
    // 08:00 UTC on the next session's date (Thu 2026-11-19): 03:00 EST, before that session's first minute
    expect(a.until).toBe(Date.UTC(2026, 10, 19, 8, 0))
    expect(eng.absentAll()).toEqual({ tfs: { '5': a } })    // (15 / 30 / 60: no main pack held, so nothing is claimed)
  })

  it('EA2 kept on disk: a reload answers the same; a manifest without the field clears it', async () => {
    const site = siteOf()
    const { eng, disk } = await engineOf(site)
    const before = eng.absentFor('5')
    eng.close()
    const again = createDeviceEngine({ now: () => T0, io: memoryIO(disk), fetchFn: site.fetchFn })
    expect(again.absentFor('5'), 'nothing before the store is open').toBeNull()
    await again.open()
    expect(again.absentFor('5')).toEqual(before)
    // the next manifest read names no list (the proof ledger could not be read): never yesterday's list
    await again.ingestAll({ ...site.manifest, absent: undefined })
    expect(again.absentFor('5')).toBeNull()
    expect(again.absentAll()).toBeNull()
    again.close()
    const third = createDeviceEngine({ now: () => T0, io: memoryIO(disk), fetchFn: site.fetchFn })
    await third.open()
    expect(Object.keys(third.info().tfs), 'NON-VACUITY: the pack itself is still held').toEqual(['5'])
    expect(third.absentFor('5')).toBeNull()
  })

  it("EA3 refused when the list's as-of is not the held main pack's, and with no main pack of the timeframe", async () => {
    const { eng } = await engineOf(siteOf())
    expect(eng.absentFor('5'), 'CONTROL').not.toBeNull()
    await eng.setAbsent({ absent: LIST({ asof: '2026-11-17' }) })           // a list older than the pack
    expect(eng.absentFor('5')).toBeNull()
    await eng.setAbsent({ absent: LIST({ asof: '2026-11-19' }) })           // a list newer than the pack (the pack is next)
    expect(eng.absentFor('5')).toBeNull()
    await eng.setAbsent({ absent: LIST() })
    expect(eng.absentFor('5')).not.toBeNull()
    expect(eng.absentFor('15'), 'no main pack of 15m is held').toBeNull()
    expect(eng.absentFor('60')).toBeNull()
    // an ext pack alone is not a main pack
    const lone = await engineOf(siteOf({ tfs: [], extTfs: ['5'] }))
    expect(lone.eng.absentFor('5')).toBeNull()
  })

  it('EA4 refused for a timeframe the list does not cover, whatever is held', async () => {
    const { eng } = await engineOf(siteOf({ tfs: ['5', '1', 'D'], extTfs: [] }))
    expect(Object.keys(eng.info().tfs).sort(), 'NON-VACUITY: the 1m and D packs are held').toEqual(['1', '5', 'D'])
    expect(eng.absentFor('5')).not.toBeNull()
    for (const tf of ['1', 'D', 'W', 'M', '60e', '', undefined]) expect(eng.absentFor(tf), String(tf)).toBeNull()
    expect(Object.keys(eng.absentAll().tfs)).toEqual(['5'])
  })

  it('EA5 held until the session after the as-of day opens, refused from its first minute on', async () => {
    const clock = { t: T0 }
    const { eng } = await engineOf(siteOf(), { clock })
    clock.t = Date.UTC(2026, 10, 19, 7, 59)                                  // Thu 02:59 EST: the session has not begun
    expect(eng.absentFor('5').until).toBe(Date.UTC(2026, 10, 19, 8, 0))
    clock.t = Date.UTC(2026, 10, 19, 8, 0)                                   // Thu 03:00 EST: the bound itself
    expect(eng.absentFor('5')).toBeNull()
    clock.t = Date.UTC(2026, 10, 19, 9, 0)                                   // Thu 04:00 ET: the first extended-hours minute
    expect(eng.absentFor('5')).toBeNull()
    clock.t = Date.UTC(2026, 10, 19, 14, 31)                                 // Thu 09:31 ET: a listed symbol may have a minute today
    expect(eng.absentFor('5')).toBeNull()
    clock.t = Date.UTC(2026, 10, 20, 4, 30)                                  // Thu 23:30 ET: the session may have traded
    expect(eng.absentFor('5')).toBeNull()
    clock.t = Date.UTC(2026, 10, 23, 17, 0)                                  // the Monday after
    expect(eng.absentFor('5')).toBeNull()
    // a Friday build serves the weekend and Monday before its open, never Monday's session
    const fri = { t: Date.UTC(2026, 10, 21, 2, 0) }                          // Fri 2026-11-20 21:00 ET
    const f = await engineOf(siteOf({ asof: '2026-11-20', build: '20261121T0131Z', absent: LIST({ asof: '2026-11-20' }) }), { clock: fri })
    expect(f.eng.absentFor('5').until).toBe(Date.UTC(2026, 10, 23, 8, 0))    // (Mon 2026-11-23 is the next session)
    fri.t = Date.UTC(2026, 10, 22, 17, 0)                                    // Sunday
    expect(f.eng.absentFor('5')).not.toBeNull()
    fri.t = Date.UTC(2026, 10, 23, 7, 0)                                     // Monday 02:00 ET
    expect(f.eng.absentFor('5')).not.toBeNull()
    fri.t = Date.UTC(2026, 10, 23, 20, 0)                                    // Monday, in session
    expect(f.eng.absentFor('5')).toBeNull()
    // in summer (EDT) the bound IS the first extended-hours minute: 04:00 EDT = 08:00 UTC
    const jul = { t: Date.UTC(2026, 6, 9, 1, 0) }                            // Wed 2026-07-08 21:00 EDT
    const s = await engineOf(siteOf({ asof: '2026-07-08', build: '20260709T0131Z', absent: LIST({ asof: '2026-07-08' }) }), { clock: jul })
    jul.t = Date.UTC(2026, 6, 9, 7, 59)                                      // Thu 03:59 EDT
    expect(s.eng.absentFor('5').until).toBe(Date.UTC(2026, 6, 9, 8, 0))
    jul.t = Date.UTC(2026, 6, 9, 8, 0)                                       // Thu 04:00 EDT
    expect(s.eng.absentFor('5')).toBeNull()
  })

  it('EA6 a symbol a held pack names is never listed, in either spelling', async () => {
    const { eng } = await engineOf(siteOf())
    const got = eng.absentFor('5').symbols
    expect(got).not.toContain('AAA')                        // the main pack holds it
    expect(got).not.toContain('SMALL')                      // the ext pack holds it
    expect(got).not.toContain('BRK-B')                      // the main pack holds it as BRK.B
    // without the ext pack held, the list's word is all there is for SMALL (the build drops packed symbols itself)
    const noExt = await engineOf(siteOf({ extTfs: [] }))
    expect(noExt.eng.absentFor('5').symbols).toEqual(['GONE', 'NOBARS', 'SMALL'])
    // every listed symbol is in a pack: nothing to claim
    await eng.setAbsent({ absent: LIST({ symbols: ['AAA', 'SMALL', 'brk.b'] }) })
    expect(eng.absentFor('5')).toBeNull()
  })

  it('EA7 a malformed field is no list at all', async () => {
    const { eng } = await engineOf(siteOf())
    const bad = [
      null, 'x', [], {}, { asof: ASOF }, { asof: ASOF, tfs: ['5'] }, { asof: ASOF, symbols: ['GONE'] },
      { asof: '20261118', tfs: ['5'], symbols: ['GONE'] }, { asof: 20261118, tfs: ['5'], symbols: ['GONE'] },
      { asof: ASOF, tfs: '5', symbols: ['GONE'] }, { asof: ASOF, tfs: ['5'], symbols: { GONE: 1 } },
      { asof: ASOF, tfs: [], symbols: ['GONE'] }, { asof: ASOF, tfs: ['5'], symbols: [] }, { asof: ASOF, tfs: ['5'], symbols: [null, 5, ''] },
    ]
    for (const absent of bad) {
      await eng.setAbsent({ absent: LIST() })
      expect(eng.absentFor('5'), 'CONTROL').not.toBeNull()
      await eng.setAbsent({ absent })
      expect(eng.absentFor('5'), JSON.stringify(absent)).toBeNull()
    }
    // lower case is read as upper case (the build writes upper case)
    await eng.setAbsent({ absent: LIST({ symbols: ['gone'] }) })
    expect(eng.absentFor('5').symbols).toEqual(['GONE'])
  })

  it('EA8 the page is told when the list changes, and only then', async () => {
    const events = []
    const site = siteOf()
    const { eng } = await engineOf(site, { onEvent: (e) => events.push(e) })
    const told = () => events.filter((e) => e.type === 'absent').length
    expect(told()).toBe(1)
    await eng.ingestAll(site.manifest)                      // the same manifest again (a re-check)
    expect(told()).toBe(1)
    await eng.setAbsent({ absent: LIST({ symbols: ['GONE'] }) })
    expect(told()).toBe(2)
    await eng.setAbsent({})                                  // the field is gone
    expect(told()).toBe(3)
    await eng.setAbsent({})
    expect(told()).toBe(3)
    // a manifest that never names a list tells nothing (every manifest before this feature)
    const quiet = []
    await engineOf(siteOf({ absent: null }), { onEvent: (e) => quiet.push(e) })
    expect(quiet.filter((e) => e.type === 'absent')).toEqual([])
  })
})
