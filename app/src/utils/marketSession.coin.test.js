// A COIN HAS NO SESSION (2026-12-31, `uct.press.offHours`; ALL_DAY, sessionFor). Judged by the stocks' clock its copy of the afternoon lacked nothing
// from 20:00 to 04:00 and all weekend: a switch showed it without its newest candles, and they came in after the picture. What is expected here
// is plain arithmetic on the clock, never the product's own calendar.
//   CC1 which symbols: a pair, whatever hours its view shows. Never the funds BTC and ETH, a stock, an index, a ratio of two coins, no symbol
//   CC2 every hour of a weekend, a holiday, a half day, the days the clocks change and an ordinary one: it runs, its newest finished candle, its forming one
//   CC3 a copy short of N candles is N behind, 600 at most, at night and over a weekend as at noon; more than one short, it is not current
//   CC4 with the switch off, and under the server's kill, a coin is judged as a stock is
import { describe, it, expect, afterEach } from 'vitest'
import { ALL_DAY, sessionRunningAt, closedSessionCloseUnix, expectedLatestCompletedBar, expectedFormingBar, barsBehindFrontier, expectedBarsBehind, isCurrentEnoughForPaint, isCacheCurrentForView, intradayBarCurrentness, CURRENTNESS } from './marketSession'
import { sessionFor } from './symbolSession'
import { __setPressOffHoursForTests } from '../components/chart/pressSwitch'
import { CHART_SPEED_COOKIE, __resetChartSpeedForTests } from '../lib/chartSpeed'

const kill = (on) => { document.cookie = `${CHART_SPEED_COOKIE}=${on ? '0' : ''}; path=/${on ? '' : '; max-age=0'}`; __resetChartSpeedForTests() }
afterEach(() => { kill(false); __setPressOffHoursForTests(null) })

const TFS = [1, 5, 15, 30, 60]
/** Every hour of the week of Christmas and New Year's Day, of a half day and its weekend, and of the two days the clocks change; at the hour, 3 and 37 minutes past it. */
const HOURS = [[Date.UTC(2026, 11, 24), 12], [Date.UTC(2026, 10, 25), 6], [Date.UTC(2026, 10, 1), 1], [Date.UTC(2027, 2, 14), 1]]
  .flatMap(([from, days]) => Array.from({ length: days * 24 }, (_, h) => from + h * 3_600_000)).flatMap((t) => [t + 1000, t + 185_000, t + 2_225_000])

it('CC1 a pair and nothing else', () => {
  for (const ext of [true, false, undefined]) {
    expect(['BTCUSD', 'ETHUSD', 'DOGEUSD', 'OPUSD'].map((s) => sessionFor(s, ext))).toEqual(Array(4).fill(ALL_DAY))
    expect([...new Set(['BTC', 'ETH', 'NVDA', 'BRK.B', 'SPX', 'VIX', 'USD', 'BTCUSD/ETHUSD', '', null, undefined].map((s) => sessionFor(s, ext)))]).toEqual([ext ? 'extended' : 'rth'])
  }
})

describe('a coin\'s clock', () => {
  it('CC2 runs at every hour of every day', () => {
    const wrong = []
    for (const ms of HOURS) for (const min of TFS) {
      const sec = Math.floor(ms / 1000), start = sec - (sec % (min * 60)), o = { session: ALL_DAY }
      const got = [sessionRunningAt(sec, ALL_DAY), closedSessionCloseUnix(sec, ALL_DAY), expectedLatestCompletedBar(String(min), ms, o), expectedFormingBar(String(min), ms, o)]
      if (got.join() !== [true, null, start - min * 60, start].join()) wrong.push([new Date(ms).toISOString(), min, ...got])
    }
    expect([HOURS.length, wrong.slice(0, 5)]).toEqual([20 * 72, []])
  })

  it('CC3 counts what a copy lacks', () => {
    const wrong = []
    for (const ms of HOURS) for (const min of TFS) for (const lacks of [-1, 0, 1, 2, 3, 40, 599, 700]) {
      const sec = Math.floor(ms / 1000), step = min * 60, tail = sec - (sec % step) - step * (1 + lacks), tf = String(min), o = { session: ALL_DAY }
      const n = Math.min(600, Math.max(0, lacks))
      const rows = [{ t: tail - 2 * step }, { t: tail - step }, { t: tail }]
      const got = [barsBehindFrontier(tail, tf, ms, o), expectedBarsBehind(tail, tf, ms, o), isCurrentEnoughForPaint(tail, tf, { ...o, nowMs: ms }), isCacheCurrentForView(rows, tail, tf, { ...o, nowMs: ms }), intradayBarCurrentness({ tf, tailT: tail, nowMs: ms, ...o })]
      if (got.join() !== [n, n, n <= 1, n <= 1, n <= 1 ? CURRENTNESS.CURRENT : CURRENTNESS.UPDATING].join()) wrong.push([new Date(ms).toISOString(), min, lacks, ...got])
    }
    expect(wrong.slice(0, 5)).toEqual([])
  })
})

it.each([['the switch off', () => __setPressOffHoursForTests(false)], ['the server\'s kill', () => { __setPressOffHoursForTests(true); kill(true) }]])('CC4 %s: judged as a stock', (_, off) => {
  off()
  expect([true, false].map((ext) => sessionFor('BTCUSD', ext))).toEqual(['extended', 'rth'])
})
