// ⛔ (2026-12-04, the owner's board at the open) THE SCANNER'S "UPDATED" TIME. The screener's live snapshot stamps
// `as_of` in epoch SECONDS; `new Date(seconds)` read it as milliseconds and the footer said "Updated 1:59 PM ET" at
// 9:32 AM (21 January 1970, 18:59 UTC, in New York). fmtScanTime reads seconds, milliseconds and date strings.
// Mutation proof: dropping the seconds branch -> U1 red ("1:59 PM").
import { describe, it, expect } from 'vitest'
import { fmtScanTime } from './scannerCapture'

const AS_OF = 1796394843.556766            // the live snapshot's own as_of, measured; its as_of_et was "09:34:03 ET"

describe('fmtScanTime', () => {
  it('U1 epoch seconds (the live snapshot): the real New York time', () => {
    expect(fmtScanTime(AS_OF)).toBe('9:34 AM')
    expect(fmtScanTime(String(AS_OF))).toBe('9:34 AM')
  })
  it('U2 epoch milliseconds and an ISO string read the same instant', () => {
    expect(fmtScanTime(AS_OF * 1000)).toBe('9:34 AM')
    expect(fmtScanTime(new Date(AS_OF * 1000).toISOString())).toBe('9:34 AM')
  })
  it('U3 nothing, zero, garbage: empty, never a 1970 time', () => {
    for (const v of [null, undefined, '', 0, -5, 'not a time', NaN]) expect(fmtScanTime(v)).toBe('')
  })
})
