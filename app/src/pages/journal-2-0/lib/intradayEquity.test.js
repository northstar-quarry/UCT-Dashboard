// The line of a broker account's day: what the shares did, held at both ends to the figures written above it.
import { describe, it, expect } from 'vitest'
import { buildIntradayEquitySeries, lineOfTheDay } from './intradayEquity.js'

const bars = (...pairs) => pairs.map(([t, c]) => ({ t, c }))

describe('buildIntradayEquitySeries', () => {
  it('adds up what the shares were worth at every bar, and before the first one what they were worth when the day began', () => {
    expect(buildIntradayEquitySeries([
      { shares: 10, start: 100, bars: bars([100, 101], [200, 102]) },
      { shares: -2, start: 200, bars: bars([100, 199], [200, 198]) },
    ])).toEqual([{ t: 99, value: 600, baseline: true }, { t: 100, value: 612 }, { t: 200, value: 624 }])
  })

  it('a holding stands at its start until its first bar, and then at its last close', () => {
    const s = buildIntradayEquitySeries([
      { shares: 10, start: 100, bars: bars([100, 110], [300, 120]) },
      { shares: -2, start: 200, bars: bars([200, 190]) },
    ])
    expect(s.map((p) => p.value)).toEqual([600, 700, 720, 820])
  })

  it('one whose start nobody knows stands at its first close, never at nothing; then the beginning of the day is not known', () => {
    expect(buildIntradayEquitySeries([{ shares: 10, start: 100, bars: bars([100, 105]) }, { shares: 5, bars: bars([200, 50]) }]))
      .toEqual([{ t: 100, value: 1300 }, { t: 200, value: 1300 }])
  })

  it('is null without a bar', () => {
    expect(buildIntradayEquitySeries([])).toBeNull()
    expect(buildIntradayEquitySeries([{ shares: 10, start: 100, bars: [] }, { shares: 5, start: undefined, bars: [] }])).toBeNull()
  })
})

describe('the line as it is drawn', () => {
  // 10 shares: 95 the evening before, 102 at 15:55, 120 in the evening. Beside them the account holds $1,000 in cash.
  const CLOSE = Date.parse('2026-12-18T21:00:00Z') / 1000
  const points = buildIntradayEquitySeries([{ shares: 10, start: 95, bars: bars([CLOSE - 23400, 100], [CLOSE - 300, 102], [CLOSE + 7200, 120]) }])
  const values = (line) => line.map((p) => p.value)

  it('at night and at weekends it ends with the session, as "Today" does', () => {
    const line = lineOfTheDay(points, { value: 2020, made: 70, until: CLOSE })
    expect(values(line)).toEqual([1950, 2000, 2020])
    expect(line.at(-1).t).toBe(CLOSE - 300)
  })
  it('with the evening said beside "Today" it has the evening too', () => {
    expect(values(lineOfTheDay(points, { value: 2200, made: 250 }))).toEqual([1950, 2000, 2020, 2200])
  })
  it('what the bars cannot say is spread over the day: here $300 that the options made', () => {
    expect(values(lineOfTheDay(points, { value: 2320, made: 370, until: CLOSE }))).toEqual([1950, 2150, 2320])
  })
  it('on a losing day it falls, also when the shares’ own bars rose', () => {
    expect(values(lineOfTheDay(points, { value: 1990, made: -20, until: CLOSE }))).toEqual([2010, 2015, 1990])
  })
  it('while the market trades it ends now, and a page left open goes on with what it has shown since', () => {
    const read = buildIntradayEquitySeries([{ shares: 10, start: 95, bars: bars([3000, 100], [3300, 102]) }])
    const seen = [[14, 55], [11, 72], [13, 60], [12, 80]]                        // slot 14 is running
    expect(lineOfTheDay(read, { value: 2005, made: 55, seen, now: 4290 }).map((p) => [p.t, p.value]))
      .toEqual([[2999, 1950], [3000, 2001], [3300, 2022], [3600, 2030], [3900, 2010], [4290, 2005]])
    const again = buildIntradayEquitySeries([{ shares: 10, start: 95, bars: bars([3000, 100], [3300, 102], [3600, 103], [3900, 101]) }])
    expect(lineOfTheDay(again, { value: 2005, made: 55, seen, now: 4290 }).map((p) => p.t)).toEqual([2999, 3000, 3300, 3600, 3900, 4290])
  })
  it('without a figure for the day it keeps the bars’ own course and ends at the value', () => {
    expect(values(lineOfTheDay(points, { value: 2020, until: CLOSE }))).toEqual([1950, 2000, 2020])
  })
  it('without a bar of the session there is no line', () => {
    expect(lineOfTheDay(null, { value: 2020, made: 70 })).toEqual([])
    expect(lineOfTheDay(points, { value: 2020, made: 70, until: CLOSE - 23400 })).toEqual([])
  })
})
