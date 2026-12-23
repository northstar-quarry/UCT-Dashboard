// ⭐⭐ (2026-12-22, a study of earnings that left out the earnings move) `bar.ta.eventStats(event, horizon, { base: 'before' })`:
// the return runs from the close of the bar BEFORE the event, so the event bar's own move is in it. Every number here is
// worked out by hand from the closes, for a report before the open and one after the close, on a daily chart and below a day.
import { beforeAll, describe, expect, it } from 'vitest'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'

let Q
beforeAll(async () => { Q = await loadSandbox() })
const EARN = 'EV-FRD-D0'
const pct = (from, to) => 100 * (to - from) / from
const program = (event, ask) => `indicator({ data: ['${EARN}'], outputs: { n: { type: 'value' }, avg: { type: 'value' } },
  compute(bar) { bar.set('ev', ${event}); const s = bar.ta.eventStats('ev', ${ask}); return { n: s.count, avg: s.avgPct } } })`
const run = (bars, event, ask, data = {}) => {
  const r = runScript(Q, program(event, ask), { bars, inputs: {}, data })
  const col = (k) => Array.from(r.columns[k], (v) => (Number.isFinite(v) ? v : null))
  return { n: col('n'), avg: col('avg') }
}
const REPORT = 'bar.earnings().reported'

describe('any event on a daily chart', () => {
  const C = [100, 101, 110, 99, 104, 106]
  const bars = C.map((c, i) => ({ t: 1767571200 + i * 86400, o: c, h: c + 1, l: c - 1, c, v: 1000 }))
  it('⭐ from the close before the event to the close horizon bars after it; the count moves on the same bar as by default', () => {
    const on2 = 'bar.index === 2'
    expect(run(bars, on2, "2, { base: 'before' }").avg[4]).toBeCloseTo(pct(101, 104), 9)
    expect(run(bars, on2, '2').avg[4]).toBeCloseTo(pct(110, 104), 9)
    expect(run(bars, on2, "2, { base: 'before' }").n).toEqual(run(bars, on2, '2').n)
    expect(run(bars, on2, "2, { base: 'before' }").n).toEqual([0, 0, 0, 0, 1, 1])
  })
  it("a horizon of 0 is the event bar's own move, with base 'before' only", () => {
    const r = run(bars, 'bar.index === 2', "0, { base: 'before' }")
    expect(r.n).toEqual([0, 0, 1, 1, 1, 1]); expect(r.avg[2]).toBeCloseTo(pct(101, 110), 9)
    expect(() => run(bars, 'bar.index === 2', '0')).toThrow(/eventStats needs a whole number of at least 1/)
  })
  it("an event with no bar before it, or no close there, is not counted; { base: 'event' }, {} and null are the default", () => {
    expect(run(bars, 'bar.index === 0', "1, { base: 'before' }").n.at(-1)).toBe(0)
    const hole = bars.map((b, i) => (i === 1 ? { ...b, c: null } : b))
    expect(run(hole, 'bar.index === 2', "1, { base: 'before' }").n.at(-1)).toBe(0)
    for (const same of ["2, { base: 'event' }", '2, {}', '2, null']) expect(run(bars, 'bar.index === 2', same)).toEqual(run(bars, 'bar.index === 2', '2'))
  })
  it('any other base or option is refused by name', () => {
    expect(() => run(bars, '0', "2, { base: 'open' }")).toThrow(/base is 'event' or 'before', got "open"/)
    expect(() => run(bars, '0', "2, { from: 'before' }")).toThrow(/no option 'from': it takes base/)
    expect(() => run(bars, '0', "2, 'before'")).toThrow(/opts is an object/)
  })
})

// THE WEEK: Mon 2026-01-12 .. Fri 16, then Mon 20 (the 19th is a holiday) .. Wed 22. A report BEFORE THE OPEN on Wed 14: the
// read falls to 0 on Wed itself. A report AFTER THE CLOSE on Tue 20: it falls to 1 on Wed 21. Either way that daily bar is
// the first session to trade on the news.
const DAYS = ['2026-01-12', '2026-01-13', '2026-01-14', '2026-01-15', '2026-01-16', '2026-01-20', '2026-01-21', '2026-01-22', '2026-01-23']
const SINCE = [60, 61, 0, 1, 2, 6, 1, 2, 3]
const CLOSE = [100, 100, 120, 121, 122, 122, 90, 91, 92]          // +20% on Wed 14, -26% on Wed 21

describe('an earnings report on a daily chart', () => {
  const bars = DAYS.map((t, i) => ({ t, o: CLOSE[i], h: CLOSE[i] + 1, l: CLOSE[i] - 1, c: CLOSE[i], v: 1000 }))
  const data = { [EARN]: SINCE }
  it('⭐ before the open: from the close of the day before the report; after the close: from the report day\'s own close', () => {
    const r = run(bars, REPORT, "1, { base: 'before' }", data)
    expect(r.n).toEqual([0, 0, 0, 1, 1, 1, 1, 2, 2])
    expect(r.avg[3]).toBeCloseTo(pct(100, 121), 9)                                   // Tue 13 -> Thu 15
    expect(r.avg[7]).toBeCloseTo((pct(100, 121) + pct(122, 91)) / 2, 9)               // Tue 20 -> Thu 22
  })
  it('CONTROL: by default both leave the move out', () => {
    expect(run(bars, REPORT, '1', data).avg[7]).toBeCloseTo((pct(120, 121) + pct(90, 91)) / 2, 9)
  })
})

