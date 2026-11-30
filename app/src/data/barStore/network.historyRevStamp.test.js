// (#3415, review) THE HISTORY BODY'S history_rev IS NOT COMPARED, NOR ADOPTED, ON THE CLIENT (held). /api/bars-history is
// served by the WORKER's store and the tail by bars-api: their history_revs are different stores' counters, not comparable,
// so a comparison would re-ask or reset at random. The server stamps its body (serve_bars_history) for a store-independent
// identity still to be chosen (adj_basis and/or a repair epoch); until then the client ignores the stamp.
//   R1 a body of another rev than the entry's is joined as it is: one request, no `&v=` re-ask
//   R2 a cold first view: the prime URL is the job URL (one request), the prewarm's format with r=3, no `v`
//   R3 (H1) a PARTIAL body carrying a rev, then a tail answer of another rev: no reset (the deep rows stay)
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createRegistry } from './registry'
import { createNetwork, barsHistoryUrl } from './network'
import { keyOf } from './types'
import { fullBarsFor } from '../../utils/barsBackfill'

const T0 = Date.UTC(2026, 10, 10, 15, 0)   // Tue 2026-11-10 10:00 ET
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(T0); localStorage.setItem('uct.barsHistory.enabled', '1') })
afterEach(() => { vi.useRealTimers(); localStorage.removeItem('uct.barsHistory.enabled') })

function weekdays(n, last) {
  const out = []
  const d = new Date(`${last}T00:00:00Z`)
  while (out.length < n) {
    const wd = d.getUTCDay()
    if (wd !== 0 && wd !== 6) out.push(d.toISOString().slice(0, 10))
    d.setUTCDate(d.getUTCDate() - 1)
  }
  return out.reverse()
}
const bar = (t, c = 100) => ({ t, o: c, h: c + 1, l: c - 1, c, v: 10 })

/** `tailRev`: the tail answer's history_rev (null: none); `hist(url, i)`: the i-th history body (a promise or value) */
function world({ tailRev = 7, hist }) {
  const histUrls = []
  let rev = tailRev
  const request = vi.fn(async (url) => {
    if (url.startsWith('/api/bars-history/')) { histUrls.push(url); return hist(url, histUrls.length - 1) }
    const n = Number(/[?&]bars=(\d+)/.exec(url)[1])
    return { ticker: 'SIM', tf: 'D', bars: weekdays(Math.min(n, 3001), '2026-11-10').map((t) => bar(t)), ...(rev != null ? { history_rev: rev } : {}) }
  })
  const registry = createRegistry({ ctx: () => ({ nowMs: Date.now() }) })
  const net = createNetwork({ registry, request, isHidden: () => false, onVisible: () => () => {} })
  const key = keyOf({ sym: 'SIM', tf: 'D' })
  registry.acquire(key)
  return { net, registry, key, histUrls, setTailRev: (x) => { rev = x } }
}
const body = (rev, n = 3000) => ({ ticker: 'SIM', tf: 'D', sealed: true, last_sealed: '2026-11-09',
  bars: weekdays(n, '2026-11-09').map((t) => bar(t)), ...(rev !== undefined ? { history_rev: rev } : {}) })

describe('the history body stamp is carried, not compared (held until a store-independent identity)', () => {
  it('R1 a body of another rev than the entry: joined as it is, one request, no &v= re-ask', async () => {
    const w = world({ hist: () => body(6) })
    w.net.fetchOnce(w.key, { depth: fullBarsFor('D') })
    await vi.advanceTimersByTimeAsync(100)
    expect(w.histUrls).toHaveLength(1)
    expect(w.histUrls[0]).not.toMatch(/[?&]v=/)
    expect(w.registry.getSnapshot(w.key).depth).toBe(3000)
    expect(w.registry.getSnapshot(w.key).historyRev, 'the entry took the other store\'s rev').toBe(7)
  })

  it('R2 a cold first view: the prime URL is the job URL (one request), the prewarm format with r=3 and no v', async () => {
    const w = world({ hist: () => body(7) })
    w.net.deepPrime(w.key, { priority: 'visible', want: true })
    w.net.fetchOnce(w.key, { depth: fullBarsFor('D') })
    await vi.advanceTimersByTimeAsync(100)
    expect(w.histUrls, 'the job asked again instead of taking the prime').toHaveLength(1)
    // the prewarm sweep (api/services/history_prewarm.py) asks /api/bars-history/{sym}?tf={tf}&bars={full}&d={d}&r={URL_REV}
    expect(w.histUrls[0]).toBe(barsHistoryUrl('SIM', 'D', '2026-11-09'))
    expect(w.histUrls[0]).toMatch(/^\/api\/bars-history\/SIM\?tf=D&bars=\d+&d=2026-11-09&r=3$/)
  })

  it('R3 (H1) a partial body carrying a rev, then a tail answer of another rev: no reset, the deep rows stay', async () => {
    const w = world({ tailRev: null, hist: () => ({ ...body(9), partial: true }) })
    w.net.fetchOnce(w.key, { depth: fullBarsFor('D') })
    await vi.advanceTimersByTimeAsync(100)
    const deep = w.registry.getSnapshot(w.key).depth
    expect(deep, 'the partial body joined').toBe(3000)
    expect(w.registry.getSnapshot(w.key).historyRev, 'a rev adopted from a partial body').toBeNull()
    w.setTailRev(7)
    w.net.kick(w.key)
    w.net.fetchOnce(w.key, { full: true })
    await vi.advanceTimersByTimeAsync(100)
    expect(w.registry.getSnapshot(w.key).depth, 'the tail of another rev reset the deep rows').toBeGreaterThanOrEqual(deep)
  })
})
