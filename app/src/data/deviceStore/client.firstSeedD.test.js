// @vitest-environment node
// ⭐ THE PAGE NAMES D ON SCREEN, AND A W / M CHART NAMES IT TOO (2026-12-13; tfs.FIRST_SEED_D, client.js FIRST_SEED_D_KEY).
// A W / M pack answers only beside the D copy of its build (resample.composeServed: 'no-daily' without it), so a new device
// with a W or M chart on screen needs D first-seeded as much as one with a D chart. The leader downloads it only where NO
// generation of D is held (workerCore). `localStorage['uct.deviceStore.firstSeedD'] = '0'` names D for neither, as before.
import { describe, it, expect, vi } from 'vitest'
import { createDeviceClient, FIRST_SEED_D_KEY, EXPIRED_D_NOW_KEY } from './client'

const URL_ = 'https://x.test/seed/latest.json'
const ops = (w, op) => w.posted.filter((m) => m.op === op)

function harness(extra = {}) {
  const w = { posted: [], onmessage: null, onerror: null, terminate: vi.fn() }
  w.postMessage = (m) => { w.posted.push(m) }
  const env = { idles: [] }
  const c = createDeviceClient({
    makeWorker: () => w, afterPaint: (fn) => fn(), idle: (fn) => { env.idles.push(fn) },
    manifestUrl: () => URL_, now: () => 1_800_000_000_000, visible: () => true, onVisibilityChange: () => {},
    setIntervalFn: () => 7, clearIntervalFn: () => {},
    firstSeedNow: () => true, firstSeedD: () => true,
    ...extra,
  })
  const idleNow = () => { for (const fn of env.idles.splice(0)) fn() }
  return { w, c, idleNow }
}

describe('D on screen is named to the leader', () => {
  it("a D chart's urgent read names D in the first ask; a warm of D names nothing", () => {
    const h = harness()
    h.c.start()
    h.c.getBars('AAA', 'D')                          // a warm: not on screen
    h.c.getBars('AAA', '5', { urgent: true })
    expect(ops(h.w, 'ingest')).toHaveLength(0)
    h.c.getBars('AAA', 'D', { urgent: true })
    h.idleNow()
    expect(ops(h.w, 'ingest')[0].inView).toEqual(['5', 'D'])
  })

  it('a W chart names W AND D; an M chart after it names M only (D once per page load)', () => {
    const h = harness()
    h.c.start()
    h.idleNow()
    expect(ops(h.w, 'ingest').map((m) => m.inView)).toEqual([[]])
    h.c.getBars('AAA', 'W', { urgent: true })
    expect(ops(h.w, 'ingest').slice(1).map((m) => m.inView)).toEqual([['D'], ['W']])
    h.c.getBars('AAA', 'M', { urgent: true })
    h.c.getBars('BBB', 'D', { urgent: true })
    expect(ops(h.w, 'ingest').slice(1).map((m) => m.inView)).toEqual([['D'], ['W'], ['M']])
    for (const m of ops(h.w, 'ingest').slice(1)) expect(m).toMatchObject({ recheck: true, manifestUrl: URL_ })
  })

  it("the override '0' under uct.deviceStore.firstSeedD: D is named for neither D nor W / M; W / M themselves still are", () => {
    expect(FIRST_SEED_D_KEY).toBe('uct.deviceStore.firstSeedD')
    const h = harness({ firstSeedD: () => false })
    h.c.start()
    h.c.getBars('AAA', 'D', { urgent: true })
    h.c.getBars('AAA', 'W', { urgent: true })
    h.idleNow()
    expect(ops(h.w, 'ingest')[0].inView).toEqual(['W'])
    h.c.getBars('AAA', 'M', { urgent: true })
    expect(ops(h.w, 'ingest').slice(1).map((m) => m.inView)).toEqual([['M']])
  })

  it("the default reader: only the exact string '0' turns it off; no key or unreadable storage leaves it on", () => {
    const had = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
    const firstAsk = (store) => {
      Object.defineProperty(globalThis, 'localStorage', { value: store, configurable: true, writable: true })
      const h = harness({ firstSeedD: undefined })
      h.c.start()
      h.c.getBars('AAA', 'D', { urgent: true })
      h.idleNow()
      return ops(h.w, 'ingest')[0].inView
    }
    try {
      const only = (v) => ({ getItem: (k) => (k === FIRST_SEED_D_KEY ? v : null), setItem() {}, removeItem() {} })
      expect(firstAsk(only('0'))).toEqual([])
      for (const v of [null, '1', '', 'off']) expect(firstAsk(only(v))).toEqual(['D'])
      expect(firstAsk({ getItem: (k) => { if (k === FIRST_SEED_D_KEY) throw new Error('blocked'); return null }, setItem() {} })).toEqual(['D'])
    } finally {
      if (had) Object.defineProperty(globalThis, 'localStorage', had); else delete globalThis.localStorage
    }
  })

  it("the page's first-seed override '0' (uct.deviceStore.firstSeedNow) still sends no `inView` at all", () => {
    const h = harness({ firstSeedNow: () => false })
    h.c.start()
    h.c.getBars('AAA', 'W', { urgent: true })
    h.idleNow()
    h.c.getBars('AAA', 'D', { urgent: true })
    expect(ops(h.w, 'ingest')).toHaveLength(1)
    expect('inView' in ops(h.w, 'ingest')[0]).toBe(false)
  })
})

describe("the expired-D switch (EXPIRED_D_NOW_KEY, workerCore THE FOURTH exception)", () => {
  it("on (no key, the default): the ingest asks carry nothing; '0': every ingest ask says expiredD: false", () => {
    expect(EXPIRED_D_NOW_KEY).toBe('uct.deviceStore.expiredDNow')
    const on = harness()
    on.c.start()
    on.idleNow()
    on.c.getBars('AAA', 'D', { urgent: true })
    for (const m of ops(on.w, 'ingest')) expect(m).not.toHaveProperty('expiredD')
    const off = harness({ expiredDNow: () => false })
    off.c.start()
    off.idleNow()
    off.c.getBars('AAA', 'D', { urgent: true })
    expect(ops(off.w, 'ingest').length).toBeGreaterThanOrEqual(2)
    for (const m of ops(off.w, 'ingest')) expect(m.expiredD).toBe(false)
  })
})
