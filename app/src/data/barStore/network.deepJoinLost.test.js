// ⛔⛔ (2026-12-10, the 250-switch random-ticker sweep) A SWITCH NEVER WAITS FOR A HISTORY NOBODY WILL JOIN. Weekly and monthly
// charts of young listings (TSPA W, NCI W, DNMXU W, UWMC M, BOUT M) were held 4.04 s, HANDOFF_HANG_MS, on rows the server had
// already answered: the daily hold waits for "nothing more is coming" (network.deepPending), which only the JOIN of the deep
// history says, and the join was lost.
//   1. a hidden layer (the double buffer's shadow) holds the key; its tail queues the key's history JOB;
//   2. the switch's own deep prime finds that job out and joins it; its tail queues behind it;
//   3. the hidden layer is retargeted: `stop` aborts the job. The switch's prime asks again for itself and the answer
//      lands, but a prime only FETCHES. Nothing queued the job again: either the record outlived the abort with `histAsked`
//      still true (J1), or it went with the layer and the new one knows no view cover (J2, J3).
//   J1 (red first) the switch's tail rides the key when the layer leaves: the history is asked again after that tail
//   J2 (red first) the record goes with the layer: the switch's own history is joined when it lands
//   J3 (red first) a key a warm answered (no cover asked), then a display waits on its history: joined
//   C1 CONTROL a list's prime (nobody waits on the join) joins nothing: its key's history job is a chart's to queue
//   C2 CONTROL the waiting display gave up before its history landed: nothing is joined
//   C3 CONTROL a history that fails is not asked over and over: nothing loops
//   C4 CONTROL a key with no rows: the history that lands waits for the tail (there is nothing to join into)
//   K1 (red first, the 2026-12-10 market-hours sweep) the layer that asked leaves while a display waits: its answer still counts,
//      DEEP_WANT_MS at most
//   K3 (red first) the backup page leaves at the rank of whoever waits
//   K2 CONTROL nobody waits, or the entry is evicted: forgotten with the record, as ever
// The lane fake is network.historyRankRaise.test.js's: a held rank waits for good. All prices are synthetic.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createRegistry } from './registry'
import { createNetwork, DEEP_WANT_MS, EDGE_FALLBACK_MS } from './network'
import { keyOf } from './types'
import { fullBarsFor } from '../../utils/barsBackfill'

const T0 = Date.UTC(2026, 10, 10, 15, 0)   // Tue 2026-11-10 10:00 ET
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(T0); localStorage.removeItem('uct.barsHistory.enabled'); localStorage.setItem('uct.barsHistory.bucket', '5') })
afterEach(() => { vi.useRealTimers(); localStorage.removeItem('uct.barsHistory.enabled'); localStorage.removeItem('uct.barsHistory.bucket') })

/** first-of-month ISO dates, oldest first, ending at `last` (inclusive) */
function months(n, last) {
  const out = []
  const d = new Date(`${last}T00:00:00Z`)
  while (out.length < n) { out.push(d.toISOString().slice(0, 10)); d.setUTCMonth(d.getUTCMonth() - 1) }
  return out.reverse()
}
const bar = (t, c = 100) => ({ t, o: c, h: c + 1, l: c - 1, c, v: 10 })

