// ⭐ THE SERVER'S CLOCK (2026-11-25, lib/serverClock.js): learned from answers' Date headers, the median of recent samples,
// bounded, on the page's monotonic clock, never from an answer a cache could have served, and never backwards once learned.
import { describe, it, expect, beforeEach, vi } from 'vitest'
import {
  noteServerDate, serverNow, serverClockOffset, cacheableAnswer, __resetServerClockForTests, serverSkewMs, serverStampNow,
  SAMPLES_KEPT, OFFSET_MAX_MS, SAMPLE_RTT_MIN_MS, CLOCK_JUMP_MS,
  steadyNow, STEP_BACK_SAMPLES, STEP_BACK_MIN_MS, STEP_BACK_AGREE_MS,
} from './serverClock'

// two clocks the test moves: the member's wall clock (Date.now) and the page's monotonic one (performance)
let wall = 1_795_617_474_400
let mono = 1_795_617_474_400
beforeEach(() => {
  wall = 1_795_617_474_400
  mono = wall
  __resetServerClockForTests({ wall: () => wall, mono: () => mono })
})
const tick = (ms) => { wall += ms; mono += ms }
const sample = (serverMs, rtt = 40, extra = {}) => noteServerDate(new Date(serverMs).toUTCString(), { sentAt: mono - rtt, receivedAt: mono, ...extra })

describe('serverNow', () => {
  it('with no sample it is the member clock, exactly', () => {
    expect(serverNow()).toBe(wall)
    tick(1234)
    expect(serverNow()).toBe(wall)
    wall -= 60_000                             // (a test moving the member clock back, with nothing learned: it follows)
    expect(serverNow()).toBe(wall)
  })

  it('learns a 6.2 s slow member clock from Date headers (whole seconds, taken at their middle)', () => {
    for (let i = 0; i < 3; i++) expect(sample(wall + 6200)).toBe(true)
    expect(Math.abs(serverClockOffset() - 6200)).toBeLessThanOrEqual(520)
    expect(Math.abs(serverNow() - (wall + 6200))).toBeLessThanOrEqual(520)
  })

  it('the median of samples at varied sub-second phases is good to well under a second', () => {
    const TRUE = 6200
    for (let i = 0; i < SAMPLES_KEPT; i++) { sample(wall + TRUE, 60); tick(1000 + 113 * i) }
    expect(Math.abs(serverClockOffset() - TRUE)).toBeLessThanOrEqual(300)
  })

  it('the median: one late or wild answer does not move it', () => {
    for (let i = 0; i < 4; i++) sample(wall + 6200)
    sample(wall + 90_000)
    expect(Math.abs(serverClockOffset() - 6200)).toBeLessThanOrEqual(520)
    expect(SAMPLES_KEPT).toBeGreaterThanOrEqual(5)
  })

  it('a long round trip, a broken header, or an offset past the bound is not a sample', () => {
    expect(noteServerDate(new Date(wall + 6000).toUTCString(), { sentAt: mono - 5000, receivedAt: mono })).toBe(false)
    expect(noteServerDate('not a date', { sentAt: mono - 10, receivedAt: mono })).toBe(false)
    expect(noteServerDate(null, { sentAt: mono - 10, receivedAt: mono })).toBe(false)
    expect(sample(wall + OFFSET_MAX_MS + 60_000)).toBe(false)
    expect(serverClockOffset()).toBe(0)
  })

  it('never backwards once learned: a smaller offset holds until the clock catches up', () => {
    for (let i = 0; i < 3; i++) sample(wall + 6200)
    const a = serverNow()
    // the next samples say the server is only 1 s ahead (the median moves once they are the majority)
    for (let i = 0; i < 5; i++) sample(wall + 1000)
    expect(serverNow()).toBe(a)               // held, not moved back mid-bucket
    tick(2000)
    expect(serverNow()).toBe(a)               // still held: the clock + the new offset is earlier
    tick(4000)
    expect(serverNow()).toBeGreaterThan(a)    // caught up: it runs on
  })
})

