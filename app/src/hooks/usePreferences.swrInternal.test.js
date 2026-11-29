// (review of #3184) THE KEYED READER LEANS ON SWR's INTERNAL CACHE HELPER. `createCacheHelper(cache, key)` from
// 'swr/_internal' returns [get, set, subscribe, getServerSnapshot]; the keyed preferences reader (usePreferences.js) reads
// with `cache.get(key).data` and subscribes with `subscribe(key, cb)`. That is not public API, so this rail pins the
// contract against the REAL module (SWR is pinned at 2.4.0): an upgrade that moves it reds here, not in production.
//   SI1 the version this rail was written against
//   SI2 [get, set, subscribe]: set notifies a subscriber of that key, get reads it, the unsubscribe stops it
//   SI3 SWRGlobalState knows a cache SWR set up (the reader's "usable" test) and not a plain Map
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createCacheHelper, SWRGlobalState, cache as defaultCache } from 'swr/_internal'

describe('swr/_internal cache helper contract (keyed preference readers)', () => {
  it('SI1 swr is the version the keyed reader was written against', () => {
    const require = createRequire(import.meta.url)
    const pkg = JSON.parse(readFileSync(require.resolve('swr/package.json'), 'utf8'))
    expect(pkg.version, 'swr moved: re-read createCacheHelper and SWRGlobalState before changing this pin').toBe('2.4.0')
  })

  it('SI2 set notifies a subscriber of its key, get reads it back, the unsubscribe stops it', () => {
    const key = `/rail/swr-internal/${Math.random()}`
    const helper = createCacheHelper(defaultCache, key)
    expect(Array.isArray(helper)).toBe(true)
    const [get, set, subscribe] = helper
    expect([typeof get, typeof set, typeof subscribe]).toEqual(['function', 'function', 'function'])
    const calls = []
    const off = subscribe(key, (current, prev) => { calls.push([current?.data, prev?.data]) })
    expect(typeof off, 'subscribe returns its unsubscribe').toBe('function')
    set({ data: { a: 1 } })
    expect(get().data).toEqual({ a: 1 })
    expect(defaultCache.get(key)?.data, 'the reader reads cache.get(key).data').toEqual({ a: 1 })
    expect(calls.length, 'a set did not notify the subscriber').toBe(1)
    expect(calls[0][0]).toEqual({ a: 1 })
    off()
    set({ data: { a: 2 } })
    expect(calls.length, 'the unsubscribe did not stop the notifications').toBe(1)
  })

  it('SI3 SWRGlobalState knows the cache SWR set up, and not a plain Map', () => {
    expect(SWRGlobalState.has(defaultCache)).toBe(true)
    expect(SWRGlobalState.has(new Map())).toBe(false)
  })
})
