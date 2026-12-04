// ⛔⛔ (2026-12-02, key-task census of the owner board: the lake decoder's reply task, data/historyLake/decoder.js `onmessage`,
// ran 324 ms inside a timeframe press; 91 such tasks over 50 ms in four sweeps, 3.1 s in all)
// A BACKGROUND LAKE JOIN IS A TASK OF ITS OWN, IN INPUT-QUIET TIME.
// The decode itself is in a worker. What ran in its reply task was everything after the last piece: the columns joined,
// the rows built, the reducer run and every subscribed chart re-rendered, as one chain of promise reactions, wherever
// the reply landed (between a key and its frame included).
// The rule (network.lakeSeed): a load nothing waits on leaves the task its rows arrived in, and dispatches only once the
// page has had no press and no text input for TYPED_JOIN_QUIET_MS (held TYPED_JOIN_HOLD_MAX_MS at most). One dispatch,
// never a half-joined series. A load a paint waits on never waits.
//   Q1 (red first) the rows arrive: nothing is dispatched in that task; the next task dispatches them
//   Q2 (red first) the member pressed 50 ms ago: the join waits out the quiet time, then lands
//   Q2b (red first) text typed 50 ms ago, no press: the same wait
//   Q3 an AWAITED load joins in the task its rows arrived in, however recent the press
//   Q4 (red first) a caller that starts WAITING on a load held by the quiet time ends the wait at once
//   Q5 (red first) the member keeps pressing: the join lands at the bound, not never
//   Q6 CONTROL: the rows are dispatched ONCE, all of them
// All prices are synthetic.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createRegistry } from './registry'
import { createNetwork, TYPED_JOIN_QUIET_MS, TYPED_JOIN_HOLD_MAX_MS } from './network'
import { keyOf, ACTION } from './types'

const T0 = Date.UTC(2026, 10, 9, 21, 0)
let hadScheduler
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(T0)
  // the lake's `nextTask` on the fake clock (scheduler.yield where the browser has it): a later TASK, never a microtask
  hadScheduler = Object.getOwnPropertyDescriptor(globalThis, 'scheduler')
  Object.defineProperty(globalThis, 'scheduler', { configurable: true, value: { yield: () => new Promise((resolve) => setTimeout(resolve, 0)) } })
})
afterEach(() => {
  if (hadScheduler) Object.defineProperty(globalThis, 'scheduler', hadScheduler); else delete globalThis.scheduler
  vi.useRealTimers()
})

// 5-minute regular-session rows on the weekdays of the `days` days ending 2026-11-09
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

async function world() {
  const clock = { press: -Infinity, input: -Infinity }
  const registry = createRegistry({ ctx: () => ({ nowMs: Date.now() }) })
  const request = vi.fn(async () => ({ ticker: 'SIM', tf: '5', bars: TAIL }))
  let release = null
  const history = { olderBars: vi.fn(() => new Promise((resolve) => { release = () => resolve({ bars: LAKE }) })), prime: () => {} }
  const net = createNetwork({ registry, request, history, isHidden: () => false, onVisible: () => () => {}, lastPress: () => clock.press, lastInput: () => clock.input })
  const key = keyOf({ sym: 'SIM', tf: '5' })
  await net.fetchOnce(key)
  await vi.advanceTimersByTimeAsync(0)
  const spy = vi.spyOn(registry, 'dispatch')
  const lakeDispatches = () => spy.mock.calls.filter(([, a]) => a?.type === ACTION.LAKE_HIT && (a.payload?.bars?.length ?? 0) > 0)
  const rows = () => registry.peek(key).bars.length
  /** the rows arrive (the decoder's last reply): every promise reaction of that task runs, no timer */
  const arrive = async () => { release(); for (let i = 0; i < 20; i++) await Promise.resolve() }
  return { clock, registry, net, key, history, lakeDispatches, rows, arrive }
}

// ⚡ (2026-12-04, the owner's board: a Scanner walk's hidden layers decoded each row's whole depth INLINE, 59-252 ms
// main-thread tasks between arrows) A LOAD A HIDDEN LAYER WAITS ON (`flip`): no quiet wait (the next flip paints it,
// review of #3710 F1/F2), but nothing paints it NOW, so its pieces yield (decoded in the worker, one per task) and its
// join is a task of its own; a display that starts waiting on it (`awaited`) makes it urgent at once.
describe('a hidden layer lake load (`flip`): off the main thread, never held for quiet', () => {
  it('F1 the member pressed 50 ms ago: the join is NOT held for quiet, and still not in the task its rows arrive in', async () => {
    const w = await world()
    w.net.lakeSeed(w.key, { flip: true })
    await vi.advanceTimersByTimeAsync(0)
    expect(w.history.olderBars, 'NON-VACUITY: the load was asked').toHaveBeenCalledTimes(1)
    w.clock.press = Date.now() - 50
    await w.arrive()
    expect(w.rows(), 'the join ran inside the task its rows arrived in').toBe(TAIL.length)
    await vi.advanceTimersByTimeAsync(1)
    expect(w.rows(), 'held for input quiet like a background join').toBe(LAKE.length)
  })

  it('F2 its pieces yield (decoded off the main thread) and are not urgent', async () => {
    const w = await world()
    w.net.lakeSeed(w.key, { flip: true })
    await vi.advanceTimersByTimeAsync(0)
    const opts = w.history.olderBars.mock.calls[0][2]
    const y = opts.yieldTask()
    expect(y && typeof y.then === 'function', 'a piece decodes in a later task').toBe(true)
    expect(opts.yieldTask.urgentNow(), 'never decoded inline as urgent').toBe(false)
  })

  it('F3 a display that starts waiting on it (awaited) makes the rest urgent at once', async () => {
    const w = await world()
    const first = w.net.lakeSeed(w.key, { flip: true })
    await vi.advanceTimersByTimeAsync(0)
    const opts = w.history.olderBars.mock.calls[0][2]
    expect(w.net.lakeSeed(w.key, { awaited: true })).toBe(first)
    expect(opts.yieldTask(), 'the pieces still to come decode at once').toBe(null)
    expect(opts.yieldTask.urgentNow()).toBe(true)
  })
})

