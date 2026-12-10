// ⭐ THE SERVER'S NO-TRADE WATERMARK, RULE A'S SECOND SOURCE (perf/stream-no-trade-watermark, 2026-12-08).
// A warm click on a QUIET name (no print for minutes) always asked the server (40-90 ms): its stream pair stops counting as
// `delivering` after ~150 s of silence and rule a needed `pushState`. The server now states on the stream "every frame of
// this pair from `since` through `through` went out on this connection" (lib/barsStreamManager `proof`). Rule a takes it
// as a second source, every other guard unchanged:
//   W1  a quiet copy (read at 10:00:50: 10:00 is its first missing bucket, no frame since, NOT delivering) with a statement from before 10:00 through the 10:02
//       roll: current, no request
//   W2  the statement began AFTER the first bucket the copy lacks opened: behind (the switch asks)
//   W3  the statement stops before the roll (the newest closed bucket not covered): behind
//   W4  a frame came for 10:01 (the copy lacks it): behind
//   W5  no statement (an older server): behind, today's behaviour
//   W6  inside RULE_A_MARGIN_MS of the roll: behind even with a statement
//   W7  a THIN copy (rows end 09:45, the server's proof `verified_through` reaches the answer): its first missing bucket is
//       the one the proof ends in (the reducer's reading), so a statement from before it vouches for the rest; one from
//       after it does not
//   W8  the copy's proof counts only TAIL_LAG_WINDOW_MS short of itself: a proof 3 s past a roll leaves that bucket missing
// Real store, real facade, a held fake server, a fake push stream.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { installFakeBarsServer, OPEN } from './testing/fakeBarsServer'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const at = (h, m, s = 0) => (OPEN + ((h * 60 + m) - (9 * 60 + 30)) * 60 + s) * 1000   // ET wall clock on Tue 2026-11-10
const T = (h, m) => OPEN + ((h * 60 + m) - (9 * 60 + 30)) * 60                       // a bucket's start (unix s)
let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => {
  fakeDb._clear()
  vi.useFakeTimers()
  localStorage.setItem('barspack.version', 'test')
})
afterEach(() => { vi.useRealTimers(); localStorage.removeItem('barspack.version') })

async function boot(mode = 'ok') {
  vi.resetModules()
  const server = installFakeBarsServer({ modeFor: () => mode })
  const { createBarStore } = await import('./index')
  const P = await import('./prefetch')
  const stream = fakeStream()
  stream.st.delivering = false                                         // a quiet name: the stream sends it nothing
  const store = createBarStore({
    stream, candle: fakeCandle(), prices: fakePrices(), pushEnabled: () => true,
    isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
  })
  const pf = P.createPrefetch({ store, tickerMeta: () => {}, extended: () => false, visible: () => true, random: () => 0, deepNeighbors: () => false })
  return { server, store, stream, P, pf, k: (sym) => pf.keyFor(sym, '1') }
}
const tick = (ms) => vi.advanceTimersByTimeAsync(ms)
async function serve(w, ms) {
  for (let t = 0; t < ms; t += 10) {
    await tick(10)
    for (const c of w.server.open()) c.respond()
    await w.server.flush()
  }
}
let sel = 0
/** The quiet row: warmed at 10:00:50 (its copy ends at 10:00), riding the stream as a row ahead. */
async function quietRow(w) {
  w.pf.prefetchBars(['AAA'], '1', { urgent: true })
  await serve(w, 200)
  const hold = w.pf.createNeighborHold()
  for (let i = 0; i < 2; i++) hold.set(['ZZZ', 'AAA'], '1', { tail: ['AAA'], live: ['AAA'], selected: `S${++sel}` })
  expect(w.stream.ahead(), 'the row does not ride the stream').toEqual(['AAA:1'])
  return hold
}
const proof = (w, p) => w.stream.st.proof.set('AAA:1', { since: at(9, 59, 30), through: at(10, 2, 0), lastBarT: null, ...p })

