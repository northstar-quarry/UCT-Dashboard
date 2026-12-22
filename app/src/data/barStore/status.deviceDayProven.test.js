// status.deviceDayProvenOf (2026-12-19): the daily paint's one exemption, read off the entry (its rows, `deviceThrough`, and the
// device copy's words `deviceSeedAsof` / `deviceNoDayRow`), and deriveStatus's D branch on it.
//   E1 a device D copy behind the frontier with the pack's word for the frontier: context; the same rows with no word: provisional
//   E2 never once the server answered, never without device rows, never past a forming row, never after a kill (no stamp)
import { describe, it, expect } from 'vitest'
import { deriveStatus, deviceDayProvenOf } from './status'
import { STATUS } from './types'

const SAT = Date.UTC(2026, 11, 12, 18)                      // Saturday 2026-12-12 13:00 ET: the frontier is Friday 12-11
const d = (iso) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 1000
const quiet = (extra = {}) => ({
  key: 'QUIET_D', tf: 'D', restSeen: false, developing: null, deviceRows: true, deviceThrough: d('2026-12-12'),
  bars: [{ t: d('2026-12-09') }, { t: d('2026-12-10') }], deviceSeedAsof: '2026-12-11', deviceNoDayRow: null, ...extra,
})

describe('the daily paint\'s one exemption', () => {
  it('E1 the pack\'s word for the frontier: context; no word, or the word for Thursday: provisional', () => {
    expect([deviceDayProvenOf(quiet(), SAT), deriveStatus(quiet(), { nowMs: SAT })]).toEqual([true, STATUS.CONTEXT])
    expect(deriveStatus(quiet({ deviceSeedAsof: null }), { nowMs: SAT })).toBe(STATUS.PROVISIONAL)
    expect(deriveStatus(quiet({ deviceSeedAsof: '2026-12-10' }), { nowMs: SAT })).toBe(STATUS.PROVISIONAL)
  })
  it('E2 an answer, no device rows, a forming row, a killed stamp, another timeframe: never', () => {
    expect(deviceDayProvenOf(quiet({ restSeen: true }), SAT)).toBe(false)
    expect(deriveStatus(quiet({ restSeen: true }), { nowMs: SAT })).toBe(STATUS.UPDATING)
    expect(deviceDayProvenOf(quiet({ deviceRows: false }), SAT)).toBe(false)
    expect(deviceDayProvenOf(quiet({ developing: { t: d('2026-12-11') } }), SAT)).toBe(false)
    expect(deviceDayProvenOf(quiet({ deviceThrough: null }), SAT)).toBe(false)
    expect(deviceDayProvenOf(quiet({ tf: 'W', key: 'QUIET_W' }), SAT)).toBe(false)
    expect(deviceDayProvenOf(null, SAT)).toBe(false)
  })
})
