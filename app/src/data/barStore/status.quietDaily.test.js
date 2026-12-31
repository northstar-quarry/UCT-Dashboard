// (2026-12-29) deriveStatus's D branch asks status.deviceDayProvenOf: a daily copy the build named the server's whole daily is
// `context` (it paints), though its newest day is before the paint frontier. Any other such copy stays `provisional`.
import { describe, it, expect } from 'vitest'
import { deriveStatus } from './status'
import { initialState, reduce } from './reducer'
import { ACTION, STATUS, keyOf } from './types'

const SAT = Date.UTC(2026, 11, 12, 18)                      // Saturday 2026-12-12 13:00 ET: the frontier is Friday 12-11
const FRI_END = Date.UTC(2026, 11, 12) / 1000
const K = keyOf({ sym: 'QADR', tf: 'D' })
const DEV = ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10'].map((t) => ({ t, o: 50, h: 60, l: 40, c: 50, v: 100 }))
const at = (nowMs, day_ok) => {
  const s = initialState(K, { nowMs })
  return reduce(s, { type: ACTION.DEVICE_HIT, key: K, gen: s.gen, payload: { sym: 'QADR', bars: DEV, through: FRI_END, saved_at: FRI_END * 1000, ...(day_ok ? { day_ok } : {}) } }, { nowMs })
}

describe('the status of a daily copy that ends before the last session', () => {
  it('named for that session: context; not named, or named for another one: provisional', () => {
    expect(at(SAT, '2026-12-11').status).toBe(STATUS.CONTEXT)
    expect(at(SAT, null).status).toBe(STATUS.PROVISIONAL)
    expect(at(SAT, '2026-12-10').status).toBe(STATUS.PROVISIONAL)
  })
  it("from Monday's open it is provisional again, and an answered entry is judged as ever", () => {
    const s = at(SAT, '2026-12-11')
    expect(deriveStatus(s, { nowMs: Date.UTC(2026, 11, 14, 14, 29) })).toBe(STATUS.CONTEXT)
    expect(deriveStatus(s, { nowMs: Date.UTC(2026, 11, 14, 14, 30) })).toBe(STATUS.PROVISIONAL)
    expect(deriveStatus({ ...s, restSeen: true }, { nowMs: SAT })).toBe(STATUS.UPDATING)
  })
})
