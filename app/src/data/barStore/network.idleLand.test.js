// ⭐ (2026-11-27, coordinator ruling) A BACKGROUND DEEPENING LANDS IN IDLE TIME. The window of older history asked after a
// chart's first answer ('background') or by a deepening loop ('grid') joined the store in the task its bytes arrived in:
// one 16-40 ms task 120-170 ms after a switch, where the member's next key press lands. Its rows are older than everything
// on screen, so it now joins in idle time (network `idle`); a scroll the member makes ('urgent') still joins at once; a
// job queued for the key meanwhile lands the waiting window first; and a window for a chart the member has LEFT is
// dropped (a key no chart held, a neighbour row, never is).
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createRegistry } from './registry'
import { createNetwork, idleLand, DEEPEN_IDLE_TIMEOUT_MS, BG_LAND_TYPING_QUIET_MS, BG_LAND_TYPING_MAX_MS, BG_LAND_PRESS_DRAWN_MAX_MS, lastTextInput } from './network'
import { keyOf } from './types'
import { __resetPressClockForTests } from '../../lib/pressClock'
import { SWITCH_SPEED_GLOBAL, switchObserver, chartPainted, peekSwitchCounts, afterSwitchesDrawn, __resetSwitchSpeedForTests, __setSwitchClockForTests } from '../../lib/switchSpeed'
import fs from 'node:fs'
import path from 'node:path'
import { bucketStartUnix } from '../../components/chart/barTime'
import { bucketEndUnix } from '../../components/chart/liveBuckets'

const T0 = Date.UTC(2026, 10, 10, 15, 0)   // Tue 2026-11-10 10:00 ET
const OPEN = Date.UTC(2026, 10, 10, 14, 30) / 1000

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(T0) })
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

function answer(key) {
  const [sym, tfS] = key.split('_')
  const tf = Number(tfS)
  const now = Math.floor(Date.now() / 1000)
  const bars = []
  for (let t = OPEN; t <= now; t = bucketEndUnix(t, tf, {})) bars.push({ t: bucketStartUnix(t, tf, {}), o: 100, h: 101, l: 99, c: 100.5, v: 10 })
  return { bars, contract: 1, grid: 'eth-clock', session: 'rth', cache_key: `b1:${sym}:${tfS}:eth-clock`, series_rev: Date.now(),
    history_rev: 1, verified_through: now, complete_through: now - 60, developing: null, tail_status: 'verified' }
}
/** The lake covering the join: the rows before it plus the bar AT it. */
const lakeMeets = (beforeT, n = 3) => [
  ...Array.from({ length: n }, (_, i) => ({ t: beforeT - 300 * (n - i), o: 100, h: 101, l: 99, c: 100.4, v: 5 })),
  { t: beforeT, o: 100, h: 101, l: 99, c: 100.5, v: 5 },
]

/** A network whose idle callbacks run only when the test says so. */
function world(extra = {}) {
  const idleQ = []
  const idle = (fn) => { const job = { fn, live: true }; idleQ.push(job); return () => { job.live = false } }
  const runIdle = () => { for (const j of idleQ.splice(0)) if (j.live) j.fn() }
  const request = vi.fn(async (url) => {
    await new Promise((r) => setTimeout(r, 5))
    const sym = decodeURIComponent(url.split('/api/bars/')[1].split('?')[0])
    return answer(`${sym}_${/[?&]tf=([^&]+)/.exec(url)[1]}`)
  })
  const history = {
    olderBars: vi.fn(async (key, beforeT) => { await new Promise((r) => setTimeout(r, 5)); return { bars: lakeMeets(beforeT, 3), exhausted: false } }),
  }
  const registry = createRegistry({ ctx: () => ({ nowMs: Date.now() }) })
  const net = createNetwork({ registry, request, history, idle, isHidden: () => false, onVisible: () => () => {}, ...extra })
  return { registry, net, request, history, runIdle, idleQ }
}
const key = keyOf({ sym: 'SIM', tf: '5' })
const oldest = (w) => w.registry.getSnapshot(key).bars[0]?.t

