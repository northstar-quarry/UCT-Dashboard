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
//   Q8 (red first, 2026-12-30) a first frame's pieces of a name no chart holds wait for no pause in the typing; Q8b CONTROL
//      one a chart holds does, and so does the whole depth
//   Q9 (red first, 2026-12-30) the store says that the lake's rows joined before any answer, whichever load asks after it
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

async function world(lake = LAKE, { answered = true } = {}) {
  const clock = { press: -Infinity, input: -Infinity }
  const registry = createRegistry({ ctx: () => ({ nowMs: Date.now() }) })
  const request = vi.fn(async () => ({ ticker: 'SIM', tf: '5', bars: TAIL }))
  let release = null
  const history = { olderBars: vi.fn(() => new Promise((resolve) => { release = () => resolve({ bars: lake }) })), prime: () => {} }
  const net = createNetwork({ registry, request, history, isHidden: () => false, onVisible: () => () => {}, lastPress: () => clock.press, lastInput: () => clock.input })
  const key = keyOf({ sym: 'SIM', tf: '5' })
  if (answered) await net.fetchOnce(key); else registry.getSnapshot(key)
  await vi.advanceTimersByTimeAsync(0)
  const spy = vi.spyOn(registry, 'dispatch')
  const lakeDispatches = () => spy.mock.calls.filter(([, a]) => a?.type === ACTION.LAKE_HIT && (a.payload?.bars?.length ?? 0) > 0)
  const rows = () => registry.peek(key).bars.length
  /** the rows arrive (the decoder's last reply): every promise reaction of that task runs, no timer */
  const arrive = async () => { release(); for (let i = 0; i < 20; i++) await Promise.resolve() }
  return { clock, registry, net, key, history, lakeDispatches, rows, arrive }
}

