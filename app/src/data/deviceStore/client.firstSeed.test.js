// @vitest-environment node
// THE PAGE NAMES ITS TIMEFRAMES ON SCREEN (2026-12-04, the first seed: client.js header, workerCore DOWNLOAD_JITTER_MS).
// The ingest ask carries `inView`: the timeframes of the page's urgent reads (a chart on screen, the member's own press)
// that may be first-seeded (D too, since 2026-12-13: client.firstSeedD.test.js). One that turns up after the ask is told once, as a re-check. The per-browser
// override '0' sends no `inView` at all; a client stopped by Off or a kill tells nothing.
import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { createDeviceClient, FIRST_SEED_NOW_KEY } from './client'

const URL_ = 'https://x.test/seed/latest.json'
const ops = (w, op) => w.posted.filter((m) => m.op === op)

function harness(extra = {}) {
  const w = { posted: [], onmessage: null, onerror: null, terminate: vi.fn() }
  w.postMessage = (m) => { w.posted.push(m) }
  const env = { idles: [], ticks: [] }
  const clock = { t: 1_800_000_000_000 }
  const c = createDeviceClient({
    makeWorker: () => w, afterPaint: (fn) => fn(), idle: (fn) => { env.idles.push(fn) },
    manifestUrl: () => URL_, now: () => clock.t, visible: () => true, onVisibilityChange: () => {},
    setIntervalFn: (fn) => { env.ticks.push(fn); return 7 }, clearIntervalFn: () => {},
    firstSeedNow: () => true,
    ...extra,
  })
  const idleNow = () => { for (const fn of env.idles.splice(0)) fn() }
  const tick = () => { for (const fn of env.ticks) fn() }
  return { w, c, env, clock, idleNow, tick }
}

