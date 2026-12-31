// @vitest-environment node
// A device copy the handoff commits on must be one the CHART then paints. For a daily chart during the session the
// chart has its own age rule for a today-dated bar (utils/marketSession.isDailyTodayBarStaleForPaint, read by
// components/chart/useBarSnapshotBars with the copy's saved time = its `through`). The device rule allowed
// DEVICE_FRESH_MS (120 s) where the chart allows 90: a daily copy 90-120 s old committed and was then refused, a
// blank chart for the new symbol (review of #2407). The rail asks the chart's own function, never a number.
import { describe, it, expect } from 'vitest'
import { deviceCopyFresh, deviceCopyOfLastNight, savedWmBehind, DEVICE_FRESH_MS } from './fresh'
import { isDailyTodayBarStaleForPaint, dailyCachePaintVerdict, DAILY_CLOSE_SETTLE_MS } from '../../utils/marketSession'

const NOW = Date.UTC(2026, 10, 18, 16, 31)               // Wed 2026-11-18 11:31 ET: the session is open
const SEC = Math.floor(NOW / 1000)
const TODAY = '2026-11-18'

describe('a daily device copy is fresh only while the chart would paint it', () => {
  it('mid-session, at every age: fresh by the device rule implies paintable by the chart\'s daily gate', () => {
    let fresh = 0, refused = 0
    for (let age = 0; age <= 180; age += 5) {
      const through = SEC - age
      const chartRefuses = isDailyTodayBarStaleForPaint(TODAY, through * 1000, NOW)
      for (const tf of ['D', 'W', 'M']) {
        if (deviceCopyFresh(through, tf, NOW)) { fresh++; expect(chartRefuses, `${tf} copy ${age} s old`).toBe(false) }
      }
      if (chartRefuses) refused++
    }
    expect(fresh).toBeGreaterThan(0)                      // not vacuous: young copies are fresh...
    expect(refused).toBeGreaterThan(0)                    // ...and the sweep reaches ages the chart refuses
  })

  it('a copy the chart still paints is not refused by the device rule (the bound is the chart\'s, not a tighter one)', () => {
    for (let age = 0; age <= 180; age += 5) {
      const through = SEC - age
      if (!isDailyTodayBarStaleForPaint(TODAY, through * 1000, NOW) && age * 1000 <= DEVICE_FRESH_MS) {
        expect(deviceCopyFresh(through, 'D', NOW), `D copy ${age} s old`).toBe(true)
      }
    }
  })

  it('intraday copies keep DEVICE_FRESH_MS (the chart has no such gate for them)', () => {
    expect(deviceCopyFresh(SEC - (DEVICE_FRESH_MS / 1000 - 5), '5', NOW)).toBe(true)
    expect(deviceCopyFresh(SEC - (DEVICE_FRESH_MS / 1000 + 5), '5', NOW)).toBe(false)
  })
})

// ⭐ (2026-12-23, boards brief B2) THE EVENING OF THE SESSION. After the close a D copy holding the server's own day row (live.js,
// the minute frames' DAILY section) is complete through the newest frame; the whole-day rule wanted 00:00 UTC (19:00 EST). It
// is fresh as during the session: within the session's D bound, once past the close + its settle. Every bound is the chart's
// own function, asked, never a number: what the device rule passes, the chart's daily paint verdict and W / M rule paint.
const EVE_DAY = '2026-12-22'                               // Tue: a regular session, 16:00 close, EST (UTC-5)
const etMs = (iso, hh, mm, ss = 0) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10), hh + 5, mm, ss)
const EVE = etMs(EVE_DAY, 17, 30)
const EVE_SEC = EVE / 1000
const CLOSE_SEC = etMs(EVE_DAY, 16, 0) / 1000
const SEED_STAMP = Date.UTC(2026, 11, 22) / 1000             // a seed as of Mon 12-21: complete through 00:00 UTC of 12-22

