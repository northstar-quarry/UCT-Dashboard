// @vitest-environment node
// THE EXTENDED-HOURS EXT PACKS ON THE DEVICE (2026-12-13; tfs.ethExtSlot, engine.ingestEth / _lookup). The extended-hours
// packs hold the most traded of the MAIN universe only, so the night sweep of 2026-12-13 (extended hours, the wider ticker
// list) painted 1,381 extended charts from the network whose ticker the device held in an x pack and in no extended pack.
// The build now also publishes their EXT packs (api/services/ffseed_eth.py THE EXT PACKS, the manifest's `ext`): kept under
// their own slot ('y5'), read through the page's own slot ('e5') for a ticker the extended-hours pack does not hold, exactly
// as an ext pack beside its main one. Nothing a main extended-hours pack answers changes.
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { todayFrames } from '../../lib/minuteFrames/codec'
import { createMinuteRollup } from '../../lib/minuteFrames/rollup'
import { isRthBar } from '../../components/chart/barTime'
import { createDeviceEngine, diskFloorOf } from './engine'
import { memoryIO } from './io'
import { createLiveOverlay } from './live'
import { seedPackOf } from './testing/fixtures'
import { STORED_TFS } from './tfs'

const fixture = (name) => new Uint8Array(fs.readFileSync(new URL(`../../../../tests/fixtures/minute_frames/${name}`, import.meta.url)))
const DAY = JSON.parse(Buffer.from(fixture('day_regular.json')).toString('utf8'))   // 2026-11-18
const FRAMES = () => [...todayFrames(fixture('day_regular.today.bin'))]
const SYM = Object.keys(DAY.expected)[0]
// a second ticker with extended-hours bars today: the one the EXT pack holds
const OTHER = Object.keys(DAY.expected).find((s) => s !== SYM && DAY.expected[s]['5'].some((b) => !isRthBar(b[0])))
const sha = (b) => createHash('sha256').update(b).digest('hex')
const AFTER_DAY = Date.UTC(2026, 10, 19, 1, 30)                       // 20:30 ET
const ASOF = '2026-11-17'
const SIDE_FLOOR = diskFloorOf(128e9, true)                            // an extended-hours slot's own floor

/** Every bucket of 2026-11-17 04:00-20:00 ET. */
const yesterday = (step, px = 99) => {
  const open = Date.UTC(2026, 10, 17, 9, 0) / 1000
  return Array.from({ length: 16 * 3600 / step }, (_, i) => ({ t: open + i * step, o: px, h: px + 0.5, l: px - 0.5, c: px + 0.25, v: 1000 + i }))
}
const rowsOf = (c, from = 0) => Array.from(c.t.subarray(from), (t, i) => [t, c.o[from + i], c.h[from + i], c.l[from + i], c.c[from + i], c.v[from + i]])

const FILES = {
  'b1/5': seedPackOf({ [SYM]: yesterday(300).filter((b) => isRthBar(b.t)) }, { tf: '5', asof: ASOF, build: 'b1' }),
  'b1/x5': seedPackOf({ [OTHER]: yesterday(300, 7).filter((b) => isRthBar(b.t)) }, { tf: '5', asof: ASOF, build: 'b1' }),
  'h1/5': seedPackOf({ [SYM]: yesterday(300) }, { tf: '5', asof: ASOF, build: 'h1' }),
  'h1/60': seedPackOf({ [SYM]: yesterday(3600) }, { tf: '60', asof: ASOF, build: 'h1' }),
  'h1/y5': seedPackOf({ [OTHER]: yesterday(300, 7) }, { tf: '5', asof: ASOF, build: 'h1' }),
  'h1/y60': seedPackOf({ [OTHER]: yesterday(3600, 7) }, { tf: '60', asof: ASOF, build: 'h1' }),
  'h2/5': seedPackOf({ [SYM]: yesterday(300) }, { tf: '5', asof: ASOF, build: 'h2' }),
  'h2/60': seedPackOf({ [SYM]: yesterday(3600) }, { tf: '60', asof: ASOF, build: 'h2' }),
}
const entry = (k, extra = {}) => ({ url: k, bytes: FILES[k].length, sha256: sha(FILES[k]), complete: { proven: true }, ...extra })
const MAIN = { v: 1, kind: 'ffseed', build: 'b1', tfs: { 5: entry('b1/5') }, ext: { 5: entry('b1/x5') }, splits: { session: '2026-11-18', symbols: {} } }
const eth = (build, { ext = true } = {}) => ({
  v: 1, kind: 'ffseed', session: 'eth', build, tfs: { 5: entry(`${build}/5`), 60: entry(`${build}/60`) },
  ...(ext ? { ext: { 5: entry('h1/y5', { build: 'h1' }), 60: entry('h1/y60', { build: 'h1' }) } } : {}),
})

