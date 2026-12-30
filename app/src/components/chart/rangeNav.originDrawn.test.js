// (2026-12-27) rangeNav.originDrawn: do the rows drawn reach the store's first row as the view draws it (StockChart
// startIntradayOrigin)? `firstMs` comes from chartDerived.viewRowsOf, never the raw first row (review of #6613).
import { describe, it, expect } from 'vitest'
import { originDrawn } from './rangeNav'

describe('originDrawn', () => {
  it('O1 the DG row: the first drawn bar after the store\'s first (2019 drawn, 2003 held): no', () => {
    expect(originDrawn({ drawnFirstMs: 1563206400000, firstMs: 1063184400000 })).toBe(false)
  })
  it('O2 the first drawn bar is the store\'s first, or older: yes', () => {
    expect(originDrawn({ drawnFirstMs: 5, firstMs: 5 })).toBe(true)
    expect(originDrawn({ drawnFirstMs: 4, firstMs: 5 })).toBe(true)
  })
  it('O3 the view draws none of the store\'s rows (no first row): nothing to wait for', () => {
    expect(originDrawn({ drawnFirstMs: 5, firstMs: NaN })).toBe(true)
    expect(originDrawn({ drawnFirstMs: 5 })).toBe(true)
  })
  it('O4 the rows drawn unmeasurable: no', () => {
    expect(originDrawn({ drawnFirstMs: NaN, firstMs: 5 })).toBe(false)
  })
})
