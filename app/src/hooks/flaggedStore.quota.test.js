// 2026-12-22 — a flag toggle on a FULL localStorage. Before: writeFlagged threw inside recordOps, so the toggle never
// reached the outbox (or the server), and applyServerFlagged threw inside the sync's .then. Now the write evicts
// caches to make room, and nothing here throws.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import {
  writeFlagged, readFlagged, readPending, takeFlagOps, applyServerFlagged, adoptLegacyCache, flaggedOwner,
  snapshotFlagState, restoreFlagState, FLAGGED_STORAGE_KEY, FLAGGED_PENDING_KEY,
} from './flaggedStore'
import { quotaStorage, fillWithTickerCaches } from '../lib/persistence/__tests__/quotaStorage'

const MANY = Array.from({ length: 30 }, (_, i) => `FLAG${i}`)
let ls

beforeEach(() => {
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
