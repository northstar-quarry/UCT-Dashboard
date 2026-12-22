// ⭐⭐ (2026-12-12, canary session_seasonal-006) a running value that does not reach the point it counts from says so on the
// chart, only where it is true, and the number drawn is never touched (`resetWindows.js`). Counts by hand.
import { describe, expect, it } from 'vitest'
import { astLaneColumns as astColumnsFor, resetWindowsReport, chartClockReport } from '../astColumns.js'
import { interpret } from '../ast/interpret.js'
import { parseFormula } from '../ast/parse.js'
import { RESET_WINDOW_NEVER, RESET_WINDOW_SHORT, eventWords } from '../resetWindows.js'

// daily bars from 2024-12-01: two New Years on 500 bars, at bars 31 and 396
const START = Date.UTC(2024, 11, 1)
const BARS = Array.from({ length: 500 }, (_, i) => ({ t: new Date(START + i * 86400000).toISOString().slice(0, 10), o: 10, h: 12 + (i % 5), l: 9, c: 11, v: 100 + i }))
const NEW_YEAR = BARS.findIndex((b, i) => i > 0 && b.t.slice(0, 4) !== BARS[i - 1].t.slice(0, 4))
const doc = (formula, meta = {}) => ({ id: 'u_rw', plots: [{ key: 'a' }], meta, compute: { kind: 'ast', fn: 'x', trees: { a: parseFormula(formula).ast } } })
const run = (formula, bars = BARS, meta) => astColumnsFor(doc(formula, meta), bars, {}, { tf: 'D' })
const notes = (cols) => ((chartClockReport(cols) || {}).withheld || []).map((r) => r.code)
const YTD = (w) => `accum(volume, year != year[1] ? volume : self + volume, ${w})`

describe('a running value whose window is shorter than the way back to its restart', () => {
  it('counts exactly the bars whose value leaves something out, and says it in plain words', () => {
    const cols = run(YTD(100))
    expect(NEW_YEAR).toBe(31)
    // the value starts at bar i-100 from that bar's own volume, then adds the 100 after it: a New Year exactly 100 bars back
    // is still counted from, and the value falls short from 101 on, until the next New Year (bar 396)
    const want = BARS.filter((_, i) => (i >= 31 + 101 && i < 396) || i >= 396 + 101).length
    expect(want).toBe(267)
    expect(resetWindowsReport(cols)).toEqual([{ output: 'a', window: 100, barsShort: want, barsShown: 400, restarts: 2, event: 'the start of the year' }])
    const row = chartClockReport(cols).withheld.find((r) => r.code === RESET_WINDOW_SHORT)
    expect(row.reason).toBe(`A running value here looks back only 100 bars. On ${want} of the 400 bars drawn, that doesn't reach back to `
      + 'the start of the year, so it leaves out what came before.')
    expect(row.plots, 'a note, never a withheld plot').toEqual([])
  })
  it('the bars it counts are exactly the bars where the year\'s own running total is another number', () => {
    const drawn = run(YTD(100)).a
    let total = NaN
    let short = 0
    BARS.forEach((b, i) => {
      total = i > 0 && b.t.slice(0, 4) !== BARS[i - 1].t.slice(0, 4) ? b.v : total + b.v
      if (i >= 100 && i > 31 && drawn[i] !== total) short += 1
    })
    expect(resetWindowsReport(run(YTD(100)))[0].barsShort).toBe(short)
  })
  it('bars before the first restart are not judged, even where the value has a number there', () => {
    // New Year on bar 356 of these 460. This one starts at 0, not at its first bar's volume, so it holds 100 bars, not 101:
    // short from 356 + 100 to the end
    const cols = run('accum(0, year != year[1] ? volume : nz(self, 0) + volume, 100)', BARS.slice(40))
    expect(resetWindowsReport(cols)[0]).toMatchObject({ barsShort: 460 - 456, restarts: 1 })
  })
  it('changes no value', () => {
    // the reading alone, with nothing that reports on it. (Until engine 131 a Pine document stood in for it here.)
    const bare = interpret(parseFormula(YTD(100)).ast, BARS, {}, undefined, undefined, { tf: 'D' })
    expect(Array.from(run(YTD(100)).a)).toEqual(Array.from(bare))
  })
  it('a Pine document is another matter: the year\'s start is on the chart, so its total is the whole year\'s', () => {
    let total = NaN
    const year = BARS.map((b, i) => { total = i > 0 && b.t.slice(0, 4) !== BARS[i - 1].t.slice(0, 4) ? b.v : total + b.v; return total })
    const pine = Array.from(run(YTD(100), BARS, { recurrenceOrigin: 'pine' }).a)
    expect(pine.slice(NEW_YEAR)).toEqual(year.slice(NEW_YEAR))
    expect(pine.slice(0, NEW_YEAR).some(Number.isFinite)).toBe(false)
  })
  it('says the event is not on the chart at all, where it is not', () => {
    const cols = run(YTD(50), BARS.slice(40, 380))
    expect(resetWindowsReport(cols)).toEqual([{ output: 'a', window: 50, barsShort: 0, barsShown: 290, restarts: 0, event: 'the start of the year' }])
    expect(chartClockReport(cols).withheld.map((r) => r.reason)).toEqual(['A running value here looks back only 50 bars, and this '
      + "chart's bars don't go back to the start of the year. So it covers just the last 50 bars, not everything since then."])
    expect(notes(cols)).toEqual([RESET_WINDOW_NEVER])
  })
  it.each([
    ['a window that always reaches its restart', YTD(400)],
    ['a high that is right though its restart is out of reach', 'accum(volume, year != year[1] ? volume : max(self, volume), 100)'],
    ['a value that restarts on nothing', 'accum(0, self + volume, 100)'],
    ['a test that reads the running value itself (a stop)', 'accum(close, close < self ? close : max(self, close - 1), 100)'],
    ['no running value at all', 'sma(close, 20)'],
  ])('is silent for %s', (_n, formula) => {
    const cols = run(formula)
    expect(resetWindowsReport(cols)).toEqual([])
    expect(notes(cols)).toEqual([])
  })
  it('is silent for a Pine translation, whose windows have their own rules', () => {
    expect(resetWindowsReport(run(YTD(100), BARS, { recurrenceOrigin: 'pine' }))).toEqual([])
  })
  it('names only the events it knows', () => {
    expect(eventWords(parseFormula('year[1] != year').ast)).toBe('the start of the year')
    expect(eventWords(parseFormula('close != close[1]').ast)).toBe(null)
  })
})

describe('a "since" value that is blank says what it waits for', () => {
  const said = (cols) => chartClockReport(cols).withheld.map((r) => r.reason)
  it('the day it first counts from', () => {
    expect(said(run('cumSince(volume, year != year[1])'))).toEqual(['A value here counts from the last time its event happened. '
      + 'On this chart that first happens on Jan 1, 2025, so nothing is drawn before then.'])
  })
  it('that the event is not on the loaded bars', () => {
    const cols = run('cumSince(volume, year != year[1])', BARS.slice(40, 380))
    expect(Array.from(cols.a).some(Number.isFinite)).toBe(false)
    expect(said(cols)[0]).toMatch(/hasn't happened on the bars this chart has loaded, so there is nothing to draw\. A chart that goes back further/)
  })
})
