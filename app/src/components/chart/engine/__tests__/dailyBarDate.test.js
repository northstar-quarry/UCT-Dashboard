// ⭐⭐ (2026-12-12) WHAT A DAILY BAR'S DATE IS. A cash index's daily, weekly and monthly bars are keyed by the MIDNIGHT UTC of
// their date (`api/index_bars.py`), every other source's by the ISO date. Both are that date, in every reader: a formula's
// calendar fields, a script's `time`, the weekly and monthly keying, a drawing's place. Synthetic bars.
import { describe, expect, it } from 'vitest'
import { barDateKey, barOpenInstant, computeClock, computePeriodCalendar, keepsMidnightInstants } from '../../indicators.js'
import { barDays, interpret } from '../ast/interpret.js'
import { parseFormula } from '../ast/parse.js'
import { makeBarClock } from '../objectRenderState.js'

const DAY = 86400
const weekdays = (from, n) => {
  const out = []
  for (let d = Date.UTC(...from) / 1000; out.length < n; d += DAY) if (![0, 6].includes(new Date(d * 1000).getUTCDay())) out.push(d)
  return out
}
const bar = (t, i) => ({ t, o: 100 + i, h: 102 + i, l: 99 + i, c: 101 + i, v: 1000 + i })
const iso = (t) => new Date(t * 1000).toISOString().slice(0, 10)
const SPX = weekdays([2024, 11, 23], 300).map(bar)
const STOCK = SPX.map((b) => ({ ...b, t: iso(b.t) }))
const run = (f, bars, tf = 'D') => Array.from(interpret(parseFormula(f).ast, bars, {}, undefined, undefined, { tf }))

describe('a daily bar keyed by midnight UTC is its UTC date', () => {
  it('by hand: Friday is Friday, the year turns on its first bar, and the bar opened at 09:30 New York', () => {
    const at = (day) => SPX.findIndex((b) => iso(b.t) === day)
    expect(run('dayofweek', SPX)[at('2025-01-03')]).toBe(6)               // Pine's: 1 = Sunday, so Friday is 6
    expect([run('year', SPX)[at('2024-12-31')], run('year', SPX)[at('2025-01-01')]]).toEqual([2024, 2025])
    expect(run('hour * 100 + minute', SPX)[at('2025-07-01')]).toBe(930)
    expect(run('dayofmonth', SPX)[at('2025-07-01')]).toBe(1)
  })
  it.each(['year', 'month', 'dayofmonth', 'dayofweek', 'hour', 'minute', 'time'])('%s is what the same dates give a stock', (name) => {
    expect(run(name, SPX)).toEqual(run(name, STOCK))
  })
  it('every clock and period column is a stock\'s, on daily, weekly and monthly bars', () => {
    for (const tf of ['D', 'W', 'M']) {
      const days = tf === 'D' ? SPX : tf === 'W' ? SPX.filter((b) => new Date(b.t * 1000).getUTCDay() === 1)
        : Array.from({ length: 30 }, (_, i) => bar(Date.UTC(2023, i, 1) / 1000, i))
      const dated = days.map((b) => ({ ...b, t: iso(b.t) }))
      expect(computeClock(days, tf, false), tf).toEqual(computeClock(dated, tf, false))
      expect(computePeriodCalendar(days, tf), tf).toEqual(computePeriodCalendar(dated, tf))
    }
  })
  it('year to date restarts on the first session of the year, and a weekly and monthly read is a stock\'s', () => {
    for (const f of ['cumSince(volume, year != year[1])', 'tf(close, "W")', 'tf(close, "M")']) expect(run(f, SPX), f).toEqual(run(f, STOCK))
  })
  it('a history from before 1990 is read too (it blanked every date field)', () => {
    const old = weekdays([1987, 9, 12], 20).map(bar)
    expect(run('year', old).every((y) => y === 1987)).toBe(true)
    expect(run('dayofweek', old)[5]).toBe(2)                              // Black Monday, 19 October 1987
    expect(iso(old[5].t)).toBe('1987-10-19')
  })
  it('is the date the weekly and monthly keying reads (`barDays`), bar for bar', () => {
    expect(SPX.map((b) => barDateKey(b.t, 'D'))).toEqual(barDays(SPX))
  })
})

