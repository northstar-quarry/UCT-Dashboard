// @vitest-environment node
// THE EXTENDED-HOURS PACKS ON THE DEVICE (2026-12-10; tfs.ETH_TFS, engine.ingestEth / _serveEth, live.js setEth). A pack of
// the newest rows of both sessions, under its own slot: read by that slot only, then today's bars of both sessions from the
// minute feed (the server's own, tests/fixtures/minute_frames), complete through the extended close. Nothing of the regular
// packs changes.
import { describe, it, expect, vi } from 'vitest'
import fs from 'node:fs'
import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { todayFrames } from '../../lib/minuteFrames/codec'
import { createMinuteRollup } from '../../lib/minuteFrames/rollup'
import { isRthBar } from '../../components/chart/barTime'
import { createDeviceEngine } from './engine'
import { memoryIO } from './io'
import { createLiveOverlay } from './live'
import { seedPackOf } from './testing/fixtures'
import { STORED_TFS } from './tfs'

const fixture = (name) => new Uint8Array(fs.readFileSync(new URL(`../../../../tests/fixtures/minute_frames/${name}`, import.meta.url)))
const DAY = JSON.parse(Buffer.from(fixture('day_regular.json')).toString('utf8'))   // 2026-11-18
const FRAMES = () => [...todayFrames(fixture('day_regular.today.bin'))]
const SYM = Object.keys(DAY.expected)[0]
const sha = (b) => createHash('sha256').update(b).digest('hex')
const AFTER_DAY = Date.UTC(2026, 10, 19, 1, 30)                       // 20:30 ET
const CLOSE_20 = Date.UTC(2026, 10, 18, 1, 0) / 1000                  // 2026-11-17 20:00 ET

/** Every bucket of 2026-11-17 04:00-20:00 ET. */
const yesterday = (step) => {
  const open = Date.UTC(2026, 10, 17, 9, 0) / 1000
  return Array.from({ length: 16 * 3600 / step }, (_, i) => ({ t: open + i * step, o: 99, h: 99.5, l: 98.5, c: 99.25, v: 1000 + i }))
}
const rowsOf = (c, from = 0) => Array.from(c.t.subarray(from), (t, i) => [t, c.o[from + i], c.h[from + i], c.l[from + i], c.c[from + i], c.v[from + i]])

async function boot({ overlayEth = true, proven = true, frames = FRAMES(), splits = { session: '2026-11-18', symbols: {} }, disk = new Map() } = {}) {
  const asof = '2026-11-17'
  const rth = yesterday(300).filter((b) => isRthBar(b.t))
  const packs = {
    'https://x.test/b1/5.ffs': seedPackOf({ [SYM]: rth }, { tf: '5', asof, build: 'b1' }),
    'https://x.test/eth/h1/5.ffs': seedPackOf({ [SYM]: yesterday(300) }, { tf: '5', asof, build: 'h1' }),
    'https://x.test/eth/h1/60.ffs': seedPackOf({ [SYM]: yesterday(3600) }, { tf: '60', asof, build: 'h1' }),
  }
  const entry = (url, extra) => ({ url, bytes: packs[url].length, sha256: sha(packs[url]), ...extra })
  const asked = []
  const eng = createDeviceEngine({ io: memoryIO(disk), fetchFn: async (u) => { asked.push(u); return new Response(packs[u]) }, now: () => AFTER_DAY })
  const main = { v: 1, kind: 'ffseed', build: 'b1', tfs: { 5: entry('https://x.test/b1/5.ffs') }, splits }
  const eth = { v: 1, kind: 'ffseed', session: 'eth', build: 'h1', tfs: {} }
  for (const tf of ['5', '60']) {
    const url = `https://x.test/eth/h1/${tf}.ffs`
    eth.tfs[tf] = { ...entry(url, proven ? { complete: { proven: true } } : {}), url: `/eth/h1/${tf}.ffs` }
  }
  await eng.ingestAll(main)
  const got = await eng.ingestEth(eth, { base: 'https://x.test/eth/latest.json' })
  const overlay = createLiveOverlay({ nameOf: (s) => eng.seedName(s), eth: overlayEth })
  eng.attachLive(overlay)
  const play = (list = frames) => {
    const r = createMinuteRollup({ sink: overlay.sink, tfs: [...STORED_TFS, '60e'] })
    overlay.sink.reset({ day: DAY.day })
    for (const f of list) { r.applyFrame(f); overlay.sink.frameDone({ day: DAY.day, seq: f.seq, minute: f.minute }) }
  }
  play()
  return { eng, overlay, got, asked, play, main, disk, rth }
}