// BELOW A DAY every bar reads the last FINISHED day's value, so 'reported' is true on the first bar of the session after the
// reaction (Thu 15 and Thu 22). Hourly bars from 08:30 to 18:30 New York: pre-market, the regular session, after hours.
describe('an earnings report below a day', () => {
  const HOURS = [8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18]
  const make = (days, move = {}) => days.flatMap((d) => HOURS.map((h) => {
    const i = DAYS.indexOf(d), c = (h < 9 ? CLOSE[Math.max(0, i - 1)] : CLOSE[i]) + (move[`${d} ${h}`] ?? 0) + h / 1000
    return { t: Date.parse(`${d}T${String(h + 5).padStart(2, '0')}:30:00Z`) / 1000, o: c, h: c + 1, l: c - 1, c, v: 1000, day: d, hour: h } }))
  // the after-the-close report trades that same evening: 95 in the 16:30, 17:30 and 18:30 bars of Tue 20
  const EVENING = { '2026-01-20 16': -27, '2026-01-20 17': -27, '2026-01-20 18': -27 }
  const bars = make(DAYS, EVENING)
  const readOn = (bs) => ({ [EARN]: bs.map((b) => { const i = DAYS.indexOf(b.day); return i > 0 ? SINCE[i - 1] : 59 }) })
  const at = (d, h) => bars.findIndex((b) => b.day === d && b.hour === h)
  it('the precondition: the report is known on the first bar of the session after its reaction', () => {
    const r = runScript(Q, `indicator({ data: ['${EARN}'], outputs: { r: { type: 'value' } }, compute(bar) { return { r: bar.earnings().reported ? 1 : 0 } } })`, { bars, inputs: {}, data: readOn(bars) })
    expect(Array.from(r.columns.r).flatMap((v, i) => (v === 1 ? [`${bars[i].day} ${bars[i].hour}`] : []))).toEqual(['2026-01-15 8', '2026-01-22 8'])
  })
  it('⭐ the return starts at the last regular close before the reaction session: before the open and after the close', () => {
    const r = run(bars, REPORT, "3, { base: 'before' }", readOn(bars))
    const wed = pct(bars[at('2026-01-13', 15)].c, bars[at('2026-01-15', 11)].c), next = pct(bars[at('2026-01-20', 15)].c, bars[at('2026-01-22', 11)].c)
    expect(r.avg[at('2026-01-15', 11)]).toBeCloseTo(wed, 9)
    expect(r.avg.at(-1)).toBeCloseTo((wed + next) / 2, 9)
    expect([wed > 20, next < -25]).toEqual([true, true])                              // the moves are in them
  })
  it('⛔ the evening of a report after the close already knows it: its bars are never the base', () => {
    const r = run(bars, REPORT, "3, { base: 'before' }", readOn(bars))
    expect(r.avg.at(-1)).not.toBeCloseTo((pct(bars[at('2026-01-13', 15)].c, bars[at('2026-01-15', 11)].c) + pct(bars[at('2026-01-20', 18)].c, bars[at('2026-01-22', 11)].c)) / 2, 3)
  })
  it('an event that is no report keeps the bar before it, on the same chart', () => {
    const i = at('2026-01-16', 11)
    expect(run(bars, `bar.index === ${i}`, "1, { base: 'before' }", readOn(bars)).avg.at(-1)).toBeCloseTo(pct(bars[i - 1].c, bars[i + 1].c), 9)
  })
  it('a report whose session before the reaction the chart does not hold is not counted', () => {
    const late = bars.filter((b) => b.day >= '2026-01-14')
    expect(run(late, REPORT, "3, { base: 'before' }", readOn(late)).n[at('2026-01-15', 18) - at('2026-01-14', 8)]).toBe(0)
  })
  it('a half day ends at 13:00: its 13:00 to 16:00 bars are no regular close', () => {
    // Wed 2025-12-24 closes at 13:00; the report is before the open on Fri 26 (the 25th is a holiday), known below a day on Mon 29
    const days = ['2025-12-23', '2025-12-24', '2025-12-26', '2025-12-29'], close = { '2025-12-23': 50, '2025-12-24': 60, '2025-12-26': 80, '2025-12-29': 82 }
    const half = days.flatMap((d) => HOURS.map((h) => { const c = close[d] + (d === '2025-12-24' && h >= 13 ? 9 : 0) + h / 1000; return { t: Date.parse(`${d}T${String(h + 5).padStart(2, '0')}:30:00Z`) / 1000, o: c, h: c, l: c, c, v: 1, day: d, hour: h } }))
    const data = { [EARN]: half.map((b) => [70, 71, 72, 0][days.indexOf(b.day)]) }
    const r = run(half, REPORT, "2, { base: 'before' }", data)
    expect(r.avg.at(-1)).toBeCloseTo(pct(60.012, 82.01), 9)
  })
  it('no later bar changes an earlier answer', () => {
    const whole = run(bars, REPORT, "3, { base: 'before' }", readOn(bars))
    for (const n of [30, 41, 60, 80]) {
      const cut = run(bars.slice(0, n), REPORT, "3, { base: 'before' }", readOn(bars.slice(0, n)))
      expect(cut).toEqual({ n: whole.n.slice(0, n), avg: whole.avg.slice(0, n) })
    }
  })
})
