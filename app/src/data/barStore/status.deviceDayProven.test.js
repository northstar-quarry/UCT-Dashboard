// status.deviceDayProvenOf (2026-12-29): is this D entry the server's whole daily though its newest row is before the paint
// frontier? Read off the entry (its rows, `deviceThrough`, the device copy's word `deviceDayOk`), and the reducer's rules
// for the word.
//   E1 a named D copy behind the frontier: yes; the same rows with no word, or another session's: no
//   E2 never once the server answered, without device rows, under a forming row, after a kill, on another timeframe
//   E3 never with its switch off (pressSwitch pressDayMarkOn), nor once a kill was seen on the open page, though the entry holds the word
//   R1 the word comes with a device copy and goes with any other local copy, an invalidate and a no-data answer
//   R2 an entry whose newest row is another copy's never carries it
import { describe, it, expect, afterEach } from 'vitest'
import { deviceDayProvenOf } from './status'
import { initialState, reduce } from './reducer'
import { ACTION, keyOf } from './types'
import { __setPressDayMarkForTests } from '../../components/chart/pressSwitch'
import { noteDeviceStoreStopped, __resetChartSpeedForTests } from '../../lib/chartSpeed'

const SAT = Date.UTC(2026, 11, 12, 18)                      // Saturday 2026-12-12 13:00 ET: the frontier is Friday 12-11
const d = (iso) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 1000
const FRI_END = d('2026-12-12')
const quiet = (extra = {}) => ({
  key: 'QUIET_D', tf: 'D', restSeen: false, developing: null, deviceRows: true, deviceThrough: FRI_END,
  bars: [{ t: d('2026-12-09') }, { t: d('2026-12-10') }], deviceDayOk: '2026-12-11', ...extra,
})

afterEach(() => { __resetChartSpeedForTests(); __setPressDayMarkForTests(null) })

describe('an entry the build named', () => {
  it('E1 named for the frontier: yes; no word, or the word for Thursday: no', () => {
    expect(deviceDayProvenOf(quiet(), SAT)).toBe(true)
    expect(deviceDayProvenOf(quiet({ deviceDayOk: null }), SAT)).toBe(false)
    expect(deviceDayProvenOf(quiet({ deviceDayOk: '2026-12-10' }), SAT)).toBe(false)
    expect(deviceDayProvenOf(quiet(), Date.UTC(2026, 11, 14, 14, 30)), "Monday's open").toBe(false)
  })
  it('E2 an answer, no device rows, a forming row, a killed stamp, another timeframe, no rows, no clock: never', () => {
    for (const x of [{ restSeen: true }, { deviceRows: false }, { developing: { t: d('2026-12-11') } }, { deviceThrough: null }, { tf: 'W', key: 'QUIET_W' }, { bars: [] }]) {
      expect(deviceDayProvenOf(quiet(x), SAT), JSON.stringify(x)).toBe(false)
    }
    expect([deviceDayProvenOf(null, SAT), deviceDayProvenOf(quiet(), undefined)]).toEqual([false, false])
  })
  it('E3 the switch off, or a kill on the open page: never', () => {
    __setPressDayMarkForTests(false)
    expect(deviceDayProvenOf(quiet(), SAT)).toBe(false)
    __setPressDayMarkForTests(null)
    expect(deviceDayProvenOf(quiet(), SAT), 'CONTROL').toBe(true)
    noteDeviceStoreStopped()
    expect(deviceDayProvenOf(quiet(), SAT)).toBe(false)
  })
})

const K = keyOf({ sym: 'QADR', tf: 'D' })
const row = (iso, c = 50) => ({ t: iso, o: 50, h: 60, l: 40, c, v: 100 })
const DEV = ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10'].map((x) => row(x))
const ctx = { nowMs: SAT }
const device = (s, bars = DEV, day_ok = '2026-12-11') => reduce(s, { type: ACTION.DEVICE_HIT, key: K, gen: s.gen, payload: { sym: 'QADR', bars, through: FRI_END, saved_at: FRI_END * 1000, ...(day_ok ? { day_ok } : {}) } }, ctx)
const saved = (s, bars) => reduce(s, { type: ACTION.IDB_HIT, key: K, gen: s.gen, payload: { sym: 'QADR', bars, saved_at: SAT - 3600e3 } }, ctx)

describe("the reducer's word", () => {
  it('R1 it comes with the device copy; a copy with no word never adds the field', () => {
    const s = device(initialState(K, ctx))
    expect([s.deviceDayOk, deviceDayProvenOf(s, SAT)]).toEqual(['2026-12-11', true])
    const none = device(initialState(K, ctx), DEV, null)
    expect(['deviceDayOk' in none, deviceDayProvenOf(none, SAT)]).toEqual([false, false])
    // the same rows named later: a change of the entry (the word alone)
    const later = device(none)
    expect([later === none, later.deviceDayOk]).toEqual([false, '2026-12-11'])
    // a word that changes nothing else of the entry, not its status either (another session's), is still its word
    const other = device(none, DEV, '2026-12-10')
    expect([other === none, other.deviceDayOk, other.status === none.status]).toEqual([false, '2026-12-10', true])
    // ...and no longer named: gone
    expect(device(later, DEV, null).deviceDayOk).toBe(null)
  })
  it('R1 another local copy, an invalidate, a no-data answer and a kill take it away', () => {
    const s = device(initialState(K, ctx))
    const joined = saved(s, [row('2026-12-03'), row('2026-12-04'), ...DEV])
    expect(joined.deviceRows, 'NON-VACUITY: the device rows stay').toBe(true)
    expect(joined.bars.length).toBe(6)
    expect(joined.deviceDayOk).toBe(null)
    expect(device(joined).deviceDayOk, "the device's next copy says it again").toBe('2026-12-11')
    expect(reduce(s, { type: ACTION.INVALIDATE, key: K, reason: 'test' }, ctx).deviceDayOk).toBe(null)
    expect(reduce(s, { type: ACTION.REST_ERROR, key: K, gen: s.gen, payload: { error: 'no_data' } }, ctx).deviceDayOk).toBe(null)
    expect(deviceDayProvenOf(reduce(s, { type: ACTION.DEVICE_KILLED, key: K }, ctx), SAT)).toBe(false)
  })
  it('R2 a saved copy ends on a day the device copy lacks (the server dropped it since): the word is not said', () => {
    const ok = device(saved(initialState(K, ctx), DEV.slice(0, 3)))
    expect([ok.deviceRows, ok.deviceDayOk], "CONTROL: the newest row is the device copy's").toEqual([true, '2026-12-11'])
    const s = device(saved(initialState(K, ctx), DEV), DEV.slice(0, 3))
    expect(s.deviceRows, 'NON-VACUITY: the copies joined').toBe(true)
    expect(s.bars[s.bars.length - 1].t, "NON-VACUITY: the newest row is the saved copy's").toBe(d('2026-12-10'))
    expect([s.deviceDayOk ?? null, deviceDayProvenOf(s, SAT)]).toEqual([null, false])
  })
})
