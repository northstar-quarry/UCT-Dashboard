// @vitest-environment node
// MORNING FIRST ON THE PAGE (2026-12-29; morningFirst.js, client.js start(), workerCore.js header). The switch is a
// cookie the server writes; the page reads it at each full ingest ask and tells the leader with every ask (`morning`). At 'start' it
// also asks once when its worker starts, before the first chart paint, marked `ifExpired`: the leader begins an ingest
// for that ask only when a held copy no longer serves. Off (the state at merge): not one message changes.
// Each scenario takes the module under test, so one run can also be made on a changed copy.
import { describe, it, expect, vi } from 'vitest'
import { createHash } from 'node:crypto'
import * as client from './client'
import { createWorkerCore } from './workerCore'
import { createDeviceEngine } from './engine'
import { memoryIO } from './io'
import { seedPackOf, synthBars } from './testing/fixtures'

const URL_ = 'https://x.test/seed/latest.json'
const ops = (w, op) => w.posted.filter((m) => m.op === op)

function harness(mod, extra = {}) {
  const w = { posted: [], onmessage: null, onerror: null, terminate: vi.fn() }
  w.postMessage = (m) => { w.posted.push(m) }
  const env = { paints: [], idles: [], ticks: [] }
  const clock = { t: 1_800_000_000_000 }
  const c = mod.createDeviceClient({
    makeWorker: () => w, afterPaint: (fn) => { env.paints.push(fn) }, idle: (fn) => { env.idles.push(fn) },
    manifestUrl: () => URL_, now: () => clock.t, visible: () => true, onVisibilityChange: () => {},
    setIntervalFn: (fn) => { env.ticks.push(fn); return 7 }, clearIntervalFn: () => {},
    firstSeedNow: () => true,
    ...extra,
  })
  /** The first chart painted, and the page went idle after it. */
  const paintThenIdle = () => { for (const fn of env.paints.splice(0)) fn(); for (const fn of env.idles.splice(0)) fn() }
  return { w, c, env, clock, paintThenIdle }
}
const shape = (m) => ({ morning: m.morning, ifExpired: m.ifExpired, recheck: m.recheck, inView: m.inView })

