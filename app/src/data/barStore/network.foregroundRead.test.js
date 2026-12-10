// ⛔⛔ (2026-12-09, the rig: one switch to LPSV took 16.6 s, its 60m request left the page only at +21.5 s) A CHART'S OWN READ
// NEVER WAITS BEHIND A SCROLL-BACK OF ITS KEY. A key sends one request at a time; an older-history window (a neighbour's, a
// hidden layer's) waiting in the lane behind the 503 backoff, or one the server is still fetching, held the slot and the
// chart's newest rows queued behind it, unsent: no hedge, no deadline. Every scroll-back below HANGS unless the test answers it.
//   FG1 the switch's own ask (fetchOnce `visible`) leaves at once; FG2 a chart subscribing does too; FG3 behind a LAKE window
//   FG4 a warm's tail already queued there becomes that request: one read, both callers answered
//   FG5 CONTROL: a background ask still queues (one at a time); FG6 and a second scroll-back never runs beside the first
//   FG7 the window landing after the tail only prepends: no row the tail brought is overwritten
//   FG8 a window that no longer meets the chart (the tail's answer left it starting later) is refused: never a hole
//   FG9 the window lands FIRST and finds a newer history: the chart's dropped answer is asked again at once
//   FG10 the last chart leaving aborts the scroll-back that moved aside
//   FG11 a second chart asking at a better rank raises a tail still waiting in the lane (the 503 backoff)
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createRegistry } from './registry'
import { createNetwork } from './network'
import { keyOf, ACTION } from './types'
import { bucketStartUnix } from '../../components/chart/barTime'
import { bucketEndUnix } from '../../components/chart/liveBuckets'

const T0 = Date.UTC(2026, 10, 10, 15, 0)   // Tue 2026-11-10 10:00 ET
const OPEN = Date.UTC(2026, 10, 10, 14, 30) / 1000
const K = keyOf({ sym: 'SIM', tf: '5' })

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(T0) })
afterEach(() => { vi.useRealTimers() })

const bar = (t, c = 100.5) => ({ t, o: 100, h: 101, l: 99, c, v: 10 })
function answer({ from = OPEN, extra = {} } = {}) {
  const now = Math.floor(Date.now() / 1000)
  const bars = []
  for (let t = from; t <= now; t = bucketEndUnix(t, 5, {})) bars.push(bar(bucketStartUnix(t, 5, {})))
  return { bars, contract: 1, grid: 'eth-clock', session: 'rth', cache_key: 'b1:SIM:5:eth-clock', series_rev: Date.now(),
    history_rev: 1, verified_through: now, complete_through: now - 60, developing: null, tail_status: 'verified', ...extra }
}
/** The rows before `t`, and the bar AT it. */
const older = (t, n = 3, c = 100.5) => [...Array.from({ length: n }, (_, i) => bar(t - 300 * (n - i), c)), bar(t, c)]

/** `to=` (a scroll-back) hangs until `win.resolve(body)`; everything else goes to `tail(n)`, n counting from 0 (the seed). */
function world({ tail = async () => answer(), lake = false, promote } = {}) {
  const calls = []
  const wins = []
  let n = 0
  const request = vi.fn((url, opts) => {
    const scroll = /[?&]to=/.test(url)
    calls.push({ url, scroll, priority: opts?.priority, signal: opts?.signal })
    if (!scroll) return Promise.resolve().then(() => tail(n++))
    return new Promise((resolve, reject) => {
      wins.push({ resolve, reject })
      opts?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))
    })
  })
  const history = lake ? { olderBars: vi.fn(() => new Promise(() => {})) } : undefined
  const registry = createRegistry({ ctx: () => ({ nowMs: Date.now() }) })
  registry.acquire(K)
  const net = createNetwork({ registry, request, history, isHidden: () => false, onVisible: () => () => {}, idle: (fn) => { fn(); return () => {} }, ...(promote ? { promote } : {}) })
  return { registry, net, calls, wins, history, tails: () => calls.filter((c) => !c.scroll), scrolls: () => calls.filter((c) => c.scroll) }
}
const tick = (ms = 1) => vi.advanceTimersByTimeAsync(ms)
/** The key holds an answer, and a scroll-back of it is out (hung). */
async function stuck(opts) {
  const w = world(opts)
  await w.net.fetchOnce(K, { priority: 'urgent' })
  w.scroll = w.net.scrollBack(K, { priority: 'grid' })
  await tick()
  expect(opts?.lake ? w.history.olderBars.mock.calls.length : w.scrolls().length, 'NON-VACUITY: the scroll-back is out').toBe(1)
  expect(w.tails().length, 'NON-VACUITY: only the first answer was asked').toBe(1)
  return w
}
const rowsOf = (w) => w.registry.getSnapshot(K).bars

