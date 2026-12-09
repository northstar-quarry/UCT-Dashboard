// @vitest-environment node
// A STRUCTURAL NO-DATA CLAIM HOLDS ALL SESSION (2026-12-08). Synthetic symbols only. The absent list's plain symbols ("no
// intraday bars through the as-of session") may trade the next session, so their claim ends at its open (#4322). Its
// REASON lists name symbols the server answers so for a cause no trade in a session can undo (`delisted`: a registered
// dead entity, re-decided from a daily row after the close; `no_provider_data`: an index name the stock providers hold
// nothing for), so theirs holds through the END of that session, until the next build replaces the list. ONE predicate
// (sessions.absentClaimUntil), read by the engine and by the page.
//   AS1 the predicate: plain = absentProofUntil; delisted / no_provider_data = 00:00 UTC after the next session's date
//       (weekday, weekend, holiday, summer); any other reason = plain; no as-of = nothing, whatever the reason
//   AS2 the engine in session: the reason lists, each with its own `untilBy`, and nothing of the plain list; `until` stays
//       the plain bound (a page on older code holds every symbol to it); past the reason's end: nothing
//   AS3 every guard holds in session too: another session's pack, a held symbol, a duplicate: no claim
//   AS4 the page: a reason symbol to its own end, never past absentClaimUntil of that reason whatever the leader names; a
//       leader on older code (no `untilBy`) holds it to the plain end; an unknown reason is held as the plain list
//   AS5 (review fix 2026-12-08) only a symbol the build VOUCHED for (`allSession`: its whole reference and the store's
//       witness) holds past the open; every other reason symbol ends with the plain list, in the engine and on the page
//   AS6 (review fix) THE SWITCH WITHDRAWS: a manifest whose list is published EMPTY drops the claims a device holds, at
//       its next manifest read, on disk too
import { describe, it, expect, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { createDeviceEngine } from './engine'
import { memoryIO } from './io'
import { seedPackOf, synthBars } from './testing/fixtures'
import { createDeviceClient } from './client'
import { absentClaimUntil, absentProofUntil, STRUCTURAL_ABSENT_REASONS } from './sessions'

const sha = (b) => createHash('sha256').update(b).digest('hex')
const ASOF = '2026-11-18'                                  // a Wednesday
const BUILD = '20261119T0131Z'
const T0 = Date.UTC(2026, 10, 18, 23, 0)                  // Wed 18:00 ET, the as-of evening
const OPEN_BOUND = Date.UTC(2026, 10, 19, 8, 0)           // Thu 03:00 EST: the plain list's end
const IN_SESSION = Date.UTC(2026, 10, 19, 14, 31)         // Thu 09:31 ET
const END_BOUND = Date.UTC(2026, 10, 20, 0, 0)            // Thu 19:00 EST: a structural reason's end
const rowsThrough = (day, n, seed) => {
  const [y, m, d] = day.split('-').map(Number)
  const last = Date.UTC(y, m - 1, d, 21, 0) / 1000 - 300
  return synthBars(n, { step: 300, seed, t0: last - (n - 1) * 300 })
}
const LIST = (over = {}) => ({ asof: ASOF, tfs: ['5', '15', '30', '60'], symbols: ['NOBARS'],
  reasons: { delisted: ['DEADCO'], no_provider_data: ['IDXNAME'] },
  allSession: { delisted: ['DEADCO'], no_provider_data: ['IDXNAME'] }, ...over })

function siteOf(absent = LIST(), asof = ASOF) {
  const files = {}
  const manifest = { v: 1, kind: 'ffseed', build: BUILD, tfs: {}, absent }
  const main = seedPackOf({ AAA: rowsThrough(asof, 300, 3) }, { tf: '5', build: BUILD, asof })
  files[`${BUILD}/5.ffs`] = main
  manifest.tfs['5'] = { url: `${BUILD}/5.ffs`, bytes: main.length, sha256: sha(main) }
  const fetchFn = vi.fn(async (url) => (files[String(url)] ? new Response(files[String(url)]) : new Response('nope', { status: 404 })))
  return { manifest, fetchFn }
}
async function engineOf(site, clock = { t: T0 }, io = memoryIO(new Map())) {
  const eng = createDeviceEngine({ now: () => clock.t, io, fetchFn: site.fetchFn })
  const res = await eng.ingestAll(site.manifest)
  return { eng, res, clock }
}

describe('a structural no-data claim, the bound', () => {
  it('AS1 one predicate: plain to the next open, a structural reason to the end of that session', () => {
    expect([...STRUCTURAL_ABSENT_REASONS]).toEqual(['delisted', 'no_provider_data'])
    expect(absentClaimUntil(ASOF, '')).toBe(absentProofUntil(ASOF))
    expect(absentClaimUntil(ASOF, null)).toBe(OPEN_BOUND)
    for (const r of ['delisted', 'no_provider_data']) {
      expect(absentClaimUntil(ASOF, r), r).toBe(END_BOUND)                                   // Thu 19:00 EST
      expect(absentClaimUntil('2026-11-20', r), 'Fri: Monday').toBe(Date.UTC(2026, 10, 24, 0, 0))
      expect(absentClaimUntil('2026-11-25', r), 'Wed before Thanksgiving: Friday').toBe(Date.UTC(2026, 10, 28, 0, 0))
      expect(absentClaimUntil('2026-07-08', r), 'summer: 20:00 EDT, the last extended-hours minute').toBe(Date.UTC(2026, 6, 10, 0, 0))
      for (const asof of [undefined, null, 20261118, '2026-11-18T00:00', '2026-13-45', 'x']) expect(absentClaimUntil(asof, r), String(asof)).toBeNull()
    }
    // a reason that is not a structural one is held exactly as the plain list
    for (const r of ['other', 'symbol_not_carried', 'DELISTED']) expect(absentClaimUntil(ASOF, r), r).toBe(OPEN_BOUND)
    // the structural end is never past the next session's last extended-hours minute (20:00 ET) in either season
    expect(absentClaimUntil('2026-11-18', 'delisted')).toBeLessThanOrEqual(Date.UTC(2026, 10, 20, 1, 0))   // 20:00 EST
  })

  it('AS2 the engine in session: the reason lists to their own end, nothing of the plain list', async () => {
    const { eng, res, clock } = await engineOf(siteOf())
    expect(res.map((r) => r.status), 'NON-VACUITY: the main pack was ingested').toEqual(['ingested'])
    const before = eng.absentFor('5')
    expect(before.symbols, 'CONTROL: before the open, the plain list too').toEqual(['NOBARS'])
    expect(before.until).toBe(OPEN_BOUND)
    expect(before.untilBy).toEqual({ delisted: END_BOUND, no_provider_data: END_BOUND })
    clock.t = IN_SESSION
    const a = eng.absentFor('5')
    expect(a).toEqual({ asof: ASOF, until: OPEN_BOUND, symbols: [],
      reasons: { delisted: ['DEADCO'], no_provider_data: ['IDXNAME'] }, untilBy: { delisted: END_BOUND, no_provider_data: END_BOUND },
      allSession: { delisted: ['DEADCO'], no_provider_data: ['IDXNAME'] } })
    clock.t = END_BOUND - 1
    expect(eng.absentFor('5').reasons).toEqual({ delisted: ['DEADCO'], no_provider_data: ['IDXNAME'] })
    clock.t = END_BOUND
    expect(eng.absentFor('5'), 'the end of the session: nothing').toBeNull()
    // a list of the plain kind alone in session: nothing at all (#4322 unchanged)
    const plain = await engineOf(siteOf(LIST({ reasons: undefined })), { t: IN_SESSION })
    expect(plain.eng.absentFor('5')).toBeNull()
    // an unknown reason is held as the plain list: nothing in session
    const odd = await engineOf(siteOf(LIST({ symbols: [], reasons: { other: ['ODDCO'] } })), { t: IN_SESSION })
    expect(odd.eng.absentFor('5')).toBeNull()
    odd.clock.t = T0
    expect(odd.eng.absentFor('5').reasons, 'CONTROL: before the open it is claimed').toEqual({ other: ['ODDCO'] })
  })

  it('AS3 every guard holds in session: another session\'s pack, a held symbol, a duplicate', async () => {
    // the pack is of another session than the list: nothing
    const older = await engineOf(siteOf(LIST(), '2026-11-17'), { t: IN_SESSION })
    expect(older.res.map((r) => r.status)).toEqual(['ingested'])
    expect(older.eng.absentFor('5')).toBeNull()
    // a symbol the pack holds, and a symbol named twice: never claimed
    const { eng } = await engineOf(siteOf(LIST({ symbols: ['TWICE'], reasons: { delisted: ['DEADCO', 'aaa', 'TWICE'], no_provider_data: ['IDXNAME'] } })), { t: IN_SESSION })
    expect(eng.absentFor('5').reasons).toEqual({ delisted: ['DEADCO'], no_provider_data: ['IDXNAME'] })
    expect(eng.absentFor('5').symbols).toEqual([])
    // a timeframe the list does not cover
    expect(eng.absentFor('D')).toBeNull()
  })
})

function pageHarness(t = IN_SESSION) {
  const w = { posted: [], onmessage: null, onerror: null, terminate: vi.fn() }
  w.postMessage = (m) => { w.posted.push(m) }
  const clock = { t }
  const c = createDeviceClient({
    makeWorker: () => w, afterPaint: () => {}, idle: () => {}, manifestUrl: () => 'https://x.test/seed/latest.json', now: () => clock.t, serverClock: () => clock.t,
    visible: () => true, onVisibilityChange: () => {}, setIntervalFn: () => 77, clearIntervalFn: () => {},
  })
  c.start()
  const answer = async (res) => {
    const asks = w.posted.filter((m) => m.op === 'absent')
    w.onmessage({ data: { id: asks[asks.length - 1].id, ok: true, res } })
    await Promise.resolve(); await Promise.resolve()
  }
  return { w, c, clock, answer }
}

describe('a structural no-data claim on the page', () => {
  it('AS4 a reason symbol to its own end, never past its reason\'s bound; an older leader holds it to the plain end', async () => {
    const h = pageHarness()
    // a leader of this code, answering in session (as AS2's engine does)
    await h.answer({ tfs: { '5': { asof: ASOF, until: OPEN_BOUND, symbols: [], reasons: { delisted: ['DEADCO'], no_provider_data: ['IDXNAME'] },
      untilBy: { delisted: END_BOUND, no_provider_data: END_BOUND }, allSession: { delisted: ['DEADCO'], no_provider_data: ['IDXNAME'] } } } })
    expect(h.c.isAbsent('DEADCO', '5')).toBe(true)
    expect(h.c.absentReason('DEADCO', '5')).toBe('delisted')
    expect(h.c.isAbsent('idxname', '5')).toBe(true)
    expect(h.c.absentReason('IDXNAME', '5')).toBe('no_provider_data')
    expect(h.c.isAbsent('NOBARS', '5'), 'nothing of the plain list in session').toBe(false)
    h.clock.t = END_BOUND
    expect(h.c.isAbsent('DEADCO', '5')).toBe(false)
    expect(h.c.absentReason('IDXNAME', '5')).toBeNull()
    // a leader naming a later end than the reason's own bound is held to the bound
    const g = pageHarness(END_BOUND - 1)
    await g.answer({ tfs: { '5': { asof: ASOF, until: OPEN_BOUND, symbols: [], reasons: { delisted: ['DEADCO'], other: ['ODDCO'] },
      untilBy: { delisted: END_BOUND + 7 * 86_400_000, other: END_BOUND + 7 * 86_400_000 }, allSession: { delisted: ['DEADCO'], other: ['ODDCO'] } } } })
    expect(g.c.isAbsent('DEADCO', '5'), 'CONTROL').toBe(true)
    expect(g.c.isAbsent('ODDCO', '5'), 'an unknown reason is the plain list: past its end').toBe(false)
    g.clock.t = END_BOUND
    expect(g.c.isAbsent('DEADCO', '5')).toBe(false)
    // a leader on older code (no `untilBy`): every symbol ends at the plain list's end
    const o = pageHarness(T0)
    await o.answer({ tfs: { '5': { asof: ASOF, until: OPEN_BOUND, symbols: ['NOBARS'], reasons: { delisted: ['DEADCO'] } } } })
    expect(o.c.isAbsent('DEADCO', '5'), 'CONTROL: the as-of evening').toBe(true)
    o.clock.t = OPEN_BOUND
    expect(o.c.isAbsent('DEADCO', '5')).toBe(false)
    expect(o.c.isAbsent('NOBARS', '5')).toBe(false)
    // a malformed untilBy is no end at all for that reason
    const m = pageHarness()
    await m.answer({ tfs: { '5': { asof: ASOF, until: OPEN_BOUND, symbols: [], reasons: { delisted: ['DEADCO'] }, untilBy: { delisted: 'later' },
      allSession: { delisted: ['DEADCO'] } } } })
    expect(m.c.isAbsent('DEADCO', '5')).toBe(false)
    for (const x of [h, g, o, m]) x.c.shutdown()
  })

  it('AS5 only a symbol the build vouched for holds past the open, on the page', async () => {
    const h = pageHarness()
    await h.answer({ tfs: { '5': { asof: ASOF, until: OPEN_BOUND, symbols: [], reasons: { delisted: ['DEADCO', 'REUSED'], no_provider_data: ['IDXNAME'] },
      untilBy: { delisted: END_BOUND, no_provider_data: END_BOUND }, allSession: { delisted: ['DEADCO'], no_provider_data: ['NOTNAMED'] } } } })
    expect(h.c.isAbsent('DEADCO', '5'), 'CONTROL: vouched').toBe(true)
    expect(h.c.isAbsent('REUSED', '5'), 'not vouched: the plain end, past in session').toBe(false)
    expect(h.c.isAbsent('IDXNAME', '5'), 'a vouch for a symbol the list does not name vouches for nothing').toBe(false)
    expect(h.c.isAbsent('NOTNAMED', '5')).toBe(false)
    h.clock.t = OPEN_BOUND - 1
    expect(h.c.isAbsent('REUSED', '5'), 'CONTROL: before the open every reason symbol is claimed').toBe(true)
    h.c.shutdown()
  })
})

describe('the build vouches, the engine keeps it apart (review fixes)', () => {
  it('AS5 the engine: a reason symbol without the vouch ends with the plain list', async () => {
    const { eng, clock } = await engineOf(siteOf(LIST({ reasons: { delisted: ['DEADCO', 'REUSED'], no_provider_data: ['IDXNAME'] },
      allSession: { delisted: ['DEADCO', 'aaa', 'NOPE'], no_provider_data: 'IDXNAME' } })))
    expect(eng.absentFor('5').reasons, 'CONTROL: before the open, every one').toEqual({ delisted: ['DEADCO', 'REUSED'], no_provider_data: ['IDXNAME'] })
    clock.t = IN_SESSION
    expect(eng.absentFor('5')).toEqual({ asof: ASOF, until: OPEN_BOUND, symbols: [], reasons: { delisted: ['DEADCO'] },
      untilBy: { delisted: END_BOUND }, allSession: { delisted: ['DEADCO'] } })
    // no vouch at all (a build that could not read its whole reference): nothing in session
    const none = await engineOf(siteOf(LIST({ allSession: undefined })), { t: IN_SESSION })
    expect(none.eng.absentFor('5')).toBeNull()
    none.clock.t = T0
    expect(none.eng.absentFor('5').untilBy, 'CONTROL: claimed to the plain end').toBeUndefined()
  })

  it('AS6 the switch withdraws: a list published EMPTY drops the claims held, in memory and on disk', async () => {
    const disk = new Map()
    const site = siteOf()
    const clock = { t: IN_SESSION }
    const events = []
    const eng = createDeviceEngine({ now: () => clock.t, io: memoryIO(disk), fetchFn: site.fetchFn })
    await eng.ingestAll(site.manifest)
    expect(eng.absentFor('5').reasons.no_provider_data, 'CONTROL: held').toEqual(['IDXNAME'])
    eng.close()
    const again = createDeviceEngine({ now: () => clock.t, io: memoryIO(disk), fetchFn: site.fetchFn, onEvent: (e) => events.push(e) })
    await again.open()
    expect(again.absentFor('5').reasons.no_provider_data, 'NON-VACUITY: a reload restores it from disk, vouch included').toEqual(['IDXNAME'])
    const withdrawn = { ...site.manifest, absent: LIST({ reasons: { delisted: ['DEADCO'], no_provider_data: [] }, allSession: { delisted: ['DEADCO'] } }) }
    await again.ingestAll(withdrawn)
    const after = { asof: ASOF, until: OPEN_BOUND, symbols: [], reasons: { delisted: ['DEADCO'] },
      untilBy: { delisted: END_BOUND }, allSession: { delisted: ['DEADCO'] } }
    expect(again.absentFor('5')).toEqual(after)
    expect(events.filter((e) => e.type === 'absent').length, 'the page is told (it re-reads at once)').toBe(1)
    again.close()
    const third = createDeviceEngine({ now: () => clock.t, io: memoryIO(disk), fetchFn: site.fetchFn })
    await third.open()
    expect(third.absentFor('5'), 'on disk too').toEqual(after)
    third.close()
  })
})