export const scenarios = {
  'off (no cookie, the state at merge): nothing before the first paint, and no ask carries a new field': async (mod) => {
    for (const answer of [() => null, () => undefined, () => 'on', () => { throw new Error('no jar') }]) {
      const h = harness(mod, { morning: answer })
      h.c.start()
      h.c.getBars('AAA', '5', { urgent: true })
      expect(ops(h.w, 'ingest')).toHaveLength(0)
      h.paintThenIdle()
      h.c.getBars('AAA', '15', { urgent: true })
      const asks = ops(h.w, 'ingest')
      expect(asks.map(shape)).toEqual([
        { morning: undefined, ifExpired: undefined, recheck: undefined, inView: ['5'] },
        { morning: undefined, ifExpired: undefined, recheck: true, inView: ['15'] },
      ])
      expect(asks.every((m) => !('morning' in m) && !('ifExpired' in m))).toBe(true)
    }
  },

  'order: still nothing before the first paint; every ask tells the leader, the one for a timeframe named later too': async (mod) => {
    const h = harness(mod, { morning: () => 'order' })
    h.c.start()
    h.c.getBars('AAA', '5', { urgent: true })
    expect(ops(h.w, 'ingest')).toHaveLength(0)
    h.paintThenIdle()
    h.c.getBars('AAA', '15', { urgent: true })
    expect(ops(h.w, 'ingest').map(shape)).toEqual([
      { morning: 'order', ifExpired: undefined, recheck: undefined, inView: ['5'] },
      { morning: 'order', ifExpired: undefined, recheck: true, inView: ['15'] },
    ])
  },

  'start: ONE early ask when the worker starts, marked ifExpired; the ask after the first paint goes as ever, unmarked': async (mod) => {
    let reads = 0
    const h = harness(mod, { morning: () => { reads += 1; return 'start' } })
    h.c.start()
    expect(ops(h.w, 'ingest').map(shape)).toEqual([{ morning: 'start', ifExpired: true, recheck: undefined, inView: [] }])
    h.c.getBars('AAA', '5', { urgent: true })        // a chart names its timeframe while the early ingest may be running
    h.c.getBars('AAA', 'e15', { urgent: true })      // ...and another reads an extended copy
    // ⛔ before the first paint EVERY ask is for an expired held copy only: these two are marked like the early one
    expect(ops(h.w, 'ingest').map(shape).slice(1)).toEqual([
      { morning: 'start', ifExpired: true, recheck: true, inView: ['5'] },
      { morning: 'start', ifExpired: true, recheck: true, inView: [] },
    ])
    h.c.start()                                      // a second start of the same page load asks nothing more
    expect(ops(h.w, 'ingest')).toHaveLength(3)
    h.paintThenIdle()
    expect(ops(h.w, 'ingest').map(shape)[3]).toEqual({ morning: 'start', ifExpired: undefined, recheck: undefined, inView: ['5'] })
    expect(ops(h.w, 'ingest')).toHaveLength(4)
    expect(reads, 'read at the start and at each full ask (the early one, the one after the paint): never at a press').toBe(3)
    for (const tf of ['15', '30', '5', '15']) h.c.getBars('AAA', tf, { urgent: true })
    expect(reads, 'a press reads no cookie').toBe(3)
    // ...and after the first paint a timeframe named is the ordinary ask again
    expect(ops(h.w, 'ingest').map(shape).slice(4)).toEqual([
      { morning: 'start', ifExpired: undefined, recheck: true, inView: ['15'] },
      { morning: 'start', ifExpired: undefined, recheck: true, inView: ['30'] },
    ])
  },

  // (review of #6720, finding 4) THE TWO HALVES TOGETHER: the page's client over the REAL leader. The early ask alone was
  // answered 'serves'; the first chart's read then sent an unmarked ask, and that one began an ingest on every page load.
  ...Object.fromEntries([
    ['a brand-new device', null, 0, false],
    ['a device whose copy still serves', 0, 0, false],
    ['a device whose copy has expired', 2, 1, true],
  ].map(([what, daysOn, manifests, begins]) => [`start, ${what}: with a chart read before the first paint, ${begins ? 'the early ask begins the ingest at once' : 'NOTHING is asked of the server until the first paint'}`, async (mod) => {
    const fetched = []
    const fetchFn = vi.fn(async (url) => { fetched.push(String(url)); return new Response('nope', { status: 404 }) })
    const disk = new Map()
    if (daysOn != null) {
      // a daily pack as of Wednesday 11-18, taken that day
      const pack = seedPackOf({ AAA: synthBars(350, { seed: 1 }).map((r, i) => ({ ...r, t: Date.UTC(2025, 0, 6) / 1000 + i * 86400 })) }, { build: '20261119T2200Z' })
      const eng = createDeviceEngine({ now: () => Date.UTC(2026, 10, 18, 23, 0), io: memoryIO(disk), fetchFn: async () => new Response(pack) })
      await eng.ingest({ tf: 'D', url: 'u', bytes: pack.length, sha256: createHash('sha256').update(pack).digest('hex'), build: '20261119T2200Z' })
      eng.close()
    }
    const at = Date.UTC(2026, 10, 18 + (daysOn || 0), 15, 0)          // that day, or two days on: past its sessions
    const w = { onmessage: null, onerror: null, posted: [], answers: [], terminate: vi.fn() }
    const core = createWorkerCore({
      tabId: 'T', locks: null, makeChannel: null, makeIO: async () => memoryIO(disk), fetchFn, now: () => at, engineOpts: { now: () => at },
      post: (m) => { w.answers.push(m); queueMicrotask(() => w.onmessage?.({ data: m })) },
    })
    w.postMessage = (m) => { w.posted.push(m); core.onMessage(structuredClone(m)) }
    const paints = []
    const idles = []
    const c = mod.createDeviceClient({
      makeWorker: () => w, afterPaint: (fn) => { paints.push(fn) }, idle: (fn) => { idles.push(fn) }, manifestUrl: () => URL_,
      now: () => at, visible: () => true, onVisibilityChange: () => {}, setIntervalFn: () => 7, clearIntervalFn: () => {},
      firstSeedNow: () => true, morning: () => 'start',
    })
    const flush = async () => { for (let i = 0; i < 40; i++) await new Promise((r) => setTimeout(r, 0)) }
    c.start()
    c.getBars('AAA', '5', { urgent: true })                           // the first chart reads, before it has painted
    await flush()
    const asks = w.posted.filter((m) => m.op === 'ingest')
    const said = asks.map((m) => w.answers.find((a) => a.id === m.id)?.res?.status)
    expect(said, 'what the leader answered the early ask and the first chart read').toEqual(begins ? ['started', 'running'] : ['serves', 'serves'])
    expect(asks.map((m) => m.ifExpired)).toEqual([true, true])
    // (a chart's read of a ticker not held looks for its piece by itself, switch or no switch: not an ingest, not counted)
    expect(fetched.filter((u) => u === URL_), 'the manifest of an ingest, before the first paint').toHaveLength(manifests)
    expect(fetched.filter((u) => u.endsWith('.ffs')), 'a pack, before the first paint').toEqual([])
    // the first chart paints and the page goes idle: the ordinary ask, as on every page load before
    for (const fn of paints.splice(0)) fn()
    for (const fn of idles.splice(0)) fn()
    await flush()
    expect(fetched.filter((u) => u === URL_).length).toBeGreaterThanOrEqual(1)
    c.dispose?.()
    core.close()
  }])),

  'a page left open: the switch is read again at its next re-check ask, and a timeframe named between two asks goes by the last read': async (mod) => {
    let word = null                                                  // the switch is off when the page loads
    const h = harness(mod, { morning: () => word, recheckMs: 1000 })
    h.c.start()
    h.paintThenIdle()
    word = 'order'                                                   // the server turned it on (the next auth answer's cookie)
    h.c.getBars('AAA', '5', { urgent: true })                        // a press between two asks: no read of the jar
    expect(ops(h.w, 'ingest').map(shape)).toEqual([
      { morning: undefined, ifExpired: undefined, recheck: undefined, inView: [] },
      { morning: undefined, ifExpired: undefined, recheck: true, inView: ['5'] },
    ])
    h.clock.t += 60_000                                              // the re-check is due on the next visible beat
    for (const fn of h.env.ticks) fn()
    for (const fn of h.env.idles.splice(0)) fn()
    expect(ops(h.w, 'ingest').map(shape).at(-1)).toEqual({ morning: 'order', ifExpired: undefined, recheck: true, inView: ['5'] })
    h.c.getBars('AAA', '15', { urgent: true })
    expect(ops(h.w, 'ingest').map(shape).at(-1)).toEqual({ morning: 'order', ifExpired: undefined, recheck: true, inView: ['15'] })
    word = null                                                      // ...and took it back
    h.clock.t += 60_000
    for (const fn of h.env.ticks) fn()
    for (const fn of h.env.idles.splice(0)) fn()
    expect('morning' in ops(h.w, 'ingest').at(-1)).toBe(false)
  },

  'a chart that reads an extended-hours copy: the leader is told THAT copy is on screen, apart from the regular names, with the switch on only': async (mod) => {
    for (const word of ['order', 'start']) {
      const h = harness(mod, { morning: () => word })
      h.c.start()
      h.paintThenIdle()
      const before = ops(h.w, 'ingest').length
      h.c.getBars('AAA', 'e5', { urgent: true })       // a chart showing extended hours reads its `e` copy
      h.c.getBars('BBB', 'e5', { urgent: true })       // ...told once
      h.c.getBars('AAA', '15', { urgent: true })       // a regular 15-minute chart beside it
      h.c.getBars('AAA', 'e60', { urgent: true })
      expect(ops(h.w, 'ingest').slice(before).map((m) => [m.inView, m.inViewEth, m.recheck])).toEqual([
        [[], ['5'], true],                             // never among the regular names: the regular 5-minute pack is not what it reads
        [['15'], ['5'], true],
        [[], ['5', '60'], true],
      ])
    }
    const off = harness(mod, { morning: () => null })
    off.c.start()
    off.paintThenIdle()
    const before = ops(off.w, 'ingest').length
    off.c.getBars('AAA', 'e5', { urgent: true })       // off: an `e` read names nothing, as before
    off.c.getBars('AAA', '5', { urgent: true })
    const told = ops(off.w, 'ingest').slice(before)
    expect(told.map((m) => m.inView)).toEqual([['5']])
    expect(told.every((m) => !('inViewEth' in m))).toBe(true)
  },

  // (review of #6720, finding 5) WHAT CAN PAINT: under an extended view a regular 1 / 5 / 15 / 30-minute copy cannot.
  'an extended view, a browser that keeps no extended copies: a regular intraday read names NOTHING on screen, D and a regular 60 do, and every ask says the view': async (mod) => {
    let extended = true
    const h = harness(mod, { morning: () => 'order', extendedView: () => extended, ethPacks: () => false })
    h.c.start()
    h.paintThenIdle()
    for (const tf of ['5', '1', '15', '30']) h.c.getBars('AAA', tf, { urgent: true })   // refused 'ext-hours' when read: not on screen
    h.c.getBars('AAA', 'D', { urgent: true })                                           // paints in either view
    h.c.getBars('AAA', '60', { urgent: true })                                          // a regular-hours 60-minute chart's (the extended one asks the device nothing)
    expect(ops(h.w, 'ingest').map((m) => [m.inView, m.extView])).toEqual([[[], true], [['D'], true], [['60'], true]])
    extended = false                                                                    // the member turns extended hours off
    h.c.getBars('AAA', '5', { urgent: true })
    const last = ops(h.w, 'ingest').at(-1)
    expect([last.inView, 'extView' in last]).toEqual([['5'], false])
  },

  'an extended view, a browser that KEEPS the extended copies: a regular read there is a regular-hours chart, named; off: named as ever and no ask says the view': async (mod) => {
    const keeps = harness(mod, { morning: () => 'order', extendedView: () => true, ethPacks: () => true, ethFirst: () => null })
    keeps.c.start()
    keeps.paintThenIdle()
    keeps.c.getBars('AAA', '15', { urgent: true })
    keeps.c.getBars('AAA', 'e5', { urgent: true })
    expect(ops(keeps.w, 'ingest').map((m) => [m.inView, m.inViewEth, m.extView, m.eth])).toEqual([
      [[], undefined, true, true], [['15'], undefined, true, true], [[], ['5'], true, true]])
    const off = harness(mod, { morning: () => null, extendedView: () => true, ethPacks: () => false })
    off.c.start()
    off.paintThenIdle()
    off.c.getBars('AAA', '5', { urgent: true })
    expect(ops(off.w, 'ingest').map((m) => m.inView)).toEqual([[], ['5']])
    expect(ops(off.w, 'ingest').every((m) => !('extView' in m) && !('inViewEth' in m) && !('morning' in m))).toBe(true)
  },

  'start, but the member picked Off before this page load started the store: no worker, no early ask': async (mod) => {
    const h = harness(mod, { morning: () => 'start', keyNow: () => 'off', onStop: () => {} })
    h.c.start()
    expect(h.w.posted).toEqual([])
  },
}

describe('morning first on the page', () => {
  for (const [name, run] of Object.entries(scenarios)) it(name, () => run(client))
})