describe('a background lake join is a task of its own, in input-quiet time', () => {
  it('Q1 the rows arrive: nothing is dispatched in that task; the next task dispatches them', async () => {
    const w = await world()
    w.net.lakeSeed(w.key)
    await vi.advanceTimersByTimeAsync(0)
    expect(w.history.olderBars, 'NON-VACUITY: the load was asked').toHaveBeenCalledTimes(1)
    await w.arrive()
    expect(w.rows(), 'the join ran inside the task its rows arrived in').toBe(TAIL.length)
    await vi.advanceTimersByTimeAsync(1)
    expect(w.rows()).toBe(LAKE.length)
  })

  it('Q2 the member pressed 50 ms ago: the join waits out the quiet time, then lands', async () => {
    const w = await world()
    w.net.lakeSeed(w.key)
    await vi.advanceTimersByTimeAsync(0)
    w.clock.press = Date.now() - 50
    await w.arrive()
    await vi.advanceTimersByTimeAsync(TYPED_JOIN_QUIET_MS - 50 - 10)
    expect(w.rows(), 'joined inside the quiet time after a press').toBe(TAIL.length)
    await vi.advanceTimersByTimeAsync(20)
    expect(w.rows()).toBe(LAKE.length)
  })

  it('Q2b text was typed 50 ms ago (no press): the same wait', async () => {
    const w = await world()
    w.net.lakeSeed(w.key)
    await vi.advanceTimersByTimeAsync(0)
    w.clock.input = Date.now() - 50
    await w.arrive()
    await vi.advanceTimersByTimeAsync(TYPED_JOIN_QUIET_MS - 50 - 10)
    expect(w.rows(), 'joined inside the quiet time after text input').toBe(TAIL.length)
    await vi.advanceTimersByTimeAsync(20)
    expect(w.rows()).toBe(LAKE.length)
  })

  it('Q3 an AWAITED load joins in the task its rows arrived in, however recent the press', async () => {
    const w = await world()
    w.net.lakeSeed(w.key, { awaited: true })
    await vi.advanceTimersByTimeAsync(0)
    w.clock.press = Date.now()
    await w.arrive()
    expect(w.rows()).toBe(LAKE.length)
  })

  it('Q4 a caller that starts WAITING on a load held by the quiet time ends the wait at once', async () => {
    const w = await world()
    w.net.lakeSeed(w.key)
    await vi.advanceTimersByTimeAsync(0)
    w.clock.press = Date.now()
    await w.arrive()
    await vi.advanceTimersByTimeAsync(5)
    expect(w.rows(), 'NON-VACUITY: held by the quiet time').toBe(TAIL.length)
    w.net.lakeSeed(w.key, { awaited: true })   // the press that shows this key
    for (let i = 0; i < 20; i++) await Promise.resolve()
    expect(w.rows(), 'the press waited out the quiet time').toBe(LAKE.length)
  })

  it('Q5 the member keeps pressing: the join lands at the bound', async () => {
    const w = await world()
    w.net.lakeSeed(w.key)
    await vi.advanceTimersByTimeAsync(0)
    w.clock.press = Date.now()
    await w.arrive()
    for (let t = 0; t < TYPED_JOIN_HOLD_MAX_MS - 100; t += 100) {
      await vi.advanceTimersByTimeAsync(100)
      w.clock.press = Date.now()
    }
    expect(w.rows(), 'NON-VACUITY: still held while pressing').toBe(TAIL.length)
    for (let t = 0; t < 400; t += 100) {            // still pressing, past the bound
      await vi.advanceTimersByTimeAsync(100)
      w.clock.press = Date.now()
    }
    expect(w.rows(), 'held for as long as the member presses').toBe(LAKE.length)
  })

  it('Q6 CONTROL: the rows are dispatched once, all of them', async () => {
    const w = await world()
    w.net.lakeSeed(w.key)
    await vi.advanceTimersByTimeAsync(0)
    w.clock.press = Date.now() - 50
    await w.arrive()
    await vi.advanceTimersByTimeAsync(TYPED_JOIN_QUIET_MS + 50)
    const d = w.lakeDispatches()
    expect(d).toHaveLength(1)
    expect(d[0][1].payload.bars).toHaveLength(LAKE.length)
  })
})
