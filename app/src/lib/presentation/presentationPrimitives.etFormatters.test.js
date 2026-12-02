// THE ET TIME FORMATTERS BUILD THEIR Intl FORMATTER ONCE (2026-12-02, speed rig 46922771273: 15 ms of every second at
// rest on the owner's board, the news tape formatting a time per row per render). Same text as the per-call
// `toLocaleTimeString` / `toLocaleString` they replace:
//   T1 formatTimeEt (with and without seconds, with a zone suffix) equals the old call over a spread of instants
//   T2 formatDateTimeEt equals the old call, "Invalid Date ET" included
//   T3 (red first) a thousand calls construct no Intl.DateTimeFormat after the first of each shape
//   T4 CONTROL: the counter sees a construction
import { describe, it, expect, vi, afterEach } from 'vitest'
import { formatTimeEt, formatDateTimeEt } from './presentationPrimitives'

const TZ = 'America/New_York'
const oldTime = (v, seconds) => {
  const o = { timeZone: TZ, hour: 'numeric', minute: '2-digit', hour12: true }
  if (seconds) o.second = '2-digit'
  return new Date(v).toLocaleTimeString('en-US', o)
}
const oldDateTime = (sec) => `${new Date(sec * 1000).toLocaleString('en-US', {
  timeZone: TZ, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit', hour12: true,
})} ET`
// midnight and noon ET, both DST changes of 2026, a leap day, the epoch, a far date, sub-second values
const INSTANTS = [0, 1, 999, 86_399_000, Date.UTC(2024, 1, 29, 5, 0, 0), Date.UTC(2026, 2, 8, 6, 59, 59), Date.UTC(2026, 2, 8, 7, 0, 0),
  Date.UTC(2026, 10, 1, 5, 59, 59), Date.UTC(2026, 10, 1, 6, 0, 0), Date.UTC(2026, 11, 2, 5, 0, 0), Date.UTC(2026, 11, 2, 17, 0, 0),
  Date.UTC(2026, 11, 2, 14, 30, 5, 250), Date.UTC(2099, 5, 15, 3, 4, 5), 1_700_000_000_123]
for (let i = 0; i < 200; i++) INSTANTS.push(1_600_000_000_000 + i * 7_919_333)

afterEach(() => { vi.restoreAllMocks() })

describe('the ET time formatters', () => {
  it('T1 formatTimeEt equals the per-call toLocaleTimeString', () => {
    for (const v of INSTANTS) {
      if (!v) continue                                   // (a falsy value is `absent`, as before)
      expect(formatTimeEt(v), String(v)).toBe(oldTime(v, false))
      expect(formatTimeEt(v, { seconds: true }), String(v)).toBe(oldTime(v, true))
      expect(formatTimeEt(new Date(v), { seconds: true, zoneSuffix: 'ET' })).toBe(`${oldTime(v, true)} ET`)
      expect(formatTimeEt(new Date(v).toISOString())).toBe(oldTime(v, false))
    }
    expect(formatTimeEt(0)).toBe(null)
    expect(formatTimeEt('not a date', { absent: 'x' })).toBe('x')
  })
  it('T2 formatDateTimeEt equals the per-call toLocaleString', () => {
    for (const v of INSTANTS) expect(formatDateTimeEt(v / 1000), String(v)).toBe(oldDateTime(v / 1000))
    expect(formatDateTimeEt(1e300), 'a finite number past the Date range').toBe(oldDateTime(1e300))
    expect(formatDateTimeEt(NaN)).toBe(null)
  })
  it('T3 (red first) repeated calls construct no formatter', () => {
    formatTimeEt(1); formatTimeEt(1, { seconds: true }); formatDateTimeEt(1)      // each shape exists
    const Real = Intl.DateTimeFormat
    let made = 0
    vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(function (...a) { made += 1; return new Real(...a) })
    new Intl.DateTimeFormat('en-US')
    expect(made, 'T4 CONTROL: the counter sees a construction').toBe(1)
    made = 0
    for (let i = 0; i < 1000; i++) { formatTimeEt(1_700_000_000_000 + i * 1000, { seconds: i % 2 === 0 }); formatDateTimeEt(1_700_000_000 + i) }
    expect(made).toBe(0)
  })
})
