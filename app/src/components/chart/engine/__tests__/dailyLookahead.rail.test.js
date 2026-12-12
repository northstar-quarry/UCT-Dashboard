// ⭐⭐⭐ (2026-12-12) AN INTRADAY BAR NEVER SEES A DAILY VALUE FROM A DAY THAT HAS NOT CLOSED, whatever the source and however
// its daily bars are stamped. ⚰️ LIVE: a cash index's daily bar (SPX, NDX, VIX, RUT) is stamped MIDNIGHT UTC of its date;
// read in New York it was filed a day early, so every 5-minute bar of a day showed that day's OWN close (VIX 2026-12-11:
// 23.25, not 12-10's 26.23). Every stamp our sources serve is here, through every reader that puts a daily, weekly or
// monthly value on intraday bars. Synthetic bars; the truth is the calendar, by hand.
import { beforeEach, describe, expect, it } from 'vitest'
import { projectFrameColumns, frameKey } from '../mtfProjection.js'
import { dailyReadSupplyFor } from '../dailyReadSupply.js'
import { sessionKeyedRowsOf } from '../otherSymbols.js'
import { parseFormula } from '../ast/parse.js'
import { interpret } from '../ast/interpret.js'
import { createBinder } from '../binder'
import { createFakeChart } from './fakeChart'
import * as registry from '../nativeRegistry'

const iso = (s) => new Date(s * 1000).toISOString().slice(0, 10)
const days = (from, n, every = false) => {
  const out = []
  for (let d = Date.UTC(...from) / 1000; out.length < n; d += 86400) if (every || ![0, 6].includes(new Date(d * 1000).getUTCDay())) out.push(d)
  return out
}
/** Each source, as its daily bars are stamped. `every`: it trades every day. */
const SOURCES = {
  'a stock or an ETF (an ISO date)': { stamp: iso },
  'a cash index: SPX, NDX, VIX, RUT (midnight UTC)': { stamp: (d) => d },
  'breadth, a market indicator, an economic series (an ISO date)': { stamp: iso },
  'crypto (the ISO date of a UTC day, every day)': { stamp: iso, every: true },
  'a vendor\'s stamp at the session\'s open (14:30 UTC)': { stamp: (d) => d + 14.5 * 3600 },
}
// November to January: both sides of a clock change, two month ends and a New Year
const FROM = [2025, 9, 20]
const COUNT = 60
const fives = (d) => [0, 5, 385].map((m) => d + 14.5 * 3600 + m * 60 + (d < Date.UTC(2025, 10, 2) / 1000 ? -3600 : 0))
const weekOf = (d) => Math.floor((d / 86400 + 3) / 7)
const monthOf = (d) => iso(d).slice(0, 7)
/** The index of the newest day whose `unit` (day, week, month) had ENDED before `d`'s began. */
const lastClosed = (all, d, unit) => { let j = -1; all.forEach((x, i) => { if (unit(x) < unit(d)) j = i }); return j }

describe.each(Object.entries(SOURCES))('%s', (_name, { stamp, every }) => {
  const all = days(FROM, COUNT, every)
  const daily = all.map((d, i) => ({ t: stamp(d), o: 0, h: 0, l: 0, c: 100 + i, v: 1 }))
  const closes = daily.map((b) => b.c)
  const chart = all.slice(5).flatMap((d) => fives(d).map((t) => ({ t, o: 1, h: 1, l: 1, c: 1, v: 1, d })))

  it('calculated on daily bars: every bar shows the previous day\'s value, never its own day\'s', () => {
    const got = projectFrameColumns(daily, { v: closes }, 'D', chart, '5', { newestFinal: true })
    expect(got.stale).toBe(false)
    chart.forEach((b, i) => {
      const own = all.indexOf(b.d)
      if (got.columns.v[i] >= closes[own]) throw new Error(`LOOK-AHEAD: ${iso(b.d)} reads ${got.columns.v[i]}, its own day or later`)
      expect(got.columns.v[i], iso(b.d)).toBe(closes[own - 1])
    })
  })
  it.each([['W', weekOf], ['M', monthOf]])('calculated on %s bars: never the period it is in', (frame, unit) => {
    // one bar per period, stamped as the source stamps it, on the period's FIRST day
    const firsts = all.filter((d, i) => i === 0 || unit(d) !== unit(all[i - 1]))
    const rows = firsts.map((d, i) => ({ t: stamp(d), o: 0, h: 0, l: 0, c: 500 + i, v: 1 }))
    const got = projectFrameColumns(rows, { v: rows.map((b) => b.c) }, frame, chart, '5', { newestFinal: true })
    chart.forEach((b, i) => {
      const j = lastClosed(firsts, b.d, unit)
      if (j < 0) expect(got.columns.v[i]).toBeNaN()
      else expect(got.columns.v[i], iso(b.d)).toBe(500 + j)
    })
  })
  it('a formula\'s or a script\'s own daily read (`tf(close, "D")`)', () => {
    const def = { compute: { kind: 'ast', trees: { a: parseFormula('tf(close, "D")').ast } } }
    const frames = new Map([[frameKey('D', 'X'), { bars: daily, status: 'available', newestBarIsForming: false }]])
    const { frame } = dailyReadSupplyFor(def, frames, 'X', '5')
    const got = frame.place(closes, chart, '5')
    chart.forEach((b, i) => expect(got[i], iso(b.d)).toBe(closes[all.indexOf(b.d) - 1]))
  })
  it('the bar-by-bar lane keys each daily row by its own date', () => {
    expect(sessionKeyedRowsOf(daily).map((r) => r.t)).toEqual(all.map(iso))
  })
})

