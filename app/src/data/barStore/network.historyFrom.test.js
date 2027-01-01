// ⭐ (2026-12-10) A YOUNG LISTING'S WEEKLY / MONTHLY CHART NEVER WAITS FOR A HISTORY THAT ADDS NOTHING. The switch holds a D/W/M
// chart while its deep history is due (network.deepPending), and only that history's answer said "nothing older": an edge
// MISS built at the origin (TSPA W, 288 rows, every week since its listing: 4.04 s). The server's own answer now states
// where the series starts where its sealed-history rule PROVES it (`history_from`, api/routers/bars `_stamp_history_from`);
// held rows that reach back to it settle the depth on that answer.
//   H1 (red first) the tail answer states the series' first row and holds it: the depth is settled, with the history out
//   H2 CONTROL the same answer without the statement: due until the history says so (as before)
//   H3 CONTROL the statement names an OLDER row than the rows held (a tail of an old name): still due
//   H5 an unreadable statement is none   H6 an entry rebuilt shorter is due again
//   H7, H8 (2026-12-31) `historySettled`, the range press's proof: the statement, or the history's own whole answer; never a partial one
//   H9, H10 (review of #7029) `historyComing`: older rows still to come though no read may be out (a failed history's full read, a first partial)
// Real network module over a fake request; synthetic prices.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createRegistry } from './registry'
import { createNetwork, PARTIAL_RETRY_MS } from './network'
import { keyOf } from './types'
import { fullBarsFor } from '../../utils/barsBackfill'

const T0 = Date.UTC(2026, 10, 10, 15, 0)   // Tue 2026-11-10 10:00 ET
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(T0); localStorage.removeItem('uct.barsHistory.enabled'); localStorage.setItem('uct.barsHistory.bucket', '5') })
afterEach(() => { vi.useRealTimers(); localStorage.removeItem('uct.barsHistory.enabled'); localStorage.removeItem('uct.barsHistory.bucket') })

function months(n, last) {
  const out = []
  const d = new Date(`${last}T00:00:00Z`)
  while (out.length < n) { out.push(d.toISOString().slice(0, 10)); d.setUTCMonth(d.getUTCMonth() - 1) }
  return out.reverse()
}
const bar = (t) => ({ t, o: 100, h: 101, l: 99, c: 100, v: 10 })
const N = 80
const FIRST = months(N, '2026-11-01')[0]

function world({ from = FIRST, history = () => new Promise(() => {}), full = null } = {}) {
  let split = false   // (the full read: a tail asked once the history answered)
  let fulls = 0
  const request = vi.fn(async (url) => {
    if (url.startsWith('/api/bars-history/')) { const out = await history(); split = true; return out }      // (by default the edge MISS: still out)
    if (full && split) { fulls++; return full() }
    const n = Number(/[?&]bars=(\d+)/.exec(url)[1])
    return { ticker: 'YNG', tf: 'M', bars: months(Math.min(n, N), '2026-11-01').map(bar), ...(from ? { history_from: from } : {}) }
  })
  const registry = createRegistry({ ctx: () => ({ nowMs: Date.now() }) })
  const net = createNetwork({ registry, request, isHidden: () => false, onVisible: () => () => {} })
  const key = keyOf({ sym: 'YNG', tf: 'M' })
  registry.acquire(key)
  const hist = () => request.mock.calls.filter(([u]) => u.startsWith('/api/bars-history/')).length
  // the switch's prepare: its prime, and its tail at the first page (a warm's, or the cover fallback's: the rows in hand)
  const ask = async () => {
    net.deepPrime(key, { priority: 'visible', want: true })
    net.fetchOnce(key, { priority: 'visible' })
    await vi.advanceTimersByTimeAsync(20)
  }
  return { registry, net, key, hist, ask, fulls: () => fulls }
}

