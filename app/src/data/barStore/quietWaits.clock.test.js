// WAITING FOR THE MEMBER TO PAUSE IS TIMED ON ONE CLOCK (2026-12-10). The store's background work waits until the page
// has had no press for a while. A press is stamped with the PC's clock (lib/pressClock) and was subtracted from the
// SERVER'S (lib/serverClock, the store's `now`): on a PC 48 s fast (the bench PC) every warm read and save was held its
// full 2 s and a shown chart's older history 49 s; on a slow one nothing waited, and the work landed on the presses.
// The app's own store as it is wired (createBarStore, its real clocks, real press events), timed from a press:
//   W1 a warm read of the saved bars     W2 the older history of a chart on screen    W3 of one only a hidden pane shows
//   W4 the lake's background join        W5 a member who never stops pressing: the bound
// each the same on an accurate PC (CONTROL: the times there were before), on one 48 s fast and 48 s slow, on a fast one
// whose page has just loaded (serverNow held still), and on one that has not heard the server yet.
//   W6 the PC's clock set back (and forward) in the middle of a wait: it ends, never stretched
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { keyOf } from './types'
import { SHOWN_DEPTH_QUIET_MS, HIDDEN_DEPTH_QUIET_MS, TYPED_JOIN_QUIET_MS } from './network'
import { INPUT_QUIET_MS, INPUT_QUIET_HOLD_MAX_MS } from './inputQuiet'
import { serverNow, noteServerDate, monoNow, __resetServerClockForTests } from '../../lib/serverClock'
import { __resetPressClockForTests } from '../../lib/pressClock'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { memClear } from '../../utils/barsMemCache'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

// (520 ms into a second: the middle of the second a Date header names, half of hear's 40 ms round trip later, so what is
// learned is exact and the accurate PC below really is)
const TRUE_NOW = Date.UTC(2026, 10, 9, 21, 0) + 520
const rows5 = (n) => Array.from({ length: n }, (_, i) => ({ t: Math.floor(TRUE_NOW / 1000) - 300 * (n - i), o: 100, h: 101, l: 99, c: 100, v: 10 }))

/** The page hears the server say what time it really is (a bars answer's Date). */
const hear = (skewMs) => {
  expect(noteServerDate(new Date(Date.now() - skewMs).toUTCString(), { sentAt: monoNow() - 40, receivedAt: monoNow() }), 'NON-VACUITY: a sample').toBe(true)
}
// name, the PC's error (ms), and what the page knows of the time
const PCS = [
  ['an accurate PC', 0, () => { hear(0); expect(serverNow()).toBe(Date.now()) }],
  ['a PC 48 s fast', 48_000, () => { hear(48_000); expect(Math.abs(serverNow() - TRUE_NOW)).toBeLessThan(1000) }],
  ['a PC 48 s fast, just loaded', 48_000, () => { serverNow(); hear(48_000); expect(serverNow() - TRUE_NOW, 'NON-VACUITY: held still').toBeGreaterThan(47_000) }],
  ['a PC 48 s slow', -48_000, () => { hear(-48_000); expect(Math.abs(serverNow() - TRUE_NOW)).toBeLessThan(1000) }],
  ['a fast PC that has not heard the server', 48_000, () => { expect(serverNow()).toBe(Date.now()) }],
]

let fakeDb, hadScheduler
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => {
  memClear(); fakeDb._clear(); vi.useFakeTimers()
  hadScheduler = Object.getOwnPropertyDescriptor(globalThis, 'scheduler')
  Object.defineProperty(globalThis, 'scheduler', { configurable: true, value: { yield: () => new Promise((resolve) => setTimeout(resolve, 0)) } })
})
afterEach(() => {
  if (hadScheduler) Object.defineProperty(globalThis, 'scheduler', hadScheduler); else delete globalThis.scheduler
  __resetServerClockForTests(); __resetPressClockForTests(); vi.useRealTimers()
})

const flush = async () => { for (let i = 0; i < 8; i++) { await vi.advanceTimersByTimeAsync(0); await Promise.resolve() } }
const press = () => window.dispatchEvent(new Event('pointerdown'))

