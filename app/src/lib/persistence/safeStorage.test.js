// 2026-12-22 — a FULL localStorage: safeSetItem makes room by evicting CACHES only, and never throws.
// The evidence: a 14-day-old member profile held 5,242,877 of 5,242,880 chars, 73% of it tmeta:/tipo:.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  safeSetItem, evictCaches, isQuotaError, isEvictableKey, EVICTABLE_KEYS, noteCacheWriteFull, EVICT_HEADROOM,
  CACHE_EVICT_MIN_INTERVAL_MS, __resetCacheEvictThrottleForTests,
} from './safeStorage'
import { TICKER_CACHE_PREFIXES, storageKeys } from './tickerCaches'
import { quotaStorage, quotaError, fillWithTickerCaches } from './__tests__/quotaStorage'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const MANIFEST = JSON.parse(readFileSync(path.join(HERE, 'persistenceManifest.json'), 'utf8'))

// what a daily member's store also holds: none of it may ever be evicted
const MEMBER = {
  uct_flagged: '["NVDA","AMD"]',
  uct_flagged_pending: '{"seq":1,"ops":{"AMD":{"op":"add","seq":1}}}',
  'uct.typedHistory': '["ASTS","RKLB"]',
  'uct.memberVault:7:uct.terminal.history': '["DES NVDA"]',
  'uct.meSnapshot.v1': '{"userId":7}',
  'uct.massive.sort': 'premium',
  'uct.barsPush.bucket': '42',
}

// a write bigger than the last free chars the fill leaves
const SYMS = Array.from({ length: 40 }, (_, i) => `SYM${i}`)

function fullStore({ withLists = true } = {}) {
  const ls = quotaStorage(800_000)          // > EVICT_HEADROOM, so the eviction is partial
  for (const [k, v] of Object.entries(MEMBER)) ls.setItem(k, v)
  if (withLists) {
    ls.setItem('uct.themePerf.v1', 'x'.repeat(40_000))
    ls.setItem('uct.breadth.recent.v1', 'y'.repeat(30_000))
    ls.setItem('uct.tickerUniverse', 'z'.repeat(20_000))
  }
  fillWithTickerCaches(ls, { n: 800 })
  return ls
}

describe('isQuotaError: a full store in every engine', () => {
  it('knows the standard name, Firefox\'s name and code, WebKit\'s code', () => {
    expect(isQuotaError(quotaError())).toBe(true)
    expect(isQuotaError({ name: 'QuotaExceededError' })).toBe(true)
    expect(isQuotaError({ name: 'NS_ERROR_DOM_QUOTA_REACHED' })).toBe(true)
    expect(isQuotaError({ name: 'Error', code: 22 })).toBe(true)
    expect(isQuotaError({ name: 'Error', code: 1014 })).toBe(true)
  })
  it('control: any other failure is not one', () => {
    expect(isQuotaError({ name: 'SecurityError', code: 18 })).toBe(false)
    expect(isQuotaError(new TypeError('x'))).toBe(false)
    expect(isQuotaError(null)).toBe(false)
  })
})

describe('safeSetItem on a FULL store', () => {
  it('precondition: the store is full (a plain write throws)', () => {
    const ls = fullStore()
    expect(() => ls.setItem('uct_flagged', JSON.stringify(SYMS))).toThrow(/quota/)
  })

  it('stores the write by evicting caches, and evicts NOTHING but caches', () => {
    const ls = fullStore()
    const before = ls.snapshot()
    const next = JSON.stringify(SYMS)
    expect(safeSetItem('uct_flagged', next, ls)).toBe(true)
    expect(ls.getItem('uct_flagged')).toBe(next)
    const gone = [...before.keys()].filter((k) => ls.getItem(k) == null)
    expect(gone.length).toBeGreaterThan(0)
    for (const k of gone) expect(isEvictableKey(k), k).toBe(true)
    for (const [k, v] of Object.entries(MEMBER)) if (k !== 'uct_flagged') expect(ls.getItem(k), k).toBe(v)
  })

  it('evicts the per-ticker entries OLDEST `t` first, before any list cache', () => {
    const ls = fullStore()
    expect(safeSetItem('uct.typedHistory', JSON.stringify(SYMS), ls)).toBe(true)
    // the pads (oldest t) and the oldest S entries went; the newest tmeta survives; the list caches were not needed
    expect(ls.getItem('tmeta:P0')).toBeNull()
    const metas = [...ls.snapshot().keys()].filter((k) => k.startsWith('tmeta:S')).map((k) => Number(k.slice(7)))
    expect(metas.length).toBeGreaterThan(0)
    expect(Math.min(...metas)).toBeGreaterThan(0)            // S0 (oldest) is gone ...
    expect(ls.getItem(`tmeta:S${Math.max(...metas)}`)).not.toBeNull()   // ... the newest is kept
    expect(ls.getItem('uct.themePerf.v1')).not.toBeNull()
  })

  it('reaches the list caches only when the per-ticker ones are not enough', () => {
    const ls = quotaStorage(12_000)
    ls.setItem('uct.themePerf.v1', 'x'.repeat(9000))
    ls.setItem('tmeta:A', JSON.stringify({ t: 1, d: { name: 'A' } }))
    ls.setItem('uct.typedHistory', '[]')
    expect(safeSetItem('uct.typedHistory', 'q'.repeat(5000), ls)).toBe(true)
    expect(ls.getItem('tmeta:A')).toBeNull()
    expect(ls.getItem('uct.themePerf.v1')).toBeNull()
  })

  it('NEVER evicts a non-cache key: with no caches left it returns false and every key is intact', () => {
    const ls = quotaStorage(400)
    for (const [k, v] of Object.entries(MEMBER)) ls.setItem(k, v)
    const before = ls.snapshot()
    let ok
    expect(() => { ok = safeSetItem('uct.agent.conversation', 'z'.repeat(300), ls) }).not.toThrow()
    expect(ok).toBe(false)
    expect(ls.snapshot()).toEqual(before)
  })

  it('a failure that is not a full store evicts nothing and returns false', () => {
    const ls = fullStore()
    const before = ls.snapshot()
    const blocked = Object.create(ls)
    blocked.setItem = () => { const e = new Error('denied'); e.name = 'SecurityError'; throw e }
    expect(safeSetItem('uct_flagged', '[]', blocked)).toBe(false)
    expect(ls.snapshot()).toEqual(before)
  })

  it('no storage at all: false, never a throw', () => {
    expect(safeSetItem('k', 'v', null)).toBe(false)
  })

  it('evictCaches frees what it says, and stops once enough is freed', () => {
    const ls = fullStore()
    const used = ls.used
    const freed = evictCaches(500, ls)
    expect(freed).toBeGreaterThanOrEqual(500)
    expect(used - ls.used).toBe(freed)
    expect(freed).toBeLessThan(2000)                  // a few entries, not the store
    // with headroom: more per-ticker entries, but never a list cache it did not need
    const freed2 = evictCaches(500, ls, 100_000)
    expect(freed2).toBeGreaterThanOrEqual(100_500)
    expect(ls.getItem('uct.themePerf.v1')).not.toBeNull()
  })
})

