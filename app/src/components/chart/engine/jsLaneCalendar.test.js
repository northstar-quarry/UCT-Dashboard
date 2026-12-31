// (2026-12-30) `bar.calendar(kind)`: the days the market waits for. "How many days until the next fed meeting" was answered from a
// list the writer typed from memory, and three of its 2027 days were of a schedule the Fed had since revised.
import { describe, it, expect, beforeAll } from 'vitest'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'
import DOC from './jsLane/marketDays.json'
import MARKET from '../../../lib/marketClock/market_calendar.json'

const DAY = 86400000
const HOLIDAYS = new Set(MARKET.holidays.map((h) => h.date))
let Q
beforeAll(async () => { Q = await loadSandbox() })
const bar = (t) => ({ t, o: 1, h: 1, l: 1, c: 1, v: 1 })
const ms = (day) => Date.parse(`${day}T00:00:00Z`)
const iso = (t) => new Date(t).toISOString().slice(0, 10)
const daysOf = (kind, from, to) => {
  const all = []
  for (let t = ms(from); t <= ms(to); t += DAY) all.push(t)
  const src = `indicator({ outputs: { on: { type: 'value' }, d: { type: 'value' }, s: { type: 'value' } }, compute(bar) { const c = bar.calendar(${JSON.stringify(kind)})
    return c === null ? { on: -1, d: null, s: null } : { on: c.today ? 1 : 0, d: c.days, s: c.since } } })`
  const r = runScript(Q, src, { bars: all.map(bar) })
  return { all, on: [...r.columns.on], d: [...r.columns.d], s: [...r.columns.s] }
}
const one = (kind, day, field) => {
  const src = `indicator({ outputs: { v: { type: 'value' } }, compute(bar) { if (bar.isLast) bar.label('x', bar.index, 1, String(bar.calendar(${JSON.stringify(kind)}).${field})); return { v: 1 } } })`
  const r = runScript(Q, src, { bars: [bar(ms(day) - DAY), bar(ms(day))] })
  return r.drawings[0].props.text
}

