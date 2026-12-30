// (2026-12-30, lib/leftWork.js; pressSwitch `leftWork`: heap file of a slow PC, 117 saves and 55 reads of saved histories standing
// still for tickers up to 39 clicks back) THE STORE'S SAVES AND SAVED-HISTORY READS DO NOT PILE UP.
//   V1 (red first) twelve tickers answered while the device's writes stand still: two write, the others wait; the memory copy of every one
//      is there at once
//   V2 CONTROL the switch off: twelve writes begun, as before
//   V3 what waits is written when its turn comes, whole: the same rows, options and long-history segment as with the switch off
//   V5 the page going away writes everything that waits
//   V6 a hidden page's save does not wait
//   V7 the page's account names the line
//   H1 (red first) a ticker left: the read of its saved history ends after two looks, and the tail is applied alone
//   H2 a chart on it: never ended, and the history lands
//   H3 a list holds it (a pin more than the reads' own): never ended; H3b two reads that only pin themselves are not a holder
//   H4 left and come back before the second look: not ended
//   H5 CONTROL the switch off: the read is asked without a signal and never ended
// All prices are synthetic.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createRegistry } from './registry'
import { createPersist, DEEP_READ_LOOK_MS } from './persist'
import { TAIL_ENTRY_MAX_BARS } from '../../utils/historyPrepend'
import { SAVE_RUN_MAX } from './saveLine'
import { keyOf, ACTION } from './types'
import { etUnix } from './__fixtures__/seededSeries'
import { isHolidayISO } from '../../utils/marketSession'
import { memClear } from '../../utils/barsMemCache'
import { __setPressLeftWorkForTests } from '../../components/chart/pressSwitch'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

function sessions(days) {
  const dates = []
  for (let d = new Date(Date.UTC(2026, 10, 10)); dates.length < days; d = new Date(d.getTime() - 86400000)) {
    if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6 && !isHolidayISO(d.toISOString().slice(0, 10))) dates.unshift(d.toISOString().slice(0, 10))
  }
  const out = []
  for (const iso of dates) for (let m = 570; m < 960; m += 5) { const i = out.length; const c = 50 + (i % 37) * 0.01; out.push({ t: etUnix(iso, m), o: c, h: c + 0.05, l: c - 0.05, c, v: 100 + i }) }
  return out
}
const NOW = Date.UTC(2026, 10, 10, 23, 0)                    // Tue 18:00 ET
const ROWS = sessions(4)
const DEEP = sessions(45)                                     // deeper than the capped tail record
const SYMS = ['AAA', 'BBB', 'CCC', 'DDD', 'EEE', 'FFF', 'GGG', 'HHH', 'III', 'JJJ', 'KKK', 'LLL']
const k5 = (sym) => keyOf({ sym, tf: '5' })
const settle = async () => { for (let i = 0; i < 60; i++) await Promise.resolve() }

let hadScheduler
beforeEach(() => {
  memClear(); vi.useFakeTimers(); vi.setSystemTime(NOW); __setPressLeftWorkForTests(true)
  // (rows are built and encoded in tasks of their own: here a turn is a microtask; what stands still is the database, below)
  hadScheduler = Object.getOwnPropertyDescriptor(globalThis, 'scheduler')
  Object.defineProperty(globalThis, 'scheduler', { configurable: true, value: { yield: () => Promise.resolve() } })
})
afterEach(() => {
  if (hadScheduler) Object.defineProperty(globalThis, 'scheduler', hadScheduler); else delete globalThis.scheduler
  vi.unstubAllGlobals(); vi.useRealTimers(); __setPressLeftWorkForTests(null) })