describe('(review of #2733) never a cached answer', () => {
  it('a cache-served answer (its Date 200 s old, a round trip of 0) is not a sample', () => {
    for (let i = 0; i < 3; i++) sample(wall + 6200)
    const before = serverClockOffset()
    // the browser's HTTP cache hands back a daily answer stored 200 s ago: its own Date, no network
    for (let i = 0; i < 6; i++) {
      expect(noteServerDate(new Date(wall + 6200 - 200_000).toUTCString(), { sentAt: mono, receivedAt: mono })).toBe(false)
      expect(sample(wall + 6200 - 200_000, 40, { cacheControl: 'public, max-age=300' })).toBe(false)
      expect(sample(wall + 6200 - 200_000, 40, { age: '200' })).toBe(false)
    }
    expect(serverClockOffset()).toBe(before)
    expect(Math.abs(serverNow() - (wall + 6200))).toBeLessThanOrEqual(520)
  })

  it('which answers a cache could keep', () => {
    expect(cacheableAnswer({})).toBe(false)
    expect(cacheableAnswer({ cacheControl: 'no-store' })).toBe(false)
    expect(cacheableAnswer({ cacheControl: 'no-cache, max-age=0' })).toBe(false)
    expect(cacheableAnswer({ cacheControl: 'private, max-age=0' })).toBe(false)
    expect(cacheableAnswer({ age: '0' })).toBe(false)
    expect(cacheableAnswer({ cacheControl: 'public, max-age=5' })).toBe(true)
    expect(cacheableAnswer({ cacheControl: 'private, max-age=60' })).toBe(true)
    expect(cacheableAnswer({ cacheControl: 'public, max-age=31536000, immutable' })).toBe(true)
    expect(cacheableAnswer({ cacheControl: 'public' })).toBe(true)
    expect(cacheableAnswer({ age: '12' })).toBe(true)
    expect(SAMPLE_RTT_MIN_MS).toBeGreaterThan(0)
  })
})

describe('(review of #2733) the wall clock jumping (an NTP resync) moves nothing', () => {
  it('a backward jump of the member clock after learning leaves serverNow right', () => {
    for (let i = 0; i < 3; i++) sample(wall + 6200)
    const a = serverNow()
    wall -= 6200                               // the resync: the wall steps back, the monotonic clock does not
    tick(1000)
    expect(Math.abs(serverNow() - (a + 1000))).toBeLessThanOrEqual(5)
  })

  it("a forward jump after learning (the PC clock corrected, today's case): never backwards, AHEAD until the next sample", () => {
    for (let i = 0; i < 3; i++) sample(wall + 6200)
    const a = serverNow()
    wall += 6200                               // the resync: the wall is now the server's time (ambiguous with a sleep: see below)
    tick(500)
    // (review of #4330) it cannot be told from a sleep: the wall plus the last known error answers, AHEAD by the step
    // (a copy reads older than it is: refused, never painted stale), and only until the next answer
    expect(Math.abs(serverNow() - (wall + 6200))).toBeLessThanOrEqual(520)
    expect(serverNow()).toBeGreaterThanOrEqual(a)
    // and new samples, now against a correct wall, give the server time again once the hold has run out
    for (let i = 0; i < SAMPLES_KEPT; i++) sample(wall)
    tick(7000)
    expect(Math.abs(serverNow() - wall)).toBeLessThanOrEqual(520)
  })
})