describe('the evening of the session: a D / W / M copy holding the day row is fresh by the session\'s own bound', () => {
  it('a copy 30 s old at 17:30 ET is fresh for D, W and M (it was refused until 19:00 ET)', () => {
    for (const tf of ['D', 'W', 'M']) expect(deviceCopyFresh(EVE_SEC - 30, tf, EVE), tf).toBe(true)
  })
  it('at every age, fresh by the device rule implies the chart paints it: the daily verdict ok, the W / M copy not behind', () => {
    let fresh = 0, stale = 0
    for (let age = 0; age <= 300; age += 5) {
      const through = EVE_SEC - age
      if (deviceCopyFresh(through, 'D', EVE)) {
        fresh++
        expect(dailyCachePaintVerdict(EVE_DAY, through * 1000, {}, EVE), `D ${age} s old`).toBe('ok')
        expect(savedWmBehind(through * 1000, EVE), `W / M ${age} s old`).toBe(false)
      } else stale++
    }
    expect(fresh).toBeGreaterThan(0)                      // not vacuous: young copies pass...
    expect(stale).toBeGreaterThan(0)                      // ...and the sweep reaches ages the rule refuses
  })
  it('the bound is the session\'s D bound: 85 s old passes, 95 s old (the newest frame late) is refused', () => {
    expect(deviceCopyFresh(EVE_SEC - 85, 'D', EVE)).toBe(true)
    expect(deviceCopyFresh(EVE_SEC - 95, 'D', EVE)).toBe(false)
    expect(deviceCopyFresh(EVE_SEC - 95, 'W', EVE)).toBe(false)
  })
  it('never before the close settles: a copy through 16:04 at 16:04:30 is refused, through 16:05:30 at 16:06 passes', () => {
    const settle = CLOSE_SEC + DAILY_CLOSE_SETTLE_MS / 1000
    expect(deviceCopyFresh(settle - 60, 'D', (settle - 30) * 1000)).toBe(false)
    expect(deviceCopyFresh(settle + 30, 'D', (settle + 60) * 1000)).toBe(true)
    // the chart refuses a today-dated copy saved before the settle too: the device rule never passes what it refuses
    expect(dailyCachePaintVerdict(EVE_DAY, (settle - 60) * 1000, {}, (settle - 30) * 1000)).not.toBe('ok')
  })
  it('the seed alone (no row of the session) is not fresh in the evening, nor an evening copy kept until the next morning', () => {
    expect(deviceCopyFresh(SEED_STAMP, 'D', EVE)).toBe(false)
    expect(deviceCopyFresh(SEED_STAMP, 'W', EVE)).toBe(false)
    expect(deviceCopyFresh(EVE_SEC - 30, 'D', etMs('2026-12-23', 8, 0))).toBe(false)
  })
  it('intraday is unchanged: complete through the close is fresh at any hour of the evening', () => {
    expect(deviceCopyFresh(CLOSE_SEC, '5', EVE)).toBe(true)
    expect(deviceCopyFresh(CLOSE_SEC - 60, '5', EVE)).toBe(false)
  })
  // (review of #6220, F5) SUMMER: EDT (UTC-4), the close at 20:00 UTC, 00:00 UTC = 20:00 ET: the evening rule runs to the
  // end of the frames, the whole-day rule takes over at that same moment, no gap and no overlap
  it('in summer (EDT) the window is 16:05 to 20:00 ET, with the same 90 s and settle bounds', () => {
    const S_DAY = '2026-07-14'                                  // Tue, a regular session
    const edt = (hh, mm, ss = 0) => Date.UTC(2026, 6, 14, hh + 4, mm, ss)
    const at = (hh, mm, age) => deviceCopyFresh(edt(hh, mm) / 1000 - age, 'D', edt(hh, mm))
    expect(at(17, 30, 30)).toBe(true)
    expect(at(19, 58, 30)).toBe(true)                           // still the evening rule: before 00:00 UTC
    expect(at(17, 30, 95)).toBe(false)                          // the newest frame late
    expect(deviceCopyFresh(edt(16, 4) / 1000, 'D', edt(16, 4, 30))).toBe(false)   // before the close settles
    expect(deviceCopyFresh(edt(16, 5, 30) / 1000, 'W', edt(16, 6))).toBe(true)
    expect(deviceCopyFresh(edt(20, 0) / 1000, 'D', edt(22, 0))).toBe(true)        // the frames' end = 00:00 UTC: whole day
    expect(deviceCopyFresh(edt(19, 59) / 1000, 'D', edt(22, 0))).toBe(false)
    expect(deviceCopyFresh(Date.UTC(2026, 6, 14) / 1000, 'D', edt(17, 30))).toBe(false)   // the seed alone (as of 07-13)
    expect(dailyCachePaintVerdict(S_DAY, (edt(17, 30) / 1000 - 30) * 1000, {}, edt(17, 30))).toBe('ok')
  })
  it('from 00:00 UTC the whole-day rule stands as before (a copy complete through 20:00 ET is fresh all night)', () => {
    const night = etMs(EVE_DAY, 22, 0)
    expect(deviceCopyFresh(etMs(EVE_DAY, 20, 0) / 1000, 'D', night)).toBe(true)
    expect(deviceCopyFresh(etMs(EVE_DAY, 18, 59) / 1000, 'D', night)).toBe(false)
  })
})

// ⭐ (2026-12-30) IS THE COPY LAST NIGHT'S? What a copy SAYS of its series (where it starts: barStore/persist wholeStart) is taken from
// the newest nightly pack there can be, and that pack ends with the last session BEFORE today, whatever the hour.
describe('a copy of the last session before today (deviceCopyOfLastNight)', () => {
  const stamp = (iso) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 1000 + 86400   // a pack's stamp
  const et = (iso, hh, mm = 0) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10), hh + 5, mm)
  it.each([
    ['in the session', et('2026-12-30', 11, 14), '2026-12-29', '2026-12-28'],
    ['before the open', et('2026-12-30', 8), '2026-12-29', '2026-12-28'],
    ['in the evening, before the night\'s packs', et('2026-12-30', 21), '2026-12-29', '2026-12-28'],
    ['after midnight: the day has turned', et('2026-12-31', 1), '2026-12-30', '2026-12-29'],
    ['on Saturday after the holiday', et('2027-01-02', 12), '2026-12-31', '2026-12-30'],
    ['on the Monday after it', et('2027-01-04', 10), '2026-12-31', '2026-12-30'],
    ['the day after a half day', et('2026-12-28', 10), '2026-12-24', '2026-12-23'],
  ])('%s', (_, now, lastNight, older) => {
    expect(deviceCopyOfLastNight(stamp(lastNight), now)).toBe(true)
    expect(deviceCopyOfLastNight(stamp(older), now)).toBe(false)
  })
  it('one the live minutes brought forward is newer still; no stamp or no clock: no', () => {
    const now = et('2026-12-30', 11, 14)
    expect(deviceCopyOfLastNight(now / 1000 - 60, now)).toBe(true)
    for (const bad of [null, undefined, NaN, Infinity, '1798588800']) {
      expect(deviceCopyOfLastNight(bad, now)).toBe(false)
      expect(deviceCopyOfLastNight(stamp('2026-12-29'), bad)).toBe(false)
    }
  })
  it('it is not the painting rule: in the session that one still refuses last night\'s copy', () => {
    expect(deviceCopyFresh(stamp('2026-12-29'), 'D', et('2026-12-30', 11, 14))).toBe(false)
  })
})