function rig({ onScreen = () => false, stuck = true } = {}) {
  const registry = createRegistry({ ctx: () => ({ nowMs: Date.now() }) })
  const writes = []                                           // { sym, rows, opts, end() }
  const reads = []                                            // { sym, signal, land() }
  const io = {
    memPeekEntry: vi.fn(() => null),
    memPutMonotonic: vi.fn(() => {}),
    idbGet: vi.fn(async (sym, tf) => (reads.tail ? { bars: reads.tail, savedAt: NOW - 1000, tf } : null)),
    idbGetHistoryEntry: vi.fn((sym, tf, opts) => new Promise((resolve) => {
      const r = { sym, given: opts !== undefined, signal: opts?.signal ?? null, land: (bars) => resolve(bars ? { bars, meta: null } : null) }
      r.signal?.addEventListener('abort', () => resolve(null))
      reads.push(r)
    })),
    idbPutMonotonic: vi.fn((sym, tf, rows, opts) => new Promise((resolve) => { const w = { sym, rows, opts, end: () => resolve(null) }; writes.push(w); if (!stuck) w.end() })),
    idbPutHistory: vi.fn(async (sym, tf, seg) => [seg[0], seg[seg.length - 1]]),
  }
  const persist = createPersist({ registry, io, device: null, idle: (fn) => { fn() }, lastInput: () => -Infinity, onScreen })
  /** the store answers `sym` and saves it once (a warmed row's save) */
  const answer = (sym, bars = ROWS) => {
    registry.dispatch(k5(sym), { type: ACTION.REST_FULL, key: k5(sym), payload: { ticker: sym, tf: '5', bars } })
    persist.writeOnce(k5(sym))
  }
  return { registry, io, persist, writes, reads, answer }
}
/** the gate lets one save go at a time and gives up on it after 2 s: enough time for every one to have had its turn */
const manySeconds = async () => { for (let i = 0; i < 40; i++) { await vi.advanceTimersByTimeAsync(1000); await settle() } }

describe('the saves', () => {
  it('V1 V3 two at a time, the rest wait for their turn and land whole', async () => {
    const r = rig()
    for (const s of SYMS) r.answer(s)
    await manySeconds()
    expect(r.io.memPutMonotonic, 'the memory copy waits for nothing in the line').toHaveBeenCalledTimes(SYMS.length)
    expect(r.writes.map((w) => w.sym), 'saves pile up while the device stands still').toEqual(SYMS.slice(0, SAVE_RUN_MAX))
    expect(r.persist.saveLine()).toMatchObject({ running: SAVE_RUN_MAX, waiting: SYMS.length - SAVE_RUN_MAX, letGo: 0 })
    for (let i = 0; i < SYMS.length; i++) { r.writes[i].end(); await manySeconds() }
    expect(r.writes.map((w) => w.sym).sort()).toEqual(SYMS)
    expect(r.persist.saveLine()).toMatchObject({ running: 0, waiting: 0, rows: 0, saved: SYMS.length })
    for (const w of r.writes) expect(w.rows.length).toBe(ROWS.length)
  })
  it('V2 CONTROL the switch off: every save begins', async () => {
    __setPressLeftWorkForTests(false)
    const r = rig()
    for (const s of SYMS) r.answer(s)
    await manySeconds()
    expect(r.writes.map((w) => w.sym)).toEqual(SYMS)
    expect(r.persist.saveLine()).toMatchObject({ waited: 0, waiting: 0, saved: 0 })
  })
  it('V3b a long series waits and lands with its long-history segment, the same as with the switch off', async () => {
    const got = []
    for (const on of [true, false]) {
      __setPressLeftWorkForTests(on)
      vi.setSystemTime(NOW)                                    // (the options carry the time of the answer)
      const r = rig()
      r.answer('AAA'); r.answer('BBB'); r.answer('CCC', DEEP)
      await manySeconds()
      expect(r.writes.length, 'NON-VACUITY: on, the long one waits').toBe(on ? 2 : 3)
      for (let i = 0; i < 3; i++) { r.writes[i].end(); await manySeconds() }
      const w = r.writes.find((x) => x.sym === 'CCC')
      expect(r.io.idbPutHistory).toHaveBeenCalledTimes(1)
      got.push({ rows: w.rows, opts: w.opts, hist: r.io.idbPutHistory.mock.calls[0] })
    }
    expect(DEEP.length).toBeGreaterThan(TAIL_ENTRY_MAX_BARS)
    expect(got[0].hist[3].meta, 'NON-VACUITY: the segment is stamped').toBeTruthy()
    expect(got[0]).toEqual(got[1])
  })
  it('V5 the page going away writes everything that waits', async () => {
    const r = rig()
    for (const s of SYMS) r.answer(s)
    await manySeconds()
    expect(r.writes.length).toBe(SAVE_RUN_MAX)
    let over = false
    r.persist.flush().then(() => { over = true })
    await settle()
    expect(r.writes.map((w) => w.sym), 'a save was lost with the page').toEqual(SYMS)
    expect(over, 'said done before it was').toBe(false)
    r.writes.forEach((w) => w.end())
    await settle()
    expect(over).toBe(true)
  })
  it('V6 a hidden page\'s save does not wait', async () => {
    const r = rig()
    for (const s of SYMS.slice(0, 4)) r.answer(s)
    await manySeconds()
    expect(r.writes.length).toBe(2)
    vi.stubGlobal('document', { hidden: true, visibilityState: 'hidden', addEventListener() {}, removeEventListener() {} })
    r.answer('ZZZ')
    await settle()
    expect(r.writes.map((w) => w.sym)).toContain('ZZZ')
  })
  it('V7 the page\'s account names the line', async () => {
    const { barsHeld } = await import('../../lib/barBudget')
    const r = rig()
    for (const s of SYMS) r.answer(s)
    await manySeconds()
    const l = barsHeld().byCache.saveLine
    expect(l).toMatchObject({ entries: SYMS.length - SAVE_RUN_MAX, bars: (SYMS.length - SAVE_RUN_MAX) * ROWS.length, letGo: 0 })
  })
})

