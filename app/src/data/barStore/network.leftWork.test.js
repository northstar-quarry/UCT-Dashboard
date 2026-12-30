// (2026-12-30, lib/leftWork.js; pressSwitch `leftWork`: heap file of a slow PC, 63 loads of a whole history standing still at a pause, 21 of
// them told to stop long before) A LOAD THAT WAS GIVEN UP WAKES AND LETS GO.
// The pause here is the browser's as a slow PC sees it: `scheduler.yield()` that does not come back while the member clicks.
//   N1 (red first) the load stands at its pause; its caller leaves: the pause ends, no row is joined, nothing is built, the key is free
//   N2 (red first) two callers: the first to leave ends nothing; the last does
//   N3 a caller without a signal joined: nobody's leaving ends it
//   N4 a load whose rows have landed and are being built ahead: the building stops
//   N5 left and asked again: a load of its own, and its rows join
//   N6 CONTROL a load that is not left waits for its turn as before, and its rows join
//   N7 CONTROL the switch off: the first caller to leave ends it, and its pause stands
// All prices are synthetic.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createRegistry } from './registry'
import { createNetwork } from './network'
import { keyOf } from './types'
import { __setPressLeftWorkForTests } from '../../components/chart/pressSwitch'
import * as reducer from './reducer'

vi.mock('./reducer', async (orig) => { const m = await orig(); return { ...m, preIngestLocal: vi.fn(m.preIngestLocal) } })

const T0 = Date.UTC(2026, 10, 9, 21, 0)
let hadScheduler
let turns
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(T0)
  turns = []
  reducer.preIngestLocal.mockClear()
  __setPressLeftWorkForTests(true)
  hadScheduler = Object.getOwnPropertyDescriptor(globalThis, 'scheduler')
  Object.defineProperty(globalThis, 'scheduler', { configurable: true, value: { yield: () => new Promise((resolve) => { turns.push(resolve) }) } })
})
afterEach(() => {
  if (hadScheduler) Object.defineProperty(globalThis, 'scheduler', hadScheduler); else delete globalThis.scheduler
  vi.useRealTimers(); __setPressLeftWorkForTests(null)
})

function rows5(days) {
  const out = []
  const d = new Date('2026-11-09T00:00:00Z')
  const dates = []
  while (dates.length < days) { const wd = d.getUTCDay(); if (wd !== 0 && wd !== 6) dates.push(d.getTime()); d.setUTCDate(d.getUTCDate() - 1) }
  for (const day of dates.reverse()) for (let k = 0; k < 78; k++) { const t = day / 1000 + 14.5 * 3600 + k * 300; out.push({ t, o: 100, h: 101, l: 99, c: 100, v: 10 }) }
  return out
}
const LAKE = rows5(20)
const TAIL = LAKE.slice(-3 * 78)
const settle = async () => { for (let i = 0; i < 30; i++) await Promise.resolve() }
/** the member rests: every pause comes back, again and again */
const rest = async () => { for (let i = 0; i < 80; i++) { turns.splice(0).forEach((r) => r()); await vi.advanceTimersByTimeAsync(50); await settle() } }

async function world() {
  const registry = createRegistry({ ctx: () => ({ nowMs: Date.now() }) })
  const request = vi.fn(async () => ({ ticker: 'SIM', tf: '5', bars: TAIL }))
  // the lake as historyLake/source.js reads it: a piece, a pause, and a load given up while it waited is not decoded
  const decoded = []
  const history = {
    prime: () => {},
    olderBars: vi.fn(async (key, beforeT, { yieldTask, signal } = {}) => {
      const w = yieldTask()
      if (w) { await w; if (signal?.aborted) throw signal.reason }
      decoded.push(key)
      return { bars: LAKE }
    }),
  }
  const net = createNetwork({ registry, request, history, isHidden: () => false, onVisible: () => () => {}, lastPress: () => -Infinity, lastInput: () => -Infinity })
  const key = keyOf({ sym: 'SIM', tf: '5' })
  await net.fetchOnce(key)
  await settle()
  expect(registry.peek(key).bars.length, 'NON-VACUITY: the key holds its tail').toBe(TAIL.length)
  const held = () => registry.peek(key).bars.length
  const seed = (signal) => { const r = { over: false }; net.lakeSeed(key, signal ? { signal, own: true } : undefined).then((v) => { r.over = true; r.got = v }); return r }
  return { net, key, held, seed, decoded, history }
}

