// HOW LONG AGO IS NOT WHAT TIME IT IS (2026-12-10, lib/serverClock steadyNow / STEP_BACK_MIN_MS). A page starts on the
// PC's clock and learns the server's from its answers. On a PC 48 s fast (the bench PC) the store's clock then stood still
// for 48 s: every cooldown and wait timed on it stood still too, and every copy read behind. Now the clock steps to the
// server's time once, and every age and wait is timed on a clock that only ever runs on. ⛔ Both or neither: stepped back
// under a wait, the clock would stretch it by the 48 s it stepped.
//   A1 the cooldown of an answered ask      A2 a repair's poll      A3 the hold for a closed bar
//      each the same length on an accurate PC (CONTROL), on one 48 s fast that learns the time in the middle of it, on one
//      still held (its answers do not agree yet), and on one 48 s slow
//   B1 a fast PC's current copy paints once the time is known (it read behind until the clock caught up)
//   B2 ⛔ a copy missing a closed bar is never called current by the step, on any of them
// Real store, network, facade and clock; the fake server answers at the true time (Date.now here), the PC's clock is off it.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { installFakeBarsServer, OPEN } from './testing/fakeBarsServer'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const at = (h, m, s = 0) => (OPEN + ((h * 60 + m) - (9 * 60 + 30)) * 60 + s) * 1000
const T = (h, m) => at(h, m) / 1000
let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { fakeDb._clear(); vi.useFakeTimers(); localStorage.setItem('barspack.version', 'test') })
afterEach(() => { vi.useRealTimers(); localStorage.removeItem('barspack.version'); localStorage.removeItem('uct.press.turn') })
const tick = (ms) => vi.advanceTimersByTimeAsync(ms)

async function boot(errorMs, startMs, modeFor) {
  vi.setSystemTime(startMs)
  vi.resetModules()
  const server = installFakeBarsServer({ modeFor: typeof modeFor === 'function' ? modeFor : () => modeFor })
  const clock = await import('../../lib/serverClock')
  clock.__resetServerClockForTests({ wall: () => Date.now() + errorMs, mono: () => Date.now() + errorMs })
  const { createBarStore } = await import('./index')
  const P = await import('./prefetch')
  const stream = fakeStream()
  const store = createBarStore({
    stream, candle: fakeCandle(), prices: fakePrices(), pushEnabled: () => true,
    isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
  })
  const pf = P.createPrefetch({ store, tickerMeta: () => {}, extended: () => false, visible: () => true, random: () => 0, deepNeighbors: () => false })
  clock.serverNow()                                        // the page reads the time before it has heard the server
  const hear = (n) => {
    for (let i = 0; i < n; i++) {
      const r = clock.monoNow()
      expect(clock.noteServerDate(new Date(Date.now()).toUTCString(), { sentAt: r - 40, receivedAt: r }), 'NON-VACUITY: a sample').toBe(true)
    }
  }
  return { server, store, stream, P, pf, clock, hear, k: (sym) => pf.keyFor(sym, '1'), error: () => clock.serverNow() - Date.now() }
}
async function serve(w, ms) {
  for (let t = 0; t < ms; t += 10) {
    await tick(10)
    for (const c of w.server.open()) c.respond()
    await w.server.flush()
  }
}
const asks = (w, from = 0) => w.server.calls.slice(from).length

// name, the PC's error, what it hears in the middle of the wait (and what its clock then reads, off the true time)
const PCS = [
  ['an accurate PC', 0, (w) => { w.hear(3); expect(Math.abs(w.error())).toBeLessThan(1000) }],
  ['a PC 48 s fast that learns the time', 48_000, (w) => { w.hear(3); expect(Math.abs(w.error()), 'NON-VACUITY: it stepped').toBeLessThan(1000) }],
  ['a PC 48 s fast, still held', 48_000, (w) => { w.hear(2); expect(w.error(), 'NON-VACUITY: held').toBeGreaterThan(40_000) }],
  ['a PC 48 s slow', -48_000, (w) => { w.hear(3); expect(Math.abs(w.error())).toBeLessThan(1000) }],
]