describe('the extended-hours packs on the device', () => {
  it('5m: the pack\'s rows of both sessions, then every bar of today the server has, pre- and post-market included', async () => {
    const { eng, got } = await boot()
    expect(got.map((r) => [r.tf, r.status])).toEqual([['e5', 'ingested'], ['e60', 'ingested']])
    const c = eng.read(SYM, 'e5')
    expect(eng.why(SYM, 'e5')).toBe('ok')
    expect(Array.from(c.t.subarray(0, 192))).toEqual(yesterday(300).map((b) => b.t))
    expect(rowsOf(c, 192)).toEqual(DAY.expected[SYM]['5'])
    expect(DAY.expected[SYM]['5'].filter((b) => !isRthBar(b[0])).length, 'NON-VACUITY').toBeGreaterThan(100)
    expect(c.through).toBe(Date.UTC(2026, 10, 19, 1, 0) / 1000)
  })

  it('60m is the extended clock grid, the server\'s own hours', async () => {
    const { eng } = await boot()
    const c = eng.read(SYM, 'e60')
    expect(rowsOf(c, 16)).toEqual(DAY.expected[SYM]['60e'])
  })

  it('the regular copy is the one it was, and an extended read never falls back to it', async () => {
    const { eng, rth } = await boot()
    const c = eng.read(SYM, '5')
    expect(rowsOf(c, rth.length)).toEqual(DAY.expected[SYM]['5'].filter((b) => isRthBar(b[0])))
    expect(Array.from(c.t).every(isRthBar)).toBe(true)
    expect([eng.read(SYM, 'e15'), eng.why(SYM, 'e15')]).toEqual([null, 'no-file'])
    expect(eng.info().tfs).not.toHaveProperty('e5')
    expect(Object.keys(eng.info().eth)).toEqual(['e5', 'e60'])
  })

  it('mid-day: the bars so far, the last one forming; nothing past the newest minute', async () => {
    const half = FRAMES().slice(0, 203)                                  // 04:00 .. 07:22: pre-market, inside a bucket
    const { eng } = await boot({ frames: half })
    const c = eng.read(SYM, 'e5')
    const through = half[half.length - 1].minute * 60 + 60
    expect(c.through).toBe(through)
    expect(c.forming).toBe('intraday')
    const closed = DAY.expected[SYM]['5'].filter((b) => b[0] + 300 <= through)
    expect(rowsOf(c, 192).slice(0, -1)).toEqual(closed)
    expect(eng.read(SYM, '5').t.length, 'the regular copy has no bar yet').toBe(78)
  })

  it('a day whose extended bars were not kept from its start hands out none, until it is replayed', async () => {
    const { eng, overlay, play } = await boot({ overlayEth: false })
    const seedOnly = () => { const c = eng.read(SYM, 'e5'); return [c.t.length, c.through, eng.why(SYM, 'e5')] }
    expect(seedOnly()).toEqual([192, CLOSE_20, 'seed-only:eth-off'])
    overlay.setEth(true)
    expect(seedOnly(), 'turned on mid-day: what has passed was not kept').toEqual([192, CLOSE_20, 'seed-only:eth-off'])
    overlay.clear()
    play()
    expect(eng.read(SYM, 'e5').t.length).toBe(192 + DAY.expected[SYM]['5'].length)
  })

  // the device's own wiring (workerCore): the overlay asks the engine for the packs' tickers, the rollup asks the overlay
  const OTHER = Object.keys(DAY.expected).find((s) => s !== SYM && DAY.expected[s]['5'].some((b) => !isRthBar(b[0])))
  async function device({ eth = true } = {}) {
    const asof = '2026-11-17'
    const rth = yesterday(300).filter((b) => isRthBar(b.t))
    const files = {
      'b1/5': seedPackOf({ [SYM]: rth, [OTHER]: rth }, { tf: '5', asof, build: 'b1' }),
      'h1/5': seedPackOf({ [SYM]: yesterday(300) }, { tf: '5', asof, build: 'h1' }),
      'h1/60': seedPackOf({ [SYM]: yesterday(3600) }, { tf: '60', asof, build: 'h1' }),
      'h2/5': seedPackOf({ [SYM]: yesterday(300), [OTHER]: yesterday(300) }, { tf: '5', asof, build: 'h2' }),
      'h2/60': seedPackOf({ [SYM]: yesterday(3600), [OTHER]: yesterday(3600) }, { tf: '60', asof, build: 'h2' }),
    }
    const entry = (build, tf) => ({ url: `${build}/${tf}`, bytes: files[`${build}/${tf}`].length, sha256: sha(files[`${build}/${tf}`]), complete: { proven: true } })
    const eng = createDeviceEngine({ io: memoryIO(new Map()), fetchFn: async (u) => new Response(files[u]), now: () => AFTER_DAY })
    await eng.ingestAll({ v: 1, kind: 'ffseed', build: 'b1', tfs: { 5: entry('b1', '5') }, splits: { session: '2026-11-18', symbols: {} } })
    const overlay = createLiveOverlay({ nameOf: (s) => eng.seedName(s), eth, ethNames: () => eng.ethNames() })
    eng.attachLive(overlay)
    const r = createMinuteRollup({ sink: overlay.sink, tfs: [...STORED_TFS, '60e'], only: { '60e': overlay.ethKeeps } })
    return {
      eng, overlay, r,
      land: async (build) => expect((await eng.ingestEth({ v: 1, kind: 'ffseed', session: 'eth', build, tfs: { 5: entry(build, '5'), 60: entry(build, '60') } })).map((x) => x.status)).toEqual(['ingested', 'ingested']),
      play: (frames) => { for (const f of frames) { r.applyFrame(f); overlay.sink.frameDone({ day: DAY.day, seq: f.seq, minute: f.minute }) } },
      start: () => { r.reset(); overlay.sink.reset({ day: DAY.day }) },            // the day's bars start (consumer.js startDay)
      today: (s, tf) => { const c = eng.read(s, tf); return [eng.why(s, tf), rowsOf(c, tf === 'e5' ? 192 : 16), c.through] },
    }
  }
  const REFUSED = [[], CLOSE_20]
  const whole = (s) => ({ e5: ['ok', DAY.expected[s]['5'], Date.UTC(2026, 10, 19, 1, 0) / 1000], e60: ['ok', DAY.expected[s]['60e'], Date.UTC(2026, 10, 19, 1, 0) / 1000] })
  const CUT = 500                                                          // 04:00 .. 12:20 ET: the pre-market, and some of the session

  it('⛔ a ticker that joins a pack mid-day is refused today\'s bars (its pre-market was not kept) until the day is read again', async () => {
    const d = await device()
    d.start()
    d.play(FRAMES().slice(0, CUT))
    await d.land('h1')                                                     // the first pack of all
    d.play(FRAMES().slice(CUT))
    for (const tf of ['e5', 'e60']) expect([tf, ...d.today(SYM, tf)]).toEqual([tf, 'seed-only:eth-late', ...REFUSED])
    expect(d.overlay.state().ethSeries, 'nothing kept that could be handed out').toBe(0)
    d.start()
    d.play(FRAMES().slice(0, CUT))
    expect(d.today(SYM, 'e5')[0], 'read again from 04:00').toBe('ok')

    await d.land('h2')                                                     // ...and a later one that adds a ticker
    d.play(FRAMES().slice(CUT))
    for (const tf of ['e5', 'e60']) {
      expect([tf, ...d.today(OTHER, tf)]).toEqual([tf, 'seed-only:eth-late', ...REFUSED])
      expect([tf, d.today(SYM, tf)], 'the one that was there all day').toEqual([tf, whole(SYM)[tf]])
    }
    d.start()
    d.play(FRAMES())
    for (const s of [SYM, OTHER]) for (const tf of ['e5', 'e60']) expect([s, tf, d.today(s, tf)]).toEqual([s, tf, whole(s)[tf]])
  })

  it('turned on mid-day: refused until the next day starts, then whole, with no new consumer', async () => {
    const d = await device({ eth: false })
    await d.land('h1')
    d.start()
    d.play(FRAMES().slice(0, CUT))
    d.overlay.setEth(true)
    d.play(FRAMES().slice(CUT))
    for (const tf of ['e5', 'e60']) expect([tf, ...d.today(SYM, tf)]).toEqual([tf, 'seed-only:eth-off', ...REFUSED])
    d.start()
    d.play(FRAMES())
    for (const tf of ['e5', 'e60']) expect([tf, d.today(SYM, tf)]).toEqual([tf, whole(SYM)[tf]])
  })

  it('today\'s extended bars are kept for the packs\' tickers and no other; the regular ones for every ticker, the same', async () => {
    const d = await device()
    await d.land('h1')
    d.start()
    d.play(FRAMES())
    expect(d.overlay.state().ethSeries, '1, 5, 15, 30 and the extended hour of one ticker').toBe(5)
    expect([d.overlay.ethKeeps(SYM), d.overlay.ethKeeps(OTHER), d.overlay.ethKeeps('ZZZZ')]).toEqual([true, false, false])
    expect([d.r.peek(SYM, '60e') != null, d.r.peek(OTHER, '60e')]).toEqual([true, null])
    const off = await device({ eth: false })
    off.start()
    off.play(FRAMES())
    expect([off.overlay.state().ethSeries, off.r.peek(SYM, '60e')]).toEqual([0, null])
    for (const s of [SYM, OTHER]) for (const tf of ['1', '5', '15', '30', '60']) {
      const of = (x) => { const c = x.overlay.read(s, tf, '2026-11-17').cols; return [s, tf, rowsOf(c)] }
      expect(of(d)).toEqual(of(off))
    }
  })

  it('a ticker the device knows under two spellings is left out (its bars would be filed under the other)', () => {
    const names = new Set(['A-B', 'A.B', 'C-D'])
    const nameOf = (s) => (names.has(s) ? s : names.has(s.replace('.', '-')) ? s.replace('.', '-') : null)
    const o = createLiveOverlay({ nameOf, eth: true, ethNames: () => new Set(['A-B', 'C-D']) })
    expect([o.ethKeeps('A.B'), o.ethKeeps('A-B'), o.ethKeeps('C.D'), o.ethKeeps('C-D')]).toEqual([false, false, true, true])
  })

  it('a minute missing anywhere since 04:00 refuses today: the pre-market counts here', async () => {
    const { eng, overlay } = await boot()
    const m = Date.UTC(2026, 10, 18, 9, 30) / 60000                      // 04:30 ET
    overlay.sink.gap({ fromMinute: m, toMinute: m })
    expect(eng.why(SYM, 'e5')).toBe('seed-only:gap')
    expect(eng.read(SYM, 'e5').through).toBe(CLOSE_20)
    expect(eng.why(SYM, '5'), 'the regular copy, whose session has no hole, as before').toBe('ok')
  })

  it('a pack the build did not prove, or a symbol that splits, is not handed out', async () => {
    const a = await boot({ proven: false })
    expect([a.eng.read(SYM, 'e5'), a.eng.why(SYM, 'e5')]).toEqual([null, 'unproven'])
    const b = await boot({ splits: { session: '2026-11-18', symbols: { [SYM]: 2 } } })
    expect([b.eng.read(SYM, 'e5'), b.eng.why(SYM, 'e5')]).toEqual([null, 'split'])
  })

  it('a main pack short of room takes theirs first, and the ext packs\' only when that is not enough', async () => {
    const GIB = 1024 ** 3
    const of = (name, seedStep) => seedPackOf({ [SYM]: yesterday(seedStep) }, { tf: '5', asof: '2026-11-17', build: name })
    const files = { m1: of('b1', 600), x1: of('b1', 1200), m2: of('b2', 300), e1: of('h1', 900) }
    const entry = (u, build) => ({ url: u, bytes: files[u].length, sha256: sha(files[u]), build })
    const main = (b, m, x) => ({ v: 1, kind: 'ffseed', build: b, tfs: { 5: entry(m, b) }, ext: { 5: entry(x, b) } })
    const eth = { v: 1, kind: 'ffseed', session: 'eth', build: 'h1', tfs: { 5: entry('e1', 'h1') } }
    for (const [free, left] of [[files.e1.length, ['x5']], [0, []]]) {
      const eng = createDeviceEngine({ io: memoryIO(new Map()), fetchFn: async (u) => new Response(files[u]), now: () => AFTER_DAY })
      await eng.ingestAll(main('b1', 'm1', 'x1'))
      await eng.ingestEth(eth)
      expect([Object.keys(eng.info().ext), Object.keys(eng.info().eth)], 'NON-VACUITY').toEqual([['5'], ['e5']])
      // room for the new main pack once `free` more bytes are given back (the second case: not even then)
      eng.setDisk({ free: 2 * GIB + files.m2.length - (free || files.e1.length + 1), total: 128e9 })
      const r = await eng.ingest({ ...entry('m2', 'b2'), tf: '5' })
      expect(r.status).toBe('ingested')
      expect([Object.keys(eng.info().ext).map((t) => `x${t}`), eng.info().eth ?? null]).toEqual([left, null])
    }
  })

  it('any pack short of room takes today\'s kept frames first, and no pack when that is enough', async () => {
    const GIB = 1024 ** 3
    const of = (name, seedStep) => seedPackOf({ [SYM]: yesterday(seedStep) }, { tf: '5', asof: '2026-11-17', build: name })
    const files = { m1: of('b1', 600), x1: of('b1', 1200), m2: of('b2', 300), e1: of('h1', 900) }
    const entry = (u, build) => ({ url: u, bytes: files[u].length, sha256: sha(files[u]), build })
    const device = async (spare) => {
      const eng = createDeviceEngine({ io: memoryIO(new Map()), fetchFn: async (u) => new Response(files[u]), now: () => AFTER_DAY, spare })
      await eng.ingestAll({ v: 1, kind: 'ffseed', build: 'b1', tfs: { 5: entry('m1', 'b1') }, ext: { 5: entry('x1', 'b1') } })
      await eng.ingestEth({ v: 1, kind: 'ffseed', session: 'eth', build: 'h1', tfs: { 5: entry('e1', 'h1') } })
      return eng
    }
    const held = (eng) => [Object.keys(eng.info().ext ?? {}), Object.keys(eng.info().eth ?? {})]
    const M2 = { ...entry('m2', 'b2'), tf: '5' }
    for (const [freed, left] of [[files.m2.length, [['5'], ['e5']]], [1, [['5'], []]], [0, [['5'], []]]]) {
      const spare = vi.fn(async () => freed)
      const eng = await device(spare)
      expect(held(eng), 'NON-VACUITY').toEqual([['5'], ['e5']])
      expect(spare, 'not while there is room').not.toHaveBeenCalled()
      eng.setDisk({ free: 2 * GIB + files.m2.length - files.e1.length, total: 128e9 })
      expect((await eng.ingest(M2)).status).toBe('ingested')
      expect(spare).toHaveBeenCalledTimes(1)
      expect(held(eng), `${freed} bytes given back`).toEqual(left)
    }
    // a spare that fails is no answer
    const bad = await device(async () => { throw new Error('busy') })
    bad.setDisk({ free: 2 * GIB + files.m2.length - files.e1.length, total: 128e9 })
    expect((await bad.ingest(M2)).status).toBe('ingested')
    expect(held(bad)).toEqual([['5'], []])
    // the PC's disk already under the floor: it goes first there too
    const low = await device(async () => files.m2.length)
    low.setDisk({ free: 2 * GIB - 10, total: 128e9 })
    await low.ingestAll({ v: 1, kind: 'ffseed', build: 'b1', tfs: { 5: entry('m1', 'b1') }, ext: { 5: entry('x1', 'b1') } })
    expect(held(low)).toEqual([['5'], ['e5']])
  })

  it('they outlive a reload, and the main manifest\'s next ingest neither asks for nor removes them', async () => {
    const first = await boot()
    const { disk, main } = first
    first.eng.close()
    const asked = []
    const eng = createDeviceEngine({ io: memoryIO(disk), fetchFn: async (u) => { asked.push(u); throw new Error('no') }, now: () => AFTER_DAY })
    await eng.open()
    expect(eng.read(SYM, 'e5').t.length).toBe(192)
    await eng.ingestAll(main)
    expect(asked).toEqual([])
    expect(eng.read(SYM, 'e5')).not.toBeNull()
  })
})
