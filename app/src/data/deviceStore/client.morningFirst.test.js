// @vitest-environment node
// MORNING FIRST ON THE PAGE (2026-12-29; morningFirst.js, client.js start(), workerCore.js header). The switch is a
// cookie the server writes; the page reads it at each full ingest ask and tells the leader with every ask (`morning`). At 'start' it
// also asks once when its worker starts, before the first chart paint, marked `ifExpired`: the leader begins an ingest
// for that ask only when a held copy no longer serves. Off (the state at merge): not one message changes.
// Each scenario takes the module under test, so one run can also be made on a changed copy.
import { describe, it, expect, vi } from 'vitest'
import * as client from './client'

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
    expect(ops(h.w, 'ingest').map(shape)[1]).toEqual({ morning: 'start', ifExpired: undefined, recheck: true, inView: ['5'] })
    h.c.start()                                      // a second start of the same page load asks nothing more
    expect(ops(h.w, 'ingest')).toHaveLength(2)
    h.paintThenIdle()
    expect(ops(h.w, 'ingest').map(shape)[2]).toEqual({ morning: 'start', ifExpired: undefined, recheck: undefined, inView: ['5'] })
    expect(ops(h.w, 'ingest')).toHaveLength(3)
    expect(reads, 'read at the start and at each full ask (the early one, the one after the paint): never at a press').toBe(3)
    for (const tf of ['15', '30', '5', '15']) h.c.getBars('AAA', tf, { urgent: true })
    expect(reads, 'a press reads no cookie').toBe(3)
  },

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

  'start, but the member picked Off before this page load started the store: no worker, no early ask': async (mod) => {
    const h = harness(mod, { morning: () => 'start', keyNow: () => 'off', onStop: () => {} })
    h.c.start()
    expect(h.w.posted).toEqual([])
  },
}

describe('morning first on the page', () => {
  for (const [name, run] of Object.entries(scenarios)) it(name, () => run(client))
})
