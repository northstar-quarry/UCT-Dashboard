// @vitest-environment node
/**
 * THE PAGE'S SIDE OF THE DERIVE WORKER (2026-12-01, A1a), against the real worker host behind a fake Worker.
 *   C1 the switch is OFF by default: on only with localStorage `uct.deriveWorker` = '1', never under the chart-speed kill
 *   C2 off: a frame is derived inline (the same frame), no worker is ever made; filed: peekFrame answers it, a second
 *      request is a cache hit; two requests in flight share one job
 *   C3 on: once the worker is ready the frame comes from it (the same frame) and is filed
 *   C4 `prevBars` held by the worker: a delta is sent, not the whole columns; the frame is the same
 *   C5 a worker that lost the columns (missing-cols) is sent them again, once, and answers
 *   C6 noteInput gives up every BACKGROUND request asked before it (resolves null); an urgent one is answered
 *   C7 the ready cache is bounded by rows, least recently used first; registered with barBudget as `frames`
 *   C8 a recipe deriveCore does not derive (Heikin-Ashi) resolves null at once
 *   C9 a worker that errors: requests are answered inline
 */
import { describe, it, expect, afterEach, vi } from 'vitest'
import { createDeriveClient, deriveWorkerOn, __setDeriveWorkerForTests, DERIVE_WORKER_KEY } from './deriveClient'
import { createDeriveHost } from './derive.worker'
import { deriveFrame } from './deriveCore'
import { barsToColumns } from './columns'
import { materialize } from './materialize'
import { __resetChartSpeedForTests } from '../../lib/chartSpeed'
import { barsHeld } from '../../lib/barBudget'

const row = (i) => Object.freeze({ t: 1_700_000_000 + i * 60, o: 100 + (i % 7), h: 104 + (i % 5), l: 97 - (i % 3), c: 100 + (i % 11) / 2, v: 1000 + ((i * 7919) % 5000) })
const barsOf = (n, a = 0) => Object.freeze(Array.from({ length: n }, (_, k) => row(a + k)))
const R = (over = {}) => ({
  base: null, session: null, time: { kind: 'chart', tz: 'America/New_York' }, heikinAshi: false,
  ohlc: { on: true, sunrise: false }, close: { on: true, p: { plain: false, mode: 'netchange', up: '#0f0', down: '#f00' } },
  hvc: { on: true }, vx: { on: true, entryDate: null, exitDate: null },
  vol: { on: true, p: { blank: false, upC: '#1a1', downC: '#a11', netChange: true, dwm: false, liveVol: NaN, bold: false } },
  volMa: { on: true, period: 20 }, ...over,
})
const same = (frame, bars, r) => expect(materialize(frame)).toEqual(materialize(deriveFrame(barsToColumns(bars), r)))
const tick = () => new Promise((res) => setTimeout(res, 0))

// a Worker whose other end is the real host; messages cross asynchronously, as they do
class HostWorker {
  constructor(o = {}) {
    HostWorker.all.push(this)
    this.sent = []
    this.host = createDeriveHost({
      post: (msg) => setTimeout(() => this.onmessage?.({ data: msg }), 0),
      schedule: (fn) => setTimeout(fn, 0),
      ...o,
    })
    setTimeout(() => this.onmessage?.({ data: { ready: true } }), 0)
  }
  postMessage(m) { this.sent.push(m); setTimeout(() => this.host.onMessage(m), 0) }
  terminate() { this.terminated = true }
}
HostWorker.all = []
const frames = (w) => w.sent.filter((m) => m.op === 'frame')

function client(o = {}) {
  HostWorker.all = []
  return createDeriveClient({ makeWorker: () => new HostWorker(o.host), enabled: () => o.on ?? true, register: false, ...o.client })
}
async function readyClient(o) {
  const dc = client(o)
  await dc.requestFrame(barsOf(30, 900_000), R())   // inline, starts the worker
  await tick(); await tick()
  expect(dc.lane.isReady()).toBe(true)
  return dc
}

afterEach(() => { __setDeriveWorkerForTests(null); __resetChartSpeedForTests(); delete globalThis.localStorage; delete globalThis.document })

describe('C1 the switch', () => {
  it('off by default, on with uct.deriveWorker = 1, off under the chart-speed kill', () => {
    expect(deriveWorkerOn()).toBe(false)
    const store = new Map()
    globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null) }
    __setDeriveWorkerForTests(null)
    expect(deriveWorkerOn()).toBe(false)
    store.set(DERIVE_WORKER_KEY, '1')
    __setDeriveWorkerForTests(null)
    expect(deriveWorkerOn()).toBe(true)
    globalThis.document = { cookie: 'uct_chart_speed=0' }
    __resetChartSpeedForTests(); __setDeriveWorkerForTests(null)
    expect(deriveWorkerOn()).toBe(false)
  })
  it('a build whose default is on (VITE_DERIVE_WORKER=1): on unless the key says 0; never under the kill', () => {
    vi.stubEnv('VITE_DERIVE_WORKER', '1')
    try {
      const store = new Map()
      globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null) }
      __setDeriveWorkerForTests(null)
      expect(deriveWorkerOn()).toBe(true)
      store.set(DERIVE_WORKER_KEY, '0'); __setDeriveWorkerForTests(null)
      expect(deriveWorkerOn()).toBe(false)
      store.delete(DERIVE_WORKER_KEY)
      globalThis.document = { cookie: 'uct_chart_speed=0' }
      __resetChartSpeedForTests(); __setDeriveWorkerForTests(null)
      expect(deriveWorkerOn()).toBe(false)
    } finally { vi.unstubAllEnvs() }
  })
})