describe('what may be evicted is a declared CACHE, by the manifest', () => {
  const kindOf = (key) => MANIFEST.entries.find((e) => e.store === 'localStorage' && e.key === key)?.kind
  it('every EVICTABLE_KEYS entry is `kind: "cache"`', () => {
    for (const k of EVICTABLE_KEYS) expect(kindOf(k), k).toBe('cache')
  })
  it('both per-ticker prefixes are `kind: "cache"`', () => {
    for (const p of TICKER_CACHE_PREFIXES) expect(kindOf(`${p}*`), p).toBe('cache')
  })
  it('control: member data, settings and the vault are not evictable', () => {
    for (const k of Object.keys(MEMBER)) expect(isEvictableKey(k), k).toBe(false)
    expect(isEvictableKey('tmeta:')).toBe(false)
    expect(isEvictableKey('uct.breadth.customize.v1')).toBe(false)
  })
})

describe('a per-ticker cache write that finds the store full (a tab left open for days)', () => {
  const now = Date.UTC(2026, 11, 22, 16)
  const sync = (fn) => fn()

  it('frees EVICT_HEADROOM from the oldest per-ticker entries, never a list cache', () => {
    __resetCacheEvictThrottleForTests()
    const ls = fullStore()
    const used = ls.used
    expect(noteCacheWriteFull(quotaError(), ls, { now, later: sync })).toBe(true)
    expect(used - ls.used).toBeGreaterThanOrEqual(EVICT_HEADROOM)
    expect(ls.getItem('uct.themePerf.v1')).not.toBeNull()
    for (const [k, v] of Object.entries(MEMBER)) expect(ls.getItem(k), k).toBe(v)
  })

  it('at most once per interval: no eviction storm from a prefetch burst', () => {
    __resetCacheEvictThrottleForTests()
    const ls = fullStore()
    let runs = 0
    const count = (fn) => { runs += 1; fn() }
    for (let i = 0; i < 200; i += 1) noteCacheWriteFull(quotaError(), ls, { now: now + i * 100, later: count })
    expect(runs).toBe(1)
    expect(noteCacheWriteFull(quotaError(), ls, { now: now + CACHE_EVICT_MIN_INTERVAL_MS, later: count })).toBe(true)
    expect(runs).toBe(2)
  })

  it('control: a failure that is not a full store schedules nothing', () => {
    __resetCacheEvictThrottleForTests()
    const ls = fullStore()
    expect(noteCacheWriteFull({ name: 'SecurityError' }, ls, { now, later: sync })).toBe(false)
  })
})

describe('storageKeys lists every key once', () => {
  it('a real Storage (Object.keys) and a fake (the index loop) both list everything', () => {
    localStorage.clear()
    localStorage.setItem('tmeta:A', '1'); localStorage.setItem('uct_flagged', '[]')
    expect(storageKeys(localStorage).sort()).toEqual(['tmeta:A', 'uct_flagged'])
    localStorage.clear()
    const ls = quotaStorage(1e5)
    ls.setItem('tipo:B', '1'); ls.setItem('x', '2')
    expect(storageKeys(ls).sort()).toEqual(['tipo:B', 'x'])
  })
})