describe('a load that was given up', () => {
  it('N1 wakes from its pause and lets go', async () => {
    const w = await world()
    const a = new AbortController()
    const load = w.seed(a.signal)
    await vi.advanceTimersByTimeAsync(20000); await settle()
    expect([load.over, turns.length], 'NON-VACUITY: it stands at its pause').toEqual([false, 1])
    a.abort()
    await settle()
    expect(load.over, 'a load nobody wants waits on for its turn').toBe(true)
    expect(w.decoded).toEqual([])
    expect(w.net.lakeLoading(w.key), 'the key is still busy with it').toBe(null)
    await rest()
    expect(w.held()).toBe(TAIL.length)
    expect(w.net.lakePending(w.key), 'a load that was given up settled the key').toBe(true)
  })
  it('N2 two charts asked: only the last to leave ends it', async () => {
    const w = await world()
    const a = new AbortController(), b = new AbortController()
    const load = w.seed(a.signal)
    w.seed(b.signal)
    await settle()
    expect(w.history.olderBars, 'CONTROL: one load for both').toHaveBeenCalledTimes(1)
    a.abort()
    await settle()
    expect(load.over, 'the chart that stays lost its load').toBe(false)
    b.abort()
    await settle()
    expect(load.over).toBe(true)
    // ...and the other way round, with the member resting: the one that stays gets its rows
    const c = new AbortController(), d = new AbortController()
    w.seed(c.signal); w.seed(d.signal)
    await settle()
    c.abort()
    await rest()
    expect(w.held(), 'the rows never came to the chart that stayed').toBe(LAKE.length)
    expect(d.signal.aborted).toBe(false)
  })
  it('N3 a caller without a signal keeps it', async () => {
    const w = await world()
    const a = new AbortController()
    w.seed(a.signal)
    w.seed(null)
    a.abort()
    await rest()
    expect(w.held()).toBe(LAKE.length)
  })
  it('N4 left while its rows are built ahead: the building stops, and nothing is joined', async () => {
    const w = await world()
    const a = new AbortController()
    // the building asks for its turn once and would then go on
    let built = false
    reducer.preIngestLocal.mockImplementationOnce(async (_rows, _cur, turn) => { a.abort(); await turn(); built = true })
    const load = w.seed(a.signal)
    await settle()
    await rest()
    expect(reducer.preIngestLocal, 'NON-VACUITY: the building began').toHaveBeenCalledTimes(1)
    expect(built, 'rows were built for a ticker nobody is on').toBe(false)
    expect([load.over, w.held()]).toEqual([true, TAIL.length])
  })
  it('N5 asked again: a load of its own, whole', async () => {
    const w = await world()
    const a = new AbortController()
    w.seed(a.signal)
    await settle()
    a.abort()
    const b = new AbortController()
    w.seed(b.signal)                                             // in the very task of the leaving
    await rest()
    expect(w.history.olderBars).toHaveBeenCalledTimes(2)
    expect(w.held()).toBe(LAKE.length)
    expect(w.net.lakePending(w.key)).toBe(false)
  })
  it('N6 CONTROL not left: it waits for its turn, and its rows join', async () => {
    const w = await world()
    const load = w.seed(new AbortController().signal)
    await vi.advanceTimersByTimeAsync(20000); await settle()
    expect(load.over).toBe(false)
    await rest()
    expect(w.held()).toBe(LAKE.length)
  })
  it('N7 CONTROL the switch off: as before', async () => {
    __setPressLeftWorkForTests(false)
    const w = await world()
    const a = new AbortController(), b = new AbortController()
    const load = w.seed(a.signal)
    w.seed(b.signal)
    await settle()
    a.abort()
    await settle()
    expect(load.over, 'the pause was left with the switch off').toBe(false)
    await rest()
    expect(load.over).toBe(true)
    expect(w.held(), 'the first to leave did not end it').toBe(TAIL.length)
  })
})