/** A young monthly listing: 80 months, every row the server has. `held`: the ranks the lane never lets go. */
function world({ listing = 80, slowHistory = 0, held = new Set(['background', 'grid', 'urgent']), failHistory = false } = {}) {
  const calls = []
  const request = vi.fn(async (url, { priority, signal } = {}) => {
    calls.push({ url, priority })
    if (signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' })
    if (held.has(priority)) {
      await new Promise((resolve, reject) => {
        signal?.addEventListener?.('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true })
      })
    }
    if (url.startsWith('/api/bars-history/')) {
      if (slowHistory) await new Promise((r) => setTimeout(r, slowHistory))
      if (failHistory) throw Object.assign(new Error('500'), { status: 500 })
      return { ticker: 'YNG', tf: 'M', sealed: true, last_sealed: '2026-10-01', bars: months(listing - 1, '2026-10-01').map((t) => bar(t)) }
    }
    const n = Number(/[?&]bars=(\d+)/.exec(url)[1])
    return { ticker: 'YNG', tf: 'M', bars: months(Math.min(n, listing), '2026-11-01').map((t) => bar(t)) }
  })
  const registry = createRegistry({ ctx: () => ({ nowMs: Date.now() }) })
  const net = createNetwork({ registry, request, promote: () => 0, isHidden: () => false, onVisible: () => () => {} })
  const key = keyOf({ sym: 'YNG', tf: 'M' })
  return { calls, registry, net, key, hist: () => calls.filter((c) => c.url.startsWith('/api/bars-history/')) }
}
const tick = (ms = 20) => vi.advanceTimersByTimeAsync(ms)
const FULL = fullBarsFor('M') || 0
/** The hidden layer: it holds the key, and a one-shot of the view's cover queued its history job, held in the lane. */
async function hiddenLayer(w) {
  const stop = w.net.start(w.key, { depth: 600, priority: 'visible', hidden: true })
  w.net.fetchOnce(w.key, { priority: 'visible', depth: FULL, cover: 600 })
  await tick()
  expect(w.hist().map((c) => c.priority), 'SCENE: the layer\'s history job is out, held in the lane').toEqual(['urgent'])
  expect(w.registry.peek(w.key).bars.length, 'SCENE: the rows are already answered').toBeGreaterThan(20)
  return stop
}

describe('a display waiting on the deep history is never left waiting for a join nobody makes', () => {
  it('J1 the switch\'s tail rides the key as the hidden layer leaves: the aborted history is asked again', async () => {
    const w = world()
    const stopHidden = await hiddenLayer(w)
    w.registry.acquire(w.key, { display: true })                                     // the prepare's pin
    w.net.deepPrime(w.key, { priority: 'visible', want: true })                      // the switch's prepare: its prime...
    w.net.fetchOnce(w.key, { priority: 'visible', depth: FULL, cover: 600 })         // ...and its tail, behind the job
    await tick()
    stopHidden()                                                                     // the layer is retargeted
    await tick(3000)
    expect(w.net.deepPending(w.key), 'the switch still waits for a history nobody will join').toBe(false)
    expect(w.net.historyComplete(w.key)).toBe(true)
    expect(w.registry.peek(w.key).bars.length).toBe(79)
  })

  it('J2 the key\'s record goes with the hidden layer: the switch\'s own history is joined as it lands, at once', async () => {
    const w = world()
    const stopHidden = await hiddenLayer(w)
    w.registry.acquire(w.key, { display: true })
    const mine = w.net.deepPrime(w.key, { priority: 'visible', want: true })
    await tick()
    stopHidden()
    await tick(50)
    expect(await mine).toBe(true)
    expect(w.net.deepPending(w.key), 'the history landed and nobody joined it').toBe(false)
    expect(w.hist().length, 'the landed answer was asked for again').toBe(2)         // the aborted job's, the switch's own
  })

  it('J3 a key a warm answered (no view cover), then a display waits on its history: joined', async () => {
    const w = world({ held: new Set() })
    w.net.fetchOnce(w.key, { priority: 'visible' })                                   // a warm: no cover, no history
    await tick()
    expect(w.hist().length, 'SCENE: the warm asked the history').toBe(0)
    w.registry.acquire(w.key, { display: true })
    w.net.deepPrime(w.key, { priority: 'visible', want: true })
    await tick(50)
    expect(w.net.deepPending(w.key)).toBe(false)
    expect(w.hist().length).toBe(1)
  })

  it('K1 the layer that asked leaves while a display waits: its answer still counts, for a while', async () => {
    const w = world({ held: new Set() })
    const stop = w.net.start(w.key, { depth: 600, priority: 'visible', hidden: true })
    await tick()
    expect(w.net.answered(w.key), 'NON-VACUITY').toBe(true)
    w.registry.acquire(w.key, { display: true })
    w.net.deepPrime(w.key, { priority: 'visible', want: true })
    stop()
    expect(w.net.answered(w.key)).toBe(true)
    await tick(DEEP_WANT_MS - 500)
    expect(w.net.answered(w.key)).toBe(true)
    await tick(1000)
    expect(w.net.answered(w.key), 'never past its bound').toBe(false)
  })

  it('K3 the backup page leaves at the rank of whoever waits: a ticker still being typed never at a shown chart rank', async () => {
    for (const rank of ['urgent', 'visible']) {
      const w = world({ held: new Set(['background']), slowHistory: 3000 })
      w.registry.acquire(w.key, { display: true })
      w.net.deepPrime(w.key, { priority: rank, want: true })
      w.net.fetchOnce(w.key, { priority: 'visible', cover: 600, depth: FULL })
      await tick(EDGE_FALLBACK_MS + 50)
      expect(w.calls.filter((c) => /bars=1200/.test(c.url) && !/history/.test(c.url)).map((c) => c.priority), rank).toEqual([rank])
    }
  })

  it('K2 CONTROL: nobody waits, or the entry goes: forgotten', async () => {
    const a = world({ held: new Set() })
    const stop = a.net.start(a.key, { depth: 600, priority: 'visible', hidden: true })
    await tick()
    stop()
    expect(a.net.answered(a.key)).toBe(false)
    const b = world({ held: new Set(['visible']) })
    b.registry.getSnapshot(b.key)
    b.net.deepPrime(b.key, { priority: 'visible', want: true })
    b.net.start(b.key, { depth: 600, priority: 'visible', hidden: true })()
    expect(b.net.answered(b.key), 'it never answered').toBe(false)
  })

  it('C1 CONTROL: a list\'s prime, which nobody waits on, joins nothing', async () => {
    const w = world({ held: new Set() })
    w.net.fetchOnce(w.key, { priority: 'visible' })
    await tick()
    w.net.deepPrime(w.key, { priority: 'grid', want: false })
    await tick(3000)
    expect(w.hist().length, 'non-vacuity: the list\'s history landed').toBe(1)
    expect(w.net.deepPending(w.key)).toBe(true)
  })

  it('C2 CONTROL: the display gave up before its history landed: nothing is joined', async () => {
    const w = world({ held: new Set() })
    w.net.fetchOnce(w.key, { priority: 'visible' })
    await tick()
    const ac = new AbortController()
    w.net.deepPrime(w.key, { priority: 'visible', want: true, wantSignal: ac.signal })
    ac.abort()
    await tick(3000)
    expect(w.hist().length, 'non-vacuity: its history landed').toBe(1)
    expect(w.net.deepPending(w.key)).toBe(true)
  })

  it('C3 CONTROL: a history that fails is asked a bounded number of times', async () => {
    const w = world({ held: new Set(), failHistory: true })
    w.net.fetchOnce(w.key, { priority: 'visible' })
    await tick()
    w.registry.acquire(w.key, { display: true })
    expect(await Promise.race([w.net.deepPrime(w.key, { priority: 'visible', want: true }), tick(50).then(() => 'PENDING')])).toBe(false)
    await tick(3000)
    expect(w.hist().length).toBeLessThanOrEqual(2)
  })

  it('C4 CONTROL: a key with no rows yet: the history that lands first waits for the tail', async () => {
    const w = world({ held: new Set() })
    w.registry.getSnapshot(w.key)
    await w.net.deepPrime(w.key, { priority: 'visible', want: true })
    await tick(50)
    expect(w.registry.peek(w.key)?.bars?.length ?? 0, 'a sealed history painted with no newest bars').toBe(0)
  })
})