describe('rule a takes the server\'s no-trade watermark as a second source', () => {
  it('W1 a quiet copy the server vouches for through the roll is current, without delivering and without a request', async () => {
    vi.setSystemTime(at(10, 0, 50))
    const w = await boot()
    const hold = await quietRow(w)
    proof(w)
    vi.setSystemTime(at(10, 2, 31))                                    // M = 10:01; the server states 10:02 from 10:02:30
    expect(w.pf.peekDisplayable('AAA', '1'), 'a quiet copy the server vouched for waited').toBe(true)
    const n0 = w.server.calls.length
    let out = 'pending'
    w.pf.prepareForDisplay('AAA', '1').then((o) => { out = o })
    await tick(20)
    await w.server.flush()
    expect(out).toBe('current')
    expect(w.server.calls.slice(n0).filter((c) => c.q.sym === 'AAA').length).toBe(0)
    hold.clear()
    w.store.dispose()
  })

  it('W2 a statement that began after the first bucket the copy lacks (10:00) opened vouches for nothing: behind', async () => {
    vi.setSystemTime(at(10, 0, 50))
    const w = await boot()
    const hold = await quietRow(w)
    proof(w, { since: at(10, 0, 0) + 1 })
    vi.setSystemTime(at(10, 2, 31))
    expect(w.pf.peekDisplayable('AAA', '1')).toBe(false)
    hold.clear()
    w.store.dispose()
  })

  it('W3 a statement that stops before the roll (10:02) does not cover the newest closed bucket: behind', async () => {
    vi.setSystemTime(at(10, 0, 50))
    const w = await boot()
    const hold = await quietRow(w)
    proof(w, { through: at(10, 1, 0) })
    vi.setSystemTime(at(10, 2, 31))
    expect(w.pf.peekDisplayable('AAA', '1')).toBe(false)
    hold.clear()
    w.store.dispose()
  })

  it('W4 a frame came for 10:01, which the copy lacks: behind', async () => {
    vi.setSystemTime(at(10, 0, 50))
    const w = await boot()
    const hold = await quietRow(w)
    proof(w, { lastBarT: T(10, 1) * 1000 })
    vi.setSystemTime(at(10, 2, 31))
    expect(w.pf.peekDisplayable('AAA', '1')).toBe(false)
    hold.clear()
    w.store.dispose()
  })

  it('W5 no statement (an older server): behind, exactly as before', async () => {
    vi.setSystemTime(at(10, 0, 50))
    const w = await boot()
    const hold = await quietRow(w)
    vi.setSystemTime(at(10, 2, 31))
    expect(w.pf.peekDisplayable('AAA', '1')).toBe(false)
    hold.clear()
    w.store.dispose()
  })

  it('W6 inside RULE_A_MARGIN_MS of the roll: behind even with a statement through it', async () => {
    vi.setSystemTime(at(10, 0, 50))
    const w = await boot()
    const hold = await quietRow(w)
    proof(w)
    vi.setSystemTime(at(10, 2, 0) + w.P.RULE_A_MARGIN_MS - 100)
    expect(w.pf.peekDisplayable('AAA', '1')).toBe(false)
    hold.clear()
    w.store.dispose()
  })

  it('W7 a thin copy: the bucket its own proof ends in is the first it lacks; a statement from before it covers the rest', async () => {
    vi.setSystemTime(at(10, 0, 50))
    const w = await boot('thin:15')                                    // rows end 09:45, verified_through = 10:00:50
    const hold = await quietRow(w)
    expect(w.store.peek(w.k('AAA')).bars.at(-1).t).toBeLessThan(T(9, 50))
    proof(w, { since: at(9, 59, 30) })                                 // the stream joined before 10:00 opened
    vi.setSystemTime(at(10, 2, 31))
    expect(w.pf.peekDisplayable('AAA', '1'), 'a thin copy the two proofs cover waited').toBe(true)
    proof(w, { since: at(10, 0, 30) })                                 // joined inside 10:00: that bucket is not covered
    expect(w.pf.peekDisplayable('AAA', '1')).toBe(false)
    hold.clear()
    w.store.dispose()
  })

  it('W8 the copy proof counts TAIL_LAG_WINDOW_MS short of itself: 3 s past the 10:01 roll, 10:00 is still missing', async () => {
    vi.setSystemTime(at(10, 1, 3))
    const w = await boot('thin:15')                                    // verified_through = 10:01:03
    const hold = await quietRow(w)
    proof(w, { since: at(10, 0, 30) })                                 // covers 10:01 on, not 10:00
    vi.setSystemTime(at(10, 2, 31))
    expect(w.pf.peekDisplayable('AAA', '1'), 'a proof stamped just past the roll vouched for the bucket it closed').toBe(false)
    hold.clear()
    w.store.dispose()
  })

  it('W9 (review N1) a statement that began at the very instant the first missing bucket opened does not count; a second before does', async () => {
    vi.setSystemTime(at(10, 0, 50))
    const w = await boot()
    const hold = await quietRow(w)
    proof(w, { since: at(10, 0, 0) })                                  // exactly 10:00:00.000
    vi.setSystemTime(at(10, 2, 31))
    expect(w.pf.peekDisplayable('AAA', '1'), 'a statement from the boundary instant vouched for the bucket').toBe(false)
    proof(w, { since: at(10, 0, 0) - w.P.PROOF_EDGE_GUARD_MS })
    expect(w.pf.peekDisplayable('AAA', '1')).toBe(true)
    hold.clear()
    w.store.dispose()
  })
})