describe("a chart's own read never waits behind a scroll-back of its key", () => {
  it("FG1 the switch's ask leaves at once, at the visible rank", async () => {
    const w = await stuck()
    const asked = w.net.fetchOnce(K, { priority: 'visible' })
    await tick()
    expect(w.tails().length, "the chart's request never left: queued behind the scroll-back").toBe(2)
    expect(w.tails()[1].priority).toBe('visible')
    expect((await asked).ok).toBe(true)
    expect(w.scrolls().length, 'the scroll-back was asked again').toBe(1)
    expect(w.scrolls()[0].signal.aborted, 'the scroll-back goes on').toBe(false)
  })
  it('FG2 a chart subscribing the key asks at once', async () => {
    const w = await stuck()
    w.net.start(K)
    await tick(5)
    expect(w.tails().length).toBe(2)
  })
  it('FG3 the same behind a window read from the lake', async () => {
    const w = await stuck({ lake: true })
    w.net.fetchOnce(K, { priority: 'visible' })
    await tick()
    expect(w.tails().length).toBe(2)
  })
  it("FG4 a warm's tail queued there becomes the chart's request: one read answers both", async () => {
    const w = await stuck()
    let warm = null
    w.net.fetchOnce(K, { priority: 'background', warm: true }).then((v) => { warm = v })
    await tick(50)
    expect(w.tails().length, 'CONTROL: the warm waits').toBe(1)
    const own = await w.net.fetchOnce(K, { priority: 'visible' })
    await tick()
    expect(own.ok).toBe(true)
    expect(warm?.ok, "the warm's caller was left waiting").toBe(true)
    w.wins[0].resolve({ ...answer(), bars: older(OPEN) })
    await tick(50)
    expect(w.tails().length, 'the same rows were read twice').toBe(2)
    expect(w.tails()[1].url, "the chart's read went out as a warm the server may shed").not.toMatch(/warm=1/)
  })
  it('FG5 CONTROL a background ask still queues behind it', async () => {
    const w = await stuck()
    w.net.fetchOnce(K, { priority: 'background', warm: true })
    w.net.fetchOnce(K, { priority: 'urgent' })
    await tick(1000)
    expect(w.tails().length).toBe(1)
  })
  it('FG6 a second scroll-back never runs beside the one that moved aside, and runs once it lands', async () => {
    const w = await stuck()
    const asked = w.net.fetchOnce(K, { priority: 'visible' })
    w.net.scrollBack(K, { priority: 'urgent' })   // asked while the tail is out...
    await asked
    await tick(5)
    w.net.scrollBack(K, { priority: 'urgent' })   // ...and after it
    await tick(50)
    expect(w.scrolls().length, 'two scroll-backs of one key at once').toBe(1)
    w.wins[0].resolve({ ...answer(), bars: older(OPEN) })
    await tick(50)
    expect(w.scrolls().length, 'the queued scroll-back never ran').toBe(2)
  })
  it('FG7 the window landing after the tail only prepends: the rows the tail brought stand', async () => {
    const w = await stuck()
    await tick(5 * 60_000)
    await w.net.fetchOnce(K, { priority: 'visible' })
    const newest = rowsOf(w).at(-1)
    const n = rowsOf(w).length
    // (the window carries an older, different reading of every row the chart holds)
    w.wins[0].resolve({ ...answer(), bars: [...older(OPEN), ...rowsOf(w).slice(1).map((b) => bar(b.t, 100.9))] })
    expect((await w.scroll).added).toBe(3)
    expect(rowsOf(w).length).toBe(n + 3)
    expect(rowsOf(w)[0].t).toBe(OPEN - 900)
    expect(rowsOf(w).at(-1)).toEqual(newest)
    expect(rowsOf(w).some((b) => b.c === 100.9), 'the window overwrote a newer row').toBe(false)
  })
  it('FG8 a window that no longer meets the chart is refused: never a hole', async () => {
    // the chart's answer is another series (a new cache_key) that starts 15 minutes after the open; its own deeper window
    // (the second `to=`) fails, so the key is left starting later than the bar the first window was asked at
    const ck = { cache_key: 'b2:SIM:5:eth-clock' }
    const w = await stuck({ tail: async (n) => (n === 0 ? answer() : answer({ from: OPEN + 900, extra: ck })) })
    const asked = w.net.fetchOnce(K, { priority: 'visible', full: true })
    await tick(5)
    for (const x of w.wins.slice(1)) x.reject(Object.assign(new Error('500'), { status: 500 }))
    await tick(20_000)
    for (const x of w.wins.slice(1)) x.reject(Object.assign(new Error('500'), { status: 500 }))
    await asked
    expect(rowsOf(w)[0].t, 'NON-VACUITY: the chart now starts after the bar the window was asked at').toBeGreaterThan(OPEN)
    w.wins[0].resolve({ ...answer({ extra: ck }), bars: older(OPEN).slice(0, 3) })
    await tick(50)
    const ts = rowsOf(w).map((b) => b.t)
    expect(ts.filter((t, i) => i && t - ts[i - 1] !== 300), 'a hole in the chart').toEqual([])
  })
  it('FG9 the window lands first and finds a newer history: the dropped answer is asked again at once', async () => {
    let land = null
    const w = await stuck({ tail: (n) => (n === 1 ? new Promise((r) => { land = r }) : answer({ extra: n ? { history_rev: 2 } : {} })) })
    w.net.start(K)
    await tick(5)
    expect(w.tails().length).toBe(2)
    w.wins[0].resolve({ ...answer({ extra: { history_rev: 2 } }), bars: older(OPEN) })
    await tick(5)
    land(answer())
    await tick(100)
    expect(w.tails().length, 'the dropped answer waited for the next poll').toBeGreaterThan(2)
    expect(w.registry.getSnapshot(K).historyRev).toBe(2)
  })
  it('FG9b ...the same for a first FULL read over a saved copy (nothing else asks it again before the poll)', async () => {
    let land = null
    const w = world({ tail: (n) => (n === 0 ? new Promise((r) => { land = r }) : answer({ extra: { history_rev: 2 } })) })
    w.registry.dispatch(K, { type: ACTION.IDB_HIT, key: K, payload: { bars: answer().bars, cache_key: 'b1:SIM:5:eth-clock', history_rev: 1, series_rev: 900 } })
    w.net.scrollBack(K, { priority: 'grid' })
    await tick()
    expect(w.scrolls().length, 'NON-VACUITY: the scroll-back is out').toBe(1)
    w.net.start(K)
    await tick(5)
    expect(w.tails().length).toBe(1)
    expect(w.tails()[0].url, 'NON-VACUITY: a full read').not.toMatch(/since=/)
    w.wins[0].resolve({ ...answer({ extra: { history_rev: 2 } }), bars: older(OPEN) })
    await tick(5)
    land(answer())
    await tick(100)
    expect(w.tails().length, 'the dropped answer waited for the next poll').toBe(2)
    expect(w.registry.getSnapshot(K).historyRev).toBe(2)
  })
  it('FG10 the last chart leaving aborts the scroll-back that moved aside', async () => {
    const w = await stuck()
    const stop = w.net.start(K)
    await tick(5)
    expect(w.scrolls()[0].signal.aborted).toBe(false)
    stop()
    expect(w.scrolls()[0].signal.aborted, 'left running for nobody').toBe(true)
    expect(w.net.inflight(K)).toBe(0)
  })
  it('FG11 a chart joining at a better rank raises a tail still waiting in the lane', async () => {
    const promote = vi.fn(() => 1)
    const w = world({ tail: () => new Promise(() => {}), promote })
    w.net.start(K, { priority: 'grid' })
    await tick(5)
    expect(w.tails()[0].priority, 'NON-VACUITY: it waits at the grid rank').toBe('grid')
    w.net.start(K, { priority: 'visible' })
    await tick(5)
    expect(promote.mock.calls.map(([u, p]) => [u, p])).toEqual([[w.tails()[0].url, 'visible']])
    expect(w.tails().length, 'asked twice').toBe(1)
  })
})
