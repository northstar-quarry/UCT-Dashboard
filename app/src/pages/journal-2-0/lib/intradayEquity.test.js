// The line of a broker account's day: what the shares did, held at both ends to the figures written above it.
import { describe, it, expect } from 'vitest'
import { bookOf, buildIntradayEquitySeries, dayNotes, lineOfTheDay } from './intradayEquity.js'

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
    const line = lineOfTheDay(points, { value: 2020, made: 70, close: CLOSE })
    expect(values(line)).toEqual([1950, 2000, 2020])
    expect(line.at(-1).t).toBe(CLOSE - 300)
  })
  it('with the evening said beside "Today" it has the evening too, and at the close what "Today" says', () => {
    expect(values(lineOfTheDay(points, { value: 2200, made: 250, close: CLOSE, atClose: 70 }))).toEqual([1950, 2000, 2020, 2200])
  })
  it('what the options made is spread over the day, and not over the evening: here $300', () => {
    expect(values(lineOfTheDay(points, { value: 2320, made: 370, options: 300, close: CLOSE }))).toEqual([1950, 2150, 2320])
    expect(values(lineOfTheDay(points, { value: 2500, made: 550, options: 300, close: CLOSE, atClose: 370 }))).toEqual([1950, 2150, 2320, 2500])
  })
  it('what else the bars do not say came after they were read: it stands at the last one, and moves nothing before it', () => {
    expect(values(lineOfTheDay(points, { value: 2120, made: 170, close: CLOSE }))).toEqual([1950, 2000, 2120])
    expect(values(lineOfTheDay(points, { value: 2300, made: 350, close: CLOSE, atClose: 70 }))).toEqual([1950, 2000, 2020, 2300])
  })
  it('where nobody knows the close before, there is no telling which bar it belongs to: then it is spread', () => {
    const unknown = buildIntradayEquitySeries([{ shares: 10, bars: bars([CLOSE - 23400, 100], [CLOSE - 300, 102]) }])
    expect(values(lineOfTheDay(unknown, { value: 2050, made: 50, close: CLOSE }))).toEqual([2000, 2015, 2050])
  })
  it('left open over the close, what "Today" says stands at the close, and not at the bar that was read last', () => {
    const read = buildIntradayEquitySeries([{ shares: 10, start: 95, bars: bars([CLOSE - 23400, 101]) }])            // opened at 9:31
    const seen = [[-23400, 60], [-600, 65], [-300, 70], [0, 90]].map(([s, had]) => [(CLOSE + s) / 300, had])
    expect(values(lineOfTheDay(read, { value: 2040, made: 90, close: CLOSE, atClose: 70, seen, now: CLOSE + 320 }))).toEqual([1950, 2010, 2015, 2020, 2040, 2040])
  })
  it('while the account is still valued at the close, the evening stays level: the line starts where the day did', () => {
    const late = buildIntradayEquitySeries([{ shares: 10, start: 95, bars: bars([CLOSE - 300, 102], [CLOSE, 118], [CLOSE + 300, 120]) }])
    expect(values(lineOfTheDay(late, { value: 2020, made: 70, close: CLOSE, atClose: 70 }))).toEqual([1950, 2020, 2020, 2020])
    expect(values(lineOfTheDay(late, { value: 2110, made: 160, close: CLOSE, atClose: 70 }))).toEqual([1950, 2020, 2100, 2110])       // half of it
  })
  it('before the evening has its first bar, the day still ends at what "Today" says', () => {
    const day = buildIntradayEquitySeries([{ shares: 10, start: 95, bars: bars([CLOSE - 23400, 100], [CLOSE - 300, 102]) }])
    expect(values(lineOfTheDay(day, { value: 2050, made: 100, close: CLOSE, atClose: 70, now: CLOSE + 120 }))).toEqual([1950, 2000, 2020, 2050])
  })
  it('bought in the evening, it has only the evening', () => {
    const night = buildIntradayEquitySeries([{ shares: 10, start: 101, bars: bars([CLOSE + 1800, 103], [CLOSE + 3600, 104]) }])
    expect(values(lineOfTheDay(night, { value: 2040, made: 30, close: CLOSE, atClose: 10 }))).toEqual([2010, 2030, 2040])
  })
  it('on a losing day it falls, also when the shares’ own bars rose', () => {
    expect(values(lineOfTheDay(points, { value: 1990, made: -20, options: -90, close: CLOSE }))).toEqual([2010, 2015, 1990])
  })
  it('while the market trades it ends now, and a page left open goes on with what it has shown since', () => {
    const read = buildIntradayEquitySeries([{ shares: 10, start: 95, bars: bars([3000, 100], [3300, 102]) }])
    const seen = [[14, 55], [11, 72], [13, 60], [12, 80]]                        // slot 14 is running
    expect(lineOfTheDay(read, { value: 2005, made: 55, seen, now: 4290 }).map((p) => [p.t, p.value]))
      .toEqual([[2999, 1950], [3000, 2000], [3300, 2022], [3600, 2030], [3900, 2010], [4290, 2005]])
    const again = buildIntradayEquitySeries([{ shares: 10, start: 95, bars: bars([3000, 100], [3300, 102], [3600, 103], [3900, 101]) }])
    expect(lineOfTheDay(again, { value: 2005, made: 55, seen, now: 4290 }).map((p) => p.t)).toEqual([2999, 3000, 3300, 3600, 3900, 4290])
  })
  it('what it has shown is noted once every five minutes, and another account or session begins anew', () => {
    const notes = dayNotes()
    notes.put('a|friday', 3600, 10); notes.put('a|friday', 3840, 12); notes.put('a|friday', 3900, 15, 4)
    expect(notes.seen('a|friday')).toEqual([[12, 12, 0], [13, 15, 4]])
    expect(notes.seen('b|friday')).toEqual([])
    notes.put('b|friday', 3900, 7)
    expect([notes.seen('b|friday'), notes.seen('a|friday')]).toEqual([[[13, 7, 0]], []])
  })
  it('so does another holding, fill or option; the order of the rows is none', () => {
    const held = [{ symbol: 'AAA', side: 'Long', shares: 10, entryPrice: 90, entryDate: '2026-12-01' }, { symbol: 'BBB', side: 'Long', shares: 5, entryPrice: 50, entryDate: '2026-12-18', entryEstimated: true }]
    const calls = [{ id: 'o1', netEntry: 600 }], book = bookOf(held, calls)
    expect(bookOf([...held].reverse(), [...calls])).toBe(book)
    const others = [[held.slice(1), calls], [[{ ...held[0], shares: 4 }, held[1]], calls], [[held[0], { ...held[1], entryPrice: 51, entryEstimated: false }], calls], [held, []], [held, [{ id: 'o1', netEntry: 300 }]]]
    for (const [p, o] of others) expect(bookOf(p, o)).not.toBe(book)
  })
  it('without a figure for the day it keeps the bars’ own course and ends at the value', () => {
    expect(values(lineOfTheDay(points, { value: 2020, close: CLOSE }))).toEqual([1950, 2000, 2020])
  })
  it('without a bar of the session there is no line', () => {
    expect(lineOfTheDay(null, { value: 2020, made: 70 })).toEqual([])
    expect(lineOfTheDay(points, { value: 2020, made: 70, close: CLOSE - 23400 })).toEqual([])
  })
})
