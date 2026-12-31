// BEFORE THE OPEN NO CANDLE OF THE DAY HAS CLOSED, ON ANY CHART (2026-12-31, `uct.press.offHours`). In the first bucket after midnight the
// one before it is yesterday's 23:xx, and the clock named it the newest finished candle: every copy was then short of it, and a timeframe
// press waited for the server. The expected values are written here, as minutes in New York, never read from the product's grids.
//   M1 every chart, every day of the table: the newest finished candle and the forming one, each minute up to 01:10, every five after it
//   M2 the nights before a day with a session and before one without (a weekend, a holiday, the mornings after one), up to the open: a whole
//      copy is 0 candles behind, one that lacks three is 3 behind, and each reader of the clock says of both what it says at 02:30
//   M3 the switch off, or the server's kill: the answers of before, in that first bucket and at no other minute (under the kill the extended
//      1h chart is left out: `uct.press.extHour` is off with it, and that chart is back on its older hours)
import { describe, it, expect, afterEach } from 'vitest'
import { expectedLatestCompletedBar, expectedFormingBar, barsBehindFrontier, intradayBarCurrentness, isCacheCurrentForView, classifyIntradayTail, CURRENTNESS } from './marketSession'
import { __setPressOffHoursForTests } from '../components/chart/pressSwitch'
import { CHART_SPEED_COOKIE, __resetChartSpeedForTests } from '../lib/chartSpeed'

// a day -> the minute its regular and its extended session end; null: no session (weekends, Thanksgiving, New Year's Day)
const DAYS = {
  '2026-07-15': [960, 1200], '2026-11-25': [960, 1200], '2026-11-26': null, '2026-11-27': [780, 1020], '2026-11-28': null, '2026-11-29': null, '2026-11-30': [960, 1200],
  '2026-12-30': [960, 1200], '2026-12-31': [960, 1200], '2027-01-01': null, '2027-01-02': null, '2027-01-03': null, '2027-01-04': [960, 1200],
}
const CHARTS = [false, true].flatMap((ext) => [1, 5, 15, 30, 60].map((min) => [min, ext]))
const openOf = (ext) => (ext ? 240 : 570)
/** Unix s of minute `m` of `iso` in New York. */
const at = (iso, m) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10), iso.slice(5, 7) === '07' ? 4 : 5) / 1000 + m * 60
const MINUTES = [...Array.from({ length: 70 }, (_, i) => i), ...Array.from({ length: 274 }, (_, i) => 70 + i * 5)]
/** Where the candle holding minute `m` starts: the regular 1h chart's run from 09:30, every other chart's on the clock. */
const start = (m, min, ext) => { const g = min === 60 && !ext ? 570 : 0; return g + Math.floor((m - g) / min) * min }
const session = (ext) => ({ session: ext ? 'extended' : 'rth' })

/** [the newest finished candle, the forming one] at minute `m`; `before`: as the clock said it before the switch. */
function want(iso, m, min, ext, before = false) {
  if (!DAYS[iso]) return [null, null]
  if (before && m < min && !(ext && min === 60)) return [at(iso, -min), at(iso, 0)]
  const close = DAYS[iso][ext ? 1 : 0], b = start(m, min, ext)
  if (m < openOf(ext)) return [null, null]
  if (m >= close) return [at(iso, start(close - 1, min, ext)), null]
  return b - min < openOf(ext) ? [null, null] : [at(iso, b - min), at(iso, b)]   // (a session's first bucket names no forming candle)
}
function wrong(before, charts = CHARTS) {
  const out = []
  for (const iso of Object.keys(DAYS)) for (const [min, ext] of charts) for (const m of MINUTES) {
    const ms = (at(iso, m) + 20) * 1000
    const got = [expectedLatestCompletedBar(String(min), ms, session(ext)), expectedFormingBar(String(min), ms, session(ext))]
    if (got.join() !== want(iso, m, min, ext, before).join()) out.push([iso, m, min, ext, got])
  }
  return out
}
const kill = (on) => { document.cookie = `${CHART_SPEED_COOKIE}=${on ? '0' : ''}; path=/${on ? '' : '; max-age=0'}`; __resetChartSpeedForTests() }
afterEach(() => { kill(false); __setPressOffHoursForTests(null) })

it('M1 the newest finished candle and the forming one, on every chart and day', () => {
  expect(wrong(false).slice(0, 5)).toEqual([])
})

describe('M2 a night on which nothing trades', () => {
  const NIGHTS = [['2026-12-30', '2026-12-31'], ['2026-12-31', '2027-01-01'], ['2026-12-31', '2027-01-02'], ['2026-12-31', '2027-01-03'], ['2026-12-31', '2027-01-04'],
    ['2026-11-25', '2026-11-26'], ['2026-11-25', '2026-11-27'], ['2026-11-27', '2026-11-30']]
  it.each(NIGHTS)('the last session %s, looked at on %s: judged by that session\'s close from midnight to the open', (last, day) => {
    const bad = []
    for (const [min, ext] of CHARTS) for (const lacks of [0, 3]) {
      const tail = at(last, start(DAYS[last][ext ? 1 : 0] - 1, min, ext) - lacks * min)
      for (const m of MINUTES.filter((x) => !DAYS[day] || x < openOf(ext))) {
        const nowMs = (at(day, m) + 20) * 1000, tf = String(min)
        const got = [barsBehindFrontier(tail, tf, nowMs, session(ext)), intradayBarCurrentness({ tf, tailT: tail, nowMs, ...session(ext) }),
          isCacheCurrentForView([{ t: tail }], tail, tf, { ...session(ext), nowMs }), classifyIntradayTail(tail, tf, nowMs)]
        // (the last one reads the regular close alone: an extended chart's tail is always past it)
        if (got.join() !== [lacks, lacks ? CURRENTNESS.UPDATING : CURRENTNESS.NO_EXPECTATION, !lacks, lacks && !ext ? 'behind' : 'fresh'].join()) bad.push([m, min, ext, lacks, ...got])
      }
    }
    expect(bad.slice(0, 5)).toEqual([])
  })
})

it.each([['the switch off', () => __setPressOffHoursForTests(false), CHARTS], ['the server\'s kill', () => { __setPressOffHoursForTests(true); kill(true) }, CHARTS.filter(([min, ext]) => !(ext && min === 60))]])('M3 %s: the clock as it was', (_, off, charts) => {
  off()
  expect(wrong(true, charts).slice(0, 5)).toEqual([])
  expect(new Set(wrong(false, charts).map(([iso, m, min]) => `${iso} ${m < min}`)), 'the first bucket after midnight, on the days with a session').toEqual(
    new Set(Object.keys(DAYS).filter((iso) => DAYS[iso]).map((iso) => `${iso} true`)))
})
