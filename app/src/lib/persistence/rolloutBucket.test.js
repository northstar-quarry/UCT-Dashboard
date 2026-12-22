// 2026-12-22 — a rollout bucket that cannot be STORED never means OUT. Before, every copy returned 100 when the
// bucket write threw, so a full localStorage turned the features rolled out to 100% OFF for that member.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { rolloutBucket, rolloutOverride, __resetRolloutBucketsForTests } from './rolloutBucket'
import {
  _barsPushEnabled, BARS_PUSH_ROLLOUT_PCT, _switchReserveEnabled, SWITCH_RESERVE_PCT,
  _intradaySmoothSwitchEnabled, _intradayLoadAnchorEnabled, _switchAbortEnabled, _seedLiveEnabled,
  _correctFirstPaintEnabled,
} from '../../components/StockChart'
import { barsHistorySplitEnabled, BARS_HISTORY_SPLIT_ROLLOUT_PCT } from '../../utils/barsHistorySplit'
import { _intradayCompletenessOn, INTRADAY_COMPLETENESS_PCT } from '../../utils/marketSession'
import { resolveJ2Shell, J2_SHELL_ROLLOUT_PCT } from '../../pages/journal-2-0/shellFlag'
import { quotaStorage, fillWithTickerCaches, quotaError } from './__tests__/quotaStorage'

// a FULL store with nothing evictable in reach of the bucket write (the bucket path never evicts: it is on the chart
// path, and a full store must cost it nothing new)
function fullStore() {
  const ls = quotaStorage(200_000)
  fillWithTickerCaches(ls, { n: 50 })
  vi.spyOn(ls, 'setItem')
  return ls
}

beforeEach(() => { __resetRolloutBucketsForTests() })
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); __resetRolloutBucketsForTests() })

describe('a 100% rollout stays ON when the bucket cannot be stored', () => {
  it('precondition: every dial under test is at 100', () => {
    expect([BARS_PUSH_ROLLOUT_PCT, SWITCH_RESERVE_PCT, BARS_HISTORY_SPLIT_ROLLOUT_PCT, INTRADAY_COMPLETENESS_PCT, J2_SHELL_ROLLOUT_PCT])
      .toEqual([100, 100, 100, 100, 100])
  })

  it('full store: bars push, switch reserve, deep history, intraday completeness and the J2 shell are all ON', () => {
    const ls = fullStore()
    vi.stubGlobal('localStorage', ls)
    expect(() => ls.setItem('uct.barsPush.bucket', '5')).toThrow(/quota/)     // the store is full
    expect(_barsPushEnabled()).toBe(true)
    expect(_switchReserveEnabled()).toBe(true)
    expect(barsHistorySplitEnabled()).toBe(true)
    expect(_intradayCompletenessOn()).toBe(true)
    expect(resolveJ2Shell()).toBe('v5')
    // the remaining gates resolve without throwing on a full store (their dials may sit below 100)
    for (const f of [_intradaySmoothSwitchEnabled, _intradayLoadAnchorEnabled, _switchAbortEnabled, _seedLiveEnabled, _correctFirstPaintEnabled]) {
      expect(typeof f()).toBe('boolean')
    }
  })

  it('the page\'s bucket is stable, and the failed write is tried ONCE per key, never on each call', () => {
    const ls = fullStore()
    vi.stubGlobal('localStorage', ls)
    const a = rolloutBucket('uct.switchReserve.bucket')
    for (let i = 0; i < 5; i += 1) expect(rolloutBucket('uct.switchReserve.bucket')).toBe(a)
    const writes = ls.setItem.mock.calls.filter(([k]) => k === 'uct.switchReserve.bucket').length
    expect(writes).toBe(1)
  })

  it('storage BLOCKED (the getter throws): still ON, never the old "no storage = out"', () => {
    const desc = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { const e = new Error('denied'); e.name = 'SecurityError'; throw e } })
    try {
      expect(_barsPushEnabled()).toBe(true)
      expect(barsHistorySplitEnabled()).toBe(true)
      expect(resolveJ2Shell()).toBe('v5')
      expect(rolloutOverride('uct.barsPush.enabled')).toBeNull()
    } finally {
      if (desc) Object.defineProperty(globalThis, 'localStorage', desc)
      else delete globalThis.localStorage
    }
  })

  it('getItem throwing (a store that cannot be read): ON', () => {
    vi.stubGlobal('localStorage', { getItem() { throw quotaError() }, setItem() { throw quotaError() } })
    expect(_switchReserveEnabled()).toBe(true)
    expect(_intradayCompletenessOn()).toBe(true)
  })
})

describe('what did not change', () => {
  it('a stored bucket still wins, and a fresh one is persisted when the store has room', () => {
    const ls = quotaStorage(1e6)
    vi.stubGlobal('localStorage', ls)
    ls.setItem('uct.barsPush.bucket', '37')
    expect(rolloutBucket('uct.barsPush.bucket')).toBe(37)
    const b = rolloutBucket('uct.seedLive.bucket')
    expect(ls.getItem('uct.seedLive.bucket')).toBe(String(b))
    expect(b).toBeGreaterThanOrEqual(0)
    expect(b).toBeLessThan(100)
  })

  it('the per-browser override still decides first ("0" = out, even when the bucket is stored IN)', () => {
    const ls = quotaStorage(1e6)
    vi.stubGlobal('localStorage', ls)
    ls.setItem('uct.barsPush.bucket', '0')
    ls.setItem('uct.barsPush.enabled', '0')
    expect(_barsPushEnabled()).toBe(false)
    ls.setItem('uct.j2.shell', 'v8')
    expect(resolveJ2Shell()).toBe('v8')
  })

  it('a realm with NO Web Storage (node, a worker) keeps the old answer: out', () => {
    vi.stubGlobal('localStorage', undefined)
    expect(rolloutBucket('uct.barsPush.bucket')).toBe(100)
    expect(_barsPushEnabled()).toBe(false)
    expect(resolveJ2Shell()).toBe('v8')
  })
})