describe.each(PCS)('A. %s', (_name, errorMs, learn) => {
  it('A1 an answered ask cools for its 60 s: not asked again at 50 s, asked again at 61 s', async () => {
    const w = await boot(errorMs, at(10, 0, 2), 'behind')
    w.pf.prefetch([w.k('AAA')], { priority: 'grid' })
    await serve(w, 200)
    expect(asks(w), 'NON-VACUITY: asked once').toBe(1)
    learn(w)
    await tick(49_800)
    w.pf.prefetch([w.k('AAA')], { priority: 'grid' })
    await serve(w, 100)
    expect(asks(w), 'asked again inside its cooldown').toBe(1)
    await tick(11_000)
    w.pf.prefetch([w.k('AAA')], { priority: 'grid' })
    await serve(w, 100)
    expect(asks(w), 'the cooldown never ended').toBe(2)
    w.store.dispose()
  })

  it('A2 a repair polls within its second', async () => {
    const w = await boot(errorMs, at(10, 0, 2), 'ok')
    const stop = w.store.network.start(w.k('AAA'), {})
    await serve(w, 200)
    learn(w)
    const n = asks(w)
    w.store.network.kick(w.k('AAA'))
    await serve(w, 1100)
    expect(asks(w, n), 'the repair waited').toBeGreaterThan(0)
    stop(); w.store.dispose()
  })

  it('A3 the hold for a closed bar ends on time', async () => {
    const w = await boot(errorMs, at(10, 0, 52), 'lag:180')  // (the server stores each bar three minutes late)
    w.pf.prefetchBars(['AAA'], '1', { urgent: true })
    await serve(w, 200)
    await tick(19_000)                                      // 10:01:11
    w.stream.st.live.set('AAA:1', at(10, 1, 5))             // (the stream is live: it may still bring the bar, so the hold runs on)
    let done = null
    const t0 = Date.now()
    w.pf.prepareForDisplay('AAA', '1').then(() => { done = Date.now() - t0 })
    await tick(5)                                           // the hold has begun, its ask is out
    learn(w)
    await serve(w, 3000)
    expect(done, 'the switch is still held').not.toBe(null)
    expect(done).toBeLessThanOrEqual(w.P.ROLL_HOLD_MAX_MS + 100)
    expect(done, 'NON-VACUITY: it was held').toBeGreaterThan(w.P.ROLL_HOLD_MAX_MS - 100)
    w.store.dispose()
  })
})

describe('B. what reads current', () => {
  it('B1 a fast PC: the copy the server just answered reads current as soon as the time is known', async () => {
    const w = await boot(48_000, at(10, 0, 30), 'ok')       // (the PC says 10:01:18: a whole bar later)
    w.pf.prefetchBars(['AAA'], '1', { urgent: true })
    await serve(w, 200)
    expect(w.store.peek(w.k('AAA')).developing?.t, 'NON-VACUITY: the server’s own forming bar').toBe(T(10, 0))
    expect(w.pf.peekDisplayable('AAA', '1'), 'NON-VACUITY: refused on the PC’s time').toBe(false)
    w.hear(3)
    expect(w.pf.peekDisplayable('AAA', '1')).toBe(true)
    w.store.dispose()
  })

  it.each(PCS)('B2 %s: a copy read before the bar closed is not current after it', async (_name, errorMs, learn) => {
    // (the rule once the bar has had its time, and with `uct.press.turn` off; its first seconds: prefetch.turn.test.js)
    localStorage.setItem('uct.press.turn', '0')
    const w = await boot(errorMs, at(10, 0, 30), 'ok')
    w.pf.prefetchBars(['AAA'], '1', { urgent: true })
    await serve(w, 200)
    learn(w)
    await tick(at(10, 1, 1) - Date.now())                   // 1 s after the 10:00 bar closed
    expect(w.pf.peekDisplayable('AAA', '1'), 'a copy missing the closed 10:00 bar reads current').toBe(false)
    w.store.dispose()
  })
})
