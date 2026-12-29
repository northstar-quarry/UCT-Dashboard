// ⭐⭐ (2026-12-27, the cloud A/B's design-6 rows) AN INTRADAY RANGE PRESS WHOSE FRAME REACHES PAST THE ROWS DRAWN HOLDS ITS
// FRAME UNTIL THE ROWS COMING ARE DRAWN (rangeNav.rangeWindowHold / rangeWindowReady, StockChart holdRangeForWindow).
// The production shape: 3M on a 5m chart framed 6,156 bars back on the 1,142 rows drawn (from = -5,015) while the store
// already held 7,142 rows the chart drew 234 ms later: "filled 1142->4000 visible bars".
import { describe, it, expect } from 'vitest'
import { rangeWindowHold, rangeWindowReady, RANGE_WINDOW_HOLD_MS } from './rangeNav'

const DAY = 86400000
// JETS 5m, c6-6576w pair-2: 1,142 rows drawn, 7,142 held, the frame 6,156 bars back
const jets = { from: 1141 - 6156, need: 6156, drawnRows: 1142, drawnFirstMs: 1080 * DAY, storeRows: 7142, storeFirstMs: 1040 * DAY }

describe('rangeWindowHold: hold the frame only for rows that are coming', () => {
  it('H1 the store holds rows the chart has not drawn: held, nothing asked (they are the store\'s)', () => {
    expect(rangeWindowHold({ ...jets, canAsk: true })).toEqual({ ask: false })
  })
  it('H2 the store holds no more and the frame is still blank: held, the next window asked', () => {
    expect(rangeWindowHold({ ...jets, storeRows: 1142, storeFirstMs: jets.drawnFirstMs, canAsk: true })).toEqual({ ask: true })
  })
  it('H3 the store holds rows, too few for the frame: held for them AND the next window asked', () => {
    expect(rangeWindowHold({ ...jets, storeRows: 3000, storeFirstMs: 1070 * DAY, canAsk: true })).toEqual({ ask: true })
  })
  it('H4 frames now: no blank, the drawn rows cover the frame, the history whole, nothing askable', () => {
    expect(rangeWindowHold({ ...jets, from: 3 }), 'no blank left of the first drawn row').toBeNull()
    expect(rangeWindowHold({ ...jets, from: -0.4 }), 'a rounding sliver is no blank').toBeNull()
    expect(rangeWindowHold({ ...jets, drawnRows: 7142 }), 'drawn rows cover the frame').toBeNull()
    const none = { ...jets, storeRows: 1142, storeFirstMs: jets.drawnFirstMs }
    expect(rangeWindowHold({ ...none, whole: true, canAsk: true }), 'proved whole: the blank is honest').toBeNull()
    expect(rangeWindowHold({ ...none, canAsk: false }), 'no older window can be asked').toBeNull()
  })
  it('H5 rows held but undrawn are waited for even on a whole history (the blank is not honest until they are drawn)', () => {
    expect(rangeWindowHold({ ...jets, whole: true, canAsk: true })).toEqual({ ask: false })
  })
  it('H6 the hold is bounded, below the 6 s history stall', () => {
    expect(RANGE_WINDOW_HOLD_MS).toBeGreaterThan(400)
    expect(RANGE_WINDOW_HOLD_MS).toBeLessThanOrEqual(1500)
  })
})

describe('rangeWindowReady: framed once the rows it frames are drawn', () => {
  it('R1 never while the store holds rows the chart has not drawn, even with the read settled', () => {
    expect(rangeWindowReady({ ...jets, settled: true })).toBe(false)
  })
  it('R2 drawn rows cover the frame (the production landing: 7,142 drawn)', () => {
    expect(rangeWindowReady({ ...jets, drawnRows: 7142, drawnFirstMs: jets.storeFirstMs, settled: false })).toBe(true)
  })
  it('R3 drawn rows are all the store holds: ready once the asked window settled, not before', () => {
    const all = { ...jets, drawnRows: 3000, drawnFirstMs: 1070 * DAY, storeRows: 3000, storeFirstMs: 1070 * DAY }
    expect(rangeWindowReady({ ...all, settled: false })).toBe(false)
    expect(rangeWindowReady({ ...all, settled: true })).toBe(true)
  })
  it('R4 a window that came short (fewer rows than the frame, all of them drawn, the read settled) is ready: framed, not held', () => {
    expect(rangeWindowReady({ ...jets, drawnRows: 5000, drawnFirstMs: 1050 * DAY, storeRows: 5000, storeFirstMs: 1050 * DAY, settled: true })).toBe(true)
  })
})
