// ⛔⛔ (2026-12-02, cloud speed rig 46899862966, instrumented, master and perf/tf-press-store alike)
// A LIST'S WARM NEVER PUSHES OUT THE SHOWN SYMBOL'S PRIMED HISTORY, AND NEVER ASKS A HISTORY IT ALREADY FETCHED.
// Measured: the first W -> 1M press was held 0.9 - 3.6 s in 8 of 8 passes. The pressed symbol's monthly history had been
// primed ~2 s before; at the press its prime was gone (`prime0`) and the press asked it again. And one history URL was
// asked up to 12 times in a pass (`/api/bars-history` n 137 - 160 for ~70 distinct URLs).
//
// The cause, reproduced here over the real network module: `deepPrimes` keeps DEEP_PRIME_MAX (16) primed answers and
// dropped the OLDEST when full. A watchlist press warms its neighbour rows at `grid` (12 - 30 histories), more than 16:
//   1. the shown symbol's own prime, asked first, was the one dropped;
//   2. the next warm of the same rows found the first ones gone and asked them again, and each of those dropped the next:
//      every row asked again on every press.
// The rule (network `_evictPrimes`): the worst rank leaves first, the oldest within a rank; a prime that left is
// remembered once it answers, and a list's warm of it inside the TTL asks nothing.
//   K1 (red first) the shown symbol's prime, then a list of 20: the shown symbol's prime is still there at its press
//   K2 (red first) the same 20 rows warmed again: no history is asked twice
//   K3 (red first) ...whichever rank the prime was RAISED to counts, not the one it was asked at
//   C1 CONTROL: a display's own ask of a row whose prime left DOES ask (the memory is the list's alone)
//   C2 CONTROL: a row whose pushed-out request FAILED is asked again by the list
//   C3 CONTROL: the memory lasts DEEP_PRIME_TTL_MS, no longer
//   C4 CONTROL: the harness can see a repeat (a list of 20 distinct rows sends 20 requests, once each)
// All prices are synthetic.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createRegistry } from './registry'
import { createNetwork, LIST_DEEP_YIELD_MAX_MS, DEEP_PRIME_MAX, DEEP_PRIME_TTL_MS } from './network'
import { keyOf } from './types'

const T0 = Date.UTC(2026, 10, 10, 15, 0)   // Tue 2026-11-10 10:00 ET
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(T0); localStorage.removeItem('uct.barsHistory.enabled'); localStorage.setItem('uct.barsHistory.bucket', '5') })
afterEach(() => { vi.useRealTimers(); localStorage.removeItem('uct.barsHistory.enabled'); localStorage.removeItem('uct.barsHistory.bucket') })

const ROWS = Array.from({ length: 20 }, (_, i) => `ROW${String.fromCharCode(65 + i)}`)