describe('a background deepening lands in idle time', () => {
  it("a subscribed chart's first window ('background') waits for idle, then joins; nothing drawn moves before it", async () => {
    const w = world()
    w.registry.acquire(key)
    const stop = w.net.start(key)                         // a chart: its first answer asks one window of depth...
    await vi.advanceTimersByTimeAsync(50)
    // (SHOWN_DEPTH_QUIET_MS) ...once presses are quiet (none here) and in idle time
    expect(w.history.olderBars).not.toHaveBeenCalled()
    w.runIdle()
    await vi.advanceTimersByTimeAsync(50)
    expect(w.history.olderBars).toHaveBeenCalledTimes(1)  // the bytes are in...
    expect(oldest(w)).toBe(OPEN)                          // ...but not joined: the store is as the answer left it
    w.runIdle()
    await vi.advanceTimersByTimeAsync(5)
    expect(oldest(w)).toBe(OPEN - 900)                    // joined in idle time
    stop()
  })

  it("a scroll the member makes ('urgent') joins at once", async () => {
    const w = world()
    w.registry.acquire(key)
    w.net.fetchOnce(key)                                  // answered, no chart: no automatic depth
    await vi.advanceTimersByTimeAsync(20)
    const res = w.net.scrollBack(key)                     // 'urgent' (the default)
    await vi.advanceTimersByTimeAsync(50)
    await expect(res).resolves.toMatchObject({ ok: true, added: 3, source: 'lake' })
    expect(oldest(w)).toBe(OPEN - 900)
    expect(w.idleQ.length).toBe(0)
  })

  it('a job queued for the key while a window waits lands that window FIRST, then runs (in order)', async () => {
    const w = world()
    w.registry.acquire(key)
    w.net.fetchOnce(key)
    await vi.advanceTimersByTimeAsync(20)
    const bg = w.net.scrollBack(key, { priority: 'grid' })
    await vi.advanceTimersByTimeAsync(20)
    expect(oldest(w)).toBe(OPEN)                          // waiting for idle
    const urgent = w.net.scrollBack(key)                  // the member scrolls left
    await expect(bg).resolves.toMatchObject({ ok: true, added: 3 })
    await vi.advanceTimersByTimeAsync(50)
    await expect(urgent).resolves.toMatchObject({ ok: true, added: 3 })
    expect(oldest(w)).toBe(OPEN - 1800)                   // both windows, the waiting one first
    expect(w.history.olderBars.mock.calls.map((c) => c[1])).toEqual([OPEN, OPEN - 900])
  })

  it('a window for a chart the member LEFT (no chart holds the key) is dropped, and not asked again from the server', async () => {
    const w = world()
    w.registry.acquire(key)
    const stop = w.net.start(key)
    await vi.advanceTimersByTimeAsync(50)
    w.runIdle()                                           // (SHOWN_DEPTH_QUIET_MS) the depth's turn: quiet, idle
    await vi.advanceTimersByTimeAsync(50)
    expect(w.history.olderBars).toHaveBeenCalledTimes(1)
    stop()                                                // the member moved on
    const asked = w.request.mock.calls.length
    w.runIdle()
    await vi.advanceTimersByTimeAsync(50)
    expect(oldest(w)).toBe(OPEN)                          // nothing joined for a symbol no chart shows
    expect(w.request.mock.calls.length).toBe(asked)       // no server window instead
  })

  // (review of #2904) a lake load joining deeper rows while the window waits makes it redundant: done, no server window
  it('a window made redundant while it waited (a deeper join landed) adds nothing and asks no server window', async () => {
    const w = world()
    w.registry.acquire(key)
    w.net.fetchOnce(key)
    await vi.advanceTimersByTimeAsync(20)
    const bg = w.net.scrollBack(key, { priority: 'grid' })
    await vi.advanceTimersByTimeAsync(20)               // the window's bytes are in, waiting for idle
    const gen = w.registry.getSnapshot(key).gen
    w.registry.dispatch(key, { type: 'scroll-back', key, gen, payload: { bars: lakeMeets(OPEN, 10) } })   // a deeper join
    expect(oldest(w)).toBe(OPEN - 3000)
    const serverAsks = w.request.mock.calls.filter((c) => /to=/.test(String(c[0]))).length
    w.runIdle()
    await expect(bg).resolves.toMatchObject({ ok: true, added: 0 })
    await vi.advanceTimersByTimeAsync(50)
    expect(w.request.mock.calls.filter((c) => /to=/.test(String(c[0]))).length).toBe(serverAsks)
    expect(oldest(w)).toBe(OPEN - 3000)
  })

  it('a window for a key no chart held (a neighbour row, a warm) is never dropped', async () => {
    const w = world()
    w.registry.acquire(key)
    w.net.fetchOnce(key)
    await vi.advanceTimersByTimeAsync(20)
    const bg = w.net.scrollBack(key, { priority: 'grid' })
    await vi.advanceTimersByTimeAsync(20)
    w.runIdle()
    await expect(bg).resolves.toMatchObject({ ok: true, added: 3 })
    expect(oldest(w)).toBe(OPEN - 900)
  })
})

