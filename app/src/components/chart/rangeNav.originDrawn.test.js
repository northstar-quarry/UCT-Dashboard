// (2026-12-27) rangeNav.originDrawn: do the rows drawn reach the bar an intraday Origin centres (StockChart startIntradayOrigin)?
import { describe, it, expect } from 'vitest'
import { originDrawn } from './rangeNav'

describe('originDrawn', () => {
  it('O1 the DG row: the first drawn bar after the store\'s first (2015 drawn, 2009 held): no', () => {
    expect(originDrawn({ drawnFirstMs: 1_420_000_000_000, firstMs: 1_250_000_000_000 })).toBe(false)
  })
  it('O2 the first drawn bar IS the bar it centres: yes, nothing older wanted', () => {
    expect(originDrawn({ drawnFirstMs: 5, firstMs: 5 })).toBe(true)
    expect(originDrawn({ drawnFirstMs: 4, firstMs: 5 })).toBe(true)
  })
  it('O3 rows older than it wanted: the first drawn bar strictly before it', () => {
    expect(originDrawn({ drawnFirstMs: 5, firstMs: 5, older: true })).toBe(false)
    expect(originDrawn({ drawnFirstMs: 4, firstMs: 5, older: true })).toBe(true)
  })
  it('O4 unmeasurable: no', () => {
    expect(originDrawn({ drawnFirstMs: NaN, firstMs: 5 })).toBe(false)
    expect(originDrawn({ drawnFirstMs: 5 })).toBe(false)
    expect(originDrawn()).toBe(false)
  })
})