describe('the reads of a saved long history', () => {
  const looks = async (n) => { await vi.advanceTimersByTimeAsync(DEEP_READ_LOOK_MS * n + 5); await settle() }
  it('H1 left: it ends after two looks, and the tail stands alone', async () => {
    const on = new Set([k5('AAA')])
    const r = rig({ onScreen: (k) => on.has(k) })
    r.reads.tail = ROWS
    let over = false
    r.persist.hydrate(k5('AAA'), { urgent: true }).then(() => { over = true })
    await settle()
    expect(r.reads.length).toBe(1)
    await looks(5)
    expect(r.reads[0].signal.aborted, 'H2: ended under a chart that shows it').toBe(false)
    on.clear()
    await looks(1)
    expect(r.reads[0].signal.aborted, 'ended at the first look').toBe(false)
    expect(over).toBe(false)
    await looks(1)
    expect(r.reads[0].signal.aborted, 'the read of a ticker left still stands').toBe(true)
    expect(over).toBe(true)
    expect(r.registry.peek(k5('AAA')).bars.length, 'the tail was lost with the history').toBe(ROWS.length)
    expect(vi.getTimerCount(), 'a look goes on after the read ended').toBe(0)
  })
  it('H2 a chart on it: the history lands however late', async () => {
    const r = rig({ onScreen: () => true })
    r.reads.tail = DEEP.slice(-ROWS.length)
    r.persist.hydrate(k5('AAA'), { urgent: true })
    await looks(20)
    expect(r.reads[0].signal.aborted).toBe(false)
    r.reads[0].land(DEEP)
    await looks(3)
    expect(r.registry.peek(k5('AAA')).bars.length).toBe(DEEP.length)
    expect(vi.getTimerCount()).toBe(0)
  })
  it('H3 a list holds it: not ended; H3b the reads\' own pins are no holder', async () => {
    const r = rig()
    // (prefetch `_hydrate`: a pin for the time of the read)
    r.registry.acquire(k5('AAA')); r.persist.hydrate(k5('AAA'))
    r.registry.acquire(k5('AAA'))                              // the list's rows ahead
    r.registry.acquire(k5('BBB')); r.persist.hydrate(k5('BBB'))
    r.registry.acquire(k5('BBB')); r.persist.hydrate(k5('BBB'))
    await settle()
    const of = (s) => r.reads.filter((x) => x.sym === s)
    expect([of('AAA').length, of('BBB').length]).toEqual([1, 2])
    await looks(4)
    expect(of('AAA')[0].signal.aborted, 'a row ahead lost its history').toBe(false)
    expect(of('BBB').map((x) => x.signal.aborted), 'two reads of a ticker left keep each other').toEqual([true, true])
    r.registry.release(k5('AAA'))                              // the list has moved on
    await looks(2)
    expect(of('AAA')[0].signal.aborted).toBe(true)
  })
  it('H4 back before the second look: not ended', async () => {
    const on = new Set([k5('AAA')])
    const r = rig({ onScreen: (k) => on.has(k) })
    r.persist.hydrate(k5('AAA'), { urgent: true })
    await settle()
    on.clear()
    await looks(1)
    on.add(k5('AAA'))
    await looks(1)
    on.clear()
    await looks(1)
    expect(r.reads[0].signal.aborted, 'two looks apart were counted as one').toBe(false)
    await looks(1)
    expect(r.reads[0].signal.aborted).toBe(true)
  })
  it('H5 CONTROL the switch off: no signal, never ended', async () => {
    __setPressLeftWorkForTests(false)
    const r = rig()
    let over = false
    r.persist.hydrate(k5('AAA')).then(() => { over = true })
    await looks(20)
    expect(r.reads[0].given, 'the read was asked another way').toBe(false)
    expect(over).toBe(false)
  })
})
