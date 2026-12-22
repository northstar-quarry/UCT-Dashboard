// 2026-12-22 — a flag toggle on a FULL localStorage. Before: writeFlagged threw inside recordOps, so the toggle never
// reached the outbox (or the server), and applyServerFlagged threw inside the sync's .then. Now the write evicts
// caches to make room, and nothing here throws.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import {
  writeFlagged, readFlagged, readPending, takeFlagOps, applyServerFlagged, adoptLegacyCache, flaggedOwner,
  snapshotFlagState, restoreFlagState, FLAGGED_STORAGE_KEY, FLAGGED_PENDING_KEY, FLAGGED_OWNER_KEY,
  __resetFlaggedStoreForTests,
} from './flaggedStore'
import { quotaStorage, fillWithTickerCaches } from '../lib/persistence/__tests__/quotaStorage'

const MANY = Array.from({ length: 30 }, (_, i) => `FLAG${i}`)
let ls

beforeEach(() => {
  __resetFlaggedStoreForTests()
  ls = quotaStorage(600_000)
  vi.stubGlobal('localStorage', ls)
  ls.setItem(FLAGGED_STORAGE_KEY, JSON.stringify(['NVDA', 'AMD']))
  fillWithTickerCaches(ls, { n: 500 })
})
afterEach(() => { vi.unstubAllGlobals() })

describe('a flag toggle on a full store', () => {
  it('precondition: the store is full', () => {
    expect(() => ls.setItem(FLAGGED_PENDING_KEY, JSON.stringify({ seq: 1, ops: Object.fromEntries(MANY.map((s) => [s, { op: 'add', seq: 1 }])) }))).toThrow(/quota/)
  })

  it('the toggle is PERSISTED and reaches the OUTBOX (caches were evicted to make room)', () => {
    expect(() => writeFlagged(['NVDA', 'AMD', ...MANY])).not.toThrow()
    expect(readFlagged()).toEqual(['NVDA', 'AMD', ...MANY])
    expect(Object.keys(readPending().ops).sort()).toEqual([...MANY].sort())
    expect(takeFlagOps().add.sort()).toEqual([...MANY].sort())
  })

  it('a remove is queued too', () => {
    writeFlagged(['NVDA'])
    expect(readPending().ops.AMD?.op).toBe('remove')
    expect(readFlagged()).toEqual(['NVDA'])
  })

  it('the server answer is applied, never thrown out of the sync', () => {
    expect(() => applyServerFlagged(['NVDA', 'AMD', ...MANY], 7)).not.toThrow()
    expect(readFlagged()).toEqual(['NVDA', 'AMD', ...MANY])
    expect(flaggedOwner()).toBe('7')
  })

  it('adoptLegacyCache and restoreFlagState do not throw either', () => {
    ls.removeItem('uct_flagged_owner')
    expect(() => adoptLegacyCache(9)).not.toThrow()
    const snap = snapshotFlagState()
    writeFlagged([...MANY])
    expect(() => restoreFlagState(snap)).not.toThrow()
    expect(readFlagged()).toEqual(['NVDA', 'AMD'])
  })
})

// Review of #5915 (probe C:/uct-runs/builders/review-5915/probe.mjs): a LEGACY device (a cached list, no owner mark)
// on a store full of member data (nothing evictable), with room for the owner mark but not the outbox.
describe('a legacy cache that cannot be queued is never lost', () => {
  const LEGACY = Array.from({ length: 60 }, (_, i) => `SYM${i}`)
  function legacyFullStore() {
    const s = quotaStorage(20_000)
    vi.stubGlobal('localStorage', s)
    s.setItem(FLAGGED_STORAGE_KEY, JSON.stringify(LEGACY))
    for (let i = 0; ; i += 1) { try { s.setItem(`uct.j2.notedraft.${i}`, 'x'.repeat(200)) } catch { break } }
    s.removeItem('uct.j2.notedraft.0')            // room for the owner mark, not for 60 queued adds
    return s
  }

  it('adoption fails without marking the owner; the server answer is laid OVER the cache; the next load adopts', () => {
    const s = legacyFullStore()
    expect(() => adoptLegacyCache(42)).not.toThrow()
    expect(s.getItem(FLAGGED_PENDING_KEY)).toBeNull()       // could not be queued ...
    expect(s.getItem(FLAGGED_OWNER_KEY)).toBeNull()         // ... so not marked adopted
    applyServerFlagged(['AAPL'], 42)                          // the first server answer, which never heard of them
    expect(readFlagged()).toEqual(expect.arrayContaining([...LEGACY, 'AAPL']))
    expect(s.getItem(FLAGGED_OWNER_KEY)).toBeNull()
    // the next load, with room again: adopted, queued, marked
    __resetFlaggedStoreForTests()
    for (let i = 1; i < 30; i += 1) s.removeItem(`uct.j2.notedraft.${i}`)
    adoptLegacyCache(42)
    expect(Object.keys(readPending().ops)).toEqual(expect.arrayContaining(LEGACY))
    expect(s.getItem(FLAGGED_OWNER_KEY)).toBe('42')
  })

  it('a toggle that cannot be queued does not change the cache (no flash the next sync reverts)', () => {
    const s = legacyFullStore()
    s.setItem(FLAGGED_OWNER_KEY, '42')
    for (let i = 0; ; i += 1) { try { s.setItem(`uct.j2.notedraft.z${i}`, 'x') } catch { break } }
    const before = s.getItem(FLAGGED_STORAGE_KEY)
    expect(() => writeFlagged([...LEGACY, 'NEWONE'])).not.toThrow()
    expect(s.getItem(FLAGGED_STORAGE_KEY)).toBe(before)
    expect(s.getItem(FLAGGED_PENDING_KEY)).toBeNull()
  })

  it('control: with room, the same legacy device is adopted at once', () => {
    const s = quotaStorage(1e6)
    vi.stubGlobal('localStorage', s)
    s.setItem(FLAGGED_STORAGE_KEY, JSON.stringify(LEGACY))
    adoptLegacyCache(42)
    expect(Object.keys(readPending().ops).sort()).toEqual([...LEGACY].sort())
    expect(s.getItem(FLAGGED_OWNER_KEY)).toBe('42')
    applyServerFlagged(['AAPL'], 42)
    expect(readFlagged()).toEqual(expect.arrayContaining([...LEGACY, 'AAPL']))
  })
})