describe('(review of #2733, round 2) a sleep: the monotonic clock paused while the wall ran on', () => {
  it('after an hour asleep serverNow is the wall clock plus its last known error, not an hour behind; new samples take over', () => {
    for (let i = 0; i < 3; i++) sample(wall + 6200)
    const a = serverNow()
    wall += 3_600_000                          // macOS / Linux: performance.now() stood still for the whole sleep
    // (review of #4330) the wall clock's own error (6.2 s slow) is still the best estimate: kept until the next answer
    expect(Math.abs(serverNow() - (wall + 6200))).toBeLessThanOrEqual(520)
    expect(serverNow()).toBeGreaterThan(a)
    expect(serverClockOffset()).toBe(0)        // every pre-sleep sample dropped
    expect(sample(wall + 6200)).toBe(true)     // the next answer after the wake re-learns it
    expect(Math.abs(serverNow() - (wall + 6200))).toBeLessThanOrEqual(520)
  })

  it('a pause shorter than the threshold is not a jump (the samples stay)', () => {
    for (let i = 0; i < 3; i++) sample(wall + 6200)
    wall += CLOCK_JUMP_MS - 500
    expect(Math.abs(serverClockOffset() - 6200 - (CLOCK_JUMP_MS - 500) * -1)).toBeLessThanOrEqual(520)
    expect(Math.abs(serverNow() - (mono + 6200))).toBeLessThanOrEqual(520)
  })

  // (2026-12-10) the rule as it was pinned, and still is for an error this size: a PC found more than STEP_BACK_MIN_MS fast
  // now steps back once instead of standing still for as long as it is fast (the next describe)
  it('(LOW) the first sample never steps serverNow back: a member clock 3 s FAST holds until the server catches up', () => {
    const before = serverNow()                 // nothing learned: the member clock, recorded
    expect(before).toBe(wall)
    expect(sample(wall - 3000)).toBe(true)
    expect(serverNow()).toBe(before)           // held, not stepped back 3 s
    for (let i = 0; i < 4; i++) sample(wall - 3000)
    expect(serverNow()).toBe(before)           // ...nor by more answers saying the same
    tick(4000)
    expect(serverNow()).toBeGreaterThan(before)
  })
})

describe('(2026-12-10) a PC found to be far fast: one step back, and then never again', () => {
  const FAST = 48_000
  it('48 s fast: held by the first answers, at the server time from the third that agrees', () => {
    const before = serverNow()
    for (let i = 0; i < STEP_BACK_SAMPLES - 1; i++) { sample(wall - FAST); tick(300); expect(serverNow()).toBe(before) }
    sample(wall - FAST)
    expect(Math.abs(serverNow() - (wall - FAST))).toBeLessThanOrEqual(520)
    tick(1000)
    expect(Math.abs(serverNow() - (wall - FAST))).toBeLessThanOrEqual(520)
  })

  it('it steps once: a later, earlier estimate is held as ever', () => {
    serverNow()
    for (let i = 0; i < STEP_BACK_SAMPLES; i++) sample(wall - FAST)
    const a = serverNow()
    for (let i = 0; i < SAMPLES_KEPT; i++) sample(wall - 2 * FAST)
    expect(serverNow()).toBe(a)
  })

  it('an accurate PC spends the chance on its first answers: later ones cannot step it back', () => {
    for (let i = 0; i < STEP_BACK_SAMPLES; i++) sample(wall)
    const a = serverNow()
    for (let i = 0; i < SAMPLES_KEPT; i++) sample(wall - FAST)
    expect(serverNow()).toBe(a)
  })

  it('answers that do not agree do not step it; once three in a row do, it steps', () => {
    const before = serverNow()
    for (const s of [FAST, FAST + 3 * STEP_BACK_AGREE_MS, FAST]) sample(wall - s)
    expect(serverNow()).toBe(before)
    sample(wall - FAST); sample(wall - FAST)
    expect(Math.abs(serverNow() - (wall - FAST))).toBeLessThanOrEqual(520)
  })

  it('an accurate PC handed the edge oldest fresh copies (5 s old, their own Date) never moves back', () => {
    const before = serverNow()
    for (let i = 0; i < SAMPLES_KEPT; i++) { sample(wall - 5000); tick(100); expect(serverNow()).toBeGreaterThanOrEqual(before) }
    expect(STEP_BACK_MIN_MS).toBeGreaterThan(5000 + 1000)          // ...and half a second of the Date header, with room
  })

  it('a slow PC never moves back', () => {
    let last = serverNow()
    for (let i = 0; i < 4; i++) { sample(wall + FAST); tick(100); expect(serverNow()).toBeGreaterThan(last); last = serverNow() }
  })
})

