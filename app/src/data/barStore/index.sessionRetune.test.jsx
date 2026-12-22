/**
 * THE SAME KEY IN ANOTHER SESSION IS NOT A NEW KEY (2026-11-28, the Extended / Regular hours press, 69-106 ms).
 *
 * 5/15/30m hold both sessions under one key (types.keyOf), and a chart's session press used to unsubscribe and
 * resubscribe that key: its whole life cycle stopped and started again in the press (hydrate, persist, live, network).
 *   T1 a retune swaps only this subscriber's network ref (the next request asks the new session; nothing is asked now)
 *      and re-attaches the live feed in it; nothing is hydrated again and the key stays active
 *   T2 a retune to the session it already has does nothing
 *   T3 the live feed streams in the session the key's subscribers need (extended when any shows the extended hours)
 *   T6 an extended subscriber leaving re-fits it to those left (review of #3187, c)
 *   T4 the unsubscribe after a retune stops the NEW network ref and the NEW live attach, then tears the key down
 *   T5 each subscriber stops its OWN network ref (a stop no longer pops whichever ref was pushed last)
 *   I1 ON THE REAL STORE (network, persist, registry, a mocked server): after the answer lands, a session press makes
 *      no request, no hydrate and no teardown; the snapshot is the SAME object; and the series the chart is handed in
 *      the new session is EXACTLY the one a chart subscribed in that session from the start is handed (the extended
 *      hours' bars included: the series differ between the sessions, so the comparison can tell)
 *   H1 useBarSnapshot: a session change retunes the subscription, it never resubscribes; a key change resubscribes in
 *      the session of that render
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook } from '@testing-library/react'
import { createBarStore } from './index'
import { keyOf } from './types'
import { useBarSnapshot } from './useBarSnapshot'
import { toSeries } from './adapter'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { bucketStartUnix } from '../../components/chart/barTime'
import { bucketEndUnix } from '../../components/chart/liveBuckets'

function fakes() {
  const log = []
  const network = {
    start: vi.fn((key, opts) => { const id = log.length; log.push(['net+', key, opts.session, id]); return vi.fn(() => log.push(['net-', key, opts.session, id])) }),
    kick: vi.fn((key, o) => log.push(['kick', key, !!o?.abort])),
    lakeSeed: vi.fn(),
    inflight: () => 0,
    dispose: vi.fn(),
  }
  const persist = {
    hydrate: vi.fn(() => Promise.resolve(null)),
    attach: vi.fn(() => () => log.push(['persist-'])),
    dispose: vi.fn(),
  }
  const liveFeed = {
    attach: vi.fn((key, o) => { log.push(['live+', o.session]); return () => log.push(['live-', o.session]) }),
    dispose: vi.fn(),
  }
  const store = createBarStore({ network, persist, liveFeed, minuteFeed: null, isHidden: () => false, onVisible: () => () => {} })
  return { store, network, persist, liveFeed, log }
}

const K = keyOf({ sym: 'AIRS', tf: '5' })

describe('a session press retunes the subscription', () => {
  it('T1 swaps the network ref (nothing asked now), re-attaches live; no second hydrate; the key stays active', () => {
    const { store, persist, liveFeed, log } = fakes()
    const off = store.subscribe(K, () => {}, { session: 'rth' })
    expect(persist.hydrate).toHaveBeenCalledTimes(1)
    log.length = 0
    off.retune({ session: 'eth' })
    expect(log).toEqual([
      ['net+', K, 'eth', 0], ['net-', K, 'rth', expect.any(Number)],
      ['live-', 'rth'], ['live+', 'eth'],
    ])
    expect(persist.hydrate).toHaveBeenCalledTimes(1)
    expect(liveFeed.attach).toHaveBeenLastCalledWith(K, { session: 'eth' })
    expect(store.isActive(K)).toBe(true)
  })

  it('T2 a retune to the session it has does nothing', () => {
    const { store, log } = fakes()
    const off = store.subscribe(K, () => {}, { session: 'rth' })
    log.length = 0
    off.retune({ session: 'rth' })
    off.retune({})
    expect(log).toEqual([])
  })

  it('T3 the live feed streams in the session its subscribers need: extended when any shows the extended hours', () => {
    const { store, log } = fakes()
    store.subscribe(K, () => {}, { session: 'rth' })
    const b = store.subscribe(K, () => {}, { session: 'rth' })
    log.length = 0
    b.retune({ session: 'eth' })
    expect(log.map((e) => e.slice(0, 2).join(':'))).toEqual(['net+:' + K, 'net-:' + K, 'live-:rth', 'live+:eth'])
    log.length = 0
    store.subscribe(K, () => {}, { session: 'rth' })   // a third, regular: extended still wanted
    expect(log.filter((e) => e[0].startsWith('live'))).toEqual([])
  })

  it('T6 (review of #3187, c) an extended subscriber leaving re-fits the live feed to those left', () => {
    const { store, log } = fakes()
    store.subscribe(K, () => {}, { session: 'rth' })
    const e = store.subscribe(K, () => {}, { session: 'eth' })
    expect(log).toContainEqual(['live+', 'eth'])
    log.length = 0
    e()
    expect(log.filter((x) => x[0].startsWith('live'))).toEqual([['live-', 'eth'], ['live+', 'rth']])
    expect(store.isActive(K)).toBe(true)
  })

  it('T4 the unsubscribe after a retune stops the new refs and tears the key down', () => {
    const { store, log } = fakes()
    const off = store.subscribe(K, () => {}, { session: 'rth' })
    off.retune({ session: 'eth' })
    log.length = 0
    off()
    expect(log.slice(0, 1)).toEqual([['net-', K, 'eth', expect.any(Number)]])
    expect(log).toContainEqual(['live-', 'eth'])
    expect(log).toContainEqual(['persist-'])
    expect(store.isActive(K)).toBe(false)
    off.retune({ session: 'rth' })   // after the unsubscribe: nothing
    expect(log.filter((e) => e[0] === 'net+')).toEqual([])
  })

  it('T5 each subscriber stops its own network ref', () => {
    const { store, log } = fakes()
    const a = store.subscribe(K, () => {}, { session: 'eth' })
    store.subscribe(K, () => {}, { session: 'rth' })
    log.length = 0
    a()
    expect(log.filter((e) => e[0].startsWith('net'))).toEqual([['net-', K, 'eth', expect.any(Number)]])
  })
})

describe('useBarSnapshot retunes on a session change and resubscribes only on a key change', () => {
  it('H1', async () => {
    const offs = []
    const store = {
      subscribe: vi.fn((key, cb, opts) => {
        const off = vi.fn(); off.retune = vi.fn(); off.key = key; off.session = opts.session; offs.push(off); return off
      }),
      getSnapshot: () => null,
      getBaseSnapshot: () => null,
    }
    const { rerender } = renderHook(({ k, session }) => useBarSnapshot(k, { session, store }), { initialProps: { k: K, session: 'rth' } })
    expect(store.subscribe).toHaveBeenCalledTimes(1)
    rerender({ k: K, session: 'eth' })
    expect(store.subscribe).toHaveBeenCalledTimes(1)
    expect(offs[0]).not.toHaveBeenCalled()
    expect(offs[0].retune).toHaveBeenLastCalledWith({ session: 'eth' })
    const K2 = keyOf({ sym: 'NTSK', tf: '5' })
    rerender({ k: K2, session: 'eth' })
    expect(store.subscribe).toHaveBeenCalledTimes(2)
    expect(offs[1].key).toBe(K2)
    expect(offs[1].session).toBe('eth')
    // (cold-switch unit 2) the old key's subscription ends after the frame (useBarSnapshot `sub`), once
    expect(offs[0]).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(offs[0]).toHaveBeenCalledTimes(1))
    expect(offs[1]).not.toHaveBeenCalled()
  })
})

// Tue 2026-11-10 17:30 ET: the regular session closed, post-market trading; the server's 5m answer holds 04:00 to now
const NOW = Date.UTC(2026, 10, 10, 22, 30)
function serverAnswer(url) {
  const m = /\/api\/bars\/([A-Z]+)/.exec(String(url))
  const sym = m ? m[1] : 'AIRS'
  const now = Math.floor(Date.now() / 1000)
  const from = Date.UTC(2026, 10, 10, 9, 0) / 1000          // 04:00 ET
  const bars = []
  for (let t = from; bucketEndUnix(t, 5, {}) <= now; t = bucketEndUnix(t, 5, {})) {
    const s0 = bucketStartUnix(t, 5, {})
    bars.push({ t: s0, o: 100 + (s0 % 7), h: 102, l: 98, c: 100.5, v: 10 })
  }
  return {
    bars, contract: 1, grid: 'eth-clock', session: /session=eth/.test(String(url)) ? 'eth' : 'rth', cache_key: `b1:${sym}:5:eth-clock`,
    series_rev: 1, history_rev: 1, verified_through: now, complete_through: bars.length ? bucketEndUnix(bars[bars.length - 1].t, 5, {}) : null,
    developing: null, tail_status: 'verified',
  }
}
const realStore = (request) => createBarStore({
  request, stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(), history: null, minuteFeed: null,
  isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(), device: null,
})
const seriesTimes = (sn, ext) => {
  const v = toSeries(sn, { tf: '5', showExtended: ext })
  return v.filteredBars().map((b) => [b.time ?? b.t, b.open ?? b.o, b.high ?? b.h, b.low ?? b.l, b.close ?? b.c, b.volume ?? b.v])
}

describe('I1 a session press on the real store', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW) })
  afterEach(() => { vi.useRealTimers() })

  it('no request, no hydrate, no teardown; the new session series is exactly the fresh subscription', async () => {
    const reqA = vi.fn(async (url) => serverAnswer(url))
    const A = realStore(reqA)
    const hydrate = vi.spyOn(A.persist, 'hydrate')
    const offA = A.subscribe(K, () => {}, { session: 'rth' })
    await vi.advanceTimersByTimeAsync(50)
    const asked = reqA.mock.calls.length
    expect(asked).toBeGreaterThan(0)
    const before = A.getSnapshot(K)
    expect(before.bars.length).toBeGreaterThan(0)
    const hydrated = hydrate.mock.calls.length
    offA.retune({ session: 'eth' })
    await vi.advanceTimersByTimeAsync(50)
    expect(reqA.mock.calls.length).toBe(asked)                 // no new request
    expect(hydrate.mock.calls.length).toBe(hydrated)           // no re-hydrate
    expect(A.isActive(K)).toBe(true)                           // no teardown
    expect(A.getSnapshot(K)).toBe(before)                      // the same snapshot object
    const reqB = vi.fn(async (url) => serverAnswer(url))
    const B = realStore(reqB)
    B.subscribe(K, () => {}, { session: 'eth' })
    await vi.advanceTimersByTimeAsync(50)
    const ethA = seriesTimes(A.getSnapshot(K), true), ethB = seriesTimes(B.getSnapshot(K), true)
    const rthA = seriesTimes(A.getSnapshot(K), false)
    expect(ethA).toEqual(ethB)                                  // exact: every time and value
    expect(ethA.length).toBeGreaterThan(rthA.length)            // the sessions differ (pre/post bars), so this can tell
    // and the next request asks the new session
    await vi.advanceTimersByTimeAsync(120_000)
    expect(String(reqA.mock.calls[reqA.mock.calls.length - 1][0])).toMatch(/session=eth/)
  })
})

describe('I2 network.answeredIn: answered in a session since it was last entered', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW) })
  afterEach(() => { vi.useRealTimers() })
  it('an earlier stretch in a session proves nothing after the key leaves it and comes back', async () => {
    const req = vi.fn(async (url) => serverAnswer(url))
    const A = realStore(req)
    const off = A.subscribe(K, () => {}, { session: 'rth' })
    await vi.advanceTimersByTimeAsync(50)
    expect(A.network.answeredIn(K, 'rth')).toBe(true)
    expect(A.network.answeredIn(K, 'eth')).toBe(false)
    off.retune({ session: 'eth' })
    A.network.kick(K)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(A.network.answeredIn(K, 'eth')).toBe(true)
    off.retune({ session: 'rth' })
    expect(A.network.answeredIn(K, 'rth')).toBe(false)       // the 17:30 regular answer is from before the stretch
    off.retune({ session: 'eth' })
    expect(A.network.answeredIn(K, 'eth')).toBe(false)
  })
})