function world({ failing = new Set() } = {}) {
  const calls = []
  const request = vi.fn(async (url, { priority, signal } = {}) => {
    calls.push({ url, priority })
    if (signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' })
    const sym = /\/api\/bars-history\/([^?/]+)/.exec(url)?.[1]
    if (sym && failing.has(sym)) throw Object.assign(new Error('500'), { status: 500 })
    return { ticker: sym, tf: 'D', sealed: true, last_sealed: '2026-11-09', bars: [{ t: '2026-11-09', o: 1, h: 2, l: 1, c: 2, v: 10 }] }
  })
  const registry = createRegistry({ ctx: () => ({ nowMs: Date.now() }) })
  const net = createNetwork({ registry, request, promote: () => 0, isHidden: () => false, onVisible: () => () => {} })
  const key = (sym) => keyOf({ sym, tf: 'D' })
  const hist = () => calls.filter((c) => c.url.startsWith('/api/bars-history/')).map((c) => /bars-history\/([^?/]+)/.exec(c.url)[1])
  /** a list's warm of its neighbour rows (prefetch `_warmFromEdge`): each row's deep history at `grid` */
  const listWarms = async (rows = ROWS) => {
    for (const s of rows) net.deepPrime(key(s), { priority: 'grid' })
    await vi.advanceTimersByTimeAsync(LIST_DEEP_YIELD_MAX_MS + 50)
  }
  return { calls, net, key, hist, listWarms }
}
const count = (list, s) => list.filter((x) => x === s).length

describe('a full prime map drops the worst rank first, and a list never asks a history it fetched', () => {
  it('the list is larger than the map (the premise of every case below)', () => {
    expect(ROWS.length).toBeGreaterThan(DEEP_PRIME_MAX)
  })

  it('C4 CONTROL: a list of 20 distinct rows sends 20 history requests, once each', async () => {
    const w = world()
    await w.listWarms()
    expect(w.hist().slice().sort()).toEqual(ROWS.slice().sort())
  })

  it('K1 the shown symbol primed its history, then the list warmed 20 rows: the press finds the prime, nothing is asked again', async () => {
    const w = world()
    w.net.deepPrime(w.key('SHOWN'), { priority: 'visible' })
    await vi.advanceTimersByTimeAsync(20)
    expect(count(w.hist(), 'SHOWN')).toBe(1)
    await w.listWarms()
    // the press: the shown chart asks its history (useBarSnapshotBars `_askDeepKey`)
    const got = w.net.deepPrime(w.key('SHOWN'), { priority: 'visible', want: true })
    await vi.advanceTimersByTimeAsync(20)
    await expect(got).resolves.toBe(true)
    expect(count(w.hist(), 'SHOWN'), 'the list pushed the shown symbol\'s prime out and its press asked again').toBe(1)
  })

  it('K2 the same 20 rows warmed again (the next press of the list): no history is asked twice', async () => {
    const w = world()
    await w.listWarms()
    await w.listWarms()
    await w.listWarms()
    const h = w.hist()
    expect(h.length, `asked again: ${ROWS.filter((s) => count(h, s) > 1).join(' ')}`).toBe(ROWS.length)
  })

  it('K3 a prime asked at `grid` and RAISED to `visible` by a display is kept as a visible one', async () => {
    const w = world()
    w.net.deepPrime(w.key('SHOWN'), { priority: 'grid' })
    w.net.deepPrime(w.key('SHOWN'), { priority: 'visible', want: true })   // the display joins and raises it
    await vi.advanceTimersByTimeAsync(20)
    expect(count(w.hist(), 'SHOWN')).toBe(1)
    await w.listWarms()
    w.net.deepPrime(w.key('SHOWN'), { priority: 'visible', want: true })
    await vi.advanceTimersByTimeAsync(20)
    expect(count(w.hist(), 'SHOWN')).toBe(1)
  })

  it('C1 CONTROL: a display asking a row whose prime was pushed out DOES ask (the HTTP cache answers it)', async () => {
    const w = world()
    await w.listWarms()
    const before = w.hist()
    const gone = ROWS.filter((s) => count(before, s) === 1).slice(0, ROWS.length - DEEP_PRIME_MAX)   // the oldest left
    const got = w.net.deepPrime(w.key(gone[0]), { priority: 'visible', want: true })
    await vi.advanceTimersByTimeAsync(20)
    await expect(got).resolves.toBe(true)
    expect(count(w.hist(), gone[0])).toBe(2)
  })

  it('C2 CONTROL: a pushed-out request that FAILED is not remembered: the list asks it again', async () => {
    const w = world({ failing: new Set([ROWS[0]]) })
    await w.listWarms()
    expect(count(w.hist(), ROWS[0])).toBe(1)
    await w.listWarms()
    expect(count(w.hist(), ROWS[0])).toBe(2)
  })

  it('C3 CONTROL: the memory of a pushed-out answer lasts DEEP_PRIME_TTL_MS, no longer', async () => {
    const w = world()
    await w.listWarms()
    await vi.advanceTimersByTimeAsync(DEEP_PRIME_TTL_MS + 1000)
    await w.listWarms()
    expect(w.hist().length).toBe(2 * ROWS.length)
  })
})