// (2026-12-22) ...and never between the keys of a ticker being typed (BG_LAND_TYPING_QUIET_MS / _MAX_MS)
describe('a background window does not land while a ticker is being typed', () => {
  /** A window whose bytes are in and that waits for idle, on a page whose last typed character was at `typedAt.at`. */
  async function waiting() {
    const typedAt = { at: -Infinity }
    const w = world({ lastText: () => typedAt.at })
    w.registry.acquire(key)
    w.net.fetchOnce(key)
    await vi.advanceTimersByTimeAsync(20)
    const bg = w.net.scrollBack(key, { priority: 'grid' })
    await vi.advanceTimersByTimeAsync(20)
    expect(oldest(w)).toBe(OPEN)                          // the bytes are in, waiting for idle
    return { w, bg, typedAt }
  }

  it('idle time between two keys lands nothing: the window waits out the quiet, then for idle time again', async () => {
    const { w, bg, typedAt } = await waiting()
    typedAt.at = Date.now() - 100                         // a character 100 ms ago: this idle time is the gap between keys
    w.runIdle()
    await vi.advanceTimersByTimeAsync(5)
    expect(oldest(w)).toBe(OPEN)                          // not joined
    expect(w.idleQ.length).toBe(0)                        // ...and no idle callback out: a timer for the rest of the quiet
    await vi.advanceTimersByTimeAsync(BG_LAND_TYPING_QUIET_MS - 100 - 10)
    expect(w.idleQ.length).toBe(0)
    await vi.advanceTimersByTimeAsync(10)
    expect(w.idleQ.length).toBe(1)                        // the quiet is over: idle time is asked for again
    expect(oldest(w)).toBe(OPEN)
    w.runIdle()
    await expect(bg).resolves.toMatchObject({ ok: true, added: 3 })
    expect(oldest(w)).toBe(OPEN - 900)                    // joined, whole
  })

  it('each further key holds it again, BG_LAND_TYPING_MAX_MS at most from its first idle time', async () => {
    const { w, bg, typedAt } = await waiting()
    const t0 = Date.now()
    for (let i = 0; i < 40 && oldest(w) === OPEN; i++) {
      typedAt.at = Date.now() - 50                        // a typist who never stops
      w.runIdle()
      await vi.advanceTimersByTimeAsync(BG_LAND_TYPING_QUIET_MS - 50)
    }
    await expect(bg).resolves.toMatchObject({ ok: true, added: 3 })
    expect(oldest(w)).toBe(OPEN - 900)
    const waited = Date.now() - t0
    expect(waited).toBeGreaterThanOrEqual(BG_LAND_TYPING_MAX_MS)
    expect(waited).toBeLessThan(BG_LAND_TYPING_MAX_MS + 2 * BG_LAND_TYPING_QUIET_MS)
  })

  it('a job queued for the key lands the held window at once, first (the order is unchanged)', async () => {
    const { w, bg, typedAt } = await waiting()
    typedAt.at = Date.now() - 100
    w.runIdle()
    await vi.advanceTimersByTimeAsync(5)
    expect(oldest(w)).toBe(OPEN)                          // held by the typing
    const urgent = w.net.scrollBack(key)                  // the member scrolls left
    await expect(bg).resolves.toMatchObject({ ok: true, added: 3 })
    await vi.advanceTimersByTimeAsync(50)
    await expect(urgent).resolves.toMatchObject({ ok: true, added: 3 })
    expect(oldest(w)).toBe(OPEN - 1800)
    await vi.advanceTimersByTimeAsync(BG_LAND_TYPING_QUIET_MS)   // the hold's timer finds nothing left to land
    w.runIdle()
    expect(oldest(w)).toBe(OPEN - 1800)
  })

  it('Enter left the key while the window was held: dropped when the quiet ends, never joined', async () => {
    const typedAt = { at: -Infinity }
    const w = world({ lastText: () => typedAt.at })
    w.registry.acquire(key)
    const stop = w.net.start(key)
    await vi.advanceTimersByTimeAsync(50)
    w.runIdle()                                           // the depth's turn
    await vi.advanceTimersByTimeAsync(50)
    expect(w.history.olderBars).toHaveBeenCalledTimes(1)
    typedAt.at = Date.now() - 100
    w.runIdle()                                           // idle time between two keys: held
    await vi.advanceTimersByTimeAsync(5)
    expect(oldest(w)).toBe(OPEN)
    stop()                                                // Enter: the chart shows another symbol
    const asked = w.request.mock.calls.length
    await vi.advanceTimersByTimeAsync(BG_LAND_TYPING_QUIET_MS)
    w.runIdle()
    await vi.advanceTimersByTimeAsync(50)
    expect(oldest(w)).toBe(OPEN)
    expect(w.request.mock.calls.length).toBe(asked)
  })

  // (PR CI: StockChart.panRenders went red when a pointer press held the landing: a drag of the chart is not typing)
  it('a pointer press holds nothing: only text input does (CONTROL: the same moment as text input holds)', async () => {
    const press = { at: -Infinity }
    const w = world({ lastInput: () => press.at })       // the typed join's clock: text input OR a pointer press
    w.registry.acquire(key)
    w.net.fetchOnce(key)
    await vi.advanceTimersByTimeAsync(20)
    const bg = w.net.scrollBack(key, { priority: 'grid' })
    await vi.advanceTimersByTimeAsync(20)
    press.at = Date.now() - 100                           // a pointer press 100 ms ago
    w.runIdle()
    await expect(bg).resolves.toMatchObject({ ok: true, added: 3 })
    expect(oldest(w)).toBe(OPEN - 900)
    const c = await waiting()
    c.typedAt.at = Date.now() - 100
    c.w.runIdle()
    await vi.advanceTimersByTimeAsync(5)
    expect(oldest(c.w), 'CONTROL').toBe(OPEN)
  })

  it('a window already held ends its hold at the next key or pointer press: its next idle time, not the rest of the quiet; the listener is released', async () => {
    const typedAt = { at: -Infinity }
    const subs = new Set()
    const pressEnds = (cb) => { subs.add(cb); return () => { subs.delete(cb) } }
    const press = () => { for (const cb of [...subs]) cb() }
    const w = world({ lastText: () => typedAt.at, pressEnds })
    w.registry.acquire(key)
    w.net.fetchOnce(key)
    await vi.advanceTimersByTimeAsync(20)
    const bg = w.net.scrollBack(key, { priority: 'grid' })
    await vi.advanceTimersByTimeAsync(20)
    expect(subs.size).toBe(0)                             // nothing listens before a hold
    typedAt.at = Date.now() - 100
    w.runIdle()                                           // held: the rest of the quiet is ~500 ms
    await vi.advanceTimersByTimeAsync(5)
    expect(oldest(w)).toBe(OPEN)
    expect(w.idleQ.length).toBe(0)
    expect(subs.size).toBe(1)                             // the hold listens for its end
    typedAt.at = -Infinity                                // Enter: the text is no longer being typed...
    press()                                               // ...and the press ends the hold at once
    expect(subs.size).toBe(0)                             // released
    await vi.advanceTimersByTimeAsync(0)                  // (after the press's own task: no switch waits for a frame here)
    expect(w.idleQ.length).toBe(1)                        // its next idle time is asked for now, ~500 ms early
    w.runIdle()
    await expect(bg).resolves.toMatchObject({ ok: true, added: 3 })
    expect(oldest(w)).toBe(OPEN - 900)
    await vi.advanceTimersByTimeAsync(BG_LAND_TYPING_QUIET_MS)
    expect(w.idleQ.length).toBe(0)                        // the quiet's timer was cleared with it: nothing asked again
    expect(subs.size).toBe(0)
  })

  it('the hold releases its press listener however it ends: the quiet, the cap, a queued job, a chart that left the key', async () => {
    const subs = new Set()
    const pressEnds = (cb) => { subs.add(cb); return () => { subs.delete(cb) } }
    // the quiet ends
    {
      const typedAt = { at: -Infinity }
      const w = world({ lastText: () => typedAt.at, pressEnds })
      w.registry.acquire(key)
      w.net.fetchOnce(key)
      await vi.advanceTimersByTimeAsync(20)
      const bg = w.net.scrollBack(key, { priority: 'grid' })
      await vi.advanceTimersByTimeAsync(20)
      typedAt.at = Date.now() - 100
      w.runIdle()
      expect(subs.size).toBe(1)
      await vi.advanceTimersByTimeAsync(BG_LAND_TYPING_QUIET_MS)
      expect(subs.size, 'the quiet ended').toBe(0)
      w.runIdle()
      await expect(bg).resolves.toMatchObject({ ok: true, added: 3 })
    }
    // a job queued for the key lands it first
    {
      const typedAt = { at: -Infinity }
      const w = world({ lastText: () => typedAt.at, pressEnds })
      w.registry.acquire(key)
      w.net.fetchOnce(key)
      await vi.advanceTimersByTimeAsync(20)
      const bg = w.net.scrollBack(key, { priority: 'grid' })
      await vi.advanceTimersByTimeAsync(20)
      typedAt.at = Date.now() - 100
      w.runIdle()
      expect(subs.size).toBe(1)
      w.net.scrollBack(key)
      await expect(bg).resolves.toMatchObject({ ok: true, added: 3 })
      expect(subs.size, 'a queued job landed it').toBe(0)
    }
    // the chart left the key (Enter) and the quiet ends: dropped, released
    {
      const typedAt = { at: -Infinity }
      const w = world({ lastText: () => typedAt.at, pressEnds })
      w.registry.acquire(key)
      const stop = w.net.start(key)
      await vi.advanceTimersByTimeAsync(50)
      w.runIdle()
      await vi.advanceTimersByTimeAsync(50)
      typedAt.at = Date.now() - 100
      w.runIdle()
      expect(subs.size).toBe(1)
      stop()
      await vi.advanceTimersByTimeAsync(BG_LAND_TYPING_QUIET_MS)
      w.runIdle()
      expect(subs.size, 'dropped').toBe(0)
    }
  })

  it('a page nobody types on lands in its first idle time, as before', async () => {
    const { w, bg, typedAt } = await waiting()
    typedAt.at = Date.now() - BG_LAND_TYPING_QUIET_MS     // the last character is exactly the quiet old
    w.runIdle()
    await expect(bg).resolves.toMatchObject({ ok: true, added: 3 })
    expect(oldest(w)).toBe(OPEN - 900)
  })
})

