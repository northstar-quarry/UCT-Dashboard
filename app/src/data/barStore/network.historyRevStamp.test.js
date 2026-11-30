// ⛔⛔ (2026-11-30, the lead's decision) A REWRITTEN HISTORY IS NEVER JOINED FROM A STALE EDGE COPY. /api/bars-history is cached
// immutable for a year under a URL that does not move when a server-side repair rewrites the series; the body now names its
// history_rev (api/routers/bars.py serve_bars_history), and network._historyJob refuses a body of another rev than the
// entry's known one and re-asks the SAME request with `&v=<entry rev>` (a fresh URL). The URL itself is unchanged, so the
// prime, the job and the prewarm sweep still ask the one URL a cold member meets warmed at the edge.
//   R1 (red first) a stale body (rev 6 under an entry at 7): never joined, re-asked with &v=7, whose rows join
//   R2 matching revs: one history request, no re-ask
//   R3 a body with NO rev (an edge copy from before the stamp) under a known entry rev: re-asked with &v=
//   R4 a cold first view: the prime's URL is the job's URL (one request) and carries no `v` (the prewarm's URL)
//   R5 no paint of stale rows: while the re-ask is out, the entry holds only the tail's rows
//   R6 an entry with no rev yet: the body is joined and stamps its rev on the entry (a later answer of another rev is then
//      a RISEN history: the reducer's own replace path)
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
  const request = vi.fn(async (url) => {
    if (url.startsWith('/api/bars-history/')) { histUrls.push(url); return hist(url, histUrls.length - 1) }
    const n = Number(/[?&]bars=(\d+)/.exec(url)[1])
    return { ticker: 'SIM', tf: 'D', bars: weekdays(Math.min(n, 3001), '2026-11-10').map((t) => bar(t)), ...(tailRev != null ? { history_rev: tailRev } : {}) }
  })
  const registry = createRegistry({ ctx: () => ({ nowMs: Date.now() }) })
  const net = createNetwork({ registry, request, isHidden: () => false, onVisible: () => () => {} })
  const key = keyOf({ sym: 'SIM', tf: 'D' })
  registry.acquire(key)
  return { net, registry, key, histUrls }
}
const body = (rev, n = 3000) => ({ ticker: 'SIM', tf: 'D', sealed: true, last_sealed: '2026-11-09',
  bars: weekdays(n, '2026-11-09').map((t) => bar(t)), ...(rev !== undefined ? { history_rev: rev } : {}) })

describe('the history body names its history: a stale edge copy is refused and re-asked with &v=', () => {
  it('R1 a stale body (rev 6 under an entry at 7): never joined; the same request again with &v=7 joins', async () => {
    const w = world({ hist: (url) => (/[?&]v=7(&|$)/.test(url) ? body(7) : body(6)) })
    w.net.fetchOnce(w.key, { depth: fullBarsFor('D') })
    await vi.advanceTimersByTimeAsync(100)
    expect(w.histUrls).toHaveLength(2)
    expect(w.histUrls[0], 'the first ask is the plain URL').not.toMatch(/[?&]v=/)
    expect(w.histUrls[1]).toBe(`${w.histUrls[0]}&v=7`)
    expect(w.registry.getSnapshot(w.key).depth).toBe(3000)
    expect(w.net.deepPending(w.key)).toBe(false)
  })

  it('R2 matching revs: one history request, no re-ask', async () => {
    const w = world({ hist: () => body(7) })
    w.net.fetchOnce(w.key, { depth: fullBarsFor('D') })
    await vi.advanceTimersByTimeAsync(100)
    expect(w.histUrls).toHaveLength(1)
    expect(w.registry.getSnapshot(w.key).depth).toBe(3000)
  })

  it('R3 a body with no rev (an edge copy from before the stamp) under a known entry rev: re-asked with &v=', async () => {
    const w = world({ hist: (url) => (/[?&]v=7/.test(url) ? body(7) : body(undefined)) })
    w.net.fetchOnce(w.key, { depth: fullBarsFor('D') })
    await vi.advanceTimersByTimeAsync(100)
    expect(w.histUrls).toHaveLength(2)
    expect(w.histUrls[1]).toMatch(/&v=7$/)
    expect(w.registry.getSnapshot(w.key).depth).toBe(3000)
  })

  it('R4 a cold first view: the prime URL is the job URL (taken, one request), and carries no v (the prewarm URL)', async () => {
    const w = world({ hist: () => body(7) })
    w.net.deepPrime(w.key, { priority: 'visible', want: true })
    w.net.fetchOnce(w.key, { depth: fullBarsFor('D') })
    await vi.advanceTimersByTimeAsync(100)
    expect(w.histUrls, 'the job asked again instead of taking the prime').toHaveLength(1)
    // the prewarm sweep (api/services/history_prewarm.py) asks /api/bars-history/{sym}?tf={tf}&bars={full}&d={d}&r={rev}
    expect(w.histUrls[0]).toBe(barsHistoryUrl('SIM', 'D', '2026-11-09'))
    expect(w.histUrls[0]).toMatch(/^\/api\/bars-history\/SIM\?tf=D&bars=\d+&d=2026-11-09&r=[^&]+$/)
  })

  it('R5 no paint of stale rows: while the re-ask is out, the entry holds only the tail rows', async () => {
    let release
    const w = world({ hist: (url) => (/[?&]v=7/.test(url) ? new Promise((r) => { release = () => r(body(7)) }) : body(6)) })
    w.net.fetchOnce(w.key, { depth: fullBarsFor('D') })
    await vi.advanceTimersByTimeAsync(100)
    expect(w.histUrls).toHaveLength(2)
    const held = w.registry.getSnapshot(w.key).depth
    expect(held, 'the stale (rev 6) rows were joined').toBeLessThan(3000)
    release()
    await vi.advanceTimersByTimeAsync(50)
    expect(w.registry.getSnapshot(w.key).depth).toBe(3000)
  })

  it('R6 an entry with no rev yet: the body is joined and stamps its rev on the entry', async () => {
    const w = world({ tailRev: null, hist: () => body(6) })
    w.net.fetchOnce(w.key, { depth: fullBarsFor('D') })
    await vi.advanceTimersByTimeAsync(100)
    expect(w.histUrls, JSON.stringify({ u: w.histUrls, rev: w.registry.getSnapshot(w.key).historyRev })).toHaveLength(1)
    expect(w.registry.getSnapshot(w.key).depth).toBe(3000)
    expect(w.registry.getSnapshot(w.key).historyRev, 'a later answer of another rev could not replace these rows').toBe(6)
  })
})
