// @vitest-environment node
// THE ABSENT LIST'S REASONS (2026-12-08). Synthetic symbols only. The seed manifest's absent list may name symbols the
// server answers with ANOTHER no-data reason, by that reason (`reasons: {delisted: [...]}`: a registered dead entity, every
// intraday ask of which the server answers `reason: 'delisted'`). The engine's half and the page's half:
//   ER1 the reason lists ride beside `symbols` under every guard absentFor holds, as `reasons`; `symbols` never holds them
//       (a page that does not read `reasons` claims none of them)
//   ER2 a list with only reasons is a list; a symbol a held pack names is never claimed under a reason either
//   ER3 kept on disk with the list; a change of a reason list alone tells the page, the same list again does not
//   ER4 a malformed reason (not a plain word, not a list) is dropped; a symbol named twice is claimed by neither
//   ER5 the page: absentReason says the reason of a symbol it names, null for the plain list and for anything not absent
//   ER6 the bar store's question (source.absentReason): the client's own string, null on any doubt
import { describe, it, expect, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { createDeviceEngine } from './engine'
import { memoryIO } from './io'
import { seedPackOf, synthBars } from './testing/fixtures'
import { createDeviceClient } from './client'
import { createDeviceSource } from './source'
// W / M reads OFF at load, whatever the app's default (deviceStore/tfs reads the key once): this file states the off half too.
vi.hoisted(() => { vi.stubGlobal('localStorage', { getItem: (k) => (k === 'uct.deviceWM' ? '0' : null), setItem() {}, removeItem() {} }) })
vi.unstubAllGlobals()

const sha = (b) => createHash('sha256').update(b).digest('hex')
const ASOF = '2026-11-18'                                  // a Wednesday
const BUILD = '20261119T0131Z'
const T0 = Date.UTC(2026, 10, 18, 23, 0)                  // 18:00 ET on the as-of day
const rowsThrough = (day, n, seed) => {
  const [y, m, d] = day.split('-').map(Number)
  const last = Date.UTC(y, m - 1, d, 21, 0) / 1000 - 300
  return synthBars(n, { step: 300, seed, t0: last - (n - 1) * 300 })
}
const LIST = (over = {}) => ({ asof: ASOF, tfs: ['5', '15', '30', '60'], symbols: ['GONE', 'NOBARS'], reasons: { delisted: ['DEADCO', 'OLDCO'] }, ...over })

/** Main 5m pack (AAA), ext 5m pack (SMALL), of `ASOF`; the manifest names them and `absent`. */
function siteOf(absent = LIST()) {
  const files = {}
  const manifest = { v: 1, kind: 'ffseed', build: BUILD, tfs: {}, absent }
  const main = seedPackOf({ AAA: rowsThrough(ASOF, 300, 3) }, { tf: '5', build: BUILD, asof: ASOF })
  files[`${BUILD}/5.ffs`] = main
  manifest.tfs['5'] = { url: `${BUILD}/5.ffs`, bytes: main.length, sha256: sha(main) }
  const ext = seedPackOf({ SMALL: rowsThrough(ASOF, 300, 7) }, { tf: '5', build: BUILD, asof: ASOF })
  files[`${BUILD}/ext/5.ffs`] = ext
  manifest.ext = { '5': { url: `${BUILD}/ext/5.ffs`, bytes: ext.length, sha256: sha(ext) } }
  const fetchFn = vi.fn(async (url) => (files[String(url)] ? new Response(files[String(url)]) : new Response('nope', { status: 404 })))
  return { manifest, fetchFn }
}
async function engineOf(site, { disk = new Map(), onEvent = null } = {}) {
  const eng = createDeviceEngine({ now: () => T0, io: memoryIO(disk), fetchFn: site.fetchFn, onEvent })
  const res = await eng.ingestAll(site.manifest)
  return { eng, res, disk }
}

describe("the absent list's reasons in the device engine", () => {
  it('ER1 the reason lists ride beside the plain list, apart, under every guard', async () => {
    const { eng, res } = await engineOf(siteOf())
    expect(res.map((r) => r.status), 'NON-VACUITY: the main and the ext pack were ingested').toEqual(['ingested', 'ingested'])
    const a = eng.absentFor('5')
    expect(a.symbols, 'the plain list never holds a reason symbol').toEqual(['GONE', 'NOBARS'])
    expect(a.reasons).toEqual({ delisted: ['DEADCO', 'OLDCO'] })
    expect(eng.absentAll()).toEqual({ tfs: { '5': a } })
    // the guards are absentFor's own: another session's list, a timeframe it does not cover, no main pack: nothing
    await eng.setAbsent({ absent: LIST({ asof: '2026-11-17' }) })
    expect(eng.absentFor('5')).toBeNull()
    await eng.setAbsent({ absent: LIST() })
    expect(eng.absentFor('1')).toBeNull()
    expect(eng.absentFor('15'), 'no 15m main pack is held').toBeNull()
    // a list WITHOUT reasons answers exactly as before this field (no `reasons` key at all)
    await eng.setAbsent({ absent: LIST({ reasons: undefined }) })
    expect(eng.absentFor('5')).toEqual({ asof: ASOF, until: a.until, symbols: ['GONE', 'NOBARS'] })
  })

  it('ER2 a list with only reasons is a list; a held symbol is never claimed under a reason', async () => {
    const { eng } = await engineOf(siteOf(LIST({ symbols: [], reasons: { delisted: ['DEADCO', 'aaa', 'SMALL'] } })))
    const a = eng.absentFor('5')
    expect(a.symbols).toEqual([])
    expect(a.reasons, 'AAA (main pack) and SMALL (ext pack) hold rows: never claimed').toEqual({ delisted: ['DEADCO'] })
    await eng.setAbsent({ absent: LIST({ symbols: [], reasons: { delisted: ['AAA', 'SMALL'] } }) })
    expect(eng.absentFor('5'), 'every reason symbol is held: nothing to claim').toBeNull()
  })

  it('ER3 kept on disk with the list; a change of a reason list alone tells the page', async () => {
    const events = []
    const site = siteOf()
    const { eng, disk } = await engineOf(site, { onEvent: (e) => events.push(e) })
    const told = () => events.filter((e) => e.type === 'absent').length
    expect(told()).toBe(1)
    const before = eng.absentFor('5')
    eng.close()
    const again = createDeviceEngine({ now: () => T0, io: memoryIO(disk), fetchFn: site.fetchFn, onEvent: (e) => events.push(e) })
    await again.open()
    expect(again.absentFor('5'), 'a reload answers the same, reasons included').toEqual(before)
    await again.ingestAll(site.manifest)
    expect(told(), 'the same list again tells nothing').toBe(1)
    await again.setAbsent({ absent: LIST({ reasons: { delisted: ['DEADCO'] } }) })
    expect(told(), 'only a reason list changed').toBe(2)
    expect(again.absentFor('5').reasons).toEqual({ delisted: ['DEADCO'] })
    await again.setAbsent({ absent: LIST({ reasons: { delisted: ['DEADCO'] } }) })
    expect(told()).toBe(2)
  })

  it('ER4 a malformed reason is dropped; a symbol named twice is claimed by neither', async () => {
    const { eng } = await engineOf(siteOf())
    const bad = [{ 'Del isted': ['DEADCO'] }, { delisted: 'DEADCO' }, { delisted: { DEADCO: 1 } }, { '': ['DEADCO'] }, { delisted: [null, 5, ''] }, ['DEADCO'], 'x']
    for (const reasons of bad) {
      await eng.setAbsent({ absent: LIST() })
      expect(eng.absentFor('5').reasons, 'CONTROL').toEqual({ delisted: ['DEADCO', 'OLDCO'] })
      await eng.setAbsent({ absent: LIST({ reasons }) })
      const a = eng.absentFor('5')
      expect(a.symbols, 'the plain list stands').toEqual(['GONE', 'NOBARS'])
      expect(a.reasons, JSON.stringify(reasons)).toBeUndefined()
    }
    // the plain list and a reason list both name GONE; two reasons both name OLDCO: none of those is claimed
    await eng.setAbsent({ absent: LIST({ reasons: { delisted: ['DEADCO', 'GONE', 'OLDCO'], other: ['OLDCO'] } }) })
    const a = eng.absentFor('5')
    expect(a.symbols).toEqual(['NOBARS'])
    expect(a.reasons).toEqual({ delisted: ['DEADCO'] })
    // lower case is read as upper case
    await eng.setAbsent({ absent: LIST({ reasons: { delisted: ['deadco'] } }) })
    expect(eng.absentFor('5').reasons).toEqual({ delisted: ['DEADCO'] })
  })
})

function pageHarness() {
  const w = { posted: [], onmessage: null, onerror: null, terminate: vi.fn() }
  w.postMessage = (m) => { w.posted.push(m) }
  const clock = { t: T0 }   // (the as-of evening: before the next session opens, sessions.absentProofUntil)
  const c = createDeviceClient({
    makeWorker: () => w, afterPaint: () => {}, idle: () => {}, manifestUrl: () => 'https://x.test/seed/latest.json', now: () => clock.t, serverClock: () => clock.t,
    visible: () => true, onVisibilityChange: () => {}, setIntervalFn: () => 77, clearIntervalFn: () => {},
  })
  const answer = async (k, res) => {
    w.onmessage({ data: { id: w.posted.filter((m) => m.op === 'absent')[k].id, ok: true, res } })
    await Promise.resolve(); await Promise.resolve()
  }
  return { w, c, clock, answer }
}

describe("the absent list's reasons on the page", () => {
  it('ER5 absentReason: the reason of a symbol a list names, null for the plain list and anything not absent', async () => {
    const h = pageHarness()
    h.c.start()
    const until = h.clock.t + 3_600_000
    await h.answer(0, { tfs: { '5': { asof: ASOF, until, symbols: ['NOBARS'], reasons: { delisted: ['DEADCO'] } } } })
    expect(h.c.isAbsent('DEADCO', '5'), 'a reason symbol is absent').toBe(true)
    expect(h.c.absentReason('deadco', '5')).toBe('delisted')
    expect(h.c.isAbsent('NOBARS', '5')).toBe(true)
    expect(h.c.absentReason('NOBARS', '5'), 'the plain list: the provider has none').toBeNull()
    expect(h.c.absentReason('DEADCO', '15'), 'a timeframe not vouched for').toBeNull()
    expect(h.c.absentReason('AAA', '5')).toBeNull()
    h.clock.t = until
    expect(h.c.absentReason('DEADCO', '5'), 'past until').toBeNull()
    expect(h.c.isAbsent('DEADCO', '5')).toBe(false)
    // a timeframe whose answer holds reasons alone is held too
    const g = pageHarness()
    g.c.start()
    await g.answer(0, { tfs: { '5': { asof: ASOF, until: g.clock.t + 86_400_000, symbols: [], reasons: { delisted: ['DEADCO'] } } } })
    expect(g.c.absentReason('DEADCO', '5')).toBe('delisted')
    // held to the proof's own end (the next session's open, sessions.absentProofUntil), whatever `until` says
    g.clock.t = Date.UTC(2026, 10, 19, 8, 0)
    expect(g.c.absentReason('DEADCO', '5'), 'past the next open').toBeNull()
    g.clock.t = T0
    expect(g.c.absentReason('DEADCO', '5'), 'CONTROL').toBe('delisted')
    g.c.shutdown()
    expect(g.c.absentReason('DEADCO', '5'), 'a stopped client claims nothing').toBeNull()
  })

  it("ER6 source.absentReason: the client's own string, null on any doubt", () => {
    const src = (client) => createDeviceSource({ load: vi.fn(), current: () => client })
    expect(src({ absentReason: (s, tf) => (s === 'DEADCO' && tf === '5' ? 'delisted' : null) }).absentReason('DEADCO', 5)).toBe('delisted')
    for (const say of [null, undefined, '', 1, true, {}]) expect(src({ absentReason: () => say }).absentReason('DEADCO', '5'), String(say)).toBeNull()
    expect(src({}).absentReason('DEADCO', '5'), 'an older client without the read').toBeNull()
    expect(src({ absentReason: () => { throw new Error('boom') } }).absentReason('DEADCO', '5')).toBeNull()
    expect(src(null).absentReason('DEADCO', '5'), 'no client yet').toBeNull()
    expect(src({ absentReason: () => 'delisted' }).absentReason('DEADCO', 'W'), 'a timeframe the device does not serve').toBeNull()
  })
})