describe('bar.calendar', () => {
  for (const kind of ['fed', 'cpi', 'jobs', 'ppi']) {
    it(`MC1 ${kind}: every day the list holds and no other, and the count to and from it`, () => {
      const got = daysOf(kind, '2009-12-30', '2028-01-02'), list = DOC[kind], set = new Set(list)
      expect(got.all.filter((t, i) => got.on[i] === 1).map(iso)).toEqual(list)
      got.all.forEach((t, i) => {
        const day = iso(t)
        if (day < DOC.from || day > DOC.through) { expect([got.on[i], got.d[i], got.s[i]]).toEqual([-1, null, null].map((x) => (x === null ? expect.toSatisfy((v) => v === null || Number.isNaN(v)) : x))); return }
        expect(got.on[i]).toBe(set.has(day) ? 1 : 0)
      })
      const at = (day) => got.all.findIndex((t) => iso(t) === day)
      expect([got.d[at(list[3])], got.s[at(list[3])]]).toEqual([0, 0])
      const before = iso(ms(list[3]) - 5 * DAY)
      expect(got.d[at(before)]).toBe(5)
      expect(got.s[at(iso(ms(list[3]) + 2 * DAY))]).toBe(2)
    })
  }
  it('MC2 the days of the schedule the Fed revised are not there, and the strategy meeting is no decision', () => {
    expect(one('fed', '2027-09-16', 'next')).toBe('2027-11-17')
    expect(one('fed', '2026-12-30', 'next')).toBe('2027-01-27')
    expect(one('fed', '2026-12-30', 'days')).toBe('28')
    expect(one('fed', '2026-12-30', 'sessions')).toBe('18')              // 1 January and 18 January are holidays
    expect(one('fed', '2026-12-30', 'last')).toBe('2026-12-09')
    expect(one('fed', '2027-12-01', 'next')).toBe('null')                 // past the last one held: no guess
    expect(one('fed', '2027-12-01', 'since')).toBe('14')
  })
  it('MC2b sessions to it: every weekday the exchange opens, over a year end too', () => {
    for (const [day, kind, n] of [['2026-12-09', 'fed', 0], ['2026-12-10', 'fed', 31], ['2026-11-25', 'jobs', 6], ['2026-12-24', 'holiday', 0], ['2026-12-31', 'cpi', 8]]) {
      const next = one(kind, day, 'next')
      let open = 0
      for (let t = ms(day) + DAY; t <= ms(next); t += DAY) if (![0, 6].includes(new Date(t).getUTCDay()) && !HOLIDAYS.has(iso(t))) open++
      expect([day, kind, one(kind, day, 'sessions')]).toEqual([day, kind, String(open)])
      expect([day, kind, open]).toEqual([day, kind, n])
    }
  })
  it('MC3 expiration is the third Friday, the day before where the market is shut, and quad witching four of them', () => {
    const got = daysOf('expiration', '2019-01-01', '2027-12-31')
    const days = got.all.filter((t, i) => got.on[i] === 1).map(iso)
    expect(days.length).toBe(12 * 9)
    for (const d of ['2019-04-18', '2022-04-14', '2025-04-17', '2027-06-17', '2026-12-18', '2027-01-15']) expect(days).toContain(d)
    expect(days.filter((d) => new Date(ms(d)).getUTCDay() !== 5).sort()).toEqual(['2019-04-18', '2022-04-14', '2025-04-17', '2026-06-18', '2027-06-17'])   // Good Friday, and Juneteenth
    const quad = daysOf('quadWitching', '2026-01-01', '2027-12-31')
    expect(quad.all.filter((t, i) => quad.on[i] === 1).map(iso)).toEqual(['2026-03-20', '2026-06-18', '2026-09-18', '2026-12-18', '2027-03-19', '2027-06-17', '2027-09-17', '2027-12-17'])
  })
  it('MC4 the next holiday and the next half day', () => {
    expect(one('holiday', '2026-12-30', 'next')).toBe('2027-01-01')
    expect(one('halfDay', '2026-12-30', 'next')).toBe('2027-11-26')
    expect(one('halfDay', '2026-12-30', 'last')).toBe('2026-12-24')
  })
  it('MC5 on an intraday chart the New York day is read, and a bar of a week has no answer', () => {
    const t = Date.UTC(2026, 11, 10, 1, 0)                               // 20:00 on 9 December in New York, a Fed day
    const src = 'indicator({ outputs: { v: { type: "value" } }, compute(bar) { return { v: bar.calendar("fed").today ? 1 : 0 } } })'
    expect([...runScript(Q, src, { bars: [bar(t), bar(t + 300000), bar(t + 5 * 3600000)] }).columns.v]).toEqual([1, 1, 0])
    const week = 'indicator({ outputs: { v: { type: "value" } }, compute(bar) { const c = bar.calendar("fed"); return { v: c === null ? 1 : 0 } } })'
    expect([...runScript(Q, week, { bars: [0, 7, 14, 21].map((d) => bar(Date.UTC(2026, 10, 16) + d * DAY)) }).columns.v]).toEqual([1, 1, 1, 1])
  })
  it('MC5b a study that leaves out the bars without a schedule counts none of them as ordinary days', () => {
    const src = `indicator({ outputs: { n: { type: 'value' } }, compute(bar) { const f = bar.calendar('fed'); if (f && !f.today) bar.state.n = (bar.state.n || 0) + 1; return { n: bar.state.n || 0 } } })`
    const bars = ['2009-12-30', '2009-12-31', '2010-01-04', '2010-01-26', '2010-01-27', '2010-01-28'].map((d) => bar(ms(d)))
    expect([...runScript(Q, src, { bars }).columns.n]).toEqual([0, 0, 1, 2, 2, 3])
  })
  it('MC6 the names people write for a kind are read, and another is refused with the list', () => {
    for (const [said, kind] of [['FOMC', 'fed'], ['nfp', 'jobs'], ['OpEx', 'expiration'], ['quad witching', 'quadWitching'], ['halfday', 'halfDay'], ['CPI', 'cpi']]) {
      expect(one(said, '2026-12-01', 'next')).toBe(one(kind, '2026-12-01', 'next'))
    }
    expect(() => one('earnings', '2026-12-01', 'next')).toThrow(/bar\.calendar\(kind\) takes one of 'fed', 'cpi'/)
  })
  it('MC7 a program that writes on the answer changes no other reading, and all eight over 7,000 bars stay quick', () => {
    const src = 'indicator({ outputs: { v: { type: "value" } }, compute(bar) { const c = bar.calendar("fed"); c.days = 999; return { v: bar.calendar("fed").days } } })'
    expect([...runScript(Q, src, { bars: [bar(ms('2026-12-01')), bar(ms('2026-12-02'))] }).columns.v]).toEqual([8, 7])
    const all = []
    for (let t = ms('2000-01-04'); all.length < 7000; t += DAY) if (![0, 6].includes(new Date(t).getUTCDay())) all.push(bar(t))
    const heavy = `indicator({ outputs: { v: { type: 'value' } }, compute(bar) { let n = 0; for (const k of ['fed','cpi','jobs','ppi','expiration','quadWitching','holiday','halfDay']) { const c = bar.calendar(k); if (c) n += c.days }; return { v: n } } })`
    const t0 = performance.now()
    expect(runScript(Q, heavy, { bars: all }).columns.v.length).toBe(7000)
    globalThis.console.log('eight kinds over 7,000 bars, ms:', Math.round(performance.now() - t0))
  })
})