async function device({ disk = new Map(), spare } = {}) {
  const asked = []
  const eng = createDeviceEngine({ io: memoryIO(disk), fetchFn: async (u) => { asked.push(u); return new Response(FILES[u]) }, now: () => AFTER_DAY, spare })
  await eng.ingestAll(MAIN)
  const overlay = createLiveOverlay({ nameOf: (s) => eng.seedName(s), eth: true, ethNames: () => eng.ethNames() })
  eng.attachLive(overlay)
  const r = createMinuteRollup({ sink: overlay.sink, tfs: [...STORED_TFS, '60e'], only: { '60e': overlay.ethKeeps } })
  const play = (frames = FRAMES()) => {
    r.reset()
    overlay.sink.reset({ day: DAY.day })
    for (const f of frames) { r.applyFrame(f); overlay.sink.frameDone({ day: DAY.day, seq: f.seq, minute: f.minute }) }
  }
  return { eng, overlay, asked, play, disk }
}
const status = (got) => got.map((x) => [x.tf, x.status])

describe('the extended-hours ext packs on the device', () => {
  it('a ticker the extended-hours pack does not hold: its EXT pack\'s rows of both sessions, then every bar of today', async () => {
    const d = await device()
    expect(status(await d.eng.ingestEth(eth('h1')))).toEqual([['e5', 'ingested'], ['e60', 'ingested'], ['y5', 'ingested'], ['y60', 'ingested']])
    d.play()
    const c = d.eng.read(OTHER, 'e5')
    expect(d.eng.why(OTHER, 'e5')).toBe('ext:ok')
    expect(c.ext).toBe(true)
    expect(rowsOf(c).slice(0, 192)).toEqual(yesterday(300, 7).map((b) => [b.t, b.o, b.h, b.l, b.c, b.v]))
    expect(rowsOf(c, 192), 'today, pre- and post-market included').toEqual(DAY.expected[OTHER]['5'])
    expect(rowsOf(d.eng.read(OTHER, 'e60'), 16)).toEqual(DAY.expected[OTHER]['60e'])
    expect(d.eng.buildOf('e5', true)).toBe('h1')
    expect(Object.keys(d.eng.info().ethExt)).toEqual(['y5', 'y60'])
  })

  it('a ticker the extended-hours pack holds is answered from it exactly as before; the regular copies do not move', async () => {
    const d = await device()
    await d.eng.ingestEth(eth('h1'))
    d.play()
    const before = await device()
    await before.eng.ingestEth(eth('h1', { ext: false }))
    before.play()
    for (const tf of ['e5', 'e60']) {
      expect([tf, d.eng.why(SYM, tf)]).toEqual([tf, 'ok'])
      expect(rowsOf(d.eng.read(SYM, tf))).toEqual(rowsOf(before.eng.read(SYM, tf)))
      expect(d.eng.read(SYM, tf).ext).toBeUndefined()
    }
    for (const s of [SYM, OTHER]) expect(rowsOf(d.eng.read(s, '5'))).toEqual(rowsOf(before.eng.read(s, '5')))
    expect([before.eng.read(OTHER, 'e5'), before.eng.why(OTHER, 'e5')], 'NON-VACUITY: without them, the network').toEqual([null, 'missing'])
  })

  it('the page\'s ext packs off: none asked for, none read', async () => {
    const d = await device()
    expect(status(await d.eng.ingestEth(eth('h1'), { ext: false }))).toEqual([['e5', 'ingested'], ['e60', 'ingested']])
    expect(d.asked.some((u) => u.includes('/y'))).toBe(false)
    await d.eng.ingestEth(eth('h1'))
    expect([d.eng.read(OTHER, 'e5', { ext: false }), d.eng.why(OTHER, 'e5', { ext: false })]).toEqual([null, 'missing'])
    expect(d.eng.why(OTHER, 'e5')).toMatch(/^ext:/)
  })

  it('only beside an extended-hours pack of the same build; one the build no longer names goes once that pack is the build\'s', async () => {
    const d = await device()
    const refused = { v: 1, kind: 'ffseed', session: 'eth', build: 'h1', tfs: { 5: { ...entry('h1/5'), sha256: '0'.repeat(64) } }, ext: eth('h1').ext }
    const got = await d.eng.ingestEth(refused)
    expect(got.find((x) => x.tf === 'y5').status).toBe('waits-main')
    expect(got.find((x) => x.tf === 'y60').status, 'no extended-hours 60m held at all').toBe('waits-main')
    await d.eng.ingestEth(eth('h1'))
    expect(Object.keys(d.eng.info().ethExt)).toEqual(['y5', 'y60'])
    // a later build that names none (switched off): they go, once its extended-hours packs are held
    expect(status(await d.eng.ingestEth(eth('h2', { ext: false })))).toEqual([['e5', 'ingested'], ['e60', 'ingested']])
    expect(d.eng.info().ethExt).toBeUndefined()
    expect([d.eng.read(OTHER, 'e5'), d.eng.why(OTHER, 'e5')]).toEqual([null, 'missing'])
  })

  it('carried across a later build (an entry naming its own build): current, never downloaded again', async () => {
    const d = await device()
    await d.eng.ingestEth(eth('h1'))
    const n = d.asked.length
    expect(status(await d.eng.ingestEth(eth('h2')))).toEqual([['e5', 'ingested'], ['e60', 'ingested'], ['y5', 'current'], ['y60', 'current']])
    expect(d.asked.slice(n).every((u) => u.startsWith('h2/'))).toBe(true)
    expect(d.eng.why(OTHER, 'e5')).toMatch(/^ext:/)
  })

  it('they outlive a reload', async () => {
    const first = await device()
    await first.eng.ingestEth(eth('h1'))
    first.eng.close()
    const eng = createDeviceEngine({ io: memoryIO(first.disk), fetchFn: async () => { throw new Error('no') }, now: () => AFTER_DAY })
    await eng.open()
    expect(eng.read(OTHER, 'e5').t.length).toBe(192)
    expect(eng.why(OTHER, 'e5')).toMatch(/^ext:seed-only/)
  })

  it('today\'s extended bars are kept for their tickers too', async () => {
    const d = await device()
    await d.eng.ingestEth(eth('h1'))
    d.play()
    expect([d.overlay.ethKeeps(SYM), d.overlay.ethKeeps(OTHER), d.overlay.ethKeeps('ZZZZ')]).toEqual([true, true, false])
  })

  it('⛔ THE MAIN ONES FIRST: an extended-hours pack short of room takes them, and they take nothing', async () => {
    const big = seedPackOf({ [SYM]: yesterday(300), ZZZ: yesterday(300, 3) }, { tf: '5', asof: ASOF, build: 'h3' })
    FILES['h3/5'] = big
    try {
      const d = await device({ spare: async () => 0 })
      await d.eng.ingestEth(eth('h1'))
      expect(Object.keys(d.eng.info().ethExt), 'NON-VACUITY').toEqual(['y5', 'y60'])
      const yBytes = Object.values(d.eng.info().ethExt).reduce((a, e) => a + e.bytes, 0)
      // room for the new extended-hours pack only once the ext ones give theirs back
      d.eng.setDisk({ free: SIDE_FLOOR + big.length - yBytes + 1, total: 128e9 })
      const r = await d.eng.ingest({ ...entry('h3/5'), build: 'h3', tf: 'e5' })
      expect(r.status).toBe('ingested')
      expect([d.eng.info().ethExt ?? null, Object.keys(d.eng.info().eth), Object.keys(d.eng.info().ext)]).toEqual([null, ['e5', 'e60'], ['5']])
      // ...and an ext one short of room takes nothing
      const e = await device({ spare: async () => 0 })
      await e.eng.ingestEth(eth('h1', { ext: false }))
      e.eng.setDisk({ free: SIDE_FLOOR - 10, total: 128e9 })
      expect((await e.eng.ingest({ ...entry('h1/y5'), build: 'h1', tf: 'y5' })).status).toBe('no-room')
      expect([Object.keys(e.eng.info().eth), Object.keys(e.eng.info().ext)]).toEqual([['e5', 'e60'], ['5']])
    } finally { delete FILES['h3/5'] }
  })
})
