/**
 * THE SAME KEY IN ANOTHER SESSION IS NOT A NEW KEY (2026-11-28, the Extended / Regular hours press, 69-106 ms).
 *
 * 5/15/30m hold both sessions under one key (types.keyOf), and a chart's session press used to unsubscribe and
 * resubscribe that key: its whole life cycle stopped and started again in the press (hydrate, persist, live, network).
 *   T1 a retune swaps only this subscriber's network ref, asks the new session at once (kick, aborting one in flight)
 *      and re-attaches the live feed in it; nothing is hydrated again and the key stays active
 *   T2 a retune to the session it already has does nothing
 *   T3 with a second subscriber on the key, the live feed is left as it is (it streams in the first one's session)
 *   T4 the unsubscribe after a retune stops the NEW network ref and the NEW live attach, then tears the key down
 *   T5 each subscriber stops its OWN network ref (a stop no longer pops whichever ref was pushed last)
 *   H1 useBarSnapshot: a session change retunes the subscription, it never resubscribes; a key change resubscribes in
 *      the session of that render
 */
import { describe, it, expect, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import { createBarStore } from './index'
import { keyOf } from './types'
import { useBarSnapshot } from './useBarSnapshot'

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
  it('T1 swaps the network ref, asks at once, re-attaches live; no second hydrate; the key stays active', () => {
    const { store, persist, liveFeed, log } = fakes()
    const off = store.subscribe(K, () => {}, { session: 'rth' })
    expect(persist.hydrate).toHaveBeenCalledTimes(1)
    log.length = 0
    off.retune({ session: 'eth' })
    expect(log).toEqual([
      ['net+', K, 'eth', 0], ['net-', K, 'rth', expect.any(Number)],
      ['live-', 'rth'], ['live+', 'eth'],
      ['kick', K, true],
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

  it('T3 a second subscriber on the key: the live feed is left alone', () => {
    const { store, log } = fakes()
    store.subscribe(K, () => {}, { session: 'rth' })
    const b = store.subscribe(K, () => {}, { session: 'rth' })
    log.length = 0
    b.retune({ session: 'eth' })
    expect(log.map((e) => e[0])).toEqual(['net+', 'net-', 'kick'])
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
    expect(log).toEqual([['net-', K, 'eth', expect.any(Number)]])
  })
})

describe('useBarSnapshot retunes on a session change and resubscribes only on a key change', () => {
  it('H1', () => {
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
    expect(offs[0]).toHaveBeenCalledTimes(1)
    expect(offs[1].key).toBe(K2)
    expect(offs[1].session).toBe('eth')
  })
})