describe('⛔ and nothing else is', () => {
  it('an intraday bar at 00:00 UTC is 19:00 New York the evening before, as it was', () => {
    const t = Date.UTC(2025, 0, 4) / 1000
    expect(barDateKey(t, '60')).toBe(null)
    expect(barOpenInstant(t, '60')).toBe(t)
    expect(Array.from(computeClock([bar(t - 3600, 0), bar(t, 1)], '60', false).dayofweek)).toEqual([6, 6])
  })
  it('a daily bar stamped at its open keeps that instant (a stock\'s 14:30 UTC, an FX pair\'s 22:00)', () => {
    for (const s of [14.5, 22]) { const t = Date.UTC(2025, 0, 3) / 1000 + s * 3600; expect(barOpenInstant(t, 'D')).toBe(t) }
  })
  it('a market that trades every day opens at 00:00 UTC: its series keeps its instants (TradingView\'s BTCUSD)', () => {
    const btc = Array.from({ length: 30 }, (_, i) => bar(Date.UTC(2025, 0, 1) / 1000 + i * DAY, i))
    expect(run('time', btc)).toEqual(btc.map((b) => b.t))
    expect(makeBarClock(btc, 'D').timeAtInstant(btc.at(-1).t + 9 * DAY)).toBe(btc.at(-1).t + 9 * DAY)
  })
  it('⛔ one stray weekend row never speaks for a series (RUT holds a Saturday, 2025-04-26, a flat copy of Friday\'s)', () => {
    const sat = Date.UTC(2025, 3, 26) / 1000
    const rut = [...SPX, bar(sat, 999)].sort((a, b) => a.t - b.t)
    const day = (t) => rut.findIndex((b) => b.t === t)
    expect(run('dayofweek', rut)[day(sat - DAY)]).toBe(6)
    expect(run('dayofweek', rut)[day(sat + 2 * DAY)]).toBe(2)
    expect(keepsMidnightInstants(rut, 'D')).toBe(false)
    // and not even a whole stray weekend, nor on a window that holds little else
    expect(keepsMidnightInstants([...rut, bar(sat + DAY, 998)].sort((a, b) => a.t - b.t), 'D')).toBe(false)
    expect(keepsMidnightInstants(rut.slice(day(sat) - 1, day(sat) + 2), 'D')).toBe(false)
    expect(keepsMidnightInstants(rut.slice(day(sat) - 1, day(sat) + 1), 'D')).toBe(false)
  })
  it('a market that trades every day, with days missing, is still one', () => {
    const btc = Array.from({ length: 60 }, (_, i) => bar(Date.UTC(2025, 0, 1) / 1000 + i * DAY, i)).filter((_, i) => i % 9 !== 3)
    expect(keepsMidnightInstants(btc, 'D')).toBe(true)
  })
  it('⭐⭐ (2026-12-23) a YYYYMMDD int, our store\'s own key, is that date, every day of a century, on every timeframe it keys', () => {
    for (let d = Date.UTC(1950, 0, 1); d < Date.UTC(2050, 0, 1); d += DAY * 1000) {
      const day = new Date(d).toISOString().slice(0, 10)
      const n = Number(day.replaceAll('-', ''))
      for (const tf of ['D', 'W', 'M']) if (barDateKey(n, tf) !== day || barOpenInstant(n, tf) !== barOpenInstant(day, tf)) throw new Error(`${n} ${tf}`)
      if (barOpenInstant(n, 'D') === null || barDateKey(n, '60') !== null) throw new Error(String(n))
    }
  })
  it('⛔ a number that spells no day is not one, and a series of store keys never keeps "midnight instants"', () => {
    for (const n of [20250230, 20251301, 20250100, 19000100, 20250115.5, 1, 99999999]) expect(barDateKey(n, 'D'), String(n)).toBe(null)
    const every = Array.from({ length: 30 }, (_, i) => bar(Number(new Date(Date.UTC(2025, 0, 1 + i)).toISOString().slice(0, 10).replaceAll('-', '')), i))
    expect(keepsMidnightInstants(every, 'D')).toBe(false)
    // read as seconds, 2014 to 2021 is one Saturday of 1970 and 2022 to 2030 its Sunday
    expect(keepsMidnightInstants(Array.from({ length: 13 }, (_, i) => bar((2014 + i) * 10000 + 601, i)), 'D')).toBe(false)
    expect(run('dayofmonth', every)).toEqual(every.map((_, i) => i + 1))
  })
})

describe('a drawing placed by a bar\'s `time` stands on that bar, and on the chart\'s future slots', () => {
  const clock = makeBarClock(SPX, 'D')
  it('on every bar, in the bar\'s own key', () => {
    const time = run('time', SPX)
    expect(time.map((t) => clock.timeAtInstant(t))).toEqual(SPX.map((b) => b.t))
  })
  it('past the last bar: the next session\'s midnight, as the chart keys it', () => {
    const next = SPX.at(-1).t + 7 * DAY
    expect(clock.timeAtInstant(barOpenInstant(iso(next), 'D'))).toBe(next)
  })
})