describe('a D/W/M answer that states where its series starts settles the depth', () => {
  it('H1 every row the series has is held: nothing more is coming, with the history still out', async () => {
    const w = world()
    const woke = vi.fn()
    w.net.subscribeSettled(w.key, woke)
    const joined = w.net.deepJoined(w.key, 4000)
    await w.ask()
    expect(w.registry.peek(w.key).bars.length, 'non-vacuity: the answer landed').toBe(N - 1)
    expect(w.hist(), 'non-vacuity: the history is out').toBe(1)
    expect(w.net.deepPending(w.key), 'the hold still waits for a history that adds nothing').toBe(false)
    expect(woke, 'the waiting hold was not woken').toHaveBeenCalled()
    expect(await joined).toBe(true)
  })
  it('H2 CONTROL: no statement: due until the history says so', async () => {
    const w = world({ from: null })
    await w.ask()
    expect(w.registry.peek(w.key).bars.length).toBe(N - 1)
    expect(w.net.deepPending(w.key)).toBe(true)
  })
  it('H3 CONTROL: the series starts before the rows held: due', async () => {
    const w = world({ from: '1998-02-01' })
    await w.ask()
    expect(w.net.deepPending(w.key)).toBe(true)
  })
  it('H5 an unreadable statement is none', async () => {
    const w = world({ from: 'never' })
    await w.ask()
    expect(w.net.deepPending(w.key)).toBe(true)
  })
  it('H6 CONTROL: an entry rebuilt shorter than the series is due again (the proof is of the rows held)', async () => {
    const w = world()
    w.net.fetchOnce(w.key, { priority: 'visible', depth: fullBarsFor('M') || 0 })
    await vi.advanceTimersByTimeAsync(20)
    expect(w.net.deepPending(w.key)).toBe(false)
    w.registry.invalidate?.(w.key, 'test')
    const s = w.registry.getSnapshot(w.key)
    w.registry.dispatch(w.key, { key: w.key, gen: s.gen, type: 'rest-full', payload: { ticker: 'YNG', tf: 'M', cache_key: 'other', bars: months(30, '2026-11-01').map(bar) } })
    expect(w.registry.peek(w.key).bars.length, 'non-vacuity: shorter now').toBeLessThan(N - 1)
    expect(w.net.deepPending(w.key)).toBe(true)
    expect(w.net.historySettled(w.key), 'the proof outlived the rows it was of').toBe(false)
  })
  it('H7 the stated start settles it although no history joined (historyComplete never comes); without the statement it is not', async () => {
    const w = world()
    expect(w.net.historySettled(w.key), 'no rows').toBe(false)
    await w.ask()
    expect(w.net.historyComplete(w.key), 'non-vacuity: no other proof').toBe(false)
    expect(w.net.historySettled(w.key)).toBe(true)
    const no = world({ from: null })
    await no.ask()
    expect(no.net.historySettled(no.key)).toBe(false)
  })
  it.each([
    ['whole', null, {}, true], ['partial', null, { partial: true }, false], ['failed', null, { sealed: false }, false],
    ['partial, after a stated start', FIRST, { partial: true }, false], ['failed, after a stated start', FIRST, { sealed: false }, false],
  ])('H8 the history answers %s', async (_n, from, more, want) => {
    const w = world({ from, history: async () => ({ ticker: 'YNG', tf: 'M', sealed: true, bars: months(N, '2026-11-01').slice(0, -1).map(bar), ...more }) })
    w.net.fetchOnce(w.key, { priority: 'visible', depth: fullBarsFor('M') || 0 })
    await vi.advanceTimersByTimeAsync(200)
    expect(w.hist(), 'non-vacuity: it was asked').toBeGreaterThan(0)
    expect(w.net.historySettled(w.key)).toBe(want)
  })

  // `full`: what the full read a failed history queues is answered
  it.each([
    ['whole', {}, null, false], ['partial', { partial: true }, null, true],
    ['failed, the full read still out', { sealed: false }, () => new Promise(() => {}), true],
    ['failed, the full read refused under load', { sealed: false }, () => Promise.reject(Object.assign(new Error('503'), { status: 503 })), true],
    ['failed, the full read failed too (it is asked again)', { sealed: false }, () => Promise.reject(Object.assign(new Error('500'), { status: 500 })), true],
    ['failed, the full read answered', { sealed: false }, null, false],
  ])('H9 older rows still to come: the history %s', async (_n, more, full, want) => {
    const w = world({ from: null, full, history: async () => ({ ticker: 'YNG', tf: 'M', sealed: true, bars: months(N, '2026-11-01').slice(0, -1).map(bar), ...more }) })
    expect(w.net.historyComing(w.key), 'before anything was asked').toBe(false)
    w.net.fetchOnce(w.key, { priority: 'visible', depth: fullBarsFor('M') || 0 })
    await vi.advanceTimersByTimeAsync(200)
    expect(w.hist(), 'non-vacuity: it was asked').toBeGreaterThan(0)
    if (full) expect(w.fulls(), 'non-vacuity: the full read was asked').toBeGreaterThan(0)
    expect(w.net.historyComing(w.key)).toBe(want)
  })
  it('H10 a second partial answer: its next ask is too far off for a press to wait for', async () => {
    const w = world({ from: null, history: async () => ({ ticker: 'YNG', tf: 'M', sealed: true, partial: true, bars: months(N, '2026-11-01').slice(0, -1).map(bar) }) })
    w.net.fetchOnce(w.key, { priority: 'visible', depth: fullBarsFor('M') || 0 })
    await vi.advanceTimersByTimeAsync(200)
    const asked = w.hist()
    expect(w.net.historyComing(w.key)).toBe(true)
    await vi.advanceTimersByTimeAsync(PARTIAL_RETRY_MS[0] + 200)
    expect(w.hist(), 'non-vacuity: it was asked again').toBeGreaterThan(asked)
    expect(w.net.historyComing(w.key)).toBe(false)
    expect(w.net.historySettled(w.key), 'and it is no proof').toBe(false)
  })
})