describe('a background lake join is a task of its own, in input-quiet time', () => {
  // (2026-12-08) "the next tasks": the rows are built first, in tasks of their own (reducer `preIngestLocal`), then one
  // task merges them; with no press and no input there is no quiet wait, so a few task turns, never TYPED_JOIN_QUIET_MS
  it('Q1 the rows arrive: nothing is dispatched in that task; the next tasks build and dispatch them, with no quiet wait', async () => {
    const w = await world()
    w.net.lakeSeed(w.key)
    await vi.advanceTimersByTimeAsync(0)
    expect(w.history.olderBars, 'NON-VACUITY: the load was asked').toHaveBeenCalledTimes(1)
    await w.arrive()
    expect(w.rows(), 'the join ran inside the task its rows arrived in').toBe(TAIL.length)
    let turns = 0
    while (w.rows() < LAKE.length && turns < 8) { turns += 1; await vi.advanceTimersByTimeAsync(1) }
    expect(w.rows()).toBe(LAKE.length)
    expect(turns, 'a few task turns, not the quiet time').toBeLessThan(8)
    expect(w.lakeDispatches().length, 'still ONE dispatch: never a half-joined series').toBe(1)
  })

  // (2026-12-08) THE WIRING: a background load's rows are built BEFORE the quiet gate, so the task that joins them (the
  // one that can land in front of a press) reads no raw row's price; an awaited load builds them in its dispatch
  it('Q7 a held join builds its rows while it waits: the dispatch task reads no raw price', async () => {
    const reads = { n: 0 }
    const counted = LAKE.map((r) => { const c = { t: r.t, h: r.h, l: r.l, c: r.c, v: r.v }; Object.defineProperty(c, 'o', { enumerable: true, get() { reads.n += 1; return r.o } }); return c })
    const w = await world(counted)
    w.clock.press = Date.now() - 50
    w.net.lakeSeed(w.key)
    await vi.advanceTimersByTimeAsync(0)
    await w.arrive()
    await vi.advanceTimersByTimeAsync(TYPED_JOIN_QUIET_MS - 50 - 20)   // still inside the quiet time: built, not joined
    expect(w.rows()).toBe(TAIL.length)
    expect(reads.n, 'NON-VACUITY: the rows were built while the join waited').toBeGreaterThanOrEqual(LAKE.length)
    reads.n = 0
    await vi.advanceTimersByTimeAsync(40)
    expect(w.rows()).toBe(LAKE.length)
    expect(reads.n, 'the join task built rows again').toBe(0)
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

  it('Q8 (red first) a first frame\'s pieces of a name no chart holds join as soon as their rows are built, between two letters', async () => {
    for (const typedWarm of [false, true]) {
      const w = await world()
      w.net.lakeSeed(w.key, { bars: 600, ...(typedWarm ? { signal: new AbortController().signal } : {}) })
      await vi.advanceTimersByTimeAsync(0)
      w.clock.press = w.clock.input = Date.now()
      await w.arrive()
      expect(w.rows(), 'joined inside the task its rows arrived in').toBe(TAIL.length)
      await vi.advanceTimersByTimeAsync(10)
      expect(w.rows(), typedWarm ? 'the typed warm\'s' : 'a warm\'s').toBe(LAKE.length)
      expect(w.lakeDispatches().length).toBe(1)
    }
  })

  it('Q8b CONTROL one a chart holds waits for the quiet time, and so does the whole depth of a name no chart holds', async () => {
    for (const [says, start, opts] of [['on a chart', true, { bars: 600 }], ['the whole depth', false, { signal: new AbortController().signal }]]) {
      const w = await world()
      if (start) { w.net.start(w.key); await vi.advanceTimersByTimeAsync(0) }
      w.net.lakeSeed(w.key, opts)
      await vi.advanceTimersByTimeAsync(0)
      w.clock.press = w.clock.input = Date.now()
      await w.arrive()
      await vi.advanceTimersByTimeAsync(TYPED_JOIN_QUIET_MS - 10)
      expect(w.rows(), says).toBe(TAIL.length)
      await vi.advanceTimersByTimeAsync(40)
      expect(w.rows(), says).toBe(LAKE.length)
      if (start) w.net.stop(w.key)
    }
  })

  // (review of #6845) Enter's own load of a name whose rows had joined while it was typed adds nothing and resolves false: the switch
  // on a slow server (prefetch `_lakeAlone`) reads this instead
  it('Q9 (red first) the lake\'s rows joined before any answer: said until the answer, whichever load asks after them', async () => {
    const w = await world(LAKE, { answered: false })
    const said = [['nothing held', w.net.lakeSeeded(w.key)]]
    const load = async () => { const p = w.net.lakeSeed(w.key, { bars: 600, awaited: true }); await vi.advanceTimersByTimeAsync(0); await w.arrive(); await vi.advanceTimersByTimeAsync(10); return p }
    expect(await load()).toBe('seed')
    said.push(['joined, no answer', w.net.lakeSeeded(w.key)])
    expect(await w.net.lakeSeed(w.key, { bars: 600, awaited: true }), 'NON-VACUITY: a second load adds nothing').toBe(false)
    said.push(['...asked again', w.net.lakeSeeded(w.key)])
    w.registry.invalidate(w.key, 'invalidate')
    w.registry.dispatch(w.key, { type: ACTION.IDB_HIT, key: w.key, payload: { bars: TAIL } })
    said.push([`rebuilt from a saved copy (${w.rows()} rows)`, w.net.lakeSeeded(w.key)])
    await load()
    said.push(['joined again', w.net.lakeSeeded(w.key)])
    await w.net.fetchOnce(w.key)
    await vi.advanceTimersByTimeAsync(0)
    said.push([`answered: ${w.registry.peek(w.key).restSeen}`, w.net.lakeSeeded(w.key)])
    expect(said).toEqual([['nothing held', false], ['joined, no answer', true], ['...asked again', true],
      [`rebuilt from a saved copy (${TAIL.length} rows)`, false], ['joined again', true], ['answered: true', false]])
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
