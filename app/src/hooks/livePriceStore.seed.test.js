// (2026-11-29, 3C) the boot's first quotes seed the shared store only where it has NO entry: a poll's (or a push's)
// answer is never overwritten by the earlier boot one, and an entry without a real price is skipped.
import { beforeEach, describe, expect, it } from 'vitest'
import { __resetForTest, getSnapshot, seedPrices } from './livePriceStore'

describe('seedPrices', () => {
  beforeEach(() => __resetForTest())
  it('fills empty entries, skips degraded ones, and never overwrites one already there', () => {
    expect(seedPrices({ AAPL: { price: 10 }, BAD: { price: 0 }, NOPE: null })).toBe(true)
    expect(getSnapshot().AAPL).toEqual({ price: 10 })
    expect(getSnapshot().BAD).toBeUndefined()
    expect(seedPrices({ AAPL: { price: 9 } })).toBe(false)
    expect(getSnapshot().AAPL).toEqual({ price: 10 })
  })
})