/** The app's store on a PC whose clock is `errorMs` off, its page knowing what `learn` says. */
async function page(errorMs, learn) {
  vi.setSystemTime(TRUE_NOW + errorMs)
  __resetPressClockForTests()
  __resetServerClockForTests({ wall: () => Date.now(), mono: () => Date.now() })
  learn()
  const io = { idbGet: vi.fn(async () => null), idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {}, memPutMonotonic: () => {} }
  let arrive = null
  const history = { prime: vi.fn(), olderBars: vi.fn(() => new Promise((resolve) => { arrive = () => resolve({ bars: rows5(2000) }) })) }
  const store = createBarStore({
    request: vi.fn(async () => ({ ticker: 'SIM', tf: '5', bars: rows5(300) })), device: null, io, history,
    stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(), isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
  })
  return { store, io, history, key: keyOf({ sym: 'SIM', tf: '5' }), arrive: () => arrive() }
}
/** ms until `done()`, in steps of 10, or null past `max`. `each(t)`: what the member does meanwhile. */
async function until(done, max = 4000, each = null) {
  for (let t = 0; t <= max; t += 10) {
    if (done()) return t
    if (each) each(t)
    await vi.advanceTimersByTimeAsync(10)
  }
  return null
}

const WAITS = {
  async warmRead(p) {
    press()
    p.store.persist.hydrate(p.key, { warm: true })
    return until(() => p.io.idbGet.mock.calls.length > 0)
  },
  async shownDepth(p) {
    press()
    p.store.network.start(p.key, {})
    return until(() => p.history.olderBars.mock.calls.length > 0)
  },
  async hiddenDepth(p) {
    press()
    p.store.network.start(p.key, { hidden: true })
    return until(() => p.history.olderBars.mock.calls.length > 0)
  },
  async lakeJoin(p) {
    await p.store.network.fetchOnce(p.key)
    await flush()
    const n = p.store.peek(p.key).bars.length
    p.store.network.lakeSeed(p.key)
    await flush()
    press()
    p.arrive()
    return until(() => p.store.peek(p.key).bars.length > n)
  },
  async pressingOn(p) {
    press()
    p.store.persist.hydrate(p.key, { warm: true })
    return until(() => p.io.idbGet.mock.calls.length > 0, 4000, (t) => { if (t % 100 === 0) press() })
  },
}
const EXPECTED = {
  warmRead: INPUT_QUIET_MS, shownDepth: SHOWN_DEPTH_QUIET_MS, hiddenDepth: HIDDEN_DEPTH_QUIET_MS,
  lakeJoin: TYPED_JOIN_QUIET_MS, pressingOn: INPUT_QUIET_HOLD_MAX_MS,
}

describe.each(PCS)('%s', (_name, errorMs, learn) => {
  for (const wait of Object.keys(WAITS)) {
    it(`${wait}: ${EXPECTED[wait]} ms after the press`, async () => {
      const p = await page(errorMs, learn)
      const ms = await WAITS[wait](p)
      p.store.dispose()
      expect(ms).not.toBe(null)
      expect(ms).toBeGreaterThanOrEqual(EXPECTED[wait] - 10)
      expect(ms).toBeLessThanOrEqual(EXPECTED[wait] + 40)
    })
  }
})

describe('W6 the PC clock set in the middle of a wait', () => {
  for (const [name, by] of [['back 48 s', -48_000], ['forward 48 s', 48_000]]) {
    for (const wait of ['warmRead', 'shownDepth', 'pressingOn']) {
      it(`${name}, ${wait}: never longer than it would have been`, async () => {
        const p = await page(0, () => hear(0))
        setTimeout(() => vi.setSystemTime(Date.now() + by), 100)
        const ms = await WAITS[wait](p)
        p.store.dispose()
        expect(ms).not.toBe(null)
        expect(ms).toBeLessThanOrEqual(EXPECTED[wait] + 40)
      })
    }
  }
})