// (the mixed-pattern diag pair: held past Enter, the NEW symbol's windows landed ~0.4 s later, in the next press's preparation)
describe('lastTextInput: a text still being typed', () => {
  it('a typed character counts until any other key or a pointer press follows it (Enter, an arrow, a click)', () => {
    lastTextInput()                                       // the page's press clock binds on first use
    const fire = (type) => window.dispatchEvent(new Event(type))
    fire('keydown'); fire('input')                        // a character: its keydown, then its input
    expect(lastTextInput()).toBe(Date.now())
    vi.setSystemTime(Date.now() + 200)
    expect(lastTextInput(), 'still the last press').toBe(Date.now() - 200)
    fire('keydown')                                       // Enter: a key that types nothing
    expect(lastTextInput(), 'Enter ends it').toBe(-Infinity)
    vi.setSystemTime(Date.now() + 50)
    fire('keydown'); fire('input')
    expect(lastTextInput(), 'typing again').toBe(Date.now())
    vi.setSystemTime(Date.now() + 50)
    fire('pointerdown')
    expect(lastTextInput(), 'a pointer press ends it').toBe(-Infinity)
    fire('input')                                         // a paste: text with no key
    expect(lastTextInput(), 'a paste is text').toBe(Date.now())
  })
})

// The rails above pass their own clock. These run the network on the APP'S clocks (no `lastText` given: lib/pressClock via
// `lastTextInput`), with the page's own events: a typed character holds, the presses that end the hold, and what never holds.
describe("the typing hold on the page's own press clock", () => {
  beforeEach(() => { __resetPressClockForTests() })
  afterEach(() => { __resetPressClockForTests() })
  const fire = (type, init) => window.dispatchEvent(type === 'keydown' ? new KeyboardEvent(type, init) : new Event(type))
  /** A typed character as the page sees it: its keydown, then its input. */
  const typeChar = (ch = 'N') => { fire('keydown', { key: ch }); fire('input') }
  const ENTER = ['Enter', () => fire('keydown', { key: 'Enter' })]
  const ARROW = ['an arrow', () => fire('keydown', { key: 'ArrowDown' })]
  const POINTER = ['a pointer press', () => fire('pointerdown')]
  /** A window whose bytes are in and that waits for idle, on a network given no clock of the test's own. */
  async function waitingOnPage() {
    const w = world()
    w.registry.acquire(key)
    w.net.fetchOnce(key)
    await vi.advanceTimersByTimeAsync(20)
    const bg = w.net.scrollBack(key, { priority: 'grid' })
    await vi.advanceTimersByTimeAsync(20)
    expect(oldest(w)).toBe(OPEN)                          // the bytes are in, waiting for idle
    return { w, bg }
  }

  it('a typed character holds the window; it lands in the first idle time after the quiet', async () => {
    const { w, bg } = await waitingOnPage()
    typeChar()
    await vi.advanceTimersByTimeAsync(100)
    w.runIdle()                                           // idle time 100 ms after a character: the gap between two keys
    await vi.advanceTimersByTimeAsync(5)
    expect(oldest(w)).toBe(OPEN)                          // held
    expect(w.idleQ.length).toBe(0)
    await vi.advanceTimersByTimeAsync(BG_LAND_TYPING_QUIET_MS - 100 - 5 - 1)
    expect(w.idleQ.length).toBe(0)                        // 1 ms before the quiet ends: still nothing asked of idle time
    await vi.advanceTimersByTimeAsync(1)
    expect(w.idleQ.length).toBe(1)                        // the quiet is over: the first idle time after it...
    expect(oldest(w)).toBe(OPEN)
    w.runIdle()
    await expect(bg).resolves.toMatchObject({ ok: true, added: 3 })
    expect(oldest(w)).toBe(OPEN - 900)                    // ...lands it, whole
  })

  it.each([ENTER, ARROW, POINTER])('%s after the character ends the hold at once: the window lands in the next idle time', async (_, press) => {
    const { w, bg } = await waitingOnPage()
    typeChar()
    await vi.advanceTimersByTimeAsync(100)
    press()
    w.runIdle()                                           // 100 ms after the character, well inside its quiet
    await expect(bg).resolves.toMatchObject({ ok: true, added: 3 })
    expect(oldest(w)).toBe(OPEN - 900)
  })

  it.each([POINTER, ARROW])('%s with no text typed holds nothing: the window lands in its first idle time (a pan, an arrow switch)', async (_, press) => {
    const { w, bg } = await waitingOnPage()
    press()
    await vi.advanceTimersByTimeAsync(100)
    w.runIdle()
    await expect(bg).resolves.toMatchObject({ ok: true, added: 3 })
    expect(oldest(w)).toBe(OPEN - 900)
  })

  it.each([ENTER, ARROW, POINTER])('%s while a window is ALREADY held ends the hold at once: its next idle time, not the rest of the quiet', async (_, press) => {
    const { w, bg } = await waitingOnPage()
    typeChar()
    await vi.advanceTimersByTimeAsync(100)
    w.runIdle()                                           // held: ~500 ms of quiet left
    await vi.advanceTimersByTimeAsync(5)
    expect(oldest(w)).toBe(OPEN)
    expect(w.idleQ.length).toBe(0)
    press()
    expect(w.idleQ.length).toBe(0)                        // (not in the press's own task: its handler comes first)
    await vi.advanceTimersByTimeAsync(0)
    expect(w.idleQ.length).toBe(1)                        // its next idle time, asked for after the press (no switch waits for a frame)
    w.runIdle()
    await expect(bg).resolves.toMatchObject({ ok: true, added: 3 })
    expect(oldest(w)).toBe(OPEN - 900)
  })

  it('CONTROL: the next character while held keeps it held (its keydown asks idle time again; its text holds it again)', async () => {
    const { w, bg } = await waitingOnPage()
    typeChar('N')
    await vi.advanceTimersByTimeAsync(100)
    w.runIdle()
    await vi.advanceTimersByTimeAsync(5)
    expect(oldest(w)).toBe(OPEN)
    await vi.advanceTimersByTimeAsync(80)
    typeChar('V')                                         // the next key of the same ticker
    await vi.advanceTimersByTimeAsync(0)                  // (after its own task: it switched nothing)
    w.runIdle()
    await vi.advanceTimersByTimeAsync(5)
    expect(oldest(w), 'still held').toBe(OPEN)
    expect(w.idleQ.length).toBe(0)
    await vi.advanceTimersByTimeAsync(BG_LAND_TYPING_QUIET_MS)
    w.runIdle()
    await expect(bg).resolves.toMatchObject({ ok: true, added: 3 })
    expect(oldest(w)).toBe(OPEN - 900)
  })

  it('CONTROL: held or not, the same windows are asked and the same rows join (only WHEN changes)', async () => {
    const once = async (typing) => {
      __resetPressClockForTests()
      vi.setSystemTime(T0)
      const { w, bg } = await waitingOnPage()
      if (typing) typeChar()
      await vi.advanceTimersByTimeAsync(100)
      w.runIdle()
      await vi.advanceTimersByTimeAsync(5)
      if (typing) {
        expect(oldest(w), 'held').toBe(OPEN)
        await vi.advanceTimersByTimeAsync(BG_LAND_TYPING_QUIET_MS)
        w.runIdle()
      }
      const res = await bg
      await vi.advanceTimersByTimeAsync(BG_LAND_TYPING_QUIET_MS + 50)
      w.runIdle()
      return { res, bars: w.registry.getSnapshot(key).bars, asked: w.request.mock.calls.map((c) => c[0]), older: w.history.olderBars.mock.calls.map(([k, beforeT, o]) => [k, beforeT, o?.bars]) }
    }
    const plain = await once(false)
    const held = await once(true)
    expect(plain.res).toMatchObject({ ok: true, added: 3 })
    expect(held.res).toEqual(plain.res)
    expect(held.bars).toEqual(plain.bars)                 // every row, every price and volume
    expect(held.asked).toEqual(plain.asked)               // the server: the same requests, no more
    expect(held.older).toEqual(plain.older)               // the lake: the same windows, no more
  })
})

