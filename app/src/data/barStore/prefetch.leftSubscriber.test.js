// ⛔⛔ (2026-12-08, production A/B runs B2 / A3: 22 chart switches ended `outcome=error`, `pre=held:idb`, while bars-api
// answered every /api/bars read of them 200; its logs show 499s, client aborts, at those clicks) A ONE-SHOT ASK RIDING A
// SUBSCRIBER'S REQUEST KEEPS IT WHEN THE SUBSCRIBER LEAVES. A row press names its row the hidden layer's next symbol: the
// layer subscribes the key and its tail leaves ~45 ms before the click. The switch's prepare joins that request
// (fetchOnce), the double buffer refuses the layer ('shadow-other-row') and the layer leaves the key: network.stop aborted
// the request under the prepare, whose entry still held only the saved copy, so it reported 'error' and the chart asked
// the same rows again after its commit.
//   R1 the prepare rides a subscriber's tail, the subscriber leaves: the request is NOT aborted, its answer lands (the
//      server's rows, exactly), the prepare reports a painting outcome; one request in all
//   R2 control: the last subscriber leaving with no one-shot ask riding still aborts its request (unchanged)
//   R3 the record kept for the riding ask is collected once that ask settles (no leak); a later subscriber joins the
//      ridden request instead of asking again
//   R4 diagnostics: a prepare that reports 'error' names why (prepareErrorWhy): a refused answer, a failed request
// Through the real store (registry + reducer + persist + network) and the real prefetch facade.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { createPrefetch } from './prefetch'
import { keyOf } from './types'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { memClear } from '../../utils/barsMemCache'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const OPEN = Date.UTC(2026, 10, 18, 14, 30) / 1000          // Wed 2026-11-18 09:30 ET
const NOW = OPEN + 200 * 60 + 17                             // 12:50:17 ET
const CUR = Math.floor(NOW / 300) * 300                      // the forming 5m bucket
const bar = (t, k = 0) => ({ t, o: 10 + k, h: 11 + k, l: 9 + k, c: 10.5 + k, v: 100 + (t % 97) })
const rows5 = (from, to, k = 0) => { const o = []; for (let t = from; t < to; t += 300) o.push(bar(t, k)); return o }
/** The saved copy the key holds (pre=held:idb): unstamped seals, 20 minutes behind (the paint rule refuses it). */
const SAVED_END = CUR - 1200
const SAVED = rows5(OPEN - 5 * 86400, SAVED_END)
/** The server's answer: its own rows (k: distinguishable from the saved copy's on the rows they share). */
const ANSWER_ROWS = rows5(OPEN - 3 * 3600, CUR, 1)

beforeEach(() => { memClear(); vi.useFakeTimers(); vi.setSystemTime(NOW * 1000) })
afterEach(() => { vi.useRealTimers() })

function boot({ answer = {}, status = 200 } = {}) {
  const calls = []
  // (#4627) a prepare short of its view asks for the rows just older than it holds: the server has none. Kept apart
  // from `calls`, the asks for the key's own rows, which are what these cases count.
  const older = []
  const none = { ticker: 'NDQX', tf: '5', bars: [], contract: 1, grid: 'eth-clock', session: 'rth', cache_key: 'b1:NDQX:5:eth-clock', series_rev: 50, history_rev: 1 }
  const request = vi.fn((url, opts) => (/[?&]to=/.test(String(url)) ? (older.push(String(url)), Promise.resolve(none)) : new Promise((resolve, reject) => {
    const call = { url: String(url), signal: opts?.signal ?? null, done: false, aborted: false }
    calls.push(call)
    opts?.signal?.addEventListener?.('abort', () => {
      if (call.done) return
      call.done = true; call.aborted = true
      const e = new Error('aborted'); e.name = 'AbortError'; reject(e)
    })
    call.respond = () => {
      if (call.done) return
      call.done = true
      if (status !== 200) { const e = new Error(String(status)); e.status = status; reject(e); return }
      resolve({ ticker: 'NDQX', tf: '5', bars: ANSWER_ROWS, contract: 1, grid: 'eth-clock', session: 'rth',
        cache_key: 'b1:NDQX:5:eth-clock', series_rev: 50, history_rev: 1, verified_through: NOW, complete_through: CUR,
        tail_status: 'verified', developing: { ...bar(CUR, 1), rev: 51 }, ...answer })
    }
  })))
  const store = createBarStore({
    request, device: null, history: null,
    io: { idbGet: async () => null, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {}, memPutMonotonic: () => {} },
    stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(), isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
  })
  const pf = createPrefetch({ store, tickerMeta: () => {}, extended: () => false })
  const key = keyOf({ sym: 'NDQX', tf: '5' })
  store.registry.dispatch(key, { type: 'idb-hit', key, payload: { bars: SAVED, cache_key: 'b1:NDQX:5:eth-clock', history_rev: 1, series_rev: 40 } })
  const answerAll = () => { for (const c of calls) c.respond() }
  return { store, pf, key, calls, older, answerAll }
}
const settled = (p) => { let v = 'PENDING'; p.then((x) => { v = x }, () => { v = 'REJECTED' }); return () => v }