describe('C2 off', () => {
  it('inline, no worker; filed; one job for two requests in flight', async () => {
    const dc = client({ on: false })
    const bars = barsOf(1200)
    const p1 = dc.requestFrame(bars, R())
    const p2 = dc.requestFrame(bars, R())
    expect(p2).toBe(p1)
    const f = await p1
    same(f, bars, R())
    expect(HostWorker.all.length).toBe(0)
    expect(dc.peekFrame(bars, R())).toBe(f)
    expect(dc.peekFrame(bars, R({ ohlc: { on: true, sunrise: true } }))).toBe(null)
    expect(await dc.requestFrame(bars, R())).toBe(f)
    expect(dc.stats().hit).toBe(1)
    expect(dc.stats().inline).toBe(1)
  })
})

describe('C3 on', () => {
  it('the frame comes from the worker once it is ready, and is filed', async () => {
    const dc = await readyClient()
    const bars = barsOf(2500)
    const f = await dc.requestFrame(bars, R(), { urgent: true })
    same(f, bars, R())
    expect(frames(HostWorker.all[0]).length).toBe(1)
    expect(dc.stats().inline).toBe(1)        // only the boot request
    expect(dc.peekFrame(bars, R())).toBe(f)
  })
})

describe('C4 deltas', () => {
  it('prevBars held by the worker: a delta is sent; the same frame', async () => {
    const dc = await readyClient()
    const a = barsOf(3000)
    await dc.requestFrame(a, R(), { urgent: true })
    const b = Object.freeze(a.concat([row(3000), row(3001)]))
    const f = await dc.requestFrame(b, R(), { urgent: true, prevBars: a })
    same(f, b, R())
    const last = frames(HostWorker.all[0]).at(-1)
    expect(last.cols).toBeUndefined()
    expect(last.delta.from).toBe(3000)
    expect(last.delta.cols.n).toBe(2)
    expect(dc.stats().delta).toBe(1)
  })
})

describe('C5 missing columns', () => {
  it('are sent again, once', async () => {
    const dc = await readyClient({ host: { colsKept: 1 } })
    const a = barsOf(500), b = barsOf(500, 10_000)
    await dc.requestFrame(a, R(), { urgent: true })
    await dc.requestFrame(b, R(), { urgent: true })         // evicts a's columns in the worker
    const f = await dc.requestFrame(a, R({ volMa: { on: true, period: 5 } }), { urgent: true })
    same(f, a, R({ volMa: { on: true, period: 5 } }))
    expect(dc.stats().resent).toBe(1)
  })
})

describe('C6 noteInput', () => {
  it('gives up background requests asked before it; an urgent one is answered', async () => {
    const dc = await readyClient()
    const bg1 = dc.requestFrame(barsOf(5000), R())
    const bg2 = dc.requestFrame(barsOf(5000, 50_000), R())
    const urg = dc.requestFrame(barsOf(800, 90_000), R(), { urgent: true })
    dc.noteInput()
    expect(await bg1).toBe(null)
    expect(await bg2).toBe(null)
    expect((await urg).n).toBe(800)
    expect(dc.stats().aborted).toBe(2)
    // asked after the press: answered
    const later = await dc.requestFrame(barsOf(300, 70_000), R())
    expect(later.n).toBe(300)
  })
})

describe('C7 the ready cache', () => {
  it('is bounded by rows, least recently used first', async () => {
    const dc = client({ on: false, client: { budgetRows: 1500 } })
    const a = barsOf(600), b = barsOf(600, 5000), c = barsOf(600, 9000)
    await dc.requestFrame(a, R()); await dc.requestFrame(b, R())
    dc.peekFrame(a, R())                      // a is now the most recent
    await dc.requestFrame(c, R())
    expect(dc.peekFrame(b, R())).toBe(null)
    expect(dc.peekFrame(a, R())).not.toBe(null)
    expect(dc.peekFrame(c, R())).not.toBe(null)
    expect(dc.stats().rows).toBe(1200)
  })
  it('is registered with barBudget as `frames`', async () => {
    const dc = createDeriveClient({ makeWorker: null, enabled: () => false })
    await dc.requestFrame(barsOf(700), R())
    const held = barsHeld().byCache.frames
    expect(held.bars).toBe(700)
    expect(held.bytes).toBe(700 * 64)
  })
})

describe('C8 unsupported recipes', () => {
  it('resolve null at once', async () => {
    const dc = client({ on: false })
    expect(await dc.requestFrame(barsOf(10), R({ heikinAshi: true }))).toBe(null)
    expect(await dc.requestFrame(null, R())).toBe(null)
  })
})

describe('C9 a worker that errors', () => {
  it('requests are answered inline', async () => {
    const dc = await readyClient()
    HostWorker.all[0].onerror({ preventDefault() {} })
    const bars = barsOf(400)
    const f = await dc.requestFrame(bars, R(), { urgent: true })
    same(f, bars, R())
    expect(dc.lane.isDead()).toBe(true)
  })
})