describe('the ingest ask names the timeframes on screen', () => {
  it("the first ask carries the urgent reads' timeframes: never a background read's, never one the device does not serve", () => {
    const h = harness()
    h.c.start()
    h.c.getBars('AAA', '5', { urgent: true })
    h.c.getBars('AAA', '60', { urgent: true })
    h.c.getBars('BBB', '5', { urgent: true })
    h.c.getBars('AAA', 'D', { urgent: true })        // D too (first-seeded only where none is held: workerCore)
    h.c.getBars('AAA', '15')                         // a warm: not on screen
    h.c.getBars('AAA', '60e', { urgent: true })      // not a device timeframe
    h.c.warm(['AAA'], '30')
    expect(ops(h.w, 'ingest')).toHaveLength(0)       // nothing is asked before the first paint's idle
    h.idleNow()
    expect(ops(h.w, 'ingest')).toHaveLength(1)
    expect(ops(h.w, 'ingest')[0]).toMatchObject({ manifestUrl: URL_, inView: ['5', '60', 'D'] })
    expect(ops(h.w, 'ingest')[0].recheck).toBeUndefined()
  })

  it('nothing on screen yet at the ask: an EMPTY list, then ONE re-ask per timeframe when it becomes known', () => {
    const h = harness()
    h.c.start()
    h.c.getBars('AAA', '15')                         // a warm alone
    h.idleNow()
    expect(ops(h.w, 'ingest').map((m) => m.inView)).toEqual([[]])
    h.c.getBars('AAA', '5', { urgent: true })        // the member switches to 5m
    expect(ops(h.w, 'ingest')).toHaveLength(2)
    expect(ops(h.w, 'ingest')[1]).toMatchObject({ manifestUrl: URL_, recheck: true, inView: ['5'] })
    h.c.getBars('BBB', '5', { urgent: true })        // the same timeframe again, any symbol: told once
    h.c.getBars('AAA', '5', { urgent: true })
    h.c.getBars('AAA', '15')                         // a warm tells nothing
    expect(ops(h.w, 'ingest')).toHaveLength(2)
    h.c.getBars('AAA', '15', { urgent: true })
    expect(ops(h.w, 'ingest')).toHaveLength(3)
    expect(ops(h.w, 'ingest')[2]).toMatchObject({ recheck: true, inView: ['15'] })
  })

  it('a timeframe already named in the first ask is not told again; the 30-minute re-check names them all', () => {
    const h = harness()
    h.c.start()
    h.c.getBars('AAA', '5', { urgent: true })
    h.idleNow()
    h.c.getBars('BBB', '5', { urgent: true })
    expect(ops(h.w, 'ingest')).toHaveLength(1)
    h.c.getBars('AAA', '60', { urgent: true })
    expect(ops(h.w, 'ingest')).toHaveLength(2)
    h.clock.t += 31 * 60_000
    h.tick(); h.idleNow()
    expect(ops(h.w, 'ingest')).toHaveLength(3)
    expect(ops(h.w, 'ingest')[2]).toMatchObject({ recheck: true, inView: ['5', '60'] })
  })

  it("the override '0': no ask carries `inView` and nothing is re-asked (the behaviour before the first seed)", () => {
    const h = harness({ firstSeedNow: () => false })
    h.c.start()
    h.c.getBars('AAA', '5', { urgent: true })
    h.idleNow()
    h.c.getBars('AAA', '60', { urgent: true })
    expect(ops(h.w, 'ingest')).toHaveLength(1)
    expect('inView' in ops(h.w, 'ingest')[0]).toBe(false)
    h.clock.t += 31 * 60_000
    h.tick(); h.idleNow()
    expect(ops(h.w, 'ingest')).toHaveLength(2)
    expect('inView' in ops(h.w, 'ingest')[1]).toBe(false)
  })

  it("the default reader: only the exact string '0' under uct.deviceStore.firstSeedNow turns it off; unreadable storage leaves it on", () => {
    expect(FIRST_SEED_NOW_KEY).toBe('uct.deviceStore.firstSeedNow')
    const had = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
    const withStore = (store) => {
      Object.defineProperty(globalThis, 'localStorage', { value: store, configurable: true, writable: true })
      const h = harness({ firstSeedNow: undefined })
      h.c.start()
      h.c.getBars('AAA', '5', { urgent: true })
      h.idleNow()
      return ops(h.w, 'ingest')[0]
    }
    try {
      // (only this key answers: every other read of the client's, the member's Off included, finds nothing stored)
      const only = (v) => ({ getItem: (k) => (k === FIRST_SEED_NOW_KEY ? v : null), setItem() {}, removeItem() {} })
      expect('inView' in withStore(only('0'))).toBe(false)
      for (const v of [null, '1', '', 'off', 'false', '00']) expect(withStore(only(v)).inView).toEqual(['5'])
      expect(withStore({ getItem: (k) => { if (k === FIRST_SEED_NOW_KEY) throw new Error('blocked'); return null }, setItem() {} }).inView).toEqual(['5'])
    } finally {
      if (had) Object.defineProperty(globalThis, 'localStorage', had); else delete globalThis.localStorage
    }
  })

  it("the member's Off: never started, so nothing is asked or told", () => {
    const h = harness({ keyNow: () => 'off', onStop: () => {} })
    h.c.start()
    h.c.getBars('AAA', '5', { urgent: true })
    h.idleNow()
    h.c.getBars('AAA', '60', { urgent: true })
    expect(h.w.posted).toEqual([])
  })

  it('a kill that reached the page: a timeframe that turns up afterwards is told to nobody', () => {
    let killed = false
    const h = harness({ killed: () => killed })
    h.c.start()
    h.idleNow()
    expect(ops(h.w, 'ingest')).toHaveLength(1)
    killed = true
    h.tick()                                          // the visible beat reads the kill: shutdown
    h.c.getBars('AAA', '5', { urgent: true })
    expect(ops(h.w, 'ingest')).toHaveLength(1)
  })
})

describe('the comments that describe the jitter stay true', () => {
  const strip = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1')
  const read = (name) => readFileSync(new URL(name, import.meta.url), 'utf8')
  it('the worker entry still passes the jitter, and the core gives `inView` to the ingest and forwards it across tabs', () => {
    expect(strip(read('./deviceStore.worker.js'))).toMatch(/jitterMs:\s*DOWNLOAD_JITTER_MS/)
    const core = strip(read('./workerCore.js'))
    // (2026-12-29) ...and the ask's `morning` after them (MORNING FIRST): one more argument, the six before it as they were
    expect(core).toMatch(/_kickIngest\(req\.manifestUrl, req\.recheck === true, req\.inView, req\.ext !== false, req\.eth === true, req\.expiredD !== false, _morningOf\(req\)\)/)
    expect(core).toMatch(/msg\.expiredD === false \? \{ expiredD: false \}/)
    expect(core).toMatch(/inView: msg\.inView/)
  })
})
