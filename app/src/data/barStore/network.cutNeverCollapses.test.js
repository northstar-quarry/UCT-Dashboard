// THIRTY ROWS ARE NEVER A CHART (2026-12-10, review of #4539). A whole device copy's tail asks only the newest EDGE_TAIL_BARS
// rows. When that answer names another history (a corrected W / M: the copy carries the history_rev it was proven at), it
// replaces everything held; its sealed history lands with it, unless that fails, is partial or hangs: then the 30 rows
// landed alone and the chart collapsed to 30 bars.
//   C1 (red first) whatever the sealed history does, the chart never shows fewer bars than it held, and ends on the server's
//   C2 the whole page fails too: the copy stays as it was, and the key asks again
//   C3 CONTROL the same history: 30 rows, never the whole page, the copy's older rows kept
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createRegistry } from './registry'
import { createNetwork, EDGE_TAIL_BARS } from './network'
import { keyOf, ACTION } from './types'
import { fullBarsFor } from '../../utils/barsBackfill'

const T0 = Date.UTC(2026, 10, 10, 15, 0)                     // Tue 2026-11-10 10:00 ET
const REV = 1796322044598
const N = 90                                                 // a thin ticker: 90 weeks
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(T0); localStorage.removeItem('uct.barsHistory.enabled'); localStorage.setItem('uct.barsHistory.bucket', '5') })
afterEach(() => { vi.useRealTimers(); localStorage.removeItem('uct.barsHistory.enabled'); localStorage.removeItem('uct.barsHistory.bucket') })

const unix = (iso) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 1000
const weeks = Array.from({ length: N }, (_, i) => new Date((unix('2026-11-13') - (N - 1 - i) * 7 * 86400) * 1000).toISOString().slice(0, 10))
const bar = (t, c) => ({ t, o: c, h: c + 1, l: c - 1, c, v: 10 })

function world({ rev = REV + 1, sealed, page = true }) {
  const calls = []
  const request = vi.fn((url) => {
    calls.push(url)
    if (url.startsWith('/api/bars-history/')) return sealed()
    const n = Number(/[?&]bars=(\d+)/.exec(url)[1])
    if (n > EDGE_TAIL_BARS && !page) return Promise.reject(new Error('502'))
    return Promise.resolve({ ticker: 'SIM', tf: 'W', contract: 2, cache_key: 'k', history_rev: rev, series_rev: 1, bars: weeks.slice(-n).map((t) => bar(t, rev === REV ? 100 : 200)) })
  })
  const registry = createRegistry({ ctx: () => ({ nowMs: Date.now() }) })
  const key = keyOf({ sym: 'SIM', tf: 'W' })
  registry.dispatch(key, { type: ACTION.DEVICE_HIT, key, gen: registry.getSnapshot(key).gen,
    payload: { sym: 'SIM', bars: weeks.map((d) => bar(unix(d), 100)), saved_at: T0, through: unix('2026-11-10'), history_rev: REV } })
  const net = createNetwork({ registry, request, isHidden: () => false, onVisible: () => () => {}, wholeHistory: (k) => registry.peek(k)?.bars?.[0]?.t <= unix(weeks[0]) })
  const seen = []
  const count = (s) => (s?.bars?.length ?? 0) + (s?.developing ? 1 : 0)
  registry.subscribe(key, () => seen.push(count(registry.peek(key))))
  return { calls, registry, net, key, seen, count: () => count(registry.peek(key)), first: () => registry.peek(key).bars[0] }
}
const SEALED = {
  'fails': () => Promise.reject(new Error('502')),
  'is partial': () => Promise.resolve({ ticker: 'SIM', tf: 'W', sealed: true, partial: true, bars: weeks.slice(-40, -1).map((t) => bar(t, 200)) }),
  'is not sealed': () => Promise.resolve({ ticker: 'SIM', tf: 'W', sealed: false, bars: [] }),
  'hangs': () => new Promise(() => {}),
}
/** the switch's own ask (it knows the view's cover), then the chart */
const go = (w) => { w.net.fetchOnce(w.key, { priority: 'urgent', depth: fullBarsFor('W'), cover: 900 }).catch(() => {}); w.net.start(w.key, { depth: fullBarsFor('W') }); return w }
const tails = (w) => w.calls.filter((u) => !u.startsWith('/api/bars-history/')).map((u) => Number(/[?&]bars=(\d+)/.exec(u)[1]))

describe('a cut tail of another history', () => {
  for (const [label, sealed] of Object.entries(SEALED)) {
    it(`C1 the sealed history ${label}: never fewer bars than were shown`, async () => {
      const w = go(world({ sealed }))
      expect(w.count(), 'NON-VACUITY').toBe(N)
      await vi.advanceTimersByTimeAsync(12_000)
      expect(tails(w)[0], 'NON-VACUITY: the tail was cut').toBe(EDGE_TAIL_BARS)
      expect(Math.min(N, ...w.seen)).toBe(N)
      expect([w.count(), w.first().o, w.registry.peek(w.key).historyRev]).toEqual([N, 200, REV + 1])
    })
  }
  it('C2 the whole page fails too: the copy stays, and the key asks again', async () => {
    const w = go(world({ sealed: SEALED.fails, page: false }))
    await vi.advanceTimersByTimeAsync(30_000)
    expect([Math.min(N, ...w.seen), w.count(), w.first().o]).toEqual([N, N, 100])
    expect(tails(w).filter((n) => n === EDGE_TAIL_BARS).length).toBeGreaterThan(1)
  })
  it('C3 CONTROL the same history: only small requests, the older rows kept', async () => {
    const w = go(world({ rev: REV, sealed: SEALED.fails }))
    await vi.advanceTimersByTimeAsync(2_000)
    expect([...new Set(tails(w))]).toEqual([EDGE_TAIL_BARS])
    expect([w.count(), w.first().o]).toEqual([N, 100])
  })
})
