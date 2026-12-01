// (2026-11-30) heldRowsWhole: what a press may paint past its bound when its key never answered.
//   W1 a whole session's rows: whole; the overnight gap between two sessions is no hole
//   W2 a regular-session bucket missing inside the view: not whole, unless a sealed span proves the range
//   W3 a closed session missing at the tail (classifyIntradayTail 'gapped'): not whole
//   W4 (review of #3487, N1) a thin name (most minutes empty): its gaps are its own, whole; a dense name with one real hole
//      is not
import { describe, it, expect, vi, afterEach } from 'vitest'
import { heldRowsWhole } from './useBarSnapshotBars'

afterEach(() => { vi.useRealTimers() })
const open = (d) => Date.UTC(2026, 10, d, 14, 30) / 1000     // Nov 2026: EST, 09:30 ET
const day = (d, step = 300) => Array.from({ length: 78 }, (_, i) => ({ t: open(d) + i * step }))

describe('heldRowsWhole', () => {
  it('W1 whole rows, the overnight gap is no hole', () => {
    vi.useFakeTimers(); vi.setSystemTime(Date.UTC(2026, 10, 13, 17, 0))   // Fri 12:00 ET
    const rows = [...day(12), ...day(13).filter((r) => r.t < open(13) + 150 * 60)]
    expect(heldRowsWhole(rows, '5', 200)).toBe(true)
  })
  it('W2 a missing regular-session bucket inside the view; proven by a sealed span it stands', () => {
    vi.useFakeTimers(); vi.setSystemTime(Date.UTC(2026, 10, 13, 17, 0))
    const rows = day(13).filter((r) => r.t < open(13) + 150 * 60 && r.t !== open(13) + 60 * 60)
    expect(heldRowsWhole(rows, '5', 200)).toBe(false)
    expect(heldRowsWhole(rows, '5', 200, { sealedSpans: [[rows[0].t - 3600, rows.at(-1).t + 300]] })).toBe(true)
  })
  it('W3 a closed session missing at the tail', () => {
    vi.useFakeTimers(); vi.setSystemTime(Date.UTC(2026, 10, 17, 17, 0))   // Tue 12:00 ET; Monday never held
    expect(heldRowsWhole(day(13), '5', 100)).toBe(false)
  })
  it('W4 a thin name with empty minutes paints; a dense name with a real hole holds', () => {
    vi.useFakeTimers(); vi.setSystemTime(Date.UTC(2026, 10, 13, 17, 0))
    const thin = Array.from({ length: 150 }, (_, i) => ({ t: open(13) + i * 60 })).filter((_, i) => i % 3 === 0)   // 1 in 3 minutes
    expect(heldRowsWhole(thin, '1', 40), 'a thin name held its empty minutes as holes').toBe(true)
    const dense = Array.from({ length: 150 }, (_, i) => ({ t: open(13) + i * 60 })).filter((_, i) => !(i >= 70 && i < 75))
    expect(heldRowsWhole(dense, '1', 140), 'a dense name with a five-minute hole painted').toBe(false)
  })
})
