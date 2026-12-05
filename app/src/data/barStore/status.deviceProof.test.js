// status.deviceProof.test.js — a device copy fresh by its own stamp proves a quiet tail current (status._deviceProves).
import { describe, it, expect } from 'vitest'
import { deriveStatus } from './status'
import { STATUS } from './types'

const U = (iso) => Math.floor(Date.parse(iso) / 1000)
// Saturday 2026-12-05 13:00 ET: the last closed session is Friday 12-04 (close 16:00 ET = 21:00Z)
const SAT = Date.parse('2026-12-05T18:00:00Z')
const FRI_CLOSE = U('2026-12-04T21:00:00Z')
const quiet = (extra = {}) => ({
  key: 'THIN_5', tf: '5', restSeen: false, developing: null,
  bars: [{ t: U('2026-12-04T19:25:00Z') }, { t: U('2026-12-04T19:30:00Z') }],   // last trade 14:30 ET
  ...extra,
})

describe('a device copy whose stamp covers the frontier', () => {
  it('control: the same rows with no device stamp are behind (provisional)', () => {
    expect(deriveStatus(quiet(), { nowMs: SAT })).toBe(STATUS.PROVISIONAL)
  })
  it('is context when the device says it is complete through the last close', () => {
    expect(deriveStatus(quiet({ deviceRows: true, deviceThrough: FRI_CLOSE }), { nowMs: SAT })).toBe(STATUS.CONTEXT)
  })
  it('stays provisional on a stamp short of the last close, or none', () => {
    expect(deriveStatus(quiet({ deviceRows: true, deviceThrough: FRI_CLOSE - 60 }), { nowMs: SAT })).toBe(STATUS.PROVISIONAL)
    expect(deriveStatus(quiet({ deviceRows: true, deviceThrough: null }), { nowMs: SAT })).toBe(STATUS.PROVISIONAL)
    expect(deriveStatus(quiet({ deviceRows: false, deviceThrough: FRI_CLOSE }), { nowMs: SAT })).toBe(STATUS.PROVISIONAL)
  })
  it('never for an extended-hours judgement', () => {
    expect(deriveStatus(quiet({ deviceRows: true, deviceThrough: FRI_CLOSE }), { nowMs: SAT, session: 'eth' })).toBe(STATUS.PROVISIONAL)
  })
  it('an answered entry keeps the server rule', () => {
    expect(deriveStatus(quiet({ restSeen: true, deviceRows: true, deviceThrough: FRI_CLOSE }), { nowMs: SAT })).toBe(STATUS.UPDATING)
  })
  it('in the session: fresh within two minutes, not ten', () => {
    const now = Date.parse('2026-12-07T16:00:00Z')   // Monday 11:00 ET
    const rows = { bars: [{ t: U('2026-12-07T14:55:00Z') }, { t: U('2026-12-07T15:00:00Z') }] }   // last trade 10:00 ET
    expect(deriveStatus(quiet({ ...rows }), { nowMs: now })).toBe(STATUS.PROVISIONAL)
    expect(deriveStatus(quiet({ ...rows, deviceRows: true, deviceThrough: now / 1000 - 60 }), { nowMs: now })).toBe(STATUS.CONTEXT)
    expect(deriveStatus(quiet({ ...rows, deviceRows: true, deviceThrough: now / 1000 - 600 }), { nowMs: now })).toBe(STATUS.PROVISIONAL)
  })
  it('a daily copy behind its frontier is not changed', () => {
    const d = { key: 'THIN_D', tf: 'D', restSeen: false, developing: null, bars: [{ t: U('2026-12-02T00:00:00Z') }], deviceRows: true, deviceThrough: U('2026-12-05T00:00:00Z') }
    expect(deriveStatus(d, { nowMs: SAT })).toBe(STATUS.PROVISIONAL)
  })
})