describe('a one-shot ask riding a subscriber\'s request keeps it when the subscriber leaves', () => {
  it('(setup) the key holds the saved copy only, which the paint rule refuses (the prepare asks the server)', () => {
    const w = boot()
    const s = w.store.peek(w.key)
    expect(s.restSeen).toBeFalsy()
    expect(s.bars.length).toBeGreaterThan(300)                   // (the store keeps the copy's newest rows)
    expect(w.pf.peekDisplayable('NDQX', '5')).toBe(false)
  })

  it('R1 the subscriber leaves before the answer: not aborted, the answer lands, the prepare paints it', async () => {
    const w = boot()
    const unsub = w.store.subscribe(w.key, () => {})              // the hidden layer, named the row at the press
    await vi.advanceTimersByTimeAsync(5)
    expect(w.calls).toHaveLength(1)
    const out = settled(w.pf.prepareForDisplay('NDQX', '5', { need: 300 }))   // the click: the switch's prepare
    await vi.advanceTimersByTimeAsync(5)
    expect(w.calls).toHaveLength(1)                                // it rides the layer's request
    unsub()                                                        // the layer leaves the key ('shadow-other-row')
    await vi.advanceTimersByTimeAsync(5)
    expect(w.calls[0].aborted, 'the request the prepare rides was aborted').toBe(false)
    expect(out()).toBe('PENDING')                                  // never 'error' on an aborted request
    w.answerAll()
    await vi.advanceTimersByTimeAsync(50)
    expect(out()).toBe('current')
    expect(w.pf.prepareErrorWhy('NDQX', '5')).toBe(null)
    const s = w.store.peek(w.key)
    expect(s.restSeen).toBe(true)
    // the answer's rows, exactly as the server sent them (its window replaces the saved copy's rows there)
    const byT = new Map(s.bars.map((b) => [b.t, b]))
    for (const r of ANSWER_ROWS) expect(byT.get(r.t), `row ${r.t}`).toMatchObject({ o: r.o, h: r.h, l: r.l, c: r.c, v: r.v })
    expect(w.calls).toHaveLength(1)                                // nothing asked twice
    expect(w.older.length, 'NON-VACUITY: the view is short, so its older rows were asked for (#4627)').toBeGreaterThan(0)
  })

  it('R2 control: the last subscriber leaving with no one-shot ask riding still aborts its request', async () => {
    const w = boot()
    const unsub = w.store.subscribe(w.key, () => {})
    await vi.advanceTimersByTimeAsync(5)
    expect(w.calls).toHaveLength(1)
    unsub()
    await vi.advanceTimersByTimeAsync(5)
    expect(w.calls[0].aborted).toBe(true)
    expect(w.calls[0].signal.aborted).toBe(true)
  })

  it('R3 the kept record goes once the ridden ask settles; a chart subscribing meanwhile joins the same request', async () => {
    const w = boot()
    const unsub = w.store.subscribe(w.key, () => {})
    await vi.advanceTimersByTimeAsync(5)
    const out = settled(w.pf.prepareForDisplay('NDQX', '5', { need: 300 }))
    await vi.advanceTimersByTimeAsync(5)
    unsub()
    await vi.advanceTimersByTimeAsync(5)
    const unsub2 = w.store.subscribe(w.key, () => {})              // the shown chart, at the commit
    await vi.advanceTimersByTimeAsync(5)
    expect(w.calls).toHaveLength(1)                                // joined, not asked again
    w.answerAll()
    await vi.advanceTimersByTimeAsync(50)
    expect(out()).toBe('current')
    unsub2()
    await vi.advanceTimersByTimeAsync(5)
    expect(w.store.network.stats().keys).toBe(0)
    // and without a second subscriber: the riding ask's record is collected when it settles
    const w2 = boot()
    const off = w2.store.subscribe(w2.key, () => {})
    await vi.advanceTimersByTimeAsync(5)
    const out2 = settled(w2.pf.prepareForDisplay('NDQX', '5', { need: 300 }))
    await vi.advanceTimersByTimeAsync(5)
    off()
    await vi.advanceTimersByTimeAsync(5)
    expect(w2.store.network.stats().keys).toBe(1)                  // kept for the riding ask
    w2.answerAll()
    await vi.advanceTimersByTimeAsync(50)
    expect(out2()).toBe('current')
    expect(w2.store.network.stats().keys).toBe(0)
  })
})

describe('R4 a prepare that reports error names why (diagnostics: prepareErrorWhy)', () => {
  it('an answer the reducer refuses (another symbol\'s): no-answer:refused:foreign', async () => {
    const w = boot({ answer: { ticker: 'OTHER', cache_key: 'b1:OTHER:5:eth-clock' } })
    const out = settled(w.pf.prepareForDisplay('NDQX', '5', { need: 300 }))
    await vi.advanceTimersByTimeAsync(5)
    expect(w.calls).toHaveLength(1)
    w.answerAll()
    await vi.advanceTimersByTimeAsync(50)
    expect(out()).toBe('error')
    expect(w.pf.prepareErrorWhy('NDQX', '5')).toBe('no-answer:refused:foreign')
    expect(w.store.network.tailEnd(w.key)).toBe('refused:foreign')
  })

  it('a failed request: rest-error:<status>; a later prepare that paints clears it', async () => {
    const w = boot({ status: 500 })
    const out = settled(w.pf.prepareForDisplay('NDQX', '5', { need: 300 }))
    await vi.advanceTimersByTimeAsync(5)
    w.answerAll()
    await vi.advanceTimersByTimeAsync(50)
    expect(out()).toBe('error')
    expect(w.pf.prepareErrorWhy('NDQX', '5')).toBe('rest-error:500')
    expect(w.store.network.tailEnd(w.key)).toBe('error:500')
  })

  it('the prepare left by its own switch: left', async () => {
    const w = boot()
    const ctl = new AbortController()
    const out = settled(w.pf.prepareForDisplay('NDQX', '5', { need: 300, signal: ctl.signal }))
    await vi.advanceTimersByTimeAsync(5)
    ctl.abort()
    await vi.advanceTimersByTimeAsync(50)
    expect(out()).toBe('error')
    expect(w.pf.prepareErrorWhy('NDQX', '5')).toBe('left')
  })
})