describe('⛔ one bad row never changes how a symbol is read (RUT\'s vendor history holds a Saturday, a flat copy of Friday\'s)', () => {
  const sat = Date.UTC(2025, 10, 15) / 1000
  const all = days(FROM, COUNT)
  const chart = all.slice(5).flatMap((d) => fives(d).map((t) => ({ t, o: 1, h: 1, l: 1, c: 1, v: 1, d })))
  const of = (list) => ({ v: list.map((b) => b.c), dow: Array.from(interpret(parseFormula('dayofweek').ast, list, {}, undefined, undefined, { tf: 'D' })) })
  it.each([['an index (midnight UTC)', (d) => d], ['a stock (an ISO date)', iso]])('%s with that row: every bar still reads the last day before its own', (_n, stamp) => {
    const dates = [...all, sat].sort((a, b) => a - b)
    const rows = dates.map((d, i) => ({ t: stamp(d), o: 1, h: 1, l: 1, c: 100 + i, v: 1 }))
    const got = projectFrameColumns(rows, of(rows), 'D', chart, '5', { newestFinal: true })
    chart.forEach((b, i) => {
      const prev = dates.filter((d) => d < b.d).at(-1)
      expect(got.columns.v[i], iso(b.d)).toBe(100 + dates.indexOf(prev))
      expect(got.columns.dow[i], iso(b.d)).toBe(new Date(prev * 1000).getUTCDay() + 1)
    })
  })
  it('CONTROL: a market that trades every day, stamped midnight UTC, still opens at midnight', () => {
    const rows = days(FROM, COUNT, true).map((d) => ({ t: d, o: 1, h: 1, l: 1, c: 1, v: 1 }))
    expect(Array.from(interpret(parseFormula('time').ast, rows, {}, undefined, undefined, { tf: 'D' }))).toEqual(rows.map((b) => b.t))
  })
})

describe('through the chart\'s binder, on an intraday index chart', () => {
  let fake
  let binder
  beforeEach(() => { fake = createFakeChart(); binder = createBinder({ chart: fake.chart, LWC: fake.LWC }) })
  const all = days(FROM, COUNT)
  const rows = all.map((d, i) => ({ t: d, o: 0, h: 0, l: 0, c: 100 + i, v: 1 }))
  const chart = all.slice(-4).flatMap((d) => fives(d).map((t) => ({ t, o: 1, h: 1, l: 1, c: 1, v: 1, d })))
  const drawn = (source, key) => {
    const avg = { instanceId: 'm', defId: 'movingAverage', inputs: { source, period: 1, maType: 'sma', color: '#abcdef' }, calculationTimeframe: 'D' }
    binder.sync({ enabled: true, instances: [avg], registry, bars: chart, adjustTime: (t) => t, plan: { fresh: true },
      resolvePlacement: () => ({ paneIndex: 0, scaleId: 'right', scaleOptions: null }), tf: '5', sym: key,
      frames: new Map([['D|SPX', { bars: rows, status: 'available', newestBarIsForming: false }],
        ['D|SPY', { bars: rows.map((b) => ({ ...b, t: iso(b.t), c: 9000 })), status: 'available', newestBarIsForming: false }]]) })
    const b = binder.bindings().find((x) => x.key === 'm::ma')
    return b ? fake.calls.filter((c) => c.id === b.series.__id && c.method === 'setData').pop().args[0].map((p) => p.value) : null
  }
  it('SPX, 5 minutes, calculated on daily bars: yesterday\'s close', () => {
    expect(drawn('close', 'SPX')).toEqual(chart.map((b) => 100 + all.indexOf(b.d) - 1))
  })
  it('SPY, 5 minutes, reading SPX on daily bars (`sym:SPX:close`): yesterday\'s SPX close, not today\'s', () => {
    expect(drawn('sym:SPX:close', 'SPY')).toEqual(chart.map((b) => 100 + all.indexOf(b.d) - 1))
  })
})