describe('(2026-12-10) steadyNow: how much time has passed', () => {
  it('runs on while serverNow is held, through its step, and through the first answers of a fast and a slow PC', () => {
    for (const err of [-48_000, 48_000, 0]) {
      wall = 1_795_617_474_400; mono = wall
      __resetServerClockForTests({ wall: () => wall, mono: () => mono })
      serverNow()
      const a = steadyNow()
      let t = 0
      for (let i = 0; i < 5; i++) { sample(wall - err); tick(700); t += 700; serverNow(); expect(steadyNow() - a).toBe(t) }
    }
  })

  it('the PC clock set back or forward: never back, and set back it does not move it', () => {
    const a = steadyNow()
    wall -= 48_000
    tick(500)
    expect(steadyNow() - a).toBe(500)
    wall += 48_000                                   // (indistinguishable from a sleep: counted, an age reads older)
    tick(500)
    expect(steadyNow() - a).toBeGreaterThanOrEqual(1000)
  })

  it('an hour asleep is an hour: an age counts the sleep the monotonic clock paused through', () => {
    const a = steadyNow()
    wall += 3_600_000
    tick(10)
    expect(steadyNow() - a).toBe(3_600_010)
  })
})

describe('the answers that sample it', () => {
  it('_chartLaneFetch notes the answer\'s Date header, and not a cacheable one', async () => {
    vi.resetModules()
    const clock = await import('./serverClock')
    clock.__resetServerClockForTests()
    const server = Date.now() + 6200
    let cc = null
    vi.stubGlobal('fetch', vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 15))            // a network round trip, not a cache's
      return {
        ok: true, status: 200,
        headers: { get: (h) => { const k = String(h).toLowerCase(); return k === 'date' ? new Date(server).toUTCString() : k === 'cache-control' ? cc : null } },
        json: async () => ({ bars: [] }),
      }
    }))
    const { _chartLaneFetch } = await import('../utils/prefetchBars')
    cc = 'public, max-age=300'
    await _chartLaneFetch('/api/bars/AAA?tf=D')
    expect(clock.serverClockOffset()).toBe(0)                 // a cacheable answer: no sample
    cc = null
    await _chartLaneFetch('/api/bars/AAA?tf=1')
    expect(Math.abs(clock.serverClockOffset() - 6200)).toBeLessThanOrEqual(600)
    vi.unstubAllGlobals()
  })
})

describe('(review of #4330) the skew the worker is told, and the stamp clock', () => {
  it('serverSkewMs is the RAW estimate: a fresh tab on a PC 48 s fast posts ~-48 s at once, never the hold sliding from 0', () => {
    expect(serverSkewMs()).toBeNull()
    const held = serverNow()                   // read before the first sample: serverNow is held at the member clock
    for (let i = 0; i < 2; i++) { sample(wall - 48_000); tick(300) }
    expect(serverNow()).toBe(held)             // the page's own hold stands (2026-12-10: until a third answer agrees)
    expect(Math.abs(serverSkewMs() + 48_000)).toBeLessThanOrEqual(520)
    tick(10_000)
    expect(Math.abs(serverSkewMs() + 48_000)).toBeLessThanOrEqual(520)
  })

  it('a stamp is the raw estimate too: during the hold it is never dated in the future', () => {
    serverNow()
    for (let i = 0; i < 2; i++) { sample(wall - 48_000); tick(300) }       // (2026-12-10: a third would end the hold)
    expect(serverNow() - (wall - 48_000)).toBeGreaterThan(40_000)          // the hold: ~48 s ahead
    expect(Math.abs(serverStampNow() - (wall - 48_000))).toBeLessThanOrEqual(520)
  })

  it('after a wake the last known skew is kept, for the page and for the worker; a new sample replaces it', () => {
    for (let i = 0; i < 3; i++) sample(wall + 48_000)                     // a PC 48 s SLOW
    wall += 3_600_000                                                        // asleep an hour: the monotonic clock stood still
    expect(Math.abs(serverSkewMs() - 48_000)).toBeLessThanOrEqual(520)
    expect(Math.abs(serverNow() - (wall + 48_000))).toBeLessThanOrEqual(520)
    expect(Math.abs(serverStampNow() - (wall + 48_000))).toBeLessThanOrEqual(520)
    expect(sample(wall + 47_000)).toBe(true)
    expect(Math.abs(serverSkewMs() - 47_000)).toBeLessThanOrEqual(520)
  })
})
