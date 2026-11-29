// ⛔⛔ (2026-11-29, #3227) A CORRECTED HISTORY HELD FOR ITS DEEPER ROWS IS NEVER SHOWN AS COMPLETE. While the store holds a
// full answer under a risen history_rev for the new identity's deeper rows (network.historyStaging), the chart shows the
// OLD frame, whose rows predate the correction: the currentness verdict is UPDATING whatever its tail says.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { intradayBarCurrentness, isCurrentnessSettled, CURRENTNESS } from './marketSession'

const at = (y, mo, d, h, mi) => Math.floor(Date.UTC(y, mo - 1, d, h + 5, mi) / 1000)   // EST wall clock -> unix s
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(at(2026, 11, 24, 13, 0) * 1000 + 30_000) })   // Tue 13:00:30 ET
afterEach(() => vi.useRealTimers())

describe('the currentness verdict while a corrected history is held', () => {
  const current = { tf: '5', tailT: at(2026, 11, 24, 12, 55), session: 'rth', verifiedThrough: at(2026, 11, 24, 13, 0), serverStatus: 'verified' }
  it('a tail that is CURRENT reads UPDATING (never settled) while the history is held', () => {
    expect(intradayBarCurrentness(current)).toBe(CURRENTNESS.CURRENT)   // non-vacuous: complete on its own
    const held = intradayBarCurrentness({ ...current, historyStaging: true })
    expect(held).toBe(CURRENTNESS.UPDATING)
    expect(isCurrentnessSettled(held)).toBe(false)
  })
  it('a terminal no-data verdict still wins (nothing is held for a series that does not exist)', () => {
    expect(intradayBarCurrentness({ ...current, historyStaging: true, terminalNoData: true })).toBe(CURRENTNESS.UNAVAILABLE)
  })
})