// ⭐ (2026-12-22, cloud A/B c-tfr of f98a27a3e6) THE PRESS THAT ENDS A HOLD GETS ITS FRAME FIRST. Asked into idle time at the
// press, a held window took the first idle time of that press's own switch, which a switch whose rows come from a read
// leaves before its frame: the join and the re-derivation in front of the press's pixels. It now lands after the press's
// frame stamp (lib/switchSpeed, the page's own instrument: no `pressDrawn` given here), then in idle time.
describe("a held window lands after the frame of the press that ended its hold", () => {
  let frames, clock
  beforeEach(() => {
    __resetPressClockForTests(); __resetSwitchSpeedForTests()
    frames = []
    clock = 0
    __setSwitchClockForTests(() => clock)
    vi.stubGlobal('requestAnimationFrame', (cb) => { frames.push(cb); return frames.length })
  })
  afterEach(() => { __resetPressClockForTests(); __resetSwitchSpeedForTests() })
  const fire = (type, init) => window.dispatchEvent(type === 'keydown' ? new KeyboardEvent(type, init) : new Event(type))
  const typeChar = (ch = 'N') => { fire('keydown', { key: ch }); fire('input') }
  /** The press on the page; its handler begins a switch of `m` to `sym` in the press's own task (handoffGroups.beginGroupSwitch
   *  -> the instrument), after the capture listeners that hear it. Returns the press time. */
  const pressSwitching = (type, init, sym, m, group = 'charts:A') => {
    const ev = type === 'keydown' ? new KeyboardEvent(type, init) : new Event(type)
    window.addEventListener(type, () => switchObserver.press({ board: 1 }, group, sym, new Map([[1, m]])), { once: true })
    window.dispatchEvent(ev)
    return ev.timeStamp
  }
  /** The frame: the microtask that asks for it, then every callback asked for. */
  const frame = async (at) => {
    await Promise.resolve()
    await Promise.resolve()
    clock = at
    const run = frames.splice(0)
    run.forEach((cb) => cb(at))
    return run.length
  }
  const samples = () => (peekSwitchCounts()?.cells || []).reduce((n, c) => n + c.slice(5).reduce((a, b) => a + b, 0), 0)
  /** A window whose bytes are in, held by a character typed 100 ms ago. */
  async function held() {
    const w = world()
    w.registry.acquire(key)
    w.net.fetchOnce(key)
    await vi.advanceTimersByTimeAsync(20)
    const bg = w.net.scrollBack(key, { priority: 'grid' })
    await vi.advanceTimersByTimeAsync(20)
    typeChar()
    await vi.advanceTimersByTimeAsync(100)
    w.runIdle()
    await vi.advanceTimersByTimeAsync(5)
    expect(oldest(w)).toBe(OPEN)                          // held
    expect(w.idleQ.length).toBe(0)
    return { w, bg }
  }
  const PRESSES = [
    ['Enter', 'keydown', { key: 'Enter' }],
    ['an arrow', 'keydown', { key: 'ArrowDown' }],
    ['a pointer press', 'pointerdown', undefined],
  ]

  it.each(PRESSES)('%s that switches the charts: nothing lands before its frame stamp, however much idle time its switch leaves; then the first idle time lands it', async (_, type, init) => {
    const { w, bg } = await held()
    const m = { key: {}, tf: () => '5' }
    const t0 = pressSwitching(type, init, 'NVDA', m)
    for (let i = 0; i < 5; i++) {                         // the switch's preparation: its read is out, the page is idle
      await vi.advanceTimersByTimeAsync(40)
      w.runIdle()
    }
    expect(oldest(w), 'nothing joined between the press and its frame').toBe(OPEN)
    expect(w.idleQ.length, 'no idle time asked before the frame').toBe(0)
    chartPainted(m.key, 'NVDA', 300, 'full')              // the switch's chart draws its rows
    expect(w.idleQ.length).toBe(0)
    expect(await frame(t0 + 230)).toBe(1)                 // THE STAMP
    expect(samples(), 'the press was timed, unchanged').toBe(1)
    expect(oldest(w)).toBe(OPEN)                          // not in the frame either...
    expect(w.idleQ.length).toBe(1)                        // ...the first idle time after it
    w.runIdle()
    await expect(bg).resolves.toMatchObject({ ok: true, added: 3 })
    expect(oldest(w)).toBe(OPEN - 900)
  })

  it('a newer press before that frame (Enter, then an arrow): it waits for the newer press\'s frame too', async () => {
    const { w, bg } = await held()
    const m = { key: {}, tf: () => '5' }
    pressSwitching('keydown', { key: 'Enter' }, 'NVDA', m)
    await vi.advanceTimersByTimeAsync(40)
    const t1 = pressSwitching('keydown', { key: 'ArrowDown' }, 'AMD', m)
    chartPainted(m.key, 'NVDA', 300, 'full')              // the old target's pass: not the arrow's answer
    await frame(t1 + 5)
    for (let i = 0; i < 3; i++) { await vi.advanceTimersByTimeAsync(40); w.runIdle() }
    expect(oldest(w)).toBe(OPEN)
    expect(w.idleQ.length).toBe(0)
    chartPainted(m.key, 'AMD', 300, 'full')
    await frame(t1 + 160)
    expect(w.idleQ.length).toBe(1)
    w.runIdle()
    await expect(bg).resolves.toMatchObject({ ok: true, added: 3 })
  })

  it('CONTROL: a press that switches nothing (Escape) waits for no frame: its first idle time after the press\'s own task', async () => {
    const { w, bg } = await held()
    fire('keydown', { key: 'Escape' })
    expect(w.idleQ.length).toBe(0)                        // not in the press's own task
    await vi.advanceTimersByTimeAsync(0)
    expect(w.idleQ.length).toBe(1)
    expect(frames.length).toBe(0)
    w.runIdle()
    await expect(bg).resolves.toMatchObject({ ok: true, added: 3 })
  })

  it('a switch that never draws holds it BG_LAND_PRESS_DRAWN_MAX_MS at most; its late stamp then asks nothing more', async () => {
    const { w, bg } = await held()
    const m = { key: {}, tf: () => '5' }
    const t0 = pressSwitching('keydown', { key: 'Enter' }, 'NVDA', m)
    await vi.advanceTimersByTimeAsync(BG_LAND_PRESS_DRAWN_MAX_MS - 1)
    w.runIdle()
    expect(oldest(w)).toBe(OPEN)
    expect(w.idleQ.length).toBe(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(w.idleQ.length).toBe(1)
    w.runIdle()
    await expect(bg).resolves.toMatchObject({ ok: true, added: 3 })
    chartPainted(m.key, 'NVDA', 300, 'full')
    await frame(t0 + 3000)
    expect(w.idleQ.length, 'nothing more is asked').toBe(0)
  })

  it('a job queued for the key while it waits for the frame lands it at once, first; the wait and its bound are released', async () => {
    const draws = new Set()
    const pressDrawn = (cb) => { draws.add(cb); return () => { draws.delete(cb) } }
    const subs = new Set()
    const pressEnds = (cb) => { subs.add(cb); return () => { subs.delete(cb) } }
    const typedAt = { at: -Infinity }
    const w = world({ lastText: () => typedAt.at, pressEnds, pressDrawn })
    w.registry.acquire(key)
    w.net.fetchOnce(key)
    await vi.advanceTimersByTimeAsync(20)
    const bg = w.net.scrollBack(key, { priority: 'grid' })
    await vi.advanceTimersByTimeAsync(20)
    typedAt.at = Date.now() - 100
    w.runIdle()
    expect(subs.size).toBe(1)
    typedAt.at = -Infinity
    for (const cb of [...subs]) cb()                      // the press
    expect(subs.size).toBe(0)
    expect(draws.size, 'waits for the press\'s frame').toBe(1)
    expect(w.idleQ.length).toBe(0)
    w.net.scrollBack(key)                                 // a job for the key: the window lands first
    await expect(bg).resolves.toMatchObject({ ok: true, added: 3 })
    expect(draws.size, 'released').toBe(0)
    await vi.advanceTimersByTimeAsync(BG_LAND_PRESS_DRAWN_MAX_MS)
    expect(w.idleQ.length, 'its bound was cleared with it').toBe(0)
  })

  it("finds the instrument through the page's global, the same literal, and never imports it", () => {
    const src = fs.readFileSync(path.resolve(__dirname, 'network.js'), 'utf8')
    expect(src).toContain(`const _SWITCH_SPEED_GLOBAL = '${SWITCH_SPEED_GLOBAL}'`)
    expect(src).not.toMatch(/from\s+['"][./]*lib\/switchSpeed['"]/)
    expect(src).not.toMatch(/import\(\s*['"][./]*lib\/switchSpeed['"]/)
    expect(window[SWITCH_SPEED_GLOBAL].drawn).toBe(afterSwitchesDrawn)
  })
})

describe('idleLand', () => {
  it('runs in an idle callback with a timeout; gives way to waiting input until the timeout has passed', () => {
    const cbs = []
    vi.stubGlobal('requestIdleCallback', (cb, opts) => { cbs.push({ cb, opts }); return cbs.length })
    vi.stubGlobal('cancelIdleCallback', () => {})
    let pending = true
    vi.stubGlobal('navigator', { scheduling: { isInputPending: () => pending } })
    let t = 0
    const fn = vi.fn()
    idleLand(fn, { now: () => t })
    expect(cbs[0].opts.timeout).toBe(DEEPEN_IDLE_TIMEOUT_MS)
    cbs[0].cb({ didTimeout: false })                      // input waiting: give way
    expect(fn).not.toHaveBeenCalled()
    expect(cbs).toHaveLength(2)
    t = DEEPEN_IDLE_TIMEOUT_MS + 1                        // ...but never past the timeout (no starvation)
    cbs[1].cb({ didTimeout: false })
    expect(fn).toHaveBeenCalledTimes(1)
    pending = false
    const fn2 = vi.fn()
    t = 0
    idleLand(fn2, { now: () => t })
    cbs[2].cb({ didTimeout: false })
    expect(fn2).toHaveBeenCalledTimes(1)
  })

  it('cancel stops a waiting run; no idle signal: the next task', async () => {
    const fn = vi.fn()
    const cancel = idleLand(fn)                            // jsdom: no requestIdleCallback
    cancel()
    await vi.advanceTimersByTimeAsync(5)
    expect(fn).not.toHaveBeenCalled()
    const fn2 = vi.fn()
    idleLand(fn2)
    await vi.advanceTimersByTimeAsync(5)
    expect(fn2).toHaveBeenCalledTimes(1)
  })
})
